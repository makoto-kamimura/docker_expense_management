//! ツール (README の 6.3 節・19.8 節)。処理は画面の API と同じ関数 (handlers::requests・chores など) を通す

mod chores;
mod requests;

use std::collections::HashMap;

use serde_json::{json, Value};
use uuid::Uuid;

use super::{datetime, id_name, int, list_of, nullable, obj, string, boolean, Tool, ToolError, CallError};
use crate::{
    error::ApiError,
    models::{Label, PurchaseRequest, RequestStatus},
};

pub fn all() -> Vec<Box<dyn Tool>> {
    vec![
        Box::new(requests::ListRequests),
        Box::new(requests::GetRequest),
        Box::new(requests::GetMyTurn),
        Box::new(requests::ListTypesAndLabels),
        Box::new(chores::ListChoresToday),
        Box::new(requests::CreateRequestDraft),
        Box::new(requests::UpdateRequestDraft),
        Box::new(requests::AddComment),
        Box::new(chores::CommitChore),
    ]
}

/// 画面と同じ状態の名前
pub fn status_label(s: RequestStatus) -> &'static str {
    match s {
        RequestStatus::Draft => "下書き",
        RequestStatus::Submitted => "申請/確認",
        RequestStatus::Approved => "承認",
        RequestStatus::Merged => "マージ",
        RequestStatus::Purchased => "完了",
        RequestStatus::Closed => "見送り",
    }
}

fn enum_str<T: serde::Serialize>(v: T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// 見つからないときのエラーを、対象の名前つきにする (ほかのグループ・他人の下書きも同じ)
pub fn not_found_as(what: &'static str) -> impl Fn(ApiError) -> CallError {
    move |e| match e {
        ApiError::NotFound | ApiError::Db(sqlx::Error::RowNotFound) => CallError::Tool(ToolError::not_found(what)),
        other => other.into(),
    }
}

/// 稟議の要約 (一覧・詳細・作成の結果で共通)
pub struct Summary<'a> {
    pub request: &'a PurchaseRequest,
    pub requester: (Uuid, &'a str),
    pub assignee: Option<(Uuid, &'a str)>,
    pub labels: &'a [Label],
    pub my_turn: bool,
}

pub fn summary(s: &Summary<'_>, types: &HashMap<Uuid, String>) -> Value {
    let r = s.request;
    let type_ref = r.type_id.map(|id| json!({ "id": id, "name": types.get(&id).cloned().unwrap_or_default() }));
    json!({
        "id": r.id,
        "title": r.title,
        "kind": enum_str(r.kind),
        "type": type_ref,
        "status": enum_str(r.status),
        "status_label": status_label(r.status),
        "price": r.price,
        "currency": r.currency,
        "requester": { "id": s.requester.0, "name": s.requester.1 },
        "assignee": s.assignee.map(|(id, name)| json!({ "id": id, "name": name })),
        "labels": s.labels.iter().map(|l| json!({ "id": l.id, "name": l.name })).collect::<Vec<_>>(),
        "my_turn": s.my_turn,
        "updated_at": datetime(r.updated_at),
    })
}

pub fn summary_schema() -> Value {
    obj(json!({
        "id": string(),
        "title": string(),
        "kind": { "type": "string", "enum": ["purchase", "outing", "activity"] },
        "type": nullable(id_name()),
        "status": { "type": "string", "enum": ["draft", "submitted", "approved", "merged", "purchased", "closed"] },
        "status_label": string(),
        "price": nullable(int()),
        "currency": string(),
        "requester": id_name(),
        "assignee": nullable(id_name()),
        "labels": list_of(id_name()),
        "my_turn": boolean(),
        "updated_at": { "type": "string", "format": "date-time" },
    }))
}
