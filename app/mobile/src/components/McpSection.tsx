import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, Share, Text, TextInput, View } from 'react-native';
import { apiFetch } from '@/api';
import { Button, C, Card, s } from '@/components/ui';
import type { McpAccess, McpSettings } from '@/types';

const ACCESS: { value: McpAccess; label: string }[] = [
  { value: 'off', label: 'オフ' },
  { value: 'read', label: '読むだけ' },
  { value: 'read_write', label: '読み書き' },
];
const PERMISSION_LABEL = { read: '読むだけ', read_write: '読み書き' } as const;
const EXPIRY = [30, 90, 365];

function fmt(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function Choice<T extends string | number>({ options, value, onChange, disabled }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginTop: 6 }} accessibilityRole="radiogroup">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => onChange(o.value)}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: on ? C.green : C.border,
              backgroundColor: on ? C.green : C.bg,
            }}
          >
            <Text style={{ color: on ? '#fff' : C.fg, fontSize: 13 }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** アカウントの「AI との連携」(README 6.3 節)。MCP サーバーが無効な環境では何も出さない */
export default function McpSection() {
  const [data, setData] = useState<McpSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [permission, setPermission] = useState<'read' | 'read_write'>('read');
  const [days, setDays] = useState(90);
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFetch<McpSettings>('/me/mcp').then(setData).catch(() => setData(null));
  }, []);
  useEffect(load, [load]);

  if (!data?.enabled) return null;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      load();
    } catch (e) {
      Alert.alert('エラー', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createToken = () =>
    run(async () => {
      const r = await apiFetch<{ token: string }>('/me/mcp-tokens', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), permission, expires_in_days: days }),
      });
      setCreated(r.token);
      setName('');
    });

  const revoke = (id: string, tokenName: string) =>
    Alert.alert(`「${tokenName}」を取り消しますか？`, 'このトークンを使っている AI は接続できなくなります。', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '取り消す', style: 'destructive', onPress: () => void run(() => apiFetch(`/me/mcp-tokens/${id}`, { method: 'DELETE' })) },
    ]);

  const shareToken = (token: string) =>
    Share.share({
      message: `MCP の接続先: ${data.endpoint}\nAuthorization: Bearer ${token}\n\nClaude Code:\nclaude mcp add --transport http ${data.server_name} ${data.endpoint} --header "Authorization: Bearer ${token}"`,
    });

  const small = [s.muted, { fontSize: 12, marginTop: 6 }];
  const activeTokens = data.tokens.filter((t) => !t.expired).length;

  return (
    <View style={{ marginTop: 16 }}>
      <Card title="AI との連携" ja="AI アシスタントから稟議の確認・下書き・コメント・家事の記録ができる">
        {data.demo ? (
          <Text style={s.muted}>デモ用のアカウントでは使えません。</Text>
        ) : (
          <>
            <Text style={{ color: C.fg, fontWeight: '600' }}>AI からの利用</Text>
            <Choice
              options={ACCESS}
              value={data.access}
              disabled={busy}
              onChange={(access) => void run(() => apiFetch('/me/mcp-access', { method: 'PUT', body: JSON.stringify({ access }) }))}
            />
            <Text style={small}>
              AI アシスタント（Claude など）から、あなたの権限で RingiWoMerge を使えるようにします。AI の提供元に、ツールの結果（稟議のタイトル・理由・価格・コメント、メンバーの名前）が送られます。申請・承認・マージなどは AI からはできません。
            </Text>

            <Text style={{ color: C.fg, fontWeight: '600', marginTop: 16 }}>AI 連携トークン</Text>
            {data.tokens.map((t) => (
              <View key={t.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: C.fg }}>{t.name}（{PERMISSION_LABEL[t.permission]}）</Text>
                  <Text style={[s.muted, { fontSize: 12 }]}>
                    最後に使った日時 {fmt(t.last_used_at)} ・ {t.expired ? '期限切れ' : `期限 ${fmt(t.expires_at)}`}
                  </Text>
                </View>
                <Button title="取り消す" variant="danger" size="sm" disabled={busy} onPress={() => revoke(t.id, t.name)} />
              </View>
            ))}

            {created ? (
              <View style={{ marginTop: 12, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: C.border, backgroundColor: C.bg }}>
                <Text style={{ color: C.fg, fontWeight: '600' }}>トークンを作りました（この画面を離れると二度と表示できません）</Text>
                <TextInput value={created} editable={false} selectTextOnFocus multiline style={[s.input, { marginTop: 8, fontSize: 12 }]} />
                <Button title="共有してコピーする" variant="primary" onPress={() => void shareToken(created)} style={{ marginTop: 8 }} />
                <Button title="閉じる" onPress={() => setCreated(null)} style={{ marginTop: 6 }} />
              </View>
            ) : activeTokens >= data.max_tokens ? (
              <Text style={small}>トークンは {data.max_tokens} 個まで作れます。使っていないものを取り消してください。</Text>
            ) : (
              <View style={{ marginTop: 12 }}>
                <TextInput
                  style={s.input}
                  value={name}
                  onChangeText={setName}
                  maxLength={50}
                  placeholder="名前（例: Claude Code（自宅の PC））"
                  placeholderTextColor={C.muted}
                  accessibilityLabel="トークンの名前"
                />
                <Choice options={[{ value: 'read' as const, label: '読むだけ' }, { value: 'read_write' as const, label: '読み書き' }]} value={permission} onChange={setPermission} />
                <Choice options={EXPIRY.map((d) => ({ value: d, label: `${d} 日` }))} value={days} onChange={setDays} />
                <Button title="トークンを作る" busy={busy} disabled={!name.trim()} onPress={() => void createToken()} style={{ marginTop: 8 }} />
              </View>
            )}
            <Text style={small} selectable>接続先の URL: {data.endpoint}</Text>
            {data.oauth && (
              <Text style={small}>
                トークンの代わりに、この URL だけを MCP クライアントに入れると、SSO のアカウントで接続できます
                {data.sso_linked ? '（連携済み）。' : '（先に SSO のアカウントを連携してください）。'}
              </Text>
            )}

            <Text style={{ color: C.fg, fontWeight: '600', marginTop: 16 }}>最近の AI からの操作</Text>
            {data.recent_calls.length === 0 ? (
              <Text style={small}>まだありません。</Text>
            ) : (
              data.recent_calls.slice(0, 20).map((c, i) => (
                <Text key={`${c.at}-${i}`} style={[{ color: c.ok ? C.fg : C.red, fontSize: 13, marginTop: 4 }]}>
                  {fmt(c.at)}  {c.title}{c.ok ? '' : `（失敗: ${c.error_code ?? 'error'}）`}
                </Text>
              ))
            )}
          </>
        )}
      </Card>
    </View>
  );
}
