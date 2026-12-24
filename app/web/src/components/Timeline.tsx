import type { RequestKind, StatusGroup, TimelineEntry } from '@/lib/types';
import { dayKey, describeEvent, fmtDateTime, fmtDay, fmtTime, timeAgo } from '@/lib/format';
import Avatar from './Avatar';
import Markdown from './Markdown';
import Octicon, { type IconName } from './Octicon';

const EVENT_ICON: Record<string, IconName> = {
  created: 'pencil',
  submitted: 'send',
  resubmitted: 'redo',
  started_review: 'eye',
  changes_requested: 'redo',
  approved: 'stamp',
  rejected: 'stop',
  merged: 'merge',
  purchased: 'check-circle',
  withdrawn: 'stop',
  reopened: 'redo',
  updated: 'pencil',
  attachment_added: 'paperclip',
  attachment_removed: 'paperclip',
  labeled: 'tag',
  assigned: 'person',
  branched: 'branch',
};

/** 状態が動いた操作 (節目)。流れの図と同じ色で目立たせる。ほかの操作 (ラベル・添付など) は控えめに出す */
const MILESTONE: Record<string, StatusGroup> = {
  created: 'draft',
  submitted: 'open',
  resubmitted: 'open',
  reopened: 'open',
  approved: 'approved',
  merged: 'merged',
  purchased: 'done',
  rejected: 'closed',
  withdrawn: 'closed',
};

/** 稟議の当事者。コメントに立場を添える */
export interface TimelineRoles {
  requesterId: string;
  reviewerIds: string[];
  assigneeId: string | null;
  meId: string;
}

function roleLabels(userId: string | undefined, roles: TimelineRoles): string[] {
  if (!userId) return [];
  const out: string[] = [];
  if (userId === roles.requesterId) out.push('申請者');
  if (roles.reviewerIds.includes(userId)) out.push('レビュアー');
  if (userId === roles.assigneeId) out.push('担当者');
  return out;
}

/** AI アシスタント (MCP) から行った操作の印 (README 6.3 節) */
function AiBadge() {
  return <span className="label label-muted ai-badge" title="AI アシスタントから">AI</span>;
}

function When({ iso, relative }: { iso: string; relative?: boolean }) {
  return (
    <time className="tl-time" dateTime={iso} title={fmtDateTime(iso)}>
      {fmtTime(iso)}
      {relative && <span className="muted">（{timeAgo(iso)}）</span>}
    </time>
  );
}

/**
 * やり取り: コメントと操作を時系列に並べる (README 9.3 節)。
 * 日付が変わるところに区切りを入れ、状態が動いた操作は流れの図と同じ色の節目として、コメントは書いた人の立場を添えて出す。
 * 各行の data-entry-id で、新しく届いたやり取りを LiveRefresh が光らせる
 */
export default function Timeline({
  entries,
  roles,
  kind = 'purchase',
}: {
  entries: TimelineEntry[];
  roles: TimelineRoles;
  kind?: RequestKind;
}) {
  return (
    <div className="timeline">
      {entries.map((e, i) => {
        // 日付が変わるところ (と先頭) に区切りを入れる
        const divider = (i === 0 || dayKey(entries[i - 1].created_at) !== dayKey(e.created_at)) && (
          <div className="tl-day" key={`day-${e.id}`}>
            <span>{fmtDay(e.created_at)}</span>
          </div>
        );
        if (e.type === 'comment') {
          const mine = e.user?.id === roles.meId;
          const labels = roleLabels(e.user?.id, roles);
          return [
            divider,
            <div key={e.id} data-entry-id={e.id} className={`tl-comment${mine ? ' mine' : ''}`}>
              <Avatar name={e.user?.name ?? '?'} large />
              <div className="box">
                <div className="box-head">
                  <span className="tl-comment-who">
                    <strong>{e.user?.name ?? '退会したメンバー'}</strong>
                    {mine && <span className="label tl-me">あなた</span>}
                    {labels.map((l) => <span key={l} className="label label-muted">{l}</span>)}
                    {e.via === 'mcp' && <AiBadge />}
                    {e.via === 'voice' && <span className="label label-muted" title="話し合いの録音を文字にしたもの">録音から</span>}
                  </span>
                  <When iso={e.created_at} relative />
                </div>
                <div className="box-body">
                  {e.via === 'voice' ? (
                    // 長くなるので、開くまで畳んでおく
                    <details>
                      <summary>話し合いの記録（{Array.from(e.body).length.toLocaleString()}文字）</summary>
                      <Markdown>{e.body}</Markdown>
                    </details>
                  ) : (
                    <Markdown>{e.body}</Markdown>
                  )}
                </div>
              </div>
            </div>,
          ];
        }
        const tone = MILESTONE[e.action];
        return [
          divider,
          <div
            key={e.id}
            data-entry-id={e.id}
            className={tone ? `tl-event tl-milestone tone-${tone}` : 'tl-event'}
          >
            <span className="tl-badge"><Octicon name={EVENT_ICON[e.action] ?? 'dot'} size={tone ? 16 : 14} /></span>
            <span className="tl-event-text">
              {tone ? <strong>{describeEvent(e, kind)}</strong> : describeEvent(e, kind)}
              {e.metadata?.via === 'mcp' && <> <AiBadge /></>}
            </span>
            <When iso={e.created_at} />
          </div>,
        ];
      })}
    </div>
  );
}
