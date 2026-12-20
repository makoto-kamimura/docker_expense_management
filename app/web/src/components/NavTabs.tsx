'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** GitHub の UnderlineNav 風タブ。現在地を下線で示す。 */
export default function NavTabs() {
  const path = usePathname();
  const tabs = [
    { href: '/dashboard', label: 'ダッシュボード', on: path.startsWith('/dashboard') },
    { href: '/requests', label: '稟議', on: path.startsWith('/requests') },
    { href: '/chores', label: 'マイページ', on: path.startsWith('/chores') },
    { href: '/settings', label: '設定', on: path.startsWith('/settings') },
  ];
  return (
    <nav className="underline-nav" aria-label="メインメニュー">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} className={t.on ? 'selected' : ''} aria-current={t.on ? 'page' : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
