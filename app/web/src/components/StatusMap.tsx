import { FLOW_PHASES, currentPhase, flowSteps, phaseOfStatus } from '@/lib/format';
import { STATUS_LABEL, nextStatuses, type RequestDetail, type RequestStatus } from '@/lib/types';
import Avatar from './Avatar';
import { NarrowDiagram, WideDiagram, type FlowFocus, type FlowNav } from './FlowDiagram';
import StatusBadge, { TurnChip } from './StatusBadge';

const ALL: RequestStatus[] = ['draft', 'submitted', 'approved', 'merged', 'purchased', 'closed'];

/**
 * 稟議の詳細の「稟議の流れ」の図。今の状態に「今ここ」を付け、次に移れる状態と道だけを濃く、ほかを薄く描く。
 * 詳細は申請の内容 → 承認までのやり取り → マージ後のやり取りを 1 ページに並べるので、箱を押すとその状態が入る段へ移る。
 * 図の下には、今の段で動く人を出す
 */
export default function StatusMap({ d, meId }: { d: RequestDetail; meId: string }) {
  const r = d.request;
  const focus: FlowFocus = { current: r.status, next: nextStatuses(r.status, !!r.approval_tasks?.trim()) };
  const live = currentPhase(r);
  const steps = flowSteps(d);
  const step = steps.find((x) => x.phase === live)!;
  const index = FLOW_PHASES.indexOf(live);
  const href: FlowNav['href'] = {};
  const title: FlowNav['title'] = {};
  for (const s of ALL) {
    const ph = phaseOfStatus(s, r);
    if (!ph) continue;
    const st = steps.find((x) => x.phase === ph)!;
    href[s] = `#phase-${ph}`;
    title[s] = `${STATUS_LABEL[s]}：${FLOW_PHASES.indexOf(ph) + 1}. ${st.title}の段へ移る`;
  }
  const nav: FlowNav = { href, title };
  const mine = step.state === 'current' && d.my_turn && step.people.some((p) => p.id === meId);

  return (
    <section className="box status-map" aria-label="稟議の流れ">
      <div className="status-map-head">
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
      </div>
      <div className="status-map-body">
        <WideDiagram focus={focus} nav={nav} className="status-map-wide" />
        <NarrowDiagram focus={focus} nav={nav} className="status-map-narrow" />
      </div>
      <div className="status-map-foot">
        <span className="status-map-phase">
          {index + 1}. {step.title}
          <span className="ringi-flow-note">{step.note}</span>
          {mine && <TurnChip />}
        </span>
        <span className="ringi-flow-people">
          {step.people.length === 0 && <span className="muted">未指定</span>}
          {step.people.map((p) => (
            <span key={p.id} className="ringi-flow-person"><Avatar name={p.name} />{p.name}</span>
          ))}
        </span>
        <span className="muted small status-map-hint">箱を押すと、その段へ移ります</span>
      </div>
    </section>
  );
}
