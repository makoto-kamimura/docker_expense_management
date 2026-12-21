import Link from 'next/link';
import { apiFetch, getRequestOr404 } from '@/lib/api';
import { requireUser } from '@/lib/session';
import { checkpoints, currentPhase, dateRange, fmtDateTime, hostOf, money, phaseStarted, splitTimeline, timeAgo, type FlowPhase } from '@/lib/format';
import { DECISION_LABEL, KIND_TEXT, STATUS_GROUP, actorOf, statusLabel, typeOf, type Label, type Member, type RequestRef, type RequestType, type ReviewerDecision } from '@/lib/types';
import LabelChip from '@/components/LabelChip';
import LabelPicker from '@/components/LabelPicker';
import Avatar from '@/components/Avatar';
import Attachments from '@/components/Attachments';
import AttachmentUpload from '@/components/AttachmentUpload';
import Timeline from '@/components/Timeline';
import CommentForm from '@/components/CommentForm';
import StatusPanel from '@/components/StatusPanel';
import Octicon, { statusIcon, type IconName } from '@/components/Octicon';
import RequestHeader from '@/components/RequestHeader';
import RequestTabs from '@/components/RequestTabs';
import LinkCard, { Thumb } from '@/components/LinkCard';
import ChoreBadges from '@/components/ChoreBadges';
import ContributionGraph from '@/components/ContributionGraph';
import DeleteRequestButton from '@/components/DeleteRequestButton';
import Markdown from '@/components/Markdown';
import StatusMap from '@/components/StatusMap';
import AssigneePicker from '@/components/AssigneePicker';
import LiveRefresh from '@/components/LiveRefresh';

const DECISION_ICON: Record<ReviewerDecision, IconName> = {
  pending: 'dot',
  approved: 'stamp',
  rejected: 'stop',
};

/** 3段の流れの段の見出し。図の箱を押すと、id (#phase-…) の段へ移る */
const PHASE_HEAD: Record<FlowPhase, string> = {
  request: '申請の内容',
  review: '承認までのやり取り',
  act: 'マージ後のやり取り',
};

function PhaseHead({ phase, n, live, comments }: { phase: FlowPhase; n: number; live: boolean; comments?: number }) {
  return (
    <h2 className={`indent phase-head${live ? ' phase-live' : ''}`} id={`phase-${phase}`}>
      <span className="phase-num" aria-hidden="true">{n}</span>
      {PHASE_HEAD[phase]}
      {comments != null && comments > 0 && (
        <span className="phase-count"><Octicon name="comment" size={12} /> {comments}</span>
      )}
      {live && <span className="label">今の段</span>}
    </h2>
  );
}

/** 分岐元・分岐先の 1 行 */
function RefRow({ r, types }: { r: RequestRef; types: RequestType[] }) {
  return (
    <div className="person" style={{ alignItems: 'flex-start', fontWeight: 400 }}>
      <span className={`icon-${STATUS_GROUP[r.status]}`} title={statusLabel(r.status)} style={{ marginTop: 1 }}>
        <Octicon name={statusIcon(r.status)} size={14} />
      </span>
      <span>
        <Link href={`/requests/${r.id}`} style={{ fontWeight: 600 }}>{typeOf(types, r.type_id, r.kind).icon} {r.title}</Link>
        <br />
        <span className="muted">#{r.id.slice(0, 7)} · {r.requester_name} · {statusLabel(r.status)}</span>
      </span>
    </div>
  );
}

export default async function RequestDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const user = await requireUser();
  const d = await getRequestOr404(params.id);
  const { request: r, permissions: p } = d;
  // ラベルを付け外しできる人にだけ、家族のラベルの一覧を取る。メンバーは担当者の候補に使う
  const [allLabels, types, members] = await Promise.all([
    p.can_label ? apiFetch<Label[]>('/labels') : Promise.resolve([] as Label[]),
    apiFetch<RequestType[]>('/request-types'),
    apiFetch<Member[]>('/family/members'),
  ]);
  const type = typeOf(types, r.type_id, r.kind);
  const evidence = d.attachments.filter((a) => a.kind === 'evidence');
  const receipts = d.attachments.filter((a) => a.kind === 'receipt');
  const t = KIND_TEXT[r.kind];
  const preview = (url: string | null) => (url ? d.previews.find((pv) => pv.url === url) : undefined);
  // 申請の内容 → 承認までのやり取り → マージ後のやり取りを 1 ページに並べる (README 9.3 節)。次にやることとコメント欄は最後に置く
  const live = currentPhase(r);
  const timeline = splitTimeline(d.timeline);
  const roles = { requesterId: r.requester_id, reviewerIds: d.reviewers.map((x) => x.id), assigneeId: r.assignee_id, meId: user.id };
  const countComments = (xs: typeof d.timeline) => xs.filter((e) => e.type === 'comment').length;
  // やり取りのまとめ: コメントの数・書いた人・最後のやり取り
  const comments = d.timeline.filter((e) => e.type === 'comment');
  const talkers = Array.from(new Map(comments.flatMap((e) => (e.user ? [[e.user.id, e.user] as const] : []))).values());
  const last = d.timeline[d.timeline.length - 1];
  // まだ始まっていない段の案内
  const notYet: Record<'review' | 'act', string> = {
    review: r.status === 'closed' ? '申請する前にクローズしたため、承認の段はありません。' : 'レビューを依頼すると、ここにレビュアーとのやり取りが出ます。',
    act: r.status === 'closed' ? 'マージされずにクローズしたため、実行の段はありません。' : `マージされると、ここに ${actorOf(d).name} が${t.actVerb}までのやり取りが出ます。`,
  };

  return (
    <div>
      <RequestHeader d={d} canRequest={user.can_request} />
      <RequestTabs id={r.id} active="conversation" d={d} />
      <StatusMap d={d} meId={user.id} />

      <div className="detail-grid">
        <div>
          {/* やり取りのまとめ。相手のコメントや操作は、開いたままの画面にもすぐに出る */}
          <div className="indent talk-summary">
            <span className="talk-summary-item"><Octicon name="comment" /> コメント <strong>{comments.length}</strong></span>
            {talkers.length > 0 && (
              <span className="talk-summary-item talk-people" aria-label={`書いた人: ${talkers.map((u) => u.name).join('、')}`}>
                {talkers.map((u) => <Avatar key={u.id} name={u.name} />)}
              </span>
            )}
            {last && (
              <span className="talk-summary-item muted" title={fmtDateTime(last.created_at)}>
                最後のやり取り {timeAgo(last.created_at)}{last.user ? `（${last.user.name}）` : ''}
              </span>
            )}
            <span className="talk-summary-links">
              {comments.length > 0 && <a href="#entry-last">最新へ ↓</a>}
              {p.can_comment && r.status !== 'draft' && <a href="#comment">コメントする ↓</a>}
            </span>
            <LiveRefresh requestId={r.id} entryIds={d.timeline.map((e) => e.id)} />
          </div>

          <PhaseHead phase="request" n={1} live={live === 'request'} />
          {/* 本文 (PR の説明欄に相当) */}
          <div className="indent">
            <div className="tl-comment" style={{ marginTop: 0 }}>
              <Avatar name={d.requester.name} large />
              <div className="box">
                <div className="box-head">
                  <span><strong>{d.requester.name}</strong> <span className="muted">の{t.reason}</span></span>
                  <span className="label label-muted">申請者</span>
                </div>
                <div className="box-body">{r.reason ? <Markdown>{r.reason}</Markdown> : <span className="muted">{t.reason}はまだ書かれていません。</span>}</div>
              </div>
            </div>
          </div>

          {r.approval_tasks && (
            <section className="box indent">
              <div className="box-head">
                <h2>承認したらしてほしいこと</h2>
                <span className="muted small">{d.requester.name} からレビュアーへのお願い</span>
              </div>
              <div className="box-body"><Markdown>{r.approval_tasks}</Markdown></div>
            </section>
          )}

          <section className="box indent">
            <div className="box-head">
              <h2>{t.section}</h2>
              {r.product_url && (
                <a className="btn btn-sm" href={r.product_url} target="_blank" rel="noopener noreferrer">{t.sectionLink}</a>
              )}
            </div>
            <div className="box-body">
              {r.product_url && <LinkCard url={r.product_url} preview={preview(r.product_url)} />}
              <dl className="facts">
                <dt>{t.product}</dt><dd>{r.product_name ?? '—'}</dd>
                <dt>{t.seller}</dt><dd>{r.seller || '—'}</dd>
                <dt>{t.priceShort}</dt><dd><strong>{money(r.price, r.currency)}</strong></dd>
                <dt>{t.productUrl}</dt>
                <dd>{r.product_url ? <a href={r.product_url} target="_blank" rel="noopener noreferrer">{hostOf(r.product_url)}</a> : '—'}</dd>
                <dt>{t.hasEndDate ? '日程' : t.date}</dt><dd>{dateRange(r.planned_date, r.end_date)}</dd>
                {r.notes && (<><dt>メモ</dt><dd className="pre">{r.notes}</dd></>)}
              </dl>
            </div>
          </section>

          <section className="box indent">
            <div className="box-head"><h2>{t.alternatives}</h2></div>
            {d.alternatives.length === 0 ? (
              <div className="box-body muted">{t.noAlternatives}。</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t.altName}</th><th className="right">{t.priceShort}</th><th>URL</th><th>メモ</th></tr></thead>
                  <tbody>
                    <tr className="current">
                      <td>
                        <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                          {preview(r.product_url)?.has_image && <Thumb id={preview(r.product_url)!.id} size={32} />}
                          {r.product_name ?? r.title} <span className="label">この稟議</span>
                        </span>
                      </td>
                      <td className="right">{money(r.price, r.currency)}</td>
                      <td>{r.product_url ? <a href={r.product_url} target="_blank" rel="noopener noreferrer">開く</a> : '—'}</td>
                      <td />
                    </tr>
                    {d.alternatives.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                            {preview(a.url)?.has_image && <Thumb id={preview(a.url)!.id} size={32} />}
                            <span>{a.name}{a.price != null && a.price < r.price && <> <span className="label label-muted">より安い</span></>}</span>
                          </span>
                        </td>
                        <td className="right">{money(a.price, r.currency)}</td>
                        <td>{a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer">開く</a> : '—'}</td>
                        <td className="muted">{a.notes ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="box indent">
            <div className="box-head"><h2>資料</h2><span className="counter">{evidence.length}</span></div>
            <div className="box-body">
              {evidence.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>添付された資料はありません。</p>
              ) : (
                <Attachments files={evidence} requestId={r.id} canDelete={p.can_upload_evidence} />
              )}
              {p.can_upload_evidence && <AttachmentUpload requestId={r.id} kind="evidence" label="資料を添付" />}
            </div>
          </section>

          <PhaseHead phase="review" n={2} live={live === 'review'} comments={countComments(timeline.review)} />
          {phaseStarted(r, 'review', timeline) ? (
            <Timeline entries={timeline.review} roles={roles} kind={r.kind} />
          ) : (
            <p className="indent muted phase-empty">{notYet.review}</p>
          )}

          <PhaseHead phase="act" n={3} live={live === 'act'} comments={countComments(timeline.act)} />
          {phaseStarted(r, 'act', timeline) ? (<>
            {/* 購入済みにしたあとも、申請者・実行する人はレシートを足せる (README.md 10.2節) */}
            {(receipts.length > 0 || p.can_upload_receipt) && (
              <section className="box indent">
                <div className="box-head"><h2>{t.receipt}</h2><span className="counter">{receipts.length}</span></div>
                <div className="box-body">
                  {receipts.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>添付された{t.receipt}はありません。</p>
                  ) : (
                    <Attachments files={receipts} requestId={r.id} canDelete={p.can_upload_receipt && r.status !== 'purchased'} />
                  )}
                  {p.can_upload_receipt && <AttachmentUpload requestId={r.id} kind="receipt" label={`${t.receipt}を添付`} />}
                </div>
              </section>
            )}
            <Timeline entries={timeline.act} roles={roles} kind={r.kind} />
          </>) : (
            <p className="indent muted phase-empty">{notYet.act}</p>
          )}
          <span id="entry-last" />

          <h2 className="indent phase-head" id="next">次にやること</h2>
          <StatusPanel detail={d} meId={user.id} />
          {p.can_comment && r.status !== 'draft' && (
            <div className="indent">
              <CommentForm requestId={r.id} meName={user.name} />
            </div>
          )}
        </div>

        <aside>
          <div className="side-section">
            <h3>レビュアー</h3>
            {d.reviewers.length === 0 && <p className="muted">まだいません</p>}
            {d.reviewers.map((x) => (
              <div key={x.id} className="person">
                <Avatar name={x.name} />
                <span>{x.name}</span>
                <span className={`decision decision-${x.decision}`} title={`${DECISION_LABEL[x.decision]} ${fmtDateTime(x.decided_at)}`}>
                  <Octicon name={DECISION_ICON[x.decision]} size={14} />
                  {DECISION_LABEL[x.decision]}
                </span>
              </div>
            ))}
          </div>
          <div className="side-section">
            <h3 className="side-head">
              <span>担当者</span>
              {p.can_assign && (
                <AssigneePicker
                  requestId={r.id}
                  members={members}
                  requesterId={r.requester_id}
                  requesterName={d.requester.name}
                  selected={r.assignee_id}
                />
              )}
            </h3>
            {d.assignee ? (
              <div className="person"><Avatar name={d.assignee.name} /><span>{d.assignee.name}</span></div>
            ) : (
              <p className="muted">未指定 (申請者の {d.requester.name} が動きます)</p>
            )}
            <p className="muted" style={{ marginTop: 4 }}>マージされたら、担当者が{t.actVerb}・「{t.markDone}」をします。</p>
          </div>
          <div className="side-section">
            <h3>申請者</h3>
            <div className="person"><Avatar name={d.requester.name} /><span>{d.requester.name}</span></div>
          </div>
          <div className="side-section">
            <h3>申請者の家事コミット</h3>
            <ContributionGraph days={d.requester_contributions.calendar} small />
            <ChoreBadges c={d.requester_contributions} compact />
            <p className="muted" style={{ marginTop: 6 }}>
              レビューの参考にしましょう。<Link href="/chores">グループの実績を見る</Link>
            </p>
          </div>
          <div className="side-section">
            <h3>種類</h3>
            <span className="label label-outing">{type.icon} {type.name}</span>
          </div>
          <div className="side-section">
            <h3 className="side-head">
              <span>ラベル</span>
              {p.can_label && (
                <LabelPicker requestId={r.id} labels={allLabels} selected={d.labels.map((l) => l.id)} canManage={user.is_admin} />
              )}
            </h3>
            <div className="label-list">
              {d.labels.map((l) => <LabelChip key={l.id} label={l} href={`/requests?label=${l.id}`} />)}
              {d.labels.length === 0 && <span className="muted">なし</span>}
            </div>
          </div>
          {d.merged_by && (
            <div className="side-section">
              <h3>マージした人</h3>
              <div className="person"><Avatar name={d.merged_by.name} /><span>{d.merged_by.name}</span></div>
              <div className="muted">{fmtDateTime(r.merged_at)}</div>
            </div>
          )}
          <div className="side-section">
            <h3><span><Octicon name="branch" size={12} /> 分岐</span></h3>
            {d.parent && (
              <>
                <div className="muted" style={{ marginBottom: 2 }}>分岐元</div>
                <RefRow r={d.parent} types={types} />
              </>
            )}
            {d.children.length > 0 && (
              <>
                <div className="muted" style={{ margin: '8px 0 2px' }}>この稟議から分岐 ({d.children.length})</div>
                {d.children.map((c) => <RefRow key={c.id} r={c} types={types} />)}
              </>
            )}
            {!d.parent && d.children.length === 0 && <p className="muted">分岐はありません</p>}
            {user.can_request && (
              <Link className="btn btn-sm" href={`/requests/new?parent=${r.id}`} style={{ marginTop: 8 }}>
                <Octicon name="branch" /> この稟議から分岐
              </Link>
            )}
            <p className="muted" style={{ marginTop: 6 }}>「その後でやりたいこと」などを、この稟議に紐づけて作れます。</p>
          </div>
          <div className="side-section">
            <h3>レビューのチェックポイント</h3>
            <ul className="checklist">
              {checkpoints(d).map((c) => (
                <li key={c.label} className={c.ok ? 'ok' : 'warn'}>
                  <span aria-hidden="true">{c.ok ? '✓' : '!'}</span>
                  {c.label}
                </li>
              ))}
            </ul>
          </div>
          <div className="side-section">
            <h3>まとめ資料</h3>
            <Link href={`/requests/${r.id}/summary`}>スライドで見る</Link>
            <p className="muted" style={{ marginTop: 4 }}>話し合いや印刷 (PDF) 用</p>
          </div>
          {d.permissions.can_delete && (
            <div className="side-section">
              <DeleteRequestButton id={r.id} finished={r.status === 'purchased'} />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
