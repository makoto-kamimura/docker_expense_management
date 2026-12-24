'use client';
import { useEffect, useState } from 'react';
import { claudePrompt } from '@/lib/claude-prompt';
import type { RequestDetail } from '@/lib/types';

/** 保存してある下書きを、Claude に貼り付けて相談できる文章としてコピーするボタン (README 8.10 節) */
export default function CopyForClaude({ detail, typeName }: { detail: RequestDetail; typeName: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), 3000);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(claudePrompt(detail, typeName));
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <button type="button" onClick={copy} title="保存してある内容を、Claude にそのまま貼り付けて相談できる文章（Markdown）でコピーします">
        {state === 'copied' ? 'コピーしました' : 'Claude に聞く文章をコピー'}
      </button>
      <span className={state === 'failed' ? 'muted small' : 'sr-only'} role="status">
        {state === 'failed' ? 'コピーできませんでした。ブラウザのコピーの許可を確認してください。' : state === 'copied' ? 'コピーしました' : ''}
      </span>
    </>
  );
}
