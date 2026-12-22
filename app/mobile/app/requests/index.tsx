import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { apiFetch, clearToken, getToken, linkPreviewUrl } from '@/api';
import { money, timeAgo } from '@/format';
import { Button, C, s, StatusBadge, statusColor } from '@/components/ui';
import { NotificationButton } from '@/components/NotificationButton';
import { FlowGuide } from '@/components/FlowGuide';
import { FlowFilter } from '@/components/FlowDiagram';
import { BranchGraph } from '@/components/BranchGraph';
import type { GraphBranch } from '@/graph';
import { parseStatusFilter, statusLabel, typeOf, type LinkedRequest, type Me, type RequestCounts, type RequestListItem, type RequestType, type StatusFilterKey } from '@/types';
import { useTheme } from '@/theme';

/** トップ: 申請一覧 + フィルター (README.md 8.6節) */
export default function RequestsScreen() {
  useTheme();
  const [items, setItems] = useState<RequestListItem[]>([]);
  // 状態 (null = すべての状態)。開いたときはすべての稟議 (自分の番の稟議は先頭にまとめる)。
  // ダッシュボードの図から開いたときは、引数 (filter) の状態で開く
  const params = useLocalSearchParams<{ filter?: string }>();
  const [status, setStatus] = useState<StatusFilterKey | null>(null);
  useEffect(() => {
    if (params.filter !== undefined) setStatus(parseStatusFilter(params.filter));
  }, [params.filter]);
  const [types, setTypes] = useState<RequestType[]>([]);
  // 紐づいた稟議の折りたたみを開いている行
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [me, setMe] = useState<Me | null>(null);
  // 件数 (図の箱 (状態) には番を、番の絞り込みには状態を反映する。種類はどちらにも)
  const [counts, setCounts] = useState<RequestCounts | null>(null);
  // 分岐のグラフ (絞り込みによらずグループ全体)
  const [graph, setGraph] = useState<GraphBranch[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [token, setTokenState] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRefreshing(true);
      const q = `turn=all${status ? `&filter=${status}` : ''}`;
      const [data, count, self, typeList, gr] = await Promise.all([
        apiFetch<RequestListItem[]>(`/requests?${q}`),
        apiFetch<RequestCounts>(`/requests/counts?${q}`),
        apiFetch<Me>('/me'),
        apiFetch<RequestType[]>('/request-types'),
        apiFetch<GraphBranch[]>('/requests/graph'),
      ]);
      setItems(data);
      setGraph(gr);
      setTypes(typeList);
      setCounts(count);
      setMe(self);
      setTokenState(await getToken());
    } catch (e) {
      Alert.alert('読み込めませんでした', (e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, [status]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const logout = async () => {
    await clearToken();
    router.replace('/');
  };

  // 自分の番とそれ以外が混ざるときは、自分の番を先にして見出しで分ける (それぞれの中の並びは API のまま)
  const myTurn = items.filter((i) => i.my_turn);
  const others = items.filter((i) => !i.my_turn);
  const sections: { title: string | null; data: RequestListItem[] }[] =
    items.length === 0 ? [] : myTurn.length > 0 && others.length > 0
      ? [{ title: 'あなたの番', data: myTurn }, { title: 'そのほか', data: others }]
      : [{ title: null, data: items }];

  return (
    <View style={s.screen}>
      <View style={{ padding: 12, gap: 8 }}>
        {me && (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={s.muted}>
              {me.family.name} · <Text style={s.link} onPress={() => router.push('/account')}>{me.name}</Text>
            </Text>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Text style={s.link} onPress={() => router.push('/account')}>名前を変更</Text>
              <Text style={s.link} onPress={logout}>ログアウト</Text>
            </View>
          </View>
        )}
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          <Button title="ダッシュボード" size="sm" onPress={() => router.push('/dashboard')} />
          <Button title="マイページ" size="sm" onPress={() => router.push('/chores')} />
          <NotificationButton />
          <FlowGuide />
          {me?.can_request && (
            // 種類はフォームで選ぶ
            // 狭い画面で文字が縦に折り返さないよう、記号にして右端に置く
            <Button
              title="＋"
              accessibilityLabel="新しいプロジェクト"
              variant="primary"
              size="sm"
              style={{ marginLeft: 'auto', minWidth: 44 }}
              onPress={() => router.push('/requests/new')}
            />
          )}
        </View>
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(i) => i.id}
        stickySectionHeadersEnabled={false}
        // 状態の絞り込み: 流れの図の箱を押して選ぶ (件数つき)。一覧と一緒にスクロールする
        ListHeaderComponent={
          <View style={{ backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 8, paddingVertical: 10, marginBottom: 10 }}>
            {/* 画面が狭いので、Web で左に置く分岐のグラフは、流れの図の上に置く */}
            <View style={{ paddingHorizontal: 10, marginBottom: 6, borderBottomColor: C.borderMuted, borderBottomWidth: 1 }}>
              <BranchGraph items={graph} />
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: C.fg, marginLeft: 10, marginBottom: 4 }}>
              状態 <Text style={[s.ja, { fontWeight: '400' }]}>{status ? '選んだ箱をもう一度押すと外れます' : '箱を押すと、その状態で絞り込みます'}</Text>
            </Text>
            <FlowFilter counts={counts?.status ?? null} picked={status} onPick={setStatus} />
          </View>
        }
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}
        ListEmptyComponent={
          <View style={{ alignItems: 'center', marginTop: 40, gap: 8 }}>
            <Text style={s.muted}>該当する稟議はありません。</Text>
            {status !== null && (
              <Text style={s.link} onPress={() => setStatus(null)}>すべての稟議を見る</Text>
            )}
          </View>
        }
        renderSectionHeader={({ section }) =>
          section.title ? (
            <Text style={{ fontSize: 12, fontWeight: '700', color: C.muted, marginTop: 4, marginBottom: 6 }}>
              {section.title}（{section.data.length}件）
            </Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => router.push(`/requests/${item.id}`)}
            style={{
              backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 6, padding: 12, marginBottom: 8, flexDirection: 'row', gap: 10,
              // 自分の番の行は、左の黄色の線と薄い黄色の背景で目立たせる (「あなたの番」の印と同じ色)
              ...(item.my_turn && { backgroundColor: C.attentionSubtle, borderLeftWidth: 4, borderLeftColor: C.attentionBorder }),
            }}
          >
            {item.preview_id && (
              <Image
                source={{ uri: linkPreviewUrl(item.preview_id), headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
                style={{ width: 48, height: 48, borderRadius: 6, backgroundColor: C.bg }}
              />
            )}
            <View style={{ flex: 1, gap: 4 }}>
              {/* タイトルと金額 / 状態・申請者・レビュアー・更新 */}
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: C.fg }}>{item.title}</Text>
                <Text style={{ fontSize: 16, fontWeight: '700', color: C.fg }}>{money(item.actual_price ?? item.price, item.currency)}</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <StatusBadge status={item.status} myTurn={item.my_turn} />
                <Text style={s.muted}>
                  {item.requester_name} の申請 · レビュアー: {item.reviewer_names.join('、') || '—'}
                  {item.assignee_name ? ` · 担当: ${item.assignee_name}` : ''}
                  {' '}· {timeAgo(item.updated_at)}に更新{item.comment_count > 0 ? ` · 💬 ${item.comment_count}` : ''}
                </Text>
              </View>
              <Linked item={item} types={types} open={open.has(item.id)} onToggle={() => toggle(item.id)} />
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}

/** 紐づいた稟議 (分岐元・分岐先) の折りたたみ。紐づいた稟議がない行には出さない */
function Linked({ item, types, open, onToggle }: { item: RequestListItem; types: RequestType[]; open: boolean; onToggle: () => void }) {
  const total = (item.parent ? 1 : 0) + item.children_count;
  if (total === 0) return null;
  const rest = item.children_count - item.children.length;
  const row = (x: LinkedRequest) => (
    <Pressable
      key={x.id}
      onPress={() => router.push(`/requests/${x.id}`)}
      style={{ borderLeftWidth: 2, borderLeftColor: C.border, paddingLeft: 8, paddingVertical: 4, marginLeft: 2 }}
    >
      <Text style={{ fontWeight: '600', color: C.fg, fontSize: 13 }}>
        <Text style={{ color: statusColor(x.status) }}>● </Text>
        {typeOf(types, x.type_id, x.kind).icon} {x.title}
      </Text>
      <Text style={[s.muted, { fontSize: 12 }]}>
        {x.requester_name} · {statusLabel(x.status)} · {money(x.actual_price ?? x.price, x.currency)}
      </Text>
    </Pressable>
  );
  return (
    <View style={{ marginTop: 6 }}>
      <Pressable onPress={onToggle} hitSlop={6} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={[s.muted, { fontSize: 12 }]}>{open ? '▾' : '▸'} ⑂ 紐づいた稟議 {total}件</Text>
      </Pressable>
      {open && (
        <View style={{ marginTop: 4, gap: 2 }}>
          {item.parent && (
            <>
              <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>分岐元</Text>
              {row(item.parent)}
            </>
          )}
          {item.children.length > 0 && (
            <>
              <Text style={[s.muted, { fontSize: 12, fontWeight: '600', marginTop: 4 }]}>分岐先</Text>
              {item.children.map(row)}
              {rest > 0 && <Text style={[s.muted, { fontSize: 12 }]}>ほか {rest}件は詳細画面で</Text>}
            </>
          )}
        </View>
      )}
    </View>
  );
}

