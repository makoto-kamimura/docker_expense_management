import { describe, expect, it } from 'vitest';
import { CARRY_HEADING, carryOver, nextTitle, openTasks } from './carry-over';
import type { PurchaseRequest, RequestDetail, TimelineEntry } from './types';

const comment = (body: string): TimelineEntry => ({ type: 'comment', id: body, user: null, body, created_at: '2026-09-20T00:00:00Z' });
const detail = (r: Partial<PurchaseRequest> = {}, over: Partial<RequestDetail> = {}) =>
  ({
    request: {
      id: 'abcdef12-0000', kind: 'activity', type_id: 't', parent_id: null, title: '第3回 家計の見直し', reason: '固定費を見直す',
      price: 10000, actual_price: 9800, currency: 'JPY', status: 'purchased', notes: null, approval_tasks: null, assignee_id: null,
      purchase_date: '2026-09-30', purchased_at: '2026-10-01T00:00:00Z', planned_date: '2026-09-30', end_date: null, ...r,
    },
    reviewers: [], attachments: [{ id: 'a' }], timeline: [], alternatives: [], labels: [], proposal: null,
    ...over,
  }) as unknown as RequestDetail;

const members = [{ id: 'me', can_review: true }, { id: 'mom', can_review: true }, { id: 'child', can_review: false }];

describe('carryOver', () => {
  it('内容を写し、理由の先頭に前回の結果と宿題を入れる。日付と資料は写さない', () => {
    const next = carryOver(detail({}, { timeline: [comment('- [ ] 保険の見積もり')] }), 'me', members);
    expect(next.request).toMatchObject({ id: '', status: 'draft', parent_id: 'abcdef12-0000', title: '第4回 家計の見直し', price: 10000, planned_date: null });
    expect(next.request.reason).toBe(
      [
        CARRY_HEADING,
        '- 前回: 「第3回 家計の見直し」#abcdef1（完了・2026/9/30）',
        '- 前回の費用: ￥10,000 → 実際 ￥9,800',
        '- [ ] 保険の見積もり',
        '',
        '固定費を見直す',
      ].join('\n'),
    );
    expect(next.attachments).toEqual([]);
  });

  it('続けて引き継いでも、前回の記録は積み重ならず、残った宿題だけを持ち越す', () => {
    const second = carryOver(detail({}, { timeline: [comment('- [ ] 保険の見積もり\n- [ ] 格安SIMを調べる')] }), 'me', members);
    const third = carryOver(detail({ reason: second.request.reason, title: second.request.title }, { timeline: [comment('- [x] 保険の見積もり')] }), 'me', members);
    expect(third.request.reason.split(CARRY_HEADING)).toHaveLength(2);
    expect(third.request.reason).toContain('- [ ] 格安SIMを調べる');
    expect(third.request.reason).not.toContain('保険の見積もり');
    expect(third.request.reason.endsWith('\n\n固定費を見直す')).toBe(true);
  });

  it('毎回使うチェックリストは、印を外して写す', () => {
    const next = carryOver(detail({ reason: '- [x] 通信費\n- [ ] 電気代', notes: '* [X] メモ' }), 'me', members);
    expect(next.request.reason).toContain('- [ ] 通信費\n- [ ] 電気代');
    expect(next.request.notes).toBe('* [ ] メモ');
  });

  it('レビュアーと担当者は、今も選べるメンバーだけにする (自分は除く)', () => {
    const reviewers = ['me', 'mom', 'child', '退会'].map((id) => ({ id })) as unknown as RequestDetail['reviewers'];
    const next = (assignee_id: string) => carryOver(detail({ assignee_id }, { reviewers }), 'me', members);
    expect(next('child').reviewers.map((x) => x.id)).toEqual(['mom']);
    expect(next('child').request.assignee_id).toBe('child');
    expect(next('me').request.assignee_id).toBeNull();
    expect(next('退会').request.assignee_id).toBeNull();
  });
});

it('openTasks は、コードの中のチェックリストを数えない', () => {
  expect(openTasks(detail({}, { timeline: [comment('```\n- [ ] 例\n```\n- [ ] 本物')] }))).toEqual(['本物']);
});

it('nextTitle は、回数があるときだけ進める', () => {
  expect(nextTitle('家計の見直し 9回目')).toBe('家計の見直し 10回目');
  expect(nextTitle('家計の見直し 2026年9月')).toBe('家計の見直し 2026年9月');
});
