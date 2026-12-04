import { afterEach, expect, it, vi } from 'vitest';
import { createToastTimers } from '../toast-timers';

afterEach(() => vi.useRealTimers());

it('retires every timer of its generation and leaves the next generation armed', () => {
  vi.useFakeTimers();
  const expirePrevious = vi.fn();
  const expireNext = vi.fn();
  const previous = createToastTimers('previous', expirePrevious);
  const next = createToastTimers('next', expireNext);
  previous.start(1, 10);
  previous.start(2, 15);
  next.start(3, 20);

  previous.retire();

  expect(previous.isRetired()).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(20);
  expect(expirePrevious).not.toHaveBeenCalled();
  expect(expireNext).toHaveBeenCalledExactlyOnceWith(3);
});

it('evicts the oldest held toast and restarts a released timer for its full duration', () => {
  vi.useFakeTimers();
  const onExpire = vi.fn();
  const timers = createToastTimers('current', onExpire);
  timers.start(1, 10);
  timers.hold(1, true);
  for (const id of [2, 3, 4, 5]) timers.start(id, 10);

  timers.hold(1, false);
  expect(vi.getTimerCount()).toBe(4);
  vi.advanceTimersByTime(4);
  timers.hold(5, true);
  vi.advanceTimersByTime(10);
  expect(onExpire.mock.calls).toEqual([[2], [3], [4]]);

  onExpire.mockClear();
  timers.hold(5, false);
  vi.advanceTimersByTime(9);
  expect(onExpire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onExpire).toHaveBeenCalledExactlyOnceWith(5);
  expect(vi.getTimerCount()).toBe(0);
});
