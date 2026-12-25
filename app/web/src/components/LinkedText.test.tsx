import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import LinkedText from './LinkedText';

afterEach(cleanup);

describe('LinkedText', () => {
  it('URL だけを、新しいタブで開くリンクにする', () => {
    const { container } = render(<LinkedText>{'使い方は https://example.com/a を見てください。'}</LinkedText>);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://example.com/a');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(container.textContent).toBe('使い方は https://example.com/a を見てください。');
  });

  it('文字のタグは、そのまま文字として出す', () => {
    const { container } = render(<LinkedText>{'<b>太字</b>'}</LinkedText>);
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toBe('<b>太字</b>');
  });
});
