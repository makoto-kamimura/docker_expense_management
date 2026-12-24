import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { apiFetch } from '@/api';
import { money, timeAgo } from '@/format';
import type { AiProposal, Polished, PolishHint, PolishHintField, PolishInput, PolishJob, PolishQuota } from '@/types';
import { Button, C, Card, s } from './ui';

type TextKey = 'title' | 'product_name' | 'seller' | 'price' | 'product_url' | 'reason' | 'notes' | 'approval_tasks';
type Side = 'before' | 'ai';
type Alt = Polished['alternatives'][number];

/** 選んだ内容 (入力欄に入れる)。undefined の欄は変えない */
export interface PolishAdoption {
  texts: Partial<Record<TextKey, string>>;
  alternatives?: Alt[];
}

const POLL_MS = 2500;
const GIVE_UP_MS = 5 * 60 * 1000;

const str = (v: string | number | null | undefined) => (v == null ? '' : String(v));

/**
 * 「AI で整える」(README 8.9 節) の処理。入力中の内容を AI に渡し、結果を取りに行く。
 * quota は今月の回数で、null なら使えない (サーバーで使えないか、この人が使えないか、聞けない)
 */
export function usePolish(
  collect: () => PolishInput,
  /** 保存済みの下書きの ID (案を結び付ける)。まだ保存していなければ null */
  requestId: string | null,
  /** 下書きに残っている案 */
  initialProposal: AiProposal | null,
) {
  const [quota, setQuota] = useState<PolishQuota | null>(null);
  useEffect(() => {
    apiFetch<{ enabled: boolean; allowed: boolean; quota?: PolishQuota | null }>('/ai/polish')
      .then((x) => setQuota(x.enabled && x.allowed && x.quota ? x.quota : null))
      .catch(() => setQuota(null));
  }, []);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ before: PolishInput; after: Polished } | null>(null);
  // 残っている案。閉じたあとも開き直せるよう、次の案ができるまで持つ (サーバーでは、レビューを依頼すると消える)
  const [proposal, setProposal] = useState(initialProposal);
  const before = useRef<PolishInput | null>(null);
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
      if (r.status !== 'running' && r.quota) setQuota(r.quota);
      if (r.status === 'done') {
        if (before.current) setResult({ before: before.current, after: r.result });
        setProposal({ id: jobId, result: r.result, created_at: new Date().toISOString() });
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
    before.current = input;
    started.current = Date.now();
    try {
      const r = await apiFetch<{ job_id: string }>('/ai/polish', { method: 'POST', body: JSON.stringify({ ...input, request_id: requestId }) });
      // 押したら 1 減らして見せ、終わったらサーバーの値に合わせる (失敗した回は戻る)
      setQuota((q) => (q ? { ...q, used: q.used + 1, remaining: Math.max(0, q.remaining - 1) } : q));
      setJobId(r.job_id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return {
    start,
    running: jobId !== null,
    quota,
    // 書き足すと良いこと。案を入れたあと・閉じたあとも、欄の横に出す
    hints: proposal?.result.missing ?? [],
    error,
    result,
    proposal,
    /** 保存のときに下書きへ結び付ける案 (待っている間なら、その処理) */
    proposalId: jobId ?? proposal?.id ?? null,
    /** 残っている案を開き直す。「今」は入力中の内容にするので、まだ入れていない違いだけが並ぶ */
    reopen: () => {
      if (proposal) setResult({ before: collect(), after: proposal.result });
    },
    close: () => setResult(null),
    clearError: () => setError(null),
  };
}

export type PolishState = ReturnType<typeof usePolish>;

/** 今月の残りの回数の説明 (「無料プラン 今月あと 7 / 10 回」) */
export function quotaText(q: PolishQuota): string {
  const plan = q.plan === 'paid' ? '有料プラン' : '無料プラン';
  return q.remaining > 0 ? `${plan} 今月あと ${q.remaining} / ${q.limit} 回` : `${plan} 今月の ${q.limit} 回を使い切りました（来月 1 日にまた使えます）`;
}

/** 保存ボタンの並びに置くボタン。今月の残りの回数を添え、使い切ったら押せない */
export function PolishButton({ polish }: { polish: PolishState }) {
  const q = polish.quota;
  return (
    <View style={{ gap: 4 }}>
      <Button
        title={polish.running ? 'AI が整えています…' : 'AI で整える'}
        onPress={polish.start}
        busy={polish.running}
        disabled={q !== null && q.remaining <= 0}
      />
      {q && <Text style={[s.muted, { fontSize: 12, textAlign: 'center' }]}>{quotaText(q)}</Text>}
    </View>
  );
}

/**
 * 欄の名前の横に置く印。AI が「書き足すと良い」と挙げたことがあれば出し、押すと吹き出しで見せる
 */
export function PolishHintIcon({ hints, fields, label }: { hints: PolishHint[]; fields: PolishHintField[]; label: string }) {
  const [open, setOpen] = useState(false);
  const mine = hints.filter((h) => fields.includes(h.field));
  if (mine.length === 0) return null;
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}に書き足すと良いこと（${mine.length} 件）`}
        hitSlop={8}
        style={{ borderWidth: 1, borderColor: C.attentionBorderMuted, backgroundColor: C.attentionSubtle, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1 }}
      >
        <Text style={{ color: C.yellow, fontSize: 11, fontWeight: '600' }}>ヒント{mine.length > 1 ? ` ${mine.length}` : ''}</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable onPress={() => setOpen(false)} style={{ flex: 1, backgroundColor: '#0006', justifyContent: 'center', padding: 24 }}>
          <Pressable
            onPress={() => {}}
            style={{ backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 8, padding: 16, gap: 8 }}
          >
            <Text style={{ color: C.yellow, fontSize: 12, fontWeight: '600' }}>{label}に書き足すと良いこと</Text>
            {mine.map((h, i) => (
              <Text key={i} style={{ color: C.fg, fontSize: 14, lineHeight: 21 }}>・{h.text}</Text>
            ))}
            <Text style={[s.muted, { fontSize: 11 }]}>AI の指摘です。次に「AI で整える」を押すまで出ます。</Text>
            <Button title="閉じる" size="sm" onPress={() => setOpen(false)} />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

function SideCard({ on, ai, onPress, children }: { on: boolean; ai: boolean; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={{
        borderWidth: on ? 2 : 1,
        borderColor: on ? C.accent : C.border,
        borderRadius: 6,
        padding: 8,
        gap: 4,
        backgroundColor: ai ? C.accentSubtle : C.card,
        opacity: on ? 1 : 0.75,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 12, color: C.fg }}>{ai ? 'AI の案' : '今'}</Text>
        {on ? <Text style={{ fontSize: 12, fontWeight: '600', color: C.accent }}>これを使う</Text> : <Text style={[s.muted, { fontSize: 12 }]}>タップで選ぶ</Text>}
      </View>
      {children}
    </Pressable>
  );
}

function AltLines({ items, currency, base }: { items: Alt[]; currency: string; base?: Alt[] }) {
  if (items.length === 0) return <Text style={s.muted}>（なし）</Text>;
  const known = new Set((base ?? []).map((a) => a.name.trim()));
  return (
    <View style={{ gap: 2 }}>
      {items.map((a, i) => (
        <Text key={i} style={{ fontSize: 13, color: C.fg }}>
          {base && !known.has(a.name.trim()) ? <Text style={{ color: C.accent }}>［新］</Text> : null}
          <Text style={{ fontWeight: '600' }}>{a.name}</Text>
          {a.price != null ? ` — ${money(a.price, currency)}` : ''}
          {a.notes ? <Text style={s.muted}>（{a.notes}）</Text> : null}
          {a.url ? <Text style={s.link} onPress={() => Linking.openURL(a.url!)}> ページ</Text> : null}
        </Text>
      ))}
    </View>
  );
}

/**
 * 見比べる画面。変わった欄ごとに「今」と「AI の案」を並べ、タップで選んで、書き足してから入力欄に入れる。
 */
export function PolishReview({
  polish,
  onAdopt,
  currency,
  labels,
}: {
  polish: PolishState;
  onAdopt: (a: PolishAdoption) => void;
  currency: string;
  labels: Record<'reason' | 'product' | 'seller' | 'price' | 'productUrl' | 'alternatives' | 'date', string>;
}) {
  const { result, running, error } = polish;
  const fields: { key: TextKey; label: string; multiline: boolean }[] = [
    { key: 'title', label: 'タイトル', multiline: false },
    { key: 'product_name', label: labels.product, multiline: false },
    { key: 'seller', label: labels.seller, multiline: false },
    { key: 'price', label: labels.price, multiline: false },
    { key: 'product_url', label: labels.productUrl, multiline: false },
    { key: 'reason', label: labels.reason, multiline: true },
    { key: 'notes', label: 'メモ', multiline: true },
    { key: 'approval_tasks', label: '承認したらしてほしいこと', multiline: true },
  ];
  const hintLabel = (f: PolishHintField): string =>
    f === 'alternatives' ? labels.alternatives : f === 'planned_date' ? labels.date : f === 'other' ? 'その他' : (fields.find((x) => x.key === f)?.label ?? f);
  const [values, setValues] = useState<Record<TextKey, Record<Side, string>>>({} as Record<TextKey, Record<Side, string>>);
  const [sides, setSides] = useState<Partial<Record<TextKey, Side>>>({});
  const [altSide, setAltSide] = useState<Side>('ai');
  const [shown, setShown] = useState<typeof result>(null);
  if (result !== shown) {
    setShown(result);
    if (result) {
      const v = {} as Record<TextKey, Record<Side, string>>;
      const sd: Partial<Record<TextKey, Side>> = {};
      for (const f of fields) {
        v[f.key] = { before: str(result.before[f.key]), ai: str(result.after[f.key]) };
        sd[f.key] = 'ai';
      }
      setValues(v);
      setSides(sd);
      setAltSide('ai');
    }
  }

  if (running) {
    return (
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <ActivityIndicator color={C.accent} />
          <Text style={[s.muted, { flex: 1 }]}>AI が Web で調べながら整えています。1〜2 分かかることがあります（入力中の内容が Anthropic の Claude に送られます）。</Text>
        </View>
      </Card>
    );
  }
  if (error) {
    return (
      <Pressable onPress={polish.clearError}>
        <Text style={s.error}>{error}（タップで閉じる）</Text>
      </Pressable>
    );
  }
  if (!result || !shown) {
    if (!polish.proposal) return null;
    return (
      <Card title="AI の提案があります">
        <View style={{ gap: 8 }}>
          <Text style={[s.muted, { fontSize: 12 }]}>{timeAgo(polish.proposal.created_at)}に作成。レビューを依頼すると消えます。</Text>
          <Button title="提案を見る" onPress={polish.reopen} />
        </View>
      </Card>
    );
  }

  const { before, after } = result;
  const changed = fields.filter((f) => str(before[f.key]).trim() !== str(after[f.key]).trim());
  const beforeAlts: Alt[] = before.alternatives.map((a) => ({ ...a, notes: a.notes ?? '' }));
  const altsChanged = JSON.stringify(beforeAlts) !== JSON.stringify(after.alternatives);

  const adopt = () => {
    const texts: PolishAdoption['texts'] = {};
    for (const f of changed) texts[f.key] = values[f.key]?.[sides[f.key] ?? 'ai'] ?? '';
    onAdopt({ texts, alternatives: altsChanged && altSide === 'ai' ? after.alternatives : undefined });
    polish.close();
  };

  return (
    <Card title="AI の案">
      <View style={{ gap: 14 }}>
        <Text style={[s.muted, { fontSize: 12 }]}>「今」か「AI の案」をタップして選び、書き足してから入れられます。</Text>
        {!!after.summary && <Text style={{ color: C.fg }}>{after.summary}</Text>}
        {changed.length === 0 && !altsChanged && <Text style={s.muted}>今の内容との違いはありません。</Text>}

        {changed.map((f) => (
          <View key={f.key} style={{ gap: 6 }}>
            <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>{f.label}</Text>
            {(['before', 'ai'] as Side[]).map((sd) => (
              <SideCard key={sd} ai={sd === 'ai'} on={(sides[f.key] ?? 'ai') === sd} onPress={() => setSides((p) => ({ ...p, [f.key]: sd }))}>
                <TextInput
                  style={[s.input, f.multiline && s.multi, { fontSize: 14 }]}
                  multiline={f.multiline}
                  value={values[f.key]?.[sd] ?? ''}
                  onFocus={() => setSides((p) => ({ ...p, [f.key]: sd }))}
                  onChangeText={(v) => setValues((p) => ({ ...p, [f.key]: { ...p[f.key], [sd]: v } }))}
                />
              </SideCard>
            ))}
          </View>
        ))}

        {altsChanged && (
          <View style={{ gap: 6 }}>
            <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>{labels.alternatives}（入れたあと、入力欄で直せます）</Text>
            <SideCard ai={false} on={altSide === 'before'} onPress={() => setAltSide('before')}>
              <AltLines items={beforeAlts} currency={currency} />
            </SideCard>
            <SideCard ai on={altSide === 'ai'} onPress={() => setAltSide('ai')}>
              <AltLines items={after.alternatives} currency={currency} base={beforeAlts} />
            </SideCard>
          </View>
        )}

        {after.missing.length > 0 && (
          <View style={{ gap: 4 }}>
            <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>
              書き足すと良いこと（レビュアーが聞きそうなこと。入力欄の名前の横の「ヒント」からも見られます）
            </Text>
            {after.missing.map((m, i) => (
              <Text key={i} style={{ color: C.fg }}>
                ・<Text style={s.muted}>{hintLabel(m.field)}：</Text>
                {m.text}
              </Text>
            ))}
          </View>
        )}

        {after.sources.length > 0 && (
          <View style={{ gap: 4 }}>
            <Text style={[s.muted, { fontSize: 12, fontWeight: '600' }]}>参考にしたページ</Text>
            {after.sources.map((x, i) => (
              <Text key={i} style={[s.link, { fontSize: 13 }]} onPress={() => Linking.openURL(x.url)}>{x.title || x.url}</Text>
            ))}
          </View>
        )}

        <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
          <Button title="閉じる" onPress={polish.close} />
          <Button title="選んだ内容を入れる" variant="primary" onPress={adopt} />
        </View>
      </View>
    </Card>
  );
}

/** AI の提案が残っている下書きのレビューを依頼する前に、対応したかを確かめる (README 8.9 節)。OK なら依頼し、提案はサーバーが消す */
export function confirmProposal(onOk: () => void) {
  Alert.alert(
    'AI の提案は対応済みですか？',
    'この下書きには AI の提案が残っています。取り入れたい内容や書き足すことが残っていないか確認してください。\n\nOK を押すとレビューを依頼し、提案は削除されます。',
    [
      { text: '戻って確認する', style: 'cancel' },
      { text: 'OK（プッシュ&プルリクエスト）', onPress: onOk },
    ],
  );
}
