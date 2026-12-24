'use client';
import { useEffect, useRef, useState } from 'react';
import Octicon from './Octicon';
import { getPolishAction, startPolishAction } from '@/lib/actions';
import { money, timeAgo } from '@/lib/format';
import type { AiProposal, Polished, PolishHint, PolishHintField, PolishInput, PolishQuota } from '@/lib/types';

/** 見比べて選ぶ欄。文字の欄と、比較の一覧 */
type TextKey = 'title' | 'product_name' | 'seller' | 'price' | 'product_url' | 'reason' | 'notes' | 'approval_tasks';
type Side = 'before' | 'ai';
type Alt = Polished['alternatives'][number];

/** 選んだ内容 (入力欄に入れる)。undefined の欄は変えない */
export interface PolishAdoption {
  texts: Partial<Record<TextKey, string>>;
  alternatives?: Alt[];
}

/** 結果を取りに行く間隔と、あきらめるまでの時間 */
const POLL_MS = 2500;
const GIVE_UP_MS = 5 * 60 * 1000;

const str = (v: string | number | null | undefined) => (v == null ? '' : String(v));
const sameAlts = (a: Alt[], b: Alt[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 「AI で整える」(README 8.9 節) の処理。入力中の内容を AI に渡し、結果を取りに行く。
 * ボタンはフォームの保存ボタンの隣に、見比べる画面はその上に置く (PolishReview)。
 */
export function usePolish(
  collect: () => PolishInput,
  initialQuota: PolishQuota | null,
  /** 保存済みの下書きの ID (案を結び付ける)。まだ保存していなければ null */
  requestId: () => string | null,
  /** 下書きに残っている案 */
  initialProposal: AiProposal | null,
) {
  const [jobId, setJobId] = useState<string | null>(null);
  // 今月の回数。押したら 1 減らして見せ、終わったらサーバーの値に合わせる (失敗した回は戻る)
  const [quota, setQuota] = useState(initialQuota);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ before: PolishInput; after: Polished } | null>(null);
  // 残っている案。閉じたあとも開き直せるよう、次の案ができるまで持つ (サーバーでは、レビューを依頼すると消える)
  const [proposal, setProposal] = useState(initialProposal);
  const before = useRef<PolishInput | null>(null);
  const started = useRef(0);

  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      const r = await getPolishAction(jobId);
      if (stop) return;
      if (r.status !== 'running' && r.quota) setQuota(r.quota);
      if (r.status === 'done') {
        if (before.current) setResult({ before: before.current, after: r.result });
        setProposal({ id: jobId, result: r.result, created_at: new Date().toISOString() });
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
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const start = async () => {
    const input = collect();
    setError(null);
    setResult(null);
    before.current = input;
    started.current = Date.now();
    const r = await startPolishAction(input, requestId());
    if (r.error || !r.jobId) {
      setError(r.error ?? 'AI で整えられませんでした');
      return;
    }
    setQuota((q) => (q ? { ...q, used: q.used + 1, remaining: Math.max(0, q.remaining - 1) } : q));
    setJobId(r.jobId);
  };

  return {
    start,
    running: jobId !== null,
    quota,
    // 書き足すと良いこと。案を入れたあと・閉じたあとも、欄の横に出す
    hints: proposal?.result.missing ?? [],
    error,
    result,
    proposal,
    /** 保存のときに下書きへ結び付ける案 (待っている間なら、その処理) */
    proposalId: jobId ?? proposal?.id ?? null,
    /** 残っている案を開き直す。「今」は入力中の内容にするので、まだ入れていない違いだけが並ぶ */
    reopen: () => {
      if (proposal) setResult({ before: collect(), after: proposal.result });
    },
    close: () => setResult(null),
    clearError: () => setError(null),
  };
}

export type PolishState = ReturnType<typeof usePolish>;

/** 今月の残りの回数の説明 (「無料プラン 今月あと 7 / 10 回」) */
export function quotaText(q: PolishQuota): string {
  const plan = q.plan === 'paid' ? '有料プラン' : '無料プラン';
  return q.remaining > 0 ? `${plan} 今月あと ${q.remaining} / ${q.limit} 回` : `${plan} 今月の ${q.limit} 回を使い切りました`;
}

/** 保存ボタンの隣に置くボタン。今月の残りの回数を添え、使い切ったら押せない */
export function PolishButton({ polish }: { polish: PolishState }) {
  const q = polish.quota;
  const used = q !== null && q.remaining <= 0;
  return (
    <>
      {q && <span className="muted small">{quotaText(q)}</span>}
      <button
        type="button"
        onClick={polish.start}
        disabled={polish.running || used}
        title={
          used
            ? '来月 1 日にまた使えます'
            : '書いた内容を AI（Anthropic の Claude）に送り、体裁をそろえ、空欄や比較を埋めた案を作ります。うまくいった回だけ数えます'
        }
      >
        {polish.running ? <><span className="spinner" aria-hidden="true" /> AI が整えています…</> : 'AI で整える'}
      </button>
    </>
  );
}

/**
 * 欄の名前の横に置く印。AI が「書き足すと良い」と挙げたことがあれば出し、押すと吹き出しで見せる。
 * fields はこの欄で見せるもの (見出しにはどの欄にも当てはまらない other も出す)
 */
export function PolishHintIcon({ hints, fields, label }: { hints: PolishHint[]; fields: PolishHintField[]; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const mine = hints.filter((h) => fields.includes(h.field));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (mine.length === 0) return null;
  return (
    // ラベルの中に置くので、押しても入力欄に移らないようにする
    <span className="hint-pop" ref={ref} onClick={(e) => e.preventDefault()}>
      <button
        type="button"
        className="hint-pop-btn"
        aria-expanded={open}
        aria-label={`${label}に書き足すと良いこと（${mine.length} 件）`}
        title="書き足すと良いこと"
        onClick={() => setOpen((o) => !o)}
      >
        <Octicon name="bulb" size={14} />
        {mine.length > 1 && <span className="hint-pop-count">{mine.length}</span>}
      </button>
      {open && (
        <span className="hint-pop-body" role="dialog" aria-label={`${label}に書き足すと良いこと`}>
          <span className="hint-pop-title">書き足すと良いこと</span>
          <span className="hint-pop-list">
            {mine.map((h, i) => (
              <span key={i} className="hint-pop-item">{h.text}</span>
            ))}
          </span>
          <span className="hint-pop-note">AI の指摘です。次に「AI で整える」を押すまで出ます。</span>
        </span>
      )}
    </span>
  );
}

/** 文字の欄の 1 つ。「今」と「AI の案」を並べ、クリックで選ぶ。どちらも書き足せる */
function TextChoice({
  label,
  multiline,
  side,
  onSide,
  values,
  onChange,
}: {
  label: string;
  multiline: boolean;
  side: Side;
  onSide: (s: Side) => void;
  values: Record<Side, string>;
  onChange: (s: Side, v: string) => void;
}) {
  const card = (s: Side, head: string) => {
    const on = side === s;
    const rows = Math.min(16, Math.max(3, values[s].split('\n').length + 1));
    return (
      <div
        className={`polish-card${on ? ' polish-card-on' : ''}${s === 'ai' ? ' polish-card-ai' : ''}`}
        onClick={() => onSide(s)}
        onFocus={() => onSide(s)}
      >
        <div className="polish-card-head">
          <span>{head}</span>
          {on ? <strong>これを使う</strong> : <span className="muted small">クリックで選ぶ</span>}
        </div>
        {multiline ? (
          <textarea aria-label={`${label}（${head}）`} rows={rows} value={values[s]} onChange={(e) => onChange(s, e.target.value)} />
        ) : (
          <input aria-label={`${label}（${head}）`} value={values[s]} onChange={(e) => onChange(s, e.target.value)} />
        )}
      </div>
    );
  };
  return (
    <div className="polish-item">
      <div className="polish-head">{label}</div>
      <div className="polish-grid">
        {card('before', '今')}
        {card('ai', 'AI の案')}
      </div>
    </div>
  );
}

function AltList({ items, currency, base }: { items: Alt[]; currency: string; base?: Alt[] }) {
  if (items.length === 0) return <span className="muted">（なし）</span>;
  const known = new Set((base ?? []).map((a) => a.name.trim()));
  return (
    <ul className="polish-list">
      {items.map((a, i) => (
        <li key={i}>
          {base && !known.has(a.name.trim()) && <span className="polish-new-tag">新しい候補</span>}
          <strong>{a.name}</strong>
          {a.price != null && <> — {money(a.price, currency)}</>}
          {a.notes && <span className="muted">（{a.notes}）</span>}
          {a.url && (
            <>
              {' '}
              <a href={a.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>ページ</a>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * 見比べる画面。変わった欄ごとに「今」と「AI の案」を並べ、クリックで選んで、書き足してから入力欄に入れる。
 * 足りない点と参考のページは表示するだけ。
 */
export function PolishReview({
  polish,
  onAdopt,
  currency,
  labels,
}: {
  polish: PolishState;
  onAdopt: (a: PolishAdoption) => void;
  currency: string;
  /** 欄の名前 (種類によって変わる) */
  labels: Record<'reason' | 'product' | 'seller' | 'price' | 'productUrl' | 'alternatives' | 'date', string>;
}) {
  const { result, running, error } = polish;
  const fields: { key: TextKey; label: string; multiline: boolean }[] = [
    { key: 'title', label: 'タイトル', multiline: false },
    { key: 'product_name', label: labels.product, multiline: false },
    { key: 'seller', label: labels.seller, multiline: false },
    { key: 'price', label: labels.price, multiline: false },
    { key: 'product_url', label: labels.productUrl, multiline: false },
    { key: 'reason', label: labels.reason, multiline: true },
    { key: 'notes', label: 'メモ', multiline: true },
    { key: 'approval_tasks', label: '承認したらしてほしいこと', multiline: true },
  ];
  const hintLabel = (f: PolishHintField): string =>
    f === 'alternatives' ? labels.alternatives : f === 'planned_date' ? labels.date : f === 'other' ? 'その他' : (fields.find((x) => x.key === f)?.label ?? f);
  // 変わった欄だけを見比べる。値は書き足せるように、選ぶ前から両方を持つ
  const [values, setValues] = useState<Record<TextKey, Record<Side, string>>>({} as Record<TextKey, Record<Side, string>>);
  const [sides, setSides] = useState<Partial<Record<TextKey, Side>>>({});
  const [altSide, setAltSide] = useState<Side>('ai');
  const [shown, setShown] = useState<typeof result>(null);
  if (result !== shown) {
    // 新しい結果が来たら、選択を AI の案にそろえる
    setShown(result);
    if (result) {
      const v = {} as Record<TextKey, Record<Side, string>>;
      const sd: Partial<Record<TextKey, Side>> = {};
      for (const f of fields) {
        v[f.key] = { before: str(result.before[f.key]), ai: str(result.after[f.key]) };
        sd[f.key] = 'ai';
      }
      setValues(v);
      setSides(sd);
      setAltSide('ai');
    }
  }

  if (running) {
    return (
      <div className="box">
        <div className="box-body muted polish-running" role="status">
          <span className="spinner spinner-lg" aria-hidden="true" />
          <span>AI が Web で調べながら整えています。1〜2 分かかることがあります（入力中の内容が Anthropic の Claude に送られます）。</span>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="error" role="alert">
        {error}{' '}
        <button type="button" className="btn-sm" onClick={polish.clearError}>閉じる</button>
      </div>
    );
  }
  if (!result || !shown) {
    if (!polish.proposal) return null;
    return (
      <div className="box">
        <div className="box-body polish-saved">
          <span>
            <Octicon name="bulb" size={14} /> AI の提案があります <span className="muted small" suppressHydrationWarning>（{timeAgo(polish.proposal.created_at)}に作成。レビューを依頼すると消えます）</span>
          </span>
          <button type="button" className="btn-sm" onClick={polish.reopen}>提案を見る</button>
        </div>
      </div>
    );
  }

  const { before, after } = result;
  const changed = fields.filter((f) => str(before[f.key]).trim() !== str(after[f.key]).trim());
  const beforeAlts: Alt[] = before.alternatives.map((a) => ({ ...a, notes: a.notes ?? '' }));
  const altsChanged = !sameAlts(beforeAlts, after.alternatives);

  const adopt = () => {
    const texts: PolishAdoption['texts'] = {};
    for (const f of changed) {
      const s = sides[f.key] ?? 'ai';
      texts[f.key] = values[f.key]?.[s] ?? '';
    }
    onAdopt({ texts, alternatives: altsChanged && altSide === 'ai' ? after.alternatives : undefined });
    polish.close();
  };

  return (
    <div className="box polish">
      <div className="box-head">
        <h2>AI の案</h2>
        <span className="muted small">「今」か「AI の案」をクリックして選び、書き足してから入れられます</span>
      </div>
      <div className="box-body polish-body">
        {after.summary && <p style={{ margin: 0 }}>{after.summary}</p>}
        {changed.length === 0 && !altsChanged && <p className="muted">今の内容との違いはありません。</p>}

        {changed.map((f) => (
          <TextChoice
            key={f.key}
            label={f.label}
            multiline={f.multiline}
            side={sides[f.key] ?? 'ai'}
            onSide={(s) => setSides((p) => ({ ...p, [f.key]: s }))}
            values={values[f.key] ?? { before: '', ai: '' }}
            onChange={(s, v) => setValues((p) => ({ ...p, [f.key]: { ...p[f.key], [s]: v } }))}
          />
        ))}

        {altsChanged && (
          <div className="polish-item">
            <div className="polish-head">{labels.alternatives}（入れたあと、入力欄で直せます）</div>
            <div className="polish-grid">
              {(['before', 'ai'] as Side[]).map((s) => (
                <div
                  key={s}
                  role="button"
                  tabIndex={0}
                  className={`polish-card${altSide === s ? ' polish-card-on' : ''}${s === 'ai' ? ' polish-card-ai' : ''}`}
                  onClick={() => setAltSide(s)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setAltSide(s)}
                >
                  <div className="polish-card-head">
                    <span>{s === 'ai' ? 'AI の案' : '今'}</span>
                    {altSide === s ? <strong>これを使う</strong> : <span className="muted small">クリックで選ぶ</span>}
                  </div>
                  {s === 'ai' ? (
                    <AltList items={after.alternatives} currency={currency} base={beforeAlts} />
                  ) : (
                    <AltList items={beforeAlts} currency={currency} />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {after.missing.length > 0 && (
          <div className="polish-item">
            <div className="polish-head">
              書き足すと良いこと（レビュアーが聞きそうなこと。入力欄の名前の横の <Octicon name="bulb" size={12} /> からも見られます）
            </div>
            <ul className="polish-list">
              {after.missing.map((m, i) => (
                <li key={i}>
                  <span className="muted">{hintLabel(m.field)}：</span>
                  {m.text}
                </li>
              ))}
            </ul>
          </div>
        )}

        {after.sources.length > 0 && (
          <div className="polish-item">
            <div className="polish-head">参考にしたページ</div>
            <ul className="polish-list small">
              {after.sources.map((x, i) => (
                <li key={i}>
                  <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title || x.url}</a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={polish.close}>閉じる</button>
          <button type="button" className="btn-primary" onClick={adopt}>選んだ内容を入れる</button>
        </div>
      </div>
    </div>
  );
}
