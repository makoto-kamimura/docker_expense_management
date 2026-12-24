import { redirect } from 'next/navigation';
import { apiFetch, getRequestOr404, polishQuota } from '@/lib/api';
import { requireUser } from '@/lib/session';
import RequestForm from '@/components/RequestForm';
import { draftFromDetail } from '@/lib/request-draft';
import type { Label, Member, RequestType } from '@/lib/types';

export default async function EditRequestPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const user = await requireUser();
  const [d, members, labels, allTypes, polish] = await Promise.all([
    getRequestOr404(params.id),
    apiFetch<Member[]>('/family/members'),
    apiFetch<Label[]>('/labels'),
    apiFetch<RequestType[]>('/request-types'),
    polishQuota(),
  ]);
  if (!d.permissions.can_edit) redirect(`/requests/${params.id}`);
  const r = d.request;
  // 非表示にした種類は、この稟議に付いているときだけ選べる
  const types = allTypes.filter((x) => !x.hidden || x.id === r.type_id);

  return (
    <div style={{ maxWidth: 860 }}>
      <h1>稟議の編集</h1>
      {r.status === 'submitted' && (
        <div className="notice">レビュー中の稟議です。保存すると、変更履歴に残り、レビュアーに知らせます。</div>
      )}
      <RequestForm
        requestId={r.id}
        attachments={d.attachments.filter((a) => a.kind === 'evidence')}
        members={members}
        labels={labels}
        types={types}
        selfId={user.id}
        currency={r.currency}
        defaults={draftFromDetail(d)}
        canSubmit={r.status === 'draft'}
        polish={r.status === 'draft' ? polish : null}
        proposal={d.proposal}
      />
    </div>
  );
}
