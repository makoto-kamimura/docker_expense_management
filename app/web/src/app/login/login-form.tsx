'use client';
import { useFormAction, type FormAction } from '@/lib/use-form-action';

export default function LoginForm({ action }: { action: FormAction }) {
  const { error, pending, onSubmit } = useFormAction(action);

  return (
    <form onSubmit={onSubmit}>
      {error && <div className="error">{error}</div>}
      <div className="row">
        <label htmlFor="email">メールアドレス</label>
        <input id="email" name="email" type="email" required autoComplete="email" />
      </div>
      <div className="row">
        <label htmlFor="password">パスワード</label>
        <input id="password" name="password" type="password" required autoComplete="current-password" />
      </div>
      <button type="submit" className="btn-primary" disabled={pending} style={{ width: '100%' }}>
        {pending ? 'ログイン中…' : 'ログイン'}
      </button>
    </form>
  );
}
