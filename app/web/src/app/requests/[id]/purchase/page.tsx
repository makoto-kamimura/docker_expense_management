import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getRequestOr404 } from '@/lib/api';
import { requireUser } from '@/lib/session';
import { markPurchasedAction, uploadAttachmentAction } from '@/lib/actions';
import { money } from '@/lib/format';
import { KIND_TEXT } from '@/lib/types';
import Attachments from '@/components/Attachments';
import PurchaseForm from './purchase-form';

/** Mark as Purchased: 実際の購入情報とレシートを登録する (README.md 10.2節) */
export default async function PurchasePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  await requireUser();
  const d = await getRequestOr404(params.id);
  if (!d.permissions.can_mark_purchased) redirect(`/requests/${params.id}`);
  const r = d.request;
  const receipts = d.attachments.filter((a) => a.kind === 'receipt');
  const t = KIND_TEXT[r.kind];

  return (
    <div style={{ maxWidth: 760 }}>
      <Link href={`/requests/${r.id}`} className="small">← {r.title}</Link>
      <h1 style={{ marginTop: 8 }}>{t.markDone}</h1>
      <p className="muted">承認された{t.priceShort}: {money(r.price, r.currency)}</p>

      {receipts.length > 0 && (
        <div className="box">
          <div className="box-head"><h2>添付済みの{t.receipt}</h2><span className="counter">{receipts.length}</span></div>
          <div className="box-body">
            <Attachments files={receipts} requestId={r.id} canDelete />
          </div>
        </div>
      )}

      {/* ファイルの選択は購入情報と同じフォームに置き、「購入済みにする」で一緒に送る */}
      <PurchaseForm
        action={markPurchasedAction.bind(null, r.id)}
        uploadReceipt={uploadAttachmentAction.bind(null, r.id, 'receipt')}
        defaultPrice={r.price}
        defaultUrl={r.product_url ?? ''}
        currency={r.currency}
        kind={r.kind}
      />
    </div>
  );
}
