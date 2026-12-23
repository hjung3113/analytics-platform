import type { ReactNode } from 'react';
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
  'small multiples': ({ unit }: Unit) => <SmallMultiplesGrid title="Synthetic" unit={unit} series={NAMES.map(name => ({ id: name, label: name, points: [{ x: '2026-10-01T00:00:00', y: 1 }, { x: '2026-10-02T00:00:00', y: 3 }] }))} />,
} satisfies Record<string, (given: Unit) => ReactNode>;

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
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('.sr-only, [aria-live], [role="status"], table, header')) words.push(walker.currentNode.textContent ?? '');
  // The sentence that sums a Sankey up is a reading.
  return words.filter(text => !text.startsWith('서로 다른 경로'));
};
const PLAIN = (node: ReactNode) => node;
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
    expect(unit.x + unit.width).toBeLessThan(zero.x);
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
    expect(gap()).toBeGreaterThan(0);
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
  // A column as wide as its names is measured again with the new font, so its chart decides everything else again.
  const measuredColumn = frame({ orientation: 'horizontal', horizontal: { rowPitch: 28, rowLabelWidth: 'auto' } } as Frame);
  it.each([...(['vertical bars', 'horizontal bars', 'Top N', 'heatmap'] as const).map(name => [name, CHARTS[name]] as const), ['a measured column of names', measuredColumn] as const])('when a wider font arrives: %s', async (_, build) => {
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      await mount(build, [340, 320]);
      const before = says();
      letter = 9;
      act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
      await frames();
      expect(says()).toEqual(before);
    } finally { cleanup(); Reflect.deleteProperty(document, 'fonts'); }
  });
  it('and changes only its words with the language', async () => {
    const Switch = ({ children }: { children: ReactNode }) => { const { setLang } = useI18n(); return <><button type="button" onClick={() => setLang('en')}>other language</button>{children}</>; };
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

describe('a picture that leaves the page', () => {
  const copied: { texts: string[]; size: number[] }[] = [];
  beforeEach(() => {
    copied.length = 0;
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 1100, height: 640, close: () => {} }));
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
});
