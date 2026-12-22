import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { apiFetch } from '@/api';
import { money } from '@/format';
import { C, Card, s } from '@/components/ui';
import { ChoreBadges, ContributionGraph } from '@/components/Contributions';
import { type ChoresResp, type Dashboard, type RequestCounts } from '@/types';
import { FlowFilter } from '@/components/FlowDiagram';
import { BranchGraph } from '@/components/BranchGraph';
import type { GraphBranch } from '@/graph';
import { LabelChip } from '@/components/Labels';
import { useTheme } from '@/theme';

export default function DashboardScreen() {
  useTheme();
  const [d, setD] = useState<Dashboard | null>(null);
  const [chores, setChores] = useState<ChoresResp | null>(null);
  // 状態ごとの件数 (流れの図の箱に出す)
  const [counts, setCounts] = useState<RequestCounts | null>(null);
  // 分岐のグラフ (流れの図の上に出す)
  const [graph, setGraph] = useState<GraphBranch[]>([]);
  useFocusEffect(useCallback(() => {
    Promise.all([
      apiFetch<Dashboard>('/dashboard'),
      apiFetch<ChoresResp>('/chores'),
      apiFetch<RequestCounts>('/requests/counts?turn=all'),
      apiFetch<GraphBranch[]>('/requests/graph'),
    ])
      .then(([dash, ch, c, gr]) => { setD(dash); setChores(ch); setCounts(c); setGraph(gr); })
      .catch((e) => Alert.alert('読み込めませんでした', (e as Error).message));
  }, []));
  if (!d || !chores) return <View style={s.center}><ActivityIndicator /></View>;
  const me = chores.me;
  const choreMax = Math.max(1, ...me.by_chore.map((c) => c.days));
  const max = Math.max(1, ...d.by_label.map((c) => c.total));

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: 12 }}>
      <Card title="稟議の流れ" ja="箱を押すと、その状態の稟議を見られます">
        {/* 画面が狭いので、Web で左に置く分岐のグラフは、流れの図の上に置く */}
        <BranchGraph items={graph} />
        <FlowFilter
          counts={counts?.status ?? null}
          picked={null}
          onPick={(st) => st && router.push({ pathname: '/requests', params: { filter: st } })}
        />
      </Card>
      <Card
        title="あなたの家事の実績"
        right={<Text style={s.link} onPress={() => router.push('/chores')}>マイページ</Text>}
      >
        <Text style={{ marginBottom: 8, color: C.fg }}>
          今日: <Text style={{ fontWeight: '700', color: me.committed_today ? C.green : C.muted }}>{me.pushed_today ? '🏆 プッシュ済み' : me.committed_today ? 'コミット済み' : 'まだ'}</Text>
        </Text>
        <ContributionGraph days={me.calendar} cell={9} />
        <ChoreBadges c={me} />
        <Text style={{ fontWeight: '600', marginTop: 12, marginBottom: 6, color: C.fg }}>家事ごとの日数</Text>
        {me.by_chore.length === 0 && <Text style={s.muted}>まだコミットした家事はありません。</Text>}
        {me.by_chore.map((c) => (
          <View key={c.chore_id} style={{ marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text>{c.icon} {c.name}</Text>
              <Text style={{ fontWeight: '600' }}>{c.days}日{c.current_streak > 0 && <Text style={s.muted}> (🔥{c.current_streak})</Text>}</Text>
            </View>
            <View style={{ height: 8, backgroundColor: C.neutralSubtle, borderRadius: 4, marginTop: 4 }}>
              <View style={{ height: 8, width: `${(c.days / choreMax) * 100}%`, backgroundColor: C.green, borderRadius: 4 }} />
            </View>
          </View>
        ))}
      </Card>

      <Card title="ラベル別の支出">
        <Text style={[s.muted, { fontSize: 12, marginBottom: 8 }]}>複数のラベルが付いた稟議は、それぞれのラベルに数えます。</Text>
        {d.by_label.length === 0 && <Text style={s.muted}>まだ完了した稟議はありません。</Text>}
        {d.by_label.map((c) => (
          <View key={c.label?.id ?? 'none'} style={{ marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              {c.label ? <LabelChip label={c.label} /> : <Text style={s.muted}>ラベルなし</Text>}
              <Text style={{ fontWeight: '600' }}>{money(c.total, d.currency)} <Text style={s.muted}>({c.count}件)</Text></Text>
            </View>
            <View style={{ height: 8, backgroundColor: C.neutralSubtle, borderRadius: 4, marginTop: 4 }}>
              <View style={{ height: 8, width: `${(c.total / max) * 100}%`, backgroundColor: C.purple, borderRadius: 4 }} />
            </View>
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}
