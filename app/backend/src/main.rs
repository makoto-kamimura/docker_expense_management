mod auth;
mod config;
mod error;
mod handlers;
mod live;
mod login_throttle;
mod mcp;
mod migrate;
mod models;
mod oidc;
mod previews;
mod push;
mod seed;
mod state;

use std::net::SocketAddr;

use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderValue},
    routing::{delete, get, post, put},
    Router,
};
use tower_http::{
    cors::{Any, CorsLayer},
    trace::TraceLayer,
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

use crate::{config::Config, state::AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();

    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn")))
        .with(tracing_subscriber::fmt::layer())
        .init();

    let cfg = Config::from_env()?;
    let mut state = AppState::new(cfg.clone()).await?;

    migrate::run(&state.db).await?;
    match push::load_vapid(&state.db, cfg.vapid_private_key.as_deref(), &cfg.vapid_subject).await {
        Ok(v) => state.vapid = Some(std::sync::Arc::new(v)),
        Err(e) => tracing::warn!("web push is disabled: {e:#}"),
    }
    seed::seed(&state).await?;
    // 既存の稟議の URL のプレビューをバックグラウンドで取得する
    previews::backfill(&state).await?;

    // 稟議の変更を、開いている画面へ知らせる (README 9.3 節)
    tokio::spawn(live::listen(state.db.clone(), state.changes.clone()));

    // MCP の呼び出しの記録 (90 日) とべき等のキー (24 時間) を毎日消す
    if cfg.mcp.enabled {
        let db = state.db.clone();
        tokio::spawn(async move {
            let mut every_day = tokio::time::interval(std::time::Duration::from_secs(24 * 60 * 60));
            loop {
                every_day.tick().await;
                match mcp::server::prune(&db).await {
                    Ok((logs, keys)) => tracing::info!("mcp prune: {logs} call logs, {keys} idempotency keys"),
                    Err(e) => tracing::warn!("mcp prune failed: {e:#}"),
                }
            }
        });
    }

    // コメントに残さないままの文字起こしを、起動したときと毎日消す
    {
        let db = state.db.clone();
        tokio::spawn(async move {
            let mut every_day = tokio::time::interval(std::time::Duration::from_secs(24 * 60 * 60));
            loop {
                every_day.tick().await;
                if let Err(e) = handlers::transcripts::prune(&db).await {
                    tracing::warn!("transcript prune failed: {e}");
                }
            }
        });
    }

    let app = Router::new()
        .route("/health", get(handlers::health::health))
        // MCP (nginx が /api を外して渡す。公開 URL は {PUBLIC_BASE_URL}/api/mcp)
        .route(
            "/mcp",
            post(handlers::mcp::endpoint)
                .get(handlers::mcp::method_not_allowed)
                .delete(handlers::mcp::method_not_allowed)
                .layer(DefaultBodyLimit::max(mcp::server::MAX_BODY)),
        )
        .route("/.well-known/oauth-protected-resource", get(handlers::mcp::protected_resource))
        .route("/.well-known/oauth-protected-resource/api/mcp", get(handlers::mcp::protected_resource))
        .route("/me/mcp", get(handlers::mcp::settings))
        .route("/me/mcp-access", put(handlers::mcp::set_access))
        .route("/me/mcp-tokens", get(handlers::mcp::list_tokens).post(handlers::mcp::create_token))
        .route("/me/mcp-tokens/:id", delete(handlers::mcp::revoke_token))
        .route("/auth/register", post(handlers::auth::register))
        .route("/auth/login", post(handlers::auth::login))
        .route("/auth/refresh", post(handlers::auth::refresh))
        .route("/me", get(handlers::auth::me).put(handlers::auth::update_me))
        .route("/me/onboarded", post(handlers::auth::complete_onboarding))
        // SSO (OpenID Connect)。OIDC_ISSUER などが未設定なら 404
        .route("/auth/providers", get(handlers::sso::providers))
        .route("/auth/sso/start", get(handlers::sso::start))
        .route("/auth/sso/callback", get(handlers::sso::callback))
        .route("/auth/sso/exchange", post(handlers::sso::exchange))
        .route("/me/identities", get(handlers::sso::identities))
        .route("/me/identities/sso", delete(handlers::sso::unlink_sso))
        .route("/me/identities/sso/intent", post(handlers::sso::intent))
        .route("/me/sso-only", put(handlers::sso::set_sso_only))
        .route("/ocr", post(handlers::ocr::scan))
        .route("/ai/polish", get(handlers::polish::status).post(handlers::polish::start))
        .route("/ai/polish/:id", get(handlers::polish::result))
        .route("/ai/transcripts", get(handlers::transcripts::status))
        .route("/transcripts/:id", delete(handlers::transcripts::discard))
        .route("/transcripts/:id/comment", post(handlers::transcripts::comment))
        .route("/family", get(handlers::family::get).put(handlers::family::update))
        .route("/family/invite-code", post(handlers::family::regenerate_invite_code))
        .route("/family/members", get(handlers::family::members))
        .route("/family/members/:user_id", put(handlers::family::update_member))
        .route("/family/members/:user_id/contributions", get(handlers::chores::member_contributions))
        .route("/chores", get(handlers::chores::list).post(handlers::chores::create))
        .route("/chores/order", put(handlers::chores::reorder))
        .route("/chores/:id", put(handlers::chores::update))
        .route(
            "/chores/:id/commit",
            post(handlers::chores::commit).delete(handlers::chores::uncommit),
        )
        .route(
            "/chores/:id/images",
            post(handlers::chores::upload_image).layer(DefaultBodyLimit::max(handlers::attachments::UPLOAD_BODY_LIMIT)),
        )
        .route(
            "/chore-images/:id",
            get(handlers::chores::image)
                .put(handlers::chores::update_image)
                .delete(handlers::chores::delete_image),
        )
        .route("/dashboard", get(handlers::dashboard::get))
        .route("/notifications", get(handlers::notifications::list))
        .route("/notifications/unread-count", get(handlers::notifications::unread))
        .route("/notifications/read-all", post(handlers::notifications::read_all))
        .route("/notifications/:id/read", post(handlers::notifications::read_one))
        .route("/push/public-key", get(handlers::notifications::public_key))
        .route(
            "/push/subscriptions",
            post(handlers::notifications::subscribe).delete(handlers::notifications::unsubscribe),
        )
        .route("/requests", get(handlers::requests::list).post(handlers::requests::create))
        .route("/requests/counts", get(handlers::requests::counts))
        .route("/requests/graph", get(handlers::requests::graph))
        .route(
            "/requests/:id",
            get(handlers::requests::get_one)
                .put(handlers::requests::update)
                .delete(handlers::requests::delete),
        )
        .route("/requests/:id/events", get(live::events))
        .route("/requests/:id/submit", post(handlers::requests::submit))
        .route("/requests/:id/approve", post(handlers::requests::approve))
        .route("/requests/:id/reject", post(handlers::requests::reject))
        .route("/requests/:id/merge", post(handlers::requests::merge))
        .route("/requests/:id/purchase", post(handlers::requests::mark_purchased))
        .route("/requests/:id/close", post(handlers::requests::close))
        .route("/requests/:id/reopen", post(handlers::requests::reopen))
        .route("/requests/:id/comments", post(handlers::requests::comment))
        .route(
            "/requests/:id/transcripts",
            get(handlers::transcripts::list)
                .post(handlers::transcripts::start)
                .layer(DefaultBodyLimit::max(handlers::attachments::UPLOAD_BODY_LIMIT)),
        )
        .route("/requests/:id/labels", put(handlers::labels::set_request_labels))
        .route("/requests/:id/assignee", put(handlers::requests::set_assignee))
        .route("/labels", get(handlers::labels::list).post(handlers::labels::create))
        .route("/labels/:id", put(handlers::labels::update).delete(handlers::labels::delete))
        .route("/request-types", get(handlers::request_types::list).post(handlers::request_types::create))
        .route("/request-types/order", put(handlers::request_types::reorder))
        .route("/request-types/:id", put(handlers::request_types::update).delete(handlers::request_types::delete))
        .route(
            "/requests/:id/attachments",
            post(handlers::attachments::upload).layer(DefaultBodyLimit::max(handlers::attachments::UPLOAD_BODY_LIMIT)),
        )
        .route(
            "/attachments/:id",
            get(handlers::attachments::download).delete(handlers::attachments::delete),
        )
        .route("/attachments/:id/link", get(handlers::attachments::link))
        .route("/attachments/:id/raw", get(handlers::attachments::raw))
        .route("/link-previews/:id/image", get(handlers::link_previews::image))
        .with_state(state)
        .layer(cors_layer(&cfg.cors_allowed_origins)?)
        .layer(TraceLayer::new_for_http());

    let addr: SocketAddr = cfg.bind_addr.parse()?;
    tracing::info!("listening on {addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

/// Web は Next.js のサーバーから、モバイルアプリはブラウザを通さずに API を呼ぶので、ふだんは CORS が要らない。
/// Expo の Web 版で開発するときなどに、設定したオリジンだけを許す
fn cors_layer(origins: &[String]) -> anyhow::Result<CorsLayer> {
    let origins = origins
        .iter()
        .map(|o| o.parse().map_err(|_| anyhow::anyhow!("CORS_ALLOWED_ORIGINS のオリジンが正しくありません: {o}")))
        .collect::<anyhow::Result<Vec<HeaderValue>>>()?;
    Ok(CorsLayer::new()
        .allow_origin(origins)
        .allow_methods(Any)
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]))
}
