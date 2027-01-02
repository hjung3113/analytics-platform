import { createHash } from 'node:crypto';
import { Profiler, StrictMode, Suspense, use, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { Gauge } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePreferenceController } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readColorToken } from '@ap/ui/theme';
import { itemAt } from '../../itemAt';
import * as detachFocus from '../../state/useDetachFocusFallback';
import { DockChartHeadProvider, DockChartPaneId, useDockChartSlot } from '../../dock/DockChartHead';
import { Timeline, type TimelineProps } from '../Timeline';
import { chartColorContrast } from '../chartColorContrast';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { HEADER_HEIGHT } from '../laneTimelineGeometry';
import { TimelineOverview } from '../timeline/TimelineOverview';
import { TimelineOverviewPicture } from '../timeline/TimelineOverviewPicture';
import { WHEEL_REST_MS } from '../timeline/timelineGestures';
import { TimelineViewStore, useTimelineView } from '../timeline/timelineView';
import { countOverview, OverviewCells } from '../timeline/timelineOverviewPixels';
import { TIMELINE_NO_ROW, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineRows } from '../timelineTypes';
import { recordingContext, type Op } from './laneTimelineLod.helpers';
import { installTimelineScrollBox } from './timelineScrollBox.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
const pictures = new Map<HTMLCanvasElement, ImageData>();
const pictureBuffers = new WeakMap<HTMLCanvasElement, ArrayBufferLike>();
let plotUpload: ((image: ImageData, rect: number[]) => void) | undefined;
let plotDraw: ((target: HTMLCanvasElement, rect: number[]) => void) | undefined;
let barText: { widths: ReadonlyMap<string, number>; drawn: Map<string, unknown> } | undefined;
function picturePixels(canvas: HTMLCanvasElement) {
  const image = pictures.get(canvas);
  const data = image?.width === canvas.width && image.height === canvas.height ? image.data : new Uint8ClampedArray();
  return {
    at(x: number, y: number) {
      const start = (y * canvas.width + x) * 4;
      return data.length ? Array.from(data.subarray(start, start + 4)) : [0, 0, 0, 0];
    },
    painted(y?: number) {
      const start = y === undefined ? 0 : y * canvas.width;
      const end = y === undefined ? data.length / 4 : start + canvas.width;
      const found: number[] = [];
      for (let i = start; i < end; i++) if (data[i * 4 + 3]) found.push(i - start);
      return found;
    },
    writes: logs.get(canvas)?.filter(([op]) => op === 'putImageData').length ?? 0,
  };
}
let queue: Map<number, FrameRequestCallback>; let counter: number;
function flush() { act(() => { for (let turn = 0; queue.size && turn < 5; turn++) { const tasks = [...queue.values()]; queue.clear(); tasks.forEach(run => { run(0); }); } }); }
beforeEach(() => {
  logs.clear(); pictures.clear(); plotUpload = undefined; plotDraw = undefined; barText = undefined; counter = 0; queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
      this.width = typeof data === 'number' ? data : width;
      this.height = typeof data === 'number' ? width : height!;
      this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    const log = logs.get(this)!;
    let fill: unknown;
    return new Proxy(recordingContext(log) as object, {
      set: (target, key, value) => {
        if (key === 'fillStyle') fill = value;
        return Reflect.set(target, key, value);
      },
      get: (target, key) => {
        if (barText && key === 'measureText') return (value: string) => {
          log.push(['measureText', value]);
          return { width: barText?.widths.get(value) ?? 100 };
        };
        if (barText && key === 'fillText') return (value: string, ...args: number[]) => {
          barText?.drawn.set(value, fill);
          log.push(['fillText', value, ...args]);
        };
        if (key === 'drawImage') return (image: HTMLCanvasElement, ...rect: number[]) => {
          plotDraw?.(this, rect);
          if (logs.get(image)?.some(([op, , , width, height]) => op === 'rect' && width === 2 && height === 2)) log.push(['drawDots']);
        };
        if (key === 'putImageData') return (image: ImageData, ...args: number[]) => {
          if (args.length !== 2) { plotUpload?.(image, args); return; }
          log.push(['putImageData', ...args]);
          pictureBuffers.set(this, image.data.buffer);
          pictures.set(this, { width: image.width, height: image.height, data: image.data.slice() } as ImageData);
        };
        return Reflect.get(target, key) as unknown;
      },
    }) as never;
  } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The plot is 424 px wide (600 less the names) and the whole of it is 424 seconds, so a second is a pixel.
const S = 1000, GUTTER = 176, chunk: TimelineChunk = {
  key: 'k', from: 0, to: 424 * S, carried: 0, start: Float64Array.of(10 * S, 50 * S, 200 * S), end: Float64Array.of(40 * S, 90 * S, 300 * S), barId: i => itemAt(['a', 'b', 'c'], i),
};
const data: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [chunk] };
const rows: TimelineRows = { rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }, { id: 'r2', label: 'Row 2' }], placements: new Map([['k', { bar: Uint32Array.of(0, 1, 1, 2), row: Uint32Array.of(0, 0, 2, 1) }]]) };
const paint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }, { colorToken: 'chart-series-1', label: 'Late', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 1, 0)]]) };
const tree = (extra: Partial<TimelineProps> = {}) => <I18nProvider><Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} {...extra} /></I18nProvider>;
const shown = (extra?: Partial<TimelineProps>) => { const result = render(tree(extra)); flush(); return result; };
const canvas = () => screen.getByRole('img'), region = () => screen.getByRole('region', { name: 'Bars' });
const summary = () => screen.getByRole('region', { name: '선택 요약' }).textContent;
const point = (second: number, row = 0) => ({ clientX: GUTTER + second, clientY: row * 24 + 12, pointerId: 1, button: 0 });
const click = (second: number, row = 0) => { fireEvent.pointerDown(canvas(), point(second, row)); fireEvent.pointerUp(canvas(), point(second, row)); };
const drag = (from: number, to: number) => { fireEvent.pointerDown(canvas(), point(from)); fireEvent.pointerMove(canvas(), point(to)); fireEvent.pointerUp(canvas(), point(to)); };

describe('compared rows', () => {
  const axisLabels = () => [...logs.values()].flatMap(ops => ops.filter(([op, , , y]) => op === 'fillText' && y === 14));
  const plot = () => canvas() as HTMLCanvasElement;
  const read = () => screen.getByRole('status').textContent;
  const arrow = (key: string) => { fireEvent.keyDown(region(), { key }); flush(); };
  const values: NonNullable<TimelineProps['rowValues']> = {
    name: 'Score', of: new Map([
      ['r0', { text: 'Half', share: 0.5 }], ['r1', { text: 'Absent', mark: 'none' as const }],
      ['r2', { text: 'Unknown', mark: 'unknown' as const }],
    ]),
  };

  it('keeps default canvas calls on mount and on time movement', () => {
    const view = new TimelineViewStore();
    // Freeze the font input to the original draw-call baseline.
    render(<>
      <style>{`[aria-label="Bars"] { font: 12px sans-serif; }`}</style>
      {tree({ view })}
    </>);
    flush();
    const record = () => [...logs.values()].map(ops => ops.slice());
    const first = record();
    logs.forEach(ops => { ops.length = 0; });
    act(() => { view.set({ time: [10 * S, 410 * S] }); }); flush();
    // The full recorded draw calls, captured before the options were added.
    const digest = (ops: Op[][]) => createHash('sha256').update(JSON.stringify(ops)).digest('hex');
    expect([digest(first), digest(record())]).toEqual([
      '9a7bf83dfc8ddfe851b21916a1b5f5868d62cd98156b0b296fe500cf482dd05e',
      '976a2bcc3f9bb2a696a224ce873f1000c6285472faab6eab22c31b1a146a6d63',
    ]);
  });

  it('draws the time axis with the default canvas font when computed font values are missing', () => {
    const compute = globalThis.getComputedStyle;
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = compute(element, pseudo);
      if (element.getAttribute('aria-label') === 'Bars') {
        Object.defineProperties(style, { fontSize: { value: '' }, fontFamily: { value: '' } });
      }
      return style;
    });

    shown();

    const fonts = [...logs.values()].flatMap(ops => ops.filter(([op]) => op === '=font'));
    expect(fonts).toContainEqual(['=font', '12px sans-serif']);
  });

  it('keeps same-color neighbors separate when their bars are too short for a whole label', () => {
    barText = { widths: new Map([['Motion', 5]]), drawn: new Map() };
    const bars = { ...chunk, start: Float64Array.of(10 * S, 15 * S), end: Float64Array.of(15 * S, 20 * S) };
    shown({ data: { ...data, chunks: [bars] },
      rows: { rows: rows.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      view: new TimelineViewStore({ rowHeight: 40 }), paint: { ...paint, colorOf: new Map() }, barLabels: ['Motion'] });
    expect(barText.drawn.has('Motion')).toBe(false);
  });

  it('places overlapping bar labels in their separate painted lines', () => {
    barText = { widths: new Map([['First', 24], ['Second', 30]]), drawn: new Map() };
    const overlapping = { ...chunk, start: Float64Array.of(10 * S, 40 * S), end: Float64Array.of(80 * S, 100 * S) };
    shown({ data: { ...data, chunks: [overlapping] },
      rows: { rows: rows.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      view: new TimelineViewStore({ rowHeight: 40 }), barLabels: ['First', 'Second'] });
    expect(logs.get(plot())?.filter(([op, text]) => op === 'fillText' && (text === 'First' || text === 'Second')))
      .toEqual([['fillText', 'First', 220.5, 10.5], ['fillText', 'Second', 245.5, 29]]);
  });

  it('draws 50 bar labels with one text measurement and reuses it on a warm frame', () => {
    barText = { widths: new Map([['Motion', 20]]), drawn: new Map() };
    const size = 50;
    const bars = { ...chunk, start: new Float64Array(size).fill(10 * S), end: new Float64Array(size).fill(80 * S), barId: (i: number) => String(i) };
    const many = {
      rows: Array.from({ length: size }, (_, i) => ({ id: String(i), label: `Row ${i}` })),
      placements: new Map([['k', { row: Uint32Array.from({ length: size }, (_, i) => i) }]]),
    };
    const view = new TimelineViewStore({ rowHeight: 40 });
    const props = { data: { ...data, chunks: [bars] }, rows: many, view, height: 2040, paint: { ...paint, colorOf: new Map() } };
    const { rerender } = shown(props);
    const count = () => ['fillText', 'measureText'].map(method =>
      logs.get(plot())?.filter(([op, text]) => op === method && text === 'Motion').length);
    const calls = () => logs.get(plot())?.length ?? 0;
    const clear = () => logs.forEach(ops => { ops.length = 0; });
    clear();
    act(() => { view.set({ time: [0, 300 * S] }); }); flush();
    expect(count()).toEqual([0, 0]);
    const without = calls();
    clear();
    rerender(tree({ ...props, barLabels: ['Motion'] })); flush();
    expect(count()).toEqual([50, 1]);
    clear();
    act(() => { view.set({ time: [0, 290 * S] }); }); flush();
    expect(count()).toEqual([50, 0]);
    expect(calls() - without).toBe(105);
  });

  it.each([8, 32, 40])('fits whole bar labels on the drawn strip at %s px through a moving frame', height => {
    barText = { widths: new Map([['Motion', 25], ['Too wide', 100]]), drawn: new Map() };
    const view = new TimelineViewStore({ rowHeight: height });
    const spans = new Map([['r0', [{ from: 10 * S, to: 90 * S, text: 'Module' }]]]);
    const onSelectBar = vi.fn();
    shown({ view, barLabels: ['Motion', 'Too wide'], rowStretches: spans, onSelectBar, selectedBarId: 'a',
      overlays: [{ kind: 'segments', id: 'extreme', segmentIds: ['a'], style: 'outline' }] });
    const words = (word: string) => logs.get(plot())?.filter(([op, text]) => op === 'fillText' && text === word) ?? [];
    expect(words('Motion')).toHaveLength(height === 40 ? 2 : height === 32 ? 1 : 0);
    expect(words('Too wide')).toEqual([]);
    if (height === 40) {
      const x = Number(words('Motion')[0]?.[2]), y = Number(words('Motion')[0]?.[3]);
      fireEvent.pointerDown(plot(), { ...point(20), clientX: x, clientY: y });
      fireEvent.pointerUp(plot(), { ...point(20), clientX: x, clientY: y });
      expect(onSelectBar).toHaveBeenCalledWith('a');
      expect(logs.get(plot().nextElementSibling as HTMLCanvasElement)?.some(([op]) => op === 'strokeRect')).toBe(true);
      logs.forEach(ops => { ops.length = 0; });
      act(() => { view.set({ time: [0, 250 * S] }); }); flush();
      expect(words('Motion')).toHaveLength(2);
      expect(words('Motion')[0]?.[2]).toBeGreaterThan(x);
      expect(logs.get(plot())?.filter(([op, text]) => op === 'measureText' && text === 'Motion')).toEqual([]);
      logs.forEach(ops => { ops.length = 0; });
      act(() => { view.set({ time: [38 * S, 280 * S] }); }); flush();
      expect(words('Motion')).toHaveLength(1);
    }
  });

  it.each([
    ['255 255 255', '16 19 27', '200 105 10', '48 166 149', 'rgb(222,165,108)', 'rgb(131,202,191)'],
    ['24 28 36', '232 238 246', '200 105 10', '48 166 149', 'rgb(130,74,20)', 'rgb(48,166,149)'],
  ])('paints readable Vent and Get text against the theme with card %s', (surface, foreground, orange, teal, vent, get) => {
    barText = { widths: new Map([['Vent', 20], ['Get', 16]]), drawn: new Map() };
    const colors = { 'surface-card': surface, 'text-primary': foreground, 'text-on-accent': '255 255 255',
      'chart-series-3': orange, 'chart-series-2': teal };
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
      const style = computed(element);
      const property = style.getPropertyValue.bind(style);
      style.getPropertyValue = name => {
        const token = name.slice(2) as keyof typeof colors;
        return colors[token] ?? property(name);
      };
      return style;
    });
    shown({ view: new TimelineViewStore({ rowHeight: 40 }), barLabels: ['Vent', 'Get'], paint: {
      ...paint, palette: [
        { label: 'Vent', colorToken: 'chart-series-3', emphasis: false, soft: true },
        { label: 'Get', colorToken: 'chart-series-2', emphasis: false, soft: surface.startsWith('255') },
      ],
    } });
    expect(chartColorContrast(String(barText.drawn.get('Vent')), vent)).toBeGreaterThanOrEqual(4.5);
    expect(chartColorContrast(String(barText.drawn.get('Get')), get)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the whole view through drawing, late chunks, a person zooming, and undo', () => {
    const view = new TimelineViewStore({ rowHeight: 8 });
    const ticks = vi.fn(() => []);
    const empty: TimelineData = { ...data, domain: [0, S], chunks: [] };
    const { rerender } = shown({ data: empty, view, ticks });
    expect(ticks).toHaveBeenLastCalledWith(empty.domain, 424);
    rerender(tree({ view, ticks, data })); flush();
    expect(ticks).toHaveBeenLastCalledWith(data.domain, 424);
    expect(view.get().time).toBeNull();
    act(() => view.set({ time: [10 * S, 30 * S] }, { by: 'person' })); flush();
    expect(ticks).toHaveBeenLastCalledWith([10 * S, 30 * S], 424);
    const grown: TimelineData = { ...data, domain: [0, 500 * S] };
    rerender(tree({ view, ticks, data: grown })); flush();
    expect(view.get().time).toEqual([10 * S, 30 * S]);
    fireEvent.click(screen.getByRole('button', { name: /되돌리기/u })); flush();
    expect(ticks).toHaveBeenLastCalledWith(grown.domain, 424);
    expect(view.get().time).toBeNull();
  });

  it.each([[8, 1], [16, 2]])('draws a %i px row with %i px segment outlines', (rowHeight, width) => {
    shown({ view: new TimelineViewStore({ rowHeight }),
      overlays: [{ kind: 'segments', id: 'match', segmentIds: ['a'], style: 'outline' }] });
    const marks = [...logs.values()].find(ops => ops.some(([op]) => op === 'strokeRect'));
    expect(marks?.filter(([op]) => op === '=lineWidth')).toEqual([['=lineWidth', width]]);
    if (rowHeight === 8) expect(marks?.find(([op]) => op === 'strokeRect')?.slice(1)).toEqual([186.5, 0.5, 28, 6]);
  });

  it('reserves a column with values, and includes the value in pointer and focus text', () => {
    const ticks = vi.fn(() => []);
    shown({ rowValues: values, ticks });
    expect(ticks).toHaveBeenLastCalledWith(data.domain, 280);
    expect(axisLabels().map(([, label]) => label)).toContain('Score');
    const fills = logs.get(plot())?.filter(([op, x, , w]) => op === 'fillRect' && x === 456 && Number(w) > 1);
    expect(fills).toEqual([['fillRect', 456, 0, 72, 24]]);
    fireEvent.pointerMove(canvas(), { clientX: 560, clientY: 12 });
    expect(screen.queryByRole('tooltip')?.textContent).toBe('Score · Half');
    arrow('ArrowRight');
    expect(read()).toContain('Score · Half');
  });

  it('leaves a narrow panel to the plot and retains values in focus text', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(450);
    const ticks = vi.fn(() => []);
    shown({ rowValues: values, ticks });
    expect(ticks).toHaveBeenLastCalledWith(data.domain, 274);
    expect(axisLabels()).toEqual([]);
    arrow('ArrowRight');
    expect(read()).toContain('Score · Half');
  });

  it.each([8, 16, 32])('keeps row identity and full value text at %s px', rowHeight => {
    const rowValues = { ...values, of: new Map(values.of).set('r1', {
      text: 'Entry time is unknown', shortText: 'Time unknown', mark: 'none',
    }) };
    shown({ view: new TimelineViewStore({ rowHeight }), rowValues, selectedBarId: 'a',
      rowPresentation: rowHeight < 16 ? { restingNames: new Map() } : undefined });
    const words = () => [...logs.values()].flatMap(ops => ops.filter(([op]) => op === 'fillText').map(([, text]) => text));
    expect(words()).toContain(rowHeight < 16 ? 'Row 0 · Half' : 'Half');
    expect(words().includes('Unknown')).toBe(rowHeight >= 16);
    expect(words().includes('Time unknown')).toBe(rowHeight >= 16);
    const clearInk = () => { logs.forEach(ops => { ops.length = 0; }); };
    clearInk();
    fireEvent.pointerMove(canvas(), { clientX: 465, clientY: rowHeight * 1.5 });
    flush();
    expect(screen.queryByRole('tooltip')?.textContent).toBe('Score · Entry time is unknown');
    if (rowHeight < 16) {
      expect(words()).toEqual(expect.arrayContaining(['Row 0 · Half', 'Row 1 · Time unknown']));
      expect([...logs.values()].flat()).toContainEqual(['moveTo', GUTTER, 12]);
      arrow('ArrowDown');
      clearInk();
      fireEvent.pointerMove(canvas(), { clientX: 170, clientY: rowHeight * 2.5 });
      flush();
      expect(canvas().title).toContain('Row 2');
      expect(words()).toEqual(expect.arrayContaining(['Row 0 · Half', 'Row 1 · Time unknown', 'Row 2 · Unknown']));
      fireEvent.pointerMove(canvas(), { clientX: 500, clientY: 20 });
      expect(screen.queryByRole('tooltip')?.textContent).toBe('Score · Unknown');
    } else arrow('ArrowDown');
    expect(read()).toContain('Entry time is unknown');
  });

  it('draws an 8 px bar and leaves two free pixels in a 10 px row', () => {
    shown({ view: new TimelineViewStore({ rowHeight: 10 }), rowValues: values, selectedBarId: 'a',
      rowPresentation: { tickLines: true, restingNames: new Map() } });
    expect(logs.get(plot())).toContainEqual(['fillRect', 464, 1, 64, 8]);
    const overlay = logs.get(plot().nextElementSibling as HTMLCanvasElement);
    expect(overlay).toContainEqual(['fillRect', 464, 1, 64, 8]);
    expect(logs.get(plot())?.some(([op, x, y, w, h]) =>
      op === 'fillRect' && Number(x) >= GUTTER && Number(x) < 456 && y === 0 && w === 1 && h === 320)).toBe(true);
    fireEvent.pointerMove(canvas(), { clientX: 190, clientY: 0 });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), { clientX: 190, clientY: 4 });
    expect(screen.queryByRole('tooltip')?.textContent).toContain('Row 0');
  });

  it.each([10, 32])('clips row-scoped gaps to the painted band at %s px', rowHeight => {
    shown({ view: new TimelineViewStore({ rowHeight }),
      data: { ...data, gaps: [{ from: 100 * S, to: 120 * S, rowIds: ['r0', 'r1'] }] } });
    const rects = logs.get(plot())?.filter(([op, , , , h]) => op === 'rect' && Number(h) <= rowHeight);
    const inset = rowHeight === 10 ? 1 : 2;
    expect(rects?.map(([, , y, , h]) => [y, h])).toEqual([
      [inset, rowHeight - 2 * inset], [rowHeight + inset, rowHeight - 2 * inset],
    ]);
    fireEvent.pointerMove(canvas(), { clientX: GUTTER + 110, clientY: 0 });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), { clientX: GUTTER + 110, clientY: inset });
    expect(screen.queryByRole('tooltip')?.textContent).toContain('데이터 없음');
  });

  it('leaves the full value scale available when a dense row is selected', () => {
    const rowValues = { ...values, of: new Map(values.of).set('r0', { text: 'Half', share: 1 }) };
    shown({ view: new TimelineViewStore({ rowHeight: 10 }), rowValues, selectedBarId: 'a',
      rowPresentation: { restingNames: new Map() } });
    expect(logs.get(plot())).toContainEqual(['fillRect', 464, 1, 128, 8]);
    const overlay = logs.get(plot().nextElementSibling as HTMLCanvasElement);
    expect(overlay).toContainEqual(['fillRect', 464, 1, 128, 8]);
    expect(overlay?.some(([op, label, x]) => op === 'fillText' && label === 'Row 0 · Half' && Number(x) < GUTTER)).toBe(true);
  });

  it('keeps the thin match outline around the heavier selected outline on tall rows', () => {
    shown({ view: new TimelineViewStore({ rowHeight: 32 }), selectedBarId: 'a',
      rowPresentation: { thinSegments: true },
      overlays: [{ kind: 'segments', id: 'match', segmentIds: ['a'], style: 'outline' }] });
    const strokes = logs.get(plot().nextElementSibling as HTMLCanvasElement)?.filter(([op]) => op === 'strokeRect');
    expect(strokes?.map(([, , y]) => y)).toEqual([2.5, 4]);
    expect(logs.get(plot().nextElementSibling as HTMLCanvasElement)?.filter(([op]) => op === '=lineWidth'))
      .toEqual([['=lineWidth', 1], ['=lineWidth', 2]]);
  });

  it('moves the same plot edge for the axis and whole-period strip as the column fits', () => {
    let width = 600;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const ticks = vi.fn(() => []);
    shown({ overview: true, rowValues: values, ticks });
    const track = screen.getByRole('slider').querySelector<HTMLElement>('[data-timeline-track]');
    expect(track?.parentElement?.style.getPropertyValue('--timeline-plot-width')).toBe('280px');
    width = 450;
    fireEvent.resize(window); flush();
    expect(track?.parentElement?.style.getPropertyValue('--timeline-plot-width')).toBe('274px');
    expect(ticks).toHaveBeenLastCalledWith(data.domain, 274);
    fireEvent.pointerMove(canvas(), { clientX: 449, clientY: 12 });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('follows the visible group heading through a fold and the rows through scrolling', () => {
    const basis = {
      ...rows, rows: [{ ...itemAt(rows.rows, 0), group: 'g' }, { ...itemAt(rows.rows, 1), group: 'g' }, itemAt(rows.rows, 2)],
      groups: [{ id: 'g', label: 'Group' }],
    };
    const of = new Map(values.of).set('group:g', { text: 'Group value' });
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      shown({ view, height: HEADER_HEIGHT + 48, rows: basis, rowValues: { ...values, of } });
      const hover = (clientY: number) => {
        fireEvent.pointerMove(canvas(), { clientX: 545, clientY });
        return screen.queryByRole('tooltip')?.textContent;
      };
      expect(hover(12)).toBe('Score · Group value');
      expect(hover(36)).toBe('Score · Half');
      fireEvent.click(screen.getByRole('button', { name: /Group.*접기|접기.*Group/u })); flush();
      expect(hover(12)).toBe('Score · Group value');
      expect(hover(36)).toBe('Score · Unknown');
      fireEvent.click(screen.getByRole('button', { name: /Group.*펼치기|펼치기.*Group/u })); flush();
      const scroller = canvas().closest<HTMLElement>('.overflow-y-auto')!;
      act(() => { scroller.scrollTop = 48; fireEvent.scroll(scroller); }); flush();
      expect(hover(12)).toBe('Score · Absent');
      expect(hover(36)).toBe('Score · Unknown');
    } finally { box.restore(); }
  });

  it.each([1, 2])('draws marks on every 8 px row and uses scoped tokens at DPR %s', async ratio => {
    vi.stubGlobal('devicePixelRatio', ratio);
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo), resolve = style.getPropertyValue.bind(style);
      const themed = element?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark';
      style.getPropertyValue = token => token === '--accent-primary-soft' ? themed ? '20 30 40' : '210 220 230'
        : token === '--text-secondary' ? themed ? '220 225 230' : '45 50 55' : resolve(token);
      return style;
    });
    const view = new TimelineViewStore({ rowHeight: 8 });
    const app = render(<div data-theme="light">{tree({ view, rowValues: values })}</div>); flush();
    const ops = () => logs.get(plot()) ?? [];
    expect(plot().width).toBe(600 * ratio);
    expect(ops()).toContainEqual(['=fillStyle', 'rgb(210,220,230)']);
    expect(ops()).toContainEqual(['fillText', 'Half', 480, 8, 112]);
    expect(ops().filter(([op, text]) => op === 'fillText' && (text === 'Absent' || text === 'Unknown'))).toEqual([]);
    expect(ops()).toContainEqual(['fillRect', 464, 12, 8, 1 / ratio]);
    const markCenter = ratio === 1 ? 19.5 : 20;
    expect(ops()).toContainEqual(['moveTo', 464, markCenter + 2]);
    expect(ops()).toContainEqual(['lineTo', 466, markCenter - 2]);
    await act(async () => { app.container.firstElementChild!.setAttribute('data-theme', 'dark'); }); flush();
    expect(ops()).toContainEqual(['=fillStyle', 'rgb(20,30,40)']);
    expect(ops()).toContainEqual(['=strokeStyle', 'rgb(220,225,230)']);
    act(() => { view.set({ rowHeight: 24 }); }); flush();
    expect(ops()).toContainEqual(['fillText', 'Absent', 480, 36, 112]);
  });

  it.each([false, true])('pans 50 rows in one canvas pass with no React commits (column=%s)', column => {
    const view = new TimelineViewStore({ rowHeight: 8, time: [0, 300 * S] });
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `row-${i}`, label: `Row ${i}` }));
    const basis = { ...rows, rows: many }, commits = vi.fn();
    const rowValues = column ? { name: 'Score', of: new Map(many.map(({ id }) => [id, { text: id, share: 0.5 }])) } : undefined;
    render(<Profiler id="timeline" onRender={commits}>{tree({ height: HEADER_HEIGHT + 400, view, rows: basis, rowValues })}</Profiler>); flush();
    commits.mockClear();
    const paintOps = logs.get(plot())!;
    for (const offset of [5 * S, 10 * S, 15 * S]) {
      paintOps.length = 0;
      act(() => { view.set({ time: [offset, offset + 300 * S] }); }); flush();
      expect(paintOps.filter(([op, x, y, w, h]) => op === 'fillRect' && x === 0 && y === 0 && w === 600 && h === 400)).toHaveLength(1);
      expect(paintOps.filter(([op, , x]) => op === 'fillText' && x === 480)).toHaveLength(column ? 25 : 0);
    }
    expect(commits).not.toHaveBeenCalled();
  });

  it('fits named ticks in the plot, including a place that starts to its left', () => {
    shown({ ticks: () => [
      { time: -10, text: 'Earlier place' }, { time: 5 * S, text: 'No room' },
      { time: 250 * S, text: 'Another place' }, { time: -20, text: 'Older place' },
      { time: 500 * S, text: 'After the view' },
    ] });
    expect(axisLabels()).toEqual([
      ['fillText', 'Earlier place', 176, 14, 424], ['fillText', 'Another place', 376, 14, 424],
    ]);
  });

  it('drops a named tick wider than the plot', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(250);
    shown({ ticks: () => [{ time: 0, text: 'Too wide' }] });
    expect(axisLabels()).toEqual([]);
  });

  it.each(['', 'Between A and B'])('uses formatted range text (%j) in all readings', formatted => {
    const formatTimes = vi.fn(() => formatted);
    shown({ selectedBarId: 'a', formatTimes, range: [90 * S, 96 * S] });
    expect(formatTimes).toHaveBeenCalledWith(10 * S, 40 * S);
    expect(formatTimes).toHaveBeenCalledWith(90 * S, 96 * S);
    expect(summary()).not.toMatch(/1970|30초|6초/);
    if (formatted) expect(summary()).toContain(formatted);
    fireEvent.pointerMove(canvas(), point(20));
    expect(screen.queryByRole('tooltip')?.textContent).toBe(['Row 0', formatted, 'Rest'].filter(Boolean).join(' · '));
    arrow('Home');
    expect(read()).toBe(['Row 0', formatted, 'Rest'].filter(Boolean).join(' · '));
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    expect(table.textContent).not.toMatch(/1970|30초/);
    if (formatted) expect(within(table).getAllByText(formatted).length).toBe(3);
  });

  it.each(['Named range', ''])('uses the same named axis, gap name and custom range text in the overview (%j)', word => {
    shown({
      overview: true, rowValues: values, ticks: () => [{ time: 0, text: 'First' }, { time: 260 * S, text: 'Middle' }],
      formatTimes: () => word, gapName: 'Unobserved', data: { ...data, gaps: [{ from: 100 * S, to: 120 * S }] },
    });
    const slider = screen.getByRole('slider', { name: word ? `전체 기간 띠 · ${word}` : '전체 기간 띠' });
    expect(slider.getAttribute('aria-valuetext')).toBe(word || '보이는 구간');
    expect(slider.textContent).not.toMatch(/1970|화면 /);
    expect(within(slider).getByText('Middle')).toBeVisible();
    expect(within(slider).getByText('Unobserved')).toBeInTheDocument();
  });

  it.each([undefined, 'Unobserved'])('names a gap in the legend, hover and table (%j)', gapName => {
    const name = gapName ?? '데이터 없음';
    shown({ gapName, data: { ...data, gaps: [{ from: 100 * S, to: 150 * S }] } });
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    fireEvent.pointerMove(canvas(), point(120));
    expect(screen.queryByRole('tooltip')?.textContent).toContain(name);
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(within(screen.getByRole('table')).getByText(name)).toBeVisible();
  });

  it('refreshes a resting gap tooltip when its text changes', () => {
    const pictured = { ...data, gaps: [{ from: 100 * S, to: 150 * S }] };
    const { rerender } = shown({ data: pictured });
    fireEvent.pointerMove(canvas(), point(120));
    expect(screen.queryByRole('tooltip')?.textContent).toContain('데이터 없음');
    rerender(tree({ data: pictured, gapName: 'Unobserved', formatTimes: () => '' })); flush();
    expect(screen.queryByRole('tooltip')?.textContent).toBe('Unobserved');
  });

  it.each([[undefined], [true], [[7, 2]]] as const)('draws the requested segment outline dash (%j)', input => {
    const dash = typeof input === 'object' ? [...input] : input;
    shown({ overlays: [{ kind: 'segments', id: 'mark', segmentIds: ['a'], style: 'outline', dash }] });
    const dashes = [...logs.values()].flatMap(ops => ops.filter(([op]) => op === 'setLineDash'));
    expect(dashes).toEqual(dash === undefined ? [] : [['setLineDash', dash === true ? [4, 3] : dash]]);
  });

  it.each([false, true])('keeps a selected bar outline beside a segment outline (dash=%s)', dash => {
    shown({ selectedBarId: 'a', view: new TimelineViewStore({ rowHeight: 8 }),
      overlays: [{ kind: 'segments', id: 'extreme', segmentIds: ['a'], style: 'outline', dash }] });
    const strokes = [...logs.values()].flatMap(ops => ops.filter(([op]) => op === 'strokeRect'));
    expect(strokes).toHaveLength(2);
    expect(Number(strokes[1]?.[2])).toBeLessThan(Number(strokes[0]?.[2]));
    expect(Number(strokes[1]?.[4])).toBeGreaterThan(Number(strokes[0]?.[4]));
  });

  it.each([8, 16, 32, 48])('reserves a named stretch above both the painted and selectable bar at %s px', height => {
    const onSelectBar = vi.fn();
    const onBarMenu = vi.fn();
    const labels = new Map([['r0', [{ from: 10 * S, to: 140 * S, text: 'PM1' }]]]);
    const options = { view: new TimelineViewStore({ rowHeight: height }), onSelectBar, onBarMenu, rowStretches: labels };
    const draws: { target: HTMLCanvasElement; rect: number[] }[] = [];
    plotDraw = (target, rect) => draws.push({ target, rect });
    shown(options);
    const band = logs.get(plot())?.find(([op, text]) => op === 'fillText' && text === 'PM1');
    expect(!!band).toBe(height >= 32);
    expect(draws.some(({ target, rect: [, , , , , top, , size] }) =>
      target === plot() && (top ?? Infinity) <= 6 && 6 < (top ?? 0) + (size ?? 0))).toBe(height < 32);
    const press = (y: number) => {
      const at = { ...point(20), clientY: y };
      fireEvent.pointerDown(plot(), at); fireEvent.pointerUp(plot(), at);
    };
    press(6);
    expect(onSelectBar.mock.calls.some(([id]) => id === 'a')).toBe(height < 32);
    onSelectBar.mockClear();
    press(Math.floor(height * .75));
    expect(onSelectBar).toHaveBeenLastCalledWith('a');
    arrow('Home');
    expect(read()).toContain('Row 0');
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', expect.objectContaining({ y: expect.any(Number) }));
    const [, at] = onBarMenu.mock.lastCall ?? [];
    expect(at?.y).toBeGreaterThan(height >= 32 ? 14 : 0);
  });

  it.each(['absent', 'unkeyed', 'matching'])('uses the vertical key if supplied (%s)', key => {
    shown({ selectedBarId: 'b', rowKey: key === 'absent' ? undefined : id => key === 'matching' && id === 'b' ? 'same' : undefined });
    arrow('ArrowDown'); expect(read()).toContain(key === 'matching' ? 'Row 2' : 'Row 1');
    arrow('ArrowDown'); expect(read()).toContain('Row 2');
    arrow('ArrowDown'); expect(read()).toContain('Row 2');
    arrow('ArrowUp'); expect(read()).toContain(key === 'matching' ? 'Row 0' : 'Row 1');
    arrow('ArrowUp'); expect(read()).toContain('Row 0');
    arrow('ArrowUp'); expect(read()).toContain('Row 0');
  });

  it('uses the vertical key and stays ahead of intervening unmatched rows at each end', () => {
    shown({ selectedBarId: 'c', rowKey: id => id === 'c' ? 'only' : undefined });
    arrow('ArrowDown'); expect(read()).toContain('Row 1');
    arrow('ArrowUp'); expect(read()).toContain('Row 1');
  });

  it('steps from a pressed bar', () => {
    shown(); click(220, 1);
    arrow('ArrowUp');
    expect(read()).toContain('Row 0'); expect(read()).toContain('Late');
  });

  it('steps from the pressed copy when a bar is on multiple rows', () => {
    shown(); click(60, 2);
    arrow('ArrowUp');
    expect(read()).toContain('Row 1');
  });

  it.each(['changed', 'outside', 'missing', 'folded'])('seeds navigation from the current selection (%s)', mode => {
    const groupedRows = { ...rows, rows: rows.rows.map((row, i) => i === 1 ? { ...row, group: 'g' } : row), groups: [{ id: 'g', label: 'Group' }] };
    const options: Partial<TimelineProps> = mode === 'outside' ? { view: new TimelineViewStore({ time: [0, 100 * S] }), selectedBarId: 'c' }
      : mode === 'missing' ? { selectedBarId: 'unloaded' }
        : mode === 'folded' ? { rows: groupedRows, collapsedGroups: new Set(['g']), selectedBarId: 'c' } : { selectedBarId: 'a' };
    const { rerender } = shown(options);
    if (mode === 'changed') {
      arrow('Home'); expect(read()).toContain('Row 0');
      rerender(tree({ selectedBarId: 'c' })); flush();
    }
    arrow('ArrowUp');
    expect(read()).toContain('Row 0');
    expect(read()).toContain(mode === 'missing' ? 'Rest' : 'Late');
  });
});

describe('choosing a bar', () => {
  it('names every row the bar is on, with its time and colour', () => {
    const onSelectBar = vi.fn(); shown({ onSelectBar, describeBar: id => `about ${id}` });
    click(60);
    expect(onSelectBar).toHaveBeenCalledWith('b');
    expect(summary()).toContain('Row 0, Row 2 · '); expect(summary()).toContain(' · 40초 · Late'); expect(summary()).toContain('about b');
    click(120);
    expect(onSelectBar).toHaveBeenLastCalledWith(null); expect(summary()).toBe('선택 없음');
  });
  it('leaves the choice to a screen that holds it', () => {
    const onSelectBar = vi.fn(); shown({ selectedBarId: 'c', onSelectBar });
    click(60);
    expect(onSelectBar).toHaveBeenCalledWith('b'); expect(summary()).toContain('Row 1 · ');
  });
  it('goes by keyboard: arrows move, Enter chooses, Escape clears', () => {
    const onSelectBar = vi.fn(); shown({ onSelectBar }); const status = () => screen.getByRole('status').textContent;
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toContain('Row 0 · '); expect(status()).toContain('Rest');
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toContain('Late');
    fireEvent.keyDown(region(), { key: 'Enter' }); expect(onSelectBar).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(region(), { key: 'Escape' }); expect(onSelectBar).toHaveBeenLastCalledWith(null); expect(status()).toBe('');
  });
});

describe('the time range', () => {
  it('keeps picking a range after the screen sets the visible time during the drag', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn();
    shown({ view, onRangeChange });

    fireEvent.pointerDown(canvas(), point(100));
    fireEvent.pointerMove(canvas(), point(200));
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 200 * S]);
    const time = [50 * S, 350 * S] as const;
    act(() => { view.set({ time }); });
    flush();
    expect(view.get().time).toEqual(time);

    fireEvent.pointerMove(canvas(), point(250));
    fireEvent.pointerUp(canvas(), point(300));
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]);
  });

  it('follows the drag, can be zoomed to and cleared', () => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore(); shown({ onRangeChange, view });
    drag(100, 300);
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]); expect(summary()).toContain('3분 20초');
    fireEvent.click(screen.getByRole('button', { name: '선택 구간 확대' })); flush();
    expect(view.get().time).toEqual([90 * S, 310 * S]);
    fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
    expect(onRangeChange).toHaveBeenLastCalledWith(null); expect(summary()).toBe('선택 없음');
  });
  it('is left alone by Escape once it is finished, and given back when Escape ends the drag', () => {
    const onRangeChange = vi.fn(); shown({ onRangeChange });
    drag(100, 300);
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60));
    expect(onRangeChange).toHaveBeenLastCalledWith([20 * S, 60 * S]);
    fireEvent.keyDown(region(), { key: 'Escape' });
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]);
    const calls = onRangeChange.mock.calls.length, outside = vi.fn(); document.addEventListener('keydown', outside);
    fireEvent.keyDown(region(), { key: 'Escape' }); document.removeEventListener('keydown', outside);
    expect(onRangeChange).toHaveBeenCalledTimes(calls); expect(summary()).toContain('3분 20초');
    expect(outside).toHaveBeenCalledTimes(1);
  });
});

describe('the menu of a bar', () => {
  it.each(['pointer', 'keyboard', 'button'] as const)('opens the same bar actions via %s and returns focus', async entry => {
    const onSelect = vi.fn(), onRangeChange = vi.fn();
    shown({
      selectedBarId: entry === 'button' ? 'a' : undefined, range: [100 * S, 200 * S], onRangeChange,
      barActions: { label: 'Highlight', title: id => id, items: () => [{ id: 'mark', label: 'Mark this bar', onSelect }] },
    });
    let opener = region();
    opener.focus();
    if (entry === 'pointer') {
      expect(fireEvent.contextMenu(canvas(), point(120))).toBe(true);
      fireEvent.contextMenu(canvas(), point(20));
    } else if (entry === 'keyboard') {
      fireEvent.keyDown(region(), { key: 'ArrowRight' });
      fireEvent.keyDown(region(), { key: 'F10', shiftKey: true });
    } else {
      opener = screen.getByRole('button', { name: 'Highlight' });
      opener.focus();
      fireEvent.click(opener);
    }
    const menu = screen.getByRole('menu', { name: 'a' });
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
    expect(onRangeChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(['append', 'replace', 'revision'] as const)('binds actions to the original bar through %s', change => {
    const onSelect = vi.fn();
    const barActions: NonNullable<TimelineProps['barActions']> = {
      label: 'Highlight', title: id => id, revision: 'v1', items: () => [{ id: 'mark', label: 'Mark this bar', onSelect }],
    };
    const result = shown({ barActions });
    fireEvent.contextMenu(canvas(), point(20));
    expect(screen.getByRole('menuitem', { name: 'Mark this bar' })).toBeInTheDocument();
    const extra = { ...chunk, key: 'other' };
    const next = change === 'append' ? { ...data, chunks: [chunk, extra] }
      : change === 'replace' ? { ...data, chunks: [{ ...chunk }] } : data;
    result.rerender(tree({ data: next, barActions: { ...barActions, revision: change === 'revision' ? 'v2' : 'v1' } }));
    if (change === 'append') {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Mark this bar' }));
      expect(onSelect).toHaveBeenCalledOnce();
    } else {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(onSelect).not.toHaveBeenCalled();
    }
  });

  it('shows an outlined highlight trigger with a decorative icon', () => {
    shown({ selectedBarId: 'a', barActions: { label: 'Highlight', title: id => id, items: () => [{ id: 'mark', label: 'Mark', onSelect: vi.fn() }] } });
    const trigger = screen.getByRole('button', { name: 'Highlight' });
    expect(trigger).toHaveClass('border-border-default');
    expect(trigger.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  });

  it('only exposes a summary trigger for its own available menu', () => {
    const actions = { label: 'Highlight', title: (id: string) => id };
    const { rerender } = shown({ selectedBarId: 'a', barActions: { ...actions, items: () => [] } });
    expect(screen.queryByRole('button', { name: 'Highlight' })).not.toBeInTheDocument();
    rerender(tree({ selectedBarId: 'a', barActions: { ...actions, items: () => [{ id: 'mark', label: 'Mark', onSelect: vi.fn() }] } }));
    const trigger = screen.getByRole('button', { name: 'Highlight' });
    fireEvent.contextMenu(canvas(), point(60));
    expect(screen.getByRole('menu', { name: 'b' })).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it.each(['wafer', 'Lot'])('discards a queued %s hover when Escape dismisses the clicked submenu', field => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      shown({ barActions: { label: 'Highlight', title: () => 'Bar', items: () => [
        { id: field, label: field, title: `Choose ${field}`, items: [{ id: 'one', label: 'One', onSelect: vi.fn() }] },
      ] } });
      fireEvent.contextMenu(canvas(), point(20));
      const trigger = screen.getByRole('menuitem', { name: field });
      fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole('menu', { name: `Choose ${field}` }), { key: 'Escape' });
      expect(screen.queryByRole('menu', { name: `Choose ${field}` })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(150));
      expect(screen.queryByRole('menu', { name: `Choose ${field}` })).not.toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: field })).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps focus on the current action when choices arrive and returns from the submenu', async () => {
    const choose = vi.fn();
    const module = { id: 'module', label: 'Module', onSelect: vi.fn() };
    const items: ReturnType<NonNullable<TimelineProps['barActions']>['items']> = [
      { id: 'wafer', label: 'Wafer', title: 'Choose wafer', items: [{ id: 'w1', label: 'W1', onSelect: choose }] },
      module,
    ];
    const actions = { label: 'Highlight', title: () => 'Bar' };
    const result = shown({ barActions: { ...actions, items: () => [module] } });
    region().focus();
    fireEvent.contextMenu(canvas(), point(20));
    const moduleItem = screen.getByRole('menuitem', { name: 'Module' });
    moduleItem.focus();
    result.rerender(tree({ barActions: { ...actions, items: () => items } }));
    expect(moduleItem).toHaveFocus();
    const wafer = screen.getByRole('menuitem', { name: 'Wafer' });
    expect(wafer).toHaveAttribute('aria-haspopup', 'menu');
    wafer.focus();
    fireEvent.keyDown(wafer, { key: 'ArrowRight' });
    const choices = screen.getByRole('menu', { name: 'Choose wafer' });
    expect(within(choices).getByRole('menuitem', { name: 'W1' })).toBeInTheDocument();
    fireEvent.keyDown(choices, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Choose wafer' })).not.toBeInTheDocument();
    const dismissedTrigger = screen.getByRole('menuitem', { name: 'Wafer' });
    expect(dismissedTrigger).toHaveFocus();
    fireEvent.keyDown(dismissedTrigger, { key: 'Escape' });
    await waitFor(() => expect(region()).toHaveFocus());
    expect(choose).not.toHaveBeenCalled();
  });

  it('opens for the bar under the pointer, and nowhere else', () => {
    const onBarMenu = vi.fn(); shown({ onBarMenu });
    expect(fireEvent.contextMenu(canvas(), point(60))).toBe(false);
    expect(onBarMenu).toHaveBeenCalledWith('b', { x: GUTTER + 60, y: 12 });
    expect(fireEvent.contextMenu(canvas(), point(120))).toBe(true); expect(onBarMenu).toHaveBeenCalledTimes(1);
  });
  it('opens with the menu key at the bar the keyboard is at', () => {
    const onBarMenu = vi.fn(); shown({ onBarMenu });
    expect(fireEvent.contextMenu(region())).toBe(true); expect(onBarMenu).not.toHaveBeenCalled();
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); flush();
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledWith('a', { x: GUTTER + 10 + 4, y: 12 });
  });
  it('ends a drag that is under way', () => {
    const onRangeChange = vi.fn(); shown({ onRangeChange });
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); fireEvent.contextMenu(canvas(), point(60));
    expect(onRangeChange).toHaveBeenLastCalledWith(null);
  });
});

describe('the view', () => {
  it('goes to all rows and back to the height made by hand', () => {
    const view = new TimelineViewStore(); shown({ view }); const all = screen.getByRole('button', { name: '모든 행 보기' });
    fireEvent.keyDown(region(), { key: 'ArrowDown', code: 'ArrowDown', shiftKey: true }); flush();
    const byHand = view.get().rowHeight; expect(byHand).toBeLessThan(24);
    fireEvent.click(all); flush(); expect(all.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(all); flush(); expect(all.getAttribute('aria-pressed')).toBe('false'); expect(view.get().rowHeight).toBe(byHand);
  });
  it('stays when rows, colours or chunks change, and starts again with another query', () => {
    const view = new TimelineViewStore(), { rerender } = shown({ view });
    view.set({ time: [100 * S, 200 * S] }); flush();
    rerender(tree({ view, rows: { ...rows, rows: [...rows.rows].reverse() }, paint: { ...paint }, data: { ...data } })); flush();
    expect(view.get().time).toEqual([100 * S, 200 * S]);
    rerender(tree({ view, data: { ...data, revision: 'two' } })); flush();
    expect(view.get().time).toBeNull();
    expect(view.movingTime).toEqual([0, 424 * S]);
  });
  it('says who moved it, from where to where: a held key is one move, a scroll or another place of the keyboard none', () => {
    const view = new TimelineViewStore(), moves: string[] = [], { rerender } = shown({ view });
    view.onMove(({ phase, by, state: { time, rowHeight } }) => { moves.push(`${phase} ${by} ${time ? Math.round((time[1] - time[0]) / S) : 'all'} ${rowHeight === 'all' ? rowHeight : Math.round(rowHeight)}`); });
    const said = () => moves.splice(0);
    fireEvent.click(screen.getByRole('button', { name: '확대' })); expect(said()).toEqual(['start person all 24', 'end person 339 24']); flush();
    view.set({ time: [0, 100 * S] }); expect(said()).toEqual(['start code 339 24', 'end code 100 24']); flush();
    view.set({ rowHeight: 12 }, { by: 'person' }); expect(said()).toEqual(['start person 100 24', 'end person 100 12']); flush();
    for (let i = 0; i < 3; i++) fireEvent.keyDown(region(), { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }); expect(said()).toEqual(['start person 100 12']);
    fireEvent.keyUp(region(), { key: 'ArrowUp', code: 'ArrowUp' }); expect(said()).toEqual(['end person 100 18']); flush();
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); flush(); drag(20, 60); expect(said()).toEqual([]);
    rerender(tree({ view, data: { ...data, revision: 'two' } })); expect(said()).toEqual([]); expect(view.get()).toMatchObject({ time: null, rowHeight: 24 });
  });
  it('moves to another holder of the view', () => {
    const first = new TimelineViewStore(), second = new TimelineViewStore({ time: [100 * S, 200 * S] }), { rerender } = shown({ view: first });
    rerender(tree({ view: second })); flush();
    expect(first.revealBar('a')).toBe(false); expect(second.revealBar('a')).toBe(true); expect(second.get().time?.[1]).not.toBe(424 * S);
  });
});

it('takes a held key as one move, whatever other key is let go meanwhile', () => {
  const view = new TimelineViewStore(), moves: string[] = []; shown({ view }); view.onMove(({ phase }) => { moves.push(phase); });
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.keyDown(region(), { key: 'a', code: 'KeyA' }); fireEvent.keyUp(region(), { key: 'a', code: 'KeyA' });
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); expect(moves).toEqual(['start']);
  fireEvent.keyUp(region(), { key: '-', code: 'Minus' }); expect(moves).toEqual(['start', 'end']);
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.blur(region()); expect(moves).toEqual(['start', 'end', 'start', 'end']);
  // Another key that moves the view is another move, and the first one, let go later, does not end it.
  moves.length = 0; fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.keyDown(region(), { key: '=', code: 'Equal' }); expect(moves).toEqual(['start', 'end', 'start']);
  fireEvent.keyUp(region(), { key: '-', code: 'Minus' }); expect(moves).toHaveLength(3); fireEvent.keyUp(region(), { key: '=', code: 'Equal' }); expect(moves).toEqual(['start', 'end', 'start', 'end']);
});

it('widens the view when the screen asks for a longer shortest time', () => {
  const view = new TimelineViewStore({ time: [100 * S, 110 * S] }), { rerender } = shown({ view, leastSpan: 1 });
  rerender(tree({ view, leastSpan: 50 * S })); flush(); expect(view.get().time).toEqual([80 * S, 130 * S]);
});

it('gives a colour past the 255th one name and one colour everywhere', () => {
  const palette = Array.from({ length: 256 }, (_, i) => ({ colorToken: i === 255 ? 'chart-series-1' as const : 'chart-remainder' as const, label: `c${i}`, emphasis: false }));
  shown({ paint: { palette, colorOf: new Map([['k', Uint8Array.of(255, 0, 0)]]) } }); click(20);
  expect(summary()).toContain('c254'); expect(within(region()).queryByText('c255')).toBeNull();
});

describe('gestures the screen gives', () => {
  const axis = () => { const found = region().querySelector('canvas[aria-hidden]'); if (!(found instanceof HTMLCanvasElement)) throw new Error('no axis'); return found; };
  const pull = (on: HTMLElement, from: { clientX: number; clientY: number }, byX: number, byY: number) => {
    fireEvent.pointerDown(on, { ...from, pointerId: 1, button: 0 }); fireEvent.pointerMove(on, { clientX: from.clientX + byX, clientY: from.clientY + byY, pointerId: 1 }); fireEvent.pointerUp(on, { clientX: from.clientX + byX, clientY: from.clientY + byY, pointerId: 1 }); flush();
  };
  it('zooms by the axis and by the names, and keeps its own where the screen says nothing', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(), gestureOf: TimelineProps['gestureOf'] = (event, part) => event.type === 'wheel' || part === 'plot' ? undefined : part === 'axis' ? 'time.zoom' : 'rows.zoom';
    shown({ view, onRangeChange, gestureOf });
    pull(axis(), { clientX: GUTTER + 100, clientY: 5 }, 50, 0); expect(view.get().time?.[1]).toBeLessThan(424 * S); expect(view.get().rowHeight).toBe(24);
    const { time } = view.get(); pull(canvas(), { clientX: 20, clientY: 12 }, 0, 40); expect(view.get().rowHeight).toBeCloseTo(24 * Math.exp(0.4)); expect(view.get().time).toEqual(time);
    expect(onRangeChange).not.toHaveBeenCalled(); drag(100, 300); expect(onRangeChange).toHaveBeenCalled();
  });
  it('zooms by the wheel over the names as over the bars, unless the screen gives it back', () => {
    const view = new TimelineViewStore(), { rerender } = shown({ view }), turn = () => fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: 20, clientY: 12 });
    expect(turn()).toBe(false); flush(); const { time } = view.get(); expect(time?.[1]).toBeLessThan(424 * S);
    rerender(tree({ view, gestureOf: () => null })); expect(turn()).toBe(true); flush(); expect(view.get().time).toEqual(time);
  });
  it('leaves a drag from a button over the names with the button', () => {
    const view = new TimelineViewStore(), moves = vi.fn(), gestureOf = vi.fn();
    shown({ view, gestureOf });
    view.onMove(moves);
    const before = view.get();
    const label = within(region()).getByText('Row 0');
    const button = document.createElement('button');
    button.style.pointerEvents = 'auto';
    label.append(button);

    const down = { ...point(20 - GUTTER), buttons: 1 };
    fireEvent.pointerDown(button, down);
    fireEvent.pointerMove(button, { ...down, clientY: 90 });
    fireEvent.pointerUp(button, { ...down, clientY: 90, buttons: 0 });
    flush();

    expect(view.get()).toEqual(before);
    expect(gestureOf).not.toHaveBeenCalled();
    expect(moves).not.toHaveBeenCalled();
  });
  it('zooms by default on the axis and the names, and leaves an event the screen gives back to the page', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(), { rerender } = shown({ view, onRangeChange }), before = view.get();
    pull(axis(), { clientX: GUTTER + 100, clientY: 5 }, 50, 0); pull(canvas(), { clientX: 20, clientY: 12 }, 0, 40); expect(view.get().time).not.toEqual(before.time); expect(view.get().rowHeight).toBeGreaterThan(24);
    rerender(tree({ view, onRangeChange, gestureOf: () => null })); drag(100, 300); expect(onRangeChange).not.toHaveBeenCalled();
  });
});

describe('the end of a drag', () => {
  it('does not give the range of one query to the next', () => {
    const first = vi.fn(), second = vi.fn(), view = new TimelineViewStore(), moves = vi.fn(), { rerender } = shown({ view, range: [100 * S, 200 * S], onRangeChange: first });
    view.onMove(moves);
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); first.mockClear();
    rerender(tree({ view, data: { ...data, revision: 'two' }, range: null, onRangeChange: second })); flush();
    fireEvent.pointerMove(canvas(), point(90)); fireEvent.pointerUp(canvas(), point(90));
    expect(first).not.toHaveBeenCalled(); expect(second).not.toHaveBeenCalled(); expect(moves).not.toHaveBeenCalled();
  });
  it('says nothing when the timeline goes away, and ends a move where it stood', () => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore(), moves: string[] = [], { unmount } = shown({ view, onRangeChange });
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); onRangeChange.mockClear(); unmount(); expect(onRangeChange).not.toHaveBeenCalled();
    view.onMove(({ phase, state }) => { moves.push(`${phase} ${state.time?.map(Math.round).join('-') ?? ''}`); });
    const again = shown({ view, onRangeChange }); fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: GUTTER }); again.unmount();
    expect(moves).toHaveLength(2); expect(moves[1]).toMatch(/^end 0-/); expect(moves[1]).not.toBe(moves[0]?.replace('start', 'end'));
  });
  it.each([['range', false], ['view', true]])('comes with another button, which gives the %s back', (_, shiftKey) => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore({ time: [100 * S, 200 * S] }); shown({ view, range: [120 * S, 140 * S], onRangeChange });
    fireEvent.pointerDown(canvas(), { ...point(100), buttons: 1, shiftKey }); fireEvent.pointerMove(canvas(), { ...point(160), buttons: 1, shiftKey }); fireEvent.pointerMove(canvas(), { ...point(170), buttons: 5, shiftKey }); flush();
    expect(view.get().time).toEqual([100 * S, 200 * S]); if (!shiftKey) expect(onRangeChange).toHaveBeenLastCalledWith([120 * S, 140 * S]);
    const calls = onRangeChange.mock.calls.length; fireEvent.pointerMove(canvas(), { ...point(300), buttons: 5, shiftKey }); fireEvent.pointerUp(canvas(), { ...point(300), shiftKey }); flush();
    expect(onRangeChange).toHaveBeenCalledTimes(calls); expect(view.get().time).toEqual([100 * S, 200 * S]);
  });
  it('is not the key let go before the button', () => {
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] }), moves: string[] = []; shown({ view }); view.onMove(({ phase, state }) => { moves.push(`${phase} ${Math.round((state.time?.[0] ?? 0) / S)}`); });
    fireEvent.pointerDown(canvas(), { ...point(212), shiftKey: true }); fireEvent.pointerMove(canvas(), { ...point(170), shiftKey: true }); fireEvent.keyUp(region(), { key: 'Shift' });
    expect(moves).toEqual(['start 100']);
    fireEvent.pointerMove(canvas(), point(0)); fireEvent.pointerUp(canvas(), point(0)); expect(moves).toEqual(['start 100', 'end 150']);
  });
});

describe('what stays', () => {
  it.each(['wheel', 'drag', 'held key'] as const)('finishes the %s on replacement (C11)', gesture => {
    const before = [100 * S, 200 * S] as const;
    const view = new TimelineViewStore({ time: before });
    const first = shown({ view });
    const oldCanvas = canvas(), oldRegion = region();
    const moves: { phase: string; time: readonly [number, number] | null; domain: readonly [number, number] | undefined }[] = [];
    view.onMove(({ phase, state }) => { moves.push({ phase, time: state.time, domain: view.limits?.domain }); });
    const dragPoint = (x: number) => ({ ...point(x), shiftKey: true, buttons: 1 });
    if (gesture === 'wheel') view.set({ time: [120 * S, 180 * S] }, { by: 'person', run: 'wheel' });
    if (gesture === 'drag') {
      fireEvent.pointerDown(oldCanvas, dragPoint(212));
      fireEvent.pointerMove(oldCanvas, dragPoint(170));
    }
    if (gesture === 'held key') fireEvent.keyDown(oldRegion, { key: '-', code: 'Minus' });
    const time = view.get().time;
    expect(time).not.toEqual(before);
    expect(moves.map(move => move.phase)).toEqual(['start']);

    const domain: TimelineData['domain'] = [0, 400 * S];
    const next = shown({ view, ariaLabel: 'Replacement', data: { ...data, domain } });
    expect(moves).toEqual([{ phase: 'start', time: before, domain: data.domain }, { phase: 'end', time, domain }]);
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(true);
    fireEvent.pointerUp(oldCanvas, dragPoint(170));
    fireEvent.keyUp(oldRegion, { key: '-', code: 'Minus' });
    first.unmount();
    expect(moves.map(move => move.phase)).toEqual(['start', 'end']);

    fireEvent.click(within(next.getByRole('region', { name: 'Replacement' })).getByRole('button', { name: '보기 되돌리기' }));
    flush();
    expect(view.get().time).toEqual(before);
  });

  it('keeps drawing its own new data after another timeline took the view over', () => {
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
    const first = shown({ view }), old = canvas();
    shown({ view, ariaLabel: 'Replacement' });
    const drawnBefore = itemAt([...logs.entries()].filter(([at]) => at === old), 0)[1].length, period = view.get().time;
    first.rerender(tree({ view, data: { ...data, revision: 'next' } })); flush();
    expect(itemAt([...logs.entries()].filter(([at]) => at === old), 0)[1].length).toBeGreaterThan(drawnBefore);
    expect(view.get().time).toEqual(period);
  });

  it.each(['detaches', 'changes revision'])('settles the right period when a frame subscriber %s (C10)', action => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), { rerender, unmount } = shown({ view });
      const drawn = [100 * S, 200 * S] as const;
      const kept = [120 * S, 180 * S] as const;
      const revised: TimelineData['domain'] = [0, 300 * S];
      const publicSettled = vi.fn(), internalSettled = vi.fn();
      view.subscribe(publicSettled, { when: 'settled' });
      view.subscribeSettled(internalSettled);
      view.subscribe(({ time }) => {
        if (time?.[0] !== drawn[0]) return;
        if (action === 'detaches') {
          view.set({ time: kept });
          flushSync(unmount);
        } else {
          flushSync(() => { rerender(tree({ view, data: { ...data, revision: 'two', domain: revised } })); });
        }
      }, { when: 'frame' });
      view.set({ time: drawn });
      act(() => {
        const tasks = [...queue.values()]; queue.clear(); tasks.forEach(run => { run(0); });
      });
      vi.advanceTimersByTime(200);
      const detached = action === 'detaches';
      expect(publicSettled.mock.calls.map(([state]) => state.time)).toEqual(detached ? [drawn] : []);
      expect(internalSettled.mock.calls.map(([state]) => state.time)).toEqual([detached ? kept : revised]);
      expect(view.settledTime).toEqual(detached ? kept : revised);
      if (!detached) {
        flush();
        vi.advanceTimersByTime(200);
        expect(publicSettled.mock.calls.map(([state]) => state.time)).toEqual([null]);
      }
    } finally { vi.useRealTimers(); }
  });

  it('a view set just before the timeline goes away', () => {
    const view = new TimelineViewStore(), { unmount } = shown({ view }); view.set({ time: [100 * S, 200 * S] }); unmount();
    expect(view.get().time).toEqual([100 * S, 200 * S]);
    const frames = vi.fn(); view.subscribe(frames, { when: 'frame' }); shown({ view }); expect(view.get().time).toEqual([100 * S, 200 * S]); expect(frames).toHaveBeenCalledTimes(1);
  });
  it('the place of the keyboard, by the ids of its bar and its row', () => {
    const { rerender } = shown(), status = () => screen.getByRole('status').textContent;
    fireEvent.keyDown(region(), { key: 'End' }); fireEvent.keyDown(region(), { key: 'End' }); expect(status()).toContain('Row 0 · '); expect(status()).toContain('Late');
    // Bar b is on the first and the last row, which change places.
    const [r0, r1, r2] = rows.rows; if (!r0 || !r1 || !r2) throw new Error('rows'); const placed = (...row: number[]) => new Map([['k', { bar: Uint32Array.of(0, 1, 1, 2), row: Uint32Array.from(row) }]]), log = () => itemAt([...logs.entries()].filter(([of]) => of === region().querySelector('canvas.pointer-events-none')), 0)[1];
    log().length = 0; rerender(tree({ rows: { rows: [r2, r1, r0], placements: placed(2, 2, 0, 1) } })); flush();
    expect(status()).toContain('Row 0 · '); const outlined = log().filter(op => op[0] === 'strokeRect').map(op => Number(op[2])); // Its row is the last one now, and still the top one in sight.
    expect(outlined).toEqual([2]); expect(region().querySelector('.overflow-y-auto')?.scrollTop).toBe(48);
    rerender(tree({ rows: { rows: [r2, r1, { ...r0, label: 'Renamed' }], placements: placed(2, 2, 0, 1) } })); flush(); expect(status()).toContain('Renamed · ');
    rerender(tree({ rows: { rows: [r2, r1, r0], placements: placed(2, TIMELINE_NO_ROW, TIMELINE_NO_ROW, 1) } })); flush(); expect(status()).toBe('');
  });
  it('the row at the top, when the timeline goes away before the frame that would show it', () => {
    const many: TimelineRows = { rows: Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, label: `Row ${i}` })), placements: new Map([['k', { row: Uint32Array.of(0, 1, 2) }]]) };
    const view = new TimelineViewStore(), { unmount } = shown({ view, rows: many });
    fireEvent.wheel(canvas(), { ctrlKey: true, shiftKey: true, deltaY: -100, clientX: GUTTER + 100, clientY: 200 });
    const box = region().querySelector('.overflow-y-auto'), top = Math.floor((box?.scrollTop ?? 0) / (24 * 1.15)); expect(top).toBeGreaterThan(0);
    unmount(); expect(view.get().topRowId).toBe(`n${top}`);
    const again = shown({ view, rows: many }), scrolled = region().querySelector('.overflow-y-auto'); if (scrolled) scrolled.scrollTop = 20 * 24 * 1.15 + 1;
    again.unmount(); expect(view.get().topRowId).toBe('n20');
  });
  it.each([['on screen', false], ['away', true]])('no settled view of a query that another one replaced while the timeline was %s', (_, away) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), settled: unknown[] = []; view.subscribe(({ time }) => { settled.push(time); }, { when: 'settled' });
      const { rerender, unmount } = shown({ view }), next = { view, data: { ...data, revision: 'two', domain: [0, 300 * S] as [number, number] } }; vi.advanceTimersByTime(140);
      if (away) { unmount(); render(tree(next)); } else rerender(tree(next));
      vi.advanceTimersByTime(20); expect(settled).toEqual([]); flush(); vi.advanceTimersByTime(200); expect(settled).toEqual([null]); expect(view.settledTime).toEqual([0, 300 * S]);
    } finally { vi.useRealTimers(); }
  });
  it('the news of the first view of another query, also when it is the same view', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), told: string[] = []; view.subscribe(() => { told.push('frame'); }, { when: 'frame' }); view.subscribe(() => { told.push('settled'); }, { when: 'settled' });
      const { rerender } = shown({ view }), before = view.get(); vi.advanceTimersByTime(140); told.length = 0;
      rerender(tree({ view, data: { ...data, revision: 'two' } })); vi.advanceTimersByTime(20); expect(told).toEqual([]);
      flush(); expect(told).toEqual(['frame']); vi.advanceTimersByTime(200); expect(told).toEqual(['frame', 'settled']); expect(view.get()).toEqual(before);
    } finally { vi.useRealTimers(); }
  });
  it('the settled view, when another one was set and never drawn', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), frame: unknown[] = [], settled: unknown[] = []; view.subscribe(({ time }) => { frame.push(time); }, { when: 'frame' }); view.subscribe(({ time }) => { settled.push(time); }, { when: 'settled' });
      const { unmount } = shown({ view }); vi.advanceTimersByTime(100); view.set({ time: [100 * S, 200 * S] }); unmount(); vi.advanceTimersByTime(500);
      expect(settled).toEqual(frame); expect(settled).toHaveLength(1);
      shown({ view }); vi.advanceTimersByTime(500); expect(settled.at(-1)).toEqual([100 * S, 200 * S]);
    } finally { vi.useRealTimers(); }
  });
  it('the focus, on the timeline, when the button that clears the range goes with it', () => {
    shown(); drag(100, 300); const clear = screen.getByRole('button', { name: '구간 지우기' }); clear.focus(); fireEvent.click(clear);
    expect(document.activeElement).toBe(region());
  });
});

describe('time without bars', () => {
  const part: TimelineChunk = { ...chunk, to: 100 * S, start: Float64Array.of(10 * S, 50 * S), end: Float64Array.of(40 * S, 90 * S) };
  const partial: TimelineData = { ...data, chunks: [part], failed: [{ from: 200 * S, to: 300 * S }], gaps: [{ from: 92 * S, to: 98 * S }] };
  const placed: TimelineRows = { ...rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) };
  it('says on hover which of the four it is', () => {
    shown({ data: partial, rows: placed });
    const over = (second: number) => { fireEvent.pointerMove(canvas(), point(second)); return screen.queryByRole('tooltip')?.textContent ?? ''; };
    expect(over(45)).toBe(''); expect(over(95)).toContain('데이터 없음 · '); expect(over(150)).toContain('불러오는 중 · '); expect(over(250)).toContain('읽지 못함 · ');
  });
  it('says and shows the later of two at one place: no data over a time still loading', () => {
    shown({ data: { ...partial, gaps: [{ from: 120 * S, to: 140 * S }] }, rows: placed });
    const over = (second: number) => { fireEvent.pointerMove(canvas(), point(second)); return screen.queryByRole('tooltip')?.textContent ?? ''; };
    expect(over(130)).toContain('데이터 없음 · '); expect(over(150)).toContain('불러오는 중 · ');
  });
  // Each alone, so no look stands in for another.
  const whole = { from: 100 * S, to: 424 * S }, filled: TimelineChunk = { ...part, key: 'l', from: 100 * S, to: 424 * S, start: new Float64Array(), end: new Float64Array() };
  const both: TimelineRows = { ...rows, placements: new Map([...placed.placements, ['l', { row: new Uint32Array() }]]) };
  it.each([
    ['불러오는 중', { ...data, chunks: [part] }, { dots: true, lines: false, frame: false }],
    ['읽지 못함', { ...data, chunks: [part], failed: [whole] }, { dots: false, lines: false, frame: true }],
    ['데이터 없음', { ...data, chunks: [part, filled], gaps: [whole] }, { dots: false, lines: true, frame: false }],
  ])('draws «%s» in its own way without its colour, and names it in the legend', (name, of, look) => {
    shown({ data: of, rows: both });
    const drawn = itemAt([...logs.entries()].filter(([on]) => on === canvas()), 0)[1], sheets = [...logs.entries()].filter(([on]) => !on.isConnected).map(([, ops]) => ops);
    const has = (ops: Op[], what: string, least: number) => ops.filter(op => op[0] === what).length > least;
    expect({ dots: sheets.some(ops => has(ops, 'rect', 100)), lines: sheets.some(ops => has(ops, 'moveTo', 10)), frame: has(drawn, 'setLineDash', 0) }).toEqual(look);
    const names = ['불러오는 중', '읽지 못함', '데이터 없음'];
    expect(names.filter(each => within(region()).queryAllByText(each).length > 0)).toEqual([name]);
  });
  it('writes its name only where nothing is drawn over it', () => {
    const texts = (gaps: TimelineData['gaps']) => { logs.clear(); shown({ data: { ...data, chunks: [part], ...(gaps && { gaps }) }, rows: placed }); const found = itemAt([...logs.entries()].filter(([on]) => on === canvas()), 0)[1].filter(op => op[0] === 'fillText' && op[1] === '불러오는 중').map(op => Number(op[2])); cleanup(); return found; };
    // The time that loads is 100 to 424 and its middle 262.
    const [free] = texts([]); expect(free).toBeGreaterThan(GUTTER + 200);
    const [beside] = texts([{ from: 240 * S, to: 290 * S }]); expect(beside).toBeDefined(); expect(Math.abs((beside ?? 0) - (free ?? 0))).toBeGreaterThan(50);
    expect(texts([{ from: 105 * S, to: 420 * S }])).toEqual([]);
    // The first of two leaves the right side the wider one, and the second takes it.
    const [left] = texts([{ from: 230 * S, to: 240 * S }, { from: 240 * S, to: 424 * S }]); expect(left).toBeDefined(); expect(left).toBeLessThan(GUTTER + 230);
  });
  // The lowest plot there is, 24 px, and the default one.
  it.each([[64, 24], [360, 320]])('shows a dot in every place it can be, however narrow, at a height of %i', (height, plot) => {
    shown({ data: { ...data, chunks: [part] }, rows: both, height }); const dots = [...logs.entries()].filter(([on]) => !on.isConnected).flatMap(([, ops]) => ops.filter(op => op[0] === 'rect' && Number(op[2]) + Number(op[4]) <= plot));
    const empty = Array.from({ length: 400 }, (_, x) => x / 2).filter(x => !dots.some(([, left, , width]) => Number(left) <= x && Number(left) + Number(width) >= x + 0.5));
    expect(dots.length).toBeGreaterThan(100); expect(empty).toEqual([]);
  });
  it('is in the table with the bars, by start', () => {
    shown({ data: { ...partial, gaps: [{ from: 92 * S, to: 98 * S, rowIds: ['r1', 'r2'] }] }, rows: placed });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const lines = within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent ?? '');
    expect(lines.map(line => /Rest|Late|데이터 없음|불러오는 중|읽지 못함/.exec(line)?.[0])).toEqual(['Rest', 'Late', '데이터 없음', '불러오는 중', '읽지 못함', '불러오는 중']);
    expect(lines[2]).toContain('Row 1, Row 2'); expect(lines[3]).toContain('모든 행');
  });
  it('is not called no data where it could not be read', () => {
    shown({ data: { ...data, chunks: [], failed: [{ from: 0, to: 424 * S }] }, rows: { rows: [], placements: new Map() } });
    expect(region().textContent).toContain('읽지 못함'); expect(region().textContent).not.toContain('데이터 없음');
  });
});

it('lists each bar once as a table, however many rows it is on', () => {
  shown(); fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const lines = within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent);
  expect(lines).toHaveLength(3); expect(lines[1]).toContain('Row 0, Row 2');
});

it('tells two bars of one second apart, and gives a long range without the milliseconds a drag ends at', () => {
  const near: TimelineChunk = { ...chunk, start: Float64Array.of(10 * S + 5, 10 * S + 250, 200 * S), end: Float64Array.of(10 * S + 200, 10 * S + 900, 300 * S) };
  shown({ data: { ...data, chunks: [near] }, range: [100 * S + 123, 300 * S + 456] });
  expect(summary()).not.toContain('.123'); cleanup();
  shown({ data: { ...data, chunks: [near] }, range: [100 * S + 123, 101 * S] }); expect(summary()).toContain('.123');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table').textContent; expect(table).toContain('10.005'); expect(table).toContain('10.250');
});

it('gives the whole name of a row to a screen reader', () => {
  shown(); expect(region().textContent).toContain('Row 0');
});
it('keeps its frame where a canvas cannot be drawn on', () => {
  vi.stubGlobal('ResizeObserver', undefined); vi.spyOn(console, 'error').mockImplementation(() => {});
  render(tree()); expect(region().textContent).toContain('차트를 그릴 수 없습니다');
});

it('draws the lines over missing data anew in another theme', async () => {
  shown({ data: { ...data, gaps: [{ from: 100 * S, to: 150 * S }] } }); const before = logs.size;
  act(() => { fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: GUTTER + 120 }); }); flush(); expect(logs.size).toBe(before);
  document.documentElement.dataset.theme = 'violet'; await act(async () => { await Promise.resolve(); }); flush();
  delete document.documentElement.dataset.theme;
  expect(logs.size).toBe(before + 1);
});

it('reads the colours anew when a part of the theme is scoped', async () => {
  shown({ data: { ...data, gaps: [{ from: 100 * S, to: 150 * S }] } }); const before = logs.size;
  document.documentElement.dataset.themeScope = 'charts'; await act(async () => { await Promise.resolve(); }); flush();
  delete document.documentElement.dataset.themeScope;
  expect(logs.size).toBe(before + 1);
});

it('writes the axis anew, and not the rows, when the screen writes its ticks in another way', () => {
  const { rerender } = shown({ formatTick: () => 'before' }), axis = region().querySelector('canvas[aria-hidden]');
  const ops = (on: Element | null) => itemAt([...logs.entries()].filter(([of]) => of === on), 0)[1];
  ops(axis).length = 0; ops(canvas()).length = 0;
  rerender(tree({ formatTick: () => 'after' })); flush();
  expect(ops(axis).some(op => op[0] === 'fillText' && op[1] === 'after')).toBe(true); expect(ops(canvas())).toHaveLength(0);
});

it('shows the colours of the bars in the legend', () => {
  shown(); const samples = [...region().querySelectorAll('[data-legend-sample="rect"]')].map(sample => sample.getAttribute('style'));
  expect(samples).toHaveLength(2); expect(samples[1]).toContain('var(--chart-series-1)');
});
it('says the day of a bar and of the range once, and never breaks a day over two lines', () => {
  shown({ selectedBarId: 'b', range: [100 * S, 300 * S] }); expect(summary()).toContain('1970-01-01 00:01:40 – 00:05:00'); expect(summary()).toContain('1970-01-01 00:00:50 – 00:01:30');
  fireEvent.pointerMove(canvas(), point(60)); const days = [...screen.getByRole('tooltip').querySelectorAll('.whitespace-nowrap')].map(day => day.textContent);
  expect(screen.getByRole('tooltip').textContent).toContain('1970-01-01 00:00:50 – 00:01:30'); expect(days).toEqual(['1970-01-01']);
});
it('gives a long range to the second it is in, also before 1970, and keeps a long year whole', () => {
  shown({ range: [-0.25, 60_000] }); expect(summary()).toContain('1970-01-01 00:00:00 – 00:01:00'); cleanup();
  const far = Date.UTC(10_000, 0, 1); shown({ range: [far, far + 90_000] });
  expect(summary()).toContain('+010000-01-01 00:00:00 – 00:01:30'); expect(screen.getByRole('region', { name: '선택 요약' }).querySelector('.whitespace-nowrap')?.textContent).toBe('+010000-01-01');
});

describe('undoing the view', () => {
  const tool = (name: string) => screen.getByRole('button', { name });
  const back = () => fireEvent.click(tool('보기 되돌리기'));
  const zoom = () => fireEvent.click(tool('확대'));
  const wheel = () => fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -100, clientX: 350, clientY: 12 });

  it('undoes a whole wheel run even while it is open', () => {
    const view = new TimelineViewStore(); shown({ view });
    const before = view.get(); wheel(); wheel(); flush();
    expect(view.get().time).not.toEqual(before.time);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
    back();
    expect(view.get()).toEqual(before);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('joins wheel turns from the screen and the timeline in one move and one step', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn();
      shown({ view });
      view.onMove(moves);
      const before = view.get();
      const set = (time: [number, number]) => act(() => { view.set({ time }, { by: 'person', run: 'wheel' }); });
      set([50 * S, 350 * S]);
      vi.advanceTimersByTime(100);
      wheel();
      expect(view.get().time).not.toEqual([50 * S, 350 * S]);
      vi.advanceTimersByTime(100);
      set([100 * S, 300 * S]);
      vi.advanceTimersByTime(149);
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
      act(() => { vi.advanceTimersByTime(1); });
      expect(moves.mock.calls.map(([move]) => move)).toEqual([
        { phase: 'start', by: 'person', state: before },
        { phase: 'end', by: 'person', state: view.get() },
      ]);
      back();
      expect(view.get()).toEqual(before);
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it('reads three accumulated clamped wheel turns from the screen before the next frame', () => {
    const view = new TimelineViewStore({ time: [0, 150 * S] }), frame = vi.fn();
    shown({ view });
    view.subscribe(frame, { when: 'frame' });
    const turn = () => {
      const [from, to] = view.get().time ?? data.domain;
      view.set({ time: [from - 30 * S, to - 50 * S], rowHeight: 60 }, { by: 'person', run: 'wheel' });
    };
    turn(); turn(); turn();
    expect(view.get()).toMatchObject({ time: [0, 90 * S], rowHeight: 48 });
    expect(frame).not.toHaveBeenCalled();
    flush();
    expect(frame).toHaveBeenCalledExactlyOnceWith(view.get(), [0, 90 * S]);
  });

  it.each(['undo', 'another move', 'another revision', 'unmount'] as const)('ends a screen wheel run once on %s', end => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn(), { rerender, unmount } = shown({ view });
      view.onMove(moves);
      const before = view.get();
      act(() => { view.set({ time: [100 * S, 200 * S] }, { by: 'person', run: 'wheel' }); });
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
      if (end === 'undo') back();
      if (end === 'another move') zoom();
      if (end === 'another revision') rerender(tree({ view, data: { ...data, revision: 'two' } }));
      if (end === 'unmount') unmount();
      act(() => { vi.advanceTimersByTime(200); });
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(
        end === 'undo' || end === 'another move' ? ['start', 'end', 'start', 'end'] : ['start', 'end'],
      );
      if (end === 'undo' || end === 'another revision') {
        expect(view.get()).toEqual(before);
        expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
      }
    } finally { vi.useRealTimers(); }
  });

  it('detaches before an unmount end listener starts a new wheel run', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn(), { unmount } = shown({ view });
      const listenerTime = [110 * S, 190 * S] as const, latestTime = [120 * S, 180 * S] as const;
      view.onMove(move => {
        moves(move);
        if (move.phase === 'end' && move.by === 'person') view.set({ time: listenerTime }, { run: 'wheel' });
      });
      wheel();
      const outgoing = view.get();
      unmount();
      const afterUnmount = view.get();
      view.set({ time: latestTime });
      act(() => { vi.advanceTimersByTime(150); });
      expect(view.get().time).toEqual(latestTime);
      expect(afterUnmount.time).toEqual(listenerTime);
      expect(moves.mock.calls.map(([move]) => [move.phase, move.by, move.state.time])).toEqual([
        ['start', 'person', null],
        ['end', 'person', outgoing.time],
        ['start', 'code', outgoing.time],
        ['end', 'code', listenerTime],
        ['start', 'code', listenerTime],
        ['end', 'code', latestTime],
      ]);
    } finally { vi.useRealTimers(); }
  });

  it('retires a held drag before its end listener starts a detached wheel', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn(), { unmount } = shown({ view });
      const listenerTime = [120 * S, 280 * S] as const;
      view.onMove(move => {
        moves(move);
        if (move.phase === 'end' && move.by === 'person') view.set({ time: listenerTime }, { run: 'wheel' });
      });
      const axis = region().querySelector('canvas');
      if (!axis) throw new Error('Missing time axis');
      fireEvent.pointerDown(axis, { ...point(0), buttons: 1 });
      fireEvent.pointerMove(axis, { ...point(60), buttons: 1 });
      const outgoing = view.get();
      expect(outgoing.time).not.toEqual(data.domain);
      unmount();
      expect(view.get().time).toEqual(listenerTime);
      act(() => { vi.advanceTimersByTime(150); });
      expect(moves.mock.calls.map(([move]) => [move.phase, move.by, move.state.time])).toEqual([
        ['start', 'person', null],
        ['end', 'person', outgoing.time],
        ['start', 'code', outgoing.time],
        ['end', 'code', listenerTime],
      ]);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('takes the view again after a fallback stood in its place (StrictMode %s)', async strict => {
    const view = new TimelineViewStore();
    let ready = () => {};
    const later = new Promise<void>(resolve => { ready = resolve; });
    const Late = () => { use(later); return null; };
    const page = (late: boolean) => {
      const part = <Suspense fallback={<p>loading</p>}>{tree({ view })}{late && <Late />}</Suspense>;
      return strict ? <StrictMode>{part}</StrictMode> : part;
    };
    const { rerender } = render(page(false)); flush();
    act(() => { view.set({ time: [20 * S, 200 * S] }); }); flush();
    fireEvent.pointerMove(canvas(), point(30));
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await act(async () => { rerender(page(true)); await Promise.resolve(); });
    expect(screen.getByText('loading')).toBeInTheDocument();
    act(() => { view.set({ time: [100 * S, 300 * S] }); });
    await act(async () => { ready(); await later; }); flush();
    expect(screen.queryByText('loading')).toBeNull();
    expect(view.get().time).toEqual([100 * S, 300 * S]);
    expect(screen.queryByRole('tooltip')).toBeNull();
    let revealed = false;
    act(() => { revealed = view.revealBar('a'); }); flush();
    expect(revealed).toBe(true);
    expect(view.get().time).toEqual([0, 200 * S]);
  });

  it('leaves a native wheel run intact when a bar cannot be revealed', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn();
      shown({ view });
      view.onMove(moves);
      const before = view.get();
      wheel();
      vi.advanceTimersByTime(100);
      expect(view.revealBar('missing')).toBe(false);
      wheel();
      act(() => { vi.advanceTimersByTime(150); });
      expect(moves.mock.calls.map(([move]) => move)).toEqual([
        { phase: 'start', by: 'person', state: before },
        { phase: 'end', by: 'person', state: view.get() },
      ]);
      back();
      expect(view.get()).toEqual(before);
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it('chooses a repeated bar placement after restoring the cancelled row drag', () => {
    const view = new TimelineViewStore({ topRowId: 'r1' });
    shown({ view, height: 24 });
    const before = view.get();
    const name = { ...point(0), clientX: 12, buttons: 1 };
    fireEvent.pointerDown(canvas(), name);
    fireEvent.pointerMove(canvas(), { ...name, clientY: 52 });
    flush();
    expect(view.get().rowHeight).toBeGreaterThan(24);
    act(() => { expect(view.revealBar('b')).toBe(true); });
    expect(view.get()).toEqual({ ...before, topRowId: 'r0' });
  });

  it('lets a drag start listener set the view after the first pointer move', () => {
    const view = new TimelineViewStore({ time: [0, 100 * S] }), moves = vi.fn();
    shown({ view });
    const before = view.get(), time = [50 * S, 250 * S] as const;
    const axis = document.querySelector('canvas');
    if (!axis) throw new Error('Missing axis');
    view.onMove(move => {
      moves(move);
      if (move.phase === 'start' && move.by === 'person') view.set({ time });
    });
    fireEvent.pointerDown(axis, { ...point(50), buttons: 1 });
    fireEvent.pointerMove(axis, { ...point(100), buttons: 1 });
    expect(view.get().time).toEqual(time);
    fireEvent.pointerUp(axis, point(100));
    flush();
    const after = { ...before, time };
    expect(view.get()).toEqual(after);
    expect(moves.mock.calls.map(([move]) => move)).toEqual([
      { phase: 'start', by: 'person', state: before },
      { phase: 'end', by: 'person', state: before },
      { phase: 'start', by: 'code', state: before },
      { phase: 'end', by: 'code', state: after },
    ]);
  });

  it.each(['mounted', 'detached'] as const)('groups code wheel turns with no undo step while %s', where => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn();
      if (where === 'mounted') shown({ view });
      const before = view.get();
      view.onMove(moves);
      view.set({ time: [50 * S, 350 * S] }, { by: 'code', run: 'wheel' });
      vi.advanceTimersByTime(100);
      view.set({ time: [100 * S, 200 * S] }, { by: 'code', run: 'wheel' });
      vi.advanceTimersByTime(149);
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
      vi.advanceTimersByTime(1);
      expect(moves.mock.calls.map(([move]) => move)).toEqual([
        { phase: 'start', by: 'code', state: before },
        { phase: 'end', by: 'code', state: view.get() },
      ]);
      expect(view.steps.canGoBack()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('ends a detached person wheel run once when the timeline mounts and keeps its undo step', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn();
      view.onMove(moves);
      view.set({ time: [50 * S, 350 * S] }, { by: 'person', run: 'wheel' });
      vi.advanceTimersByTime(100);
      view.set({ time: [100 * S, 200 * S] }, { by: 'person', run: 'wheel' });
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
      shown({ view });
      act(() => { vi.advanceTimersByTime(200); });
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
      expect(view.get().time).toEqual([100 * S, 200 * S]);
      back();
      expect(view.movingTime).toEqual(data.domain);
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['full time before rest', null, 100],
    ['full time after rest', null, 150],
    ['out-of-bounds time after rest', [-S, 425 * S], 150],
  ] as const)('discards a detached step for %s when the displayed time is unchanged', (_case, time, elapsed) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore();
      shown({ view }).unmount();
      view.set({ time }, { by: 'person', run: 'wheel' });
      vi.advanceTimersByTime(elapsed);
      shown({ view });
      expect(view.movingTime).toEqual(data.domain);
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it('collapses adjacent detached steps that clamp to the same time', () => {
    const view = new TimelineViewStore();
    shown({ view }).unmount();
    for (const time of [null, [-S, 425 * S], [100 * S, 200 * S]] as const) {
      view.set({ time }, { by: 'person' });
    }
    shown({ view });
    back();
    expect(view.movingTime).toEqual(data.domain);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  /** jsdom has no layout: clamps the timeline scroll box with its spacer and viewport heights. */
  function clampScroll() {
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')?.set;
    if (!scrollTop) throw new Error('Missing scrollTop setter');
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
      const height = this instanceof HTMLElement ? parseFloat(this.style.height) : NaN;
      const spacer = this.lastElementChild;
      const content = spacer instanceof HTMLElement ? parseFloat(spacer.style.height) : NaN;
      scrollTop.call(this, Number.isFinite(height + content) ? Math.min(top, Math.max(0, content - height)) : top);
    });
  }

  it('ends a detached wheel without a step when only the saved row changed', () => {
    clampScroll();
    const view = new TimelineViewStore({ topRowId: 'r2' }), moves = vi.fn();
    shown({ view, height: 24 }).unmount();
    expect(view.get().topRowId).toBe('r2');
    view.set({ time: null }, { by: 'person', run: 'wheel' });
    shown({ view, height: 120 });
    expect(view.get()).toEqual({ time: null, topRowId: 'r0', rowHeight: 24 });
    view.onMove(moves);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    back();
    expect(moves).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(tool('보기 되돌리기'), { key: 'z', code: 'KeyZ', ctrlKey: true })).toBe(true);
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['end']);
  });

  it('ends a run of reveals at unmount and counts its step toward thirty', () => {
    clampScroll();
    const view = new TimelineViewStore({ topRowId: 'r2' }), first = shown({ view, height: 24 });
    for (let step = 1; step <= 30; step++) act(() => { view.set({ time: [step * S, 424 * S] }, { by: 'person' }); });
    act(() => { view.set({ time: null }); });
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    first.unmount();
    shown({ view, height: 120 });
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    for (let step = 29; step >= 1; step--) { back(); expect(view.get().time).toEqual([step * S, 424 * S]); }
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('completes a reveal before the end listener of the wheel run it interrupts', () => {
    const view = new TimelineViewStore({ topRowId: 'r0' }), moves: string[] = [];
    shown({ view, height: 24 });
    view.onMove(({ phase, by, state }) => {
      moves.push(`${phase} ${by} ${state.topRowId ?? ''}`);
      if (phase === 'end' && by === 'person') view.set({ topRowId: 'r2' });
    });
    wheel();
    act(() => { expect(view.revealBar('b')).toBe(true); });
    expect(moves).toEqual(['start person r0', 'end person r0', 'start code r0', 'end code r0', 'start code r0', 'end code r2']);
    expect(view.get().topRowId).toBe('r2');
  });

  it('tells every listener all moves although one of them throws', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), moves = vi.fn();
    let failed = false;
    view.onMove(() => {
      if (failed) return;
      failed = true; view.set({ time: [30, 40] }); throw new Error('listener');
    });
    view.onMove(({ phase, by }) => { moves(`${phase} ${by}`); });
    try {
      view.set({ time: [10, 20] }, { by: 'person' });
      expect(moves.mock.calls.flat()).toEqual(['start person', 'end person', 'start code', 'end code']);
      expect(view.get().time).toEqual([30, 40]);
      expect(() => { vi.runOnlyPendingTimers(); }).toThrow('listener');
    } finally { vi.useRealTimers(); }
  });

  it.each(['person', 'code'] as const)('ignores a screen wheel turn by %s during a range drag', by => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(), moves = vi.fn();
    shown({ view, onRangeChange });
    view.onMove(moves);
    const before = view.get();
    fireEvent.pointerDown(canvas(), point(100));
    fireEvent.pointerMove(canvas(), point(200));
    view.set({ time: [50 * S, 350 * S], rowHeight: 12 }, { by, run: 'wheel' });
    flush();
    expect(view.get()).toEqual(before);
    expect(moves).not.toHaveBeenCalled();
    fireEvent.pointerMove(canvas(), point(250));
    fireEvent.pointerUp(canvas(), point(300));
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]);
  });

  it.each(['key', 'wheel'] as const)('FIX10 ends a limited %s run before bar navigation', input => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore({ time: [15 * S, 25 * S] }), moves = vi.fn();
      shown({ view, leastSpan: 10 * S });
      fireEvent.keyDown(region(), { key: 'ArrowRight' });
      const before = view.get(), key = { key: '=', code: 'Equal' };
      view.onMove(moves);
      if (input === 'key') fireEvent.keyDown(region(), key); else wheel();
      fireEvent.keyDown(region(), { key: 'End' });
      if (input === 'key') fireEvent.keyUp(region(), key); else act(() => { vi.advanceTimersByTime(150); });
      flush();
      expect(view.get().time).toEqual([65 * S, 75 * S]);
      expect.soft(moves.mock.calls.map(([move]) => move)).toEqual([
        { phase: 'start', by: 'person', state: before },
        { phase: 'end', by: 'person', state: before },
      ]);
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('FIX10 ends a reveal run when a hidden mount opens during the next reveal', () => {
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore({ time: [0, 45 * S] });
      const firstMount = shown({ view }), before = view.get();
      act(() => { expect(view.revealBar('b', { by: 'person' })).toBe(true); }); flush();
      const first = view.get();
      expect(first.time).not.toEqual(before.time);
      firstMount.unmount();
      const app = render(<div hidden>{tree({ view })}</div>);
      flush();
      app.rerender(<div>{tree({ view })}</div>);
      act(() => { expect(view.revealBar('c', { by: 'person' })).toBe(true); }); flush();
      back(); expect(view.get()).toEqual(first);
      back(); expect(view.get()).toEqual(before);
    } finally {
      box.restore();
    }
  });

  it('keeps separate steps for buttons and a single step for key repeats', () => {
    const view = new TimelineViewStore(); shown({ view });
    const before = view.get(); zoom();
    const first = view.get(); zoom();
    const second = view.get();
    const key = { key: '=', code: 'Equal' };
    fireEvent.keyDown(tool('확대'), key);
    fireEvent.keyDown(tool('확대'), { ...key, repeat: true });
    fireEvent.keyUp(tool('확대'), key);
    back(); expect(view.get()).toEqual(second);
    back(); expect(view.get()).toEqual(first);
    back(); expect(view.get()).toEqual(before);
  });

  it.each(['escape', 'blur', 'second button'])('cancels an axis drag by %s with no step', end => {
    const view = new TimelineViewStore(); shown({ view });
    const before = view.get();
    const axis = document.querySelector('canvas');
    if (!axis) throw new Error('Missing axis');
    fireEvent.pointerDown(axis, { ...point(100), buttons: 1 });
    fireEvent.pointerMove(axis, { ...point(150), buttons: 1 });
    flush(); expect(view.get().time).not.toEqual(before.time);
    if (end === 'escape') fireEvent.keyDown(region(), { key: 'Escape' });
    else if (end === 'blur') fireEvent.blur(window);
    else fireEvent.pointerMove(axis, { ...point(150), buttons: 3 });
    flush(); expect(view.get()).toEqual(before);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['set', 'escape', [50 * S, 250 * S]],
    ['set', 'release', [50 * S, 250 * S]],
    ['reveal', 'escape', [200 * S, 300 * S]],
    ['reveal', 'release', [200 * S, 300 * S]],
  ] as const)('cancels the view drag before code %s and leaves the later %s alone', (action, end, time) => {
    const view = new TimelineViewStore({ time: [0, 100 * S] }), moves = vi.fn();
    shown({ view });
    view.onMove(moves);
    const before = view.get(), axis = document.querySelector('canvas');
    if (!axis) throw new Error('Missing axis');
    fireEvent.pointerDown(axis, { ...point(100), buttons: 1 });
    fireEvent.pointerMove(axis, { ...point(150), buttons: 1 });
    flush();
    expect(view.get().time).not.toEqual(before.time);
    act(() => {
      if (action === 'set') view.set({ time });
      else expect(view.revealBar('c')).toBe(true);
    });
    if (end === 'escape') fireEvent.keyDown(region(), { key: 'Escape' });
    else fireEvent.pointerMove(axis, { ...point(170), buttons: 1 });
    fireEvent.pointerUp(axis, point(170));
    flush();
    const after = { ...before, time };
    expect(view.get()).toEqual(after);
    expect(moves.mock.calls.map(([move]) => move)).toEqual([
      { phase: 'start', by: 'person', state: before },
      { phase: 'end', by: 'person', state: before },
      { phase: 'start', by: 'code', state: before },
      { phase: 'end', by: 'code', state: after },
    ]);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it.each((['folded group', 'lower visible row', 'middle wafer row'] as const).flatMap(scenario =>
    [undefined, true].map(step => [scenario, step] as const),
  ))(
    'keeps the main reveal placement for a %s (step %s)', (scenario, step) => {
      const folded = scenario === 'folded group';
      const many = scenario === 'middle wafer row';
      const target = many ? 10 : 1;
      const chartRows = Array.from({ length: many || folded ? 20 : 3 }, (_, row) => ({
        id: `r${row}`, label: `Row ${row}`, ...(folded && row === 12 ? { group: 'g' } : {}),
      }));
      const row = folded ? 12 : target;
      const box = installTimelineScrollBox();
      try {
        const view = new TimelineViewStore({ topRowId: many ? 'r9' : 'r0' });
        shown({ view, height: HEADER_HEIGHT + 48, rows: {
          rows: chartRows, ...(folded ? { groups: [{ id: 'g', label: 'Group' }] } : {}),
          placements: new Map([['k', { bar: Uint32Array.of(0), row: Uint32Array.of(row) }]]),
        }, collapsedGroups: folded ? new Set(['g']) : undefined });
        const scroll = canvas().closest<HTMLElement>('.overflow-y-auto')!;
        const before = scroll.scrollTop;
        act(() => { expect(view.revealBar('a', { by: 'person', ...(step && { step }) })).toBe(true); }); flush();
        expect(scroll.scrollTop).toBe(folded ? 264 : before);
      } finally { box.restore(); }
    },
  );

  it.each([false, true])('reveals only the requested copy (folded: %s)', folded => {
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      shown({ view, height: HEADER_HEIGHT + 24, rows: {
        ...rows,
        rows: [...rows.rows.slice(0, 1), ...rows.rows.slice(1).map(row => ({ ...row, group: 'g' }))],
        groups: [{ id: 'g', label: 'Group' }],
      }, collapsedGroups: folded ? new Set(['g']) : undefined });
      const options = { by: 'person', step: true } as const;
      const before = view.get();
      expect(view.revealBar('b', { ...options, row: 'r1' })).toBe(false);
      expect(view.get()).toEqual(before);
      act(() => { expect(view.revealBar('b', { ...options, row: 'r2' })).toBe(true); });
      flush();
      expect(view.get().topRowId).toBe(folded ? 'group:g' : 'r2');
      back();
      expect(view.get()).toEqual(before);
    } finally { box.restore(); }
  });

  it('keeps discrete jumps through a timeOf view', () => {
    const primary = new TimelineViewStore({ time: [0, 45 * S] });
    function Shared() {
      const view = useTimelineView({ timeOf: primary });
      return tree({ view, rowHeader: <button type="button" onClick={() => view.revealBar(view.get().time?.[0] === 0 ? 'b' : 'c', { by: 'person', step: true })}>Jump</button> });
    }
    render(<Shared />);
    flush();
    const before = primary.get().time;
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));
    const first = primary.get().time;
    expect(first).not.toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));
    expect(primary.get().time).not.toEqual(first);
    back();
    expect(primary.get().time).toEqual(first);
    back();
    expect(primary.get().time).toEqual(before);
  });

  it('undoes each discrete person jump separately with Ctrl+Z', () => {
    const view = new TimelineViewStore({ time: [0, 45 * S] }); shown({ view });
    const before = view.get();
    const options = { by: 'person', step: true } as const;
    act(() => { expect(view.revealBar('b', options)).toBe(true); });
    const first = view.get();
    act(() => { expect(view.revealBar('c', options)).toBe(true); });
    expect(view.get().time).not.toEqual(first.time);
    const undo = () => fireEvent.keyDown(region(), { ctrlKey: true, code: 'KeyZ', key: 'z' });
    undo(); expect(view.get()).toEqual(first);
    undo(); expect(view.get()).toEqual(before);
  });

  it('stores a walking run as one step', () => {
    const view = new TimelineViewStore({ time: [0, 45 * S] }); shown({ view });
    const before = view.get();
    act(() => { expect(view.revealBar('b', { by: 'person' })).toBe(true); });
    act(() => { expect(view.revealBar('c', { by: 'person' })).toBe(true); });
    expect(view.get().time).not.toEqual(before.time);
    back(); expect(view.get()).toEqual(before);
  });

  it('separates person reveals on either side of bar navigation', () => {
    const view = new TimelineViewStore({ time: [20 * S, 30 * S] });
    shown({ view });
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    act(() => { expect(view.revealBar('c', { by: 'person' })).toBe(true); });
    expect(view.get().time).toEqual([245 * S, 255 * S]);
    fireEvent.keyDown(region(), { key: 'End' });
    expect(view.get().time).toEqual([65 * S, 75 * S]);
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    expect(view.get().time).toEqual([20 * S, 30 * S]);
    back(); expect(view.get().time).toEqual([65 * S, 75 * S]);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])('undoes with physical Z and %o', modifier => {
    const view = new TimelineViewStore();
    shown({ view });
    const before = view.get();
    zoom();
    expect(fireEvent.keyDown(region(), { code: 'KeyZ', key: 'ㅋ', ...modifier })).toBe(false);
    expect(view.get()).toEqual(before);
    expect(fireEvent.keyDown(region(), { code: 'KeyZ', key: 'z', ...modifier })).toBe(true);
  });

  it.each([
    { shiftKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }, { metaKey: true },
  ])('leaves Ctrl+Z with %o alone', extra => {
    const view = new TimelineViewStore();
    shown({ view }); zoom();
    const after = view.get();
    expect(fireEvent.keyDown(region(), { ctrlKey: true, code: 'KeyZ', key: 'z', ...extra })).toBe(true);
    expect(view.get()).toEqual(after);
  });

  it('leaves Ctrl+Z to an input', () => {
    const view = new TimelineViewStore();
    shown({ view, description: <input aria-label="Edit caption" /> });
    zoom();
    const after = view.get(), key = { ctrlKey: true, code: 'KeyZ', key: 'z' };
    const input = screen.getByRole('textbox', { name: 'Edit caption' });
    input.focus();
    expect(fireEvent.keyDown(input, key)).toBe(true);
    expect(view.get()).toEqual(after);
  });

  it.each(['dialog', 'alertdialog', 'menu', 'listbox', 'toolbar'] as const)('scopes Ctrl+Z when focus is in the %s', owner => {
    const view = new TimelineViewStore(), inToolbar = owner === 'toolbar';
    shown({
      view,
      description: inToolbar ? undefined : (
        <span role={owner} data-state="open"><button type="button">Overlay action</button></span>
      ),
    });
    const before = view.get();
    zoom();
    const after = view.get();
    const target = inToolbar ? tool('보기 되돌리기') : screen.getByRole('button', { name: 'Overlay action' });
    target.focus();
    expect(fireEvent.keyDown(target, { ctrlKey: true, code: 'KeyZ', key: 'z' })).toBe(!inToolbar);
    expect(view.get()).toEqual(inToolbar ? before : after);
  });

  it('handles Ctrl+Z from the toolbar when a dialog contains the timeline', () => {
    const view = new TimelineViewStore();
    render(<div role="dialog" aria-label="Timeline details">{tree({ view })}</div>);
    flush();
    const before = view.get();
    zoom();
    const target = tool('보기 되돌리기');
    target.focus();
    expect(fireEvent.keyDown(target, { ctrlKey: true, code: 'KeyZ', key: 'z' })).toBe(false);
    expect(view.get()).toEqual(before);
  });

  it('leaves Ctrl+Z alone during a drag', () => {
    const view = new TimelineViewStore();
    shown({ view }); zoom();
    const after = view.get(), key = { ctrlKey: true, code: 'KeyZ', key: 'z' };
    fireEvent.pointerDown(canvas(), { ...point(100), buttons: 1 });
    expect(fireEvent.keyDown(region(), key)).toBe(true);
    expect(view.get()).toEqual(after);
  });

  it('undoes the view before a later analysis selection can receive Ctrl+Z', () => {
    const view = new TimelineViewStore(), selectBack = vi.fn();
    shown({ view });
    const before = view.get();
    zoom();
    const onWindow = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && !event.repeat && !event.isComposing && !event.shiftKey && !event.altKey
        && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') selectBack();
    };
    window.addEventListener('keydown', onWindow);
    try {
      const key = { ctrlKey: true, code: 'KeyZ', key: 'z' };
      expect(fireEvent.keyDown(region(), key)).toBe(false);
      expect(view.get()).toEqual(before);
      expect(selectBack).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(region(), key)).toBe(true);
      expect(selectBack).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', onWindow);
    }
  });

  it('undoes a reveal run to its first visible bar before an intervening scroll', () => {
    const view = new TimelineViewStore();
    const oneRowPerBar = { ...rows, placements: new Map([['k', { bar: Uint32Array.of(0, 1, 2), row: Uint32Array.of(0, 2, 1) }]]) };
    shown({ view, rows: oneRowPerBar, height: 24 });
    const before = view.get(), scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    expect(view.get()).toEqual(before);
    scroll.scrollTop = 24; fireEvent.scroll(scroll); flush();
    act(() => { expect(view.revealBar('b', { by: 'person' })).toBe(true); });
    expect(view.get().topRowId).toBe('r2');
    back();
    expect(view.get()).toEqual(before);
  });

  it('withdraws a reveal step on return and restores it when the run moves away again', () => {
    const view = new TimelineViewStore();
    shown({ view, height: 24 });
    const before = view.get();
    const reveal = (id: string) => act(() => { expect(view.revealBar(id, { by: 'person' })).toBe(true); });
    reveal('c');
    expect(view.get().topRowId).toBe('r1');
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
    reveal('a');
    expect(view.get()).toEqual(before);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    reveal('c');
    back();
    expect(view.get()).toEqual(before);
  });

  it('keeps all thirty earlier steps when an open reveal run returns to its origin', () => {
    const view = new TimelineViewStore();
    shown({ view, height: 24 });
    const before = Array.from({ length: 30 }, (_, index) => {
      const state = view.get();
      act(() => { view.set({ time: [0, (index % 2 === 0 ? 400 : 424) * S] }, { by: 'person' }); });
      return state;
    });
    const origin = view.get();
    act(() => { expect(view.revealBar('c', { by: 'person' })).toBe(true); });
    expect(view.get().topRowId).toBe('r1');
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    expect(view.get()).toEqual(origin);
    for (const state of before.reverse()) {
      back();
      expect(view.get()).toEqual(state);
    }
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('tells both listeners the same move order when the first sets the view on start', () => {
    const view = new TimelineViewStore(), first = vi.fn(), second = vi.fn();
    shown({ view });
    const before = view.get(), time = [50 * S, 250 * S] as const;
    let currentAtStart: ReturnType<typeof view.get> | undefined;
    view.onMove(move => {
      first(move);
      if (move.phase === 'start' && move.by === 'person') {
        currentAtStart = view.get();
        view.set({ time });
      }
    });
    view.onMove(second);
    zoom();
    const [start, end, codeStart, codeEnd] = second.mock.calls.map(([move]) => move);
    expect(first.mock.calls).toEqual(second.mock.calls);
    expect(second).toHaveBeenCalledTimes(4);
    expect(start).toEqual({ phase: 'start', by: 'person', state: before });
    expect(end).toMatchObject({ phase: 'end', by: 'person' });
    expect(end.state.time[1] - end.state.time[0]).toBeCloseTo(339200);
    expect(currentAtStart).toEqual(end.state);
    expect(codeStart).toEqual({ phase: 'start', by: 'code', state: end.state });
    expect(codeEnd).toEqual({ phase: 'end', by: 'code', state: { ...before, time } });
    expect(view.get()).toEqual(codeEnd.state);
  });

  it.each(['height step after zoom', 'code changes rows after zoom'] as const)('undoes time independently with %s', order => {
    const view = new TimelineViewStore(); shown({ view, height: 24 });
    const before = view.get();
    if (order === 'code changes rows after zoom') fireEvent.click(tool('행 높게'));
    zoom();
    const zoomed = view.get();
    if (order === 'height step after zoom') {
      fireEvent.click(tool('행 높게'));
      expect(view.get().rowHeight).not.toEqual(zoomed.rowHeight);
      back();
      expect(view.get()).toEqual(zoomed);
      act(() => { view.set({ topRowId: 'r1' }); });
    } else {
      act(() => { view.set({ rowHeight: 32, topRowId: 'r1' }); });
    }
    const current = view.get();
    expect(current.topRowId).toBe('r1');
    back();
    expect(view.get()).toEqual({ ...current, time: before.time });
  });

  it('restores the row height and top together after scrolling', () => {
    const view = new TimelineViewStore(); shown({ view, height: 24 });
    const before = view.get(), scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    fireEvent.click(tool('행 높게'));
    scroll.scrollTop = 32; fireEvent.scroll(scroll); flush();
    expect(view.get().topRowId).toBe('r1');
    back();
    expect(view.get()).toEqual(before);
  });

  it.each([false, true])('keeps the partial top row when undoing a height wheel (after zoom: %s)', zoomFirst => {
    const view = new TimelineViewStore(); shown({ view, height: 24 });
    const scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    if (zoomFirst) zoom();
    scroll.scrollTop = 30; fireEvent.scroll(scroll); flush();
    const before = view.get();
    expect(before).toMatchObject({ topRowId: 'r1', rowHeight: 24 });
    fireEvent.wheel(canvas(), { ctrlKey: true, shiftKey: true, deltaY: -100, clientX: 350, clientY: 0 });
    flush();
    expect(view.get().rowHeight).not.toBe(before.rowHeight);
    expect(view.get().topRowId).toBe(before.topRowId);
    back();
    expect(view.get()).toEqual(before);
    expect(scroll.scrollTop).toBeCloseTo(30);
  });

  it('preserves native row scroll during a wheel zoom run', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(); shown({ view, height: 24 });
      const before = view.get(), scroll = canvas().parentElement?.parentElement;
      if (!scroll) throw new Error('Missing scroll box');
      wheel();
      scroll.scrollTop = 24; fireEvent.scroll(scroll); flush();
      act(() => { vi.advanceTimersByTime(150); });
      expect(view.get().topRowId).toBe('r1');
      back();
      expect(view.get()).toEqual({ ...before, topRowId: 'r1' });
    } finally { vi.useRealTimers(); }
  });

  it('skips a time step already restored by code', () => {
    const view = new TimelineViewStore(); shown({ view });
    zoom();
    const first = view.get();
    zoom();
    act(() => { view.set({ time: first.time }); });
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
    back();
    expect(view.get().time).toBeNull();
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('undoes height and keeps its current vertical place when the saved row disappears', () => {
    const view = new TimelineViewStore({ topRowId: 'r1' });
    const { rerender } = shown({ view, height: 24 });
    fireEvent.click(tool('행 높게'));
    rerender(tree({ view, height: 24, rows: { ...rows, rows: [{ id: 'r0', label: 'Row 0' }, { id: 'new', label: 'New' }, { id: 'r2', label: 'Row 2' }] } }));
    const scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    const height = view.get().rowHeight;
    if (typeof height !== 'number') throw new Error('Missing row height');
    scroll.scrollTop = 60; fireEvent.scroll(scroll); flush();
    back();
    expect(view.get()).toMatchObject({ rowHeight: 24, topRowId: 'r2' });
    expect(scroll.scrollTop).toBeCloseTo(60 * 24 / height);
  });

  it('makes no step for scrolling or a vertical-only plot drag', () => {
    const view = new TimelineViewStore(); shown({ view, height: 24 });
    const scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    scroll.scrollTop = 24; fireEvent.scroll(scroll); flush();
    const down = { ...point(100), buttons: 1, shiftKey: true };
    fireEvent.pointerDown(canvas(), down);
    fireEvent.pointerMove(canvas(), { ...down, clientY: 55 });
    fireEvent.pointerUp(canvas(), { ...down, clientY: 55, buttons: 0 });
    expect(view.get().time).toBeNull();
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('restores both parts after a both.zoom wheel run', () => {
    const view = new TimelineViewStore(); shown({ view, gestureOf: event => event.type === 'wheel' ? 'both.zoom' : undefined });
    const before = view.get();
    wheel(); flush();
    expect(view.get().time).not.toEqual(before.time);
    expect(view.get().rowHeight).not.toEqual(before.rowHeight);
    back();
    expect(view.get()).toEqual(before);
  });

  it('clamps a saved time to the smaller domain of the same query', () => {
    const view = new TimelineViewStore({ time: [20 * S, 300 * S] });
    const { rerender } = shown({ view });
    act(() => { view.set({ time: [80 * S, 130 * S] }, { by: 'person' }); });
    rerender(tree({ view, data: { ...data, domain: [0, 250 * S] } }));
    back();
    expect(view.movingTime).toEqual([0, 250 * S]);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the original wheel range through a temporary domain shrink', () => {
    const time = [20 * S, 300 * S] as const;
    const view = new TimelineViewStore({ time });
    const { rerender } = shown({ view });
    wheel();
    rerender(tree({ view, data: { ...data, domain: [0, 250 * S] } }));
    act(() => { view.set({ time: [80 * S, 130 * S] }, { by: 'person', run: 'wheel' }); });
    act(() => { view.end('wheel'); });
    rerender(tree({ view }));
    back();
    expect(view.movingTime).toEqual(time);
  });

  it.each(['immediate undo', 'zoom then rest'] as const)('keeps a wheel started before either sharing timeline mounts: %s', follow => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const lot = new TimelineViewStore(), wafer = lot.share();
      const time = [50 * S, 250 * S] as const;
      lot.set({ time }, { by: 'person', run: 'wheel' });
      shown({ view: wafer });
      if (follow === 'immediate undo') {
        expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
      } else {
        zoom();
        act(() => { vi.advanceTimersByTime(150); });
        back();
        expect(wafer.get().time).toEqual(time);
      }
      back();
      expect(wafer.get().time).toBeNull();
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it('keeps time and height turns in one wheel before mounting', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), moves = vi.fn();
      view.onMove(moves);
      view.set({ time: [50 * S, 250 * S] }, { by: 'person', run: 'wheel' });
      view.set({ rowHeight: 32 }, { by: 'person', run: 'wheel' });
      shown({ view });
      act(() => { vi.advanceTimersByTime(150); });
      expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
      back();
      expect(view.get()).toMatchObject({ time: null, rowHeight: 24 });
      expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally { vi.useRealTimers(); }
  });

  it('never ends a hidden rows wheel with the replacement query state', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const lot = new TimelineViewStore(), wafer = lot.share();
      const app = shown({ view: lot }), moves = vi.fn();
      wafer.onMove(moves);
      act(() => { wafer.set({ rowHeight: 32 }, { by: 'person', run: 'wheel' }); });
      app.rerender(tree({ view: lot, data: { ...data, revision: 'new query' } }));
      act(() => { vi.advanceTimersByTime(150); });
      expect(wafer.get().rowHeight).toBe(24);
      expect(moves.mock.calls.filter(([move]) => move.phase === 'end')).toEqual([]);
      expect(moves).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each(['gone', 'present', 'already at the top'] as const)('resolves the saved top row after a hidden undo when %s', saved => {
    const lot = new TimelineViewStore({ rowHeight: 24, topRowId: 'r1' });
    const wafer = lot.share();
    const app = shown({ view: lot, height: 24 });
    const scroll = () => {
      const box = canvas().parentElement?.parentElement;
      if (!box) throw new Error('Missing scroll box');
      return box;
    };
    expect(lot.get().topRowId).toBe('r1');
    act(() => { lot.set({ time: [50 * S, 250 * S], rowHeight: 32 }, { by: 'person' }); });
    scroll().scrollTop = saved === 'already at the top' ? 40 : 72;
    fireEvent.scroll(scroll()); flush();
    expect(lot.get().topRowId).toBe(saved === 'already at the top' ? 'r1' : 'r2');
    app.rerender(tree({ view: wafer, height: 24 })); flush();
    back();
    expect(lot.get().rowHeight).toBe(24);
    const remaining = saved === 'gone'
      ? { placements: new Map(), rows: [...rows.rows.filter(row => row.id !== 'r1'), { id: 'r3', label: 'Row 3' }] }
      : rows;
    app.rerender(tree({ view: lot, height: 24, rows: remaining })); flush();
    expect(lot.get().topRowId).toBe(saved === 'gone' ? 'r2' : 'r1');
    expect(scroll().scrollTop).toBeCloseTo(saved === 'present' ? 24 : 30);
  });

  it.each(['wheel', 'drag'] as const)('finishes a %s once when switching sharing views', gesture => {
    const lot = new TimelineViewStore({ time: [100 * S, 200 * S] });
    const wafer = lot.share({ rowHeight: 40 });
    const first = shown({ view: lot }), moves = vi.fn();
    lot.onMove(moves);
    if (gesture === 'wheel') {
      lot.set({ time: [120 * S, 180 * S] }, { by: 'person', run: 'wheel' });
    } else {
      const down = { ...point(212), shiftKey: true, buttons: 1 };
      fireEvent.pointerDown(canvas(), down);
      fireEvent.pointerMove(canvas(), { ...down, clientX: down.clientX - 42 });
    }
    first.unmount();
    shown({ view: wafer });
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
    back();
    expect(wafer.get()).toMatchObject({ time: [100 * S, 200 * S], rowHeight: 40 });
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('cancels a draft with Escape on a sharing timeline with time marks', () => {
    const time = [100 * S, 200 * S] as const;
    const lot = new TimelineViewStore({ time }), wafer = lot.share();
    shown({ view: wafer, timeMark: true });
    const down = { ...point(212), shiftKey: true, buttons: 1 };
    fireEvent.pointerDown(canvas(), down);
    fireEvent.pointerMove(canvas(), { ...down, clientX: down.clientX - 42 });
    expect(wafer.get().time).not.toEqual(time);
    expect(fireEvent.keyDown(region(), { key: 'Escape', code: 'Escape' })).toBe(false);
    expect(wafer.get().time).toEqual(time);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('routes time from the detached sharer and gives an earlier mounted timeline its own view', () => {
    const lot = new TimelineViewStore({ rowHeight: 10 });
    const wafer = lot.share({ rowHeight: 40 });
    const first = shown({ view: lot });
    const old = region();
    const firstTime = [50 * S, 250 * S] as const;
    act(() => { wafer.set({ time: firstTime }); }); flush();
    expect(lot.get().time).toEqual(firstTime);
    shown({ view: wafer, ariaLabel: 'Wafer' });
    const secondTime = [75 * S, 200 * S] as const;
    act(() => { lot.set({ time: secondTime }); }); flush();
    expect(wafer.get().time).toEqual(secondTime);
    const axis = old.querySelector('canvas');
    const axisLog = axis && logs.get(axis);
    if (!axisLog) throw new Error('Missing earlier timeline axis');
    const lastPaint = axisLog.map(([op]) => op).lastIndexOf('clearRect');
    const ticks = axisLog.slice(lastPaint).filter(([op]) => op === 'fillText');
    expect(ticks.length).toBeGreaterThan(0);
    axisLog.length = 0;
    fireEvent.click(within(old).getByRole('button', { name: '확대' })); flush();
    const zoomedTicks = axisLog.filter(([op]) => op === 'fillText');
    expect(zoomedTicks.length).toBeGreaterThan(0);
    expect(zoomedTicks).not.toEqual(ticks);
    expect(wafer.get().time).toEqual(secondTime);
    expect(lot.get()).toMatchObject({ time: secondTime, rowHeight: 10 });
    first.unmount();
  });

  it('undoes the time of a detached mixed set and remembers its rows', () => {
    const lot = new TimelineViewStore({ rowHeight: 10 });
    const wafer = lot.share({ rowHeight: 40 });
    const mounted = shown({ view: lot });
    act(() => { wafer.set({ time: [50 * S, 250 * S], rowHeight: 32 }, { by: 'person' }); });
    expect(lot.get()).toMatchObject({ time: [50 * S, 250 * S], rowHeight: 10 });
    expect(wafer.get().rowHeight).toBe(32);
    back();
    expect(lot.get().time).toBeNull();
    expect(wafer.get().rowHeight).toBe(32);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    mounted.rerender(tree({ view: wafer })); flush();
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    expect(wafer.get()).toMatchObject({ time: null, rowHeight: 32 });
  });

  it('undoes the mounted zoom button before the detached wheel time', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const lot = new TimelineViewStore({ rowHeight: 10 });
      const wafer = lot.share({ rowHeight: 40 });
      shown({ view: lot });
      const wheelTime = [50 * S, 250 * S] as const;
      act(() => { wafer.set({ time: wheelTime, rowHeight: 32 }, { by: 'person', run: 'wheel' }); });
      expect(lot.get().time).toEqual(wheelTime);
      zoom();
      expect(lot.get().time).not.toEqual(wheelTime);
      act(() => { vi.advanceTimersByTime(150); });
      back();
      expect(lot.get().time).toEqual(wheelTime);
      back();
      expect(lot.get().time).toBeNull();
      expect(wafer.get().rowHeight).toBe(32);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the partial top row on time-only undo', () => {
    const view = new TimelineViewStore(); shown({ view, height: 65 });
    const scroll = canvas().parentElement?.parentElement;
    if (!scroll) throw new Error('Missing scroll box');
    scroll.scrollTop = 7; fireEvent.scroll(scroll); flush();
    zoom(); back();
    expect(scroll.scrollTop).toBe(7);
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps an empty undo button focused and makes no step at a limit', () => {
    const view = new TimelineViewStore(), moves = vi.fn();
    shown({ view }); fireEvent.click(tool('축소'));
    const undo = tool('보기 되돌리기');
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    expect(undo).not.toHaveAttribute('title');
    expect(undo).toHaveAccessibleDescription('되돌릴 확대나 이동이 없습니다');
    act(() => { undo.focus(); });
    view.onMove(moves);
    expect(fireEvent.keyDown(undo, { key: 'Z', code: 'KeyZ', shiftKey: true })).toBe(true);
    expect(moves).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(undo);
  });

  it('starts a new step after undo and clears it on another revision', () => {
    const view = new TimelineViewStore(), { rerender } = shown({ view });
    const before = view.get();
    zoom(); back(); zoom();
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
    back();
    expect(view.get()).toEqual(before);
    zoom();
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'false');
    rerender(tree({ view, data: { ...data, revision: 'two' } }));
    expect(tool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  });

  it('leaves a handled undo key with a descendant control and honors it on the toolbar', () => {
    const view = new TimelineViewStore(), handled = vi.fn();
    shown({ view, description: <button type="button" onKeyDown={event => { event.preventDefault(); handled(); }}>Own shortcut</button> });
    const before = view.get(), key = { key: 'z', code: 'KeyZ', ctrlKey: true };
    zoom();
    const zoomed = view.get();
    const control = tool('Own shortcut');
    act(() => { control.focus(); });
    fireEvent.keyDown(control, key);
    expect(handled).toHaveBeenCalledOnce();
    expect(view.get()).toEqual(zoomed);
    const undo = tool('보기 되돌리기');
    act(() => { undo.focus(); });
    expect(fireEvent.keyDown(undo, key)).toBe(false);
    expect(view.get()).toEqual(before);
  });

  it('fits the bar on double click and undoes the fit', () => {
    const view = new TimelineViewStore(); shown({ view });
    const before = view.get();
    fireEvent.doubleClick(canvas(), point(20));
    expect(view.get().time).toEqual([8500, 41500]);
    back(); expect(view.get()).toEqual(before);
  });
});

const zoomTool = (name: string) => screen.getByRole('button', { name });
const undo = () => fireEvent.click(zoomTool('보기 되돌리기'));

it('lets a click-only plot override pass the wheel through while keeping bar selection', () => {
  const view = new TimelineViewStore(), onSelectBar = vi.fn(), moves = vi.fn();
  shown({ view, onSelectBar, gestureOf: (_, part) => part === 'plot' ? 'press' : undefined });
  view.onMove(moves);
  const before = view.get();
  expect(fireEvent.wheel(canvas(), { deltaY: 100, ...point(20) })).toBe(true);
  expect(moves).not.toHaveBeenCalled();
  expect(view.get()).toEqual(before);
  click(20);
  expect(onSelectBar).toHaveBeenCalledExactlyOnceWith('a');
});

it.each([
  ['확대', ['+']],
  ['축소', ['−']],
  ['전체 시간', []],
  ['행 높게', ['Shift', '↑']],
  ['행 낮게', ['Shift', '↓']],
  ['모든 행 보기', []],
  ['보기 되돌리기', ['Ctrl', 'Z']],
] as const)('shows the name and assigned keys in the %s name tag', (name, keys) => {
  shown();
  fireEvent.click(zoomTool('확대'));
  const button = zoomTool(name);
  expect(button).not.toHaveAttribute('title');
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  const tag = screen.getByText(name, { exact: true }).closest('[role="tooltip"]');
  expect(tag).toBeVisible();
  expect([...(tag?.querySelectorAll('kbd') ?? [])].map(key => key.textContent)).toEqual(keys);
});

it('shows the table toggle name as its native title', () => {
  shown();
  fireEvent.click(zoomTool('확대'));
  expect(zoomTool('표로 보기')).toHaveAttribute('title', '표로 보기');
});

it.each([
  ['ko', '조작 방법', [
    'Ctrl+휠: 시간 확대·축소', 'Ctrl+Shift+휠: 행 높이',
    '시간 축 끌기: 시간 확대·축소', '행 이름 끌기: 행 높이',
    'Shift+←→: 구간 끝 이동', 'Esc: 끌기 취소 또는 막대 선택 해제',
  ]],
  ['en', 'How to interact', [
    'Ctrl+Wheel: Zoom time', 'Ctrl+Shift+Wheel: Row height',
    'Drag time axis: Zoom time', 'Drag row names: Row height',
    'Shift+←→: Move range end', 'Esc: Cancel drag or clear bar selection',
  ]],
] as const)('gives the longer help bindings separate lines in %s on Windows', (lang, label, lines) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const previous = localStorage.getItem('platform:lang');
  localStorage.setItem('platform:lang', lang);
  try {
    shown();
    fireEvent.click(zoomTool(label));
    const content = document.querySelector('[data-fill-tip]');
    if (!content) throw new Error('Missing help tooltip');
    expect([...content.querySelectorAll('p')].map(line => line.textContent)).toEqual(expect.arrayContaining([...lines]));
  } finally {
    if (previous === null) localStorage.removeItem('platform:lang');
    else localStorage.setItem('platform:lang', previous);
  }
});

it('scrolls a long timeline help with the keys of its button and leaves the plot where it is', async () => {
  const view = new TimelineViewStore({ time: [20 * S, 300 * S] }); shown({ view });
  const before = view.get();
  const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
  const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
  try {
    const trigger = zoomTool('조작 방법');
    act(() => trigger.focus());
    await screen.findByRole('tooltip');
    fireEvent.keyDown(trigger, { key: 'End' });
    expect(document.querySelector('[data-scrolled-by-button]')!.scrollTop).toBe(280);
    expect(trigger).toHaveFocus();
    expect(view.get()).toEqual(before);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  } finally {
    scrollSpy.mockRestore();
    clientSpy.mockRestore();
  }
});

it.each(['plot', 'axis', 'names'])('makes one view step when releasing a drag on %s', part => {
  const view = new TimelineViewStore({ time: [20 * S, 300 * S] }); shown({ view });
  const before = view.get();
  const surface = part === 'axis' ? document.querySelector('canvas') : canvas();
  if (!surface) throw new Error('Missing axis');
  const down = { ...point(100), ...(part === 'names' && { clientX: 40 }), shiftKey: part === 'plot', buttons: 1 };
  const move = { ...down, clientX: down.clientX + 30, clientY: down.clientY + 25 };
  fireEvent.pointerDown(surface, down);
  fireEvent.pointerMove(surface, move);
  fireEvent.pointerMove(surface, { ...move, clientX: move.clientX + 10 });
  flush(); expect(view.get()).not.toEqual(before);
  expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.pointerUp(surface, { ...move, buttons: 0 });
  undo(); expect(view.get()).toEqual(before);
  expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
});

it.each([
  ['ko', '조작 방법', '전체 기간 띠', '빈 곳을 눌러'],
  ['en', 'How to interact', 'Full-period strip', 'Click the track'],
] as const)('names the full-period strip consistently in %s', (lang, label, name, mouse) => {
  const previous = localStorage.getItem('platform:lang');
  localStorage.setItem('platform:lang', lang);
  try {
    shown({ overview: true });
    const slider = screen.getByRole('slider');
    expect(slider).toHaveAccessibleName(expect.stringContaining(name));
    expect(slider).toHaveAccessibleDescription(expect.stringContaining(name));
    fireEvent.click(zoomTool(label));
    const help = document.querySelector('[data-fill-tip]');
    expect(help).toBeInTheDocument();
    expect([...help!.querySelectorAll('p')].some(line => line.textContent?.includes(name) && line.textContent.includes(mouse))).toBe(true);
  } finally {
    if (previous === null) localStorage.removeItem('platform:lang');
    else localStorage.setItem('platform:lang', previous);
  }
});

it('keeps the scrolled top row on time undo, with no extra step from the scroll', () => {
  const view = new TimelineViewStore(); shown({ view, height: 65 });
  const scroll = canvas().parentElement?.parentElement;
  if (!scroll) throw new Error('Missing scroll box');
  scroll.scrollTop = 24; fireEvent.scroll(scroll); flush();
  fireEvent.click(zoomTool('확대'));
  scroll.scrollTop = 0; fireEvent.scroll(scroll); flush();
  undo(); expect(view.get().topRowId).toBe('r0');
  expect(scroll.scrollTop).toBe(0);
  expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
});

it('keeps history through regrouping and leaves scroll where it is if the old row is gone', () => {
  const view = new TimelineViewStore({ topRowId: 'r1' }); const { rerender } = shown({ view, height: 65 });
  fireEvent.click(zoomTool('확대'));
  rerender(tree({ view, height: 65, rows: { ...rows, rows: [{ id: 'r0', label: 'Row 0' }, { id: 'new', label: 'New' }, { id: 'r2', label: 'Row 2' }] } }));
  const scroll = canvas().parentElement?.parentElement;
  if (!scroll) throw new Error('Missing scroll box');
  scroll.scrollTop = 30; fireEvent.scroll(scroll); flush();
  undo(); expect(scroll.scrollTop).toBe(30);
  expect(view.get().time).toBeNull();
  expect(view.movingTime).toEqual([0, 424 * S]);
});

it.each(['선택 구간 확대', '전체 시간', '모든 행 보기'])('records %s as one move', name => {
  const view = new TimelineViewStore({ time: [0, 100 * S] });
  shown({ view, range: [10 * S, 40 * S], height: 80 });
  const before = view.get();
  fireEvent.click(zoomTool(name));
  expect(view.get()).not.toEqual(before);
  undo(); expect(view.get()).toEqual(before);
  expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
});

it('fits a selected bar on the second Enter', () => {
  const view = new TimelineViewStore(); shown({ view });
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  fireEvent.keyDown(region(), { key: 'Enter' });
  expect(view.get().time).toBeNull();
  expect(view.movingTime).toEqual([0, 424 * S]);
  fireEvent.keyDown(region(), { key: 'Enter' });
  expect(view.get().time).toEqual([8500, 41500]);
});

it('commits no React renders during moved wheel frames with undo already available', () => {
  const commits = vi.fn(), view = new TimelineViewStore();
  render(<Profiler id="timeline" onRender={commits}>{tree({ view })}</Profiler>); flush();
  fireEvent.click(zoomTool('확대')); flush();
  commits.mockClear();
  for (let turn = 0; turn < 4; turn++) {
    fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -100, clientX: 350, clientY: 12 }); flush();
  }
  expect(commits).not.toHaveBeenCalled();
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('overview'), label: { ko: '분석', en: 'Analysis' }, icon: Gauge, space: spaceId('mars') }],
  menus: [testMenu({ id: 'first', path: '/mars/first' }), testMenu({ id: 'second', path: '/mars/second', primary: false })],
});
const session = testSession(['platform:view']);
const settleHost = (run = () => {}) => act(async () => {
  run();
  for (let i = 0; i < 6; i++) await new Promise(done => setTimeout(done, 0));
});

describe('hosted timeline', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
    window.history.replaceState(null, '', '/mars/first?v=1');
  });
  afterEach(() => { window.history.replaceState(null, '', '/'); });

  it('restores the view and undo steps after switching away from the main tab', async () => {
    let activate: ((id: string, path: string) => void) | undefined;
    let mounted: ReturnType<typeof useTimelineView> | undefined;
    function Chart() {
      const view = useTimelineView({ tabKey: 'bars' });
      useLayoutEffect(() => { mounted = view; }, [view]);
      return <Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} view={view} />;
    }
    function Host() {
      const tabs = useMainTabOptional(), { route } = useHostPlatform();
      useLayoutEffect(() => {
        activate = tabs ? (id, path) => { tabs.activate(id, path, []); } : undefined;
      }, [tabs]);
      return route?.menu.id === 'first' ? <Chart /> : null;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Host /></PlatformProvider></I18nProvider>);
    await settleHost(); flush();
    const before = mounted?.get();
    fireEvent.click(zoomTool('확대')); flush();
    const zoomed = mounted?.get();
    await settleHost(() => activate?.('b', '/mars/second?v=1'));
    expect(screen.queryByRole('region', { name: 'Bars' })).toBeNull();
    await settleHost(() => activate?.('a', '/mars/first?v=1')); flush();
    expect(mounted?.get()).toEqual(zoomed);
    undo(); expect(mounted?.get()).toEqual(before);
  });

  it('still clicks and never draws a range when plain drag is disabled by a live preference', async () => {
    const onSelectBar = vi.fn(), onRangeChange = vi.fn();
    function Host() {
      const controller = usePreferenceController();
      return <>
        <button type="button" onClick={() => controller?.set('chartKeys', { v: 1, set: 'letters', own: { 'range.pick': null } })}>Letter keys</button>
        <Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} onSelectBar={onSelectBar} onRangeChange={onRangeChange} />
      </>;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} serverPreferences><Host /></PlatformProvider></I18nProvider>);
    await settleHost(); flush();
    const mounted = canvas();
    fireEvent.click(zoomTool('Letter keys')); await settleHost(); flush();
    expect(canvas()).toBe(mounted);
    expect(region()).toHaveAccessibleDescription(expect.stringContaining('X 누른 채 휠'));
    drag(20, 25); expect(onRangeChange).not.toHaveBeenCalled();
    expect(onSelectBar).not.toHaveBeenCalled();
    click(20); expect(onSelectBar).toHaveBeenCalledExactlyOnceWith('a');
  });
});

it('runs only one of a key and a wheel that share a held letter', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/mars/first?v=1');
  const view = new TimelineViewStore();
  const values = { chartKeys: { v: 1, set: 'letters', own: { 'view.all': 'KeyZ' } } };
  const adapter = testAdapter({
    session: () => session,
    readPreferences: async () => ({ outcome: 'ok', data: { values, importedAt: '2026-11-01T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' }),
  });
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} serverPreferences><Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} view={view} /></PlatformProvider></I18nProvider>);
  await settleHost(); flush();
  const whole = view.get();
  fireEvent.click(zoomTool('확대')); flush();
  act(() => { region().focus(); });
  fireEvent.keyDown(region(), { key: 'z', code: 'KeyZ' }); flush();
  expect(view.get()).toEqual(whole);
  fireEvent.wheel(canvas(), { deltaY: -100, clientX: 350, clientY: 12 }); flush();
  expect(view.get()).toEqual(whole);
  window.history.replaceState(null, '', '/');
});

describe('Escape asked for by the host', () => {
  it('gives a drag back wherever the focus is, and says that it did', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(); shown({ view, onRangeChange });
    expect(view.escape()).toBe(false);
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60));
    let ended = false; act(() => { ended = view.escape(); });
    expect(ended).toBe(true); expect(onRangeChange).toHaveBeenLastCalledWith(null);
    expect(view.escape()).toBe(false);
  });
  it('clears the chosen bar and the keyboard place only while the timeline has the focus', () => {
    const view = new TimelineViewStore(), onSelectBar = vi.fn(); shown({ view, onSelectBar }); click(60); act(() => { region().blur(); });
    expect(view.escape()).toBe(false); expect(summary()).toContain('Row 0, Row 2');
    act(() => { region().focus(); });
    let ended = false; act(() => { ended = view.escape(); });
    expect(ended).toBe(true); expect(onSelectBar).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(screen.getByRole('status').textContent).not.toBe('');
    act(() => { ended = view.escape(); }); expect(ended).toBe(true); expect(screen.getByRole('status').textContent).toBe('');
  });
  it('has nothing to end once the timeline is gone', () => {
    const view = new TimelineViewStore(), { unmount } = shown({ view }); click(60); act(() => { region().focus(); });
    unmount(); expect(view.escape()).toBe(false);
  });
  it('counts the focus on a control inside the timeline, whose own key handling stays as it is', () => {
    const view = new TimelineViewStore(); shown({ view });
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    act(() => { zoomTool('확대').focus(); });
    fireEvent.keyDown(zoomTool('확대'), { key: 'Escape' }); expect(screen.getByRole('status').textContent).not.toBe('');
    let ended = false; act(() => { ended = view.escape(); });
    expect(ended).toBe(true); expect(screen.getByRole('status').textContent).toBe('');
  });
  describe('of two timelines on one view', () => {
    const both = (view: TimelineViewStore, names: string[]) => <>{names.map(name => <div key={name}>{tree({ view, ariaLabel: name })}</div>)}</>;
    const named = (name: string) => screen.getByRole('region', { name });
    const place = (name: string) => within(named(name)).getByRole('status').textContent;
    const ask = (view: TimelineViewStore) => { let ended = false; act(() => { ended = view.escape(); }); return ended; };
    it('ends the drag first, then the place of the one with the focus, one a time', () => {
      const view = new TimelineViewStore(), { rerender } = render(both(view, ['A'])); flush();
      act(() => { named('A').focus(); }); fireEvent.keyDown(named('A'), { key: 'ArrowRight' });
      rerender(both(view, ['A', 'B'])); flush();
      fireEvent.keyDown(named('B'), { key: 'ArrowRight' });
      const plot = within(named('B')).getByRole('img');
      fireEvent.pointerDown(plot, point(20)); fireEvent.pointerMove(plot, point(60));
      expect(within(named('B')).queryByRole('button', { name: '구간 지우기' })).not.toBeNull();
      act(() => { named('A').focus(); });
      expect(ask(view)).toBe(true);
      expect(within(named('B')).queryByRole('button', { name: '구간 지우기' })).toBeNull(); expect(place('A')).not.toBe('');
      expect(ask(view)).toBe(true);
      expect(place('A')).toBe(''); expect(place('B')).not.toBe('');
      expect(ask(view)).toBe(false);
    });
    it.each([['A', 'B'], ['B', 'A']])('still asks the other one when %s goes away', (_, left) => {
      const view = new TimelineViewStore(), { rerender } = render(both(view, ['A', 'B'])); flush();
      act(() => { named(left).focus(); }); fireEvent.keyDown(named(left), { key: 'ArrowRight' });
      rerender(both(view, [left])); flush();
      expect(ask(view)).toBe(true); expect(place(left)).toBe('');
    });
    it.each([false, true])('keeps an older timeline interactive locally (newer removed=%s)', removed => {
      const view = new TimelineViewStore({ time: [0, 106 * S] });
      const onSelectBar = vi.fn(), onRangeChange = vi.fn();
      const pair = (newer: boolean) => <>{tree({ view, ariaLabel: 'A', onSelectBar, onRangeChange, describeBar: id => `about ${id}` })}
        {newer && tree({ view, ariaLabel: 'B' })}</>;
      const app = render(pair(true)); flush();
      act(() => { view.set({ time: [300 * S, 400 * S] }); }); flush();
      if (removed) { app.rerender(pair(false)); flush(); }
      const chart = named('A'), plot = within(chart).getByRole('img');
      const at = (seconds: number) => point(seconds * 4);
      const before = view.get();
      fireEvent.pointerMove(plot, at(20));
      expect(screen.queryByRole('tooltip')?.textContent ?? '').toContain('about a');
      fireEvent.pointerDown(plot, at(20)); fireEvent.pointerUp(plot, at(20));
      expect(onSelectBar).toHaveBeenLastCalledWith('a');
      fireEvent.pointerDown(plot, at(20)); fireEvent.pointerMove(plot, at(40));
      expect(onRangeChange).toHaveBeenLastCalledWith([20 * S, 40 * S]);
      expect(ask(view)).toBe(true);
      expect(onRangeChange).toHaveBeenLastCalledWith(null);
      fireEvent.keyDown(chart, { key: 'ArrowRight' });
      fireEvent.keyDown(chart, { key: 'ArrowDown' });
      fireEvent.keyDown(chart, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true });
      fireEvent.pointerDown(plot, { ...at(20), shiftKey: true });
      fireEvent.pointerMove(plot, { ...at(40), shiftKey: true });
      fireEvent.pointerUp(plot, { ...at(40), shiftKey: true });
      fireEvent.wheel(plot, { shiftKey: true, deltaX: 100 });
      flush();
      expect(place('A')).toContain('Row 1');
      fireEvent.pointerMove(plot, at(20));
      expect(screen.queryByRole('tooltip')?.textContent ?? '').toContain('about c');
      expect(view.get()).toEqual(before);
      expect(view.steps.canGoBack()).toBe(false);
      if (removed) expect(view.revealBar('a')).toBe(false);
      expect(ask(view)).toBe(true);
    });

    it.each([false, true].flatMap(strict => [false, true].flatMap(removed =>
      (['range', 'click', 'escape'] as const).map(gesture => [strict, removed, gesture] as const),
    )))('keeps the pending local gesture through handover (StrictMode=%s, newer removed=%s, %s)', (strict, removed, gesture) => {
      const view = new TimelineViewStore(), onRangeChange = vi.fn(), onSelectBar = vi.fn();
      const pair = (newer: boolean) => {
        const content = <>{tree({ view, ariaLabel: 'A', onRangeChange, onSelectBar })}
          {newer && tree({ view, ariaLabel: 'B' })}</>;
        return strict ? <StrictMode>{content}</StrictMode> : content;
      };
      const { rerender } = render(pair(false)); flush();
      const plot = within(named('A')).getByRole('img');
      fireEvent.pointerDown(plot, point(20));
      if (gesture !== 'click') fireEvent.pointerMove(plot, point(60));
      rerender(pair(true)); flush();
      if (removed) { rerender(pair(false)); flush(); }
      const before = view.get();
      if (gesture === 'escape') {
        expect(ask(view)).toBe(true);
        expect(onRangeChange).toHaveBeenLastCalledWith(null);
      } else if (gesture === 'range') {
        fireEvent.pointerUp(plot, point(120));
        expect(onRangeChange).toHaveBeenLastCalledWith([20 * S, 120 * S]);
      } else {
        fireEvent.pointerUp(plot, point(20));
        expect(onSelectBar).toHaveBeenLastCalledWith('a');
      }
      flush();
      expect(view.get()).toEqual(before);
      expect(view.steps.canGoBack()).toBe(false);
    });
  });
});

it('shows the wheel action only after the focused timeline has a held combination for 200 ms', () => {
  vi.useFakeTimers();
  try {
    shown();
    act(() => { region().focus(); });
    fireEvent.keyDown(window, { code: 'ControlLeft', ctrlKey: true });
    act(() => { vi.advanceTimersByTime(199); });
    expect(screen.queryByText('시간 확대·축소')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByText('시간 확대·축소')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.keyUp(window, { code: 'ControlLeft' });
    expect(screen.queryByText('시간 확대·축소')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps code moves out of the undo history', () => {
  const view = new TimelineViewStore(); shown({ view });
  act(() => { view.set({ time: [5 * S, 75 * S] }); }); flush();
  expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(zoomTool('확대'));
  const zoomed = view.get();
  act(() => { view.revealBar('c'); });
  expect(view.get()).not.toEqual(zoomed);
  const revealed = view.get();
  undo();
  expect(view.get()).toEqual({ ...revealed, time: [5 * S, 75 * S] });
});

it('can fill the panel, put a control at the row names and show the full time without a bar-table action', () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  shown({
    fill: true,
    rowHeader: <button type="button">Row basis</button>,
    overview: true,
    showBarTable: false,
  });
  expect(region().classList.contains('flex-1')).toBe(true);
  expect(screen.getByRole<HTMLCanvasElement>('img', { name: 'Bars' }).height).toBe(600 - HEADER_HEIGHT);
  expect(screen.getByRole('button', { name: 'Row basis' }).compareDocumentPosition(screen.getByRole('img', { name: 'Bars' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole('slider', { name: /1970-01-01 00:00 – 1970-01-01 00:07:04/u })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '표로 보기' }) === null).toBe(true);
});

it('warns once when a visible fill plot gets zero height', () => {
  const resize: (() => void)[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize.push(callback); }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  shown({ fill: true });
  act(() => { resize.forEach(callback => callback()); resize.forEach(callback => callback()); });
  expect(warn.mock.calls.filter(([text]) => String(text).includes('fill has no plot height'))).toHaveLength(1);
});

it('keeps a note on the legend and omits the duplicate visible bar summary', () => {
  shown({ legendNote: 'Elapsed time note', showSelectionSummary: false, selectedBarId: 'a' });
  expect(screen.getByText('Elapsed time note').parentElement?.textContent).toContain('Rest');
  expect(screen.queryByRole('region', { name: '선택 요약' }) === null).toBe(true);
  fireEvent.keyDown(region(), { key: 'Home' });
  expect(screen.getByRole('status').textContent).toContain('Row 0');
});

it('passes the original chunk and bar index to the keyboard detail', () => {
  const detail = vi.fn(() => 'Transfer from LL1 to PM1');
  shown({ describeBar: detail });
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  expect(detail).toHaveBeenCalledWith('a', { chunk, index: 0 });
  expect(screen.getByRole('status').textContent).toContain('Transfer from LL1 to PM1');
});

it('shows the visible duration in the overview and keeps only nonzero endpoint seconds', () => {
  const view = new TimelineViewStore({ time: [0, 120 * S] });
  shown({ view, overview: true });
  const overview = screen.getByRole('slider', { name: /^전체 기간/u });
  expect(overview.textContent).toContain('화면 2분');
  expect(overview.textContent).toContain('1970-01-01 00:00');
  expect(overview.textContent).not.toContain('1970-01-01 00:00:00');
  expect(overview.textContent).toContain('1970-01-01 00:07:04');
  fireEvent.click(zoomTool('확대'));
  flush();
  expect(overview.textContent).toContain('화면 1분 36초');
});

it.each([1, 1.1, 1.25, 1.6])('lines up the overview, axis and linked plot when scrollbars change at DPR %s', dpr => {
  vi.stubGlobal('devicePixelRatio', dpr);
  const view = new TimelineViewStore();
  const { rerender } = shown({ overview: true, view, selectedBarId: 'a' });
  const plot = screen.getByRole<HTMLCanvasElement>('img', { name: 'Bars' });
  const scroller = plot.closest<HTMLElement>('.overflow-y-auto');
  const spacer = scroller?.lastElementChild;
  if (!scroller || !(spacer instanceof HTMLElement)) throw new Error('Missing timeline scroller');
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, get: () =>
    Number.parseFloat(spacer.style.height) > Number.parseFloat(scroller.style.height) ? 589 : 600 });
  const axis = scroller.previousElementSibling as HTMLCanvasElement;
  const overlay = plot.nextElementSibling as HTMLCanvasElement;
  vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(() => new DOMRect(20, 0, 600, 360));
  vi.spyOn(plot, 'getBoundingClientRect').mockImplementation(() => new DOMRect(20, 0,
    Number.parseFloat(plot.style.width), Number.parseFloat(plot.style.height)));
  const slider = screen.getByRole('slider', { name: /^전체 기간/u });
  const band = slider.querySelector<HTMLElement>('.bg-surface-sunken');
  const origin = Math.round(GUTTER * dpr), gutter = origin / dpr;
  for (const [height, width] of [[360, 600], [100, 589], [360, 600]] as const) {
    rerender(tree({ overview: true, height, view, selectedBarId: 'a' }));
    fireEvent(window, new Event('resize')); flush();
    const columns = Math.floor(width * dpr), plotWidth = (columns - origin) / dpr;
    expect(plot).toHaveStyle({ width: `${columns / dpr}px` });
    expect(axis).toHaveStyle({ width: plot.style.width });
    expect(overlay).toHaveStyle({ width: plot.style.width, height: plot.style.height });
    expect(axis.width).toBe(columns);
    expect(overlay.width).toBe(columns);
    expect(overlay.height).toBe(plot.height);
    expect(view.plot).toEqual({ boxLeft: 20, boxWidth: 600, plotLeft: 20 + gutter, plotWidth });
    expect(slider.style.getPropertyValue('--timeline-gutter')).toBe(`${gutter}px`);
    expect(band?.parentElement?.style.getPropertyValue('--timeline-plot-width')).toBe(`${plotWidth}px`);
    expect(slider.querySelector('canvas')?.width).toBe(columns - origin);
  }
});

it.each([
  [24, ['06:00', '12:00', '18:00']],
  [48, ['12:00', '01-02 00:00']],
] as const)('labels shared intermediate ticks in a %i-hour overview', (hours, marks) => {
  const resize = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  shown({ overview: true, data: { ...data, domain: [0, hours * 3_600_000], chunks: [] } });
  const overview = screen.getByRole('slider', { name: /^전체 기간/u });
  const labels = [...overview.querySelectorAll('span')].map(label => label.textContent);
  for (const mark of marks) expect(labels).toContain(mark);
  resize.mockRestore();
});

it('uses the consumer time formatter for visible and accessible overview times', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  shown({ overview: true, formatTick: time => `T+${time / S}s`, view: new TimelineViewStore({ time: [10 * S, 90 * S] }) });
  const overview = screen.getByRole('slider', { name: /^전체 기간/u });
  expect(overview.textContent).toContain('T+0s');
  expect(overview.textContent).toContain('T+424s');
  expect(overview.textContent).toContain('T+120s');
  expect(overview).toHaveAccessibleName('전체 기간 띠 · T+0s – T+424s');
  expect(overview).toHaveAttribute('aria-valuetext', expect.stringContaining('T+10s – T+90s'));
});

it('leaves out an intermediate overview label that would touch the endpoints', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(676);
  const formatTick = (time: number) => time === 0 ? 'Start' : time === 424 * S ? 'End' : 'A very long intermediate label';
  setChartTextMeasurer(text => text.length * 20);
  try {
    shown({ overview: true, formatTick });
    const overview = screen.getByRole('slider', { name: /^전체 기간/u });
    expect(overview.textContent).toContain('StartEnd');
    expect(overview.textContent).not.toContain('A very long intermediate label');
  } finally {
    setChartTextMeasurer(undefined);
  }
});

it('places overview ticks on a width step without formatting or measuring the same labels again', () => {
  const view = new TimelineViewStore();
  const display = { view, environment: { ratio: 1, pixelColor: () => 0xff777777 },
    frame: { read: () => undefined, subscribe: () => () => {} } };
  const formatTick = vi.fn((time: number) => `T${time / S}`);
  const measure = vi.fn((text: string) => text.length * 8);
  setChartTextMeasurer(measure);
  const setup = (width: number) => <I18nProvider>
    <TimelineOverview data={data} rows={rows} paint={paint} view={view} input={() => undefined} display={display}
      times={[]} unavailable={false} onUnavailable={() => {}} watchSlider={() => {}} gutter={0} plotWidth={width} formatTick={formatTick} />
  </I18nProvider>;
  try {
    const { rerender } = render(setup(1280));
    expect(screen.getByText('T60')).toBeInTheDocument();
    formatTick.mockClear();
    measure.mockClear();
    rerender(setup(1281));
    expect(screen.getByText('T60')).toBeInTheDocument();
    expect(formatTick).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
    rerender(setup(1120));
    expect(screen.queryByText('T60')).toBeNull();
    expect(screen.getByText('T120')).toBeInTheDocument();
    expect(formatTick).toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
  } finally {
    setChartTextMeasurer(undefined);
  }
});

it('keeps the strip label font on a panel width step', () => {
  let width = 1200;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(readonly run: () => void) {}
    observe() { observers.add(this.run); }
    disconnect() { observers.delete(this.run); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  const styles = vi.spyOn(globalThis, 'getComputedStyle');
  shown({ overview: true });
  const strip = screen.getByRole('slider');
  const labelLine = strip.querySelector('span[title]')?.parentElement;
  expect(styles.mock.calls.some(([element]) => element === labelLine)).toBe(true);
  styles.mockClear();
  act(() => { width--; for (const run of observers) run(); });
  flush();
  expect(styles.mock.calls.some(([element]) => element === labelLine)).toBe(false);
  fireEvent.resize(window);
  flush();
  expect(styles.mock.calls.some(([element]) => element === labelLine)).toBe(true);
});

it.each([undefined, false])('reserves the dock table slot only when the table is enabled (%s)', showBarTable => {
  function Docked() {
    const { ref } = useDockChartSlot('bars', 'toolbar');
    return <><div data-testid="toolbar" ref={ref} /><DockChartPaneId.Provider value="bars">
      <Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} showBarTable={showBarTable} />
    </DockChartPaneId.Provider></>;
  }
  render(<I18nProvider><DockChartHeadProvider><Docked /></DockChartHeadProvider></I18nProvider>);
  flush();
  const slot = screen.getByTestId('toolbar').querySelector('[data-dock-chart-table-slot]');
  expect(slot !== null).toBe(showBarTable !== false);
});

it('marks a gap with no displayed row on the time axis without hatching a plot row', () => {
  const { rerender } = shown();
  const header = region().querySelector('canvas[aria-hidden]');
  const rowCanvas = canvas();
  if (!(header instanceof HTMLCanvasElement) || !(rowCanvas instanceof HTMLCanvasElement)) throw new Error('Missing timeline canvases');
  const axisOps = logs.get(header)!, rowOps = logs.get(rowCanvas)!;
  axisOps.length = 0;
  rowOps.length = 0;
  rerender(tree({ data: { ...data, gaps: [{ from: 100 * S, to: 120 * S, rowIds: ['missing'] }] } }));
  flush();
  expect(axisOps).toContainEqual(['rect', GUTTER + 100, HEADER_HEIGHT - 4, 20, 4]);
  expect(rowOps.some(([op, x]) => op === 'rect' && x === GUTTER + 100)).toBe(false);
});

it('preserves distinct empty, loading, failed and missing time in the picture', () => {
  const windows = [[0, 50], [50, 100], [200, 250], [250, 300], [300, 350], [350, 400]] as const;
  const chunks = windows.map(([from, to]) => ({
    key: String(from), from: from * S, to: to * S, carried: 0,
    start: from === 250 ? new Float64Array() : Float64Array.of(from * S),
    end: from === 250 ? new Float64Array() : Float64Array.of((from + 1) * S),
    barId: () => String(from),
  }));
  shown({
    overview: true,
    data: {
      revision: data.revision, domain: [0, 400 * S], chunks,
      failed: [{ from: 100 * S, to: 150 * S }],
      gaps: [{ from: 260 * S, to: 280 * S }],
    },
    rows: { ...rows, placements: new Map(chunks.map(chunk => [chunk.key, { row: Uint32Array.from(chunk.start, () => 0) }])) },
  });
  const overview = screen.getByRole('slider', { name: /^전체 기간/u });
  const bands = (name: string) => [...overview.querySelectorAll<HTMLElement>(name)].map(({ style }) => [
    style.getPropertyValue('--timeline-start'), style.getPropertyValue('--timeline-span'),
  ]);
  expect(bands('.bg-chart-remainder')).toEqual([]);
  const picture = overview.querySelector('canvas');
  if (!picture) throw new Error('Missing overview picture');
  const pixels = picturePixels(picture).painted(0);
  expect(pixels).toContain(0);
  expect(pixels?.some(x => x >= 265 && x < 305)).toBe(false);
  expect(bands('.border-dashed')).toEqual([['25%', '12.5%']]);
  expect(bands('.border-dotted')).toEqual([['37.5%', '12.5%']]);
  expect(bands('.surface-hatched')).toEqual([['65%', '5%']]);
});

it('marks six-minute overview statuses outside the picture while filling their exact ranges', () => {
  const minute = 60 * S, day = 1440 * minute;
  const covered = { ...chunk, from: 6 * minute, to: day - 6 * minute, start: Float64Array.of(10 * minute), end: Float64Array.of(11 * minute) };
  shown({
    overview: true,
    data: {
      revision: data.revision, domain: [0, day], chunks: [covered],
      failed: [{ from: 0, to: 6 * minute }],
      gaps: [{ from: 960 * minute, to: 966 * minute, rowIds: ['r0'] }],
    },
    rows: { ...rows, placements: new Map([[covered.key, { row: Uint32Array.of(0) }]]) },
  });
  const overview = screen.getByRole('slider', { name: /^전체 기간/u });
  const statuses = ['.border-dashed', '.surface-hatched', '.border-dotted'].map(
    selector => overview.querySelector<HTMLElement>(selector)?.style,
  );
  expect(overview.querySelectorAll('[data-timeline-status].w-\\(--timeline-span\\)')).toHaveLength(3);
  expect([...overview.querySelectorAll('[data-timeline-status-mark]')].map(mark => mark.getAttribute('data-timeline-status-mark')))
    .toEqual(['loading', 'failed', 'gap']);
  expect(statuses.map(style => Number.parseFloat(style?.getPropertyValue('--timeline-start') ?? '')))
    .toEqual([0, 100 * 960 / 1440, 100 * 1434 / 1440]);

  const plot = screen.getByRole<HTMLCanvasElement>('img', { name: 'Bars' });
  const plotWidth = plot.width - GUTTER;
  const clip = logs.get(plot)?.find(([op, x, y, , height]) =>
    op === 'rect' && Number(x) > GUTTER + plotWidth / 2 && y === 1 && height === 22);
  expect(clip?.[3]).toBeCloseTo(plotWidth * 6 / 1440);
  const sheets = [...logs].filter(([sheet]) => !sheet.isConnected).map(([, ops]) => ops);
  expect(sheets.some(ops => ops.some(([op, , y]) => op === 'lineTo' && Number(y) > 0))).toBe(true);
});

describe('timeline replacement place handover', () => {
  const manyRows: TimelineRows = {
    rows: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 1, 2), row: Uint32Array.of(8, 1, 2) }]]),
  };
  const scrollerOf = (label: string) => {
    const el = screen.getByRole('region', { name: label, hidden: true }).querySelector<HTMLElement>('.overflow-y-auto');
    if (!el) throw new Error(`Missing scroll container for ${label}`);
    return el;
  };
  function installResizeTrigger() {
    const callbacks = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly run: () => void) {}
      observe() { callbacks.add(this.run); }
      disconnect() { callbacks.delete(this.run); }
    });
    return () => {
      act(() => { for (const run of [...callbacks]) run(); });
      flush();
    };
  }
  const renderPair = (view: TimelineViewStore, first: 'off' | 'hidden' | 'on', second: boolean, third = false, secondData: TimelineData = data) => (
    <I18nProvider>
      {first !== 'off' && <div hidden={first === 'hidden'}><Timeline ariaLabel="First" data={data} rows={manyRows} paint={paint} height={124} view={view} /></div>}
      {second && <Timeline ariaLabel="Second" data={secondData} rows={manyRows} paint={paint} height={124} view={view} />}
      {third && <Timeline ariaLabel="Third" data={data} rows={manyRows} paint={paint} height={124} view={view} />}
    </I18nProvider>
  );

  it.each(['replace', 'leave first'] as const)('hands over a pending bar reveal from a hidden timeline (%s) (A4)', how => {
    const fireResize = installResizeTrigger();
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const app = render(renderPair(view, 'on', false));
      flush();
      act(() => {
        const el = scrollerOf('First');
        el.scrollTop = 79;
        fireEvent.scroll(el);
      });
      flush();
      app.rerender(renderPair(view, 'hidden', false));
      flush();
      fireResize();
      act(() => { expect(view.revealBar('a')).toBe(true); });
      if (how === 'leave first') app.rerender(renderPair(view, 'off', false));
      app.rerender(renderPair(view, how === 'replace' ? 'hidden' : 'off', true));
      flush();
      const top = scrollerOf('Second').scrollTop;
      const height = Number.parseFloat(scrollerOf('Second').style.height);
      expect(top).toBeLessThanOrEqual(8 * 24);
      expect(top + height).toBeGreaterThanOrEqual(9 * 24);
    } finally {
      box.restore();
    }
  });

  it('keeps the 79 px row offset when a hidden timeline is replaced without a pending reveal (A4)', () => {
    const fireResize = installResizeTrigger();
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const app = render(renderPair(view, 'on', false));
      flush();
      act(() => {
        const el = scrollerOf('First');
        el.scrollTop = 79;
        fireEvent.scroll(el);
      });
      flush();
      app.rerender(renderPair(view, 'hidden', false));
      flush();
      fireResize();
      app.rerender(renderPair(view, 'hidden', true));
      flush();
      expect(scrollerOf('Second').scrollTop).toBe(79);
    } finally {
      box.restore();
    }
  });

  it('keeps the 79 px row offset when hidden and replaced in one commit without observer or frame (C3)', () => {
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const app = render(renderPair(view, 'on', false));
      flush();
      act(() => {
        const el = scrollerOf('First');
        el.scrollTop = 79;
        fireEvent.scroll(el);
      });
      flush();
      app.rerender(renderPair(view, 'hidden', true));
      flush();
      expect(scrollerOf('Second').scrollTop).toBe(79);
    } finally {
      box.restore();
    }
  });

  it('does not revive an earlier hidden place on a later visible replacement (A5)', () => {
    const fireResize = installResizeTrigger();
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const app = render(renderPair(view, 'on', false));
      flush();
      app.rerender(renderPair(view, 'hidden', false));
      flush();
      fireResize();
      act(() => { expect(view.revealBar('a')).toBe(true); });
      app.rerender(renderPair(view, 'off', false));
      app.rerender(renderPair(view, 'off', true));
      flush();
      act(() => {
        const el = scrollerOf('Second');
        el.scrollTop = 0;
        fireEvent.scroll(el);
      });
      flush();
      app.rerender(renderPair(view, 'off', true, true));
      flush();
      expect(scrollerOf('Third').scrollTop).toBe(0);
    } finally {
      box.restore();
    }
  });

  it('starts at the top when replaced by a timeline with a different revision (A6)', () => {
    const fireResize = installResizeTrigger();
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const app = render(renderPair(view, 'on', false));
      flush();
      act(() => {
        const el = scrollerOf('First');
        el.scrollTop = 79;
        fireEvent.scroll(el);
      });
      flush();
      app.rerender(renderPair(view, 'hidden', false));
      flush();
      fireResize();
      act(() => { expect(view.revealBar('a')).toBe(true); });
      app.rerender(renderPair(view, 'hidden', true, false, { ...data, revision: 'two' }));
      flush();
      expect(scrollerOf('Second').scrollTop).toBe(0);
    } finally {
      box.restore();
    }
  });

  // `changed` + `remounted` is skipped: unmounting removes the first timeline and its hidden wrapper
  // instead of toggling visibility in place (and React runs child layout cleanup before updating a parent's hidden attribute).
  const leaveCases = [
    { before: 'shown', commit: 'same', observed: 'observed', how: 'replaced', expected: 72 },
    { before: 'shown', commit: 'same', observed: 'unobserved', how: 'replaced', expected: 72 },
    { before: 'shown', commit: 'changed', observed: 'observed', how: 'replaced', expected: 79 },
    { before: 'shown', commit: 'changed', observed: 'unobserved', how: 'replaced', expected: 79 },
    { before: 'hidden', commit: 'same', observed: 'observed', how: 'replaced', expected: 79 },
    { before: 'hidden', commit: 'same', observed: 'unobserved', how: 'replaced', expected: 79 },
    { before: 'hidden', commit: 'changed', observed: 'observed', how: 'replaced', expected: 72 },
    { before: 'hidden', commit: 'changed', observed: 'unobserved', how: 'replaced', expected: 72 },
    { before: 'shown', commit: 'same', observed: 'observed', how: 'remounted', expected: 72 },
    // Under the one-line rule, unmount runs `notePlace()` (`openBox(false)`, which leaves `boxOpen` false when never restored)
    // in layout cleanup and `leave()` in passive cleanup after disconnect (`scroll.isConnected` is false), so `host.boxOpen()` stays false -> 79.
    { before: 'shown', commit: 'same', observed: 'unobserved', how: 'remounted', expected: 79 },
    { before: 'hidden', commit: 'same', observed: 'observed', how: 'remounted', expected: 79 },
    { before: 'hidden', commit: 'same', observed: 'unobserved', how: 'remounted', expected: 79 },
  ] as const;

  it.each(leaveCases)(
    'hands over $expected px when $before before, $commit in leaving commit, $observed, $how (C3)',
    ({ before, commit, observed, how, expected }) => {
      const fireResize = installResizeTrigger();
      const box = installTimelineScrollBox();
      try {
        const view = new TimelineViewStore();
        const app = render(renderPair(view, 'on', false));
        flush();
        act(() => {
          const el = scrollerOf('First');
          el.scrollTop = 79;
          fireEvent.scroll(el);
        });
        flush();

        if (before === 'hidden') {
          app.rerender(renderPair(view, 'hidden', false));
          if (observed === 'observed') { flush(); fireResize(); }
        } else if (observed === 'unobserved') {
          // Observe hidden first so host.boxOpen() is false, then show again without observing.
          app.rerender(renderPair(view, 'hidden', false));
          flush();
          fireResize();
          app.rerender(renderPair(view, 'on', false));
        }

        if (how === 'replaced') {
          const leavingFirst = commit === 'same'
            ? (before === 'shown' ? 'on' : 'hidden')
            : (before === 'shown' ? 'hidden' : 'on');
          app.rerender(renderPair(view, leavingFirst, true));
        } else {
          app.rerender(renderPair(view, 'off', false));
          app.rerender(renderPair(view, 'off', true));
        }
        flush();
        expect(scrollerOf('Second').scrollTop).toBe(expected);
      } finally {
        box.restore();
      }
    },
  );
});

describe('whole-period strip', () => {
  it('uses only the plot frame drawn for this renderer and query', () => {
    const initial = new TimelineViewStore({ time: [60 * S, 120 * S] });
    const replacement = new TimelineViewStore({ time: [210 * S, 270 * S] });
    const nextData: TimelineData = { ...data, revision: 'two' };
    const props = { overview: true, view: initial, formatTick: (time: number) => `T${time}` };
    let commits: (string | null | undefined)[] | undefined;
    const strictTree = (extra: Partial<TimelineProps> = {}) => <StrictMode><Profiler id="strip handoff" onRender={() => {
      if (commits) commits.push(region().querySelector('[aria-label^="전체 기간"]')?.getAttribute('aria-disabled'));
    }}>{tree({ ...props, ...extra })}</Profiler></StrictMode>;
    const { rerender } = render(strictTree());
    const header = region().querySelector('canvas[aria-hidden]') as HTMLCanvasElement;
    const plotTicks = logs.get(header)!;
    function checkFrame(view: TimelineViewStore, range: readonly [number, number], focused?: HTMLElement) {
      const strip = screen.getByRole('group', { name: /^전체 기간/u }), track = strip.querySelector<HTMLElement>('[data-timeline-track]')!;
      const drawing = strip.querySelector<HTMLCanvasElement>('canvas')!;
      const right = { key: 'ArrowRight', code: 'ArrowRight' };
      const before = view.get();
      expect(strip).toHaveAttribute('aria-disabled', 'true');
      expect(strip).toHaveAttribute('tabindex', '-1');
      for (const attr of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext']) expect(strip).not.toHaveAttribute(attr);
      expect(strip).not.toHaveTextContent(/화면 /u);
      expect(track.querySelector('[data-timeline-frame], [data-timeline-window], [data-timeline-edge], [class*="timeline-outside-opacity"]')).toBeNull();
      expect(picturePixels(drawing).painted().length > 0).toBe(true);
      if (focused) expect(document.activeElement === focused && strip === focused).toBe(true);
      expect(fireEvent.keyDown(strip, right)).toBe(true);
      fireEvent.keyUp(strip, right);
      fireEvent.pointerDown(track, { clientX: 400, pointerId: 1, buttons: 1 });
      fireEvent.pointerUp(track, { clientX: 400, pointerId: 1 });
      expect(fireEvent.wheel(strip, { shiftKey: true, deltaX: 80 })).toBe(true);
      expect(view.get()).toEqual(before);
      plotTicks.length = 0;
      expect(queue.size).toBeGreaterThan(0);
      act(() => {
        const tasks = [...queue.values()];
        queue.clear();
        tasks.forEach(run => run(0));
      });
      const drawnTicks = plotTicks.filter(([op, value]) => op === 'fillText' && String(value).startsWith('T'));
      expect(drawnTicks.map(([, value]) => value)).toContain(`T${range[0]}`);
      expect(drawnTicks.map(([, value]) => value)).toContain(`T${range[1]}`);
      expect(strip).not.toHaveAttribute('aria-disabled');
      expect(screen.getByRole('slider') === strip).toBe(true);
      expect(strip).toHaveAttribute('tabindex', '0');
      expect(strip).toHaveAttribute('aria-valuenow', String(range[0]));
      expect(strip).toHaveAttribute('aria-valuetext', expect.stringContaining(`T${range[0]} – T${range[1]}`));
      expect(parseFloat(track.style.getPropertyValue('--timeline-window-left'))).toBeCloseTo(range[0] / S);
      expect(parseFloat(track.style.getPropertyValue('--timeline-window-width'))).toBeCloseTo((range[1] - range[0]) / S);
      if (focused) expect(document.activeElement === focused).toBe(true);
      return strip;
    }
    const strip = checkFrame(initial, [60 * S, 120 * S]);
    act(() => strip.focus());
    commits = [];
    rerender(strictTree({ view: replacement }));
    expect(new Set(commits)).toEqual(new Set(['true']));
    commits = undefined;
    checkFrame(replacement, [210 * S, 270 * S], strip);
    commits = [];
    rerender(strictTree({ view: replacement, data: nextData }));
    expect(new Set(commits)).toEqual(new Set(['true']));
    commits = undefined;
    checkFrame(replacement, [210 * S, 270 * S], strip);
    rerender(strictTree({ view: replacement, data: nextData, overview: false }));
    flush();
    rerender(strictTree({ view: replacement, data: nextData }));
    const enabled = checkFrame(replacement, [210 * S, 270 * S]);
    expect(fireEvent.keyDown(enabled, { key: 'ArrowRight', code: 'ArrowRight' })).toBe(false);
    fireEvent.keyUp(enabled, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(replacement.get().time).toEqual([225 * S, 285 * S]);
  });

  it.each(['removed and failed', 'replaced'] as const)('draws the narrower bitmap in the same update when a chunk is %s', change => {
    let width = 600;
    const observers = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly run: () => void) {}
      observe() { observers.add(this.run); }
      disconnect() { observers.delete(this.run); }
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('overflow-y-auto') ? width : 0;
    });
    const first = { ...chunk, to: 212 * S, start: Float64Array.of(10 * S), end: Float64Array.of(40 * S) };
    const second = { ...first, key: 'second', from: first.to, to: data.domain[1],
      start: Float64Array.of(212 * S), end: Float64Array.of(400 * S) };
    const basis = { ...rows, placements: new Map([first, second].map(part => [part.key, { row: Uint32Array.of(0) }])) };
    const props = { overview: true, rows: basis, data: { ...data, chunks: [first] } };
    let readCommit: (() => void) | undefined;
    const profiled = (next: typeof props) => <Profiler id="strip resize" onRender={() => readCommit?.()}>{tree(next)}</Profiler>;
    const { rerender } = render(profiled(props));
    flush();
    const strip = screen.getByRole('slider'), picture = strip.querySelector('canvas')!;
    const columns = () => picturePixels(picture).painted(0);
    rerender(profiled({ ...props, data: { ...data, chunks: [first, second] } }));
    // The old painter gets time to count the arrival and draw only its first batch.
    let tick = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (tick += 2));
    act(() => {
      const tasks = [...queue.values()];
      queue.clear();
      tasks.forEach(run => run(0));
    });
    expect(columns()).toContain(220);

    const replacement = { ...second, start: Float64Array.of(320 * S), end: Float64Array.of(330 * S) };
    const removed = change === 'removed and failed';
    const commits: { columns: number[]; width: number; status: (string | null)[] }[] = [];
    readCommit = () => commits.push({
      columns: columns(),
      width: picture.width,
      status: [...new Set([...strip.querySelectorAll('[data-timeline-status]')].map(node => node.getAttribute('data-timeline-status')))],
    });
    act(() => {
      width = 388;
      observers.forEach(run => run());
      rerender(profiled({ ...props, data: { ...data, chunks: removed ? [first] : [first, replacement],
        failed: removed ? [{ from: second.from, to: second.to }] : undefined } }));
    });
    expect(commits.length).toBeGreaterThan(0);
    for (const commit of commits) expect(commit).toEqual({
      columns: [...Array.from({ length: 15 }, (_, index) => index + 5), ...(removed ? [] : [160, 161, 162, 163, 164])],
      width: 212,
      status: removed ? ['failed'] : [],
    });
    expect(strip).not.toHaveAccessibleDescription(expect.stringContaining('읽는 중'));
    expect(within(region()).queryAllByText('읽지 못함').some(node => !strip.contains(node))).toBe(removed);
    if (removed) expect(strip).toHaveAccessibleDescription(expect.stringContaining('읽지 못함'));
    else expect(strip).not.toHaveAccessibleDescription(expect.stringContaining('읽지 못함'));
  });

  it.each(['plot', 'strip'] as const)('uses the matching fallback when the %s canvas fails', failed => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const mock = vi.mocked(HTMLCanvasElement.prototype.getContext), available = mock.getMockImplementation()!;
    mock.mockImplementation(function (this: HTMLCanvasElement, ...args: Parameters<typeof available>) {
      const target = failed === 'plot' ? this.getAttribute('role') === 'img' : Boolean(this.closest('[data-timeline-track]'));
      return target ? null : available.apply(this, args);
    } as typeof available);
    shown({ overview: true, data: { ...data, gaps: [{ from: 50 * S, to: 80 * S }] } });
    const unavailable = screen.getByText('이 환경에서는 차트를 그릴 수 없습니다');
    if (failed === 'plot') {
      expect(screen.queryByRole('slider') === null).toBe(true);
      expect(screen.queryByRole('img') === null).toBe(true);
      expect(within(region()).queryByText('데이터 없음')).toBeNull();
    } else {
      expect(screen.getByRole('slider')).toContainElement(unavailable);
      expect(within(region()).getByText('데이터 없음')).toBeVisible();
      fireEvent.keyDown(region(), { key: 'ArrowRight' });
      expect(screen.getByRole('status')).toHaveTextContent('Row 0');
    }
  });

  it.each(['plot', 'strip'] as const)('keeps the loading key when the %s gets its placement first', first => {
    const pending = { ...rows, placements: new Map() };
    const initial = { rows: first === 'plot' ? rows : pending, overview: first === 'strip' ? rows : pending };
    const { rerender } = shown(initial);
    const strip = screen.getByRole('slider');
    const key = () => within(region()).queryAllByText('읽는 중').some(node => !strip.contains(node));
    const plotLog = logs.get(canvas() as HTMLCanvasElement)!;
    const plotLoading = () => plotLog.some(([op]) => op === 'drawDots');
    expect(key()).toBe(true);
    expect(strip.querySelector('[data-timeline-status="loading"]') !== null).toBe(first === 'plot');
    expect(strip.getAttribute('aria-describedby')?.split(' ').some(id => document.getElementById(id)?.textContent === '읽는 중')).toBe(first === 'plot');
    expect(plotLoading()).toBe(first === 'strip');
    const before = plotLog.length;
    rerender(tree({ rows, overview: rows }));
    expect(key()).toBe(false);
    expect(strip.querySelector('[data-timeline-status="loading"]')).toBeNull();
    expect(strip.getAttribute('aria-describedby')?.split(' ').some(id => document.getElementById(id)?.textContent === '읽는 중')).toBe(false);
    expect(plotLog).toHaveLength(before);
    expect(plotLoading()).toBe(first === 'strip');
    plotLog.length = 0;
    flush();
    expect(plotLog.length > 0).toBe(first === 'strip');
    expect(plotLoading()).toBe(false);
  });

  it('leaves no picture work scheduled when a chunk is withdrawn before its placement', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const environment = { ratio: 1, pixelColor: () => 0xff777777 }, onUnavailable = vi.fn();
      const picture = (input: TimelineData, basis: TimelineRows) => <I18nProvider>
        <TimelineOverviewPicture data={input} rows={basis} paint={paint} width={424} height={64}
          environment={environment} statusId="picture-status" times={[]} unavailable={false} onUnavailable={onUnavailable} />
      </I18nProvider>;
      const empty = { ...data, chunks: [] };
      const app = render(picture(empty, rows));
      app.rerender(picture(data, { ...rows, placements: new Map() }));
      app.rerender(picture(empty, rows));
      expect(queue.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      app.rerender(picture(data, rows));
      expect(queue.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(picturePixels(app.container.querySelector('canvas')!).painted(0)).toContain(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps only placed chunks in the counts when a delivery is withdrawn without placement', () => {
    const size = { width: 424, height: 64, ratio: 1 };
    const pending = countOverview(data, { ...rows, placements: new Map() }, paint, size);
    expect(pending.chunks.size).toBe(0);
    const removed = countOverview({ ...data, chunks: [] }, rows, paint, size, pending);
    expect(removed.chunks.size).toBe(0);
    expect(removed.cells).toBe(pending.cells);
  });

  it.each([
    ['backing height', { height: 32 }],
    ['device ratio', { ratio: 2 }],
  ] as const)('recounts the strip when %s changes', (_, changed) => {
    const size = { width: 424, height: 64, ratio: 1 };
    const original = countOverview(data, rows, paint, size);
    const resized = countOverview(data, rows, paint, { ...size, ...changed }, original);
    expect(resized.cells).not.toBe(original.cells);
  });

  it.each([1, 2])('reuses counts on width and color changes at ratio %i without reading bars', ratio => {
    const start = vi.fn(() => chunk.start);
    const part = { ...chunk, get start() { return start(); } };
    const input = { ...data, chunks: [part] };
    const environment = { ratio, pixelColor: vi.fn((token: string) =>
      itemAt(new Uint32Array((token === 'chart-series-1' ? Uint8Array.of(23, 44, 65, 255) : Uint8Array.of(3, 4, 5, 255)).buffer), 0)) }, onUnavailable = vi.fn();
    const picture = (width: number, colors: TimelinePaint) => <I18nProvider>
      <TimelineOverviewPicture data={input} rows={rows} paint={colors} width={width} height={64}
        environment={environment} statusId="picture-status" times={[]} unavailable={false} onUnavailable={onUnavailable} />
    </I18nProvider>;
    const app = render(picture(424, paint));
    const canvas = app.container.querySelector('canvas')!;
    expect(start).toHaveBeenCalled();
    start.mockClear();
    environment.pixelColor.mockClear();
    const recolored = { ...paint, palette: [...paint.palette].reverse() };
    app.rerender(picture(424, recolored));
    expect(environment.pixelColor.mock.calls.map(([token]) => token).sort()).toEqual(['chart-remainder', 'chart-series-1']);
    expect(picturePixels(canvas).at(10 * ratio, 0)).toEqual([23, 44, 65, 255]);
    expect(start).not.toHaveBeenCalled();
    const buffer = pictureBuffers.get(canvas);
    expect(buffer).toBeDefined();
    app.rerender(picture(212, recolored));
    expect(canvas.width).toBe(212 * ratio);
    expect(pictureBuffers.get(canvas) === buffer).toBe(true);
    expect(picturePixels(canvas).painted(0)).toContain(5 * ratio);
    expect(start).not.toHaveBeenCalled();
    app.rerender(picture(0, recolored));
    expect(canvas.width).toBe(0);
    app.rerender(picture(212, recolored));
    expect(start).not.toHaveBeenCalled();
    expect(pictureBuffers.get(canvas) === buffer).toBe(true);
    app.rerender(picture(425, recolored));
    expect(pictureBuffers.get(canvas) === buffer).toBe(false);
    expect(picturePixels(canvas).painted(0)).toContain(10 * ratio);
  });

  it('keeps a partly busy strong shade distinct from a fully busy soft shade in the strip', () => {
    const part = { ...chunk, from: 0, to: 400, start: Float64Array.of(0, 100, 200), end: Float64Array.of(36, 200, 300) };
    const basis = { rows: rows.rows.slice(0, 1), placements: new Map([[part.key, { row: Uint32Array.of(0, 0, 0) }]]) };
    const colors: TimelinePaint = {
      palette: [
        { label: 'Strong', colorToken: 'chart-series-3', emphasis: false },
        { label: 'Soft', colorToken: 'chart-series-3', soft: true, emphasis: false },
      ],
      colorOf: new Map([[part.key, Uint8Array.of(0, 1, 0)]]),
    };
    const pixelColor = vi.fn((_token: string, soft?: boolean) => itemAt(
      new Uint32Array((soft ? Uint8Array.of(222, 165, 108, 255) : Uint8Array.of(200, 105, 10, 255)).buffer), 0));
    const picture = render(<I18nProvider>
      <TimelineOverviewPicture data={{ ...data, domain: [0, 400], chunks: [part] }} rows={basis} paint={colors} width={4} height={1}
        environment={{ ratio: 1, pixelColor }} statusId="picture-status" times={[]} unavailable={false} onUnavailable={vi.fn()} />
    </I18nProvider>);
    const pixels = picturePixels(picture.container.querySelector('canvas')!);
    const partialAlpha = pixels.at(0, 0)[3] ?? 0;
    expect(pixelColor).toHaveBeenCalledWith('chart-series-3', true);
    expect(partialAlpha).toBeGreaterThan(0.7 * 255);
    expect(partialAlpha).toBeLessThan(255);
    expect(pixels.at(1, 0)).toEqual([222, 165, 108, 255]);
    expect(pixels.at(2, 0)).toEqual([200, 105, 10, 255]);
    expect(pixels.at(3, 0)).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ['255 255 255', [222, 165, 108, 255]],
    ['24 28 36', [130, 74, 20, 255]],
  ] as const)('paints the same opaque soft fill in the plot and strip on surface %s', (ground, shade) => {
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo), resolve = style.getPropertyValue.bind(style);
      style.getPropertyValue = token => token === '--surface-card' ? ground : resolve(token);
      return style;
    });
    const part = { ...chunk, start: Float64Array.of(10 * S, 50 * S), end: Float64Array.of(14 * S, 54 * S) };
    const basis = { rows: rows.rows.slice(0, 1), placements: new Map([[part.key, { row: Uint32Array.of(0, 0) }]]) };
    const colors: TimelinePaint = {
      palette: [
        { label: 'Pumping', colorToken: 'chart-series-3', emphasis: false },
        { label: 'Vent', colorToken: 'chart-series-3', soft: true, emphasis: false },
      ],
      colorOf: new Map([[part.key, Uint8Array.of(0, 1)]]),
    };
    const samples: number[][] = [];
    plotUpload = image => samples.push(...[11, 51].map(x => Array.from(image.data.subarray(x * 4, (x + 1) * 4))));
    shown({ data: { ...data, chunks: [part] }, rows: basis, paint: colors, overview: true });
    expect(samples).toEqual(expect.arrayContaining([[200, 105, 10, 255], shade]));
    const strip = screen.getByRole('slider').querySelector('canvas')!;
    expect(Array.from({ length: strip.width }, (_, x) => picturePixels(strip).at(x, 0))).toEqual(expect.arrayContaining([shade]));
    const swatch = screen.getByText('Vent', { exact: true }).querySelector<HTMLElement>('[data-legend-sample="rect"]');
    expect(swatch?.style.backgroundColor).toContain('color-mix(');
  });

  it.each([false, true])('weights cut cells and spreads busy time across its extent (reflected=%s) in a half-millisecond domain', reflected => {
    const from = 1000, to = 1000.5;
    const at = (cell: number) => from + (reflected ? 16384 - cell : cell) / 32768;
    const cells = new OverviewCells(2, 2, [from, to]);
    const ranges = [[5461, 5461 + 1 / 4], [5461 + 3 / 8, 5461 + 3 / 4], [5461, 5461 + 1 / 8], [100, 100 + 3 / 16]] as const;
    const part = { ...chunk, from, to,
      start: Float64Array.of(...ranges.map(([a, b]) => Math.min(at(a), at(b))), to),
      end: Float64Array.of(...ranges.map(([a, b]) => Math.max(at(a), at(b))), to) };
    cells.add([{ chunk: part, placement: { row: Uint32Array.of(0, 0, 0, 0, 1) }, colors: Uint8Array.of(0, 1, 1, 0, 1) }]);
    const found = new Map<string, { color: number; strength: number }>();
    cells.paint(3, (lane, x, color, strength) => found.set(`${lane}/${x}`, { color, strength }));
    const cut = found.get(reflected ? '0/2' : '0/0'), next = found.get('0/1');
    expect(found.size).toBe(3);
    expect(cut?.color).toBe(0);
    expect(next?.color).toBe(1);
    expect(cut?.strength).toBeCloseTo(Math.sqrt((3 / 16 + 5 / 8 * (1 / 3) / (3 / 4)) / (16384 / 3)), 12);
    expect(next?.strength).toBeCloseTo(Math.sqrt((5 / 8 * (1 - (1 / 3) / (3 / 4))) / (16384 / 3)), 12);
    expect(found.get('1/2')).toEqual({ color: 1, strength: 0.25 });
  });

  it.each([
    { name: 'before the extent', ranges: [[0.5, 0.75]], left: 0, right: 0.25 },
    { name: 'inside one piece', ranges: [[0.25, 0.75]], left: 1 / 12, right: 5 / 12 },
    { name: 'after the extent', ranges: [[0.125, 0.25]], left: 0.125, right: 0 },
    { name: 'between pieces', ranges: [[0, 0.25], [0.5, 0.75]], left: 2 / 9, right: 5 / 18 },
    { name: 'inside overlapping pieces', ranges: [[0, 0.5], [0.25, 0.75]], left: 1 / 3, right: 5 / 12 },
    { name: 'inside a full cell', ranges: [[0, 1]], left: 1 / 3, right: 2 / 3 },
  ])('measures a cut $name', ({ ranges, left, right }) => {
    const to = 16_384, cell = 5461;
    const pixels = new OverviewCells(1, 1, [0, to]);
    const part = { ...chunk, from: 0, to,
      start: Float64Array.from(ranges, range => cell + itemAt(range, 0)),
      end: Float64Array.from(ranges, range => cell + itemAt(range, 1)) };
    pixels.add([{ chunk: part, placement: { row: new Uint32Array(ranges.length) }, colors: undefined }]);
    const busy = new Map<number, number>();
    pixels.paint(3, (_lane, x, _color, strength) => busy.set(x, strength ** 2 * to / 3));
    expect([...busy.keys()]).toEqual([...(left ? [0] : []), ...(right ? [1] : [])]);
    expect(busy.get(0) ?? 0).toBeCloseTo(left, 10);
    expect(busy.get(1) ?? 0).toBeCloseTo(right, 10);
  });

  it.each([false, true])('adds two chunks in one cut cell (reverse=%s)', reverse => {
    const to = 16_384, cell = 5461;
    const pixels = new OverviewCells(1, 1, [0, to]);
    const windows = [[0, cell + 0.5, cell, cell + 0.25], [cell + 0.5, to, cell + 0.5, cell + 0.75]] as const;
    for (const [from, end, start, stop] of reverse ? [...windows].reverse() : windows) {
      const part = { ...chunk, from, to: end, start: Float64Array.of(start), end: Float64Array.of(stop) };
      pixels.add([{ chunk: part, placement: { row: Uint32Array.of(0) }, colors: undefined }]);
    }
    const busy: number[] = [];
    pixels.paint(3, (_lane, _x, _color, strength) => busy.push(strength ** 2 * to / 3));
    expect(busy).toHaveLength(2);
    expect(busy[0]).toBeCloseTo(2 / 9, 10);
    expect(busy[1]).toBeCloseTo(5 / 18, 10);
  });

  it('recounts when the row order, placement or color indices change', () => {
    const size = { width: 424, height: 64, ratio: 1 };
    const original = countOverview(data, rows, paint, size);
    const placed = { ...rows, placements: new Map([[chunk.key, { row: Uint32Array.of(2, 1, 0) }]]) };
    expect(countOverview(data, { ...rows, rows: [...rows.rows].reverse() }, paint, size, original).cells).not.toBe(original.cells);
    expect(countOverview(data, placed, paint, size, original).cells).not.toBe(original.cells);
    expect(countOverview(data, rows, { ...paint, colorOf: new Map() }, size, original).cells).not.toBe(original.cells);
  });
  it.each([false, true])('breaks equal coverage by palette order across a carry (reverse=%s)', reverse => {
    const pixels = new OverviewCells(1, 2, [0, 86_400_000]);
    const first = { ...chunk, from: 0, to: 93300, start: Float64Array.of(92914), end: Float64Array.of(93414) };
    const second = { ...chunk, from: 93300, to: 86_400_000, start: Float64Array.of(92914, 93414), end: Float64Array.of(93414, 93914) };
    const parts = [first, second].map(part => ({
      chunk: part, placement: { row: new Uint32Array(part.start.length) }, colors: Uint8Array.of(0, 1),
    }));
    for (const part of reverse ? parts.reverse() : parts) pixels.add([part]);
    const found = vi.fn();
    pixels.paint(930, (...pixel) => { if (pixel[1] === 1) found(...pixel); });
    expect(found.mock.calls.map(call => call.slice(0, 3))).toEqual([[0, 1, 1]]);
  });

  it.each([false, true])('breaks equal rounded cut-cell weights by palette order (reflected=%s)', reflected => {
    const to = 16_384;
    const at = (time: number) => reflected ? to - time : time;
    const ranges = [[5460, 5461], [5461, 5462], [5461, 5462], [5461, 5462]] as const;
    const part = { ...chunk, from: 0, to,
      start: Float64Array.of(...ranges.map(([a, b]) => Math.min(at(a), at(b)))),
      end: Float64Array.of(...ranges.map(([a, b]) => Math.max(at(a), at(b)))) };
    const cells = new OverviewCells(1, 2, [0, to]);
    cells.add([{ chunk: part, placement: { row: new Uint32Array(4) }, colors: Uint8Array.of(0, 1, 1, 1) }]);
    const found: number[] = [];
    cells.paint(300, (_lane, column, kind) => { if (column === (reflected ? 200 : 99)) found.push(kind); });
    expect(found).toEqual([1]);
  });

  it.each([false, true])('breaks the 424-pixel cut tie by palette order (reflected=%s)', reflected => {
    const period = 16_384;
    const ranges = [[9698, 9699], ...Array.from({ length: 53 }, () => [9699, 9700])];
    const part = {
      ...chunk, from: 0, to: period,
      start: Float64Array.from(ranges, ([a, b]) => reflected ? period - b! : a!),
      end: Float64Array.from(ranges, ([a, b]) => reflected ? period - a! : b!),
    };
    const pixels = new OverviewCells(1, 2, [0, period]);
    pixels.add([{ chunk: part, placement: { row: new Uint32Array(ranges.length) }, colors: new Uint8Array(ranges.length).fill(1, 1) }]);
    const found: number[] = [];
    pixels.paint(424, (_lane, column, kind) => { if (column === (reflected ? 173 : 250)) found.push(kind); });
    expect(found).toEqual([1]);
  });

  it('agrees with exact cell intersections at every pixel', () => {
    const cells = 16_384n;
    let state = 4934;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state >>> 8) % limit;
    };
    const min = (a: bigint, b: bigint) => a < b ? a : b;
    const max = (a: bigint, b: bigint) => a > b ? a : b;
    const failures: { width: number; period: number; x: number; actual: number | undefined; expected: number }[] = [];
    for (let trial = 0; trial < 100; trial++) {
      const width = trial < 2 ? 424 : 20 + random(550);
      const period = trial < 2 ? 16_384 : [8192, 16_384, 33_001, 172_800_000][random(4)]!;
      const unit = trial < 2 || trial % 2 === 0 ? 1 : 0.25;
      const domainStart = 1_800_000_000_000;
      const ranges = Array.from({ length: trial < 2 ? 0 : 20 }, () => {
        const from = random(period - 1);
        return { from, to: from + 1 + random(Math.min(period - from, 750)), kind: random(3) };
      });
      if (trial < 2) {
        const cut = trial === 0 ? 9699 : period - 9699;
        ranges.push({ from: cut + (trial === 0 ? -1 : 0), to: cut + (trial === 0 ? 0 : 1), kind: 0 });
        for (let i = 0; i < 53; i++) ranges.push({ from: cut + (trial === 0 ? 0 : -1), to: cut + (trial === 0 ? 1 : 0), kind: 2 });
      }
      const part = {
        ...chunk, from: domainStart, to: domainStart + period * unit,
        start: Float64Array.from(ranges, bar => domainStart + bar.from * unit),
        end: Float64Array.from(ranges, bar => domainStart + bar.to * unit),
      };
      const raster = new OverviewCells(1, 3, [part.from, part.to]);
      raster.add([{ chunk: part, placement: { row: new Uint32Array(ranges.length) }, colors: Uint8Array.from(ranges, bar => bar.kind) }]);
      const actual = new Int32Array(width).fill(-1);
      raster.paint(width, (_lane, x, kind) => { actual[x] = kind; });
      const span = BigInt(period), denominator = BigInt(width);
      // Intersect each bar with each touched cell and distribute its time over that cell's pixels.
      const weights = Array.from({ length: width }, () => [0n, 0n, 0n]);
      const extents = new Map<bigint, [bigint, bigint]>();
      for (const bar of ranges) {
        const from = BigInt(bar.from) * cells, to = BigInt(bar.to) * cells;
        for (let cell = from / span; cell * span < to; cell++) {
          const left = cell * span, right = left + span;
          const kept = min(to, right) - max(from, left);
          const extent = extents.get(cell);
          extents.set(cell, [min(extent?.[0] ?? right, max(left, from)), max(extent?.[1] ?? left, min(right, to))]);
          for (let x = cell * denominator / cells; x * cells < (cell + 1n) * denominator; x++) {
            const overlap = min((cell + 1n) * denominator, (x + 1n) * cells) - max(cell * denominator, x * cells);
            const pixel = itemAt(weights, Number(x));
            pixel[bar.kind] = itemAt(pixel, bar.kind) + kept * overlap;
          }
        }
      }
      const covered = new Uint8Array(width);
      for (const [left, right] of extents.values()) {
        for (let x = left * denominator / (span * cells); x * span * cells < right * denominator; x++) covered[Number(x)] = 1;
      }
      for (const [x, weightsAtPixel] of weights.entries()) {
        let winner = -1, best = 0n;
        for (const [kind, weight] of weightsAtPixel.entries()) {
          if (weight > 0n && weight >= best) { winner = kind; best = weight; }
        }
        if (!covered[x]) winner = -1;
        if (actual[x] !== winner) failures.push({ width, period, x, actual: actual[x], expected: winner });
      }
    }
    expect(failures).toEqual([]);
  });

  const gridCellCount = 16_384n;
  // Use a denominator fine enough for the grid of the smallest positive double.
  const gridBits = new DataView(new ArrayBuffer(8));
  const gridNumerator = (time: number) => {
    gridBits.setFloat64(0, time);
    const bits = gridBits.getBigUint64(0);
    const exponent = (bits >> 52n) & 2047n;
    const fraction = bits & ((1n << 52n) - 1n);
    const unsigned = exponent === 0n ? fraction : ((1n << 52n) | fraction) << (exponent - 1n);
    return (bits >> 63n ? -unsigned : unsigned) << 39n;
  };
  type GridBar = readonly [start: number, end: number, kind: number];
  type GridWindow = { from: number; to: number; bars: readonly GridBar[] };
  function checkGrid(domain: [number, number], width: number, windows: readonly GridWindow[], copies = 1) {
    const min = (a: bigint, b: bigint) => a < b ? a : b;
    const max = (a: bigint, b: bigint) => a > b ? a : b;
    const [start, end] = domain;
    const elapsed = gridNumerator(end) - gridNumerator(start);
    const limit = 1n << 39n;
    const minimum = (elapsed + limit - 1n) / limit;
    let step = 1n << BigInt(Math.max(0, minimum.toString(2).length - 1));
    if (step < minimum) step *= 2n;
    const nearest = (value: number) => {
      const doubled = 2n * gridNumerator(value) + step;
      const denominator = 2n * step;
      return (doubled - (doubled % denominator + denominator) % denominator) / denominator;
    };
    const span = max(1n, nearest(end) - nearest(start));
    const coordinate = (time: number) => (nearest(time) - nearest(start)) * gridCellCount;
    const raster = new OverviewCells(copies, 4, domain, 1);
    const weights = Array.from({ length: width }, () => [0n, 0n, 0n, 0n]);
    const points = new Int32Array(width).fill(-1);
    const intervals = new Map<bigint, [bigint, bigint][]>();
    const denominator = BigInt(width);
    for (const { from, to, bars } of windows) {
      const part = { ...chunk, from, to, start: Float64Array.from(bars, ([a]) => a), end: Float64Array.from(bars, ([, b]) => b) };
      raster.add([{
        chunk: part,
        placement: {
          row: Uint32Array.from({ length: bars.length * copies }, (_, i) => i % copies),
          bar: Uint32Array.from({ length: bars.length * copies }, (_, i) => Math.floor(i / copies)),
        },
        colors: Uint8Array.from(bars, ([, , color]) => color),
      }]);
      for (const [a, b, kind] of bars) {
        const left = Math.max(start, from, a), right = Math.min(end, to, b);
        const instant = a === b && a === left && a === right && (a === end ? from < end : a < to);
        if (elapsed <= 0n || (right <= left && !instant)) continue;
        const first = coordinate(left), last = coordinate(right);
        if (first === last) {
          const x = a === end && instant ? width - 1 : Number(min(denominator - 1n, first * denominator / (span * gridCellCount)));
          points[x] = Math.max(itemAt(points, x), kind);
          continue;
        }
        for (let cell = first / span; cell * span < last; cell++) {
          const begin = max(first, cell * span), finish = min(last, (cell + 1n) * span);
          const ranges = intervals.get(cell) ?? [];
          ranges.push([begin, finish]);
          intervals.set(cell, ranges);
          const cellLeft = cell * denominator, cellRight = cellLeft + denominator;
          for (let x = cellLeft / gridCellCount; x * gridCellCount < cellRight; x++) {
            const overlap = min(cellRight, (x + 1n) * gridCellCount) - max(cellLeft, x * gridCellCount);
            const pixel = itemAt(weights, Number(x));
            pixel[kind] = itemAt(pixel, kind) + (finish - begin) * overlap * BigInt(copies);
          }
        }
      }
    }
    const coverage = new Float64Array(width);
    const pixel = span * gridCellCount;
    for (const ranges of intervals.values()) {
      ranges.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const [first] = itemAt(ranges, 0);
      let last = first, occupied = 0n;
      for (const [left, right] of ranges) {
        occupied += max(0n, right - max(left, last));
        last = max(last, right);
      }
      for (let x = first * denominator / pixel; x * pixel < last * denominator; x++) {
        const overlap = min(last * denominator, (x + 1n) * pixel) - max(first * denominator, x * pixel);
        const column = Number(x);
        coverage[column] = itemAt(coverage, column) + Number(occupied * overlap) / Number((last - first) * pixel);
      }
    }
    const actual = new Int32Array(width).fill(-1);
    const strength = new Float64Array(width);
    raster.paint(width, (_lane, x, color, opacity) => { actual[x] = color; strength[x] = opacity; });
    const differences = weights.flatMap((cellWeights, x) => {
      const occupied = itemAt(coverage, x);
      const color = occupied > 0 ? cellWeights.lastIndexOf(cellWeights.reduce(max, 0n)) : itemAt(points, x);
      const opacity = occupied > 0 ? Math.sqrt(Math.min(1, occupied)) : color >= 0 ? 0.25 : 0;
      return actual[x] === color && Math.abs(itemAt(strength, x) - opacity) < 1e-12
        ? [] : [{ x, actual: actual[x], expected: color, strength: strength[x], opacity }];
    });
    expect(differences.slice(0, 8), JSON.stringify({ domain, width, copies, windows })).toEqual([]);
  }

  it.each([1, 16])('agrees with the exact time grid for the C23 example (%s placements per bar)', copies => {
    const from = 1_800_000_000_000, to = from + 144_000_000 + 1 / 4096;
    checkGrid([from, to], 424, [{ from, to, bars: [
      [from + 8_386_552, from + 8_393_552, 3],
      [from + 8_386_553, from + 8_393_553, 0],
    ] }], copies);
  });

  it.each([
    { name: 'whole ms', unit: 1, length: 172_800_000 },
    { name: 'half a millisecond', unit: 2 ** -16, length: 32_768 },
    { name: '4096th of a millisecond', unit: 2 ** -14, length: 4 },
    { name: 'below the former limit', unit: 2 ** -16, length: 4 },
    { name: 'one epoch ULP', unit: 2 ** -12, length: 1 },
    { name: 'zero period', unit: 1, length: 0 },
    { name: 'reversed period', unit: 1, length: -1 },
    { name: 'about 17 years', unit: 2 ** -12, length: 2 ** 51 },
  ])('agrees with the seeded exact time grid for $name', ({ unit, length }) => {
    let state = 4934;
    const random = (limit: number) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return (state >>> 8) % limit;
    };
    for (const epoch of [-1_800_000_000_000, -1000.125, 0, 1000.125, 1_800_000_000_000]) {
      const from = epoch, to = epoch + length * unit;
      if (length > 0 && from === to) continue; // This period cannot be expressed at this epoch.
      for (const copies of [1, 16]) {
        const midpoint = from + Math.floor(length / 2) * unit;
        const bars: GridBar[] = Array.from({ length: 16 }, () => {
          const left = random(Math.max(1, length - 1));
          const right = Math.min(length, left + random(12));
          return [from + left * unit, from + right * unit, random(4)];
        });
        bars.push([from, from, 1], [to, to, 2], [midpoint, midpoint, 3]);
        const windows = length <= 0
          ? [{ from: to - 1, to: from + 1, bars }]
          : [{ from: midpoint, to, bars }, { from, to: midpoint, bars }];
        checkGrid([from, to], 23 + random(546), windows, copies);
      }
    }
  });

  it.each([1, 4, 2 ** 39, 2 ** 39 + 1, 2 ** 52])('keeps a period of %s smallest doubles finite', steps => {
    const unit = Number.MIN_VALUE, to = steps * unit;
    checkGrid([0, to], 7, [{ from: 0, to, bars: [
      [0, unit, 0], [unit, Math.min(to, 2 * unit), 3], [to, to, 2],
    ] }]);
  });

  it.each(['below', 'at', 'above', 'rounded to'] as const)('chooses the exact grid %s each period limit', side => {
    for (let power = side === 'rounded to' ? -1020 : -1035; power <= 1023; power++) {
      const border = 2 ** power, step = 2 ** (power - 39);
      const from = side === 'rounded to' ? -border * 2 ** -54 : 0;
      const to = border + (side === 'below' ? -step : side === 'above' ? step : 0);
      // The two ranges tie on the fine grid. On the coarser grid the later palette entry collapses.
      const bars: GridBar[] = [[0, step, 0], [0, step / 2, 3]];
      checkGrid([from, to], 5 + Math.abs(power % 31), [{ from, to, bars }]);
    }
  });

  it('chooses the grid when the difference of finite endpoints overflows', () => {
    const from = -Number.MAX_VALUE, to = Number.MAX_VALUE, step = 2 ** 986;
    checkGrid([from, to], 37, [{ from, to, bars: [[0, step, 0], [0, step / 2, 3], [to, to, 1]] }]);
  });

  it('distinguishes only times that round to distinct grid points', () => {
    const step = 2 ** -12, from = 0, to = step * 2 ** 39, middle = to / 2;
    checkGrid([from, to], 4, [{ from, to, bars: [
      [0, step / 4, 3], [step / 8, step / 8, 2],
      [middle, middle + 2 * step, 1], [middle + step / 8, middle + 2 * step - step / 8, 2],
    ] }]);
  });

  it('rounds both fractional period ends on the same grid as the bars', () => {
    const step = 2 ** -12, from = 3 * step / 4, to = step * 2 ** 39 - step / 4;
    const quarter = step * 2 ** 37, half = step * 2 ** 38;
    checkGrid([from, to], 4, [{ from, to, bars: [
      [from, from, 0], [quarter, quarter, 1], [half, half, 2], [to, to, 3],
    ] }]);
  });

  it('keeps the exact side of a wide pixel cut for an instant', () => {
    const from = 0, to = 549_755_764_225, instant = 549_722_208_772;
    // 32765 * to = 32767 * instant + 1. A rounded product loses that one step.
    checkGrid([from, to], 32_767, [{ from, to, bars: [[instant, instant, 1]] }]);
  });

  it('refreshes the blocks on both sides of a rounded chunk edge', () => {
    const from = 0, to = 2 ** 27, boundary = 2 ** 21, seam = boundary + 2 ** -13;
    const bars: GridBar[] = [[boundary - 0.25, boundary + 1, 0], [boundary + 0.5, boundary + 1, 3]];
    checkGrid([from, to], 129, [{ from: seam, to, bars }, { from, to: seam, bars }]);
  });

  it.each([false, true])('uses the rounded dirty-block bound when the chunk edge crosses it (reflected=%s)', reflected => {
    const step = 2 ** -12, from = 0.4 * step, to = 2 ** 27 - 0.6 * step;
    const boundary = 2 ** 21, seam = boundary - 0.1 * step;
    const bars: GridBar[] = [[boundary - 0.25, boundary + 1, 0], [boundary + 0.5, boundary + 1, 3]];
    if (reflected) {
      const mirror = bars.map(([start, end, color]): GridBar => [-end, -start, color]).reverse();
      checkGrid([-to, -from], 129, [{ from: -to, to: -seam, bars: mirror }, { from: -seam, to: -from, bars: mirror }]);
    } else {
      checkGrid([from, to], 129, [{ from: seam, to, bars }, { from, to: seam, bars }]);
    }
  });

  it('uses epoch zero as the grid origin and rounds half a step toward the later point', () => {
    const end = 2 ** 27, step = 2 ** -12;
    checkGrid([0, end], 1, [{ from: 0, to: end, bars: [[0, step / 2, 0]] }]);
    checkGrid([step / 2, end + step / 2], 1, [{ from: step / 2, to: end + step / 2, bars: [[step / 2, step, 0]] }]);
  });

  it('keeps a one-unit lead in a promoted cell on the time grid', () => {
    const cell = 16_382, step = 4, period = 2 ** 41 - step;
    const at = (edge: number) => (edge * 2 ** 25 - 1) * step;
    // The floored right boundary is exactly one time unit short of a full cell.
    const perKind = 32_769;
    const ends = new Float64Array(perKind * 2).fill(at(cell + 1) + step);
    ends[ends.length - 1] = at(cell + 1);
    const part = { ...chunk, from: 0, to: period, start: new Float64Array(ends.length).fill(at(cell)), end: ends };
    const pixels = new OverviewCells(1, 2, [0, period]);
    pixels.add([{ chunk: part, placement: { row: new Uint32Array(ends.length) }, colors: new Uint8Array(ends.length).fill(1, perKind) }]);
    const found = vi.fn();
    pixels.paint(16_384, (row, column, color, strength) => { if (column === cell) found(row, column, color, strength); });
    expect(found.mock.calls).toEqual([[0, cell, 0, 1]]);
  });

  it.each([false, true])('keeps a one-unit lead when duration exceeds the exact Number range (one cell=%s)', oneCell => {
    const period = 2 ** 41, step = period / 2 ** 39, last = period - step;
    const upper = oneCell ? period / 16_384 : period;
    const perKind = oneCell ? 32_769 : 2;
    const pixels = new OverviewCells(1, 2, [0, period]);
    const ends = new Float64Array(perKind * 2).fill(upper);
    ends[ends.length - 1] = oneCell ? upper - step : last;
    const part = {
      ...chunk, from: 0, to: period,
      start: new Float64Array(ends.length), end: ends,
    };
    pixels.add([{ chunk: part, placement: { row: new Uint32Array(ends.length) }, colors: new Uint8Array(ends.length).fill(1, perKind) }]);
    const found = vi.fn();
    pixels.paint(1, found);
    expect(found.mock.calls).toEqual([[0, 0, 0, oneCell ? 1 / 128 : 1]]);
  });

  it('breaks a fractional-time tie after converting to whole strip units', () => {
    const pixels = new OverviewCells(1, 2, [0, 16_384]);
    const part = { ...chunk, from: 0, to: 16_384, start: Float64Array.of(0, 0), end: Float64Array.of(1 + 2 ** -27, 1 - 2 ** -27) };
    pixels.add([{ chunk: part, placement: { row: Uint32Array.of(0, 0) }, colors: Uint8Array.of(0, 1) }]);
    const found = vi.fn();
    pixels.paint(1, found);
    expect(found.mock.calls).toEqual([[0, 0, 1, 1 / 128]]);
  });

  it('allocates count blocks only where a kind or row union first holds duration', () => {
    const to = 16_384;
    const cells = new OverviewCells(1, 2, [0, to]);
    const part = { ...chunk, from: 0, to, start: Float64Array.of(127, 128, 15_000, 100), end: Float64Array.of(128, 129, 15_001, 100) };
    const adds = [0, 1, 1, 0].map((kind, bar) => ({ chunk: part,
      placement: { row: Uint32Array.of(0), bar: Uint32Array.of(bar) }, colors: Uint8Array.of(0, kind, kind, 0) }));
    let bytes = 0;
    vi.stubGlobal('Float64Array', new Proxy(Float64Array, {
      construct(ctor, args) {
        const array = Reflect.construct(ctor, args) as Float64Array;
        bytes += array.byteLength;
        return array;
      },
    }));
    cells.add([itemAt(adds, 3)]);
    expect(bytes).toBe(0);
    cells.add([itemAt(adds, 0)]);
    expect(bytes).toBeGreaterThan(0);
    const bytesPerKindAndUnion = (6 * 128 + 2) * Float64Array.BYTES_PER_ELEMENT;
    expect(bytes).toBeLessThanOrEqual(bytesPerKindAndUnion);
    cells.add([itemAt(adds, 1)]);
    cells.add([itemAt(adds, 2)]);
    expect(bytes).toBeLessThanOrEqual(3 * bytesPerKindAndUnion);
    const allocated = bytes;
    cells.add([itemAt(adds, 2)]);
    expect(bytes).toBe(allocated);
    const found: number[][] = [];
    cells.paint(to, (_lane, column, kind) => found.push([column, kind]));
    expect(found).toEqual([[100, 0], [127, 0], [128, 1], [15_000, 1]]);
  });

  it('paints a point in its owning column and gives positive coverage priority', () => {
    const pixels = new OverviewCells(2, 2, [0, 200]);
    const found = vi.fn();
    for (const [from, to] of [[0, 100], [100, 200]] as const) {
      const part = { ...chunk, from, to, start: Float64Array.of(100, 100, 100), end: Float64Array.of(100, 100, 101) };
      pixels.add([{ chunk: part, placement: { row: Uint32Array.of(0, 1, 1) }, colors: Uint8Array.of(1, 1, 0) }]);
      if (from === 0) {
        pixels.paint(2, found);
        expect(found).not.toHaveBeenCalled();
      }
    }
    pixels.paint(2, found);
    expect(found.mock.calls.map(call => call.slice(0, 3))).toEqual([[0, 1, 1], [1, 1, 0]]);
    expect(found.mock.calls[0]?.[3]).toBe(0.25);
  });

  it('ties fractional coverage with integer coverage and assigns an instant at the query end', () => {
    const pixels = new OverviewCells(2, 2, [0, 200]);
    const part = { ...chunk, from: 0, to: 200, start: Float64Array.of(100, 103.25, 200), end: Float64Array.of(103, 106.25, 200) };
    const outside = { ...chunk, from: 200, to: 300, start: Float64Array.of(200), end: Float64Array.of(200) };
    const found = vi.fn();
    pixels.add([{ chunk: outside, placement: { row: Uint32Array.of(1) }, colors: Uint8Array.of(0) }]);
    pixels.paint(2, found);
    expect(found).not.toHaveBeenCalled();
    pixels.add([{ chunk: part, placement: { row: Uint32Array.of(0, 0, 1) }, colors: Uint8Array.of(0, 1, 1) }]);
    pixels.paint(2, found);
    expect(found.mock.calls.map(call => call.slice(0, 3))).toEqual([[0, 1, 1], [1, 1, 1]]);
    expect(found.mock.calls[0]?.[3]).toBeCloseTo(Math.sqrt(0.06));
  });

  it('fills the plot width for a half-millisecond domain', () => {
    shown({ overview: true, data: { ...data, domain: [1000, 1000.5], chunks: [] } });
    const track = screen.getByRole('slider').querySelector<HTMLElement>('[data-timeline-track]')!;
    expect(track.style.getPropertyValue('--timeline-window-width')).toBe('424px');
  });

  it('draws the placed data and clears loading before the first frame', () => {
    render(tree({ overview: true }));
    const strip = screen.getByRole('group', { name: /^전체 기간/u });
    expect(strip.querySelector('.border-dotted')).toBeNull();
    expect(picturePixels(strip.querySelector('canvas')!).painted(0)).toContain(10);
  });

  it('shows a placed empty interval as loaded immediately and reports a missing context', () => {
    const empty = { ...chunk, start: new Float64Array(), end: new Float64Array() };
    const input = { overview: true, data: { ...data, chunks: [empty] },
      rows: { ...rows, placements: new Map([[empty.key, { row: new Uint32Array() }]]) } };
    const mock = vi.mocked(HTMLCanvasElement.prototype.getContext), available = mock.getMockImplementation()!;
    let fail = false;
    mock.mockImplementation(function (this: HTMLCanvasElement, ...args: Parameters<typeof available>) {
      return fail && this.closest('[data-timeline-track]') ? null : available.apply(this, args);
    } as typeof available);
    const app = render(tree(input));
    const strip = screen.getByRole('group', { name: /^전체 기간/u });
    expect(strip.querySelector('.border-dotted')).toBeNull();
    expect(picturePixels(strip.querySelector('canvas')!).painted()).toEqual([]);
    fail = true;
    app.rerender(tree({ ...input, data: { ...input.data, revision: 'update' } }));
    expect(within(strip).getByText('이 환경에서는 차트를 그릴 수 없습니다')).toBeVisible();
  });

  it.each([[3, 3], [900, 255]])('packs scoped channel %i as %i and uses fallback RGB without a sampling canvas', (red, expected) => {
    const mock = vi.mocked(HTMLCanvasElement.prototype.getContext), available = mock.getMockImplementation()!;
    mock.mockImplementation(function (this: HTMLCanvasElement, ...args: Parameters<typeof available>) {
      return args[1]?.willReadFrequently ? null : available.apply(this, args);
    } as typeof available);
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo);
      const resolve = style.getPropertyValue.bind(style);
      style.getPropertyValue = token => token === '--chart-remainder' ? `${red} 27 241` : resolve(token);
      return style;
    });
    const app = render(tree({ overview: true }));
    flush();
    const picture = app.getByRole('slider').querySelector('canvas')!;
    expect(picturePixels(picture).at(10, 0)).toEqual([expected, 27, 241, 255]);
    expect(picturePixels(picture).at(50, 0)).toEqual([46, 107, 217, 255]);
    expect(mock.mock.calls.some(([, options]) => options?.willReadFrequently)).toBe(false);
  });

  it('shows an unavailable strip instead of publishing loaded bars with unreadable colours', () => {
    const invalid = { ...paint, palette: [{ ...itemAt(paint.palette, 0), colorToken: 'invalid-token' as 'chart-remainder' }] };
    render(tree({ overview: true, paint: invalid }));
    const strip = screen.getByRole('group', { name: /^전체 기간/u });
    expect(within(strip).getByText('이 환경에서는 차트를 그릴 수 없습니다')).toBeVisible();
    expect([...pictures.values()].length).toBe(0);
    flush();
    expect(screen.getByText('이 환경에서는 차트를 그릴 수 없습니다')).toBeVisible();
    expect(screen.queryByRole('group', { name: /^전체 기간/u })).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it.each([1, 2])('keeps the opaque and transparent plot sheet bytes at ratio %i', ratio => {
    vi.stubGlobal('devicePixelRatio', ratio);
    const uploads: { rect: number[]; bytes: Uint8ClampedArray }[] = [];
    plotUpload = (image, rect) => uploads.push({ rect, bytes: image.data.slice() });
    shown({ data: { ...data, gaps: [{ from: 20 * S, to: 60 * S, rowIds: ['r0'] }] } });
    const width = 424 * ratio;
    expect(uploads.map(({ rect }) => rect)).toEqual([[0, 0, 0, 0, width, 3], [0, 0, 20 * ratio, 0, 40 * ratio, 3]]);
    const checksums = uploads.map(({ bytes }) => {
      expect(bytes.length).toBe(width * 3 * 4);
      let hash = 2166136261;
      for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
      return hash;
    });
    expect(checksums).toEqual(ratio === 1 ? [1340284085, 1446158021] : [594969621, 3817770277]);
  });

  it('repaints the same CSS cells when the scoped theme and device pixel ratio change', async () => {
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo);
      const resolve = style.getPropertyValue.bind(style);
      style.getPropertyValue = token => element.closest('[data-theme-scope]')?.getAttribute('data-theme-scope') === 'alternate'
        && token === '--chart-remainder' ? '1 2 3' : resolve(token);
      return style;
    });
    const app = render(<div data-theme-scope="base">{tree({ overview: true })}</div>);
    flush();
    const picture = screen.getByRole('slider').querySelector('canvas')!;
    const add = vi.spyOn(OverviewCells.prototype, 'add');
    expect(picture.width).toBe(424);
    await act(async () => { app.container.firstElementChild!.setAttribute('data-theme-scope', 'alternate'); });
    flush();
    expect(picturePixels(picture).at(10, 0)).toEqual([1, 2, 3, 255]);
    expect(add).not.toHaveBeenCalled();
    vi.stubGlobal('devicePixelRatio', 2);
    fireEvent.resize(window);
    flush();
    expect([picture.width, picture.height]).toEqual([848, 128]);
    for (const x of [20, 21]) expect(picturePixels(picture).at(x, 0)).toEqual([1, 2, 3, 255]);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('keeps adjacent failed and loading markers discoverable beside a painted bar', () => {
    const period = 48 * 60 * 60 * S;
    const loaded = { ...chunk, to: period - 60 * S,
      start: Float64Array.of(period - 90 * S), end: Float64Array.of(period - 60 * S) };
    shown({ overview: true, data: { ...data, domain: [0, period], chunks: [loaded],
      failed: [{ from: period - 60 * S, to: period - 30 * S }] },
    rows: { ...rows, placements: new Map([[loaded.key, { row: Uint32Array.of(0) }]]) } });
    const strip = screen.getByRole('slider');
    const failed = strip.querySelector<HTMLElement>('[data-timeline-status="failed"]')!;
    const loading = strip.querySelector<HTMLElement>('[data-timeline-status="loading"]')!;
    const number = (element: HTMLElement, property: string) => parseFloat(element.style.getPropertyValue(property));
    expect(number(failed, '--timeline-start') + number(failed, '--timeline-span')).toBeCloseTo(number(loading, '--timeline-start'));
    expect(number(loading, '--timeline-span')).toBeLessThan(0.1);
    expect(strip.querySelector('[data-timeline-status-mark="failed"]')).toHaveClass('bottom-[calc(100%+2px)]');
    expect(strip.querySelector('[data-timeline-status-mark="loading"]')).toHaveClass('bottom-full');
    expect(picturePixels(strip.querySelector('canvas')!).painted(0)).toContain(423);
  });

  it.each([1, 257])('paints a shared fractional edge once for adjacent chunks of %s bars', count => {
    const start = { ...chunk, to: 200_500, start: new Float64Array(count).fill(200_000), end: new Float64Array(count).fill(200_500), barId: (i: number) => `before-${i}` };
    const end = { ...chunk, key: 'next', from: 200_500, start: new Float64Array(count).fill(200_500), end: new Float64Array(count).fill(201_000), barId: (i: number) => `after-${i}` };
    shown({ overview: true, data: { ...data, chunks: [start, end] }, rows: {
      ...rows, placements: new Map([[start.key, { row: new Uint32Array(count) }], [end.key, { row: new Uint32Array(count) }]]),
    } });
    const picture = screen.getByRole('slider').querySelector('canvas')!;
    expect(picturePixels(picture).writes).toBe(1);
    expect(picturePixels(picture).painted(0)).toEqual([200]);
    expect(picturePixels(picture).at(200, 0)[3]).toBe(255);
  });

  it('picks the greatest accumulated time in each lane', () => {
    const pixels = new OverviewCells(2, 2, [0, 200]);
    const bars = { ...chunk, from: 0, to: 200,
      start: Float64Array.of(0, 10, 15, 30, 100), end: Float64Array.of(10, 15, 30, 38, 200) };
    pixels.add([{ chunk: bars, placement: { row: Uint32Array.of(0, 1, 0, 0, 1) }, colors: Uint8Array.of(0, 1, 1, 0, 0) }]);
    const found = vi.fn();
    pixels.paint(2, found);
    expect(found.mock.calls.map(([lane, x, color]) => [lane, x, color])).toEqual([[0, 0, 0], [1, 0, 1], [1, 1, 0]]);
  });

  it.each([1, 2])('paints busy share over the empty ground at device ratio %s', ratio => {
    vi.stubGlobal('devicePixelRatio', ratio);
    const pixel = S / ratio;
    const sparse = { ...chunk, start: Float64Array.of(0, 2 * S, 3 * S, 3 * S + pixel / 8),
      end: Float64Array.of(pixel / 4, 2 * S + pixel, 3 * S + pixel / 4, 3 * S + pixel / 2) };
    shown({
      overview: true, data: { ...data, chunks: [sparse] },
      rows: { rows: [rows.rows[0]!], placements: new Map([[sparse.key, { row: new Uint32Array(4) }]]) },
      paint: { ...paint, colorOf: new Map([[sparse.key, Uint8Array.of(0, 0, 0, 1)]]) },
    });
    const picture = screen.getByRole('slider').querySelector('canvas')!;
    const pixels = picturePixels(picture);
    expect(pixels.painted(0)).toEqual([0, 2 * ratio, 3 * ratio]);
    expect([0, 2 * ratio, 3 * ratio].map(x => pixels.at(x, 0)[3])).toEqual([128, 255, 180]);
    expect(pixels.at(0, picture.height - ratio - 1)[3]).toBe(128);
    expect(pixels.at(0, picture.height - ratio)).toEqual([0, 0, 0, 0]);
  });

  it.each([24, 48])('distinguishes a two-hour gap and a mostly idle stretch at %i hours', hours => {
    const hour = 3600 * S, period = hours * hour, width = 960;
    const columnsPerHour = width / hours, pixel = period / width;
    const starts = [0, 4 * hour], ends = [2 * hour, 6 * hour], lanes = [0, 0];
    for (let i = 0; i < width; i++) {
      starts.push(i * pixel); ends.push(i * pixel + (i < 2 * columnsPerHour ? pixel : pixel / 10)); lanes.push(1);
    }
    const part = { ...chunk, from: 0, to: period, start: Float64Array.from(starts), end: Float64Array.from(ends) };
    const pixels = new OverviewCells(2, 1, [0, period]);
    pixels.add([{ chunk: part, placement: { row: Uint32Array.from(lanes) }, colors: undefined }]);
    const rowsOfStrength = [new Map<number, number>(), new Map<number, number>()];
    pixels.paint(width, (lane, x, _color, strength) => rowsOfStrength[lane]?.set(x, strength));
    expect(rowsOfStrength[0]?.get(2 * columnsPerHour - 1)).toBe(1);
    expect(rowsOfStrength[0]?.has(2 * columnsPerHour)).toBe(false);
    expect(rowsOfStrength[0]?.has(4 * columnsPerHour - 1)).toBe(false);
    expect(rowsOfStrength[0]?.get(4 * columnsPerHour)).toBe(1);
    expect(rowsOfStrength[1]?.get(2 * columnsPerHour - 1)).toBe(1);
    expect(rowsOfStrength[1]?.get(2 * columnsPerHour)).toBeCloseTo(Math.sqrt(0.1));
    expect(rowsOfStrength[1]?.get(width - 1)).toBeCloseTo(Math.sqrt(0.1));
  });

  it.each([[0, 1], [1, 0]])('combines compressed lanes %i and %i before painting and leaves an empty row blank', (first, second) => {
    const part = { ...chunk, start: Float64Array.of(0, 0), end: Float64Array.of(S, S / 4) };
    shown({ overview: true, data: { ...data, chunks: [part] }, rows: {
      rows: Array.from({ length: 128 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` })),
      placements: new Map([[part.key, { row: Uint32Array.of(first, second) }]]),
    } });
    const picture = screen.getByRole('slider').querySelector('canvas')!;
    expect(picturePixels(picture).painted()).toEqual([0]);
    expect(picturePixels(picture).at(0, 0)[3]).toBe(255);
  });

  function setup(time: [number, number] = [100 * S, 110 * S]) {
    const view = new TimelineViewStore({ time });
    const rendered = shown({ view, overview: true, leastSpan: 2 * S });
    const strip = screen.getByRole('slider', { name: /^전체 기간/u });
    const track = strip.querySelector<HTMLElement>('[data-timeline-track]')!;
    const at = (clientX: number) => ({ clientX, pointerId: 1, button: 0, buttons: 1 });
    const down = (x: number, target = track) => fireEvent.pointerDown(target, at(x));
    const move = (x: number) => { fireEvent.pointerMove(track, at(x)); flush(); };
    const up = (x: number) => { fireEvent.pointerUp(track, { ...at(x), buttons: 0 }); flush(); };
    return { ...rendered, view, strip, track, down, move, up, time };
  }

  it.each([1, 2])('paints the last of 128 lanes inside its backing store at ratio %i', ratio => {
    vi.stubGlobal('devicePixelRatio', ratio);
    const last = { ...chunk, start: Float64Array.of(0), end: Float64Array.of(S) };
    shown({ overview: true, data: { ...data, chunks: [last] }, rows: {
      rows: Array.from({ length: 128 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` })),
      placements: new Map([[last.key, { row: Uint32Array.of(127) }]]),
    } });
    const picture = screen.getByRole('slider').querySelector('canvas')!;
    const lastLine = (picture.height - 1) * picture.width;
    expect(picturePixels(picture).painted()).toEqual(Array.from({ length: ratio }, (_, x) => lastLine + x));
  });

  it('draws a compressed row gap beneath a bar in its neighbouring lane', () => {
    const bar = { ...chunk, start: Float64Array.of(0), end: Float64Array.of(S) };
    shown({ overview: true, data: { ...data, chunks: [bar], gaps: [{ from: 0, to: S, rowIds: ['r0'] }] },
      rows: {
        rows: Array.from({ length: 128 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` })),
        placements: new Map([[bar.key, { row: Uint32Array.of(1) }]]),
      },
    });
    const strip = screen.getByRole('slider'), picture = strip.querySelector('canvas')!;
    const gap = strip.querySelector<HTMLElement>('[data-timeline-status="gap"]')!;
    expect(gap.style.getPropertyValue('--timeline-status-top')).toBe('0%');
    expect(gap.style.getPropertyValue('--timeline-status-height')).toBe(`${100 / 64}%`);
    expect(gap.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(picturePixels(picture).painted()).toEqual([0]);
  });

  it('draws the exact window and ignores a two-pixel tremble on it', () => {
    const { view, time, track, down, move, up } = setup();
    const frame = track.querySelector<HTMLElement>('[data-timeline-window]')!;
    expect(parseFloat(track.style.getPropertyValue('--timeline-window-width'))).toBe(10);
    down(105, frame); move(107); up(107);
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it.each([24, 48].flatMap(hours => [false, true].flatMap(right =>
    (['start', 'window', 'end'] as const).map(grip => [hours, right, grip] as const),
  )))('places exact lines over an indicated time at %i h (right border=%s, %s)', (hours, right, grip) => {
    const span = hours * 3600 * S, duration = 20 * 60 * S, width = 930;
    const initial = right ? [span - duration, span] as const : [0, duration] as const;
    const drop = right ? span - duration / 2 : duration / 2;
    const view = new TimelineViewStore({ time: initial });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('overflow-y-auto') ? width + GUTTER : 0;
    });
    shown({ view, overview: true, data: { ...data, domain: [0, span], chunks: [], gaps: [{ from: drop, to: drop + S }] } });
    const track = screen.getByRole('slider').querySelector<HTMLElement>('[data-timeline-track]')!;
    const zone = track.querySelector<HTMLElement>(grip === 'window' ? '[data-timeline-window]' : `[data-timeline-edge="${grip}"]`)!;
    const left = parseFloat(zone.style.getPropertyValue('--timeline-zone-left'));
    const reach = parseFloat(zone.style.getPropertyValue('--timeline-zone-width'));
    expect(reach + 0.000001).toBeGreaterThanOrEqual(grip === 'window' ? 12 : 10);
    expect(left + reach).toBeLessThanOrEqual(width + 16);
    expect(track.querySelector('[data-timeline-status="gap"]')).toBeInTheDocument();
    const hit = drop * width / span;
    const edge = Math.abs(left - hit) >= Math.abs(left + reach - hit) ? left : left + reach;
    const at = { pointerId: 1, buttons: 1 };
    fireEvent.pointerDown(zone, { ...at, clientX: edge });
    fireEvent.pointerMove(track, { ...at, clientX: edge + 2 });
    expect(view.get().time).toEqual(initial);
    fireEvent.pointerMove(track, { ...at, clientX: hit });
    fireEvent.pointerUp(track, { ...at, clientX: hit, buttons: 0 }); flush();
    const line = parseFloat(track.style.getPropertyValue('--timeline-window-left'));
    const end = line + parseFloat(track.style.getPropertyValue('--timeline-window-width'));
    if (grip === 'start') expect(line).toBeCloseTo(hit);
    else if (grip === 'end') expect(end).toBeCloseTo(hit);
    else {
      expect(line).toBeLessThanOrEqual(hit + 0.000001);
      expect(end).toBeGreaterThanOrEqual(hit - 0.000001);
      expect(end - line).toBeCloseTo(duration * width / span);
    }
  });

  it.each((['plot', 'axis', 'names', 'strip pointer', 'strip key'] as const).flatMap(surface =>
    [true, false].map(primary => [surface, primary] as const),
  ))('cancels %s on a page press (primary=%s) and releases every listener', (surface, isPrimary) => {
    const { view, strip, track, down, move, time } = setup();
    const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener');
    const on = surface === 'axis' ? region().querySelector('canvas[aria-hidden]')! : surface === 'strip pointer' ? track : canvas();
    const capture = new Set<number>();
    Object.assign(on, {
      setPointerCapture: (id: number) => capture.add(id),
      hasPointerCapture: (id: number) => capture.has(id),
      releasePointerCapture: (id: number) => capture.delete(id),
    });
    if (surface === 'strip key') {
      fireEvent.keyDown(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    } else if (surface === 'strip pointer') {
      down(300); move(320);
    } else {
      const x = surface === 'names' ? 20 : GUTTER + 140;
      const start = { clientX: x, clientY: 12, pointerId: 1, buttons: 1, shiftKey: true };
      fireEvent.pointerDown(on, start);
      fireEvent.pointerMove(on, { ...start, clientX: x + 40, clientY: 52 });
    }
    expect(view.get()).not.toMatchObject({ time, rowHeight: 24 });
    expect(capture.size).toBe(surface === 'strip key' ? 0 : 1);
    fireEvent.pointerDown(document.body, { pointerId: 8, buttons: 1, isPrimary });
    fireEvent.pointerUp(track, { pointerId: 1 });
    flush();
    expect(view.get()).toMatchObject({ time, rowHeight: 24 });
    expect(view.steps.canGoBack()).toBe(false);
    expect(capture.size).toBe(0);
    const installed = add.mock.calls.filter(([, , options]) => options === true);
    expect(installed.length).toBeGreaterThan(0);
    expect(remove.mock.calls).toEqual(expect.arrayContaining(installed));
  });

  it('consumes the contact that cancels a hand and recovers a missed release on the same pointer', () => {
    const { view, time, track, down, move, up } = setup();
    down(200); move(220);
    fireEvent.pointerDown(track, { pointerId: 8, button: 0, buttons: 1, clientX: 300 });
    flush();
    expect(view.get().time).toEqual(time);
    fireEvent.pointerMove(track, { pointerId: 8, buttons: 1, clientX: 330 });
    fireEvent.pointerUp(track, { pointerId: 8, clientX: 330 });
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
    down(200); move(220);
    down(300); up(300);
    expect(view.get().time).toEqual([295 * S, 305 * S]);
    expect(view.steps.canGoBack()).toBe(true);
    fireEvent.keyDown(region(), { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(view.get().time).toEqual(time);
  });

  it.each(['view.drag', 'range.pick'] as const)('projects a wheel resolved to %s on both surfaces', gesture => {
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
    shown({ view, overview: true, gestureOf: () => gesture });
    for (const surface of [canvas(), screen.getByRole('slider')]) {
      const before = view.get().time;
      expect(fireEvent.wheel(surface, { clientX: 300, deltaY: 40 })).toBe(gesture === 'range.pick');
      flush();
      if (gesture === 'view.drag') expect(view.get().time).not.toEqual(before);
      else expect(view.get().time).toEqual(before);
    }
  });

  it.each(['plot wheel', 'second pointer', 'window blur', 'hidden document'] as const)('arbitrates a strip hold with %s', input => {
    const { view, down, move, up, time, track } = setup();
    const capture = new Set<number>();
    Object.assign(track, {
      setPointerCapture: (id: number) => capture.add(id),
      hasPointerCapture: (id: number) => capture.has(id),
      releasePointerCapture: (id: number) => capture.delete(id),
    });
    down(300); move(320);
    const draft = view.get().time;
    if (input === 'plot wheel') {
      fireEvent.wheel(canvas(), { shiftKey: true, deltaX: 100 });
      expect(capture.has(1)).toBe(true);
      expect(view.get().time).toEqual(draft);
      up(320);
      expect(view.steps.canGoBack()).toBe(true);
      fireEvent.keyDown(region(), { key: 'z', code: 'KeyZ', ctrlKey: true });
    } else if (input === 'second pointer') {
      fireEvent.pointerDown(canvas(), { ...point(50), pointerId: 8, buttons: 1, pointerType: 'touch', isPrimary: false });
    } else if (input === 'window blur') {
      fireEvent.blur(window);
    } else {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
    }
    flush();
    expect(capture.size).toBe(0);
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('cancels a held overview key when the strip is removed', () => {
    const { view, strip, rerender, time } = setup();
    act(() => { strip.focus(); });
    fireEvent.keyDown(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    flush();
    expect(view.get().time).not.toEqual(time);
    rerender(tree({ view }));
    flush();
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
    expect(region()).toHaveFocus();
  });

  it('ignores repeats after Escape until a fresh Right press', () => {
    const { strip, view, time } = setup();
    const right = { key: 'ArrowRight', code: 'ArrowRight' };
    act(() => { strip.focus(); });
    fireEvent.keyDown(strip, right);
    expect(view.get().time).toEqual([102.5 * S, 112.5 * S]);
    fireEvent.keyDown(strip, { ...right, repeat: true });
    expect(view.get().time).toEqual([105 * S, 115 * S]);
    fireEvent.keyDown(strip, { key: 'Escape', code: 'Escape' });
    for (let repeat = 0; repeat < 2; repeat++) fireEvent.keyDown(strip, { ...right, repeat: true });
    fireEvent.keyUp(strip, right);
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
    fireEvent.keyDown(strip, right);
    fireEvent.keyUp(strip, right);
    expect(view.get().time).toEqual([102.5 * S, 112.5 * S]);
    expect(view.steps.canGoBack()).toBe(true);
  });

  function takeView(surface: 'plot' | 'axis' | 'names' | 'strip pointer' | 'strip key', ui: ReturnType<typeof setup>) {
    const right = { key: 'ArrowRight', code: 'ArrowRight' };
    if (surface === 'strip key') {
      act(() => { ui.strip.focus(); });
      fireEvent.keyDown(ui.strip, right);
      return () => fireEvent.keyUp(ui.strip, right);
    }
    if (surface === 'strip pointer') {
      ui.down(300); ui.move(320);
      return () => ui.up(320);
    }
    const plot = surface === 'axis' ? region().querySelector('canvas[aria-hidden]')! : canvas();
    if (surface === 'names' || surface === 'axis') {
      const start = { clientX: surface === 'names' ? 20 : GUTTER + 140, clientY: 12, pointerId: 1, buttons: 1, shiftKey: true };
      const moved = { ...start, clientX: start.clientX + 40, clientY: 52 };
      fireEvent.pointerDown(plot, start);
      fireEvent.pointerMove(plot, moved);
      return () => fireEvent.pointerUp(plot, { ...moved, buttons: 0 });
    }
    const drag = (x: number) => ({ ...point(x), shiftKey: true, buttons: 1 });
    fireEvent.pointerDown(plot, drag(212));
    fireEvent.pointerMove(plot, drag(170));
    return () => fireEvent.pointerUp(plot, { ...drag(170), buttons: 0 });
  }

  it.each(['plot', 'axis', 'names', 'strip pointer', 'strip key'] as const)('keeps undo available and ignores attempts during a %s hold', surface => {
    const ui = setup(), { view, time } = ui;
    const initial = view.get();
    const escape = () => fireEvent.keyDown(surface === 'strip key' ? ui.strip : region(), { key: 'Escape', code: 'Escape' });
    const firstRelease = takeView(surface, ui);
    const earlier = view.get();
    expect(earlier).not.toEqual(initial);
    escape();
    firstRelease();
    expect(view.get()).toEqual(initial);
    act(() => { view.set(earlier); view.set(initial, { by: 'person' }); });
    flush();
    const undo = screen.getByRole('button', { name: '보기 되돌리기' });
    expect(undo).toHaveAttribute('aria-disabled', 'false');
    const release = takeView(surface, ui);
    const draft = view.get();
    expect(draft).not.toEqual(initial);
    expect(draft).toEqual(earlier);
    expect(undo).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(undo);
    expect(view.get()).toEqual(draft);
    expect(fireEvent.keyDown(surface === 'strip key' ? ui.strip : region(), { key: 'z', code: 'KeyZ', ctrlKey: true })).toBe(true);
    expect(view.get()).toEqual(draft);
    expect(view.back()).toBeUndefined();
    expect(view.get()).toEqual(draft);
    expect(undo).toHaveAttribute('aria-disabled', 'false');
    escape();
    release();
    expect(view.get()).toEqual(initial);
    expect(undo).toHaveAttribute('aria-disabled', 'false');
    const commit = takeView(surface, ui);
    expect(view.get()).toEqual(earlier);
    commit();
    fireEvent.click(undo);
    expect(view.get().time).toEqual(time);
    expect(view.get().rowHeight).toEqual(initial.rowHeight);
    fireEvent.click(undo);
    expect(view.get()).toEqual(earlier);
    expect(undo).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps undo available when a plot press follows a wheel run that is still open', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { view, time } = setup();
      const plot = canvas();
      const undo = screen.getByRole('button', { name: '보기 되돌리기' });
      fireEvent.wheel(plot, { ctrlKey: true, deltaY: -100, clientX: GUTTER });
      flush();
      const wheeled = view.get().time;
      expect(wheeled).not.toEqual(time);
      expect(undo).toHaveAttribute('aria-disabled', 'false');
      fireEvent.pointerDown(plot, { ...point(212), shiftKey: true, buttons: 1 });
      expect(undo).toHaveAttribute('aria-disabled', 'false');
      fireEvent.click(undo);
      expect(view.get().time).toEqual(wheeled);
      fireEvent.pointerUp(plot, point(212));
      fireEvent.click(undo);
      expect(view.get().time).toEqual(time);
    } finally { vi.useRealTimers(); }
  });

  it('continues a plot drag when the time bounds change within the same query', () => {
    const ui = setup();
    const release = takeView('plot', ui);
    const draft = ui.view.get().time;
    expect(draft).not.toEqual(ui.time);
    ui.rerender(tree({ view: ui.view, overview: true, leastSpan: 2 * S, data: { ...data, domain: [0, 500 * S] } }));
    flush();
    expect(ui.view.get().time).toEqual(draft);
    expect(ui.view.steps.canGoBack()).toBe(false);
    release();
    expect(ui.view.get().time).toEqual(draft);
    expect(ui.view.steps.canGoBack()).toBe(true);
  });

  it.each([
    ['plot', 'leave'], ['plot', 'replace'],
    ['strip pointer', 'leave'], ['strip pointer', 'replace'],
    ['strip key', 'leave'], ['strip key', 'replace'],
    ['plot', 'new query'], ['strip pointer', 'new query'], ['strip key', 'new query'],
  ] as const)('hands over a %s hold on %s according to the query', (surface, action) => {
    const ui = setup(), { view, time } = ui;
    const queryChanged = action === 'new query';
    if (queryChanged) {
      act(() => { view.set({ time: [75 * S, 85 * S] }); view.set({ time }, { by: 'person' }); });
      expect(view.steps.canGoBack()).toBe(true);
    }
    const ended = vi.fn();
    view.onMove(({ phase, state }) => {
      if (phase === 'end') ended(state.time, view.limits);
    });
    const release = takeView(surface, ui);
    const draft = view.get().time;
    expect(draft).not.toEqual(time);
    const domain: TimelineData['domain'] = [0, 500 * S];
    if (action === 'leave') ui.unmount();
    else shown({ view, ariaLabel: 'Replacement', overview: true, data: { ...data, domain, revision: queryChanged ? 'next' : data.revision } });
    expect(ended).toHaveBeenCalledExactlyOnceWith(
      queryChanged ? time : draft, action === 'leave' ? null : { domain, leastSpan: undefined },
    );
    expect(view.get().time).toEqual(queryChanged ? time : draft);
    release();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(view.get().time).toEqual(queryChanged ? time : draft);
    if (action === 'leave') shown({ view, ariaLabel: 'Replacement', overview: true });
    const undo = within(screen.getByRole('region', { name: 'Replacement' })).getByRole('button', { name: '보기 되돌리기' });
    expect(undo).toHaveAttribute('aria-disabled', String(queryChanged));
    fireEvent.click(undo);
    expect(view.get().time).toEqual(time);
    expect(undo).toHaveAttribute('aria-disabled', 'true');
  });

  it.each(['code', 'reveal'] as const)('cancels a held strip draft before %s moves and ignores undo during the hold', by => {
    const { view, down, move, up, time } = setup();
    const earlier = [95 * S, 105 * S] as const;
    act(() => { view.set({ time: earlier }); view.set({ time }, { by: 'person' }); }); flush();
    down(300); move(320);
    const draft = view.get().time;
    fireEvent.click(screen.getByRole('button', { name: '보기 되돌리기' }));
    expect(view.get().time).toEqual(draft);
    if (by === 'code') act(() => { view.set({ time: [20 * S, 30 * S] }); });
    else act(() => { expect(view.revealBar('a')).toBe(true); });
    flush();
    const applied = view.get().time;
    expect(applied).toEqual([20 * S, 30 * S]);
    up(350);
    expect(view.get().time).toEqual(applied);
    fireEvent.click(screen.getByRole('button', { name: '보기 되돌리기' })); flush();
    expect(view.get().time).toEqual(earlier);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('moves and undoes on the older strip without writing to the shared view', () => {
    const view = new TimelineViewStore({ time: [100 * S, 110 * S] });
    const second: TimelineData = { ...data, domain: [500 * S, 924 * S], chunks: [] };
    render(<I18nProvider>
      <Timeline ariaLabel="Old" data={data} rows={rows} paint={paint} overview view={view} />
      <Timeline ariaLabel="New" data={second} rows={rows} paint={paint} overview view={view} />
    </I18nProvider>);
    flush();
    const [old, current] = screen.getAllByRole('slider');
    expect(old).toHaveAttribute('aria-valuenow', String(100 * S));
    act(() => { view.set({ time: [600 * S, 610 * S] }); }); flush();
    const obsoleteTrack = old!.querySelector('[data-timeline-track]')!;
    fireEvent.pointerDown(obsoleteTrack, { ...point(50), buttons: 1 });
    fireEvent.pointerUp(obsoleteTrack, point(60));
    fireEvent.keyDown(old!, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyUp(old!, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.wheel(old!, { shiftKey: true, deltaX: 42.4 }); flush();
    expect(old).toHaveAttribute('aria-valuenow', String(234_500));
    expect(view.get().time).toEqual([600 * S, 610 * S]);
    const oldTools = within(screen.getByRole('region', { name: 'Old' }));
    const oldUndo = oldTools.getByRole('button', { name: '보기 되돌리기' });
    expect(oldUndo).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(oldUndo); flush();
    expect(old).toHaveAttribute('aria-valuenow', String(233_500));
    const all = oldTools.getByRole('button', { name: '모든 행 보기' });
    fireEvent.click(all); flush();
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(view.get().rowHeight).toBe(24);
    fireEvent.keyDown(current!, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyUp(current!, { key: 'ArrowRight', code: 'ArrowRight' }); flush();
    expect(view.get().time).toEqual([602_500, 612_500]);
    fireEvent.wheel(current!, { shiftKey: true, deltaX: 42.4 }); flush();
    expect(view.get().time).toEqual([603_500, 613_500]);
    const currentTrack = current!.querySelector('[data-timeline-track]')!;
    fireEvent.pointerDown(currentTrack, { clientX: 200, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(currentTrack, { clientX: 203, pointerId: 1 });
    flush();
    expect(view.get().time).toEqual([698 * S, 708 * S]);
    expect(old).toHaveAttribute('aria-valuenow', String(233_500));
  });

  it('extends both resize targets outside an exact frame and leaves its middle movable', () => {
    const { view, strip, track, down, up } = setup();
    const window = strip.querySelector<HTMLElement>('[data-timeline-window]')!;
    const start = track.querySelector<HTMLElement>('[data-timeline-edge="start"]')!;
    const end = track.querySelector<HTMLElement>('[data-timeline-edge="end"]')!;
    const frame = track.querySelector('[data-timeline-frame]')!;
    expect(track.style.getPropertyValue('--timeline-window-width')).toBe('10px');
    expect(start.style.getPropertyValue('--timeline-zone-left')).toBe('89px');
    expect(end.style.getPropertyValue('--timeline-zone-left')).toBe('111px');
    expect(window.style.getPropertyValue('--timeline-zone-width')).toBe('12px');
    expect(frame.firstElementChild).toHaveClass('w-px');
    expect(frame.lastElementChild).toHaveClass('w-px');
    for (const edge of [start, end]) {
      expect(edge.style.getPropertyValue('--timeline-zone-width')).toBe('10px');
      expect(edge.lastElementChild).toHaveClass('h-4', 'w-1');
    }
    down(89, start); up(102);
    expect(view.get().time).toEqual([102 * S, 110 * S]);
    down(123, end); up(112);
    expect(view.get().time).toEqual([102 * S, 112 * S]);
    down(107, window); up(111);
    expect(view.get().time).toEqual([106 * S, 116 * S]);
  });

  it('places keyboard focus styling on the window and keeps focus through a pointer drag', () => {
    const { view, strip, down, up } = setup();
    const window = strip.querySelector<HTMLElement>('[data-timeline-window]')!;
    const frame = strip.querySelector('[data-timeline-frame]')!;
    act(() => { strip.focus(); });
    expect(document.activeElement === strip).toBe(true);
    expect(strip.className).not.toContain('focus-visible:outline-2');
    expect(frame).toHaveClass('group-[:focus-visible:not([data-pointer-focus])]/timeline-overview:outline-2', 'outline-offset-0');
    expect(strip).not.toHaveAttribute('data-pointer-focus');
    act(() => { region().focus(); });
    down(105, window); up(109);
    expect(document.activeElement === strip).toBe(true);
    expect(strip).toHaveAttribute('data-pointer-focus');
    fireEvent.keyDown(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyUp(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(view.get().time).toEqual([106_500, 116_500]);
    expect(strip).not.toHaveAttribute('data-pointer-focus');
  });

  it('centres the duration beside the 64 px picture', () => {
    const { strip, track } = setup([0, 20 * S]);
    const duration = within(strip).getByText('화면 20초');
    expect(duration.parentElement === track).toBe(true);
    expect(duration).toHaveClass('end-full', 'top-1/2', '-translate-y-1/2');
    expect(track.querySelector('canvas')?.height).toBe(64);
  });

  it.each([false, true])('shares the plot origin after narrow horizontal scrolling (fill=%s)', fill => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('overflow-x-auto')) return 260;
      // The shared 352 px content includes the overview inset and the row scrollbar.
      return this.classList.contains('overflow-y-auto') ? 329 : 0;
    });
    shown({ overview: true, fill });
    const plot = canvas();
    const viewport = plot.closest<HTMLElement>('.overflow-x-auto')!;
    const track = screen.getByRole('slider').querySelector<HTMLElement>('[data-timeline-track]')!;
    viewport.scrollLeft = 47;
    fireEvent.scroll(viewport);
    // jsdom does not lay out descendants. The scroll displacement applies only inside its content box.
    const left = (element: HTMLElement, inset: number) => inset - (viewport.contains(element) ? viewport.scrollLeft : 0);
    expect(left(track, GUTTER)).toBe(left(plot, 0) + GUTTER);
    expect(track.style.getPropertyValue('--timeline-window-width')).toBe(`${329 - GUTTER}px`);
  });

  it.each(['pointer', 'key'] as const)('enables toolbar undo at the end of a %s move', input => {
    const { view, strip, down, move, up, time } = setup();
    const undo = screen.getByRole('button', { name: '보기 되돌리기' });
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    expect(undo).toHaveAccessibleDescription('되돌릴 확대나 이동이 없습니다');
    if (input === 'pointer') {
      down(105, strip.querySelector<HTMLElement>('[data-timeline-window]')!);
      expect(undo).toHaveAttribute('aria-disabled', 'true');
      move(127);
      expect(undo).toHaveAttribute('aria-disabled', 'true');
      up(127);
    } else {
      act(() => { strip.focus(); });
      fireEvent.keyDown(strip, { key: 'ArrowRight', code: 'ArrowRight' });
      expect(undo).toHaveAttribute('aria-disabled', 'true');
      fireEvent.keyUp(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    }
    expect(undo).toHaveAttribute('aria-disabled', 'false');
    if (input === 'pointer') fireEvent.click(undo);
    else fireEvent.keyDown(strip, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(view.get().time).toEqual(time);
  });

  it('keeps the exact width and grab offset inside the frame', () => {
    const { view, strip, track, down, move, up, time } = setup();
    const window = strip.querySelector<HTMLElement>('[data-timeline-window]')!;
    expect(track.style.getPropertyValue('--timeline-window-width')).toBe('10px');
    down(102, window); flush();
    expect(view.get().time).toEqual(time);
    move(106);
    expect(view.get().time).toEqual([104 * S, 114 * S]);
    up(106);
    expect(view.get().time).toEqual([104 * S, 114 * S]);
  });

  it('centres on a track press and continues from there', () => {
    const { view, down, move, up } = setup();
    down(200); flush();
    expect(view.get().time).toEqual([195 * S, 205 * S]);
    move(220); up(220);
    expect(view.get().time).toEqual([215 * S, 225 * S]);
  });

  it.each([
    ['start', 95, 150, [108 * S, 110 * S]],
    ['end', 115, 70, [100 * S, 102 * S]],
  ] as const)('resizes the %s edge without crossing the minimum span', (edge, from, to, expected) => {
    const { view, strip, down, move, up } = setup();
    down(from, strip.querySelector<HTMLElement>(`[data-timeline-edge="${edge}"]`)!);
    move(to); up(to);
    expect(view.get().time).toEqual(expected);
  });

  it('stops at both period borders and records one step for multiple frames', () => {
    const { view, strip, down, move, up, time } = setup();
    down(102, strip.querySelector<HTMLElement>('[data-timeline-window]')!);
    move(-100);
    expect(view.get().time).toEqual([0, 10 * S]);
    move(800); up(800);
    expect(view.get().time).toEqual([414 * S, 424 * S]);
    fireEvent.keyDown(strip, { key: 'z', code: 'KeyZ', ctrlKey: true }); flush();
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('records no undo on a still press', () => {
    const { view, strip, down, up } = setup();
    down(102, strip.querySelector<HTMLElement>('[data-timeline-window]')!);
    up(102);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it.each(['Escape', 'pointerCancel', 'lostPointerCapture'] as const)('restores the original time on %s', method => {
    const { view, strip, track, down, move, time } = setup();
    down(200); move(222);
    if (method === 'Escape') fireEvent.keyDown(strip, { key: 'Escape' });
    else fireEvent[method](track, { pointerId: 1 });
    flush();
    expect(view.get().time).toEqual(time);
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('moves the window and both ends from the same tab stop', () => {
    const { view, strip } = setup();
    act(() => { strip.focus(); });
    for (const [keys, expected] of [
      [{ key: 'ArrowRight', code: 'ArrowRight' }, [102_500, 112_500]],
      [{ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }, [105_000, 112_500]],
      [{ key: '>', code: 'Period', shiftKey: true }, [105_000, 114_375]],
    ] as const) {
      fireEvent.keyDown(strip, keys);
      fireEvent.keyUp(strip, keys); flush();
      expect(view.get().time).toEqual(expected);
    }
    expect(strip).toHaveFocus();
  });

  it('leaves browser history keys alone and commits the end-handle key on release', () => {
    const { view, strip, time } = setup();
    expect(fireEvent.keyDown(strip, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true })).toBe(true);
    expect(view.get().time).toEqual(time);
    expect(strip).toHaveAccessibleDescription(expect.stringContaining('Shift+, / Shift+.'));
    expect(region()).toHaveAccessibleDescription(expect.stringContaining('Shift+, / Shift+.'));
    const key = { key: '<', code: 'Comma', shiftKey: true };
    expect(fireEvent.keyDown(strip, key)).toBe(false);
    expect(view.get().time).toEqual([100 * S, 107_500]);
    expect(view.steps.canGoBack()).toBe(false);
    fireEvent.keyUp(strip, key);
    expect(view.steps.canGoBack()).toBe(true);
  });

  it('moves a two-millisecond window by the one-millisecond keyboard floor', () => {
    const view = new TimelineViewStore({ time: [100, 102] });
    shown({ view, overview: true });
    const strip = screen.getByRole('slider');
    const right = { key: 'ArrowRight', code: 'ArrowRight' };
    fireEvent.keyDown(strip, right);
    fireEvent.keyUp(strip, right);
    expect(view.get().time).toEqual([101, 103]);
  });

  it('updates the shared moving time during a drag', () => {
    const { view, down, move } = setup();
    const followed = vi.fn(() => view.movingTime);
    const stop = view.subscribe(followed, { when: 'frame' });
    down(300); move(320);
    expect(followed).toHaveLastReturnedWith([315 * S, 325 * S]);
    stop();
  });

  it('uses the timeline wheel bindings and holds the spoken value until pointer release', () => {
    const { view, strip, down, move, up } = setup([100 * S, 200 * S]);
    fireEvent.wheel(strip, { shiftKey: true, deltaX: 42.4 }); flush();
    expect(view.get().time).toEqual([110 * S, 210 * S]);
    fireEvent.wheel(strip, { ctrlKey: true, deltaY: -100 }); flush();
    const time = view.get().time!;
    expect(time[1] - time[0]).toBeCloseTo(100 * S * Math.exp(-0.2));
    const announcement = strip.getAttribute('aria-valuetext');
    down(300); move(310);
    expect(strip.getAttribute('aria-valuetext')).toBe(announcement);
    up(310);
    expect(strip.getAttribute('aria-valuetext')).not.toBe(announcement);
  });

  it('redraws the picture for data but never for a moving window', () => {
    const { strip, down, move, up, rerender, view } = setup();
    const picture = strip.querySelector('canvas')!;
    const draw = () => picturePixels(picture).writes;
    const before = draw();
    expect(before).toBeGreaterThan(0);
    expect(picturePixels(picture).at(10, 0)[3]).toBe(255);
    down(200); move(300); up(300);
    expect(draw()).toBe(before);
    const fresh = { ...chunk, start: Float64Array.of(30 * S, 90 * S, 200 * S), end: Float64Array.of(80 * S, 110 * S, 300 * S) };
    rerender(tree({ view, overview: true, data: { ...data, chunks: [fresh] } }));
    expect(strip).not.toHaveAccessibleDescription(expect.stringContaining('읽는 중'));
    expect(draw()).toBe(before + 1);
    expect(picturePixels(picture).at(10, 0)).toEqual([0, 0, 0, 0]);
    expect(picturePixels(picture).at(30, 0)[3]).toBe(255);
  });

  it.each(['plot drag', 'plot wheel', 'strip drag'] as const)('moves the strip frame during %s without rendering Timeline or painting the picture', async gesture => {
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
    const describeBar = vi.fn(() => 'Selected bar');
    shown({ view, overview: true, selectedBarId: 'c', describeBar });
    const strip = screen.getByRole('slider'), picture = strip.querySelector('canvas')!;
    const track = strip.querySelector<HTMLElement>('[data-timeline-track]')!;
    const frame = () => parseFloat(track.style.getPropertyValue('--timeline-window-left'));
    const spoken = strip.getAttribute('aria-valuetext');
    const paints = () => picturePixels(picture).writes;
    const before = paints();
    expect(before).toBeGreaterThan(0);
    expect(describeBar).toHaveBeenCalled();
    describeBar.mockClear();
    const plot = canvas();
    const down = (x: number) => ({ ...point(x), shiftKey: true, buttons: 1 });
    const stripPoint = (clientX: number) => ({ clientX, pointerId: 1, buttons: 1 });
    if (gesture === 'plot drag') fireEvent.pointerDown(plot, down(150));
    if (gesture === 'strip drag') fireEvent.pointerDown(track.querySelector('[data-timeline-window]')!, stripPoint(150));
    for (const x of [130, 110]) {
      const previous = frame();
      if (gesture === 'plot drag') fireEvent.pointerMove(plot, down(x));
      if (gesture === 'plot wheel') fireEvent.wheel(plot, { ctrlKey: true, deltaY: -80, clientX: GUTTER + x, clientY: 12 });
      if (gesture === 'strip drag') fireEvent.pointerMove(track, stripPoint(x));
      act(() => {
        const tasks = [...queue.values()];
        queue.clear();
        tasks.forEach(run => run(0));
      });
      expect(frame()).not.toBe(previous);
      const [from, to] = view.movingTime!;
      expect(frame()).toBeCloseTo(from / S);
      expect(parseFloat(track.style.getPropertyValue('--timeline-window-width'))).toBeCloseTo((to - from) / S);
      expect(parseFloat(track.style.getPropertyValue('--timeline-outside-end'))).toBeCloseTo(424 - to / S);
      if (gesture !== 'plot wheel') expect(strip.getAttribute('aria-valuetext')).toBe(spoken);
    }
    if (gesture === 'plot drag') fireEvent.pointerUp(plot, { ...down(110), buttons: 0 });
    if (gesture === 'strip drag') fireEvent.pointerUp(track, { ...stripPoint(110), buttons: 0 });
    if (gesture === 'plot wheel') await act(async () => { await new Promise(resolve => setTimeout(resolve, WHEEL_REST_MS)); });
    flush();
    expect(view.steps.canGoBack()).toBe(true);
    expect(strip.getAttribute('aria-valuetext')).not.toBe(spoken);
    expect(describeBar).not.toHaveBeenCalled();
    expect(paints()).toBe(before);
  });

  it.each(['one', 'two'])('publishes the replacement bitmap and its coverage together (revision %s)', revision => {
    const props = { overview: true }, { rerender } = shown(props);
    const strip = screen.getByRole('slider'), picture = strip.querySelector('canvas')!;
    const columns = () => picturePixels(picture).painted(0);
    const width = vi.spyOn(picture, 'width', 'set');
    const revised = { ...chunk, start: Float64Array.of(30 * S, 90 * S, 200 * S), end: Float64Array.of(80 * S, 110 * S, 300 * S) };
    const nextPaint = { ...paint, palette: [...paint.palette].reverse() };
    const next = { ...data, revision, chunks: [revised] };
    expect(columns()).toContain(10);
    rerender(tree({ ...props, data: next, paint: nextPaint }));
    expect(columns()).not.toContain(10);
    expect(columns()).toContain(45);
    expect(strip.querySelector('[data-timeline-status="loading"]')).toBeNull();
    expect(strip).not.toHaveAccessibleDescription(expect.stringContaining('읽는 중'));
    expect(within(region()).queryByText('읽는 중')).toBeNull();
    width.mockClear();
    rerender(tree({ ...props, data: { ...next, gaps: [{ from: 20 * S, to: 22 * S, rowIds: ['r0'] }] }, paint: nextPaint }));
    expect(strip.querySelector('[data-timeline-status="gap"]')).toBeInTheDocument();
    expect(strip).toHaveAccessibleDescription(expect.stringContaining('데이터 없음'));
    expect(within(region()).getAllByText('데이터 없음').some(node => !strip.contains(node))).toBe(true);
    expect(width).not.toHaveBeenCalled();
    const partial = { ...next, chunks: [{ ...revised, to: 300 * S }] };
    rerender(tree({ ...props, data: partial, paint: nextPaint }));
    width.mockClear();
    rerender(tree({ ...props, data: { ...partial, failed: [{ from: 300 * S, to: 424 * S }] }, paint: nextPaint }));
    expect(strip.querySelector('[data-timeline-status="failed"]')).toBeInTheDocument();
    expect(strip.querySelector('[data-timeline-status="loading"]')).toBeNull();
    expect(strip).toHaveAccessibleDescription(expect.stringContaining('읽지 못함'));
    expect(within(region()).getAllByText('읽지 못함').some(node => !strip.contains(node))).toBe(true);
    expect(width).not.toHaveBeenCalled();
  });

  it('redraws covered data at the narrower width without a loading interval', () => {
    let width = 600;
    const observers = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly run: () => void) {}
      observe() { observers.add(this.run); }
      disconnect() { observers.delete(this.run); }
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('overflow-y-auto') ? width : 0;
    });
    shown({ overview: true });
    const strip = screen.getByRole('slider'), picture = strip.querySelector('canvas')!;
    expect(picture.width).toBe(424);
    width = 352;
    act(() => { observers.forEach(run => run()); });
    expect(picture.width).toBe(176);
    expect(strip.querySelector('[data-timeline-status]')).toBeNull();
    expect(within(region()).queryByText('읽는 중')).toBeNull();
  });

  it.each(['earlier', 'later'])('matches a full count after the %s chunk arrives second, is replaced, then removed', last => {
    const later = { ...chunk, from: 200 * S, start: Float64Array.of(220 * S, 250 * S, 270 * S), end: Float64Array.of(240 * S, 260 * S, 310 * S) };
    const early = { ...chunk, key: 'early', to: 200 * S, end: Float64Array.of(40 * S, 90 * S, 200 * S) };
    const first = last === 'earlier' ? later : early;
    const start = vi.fn(() => first.start);
    const original = { ...first, get start() { return start(); } };
    const basis = { ...rows, placements: new Map([...rows.placements, ['early', { row: Uint32Array.of(0, 1, 2) }]]) };
    const size = { width: 173, height: 64, ratio: 1 };
    function snapshot(pixels: OverviewCells) {
      const cells: number[][] = [];
      pixels.paint(size.width, (...cell) => cells.push(cell));
      return cells;
    }
    const initial = countOverview({ ...data, chunks: [original] }, basis, paint, size);
    start.mockClear();
    const full = { ...data, chunks: last === 'earlier' ? [early, original] : [original, later] };
    const arrived = countOverview(full, basis, paint, size, initial);
    expect(arrived.cells).toBe(initial.cells);
    expect(start).not.toHaveBeenCalled();
    expect(snapshot(arrived.cells)).toEqual(snapshot(countOverview(full, basis, paint, size).cells));
    const replaced = { ...full, chunks: full.chunks.map(part => part === original ? part : { ...part, end: part.start }) };
    const replacement = countOverview(replaced, basis, paint, size, arrived);
    expect(snapshot(replacement.cells)).toEqual(snapshot(countOverview(replaced, basis, paint, size).cells));
    const removed = { ...full, chunks: [original] };
    const remaining = countOverview(removed, basis, paint, size, replacement);
    expect(snapshot(remaining.cells)).toEqual(snapshot(countOverview(removed, basis, paint, size).cells));
    expect([...remaining.chunks.keys()]).toEqual([original]);
  });
});

it.each([['b', 48], ['c', 0]])('keeps only a previously visible selected row on shrink (%s)', (selectedBarId, expected) => {
  const basis: TimelineRows = { ...rows, placements: new Map([['k', { row: Uint32Array.of(0, 2, 3) }]]),
    rows: [...rows.rows, { id: 'r3', label: 'Row 3' }] };
  const view = new TimelineViewStore();
  const props = { view, rows: basis, selectedBarId, keepSelectedRowOnResize: true };
  const { rerender } = shown({ ...props, height: HEADER_HEIGHT + 72 });
  const scroller = region().querySelector('.overflow-y-auto')!;
  const time = view.get().time;
  const focus = screen.getByRole('button', { name: '확대' });
  focus.focus();
  rerender(tree({ ...props, height: HEADER_HEIGHT + 24 })); flush();
  expect(scroller.scrollTop).toBe(expected);
  expect(view.get().time).toEqual(time);
  expect(document.activeElement).toBe(focus);
  expect(screen.getByRole('button', { name: /되돌리기/u })).toHaveAttribute('aria-disabled', 'true');
});

it('uses a thicker solid outline to distinguish a maximum even on an 8 px row', () => {
  const overlays = [
    { kind: 'segments', id: 'match', segmentIds: ['a'], style: 'outline' },
    { kind: 'segments', id: 'maximum', segmentIds: ['b'], style: 'outline', weight: 'strong' },
    { kind: 'segments', id: 'minimum', segmentIds: ['c'], style: 'outline', dash: true },
  ] as const;
  shown({ view: new TimelineViewStore({ rowHeight: 8 }), overlays: overlays.map(overlay => ({ ...overlay, segmentIds: [...overlay.segmentIds] })) });
  const marks = [...logs.values()].find(ops => ops.some(([op]) => op === 'strokeRect'));
  expect(marks?.filter(([op]) => op === '=lineWidth')).toEqual([['=lineWidth', 1], ['=lineWidth', 2], ['=lineWidth', 1]]);
  expect(marks).toContainEqual(['setLineDash', [4, 3]]);
});

it.each([
  { selectedBarId: 'b', offset: 12, shrunk: 48 },
  { selectedBarId: 'b', offset: 76, shrunk: 76 },
  { selectedBarId: null, offset: 12, shrunk: 12 },
])('preserves the vertical place across repeated viewport changes ($selectedBarId at $offset)', ({ selectedBarId, offset, shrunk }) => {
  const basis: TimelineRows = {
    rows: Array.from({ length: 8 }, (_, i) => ({ id: 'r' + i, label: 'Row ' + i })),
    placements: new Map([['k', { row: Uint32Array.of(0, 2, 7) }]]),
  };
  const view = new TimelineViewStore();
  const props = { view, rows: basis, selectedBarId, keepSelectedRowOnResize: true };
  const { rerender } = shown({ ...props, height: HEADER_HEIGHT + 72 });
  const scroller = region().querySelector('.overflow-y-auto')!;
  scroller.scrollTop = offset;
  fireEvent.scroll(scroller);
  flush();
  const resize = (height: number, expected: number) => {
    rerender(tree({ ...props, height: HEADER_HEIGHT + height }));
    flush();
    expect(scroller.scrollTop).toBe(expected);
  };
  resize(24, shrunk);
  resize(72, shrunk);
  resize(24, shrunk);
});

it('keeps describing the same selected bar as its row placement changes', () => {
  const unplaced = { rows: rows.rows, placements: new Map() };
  const update = (description: string, layer: TimelineRows = unplaced) => ({
    selectedBarId: 'b', rows: layer, describeBar: (id: string) => `${id} ${description}`,
  });
  const { rerender } = shown(update('waiting'));
  expect(summary()).toContain('b waiting');
  expect(screen.getByRole('status').textContent).toContain('b waiting');
  for (const status of ['unreadable', 'refused']) {
    rerender(tree(update(status)));
    flush();
    expect(summary()).toContain(`b ${status}`);
    expect(screen.getByRole('status').textContent).toContain(`b ${status}`);
  }
  rerender(tree(update('read', rows)));
  flush();
  expect(summary()).toContain('Row 0, Row 2');
  expect(summary()).toContain('b read');
  rerender(tree({ ...update('read'), data: { ...data, chunks: [] } }));
  flush();
  expect(summary()).toBe('고른 막대를 아직 읽지 못했습니다.');
  expect(screen.getByRole('status').textContent).toBe('');
});

it('refreshes bar descriptions without touching the canvases', () => {
  const { rerender } = shown({ describeBar: id => `old name ${id}` });
  fireEvent.pointerMove(canvas(), point(60, 0));
  flush();
  expect(screen.getByRole('tooltip')).toHaveTextContent('old name b');
  for (const description of ['old name', 'new name']) {
    logs.forEach(ops => { ops.length = 0; });
    rerender(tree({ describeBar: id => `${description} ${id}` }));
    flush();
    expect(screen.getByRole('tooltip')).toHaveTextContent(`${description} b`);
    expect([...logs.values()].flat()).toHaveLength(0);
  }
});

it('refreshes an open bar tooltip without resetting the keyboard place or folded group', () => {
  const view = new TimelineViewStore();
  const groupedRows = { ...rows, rows: rows.rows.map((row, i) => i === 1 ? { ...row, group: 'g' } : row),
    groups: [{ id: 'g', label: 'Group' }] };
  const opts = { view, rows: groupedRows, selectedBarId: 'b' };
  const { rerender } = shown({ ...opts, describeBar: id => `old name ${id}` });
  fireEvent.click(screen.getByRole('button', { name: /Group.*접기|접기.*Group/u }));
  flush();
  const plot = region();
  act(() => plot.focus());
  fireEvent.keyDown(plot, { key: 'Home' });
  flush();
  fireEvent.pointerMove(canvas(), point(60, 0));
  expect(screen.getByRole('tooltip').textContent).toContain('old name b');
  const spoken = screen.getByRole('status').textContent;
  expect(spoken).toContain('old name');
  const before = view.get();
  rerender(tree({ ...opts, describeBar: id => `refused ${id}` }));
  flush();
  expect(screen.getByRole('tooltip').textContent).toContain('refused b');
  expect(summary()).toContain('refused b');
  expect(screen.getByRole('status').textContent).toBe(spoken?.replace('old name', 'refused'));
  expect(screen.getByRole('button', { name: /Group.*펼치기|펼치기.*Group/u })).toBeInTheDocument();
  expect(document.activeElement).toBe(plot);
  expect(view.get()).toEqual(before);
});

describe('live bar description in the first commit', () => {
  type CommitSnapshot = { tooltip: string | null; status: string };
  function Probe({ onCommit, version }: { onCommit: (snapshot: CommitSnapshot) => void; version: number }) {
    useLayoutEffect(() => {
      onCommit({
        tooltip: screen.queryByRole('tooltip')?.textContent ?? null,
        status: screen.getByRole('status').textContent ?? '',
      });
    }, [onCommit, version]);
    return null;
  }

  it.each([false, true])('updates tooltip and live text on different bars in the first commit after describeBar changes (StrictMode: %s)', strict => {
    const snapshots: CommitSnapshot[] = [];
    const onRender = vi.fn();
    let version = 0;
    const wrap = (extra: Partial<TimelineProps>) => {
      const content = (
        <Profiler id="timeline" onRender={onRender}>
          {tree(extra)}
          <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
        </Profiler>
      );
      return strict ? <StrictMode>{content}</StrictMode> : content;
    };
    const { rerender } = render(wrap({ describeBar: id => `old ${id}` }));
    flush();

    // Keyboard focuses bar a (10..40s on row 0); pointer hovers bar b (50..90s on row 0).
    const plot = region();
    act(() => plot.focus());
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    flush();
    fireEvent.pointerMove(canvas(), point(60, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('old b');
    expect(screen.getByRole('status').textContent).toContain('old a');

    snapshots.length = 0;
    onRender.mockClear();
    version += 1;
    rerender(wrap({ describeBar: id => id === 'a' ? 'corrected a' : 'refused b' }));

    expect(snapshots[0]?.tooltip).toContain('refused b');
    expect(snapshots[0]?.tooltip).not.toContain('old b');
    expect(snapshots[0]?.tooltip).not.toContain('corrected a');
    expect(snapshots[0]?.status).toContain('corrected a');
    expect(snapshots[0]?.status).not.toContain('old a');
    expect(snapshots[0]?.status).not.toContain('refused b');
    // No second render caused by a passive effect after props changed.
    expect(onRender).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('clears tooltip and live text in the first commit when a bar or its data is removed (StrictMode: %s)', strict => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    const wrap = (extra: Partial<TimelineProps>) => {
      const content = (
        <>
          {tree(extra)}
          <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
        </>
      );
      return strict ? <StrictMode>{content}</StrictMode> : content;
    };
    const describeBar = (id: string) => `desc ${id}`;
    const { rerender } = render(wrap({ describeBar }));
    flush();

    // Keyboard focuses bar a; pointer hovers bar b.
    const plot = region();
    act(() => plot.focus());
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    flush();
    fireEvent.pointerMove(canvas(), point(60, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('desc b');
    expect(screen.getByRole('status').textContent).toContain('desc a');

    // Remove only bar b from placements while bar a remains.
    snapshots.length = 0;
    version += 1;
    const withoutB: TimelineRows = {
      ...rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 2), row: Uint32Array.of(0, 1) }]]),
    };
    rerender(wrap({ describeBar, rows: withoutB }));
    expect(snapshots[0]?.tooltip).toBeNull();
    expect(snapshots[0]?.status).toContain('desc a');

    // Remove all chunk data: keyboard live text also clears in the first commit.
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ describeBar, rows: withoutB, data: { ...data, chunks: [] } }));
    expect(snapshots[0]?.tooltip).toBeNull();
    expect(snapshots[0]?.status).toBe('');
  });

  it('does not trigger additional React renders while the pointer moves over one bar', () => {
    const onRender = vi.fn();
    render(
      <Profiler id="timeline-hover" onRender={onRender}>
        {tree({ describeBar: id => `desc ${id}` })}
      </Profiler>,
    );
    flush();
    onRender.mockClear();

    // First entry onto bar b renders once to show the tooltip.
    fireEvent.pointerMove(canvas(), point(55, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('desc b');
    const rendersOnEnter = onRender.mock.calls.length;
    expect(rendersOnEnter).toBeGreaterThanOrEqual(1);

    // Moving across the same bar triggers zero additional renders.
    onRender.mockClear();
    for (let second = 56; second <= 65; second++) {
      fireEvent.pointerMove(canvas(), point(second, 0));
    }
    expect(onRender).toHaveBeenCalledTimes(0);

    // Moving off the bar renders to hide the tooltip; further moves over empty space render zero times.
    fireEvent.pointerMove(canvas(), point(2, 0));
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onRender.mock.calls.length).toBeGreaterThanOrEqual(1);
    onRender.mockClear();
    for (let second = 3; second <= 7; second++) {
      fireEvent.pointerMove(canvas(), point(second, 0));
    }
    expect(onRender).toHaveBeenCalledTimes(0);
  });

  it('C1a: re-hits a resting pointer after a same-revision chunk replaces the hovered bar with another bar at that pixel', () => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    const wrap = (extra: Partial<TimelineProps>) => (
      <>
        {tree(extra)}
        <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
      </>
    );
    const describeBar = (id: string) => `desc ${id}`;
    const { rerender } = render(wrap({ describeBar }));
    flush();

    fireEvent.pointerMove(canvas(), point(60, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('desc b');

    // Replace chunk 'k' (same key and revision) with a chunk that has bar 'd' at 50..90s instead of 'b'.
    const replacedIds = ['a', 'd', 'c'];
    const replacedChunk: TimelineChunk = {
      key: 'k', from: 0, to: 100 * S, carried: 0,
      start: Float64Array.of(10 * S, 50 * S, 20 * S),
      end: Float64Array.of(40 * S, 90 * S, 60 * S),
      barId: i => replacedIds[i]!,
    };
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ describeBar, data: { ...data, chunks: [replacedChunk] } }));
    // First commit hides the retired bar 'b' without losing the resting pointer.
    expect(snapshots[0]?.tooltip).toBeNull();
    // Next exact frame re-hits the resting pixel and shows the replacement bar 'd'.
    flush();
    expect(screen.getByRole('tooltip').textContent).toContain('desc d');
    expect(screen.getByRole('tooltip').textContent).not.toContain('desc b');
  });

  it('C1b: keeps an empty bar description hidden across pointer moves and shows it when text arrives', () => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    const blankRows: TimelineRows = {
      ...rows,
      rows: rows.rows.map(row => ({ ...row, label: '' })),
    };
    const blankPaint: TimelinePaint = {
      ...paint,
      palette: paint.palette.map(entry => ({ ...entry, label: '' })),
    };
    const wrap = (extra: Partial<TimelineProps>) => (
      <>
        {tree({ rows: blankRows, paint: blankPaint, formatTimes: () => '', ...extra })}
        <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
      </>
    );
    const { rerender } = render(wrap({ describeBar: () => '' }));
    flush();

    // First and second move over the same bar with empty text must never expose an empty tooltip box.
    fireEvent.pointerMove(canvas(), point(55, 0));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), point(60, 0));
    expect(screen.queryByRole('tooltip')).toBeNull();

    // When non-empty text arrives for that resting bar, it appears in the first commit.
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ describeBar: () => 'arrived text' }));
    expect(snapshots[0]?.tooltip).toContain('arrived text');
    expect(screen.getByRole('tooltip').textContent).toContain('arrived text');
  });

  it('C2: live text is right or empty in the first commit and right after effects across moved row, copy removal, fold/reopen, and chunk replacement', () => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    const threeRows: TimelineRows = {
      rows: [
        { id: 'r0', label: 'Row 0', group: 'g1' },
        { id: 'r1', label: 'Row 1', group: 'g1' },
        { id: 'r2', label: 'Row 2' },
      ],
      groups: [{ id: 'g1', label: 'Group 1' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 2, 0) }]]),
    };
    const rowValues = {
      name: 'Val',
      of: new Map([
        ['r0', { text: 'v-r0' }],
        ['r1', { text: 'v-r1' }],
        ['r2', { text: 'v-r2' }],
        ['r-top', { text: 'v-top' }],
        ['group:g1', { text: 'v-g1' }],
      ]),
    };
    const wrap = (extra: Partial<TimelineProps>) => (
      <>
        {tree({ rows: threeRows, rowValues, describeBar: id => `bar ${id}`, ...extra })}
        <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
      </>
    );
    const { rerender } = render(wrap({}));
    flush();

    // Focus bar 'a' on r0 and hover bar 'a' on r0.
    const plot = region();
    act(() => plot.focus());
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    flush();
    // Row 0 is index 1 (below heading Group 1 at index 0).
    fireEvent.pointerMove(canvas(), point(20, 1));
    expect(screen.getByRole('status').textContent).toContain('Row 0');
    expect(screen.getByRole('tooltip').textContent).toContain('Row 0');

    // 0. Moved row (prepended row shifts r0 to index 2 while r0 stays shown as itself): right in first commit and after effects.
    snapshots.length = 0;
    version += 1;
    const shiftedRows: TimelineRows = {
      rows: [{ id: 'r-top', label: 'Top' }, ...threeRows.rows],
      groups: threeRows.groups,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(1, 3, 1) }]]),
    };
    rerender(wrap({ rows: shiftedRows }));
    expect(snapshots[0]?.status).toContain('Row 0');
    expect(snapshots[0]?.status).toContain('v-r0');
    expect(snapshots[0]?.status).not.toContain('Top');
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 0');
    expect(screen.getByRole('status').textContent).toContain('v-r0');
    // Restore original rows before next checks.
    rerender(wrap({ rows: threeRows }));
    flush();
    fireEvent.pointerMove(canvas(), point(20, 1));
    expect(screen.getByRole('tooltip').textContent).toContain('Row 0');

    // 1. Copy of 'a' on r0 removed (only r2 survives): first commit is empty (never Row 0), right after effects is Row 2; pointer hides vanished r0 copy.
    snapshots.length = 0;
    version += 1;
    const onlyR2: TimelineRows = {
      ...threeRows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(2, 0) }]]),
    };
    rerender(wrap({ rows: onlyR2 }));
    expect(snapshots[0]?.status).toBe('');
    expect(snapshots[0]?.tooltip).toBeNull();
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 2');
    expect(screen.getByRole('status').textContent).not.toContain('Row 0');

    // 2. Bar 'a' moves back to r0 (child of g1), then g1 folds -> first commit is empty, right after effects announces folded heading & group value.
    rerender(wrap({ rows: { ...threeRows, placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(0, 0) }]]) } }));
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 0');
    snapshots.length = 0;
    version += 1;
    rerender(wrap({
      rows: { ...threeRows, placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(0, 0) }]]) },
      collapsedGroups: new Set(['g1']),
    }));
    expect(snapshots[0]?.status).toBe('');
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 0');
    expect(screen.getByRole('status').textContent).toContain('v-g1');

    // 3. Reopen g1 -> first commit is empty, right after effects resolves back to child r0 and its value.
    snapshots.length = 0;
    version += 1;
    rerender(wrap({
      rows: { ...threeRows, placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(0, 0) }]]) },
      collapsedGroups: new Set(),
    }));
    expect(snapshots[0]?.status).toBe('');
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 0');
    expect(screen.getByRole('status').textContent).toContain('v-r0');
    expect(screen.getByRole('status').textContent).not.toContain('v-g1');

    // 4. Chunk replaced (same revision) with same bar ID 'a' at index 1 instead of 0 -> first commit is empty, right after effects announces 'bar a'.
    const sameBarIds = ['z', 'a'];
    const sameBarChunk: TimelineChunk = {
      key: 'k', from: 0, to: 100 * S, carried: 0,
      start: Float64Array.of(5 * S, 10 * S),
      end: Float64Array.of(8 * S, 40 * S),
      barId: i => sameBarIds[i]!,
    };
    const sameBarRows: TimelineRows = {
      ...threeRows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(1, 0) }]]),
    };
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ data: { ...data, chunks: [sameBarChunk] }, rows: sameBarRows, collapsedGroups: new Set() }));
    expect(snapshots[0]?.status).toBe('');
    flush();
    expect(screen.getByRole('status').textContent).toContain('bar a');
    expect(screen.getByRole('status').textContent).toContain('Row 0');

    // 5. Chunk replaced (same revision) with another bar ID 'x' at index 1 (and no 'a') -> first commit and after effects are both empty, never 'bar x'.
    const otherBarIds = ['z', 'x'];
    const otherBarChunk: TimelineChunk = {
      key: 'k', from: 0, to: 100 * S, carried: 0,
      start: Float64Array.of(5 * S, 10 * S),
      end: Float64Array.of(8 * S, 40 * S),
      barId: i => otherBarIds[i]!,
    };
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ data: { ...data, chunks: [otherBarChunk] }, rows: sameBarRows, collapsedGroups: new Set() }));
    expect(snapshots[0]?.status).toBe('');
    flush();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('C4: reclamps a resting tooltip at the viewport edge when committed text grows after placement settled, and never reopens a closed tooltip', () => {
    const originalInnerHeight = window.innerHeight;
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 100 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    const onRender = vi.fn();
    const wrap = (extra: Partial<TimelineProps>) => (
      <Profiler id="timeline-c4" onRender={onRender}>{tree(extra)}</Profiler>
    );
    try {
      const { rerender } = render(wrap({ describeBar: () => 'short' }));
      flush();

      const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
      Object.defineProperty(tip, 'offsetWidth', { configurable: true, get: () => 120 });
      Object.defineProperty(tip, 'offsetHeight', {
        configurable: true,
        get: () => tip.textContent?.includes('overflows') ? 90 : 20,
      });

      // Hover at clientY=12 (row 0); let initial placeTooltip frame settle.
      fireEvent.pointerMove(canvas(), { ...point(60, 0), clientY: 12 });
      flush();
      expect(screen.getByRole('tooltip').textContent).toContain('short');
      expect(tip.style.top).toBe('24px');

      // Grow committed text without moving pointer or resizing.
      onRender.mockClear();
      rerender(wrap({ describeBar: () => 'a much longer description that overflows the 100px viewport edge' }));
      flush();
      expect(screen.getByRole('tooltip').textContent).toContain('a much longer description');
      // 100 - 90 - 8 = 2 -> clamped to Math.max(8, 2) = 8px.
      expect(tip.style.top).toBe('8px');
      expect(onRender).toHaveBeenCalledTimes(1);

      // Closing the tooltip (pointerLeave) stays closed even when describeBar changes again.
      fireEvent.pointerLeave(canvas());
      expect(screen.queryByRole('tooltip')).toBeNull();
      rerender(wrap({ describeBar: () => 'even newer text after leave' }));
      flush();
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
    }
  });

  it('C3: moving a folded heading with 2,048 member rows stays linear in member-ID reads', () => {
    const count = 2048;
    let idReads = 0;
    const memberRows = Array.from({ length: count }, (_, i) => {
      const value = `m-${i}`;
      return {
        get id() { idReads += 1; return value; },
        label: `M${i}`,
        group: 'g',
      };
    });
    const oneBarChunk: TimelineChunk = {
      key: 'k', from: 0, to: 100 * S, carried: 0,
      start: Float64Array.of(10 * S),
      end: Float64Array.of(90 * S),
      barId: () => 'only',
    };
    const oneBarData: TimelineData = { revision: 'v-many', domain: [0, 100 * S], chunks: [oneBarChunk] };
    const oneBarPaint: TimelinePaint = {
      palette: [{ colorToken: 'chart-series-1', label: 'Work', emphasis: false }],
      colorOf: new Map([['k', Uint8Array.of(0)]]),
    };
    const initialRows: TimelineRows = {
      rows: memberRows,
      groups: [{ id: 'g', label: 'Big Group' }],
      placements: new Map([['k', {
        bar: new Uint32Array(count),
        row: Uint32Array.from({ length: count }, (_, i) => i),
      }]]),
    };
    const { rerender } = render(tree({
      data: oneBarData, rows: initialRows, paint: oneBarPaint,
      collapsedGroups: new Set(['g']),
      describeBar: () => 'many-bar',
    }));
    flush();

    // Hover the folded heading at row 0.
    fireEvent.pointerMove(canvas(), point(50, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('many-bar');

    // Prepend one row so the folded heading shifts from index 0 to index 1.
    const shiftedRows: TimelineRows = {
      rows: [{ id: 'prepended', label: 'Prepended' }, ...memberRows],
      groups: [{ id: 'g', label: 'Big Group' }],
      placements: new Map([['k', {
        bar: new Uint32Array(count),
        row: Uint32Array.from({ length: count }, (_, i) => i + 1),
      }]]),
    };
    idReads = 0;
    rerender(tree({
      data: oneBarData, rows: shiftedRows, paint: oneBarPaint,
      collapsedGroups: new Set(['g']),
      describeBar: () => 'many-bar',
    }));
    // The prepended row, which has no bar, stands under the pointer now.
    expect(screen.queryByRole('tooltip')).toBeNull();
    // Quadratic scan was > 2,000,000 reads; linear is O(count) (~4x count across layout/fold/index).
    expect(idReads).toBeLessThan(count * 12);
  });

  it.each([null, 'a'])('stays silent while the focused bar moves, whatever other bar is selected (selected: %s)', selectedBarId => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    // 'a' is loaded but on no row; 'b' has the keyboard.
    const onRow = (row: number): TimelineRows => ({
      rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }],
      placements: new Map([['k', { bar: Uint32Array.of(1), row: Uint32Array.of(row) }]]),
    });
    const wrap = (rows: TimelineRows) => (
      <>
        {tree({ rows, selectedBarId, describeBar: id => `bar ${id}` })}
        <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
      </>
    );
    const { rerender } = render(wrap(onRow(0)));
    flush();
    const said = () => screen.getByRole('status').textContent ?? '';
    if (selectedBarId) expect(said()).toContain('bar a');
    const plot = region();
    act(() => plot.focus());
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    flush();
    expect(said()).toContain('bar b');

    snapshots.length = 0;
    version += 1;
    rerender(wrap(onRow(1)));
    expect(snapshots[0]?.status).toBe('');
    flush();
    expect(said()).toContain('Row 1');
    expect(said()).toContain('bar b');
  });

  it('gives no value of a child row once its group folded', () => {
    const grouped: TimelineRows = {
      rows: [{ id: 'r0', label: 'Row 0', group: 'g1' }],
      groups: [{ id: 'g1', label: 'Group 1' }],
      placements: new Map([['k', { bar: Uint32Array.of(0), row: Uint32Array.of(0) }]]),
    };
    const rowValues = { name: 'Val', of: new Map([['r0', { text: 'child-value' }], ['group:g1', { text: 'group-value' }]]) };
    const { rerender } = render(tree({ rows: grouped, rowValues }));
    flush();
    fireEvent.pointerMove(canvas(), point(20, 1));
    expect(screen.getByRole('tooltip').textContent).toContain('child-value');
    rerender(tree({ rows: grouped, rowValues, collapsedGroups: new Set(['g1']) }));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), point(21, 1));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), point(21, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('group-value');
  });

  it('C2 (off-screen copies): never announces row 0 in the first commit when focus moves from row 7 to rows 0 and 9', () => {
    const snapshots: CommitSnapshot[] = [];
    let version = 0;
    const tenRows = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` }));
    const oneBarChunk: TimelineChunk = {
      key: 'k', from: 0, to: 100 * S, carried: 0,
      start: Float64Array.of(10 * S),
      end: Float64Array.of(40 * S),
      barId: () => 'a',
    };
    const oneBarData: TimelineData = { revision: 'v-ten', domain: [0, 100 * S], chunks: [oneBarChunk] };
    const oneBarPaint: TimelinePaint = {
      palette: [{ colorToken: 'chart-series-1', label: 'Work', emphasis: false }],
      colorOf: new Map([['k', Uint8Array.of(0)]]),
    };
    const onRow7: TimelineRows = {
      rows: tenRows,
      placements: new Map([['k', { bar: Uint32Array.of(0), row: Uint32Array.of(7) }]]),
    };
    const onRows0And9: TimelineRows = {
      rows: tenRows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 9) }]]),
    };
    const wrap = (extra: Partial<TimelineProps>) => (
      <>
        {tree({ data: oneBarData, rows: onRow7, paint: oneBarPaint, height: 100, describeBar: id => `bar ${id}`, ...extra })}
        <Probe version={version} onCommit={snapshot => { snapshots.push(snapshot); }} />
      </>
    );
    const { rerender } = render(wrap({}));
    flush();

    // Focus the lone bar 'a' on row 7 so the viewport scrolls to row 7.
    const plot = region();
    act(() => plot.focus());
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 7');

    // Move 'a' to rows 0 and 9 while the viewport stands at row 7.
    snapshots.length = 0;
    version += 1;
    rerender(wrap({ rows: onRows0And9 }));
    expect(snapshots[0]?.status).not.toContain('Row 0');
    flush();
    expect(screen.getByRole('status').textContent).toContain('Row 9');
    expect(screen.getByRole('status').textContent).not.toContain('Row 0');
  });

  it('clears an open bar tooltip when a palette failure switches the timeline to unavailable', () => {
    const { rerender } = render(tree({ describeBar: id => `desc ${id}` }));
    flush();

    fireEvent.pointerMove(canvas(), point(60, 0));
    expect(screen.getByRole('tooltip').textContent).toContain('desc b');

    const invalid: TimelinePaint = {
      ...paint,
      palette: [{ ...itemAt(paint.palette, 0), colorToken: 'invalid-token' as 'chart-remainder' }],
    };
    rerender(tree({ describeBar: id => `desc ${id}`, paint: invalid }));
    flush();
    expect(screen.getByText('이 환경에서는 차트를 그릴 수 없습니다')).toBeVisible();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

it('clears an open gutter title and retired row text on the next frame', () => {
  const name = 'Wafer ' + 'long name '.repeat(35);
  const namedRows = { ...rows, rows: rows.rows.map((row, index) => index === 0 ? { ...row, label: name } : row) };
  const { rerender } = shown({ rows: namedRows });
  const plot = canvas();
  fireEvent.pointerMove(plot, { ...point(20), clientX: 60 });
  expect(plot).toHaveAttribute('title', name);
  rerender(tree({ rows: { rows: [], placements: new Map() } }));
  flush();
  expect(plot).not.toHaveAttribute('title', name);
  expect(region().textContent).not.toContain(name);
});

it('describes a chosen unread bar until it arrives or Escape clears it', () => {
  const onSelectBar = vi.fn();
  const { rerender } = shown({ selectedBarId: 'a', data: { ...data, chunks: [] }, onSelectBar });
  expect(summary()).toBe('고른 막대를 아직 읽지 못했습니다.');
  expect(within(region()).getByRole('status').textContent).toBe('');
  rerender(tree({ selectedBarId: 'a', onSelectBar })); flush();
  expect(summary()).toContain('Rest');
  rerender(tree({ selectedBarId: 'unread', onSelectBar })); flush();
  expect(summary()).toBe('고른 막대를 아직 읽지 못했습니다.');
  fireEvent.keyDown(region(), { key: 'Escape' });
  expect(onSelectBar).toHaveBeenLastCalledWith(null);
  rerender(tree({ selectedBarId: null, onSelectBar })); flush();
  expect(summary()).toBe('선택 없음');
});

describe('plot notes', () => {
  afterEach(() => { vi.useRealTimers(); });

  const emptyChunk: TimelineChunk = { ...chunk, start: new Float64Array(), end: new Float64Array() };
  const emptyData = { ...data, chunks: [emptyChunk] };
  const edge = 200 * S;
  const leftChunk = { ...emptyChunk, to: edge };
  const rightChunk = { ...emptyChunk, key: 'right', from: edge };
  const readyRows = { ...rows, placements: new Map([
    ['k', { row: new Uint32Array() }], ['right', { row: new Uint32Array() }],
  ]) };

  it.each([
    { name: 'loading at the right edge', reading: { ...data, chunks: [leftChunk] } },
    { name: 'failed at the right edge', reading: { ...data, chunks: [leftChunk], failed: [{ from: edge, to: chunk.to }] } },
    { name: 'gap at the right edge', reading: { ...data, chunks: [leftChunk, rightChunk], gaps: [{ from: edge, to: edge + S }] } },
    { name: 'gap in the middle', reading: { ...data, chunks: [leftChunk, rightChunk], gaps: [{ from: 150 * S, to: 151 * S }] } },
    { name: 'missing throughout', reading: { ...data, chunks: [] } },
    { name: 'missing before the right edge', reading: { ...data, chunks: [{ ...leftChunk, to: edge - S }] } },
    { name: 'missing at the left edge', reading: { ...data, chunks: [{ ...leftChunk, from: 101 * S }, rightChunk] } },
    { name: 'missing in the middle', reading: { ...data, chunks: [{ ...leftChunk, to: 150 * S }, rightChunk] } },
    { name: 'right edge bar', rowData: { ...rows, placements: new Map([...readyRows.placements, ['right', { row: Uint32Array.of(0) }]]) }, reading: { ...data, chunks: [leftChunk, { ...rightChunk, start: Float64Array.of(edge), end: Float64Array.of(edge + S) }] } },
    { name: 'failed rows', reading: { ...data, chunks: [leftChunk, rightChunk] }, rowData: {
      ...readyRows, placements: new Map([['k', { row: new Uint32Array() }]]), failed: [{ from: edge, to: chunk.to }],
    } },
  ])('does not ask for a note with $name', ({ reading, rowData }) => {
    const plotNote = vi.fn(() => ({ text: 'Empty reading' }));
    shown({ data: reading, rows: rowData ?? readyRows, view: new TimelineViewStore({ time: [100 * S, edge] }), plotNote });
    expect(plotNote).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'domain end', reading: { ...data, domain: [0, edge], chunks: [leftChunk] } satisfies TimelineData },
    { name: 'both outside gaps', reading: { ...data, chunks: [leftChunk, rightChunk], gaps: [
      { from: 90 * S, to: 100 * S }, { from: edge + S, to: edge + 2 * S },
    ] } },
    { name: 'empty reading', reading: emptyData },
  ])('shows words without a button for $name', ({ reading }) => {
    shown({ data: reading, rows: readyRows, view: new TimelineViewStore({ time: [100 * S, edge] }),
      plotNote: () => ({ text: 'Empty reading' }) });
    expect(screen.getByText('Empty reading')).toBeVisible();
    expect(screen.getByText('Empty reading').parentElement?.querySelector('button')).toBeNull();
  });

  it('does not ask for a note for overlapping bars in a folded group', () => {
    const plotNote = vi.fn(() => ({ text: 'Empty reading' }));
    shown({ plotNote, collapsedGroups: new Set(['g']), rows: {
      ...rows,
      rows: rows.rows.map((row, index) => index < 2 ? { ...row, group: 'g' } : row),
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(0, 1) }]]),
    }, data: { ...data, chunks: [{ ...chunk, start: Float64Array.of(10 * S, 20 * S), end: Float64Array.of(40 * S, 90 * S) }] } });
    expect(plotNote).not.toHaveBeenCalled();
  });

  it.each([10, 12])('uses split line pixels at %i px scroll and reveals the clipped bar on press', offset => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore({ time: [16 * S, 19 * S] });
      const onSelectBar = vi.fn();
      const plotNote = vi.fn(() => ({ text: 'Row is above', action: {
        label: 'Find split row', rowId: 'r0',
      } }));
      shown({ height: HEADER_HEIGHT + 48, view, onSelectBar, plotNote,
        data: { ...data, chunks: [{ ...chunk, start: Float64Array.of(0, 10 * S), end: Float64Array.of(20 * S, 15 * S) }] },
        rows: { ...rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      });
      plotNote.mockClear();
      const scroll = region().querySelector('.overflow-y-auto')!;
      scroll.scrollTop = offset;
      fireEvent.scroll(scroll);
      flush();
      act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
      flush();
      if (offset === 10) {
        expect(plotNote).not.toHaveBeenCalled();
        return;
      }
      fireEvent.click(screen.getByRole('button', { name: 'Find split row' }));
      flush();
      expect(scroll.scrollTop).toBe(0);
      const hit = { ...point(60), clientY: 5 };
      fireEvent.pointerDown(canvas(), hit);
      fireEvent.pointerUp(canvas(), hit);
      expect(onSelectBar).toHaveBeenLastCalledWith('a');
      act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
      flush();
      expect(screen.queryByRole('button', { name: 'Find split row' })).toBeNull();
    } finally {
      box.restore();
    }
  });

  it('moves and undoes the outgoing plot after a shared view handover', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const shared = view.share();
      shown({ view, height: HEADER_HEIGHT + 48,
        rows: { ...rows, placements: new Map([['k', { bar: Uint32Array.of(1), row: Uint32Array.of(2) }]]) },
        plotNote: () => ({ text: 'Row is below', action: { label: 'Find outgoing row', rowId: 'r2' } }),
      });
      const old = region();
      expect(within(old).getByRole('button', { name: 'Find outgoing row' })).toBeVisible();
      const held = { ...point(20), buttons: 1 };
      fireEvent.pointerDown(within(old).getByRole('img'), held);
      flush();
      expect(within(old).queryByRole('button', { name: 'Find outgoing row' })).toBeNull();
      shown({ view: shared, ariaLabel: 'Incoming' });
      fireEvent.pointerCancel(within(old).getByRole('img'), held);
      const settle = () => {
        flush();
        act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
        flush();
      };
      settle();
      const before = shared.get();
      const scroll = old.querySelector('.overflow-y-auto')!;
      fireEvent.click(within(old).getByRole('button', { name: 'Find outgoing row' }));
      settle();
      expect(scroll.scrollTop).toBe(24);
      expect(shared.get()).toEqual(before);
      expect(old).toHaveFocus();
      const back = within(old).getByRole('button', { name: '보기 되돌리기' });
      fireEvent.click(back);
      settle();
      expect(scroll.scrollTop).toBe(0);
      expect(back).toHaveAttribute('aria-disabled', 'true');
      expect(within(old).getByRole('button', { name: 'Find outgoing row' })).toBeVisible();
    } finally {
      box.restore();
    }
  });

  it.each(['view', 'revision', 'prop'] as const)('retires the note and action when the %s changes and returns', boundary => {
    const view = new TimelineViewStore();
    const move = vi.fn();
    view.onMove(move);
    const props = { view, data: emptyData, rows: readyRows, plotNote: () => ({ text: 'Original note', action: { label: 'Original action', rowId: 'r2' } }) };
    const changed = {
      view: { view: new TimelineViewStore() },
      revision: { data: { ...emptyData, revision: 'other' } },
      prop: { plotNote: undefined },
    }[boundary];
    const ui = shown(props);
    expect(screen.getByRole('button', { name: 'Original action' })).toBeVisible();
    ui.rerender(tree({ ...props, plotNote: () => null, ...changed }));
    expect(screen.queryByRole('button', { name: 'Original action' })).toBeNull();
    ui.rerender(tree({ ...props, plotNote: () => null }));
    expect(screen.queryByRole('button', { name: 'Original action' })).toBeNull();
    flush();
    expect(screen.queryByText('Original note')).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it('returns focus to the plot when the focused note is removed with the prop', async () => {
    const ui = shown({ data: emptyData, rows: readyRows, plotNote: () => ({ text: 'Row is below', action: { label: 'Find row', rowId: 'r2' } }) });
    screen.getByRole('button', { name: 'Find row' }).focus();
    ui.rerender(tree());
    await act(async () => {});
    expect(region()).toHaveFocus();
  });

  it('keeps the ordinary frame and commit counts with no note focus or activity observer', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const view = new TimelineViewStore();
    const attach = vi.spyOn(view, 'attach');
    const focus = vi.spyOn(detachFocus, 'useDetachFocusFallback');
    const commits = vi.fn();
    const counts: number[][] = [];
    const step = (action: () => void) => {
      const before = [counter, commits.mock.calls.length, focus.mock.calls.length];
      action();
      flush();
      counts.push([counter, commits.mock.calls.length, focus.mock.calls.length].map((n, i) => n - (before[i] ?? 0)));
    };
    step(() => { render(<Profiler id="ordinary" onRender={commits}>{tree({ view, range: null })}</Profiler>); });
    step(() => { fireEvent.pointerDown(canvas(), { ...point(20), buttons: 1 }); });
    step(() => { fireEvent.pointerCancel(canvas(), point(20)); });
    step(() => { fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: 90, clientX: GUTTER + 30 }); });
    step(() => { act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); }); });
    expect(counts.map(([frames, renders]) => [frames, renders])).toEqual([[1, 2], [0, 2], [0, 0], [1, 0], [0, 0]]);
    expect(counts.map(([, , hooks]) => hooks)).toEqual([2, 0, 0, 0, 0]);
    expect(attach.mock.calls[0]?.[0].activityChanged).toBeUndefined();
  });

  it.each([49, 50])('uses the bar area at a %i px plot edge and jumps to a hittable bar', height => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const box = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore();
      const selected = vi.fn();
      shown({ height: HEADER_HEIGHT + height, view, onSelectBar: selected,
        rows: { ...rows, placements: new Map([['k', { bar: Uint32Array.of(1), row: Uint32Array.of(2) }]]) },
        plotNote: () => ({
          text: 'Row is below', action: { label: 'Find row', rowId: 'r2' },
        }) });
      if (height === 50) {
        expect(screen.queryByRole('button', { name: 'Find row' })).toBeNull();
        return;
      }
      fireEvent.click(screen.getByRole('button', { name: 'Find row' }));
      flush();
      act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
      flush();
      expect(screen.queryByRole('button', { name: 'Find row' })).toBeNull();
      const scroll = region().querySelector('.overflow-y-auto')?.scrollTop ?? 0;
      const onBar = { ...point(60), clientY: 60 - scroll };
      fireEvent.pointerDown(canvas(), onBar);
      fireEvent.pointerUp(canvas(), onBar);
      expect(selected).toHaveBeenLastCalledWith('b');
    } finally {
      box.restore();
    }
  });

  it.each([
    { height: 24, width: 424, fits: false },
    { height: 41, width: 424, fits: false },
    { height: 43, width: 424, fits: true },
    { height: 52, width: 80, fits: false },
    { height: 52, width: 135, fits: true },
  ])('fits the whole action at $width × $height', ({ width, height, fits }) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(GUTTER + width);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this instanceof HTMLButtonElement ? new DOMRect(0, 0, 80, 32) : new DOMRect();
    });
    const message = 'No Motion appears on these rows in the selected time window';
    shown({ height: HEADER_HEIGHT + height, data: emptyData, rows: readyRows, plotNote: () => ({ text: message, action: { label: 'Find row', rowId: 'r2' } }) });
    const action = screen.queryByRole('button', { name: 'Find row' });
    if (fits) {
      expect(action).toBeVisible();
      expect(action).toHaveClass('shrink-0', 'whitespace-nowrap');
      expect(screen.getByText(message)).toHaveClass('truncate');
      expect(screen.getByText(message)).toHaveAttribute('title', message);
    } else {
      expect(action).toBeNull();
    }
  });

  it('supplies the displayed rows whose bar area touches the plot and uses the latest callback', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
    const plotNote = vi.fn(() => ({ text: 'First note' }));
    const opts = { view, height: HEADER_HEIGHT + 25, data: emptyData, rows: readyRows };
    const ui = shown({ ...opts, plotNote });
    expect(plotNote).toHaveBeenLastCalledWith({ time: [100 * S, 200 * S], rowIds: ['r0'] });
    const status = screen.getByText('First note');
    const replacement = vi.fn(() => ({ text: 'Next note' }));
    ui.rerender(tree({ ...opts, height: HEADER_HEIGHT + 49, plotNote: replacement }));
    flush();
    act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
    flush();
    expect(replacement).toHaveBeenLastCalledWith({ time: [100 * S, 200 * S], rowIds: ['r0', 'r1'] });
    expect(screen.getByText('Next note')).toBe(status);
    expect(status).toHaveAttribute('role', 'status');
  });

  it('keeps the same status text when its callback is refreshed', () => {
    const first = () => ({ text: 'Resting note' });
    const refreshed = vi.fn(first);
    const { rerender } = shown({ data: emptyData, rows: readyRows, plotNote: first });
    const status = screen.getByText('Resting note');
    rerender(tree({ data: emptyData, rows: readyRows, plotNote: refreshed }));
    expect(status).toHaveTextContent('Resting note');
    expect(refreshed).toHaveBeenCalledOnce();
    flush();
    expect(refreshed).toHaveBeenCalledOnce();
    expect(screen.getByText('Resting note')).toBe(status);
  });

  it.each(['release', 'Escape', 'cancel', 'blur'])('suspends the note during a brush until %s without rendering per frame', end => {
    const plotNote = vi.fn(() => ({ text: 'Resting note' }));
    const renders = vi.fn();
    render(<Profiler id="timeline" onRender={renders}>{tree({ data: emptyData, rows: readyRows, plotNote, range: null })}</Profiler>);
    flush();
    expect(screen.getByText('Resting note')).toBeVisible();
    fireEvent.pointerDown(canvas(), { ...point(20), buttons: 1 });
    flush();
    expect(screen.queryByText('Resting note')).toBeNull();
    plotNote.mockClear();
    renders.mockClear();
    for (const x of [40, 60, 80]) {
      fireEvent.pointerMove(canvas(), { ...point(x), buttons: 1 });
      flush();
    }
    expect(plotNote).not.toHaveBeenCalled();
    expect(renders).not.toHaveBeenCalled();
    if (end === 'Escape') fireEvent.keyDown(region(), { key: 'Escape', code: 'Escape' });
    else if (end === 'blur') fireEvent.blur(window);
    else if (end === 'cancel') fireEvent.pointerCancel(canvas(), point(80));
    else fireEvent.pointerUp(canvas(), point(80));
    flush();
    expect(screen.getByText('Resting note')).toBeVisible();
  });

  it('waits out a continuing wheel run, including a turn at the time limit', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const plotNote = vi.fn(() => ({ text: 'Resting note' }));
    shown({ data: emptyData, rows: readyRows, plotNote });
    expect(screen.getByText('Resting note')).toBeVisible();
    fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: 90, clientX: GUTTER + 30 });
    flush();
    expect(screen.queryByText('Resting note')).toBeNull();
    plotNote.mockClear();
    act(() => { vi.advanceTimersByTime(WHEEL_REST_MS - 1); });
    flush();
    expect(plotNote).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    flush();
    expect(screen.getByText('Resting note')).toBeVisible();
  });

  it('suspends the note as soon as a hand takes the overview window', () => {
    const plotNote = vi.fn(() => ({ text: 'Resting note' }));
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
    shown({ overview: true, view, data: emptyData, rows: readyRows, plotNote });
    const strip = screen.getByRole('slider', { name: /^전체 기간/u });
    const frame = strip.querySelector('[data-timeline-window]')!;
    const hand = { pointerId: 1, clientX: 120, buttons: 1, button: 0 };
    fireEvent.pointerDown(frame, hand);
    flush();
    expect(screen.queryByText('Resting note')).toBeNull();
    expect(view.get().time).toEqual([100 * S, 200 * S]);
    fireEvent.pointerCancel(frame, hand);
    flush();
    expect(screen.getByText('Resting note')).toBeVisible();
  });

  it('reports a folded group heading in place of its child rows', () => {
    const plotNote = vi.fn(() => null);
    shown({ data: emptyData, plotNote, collapsedGroups: new Set(['g']), rows: {
      ...readyRows,
      rows: rows.rows.map((row, index) => index < 2 ? { ...row, group: 'g' } : row),
      groups: [{ id: 'g', label: 'Group' }],
    } });
    expect(plotNote).toHaveBeenLastCalledWith({ time: data.domain, rowIds: ['group:g', 'r2'] });
  });

  it('moves to the last row in a two-row plot and undoes just the row move', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const scrollBox = installTimelineScrollBox();
    try {
      const view = new TimelineViewStore({ time: [100 * S, 200 * S] });
      const onSelectBar = vi.fn();
      shown({ view, height: HEADER_HEIGHT + 48, selectedBarId: 'a', onSelectBar,
        rows: { ...rows, placements: new Map([['k', { bar: Uint32Array.of(0, 2), row: Uint32Array.of(0, 2) }]]) },
        plotNote: ({ rowIds }) => rowIds.includes('r2') ? null : {
          text: 'Last row', action: { label: 'Go to last row', rowId: 'r2' },
        } });
      const before = view.get();
      const settle = () => {
        flush();
        act(() => { vi.advanceTimersByTime(WHEEL_REST_MS); });
        flush();
      };
      fireEvent.click(screen.getByRole('button', { name: 'Go to last row' }));
      settle();
      expect(view.get()).toEqual({ ...before, topRowId: 'r1' });
      expect(screen.queryByText('Last row')).toBeNull();
      expect(onSelectBar).not.toHaveBeenCalled();
      undo();
      settle();
      expect(view.get()).toEqual(before);
      expect(screen.getByText('Last row')).toBeVisible();
      expect(zoomTool('보기 되돌리기')).toHaveAttribute('aria-disabled', 'true');
    } finally {
      scrollBox.restore();
    }
  });

  it('gives the plot focus before running the note action', () => {
    const view = new TimelineViewStore();
    const move = vi.fn(() => expect(region()).toHaveFocus());
    view.onMove(move);
    shown({ view, data: emptyData, rows: readyRows, height: HEADER_HEIGHT + 48,
      plotNote: () => ({ text: 'Rows are elsewhere', action: { label: 'Go to row', rowId: 'r2' } }) });
    const go = screen.getByRole('button', { name: 'Go to row' });
    go.focus();
    fireEvent.click(go);
    expect(move.mock.calls).toHaveLength(2);
  });
});

it.each([
  ['0 180 255', 'rgb(0,180,255)'],
  ['0 180.5 255', undefined],
  ['0 180 256', undefined],
  ['0, 180, 255', undefined],
])('uses one RGB variable grammar for the legend and the canvas: %s', (channels, color) => {
  const variable = '--timeline-test-palette';
  const entry = { ...itemAt(paint.palette, 0), colorVariable: variable } satisfies TimelinePaint['palette'][number];
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = getStyle(element, pseudo), resolve = style.getPropertyValue.bind(style);
    style.getPropertyValue = name => name === variable ? channels : resolve(name);
    return style;
  });
  const samples: number[][] = [];
  plotUpload = image => samples.push(Array.from(image.data.subarray(11 * 4, 12 * 4)));
  shown({ paint: { ...paint, palette: [entry, ...paint.palette.slice(1)] } });
  const swatch = screen.getByText(entry.label).querySelector<HTMLElement>('[data-legend-sample]');
  const expected = document.createElement('span');
  const ink = color ?? readColorToken(entry.colorToken, region());
  expected.style.backgroundColor = ink;
  expect(swatch?.style.backgroundColor).toBe(expected.style.backgroundColor);
  expect(samples).toContainEqual([...ink.slice(4, -1).split(',').map(Number), 255]);
});

describe('an edge that cannot be told from what it lies on', () => {
  const themed = (tokens: Record<string, string>) => {
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo), resolve = style.getPropertyValue.bind(style);
      style.getPropertyValue = name => tokens[name] ?? resolve(name);
      return style;
    });
  };
  const filled = (colorHex: `#${string}`): TimelinePaint => ({
    ...paint, palette: [{ label: 'Own', colorToken: 'chart-remainder', colorHex, emphasis: true }, ...paint.palette.slice(1)],
  });
  /** Each stroked box with the colour and width it was stroked in. */
  const strokes = (target: HTMLCanvasElement) => {
    let color: unknown, width: unknown;
    return (logs.get(target) ?? []).flatMap(([op, ...args]) => {
      if (op === '=strokeStyle') color = args[0];
      if (op === '=lineWidth') width = args[0];
      return op === 'strokeRect' ? [{ color, width, box: args }] : [];
    });
  };
  const plot = () => canvas() as HTMLCanvasElement;
  const overlay = () => plot().nextElementSibling as HTMLCanvasElement;
  const ink = (token: 'text-primary' | 'chart-selection-outline') => readColorToken(token, region());
  const sample = (label: string) => screen.getByText(label, { exact: true }).querySelector<HTMLElement>('[data-legend-sample]');

  it.each(['#ffffff', '#f4f4f4'] as const)('draws a 1 px inner edge on a %s fill in the plot and overview', fill => {
    shown({ paint: filled(fill), overview: true });
    // Bar a stands in row 0, seconds 10 to 40, and bar c in row 1, seconds 200 to 300. Each ends 1 px early for the next.
    expect(strokes(plot())).toEqual([
      { color: ink('text-primary'), width: 1, box: [GUTTER + 10.5, expect.any(Number), 28, expect.any(Number)] },
      { color: ink('text-primary'), width: 1, box: [GUTTER + 200.5, expect.any(Number), 98, expect.any(Number)] },
    ]);
    const strip = screen.getByRole('slider').querySelector('canvas')!;
    const [r, g, b] = ink('text-primary').slice(4, -1).split(',').map(Number);
    const pixels = picturePixels(strip);
    expect(pixels.at(20, 0).slice(0, 3)).toEqual([r, g, b]);
    expect(pixels.at(10, 2).slice(0, 3)).toEqual([r, g, b]);
    expect(pixels.at(20, 2).slice(0, 3)).toEqual([1, 3, 5].map(at => Number.parseInt(fill.slice(at, at + 2), 16)));
  });

  it('keeps the edge on every frame while the time moves and with bar names', () => {
    const view = new TimelineViewStore({ rowHeight: 40 });
    shown({ view, paint: filled('#ffffff'), barLabels: ['A'] });
    logs.forEach(ops => { ops.length = 0; });
    act(() => { view.set({ time: [0, 212 * S] }); }); flush();
    expect(strokes(plot()).map(({ box }) => box[0])).toEqual([GUTTER + 20.5, GUTTER + 400.5]);
  });

  it('draws no edge on a fill that stands out from the surface', () => {
    shown({ paint: filled('#9cc9fa'), overview: true });
    expect(strokes(plot())).toEqual([]);
  });

  /** The track as the page paints it, apart from the card the plot stands on. */
  const track = (color: string) => <style>{`[data-timeline-track] { background-color: ${color}; }`}</style>;
  it.each([
    ['#d2d2d2', 'rgb(246, 248, 250)', 0, 'edge'],
    ['#ffffff', 'rgb(0, 0, 0)', 2, 'fill'],
    ['#000000', 'rgb(0, 0, 0)', 0, 'edge'],
  ] as const)('compares a %s fill in the overview with its own %s track', (fill, surface, plotEdges, shows) => {
    render(<>{track(surface)}{tree({ paint: filled(fill), overview: true })}</>); flush();
    expect(strokes(plot())).toHaveLength(plotEdges);
    const corner = picturePixels(screen.getByRole('slider').querySelector('canvas')!).at(20, 0).slice(0, 3);
    const own = [1, 3, 5].map(at => Number.parseInt(fill.slice(at, at + 2), 16));
    if (shows === 'fill') expect(corner).toEqual(own);
    else expect(chartColorContrast(`rgb(${corner.join(',')})`, surface)).toBeGreaterThan(3);
  });

  it('keeps the overview edge at full strength where the time is sparse', () => {
    const instant = { ...chunk, start: Float64Array.of(10 * S), end: Float64Array.of(10 * S) };
    shown({ overview: true, paint: { ...filled('#ffffff'), colorOf: new Map() }, data: { ...data, chunks: [instant] },
      rows: { rows: rows.rows.slice(0, 1), placements: new Map([['k', { row: Uint32Array.of(0) }]]) } });
    const edge = ink('text-primary').slice(4, -1).split(',').map(Number);
    expect(picturePixels(screen.getByRole('slider').querySelector('canvas')!).at(10, 0)).toEqual([...edge, 255]);
  });

  it('draws the edge on a dark fill when the surface is dark', () => {
    themed({ '--surface-card': '24 28 36', '--text-primary': '232 238 246' });
    shown({ paint: filled('#500060') });
    expect(strokes(plot()).map(({ color }) => color)).toEqual(['rgb(232,238,246)', 'rgb(232,238,246)']);
  });

  it.each(['#ffffff', '#500060'] as const)('puts the standard border on every sample of an emphasised %s fill', async fill => {
    const both = { ...chunk, start: Float64Array.of(10 * S, 10 * S), end: Float64Array.of(40 * S, 40 * S), barId: (i: number) => itemAt(['a', 'b'], i) };
    shown({ paint: { ...filled(fill), colorOf: new Map([['k', Uint8Array.of(0, 0)]]) }, data: { ...data, chunks: [both] },
      rows: { rows: rows.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) }, view: new TimelineViewStore({ rowHeight: 4 }) });
    const border = 'rgb(var(--border-control))';
    expect(sample('Own')?.style.borderColor).toBe(border);
    expect(sample('Late')?.style.borderColor).toBe('');
    fireEvent.pointerMove(canvas(), { clientX: GUTTER + 20, clientY: 1 });
    expect(document.querySelector<HTMLElement>('[role="tooltip"] [data-legend-sample]')?.style.borderColor).toBe(border);
    fireEvent.pointerDown(canvas(), { clientX: GUTTER + 20, clientY: 1, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvas(), { clientX: GUTTER + 20, clientY: 1, pointerId: 1, button: 0 });
    const list = await screen.findByRole('menu');
    expect([...list.querySelectorAll<HTMLElement>('[data-legend-sample]')].map(mark => mark.style.borderColor)).toEqual([border, border]);
  });

  it.each([
    ['#1428a0', 'rgb(255,255,255)'],
    ['#9cc9fa', undefined],
  ] as const)('outlines the chosen bar on a %s fill in a colour that shows', (fill, color) => {
    shown({ paint: filled(fill), selectedBarId: 'a' });
    expect(strokes(overlay()).map(stroke => stroke.color)).toEqual([color ?? ink('chart-selection-outline')]);
  });

  it.each([
    ['#1428a0', '#00b4ff', 'rgb(255,255,255)'],
    ['#00b4ff', '#1428a0', undefined],
  ] as const)('outlines a covered bar against the %s fill that covers it, not its own %s', async (cover, own, color) => {
    const both = { ...chunk, start: Float64Array.of(10 * S, 10 * S), end: Float64Array.of(40 * S, 40 * S), barId: (i: number) => itemAt(['under', 'over'], i) };
    shown({ paint: { palette: [{ label: 'Under', colorToken: 'chart-remainder', colorHex: own, emphasis: false }, { label: 'Over', colorToken: 'chart-remainder', colorHex: cover, emphasis: true }],
      colorOf: new Map([['k', Uint8Array.of(0, 1)]]) }, data: { ...data, chunks: [both] }, describeBar: id => id, describeBarAsName: true,
    rows: { rows: rows.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) }, view: new TimelineViewStore({ rowHeight: 7 }) });
    fireEvent.pointerDown(canvas(), { clientX: GUTTER + 20, clientY: 3, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvas(), { clientX: GUTTER + 20, clientY: 3, pointerId: 1, button: 0 });
    fireEvent.click(await screen.findByRole('menuitem', { name: /under/ })); flush();
    expect(strokes(overlay()).at(-1)?.color).toBe(color ?? ink('chart-selection-outline'));
  });

  it('keeps the selection colour where its outline lies outside the bar', () => {
    shown({ paint: filled('#1428a0'), selectedBarId: 'a', view: new TimelineViewStore({ rowHeight: 16 }),
      overlays: [{ kind: 'segments', id: 'match', segmentIds: ['a'], style: 'outline' }] });
    expect(strokes(overlay()).at(-1)?.color).toBe(ink('chart-selection-outline'));
  });
});

it.each([
  ['hex text', { colorHex: '#A00010' }, { colorHex: '#a00010' }],
  ['a variable and a hex', { colorVariable: '--timeline-test-palette' }, { colorHex: '#a00010' }],
] as const)('keeps one busy-time floor for one colour given as %s', (_, strong, soft) => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = getStyle(element, pseudo), resolve = style.getPropertyValue.bind(style);
    style.getPropertyValue = name => name === '--timeline-test-palette' ? '160 0 16' : resolve(name);
    return style;
  });
  // Bar a is an instant, so its density alone would leave it at a quarter of the ink.
  const instant = { ...chunk, start: Float64Array.of(10 * S, 50 * S), end: Float64Array.of(10 * S, 90 * S) };
  shown({ overview: true, data: { ...data, chunks: [instant] },
    rows: { rows: rows.rows.slice(0, 1), placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
    paint: { palette: [
      { label: 'Strong', colorToken: 'chart-remainder', emphasis: false, ...strong },
      { label: 'Soft', colorToken: 'chart-remainder', emphasis: false, soft: true, ...soft },
    ], colorOf: new Map([['k', Uint8Array.of(0, 1)]]) } });
  const pixel = picturePixels(screen.getByRole('slider').querySelector('canvas')!).at(10, 0);
  expect(pixel.slice(0, 3)).toEqual([160, 0, 16]);
  expect(pixel[3]).toBeGreaterThan(0.7 * 255);
});

it('renders optional toolbarStart right after the title without changing DOM when omitted', () => {
  const { unmount } = shown({});
  const headingWithout = screen.getByRole('heading', { name: 'Bars' });
  expect(headingWithout.nextElementSibling).toBeNull();
  unmount();

  shown({ toolbarStart: <button type="button">강조</button> });
  const heading = screen.getByRole('heading', { name: 'Bars' });
  const slotButton = screen.getByRole('button', { name: '강조' });
  expect(heading.nextElementSibling).toBe(slotButton);
});
