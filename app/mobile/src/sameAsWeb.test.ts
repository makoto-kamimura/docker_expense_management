/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import webCarryOver from '../../web/src/lib/carry-over.ts?raw';
import webPrompt from '../../web/src/lib/claude-prompt.ts?raw';
import webFormat from '../../web/src/lib/format.ts?raw';
import webGraph from '../../web/src/lib/graph.ts?raw';
import webPaidUse from '../../web/src/lib/paid-use.ts?raw';
import carryOver from './carry-over.ts?raw';
import prompt from './claude-prompt.ts?raw';
import format from './format.ts?raw';
import graph from './graph.ts?raw';
import paidUse from './paid-use.ts?raw';

/** コメントと空白、モバイルだけで外に出している定数の export を除いた中身 */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/export const URL_RE/, 'const URL_RE').replace(/\s+/g, ' ').trim();

// 表示の規則は Web とモバイルに同じ内容で置く。片方だけ直したときに気づけるようにする。
// 計算そのもののテストは app/web/src/lib/ にある
describe('Web と同じ内容', () => {
  it('carry-over.ts', () => expect(code(carryOver)).toBe(code(webCarryOver)));
  it('claude-prompt.ts', () => expect(code(prompt)).toBe(code(webPrompt)));
  it('format.ts', () => expect(code(format)).toBe(code(webFormat)));
  it('graph.ts', () => expect(code(graph)).toBe(code(webGraph)));
  it('paid-use.ts', () => expect(code(paidUse)).toBe(code(webPaidUse)));
});
