import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, getRequestOr404, polishQuota } from './api';

const h = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (h.token ? { value: h.token } : undefined) }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('404 のページ'); } }));

const fetchMock = vi.fn<typeof fetch>();
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const headersOf = (n: number) => new Headers(fetchMock.mock.calls[n][1]?.headers);

beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  h.token = undefined;
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe('apiFetch', () => {
  it('Cookie のトークンを付け、結果をためない', async () => {
    h.token = 't1';
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    await expect(apiFetch('/me')).resolves.toEqual({ ok: true });
    expect(headersOf(0).get('Authorization')).toBe('Bearer t1');
    expect(fetchMock.mock.calls[0][1]?.cache).toBe('no-store');
  });

  it('ファイルを送るときは、Content-Type を自分で付けない', async () => {
    fetchMock.mockImplementation(async () => json(200));
    await apiFetch('/x', { method: 'POST', body: '{}' });
    await apiFetch('/x', { method: 'POST', body: new FormData() });
    expect(headersOf(0).get('Content-Type')).toBe('application/json');
    expect(headersOf(1).get('Content-Type')).toBeNull();
  });

  it('エラーは、API の文と状態を持つ', async () => {
    fetchMock.mockResolvedValue(json(409, { error: 'すでに承認されています' }));
    await expect(apiFetch('/x')).rejects.toMatchObject({ message: 'すでに承認されています', status: 409 });
    fetchMock.mockResolvedValue(new Response('<html>', { status: 502, statusText: 'Bad Gateway' }));
    await expect(apiFetch('/x')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('getRequestOr404', () => {
  it('見られない稟議は 404 のページにする。サーバーのエラーはそのまま伝える', async () => {
    fetchMock.mockResolvedValueOnce(json(403));
    await expect(getRequestOr404('1')).rejects.toThrow('404 のページ');
    fetchMock.mockResolvedValueOnce(json(500));
    await expect(getRequestOr404('1')).rejects.toMatchObject({ status: 500 });
  });
});

describe('polishQuota', () => {
  it('使えない人・聞けないときは、出さない', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { enabled: true, allowed: false, quota: { used: 0, limit: 5 } }));
    await expect(polishQuota()).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(json(404));
    await expect(polishQuota()).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(json(200, { enabled: true, allowed: true, quota: { used: 0, limit: 5 } }));
    await expect(polishQuota()).resolves.toEqual({ used: 0, limit: 5 });
  });
});
