'use client';
import { useEffect, useState } from 'react';
import { claudePrompt, markdownFileName } from '@/lib/claude-prompt';
import type { RequestDetail } from '@/lib/types';

/**
 * 保存してある下書きを、Claude に渡して相談できる文章 (Markdown) のファイルで出すボタン (README 8.10 節)。サイドバーに置く。
 * 貼り付けでも使えるように、同じ文章をコピーもする。
 */
export default function ExportMarkdown({ detail, typeName }: { detail: RequestDetail; typeName: string }) {
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  const output = async () => {
    const text = claudePrompt(detail, typeName);
    // 先にコピーする (ファイルの保存の画面が出ると、コピーできなくなるブラウザがあるため)
    let copied = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = markdownFileName(detail.request.title);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setMessage(copied ? '出力しました（同じ文章をコピーもしました）' : '出力しました');
  };
  return (
    <>
      <button type="button" className="btn-sm" onClick={output} title="保存してある内容を、Claude に渡して相談できる文章（Markdown）のファイルで出します。貼り付けられるようにコピーもします">
        mdファイル出力
      </button>
      <p className="muted" role="status" style={{ marginTop: 4 }}>{message || '下書きをファイルで出し、コピーもします'}</p>
    </>
  );
}
