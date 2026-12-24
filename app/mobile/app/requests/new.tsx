import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiFetch } from '@/api';
import RequestForm, { type RequestPayload } from '@/components/RequestForm';
import { C, s } from '@/components/ui';
import { KINDS, type Me, type Member, type RequestDetail, type RequestKind } from '@/types';
import { useTheme } from '@/theme';

export default function NewRequestScreen() {
  useTheme();
  // 複製 (?copy=)。分岐 (?parent=) は一旦やめたので読まない (README D43)
  const { kind, type, copy } = useLocalSearchParams<{ kind?: string; type?: string; copy?: string }>();
  const [source, setSource] = useState<RequestDetail | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  // 保存した稟議の ID。添付や申請で失敗したあとに押し直しても、下書きが重ならないようにする
  const savedId = useRef<string | null>(null);

  useEffect(() => {
    Promise.all([apiFetch<Me>('/me'), apiFetch<Member[]>('/family/members')])
      .then(([m, list]) => {
        setMe(m);
        setMembers(list);
      })
      .catch((e) => Alert.alert('読み込めませんでした', (e as Error).message));
    if (copy) {
      apiFetch<RequestDetail>(`/requests/${copy}`)
        .then(setSource)
        .catch((e) => Alert.alert('複製元を読み込めませんでした', (e as Error).message));
    }
  }, [copy]);

  if (!me || (copy && !source)) return <View style={s.center}><ActivityIndicator /></View>;
  // 複製の初期値: タイトルに「（複製）」を付け、レビュアーから自分を除く
  const initial: RequestDetail | undefined = source
    ? {
        ...source,
        request: { ...source.request, title: `${source.request.title}（複製）` },
        reviewers: source.reviewers.filter((x) => x.id !== me.id),
      }
    : undefined;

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
  return (
    <>
      {source && (
        <Text style={{ backgroundColor: C.accentSubtle, color: C.fg, padding: 10, fontSize: 13 }}>
          「{source.request.title}」#{source.request.id.slice(0, 7)} の内容をコピーして、新しい下書きを作ります。コメント・添付・履歴・購入の記録はコピーしません。
        </Text>
      )}
      <RequestForm initial={initial} copy={!!source} initialKind={initialKind} initialTypeId={type} members={members} selfId={me.id} currency={me.family.currency} onSave={onSave} />
    </>
  );
}
