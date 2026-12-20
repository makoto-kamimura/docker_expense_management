import type { RequestKind, TimelineEntry } from '@/lib/types';
import { describeEvent, fmtDateTime, timeAgo } from '@/lib/format';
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
  updated: 'pencil',
  attachment_added: 'paperclip',
  attachment_removed: 'paperclip',
  labeled: 'tag',
  assigned: 'person',
};

/** Activity: コメントと操作履歴を時系列で表示する (GitHub PR の Conversation 風) */
/** AI アシスタント (MCP) から行った操作の印 (README 6.3 節) */
function AiBadge() {
  return <span className="label label-muted ai-badge" title="AI アシスタントから">AI</span>;
}

export default function Timeline({
  entries,
  requesterId,
  meId,
  kind = 'purchase',
}: {
  entries: TimelineEntry[];
  requesterId: string;
  meId?: string;
  kind?: RequestKind;
}) {
  return (
    <div className="timeline">
      {entries.map((e) =>
        e.type === 'comment' ? (
          <div key={e.id} className={`tl-comment${e.user?.id === meId ? ' mine' : ''}`}>
            <Avatar name={e.user?.name ?? '?'} large />
            <div className="box">
              <div className="box-head">
                <span>
                  <strong>{e.user?.name ?? '退会したメンバー'}</strong>{' '}
                  <span className="muted" title={fmtDateTime(e.created_at)}>{timeAgo(e.created_at)}にコメント</span>
                  {e.via === 'mcp' && <AiBadge />}
                </span>
                {e.user?.id === requesterId && <span className="label label-muted">申請者</span>}
              </div>
              <div className="box-body"><Markdown>{e.body}</Markdown></div>
              {(e.asked ?? []).length > 0 && (
                // このコメントで返事をお願いした相手と、返事をしたか
                <div className="ask-line">
                  <Octicon name="reply" size={12} />
                  {e.asked.map((a) => (
                    <span
                      key={a.user.id}
                      className={`ask-tag${a.answered_at ? ' ask-done' : ''}`}
                      title={a.answered_at ? `${fmtDateTime(a.answered_at)}に返事` : '返事待ち'}
                    >
                      {a.user.name}
                      {a.answered_at ? <><Octicon name="check" size={12} /> 返事済み</> : ' · 返事待ち'}
                    </span>
                  ))}
                  <span>に返事をお願いしました</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div key={e.id} className="tl-event">
            <span className={`tl-badge ${e.action}`}><Octicon name={EVENT_ICON[e.action] ?? 'dot'} /></span>
            <span>
              {describeEvent(e, kind)}{' '}
              {e.metadata?.via === 'mcp' && <><AiBadge />{' '}</>}
              <span className="small" title={fmtDateTime(e.created_at)}>{timeAgo(e.created_at)}</span>
            </span>
          </div>
        ),
      )}
    </div>
  );
}
