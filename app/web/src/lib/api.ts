import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { PolishQuota, RequestDetail, Transcript, VoiceStatus } from './types';

const API_URL = process.env.API_URL ?? 'http://localhost:8080';

export function getApiBase(): string {
  return API_URL;
}

// Route Handler で未ログイン/トークン切れのときにログイン画面へ戻す。
// リバースプロキシ配下なので絶対 URL を組まず相対 Location で返す。
export function toLogin(): Response {
  return new Response(null, { status: 307, headers: { Location: '/login' } });
}

async function getToken(): Promise<string | undefined> {
  return (await cookies()).get('token')?.value;
}

type FetchOpts = RequestInit & { token?: string };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, opts: FetchOpts = {}): Promise<T> {
  const token = opts.token ?? (await getToken());
  const headers = new Headers(opts.headers ?? {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (opts.body && !headers.has('Content-Type') && !(opts.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${API_URL}${path}`, {
    ...opts,
    headers,
    cache: 'no-store',
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new ApiError(msg, res.status);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

/** 申請の詳細を取得する。他の家族の申請・他人の下書きは 404 ページにする。 */
export async function getRequestOr404(id: string): Promise<RequestDetail> {
  try {
    return await apiFetch<RequestDetail>(`/requests/${id}`);
  } catch (e) {
    if (e instanceof ApiError && [400, 403, 404].includes(e.status)) notFound();
    throw e;
  }
}

/**
 * 「AI からヒントをもらう」をこの人に出すなら、今月の回数を返す (README 8.9 節)。
 * 使えない人・API が古いなどで聞けないときは null (出さない)
 */
export async function polishQuota(): Promise<PolishQuota | null> {
  try {
    const s = await apiFetch<{ enabled: boolean; allowed: boolean; quota?: PolishQuota | null }>('/ai/polish');
    return s.enabled && s.allowed && s.quota ? s.quota : null;
  } catch {
    return null;
  }
}

/** 話し合いを録音できるか (README 12.1 節)。聞けないときは null (「録音」は押せない) */
export async function voiceStatus(): Promise<VoiceStatus | null> {
  try {
    return await apiFetch<VoiceStatus>('/ai/transcripts');
  } catch {
    return null;
  }
}

/** 自分の、まだコメントに残していない文字起こし */
export async function myTranscripts(requestId: string): Promise<Transcript[]> {
  try {
    return await apiFetch<Transcript[]>(`/requests/${encodeURIComponent(requestId)}/transcripts`);
  } catch {
    return [];
  }
}
