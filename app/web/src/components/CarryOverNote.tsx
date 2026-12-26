import Link from 'next/link';
import type { RequestDetail } from '@/lib/types';
import Octicon from './Octicon';
import StatusBadge from './StatusBadge';

/** 引き継いで作るときの案内 (README 8.4 節)。GitHub の「base ← compare」のように、どの稟議から枝を切るかを出す */
export default function CarryOverNote({ source }: { source: RequestDetail }) {
  const r = source.request;
  return (
    <div className="notice">
      <div className="branch-from">
        <Octicon name="branch" />
        <Link className="branch-ref" href={`/requests/${r.id}`}>前回: {r.title} #{r.id.slice(0, 7)}</Link>
        <StatusBadge status={r.status} />
        <span aria-hidden="true">→</span>
        <span className="branch-ref">今回: 新しい下書き</span>
      </div>
      <p className="small" style={{ margin: '8px 0 0' }}>
        前回の内容を写し、結果と残った宿題を理由の先頭に入れました。済んだ宿題は消してください。日付・資料・コメント・完了の記録は引き継ぎません。
      </p>
    </div>
  );
}
