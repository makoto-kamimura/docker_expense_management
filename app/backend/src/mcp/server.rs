//! MCP の入口 (JSON-RPC 2.0)。主体の決定・HTTP の検査・版の判定・メソッドの振り分け・回数の制限・記録 (README の 19.8 節)。
//! 2026-07-28 (要求ごとに版を伝える。initialize もセッションもない) と、2025-11-25・2025-06-18 (initialize から始める) を
//! 同じ URL で受ける

use std::time::Instant;

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{all_tools, effective, is_demo, limits, Access, CallError, Principal, Tool, INSTRUCTIONS, TOKEN_PREFIX};
use crate::{auth::load_member, oidc::PROVIDER_SSO, state::AppState};

pub const VERSION: &str = "2026-07-28";
pub const LEGACY_VERSIONS: [&str; 2] = ["2025-11-25", "2025-06-18"];
pub const MAX_BODY: usize = 1024 * 1024;

const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;
/// 主体が決まったあとに断る (403)
const FORBIDDEN: i64 = -32001;
/// 回数の上限 (429)
const RATE_LIMITED: i64 = -32000;

pub fn supported_versions() -> Vec<&'static str> {
    let mut v = vec![VERSION];
    v.extend(LEGACY_VERSIONS);
    v
}

// ---------------------------------------------------------------------------
// 応答の組み立て
// ---------------------------------------------------------------------------

fn json_response(status: StatusCode, payload: Value) -> Response {
    (status, Json(payload)).into_response()
}

pub fn error(id: &Value, code: i64, message: &str, status: StatusCode, data: Option<Value>) -> Response {
    let mut err = json!({ "code": code, "message": message });
    if let Some(data) = data {
        err["data"] = data;
    }
    json_response(status, json!({ "jsonrpc": "2.0", "id": id, "error": err }))
}

fn result(id: &Value, mut result: Value, modern: bool) -> Response {
    if modern {
        result["resultType"] = json!("complete");
        result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": super::server_info() });
    }
    json_response(StatusCode::OK, json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    // 読めない値 (UTF-8 でない) は空文字として扱う
    headers.get(name).map(|v| v.to_str().unwrap_or(""))
}

/// 本文の id (読めなければ null)。認証の段階で断るときにも、要求の id を返すため
fn peek_id(body: &[u8]) -> Value {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|m| m.get("id").cloned())
        .filter(|id| id.is_string() || id.is_i64() || id.is_u64())
        .unwrap_or(Value::Null)
}

/// 保護されたリソースのメタデータの URL (RFC 9728: オリジン + /.well-known/oauth-protected-resource + パス)
pub fn metadata_url(resource_url: &str) -> Option<String> {
    let u = url::Url::parse(resource_url).ok()?;
    let origin = crate::config::origin_of(resource_url)?;
    let path = u.path().trim_end_matches('/');
    Some(format!("{origin}/.well-known/oauth-protected-resource{path}"))
}

fn client_ip(headers: &HeaderMap) -> String {
    header_str(headers, "x-real-ip")
        .or_else(|| header_str(headers, "x-forwarded-for").and_then(|v| v.split(',').next()))
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "unknown".into())
}

// ---------------------------------------------------------------------------
// 主体の決定 (README の 18.2 節)
// ---------------------------------------------------------------------------

enum AuthFail {
    /// トークンがない
    Missing,
    /// トークンが壊れている・期限切れ・取り消し済み・知らない
    Invalid,
    /// 主体は決まったが断る (理由を見せる)
    Forbidden(&'static str),
    Internal(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for AuthFail {
    fn from(e: E) -> Self {
        Self::Internal(e.into())
    }
}

pub fn token_hash(plain: &str) -> Vec<u8> {
    Sha256::digest(plain.as_bytes()).to_vec()
}

async fn authenticate(state: &AppState, headers: &HeaderMap) -> Result<Principal, AuthFail> {
    let token = header_str(headers, "authorization")
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or(AuthFail::Missing)?;

    let (user_id, kind, token_id, client_id, token_access) = if token.starts_with(TOKEN_PREFIX) {
        type Row = (Uuid, Uuid, String, chrono::DateTime<chrono::Utc>, Option<chrono::DateTime<chrono::Utc>>);
        let row: Option<Row> = sqlx::query_as(
            "SELECT id, user_id, permission, expires_at, revoked_at FROM mcp_tokens WHERE token_hash = $1",
        )
        .bind(token_hash(token))
        .fetch_optional(&state.db)
        .await?;
        let (id, user_id, permission, expires_at, revoked_at) = row.ok_or(AuthFail::Invalid)?;
        if revoked_at.is_some() || expires_at <= chrono::Utc::now() {
            return Err(AuthFail::Invalid);
        }
        // 最後に使った日時 (書き込みを減らすため 1 分に 1 回まで)
        sqlx::query(
            "UPDATE mcp_tokens SET last_used_at = now()
              WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')",
        )
        .bind(id)
        .execute(&state.db)
        .await?;
        (user_id, "token", Some(id), None, Access::parse(&permission).unwrap_or(Access::Read))
    } else if let (Some(verifier), 2) = (&state.mcp_oauth, token.matches('.').count()) {
        let claims = verifier.verify(token).await.map_err(|reason| {
            tracing::info!("mcp oauth token rejected: {reason}");
            AuthFail::Invalid
        })?;
        let linked: Option<(Uuid,)> =
            sqlx::query_as("SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2")
                .bind(PROVIDER_SSO)
                .bind(&claims.sub)
                .fetch_optional(&state.db)
                .await?;
        let (user_id,) = linked.ok_or(AuthFail::Forbidden(super::MSG_SSO_NOT_LINKED))?;
        // 認証サーバーのアクセストークンは読み書きとして扱い、利用者の設定で絞る
        (user_id, "oauth", None, claims.client_id, Access::ReadWrite)
    } else {
        return Err(AuthFail::Invalid);
    };

    let member = load_member(state, user_id)
        .await
        .map_err(|e| AuthFail::Internal(anyhow::anyhow!("{e}")))?
        .ok_or(AuthFail::Forbidden("グループに参加してから使ってください"))?;
    if is_demo(&member.email, &state.config.mcp.demo_email_domains) {
        return Err(AuthFail::Forbidden(super::MSG_DEMO));
    }
    let (user_access,): (String,) = sqlx::query_as("SELECT mcp_access FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await?;
    let access = effective(&user_access, token_access).ok_or(AuthFail::Forbidden(super::MSG_ACCESS_OFF))?;
    Ok(Principal { member, kind, token_id, oauth_client_id: client_id, access })
}

// ---------------------------------------------------------------------------
// 要求の処理
// ---------------------------------------------------------------------------

pub async fn handle(state: &AppState, headers: &HeaderMap, body: &[u8]) -> Response {
    let cfg = &state.config.mcp;
    let id = peek_id(body);

    // Origin があるときは、許したオリジンだけ (DNS リバインディング対策)
    if let Some(origin) = header_str(headers, "origin") {
        let origin = origin.trim_end_matches('/').to_lowercase();
        if !cfg.allowed_origins.contains(&origin) {
            return error(&id, FORBIDDEN, "この Origin からは使えません", StatusCode::FORBIDDEN, None);
        }
    }

    // 認証の失敗が続く接続元は止める
    let ip_key = format!("mcp:authfail:{}", client_ip(headers));
    if let Some(retry) = limits::exceeded(&ip_key, 20, 600) {
        let mut res = error(&id, RATE_LIMITED, "認証の失敗が続いています。しばらく待ってから使ってください", StatusCode::TOO_MANY_REQUESTS, None);
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(retry));
        return res;
    }

    let principal = match authenticate(state, headers).await {
        Ok(p) => p,
        Err(AuthFail::Forbidden(reason)) => return error(&id, FORBIDDEN, reason, StatusCode::FORBIDDEN, None),
        Err(AuthFail::Internal(e)) => {
            let reference = Uuid::new_v4();
            tracing::error!("mcp auth failed ({reference}): {e:#}");
            return error(&id, -32603, "Internal error", StatusCode::INTERNAL_SERVER_ERROR, Some(json!({ "request_id": reference })));
        }
        Err(fail) => {
            limits::hit(&ip_key, 600);
            let metadata = cfg.oauth_issuer.as_ref().and_then(|_| metadata_url(&cfg.resource_url));
            let mut parts = Vec::new();
            if let Some(m) = metadata {
                parts.push(format!("resource_metadata=\"{m}\""));
            }
            if matches!(fail, AuthFail::Invalid) {
                parts.push("error=\"invalid_token\"".into());
            }
            let value = if parts.is_empty() { "Bearer".to_string() } else { format!("Bearer {}", parts.join(", ")) };
            let mut res = error(&id, FORBIDDEN, "認証が必要です", StatusCode::UNAUTHORIZED, None);
            if let Ok(v) = HeaderValue::from_str(&value) {
                res.headers_mut().insert(header::WWW_AUTHENTICATE, v);
            }
            return res;
        }
    };

    process(state, headers, body, &principal).await
}

async fn process(state: &AppState, headers: &HeaderMap, body: &[u8], principal: &Principal) -> Response {
    let null = Value::Null;
    if body.len() > MAX_BODY {
        return error(&null, -32600, "本文が大きすぎます (1 MiB まで)", StatusCode::PAYLOAD_TOO_LARGE, None);
    }
    let accept = header_str(headers, "accept").unwrap_or("").to_lowercase();
    if !accept.contains("application/json") && !accept.contains("*/*") {
        return error(&null, -32600, "Accept に application/json を含めてください", StatusCode::NOT_ACCEPTABLE, None);
    }
    if !header_str(headers, "content-type").unwrap_or("").to_lowercase().starts_with("application/json") {
        return error(&null, -32600, "Content-Type は application/json にしてください", StatusCode::UNSUPPORTED_MEDIA_TYPE, None);
    }
    let Ok(msg) = serde_json::from_slice::<Value>(body) else {
        return error(&null, -32700, "Parse error", StatusCode::BAD_REQUEST, None);
    };
    if msg.is_array() {
        return error(&null, -32600, "バッチ (配列) の要求は受け付けません", StatusCode::BAD_REQUEST, None);
    }
    let (Some(obj), Some(method)) = (msg.as_object(), msg.get("method").and_then(|m| m.as_str())) else {
        return error(&null, -32600, "Invalid Request", StatusCode::BAD_REQUEST, None);
    };
    if obj.get("jsonrpc") != Some(&json!("2.0")) {
        return error(&null, -32600, "Invalid Request", StatusCode::BAD_REQUEST, None);
    }
    // 通知 (id のない要求) は受け取るだけ
    let Some(id) = obj.get("id") else {
        return StatusCode::ACCEPTED.into_response();
    };
    if !(id.is_string() || id.is_i64() || id.is_u64()) {
        return error(&null, -32600, "Invalid Request", StatusCode::BAD_REQUEST, None);
    }
    let empty = json!({});
    let params = obj.get("params").unwrap_or(&empty);
    if !params.is_object() {
        return error(id, -32602, "params はオブジェクトにしてください", StatusCode::BAD_REQUEST, None);
    }

    let uid = principal.member.id;
    let cfg = &state.config.mcp;
    if let Some(res) = limit(
        id,
        &[(format!("mcp:m:{uid}"), cfg.rate_per_minute, 60), (format!("mcp:d:{uid}"), cfg.rate_per_day, 86_400)],
    ) {
        return res;
    }
    maybe_prune(state);

    // 旧方式の初期化
    if method == "initialize" {
        let requested = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
        let version = if LEGACY_VERSIONS.contains(&requested) { requested } else { LEGACY_VERSIONS[0] };
        return result(
            id,
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": super::server_info(),
                "instructions": INSTRUCTIONS,
            }),
            false,
        );
    }

    // 版の判定
    let header_version = header_str(headers, "mcp-protocol-version");
    let meta_version = params.pointer("/_meta/io.modelcontextprotocol~1protocolVersion").map(|v| match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    });
    if let (Some(h), Some(m)) = (header_version, meta_version.as_deref()) {
        if h != m {
            return error(id, HEADER_MISMATCH, "MCP-Protocol-Version ヘッダーと _meta の版が違います", StatusCode::BAD_REQUEST, None);
        }
    }
    let version = header_version.map(str::to_string).or(meta_version);
    let mut modern = false;
    if let Some(v) = version.as_deref().filter(|v| !LEGACY_VERSIONS.contains(v)) {
        if v != VERSION {
            return error(
                id,
                UNSUPPORTED_VERSION,
                "この版には対応していません",
                StatusCode::BAD_REQUEST,
                Some(json!({ "supported": supported_versions(), "requested": v })),
            );
        }
        modern = true;
        if header_str(headers, "mcp-method") != Some(method) {
            return error(id, HEADER_MISMATCH, "Mcp-Method ヘッダーが本文の method と違います", StatusCode::BAD_REQUEST, None);
        }
        if method == "tools/call" && header_str(headers, "mcp-name") != params.get("name").and_then(|n| n.as_str()) {
            return error(id, HEADER_MISMATCH, "Mcp-Name ヘッダーが本文の params.name と違います", StatusCode::BAD_REQUEST, None);
        }
    }

    match method {
        "server/discover" if modern => result(
            id,
            json!({
                "supportedVersions": supported_versions(),
                "capabilities": { "tools": {} },
                "instructions": INSTRUCTIONS,
                "ttlMs": 3_600_000,
                "cacheScope": "private",
            }),
            true,
        ),
        "tools/list" => {
            let tools: Vec<Value> = available(principal).iter().map(|t| t.definition()).collect();
            let mut r = json!({ "tools": tools });
            if modern {
                r["ttlMs"] = json!(300_000);
                r["cacheScope"] = json!("private");
            }
            result(id, r, modern)
        }
        "tools/call" => call_tool(state, id, params, principal, modern).await,
        "ping" if !modern => result(id, json!({}), false),
        _ => error(
            id,
            -32601,
            &format!("Method not found: {method}"),
            if modern { StatusCode::NOT_FOUND } else { StatusCode::OK },
            None,
        ),
    }
}

/// 実際の権限とグループの権限で使えるツール
fn available(principal: &Principal) -> Vec<Box<dyn Tool>> {
    all_tools()
        .into_iter()
        .filter(|t| (!t.write() || principal.can_write()) && t.available(&principal.member))
        .collect()
}

fn limit(id: &Value, rules: &[(String, u32, u64)]) -> Option<Response> {
    limits::check_and_hit(rules).err().map(|retry| {
        let mut res = error(id, RATE_LIMITED, "回数の上限に達しました", StatusCode::TOO_MANY_REQUESTS, Some(json!({ "retry_after": retry })));
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(retry));
        res
    })
}

async fn call_tool(state: &AppState, id: &Value, params: &Value, principal: &Principal, modern: bool) -> Response {
    let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
    let Some(tool) = available(principal).into_iter().find(|t| t.name() == name) else {
        return error(id, -32602, &format!("Unknown tool: {name}"), StatusCode::OK, None);
    };
    let mut args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if !args.is_object() {
        return error(id, -32602, "arguments はオブジェクトにしてください", StatusCode::OK, None);
    }
    let errors = super::schema::validate(&args, &tool.input_schema());
    if let Some(first) = errors.first() {
        let list: Vec<Value> = errors.iter().map(|e| json!({ "path": e.path, "message": e.message })).collect();
        return error(
            id,
            -32602,
            &format!("引数が正しくありません: {} {}", first.path, first.message),
            StatusCode::OK,
            Some(json!({ "errors": list })),
        );
    }
    let request_id = if tool.write() {
        args.as_object_mut().and_then(|a| a.remove(super::IDEMPOTENCY_KEY)).and_then(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
    } else {
        None
    };
    let uid = principal.member.id;

    if tool.write() {
        if let Some(res) = limit(id, &[(format!("mcp:w:{uid}"), state.config.mcp.write_rate_per_minute, 60)]) {
            return res;
        }
        if let Some(rid) = request_id {
            let stored: Result<Option<(Value,)>, _> = sqlx::query_as(
                "SELECT result FROM mcp_idempotency_keys
                  WHERE user_id = $1 AND tool = $2 AND request_id = $3 AND created_at > now() - interval '1 day'",
            )
            .bind(uid)
            .bind(tool.name())
            .bind(rid)
            .fetch_optional(&state.db)
            .await;
            match stored {
                Ok(Some((stored,))) => return result(id, stored, modern),
                Ok(None) => {}
                Err(e) => return internal(state, id, principal, tool.as_ref(), &args, e.into(), Instant::now()).await,
            }
        }
    }

    let started = Instant::now();
    let outcome = tool.call(state, principal, &args).await;
    let (payload, structured, error_code) = match outcome {
        Ok(structured) => {
            let text = serde_json::to_string(&structured).unwrap_or_default();
            (
                json!({ "content": [{ "type": "text", "text": text }], "structuredContent": structured, "isError": false }),
                Some(structured),
                None,
            )
        }
        // structuredContent は付けない。公式の SDK は、あれば isError でも outputSchema で検査するため (README の D29)
        Err(CallError::Tool(e)) => (
            json!({ "content": [{ "type": "text", "text": format!("[{}] {}", e.code, e.message) }], "isError": true }),
            None,
            Some(e.code),
        ),
        Err(CallError::Internal(e)) => {
            return internal(state, id, principal, tool.as_ref(), &args, anyhow::anyhow!("{e}"), started).await;
        }
    };

    if let Some(rid) = request_id {
        let _ = sqlx::query(
            "INSERT INTO mcp_idempotency_keys (user_id, tool, request_id, result) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING",
        )
        .bind(uid)
        .bind(tool.name())
        .bind(rid)
        .bind(&payload)
        .execute(&state.db)
        .await;
    }
    record(state, principal, tool.as_ref(), &args, structured.as_ref(), error_code, started).await;
    result(id, payload, modern)
}

async fn internal(
    state: &AppState,
    id: &Value,
    principal: &Principal,
    tool: &dyn Tool,
    args: &Value,
    e: anyhow::Error,
    started: Instant,
) -> Response {
    let reference = Uuid::new_v4();
    tracing::error!("mcp tool {} failed for {} ({reference}): {e:#}", tool.name(), principal.member.id);
    record(state, principal, tool, args, None, Some("internal"), started).await;
    error(id, -32603, "Internal error", StatusCode::OK, Some(json!({ "request_id": reference })))
}

/// 引数の `*_id` / `*_ids` と、結果のオブジェクトの `id` (対象の ID だけを記録に残す)
pub fn target_ids(args: &Value, structured: Option<&Value>) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut add = |v: &Value| {
        if let Some(s) = v.as_str() {
            if !ids.iter().any(|x| x == s) {
                ids.push(s.to_string());
            }
        }
    };
    if let Some(obj) = args.as_object() {
        // 項目名の順にする (serde_json の Map の並びは、機能の組み合わせで入れた順にも名前順にもなるので頼らない)
        let mut entries: Vec<_> = obj.iter().collect();
        entries.sort_by(|a, b| a.0.cmp(b.0));
        for (k, v) in entries {
            if k.ends_with("_id") {
                add(v);
            } else if k.ends_with("_ids") {
                v.as_array().into_iter().flatten().for_each(&mut add);
            }
        }
    }
    if let Some(obj) = structured.and_then(|s| s.as_object()) {
        for v in obj.values() {
            if let Some(id) = v.get("id") {
                add(id);
            }
        }
    }
    ids.truncate(50);
    ids
}

async fn record(
    state: &AppState,
    principal: &Principal,
    tool: &dyn Tool,
    args: &Value,
    structured: Option<&Value>,
    error_code: Option<&str>,
    started: Instant,
) {
    let targets = target_ids(args, structured);
    let res = sqlx::query(
        "INSERT INTO mcp_call_logs (user_id, principal_kind, token_id, oauth_client_id, tool, ok, error_code, target_ids, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(principal.member.id)
    .bind(principal.kind)
    .bind(principal.token_id)
    .bind(&principal.oauth_client_id)
    .bind(tool.name())
    .bind(error_code.is_none())
    .bind(error_code)
    .bind((!targets.is_empty()).then(|| json!(targets)))
    .bind(started.elapsed().as_millis().min(i32::MAX as u128) as i32)
    .execute(&state.db)
    .await;
    if let Err(e) = res {
        tracing::warn!("mcp call log failed: {e}");
    }
}

// ---------------------------------------------------------------------------
// 掃除
// ---------------------------------------------------------------------------

/// 記録 (90 日) とべき等のキー (24 時間) を消す。消した件数を返す
pub async fn prune(db: &sqlx::PgPool) -> anyhow::Result<(u64, u64)> {
    let logs = sqlx::query("DELETE FROM mcp_call_logs WHERE created_at < now() - interval '90 days'").execute(db).await?;
    let keys = sqlx::query("DELETE FROM mcp_idempotency_keys WHERE created_at < now() - interval '1 day'").execute(db).await?;
    Ok((logs.rows_affected(), keys.rows_affected()))
}

/// 毎日の掃除が止まっていても溜まらないよう、要求の 1% でも消す
fn maybe_prune(state: &AppState) {
    if rand::random::<u8>() < 3 {
        let db = state.db.clone();
        tokio::spawn(async move {
            if let Err(e) = prune(&db).await {
                tracing::warn!("mcp prune failed: {e:#}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_url_inserts_the_well_known_path() {
        assert_eq!(
            metadata_url("https://expense.example.test/api/mcp").as_deref(),
            Some("https://expense.example.test/.well-known/oauth-protected-resource/api/mcp")
        );
        assert_eq!(metadata_url("not a url"), None);
    }

    #[test]
    fn target_ids_come_from_arguments_and_results() {
        let args = json!({ "request_id": "a", "label_ids": ["b", "a"], "title": "x" });
        let structured = json!({ "request": { "id": "c", "title": "x" }, "open_url": "u" });
        // 引数は項目名の順 (label_ids → request_id)、重なりは 1 つにまとめる
        assert_eq!(target_ids(&args, Some(&structured)), vec!["b", "a", "c"]);
        assert_eq!(target_ids(&json!({}), None), Vec::<String>::new());
    }

    #[test]
    fn peek_id_reads_only_scalar_ids() {
        assert_eq!(peek_id(br#"{"id":7}"#), json!(7));
        assert_eq!(peek_id(br#"{"id":"x"}"#), json!("x"));
        assert_eq!(peek_id(br#"{"id":{}}"#), Value::Null);
        assert_eq!(peek_id(b"nope"), Value::Null);
    }
}
