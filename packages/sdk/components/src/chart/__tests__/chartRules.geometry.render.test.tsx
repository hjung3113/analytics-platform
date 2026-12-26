// @vitest-environment node
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, HeatmapChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { BAR_STATUS_OUTLINE, CHART_ECHARTS_THEME, CHART_MARKS, columnSlotWidth } from '../chartMarks';
import { buildDonutOption } from '../donutOption';
import { buildHeatmapOption } from '../heatmapOption';
import { histogramData } from '../histogram';
import { paretoData } from '../paretoOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { scatterData } from '../scatterOption';
import { topNData } from '../topNBar';
import { alignedAxisPair, alignedAxisScale, stepAlignedEnds } from '../valueAxisTicks';
import { installTestMeasure, rooted } from './drawnText';

installTestMeasure();
echarts.use([
  BarChart, BoxplotChart, CustomChart, HeatmapChart, LineChart, PieChart, ScatterChart,
  BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent,
  LabelLayout, SVGRenderer,
]);

type Rect = { x: number; y: number; width: number; height: number };
type ZRElement = {
  type: string;
  name?: string;
  anid?: string;
  ignore?: boolean;
  invisible?: boolean;
  silent?: boolean;
  parent?: ZRElement;
  shape?: Record<string, unknown>;
  style?: Record<string, unknown>;
  transform?: number[] | null;
  contain?: (x: number, y: number) => boolean;
  rectHover?: boolean;
  rectContain?: (x: number, y: number) => boolean;
  getBoundingRect: () => Rect & { clone: () => Rect & { applyTransform: (m: number[]) => void } };
};
type AxisModel = {
  axis: {
    getViewLabels: () => { formattedLabel: string; tick: { value: number } }[];
    scale: { getExtent: () => [number, number]; getTicks: () => { value: number }[] };
    dataToCoord: (v: number) => number;
    toGlobalCoord: (v: number) => number;
    getBandWidth?: () => number;
  };
};
type SeriesModel = {
  id: string;
  subType: string;
  getData: () => {
    count: () => number;
    getItemLayout: (index: number) => Record<string, number> | undefined;
    getItemGraphicEl: (index: number) => ZRElement | undefined;
  };
};
type InternalModel = {
  getComponent: (type: string, index?: number) => AxisModel & { coordinateSystem?: { getRect: () => Rect } };
  eachSeries: (fn: (series: SeriesModel) => void) => void;
};

function renderChart(option: EChartsCoreOption, width = 600, height = 300) {
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width, height });
  chart.setOption(rooted(option));
  const svg = chart.renderToSVGString();
  const displayList = chart.getZr().storage.getDisplayList(true) as unknown as ZRElement[];
  const model = (chart as unknown as { getModel: () => InternalModel }).getModel();
  return { chart, svg, displayList, model };
}

function axisTicks(model: InternalModel, type: 'xAxis' | 'yAxis', index = 0) {
  const axis = model.getComponent(type, index).axis;
  return axis.getViewLabels().map(({ formattedLabel, tick }) => ({
    label: formattedLabel,
    value: tick.value,
    coord: axis.toGlobalCoord(axis.dataToCoord(tick.value)),
  }));
}

function engineScaleTicks(model: InternalModel, type: 'xAxis' | 'yAxis', index = 0) {
  const axis = model.getComponent(type, index).axis;
  const extent = axis.scale.getExtent();
  const values = axis.scale.getTicks().map(t => t.value);
  const coords = values.map(v => axis.toGlobalCoord(axis.dataToCoord(v)));
  const steps = values.slice(1).map((v, i) => Number((v - itemAt(values, i)).toPrecision(10)));
  return { extent, values, coords, steps };
}

function visibleTexts(displayList: readonly ZRElement[]): { text: string; x: number; y: number }[] {
  const out: { text: string; x: number; y: number }[] = [];
  for (const el of displayList) {
    if (el.type !== 'tspan' || el.ignore || el.invisible) continue;
    const text = String(el.style?.text ?? '');
    if (!text) continue;
    const box = el.getBoundingRect().clone();
    if (el.transform) box.applyTransform(el.transform);
    out.push({ text, x: box.x + box.width / 2, y: box.y + box.height / 2 });
  }
  return out;
}

function normalizeRect(raw: { x: number; y: number; width: number; height: number }): Rect {
  return {
    x: Math.min(raw.x, raw.x + raw.width),
    y: Math.min(raw.y, raw.y + raw.height),
    width: Math.abs(raw.width),
    height: Math.abs(raw.height),
  };
}

function frameOption(series: ChartSeries[], overrides: BaselineOverrides = {}): EChartsCoreOption {
  const categories = overrides.categories ?? itemAt(series, 0).points.map(([x]) => x);
  const input = baselineInput({
    displayed: series,
    categories,
    palette: resolveChartPalette(series),
    activeCategory: undefined,
    extremes: undefined,
    markLines: undefined,
    rowPitch: undefined,
    valueLabels: undefined,
    totals: undefined,
    lang: 'en',
    ...overrides,
  });
  return buildChartOption(input);
}

describe('C1: one grid and reference names once at their own axis', () => {
  it('aligns Pareto left ticks with right 0..100% ticks on the same heights with round left steps', () => {
    const option = paretoData({
      kind: 'pareto',
      items: [
        { id: 'a', label: 'Alpha', value: 74 },
        { id: 'b', label: 'Beta', value: 41 },
        { id: 'c', label: 'Gamma', value: 23 },
        { id: 'd', label: 'Delta', value: 12 },
      ],
    }, 'en', 'ea').option([], undefined, ['ea']);
    const { chart, model } = renderChart(option, 600, 300);
    try {
      const left = axisTicks(model, 'yAxis', 0);
      const right = axisTicks(model, 'yAxis', 1);
      expect(right.map(t => t.value)).toEqual([0, 20, 40, 60, 80, 100]);
      expect(left.length).toBe(right.length);
      expect(left[0]?.value).toBe(0);
      // Left and right ticks stand at the exact same Y coordinates.
      for (let i = 0; i < right.length; i++) {
        expect(itemAt(left, i).coord).toBeCloseTo(itemAt(right, i).coord, 1);
      }
      // Left axis covers the largest bar (74) and uses equal round steps.
      const step = itemAt(left, 1).value - itemAt(left, 0).value;
      expect(step).toBeGreaterThan(0);
      expect(left.at(-1)!.value).toBeGreaterThanOrEqual(74);
      for (let i = 1; i < left.length; i++) {
        expect(itemAt(left, i).value - itemAt(left, i - 1).value).toBeCloseTo(step, 6);
      }
    } finally { chart.dispose(); }
  });

  it('aligns right value axis ticks with left grid lines in a combined Frame chart', () => {
    const series: ChartSeries[] = [
      { id: 'bars', name: 'Count', color: 'chart-series-1', kind: 'bar', points: [['Q1', 37], ['Q2', 74], ['Q3', 52]] },
      { id: 'rate', name: 'Rate', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['Q1', 12], ['Q2', 31], ['Q3', 19]] },
    ];
    const option = frameOption(series, {
      horizontal: false,
      stacked: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
    });
    const { chart, model } = renderChart(option, 600, 300);
    try {
      const left = axisTicks(model, 'yAxis', 0);
      const right = axisTicks(model, 'yAxis', 1);
      expect(left.length).toBeGreaterThanOrEqual(4);
      expect(right.length).toBe(left.length);
      for (let i = 0; i < left.length; i++) {
        expect(itemAt(right, i).coord).toBeCloseTo(itemAt(left, i).coord, 1);
      }
    } finally { chart.dispose(); }
  });

  it.each([
    { target: 0.8, expectedLabel: '80%', expectedCount: 1, description: 'hides duplicate 80% when right axis tick already writes 80%' },
    { target: 0.75, expectedLabel: '75%', expectedCount: 1, description: 'shows 75% at the right axis when no tick writes 75%' },
  ])('Pareto reference name: $description', ({ target, expectedLabel, expectedCount }) => {
    const projected = paretoData({
      kind: 'pareto',
      cumulativeTarget: target,
      items: [
        { id: 'a', label: 'Alpha', value: 74 },
        { id: 'b', label: 'Beta', value: 41 },
        { id: 'c', label: 'Gamma', value: 23 },
      ],
    }, 'en', 'ea');
    expect(projected.summary).toContain(expectedLabel);
    const { chart, displayList, model } = renderChart(projected.option([], undefined, ['ea']), 600, 300);
    try {
      const texts = visibleTexts(displayList);
      const matches = texts.filter(t => t.text === expectedLabel);
      expect(matches).toHaveLength(expectedCount);
      if (target === 0.75) {
        const grid = model.getComponent('grid').coordinateSystem!.getRect();
        // Stands at the right axis (closer to right edge than left edge).
        expect(itemAt(matches, 0).x).toBeGreaterThan(grid.x + grid.width / 2);
      }
    } finally { chart.dispose(); }
  });

  it('always writes a menu reference label that is not just the tick number', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['Q1', 40], ['Q2', 80]] },
    ];
    const option = frameOption(series, {
      horizontal: false,
      stacked: false,
      referenceMarks: [{ type: 'line', axis: 'y', value: 50, label: 'Target 50' }],
    });
    const { chart, displayList } = renderChart(option, 600, 300);
    try {
      expect(visibleTexts(displayList).some(t => t.text === 'Target 50')).toBe(true);
    } finally { chart.dispose(); }
  });

  it.each([
    {
      name: 'Frame vertical with bounds',
      axisType: 'yAxis' as const,
      option: () => frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['Q1', 12], ['Q2', 24]] }],
        { horizontal: false, stacked: false, bounds: new Map([['Q1', { lower: 5, upper: 32.4 }]]) },
      ),
    },
    {
      name: 'Frame horizontal with reference band',
      axisType: 'xAxis' as const,
      option: () => frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['Q1', 12], ['Q2', 24]] }],
        { horizontal: true, stacked: false, referenceMarks: [{ type: 'band', axis: 'x', from: 10, to: 32.4, label: 'Limit' }] },
      ),
    },
    {
      name: 'Box plot with reference band',
      axisType: 'yAxis' as const,
      option: () => boxPlotData({
        kind: 'boxPlot',
        whisker: 'minMax',
        referenceMarks: [{ type: 'band', axis: 'y', from: 10, to: 32.4, label: 'Limit' }],
        groups: [{ id: 'g1', label: 'G1', stats: { min: 5, q1: 10, median: 15, q3: 20, max: 25 } }],
      }, 'en', 's').option([], undefined, ['s']),
    },
    {
      name: 'Top N with reference band',
      axisType: 'xAxis' as const,
      option: () => topNData({
        kind: 'topNBar',
        items: [{ id: 'a', label: 'A', value: 22, colorToken: 'chart-series-1' }],
        referenceMarks: [{ type: 'band', axis: 'x', from: 10, to: 32.4, label: 'Limit' }],
      }, 'en', 's').option([], undefined, ['s']),
    },
    {
      name: 'Histogram with y reference band',
      axisType: 'yAxis' as const,
      option: () => histogramData({
        kind: 'histogram',
        xLabel: 'Duration',
        xUnit: 's',
        bins: [{ start: 0, end: 10, count: 15 }, { start: 10, end: 20, count: 22 }],
        referenceMarks: [{ type: 'band', axis: 'y', from: 10, to: 32.4, label: 'Limit' }],
      }, 'en').option([]),
    },
  ])('widens $name for a 32.4 limit to end on an even step', ({ axisType, option }) => {
    const { chart, model } = renderChart(option(), 600, 300);
    try {
      const ticks = axisTicks(model, axisType, 0);
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      const step = itemAt(ticks, 1).value - itemAt(ticks, 0).value;
      const last = ticks.at(-1)!.value;
      const prev = ticks.at(-2)!.value;
      expect(last - prev).toBeCloseTo(step, 6);
      expect(last).toBeGreaterThanOrEqual(32.4);
      expect(ticks.map(t => t.label)).not.toContain('32.4');
    } finally { chart.dispose(); }
  });

  it('keeps both grids on scatter and preserves menu-fixed yFit', () => {
    const scatterOpt = scatterData({
      kind: 'scatter',
      xLabel: 'X',
      xUnit: 's',
      yLabel: 'Y',
      points: [{ id: '1', x: 10, y: 20 }, { id: '2', x: 30, y: 40 }],
    }, 'en', 's').option([]);
    const { chart: sc, svg } = renderChart(scatterOpt, 500, 300);
    try {
      // Both horizontal and vertical grid lines exist.
      const lines = [...svg.matchAll(/<path\b[^>]*d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"[^>]*>/g)];
      const horizontal = lines.filter(([, x1, y1, x2, y2]) => Math.abs(Number(y1) - Number(y2)) < 0.5 && Math.abs(Number(x2) - Number(x1)) > 50);
      const vertical = lines.filter(([, x1, y1, x2, y2]) => Math.abs(Number(x1) - Number(x2)) < 0.5 && Math.abs(Number(y2) - Number(y1)) > 50);
      expect(horizontal.length).toBeGreaterThan(0);
      expect(vertical.length).toBeGreaterThan(0);
    } finally { sc.dispose(); }

    // Fitted yFit axis wins over 0-based dual-axis alignment.
    const fittedOpt = frameOption(
      [
        { id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['Q1', 102], ['Q2', 108]] },
        { id: 'b', name: 'B', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['Q1', 10], ['Q2', 20]] },
      ],
      { horizontal: false, stacked: false, yFit: true, rightAxis: { unit: '%', valueFormat: String } },
    );
    const { chart: fc, model: fm } = renderChart(fittedOpt, 500, 300);
    try {
      expect(fm.getComponent('yAxis', 0).axis.scale.getExtent()[0]).toBeGreaterThan(50);
    } finally { fc.dispose(); }
  });

  describe('F1: aligned scales keep empty room small on Pareto and dual-axis charts', () => {
    it.each([
      { maxBar: 337.5, expectedTicks: [0, 80, 160, 240, 320, 400], label: '337.5 -> 0..400 by 80' },
      { maxBar: 1024, expectedTicks: [0, 250, 500, 750, 1000, 1250], label: '1024 -> 0..1250 by 250' },
      { maxBar: 3, expectedTicks: [0, 1, 2, 3, 4, 5], label: 'whole-number count 3 never uses step < 1' },
      { maxBar: 12, expectedTicks: [0, 3, 6, 9, 12, 15], label: 'whole-number count 12 uses integer step 3' },
    ])('Pareto left axis ($label) aligns 5 even steps with right 0..100% at high and low plots', ({ maxBar, expectedTicks }) => {
      const option = paretoData({
        kind: 'pareto',
        items: [
          { id: 'a', label: 'Alpha', value: maxBar },
          { id: 'b', label: 'Beta', value: Number.isInteger(maxBar) ? Math.max(1, Math.floor(maxBar / 2)) : maxBar / 2 },
        ],
      }, 'en', 'ea').option([], undefined, ['ea']);
      for (const height of [320, 180]) {
        const { chart, model } = renderChart(option, 600, height);
        try {
          const left = engineScaleTicks(model, 'yAxis', 0);
          const right = engineScaleTicks(model, 'yAxis', 1);
          expect(right.values).toEqual([0, 20, 40, 60, 80, 100]);
          expect(left.values).toEqual(expectedTicks);
          expect(left.extent[1]).toBe(left.values.at(-1));
          expect(left.extent[1]).toBeGreaterThanOrEqual(maxBar);
          for (let i = 0; i < right.coords.length; i++) {
            expect(itemAt(left.coords, i)).toBeCloseTo(itemAt(right.coords, i), 1);
          }
        } finally { chart.dispose(); }
      }
    });

    it.each([
      { name: '32 with 5.6 (both <= 20% empty)', leftPts: [10, 32], rightPts: [2.1, 5.6], maxEmpty: 0.2 },
      { name: '337.5 with 1024', leftPts: [100, 337.5], rightPts: [400, 1024], maxEmpty: 0.25 },
      { name: 'whole-number counts 3 with 5.6', leftPts: [1, 3], rightPts: [2.1, 5.6], leftInteger: true, maxEmpty: 0.45 },
      { name: 'both axes negative', leftPts: [-15, 32], rightPts: [-2.5, 5.6], maxEmpty: 0.35 },
      { name: 'left negative, right non-negative', leftPts: [-15, 32], rightPts: [1.2, 5.6], maxEmpty: 0.35 },
    ])('dual value axes align grid lines with even steps and zero tick ($name)', ({ leftPts, rightPts, leftInteger, maxEmpty }) => {
      const series: ChartSeries[] = [
        { id: 'bars', name: 'Left', color: 'chart-series-1', kind: 'bar', points: [['Q1', itemAt(leftPts, 0)], ['Q2', itemAt(leftPts, 1)]] },
        { id: 'line', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['Q1', itemAt(rightPts, 0)], ['Q2', itemAt(rightPts, 1)]] },
      ];
      const option = frameOption(series, {
        horizontal: false,
        stacked: false,
        rightAxis: { unit: '%', valueFormat: String },
      });
      for (const height of [320, 180]) {
        const { chart, model } = renderChart(option, 600, height);
        try {
          const left = engineScaleTicks(model, 'yAxis', 0);
          const right = engineScaleTicks(model, 'yAxis', 1);
          expect(left.values.length).toBe(right.values.length);
          expect(left.steps.length).toBeGreaterThanOrEqual(4);
          expect(left.steps.length).toBeLessThanOrEqual(7);
          expect(new Set(left.steps).size).toBe(1);
          expect(new Set(right.steps).size).toBe(1);
          expect(left.values).toContain(0);
          expect(right.values).toContain(0);
          expect(left.extent[0]).toBe(left.values[0]);
          expect(left.extent[1]).toBe(left.values.at(-1));
          expect(right.extent[0]).toBe(right.values[0]);
          expect(right.extent[1]).toBe(right.values.at(-1));
          for (const v of leftPts) {
            expect(v).toBeGreaterThanOrEqual(left.extent[0]);
            expect(v).toBeLessThanOrEqual(left.extent[1]);
          }
          for (const v of rightPts) {
            expect(v).toBeGreaterThanOrEqual(right.extent[0]);
            expect(v).toBeLessThanOrEqual(right.extent[1]);
          }
          if (leftInteger) expect(itemAt(left.steps, 0)).toBeGreaterThanOrEqual(1);
          const leftDataSpan = Math.max(0, ...leftPts) - Math.min(0, ...leftPts);
          const rightDataSpan = Math.max(0, ...rightPts) - Math.min(0, ...rightPts);
          const leftEmpty = (left.extent[1] - left.extent[0] - leftDataSpan) / (left.extent[1] - left.extent[0]);
          const rightEmpty = (right.extent[1] - right.extent[0] - rightDataSpan) / (right.extent[1] - right.extent[0]);
          expect(Math.max(leftEmpty, rightEmpty)).toBeLessThanOrEqual(maxEmpty + 1e-9);
          for (let i = 0; i < left.coords.length; i++) {
            expect(itemAt(left.coords, i)).toBeCloseTo(itemAt(right.coords, i), 1);
          }
        } finally { chart.dispose(); }
      }
    });
  });

  describe('F2: widened axis ends on an even engine step', () => {
    const probeValues = [
      3, 6, 7, 9, 11, 12, 13, 14, 16, 17, 18, 22, 23, 32.4, 37, 48, 61, 0.12, 1.2, 120, 1800,
      337.5, 1024,
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(d => [Number((d * 0.01).toPrecision(6)), d, d * 100]),
    ];

    it.each(probeValues)('Frame with limit %d draws even engine ticks ending at the axis end with <= 25% empty room', high => {
      const option = frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['Q1', high * 0.5], ['Q2', high * 0.8]] }],
        { horizontal: false, stacked: false, referenceMarks: [{ type: 'band', axis: 'y', from: 0, to: high, label: 'Limit' }] },
      );
      for (const height of [320, 180]) {
        const { chart, model } = renderChart(option, 600, height);
        try {
          const ticks = engineScaleTicks(model, 'yAxis', 0);
          expect(ticks.steps.length).toBeGreaterThanOrEqual(2);
          expect(new Set(ticks.steps).size).toBe(1);
          expect(ticks.values[0]).toBe(ticks.extent[0]);
          expect(ticks.values.at(-1)).toBe(ticks.extent[1]);
          expect(ticks.extent[1]).toBeGreaterThanOrEqual(high);
          const emptyShare = (ticks.extent[1] - high) / (ticks.extent[1] - ticks.extent[0]);
          expect(emptyShare).toBeLessThanOrEqual(0.25 + 1e-9);
        } finally { chart.dispose(); }
      }
    });

    it.each([
      { low: -11, high: 13 },
      { low: -32.4, high: 12 },
      { low: -120, high: -13 },
    ])('Frame with negative range [$low, $high] draws even engine ticks ending at both ends', ({ low, high }) => {
      const option = frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['Q1', low], ['Q2', high]] }],
        { horizontal: false, stacked: false, referenceMarks: [{ type: 'band', axis: 'y', from: low, to: high, label: 'Limit' }] },
      );
      const { chart, model } = renderChart(option, 600, 320);
      try {
        const ticks = engineScaleTicks(model, 'yAxis', 0);
        expect(new Set(ticks.steps).size).toBe(1);
        expect(ticks.values[0]).toBe(ticks.extent[0]);
        expect(ticks.values.at(-1)).toBe(ticks.extent[1]);
        expect(ticks.extent[0]).toBeLessThanOrEqual(low);
        expect(ticks.extent[1]).toBeGreaterThanOrEqual(high);
      } finally { chart.dispose(); }
    });

    it('keeps ticks even on a zoomed Frame whose visible extent changes', () => {
      const option = frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['Q1', 120], ['Q2', 11], ['Q3', 13], ['Q4', 9]] }],
        { horizontal: false, stacked: false, zoom: [25, 100], referenceMarks: [{ type: 'band', axis: 'y', from: 0, to: 11, label: 'Limit' }] },
      );
      const { chart, model } = renderChart(option, 600, 320);
      try {
        const ticks = engineScaleTicks(model, 'yAxis', 0);
        expect(new Set(ticks.steps).size).toBe(1);
        expect(ticks.values.at(-1)).toBe(ticks.extent[1]);
        expect(ticks.extent[1]).toBeGreaterThanOrEqual(13);
      } finally { chart.dispose(); }
    });

    it('keeps histogram count ticks even (>= 1) and does not widen histogram x axis by a whole step', () => {
      const option = histogramData({
        kind: 'histogram',
        xLabel: 'Duration',
        xUnit: 's',
        bins: [{ start: 0, end: 1, count: 5 }, { start: 1, end: 2, count: 11 }],
        referenceMarks: [
          { type: 'band', axis: 'y', from: 0, to: 13, label: 'Cap' },
          { type: 'line', axis: 'x', value: 4.737499999999999, label: 'Spec' },
        ],
      }, 'en').option([]);
      const { chart, model } = renderChart(option, 600, 320);
      try {
        const yTicks = engineScaleTicks(model, 'yAxis', 0);
        expect(new Set(yTicks.steps).size).toBe(1);
        expect(itemAt(yTicks.steps, 0)).toBeGreaterThanOrEqual(1);
        expect(yTicks.values.at(-1)).toBe(yTicks.extent[1]);
        expect(yTicks.extent[1]).toBeGreaterThanOrEqual(13);
        const xExtent = model.getComponent('xAxis', 0).axis.scale.getExtent();
        // Rounded outwards as #4448 (4.74), NOT widened by a whole step to 5 or 6.
        expect(xExtent[0]).toBe(0);
        expect(xExtent[1]).toBeCloseTo(4.74, 4);
      } finally { chart.dispose(); }
    });
  });
});

describe('C2: width is a share of the slot with direction caps', () => {
  it.each([
    {
      kind: 'Frame upright columns',
      option: (count: number) => frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: Array.from({ length: count }, (_, i) => [`C${i}`, 10 + i * 5]) }],
        { horizontal: false, stacked: false },
      ),
      readWidth: (model: InternalModel) => {
        let w = 0;
        model.eachSeries(s => { if (s.subType === 'bar') w = Math.abs(s.getData().getItemLayout(0)?.width ?? 0); });
        return w;
      },
    },
    {
      kind: 'Pareto columns',
      option: (count: number) => paretoData({
        kind: 'pareto',
        items: Array.from({ length: count }, (_, i) => ({ id: `i${i}`, label: `I${i}`, value: 100 - i * 10 })),
      }, 'en', 'ea').option([], undefined, ['ea']),
      readWidth: (model: InternalModel) => {
        let w = 0;
        model.eachSeries(s => { if (s.subType === 'bar') w = Math.abs(s.getData().getItemLayout(0)?.width ?? 0); });
        return w;
      },
    },
    {
      kind: 'Box plot boxes',
      option: (count: number) => boxPlotData({
        kind: 'boxPlot',
        whisker: 'minMax',
        groups: Array.from({ length: count }, (_, i) => ({
          id: `g${i}`, label: `G${i}`, stats: { min: 10, q1: 20, median: 30, q3: 40, max: 50 },
        })),
      }, 'en', 's').option([], undefined, ['s']),
      readWidth: (model: InternalModel) => {
        let w = 0;
        model.eachSeries(s => {
          if (s.subType !== 'boxplot') return;
          const el = s.getData().getItemGraphicEl(0);
          if (el) w = el.getBoundingRect().width - Number(el.style?.lineWidth ?? 0);
        });
        return w;
      },
    },
  ])('$kind take up to 65% of slot and cap at 64px', ({ option, readWidth }) => {
    // Wide slots (2 items in 680px): 65% of slot > 64px -> capped at 64px.
    const wide = renderChart(option(2), 680, 300);
    try {
      const width = readWidth(wide.model);
      expect(width).toBeCloseTo(64, 0);
    } finally { wide.chart.dispose(); }

    // Narrow slots (8 items in 340px): 65% of slot < 64px -> follows slot (~65%).
    const narrow = renderChart(option(8), 340, 300);
    try {
      const slot = narrow.model.getComponent('xAxis', 0).axis.getBandWidth!();
      const width = readWidth(narrow.model);
      expect(width).toBeCloseTo(slot * 0.65, 0);
      expect(width).toBeLessThan(64);
    } finally { narrow.chart.dispose(); }
  });

  it('scales box plot median line to match the box width at both 340px and 680px', () => {
    const opt = boxPlotData({
      kind: 'boxPlot',
      whisker: 'minMax',
      groups: [
        { id: 'a', label: 'A', stats: { min: 10, q1: 20, median: 30, q3: 40, max: 50 } },
        { id: 'b', label: 'B', stats: { min: 15, q1: 25, median: 35, q3: 45, max: 55 } },
      ],
    }, 'en', 's').option([], undefined, ['s']);
    for (const width of [340, 680]) {
      const { chart, model } = renderChart(opt, width, 300);
      try {
        let boxW = 0;
        let medianW = 0;
        let idx = 0;
        model.eachSeries(s => {
          const el = s.getData().getItemGraphicEl(0);
          if (idx === 0 && el) boxW = el.getBoundingRect().width - Number(el.style?.lineWidth ?? 0);
          if (idx === 2 && el) medianW = el.getBoundingRect().width;
          idx += 1;
        });
        expect(boxW).toBeGreaterThan(24);
        expect(medianW).toBeCloseTo(boxW, 0);
      } finally { chart.dispose(); }
    }
  });

  it.each([
    {
      kind: 'Horizontal Frame bars',
      option: () => frameOption(
        [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['R1', 50], ['R2', 30]] }],
        { horizontal: true, stacked: false },
      ),
    },
    {
      kind: 'Top N bars',
      option: () => topNData({
        kind: 'topNBar',
        items: [
          { id: 'a', label: 'R1', value: 50, colorToken: 'chart-series-1' },
          { id: 'b', label: 'R2', value: 30, colorToken: 'chart-series-1' },
        ],
      }, 'en', 's').option([], undefined, ['s']),
    },
  ])('$kind keep the 40px cap', ({ option }) => {
    const { chart, model } = renderChart(option(), 600, 300);
    try {
      let h = 0;
      model.eachSeries(s => { if (s.subType === 'bar') h = Math.abs(s.getData().getItemLayout(0)?.height ?? 0); });
      expect(h).toBeCloseTo(40, 0);
    } finally { chart.dispose(); }
  });

  it('keeps engine theme default at 40px for consumer-written bar options', () => {
    const { chart, model } = renderChart({
      xAxis: { type: 'category', data: ['A', 'B'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [10, 20] }],
    }, 680, 300);
    try {
      let w = 0;
      model.eachSeries(s => { if (s.subType === 'bar') w = Math.abs(s.getData().getItemLayout(0)?.width ?? 0); });
      expect(w).toBeCloseTo(40, 0);
    } finally { chart.dispose(); }
  });

  it('aligns status ring width with 64px upright Frame columns', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 50], ['C2', 30]] },
    ];
    const option = frameOption(series, {
      horizontal: false,
      stacked: false,
      pointStatus: p => p.x === 'C1' ? { tone: 'danger', label: 'Fail' } : undefined,
    });
    const { chart, model, displayList } = renderChart(option, 680, 300);
    try {
      let barBox: Rect | undefined;
      model.eachSeries(s => {
        if (s.subType === 'bar') {
          const raw = s.getData().getItemLayout(0);
          if (raw) barBox = normalizeRect(raw as Rect);
        }
      });
      const outlines = displayList.filter(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      expect(outlines.length).toBeGreaterThan(0);
      const outer = outlines.at(-1)!;
      const lw = Number(outer.style?.lineWidth ?? 0);
      const shape = outer.shape as Rect;
      expect(barBox!.width).toBeCloseTo(64, 0);
      expect(shape.width + lw).toBeCloseTo(barBox!.width, 1);
    } finally { chart.dispose(); }
  });
});

function dispatchClickAt(chart: echarts.ECharts, x: number, y: number) {
  const zr = (chart as unknown as {
    getZr: () => {
      handler: {
        findHover: (px: number, py: number) => { target?: unknown; topTarget?: unknown };
        dispatchToElement: (targetInfo: { target?: unknown; topTarget?: unknown }, eventName: string, event: object) => void;
      };
    };
  }).getZr();
  const hit = zr.handler.findHover(x, y);
  zr.handler.dispatchToElement(hit, 'click', { offsetX: x, offsetY: y, zrX: x, zrY: y, event: {} });
}

type SeamShape = { rects?: number[]; quads?: number[] };
function seamRectsOf(displayList: readonly ZRElement[]): Rect[] {
  const seam = displayList.find(el => el.name === '__sdkPieceGap' && !el.ignore);
  const raw = (seam?.shape as SeamShape | undefined)?.rects ?? [];
  const out: Rect[] = [];
  for (let i = 0; i < raw.length; i += 4) out.push({ x: raw[i]!, y: raw[i + 1]!, width: raw[i + 2]!, height: raw[i + 3]! });
  return out;
}
function seamQuadsOf(displayList: readonly ZRElement[]): number[][] {
  const seam = displayList.find(el => el.name === '__sdkPieceGap' && !el.ignore);
  const raw = (seam?.shape as SeamShape | undefined)?.quads ?? [];
  const out: number[][] = [];
  for (let i = 0; i < raw.length; i += 8) out.push(raw.slice(i, i + 8));
  return out;
}

describe('C3: one thin 1px gap between touching pieces', () => {
  it.each([
    { name: 'stacked columns (category)', horizontal: false, xType: 'category' as const, percent: false, values: [[40], [40]] },
    { name: 'stacked rows (category)', horizontal: true, xType: 'category' as const, percent: false, values: [[40], [40]] },
    { name: '100% stacked columns', horizontal: false, xType: 'category' as const, percent: true, values: [[50], [50]] },
    { name: '100% stacked rows', horizontal: true, xType: 'category' as const, percent: true, values: [[50], [50]] },
    { name: 'negative stacked columns', horizontal: false, xType: 'category' as const, percent: false, values: [[-40], [-40]] },
    { name: 'negative stacked rows', horizontal: true, xType: 'category' as const, percent: false, values: [[-40], [-40]] },
    { name: 'stacked columns (time axis)', horizontal: false, xType: 'time' as const, percent: false, values: [[40, 20], [40, 20]] },
  ])('paints a 1px seam at the foot of the farther piece for $name while keeping engine geometry and clicks', ({ horizontal, xType, percent, values }) => {
    const xs = xType === 'time' ? ['2026-11-16T00:00:00', '2026-11-16T01:00:00'] : ['C1'];
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: xs.map((x, i) => [x, itemAt(itemAt(values, 0), i)]) },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: xs.map((x, i) => [x, itemAt(itemAt(values, 1), i)]) },
    ];
    const option = frameOption(series, { horizontal, xType, stacked: true, explicitStack: xType === 'time', percent });
    const { chart, model, displayList } = renderChart(option, 600, 300);
    try {
      const bars: { box: Rect; el: ZRElement }[] = [];
      model.eachSeries(s => {
        if (s.subType !== 'bar') return;
        const raw = s.getData().getItemLayout(0);
        const el = s.getData().getItemGraphicEl(0);
        if (raw && el) bars.push({ box: normalizeRect(raw as Rect), el });
      });
      expect(bars).toHaveLength(2);
      const first = itemAt(bars, 0);
      const second = itemAt(bars, 1);
      const valAxis = model.getComponent(horizontal ? 'xAxis' : 'yAxis', 0).axis;
      const baseCoord = valAxis.toGlobalCoord(valAxis.dataToCoord(0));
      const totalVal = itemAt(itemAt(values, 0), 0) + itemAt(itemAt(values, 1), 0);
      const totalCoord = valAxis.toGlobalCoord(valAxis.dataToCoord(totalVal));
      const positive = totalVal > 0;
      const seams = seamRectsOf(displayList);
      expect(seams.length).toBeGreaterThanOrEqual(1);
      const seam = itemAt(seams, 0);
      const clicked: (string | undefined)[] = [];
      chart.on('click', params => { clicked.push(params.seriesId); });
      if (horizontal) {
        if (positive) {
          expect(first.box.x).toBeCloseTo(baseCoord, 1);
          expect(second.box.x + second.box.width).toBeCloseTo(totalCoord, 1);
          expect(second.box.x - (first.box.x + first.box.width)).toBeCloseTo(0, 1);
          expect(seam.width).toBeCloseTo(1, 1);
          expect(seam.x).toBeCloseTo(second.box.x, 1);
          dispatchClickAt(chart, seam.x + 0.5, seam.y + seam.height / 2);
        } else {
          expect(first.box.x + first.box.width).toBeCloseTo(baseCoord, 1);
          expect(second.box.x).toBeCloseTo(totalCoord, 1);
          expect(first.box.x - (second.box.x + second.box.width)).toBeCloseTo(0, 1);
          expect(seam.width).toBeCloseTo(1, 1);
          expect(seam.x + seam.width).toBeCloseTo(second.box.x + second.box.width, 1);
          dispatchClickAt(chart, seam.x + 0.5, seam.y + seam.height / 2);
        }
      } else {
        if (positive) {
          expect(first.box.y + first.box.height).toBeCloseTo(baseCoord, 1);
          expect(second.box.y).toBeCloseTo(totalCoord, 1);
          expect(first.box.y - (second.box.y + second.box.height)).toBeCloseTo(0, 1);
          expect(seam.height).toBeCloseTo(1, 1);
          expect(seam.y + seam.height).toBeCloseTo(second.box.y + second.box.height, 1);
          dispatchClickAt(chart, seam.x + seam.width / 2, seam.y + 0.5);
        } else {
          expect(first.box.y).toBeCloseTo(baseCoord, 1);
          expect(second.box.y + second.box.height).toBeCloseTo(totalCoord, 1);
          expect(second.box.y - (first.box.y + first.box.height)).toBeCloseTo(0, 1);
          expect(seam.height).toBeCloseTo(1, 1);
          expect(seam.y).toBeCloseTo(second.box.y, 1);
          dispatchClickAt(chart, seam.x + seam.width / 2, seam.y + 0.5);
        }
      }
      expect(clicked).toEqual(['b']);
    } finally { chart.dispose(); }
  });

  it('paints no seam on a stacked piece thinner than 6px and keeps status ring whole above the seam', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 50], ['C2', 100]] },
      { id: 'b', name: 'B', color: 'chart-status-warn', kind: 'bar', points: [['C1', 50], ['C2', 1]] },
    ];
    const option = frameOption(series, {
      horizontal: false,
      stacked: true,
      pointStatus: p => p.seriesId === 'b' ? { tone: 'warning', label: 'Warn' } : undefined,
      selectedPointKeys: [JSON.stringify(['b', 'C1'])],
    });
    const { chart, model, displayList } = renderChart(option, 600, 300);
    try {
      const seriesB: Rect[] = [];
      model.eachSeries(s => {
        if (s.id === 'b') {
          seriesB.push(normalizeRect(s.getData().getItemLayout(0) as Rect));
          seriesB.push(normalizeRect(s.getData().getItemLayout(1) as Rect));
        }
      });
      // C2 is thin (< 6px), so only C1 gets a seam rect (1 seam total).
      expect(itemAt(seriesB, 1).height).toBeLessThan(6);
      expect(seamRectsOf(displayList)).toHaveLength(1);

      // Status ring on C1's B shares the engine rectangle and is drawn above the seam path.
      const b0 = itemAt(seriesB, 0);
      const seamEl = displayList.find(el => el.name === '__sdkPieceGap' && !el.ignore);
      const statusStrokes = displayList.filter(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      const ringForB0 = statusStrokes.filter(el => {
        const s = el.shape as Rect | undefined;
        return s && Math.abs(s.x - b0.x) < 5;
      }).at(-1);
      expect(ringForB0).toBeDefined();
      expect(displayList.indexOf(ringForB0!)).toBeGreaterThan(displayList.indexOf(seamEl!));
      const lw = Number(ringForB0!.style?.lineWidth ?? 0);
      const shape = ringForB0!.shape as Rect;
      expect(shape.y + shape.height + lw / 2).toBeCloseTo(b0.y + b0.height, 1);
      expect(shape.y - lw / 2).toBeCloseTo(b0.y, 1);
    } finally { chart.dispose(); }
  });

  it('paints a 1px seam across a null/0 middle series and omits seams on startAlign lanes even with narrow spacers', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 40]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', null]] },
      { id: 'c', name: 'C', color: 'chart-series-3', kind: 'bar', points: [['C1', 40]] },
    ];
    const opt = frameOption(series, { horizontal: false, stacked: true });
    const { chart, displayList } = renderChart(opt, 600, 300);
    try {
      expect(seamRectsOf(displayList)).toHaveLength(1);
    } finally { chart.dispose(); }

    // startAlign lanes stand apart -> no seam even when a spacer is narrower than 0.5px.
    const laneSeries: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['R1', 49.99], ['R2', 50]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['R1', 30], ['R2', 30]] },
    ];
    const laneOpt = frameOption(laneSeries, { horizontal: true, stacked: true, startAlign: true });
    const { chart: lc, displayList: ldl } = renderChart(laneOpt, 600, 260);
    try {
      expect(seamRectsOf(ldl)).toHaveLength(0);
    } finally { lc.dispose(); }
  });

  it('paints 1px radial seams between donut slices, skips thin slices (<6px rim), uses square corners, and keeps seams clickable', () => {
    const opt = buildDonutOption({
      rows: [
        { key: 'a', label: 'A', value: 60, color: 'chart-series-1' },
        { key: 'b', label: 'B', value: 39.5, color: 'chart-series-2' },
        { key: 'c', label: 'C', value: 0.5, color: 'chart-series-3' },
      ],
      activeSet: new Set(),
      valueText: String,
      share: () => '',
    });
    const { chart, model, displayList } = renderChart(opt, 400, 300);
    try {
      const layouts: { startAngle: number; endAngle: number; r: number; r0: number; cx: number; cy: number; clockwise: boolean }[] = [];
      const els: ZRElement[] = [];
      model.eachSeries(s => {
        if (s.subType !== 'pie') return;
        const data = s.getData();
        for (let i = 0; i < data.count(); i++) {
          layouts.push(data.getItemLayout(i) as unknown as typeof layouts[number]);
          els.push(data.getItemGraphicEl(i)!);
        }
      });
      expect(layouts).toHaveLength(3);
      const [s0, s1, s2] = layouts as [typeof layouts[0], typeof layouts[0], typeof layouts[0]];
      const cr = els[0]?.shape?.cornerRadius;
      const radii = Array.isArray(cr) ? cr : [Number(cr ?? 0)];
      expect(radii.every(r => r === 0)).toBe(true);
      // s2 is 0.5% -> outer arc < 6px -> both seams touching s2 are skipped (#4560 G3), so 1 radial quad (between s0 and s1) is painted.
      expect(Math.abs(s2.endAngle - s2.startAngle) * s2.r).toBeLessThan(6);
      expect(seamQuadsOf(displayList)).toHaveLength(1);
      // Dispatched click on the radial edge between s0 and s1 hits a slice.
      const clicked: number[] = [];
      chart.on('click', params => { clicked.push(params.dataIndex); });
      const midR = (s1.r0 + s1.r) / 2;
      dispatchClickAt(chart, s1.cx + Math.cos(s1.startAngle) * midR, s1.cy + Math.sin(s1.startAngle) * midR);
      expect(clicked).toHaveLength(1);
    } finally { chart.dispose(); }
  });

  it('paints 1px seams between touching histogram bins, skips thin bins (<6px), keeps square corners, and keeps seams clickable', () => {
    const opt = histogramData({
      kind: 'histogram',
      xLabel: 'Time',
      xUnit: 's',
      bins: [
        { start: 0, end: 10, count: 10 },
        { start: 10, end: 20, count: 15 },
        { start: 20, end: 20.1, count: 8 }, // very thin (< 6px)
        { start: 30, end: 40, count: 12 }, // non-contiguous (gap already exists)
      ],
    }, 'en').option([]);
    const { chart, model, displayList } = renderChart(opt, 600, 300);
    try {
      const rects: { box: Rect; el: ZRElement }[] = [];
      model.eachSeries(s => {
        if (s.subType !== 'custom') return;
        const data = s.getData();
        for (let i = 0; i < data.count(); i++) {
          const el = data.getItemGraphicEl(i);
          if (el) rects.push({ box: el.getBoundingRect(), el });
        }
      });
      expect(rects).toHaveLength(4);
      const [b0, b1, b2, b3] = rects as [typeof rects[0], typeof rects[0], typeof rects[0], typeof rects[0]];
      // Engine geometry is untouched: b0 and b1 touch, b2 < 6px, b3 separated. Only b1 gets a 1px painted seam.
      expect(b1.box.x - (b0.box.x + b0.box.width)).toBeCloseTo(0, 1);
      expect(b2.box.width).toBeLessThan(6);
      expect(b3.box.width).toBeCloseTo(b0.box.width, 1);
      expect(b0.el.shape?.r).toBeUndefined();
      const seams = seamRectsOf(displayList);
      expect(seams).toHaveLength(1);
      expect(itemAt(seams, 0).x).toBeCloseTo(b1.box.x, 1);
      expect(itemAt(seams, 0).width).toBeCloseTo(1, 1);
      // Dispatched click on the seam hits bin 1.
      const clicked: number[] = [];
      chart.on('click', params => { clicked.push(params.dataIndex); });
      dispatchClickAt(chart, b1.box.x + 0.5, b1.box.y + b1.box.height / 2);
      expect(clicked).toEqual([1]);
    } finally { chart.dispose(); }
  });
});

describe('M1: 0, tiny, null and no-record bar marks', () => {
  const barSeries = (id: string, pts: readonly (readonly [string, number | null])[], more: Partial<ChartSeries> = {}): ChartSeries => ({
    id, name: id.toUpperCase(), color: id === 'a' ? 'chart-series-1' : 'chart-series-2', kind: 'bar', points: pts.map(([x, y]) => [x, y]), ...more,
  });
  const barRects = (model: InternalModel) => {
    const out: { seriesId: string; index: number; rect: Rect; el: ZRElement }[] = [];
    model.eachSeries(s => {
      if (s.subType !== 'bar' || s.id.startsWith('__spacer')) return;
      const data = s.getData();
      for (let i = 0; i < data.count(); i++) {
        const raw = data.getItemLayout(i) as { x: number; y: number; width: number; height: number } | undefined;
        const el = data.getItemGraphicEl(i);
        if (raw && el && !el.ignore) out.push({ seriesId: s.id, index: i, rect: normalizeRect(raw), el });
      }
    });
    return out;
  };
  const slotMarkEls = (model: InternalModel) => {
    const out: { kind: string; rect: Rect; style: Record<string, unknown>; silent: boolean }[] = [];
    model.eachSeries(s => {
      if (s.subType !== 'custom' || !s.id.startsWith('__slotMarks')) return;
      const data = s.getData();
      for (let i = 0; i < data.count(); i++) {
        const el = data.getItemGraphicEl(i) as (ZRElement & { silent?: boolean; extra?: { slotKind?: string } }) | undefined;
        if (!el || el.ignore) continue;
        const shape = el.shape as { x: number; y: number; width: number; height: number } | undefined;
        if (shape) out.push({ kind: String(el.extra?.slotKind ?? ''), rect: normalizeRect(shape), style: el.style ?? {}, silent: Boolean(el.silent) });
      }
    });
    return out;
  };

  it.each([false, true])('single bar (horizontal=%s): 0 draws 2px line, tiny draws 2px, null draws dashed box (silent), none/not-applicable draw nothing', horizontal => {
    const opt = frameOption([
      barSeries('a', [['Zero', 0], ['Tiny', 0.01], ['Null', null], ['None', null], ['NA', null], ['Big', 1000]], {
        noRecord: new Set(['None']),
        notApplicable: new Set(['NA']),
      }),
    ], { horizontal, stacked: false });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      const bars = barRects(model);
      const zero = bars.find(b => b.index === 0);
      const tiny = bars.find(b => b.index === 1);
      expect(zero, '0 bar is drawn').toBeDefined();
      expect(tiny, 'tiny bar is drawn').toBeDefined();
      const zeroLen = horizontal ? zero!.rect.width : zero!.rect.height;
      const tinyLen = horizontal ? tiny!.rect.width : tiny!.rect.height;
      expect(zeroLen).toBeCloseTo(2, 1);
      expect(tinyLen).toBeCloseTo(2, 1);
      // Null draws exactly one silent dashed box (<= 14px along value); None and NA draw nothing.
      const marks = slotMarkEls(model);
      expect(marks).toHaveLength(1);
      expect(marks[0]!.kind).toBe('null');
      expect(marks[0]!.silent).toBe(true);
      expect(marks[0]!.style.fill).toBe('none');
      expect(Array.isArray(marks[0]!.style.lineDash)).toBe(true);
      const boxLen = horizontal ? marks[0]!.rect.width : marks[0]!.rect.height;
      expect(boxLen).toBeGreaterThan(0);
      expect(boxLen).toBeLessThanOrEqual(14);
    } finally { chart.dispose(); }
  });

  it.each([false, true])('stacked bars (horizontal=%s): all-0 gets neutral 2px line, all-null gets 1 dashed box, all-none gets nothing, mixed gets no slot mark', horizontal => {
    const opt = frameOption([
      barSeries('a', [['AllZero', 0], ['AllNull', null], ['AllNone', null], ['Mixed', 50]], { noRecord: new Set(['AllNone']) }),
      barSeries('b', [['AllZero', 0], ['AllNull', null], ['AllNone', null], ['Mixed', null]], { noRecord: new Set(['AllNone']) }),
    ], { horizontal, stacked: true });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      const marks = slotMarkEls(model);
      expect(marks.map(m => m.kind).sort()).toEqual(['null', 'zero']);
      const zeroMark = marks.find(m => m.kind === 'zero')!;
      const zeroLen = horizontal ? zeroMark.rect.width : zeroMark.rect.height;
      expect(zeroLen).toBeCloseTo(2, 1);
      const nullMark = marks.find(m => m.kind === 'null')!;
      expect(nullMark.silent).toBe(true);
      expect(nullMark.style.fill).toBe('none');
    } finally { chart.dispose(); }
  });

  it.each([false, true])('grouped bars (horizontal=%s): 0 and tiny draw 2px in series slot, null draws dashed box, none draws nothing', horizontal => {
    const opt = frameOption([
      barSeries('a', [['A', 0], ['B', 0.01], ['C', null], ['D', 100]]),
      barSeries('b', [['A', 100], ['B', null], ['C', null], ['D', 50]], { noRecord: new Set(['C']) }),
    ], { horizontal, stacked: false });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      const bars = barRects(model);
      const a0 = bars.find(b => b.seriesId === 'a' && b.index === 0)!;
      const a1 = bars.find(b => b.seriesId === 'a' && b.index === 1)!;
      expect(horizontal ? a0.rect.width : a0.rect.height).toBeCloseTo(2, 1);
      expect(horizontal ? a1.rect.width : a1.rect.height).toBeCloseTo(2, 1);
      const marks = slotMarkEls(model);
      // a@C is null, b@B is null; b@C is noRecord (nothing).
      expect(marks).toHaveLength(2);
      expect(marks.every(m => m.kind === 'null' && m.silent)).toBe(true);
    } finally { chart.dispose(); }
  });

  it.each([false, true])('percent stacked bars (horizontal=%s): all-0 raw draws neutral 2px line, all-null draws dashed box, non-zero no-share draws nothing', horizontal => {
    const raw = [
      barSeries('a', [['AllZero', 0], ['AllNull', null], ['NoShare', 5], ['Normal', 50]]),
      barSeries('b', [['AllZero', 0], ['AllNull', null], ['NoShare', -5], ['Normal', 50]]),
    ];
    const plotted = [
      barSeries('a', [['AllZero', null], ['AllNull', null], ['NoShare', null], ['Normal', 50]]),
      barSeries('b', [['AllZero', null], ['AllNull', null], ['NoShare', null], ['Normal', 50]]),
    ];
    const opt = frameOption(plotted, { rawDisplayed: raw, horizontal, stacked: true, percent: true });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      const marks = slotMarkEls(model);
      expect(marks.map(m => m.kind).sort()).toEqual(['null', 'zero']);
    } finally { chart.dispose(); }
  });

  it('startAlign lanes draw a 2px line for 0 bars at the lane start', () => {
    const opt = frameOption([
      barSeries('a', [['R0', 10], ['R1', 0]]),
      barSeries('b', [['R0', 0], ['R1', 20]]),
    ], { horizontal: true, stacked: true, startAlign: true });
    const { chart, model } = renderChart(opt, 600, 240);
    try {
      const bars = barRects(model);
      const a1 = bars.find(b => b.seriesId === 'a' && b.index === 1)!;
      const b0 = bars.find(b => b.seriesId === 'b' && b.index === 0)!;
      expect(a1.rect.width).toBeCloseTo(2, 1);
      expect(b0.rect.width).toBeCloseTo(2, 1);
      expect(slotMarkEls(model)).toHaveLength(0);
    } finally { chart.dispose(); }
  });

  it('time-axis bars draw 2px line for 0, dashed box for null, and nothing for none', () => {
    const t = ['2026-01-05T00:00:00', '2026-01-06T00:00:00', '2026-01-07T00:00:00', '2026-01-08T00:00:00'] as const;
    const opt = frameOption([
      barSeries('a', [[t[0], 0], [t[1], null], [t[2], null], [t[3], 100]], { noRecord: new Set([t[2]]) }),
    ], { horizontal: false, stacked: false, xType: 'time', categories: [] });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      const zero = barRects(model).find(b => b.index === 0);
      expect(zero).toBeDefined();
      expect(zero!.rect.height).toBeCloseTo(2, 1);
      const marks = slotMarkEls(model);
      expect(marks).toHaveLength(1);
      expect(marks[0]!.kind).toBe('null');
    } finally { chart.dispose(); }
  });

  it('Top N and Pareto draw a 2px line for 0 bars', () => {
    const topN = topNData({ kind: 'topNBar', items: [{ id: 'a', label: 'A', value: 100, colorToken: 'chart-series-1' }, { id: 'b', label: 'B', value: 0, colorToken: 'chart-series-1' }] }, 'en', 'ea').option([]);
    const { chart: c1, model: m1 } = renderChart(topN, 500, 240);
    try {
      const zero = barRects(m1).find(b => b.index === 1);
      expect(zero).toBeDefined();
      expect(zero!.rect.width).toBeCloseTo(2, 1);
    } finally { c1.dispose(); }

    const pareto = paretoData({ kind: 'pareto', items: [{ id: 'a', label: 'A', value: 100 }, { id: 'b', label: 'B', value: 0 }] }, 'en', 'ea').option([], undefined, ['ea']);
    const { chart: c2, model: m2 } = renderChart(pareto, 500, 240);
    try {
      const zero = barRects(m2).find(b => b.index === 1);
      expect(zero).toBeDefined();
      expect(zero!.rect.height).toBeCloseTo(2, 1);
    } finally { c2.dispose(); }
  });
});

describe('M4: 4px axis tick for each hidden row name', () => {
  it('horizontal bars draw 4px ticks on unnamed rows and none on named rows when height thins names', () => {
    const rows: [string, number][] = Array.from({ length: 16 }, (_, i) => [`Row ${i + 1}`, (i + 1) * 5]);
    const opt = frameOption([{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: rows }], { horizontal: true });
    const { chart, displayList, model } = renderChart(opt, 400, 140);
    try {
      const yAxis = model.getComponent('yAxis', 0).axis;
      const labels = yAxis.getViewLabels();
      expect(labels.length).toBeGreaterThan(0);
      expect(labels.length).toBeLessThan(rows.length);
      // No dot placeholders on thinned row names.
      expect(labels.every(l => l.formattedLabel !== '·')).toBe(true);
      // Axis ticks are 4px horizontal lines at yAxis line x, one per unnamed row.
      const axisX = model.getComponent('grid', 0).coordinateSystem?.getRect().x ?? 0;
      const ticks = displayList.filter(el => {
        if (el.type !== 'line' || el.ignore || el.invisible) return false;
        const s = el.shape as { x1?: number; y1?: number; x2?: number; y2?: number } | undefined;
        if (!s || s.y1 !== s.y2) return false;
        const len = Math.abs((s.x2 ?? 0) - (s.x1 ?? 0));
        return Math.abs(len - 4) < 0.5 && (Math.abs((s.x1 ?? 0) - axisX) < 1 || Math.abs((s.x2 ?? 0) - axisX) < 1);
      });
      expect(ticks).toHaveLength(rows.length - labels.length);
    } finally { chart.dispose(); }
  });
});

describe('T-4560-AC-FIX2 regressions', () => {
  it('G/AC1: paints one silent seam path above bars and below rings/labels, keeps engine geometry, and dispatches clicks accurately', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 50], ['C2', 100]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', 50], ['C2', 1]] },
    ];
    const opt = frameOption(series, {
      horizontal: false,
      stacked: true,
      pointStatus: p => p.seriesId === 'b' ? { tone: 'warning', label: 'Warn' } : undefined,
    });
    const { chart, model, displayList } = renderChart(opt, 600, 300);
    try {
      let a0: Rect | undefined;
      let b0: Rect | undefined;
      model.eachSeries(s => {
        if (s.id === 'a') a0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
        if (s.id === 'b') b0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
      });
      expect(a0!.y - (b0!.y + b0!.height)).toBeCloseTo(0, 1);

      const seamPaths = displayList.filter(el => el.name === '__sdkPieceGap' && !el.ignore);
      expect(seamPaths).toHaveLength(1);
      const seam = itemAt(seamPaths, 0);
      expect(seam.silent).toBe(true);
      const barIndex = displayList.findIndex(el => el.type === 'rect' && !el.silent);
      const seamIndex = displayList.indexOf(seam);
      const ringIndex = displayList.findIndex(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      expect(seamIndex).toBeGreaterThan(barIndex);
      expect(ringIndex).toBeGreaterThan(seamIndex);
      // Contained in server SVG with the seam's own geometry across all four edges (T1, C10).
      const svg = chart.renderToSVGString();
      const [sx = NaN, sy = NaN, sw = NaN, sh = NaN] = ((seam.shape as { rects?: number[] } | undefined)?.rects ?? []);
      expect([sx, sy, sw, sh].every(Number.isFinite)).toBe(true);
      const pathBounds = (d: string) => {
        const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
        let x = 0; let y = 0; let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
        const record = (px: number, py: number) => {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        };
        let cmd = ''; let i = 0;
        while (i < tokens.length) {
          const tok = tokens[i]!;
          if (/^[A-Za-z]$/.test(tok)) { cmd = tok; i += 1; if (cmd === 'Z' || cmd === 'z') continue; }
          if (cmd === 'M' || cmd === 'L') { x = Number(tokens[i++]); y = Number(tokens[i++]); record(x, y); }
          else if (cmd === 'm' || cmd === 'l') { x += Number(tokens[i++]); y += Number(tokens[i++]); record(x, y); }
          else if (cmd === 'H') { x = Number(tokens[i++]); record(x, y); }
          else if (cmd === 'h') { x += Number(tokens[i++]); record(x, y); }
          else if (cmd === 'V') { y = Number(tokens[i++]); record(x, y); }
          else if (cmd === 'v') { y += Number(tokens[i++]); record(x, y); }
          else { i += 1; }
        }
        return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : undefined;
      };
      const pathTags = svg.match(/<path\b[^>]*>/g) ?? [];
      const matchesSeamPath = pathTags.some(tag => {
        const d = /\bd="([^"]+)"/.exec(tag)?.[1];
        if (!d) return false;
        const b = pathBounds(d);
        if (!b) return false;
        return Math.abs(b.minX - sx) < 0.5
          && Math.abs(b.minY - sy) < 0.5
          && Math.abs(b.maxX - (sx + sw)) < 0.5
          && Math.abs(b.maxY - (sy + sh)) < 0.5;
      });
      expect(matchesSeamPath, 'exported SVG must contain the seam path matching all four edges').toBe(true);

      const clicked: { seriesId?: string; dataIndex?: number }[] = [];
      chart.on('click', params => { clicked.push({ seriesId: params.seriesId, dataIndex: params.dataIndex }); });
      dispatchClickAt(chart, b0!.x + b0!.width / 2, b0!.y + b0!.height - 0.5);
      expect(clicked).toHaveLength(1);
      expect(clicked[0]?.seriesId).toBe('b');
    } finally { chart.dispose(); }
  });

  it('G/AC1: histogram resize across 6px threshold updates seam and dispatches clicks inside the resized bin', () => {
    const opt = histogramData({
      kind: 'histogram',
      xLabel: 'Time',
      xUnit: 's',
      bins: [
        { start: 0, end: 10, count: 10 },
        { start: 10, end: 11, count: 12 },
        { start: 11, end: 100, count: 5 },
      ],
    }, 'en').option([]);
    const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width: 900, height: 300 });
    try {
      chart.setOption({ animation: false, ...(opt as object) });
      const getList = () => (chart as unknown as { getZr: () => { storage: { getDisplayList: (u: boolean) => ZRElement[] } } }).getZr().storage.getDisplayList(true);
      // At 900px, both bin 1 (~8px) and bin 2 (~730px) have seams -> 2 seam rects in 1 path.
      expect(seamRectsOf(getList())).toHaveLength(2);

      chart.resize({ width: 320, height: 300 });
      // At 320px, bin 1 is < 6px -> only bin 2 has a seam (1 seam rect).
      expect(seamRectsOf(getList())).toHaveLength(1);
      const clicked: number[] = [];
      chart.on('click', params => { clicked.push(params.dataIndex); });
      const model = (chart as unknown as { getModel: () => ReturnType<typeof renderChart>['model'] }).getModel();
      let bin1Rect: Rect | undefined;
      model.eachSeries(s => {
        if (s.subType === 'custom') bin1Rect = s.getData().getItemGraphicEl(1)?.getBoundingRect();
      });
      expect(bin1Rect!.width).toBeLessThan(6);
      dispatchClickAt(chart, bin1Rect!.x + bin1Rect!.width / 2, bin1Rect!.y + bin1Rect!.height / 2);
      expect(clicked).toEqual([1]);
    } finally { chart.dispose(); }
  });

  it('G/AC1/T1: zoomed time stack clips edge bar via real dataZoom and rejects clicks outside grid while accepting clicks inside', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['2026-11-16T00:00:00', 40], ['2026-11-16T01:00:00', 40], ['2026-11-16T02:00:00', 40], ['2026-11-16T03:00:00', 40]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['2026-11-16T00:00:00', 40], ['2026-11-16T01:00:00', 40], ['2026-11-16T02:00:00', 40], ['2026-11-16T03:00:00', 40]] },
    ];
    const opt = frameOption(series, { horizontal: false, xType: 'time', stacked: true, explicitStack: true, zoom: [0, 100] });
    const { chart, model } = renderChart(opt, 400, 260);
    try {
      // Dispatch a real zoom that puts 01:00 (33.3%) right on the left edge so its bar is clipped by the grid.
      chart.dispatchAction({ type: 'dataZoom', start: 33, end: 90 });
      const gridRect = model.getComponent('grid', 0).coordinateSystem!.getRect();
      let clippedBar: { index: number; rect: Rect } | undefined;
      model.eachSeries(s => {
        if (s.id !== 'b') return;
        const data = s.getData();
        for (let i = 0; i < data.count(); i++) {
          const rect = normalizeRect(data.getItemLayout(i) as Rect);
          if (rect.x < gridRect.x - 1 && rect.x + rect.width > gridRect.x + 2) {
            clippedBar = { index: i, rect };
            break;
          }
        }
      });
      expect(clippedBar, 'a zoomed edge bar must cross the left grid boundary').toBeDefined();
      const clicked: number[] = [];
      chart.on('click', params => { clicked.push(params.dataIndex); });
      // Click in the clipped portion outside the grid -> rejected.
      dispatchClickAt(chart, gridRect.x - 2, clippedBar!.rect.y + clippedBar!.rect.height / 2);
      expect(clicked).toEqual([]);
      // Click in the visible portion inside the grid -> accepted (raw dataIndex 1 = 01:00).
      dispatchClickAt(chart, gridRect.x + 2, clippedBar!.rect.y + clippedBar!.rect.height / 2);
      expect(clicked).toEqual([1]);
    } finally { chart.dispose(); }
  });

  it('B1-3: barSlotMarksSeries dashed box aligns with native bar slot on category and time axes', () => {
    const catOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 40], ['C2', null]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', 30], ['C2', 25]] },
    ], { horizontal: false, stacked: false });
    const cat = renderChart(catOpt, 500, 260);
    try {
      let barA0: Rect | undefined;
      let barB1: Rect | undefined;
      cat.model.eachSeries(s => {
        if (s.id === 'a') barA0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
        if (s.id === 'b') barB1 = normalizeRect(s.getData().getItemLayout(1) as Rect);
      });
      const nullBox = cat.displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'null');
      expect(nullBox).toBeDefined();
      const box = nullBox!.shape as Rect;
      expect(Math.abs((box.width + 1) - barA0!.width)).toBeLessThanOrEqual(1.5);
      expect(box.x).toBeLessThan(barB1!.x);
    } finally { cat.chart.dispose(); }

    const timeOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['2026-11-16T00:00:00', 40], ['2026-11-16T01:00:00', null]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['2026-11-16T00:00:00', 30], ['2026-11-16T01:00:00', 25]] },
    ], { horizontal: false, stacked: false, xType: 'time' });
    const time = renderChart(timeOpt, 500, 260);
    try {
      let barA0: Rect | undefined;
      let barB1: Rect | undefined;
      time.model.eachSeries(s => {
        if (s.id === 'a') barA0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
        if (s.id === 'b') barB1 = normalizeRect(s.getData().getItemLayout(1) as Rect);
      });
      const nullBox = time.displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'null');
      expect(nullBox).toBeDefined();
      const box = nullBox!.shape as Rect;
      expect(Math.abs((box.width + 1) - barA0!.width)).toBeLessThanOrEqual(1.5);
      expect(box.x).toBeLessThan(barB1!.x);
    } finally { time.chart.dispose(); }
  });

  it('G/AC5: consumer raw pie, stacked bar, and boxplot with ["65%", 64] are untouched by SDK hooks', () => {
    const rawPie = renderChart({
      series: [{ type: 'pie', data: [{ name: 'A', value: 60 }, { name: 'B', value: 40 }] }],
    }, 400, 300);
    try {
      expect(rawPie.displayList.filter(el => el.name === '__sdkPieceGap')).toHaveLength(0);
      let s0: { startAngle: number; endAngle: number } | undefined;
      let s1: { startAngle: number; endAngle: number } | undefined;
      rawPie.model.eachSeries(s => {
        if (s.subType !== 'pie') return;
        s0 = s.getData().getItemLayout(0) as unknown as typeof s0;
        s1 = s.getData().getItemLayout(1) as unknown as typeof s1;
      });
      expect(Math.abs(s1!.startAngle - s0!.endAngle)).toBeCloseTo(0, 6);
    } finally { rawPie.chart.dispose(); }

    const rawBar = renderChart({
      xAxis: { type: 'category', data: ['A'] },
      yAxis: { type: 'value' },
      series: [
        { type: 'bar', stack: 's', data: [40] },
        { type: 'bar', stack: 's', data: [40] },
      ],
    }, 400, 300);
    try {
      expect(rawBar.displayList.filter(el => el.name === '__sdkPieceGap')).toHaveLength(0);
      let b0: Rect | undefined;
      let b1: Rect | undefined;
      rawBar.model.eachSeries(s => {
        if (s.subType !== 'bar') return;
        const r = normalizeRect(s.getData().getItemLayout(0) as Rect);
        if (!b0) b0 = r; else b1 = r;
      });
      expect(b0!.y - (b1!.y + b1!.height)).toBeCloseTo(0, 1);
    } finally { rawBar.chart.dispose(); }

    const rawBox = renderChart({
      xAxis: { type: 'category', data: ['G1', 'G2'] },
      yAxis: { type: 'value' },
      series: [{ type: 'boxplot', boxWidth: ['65%', CHART_MARKS.columnMaxWidth], data: [[1, 2, 3, 4, 5], [2, 3, 4, 5, 6]] }],
    }, 600, 300);
    try {
      let optBoxWidth: unknown;
      rawBox.model.eachSeries(s => {
        if (s.subType === 'boxplot') optBoxWidth = (s as unknown as { option: { boxWidth?: unknown } }).option.boxWidth;
      });
      expect(optBoxWidth).toEqual(['65%', CHART_MARKS.columnMaxWidth]);
    } finally { rawBox.chart.dispose(); }
  });

  it('G: omits seams beside a selected donut slice so its selection ring stays whole', () => {
    const donutOpt = buildDonutOption({
      rows: [
        { key: 'a', label: 'A', value: 50, color: 'chart-series-1' },
        { key: 'b', label: 'B', value: 50, color: 'chart-series-2' },
      ],
      activeSet: new Set(['a']),
      valueText: String,
      share: () => '',
    });
    const donut = renderChart(donutOpt, 400, 300);
    try {
      expect(donut.displayList.filter(el => el.name === '__sdkPieceGap' && !el.ignore)).toHaveLength(0);
    } finally { donut.chart.dispose(); }
  });

  it('AC3: dual-axis Frame follows visible zoom window and aligns zero height for opposing signed ranges', () => {
    const zoomedOpt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'bar', points: [['C1', 10000], ['C2', 10], ['C3', 12]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['C1', 1000], ['C2', 1], ['C3', 2]] },
    ], { horizontal: false, rightAxis: { unit: 'ms', valueFormat: String }, zoom: [50, 100] });
    const zoomed = renderChart(zoomedOpt, 600, 300);
    try {
      const leftExt = zoomed.model.getComponent('yAxis', 0).axis.scale.getExtent();
      const rightExt = zoomed.model.getComponent('yAxis', 1).axis.scale.getExtent();
      expect(leftExt[1]).toBeLessThan(100);
      expect(rightExt[1]).toBeLessThan(10);
    } finally { zoomed.chart.dispose(); }

    const pair = alignedAxisPair({ low: -1, high: 100 }, { low: -100, high: 1 })!;
    const leftZeroPos = (0 - pair.left.min) / (pair.left.max - pair.left.min);
    const rightZeroPos = (0 - pair.right.min) / (pair.right.max - pair.right.min);
    expect(leftZeroPos).toBeCloseTo(rightZeroPos, 6);
  });

  it('AC4: Pareto keeps 80% reference label when 80% tick is hidden by overlap, and Frame matches drawn marker data', () => {
    const paretoOpt = paretoData({
      kind: 'pareto',
      items: [{ id: 'a', label: 'A', value: 80 }, { id: 'b', label: 'B', value: 20 }],
      cumulativeTarget: 0.8,
    }, 'en', 'ea').option([], undefined, ['ea']);
    const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width: 340, height: 90 });
    try {
      chart.setOption({ animation: false, ...(paretoOpt as object) });
      const readSvg = () => chart.renderToSVGString();
      expect(readSvg()).toContain('>80%</text>');
      chart.resize({ width: 340, height: 320 });
      expect(readSvg().match(/>80%<\/text>/g) ?? []).toHaveLength(1);
    } finally { chart.dispose(); }

    const frameOpt = frameOption(
      [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['C1', 20], ['C2', 80]] }],
      {
        horizontal: false,
        referenceMarks: [
          { type: 'line', axis: 'y', value: 500, label: '500' },
          { type: 'line', axis: 'y', value: 40, label: '40' },
        ],
      },
    );
    const frameRendered = renderChart(frameOpt, 500, 300);
    try {
      const svg = frameRendered.chart.renderToSVGString();
      expect(svg.match(/>40<\/text>/g) ?? []).toHaveLength(1);
    } finally { frameRendered.chart.dispose(); }
  });

  it('AC6: alignedAxisScale preserves precision at 1e-16 and 1e12, and narrow splitNumber 1..4 keeps <= 25% empty', () => {
    const tiny = alignedAxisScale(0, 1e-16, 5)!;
    expect(Number.isFinite(tiny.interval) && tiny.interval > 0).toBe(true);
    expect(tiny.min).toBeLessThanOrEqual(0);
    expect(tiny.max).toBeGreaterThanOrEqual(1e-16);

    const huge = alignedAxisScale(0, 1e12, 5)!;
    expect(Number.isFinite(huge.interval) && huge.interval > 0).toBe(true);
    expect(huge.max).toBeGreaterThanOrEqual(1e12);

    const narrow = stepAlignedEnds(0, 3.1, 1);
    expect(narrow.max).toBeLessThanOrEqual(4);
    expect((narrow.max! - 3.1) / narrow.max!).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(stepAlignedEnds(0, 32.4)).toMatchObject({ min: 0, max: 40 });
  });

  it('AC9: subpixel slots (< 1px) follow 65% cap on box plots and shrink upright columns via barMinWidth', () => {
    expect(columnSlotWidth(0.6)).toBeCloseTo(0.39, 4);
    const groups = Array.from({ length: 500 }, (_, i) => ({
      id: `g${i}`,
      label: `G${i}`,
      stats: { min: 10, q1: 20, median: 30, q3: 40, max: 50 },
    }));
    const boxOpt = boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups }, 'en', 's').option([], undefined, ['s']);
    const boxRendered = renderChart(boxOpt, 300, 220);
    try {
      const boxSeries = boxRendered.model.getComponent('series', 0) as unknown as {
        getData: () => { getItemLayout: (i: number) => { bodyEnds?: number[][] } };
        coordinateSystem: { getBaseAxis: () => { getBandWidth: () => number } };
      };
      const band = boxSeries.coordinateSystem.getBaseAxis().getBandWidth();
      const layout = boxSeries.getData().getItemLayout(0);
      const bodyW = Math.abs((layout.bodyEnds?.[1]?.[0] ?? 0) - (layout.bodyEnds?.[0]?.[0] ?? 0));
      expect(bodyW).toBeLessThan(1);
      expect(bodyW).toBeLessThanOrEqual(band * 0.65 + 0.05);
    } finally { boxRendered.chart.dispose(); }

    const barPoints: [string, number][] = Array.from({ length: 500 }, (_, i) => [`G${i}`, 10]);
    const barOpt = frameOption([{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: barPoints }], { horizontal: false });
    const barRendered = renderChart(barOpt, 300, 220);
    try {
      let barW = 999;
      barRendered.model.eachSeries(s => {
        if (s.subType === 'bar') barW = Math.abs((s.getData().getItemLayout(0) as Rect).width);
      });
      expect(barW).toBeLessThan(1);
    } finally { barRendered.chart.dispose(); }
  });

  it('B1-1: 550x170 hbar, topN (inverse) and heatmap (non-inverse) draw 4px ticks on every unnamed row including first and last', () => {
    const rows: [string, number][] = Array.from({ length: 12 }, (_, i) => [`Row ${i + 1}`, (i + 1) * 5]);
    const checkTicks = (opt: EChartsCoreOption, rowCount: number) => {
      const { chart, displayList, model } = renderChart(opt, 550, 170);
      try {
        const yAxis = model.getComponent('yAxis', 0).axis;
        const axisX = model.getComponent('grid', 0).coordinateSystem!.getRect().x;
        const labels = yAxis.getViewLabels().filter(l => l.formattedLabel.trim() !== '');
        const namedIndices = new Set(labels.map(l => l.tick.value));
        expect(namedIndices.size).toBeGreaterThan(0);
        expect(namedIndices.size).toBeLessThan(rowCount);
        const ticks = displayList.filter(el => {
          if (el.type !== 'line' || el.ignore || el.invisible) return false;
          const s = el.shape as { x1?: number; y1?: number; x2?: number; y2?: number } | undefined;
          if (!s || s.y1 !== s.y2) return false;
          const len = Math.abs((s.x2 ?? 0) - (s.x1 ?? 0));
          return Math.abs(len - 4) < 0.5 && (Math.abs((s.x1 ?? 0) - axisX) < 1 || Math.abs((s.x2 ?? 0) - axisX) < 1);
        });
        expect(ticks).toHaveLength(rowCount - namedIndices.size);
        for (const boundary of [0, rowCount - 1]) {
          if (namedIndices.has(boundary)) continue;
          const y = yAxis.toGlobalCoord(yAxis.dataToCoord(boundary));
          expect(ticks.some(t => Math.abs(((t.shape as { y1?: number }).y1 ?? -999) - y) < 2)).toBe(true);
        }
      } finally { chart.dispose(); }
    };

    checkTicks(frameOption([{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: rows }], { horizontal: true }), rows.length);
    checkTicks(topNData({
      kind: 'topNBar',
      topN: rows.length,
      items: rows.map(([label, value], i) => ({ id: `r${i}`, label, value, colorToken: 'chart-series-1' })),
    }, 'en', 's').option([], undefined, ['s']), rows.length);
    const yLabels = rows.map(([label]) => label);
    const cells = yLabels.map(y => ({ x: 'X1', y, value: 10 }));
    checkTicks(buildHeatmapOption({
      spec: { kind: 'heatmap', xLabels: ['X1'], yLabels, cells },
      cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined,
      plotSize: { width: 550, height: 170 }, heatmapGrid: null, rowFloor: undefined,
      effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String,
    }), yLabels.length);

    // Explicitly test BOTH first (index 0) and last (index 5) row unnamed in BOTH inverse directions.
    for (const inverse of [true, false]) {
      checkTicks({
        grid: { left: 60, right: 20, top: 16, bottom: 24 },
        xAxis: { type: 'value' },
        yAxis: {
          type: 'category',
          inverse,
          data: ['R0', 'R1', 'R2', 'R3', 'R4', 'R5'],
          axisLabel: { fitNames: { texts: ['', 'R1', '', 'R3', '', ''] } },
        },
        series: [{ type: 'bar', data: [1, 2, 3, 4, 5, 6] }],
      }, 6);
    }
  });

  it('B1-2: 2px min bar length applies only to SDK-marked bars, not raw consumer bars', () => {
    const raw = renderChart({
      xAxis: { type: 'category', data: ['A', 'B'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [0, 100] }],
    }, 400, 260);
    try {
      let h0 = 999;
      raw.model.eachSeries(s => {
        if (s.subType === 'bar') h0 = Math.abs((s.getData().getItemLayout(0) as Rect).height);
      });
      expect(h0).toBe(0);
    } finally { raw.chart.dispose(); }
  });
});

describe('T-4560-ABC-FIX3: unified bar slot geometry (B1, B2, B3)', () => {
  const withinPlot = (r: Rect, plot: Rect, tol = 0.75) =>
    r.x >= plot.x - tol
    && r.y >= plot.y - tol
    && r.x + r.width <= plot.x + plot.width + tol
    && r.y + r.height <= plot.y + plot.height + tol;

  it('B1: right-axis null dashed box uses right-axis zero and matches right-axis bar slot edges', () => {
    const opt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'bar', axis: 'left', points: [['C1', 10], ['C2', 20]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'bar', axis: 'right', points: [['C1', -5], ['C2', null]] },
    ], {
      horizontal: false,
      stacked: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
    });
    const { chart, model, displayList } = renderChart(opt, 500, 280);
    try {
      const plot = model.getComponent('grid', 0).coordinateSystem!.getRect();
      let rightBar0: Rect | undefined;
      model.eachSeries(s => {
        if (s.id === 'r') rightBar0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
      });
      const nullBox = displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'null');
      expect(nullBox).toBeDefined();
      const s = nullBox!.shape as Rect;
      // Outer painted rect of 1px stroke is [x - 0.5, x + width + 0.5].
      const outer = { x: s.x - 0.5, y: s.y - 0.5, width: s.width + 1, height: s.height + 1 };
      // Right axis is negative-only -> zero is at plot.y (top), so null box hangs down from plot.y, NOT from plot.y + plot.height!
      expect(outer.y).toBeCloseTo(plot.y, 1);
      expect(withinPlot(outer, plot)).toBe(true);
      // Same width and same cross-axis slot offset as neighbouring real right-axis bar in the same slot (B1).
      expect(Math.abs(outer.width - rightBar0!.width)).toBeLessThanOrEqual(1);
      const xAxis = model.getComponent('xAxis', 0).axis;
      const x0 = xAxis.toGlobalCoord(xAxis.dataToCoord(0));
      const x1 = xAxis.toGlobalCoord(xAxis.dataToCoord(1));
      expect(Math.abs((outer.x - x1) - (rightBar0!.x - x0)), 'null box must share cross-axis slot offset with right-axis bar').toBeLessThanOrEqual(1);
    } finally { chart.dispose(); }
  });

  it('B1: status-only singleton time bar (positive and 0) draws aligned status ring without highlights', () => {
    for (const val of [10, 0]) {
      const opt = frameOption([
        { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['2026-11-16T00:00:00', val]] },
      ], {
        horizontal: false,
        xType: 'time',
        stacked: false,
        pointStatus: () => ({ tone: 'warning', label: 'Warn' }),
      });
      const { chart, model, displayList } = renderChart(opt, 500, 260);
      try {
        let bar0: Rect | undefined;
        model.eachSeries(s => { if (s.id === 'a') bar0 = normalizeRect(s.getData().getItemLayout(0) as Rect); });
        const rings = displayList.filter(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
        expect(rings.length, `status ring for singleton time bar value=${val}`).toBeGreaterThan(0);
        // Outer status border is the last child; its outer edge (x - lineWidth/2) aligns with the native bar edge.
        const outerRing = rings.at(-1)!;
        const ringBox = outerRing.shape as Rect;
        const lw = Number((outerRing.style as { lineWidth?: number } | undefined)?.lineWidth ?? 0);
        expect(Math.abs((ringBox.x - lw / 2) - bar0!.x)).toBeLessThan(0.5);
        expect(Math.abs((ringBox.width + lw) - bar0!.width)).toBeLessThan(0.5);
      } finally { chart.dispose(); }
    }
  });

  it.each([
    { label: 'left positive vertical single 0', axis: 'left' as const, sign: 'pos' as const, horizontal: false, form: 'single' as const, state: '0' as const },
    { label: 'left positive vertical single tiny', axis: 'left' as const, sign: 'pos' as const, horizontal: false, form: 'single' as const, state: 'tiny' as const },
    { label: 'left positive vertical single null', axis: 'left' as const, sign: 'pos' as const, horizontal: false, form: 'single' as const, state: 'null' as const },
    { label: 'left negative vertical grouped 0', axis: 'left' as const, sign: 'neg' as const, horizontal: false, form: 'grouped' as const, state: '0' as const },
    { label: 'left negative vertical grouped null', axis: 'left' as const, sign: 'neg' as const, horizontal: false, form: 'grouped' as const, state: 'null' as const },
    { label: 'left both vertical grouped tiny', axis: 'left' as const, sign: 'both' as const, horizontal: false, form: 'grouped' as const, state: 'tiny' as const },
    { label: 'right negative vertical grouped 0', axis: 'right' as const, sign: 'neg' as const, horizontal: false, form: 'grouped' as const, state: '0' as const },
    { label: 'right negative vertical grouped null', axis: 'right' as const, sign: 'neg' as const, horizontal: false, form: 'grouped' as const, state: 'null' as const },
    { label: 'right both vertical grouped null', axis: 'right' as const, sign: 'both' as const, horizontal: false, form: 'grouped' as const, state: 'null' as const },
    { label: 'left positive horizontal single 0', axis: 'left' as const, sign: 'pos' as const, horizontal: true, form: 'single' as const, state: '0' as const },
    { label: 'left negative horizontal grouped null', axis: 'left' as const, sign: 'neg' as const, horizontal: true, form: 'grouped' as const, state: 'null' as const },
    { label: 'left both horizontal stack 0', axis: 'left' as const, sign: 'both' as const, horizontal: true, form: 'stack' as const, state: '0' as const },
    { label: 'left positive vertical stack null', axis: 'left' as const, sign: 'pos' as const, horizontal: false, form: 'stack' as const, state: 'null' as const },
    { label: 'left positive horizontal lane 0', axis: 'left' as const, sign: 'pos' as const, horizontal: true, form: 'lane' as const, state: '0' as const },
    { label: 'left positive vertical single-time 0', axis: 'left' as const, sign: 'pos' as const, horizontal: false, form: 'single-time' as const, state: '0' as const },
  ])('B1/B2 matrix ($label): stays inside plot and matches native slot cross-axis edges', ({ axis, sign, horizontal, form, state }) => {
    const real = sign === 'neg' ? -40 : 40;
    const otherReal = sign === 'both' ? -30 : real;
    const target = state === '0' ? 0 : state === 'tiny' ? ((sign as string) === 'neg' ? -0.01 : 0.01) : null;
    const isTime = form === 'single-time';
    const xs = isTime ? ['2026-11-16T00:00:00'] : ['C1', 'C2', 'C3'];
    const makePts = (v0: number | null, v1: number | null, v2: number | null): [string, number | null][] =>
      isTime ? [[xs[0]!, v0]] : [[xs[0]!, v0], [xs[1]!, v1], [xs[2]!, v2]];
    const series: ChartSeries[] = form === 'single' || form === 'single-time'
      ? [{ id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: makePts(isTime ? target : real, target, otherReal) }]
      : form === 'lane'
        ? [
          { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: makePts(40, 30, 20) },
          { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: makePts(0, 0, 0) },
        ]
        : form === 'stack'
          ? [
            { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: makePts(real, target, otherReal) },
            { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: makePts(real / 2, target, otherReal / 2) },
          ]
          : axis === 'right'
            ? [
              { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'bar', axis: 'left', points: makePts(10, 20, 30) },
              { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'bar', axis: 'right', points: makePts(real, target, otherReal) },
            ]
            : [
              { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: makePts(real, target, otherReal) },
              { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: makePts(real / 2, real / 2, otherReal / 2) },
            ];
    const opt = frameOption(series, {
      horizontal,
      stacked: form === 'stack' || form === 'lane',
      startAlign: form === 'lane',
      xType: isTime ? 'time' : 'category',
      ...(axis === 'right' ? { rightAxis: { unit: '%', valueFormat: v => `${v}` } } : {}),
    });
    const { chart, model, displayList } = renderChart(opt, 500, 280);
    try {
      const plot = model.getComponent('grid', 0).coordinateSystem!.getRect();
      const targetSeriesId = axis === 'right' ? 'r' : form === 'lane' ? 'b' : 'a';
      const targetIdx = isTime || form === 'lane' ? 0 : 1;
      let neighborRect: Rect | undefined;
      let drawnRect: Rect | undefined;
      if (state === 'null' || (form === 'stack' && state === '0')) {
        const markEl = displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === (state === 'null' ? 'null' : 'zero'));
        expect(markEl, 'slot mark drawn').toBeDefined();
        const s = markEl!.shape as Rect;
        drawnRect = state === 'null'
          ? { x: s.x - 0.5, y: s.y - 0.5, width: s.width + 1, height: s.height + 1 }
          : normalizeRect(s);
      } else {
        model.eachSeries(s => {
          if (s.id === targetSeriesId) drawnRect = normalizeRect(s.getData().getItemLayout(targetIdx) as Rect);
        });
      }
      if (!isTime && form !== 'lane') {
        model.eachSeries(s => {
          if (s.id === targetSeriesId) neighborRect = normalizeRect(s.getData().getItemLayout(0) as Rect);
        });
      }
      expect(drawnRect).toBeDefined();
      expect(withinPlot(drawnRect!, plot)).toBe(true);
      const along = horizontal ? drawnRect!.width : drawnRect!.height;
      expect(along).toBeGreaterThanOrEqual(1.9);
      if (neighborRect) {
        const crossDrawn = horizontal ? drawnRect!.height : drawnRect!.width;
        const crossNeighbor = horizontal ? neighborRect.height : neighborRect.width;
        expect(Math.abs(crossDrawn - crossNeighbor)).toBeLessThanOrEqual(0.75);
      }
    } finally { chart.dispose(); }
  });

  it('B2: zero at negative-only horizontal axis end, negative-only right axis, and trailing startAlign lane grows inwards inside plot', () => {
    // 1. Horizontal negative-only axis ending at 0 with reference band [-10, 0]
    const hNeg = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['R1', -5], ['R2', 0]] },
    ], {
      horizontal: true,
      stacked: false,
      chartWidth: 260,
      referenceMarks: [{ type: 'band', axis: 'x', from: -10, to: 0, label: 'Neg' }],
      pointStatus: p => p.x === 'R2' ? { tone: 'warning', label: 'Warn' } : undefined,
      selectedPointKeys: [JSON.stringify(['a', 'R2'])],
    });
    const r1 = renderChart(hNeg, 260, 200);
    try {
      const plot = r1.model.getComponent('grid', 0).coordinateSystem!.getRect();
      let zeroBar: Rect | undefined;
      r1.model.eachSeries(s => { if (s.id === 'a') zeroBar = normalizeRect(s.getData().getItemLayout(1) as Rect); });
      expect(zeroBar!.width).toBeCloseTo(2, 1);
      expect(withinPlot(zeroBar!, plot)).toBe(true);
      const rings = r1.displayList.filter(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      expect(rings.length).toBeGreaterThan(0);
      expect(withinPlot(rings[0]!.shape as Rect, plot)).toBe(true);
    } finally { r1.chart.dispose(); }

    // 2. Upright two-axis negative-only right axis zero
    const rNeg = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'bar', axis: 'left', points: [['C1', 10], ['C2', 20]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'bar', axis: 'right', points: [['C1', -5], ['C2', 0]] },
    ], {
      horizontal: false,
      stacked: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
    });
    const r2 = renderChart(rNeg, 500, 260);
    try {
      const plot = r2.model.getComponent('grid', 0).coordinateSystem!.getRect();
      let zeroBar: Rect | undefined;
      r2.model.eachSeries(s => { if (s.id === 'r') zeroBar = normalizeRect(s.getData().getItemLayout(1) as Rect); });
      expect(zeroBar!.height).toBeCloseTo(2, 1);
      expect(withinPlot(zeroBar!, plot)).toBe(true);
    } finally { r2.chart.dispose(); }

    // 3. Horizontal startAlign trailing zero-only lane
    const laneOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['R1', 10], ['R2', 20]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['R1', 0], ['R2', 0]] },
    ], { horizontal: true, stacked: true, startAlign: true });
    const r3 = renderChart(laneOpt, 500, 220);
    try {
      const plot = r3.model.getComponent('grid', 0).coordinateSystem!.getRect();
      let laneZero: Rect | undefined;
      r3.model.eachSeries(s => { if (s.id === 'b') laneZero = normalizeRect(s.getData().getItemLayout(0) as Rect); });
      expect(laneZero!.width).toBeCloseTo(2, 1);
      expect(withinPlot(laneZero!, plot)).toBe(true);
    } finally { r3.chart.dispose(); }

    // 4. Negative-only stack null dashed box & all-0 neutral stub stay inside plot
    const negStackNull = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', -10], ['C2', null], ['C3', 0]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', -5], ['C2', null], ['C3', 0]] },
    ], { horizontal: false, stacked: true });
    const r4 = renderChart(negStackNull, 500, 260);
    try {
      const plot = r4.model.getComponent('grid', 0).coordinateSystem!.getRect();
      const nullBox = r4.displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'null');
      const zeroLine = r4.displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'zero');
      expect(nullBox).toBeDefined();
      expect(zeroLine).toBeDefined();
      expect(withinPlot(nullBox!.shape as Rect, plot)).toBe(true);
      expect(withinPlot(zeroLine!.shape as Rect, plot)).toBe(true);
    } finally { r4.chart.dispose(); }
  });

  it('B3: null dashed box in item-tooltip mode answers hover with series, x and «미측정», while click selects nothing', () => {
    const opt = frameOption([
      { id: 'a', name: 'Alpha', color: 'chart-series-1', kind: 'bar', points: [['C1', 10], ['C2', null]] },
    ], {
      horizontal: false,
      stacked: false,
      lang: 'ko',
      itemTooltipText: (seriesId, x, value) => ({ category: x, detail: `${seriesId}: ${value}` }),
    });
    const { chart, displayList } = renderChart(opt, 500, 260);
    try {
      const nullBox = displayList.find(el => (el as unknown as { extra?: { slotKind?: string } }).extra?.slotKind === 'null');
      expect(nullBox).toBeDefined();
      expect(nullBox!.silent).toBe(false);
      const tooltip = opt.tooltip as { trigger: string; formatter: (p: { seriesId?: string; dataIndex?: number }) => string };
      expect(tooltip.trigger).toBe('item');
      const slotSeries = (opt.series as { id?: string }[]).find(s => s.id?.startsWith('__slotMarks'));
      expect(slotSeries).toBeDefined();
      const html = tooltip.formatter({ seriesId: slotSeries!.id, dataIndex: 0 });
      expect(html).toContain('Alpha');
      expect(html).toContain('C2');
      expect(html).toContain('미측정');
    } finally { chart.dispose(); }
  });
});

describe('T-4560-ABC-FIX3: seams (G2, G3) and SVG/zoom proofs (T1)', () => {
  it('G2: seam stays above hovered bar emphasis and below value labels, status ring, selection ring and reference lines', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 50], ['C2', 40]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', 50], ['C2', 40]] },
    ];
    const opt = frameOption(series, {
      horizontal: false,
      stacked: true,
      valueLabels: 'segment',
      pointStatus: p => p.seriesId === 'b' && p.x === 'C1' ? { tone: 'warning', label: 'Warn' } : undefined,
      selectedPointKeys: [JSON.stringify(['a', 'C1'])],
      referenceMarks: [{ type: 'line', axis: 'y', value: 60, label: 'Limit' }],
    });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      // Enter emphasis on the upper piece b[0] (in browser/jsdom this is driven by highlight action; verified there too).
      let b0El: (ZRElement & { z?: number; z2?: number; currentStates?: string[]; useStates?: (s: string[]) => void }) | undefined;
      model.eachSeries(s => { if (s.id === 'b') b0El = s.getData().getItemGraphicEl(0) as typeof b0El; });
      expect(b0El).toBeDefined();
      b0El!.useStates?.(['emphasis']);
      const list = (chart as unknown as { getZr: () => { storage: { getDisplayList: (u: boolean) => (ZRElement & { z?: number; z2?: number; currentStates?: string[] })[] } } }).getZr().storage.getDisplayList(true);
      const seam = list.find(el => el.name === '__sdkPieceGap' && !el.ignore);
      const ring = list.find(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      const selRing = list.find(el =>
        el.type === 'rect' && !el.ignore && el.name !== BAR_STATUS_OUTLINE
        && el.style?.fill === 'none' && Number(el.style?.lineWidth) === CHART_MARKS.heatmapCompactSelectionWidth
        && (el.z ?? 0) >= 3,
      );
      const valLabel = list.find(el => el.type === 'tspan' && String(el.style?.text ?? '') === '50');
      const refLine = list.find(el =>
        !el.ignore && (el.type === 'line' || el.type === 'ec-line')
        && (el.z ?? 0) >= 5
        && (el.shape as { y1?: number; y2?: number } | undefined)?.y1 !== undefined
        && (el.shape as { y1?: number; y2?: number } | undefined)?.y1 === (el.shape as { y1?: number; y2?: number } | undefined)?.y2,
      );
      expect(b0El).toBeDefined();
      expect(b0El!.currentStates).toContain('emphasis');
      expect(seam).toBeDefined();
      expect(ring).toBeDefined();
      expect(selRing, 'selection ring must paint in fixture').toBeDefined();
      expect(valLabel).toBeDefined();
      expect(refLine, 'reference line must paint in fixture').toBeDefined();
      const seamIdx = list.indexOf(seam!);
      const barIdx = list.indexOf(b0El!);
      const ringIdx = list.indexOf(ring!);
      const selRingIdx = list.indexOf(selRing!);
      const labelIdx = list.indexOf(valLabel!);
      const refLineIdx = list.indexOf(refLine!);
      expect(seamIdx, `seam (z=${seam!.z},z2=${seam!.z2}) must paint above highlighted bar (z=${b0El!.z},z2=${b0El!.z2})`).toBeGreaterThan(barIdx);
      expect(ringIdx, 'status ring must paint above seam').toBeGreaterThan(seamIdx);
      expect(selRingIdx, 'selection ring must paint above seam').toBeGreaterThan(seamIdx);
      expect(labelIdx, `value label (z=${valLabel!.z},z2=${valLabel!.z2}) must paint above seam (z=${seam!.z},z2=${seam!.z2})`).toBeGreaterThan(seamIdx);
      expect(refLineIdx, 'reference line must paint above seam').toBeGreaterThan(seamIdx);
    } finally { chart.dispose(); }
  });

  it('G3: donut skips centred seam when either side is thinner than 6px of arc', () => {
    const opt = buildDonutOption({
      rows: [
        { key: 'a', label: 'A', value: 49.99, color: 'chart-series-1' },
        { key: 'thin', label: 'Thin', value: 0.02, color: 'chart-series-2' },
        { key: 'b', label: 'B', value: 49.99, color: 'chart-series-3' },
      ],
      activeSet: new Set(),
      valueText: v => String(v ?? ''),
      share: () => '',
    });
    const { chart, displayList } = renderChart(opt, 300, 300);
    try {
      const seam = displayList.find(el => el.name === '__sdkPieceGap' && !el.ignore);
      const quads = ((seam?.shape as { quads?: number[] } | undefined)?.quads ?? []).length / 8;
      // Only the seam between B and A (both thick) should be drawn; neither seam touching `thin` (arc ~0.13px) may be drawn.
      expect(quads).toBe(1);
    } finally { chart.dispose(); }
  });
});

describe('T-4560-ABC-FIX3: AC3, AC4, AC6', () => {
  it('AC3: dual-axis scale includes carried-over projected bound crossing visible zoom window and ignores reversed bounds', () => {
    const opt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'line', axis: 'left', points: [['C1', 10], ['C2', 10], ['C3', 12]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['C1', 1], ['C2', 1], ['C3', 2]] },
    ], {
      horizontal: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
      zoom: [34, 100], // C2..C3 visible; C1 is before the window
      bounds: new Map([
        ['C1', { upper: 100 }],
        ['C3', { lower: 500, upper: 10 }], // reversed -> rejected by normalizeBound
      ]),
    });
    const yAxes = opt.yAxis as { min?: number; max?: number }[];
    expect(yAxes[0]?.max, 'carried-over upper bound 100 from C1 must be included').toBeGreaterThanOrEqual(100);
    expect(yAxes[0]?.max, 'reversed bound 500 must be ignored').toBeLessThan(200);
  });

  it('C4: dual-axis scale widens both sides for active one-sided bounds when all values lie beyond their limit', () => {
    // Upper limit (-100) below all values (10..12)
    const upperBelowOpt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'line', axis: 'left', points: [['C1', 10], ['C2', 10], ['C3', 12]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['C1', 1], ['C2', 1], ['C3', 2]] },
    ], {
      horizontal: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
      zoom: [34, 100],
      bounds: new Map([['C1', { upper: -100 }]]),
    });
    const upperAxes = upperBelowOpt.yAxis as { min?: number; max?: number }[];
    expect(upperAxes[0]?.min, 'upper bound -100 below all values must lower left min').toBeLessThanOrEqual(-100);
    const upperChart = renderChart(upperBelowOpt, 500, 260);
    try {
      const plot = upperChart.model.getComponent('grid', 0).coordinateSystem!.getRect();
      const boundLines = upperChart.displayList.filter(el => el.type === 'line' && !el.ignore && Array.isArray((el.style as { lineDash?: number[] })?.lineDash));
      const yOfLine = boundLines.map(el => (el.shape as { y1?: number }).y1 ?? NaN).find(y => y >= plot.y - 1 && y <= plot.y + plot.height + 1);
      expect(yOfLine, 'upper bound line must paint inside plot').toBeDefined();
    } finally { upperChart.chart.dispose(); }

    // Lower limit (100) above all values (10..12)
    const lowerAboveOpt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'line', axis: 'left', points: [['C1', 10], ['C2', 10], ['C3', 12]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['C1', 1], ['C2', 1], ['C3', 2]] },
    ], {
      horizontal: false,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
      zoom: [34, 100],
      bounds: new Map([['C1', { lower: 100 }]]),
    });
    const lowerAxes = lowerAboveOpt.yAxis as { min?: number; max?: number }[];
    expect(lowerAxes[0]?.max, 'lower bound 100 above all values must raise left max').toBeGreaterThanOrEqual(100);
    const lowerChart = renderChart(lowerAboveOpt, 500, 260);
    try {
      const plot = lowerChart.model.getComponent('grid', 0).coordinateSystem!.getRect();
      const boundLines = lowerChart.displayList.filter(el => el.type === 'line' && !el.ignore && Array.isArray((el.style as { lineDash?: number[] })?.lineDash));
      const yOfLine = boundLines.map(el => (el.shape as { y1?: number }).y1 ?? NaN).find(y => y >= plot.y - 1 && y <= plot.y + plot.height + 1);
      expect(yOfLine, 'lower bound line must paint inside plot').toBeDefined();
    } finally { lowerChart.chart.dispose(); }
  });

  it('AC4: histogram and scatter opt into reference label deduping, and tolerance is 1/1000 of axis step', () => {
    const histOpt = histogramData({
      kind: 'histogram',
      xLabel: 'X',
      xUnit: 's',
      bins: [{ start: 0, end: 7, count: 20 }],
      referenceMarks: [{ type: 'line', axis: 'y', value: 10, label: '10' }],
    }, 'en').option([]);
    const histChart = renderChart(histOpt, 500, 260);
    try {
      const refTexts = histChart.displayList.filter(el => el.type === 'tspan' && !el.ignore && String(el.style?.text ?? '') === '10');
      // Only the y-axis tick '10' should remain; the duplicate reference line label '10' is hidden.
      expect(refTexts).toHaveLength(1);
    } finally { histChart.chart.dispose(); }

    const scatterOpt = scatterData({
      kind: 'scatter',
      xLabel: 'X',
      yLabel: 'Y',
      xUnit: 's',
      points: [{ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 7, y: 20 }],
      referenceMarks: [{ type: 'line', axis: 'y', value: 10, label: '10' }],
    }, 'en', 's').option([]);
    const scatterChart = renderChart(scatterOpt, 500, 260);
    try {
      const refTexts = scatterChart.displayList.filter(el => el.type === 'tspan' && !el.ignore && String(el.style?.text ?? '') === '10');
      expect(refTexts).toHaveLength(1);
    } finally { scatterChart.chart.dispose(); }

    // Scientific-scale precision: 5e-10 must NOT match tick 0 when axis step is 1e-9.
    const sciOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['C1', 0], ['C2', 2e-9]] },
    ], {
      horizontal: false,
      referenceMarks: [{ type: 'line', axis: 'y', value: 5e-10, label: '0' }],
    });
    const sciChart = renderChart(sciOpt, 500, 260);
    try {
      const zeros = sciChart.displayList.filter(el => el.type === 'tspan' && !el.ignore && String(el.style?.text ?? '').trim() === '0');
      // Both the y-axis '0' tick AND the reference label '0' at 5e-10 must be painted.
      expect(zeros.length).toBeGreaterThanOrEqual(2);
    } finally { sciChart.chart.dispose(); }
  });

  it('AC6: narrow splitNumber 1 with [-0.001, 3.1] keeps <= 25% empty room, and Pareto MAX_VALUE leaves axis to engine', () => {
    const narrow = stepAlignedEnds(-0.001, 3.1, 1);
    expect(narrow.min).toBeDefined();
    expect(narrow.max).toBeDefined();
    expect(narrow.min!).toBeLessThanOrEqual(-0.001);
    expect(narrow.max!).toBeGreaterThanOrEqual(3.1);
    const span = narrow.max! - narrow.min!;
    const empty = (span - (3.1 - -0.001)) / span;
    expect(empty).toBeLessThanOrEqual(0.25 + 1e-9);

    const maxPareto = paretoData({
      kind: 'pareto',
      items: [{ id: 'a', label: 'A', value: Number.MAX_VALUE }],
    }, 'en', 'ea').option([]) as { yAxis: { min?: number; max?: number; interval?: number }[] };
    const leftY = maxPareto.yAxis[0]!;
    // Must not collapse to min: 0, max: 0!
    expect(leftY.max === 0 && leftY.min === 0).toBe(false);
    if (leftY.max !== undefined) expect(leftY.max).toBeGreaterThanOrEqual(Number.MAX_VALUE);
  });

  it('B2-1: upright value axis thinning keeps 0 and steps evenly from 0 on line, bar, signed, and paired Pareto axes', () => {
    const paintedYTicks = (
      chart: ReturnType<typeof renderChart>,
      side: 'left' | 'right' = 'left',
    ) => {
      const plot = chart.model.getComponent('grid', 0).coordinateSystem!.getRect();
      return chart.displayList
        .filter(el => el.type === 'tspan' && !el.ignore && !el.invisible && el.parent?.anid?.startsWith('label_'))
        .map(el => ({
          text: String(el.style?.text ?? '').trim(),
          val: Number(el.parent!.anid!.slice(6)),
          x: (el.transform?.[4] ?? 0) + Number((el.style as { x?: number })?.x ?? 0),
        }))
        .filter(t => Number.isFinite(t.val) && (side === 'left' ? t.x < plot.x : t.x > plot.x + plot.width))
        .sort((a, b) => a.val - b.val);
    };

    // 1. Line at 550x112 with lowFoot (low plot height of a 550x170 panel): ticks 0..25 thin to 0, 10, 20 (NOT 5, 15, 25).
    const lineOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['C1', 0], ['C2', 25]] },
    ], { horizontal: false, lowFoot: true });
    const lChart = renderChart(lineOpt, 550, 100);
    try {
      const ticks = paintedYTicks(lChart);
      expect(ticks.map(t => t.val)).toContain(0);
      expect(ticks.map(t => t.text)).toEqual(['0', '10', '20']);
    } finally { lChart.chart.dispose(); }

    // 2. Bar at 550x100 with lowFoot (ticks 0..10): thins to 0, 4, 8 (NOT 2, 6, 10).
    const barOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 0], ['C2', 10]] },
    ], { horizontal: false, stacked: false, lowFoot: true });
    const bChart = renderChart(barOpt, 550, 100);
    try {
      const ticks = paintedYTicks(bChart);
      expect(ticks.map(t => t.val)).toContain(0);
      expect(ticks.map(t => t.text)).toEqual(['0', '4', '8']);
    } finally { bChart.chart.dispose(); }

    // 3. Pareto at 550x112: both axes keep the same thinned indices (0%, 40%, 80%).
    const paretoOpt = paretoData({
      kind: 'pareto',
      items: [{ id: 'a', label: 'A', value: 50 }, { id: 'b', label: 'B', value: 30 }, { id: 'c', label: 'C', value: 20 }],
    }, 'en', 'ea').option([], undefined, ['ea']);
    const pChart = renderChart(paretoOpt, 550, 112);
    try {
      const left = paintedYTicks(pChart, 'left');
      const right = paintedYTicks(pChart, 'right');
      expect(right.map(t => t.text)).toEqual(['0%', '40%', '80%']);
      expect(left.map(t => t.val)).toEqual([0, 20, 40]);
    } finally { pChart.chart.dispose(); }

    // 4. Signed axis [-20, 20] at 550x100: 0 stays.
    const signedOpt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', -20], ['C2', 20]] },
    ], { horizontal: false, stacked: false, lowFoot: true });
    const sChart = renderChart(signedOpt, 550, 100);
    try {
      const ticks = paintedYTicks(sChart);
      expect(ticks.map(t => t.val)).toContain(0);
    } finally { sChart.chart.dispose(); }
  });

  it('C5: reference label deduping uses the axis own step, not the thinned tick spacing', () => {
    // Low Frame with ticks 0, 5, 10, 15, 20, 25 -> thinned to 0, 10, 20.
    // Axis step is 5 (tolerance 0.005), so reference at 0.007 labelled '0' must NOT be hidden.
    const opt = frameOption([
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'line', points: [['C1', 0], ['C2', 25]] },
    ], {
      horizontal: false,
      lowFoot: true,
      referenceMarks: [{ type: 'line', axis: 'y', value: 0.007, label: '0' }],
    });
    const r = renderChart(opt, 550, 100);
    try {
      const refLabels = r.displayList.filter(el =>
        el.type === 'tspan' && !el.ignore && !el.invisible
        && String(el.style?.text ?? '').trim() === '0'
        && !el.parent?.anid?.startsWith('label_'),
      );
      expect(refLabels, 'reference label at 0.007 must stay painted when axis step is 5').toHaveLength(1);
    } finally { r.chart.dispose(); }
  });

  it('C6: paired axes with zero at different indices keep the same label heights anchored on the left axis zero', () => {
    const opt = frameOption([
      { id: 'l', name: 'Left', color: 'chart-series-1', kind: 'line', axis: 'left', points: [['C1', 0], ['C2', 25]] },
      { id: 'r', name: 'Right', color: 'chart-series-2', kind: 'line', axis: 'right', points: [['C1', -25], ['C2', 0]] },
    ], {
      horizontal: false,
      lowFoot: true,
      rightAxis: { unit: '%', valueFormat: v => `${v}` },
    });
    const r = renderChart(opt, 550, 100);
    try {
      const plot = r.model.getComponent('grid', 0).coordinateSystem!.getRect();
      const ticksOf = (side: 'left' | 'right') => r.displayList
        .filter(el => el.type === 'tspan' && !el.ignore && !el.invisible && el.parent?.anid?.startsWith('label_'))
        .map(el => ({
          val: Number(el.parent!.anid!.slice(6)),
          x: (el.transform?.[4] ?? 0) + Number((el.style as { x?: number })?.x ?? 0),
          y: (el.transform?.[5] ?? 0) + Number((el.style as { y?: number })?.y ?? 0),
        }))
        .filter(t => Number.isFinite(t.val) && (side === 'left' ? t.x < plot.x : t.x > plot.x + plot.width))
        .sort((a, b) => a.y - b.y);
      const left = ticksOf('left');
      const right = ticksOf('right');
      expect(left.map(t => t.val)).toContain(0);
      expect(left.length).toBeGreaterThanOrEqual(2);
      expect(right.length).toBe(left.length);
      left.forEach((lt, i) => {
        expect(Math.abs(lt.y - right[i]!.y), `paired tick ${i} must align vertically`).toBeLessThanOrEqual(1);
      });
    } finally { r.chart.dispose(); }
  });
});
