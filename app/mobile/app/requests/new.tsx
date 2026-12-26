import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiFetch } from '@/api';
import RequestForm, { type RequestPayload } from '@/components/RequestForm';
import { C, s } from '@/components/ui';
import { carryOver } from '@/carry-over';
import { KINDS, statusLabel, type Me, type Member, type RequestDetail, type RequestKind } from '@/types';
import { useTheme } from '@/theme';

export default function NewRequestScreen() {
  useTheme();
  // from: 前回の稟議 (引き継いで作るとき。README 8.4 節)
  const { kind, type, from } = useLocalSearchParams<{ kind?: string; type?: string; from?: string }>();
  const [source, setSource] = useState<RequestDetail | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  // 保存した稟議の ID。添付や申請で失敗したあとに押し直しても、下書きが重ならないようにする
  const savedId = useRef<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<Me>('/me'),
      apiFetch<Member[]>('/family/members'),
      from ? apiFetch<RequestDetail>(`/requests/${from}`) : Promise.resolve(null),
    ])
      .then(([m, list, prev]) => {
        setMe(m);
        setMembers(list);
        setSource(prev);
      })
      .catch((e) => Alert.alert('読み込めませんでした', (e as Error).message));
  }, [from]);

  if (!me) return <View style={s.center}><ActivityIndicator /></View>;

  const onSave = async (payload: RequestPayload, submit: boolean, uploadFiles: (id: string) => Promise<void>) => {
    const d = await apiFetch<RequestDetail>(savedId.current ? `/requests/${savedId.current}` : '/requests', {
      method: savedId.current ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
    savedId.current = d.request.id;
    await uploadFiles(d.request.id);
    if (submit) await apiFetch(`/requests/${d.request.id}/submit`, { method: 'POST', body: '{}' });
    router.replace(`/requests/${d.request.id}`);
  };

  const initialKind: RequestKind = KINDS.includes(kind as RequestKind) ? (kind as RequestKind) : 'purchase';
  const prev = source?.request;
  return (
    <>
      {prev && (
        <View style={{ backgroundColor: C.accentSubtle, padding: 10, gap: 4 }}>
          <Text style={{ color: C.fg, fontWeight: '600' }}>
            ⑂ 前回: {prev.title} #{prev.id.slice(0, 7)}（{statusLabel(prev.status)}）→ 今回: 新しい下書き
          </Text>
          <Text style={{ color: C.fg, fontSize: 12 }}>
            前回の内容を写し、結果と残った宿題を理由の先頭に入れました。済んだ宿題は消してください。日付・資料・コメント・完了の記録は引き継ぎません。
          </Text>
        </View>
      )}
      <RequestForm
        initial={source ? carryOver(source, me.id, members) : undefined}
        initialKind={initialKind}
        initialTypeId={type}
        members={members}
        selfId={me.id}
        currency={me.family.currency}
        onSave={onSave}
      />
    </>
  );
}
