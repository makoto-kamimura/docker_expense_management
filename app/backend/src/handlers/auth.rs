use axum::{extract::State, http::HeaderMap, Json};
use chrono::Utc;
use uuid::Uuid;

use crate::{
    auth::{
        bearer_claims, hash_password, issue_token, load_member, login_method_allowed, sso_only_enforced,
        verify_password, AuthUser, LOGIN_PASSWORD,
    },
    error::{ApiError, ApiResult},
    handlers::{
        chores,
        labels,
        request_types,
        family::{family_info, generate_invite_code},
    },
    login_throttle::LoginThrottle,
    mcp::server::client_ip,
    models::{AuthResp, LoginReq, MeResp, MeUpdate, Member, RegisterReq, User},
    state::AppState,
};

pub async fn register(
    State(state): State<AppState>,
    Json(req): Json<RegisterReq>,
) -> ApiResult<Json<AuthResp>> {
    let email = req.email.trim().to_lowercase();
    if email.is_empty() || req.password.len() < 8 || req.name.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "名前・メールアドレス・8文字以上のパスワードを入力してください".into(),
        ));
    }
    let family_name = req.family_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let invite_code = req.invite_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if family_name.is_some() == invite_code.is_some() {
        return Err(ApiError::BadRequest(
            "グループの名前 (新規作成) か招待コード (参加) のどちらかを入力してください".into(),
        ));
    }
    let exists: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM users WHERE lower(email) = $1")
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_some() {
        return Err(ApiError::Conflict("このメールアドレスは登録済みです".into()));
    }
    let hash = hash_password(&req.password)?;

    let mut tx = state.db.begin().await?;
    // 家族を作った人は全権限 (Admin)、招待コードで参加した人は Requester / Reviewer
    let (family_id, is_admin) = match (family_name, invite_code) {
        (Some(name), _) => {
            let (id,): (Uuid,) =
                sqlx::query_as("INSERT INTO families (name, invite_code) VALUES ($1, $2) RETURNING id")
                    .bind(name)
                    .bind(generate_invite_code())
                    .fetch_one(&mut *tx)
                    .await?;
            chores::create_defaults(&mut tx, id).await?;
            labels::create_defaults(&mut tx, id).await?;
            request_types::create_defaults(&mut tx, id).await?;
            (id, true)
        }
        (None, Some(code)) => {
            let row: Option<(Uuid,)> =
                sqlx::query_as("SELECT id FROM families WHERE invite_code = $1")
                    .bind(code.to_uppercase())
                    .fetch_optional(&mut *tx)
                    .await?;
            let (id,) = row.ok_or_else(|| ApiError::BadRequest("招待コードが正しくありません".into()))?;
            (id, false)
        }
        (None, None) => unreachable!(),
    };
    let (user_id,): (Uuid,) = sqlx::query_as(
        "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(&email)
    .bind(&hash)
    .bind(req.name.trim())
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO family_members (family_id, user_id, can_request, can_review, is_admin)
         VALUES ($1, $2, TRUE, TRUE, $3)",
    )
    .bind(family_id)
    .bind(user_id)
    .bind(is_admin)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let user = load_member(&state, user_id).await?.ok_or(ApiError::NotFound)?;
    Ok(Json(AuthResp {
        token: issue_token(&state.config.jwt_secret, user_id, Utc::now().timestamp(), LOGIN_PASSWORD)?,
        user,
    }))
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<LoginReq>,
) -> ApiResult<Json<AuthResp>> {
    let user: Option<User> =
        sqlx::query_as("SELECT id, password_hash FROM users WHERE lower(email) = lower($1)")
            .bind(req.email.trim())
            .fetch_optional(&state.db)
            .await?;
    let throttle = LoginThrottle::new(user.as_ref().map(|u| u.id), &req.email, client_ip(&headers).as_deref());
    if let Some(wait) = throttle.retry_after() {
        return Err(ApiError::TooManyRequests(format!(
            "ログインの失敗が続いています。{}分ほど待ってから、もう一度お試しください",
            wait.div_ceil(60)
        )));
    }
    let Some(user) = user else {
        // 利用者がいるときと同じだけの計算をしてから断る
        hash_password("dummy")?;
        throttle.fail();
        return Err(ApiError::Unauthorized);
    };
    if !verify_password(&req.password, &user.password_hash)? {
        throttle.fail();
        return Err(ApiError::Unauthorized);
    }
    throttle.succeed();
    // 家族に所属していないユーザーはログインさせない
    let member = load_member(&state, user.id).await?.ok_or(ApiError::Unauthorized)?;
    // 「SSO だけ」にした人は、パスワードが正しくても SSO へ案内する
    // (パスワードを確かめたあとに判定するので、パスワードを知らない人には設定が分からない)
    if !login_method_allowed(member.sso_only, LOGIN_PASSWORD, sso_only_enforced(&state)) {
        return Err(ApiError::SsoRequired);
    }
    Ok(Json(AuthResp {
        token: issue_token(&state.config.jwt_secret, user.id, Utc::now().timestamp(), LOGIN_PASSWORD)?,
        user: member,
    }))
}

/// 使っている間はログインを延ばす。ログインした時刻はそのままなので、ログインから30日で切れる。
pub async fn refresh(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<AuthResp>> {
    let claims = bearer_claims(&headers, &state)?;
    let member = load_member(&state, claims.sub).await?.ok_or(ApiError::Unauthorized)?;
    // 「SSO だけ」にした人の、パスワードで入ったトークンは延ばさない
    if !login_method_allowed(member.sso_only, claims.login_method(), sso_only_enforced(&state)) {
        return Err(ApiError::Unauthorized);
    }
    // 以前の (ログインした時刻を持たない) トークンは、今ログインしたものとして扱う
    let auth_time = if claims.auth_time > 0 { claims.auth_time } else { Utc::now().timestamp() };
    Ok(Json(AuthResp {
        token: issue_token(&state.config.jwt_secret, member.id, auth_time, claims.login_method())?,
        user: member,
    }))
}

pub async fn me(State(state): State<AppState>, AuthUser(me): AuthUser) -> ApiResult<Json<MeResp>> {
    Ok(Json(me_resp(&state, me).await?))
}

async fn me_resp(state: &AppState, me: Member) -> ApiResult<MeResp> {
    let (onboarded,): (bool,) =
        sqlx::query_as("SELECT onboarded_at IS NOT NULL FROM users WHERE id = $1")
            .bind(me.id)
            .fetch_one(&state.db)
            .await?;
    let family = family_info(state, &me).await?;
    let (sso_only, login_method) = (me.sso_only, me.login_method.clone());
    Ok(MeResp {
        member: me,
        family,
        onboarded,
        sso_only,
        login_method,
    })
}

/// 表示名の長さの上限 (文字数)
const MAX_NAME: usize = 50;

/// 表示名を整える (前後の空白を除く)。空や長すぎる名前はエラー
fn normalize_name(name: &str) -> ApiResult<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ApiError::BadRequest("表示名を入力してください".into()));
    }
    if name.chars().count() > MAX_NAME {
        return Err(ApiError::BadRequest(format!("表示名は{MAX_NAME}文字以内にしてください")));
    }
    Ok(name)
}

/// 自分の表示名を変える。名前は表示のたびに users から引くので、過去の稟議やコメントにも反映される
pub async fn update_me(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
    Json(input): Json<MeUpdate>,
) -> ApiResult<Json<MeResp>> {
    let name = normalize_name(&input.name)?;
    sqlx::query("UPDATE users SET name = $1 WHERE id = $2")
        .bind(name)
        .bind(me.id)
        .execute(&state.db)
        .await?;
    let member = load_member(&state, me.id).await?.ok_or(ApiError::NotFound)?;
    Ok(Json(me_resp(&state, member).await?))
}

/// 初回オンボーディングを見終えたことを記録する
pub async fn complete_onboarding(
    State(state): State<AppState>,
    AuthUser(me): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    sqlx::query("UPDATE users SET onboarded_at = COALESCE(onboarded_at, now()) WHERE id = $1")
        .bind(me.id)
        .execute(&state.db)
        .await?;
    Ok(Json(serde_json::json!({ "onboarded": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_is_trimmed() {
        assert_eq!(normalize_name("  ママ \n").unwrap(), "ママ");
    }

    #[test]
    fn empty_name_is_rejected() {
        assert!(normalize_name("").is_err());
        assert!(normalize_name("   ").is_err());
    }

    #[test]
    fn name_length_is_counted_in_chars() {
        assert!(normalize_name(&"あ".repeat(MAX_NAME)).is_ok());
        assert!(normalize_name(&"あ".repeat(MAX_NAME + 1)).is_err());
    }
}
