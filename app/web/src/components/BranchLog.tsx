import Link from 'next/link';
import { dayKey, money } from '@/lib/format';
import { STATUS_GROUP, statusLabel, type RequestDetail, type RequestRef } from '@/lib/types';
import Octicon from './Octicon';

function Row({ r, name }: { r: RequestRef; name: string }) {
  return (
    <li className={`icon-${STATUS_GROUP[r.status]}`}>
      <div className="muted">{name} · {dayKey(r.created_at)}</div>
      <Link href={`/requests/${r.id}`}>{r.title}</Link>
      <div className="muted">
        {statusLabel(r.status)} · {money(r.actual_price ?? r.price, r.currency)}
      </div>
    </li>
  );
}

/** 前回・次回とのつながり (README 8.4 節)。git log のように、新しいものを上にして線でつなぐ。つながりがなければ出さない */
export default function BranchLog({ d }: { d: RequestDetail }) {
  if (!d.parent && d.children.length === 0) return null;
  return (
    <div className="side-section">
      <h3><Octicon name="branch" size={12} /> 前回とのつながり</h3>
      <ol className="branch-log">
        {[...d.children].reverse().map((c) => <Row key={c.id} r={c} name="次回" />)}
        <li className={`branch-log-here icon-${STATUS_GROUP[d.request.status]}`}><strong>この稟議</strong></li>
        {d.parent && <Row r={d.parent} name="前回" />}
      </ol>
    </div>
  );
}
