import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TimelineBrush, TimelineFrame, TimelineScene } from '../timelineHost';

let color = 'rgb(1, 1, 1)';
vi.mock('@ap/ui/theme', async original => ({ ...await original<object>(), readColorToken: () => color }));
const { createTimelineHost } = await import('../timelineHost');

/** Every tick label with the colour it was written in. */
let written: string[];
/** How many range bands were drawn since the last look. */
let bands: number;
let queue: Map<number, FrameRequestCallback>; let counter: number; let themeChanged: () => void;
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
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A timeline of 0–1000 whose scene only notes what it is asked. The plot is 600 px less the names. */
function timeline(brush: TimelineBrush | null = null) {
  let domain: [number, number] = [0, 1000]; const frames: TimelineFrame[] = [], pressed = vi.fn();
  const scene: TimelineScene = {
    gutter: 112,
    domain: () => domain, contentHeight: () => 240, boxHeight: () => 200, tickSpacing: () => undefined, formatTick: time => String(time), restyle: () => {},
    drawHeader: () => {}, drawRows: (_, frame) => { frames.push(frame); return false; }, drawnNothing: () => {}, drawMarks: () => {}, drawSelection: () => {},
    hoverAt: () => ({ text: null, ofFrame: false }), press: pressed, onHover: () => {},
  };
  const canvas = document.createElement('canvas');
  const host = createTimelineHost({ root: document.createElement('section'), scroll: document.createElement('div'), canvas, overlay: document.createElement('canvas'), axis: document.createElement('canvas'), spacer: document.createElement('div'), tooltip: document.createElement('div') }, scene, brush);
  const held = new Set<number>();
  Object.assign(canvas, { setPointerCapture: (id: number) => held.add(id), hasPointerCapture: (id: number) => held.has(id), releasePointerCapture: (id: number) => held.delete(id) });
  const point = (type: string, clientX: number, pointerId = 1) => canvas.dispatchEvent(new PointerEvent(type, { clientX, clientY: 10, pointerId, button: 0 }));
  const wheel = (init: WheelEventInit) => { const event = new WheelEvent('wheel', { cancelable: true, clientX: 300, ...init }); canvas.dispatchEvent(event); return event; };
  return { host, frames, held, pressed, point, wheel, setDomain: (next: [number, number]) => { domain = next; } };
}

it('leaves a plain wheel to the page and zooms with Ctrl', () => {
  const { host, wheel } = timeline(); flush();
  expect(wheel({ deltaY: -400 }).defaultPrevented).toBe(false); expect(host.view()).toEqual([0, 1000]);
  expect(wheel({ deltaY: -400, ctrlKey: true }).defaultPrevented).toBe(true); expect(host.view()[1] - host.view()[0]).toBeLessThan(1000);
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
