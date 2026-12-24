'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/** 録音の大きさの上限。API の上限 (10MB) と、画面から送れる大きさの手前で止める */
const MAX_BYTES = 9.5 * 1024 * 1024;
const MIN_SECONDS = 3;
/** 話し声には足りる音質。45 分で約 8MB になる (従わないブラウザがあるので、大きさは実際の量で数える) */
const BITS_PER_SECOND = 24_000;
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];

export type Recording = { blob: Blob; seconds: number };

/** このブラウザで録音できる形式。できなければ null */
export function recordingType(): string | null {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;
  return MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

function micError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'マイクの使用が許可されていません。ブラウザの設定で許可してください';
  if (name === 'NotFoundError') return 'マイクが見つかりません';
  return 'マイクを使えませんでした。ほかのアプリが使っていないか確かめてください';
}

/**
 * マイクの録音。音声はこのページのメモリにだけ持つ。
 * 時間か大きさの上限に届いたら自分で止まり、止まったら必ずマイクを放す。
 */
export function useRecorder(maxSeconds: number) {
  const [phase, setPhase] = useState<'idle' | 'asking' | 'recording'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [nearLimit, setNearLimit] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  // マイクの許可を待つ間に止められたら、許可されても録音を始めない
  const turn = useRef(0);

  const stop = useCallback(() => {
    turn.current += 1;
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
  }, []);

  const start = useCallback(async () => {
    const mimeType = recordingType();
    if (!mimeType || recorder.current) return;
    turn.current += 1;
    const mine = turn.current;
    setError(null);
    setPhase('asking');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setPhase('idle');
      setError(micError(e));
      return;
    }
    const release = () => stream.getTracks().forEach((t) => t.stop());
    if (mine !== turn.current) {
      release();
      setPhase('idle');
      return;
    }
    try {
      const r = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: BITS_PER_SECOND });
      const chunks: Blob[] = [];
      let bytes = 0;
      const startedAt = performance.now();
      const seconds = () => Math.round((performance.now() - startedAt) / 1000);
      r.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
        bytes += e.data.size;
        const s = seconds();
        setElapsed(s);
        setNearLimit(s >= maxSeconds - 60 || bytes >= MAX_BYTES * 0.97);
        if ((s >= maxSeconds || bytes >= MAX_BYTES) && r.state !== 'inactive') r.stop();
      };
      r.onstop = () => {
        release();
        recorder.current = null;
        setPhase('idle');
        const s = seconds();
        if (bytes > 0 && s >= MIN_SECONDS) setRecording({ blob: new Blob(chunks, { type: mimeType.split(';')[0] }), seconds: s });
        else setError(`録音が短すぎました（${MIN_SECONDS}秒以上）`);
      };
      setElapsed(0);
      setNearLimit(false);
      // 1 秒ごとに受け取り、大きさと時間を数える
      r.start(1000);
      recorder.current = r;
      setPhase('recording');
    } catch {
      release();
      setPhase('idle');
      setError('このブラウザでは録音を始められませんでした');
    }
  }, [maxSeconds]);

  const clear = useCallback(() => setRecording(null), []);

  // 画面を離れたら止めて、マイクを放す
  useEffect(() => stop, [stop]);

  return { phase, elapsed, nearLimit, recording, error, start, stop, clear };
}
