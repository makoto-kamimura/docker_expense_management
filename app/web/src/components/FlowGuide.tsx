'use client';
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import Octicon from './Octicon';
import { NarrowDiagram, WideDiagram } from './FlowDiagram';

/** 「次から表示しない」を選んだか (この端末のブラウザに残す) */
const HIDE_KEY = 'ringi-flow-guide-hidden';
/** このタブで一度出したか (開くたびには出さない) */
const SEEN_KEY = 'ringi-flow-guide-seen';

/**
 * 「稟議の流れ」の図。ログインしてアプリを開いたとき (タブごとに 1 回) に出し、
 * ヘッダーの「?」からいつでも開ける。「次から表示しない」を選ぶと、自動では出さない。
 */
export default function FlowGuide() {
  const ref = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  // 「次から表示しない」は保存先 (localStorage) が正なので、state にせず開くたびに読む
  const check = useRef<HTMLInputElement>(null);

  const open = () => {
    try {
      if (check.current) check.current.checked = localStorage.getItem(HIDE_KEY) === '1';
    } catch {
      // 読めなくても図は出す
    }
    ref.current?.showModal();
  };

  useEffect(() => {
    // 初回の説明 (オンボーディング) の最中は出さない
    if (pathname.startsWith('/onboarding')) return;
    try {
      if (localStorage.getItem(HIDE_KEY) === '1' || sessionStorage.getItem(SEEN_KEY) === '1') return;
      sessionStorage.setItem(SEEN_KEY, '1');
    } catch {
      // 保存が使えないブラウザでは、毎回出すより出さないほうを選ぶ
      return;
    }
    open();
    // 開いたときだけ判定する (ページを移るたびには出さない)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleHidden = (next: boolean) => {
    try {
      if (next) localStorage.setItem(HIDE_KEY, '1');
      else localStorage.removeItem(HIDE_KEY);
    } catch {
      // 保存できなくても、このあとの表示には影響しない
    }
  };

  return (
    <>
      <button type="button" className="bell" aria-label="稟議の流れ" title="稟議の流れ" onClick={open}>
        <Octicon name="help" />
      </button>
      <dialog ref={ref} className="flow-guide" aria-labelledby="flow-guide-title">
        <div className="flow-guide-head">
          <h2 id="flow-guide-title">稟議の流れ</h2>
          <button type="button" className="flow-guide-close" aria-label="閉じる" onClick={() => ref.current?.close()}>
            <Octicon name="x" />
          </button>
        </div>
        <div className="flow-guide-body">
          <WideDiagram />
          <NarrowDiagram />
        </div>
        <div className="dialog-foot flow-guide-foot">
          <label className="flow-guide-check">
            <input ref={check} type="checkbox" onChange={(e) => toggleHidden(e.target.checked)} />
            次から表示しない
          </label>
          <button type="button" className="btn-primary" onClick={() => ref.current?.close()}>わかった</button>
        </div>
      </dialog>
    </>
  );
}
