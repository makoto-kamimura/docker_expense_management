import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { PAID_LABEL, quotaText } from '@/paid-use';
import { STATUS_GROUP, statusHint, statusLabel, type RequestStatus } from '@/types';

// Web (globals.css) と同じ GitHub (Primer) の配色。ライト / ダークの2組を持ち、applyPalette で切り替える
const LIGHT = {
  fg: '#1f2328',
  muted: '#59636e',
  border: '#d1d9e0',
  borderMuted: '#d1d9e0b3',
  bg: '#f6f8fa',
  card: '#ffffff',
  accent: '#0969da',
  green: '#1f883d',
  yellow: '#9a6700',
  red: '#d1242f',
  purple: '#8250df',
  gray: '#59636e',
  closed: '#cf222e',
  neutralSubtle: '#eff2f5',
  accentSubtle: '#ddf4ff',
  dangerSubtle: '#ffebe9',
  dangerFg: '#82071e',
  successSubtle: '#dafbe1',
  successFg: '#116329',
  successBorder: '#4ac26b',
  doneSubtle: '#fbefff',
  doneBorder: '#c297ff',
  /** 完了 (濃い紫。マージの紫と見分ける) */
  complete: '#512a97',
  attentionSubtle: '#fff8c5',
  attentionBorder: '#d4a72c',
  attentionBorderMuted: '#d4a72c66',
  severe: '#bc4c00',
  /** 利用料がかかり、回数に上限がある機能 (この色はほかに使わない。README 8.9 節) */
  pink: '#bf3989',
  pinkSubtle: '#ffeff7',
  underline: '#fd8c73',
  /** 草グラフの濃さ 0〜4 */
  contrib: ['#eff2f5', '#aceebb', '#4ac26b', '#2da44e', '#116329'],
};
type Palette = typeof LIGHT;

// GitHub の Dark 配色
const DARK: Palette = {
  fg: '#f0f6fc',
  muted: '#9198a1',
  border: '#3d444d',
  borderMuted: '#3d444db3',
  bg: '#151b23',
  card: '#0d1117',
  accent: '#4493f8',
  green: '#238636',
  yellow: '#d29922',
  red: '#f85149',
  purple: '#8957e5',
  gray: '#9198a1',
  closed: '#da3633',
  neutralSubtle: '#262c36',
  accentSubtle: '#388bfd26',
  dangerSubtle: '#f8514926',
  dangerFg: '#ff7b72',
  successSubtle: '#2ea04326',
  successFg: '#3fb950',
  successBorder: '#238636',
  doneSubtle: '#ab7df826',
  doneBorder: '#8957e5',
  complete: '#6e40c9',
  attentionSubtle: '#bb800926',
  attentionBorder: '#bb8009',
  attentionBorderMuted: '#bb800966',
  severe: '#db6d28',
  pink: '#db61a2',
  pinkSubtle: '#db61a21a',
  underline: '#f78166',
  contrib: ['#151b23', '#033a16', '#196c2e', '#2ea043', '#56d364'],
};

/** 今のテーマの色。画面は描画のたびにここを読むので、切り替えたあと描き直せば新しい色になる */
export const C: Palette = { ...LIGHT };

/** テーマの色に切り替える (src/theme.ts から呼ぶ) */
export function applyPalette(scheme: 'light' | 'dark') {
  Object.assign(C, scheme === 'dark' ? DARK : LIGHT);
  Object.assign(s, StyleSheet.create(makeStyles()));
}

// 状態の色: 下書き = 灰 / 申請/確認 = 緑 / 承認 = 青 / マージ = 紫 / 完了 = 濃い紫 / 見送り = 赤
export function statusColor(status: RequestStatus): string {
  const group = { draft: C.gray, open: C.green, approved: C.accent, merged: C.purple, done: C.complete, closed: C.closed };
  return group[STATUS_GROUP[status]];
}

/** 状態のラベル。myTurn なら「あなた待ち」を添える */
export function StatusBadge({ status, hint, myTurn }: {
  status: RequestStatus;
  hint?: boolean;
  myTurn?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <Text style={[s.status, { backgroundColor: statusColor(status) }]}>{statusLabel(status)}</Text>
      {myTurn && <TurnChip />}
      {hint && <Text style={s.ja}>{statusHint(status)}</Text>}
    </View>
  );
}

/** 次に動くのが自分であることの印 */
export function TurnChip({ label = '→ あなた待ち' }: { label?: string }) {
  return (
    <Text style={{ color: C.yellow, backgroundColor: C.attentionSubtle, borderColor: C.attentionBorderMuted, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, fontSize: 12, fontWeight: '700', overflow: 'hidden' }}>
      {label}
    </Text>
  );
}

/** 利用料がかかり、回数に上限がある機能の印と、今月の残りの回数 */
export function PaidUse({ quota }: { quota: Parameters<typeof quotaText>[0] | null }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <Text style={{ color: C.pink, backgroundColor: C.pinkSubtle, borderColor: C.pink, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, fontSize: 12, fontWeight: '500', overflow: 'hidden' }}>
        {PAID_LABEL}
      </Text>
      {quota && <Text style={{ color: C.fg, fontSize: 12 }}>{quotaText(quota)}</Text>}
    </View>
  );
}

export function Avatar({ name, size = 24 }: { name: string; size?: number }) {
  return (
    <View style={[s.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={{ color: C.muted, fontWeight: '600', fontSize: size * 0.45 }}>
        {name.trim().charAt(0).toUpperCase() || '?'}
      </Text>
    </View>
  );
}

type Variant = 'default' | 'primary' | 'merge' | 'danger' | 'blue' | 'paid';
function variantColors(v: Variant): { bg: string; fg: string; border: string } {
  switch (v) {
    case 'primary': return { bg: C.green, fg: '#fff', border: C.green };
    case 'merge': return { bg: C.purple, fg: '#fff', border: C.purple };
    case 'danger': return { bg: C.card, fg: C.red, border: C.border };
    case 'blue': return { bg: C.accent, fg: '#fff', border: C.accent };
    case 'paid': return { bg: C.pinkSubtle, fg: C.pink, border: C.pink };
    default: return { bg: C.bg, fg: C.fg, border: C.border };
  }
}

export function Button({
  title,
  onPress,
  variant = 'default',
  disabled,
  busy,
  size = 'md',
  style,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  busy?: boolean;
  /** sm = 画面上部のナビゲーションなど、控えめに置くボタン */
  size?: 'md' | 'sm';
  style?: ViewStyle;
  /** title が記号だけのときに、読み上げ用の言葉を渡す */
  accessibilityLabel?: string;
}) {
  const v = variantColors(variant);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        s.btn,
        size === 'sm' && s.btnSm,
        { backgroundColor: v.bg, borderColor: v.border, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={v.fg} /> : <Text style={[s.btnText, size === 'sm' && s.btnTextSm, { color: v.fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Card({
  title,
  ja,
  badge,
  right,
  children,
}: {
  title?: string;
  ja?: string;
  /** 見出しのすぐ横に置くもの (書き足すと良いことの印など) */
  badge?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <View style={s.card}>
      {title && (
        <View style={s.cardHead}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
            <Text style={s.cardTitle}>
              {title} {ja && <Text style={s.ja}>{ja}</Text>}
            </Text>
            {badge}
          </View>
          {right}
        </View>
      )}
      <View style={s.cardBody}>{children}</View>
    </View>
  );
}

export function Fact({ label, value, last }: { label: string; value: React.ReactNode; last?: boolean }) {
  return (
    <View style={[s.fact, last && { borderBottomWidth: 0 }]}>
      <Text style={s.factLabel}>{label}</Text>
      {typeof value === 'string' ? <Text style={s.factValue}>{value}</Text> : <View style={{ flex: 1 }}>{value}</View>}
    </View>
  );
}

const makeStyles = () => ({
  screen: { flex: 1, backgroundColor: C.card },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },
  status: { color: '#fff', fontWeight: '500', fontSize: 13, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  ja: { color: C.muted, fontSize: 12, fontWeight: '400' },
  muted: { color: C.muted, fontSize: 13 },
  avatar: { backgroundColor: C.bg, borderColor: C.border, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btn: { borderWidth: 1, borderRadius: 6, paddingVertical: 10, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  btnText: { fontWeight: '600', fontSize: 14 },
  btnSm: { paddingVertical: 6, paddingHorizontal: 10, minHeight: 32 },
  btnTextSm: { fontSize: 13 },
  card: { backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 6, marginBottom: 12, overflow: 'hidden' },
  cardHead: { backgroundColor: C.bg, borderBottomColor: C.borderMuted, borderBottomWidth: 1, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontWeight: '600', fontSize: 15, color: C.fg, flexShrink: 1 },
  cardBody: { padding: 14 },
  fact: { flexDirection: 'row', paddingVertical: 6, borderBottomColor: C.borderMuted, borderBottomWidth: 1, gap: 12 },
  factLabel: { width: 110, color: C.muted, fontSize: 13 },
  factValue: { flex: 1, color: C.fg, fontSize: 14 },
  label: { fontSize: 13, fontWeight: '600', color: C.fg, marginTop: 12, marginBottom: 4 },
  input: { backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, color: C.fg },
  multi: { minHeight: 90, textAlignVertical: 'top' },
  link: { color: C.accent },
  error: { backgroundColor: C.dangerSubtle, color: C.red, padding: 10, borderRadius: 6, marginBottom: 12, overflow: 'hidden' },
  chip: { borderColor: C.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: C.card },
  chipOn: { borderColor: C.accent, backgroundColor: C.accentSubtle },
  chipText: { fontSize: 13, color: C.fg },
  chipTextOn: { color: C.accent, fontWeight: '700' },
}) as const;

export const s = StyleSheet.create(makeStyles());
