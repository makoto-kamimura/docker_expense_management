import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiFetch } from '@/api';
import RequestForm, { type RequestPayload } from '@/components/RequestForm';
import { s } from '@/components/ui';
import { KINDS, type Me, type Member, type RequestDetail, type RequestKind } from '@/types';
import { useTheme } from '@/theme';

export default function NewRequestScreen() {
  useTheme();
  const { kind, type } = useLocalSearchParams<{ kind?: string; type?: string }>();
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
  }, []);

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
  return <RequestForm initialKind={initialKind} initialTypeId={type} members={members} selfId={me.id} currency={me.family.currency} onSave={onSave} />;
}
