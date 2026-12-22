'use client';
import { useEffect, useRef, useState } from 'react';
import { getPolishAction, startPolishAction } from '@/lib/actions';
import { money } from '@/lib/format';
import type { Polished, PolishInput } from '@/lib/types';
import Markdown from './Markdown';

/** 採用できる文章の欄 */
type TextField = 'title' | 'reason' | 'notes' | 'approval_tasks';

export interface PolishAdoption {
  title?: string;
  reason?: string;
  notes?: string;
  approval_tasks?: string;
  alternatives: Polished['alternatives'];
}

/** 結果を取りに行く間隔と、あきらめるまでの時間 */
const POLL_MS = 2500;
const GIVE_UP_MS = 5 * 60 * 1000;

/**
 * 「AI で整える」(README 8.9 節)。入力中の内容を AI に渡し、体裁をそろえた案・足りない点・Web で調べた比較の候補を受け取る。
 * 案は今の内容と並べて見せ、選んだ項目だけを入力欄に入れる (保存はフォームの保存ボタンで行う)。
 */
export default function PolishPanel({
  collect,
  onAdopt,
  currency,
  labels,
}: {
  /** 入力中の内容を集める */
  collect: () => PolishInput;
  onAdopt: (a: PolishAdoption) => void;
  currency: string;
  /** 欄の名前 (種類によって変わる) */
  labels: { reason: string; alternatives: string };
}) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Polished | null>(null);
  // 案を出したときの今の内容 (見比べる相手)
  const [before, setBefore] = useState<PolishInput | null>(null);
  const [picked, setPicked] = useState<Record<TextField, boolean>>({ title: true, reason: true, notes: true, approval_tasks: true });
  const [pickedAlts, setPickedAlts] = useState<boolean[]>([]);
  const started = useRef(0);

  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      const r = await getPolishAction(jobId);
      if (stop) return;
      if (r.status === 'done') {
        setResult(r.result);
        setPickedAlts(r.result.alternatives.map(() => true));
        setJobId(null);
      } else if (r.status === 'error') {
        setError(r.error);
        setJobId(null);
      } else if (Date.now() - started.current > GIVE_UP_MS) {
        setError('時間がかかりすぎたので、待つのをやめました。もう一度お試しください。');
        setJobId(null);
      } else {
        timer = setTimeout(tick, POLL_MS);
      }
    };
    let timer = setTimeout(tick, POLL_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const start = async () => {
    const input = collect();
    setError(null);
    setResult(null);
    setBefore(input);
    started.current = Date.now();
    const r = await startPolishAction(input);
    if (r.error || !r.jobId) {
      setError(r.error ?? 'AI で整えられませんでした');
      return;
    }
    setJobId(r.jobId);
  };

  const fields: { key: TextField; label: string; markdown: boolean }[] = [
    { key: 'title', label: 'タイトル', markdown: false },
    { key: 'reason', label: labels.reason, markdown: true },
    { key: 'notes', label: 'メモ', markdown: true },
    { key: 'approval_tasks', label: '承認したらしてほしいこと', markdown: true },
  ];
  // 変わった欄だけを見比べる
  const changed = result && before ? fields.filter((f) => result[f.key].trim() !== before[f.key].trim()) : [];

  const adopt = () => {
    if (!result) return;
    const a: PolishAdoption = { alternatives: result.alternatives.filter((_, i) => pickedAlts[i]) };
    for (const f of changed) if (picked[f.key]) a[f.key] = result[f.key];
    onAdopt(a);
    setResult(null);
  };

  const running = jobId !== null;
  return (
    <div className="box">
      <div className="box-head">
        <h2>AI で整える <span className="ja">任意</span></h2>
        <button type="button" className="btn-sm" onClick={start} disabled={running}>
          {running ? '整えています…' : result ? 'もう一度' : 'AI で整える'}
        </button>
      </div>
      <div className="box-body">
        <p className="muted small" style={{ marginTop: 0 }}>
          書いた内容をもとに、AI が体裁をそろえ、タイトルを整え、足りない点を挙げ、必要なら Web で値段や比較の候補を調べます。
          案は今の内容と並べて出すので、使う項目を選んで入れてください（保存はいつもの保存ボタンで行います）。
          入力中の内容が Anthropic の Claude に送られます。
        </p>
        {running && <p className="muted" role="status">AI が整えています。Web で調べると 1〜2 分かかることがあります。</p>}
        {error && <div className="error" role="alert">{error}</div>}

        {result && before && (
          <div className="polish">
            {result.summary && <p>{result.summary}</p>}

            {changed.length === 0 && <p className="muted">文章は今のままでよさそうです。</p>}
            {changed.map((f) => (
              <div key={f.key} className="polish-item">
                <label className="polish-pick">
                  <input
                    type="checkbox"
                    checked={picked[f.key]}
                    onChange={(e) => setPicked((p) => ({ ...p, [f.key]: e.target.checked }))}
                  />
                  {f.label}を AI の案にする
                </label>
                <div className="polish-grid">
                  <div>
                    <div className="polish-head">今</div>
                    <div className="polish-text">
                      {before[f.key].trim() ? (
                        f.markdown ? <Markdown>{before[f.key]}</Markdown> : before[f.key]
                      ) : (
                        <span className="muted">（空）</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="polish-head">AI の案</div>
                    <div className="polish-text polish-new">
                      {result[f.key].trim() ? (
                        f.markdown ? <Markdown>{result[f.key]}</Markdown> : result[f.key]
                      ) : (
                        <span className="muted">（空）</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}

            {result.alternatives.length > 0 && (
              <div className="polish-item">
                <div className="polish-head">{labels.alternatives}に足す候補（Web で調べたもの）</div>
                {result.alternatives.map((a, i) => (
                  <label key={i} className="polish-pick polish-alt">
                    <input
                      type="checkbox"
                      checked={pickedAlts[i] ?? false}
                      onChange={(e) => setPickedAlts((p) => p.map((x, j) => (j === i ? e.target.checked : x)))}
                    />
                    <span>
                      <strong>{a.name}</strong>
                      {a.price != null && <> — {money(a.price, currency)}</>}
                      {a.notes && <span className="muted">（{a.notes}）</span>}
                      {a.url && (
                        <>
                          {' '}
                          <a href={a.url} target="_blank" rel="noopener noreferrer">ページ</a>
                        </>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}

            {result.missing.length > 0 && (
              <div className="polish-item">
                <div className="polish-head">書き足すとよいこと（レビュアーが聞きそうなこと）</div>
                <ul className="polish-list">
                  {result.missing.map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              </div>
            )}

            {result.sources.length > 0 && (
              <div className="polish-item">
                <div className="polish-head">参考にしたページ</div>
                <ul className="polish-list small">
                  {result.sources.map((s, i) => (
                    <li key={i}>
                      <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.url}</a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setResult(null)}>使わない</button>
              <button type="button" className="btn-primary" onClick={adopt}>選んだ項目を入れる</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
