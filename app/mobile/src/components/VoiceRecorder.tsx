import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Text, TextInput, View } from 'react-native';
import { usePreventRemove } from 'expo-router';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiFetch, uploadRecording } from '@/api';
import { fmtDateTime } from '@/format';
import type { Transcript, VoiceStatus } from '@/types';
import { useVoiceRecorder } from '@/useVoiceRecorder';
import { quotaText } from '@/paid-use';
import { MAX_TEXT, mmss, recordBlock } from '@/voice';
import { Button, C, PaidUse, s } from './ui';

const POLL_MS = 2500;
/** Android は、アプリの中のブラウザでもアプリが背面に回った扱いになる */
const PAUSE_NOTE =
  Platform.OS === 'android' ? 'リンクや資料、ほかのアプリを開いている間は録音されません' : 'ほかのアプリに移っている間は録音されません';

/** まとめ資料の下に置く、話し合いの録音と文字起こしの欄 (README 12.1 節) */
export default function VoiceRecorder({ requestId, isDraft }: { requestId: string; isDraft: boolean }) {
  const insets = useSafeAreaInsets();
  // 聞く前は undefined、聞けなかったときは null
  const [voice, setVoice] = useState<VoiceStatus | null>();
  const [items, setItems] = useState<Transcript[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  // 直している途中の文。閉じても、この画面にいる間は残す
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [leaving, setLeaving] = useState(false);
  const rec = useVoiceRecorder(voice?.max_seconds ?? 0);

  const load = useCallback(async () => {
    const [v, list] = await Promise.all([
      apiFetch<VoiceStatus>('/ai/transcripts').catch(() => null),
      apiFetch<Transcript[]>(`/requests/${requestId}/transcripts`).catch(() => null),
    ]);
    setVoice((prev) => v ?? prev ?? null);
    if (list) setItems(list);
  }, [requestId]);
  useEffect(() => void load(), [load]);

  // 文字になるまで結果を見に行く
  const running = items.some((t) => t.status === 'running');
  useEffect(() => {
    if (!running) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await load();
      if (on) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [load, running]);

  // 録音は画面を離れると消えるので、その前に確かめる
  usePreventRemove(!leaving && (rec.phase === 'recording' || rec.recording != null), ({ repeat }) => {
    Alert.alert('録音を捨てて移りますか？', 'まだ文字にしていない録音があります。移ると録音は消えます。', [
      { text: 'この画面に残る', style: 'cancel' },
      {
        text: '捨てて移る',
        style: 'destructive',
        onPress: () => {
          setLeaving(true);
          repeat();
        },
      },
    ]);
  });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const askConsent = () =>
    Alert.alert(
      'この場の話し合いを録音しますか？',
      [
        '・録音することを、この場の全員に伝えて了解を得てください。',
        `・録音は、「録音を止める」を押すまで続きます（${Math.round((voice?.max_seconds ?? 0) / 60)}分まで）。`,
        '・そのあと「文字にする」を押すと、音声を外部の会社（OpenAI）に送って文字にします。このアプリに音声は残しません。',
        `・文字にするたびに利用料がかかるため、回数に上限があります${voice?.quota ? `（${quotaText(voice.quota)}）` : ''}。`,
        '・文字は、あなたが確かめてコメントに残すまで、ほかの人には見えません。',
      ].join('\n'),
      [
        { text: 'やめる', style: 'cancel' },
        {
          text: '全員の了解を得たので録音する',
          onPress: () => {
            setPosted(false);
            setError(null);
            void rec.start();
          },
        },
      ],
    );

  // 失敗したら録音は持ったままにして、もう一度送れるようにする
  const send = () =>
    run(async () => {
      if (!rec.recording) return;
      await uploadRecording(requestId, rec.recording.seconds, new File(rec.recording.uri));
      rec.clear();
      await load();
    });
  const discardRecording = () =>
    Alert.alert('この録音を捨てますか？', undefined, [
      { text: 'やめる', style: 'cancel' },
      { text: '捨てる', style: 'destructive', onPress: rec.clear },
    ]);

  const gone = (id: string) => {
    setOpenId(null);
    setItems((list) => list.filter((t) => t.id !== id));
  };
  const discard = (id: string) =>
    run(async () => {
      await apiFetch(`/transcripts/${id}`, { method: 'DELETE' });
      gone(id);
    });
  const askDiscard = (id: string) =>
    Alert.alert('この文字起こしを捨てますか？', undefined, [
      { text: 'やめる', style: 'cancel' },
      { text: '捨てる', style: 'destructive', onPress: () => void discard(id) },
    ]);
  const post = (id: string, body: string) =>
    run(async () => {
      await apiFetch(`/transcripts/${id}/comment`, { method: 'POST', body: JSON.stringify({ body }) });
      gone(id);
      setPosted(true);
    });

  const blocked = voice === undefined ? null : recordBlock(voice, isDraft, rec.recording != null || running);
  const open = items.find((t) => t.id === openId && t.status === 'done');
  const text = open ? (edits[open.id] ?? open.body ?? '') : '';
  // API と同じく、文字 (コードポイント) で数える
  const count = Array.from(text.trim()).length;
  const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;

  return (
    <View style={{ borderTopColor: C.border, borderTopWidth: 1, backgroundColor: C.bg, paddingHorizontal: 12, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 10), gap: 8 }}>
      {(error ?? rec.error) && !open && <Text style={[s.error, { marginBottom: 0 }]}>{error ?? rec.error}</Text>}
      {posted && <Text style={{ color: C.fg }}>コメントに残しました。稟議のやり取りで見られます。</Text>}

      {rec.recording && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: C.fg }}>
            録音（{mmss(rec.recording.seconds)}）があります。「文字にする」を押すと、音声を OpenAI に送って文字にします。音声はこのアプリには残しません。
          </Text>
          <View style={row}>
            <Button title="文字にする" variant="paid" busy={busy} onPress={send} style={{ flex: 1 }} />
            <Button title="捨てる" variant="danger" disabled={busy} onPress={discardRecording} />
          </View>
          <PaidUse quota={voice?.quota ?? null} />
        </View>
      )}

      {items.map((t) => (
        <View key={t.id} style={row}>
          {t.status === 'running' && <ActivityIndicator color={C.accent} />}
          <Text style={{ flex: 1, color: t.status === 'failed' ? C.red : C.fg }}>
            {t.status === 'running'
              ? `録音（${mmss(t.seconds)}）を文字にしています。画面を閉じても、あとでここに出ます。`
              : t.status === 'failed'
                ? (t.error ?? '文字にできませんでした')
                : `${fmtDateTime(t.created_at)} の録音（${mmss(t.seconds)}）が文字になりました。`}
          </Text>
          {t.status === 'failed' && <Button title="閉じる" size="sm" disabled={busy} onPress={() => discard(t.id)} />}
          {t.status === 'done' && (
            <Button
              title="確かめる"
              size="sm"
              variant="primary"
              onPress={() => {
                setError(null);
                setOpenId(t.id);
              }}
            />
          )}
        </View>
      ))}

      {rec.phase === 'recording' ? (
        <>
          <View style={row}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: rec.paused ? C.muted : C.red }} />
            <Text style={{ flex: 1, color: C.fg, fontWeight: '700' }}>{rec.paused ? '録音が止まっています' : '録音中'} {mmss(rec.elapsed)}</Text>
            {rec.paused && <Button title="続きを録る" size="sm" onPress={rec.resume} />}
            <Button title="録音を止める" size="sm" variant="danger" onPress={() => void rec.stop()} />
          </View>
          <Text style={[s.muted, { fontSize: 12 }]}>
            {rec.nearLimit ? 'まもなく上限に届き、録音が止まります' : PAUSE_NOTE}
          </Text>
        </>
      ) : (
        <View style={row}>
          <Text style={[s.muted, { flex: 1, fontSize: 12 }]}>{blocked ?? '話し合いを録音して、文字にできます'}</Text>
          <Button title="録音" size="sm" busy={rec.phase === 'asking'} disabled={!voice || blocked != null} onPress={askConsent} />
        </View>
      )}

      <Modal visible={open != null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpenId(null)}>
        {open && (
          <KeyboardAvoidingView
            style={{ flex: 1, backgroundColor: C.card, padding: 16, paddingBottom: Math.max(insets.bottom, 16), gap: 10 }}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <View style={row}>
              <Text style={{ flex: 1, color: C.fg, fontSize: 16, fontWeight: '700' }}>{fmtDateTime(open.created_at)} の録音（{mmss(open.seconds)}）</Text>
              <Button title="閉じる" size="sm" onPress={() => setOpenId(null)} />
            </View>
            <Text style={s.muted}>間違いや、残したくないところを直してください。コメントに残すまで、ほかの人には見えません。残さないまま 7 日たつと消えます。</Text>
            <TextInput
              style={[s.input, { flex: 1, textAlignVertical: 'top' }]}
              multiline
              value={text}
              onChangeText={(v) => setEdits((p) => ({ ...p, [open.id]: v }))}
              accessibilityLabel="録音の文字"
            />
            <Text style={[s.muted, { fontSize: 12 }, count > MAX_TEXT && { color: C.red }]}>
              {count.toLocaleString()} / {MAX_TEXT.toLocaleString()} 文字{count > MAX_TEXT ? '。長すぎるので、短くしてください' : ''}
            </Text>
            {error && <Text style={[s.error, { marginBottom: 0 }]}>{error}</Text>}
            <View style={row}>
              <Button title="コメントに残す" variant="primary" busy={busy} disabled={count === 0 || count > MAX_TEXT} onPress={() => post(open.id, text)} style={{ flex: 1 }} />
              <Button title="捨てる" variant="danger" disabled={busy} onPress={() => askDiscard(open.id)} />
            </View>
          </KeyboardAvoidingView>
        )}
      </Modal>
    </View>
  );
}
