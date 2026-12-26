import { useState, useTransition, type FormEvent } from 'react';

export type FormAction = (fd: FormData) => Promise<{ error?: string }>;

/** フォームの内容をサーバーアクションに送り、返ってきたエラーと送信中の印を持つ */
export function useFormAction(action: FormAction) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setError(null);
    start(async () => {
      const r = await action(fd);
      if (r?.error) setError(r.error);
    });
  }
  return { error, pending, onSubmit };
}
