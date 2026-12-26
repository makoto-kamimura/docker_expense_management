import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWakeLock } from './use-wake-lock';

const locks: { release: ReturnType<typeof vi.fn> }[] = [];
const request = vi.fn(async () => {
  const lock = { release: vi.fn(async () => {}) };
  locks.push(lock);
  return lock;
});
let visibility: DocumentVisibilityState = 'visible';
const show = async (v: DocumentVisibilityState) => {
  visibility = v;
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
};
const render = async (active: boolean) => {
  const r = renderHook(({ on }) => useWakeLock(on), { initialProps: { on: active } });
  await act(async () => {});
  return r;
};

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
});
afterEach(() => {
  locks.length = 0;
  request.mockClear();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'wakeLock');
});

describe('useWakeLock', () => {
  it('録音中だけ頼み、終わったら外す', async () => {
    const { rerender } = await render(false);
    expect(request).not.toHaveBeenCalled();
    rerender({ on: true });
    await act(async () => {});
    expect(request).toHaveBeenCalledExactlyOnceWith('screen');
    rerender({ on: false });
    expect(locks[0].release).toHaveBeenCalledOnce();
  });

  it('画面を離れて戻ったら、頼み直す', async () => {
    await render(true);
    await show('hidden');
    expect(request).toHaveBeenCalledTimes(1);
    await show('visible');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('頼んでいる間に終わったら、すぐ外す', async () => {
    const { unmount } = renderHook(() => useWakeLock(true));
    unmount();
    await act(async () => {});
    expect(locks[0].release).toHaveBeenCalledOnce();
  });

  it('断られたとき・使えないブラウザでは false', async () => {
    request.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    expect((await render(true)).result.current).toBe(false);
    Reflect.deleteProperty(navigator, 'wakeLock');
    expect((await render(true)).result.current).toBe(false);
  });
});
