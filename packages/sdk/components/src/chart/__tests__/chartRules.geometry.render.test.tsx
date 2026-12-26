// @vitest-environment node
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { BAR_STATUS_OUTLINE, CHART_ECHARTS_THEME, CHART_MARKS } from '../chartMarks';
import { buildDonutOption } from '../donutOption';
import { histogramData } from '../histogram';
import { paretoData } from '../paretoOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { scatterData } from '../scatterOption';
import { topNData } from '../topNBar';
import { installTestMeasure, rooted } from './drawnText';

installTestMeasure();
echarts.use([
  BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart,
  BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent,
  LabelLayout, SVGRenderer,
]);

type Rect = { x: number; y: number; width: number; height: number };
type ZRElement = {
  type: string;
  name?: string;
  anid?: string;
  ignore?: boolean;
  invisible?: boolean;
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

describe('C3: one thin 1px gap between touching pieces', () => {
  it.each([
    { name: 'stacked columns (category)', horizontal: false, xType: 'category' as const, percent: false, values: [[40], [40]] },
    { name: 'stacked rows (category)', horizontal: true, xType: 'category' as const, percent: false, values: [[40], [40]] },
    { name: '100% stacked columns', horizontal: false, xType: 'category' as const, percent: true, values: [[50], [50]] },
    { name: '100% stacked rows', horizontal: true, xType: 'category' as const, percent: true, values: [[50], [50]] },
    { name: 'negative stacked columns', horizontal: false, xType: 'category' as const, percent: false, values: [[-40], [-40]] },
    { name: 'negative stacked rows', horizontal: true, xType: 'category' as const, percent: false, values: [[-40], [-40]] },
    { name: 'stacked columns (time axis)', horizontal: false, xType: 'time' as const, percent: false, values: [[40, 20], [40, 20]] },
  ])('leaves a 1px gap inside the farther piece for $name and keeps gap clickable', ({ horizontal, xType, percent, values }) => {
    const xs = xType === 'time' ? ['2026-11-16T00:00:00', '2026-11-16T01:00:00'] : ['C1'];
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: xs.map((x, i) => [x, itemAt(itemAt(values, 0), i)]) },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: xs.map((x, i) => [x, itemAt(itemAt(values, 1), i)]) },
    ];
    const option = frameOption(series, { horizontal, xType, stacked: true, explicitStack: xType === 'time', percent });
    const { chart, model } = renderChart(option, 600, 300);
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
      if (horizontal) {
        // Base stays on 0, outer end stays at total, 1px gap between pieces.
        if (positive) {
          expect(first.box.x).toBeCloseTo(baseCoord, 1);
          expect(second.box.x + second.box.width).toBeCloseTo(totalCoord, 1);
          expect(second.box.x - (first.box.x + first.box.width)).toBeCloseTo(1, 1);
          const gapX = first.box.x + first.box.width + 0.5;
          const midY = first.box.y + first.box.height / 2;
          expect(first.el.contain!(gapX, midY) || second.el.contain!(gapX, midY)).toBe(true);
        } else {
          expect(first.box.x + first.box.width).toBeCloseTo(baseCoord, 1);
          expect(second.box.x).toBeCloseTo(totalCoord, 1);
          expect(first.box.x - (second.box.x + second.box.width)).toBeCloseTo(1, 1);
          const gapX = second.box.x + second.box.width + 0.5;
          const midY = first.box.y + first.box.height / 2;
          expect(first.el.contain!(gapX, midY) || second.el.contain!(gapX, midY)).toBe(true);
        }
      } else {
        if (positive) {
          expect(first.box.y + first.box.height).toBeCloseTo(baseCoord, 1);
          expect(second.box.y).toBeCloseTo(totalCoord, 1);
          expect(first.box.y - (second.box.y + second.box.height)).toBeCloseTo(1, 1);
          const midX = first.box.x + first.box.width / 2;
          const gapY = second.box.y + second.box.height + 0.5;
          expect(first.el.contain!(midX, gapY) || second.el.contain!(midX, gapY)).toBe(true);
        } else {
          expect(first.box.y).toBeCloseTo(baseCoord, 1);
          expect(second.box.y + second.box.height).toBeCloseTo(totalCoord, 1);
          expect(second.box.y - (first.box.y + first.box.height)).toBeCloseTo(1, 1);
          const midX = first.box.x + first.box.width / 2;
          const gapY = first.box.y + first.box.height + 0.5;
          expect(first.el.contain!(midX, gapY) || second.el.contain!(midX, gapY)).toBe(true);
        }
      }
    } finally { chart.dispose(); }
  });

  it('takes no pixel from a stacked piece thinner than 6px and keeps status ring whole on the trimmed rectangle', () => {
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
      const seriesA: Rect[] = [];
      const seriesB: Rect[] = [];
      model.eachSeries(s => {
        if (s.id === 'a') {
          seriesA.push(normalizeRect(s.getData().getItemLayout(0) as Rect));
          seriesA.push(normalizeRect(s.getData().getItemLayout(1) as Rect));
        } else if (s.id === 'b') {
          seriesB.push(normalizeRect(s.getData().getItemLayout(0) as Rect));
          seriesB.push(normalizeRect(s.getData().getItemLayout(1) as Rect));
        }
      });
      // C1: B is tall (>= 6px) -> 1px gap between A and B.
      expect(itemAt(seriesA, 0).y - (itemAt(seriesB, 0).y + itemAt(seriesB, 0).height)).toBeCloseTo(1, 1);
      // C2: B is thin (< 6px) -> 0px gap between A and B.
      expect(itemAt(seriesB, 1).height).toBeLessThan(6);
      expect(itemAt(seriesA, 1).y - (itemAt(seriesB, 1).y + itemAt(seriesB, 1).height)).toBeCloseTo(0, 1);

      // Status ring on C1's B shares the EXACT trimmed rectangle (one rectangle).
      const b0 = itemAt(seriesB, 0);
      const statusStrokes = displayList.filter(el => el.name === BAR_STATUS_OUTLINE && !el.ignore);
      const ringsForB0 = statusStrokes.filter(el => {
        const s = el.shape as Rect | undefined;
        return s && Math.abs(s.x - b0.x) < 5;
      });
      // Outer status border is drawn after the inner backing.
      const ringForB0 = ringsForB0.at(-1);
      expect(ringForB0).toBeDefined();
      const lw = Number(ringForB0!.style?.lineWidth ?? 0);
      const shape = ringForB0!.shape as Rect;
      // Outer bottom edge of status ring equals trimmed bottom edge of b0 (NOT untrimmed b0.y + b0.height + 1).
      expect(shape.y + shape.height + lw / 2).toBeCloseTo(b0.y + b0.height, 1);
      expect(shape.y - lw / 2).toBeCloseTo(b0.y, 1);
    } finally { chart.dispose(); }
  });

  it('applies 1px gap across a null/0 middle series and omits gap on startAlign lanes', () => {
    const series: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['C1', 40]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['C1', null]] },
      { id: 'c', name: 'C', color: 'chart-series-3', kind: 'bar', points: [['C1', 40]] },
    ];
    const opt = frameOption(series, { horizontal: false, stacked: true });
    const { chart, model } = renderChart(opt, 600, 300);
    try {
      let aBox: Rect | undefined;
      let cBox: Rect | undefined;
      model.eachSeries(s => {
        if (s.id === 'a') aBox = normalizeRect(s.getData().getItemLayout(0) as Rect);
        if (s.id === 'c') cBox = normalizeRect(s.getData().getItemLayout(0) as Rect);
      });
      expect(aBox!.y - (cBox!.y + cBox!.height)).toBeCloseTo(1, 1);
    } finally { chart.dispose(); }

    // startAlign lanes stand apart -> no gap taken from lane B.
    const laneSeries: ChartSeries[] = [
      { id: 'a', name: 'A', color: 'chart-series-1', kind: 'bar', points: [['R1', 20], ['R2', 50]] },
      { id: 'b', name: 'B', color: 'chart-series-2', kind: 'bar', points: [['R1', 30], ['R2', 30]] },
    ];
    const laneOpt = frameOption(laneSeries, { horizontal: true, stacked: true, startAlign: true });
    const { chart: lc, model: lm } = renderChart(laneOpt, 600, 260);
    try {
      let b0: Rect | undefined;
      let b1: Rect | undefined;
      lm.eachSeries(s => {
        if (s.id === 'b') {
          b0 = normalizeRect(s.getData().getItemLayout(0) as Rect);
          b1 = normalizeRect(s.getData().getItemLayout(1) as Rect);
        }
      });
      // Both lane B bars start at the exact same lane x (no 1px trim on R2 even where A reaches the lane start).
      expect(b0!.x).toBeCloseTo(b1!.x, 1);
    } finally { lc.dispose(); }
  });

  it('draws donut slices with 1px gap at real radius, skips thin slices (<6px rim), uses square corners, and keeps gap clickable', () => {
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
    const { chart, model } = renderChart(opt, 400, 300);
    try {
      let layouts: { startAngle: number; endAngle: number; r: number; r0: number; cx: number; cy: number; clockwise: boolean }[] = [];
      let els: ZRElement[] = [];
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
      // Square corners (borderRadius 0).
      const cr = els[0]?.shape?.cornerRadius;
      const radii = Array.isArray(cr) ? cr : [Number(cr ?? 0)];
      expect(radii.every(r => r === 0)).toBe(true);
      // Between s0 and s1 (both >= 6px arc): 1px gap at outer rim r.
      const gap01Px = Math.abs(s1.startAngle - s0.endAngle) * s1.r;
      expect(gap01Px).toBeCloseTo(1, 1);
      // s2 is 0.5% -> outer arc < 6px -> gives up 0px of its own (touches s1's endAngle).
      const arc2 = Math.abs(s2.endAngle - s2.startAngle) * s2.r;
      expect(arc2).toBeLessThan(6);
      expect(Math.abs(s2.startAngle - s1.endAngle) * s2.r).toBeCloseTo(0, 1);
      // Click in the 1px gap between s0 and s1 hits one of them.
      const midAngle = (s0.endAngle + s1.startAngle) / 2;
      const midR = (s1.r0 + s1.r) / 2;
      const gx = s1.cx + Math.cos(midAngle) * midR;
      const gy = s1.cy + Math.sin(midAngle) * midR;
      expect(els[0]!.contain!(gx, gy) || els[1]!.contain!(gx, gy)).toBe(true);
    } finally { chart.dispose(); }
  });

  it('leaves a 1px gap between touching histogram bins, skips thin bins (<6px), keeps square corners, and keeps gap clickable', () => {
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
    const { chart, model } = renderChart(opt, 600, 300);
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
      // b0 and b1 touch and b1 >= 6px -> 1px gap.
      expect(b1.box.x - (b0.box.x + b0.box.width)).toBeCloseTo(1, 1);
      // b2 is thin (< 6px) -> gives up 0px of its own.
      expect(b2.box.width).toBeLessThan(6);
      expect(b2.box.x - (b1.box.x + b1.box.width)).toBeCloseTo(0, 1);
      // b3 does not touch b2 -> full width without extra 1px trim.
      expect(b3.box.width).toBeCloseTo(b0.box.width, 1);
      // Square corners.
      expect(b0.el.shape?.r).toBeUndefined();
      // Click in the 1px gap between b0 and b1 hits one of them.
      const gapX = b0.box.x + b0.box.width + 0.5;
      const midY = b1.box.y + b1.box.height / 2;
      expect(b0.el.contain!(gapX, midY) || b1.el.contain!(gapX, midY)).toBe(true);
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
