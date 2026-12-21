import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Linking, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { apiFetch, getToken, linkPreviewUrl } from '@/api';
import { checkpoints, currentPhase, dateRange, dayKey, describeEvent, fmtDay, fmtTime, hostOf, money, phaseStarted, splitTimeline, timeAgo, type FlowPhase } from '@/format';
import { AttachmentList, pickAndUpload } from '@/components/Attachments';
import { Avatar, Button, C, Card, Fact, StatusBadge, s } from '@/components/ui';
import { ChoreBadges, ContributionGraph } from '@/components/Contributions';
import { LabelEditor } from '@/components/Labels';
import { AssigneeEditor } from '@/components/Assignee';
import { StatusMap } from '@/components/FlowDiagram';
import { DECISION_LABEL, KIND_TEXT, actorOf, statusLabel, typeOf, type Me, type RequestDetail, type RequestKind, type RequestType, type TimelineEntry } from '@/types';
import { useTheme } from '@/theme';
import Markdown from '@/components/Markdown';

type Action = 'submit' | 'approve' | 'reject' | 'merge' | 'close' | 'reopen';

/** 3段の流れの段の見出し (Web と同じ)。図の箱を押すと、その段へ移る */
const PHASE_HEAD: Record<FlowPhase, string> = {
  request: '申請の内容',
  review: '承認までのやり取り',
  act: 'マージ後のやり取り',
};

/** 開いている間に読み直す間隔 (README 9.3 節。Web は変更の知らせですぐに読み直す) */
const LIVE_SECONDS = 5;

export default function RequestDetailScreen() {
  useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [d, setD] = useState<RequestDetail | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [types, setTypes] = useState<RequestType[]>([]);
  const [token, setTokenState] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  // 承認後の再オープンに添える「済んでいないこと」(下のコメント欄とは別に持つ)
  const [reopenNote, setReopenNote] = useState('');
  const [busy, setBusy] = useState(false);
  // 読み直しで新しく届いた、ほかの人のやり取り (印を付ける)。最初に表示したものは入れない
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);
  // 段の見出しの位置 (図の箱を押したときに移る先)
  const scroll = useRef<ScrollViewInstance>(null);
  const sectionY = useRef<Partial<Record<FlowPhase | 'next', number>>>({});

  /** 詳細を表示に反映し、増えたやり取りのうち、ほかの人のものに印を付ける */
  const show = useCallback((next: RequestDetail, meId?: string) => {
    if (seen.current) {
      const added = next.timeline.filter((e) => !seen.current!.has(e.id) && e.user?.id !== meId).map((e) => e.id);
      if (added.length > 0) setFresh((f) => new Set([...f, ...added]));
    }
    seen.current = new Set(next.timeline.map((e) => e.id));
    setD(next);
  }, []);
  const meId = me?.id;

  // 最初は全部を読む。quiet = 自動の読み直し (詳細だけを読み、失敗してもダイアログを出さない)
  const load = useCallback(async (quiet = false) => {
    try {
      if (quiet) {
        show(await apiFetch<RequestDetail>(`/requests/${id}`), meId);
        return;
      }
      const [detail, self, tk, typeList] = await Promise.all([
        apiFetch<RequestDetail>(`/requests/${id}`),
        apiFetch<Me>('/me'),
        getToken(),
        apiFetch<RequestType[]>('/request-types'),
      ]);
      show(detail, self.id);
      setTypes(typeList);
      setMe(self);
      setTokenState(tk);
    } catch (e) {
      if (!quiet) Alert.alert('読み込めませんでした', (e as Error).message);
    }
  }, [id, meId, show]);

  // 開いている間は数秒ごとと、アプリに戻ったときに読み直して、相手のコメントや操作を出す (入力中の文章はそのまま)
  useFocusEffect(useCallback(() => {
    load(seen.current != null);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') load(true);
    }, LIVE_SECONDS * 1000);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') load(true);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [load]));

  if (!d || !me) return <View style={s.center}><ActivityIndicator /></View>;
  const { request: r, permissions: p } = d;
  const price = money(r.price, r.currency);
  const t = KIND_TEXT[r.kind];
  const evidence = d.attachments.filter((a) => a.kind === 'evidence');
  const productPreview = r.product_url ? d.previews.find((pv) => pv.url === r.product_url) : undefined;
  const receipts = d.attachments.filter((a) => a.kind === 'receipt');
  const actor = actorOf(d);
  // 申請の内容 → 承認までのやり取り → マージ後のやり取りを 1 画面に並べる (Web と同じ。README 9.3 節)
  const live = currentPhase(r);
  const timeline = splitTimeline(d.timeline);
  const roles: Roles = { requesterId: r.requester_id, reviewerIds: d.reviewers.map((x) => x.id), assigneeId: r.assignee_id, meId: me.id };
  const comments = d.timeline.filter((e) => e.type === 'comment');
  const talkers = Array.from(new Set(comments.flatMap((e) => (e.user ? [e.user.name] : []))));
  const last = d.timeline[d.timeline.length - 1];
  // まだ始まっていない段の案内
  const notYet: Record<'review' | 'act', string> = {
    review: r.status === 'closed' ? '申請する前にクローズしたため、承認の段はありません。' : 'レビューを依頼すると、ここにレビュアーとのやり取りが出ます。',
    act: r.status === 'closed' ? 'マージされずにクローズしたため、実行の段はありません。' : `マージされると、ここに ${actor.name} が${t.actVerb}までのやり取りが出ます。`,
  };
  const jump = (to: FlowPhase | 'next') => {
    const y = sectionY.current[to];
    if (y != null) scroll.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  };
  const head = (ph: FlowPhase, n: number, count?: number) => (
    <View
      onLayout={(e) => { sectionY.current[ph] = e.nativeEvent.layout.y; }}
      style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 16, marginBottom: 8 }}
    >
      <Text style={{ width: 24, height: 24, borderRadius: 12, overflow: 'hidden', textAlign: 'center', lineHeight: 24, fontWeight: '700', color: live === ph ? '#fff' : C.muted, backgroundColor: live === ph ? C.accent : C.borderMuted }}>{n}</Text>
      <Text style={{ fontSize: 17, fontWeight: '600', color: C.fg }}>{PHASE_HEAD[ph]}</Text>
      {count != null && count > 0 && <Text style={s.muted}>💬 {count}</Text>}
      {live === ph && <Text style={{ color: C.accent, backgroundColor: C.accentSubtle, borderRadius: 999, paddingHorizontal: 8, fontSize: 12, overflow: 'hidden' }}>今の段</Text>}
      {ph === 'review' && <Text style={[s.link, { marginLeft: 'auto' }]} onPress={() => router.push(`/history/${r.id}`)}>変更履歴を見る</Text>}
    </View>
  );
  const countComments = (xs: TimelineEntry[]) => xs.filter((e) => e.type === 'comment').length;

  const run = async (action: Action, withComment = false, text = comment) => {
    setBusy(true);
    try {
      const next = await apiFetch<RequestDetail>(`/requests/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ comment: withComment ? text.trim() || null : null }),
      });
      show(next, me?.id);
      if (withComment) {
        setComment('');
        setReopenNote('');
      }
    } catch (e) {
      Alert.alert('更新できませんでした', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = (title: string, message: string, label: string, onOk: () => void, destructive = false) =>
    Alert.alert(title, message, [
      { text: 'キャンセル', style: 'cancel' },
      { text: label, style: destructive ? 'destructive' : 'default', onPress: onOk },
    ]);

  const postComment = async () => {
    setBusy(true);
    try {
      show(await apiFetch<RequestDetail>(`/requests/${id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: comment }),
      }), me?.id);
      setComment('');
    } catch (e) {
      Alert.alert('コメントできませんでした', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (kind: 'evidence' | 'receipt') => {
    if (await pickAndUpload(r.id, kind)) load();
  };

  const withdraw = () => confirm('この稟議を取り下げますか？', '稟議はクローズされます。', '取り下げる', () => run('close'), true);
  // 承認したらしてほしいことが済んでいないとき (承認済み・マージ済み)。申請者が、済んでいないことを書いて戻す
  const tasksFollowUp = r.approval_tasks && (r.status === 'approved' || r.status === 'merged') && (
    <View style={{ marginTop: 8, gap: 6 }}>
      <Text style={s.muted}>
        {r.requester_id === me.id ? 'レビュアーへのお願い (承認したらしてほしいこと)' : `${d.requester.name} からのお願い (承認したらしてほしいこと)`}
      </Text>
      <View style={{ borderColor: C.border, borderWidth: 1, borderRadius: 6, padding: 8 }}>
        <Markdown>{r.approval_tasks}</Markdown>
      </View>
      {p.can_reopen && (
        <>
          <Text style={s.muted}>お願いしたことが済んでいなければ、再オープンしてもう一度レビューしてもらえます。</Text>
          <TextInput style={[s.input, s.multi]} multiline value={reopenNote} onChangeText={setReopenNote} placeholder="済んでいないこと (必須)" />
          <Button
            title="お願いが済んでいないので再オープン"
            busy={busy}
            disabled={!reopenNote.trim()}
            onPress={() =>
              confirm(
                'この稟議を再オープンしますか？',
                '承認したらしてほしいことが済んでいないため、レビュー待ちに戻してもう一度レビューしてもらいます。レビュアーの判定・承認・マージの記録はリセットされます。',
                '再オープンする',
                () => run('reopen', true, reopenNote),
              )
            }
          />
        </>
      )}
    </View>
  );

  const reject = () => confirm('この稟議を却下しますか？', '稟議はクローズされます。', '却下する', () => run('reject', true), true);

  return (
    <ScrollView ref={scroll} style={s.screen} contentContainerStyle={{ padding: 12, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      <Text style={{ fontSize: 22, color: C.fg }}>{typeOf(types, r.type_id, r.kind).icon} {r.title}</Text>
      <Text style={s.muted}>種類: {typeOf(types, r.type_id, r.kind).name}</Text>
      <Text style={{ fontSize: 24, fontWeight: '700', color: C.fg, marginVertical: 4 }}>{price}</Text>
      <StatusBadge status={r.status} hint myTurn={d.my_turn} />
      {d.parent && (
        <Text style={[s.link, { marginTop: 6 }]} onPress={() => router.push(`/requests/${d.parent!.id}`)}>
          ⑂ 「{d.parent.title}」#{d.parent.id.slice(0, 7)} から分岐
        </Text>
      )}
      <Text style={[s.muted, { marginTop: 6, marginBottom: 12 }]}>
        #{r.id.slice(0, 7)} · 申請者: {d.requester.name} · レビュアー: {d.reviewers.map((x) => `${x.name}（${DECISION_LABEL[x.decision]}）`).join('、') || '—'}
        {d.assignee ? ` · 担当者: ${d.assignee.name}` : ''}
      </Text>

      <StatusMap d={d} meId={me.id} onSelect={jump} />

      {/* やり取りのまとめ */}
      <View style={{ backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 8, padding: 10, gap: 4 }}>
        <Text style={{ color: C.fg }}>
          💬 コメント <Text style={{ fontWeight: '700' }}>{comments.length}</Text>
          {talkers.length > 0 && <Text style={s.muted}>　{talkers.join('、')}</Text>}
        </Text>
        {last && <Text style={s.muted}>最後のやり取り {timeAgo(last.created_at)}{last.user ? `（${last.user.name}）` : ''}</Text>}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Text style={{ color: C.green, fontSize: 12 }}>● {LIVE_SECONDS} 秒ごとに自動で更新</Text>
          {p.can_comment && r.status !== 'draft' && <Text style={[s.link, { marginLeft: 'auto' }]} onPress={() => jump('next')}>コメントする ↓</Text>}
        </View>
      </View>

      {head('request', 1)}
      <Card title={t.reason}>
        {r.reason ? <Markdown>{r.reason}</Markdown> : <Text style={{ fontSize: 15, lineHeight: 22, color: C.fg }}>—</Text>}
      </Card>

      {r.approval_tasks && (
        <Card title="承認したらしてほしいこと" ja={`${d.requester.name} からレビュアーへのお願い`}>
          <Markdown>{r.approval_tasks}</Markdown>
        </Card>
      )}

      <Card
        title={t.section}
        right={r.product_url ? <Text style={s.link} onPress={() => Linking.openURL(r.product_url!)}>ページを開く</Text> : undefined}
      >
        {productPreview && (
          <Pressable onPress={() => Linking.openURL(r.product_url!)} style={{ flexDirection: 'row', gap: 10, borderColor: C.border, borderWidth: 1, borderRadius: 6, overflow: 'hidden', marginBottom: 8 }}>
            {productPreview.has_image && (
              <Image
                source={{ uri: linkPreviewUrl(productPreview.id), headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
                style={{ width: 96, height: 72, backgroundColor: C.bg }}
                resizeMode="cover"
              />
            )}
            <View style={{ flex: 1, paddingVertical: 8, paddingRight: 8, paddingLeft: productPreview.has_image ? 0 : 10, justifyContent: 'center' }}>
              <Text numberOfLines={2} style={{ fontWeight: '600', color: C.fg }}>{productPreview.title ?? r.product_url}</Text>
              <Text style={s.muted} numberOfLines={1}>{productPreview.site_name ? `${productPreview.site_name} · ` : ''}{hostOf(r.product_url!)} ↗</Text>
            </View>
          </Pressable>
        )}
        <Fact label={t.product} value={r.product_name ?? '—'} />
        <Fact label={t.seller} value={r.seller || '—'} />
        <Fact label={t.priceShort} value={price} />
        <Fact
          label={t.productUrl}
          value={r.product_url ? <Text style={s.link} onPress={() => Linking.openURL(r.product_url!)}>{hostOf(r.product_url)}</Text> : '—'}
        />
        <Fact label={t.hasEndDate ? '日程' : t.date} value={dateRange(r.planned_date, r.end_date)} last={!r.notes} />
        {r.notes && <Fact label="メモ" value={r.notes} last />}
      </Card>

      {d.alternatives.length > 0 && (
        <Card title={t.alternatives}>
          {d.alternatives.map((a) => (
            <View key={a.id} style={{ flexDirection: 'row', paddingVertical: 6, borderBottomColor: C.borderMuted, borderBottomWidth: 1, gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '600' }}>{a.name}</Text>
                {a.notes && <Text style={s.muted}>{a.notes}</Text>}
                {a.url && <Text style={s.link} onPress={() => Linking.openURL(a.url!)}>開く</Text>}
              </View>
              <Text style={{ fontWeight: '600', color: a.price != null && a.price < r.price ? C.green : C.fg }}>{money(a.price, r.currency)}</Text>
            </View>
          ))}
        </Card>
      )}

      <Card
        title="資料"
        right={p.can_upload_evidence ? <Text style={s.link} onPress={() => upload('evidence')}>＋ 添付</Text> : undefined}
      >
        {evidence.length === 0 ? <Text style={s.muted}>添付された資料はありません。</Text> : <AttachmentList files={evidence} token={token} />}
      </Card>

      {head('review', 2, countComments(timeline.review))}
      {phaseStarted(r, 'review', timeline)
        ? <TimelineList entries={timeline.review} kind={r.kind} roles={roles} fresh={fresh} />
        : <Text style={[s.muted, { marginBottom: 12 }]}>{notYet.review}</Text>}

      {head('act', 3, countComments(timeline.act))}
      {phaseStarted(r, 'act', timeline) ? (<>
        {receipts.length > 0 && (
          <Card title={t.receipt}>
            <AttachmentList files={receipts} token={token} />
          </Card>
        )}
        <TimelineList entries={timeline.act} kind={r.kind} roles={roles} fresh={fresh} />
      </>) : <Text style={[s.muted, { marginBottom: 12 }]}>{notYet.act}</Text>}

      {/* 次にやること (Web の StatusPanel と同じ分岐) */}
      <Text
        onLayout={(e) => { sectionY.current.next = e.nativeEvent.layout.y; }}
        style={{ fontSize: 17, fontWeight: '600', color: C.fg, marginTop: 16 }}
      >
        次にやること
      </Text>
      <View style={{ backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 8, padding: 14, marginVertical: 12, gap: 8 }}>
        {r.status === 'draft' && (
          <>
            <Text style={{ fontWeight: '700' }}>この稟議は下書きです</Text>
            {p.can_edit && <Button title="編集" onPress={() => router.push(`/requests/edit/${r.id}`)} />}
            {p.can_submit ? (
              <Button title="プッシュ&プルリクエスト(レビュー依頼)" variant="primary" busy={busy} onPress={() => run('submit')} />
            ) : p.can_edit ? (
              // レビュアーがまだいないときは、ボタンの代わりに編集画面へ案内する
              <>
                <Text style={s.muted}>レビューを依頼するには、レビュアーを1人以上選んでください。</Text>
                <Button title="レビュアーを選んで依頼する" variant="primary" onPress={() => router.push(`/requests/edit/${r.id}`)} />
              </>
            ) : null}
          </>
        )}

        {r.status === 'submitted' && (
          p.can_approve ? (
            <>
              <Text style={{ fontWeight: '700' }}>あなたのレビューが依頼されています</Text>
              <Text style={s.ja}>金額・理由・リンク・資料を確認して、承認か却下を選んでください。直してほしいことは、コメントで申請者に伝えます。</Text>
              <TextInput style={[s.input, s.multi]} multiline value={comment} onChangeText={setComment} placeholder="コメント (任意)" />
              <Button title="アプルーブ(承認)" variant="primary" busy={busy} onPress={() =>
                confirm(
                  'この稟議を承認しますか？',
                  `${t.thing}の稟議を承認します。\n\n${t.priceShort}\n${price}` +
                    (r.approval_tasks ? `\n\n承認したら、次のことをお願いされています:\n${r.approval_tasks}` : ''),
                  'アプルーブ(承認)',
                  () => run('approve', true),
                )} />
              <Button title="コメントだけ送る" disabled={!comment.trim() || busy} onPress={postComment} />
              <Button title="却下" variant="danger" onPress={reject} />
            </>
          ) : (
            <>
              <Text style={{ fontWeight: '700' }}>{d.reviewers.map((x) => x.name).join('、')} のレビュー待ちです</Text>
              {p.can_edit && (
                <>
                  <Text style={s.muted}>質問や直してほしいことはコメントで届きます。直すときは稟議を編集してください (レビュアーに知らせます)。</Text>
                  <Button title="稟議を編集" onPress={() => router.push(`/requests/edit/${r.id}`)} />
                </>
              )}
              {p.can_close && <Button title="取り下げ" variant="danger" onPress={withdraw} />}
            </>
          )
        )}

        {r.status === 'approved' && (
          <>
            <Text style={{ fontWeight: '700', color: C.green }}>✓ 承認されました</Text>
            <Text style={{ fontWeight: '700', color: C.purple, marginTop: 4 }}> マージできます</Text>
            <Text style={s.muted}>
              マージすると、{t.thing}はグループに承認されたものとして扱われます (稟議成立)。
              そのあとは{actor.id === me.id ? 'あなた' : ` ${actor.name} `}の番です ({t.actVerb})。
            </Text>
            {p.can_merge ? (
              <Button title="マージ(稟議成立)" variant="merge" busy={busy} onPress={() =>
                confirm('この稟議をマージしますか？', `グループが${t.thing}に合意したことを確定します。`, 'マージ(稟議成立)', () => run('merge'))} />
            ) : (
              <Text style={s.muted}>マージできるのは申請者かレビュアーです。</Text>
            )}
            {p.can_reject && <Button title="却下" variant="danger" onPress={reject} />}
            {tasksFollowUp}
          </>
        )}

        {r.status === 'merged' && (
          <>
            <Text style={{ fontWeight: '700', color: C.purple }}>マージ済み</Text>
            <Text style={s.muted}>{t.mergedSub}</Text>
            {p.can_mark_purchased ? (
              <Button title={t.markDone} variant="blue" onPress={() => router.push(`/requests/purchase/${r.id}`)} />
            ) : (
              <Text style={s.muted}>{actor.name} の{t.waitingDone}を待っています。</Text>
            )}
            {tasksFollowUp}
          </>
        )}

        {r.status === 'purchased' && (
          <>
            <Text style={{ fontWeight: '700', color: C.accent }}>{t.done}</Text>
            <Fact label={t.actualPrice} value={money(r.actual_price, r.currency)} />
            <Fact label={t.doneDate} value={r.purchase_date ?? '—'} />
            {r.order_number && <Fact label={t.orderNo} value={r.order_number} />}
            {p.can_upload_receipt && <Button title={`${t.receipt}を添付`} onPress={() => upload('receipt')} />}
          </>
        )}

        {r.status === 'closed' && (
          <>
            <Text style={{ fontWeight: '700', color: C.red }}>
              {r.close_reason === 'withdrawn' ? '申請者が取り下げました' : '却下されました'}
            </Text>
            {p.can_reopen && (
              <Button
                title="再オープン"
                busy={busy}
                onPress={() =>
                  confirm('この稟議を再オープンしますか？', 'レビュー待ちに戻して、もう一度レビューしてもらいます。レビュアーの判定はリセットされます。', '再オープンする', () => run('reopen'))
                }
              />
            )}
          </>
        )}
      </View>

      {p.can_comment && r.status !== 'draft' && !p.can_approve && (
        <View style={{ gap: 8, marginBottom: 12 }}>
          <TextInput style={[s.input, s.multi]} multiline value={comment} onChangeText={setComment} placeholder="質問や感想を書きましょう" />
          <Text style={[s.muted, { fontSize: 12 }]}>Markdown が使えます。URL はそのままリンクになります。</Text>
          <Pressable disabled={!comment.trim() || busy} onPress={postComment}>
            <Text style={[s.link, { textAlign: 'right', fontWeight: '600', opacity: comment.trim() ? 1 : 0.4 }]}>
              コメントする
            </Text>
          </Pressable>
        </View>
      )}

      {/* どの段でも出すもの (Web のサイドバーにあたる) */}
      <View style={{ backgroundColor: C.card, borderColor: C.border, borderWidth: 1, borderRadius: 8, padding: 12, marginBottom: 12, gap: 12 }}>
        <AssigneeEditor detail={d} onSaved={(x) => show(x, me.id)} />
        <LabelEditor detail={d} onSaved={(x) => show(x, me.id)} />
      </View>

      <Card
        title="分岐"
        right={me.can_request ? <Text style={s.link} onPress={() => router.push(`/requests/new?parent=${r.id}`)}>⑂ この稟議から分岐</Text> : undefined}
      >
        {d.children.length === 0 ? (
          <Text style={s.muted}>「その後でやりたいこと」などを、この稟議に紐づけて作れます。</Text>
        ) : (
          d.children.map((c) => (
            <Pressable key={c.id} onPress={() => router.push(`/requests/${c.id}`)} style={{ paddingVertical: 6 }}>
              <Text style={[s.link, { fontWeight: '600' }]}>{typeOf(types, c.type_id, c.kind).icon} {c.title}</Text>
              <Text style={s.muted}>#{c.id.slice(0, 7)} · {c.requester_name} · {statusLabel(c.status)}</Text>
            </Pressable>
          ))
        )}
      </Card>

      {/* 内容をコピーして新しい下書きを作る (どの状態の稟議からでもできる) */}
      {me.can_request && (
        <Button title="複製して下書きを作る" onPress={() => router.push(`/requests/new?copy=${r.id}`)} style={{ marginBottom: 12 }} />
      )}

      <Card
        title="申請者の家事コミット"
        right={<Text style={s.link} onPress={() => router.push('/chores')}>グループの実績</Text>}
      >
        <ContributionGraph days={d.requester_contributions.calendar} cell={8} />
        <ChoreBadges c={d.requester_contributions} compact />
      </Card>

      <Card title="レビューのチェックポイント">
        {checkpoints(d).map((c) => (
          <Text key={c.label} style={{ marginBottom: 4, color: c.ok ? C.green : C.yellow }}>
            {c.ok ? '✓' : '!'} <Text style={{ color: C.fg }}>{c.label}</Text>
          </Text>
        ))}
        <Button title="まとめ資料を見る" onPress={() => router.push(`/summary/${r.id}`)} style={{ marginTop: 8 }} />
      </Card>

      {/* 申請者は自分の稟議を、管理者はグループの稟議を、状態に関係なく消せる */}
      {p.can_delete && (
        <Button
          title="この稟議を削除"
          variant="danger"
          style={{ marginTop: 24 }}
          onPress={() =>
            confirm(
              'この稟議を削除しますか？',
              `コメント・添付・履歴もすべて消え、取り消せません。${r.status === 'purchased' ? '\nダッシュボードの支出の集計からも消えます。' : ''}`,
              '削除する',
              async () => {
                await apiFetch(`/requests/${r.id}`, { method: 'DELETE' });
                router.back();
              },
              true,
            )
          }
        />
      )}
    </ScrollView>
  );
}

/** 稟議の当事者。コメントに立場を添える */
interface Roles {
  requesterId: string;
  reviewerIds: string[];
  assigneeId: string | null;
  meId: string;
}

/** 状態が動いた操作 (節目) の色 (C のキー。テーマで変わるので、描くときに読む)。流れの図と同じ。ほかの操作 (ラベル・添付など) は控えめに出す */
const MILESTONE: Record<string, keyof typeof C> = {
  created: 'gray',
  submitted: 'green',
  resubmitted: 'green',
  reopened: 'green',
  approved: 'accent',
  merged: 'purple',
  purchased: 'complete',
  rejected: 'closed',
  withdrawn: 'closed',
};

/**
 * やり取り: コメントと操作を時系列に並べる (Web と同じ。README 9.3 節)。
 * 日付が変わるところに区切りを入れ、状態が動いた操作は節目として色を付け、コメントには書いた人の立場を添える。
 * fresh は、開いている間に届いたほかの人のやり取り
 */
function TimelineList({ entries, kind, roles, fresh }: { entries: TimelineEntry[]; kind: RequestKind; roles: Roles; fresh: Set<string> }) {
  return (
    <>
      {entries.map((e, i) => {
        const divider = (i === 0 || dayKey(entries[i - 1].created_at) !== dayKey(e.created_at)) && (
          <View key={`day-${e.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: C.muted, borderColor: C.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, overflow: 'hidden' }}>
              {fmtDay(e.created_at)}
            </Text>
            <View style={{ flex: 1, height: 1, backgroundColor: C.borderMuted }} />
          </View>
        );
        const isNew = fresh.has(e.id);
        if (e.type === 'comment') {
          const uid = e.user?.id;
          const labels = [
            ...(uid && uid === roles.meId ? ['あなた'] : []),
            ...(uid && uid === roles.requesterId ? ['申請者'] : []),
            ...(uid && roles.reviewerIds.includes(uid) ? ['レビュアー'] : []),
            ...(uid && uid === roles.assigneeId ? ['担当者'] : []),
          ];
          const mine = uid === roles.meId;
          return [
            divider,
            <View key={e.id} style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
              <Avatar name={e.user?.name ?? '?'} size={28} />
              <View style={{ flex: 1, backgroundColor: C.card, borderColor: isNew ? C.yellow : mine ? C.accent : C.border, borderWidth: isNew ? 2 : 1, borderRadius: 8 }}>
                <View style={{ backgroundColor: mine ? C.accentSubtle : C.bg, padding: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, borderTopLeftRadius: 8, borderTopRightRadius: 8 }}>
                  <Text style={{ fontWeight: '700', color: C.fg }}>{e.user?.name ?? '退会したメンバー'}</Text>
                  {labels.map((l) => <Text key={l} style={[s.muted, { fontSize: 11, borderColor: C.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 6, overflow: 'hidden' }]}>{l}</Text>)}
                  {e.via === 'mcp' && <Text style={[s.muted, { fontWeight: '700' }]}>AI</Text>}
                  {isNew && <Text style={{ fontSize: 11, fontWeight: '700', color: C.yellow }}>新着</Text>}
                  <Text style={[s.muted, { fontSize: 12, marginLeft: 'auto' }]}>{fmtTime(e.created_at)}（{timeAgo(e.created_at)}）</Text>
                </View>
                <View style={{ padding: 10 }}><Markdown fontSize={14}>{e.body}</Markdown></View>
              </View>
            </View>,
          ];
        }
        const tone = MILESTONE[e.action] ? (C[MILESTONE[e.action]] as string) : undefined;
        return [
          divider,
          <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, marginLeft: tone ? 0 : 6 }}>
            <View style={{ width: tone ? 28 : 16, height: tone ? 28 : 16, borderRadius: 14, backgroundColor: tone ?? C.borderMuted }} />
            <Text style={[tone ? { color: C.fg, fontWeight: '700' } : s.muted, { flex: 1, fontSize: tone ? 14 : 12 }]}>
              {describeEvent(e, kind)}{e.metadata?.via === 'mcp' ? '（AI）' : ''}
              {isNew && <Text style={{ color: C.yellow }}>　新着</Text>}
            </Text>
            <Text style={[s.muted, { fontSize: 12 }]}>{fmtTime(e.created_at)}</Text>
          </View>,
        ];
      })}
    </>
  );
}
