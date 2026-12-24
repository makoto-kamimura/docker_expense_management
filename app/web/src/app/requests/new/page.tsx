import { apiFetch, polishQuota } from '@/lib/api';
import { requireUser } from '@/lib/session';
import RequestForm from '@/components/RequestForm';
import { KINDS, type Label, type Member, type RequestKind, type RequestType } from '@/lib/types';

export default async function NewRequestPage(props: { searchParams: Promise<{ type?: string; kind?: string }> }) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  if (!user.can_request) {
    return <div className="notice">グループの管理者から稟議を作成する権限が付与されていません。</div>;
  }
  const [members, labels, allTypes, polish] = await Promise.all([
    apiFetch<Member[]>('/family/members'),
    apiFetch<Label[]>('/labels'),
    apiFetch<RequestType[]>('/request-types'),
    polishQuota(),
  ]);
  const types = allTypes.filter((x) => !x.hidden);
  // 種類の指定 (?type=) がなければ、型の指定 (?kind=) の最初の種類にする
  const kind: RequestKind = KINDS.includes(searchParams.kind as RequestKind) ? (searchParams.kind as RequestKind) : 'purchase';
  const typeId = (types.find((x) => x.id === searchParams.type) ?? types.find((x) => x.base === kind) ?? types[0])?.id;

  return (
    <div style={{ maxWidth: 860 }}>
      <h1>＋ 新規</h1>
      <RequestForm
        members={members}
        labels={labels}
        types={types}
        selfId={user.id}
        currency={user.family.currency}
        defaults={{ type_id: typeId }}
        polish={polish}
      />
    </div>
  );
}
