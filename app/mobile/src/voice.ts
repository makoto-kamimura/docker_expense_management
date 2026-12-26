import type { VoiceStatus } from './types';

/** コメントの長さの上限 (API と同じ) */
export const MAX_TEXT = 20_000;

export const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** 「録音」が押せない理由。押せるなら null (README 12.1 節)。voice は、聞けなかったときは null */
export function recordBlock(voice: VoiceStatus | null, isDraft: boolean, pending: boolean): string | null {
  if (!voice) return '録音を使えるか確かめられませんでした。開き直してください';
  if (!voice.enabled) return '使うには OpenAI の API キーの設定が必要です';
  if (!voice.allowed) return 'このアカウントでは使えません';
  if (isDraft) return '下書きでは使えません。レビューを依頼すると使えます';
  if (pending) return '前の録音を、文字にするか捨ててください';
  if (voice.quota && voice.quota.remaining <= 0) return `今月の回数（${voice.quota.limit}回）を使い切りました`;
  return null;
}
