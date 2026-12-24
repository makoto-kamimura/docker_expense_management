'use client';
import type { RefObject } from 'react';

/**
 * AI の提案が残っている下書きのレビューを依頼する前に、対応したかを確かめる画面 (README 8.9 節)。
 * OK なら依頼し、提案はサーバーが消す。入力フォームと詳細画面で使う。
 */
export default function ProposalDialog({
  ref,
  disabled,
  onOk,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  disabled?: boolean;
  onOk: () => void;
}) {
  return (
    <dialog ref={ref} aria-labelledby="dlg-proposal">
      <div className="dialog-body">
        <h2 id="dlg-proposal">AI の提案は対応済みですか？</h2>
        <p>この下書きには AI の提案が残っています。取り入れたい内容や書き足すことが残っていないか確認してください。</p>
        <p className="muted">OK を押すとレビューを依頼し、提案は削除されます。</p>
      </div>
      <div className="dialog-foot">
        <button type="button" onClick={() => ref.current?.close()}>戻って確認する</button>
        <button
          type="button"
          className="btn-primary"
          disabled={disabled}
          onClick={() => {
            ref.current?.close();
            onOk();
          }}
        >
          OK（プッシュ&プルリクエスト）
        </button>
      </div>
    </dialog>
  );
}
