import { Fragment } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { requireUser } from '@/lib/session';
import { money, timeAgo } from '@/lib/format';
import { STATUS_FILTERS, STATUS_GROUP, parseStatusFilter, statusLabel, typeOf, type Label, type LinkedRequest, type RequestCounts, type RequestListItem, type RequestType, type StatusFilterKey } from '@/lib/types';
import LabelChip from '@/components/LabelChip';
import Octicon, { statusIcon } from '@/components/Octicon';
import StatusBadge from '@/components/StatusBadge';
import { NarrowDiagram, WideDiagram, type FlowNav } from '@/components/FlowDiagram';
import BranchGraph from '@/components/BranchGraph';
import type { GraphBranch } from '@/lib/graph';

export default async function RequestsPage(props: { searchParams: Promise<{ filter?: string; label?: string }> }) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  if (!user.onboarded) redirect('/onboarding');

  // 状態 (filter)。指定がなければすべての稟議 (他人の下書きは除く)。自分の番の稟議は、一覧の先頭にまとめる
  const status = parseStatusFilter(searchParams.filter);
  // ラベルでの絞り込み (詳細・ダッシュボードのラベルから) は、グループに実在する ID のときだけ使う
  const [labels, types] = await Promise.all([apiFetch<Label[]>('/labels'), apiFetch<RequestType[]>('/request-types')]);
  const label = labels.find((l) => l.id === searchParams.label) ?? null;
  const qs = new URLSearchParams({ turn: 'all' });
  if (status) qs.set('filter', status);
  if (label) qs.set('label', label.id);
  // 図の箱の件数は、ラベルの絞り込みを反映する
  // 分岐のグラフは、絞り込みによらずグループ全体を出す
  const [items, counts, graph] = await Promise.all([
    apiFetch<RequestListItem[]>(`/requests?${qs}`),
    apiFetch<RequestCounts>(`/requests/counts?${qs}`),
    apiFetch<GraphBranch[]>('/requests/graph'),
  ]);
  // 状態・ラベルを組み合わせたリンク (指定しないものは今のまま)
  const href = (to: { status?: StatusFilterKey | null; label?: string | null }) => {
    const s = to.status === undefined ? status : to.status;
    const l = to.label === undefined ? label?.id ?? null : to.label;
    const q = new URLSearchParams();
    if (s) q.set('filter', s);
    if (l) q.set('label', l);
    return q.toString() ? `/requests?${q}` : '/requests';
  };
  // 状態の絞り込み: 流れの図の箱を押して選ぶ (件数つき)。選んでいる箱をもう一度押すと、状態の絞り込みを外す
  const nav: FlowNav = { href: {}, title: {}, counts: {}, picked: status };
  for (const f of STATUS_FILTERS) {
    const on = f.key === status;
    nav.href[f.key] = href({ status: on ? null : f.key });
    nav.title[f.key] = on ? `${f.label}の絞り込みを外す` : `${f.label}で絞り込む（${counts.status[f.key]} 件）`;
    nav.counts![f.key] = counts.status[f.key];
  }
  const statusName = status ? STATUS_FILTERS.find((f) => f.key === status)!.label : null;
  // 自分の番とそれ以外が混ざるときは、自分の番を先にして見出しで分ける (それぞれの中の並びは API のまま)
  const myTurn = items.filter((r) => r.my_turn);
  const others = items.filter((r) => !r.my_turn);
  const groups =
    myTurn.length > 0 && others.length > 0
      ? [{ title: 'あなたの番', items: myTurn }, { title: 'そのほか', items: others }]
      : [{ title: null, items }];

  return (
    <div>
      <div className="list-head">
        <h1>稟議</h1>
        {user.can_request && (
          // 種類はフォームで選ぶ
          <Link
            className="btn btn-primary"
            href="/requests/new"
            aria-label="新しいプロジェクト"
            title="新しいプロジェクト"
          >
            <Octicon name="plus" />
          </Link>
        )}
      </div>

      <div className="box">
        <div className="box-head list-filters">
          {/* 状態: 流れの図の箱を押して絞り込む */}
          <div className="flow-filter" role="group" aria-label="状態で絞り込み">
            <div className="flow-filter-head">
              <span className="filter-box-title">状態</span>
              {status ? (
                <Link href={href({ status: null })} className="small">
                  <Octicon name="x" size={12} /> {STATUS_FILTERS.find((f) => f.key === status)!.label}の絞り込みを外す
                </Link>
              ) : (
                <span className="muted small">箱を押すと、その状態で絞り込みます</span>
              )}
              <span className="muted small filter-count">{items.length} 件</span>
            </div>
            {/* 左に分岐のグラフ (今いくつ枝が伸びているか)、右に流れの図 */}
            <div className="flow-board">
              <BranchGraph items={graph} />
              <div className="flow-board-diagram">
                <WideDiagram nav={nav} className="flow-filter-wide" />
                <NarrowDiagram nav={nav} className="flow-filter-narrow" />
              </div>
            </div>
          </div>
        </div>
        {label && (
          <div className="box-row label-filter">
            <span className="muted small">ラベル:</span>
            <LabelChip label={label} />
            <Link href={href({ label: null })} className="small">× 絞り込みを解除</Link>
          </div>
        )}
        {items.length === 0 ? (
          <div className="empty">
            <Octicon name="pr" size={24} />
            <h3>{statusName ? `${statusName}の稟議はありません` : 'まだ稟議がありません'}</h3>
            {!status && !label && user.can_request && (
              <Link className="btn btn-primary" href="/requests/new">最初の稟議を作成</Link>
            )}
            {(status || label) && (
              <Link href="/requests">すべての稟議を見る</Link>
            )}
          </div>
        ) : (
          groups.map((g) => (
            <Fragment key={g.title ?? 'all'}>
              {g.title && (
                <div className="req-group-head">
                  {g.title} <span className="counter">{g.items.length}</span>
                </div>
              )}
              {g.items.map((r) => <RequestRow key={r.id} r={r} types={types} />)}
            </Fragment>
          ))
        )}
      </div>
    </div>
  );
}

/** 一覧の 1 行。自分の番の行は、左の帯と背景で目立たせる */
function RequestRow({ r, types }: { r: RequestListItem; types: RequestType[] }) {
  return (
    <div className={`req-item${r.my_turn ? ' req-my-turn' : ''}`}>
      <div className="req-main">
        <Link href={`/requests/${r.id}`} className="req-title">{r.title}</Link>
        <div className="req-meta">
          <StatusBadge status={r.status} small myTurn={r.my_turn} />
          <span>
            {r.requester_name} の申請
            {r.reviewer_names.length > 0 && <> · レビュアー: {r.reviewer_names.join('、')}</>}
            {r.assignee_name && <> · 担当: {r.assignee_name}</>}
            {' '}· {timeAgo(r.updated_at)}に更新
          </span>
        </div>
        <LinkedRequests r={r} types={types} />
      </div>
      <RowSnippet r={r} />
    </div>
  );
}

/** 行の右: いちばん新しいコメント (なければ申請の内容) を、枠に収まる行数だけ出す */
function RowSnippet({ r }: { r: RequestListItem }) {
  const c = r.latest_comment;
  const text = oneLine(c ? c.body : r.reason);
  if (!text) return null;
  return (
    <p className="req-snippet" title={text}>
      {c ? (
        <span className="req-snippet-who">
          <Octicon name="comment" size={12} /> {r.comment_count} · {c.user_name ?? 'メンバー'}
        </span>
      ) : (
        <span className="req-snippet-who">申請の内容</span>
      )}
      {text}
    </p>
  );
}

/** 改行と続いた空白を 1 つの空白にまとめる (一覧では数行に詰めて出すため) */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** 紐づいた稟議 (分岐元・分岐先) の折りたたみ。紐づいた稟議がない行には出さない */
function LinkedRequests({ r, types }: { r: RequestListItem; types: RequestType[] }) {
  const total = (r.parent ? 1 : 0) + r.children_count;
  if (total === 0) return null;
  const rest = r.children_count - r.children.length;
  return (
    <details className="req-links">
      <summary><Octicon name="branch" size={12} /> 紐づいた稟議 {total}件</summary>
      {r.parent && (
        <>
          <div className="req-links-head">分岐元</div>
          <LinkedRow x={r.parent} types={types} />
        </>
      )}
      {r.children.length > 0 && (
        <>
          <div className="req-links-head">分岐先</div>
          {r.children.map((c) => <LinkedRow key={c.id} x={c} types={types} />)}
          {rest > 0 && <div className="muted"><Link href={`/requests/${r.id}`}>ほか {rest}件は詳細画面で</Link></div>}
        </>
      )}
    </details>
  );
}

function LinkedRow({ x, types }: { x: LinkedRequest; types: RequestType[] }) {
  return (
    <div className="req-link">
      <span className={`icon-${STATUS_GROUP[x.status]}`} title={statusLabel(x.status)}>
        <Octicon name={statusIcon(x.status)} size={12} />
      </span>
      <Link href={`/requests/${x.id}`}>{typeOf(types, x.type_id, x.kind).icon} {x.title}</Link>
      <span className="muted">{x.requester_name} · {statusLabel(x.status)} · {money(x.actual_price ?? x.price, x.currency)}</span>
    </div>
  );
}
