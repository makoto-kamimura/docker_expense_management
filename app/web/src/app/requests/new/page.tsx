import { apiFetch, getRequestOr404, polishQuota } from '@/lib/api';
import { requireUser } from '@/lib/session';
import RequestForm from '@/components/RequestForm';
import CarryOverNote from '@/components/CarryOverNote';
import { carryOver } from '@/lib/carry-over';
import { draftFromDetail } from '@/lib/request-draft';
import { KINDS, type Label, type Member, type RequestKind, type RequestType } from '@/lib/types';

export default async function NewRequestPage(props: { searchParams: Promise<{ type?: string; kind?: string; from?: string }> }) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  if (!user.can_request) {
    return <div className="notice">グループの管理者から稟議を作成する権限が付与されていません。</div>;
  }
  const [members, labels, allTypes, polish, source] = await Promise.all([
    apiFetch<Member[]>('/family/members'),
    apiFetch<Label[]>('/labels'),
    apiFetch<RequestType[]>('/request-types'),
    polishQuota(),
    // 前回から引き継ぐとき (?from=)
    searchParams.from ? getRequestOr404(searchParams.from) : Promise.resolve(null),
  ]);
  if (source && !source.permissions.can_branch) {
    return <div className="notice">引き継げるのは、結果が出た稟議（マージ・完了・見送り）だけです。</div>;
  }
  const types = allTypes.filter((x) => !x.hidden);
  // 種類の指定 (?type=) がなければ、型の指定 (?kind=) の最初の種類にする。引き継ぐときは前回の種類 (非表示なら同じ型の最初の種類)
  const kind: RequestKind = source ? source.request.kind : KINDS.includes(searchParams.kind as RequestKind) ? (searchParams.kind as RequestKind) : 'purchase';
  const typeId = (types.find((x) => x.id === (source ? source.request.type_id : searchParams.type)) ?? types.find((x) => x.base === kind) ?? types[0])?.id;

  return (
    <div style={{ maxWidth: 860 }}>
      <h1>＋ 新規</h1>
      {source && <CarryOverNote source={source} />}
      <RequestForm
        members={members}
        labels={labels}
        types={types}
        selfId={user.id}
        currency={user.family.currency}
        defaults={{ ...(source && draftFromDetail(carryOver(source, user.id, members))), type_id: typeId }}
        polish={polish}
      />
    </div>
  );
}
