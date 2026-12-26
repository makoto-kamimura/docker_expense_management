/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import form from '@/components/RequestForm.tsx?raw';
import { claudePrompt } from './claude-prompt';
import { KIND_TEXT, type RequestDetail, type RequestKind } from './types';

const detail = (kind: RequestKind) =>
  ({
    request: { kind, title: 'カメラ', price: 120000, currency: 'JPY', seller: '', product_name: null, product_url: null, planned_date: null, end_date: null, reason: '', notes: null, approval_tasks: null },
    alternatives: [],
    attachments: [],
  }) as unknown as RequestDetail;

/** text の中に、words がこの順で出てくる */
const inOrder = (text: string, words: string[]) => {
  const at = words.map((w) => text.indexOf(w));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
};

describe('claudePrompt', () => {
  it('回答の形と下書きを、入力画面の欄の順に並べる', () => {
    // 入力画面の並びを変えたら、ここと claude-prompt.ts も直す
    inOrder(form, ['id="title"', 'id="price"', 'id="seller"', 'id="product_name"', 'id="product_url"', 'id="planned_date"', 'name="reason"', '<h2>{t.alternatives}', 'name="approval_tasks"', 'name="notes"']);
    for (const kind of ['purchase', 'outing', 'activity'] as const) {
      const t = KIND_TEXT[kind];
      const [ask, draft] = claudePrompt(detail(kind), '買う').split('\n<draft>\n');
      const labels = ['タイトル', t.price, t.seller, t.product, t.productUrl, t.date, t.reason, t.alternatives, '承認したらしてほしいこと', 'メモ'];
      inOrder(ask, labels.map((l, i) => `   ${i + 1}. ${l}`));
      inOrder(draft, [...labels.slice(0, 6).map((l) => `- ${l}: `), ...labels.slice(6).map((l) => `\n## ${l}\n`)]);
    }
  });

  it('帰る日は、行く型だけで聞く', () => {
    expect(claudePrompt(detail('outing'), '行く')).toContain('帰る日');
    expect(claudePrompt(detail('purchase'), '買う')).not.toContain('帰る日');
  });
});
