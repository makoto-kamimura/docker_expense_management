import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/actions', () => ({}));
import SlideDeck from './slide-deck';

const open = vi.fn();
let full: Element | null = null;
const setFull = (el: Element | null) =>
  act(async () => {
    full = el;
    document.dispatchEvent(new Event('fullscreenchange'));
  });
const show = (present: boolean) =>
  render(
    <SlideDeck titles={['比較']} autoPresent={present} requestId="r1" isDraft={false} voice={null} transcripts={[]}>
      <a href="https://example.com/item" target="_blank" rel="noopener noreferrer">商品</a>
    </SlideDeck>,
  );
const presenting = () => screen.queryByRole('button', { name: '終了 (Esc)' }) != null;

beforeEach(() => {
  full = document.body;
  vi.stubGlobal('open', open);
  Object.defineProperty(document, 'fullscreenElement', { get: () => full, configurable: true });
  document.exitFullscreen = vi.fn(async () => {});
});
afterEach(() => {
  cleanup();
  open.mockReset();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fullscreenElement');
});

describe('投影中のリンク', () => {
  it('別ウィンドウで開き、全画面が外れても投影を続ける', async () => {
    show(true);
    // fireEvent は、既定の動き (新しいタブで開く) が止められると false を返す
    expect(fireEvent.click(screen.getByText('商品'))).toBe(false);
    expect(open).toHaveBeenCalledExactlyOnceWith('https://example.com/item', '_blank', expect.stringContaining('popup,noopener'));
    await setFull(null);
    expect(presenting()).toBe(true);
    expect(screen.getByRole('button', { name: '全画面に戻す' })).toBeTruthy();
    await setFull(document.body);
    expect(screen.queryByRole('button', { name: '全画面に戻す' })).toBeNull();
  });

  it('リンクを開いていないときに全画面を抜けたら、投影を終える', async () => {
    show(true);
    await setFull(null);
    expect(presenting()).toBe(false);
  });

  it('投影していないときは、いつもどおり新しいタブで開く', () => {
    show(false);
    screen.getByText('商品').addEventListener('click', (e) => e.preventDefault()); // jsdom は移動できない
    fireEvent.click(screen.getByText('商品'));
    expect(open).not.toHaveBeenCalled();
  });
});
