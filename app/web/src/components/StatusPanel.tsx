'use client';
import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { requestActionAction } from '@/lib/actions';
import { money } from '@/lib/format';
import { KIND_TEXT, actorOf, type RequestDetail } from '@/lib/types';
import ConfirmButton from './ConfirmButton';
import Markdown from './Markdown';
import ProposalDialog from './ProposalDialog';
import Octicon, { type IconName } from './Octicon';

type Action = 'submit' | 'approve' | 'reject' | 'merge' | 'close' | 'reopen';

/**
 * 詳細画面下部の「次にやること」パネル。状態とログインユーザーの権限 (API の permissions) で内容が変わる。
 */
export default function StatusPanel({ detail, meId }: { detail: RequestDetail; meId: string }) {
  const { request: r, permissions: p, reviewers } = detail;
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const proposalDialog = useRef<HTMLDialogElement>(null);
  const price = money(r.price, r.currency);
  const isRequester = r.requester_id === meId;
  const reviewerNames = reviewers.map((x) => x.name).join('、') || '(未指定)';
  const t = KIND_TEXT[r.kind];
  // マージされたあとに動く人 (担当者。いなければ申請者)
  const actor = actorOf(detail);
  const actorIsMe = actor.id === meId;

  const run = (action: Action, withComment = false) =>
    start(async () => {
      setError(null);
      const res = await requestActionAction(r.id, action, withComment ? comment : undefined);
      if (res.error) setError(res.error);
      else setComment('');
    });

  const errorBox = error && <div className="error" role="alert">{error}</div>;

  // 承認したらしてほしいこと。承認後は、済んでいなければ申請者が再オープンできる
  const tasksNote = r.approval_tasks && (
    <div className="tasks-note"><Markdown>{r.approval_tasks}</Markdown></div>
  );
  const tasksFollowUp = r.approval_tasks && (
    <div>
      <p className="muted" style={{ margin: 0 }}>
        {isRequester ? 'レビュアーへのお願い (承認したらしてほしいこと)' : `${detail.requester.name} からのお願い (承認したらしてほしいこと)`}
      </p>
      {tasksNote}
      {p.can_reopen && (
        <>
          <p className="muted">お願いしたことが済んでいなければ、再オープンしてもう一度レビューしてもらえます。</p>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            aria-label="済んでいないこと"
            placeholder="済んでいないこと (必須)"
          />
          <div className="actions" style={{ marginTop: 8 }}>
            <ConfirmButton
              label="お願いが済んでいないので再オープン"
              title="この稟議を再オープンしますか？"
              confirmLabel="再オープンする"
              confirmClassName="btn-primary"
              disabled={pending || !comment.trim()}
              onConfirm={() => run('reopen', true)}
            >
              <p>承認したらしてほしいことが済んでいないため、レビュー待ちに戻してもう一度レビューしてもらいます。</p>
              <p className="muted">レビュアーの判定・承認・マージの記録はリセットされます。</p>
            </ConfirmButton>
          </div>
        </>
      )}
    </div>
  );

  // 結果が出た稟議を写して、次の回の下書きを作る (README 8.4 節)
  const branchLink = p.can_branch && (
    <Link className="btn" href={`/requests/new?from=${r.id}`}>
      <Octicon name="branch" /> ブランチを切る(前回から引き継いで作成)
    </Link>
  );

  // ---- Draft ----
  if (r.status === 'draft') {
    return (
      <Panel icon="pr-draft" color="gray" title="この稟議は下書きです" sub="グループにはまだ見えていません。内容を確認してレビューを依頼しましょう。">
        {errorBox}
        {p.can_edit && !p.can_submit && <p className="muted">レビューを依頼するには、レビュアーを1人以上選んでください。</p>}
        {detail.proposal && (
          <p className="muted"><Octicon name="bulb" size={14} /> AI の提案があります。編集画面で見られます（レビューを依頼すると消えます）。</p>
        )}
        <div className="actions">
          {p.can_edit && <Link className="btn" href={`/requests/${r.id}/edit`}>編集</Link>}
          {p.can_submit && (
            <button
              className="btn-primary"
              disabled={pending}
              onClick={() => (detail.proposal ? proposalDialog.current?.showModal() : run('submit'))}
            >
              プッシュ&プルリクエスト(レビュー依頼)
            </button>
          )}
          {/* レビュアーがまだいないときは、ボタンの代わりに編集画面へ案内する */}
          {p.can_edit && !p.can_submit && <Link className="btn btn-primary" href={`/requests/${r.id}/edit`}>レビュアーを選んで依頼する</Link>}
        </div>
        <ProposalDialog ref={proposalDialog} disabled={pending} onOk={() => run('submit')} />
      </Panel>
    );
  }

  // ---- 申請/確認 ----
  if (r.status === 'submitted') {
    if (p.can_approve) {
      return (
        <Panel
          icon="eye"
          color="yellow"
          title="あなたのレビューが依頼されています"
          sub="金額・理由・リンク・資料を確認して、承認か却下を選んでください。直してほしいことは、下のコメント欄で申請者に伝えます。"
        >
          {errorBox}
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            aria-label="レビューコメント"
            placeholder="コメント (任意)"
          />
          <p className="muted small" style={{ marginTop: 4 }}>Markdown が使えます。URL はそのままリンクになります。</p>
          <div className="actions" style={{ marginTop: 8 }}>
            <ConfirmButton
              label="アプルーブ(承認)"
              className="btn-primary"
              title="この稟議を承認しますか？"
              confirmLabel="アプルーブ(承認)"
              confirmClassName="btn-primary"
              disabled={pending}
              onConfirm={() => run('approve', true)}
            >
              <p>{t.thing}の稟議を承認します。</p>
              <p className="muted" style={{ margin: 0 }}>{t.priceShort}</p>
              <p style={{ fontSize: 24, fontWeight: 600 }}>{price}</p>
              {r.approval_tasks && (
                <>
                  <p className="muted" style={{ margin: 0 }}>承認したら、次のことをお願いされています。</p>
                  {tasksNote}
                </>
              )}
            </ConfirmButton>
            <RejectButton pending={pending} onReject={() => run('reject', true)} />
          </div>
        </Panel>
      );
    }
    return (
      <Panel
        icon="dot"
        color="yellow"
        title={`${reviewerNames} のレビュー待ちです`}
        sub={
          isRequester
            ? 'グループが確認しています。質問や直してほしいことはコメントで届きます。直すときは稟議を編集してください (レビュアーに知らせます)。'
            : 'グループが確認しています。質問にはコメントで答えましょう。'
        }
      >
        {errorBox}
        <div className="actions">
          {p.can_edit && <Link className="btn" href={`/requests/${r.id}/edit`}>稟議を編集</Link>}
          {p.can_close && <WithdrawButton pending={pending} onWithdraw={() => run('close')} />}
        </div>
      </Panel>
    );
  }

  // ---- Approved → Merge ----
  if (r.status === 'approved') {
    const approvers = reviewers.filter((x) => x.decision === 'approved').map((x) => x.name).join('、');
    return (
      <>
        <Panel icon="check" color="green" title={`${approvers || 'メンバー'} が承認しました`} sub="レビューが完了しました。">
          {tasksFollowUp}
        </Panel>
        <Panel icon="merge" color="purple" title="マージできます" sub={t.mergeSub}>
          {errorBox}
          <p className="muted">
            マージすると、{t.thing}はグループに承認されたものとして扱われます (稟議成立)。
            そのあとは{actorIsMe ? 'あなた' : ` ${actor.name} `}の番です ({t.actVerb})。
          </p>
          <div className="actions">
            {p.can_merge ? (
              <ConfirmButton
                label="マージ(稟議成立)"
                className="btn-merge"
                title="この稟議をマージしますか？"
                confirmLabel="マージ(稟議成立)"
                confirmClassName="btn-merge"
                disabled={pending}
                onConfirm={() => run('merge')}
              >
                <p>グループが{t.thing}に合意したことを確定します。</p>
                <p style={{ fontSize: 20, fontWeight: 600 }}>{r.title} — {price}</p>
              </ConfirmButton>
            ) : (
              <span className="muted">マージできるのは申請者かレビュアーです。</span>
            )}
            {p.can_reject && <RejectButton pending={pending} onReject={() => run('reject')} />}
            {p.can_close && <WithdrawButton pending={pending} onWithdraw={() => run('close')} />}
          </div>
        </Panel>
      </>
    );
  }

  // ---- Merged → Purchase ----
  if (r.status === 'merged') {
    return (
      <Panel icon="merge" color="purple" title="マージ済み" sub={t.mergedSub}>
        {errorBox}
        <div className="actions">
          {p.can_mark_purchased ? (
            <Link className="btn btn-blue" href={`/requests/${r.id}/purchase`}>{t.markDone}</Link>
          ) : (
            <span className="muted">{actor.name} の{t.waitingDone}を待っています。</span>
          )}
          {p.can_close && <WithdrawButton pending={pending} onWithdraw={() => run('close')} />}
          {branchLink}
        </div>
        {tasksFollowUp && <div style={{ marginTop: 12 }}>{tasksFollowUp}</div>}
      </Panel>
    );
  }

  // ---- Purchased ----
  if (r.status === 'purchased') {
    return (
      <Panel icon="bag" color="blue" title={t.done} sub={t.doneSub}>
        <dl className="facts">
          <dt>{t.actualPrice}</dt><dd><strong>{money(r.actual_price, r.currency)}</strong>
            {r.actual_price != null && r.actual_price !== r.price && (
              <span className="muted"> (申請時 {price})</span>
            )}
          </dd>
          <dt>{t.doneDate}</dt><dd>{r.purchase_date ?? '—'}</dd>
          {r.order_number && (<><dt>{t.orderNo}</dt><dd>{r.order_number}</dd></>)}
          {r.final_product_url && (
            <><dt>{t.finalUrl}</dt><dd><a href={r.final_product_url} target="_blank" rel="noopener noreferrer">{r.final_product_url}</a></dd></>
          )}
        </dl>
        {branchLink && <div className="actions" style={{ marginTop: 12 }}>{branchLink}</div>}
      </Panel>
    );
  }

  // ---- Closed ----
  return (
    <Panel
      icon="pr-closed"
      color="red"
      title={r.close_reason === 'withdrawn' ? '申請者が取り下げました' : '却下されました'}
      sub="この稟議はクローズしています。"
    >
      {errorBox}
      {(p.can_reopen || branchLink) && <div className="actions">
        {p.can_reopen && (
          <ConfirmButton
            label="再オープン"
            title="この稟議を再オープンしますか？"
            confirmLabel="再オープンする"
            confirmClassName="btn-primary"
            disabled={pending}
            onConfirm={() => run('reopen')}
          >
            <p>レビュー待ちに戻して、もう一度レビューしてもらいます。</p>
            <p className="muted">レビュアーの判定はリセットされます。内容を直したいときは、再オープンしたあとに申請者が編集できます。</p>
          </ConfirmButton>
        )}
        {branchLink}
      </div>}
    </Panel>
  );
}

function Panel({
  icon,
  color,
  title,
  sub,
  children,
}: {
  icon: IconName;
  color: 'green' | 'purple' | 'yellow' | 'red' | 'blue' | 'gray';
  title: string;
  sub?: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head">
        <span className={`panel-icon ${color}`} aria-hidden="true"><Octicon name={icon} size={20} /></span>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
          {sub && <div className="muted">{sub}</div>}
        </div>
      </div>
      {children && <div className="panel-body">{children}</div>}
    </section>
  );
}

function RejectButton({ pending, onReject }: { pending: boolean; onReject: () => void }) {
  return (
    <ConfirmButton
      label="却下"
      className="btn-danger"
      title="この稟議を却下しますか？"
      confirmLabel="却下する"
      confirmClassName="btn-danger"
      disabled={pending}
      onConfirm={onReject}
    >
      <p>稟議はクローズされます。理由を伝えたい場合は、先にコメントを書いてください。</p>
    </ConfirmButton>
  );
}

function WithdrawButton({ pending, onWithdraw }: { pending: boolean; onWithdraw: () => void }) {
  return (
    <ConfirmButton
      label="取り下げ"
      className="btn-danger"
      title="この稟議を取り下げますか？"
      confirmLabel="取り下げる"
      confirmClassName="btn-danger"
      disabled={pending}
      onConfirm={onWithdraw}
    >
      <p>稟議はクローズされます。</p>
    </ConfirmButton>
  );
}
