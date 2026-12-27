import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { PanelChecking } from '../PanelChecking';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('waits as a loading panel, and shows its sentence only from the third second', () => {
  render(<I18nProvider><PanelChecking /></I18nProvider>);
  const sentence = screen.getByText('유지한 설비를 확인하는 중입니다.');
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  expect(sentence).toHaveClass('sr-only');
  act(() => { vi.advanceTimersByTime(2_900); });
  expect(sentence).toHaveClass('sr-only');
  act(() => { vi.advanceTimersByTime(200); });
  expect(sentence).not.toHaveClass('sr-only');
});
