//! MCP の HTTP の入口と、設定の API (README の 6.3 節・19.8 節)

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64ct::{Base64UrlUnpadded, Encoding};
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    mcp::{self, server, Access},
    models::Member,
    state::AppState,
};

const MAX_TOKENS: i64 = 10;
const RECENT_CALLS: i64 = 50;
const EXPIRY_DAYS: [i64; 3] = [30, 90, 365];

// ---------------------------------------------------------------------------
// MCP の入口
// ---------------------------------------------------------------------------

/// POST /mcp
pub async fn endpoint(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Bytes, axum::extract::rejection::BytesRejection>,
) -> Response {
    if !state.config.mcp.enabled {
        return StatusCode::NOT_FOUND.into_response();
    }
    // 1 MiB を超える本文は DefaultBodyLimit で切られる
    let Ok(body) = body else { return too_large() };
    server::handle(&state, &headers, &body).await
}

/// GET / DELETE /mcp (SSE もセッションも使わない)
pub async fn method_not_allowed(State(state): State<AppState>) -> Response {
    if !state.config.mcp.enabled {
        return StatusCode::NOT_FOUND.into_response();
    }
    (StatusCode::METHOD_NOT_ALLOWED, [(axum::http::header::ALLOW, "POST")]).into_response()
}

/// 本文が大きすぎる (DefaultBodyLimit で切られた) ときの JSON-RPC のエラー
fn too_large() -> Response {
    server::error(&Value::Null, -32600, "本文が大きすぎます (1 MiB まで)", StatusCode::PAYLOAD_TOO_LARGE, None)
}

/// GET /.well-known/oauth-protected-resource[/api/mcp] (RFC 9728)。OAuth を使わないときは 404
pub async fn protected_resource(State(state): State<AppState>) -> Response {
    let cfg = &state.config.mcp;
    match (&cfg.oauth_issuer, cfg.enabled) {
        (Some(issuer), true) => Json(json!({
            "resource": cfg.resource_url,
            "authorization_servers": [issuer],
            "bearer_methods_supported": ["header"],
            "resource_name": mcp::TITLE,
        }))
        .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

// ---------------------------------------------------------------------------
// 設定の API
// ---------------------------------------------------------------------------

fn is_demo(state: &AppState, me: &Member) -> bool {
    mcp::is_demo(&me.email, &state.config.mcp.demo_email_domains)
}

#[derive(sqlx::FromRow)]
struct TokenRow {
    id: Uuid,
    name: String,
    permission: String,
    expires_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

fn token_json(t: &TokenRow) -> Value {
    json!({
        "id": t.id,
        "name": t.name,
        "permission": t.permission,
        "created_at": t.created_at,
        "last_used_at": t.last_used_at,
        "expires_at": t.expires_at,
        "expired": t.expires_at <= Utc::now(),
    })
}

async fn tokens_of(state: &AppState, user_id: Uuid) -> ApiResult<Vec<TokenRow>> {
    Ok(sqlx::query_as(
        "SELECT id, name, permission, expires_at, last_used_at, created_at FROM mcp_tokens
          WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?)
}

/// GET /me/mcp: 設定の欄に出すもの (権限・接続先・トークン・最近の操作)
pub async fn settings(State(state): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    let cfg = &state.config.mcp;
    let demo = is_demo(&state, &me);
    let (access,): (String,) = sqlx::query_as("SELECT mcp_access FROM users WHERE id = $1")
        .bind(me.id)
        .fetch_one(&state.db)
        .await?;
    let (tokens, recent) = if demo {
        (Vec::new(), Vec::new())
    } else {
        let tokens = tokens_of(&state, me.id).await?.iter().map(token_json).collect();
        let rows: Vec<(DateTime<Utc>, String, bool, Option<String>)> = sqlx::query_as(
            "SELECT created_at, tool, ok, error_code FROM mcp_call_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2",
        )
        .bind(me.id)
        .bind(RECENT_CALLS)
        .fetch_all(&state.db)
        .await?;
        let recent = rows
            .into_iter()
            .map(|(at, tool, ok, code)| json!({ "at": at, "tool": tool, "title": mcp::tool_title(&tool), "ok": ok, "error_code": code }))
            .collect();
        (tokens, recent)
    };
    let sso_linked: Option<(Uuid,)> = sqlx::query_as("SELECT user_id FROM user_identities WHERE user_id = $1 AND provider = $2")
        .bind(me.id)
        .bind(crate::oidc::PROVIDER_SSO)
        .fetch_optional(&state.db)
        .await?;
    Ok(Json(json!({
        "enabled": cfg.enabled,
        "demo": demo,
        "access": if demo { "off" } else { access.as_str() },
        "endpoint": cfg.resource_url,
        "server_name": mcp::NAME,
        "oauth": cfg.oauth_issuer.is_some(),
        "sso_linked": sso_linked.is_some(),
        "tokens": tokens,
        "max_tokens": MAX_TOKENS,
        "recent_calls": recent,
    })))
}

#[derive(Deserialize)]
pub struct AccessInput {
    access: String,
}

/// PUT /me/mcp-access
pub async fn set_access(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Json(input): Json<AccessInput>,
) -> ApiResult<Json<Value>> {
    if is_demo(&state, &me) {
        return Err(ApiError::BadRequest(mcp::MSG_DEMO.into()));
    }
    if input.access != "off" && Access::parse(&input.access).is_none() {
        return Err(ApiError::BadRequest("access は off / read / read_write のどれかにしてください".into()));
    }
    sqlx::query("UPDATE users SET mcp_access = $1 WHERE id = $2")
        .bind(&input.access)
        .bind(me.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "access": input.access })))
}

/// GET /me/mcp-tokens
pub async fn list_tokens(State(state): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<Value>> {
    if is_demo(&state, &me) {
        return Ok(Json(json!([])));
    }
    Ok(Json(Value::Array(tokens_of(&state, me.id).await?.iter().map(token_json).collect())))
}

#[derive(Deserialize)]
pub struct TokenInput {
    name: String,
    permission: String,
    expires_in_days: i64,
}

/// `rwm_mcp_` + 32 バイトの乱数の base64url (43 文字)
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    format!("{}{}", mcp::TOKEN_PREFIX, Base64UrlUnpadded::encode_string(&bytes))
}

/// POST /me/mcp-tokens: 平文はこの応答で 1 回だけ返す
pub async fn create_token(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Json(input): Json<TokenInput>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    if is_demo(&state, &me) {
        return Err(ApiError::BadRequest(mcp::MSG_DEMO.into()));
    }
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 50 {
        return Err(ApiError::BadRequest("名前は 1〜50 文字にしてください".into()));
    }
    if Access::parse(&input.permission).is_none() {
        return Err(ApiError::BadRequest("permission は read / read_write のどちらかにしてください".into()));
    }
    if !EXPIRY_DAYS.contains(&input.expires_in_days) {
        return Err(ApiError::BadRequest("有効期限は 30 / 90 / 365 日のどれかにしてください".into()));
    }
    let mut tx = state.db.begin().await?;
    // 同じ人の発行を 1 つずつにして、上限を超えないようにする
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE").bind(me.id).execute(&mut *tx).await?;
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM mcp_tokens WHERE user_id = $1 AND revoked_at IS NULL")
        .bind(me.id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_TOKENS {
        return Err(ApiError::Conflict(format!("トークンは {MAX_TOKENS} 個まで作れます。使っていないものを取り消してください")));
    }
    let plain = new_token();
    let row: TokenRow = sqlx::query_as(
        "INSERT INTO mcp_tokens (user_id, name, token_hash, permission, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
         RETURNING id, name, permission, expires_at, last_used_at, created_at",
    )
    .bind(me.id)
    .bind(name)
    .bind(server::token_hash(&plain))
    .bind(&input.permission)
    .bind(input.expires_in_days as i32)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut out = token_json(&row);
    out["token"] = json!(plain);
    Ok((StatusCode::CREATED, Json(out)))
}

/// DELETE /me/mcp-tokens/:id (取り消した日時を入れる。行は記録のために残す)
pub async fn revoke_token(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let res = sqlx::query("UPDATE mcp_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL")
        .bind(id)
        .bind(me.id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_have_the_prefix_and_43_random_characters() {
        let a = new_token();
        let b = new_token();
        assert!(a.starts_with("rwm_mcp_"));
        assert_eq!(a.len(), "rwm_mcp_".len() + 43);
        assert_ne!(a, b);
    }
}
