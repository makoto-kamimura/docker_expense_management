import { describe, expect, it } from 'vitest';
import {
  choreTimeTotal, choreTimeTotalLabel, currentPhase, describeEvent, durationLabel, flowSteps, fmtDay, formatChangeValue, frequencyLabel,
  money, periodProgressLabel, phaseOfStatus, splitTimeline, splitUrls, timeAgo,
} from './format';
import type { Chore, RequestDetail, RequestStatus, TimelineEntry } from './types';

const at = (iso: string) => Date.parse(iso);
const user = (id: string) => ({ id, name: id }) as RequestDetail['requester'];
const event = (action: string, metadata: Record<string, unknown> = {}) =>
  ({ type: 'event', id: action, user: user('花子'), action, metadata, created_at: '2026-12-25T00:00:00Z' }) as Extract<TimelineEntry, { type: 'event' }>;
const comment = (body: string): TimelineEntry => ({ type: 'comment', id: body, user: null, body, created_at: '2026-12-25T00:00:00Z' });
const detail = (status: RequestStatus, over: object = {}, assignee: string | null = null) =>
  ({
    request: { status, kind: 'purchase', merged_at: null, submitted_at: null, close_reason: null, ...over },
    requester: user('申請者'), assignee: assignee ? user(assignee) : null, reviewers: [],
  }) as unknown as RequestDetail;
const states = (d: RequestDetail) => flowSteps(d).map((s) => s.state);

describe('日時', () => {
  it('日付の区切りは、日本時間の日で決める', () => {
    const now = at('2026-12-25T01:00:00+09:00');
    expect(fmtDay('2026-12-25T00:10:00+09:00', now)).toBe('今日');
    expect(fmtDay('2026-12-24T23:50:00+09:00', now)).toBe('昨日');
    expect(fmtDay('2026-12-20T12:00:00+09:00', now)).toContain('12月20日');
    expect(fmtDay('2025-12-20T12:00:00+09:00', now)).toContain('2025年');
  });

  it('相対時刻は、いちばん大きい単位で出す', () => {
    const now = at('2026-12-25T00:00:00Z');
    expect(timeAgo('2026-12-24T23:59:30Z', now)).toBe('たった今');
    expect(timeAgo('2026-12-24T22:00:00Z', now)).toBe('2時間前');
    expect(timeAgo('2026-12-22T00:00:00Z', now)).toBe('3日前');
  });
});

describe('流れの 3 段', () => {
  it('状態ごとに、今いる段を決める', () => {
    expect(states(detail('draft'))).toEqual(['current', 'todo', 'todo']);
    expect(states(detail('submitted'))).toEqual(['done', 'current', 'todo']);
    expect(states(detail('merged'))).toEqual(['done', 'done', 'current']);
    expect(states(detail('purchased'))).toEqual(['done', 'done', 'done']);
  });

  it('見送りは、済んだ段の次で止まる', () => {
    expect(states(detail('closed'))).toEqual(['stopped', 'todo', 'todo']);
    expect(states(detail('closed', { submitted_at: 'x' }))).toEqual(['done', 'stopped', 'todo']);
    expect(states(detail('closed', { submitted_at: 'x', merged_at: 'x' }))).toEqual(['done', 'done', 'stopped']);
  });

  it('実行する人は、担当者。いなければ申請者', () => {
    expect(flowSteps(detail('merged'))[2].people[0].name).toBe('申請者');
    expect(flowSteps(detail('merged', {}, '太郎'))[2].people[0].name).toBe('太郎');
  });

  it('見送りの箱は、止まった段に対応する', () => {
    const closed = { status: 'closed', merged_at: null, submitted_at: 'x' } as const;
    expect(currentPhase(closed)).toBe('review');
    expect(phaseOfStatus('closed', closed)).toBe('review');
    expect(phaseOfStatus('closed', { ...closed, status: 'submitted' })).toBeNull();
    expect(phaseOfStatus('merged', closed)).toBe('act');
  });

  it('やり取りは、マージで実行の段に移り、再オープンで承認の段に戻る', () => {
    const t = splitTimeline([comment('a'), event('merged'), comment('b'), event('reopened'), comment('c')]);
    expect(t.review.map((e) => e.id)).toEqual(['a', 'merged', 'reopened', 'c']);
    expect(t.act.map((e) => e.id)).toEqual(['b']);
  });
});

describe('操作の文', () => {
  it('ラベル・担当者の変更を文にする', () => {
    expect(describeEvent(event('labeled', { added: ['家電'], removed: ['急ぎ'] }))).toBe('花子 がラベル「家電」を付け、「急ぎ」を外しました');
    expect(describeEvent(event('assigned', { assignee_name: null }))).toContain('担当者を外しました');
  });

  it('退会した人の操作も出す', () => {
    expect(describeEvent({ ...event('approved'), user: null })).toBe('退会したメンバー が承認しました');
  });

  it('変更の前後の値: 空・担当者なし・金額', () => {
    expect(formatChangeValue('notes', '')).toBe('(なし)');
    expect(formatChangeValue('assignee', null)).toBe('(申請者)');
    expect(formatChangeValue('price', 1200)).toBe(money(1200));
    expect(formatChangeValue('labels', ['a', 'b'])).toBe('a、b');
  });
});

describe('家事', () => {
  const chore = (minutes: number | null, period: Chore['frequency_period'] = null, times: number | null = null) =>
    ({ duration_minutes: minutes, frequency_period: period, frequency_times: times }) as Chore;

  it('時間と頻度の書き方', () => {
    expect(durationLabel(90)).toBe('1時間30分');
    expect(durationLabel(60)).toBe('1時間');
    expect(durationLabel(null)).toBeNull();
    expect(frequencyLabel(chore(1, 'day', 1))).toBe('毎日');
    expect(frequencyLabel(chore(1, 'week', 2))).toBe('週2回');
  });

  it('合計: 期間のタブでは回数も掛け、未設定の数を別に数える', () => {
    const list = [chore(30, 'week', 2), chore(15, 'week', 1), chore(null, 'week', 1)];
    expect(choreTimeTotal(list, 'week')).toEqual({ once: 45, perPeriod: 75, missing: 1 });
    expect(choreTimeTotal(list, 'all').perPeriod).toBeNull();
    expect(choreTimeTotalLabel(list, 'week')).toContain('1時間15分');
    expect(choreTimeTotalLabel([], 'all')).toBe('');
  });

  it('期間の進み具合は、目標の回数で止める', () => {
    expect(periodProgressLabel({ frequency_period: 'week', period_done: 3, period_target: 2 })).toBe('今週 2/2回 ✓');
    expect(periodProgressLabel({ frequency_period: 'day', period_done: 0, period_target: 1 })).toBeNull();
  });
});

describe('splitUrls', () => {
  const urls = (text: string) => splitUrls(text).filter((p) => p.url).map((p) => p.url);

  it('文末の句読点と、対応の取れない閉じかっこを URL に含めない', () => {
    expect(urls('これ https://example.com/a。')).toEqual(['https://example.com/a']);
    expect(urls('(https://example.com/a)')).toEqual(['https://example.com/a']);
    expect(urls('https://example.com/a_(b)')).toEqual(['https://example.com/a_(b)']);
  });

  it('つなげると、元の文に戻る。http 以外はリンクにしない', () => {
    const text = '前 https://a.example/x, 後ろ https://b.example';
    expect(splitUrls(text).map((p) => p.text).join('')).toBe(text);
    expect(urls('javascript:alert(1)')).toEqual([]);
  });
});
