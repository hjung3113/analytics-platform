// @vitest-environment node
import * as echarts from 'echarts/core';
import { LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { buildHeatmapOption, type HeatmapSpec } from '../heatmapOption';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { baselineInput } from '../__fixtures__/baselineInput';

echarts.use([LineChart, ScatterChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const buckets = (start: string, count: number, step: number) =>
  Array.from({ length: count }, (_, index) => new Date(Date.parse(`${start}Z`) + index * step).toISOString().slice(0, 19));
const PANELS = [{ width: 340, height: 320 }, { width: 550, height: 320 }, { width: 550, height: 170 }];
/** The frame leaves this much of the panel to the axis gutters. */
const CARD_PADDING = 32;

type Drawn = { text: string; left: number; right: number };
/** The tick texts the engine really paints, left to right, with their boxes on the canvas. */
function drawnTicks(chart: echarts.EChartsType, texts: (text: string) => boolean): Drawn[] {
  const items = chart.getZr().storage.getDisplayList(true) as unknown as {
    ignore?: boolean; style: { text?: string }; getBoundingRect(): { x: number; width: number }; transform?: number[];
  }[];
  return items.flatMap(item => {
    const text = item.style.text;
    if (item.ignore || text === undefined || !texts(text)) return [];
    const rect = item.getBoundingRect();
    const left = rect.x + (item.transform?.[4] ?? 0);
    return [{ text, left, right: left + rect.width }];
  }).sort((a, b) => a.left - b.left);
}
const isDate = (text: string) => /\d{2}[:-]\d{2}/.test(text);

function withLine(xs: string[], size: { width: number; height: number }, check: (chart: echarts.EChartsType) => void, zoom: readonly [number, number] = [0, 100]) {
  const input = baselineInput({
    horizontal: false, stacked: false, xType: 'time', rowPitch: undefined, extremes: undefined, markLines: undefined,
    displayed: [{ id: 'a', name: 'A', color: 'chart-blue', points: xs.map((x, index) => [x, index + 1]) }],
    chartWidth: size.width - CARD_PADDING, zoom,
  });
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: size.width - CARD_PADDING, height: size.height });
  try {
    chart.setOption({ ...buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }), animation: false, useUTC: true });
    chart.renderToSVGString();
    check(chart);
  } finally { chart.dispose(); }
}

function expectReadable(ticks: Drawn[], width: number) {
  for (const [index, tick] of ticks.entries()) {
    expect(tick.left).toBeGreaterThanOrEqual(0);
    expect(tick.right).toBeLessThanOrEqual(width);
    const next = ticks[index + 1];
    if (next) expect(next.left).toBeGreaterThan(tick.right);
  }
}

describe('heatmap time columns', () => {
  const xAxis = (xLabels: string[], width: number) => (buildHeatmapOption({
    spec: { kind: 'heatmap', xType: 'time', xLabels, yLabels: [], cells: [] }, cells: [], rows: [], scale: undefined, validThreshold: true, ramp: undefined,
    plotSize: { width, height: 100 }, heatmapGrid: null, rowFloor: undefined, effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String,
  }) as { xAxis: { axisLabel: { interval: number | 'auto'; formatter?: (label: string, index: number) => string } } }).xAxis.axisLabel;

  it('measures nothing and keeps the formatter on a repeat build', () => {
    const labels = buckets('2026-09-25T09:00:00', 12, 2 * HOUR);
    let measured = 0;
    setChartTextMeasurer(text => { measured += 1; return text.length * 6; });
    try {
      expect(xAxis(labels, 0).interval).toBe(0);
      expect(measured).toBe(0);
      const first = xAxis(labels, 300);
      expect(first.interval).toBeGreaterThan(0);
      const before = measured;
      expect(xAxis(labels, 300).formatter).toBe(first.formatter);
      expect(measured).toBe(before);
    } finally { setChartTextMeasurer(undefined); }
  });

  it('reads whole days and months', () => {
    const days = ['2026-09-30', '2026-10-01'];
    expect(days.map((label, index) => xAxis(days, 600).formatter?.(label, index))).toEqual(['2026-09-30', '10-01']);
    const months = ['2025-12-01', '2026-01-01', '2026-02-01'];
    expect(months.map((label, index) => xAxis(months, 600).formatter?.(label, index))).toEqual(['2025-12', '2026-01', '2026-02']);
  });

  it('prints labels as given when one of them is not a time', () => {
    expect(xAxis(['2026-09-25 09:00', 'Total'], 600)).toMatchObject({ interval: 'auto' });
    expect(xAxis(['2026-09-25 09:00', 'Total'], 600).formatter).toBeUndefined();
  });
});

describe.each(PANELS)('time axis text at $width x $height (#4577)', size => {
  const width = size.width - CARD_PADDING;
  const texts = (xs: string[], zoom?: readonly [number, number]) => {
    let out: string[] = [];
    withLine(xs, size, chart => {
      const ticks = drawnTicks(chart, isDate);
      expectReadable(ticks, width);
      // The engine must have nothing left to drop: every chosen tick is painted.
      const { xAxis } = chart.getOption() as { xAxis: { axisLabel: { customValues: number[] } }[] };
      expect(ticks).toHaveLength(xAxis[0]!.axisLabel.customValues.length);
      out = ticks.map(tick => tick.text);
    }, zoom);
    return out;
  };

  it('writes the date where the day changes at midnight', () => {
    const labels = texts(buckets('2026-09-25T12:00:00', 25, HOUR));
    expect(labels[0]).toBe('09-25 12:00');
    expect(labels).toContain('09-26 00:00');
    expect(labels.filter(label => label.length > 5)).toHaveLength(2);
  });

  it('writes the changed date when no tick falls on midnight', () => {
    const labels = texts(buckets('2026-09-25T10:00:00', 6, 5 * HOUR));
    expect(labels[0]).toBe('09-25 10:00');
    expect(labels.slice(1).filter(label => label.startsWith('09-26 '))).toHaveLength(1);
    expect(labels).not.toContain('09-26 00:00');
  });

  it('writes the year where the year changes', () => {
    const labels = texts(buckets('2025-12-31T12:00:00', 25, HOUR));
    expect(labels[0]).toBe('12-31 12:00');
    expect(labels).toContain('2026-01-01 00:00');
  });

  it('keeps the year on the first day and on the day the year changes', () => {
    const labels = texts(buckets('2025-12-30T00:00:00', 4, DAY));
    expect(labels[0]).toBe('2025-12-30');
    expect(labels.filter(label => label.startsWith('2026-01-'))).toHaveLength(1);
    expect(labels.slice(1).some(label => label.length === 5)).toBe(true);
  });

  it('rebuilds the text from the visible ticks after a zoom', () => {
    const labels = texts(buckets('2026-09-25T00:00:00', 49, HOUR), [30, 45]);
    expect(labels[0]).toMatch(/^09-25 \d{2}:00$/);
    expect(labels.slice(1).every(label => /^\d{2}:00$/.test(label))).toBe(true);
  });

  it('dates a heatmap column only when the axis is declared as time', () => {
    const xLabels = buckets('2026-09-25T09:00:00', 12, 2 * HOUR).map(value => value.replace('T', ' '));
    const draw = (spec: Pick<HeatmapSpec, 'xType'>) => {
      const heatmap: HeatmapSpec = { kind: 'heatmap', xLabels, yLabels: ['EQ1'], cells: xLabels.map((x, index) => ({ x, y: 'EQ1', value: index })), ...spec };
      const option = buildHeatmapOption({
        spec: heatmap, cells: heatmap.cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined,
        plotSize: { width: width - 60, height: size.height - 40 }, heatmapGrid: null, rowFloor: undefined,
        effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String,
      });
      const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: size.height });
      try {
        chart.setOption({ ...option, animation: false });
        chart.renderToSVGString();
        return drawnTicks(chart, text => isDate(text));
      } finally { chart.dispose(); }
    };
    const dated = draw({ xType: 'time' });
    expectReadable(dated, width);
    expect(dated[0]!.text).toBe('09-25 09:00');
    expect(dated.filter(tick => tick.text.startsWith('09-26 '))).toHaveLength(1);
    expect(dated.every(tick => tick.text.length <= 11)).toBe(true);
    for (const plain of [draw({}), draw({ xType: 'category' })]) expect(plain.every(tick => xLabels.includes(tick.text))).toBe(true);
  });
});
