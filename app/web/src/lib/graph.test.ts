import { describe, expect, it } from 'vitest';
import { layoutGraph, type GraphBranch } from './graph';

const branch = (id: string, created: number, over: Partial<GraphBranch> = {}): GraphBranch => ({
  id, title: id, status: 'submitted', parent_id: null, merged_at: null, purchased_at: null, closed_at: null,
  created_at: new Date(created * 1000).toISOString(), ...over,
});
const time = (n: number) => new Date(n * 1000).toISOString();

describe('layoutGraph', () => {
  it('稟議がなければ、「今」の行と幹だけ', () => {
    expect(layoutGraph([])).toEqual({ rows: [{ kind: 'now' }], branches: [], lanes: 1, open: 0, finished: 0 });
  });

  it('新しい出来事を上に置き、進行中の枝は「今」まで伸ばす', () => {
    const g = layoutGraph([branch('a', 1), branch('b', 2, { status: 'merged', merged_at: time(3) })]);
    expect(g.rows.map((r) => (r.kind === 'now' ? 'now' : `${r.kind}:${r.branch.branch.id}`))).toEqual(['now', 'end:b', 'fork:b', 'fork:a']);
    expect(g.branches[0]).toMatchObject({ end: 'open', endRow: 0, startRow: 3 });
    expect(g).toMatchObject({ open: 1, finished: 1, lanes: 3 });
  });

  it('重ならない枝は、同じ列を使い回す', () => {
    const g = layoutGraph([
      branch('a', 1, { status: 'merged', merged_at: time(2) }),
      branch('b', 3, { status: 'merged', merged_at: time(4) }),
    ]);
    expect(g.branches.map((b) => b.lane)).toEqual([1, 1]);
    expect(g.lanes).toBe(2);
  });

  it('前回から引き継いだ枝は、前回が幹に戻った点から出す。同じ列を使えば輪がつながる', () => {
    const g = layoutGraph([
      branch('1回目', 1, { status: 'purchased', merged_at: time(2), purchased_at: time(3) }),
      branch('2回目', 9, { parent_id: '1回目' }),
    ]);
    const [first, second] = g.branches;
    expect(second).toMatchObject({ from: 0, baseRow: first.endRow, lane: first.lane });
    expect(first.baseRow).toBeNull();
  });

  it('引き継ぐまでの間に出た枝とは、列を分ける', () => {
    const g = layoutGraph([
      branch('1回目', 1, { status: 'merged', merged_at: time(2) }),
      branch('別', 3, { status: 'merged', merged_at: time(4) }),
      branch('2回目', 5, { parent_id: '1回目' }),
    ]);
    const lane = (id: string) => g.branches.find((b) => b.branch.id === id)!.lane;
    expect(lane('2回目')).not.toBe(lane('別'));
  });

  it('見送った前回からは、その枝の先から出す。前回がまだ伸びていればその枝から、グラフになければ幹から', () => {
    const g = layoutGraph([
      branch('済', 1, { status: 'closed', closed_at: time(2) }), branch('済の次', 3, { parent_id: '済' }),
      branch('親', 4), branch('子', 5, { parent_id: '親' }),
      branch('迷子', 6, { parent_id: 'ない' }),
    ]);
    const of = (id: string) => g.branches.find((b) => b.branch.id === id)!;
    expect(of('済の次')).toMatchObject({ from: of('済').lane, baseRow: of('済').endRow });
    expect(of('子')).toMatchObject({ from: of('親').lane, baseRow: null });
    expect(of('迷子')).toMatchObject({ from: 0, baseRow: null });
  });

  it('見送りでも、マージのあとなら幹に戻った印を付ける', () => {
    const g = layoutGraph([
      branch('a', 1, { status: 'closed', merged_at: time(2), closed_at: time(3) }),
      branch('b', 4, { status: 'closed', closed_at: time(5) }),
    ]);
    expect(g.branches.map((b) => [b.end, b.merged])).toEqual([['closed', true], ['closed', false]]);
  });
});
