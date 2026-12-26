'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { ApiError, apiFetch, getApiBase, myTranscripts, voiceStatus } from './api';
import { COOKIE_NAME, COOKIE_OPTIONS } from './auth-cookie';
import type { Member, PolishInput, PolishJob, RequestDetail, Transcript, VoiceStatus } from './types';

type Result = { error?: string };

async function setTokenCookie(token: string) {
  (await cookies()).set(COOKIE_NAME, token, COOKIE_OPTIONS);
}

/** API 呼び出しを包み、失敗したらフォームに表示するエラーを返す */
async function attempt(fn: () => Promise<unknown>): Promise<Result> {
  try {
    await fn();
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function loginAction(formData: FormData): Promise<Result> {
  const email = String(formData.get('email') ?? '');
  const password = String(formData.get('password') ?? '');
  try {
    // API がログインの失敗を接続元ごとに数えられるよう、前段のプロキシが付けた接続元を渡す
    const ip = (await headers()).get('x-real-ip');
    const res = await fetch(`${getApiBase()}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(ip ? { 'X-Real-IP': ip } : {}) },
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
    });
    if (!res.ok) {
      if (res.status === 401) return { error: 'メールアドレスまたはパスワードが正しくありません' };
      const j = await res.json().catch(() => ({}));
      return { error: j.error ?? 'ログインできませんでした' };
    }
    const data = (await res.json()) as { token: string; user: Member };
    await setTokenCookie(data.token);
  } catch (e) {
    return { error: (e as Error).message };
  }
  redirect('/chores');
}

export async function registerAction(formData: FormData): Promise<Result> {
  const email = String(formData.get('email') ?? '');
  const password = String(formData.get('password') ?? '');
  const name = String(formData.get('name') ?? '');
  // 「家族を作る」なら family_name、「招待コードで参加」なら invite_code だけを送る
  const joining = formData.get('mode') === 'join';
  const family = joining
    ? { invite_code: String(formData.get('invite_code') ?? '') }
    : { family_name: String(formData.get('family_name') ?? '') };
  try {
    const res = await fetch(`${getApiBase()}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, name, ...family }),
      cache: 'no-store',
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      return { error: j.error ?? 'アカウントを作成できませんでした' };
    }
    const data = (await res.json()) as { token: string; user: Member };
    await setTokenCookie(data.token);
  } catch (e) {
    return { error: (e as Error).message };
  }
  redirect('/onboarding');
}

export async function logoutAction() {
  (await cookies()).delete(COOKIE_NAME);
  redirect('/login');
}

/** 「SSO だけでログインする」を切り替える。失敗したら設定画面に理由を出す */
export async function setSsoOnlyAction(formData: FormData) {
  const enabled = formData.get('enabled') === 'true';
  try {
    await apiFetch('/me/sso-only', { method: 'PUT', body: JSON.stringify({ enabled }) });
  } catch (e) {
    redirect(`/settings?sso_only_error=${encodeURIComponent((e as Error).message)}#sso`);
  }
  revalidatePath('/settings');
  redirect('/settings#sso');
}

/** SSO の連携を解除する (パスワードでのログインはそのまま使える。「SSO だけ」も外れる) */
export async function unlinkSsoAction() {
  await apiFetch('/me/identities/sso', { method: 'DELETE' });
  revalidatePath('/settings');
}

// ---------------------------------------------------------------------------
// AI との連携 (MCP。README 6.3 節)
// ---------------------------------------------------------------------------

/** AI からの利用 (off / read / read_write) を変える */
export async function setMcpAccessAction(access: string): Promise<Result> {
  const r = await attempt(() => apiFetch('/me/mcp-access', { method: 'PUT', body: JSON.stringify({ access }) }));
  revalidatePath('/settings');
  return r;
}

/** AI 連携トークンを作る。平文のトークンはこの戻り値で 1 回だけ返る */
export async function createMcpTokenAction(formData: FormData): Promise<Result & { token?: string }> {
  try {
    const created = await apiFetch<{ token: string }>('/me/mcp-tokens', {
      method: 'POST',
      body: JSON.stringify({
        name: String(formData.get('name') ?? ''),
        permission: String(formData.get('permission') ?? 'read'),
        expires_in_days: Number(formData.get('expires_in_days') ?? 90),
      }),
    });
    revalidatePath('/settings');
    return { token: created.token };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function revokeMcpTokenAction(id: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/me/mcp-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  revalidatePath('/settings');
  return r;
}

export async function completeOnboardingAction(next: string) {
  await apiFetch('/me/onboarded', { method: 'POST', body: '{}' });
  revalidatePath('/', 'layout');
  redirect(next);
}

// ---------------------------------------------------------------------------
// Purchase Request
// ---------------------------------------------------------------------------

// RequestForm の入力を API の RequestInput に変換する。
// 比較商品は動的に増減するのでクライアント側で JSON にまとめて alternatives_json で送っている。
function requestPayload(formData: FormData) {
  const text = (k: string) => String(formData.get(k) ?? '').trim();
  const opt = (k: string) => text(k) || null;
  let alternatives: unknown[] = [];
  try {
    alternatives = JSON.parse(String(formData.get('alternatives_json') ?? '[]'));
  } catch {
    alternatives = [];
  }
  return {
    type_id: opt('type_id'),
    kind: text('kind') || 'purchase',
    // 前回 (引き継いで作るとき)。更新では API が無視する
    parent_id: opt('parent_id'),
    title: text('title'),
    reason: text('reason'),
    price: Number(formData.get('price') ?? 0),
    seller: text('seller'),
    product_name: opt('product_name'),
    product_url: opt('product_url'),
    planned_date: opt('planned_date'),
    // 帰る日はお出かけのときだけ
    end_date: text('kind') === 'outing' ? opt('end_date') : null,
    notes: opt('notes'),
    approval_tasks: opt('approval_tasks'),
    reviewer_ids: formData.getAll('reviewer_ids').map(String),
    // 空欄 (null) は申請者が動く
    assignee_id: opt('assignee_id'),
    label_ids: formData.getAll('label_ids').map(String),
    alternatives,
    // 保存する前に作った AI の案を、この下書きに結び付けて残す
    proposal_id: opt('proposal_id'),
  };
}

/** 保存して ID を返す。添付とレビュー依頼は、このあと画面から続けて行う (RequestForm) */
export async function saveRequestAction(id: string | null, formData: FormData): Promise<Result & { id?: string }> {
  try {
    const saved = await apiFetch<RequestDetail>(id ? `/requests/${id}` : '/requests', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(requestPayload(formData)),
    });
    revalidatePath('/requests');
    revalidatePath(`/requests/${saved.request.id}`);
    return { id: saved.request.id };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function deleteRequestAction(id: string) {
  await apiFetch(`/requests/${id}`, { method: 'DELETE' });
  revalidatePath('/requests');
  redirect('/requests');
}

/** 詳細画面のボタン操作 (submit / approve / reject / merge / close / reopen) */
export async function requestActionAction(
  id: string,
  action: 'submit' | 'approve' | 'reject' | 'merge' | 'close' | 'reopen',
  comment?: string,
): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/requests/${id}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ comment: comment?.trim() || null }),
    }),
  );
  revalidatePath(`/requests/${id}`);
  revalidatePath('/requests');
  return r;
}

/** コメントする */
export async function commentAction(id: string, body: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/requests/${id}/comments`, { method: 'POST', body: JSON.stringify({ body }) }));
  revalidatePath(`/requests/${id}`);
  revalidatePath('/requests');
  return r;
}

/** 担当者 (マージされたあとに動く人) を変える。null なら申請者が動く */
export async function setAssigneeAction(id: string, assigneeId: string | null): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/requests/${id}/assignee`, { method: 'PUT', body: JSON.stringify({ assignee_id: assigneeId }) }),
  );
  revalidatePath(`/requests/${id}`);
  revalidatePath('/requests');
  return r;
}

export async function markPurchasedAction(id: string, formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/requests/${id}/purchase`, {
      method: 'POST',
      body: JSON.stringify({
        actual_price: Number(formData.get('actual_price') ?? 0),
        purchase_date: String(formData.get('purchase_date') ?? ''),
        order_number: String(formData.get('order_number') ?? '').trim() || null,
        final_product_url: String(formData.get('final_product_url') ?? '').trim() || null,
      }),
    }),
  );
  if (r.error) return r;
  revalidatePath('/requests');
  redirect(`/requests/${id}`);
}

export async function uploadAttachmentAction(
  id: string,
  kind: 'evidence' | 'receipt',
  formData: FormData,
): Promise<Result> {
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'ファイルを選択してください' };
  const body = new FormData();
  body.append('file', file, file.name);
  const r = await attempt(() => apiFetch(`/requests/${id}/attachments?kind=${kind}`, { method: 'POST', body }));
  revalidatePath(`/requests/${id}`);
  revalidatePath(`/requests/${id}/edit`);
  return r;
}

export async function deleteAttachmentAction(requestId: string, attachmentId: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/attachments/${attachmentId}`, { method: 'DELETE' }));
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/edit`);
  return r;
}

// ---------------------------------------------------------------------------
// Family Settings
// ---------------------------------------------------------------------------

/** 自分の表示名を変える (ヘッダーや稟議の名前も変わるので layout ごと再検証する) */
export async function updateMyNameAction(formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch('/me', {
      method: 'PUT',
      body: JSON.stringify({ name: String(formData.get('name') ?? '') }),
    }),
  );
  revalidatePath('/', 'layout');
  return r;
}

export async function updateFamilyNameAction(formData: FormData) {
  await apiFetch('/family', {
    method: 'PUT',
    body: JSON.stringify({ name: String(formData.get('name') ?? '') }),
  });
  revalidatePath('/', 'layout');
}

export async function regenerateInviteCodeAction() {
  await apiFetch('/family/invite-code', { method: 'POST', body: '{}' });
  revalidatePath('/settings');
}

export async function updateMemberAction(userId: string, formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/family/members/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({
        can_request: formData.get('can_request') === 'on',
        can_review: formData.get('can_review') === 'on',
        is_admin: formData.get('is_admin') === 'on',
      }),
    }),
  );
  revalidatePath('/settings');
  return r;
}

// ---------------------------------------------------------------------------
// Chores (家事のコミット)
// ---------------------------------------------------------------------------

/** 今日の分をコミットする / 取り消す。クリアするとトロフィーを自動で取り、取り消してクリアでなくなると戻る */
export async function toggleChoreCommitAction(choreId: string, commit: boolean): Promise<Result> {
  const r = await attempt(() => apiFetch(`/chores/${choreId}/commit`, { method: commit ? 'POST' : 'DELETE' }));
  revalidatePath('/chores', 'layout');
  revalidatePath('/dashboard');
  return r;
}

export async function createChoreAction(formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch('/chores', {
      method: 'POST',
      body: JSON.stringify({
        name: String(formData.get('name') ?? ''),
        icon: String(formData.get('icon') ?? '').trim() || null,
        description: String(formData.get('description') ?? '').trim(),
        ...choreSchedule(formData),
      }),
    }),
  );
  revalidatePath('/settings');
  revalidatePath('/chores', 'layout');
  return r;
}

/** 所要時間・推奨頻度の入力 (空欄は未設定 = null) */
function choreSchedule(formData: FormData) {
  const num = (k: string) => {
    const v = String(formData.get(k) ?? '').trim();
    return v ? Number(v) : null;
  };
  return {
    duration_minutes: num('duration_minutes'),
    frequency_period: String(formData.get('frequency_period') ?? '') || null,
    frequency_times: num('frequency_times'),
  };
}

export async function updateChoreAction(
  choreId: string,
  input: {
    name: string;
    icon: string;
    description: string;
    archived: boolean;
    duration_minutes: number | null;
    frequency_period: string | null;
    frequency_times: number | null;
  },
): Promise<Result> {
  const r = await attempt(() => apiFetch(`/chores/${choreId}`, { method: 'PUT', body: JSON.stringify(input) }));
  revalidatePath('/settings');
  revalidatePath('/chores', 'layout');
  return r;
}

/** 家事の並び順を変える。家族の家事 (非表示を含む) の ID を表示したい順にすべて渡す */
export async function reorderChoresAction(ids: string[]): Promise<Result> {
  const r = await attempt(() => apiFetch('/chores/order', { method: 'PUT', body: JSON.stringify({ ids }) }));
  revalidatePath('/settings');
  revalidatePath('/chores', 'layout');
  revalidatePath('/dashboard');
  return r;
}

/** 家事の見本画像 (きれいな状態) を追加する。file と caption を multipart で送る */
export async function uploadChoreImageAction(choreId: string, formData: FormData): Promise<Result> {
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: '画像を選択してください' };
  const body = new FormData();
  body.append('file', file, file.name);
  body.append('caption', String(formData.get('caption') ?? ''));
  const r = await attempt(() => apiFetch(`/chores/${choreId}/images`, { method: 'POST', body }));
  revalidatePath('/chores', 'layout');
  revalidatePath('/settings');
  return r;
}

export async function updateChoreImageAction(imageId: string, caption: string): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/chore-images/${imageId}`, { method: 'PUT', body: JSON.stringify({ caption }) }),
  );
  revalidatePath('/chores', 'layout');
  return r;
}

export async function deleteChoreImageAction(imageId: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/chore-images/${imageId}`, { method: 'DELETE' }));
  revalidatePath('/chores', 'layout');
  revalidatePath('/settings');
  return r;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** 稟議のラベルを、渡した ID の集合に置き換える */
export async function setRequestLabelsAction(requestId: string, labelIds: string[]): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/requests/${requestId}/labels`, { method: 'PUT', body: JSON.stringify({ label_ids: labelIds }) }),
  );
  revalidatePath(`/requests/${requestId}`);
  revalidatePath('/requests');
  return r;
}

export async function createLabelAction(formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch('/labels', {
      method: 'POST',
      body: JSON.stringify({
        name: String(formData.get('name') ?? ''),
        color: String(formData.get('color') ?? ''),
        description: String(formData.get('description') ?? '').trim(),
      }),
    }),
  );
  revalidatePath('/settings');
  return r;
}

export async function updateLabelAction(
  labelId: string,
  input: { name: string; color: string; description: string },
): Promise<Result> {
  const r = await attempt(() => apiFetch(`/labels/${labelId}`, { method: 'PUT', body: JSON.stringify(input) }));
  revalidatePath('/', 'layout');
  return r;
}

export async function deleteLabelAction(labelId: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/labels/${labelId}`, { method: 'DELETE' }));
  revalidatePath('/', 'layout');
  return r;
}

// ---------------------------------------------------------------------------
// 稟議の種類 (管理者)
// ---------------------------------------------------------------------------

export async function createRequestTypeAction(formData: FormData): Promise<Result> {
  const r = await attempt(() =>
    apiFetch('/request-types', {
      method: 'POST',
      body: JSON.stringify({
        name: String(formData.get('name') ?? ''),
        base: String(formData.get('base') ?? ''),
      }),
    }),
  );
  revalidatePath('/', 'layout');
  return r;
}

export async function updateRequestTypeAction(
  typeId: string,
  input: { name: string; hidden: boolean },
): Promise<Result> {
  const r = await attempt(() => apiFetch(`/request-types/${typeId}`, { method: 'PUT', body: JSON.stringify(input) }));
  revalidatePath('/', 'layout');
  return r;
}

export async function reorderRequestTypesAction(ids: string[]): Promise<Result> {
  const r = await attempt(() => apiFetch('/request-types/order', { method: 'PUT', body: JSON.stringify({ ids }) }));
  revalidatePath('/', 'layout');
  return r;
}

export async function deleteRequestTypeAction(typeId: string): Promise<Result> {
  const r = await attempt(() => apiFetch(`/request-types/${typeId}`, { method: 'DELETE' }));
  revalidatePath('/', 'layout');
  return r;
}

// ---------------------------------------------------------------------------
// 通知
// ---------------------------------------------------------------------------

export async function markAllNotificationsReadAction() {
  await apiFetch('/notifications/read-all', { method: 'POST' });
  revalidatePath('/notifications');
}

/** ブラウザの PushSubscription.toJSON() を API に登録する */
export async function savePushSubscriptionAction(sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<Result> {
  return attempt(() => apiFetch('/push/subscriptions', { method: 'POST', body: JSON.stringify(sub) }));
}

export async function deletePushSubscriptionAction(endpoint: string): Promise<Result> {
  return attempt(() => apiFetch('/push/subscriptions', { method: 'DELETE', body: JSON.stringify({ endpoint }) }));
}

// ---------------------------------------------------------------------------
// 「AI からヒントをもらう」(README 8.9 節)。案は保存しない
// ---------------------------------------------------------------------------

/** 整える処理を始める。Web で調べると時間がかかるので、ジョブの ID を返して結果は getPolishAction で取りに行く */
export async function startPolishAction(input: PolishInput, requestId: string | null): Promise<Result & { jobId?: string }> {
  try {
    const r = await apiFetch<{ job_id: string }>('/ai/polish', {
      method: 'POST',
      body: JSON.stringify({ ...input, request_id: requestId }),
    });
    return { jobId: r.job_id };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function getPolishAction(jobId: string): Promise<PolishJob> {
  try {
    return await apiFetch<PolishJob>(`/ai/polish/${encodeURIComponent(jobId)}`);
  } catch (e) {
    return { status: 'error', error: (e as Error).message };
  }
}

// ---------------------------------------------------------------------------
// 話し合いの録音の文字起こし (README 12.1 節)
// ---------------------------------------------------------------------------

/** 録音を送って文字起こしを始める。結果は transcriptsAction で取りに行く */
export async function transcribeAction(
  requestId: string,
  seconds: number,
  formData: FormData,
): Promise<Result & { items: Transcript[] | null }> {
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: '録音がありません', items: null };
  const body = new FormData();
  body.append('file', file, file.name);
  try {
    await apiFetch(`/requests/${encodeURIComponent(requestId)}/transcripts?seconds=${Math.round(seconds)}`, { method: 'POST', body });
  } catch (e) {
    return { error: e instanceof ApiError ? e.message : '録音を送れませんでした。少し待ってから、もう一度お試しください', items: null };
  }
  return { items: await myTranscripts(requestId) };
}

/** 文字起こしの一覧と、今月の回数 */
export async function transcriptsAction(requestId: string): Promise<{ items: Transcript[]; voice: VoiceStatus | null }> {
  const [items, voice] = await Promise.all([
    apiFetch<Transcript[]>(`/requests/${encodeURIComponent(requestId)}/transcripts`),
    voiceStatus(),
  ]);
  return { items, voice };
}

export async function postTranscriptAction(requestId: string, id: string, body: string): Promise<Result> {
  const r = await attempt(() =>
    apiFetch(`/transcripts/${encodeURIComponent(id)}/comment`, { method: 'POST', body: JSON.stringify({ body }) }),
  );
  if (!r.error) revalidatePath(`/requests/${requestId}`);
  return r;
}

export async function discardTranscriptAction(id: string): Promise<Result> {
  return attempt(() => apiFetch(`/transcripts/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}
