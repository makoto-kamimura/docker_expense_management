import type { RequestStatus } from './types';

// Web の lib/graph.ts と同じ (README 8.6 節)

/** 分岐のグラフ (GET /requests/graph) の 1 本の枝。稟議 1 件が 1 本 (README 8.6 節) */
export interface GraphBranch {
  id: string;
  title: string;
  status: RequestStatus;
  parent_id: string | null;
  created_at: string;
  merged_at: string | null;
  purchased_at: string | null;
  closed_at: string | null;
}

/** 枝の終わり方。open = まだ幹に戻っていない (進行中の分岐) */
export type BranchEnd = 'open' | 'merged' | 'done' | 'closed';

export interface LaidBranch {
  branch: GraphBranch;
  /** 枝の列 (0 は幹) */
  lane: number;
  /** 枝分かれした列 (幹か、前回の枝) */
  from: number;
  /** 前回から引き継いだ枝なら、前回が終わった行。枝はここから出る (null なら、作った行の少し下から) */
  baseRow: number | null;
  /** 枝分かれした行と、終わった行 (行 0 が「今」。下ほど古い)。進行中なら end は 0 */
  startRow: number;
  endRow: number;
  end: BranchEnd;
  /** 幹に戻った (マージした) か。見送りでも、マージのあとなら幹に戻っている */
  merged: boolean;
}

export type GraphRow = { kind: 'now' } | { kind: 'fork' | 'end'; branch: LaidBranch };

export interface GraphLayout {
  rows: GraphRow[];
  branches: LaidBranch[];
  /** 幹を含む列の数 */
  lanes: number;
  /** 進行中の分岐 (下書き・申請/確認・承認) の数 */
  open: number;
  /** 終わった枝 (マージ・完了・見送り) の数 */
  finished: number;
}

function endOf(b: GraphBranch): { end: BranchEnd; at: string | null; merged: boolean } {
  if (b.merged_at) {
    const end = b.status === 'purchased' ? 'done' : b.status === 'closed' ? 'closed' : 'merged';
    return { end, at: b.merged_at, merged: true };
  }
  if (b.status === 'closed') return { end: 'closed', at: b.closed_at ?? b.created_at, merged: false };
  if (b.status === 'purchased') return { end: 'done', at: b.purchased_at ?? b.created_at, merged: true };
  return { end: 'open', at: null, merged: false };
}

/**
 * Git のグラフのように、稟議を枝として並べる。行は出来事 (枝分かれ・終わり) ごとに 1 行で、新しいものが上。
 * 一番上の行は「今」で、進行中の枝はそこまで伸びる。枝の列は、重ならない一番左の列を使い回す。
 * 前回から引き継いだ稟議は、前回が終わった点 (マージなら幹、見送りならその枝の先) から枝を出し、前回とつなげて見せる。
 * 前回がグラフになければ幹から、作ったときに前回の枝がまだ伸びていればその枝から出す
 */
export function layoutGraph(items: GraphBranch[]): GraphLayout {
  const info = items.map((branch) => ({ branch, ...endOf(branch) }));
  type Ev = { t: number; kind: 'fork' | 'end'; i: number };
  const events: Ev[] = [];
  info.forEach((x, i) => {
    events.push({ t: Date.parse(x.branch.created_at), kind: 'fork', i });
    if (x.at) events.push({ t: Math.max(Date.parse(x.at), Date.parse(x.branch.created_at)), kind: 'end', i });
  });
  // 新しい順。同じ時刻なら、終わりを枝分かれより上に置く (枝の長さが 0 にならないように)
  events.sort((a, b) => b.t - a.t || (a.kind === b.kind ? 0 : a.kind === 'end' ? -1 : 1));
  const startRow = new Array<number>(info.length).fill(0);
  const endRow = new Array<number>(info.length).fill(0);
  events.forEach((e, k) => {
    if (e.kind === 'fork') startRow[e.i] = k + 1;
    else endRow[e.i] = k + 1;
  });

  // 古い枝から列を決める (前回は次回より古いので、先に列が決まる)。列ごとに、使っている行の範囲を持つ
  const order = info.map((_, i) => i).sort((a, b) => startRow[b] - startRow[a]);
  const used: [number, number][][] = [];
  const lane = new Array<number>(info.length).fill(0);
  const index = new Map(info.map((x, i) => [x.branch.id, i]));
  const laid: LaidBranch[] = new Array(info.length);
  for (const i of order) {
    const p = info[i].branch.parent_id ? index.get(info[i].branch.parent_id!) : undefined;
    // 前回が先に終わっていれば、終わった点から。まだ伸びていれば、その枝から
    const baseRow = p != null && endRow[p] > startRow[i] ? endRow[p] : null;
    const fromParent = p != null && startRow[p] > startRow[i] && (baseRow === null || !info[p].merged);
    const top = endRow[i];
    const bottom = baseRow === null ? startRow[i] : baseRow - 1;
    let l = 0;
    while (used[l]?.some(([t, b]) => !(b < top || t > bottom))) l += 1;
    (used[l] ??= []).push([top, bottom]);
    lane[i] = l + 1;
    laid[i] = {
      branch: info[i].branch,
      lane: lane[i],
      from: fromParent ? lane[p!] : 0,
      baseRow,
      startRow: startRow[i],
      endRow: endRow[i],
      end: info[i].end,
      merged: info[i].merged,
    };
  }
  const rows: GraphRow[] = [{ kind: 'now' }, ...events.map((e) => ({ kind: e.kind, branch: laid[e.i] }))];
  return {
    rows,
    branches: laid,
    lanes: 1 + used.length,
    open: laid.filter((b) => b.end === 'open').length,
    finished: laid.filter((b) => b.end !== 'open').length,
  };
}
