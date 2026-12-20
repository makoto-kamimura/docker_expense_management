use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::{json, Value};
use sqlx::{PgConnection, PgExecutor};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    handlers::{
        chores,
        labels::{labels_of, replace_labels},
        notifications::{self, notify, notify_users, Notify, Parties},
        request_types,
    },
    previews, push,
    models::{
        ActionInput, AssigneeInput, LinkPreview, RequestCategory, AlternativeInput, AlternativeProduct, Attachment, CommentInput,
        ListQuery, Member, PendingReply, Permissions, PurchaseInput, PurchaseRequest, ReplyAsk, RequestDetail, RequestInput,
        RequestKind, RequestCounts, RequestListItem, RequestRef, RequestStatus, Reviewer, ReviewerDecision, StatusCounts,
        TimelineEntry, TurnCounts, UserRef,
    },
    state::AppState,
};

/// 比較の候補の 1 行（名前・金額・URL・メモ）。変更履歴の差分を取るのに使う
type AlternativeRow = (String, Option<i64>, Option<String>, Option<String>);

const MAX_PRICE: i64 = 1_000_000_000_000;
const MAX_ALTERNATIVES: usize = 20;
/// 理由・メモ・承認後のタスク・コメントの上限 (文字数。日本語は 1 文字 3 バイトなのでバイト数では数えない)
const MAX_TEXT: usize = 20_000;
const MAX_TITLE: usize = 200;

// ---------------------------------------------------------------------------
// 共通
// ---------------------------------------------------------------------------

/// 同じ家族の申請を取得する。他の家族の申請と、他人の Draft は存在しない扱い。
pub async fn load_request(state: &AppState, me: &Member, id: Uuid) -> ApiResult<PurchaseRequest> {
    let req: PurchaseRequest =
        sqlx::query_as("SELECT * FROM purchase_requests WHERE id = $1 AND family_id = $2")
            .bind(id)
            .bind(me.family_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    if req.status == RequestStatus::Draft && req.requester_id != me.id {
        return Err(ApiError::NotFound);
    }
    Ok(req)
}

fn reviewer_ids(reviewers: &[Reviewer]) -> Vec<Uuid> {
    reviewers.iter().map(|r| r.id).collect()
}

/// 通知の受け取り手を決めるための当事者
fn parties<'a>(r: &PurchaseRequest, reviewer_ids: &'a [Uuid]) -> Parties<'a> {
    Parties { requester_id: r.requester_id, reviewer_ids, assignee_id: r.assignee_id }
}

pub async fn reviewers_of(state: &AppState, request_id: Uuid) -> ApiResult<Vec<Reviewer>> {
    Ok(sqlx::query_as(
        "SELECT u.id, u.name, u.avatar_url, rr.decision, rr.decided_at
           FROM request_reviewers rr JOIN users u ON u.id = rr.user_id
          WHERE rr.request_id = $1 ORDER BY u.name",
    )
    .bind(request_id)
    .fetch_all(&state.db)
    .await?)
}

/// ログインユーザーが今この申請に対してできること。API のチェックと画面のボタン表示の両方に使う。
pub fn permissions(me: &Member, r: &PurchaseRequest, reviewers: &[Reviewer]) -> Permissions {
    use RequestStatus::*;
    let is_requester = r.requester_id == me.id;
    let is_reviewer = reviewers.iter().any(|x| x.id == me.id);
    let is_assignee = r.assignee_id == Some(me.id);
    // マージされたあとに動く人 (担当者。いなければ申請者)
    let is_actor = r.actor_id() == me.id;
    let s = r.status;
    let has_approval_tasks = r.approval_tasks.as_deref().is_some_and(|t| !t.trim().is_empty());
    Permissions {
        can_edit: is_requester && s.is_editable(),
        can_submit: is_requester && s == Draft && !reviewers.is_empty(),
        can_approve: is_reviewer && s.is_in_review(),
        can_reject: is_reviewer && (s.is_in_review() || s == Approved),
        can_merge: (is_requester || is_reviewer) && s == Approved,
        can_mark_purchased: is_actor && s == Merged,
        can_close: is_requester && s != Draft && !s.is_finished(),
        // 申請者は自分の稟議を、管理者はグループの稟議を、状態に関係なく消せる (他人の下書きはそもそも見えない)
        can_delete: is_requester || me.is_admin,
        can_comment: s != Draft || is_requester,
        can_upload_evidence: is_requester && !s.is_finished(),
        can_upload_receipt: (is_requester || is_actor) && matches!(s, Merged | Purchased),
        // クローズ (却下・取り下げ) は当事者が戻せる。承認後は、お願いが済んでいないときに申請者だけが戻せる
        can_reopen: ((is_requester || is_reviewer) && s == Closed)
            || (is_requester && matches!(s, Approved | Merged) && has_approval_tasks),
        can_label: is_requester || is_reviewer,
        can_assign: (is_requester || is_reviewer || is_assignee) && !s.is_finished(),
    }
}

/// 操作できない理由に応じたエラー。当事者でなければ 403、状態が合わなければ 409。
fn deny(is_party: bool) -> ApiError {
    if is_party {
        ApiError::Conflict("今の状態ではこの操作はできません".into())
    } else {
        ApiError::Forbidden
    }
}

pub async fn log_activity<'e, E: PgExecutor<'e>>(
    e: E,
    request_id: Uuid,
    user_id: Uuid,
    action: &str,
    metadata: Value,
) -> ApiResult<()> {
    sqlx::query("INSERT INTO activities (request_id, user_id, action, metadata) VALUES ($1, $2, $3, $4)")
        .bind(request_id)
        .bind(user_id)
        .bind(action)
        .bind(metadata)
        .execute(e)
        .await?;
    Ok(())
}

/// コメントを残し、書いた人宛ての返事のお願い (まだ返事をしていないもの) を返事済みにする。
/// コメントの ID と、返事を受け取る人 (お願いした人) を返す
async fn add_comment(
    conn: &mut PgConnection,
    request_id: Uuid,
    user_id: Uuid,
    body: &str,
    via: Option<&str>,
) -> ApiResult<(Uuid, Vec<Uuid>)> {
    let (id,): (Uuid,) =
        sqlx::query_as("INSERT INTO comments (request_id, user_id, body, via) VALUES ($1, $2, $3, $4) RETURNING id")
            .bind(request_id)
            .bind(user_id)
            .bind(body)
            .bind(via)
        .fetch_one(&mut *conn)
        .await?;
    let askers: Vec<(Option<Uuid>,)> = sqlx::query_as(
        "UPDATE reply_requests q SET answered_at = now()
           FROM comments c
          WHERE c.id = q.comment_id AND q.request_id = $1 AND q.user_id = $2 AND q.answered_at IS NULL
          RETURNING c.user_id",
    )
    .bind(request_id)
    .bind(user_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut askers: Vec<Uuid> = askers.into_iter().filter_map(|(a,)| a).collect();
    askers.sort();
    askers.dedup();
    Ok((id, askers))
}

/// 退会したメンバーは None
fn user_ref(id: Option<Uuid>, name: Option<String>, avatar_url: Option<String>) -> Option<UserRef> {
    id.zip(name).map(|(id, name)| UserRef { id, name, avatar_url })
}

async fn timeline(state: &AppState, request_id: Uuid) -> ApiResult<Vec<TimelineEntry>> {
    type Row = (Uuid, String, chrono::DateTime<chrono::Utc>, Option<Uuid>, Option<String>, Option<String>, Option<String>);
    let comments: Vec<Row> = sqlx::query_as(
        "SELECT c.id, c.body, c.created_at, u.id, u.name, u.avatar_url, c.via
           FROM comments c LEFT JOIN users u ON u.id = c.user_id
          WHERE c.request_id = $1",
    )
    .bind(request_id)
    .fetch_all(&state.db)
    .await?;
    type EventRow = (Uuid, String, Value, chrono::DateTime<chrono::Utc>, Option<Uuid>, Option<String>, Option<String>);
    let events: Vec<EventRow> = sqlx::query_as(
        "SELECT a.id, a.action, a.metadata, a.created_at, u.id, u.name, u.avatar_url
           FROM activities a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.request_id = $1",
    )
    .bind(request_id)
    .fetch_all(&state.db)
    .await?;
    // コメントで返事をお願いした相手 (コメントごと)
    type AskRow = (Uuid, Uuid, String, Option<String>, Option<chrono::DateTime<chrono::Utc>>);
    let asks: Vec<AskRow> = sqlx::query_as(
        "SELECT q.comment_id, u.id, u.name, u.avatar_url, q.answered_at
           FROM reply_requests q JOIN users u ON u.id = q.user_id
          WHERE q.request_id = $1 ORDER BY u.name",
    )
    .bind(request_id)
    .fetch_all(&state.db)
    .await?;
    let mut asked: std::collections::HashMap<Uuid, Vec<ReplyAsk>> = std::collections::HashMap::new();
    for (comment_id, id, name, avatar_url, answered_at) in asks {
        asked.entry(comment_id).or_default().push(ReplyAsk { user: UserRef { id, name, avatar_url }, answered_at });
    }

    let mut entries: Vec<TimelineEntry> = comments
        .into_iter()
        .map(|(id, body, created_at, uid, name, avatar, via)| TimelineEntry::Comment {
            id,
            user: user_ref(uid, name, avatar),
            body,
            asked: asked.remove(&id).unwrap_or_default(),
            via,
            created_at,
        })
        .chain(events.into_iter().map(|(id, action, metadata, created_at, uid, name, avatar)| {
            TimelineEntry::Event {
                id,
                user: user_ref(uid, name, avatar),
                action,
                metadata,
                created_at,
            }
        }))
        .collect();
    // 同時刻 (承認 + コメントなど) は操作 → コメントの順に並べる
    entries.sort_by_key(|e| (e.created_at(), matches!(e, TimelineEntry::Comment { .. })));
    Ok(entries)
}

/// まだ返事が来ていない返事のお願い (古い順)
async fn pending_replies(state: &AppState, request_id: Uuid) -> ApiResult<Vec<PendingReply>> {
    type Row = (
        Uuid,
        chrono::DateTime<chrono::Utc>,
        Uuid,
        String,
        Option<String>,
        Option<Uuid>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT q.comment_id, q.created_at, u.id, u.name, u.avatar_url, a.id, a.name, a.avatar_url
           FROM reply_requests q
           JOIN users u ON u.id = q.user_id
           JOIN comments c ON c.id = q.comment_id
           LEFT JOIN users a ON a.id = c.user_id
          WHERE q.request_id = $1 AND q.answered_at IS NULL
          ORDER BY q.created_at, u.name",
    )
    .bind(request_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(comment_id, created_at, uid, name, avatar_url, aid, aname, aavatar)| PendingReply {
            comment_id,
            asker: user_ref(aid, aname, aavatar),
            user: UserRef { id: uid, name, avatar_url },
            created_at,
        })
        .collect())
}

pub(crate) async fn build_detail(state: &AppState, me: &Member, request: PurchaseRequest) -> ApiResult<RequestDetail> {
    let id = request.id;
    let reviewers = reviewers_of(state, id).await?;
    let (family_name,): (String,) = sqlx::query_as("SELECT name FROM families WHERE id = $1")
        .bind(request.family_id)
        .fetch_one(&state.db)
        .await?;
    let requester: UserRef = sqlx::query_as("SELECT id, name, avatar_url FROM users WHERE id = $1")
        .bind(request.requester_id)
        .fetch_one(&state.db)
        .await?;
    let user_by_id = |uid: Option<Uuid>| async move {
        match uid {
            Some(uid) => sqlx::query_as::<_, UserRef>("SELECT id, name, avatar_url FROM users WHERE id = $1")
                .bind(uid)
                .fetch_optional(&state.db)
                .await,
            None => Ok(None),
        }
    };
    let merged_by = user_by_id(request.merged_by).await?;
    let assignee = user_by_id(request.assignee_id).await?;
    let alternatives: Vec<AlternativeProduct> = sqlx::query_as(
        "SELECT id, position, name, price, url, notes FROM alternative_products
          WHERE request_id = $1 ORDER BY position",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let attachments: Vec<Attachment> =
        sqlx::query_as("SELECT * FROM attachments WHERE request_id = $1 ORDER BY created_at")
            .bind(id)
            .fetch_all(&state.db)
            .await?;
    let timeline = timeline(state, id).await?;
    let pending_replies = pending_replies(state, id).await?;
    let permissions = permissions(me, &request, &reviewers);
    const REF_SELECT: &str = "SELECT r.id, r.title, r.kind, r.type_id, r.status, u.name AS requester_name
           FROM purchase_requests r JOIN users u ON u.id = r.requester_id";
    // 分岐元・分岐先も、他人の下書きは見せない
    let parent: Option<RequestRef> = match request.parent_id {
        Some(pid) => sqlx::query_as(&format!(
            "{REF_SELECT} WHERE r.id = $1 AND r.family_id = $2 AND (r.status <> 'draft' OR r.requester_id = $3)"
        ))
        .bind(pid)
        .bind(request.family_id)
        .bind(me.id)
        .fetch_optional(&state.db)
        .await?,
        None => None,
    };
    let children: Vec<RequestRef> = sqlx::query_as(&format!(
        "{REF_SELECT} WHERE r.parent_id = $1 AND (r.status <> 'draft' OR r.requester_id = $2) ORDER BY r.created_at"
    ))
    .bind(id)
    .bind(me.id)
    .fetch_all(&state.db)
    .await?;
    let previews: Vec<LinkPreview> = sqlx::query_as(
        "SELECT id, url, title, site_name, image_key IS NOT NULL AS has_image FROM link_previews
          WHERE status = 'ok'
            AND url IN (SELECT $1 UNION SELECT $2 UNION SELECT url FROM alternative_products WHERE request_id = $3)",
    )
    .bind(&request.product_url)
    .bind(&request.final_product_url)
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let requester_contributions = chores::contributions(&state.db, request.family_id, request.requester_id).await?;
    let labels = labels_of(state, id).await?;
    let my_turn = is_my_turn(&state.db, me, id).await?;
    Ok(RequestDetail {
        my_turn,
        labels,
        requester_contributions,
        previews,
        request,
        parent,
        children,
        family_name,
        requester,
        assignee,
        merged_by,
        reviewers,
        alternatives,
        attachments,
        timeline,
        pending_replies,
        permissions,
    })
}

pub async fn detail_json(state: &AppState, me: &Member, id: Uuid) -> ApiResult<Json<RequestDetail>> {
    let request = load_request(state, me, id).await?;
    Ok(Json(build_detail(state, me, request).await?))
}

// ---------------------------------------------------------------------------
// 一覧・取得
// ---------------------------------------------------------------------------

/// 一覧の 1 行に付ける分岐先の数の上限
const LINKED_CHILDREN_LIMIT: i64 = 20;
/// 一覧の行に紐づいた稟議 (p = 稟議, pu = 申請者) の JSON
const LINKED_JSON: &str = "json_build_object('id', p.id, 'title', p.title, 'kind', p.kind, 'type_id', p.type_id,
        'status', p.status, 'requester_name', pu.name, 'price', p.price, 'actual_price', p.actual_price,
        'currency', p.currency)";

pub async fn list(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<RequestListItem>>> {
    Ok(Json(list_items(&state, &me, &q).await?))
}

/// 一覧の本体 (画面の API と MCP の list_requests で共通)
pub async fn list_items(state: &AppState, me: &Member, q: &ListQuery) -> ApiResult<Vec<RequestListItem>> {
    let mut b = sqlx::QueryBuilder::<sqlx::Postgres>::new(
        "SELECT r.*, u.name AS requester_name,
                ARRAY(SELECT u2.name FROM request_reviewers rr JOIN users u2 ON u2.id = rr.user_id
                       WHERE rr.request_id = r.id ORDER BY u2.name) AS reviewer_names,
                (SELECT au.name FROM users au WHERE au.id = r.assignee_id) AS assignee_name,
                (SELECT COUNT(*) FROM comments c WHERE c.request_id = r.id) AS comment_count,
                (SELECT lp.id FROM link_previews lp
                  WHERE lp.url = COALESCE(r.final_product_url, r.product_url)
                    AND lp.status = 'ok' AND lp.image_key IS NOT NULL) AS preview_id,
                COALESCE((SELECT json_agg(json_build_object('id', l.id, 'name', l.name, 'color', l.color, 'description', l.description)
                                          ORDER BY l.name)
                            FROM request_labels rl JOIN labels l ON l.id = rl.label_id
                           WHERE rl.request_id = r.id), '[]'::json) AS labels,
                COALESCE((SELECT ",
    );
    // 紐づいた稟議 (分岐元・分岐先)。詳細画面と同じく、他人の下書きは含めない
    b.push(LINKED_JSON).push(
        " FROM purchase_requests p JOIN users pu ON pu.id = p.requester_id
           WHERE p.id = r.parent_id AND (p.status <> 'draft' OR p.requester_id = ",
    );
    // 分岐元がない・見えないときは JSON の null にする (Json<Option<_>> で受けるため)
    b.push_bind(me.id).push(")), 'null'::json) AS parent, COALESCE((SELECT json_agg(x.j ORDER BY x.created_at) FROM (SELECT ");
    b.push(LINKED_JSON).push(
        " AS j, p.created_at FROM purchase_requests p JOIN users pu ON pu.id = p.requester_id
           WHERE p.parent_id = r.id AND (p.status <> 'draft' OR p.requester_id = ",
    );
    b.push_bind(me.id).push(") ORDER BY p.created_at LIMIT ").push(LINKED_CHILDREN_LIMIT.to_string());
    b.push(") x), '[]'::json) AS children, (SELECT COUNT(*) FROM purchase_requests p WHERE p.parent_id = r.id AND (p.status <> 'draft' OR p.requester_id = ");
    b.push_bind(me.id).push(")) AS children_count, ");
    push_filter(&mut b, me, MY_TURN);
    b.push(" AS my_turn, ");
    push_filter(&mut b, me, ASKED_TO_REPLY);
    b.push(" AS asked_to_reply, ");
    push_filter(&mut b, me, VIEWER_ROLE);
    b.push(
        " AS viewer_role
           FROM purchase_requests r JOIN users u ON u.id = r.requester_id
          WHERE r.family_id = ",
    );
    push_scope(&mut b, me, q);
    let (status, turn) = conditions(q)?;
    b.push(" AND ");
    push_all(&mut b, me, &[status, turn]);
    // 進行中 → 承認済み → 完了 → クローズの順。同じ段階の中は自分の番を先に、更新が新しい順
    b.push(
        " ORDER BY CASE WHEN r.status IN ('approved', 'merged') THEN 1
                        WHEN r.status = 'purchased' THEN 2
                        WHEN r.status = 'closed' THEN 3
                        ELSE 0 END, my_turn DESC, r.updated_at DESC",
    );
    Ok(b.build_query_as().fetch_all(&state.db).await?)
}

/// 自分宛ての返事のお願いで、まだ返事をしていないものがある
macro_rules! asked_sql {
    () => {
        "EXISTS (SELECT 1 FROM reply_requests q WHERE q.request_id = r.id AND q.user_id = {me} AND q.answered_at IS NULL)"
    };
}
const ASKED_TO_REPLY: &str = asked_sql!();

/// 次に動くのが自分か (ボールを持っているか)。`{me}` はログインユーザーの ID に置き換える。
/// 申請/確認 = まだ判定していないレビュアー / 下書き = 申請者 / 承認済み = マージできる当事者 /
/// マージ済み = 担当者 (いなければ申請者)。状態に関係なく、返事のお願いが来ていれば自分の番
macro_rules! my_turn_sql {
    () => {
        concat!(
            "((CASE
                WHEN r.status = 'draft' THEN r.requester_id = {me}
                WHEN r.status = 'merged' THEN COALESCE(r.assignee_id, r.requester_id) = {me}
                WHEN r.status = 'submitted' THEN EXISTS (
                    SELECT 1 FROM request_reviewers rr WHERE rr.request_id = r.id AND rr.user_id = {me} AND rr.decision = 'pending')
                WHEN r.status = 'approved' THEN r.requester_id = {me} OR EXISTS (
                    SELECT 1 FROM request_reviewers rr WHERE rr.request_id = r.id AND rr.user_id = {me})
                ELSE FALSE END) OR ",
            asked_sql!(),
            ")"
        )
    };
}
pub const MY_TURN: &str = my_turn_sql!();
/// 自分が当事者 (申請者・レビュアー・担当者) の進行中の稟議か、自分が返事をお願いした稟議で、相手の対応を待っているもの
pub const THEIR_TURN: &str = concat!(
    "((r.status IN ('submitted', 'approved', 'merged')
       AND (r.requester_id = {me} OR r.assignee_id = {me}
            OR EXISTS (SELECT 1 FROM request_reviewers rr WHERE rr.request_id = r.id AND rr.user_id = {me})))
      OR EXISTS (SELECT 1 FROM reply_requests q JOIN comments c ON c.id = q.comment_id
                  WHERE q.request_id = r.id AND c.user_id = {me} AND q.answered_at IS NULL))
     AND NOT ",
    my_turn_sql!()
);
/// ログインユーザーの立場 (画面で「確認依頼あり / 確認待ち」などを出し分ける)
const VIEWER_ROLE: &str = "(CASE WHEN r.requester_id = {me} THEN 'requester'
        WHEN EXISTS (SELECT 1 FROM request_reviewers rr WHERE rr.request_id = r.id AND rr.user_id = {me}) THEN 'reviewer'
        ELSE 'other' END)";

/// 一覧の番の絞り込み ("all" 以外) と、その条件。状態と掛け合わせる。`{me}` はログインユーザーの ID に置き換える
const TURNS: [(&str, &str); 4] = [
    ("my_turn", MY_TURN),
    ("their_turn", THEIR_TURN),
    ("mine", "r.requester_id = {me}"),
    (
        "to_review",
        "r.status = 'submitted'
         AND EXISTS (SELECT 1 FROM request_reviewers rr WHERE rr.request_id = r.id AND rr.user_id = {me})",
    ),
];

/// 一覧の状態の絞り込み ("all" 以外)。流れの図の箱ごとに 1 つ
const STATUSES: [(&str, &str); 6] = [
    ("draft", "r.status = 'draft'"),
    ("submitted", "r.status = 'submitted'"),
    ("approved", "r.status = 'approved'"),
    ("merged", "r.status = 'merged'"),
    ("purchased", "r.status = 'purchased'"),
    ("closed", "r.status = 'closed'"),
];

/// 一覧・件数の (状態, 番) の条件。"all" と省略は絞り込まない。
/// 古いリンクのため、filter=waiting は申請/確認、filter=my_turn / their_turn / mine / to_review は番として読む。知らないキーは 400
fn conditions(q: &ListQuery) -> ApiResult<(Option<&'static str>, Option<&'static str>)> {
    let find = |table: &[(&'static str, &'static str)], key: &str| table.iter().find(|(k, _)| *k == key).map(|(_, c)| *c);
    let (mut status, mut turn) = (None, None);
    match q.filter.as_deref() {
        None | Some("all") => {}
        Some(key) => match (find(&STATUSES, if key == "waiting" { "submitted" } else { key }), find(&TURNS, key)) {
            (Some(cond), _) => status = Some(cond),
            (None, Some(cond)) => turn = Some(cond),
            (None, None) => return Err(ApiError::BadRequest(format!("unknown filter: {key}"))),
        },
    }
    match q.turn.as_deref() {
        None | Some("all") => {}
        Some(key) => turn = Some(find(&TURNS, key).ok_or_else(|| ApiError::BadRequest(format!("unknown turn: {key}")))?),
    }
    Ok((status, turn))
}

fn push_filter(b: &mut sqlx::QueryBuilder<'_, sqlx::Postgres>, me: &Member, cond: &str) {
    let mut parts = cond.split("{me}");
    b.push(parts.next().unwrap_or_default());
    for part in parts {
        b.push_bind(me.id).push(part);
    }
}

/// 条件をすべて AND でつなぐ (None は飛ばす。1つもなければ TRUE)
fn push_all(b: &mut sqlx::QueryBuilder<'_, sqlx::Postgres>, me: &Member, conds: &[Option<&str>]) {
    let mut any = false;
    for cond in conds.iter().flatten() {
        b.push(if any { " AND (" } else { "(" });
        push_filter(b, me, cond);
        b.push(")");
        any = true;
    }
    if !any {
        b.push("TRUE");
    }
}

/// 一覧と件数で共通の範囲: 自分の家族の稟議 (他人の Draft は除く) を、種類・ラベルで絞り込む
fn push_scope(b: &mut sqlx::QueryBuilder<'_, sqlx::Postgres>, me: &Member, q: &ListQuery) {
    b.push_bind(me.family_id);
    // 他人の Draft は見せない
    b.push(" AND (r.status <> 'draft' OR r.requester_id = ").push_bind(me.id).push(")");
    if let Some(kind) = q.kind {
        b.push(" AND r.kind = ").push_bind(kind);
    }
    if let Some(type_id) = q.type_id {
        b.push(" AND r.type_id = ").push_bind(type_id);
    }
    if let Some(label) = q.label {
        b.push(" AND EXISTS (SELECT 1 FROM request_labels rl WHERE rl.request_id = r.id AND rl.label_id = ")
            .push_bind(label)
            .push(")");
    }
}

/// 一覧の絞り込みの件数。状態の件数は選んでいる番 (turn) を、番の件数は選んでいる状態 (filter) を反映する。
/// 種類・ラベルの絞り込みはどちらにも反映する
pub async fn counts(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<RequestCounts>> {
    Ok(Json(count_items(&state, &me, &q).await?))
}

/// タブの件数の本体 (画面の API と MCP の get_my_turn で共通)
pub async fn count_items(state: &AppState, me: &Member, q: &ListQuery) -> ApiResult<RequestCounts> {
    let (status, turn) = conditions(q)?;
    let mut b = sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT COUNT(*) FILTER (WHERE ");
    push_all(&mut b, me, &[turn]);
    for (_, cond) in STATUSES {
        b.push("), COUNT(*) FILTER (WHERE ");
        push_all(&mut b, me, &[Some(cond), turn]);
    }
    b.push("), COUNT(*) FILTER (WHERE ");
    push_all(&mut b, me, &[status]);
    for (_, cond) in TURNS {
        b.push("), COUNT(*) FILTER (WHERE ");
        push_all(&mut b, me, &[status, Some(cond)]);
    }
    b.push(") FROM purchase_requests r WHERE r.family_id = ");
    push_scope(&mut b, me, q);
    let (all, draft, submitted, approved, merged, purchased, closed, turn_all, my_turn, their_turn, mine, to_review) =
        b.build_query_as().fetch_one(&state.db).await?;
    Ok(RequestCounts {
        status: StatusCounts { all, draft, submitted, approved, merged, purchased, closed },
        turn: TurnCounts { all: turn_all, my_turn, their_turn, mine, to_review },
    })
}

/// ダッシュボード用: 自分の番 / 相手の番の件数 (絞り込みなし)
pub async fn turn_counts(db: &sqlx::PgPool, me: &Member) -> ApiResult<(i64, i64)> {
    let mut b = sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT COUNT(*) FILTER (WHERE ");
    push_filter(&mut b, me, MY_TURN);
    b.push("), COUNT(*) FILTER (WHERE ");
    push_filter(&mut b, me, THEIR_TURN);
    b.push(") FROM purchase_requests r WHERE r.family_id = ");
    push_scope(&mut b, me, &ListQuery::default());
    Ok(b.build_query_as().fetch_one(db).await?)
}

/// 1 件の稟議について、次に動くのが自分か (一覧と同じ MY_TURN で判定する)
async fn is_my_turn(db: &sqlx::PgPool, me: &Member, id: Uuid) -> ApiResult<bool> {
    let mut b = sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT ");
    push_filter(&mut b, me, MY_TURN);
    b.push(" FROM purchase_requests r WHERE r.id = ").push_bind(id);
    let (mine,): (bool,) = b.build_query_as().fetch_one(db).await?;
    Ok(mine)
}

/// 詳細。開いた稟議の通知は既読にする。
pub async fn get_one(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<RequestDetail>> {
    let request = load_request(&state, &me, id).await?;
    notifications::mark_request_read(&state, me.id, id).await?;
    Ok(Json(build_detail(&state, &me, request).await?))
}

// ---------------------------------------------------------------------------
// 作成・編集
// ---------------------------------------------------------------------------

pub async fn create(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Json(input): Json<RequestInput>,
) -> ApiResult<Json<RequestDetail>> {
    let id = create_request(&state, &me, input, None).await?;
    detail_json(&state, &me, id).await
}

/// 稟議を下書きで作る (画面の API と MCP の create_request_draft で共通)。
/// `via` は操作の経路 (`Some("mcp")` なら AI アシスタントから)。作成のアクティビティの metadata に残す
pub async fn create_request(state: &AppState, me: &Member, mut input: RequestInput, via: Option<&str>) -> ApiResult<Uuid> {
    if !me.can_request {
        return Err(ApiError::Forbidden);
    }
    // 種類を決め、型 (入力項目・完了の表現) はその種類に合わせる
    let (type_id, kind) = request_types::resolve(&state.db, me.family_id, input.type_id, input.kind, None).await?;
    input.kind = kind;
    validate_input(&input)?;
    // 分岐元は同じ家族で見える稟議に限る (他の家族・他人の下書きは 404)
    let parent = match input.parent_id {
        Some(pid) => Some(load_request(state, me, pid).await?),
        None => None,
    };
    let (currency,): (String,) = sqlx::query_as("SELECT currency FROM families WHERE id = $1")
        .bind(me.family_id)
        .fetch_one(&state.db)
        .await?;
    let assignee = resolve_assignee(&state.db, me, me.id, input.assignee_id.flatten()).await?;

    let mut tx = state.db.begin().await?;
    let (id,): (Uuid,) = sqlx::query_as(
        "INSERT INTO purchase_requests
            (family_id, requester_id, title, reason, price, currency, seller, product_name,
             product_url, category, planned_date, notes, kind, end_date, parent_id, type_id, approval_tasks, assignee_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING id",
    )
    .bind(me.family_id)
    .bind(me.id)
    .bind(input.title.trim())
    .bind(input.reason.trim())
    .bind(input.price)
    .bind(&currency)
    .bind(input.seller.trim())
    .bind(clean(&input.product_name))
    .bind(clean(&input.product_url))
    .bind(input.category.unwrap_or(RequestCategory::Other))
    .bind(input.planned_date)
    .bind(clean(&input.notes))
    .bind(input.kind)
    .bind(input.end_date)
    .bind(parent.as_ref().map(|p| p.id))
    .bind(type_id)
    .bind(clean(&input.approval_tasks))
    .bind(assignee)
    .fetch_one(&mut *tx)
    .await?;
    replace_reviewers(&mut tx, me, id, &input.reviewer_ids).await?;
    if let Some(label_ids) = &input.label_ids {
        replace_labels(&mut tx, me.family_id, id, label_ids).await?;
    }
    replace_alternatives(&mut tx, id, &input.alternatives).await?;
    let mut meta = match &parent {
        Some(p) => json!({ "parent_id": p.id, "parent_title": p.title }),
        None => json!({}),
    };
    with_via(&mut meta, via);
    log_activity(&mut *tx, id, me.id, "created", meta).await?;
    tx.commit().await?;
    previews::ensure(state, preview_urls(&input));
    Ok(id)
}

/// アクティビティの metadata に、操作の経路 (`via`) を足す
fn with_via(meta: &mut Value, via: Option<&str>) {
    if let (Some(via), Some(obj)) = (via, meta.as_object_mut()) {
        obj.insert("via".into(), json!(via));
    }
}

pub async fn update(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<RequestInput>,
) -> ApiResult<Json<RequestDetail>> {
    update_request(&state, &me, id, input, None).await?;
    detail_json(&state, &me, id).await
}

/// 稟議を直す (画面の API と MCP の update_request_draft で共通)。`via` は変更のアクティビティの metadata に残す
pub async fn update_request(state: &AppState, me: &Member, id: Uuid, mut input: RequestInput, via: Option<&str>) -> ApiResult<()> {
    let old = load_request(state, me, id).await?;
    let reviewers = reviewers_of(state, id).await?;
    if !permissions(me, &old, &reviewers).can_edit {
        return Err(deny(old.requester_id == me.id));
    }
    // 申請/確認の間に直すときは、判定する人がいなくならないようにする
    if old.status == RequestStatus::Submitted && input.reviewer_ids.is_empty() {
        return Err(ApiError::BadRequest("レビュー中の稟議では、レビュアーを1人以上残してください".into()));
    }
    let (type_id, kind) = request_types::resolve(&state.db, me.family_id, input.type_id, input.kind, old.type_id).await?;
    input.kind = kind;
    validate_input(&input)?;
    let (old_type, new_type) = if old.type_id != Some(type_id) {
        (request_types::name_of(&state.db, old.type_id).await?, request_types::name_of(&state.db, Some(type_id)).await?)
    } else {
        (None, None)
    };
    // 担当者は、送られたときだけ変える (送られなければ今のまま)
    let assignee = match input.assignee_id {
        Some(v) => resolve_assignee(&state.db, me, old.requester_id, v).await?,
        None => old.assignee_id,
    };

    // 変更履歴: 項目ごとに「変更前 → 変更後」を Activity に残す
    let mut changes: Vec<Value> = Vec::new();
    let mut diff = |field: &str, before: Value, after: Value| {
        if before != after {
            changes.push(json!({ "field": field, "before": before, "after": after }));
        }
    };
    diff("title", json!(old.title), json!(input.title.trim()));
    diff("kind", json!(old.kind), json!(input.kind));
    diff("type", json!(old_type), json!(new_type));
    diff("reason", json!(old.reason), json!(input.reason.trim()));
    diff("price", json!(old.price), json!(input.price));
    diff("seller", json!(old.seller), json!(input.seller.trim()));
    diff("product", json!(old.product_name), json!(clean(&input.product_name)));
    diff("product link", json!(old.product_url), json!(clean(&input.product_url)));
    if let Some(category) = input.category {
        diff("category", json!(old.category), json!(category));
    }
    diff("purchase date", json!(old.planned_date), json!(input.planned_date));
    diff("end date", json!(old.end_date), json!(input.end_date));
    diff("notes", json!(old.notes), json!(clean(&input.notes)));
    diff("approval tasks", json!(old.approval_tasks), json!(clean(&input.approval_tasks)));
    if assignee != old.assignee_id {
        diff(
            "assignee",
            json!(user_name(&state.db, old.assignee_id).await?),
            json!(user_name(&state.db, assignee).await?),
        );
    }

    let mut old_ids: Vec<Uuid> = reviewers.iter().map(|r| r.id).collect();
    let mut new_ids = input.reviewer_ids.clone();
    old_ids.sort();
    new_ids.sort();
    new_ids.dedup();
    if old_ids != new_ids {
        let new_names: Vec<(String,)> =
            sqlx::query_as("SELECT name FROM users WHERE id = ANY($1) ORDER BY name")
                .bind(&new_ids)
                .fetch_all(&state.db)
                .await?;
        let old_names: Vec<&str> = reviewers.iter().map(|r| r.name.as_str()).collect();
        let new_names: Vec<String> = new_names.into_iter().map(|n| n.0).collect();
        diff("reviewers", json!(old_names), json!(new_names));
    }
    let old_alts: Vec<AlternativeRow> = sqlx::query_as(
        "SELECT name, price, url, notes FROM alternative_products WHERE request_id = $1 ORDER BY position",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let new_alts: Vec<_> = input
        .alternatives
        .iter()
        .map(|a| (a.name.trim().to_string(), a.price, clean(&a.url), clean(&a.notes)))
        .collect();
    if old_alts != new_alts {
        // 表示用に「名前 (金額)」の一覧で残す
        let summary = |alts: &[AlternativeRow]| -> Vec<Value> {
            alts.iter().map(|(n, p, _, _)| json!({ "name": n, "price": p })).collect()
        };
        diff("alternatives", json!(summary(&old_alts)), json!(summary(&new_alts)));
    }
    let mut changed: Vec<String> = changes
        .iter()
        .filter_map(|c| c["field"].as_str().map(str::to_string))
        .collect();

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE purchase_requests
            SET title = $1, reason = $2, price = $3, seller = $4, product_name = $5,
                product_url = $6, category = COALESCE($7, category), planned_date = $8, notes = $9,
                kind = $10, end_date = $11, type_id = $12, approval_tasks = $13, assignee_id = $14
          WHERE id = $15",
    )
    .bind(input.title.trim())
    .bind(input.reason.trim())
    .bind(input.price)
    .bind(input.seller.trim())
    .bind(clean(&input.product_name))
    .bind(clean(&input.product_url))
    .bind(input.category)
    .bind(input.planned_date)
    .bind(clean(&input.notes))
    .bind(input.kind)
    .bind(input.end_date)
    .bind(type_id)
    .bind(clean(&input.approval_tasks))
    .bind(assignee)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    replace_reviewers(&mut tx, me, id, &input.reviewer_ids).await?;
    replace_alternatives(&mut tx, id, &input.alternatives).await?;
    if let Some(label_ids) = &input.label_ids {
        let before: Vec<String> = labels_of(state, id).await?.into_iter().map(|l| l.name).collect();
        let (added, removed) = replace_labels(&mut tx, me.family_id, id, label_ids).await?;
        if !added.is_empty() || !removed.is_empty() {
            let mut after: Vec<String> = before.iter().filter(|n| !removed.contains(n)).cloned().chain(added).collect();
            after.sort();
            changes.push(json!({ "field": "labels", "before": before, "after": after }));
            changed.push("labels".to_string());
        }
    }
    // Draft 中の編集は記録しない (まだ誰も見ていないため)
    let mut sent = Vec::new();
    if !changed.is_empty() && old.status != RequestStatus::Draft {
        let mut meta = json!({ "fields": changed, "changes": changes });
        with_via(&mut meta, via);
        log_activity(&mut *tx, id, me.id, "updated", meta).await?;
        // 申請/確認の間に直したら、レビュアーに知らせる (直してほしいことはコメントで伝えてもらう)
        if old.status == RequestStatus::Submitted {
            sent = notify(&mut tx, id, me.id, Notify::Revised, &parties(&old, &input.reviewer_ids)).await?;
        }
        // 新しい担当者に知らせる
        if assignee != old.assignee_id {
            let ids = reviewer_ids(&reviewers);
            let p = Parties { requester_id: old.requester_id, reviewer_ids: &ids, assignee_id: assignee };
            sent.extend(notify(&mut tx, id, me.id, Notify::Assigned, &p).await?);
        }
    }
    tx.commit().await?;
    push::deliver(state, sent);
    previews::ensure(state, preview_urls(&input));
    Ok(())
}

/// 担当者 (マージされたあとに動く人) を変える。申請者・レビュアー・担当者が、完了・クローズ以外で変えられる
pub async fn set_assignee(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<AssigneeInput>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_assign {
        let is_party =
            req.requester_id == me.id || req.assignee_id == Some(me.id) || reviewers.iter().any(|r| r.id == me.id);
        return Err(deny(is_party));
    }
    let assignee = resolve_assignee(&state.db, &me, req.requester_id, input.assignee_id).await?;
    if assignee == req.assignee_id {
        return detail_json(&state, &me, id).await;
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE purchase_requests SET assignee_id = $1 WHERE id = $2")
        .bind(assignee)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // 下書き中の変更は記録しない (まだ誰も見ていないため)
    let mut sent = Vec::new();
    if req.status != RequestStatus::Draft {
        let meta = json!({
            "assignee_name": user_name(&state.db, assignee).await?,
            "previous_name": user_name(&state.db, req.assignee_id).await?,
        });
        log_activity(&mut *tx, id, me.id, "assigned", meta).await?;
        let ids = reviewer_ids(&reviewers);
        let p = Parties { requester_id: req.requester_id, reviewer_ids: &ids, assignee_id: assignee };
        sent = notify(&mut tx, id, me.id, Notify::Assigned, &p).await?;
    }
    tx.commit().await?;
    push::deliver(&state, sent);
    detail_json(&state, &me, id).await
}

/// 担当者を決める。グループのメンバーに限り、申請者自身なら None (申請者が動く)
async fn resolve_assignee(db: &sqlx::PgPool, me: &Member, requester_id: Uuid, id: Option<Uuid>) -> ApiResult<Option<Uuid>> {
    let Some(id) = id.filter(|id| *id != requester_id) else {
        return Ok(None);
    };
    let (found,): (bool,) =
        sqlx::query_as("SELECT EXISTS (SELECT 1 FROM family_members WHERE family_id = $1 AND user_id = $2)")
            .bind(me.family_id)
            .bind(id)
            .fetch_one(db)
            .await?;
    if !found {
        return Err(ApiError::BadRequest("担当者はグループのメンバーから選んでください".into()));
    }
    Ok(Some(id))
}

/// 変更履歴に残す名前 (None は「申請者」として表示する)
async fn user_name(db: &sqlx::PgPool, id: Option<Uuid>) -> ApiResult<Option<String>> {
    let Some(id) = id else {
        return Ok(None);
    };
    let row: Option<(String,)> = sqlx::query_as("SELECT name FROM users WHERE id = $1").bind(id).fetch_optional(db).await?;
    Ok(row.map(|(n,)| n))
}

pub async fn delete(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_delete {
        return Err(deny(req.requester_id == me.id));
    }
    // 添付ファイルの実体も消す
    let keys: Vec<(String,)> = sqlx::query_as("SELECT storage_key FROM attachments WHERE request_id = $1")
        .bind(id)
        .fetch_all(&state.db)
        .await?;
    sqlx::query("DELETE FROM purchase_requests WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    for (key,) in keys {
        tokio::fs::remove_file(std::path::Path::new(&state.config.upload_dir).join(key)).await.ok();
    }
    Ok(Json(json!({ "deleted": id })))
}

// ---------------------------------------------------------------------------
// ワークフロー
// ---------------------------------------------------------------------------

/// Draft → Submitted (申請/確認)
pub async fn submit(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    let perms = permissions(&me, &req, &reviewers);
    if !perms.can_submit {
        if perms.can_edit && reviewers.is_empty() {
            return Err(ApiError::BadRequest("レビュアーを1人以上選んでから申請してください".into()));
        }
        return Err(deny(req.requester_id == me.id));
    }
    // 下書きは途中でも保存できるが、申請時には必須項目をそろえてもらう
    let mut missing = Vec::new();
    match req.kind {
        RequestKind::Purchase => {
            if req.seller.trim().is_empty() { missing.push("購入先"); }
            if req.reason.trim().is_empty() { missing.push("購入理由"); }
        }
        RequestKind::Outing => {
            if req.product_name.as_deref().is_none_or(|s| s.trim().is_empty()) { missing.push("行き先"); }
            if req.reason.trim().is_empty() { missing.push("行きたい理由"); }
        }
        RequestKind::Activity => {
            if req.reason.trim().is_empty() { missing.push("やりたい理由"); }
        }
    }
    if !missing.is_empty() {
        return Err(ApiError::BadRequest(format!("次の項目を入力してください: {}", missing.join("、"))));
    }
    // 申請時点の家事の実績を残す (レビュー中に実績が変わっても、申請時の状態を確認できるように)
    let c = chores::contributions(&state.db, me.family_id, me.id).await?;
    let snapshot = json!({ "chores": {
        "current_streak": c.current_streak,
        "last_30_days": c.last_30_days,
        "total_days": c.total_days,
    }});

    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE purchase_requests SET status = 'submitted', submitted_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // 判定は未レビューから始める
    sqlx::query("UPDATE request_reviewers SET decision = 'pending', decided_at = NULL WHERE request_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log_activity(&mut *tx, id, me.id, "submitted", snapshot).await?;
    let sent = notify(&mut tx, id, me.id, Notify::ReviewRequested, &parties(&req, &reviewer_ids(&reviewers))).await?;
    // 分岐した稟議を初めて申請したら、分岐元のアクティビティにも残す
    if let Some(pid) = req.parent_id {
        let already: (bool,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM activities WHERE request_id = $1 AND action = 'branched' AND metadata->>'child_id' = $2)",
        )
        .bind(pid)
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await?;
        if !already.0 {
            log_activity(&mut *tx, pid, me.id, "branched", json!({ "child_id": id, "child_title": req.title, "child_kind": req.kind }))
                .await?;
        }
    }
    tx.commit().await?;
    push::deliver(&state, sent);
    detail_json(&state, &me, id).await
}

#[derive(Clone, Copy)]
enum Review {
    Approve,
    Reject,
}

async fn review(state: &AppState, me: &Member, id: Uuid, kind: Review, input: ActionInput) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(state, me, id).await?;
    let reviewers = reviewers_of(state, id).await?;
    let perms = permissions(me, &req, &reviewers);
    let is_reviewer = reviewers.iter().any(|r| r.id == me.id);
    let allowed = match kind {
        Review::Approve => perms.can_approve,
        Review::Reject => perms.can_reject,
    };
    if !allowed {
        return Err(deny(is_reviewer));
    }
    let comment = clean(&input.comment);
    let (status_sql, decision, action, notice) = match kind {
        Review::Approve => (
            "UPDATE purchase_requests SET status = 'approved', approved_at = now() WHERE id = $1",
            ReviewerDecision::Approved,
            "approved",
            Notify::Approved,
        ),
        Review::Reject => (
            "UPDATE purchase_requests SET status = 'closed', closed_at = now(), close_reason = 'rejected' WHERE id = $1",
            ReviewerDecision::Rejected,
            "rejected",
            Notify::Rejected,
        ),
    };

    let mut tx = state.db.begin().await?;
    sqlx::query(status_sql).bind(id).execute(&mut *tx).await?;
    sqlx::query(
        "UPDATE request_reviewers SET decision = $1, decided_at = now() WHERE request_id = $2 AND user_id = $3",
    )
    .bind(decision)
    .bind(id)
    .bind(me.id)
    .execute(&mut *tx)
    .await?;
    log_activity(&mut *tx, id, me.id, action, json!({})).await?;
    if let Some(body) = &comment {
        add_comment(&mut tx, id, me.id, body, None).await?;
    }
    let sent = notify(&mut tx, id, me.id, notice, &parties(&req, &reviewer_ids(&reviewers))).await?;
    tx.commit().await?;
    push::deliver(state, sent);
    detail_json(state, me, id).await
}

pub async fn approve(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    input: Option<Json<ActionInput>>,
) -> ApiResult<Json<RequestDetail>> {
    review(&state, &me, id, Review::Approve, input.map(|j| j.0).unwrap_or_default()).await
}

pub async fn reject(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    input: Option<Json<ActionInput>>,
) -> ApiResult<Json<RequestDetail>> {
    review(&state, &me, id, Review::Reject, input.map(|j| j.0).unwrap_or_default()).await
}

/// Approved → Merged (家族として購入に合意した)
pub async fn merge(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_merge {
        let is_party = req.requester_id == me.id || reviewers.iter().any(|r| r.id == me.id);
        return Err(deny(is_party));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE purchase_requests SET status = 'merged', merged_at = now(), merged_by = $1 WHERE id = $2")
        .bind(me.id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log_activity(&mut *tx, id, me.id, "merged", json!({})).await?;
    let sent = notify(&mut tx, id, me.id, Notify::Merged, &parties(&req, &reviewer_ids(&reviewers))).await?;
    tx.commit().await?;
    push::deliver(&state, sent);
    detail_json(&state, &me, id).await
}

/// Merged → Purchased (実際の購入情報を記録)
pub async fn mark_purchased(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<PurchaseInput>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_mark_purchased {
        return Err(deny(req.actor_id() == me.id));
    }
    if !(0..=MAX_PRICE).contains(&input.actual_price) {
        return Err(ApiError::BadRequest("購入金額が正しくありません".into()));
    }
    let final_url = clean(&input.final_product_url);
    if let Some(url) = &final_url {
        validate_url(url, "商品URL")?;
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE purchase_requests
            SET status = 'purchased', purchased_at = now(), actual_price = $1, purchase_date = $2,
                order_number = $3, final_product_url = $4
          WHERE id = $5",
    )
    .bind(input.actual_price)
    .bind(input.purchase_date)
    .bind(clean(&input.order_number))
    .bind(&final_url)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    log_activity(&mut *tx, id, me.id, "purchased", json!({ "actual_price": input.actual_price })).await?;
    let sent = notify(&mut tx, id, me.id, Notify::Purchased, &parties(&req, &reviewer_ids(&reviewers))).await?;
    tx.commit().await?;
    push::deliver(&state, sent);
    previews::ensure(&state, final_url);
    detail_json(&state, &me, id).await
}

/// 申請者による取り下げ (→ Closed)
pub async fn close(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    input: Option<Json<ActionInput>>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_close {
        return Err(deny(req.requester_id == me.id));
    }
    let comment = input.and_then(|j| clean(&j.0.comment));
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE purchase_requests SET status = 'closed', closed_at = now(), close_reason = 'withdrawn' WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    log_activity(&mut *tx, id, me.id, "withdrawn", json!({})).await?;
    if let Some(body) = &comment {
        add_comment(&mut tx, id, me.id, body, None).await?;
    }
    tx.commit().await?;
    detail_json(&state, &me, id).await
}

/// Closed → Submitted (却下・取り下げた稟議をもう一度レビューに戻す)
/// Approved / Merged → Submitted (承認したらしてほしいことが済んでいないので、申請者が戻す。コメント必須)
pub async fn reopen(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    input: Option<Json<ActionInput>>,
) -> ApiResult<Json<RequestDetail>> {
    let req = load_request(&state, &me, id).await?;
    let reviewers = reviewers_of(&state, id).await?;
    if !permissions(&me, &req, &reviewers).can_reopen {
        let is_party = req.requester_id == me.id || reviewers.iter().any(|r| r.id == me.id);
        return Err(deny(is_party));
    }
    if reviewers.is_empty() {
        return Err(ApiError::Conflict("レビュアーがいないため再オープンできません".into()));
    }
    let comment = input.and_then(|j| clean(&j.0.comment));
    let meta = if req.status == RequestStatus::Closed {
        json!({ "previous_reason": req.close_reason })
    } else {
        if comment.is_none() {
            return Err(ApiError::BadRequest("済んでいないことをコメントに書いてください".into()));
        }
        json!({ "previous_status": req.status, "reason": "approval_tasks_not_done" })
    };
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE purchase_requests
            SET status = 'submitted', submitted_at = now(), approved_at = NULL,
                merged_at = NULL, merged_by = NULL, closed_at = NULL, close_reason = NULL
          WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    // もう一度レビューしてもらうので、前回の判定はリセットする
    sqlx::query("UPDATE request_reviewers SET decision = 'pending', decided_at = NULL WHERE request_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log_activity(&mut *tx, id, me.id, "reopened", meta).await?;
    if let Some(body) = &comment {
        add_comment(&mut tx, id, me.id, body, None).await?;
    }
    let sent = notify(&mut tx, id, me.id, Notify::Reopened, &parties(&req, &reviewer_ids(&reviewers))).await?;
    tx.commit().await?;
    push::deliver(&state, sent);
    detail_json(&state, &me, id).await
}

pub async fn comment(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<CommentInput>,
) -> ApiResult<Json<RequestDetail>> {
    post_comment(&state, &me, id, &input.body, &input.ask_ids, None).await?;
    detail_json(&state, &me, id).await
}

/// コメントする (画面の API と MCP の add_comment で共通)。`via` は comments.via に残す。コメントの ID を返す
pub async fn post_comment(
    state: &AppState,
    me: &Member,
    id: Uuid,
    body: &str,
    ask_ids: &[Uuid],
    via: Option<&str>,
) -> ApiResult<Uuid> {
    let req = load_request(state, me, id).await?;
    let reviewers = reviewers_of(state, id).await?;
    if !permissions(me, &req, &reviewers).can_comment {
        return Err(ApiError::Forbidden);
    }
    let body = body.trim();
    if body.is_empty() {
        return Err(ApiError::BadRequest("コメントを入力してください".into()));
    }
    check_text_len(body, "コメント")?;
    // 返事をお願いする相手は、自分以外のグループのメンバー。下書きはほかの人に見えないのでお願いできない
    let mut ask_ids = ask_ids.to_vec();
    ask_ids.retain(|uid| *uid != me.id);
    ask_ids.sort();
    ask_ids.dedup();
    if !ask_ids.is_empty() {
        if req.status == RequestStatus::Draft {
            return Err(ApiError::BadRequest("下書きでは返事をお願いできません".into()));
        }
        let (found,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM family_members WHERE family_id = $1 AND user_id = ANY($2)")
                .bind(me.family_id)
                .bind(&ask_ids)
                .fetch_one(&state.db)
                .await?;
        if found as usize != ask_ids.len() {
            return Err(ApiError::BadRequest("返事をお願いする相手は、グループのメンバーから選んでください".into()));
        }
    }
    let mut tx = state.db.begin().await?;
    let (comment_id, askers) = add_comment(&mut tx, id, me.id, body, via).await?;
    sqlx::query("INSERT INTO reply_requests (request_id, comment_id, user_id) SELECT $1, $2, UNNEST($3::uuid[])")
        .bind(id)
        .bind(comment_id)
        .bind(&ask_ids)
        .execute(&mut *tx)
        .await?;
    let mut sent = notify_users(&mut tx, id, me.id, Notify::ReplyRequested, &ask_ids).await?;
    // 返事をもらった人に知らせる。続けてその人に返事をお願いしたときは、返事のお願いの通知だけにする
    let replied: Vec<Uuid> = askers.into_iter().filter(|uid| !ask_ids.contains(uid)).collect();
    sent.extend(notify_users(&mut tx, id, me.id, Notify::Replied, &replied).await?);
    tx.commit().await?;
    push::deliver(state, sent);
    Ok(comment_id)
}

// ---------------------------------------------------------------------------
// 入力の保存・検証
// ---------------------------------------------------------------------------

async fn replace_reviewers(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    me: &Member,
    request_id: Uuid,
    ids: &[Uuid],
) -> ApiResult<()> {
    let mut ids = ids.to_vec();
    ids.sort();
    ids.dedup();
    if ids.contains(&me.id) {
        return Err(ApiError::BadRequest("自分の申請はレビューできません".into()));
    }
    let (found,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM family_members WHERE family_id = $1 AND can_review AND user_id = ANY($2)",
    )
    .bind(me.family_id)
    .bind(&ids)
    .fetch_one(&mut **tx)
    .await?;
    if found as usize != ids.len() {
        return Err(ApiError::BadRequest("レビュアーはレビュー権限のあるメンバーから選んでください".into()));
    }
    // 残る Reviewer の判定は維持する
    sqlx::query("DELETE FROM request_reviewers WHERE request_id = $1 AND NOT (user_id = ANY($2))")
        .bind(request_id)
        .bind(&ids)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "INSERT INTO request_reviewers (request_id, user_id) SELECT $1, UNNEST($2::uuid[])
         ON CONFLICT DO NOTHING",
    )
    .bind(request_id)
    .bind(&ids)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn replace_alternatives(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    request_id: Uuid,
    alternatives: &[AlternativeInput],
) -> ApiResult<()> {
    sqlx::query("DELETE FROM alternative_products WHERE request_id = $1")
        .bind(request_id)
        .execute(&mut **tx)
        .await?;
    for (i, a) in alternatives.iter().enumerate() {
        sqlx::query(
            "INSERT INTO alternative_products (request_id, position, name, price, url, notes)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(request_id)
        .bind(i as i32)
        .bind(a.name.trim())
        .bind(a.price)
        .bind(clean(&a.url))
        .bind(clean(&a.notes))
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// プレビューを取得する URL (商品URL と比較商品の URL)
fn preview_urls(input: &RequestInput) -> Vec<String> {
    clean(&input.product_url)
        .into_iter()
        .chain(input.alternatives.iter().filter_map(|a| clean(&a.url)))
        .collect()
}

/// 空文字は未入力 (NULL) として扱う
fn clean(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// 画面で href に使うため http(s) 以外 (javascript: 等) は受け付けない
fn validate_url(url: &str, label: &str) -> ApiResult<()> {
    let lower = url.to_ascii_lowercase();
    let ok = (lower.starts_with("https://") || lower.starts_with("http://"))
        && url.len() <= 2000
        && !url.chars().any(|c| c.is_whitespace() || c.is_control());
    if ok {
        Ok(())
    } else {
        Err(ApiError::BadRequest(format!("{label}は http:// または https:// で始まるURLを入力してください")))
    }
}

/// 文章の長さを文字数で確かめる。超えたら項目名・上限・今の文字数をエラーに出す
fn check_text_len(value: &str, label: &str) -> ApiResult<()> {
    let count = value.chars().count();
    if count > MAX_TEXT {
        return Err(ApiError::BadRequest(format!(
            "{label}は{}文字までです (今は{}文字)",
            group_digits(MAX_TEXT),
            group_digits(count)
        )));
    }
    Ok(())
}

/// 20000 → "20,000"
fn group_digits(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

fn validate_input(input: &RequestInput) -> ApiResult<()> {
    if input.title.trim().is_empty() {
        return Err(ApiError::BadRequest("タイトルを入力してください".into()));
    }
    if input.title.chars().count() > MAX_TITLE {
        return Err(ApiError::BadRequest(format!("タイトルは{MAX_TITLE}文字までです")));
    }
    if !(0..=MAX_PRICE).contains(&input.price) {
        return Err(ApiError::BadRequest("金額が正しくありません".into()));
    }
    check_text_len(&input.reason, "理由")?;
    if let Some(notes) = &input.notes {
        check_text_len(notes, "メモ")?;
    }
    if let Some(tasks) = &input.approval_tasks {
        check_text_len(tasks, "承認したらしてほしいこと")?;
    }
    if let Some(url) = clean(&input.product_url) {
        validate_url(&url, "URL")?;
    }
    if let (Some(from), Some(to)) = (input.planned_date, input.end_date) {
        if to < from {
            return Err(ApiError::BadRequest("帰る日は行く日以降にしてください".into()));
        }
    }
    if input.alternatives.len() > MAX_ALTERNATIVES {
        return Err(ApiError::BadRequest(format!("比較商品は{MAX_ALTERNATIVES}件までです")));
    }
    for a in &input.alternatives {
        if a.name.trim().is_empty() {
            return Err(ApiError::BadRequest("比較商品の商品名を入力してください".into()));
        }
        if a.price.is_some_and(|p| !(0..=MAX_PRICE).contains(&p)) {
            return Err(ApiError::BadRequest("比較商品の金額が正しくありません".into()));
        }
        if let Some(url) = clean(&a.url) {
            validate_url(&url, "比較商品のURL")?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn member(is_admin: bool) -> Member {
        Member {
            id: Uuid::new_v4(),
            family_id: Uuid::nil(),
            email: String::new(),
            name: String::new(),
            avatar_url: None,
            can_request: true,
            can_review: true,
            is_admin,
            sso_only: false,
            login_method: String::new(),
        }
    }

    fn request(requester_id: Uuid, status: RequestStatus) -> PurchaseRequest {
        PurchaseRequest {
            id: Uuid::new_v4(),
            family_id: Uuid::nil(),
            requester_id,
            kind: RequestKind::Purchase,
            type_id: None,
            parent_id: None,
            title: String::new(),
            reason: String::new(),
            price: 0,
            currency: "JPY".into(),
            seller: String::new(),
            product_name: None,
            product_url: None,
            category: RequestCategory::Other,
            planned_date: None,
            end_date: None,
            notes: None,
            approval_tasks: None,
            assignee_id: None,
            status,
            submitted_at: None,
            approved_at: None,
            merged_at: None,
            merged_by: None,
            purchased_at: None,
            purchase_date: None,
            actual_price: None,
            order_number: None,
            final_product_url: None,
            closed_at: None,
            close_reason: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        }
    }

    const ALL: [RequestStatus; 4] =
        [RequestStatus::Draft, RequestStatus::Submitted, RequestStatus::Merged, RequestStatus::Purchased];

    #[test]
    fn requester_can_edit_while_in_review_but_submits_only_drafts() {
        let me = member(false);
        let reviewer = member(false);
        let reviewers = [reviewer_of(&reviewer)];
        let draft = permissions(&me, &request(me.id, RequestStatus::Draft), &reviewers);
        assert!(draft.can_edit && draft.can_submit);
        // 申請/確認の間も直せる (直してほしいことはコメントで伝える)。申請し直す必要はない
        let submitted = permissions(&me, &request(me.id, RequestStatus::Submitted), &reviewers);
        assert!(submitted.can_edit && !submitted.can_submit);
        for st in [RequestStatus::Approved, RequestStatus::Merged, RequestStatus::Purchased, RequestStatus::Closed] {
            assert!(!permissions(&me, &request(me.id, st), &reviewers).can_edit, "{st:?}");
        }
    }

    #[test]
    fn reviewer_decides_while_submitted() {
        let requester = member(false);
        let reviewer = member(false);
        let reviewers = [reviewer_of(&reviewer)];
        let p = permissions(&reviewer, &request(requester.id, RequestStatus::Submitted), &reviewers);
        assert!(p.can_approve && p.can_reject);
        let approved = permissions(&reviewer, &request(requester.id, RequestStatus::Approved), &reviewers);
        assert!(!approved.can_approve && approved.can_reject);
        assert!(!permissions(&reviewer, &request(requester.id, RequestStatus::Draft), &reviewers).can_approve);
    }

    #[test]
    fn requester_can_delete_own_request_in_any_status() {
        let me = member(false);
        for st in ALL {
            assert!(permissions(&me, &request(me.id, st), &[]).can_delete, "{st:?}");
        }
    }

    #[test]
    fn admin_can_delete_others_request() {
        let admin = member(true);
        for st in ALL {
            assert!(permissions(&admin, &request(Uuid::new_v4(), st), &[]).can_delete, "{st:?}");
        }
    }

    #[test]
    fn other_member_cannot_delete() {
        let me = member(false);
        assert!(!permissions(&me, &request(Uuid::new_v4(), RequestStatus::Merged), &[]).can_delete);
    }

    fn reviewer_of(m: &Member) -> Reviewer {
        Reviewer { id: m.id, name: String::new(), avatar_url: None, decision: ReviewerDecision::Approved, decided_at: None }
    }

    fn with_tasks(requester_id: Uuid, status: RequestStatus, tasks: Option<&str>) -> PurchaseRequest {
        PurchaseRequest { approval_tasks: tasks.map(str::to_string), ..request(requester_id, status) }
    }

    #[test]
    fn requester_can_reopen_approved_or_merged_when_tasks_are_written() {
        let me = member(false);
        let reviewer = member(false);
        let reviewers = [reviewer_of(&reviewer)];
        for st in [RequestStatus::Approved, RequestStatus::Merged] {
            let r = with_tasks(me.id, st, Some("カレンダーに予定を入れてください"));
            assert!(permissions(&me, &r, &reviewers).can_reopen, "{st:?}");
            // 承認後の再オープンは申請者だけ
            assert!(!permissions(&reviewer, &r, &reviewers).can_reopen, "{st:?}");
        }
    }

    #[test]
    fn cannot_reopen_after_approval_without_tasks_or_after_purchase() {
        let me = member(false);
        for tasks in [None, Some("  ")] {
            assert!(!permissions(&me, &with_tasks(me.id, RequestStatus::Approved, tasks), &[]).can_reopen);
        }
        let purchased = with_tasks(me.id, RequestStatus::Purchased, Some("お願い"));
        assert!(!permissions(&me, &purchased, &[]).can_reopen);
    }

    #[test]
    fn requester_and_reviewer_can_reopen_closed() {
        let me = member(false);
        let reviewer = member(false);
        let reviewers = [reviewer_of(&reviewer)];
        let r = request(me.id, RequestStatus::Closed);
        assert!(permissions(&me, &r, &reviewers).can_reopen);
        assert!(permissions(&reviewer, &r, &reviewers).can_reopen);
    }

    #[test]
    fn requester_acts_after_merge_when_no_assignee() {
        let me = member(false);
        let p = permissions(&me, &request(me.id, RequestStatus::Merged), &[]);
        assert!(p.can_mark_purchased && p.can_upload_receipt);
    }

    #[test]
    fn assignee_acts_after_merge_instead_of_requester() {
        let requester = member(false);
        let assignee = member(false);
        let r = PurchaseRequest { assignee_id: Some(assignee.id), ..request(requester.id, RequestStatus::Merged) };
        let by_assignee = permissions(&assignee, &r, &[]);
        assert!(by_assignee.can_mark_purchased && by_assignee.can_upload_receipt);
        // 申請者は購入済みにはできないが、レシートは添付できる
        let by_requester = permissions(&requester, &r, &[]);
        assert!(!by_requester.can_mark_purchased && by_requester.can_upload_receipt);
        // マージ前は担当者でも購入済みにできない
        let approved = PurchaseRequest { status: RequestStatus::Approved, ..r };
        assert!(!permissions(&assignee, &approved, &[]).can_mark_purchased);
    }

    #[test]
    fn parties_can_change_assignee_until_finished() {
        let requester = member(false);
        let reviewer = member(false);
        let assignee = member(false);
        let other = member(false);
        let reviewers = [reviewer_of(&reviewer)];
        for st in [RequestStatus::Submitted, RequestStatus::Approved, RequestStatus::Merged] {
            let r = PurchaseRequest { assignee_id: Some(assignee.id), ..request(requester.id, st) };
            for m in [&requester, &reviewer, &assignee] {
                assert!(permissions(m, &r, &reviewers).can_assign, "{st:?}");
            }
            assert!(!permissions(&other, &r, &reviewers).can_assign, "{st:?}");
        }
        for st in [RequestStatus::Purchased, RequestStatus::Closed] {
            assert!(!permissions(&requester, &request(requester.id, st), &reviewers).can_assign, "{st:?}");
        }
    }

    #[test]
    fn assignee_is_unchanged_when_omitted_and_cleared_when_null() {
        let parse = |v: serde_json::Value| -> RequestInput { serde_json::from_value(v).unwrap() };
        let omitted = parse(serde_json::json!({ "title": "t", "price": 1 }));
        assert_eq!(omitted.assignee_id, None);
        let cleared = parse(serde_json::json!({ "title": "t", "price": 1, "assignee_id": null }));
        assert_eq!(cleared.assignee_id, Some(None));
        let id = Uuid::new_v4();
        let set = parse(serde_json::json!({ "title": "t", "price": 1, "assignee_id": id }));
        assert_eq!(set.assignee_id, Some(Some(id)));
    }

    fn input(title: &str, reason: &str) -> RequestInput {
        serde_json::from_value(serde_json::json!({ "title": title, "reason": reason, "price": 1000 })).unwrap()
    }

    fn error_message(r: ApiResult<()>) -> String {
        match r {
            Err(ApiError::BadRequest(m)) => m,
            other => panic!("BadRequest のはず: {other:?}"),
        }
    }

    #[test]
    fn long_japanese_reason_is_counted_by_characters() {
        // 10,000 文字 = 30,000 バイト。以前のバイト数の上限 (10,000) では弾かれていた
        assert!(validate_input(&input("ジムニー", &"あ".repeat(10_000))).is_ok());
        assert!(validate_input(&input("ジムニー", &"あ".repeat(MAX_TEXT))).is_ok());
        let msg = error_message(validate_input(&input("ジムニー", &"あ".repeat(MAX_TEXT + 1))));
        assert!(msg.contains("理由") && msg.contains("20,000") && msg.contains("20,001"), "{msg}");
    }

    #[test]
    fn japanese_title_is_counted_by_characters() {
        assert!(validate_input(&input(&"あ".repeat(MAX_TITLE), "")).is_ok());
        let msg = error_message(validate_input(&input(&"あ".repeat(MAX_TITLE + 1), "")));
        assert!(msg.contains("200文字"), "{msg}");
        let msg = error_message(validate_input(&input("  ", "")));
        assert!(msg.contains("入力してください"), "{msg}");
    }

    #[test]
    fn group_digits_inserts_commas() {
        assert_eq!(group_digits(0), "0");
        assert_eq!(group_digits(999), "999");
        assert_eq!(group_digits(20_000), "20,000");
        assert_eq!(group_digits(1_234_567), "1,234,567");
    }

    fn query(filter: Option<&str>, turn: Option<&str>) -> ListQuery {
        ListQuery { filter: filter.map(Into::into), turn: turn.map(Into::into), ..Default::default() }
    }

    #[test]
    fn status_and_turn_are_combined() {
        assert_eq!(conditions(&query(None, None)).unwrap(), (None, None));
        assert_eq!(conditions(&query(Some("all"), Some("all"))).unwrap(), (None, None));
        let (status, turn) = conditions(&query(Some("submitted"), Some("my_turn"))).unwrap();
        assert_eq!((status, turn), (Some("r.status = 'submitted'"), Some(MY_TURN)));
        assert_eq!(conditions(&query(Some("closed"), Some("their_turn"))).unwrap().1, Some(THEIR_TURN));
        assert_eq!(conditions(&query(Some("merged"), Some("mine"))).unwrap(), (Some("r.status = 'merged'"), Some(TURNS[2].1)));
    }

    #[test]
    fn every_status_has_a_filter() {
        for s in ["draft", "submitted", "approved", "merged", "purchased", "closed"] {
            assert!(conditions(&query(Some(s), None)).unwrap().0.is_some(), "{s}");
        }
    }

    #[test]
    fn old_filters_still_work() {
        assert_eq!(conditions(&query(Some("my_turn"), None)).unwrap(), (None, Some(MY_TURN)));
        assert_eq!(conditions(&query(Some("their_turn"), None)).unwrap(), (None, Some(THEIR_TURN)));
        assert_eq!(conditions(&query(Some("mine"), None)).unwrap(), (None, Some(TURNS[2].1)));
        assert_eq!(conditions(&query(Some("to_review"), None)).unwrap(), (None, Some(TURNS[3].1)));
        assert_eq!(conditions(&query(Some("waiting"), None)).unwrap(), (Some("r.status = 'submitted'"), None));
    }

    #[test]
    fn unknown_filter_or_turn_is_rejected() {
        assert!(conditions(&query(Some("nope"), None)).is_err());
        assert!(conditions(&query(None, Some("submitted"))).is_err());
    }
}
