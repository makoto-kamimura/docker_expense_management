//! 話し合いの録音の文字起こし (README 12.1 節・19.10 節)。
//! 音声を受け取り、OpenAI の API で文字にする。音声はメモリにだけ持ち、ディスクにも DB にも書かない。
//! 文字は録音した本人だけが読め、直してからコメントに残す (残すか捨てたら消す)。

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{
    body::Bytes,
    extract::{Multipart, Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::FromRow;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    config::TranscribeConfig,
    error::{ApiError, ApiResult},
    handlers::requests::{self, load_request, permissions, reviewers_of},
    models::{Member, PurchaseRequest, RequestStatus},
    state::AppState,
};

/// 音声の大きさの上限。画面は少し手前 (9.5MB) で録音を止める
const MAX_BYTES: usize = 10 * 1024 * 1024;
/// 録音の長さ (秒)。画面は MAX_SECONDS で止める。GRACE は止めるまでのずれ
const MIN_SECONDS: i32 = 3;
const MAX_SECONDS: i32 = 45 * 60;
const GRACE_SECONDS: i32 = 60;
/// 受け取りにかけてよい時間 (送るのが遅いまま席を占めないように)
const RECEIVE_LIMIT: Duration = Duration::from_secs(120);
/// 文字起こしを待つ時間
const RUN_LIMIT: Duration = Duration::from_secs(5 * 60);
/// 全員の合計で同時に扱う数。音声をメモリに持つので絞る
static SLOTS: Semaphore = Semaphore::const_new(2);
/// 固有名詞の手がかりとして渡す言葉 1 つの長さ
const MAX_KEYWORD: usize = 100;
/// コメントに残さないまま置いておく日数
const KEEP_DAYS: i32 = 7;

/// OpenAI の API を呼ぶもの。`OPENAI_API_KEY` があるときだけ作る
pub struct Transcriber {
    http: reqwest::Client,
    url: String,
    model: String,
    key: String,
}

impl Transcriber {
    pub fn new(cfg: &TranscribeConfig) -> anyhow::Result<Option<Self>> {
        let Some(key) = cfg.api_key.clone() else {
            return Ok(None);
        };
        let http = reqwest::Client::builder()
            .timeout(RUN_LIMIT)
            .connect_timeout(Duration::from_secs(10))
            // 音声とキーを別の宛先へ送らない
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Some(Self {
            http,
            url: format!("{}/audio/transcriptions", cfg.base_url.trim_end_matches('/')),
            model: cfg.model.clone(),
            key,
        }))
    }

    async fn run(&self, audio: Bytes, format: AudioFormat, keywords: &[String]) -> Result<String, Failure> {
        let len = audio.len() as u64;
        let part = reqwest::multipart::Part::stream_with_length(audio, len)
            .file_name(format.file_name())
            .mime_str(format.mime())
            .map_err(|e| Failure::new(FAILED, format!("mime: {e}")))?;
        let mut form = reqwest::multipart::Form::new()
            .text("model", self.model.clone())
            .text("languages[]", "ja")
            .part("file", part);
        for k in keywords {
            form = form.text("keywords[]", k.clone());
        }
        let res = self.http.post(&self.url).bearer_auth(&self.key).multipart(form).send().await.map_err(|e| {
            let msg = if e.is_timeout() { TIMED_OUT } else { FAILED };
            Failure::new(msg, format!("send: {}", e.without_url()))
        })?;
        let status = res.status();
        // 本文は記録しない (会話の文字や、キーの一部が入ることがある)。エラーは種類だけを残す
        let body: Result<Value, _> = res.json().await;
        if !status.is_success() {
            let code = body.ok().map(|b| error_code(&b)).unwrap_or_default();
            return Err(Failure::new(message_for(status.as_u16()), format!("status {status} {code}")));
        }
        let body = body.map_err(|e| Failure::new(if e.is_timeout() { TIMED_OUT } else { FAILED }, "unreadable reply".into()))?;
        let text = body.get("text").and_then(Value::as_str).map(str::trim).unwrap_or_default();
        if text.is_empty() {
            return Err(Failure::new("声を聞き取れませんでした。マイクの近くで、もう一度録音してください", "empty text".into()));
        }
        Ok(text.to_string())
    }
}

const FAILED: &str = "文字にできませんでした。時間をおいて、もう一度お試しください";
const TIMED_OUT: &str = "時間内に文字にできませんでした。録音を短くして、もう一度お試しください";

/// 画面に出す文と、ログに残す理由
#[derive(Debug)]
struct Failure {
    message: &'static str,
    log: String,
}

impl Failure {
    fn new(message: &'static str, log: String) -> Self {
        Self { message, log }
    }
}

fn message_for(status: u16) -> &'static str {
    match status {
        401 | 403 => "文字起こしの設定に問題があります。サーバーの運用者に知らせてください",
        429 => "文字起こしのサービスが混み合っているか、利用額の上限に届いています。時間をおいて、もう一度お試しください",
        400 | 413 | 415 | 422 => "この録音は文字にできませんでした。もう一度録音してください",
        _ => FAILED,
    }
}

/// エラーの種類 (`error.code` か `error.type`)。英数字と `_` だけを残す
fn error_code(body: &Value) -> String {
    let e = &body["error"];
    e["code"]
        .as_str()
        .or_else(|| e["type"].as_str())
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(60)
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum AudioFormat {
    Webm,
    Mp4,
}

impl AudioFormat {
    /// 申告された種類ではなく、中身の先頭で決める
    fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
            Some(Self::Webm)
        } else if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
            Some(Self::Mp4)
        } else {
            None
        }
    }
    fn mime(self) -> &'static str {
        match self {
            Self::Webm => "audio/webm",
            Self::Mp4 => "audio/mp4",
        }
    }
    fn file_name(self) -> &'static str {
        match self {
            Self::Webm => "audio.webm",
            Self::Mp4 => "audio.mp4",
        }
    }
}

/// 固有名詞を正しく書かせるための言葉。人とグループの名前は入れない。
/// 改行と `<` `>` があると API が要求ごと断るので除く
fn keywords(req: &PurchaseRequest) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in [Some(req.title.as_str()), req.product_name.as_deref(), Some(req.seller.as_str())].into_iter().flatten() {
        let v: String = v.chars().map(|c| if c.is_control() || c == '<' || c == '>' { ' ' } else { c }).collect();
        let v: String = v.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_KEYWORD).collect();
        if !v.is_empty() && !out.contains(&v) {
            out.push(v);
        }
    }
    out
}

#[derive(Debug, Serialize)]
pub struct Quota {
    pub limit: i64,
    pub used: i64,
    pub remaining: i64,
    pub resets_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct TranscriptStatus {
    /// サーバーに API キーがある (キーそのものは返さない)
    pub enabled: bool,
    /// この人が使える
    pub allowed: bool,
    pub quota: Option<Quota>,
    pub max_seconds: i32,
}

/// 今月 (日本時間) の回数。うまくいった回と、動いている回を数える
async fn quota<'e, E: sqlx::PgExecutor<'e>>(db: E, cfg: &TranscribeConfig, user_id: Uuid) -> ApiResult<Quota> {
    let (used, resets_at): (i64, DateTime<Utc>) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM transcript_runs
                  WHERE user_id = $1 AND status IN ('running', 'done')
                    AND created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')),
                ((date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') + interval '1 month') AT TIME ZONE 'Asia/Tokyo')",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;
    let limit = cfg.per_month;
    Ok(Quota { limit, used, remaining: (limit - used).max(0), resets_at })
}

fn allowed(state: &AppState, me: &Member) -> bool {
    !crate::mcp::is_demo(&me.email, &state.config.mcp.demo_email_domains)
}

/// GET /ai/transcripts : 録音できるかと、今月の回数
pub async fn status(State(state): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<TranscriptStatus>> {
    let enabled = state.transcriber.is_some();
    let allowed = allowed(&state, &me);
    let quota = if enabled && allowed { Some(quota(&state.db, &state.config.transcribe, me.id).await?) } else { None };
    Ok(Json(TranscriptStatus { enabled, allowed, quota, max_seconds: MAX_SECONDS }))
}

#[derive(Debug, Deserialize)]
pub struct StartQuery {
    /// 録音の長さ (秒)
    seconds: i32,
}

#[derive(Debug, Serialize)]
pub struct Created {
    pub id: Uuid,
}

fn check_seconds(seconds: i32) -> ApiResult<()> {
    if seconds < MIN_SECONDS {
        return Err(ApiError::BadRequest(format!("録音が短すぎます（{MIN_SECONDS}秒以上）")));
    }
    if seconds > MAX_SECONDS + GRACE_SECONDS {
        return Err(ApiError::BadRequest(format!("録音は{}分までです", MAX_SECONDS / 60)));
    }
    Ok(())
}

async fn receive(multipart: &mut Multipart) -> ApiResult<Bytes> {
    let field = multipart
        .next_field()
        .await?
        .ok_or_else(|| ApiError::BadRequest("file field missing".into()))?;
    Ok(field.bytes().await?)
}

async fn drain(multipart: &mut Multipart) {
    while let Ok(Some(mut field)) = multipart.next_field().await {
        while let Ok(Some(_)) = field.chunk().await {}
    }
}

/// POST /requests/:id/transcripts?seconds= : 音声を受け付けて文字起こしを始め、ID を返す
pub async fn start(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(request_id): Path<Uuid>,
    Query(q): Query<StartQuery>,
    mut multipart: Multipart,
) -> ApiResult<Json<Created>> {
    let Some(client) = state.transcriber.clone() else {
        return Err(ApiError::NotFound);
    };
    if !allowed(&state, &me) {
        return Err(ApiError::Forbidden);
    }
    let req = load_request(&state, &me, request_id).await?;
    let reviewers = reviewers_of(&state, request_id).await?;
    if !permissions(&me, &req, &reviewers).can_comment {
        return Err(ApiError::Forbidden);
    }
    // 下書きにはやり取りの欄がなく、残しても見えない
    if req.status == RequestStatus::Draft {
        return Err(ApiError::Conflict("下書きでは録音を使えません。レビューを依頼すると使えます".into()));
    }
    check_seconds(q.seconds)?;

    // 音声を読み込む前に席を取る (メモリに持つ音声の数を抑える)。文字起こしが終わるまで持つ
    let Ok(slot) = SLOTS.try_acquire() else {
        // 読まずに返すと送る側の接続が切れ、理由が届かないので、持たずに読み捨てる
        let _ = tokio::time::timeout(RECEIVE_LIMIT, drain(&mut multipart)).await;
        return Err(ApiError::TooManyRequests("ほかの録音を文字にしています。少し待ってから、もう一度お試しください".into()));
    };
    let audio = tokio::time::timeout(RECEIVE_LIMIT, receive(&mut multipart))
        .await
        .map_err(|_| ApiError::BadRequest("録音を受け取るのに時間がかかりすぎました。通信のよいところで、もう一度お試しください".into()))??;
    if audio.len() > MAX_BYTES {
        return Err(ApiError::BadRequest("録音が大きすぎます (最大10MB)".into()));
    }
    let format = AudioFormat::sniff(&audio).ok_or_else(|| ApiError::BadRequest("この形式の録音は使えません".into()))?;

    let id = reserve(&state, me.id, request_id, q.seconds, audio.len()).await?;
    let who = me.id.to_string()[..8].to_string();
    let bytes = audio.len();
    tracing::info!(user = %who, run = %id, seconds = q.seconds, bytes, "transcript started");
    let words = keywords(&req);
    let db = state.db.clone();
    tokio::spawn(async move {
        let _slot = slot;
        let started = Instant::now();
        let result = client.run(audio, format, &words).await;
        let secs = started.elapsed().as_secs();
        match &result {
            Ok(_) => tracing::info!(user = %who, run = %id, secs, "transcript done"),
            Err(f) => tracing::warn!(user = %who, run = %id, secs, "transcript failed: {}", f.log),
        }
        if let Err(e) = finish(&db, id, result.map_err(|f| f.message)).await {
            tracing::error!(run = %id, "transcript not saved: {e}");
        }
    });
    Ok(Json(Created { id }))
}

/// 回数を確かめて 1 回分を取っておく (同時に押しても上限を超えないよう、人ごと → 全体の順にロックする)
async fn reserve(state: &AppState, user_id: Uuid, request_id: Uuid, seconds: i32, bytes: usize) -> ApiResult<Uuid> {
    let cfg = &state.config.transcribe;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('transcript:' || $1::text, 0))")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let (running,): (bool,) =
        sqlx::query_as("SELECT EXISTS (SELECT 1 FROM transcript_runs WHERE user_id = $1 AND status = 'running')")
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;
    if running {
        return Err(ApiError::TooManyRequests("前の録音をまだ文字にしています。終わってから、もう一度お試しください".into()));
    }
    let q = quota(&mut *tx, cfg, user_id).await?;
    if q.remaining <= 0 {
        return Err(ApiError::TooManyRequests(format!(
            "今月の文字起こしの回数（月 {} 回）を使い切りました。来月 1 日にまた使えます",
            q.limit
        )));
    }
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('transcript_total', 0))")
        .execute(&mut *tx)
        .await?;
    // 全員の合計。失敗しても費用がかかることがあるので、失敗した回も数える
    let (today,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM transcript_runs
          WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')",
    )
    .fetch_one(&mut *tx)
    .await?;
    if today >= cfg.total_per_day {
        tracing::warn!(limit = cfg.total_per_day, "transcript daily total reached");
        return Err(ApiError::TooManyRequests("今日は文字起こしの利用が多いため、受け付けを止めています。明日またお試しください".into()));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO transcript_runs (id, user_id, status, seconds, bytes) VALUES ($1, $2, 'running', $3, $4)")
        .bind(id)
        .bind(user_id)
        .bind(seconds)
        .bind(i32::try_from(bytes).unwrap_or(i32::MAX))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO transcripts (id, request_id) VALUES ($1, $2)")
        .bind(id)
        .bind(request_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(id)
}

/// 結果を残す。待つ間に捨てられていれば、文字は残らない
async fn finish(db: &sqlx::PgPool, id: Uuid, result: Result<String, &'static str>) -> Result<(), sqlx::Error> {
    let (status, body, error) = match &result {
        Ok(text) => ("done", Some(text.as_str()), None),
        Err(message) => ("failed", None, Some(*message)),
    };
    let mut tx = db.begin().await?;
    sqlx::query("UPDATE transcripts SET body = $2, error = $3 WHERE id = $1")
        .bind(id)
        .bind(body)
        .bind(error)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE transcript_runs SET status = $2, finished_at = now() WHERE id = $1")
        .bind(id)
        .bind(status)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[derive(Debug, Serialize, FromRow)]
pub struct Transcript {
    pub id: Uuid,
    /// running / done / failed
    pub status: String,
    pub seconds: i32,
    pub body: Option<String>,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// GET /requests/:id/transcripts : 自分の、まだコメントに残していない文字起こし
pub async fn list(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(request_id): Path<Uuid>,
) -> ApiResult<Json<Vec<Transcript>>> {
    load_request(&state, &me, request_id).await?;
    let rows = sqlx::query_as(
        "SELECT t.id, r.status, r.seconds, t.body, t.error, t.created_at
           FROM transcripts t JOIN transcript_runs r ON r.id = t.id
          WHERE t.request_id = $1 AND r.user_id = $2 ORDER BY t.created_at",
    )
    .bind(request_id)
    .bind(me.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct CommentInput {
    /// 本人が直した文
    body: String,
}

/// POST /transcripts/:id/comment : 直した文をコメントに残し、文字起こしを消す
pub async fn comment(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<CommentInput>,
) -> ApiResult<Json<Value>> {
    let (request_id,): (Uuid,) = sqlx::query_as(
        "SELECT t.request_id FROM transcripts t JOIN transcript_runs r ON r.id = t.id
          WHERE t.id = $1 AND r.user_id = $2 AND r.status = 'done'",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let comment_id = requests::post_transcript(&state, &me, request_id, &input.body, id).await?;
    Ok(Json(json!({ "comment_id": comment_id })))
}

/// DELETE /transcripts/:id : 捨てる
pub async fn discard(State(state): State<AppState>, AuthUser(me): AuthUser, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    let n = sqlx::query("DELETE FROM transcripts t USING transcript_runs r WHERE r.id = t.id AND t.id = $1 AND r.user_id = $2")
        .bind(id)
        .bind(me.id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "deleted": id })))
}

/// コメントに残さないまま日がたった文字起こしを消す
pub async fn prune(db: &sqlx::PgPool) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query("DELETE FROM transcripts WHERE created_at < now() - make_interval(days => $1)")
        .bind(KEEP_DAYS)
        .execute(db)
        .await?
        .rows_affected())
}

pub type SharedTranscriber = Option<Arc<Transcriber>>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_is_decided_by_content() {
        assert_eq!(AudioFormat::sniff(b"\x1A\x45\xDF\xA3rest"), Some(AudioFormat::Webm));
        assert_eq!(AudioFormat::sniff(b"\0\0\0\x1cftypiso5\0\0"), Some(AudioFormat::Mp4));
        assert_eq!(AudioFormat::sniff(b"RIFF\0\0\0\0WAVEfmt "), None);
        assert_eq!(AudioFormat::sniff(b"ftyp"), None);
        assert_eq!(AudioFormat::sniff(b""), None);
    }

    #[test]
    fn seconds_have_both_limits() {
        assert!(check_seconds(MIN_SECONDS - 1).is_err());
        assert!(check_seconds(MIN_SECONDS).is_ok());
        assert!(check_seconds(MAX_SECONDS + GRACE_SECONDS).is_ok());
        assert!(check_seconds(MAX_SECONDS + GRACE_SECONDS + 1).is_err());
        assert!(check_seconds(-1).is_err());
    }

    #[test]
    fn error_code_never_carries_free_text() {
        let body = json!({ "error": { "code": "invalid_api_key", "message": "Incorrect API key provided: sk-abc" } });
        assert_eq!(error_code(&body), "invalid_api_key");
        assert_eq!(error_code(&json!({ "error": { "type": "a b<c>\n" } })), "abc");
        assert_eq!(error_code(&json!("x")), "");
    }

    #[test]
    fn no_key_means_no_client() {
        let mut cfg = TranscribeConfig {
            api_key: None,
            base_url: "https://api.example.com/v1/".into(),
            model: "m".into(),
            per_month: 10,
            total_per_day: 10,
        };
        assert!(Transcriber::new(&cfg).unwrap().is_none());
        cfg.api_key = Some("secret-key".into());
        assert_eq!(Transcriber::new(&cfg).unwrap().unwrap().url, "https://api.example.com/v1/audio/transcriptions");
        assert!(!format!("{cfg:?}").contains("secret-key"));
    }
}
