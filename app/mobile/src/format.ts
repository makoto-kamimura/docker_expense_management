// Web (app/web/src/lib/format.ts) と同じ表示ロジック
import {
  CATEGORY_LABEL,
  KIND_LABEL,
  KIND_TEXT,
  FREQUENCY_PERIOD_LABEL,
  type Chore,
  type ChoreStatus,
  type FrequencyPeriod,
  type ContributionSummary,
  type RequestCategory,
  type RequestDetail,
  type RequestKind,
  type RequestStatus,
  type TimelineEntry,
  type UserRef,
  actorOf,
} from './types';

export function money(amount: number | null | undefined, currency = 'JPY'): string {
  if (amount == null) return '—';
  try {
    return new Intl.NumberFormat('ja-JP', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toLocaleString()} ${currency}`;
  }
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** 時刻だけ (例: 09:05)。やり取りの各行に出す (Web と同じ) */
export function fmtTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
}

/** 日本時間の日付のキー (同じ日のやり取りをまとめる) */
export function dayKey(iso: string): string {
  return new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

/** やり取りの日付の区切り (今日・昨日・12月20日(土)。今年でなければ年も) */
export function fmtDay(iso: string, now = Date.now()): string {
  const key = dayKey(iso);
  if (key === dayKey(new Date(now).toISOString())) return '今日';
  if (key === dayKey(new Date(now - 24 * 60 * 60 * 1000).toISOString())) return '昨日';
  const year = (t: string | number) => new Date(t).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric' });
  return new Date(iso).toLocaleDateString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    ...(year(iso) === year(now) ? {} : { year: 'numeric' }),
  });
}

/** 「3日前」のような相対時刻 */
export function timeAgo(iso: string, now = Date.now()): string {
  const sec = Math.round((now - new Date(iso).getTime()) / 1000);
  const units: [number, string][] = [
    [60 * 60 * 24 * 365, '年'],
    [60 * 60 * 24 * 30, 'か月'],
    [60 * 60 * 24, '日'],
    [60 * 60, '時間'],
    [60, '分'],
  ];
  for (const [size, unit] of units) {
    if (sec >= size) return `${Math.floor(sec / size)}${unit}前`;
  }
  return 'たった今';
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const isImage = (contentType: string) =>
  contentType.startsWith('image/') && !contentType.includes('svg') && !contentType.includes('hei');
export const isPdf = (contentType: string) => contentType === 'application/pdf';

const FIELD_LABEL: Record<string, string> = {
  title: 'タイトル',
  reason: '購入理由',
  price: '金額',
  seller: '購入先',
  product: '商品名',
  'product link': '商品URL',
  category: 'カテゴリ',
  labels: 'ラベル',
  'purchase date': '予定日',
  'end date': '帰る日',
  kind: '型',
  type: '種類',
  notes: 'メモ',
  'approval tasks': '承認したらしてほしいこと',
  reviewers: 'レビュアー',
  assignee: '担当者',
  alternatives: '比較商品',
};

/** Activity の操作を文章にする (README.md 第11章) */
export function describeEvent(e: Extract<TimelineEntry, { type: 'event' }>, kind: RequestKind = 'purchase'): string {
  const who = e.user?.name ?? '退会したメンバー';
  switch (e.action) {
    case 'created':
      return e.metadata.parent_title
        ? `${who} が「${e.metadata.parent_title}」から引き継いで作成しました`
        : `${who} がこの申請を作成しました`;
    case 'branched': return `${who} がこの稟議を引き継いで「${e.metadata.child_title ?? '新しい稟議'}」を作りました`;
    case 'submitted': return `${who} がレビューを依頼しました${choreNote(e.metadata)}`;
    // 次の 3 つは、再確認の依頼とレビュー中をなくす前の記録
    case 'resubmitted': return `${who} が内容を見直して再度レビューを依頼しました${choreNote(e.metadata)}`;
    case 'started_review': return `${who} がレビューを開始しました`;
    case 'changes_requested': return `${who} が再確認を依頼しました`;
    case 'approved': return `${who} が承認しました`;
    case 'rejected': return `${who} が却下しました`;
    case 'merged': return `${who} がマージしました`;
    case 'purchased': return `${who} が${KIND_TEXT[kind].doneEvent}`;
    case 'withdrawn': return `${who} が申請を取り下げました`;
    case 'reopened':
      return e.metadata.reason === 'approval_tasks_not_done'
        ? `${who} が、承認したらしてほしいことが済んでいないため再オープンしました`
        : `${who} が再オープンしました`;
    case 'updated': {
      const fields = ((e.metadata.fields as string[] | undefined) ?? []).map((f) => fieldLabel(f, kind));
      return `${who} が${fields.length ? `${fields.join('・')}を` : '内容を'}更新しました`;
    }
    case 'labeled': {
      const names = (key: string) => ((e.metadata[key] as string[] | undefined) ?? []).map((n) => `「${n}」`).join('');
      const added = names('added');
      const removed = names('removed');
      return `${who} がラベル${[added && `${added}を付け`, removed && `${removed}を外し`].filter(Boolean).join('、')}ました`;
    }
    case 'assigned':
      return e.metadata.assignee_name
        ? `${who} が ${e.metadata.assignee_name} を担当者にしました`
        : `${who} が担当者を外しました（申請者が動きます）`;
    case 'attachment_added': return `${who} が ${e.metadata.file_name ?? 'ファイル'} を添付しました`;
    case 'attachment_removed': return `${who} が ${e.metadata.file_name ?? 'ファイル'} を削除しました`;
    default: return `${who}: ${e.action}`;
  }
}

/** 3段の流れ (申請 → 承認 → 実行) の各段の状態。stopped は却下・取り下げで止まった段 */
export type FlowState = 'done' | 'current' | 'todo' | 'stopped';

/** 3段の流れの段。詳細画面では段を押して、申請の内容・承認までのやり取り・マージ後のやり取りを切り替える */
export type FlowPhase = 'request' | 'review' | 'act';

export const FLOW_PHASES: FlowPhase[] = ['request', 'review', 'act'];

export interface FlowStep {
  phase: FlowPhase;
  title: string;
  /** その段で動く人 */
  people: UserRef[];
  /** 今の段の様子 (例: レビュー中・マージ待ち・購入する) */
  note: string;
  state: FlowState;
}

/** 稟議の流れを「申請 → 承認 → 実行」の3段にする。誰が・どこまで進んだかを詳細画面の上に出す */
export function flowSteps(d: Pick<RequestDetail, 'request' | 'requester' | 'assignee' | 'reviewers'>): FlowStep[] {
  const r = d.request;
  const t = KIND_TEXT[r.kind];
  const states = ((): [FlowState, FlowState, FlowState] => {
    switch (r.status) {
      case 'draft': return ['current', 'todo', 'todo'];
      case 'submitted':
      case 'approved': return ['done', 'current', 'todo'];
      case 'merged': return ['done', 'done', 'current'];
      case 'purchased': return ['done', 'done', 'done'];
      // クローズ: 済んだ段の次で止まった (マージ後の取り下げなら実行で止まった)
      case 'closed':
        if (r.merged_at) return ['done', 'done', 'stopped'];
        return r.submitted_at ? ['done', 'stopped', 'todo'] : ['stopped', 'todo', 'todo'];
    }
  })();
  const requestNote: Partial<Record<typeof r.status, string>> = { draft: '下書き' };
  const approveNote: Partial<Record<typeof r.status, string>> = {
    submitted: '申請/確認',
    approved: '承認・マージ待ち',
  };
  return [
    { phase: 'request', title: '申請', people: [d.requester], note: requestNote[r.status] ?? '申請済み', state: states[0] },
    {
      phase: 'review',
      title: '承認',
      people: d.reviewers,
      note: states[1] === 'stopped'
        ? (r.close_reason === 'rejected' ? '却下' : '取り下げ')
        : approveNote[r.status] ?? (states[1] === 'done' ? 'マージ' : 'レビューとマージ'),
      state: states[1],
    },
    {
      phase: 'act',
      title: '実行',
      people: [actorOf(d)],
      note: states[2] === 'done' ? '完了' : states[2] === 'stopped' ? '取り下げ' : `${d.assignee ? '担当者が' : '申請者が'}${t.actVerb}`,
      state: states[2],
    },
  ];
}

/** 詳細画面を開いたときに出す段 (今の段か、止まった段)。完了は実行 */
export function currentPhase(r: Pick<RequestDetail['request'], 'status' | 'merged_at' | 'submitted_at'>): FlowPhase {
  switch (r.status) {
    case 'draft': return 'request';
    case 'submitted':
    case 'approved': return 'review';
    case 'merged':
    case 'purchased': return 'act';
    case 'closed': return r.merged_at ? 'act' : r.submitted_at ? 'review' : 'request';
  }
}

/** 流れの図の箱 (状態) と、詳細の段。詳細では箱を押すと、その状態が入る段のやり取りを出す */
export const PHASE_STATUSES: Record<FlowPhase, RequestStatus[]> = {
  request: ['draft'],
  review: ['submitted', 'approved'],
  act: ['merged', 'purchased'],
};

/** 状態が入る段。見送りは、その稟議が止まった段 (見送りでない稟議では null) */
export function phaseOfStatus(
  status: RequestStatus,
  r: Pick<RequestDetail['request'], 'status' | 'merged_at' | 'submitted_at'>,
): FlowPhase | null {
  if (status === 'closed') return r.status === 'closed' ? currentPhase(r) : null;
  return FLOW_PHASES.find((ph) => PHASE_STATUSES[ph].includes(status)) ?? null;
}

/**
 * タイムラインを、マージまで (承認) とマージのあと (実行) に分ける。
 * マージの操作は承認に入れ、その次から実行。再オープンでレビュー待ちに戻るので、再オープンの操作から承認に戻す
 * (同じ時刻なら操作がコメントより先に並ぶので、マージ・再オープンと一緒に書いたコメントは次の段に入る)。
 */
export function splitTimeline(entries: TimelineEntry[]): Record<'review' | 'act', TimelineEntry[]> {
  const out: Record<'review' | 'act', TimelineEntry[]> = { review: [], act: [] };
  let phase: 'review' | 'act' = 'review';
  for (const e of entries) {
    if (e.type === 'event' && e.action === 'reopened') phase = 'review';
    out[phase].push(e);
    if (e.type === 'event' && e.action === 'merged') phase = 'act';
  }
  return out;
}

/**
 * その段が始まっているか。承認は申請したら、実行はマージしたら始まる (流れの todo とは別。再確認の依頼中も承認は始まっている)。
 * 再オープンでマージの記録が消えても、マージ後のやり取りが残っていれば実行は始まっている扱いにする
 */
export function phaseStarted(
  r: Pick<RequestDetail['request'], 'submitted_at' | 'merged_at'>,
  phase: FlowPhase,
  timeline: Record<'review' | 'act', TimelineEntry[]>,
): boolean {
  if (phase === 'request') return true;
  if (phase === 'review') return r.submitted_at != null;
  return r.merged_at != null || timeline.act.length > 0;
}

export interface Checkpoint {
  ok: boolean;
  label: string;
}

/** レビュアーが確認すべき点を申請内容から洗い出す (Summary / 詳細で使用) */
export function checkpoints(d: RequestDetail): Checkpoint[] {
  const r = d.request;
  const evidence = d.attachments.filter((a) => a.kind === 'evidence');
  const t = KIND_TEXT[r.kind];
  const n = d.alternatives.length;
  return [
    r.reason.trim().length >= 20
      ? { ok: true, label: `${t.reason}が説明されています` }
      : { ok: false, label: `${t.reason}が短めです。理由を聞いてみましょう` },
    r.product_url
      ? { ok: true, label: `${t.productUrl}があります` }
      : { ok: false, label: `${t.productUrl}がありません` },
    n > 0
      ? { ok: true, label: `${n}件の${t.altName}と比べています` }
      : { ok: false, label: t.noAlternatives },
    evidence.length > 0
      ? { ok: true, label: `資料が${evidence.length}件添付されています` }
      : { ok: false, label: `資料 (${t.evidenceHint}) がありません` },
    choreCheckpoint(d.requester_contributions),
  ];
}

/** 家事の実績がこれ以上なら「最近コミットしている」とみなす */
export const CHORE_GOOD_DAYS_30 = 10;
export const CHORE_GOOD_STREAK = 3;

/** 申請者の家事の実績をレビューのチェックポイントにする */
function choreCheckpoint(c: ContributionSummary): Checkpoint {
  const detail = `直近30日で${c.last_30_days}日・連続${c.current_streak}日`;
  return c.last_30_days >= CHORE_GOOD_DAYS_30 || c.current_streak >= CHORE_GOOD_STREAK
    ? { ok: true, label: `申請者は最近家事をコミットしています (${detail})` }
    : { ok: false, label: `申請者の家事のコミットは少なめです (${detail})` };
}

/** 申請時点の家事の実績 (activities.metadata.chores) を添える */
function choreNote(metadata: Record<string, unknown>): string {
  const c = metadata.chores as { current_streak?: number; last_30_days?: number } | undefined;
  if (!c) return '';
  return ` (申請時の家事: 連続${c.current_streak ?? 0}日・直近30日で${c.last_30_days ?? 0}日)`;
}

/** 行く日〜帰る日を表示用にまとめる */
export function dateRange(from: string | null, to: string | null): string {
  if (!from) return '—';
  return to && to !== from ? `${from} 〜 ${to}` : from;
}

/** 変更履歴の 1 項目 (API の activities.metadata.changes) */
export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** 変更履歴の項目名 (種類に合わせる) */
export function fieldLabel(field: string, kind: RequestKind): string {
  const t = KIND_TEXT[kind];
  switch (field) {
    case 'seller': return t.seller;
    case 'product': return t.product;
    case 'product link': return t.productUrl;
    case 'purchase date': return t.date;
    case 'price': return t.priceShort;
    case 'reason': return t.reason;
    case 'alternatives': return t.alternatives;
    default: return FIELD_LABEL[field] ?? field;
  }
}

/** 変更前・変更後の値を表示用の文字列にする */
export function formatChangeValue(field: string, v: unknown, currency = 'JPY'): string {
  // 担当者なしは、申請者が動くということ
  if (field === 'assignee' && v == null) return '(申請者)';
  if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) return '(なし)';
  switch (field) {
    case 'price':
      return money(Number(v), currency);
    case 'kind':
      return KIND_LABEL[v as RequestKind] ?? String(v);
    case 'category':
      return CATEGORY_LABEL[v as RequestCategory] ?? String(v);
    case 'reviewers':
    case 'labels':
      return (v as string[]).join('、');
    case 'alternatives':
      return (v as { name: string; price: number | null }[])
        .map((a) => (a.price != null ? `${a.name} (${money(a.price, currency)})` : a.name))
        .join('、');
    default:
      return String(v);
  }
}

/** 家事の所要時間 (例: 20分 / 1時間30分) */
export function durationLabel(minutes: number | null): string | null {
  if (!minutes) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}時間${m ? `${m}分` : ''}` : `${m}分`;
}

/** 家事の推奨頻度 (例: 毎日 / 1日2回 / 週2回 / 月1回) */
export function frequencyLabel(c: Pick<Chore, 'frequency_period' | 'frequency_times'>): string | null {
  if (!c.frequency_period || !c.frequency_times) return null;
  if (c.frequency_period === 'day' && c.frequency_times === 1) return '毎日';
  return `${FREQUENCY_PERIOD_LABEL[c.frequency_period]}${c.frequency_times}回`;
}

/** 週 / 月の家事の、今の期間の進み具合 (例: 今週 1/2回)。毎日・頻度なしの家事は null */
export function periodProgressLabel(c: Pick<ChoreStatus, 'frequency_period' | 'period_done' | 'period_target'>): string | null {
  if (c.frequency_period !== 'week' && c.frequency_period !== 'month') return null;
  const done = Math.min(c.period_done, c.period_target);
  return `${c.frequency_period === 'week' ? '今週' : '今月'} ${done}/${c.period_target}回${done >= c.period_target ? ' ✓' : ''}`;
}

/** 所要時間と推奨頻度をまとめた 1 行 (どちらも未設定なら null) */
export function choreScheduleLabel(c: Chore): string | null {
  const d = durationLabel(c.duration_minutes);
  const f = frequencyLabel(c);
  if (!d && !f) return null;
  return [d && `⏱️ ${d}`, f && `🗓️ ${f}`].filter(Boolean).join(' · ');
}

/** 「今日の家事」を推奨頻度で切り替えるタブ。all 以外は頻度の期間 (毎日 / 週 / 月) が一致する家事だけ */
export type ChorePeriodTab = 'all' | FrequencyPeriod;
export const CHORE_PERIOD_TABS: { key: ChorePeriodTab; label: string }[] = [
  { key: 'all', label: 'すべて' },
  { key: 'day', label: '毎日' },
  { key: 'week', label: '週' },
  { key: 'month', label: '月' },
];

export function isChorePeriodTab(v: unknown): v is ChorePeriodTab {
  return CHORE_PERIOD_TABS.some((t) => t.key === v);
}

export function filterByPeriod<T extends Chore>(chores: T[], tab: ChorePeriodTab): T[] {
  return tab === 'all' ? chores : chores.filter((c) => c.frequency_period === tab);
}

/**
 * 表示している家事の所要時間の合計。
 * once = 1 回ずつやった場合の合計。perPeriod = 回数も掛けた、その期間 (1日 / 週 / 月) あたりの合計 (タブが all のときは null)。
 * missing = 所要時間が未設定で合計に入っていない家事の数。
 */
export function choreTimeTotal(chores: Chore[], tab: ChorePeriodTab): { once: number; perPeriod: number | null; missing: number } {
  const timed = chores.filter((c) => c.duration_minutes);
  return {
    once: timed.reduce((sum, c) => sum + (c.duration_minutes ?? 0), 0),
    perPeriod: tab === 'all' ? null : timed.reduce((sum, c) => sum + (c.duration_minutes ?? 0) * (c.frequency_times ?? 1), 0),
    missing: chores.length - timed.length,
  };
}

/** 例: 「合計 45分 · 週あたり 1時間30分 (所要時間が未設定の家事 1件は含まない)」 */
export function choreTimeTotalLabel(chores: Chore[], tab: ChorePeriodTab): string {
  if (chores.length === 0) return '';
  const t = choreTimeTotal(chores, tab);
  if (t.once === 0) return '所要時間はまだ設定されていません';
  const per = t.perPeriod != null && tab !== 'all' && t.perPeriod !== t.once
    ? ` · ${FREQUENCY_PERIOD_LABEL[tab]}あたり ${durationLabel(t.perPeriod)}`
    : '';
  const missing = t.missing ? ` (所要時間が未設定の${t.missing}件は含まない)` : '';
  return `合計 ⏱️ ${durationLabel(t.once)}${per}${missing}`;
}


// 空白・日本語の句読点やかっこ・全角の記号までを URL とする (「https://example.com。」の「。」を含めない。かなや漢字は含める)
export const URL_RE = /https?:\/\/[^\s<>"\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]+/g;

/** 文章を、ただの文字と URL に分ける (コメントの URL をリンクにするため) */
export function splitUrls(text: string): { text: string; url?: string }[] {
  const parts: { text: string; url?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0];
    // 文末の句読点と、対応の取れない閉じかっこは URL に含めない
    for (;;) {
      if (/[.,;:!?'"]$/.test(url)) url = url.slice(0, -1);
      else if (url.endsWith(')') && url.split('(').length < url.split(')').length) url = url.slice(0, -1);
      else break;
    }
    const start = m.index ?? 0;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ text: url, url });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
