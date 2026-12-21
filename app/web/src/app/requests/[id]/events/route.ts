import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getApiBase } from '@/lib/api';

// つないでいる間、稟議の変更の知らせを流し続ける (キャッシュしない)
export const dynamic = 'force-dynamic';

/**
 * 稟議の変更の知らせ (Server-Sent Events) を、Cookie のトークンで API から中継する (README 9.3 節)。
 * 画面 (LiveRefresh) がつなぎ、知らせが来たら読み直す。ブラウザが切ったら API への接続も切る
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const token = (await cookies()).get('token')?.value;
  // EventSource はログイン画面へ移せないので、状態だけ返す (画面は読み直しに切り替える)
  if (!token) return new NextResponse(null, { status: 401 });
  let res: Response;
  try {
    res = await fetch(`${getApiBase()}/requests/${encodeURIComponent(id)}/events`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
      cache: 'no-store',
      signal: req.signal,
    });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
  if (!res.ok || !res.body) return new NextResponse(null, { status: res.status === 200 ? 502 : res.status });
  return new NextResponse(res.body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      // no-transform: 圧縮で溜めずに、届いたらすぐ流す。x-accel-buffering: 前段の nginx にも溜めさせない
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
