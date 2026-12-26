import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map<string, string>(), replace: vi.fn() }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { hostUri: '192.0.2.10:8081' } } }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => h.store.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void h.store.set(k, v),
  deleteItemAsync: async (k: string) => void h.store.delete(k),
}));
vi.mock('react-native', () => ({ Linking: { openURL: vi.fn() } }));
vi.mock('expo-router', () => ({ router: { replace: h.replace } }));

const fetchMock = vi.fn<typeof fetch>();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.resetModules(); // 接続先は読み込んだときに決まる
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  h.store.clear();
  h.replace.mockReset();
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('接続先', () => {
  it('指定がなければ、開発用サーバーと同じホストの 8080 番', async () => {
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', '');
    expect((await import('./api')).apiBaseUrl()).toBe('http://192.0.2.10:8080');
  });

  it('環境変数を優先し、末尾の / を除く', async () => {
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'https://api.example.com/api/');
    expect((await import('./api')).apiBaseUrl()).toBe('https://api.example.com/api');
  });
});

describe('apiFetch', () => {
  it('保存したトークンを付ける', async () => {
    const { apiFetch, setToken } = await import('./api');
    await setToken('t1');
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    await expect(apiFetch('/me')).resolves.toEqual({ ok: true });
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer t1');
  });

  it('JSON には Content-Type を付け、録音 (FormData) には付けない', async () => {
    const { apiFetch, uploadRecording } = await import('./api');
    fetchMock.mockImplementation(async () => json(200));
    await apiFetch('/x', { method: 'POST', body: '{}' });
    await uploadRecording('r1', 12, new Blob(['a'], { type: 'audio/mp4' }));
    const [plain, voice] = fetchMock.mock.calls;
    expect(new Headers(plain[1]?.headers).get('Content-Type')).toBe('application/json');
    expect(String(voice[0])).toContain('/requests/r1/transcripts?seconds=12');
    expect(voice[1]?.body).toBeInstanceOf(FormData);
    // 付けると区切りの文字列 (boundary) が抜け、API が読めなくなる
    expect(new Headers(voice[1]?.headers).has('Content-Type')).toBe(false);
  });

  it('トークンが切れたら、消してログイン画面に戻す', async () => {
    const { apiFetch, getToken, setToken } = await import('./api');
    await setToken('old');
    fetchMock.mockResolvedValue(json(401));
    await expect(apiFetch('/me')).rejects.toThrow('セッションが切れました');
    await expect(getToken()).resolves.toBeNull();
    expect(h.replace).toHaveBeenCalledWith('/');
  });

  it('ログインの失敗 (401) では、画面を移さず理由を出す', async () => {
    const { apiFetch, setToken } = await import('./api');
    await setToken('t1');
    fetchMock.mockResolvedValue(json(401, { error: 'パスワードが違います' }));
    await expect(apiFetch('/auth/login', { method: 'POST', body: '{}' })).rejects.toThrow('パスワードが違います');
    expect(h.replace).not.toHaveBeenCalled();
  });
});
