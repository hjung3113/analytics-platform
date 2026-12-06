// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useStableCallback } from '../useStableCallback';

it('keeps one identity and calls the latest callback, so a memoized holder never writes through an old one (#3641)', () => {
  const first = vi.fn((_value: string) => 'first');
  const second = vi.fn((_value: string) => 'second');
  const { result, rerender } = renderHook(({ callback }) => useStableCallback(callback), { initialProps: { callback: first } });
  const held = result.current;
  rerender({ callback: second });
  expect(result.current).toBe(held);
  expect(held('x')).toBe('second');
  expect(second).toHaveBeenCalledWith('x');
  expect(first).not.toHaveBeenCalled();
});
