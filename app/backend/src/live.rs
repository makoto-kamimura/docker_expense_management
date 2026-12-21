//! 稟議の変更を、開いている画面へすぐに知らせる (README 9.3 節)。
//!
//! 稟議とそのコメント・操作履歴などの表が変わると、DB のトリガーが `request_changed` に稟議の ID を流す
//! (migrate.rs の notify_request_changed)。API はそれを 1 本の接続で LISTEN し、プロセスの中で配る。
//! 画面は `GET /requests/:id/events` (Server-Sent Events) をつないでおき、`changed` が来たら読み直す。
//! 知らせには中身を載せない (見てよいかは、読み直すときの API がいつもどおり確かめる)

use std::{convert::Infallible, time::Duration};

use axum::{
    extract::{Path, State},
    http::{header, HeaderName},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse,
    },
};
use sqlx::{postgres::PgListener, PgPool};
use tokio::sync::broadcast;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use uuid::Uuid;

use crate::{auth::AuthUser, error::ApiResult, handlers::requests::load_request, state::AppState};

/// トリガーが知らせる先 (migrate.rs と同じ名前)
const CHANNEL: &str = "request_changed";
/// プロセスの中で配る知らせの数。追いつけなかった画面には「変わった」とだけ送る
pub const BUFFER: usize = 256;
/// 何も変わらないときも、この間隔で空の行を送り、途中のプロキシに接続を切られないようにする
const KEEP_ALIVE: Duration = Duration::from_secs(20);
/// 切れたときに、ブラウザがつなぎ直すまでの間
const RETRY: Duration = Duration::from_secs(5);

/// DB の知らせを受け、`tx` に稟議の ID を流し続ける。接続が切れたらつなぎ直す
pub async fn listen(db: PgPool, tx: broadcast::Sender<Uuid>) {
    loop {
        if let Err(e) = forward(&db, &tx).await {
            tracing::warn!("live: listen failed, retrying: {e:#}");
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

async fn forward(db: &PgPool, tx: &broadcast::Sender<Uuid>) -> anyhow::Result<()> {
    let mut listener = PgListener::connect_with(db).await?;
    listener.listen(CHANNEL).await?;
    loop {
        let n = listener.recv().await?;
        if let Ok(id) = n.payload().parse::<Uuid>() {
            // 誰もつないでいなければ送り先がないだけ (エラーにしない)
            let _ = tx.send(id);
        }
    }
}

/// 稟議 `id` が変わるたびに `changed` を送る。見られない稟議は 404
pub async fn events(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    load_request(&state, &me, id).await?;
    let changes = BroadcastStream::new(state.changes.subscribe()).filter_map(move |m| match m {
        Ok(changed) if changed != id => None,
        // 追いつけずに知らせを落としたときも、この稟議が変わったかもしれないので読み直してもらう
        _ => Some(Ok::<_, Infallible>(Event::default().event("changed").data(id.to_string()))),
    });
    // つないだらすぐに 1 行送る。中継する Web (Next.js) は最初の 1 行が届くまで応答を始めないため、
    // これがないと最初の空の行 (KEEP_ALIVE) まで画面が「つながった」と分からない
    let ready = tokio_stream::once(Ok(Event::default().retry(RETRY).comment("ready")));
    let sse = Sse::new(ready.chain(changes)).keep_alive(KeepAlive::new().interval(KEEP_ALIVE));
    // nginx などのプロキシに、溜めずにそのまま流すよう伝える
    Ok(([(HeaderName::from_static("x-accel-buffering"), "no"), (header::CACHE_CONTROL, "no-cache")], sse))
}
