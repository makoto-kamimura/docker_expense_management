import { describe, expect, it } from 'vitest';
import { quotaText } from './paid-use';

describe('quotaText', () => {
  it('残りの回数に、プランがあれば添える', () => {
    expect(quotaText({ limit: 10, remaining: 7, plan: 'free' })).toBe('今月あと 7 / 10 回（無料プラン）');
    expect(quotaText({ limit: 100, remaining: 1, plan: 'paid' })).toBe('今月あと 1 / 100 回（有料プラン）');
    expect(quotaText({ limit: 10, remaining: 3 })).toBe('今月あと 3 / 10 回');
  });

  it('使い切ったら、いつ戻るかを出す', () => {
    expect(quotaText({ limit: 10, remaining: 0 })).toBe('今月の 10 回を使い切りました。来月 1 日にまた使えます');
  });
});
