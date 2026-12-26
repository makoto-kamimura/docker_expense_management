use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

/// 「送られなかった」(None) と「null が送られた」(Some(None)) を区別して受け取る。`#[serde(default)]` と一緒に使う
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/// Draft (下書き) → Submitted (申請/確認) → Approved (承認) → Merged (マージ) → Purchased (完了)
/// (申請のあとはいつでも Closed = 見送り。却下・取り下げ)
///
/// DB の型 `request_status` には、以前の `under_review` と `changes_needed` が残っている
/// (enum の値は消せないため)。どちらも起動時に `submitted` へ移すので、行には現れない。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, sqlx::Type, PartialEq, Eq)]
#[sqlx(type_name = "request_status", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum RequestStatus {
    Draft,
    Submitted,
    Approved,
    Merged,
    Purchased,
    Closed,
}

impl RequestStatus {
    /// Requester が内容を編集できる状態 (申請/確認の間も、コメントを受けて直せる)
    pub fn is_editable(self) -> bool {
        matches!(self, Self::Draft | Self::Submitted)
    }
    /// Reviewer の判定待ち
    pub fn is_in_review(self) -> bool {
        self == Self::Submitted
    }
    pub fn is_finished(self) -> bool {
        matches!(self, Self::Purchased | Self::Closed)
    }
    /// 結果が出た (マージした・完了した・見送った)。次の回に引き継げる
    pub fn is_decided(self) -> bool {
        self == Self::Merged || self.is_finished()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, sqlx::Type, PartialEq, Eq)]
#[sqlx(type_name = "request_category", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum RequestCategory {
    Home,
    Electronics,
    Hobby,
    Travel,
    Education,
    Other,
    Leisure,
    Dining,
}

/// 稟議の種類。流れは同じで、画面の項目名と申請時の必須項目が変わる。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, sqlx::Type, PartialEq, Eq, Default)]
#[sqlx(type_name = "request_kind", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum RequestKind {
    /// 買う
    #[default]
    Purchase,
    /// 行く
    Outing,
    /// する
    Activity,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, sqlx::Type, PartialEq, Eq)]
#[sqlx(type_name = "reviewer_decision", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum ReviewerDecision {
    Pending,
    Approved,
    Rejected,
}

/// evidence = 購入判断のための資料 (見積書・カタログ等), receipt = 購入後のレシート・領収書
#[derive(Debug, Clone, Copy, Serialize, Deserialize, sqlx::Type, PartialEq, Eq)]
#[sqlx(type_name = "attachment_kind", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Evidence,
    Receipt,
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Family {
    pub id: Uuid,
    pub name: String,
    pub invite_code: String,
    pub currency: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub password_hash: String,
}

/// ログインユーザー / 家族メンバー。権限は毎リクエスト DB から読むので変更が即時に反映される。
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Member {
    pub id: Uuid,
    #[serde(skip_serializing)]
    pub family_id: Uuid,
    pub email: String,
    pub name: String,
    pub avatar_url: Option<String>,
    pub can_request: bool,
    pub can_review: bool,
    pub is_admin: bool,
    /// 「SSO だけでログインする」。ほかのメンバーには見せない (本人には MeResp で返す)
    #[serde(skip_serializing)]
    #[sqlx(default)]
    pub sso_only: bool,
    /// このリクエストのトークンのログイン方法 (`pwd` / `sso`)。DB にはない
    #[serde(skip_serializing)]
    #[sqlx(skip)]
    pub login_method: String,
}

/// 画面表示用の最小限のユーザー情報
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct UserRef {
    pub id: Uuid,
    pub name: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PurchaseRequest {
    pub id: Uuid,
    #[serde(skip_serializing)]
    pub family_id: Uuid,
    pub requester_id: Uuid,
    pub kind: RequestKind,
    /// 種類 (request_types)。kind はその種類の型
    pub type_id: Option<Uuid>,
    /// 分岐元の稟議
    pub parent_id: Option<Uuid>,
    pub title: String,
    pub reason: String,
    pub price: i64,
    pub currency: String,
    pub seller: String,
    pub product_name: Option<String>,
    pub product_url: Option<String>,
    pub category: RequestCategory,
    pub planned_date: Option<NaiveDate>,
    /// お出かけの帰る日 (日帰りなら None)
    pub end_date: Option<NaiveDate>,
    pub notes: Option<String>,
    /// 承認したらしてほしいこと (Markdown)。書かれていれば、済んでいないときに申請者が再オープンできる
    pub approval_tasks: Option<String>,
    /// 担当者 (マージされたあとに動く人)。None なら申請者が動く
    pub assignee_id: Option<Uuid>,
    pub status: RequestStatus,
    pub submitted_at: Option<DateTime<Utc>>,
    pub approved_at: Option<DateTime<Utc>>,
    pub merged_at: Option<DateTime<Utc>>,
    pub merged_by: Option<Uuid>,
    pub purchased_at: Option<DateTime<Utc>>,
    pub purchase_date: Option<NaiveDate>,
    pub actual_price: Option<i64>,
    pub order_number: Option<String>,
    pub final_product_url: Option<String>,
    pub closed_at: Option<DateTime<Utc>>,
    /// rejected / withdrawn
    pub close_reason: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl PurchaseRequest {
    /// マージされたあとに動く人 (担当者。いなければ申請者)
    pub fn actor_id(&self) -> Uuid {
        self.assignee_id.unwrap_or(self.requester_id)
    }
}

/// 一覧用。申請者名・Reviewer 名・コメント数を付ける。
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RequestListItem {
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub request: PurchaseRequest,
    pub requester_name: String,
    pub reviewer_names: Vec<String>,
    /// 担当者の名前 (いなければ None = 申請者が動く)
    pub assignee_name: Option<String>,
    pub comment_count: i64,
    /// いちばん新しいコメント (一覧の行の右に出す。本文は先頭 400 文字まで。なければ None)
    pub latest_comment: sqlx::types::Json<Option<ListComment>>,
    pub labels: sqlx::types::Json<Vec<Label>>,
    /// 分岐元 (見えないときは None)
    pub parent: sqlx::types::Json<Option<LinkedRequest>>,
    /// 分岐先 (作成順。一覧が重くならないよう LINKED_CHILDREN_LIMIT 件まで)
    pub children: sqlx::types::Json<Vec<LinkedRequest>>,
    /// 見える分岐先の数 (children より多ければ残りは詳細画面で見る)
    pub children_count: i64,
    /// 「AI からヒントをもらう」の案が残っているか (申請者本人の下書きだけ。README 8.9 節)
    pub has_proposal: bool,
    /// 次に動くのがログインユーザーか (requests::MY_TURN)
    pub my_turn: bool,
    /// ログインユーザーの立場: requester / reviewer / other
    pub viewer_role: String,
}

/// 一覧の行に出すコメント
#[derive(Debug, Serialize, Deserialize)]
pub struct ListComment {
    pub body: String,
    /// 書いた人 (退会していれば None)
    pub user_name: Option<String>,
}

/// 一覧で、行に紐づいた稟議 (分岐元・分岐先) として出す最小限の情報
#[derive(Debug, Serialize, Deserialize)]
pub struct LinkedRequest {
    pub id: Uuid,
    pub title: String,
    pub kind: RequestKind,
    pub type_id: Option<Uuid>,
    pub status: RequestStatus,
    pub requester_name: String,
    pub price: i64,
    pub actual_price: Option<i64>,
    pub currency: String,
}

/// 家族ごとのラベル (GitHub の Labels と同じく、稟議に複数付けられる)
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Label {
    pub id: Uuid,
    pub name: String,
    /// #rrggbb
    pub color: String,
    pub description: String,
}

#[derive(Debug, Deserialize)]
pub struct LabelInput {
    pub name: String,
    pub color: String,
    pub description: Option<String>,
}

/// 稟議の種類 (グループごと)。base の型で入力項目や完了の表現が決まる
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct RequestType {
    pub id: Uuid,
    pub name: String,
    pub icon: String,
    pub base: RequestKind,
    pub hidden: bool,
    /// この種類の稟議の数 (0 のときだけ削除できる)
    pub request_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct RequestTypeInput {
    pub name: String,
    pub icon: Option<String>,
    /// 作成時のみ使う (作ったあとは変えられない)
    pub base: Option<RequestKind>,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Deserialize)]
pub struct RequestTypeOrder {
    pub ids: Vec<Uuid>,
}

/// 稟議に付けるラベル (この集合に置き換える)
#[derive(Debug, Deserialize)]
pub struct RequestLabelsInput {
    pub label_ids: Vec<Uuid>,
}

/// リンク先ページのプレビュー
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct LinkPreview {
    pub id: Uuid,
    pub url: String,
    pub title: Option<String>,
    pub site_name: Option<String>,
    pub has_image: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Reviewer {
    pub id: Uuid,
    pub name: String,
    pub avatar_url: Option<String>,
    pub decision: ReviewerDecision,
    pub decided_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AlternativeProduct {
    pub id: Uuid,
    pub position: i32,
    pub name: String,
    pub price: Option<i64>,
    pub url: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Attachment {
    pub id: Uuid,
    pub request_id: Uuid,
    pub kind: AttachmentKind,
    pub file_name: String,
    pub content_type: String,
    pub byte_size: i64,
    #[serde(skip_serializing)]
    pub storage_key: String,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// Activity 欄。コメントと操作履歴を時系列に並べたもの。
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TimelineEntry {
    Comment {
        id: Uuid,
        user: Option<UserRef>,
        body: String,
        /// 書いた経路。AI アシスタント (MCP) から書いたものは "mcp"、画面からは null
        via: Option<String>,
        created_at: DateTime<Utc>,
    },
    Event {
        id: Uuid,
        user: Option<UserRef>,
        action: String,
        metadata: serde_json::Value,
        created_at: DateTime<Utc>,
    },
}

impl TimelineEntry {
    pub fn created_at(&self) -> DateTime<Utc> {
        match self {
            Self::Comment { created_at, .. } | Self::Event { created_at, .. } => *created_at,
        }
    }
}

/// 画面のボタン表示に使う、ログインユーザーが今できる操作
#[derive(Debug, Serialize, Default)]
pub struct Permissions {
    pub can_edit: bool,
    pub can_submit: bool,
    pub can_approve: bool,
    pub can_reject: bool,
    pub can_merge: bool,
    pub can_mark_purchased: bool,
    pub can_close: bool,
    pub can_delete: bool,
    pub can_comment: bool,
    pub can_upload_evidence: bool,
    pub can_upload_receipt: bool,
    pub can_reopen: bool,
    /// ラベルの付け外し (申請者とレビュアー)
    pub can_label: bool,
    /// 担当者の変更 (申請者・レビュアー・担当者。完了・クローズ以外)
    pub can_assign: bool,
    /// 「前回から引き継いで作成」(結果が出た稟議だけ。README 8.4 節)
    pub can_branch: bool,
}

/// 前回・次回 (分岐元・分岐先) の表示用
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct RequestRef {
    pub id: Uuid,
    pub title: String,
    pub kind: RequestKind,
    pub type_id: Option<Uuid>,
    pub status: RequestStatus,
    pub requester_name: String,
    pub price: i64,
    pub actual_price: Option<i64>,
    pub currency: String,
    pub created_at: DateTime<Utc>,
}

/// 保存してある「AI からヒントをもらう」の案
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AiProposal {
    pub id: Uuid,
    /// 案の中身 (handlers::polish::Polished の JSON)
    pub result: serde_json::Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct RequestDetail {
    pub request: PurchaseRequest,
    /// 前回 (分岐元)
    pub parent: Option<RequestRef>,
    /// 次回 (この稟議から引き継いで作った稟議)
    pub children: Vec<RequestRef>,
    pub family_name: String,
    pub requester: UserRef,
    /// 担当者 (None なら申請者が動く)
    pub assignee: Option<UserRef>,
    pub merged_by: Option<UserRef>,
    pub reviewers: Vec<Reviewer>,
    pub labels: Vec<Label>,
    pub alternatives: Vec<AlternativeProduct>,
    pub attachments: Vec<Attachment>,
    pub timeline: Vec<TimelineEntry>,
    pub permissions: Permissions,
    /// 商品URL・比較商品の URL などのプレビュー (取得できたものだけ)
    pub previews: Vec<LinkPreview>,
    /// 「AI からヒントをもらう」の残っている案 (申請者本人の下書きだけ。README 8.9 節)
    pub proposal: Option<AiProposal>,
    /// 申請者の家事の実績 (レビューの判断材料)
    pub requester_contributions: ContributionSummary,
    /// 次に動くのがログインユーザーか (requests::MY_TURN)
    pub my_turn: bool,
}

// ---------------------------------------------------------------------------
// 家事のコミット
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Chore {
    pub id: Uuid,
    pub name: String,
    pub icon: String,
    /// どこまでやったらコミットしてよいかなど、家事の内容の説明 (未入力は空文字)
    pub description: String,
    /// 所要時間 (分)
    pub duration_minutes: Option<i32>,
    /// 推奨頻度: frequency_period (day / week / month) あたり frequency_times 回。両方そろっているときだけ有効
    pub frequency_period: Option<String>,
    pub frequency_times: Option<i32>,
    pub position: i32,
    /// 非表示 (コミットできないが、過去の実績は残る)
    pub archived: bool,
}

/// 家事の見本画像 (きれいな状態 = 保つべき状態を示す写真)
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ChoreImage {
    pub id: Uuid,
    pub chore_id: Uuid,
    pub file_name: String,
    pub content_type: String,
    pub byte_size: i64,
    #[serde(skip_serializing)]
    pub storage_key: String,
    /// 画像ごとの説明 (どこを・どういう状態に保つか。未入力は空文字)
    pub caption: String,
    pub position: i32,
    pub created_at: DateTime<Utc>,
}

/// 家事の並び順。家族の家事 (非表示を含む) の ID を、表示したい順にすべて並べる
#[derive(Debug, Deserialize)]
pub struct ChoreOrder {
    pub ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct ChoreImageUpdate {
    pub caption: String,
}

/// 家事一覧の 1 行。ログインユーザーの実績付き。
#[derive(Debug, Serialize)]
pub struct ChoreStatus {
    #[serde(flatten)]
    pub chore: Chore,
    /// 見本画像 (並び順)
    pub images: Vec<ChoreImage>,
    pub committed_today: bool,
    /// この家事をコミットした日数
    pub days: i64,
    pub current_streak: i64,
    /// 推奨頻度の今の期間 (今日 / 今週 / 今月) にコミットした日数と、クリアに必要な日数。頻度が未設定なら今日の分 (0 か 1 / 1)
    pub period_done: i64,
    pub period_target: i64,
}

/// 取ったトロフィー (自動でプッシュした記録) の、種類 (scope) ごとの数
#[derive(Debug, Clone, Serialize)]
pub struct TrophyCount {
    pub scope: &'static str,
    pub icon: &'static str,
    pub label: &'static str,
    pub count: i64,
}

/// 種類 (scope) ごとのプッシュの状況 (ログインユーザー)
#[derive(Debug, Serialize)]
pub struct PushStatus {
    /// all = 今日すべて / day = 毎日の家事 / week = 週の家事 / month = 月の家事
    pub scope: &'static str,
    /// タブの名前 (すべて / 毎日 / 週 / 月)
    pub label: &'static str,
    /// 対象の期間 (今日 / 今週 / 今月)
    pub period: &'static str,
    pub period_start: NaiveDate,
    pub trophy_icon: &'static str,
    pub trophy_label: &'static str,
    /// 対象の家事の数と、そのうちクリアした数
    pub total: i64,
    pub done: i64,
    /// 今の期間はプッシュ済み (すべてクリアして、トロフィーを取った)
    pub pushed: bool,
}

/// 連続記録・累計日数で付くマーク
#[derive(Debug, Clone, Serialize)]
pub struct Badge {
    pub key: &'static str,
    pub icon: &'static str,
    pub label: &'static str,
}

/// 草グラフの 1 マス
#[derive(Debug, Clone, Serialize)]
pub struct ContributionDay {
    pub date: NaiveDate,
    pub count: i64,
    /// その日にプッシュした (どれかの種類のトロフィーを取った)
    pub pushed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChoreStat {
    pub chore_id: Uuid,
    pub name: String,
    pub icon: String,
    pub days: i64,
    pub current_streak: i64,
}

/// 1 人分の家事の実績
#[derive(Debug, Clone, Serialize)]
pub struct ContributionSummary {
    pub user_id: Uuid,
    pub today: NaiveDate,
    /// コミットした日数 (同じ日に複数の家事をしても 1 日)
    pub total_days: i64,
    pub total_commits: i64,
    /// 直近 30 日でコミットした日数
    pub last_30_days: i64,
    /// 今日 (まだなら昨日) まで続いている連続日数
    pub current_streak: i64,
    pub longest_streak: i64,
    pub committed_today: bool,
    /// 取ったトロフィーの数 (すべての種類の合計。過ぎた期間の分は消えない)
    pub trophies: i64,
    /// トロフィーの種類ごとの数 (すべて / 毎日 / 週 / 月 の順)
    pub trophy_counts: Vec<TrophyCount>,
    /// 今日「すべて」をプッシュした
    pub pushed_today: bool,
    pub badges: Vec<Badge>,
    /// 直近 12 週 (日曜始まり) の日別件数
    pub calendar: Vec<ContributionDay>,
    pub by_chore: Vec<ChoreStat>,
}

#[derive(Debug, Serialize)]
pub struct MemberContribution {
    pub user: UserRef,
    pub summary: ContributionSummary,
}

#[derive(Debug, Serialize)]
pub struct ChoresResp {
    pub today: NaiveDate,
    pub chores: Vec<ChoreStatus>,
    /// 種類ごとのプッシュの状況 (すべて / 毎日 / 週 / 月 の順)
    pub pushes: Vec<PushStatus>,
    /// ログインユーザーの実績
    pub me: ContributionSummary,
    pub members: Vec<MemberContribution>,
}

#[derive(Debug, Deserialize)]
pub struct ChoreInput {
    pub name: String,
    pub icon: Option<String>,
    pub description: Option<String>,
    pub duration_minutes: Option<i32>,
    pub frequency_period: Option<String>,
    pub frequency_times: Option<i32>,
    #[serde(default)]
    pub archived: bool,
}

// ---------------------------------------------------------------------------
// API I/O
// ---------------------------------------------------------------------------

/// 登録は「家族を新しく作る (family_name)」か「招待コードで参加 (invite_code)」のどちらか。
#[derive(Debug, Deserialize)]
pub struct RegisterReq {
    pub email: String,
    pub password: String,
    pub name: String,
    pub family_name: Option<String>,
    pub invite_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LoginReq {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
pub struct AuthResp {
    pub token: String,
    pub user: Member,
}

#[derive(Debug, Serialize)]
pub struct FamilyInfo {
    pub id: Uuid,
    pub name: String,
    pub currency: String,
    /// 管理者にだけ返す
    pub invite_code: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MeResp {
    #[serde(flatten)]
    pub member: Member,
    pub family: FamilyInfo,
    /// 初回オンボーディングを見終えたか
    pub onboarded: bool,
    /// 「SSO だけでログインする」
    pub sso_only: bool,
    /// このログインの方法 (`pwd` / `sso`)
    pub login_method: String,
}

#[derive(Debug, Deserialize)]
pub struct MeUpdate {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct FamilyUpdate {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct MemberUpdate {
    pub can_request: bool,
    pub can_review: bool,
    pub is_admin: bool,
}

#[derive(Debug, Deserialize)]
pub struct AlternativeInput {
    pub name: String,
    pub price: Option<i64>,
    pub url: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RequestInput {
    /// 種類。省略時は kind の型の最初の種類 (種類の機能より前のクライアント向け)
    #[serde(default)]
    pub type_id: Option<Uuid>,
    /// 型。type_id を指定したときは、その種類の型で上書きする
    #[serde(default)]
    pub kind: RequestKind,
    /// 前回 (分岐元)。作成でだけ使い、結果が出た稟議を指定する (README 8.4 節)。更新では無視する
    #[serde(default)]
    pub parent_id: Option<Uuid>,
    pub title: String,
    #[serde(default)]
    pub reason: String,
    pub price: i64,
    #[serde(default)]
    pub seller: String,
    pub product_name: Option<String>,
    pub product_url: Option<String>,
    /// 以前のカテゴリ。今はラベルで分類するので画面からは送らない (作成時は other、更新時は変えない)
    #[serde(default)]
    pub category: Option<RequestCategory>,
    pub planned_date: Option<NaiveDate>,
    pub end_date: Option<NaiveDate>,
    pub notes: Option<String>,
    /// 承認したらしてほしいこと (Markdown)
    #[serde(default)]
    pub approval_tasks: Option<String>,
    #[serde(default)]
    pub reviewer_ids: Vec<Uuid>,
    /// 担当者 (マージされたあとに動く人)。null なら申請者が動く。省略時は変えない (作成時は申請者)
    #[serde(default, deserialize_with = "present")]
    pub assignee_id: Option<Option<Uuid>>,
    /// 付けるラベル (この集合に置き換える)。省略時はラベルを変えない
    #[serde(default)]
    pub label_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    pub alternatives: Vec<AlternativeInput>,
    /// 保存する前に作った「AI からヒントをもらう」の案の ID。この下書きに結び付けて残す (本人の案だけ)
    #[serde(default)]
    pub proposal_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CommentInput {
    pub body: String,
}

/// 担当者の変更。null なら申請者が動く
#[derive(Debug, Deserialize)]
pub struct AssigneeInput {
    pub assignee_id: Option<Uuid>,
}

/// Approve / Request Changes / Reject / Close に添えるコメント
#[derive(Debug, Deserialize, Default)]
pub struct ActionInput {
    pub comment: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PurchaseInput {
    pub actual_price: i64,
    pub purchase_date: NaiveDate,
    pub order_number: Option<String>,
    pub final_product_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ListQuery {
    /// 段: all / waiting / to_review / mine / approved / purchased / closed (以前の my_turn / their_turn は番として読む)
    pub filter: Option<String>,
    /// 番: all / my_turn / their_turn (段と掛け合わせる)
    pub turn: Option<String>,
    /// 型で絞り込む (省略時はすべて)
    pub kind: Option<RequestKind>,
    /// 種類で絞り込む
    #[serde(rename = "type")]
    pub type_id: Option<Uuid>,
    /// ラベルで絞り込む
    pub label: Option<Uuid>,
}

/// 一覧のタブの件数。段のタブは選んでいる番を、番のタブは選んでいる段を反映する (どちらも種類・ラベルの絞り込みは反映する)
#[derive(Debug, Serialize)]
pub struct RequestCounts {
    pub status: StatusCounts,
    pub turn: TurnCounts,
}

/// 分岐のグラフ (GET /requests/graph) の 1 本の枝。稟議 1 件が 1 本で、グループの幹から出て、マージで幹に戻る
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct GraphBranch {
    pub id: Uuid,
    pub title: String,
    pub status: RequestStatus,
    /// 前回 (分岐元)。グラフに入っていれば、その枝が終わった点から枝分かれさせる
    pub parent_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub merged_at: Option<DateTime<Utc>>,
    pub purchased_at: Option<DateTime<Utc>>,
    pub closed_at: Option<DateTime<Utc>>,
}

/// 状態ごとの件数 (流れの図の箱に出す)。all は状態で絞り込まない件数
#[derive(Debug, Serialize)]
pub struct StatusCounts {
    pub all: i64,
    pub draft: i64,
    pub submitted: i64,
    pub approved: i64,
    pub merged: i64,
    pub purchased: i64,
    pub closed: i64,
}

/// 番ごとの件数。all は番で絞り込まない件数。mine は自分の申請、to_review は自分のレビュー待ち
#[derive(Debug, Serialize)]
pub struct TurnCounts {
    pub all: i64,
    pub my_turn: i64,
    pub their_turn: i64,
    pub mine: i64,
    pub to_review: i64,
}

/// ラベル別の支出。label が None なら「ラベルなし」
#[derive(Debug, Serialize)]
pub struct LabelTotal {
    pub label: Option<Label>,
    pub total: i64,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct Dashboard {
    pub currency: String,
    pub total_requests: i64,
    pub waiting_for_review: i64,
    pub waiting_for_my_review: i64,
    /// 次に動くのが自分の稟議 / 自分が当事者で、相手の対応を待っている稟議
    pub my_turn: i64,
    pub their_turn: i64,
    pub approved: i64,
    pub purchased: i64,
    /// 購入済み申請の実額合計
    pub total_spending: i64,
    /// ラベル別の支出 (複数のラベルが付いた稟議は、それぞれのラベルに数える)
    pub by_label: Vec<LabelTotal>,
}

// ---------------------------------------------------------------------------
// 通知
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct NotificationItem {
    pub id: Uuid,
    /// review_requested / revised / reopened / approved / rejected / merged / assigned / purchased /
    /// reply_requested / replied (以前の resubmitted / changes_requested も、記録としては残っている)
    pub kind: String,
    /// 画面に出す文面 (例: 「ママ が承認しました」)
    pub message: String,
    pub request_id: Uuid,
    pub request_title: String,
    pub actor_name: Option<String>,
    pub created_at: DateTime<Utc>,
    pub read_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct NotificationList {
    pub unread: i64,
    pub items: Vec<NotificationItem>,
}

/// ブラウザの PushSubscription.toJSON() の形
#[derive(Debug, Deserialize)]
pub struct PushSubscriptionInput {
    pub endpoint: String,
    pub keys: PushKeys,
}

#[derive(Debug, Deserialize)]
pub struct PushKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Deserialize)]
pub struct PushUnsubscribeInput {
    pub endpoint: String,
}
