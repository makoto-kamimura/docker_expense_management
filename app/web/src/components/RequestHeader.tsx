import { money, timeAgo } from '@/lib/format';
import type { RequestDetail } from '@/lib/types';
import StatusBadge from './StatusBadge';

/** 稟議の見出し (タイトル・状態・申請者とレビュアー・金額)。詳細と履歴で共通 */
export default function RequestHeader({ d }: { d: RequestDetail }) {
  const { request: r } = d;
  const reviewerNames = d.reviewers.map((x) => x.name).join('、');
  return (
      <div className="detail-head">
        <h1>
          {r.title} <span className="num">#{r.id.slice(0, 7)}</span>
        </h1>
        <div className="detail-sub">
          <StatusBadge status={r.status} myTurn={d.my_turn} />
          <span>
            <strong>{d.requester.name}</strong> が
            {reviewerNames ? <> <strong>{reviewerNames}</strong> にレビューを依頼</> : ' 作成'}
            {r.submitted_at ? `（${timeAgo(r.submitted_at)}）` : `（${timeAgo(r.created_at)}）`}
          </span>
          <span className="price" style={{ marginLeft: 'auto', color: 'var(--fg)' }}>{money(r.price, r.currency)}</span>
        </div>
      </div>

  );
}
