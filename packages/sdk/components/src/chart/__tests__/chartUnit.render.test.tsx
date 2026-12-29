import { cloneElement, type ReactElement, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider, useI18n } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitDockPanelGeometry } from '../../dock/panelGeometry';
import { itemAt } from '../../itemAt';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type AnalysisChartProps } from '../AnalysisChart';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { valueWithUnit, withUnit } from '../chartUnitText';
import { SmallMultiplesGrid } from '../SmallMultiplesGrid';

/** The size of the panel, as the browser would lay it out. */
const box = { width: 0, height: 0 };
const observers = new Set<() => void>();
class SizeObserver {
  private readonly targets = new Set<Element>();
  private readonly report: () => void;
  constructor(callback: ResizeObserverCallback) {
    this.report = () => { this.targets.forEach(target => { callback([{ target, contentRect: { ...box } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }); };
    observers.add(this.report);
  }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { observers.delete(this.report); }
}
const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame); });
async function resize([width, height]: readonly [number, number]) {
  Object.assign(box, { width, height });
  act(() => { observers.forEach(report => { report(); }); });
  await frames();
}

let letter = 7;
let measured: string[] = [];
const widthOf = (text: string) => [...text].reduce((sum, each) => sum + (each === '·' ? 3 : each === '国' ? 12 : letter), 0);
beforeEach(() => {
  letter = 7; measured = []; observers.clear();
  setChartTextMeasurer(text => { measured.push(text); return widthOf(text); });
  vi.stubGlobal('ResizeObserver', SizeObserver);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => box.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => box.height);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, box.width, box.height));
  // jsdom supplies the DOM. The engine lays out its real scene.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({ canvas: this, measureText: (text: string) => ({ width: widthOf(text) }) }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A unit no other word of a chart holds. */
const UNIT = 'qz';
const LONG = 'qz per completed batch of one lot';
const NAMES = ['Etch', 'Clean', 'Polish'];
const VALUES = [30, 20, 10];
const item = (label: string, i: number) => ({ id: label, label, value: itemAt(VALUES, i), colorToken: 'chart-series-1' as const });
const bars = (more: Partial<ChartSeries> = {}, scale = 1): ChartSeries => ({ id: 'a', name: 'Runs', color: 'chart-series-1', kind: 'bar', points: NAMES.map((name, i) => [name, itemAt(VALUES, i) * scale]), ...more });
type Unit = { unit: string };
type Frame = Partial<AnalysisChartFrameProps>;
const frame = (more: Frame = {}) => ({ unit }: Unit) => <AnalysisChartFrame {...{ chartId: 'unit', title: 'Synthetic', unit, xType: 'category', size: 'fill', chrome: 'standard', series: [bars()], ...more } as AnalysisChartFrameProps} />;
const kind = (spec: AnalysisChartProps['spec'], more: Partial<AnalysisChartProps> = {}) => ({ unit }: Unit) => <AnalysisChart {...{ chartId: 'unit', title: 'Synthetic', unit, size: 'fill', chrome: 'standard', spec, ...more } as AnalysisChartProps} />;
const cells = NAMES.flatMap((x, i) => ['Row 1', 'Row 2'].map((y, j) => ({ x, y, value: itemAt(VALUES, i) + j })));
const CHARTS = {
  'line': frame({ series: [bars({ kind: 'line' })] }),
  'vertical bars': frame(),
  'horizontal bars': frame({ orientation: 'horizontal' }),
  'horizontal bars of a fixed pitch': frame({ orientation: 'horizontal', horizontal: { rowPitch: 28 } } as Frame),
  'Top N': kind({ kind: 'topNBar', defaultExpanded: true, items: NAMES.map(item) }),
  'box plot': kind({ kind: 'boxPlot', whisker: 'minMax', groups: NAMES.map(label => ({ id: label, label, stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 } })) }),
  'Pareto': kind({ kind: 'pareto', items: NAMES.map(item) }),
  'heatmap': kind({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells }),
  'donut': kind({ kind: 'donut', slices: NAMES.map(item) }),
  'Sankey': kind({ kind: 'sankey', items: NAMES.map(label => ({ id: label, label })), paths: [{ steps: NAMES, value: 30 }] }),
  'scatter': kind({ kind: 'scatter', xLabel: 'Hours', xUnit: '', yLabel: 'Size', points: VALUES.map((y, i) => ({ id: `P${i}`, x: i + 1, y })) }),
  'histogram': ({ unit }: Unit) => kind({ kind: 'histogram', xLabel: 'Size', xUnit: unit, bins: VALUES.map((count, i) => ({ start: i, end: i + 1, count })) })({ unit }),
  'small multiples': ({ unit }: Unit) => <SmallMultiplesGrid title="Synthetic" unit={unit} series={NAMES.map(name => ({ id: name, label: name, points: [{ x: '2026-10-01T00:00:00', y: 1 }, { x: '2026-10-02T00:00:00', y: 3 }] }))} />,
} satisfies Record<string, (given: Unit) => ReactElement<{ chrome?: string }>>;

type Painted = { text: string; x: number; y: number; width: number; height: number };
const engines = () => [...document.querySelectorAll<HTMLElement>('div')].flatMap(element => getInstanceByDom(element) ?? []);
/** The texts on the canvas and where they stand. */
const painted = (charts: ECharts[] = engines()): Painted[] => charts.flatMap(chart => chart.getZr().storage.getDisplayList(true).flatMap(mark => {
  const { style, ignore } = mark as unknown as { style: { text?: string }; ignore?: boolean };
  if (mark.type !== 'tspan' || ignore || !style.text) return [];
  const rect = mark.getBoundingRect().clone();
  const transform = mark.getComputedTransform();
  if (transform) rect.applyTransform(transform);
  return [{ text: style.text, x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
}));
/** The words beside the canvas that a reader sees, and no reading (caption for a screen reader, summary, table). */
const beside = () => {
  const words: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('.sr-only, [aria-live], [role="status"], table, header, [data-chart-unit]')) words.push(walker.currentNode.textContent ?? '');
  // Each part of the unit line is an element of its own, and a reader sees one line.
  words.push(...[...document.querySelectorAll('[data-chart-unit]')].map(({ textContent }) => textContent ?? ''));
  // The sentence that sums a Sankey up is a reading.
  return words.filter(text => !text.startsWith('서로 다른 경로'));
};
const PLAIN = (node: ReactNode) => node;
const Switch = ({ children }: { children: ReactNode }) => { const { setLang } = useI18n(); return <><button type="button" onClick={() => setLang('en')}>other language</button>{children}</>; };
async function mount(build: (given: Unit) => ReactNode, [width, height]: readonly [number, number], unit = UNIT, wrap: (node: ReactNode) => ReactNode = PLAIN) {
  Object.assign(box, { width, height });
  const view = (next: string, more: typeof wrap, from = build) => <I18nProvider>{more(from({ unit: next }))}</I18nProvider>;
  const { rerender } = render(view(unit, wrap));
  await frames(); await act(() => vi.dynamicImportSettled()); await frames();
  return async (next = unit, more = wrap, from = build) => { rerender(view(next, more, from)); await frames(); };
}
const SIZES = [[340, 320], [550, 320], [550, 170]] as const;
type Name = keyof typeof CHARTS;
const VERTICAL: Name[] = ['line', 'vertical bars', 'box plot', 'Pareto'];
const HORIZONTAL: Name[] = ['horizontal bars', 'horizontal bars of a fixed pitch', 'Top N'];
const NO_AXIS: Name[] = ['heatmap', 'donut', 'Sankey', 'small multiples'];
const says = (unit = UNIT) => ({ canvas: painted().filter(({ text }) => text.includes(unit)).map(({ text }) => text), page: beside().filter(text => text.includes(unit)) });
const at = (text: string) => itemAt(painted().filter(each => each.text === text), 0);
const each = (names: Name[]) => names.flatMap(name => SIZES.map(size => [name, ...size] as const));

describe('a picture says its unit once (#4605)', () => {
  it.each(each([...VERTICAL, ...HORIZONTAL]))('%s at %ix%i: as the name of its value axis', async (name, ...size) => {
    await mount(CHARTS[name], size);
    expect(says()).toEqual({ canvas: [UNIT], page: [] });
  });
  it.each(each(NO_AXIS))('%s at %ix%i: on the unit line', async (name, ...size) => {
    await mount(CHARTS[name], size);
    expect(says()).toEqual({ canvas: [], page: [`단위: ${UNIT}`] });
  });
  it.each(each(HORIZONTAL))('%s at %ix%i: beside 0, clear of the names', async (name, ...size) => {
    await mount(CHARTS[name], size);
    const [unit, zero] = [at(UNIT), at('0')];
    // Closer than 8px, the unit and the number read as one phrase.
    expect(zero.x - unit.x - unit.width).toBeGreaterThanOrEqual(8);
    expect(zero.x - unit.x - unit.width).toBeLessThan(16);
    expect(unit.y).toBeCloseTo(zero.y, 0);
    expect(unit.x).toBeGreaterThanOrEqual(0);
    for (const { text, y, height } of painted().filter(({ text }) => NAMES.includes(text))) expect(y + height, text).toBeLessThanOrEqual(unit.y);
  });
  it.each(each(VERTICAL))('%s at %ix%i: above the numbers of the axis', async (name, ...size) => {
    await mount(CHARTS[name], size);
    const [unit, top] = [at(UNIT), Math.min(...painted().filter(({ text }) => /^\d+$/.test(text)).map(({ y }) => y))];
    expect(unit.y + unit.height).toBeLessThanOrEqual(top);
    expect(unit.y).toBeGreaterThanOrEqual(0);
  });
  it.each(each([...VERTICAL, ...HORIZONTAL]))('%s at %ix%i: on the unit line when the axis has no room for it', async (name, ...size) => {
    await mount(CHARTS[name], size, LONG);
    expect(says()).toEqual({ canvas: [], page: [`단위: ${LONG}`] });
  });
  it.each(Object.keys(CHARTS) as Name[])('%s: nowhere, with no room kept, when there is none', async name => {
    for (const unit of ['', '  ']) {
      await mount(CHARTS[name], [340, 320], unit);
      expect([...painted().map(({ text }) => text), ...beside()].filter(text => /단위|\(\s*\)/.test(text))).toEqual([]);
      expect(document.querySelector('[data-chart-unit]')).toBeNull();
      cleanup();
    }
  });
});

describe('two value axes', () => {
  const right = (rightUnit: string, own?: string) => frame({ vertical: { rightAxis: { unit: rightUnit } }, series: [bars(), bars({ id: 'b', name: 'Lots', kind: 'line', axis: 'right' }), ...(own === undefined ? [] : [bars({ id: 'c', name: 'Defects', kind: 'line', unit: own })])] } as Frame);
  it.each(SIZES)('name one unit each at %ix%i, and the legend names only a unit neither says', async (...size) => {
    await mount(right('wv', 'pk'), size);
    expect([says(), says('wv'), says('pk')]).toEqual([{ canvas: [UNIT], page: [] }, { canvas: ['wv'], page: [] }, { canvas: [], page: ['Defects (pk)'] }]);
    expect(at('wv').x).toBeGreaterThan(at(UNIT).x + 200);
    cleanup();
    await mount(right('wv per hour of the shift'), size);
    expect([says(), says('wv')]).toEqual([{ canvas: [UNIT], page: [] }, { canvas: [], page: ['오른쪽 단위: wv per hour of the shift'] }]);
  });
  it.each(SIZES)('of a Pareto at %ix%i: the right one says percent on its ticks and has no name', async (...size) => {
    await mount(CHARTS.Pareto, size);
    const drawn = painted().map(({ text }) => text);
    expect(drawn).not.toContain('%');
    expect(drawn).toContain('100%');
  });
  it.each(['vertical', 'horizontal'] as const)('a %s percent chart says its sign once', async orientation => {
    await mount(frame({ orientation, stackMode: 'percent', reaggregation: 'sum', [orientation]: { valueLabels: 'segment' }, series: [bars(), bars({ id: 'b', name: 'Lots' })] } as Frame), [550, 320]);
    expect(painted().map(({ text }) => text)).toContain('100');
    if (orientation === 'horizontal') expect(painted().filter(({ text }) => /^50(\.0)?$/.test(text)).length).toBeGreaterThan(0);
    expect(says('%')).toEqual({ canvas: ['%'], page: [] });
    expect(says()).toEqual({ canvas: [], page: [] });
  });
});

describe('what a menu declares', () => {
  it('repeats the unit in the totals it asked for, and in a format that ends in it', async () => {
    await mount(frame({ orientation: 'horizontal', stacked: true, reaggregation: 'sum', horizontal: { valueLabels: 'total', totalUnit: true }, series: [bars(), bars({ id: 'b', name: 'Lots' })] } as Frame), [550, 320]);
    expect(says().canvas.sort()).toEqual([`20 ${UNIT}`, `40 ${UNIT}`, `60 ${UNIT}`, UNIT]);
    cleanup();
    await mount(kind({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells, valueFormat: value => `${value} ${UNIT}` }), [550, 320], '');
    expect(says().canvas).toHaveLength(cells.length);
    expect(document.querySelector('[data-chart-unit]')).toBeNull();
  });
  it.each([['a hidden legend', { legend: false }], ['a legend at the side', { legendPlacement: 'side' }], ['a legend below', { legendPlacement: 'bottom' }], ['the least chrome', { chrome: 'minimal' }], ['the full chrome', { chrome: 'full' }]] as const)('leaves one unit line with %s', async (_, more) => {
    await mount(frame(more as Frame), [550, 320], LONG);
    expect(says()).toEqual({ canvas: [], page: [`단위: ${LONG}`] });
    cleanup();
    if ('legend' in more) return;
    await mount(kind({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells }, more as Partial<AnalysisChartProps>), [550, 320]);
    expect(says().page.filter(text => text.startsWith('단위'))).toEqual([`단위: ${UNIT}`]);
    expect(says().canvas).toEqual([]);
  });
});

describe('readings keep the unit, a table says it in its header', () => {
  it.each(['line', 'horizontal bars', 'Top N', 'box plot', 'Pareto', 'heatmap', 'donut'] as const)('%s', async name => {
    await mount(CHARTS[name], [550, 320]);
    const { tooltip } = itemAt(engines(), 0).getOption() as { tooltip: { formatter?: (given: object) => unknown; valueFormatter?: (value: number) => string }[] };
    const { formatter, valueFormatter } = itemAt(tooltip, 0);
    const said = formatter?.(name === 'line' || name === 'horizontal bars' ? [{ seriesId: 'a', seriesIndex: 0, dataIndex: 0, marker: '', value: 30 }] : { seriesIndex: 0, dataIndex: 0, name: 'Etch' });
    expect(`${said instanceof HTMLElement ? said.textContent : String(said ?? valueFormatter?.(30))}`).toContain(` ${UNIT}`);
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').filter(({ textContent }) => textContent?.includes(UNIT)).length).toBeGreaterThan(0);
    expect(within(table).queryAllByRole('cell').filter(({ textContent }) => textContent?.includes(UNIT))).toEqual([]);
  });
});

describe('the unit stays where it is', () => {
  const two = [bars(), bars({ id: 'b', name: 'Lots' })];
  const place = () => ({ canvas: painted().filter(({ text }) => text === UNIT), page: beside().filter(text => text.startsWith('단위')) });
  it.each([['vertical', UNIT], ['horizontal', UNIT], ['vertical', LONG], ['horizontal', LONG]] as const)('while the series of a %s chart are hidden and the window is zoomed: %s', async (orientation, unit) => {
    await mount(frame({ orientation, chrome: 'full', series: two } as Frame), [550, 320], unit);
    const before = place();
    expect(before.canvas.length + before.page.length).toBe(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lots' })); await frames();
    expect(place()).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '확대' })); await frames();
    expect(place()).toEqual(before);
  });
  it('while the window hides the bars below 0', async () => {
    const mixed = bars({ points: [['Etch', 30], ['Clean', 20], ['Polish', 10], ['Bake', -40]] });
    await mount(frame({ orientation: 'horizontal', chrome: 'full', series: [mixed] } as Frame), [550, 320]);
    const gap = () => itemAt(painted().filter(({ text }) => /^-?\d+$/.test(text)).sort((a, b) => a.x - b.x), 0).x - at(UNIT).x - at(UNIT).width;
    expect(gap()).toBeGreaterThanOrEqual(8);
    const before = at(UNIT);
    fireEvent.click(screen.getByRole('button', { name: '확대' })); await frames();
    expect(at(UNIT)).toEqual(before);
  });
  it.each(Object.keys(CHARTS) as Name[])('at every width of a %s: a resize moves it to no other place', async name => {
    for (const unit of [UNIT, LONG]) {
      await mount(CHARTS[name], [900, 320], unit);
      const where = () => { const { canvas, page } = says(); return [canvas.length, page.length]; };
      const before = where();
      expect(before.reduce((a, b) => a + b, 0)).toBe(1);
      for (const size of [[340, 170], [260, 320], [550, 170], [900, 320]] as const) { await resize(size); expect(where(), size.join('x')).toEqual(before); }
      cleanup();
    }
  });
  it('and the plot has one height with either place, a legend or none', async () => {
    const heights: number[] = [];
    for (const more of [{}, { legend: false }]) {
      await mount(frame(more as Frame), [550, 320], LONG);
      const plot = () => itemAt(engines(), 0).getHeight();
      const first = plot();
      for (let i = 0; i < 4; i += 1) { await resize([550, 320]); expect(plot()).toBe(first); }
      heights.push(first);
      cleanup();
    }
    expect(new Set(heights).size).toBe(1);
  });
  it.each(['horizontal bars', 'Top N', 'heatmap'] as const)('during a dock drag, and measures nothing until its end: %s', async name => {
    await mount(CHARTS[name], [900, 420], UNIT, node => <div data-dock-panel>{node}</div>);
    const before = says();
    measured = [];
    Object.assign(box, { width: 340, height: 170 });
    await frames();
    expect([says(), measured]).toEqual([before, []]);
    act(() => { commitDockPanelGeometry([itemAt([...document.querySelectorAll('[data-dock-panel]')], 0)]); });
    await frames();
    expect(says()).toEqual(before);
  });
  // The charts with a value axis are in P1 and P2 of `chartUnitProperties.render.test.tsx`.
  it('when a wider font arrives: heatmap', async () => {
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      await mount(CHARTS.heatmap, [340, 320]);
      const before = says();
      letter = 9;
      act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
      await frames();
      expect(says()).toEqual(before);
    } finally { cleanup(); Reflect.deleteProperty(document, 'fonts'); }
  });
  it('and changes only its words with the language', async () => {
    await mount(CHARTS.heatmap, [550, 320], UNIT, node => <Switch>{node}</Switch>);
    expect(says().page).toEqual([`단위: ${UNIT}`]);
    fireEvent.click(screen.getByRole('button', { name: 'other language' })); await frames();
    expect(says()).toEqual({ canvas: [], page: [`Unit: ${UNIT}`] });
    localStorage.clear();
  });
  it.each(['vertical bars', 'Top N', 'heatmap'] as const)('in a panel that was hidden, which measures nothing until it is shown: %s', async name => {
    const inPanel = (visible: boolean) => (node: ReactNode) => <WorkspacePanelVisibleContext.Provider value={visible}>{node}</WorkspacePanelVisibleContext.Provider>;
    const update = await mount(CHARTS[name], [340, 320], UNIT, inPanel(false));
    expect(measured).toEqual([]);
    await update(UNIT, inPanel(true));
    const shown = says();
    expect(shown.canvas.length + shown.page.length).toBe(1);
    measured = [];
    await update(UNIT, inPanel(false)); await update(UNIT, inPanel(true));
    expect([says(), measured]).toEqual([shown, []]);
  });
  it.each(Object.keys(CHARTS) as Name[])('and an equal draw measures no text: %s', async name => {
    const update = await mount(CHARTS[name], [550, 320]);
    measured = [];
    await update();
    expect(measured).toEqual([]);
  });
});

type Rect = { x: number; y: number; width: number; height: number };
/** The plot as the engine laid it out. The height of the canvas says nothing about it. */
const plotRect = (): Rect => {
  const engine = itemAt(engines(), 0) as unknown as { getModel: () => { getComponent: (type: string) => { coordinateSystem: { getRect: () => Rect } } } };
  const { x, y, width, height } = engine.getModel().getComponent('grid').coordinateSystem.getRect();
  return { x, y, width, height };
};
const LOTS = { id: 'b', name: 'Lots' };

describe('the plot stands still', () => {
  const rightLine = { vertical: { rightAxis: { unit: 'wv' } } };
  it.each([
    ['bars', {}, [bars(), bars(LOTS)], ['Lots', 'Runs']],
    ['lines', {}, [bars({ kind: 'line' }), bars({ ...LOTS, kind: 'line' })], ['Lots', 'Runs']],
    ['bars beside a line on the right axis', rightLine, [bars(), bars({ ...LOTS, kind: 'line', axis: 'right' })], ['Runs']],
    ['bars beside a line', {}, [bars(), bars({ ...LOTS, kind: 'line' })], ['Runs']],
    ['rows', { orientation: 'horizontal' }, [bars(), bars(LOTS)], ['Lots', 'Runs']],
  ] as const)('while a reader hides series and zooms: %s', async (_, more, series, names) => {
    await mount(frame({ chrome: 'full', series: [...series], ...more } as Frame), [550, 170]);
    const before = plotRect();
    for (const name of names) {
      fireEvent.click(screen.getByRole('checkbox', { name })); await frames();
      // Numbers of another length may stand beside the plot. Its top and its height are those of the unit.
      if (engines().length) expect([name, plotRect()]).toEqual([name, before]);
      fireEvent.click(screen.getByRole('checkbox', { name })); await frames();
    }
    fireEvent.click(screen.getByRole('button', { name: '확대' })); await frames();
    expect(plotRect()).toEqual(before);
  });
});

describe('the unit line costs the plot no room', () => {
  const FOUR = [[340, 320, 'standard'], [550, 320, 'standard'], [550, 170, 'standard'], [680, 420, 'full']] as const;
  const CHROMED = (name: Name, chrome: 'standard' | 'full') => ({ unit }: Unit) => {
    const node = CHARTS[name]({ unit });
    return name === 'small multiples' ? node : cloneElement(node, { chrome });
  };
  /** jsdom lays nothing out, so the rows of a wrapping list are packed here: 7px a letter, as wide as its swatches and gaps say. */
  const wide = (element: Element, room: number): number => {
    if (element.querySelector('[data-heatmap-step]')) return Math.min(384, room);
    return (element.textContent ?? '').length * 7 + 18 * element.querySelectorAll('svg, input, [style*="background"]').length;
  };
  const listRows = (list: Element, room: number, skipUnit: boolean) => {
    const flat = [...list.children].flatMap(child => child.classList.contains('contents') ? [...child.children] : [child]);
    let [rows, x] = [0, Infinity];
    for (const child of flat) {
      // «+N» lies over the end of the row and takes no place in it (#4560).
      if (child.matches('[data-fill-part="more"]')) continue;
      if (skipUnit && (child.matches('[data-chart-unit]') || (child.querySelector('[data-chart-unit]') && !child.querySelector('[data-heatmap-step]')))) continue;
      const width = Math.min(wide(child, room), room);
      if (x + 12 + width > room) { rows += 1; x = width; } else x += 12 + width;
    }
    return rows;
  };
  it.each((Object.keys(CHARTS) as Name[]).flatMap(name => FOUR.map(([width, height, chrome]) => [name, width, height, chrome] as const)))('%s at %ix%i, %s chrome', async (name, width, height, chrome) => {
    await mount(CHROMED(name, chrome), [width, height]);
    const unit = document.querySelector('[data-chart-unit]');
    if (!unit) return expect(says().canvas).toHaveLength(1);
    // No axis and no list names the value of a Sankey, so its unit has the row above the plot to itself.
    if (name === 'Sankey') {
      expect(unit.compareDocumentPosition(screen.getByRole('img')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      return expect(screen.queryByRole('group', { name: '범례' })).toBeNull();
    }
    // A block of its own above the legend would be a row.
    let list = unit.parentElement;
    while (list && !list.classList.contains('flex-wrap')) list = list.parentElement;
    const ramp = document.querySelector('[data-heatmap-step]');
    if (ramp) {
      const row = unit.parentElement;
      expect(row?.contains(ramp)).toBe(true);
      expect(row?.className).toMatch(/\bflex\b/);
      expect(row?.className).not.toMatch(/flex-wrap|flex-col/);
      expect(row?.firstElementChild).toBe(unit);
    }
    if (list) expect(listRows(list, width - 16, false)).toBe(listRows(list, width - 16, true));
    else expect(ramp).not.toBeNull();
  });
});

describe('values in the cells of a heatmap', () => {
  const SIZED = [[340, 320], [420, 320], [550, 320], [550, 170], [680, 420]] as const;
  const names = Array.from({ length: 10 }, (_, i) => `C${i}`);
  const uneven = names.flatMap((x, i) => ['Row 1', 'Row 2', 'Row 3', 'Row 4'].map((y, j) => ({ x, y, value: i === 9 && j === 3 ? null : i < 5 ? i : 1000.5 * i + j })));
  const drawn = () => painted().filter(({ text }) => /^[\d,.]+$/.test(text));
  it('are all written, or none is', async () => {
    const seen = new Set<number>();
    await mount(kind({ kind: 'heatmap', xLabels: names, yLabels: ['Row 1', 'Row 2', 'Row 3', 'Row 4'], cells: uneven }), SIZED[0]);
    for (const width of Array.from({ length: 24 }, (_, i) => 300 + i * 40)) { await resize([width, 320]); seen.add(drawn().length); }
    expect([...seen].sort((a, b) => a - b)).toEqual([0, uneven.length - 1]);
  });
  it('leave the marks of a status and of a cell that was not measured', async () => {
    const marked = uneven.map((cell, i) => i === 0 ? { ...cell, status: { tone: 'warning', label: 'Check' } as const } : cell);
    await mount(kind({ kind: 'heatmap', xLabels: names, yLabels: ['Row 1', 'Row 2', 'Row 3', 'Row 4'], cells: marked }), [420, 320]);
    expect(drawn()).toEqual([]);
    expect(painted().map(({ text }) => text)).toContain('◆');
    cleanup();
    await mount(kind({ kind: 'heatmap', xLabels: names, yLabels: ['Row 1', 'Row 2', 'Row 3', 'Row 4'], cells: uneven, nullLabel: 'no' }), [420, 320]);
    expect(painted().map(({ text }) => text)).toContain('no');
  });
  it('are measured once, not at each draw', async () => {
    const update = await mount(kind({ kind: 'heatmap', xLabels: names, yLabels: ['Row 1', 'Row 2', 'Row 3', 'Row 4'], cells: uneven }), [420, 320]);
    const texts = new Set(uneven.map(({ value }) => value));
    measured = [];
    for (const width of [500, 700, 900, 420]) await resize([width, 320]);
    expect(measured.filter(text => /^[\d,.]+$/.test(text)).length).toBeLessThanOrEqual(texts.size);
    measured = [];
    await update();
    expect(measured).toEqual([]);
  });
});

describe('a full heatmap', () => {
  it('says its unit in the unit line alone, and the line describes the chart', async () => {
    await mount(kind({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells }, { chrome: 'full' }), [680, 420]);
    expect(says().page).toEqual([`단위: ${UNIT}`]);
    const described = (screen.getByRole('region', { name: 'Synthetic' }).getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent);
    expect(described.filter(text => text?.includes(UNIT))).toEqual([`단위: ${UNIT}`]);
  });
});

describe('a series in a unit of its own', () => {
  const other = [bars(), bars({ id: 'c', name: 'Other measure', kind: 'line', unit: ' kg ' })];
  it('is named on the page with its unit where the legend is not in the picture, and only there', async () => {
    for (const more of [{ legend: false }, { legend: false, chrome: 'full' }, { chrome: 'minimal' }]) {
      await mount(frame({ series: other, ...more } as Frame), [550, 320]);
      expect(says('kg').page).toEqual(['Other measure: kg']);
      expect(says()).toEqual({ canvas: [UNIT], page: [] });
      cleanup();
    }
    await mount(frame({ series: other }), [550, 320]);
    expect(says('kg').page).toEqual(['Other measure (kg)']);
    expect(document.querySelector('[title="Other measure (kg)"]')).not.toBeNull();
    expect(document.querySelector('[data-chart-unit]')).toBeNull();
  });
  it('leaves its row, without words, while it is hidden', async () => {
    const shown = (ids: string[]) => frame({ series: other, legend: false, chrome: 'full', visibleSeriesIds: ids });
    const update = await mount(shown(['a', 'c']), [550, 320]);
    const line = () => document.querySelector('[data-chart-unit]');
    expect([line()?.textContent, line()?.getAttribute('title'), line()?.getAttribute('aria-hidden')]).toEqual(['Other measure: kg', 'Other measure: kg', null]);
    await update(UNIT, PLAIN, shown(['a']));
    expect([line()?.textContent, line()?.getAttribute('title'), line()?.getAttribute('aria-hidden')]).toEqual(['\u00a0', null, 'true']);
    await update(UNIT, PLAIN, shown(['a', 'c']));
    expect(line()?.textContent).toBe('Other measure: kg');
  });
  it('stands in one line with a unit the axis has no room for', async () => {
    await mount(frame({ series: other, legend: false }), [550, 320], LONG);
    expect(document.querySelector('[data-chart-unit]')?.textContent).toBe(`단위: ${LONG} · Other measure: kg`);
  });
});

describe('the name in the middle of an axis', () => {
  const NAME = 'Average elapsed time across all production steps';
  const build = { scatter: (xUnit: string) => kind({ kind: 'scatter', xLabel: NAME, xUnit, yLabel: 'Size', points: [{ id: 'A', x: 1, y: 2 }, { id: 'B', x: 3, y: 4 }] }), histogram: (xUnit: string) => kind({ kind: 'histogram', xLabel: NAME, xUnit, bins: [{ start: 0, end: 1, count: 3 }] }) };
  const titles = () => painted().filter(({ text }) => text.startsWith('Average') || text.includes('minutes'));
  it.each(['scatter', 'histogram'] as const)('loses letters of the name and never the unit: %s', async name => {
    await mount(build[name]('minutes per batch'), [340, 170], '');
    for (const width of [340, 420, 900, 340]) {
      await resize([width, 170]);
      const title = itemAt(titles(), 0);
      expect(titles()).toHaveLength(1);
      expect(title.text).toMatch(width === 900 ? /^Average elapsed time across all production steps \(minutes per batch\)$/ : /^Average.*… \(minutes per batch\)$/);
      expect(title.x).toBeGreaterThanOrEqual(0);
      expect(title.x + title.width).toBeLessThanOrEqual(width);
    }
    expect(document.querySelector('[data-chart-unit]')).toBeNull();
    measured = [];
    await resize([340, 170]);
    expect(measured).toEqual([]);
  });
  it.each(['scatter', 'histogram'] as const)('leaves a unit that fits no axis to the unit line: %s', async name => {
    const long = 'minutes per completed production batch';
    await mount(build[name](long), [340, 170], '');
    expect(document.querySelector('[data-chart-unit]')?.textContent).toBe(`단위: ${NAME} (${long})`);
    expect(titles()).toHaveLength(1);
    expect(itemAt(titles(), 0).text).toMatch(/^Average.*…$/);
    expect(itemAt(titles(), 0).x).toBeGreaterThanOrEqual(0);
  });
});

describe('a unit is said once in a reading, and a blank one never', () => {
  const tooltipOf = (index = 0) => {
    const { tooltip } = itemAt(engines(), 0).getOption() as { tooltip: { formatter: (given: object) => unknown }[] };
    return String(itemAt(tooltip, 0).formatter({ seriesIndex: 0, dataIndex: index, name: 'Etch' }));
  };
  it.each(['heatmap', 'Top N', 'box plot', 'Pareto'] as const)('after a format that ends in it: %s', async name => {
    const valueFormat = (value: number) => `${value} ${UNIT}`;
    const spec = {
      'heatmap': { kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells }, 'Top N': { kind: 'topNBar', defaultExpanded: true, items: NAMES.map(item) },
      'box plot': { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Etch', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 } }] }, 'Pareto': { kind: 'pareto', items: NAMES.map(item) },
    }[name];
    await mount(kind({ ...spec, valueFormat } as AnalysisChartProps['spec']), [550, 320]);
    expect(tooltipOf()).toContain(UNIT);
    expect(tooltipOf()).not.toContain(`${UNIT} ${UNIT}`);
  });
  it('and a unit that only ends another word is still said', () => {
    expect([valueWithUnit('5 ms', 's'), valueWithUnit('5 s', 's'), valueWithUnit('5s', ' s '), valueWithUnit('5', 's'), valueWithUnit('5개', '개'), valueWithUnit('5%', '%'), valueWithUnit('5', '%')]).toEqual(['5 ms s', '5 s', '5s', '5 s', '5개', '5%', '5 %']);
  });
  it('blank: no room beside the totals, and none in a summary', async () => {
    const totals = (unit: string) => mount(frame({ orientation: 'horizontal', stacked: true, reaggregation: 'sum', horizontal: { valueLabels: 'total', totalUnit: true }, series: [bars(), bars(LOTS)] } as Frame), [550, 320], unit);
    await totals('');
    const [bare, plot] = [painted().map(({ text }) => text), plotRect()];
    cleanup();
    await totals('   ');
    expect([painted().map(({ text }) => text), plotRect()]).toEqual([bare, plot]);
    cleanup();
    for (const name of ['Top N', 'box plot', 'heatmap'] as const) {
      await mount(CHARTS[name], [550, 320], '  ');
      const region = screen.getByRole('region', { name: 'Synthetic' });
      const summary = document.getElementById((region.getAttribute('aria-describedby') ?? '').split(' ')[0] ?? '')?.textContent ?? '';
      expect(summary.trimEnd()).not.toMatch(/·$/);
      cleanup();
    }
  });
});

describe('a numeric column says its unit in the header, and its cells are bare', () => {
  it.each([
    ['histogram', ['구간 시작 (qz)', '구간 끝 (qz)', '개수', '비율 (%)']], ['donut', ['이름', '값 (qz)', '%', '선택']], ['Pareto', ['이름', '값 (qz)', '누적 %', '선택']], ['Sankey', ['경로', 'qz', '전체 대비 (%)', '선택']],
  ] as const)('%s', async (name, headers) => {
    await mount(CHARTS[name], [550, 320]);
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = itemAt(screen.getAllByRole('table').filter(each => each.querySelector('thead')?.textContent?.includes('%')), 0);
    const said = [...table.querySelectorAll('thead th')].map(({ textContent }) => textContent ?? '');
    expect(said).toEqual(headers);
    expect([...table.querySelectorAll('tbody td')].filter(({ textContent }) => textContent?.includes('%'))).toEqual([]);
  });
});

describe('a picture that leaves the page', () => {
  const copied: { texts: string[]; size: number[] }[] = [];
  beforeEach(() => {
    copied.length = 0;
    // A second decoding step can fail, so the picture must not need one.
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('cannot decode')));
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  /** The text drawn beside the plot into each finished image. */
  function record() {
    const texts: string[] = [];
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, measureText: (text: string) => ({ width: widthOf(text) }), fillText: (text: string) => { texts.push(text); } }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback) {
      copied.push({ texts: [...texts], size: [this.width, this.height] }); done(new Blob(['x'], { type: 'image/png' }));
    });
  }
  it.each(['이미지 복사', '인쇄'])('carries the unit line of the page: %s', async button => {
    const actions = { imageCopy: true, imagePrint: true, exportActions: { exportAllowed: true } } as const;
    for (const build of [kind({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row 1', 'Row 2'], cells }, actions as never), kind({ kind: 'sankey', items: NAMES.map(label => ({ id: label, label })), paths: [{ steps: NAMES, value: 30 }] }, actions as never)]) {
      await mount(build, [550, 320]);
      record();
      const menu = screen.queryByRole('button', { name: '내보내기' });
      if (!screen.queryByRole('button', { name: button }) && menu) fireEvent.click(menu);
      fireEvent.click(screen.getByRole('button', { name: button }));
      await frames();
      expect(copied.map(({ texts, size }) => ({ texts: texts.filter(text => text.includes(UNIT)), size }))).toEqual([{ texts: [`단위: ${UNIT}`], size: [1100, 640 + 48] }]);
      copied.length = 0;
      // jsdom loads no image: ending the print here lets the next chart print.
      document.querySelector<HTMLIFrameElement>('iframe[data-chart-print]')?.contentDocument?.querySelector('img')?.dispatchEvent(new Event('error'));
      await frames();
      cleanup();
    }
  });
  const copyOf = async (build: (given: Unit) => ReactNode, size: readonly [number, number], unit = UNIT) => {
    await mount(build, size, unit);
    record();
    const menu = screen.queryByRole('button', { name: '내보내기' });
    if (!screen.queryByRole('button', { name: '이미지 복사' }) && menu) fireEvent.click(menu);
    fireEvent.click(screen.getByRole('button', { name: '이미지 복사' }));
    await frames();
    return itemAt(copied, 0);
  };
  it('names each visible series whose unit its axis does not say, though the legend of the page does', async () => {
    const series = [bars(), bars({ id: 'c', name: 'Other measure', kind: 'line', unit: 'kg' }), bars({ id: 'd', name: 'Hidden one', kind: 'line', unit: 'lx' })];
    const { texts } = await copyOf(frame({ series, visibleSeriesIds: ['a', 'c'], imageCopy: true, exportActions: { exportAllowed: true }, chrome: 'full' } as Frame), [550, 320]);
    expect(texts.filter(text => /kg|lx/.test(text))).toEqual(['Other measure: kg']);
    expect(document.querySelector('[data-chart-unit]')).toBeNull();
  });
  it('writes a long line on more rows, whole and as wide as its letters', async () => {
    const words = 'qz per completed batch of one lot in the third week of a month with holidays';
    const { texts, size } = await copyOf(frame({ imageCopy: true, exportActions: { exportAllowed: true }, chrome: 'full' } as Frame), [340, 170], words);
    const lines = texts.filter(text => !/^[\d,.]+$/.test(text) && !NAMES.includes(text));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe(`단위: ${words}`);
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(340 - 32);
    expect(itemAt(size, 1)).toBeGreaterThan(340 + 48);
  });
});

describe('what the last check found', () => {
  it('a unit on two lines is written on one, wherever it is said', async () => {
    for (const [name, broken] of [['line', 'q\n z'], ['heatmap', ' q\t\nz ']] as const) {
      await mount(CHARTS[name], [220, 170], broken);
      const said = says('q');
      expect([...said.canvas, ...said.page]).toEqual([name === 'line' ? 'q z' : '단위: q z']);
      expect(painted().filter(({ y }) => y < 0)).toEqual([]);
      cleanup();
    }
    expect(valueWithUnit('5', 'q\nz')).toBe('5 q z');
  });

  it('says a unit once when its letters are kept together by another space, and leaves the text of the menu as it is', () => {
    const unit = 'kg\u00a0CO₂';
    expect([withUnit(`Mass\u00a0A (${unit})`, unit), withUnit(`Mass (${unit})`, 'kg CO₂'), withUnit('Mass (kg CO₂)', unit), withUnit('Mass', unit)])
      .toEqual([`Mass\u00a0A (${unit})`, `Mass (${unit})`, 'Mass (kg CO₂)', 'Mass (kg CO₂)']);
    expect([valueWithUnit(`30\u00a0${unit}`, unit), valueWithUnit('30 kg  CO₂', unit), valueWithUnit('30 kgCO₂', unit)])
      .toEqual([`30\u00a0${unit}`, '30 kg  CO₂', '30 kgCO₂ kg CO₂']);
    const signs = ['m-2', 'g/m²', '$', 'm^2 (net)', 'a.u.'];
    expect(signs.map(sign => [withUnit(`Flux (${sign})`, sign), valueWithUnit(`5 ${sign}`, sign), valueWithUnit('5 aXuX', sign)]))
      .toEqual(signs.map(sign => [`Flux (${sign})`, `5 ${sign}`, `5 aXuX ${sign}`]));
  });
  it('a unit with no room for a letter is not drawn outside the canvas', async () => {
    letter = 14;
    const billions = NAMES.map((label, i) => ({ ...item(label, i), value: itemAt([1_000_000_000, 900_000_000, 1_000_000], i) }));
    await mount(kind({ kind: 'topNBar', defaultExpanded: true, items: billions }), [220, 170], 'sec');
    expect(painted().filter(({ text, x }) => x < 0 && !/\d/.test(text))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByRole('columnheader', { name: '값 (sec)' })).toBeInTheDocument();
  });
  it.each(['Top N', 'box plot'] as const)('a full %s says its unit on the axis and not in the summary over it', async name => {
    const full = (given: Unit) => cloneElement(CHARTS[name](given) as ReactElement<{ chrome: string }>, { chrome: 'full' });
    await mount(full, [680, 420]);
    expect(says()).toEqual({ canvas: [UNIT], page: [] });
    cleanup();
    await mount(full, [680, 420], LONG);
    expect(says()).toEqual({ canvas: [], page: [`단위: ${LONG}`] });
  });
  it('a header whose label ends in the unit does not say it again, in the table and the file', async () => {
    const files: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { files.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const bounds = new Map(NAMES.map(name => [name, { lower: 5, upper: 40 }]));
    const heads = async (more: Frame, names: Partial<ChartSeries>[]) => {
      files.length = 0;
      await mount(frame({ series: names.map((each, i) => bars({ id: `s${i}`, ...each })), exportActions: { exportAllowed: true }, chrome: 'full', ...more } as Frame), [680, 420], ' s ');
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      const table = within(screen.getByRole('table')).getAllByRole('columnheader').map(({ textContent }) => textContent);
      fireEvent.click(screen.getByRole('button', { name: '내보내기' })); await frames();
      fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' })); await frames();
      const file = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => { resolve(String(reader.result)); }; reader.readAsText(itemAt(files, 0)); });
      cleanup();
      return [table.slice(1), (file.split(/\r?\n/)[1] ?? '').split(',').slice(1)];
    };
    const plain = ['Time (s)', 'Time (ms) (s)', 'Lower (s)', 'Upper (s)'];
    expect(await heads({ vertical: { bounds, boundLabels: { lower: 'Lower (s)', upper: 'Upper (s)' } } } as Frame, [{ name: 'Time (s)' }, { name: 'Time (ms)' }])).toEqual([plain, plain]);
    const [table, file] = await heads({ stacked: true, reaggregation: 'sum' } as Frame, [{ name: 'Time (s)' }, { name: 'Rest' }]);
    for (const head of [...table ?? [], ...file ?? []]) expect((head ?? '').split('(s)').length, `${head}`).toBeLessThanOrEqual(2);
  });
  it('an axis whose label ends in the unit does not say it again, on the axis or on the unit line', async () => {
    const chart = (xUnit: string) => kind({ kind: 'histogram', xLabel: `Size (${xUnit})`, xUnit, bins: [{ start: 0, end: 1, count: 3 }] });
    await mount(chart(UNIT), [550, 320], '');
    expect(says()).toEqual({ canvas: [`Size (${UNIT})`], page: [] });
    cleanup();
    await mount(chart(LONG), [550, 320], '');
    expect(says()).toEqual({ canvas: [], page: [`단위: Size (${LONG})`] });
    expect(painted().map(({ text }) => text)).toContain('Size');
  });
  it('a long unit gives a legend at the side no width', async () => {
    // jsdom lays nothing out. `chart-unit-line.spec.ts` measures the plot.
    await mount(frame({ legendPlacement: 'side' }), [550, 320], LONG);
    expect(document.querySelector('[data-testid="chart-side-legend"] [data-chart-unit]')).toHaveClass('w-0', 'min-w-full');
  });
});
