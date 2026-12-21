'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

/** つながらないときに読み直す間隔 */
const POLL_SECONDS = 15;
/** 知らせが続けて来たときに、まとめて 1 回だけ読み直すための待ち時間 */
const DEBOUNCE_MS = 250;

type LiveState = 'connecting' | 'live' | 'polling';

/**
 * 稟議の詳細を、ほかの人のコメントや操作に合わせてすぐに読み直す (README 9.3 節)。
 * `/requests/:id/events` (SSE) で変更の知らせを受けて読み直し、つながらない間は 15 秒ごとに読み直す。
 * 読み直しで増えたやり取り (data-entry-id) は光らせ、画面の外なら「新しいやり取り」のボタンで知らせる。
 * 入力中のコメントはそのまま残る
 */
export default function LiveRefresh({ requestId, entryIds }: { requestId: string; entryIds: string[] }) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>('connecting');
  const [unseen, setUnseen] = useState<string[]>([]);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;
    let debounce: number | undefined;
    let poll: number | undefined;
    let retry: number | undefined;
    let failures = 0;
    let opened = false;
    let stopped = false;

    const refresh = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => router.refresh(), DEBOUNCE_MS);
    };
    const startPolling = () => {
      setState('polling');
      if (poll === undefined) {
        poll = window.setInterval(() => {
          if (document.visibilityState === 'visible') refresh();
        }, POLL_SECONDS * 1000);
      }
    };
    const stopPolling = () => {
      window.clearInterval(poll);
      poll = undefined;
    };
    const connect = () => {
      retry = undefined;
      if (stopped || typeof EventSource === 'undefined') {
        startPolling();
        return;
      }
      es = new EventSource(`/requests/${encodeURIComponent(requestId)}/events`);
      es.onopen = () => {
        setState('live');
        stopPolling();
        failures = 0;
        // つなぎ直したときは、切れていた間の変更を取りこぼさないように読み直す
        if (opened) refresh();
        opened = true;
      };
      es.addEventListener('changed', refresh);
      es.onerror = () => {
        startPolling();
        // 401 や 404 などで閉じたときは、自分でつなぎ直す (少しずつ間を空ける)
        if (es?.readyState === EventSource.CLOSED) {
          es.close();
          es = null;
          failures += 1;
          window.clearTimeout(retry);
          retry = window.setTimeout(connect, Math.min(60, 5 * 2 ** (failures - 1)) * 1000);
        }
      };
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // スマホではタブを裏にすると接続が止まることがあるので、戻ったときに読み直す
      refresh();
      if (!es && retry === undefined) connect();
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      es?.close();
      stopPolling();
      window.clearTimeout(debounce);
      window.clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [requestId, router]);

  // 読み直しで増えたやり取りを光らせる。最初に表示したものは光らせない
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(entryIds);
      return;
    }
    const added = entryIds.filter((id) => !seen.current!.has(id));
    if (added.length === 0) return;
    added.forEach((id) => seen.current!.add(id));
    // 描き終わってから位置を測る
    const frame = window.requestAnimationFrame(() => {
      const below: string[] = [];
      for (const id of added) {
        const el = document.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"]`);
        if (!el) continue;
        el.classList.add('tl-new');
        // 自分のコメントは知らせない
        if (!el.classList.contains('mine') && el.getBoundingClientRect().top > window.innerHeight) below.push(id);
      }
      if (below.length > 0) setUnseen((u) => [...u, ...below]);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [entryIds]);

  // 新しいやり取りが画面に入ったら、知らせのボタンを消す
  useEffect(() => {
    if (unseen.length === 0) return;
    const io = new IntersectionObserver((list) => {
      const shown = list.filter((x) => x.isIntersecting).map((x) => (x.target as HTMLElement).dataset.entryId);
      if (shown.length) setUnseen((u) => u.filter((id) => !shown.includes(id)));
    });
    for (const id of unseen) {
      const el = document.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [unseen]);

  return (
    <>
      <span
        className={`live-state live-${state}`}
        role="status"
        title={state === 'live' ? 'ほかの人のコメントや操作が、すぐにこの画面に出ます' : `${POLL_SECONDS} 秒ごとに読み直しています`}
      >
        <span className="live-dot" aria-hidden="true" />
        {state === 'live' ? 'リアルタイム' : state === 'connecting' ? '接続中' : `${POLL_SECONDS} 秒ごとに更新`}
      </span>
      {unseen.length > 0 && (
        <button
          type="button"
          className="live-toast"
          onClick={() => {
            document.querySelector(`[data-entry-id="${CSS.escape(unseen[0])}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }}
        >
          新しいやり取りが {unseen.length} 件あります ↓
        </button>
      )}
    </>
  );
}
