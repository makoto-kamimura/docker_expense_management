import { describe, expect, it } from 'vitest';
import type { VoiceStatus } from './types';
import { mmss, recordBlock } from './voice';

const voice = (v: Partial<VoiceStatus> = {}): VoiceStatus => ({
  enabled: true,
  allowed: true,
  quota: { limit: 10, used: 3, remaining: 7, resets_at: '2027-01-01T00:00:00Z' },
  max_seconds: 2700,
  ...v,
});

describe('recordBlock', () => {
  it('条件がそろえば押せる', () => expect(recordBlock(voice(), false, false)).toBeNull());

  it('押せないときは理由を返す', () => {
    expect(recordBlock(null, false, false)).toContain('確かめられませんでした');
    expect(recordBlock(voice({ enabled: false }), false, false)).toContain('API キー');
    expect(recordBlock(voice({ allowed: false, quota: null }), false, false)).toContain('このアカウント');
    expect(recordBlock(voice(), true, false)).toContain('下書き');
    expect(recordBlock(voice(), false, true)).toContain('前の録音');
    expect(recordBlock(voice({ quota: { limit: 10, used: 10, remaining: 0, resets_at: '' } }), false, false)).toContain('10回');
  });
});

it('mmss は分をそのまま数える', () => {
  expect(mmss(5)).toBe('0:05');
  expect(mmss(2700)).toBe('45:00');
});
