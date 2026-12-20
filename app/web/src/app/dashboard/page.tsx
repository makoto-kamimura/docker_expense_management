import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { requireUser } from '@/lib/session';
import { money } from '@/lib/format';
import { STATUS_FILTERS, filterTone, type ChoresResp, type Dashboard, type FilterTone, type RequestCounts } from '@/lib/types';
import LabelChip from '@/components/LabelChip';
import ChoreBadges from '@/components/ChoreBadges';
import ContributionGraph from '@/components/ContributionGraph';
import { NarrowDiagram, WideDiagram, type FlowNav } from '@/components/FlowDiagram';

export default async function DashboardPage() {
  const user = await requireUser();
  const [d, chores, counts] = await Promise.all([
    apiFetch<Dashboard>('/dashboard'),
    apiFetch<ChoresResp>('/chores'),
    apiFetch<RequestCounts>('/requests/counts?turn=all'),
  ]);
  // 状態ごとの件数は、流れの図の箱に出す。箱を押すと、その状態の一覧を開く
  const nav: FlowNav = { href: {}, title: {}, counts: {} };
  for (const f of STATUS_FILTERS) {
    nav.href[f.key] = `/requests?filter=${f.key}&turn=all`;
    nav.title[f.key] = `${f.label}の稟議を見る（${counts.status[f.key]} 件）`;
    nav.counts![f.key] = counts.status[f.key];
  }
  const max = Math.max(1, ...d.by_label.map((c) => c.total));
  const me = chores.me;
  const choreMax = Math.max(1, ...me.by_chore.map((c) => c.days));

  return (
    <div>
      <h1>ダッシュボード <span className="ja">家庭内の購入状況</span></h1>

      {/* 番ごとの件数 (横一列)。状態ごとの件数は下の流れの図に出す */}
      <div className="stats stats-row">
        <Stat k="自分の番" v={d.my_turn} href="/requests" tone={filterTone('my_turn')} />
        <Stat k="相手の番" v={d.their_turn} href="/requests?turn=their_turn" tone={filterTone('their_turn')} />
        <Stat k="稟議の数" v={d.total_requests} href="/requests?turn=all" />
        <Stat k="自分のレビュー待ち" v={d.waiting_for_my_review} href="/requests?turn=to_review" tone={filterTone('to_review')} />
      </div>

      {/* 状態ごとの件数 (流れの図。箱を押すとその状態の一覧) */}
      <section className="box flow-filter dash-flow" aria-label="状態ごとの稟議">
        <div className="flow-filter-head">
          <h2>稟議の流れ</h2>
          <span className="muted small">箱を押すと、その状態の稟議を見られます</span>
        </div>
        <WideDiagram nav={nav} className="flow-filter-wide" />
        <NarrowDiagram nav={nav} className="flow-filter-narrow" />
      </section>

      <div className="box">
        <div className="box-head">
          <h2>{user.name}さんの家事の実績 <span className="ja">コミットした日数</span></h2>
          <Link href="/chores" className="small">マイページでコミットする</Link>
        </div>
        <div className="box-body">
          <div className="stats" style={{ marginBottom: 16 }}>
            <Stat k="今日" v={me.pushed_today ? 'プッシュ済み' : me.committed_today ? 'コミット済み' : 'まだ'} />
            <Stat k="トロフィー" v={`🏆 ${me.trophies}個`} />
            <Stat k="連続日数" v={`🔥 ${me.current_streak}日`} />
            <Stat k="最長の連続" v={`${me.longest_streak}日`} />
            <Stat k="直近30日" v={`${me.last_30_days}日`} />
            <Stat k="累計" v={`${me.total_days}日`} sub={`${me.total_commits}回`} />
          </div>
          <ContributionGraph days={me.calendar} />
          <ChoreBadges c={me} numbers={false} />
          <h3 className="dash-sub">家事ごとの日数</h3>
          {me.by_chore.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>まだコミットした家事はありません。</p>
          ) : (
            <table>
              <tbody>
                {me.by_chore.map((c) => (
                  <tr key={c.chore_id}>
                    <td style={{ width: 180 }}><Link href={`/chores/${c.chore_id}`} style={{ color: 'inherit' }}>{c.icon} {c.name}</Link></td>
                    <td>
                      <div className="bar" role="img" aria-label={`${c.days}日`}>
                        <span style={{ width: `${(c.days / choreMax) * 100}%` }} />
                      </div>
                    </td>
                    <td className="right" style={{ width: 160, fontVariantNumeric: 'tabular-nums' }}>
                      <strong>{c.days}日</strong>
                      {c.current_streak > 0 && <span className="muted small"> (🔥{c.current_streak}日連続)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="box">
        <div className="box-head">
          <h2>ラベル別の支出 <span className="ja">完了した稟議</span></h2>
          <span className="muted small">複数のラベルが付いた稟議は、それぞれのラベルに数えます</span>
        </div>
        <div className="box-body">
          {d.by_label.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>まだ完了した稟議はありません。</p>
          ) : (
            <table>
              <tbody>
                {d.by_label.map((c) => (
                  <tr key={c.label?.id ?? 'none'}>
                    <td style={{ width: 160 }}>
                      {c.label ? <LabelChip label={c.label} href={`/requests?turn=all&label=${c.label.id}`} /> : <span className="muted">ラベルなし</span>}
                    </td>
                    <td>
                      <div className="bar" role="img" aria-label={`${Math.round((c.total / max) * 100)}%`}>
                        <span style={{ width: `${(c.total / max) * 100}%` }} />
                      </div>
                    </td>
                    <td className="right" style={{ width: 160, fontVariantNumeric: 'tabular-nums' }}>
                      <strong>{money(c.total, d.currency)}</strong> <span className="muted small">({c.count}件)</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ k, v, href, sub, tone }: { k: string; v: number | string; href?: string; sub?: string; tone?: FilterTone | null }) {
  const className = tone ? `stat toned tone-${tone}` : 'stat';
  const body = (
    <>
      <div className="k">{k}</div>
      <div className="v">{v}{sub && <span className="muted small"> {sub}</span>}</div>
    </>
  );
  return href ? (
    <Link href={href} className={className} style={{ color: 'inherit', textDecoration: 'none' }}>{body}</Link>
  ) : (
    <div className={className}>{body}</div>
  );
}
