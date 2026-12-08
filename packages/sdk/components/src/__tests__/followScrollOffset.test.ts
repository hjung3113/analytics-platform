// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followScrollOffset } from '../visibleArea';

/** A scroll area whose `scrollTop` is clamped to the room it has now, like the browser, and whose room can grow later. */
function clamped(initialRoom: number) {
  const element = document.createElement('div');
  document.body.append(element);
  let room = initialRoom;
  let top = 0;
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, room)); } });
  return { element, grow: (next: number) => { room = next; } };
}
const frames = (count: number) => { for (let i = 0; i < count; i += 1) vi.advanceTimersByTime(17); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] }); });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

it.each([
  ['start', 0],
  ['frame', 300],
] as const)('with takeOverFrom %s, a press before the first frame leaves the offset at %i', (takeOverFrom, expected) => {
  const { element, grow } = clamped(0);
  followScrollOffset(element, 300, { until: { frames: 12 }, takeOverFrom });
  element.dispatchEvent(new Event('pointerdown'));
  grow(900);
  frames(3);
  expect(element.scrollTop).toBe(expected);
});

it('calls onEnd once when the follow ends by itself, and never after the caller stops it', () => {
  const held = clamped(900);
  const onEnd = vi.fn();
  followScrollOffset(held.element, 300, { until: { ms: 1000 }, onEnd });
  frames(3);
  expect(onEnd).toHaveBeenCalledTimes(1);

  const stopped = clamped(0);
  const onStoppedEnd = vi.fn();
  const stop = followScrollOffset(stopped.element, 300, { until: { ms: 1000 }, onEnd: onStoppedEnd });
  frames(1);
  stop();
  stopped.element.dispatchEvent(new Event('wheel'));
  frames(80);
  expect(onStoppedEnd).not.toHaveBeenCalled();
});
