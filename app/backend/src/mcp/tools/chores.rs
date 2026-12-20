//! 家事のツール

use chrono::NaiveDate;
use serde_json::{json, Value};
use uuid::Uuid;

use super::not_found_as;
use crate::{
    error::ApiError,
    handlers::chores::{self, period_start},
    mcp::{arg_uuid, boolean, int, list_of, nullable, obj, string, uuid_schema, CallResult, Principal, Tool, ToolError, UNTRUSTED},
    models::Member,
    state::AppState,
};

fn scope_enum() -> Value {
    json!({ "type": "string", "enum": ["all", "day", "week", "month"] })
}

fn push_schema() -> Value {
    obj(json!({ "scope": scope_enum(), "period_start": { "type": "string", "format": "date" } }))
}

pub struct ListChoresToday;

#[axum::async_trait]
impl Tool for ListChoresToday {
    fn name(&self) -> &'static str {
        "list_chores_today"
    }
    fn title(&self) -> &'static str {
        "今日の家事"
    }
    fn description(&self) -> String {
        format!("今日の家事と、自分が今日やったか、今の期間（今日・今週・今月）にやった回数、トロフィー（すべてクリアの記録）の状況を返す。非表示の家事は含まない。{UNTRUSTED}")
    }
    fn output_schema(&self) -> Value {
        obj(json!({
            "today": { "type": "string", "format": "date" },
            "chores": list_of(obj(json!({
                "id": string(),
                "name": string(),
                "frequency": nullable(obj(json!({ "period": { "type": "string", "enum": ["day", "week", "month"] }, "times": int() }))),
                "done_today_by_me": boolean(),
                "done_count_this_period": int(),
                "target_this_period": int(),
            }))),
            "my_stats": obj(json!({
                "commits_this_week": int(),
                "pushes": list_of(obj(json!({
                    "scope": scope_enum(), "label": string(), "period": string(),
                    "total": int(), "done": int(), "pushed": boolean(),
                }))),
            })),
        }))
    }
    async fn call(&self, state: &AppState, p: &Principal, _args: &Value) -> CallResult {
        let me: &Member = &p.member;
        let resp = chores::build_resp(state, me.family_id, me.id).await?;
        let week_start = period_start("week", resp.today);
        let (commits_this_week,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM chore_commits cc JOIN chores c ON c.id = cc.chore_id
              WHERE c.family_id = $1 AND cc.user_id = $2 AND cc.committed_on BETWEEN $3 AND $4",
        )
        .bind(me.family_id)
        .bind(me.id)
        .bind(week_start)
        .bind(resp.today)
        .fetch_one(&state.db)
        .await
        .map_err(ApiError::from)?;
        let chores: Vec<Value> = resp
            .chores
            .iter()
            .filter(|c| !c.chore.archived)
            .map(|c| {
                let frequency = c
                    .chore
                    .frequency_period
                    .as_ref()
                    .zip(c.chore.frequency_times)
                    .map(|(period, times)| json!({ "period": period, "times": times }));
                json!({
                    "id": c.chore.id,
                    "name": c.chore.name,
                    "frequency": frequency,
                    "done_today_by_me": c.committed_today,
                    "done_count_this_period": c.period_done,
                    "target_this_period": c.period_target,
                })
            })
            .collect();
        let pushes: Vec<Value> = resp
            .pushes
            .iter()
            .map(|s| json!({ "scope": s.scope, "label": s.label, "period": s.period, "total": s.total, "done": s.done, "pushed": s.pushed }))
            .collect();
        Ok(json!({
            "today": resp.today.to_string(),
            "chores": chores,
            "my_stats": { "commits_this_week": commits_this_week, "pushes": pushes },
        }))
    }
}

pub struct CommitChore;

/// 自分の今の期間のトロフィー (種類, 期間の初日)
async fn my_pushes(state: &AppState, me: &Member) -> Result<Vec<(String, NaiveDate)>, ApiError> {
    Ok(sqlx::query_as("SELECT scope, period_start FROM chore_pushes WHERE family_id = $1 AND user_id = $2")
        .bind(me.family_id)
        .bind(me.id)
        .fetch_all(&state.db)
        .await?)
}

#[axum::async_trait]
impl Tool for CommitChore {
    fn name(&self) -> &'static str {
        "commit_chore"
    }
    fn title(&self) -> &'static str {
        "家事をやった"
    }
    fn description(&self) -> String {
        "今日、その家事をやったことを記録する（同じ日に 2 回呼んでも 1 回分）。対象の家事をすべてクリアしたら、トロフィーが自動で記録される。家事の ID は list_chores_today で調べる。".into()
    }
    fn properties(&self) -> Value {
        json!({ "chore_id": uuid_schema("家事の ID") })
    }
    fn required(&self) -> Vec<&'static str> {
        vec!["chore_id"]
    }
    fn output_schema(&self) -> Value {
        obj(json!({
            "chore": obj(json!({ "id": string(), "name": string(), "done_today_by_me": boolean() })),
            "pushed": list_of(push_schema()),
        }))
    }
    fn write(&self) -> bool {
        true
    }
    fn idempotent(&self) -> bool {
        true
    }
    async fn call(&self, state: &AppState, p: &Principal, args: &Value) -> CallResult {
        let me = &p.member;
        let id: Uuid = arg_uuid(args, "chore_id").ok_or_else(|| ToolError::not_found("家事"))?;
        let before = my_pushes(state, me).await?;
        let chore = chores::commit_chore(state, me.family_id, me.id, id, Some("mcp")).await.map_err(not_found_as("家事"))?;
        // このコミットで取ったトロフィー (すべて → 毎日 → 週 → 月 の順)
        let after = my_pushes(state, me).await?;
        let pushed: Vec<Value> = chores::PUSH_SCOPES
            .iter()
            .filter_map(|s| after.iter().find(|(scope, start)| scope == s.key && !before.iter().any(|b| b.0 == *scope && b.1 == *start)))
            .map(|(scope, start)| json!({ "scope": scope, "period_start": start.to_string() }))
            .collect();
        Ok(json!({
            "chore": { "id": chore.id, "name": chore.name, "done_today_by_me": true },
            "pushed": pushed,
        }))
    }
}
