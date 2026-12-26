/** 利用料がかかり、回数に上限がある機能 (AI からヒントをもらう・録音の文字起こし) に付ける印の言葉 (README 8.9 節) */
export const PAID_LABEL = '利用料・回数制限あり';
export const PAID_NOTE = '使うたびにサーバー側で AI の利用料がかかるため、回数に上限があります。うまくいった回だけ数えます';

/** 今月の残りの回数 (「今月あと 7 / 10 回（無料プラン）」)。プランのない機能では、プランを付けない */
export function quotaText(q: { limit: number; remaining: number; plan?: 'free' | 'paid' }): string {
  const plan = q.plan ? `（${q.plan === 'paid' ? '有料プラン' : '無料プラン'}）` : '';
  return q.remaining > 0 ? `今月あと ${q.remaining} / ${q.limit} 回${plan}` : `今月の ${q.limit} 回を使い切りました。来月 1 日にまた使えます${plan}`;
}
