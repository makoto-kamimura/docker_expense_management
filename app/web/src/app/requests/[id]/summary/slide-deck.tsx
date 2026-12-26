'use client';
import { Children, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PAID_LABEL, quotaText } from '@/lib/paid-use';
import type { Transcript, VoiceStatus } from '@/lib/types';
import { TimerBadge, TimerBar, TimerControls, usePresentTimer } from './present-timer';
import { recordingType, useRecorder } from './use-recorder';
import { useWakeLock } from './use-wake-lock';
import VoicePanel, { mmss } from './voice-panel';

/** 投影時のスライドの基準サイズ (この大きさで作って画面に合わせて拡大する) */
const SLIDE_W = 1280;
const SLIDE_H = 720;

/** 「録音」が押せない理由。押せるなら null (README 12.1 節) */
function recordBlock(voice: VoiceStatus | null, isDraft: boolean, supported: boolean, pending: boolean): string | null {
  if (!voice?.enabled) return '使うには OpenAI の API キーの設定が必要です';
  if (!voice.allowed) return 'このアカウントでは使えません';
  if (isDraft) return '下書きでは使えません。レビューを依頼すると使えます';
  if (!supported) return 'このブラウザでは録音できません';
  if (pending) return '前の録音を、文字にするか捨ててください';
  if (voice.quota && voice.quota.remaining <= 0) return `今月の回数（${voice.quota.limit}回）を使い切りました`;
  return null;
}

const noSubscribe = () => () => {};

/** リンクを開いてからこの間 (ミリ秒) に全画面が解除されたら、開いた窓のためとみなす */
const LINK_GRACE_MS = 2000;

/**
 * 子要素を 1 枚ずつのスライドとして表示する。
 * ←/→ キー・ボタン・目次で移動、「Show all」で全スライドを縦に並べる。印刷時は常に全スライドを 1 ページずつ出す。
 * 「投影」で全画面のプレゼンモードに入り、持ち時間 (基本 15 分) のタイマーを出す。autoPresent なら最初から投影する。
 */
export default function SlideDeck({
  titles,
  autoPresent = false,
  requestId,
  isDraft,
  voice: initialVoice,
  transcripts,
  children,
}: {
  titles: string[];
  autoPresent?: boolean;
  requestId: string;
  /** 下書きにはやり取りの欄がないので、録音できない */
  isDraft: boolean;
  /** 録音を使えるか。聞けなかったときは null (押せない) */
  voice: VoiceStatus | null;
  /** 自分の、まだコメントに残していない文字起こし */
  transcripts: Transcript[];
  children: React.ReactNode;
}) {
  const slides = Children.toArray(children);
  const [index, setIndex] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [presenting, setPresenting] = useState(autoPresent);
  const [scale, setScale] = useState(1);
  // 投影中に開いたリンクの窓のために、全画面が解除されている
  const [windowed, setWindowed] = useState(false);
  const linkOpenedAt = useRef(-Infinity);
  const deckRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const timer = usePresentTimer();
  const { start: startTimer, toggle: toggleTimer } = timer;
  const last = slides.length - 1;

  const [voice, setVoice] = useState(initialVoice);
  const [items, setItems] = useState(transcripts);
  const [consent, setConsent] = useState(false);
  const recorder = useRecorder(voice?.max_seconds ?? 0);
  const { phase, stop: stopRecording } = recorder;
  // 画面が消えると、録音が止まる端末がある
  const awake = useWakeLock(phase === 'recording');
  const supported = useSyncExternalStore(noSubscribe, () => recordingType() != null, () => true);
  const pending = recorder.recording != null || items.some((t) => t.status === 'running');
  const blocked = recordBlock(voice, isDraft, supported, pending);
  const note =
    phase !== 'recording' ? recorder.error
    : recorder.nearLimit ? 'まもなく上限に届き、録音が止まります'
    : !awake ? '画面が自動で消えると、録音が止まることがあります。端末の自動ロックを長くしてください'
    : null;

  const go = useCallback((i: number) => setIndex(Math.max(0, Math.min(last, i))), [last]);

  const enterFullscreen = useCallback(() => {
    // 全画面にできない環境 (iOS Safari など) でも、position: fixed のプレゼンモードだけは使える。
    const el = deckRef.current;
    if (el?.requestFullscreen) el.requestFullscreen().catch(() => {});
  }, []);

  const startPresent = useCallback(() => {
    setShowAll(false);
    setPresenting(true);
    startTimer();
    enterFullscreen();
  }, [enterFullscreen, startTimer]);

  const endPresent = useCallback(() => {
    setPresenting(false);
    setWindowed(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, []);

  // 開いてすぐ投影するとき。読み直しや「戻る」でまた投影にならないよう、?present=1 は URL から外す
  useEffect(() => {
    if (!autoPresent) return;
    startTimer();
    window.history.replaceState(null, '', window.location.pathname);
  }, [autoPresent, startTimer]);

  // 「スライドで見る」はページごと全画面にするので、投影のままほかの画面へ移ったら解除する
  // (開発時の StrictMode の付け直しでは解除しない)
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (!mounted.current && document.fullscreenElement) document.exitFullscreen().catch(() => {});
      }, 0);
    };
  }, []);

  // ブラウザ側 (Esc・F11 など) で全画面が解除されたらプレゼンモードも抜ける
  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) {
        setWindowed(false);
        return;
      }
      // リンクを開いた窓のために解除されたときは、投影 (と録音) を続ける
      if (performance.now() - linkOpenedAt.current < LINK_GRACE_MS) {
        setWindowed(true);
        return;
      }
      // マイクの許可を聞く画面で全画面が解除されるブラウザがある。その間は投影を続ける
      if (phase !== 'asking') setPresenting(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [phase]);

  // 投影中のリンクは別ウィンドウで開く。新しいタブだと、投影している画面が隠れる
  const openLink = (e: React.MouseEvent) => {
    const a = presenting ? (e.target as Element).closest<HTMLAnchorElement>('a[target="_blank"]') : null;
    if (!a) return;
    linkOpenedAt.current = performance.now();
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const size = `width=${Math.round(screen.availWidth * 0.8)},height=${Math.round(screen.availHeight * 0.8)}`;
    window.open(a.href, '_blank', `popup,noopener,noreferrer,${size}`);
  };

  // 投影を終えたら、録音も止める
  useEffect(() => {
    if (!presenting) stopRecording();
  }, [presenting, stopRecording]);

  // 投影中はスライドを画面いっぱいに拡大する
  useEffect(() => {
    if (!presenting) return;
    const fit = () => setScale(Math.min(window.innerWidth / SLIDE_W, window.innerHeight / SLIDE_H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [presenting]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (consent && presenting) {
        if (e.key === 'Escape') setConsent(false);
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !showAll)) {
        e.preventDefault();
        go(index + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(index - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(last);
      else if (e.key === 'f') (presenting ? endPresent : startPresent)();
      else if (e.key === 't') toggleTimer();
      else if (e.key === 'Escape' && presenting) endPresent();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [consent, endPresent, go, index, last, presenting, showAll, startPresent, toggleTimer]);

  return (
    <div className={`deck${showAll ? ' deck-all' : ''}${presenting ? ' deck-present' : ''}`} ref={deckRef}>
      {/* 送っていない録音や、直していない文字に気付けるよう、スライドの上に出す */}
      {!presenting && (
        <VoicePanel
          requestId={requestId}
          recording={recorder.recording}
          error={recorder.error}
          quota={voice?.quota ?? null}
          items={items}
          onItems={setItems}
          onVoice={setVoice}
          onClear={recorder.clear}
        />
      )}
      <div className="deck-toolbar no-print">
        <ol className="deck-toc" aria-label="スライド">
          {titles.map((t, i) => (
            <li key={t}>
              <button
                type="button"
                className={i === index && !showAll ? 'on' : ''}
                aria-current={i === index && !showAll ? 'step' : undefined}
                onClick={() => {
                  setShowAll(false);
                  go(i);
                }}
              >
                {i + 1}. {t}
              </button>
            </li>
          ))}
        </ol>
        <div className="deck-tools">
          <TimerControls t={timer} />
          <button type="button" className="btn-primary" onClick={startPresent}>投影 (F)</button>
          <button type="button" onClick={() => setShowAll((v) => !v)}>{showAll ? 'スライド表示' : '一覧表示'}</button>
          <button type="button" onClick={() => window.print()}>印刷 / PDF 保存</button>
        </div>
      </div>

      <div className="deck-frame" style={presenting ? { transform: `scale(${scale})` } : undefined} onClick={openLink}>
        {slides.map((slide, i) => (
          <section
            key={i}
            className="slide"
            aria-label={`${i + 1} / ${slides.length} ${titles[i] ?? ''}`}
            data-active={showAll || i === index ? 'true' : 'false'}
          >
            {slide}
            <footer className="slide-foot">
              <span>RingiWoMerge · {titles[i]}</span>
              <span>{i + 1} / {slides.length}</span>
            </footer>
          </section>
        ))}
      </div>

      {presenting && (
        <>
          <div className="present-hud">
            <TimerBadge t={timer} />
            <button type="button" onClick={timer.toggle}>{timer.running ? '一時停止' : '再開'}</button>
            <button type="button" onClick={() => timer.reset()}>リセット</button>
            {phase === 'recording' ? (
              <>
                <span className="rec-badge" role="status" aria-label="録音中"><i aria-hidden="true" />録音中 {mmss(recorder.elapsed)}</span>
                <button type="button" onClick={stopRecording}>録音を止める</button>
              </>
            ) : (
              <span title={blocked ?? undefined}>
                <button
                  type="button"
                  disabled={blocked != null || phase === 'asking'}
                  aria-label={blocked ? `録音 (${blocked})` : undefined}
                  onClick={() => setConsent(true)}
                >
                  録音
                </button>
              </span>
            )}
            <span className="present-page">{index + 1} / {slides.length}</span>
            <button type="button" onClick={() => go(index - 1)} disabled={index === 0} aria-label="前のスライド">←</button>
            <button type="button" onClick={() => go(index + 1)} disabled={index === last} aria-label="次のスライド">→</button>
            {windowed && <button type="button" onClick={enterFullscreen}>全画面に戻す</button>}
            <button type="button" onClick={endPresent}>終了 (Esc)</button>
          </div>
          {note && <p className="present-note" role="status">{note}</p>}
          {consent && (
            <div className="present-dialog">
              <div role="dialog" aria-modal="true" aria-labelledby="rec-title">
                <h2 id="rec-title">この場の話し合いを録音しますか？</h2>
                <ul>
                  <li>録音することを、この場の全員に伝えて了解を得てください。</li>
                  <li>録音は、投影を終えるか「録音を止める」を押すまで続きます（{Math.round((voice?.max_seconds ?? 0) / 60)}分まで）。</li>
                  <li>そのあと「文字にする」を押すと、音声を外部の会社（OpenAI）に送って文字にします。このアプリに音声は残しません。</li>
                  <li><span className="paid-tag">{PAID_LABEL}</span> 文字にするたびに利用料がかかるため、回数に上限があります{voice?.quota ? `（${quotaText(voice.quota)}）` : ''}。</li>
                  <li>文字は、あなたが確かめてコメントに残すまで、ほかの人には見えません。</li>
                </ul>
                <div className="actions">
                  <button type="button" autoFocus onClick={() => setConsent(false)}>やめる</button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setConsent(false);
                      void recorder.start();
                    }}
                  >
                    全員の了解を得たので録音する
                  </button>
                </div>
              </div>
            </div>
          )}
          <TimerBar t={timer} />
        </>
      )}

      {!showAll && !presenting && (
        <div className="deck-nav no-print">
          <button type="button" onClick={() => go(index - 1)} disabled={index === 0}>← 前へ</button>
          <span className="muted">{index + 1} / {slides.length} (← → キーでも移動できます)</span>
          <button type="button" className="btn-primary" onClick={() => go(index + 1)} disabled={index === last}>次へ →</button>
        </div>
      )}
    </div>
  );
}
