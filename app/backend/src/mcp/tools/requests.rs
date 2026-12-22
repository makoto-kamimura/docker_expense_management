//! 稟議のツール

use std::collections::HashMap;

use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{not_found_as, status_label, summary, summary_schema, Summary};
use crate::{
    auth::MEMBER_SELECT,
    handlers::{labels::family_labels, request_types::family_types, requests},
    mcp::{
        arg_uuid, boolean, clip, datetime, id_name, int, list_of, normalize, nullable, obj, page, paging_properties, string,
        uuid_schema, CallResult, Principal, Tool, ToolError, UNTRUSTED,
    },
    models::{AlternativeProduct, ListQuery, Member, PurchaseRequest, RequestInput, TimelineEntry},
    state::AppState,
};

/// グループの種類の名前 (ID → 名前)
async fn type_names(state: &AppState, me: &Member) -> Result<HashMap<Uuid, String>, crate::error::ApiError> {
    Ok(family_types(state, me.family_id).await?.into_iter().map(|t| (t.id, t.name)).collect())
}

/// 1 件の稟議の要約 (詳細を組み立てて作る。既読にしない)
async fn summary_of(state: &AppState, me: &Member, id: Uuid) -> CallResult {
    let request = requests::load_request(state, me, id).await.map_err(not_found_as("稟議"))?;
    let detail = requests::build_detail(state, me, request).await?;
    let types = type_names(state, me).await?;
    Ok(summary(
        &Summary {
            request: &detail.request,
            requester: (detail.requester.id, &detail.requester.name),
            assignee: detail.assignee.as_ref().map(|a| (a.id, a.name.as_str())),
            labels: &detail.labels,
            my_turn: detail.my_turn,
        },
        &types,
    ))
}

fn list_items_to_json(items: &[crate::models::RequestListItem], types: &HashMap<Uuid, String>) -> Vec<Value> {
    items
        .iter()
        .map(|i| {
            summary(
                &Summary {
                    request: &i.request,
                    requester: (i.request.requester_id, &i.requester_name),
                    assignee: i.request.assignee_id.zip(i.assignee_name.as_deref()),
                    labels: &i.labels.0,
                    my_turn: i.my_turn,
                },
                types,
            )
        })
        .collect()
}

// ---------------------------------------------------------------------------
// list_requests
// ---------------------------------------------------------------------------

pub struct ListRequests;

#[axum::async_trait]
impl Tool for ListRequests {
    fn name(&self) -> &'static str {
        "list_requests"
    }
    fn title(&self) -> &'static str {
        "稟議を探す"
    }
    fn description(&self) -> String {
        format!("グループの稟議の一覧を返す。状態（下書き・申請/確認・承認・マージ・完了・見送り）か、自分がレビューするもの・自分の申請と、番（自分の番・相手の番）で絞れる。タイトルから ID を探すときにも使う。下書きは自分のものだけ。{UNTRUSTED}")
    }
    fn properties(&self) -> Value {
        let mut p = Map::new();
        p.insert(
            "filter".into(),
            json!({ "type": "string", "enum": ["all", "draft", "submitted", "approved", "merged", "purchased", "closed", "to_review", "mine"], "default": "all",
                    "description": "状態か種類。submitted = 申請/確認、approved = 承認（マージ待ち）、merged = マージ（購入待ち）、purchased = 完了、closed = 見送り、to_review = 自分がレビューするもの、mine = 自分の申請" }),
        );
        p.insert("turn".into(), json!({ "type": "string", "enum": ["all", "my_turn", "their_turn"], "default": "all", "description": "番" }));
        p.insert("type_id".into(), uuid_schema("稟議の種類（list_types_and_labels で調べる）"));
        p.insert("label_id".into(), uuid_schema("ラベル（list_types_and_labels で調べる）"));
        p.insert(
            "query".into(),
            json!({ "type": "string", "minLength": 1, "maxLength": 100, "description": "タイトル・商品名の部分一致（大文字小文字・全角半角を区別しない）" }),
        );
        paging_properties(&mut p);
        Value::Object(p)
    }
    fn output_schema(&self) -> Value {
        obj(json!({ "requests": list_of(summary_schema()), "total": int(), "next_cursor": nullable(string()) }))
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let q = ListQuery {
            filter: args.get("filter").and_then(|v| v.as_str()).map(str::to_string),
            turn: args.get("turn").and_then(|v| v.as_str()).map(str::to_string),
            kind: None,
            type_id: arg_uuid(args, "type_id"),
            label: arg_uuid(args, "label_id"),
        };
        let mut items = requests::list_items(state, me, &q).await?;
        if let Some(needle) = args.get("query").and_then(|v| v.as_str()).map(normalize) {
            items.retain(|i| {
                normalize(&i.request.title).contains(&needle)
                    || i.request.product_name.as_deref().is_some_and(|n| normalize(n).contains(&needle))
            });
        }
        let total = items.len();
        let (rows, next) = page(items, args)?;
        let types = type_names(state, me).await?;
        Ok(json!({ "requests": list_items_to_json(&rows, &types), "total": total, "next_cursor": next }))
    }
}

// ---------------------------------------------------------------------------
// get_request
// ---------------------------------------------------------------------------

pub struct GetRequest;

/// 画面でできる操作の名前 (permissions の can_ を外したもの)
fn allowed_actions(p: &crate::models::Permissions) -> Vec<&'static str> {
    [
        (p.can_edit, "edit"),
        (p.can_submit, "submit"),
        (p.can_approve, "approve"),
        (p.can_reject, "reject"),
        (p.can_merge, "merge"),
        (p.can_mark_purchased, "mark_purchased"),
        (p.can_close, "close"),
        (p.can_reopen, "reopen"),
        (p.can_delete, "delete"),
        (p.can_comment, "comment"),
        (p.can_label, "label"),
        (p.can_assign, "assign"),
    ]
    .into_iter()
    .filter_map(|(ok, name)| ok.then_some(name))
    .collect()
}

/// 自由入力の文字を切って入れる。切ったら truncated を立てる
fn put_text(out: &mut Map<String, Value>, key: &str, value: Option<&str>, truncated: &mut bool) {
    match value {
        Some(v) => {
            let (text, cut) = clip(v);
            *truncated |= cut;
            out.insert(key.into(), json!(text));
        }
        None => {
            out.insert(key.into(), Value::Null);
        }
    }
}

const COMMENTS_LIMIT: usize = 20;

#[axum::async_trait]
impl Tool for GetRequest {
    fn name(&self) -> &'static str {
        "get_request"
    }
    fn title(&self) -> &'static str {
        "稟議の詳細"
    }
    fn description(&self) -> String {
        format!("稟議 1 つの中身（理由・価格・商品・比較・予定日・承認したらしてほしいこと）、レビュアーと判定、最近のコメント 20 件、自分が画面でできる操作を返す。読んでも通知は既読にならない。ID は list_requests で調べる。{UNTRUSTED}")
    }
    fn properties(&self) -> Value {
        json!({ "request_id": uuid_schema("稟議の ID") })
    }
    fn required(&self) -> Vec<&'static str> {
        vec!["request_id"]
    }
    fn output_schema(&self) -> Value {
        let mut request = summary_schema();
        let extra = json!({
            "reason": nullable(string()), "product_name": nullable(string()), "product_url": nullable(string()),
            "seller": nullable(string()), "planned_date": nullable(json!({ "type": "string", "format": "date" })),
            "end_date": nullable(json!({ "type": "string", "format": "date" })), "notes": nullable(string()),
            "approval_tasks": nullable(string()), "parent_id": nullable(string()), "children_ids": list_of(string()),
            "truncated": boolean(),
        });
        for (k, v) in extra.as_object().into_iter().flatten() {
            request["properties"][k] = v.clone();
            if let Some(r) = request["required"].as_array_mut() {
                r.push(json!(k));
            }
        }
        obj(json!({
            "request": request,
            "reviewers": list_of(obj(json!({ "id": string(), "name": string(),
                "decision": { "type": "string", "enum": ["pending", "approved", "rejected"] } }))),
            "alternatives": list_of(obj(json!({ "name": string(), "price": nullable(int()), "url": nullable(string()), "notes": nullable(string()) }))),
            "comments": list_of(obj(json!({ "id": string(), "author": nullable(id_name()), "body": string(),
                "via": nullable(string()), "truncated": boolean(), "created_at": { "type": "string", "format": "date-time" } }))),
            "attachments": list_of(obj(json!({ "kind": { "type": "string", "enum": ["evidence", "receipt"] }, "file_name": string() }))),
            "allowed_actions": list_of(string()),
        }))
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let id = arg_uuid(args, "request_id").ok_or_else(|| ToolError::not_found("稟議"))?;
        // 画面の GET /requests/:id と違い、通知を既読にしない
        let request = requests::load_request(state, me, id).await.map_err(not_found_as("稟議"))?;
        let d = requests::build_detail(state, me, request).await?;
        let types = type_names(state, me).await?;
        let r: &PurchaseRequest = &d.request;
        let mut out = summary(
            &Summary {
                request: r,
                requester: (d.requester.id, &d.requester.name),
                assignee: d.assignee.as_ref().map(|a| (a.id, a.name.as_str())),
                labels: &d.labels,
                my_turn: d.my_turn,
            },
            &types,
        );
        let mut truncated = false;
        let m = out.as_object_mut().expect("summary is an object");
        put_text(m, "reason", Some(&r.reason), &mut truncated);
        put_text(m, "product_name", r.product_name.as_deref(), &mut truncated);
        m.insert("product_url".into(), json!(r.product_url));
        put_text(m, "seller", Some(&r.seller), &mut truncated);
        m.insert("planned_date".into(), json!(r.planned_date.map(|d| d.to_string())));
        m.insert("end_date".into(), json!(r.end_date.map(|d| d.to_string())));
        put_text(m, "notes", r.notes.as_deref(), &mut truncated);
        put_text(m, "approval_tasks", r.approval_tasks.as_deref(), &mut truncated);
        m.insert("parent_id".into(), json!(d.parent.as_ref().map(|p| p.id)));
        m.insert("children_ids".into(), json!(d.children.iter().map(|c| c.id).collect::<Vec<_>>()));
        m.insert("truncated".into(), json!(truncated));

        let comments: Vec<Value> = d
            .timeline
            .iter()
            .filter_map(|e| match e {
                TimelineEntry::Comment { id, user, body, via, created_at, .. } => {
                    let (text, cut) = clip(body);
                    Some(json!({
                        "id": id,
                        "author": user.as_ref().map(|u| json!({ "id": u.id, "name": u.name })),
                        "body": text,
                        "via": via,
                        "truncated": cut,
                        "created_at": datetime(*created_at),
                    }))
                }
                _ => None,
            })
            .collect();
        let skip = comments.len().saturating_sub(COMMENTS_LIMIT);
        let alternatives = |a: &AlternativeProduct| {
            json!({ "name": a.name, "price": a.price, "url": a.url, "notes": a.notes.as_deref().map(|n| clip(n).0) })
        };
        Ok(json!({
            "request": out,
            "reviewers": d.reviewers.iter().map(|v| json!({ "id": v.id, "name": v.name, "decision": v.decision })).collect::<Vec<_>>(),
            "alternatives": d.alternatives.iter().map(alternatives).collect::<Vec<_>>(),
            "comments": comments.into_iter().skip(skip).collect::<Vec<_>>(),
            "attachments": d.attachments.iter().map(|a| json!({ "kind": a.kind, "file_name": a.file_name })).collect::<Vec<_>>(),
            "allowed_actions": allowed_actions(&d.permissions),
        }))
    }
}

// ---------------------------------------------------------------------------
// get_my_turn
// ---------------------------------------------------------------------------

pub struct GetMyTurn;

const MY_TURN_LIMIT: usize = 20;

#[axum::async_trait]
impl Tool for GetMyTurn {
    fn name(&self) -> &'static str {
        "get_my_turn"
    }
    fn title(&self) -> &'static str {
        "自分の番の稟議"
    }
    fn description(&self) -> String {
        format!("いま自分が動く番の稟議（レビュー・マージ・購入など）と、タブごとの件数を返す。「やることある？」に使う。{UNTRUSTED}")
    }
    fn output_schema(&self) -> Value {
        let counts = |keys: &[&str]| obj(Value::Object(keys.iter().map(|k| (k.to_string(), int())).collect()));
        obj(json!({
            "counts": obj(json!({
                "status": counts(&["all", "draft", "submitted", "approved", "merged", "purchased", "closed"]),
                "turn": counts(&["all", "my_turn", "their_turn", "mine", "to_review"]),
            })),
            "my_turn": list_of(summary_schema()),
        }))
    }
    async fn call(&self, state: &AppState, p: &Principal, _args: &Value) -> CallResult {
        let me = &p.member;
        let counts = requests::count_items(state, me, &ListQuery::default()).await?;
        let q = ListQuery { turn: Some("my_turn".into()), ..ListQuery::default() };
        let mut items = requests::list_items(state, me, &q).await?;
        items.truncate(MY_TURN_LIMIT);
        let types = type_names(state, me).await?;
        Ok(json!({ "counts": counts, "my_turn": list_items_to_json(&items, &types) }))
    }
}

// ---------------------------------------------------------------------------
// list_types_and_labels
// ---------------------------------------------------------------------------

pub struct ListTypesAndLabels;

#[axum::async_trait]
impl Tool for ListTypesAndLabels {
    fn name(&self) -> &'static str {
        "list_types_and_labels"
    }
    fn title(&self) -> &'static str {
        "稟議の種類とラベル"
    }
    fn description(&self) -> String {
        format!("稟議の種類・ラベル・グループのメンバー（レビュアーに選べる人）を返す。下書きを作るときの ID を調べるのに使う。{UNTRUSTED}")
    }
    fn output_schema(&self) -> Value {
        obj(json!({
            "types": list_of(obj(json!({ "id": string(), "name": string(), "base": { "type": "string", "enum": ["purchase", "outing", "activity"] } }))),
            "labels": list_of(obj(json!({ "id": string(), "name": string(), "color": string() }))),
            "members": list_of(obj(json!({ "id": string(), "name": string(), "can_review": boolean() }))),
        }))
    }
    async fn call(&self, state: &AppState, p: &Principal, _args: &Value) -> CallResult {
        let me = &p.member;
        let types = family_types(state, me.family_id).await?;
        let labels = family_labels(state, me.family_id).await?;
        let members: Vec<Member> = sqlx::query_as(&format!("{MEMBER_SELECT} WHERE m.family_id = $1 ORDER BY m.created_at"))
            .bind(me.family_id)
            .fetch_all(&state.db)
            .await
            .map_err(crate::error::ApiError::from)?;
        Ok(json!({
            "types": types.iter().filter(|t| !t.hidden).map(|t| json!({ "id": t.id, "name": t.name, "base": t.base })).collect::<Vec<_>>(),
            "labels": labels.iter().map(|l| json!({ "id": l.id, "name": l.name, "color": l.color })).collect::<Vec<_>>(),
            // メールアドレスは返さない
            "members": members.iter().map(|m| json!({ "id": m.id, "name": m.name, "can_review": m.can_review })).collect::<Vec<_>>(),
        }))
    }
}

// ---------------------------------------------------------------------------
// create_request_draft / update_request_draft
// ---------------------------------------------------------------------------

/// 下書きの項目 (作成と修正で共通)。`nullable` なら修正用 (null で空にする)
fn draft_properties(nullable_fields: bool) -> Map<String, Value> {
    let n = |v: Value| if nullable_fields { nullable(v) } else { v };
    let text = |max: u32, desc: &str| n(json!({ "type": "string", "maxLength": max, "description": desc }));
    let date = |desc: &str| n(json!({ "type": "string", "format": "date", "description": desc }));
    let url = |desc: &str| n(json!({ "type": "string", "format": "uri", "maxLength": 2000, "description": desc }));
    let ids = |desc: &str| {
        n(json!({ "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 10, "uniqueItems": true, "description": desc }))
    };
    let mut p = Map::new();
    p.insert("type_id".into(), uuid_schema("稟議の種類（list_types_and_labels で調べる）"));
    p.insert("title".into(), json!({ "type": "string", "minLength": 1, "maxLength": 100 }));
    p.insert("reason".into(), text(4000, "なぜ必要か"));
    p.insert("price".into(), n(json!({ "type": "integer", "minimum": 0, "maximum": 100_000_000, "description": "金額（グループの通貨。画面と同じ値）" })));
    p.insert("product_name".into(), text(200, "商品名（お出かけなら行き先）"));
    p.insert("product_url".into(), url("商品のページ（http / https）"));
    p.insert("seller".into(), text(200, "購入先（お出かけなら予約先）"));
    p.insert("planned_date".into(), date("予定日（お出かけなら行く日）"));
    p.insert("end_date".into(), date("お出かけの帰る日"));
    p.insert("notes".into(), text(4000, "メモ"));
    p.insert("approval_tasks".into(), text(2000, "承認したらしてほしいこと"));
    p.insert(
        "alternatives".into(),
        n(json!({
            "type": "array", "maxItems": 5, "description": "比較する商品",
            "items": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "price": { "type": "integer", "minimum": 0, "maximum": 100_000_000 },
                    "url": { "type": "string", "format": "uri", "maxLength": 2000 },
                    "notes": { "type": "string", "maxLength": 1000 }
                },
                "required": ["name"],
                "additionalProperties": false
            }
        })),
    );
    p.insert("label_ids".into(), ids("付けるラベル（この集合に置き換える）"));
    p.insert("reviewer_ids".into(), ids("レビュアーの候補（申請は利用者が画面で行う。自分は選べない）"));
    p.insert("assignee_id".into(), n(uuid_schema("担当者（マージされたあとに動く人。省略すると申請者）")));
    p
}

const DRAFT_FIELDS: [&str; 14] = [
    "type_id", "title", "reason", "price", "product_name", "product_url", "seller", "planned_date", "end_date", "notes",
    "approval_tasks", "alternatives", "label_ids", "reviewer_ids",
];

/// 画面の API と同じ入力 (RequestInput) を JSON から作る。項目の検査は画面と同じ関数で行う
fn request_input(body: Value) -> Result<RequestInput, ToolError> {
    serde_json::from_value(body).map_err(|e| ToolError::new("invalid", format!("入力が正しくありません: {e}")))
}

fn open_url(state: &AppState, id: Uuid) -> String {
    let origin = crate::config::origin_of(&state.config.mcp.resource_url).unwrap_or_default();
    format!("{origin}/requests/{id}")
}

pub struct CreateRequestDraft;

#[axum::async_trait]
impl Tool for CreateRequestDraft {
    fn name(&self) -> &'static str {
        "create_request_draft"
    }
    fn title(&self) -> &'static str {
        "稟議の下書きを作る"
    }
    fn description(&self) -> String {
        "稟議の下書きを作る。申請（レビューに出す）は利用者が画面で行うので、レビュアーには通知されない。理由・価格・比較する商品など、会話で分かったことを埋め、足りない情報は利用者に聞く。種類・ラベル・メンバーの ID は先に list_types_and_labels で調べる。".into()
    }
    fn properties(&self) -> Value {
        Value::Object(draft_properties(false))
    }
    fn required(&self) -> Vec<&'static str> {
        vec!["type_id", "title"]
    }
    fn output_schema(&self) -> Value {
        obj(json!({ "request": summary_schema(), "open_url": string() }))
    }
    fn write(&self) -> bool {
        true
    }
    fn available(&self, me: &Member) -> bool {
        me.can_request
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let mut body = args.as_object().cloned().unwrap_or_default();
        body.entry("price").or_insert(json!(0));
        // 種類はグループのものに限る (ほかのグループの種類は存在しないものと同じ)
        let type_id = arg_uuid(args, "type_id");
        if !type_names(state, me).await?.contains_key(&type_id.unwrap_or_default()) {
            return Err(ToolError::not_found("稟議の種類").into());
        }
        let input = request_input(Value::Object(body))?;
        let id = requests::create_request(state, me, input, Some("mcp")).await?;
        Ok(json!({ "request": summary_of(state, me, id).await?, "open_url": open_url(state, id) }))
    }
}

pub struct UpdateRequestDraft;

#[axum::async_trait]
impl Tool for UpdateRequestDraft {
    fn name(&self) -> &'static str {
        "update_request_draft"
    }
    fn title(&self) -> &'static str {
        "下書きを直す"
    }
    fn description(&self) -> String {
        "自分の稟議のうち、下書きか申請/確認の状態のものを直す。指定した項目だけ変え、null を送った項目は空にする。申請/確認の間に直すと、レビュアーに知らせる（レビュアーは 1 人以上残す）。申請は利用者が画面で行う。".into()
    }
    fn properties(&self) -> Value {
        let mut p = draft_properties(true);
        // 種類とタイトルは空にできない
        p.insert("type_id".into(), uuid_schema("稟議の種類"));
        p.insert("title".into(), json!({ "type": "string", "minLength": 1, "maxLength": 100 }));
        p.insert("request_id".into(), uuid_schema("直す稟議の ID"));
        Value::Object(p)
    }
    fn required(&self) -> Vec<&'static str> {
        vec!["request_id"]
    }
    fn output_schema(&self) -> Value {
        obj(json!({ "request": summary_schema() }))
    }
    fn write(&self) -> bool {
        true
    }
    fn idempotent(&self) -> bool {
        true
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let id = arg_uuid(args, "request_id").ok_or_else(|| ToolError::not_found("稟議"))?;
        let old = requests::load_request(state, me, id).await.map_err(not_found_as("稟議"))?;
        if old.requester_id != me.id || !old.status.is_editable() {
            return Err(ToolError::new("conflict", format!("この稟議は今は直せません（状態：{}）", status_label(old.status))).into());
        }
        if let Some(type_id) = arg_uuid(args, "type_id") {
            if !type_names(state, me).await?.contains_key(&type_id) {
                return Err(ToolError::not_found("稟議の種類").into());
            }
        }
        let detail = requests::build_detail(state, me, old).await?;
        let r = &detail.request;
        // 今の値から始めて、送られた項目だけ置き換える
        let mut body = json!({
            "type_id": r.type_id,
            "title": r.title,
            "reason": r.reason,
            "price": r.price,
            "product_name": r.product_name,
            "product_url": r.product_url,
            "seller": r.seller,
            "planned_date": r.planned_date,
            "end_date": r.end_date,
            "notes": r.notes,
            "approval_tasks": r.approval_tasks,
            "alternatives": detail.alternatives.iter().map(|a| json!({ "name": a.name, "price": a.price, "url": a.url, "notes": a.notes })).collect::<Vec<_>>(),
            "reviewer_ids": detail.reviewers.iter().map(|v| v.id).collect::<Vec<_>>(),
        });
        let given = args.as_object().cloned().unwrap_or_default();
        for key in DRAFT_FIELDS {
            if let Some(v) = given.get(key) {
                body[key] = match (key, v) {
                    // null は空にする
                    ("price", Value::Null) => json!(0),
                    ("reason" | "seller", Value::Null) => json!(""),
                    ("alternatives" | "reviewer_ids" | "label_ids", Value::Null) => json!([]),
                    _ => v.clone(),
                };
            }
        }
        if let Some(v) = given.get("assignee_id") {
            body["assignee_id"] = v.clone();
        }
        let input = request_input(body)?;
        requests::update_request(state, me, id, input, Some("mcp")).await?;
        Ok(json!({ "request": summary_of(state, me, id).await? }))
    }
}


// ---------------------------------------------------------------------------
// add_comment
// ---------------------------------------------------------------------------

pub struct AddComment;

#[axum::async_trait]
impl Tool for AddComment {
    fn name(&self) -> &'static str {
        "add_comment"
    }
    fn title(&self) -> &'static str {
        "コメントする"
    }
    fn description(&self) -> String {
        "稟議にコメントする。質問への回答や、補足の情報を書くのに使う。コメントする前に、文面を利用者に確かめる。コメントは申請者・レビュアー・担当者に通知される（開いている画面にはすぐに出る）。".into()
    }
    fn properties(&self) -> Value {
        json!({
            "request_id": uuid_schema("稟議の ID"),
            "body": { "type": "string", "minLength": 1, "maxLength": 4000 },
        })
    }
    fn required(&self) -> Vec<&'static str> {
        vec!["request_id", "body"]
    }
    fn output_schema(&self) -> Value {
        obj(json!({ "comment": obj(json!({ "id": string(), "body": string(), "created_at": { "type": "string", "format": "date-time" } })) }))
    }
    fn write(&self) -> bool {
        true
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let id = arg_uuid(args, "request_id").ok_or_else(|| ToolError::not_found("稟議"))?;
        let body = args.get("body").and_then(|v| v.as_str()).unwrap_or("");
        let comment_id = requests::post_comment(state, me, id, body, Some("mcp")).await.map_err(not_found_as("稟議"))?;
        let (text, created_at): (String, chrono::DateTime<chrono::Utc>) =
            sqlx::query_as("SELECT body, created_at FROM comments WHERE id = $1")
                .bind(comment_id)
                .fetch_one(&state.db)
                .await
                .map_err(crate::error::ApiError::from)?;
        Ok(json!({ "comment": { "id": comment_id, "body": text, "created_at": datetime(created_at) } }))
    }
}
