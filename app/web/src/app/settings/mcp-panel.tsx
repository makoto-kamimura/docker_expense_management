'use client';
import { useState, useTransition } from 'react';
import { createMcpTokenAction, revokeMcpTokenAction, setMcpAccessAction } from '@/lib/actions';
import type { McpAccess, McpSettings } from '@/lib/types';

const ACCESS: { value: McpAccess; label: string }[] = [
  { value: 'off', label: 'オフ' },
  { value: 'read', label: '読むだけ' },
  { value: 'read_write', label: '読み書き' },
];

const PERMISSION_LABEL = { read: '読むだけ', read_write: '読み書き' } as const;

function fmt(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' });
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

/** MCP クライアントごとの接続の例 */
function connectExamples(endpoint: string, serverName: string, token: string) {
  return [
    { name: 'Claude Code', text: `claude mcp add --transport http ${serverName} ${endpoint} --header "Authorization: Bearer ${token}"` },
    { name: 'claude.ai のカスタムコネクタ', text: `URL: ${endpoint}\nリクエストヘッダー: Authorization: Bearer ${token}` },
    { name: 'n8n（MCP Client Tool）', text: `Endpoint: ${endpoint}\n認証: Bearer（トークンを入れる）` },
  ];
}

/** 「AI との連携」の中身 (利用の設定・トークン・最近の操作) */
export default function McpPanel({ data }: { data: McpSettings }) {
  const [err, setErr] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const activeTokens = data.tokens.filter((t) => !t.expired).length;

  const run = (fn: () => Promise<{ error?: string }>) => {
    setErr(null);
    start(async () => {
      const r = await fn();
      if (r?.error) setErr(r.error);
    });
  };

  return (
    <>
      {err && <div className="error">{err}</div>}

      <div className="mcp-section">
        <strong>AI からの利用</strong>
        <div className="mcp-choices" role="radiogroup" aria-label="AI からの利用">
          {ACCESS.map((a) => (
            <button
              key={a.value}
              type="button"
              role="radio"
              aria-checked={data.access === a.value}
              className={`btn-sm${data.access === a.value ? ' btn-primary' : ''}`}
              disabled={pending}
              onClick={() => data.access !== a.value && run(() => setMcpAccessAction(a.value))}
            >
              {a.label}
            </button>
          ))}
        </div>
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          AI アシスタント（Claude など）から、あなたの権限で RingiWoMerge を使えるようにします。AI の提供元に、ツールの結果（稟議のタイトル・理由・価格・コメント、メンバーの名前）が送られます。
          申請・承認・却下・マージ・完了にする操作は、AI からはできません（画面で行います）。
        </p>
      </div>

      <div className="mcp-section">
        <strong>AI 連携トークン</strong>
        <p className="muted small" style={{ margin: '4px 0 8px' }}>
          MCP クライアントに入れる合言葉です。実際にできることは、上の設定とトークンの権限の弱い方になります。
        </p>
        {data.tokens.length > 0 && (
          <table className="mcp-table">
            <thead>
              <tr><th>名前</th><th>権限</th><th>作成日</th><th>最後に使った日時</th><th>期限</th><th /></tr>
            </thead>
            <tbody>
              {data.tokens.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{PERMISSION_LABEL[t.permission]}</td>
                  <td>{fmtDate(t.created_at)}</td>
                  <td>{fmt(t.last_used_at)}</td>
                  <td>{t.expired ? <span className="error-text">期限切れ</span> : fmtDate(t.expires_at)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn-sm btn-danger"
                      disabled={pending}
                      onClick={() => confirm(`「${t.name}」を取り消しますか？ このトークンを使っている AI は接続できなくなります。`) && run(() => revokeMcpTokenAction(t.id))}
                    >
                      取り消す
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {created ? (
          <div className="notice" style={{ marginTop: 12 }}>
            <p style={{ marginTop: 0 }}>
              <strong>トークンを作りました。</strong>この画面を閉じると二度と表示できません。今コピーしてください。
            </p>
            <div className="actions">
              <code className="mcp-token">{created}</code>
              <button
                type="button"
                className="btn-sm"
                onClick={() => navigator.clipboard.writeText(created).then(() => setCopied(true))}
              >
                {copied ? 'コピーしました' : 'コピー'}
              </button>
            </div>
            <p className="small" style={{ marginBottom: 4 }}>接続の例</p>
            {connectExamples(data.endpoint, data.server_name, created).map((ex) => (
              <div key={ex.name} style={{ marginBottom: 8 }}>
                <div className="muted small">{ex.name}</div>
                <pre className="mcp-example">{ex.text}</pre>
              </div>
            ))}
            <button type="button" className="btn-sm" onClick={() => { setCreated(null); setCopied(false); }}>閉じる</button>
          </div>
        ) : activeTokens >= data.max_tokens ? (
          <p className="muted small">トークンは {data.max_tokens} 個まで作れます。使っていないものを取り消してください。</p>
        ) : (
          <form
            className="actions"
            style={{ marginTop: 12, flexWrap: 'wrap' }}
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const fd = new FormData(form);
              setErr(null);
              start(async () => {
                const r = await createMcpTokenAction(fd);
                if (r.error) setErr(r.error);
                else if (r.token) {
                  setCreated(r.token);
                  form.reset();
                }
              });
            }}
          >
            <input name="name" required maxLength={50} placeholder="名前（例: Claude Code（自宅の PC））" aria-label="トークンの名前" style={{ flex: 1, minWidth: 220 }} />
            <select name="permission" defaultValue="read" aria-label="権限">
              <option value="read">読むだけ</option>
              <option value="read_write">読み書き</option>
            </select>
            <select name="expires_in_days" defaultValue="90" aria-label="有効期限">
              <option value="30">30 日</option>
              <option value="90">90 日</option>
              <option value="365">365 日</option>
            </select>
            <button type="submit" disabled={pending}>{pending ? '作成中…' : 'トークンを作る'}</button>
          </form>
        )}
        <p className="muted small" style={{ marginBottom: 0 }}>
          接続先の URL: <code>{data.endpoint}</code>
        </p>
      </div>

      {data.oauth && (
        <div className="mcp-section">
          <strong>SSO のアカウントで接続する</strong>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            トークンの代わりに、上の URL だけを MCP クライアントに入れると、認証サーバーのログイン画面が開きます。
            {data.sso_linked ? '（SSO のアカウントは連携済みです）' : 'この方法を使うには、先に「SSO でログイン」の欄でアカウントを連携してください。'}
          </p>
        </div>
      )}

      <div className="mcp-section">
        <strong>最近の AI からの操作</strong>
        {data.recent_calls.length === 0 ? (
          <p className="muted small" style={{ margin: '4px 0 0' }}>まだありません。</p>
        ) : (
          <table className="mcp-table">
            <thead>
              <tr><th>日時</th><th>操作</th><th>結果</th></tr>
            </thead>
            <tbody>
              {data.recent_calls.map((c, i) => (
                <tr key={`${c.at}-${i}`}>
                  <td>{fmt(c.at)}</td>
                  <td>{c.title}</td>
                  <td>{c.ok ? '成功' : <span className="error-text">失敗（{c.error_code ?? 'error'}）</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
