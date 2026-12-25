'use client';
import { useRef, useState, useTransition } from 'react';
import { KIND_TEXT, type RequestKind } from '@/lib/types';

/** アップロードの上限 (API の MAX_BYTES と同じ 10MB) */
const MAX_BYTES = 10 * 1024 * 1024;

export default function PurchaseForm({
  action,
  uploadReceipt,
  defaultPrice,
  defaultUrl,
  currency,
  kind,
}: {
  action: (fd: FormData) => Promise<{ error?: string }>;
  uploadReceipt: (fd: FormData) => Promise<{ error?: string }>;
  defaultPrice: number;
  defaultUrl: string;
  currency: string;
  kind: RequestKind;
}) {
  const t = KIND_TEXT[kind];
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [progress, setProgress] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 添付に失敗したファイルと、まだ送っていないファイルを選んだままにする
  const keepFiles = (rest: File[]) => {
    if (!fileRef.current) return;
    const dt = new DataTransfer();
    rest.forEach((f) => dt.items.add(f));
    fileRef.current.files = dt.files;
  };
  // 日本時間の今日 (開いたとき)
  const [today] = useState(() => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10));

  return (
    <form
      className="box"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const files = fd.getAll('receipt_files').filter((f): f is File => f instanceof File && f.size > 0);
        fd.delete('receipt_files');
        setError(null);
        const tooLarge = files.find((f) => f.size > MAX_BYTES);
        if (tooLarge) {
          setError(`「${tooLarge.name}」が大きすぎます (最大10MB)`);
          return;
        }
        start(async () => {
          // 選んだファイルを先に添付する。失敗したら購入済みにはせず、残りのファイルを選んだままにする
          for (let i = 0; i < files.length; i++) {
            setProgress(`${t.receipt}を添付中… (${i + 1}/${files.length})`);
            const one = new FormData();
            one.append('file', files[i], files[i].name);
            const r = await uploadReceipt(one).catch((err: Error) => ({ error: err.message }));
            if (r?.error) {
              keepFiles(files.slice(i));
              setProgress(null);
              setError(`「${files[i].name}」を添付できませんでした: ${r.error}`);
              return;
            }
          }
          // 添付済みのファイルは上の一覧に出るので、やり直しで二重に送らないよう選択を外す
          if (fileRef.current) fileRef.current.value = '';
          setProgress(null);
          const r = await action(fd);
          if (r?.error) setError(r.error);
        });
      }}
    >
      <div className="box-head"><h2>{t.record}</h2></div>
      <div className="box-body">
        {error && <div className="error">{error}</div>}
        <div className="form-grid">
          <div className="row">
            <label htmlFor="actual_price">{t.actualPrice}<span className="req">*</span><span className="hint">{currency === 'JPY' ? '円' : currency}</span></label>
            <input id="actual_price" name="actual_price" type="number" min={0} required defaultValue={defaultPrice} />
          </div>
          <div className="row">
            <label htmlFor="purchase_date">{t.doneDate}<span className="req">*</span></label>
            <input id="purchase_date" name="purchase_date" type="date" required defaultValue={today} />
          </div>
        </div>
        <div className="form-grid">
          <div className="row">
            <label htmlFor="order_number">{t.orderNo}</label>
            <input id="order_number" name="order_number" />
          </div>
          <div className="row">
            <label htmlFor="final_product_url">{t.finalUrl}</label>
            <input id="final_product_url" name="final_product_url" type="url" pattern="https?://.+" defaultValue={defaultUrl} />
          </div>
        </div>
        <div className="row">
          <label htmlFor="receipt_files">{t.receipt}<span className="hint">任意 · JPG・PNG・WEBP・HEIC・PDF / 1ファイル最大10MB</span></label>
          <input
            ref={fileRef}
            id="receipt_files"
            name="receipt_files"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf"
          />
        </div>
        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button type="submit" className="btn-blue" disabled={pending}>{pending ? (progress ?? '保存中…') : t.markDone}</button>
        </div>
      </div>
    </form>
  );
}
