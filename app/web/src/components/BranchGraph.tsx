import Link from 'next/link';
import { layoutGraph, type GraphBranch, type LaidBranch } from '@/lib/graph';
import { fmtDateTime } from '@/lib/format';
import { STATUS_GROUP, statusLabel, type StatusGroup } from '@/lib/types';
import Octicon from './Octicon';

/** 枝の色は、流れの図の状態と同じ */
const COLOR: Record<StatusGroup, string> = {
  draft: 'var(--neutral)',
  open: 'var(--open)',
  approved: 'var(--accent-emphasis)',
  merged: 'var(--done)',
  done: 'var(--complete)',
  closed: 'var(--closed)',
};

const ROW = 22;
const LANE = 14;
const x = (lane: number) => 9 + lane * LANE;
const y = (row: number) => ROW / 2 + row * ROW;

/** 幹に戻ったときの印の色 (完了は濃い紫・見送りは赤・マージは紫) */
const endColor = (b: LaidBranch) => COLOR[b.end === 'done' ? 'done' : b.end === 'closed' ? 'closed' : 'merged'];

function Lines({ b }: { b: LaidBranch }) {
  const c = COLOR[STATUS_GROUP[b.branch.status]];
  const ys = y(b.startRow);
  const xl = x(b.lane);
  // 枝の線の上の端: 進行中は「今」まで、幹に戻るものは戻る曲線の手前まで、見送りは ✕ まで
  const top = b.end === 'open' ? y(0) : b.merged ? y(b.endRow) + ROW / 2 : y(b.endRow);
  const draft = b.branch.status === 'draft';
  // 枝の根元: 引き継いだものは前回が終わった点、ほかは作った行の少し下。引き継いだものは、根元から最初の点までも伸ばす
  const yb = b.baseRow === null ? ys + ROW * 0.7 : y(b.baseRow);
  const yj = b.baseRow === null ? ys : yb - ROW * 0.7;
  return (
    <g>
      {/* 枝分かれ: 根元の列から、枝の列へ */}
      <path
        d={`M${x(b.from)} ${yb} C${x(b.from)} ${yb - ROW * 0.5} ${xl} ${yb - ROW * 0.2} ${xl} ${yj}`}
        fill="none"
        stroke={c}
        strokeWidth={2}
      />
      {yj > ys && <line x1={xl} y1={yj} x2={xl} y2={ys} stroke={c} strokeWidth={2} />}
      <line x1={xl} y1={ys} x2={xl} y2={top} stroke={c} strokeWidth={2} strokeDasharray={draft ? '3 3' : undefined} />
      {b.merged && (
        // 幹に戻る
        <path
          d={`M${xl} ${top} C${xl} ${top - ROW * 0.4} ${x(0)} ${y(b.endRow) + ROW * 0.3} ${x(0)} ${y(b.endRow)}`}
          fill="none"
          stroke={c}
          strokeWidth={2}
        />
      )}
    </g>
  );
}

function Dots({ b }: { b: LaidBranch }) {
  const c = COLOR[STATUS_GROUP[b.branch.status]];
  const xl = x(b.lane);
  return (
    <g>
      <circle cx={xl} cy={y(b.startRow)} r={3.5} fill={c} />
      {b.end === 'open' && <circle cx={xl} cy={y(0)} r={5} fill="var(--bg)" stroke={c} strokeWidth={2.5} />}
      {b.merged && <circle cx={x(0)} cy={y(b.endRow)} r={4.5} fill={endColor(b)} stroke="var(--bg)" strokeWidth={1.5} />}
      {b.end === 'closed' && !b.merged && (
        <path
          d={`M${xl - 4} ${y(b.endRow) - 4} L${xl + 4} ${y(b.endRow) + 4} M${xl + 4} ${y(b.endRow) - 4} L${xl - 4} ${y(b.endRow) + 4}`}
          stroke={COLOR.closed}
          strokeWidth={2.2}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

const END_TEXT = { merged: 'マージ', done: '完了', closed: '見送り' } as const;

/**
 * 分岐のグラフ (Git のグラフ風。README 8.6 節)。グループの幹 (main) から稟議ごとに枝が出て、マージで幹に戻り、
 * 見送りで途切れる。前回から引き継いだ枝は、前回が終わった点から出る。進行中の枝は一番上の「今」まで伸び、その数を「進行中の分岐」として大きく出す。
 * 枝の色は流れの図の状態と同じで、名前を押すとその稟議を開く
 */
export default function BranchGraph({ items, className = '' }: { items: GraphBranch[]; className?: string }) {
  const g = layoutGraph(items);
  const width = x(g.lanes - 1) + 10;
  const height = g.rows.length * ROW;
  return (
    <section className={`branch-graph ${className}`} aria-label="稟議の分岐のグラフ">
      <div className="branch-graph-head">
        <span className="branch-graph-count">{g.open}</span>
        <span>
          本の分岐が進行中
          <span className="muted small"> · 最近終わった {g.finished} 本</span>
        </span>
      </div>
      <div className="branch-graph-scroll">
        <div className="branch-graph-body" style={{ minHeight: height }}>
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <line x1={x(0)} y1={y(0)} x2={x(0)} y2={height} stroke="var(--muted)" strokeWidth={2.5} />
            {g.branches.map((b) => <Lines key={b.branch.id} b={b} />)}
            <circle cx={x(0)} cy={y(0)} r={4} fill="var(--muted)" />
            {g.branches.map((b) => <Dots key={b.branch.id} b={b} />)}
          </svg>
          <ol className="branch-graph-rows" style={{ marginLeft: width + 6 }}>
            {g.rows.map((row, i) => {
              if (row.kind === 'now') {
                return (
                  <li key="now" className="branch-row branch-now" style={{ height: ROW }}>
                    <strong>今</strong>
                    <span className="muted">main</span>
                  </li>
                );
              }
              const b = row.branch.branch;
              const c = COLOR[STATUS_GROUP[b.status]];
              if (row.kind === 'fork') {
                return (
                  <li key={`f-${b.id}`} className="branch-row" style={{ height: ROW }}>
                    <Link href={`/requests/${b.id}`} title={`${b.title}（${statusLabel(b.status)}・${fmtDateTime(b.created_at)}に作成）`}>
                      {b.title}
                    </Link>
                    {b.parent_id && <span className="muted" title="前回から引き継いだ稟議"><Octicon name="branch" size={12} /></span>}
                    <span className="branch-status" style={{ color: c }}>{statusLabel(b.status)}</span>
                  </li>
                );
              }
              const end = row.branch.end as keyof typeof END_TEXT;
              return (
                <li key={`e-${b.id}-${i}`} className="branch-row branch-end muted" style={{ height: ROW }}>
                  <span style={{ color: endColor(row.branch) }}>{END_TEXT[end]}</span>
                  <span className="branch-end-title">{b.title}</span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
