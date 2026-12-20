import { apiFetch } from '@/lib/api';
import type { McpSettings } from '@/lib/types';
import McpPanel from './mcp-panel';

/** 設定画面の「AI との連携」(README 6.3 節)。MCP サーバーが無効な環境では何も出さない */
export default async function McpSettingsBox() {
  let data: McpSettings;
  try {
    data = await apiFetch<McpSettings>('/me/mcp');
  } catch {
    return null;
  }
  if (!data.enabled) return null;

  return (
    <div className="box" id="ai">
      <div className="box-head">
        <h2>AI との連携</h2>
        <span className="muted small">AI アシスタント（Claude など）から稟議の確認・下書き・コメント・家事の記録ができます</span>
      </div>
      <div className="box-body">
        {data.demo ? <p className="muted" style={{ margin: 0 }}>デモ用のアカウントでは使えません。</p> : <McpPanel data={data} />}
      </div>
    </div>
  );
}
