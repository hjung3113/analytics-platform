// @vitest-environment node
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, vi } from 'vitest';
import type { TimeScatterSpec } from '../AnalysisChart';
import '../chartTextLayout';
import { createEngine } from '../engineClose';
import { scatterData } from '../scatterOption';
import { createTimelineHost, timelineX, type TimelineFrame } from '../timeline/timelineHost';
import { timelineTicks } from '../timeline/timelineTicks';
import { TimelineViewStore } from '../timeline/timelineView';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const at = (text: string) => Date.parse(`${text}Z`);
const MINUTE = 60_000;
const spec = (times: readonly (number | null)[], more: Partial<TimeScatterSpec> = {}): TimeScatterSpec => ({
  kind: 'scatter', xType: 'time', xLabel: 'Start', yLabel: 'Duration', points: times.map((x, i) => ({ id: `p${i}`, x, y: i + 1 })), ...more,
});
type Axis = { min: number; max: number };
function draw(given: TimeScatterSpec, width = 700, plot = 560) {
  const projection = scatterData(given, 'en', 's'), option = projection.option([], undefined, undefined, plot);
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: 320 });
  try {
    chart.setOption({ ...option, animation: false, useUTC: true });
    const texts = [...chart.renderToSVGString().matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(match => match[1]);
    return { projection, option, axis: option.xAxis as Axis, texts };
  } finally { chart.dispose(); }
}

it('writes times on the axis, the day once and again where it changes', () => {
  const { texts } = draw(spec([at('2026-12-27T23:00:00'), at('2026-12-28T01:00:00')]));
  expect(texts.filter(text => /\d:\d/.test(text ?? ''))).toEqual(['12-27 23:00', '12-28 00:00', '01:00']);
  expect(texts).toContain('Start');
});

it('writes seconds and milliseconds where the points are that close', () => {
  const start = at('2026-12-28T10:00:00');
  const clocks = (length: number) => draw(spec([start, start + length])).texts.filter(text => text?.includes(':'));
  expect(clocks(2_000)).toEqual(['12-28 10:00:00', '10:00:01', '10:00:02']);
  expect(clocks(200)).toEqual(['12-28 10:00:00.000', '10:00:00.100', '10:00:00.200']);
});

it('gives each time in full in the table, the tooltip and the CSV, without a unit', () => {
  const { projection, option } = draw(spec([at('2026-12-28T10:00:00'), at('2026-12-28T10:00:01.250'), null]));
  const { formatter } = option.tooltip as { formatter: (params: { seriesIndex: number; dataIndex: number }) => string };
  expect(projection.headers[3]).toBe('Start');
  expect(projection.tableValues.map(row => row[3])).toEqual(['2026-12-28 10:00:00', '2026-12-28 10:00:01.250', 'Not measured']);
  expect(projection.csvValues.map(row => row[3])).toEqual(['2026-12-28 10:00:00', '2026-12-28 10:00:01.250', 'Not measured']);
  expect(formatter({ seriesIndex: 0, dataIndex: 1 })).toContain('Start 2026-12-28 10:00:01.250');
});

it('keeps a lone time, or the same time twice, in a minute and not in years', () => {
  const time = at('2026-12-28T10:00:00');
  for (const times of [[time], [time, time]]) {
    const { axis } = draw(spec(times));
    expect(axis.max - axis.min).toBe(MINUTE);
    expect((axis.min + axis.max) / 2).toBe(time);
  }
});

it('reaches the reference marks of the time axis', () => {
  const start = at('2026-12-28T10:00:00'), band = { type: 'band', axis: 'x', from: start + 20 * MINUTE, to: start + 60 * MINUTE, label: 'Picked' } as const;
  const { axis } = draw(spec([start, start + 10 * MINUTE], { referenceMarks: [band] }));
  expect(axis.min).toBeLessThan(start); expect(axis.max).toBeGreaterThan(band.to);
});

it('leaves out a point at no date instead of failing', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { projection } = draw(spec([at('2026-12-28T10:00:00'), 9e15]));
  expect(projection.rows).toHaveLength(1);
  warn.mockRestore();
});

it('draws no axis text and does not fail without a point', () => {
  expect(draw(spec([])).projection.empty).toBe(true);
  expect(draw(spec([null])).projection.empty).toBe(true);
});

it('keeps the times of points with a status', () => {
  const start = at('2026-12-28T10:00:00');
  const { projection, texts } = draw(spec([], { points: [{ id: 'a', x: start, y: 1, status: { tone: 'warning', label: 'Late' } }, { id: 'b', x: start + 120 * MINUTE, y: 2 }] }));
  expect(projection.tableValues[0]?.[3]).toBe('2026-12-28 10:00:00');
  expect(texts).toContain('12-28 10:00');
});

it('keeps two times on a narrow axis, so that the distance between them can be read', () => {
  const { texts } = draw(spec([at('2026-12-27T20:00:00'), at('2026-12-28T05:00:00')]), 330, 214);
  expect(texts.filter(text => text?.includes(':')).length).toBeGreaterThan(1);
});

it('drops a time that is no number', () => {
  expect(draw(spec([at('2026-12-28T10:00:00'), '1798419600000' as unknown as number])).projection.rows).toHaveLength(1);
});

const MIXED_FIELDS = [
  { label: 'xUnit only', extra: { xUnit: 'ms' } },
  { label: 'xCategories only', extra: { xCategories: { order: ['A', 'B'], jitter: 0 } } },
  { label: 'xUnit and xCategories', extra: { xUnit: 'ms', xCategories: { order: ['A', 'B'], jitter: 0 } } },
] as const;

it.each(
  MIXED_FIELDS.flatMap(({ label, extra }) => [false, true].map(withStatus => ({ label, extra, withStatus }))),
)('ignores $label on a time scatter with one diagnostic (status=$withStatus)', ({ extra, withStatus }) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const points = [
      { id: 'a', x: at('2026-12-28T12:00:00'), y: 1, category: 'A', ...(withStatus ? { status: { tone: 'warning' as const, label: 'Late' } } : {}) },
      { id: 'b', x: at('2026-12-28T12:00:01.250'), y: 2, category: 'B' },
    ];
    const clean = spec([], { points });
    const mixed = { ...clean, ...extra } as unknown as TimeScatterSpec;
    const expected = draw(clean), actual = draw(mixed);
    expect(error).toHaveBeenCalledTimes(1);
    expect({ min: actual.axis.min, max: actual.axis.max }).toEqual({ min: expected.axis.min, max: expected.axis.max });
    expect(actual.texts).toEqual(expected.texts);
    expect(actual.projection.headers).toEqual(expected.projection.headers);
    expect(actual.projection.tableValues).toEqual(expected.projection.tableValues);
    expect(actual.projection.csvHeaders).toEqual(expected.projection.csvHeaders);
    expect(actual.projection.csvValues).toEqual(expected.projection.csvValues);
  } finally { error.mockRestore(); }
});

function drawTimelineAxis(time: readonly [number, number], dpr: number, boxWidth: number, scrollbar: number) {
  const labels: string[] = [];
  const context = {
    setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, restore() {},
    measureText: (label: string) => ({ width: label.length * 7 }),
    fillText: (label: string) => { labels.push(label); },
  };
  const element = () => Object.assign(new EventTarget(), { style: {} });
  const canvas = () => Object.assign(element(), { getContext: () => context }) as unknown as HTMLCanvasElement;
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: dpr }));
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  let frame: TimelineFrame | undefined;
  const host = createTimelineHost({
    root: element() as unknown as HTMLElement,
    scroll: Object.assign(element(), { clientWidth: boxWidth - scrollbar }) as unknown as HTMLDivElement,
    axis: canvas(), canvas: canvas(), overlay: canvas(),
    spacer: element() as unknown as HTMLDivElement, tooltip: element() as unknown as HTMLDivElement,
  }, {
    gutter: 176, pixelPlot: true, domain: () => time, contentHeight: () => scrollbar ? 600 : 200, boxHeight: () => 320,
    ticks: (view, width) => timelineTicks(view, width, undefined),
    restyle() {}, drawHeader() {}, drawRows: () => true, drawnNothing() {}, drawMarks() {}, drawSelection() {},
    hoverAt: () => ({ text: null, ofFrame: false }), press() {}, onHover() {},
    painted: drawn => { frame = drawn; },
  }, null);
  try {
    host.drawNow();
    if (!frame) throw new Error('Timeline frame did not draw');
    return { frame, labels, gutter: host.plotGutter(), plotWidth: host.plotWidth() };
  } finally {
    host.destroy();
    vi.unstubAllGlobals();
  }
}

it.each([1, 1.1, 1.25, 1.5, 1.6, 2].flatMap(dpr =>
  [319, 320, 321, 479, 480, 481].flatMap(width => [0, 15].map(scrollbar => ({ dpr, width, scrollbar }))),
))('draws the timeline ticks at DPR $dpr, nominal plot width $width, scrollbar $scrollbar', ({ dpr, width, scrollbar }) => {
  const time = [0, width < 400 ? 10_000 : 12_000] as const;
  const boxLeft = 17.3, boxWidth = 176 + width + scrollbar;
  const { frame, labels, gutter, plotWidth } = drawTimelineAxis(time, dpr, boxWidth, scrollbar);
  const plotLeft = boxLeft + gutter;
  const view = new TimelineViewStore({ time });
  const owner = view.attach({
    apply: () => {}, revealBar: () => false, read: () => view.get(), effective: () => view.get(), limits: () => ({ domain: time }),
  });
  owner.reportPlot({ boxLeft, boxWidth, plotLeft, plotWidth });
  // A fractional CSS box can still have an integer engine viewport.
  const measuredWidth = dpr === 1 && width === 320 ? boxWidth + 0.25 : boxWidth;
  const dom = { isConnected: true, getBoundingClientRect: () => ({ left: boxLeft, width: measuredWidth }) } as HTMLElement;
  const chart = createEngine(dom, null, { renderer: 'svg', ssr: true, width: boxWidth, height: 320 });
  try {
    const projection = scatterData(spec(time, { timeView: view }), 'en', 's');
    chart.setOption({ ...projection.option([]), animation: false, useUTC: true });

    const ticks = timelineTicks(time, plotWidth, undefined);
    const { xAxis } = chart.getOption() as { xAxis: { axisTick: { customValues: number[] }; axisLabel: { alignMaxLabel?: string } }[] };
    expect(xAxis[0]?.axisTick.customValues).toEqual(ticks.map(tick => tick.time));
    expect(chart.convertToPixel({ xAxisIndex: 0 }, time[0])).toBeCloseTo(gutter, 9);
    expect(chart.convertToPixel({ xAxisIndex: 0 }, time[1])).toBeCloseTo(gutter + plotWidth, 9);
    expect(labels).toEqual(ticks.map(tick => tick.text));
    const svg = chart.renderToSVGString();
    const x = timelineX(frame), last = ticks.at(-1);
    // Without a scrollbar the plot reaches the right end: a text there must end at its tick, or the engine cuts it off.
    const atEnd = last !== undefined && last.time === time[1];
    expect(xAxis[0]?.axisLabel.alignMaxLabel).toBe(atEnd && !scrollbar ? 'right' : undefined);
    if (atEnd) expect(svg).toMatch(new RegExp(`<text[^>]*text-anchor="${scrollbar ? 'middle' : 'end'}"[^>]*>${last.text}</text>`));
    for (const tick of ticks) {
      expect(svg).toContain(`>${tick.text}</text>`);
      const pageX = boxLeft + chart.convertToPixel({ xAxisIndex: 0 }, tick.time);
      expect(Math.abs(pageX - (boxLeft + x(tick.time)))).toBeLessThanOrEqual(0.5 / dpr + 1e-9);
    }
  } finally {
    chart.dispose();
    owner.detach();
  }
});
