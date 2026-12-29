// @vitest-environment node
import * as echarts from 'echarts/core';
import { LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { buildHeatmapOption, fitTimeColumns, type HeatmapSpec } from '../heatmapOption';
import { timeLabelsFit } from '../chartTimeLabels';
import { createTimeAxisLayout, timeBucketStep } from '../chartTimeTicks';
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
/** The name written at each column tick, all of its lines, with the category it stands at. */
function columnNames(chart: echarts.EChartsType): { index: number; text: string }[] {
  type Part = { type: string; ignore?: boolean; anid?: string; parent?: Part; style: { text?: string } };
  type Axis = { isHorizontal(): boolean };
  const lines = new Map<Part, string[]>();
  const { _componentsViews: views } = chart as unknown as { _componentsViews: { group: { traverse(visit: (part: Part) => void): void }; __model: { mainType: string; axis?: Axis } }[] };
  const columns = new Set<Part>();
  for (const view of views) if (view.__model.mainType === 'xAxis') view.group.traverse(part => { columns.add(part); });
  for (const part of chart.getZr().storage.getDisplayList(true) as unknown as Part[]) {
    const owner = part.parent;
    if (part.type !== 'tspan' || part.ignore || !part.style.text || !owner?.anid?.startsWith('label_') || !columns.has(owner)) continue;
    lines.set(owner, [...lines.get(owner) ?? [], part.style.text]);
  }
  return [...lines].map(([owner, texts]) => ({ index: Number(owner.anid?.slice('label_'.length)), text: texts.join('\n') }));
}
/** Whether a text is the dot of a hidden name, the whole name on one or two lines, or a short form that fits this name and no other (§16 (15)). */
function namesCategory(text: string, index: number, labels: readonly string[]) {
  if (text === '·') return true;
  const letters = (value: string) => value.replace(/\s/g, '');
  const [head = '', tail, ...more] = letters(text).split('…');
  const fits = (label: string) => tail === undefined ? letters(label) === head
    : head.length > 0 && head.length + tail.length < letters(label).length && letters(label).startsWith(head) && letters(label).endsWith(tail);
  return text.split('\n').length <= 2 && !more.length && labels.flatMap((label, at) => fits(label) ? [at] : []).join() === String(index);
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
  }) as { xAxis: { axisLabel: { interval: 'auto' | number | ((index: number) => boolean); formatter?: (label: string, index: number) => string } } }).xAxis.axisLabel;

  /** The columns that get a tick, asked in column order as the engine asks. */
  const shown = (labels: string[], width: number) => {
    const { interval } = xAxis(labels, width);
    if (interval === 'auto') return [];
    return labels.flatMap((_, index) => (typeof interval === 'function' ? interval(index) : index % (interval + 1) === 0) ? [index] : []);
  };

  it('measures nothing and keeps the formatter on a repeat build', () => {
    const labels = buckets('2026-09-25T09:00:00', 12, 2 * HOUR);
    let measured = 0;
    setChartTextMeasurer(text => { measured += 1; return text.length * 6; });
    try {
      expect(shown(labels, 0)).toHaveLength(labels.length);
      expect(measured).toBe(0);
      const first = xAxis(labels, 300);
      expect(shown(labels, 300).length).toBeLessThan(labels.length);
      const before = measured;
      expect(before).toBeGreaterThan(0);
      const again = xAxis(labels, 300);
      expect(measured).toBe(before);
      expect(shown(labels, 300).length).toBeGreaterThan(0);
      expect(measured).toBe(before);
      expect(again.formatter).toBe(first.formatter);
      expect(shown(labels, 300)).toEqual(shown([...labels], 300));
      // The equal copy above has no chart to share labels through, so it alone measures.
      measured = before;
      shown(labels, 300);
      expect(measured).toBe(before);
    } finally { setChartTextMeasurer(undefined); }
  });

  it('writes seconds only when a drawn tick needs them', () => {
    const texts = (labels: string[], width: number) => {
      const { formatter } = xAxis(labels, width);
      return shown(labels, width).map(index => formatter?.(labels[index]!, index));
    };
    const tenSeconds = buckets('2025-12-31T23:57:00', 60, 10_000);
    const thinned = texts(tenSeconds, 300);
    expect(thinned.length).toBeGreaterThan(1);
    expect(thinned.join(' ')).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(texts(tenSeconds.slice(0, 3), 600)).toEqual(['12-31 23:57:00', '23:57:10', '23:57:20']);
    expect(texts(buckets('2026-09-25T10:00:00', 3, 90_000), 600)).toEqual(['09-25 10:00:00', '10:01:30', '10:03:00']);
  });

  describe('in 6px glyphs', () => {
    beforeEach(() => setChartTextMeasurer(text => text.length * 6));
    afterEach(() => setChartTextMeasurer(undefined));
    const texts = (labels: string[], width: number) => {
      const { formatter } = xAxis(labels, width);
      return shown(labels, width).map(index => formatter?.(labels[index]!, index));
    };

    it('reads ticks days apart as days, although the columns are closer', () => {
      expect(texts(buckets('2025-12-10T08:00:00', 48, 12 * HOUR), 220)).toEqual(['2025-12-10', '12-16', '12-22', '12-28']);
    });

    it.each([
      { name: 'days that start at different times', labels: ['2026-09-25T08:00:00', '2026-09-26T09:00:00', '2026-09-27T08:00:00'], expected: ['09-25 08:00', '09-26 09:00', '09-27 08:00'] },
      { name: 'months that start at different times', labels: ['2026-01-01T00:00:00', '2026-02-01T06:00:00'], expected: ['01-01 00:00', '02-01 06:00'] },
      { name: 'two columns of one day', labels: ['2026-09-25T00:00:00', '2026-09-25T12:00:00', '2026-09-26T00:00:00'], expected: ['09-25 00:00', '12:00', '09-26 00:00'] },
      { name: 'a lone column off midnight', labels: ['2026-09-25T08:00:00'], expected: ['09-25 08:00'] },
    ])('keeps the time for $name', ({ labels, expected }) => expect(texts(labels, 600)).toEqual(expected));

    it('visits a number of columns that grows no faster than the columns', () => {
      const visits = (count: number) => {
        let visited = 0;
        const times = new Proxy(Array.from({ length: count }, (_, index) => Date.parse('2026-09-25T00:00:00Z') + index * HOUR), {
          get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) visited += 1;
            return Reflect.get(target, key, receiver) as unknown;
          },
        });
        fitTimeColumns(times, 282, { fontFamily: 'sans-serif', fontSize: 12, fontWeight: 400 });
        return visited;
      };
      const [small, middle, large] = [visits(1000), visits(2000), visits(4000)] as const;
      expect(middle / small).toBeLessThan(2.5);
      expect(large / middle).toBeLessThan(2.5);
      expect(large).toBeLessThan(20 * 4000);
    });
  });

  it('reads whole days and months', () => {
    const days = ['2026-09-30', '2026-10-01'];
    expect(days.map((label, index) => xAxis(days, 600).formatter?.(label, index))).toEqual(['2026-09-30', '10-01']);
    const months = ['2025-12-01', '2026-01-01', '2026-02-01'];
    expect(months.map((label, index) => xAxis(months, 600).formatter?.(label, index))).toEqual(['2025-12', '2026-01', '2026-02']);
  });

  it('prints labels as given when one of them is not a time', () => {
    expect(xAxis(['2026-09-25 09:00', 'Total'], 600)).toMatchObject({ fitNames: {} });
    expect(xAxis(['2026-09-25 09:00', 'Total'], 600).formatter).toBeUndefined();
  });
});

describe('a rebuilt time axis', () => {
  let layout = createTimeAxisLayout();
  beforeEach(() => { layout = createTimeAxisLayout(); });
  const axis = (xs: string[], zoom: readonly [number, number] = [0, 100], width = 248) =>
    layout(timeBucketStep([{ points: xs.map((x, index) => [x, index]) }]), zoom, width);

  it('measures nothing for equal boundaries, window, width and font', () => {
    const xs = buckets('2025-12-31T22:00:00', 5, HOUR);
    let measured = 0;
    setChartTextMeasurer(text => { measured += 1; return text.length * 6; });
    try {
      const first = axis(xs);
      expect(measured).toBeGreaterThan(0);
      for (const change of [() => axis([...xs]), () => axis(xs)]) {
        measured = 0;
        expect(change()).toBe(first);
        expect(measured).toBe(0);
      }
      for (const changed of [axis(xs, [0, 80]), axis(xs, [0, 100], 500), axis(buckets('2026-03-01T22:00:00', 5, HOUR))]) expect(changed).not.toBe(first);
    } finally { setChartTextMeasurer(undefined); }
  });

  it('keeps the time of ticks more than a day apart that stand at different times', () => {
    const { axisLabel } = axis(buckets('2026-09-25T00:00:00', 3, 36 * HOUR), [0, 100], 900) as { axisLabel: { customValues: number[]; formatter: (value: number) => string } };
    expect(axisLabel.customValues.map(axisLabel.formatter)).toEqual(['09-25 00:00', '09-26 12:00', '09-28 00:00']);
  });

  it.each([248, 500, 900, 1400])('keeps the time of ticks months apart that stand at different times, at %ipx', width => {
    const { axisLabel } = axis(buckets('2024-01-01T00:00:00', 440, 29 * HOUR), [0, 100], width) as { axisLabel: { customValues: number[]; formatter: (value: number) => string } };
    const { customValues } = axisLabel;
    const texts = customValues.map(axisLabel.formatter);
    expect(texts.length).toBeGreaterThan(1);
    for (const [index, value] of customValues.entries()) expect(texts[index]).toContain(new Date(value).toISOString().slice(5, 16).replace('T', ' '));
    // The longer text has room: the ticks were chosen for it, and the engine has nothing to drop.
    const pixels = width / (440 * 29 * HOUR - 29 * HOUR);
    expect(timeLabelsFit(texts, index => customValues[index]! * pixels)).toBe(true);
  });

  it('gives a heatmap the text of the same ticks', () => {
    const xs = buckets('2024-01-01T00:00:00', 440, 29 * HOUR);
    const { axisLabel } = axis(xs) as { axisLabel: { customValues: number[]; formatter: (value: number) => string } };
    const { texts } = fitTimeColumns(axisLabel.customValues, undefined, { fontFamily: 'sans-serif', fontSize: 12, fontWeight: 400 });
    expect(texts).toEqual(axisLabel.customValues.map(axisLabel.formatter));
  });

  it.each([
    { name: 'a shared day of the month', xs: ['2025-11-01T09:00:00', '2025-12-01T09:00:00', '2026-01-01T09:00:00'], expected: ['2025-11', '2025-12', '2026-01'] },
    { name: 'the last day of each month', xs: ['2026-01-31T00:00:00', '2026-02-28T00:00:00', '2026-03-31T00:00:00'], expected: ['2026-01', '2026-02', '2026-03'] },
    { name: 'different days of the month', xs: ['2026-01-02T00:00:00', '2026-02-02T00:00:00', '2026-03-03T00:00:00'], expected: ['2026-01-02', '02-02', '03-03'] },
  ])('writes month ticks on $name', ({ xs, expected }) => {
    const { axisLabel } = axis(xs, [0, 100], 900) as { axisLabel: { customValues: number[]; formatter: (value: number) => string } };
    expect(axisLabel.customValues.map(axisLabel.formatter)).toEqual(expected);
  });

  it('writes the seconds of a lone tick and of ticks off the minute', () => {
    const texts = (xs: string[]) => {
      const { axisLabel } = axis(xs, [0, 100], 900) as { axisLabel: { customValues: number[]; formatter: (value: number) => string } };
      return axisLabel.customValues.map(axisLabel.formatter);
    };
    expect(texts(['2026-09-25T10:00:30'])).toEqual(['09-25 10:00:30']);
    expect(texts(buckets('2026-09-25T10:00:00', 3, 90_000))).toEqual(['09-25 10:00:00', '10:01:30', '10:03:00']);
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
    const draw = <T>(spec: Pick<HeatmapSpec, 'xType'>, readTicks: (chart: echarts.EChartsType) => T, fault?: readonly string[]) => {
      const heatmap: HeatmapSpec = { kind: 'heatmap', xLabels, yLabels: ['EQ1'], cells: xLabels.map((x, index) => ({ x, y: 'EQ1', value: index })), ...spec };
      const option = buildHeatmapOption({
        spec: heatmap, cells: heatmap.cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined,
        plotSize: { width: width - 60, height: size.height - 40 }, heatmapGrid: null, rowFloor: undefined,
        effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String,
      });
      const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: size.height });
      try {
        chart.setOption({ ...option, animation: false });
        if (fault) chart.setOption({ xAxis: { axisLabel: { fitNames: { texts: fault } } } });
        chart.renderToSVGString();
        return readTicks(chart);
      } finally { chart.dispose(); }
    };
    const dated = draw({ xType: 'time' }, chart => drawnTicks(chart, isDate));
    expectReadable(dated, width);
    expect(dated[0]!.text).toBe('09-25 09:00');
    expect(dated.filter(tick => tick.text.startsWith('09-26 '))).toHaveLength(1);
    expect(dated.every(tick => tick.text.length <= 11)).toBe(true);
    // A name is that of the category at its tick. None is rewritten as a date.
    const wrong = (ticks: ReturnType<typeof columnNames>) => ticks.filter(({ text, index }) => !namesCategory(text, index, xLabels));
    for (const spec of [{}, { xType: 'category' }] as const) {
      const plain = draw(spec, columnNames);
      expect(wrong(plain)).toEqual([]);
      expect(plain.some(({ text }) => text !== '·')).toBe(true);
      // The date of another day is told from a name, at each tick that holds it.
      const other = draw(spec, columnNames, xLabels.map(() => '2026-09-26'));
      expect(other.length).toBeGreaterThan(0);
      expect(wrong(other)).toEqual(other);
    }
  });
});
