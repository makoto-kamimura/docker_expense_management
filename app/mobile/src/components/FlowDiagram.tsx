import { Pressable, Text, View } from 'react-native';
import { FLOW_PHASES, PHASE_STATUSES, currentPhase, flowSteps, phaseOfStatus, type FlowPhase } from '@/format';
import { STATUS_FILTERS, nextStatuses, statusLabel, type RequestCounts, type RequestDetail, type RequestStatus, type StatusFilterKey } from '@/types';
import { C, StatusBadge, TurnChip, s } from './ui';

type Tone = 'gray' | 'green' | 'blue' | 'purple' | 'deep' | 'red';

/** 状態の色 (StatusBadge と同じ。描画のたびに今のテーマの色を読む) */
function tone(t: Tone): { bg: string; border: string; badge: string; ink: string; text: string } {
  switch (t) {
    case 'gray': return { bg: C.neutralSubtle, border: C.border, badge: C.gray, ink: '#ffffff', text: C.fg };
    case 'green': return { bg: C.successSubtle, border: C.successBorder, badge: C.green, ink: '#ffffff', text: C.fg };
    case 'blue': return { bg: C.accentSubtle, border: C.accent, badge: C.accent, ink: '#ffffff', text: C.fg };
    case 'purple': return { bg: C.doneSubtle, border: C.doneBorder, badge: C.purple, ink: '#ffffff', text: C.fg };
    case 'deep': return { bg: C.complete, border: C.complete, badge: '#ffffff', ink: C.complete, text: '#ffffff' };
    case 'red': return { bg: C.dangerSubtle, border: C.closed, badge: C.closed, ink: '#ffffff', text: C.fg };
  }
}

const MAIN: { status: RequestStatus; tone: Tone }[] = [
  { status: 'draft', tone: 'gray' },
  { status: 'submitted', tone: 'green' },
  { status: 'approved', tone: 'blue' },
  { status: 'merged', tone: 'purple' },
  { status: 'purchased', tone: 'deep' },
];
const DESCRIPTION =
  '稟議は、下書き、申請/確認、承認、マージ、完了の順に進みます。申請/確認・承認・マージの途中で却下か取り下げになると見送りになり、再開すると申請/確認に戻ります。';

// 図の大きさと置き場所 (いちばん狭いスマートフォンの幅に収まる 288)
const W = 288;
const H = 420;
const NODE = { x: 28, w: 140, h: 48 };
const TOPS = [0, 80, 160, 240, 320];
const CX = NODE.x + NODE.w / 2;
const CLOSED = { x: 180, y: 372, w: 104, h: 48 };

/** 今の状態と、次に移れる状態。指定すると、それ以外を薄くして道を太くする */
export interface FlowFocus {
  current: RequestStatus;
  next: RequestStatus[];
}

/** 図の箱を押して使うとき (一覧の絞り込み・ダッシュボード・詳細の段の切り替え。Web の FlowNav と同じ) */
export interface FlowNav {
  /** 箱を押したとき (指定のない箱は押せない) */
  onPress: Partial<Record<RequestStatus, () => void>>;
  /** 箱ごとの読み上げ */
  label: Partial<Record<RequestStatus, string>>;
  /** 箱の右上に出す件数 */
  counts?: Partial<Record<RequestStatus, number>>;
  /** 絞り込みで選んでいる箱 (青い枠)。ほかの箱は少し薄くする */
  picked?: RequestStatus | null;
  /** 詳細で選んでいる段の箱。後ろに帯を敷く */
  band?: RequestStatus[];
}

/** 今の状態 (黒い枠) / 次に移れる状態 / それ以外 (薄く) / 絞り込みで選んだ状態 (青い枠) / 選んでいない状態 (少し薄く) */
type Emphasis = 'current' | 'next' | 'dim' | 'picked' | 'faint' | undefined;

function emphasisOf(status: RequestStatus, focus?: FlowFocus, nav?: FlowNav): Emphasis {
  if (focus) {
    if (status === focus.current) return 'current';
    return focus.next.includes(status) ? 'next' : 'dim';
  }
  if (nav?.picked) return status === nav.picked ? 'picked' : 'faint';
  return undefined;
}

function describe(focus?: FlowFocus): string {
  if (!focus) return DESCRIPTION;
  const now = `今は${statusLabel(focus.current)}です。`;
  if (focus.next.length === 0) return `${now}ここで終わりです。`;
  return `${now}次に移れるのは、${focus.next.map(statusLabel).join('、')}です。`;
}

function Node({ x, y, w, h, label, mark, t, emphasis, count, onPress, a11y, on }: {
  x: number; y: number; w: number; h: number; label: string; mark: string; t: Tone; emphasis?: Emphasis;
  count?: number; onPress?: () => void; a11y?: string; on?: boolean;
}) {
  const c = tone(t);
  const ring = emphasis === 'current' ? C.fg : emphasis === 'picked' ? C.accent : null;
  const box = (
    <View
      style={{
        width: w, height: h, borderRadius: 12, borderWidth: 2,
        borderColor: c.border, backgroundColor: c.bg, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 10,
        opacity: emphasis === 'dim' ? 0.3 : emphasis === 'faint' ? 0.45 : 1,
      }}
    >
      <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c.badge, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: c.ink, fontWeight: '700', fontSize: 14 }}>{mark}</Text>
      </View>
      <Text style={{ color: c.text, fontWeight: '700', fontSize: 15 }}>{label}</Text>
    </View>
  );
  return (
    <>
      {ring && (
        <View style={{ position: 'absolute', left: x - 4, top: y - 4, width: w + 8, height: h + 8, borderRadius: 15, borderWidth: 3, borderColor: ring }} />
      )}
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={a11y ?? label}
          accessibilityState={{ selected: !!on }}
          style={({ pressed }) => ({ position: 'absolute', left: x, top: y, opacity: pressed ? 0.6 : 1 })}
        >
          {box}
        </Pressable>
      ) : (
        <View style={{ position: 'absolute', left: x, top: y }}>{box}</View>
      )}
      {count !== undefined && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute', left: x + w - 22, top: y - 10, minWidth: 26, height: 22, paddingHorizontal: 6, borderRadius: 11,
            backgroundColor: C.card, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center',
            opacity: emphasis === 'faint' ? 0.6 : 1,
          }}
        >
          <Text style={{ color: C.fg, fontSize: 12, fontWeight: '700' }}>{count}</Text>
        </View>
      )}
    </>
  );
}

/** 詳細で選んでいる段の帯 (箱の後ろに敷く) */
function Band({ statuses }: { statuses?: RequestStatus[] }) {
  const rows = MAIN.map((m, i) => ({ ...m, top: TOPS[i] })).filter((m) => statuses?.includes(m.status));
  if (rows.length === 0) return null;
  const top = Math.min(...rows.map((r) => r.top)) - 6;
  const bottom = Math.max(...rows.map((r) => r.top)) + NODE.h + 6;
  // 枠線は引かない (箱に入る矢印や点線と重ならないように、塗りだけにする)
  return (
    <View
      style={{
        position: 'absolute', left: NODE.x - 6, top, width: NODE.w + 12, height: bottom - top, borderRadius: 16,
        backgroundColor: C.accentSubtle,
      }}
    />
  );
}

/** 「今ここ」の札。(x, y) が左上 */
function HerePill({ x, y }: { x: number; y: number }) {
  return (
    <View style={{ position: 'absolute', left: x, top: y, width: 60, height: 22, borderRadius: 11, backgroundColor: C.fg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: C.card, fontSize: 12, fontWeight: '700' }}>今ここ</Text>
    </View>
  );
}

/** 実線 (縦か横)。t は線の太さ */
function Bar({ x, y, len, vertical, color, t = 2 }: { x: number; y: number; len: number; vertical?: boolean; color: string; t?: number }) {
  return (
    <View
      style={vertical
        ? { position: 'absolute', left: x - t / 2, top: y, width: t, height: len, backgroundColor: color }
        : { position: 'absolute', left: x, top: y - t / 2, width: len, height: t, backgroundColor: color }}
    />
  );
}

/** 点線 (縦か横)。片側だけの点線の枠は端末によって実線になるので、短い線を並べて描く */
function Dash({ x, y, len, vertical, color, t = 2 }: { x: number; y: number; len: number; vertical?: boolean; color: string; t?: number }) {
  const n = Math.max(1, Math.floor((len + 4) / 10));
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const d = Math.min(6, len - i * 10);
        return vertical
          ? <View key={i} style={{ position: 'absolute', left: x - t / 2, top: y + i * 10, width: t, height: d, backgroundColor: color }} />
          : <View key={i} style={{ position: 'absolute', left: x + i * 10, top: y - t / 2, width: d, height: t, backgroundColor: color }} />;
      })}
    </>
  );
}

/** 矢じり。(x, y) が先端。k で大きさを変える */
function Head({ x, y, dir, color, k = 1 }: { x: number; y: number; dir: 'down' | 'right' | 'left'; color: string; k?: number }) {
  const a = 5 * k;
  const b = 7 * k;
  if (dir === 'down') {
    return (
      <View
        style={{
          position: 'absolute', left: x - a, top: y - b, width: 0, height: 0,
          borderLeftWidth: a, borderRightWidth: a, borderTopWidth: b,
          borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: color,
        }}
      />
    );
  }
  return (
    <View
      style={{
        position: 'absolute', left: dir === 'right' ? x - b : x, top: y - a, width: 0, height: 0,
        borderTopWidth: a, borderBottomWidth: a,
        ...(dir === 'right' ? { borderLeftWidth: b, borderLeftColor: color } : { borderRightWidth: b, borderRightColor: color }),
        borderTopColor: 'transparent', borderBottomColor: 'transparent',
      }}
    />
  );
}

/**
 * 縦に並べた稟議の流れの図 (Web のスマートフォン向けの図と同じ並び)。focus を渡すと今の状態と次に移れる道を目立たせ、
 * nav を渡すと箱を押せるようにする。scale で図ごと縮める
 */
export function Diagram({ focus, nav, scale = 1 }: { focus?: FlowFocus; nav?: FlowNav; scale?: number }) {
  if (scale !== 1) {
    // 縮めた大きさの枠に、元の大きさの図を縮めて収める (transform は中心で縮むので、ずれのぶん位置を戻す)
    return (
      <View style={{ width: W * scale, height: H * scale, alignSelf: 'center' }}>
        <View style={{ position: 'absolute', left: (W * scale - W) / 2, top: (H * scale - H) / 2, transform: [{ scale }] }}>
          <Diagram focus={focus} nav={nav} />
        </View>
      </View>
    );
  }
  const gray = C.muted;
  const red = C.closed;
  const ink = C.fg;
  const busY = CLOSED.y + CLOSED.h / 2;
  const reopenX = CLOSED.x + CLOSED.w - 18;
  const cur = focus ? MAIN.findIndex((m) => m.status === focus.current) : -1;
  const back = cur >= 0 && (focus!.current === 'approved' || focus!.current === 'merged') && focus!.next.includes('submitted');
  const reopen = (color: string, t?: number, k?: number) => (
    <>
      <Dash x={reopenX} y={60} len={CLOSED.y - 60} vertical color={color} t={t} />
      <Dash x={130} y={60} len={reopenX - 130} color={color} t={t} />
      <Dash x={130} y={60} len={TOPS[1] - 60 - 8} vertical color={color} t={t} />
      <Head x={130} y={TOPS[1] - 1} dir="down" color={color} k={k} />
    </>
  );
  return (
    // 押せる箱があるときは、図を 1 つの画像としてまとめない (箱ごとに読み上げて押せるように)
    <View
      accessible={!nav}
      accessibilityRole={nav ? undefined : 'image'}
      accessibilityLabel={nav ? undefined : describe(focus)}
      style={{ width: W, height: H, alignSelf: 'center' }}
    >
      <Band statuses={nav?.band} />
      <View style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, opacity: focus ? 0.3 : nav?.picked ? 0.45 : 1 }}>
        {TOPS.slice(0, -1).map((y, i) => (
          <View key={y}>
            <Bar x={CX} y={y + NODE.h} len={TOPS[i + 1] - y - NODE.h - 8} vertical color={gray} />
            <Head x={CX} y={TOPS[i + 1] - 1} dir="down" color={gray} />
          </View>
        ))}
        {/* 申請/確認・承認・マージから見送りへ (却下・取り下げ) */}
        {[1, 2, 3].map((i) => <Dash key={i} x={10} y={TOPS[i] + NODE.h / 2} len={NODE.x - 10} color={red} />)}
        <Dash x={10} y={TOPS[1] + NODE.h / 2} len={busY - TOPS[1] - NODE.h / 2} vertical color={red} />
        <Dash x={10} y={busY} len={CLOSED.x - 10 - 8} color={red} />
        <Head x={CLOSED.x - 1} y={busY} dir="right" color={red} />
        {/* 見送りから申請/確認へ (再開) */}
        {reopen(gray)}
      </View>
      <Text style={{ position: 'absolute', right: W - reopenX + 10, top: 296, color: focus?.current === 'closed' ? ink : gray, fontSize: 13, fontWeight: focus?.current === 'closed' ? '700' : '600' }}>再開</Text>
      {/* 次に移れる道 */}
      {cur >= 0 && cur < 4 && focus!.next.includes(MAIN[cur + 1].status) && (
        <>
          <Bar x={CX} y={TOPS[cur] + NODE.h + 4} len={TOPS[cur + 1] - TOPS[cur] - NODE.h - 14} vertical color={ink} t={3.5} />
          <Head x={CX} y={TOPS[cur + 1] - 1} dir="down" color={ink} k={1.4} />
        </>
      )}
      {cur >= 0 && focus!.next.includes('closed') && (
        <>
          <Dash x={10} y={TOPS[cur] + NODE.h / 2} len={NODE.x - 14} color={red} t={3.5} />
          <Dash x={10} y={TOPS[cur] + NODE.h / 2} len={busY - TOPS[cur] - NODE.h / 2} vertical color={red} t={3.5} />
          <Dash x={10} y={busY} len={CLOSED.x - 10 - 10} color={red} t={3.5} />
          <Head x={CLOSED.x - 1} y={busY} dir="right" color={red} k={1.4} />
        </>
      )}
      {focus?.current === 'closed' && reopen(ink, 3.5, 1.4)}
      {back && (
        <>
          <Dash x={174} y={TOPS[cur] + 40} len={82} color={ink} t={3.5} />
          <Dash x={256} y={TOPS[1] + 30} len={TOPS[cur] + 40 - TOPS[1] - 30} vertical color={ink} t={3.5} />
          <Dash x={180} y={TOPS[1] + 30} len={76} color={ink} t={3.5} />
          <Head x={NODE.x + NODE.w + 1} y={TOPS[1] + 30} dir="left" color={ink} k={1.4} />
          <Text style={{ position: 'absolute', right: W - 250, top: (TOPS[1] + 30 + TOPS[cur] + 40) / 2 - 9, color: ink, fontSize: 13, fontWeight: '700' }}>戻す</Text>
        </>
      )}
      {MAIN.map((m, i) => (
        <Node
          key={m.status}
          x={NODE.x}
          y={TOPS[i]}
          w={NODE.w}
          h={NODE.h}
          label={statusLabel(m.status)}
          mark={String(i + 1)}
          t={m.tone}
          emphasis={emphasisOf(m.status, focus, nav)}
          count={nav?.counts?.[m.status]}
          onPress={nav?.onPress[m.status]}
          a11y={nav?.label[m.status]}
          on={nav?.picked === m.status || (!nav?.picked && !!nav?.band?.includes(m.status))}
        />
      ))}
      <Node
        {...CLOSED}
        label={statusLabel('closed')}
        mark="×"
        t="red"
        emphasis={emphasisOf('closed', focus, nav)}
        count={nav?.counts?.closed}
        onPress={nav?.onPress.closed}
        a11y={nav?.label.closed}
        on={nav?.picked === 'closed'}
      />
      {/* 「今ここ」は、見送りなら箱の上、ほかは箱の右に置く */}
      {focus?.current === 'closed' && <HerePill x={CLOSED.x + (CLOSED.w - 60) / 2} y={CLOSED.y - 30} />}
      {cur >= 0 && <HerePill x={NODE.x + NODE.w + 8} y={TOPS[cur] + 6} />}
    </View>
  );
}

const ALL: RequestStatus[] = ['draft', 'submitted', 'approved', 'merged', 'purchased', 'closed'];

/**
 * 稟議の詳細の「稟議の流れ」の図 (Web の StatusMap と同じ)。今の状態に「今ここ」を付け、次に移れる状態と道だけを濃く描く。
 * 箱を押すと、その状態が入る段 (申請 → 承認 → 実行) の中身に切り替える。選んでいる段の箱の後ろに帯を敷き、
 * 図の下にその段で動く人を出す
 */
export function StatusMap({ d, meId, selected, onSelect }: { d: RequestDetail; meId: string; selected: FlowPhase; onSelect: (phase: FlowPhase) => void }) {
  const r = d.request;
  const focus: FlowFocus = { current: r.status, next: nextStatuses(r.status, !!r.approval_tasks?.trim()) };
  const steps = flowSteps(d);
  const step = steps.find((x) => x.phase === selected)!;
  // 今の段は「今ここ」で分かるので、帯は今の段と違う段を見ているときだけ敷く (枠と札に重ねない)
  const live = currentPhase(r);
  const nav: FlowNav = { onPress: {}, label: {}, band: selected === live ? undefined : PHASE_STATUSES[selected] };
  for (const st of ALL) {
    const ph = phaseOfStatus(st, r);
    if (!ph) continue;
    nav.onPress[st] = () => onSelect(ph);
    nav.label[st] = `${statusLabel(st)}：${FLOW_PHASES.indexOf(ph) + 1}. ${steps.find((x) => x.phase === ph)!.title}の中身を見る`;
  }
  const mine = step.state === 'current' && d.my_turn && step.people.some((p) => p.id === meId);
  return (
    <View style={s.card}>
      <View style={[s.cardHead, { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }]}>
        <Text style={[s.cardTitle, { marginRight: 6 }]}>稟議の流れ</Text>
        <Text style={s.muted}>今は</Text>
        <StatusBadge status={r.status} />
        {focus.next.length > 0 ? (
          <>
            <Text style={s.muted}>次は</Text>
            {focus.next.map((x) => <StatusBadge key={x} status={x} />)}
          </>
        ) : (
          <Text style={s.muted}>ここで終わりです</Text>
        )}
      </View>
      <View style={{ paddingVertical: 12 }}>
        <Diagram focus={focus} nav={nav} scale={0.9} />
      </View>
      <View style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 4, borderTopWidth: 1, borderTopColor: C.borderMuted }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <Text style={{ fontWeight: '700', color: C.fg }}>{FLOW_PHASES.indexOf(selected) + 1}. {step.title}</Text>
          <Text style={s.ja}>{step.note}</Text>
          {selected !== live && <Text style={s.ja}>（今の段ではありません）</Text>}
          {mine && <TurnChip />}
        </View>
        <Text style={s.muted}>{step.people.map((p) => p.name).join('、') || '未指定'}</Text>
        <Text style={s.ja}>箱を押すと、その段の中身に切り替わります</Text>
      </View>
    </View>
  );
}

/**
 * 状態で絞り込む流れの図 (一覧・ダッシュボード)。箱に件数を出し、押すと onPick を呼ぶ。
 * 選んでいる箱 (picked) をもう一度押すと null (絞り込みを外す)
 */
export function FlowFilter({ counts, picked, onPick, scale = 0.8 }: {
  counts: RequestCounts['status'] | null;
  picked: StatusFilterKey | null;
  onPick: (status: StatusFilterKey | null) => void;
  scale?: number;
}) {
  const nav: FlowNav = { onPress: {}, label: {}, counts: {}, picked };
  for (const f of STATUS_FILTERS) {
    const on = f.key === picked;
    nav.onPress[f.key] = () => onPick(on ? null : f.key);
    nav.label[f.key] = on ? `${f.label}の絞り込みを外す` : `${f.label}で絞り込む${counts ? `（${counts[f.key]} 件）` : ''}`;
    if (counts) nav.counts![f.key] = counts[f.key];
  }
  return <Diagram nav={nav} scale={scale} />;
}
