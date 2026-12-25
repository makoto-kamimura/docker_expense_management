import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginForm from './login-form';

afterEach(cleanup);

function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText('メールアドレス'), { target: { value: 'a@example.com' } });
  fireEvent.change(screen.getByLabelText('パスワード'), { target: { value: 'pw' } });
  fireEvent.submit(screen.getByRole('button').closest('form')!);
}

describe('LoginForm', () => {
  it('入力した内容を渡し、待っている間は押せない', async () => {
    let finish!: (r: { error?: string }) => void;
    const action = vi.fn((_fd: FormData) => new Promise<{ error?: string }>((resolve) => { finish = resolve; }));
    render(<LoginForm action={action} />);
    await act(async () => fillAndSubmit());
    expect(Object.fromEntries(action.mock.calls[0][0])).toEqual({ email: 'a@example.com', password: 'pw' });
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish({}));
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('失敗したら理由を出し、次に送ったときに消す', async () => {
    const action = vi.fn()
      .mockResolvedValueOnce({ error: 'メールアドレスかパスワードが違います' })
      .mockResolvedValueOnce({});
    render(<LoginForm action={action} />);
    await act(async () => fillAndSubmit());
    screen.getByText('メールアドレスかパスワードが違います');
    await act(async () => fillAndSubmit());
    expect(screen.queryByText('メールアドレスかパスワードが違います')).toBeNull();
  });
});
