import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { apiFetch, getToken } from '@/api';
import { money } from '@/format';
import { AttachmentList, pickAndUpload } from '@/components/Attachments';
import { Button, Card, s } from '@/components/ui';
import { KIND_TEXT, type RequestDetail } from '@/types';
import { useTheme } from '@/theme';

/** Mark as Purchased (README.md 10.2節) */
export default function PurchaseScreen() {
  useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [d, setD] = useState<RequestDetail | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [actual, setActual] = useState('');
  const [date, setDate] = useState(new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10));
  const [order, setOrder] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [detail, tk] = await Promise.all([apiFetch<RequestDetail>(`/requests/${id}`), getToken()]);
    setD(detail);
    setTokenState(tk);
    setActual((prev) => prev || String(detail.request.price));
    setUrl((prev) => prev || detail.request.product_url || '');
  }, [id]);

  useFocusEffect(useCallback(() => { load().catch((e) => Alert.alert('読み込めませんでした', (e as Error).message)); }, [load]));

  if (!d) return <View style={s.center}><ActivityIndicator /></View>;
  const receipts = d.attachments.filter((a) => a.kind === 'receipt');
  const t = KIND_TEXT[d.request.kind];

  const save = async () => {
    setBusy(true);
    try {
      await apiFetch(`/requests/${id}/purchase`, {
        method: 'POST',
        body: JSON.stringify({
          actual_price: Number(actual) || 0,
          purchase_date: date,
          order_number: order.trim() || null,
          final_product_url: url.trim() || null,
        }),
      });
      router.back();
    } catch (e) {
      Alert.alert('保存できませんでした', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Text style={{ fontSize: 18, fontWeight: '600' }}>{d.request.title}</Text>
      <Text style={[s.muted, { marginBottom: 12 }]}>承認された{t.priceShort}: {money(d.request.price, d.request.currency)}</Text>

      <Card title={t.receipt}>
        {receipts.length > 0 ? <AttachmentList files={receipts} token={token} /> : <Text style={s.muted}>まだ添付されていません。</Text>}
        <View style={{ marginTop: 10 }}>
          <Button title="写真・ファイルから添付" onPress={async () => { if (await pickAndUpload(id!, 'receipt')) load(); }} />
        </View>
      </Card>

      <Card title={t.record}>
        <Text style={[s.label, { marginTop: 0 }]}>{t.actualPrice} *</Text>
        <TextInput style={s.input} value={actual} onChangeText={setActual} keyboardType="number-pad" />
        <Text style={s.label}>{t.doneDate} * (YYYY-MM-DD)</Text>
        <TextInput style={s.input} value={date} onChangeText={setDate} />
        <Text style={s.label}>{t.orderNo}</Text>
        <TextInput style={s.input} value={order} onChangeText={setOrder} />
        <Text style={s.label}>{t.finalUrl}</Text>
        <TextInput style={s.input} value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" />
      </Card>

      <Button title={t.markDone} variant="blue" busy={busy} onPress={save} />
    </ScrollView>
  );
}
