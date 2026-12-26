'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { discardTranscriptAction, postTranscriptAction, transcribeAction, transcriptsAction } from '@/lib/actions';
import { fmtDateTime } from '@/lib/format';
import { PAID_LABEL, PAID_NOTE, quotaText } from '@/lib/paid-use';
import type { Transcript, VoiceStatus } from '@/lib/types';
import type { Recording } from './use-recorder';

/** コメントの長さの上限 (API と同じ) */
const MAX_TEXT = 20_000;
const POLL_MS = 2500;

export const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** 送っていない録音があるとき、閉じる・読み直す・ほかの画面へ移る前に確かめる */
function useLeaveGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!a || a.getAttribute('target') === '_blank' || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!confirm('まだ文字にしていない録音があります。移ると録音は消えます。移りますか？')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [active]);
}

/** 投影を終えたあとの、録音と文字起こしの欄 (README 12.1 節) */
export default function VoicePanel({
  requestId,
  recording,
  error,
  quota,
  items,
  onItems,
  onVoice,
  onClear,
}: {
  requestId: string;
  recording: Recording | null;
  error: string | null;
  quota: VoiceStatus['quota'];
  items: Transcript[];
  onItems: (items: Transcript[]) => void;
  onVoice: (v: VoiceStatus) => void;
  onClear: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  const running = items.some((t) => t.status === 'running');
  useLeaveGuard(recording != null);

  // 文字になるまで結果を見に行く
  useEffect(() => {
    if (!running) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      const r = await transcriptsAction(requestId).catch(() => null);
      if (!live) return;
      if (r) {
        onItems(r.items);
        if (r.voice) onVoice(r.voice);
      }
      timer = window.setTimeout(tick, POLL_MS);
    };
    timer = window.setTimeout(tick, POLL_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [running, requestId, onItems, onVoice]);

  const send = async () => {
    if (!recording) return;
    setSending(true);
    setSendError(null);
    setPosted(false);
    const body = new FormData();
    body.append('file', recording.blob, recording.blob.type === 'audio/mp4' ? 'audio.mp4' : 'audio.webm');
    // 失敗したら録音は持ったままにして、もう一度送れるようにする
    const r = await transcribeAction(requestId, recording.seconds, body).catch(() => ({ error: '送れませんでした。通信を確かめて、もう一度お試しください', items: null }));
    setSending(false);
    if (r.error) setSendError(r.error);
    else {
      onClear();
      if (r.items) onItems(r.items);
    }
  };

  const remove = (id: string) => onItems(items.filter((t) => t.id !== id));

  if (!recording && !error && items.length === 0 && !posted) return null;
  return (
    <section className="box no-print voice-panel" aria-label="録音">
      <div className="box-head"><h2>話し合いの録音</h2></div>
      <div className="box-body">
        {error && <div className="error">{error}</div>}
        {posted && (
          <p role="status">コメントに残しました。<Link href={`/requests/${requestId}`}>稟議のやり取りを見る</Link></p>
        )}
        {recording && (
          <div className="voice-item">
            <p>録音（{mmss(recording.seconds)}）があります。「文字にする」を押すと、音声を OpenAI に送って文字にします。音声はこのアプリには残しません。</p>
            {sendError && <div className="error">{sendError}</div>}
            <div className="actions">
              <span className="paid-use">
                <span className="paid-tag" title={PAID_NOTE}>{PAID_LABEL}</span>
                {quota && <span className="small">{quotaText(quota)}</span>}
                <button type="button" className="btn-paid" disabled={sending} onClick={send}>{sending ? '送っています…' : '文字にする'}</button>
              </span>
              <button
                type="button"
                className="btn-danger"
                disabled={sending}
                onClick={() => {
                  if (!confirm('この録音を捨てますか？')) return;
                  setSendError(null);
                  onClear();
                }}
              >
                捨てる
              </button>
            </div>
          </div>
        )}
        {items.map((t) => (
          <TranscriptItem
            key={t.id}
            requestId={requestId}
            t={t}
            onGone={() => remove(t.id)}
            onPosted={() => {
              remove(t.id);
              setPosted(true);
            }}
          />
        ))}
      </div>
    </section>
  );
}

function TranscriptItem({ requestId, t, onGone, onPosted }: { requestId: string; t: Transcript; onGone: () => void; onPosted: () => void }) {
  // 直していなければ、届いた文字をそのまま出す
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = edited ?? t.body ?? '';
  // API と同じく、文字 (コードポイント) で数える
  const count = Array.from(text.trim()).length;

  const run = async (fn: () => Promise<{ error?: string }>, done: () => void) => {
    setBusy(true);
    setError(null);
    const r = await fn().catch(() => ({ error: '通信できませんでした。もう一度お試しください' }));
    setBusy(false);
    if (r.error) setError(r.error);
    else done();
  };
  const discard = () => run(() => discardTranscriptAction(t.id), onGone);

  if (t.status === 'running') {
    return (
      <div className="voice-item">
        <p role="status"><span className="spinner" aria-hidden="true" /> 録音（{mmss(t.seconds)}）を文字にしています。画面を閉じても、あとでここに出ます。</p>
      </div>
    );
  }
  if (t.status === 'failed') {
    return (
      <div className="voice-item">
        <div className="error">{t.error ?? '文字にできませんでした'}</div>
        {error && <div className="error">{error}</div>}
        <button type="button" disabled={busy} onClick={discard}>閉じる</button>
      </div>
    );
  }
  return (
    <div className="voice-item">
      <label htmlFor={`voice-${t.id}`}>{fmtDateTime(t.created_at)} の録音（{mmss(t.seconds)}）</label>
      <p className="muted small">間違いや、残したくないところを直してください。コメントに残すまで、ほかの人には見えません。残さないまま 7 日たつと消えます。</p>
      <textarea id={`voice-${t.id}`} rows={12} value={text} onChange={(e) => setEdited(e.target.value)} />
      <p className={count > MAX_TEXT ? 'voice-over small' : 'muted small'}>
        {count.toLocaleString()} / {MAX_TEXT.toLocaleString()} 文字{count > MAX_TEXT && '。長すぎるので、短くしてください'}
      </p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button
          type="button"
          className="btn-primary"
          disabled={busy || count === 0 || count > MAX_TEXT}
          onClick={() => run(() => postTranscriptAction(requestId, t.id, text), onPosted)}
        >
          コメントに残す
        </button>
        <button type="button" className="btn-danger" disabled={busy} onClick={() => confirm('この文字起こしを捨てますか？') && discard()}>捨てる</button>
      </div>
    </div>
  );
}
