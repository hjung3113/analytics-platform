import { TimelineViewStore } from '../timelineView';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GestureOf } from '../timelineGestures';
import { analysisGesture } from './analysisGesture';
import type { TimelineBrush, TimelineFrame, TimelineScene } from '../timelineHost';
import { createSnapSession, type SnapPoint } from '../timelineRangeSnap';

let color = 'rgb(1, 1, 1)';
vi.mock('@ap/ui/theme', async original => ({ ...await original<object>(), readColorToken: () => color }));
const { createTimelineHost } = await import('../timelineHost');

/** Every tick label with the colour it was written in. */
let written: string[];
/** How many range bands were drawn since the last look. */
let bands: number;
let queue: Map<number, FrameRequestCallback>; let counter: number; let themeChanged: () => void;
const mountedHosts: (() => void)[] = [];
const flush = () => { const tasks = [...queue.values()]; queue.clear(); tasks.forEach(run => run(0)); };
beforeEach(() => {
  queue = new Map(); counter = 0; written = []; bands = 0; color = 'rgb(1, 1, 1)';
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('MutationObserver', class { constructor(run: () => void) { themeChanged = run; } observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; } });
  const context = new Proxy({ measureText: () => ({ width: 10 }), fillText: () => { written.push(String(context.fillStyle)); }, strokeRect: () => { bands++; } } as Record<string, unknown>, { get: (target, name) => target[String(name)] ?? (() => {}) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
});
afterEach(() => { mountedHosts.splice(0).forEach(destroy => destroy()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A timeline of 0–1000 whose scene only notes what it is asked. The plot is 600 px less the names. */
function timeline(brush: TimelineBrush | null = null, more: Partial<TimelineScene> = {}) {
  let domain: [number, number] = [0, 1000]; const frames: TimelineFrame[] = [], pressed = vi.fn();
  const scene: TimelineScene = {
    gutter: 112,
    domain: () => domain, contentHeight: () => 240, boxHeight: () => 200, ticks: () => [{ time: 0, text: '0' }], restyle: () => {},
    drawHeader: () => {}, drawRows: (_, frame) => { frames.push(frame); return false; }, drawnNothing: () => {}, drawMarks: () => {}, drawSelection: () => {},
    hoverAt: () => ({ text: null, ofFrame: false }), press: pressed, onHover: () => {}, ...more,
  };
  const canvas = document.createElement('canvas');
  const overlay = document.createElement('canvas');
  const tooltip = document.createElement('div');
  const host = createTimelineHost({ root: document.createElement('section'), scroll: document.createElement('div'), canvas, overlay, axis: document.createElement('canvas'), spacer: document.createElement('div'), tooltip }, scene, brush);
  const held = new Set<number>();
  Object.assign(canvas, { setPointerCapture: (id: number) => held.add(id), hasPointerCapture: (id: number) => held.has(id), releasePointerCapture: (id: number) => held.delete(id) });
  const point = (type: string, clientX: number, pointerId = 1) => canvas.dispatchEvent(new PointerEvent(type, { clientX, clientY: 10, pointerId, button: 0 }));
  const wheel = (init: WheelEventInit) => { const event = new WheelEvent('wheel', { cancelable: true, clientX: 300, ...init }); canvas.dispatchEvent(event); return event; };
  return { host, overlay, frames, held, pressed, point, wheel, tooltip, setDomain: (next: [number, number]) => { domain = next; } };
}

it('leaves a plain wheel to the page and zooms with Ctrl', () => {
  const { host, wheel } = timeline(); flush();
  expect(wheel({ deltaY: -400 }).defaultPrevented).toBe(false); expect(host.view()).toEqual([0, 1000]);
  expect(wheel({ deltaY: -400, ctrlKey: true }).defaultPrevented).toBe(true); expect(host.view()[1] - host.view()[0]).toBeLessThan(1000);
});

it('C44 closes a LaneTimeline tooltip on a wheel zoom at the full range', () => {
  const onHover = vi.fn();
  const { host, point, wheel } = timeline(null, { onHover, hoverAt: () => ({ text: 'Bar', ofFrame: false }) }); flush();
  point('pointermove', 300);
  expect(onHover).toHaveBeenLastCalledWith('Bar');
  wheel({ ctrlKey: true, deltaY: 400 }); flush();
  expect(host.view()).toEqual([0, 1000]);
  expect(onHover).toHaveBeenLastCalledWith(null);
});

it('opens at the pointer when a press lands before the text of the tooltip is committed', () => {
  const { host, point, tooltip } = timeline(null, { externalTooltipText: true, hoverAt: () => ({ text: 'bar', ofFrame: false }) }); flush();
  point('pointermove', 300); point('pointerdown', 300);
  host.setTooltipText('Words');
  expect(tooltip.hidden).toBe(false);
  expect([tooltip.style.left, tooltip.style.top]).toEqual(['312px', '22px']);
});

it('takes no press or zoom between other data and its first frame', () => {
  const { host, pressed, point, wheel, setDomain } = timeline(); flush();
  setDomain([5000, 9000]); host.restart();
  point('pointerdown', 300); point('pointerup', 300); wheel({ deltaY: -400, ctrlKey: true });
  expect(pressed).not.toHaveBeenCalled(); expect(host.view()).toEqual([5000, 9000]);
  flush(); point('pointerdown', 300); point('pointerup', 300);
  expect(pressed).toHaveBeenCalledTimes(1);
});

it('follows only the pointer that started the drag', () => {
  const { host, point } = timeline(); flush();
  host.zoom(0.5); flush(); const before = host.view();
  point('pointerdown', 300, 1); point('pointermove', 200, 2); point('pointerup', 200, 2);
  expect(host.view()).toEqual(before);
  point('pointermove', 200, 1); expect(host.view()[0]).toBeGreaterThan(before[0]);
});

it('keeps the range of the first finger when a second one comes down and lifts', () => {
  const onSelect = vi.fn(), { point, held } = timeline({ mode: true, range: null, onSelect }); flush();
  point('pointerdown', 200, 1); point('pointermove', 300, 1);
  point('pointerdown', 500, 2); point('pointermove', 550, 2); point('pointerup', 550, 2); point('lostpointercapture', 550, 2);
  expect(onSelect).not.toHaveBeenCalled(); expect([...held]).toEqual([1]);
  point('pointerup', 300, 1);
  expect(onSelect).toHaveBeenCalledTimes(1);
  const [from, to] = onSelect.mock.calls[0] as [number, number]; expect(from).toBeLessThan(to); expect(held.size).toBe(0);
});

it('ends a drag whose release went to another window, so the next press picks a range', () => {
  const onSelect = vi.fn(), { point, held } = timeline({ mode: true, range: null, onSelect }); flush();
  point('pointerdown', 200, 1); point('pointermove', 300, 1);
  window.dispatchEvent(new Event('blur')); expect(held.size).toBe(0);
  point('pointerdown', 200, 2); point('pointermove', 300, 2); point('pointerup', 300, 2);
  expect(onSelect).toHaveBeenCalledTimes(1);
  // The pointer can also be gone without a word: then the canvas no longer holds it.
  point('pointerdown', 200, 3); point('pointermove', 300, 3); bands = 0; flush(); expect(bands).toBe(1); held.clear();
  point('pointerdown', 400, 4); bands = 0; expect(queue.size, 'a frame without the band of the lost drag').toBe(1); flush(); expect(bands).toBe(0);
  point('pointermove', 500, 4); point('pointerup', 500, 4);
  expect(onSelect).toHaveBeenCalledTimes(2);
});

it('lets go of the pointer when other data comes during a drag', () => {
  const { host, held, point } = timeline(); flush();
  point('pointerdown', 300); expect(held.size).toBe(1);
  host.restart(); expect(held.size).toBe(0);
});

it('reads the colours again and draws once when the theme changes', () => {
  const { host, frames } = timeline(); flush();
  expect(host.color('text-secondary')).toBe('rgb(1, 1, 1)');
  expect(new Set(written)).toEqual(new Set(['rgb(1, 1, 1)'])); written = [];
  color = 'rgb(2, 2, 2)'; const drawn = frames.length; themeChanged(); themeChanged();
  expect(host.color('text-secondary')).toBe('rgb(2, 2, 2)'); flush(); expect(frames).toHaveLength(drawn + 1);
  expect(new Set(written)).toEqual(new Set(['rgb(2, 2, 2)']));
});

/** An analysis timeline whose gestures can be given. Its rows are 24 px at first. */
function analysisTimeline(gestureOf: GestureOf = analysisGesture, leastSpan?: number) {
  const moves: string[] = [], ranges: unknown[] = []; let high = 24, held = 0;
  const view = new TimelineViewStore();
  const owner = view.attach({
    apply: () => {}, read: () => view.get(), effective: state => state ?? view.get(),
    revealBar: () => false, limits: () => ({ domain: [0, 1000], leastSpan }),
  });
  view.onMove(({ phase }) => { moves.push(phase); });
  const canvas = document.createElement('canvas'), axis = document.createElement('canvas');
  const root = document.createElement('section');
  root.append(canvas, axis);
  document.body.append(root);
  const host = createTimelineHost({ root, scroll: document.createElement('div'), canvas, overlay: document.createElement('canvas'), axis, spacer: document.createElement('div'), tooltip: document.createElement('div') }, {
    gutter: 112, gestureOf, leastSpan: () => leastSpan,
    analysis: {
      during: run => view.during(run), onRange: range => { ranges.push(range); }, rowHeight: () => high,
      resizeRows: next => { high = next; }, holdRows: () => { held++; const was = high; return () => { high = was; }; },
      take: (restore, release) => owner.take('drag', restore, release),
      beginWheel: () => owner.begin('wheel') ?? false, endWheel: () => owner.end('wheel'), endKey: owner.endKey,
    },
    domain: () => [0, 1000], contentHeight: () => 240, boxHeight: () => 200, ticks: () => [{ time: 0, text: '0' }], restyle: () => {},
    drawHeader: () => {}, drawRows: () => false, drawnNothing: () => {}, drawMarks: () => {}, drawSelection: () => {}, hoverAt: () => ({ text: null, ofFrame: false }), press: () => {}, onHover: () => {},
  }, null);
  mountedHosts.push(() => { host.destroy(); root.remove(); });
  flush();
  const point = (type: string, x: number, y: number, init: PointerEventInit = {}, on = canvas) => { on.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, button: 0, ...init })); };
  const wheel = (init: WheelEventInit) => { canvas.dispatchEvent(new WheelEvent('wheel', { cancelable: true, clientX: 300, ...init })); };
  return { host, axis, moves, ranges, point, wheel, view, rowHeight: () => high, holds: () => held };
}
const span = ([from, to]: readonly [number, number]) => to - from;

it('asks one function what an event does, with the part it starts on', () => {
  const asked: string[] = [], { axis, point, wheel, host, rowHeight } = analysisTimeline((event, part) => {
    asked.push(`${event.type} ${part}`); return event.type === 'wheel' ? 'both.zoom' : part === 'axis' ? 'time.zoom' : part === 'names' ? 'rows.zoom' : null;
  });
  wheel({ deltaY: -100 }); expect(span(host.view())).toBeLessThan(1000); expect(rowHeight()).toBeGreaterThan(24);
  host.showAll(); flush();
  // The time axis: pulled to the right it is longer, and the time under the pointer stays.
  point('pointerdown', 300, 5, {}, axis); point('pointermove', 350, 5, {}, axis); point('pointerup', 350, 5, {}, axis); flush();
  const [from, to] = host.view(), time = (300 - 112) / 488 * 1000; expect(to - from).toBeCloseTo(1000 * Math.exp(-0.5)); expect(from + (300 - 112) / 488 * (to - from)).toBeCloseTo(time);
  // The names: pulled down the rows are higher, and the time stays.
  const high = rowHeight(); point('pointerdown', 20, 50); point('pointermove', 20, 100); point('pointerup', 20, 100);
  expect(rowHeight()).toBeCloseTo(high * Math.exp(0.5)); expect(host.view()).toEqual([from, to]);
  point('pointerdown', 300, 50); point('pointermove', 400, 50); expect(host.view()).toEqual([from, to]);
  expect(asked).toEqual(['wheel plot', 'pointerdown axis', 'pointerdown names', 'pointerdown plot']);
});

it('leaves the axis and the names alone without other gestures', () => {
  const { axis, point, host, ranges, moves } = analysisTimeline();
  for (const [x, on] of [[300, axis], [20, undefined]] as const) { point('pointerdown', x, 5, {}, on); point('pointermove', x + 80, 80, {}, on); point('pointerup', x + 80, 80, {}, on); }
  expect(host.view()).toEqual([0, 1000]); expect(ranges).toEqual([]); expect(moves).toEqual([]);
});

it.each(['Escape', 'blur', 'pointercancel'])('goes back to what stood before a drag that ends by %s', how => {
  const { host, point, moves, rowHeight } = analysisTimeline(event => event.type === 'wheel' ? null : 'both.zoom');
  host.zoom(0.5); flush(); const before = host.view();
  point('pointerdown', 300, 50); point('pointermove', 420, 90); expect(host.view()).not.toEqual(before); expect(rowHeight()).not.toBe(24);
  if (how === 'Escape') host.dropDrag(); else if (how === 'blur') window.dispatchEvent(new Event('blur')); else point('pointercancel', 420, 90);
  expect(host.view()).toEqual(before); expect(rowHeight()).toBe(24); expect(moves).toEqual(['start', 'end']);
  point('pointermove', 500, 90); expect(host.view()).toEqual(before);
});

it('keeps a plain timeline where a cancelled drag left it', () => {
  const { host, point } = timeline(); flush(); host.zoom(0.5); flush(); const before = host.view();
  point('pointerdown', 300); point('pointermove', 200); const moved = host.view(); host.dropDrag();
  expect(moved).not.toEqual(before); expect(host.view()).toEqual(moved);
});

it('takes turns of the wheel that follow each other as one move, and a drag as another', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { moves, wheel, point, view } = analysisTimeline();
    wheel({ deltaY: -100, ctrlKey: true }); vi.advanceTimersByTime(100); wheel({ deltaY: -100, ctrlKey: true }); vi.advanceTimersByTime(100); expect(moves).toEqual(['start']);
    vi.advanceTimersByTime(60); expect(moves).toEqual(['start', 'end']);
    wheel({ deltaY: 40, shiftKey: true }); point('pointerdown', 300, 50, { shiftKey: true }); point('pointermove', 260, 50); expect(moves.slice(2)).toEqual(['start', 'end', 'start']);
    point('pointerup', 260, 50); vi.advanceTimersByTime(500); expect(moves.slice(2)).toEqual(['start', 'end', 'start', 'end']);
    view.begin('key:Equal'); view.begin('key:Equal'); view.endKey('Equal'); expect(moves.slice(6)).toEqual(['start', 'end']);
  } finally { vi.useRealTimers(); }
});

it('says nothing about moving while a range is picked', () => {
  const { moves, ranges, point } = analysisTimeline(); point('pointerdown', 200, 50); point('pointermove', 300, 50); point('pointerup', 300, 50);
  expect(moves).toEqual([]); expect(ranges).toHaveLength(2);
});

it('zooms no closer than the shortest time it is given', () => {
  const { host } = analysisTimeline(undefined, 50); for (let i = 0; i < 40; i++) host.zoom(0.5);
  expect(span(host.view())).toBeCloseTo(50);
  const plain = timeline(); for (let i = 0; i < 40; i++) plain.host.zoom(0.5); expect(span(plain.host.view())).toBeCloseTo(1);
});

it('goes to no shorter time than that by a view given to it either', () => {
  const { host } = analysisTimeline(undefined, 50);
  host.setView([500, 510]); expect(host.view()).toEqual([480, 530]);
  host.setView([0, 10]); expect(host.view()).toEqual([0, 50]);
  host.restart([990, 1000]); expect(host.view()).toEqual([950, 1000]);
  const plain = timeline(); plain.host.setView([500, 510]); expect(plain.host.view()).toEqual([500, 510]);
});

it('keeps full resolution while the resting frame is made part by part', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); vi.stubGlobal('devicePixelRatio', 2);
  try {
    let parts = 0; const sharpen = vi.fn((_: TimelineFrame) => ++parts % 3 === 0 ? 'draw' as const : 'continue' as const), { host, frames } = timeline(null, { sharpen }); flush(); host.prepare(true);
    host.zoom(0.5); flush(); host.prepare(true); expect(frames.at(-1)?.ratio).toBe(2);
    vi.advanceTimersByTime(120); expect(sharpen).toHaveBeenCalledTimes(1); expect(sharpen.mock.calls[0]?.[0].ratio).toBe(2);
    // Something else asks for a frame meanwhile: it does not have to do the rest at once.
    host.schedule(); flush(); expect(frames.at(-1)?.ratio).toBe(2);
    vi.advanceTimersByTime(5); expect(sharpen).toHaveBeenCalledTimes(3); flush(); expect(frames.at(-1)?.ratio).toBe(2);
    // A move in the middle begins again, and nothing goes on once the timeline is gone.
    host.zoom(0.5); flush(); host.prepare(true); vi.advanceTimersByTime(120); expect(sharpen).toHaveBeenCalledTimes(4); host.zoom(0.5); flush(); host.prepare(true); vi.advanceTimersByTime(100); expect(sharpen).toHaveBeenCalledTimes(4);
    host.destroy(); vi.advanceTimersByTime(500); expect(sharpen).toHaveBeenCalledTimes(4);
  } finally { vi.useRealTimers(); }
});

it('re-judges the resting pointer on a changed frame without flicker, and skips it during zoom, drag, leave or restart', () => {
  let label: string | null = 'Bar A', changed = false;
  const hoverAt = vi.fn(() => ({ text: label, ofFrame: (label !== null ? 'recheck' : false) as boolean | 'recheck' }));
  const onHover = vi.fn();
  const { host, point } = timeline(null, { drawRows: () => changed, hoverAt, onHover });
  flush();

  // Pointer rests in the plot over Bar A.
  point('pointermove', 200);
  expect(hoverAt).toHaveBeenCalledTimes(1);
  expect(onHover).toHaveBeenCalledTimes(1);
  expect(onHover).toHaveBeenLastCalledWith('Bar A');

  // Redraw with changed=true and same label: hoverAt re-judges, onHover is NOT called again (no flicker).
  changed = true; host.schedule(); flush();
  expect(hoverAt).toHaveBeenCalledTimes(2);
  expect(onHover).toHaveBeenCalledTimes(1);

  // Redraw with changed=true and renewed label: onHover gets the renewed text directly (no null in between).
  label = 'Bar A (updated)'; host.schedule(); flush();
  expect(hoverAt).toHaveBeenCalledTimes(3);
  expect(onHover).toHaveBeenCalledTimes(2);
  expect(onHover).toHaveBeenLastCalledWith('Bar A (updated)');

  // Zoom frames do not re-judge hoverAt.
  changed = false;
  host.zoom(0.5); flush();
  host.zoom(0.5); flush();
  expect(hoverAt).toHaveBeenCalledTimes(3);
  expect(onHover).toHaveBeenLastCalledWith(null);

  // Drag frames do not re-judge hoverAt.
  point('pointermove', 200);
  expect(hoverAt).toHaveBeenCalledTimes(4);
  point('pointerdown', 200);
  changed = true;
  point('pointermove', 240); flush();
  point('pointermove', 280); flush();
  point('pointerup', 280);
  expect(hoverAt).toHaveBeenCalledTimes(4);

  // When the bar disappears under the resting pointer, tooltip closes.
  point('pointermove', 200);
  expect(hoverAt).toHaveBeenCalledTimes(5);
  label = null; changed = true; host.schedule(); flush();
  expect(hoverAt).toHaveBeenCalledTimes(6);
  expect(onHover).toHaveBeenLastCalledWith(null);
});

it('re-judges with the current canvas rect on resize, closes when outside the plot, and skips rect reads without a remembered pointer', () => {
  let boxHeight = 200, top = 100, changed = false;
  const hoverAt = vi.fn((x: number, y: number) => ({
    text: x >= 112 && y >= 0 && y < 24 ? 'Top bar' : null,
    ofFrame: (x >= 112 && y >= 0 && y < 24 ? 'recheck' : false) as boolean | 'recheck',
  }));
  const onHover = vi.fn();
  const canvas = document.createElement('canvas'), tooltip = document.createElement('div');
  const getRect = vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => ({
    left: 0, top, right: 600, bottom: top + (boxHeight - 28), width: 600, height: boxHeight - 28, x: 0, y: top, toJSON: () => ({}),
  }));
  const host = createTimelineHost(
    { root: document.createElement('section'), scroll: document.createElement('div'), canvas, overlay: document.createElement('canvas'), axis: document.createElement('canvas'), spacer: document.createElement('div'), tooltip },
    {
      gutter: 112, domain: () => [0, 1000], contentHeight: () => 240, boxHeight: () => boxHeight, ticks: () => [{ time: 0, text: '0' }], restyle: () => {},
      drawHeader: () => {}, drawRows: () => changed, drawnNothing: () => {}, drawMarks: () => {}, drawSelection: () => {}, hoverAt, press: () => {}, onHover,
    },
    null,
  );
  flush();

  // No remembered pointer: redraws and resizes do not read the canvas rect.
  getRect.mockClear();
  changed = true; host.schedule(); flush();
  boxHeight = 240; host.resize(); flush();
  expect(getRect).not.toHaveBeenCalled();

  // Hover over top bar at (200, 112) -> canvas (200, 12).
  canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 112, pointerId: 1, button: 0 }));
  expect(onHover).toHaveBeenLastCalledWith('Top bar');
  expect(hoverAt).toHaveBeenLastCalledWith(200, 12);

  // Canvas moves up to top = 120 on resize so clientY 112 is now y = -8 (outside the plot).
  top = 120; boxHeight = 200; changed = false;
  getRect.mockClear();
  hoverAt.mockClear();
  host.resize(); flush();
  expect(getRect).toHaveBeenCalledTimes(1);
  expect(hoverAt).not.toHaveBeenCalled();
  expect(onHover).toHaveBeenLastCalledWith(null);
  expect(tooltip.hidden).toBe(true);

  // Remembered pointer was cleared: further redraws do not read the rect.
  getRect.mockClear();
  changed = true; host.schedule(); flush();
  expect(getRect).not.toHaveBeenCalled();
});

it('suspends preparation while hidden and cancels it on destroy', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let hidden = false;
    const warm = vi.fn(() => true), sharpen = vi.fn(() => 'draw' as const);
    const { host } = timeline(null, { look: () => hidden ? null : 0, warm, sharpen });
    flush();
    host.prepare(true);
    vi.advanceTimersByTime(2);
    expect(warm).toHaveBeenCalled();
    warm.mockClear();
    host.zoom(0.5); flush(); host.prepare(true);
    hidden = true;
    vi.advanceTimersByTime(120);
    expect(sharpen).not.toHaveBeenCalled();
    expect(warm).not.toHaveBeenCalled();
    hidden = false;
    host.schedule(); flush();
    host.prepare(true);
    host.destroy();
    vi.advanceTimersByTime(120);
    expect(warm).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('settles after a held time drag stops changing the view', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const sharpen = vi.fn(() => 'draw' as const);
    const { host, point, held, frames } = timeline(null, { sharpen, gestureOf: () => 'time.zoom' });
    flush();
    point('pointerdown', 250);
    point('pointermove', 350);
    flush(); host.prepare(true);
    expect(held.has(1)).toBe(true);
    expect(host.view()).not.toEqual([0, 1000]);
    const before = frames.length;
    vi.advanceTimersByTime(120); flush();
    expect(held.has(1)).toBe(true);
    expect(sharpen).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(before + 1);
    host.destroy();
  } finally { vi.useRealTimers(); }
});

it.each(['width', 'height', 'both', 'height with fitted rows'])('moves on a visible %s resize and sharpens after the last resize', dimension => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    let boxHeight = 200, contentHeight = 300, width = 600;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const resize = () => {
      if (dimension !== 'width') boxHeight += 10;
      if (dimension === 'width' || dimension === 'both') width += 20;
      if (dimension === 'height with fitted rows') contentHeight += 10;
      host.resize();
      flush();
    };
    const sharpen = vi.fn(() => 'draw' as const);
    const moved = vi.fn();
    const look = () => host.openBox(true) ?? 0;
    let host: ReturnType<typeof createTimelineHost>;
    ({ host } = timeline(null, {
      boxHeight: () => boxHeight, contentHeight: () => contentHeight,
      box: { visible: () => true, restore: () => 0 }, look, moved, sharpen,
    }));
    flush();
    expect(host.moving()).toBe(false);
    resize();
    expect(host.moving()).toBe(true);
    host.prepare(true);
    vi.advanceTimersByTime(100);
    resize();
    host.prepare(true);
    vi.advanceTimersByTime(119);
    expect(sharpen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sharpen).toHaveBeenCalledTimes(1);
    expect(host.moving()).toBe(false);
    contentHeight += 10;
    host.resize();
    expect(moved).toHaveBeenCalledTimes(2);
    expect(host.moving()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['pointer move', 'leave', 'press', 'drag', 'zoom', 'pan', 'scroll'])('ends a deferred hover on %s', action => {
  let exact = true, changed = false, scroll = 0;
  const onHover = vi.fn();
  const hoverAt = vi.fn((x: number) => ({ text: x === 300 ? 'Bar' : null, ofFrame: 'recheck' as const }));
  const { host, point } = timeline(null, {
    onHover, hoverAt, exactHits: () => exact, drawRows: () => changed, look: () => scroll,
  });
  mountedHosts.push(host.destroy);
  host.setView([100, 900]); flush();
  point('pointermove', 300);
  expect(onHover).toHaveBeenLastCalledWith('Bar');
  exact = false; changed = true;
  host.schedule(); flush();
  expect(onHover).toHaveBeenLastCalledWith(null);
  expect(hoverAt).toHaveBeenCalledTimes(1);
  if (action === 'pointer move') point('pointermove', 350);
  if (action === 'leave') point('pointerleave', 300);
  if (action === 'press' || action === 'drag') point('pointerdown', 300);
  if (action === 'drag') point('pointermove', 350);
  if (action === 'zoom') host.zoom(0.8);
  if (action === 'pan') host.setView([150, 950]);
  if (action === 'scroll') scroll = 10;
  hoverAt.mockClear();
  exact = true;
  host.schedule(); flush();
  expect(hoverAt).not.toHaveBeenCalled();
  expect(onHover).toHaveBeenLastCalledWith(null);
});

it.each([false, true])('C6: ends hover once when the plot resizes during a held press (moved: %s)', moved => {
  let exact = true, height = 200;
  const onHover = vi.fn();
  const hoverAt = vi.fn(() => ({ text: 'Bar', ofFrame: 'recheck' as const }));
  const { host, point } = timeline(null, {
    pixelPlot: true, gestureOf: () => 'press', onHover, hoverAt, exactHits: () => exact, boxHeight: () => height,
  });
  mountedHosts.push(host.destroy);
  flush();
  point('pointermove', 300);
  point('pointerdown', 300);
  if (moved) point('pointermove', 350);
  exact = false; height++;
  host.resize(); flush();
  expect(onHover.mock.calls).toEqual([['Bar'], [null]]);
  point('pointerup', 300);
  exact = true;
  host.schedule(); flush();
  expect(hoverAt).toHaveBeenCalledTimes(1);
  expect(onHover.mock.calls).toEqual([['Bar'], [null]]);
});

it('C2: snap session keeps last valid draft when returning to press point, and returns null when released with no valid draft', () => {
  const shown: Array<[string | null, string | null]> = [];
  const points = new Map<number, SnapPoint<string>>([
    [150, { rawTime: 150_000, hit: { time: 150_000, mark: 'b-start' } }],
    [174, { rawTime: 174_000, hit: null }],
  ]);
  const snap = {
    enabled: () => true,
    altFrees: () => true,
    point: (x: number) => points.get(x) ?? null,
    show: (a: string | null, m: string | null) => { shown.push([a, m]); },
  };
  const session = createSnapSession(snap, { clientX: 150, clientY: 10, altHeld: false }, vi.fn(), fn => fn())!;
  expect(session.move(174, 10, false)).toEqual([150_000, 174_000]);
  expect(shown.at(-1)).toEqual(['b-start', null]);
  expect(session.move(150, 10, false)).toBeNull();
  expect(shown.at(-1)).toEqual(['b-start', null]);
  expect(session.release(150, 10, false)).toEqual([150_000, 174_000]);
  session.end();

  const emptySession = createSnapSession(snap, { clientX: 150, clientY: 10, altHeld: false }, vi.fn(), fn => fn())!;
  expect(emptySession.move(150, 10, false)).toBeNull();
  expect(emptySession.release(150, 10, false)).toBeNull();
  emptySession.end();
});

it('C4: destroying a host during a snap drag clears the overlay immediately and requests no frame', () => {
  const shown: Array<[unknown, unknown]> = [];
  const view = new TimelineViewStore();
  const owner = view.attach({
    apply: () => {}, read: () => view.get(), effective: s => s ?? view.get(),
    revealBar: () => false, limits: () => ({ domain: [0, 1000] }),
  });
  const { host, point, overlay } = timeline(null, {
    gestureOf: () => 'range.pick',
    analysis: {
      during: run => view.during(run), onRange: () => {}, rowHeight: () => 24,
      resizeRows: () => {}, holdRows: () => () => {},
      take: (restore, release) => owner.take('drag', restore, release),
      beginWheel: () => owner.begin('wheel') ?? false, endWheel: () => owner.end('wheel'), endKey: owner.endKey,
      snap: {
        enabled: () => true,
        altFrees: () => true,
        point: x => ({ rawTime: x * 10, hit: { time: x * 10, mark: `m-${x}` } }),
        show: (a, m) => { shown.push([a, m]); },
      },
    },
  });
  mountedHosts.push(host.destroy);
  flush();
  point('pointerdown', 220);
  point('pointermove', 260);
  flush();
  expect(overlay.hidden).toBe(false);

  queue.clear();
  host.destroy();
  expect(overlay.hidden).toBe(true);
  expect(queue.size).toBe(0);
  expect(shown.at(-1)).toEqual([null, null]);
});
