import { I18nProvider } from '@ap/kernel';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LaneTimeline } from '../LaneTimeline';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

// Two canvases, two logs: the data canvas (role=img) and the overlay canvas (aria-hidden, no role).
const logs = new Map<HTMLCanvasElement, Op[]>();
let queue: Map<number, FrameRequestCallback>; let counter: number; let rounded: boolean;
const lane = { id: 'a', label: 'A', segments: [{ id: 'x', start: 0, end: 40 }, { id: 'y', start: 50, end: 90, depth: 1 }] };
function flush() { act(() => { const tasks = [...queue.values()]; queue.clear(); tasks.forEach(cb => cb(0)); }); }
beforeEach(() => {
  logs.clear(); counter = 0; rounded = false; queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.set(++counter, cb); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    return Object.assign(recordingContext(logs.get(this)!, { rounded }), {}) as never;
  } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const mount = (selectedId: string | null) => render(<I18nProvider><LaneTimeline lanes={[lane]} ariaLabel="Timeline" selectedId={selectedId} /></I18nProvider>);
const dataCanvas = () => screen.getByRole('img') as HTMLCanvasElement;
const overlayCanvas = () => dataCanvas().parentElement!.querySelector<HTMLCanvasElement>('canvas:not([role])')!;

it('adds an aria-hidden, pointer-events-none overlay canvas in the same sticky wrapper; only the data canvas has the img role', () => {
  mount(null);
  const data = dataCanvas(); const overlay = overlayCanvas();
  expect(screen.getAllByRole('img')).toHaveLength(1);
  expect(overlay).not.toBe(data);
  expect(overlay.getAttribute('aria-hidden')).toBe('true');
  expect(overlay.className).toContain('pointer-events-none');
  expect(overlay.parentElement).toBe(data.parentElement);
  expect(data.parentElement!.className).toContain('sticky');
});
it('keeps pointer targets on the data canvas: only the data canvas takes pointer events', () => {
  mount(null);
  expect(overlayCanvas().className).toContain('pointer-events-none');
  expect(dataCanvas().className).not.toContain('pointer-events-none');
});
it('draws the selection outline on the overlay canvas only, and a selection change leaves the data canvas op sequence unchanged', () => {
  const run = (id: string | null) => {
    cleanup(); logs.clear(); mount(id); flush();
    return { data: logs.get(dataCanvas())!.map(op => op.join('|')), overlay: logs.get(overlayCanvas())!.map(op => op.join('|')) };
  };
  const none = run(null); const x = run('x'); const y = run('y');
  expect(x.data).toEqual(none.data); expect(y.data).toEqual(none.data);
  expect(none.overlay.filter(op => op.startsWith('strokeRect'))).toHaveLength(0);
  const outline = (ops: string[]) => ops.filter(op => op.startsWith('strokeRect'));
  expect(outline(x.overlay)).toHaveLength(1); expect(outline(y.overlay)).toHaveLength(1);
  expect(outline(x.overlay)).not.toEqual(outline(y.overlay));
  expect(x.overlay.findIndex(op => op.startsWith('=lineWidth|2'))).toBeGreaterThan(-1);
});

it('opens a token-sized gap between painted rows while retaining the label pitch', () => {
  const lanes = [lane, { id: 'b', label: 'B', segments: [{ id: 'z', start: 0, end: 90 }] }];
  render(<I18nProvider>
    <LaneTimeline lanes={lanes} ariaLabel="Timeline" separateRows selectedId="z" />
  </I18nProvider>);
  screen.getByRole('region', { name: 'Timeline' }).style.setProperty('--spacing-4', '4px');
  flush();
  const bands = logs.get(dataCanvas())!.filter(op => op[0] === 'fillRect');
  expect(bands).toContainEqual(['fillRect', 112, 2, expect.any(Number), 20]);
  expect(bands).toContainEqual(['fillRect', 112, 26, expect.any(Number), 20]);
  expect(logs.get(overlayCanvas())).toContainEqual(['strokeRect', 113, 27, expect.any(Number), 18]);
  expect(screen.getByText('A').closest('.w-28')).toHaveClass('h-6');
  expect(screen.getByText('B').closest('.w-28')).toHaveClass('h-6');
});

it('spaces rows without opening a seam between touching intervals', () => {
  rounded = true;
  render(<I18nProvider><LaneTimeline ariaLabel="Timeline" selectedId="x" lanes={[
    { id: 'a', label: 'A', segments: [{ id: 'x', start: 0, end: 50 }, { id: 'y', start: 50, end: 100 }] },
    { id: 'b', label: 'B', segments: [{ id: 'z', start: 0, end: 100 }] },
  ]} /></I18nProvider>);
  flush();
  const marks = logs.get(dataCanvas())!.filter(op => op[0] === 'fillRect' || op[0] === 'roundRect');
  expect(marks[0]).toEqual(['roundRect', 112, expect.closeTo(1.2), 244, expect.closeTo(21.6), [2, 0, 0, 2]]);
  expect(marks[1]).toEqual(['roundRect', 356, expect.closeTo(1.2), 244, expect.closeTo(21.6), [0, 2, 2, 0]]);
  expect(marks[2]?.[2]).toBeCloseTo(25.2);
  expect(logs.get(overlayCanvas())).toContainEqual(['roundRect', 113, expect.closeTo(2.2), 242, expect.closeTo(19.6), [1, 0, 0, 1]]);
});

it('keeps touching, clipped, open and orphan ends square across base paint, selection and segment overlays', () => {
  rounded = true;
  const complex = {
    id: 'a',
    label: 'A',
    segments: [
      { id: 'left-touch', start: 0, end: 20 },
      { id: 'orphan-touch', start: 20, end: 40, startBoundary: 'orphan' as const },
      { id: 'open-mid', start: 45, end: 65, endBoundary: 'open' as const },
      { id: 'touch-both', start: 65, end: 90 },
      { id: 'right-touch', start: 90, end: 100 },
    ],
  };
  render(<I18nProvider>
    <LaneTimeline
      ariaLabel="Timeline"
      lanes={[complex]}
      selectedId="open-mid"
      overlays={[{ id: 'ov', kind: 'segments', segmentIds: ['orphan-touch', 'touch-both'], style: 'outline' }]}
    />
  </I18nProvider>);
  flush();
  const dataOps = logs.get(dataCanvas())!.filter(op => op[0] === 'fillRect' || op[0] === 'roundRect');
  expect(dataOps).toContainEqual(['roundRect', 112, expect.closeTo(1.2), expect.any(Number), expect.closeTo(21.6), [2, 0, 0, 2]]);
  expect(dataOps).toContainEqual(['roundRect', expect.any(Number), expect.closeTo(1.2), expect.any(Number), expect.closeTo(21.6), [0, 2, 2, 0]]);
  expect(dataOps).toContainEqual(['fillRect', expect.any(Number), expect.closeTo(1.2), expect.any(Number), expect.closeTo(21.6)]);
  const overlayOps = logs.get(overlayCanvas())!.filter(op => op[0] === 'strokeRect' || op[0] === 'roundRect');
  // Selection (`open-mid`: [1, 0, 0, 1]) + segment overlays (`orphan-touch`: [0, 1, 1, 0], `touch-both`: all square -> strokeRect).
  expect(overlayOps).toContainEqual(['roundRect', expect.any(Number), expect.closeTo(2.2), expect.any(Number), expect.closeTo(19.6), [0, 1, 1, 0]]);
  expect(overlayOps).toContainEqual(['roundRect', expect.any(Number), expect.closeTo(2.2), expect.any(Number), expect.closeTo(19.6), [1, 0, 0, 1]]);
  expect(overlayOps).toContainEqual(['strokeRect', expect.any(Number), expect.closeTo(2.2), expect.any(Number), expect.closeTo(19.6)]);
});
