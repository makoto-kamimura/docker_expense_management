'use client';
import Link from 'next/link';

/**
 * まとめ資料を、開くと同時に投影モードにするリンク。
 * 全画面にできるのはクリックの直後だけなので、移動を待たずにページごと全画面にしておき、移動先 (SlideDeck) がそのまま投影を始める。
 */
export default function PresentLink({ requestId, children }: { requestId: string; children: React.ReactNode }) {
  return (
    <Link
      href={`/requests/${requestId}/summary?present=1`}
      onClick={(e) => {
        // 新しいタブなどで開くときは、今の画面を全画面にしない
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        document.documentElement.requestFullscreen?.().catch(() => {});
      }}
    >
      {children}
    </Link>
  );
}
