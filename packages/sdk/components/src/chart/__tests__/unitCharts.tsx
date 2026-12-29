import type { ReactElement, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider, useI18n } from '@ap/kernel';
import { afterEach, beforeEach, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { AnalysisChart, type AnalysisChartProps } from '../AnalysisChart';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';

/**
 * Mounts a chart with two letter widths: `decided`, that of the font in which a chart is first laid out, and `painted`, that of the font the
 * engine draws with. A web font that arrives late is the step from the first to the second.
 */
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
export type PanelSize = readonly [number, number];
export const frames = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame); });
export async function resize([width, height]: PanelSize) {
  Object.assign(box, { width, height });
  act(() => { observers.forEach(report => { report(); }); });
  await frames();
}

const letters = { decided: 7, painted: 7 };
/** The engine takes the width of 国 for the height of a line: a wider font is no higher. */
const widthIn = (letter: number) => (text: string) => [...text].reduce((sum, each) => sum + (each === '国' ? 12 : each.charCodeAt(0) > 255 && each !== '…' ? letter * 12 / 7 : letter), 0);
export const paintedWidth = (text: string) => widthIn(letters.painted)(text);
/** The font the engine will draw with from the next mount on. The chart is laid out in the first one until `arrive`. */
export const paintAt = (ratio: number) => { letters.decided = 7; letters.painted = 7 * ratio; };
const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise(() => {}) });
export async function arrive() {
  letters.decided = letters.painted;
  act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
  await frames();
}

/** A wider font replaces the one the chart was drawn in: the engine has the narrow widths by then, and the chart measures again. */
export async function widen(ratio: number) { letters.painted = 7 * ratio; await arrive(); }

export function installUnitCharts() {
  beforeEach(() => {
    paintAt(1); observers.clear();
    setChartTextMeasurer(text => widthIn(letters.decided)(text));
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    vi.stubGlobal('ResizeObserver', SizeObserver);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => box.width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => box.height);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, box.width, box.height));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, measureText: (text: string) => ({ width: paintedWidth(text) }) }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
    });
  });
  afterEach(() => { cleanup(); localStorage.clear(); setChartTextMeasurer(undefined); Reflect.deleteProperty(document, 'fonts'); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
}

export type Box = { text: string; x: number; y: number; width: number; height: number; /** It is the name of an axis. */ axisName: boolean };
export const engines = () => [...document.querySelectorAll<HTMLElement>('div')].flatMap(element => getInstanceByDom(element) ?? []);
/** The texts on the canvas, as wide as the engine's font paints them now. The engine itself keeps the widths of the font it had before. */
export const painted = (charts: ECharts[] = engines()): Box[] => charts.flatMap(chart => chart.getZr().storage.getDisplayList(true).flatMap(mark => {
  const { style, ignore } = mark as unknown as { style: { text?: string; x?: number; textAlign?: string }; ignore?: boolean };
  if (mark.type !== 'tspan' || ignore || !style.text) return [];
  const rect = mark.getBoundingRect().clone();
  rect.width = paintedWidth(style.text);
  rect.x = (style.x ?? 0) - (style.textAlign === 'right' ? rect.width : style.textAlign === 'center' ? rect.width / 2 : 0);
  const transform = mark.getComputedTransform();
  if (transform) rect.applyTransform(transform);
  return [{ text: style.text, x: rect.x, y: rect.y, width: rect.width, height: rect.height, axisName: (mark.parent as { anid?: string } | null)?.anid === 'name' }];
}));
/** The words beside the canvas that a reader sees, and no reading (caption for a screen reader, summary, table). */
export const beside = () => {
  const words: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('.sr-only, [aria-hidden], [aria-live], [role="status"], table, header')) words.push(walker.currentNode.textContent ?? '');
  return words;
};
export type Rect = { x: number; y: number; width: number; height: number };
/** The plots as the engine laid them out, to a tenth of a pixel. */
export const plotRects = (): Rect[] => engines().flatMap(engine => {
  const { getModel } = engine as unknown as { getModel: () => { eachComponent: (type: string, visit: (grid: { coordinateSystem: { getRect: () => Rect } }) => void) => void } };
  const rects: Rect[] = [];
  const tenth = (value: number) => Math.round(value * 10) / 10;
  getModel.call(engine).eachComponent('grid', grid => { const { x, y, width, height } = grid.coordinateSystem.getRect(); rects.push({ x: tenth(x), y: tenth(y), width: tenth(width), height: tenth(height) }); });
  return rects;
});

const Switch = ({ children }: { children: ReactNode }) => { const { lang, setLang } = useI18n(); return <><button type="button" onClick={() => setLang(lang === 'en' ? 'ko' : 'en')}>other language</button>{children}</>; };
export async function mount(node: ReactNode, [width, height]: PanelSize) {
  Object.assign(box, { width, height });
  render(<I18nProvider><Switch>{node}</Switch></I18nProvider>);
  await frames(); await act(() => vi.dynamicImportSettled()); await frames();
}
export async function press(name: string, role = 'button') { fireEvent.click(screen.getByRole(role, { name })); await frames(); }

export const NAMES = ['Etch line', 'Clean line', 'Polish line'];
export const series = (values: readonly number[], more: Partial<ChartSeries> = {}): ChartSeries => ({ id: 'a', name: 'Runs', color: 'chart-series-1', kind: 'bar', points: NAMES.map((name, i) => [name, itemAt(values, i)]), ...more });
type FrameMore = Partial<AnalysisChartFrameProps>;
export const frame = (unit: string, more: FrameMore): ReactElement => <AnalysisChartFrame {...{ chartId: 'unit', title: 'Synthetic', unit, xType: 'category', size: 'fill', chrome: 'standard', ...more } as AnalysisChartFrameProps} />;
export const kind = (unit: string, spec: AnalysisChartProps['spec'], more: Partial<AnalysisChartProps> = {}): ReactElement => <AnalysisChart {...{ chartId: 'unit', title: 'Synthetic', unit, size: 'fill', chrome: 'standard', spec, ...more } as AnalysisChartProps} />;
const grouped = { header: 'Area', byCategory: new Map(NAMES.map(name => [name, { group: 'Hall' }])) };
/** Every chart with a value axis. `other`: the unit of its second axis. */
export const AXIS_CHARTS: Record<string, (unit: string, values: readonly number[], other: string, chrome?: 'standard' | 'full') => ReactElement> = {
  'vertical bars': (unit, values, _, chrome) => frame(unit, { chrome, series: [series(values), series(values, { id: 'b', name: 'Lots' })] }),
  'lines': (unit, values, _, chrome) => frame(unit, { chrome, series: [series(values, { kind: 'line' }), series(values, { id: 'b', name: 'Lots', kind: 'line' })] }),
  'two value axes': (unit, values, other, chrome) => frame(unit, { chrome, vertical: { rightAxis: { unit: other } }, series: [series(values), series(values, { id: 'b', name: 'Lots', kind: 'line', axis: 'right' })] } as FrameMore),
  'rows': (unit, values, _, chrome) => frame(unit, { chrome, orientation: 'horizontal', series: [series(values), series(values, { id: 'b', name: 'Lots' })] } as FrameMore),
  'rows of a fixed pitch': (unit, values, _, chrome) => frame(unit, { chrome, orientation: 'horizontal', horizontal: { rowPitch: 28 }, series: [series(values), series(values, { id: 'b', name: 'Lots' })] } as FrameMore),
  'rows with a measured gutter': (unit, values, _, chrome) => frame(unit, { chrome, orientation: 'horizontal', horizontal: { rowPitch: 28, rowLabelWidth: 'auto' }, series: [series(values), series(values, { id: 'b', name: 'Lots' })] } as FrameMore),
  'rows in groups': (unit, values, _, chrome) => frame(unit, { chrome, orientation: 'horizontal', horizontal: { rowGroups: grouped }, series: [series(values), series(values, { id: 'b', name: 'Lots' })] } as FrameMore),
  'rows with labels': (unit, values, _, chrome) => frame(unit, { chrome, orientation: 'horizontal', horizontal: { rowPitch: 28, rowLabels: { name: 'Note', text: () => 'sure' } }, series: [series(values), series(values, { id: 'b', name: 'Lots' })] } as FrameMore),
  'Top N': (unit, values) => kind(unit, { kind: 'topNBar', defaultExpanded: true, items: NAMES.map((label, i) => ({ id: label, label, value: itemAt(values, i), colorToken: 'chart-series-1' as const })) }),
  'box plot': (unit, values) => kind(unit, { kind: 'boxPlot', whisker: 'minMax', groups: NAMES.map(label => ({ id: label, label, stats: { min: 0, q1: itemAt(values, 0) / 4, median: itemAt(values, 0) / 3, q3: itemAt(values, 0) / 2, max: itemAt(values, 0) } })) }),
  'Pareto': (unit, values) => kind(unit, { kind: 'pareto', items: NAMES.map((label, i) => ({ id: label, label, value: itemAt(values, i), colorToken: 'chart-series-1' as const })) }),
  'scatter, y': (unit, values) => kind(unit, { kind: 'scatter', xLabel: 'Hours', xUnit: '', yLabel: 'Y', points: values.map((y, i) => ({ id: `P${i}`, x: i + 1, y })) }),
  'scatter, x': (unit, values) => kind('', { kind: 'scatter', xLabel: 'Hours', xUnit: unit, yLabel: 'Y', points: values.map((y, i) => ({ id: `P${i}`, x: i + 1, y })) }),
  'histogram': (unit, values) => kind('', { kind: 'histogram', xLabel: 'Hours', xUnit: unit, bins: values.map((count, i) => ({ start: i, end: i + 1, count })) }),
};
