export type RequestStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'merged'
  | 'purchased'
  | 'closed';

export type RequestCategory =
  | 'home' | 'electronics' | 'hobby' | 'travel' | 'education' | 'other' | 'leisure' | 'dining';
/** 稟議の型 (入力項目と完了の表現を決める): purchase = 欲しいもの型 / outing = 行きたいところ型 / activity = やりたいこと型。
 * 種類 (RequestType) はグループごとに作れ、どれかの型を土台にする */
export type RequestKind = 'purchase' | 'outing' | 'activity';
export const KINDS: RequestKind[] = ['purchase', 'outing', 'activity'];
export type ReviewerDecision = 'pending' | 'approved' | 'rejected';
export type AttachmentKind = 'evidence' | 'receipt';

export interface Member {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  can_request: boolean;
  can_review: boolean;
  is_admin: boolean;
}

export interface FamilyInfo {
  id: string;
  name: string;
  currency: string;
  /** 管理者のときだけ入る */
  invite_code: string | null;
}

/** GET /me */
export interface Me extends Member {
  family: FamilyInfo;
  onboarded: boolean;
}

export interface UserRef {
  id: string;
  name: string;
  avatar_url: string | null;
}

/** 稟議の種類 (GET /request-types)。グループごとに管理者が作る */
export interface RequestType {
  id: string;
  name: string;
  /** 以前のアイコン (絵文字)。画面では使わない */
  icon: string;
  base: RequestKind;
  hidden: boolean;
  /** この種類の稟議の数 (0 のときだけ削除できる) */
  request_count: number;
}

/** 種類を ID で引く。見つからなければ型の名前で代わりにする */
export function typeOf(types: RequestType[], id: string | null, kind: RequestKind): { name: string } {
  const t = types.find((x) => x.id === id);
  return { name: t ? t.name : KIND_LABEL[kind] };
}

export interface PurchaseRequest {
  id: string;
  requester_id: string;
  kind: RequestKind;
  /** 種類 (request_types)。kind はその種類の型 */
  type_id: string | null;
  /** 前回 (分岐元) の稟議 */
  parent_id: string | null;
  title: string;
  reason: string;
  price: number;
  currency: string;
  seller: string;
  product_name: string | null;
  product_url: string | null;
  category: RequestCategory;
  planned_date: string | null;
  /** お出かけの帰る日 */
  end_date: string | null;
  notes: string | null;
  /** 承認したらしてほしいこと (Markdown) */
  approval_tasks: string | null;
  /** 担当者 (マージされたあとに動く人)。null なら申請者が動く */
  assignee_id: string | null;
  status: RequestStatus;
  submitted_at: string | null;
  approved_at: string | null;
  merged_at: string | null;
  merged_by: string | null;
  purchased_at: string | null;
  purchase_date: string | null;
  actual_price: number | null;
  order_number: string | null;
  final_product_url: string | null;
  closed_at: string | null;
  close_reason: 'rejected' | 'withdrawn' | null;
  created_at: string;
  updated_at: string;
}

export interface RequestListItem extends PurchaseRequest {
  requester_name: string;
  reviewer_names: string[];
  /** 担当者の名前 (null なら申請者が動く) */
  assignee_name: string | null;
  comment_count: number;
  /** 「AI からヒントをもらう」の案が残っているか (自分の下書きだけ) */
  has_proposal: boolean;
  /** いちばん新しいコメント (本文は先頭 400 文字まで。なければ null) */
  latest_comment: { body: string; user_name: string | null } | null;
  labels: Label[];
  /** 分岐元 (見えないときは null) */
  parent: LinkedRequest | null;
  /** 分岐先 (作成順。最大20件) */
  children: LinkedRequest[];
  /** 見える分岐先の数 (children より多ければ残りは詳細画面で見る) */
  children_count: number;
  /** 次に動くのが自分か (ボールを持っているか) */
  my_turn: boolean;
  /** 自分の立場 */
  viewer_role: ViewerRole;
}

/** 一覧の行に紐づいた稟議 (分岐元・分岐先) */
export interface LinkedRequest {
  id: string;
  title: string;
  kind: RequestKind;
  type_id: string | null;
  status: RequestStatus;
  requester_name: string;
  price: number;
  actual_price: number | null;
  currency: string;
}

/** 家族ごとのラベル (GitHub の Labels と同じく、稟議に複数付けられる) */
export interface Label {
  id: string;
  name: string;
  /** #rrggbb */
  color: string;
  description: string;
}

/** リンク先ページのプレビュー (OGP / JSON-LD) */
export interface LinkPreview {
  id: string;
  url: string;
  title: string | null;
  site_name: string | null;
  has_image: boolean;
}

/** プレビュー画像の URL (Web は Cookie 認証付きのプロキシ経由) */
export const previewImagePath = (id: string) => `/link-previews/${id}/image`;

export interface Reviewer extends UserRef {
  decision: ReviewerDecision;
  decided_at: string | null;
}

export interface AlternativeProduct {
  id: string;
  position: number;
  name: string;
  price: number | null;
  url: string | null;
  notes: string | null;
}

export interface Attachment {
  id: string;
  request_id: string;
  kind: AttachmentKind;
  file_name: string;
  content_type: string;
  byte_size: number;
  uploaded_by: string | null;
  created_at: string;
}

export type TimelineEntry =
  /** via: 書いた経路。AI アシスタント (MCP) から書いたものは 'mcp'、録音の文字起こしは 'voice'、画面からは null */
  | { type: 'comment'; id: string; user: UserRef | null; body: string; via?: string | null; created_at: string }
  | {
      type: 'event';
      id: string;
      user: UserRef | null;
      action: string;
      metadata: Record<string, unknown>;
      created_at: string;
    };

export interface Permissions {
  can_edit: boolean;
  can_submit: boolean;
  can_approve: boolean;
  can_reject: boolean;
  can_merge: boolean;
  can_mark_purchased: boolean;
  can_close: boolean;
  can_delete: boolean;
  can_comment: boolean;
  can_upload_evidence: boolean;
  can_upload_receipt: boolean;
  can_reopen: boolean;
  /** ラベルの付け外し (申請者とレビュアー) */
  can_label: boolean;
  /** 担当者の変更 (申請者・レビュアー・担当者。完了・クローズ以外) */
  can_assign: boolean;
  /** 「前回から引き継いで作成」(結果が出た稟議だけ。README 8.4 節) */
  can_branch: boolean;
}

/** 前回・次回 (分岐元・分岐先) の稟議 */
export interface RequestRef {
  id: string;
  title: string;
  kind: RequestKind;
  type_id: string | null;
  status: RequestStatus;
  requester_name: string;
  price: number;
  actual_price: number | null;
  currency: string;
  created_at: string;
}

/** GET /requests/:id */
/** 保存してある「AI からヒントをもらう」の案 (README 8.9 節) */
export interface AiProposal {
  id: string;
  result: Polished;
  created_at: string;
}

export interface RequestDetail {
  /** 残っている AI の案 (自分の下書きだけ。レビューを依頼すると消える) */
  proposal: AiProposal | null;
  request: PurchaseRequest;
  /** 前回 (見えないときは null) */
  parent: RequestRef | null;
  /** 次回 (この稟議から引き継いで作った稟議) */
  children: RequestRef[];
  family_name: string;
  requester: UserRef;
  /** 担当者 (null なら申請者が動く) */
  assignee: UserRef | null;
  merged_by: UserRef | null;
  reviewers: Reviewer[];
  labels: Label[];
  alternatives: AlternativeProduct[];
  attachments: Attachment[];
  timeline: TimelineEntry[];
  permissions: Permissions;
  previews: LinkPreview[];
  /** 申請者の家事の実績 (レビューの判断材料) */
  requester_contributions: ContributionSummary;
  /** 次に動くのが自分か (ボールを持っているか) */
  my_turn: boolean;
}

export interface Dashboard {
  currency: string;
  total_requests: number;
  waiting_for_review: number;
  waiting_for_my_review: number;
  /** 次に動くのが自分の稟議 / 自分が当事者で、相手の対応を待っている稟議 */
  my_turn: number;
  their_turn: number;
  approved: number;
  purchased: number;
  total_spending: number;
  /** ラベル別の支出 (label が null なら「ラベルなし」。複数のラベルが付いた稟議は、それぞれに数える) */
  by_label: { label: Label | null; total: number; count: number }[];
}

// ---------------------------------------------------------------------------
// 表示ラベル (日本語)
// ---------------------------------------------------------------------------

/** 状態の表示名。起動時の「稟議の流れ」の図と同じ短い名前にそろえる */
export const STATUS_LABEL: Record<RequestStatus, string> = {
  draft: '下書き',
  submitted: '申請/確認',
  approved: '承認',
  merged: 'マージ',
  purchased: '完了',
  closed: '見送り',
};

/** 状態の説明 */
export const STATUS_HINT: Record<RequestStatus, string> = {
  draft: 'グループにはまだ見えていません',
  submitted: 'レビュアーが確認しています。直してほしいことはコメントで届きます',
  approved: 'マージすると稟議成立です',
  merged: '稟議が成立しました。あとは実行するだけです',
  purchased: '完了しました',
  closed: '却下または取り下げで見送りました',
};

/**
 * 状態の色とアイコンの組 (色は 灰 = 下書き / 緑 = 申請/確認 / 青 = 承認 / 紫 = マージ / 濃い紫 = 完了 / 赤 = 見送り)。
 * 1 つの状態に 1 つの色を当て、色だけで今どこにいるかがわかるようにする
 */
export type StatusGroup = 'draft' | 'open' | 'approved' | 'merged' | 'done' | 'closed';
export const STATUS_GROUP: Record<RequestStatus, StatusGroup> = {
  draft: 'draft',
  submitted: 'open',
  approved: 'approved',
  merged: 'merged',
  purchased: 'done',
  closed: 'closed',
};

export const CATEGORY_LABEL: Record<RequestCategory, string> = {
  home: '生活・日用品',
  electronics: '機器・ガジェット',
  hobby: '趣味・娯楽',
  travel: '旅行・移動',
  education: '学び・教育',
  other: 'その他',
  leisure: 'レジャー',
  dining: '飲食',
};

// カテゴリは廃止してラベルに移した。CATEGORY_LABEL は、以前の変更履歴 (カテゴリの変更) を表示するためだけに残している

/** 型の名前 (種類の設定で、どの型を土台にするかを選ぶときに使う) */
export const KIND_LABEL: Record<RequestKind, string> = {
  purchase: '買う型',
  outing: '行く型',
  activity: 'する型',
};

export interface KindText {
  what: string;
  titleExample: string;
  price: string;
  priceShort: string;
  seller: string;
  sellerExample: string;
  sellerRequired: boolean;
  product: string;
  productExample: string;
  productRequired: boolean;
  productUrl: string;
  section: string;
  sectionLink: string;
  date: string;
  hasEndDate: boolean;
  reason: string;
  reasonPlaceholder: string;
  reasonHint: string;
  alternatives: string;
  altName: string;
  altExample: string;
  noAlternatives: string;
  compare: string;
  eyebrow: string;
  thing: string;
  mergeSub: string;
  mergedSub: string;
  /** 3段の流れの「実行」で、実行する人がすること */
  actVerb: string;
  /** 「(実行する人) の○○を待っています」の○○ */
  waitingDone: string;
  done: string;
  doneSub: string;
  doneEvent: string;
  markDone: string;
  record: string;
  actualPrice: string;
  doneDate: string;
  orderNo: string;
  finalUrl: string;
  receipt: string;
  evidenceHint: string;
}

/**
 * 種類ごとの項目名。データの持ち方は共通で、
 * product_name = 商品名 / 行き先 / やること、seller = 購入先 / 予約先 / 申込先 として使う。
 */
export const KIND_TEXT: Record<RequestKind, KindText> = {
  purchase: {
    what: '買う',
    titleExample: '例: グループ旅行用の新しいカメラ',
    price: '金額',
    priceShort: '金額',
    seller: '購入先',
    sellerExample: '例: Amazon',
    sellerRequired: true,
    product: '商品名',
    productExample: '例: ソニー α6400',
    productRequired: false,
    productUrl: '商品URL',
    section: '商品',
    sectionLink: '商品ページを開く',
    date: '購入予定日',
    hasEndDate: false,
    reason: '購入理由',
    reasonPlaceholder: 'なぜ必要ですか？ 何に使いますか？\n今あるものでは何が足りませんか？',
    reasonHint: '「欲しい」だけでなく、なぜ必要か・何に使うか・今の物では何が足りないかを書くと、グループが判断しやすくなります。',
    alternatives: '比較した商品',
    altName: '商品名',
    altExample: '例: 商品A',
    noAlternatives: '他の商品とは比較していません',
    compare: '商品と比較',
    eyebrow: '「買う」の稟議',
    thing: 'この購入',
    mergeSub: '承認を確定して、購入を許可します。',
    mergedSub: '稟議が成立しました。買ったら「完了にする」で記録しましょう。',
    actVerb: '購入する',
    waitingDone: '購入',
    done: '買った',
    doneSub: '購入が完了しました。',
    doneEvent: '買ったことを記録しました',
    markDone: '完了にする',
    record: '購入情報',
    actualPrice: '購入金額',
    doneDate: '購入日',
    orderNo: '注文番号',
    finalUrl: '購入した商品のURL',
    receipt: 'レシート・領収書',
    evidenceHint: '見積書・レビュー・スクリーンショット',
  },
  outing: {
    what: '行く',
    titleExample: '例: 週末に水族館へ行きたい',
    price: '予算 (交通費・入場料など)',
    priceShort: '予算',
    seller: '予約先・手配',
    sellerExample: '例: 公式サイトで前売り券',
    sellerRequired: false,
    product: '行き先',
    productExample: '例: 海遊館',
    productRequired: true,
    productUrl: '行き先のURL',
    section: '行き先',
    sectionLink: '行き先のページを開く',
    date: '行く日',
    hasEndDate: true,
    reason: '行きたい理由',
    reasonPlaceholder: 'なぜ行きたいですか？ 誰と行きたいですか？\nグループにとってどんな良いことがありますか？',
    reasonHint: '行きたい理由や、誰と行くか・グループにとっての良いことを書くと、グループが判断しやすくなります。',
    alternatives: '他の候補',
    altName: '候補',
    altExample: '例: 動物園',
    noAlternatives: '他の候補とは比べていません',
    compare: '行き先と候補',
    eyebrow: '「行く」の稟議',
    thing: 'このお出かけ',
    mergeSub: '承認を確定して、お出かけを決定します。',
    mergedSub: '稟議が成立しました。行ったら「完了にする」で記録しましょう。',
    actVerb: '行く',
    waitingDone: '報告',
    done: '行った',
    doneSub: 'お出かけが完了しました。',
    doneEvent: '行ったことを記録しました',
    markDone: '完了にする',
    record: 'お出かけの記録',
    actualPrice: '実際にかかった費用',
    doneDate: '行った日',
    orderNo: '予約番号',
    finalUrl: '行った場所のURL',
    receipt: 'レシート・チケット',
    evidenceHint: 'パンフレット・スクリーンショットなど',
  },
  activity: {
    what: 'する',
    titleExample: '例: ピアノを習いたい',
    price: '費用の見込み',
    priceShort: '費用',
    seller: '申込先・場所',
    sellerExample: '例: 駅前の音楽教室',
    sellerRequired: false,
    product: 'やること',
    productExample: '例: 月4回のレッスン (体験から)',
    productRequired: false,
    productUrl: '参考URL',
    section: 'やること',
    sectionLink: '参考ページを開く',
    date: '始める日・やる日',
    hasEndDate: false,
    reason: 'やりたい理由',
    reasonPlaceholder: 'なぜやりたいですか？ 続けられそうですか？\nグループにとってどんな良いことがありますか？',
    reasonHint: 'やりたい理由や、続け方・グループにとっての良いことを書くと、グループが判断しやすくなります。',
    alternatives: '他の案',
    altName: '案',
    altExample: '例: オンラインレッスン',
    noAlternatives: '他の案とは比べていません',
    compare: '内容と他の案',
    eyebrow: '「する」の稟議',
    thing: 'この取り組み',
    mergeSub: '承認を確定して、やることを決定します。',
    mergedSub: '稟議が成立しました。したら「完了にする」で記録しましょう。',
    actVerb: 'やる',
    waitingDone: '報告',
    done: 'した',
    doneSub: '取り組みが完了しました。',
    doneEvent: 'したことを記録しました',
    markDone: '完了にする',
    record: 'したことの記録',
    actualPrice: '実際にかかった費用',
    doneDate: 'した日',
    orderNo: '申込番号',
    finalUrl: '参考URL',
    receipt: 'レシート・記録',
    evidenceHint: '案内・スクリーンショットなど',
  },
};

/** 種類を考慮した状態ラベル (お出かけの完了は「行ってきた」) */
/**
 * レビューを依頼する (申請する) ときに足りない項目の名前。API の申請時のチェックと同じ条件。
 * 空なら申請できる。ボタンを無効にせず、押したときにこれを伝える
 */
export function submitMissing(
  t: KindText,
  v: { reviewers: number; reason: string; seller: string; product: string },
): string[] {
  const missing: string[] = [];
  if (t.sellerRequired && !v.seller.trim()) missing.push(t.seller);
  if (t.productRequired && !v.product.trim()) missing.push(t.product);
  if (!v.reason.trim()) missing.push(t.reason);
  if (v.reviewers === 0) missing.push('レビュアー (1人以上)');
  return missing;
}

/** 見る人の立場 (申請者 / レビュアー / それ以外のメンバー) */
export type ViewerRole = 'requester' | 'reviewer' | 'other';

/** 状態の表示名。完了は種類 (買った・行ってきた・やった) によらず「完了」にそろえる */
export function statusLabel(status: RequestStatus): string {
  return STATUS_LABEL[status];
}

export function statusHint(status: RequestStatus): string {
  return STATUS_HINT[status];
}

/**
 * 今の状態から移る可能性のある状態 (だれが操作するかは問わない)。
 * 承認・マージの稟議は、「承認したらしてほしいこと」があれば、済んでいないときに申請/確認へ戻せる
 */
export function nextStatuses(status: RequestStatus, hasApprovalTasks: boolean): RequestStatus[] {
  switch (status) {
    case 'draft': return ['submitted'];
    case 'submitted': return ['approved', 'closed'];
    case 'approved': return hasApprovalTasks ? ['merged', 'closed', 'submitted'] : ['merged', 'closed'];
    case 'merged': return hasApprovalTasks ? ['purchased', 'closed', 'submitted'] : ['purchased', 'closed'];
    case 'purchased': return [];
    case 'closed': return ['submitted'];
  }
}

/** マージされたあとに動く人 (担当者。いなければ申請者) */
export function actorOf(d: Pick<RequestDetail, 'requester' | 'assignee'>): UserRef {
  return d.assignee ?? d.requester;
}

/** 詳細画面での自分の立場 */
export function viewerRole(d: Pick<RequestDetail, 'requester' | 'reviewers'>, meId: string): ViewerRole {
  if (d.requester.id === meId) return 'requester';
  return d.reviewers.some((x) => x.id === meId) ? 'reviewer' : 'other';
}

export const DECISION_LABEL: Record<ReviewerDecision, string> = {
  pending: '未レビュー',
  approved: '承認',
  rejected: '却下',
};

/**
 * 一覧の状態の絞り込み。流れの図の箱 (状態) ごとに 1 つで、図の箱を押して選ぶ
 */
export const STATUS_FILTERS = [
  { key: 'draft', label: '下書き' },
  { key: 'submitted', label: '申請/確認' },
  { key: 'approved', label: '承認' },
  { key: 'merged', label: 'マージ' },
  { key: 'purchased', label: '完了' },
  { key: 'closed', label: '見送り' },
] as const satisfies readonly { key: RequestStatus; label: string }[];
export type StatusFilterKey = (typeof STATUS_FILTERS)[number]['key'];
/**
 * 一覧の絞り込みの件数 (GET /requests/counts)。status は状態ごとの件数で、流れの図の箱に出す。
 * ラベルの絞り込みを反映する。status.all はすべての状態 (API は番ごとの件数 turn も返すが、画面では使わない)
 */
export interface RequestCounts {
  status: Record<StatusFilterKey | 'all', number>;
}

/**
 * 一覧の filter (状態) を読む。知らない値なら null (すべての状態)。
 * 古いリンク・通知のため、filter=waiting は申請/確認として読む
 */
export function parseStatusFilter(filter?: string): StatusFilterKey | null {
  const key = filter === 'waiting' ? 'submitted' : filter;
  return STATUS_FILTERS.find((f) => f.key === key)?.key ?? null;
}

// ---------------------------------------------------------------------------
// 家事のコミット
// ---------------------------------------------------------------------------

export interface Chore {
  id: string;
  name: string;
  icon: string;
  /** どこまでやったらコミットしてよいかなど、家事の内容の説明 (未入力は空文字) */
  description: string;
  /** 所要時間 (分) */
  duration_minutes: number | null;
  /** 推奨頻度: frequency_period あたり frequency_times 回 (未設定は両方 null) */
  frequency_period: FrequencyPeriod | null;
  frequency_times: number | null;
  position: number;
  /** 非表示 (コミットできないが、過去の実績は残る) */
  archived: boolean;
}

/** 家事一覧の 1 行。ログインユーザーの実績付き */
export type FrequencyPeriod = 'day' | 'week' | 'month';
export const FREQUENCY_PERIOD_LABEL: Record<FrequencyPeriod, string> = { day: '1日', week: '週', month: '月' };

/** 家事の見本画像 (きれいな状態 = 保つべき状態を示す写真) */
export interface ChoreImage {
  id: string;
  chore_id: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  /** 画像ごとの説明 (どこを・どういう状態に保つか。未入力は空文字) */
  caption: string;
  position: number;
  created_at: string;
}

export interface ChoreStatus extends Chore {
  committed_today: boolean;
  days: number;
  current_streak: number;
  /** 推奨頻度の今の期間 (今日 / 今週 / 今月) にコミットした日数と、クリアに必要な日数。頻度が未設定なら今日の分 */
  period_done: number;
  period_target: number;
  /** 見本画像 (並び順) */
  images: ChoreImage[];
}

/** プッシュ (トロフィー) の種類。all = 今日すべての家事、それ以外は推奨頻度の期間が同じ家事。すべてクリアすると自動でプッシュする */
export type PushScope = 'all' | FrequencyPeriod;

/** トロフィーの種類ごとの数 */
export interface TrophyCount {
  scope: PushScope;
  icon: string;
  label: string;
  count: number;
}

/** 種類ごとのプッシュの状況 (ログインユーザー) */
export interface PushStatus {
  scope: PushScope;
  /** タブの名前 (すべて / 毎日 / 週 / 月) */
  label: string;
  /** 対象の期間 (今日 / 今週 / 今月) */
  period: string;
  period_start: string;
  trophy_icon: string;
  trophy_label: string;
  /** 対象の家事の数と、そのうちクリアした数 */
  total: number;
  done: number;
  /** 今の期間はプッシュ済み (すべてクリアして、トロフィーを取った) */
  pushed: boolean;
}

export interface Badge {
  key: string;
  icon: string;
  label: string;
}

export interface ContributionDay {
  date: string;
  count: number;
  /** その日にプッシュした (どれかの種類のトロフィーを取った) */
  pushed: boolean;
}

export interface ChoreStat {
  chore_id: string;
  name: string;
  icon: string;
  days: number;
  current_streak: number;
}

/** 1 人分の家事の実績 */
export interface ContributionSummary {
  user_id: string;
  today: string;
  /** コミットした日数 (同じ日に複数の家事をしても 1 日) */
  total_days: number;
  total_commits: number;
  /** 直近 30 日でコミットした日数 */
  last_30_days: number;
  /** 今日 (まだなら昨日) まで続いている連続日数 */
  current_streak: number;
  longest_streak: number;
  committed_today: boolean;
  /** 取ったトロフィーの数 (すべての種類の合計。過ぎた期間の分は消えない) */
  trophies: number;
  /** トロフィーの種類ごとの数 (すべて / 毎日 / 週 / 月 の順) */
  trophy_counts: TrophyCount[];
  /** 今日「すべて」をプッシュした */
  pushed_today: boolean;
  badges: Badge[];
  /** 直近 12 週 (日曜始まり) の日別件数 */
  calendar: ContributionDay[];
  by_chore: ChoreStat[];
}

export interface ChoresResp {
  today: string;
  chores: ChoreStatus[];
  /** 種類ごとのプッシュの状況 (すべて / 毎日 / 週 / 月 の順) */
  pushes: PushStatus[];
  me: ContributionSummary;
  members: { user: UserRef; summary: ContributionSummary }[];
}

/** ラベルの色 (#rrggbb) の上で読みやすい文字色 (白か黒) */
export function labelTextColor(color: string): string {
  const n = parseInt(color.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  // 相対輝度 (sRGB の近似) が明るければ黒文字
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1f2328' : '#ffffff';
}

// ---------------------------------------------------------------------------
// 通知
// ---------------------------------------------------------------------------

export type NotificationKind =
  | 'review_requested'
  | 'revised'
  | 'reopened'
  /** 再確認の依頼をなくす前の通知 (一覧に残っているもの) */
  | 'resubmitted'
  | 'changes_requested'
  | 'approved'
  | 'rejected'
  | 'merged'
  | 'assigned'
  | 'purchased'
  | 'commented';

/** 自分宛ての通知 (GET /notifications) */
export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  /** 画面に出す文面 (例: 「ママ から確認の依頼があります」) */
  message: string;
  request_id: string;
  request_title: string;
  actor_name: string | null;
  created_at: string;
  read_at: string | null;
}

export interface NotificationList {
  unread: number;
  items: NotificationItem[];
}

/** 設定の「AI との連携」(GET /me/mcp。README 6.3 節) */
export type McpAccess = 'off' | 'read' | 'read_write';

export interface McpToken {
  id: string;
  name: string;
  permission: 'read' | 'read_write';
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  expired: boolean;
}

export interface McpSettings {
  enabled: boolean;
  demo: boolean;
  access: McpAccess;
  /** MCP クライアントに入れる URL */
  endpoint: string;
  server_name: string;
  /** 認証サーバー (SSO) のアカウントでも接続できる */
  oauth: boolean;
  sso_linked: boolean;
  tokens: McpToken[];
  max_tokens: number;
  recent_calls: { at: string; tool: string; title: string; ok: boolean; error_code: string | null }[];
}

/** 「AI からヒントをもらう」に渡す、入力中の稟議の内容 (README 8.9 節) */
export interface PolishInput {
  kind: RequestKind;
  type_name: string | null;
  title: string;
  reason: string;
  notes: string;
  approval_tasks: string;
  product_name: string | null;
  seller: string | null;
  price: number | null;
  product_url: string | null;
  planned_date: string | null;
  end_date: string | null;
  alternatives: { name: string; price: number | null; url: string | null; notes: string | null }[];
}

/** 「AI からヒントをもらう」の案。保存はせず、画面で見比べて採用した項目だけを入力欄に入れる */
/** 書き足すと良いことを出す欄。other はどの欄にも当てはまらないもの (入力画面の見出しに出す) */
export type PolishHintField =
  | 'title' | 'product_name' | 'seller' | 'price' | 'product_url' | 'planned_date'
  | 'reason' | 'alternatives' | 'approval_tasks' | 'notes' | 'other';

export interface PolishHint {
  field: PolishHintField;
  text: string;
}

export interface Polished {
  title: string;
  reason: string;
  notes: string;
  approval_tasks: string;
  /** 商品名などの欄 (入っていればそのまま、空なら調べて埋めたもの。わからなければ null) */
  product_name: string | null;
  seller: string | null;
  price: number | null;
  product_url: string | null;
  /** 書き足すと良いこと (レビュアーが聞きそうなのに書かれていないこと)。どの欄に足すかが付く */
  missing: PolishHint[];
  /** 比較の全体 (今の比較の空欄を埋め、Web で調べた候補を足したもの) */
  alternatives: { name: string; price: number | null; url: string | null; notes: string }[];
  /** 参考にした Web のページ */
  sources: { title: string; url: string }[];
  /** 何をどう変えたか */
  summary: string;
}

/** 「AI からヒントをもらう」の今月の回数 (README 8.9 節)。月の区切りは日本時間の 1 日 0 時 */
export interface PolishQuota {
  plan: 'free' | 'paid';
  limit: number;
  /** 実行中を含み、失敗した回を除く */
  used: number;
  remaining: number;
  resets_at: string;
}

/** 終わったジョブには、その時点の今月の回数 (quota) が付く */
export type PolishJob =
  | { status: 'running' }
  | { status: 'done'; result: Polished; quota?: PolishQuota }
  | { status: 'error'; error: string; quota?: PolishQuota };

/** 話し合いの録音と文字起こしを使えるか (README 12.1 節) */
export interface VoiceStatus {
  /** サーバーに OpenAI の API キーがある */
  enabled: boolean;
  allowed: boolean;
  quota: { limit: number; used: number; remaining: number; resets_at: string } | null;
  max_seconds: number;
}

/** コメントに残す前の文字起こし。録音した本人だけが読める */
export interface Transcript {
  id: string;
  status: 'running' | 'done' | 'failed';
  seconds: number;
  body: string | null;
  error: string | null;
  created_at: string;
}
