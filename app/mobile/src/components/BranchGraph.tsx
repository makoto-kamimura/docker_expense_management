import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { layoutGraph, type GraphBranch, type LaidBranch } from '@/graph';
import { STATUS_GROUP, statusLabel, type StatusGroup } from '@/types';
import { C, s } from './ui';

const ROW = 24;
const LANE = 14;
const x = (lane: number) => 8 + lane * LANE;
const y = (row: number) => ROW / 2 + row * ROW;
/** 畳んでいるときに出す行の数 */
const FOLDED_ROWS = 9;

/** 枝の色は、流れの図の状態と同じ (テーマで変わるので、描くときに読む) */
const colorOf = (g: StatusGroup) => ({ draft: C.gray, open: C.green, approved: C.accent, merged: C.purple, done: C.complete, closed: C.closed })[g];
const endColor = (b: LaidBranch) => colorOf(b.end === 'done' ? 'done' : b.end === 'closed' ? 'closed' : 'merged');
const END_TEXT = { merged: 'マージ', done: '完了', closed: '見送り' } as const;

/** 縦線・横線 (枝分かれと幹に戻るところは、Git のグラフの角を折った形で描く) */
function VLine({ lane, from, to, color, dashed }: { lane: number; from: number; to: number; color: string; dashed?: boolean }) {
  const top = Math.min(from, to);
  return (
    <View style={{ position: 'absolute', left: x(lane) - 1, top, width: 0, height: Math.abs(to - from), borderLeftWidth: 2, borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }} />
  );
}
function HLine({ a, b, at, color }: { a: number; b: number; at: number; color: string }) {
  return <View style={{ position: 'absolute', left: x(Math.min(a, b)), top: at - 1, width: Math.abs(x(b) - x(a)), height: 2, backgroundColor: color }} />;
}
function Dot({ lane, at, color, size = 7, ring }: { lane: number; at: number; color: string; size?: number; ring?: boolean }) {
  return (
    <View
      style={{
        position: 'absolute', left: x(lane) - size / 2, top: at - size / 2, width: size, height: size, borderRadius: size / 2,
        backgroundColor: ring ? C.card : color, borderWidth: ring ? 2.5 : 0, borderColor: color,
      }}
    />
  );
}

/**
 * 分岐のグラフ (Web の BranchGraph と同じ。README 8.6 節)。グループの幹から稟議ごとに枝が出て、マージで幹に戻り、
 * 見送りで途切れる。前回から引き継いだ枝は、前回が終わった点から出る。進行中の枝は一番上の「今」まで伸びる。長いときは畳み、「すべて表示」で広げる。名前を押すとその稟議を開く
 */
export function BranchGraph({ items }: { items: GraphBranch[] }) {
  const [all, setAll] = useState(false);
  const g = layoutGraph(items);
  const rows = all ? g.rows : g.rows.slice(0, FOLDED_ROWS);
  const height = rows.length * ROW;
  const width = x(g.lanes - 1) + 10;
  const clip = (v: number) => Math.min(v, height);
  return (
    <View style={{ marginBottom: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginBottom: 4 }}>
        <Text style={{ fontSize: 24, fontWeight: '700', color: C.green }}>{g.open}</Text>
        <Text style={{ color: C.fg }}>本の分岐が進行中</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>· 最近終わった {g.finished} 本</Text>
      </View>
      <View style={{ flexDirection: 'row' }}>
        {/* 線と点。畳んでいるときは、見えている行の下で切る */}
        <View style={{ width, height, overflow: 'hidden' }}>
          <VLine lane={0} from={y(0)} to={height} color={C.muted} />
          {g.branches.map((b) => {
            const c = colorOf(STATUS_GROUP[b.branch.status]);
            // 枝の根元: 引き継いだものは前回が終わった点の少し上、ほかは作った行の少し下
            const start = b.baseRow === null ? y(b.startRow) + ROW / 2 : y(b.baseRow) - ROW / 2;
            const top = b.end === 'open' ? y(0) : y(b.endRow);
            if (top >= height) return null;
            return (
              <View key={b.branch.id} style={{ position: 'absolute', left: 0, top: 0, width, height }}>
                <VLine lane={b.lane} from={top} to={clip(start)} color={c} dashed={b.branch.status === 'draft'} />
                {start <= height && <HLine a={b.from} b={b.lane} at={start} color={c} />}
                {/* 見送った前回の枝の先 (✕) から出るときは、そこまでつなぐ */}
                {b.baseRow !== null && b.from !== 0 && start <= height && <VLine lane={b.from} from={start} to={clip(y(b.baseRow))} color={c} />}
                {b.merged && <HLine a={0} b={b.lane} at={y(b.endRow)} color={c} />}
              </View>
            );
          })}
          <Dot lane={0} at={y(0)} color={C.muted} />
          {g.branches.map((b) => {
            const c = colorOf(STATUS_GROUP[b.branch.status]);
            return (
              <View key={b.branch.id} style={{ position: 'absolute', left: 0, top: 0, width, height }}>
                {y(b.startRow) < height && <Dot lane={b.lane} at={y(b.startRow)} color={c} />}
                {b.end === 'open' && <Dot lane={b.lane} at={y(0)} color={c} size={10} ring />}
                {b.merged && y(b.endRow) < height && <Dot lane={0} at={y(b.endRow)} color={endColor(b)} size={9} />}
                {b.end === 'closed' && !b.merged && y(b.endRow) < height && (
                  <Text style={{ position: 'absolute', left: x(b.lane) - 5, top: y(b.endRow) - 9, color: C.closed, fontWeight: '700', fontSize: 13 }}>✕</Text>
                )}
              </View>
            );
          })}
        </View>
        {/* 行の名前 */}
        <View style={{ flex: 1, marginLeft: 6 }}>
          {rows.map((row, i) => {
            if (row.kind === 'now') {
              return (
                <View key="now" style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={{ fontWeight: '700', color: C.fg }}>今</Text>
                  <Text style={s.muted}>main</Text>
                </View>
              );
            }
            const b = row.branch.branch;
            if (row.kind === 'fork') {
              return (
                <Pressable key={`f-${b.id}`} onPress={() => router.push(`/requests/${b.id}`)} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text numberOfLines={1} style={{ flexShrink: 1, fontWeight: '600', color: C.fg, fontSize: 13 }}>{b.title}</Text>
                  {b.parent_id && <Text style={[s.muted, { fontSize: 12 }]} accessibilityLabel="前回から引き継いだ稟議">⑂</Text>}
                  <Text style={{ fontSize: 11, fontWeight: '700', color: colorOf(STATUS_GROUP[b.status]) }}>{statusLabel(b.status)}</Text>
                </Pressable>
              );
            }
            const end = row.branch.end as keyof typeof END_TEXT;
            return (
              <View key={`e-${b.id}-${i}`} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ fontSize: 11, color: endColor(row.branch) }}>{END_TEXT[end]}</Text>
                <Text numberOfLines={1} style={[s.muted, { flexShrink: 1, fontSize: 11 }]}>{b.title}</Text>
              </View>
            );
          })}
        </View>
      </View>
      {g.rows.length > FOLDED_ROWS && (
        <Text style={[s.link, { marginTop: 4, fontSize: 12 }]} onPress={() => setAll((v) => !v)}>
          {all ? '畳む' : `すべて表示（${g.rows.length - FOLDED_ROWS} 行）`}
        </Text>
      )}
    </View>
  );
}
