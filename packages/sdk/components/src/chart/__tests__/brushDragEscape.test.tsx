import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { setLastFocusHolder } from '@ap/ui';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { House } from 'lucide-react';
import { afterEach, assert, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { chartChunk } from '../engineChunk';

// ECharts and its BrushController stay real. jsdom needs a renderer without a canvas context.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return { ...actual, init: (el: HTMLElement | null, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: 420, height: 260 }) };
});
echarts.use(SVGRenderer);

// zrender hears pointer events in Edge and mouse events in Chrome, Safari and Firefox. It chooses when a chart starts.
type Input = 'mouse' | 'pointer';
const INPUTS: Input[] = ['mouse', 'pointer'];
const engineHears = (input: Input) => Object.assign(echarts.env, { pointerEventsSupported: input === 'pointer', touchEventsSupported: false });

/** jsdom has no pointer capture. As in a browser, a captured pointer's events go to the capturing element and a release ends the capture. */
const captured = new Map<number, Element>();
function loseCapture(pointerId: number) {
  const element = captured.get(pointerId);
  captured.delete(pointerId);
  element?.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId }));
}

const initialEnv = { ...echarts.env };
// Otherwise the first wait for a chart also pays for the import of its code.
beforeAll(() => chartChunk.preload());
beforeEach(() => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; pointerType: string; isPrimary: boolean; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? ''; this.isPrimary = init.isPrimary ?? true; } });
  engineHears('mouse');
  captured.clear();
  Object.assign(Element.prototype, {
    setPointerCapture(this: Element, id: number) { captured.set(id, this); },
    hasPointerCapture(this: Element, id: number) { return captured.get(id) === this; },
    releasePointerCapture: loseCapture,
  });
  echarts.setPlatformAPI({ measureText: text => ({ width: text.length * 7 }) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.assign(echarts.env, initialEnv);
  for (const name of ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture']) Reflect.deleteProperty(Element.prototype, name);
  window.history.replaceState(null, '', '/');
});

const ROWS = ['A', 'B', 'C', 'D'];
const series: ChartSeries[] = [{ id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: ROWS.map((x, n) => [x, n + 1] as [string, number]) }];
const scatter: ChartSpec = { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', label: 'Alpha', x: 2, y: 2 }, { id: 'b', label: 'Beta', x: 8, y: 8 }] };
const heatmap: ChartSpec = { kind: 'heatmap', xLabels: ['X1', 'X2'], yLabels: ['Y1', 'Y2'], cells: ['Y1', 'Y2'].flatMap(y => ['X1', 'X2'].map((x, n) => ({ x, y, value: n + 1 }))) };

const vertical = <AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" series={series} />;
const horizontal = <AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" orientation="horizontal" series={series} />;
const pitched = <AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" orientation="horizontal" horizontal={{ rowPitch: 40 }} series={series} />;

async function mount(node: React.ReactNode) {
  const page = (body: React.ReactNode) => <I18nProvider>{body}<input aria-label="elsewhere" /></I18nProvider>;
  const { rerender } = render(page(node));
  const image = await screen.findByRole('img', { name: /^Chart/ });
  const chart = await waitFor(() => {
    const instance = echarts.getInstanceByDom(image);
    assert.isDefined(instance);
    expect(instance.getOption()?.series).toBeDefined();
    return instance;
  });
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const box = { x: 420, y: 260 };
  /** The buttons each pointer holds, as `buttons` reports them. */
  const pressed = new Map<number, number>();
  /** One native input of one mouse, as the browser routes it: the pointer event, then its mouse event. Places are fractions of the canvas, beyond 0 to 1 outside it. */
  const input = (kind: 'down' | 'move' | 'up' | 'cancel', x: number, y: number, { pointerId = 1, button = 0 } = {}) => act(() => {
    const bit = [1, 4, 2][button]!;
    const before = pressed.get(pointerId) ?? 0;
    // A press of a button that is already down means its release was never seen.
    const others = before & ~bit;
    const buttons = { down: others | bit, move: before, up: others, cancel: 0 }[kind];
    pressed.set(pointerId, buttons);
    const init = { bubbles: true, cancelable: true, button: kind === 'move' ? 0 : button, buttons, clientX: box.x * x, clientY: box.y * y };
    const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    const target = captured.get(pointerId) ?? (inside ? image.querySelector('svg')! : document.body);
    // Only the first button down and the last button up are a pointerdown and a pointerup. A change between them is a pointermove.
    const type = (kind === 'down' || kind === 'up') && others ? 'move' : kind;
    target.dispatchEvent(new PointerEvent(`pointer${type}`, { ...init, button: kind === 'move' ? -1 : button, pointerId, pointerType: 'mouse' }));
    if (type === 'up' || type === 'cancel') loseCapture(pointerId);
    if (kind !== 'cancel') target.dispatchEvent(new MouseEvent(`mouse${kind}`, init));
  });
  const at = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => input(type.slice(5) as 'down' | 'move' | 'up', x, y);
  const covers = () => (chart.getZr().storage.getDisplayList(true) as unknown as { name?: string; parent?: { name?: string }; style?: { lineWidth?: number }; ignore?: boolean }[])
    .filter(shape => shape.name === 'main').length;
  /** The browser's click after a release on the canvas. */
  const click = (x = 0, y = 0) => fireEvent.click(image.querySelector('svg')!, { detail: 1, clientX: box.x * x, clientY: box.y * y });
  return { image, chart, input, at, click, covers, rerender: (next: React.ReactNode) => { rerender(page(next)); }, escape: (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'Escape' }) };
}
/** Presses on one mark, and releases there with the click a browser makes of it. */
async function markOf(node: React.ReactNode, value: number[]) {
  const { chart, at, click, ...page } = await mount(node);
  const [x, y] = chart.convertToPixel({ seriesIndex: 0 }, value) as unknown as [number, number];
  const mark: [number, number] = [x / 420, y / 260];
  /** The menu Windows opens when the other button is released with Ctrl while the primary one is held. */
  const ctrlMenu = () => fireEvent.contextMenu(page.image.querySelector('svg')!, { ctrlKey: true, button: 2, buttons: 1, clientX: x, clientY: y });
  return { ...page, mark, ctrlMenu, press: () => { at('mousedown', ...mark); }, release: () => { at('mouseup', ...mark); click(...mark); } };
}
/** A frame shows no summary region until something is selected. */
const summary = () => screen.queryByRole('region', { name: '선택 요약' })?.textContent ?? '';

type Drag = { from: [number, number]; to: [number, number]; other: [[number, number], [number, number]]; next: string };
const CASES: { name: string; node: React.ReactNode; drag: Drag }[] = [
  { name: 'vertical bars', node: vertical, drag: { from: [0.2, 0.5], to: [0.4, 0.5], other: [[0.7, 0.5], [0.9, 0.5]], next: '선택 구간: C – D' } },
  { name: 'horizontal bars', node: horizontal, drag: { from: [0.5, 0.2], to: [0.5, 0.4], other: [[0.5, 0.6], [0.5, 0.8]], next: '선택 구간: D – D' } },
  { name: 'a scatter', node: <AnalysisChart chartId="c" title="Chart" unit="s" spec={scatter} />, drag: { from: [0.3, 0.5], to: [0.16, 0.8], other: [[0.5, 0.4], [0.95, 0.1]], next: 'Beta · 1개 선택' } },
  { name: 'a heatmap', node: <AnalysisChart chartId="c" title="Chart" unit="s" spec={heatmap} />, drag: { from: [0.2, 0.15], to: [0.5, 0.8], other: [[0.55, 0.15], [0.95, 0.8]], next: 'Y1 · X2, Y2 · X2 · 2칸 선택' } },
];

it.each(CASES)('cancels only the drag on $name, and the same gesture works again (#4531)', async ({ node, drag: { from, to, other, next } }) => {
  const { at, covers, escape } = await mount(node);
  const drag = (start: [number, number], end: [number, number]) => { at('mousedown', ...start); at('mousemove', ...end); };
  const empty = summary();

  // Pressed without a move, then moving.
  at('mousedown', ...from); escape(); at('mousemove', ...to); at('mouseup', ...to);
  expect(summary()).toBe(empty);
  drag(from, to);
  expect(covers()).toBe(1);
  escape();
  expect(covers(), 'the dragged band is gone at once').toBe(0);
  at('mousemove', ...other[0]);
  expect(covers(), 'moving on starts nothing').toBe(0);
  at('mouseup', ...to);
  expect(summary()).toBe(empty);

  drag(from, to); at('mouseup', ...to);
  const chosen = summary();
  expect(chosen).not.toBe(empty);

  drag(...other); escape(screen.getByLabelText('elsewhere')); at('mouseup', ...other[1]);
  expect(summary(), 'the earlier selection stays').toBe(chosen);

  drag(...other); at('mouseup', ...other[1]);
  expect(summary(), 'the new range').toContain(next);
});

it.each(INPUTS.flatMap(hears => [
  { hears, name: 'a scatter point', spec: scatter, value: [2, 2], chosen: 'Alpha' },
  { hears, name: 'a heatmap cell', spec: heatmap, value: [0, 0], chosen: 'Y1 · X1' },
]))('does not select $name when a press on it was cancelled and released there, with $hears events (#4531)', async ({ hears, spec, value, chosen }) => {
  engineHears(hears);
  const { input, escape, mark, ctrlMenu, press, release } = await markOf(<AnalysisChart chartId="c" title="Chart" unit="s" spec={spec} />, value);
  const empty = summary();
  press(); escape(); release();
  expect(summary(), 'Escape').toBe(empty);
  press(); escape(); input('down', 0.99, 0.99, { pointerId: 2 }); input('up', 0.99, 0.99, { pointerId: 2 }); release();
  expect(summary(), 'another pointer pressed elsewhere before the release').toBe(empty);
  press(); escape(); input('down', ...mark, { button: 2 }); release();
  expect(summary(), 'the other button pressed there before the release').toBe(empty);
  input('up', ...mark, { button: 2 });
  press(); escape(); ctrlMenu(); release();
  expect(summary(), 'Ctrl and the other button before the release').toBe(empty);
  press(); toggleBrush(); release();
  expect(summary(), 'range selection turned off while pressed').toBe(empty);
  // The release is never seen. With another button down, the next press has no pointerdown of its own, which an engine that hears pointers misses.
  toggleBrush(); press();
  if (hears === 'mouse') input('down', ...mark, { button: 2 });
  toggleBrush(); press(); release();
  expect(summary(), 'the click of a new press').toContain(chosen);
});

it('does not select a mark when a touch on it was cancelled and lifted there (#4531)', async () => {
  Object.assign(echarts.env, { pointerEventsSupported: false, touchEventsSupported: true });
  const { image, mark: [x, y], escape } = await markOf(<AnalysisChart chartId="c" title="Chart" unit="s" spec={scatter} />, [2, 2]);
  // jsdom has no layout to place a finger by, so each carries its own offsets.
  const finger = (identifier: number, left: number, top: number) => ({ identifier, clientX: 420 * left, clientY: 260 * top, offsetX: 420 * left, offsetY: 260 * top });
  const first = finger(1, x, y);
  const second = finger(2, 0.99, 0.99);
  const touch = (type: 'start' | 'end', changed: typeof first, down: (typeof first)[]) => act(() => {
    const target = image.querySelector('svg')!;
    const { identifier: pointerId, clientX, clientY } = changed;
    target.dispatchEvent(new PointerEvent(type === 'start' ? 'pointerdown' : 'pointerup', { bubbles: true, button: 0, pointerId, isPrimary: pointerId === 1, pointerType: 'touch', clientX, clientY }));
    target.dispatchEvent(Object.assign(new Event(`touch${type}`, { bubbles: true, cancelable: true }), { touches: down, targetTouches: down, changedTouches: [changed] }));
  });
  const empty = summary();
  // zrender makes the click from the `touchend` itself.
  touch('start', first, [first]); escape(); touch('end', first, []);
  expect(summary()).toBe(empty);
  touch('start', first, [first]); escape(); touch('start', second, [first, second]); touch('end', first, [second]); touch('end', second, []);
  expect(summary(), 'a second finger outside the plot before the release').toBe(empty);
  touch('start', first, [first]); touch('end', first, []);
  expect(summary(), 'a tap still selects').toContain('Alpha');
});

it('does not choose a bar that stays drawn when range selection is turned off while it is pressed (#4531)', async () => {
  const onActiveCategoryChange = vi.fn();
  const { press, release } = await markOf(<AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" orientation="horizontal" markContinuity horizontal={{ rowPitch: 40, onActiveCategoryChange }} series={series} />, [0.2, 2]);
  press(); toggleBrush(); release();
  expect(onActiveCategoryChange).not.toHaveBeenCalled();
  press(); release();
  expect(onActiveCategoryChange).toHaveBeenCalledExactlyOnceWith('C', 'pointer');
});

it.each([
  { name: 'after the release', x: 0.3, y: 0.5, release: true },
  { name: 'after a press outside the plot', x: 0.3, y: 0.99, release: false },
])('leaves Escape alone $name (#4531)', async ({ x, y, release }) => {
  const { at, escape } = await mount(vertical);
  const heard = vi.fn();
  document.addEventListener('keydown', heard);
  try {
    at('mousedown', x, y);
    if (release) at('mouseup', x, y);
    // `fireEvent` reports false for a prevented event.
    escape(screen.getByLabelText('elsewhere'));
    expect(heard).toHaveBeenCalledOnce();
  } finally { document.removeEventListener('keydown', heard); }
});

it('keeps an Escape that cancels a drag from closing the open range editor (#4531)', async () => {
  const { at, escape } = await mount(vertical);
  expect(screen.getByRole('dialog')).toBeVisible();
  const heard = vi.fn();
  document.addEventListener('keydown', heard, true);
  try {
    at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
    escape(screen.getByLabelText('elsewhere'));
    expect(heard).not.toHaveBeenCalled();
    escape(screen.getByLabelText('elsewhere'));
    expect(heard).toHaveBeenCalledOnce();
  } finally { document.removeEventListener('keydown', heard, true); }
});

/** Whether an Escape pressed now reaches the rest of the page. */
function escapeIsHeard(escape: (target: Element) => void) {
  const heard = vi.fn();
  document.addEventListener('keydown', heard);
  try { escape(screen.getByLabelText('elsewhere')); } finally { document.removeEventListener('keydown', heard); }
  return heard.mock.calls.length === 1;
}
const toggleBrush = () => fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
const frame = CASES[0]!;
const scatterCase = CASES[2]!;

type Mounted = Awaited<ReturnType<typeof mount>>;
/** `gone`: the release never reaches this window. */
type End = { name: string; end: (chart: Mounted) => void; off?: boolean; gone?: boolean };
const ENDS: End[] = [
  { name: 'the browser cancels the pointer', end: ({ input }) => input('cancel', 0.5, 0.5) },
  { name: 'another element takes the capture', end: () => act(() => loseCapture(1)) },
  { name: 'the window loses focus', end: () => fireEvent.blur(window), gone: true },
  { name: 'Brush is turned off', end: toggleBrush, off: true },
  { name: 'Brush is turned off and on', end: () => { toggleBrush(); toggleBrush(); } },
];
it.each(INPUTS.flatMap(input => [
  ...[frame, scatterCase].flatMap(chart => ENDS.map(end => ({ ...end, chart, on: chart.name }))),
  // A fixed row pitch drops the Zoom, which rebuilds the option under the same kind of Brush.
  { name: 'a redraw replaces the controller', chart: CASES[1]!, on: CASES[1]!.name, off: false,
    end: ({ rerender }: Mounted) => { rerender(pitched); rerender(horizontal); } },
].map(end => ({ ...end, input })) as (End & { chart: (typeof CASES)[number]; on: string; input: Input })[]))('ends the drag and gives Escape back when $name on $on, $input events (#4531)', async ({ end, off, gone, input, chart: { node, drag } }) => {
  engineHears(input);
  const chart = await mount(node);
  const empty = summary();
  chart.at('mousedown', ...drag.from); chart.at('mousemove', ...drag.to);
  expect(chart.covers()).toBe(1);
  end(chart);
  expect(chart.covers(), 'the dragged band is gone').toBe(0);
  expect(escapeIsHeard(chart.escape), 'Escape is not swallowed').toBe(true);
  if (!gone) chart.at('mouseup', ...drag.to);
  expect(summary(), 'the release selects nothing').toBe(empty);

  if (off) toggleBrush();
  // A press and release in one place is a click. The old drag would end here and select its range.
  chart.at('mousedown', ...drag.other[0]); chart.at('mouseup', ...drag.other[0]);
  expect(summary(), 'the next press does not finish the old range').toBe(empty);
  chart.at('mousedown', ...drag.other[0]); chart.at('mousemove', ...drag.other[1]); chart.at('mouseup', ...drag.other[1]);
  expect(summary()).toContain(drag.next);
});

it('keeps the drag and its Escape through a redraw that keeps the controller (#4531)', async () => {
  const chart = await mount(vertical);
  chart.at('mousedown', 0.2, 0.5); chart.at('mousemove', 0.4, 0.5);
  chart.rerender(<AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" series={[{ ...series[0]!, points: ROWS.map((x, n) => [x, n + 2] as [string, number]) }]} />);
  expect(chart.covers()).toBe(1);
  expect(escapeIsHeard(chart.escape)).toBe(false);
  expect(chart.covers()).toBe(0);
  chart.at('mouseup', 0.4, 0.5);

  chart.at('mousedown', 0.7, 0.5); chart.at('mousemove', 0.9, 0.5);
  chart.rerender(vertical);
  chart.at('mouseup', 0.9, 0.5);
  expect(summary(), 'the release still selects').toContain('선택 구간: C – D');
});

const OUTSIDE: [number, number] = [1.4, 0.1];
it.each(INPUTS.flatMap(input => [frame, scatterCase].map(chart => ({ ...chart, input }))))('selects a drag whose first move is already outside, on $name with $input events (#4531)', async ({ node, input, drag: { from, to, other } }) => {
  engineHears(input);
  const slow = await mount(node);
  slow.at('mousedown', ...from); slow.at('mousemove', ...to); slow.at('mousemove', ...OUTSIDE); slow.at('mouseup', ...OUTSIDE);
  const ordinary = summary();
  cleanup();

  const fast = await mount(node);
  const empty = summary();
  fast.at('mousedown', ...from); fast.at('mousemove', ...OUTSIDE); fast.at('mouseup', ...OUTSIDE);
  const chosen = summary();
  expect(chosen).not.toBe(empty);
  expect(chosen, 'the same range as a drag that moved inside first').toBe(ordinary);
  expect(escapeIsHeard(fast.escape), 'the drag is over').toBe(true);
  fast.at('mousedown', ...other[0]); fast.at('mouseup', ...other[0]);
  expect(summary(), 'the next press is a click').toBe(chosen);
});

it.each(INPUTS)('lets no other pointer or button move, end or replace the drag, with %s events (#4531)', async hears => {
  engineHears(hears);
  const { input, at, covers, escape } = await mount(vertical);
  const empty = summary();
  const others = () => {
    for (const [x, y] of [[0.8, 0.5], [1.4, 0.5]] as const) for (const kind of ['down', 'move', 'up'] as const) input(kind, x, y, { pointerId: 2 });
    input('down', 0.8, 0.5, { button: 2 }); input('up', 0.8, 0.5, { button: 2 });
  };
  at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
  others();
  expect(summary(), 'nothing is selected yet').toBe(empty);
  expect(covers()).toBe(1);
  expect(escapeIsHeard(escape), 'Escape still belongs to the drag').toBe(false);
  expect(covers()).toBe(0);
  at('mouseup', 0.4, 0.5);

  at('mousedown', 0.7, 0.5); at('mousemove', 0.9, 0.5);
  others();
  at('mouseup', 0.9, 0.5);
  expect(summary(), 'the range of the pointer that pressed').toContain('선택 구간: C – D');
  expect(escapeIsHeard(escape)).toBe(true);
  // A pointer that is new after the drag drags as usual.
  input('down', 0.2, 0.5, { pointerId: 3 }); input('move', 0.4, 0.5, { pointerId: 3 }); input('up', 0.4, 0.5, { pointerId: 3 });
  expect(summary()).toContain('선택 구간: A – B');
});

it.each(INPUTS)('keeps the drag when the other button is released first, with %s events (#4531)', async hears => {
  engineHears(hears);
  const { input, at, covers } = await mount(vertical);
  const empty = summary();
  at('mousedown', 0.2, 0.5); at('mousemove', 0.3, 0.5);
  input('down', 0.3, 0.5, { button: 2 }); at('mousemove', 0.4, 0.5); input('up', 0.4, 0.5, { button: 2 });
  expect(covers()).toBe(1);
  expect(summary(), 'nothing is selected yet').toBe(empty);
  at('mousemove', 0.9, 0.5); at('mouseup', 0.9, 0.5);
  expect(summary(), 'the range at the release of the button that pressed').toContain('선택 구간: A – D');
});

it.each(INPUTS)('cancels the drag when its own button is released before the other, with %s events (#4531)', async hears => {
  engineHears(hears);
  const { input, at, covers, escape } = await mount(vertical);
  const empty = summary();
  at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
  input('down', 0.4, 0.5, { button: 2 });
  expect(covers()).toBe(1);
  at('mouseup', 0.4, 0.5);
  expect(covers(), 'the dragged band is gone').toBe(0);
  expect(summary()).toBe(empty);
  expect(escapeIsHeard(escape), 'Escape is not swallowed').toBe(true);
  at('mousemove', 0.9, 0.5);
  expect(covers(), 'moving on starts nothing').toBe(0);
  input('up', 0.9, 0.5, { button: 2 });
  expect(summary(), 'the other release selects nothing').toBe(empty);

  at('mousedown', 0.7, 0.5); at('mousemove', 0.9, 0.5); at('mouseup', 0.9, 0.5);
  expect(summary(), 'the next drag selects').toContain('선택 구간: C – D');
});

it.each(INPUTS)('starts over at a second press when the release was never seen, with %s events (#4531)', async hears => {
  engineHears(hears);
  const { at, covers } = await mount(vertical);
  const empty = summary();
  at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
  captured.clear();
  at('mousedown', 0.7, 0.5);
  expect(covers()).toBe(0);
  expect(summary(), 'the old range is not selected').toBe(empty);
  at('mousemove', 0.9, 0.5); at('mouseup', 0.9, 0.5);
  expect(summary()).toContain('선택 구간: C – D');
});

it('does not finish the old range at the next press when the engine missed the release (#4531)', async () => {
  const { at, escape } = await mount(vertical);
  const empty = summary();
  at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
  window.addEventListener('mouseup', event => event.stopPropagation(), { capture: true, once: true });
  at('mouseup', 0.4, 0.5);
  expect(escapeIsHeard(escape)).toBe(true);
  at('mousedown', 0.7, 0.5);
  expect(summary()).toBe(empty);
  at('mousemove', 0.9, 0.5); at('mouseup', 0.9, 0.5);
  expect(summary()).toContain('선택 구간: C – D');
});

it('keeps the drag when a control, not the window, loses focus (#4531)', async () => {
  const { at, covers, escape } = await mount(vertical);
  at('mousedown', 0.2, 0.5); at('mousemove', 0.4, 0.5);
  fireEvent.blur(screen.getByLabelText('elsewhere'));
  expect(covers()).toBe(1);
  expect(escapeIsHeard(escape)).toBe(false);
});

const brushModel = (chart: echarts.ECharts) => (chart as unknown as { getModel(): { getComponent(name: string): unknown } }).getModel().getComponent('brush');
it('replaces only the controller that took the press (#4531)', async () => {
  const { chart, input, at, rerender } = await mount(horizontal);
  at('mousedown', 0.5, 0.2); at('mousemove', 0.5, 0.4);
  rerender(pitched); rerender(horizontal);
  const replacement = brushModel(chart);
  input('cancel', 0.5, 0.4);
  expect(brushModel(chart)).toBe(replacement);
});

/** A scatter whose selection lives in the URL, beside a control that changes the URL. */
function boundScatter() {
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [testMenu({ pageKeys: ['mark', 'sort'] })],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  function Plot() {
    const { pageParam, setPage } = usePlatform();
    const mark = pageParam('mark');
    return <>
      <button type="button" onClick={() => setPage({ sort: 'desc' })}>Sort</button>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="c" title="Chart" unit="s" spec={scatter} markSelection={{ keys: mark ? [mark] : [], onChange: keys => setPage({ mark: keys[0] ?? null }) }} />
      </DeclaredQueryPanelContext.Provider>
    </>;
  }
  return <PlatformProvider registry={registry} adapter={adapter}><Plot /></PlatformProvider>;
}

it('gives Escape back when a URL change drops the drag of a bound chart (#4531)', async () => {
  const chart = await mount(boundScatter());
  const { from, to } = scatterCase.drag;
  chart.at('mousedown', ...from); chart.at('mousemove', ...to);
  expect(chart.covers()).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
  await waitFor(() => expect(chart.covers()).toBe(0));
  expect(escapeIsHeard(chart.escape)).toBe(true);
});

it('leaves the engine alone when a URL change finds no drag on a bound chart (#4531)', async () => {
  const { chart, at } = await mount(boundScatter());
  const controller = brushModel(chart);
  // A press on the axis labels expects marks, but Brush does not start there.
  at('mousedown', 0.3, 0.99);
  fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
  await waitFor(() => expect(window.location.search).toContain('sort=desc'));
  expect(brushModel(chart)).toBe(controller);
});

it('keeps the range editor through the release and click of a cancelled drag, then closes it as usual (#4531)', async () => {
  const chart = await mount(vertical);
  // The popover starts to listen for outside presses one task after it opens, and settles their click one task later.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settle = () => act(() => { vi.runAllTimers(); });
  const reopen = () => { toggleBrush(); toggleBrush(); settle(); };
  const outsidePresses = vi.fn();
  window.addEventListener('dismissableLayer.pointerDownOutside', outsidePresses, true);
  const cancelled = () => {
    outsidePresses.mockClear();
    chart.at('mousedown', 0.2, 0.5); chart.at('mousemove', 0.4, 0.5);
    chart.escape(screen.getByLabelText('elsewhere'));
    chart.at('mouseup', 0.4, 0.5); chart.click();
    settle();
    expect(outsidePresses, 'the popover did take the press for one outside it').toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog'), 'the cancelled drag is not a press outside').toBeVisible();
  };
  try {
    reopen();
    cancelled();
    chart.escape(screen.getByLabelText('elsewhere'));
    settle();
    expect(screen.queryByRole('dialog')).toBeNull();

    reopen();
    cancelled();
    const outside = screen.getByLabelText('elsewhere');
    fireEvent.pointerDown(outside, { button: 0 }); fireEvent.pointerUp(outside); fireEvent.click(outside);
    settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { window.removeEventListener('dismissableLayer.pointerDownOutside', outsidePresses, true); }
});

/** What is still listening on the window and the document of all that was added since. Told by the calls and their abort signals. */
function watchListeners() {
  type Entry = { target: EventTarget; type: string; listener: unknown; capture: boolean; signal?: AbortSignal };
  let entries: Entry[] = [];
  const captures = (options: unknown) => typeof options === 'object' ? !!(options as AddEventListenerOptions | null)?.capture : !!options;
  const spies = [window, document].flatMap(target => {
    const { addEventListener: add, removeEventListener: remove } = target;
    return [
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, listener: EventListener, options?: AddEventListenerOptions | boolean) => {
        entries.push({ target, type, listener, capture: captures(options), signal: typeof options === 'object' ? options.signal : undefined });
        add.call(target, type, listener, options);
      }) as never),
      vi.spyOn(target, 'removeEventListener').mockImplementation(((type: string, listener: EventListener, options?: EventListenerOptions | boolean) => {
        entries = entries.filter(entry => entry.target !== target || entry.type !== type || entry.listener !== listener || entry.capture !== captures(options));
        remove.call(target, type, listener, options);
      }) as never),
    ];
  });
  const live = () => entries.filter(entry => !entry.signal?.aborted);
  return {
    identities: () => new Set(live().map(entry => entry.listener)),
    left: (except?: ReadonlySet<unknown>) => live().filter(entry => !except?.has(entry.listener)).map(entry => entry.type),
    stop: () => { for (const spy of spies) spy.mockRestore(); },
  };
}
/** The chart frame stays and its engine goes, as when a filter leaves no data. */
const emptied = <AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category" allEmptyLabel="No values" series={[{ ...series[0]!, points: ROWS.map(x => [x, null] as [string, null]) }]} />;

it.each([
  { name: 'the page closes after a cancelled drag', cancelled: true, close: () => { cleanup(); } },
  { name: 'the page closes during a drag', cancelled: false, close: () => { cleanup(); } },
  { name: 'only the engine closes after a cancelled drag', cancelled: true, close: ({ rerender }: Mounted) => { rerender(emptied); } },
  { name: 'only the engine closes during a drag', cancelled: false, close: ({ rerender }: Mounted) => { rerender(emptied); } },
  { name: 'a consumer closes the engine after a cancelled drag', cancelled: true, close: ({ chart }: Mounted) => { act(() => { chart.dispose(); }); } },
  { name: 'a consumer closes the engine during a drag', cancelled: false, close: ({ chart }: Mounted) => { act(() => { chart.dispose(); }); } },
].flatMap(row => INPUTS.map(input => ({ ...row, input }))))('leaves no listener of the chart behind when $name, with $input events (#4573)', async ({ cancelled, close, input }) => {
  engineHears(input);
  // What a page adds once for all its charts.
  await mount(vertical);
  cleanup();
  // The focus that left with an open popover is settled once the document reports the removal, in a microtask.
  const removed = () => Promise.resolve();
  await removed();
  // Identify the document's shared focus listeners by registering a holder with no chart mounted.
  const control = document.body.appendChild(document.createElement('button'));
  control.focus();
  const listeners = watchListeners();
  try {
    const unregister = setLastFocusHolder(() => null);
    const focusListeners = listeners.identities();
    unregister();
    control.remove();

    // What the page that stays keeps for itself, without a drag. A page that closes keeps nothing.
    close(await mount(vertical));
    await removed();
    const own = listeners.left().sort();
    const ownWithoutFocus = listeners.left(focusListeners).sort();
    if (!screen.queryByLabelText('elsewhere')) expect(own).toEqual([]);
    cleanup();
    await removed();
    expect(listeners.left()).toEqual([]);

    const chart = await mount(vertical);
    chart.at('mousedown', 0.2, 0.5); chart.at('mousemove', 0.4, 0.5);
    if (cancelled) {
      chart.escape();
      expect(listeners.left(), 'the cancelled press waits for the next one').toEqual(expect.arrayContaining(['touchend', 'contextmenu']));
    }
    const applied = vi.spyOn(chart.chart, 'setOption');
    close(chart);
    expect(chart.chart.isDisposed()).toBe(true);
    expect(applied, 'a closing engine takes no option').not.toHaveBeenCalled();
    expect(listeners.left(focusListeners).sort(), 'chart listeners are gone at close').toEqual(ownWithoutFocus);
    await removed();
    expect(listeners.left().sort()).toEqual(own);
  } finally {
    listeners.stop();
  }
});

it('drags again on the engine that follows a closed one (#4573)', async () => {
  const chart = await mount(vertical);
  chart.at('mousedown', 0.2, 0.5); chart.at('mousemove', 0.4, 0.5); chart.escape();
  chart.rerender(emptied);
  chart.rerender(vertical);
  const image = await screen.findByRole('img', { name: /^Chart/ });
  await waitFor(() => { expect(echarts.getInstanceByDom(image)?.getOption()?.series).toBeDefined(); });
  const input = (type: string, x: number) => act(() => {
    const init = { bubbles: true, cancelable: true, button: 0, buttons: type === 'up' ? 0 : 1, clientX: 420 * x, clientY: 130, pointerId: 1, pointerType: 'mouse' };
    const target = image.querySelector('svg')!;
    target.dispatchEvent(new PointerEvent(`pointer${type}`, init));
    target.dispatchEvent(new MouseEvent(`mouse${type}`, init));
  });
  input('down', 0.7); input('move', 0.9); input('up', 0.9);
  expect(summary()).toContain('선택 구간: C – D');
});
