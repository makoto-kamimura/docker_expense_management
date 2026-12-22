import Link from 'next/link';
import { apiFetch, getRequestOr404, polishAllowed } from '@/lib/api';
import { requireUser } from '@/lib/session';
import { saveRequestAction } from '@/lib/actions';
import RequestForm, { type RequestDraft } from '@/components/RequestForm';
import { draftFromDetail } from '@/lib/request-draft';
import { KINDS, type Label, type Member, type RequestKind, type RequestType } from '@/lib/types';

export default async function NewRequestPage(props: { searchParams: Promise<{ type?: string; kind?: string; copy?: string }> }) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  if (!user.can_request) {
    return <div className="notice">グループの管理者から稟議を作成する権限が付与されていません。</div>;
  }
  // 複製 (?copy=)。分岐 (?parent=) は一旦やめたので読まない (README D43)
  const copyId = searchParams.copy;
  const [members, labels, allTypes, source, polish] = await Promise.all([
    apiFetch<Member[]>('/family/members'),
    apiFetch<Label[]>('/labels'),
    apiFetch<RequestType[]>('/request-types'),
    copyId ? getRequestOr404(copyId) : Promise.resolve(null),
    polishAllowed(),
  ]);
  const types = allTypes.filter((x) => !x.hidden);
  // 種類の指定 (?type=) がなければ、型の指定 (?kind=) の最初の種類にする。
  // 複製では元の種類 (非表示になっていれば同じ型の最初の種類) にする
  const kind: RequestKind = source
    ? source.request.kind
    : KINDS.includes(searchParams.kind as RequestKind)
      ? (searchParams.kind as RequestKind)
      : 'purchase';
  const wanted = source ? source.request.type_id : searchParams.type;
  const typeId = (types.find((x) => x.id === wanted) ?? types.find((x) => x.base === kind) ?? types[0])?.id;

  // 初期値: 複製なら元の稟議の内容 (タイトルに「（複製）」)。レビュアーから自分を除く
  const base: RequestDraft = source ? { ...draftFromDetail(source), title: `${source.request.title}（複製）` } : {};
  const reviewerIds = source?.reviewers.map((x) => x.id).filter((id) => id !== user.id) ?? [];
  const defaults: RequestDraft = { ...base, type_id: typeId, reviewer_ids: reviewerIds };

  return (
    <div style={{ maxWidth: 860 }}>
      <h1>{source ? '稟議を複製' : '＋ 新規'}</h1>
      {source && (
        <div className="notice">
          <Link href={`/requests/${source.request.id}`}>「{source.request.title}」#{source.request.id.slice(0, 7)}</Link>{' '}
          の内容をコピーして、新しい下書きを作ります。コメント・添付・履歴・購入の記録はコピーしません。
        </div>
      )}
      <RequestForm
        action={saveRequestAction.bind(null, null)}
        members={members}
        labels={labels}
        types={types}
        selfId={user.id}
        currency={user.family.currency}
        defaults={defaults}
        polish={polish}
      />
    </div>
  );
}
