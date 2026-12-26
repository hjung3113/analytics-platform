// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, onTestFinished } from 'vitest';
import { bars, marks, pointKey, rows, type Mark } from './barSelectionCases';
import { buildChartOption, resolveChartPalette, selectedPointLabelKey, type ChartOptionInput } from '../buildChartOption';
import { applyOption } from '../EChartImpl';
import { baselineInput } from '../__fixtures__/baselineInput';
import { chartColorContrast, chartPointKey } from '../chartStatus';
import { chartEChartsTheme, chartFontFamily, CHART_MARKS } from '../chartMarks';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { resolveRowTotals, type LabelRect } from '../chartValueLabels';
import { seriesExtremes } from '../chartLanes';
import { projectStackShares } from '../analysisChartGeometry';

echarts.use([BarChart, CustomChart, LineChart, ScatterChart, GridComponent, DataZoomComponent, BrushComponent, ToolboxComponent, TooltipComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, SVGRenderer]);

// Shipped blue and violet accents, plus series-1, series-2 and the consumer's violet accent fill.
const paints = { blue: 'rgb(20,40,160)', violet: 'rgb(99,91,206)', series: 'rgb(46,107,217)', neighbor: 'rgb(11,127,117)',
  surface: 'rgb(255,255,255)', text: 'rgb(16,24,40)', min: 'rgb(87,130,43)', max: 'rgb(196,40,28)' };
// The SDK ships accent themes on light surfaces. These dark tokens are synthetic.
const surfaces = {
  light: { card: paints.surface, text: paints.text, blue: paints.blue, violet: paints.violet },
  dark: { card: 'rgb(24,30,43)', text: 'rgb(245,247,251)', blue: 'rgb(118,164,255)', violet: 'rgb(185,166,255)' },
};
const WIDTH = 760;
const HEIGHT = 360;
const printed = (value: number, unit = 'W') => `${value.toFixed(0)} ${unit}`;
const geometry = chartEChartsTheme();

type Shape = LabelRect & { r?: number | number[]; x1?: number; x2?: number; y1?: number; y2?: number };
type Painted = {
  type: string; ignore?: boolean; invisible?: boolean; shape?: Shape; __clipPaths?: Painted[]; style: { text?: string; fill?: string; stroke?: string; lineWidth?: number; lineDash?: number[]; opacity?: number };
  getBoundingRect: () => LabelRect; getComputedTransform: () => number[] | null;
};
type Model = { getSeriesByIndex: (index: number) => { getData: () => {
  getItemGraphicEl: (i: number) => Painted | undefined; getItemLayout: (i: number) => Shape; indexOfRawIndex: (i: number) => number;
} }; getComponent: (name: string) => { coordinateSystem: { getRect: () => LabelRect } } };

function normalized(color: string | undefined) {
  if (!color) return '';
  if (/^#[\da-f]{3}$/i.test(color)) {
    color = `#${[...color.slice(1)].map(channel => channel.repeat(2)).join('')}`;
  }
  if (/^#[\da-f]{6}$/i.test(color)) {
    return `rgb(${[1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16)).join(',')})`;
  }
  return color.replace(/\s/g, '');
}
function contains(outer: LabelRect, inner: LabelRect) {
  const epsilon = 0.01;
  return outer.x - epsilon <= inner.x && outer.y - epsilon <= inner.y
    && outer.x + outer.width + epsilon >= inner.x + inner.width && outer.y + outer.height + epsilon >= inner.y + inner.height;
}
function atPoint(element: Painted) {
  const { x, y, width, height } = element.getBoundingRect();
  const t = element.getComputedTransform();
  return { x: x + (t?.[4] ?? 0), y: y + (t?.[5] ?? 0), width, height };
}

function input(mark: Mark, { sign = 1, value = 61, theme = 'blue', surface = 'light', fill = 'series', selected = true, width = WIDTH,
  overrides = {} }: { sign?: number; value?: number | null; theme?: 'blue' | 'violet'; surface?: keyof typeof surfaces; fill?: 'series' | 'consumer' | 'light';
  selected?: boolean; width?: number; overrides?: Partial<ChartOptionInput> } = {}) {
  const displayed = bars(mark, { sign, value, color: ({ series: 'chart-series-1', consumer: 'accent-primary', light: 'surface-card' } as const)[fill] });
  const palette = resolveChartPalette(displayed);
  const colors = surfaces[surface];
  const color = { series: paints.series, consumer: colors[theme], light: colors.card }[fill];
  return baselineInput({
    displayed, categories: rows, stacked: mark.stacked, horizontal: mark.horizontal, startAlign: mark.lanes,
    chartWidth: width, rowPitch: undefined, activeCategory: undefined, extremes: undefined, markLines: undefined,
    unit: 'kW', valueFormat: v => v.toFixed(2),
    selectedPointKeys: selected ? [pointKey(mark.slot, 'Alpha')] : [],
    selectedPointText: selected && value !== null ? new Map([[selectedPointLabelKey(`s${mark.slot}`, 0), printed(value * sign)]]) : undefined,
    palette: { ...palette, selection: colors[theme], labelSurface: colors.card, totalText: colors.text,
      minMax: { min: paints.min, max: paints.max, neutral: paints.text },
      series: displayed.map((_, i) => ({ fill: i === mark.slot ? color : paints.neighbor, stroke: i === mark.slot ? color : paints.neighbor })) },
    ...overrides,
  });
}

function draw(i: ChartOptionInput, { height = HEIGHT, axis, hover = false }: { height?: number; axis?: { min?: number; max?: number }; hover?: boolean } = {}) {
  const chart = echarts.init(null, geometry, { renderer: 'svg', ssr: true, width: i.chartWidth, height });
  const set = (next: ChartOptionInput) => chart.setOption({ ...buildChartOption(next), animation: false }, { notMerge: true });
  set(i);
  if (axis) chart.setOption(i.horizontal ? { xAxis: axis } : { yAxis: axis });
  const model = () => (chart as unknown as { getModel: () => Model }).getModel();
  const display = () => (chart.getZr().storage.getDisplayList(true) as unknown as Painted[]).filter(el => !el.ignore && !el.invisible);
  const datum = (id: string, rawIndex = 0) => {
    const series = (chart.getOption() as { series: { id: string }[] }).series;
    const data = model().getSeriesByIndex(series.findIndex(s => s.id === id)).getData();
    const index = data.indexOfRawIndex(rawIndex);
    return { element: data.getItemGraphicEl(index), layout: data.getItemLayout(index) };
  };
  if (hover) chart.dispatchAction({ type: 'highlight', seriesId: 's0', dataIndex: 0 });
  return { chart, set, datum, display, plot: () => model().getComponent('grid').coordinateSystem.getRect(),
    svg: () => chart.renderToSVGString() };
}
type Drawn = ReturnType<typeof draw>;

function visibleText(drawn: Drawn, text: string) {
  const elements = drawn.display().filter(el => el.style.text === text);
  expect(elements).toHaveLength(1);
  expect(drawn.svg()).toContain(`>${text}</text>`);
  return elements[0]!;
}

const stackCases = marks.filter(mark => mark.stacked).flatMap(mark =>
  (mark.lanes ? [1] : [1, -1]).map(sign => ({ mark, sign, name: `${mark.name}/${sign > 0 ? 'positive' : 'negative'}` })));
const rect = (drawn: Drawn, mark: Mark) => drawn.datum(`s${mark.slot}`).layout;
const boundsOf = ({ x, y, width, height }: LabelRect) => ({ x: Math.min(x, x + width), y: Math.min(y, y + height),
  width: Math.abs(width), height: Math.abs(height) });

it.each(stackCases)('bar-paint/$name/inside', ({ mark, sign }) => {
  const drawn = draw(input(mark, { sign }));
  const unselected = draw(input(mark, { sign, selected: false }));
  try {
    const label = visibleText(drawn, printed(61 * sign));
    expect.soft(contains(boundsOf(rect(drawn, mark)), atPoint(label))).toBe(true);
    expect(rect(drawn, mark)).toEqual(rect(unselected, mark));
    expect(chartColorContrast(normalized(label.style.fill), paints.series)).toBeGreaterThanOrEqual(4.5);
    const neighbor = boundsOf(drawn.datum(`s${1 - mark.slot}`).layout);
    expect(contains(neighbor, atPoint(label))).toBe(false);
    const backs = drawn.display().filter(el => normalized(el.style.fill) === paints.surface && el.type !== 'tspan' && contains(atPoint(el), atPoint(label)));
    expect(backs).toHaveLength(0);
  } finally { drawn.chart.dispose(); unselected.chart.dispose(); }
});

it.each(stackCases)('bar-paint/$name/backed', ({ mark, sign }) => {
  const drawn = draw(input(mark, { sign, value: 1, width: 370 }));
  try {
    const text = `${input(mark).displayed[mark.slot]!.name} ${printed(sign)}`;
    const found = drawn.display().find(el => el.style.text === text || el.style.text === printed(sign));
    // At this width the production axis can leave too little room after the stack.
    if (!found) {
      expect(outlineAt(drawn, drawn.datum(`s${mark.slot}`).element!.shape!, paints.blue)).toHaveLength(1);
      return;
    }
    const box = atPoint(visibleText(drawn, found.style.text!));
    const back = drawn.display().find(el => el.type === 'rect' && normalized(el.style.fill) === paints.surface && contains(atPoint(el), box));
    expect(back).toBeDefined();
    expect(contains(drawn.plot(), atPoint(back!))).toBe(true);
    expect(overlaps(atPoint(back!), boundsOf(rect(drawn, mark)))).toBe(false);
  } finally { drawn.chart.dispose(); }
});

const contrastCases = marks.flatMap(mark => (['blue', 'violet'] as const).flatMap(theme =>
  (['light', 'dark'] as const).flatMap(surface => (['series', 'consumer', 'light'] as const).flatMap(fill =>
    [false, true].map(hover => ({ mark, theme, surface, fill, hover, name: `${mark.name}/${theme}/${surface}/${fill}/${hover ? 'hover' : 'rest'}` }))))));

function outlineAt(drawn: Drawn, native: Shape, stroke: string) {
  const bar = boundsOf(native);
  const width = CHART_MARKS.heatmapCompactSelectionWidth + 2 * CHART_MARKS.heatmapCompactSelectionHalo;
  const perimeter = { x: bar.x - width / 2, y: bar.y - width / 2, width: bar.width + width, height: bar.height + width };
  return drawn.display().filter(el => el.type === 'rect' && normalized(el.style.stroke) === normalized(stroke)
    && el.style.fill === 'none' && el.shape && contains(el.shape, perimeter) && contains(perimeter, el.shape));
}

it.each(contrastCases)('bar-paint/$name/contrast', ({ mark, theme, surface, fill, hover }) => {
  const i = input(mark, { theme, surface, fill });
  const drawn = draw(i);
  const id = `s${mark.slot}`;
  try {
    if (hover) {
      drawn.chart.dispatchAction({ type: 'highlight', seriesId: id, dataIndex: 0 });
      // SVG SSR does not schedule the browser frame that applies ECharts' interactive states.
      drawn.chart.getZr().animation.trigger('frame');
    }
    const bar = drawn.datum(id).element!;
    const actualFill = normalized(bar.style.fill);
    expect(actualFill).toBe(normalized(i.palette.series[mark.slot]!.fill));
    if (hover) expect(bar.style.opacity ?? 1).toBe(1);
    const accents = outlineAt(drawn, bar.shape!, i.palette.selection);
    const surfaces = outlineAt(drawn, bar.shape!, i.palette.labelSurface);
    expect(accents, 'rendered accent on the native bar perimeter').toHaveLength(1);
    expect(surfaces, 'card stroke on both sides of the visible accent').toHaveLength(1);
    const [ring] = accents;
    const [halo] = surfaces;
    expect(ring!.style.lineWidth).toBe(CHART_MARKS.heatmapCompactSelectionWidth);
    expect(halo!.style.lineWidth).toBe(CHART_MARKS.heatmapCompactSelectionWidth + 2 * CHART_MARKS.heatmapCompactSelectionHalo);
    const order = drawn.display();
    expect(order.indexOf(halo!)).toBeLessThan(order.indexOf(ring!));
    expect(chartColorContrast(normalized(ring!.style.stroke), normalized(i.palette.labelSurface))).toBeGreaterThanOrEqual(3);
    expect(Math.max(chartColorContrast(normalized(halo!.style.stroke), actualFill),
      chartColorContrast(normalized(ring!.style.stroke), actualFill))).toBeGreaterThanOrEqual(3);
    expect(drawn.svg()).toContain(`stroke="${i.palette.selection}"`);
  } finally { drawn.chart.dispose(); }
});

const geometryCases = marks.flatMap(mark => (mark.lanes ? [1] : [1, -1]).map(sign => ({
  mark, sign, name: `${mark.name}/${sign > 0 ? 'positive' : 'negative'}`,
})));
it.each(marks)('bar-paint/$name/violet/light/consumer-midtone/rest/contrast', mark => {
  const i = input(mark, { theme: 'violet' });
  const fill = 'rgb(162,162,162)';
  i.palette.series[mark.slot] = { fill, stroke: fill };
  const drawn = draw(i);
  try {
    const { shape } = drawn.datum(`s${mark.slot}`).element!;
    const native = boundsOf(shape!);
    const strokes = drawn.display().filter(el => el.type === 'rect' && el.shape && el.style.fill === 'none'
      && contains(el.shape, native) && overlaps(el.shape, native));
    for (const color of [i.palette.selection, i.palette.labelSurface]) {
      expect(chartColorContrast(color, fill)).toBeLessThan(3);
      expect(strokes.some(el => normalized(el.style.stroke) === normalized(color))).toBe(true);
    }
    expect(strokes.some(el => chartColorContrast(normalized(el.style.stroke), fill) >= 3),
      'the visible inner edge is distinguishable against the consumer fill').toBe(true);
  } finally { drawn.chart.dispose(); }
});

it.each(geometryCases)('bar-paint/$name/unchanged-fill', ({ mark, sign }) => {
  for (const value of [61, 1]) {
    const i = input(mark, { sign, value });
    const drawn = draw(i);
    const baseline = draw(input(mark, { sign, value, selected: false }));
    try {
      const native = drawn.datum(`s${mark.slot}`).element!;
      const original = baseline.datum(`s${mark.slot}`).element!;
      expect.soft(native.shape).toMatchObject(original.shape!);
      const [ring] = outlineAt(drawn, original.shape!, i.palette.selection);
      expect(ring, 'one complete rectangular perimeter').toBeDefined();
      const radius = (r: Shape['r']) => r || [0, 0, 0, 0];
      expect(radius(ring!.shape!.r)).toEqual(radius(original.shape!.r));
      const order = drawn.display();
      for (const s of i.displayed) expect(order.indexOf(ring!)).toBeGreaterThan(order.indexOf(drawn.datum(s.id).element!));
      const halo = outlineAt(drawn, original.shape!, i.palette.labelSurface)[0]!;
      const { x, y, width, height } = halo.shape!;
      const stroke = halo.style.lineWidth!;
      const painted = { x: x - stroke / 2, y: y - stroke / 2, width: width + stroke, height: height + stroke };
      expect(halo.__clipPaths?.every(clip => contains(clip.shape!, painted)) ?? true).toBe(true);
    } finally { drawn.chart.dispose(); baseline.chart.dispose(); }
  }
});

it.each([
  { sign: 1, theme: 'blue', name: 'positive' },
  { sign: -1, theme: 'blue', name: 'negative' },
  { sign: 1, theme: 'violet', name: 'consumer-midtone' },
] as const)('bar-paint/bar-v/$name/ordinary-label-clearance', ({ sign, theme }) => {
  const i = input(marks[0], { sign, theme });
  if (theme === 'violet') i.palette.series[0] = { fill: 'rgb(162,162,162)', stroke: 'rgb(162,162,162)' };
  const drawn = draw(i);
  try {
    const bar = boundsOf(drawn.datum('s0').element!.shape!);
    const label = atPoint(visibleText(drawn, printed(61 * sign)));
    const halo = drawn.display().find(el => el.type === 'rect' && el.style.stroke === i.palette.labelSurface
      && el.style.fill === 'none' && el.shape && contains(el.shape, bar))!;
    expect(halo).toBeDefined();
    // Past the end of its bar: above a positive one, below a negative one.
    const clearance = sign > 0 ? halo.shape!.y - halo.style.lineWidth! / 2 - (label.y + label.height)
      : label.y - (halo.shape!.y + halo.shape!.height + halo.style.lineWidth! / 2);
    const nativeLabelDistance = 5; // ECharts 6.1 labelStyle default
    expect(clearance).toBeGreaterThanOrEqual(nativeLabelDistance - 0.01);
  } finally { drawn.chart.dispose(); }
});

it.each(marks)('bar-paint/$name/exact-point-status/contrast', mark => {
  const i = input(mark, { overrides: { exactPointOutline: true,
    statuses: new Map([[pointKey(mark.slot, 'Alpha'), { tone: 'warning', label: 'Attention', marker: '◆' }]]) } });
  const drawn = draw(i, { axis: mark.horizontal ? undefined : { max: 360 } });
  try {
    const bar = drawn.datum(`s${mark.slot}`).element!;
    const fill = normalized(bar.style.fill);
    expect(outlineAt(drawn, bar.shape!, paints.blue)).toHaveLength(1);
    expect(outlineAt(drawn, bar.shape!, paints.surface)).toHaveLength(1);
    expect(chartColorContrast(paints.surface, fill)).toBeGreaterThanOrEqual(3);
    expect(drawn.display().some(el => el.type === 'rect' && el.shape && contains(boundsOf(bar.shape!), el.shape)
      && el.style.fill === 'none' && (el.style.lineWidth ?? 0) > 0)).toBe(true);
    visibleText(drawn, '◆');
    if (mark.stacked) {
      const shown = drawn.display().filter(el => el.style.text === printed(61) || el.style.text === `Series ${mark.slot} ${printed(61)}`);
      expect(shown).toHaveLength(1);
    }
  } finally { drawn.chart.dispose(); }
});

it.each(['segment', 'total', 'both'] as const)('bar-paint/stack-h-inner/$0/preserves-labels', valueLabels => {
  const mark = marks[4];
  const initial = input(mark);
  const totals = resolveRowTotals({ displayed: initial.displayed, categories: rows, mayClientSum: true, allShown: true });
  const drawn = draw({ ...initial, valueLabels, totals });
  try {
    const box = atPoint(visibleText(drawn, printed(61)));
    expect(contains(boundsOf(rect(drawn, mark)), box)).toBe(true);
    expect(drawn.svg().includes('>83.00</text>')).toBe(valueLabels !== 'total');
    expect(drawn.svg().includes('>165.00</text>')).toBe(valueLabels !== 'segment');
    if (valueLabels !== 'total') expect(drawn.svg().match(/>61\.00<\/text>/g) ?? []).toHaveLength(0);
    drawn.chart.resize({ width: 270, height: HEIGHT });
    expect(drawn.svg().includes('>165.00</text>')).toBe(valueLabels !== 'segment');
    const selectedText = drawn.display().find(el => el.style.text === printed(61) || el.style.text === `Series 0 ${printed(61)}`);
    if (selectedText) expect(contains(drawn.plot(), atPoint(selectedText))).toBe(true);
    expect(outlineAt(drawn, drawn.datum('s0').element!.shape!, paints.blue)).toHaveLength(1);
  } finally { drawn.chart.dispose(); }
});

it.each(marks.flatMap(mark => ['null', 'zero', 'inapplicable', 'filtered'].map(datum => ({ mark, datum, name: mark.name }))))(
  'bar-paint/$name/$datum/no-phantom-selection', ({ mark, datum }) => {
    const i = input(mark, { value: datum === 'zero' ? 0 : datum === 'filtered' ? 61 : null });
    if (datum === 'inapplicable') i.displayed[mark.slot]!.notApplicable = new Set(['Alpha']);
    if (datum === 'filtered') {
      i.startAlign = false; // start-align has its own viewport and disables the range controls.
      i.zoom = [50, 100];
    }
    const drawn = draw(i);
    try {
      // M1 (#4560): unstacked and startAlign-lane 0 bars draw a 2px baseline stub and are selectable like any bar; stacked 0 pieces stay unselectable.
      const zeroStub = datum === 'zero' && (!mark.stacked || Boolean(i.startAlign));
      if (zeroStub) {
        expect(drawn.svg()).toContain(`stroke="${paints.blue}"`);
      } else {
        expect(drawn.svg()).not.toContain(`>${printed(datum === 'zero' ? 0 : 61)}</text>`);
        expect(drawn.svg()).not.toContain(`stroke="${paints.blue}"`);
      }
    } finally { drawn.chart.dispose(); }
  });

it('bar-paint/stack-h-outer/min-max-and-highlight/preserves-labels', () => {
  const mark = marks[5];
  const i = input(mark, { overrides: { exactPointOutline: true, highlightedValues: ['Alpha'] } });
  i.extremes = seriesExtremes(i.displayed);
  const drawn = draw(i);
  try {
    const markShape = drawn.datum('s1').element!;
    const min = drawn.datum('s1', 2).element!;
    const max = drawn.datum('s1', 1).element!;
    expect(normalized(min.style.stroke)).toBe(paints.min);
    expect(normalized(max.style.stroke)).toBe(paints.max);
    expect(drawn.svg()).toContain('stroke-dasharray=');
    expect(contains(boundsOf(markShape.shape!), atPoint(visibleText(drawn, printed(61))))).toBe(true);
  } finally { drawn.chart.dispose(); }
});

it.each(stackCases.filter(({ mark, sign }) => !mark.lanes && sign > 0))('bar-paint/$name/percent/preserves-labels', ({ mark }) => {
  const initial = input(mark);
  const shares = projectStackShares([...initial.displayed]);
  if (shares.kind !== 'shares') throw new Error('Fixture requires non-negative data');
  const percentage = shares.displayed[mark.slot]!.points[0]![1]!.toFixed(0);
  const text = `${percentage} %`;
  const drawn = draw({ ...initial, displayed: shares.displayed, percent: true, unit: '%', valueLabels: mark.horizontal ? 'segment' : undefined,
    selectedPointText: new Map([[selectedPointLabelKey(`s${mark.slot}`, 0), text]]) });
  try {
    const label = visibleText(drawn, text);
    expect(contains(boundsOf(rect(drawn, mark)), atPoint(label))).toBe(true);
    expect(drawn.svg()).not.toContain(`>${printed(61)}</text>`);
  } finally { drawn.chart.dispose(); }
});

it.each([marks[3], marks[5]])('bar-paint/$name/signed-split/preserves-labels', mark => {
  const initial = input(mark);
  const values = [48, -49, 61, -62];
  const displayed = values.map((value, slot) => ({
    ...initial.displayed[slot % 2]!, id: `s${slot}`, points: rows.map((x): [string, number] => [x, value]),
  }));
  const palette = { ...initial.palette, series: [...initial.palette.series, ...initial.palette.series] };
  const drawn = draw({ ...initial, displayed, palette, selectedPointKeys: [pointKey(2, 'Alpha'), pointKey(3, 'Alpha')],
    selectedPointText: new Map(values.map((value, slot) => [selectedPointLabelKey(`s${slot}`, 0), printed(value)])) });
  try {
    const axis = mark.horizontal ? 'x' : 'y';
    const span = mark.horizontal ? 'width' : 'height';
    const positive = drawn.datum('s2').layout;
    const negative = drawn.datum('s3').layout;
    const posSign = Math.sign(positive[span]);
    const negSign = Math.sign(negative[span]);
    expect(positive[axis]).toBeCloseTo(drawn.datum('s0').layout[axis] + drawn.datum('s0').layout[span] + posSign * CHART_MARKS.pieceGap);
    expect(negative[axis]).toBeCloseTo(drawn.datum('s1').layout[axis] + drawn.datum('s1').layout[span] + negSign * CHART_MARKS.pieceGap);
    expect(posSign).toBe(-negSign);
    expect(contains(boundsOf(positive), atPoint(visibleText(drawn, printed(61))))).toBe(true);
    expect(contains(boundsOf(negative), atPoint(visibleText(drawn, printed(-62))))).toBe(true);
  } finally { drawn.chart.dispose(); }
});

it('bar-paint/stack-h-inner/partially-clipped/preserves-labels', () => {
  const mark = marks[4];
  const i = input(mark, { overrides: { valueLabels: 'segment' } });
  const drawn = draw(i);
  try {
    drawn.chart.setOption({ xAxis: { min: 55, max: 200 } });
    const label = atPoint(visibleText(drawn, `Series 0 ${printed(61)}`));
    expect(contains(drawn.plot(), label)).toBe(true);
    const outline = outlineAt(drawn, drawn.datum('s0').layout, paints.blue)[0]!;
    expect(outline.__clipPaths?.[0]?.shape?.x).toBeCloseTo(drawn.plot().x);
    const back = drawn.display().find(el => el.type === 'rect' && normalized(el.style.fill) === paints.surface && contains(atPoint(el), label));
    expect(back).toBeDefined();
    expect(contains(drawn.plot(), atPoint(back!))).toBe(true);
    drawn.chart.setOption({ xAxis: { min: 65, max: 200 } });
    expect(drawn.svg()).not.toContain(`${printed(61)}</text>`);
    expect(drawn.display().some(el => el.style.stroke === paints.blue)).toBe(false);
  } finally { drawn.chart.dispose(); }
});

it.each([false, true])('bar-paint/stack-v-time/explicit=%s/preserves-labels', explicitStack => {
  const mark = marks[3];
  const initial = input(mark);
  const time = rows.map((_, index) => `2026-11-0${index + 1}T00:00:00`);
  const displayed = initial.displayed.map(series => ({ ...series, points: series.points.map(([, n], index): [string, number | null] => [time[index]!, n]) }));
  const drawn = draw({ ...initial, displayed, xType: 'time', categories: [], explicitStack,
    selectedPointKeys: [chartPointKey({ seriesId: `s${mark.slot}`, x: time[0]! })] });
  try {
    const text = visibleText(drawn, printed(61));
    expect(contains(boundsOf(rect(drawn, mark)), atPoint(text))).toBe(true);
  } finally { drawn.chart.dispose(); }
});

it('bar-paint/stack-h-inner/thin-band/preserves-labels', () => {
  const mark = marks[4];
  const i = input(mark);
  const drawn = draw(i, { height: 112 });
  try {
    expect(drawn.svg()).not.toContain(`${printed(61)}</text>`);
    expect(outlineAt(drawn, drawn.datum('s0').element!.shape!, paints.blue)).toHaveLength(1);
    expect(drawn.display().some(el => el.type === 'rect' && normalized(el.style.fill) === paints.surface)).toBe(false);
  } finally { drawn.chart.dispose(); }
});

function overlaps(a: LabelRect, b: LabelRect) {
  return a.x < b.x + b.width - 0.01 && a.x + a.width > b.x + 0.01
    && a.y < b.y + b.height - 0.01 && a.y + a.height > b.y + 0.01;
}

const fallbackCases = stackCases.flatMap(test => (['full', 'short', 'none', 'neighbor', 'total', 'multiple'] as const)
  .map(room => ({ ...test, room, name: `${test.name}/${room}` })));

it.each(fallbackCases)('bar-paint/$name/clear-fallback', ({ mark, sign, room }) => {
  const i = input(mark, { sign, value: 1 });
  if (room === 'short') i.displayed[mark.slot]!.name = 'A deliberately long equipment alarm series name for the narrow plot with limited room beyond the visible selection';
  if (room === 'neighbor') {
    i.valueLabels = 'segment';
    i.displayed.forEach(series => { series.points[1] = ['Beta', 28 * sign]; });
    if (!mark.horizontal) {
      i.selectedPointKeys = [...i.selectedPointKeys!, pointKey(mark.slot, 'Beta')];
      i.selectedPointText = new Map([...i.selectedPointText!, [selectedPointLabelKey(`s${mark.slot}`, 1), printed(28 * sign)]]);
    }
  }
  if (room === 'total') {
    i.valueLabels = 'both';
    i.totals = resolveRowTotals({ displayed: i.displayed, categories: rows, mayClientSum: true, allShown: true });
  }
  if (room === 'multiple') {
    i.displayed[mark.slot]!.points[1] = ['Beta', 2 * sign];
    i.selectedPointKeys = [...i.selectedPointKeys!, pointKey(mark.slot, 'Beta')];
    i.selectedPointText = new Map([...i.selectedPointText!, [selectedPointLabelKey(`s${mark.slot}`, 1), printed(2 * sign)]]);
  }
  if (mark.lanes && room === 'none') i.displayed[mark.slot]!.points = rows.map(x => [x, 1]);
  const bound = room === 'none' ? 58 : 180;
  const drawn = draw(i, { axis: mark.lanes ? undefined : sign > 0 ? { max: bound } : { min: -bound, max: 0 } });
  try {
    const full = `${i.displayed[mark.slot]!.name} ${printed(sign)}`;
    const findText = (text: string) => drawn.display().find(el => el.style.text === text);
    const label = findText(full);
    const short = findText(printed(sign));
    if (room === 'none') {
      expect(label).toBeUndefined();
      expect(short).toBeUndefined();
      return;
    }
    const selected = room === 'short' ? short : label;
    expect(selected, 'fallback with room beyond the same stack').toBeDefined();
    if (room === 'short') expect(label).toBeUndefined();
    const box = atPoint(selected!);
    const back = drawn.display().find(el => el.type === 'rect' && normalized(el.style.fill) === paints.surface && contains(atPoint(el), box));
    expect(back).toBeDefined();
    const chip = atPoint(back!);
    expect(contains(drawn.plot(), chip)).toBe(true);
    for (const series of i.displayed) for (const index of rows.keys()) {
      expect(overlaps(chip, boundsOf(drawn.datum(series.id, index).layout))).toBe(false);
    }
    const row = i.displayed.map(series => boundsOf(drawn.datum(series.id).layout));
    if (mark.horizontal && sign > 0) expect(chip.x).toBeGreaterThan(Math.max(...row.map(r => r.x + r.width)));
    else if (mark.horizontal) expect(chip.x + chip.width).toBeLessThan(Math.min(...row.map(r => r.x)));
    else if (sign > 0) expect(chip.y + chip.height).toBeLessThan(Math.min(...row.map(r => r.y)));
    else expect(chip.y).toBeGreaterThan(Math.max(...row.map(r => r.y + r.height)));
    visibleText(drawn, 'Beta');
    if (room === 'neighbor') {
      if (mark.horizontal) expect(drawn.svg()).toContain(`>${(28 * sign).toFixed(2)}</text>`);
      else expect(overlaps(chip, atPoint(visibleText(drawn, printed(28 * sign))))).toBe(false);
    }
    for (const el of drawn.display().filter(el => el.type === 'tspan' && el.style.text !== selected!.style.text)) {
      expect(overlaps(chip, atPoint(el)), el.style.text).toBe(false);
    }
    if (room === 'short') {
      expect(drawn.display().some(el => el.type === 'rect' && normalized(el.style.fill) === paints.series && contains(chip, atPoint(el)))).toBe(true);
    }
    if (room === 'multiple') {
      const second = findText(`${i.displayed[mark.slot]!.name} ${printed(2 * sign)}`);
      expect(second).toBeDefined();
      expect(overlaps(chip, atPoint(second!))).toBe(false);
    }
  } finally { drawn.chart.dispose(); }
});

it.each([marks[2], marks[4]])('bar-paint/$name/same-row/clear-fallback', mark => {
  const i = input(mark, { value: 1 });
  i.displayed[1]!.points[0] = ['Alpha', 2];
  i.selectedPointKeys = [pointKey(0, 'Alpha'), pointKey(1, 'Alpha')];
  i.selectedPointText = new Map([[selectedPointLabelKey('s0', 0), printed(1)], [selectedPointLabelKey('s1', 0), printed(2)]]);
  const drawn = draw(i, { axis: { max: 180 } });
  try {
    const chips = [visibleText(drawn, `Series 0 ${printed(1)}`), visibleText(drawn, `Series 1 ${printed(2)}`)].map(text =>
      drawn.display().find(el => el.type === 'rect' && normalized(el.style.fill) === paints.surface && contains(atPoint(el), atPoint(text))));
    expect(chips.every(Boolean)).toBe(true);
    expect(overlaps(atPoint(chips[0]!), atPoint(chips[1]!))).toBe(false);
  } finally { drawn.chart.dispose(); }
});

it.each(marks.filter(mark => mark.stacked))('bar-paint/$name/series-dim/retains-cue', mark => {
  const i = input(mark, { overrides: { emphasisFocus: 'series', activeCategory: 'Alpha', highlightedValues: ['Alpha'] } });
  const drawn = draw(i);
  try {
    const bar = drawn.datum(`s${mark.slot}`).element!;
    const before = normalized(bar.style.fill);
    drawn.chart.dispatchAction({ type: 'highlight', seriesId: `s${1 - mark.slot}`, dataIndex: 0 });
    drawn.chart.getZr().animation.trigger('frame');
    expect(bar.style.opacity).toBe(1);
    expect(drawn.datum(`s${mark.slot}`, 1).element!.style.opacity).toBeCloseTo(0.3);
    expect(normalized(bar.style.fill)).toBe(before);
    const [ring] = outlineAt(drawn, drawn.datum(`s${mark.slot}`).layout, paints.blue);
    expect(ring?.style.opacity ?? 1).toBe(1);
    expect(ring).toBeDefined();
    expect(drawn.display().some(el => el.style.lineDash?.length)).toBe(true);
    visibleText(drawn, printed(61));
  } finally { drawn.chart.dispose(); }
});

const peerCases = marks.flatMap(mark => (['blue', 'violet'] as const).flatMap(theme => {
  const variants = !mark.stacked && mark.horizontal ? ['grouped'] as const
    : !mark.stacked ? ['grouped', 'line peer'] as const : ['stacked'] as const;
  return variants.flatMap(variant => (['plain', 'active row', 'min/max', 'status'] as const)
    .filter(cue => cue === 'plain' || mark.horizontal)
    .map(cue => ({ mark, theme, variant, cue })));
}));

it.each(peerCases)('keeps selected bar outline and value readable after peer series dimming ($mark.name, $theme, $variant, $cue)', ({ mark, theme, variant, cue }) => {
  const i = input(mark, { theme, overrides: { emphasisFocus: 'series' } });
  if (!mark.stacked) {
    i.displayed = [...i.displayed, { ...bars(marks[2])[1]!, kind: variant === 'line peer' ? 'line' : 'bar' }];
    i.palette.series.push({ fill: paints.neighbor, stroke: paints.neighbor });
  }
  const fill = theme === 'violet' ? paints.text : paints.series;
  i.palette.series[mark.slot] = { fill, stroke: fill };
  const id = `s${mark.slot}`;
  if (cue === 'active row') i.activeCategory = 'Alpha';
  if (cue === 'min/max') {
    i.displayed[mark.slot]!.points[2] = ['Gamma', 70];
    i.extremes = seriesExtremes(i.displayed);
  }
  if (cue === 'status') i.statuses = new Map([[pointKey(mark.slot, 'Alpha'), { tone: 'warning', label: 'Attention', marker: '◆' }]]);
  const drawn = draw(i);
  try {
    drawn.chart.dispatchAction({ type: 'highlight', seriesId: `s${1 - mark.slot}`, dataIndex: 0 });
    drawn.chart.getZr().animation.trigger('frame');
    const bar = drawn.datum(id).element!;
    expect.soft(bar.style.opacity).toBe(1);
    expect(drawn.datum(id, 1).element!.style.opacity).toBeCloseTo(0.3);
    expect(normalized(bar.style.fill)).toBe(fill);
    if (cue === 'active row') expect(bar.style.lineWidth).toBe(2);
    if (cue === 'min/max') expect(normalized(bar.style.stroke)).toBe(paints.min);
    if (cue === 'status') expect(visibleText(drawn, '◆').style.opacity ?? 1).toBe(1);
    const accent = outlineAt(drawn, drawn.datum(id).layout, i.palette.selection)[0]!;
    const halo = outlineAt(drawn, drawn.datum(id).layout, i.palette.labelSurface)[0]!;
    expect(accent.style.opacity ?? 1).toBe(1);
    expect(chartColorContrast(normalized(accent.style.stroke), i.palette.labelSurface)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...[accent, halo].map(el => chartColorContrast(normalized(el.style.stroke), fill)))).toBeGreaterThanOrEqual(3);
    if (mark.stacked || cue !== 'status') {
      const label = visibleText(drawn, printed(61));
      expect(label.style.opacity ?? 1).toBe(1);
      const background = mark.stacked || mark.horizontal ? fill : i.palette.labelSurface;
      expect(chartColorContrast(normalized(label.style.fill), background), label.style.fill).toBeGreaterThanOrEqual(4.5);
    }
  } finally { drawn.chart.dispose(); }
});

function chipAt(drawn: Drawn, text: string, card = paints.surface) {
  const label = visibleText(drawn, text);
  const chip = drawn.display().find(el => el.type === 'rect' && normalized(el.style.fill) === card
    && contains(atPoint(el), atPoint(label)));
  expect(chip, text).toBeDefined();
  return atPoint(chip!);
}

function mixedStackInput(room: 'full' | 'short' | 'none') {
  const i = input(marks[2], { value: 1 });
  const lineText = 'exact(50.00) kW';
  const thin = room === 'short' ? 'A long equipment series name that takes the full category width' : 'Thin';
  i.displayed[0]!.name = thin;
  i.displayed[0]!.points[1] = ['Beta', 2];
  i.displayed[1]!.points[0] = ['Alpha', 49];
  i.displayed[1]!.points[1] = ['Beta', 48];
  i.displayed = [...i.displayed, { id: 'line', name: 'Reference', color: 'chart-series-2', kind: 'line',
    points: [['Alpha', 50], ['Beta', null], ['Gamma', null]] }];
  i.palette.series.push({ fill: paints.neighbor, stroke: paints.neighbor });
  const selected = [pointKey(0, 'Alpha'), pointKey(0, 'Beta'), chartPointKey({ seriesId: 'line', x: 'Alpha' })];
  i.selectedPointKeys = selected;
  i.selectedPointText = new Map([[selectedPointLabelKey('s0', 0), printed(1, 'kW')], [selectedPointLabelKey('s0', 1), printed(2, 'kW')],
    [selectedPointLabelKey('line', 0), lineText]]);
  return { i, axis: { max: room === 'none' ? 57 : 120 }, lineText, thin, selected };
}

it.each(['full', 'short', 'none'] as const)('keeps selected stack fallback separate from the selected line value (%s)', room => {
  const { i, axis, lineText, thin, selected } = mixedStackInput(room);
  const drawn = draw(i, { axis });
  const baseline = draw({ ...i, selectedPointKeys: selected.slice(0, 2) }, { axis });
  const lineOnly = draw({ ...i, selectedPointKeys: selected.slice(2) }, { axis });
  try {
    const line = atPoint(visibleText(drawn, lineText));
    expect(line).toEqual(atPoint(visibleText(lineOnly, lineText)));
    const neighbor = room === 'short' ? printed(2, 'kW') : `${thin} 2 kW`;
    if (room !== 'none') expect(chipAt(drawn, neighbor)).toEqual(chipAt(baseline, neighbor));
    if (room === 'none') {
      chipAt(baseline, `${thin} 1 kW`);
      expect(drawn.display().map(el => el.style.text)).not.toContain(`${thin} 1 kW`);
      expect(drawn.display().map(el => el.style.text)).not.toContain('1 kW');
    } else {
      const chip = chipAt(drawn, room === 'full' ? `${thin} 1 kW` : '1 kW');
      expect(overlaps(chip, line)).toBe(false);
      expect(overlaps(chip, atPoint(drawn.datum('line').element!))).toBe(false);
    }
    expect(outlineAt(drawn, drawn.datum('s0').layout, paints.blue)).toHaveLength(1);
  } finally { drawn.chart.dispose(); baseline.chart.dispose(); lineOnly.chart.dispose(); }
});

function compactStackInput() {
  const i = input(marks[4], { value: 1 });
  i.categories = [...rows, 'Delta', 'Epsilon'];
  i.rowPitch = 26;
  i.displayed[0]!.name = 'Thin';
  i.displayed.forEach(series => series.points.push(['Delta', 12], ['Epsilon', 15]));
  i.displayed[1]!.points[0] = ['Alpha', 50];
  const both = [pointKey(0, 'Alpha'), pointKey(1, 'Alpha')];
  i.selectedPointKeys = both;
  i.selectedPointText = new Map([[selectedPointLabelKey('s0', 0), '1 kW'], [selectedPointLabelKey('s1', 0), '50 kW']]);
  return { i, both };
}

it('only uses fallback slots for labels that need them', () => {
  const { i, both } = compactStackInput();
  const drawn = draw(i, { height: 180, axis: { max: 160 } });
  try {
    const chip = chipAt(drawn, 'Thin 1 kW');
    const inside = atPoint(visibleText(drawn, '50 kW'));
    expect(contains(boundsOf(drawn.datum('s1').layout), inside)).toBe(true);
    expect(overlaps(chip, inside)).toBe(false);
    drawn.set({ ...i, selectedPointKeys: both.slice(0, 1) });
    drawn.chart.setOption({ xAxis: { max: 160 } });
    expect(chipAt(drawn, 'Thin 1 kW')).toEqual(chip);

    i.displayed[1]!.name = 'Narrow';
    i.displayed[1]!.points[0] = ['Alpha', 2];
    const narrow = { ...i, selectedPointText: new Map([[selectedPointLabelKey('s0', 0), '1 kW'], [selectedPointLabelKey('s1', 0), '2 kW']]) };
    drawn.set(narrow);
    drawn.chart.setOption({ xAxis: { max: 160 } });
    expect(drawn.display().filter(el => ['Thin 1 kW', 'Narrow 2 kW', '1 kW', '2 kW'].includes(el.style.text ?? ''))).toHaveLength(0);
    const twoChips = draw({ ...narrow, rowPitch: 44 }, { height: 270, axis: { max: 160 } });
    try {
      expect(overlaps(chipAt(twoChips, 'Thin 1 kW'), chipAt(twoChips, 'Narrow 2 kW'))).toBe(false);
    } finally { twoChips.chart.dispose(); }
  } finally { drawn.chart.dispose(); }
});

it('paints the native selected line point fill and 1.5px ring when hovered', () => {
  const i = input(marks[0]);
  i.displayed[0]!.kind = 'line';
  const drawn = draw(i);
  try {
    const selectedSymbol = () => drawn.display().filter(el => normalized(el.style.stroke) === paints.blue && el.style.lineWidth === 1.5);
    expect(selectedSymbol()).toHaveLength(1);
    expect(normalized(selectedSymbol()[0]!.style.fill)).toBe(paints.series);
    drawn.chart.dispatchAction({ type: 'highlight', seriesId: 's0', dataIndex: 0 });
    drawn.chart.getZr().animation.trigger('frame');
    expect(selectedSymbol()).toHaveLength(1);
    // Keep ECharts' native hover tint while retaining the ring and opaque fill.
    expect(normalized(selectedSymbol()[0]!.style.fill)).toBe('rgba(50,117,238,1)');
  } finally { drawn.chart.dispose(); }
});

// #4522: two layers name the selection; the reader must see the word once, after every update the app makes to a mounted chart.
it.each(marks.filter(mark => !mark.lanes).flatMap(mark => [false, true].map(markContinuity => ({ mark, markContinuity, name: mark.name }))))(
  'bar-paint/$name/selection-label/continuity-$markContinuity', ({ mark, markContinuity }) => {
    const chart = echarts.init(null, geometry, { renderer: 'svg', ssr: true, width: WIDTH, height: HEIGHT });
    const option = (selection: ChartOptionInput['selection']) =>
      ({ ...buildChartOption(input(mark, { selected: false, overrides: { selection, markContinuity } })), animation: false });
    let previous: Parameters<typeof applyOption>[1] = null;
    const show = (selection: ChartOptionInput['selection']) => {
      const next = option(selection);
      applyOption(chart, previous, next, { zoomed: { current: false }, defaultHost: () => null, markContinuity });
      previous = { resolved: next, envKey: 'test' };
      return (chart.getZr().storage.getDisplayList(true) as unknown as (Painted & { z: number })[])
        .filter(el => !el.ignore && !el.invisible && el.style.text === '선택');
    };
    try {
      expect(show(null)).toHaveLength(0);
      const picked = show({ from: rows[0]!, to: rows[0]! });
      expect(picked).toHaveLength(1);
      expect(picked[0]!.z, 'above the bars (z 2)').toBeGreaterThan(2);
      expect(normalized(picked[0]!.style.fill)).toBe(paints.blue);
      const before = atPoint(picked[0]!);
      const replaced = show({ from: rows[2]!, to: rows[2]! });
      expect(replaced).toHaveLength(1);
      expect(atPoint(replaced[0]!), 'the label moved with the range').not.toEqual(before);
      expect(chart.renderToSVGString().match(/>선택<\/text>/g)).toHaveLength(1);
      expect(show(null)).toHaveLength(0);
      expect(chart.renderToSVGString()).not.toContain('>선택</text>');
    } finally { chart.dispose(); }
  });

type Placed = LabelRect & { text: string };
function drawnLabels(drawn: Drawn): Placed[] {
  return drawn.display().filter(el => el.style.text).map(el => ({ ...atPoint(el), text: el.style.text! }));
}
const note = (id: string, text: string) => ({ id, chartId: 'c', scopeId: 'MEM', from: 'Alpha', to: 'Alpha', text, at: '2026-09-01T00:00', mine: true });

// #4522 UX-1: a short bar's top is its value, so the label may not sit on the bars.
it.each(['light', 'dark'] as const)('bar-paint/selection-label/clear-of-bars-%s', surface => {
  const mark = marks[0];
  const select = (overrides: Partial<ChartOptionInput>) => draw(input(mark, { value: 1, surface, selected: false, overrides }));
  const range = { from: 'Alpha', to: 'Alpha' };
  const rest = select({}); const picked = select({ selection: range });
  const noted = select({ selection: range, annotations: [note('a', 'PM'), note('b', 'QC')], noteSpans: [{ from: 0, to: 0 }, { from: 0, to: 0 }], noteLevels: [0, 1] });
  try {
    expect(picked.plot(), 'selecting does not move the plot').toEqual(rest.plot());
    const label = drawnLabels(picked).find(item => item.text === '선택')!;
    expect(label.y).toBeGreaterThanOrEqual(0);
    expect(label.y + label.height, 'above the plot').toBeLessThanOrEqual(picked.plot().y);
    const labels = drawnLabels(noted).filter(item => ['선택', 'PM', 'QC'].includes(item.text));
    expect(labels).toHaveLength(3);
    for (const a of labels) for (const b of labels) if (a !== b) expect(overlaps(a, b), `${a.text} / ${b.text}`).toBe(false);
  } finally { rest.chart.dispose(); picked.chart.dispose(); noted.chart.dispose(); }
});

// The bar of every row reaches the axis maximum, so a label on the row itself would cover it at any x (#4522).
const rowGroups = { header: 'Room', byCategory: new Map(rows.map((row, n) => [row, { group: n < 2 ? 'A' : 'B' }])) };
it.each([
  { name: 'free height', height: HEIGHT, overrides: {} },
  { name: 'pitch 26', height: 60 + 3 * 26, overrides: { rowPitch: 26 } },
  { name: 'least pitch', height: 60 + 3 * 24, overrides: { rowPitch: 24 } },
  { name: 'grouped pitch 26', height: 60 + 3 * 26, overrides: { rowPitch: 26, rowGroups } },
].flatMap(layout => [0, 1, 2].map(row => ({ ...layout, row, title: `${layout.name}/row ${row}` }))))(
  'bar-paint/selection-label/horizontal/$title sits on the lower boundary of the last selected row', ({ height, overrides, row }) => {
    const mark = marks[1];
    const displayed = bars(mark).map(series => ({ ...series, points: rows.map(x => [x, 80] as [string, number]) }));
    const drawn = draw(input(mark, { selected: false, overrides: { displayed, ...overrides, selection: { from: rows[row]!, to: rows[row]! } } }), { height, axis: { max: 80 } });
    try {
      const plot = drawn.plot();
      const bar = (index: number) => boundsOf(drawn.datum('s0', index).layout);
      expect(bar(row).x + bar(row).width, 'the bar reaches the axis maximum').toBeCloseTo(plot.x + plot.width);
      const labels = drawnLabels(drawn).filter(item => item.text === '선택');
      expect(labels).toHaveLength(1);
      const label = labels[0]!;
      const pitch = plot.height / rows.length;
      expect(label.y + label.height / 2).toBeCloseTo(plot.y + (row + 1) * pitch, 0);
      expect(label.x + label.width).toBeLessThanOrEqual(plot.x + plot.width);
      // A gap lower than the 12px text cannot hold it whole; the text then reaches under 2px into each bar beside it.
      const gap = pitch - bar(row).height;
      const chip = drawn.display().filter(el => normalized(el.style.fill) === paints.surface).map(atPoint).find(box => contains(box, label))!;
      const reach = Math.max(0, (chip.height - gap) / 2);
      expect(reach).toBeLessThan(2);
      if (gap >= 14) expect(reach).toBe(0);
      for (const index of [0, 1, 2]) {
        const { y, height: tall } = bar(index);
        expect(Math.min(y + tall, chip.y + chip.height) - Math.max(y, chip.y), rows[index]).toBeLessThanOrEqual(reach + 0.51);
      }
    } finally { drawn.chart.dispose(); }
  });

// Decided for #4522: the label marks the last selected row's lower boundary, so it shows only while that boundary is drawn. It used to be held at
// the window's edge when Zoom hid the boundary; that test is gone with the behaviour.
const long = (count: number) => Array.from({ length: count }, (_, n) => `R${n + 1}`);
function horizontalRows(count: number, overrides: Partial<ChartOptionInput>, height?: number) {
  const names = long(count);
  const displayed = bars(marks[1]).map(series => ({ ...series, points: names.map(x => [x, 80] as [string, number]) }));
  return draw(input(marks[1], { selected: false, overrides: { displayed, categories: names, ...overrides } }), { height, axis: { max: 80 } });
}
const chipOf = (drawn: Drawn) => {
  const label = drawnLabels(drawn).find(item => item.text === '선택');
  return label && drawn.display().filter(el => normalized(el.style.fill) === paints.surface).map(atPoint).find(box => contains(box, label));
};

it.each([
  { name: 'zoom ends on the last selected row', to: 'R2', zoom: [0, 34] as [number, number] },
  { name: 'the last row without Zoom', to: 'R4', zoom: [0, 100] as [number, number] },
])('bar-paint/selection-label/horizontal/$name: on the visible bottom edge, clear of the unit', ({ to, zoom }) => {
  const unit = 'ms';
  const drawn = horizontalRows(4, { unit, zoom, selection: { from: 'R1', to } });
  try {
    const chip = chipOf(drawn)!;
    const plot = drawn.plot();
    expect(chip.y + chip.height / 2).toBeCloseTo(plot.y + plot.height, 0);
    const name = drawnLabels(drawn).find(item => item.text === unit)!;
    expect(overlaps(chip, name), JSON.stringify({ chip, name })).toBe(false);
  } finally { drawn.chart.dispose(); }
});

it.each([
  { name: 'below the window', from: 'R1', to: 'R3', zoom: [0, 34] as [number, number] },
  { name: 'above the window', from: 'R1', to: 'R2', zoom: [66, 100] as [number, number] },
])('bar-paint/selection-label/horizontal draws no label when the boundary is $name', ({ from, to, zoom }) => {
  const drawn = horizontalRows(4, { zoom, selection: { from, to } });
  try {
    expect(drawnLabels(drawn).filter(item => item.text === '선택')).toHaveLength(0);
  } finally { drawn.chart.dispose(); }
});

it.each([
  { name: '20 rows in 200px', count: 20, shown: false },
  { name: '8 rows in 200px', count: 8, shown: true },
])('bar-paint/selection-label/horizontal stays within 2px of the bars beside it or is not drawn: $name', ({ count, shown }) => {
  const drawn = horizontalRows(count, { selection: { from: 'R3', to: 'R4' } }, 280);
  try {
    expect(Math.abs(drawn.plot().height - 200)).toBeLessThan(2);
    const chip = chipOf(drawn);
    expect(!!chip).toBe(shown);
    for (const index of shown ? [3, 4] : []) {
      const { y, height } = boundsOf(drawn.datum('s0', index).layout);
      expect(Math.min(y + height, chip!.y + chip!.height) - Math.max(y, chip!.y)).toBeLessThanOrEqual(2);
    }
  } finally { drawn.chart.dispose(); }
});

// The axis name stands before the plot (#4605), so no unit takes the room of the chip. A 260px Frame.
it.each([
  { name: 'a long unit that fits the canvas', unit: 'Milliseconds per completed batch', to: 'R2', zoom: [0, 34] as [number, number], named: false },
  { name: 'a unit wider than the canvas', unit: 'Cumulative elapsed processing time in milliseconds', to: 'R4', zoom: [0, 100] as [number, number], named: false },
  { name: 'a short unit', unit: 'ms', to: 'R4', zoom: [0, 100] as [number, number], named: true },
  { name: 'a long unit, boundary above the bottom edge', unit: 'Milliseconds per completed batch', to: 'R2', zoom: [0, 100] as [number, number], named: false },
])('bar-paint/selection-label/horizontal in a 260px Frame: $name', ({ unit, to, zoom, named }) => {
  const drawn = horizontalRows(4, { unit, zoom, chartWidth: 260, tickRoom: 256, selection: { from: 'R1', to } });
  try {
    const chip = chipOf(drawn)!;
    const plot = drawn.plot();
    expect(chip.x).toBeGreaterThanOrEqual(plot.x);
    expect(chip.x + chip.width).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
    const name = drawnLabels(drawn).find(item => item.text === unit);
    expect(!!name).toBe(named);
    if (name) expect(overlaps(chip, name), JSON.stringify({ chip, name })).toBe(false);
  } finally { drawn.chart.dispose(); }
});

it.each([
  { name: 'one that fits', unit: 'ms\nlot', named: 'ms lot' },
  { name: 'one that does not', unit: 'ms\nMilliseconds per completed batch', named: undefined },
])('bar-paint/selection-label/horizontal in a 260px Frame with a unit declared on two lines, written on one: $name', ({ unit, named }) => {
  // The renderer's own widths, not the wider estimate used without a canvas. Like a canvas, it measures a line break as a space.
  setChartTextMeasurer((text, font) => echarts.format.getTextRect(text.replaceAll('\n', ' '), font).width);
  onTestFinished(() => setChartTextMeasurer(undefined));
  const drawn = horizontalRows(4, { unit, chartWidth: 260, tickRoom: 256, selection: { from: 'R1', to: 'R4' } });
  try {
    const names = drawnLabels(drawn).filter(item => /ms|lot|Milli/.test(item.text));
    expect(names.map(({ text }) => text)).toEqual(named ? [named] : []);
    const chip = chipOf(drawn)!;
    expect(chip.x).toBeGreaterThanOrEqual(drawn.plot().x);
    for (const line of names) expect(overlaps(chip, line), line.text).toBe(false);
  } finally { drawn.chart.dispose(); }
});

it('bar-paint/selection-label/horizontal paints the label in the font family it is measured with', () => {
  const drawn = horizontalRows(4, { selection: { from: 'R1', to: 'R4' } });
  try {
    const label = drawn.display().find(el => el.style.text === '선택')!;
    expect((label.style as { font?: string }).font).toContain(chartFontFamily());
  } finally { drawn.chart.dispose(); }
});

// A unit is written whole or on the unit line, never shortened (#4605).
it('bar-paint/selection-label/horizontal stands at the plot end of a wide chart whose unit is long', () => {
  const drawn = horizontalRows(4, { unit: 'Cumulative elapsed processing time in milliseconds '.repeat(8), chartWidth: 640, selection: { from: 'R1', to: 'R4' } });
  try {
    drawn.chart.resize({ width: 1400, height: HEIGHT });
    const chip = chipOf(drawn)!;
    expect(drawnLabels(drawn).some(item => item.text.startsWith('Cumulative'))).toBe(false);
    const plot = drawn.plot();
    expect(chip.x + chip.width).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
    expect(chip.x + chip.width).toBeGreaterThan(plot.x + plot.width - 8);
  } finally { drawn.chart.dispose(); }
});
