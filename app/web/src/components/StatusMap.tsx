'use client';
import { useEffect, useRef } from 'react';
import { nextStatuses, type PurchaseRequest } from '@/lib/types';
import { NarrowDiagram, WideDiagram, type FlowFocus } from './FlowDiagram';
import StatusBadge from './StatusBadge';

/** 図をたたんだか (この端末のブラウザに残す。詳細を開くたびに広がらないように) */
const FOLD_KEY = 'ringi-status-map-folded';

/**
 * 稟議の詳細に出す「稟議の流れ」の図。今の状態に「今ここ」を付け、次に移れる状態と道だけを濃く、ほかを薄く描く。
 * 見出しを押すとたためる。
 */
export default function StatusMap({ r }: { r: Pick<PurchaseRequest, 'status' | 'approval_tasks'> }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const hasTasks = !!r.approval_tasks?.trim();
  const focus: FlowFocus = { current: r.status, next: nextStatuses(r.status, hasTasks) };

  useEffect(() => {
    try {
      if (localStorage.getItem(FOLD_KEY) === '1' && ref.current) ref.current.open = false;
    } catch {
      // 読めなければ広げたまま
    }
  }, []);

  const onToggle = () => {
    try {
      if (ref.current?.open) localStorage.removeItem(FOLD_KEY);
      else localStorage.setItem(FOLD_KEY, '1');
    } catch {
      // 保存できなくても表示には影響しない
    }
  };

  return (
    <details ref={ref} className="box status-map" open onToggle={onToggle}>
      <summary className="status-map-head">
        <span className="status-map-title">稟議の流れ</span>
        <span className="status-map-now">
          <span className="muted">今は</span>
          <StatusBadge status={r.status} small />
          {focus.next.length > 0 ? (
            <>
              <span className="muted">次は</span>
              {focus.next.map((s) => <StatusBadge key={s} status={s} small />)}
            </>
          ) : (
            <span className="muted">ここで終わりです</span>
          )}
        </span>
      </summary>
      <div className="status-map-body">
        <WideDiagram focus={focus} className="status-map-wide" />
        <NarrowDiagram focus={focus} className="status-map-narrow" />
      </div>
    </details>
  );
}
