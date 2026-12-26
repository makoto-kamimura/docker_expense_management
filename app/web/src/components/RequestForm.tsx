'use client';
import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { requestActionAction, saveRequestAction, uploadAttachmentAction } from '@/lib/actions';
import {
  KIND_TEXT,
  submitMissing,
  type Attachment,
  type Label,
  type Member,
  type AiProposal,
  type PolishHintField,
  type PolishQuota,
  type RequestType,
} from '@/lib/types';
import Attachments from './Attachments';
import { ACCEPT, MAX_FILE_BYTES } from './AttachmentUpload';
import LabelChip from './LabelChip';
import Markdown from './Markdown';
import ProposalDialog from './ProposalDialog';
import { PolishButton, PolishHintIcon, PolishReview, usePolish, type PolishAdoption } from './PolishPanel';

export interface AlternativeDraft {
  name: string;
  price: string;
  url: string;
  notes: string;
}

export interface RequestDraft {
  type_id?: string | null;
  /** 前回の稟議 (引き継いで作るとき) */
  parent_id?: string | null;
  title?: string;
  reason?: string;
  price?: number;
  seller?: string;
  product_name?: string | null;
  product_url?: string | null;
  label_ids?: string[];
  planned_date?: string | null;
  end_date?: string | null;
  notes?: string | null;
  approval_tasks?: string | null;
  reviewer_ids?: string[];
  /** 担当者 (null / 自分なら申請者が動く) */
  assignee_id?: string | null;
  alternatives?: AlternativeDraft[];
}

const emptyAlternative = (): AlternativeDraft => ({ name: '', price: '', url: '', notes: '' });

export default function RequestForm({
  requestId,
  attachments = [],
  defaults,
  members,
  labels,
  types,
  selfId,
  currency,
  canSubmit = true,
  polish = null,
  proposal = null,
}: {
  /** 直す稟議の ID。なければ新しく作る */
  requestId?: string;
  /** 添付済みの資料 (編集のとき) */
  attachments?: Attachment[];
  defaults?: RequestDraft;
  /** Reviewer・担当者の候補 (同じ家族のメンバー) */
  members: Member[];
  /** グループのラベル (付けるものを選ぶ) */
  labels: Label[];
  /** 選べる種類 (表示中の種類と、編集中の稟議に付いている種類) */
  types: RequestType[];
  selfId: string;
  currency: string;
  /** false なら「申請する」ボタンを出さない (申請/確認の稟議を直すとき) */
  canSubmit?: boolean;
  /** 「AI からヒントをもらう」の今月の回数。null なら出さない (サーバーで使えないか、この人が使えない。README 8.9 節) */
  polish?: PolishQuota | null;
  /** 下書きに残っている AI の案 */
  proposal?: AiProposal | null;
}) {
  const [alternatives, setAlternatives] = useState<AlternativeDraft[]>(defaults?.alternatives ?? []);
  const [reviewers, setReviewers] = useState<string[]>(defaults?.reviewer_ids ?? []);
  // 担当者。'' は「自分 (申請者) が動く」
  const [assignee, setAssignee] = useState<string>(
    defaults?.assignee_id && defaults.assignee_id !== selfId && members.some((m) => m.id === defaults.assignee_id)
      ? defaults.assignee_id
      : '',
  );
  const [typeId, setTypeId] = useState<string>(defaults?.type_id ?? types[0]?.id ?? '');
  const [labelIds, setLabelIds] = useState<string[]>(defaults?.label_ids ?? []);
  // 理由・「承認したらしてほしいこと」・メモは Markdown で書ける
  const [reasonText, setReasonText] = useState(defaults?.reason ?? '');
  const [tasksText, setTasksText] = useState(defaults?.approval_tasks ?? '');
  const [notesText, setNotesText] = useState(defaults?.notes ?? '');
  const type = types.find((x) => x.id === typeId) ?? types[0];
  // 入力項目や完了の表現は、種類の型で決まる
  const kind = type?.base ?? 'purchase';
  const t = KIND_TEXT[kind];
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  // 保存した稟議の ID。添付や申請で失敗したあとに押し直しても、下書きが重ならないようにする
  const savedId = useRef<string | null>(requestId ?? null);
  // 選んだ資料。保存のときに、稟議を保存してから送る
  const [files, setFiles] = useState<File[]>([]);
  const addFiles = (picked: File[]) => {
    const big = picked.filter((f) => f.size > MAX_FILE_BYTES);
    setFiles((p) => [...p, ...picked.filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES)]);
    setFileError(big.length > 0 ? `10MB を超えるファイルは添付できません: ${big.map((f) => f.name).join('、')}` : null);
  };
  const [fileError, setFileError] = useState<string | null>(null);
  const candidates = members.filter((m) => m.id !== selfId && m.can_review);

  const setAlt = (i: number, patch: Partial<AlternativeDraft>) =>
    setAlternatives((prev) => prev.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const toggleReviewer = (id: string) =>
    setReviewers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const formRef = useRef<HTMLFormElement>(null);
  // 「AI からヒントをもらう」に渡す、入力中の内容
  const collectForPolish = () => {
    const fd = new FormData(formRef.current ?? undefined);
    const text = (name: string) => String(fd.get(name) ?? '').trim();
    const orNull = (name: string) => text(name) || null;
    const price = text('price');
    return {
      kind,
      type_name: type?.name ?? null,
      title: text('title'),
      reason: reasonText,
      notes: notesText,
      approval_tasks: tasksText,
      product_name: orNull('product_name'),
      seller: orNull('seller'),
      price: price === '' ? null : Number(price),
      product_url: orNull('product_url'),
      planned_date: orNull('planned_date'),
      end_date: orNull('end_date'),
      alternatives: alternatives
        .filter((a) => a.name.trim())
        .map((a) => ({ name: a.name, price: a.price === '' ? null : Number(a.price), url: a.url || null, notes: a.notes || null })),
    };
  };
  // AI の案から選んだ内容を入力欄に入れる (保存はしない)
  const adoptPolish = ({ texts, alternatives: alts }: PolishAdoption) => {
    // タイトル・商品などは入力欄に直接入れる (フォームの値で送る欄)
    for (const name of ['title', 'product_name', 'seller', 'price', 'product_url'] as const) {
      const v = texts[name];
      const input = formRef.current?.elements.namedItem(name);
      if (v !== undefined && input instanceof HTMLInputElement) input.value = v;
    }
    if (texts.reason !== undefined) setReasonText(texts.reason);
    if (texts.notes !== undefined) setNotesText(texts.notes);
    if (texts.approval_tasks !== undefined) setTasksText(texts.approval_tasks);
    // 比較は AI の案の一覧 (今の比較の空欄を埋め、候補を足したもの) に置き換える
    if (alts) {
      setAlternatives(
        alts.slice(0, 20).map((x) => ({ name: x.name, price: x.price == null ? '' : String(x.price), url: x.url ?? '', notes: x.notes })),
      );
    }
  };
  const polishState = usePolish(collectForPolish, polish, () => savedId.current, proposal);
  // AI の提案が残っているときは、対応したかを確かめてからレビューを依頼する
  const proposalDialog = useRef<HTMLDialogElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const proposalChecked = useRef(false);
  // AI が挙げた「書き足すと良いこと」を、欄の名前の横に出す (README 8.9 節)
  const hint = (field: PolishHintField, label: string) => (
    <PolishHintIcon hints={polishState.hints} fields={[field]} label={label} />
  );

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const fd = new FormData(e.currentTarget);
        fd.set('intent', submitter?.value ?? 'save');
        if (submitter?.value === 'submit') {
          // 申請に足りない項目があれば、保存する前に伝える (下書きだけ作られてエラーになるのを防ぐ)
          const missing = submitMissing(t, {
            reviewers: reviewers.length,
            reason: String(fd.get('reason') ?? ''),
            seller: String(fd.get('seller') ?? ''),
            product: String(fd.get('product_name') ?? ''),
          });
          if (missing.length > 0) {
            setError(`レビューを依頼するには、次を入力してください: ${missing.join('、')}`);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }
          if (polishState.proposal && !proposalChecked.current) {
            proposalDialog.current?.showModal();
            return;
          }
        }
        proposalChecked.current = false;
        if (polishState.proposalId) fd.set('proposal_id', polishState.proposalId);
        fd.set(
          'alternatives_json',
          JSON.stringify(
            alternatives
              .filter((a) => a.name.trim())
              .map((a) => ({
                name: a.name,
                price: a.price === '' ? null : Number(a.price),
                url: a.url || null,
                notes: a.notes || null,
              })),
          ),
        );
        fd.delete('reviewer_ids');
        reviewers.forEach((id) => fd.append('reviewer_ids', id));
        fd.delete('label_ids');
        labelIds.forEach((id) => fd.append('label_ids', id));
        setError(null);
        start(async () => {
          const fail = (message: string) => {
            setError(message);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          };
          const saved = await saveRequestAction(savedId.current, fd);
          if (saved.error || !saved.id) return fail(saved.error ?? '保存できませんでした');
          savedId.current = saved.id;
          // 1 つずつ送る (サーバーアクションの本文の上限のため)。送れたものは一覧から外す
          for (const file of files) {
            const body = new FormData();
            body.append('file', file, file.name);
            let message: string | undefined;
            try {
              message = (await uploadAttachmentAction(saved.id, 'evidence', body)).error;
            } catch {
              message = '通信に失敗しました';
            }
            if (message) return fail(`内容は保存しましたが、「${file.name}」を添付できませんでした: ${message}`);
            setFiles((p) => p.filter((x) => x !== file));
          }
          if (submitter?.value === 'submit') {
            const r = await requestActionAction(saved.id, 'submit');
            if (r.error) return fail(`下書きは保存しましたが、レビューを依頼できませんでした: ${r.error}`);
          }
          router.push(`/requests/${saved.id}`);
        });
      }}
    >
      {error && <div className="error" role="alert">{error}</div>}
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="parent_id" value={defaults?.parent_id ?? ''} />

      <div className="box">
        <div className="box-head"><h2>稟議の種類</h2></div>
        <div className="box-body">
          <div className="chips" role="radiogroup" aria-label="稟議の種類">
            {types.map((x) => (
              <label key={x.id} className={`chip${typeId === x.id ? ' chip-on' : ''}`}>
                <input
                  type="radio"
                  name="type_id"
                  value={x.id}
                  checked={typeId === x.id}
                  onChange={() => setTypeId(x.id)}
                />
                {x.name}
              </label>
            ))}
          </div>
        </div>
      </div>

      <div className="box">
        <div className="box-head"><h2>{type ? type.name : t.what}{hint('other', 'この稟議')}</h2></div>
        <div className="box-body">
          <div className="row">
            <label htmlFor="title">タイトル<span className="req">*</span>{hint('title', 'タイトル')}</label>
            <input id="title" name="title" required maxLength={200} defaultValue={defaults?.title ?? ''} placeholder={t.titleExample} />
          </div>
          <div className="form-grid">
            <div className="row">
              <label htmlFor="price">{t.price}<span className="req">*</span><span className="hint">{currency === 'JPY' ? '円' : currency}</span>{hint('price', t.price)}</label>
              <input id="price" name="price" type="number" min={0} step={1} required defaultValue={defaults?.price ?? ''} placeholder="128000" />
            </div>
            <div className="row">
              <label htmlFor="seller">{t.seller}{t.sellerRequired && <span className="req">*</span>}{hint('seller', t.seller)}</label>
              <input id="seller" name="seller" defaultValue={defaults?.seller ?? ''} placeholder={t.sellerExample} />
            </div>
          </div>
          <div className="form-grid">
            <div className="row">
              <label htmlFor="product_name">{t.product}{t.productRequired && <span className="req">*</span>}{hint('product_name', t.product)}</label>
              <input id="product_name" name="product_name" defaultValue={defaults?.product_name ?? ''} placeholder={t.productExample} />
            </div>
            <div className="row">
              <label htmlFor="product_url">{t.productUrl}{hint('product_url', t.productUrl)}</label>
              <input id="product_url" name="product_url" type="url" pattern="https?://.+" defaultValue={defaults?.product_url ?? ''} placeholder="https://..." />
            </div>
          </div>
          <div className="row">
            <span className="label-like">ラベル<span className="hint">いくつでも</span></span>
            <div className="chips" role="group" aria-label="ラベル">
              {labels.length === 0 && <span className="muted small">ラベルがありません (設定画面で追加できます)</span>}
              {labels.map((l) => {
                const on = labelIds.includes(l.id);
                return (
                  <label key={l.id} className={`chip label-choice${on ? ' chip-on' : ''}`} title={l.description || undefined}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setLabelIds((c) => (on ? c.filter((x) => x !== l.id) : [...c, l.id]))}
                    />
                    <LabelChip label={l} />
                  </label>
                );
              })}
            </div>
          </div>
          <div className="form-grid">
            <div className="row">
              <label htmlFor="planned_date">{t.date}{hint('planned_date', t.date)}</label>
              <input id="planned_date" name="planned_date" type="date" defaultValue={defaults?.planned_date ?? ''} />
            </div>
            {t.hasEndDate && (
              <div className="row">
                <label htmlFor="end_date">帰る日<span className="hint">日帰りなら空欄</span></label>
                <input id="end_date" name="end_date" type="date" defaultValue={defaults?.end_date ?? ''} />
              </div>
            )}
          </div>
        </div>
      </div>

      <MarkdownField
        name="reason"
        label={t.reason}
        heading={<>{t.reason}<span className="req">*</span>{hint('reason', t.reason)}</>}
        rows={6}
        value={reasonText}
        onChange={setReasonText}
        placeholder={t.reasonPlaceholder}
        hint={t.reasonHint}
      />

      <div className="box">
        <div className="box-head">
          <h2>{t.alternatives}{hint('alternatives', t.alternatives)}</h2>
          <button type="button" className="btn-sm" onClick={() => setAlternatives((p) => [...p, emptyAlternative()])}>
            追加
          </button>
        </div>
        <div className="box-body">
          {alternatives.length === 0 && <p className="muted" style={{ margin: 0 }}>まだありません。他の候補と比べると説得力が増します。</p>}
          {alternatives.map((a, i) => (
            <div key={i} className="form-grid" style={{ alignItems: 'end', borderTop: i ? '1px solid var(--border-muted)' : 0, paddingTop: i ? 12 : 0 }}>
              <div className="row">
                <label>{t.altName}</label>
                <input value={a.name} onChange={(e) => setAlt(i, { name: e.target.value })} placeholder={t.altExample} />
              </div>
              <div className="row">
                <label>{t.priceShort}</label>
                <input type="number" min={0} value={a.price} onChange={(e) => setAlt(i, { price: e.target.value })} />
              </div>
              <div className="row">
                <label>URL</label>
                <input type="url" pattern="https?://.+" value={a.url} onChange={(e) => setAlt(i, { url: e.target.value })} placeholder="https://..." />
              </div>
              <div className="row">
                <label>メモ</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input value={a.notes} onChange={(e) => setAlt(i, { notes: e.target.value })} />
                  <button type="button" className="btn-danger btn-sm" aria-label={`比較商品${i + 1}を削除`} onClick={() => setAlternatives((p) => p.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="box">
        <div className="box-head"><h2>レビュアー<span className="req">*</span> <span className="ja">確認・承認してもらうメンバー</span></h2></div>
        <div className="box-body">
          {candidates.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              レビューできるメンバーがまだいません。<a href="/settings">設定</a>からメンバーを招待してください。
            </p>
          ) : (
            <div className="chips">
              {candidates.map((m) => (
                <label key={m.id} className={`chip${reviewers.includes(m.id) ? ' chip-on' : ''}`}>
                  <input type="checkbox" checked={reviewers.includes(m.id)} onChange={() => toggleReviewer(m.id)} />
                  {m.name}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="box">
        <div className="box-head"><h2>担当者 <span className="ja">マージされたら動く人</span></h2></div>
        <div className="box-body">
          <div className="chips" role="radiogroup" aria-label="担当者">
            <label className={`chip${assignee === '' ? ' chip-on' : ''}`}>
              <input type="radio" name="assignee_id" value="" checked={assignee === ''} onChange={() => setAssignee('')} />
              自分 (申請者)
            </label>
            {members.filter((m) => m.id !== selfId).map((m) => (
              <label key={m.id} className={`chip${assignee === m.id ? ' chip-on' : ''}`}>
                <input type="radio" name="assignee_id" value={m.id} checked={assignee === m.id} onChange={() => setAssignee(m.id)} />
                {m.name}
              </label>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 8, marginBottom: 0 }}>
            マージされたら担当者の番になり、担当者が{t.actVerb}・「{t.markDone}」をします。あとからサイドバーで変えられます。
          </p>
        </div>
      </div>

      <MarkdownField
        name="approval_tasks"
        label="承認したらしてほしいこと"
        heading={<>承認したらしてほしいこと <span className="ja">任意</span>{hint('approval_tasks', '承認したらしてほしいこと')}</>}
        rows={3}
        value={tasksText}
        onChange={setTasksText}
        placeholder="例: 承認したら、家族のカレンダーに予定を入れてください"
        hint="レビュアーにお願いしたいことを書くと、承認するときに表示されます。承認されたあとで済んでいなければ、稟議を再オープンしてもう一度レビューしてもらえます。"
      />

      <MarkdownField
        name="notes"
        label="メモ"
        heading={<>メモ <span className="ja">任意</span>{hint('notes', 'メモ')}</>}
        rows={3}
        value={notesText}
        onChange={setNotesText}
        hint="資料 (見積書・スクリーンショット・PDF) は、下の「資料」で添付できます。"
      />

      <div className="box">
        <div className="box-head"><h2>資料 <span className="ja">任意</span></h2></div>
        <div className="box-body">
          {requestId && attachments.length > 0 && <Attachments files={attachments} requestId={requestId} canDelete />}
          {files.length > 0 && (
            <ul className="picked-files" aria-label="保存すると添付するファイル">
              {files.map((f, i) => (
                <li key={i}>
                  <span>{f.name}<span className="muted"> · {Math.max(1, Math.round(f.size / 1024))} KB · 保存すると添付します</span></span>
                  <button
                    type="button"
                    className="btn-sm"
                    aria-label={`${f.name} を外す`}
                    disabled={pending}
                    onClick={() => setFiles((p) => p.filter((x) => x !== f))}
                  >
                    外す
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="upload">
            <input
              type="file"
              multiple
              aria-label="添付する資料"
              accept={ACCEPT}
              disabled={pending}
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                // 同じファイルを選び直せるように空にする
                e.target.value = '';
              }}
            />
            <span className="muted small">JPG・PNG・WEBP・HEIC・PDF / 1 つ最大10MB・いくつでも</span>
          </div>
          {fileError && <div className="error" role="alert" style={{ marginTop: 8 }}>{fileError}</div>}
        </div>
      </div>

      {(polish || polishState.proposal) && (
        <PolishReview
          polish={polishState}
          onAdopt={adoptPolish}
          currency={currency}
          labels={{ reason: t.reason, product: t.product, seller: t.seller, price: t.price, productUrl: t.productUrl, alternatives: t.alternatives, date: t.date }}
        />
      )}

      <div className="actions" style={{ justifyContent: 'flex-end' }}>
        {canSubmit && reviewers.length === 0 && (
          <span className="muted small">レビューを依頼するには、レビュアーを1人以上選んでください</span>
        )}
        {polish && <PolishButton polish={polishState} />}
        <button type="submit" value="save" disabled={pending}>{canSubmit ? 'コミット(下書き保存)' : 'コミット(変更を保存)'}</button>
        {canSubmit && (
          <button ref={submitButton} type="submit" value="submit" className="btn-primary" disabled={pending}>
            {pending ? '保存中…' : 'プッシュ&プルリクエスト(レビュー依頼)'}
          </button>
        )}
      </div>
      {canSubmit && (
        <ProposalDialog
          ref={proposalDialog}
          disabled={pending}
          onOk={() => {
            proposalChecked.current = true;
            formRef.current?.requestSubmit(submitButton.current);
          }}
        />
      )}
    </form>
  );
}

/** Markdown で書ける入力欄。「書く / プレビュー」を切り替える (入力欄は隠すだけなので、値はフォームで送られる) */
function MarkdownField({
  name,
  label,
  heading,
  rows,
  value,
  onChange,
  placeholder,
  hint,
}: {
  name: string;
  label: string;
  heading: React.ReactNode;
  rows: number;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint: React.ReactNode;
}) {
  const [preview, setPreview] = useState(false);
  return (
    <div className="box">
      <div className="box-head">
        <h2>{heading}</h2>
        <nav className="md-tabs" aria-label={`${label}の表示`}>
          <button type="button" className={preview ? '' : 'on'} aria-pressed={!preview} onClick={() => setPreview(false)}>書く</button>
          <button type="button" className={preview ? 'on' : ''} aria-pressed={preview} onClick={() => setPreview(true)}>プレビュー</button>
        </nav>
      </div>
      <div className="box-body">
        <div className="row" style={{ marginBottom: 8 }}>
          <label htmlFor={name} className="sr-only">{label}</label>
          <textarea
            id={name}
            name={name}
            rows={rows}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            hidden={preview}
          />
          {preview && (
            <div className="md-preview">
              {value.trim() ? <Markdown>{value}</Markdown> : <span className="muted">プレビューする内容がありません。</span>}
            </div>
          )}
        </div>
        <p className="muted small">
          {hint}
          <br />
          Markdown が使えます（見出し <code>## </code>・箇条書き <code>- </code>・太字 <code>**太字**</code>・リンク <code>[文字](https://…)</code> など）。
        </p>
      </div>
    </div>
  );
}
