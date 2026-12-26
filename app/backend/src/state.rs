use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;

use sqlx::PgPool;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::{config::Config, handlers::transcripts::{SharedTranscriber, Transcriber}, mcp::oauth::OAuthVerifier, oidc::OidcClient, push::Vapid};

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Config,
    /// Web Push の鍵 (マイグレーション後に読み込む。読めなければ None で、アプリ内の通知だけになる)
    pub vapid: Option<Arc<Vapid>>,
    /// SSO (OpenID Connect)。設定がなければ None で、SSO のエンドポイントは 404 になる
    pub oidc: Option<Arc<OidcClient>>,
    /// MCP の OAuth のアクセストークンの検証。MCP_OAUTH_ISSUER がなければ None で、AI 連携トークンだけを受け付ける
    pub mcp_oauth: Option<Arc<OAuthVerifier>>,
    /// 「AI からヒントをもらう」で使う Claude の API のクライアント。ANTHROPIC_API_KEY がなければ None
    pub claude: Option<anthropic::Client>,
    /// 録音の文字起こしで使う OpenAI の API。OPENAI_API_KEY がなければ None
    pub transcriber: SharedTranscriber,
    /// 変わった稟議の ID (crate::live が DB の知らせを流し、開いている画面への SSE が受け取る)
    pub changes: broadcast::Sender<Uuid>,
}

impl AppState {
    pub async fn new(config: Config) -> anyhow::Result<Self> {
        let db = PgPoolOptions::new()
            .max_connections(10)
            .connect(&config.database_url)
            .await?;

        tokio::fs::create_dir_all(&config.upload_dir).await.ok();

        let oidc = match &config.sso {
            Some(sso) => Some(Arc::new(OidcClient::new(sso.clone())?)),
            None => None,
        };

        let mcp_oauth = match (&config.mcp.oauth_issuer, config.mcp.enabled) {
            (Some(issuer), true) => Some(Arc::new(OAuthVerifier::new(issuer.clone(), config.mcp.resource_url.clone())?)),
            _ => None,
        };

        let (changes, _) = broadcast::channel(crate::live::BUFFER);

        let claude = match &config.polish.api_key {
            Some(key) => Some(anthropic::Client::new(key.clone())?),
            None => None,
        };

        let transcriber = Transcriber::new(&config.transcribe)?.map(Arc::new);

        Ok(Self { db, config, vapid: None, oidc, mcp_oauth, claude, transcriber, changes })
    }
}
