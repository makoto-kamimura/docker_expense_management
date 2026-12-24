import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { apiFetch } from '@/api';
import {
  KIND_TEXT,
  submitMissing,
  type Label,
  type Member,
  type PolishHintField,
  type RequestDetail,
  type RequestKind,
  type RequestType,
} from '@/types';
import { uploadAttachment } from '@/api';
import { pickFile, type PickedFile } from './Attachments';
import { LabelChip } from './Labels';
import { Button, C, Card, s } from './ui';
import Markdown from './Markdown';
import { confirmProposal, PolishButton, PolishHintIcon, PolishReview, usePolish, type PolishAdoption } from './PolishCard';

interface AltDraft {
  name: string;
  price: string;
  url: string;
  notes: string;
}

/** API の RequestInput */
export interface RequestPayload {
  type_id: string | null;
  kind: RequestKind;
  parent_id: string | null;
  title: string;
  reason: string;
  price: number;
  seller: string;
  product_name: string | null;
  product_url: string | null;
  label_ids: string[];
  planned_date: string | null;
  end_date: string | null;
  notes: string | null;
  approval_tasks: string | null;
  reviewer_ids: string[];
  /** 担当者 (null なら申請者が動く) */
  assignee_id: string | null;
  alternatives: { name: string; price: number | null; url: string | null; notes: string | null }[];
  /** 保存する前に作った AI の案。この下書きに結び付けて残す */
  proposal_id: string | null;
}

const opt = (v: string) => v.trim() || null;

const pickedName = (f: PickedFile) => f.name ?? f.uri.split('/').pop() ?? 'ファイル';

export default function RequestForm({
  initial,
  initialKind = 'purchase',
  initialTypeId,
  copy,
  members,
  selfId,
  currency,
  onSave,
  canSubmit = true,
}: {
  initial?: RequestDetail;
  /** 新規作成時の型 (種類の指定がないとき、この型の最初の種類にする) */
  initialKind?: RequestKind;
  /** 新規作成時の種類 */
  initialTypeId?: string;
  /** true なら initial は複製元 (保存すると新しい稟議になる。非表示の種類は選べない) */
  copy?: boolean;
  members: Member[];
  selfId: string;
  currency: string;
  /** 保存する。保存したら uploadFiles で選んだ資料を送り、そのあと submit=true なら申請する */
  onSave: (payload: RequestPayload, submit: boolean, uploadFiles: (requestId: string) => Promise<void>) => Promise<void>;
  /** false なら「申請する」ボタンを出さない (申請/確認の稟議を直すとき) */
  canSubmit?: boolean;
}) {
  const r = initial?.request;
  // グループの種類 (表示中のものと、編集中の稟議に付いているもの) から選ぶ
  const [types, setTypes] = useState<RequestType[]>([]);
  const [typeId, setTypeId] = useState<string | null>(r?.type_id ?? null);
  useEffect(() => {
    apiFetch<RequestType[]>('/request-types')
      .then((all) => {
        // 非表示の種類は、編集中の稟議に付いているときだけ選べる (複製では選べない)
        const list = all.filter((x) => !x.hidden || (!copy && x.id === r?.type_id));
        setTypes(list);
        setTypeId((cur) => {
          if (cur && list.some((x) => x.id === cur)) return cur;
          const base = r?.kind ?? initialKind;
          return (list.find((x) => x.id === initialTypeId) ?? list.find((x) => x.base === base) ?? list[0])?.id ?? null;
        });
      })
      .catch(() => setTypes([]));
  }, []);
  const type = types.find((x) => x.id === typeId);
  // 入力項目や完了の表現は、種類の型で決まる
  const kind: RequestKind = type?.base ?? r?.kind ?? initialKind;
  const [endDate, setEndDate] = useState(r?.end_date ?? '');
  const t = KIND_TEXT[kind];
  const [title, setTitle] = useState(r?.title ?? '');
  const [price, setPrice] = useState(r ? String(r.price) : '');
  const [seller, setSeller] = useState(r?.seller ?? '');
  const [productName, setProductName] = useState(r?.product_name ?? '');
  const [productUrl, setProductUrl] = useState(r?.product_url ?? '');
  // 家族のラベル (付けるものをタップで選ぶ)
  const [labels, setLabels] = useState<Label[]>([]);
  const [labelIds, setLabelIds] = useState<string[]>(initial?.labels.map((l) => l.id) ?? []);
  useEffect(() => {
    apiFetch<Label[]>('/labels').then(setLabels).catch(() => setLabels([]));
  }, []);
  const [plannedDate, setPlannedDate] = useState(r?.planned_date ?? '');
  const [reason, setReason] = useState(r?.reason ?? '');
  // 理由は Markdown で書ける。プレビューに切り替えて整った表示を確かめられる
  const [reasonPreview, setReasonPreview] = useState(false);
  const [notes, setNotes] = useState(r?.notes ?? '');
  // メモも Markdown で書ける
  const [notesPreview, setNotesPreview] = useState(false);
  // 承認したらしてほしいこと (理由と同じく Markdown)
  const [tasks, setTasks] = useState(r?.approval_tasks ?? '');
  const [tasksPreview, setTasksPreview] = useState(false);
  const [reviewers, setReviewers] = useState<string[]>(initial?.reviewers.map((x) => x.id) ?? []);
  // 担当者 (マージされたあとに動く人)。null は自分 (申請者) が動く
  const [assignee, setAssignee] = useState<string | null>(
    r?.assignee_id && r.assignee_id !== selfId ? r.assignee_id : null,
  );
  const [alts, setAlts] = useState<AltDraft[]>(
    initial?.alternatives.map((a) => ({
      name: a.name,
      price: a.price == null ? '' : String(a.price),
      url: a.url ?? '',
      notes: a.notes ?? '',
    })) ?? [],
  );
  const [busy, setBusy] = useState<'save' | 'submit' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const candidates = members.filter((m) => m.id !== selfId && m.can_review);

  const setAlt = (i: number, patch: Partial<AltDraft>) =>
    setAlts((prev) => prev.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  // 「AI で整える」(README 8.9 節)。下書き (新規・複製を含む) のときだけ出す
  const isDraft = !r || copy || r.status === 'draft';
  const nul = (v: string) => v.trim() || null;
  const collectForPolish = () => ({
    kind,
    type_name: type?.name ?? null,
    title: title.trim(),
    reason,
    notes,
    approval_tasks: tasks,
    product_name: nul(productName),
    seller: nul(seller),
    price: price.trim() === '' ? null : Number(price),
    product_url: nul(productUrl),
    planned_date: nul(plannedDate),
    end_date: t.hasEndDate ? nul(endDate) : null,
    alternatives: alts
      .filter((a) => a.name.trim())
      .map((a) => ({ name: a.name.trim(), price: a.price === '' ? null : Number(a.price), url: nul(a.url), notes: nul(a.notes) })),
  });
  // AI の案から選んだ内容を入力欄に入れる (保存はしない)
  const adoptPolish = ({ texts, alternatives: chosen }: PolishAdoption) => {
    if (texts.title !== undefined) setTitle(texts.title);
    if (texts.product_name !== undefined) setProductName(texts.product_name);
    if (texts.seller !== undefined) setSeller(texts.seller);
    if (texts.price !== undefined) setPrice(texts.price);
    if (texts.product_url !== undefined) setProductUrl(texts.product_url);
    if (texts.reason !== undefined) setReason(texts.reason);
    if (texts.notes !== undefined) setNotes(texts.notes);
    if (texts.approval_tasks !== undefined) setTasks(texts.approval_tasks);
    // 比較は AI の案の一覧 (今の比較の空欄を埋め、候補を足したもの) に置き換える
    if (chosen) {
      setAlts(chosen.slice(0, 20).map((x) => ({ name: x.name, price: x.price == null ? '' : String(x.price), url: x.url ?? '', notes: x.notes })));
    }
  };
  const polish = usePolish(collectForPolish, copy ? null : (r?.id ?? null), copy ? null : (initial?.proposal ?? null));
  const showPolish = polish.quota !== null && isDraft;
  // AI が挙げた「書き足すと良いこと」を、欄の名前の横に出す (README 8.9 節)
  const hint = (field: PolishHintField, label: string) => <PolishHintIcon hints={polish.hints} fields={[field]} label={label} />;
  const fieldLabel = (text: string, field: PolishHintField, label: string, first = false) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: first ? 0 : 12, marginBottom: 4 }}>
      <Text style={[s.label, { marginTop: 0, marginBottom: 0 }]}>{text}</Text>
      {hint(field, label)}
    </View>
  );

  const scroll = useRef<ScrollViewInstance>(null);
  // 申請に足りない項目 (ボタンは無効にせず、押したときと、ボタンの下に表示する)
  const missing = submitMissing(t, { reviewers: reviewers.length, reason, seller, product: productName });

  // 選んだ資料。保存のときに、稟議を保存してから送る
  const [files, setFiles] = useState<PickedFile[]>([]);
  const attached = copy ? [] : (initial?.attachments.filter((a) => a.kind === 'evidence') ?? []);
  const uploadFiles = async (requestId: string) => {
    for (const file of files) {
      try {
        await uploadAttachment(requestId, 'evidence', file);
      } catch (e) {
        throw new Error(`内容は保存しましたが、「${pickedName(file)}」を添付できませんでした: ${(e as Error).message}`);
      }
      setFiles((p) => p.filter((x) => x !== file));
    }
  };

  const save = async (submit: boolean, proposalChecked = false) => {
    if (submit && missing.length > 0) {
      setError(`レビューを依頼するには、次を入力してください: ${missing.join('、')}`);
      scroll.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    // AI の提案が残っているときは、対応したかを確かめてから依頼する
    if (submit && polish.proposal && !proposalChecked) {
      confirmProposal(() => save(true, true));
      return;
    }
    setBusy(submit ? 'submit' : 'save');
    setError(null);
    try {
      await onSave(
        {
          type_id: typeId,
          kind,
          parent_id: null,
          title: title.trim(),
          reason: reason.trim(),
          price: Number(price) || 0,
          seller: seller.trim(),
          product_name: opt(productName),
          product_url: opt(productUrl),
          label_ids: labelIds,
          planned_date: opt(plannedDate),
          end_date: t.hasEndDate ? opt(endDate) : null,
          notes: opt(notes),
          approval_tasks: opt(tasks),
          reviewer_ids: reviewers,
          assignee_id: assignee,
          alternatives: alts
            .filter((a) => a.name.trim())
            .map((a) => ({ name: a.name.trim(), price: a.price === '' ? null : Number(a.price), url: opt(a.url), notes: opt(a.notes) })),
          proposal_id: polish.proposalId,
        },
        submit,
        uploadFiles,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };


  return (
    <ScrollView ref={scroll} style={s.screen} contentContainerStyle={{ padding: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {error && <Text style={s.error}>{error}</Text>}

      <Card title="稟議の種類">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {types.map((x) => (
            <Pressable
              key={x.id}
              onPress={() => setTypeId(x.id)}
              style={[s.chip, typeId === x.id && s.chipOn, { alignItems: 'center' }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: typeId === x.id }}
            >
              <Text style={[s.chipText, typeId === x.id && s.chipTextOn]}>{x.name}</Text>
            </Pressable>
          ))}
        </View>
      </Card>

      <Card title={type ? type.name : t.what} badge={hint('other', 'この稟議')}>
        {fieldLabel('タイトル *', 'title', 'タイトル', true)}
        <TextInput style={s.input} value={title} onChangeText={setTitle} placeholder={t.titleExample} />
        {fieldLabel(`${t.price} * (${currency === 'JPY' ? '円' : currency})`, 'price', t.price)}
        <TextInput style={s.input} value={price} onChangeText={setPrice} keyboardType="number-pad" placeholder="128000" />
        {fieldLabel(`${t.product}${t.productRequired ? ' *' : ''}`, 'product_name', t.product)}
        <TextInput style={s.input} value={productName} onChangeText={setProductName} placeholder={t.productExample} />
        {fieldLabel(`${t.seller}${t.sellerRequired ? ' *' : ''}`, 'seller', t.seller)}
        <TextInput style={s.input} value={seller} onChangeText={setSeller} placeholder={t.sellerExample} />
        {fieldLabel(t.productUrl, 'product_url', t.productUrl)}
        <TextInput style={s.input} value={productUrl} onChangeText={setProductUrl} autoCapitalize="none" keyboardType="url" placeholder="https://..." />
        {fieldLabel(`${t.date} (YYYY-MM-DD)`, 'planned_date', t.date)}
        <TextInput style={s.input} value={plannedDate} onChangeText={setPlannedDate} placeholder="2026-10-01" />
        {t.hasEndDate && (
          <>
            <Text style={s.label}>帰る日 (日帰りなら空欄)</Text>
            <TextInput style={s.input} value={endDate} onChangeText={setEndDate} placeholder="2026-10-02" />
          </>
        )}
        <Text style={s.label}>ラベル (いくつでも)</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {labels.length === 0 && <Text style={s.muted}>ラベルがありません</Text>}
          {labels.map((l) => {
            const on = labelIds.includes(l.id);
            return (
              <Pressable
                key={l.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() => setLabelIds((c) => (on ? c.filter((x) => x !== l.id) : [...c, l.id]))}
              >
                <LabelChip label={{ ...l, name: `${on ? '✓ ' : ''}${l.name}` }} dim={!on} />
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card
        title={`${t.reason} *`}
        badge={hint('reason', t.reason)}
        right={<Text style={s.link} onPress={() => setReasonPreview((p) => !p)}>{reasonPreview ? '書く' : 'プレビュー'}</Text>}
      >
        {reasonPreview ? (
          <View style={{ minHeight: 120 }}>
            {reason.trim() ? <Markdown>{reason}</Markdown> : <Text style={s.muted}>プレビューする内容がありません。</Text>}
          </View>
        ) : (
          <TextInput
            style={[s.input, s.multi, { minHeight: 120 }]}
            multiline
            value={reason}
            onChangeText={setReason}
            placeholder={t.reasonPlaceholder}
          />
        )}
        <Text style={[s.muted, { marginTop: 6, fontSize: 12 }]}>Markdown が使えます（見出し「## 」・箇条書き「- 」・太字「**太字**」・リンク「[文字](https://…)」など）</Text>
      </Card>

      <Card
        title={t.alternatives}
        badge={hint('alternatives', t.alternatives)}
        right={<Text style={s.link} onPress={() => setAlts((p) => [...p, { name: '', price: '', url: '', notes: '' }])}>＋ 追加</Text>}
      >
        {alts.length === 0 && <Text style={s.muted}>他の候補と比べると説得力が増します。</Text>}
        {alts.map((a, i) => (
          <View key={i} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: C.borderMuted, paddingTop: i ? 10 : 0, marginBottom: 10, gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontWeight: '600' }}>{t.altName} {i + 1}</Text>
              <Text style={{ color: C.red }} onPress={() => setAlts((p) => p.filter((_, j) => j !== i))}>削除</Text>
            </View>
            <TextInput style={s.input} value={a.name} onChangeText={(t) => setAlt(i, { name: t })} placeholder={t.altName} />
            <TextInput style={s.input} value={a.price} onChangeText={(t) => setAlt(i, { price: t })} placeholder={t.priceShort} keyboardType="number-pad" />
            <TextInput style={s.input} value={a.url} onChangeText={(t) => setAlt(i, { url: t })} placeholder="https://..." autoCapitalize="none" keyboardType="url" />
            <TextInput style={s.input} value={a.notes} onChangeText={(t) => setAlt(i, { notes: t })} placeholder="メモ" />
          </View>
        ))}
      </Card>

      <Card title="レビュアー *" ja="確認・承認してもらうメンバー">
        {candidates.length === 0 ? (
          <Text style={s.muted}>レビューできるメンバーがまだいません。Web の設定画面からメンバーを招待してください。</Text>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {candidates.map((m) => {
              const on = reviewers.includes(m.id);
              return (
                <Pressable
                  key={m.id}
                  onPress={() => setReviewers((p) => (on ? p.filter((x) => x !== m.id) : [...p, m.id]))}
                  style={[s.chip, on && s.chipOn]}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                >
                  <Text style={[s.chipText, on && s.chipTextOn]}>{on ? '✓ ' : ''}{m.name}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </Card>

      <Card title="担当者" ja="マージされたら動く人">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {[{ id: null as string | null, name: '自分 (申請者)' }, ...members.filter((m) => m.id !== selfId)].map((m) => {
            const on = assignee === m.id;
            return (
              <Pressable
                key={m.id ?? 'self'}
                onPress={() => setAssignee(m.id)}
                style={[s.chip, on && s.chipOn]}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
              >
                <Text style={[s.chipText, on && s.chipTextOn]}>{on ? '✓ ' : ''}{m.name}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[s.muted, { marginTop: 6, fontSize: 12 }]}>
          マージされたら担当者の番になり、担当者が{t.actVerb}・「{t.markDone}」をします。あとから詳細画面で変えられます。
        </Text>
      </Card>

      <Card
        title="承認したらしてほしいこと"
        ja="任意"
        badge={hint('approval_tasks', '承認したらしてほしいこと')}
        right={<Text style={s.link} onPress={() => setTasksPreview((p) => !p)}>{tasksPreview ? '書く' : 'プレビュー'}</Text>}
      >
        {tasksPreview ? (
          <View style={{ minHeight: 80 }}>
            {tasks.trim() ? <Markdown>{tasks}</Markdown> : <Text style={s.muted}>プレビューする内容がありません。</Text>}
          </View>
        ) : (
          <TextInput
            style={[s.input, s.multi]}
            multiline
            value={tasks}
            onChangeText={setTasks}
            placeholder="例: 承認したら、家族のカレンダーに予定を入れてください"
          />
        )}
        <Text style={[s.muted, { marginTop: 6, fontSize: 12 }]}>
          レビュアーにお願いしたいことを書くと、承認するときに表示されます。承認されたあとで済んでいなければ、再オープンしてもう一度レビューしてもらえます。
        </Text>
      </Card>

      <Card
        title="メモ"
        ja="任意"
        badge={hint('notes', 'メモ')}
        right={<Text style={s.link} onPress={() => setNotesPreview((p) => !p)}>{notesPreview ? '書く' : 'プレビュー'}</Text>}
      >
        {notesPreview ? (
          <View style={{ minHeight: 80 }}>
            {notes.trim() ? <Markdown>{notes}</Markdown> : <Text style={s.muted}>プレビューする内容がありません。</Text>}
          </View>
        ) : (
          <TextInput style={[s.input, s.multi]} multiline value={notes} onChangeText={setNotes} />
        )}
        <Text style={[s.muted, { marginTop: 6, fontSize: 12 }]}>Markdown が使えます。</Text>
      </Card>

      <Card
        title="資料"
        ja="任意"
        right={
          <Text
            style={s.link}
            onPress={async () => {
              if (busy) return;
              const f = await pickFile('資料を添付');
              if (f) setFiles((p) => [...p, f]);
            }}
          >
            ＋ 追加
          </Text>
        }
      >
        {attached.map((a) => (
          <Text key={a.id} style={{ color: C.fg, paddingVertical: 4 }}>{a.file_name}<Text style={s.muted}>（添付済み）</Text></Text>
        ))}
        {files.map((f, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
            <Text style={{ flex: 1, color: C.fg }} numberOfLines={1}>{pickedName(f)}</Text>
            <Text style={s.link} onPress={() => { if (!busy) setFiles((p) => p.filter((x) => x !== f)); }}>外す</Text>
          </View>
        ))}
        <Text style={[s.muted, { fontSize: 12 }]}>選んだ画像・PDF は、保存すると添付します（1 つ最大 10MB）。</Text>
      </Card>

      {(showPolish || (isDraft && polish.proposal)) && (
        <PolishReview
          polish={polish}
          onAdopt={adoptPolish}
          currency={currency}
          labels={{ reason: t.reason, product: t.product, seller: t.seller, price: t.price, productUrl: t.productUrl, alternatives: t.alternatives, date: t.date }}
        />
      )}

      <View style={{ gap: 8 }}>
        {canSubmit && (
          <>
            <Button title="プッシュ&プルリクエスト(レビュー依頼)" variant="primary" onPress={() => save(true)} disabled={!title.trim() || !!busy} busy={busy === 'submit'} />
            {missing.length > 0 && <Text style={s.muted}>レビューを依頼するには: {missing.join('、')} を入力してください</Text>}
          </>
        )}
        {showPolish && <PolishButton polish={polish} />}
        <Button
          title={canSubmit ? 'コミット(下書き保存)' : 'コミット(変更を保存)'}
          variant={canSubmit ? undefined : 'primary'}
          onPress={() => save(false)}
          disabled={!title.trim() || !!busy}
          busy={busy === 'save'}
        />
      </View>
    </ScrollView>
  );
}
