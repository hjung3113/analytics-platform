import { afterEach, expect, it, vi } from 'vitest';
import { createToastStore } from '../toast-store';

afterEach(() => vi.useRealTimers());

it('retirement clears every timer and rejects further updates from that generation', () => {
  vi.useFakeTimers();
  const previous = createToastStore('previous');
  const next = createToastStore('next');
  previous.add({ id: 1, text: 'previous', tone: 'info' }, 10);
  next.add({ id: 2, text: 'next', tone: 'info' }, 20);
  previous.retire();
  expect(previous.add({ id: 3, text: 'late', tone: 'info' }, 10)).toBe(false);
  expect(previous.get()).toEqual([]);
  expect(next.get().map(toast => toast.text)).toEqual(['next']);
  expect(vi.getTimerCount()).toBe(1);
});

it('keeps the four newest toasts and restarts a held timeout on release', () => {
  vi.useFakeTimers();
  const store = createToastStore('current');
  for (const id of [1, 2, 3, 4, 5]) store.add({ id, text: String(id), tone: 'info' }, 10);
  expect(store.get().map(toast => toast.id)).toEqual([2, 3, 4, 5]);
  expect(vi.getTimerCount()).toBe(4);
  store.hold(5, true);
  vi.advanceTimersByTime(10);
  expect(store.get().map(toast => toast.id)).toEqual([5]);
  store.hold(5, false);
  vi.advanceTimersByTime(10);
  expect(store.get()).toEqual([]);
});
