import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ outside: vi.fn(async () => true), inside: vi.fn(async () => ({ type: 'cancel' })) }));
vi.mock('react-native', () => ({ Linking: { openURL: h.outside } }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: h.inside }));
import { openLinksInApp, openUrl } from './openUrl';

beforeEach(() => {
  openLinksInApp(false);
  h.outside.mockClear();
  h.inside.mockClear();
});

it('ふだんは端末のブラウザで開く', async () => {
  await openUrl('https://example.com');
  expect(h.outside).toHaveBeenCalledExactlyOnceWith('https://example.com');
  expect(h.inside).not.toHaveBeenCalled();
});

it('録音中はアプリの中で開き、メールのリンクだけは外に渡す', async () => {
  openLinksInApp(true);
  await openUrl('https://example.com');
  expect(h.inside).toHaveBeenCalledExactlyOnceWith('https://example.com');
  await openUrl('mailto:a@example.com');
  expect(h.outside).toHaveBeenCalledExactlyOnceWith('mailto:a@example.com');
});
