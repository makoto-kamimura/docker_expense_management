import { dayKey, money } from './format';
import { KIND_TEXT, statusLabel, type RequestDetail } from './types';

/** 理由の先頭に入れる見出し。次に引き継ぐときは、この見出しから最初の空行までを外して作り直す */
export const CARRY_HEADING = '## 前回から引き継ぎ';
/** 引き継ぐ宿題の数の上限 (古いものから) */
const MAX_TASKS = 20;

const TASK = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;

/** Markdown のチェックリストの項目 (コードの中は除く) */
function tasksIn(md: string): { text: string; done: boolean }[] {
  let fenced = false;
  return md.split(/\r?\n/).flatMap((line) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = fenced ? null : line.match(TASK);
    return m ? [{ text: m[2], done: m[1] !== ' ' }] : [];
  });
}

/** 理由を、前に引き継いだ部分と、それ以外に分ける */
function splitCarried(reason: string): { carried: string; body: string } {
  const text = reason.replace(/\r\n?/g, '\n');
  if (!text.startsWith(CARRY_HEADING)) return { carried: '', body: text.trim() };
  const end = text.indexOf('\n\n');
  return end < 0 ? { carried: text, body: '' } : { carried: text.slice(0, end), body: text.slice(end).trim() };
}

/** 毎回使うチェックリストは、印を外して写す */
const uncheck = (md: string) => md.replace(/^(\s*[-*+]\s+)\[[xX]\](?=\s)/gm, '$1[ ]');

/** 前回から残っている宿題: 前に引き継いだ宿題とコメントの「- [ ] …」。あとのコメントに「- [x] …」とあれば済んだものとする */
export function openTasks(d: RequestDetail): string[] {
  const done = new Map<string, boolean>();
  const comments = d.timeline.flatMap((e) => (e.type === 'comment' ? [e.body] : []));
  for (const md of [splitCarried(d.request.reason).carried, ...comments]) {
    for (const t of tasksIn(md)) done.set(t.text, t.done);
  }
  return Array.from(done).flatMap(([text, ok]) => (ok ? [] : [text]));
}

/** タイトルに「第3回」「3回目」があれば、1 つ進める */
export const nextTitle = (title: string) =>
  title.replace(/第(\d+)回|(\d+)回目/, (_, a?: string, b?: string) => (a ? `第${Number(a) + 1}回` : `${Number(b) + 1}回目`));

/** 前回の結果と残った宿題 (理由の先頭に入れる。空行を挟まない) */
function carriedNote(d: RequestDetail): string {
  const r = d.request;
  const at = r.status === 'purchased' ? (r.purchase_date ?? r.purchased_at) : r.status === 'closed' ? r.closed_at : r.merged_at;
  const price = r.actual_price == null ? money(r.price, r.currency) : `${money(r.price, r.currency)} → 実際 ${money(r.actual_price, r.currency)}`;
  return [
    CARRY_HEADING,
    `- 前回: 「${r.title}」#${r.id.slice(0, 7)}（${statusLabel(r.status)}${at ? `・${dayKey(at)}` : ''}）`,
    `- 前回の${KIND_TEXT[r.kind].priceShort}: ${price}`,
    ...openTasks(d).slice(0, MAX_TASKS).map((t) => `- [ ] ${t}`),
  ].join('\n');
}

/**
 * 「前回から引き継いで作成」の初期値 (README 8.4 節)。前回の稟議の内容を写し、理由の先頭に前回の結果と残った宿題を入れる。
 * 日付・添付・コメント・記録は写さない。レビュアーと担当者は、今も選べるメンバーだけにする
 */
export function carryOver(d: RequestDetail, meId: string, members: { id: string; can_review: boolean }[]): RequestDetail {
  const r = d.request;
  const { body } = splitCarried(r.reason);
  const others = members.filter((m) => m.id !== meId);
  return {
    ...d,
    request: {
      ...r,
      id: '',
      parent_id: r.id,
      status: 'draft',
      title: nextTitle(r.title),
      reason: `${carriedNote(d)}\n\n${uncheck(body)}`.trimEnd(),
      notes: r.notes && uncheck(r.notes),
      approval_tasks: r.approval_tasks && uncheck(r.approval_tasks),
      planned_date: null,
      end_date: null,
      assignee_id: others.some((m) => m.id === r.assignee_id) ? r.assignee_id : null,
    },
    reviewers: d.reviewers.filter((x) => others.some((m) => m.id === x.id && m.can_review)),
    attachments: [],
    timeline: [],
    proposal: null,
  };
}
