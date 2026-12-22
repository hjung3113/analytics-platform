import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { House } from 'lucide-react';
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';

// ECharts and its BrushController stay real. jsdom needs a renderer without a canvas context.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return { ...actual, init: (el: HTMLElement | null, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: 420, height: 260 }) };
});
echarts.use(SVGRenderer);

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  echarts.setPlatformAPI({ measureText: text => ({ width: text.length * 7 }) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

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
  // React hears `pointerdown` before zrender receives the matching `mousedown`. Places are fractions of the canvas.
  const at = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
    const place = { clientX: box.x * x, clientY: box.y * y };
    if (type === 'mousedown') fireEvent.pointerDown(image, { button: 0, ...place });
    if (type === 'mouseup') fireEvent.pointerUp(window, place);
    act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: place.clientX, zrY: place.clientY })));
  };
  const covers = () => (chart.getZr().storage.getDisplayList(true) as unknown as { name?: string; parent?: { name?: string }; style?: { lineWidth?: number }; ignore?: boolean }[])
    .filter(shape => shape.name === 'main').length;
  /** The browser's click after a release on the canvas. */
  const click = () => fireEvent.click(image);
  return { image, at, click, covers, rerender: (next: React.ReactNode) => rerender(page(next)), escape: (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'Escape' }) };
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

type End = { name: string; end: (chart: Awaited<ReturnType<typeof mount>>) => void; off?: boolean };
const ENDS: End[] = [
  { name: 'the browser cancels the pointer', end: () => fireEvent.pointerCancel(window) },
  { name: 'Brush is turned off', end: toggleBrush, off: true },
  { name: 'Brush is turned off and on', end: () => { toggleBrush(); toggleBrush(); } },
];
it.each([
  ...[frame, scatterCase].flatMap(chart => ENDS.map(end => ({ ...end, chart, on: chart.name }))),
  // A fixed row pitch drops the Zoom, which rebuilds the option under the same kind of Brush.
  { name: 'a redraw replaces the controller', chart: CASES[1]!, on: CASES[1]!.name, off: false,
    end: ({ rerender }: Awaited<ReturnType<typeof mount>>) => { rerender(pitched); rerender(horizontal); } },
] as (End & { chart: (typeof CASES)[number]; on: string })[])('ends the drag and gives Escape back when $name on $on (#4531)', async ({ end, off, chart: { node, drag } }) => {
  const chart = await mount(node);
  const empty = summary();
  chart.at('mousedown', ...drag.from); chart.at('mousemove', ...drag.to);
  expect(chart.covers()).toBe(1);
  end(chart);
  expect(chart.covers(), 'the dragged band is gone').toBe(0);
  expect(escapeIsHeard(chart.escape), 'Escape is not swallowed').toBe(true);
  chart.at('mouseup', ...drag.to);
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
});

it('gives Escape back when a URL change drops the drag of a bound chart (#4531)', async () => {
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
  const chart = await mount(<PlatformProvider registry={registry} adapter={adapter}><Plot /></PlatformProvider>);
  const { from, to } = scatterCase.drag;
  chart.at('mousedown', ...from); chart.at('mousemove', ...to);
  expect(chart.covers()).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
  await waitFor(() => expect(chart.covers()).toBe(0));
  expect(escapeIsHeard(chart.escape)).toBe(true);
});

it('keeps the range editor through the release and click of a cancelled drag, then closes it as usual (#4531)', async () => {
  const chart = await mount(vertical);
  // The popover listens for outside presses and settles their click one task later.
  const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
  await settle();
  const cancelled = async () => {
    chart.at('mousedown', 0.2, 0.5); chart.at('mousemove', 0.4, 0.5);
    chart.escape(screen.getByLabelText('elsewhere'));
    chart.at('mouseup', 0.4, 0.5); chart.click();
    await settle();
    expect(screen.getByRole('dialog'), 'the cancelled drag is not a press outside').toBeVisible();
  };
  await cancelled();
  chart.escape(screen.getByLabelText('elsewhere'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  toggleBrush(); toggleBrush();
  await settle();
  await cancelled();
  const outside = screen.getByLabelText('elsewhere');
  fireEvent.pointerDown(outside, { button: 0 }); fireEvent.pointerUp(outside); fireEvent.click(outside);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
