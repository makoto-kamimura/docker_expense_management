import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { dayKey, money } from '@/format';
import { statusLabel, type RequestDetail, type RequestRef } from '@/types';
import { C, Card, s, statusColor } from './ui';

/** 前回・次回とのつながり (Web の BranchLog と同じ。README 8.4 節)。新しいものを上にして線でつなぐ。つながりがなければ出さない */
export function BranchLog({ d }: { d: RequestDetail }) {
  if (!d.parent && d.children.length === 0) return null;
  const rows: { key: string; name: string; ref: RequestRef | null }[] = [
    ...[...d.children].reverse().map((c) => ({ key: c.id, name: '次回', ref: c })),
    { key: 'here', name: 'この稟議', ref: null },
    ...(d.parent ? [{ key: d.parent.id, name: '前回', ref: d.parent }] : []),
  ];
  return (
    <Card title="⑂ 前回とのつながり">
      {rows.map(({ key, name, ref }, i) => {
        const color = statusColor(ref ? ref.status : d.request.status);
        return (
          <Pressable
            key={key}
            disabled={!ref}
            accessibilityRole={ref ? 'link' : undefined}
            onPress={() => ref && router.push(`/requests/${ref.id}`)}
            style={{ flexDirection: 'row', gap: 10 }}
          >
            <View style={{ width: 10, alignItems: 'center' }}>
              <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 4, backgroundColor: ref ? color : C.card, borderWidth: ref ? 0 : 2.5, borderColor: color }} />
              {i < rows.length - 1 && <View style={{ flex: 1, width: 2, backgroundColor: color, marginBottom: -4 }} />}
            </View>
            <View style={{ flex: 1, paddingBottom: i < rows.length - 1 ? 12 : 0 }}>
              {ref ? (
                <>
                  <Text style={[s.muted, { fontSize: 12 }]}>{name} · {dayKey(ref.created_at)}</Text>
                  <Text style={[s.link, { fontWeight: '600' }]}>{ref.title}</Text>
                  <Text style={[s.muted, { fontSize: 12 }]}>{statusLabel(ref.status)} · {money(ref.actual_price ?? ref.price, ref.currency)}</Text>
                </>
              ) : (
                <Text style={{ fontWeight: '700', color: C.fg }}>{name}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </Card>
  );
}
