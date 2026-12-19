import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { queueFirstDraw } from '../firstDrawQueue';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

it('draws the first chart at once and gives each later one a task of its own, in order', () => {
  const drawn: string[] = [];
  for (const name of ['a', 'b', 'c']) queueFirstDraw(() => { drawn.push(name); });
  expect(drawn).toEqual(['a']);
  vi.advanceTimersToNextTimer();
  expect(drawn).toEqual(['a', 'b']);
  vi.advanceTimersToNextTimer();
  expect(drawn).toEqual(['a', 'b', 'c']);
});

it('draws at once again after the queue has emptied', () => {
  queueFirstDraw(() => {});
  vi.runAllTimers();
  const draw = vi.fn();
  expect(queueFirstDraw(draw)).toBeUndefined();
  expect(draw).toHaveBeenCalledOnce();
});

it('drops a waiting draw when its chart goes away, and keeps the others', () => {
  const gone = vi.fn();
  const kept = vi.fn();
  queueFirstDraw(() => {});
  const cancel = queueFirstDraw(gone);
  queueFirstDraw(kept);
  cancel!();
  vi.runAllTimers();
  expect(gone).not.toHaveBeenCalled();
  expect(kept).toHaveBeenCalledOnce();
});

it('keeps drawing the waiting charts after one throws', () => {
  const after = vi.fn();
  queueFirstDraw(() => {});
  queueFirstDraw(() => { throw new Error('one chart failed'); });
  queueFirstDraw(after);
  expect(() => vi.advanceTimersToNextTimer()).toThrow('one chart failed');
  vi.runAllTimers();
  expect(after).toHaveBeenCalledOnce();
});
