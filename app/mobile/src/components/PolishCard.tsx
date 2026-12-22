import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { apiFetch } from '@/api';
import { money } from '@/format';
import type { Polished, PolishInput, PolishJob } from '@/types';
import Markdown from './Markdown';
import { Button, C, Card, s } from './ui';

type TextField = 'title' | 'reason' | 'notes' | 'approval_tasks';

export interface PolishAdoption {
  title?: string;
  reason?: string;
  notes?: string;
  approval_tasks?: string;
  alternatives: Polished['alternatives'];
}

const POLL_MS = 2500;
const GIVE_UP_MS = 5 * 60 * 1000;

/** 「AI で整える」が使えるか (サーバーで使え、この人が使えるか)。聞けなければ使えない扱い */
export function usePolishAllowed(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    apiFetch<{ enabled: boolean; allowed: boolean }>('/ai/polish')
      .then((x) => setOk(x.enabled && x.allowed))
      .catch(() => setOk(false));
  }, []);
  return ok;
}

function Check({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingVertical: 4 }}>
      <Text style={{ fontSize: 16, color: on ? C.accent : C.muted }}>{on ? '☑' : '☐'}</Text>
      <View style={{ flex: 1 }}>{children}</View>
    </Pressable>
  );
}

/**
 * 「AI で整える」(README 8.9 節)。入力中の内容を AI に渡し、体裁をそろえた案・足りない点・Web で調べた比較の候補を受け取る。
 * 案は今の内容と並べて見せ、選んだ項目だけを入力欄に入れる (保存はいつもの保存ボタン)。
 */
export default function PolishCard({
  collect,
  onAdopt,
  currency,
  labels,
}: {
  collect: () => PolishInput;
  onAdopt: (a: PolishAdoption) => void;
  currency: string;
  labels: { reason: string; alternatives: string };
}) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Polished | null>(null);
  const [before, setBefore] = useState<PolishInput | null>(null);
  const [picked, setPicked] = useState<Record<TextField, boolean>>({ title: true, reason: true, notes: true, approval_tasks: true });
  const [pickedAlts, setPickedAlts] = useState<boolean[]>([]);
  const started = useRef(0);

  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      let r: PolishJob;
      try {
        r = await apiFetch<PolishJob>(`/ai/polish/${encodeURIComponent(jobId)}`);
      } catch (e) {
        r = { status: 'error', error: (e as Error).message };
      }
      if (stop) return;
      if (r.status === 'done') {
        setResult(r.result);
        setPickedAlts(r.result.alternatives.map(() => true));
        setJobId(null);
      } else if (r.status === 'error') {
        setError(r.error);
        setJobId(null);
      } else if (Date.now() - started.current > GIVE_UP_MS) {
        setError('時間がかかりすぎたので、待つのをやめました。もう一度お試しください。');
        setJobId(null);
      } else {
        timer = setTimeout(tick, POLL_MS);
      }
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const start = async () => {
    const input = collect();
    setError(null);
    setResult(null);
    setBefore(input);
    started.current = Date.now();
    try {
      const r = await apiFetch<{ job_id: string }>('/ai/polish', { method: 'POST', body: JSON.stringify(input) });
      setJobId(r.job_id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const fields: { key: TextField; label: string; markdown: boolean }[] = [
    { key: 'title', label: 'タイトル', markdown: false },
    { key: 'reason', label: labels.reason, markdown: true },
    { key: 'notes', label: 'メモ', markdown: true },
    { key: 'approval_tasks', label: '承認したらしてほしいこと', markdown: true },
  ];
  const changed = result && before ? fields.filter((f) => result[f.key].trim() !== before[f.key].trim()) : [];

  const adopt = () => {
    if (!result) return;
    const a: PolishAdoption = { alternatives: result.alternatives.filter((_, i) => pickedAlts[i]) };
    for (const f of changed) if (picked[f.key]) a[f.key] = result[f.key];
    onAdopt(a);
    setResult(null);
  };

  const running = jobId !== null;
  const box = { borderWidth: 1, borderRadius: 6, padding: 10, borderColor: C.border, backgroundColor: C.card };
  const show = (text: string, markdown: boolean) =>
    !text.trim() ? <Text style={s.muted}>（空）</Text> : markdown ? <Markdown fontSize={14}>{text}</Markdown> : <Text style={{ fontSize: 14, color: C.fg }}>{text}</Text>;

  return (
    <Card title="AI で整える" ja="任意">
      <Text style={[s.muted, { fontSize: 12, marginBottom: 8 }]}>
        書いた内容をもとに、AI が体裁をそろえ、タイトルを整え、足りない点を挙げ、必要なら Web で値段や比較の候補を調べます。案から使う項目を選んで入れてください（保存はいつもの保存ボタン）。入力中の内容が Anthropic の Claude に送られます。
      </Text>
      <Button title={running ? '整えています…' : result ? 'もう一度' : 'AI で整える'} onPress={start} busy={running} />
      {running && <Text style={[s.muted, { marginTop: 8 }]}>Web で調べると 1〜2 分かかることがあります。</Text>}
      {error && <Text style={[s.error, { marginTop: 8 }]}>{error}</Text>}

      {result && before && (
        <View style={{ marginTop: 12, gap: 14 }}>
          {!!result.summary && <Text style={{ color: C.fg }}>{result.summary}</Text>}
          {changed.length === 0 && <Text style={s.muted}>文章は今のままでよさそうです。</Text>}
          {changed.map((f) => (
            <View key={f.key} style={{ gap: 6 }}>
              <Check on={picked[f.key]} onToggle={() => setPicked((p) => ({ ...p, [f.key]: !p[f.key] }))}>
                <Text style={{ fontWeight: '600', color: C.fg }}>{f.label}を AI の案にする</Text>
              </Check>
              <Text style={[s.muted, { fontSize: 12 }]}>今</Text>
              <View style={box}>{show(before[f.key], f.markdown)}</View>
              <Text style={[s.muted, { fontSize: 12 }]}>AI の案</Text>
              <View style={[box, { borderColor: C.accent, backgroundColor: C.accentSubtle }]}>{show(result[f.key], f.markdown)}</View>
            </View>
          ))}

          {result.alternatives.length > 0 && (
            <View style={{ gap: 4 }}>
              <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>{labels.alternatives}に足す候補（Web で調べたもの）</Text>
              {result.alternatives.map((a, i) => (
                <Check key={i} on={pickedAlts[i] ?? false} onToggle={() => setPickedAlts((p) => p.map((x, j) => (j === i ? !x : x)))}>
                  <Text style={{ color: C.fg }}>
                    <Text style={{ fontWeight: '600' }}>{a.name}</Text>
                    {a.price != null ? ` — ${money(a.price, currency)}` : ''}
                    {a.notes ? <Text style={s.muted}>（{a.notes}）</Text> : null}
                  </Text>
                  {a.url && <Text style={s.link} onPress={() => Linking.openURL(a.url!)}>ページを開く</Text>}
                </Check>
              ))}
            </View>
          )}

          {result.missing.length > 0 && (
            <View style={{ gap: 4 }}>
              <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>書き足すとよいこと（レビュアーが聞きそうなこと）</Text>
              {result.missing.map((m, i) => <Text key={i} style={{ color: C.fg }}>・{m}</Text>)}
            </View>
          )}

          {result.sources.length > 0 && (
            <View style={{ gap: 4 }}>
              <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>参考にしたページ</Text>
              {result.sources.map((x, i) => (
                <Text key={i} style={[s.link, { fontSize: 13 }]} onPress={() => Linking.openURL(x.url)}>{x.title || x.url}</Text>
              ))}
            </View>
          )}

          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
            <Button title="使わない" onPress={() => setResult(null)} />
            <Button title="選んだ項目を入れる" variant="primary" onPress={adopt} />
          </View>
        </View>
      )}
    </Card>
  );
}
