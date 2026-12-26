// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildChartOption, resolveChartPalette, type ChartOptionInput } from '../buildChartOption';
import { applyOption } from '../EChartImpl';
import { setOptionMode } from '../optionMerge';
import { isOptionObject } from '../chartDrawing';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { ChartSeries } from '../AnalysisChartFrame';

echarts.use([
  LineChart, BarChart, ScatterChart, CustomChart,
  BrushComponent, DataZoomComponent, GraphicComponent, GridComponent,
  MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent,
  LabelLayout, SVGRenderer,
]);

const charts: ECharts[] = [];
const createChart = (): ECharts => {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 640, height: 320 });
  charts.push(chart);
  return chart;
};

const modelOf = (chart: ECharts, type: string, index = 0) =>
  (chart as unknown as { getModel: () => { getComponent: (t: string, i?: number) => object | undefined } })
    .getModel().getComponent(type, index);

const defaultCtx = () => ({ zoomed: { current: false }, defaultHost: () => null });

/** Applies `first` then `next` through production `applyOption`, alongside a fresh chart given `next` alone. */
function applyAndCompare(first: EChartsCoreOption, next: EChartsCoreOption) {
  const updated = createChart();
  const ctx = defaultCtx();
  applyOption(updated, null, first, ctx);
  const modelsBefore = {
    grid: modelOf(updated, 'grid'),
    brush: modelOf(updated, 'brush'),
    dataZoom: modelOf(updated, 'dataZoom'),
    xAxis: modelOf(updated, 'xAxis'),
  };
  applyOption(updated, { resolved: first, envKey: 'test' }, next, ctx);

  const fresh = createChart();
  applyOption(fresh, null, next, defaultCtx());
  return { updated, fresh, modelsBefore };
}

/** Minimal merge-eligible base option matching EChartImpl's resolved root keys. */
function baseOption(overrides: EChartsCoreOption = {}): EChartsCoreOption {
  return {
    textStyle: { fontFamily: 'sans-serif' },
    animationDuration: 120,
    useUTC: true,
    grid: { left: 40, right: 20, top: 20, bottom: 20 },
    brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', brushStyle: { color: '#000', borderColor: '#333' } },
    toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
    dataZoom: [{ type: 'inside', xAxisIndex: 0, start: 0, end: 100 }],
    xAxis: { type: 'category', data: ['a', 'b'] },
    yAxis: { type: 'value' },
    series: [{ id: 's', type: 'bar', data: [1, 2] }],
    ...overrides,
  };
}

const lineSeries = (id: string, values: number[]): ChartSeries => ({
  id, name: id, color: 'accent-primary', kind: 'line',
  points: values.map((v, n) => [`2026-09-25T${String(n).padStart(2, '0')}:00:00`, v]),
});

const frameOption = (displayed: ChartSeries[], more: Partial<ChartOptionInput> = {}): EChartsCoreOption => ({
  textStyle: { fontFamily: 'sans-serif' },
  animationDuration: 120,
  useUTC: true,
  ...buildChartOption({
    displayed, categories: [], previousIds: new Set(), xType: 'time', horizontal: false,
    zoom: [0, 100], brushMode: false, selection: null, annotations: [], noteSpans: [],
    noteLevels: [], timeExtent: 0, chartWidth: 640, markLines: undefined, unit: 's',
    lang: 'ko', stacked: false, valueFormat: v => String(v), palette: resolveChartPalette(displayed),
    ...more,
  }),
});

afterEach(() => {
  for (const chart of charts.splice(0)) chart.dispose();
  setChartTextMeasurer(undefined);
});

describe('I1 — update equals a fresh chart through production applyOption (#3644, #3672)', () => {
  type FreshCase = {
    name: string;
    first: EChartsCoreOption;
    next: EChartsCoreOption;
    expectKeptModels?: boolean;
  };

  const cases: FreshCase[] = [
    {
      name: 'E1: id’d xAxis drops max',
      first: baseOption({
        xAxis: { id: 'x', type: 'value', max: 200 },
        yAxis: { type: 'category', data: ['a', 'b'] },
        dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
      }),
      next: baseOption({
        xAxis: { id: 'x', type: 'value' },
        yAxis: { type: 'category', data: ['a', 'b'] },
        dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
      }),
      expectKeptModels: true,
    },
    {
      name: 'id’d tooltip drops formatter',
      first: baseOption({ tooltip: { id: 'tip', trigger: 'axis', formatter: () => 'old' } }),
      next: baseOption({ tooltip: { id: 'tip', trigger: 'axis' } }),
      expectKeptModels: true,
    },
    {
      name: 'E4: id’d xAxis drops nested axisLabel.rotate',
      first: baseOption({ xAxis: { id: 'x', type: 'category', data: ['a', 'b'], axisLabel: { rotate: 30 } } }),
      next: baseOption({ xAxis: { id: 'x', type: 'category', data: ['a', 'b'], axisLabel: {} } }),
      expectKeptModels: true,
    },
    {
      name: 'E8 reorder: two id’d xAxes swap slots [a,b] → [b,a]',
      first: baseOption({
        xAxis: [
          { id: 'a', type: 'category', data: ['a1', 'a2'] },
          { id: 'b', type: 'category', data: ['b1', 'b2'] },
        ],
      }),
      next: baseOption({
        xAxis: [
          { id: 'b', type: 'category', data: ['b1', 'b2'] },
          { id: 'a', type: 'category', data: ['a1', 'a2'] },
        ],
      }),
      expectKeptModels: true,
    },
    {
      name: 'E8 removal: removing slot 0 shifts retained id’d xAxis [a,b] → [b]',
      first: baseOption({
        xAxis: [
          { id: 'a', type: 'category', data: ['a1', 'a2'] },
          { id: 'b', type: 'category', data: ['b1', 'b2'] },
        ],
      }),
      next: baseOption({
        xAxis: [{ id: 'b', type: 'category', data: ['b1', 'b2'] }],
      }),
      expectKeptModels: true,
    },
    {
      name: 'C2: numeric id 1 matched against string id "1" drops max',
      first: baseOption({
        xAxis: { id: 1, type: 'value', max: 200 },
        yAxis: { type: 'category', data: ['a', 'b'] },
        dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
      }),
      next: baseOption({
        xAxis: { id: '1', type: 'value' },
        yAxis: { type: 'category', data: ['a', 'b'] },
        dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
      }),
      expectKeptModels: true,
    },
    {
      name: 'brush id swap (brush-a → brush-b, same key set)',
      first: baseOption({ brush: { id: 'brush-a', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' } }),
      next: baseOption({ brush: { id: 'brush-b', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' } }),
    },
    {
      name: 'grid id swap (g → new-grid, same key set)',
      first: baseOption({ grid: { id: 'g', left: 40, right: 20, top: 20, bottom: 20 } }),
      next: baseOption({ grid: { id: 'new-grid', left: 40, right: 20, top: 20, bottom: 20 } }),
    },
    {
      name: 'C3: name-order swap on brush ([A,B] → [B,A])',
      first: baseOption({
        brush: [
          { name: 'A', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
          { name: 'B', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
        ],
      }),
      next: baseOption({
        brush: [
          { name: 'B', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
          { name: 'A', xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
        ],
      }),
    },
    {
      name: 'E13: brush drops nested brushStyle.borderWidth',
      first: baseOption({
        brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', brushStyle: { color: '#000', borderColor: '#333', borderWidth: 2 } },
      }),
      next: baseOption({
        brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', brushStyle: { color: '#000', borderColor: '#333' } },
      }),
    },
    {
      name: 'E7 root undefined object: graphic → undefined',
      first: baseOption({ graphic: [{ type: 'text', style: { text: 'note' } }] }),
      next: baseOption({ graphic: undefined }),
    },
    {
      name: 'E7 root undefined scalar: backgroundColor → undefined',
      first: baseOption({ backgroundColor: '#ff0000' }),
      next: baseOption({ backgroundColor: undefined }),
    },
    {
      name: 'root textStyle drops a key (#3672)',
      first: baseOption({ textStyle: { fontFamily: 'sans-serif', fontWeight: 'bold' } }),
      next: baseOption({ textStyle: { fontFamily: 'sans-serif' } }),
    },
    {
      name: 'root color palette gets shorter (#3672)',
      first: baseOption({ color: ['#f00', '#0f0', '#00f'] }),
      next: baseOption({ color: ['#000'] }),
    },
    {
      name: 'root textStyle and a same-length palette change values only (#3672)',
      first: baseOption({ textStyle: { fontFamily: 'sans-serif' }, color: ['#f00', '#0f0'] }),
      next: baseOption({ textStyle: { fontFamily: 'serif' }, color: ['#000', '#fff'] }),
      expectKeptModels: true,
    },
    {
      name: 'C7: dataZoom slider drops nested handleStyle.color (resets only dataZoom)',
      first: baseOption({ dataZoom: [{ type: 'slider', xAxisIndex: 0, handleStyle: { color: '#ff0000', borderWidth: 1 } }] }),
      next: baseOption({ dataZoom: [{ type: 'slider', xAxisIndex: 0, handleStyle: { borderWidth: 1 } }] }),
      expectKeptModels: true,
    },
  ];

  it.each(cases)('$name', ({ first, next, expectKeptModels }) => {
    const { updated, fresh, modelsBefore } = applyAndCompare(first, next);
    expect(updated.getOption()).toEqual(fresh.getOption());
    if (expectKeptModels) {
      expect(modelOf(updated, 'grid')).toBe(modelsBefore.grid);
      expect(modelOf(updated, 'brush')).toBe(modelsBefore.brush);
    }
  });
});

describe('I1b — a merge that cannot reproduce the declaration rebuilds (sparse slot, class instance, duplicate engine id) (#3644 review)', () => {
  /** Class-declared components: the engine copies the instance's own keys, so they are components like any plain object. */
  class AxisDeclaration {
    type = 'value';
    id: string;
    declare max?: number;
    constructor(id: string, max?: number) { this.id = id; if (max !== undefined) this.max = max; }
  }
  class GridDeclaration {
    left = 40; right = 20; top = 20; bottom = 20;
    id: string;
    constructor(id: string) { this.id = id; }
  }
  const category = (id: string | number | null) => ({ ...(id === null ? {} : { id }), type: 'category', data: ['a', 'b'] });
  const bar = (xAxisIndex = 0) => [{ id: 's', type: 'bar', xAxisIndex, data: [1, 2] }];

  const cases: { name: string; first: EChartsCoreOption; next: EChartsCoreOption }[] = [
    {
      name: 'a sparse xAxis slot: [a,b,c] → [a,null,d] keeps the slot a series refers to (dataZoom [] on both sides)',
      first: baseOption({ dataZoom: [], xAxis: [category('a'), category('b'), category('c')], series: bar(0) }),
      next: baseOption({ dataZoom: [], xAxis: [category('a'), null, category('d')], series: bar(2) }),
    },
    {
      name: 'a sparse grid slot: [null,{left:30}] → [null,{left:50}] keeps the grid an axis refers to (dataZoom [] on both sides)',
      first: baseOption({
        dataZoom: [], grid: [null, { left: 30, right: 20, top: 20, bottom: 20 }],
        xAxis: { type: 'category', data: ['a', 'b'], gridIndex: 1 }, yAxis: { type: 'value', gridIndex: 1 },
      }),
      next: baseOption({
        dataZoom: [], grid: [null, { left: 50, right: 20, top: 20, bottom: 20 }],
        xAxis: { type: 'category', data: ['a', 'b'], gridIndex: 1 }, yAxis: { type: 'value', gridIndex: 1 },
      }),
    },
    {
      name: 'a class-declared grid replaced by another id (dataZoom [] on both sides)',
      first: baseOption({ dataZoom: [], grid: new GridDeclaration('g') as unknown as EChartsCoreOption['grid'] }),
      next: baseOption({ dataZoom: [], grid: new GridDeclaration('next') as unknown as EChartsCoreOption['grid'] }),
    },
    {
      name: 'a class-declared xAxis keeps the same id and drops max',
      first: baseOption({
        dataZoom: [], xAxis: new AxisDeclaration('x', 2) as unknown as EChartsCoreOption['xAxis'],
        yAxis: { type: 'category', data: ['a', 'b'] },
      }),
      next: baseOption({
        dataZoom: [], xAxis: new AxisDeclaration('x') as unknown as EChartsCoreOption['xAxis'],
        yAxis: { type: 'category', data: ['a', 'b'] },
      }),
    },
    {
      name: 'engine ids that collide once normalised: xAxis [1,"1"] → ["1"]',
      first: baseOption({ dataZoom: [], xAxis: [category(1), category('1')], series: [] }),
      next: baseOption({ dataZoom: [], xAxis: [category('1')], series: [] }),
    },
  ];

  it.each(cases)('$name', ({ first, next }) => {
    expect(setOptionMode(first, next)).toEqual({ notMerge: true });
    const { updated, fresh } = applyAndCompare(first, next);
    expect(updated.getOption()).toEqual(fresh.getOption());
  });
});

describe('A series array with an empty slot (#3695)', () => {
  const bar = (id: string) => ({ id, type: 'bar', data: [1, 2] });
  const hole: unknown[] = [bar('a'), bar('b'), bar('c')];
  delete hole[1];
  const slots = (chart: ECharts) => (chart as unknown as {
    getModel: () => { getSeries: () => { id: string; componentIndex: number }[] };
  }).getModel().getSeries().map(series => [series.id, series.componentIndex]);
  /** The points a Brush from the middle of `a` to the middle of `b` selects, per series that has any. `c`'s bar in `b` starts right of it. */
  const brushed = (chart: ECharts) => {
    let points: unknown;
    chart.on('brushselected', event => {
      points = (event as { batch: { selected: { seriesId: string; dataIndex: number[] }[] }[] }).batch[0]?.selected
        .filter(({ dataIndex }) => dataIndex.length > 0).map(({ seriesId, dataIndex }) => [seriesId, dataIndex]);
    });
    chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [0, 1] }] });
    if (points === undefined) throw new Error('The Brush reported no selection.');
    return points;
  };
  const cases = [
    { slot: 'null', series: [bar('a'), null, bar('c')] },
    { slot: 'undefined', series: [bar('a'), undefined, bar('c')] },
    { slot: 'a hole', series: hole },
    { slot: 'a leading null', series: [null, bar('b'), bar('c')] },
  ];

  // The engine fills empty series slots on a new chart too, so equal slots need no rebuild. An engine that kept them would fail here.
  // Target 2 was `c` before the update; two series are left, so it now selects nothing.
  it.each(cases.flatMap(entry => [
    { target: 1, expected: [['c', [0]]] }, { target: 2, expected: [] },
  ].flatMap(brush => [
    { ...entry, ...brush, zoom: 'dataZoom', markContinuity: false },
    { ...entry, ...brush, zoom: 'mark continuity', markContinuity: true },
  ])))('puts every series and Brush target where a new chart does: $slot, target $target, $zoom', ({ series, target, expected, markContinuity }) => {
    const more = { brush: { seriesIndex: [target], xAxisIndex: 0, brushType: 'lineX' }, ...(markContinuity ? { dataZoom: [] } : {}) };
    const first = baseOption({ ...more, series: [bar('a'), bar('b'), bar('c')] });
    const next = baseOption({ ...more, series: series as EChartsCoreOption['series'] });
    const updated = createChart();
    const fresh = createChart();
    applyOption(updated, null, first, defaultCtx());
    applyOption(updated, { resolved: first, envKey: 'test' }, next, { ...defaultCtx(), markContinuity });
    applyOption(fresh, null, next, defaultCtx());
    expect(brushed(fresh)).toEqual(expected);
    expect(brushed(updated)).toEqual(expected);
    expect(slots(updated)).toEqual(slots(fresh));
    expect(slots(fresh)).toHaveLength(2);
  });
});

describe('I2 — mode-level rowPitch option pair merges and keeps brush/grid models (#3669)', () => {
  const ROWS = ['R1', 'R2', 'R3'];
  const barSeries: ChartSeries[] = [
    { id: 'a', name: 'A', unit: 's', color: 'accent-primary', kind: 'bar', points: ROWS.map(x => [x, 100] as [string, number]) },
  ];
  const rowGroups = { header: '설비', byCategory: new Map(ROWS.map(row => [row, { group: 'EQ-01', label: 'PM1' }])) };

  const buildRowPitch = (measuredWidth: number) => {
    setChartTextMeasurer(() => measuredWidth);
    return frameOption(barSeries, {
      xType: 'category', horizontal: true, categories: ROWS, stacked: true, rowPitch: 26, rowGroups,
    });
  };

  it('merges a rowPitch option update when dataZoom is [] on both sides, keeps brush & grid models, and equals fresh', () => {
    const first = buildRowPitch(30);
    const next = buildRowPitch(55);
    expect(first.dataZoom).toEqual([]);
    expect(next.dataZoom).toEqual([]);
    expect((next.grid as { left: number }).left).toBeGreaterThan((first.grid as { left: number }).left);

    const mode = setOptionMode(first, next);
    expect(mode).toHaveProperty('replaceMerge');
    expect(mode).not.toHaveProperty('fresh');

    const { updated, fresh, modelsBefore } = applyAndCompare(first, next);
    expect(modelOf(updated, 'brush')).toBe(modelsBefore.brush);
    expect(modelOf(updated, 'grid')).toBe(modelsBefore.grid);
    // ECharts' MarkerModel.init (isInit=true) adds empty `{ label: {}, emphasis: { label: {} } }` shells to series.markArea on a fresh chart only.
    const stripEmptyMarkAreaDefaults = (opt: EChartsCoreOption) => ({
      ...opt,
      series: (opt.series as Record<string, unknown>[]).map(s => {
        const ma = s.markArea as Record<string, unknown> | undefined;
        if (!ma) return s;
        const { label, emphasis, ...rest } = ma;
        // Only the engine's own shells: a plain empty `label`, and an `emphasis` whose only key is such a `label`.
        const emptyLabel = (value: unknown) => isOptionObject(value) && Object.keys(value).length === 0;
        const emptyEmphasis = (value: unknown) => isOptionObject(value) && Object.keys(value).length === 1 && emptyLabel(value.label);
        return { ...s, markArea: { ...rest, ...(label === undefined || emptyLabel(label) ? {} : { label }), ...(emphasis === undefined || emptyEmphasis(emphasis) ? {} : { emphasis }) } };
      }),
    });
    // Each engine writes its own functions for the names and hidden-row ticks it fits (#4604, #4560 M4); `fitNames` says what they answer from.
    const stripFittedNames = (opt: EChartsCoreOption) => ({
      ...opt,
      yAxis: (opt.yAxis as { axisLabel: { fitNames?: object; interval?: unknown; formatter?: unknown }; axisTick?: { interval?: unknown } }[]).map(axis => {
        expect(axis.axisLabel.fitNames).toBeDefined();
        const { interval: _interval, formatter: _formatter, ...axisLabel } = axis.axisLabel;
        const { interval: _tickInterval, ...axisTick } = axis.axisTick ?? {};
        return { ...axis, axisLabel, ...(axis.axisTick ? { axisTick } : {}) };
      }),
    });
    const shape = (chart: ECharts) => stripFittedNames(stripEmptyMarkAreaDefaults(chart.getOption()));
    expect(shape(updated)).toEqual(shape(fresh));
    // What those functions write: every text and where it stands.
    const drawnTexts = (chart: ECharts) => (chart.getZr().storage.getDisplayList(true) as unknown as { type: string; style: { text?: string; x?: number; y?: number }; transform?: number[] }[])
      .flatMap(({ type, style, transform }) => type === 'tspan' ? [{ text: style.text, x: (transform?.[4] ?? 0) + (style.x ?? 0), y: (transform?.[5] ?? 0) + (style.y ?? 0) }] : []);
    expect(drawnTexts(updated)).toEqual(drawnTexts(fresh));
    expect(drawnTexts(updated).filter(({ text }) => text === 'PM1')).toHaveLength(ROWS.length);
  });
});

describe('A rowPitch update draws its bars at once (main-fix after #3696: a second click right after a selection must hit them)', () => {
  const ROWS = ['R1', 'R2'];
  const bars: ChartSeries[] = [
    { id: 'a', name: 'A', unit: 's', color: 'accent-primary', kind: 'bar', points: ROWS.map(x => [x, 100] as [string, number]) },
  ];
  const rowPitchOption = () => frameOption(bars, { xType: 'category', horizontal: true, categories: ROWS, stacked: true, rowPitch: 26 });

  it('has no entry animation after an update, which empties the series and so draws every bar again', () => {
    const { updated } = applyAndCompare(rowPitchOption(), rowPitchOption());
    expect(updated.renderToSVGString()).not.toContain('@keyframes');
  });

  it('keeps the entry animation of a chart without rowPitch', () => {
    expect(frameOption(bars, { xType: 'category', horizontal: true, categories: ROWS }).animationDuration).toBe(120);
    expect(rowPitchOption().animationDuration).toBe(0);
    const plain = createChart();
    applyOption(plain, null, frameOption(bars, { xType: 'category', horizontal: true, categories: ROWS }), defaultCtx());
    expect(plain.renderToSVGString()).toContain('@keyframes');
  });
});

describe('Guards — pass without false fresh/rebuild triggers (E5, N1, C2 id:null, I3/I5, §4.2 deep-shape stability)', () => {
  it('E5: explicit max: undefined on a retained id’d xAxis clears max without fresh', () => {
    const first = baseOption({
      xAxis: { id: 'x', type: 'value', max: 200 },
      yAxis: { type: 'category', data: ['a', 'b'] },
      dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
    });
    const next = baseOption({
      xAxis: { id: 'x', type: 'value', max: undefined },
      yAxis: { type: 'category', data: ['a', 'b'] },
      dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
    });

    const mode = setOptionMode(first, next);
    expect(mode).toEqual({ replaceMerge: ['toolbox', 'xAxis', 'yAxis', 'series'] });
    const { updated, fresh, modelsBefore } = applyAndCompare(first, next);
    expect(modelOf(updated, 'xAxis')).toBe(modelsBefore.xAxis);
    expect(updated.getOption()).toEqual(fresh.getOption());
  });

  it('N1: explicit nested axisLabel.rotate: undefined on a retained id’d xAxis clears without fresh', () => {
    const first = baseOption({ xAxis: { id: 'x', type: 'category', data: ['a', 'b'], axisLabel: { rotate: 30 } } });
    const next = baseOption({ xAxis: { id: 'x', type: 'category', data: ['a', 'b'], axisLabel: { rotate: undefined } } });

    const mode = setOptionMode(first, next);
    expect(mode).toEqual({ replaceMerge: ['toolbox', 'xAxis', 'yAxis', 'series'] });
    const { updated, fresh, modelsBefore } = applyAndCompare(first, next);
    expect(modelOf(updated, 'xAxis')).toBe(modelsBefore.xAxis);
    expect(updated.getOption()).toEqual(fresh.getOption());
  });

  it('C2: id: null is not treated as a retained id (no fresh) and equals fresh chart', () => {
    const first = baseOption({
      xAxis: { id: null, type: 'value', max: 200 },
      yAxis: { type: 'category', data: ['a', 'b'] },
      dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
    });
    const next = baseOption({
      xAxis: { id: null, type: 'value' },
      yAxis: { type: 'category', data: ['a', 'b'] },
      dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 0, end: 100 }],
    });

    const mode = setOptionMode(first, next);
    expect(mode).toEqual({ replaceMerge: ['toolbox', 'xAxis', 'yAxis', 'series'] });
    const { updated, fresh } = applyAndCompare(first, next);
    expect(updated.getOption()).toEqual(fresh.getOption());
  });

  it('I3/I5: ordinary update keeps the exact replaceMerge mode object and engine call count (2 calls)', () => {
    const first = frameOption([lineSeries('a', [1, 2, 3])]);
    const next = frameOption([lineSeries('a', [2, 4, 6])], { zoom: [20, 80] });

    const mode = setOptionMode(first, next);
    expect(mode).toEqual({ replaceMerge: ['tooltip', 'xAxis', 'yAxis', 'toolbox', 'series'] });

    const chart = createChart();
    const ctx = defaultCtx();
    applyOption(chart, null, first, ctx);
    const spy = vi.spyOn(chart, 'setOption');
    const gridBefore = modelOf(chart, 'grid');
    const brushBefore = modelOf(chart, 'brush');
    const zoomBefore = modelOf(chart, 'dataZoom');

    applyOption(chart, { resolved: first, envKey: 'test' }, next, ctx);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(modelOf(chart, 'grid')).toBe(gridBefore);
    expect(modelOf(chart, 'brush')).toBe(brushBefore);
    expect(modelOf(chart, 'dataZoom')).toBe(zoomBefore);
  });

  it('§4.2: grid/brush deep key shape stays stable across buildChartOption update gestures', () => {
    const displayed = [lineSeries('a', [1, 2, 3, 4])];
    const base = frameOption(displayed);
    const variants: [string, EChartsCoreOption][] = [
      ['zoom', frameOption(displayed, { zoom: [15, 75] })],
      ['selection', frameOption(displayed, { selection: { from: '2026-09-25T01:00:00', to: '2026-09-25T02:00:00' } })],
      ['annotations', frameOption(displayed, {
        annotations: [{
          text: 'note', from: '2026-09-25T00:00:00', to: '2026-09-25T01:00:00',
        }],
        noteSpans: [{ from: Date.parse('2026-09-25T00:00:00Z'), to: Date.parse('2026-09-25T01:00:00Z') }],
        noteLevels: [0],
      })],
      ['brushMode on', frameOption(displayed, { brushMode: true })],
      ['brushMode off after on', frameOption(displayed, { brushMode: false })],
    ];
    for (const [label, variant] of variants) {
      expect(setOptionMode(base, variant), `variant: ${label}`).toEqual({
        replaceMerge: ['tooltip', 'xAxis', 'yAxis', 'toolbox', 'series'],
      });
    }
    // Horizontal rowGroups + font generation (non-rowPitch with dataZoom): grid/brush deep key shape stays constant.
    const rows = ['R1', 'R2', 'R3'];
    const bars: ChartSeries[] = [
      { id: 'b', name: 'B', unit: 's', color: 'accent-primary', kind: 'bar', points: rows.map(x => [x, 10] as [string, number]) },
    ];
    const groups = { header: '설비', byCategory: new Map(rows.map(r => [r, { group: 'EQ-01', label: 'PM1' }])) };
    setChartTextMeasurer(() => 30);
    const groupedBefore = frameOption(bars, { xType: 'category', horizontal: true, categories: rows, stacked: true, rowGroups: groups });
    setChartTextMeasurer(() => 55);
    const groupedAfter = frameOption(bars, { xType: 'category', horizontal: true, categories: rows, stacked: true, rowGroups: groups });
    expect(setOptionMode(groupedBefore, groupedAfter), 'variant: rowGroups font generation').toEqual({
      replaceMerge: ['tooltip', 'xAxis', 'yAxis', 'toolbox', 'series'],
    });
  });
});

it('enqueues one compatible continuity update without removing the retained series', () => {
  const chart = createChart();
  const first = baseOption({ dataZoom: [], series: [{ id: 's', type: 'bar', data: [{ id: 'a', value: 1 }] }] });
  const next = { ...first, series: [{ id: 's', type: 'bar', data: [{ id: 'a', value: 2 }] }] };
  applyOption(chart, null, first, defaultCtx());
  const apply = vi.spyOn(chart, 'setOption');
  applyOption(chart, { resolved: first, envKey: 'test' }, next, { ...defaultCtx(), markContinuity: true });
  expect(apply).toHaveBeenCalledExactlyOnceWith(next, expect.objectContaining({ lazyUpdate: true }));
});
