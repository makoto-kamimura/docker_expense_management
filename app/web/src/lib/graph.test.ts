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

  it('分岐元がまだ伸びていれば、そこから枝分かれさせる。終わっていれば幹から', () => {
    const g = layoutGraph([
      branch('親', 1), branch('子', 2, { parent_id: '親' }),
      branch('済', 3, { status: 'closed', closed_at: time(4) }), branch('孫', 5, { parent_id: '済' }),
    ]);
    const of = (id: string) => g.branches.find((b) => b.branch.id === id)!;
    expect(of('子').from).toBe(of('親').lane);
    expect(of('孫').from).toBe(0);
  });

  it('見送りでも、マージのあとなら幹に戻った印を付ける', () => {
    const g = layoutGraph([
      branch('a', 1, { status: 'closed', merged_at: time(2), closed_at: time(3) }),
      branch('b', 4, { status: 'closed', closed_at: time(5) }),
    ]);
    expect(g.branches.map((b) => [b.end, b.merged])).toEqual([['closed', true], ['closed', false]]);
  });
});
