use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub bind_addr: String,
    pub upload_dir: String,
    /// Web Push の VAPID 秘密鍵 (base64url)。未指定なら初回起動時に作って DB に保存する
    pub vapid_private_key: Option<String>,
    /// VAPID の連絡先 (mailto: か https:)。プッシュサービスが問題のある送信元に連絡するときに使う
    pub vapid_subject: String,
    /// SSO (OpenID Connect)。発行元・クライアント ID・秘密がそろったときだけ有効
    pub sso: Option<SsoConfig>,
    /// 非常用の切り替え。true なら「SSO だけ」の人にもパスワードのログインを許す (認証サーバーが止まったときなど)
    pub allow_password_for_sso_only: bool,
    /// MCP サーバー (AI アシスタントから使う窓口。README の 6.3 節・19.8 節)
    pub mcp: McpConfig,
    /// 下書きの「AI からヒントをもらう」(README の 8.9 節・19.9 節)
    pub polish: PolishConfig,
    /// 話し合いの録音の文字起こし (README の 12.1 節・19.10 節)
    pub transcribe: TranscribeConfig,
    /// ほかのオリジンのブラウザから API を呼ぶことを許すオリジン。空なら許さない
    pub cors_allowed_origins: Vec<String>,
}

/// 「AI からヒントをもらう」の設定。`ANTHROPIC_API_KEY` がなければ使えない (ボタンを出さない)
#[derive(Clone)]
pub struct PolishConfig {
    pub api_key: Option<String>,
    /// 無料プランの人が 1 か月に使える回数
    pub free_per_month: i64,
    /// 有料プランの人が 1 か月に使える回数
    pub paid_per_month: i64,
    /// 全員の合計で 1 日に始められる回数。人ごとの回数と違い、失敗した回も数える (失敗しても費用がかかるため)
    pub total_per_day: i64,
}

// API キーをログに出さない
impl std::fmt::Debug for PolishConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PolishConfig")
            .field("enabled", &self.api_key.is_some())
            .field("free_per_month", &self.free_per_month)
            .field("paid_per_month", &self.paid_per_month)
            .field("total_per_day", &self.total_per_day)
            .finish()
    }
}

impl PolishConfig {
    fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            api_key: non_empty("ANTHROPIC_API_KEY"),
            free_per_month: number("AI_POLISH_FREE_PER_MONTH", 10)?,
            paid_per_month: number("AI_POLISH_PAID_PER_MONTH", 100)?,
            total_per_day: number("AI_POLISH_TOTAL_PER_DAY", 30)?,
        })
    }
}

/// 数の環境変数。空なら既定
fn number(name: &str, default: i64) -> anyhow::Result<i64> {
    match non_empty(name) {
        None => Ok(default),
        Some(v) => v.parse().map_err(|_| anyhow::anyhow!("{name} は数で指定してください: {v}")),
    }
}

/// 録音の文字起こしの設定。`OPENAI_API_KEY` がなければ使えない (「録音」のボタンは押せない)
#[derive(Clone)]
pub struct TranscribeConfig {
    pub api_key: Option<String>,
    /// 送り先。試験で偽のサーバーに向けるときのほかは変えない
    pub base_url: String,
    pub model: String,
    /// 1 人が 1 か月に使える回数 (うまくいった回だけ数える)
    pub per_month: i64,
    /// 全員の合計で 1 日に始められる回数 (失敗した回も数える)
    pub total_per_day: i64,
}

// API キーをログに出さない
impl std::fmt::Debug for TranscribeConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TranscribeConfig")
            .field("enabled", &self.api_key.is_some())
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("per_month", &self.per_month)
            .field("total_per_day", &self.total_per_day)
            .finish()
    }
}

impl TranscribeConfig {
    fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            api_key: non_empty("OPENAI_API_KEY"),
            base_url: non_empty("OPENAI_BASE_URL").unwrap_or_else(|| "https://api.openai.com/v1".into()),
            model: non_empty("TRANSCRIBE_MODEL").unwrap_or_else(|| "gpt-transcribe".into()),
            per_month: number("TRANSCRIBE_PER_MONTH", 10)?,
            total_per_day: number("TRANSCRIBE_TOTAL_PER_DAY", 10)?,
        })
    }
}

/// MCP サーバーの設定。`MCP_ENABLED=false` (既定) なら `/mcp` と `/.well-known/oauth-protected-resource*` は 404
#[derive(Clone, Debug)]
pub struct McpConfig {
    pub enabled: bool,
    /// この MCP サーバーの正規の URL (例 https://<公開ホスト>/api/mcp)。OAuth のトークンの `aud` の確認とメタデータの `resource`。
    /// 空なら `{PUBLIC_BASE_URL}/api/mcp`
    pub resource_url: String,
    /// 認証サーバーの issuer (SSO の OIDC_ISSUER と同じ値)。None なら AI 連携トークンだけを受ける
    pub oauth_issuer: Option<String>,
    /// `Origin` ヘッダーを許すオリジン (小文字・末尾の / なし)
    pub allowed_origins: Vec<String>,
    pub rate_per_minute: u32,
    pub write_rate_per_minute: u32,
    pub rate_per_day: u32,
    /// デモ用のアカウントのメールアドレスのドメイン (AI からの利用をオンにできない。SSO の連携と同じ `OIDC_LINK_DENY_EMAIL_DOMAINS`)
    pub demo_email_domains: Vec<String>,
}

impl McpConfig {
    fn from_env() -> anyhow::Result<Self> {
        let base = non_empty("PUBLIC_BASE_URL").map(|b| b.trim_end_matches('/').to_string());
        let resource_url = non_empty("MCP_RESOURCE_URL")
            .or_else(|| base.as_ref().map(|b| format!("{b}/api/mcp")))
            .unwrap_or_default();
        // 空白かカンマで区切る
        let allowed_origins = match non_empty("MCP_ALLOWED_ORIGINS") {
            Some(v) => v
                .split(|c: char| c == ',' || c.is_whitespace())
                .map(|o| o.trim().trim_end_matches('/').to_lowercase())
                .filter(|o| !o.is_empty())
                .collect(),
            None => base.as_deref().and_then(origin_of).into_iter().collect(),
        };
        let number = |name: &str, default: u32| -> anyhow::Result<u32> {
            match non_empty(name) {
                None => Ok(default),
                Some(v) => v.parse().map_err(|_| anyhow::anyhow!("{name} は数で指定してください: {v}")),
            }
        };
        Ok(Self {
            enabled: matches!(non_empty("MCP_ENABLED").as_deref(), Some("true" | "1" | "yes")),
            resource_url,
            oauth_issuer: non_empty("MCP_OAUTH_ISSUER"),
            allowed_origins,
            rate_per_minute: number("MCP_RATE_PER_MINUTE", 60)?,
            write_rate_per_minute: number("MCP_WRITE_RATE_PER_MINUTE", 20)?,
            rate_per_day: number("MCP_RATE_PER_DAY", 1000)?,
            demo_email_domains: list_var("OIDC_LINK_DENY_EMAIL_DOMAINS", "example.com")
                .into_iter()
                .map(|d| d.to_lowercase())
                .collect(),
        })
    }
}

/// URL のオリジン (scheme://host[:port]、小文字)
pub fn origin_of(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    let origin = u.origin();
    origin.is_tuple().then(|| origin.ascii_serialization().to_lowercase())
}

/// SSO (OpenID Connect) の設定。接続先 (認証サーバー) のエンドポイントと公開鍵は、
/// 発行元の `/.well-known/openid-configuration` から読む
#[derive(Clone, Debug)]
pub struct SsoConfig {
    /// 発行元 (例: https://auth.example.com/auth/v1/)。ID トークンの `iss` と一致する必要がある
    pub issuer: String,
    pub client_id: String,
    pub client_secret: String,
    /// 外から見えるこのアプリの URL (例: https://expense.example.com)。
    /// 認証サーバーに登録するリダイレクト URI は `{public_base_url}/api/auth/sso/callback`
    pub public_base_url: String,
    /// 画面に出す名前 (ボタンの「◯◯ でログイン」)
    pub display_name: String,
    pub scope: String,
    /// true なら、2 段階認証 (ID トークンの `amr` に `mfa`) でログインした人だけを通す
    pub require_mfa: bool,
    /// モバイルアプリの戻り先として許す URL の先頭 (例: expense://, exp://)
    pub mobile_redirect_prefixes: Vec<String>,
    /// このドメインのメールアドレスの利用者には連携させない (誰でも入れるデモ用アカウント)
    pub link_deny_email_domains: Vec<String>,
}

/// カンマ区切りの環境変数を、空白を除いたリストにする
fn list_var(name: &str, default: &str) -> Vec<String> {
    env::var(name)
        .unwrap_or_else(|_| default.into())
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn non_empty(name: &str) -> Option<String> {
    env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl SsoConfig {
    fn from_env() -> anyhow::Result<Option<Self>> {
        let (Some(issuer), Some(client_id), Some(client_secret)) =
            (non_empty("OIDC_ISSUER"), non_empty("OIDC_CLIENT_ID"), non_empty("OIDC_CLIENT_SECRET"))
        else {
            return Ok(None);
        };
        let base = non_empty("PUBLIC_BASE_URL")
            .ok_or_else(|| anyhow::anyhow!("OIDC_ISSUER を使うときは PUBLIC_BASE_URL も必要です"))?;
        if !issuer.starts_with("https://") && !issuer.starts_with("http://localhost") && !issuer.starts_with("http://127.0.0.1") {
            anyhow::bail!("OIDC_ISSUER は https の URL にしてください (手元の試験だけ http://localhost を許す)");
        }
        let require_mfa = match non_empty("OIDC_REQUIRE_MFA").as_deref() {
            None => true,
            Some("true" | "1" | "yes") => true,
            Some("false" | "0" | "no") => false,
            Some(other) => anyhow::bail!("OIDC_REQUIRE_MFA は true か false です: {other}"),
        };
        Ok(Some(Self {
            issuer,
            client_id,
            client_secret,
            public_base_url: base.trim_end_matches('/').into(),
            display_name: non_empty("OIDC_DISPLAY_NAME").unwrap_or_else(|| "SSO".into()),
            scope: non_empty("OIDC_SCOPE").unwrap_or_else(|| "openid email profile".into()),
            require_mfa,
            mobile_redirect_prefixes: list_var("OIDC_MOBILE_REDIRECT_PREFIXES", "expense://,exp://"),
            link_deny_email_domains: list_var("OIDC_LINK_DENY_EMAIL_DOMAINS", "example.com")
                .into_iter()
                .map(|d| d.to_lowercase())
                .collect(),
        }))
    }

    /// 認証サーバーから戻ってくる URL (認証サーバーにリダイレクト URI として登録するもの)
    pub fn callback_url(&self) -> String {
        format!("{}/api/auth/sso/callback", self.public_base_url)
    }

    /// Web の戻り先 (Next.js がコードを交換して Cookie に入れる)
    pub fn web_return_url(&self) -> String {
        format!("{}/auth/sso/complete", self.public_base_url)
    }
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            database_url: env::var("DATABASE_URL")
                .map_err(|_| anyhow::anyhow!("DATABASE_URL is required"))?,
            jwt_secret: env::var("JWT_SECRET")
                .map_err(|_| anyhow::anyhow!("JWT_SECRET is required"))?,
            bind_addr: env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into()),
            upload_dir: env::var("UPLOAD_DIR").unwrap_or_else(|_| "./uploads".into()),
            vapid_private_key: env::var("VAPID_PRIVATE_KEY").ok(),
            vapid_subject: env::var("VAPID_SUBJECT").unwrap_or_else(|_| "mailto:admin@example.com".into()),
            sso: SsoConfig::from_env()?,
            allow_password_for_sso_only: matches!(
                non_empty("OIDC_ALLOW_PASSWORD_FOR_SSO_ONLY").as_deref(),
                Some("true" | "1" | "yes")
            ),
            mcp: McpConfig::from_env()?,
            polish: PolishConfig::from_env()?,
            transcribe: TranscribeConfig::from_env()?,
            cors_allowed_origins: list_var("CORS_ALLOWED_ORIGINS", ""),
        })
    }
}
