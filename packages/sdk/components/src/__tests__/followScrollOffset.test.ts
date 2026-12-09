// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followScrollOffset, restoreScrollOffset } from '../visibleArea';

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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.replaceChildren(); });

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

/**
 * rAF driven by hand: each `frame(at)` runs the callbacks queued so far with the timestamp `at`, as a browser does after a stall. The clock
 * (`performance.now`) reads 0 when a follow starts, so frame timestamps are measured from it.
 */
function handFrames() {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  let queue: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queue.push(callback); return queue.length; });
  vi.stubGlobal('cancelAnimationFrame', () => { queue = []; });
  return (at: number) => { const run = queue; queue = []; for (const callback of run) callback(at); };
}

it('a main-thread stall does not use up a time window: content that grew during the stall still gets its place', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    followScrollOffset(element, 600, { until: { ms: 1000 } });
    expect(element.scrollTop).toBe(200);
    frame(0);
    frame(17);
    // The thread stalls for 1.2 s; the content grows meanwhile. The first frame after the stall writes the place.
    grow(900);
    frame(1217);
    expect(element.scrollTop).toBe(600);
  } finally { vi.unstubAllGlobals(); }
});

it('still ends a time window that only idles: steady frames with no growth stop following', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    followScrollOffset(element, 600, { until: { ms: 1000 } });
    for (let at = 0; at <= 1200; at += 17) frame(at);
    grow(900);
    for (let at = 1217; at <= 1300; at += 17) frame(at);
    expect(element.scrollTop).toBe(200);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps the window open after a stall: content that grows on a later frame still gets its place', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    followScrollOffset(element, 600, { until: { ms: 1000 } });
    frame(0);
    frame(1200);
    expect(element.scrollTop).toBe(200);
    grow(900);
    frame(1217);
    expect(element.scrollTop).toBe(600);
  } finally { vi.unstubAllGlobals(); }
});

it('writes once more on the frame that ends the window, so content that grew just before the end gets its place', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    followScrollOffset(element, 600, { until: { ms: 1000 } });
    for (let at = 0; at <= 986; at += 17) frame(at);
    grow(900);
    // 1003 ms counted: this frame ends the window, after its write.
    frame(1003);
    expect(element.scrollTop).toBe(600);
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  ['grows before the 12th retry: that retry writes the place', 11, 300],
  ['grows only after the 12th retry: there is no 13th write', 12, 0],
] as const)('a frame limit ends right after its last allowed write (restoreScrollOffset: 12 retries); the page %s', (_, before, expected) => {
  const { element, grow } = clamped(0);
  restoreScrollOffset(element, 300);
  frames(before);
  grow(900);
  frames(5);
  expect(element.scrollTop).toBe(expected);
});

it('does not spend a time window while content is still arriving, and still ends if it never arrives', () => {
  const frame = handFrames();
  try {
    const arriving = clamped(200);
    let loading = true;
    followScrollOffset(arriving.element, 600, { until: { ms: 1000 }, waitWhile: () => loading });
    for (let at = 0; at <= 5000; at += 50) frame(at);
    // 5 s of waiting: the window has not run; the content arrives and the place lands.
    loading = false;
    arriving.grow(900);
    frame(5050);
    expect(arriving.element.scrollTop).toBe(600);

    const never = clamped(200);
    followScrollOffset(never.element, 600, { until: { ms: 1000 }, waitWhile: () => true });
    // A part that never answers: the wait is bounded (30 s), then the 1 s window runs out.
    for (let at = 0; at <= 32_000; at += 50) frame(at);
    never.grow(900);
    frame(32_050);
    expect(never.element.scrollTop).toBe(200);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps following a held offset while content is still arriving: a shift the browser makes when late content grows above the place is written back', () => {
  const frame = handFrames();
  try {
    const { element } = clamped(900);
    let loading = true;
    const onEnd = vi.fn();
    followScrollOffset(element, 425, { until: { ms: 1000 }, waitWhile: () => loading, onEnd });
    for (let at = 0; at <= 100; at += 17) frame(at);
    // The offset holds, but a part still loads: the follow goes on instead of ending as reached.
    expect(element.scrollTop).toBe(425);
    expect(onEnd).not.toHaveBeenCalled();
    // The late content grows above the place and the browser's scroll anchoring moves the offset with it.
    element.scrollTop = 443;
    frame(117);
    expect(element.scrollTop).toBe(425);
    // The part answers: the place held through one more frame ends the follow as reached, at the reader's place.
    loading = false;
    for (let at = 134; at <= 200; at += 17) frame(at);
    expect(element.scrollTop).toBe(425);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith({ reason: 'reached', waitedOut: false });
  } finally { vi.unstubAllGlobals(); }
});

it.each([100, 1000])('ends the wait on the clock, 30 s after the follow started, at %i ms between frames; then its 1 s of frames runs', gap => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    const onEnd = vi.fn();
    followScrollOffset(element, 600, { until: { ms: 1000 }, waitWhile: () => true, onEnd });
    let at = 0;
    for (; at < 30_000; at += gap) frame(at);
    expect(onEnd).not.toHaveBeenCalled();
    // From the deadline the 1 s budget counts clipped frames (at most 50 ms each): 21 frames end it.
    for (let i = 0; i < 21; i += 1, at += gap) frame(at);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith({ reason: 'expired', waitedOut: true });
    grow(900);
    frame(at);
    expect(element.scrollTop).toBe(200);
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  ['a wheel inside the element', 'input', (element: HTMLElement) => element.dispatchEvent(new Event('wheel'))],
  ['the element leaves the document', 'detached', (element: HTMLElement) => element.remove()],
] as const)('tells why it ended after the wait ran out: %s → %s', (_, reason, act) => {
  const frame = handFrames();
  try {
    const { element } = clamped(200);
    const onEnd = vi.fn();
    followScrollOffset(element, 600, { until: { ms: 1000 }, waitWhile: () => true, onEnd });
    let at = 0;
    for (; at <= 30_000; at += 1000) frame(at);
    // In the 1 s budget after the wait: the follow ends for another reason before the budget runs out.
    act(element);
    frame(at += 50);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith({ reason, waitedOut: true });
  } finally { vi.unstubAllGlobals(); }
});

it('after the wait ran out, ends as reached only once the place has held through a frame after the write that reached it', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    const onEnd = vi.fn();
    followScrollOffset(element, 600, { until: { ms: 1000 }, waitWhile: () => true, onEnd });
    let at = 0;
    for (; at <= 30_000; at += 1000) frame(at);
    grow(900);
    // This frame's write reaches the place: the follow stays, so a layout change or a late focus in the next frame is still seen.
    frame(at += 50);
    expect(element.scrollTop).toBe(600);
    expect(onEnd).not.toHaveBeenCalled();
    frame(at += 50);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith({ reason: 'reached', waitedOut: true });
  } finally { vi.unstubAllGlobals(); }
});

it('a restore (restoreScrollOffset, the workspace maximize release) that has just reached its place still follows a room that shrinks for one frame and grows back', () => {
  const { element, grow } = clamped(200);
  restoreScrollOffset(element, 600);
  frames(1);
  grow(900);
  frames(1);
  expect(element.scrollTop).toBe(600);
  // The dock re-fits for one frame: the room shrinks to 300 and the browser clamps the offset, then the room comes back.
  grow(300);
  element.scrollTop = element.scrollTop;
  frames(1);
  grow(900);
  frames(2);
  expect(element.scrollTop).toBe(600);
});

it('reports reached, not expired, when the last allowed write of the budget is the one that reaches the place', () => {
  const frame = handFrames();
  try {
    const { element, grow } = clamped(200);
    const onEnd = vi.fn();
    followScrollOffset(element, 600, { until: { ms: 1000 }, waitWhile: () => true, onEnd });
    let at = 0;
    for (; at < 30_000; at += 1000) frame(at);
    // From the deadline the budget counts at most 50 ms a frame: the 21st frame ends it.
    for (let i = 0; i < 20; i += 1, at += 1000) frame(at);
    expect(onEnd).not.toHaveBeenCalled();
    grow(900);
    frame(at);
    expect(element.scrollTop).toBe(600);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith({ reason: 'reached', waitedOut: true });
  } finally { vi.unstubAllGlobals(); }
});
