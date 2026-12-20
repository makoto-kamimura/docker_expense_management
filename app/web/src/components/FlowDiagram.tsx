import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { STATUS_LABEL, type RequestStatus } from '@/lib/types';

type Tone = 'gray' | 'green' | 'blue' | 'purple' | 'deep' | 'red';
type Icon = 'pencil' | 'eye' | 'stamp' | 'merge' | 'done' | 'stop';

/** 状態の色 (StatusBadge と同じ変数。ダークテーマでも読めるように CSS 変数で塗る) */
const TONE: Record<Tone, { bg: string; border: string; badge: string; ink: string; text: string }> = {
  gray: { bg: 'var(--subtle)', border: 'var(--border)', badge: 'var(--neutral)', ink: '#ffffff', text: 'var(--fg)' },
  green: { bg: 'var(--open-subtle)', border: 'var(--open-border)', badge: 'var(--open)', ink: '#ffffff', text: 'var(--fg)' },
  blue: { bg: 'var(--accent-subtle)', border: 'var(--accent-border)', badge: 'var(--accent-emphasis)', ink: '#ffffff', text: 'var(--fg)' },
  purple: { bg: 'var(--done-subtle)', border: 'var(--done-border)', badge: 'var(--done)', ink: '#ffffff', text: 'var(--fg)' },
  deep: { bg: 'var(--complete)', border: 'var(--complete)', badge: '#ffffff', ink: 'var(--complete)', text: '#ffffff' },
  red: { bg: 'var(--danger-subtle)', border: 'var(--danger-border)', badge: 'var(--closed)', ink: '#ffffff', text: 'var(--fg)' },
};

/** 16 × 16 の線画 (Octicon の send 以外と同じ絵) */
const ICON_PATH: Record<Icon, string[]> = {
  pencil: ['M11 2.5l2.5 2.5-7.5 7.5H3.5V10z'],
  eye: ['M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z', 'M10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z'],
  stamp: ['M6.25 2.5h3.5v3.25L12 7.5v2H4v-2l2.25-1.75z', 'M3 12.5h10'],
  merge: [
    'M5.75 3.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0z',
    'M5.75 12.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0z',
    'M13.75 8a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0z',
    'M4 5.25v5.5M4.8 5c.9 2 3 3 5.45 3',
  ],
  done: ['M13.75 8a5.75 5.75 0 1 1-11.5 0 5.75 5.75 0 0 1 11.5 0z', 'M5.25 8.25l2 2 3.5-4'],
  stop: ['M13.75 8a5.75 5.75 0 1 1-11.5 0 5.75 5.75 0 0 1 11.5 0z', 'M4 12 12 4'],
};

/**
 * 図の中の目立たせ方。今の状態 (黒い枠) / 次に移れる状態 / それ以外 (薄くする) /
 * 絞り込みで選んだ状態 (青い枠) / 絞り込みで選んでいない状態 (少し薄くする)
 */
type Emphasis = 'current' | 'next' | 'dim' | 'picked' | 'faint' | undefined;

interface NodeSpec {
  status: RequestStatus;
  icon: Icon;
  tone: Tone;
  x: number;
  y: number;
  w: number;
  h: number;
  /** true なら絵の下に名前 (横長の箱は絵の右に名前) */
  column: boolean;
  badge: number;
}

/** 進む順に並べた 5 つの状態。見送りは別に置く */
const MAIN: { status: RequestStatus; icon: Icon; tone: Tone }[] = [
  { status: 'draft', icon: 'pencil', tone: 'gray' },
  { status: 'submitted', icon: 'eye', tone: 'green' },
  { status: 'approved', icon: 'stamp', tone: 'blue' },
  { status: 'merged', icon: 'merge', tone: 'purple' },
  { status: 'purchased', icon: 'done', tone: 'deep' },
];
const CLOSED = { status: 'closed' as RequestStatus, icon: 'stop' as Icon, tone: 'red' as Tone };
const MAIN_INDEX = new Map(MAIN.map((m, i) => [m.status, i]));

/** 「今ここ」の札。(cx, cy) が札の中心 */
function HerePill({ cx, cy }: { cx: number; cy: number }) {
  return (
    <g>
      <rect x={cx - 34} y={cy - 13} width={68} height={26} rx={13} style={{ fill: 'var(--fg)' }} />
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" style={{ fill: 'var(--bg)', fontSize: 13, fontWeight: 700 }}>今ここ</text>
    </g>
  );
}

/** 箱の右上に出す件数 */
function CountPill({ x, y, count }: { x: number; y: number; count: number }) {
  const w = Math.max(28, String(count).length * 9 + 16);
  return (
    <g>
      <rect x={x - w / 2} y={y - 12} width={w} height={24} rx={12} style={{ fill: 'var(--bg)', stroke: 'var(--border)' }} strokeWidth={1.5} />
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" style={{ fill: 'var(--fg)', fontSize: 13, fontWeight: 700 }}>{count}</text>
    </g>
  );
}

function Node({ n, emphasis, count }: { n: NodeSpec; emphasis?: Emphasis; count?: number }) {
  const t = TONE[n.tone];
  const k = n.badge / 28;
  const label = STATUS_LABEL[n.status];
  // 名前の幅の目安 (15px の全角で 1 文字 15)
  const textW = label.length * 15;
  const bx = n.column ? n.x + n.w / 2 : n.x + (n.w - (n.badge + 10 + textW)) / 2 + n.badge / 2;
  const by = n.column ? n.y + (n.h - (n.badge + 8 + 20)) / 2 + n.badge / 2 : n.y + n.h / 2;
  return (
    <g opacity={emphasis === 'dim' ? 0.3 : emphasis === 'faint' ? 0.45 : 1}>
      {(emphasis === 'current' || emphasis === 'picked') && (
        <rect
          x={n.x - 5}
          y={n.y - 5}
          width={n.w + 10}
          height={n.h + 10}
          rx={18}
          fill="none"
          style={{ stroke: emphasis === 'current' ? 'var(--fg)' : 'var(--accent)' }}
          strokeWidth={3}
        />
      )}
      <rect x={n.x + 1} y={n.y + 1} width={n.w - 2} height={n.h - 2} rx={14} style={{ fill: t.bg, stroke: t.border }} strokeWidth={2} />
      <circle cx={bx} cy={by} r={n.badge / 2} style={{ fill: t.badge }} />
      <g
        transform={`translate(${bx - 8 * k} ${by - 8 * k}) scale(${k})`}
        style={{ stroke: t.ink }}
        fill="none"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {ICON_PATH[n.icon].map((d) => <path key={d} d={d} />)}
      </g>
      <text
        x={n.column ? bx : bx + n.badge / 2 + 10}
        y={n.column ? by + n.badge / 2 + 8 + 10 : by}
        textAnchor={n.column ? 'middle' : 'start'}
        dominantBaseline="central"
        style={{ fill: t.text, fontSize: 15, fontWeight: 700 }}
      >
        {label}
      </text>
      {count !== undefined && <CountPill x={n.x + n.w - 8} y={n.y + 2} count={count} />}
    </g>
  );
}

type Ink = 'gray' | 'red' | 'fg';
const INK: Record<Ink, string> = { gray: 'var(--muted)', red: 'var(--closed)', fg: 'var(--fg)' };

/** 線 (points をつなぐ折れ線)。head なら最後に矢じり。bold は次に移れる道 */
function Line({ points, ink, dashed, head, marker, bold }: { points: [number, number][]; ink: Ink; dashed?: boolean; head?: boolean; marker: string; bold?: boolean }) {
  return (
    <polyline
      points={points.map((p) => p.join(',')).join(' ')}
      fill="none"
      style={{ stroke: INK[ink] }}
      strokeWidth={bold ? 3.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dashed ? (bold ? '8 7' : '6 6') : undefined}
      markerEnd={head ? `url(#${marker}-${ink}${bold ? '-b' : ''})` : undefined}
    />
  );
}

function Markers({ id }: { id: string }) {
  return (
    <defs>
      {(Object.keys(INK) as Ink[]).flatMap((c) => [8, 14].map((size) => (
        <marker
          key={`${c}-${size}`}
          id={`${id}-${c}${size > 8 ? '-b' : ''}`}
          viewBox="0 0 8 8"
          refX="6"
          refY="4"
          markerWidth={size}
          markerHeight={size}
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path d="M0 0 L8 4 L0 8 Z" style={{ fill: INK[c] }} />
        </marker>
      )))}
    </defs>
  );
}

const LABEL_STYLE = { fill: 'var(--muted)', fontSize: 13, fontWeight: 600 } as const;
const BOLD_LABEL_STYLE = { fill: 'var(--fg)', fontSize: 13, fontWeight: 700 } as const;
const DESCRIPTION =
  '稟議は、下書き、申請/確認、承認、マージ、完了の順に進みます。申請/確認・承認・マージの途中で却下か取り下げになると見送りになり、再開すると申請/確認に戻ります。';

/** 今の状態と、次に移れる状態。指定すると、それ以外を薄くして道を太くする */
export interface FlowFocus {
  current: RequestStatus;
  next: RequestStatus[];
}

/**
 * 図の箱を押して使うとき (一覧の絞り込み・ダッシュボード・詳細の段の切り替え)。
 * 箱の上に、押せるリンクを重ねる
 */
export interface FlowNav {
  /** 箱ごとのリンク先 */
  href: Partial<Record<RequestStatus, string>>;
  /** 箱ごとの読み上げ・ツールチップ */
  title: Partial<Record<RequestStatus, string>>;
  /** 箱の右上に出す件数 */
  counts?: Partial<Record<RequestStatus, number>>;
  /** 絞り込みで選んでいる箱 (青い枠)。ほかの箱は少し薄くする */
  picked?: RequestStatus | null;
  /** 詳細で選んでいる段の箱。後ろに帯を敷く */
  band?: RequestStatus[];
}

function describe(focus?: FlowFocus): string {
  if (!focus) return DESCRIPTION;
  const now = `今は${STATUS_LABEL[focus.current]}です。`;
  if (focus.next.length === 0) return `${now}ここで終わりです。`;
  return `${now}次に移れるのは、${focus.next.map((s) => STATUS_LABEL[s]).join('、')}です。`;
}

function emphasisOf(status: RequestStatus, focus?: FlowFocus, nav?: FlowNav): Emphasis {
  if (focus) {
    if (status === focus.current) return 'current';
    return focus.next.includes(status) ? 'next' : 'dim';
  }
  if (nav?.picked) return status === nav.picked ? 'picked' : 'faint';
  return undefined;
}

/** 線をどこまで薄くするか (今の状態や絞り込みを目立たせるとき) */
function lineOpacity(focus?: FlowFocus, nav?: FlowNav): number {
  if (focus) return 0.3;
  return nav?.picked ? 0.45 : 1;
}

/** 承認・マージから申請/確認へ戻る道 (「承認したらしてほしいこと」が済んでいないとき)。図に常に描くほどではないので、移れるときだけ描く */
function hasBackPath(focus?: FlowFocus): boolean {
  return !!focus && (focus.current === 'approved' || focus.current === 'merged') && focus.next.includes('submitted');
}

/** 選んでいる段の帯 (箱の後ろに敷く) */
function Band({ nodes, statuses, pad }: { nodes: NodeSpec[]; statuses?: RequestStatus[]; pad: number }) {
  const picked = nodes.filter((n) => statuses?.includes(n.status));
  if (picked.length === 0) return null;
  const x = Math.min(...picked.map((n) => n.x)) - pad;
  const y = Math.min(...picked.map((n) => n.y)) - pad;
  const w = Math.max(...picked.map((n) => n.x + n.w)) + pad - x;
  const h = Math.max(...picked.map((n) => n.y + n.h)) + pad - y;
  // 枠線は引かない (箱に入る矢印や点線と重ならないように、塗りだけにする)
  return <rect x={x} y={y} width={w} height={h} rx={18} style={{ fill: 'var(--accent-subtle)' }} />;
}

/** 図と、箱の上に重ねるリンク。リンクの位置は viewBox に対する割合で決める (図の大きさが変わってもずれない) */
function Frame({
  className,
  width,
  height,
  nodes,
  focus,
  nav,
  children,
}: {
  className: string;
  width: number;
  height: number;
  nodes: NodeSpec[];
  focus?: FlowFocus;
  nav?: FlowNav;
  children: ReactNode;
}) {
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <div className={`flow-diagram ${className}`}>
      {/*
        幅・高さと縦横の比を明示する。flex の中で width: 100% / height: auto にしたとき、
        Safari は viewBox から高さを決めず (既定の 150px ほどになり)、図が枠からはみ出すため
      */}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        style={{ aspectRatio: `${width} / ${height}` }}
        overflow="visible"
        role="img"
        aria-label={describe(focus)}
      >
        {children}
      </svg>
      {nav &&
        nodes.map((n) => {
          const href = nav.href[n.status];
          if (!href) return null;
          const on = nav.picked === n.status || (!!nav.band?.includes(n.status) && !nav.picked);
          return (
            <Link
              key={n.status}
              href={href}
              scroll={false}
              className="flow-diagram-hit"
              aria-label={nav.title[n.status]}
              title={nav.title[n.status]}
              aria-current={on ? 'true' : undefined}
              style={{ left: pct(n.x, width), top: pct(n.y, height), width: pct(n.w, width), height: pct(n.h, height) }}
            />
          );
        })}
    </div>
  );
}

/** 横に並べた図 (広い画面) */
export function WideDiagram({ focus, nav, className = 'flow-guide-wide' }: { focus?: FlowFocus; nav?: FlowNav; className?: string }) {
  const id = useId().replace(/:/g, '');
  const top = 200;
  const lefts = [0, 222, 444, 666, 888];
  const nodes: NodeSpec[] = MAIN.map((m, i) => ({ ...m, x: lefts[i], y: top, w: 112, h: 96, column: true, badge: 44 }));
  const closed: NodeSpec = { ...CLOSED, x: 888, y: 72, w: 112, h: 96, column: true, badge: 44 };
  const cur = focus && MAIN_INDEX.get(focus.current);
  const back = hasBackPath(focus);
  // 図が使う高さ。起動時の図より下の余白を詰め、「今ここ」と戻る道のぶんだけ残す
  const height = focus ? (back ? 372 : 324) : nav ? 316 : 448;
  const all = [...nodes, closed];
  const here = focus && all.find((n) => n.status === focus.current);
  return (
    <Frame className={className} width={1000} height={height} nodes={all} focus={focus} nav={nav}>
      <Markers id={id} />
      <Band nodes={all} statuses={nav?.band} pad={10} />
      <g opacity={lineOpacity(focus, nav)}>
        {lefts.slice(0, -1).map((x, i) => (
          <Line key={x} points={[[x + 112, 248], [lefts[i + 1] - 4, 248]]} ink="gray" head marker={id} />
        ))}
        {[278, 500, 722].map((x) => <Line key={x} points={[[x, top], [x, 120]]} ink="red" dashed marker={id} />)}
        <Line points={[[278, 120], [884, 120]]} ink="red" dashed head marker={id} />
        <Line points={[[944, 72], [944, 24], [244, 24], [244, top - 4]]} ink="gray" dashed head marker={id} />
      </g>
      <text x={594} y={44} textAnchor="middle" dominantBaseline="central" style={focus?.current === 'closed' ? BOLD_LABEL_STYLE : LABEL_STYLE}>再開</text>
      {/* 次に移れる道 */}
      {focus && cur !== undefined && cur < 4 && focus.next.includes(MAIN[cur + 1].status) && (
        <Line points={[[lefts[cur] + 112, 248], [lefts[cur + 1] - 4, 248]]} ink="fg" head bold marker={id} />
      )}
      {focus && cur !== undefined && focus.next.includes('closed') && (
        <Line points={[[lefts[cur] + 56, top], [lefts[cur] + 56, 120], [884, 120]]} ink="red" dashed head bold marker={id} />
      )}
      {focus?.current === 'closed' && (
        <Line points={[[944, 72], [944, 24], [244, 24], [244, top - 4]]} ink="fg" dashed head bold marker={id} />
      )}
      {back && cur !== undefined && (
        <>
          <Line points={[[lefts[cur] + 14, 302], [lefts[cur] + 14, 340], [320, 340], [320, 300]]} ink="fg" dashed head bold marker={id} />
          <text x={(lefts[cur] + 14 + 320) / 2} y={358} textAnchor="middle" dominantBaseline="central" style={BOLD_LABEL_STYLE}>戻す</text>
        </>
      )}
      {all.map((n) => <Node key={n.status} n={n} emphasis={emphasisOf(n.status, focus, nav)} count={nav?.counts?.[n.status]} />)}
      {here && <HerePill cx={here.x + here.w / 2} cy={here.y + here.h + 4} />}
    </Frame>
  );
}

/** 縦に並べた図 (スマートフォン) */
export function NarrowDiagram({ focus, nav, className = 'flow-guide-narrow' }: { focus?: FlowFocus; nav?: FlowNav; className?: string }) {
  const id = useId().replace(/:/g, '');
  const tops = [16, 104, 192, 280, 368];
  const nodes: NodeSpec[] = MAIN.map((m, i) => ({ ...m, x: 40, y: tops[i], w: 148, h: 52, column: false, badge: 32 }));
  const closed: NodeSpec = { ...CLOSED, x: 232, y: 432, w: 124, h: 52, column: false, badge: 32 };
  const all = [...nodes, closed];
  const cur = focus && MAIN_INDEX.get(focus.current);
  const back = hasBackPath(focus);
  return (
    <Frame className={className} width={358} height={496} nodes={all} focus={focus} nav={nav}>
      <Markers id={id} />
      <Band nodes={all} statuses={nav?.band} pad={6} />
      <g opacity={lineOpacity(focus, nav)}>
        {tops.slice(0, -1).map((y, i) => (
          <Line key={y} points={[[114, y + 52], [114, tops[i + 1] - 4]]} ink="gray" head marker={id} />
        ))}
        {[130, 218, 306].map((y) => <Line key={y} points={[[16, y], [40, y]]} ink="red" dashed marker={id} />)}
        <Line points={[[16, 130], [16, 458], [228, 458]]} ink="red" dashed head marker={id} />
        <Line points={[[340, 432], [340, 84], [150, 84], [150, 100]]} ink="gray" dashed head marker={id} />
      </g>
      <text x={328} y={258} textAnchor="end" dominantBaseline="central" style={focus?.current === 'closed' ? BOLD_LABEL_STYLE : LABEL_STYLE}>再開</text>
      {focus && cur !== undefined && cur < 4 && focus.next.includes(MAIN[cur + 1].status) && (
        <Line points={[[114, tops[cur] + 52], [114, tops[cur + 1] - 4]]} ink="fg" head bold marker={id} />
      )}
      {focus && cur !== undefined && focus.next.includes('closed') && (
        <Line points={[[40, tops[cur] + 26], [16, tops[cur] + 26], [16, 458], [228, 458]]} ink="red" dashed head bold marker={id} />
      )}
      {focus?.current === 'closed' && (
        <Line points={[[340, 432], [340, 84], [150, 84], [150, 100]]} ink="fg" dashed head bold marker={id} />
      )}
      {back && cur !== undefined && (
        <>
          <Line points={[[196, tops[cur] + 46], [286, tops[cur] + 46], [286, 140], [192, 140]]} ink="fg" dashed head bold marker={id} />
          <text x={294} y={(tops[cur] + 46 + 140) / 2} dominantBaseline="central" style={BOLD_LABEL_STYLE}>戻す</text>
        </>
      )}
      {all.map((n) => <Node key={n.status} n={n} emphasis={emphasisOf(n.status, focus, nav)} count={nav?.counts?.[n.status]} />)}
      {/* 「今ここ」は、見送りなら箱の上、ほかは箱の右に置く */}
      {focus && focus.current === 'closed' && <HerePill cx={294} cy={408} />}
      {focus && cur !== undefined && <HerePill cx={230} cy={tops[cur] + 22} />}
    </Frame>
  );
}
