// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette, type ChartOptionInput } from '../buildChartOption';
import { resolveRowTotals } from '../chartValueLabels';
import { seriesExtremes } from '../chartLanes';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput } from '../__fixtures__/baselineInput';
import { itemAt } from '../../itemAt';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, DataZoomComponent, GridComponent, TooltipComponent, MarkAreaComponent, MarkLineComponent, LabelLayout, SVGRenderer]);

// What ECharts really draws: the built option rendered by its server-side SVG renderer. A jsdom test with a mocked chart cannot see a label that is never
// created (F1), a label wider than the segment ECharts resolved (F4) or a min/max cue that replaces a segment value (#3325).
const bar = (id: string, color: ChartSeries['color'], categories: string[], values: (number | null)[]): ChartSeries => ({ id, name: id.toUpperCase(), color, kind: 'bar', points: categories.map((x, n) => [x, itemAt(values, n)]) });
type Drawn = { segment: string[]; total: string[] };
function markTexts(svg: string) {
  // The theme-less SVG renderer draws axis names and ticks at the same size, in its default axis fill.
  return [...svg.matchAll(/<text\b([^>]*)>([^<]+)<\/text>/g)]
    .filter(([, attributes]) => attributes?.includes('font-size:12px') && !attributes?.includes('fill="#54555a"'));
}

function draw(displayed: ChartSeries[], categories: string[], size: { width: number; height: number }, more: Partial<ChartOptionInput> = {}, sum = true): Drawn {
  const totals = resolveRowTotals({ displayed, categories, mayClientSum: sum, allShown: true });
  const input: ChartOptionInput = {
    displayed, categories, previousIds: new Set(), xType: 'category', horizontal: true, zoom: [0, 100], brushMode: false, selection: null, annotations: [], noteSpans: [], noteLevels: [], timeExtent: 0,
    chartWidth: size.width, markLines: undefined, unit: 's', lang: 'ko', stacked: true, valueFormat: v => String(v), palette: resolveChartPalette(displayed), valueLabels: 'both', totals, rowPitch: 40, ...more,
  };
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: size.width, height: size.height });
  chart.setOption({ ...buildChartOption(input), animation: false });
  const svg = chart.renderToSVGString();
  chart.dispose();
  const out: Drawn = { segment: [], total: [] };
  for (const mark of markTexts(svg)) {
    const attributes = mark[1]; const text = itemAt(mark, 2);
    if (attributes?.includes('bold') || attributes?.includes('italic')) out.total.push(text);
    else out.segment.push(text);
  }
  return out;
}
const R = ['R1', 'R2', 'R3'];
const wide = { width: 600, height: 150 };

it('draws one text label per declared row, including a row with no measured bar', () => {
  const displayed = [bar('a', 'chart-blue', R, [800, 12, null])];
  const rowLabels = { name: 'Runs and share', byCategory: new Map([['R1', '800 · 98.5%'], ['R3', 'Unmeasured override']]) };
  const { segment, total } = draw(displayed, R, wide, {
    stacked: false, valueLabels: undefined, rowLabels, emptyCategoryLabel: 'Default empty label',
  });
  expect(total).toEqual(['800 · 98.5%', 'Unmeasured override']);
  expect(segment).not.toContain('Default empty label');
});

describe('a declared row label in a narrow chart (#4747)', () => {
  const texts = ['4.84 s', '10.76 s', '1,204.68 s'];
  const displayed = [bar('a', 'chart-blue', R, [4.84, 10.76, 1204.68])];
  const drawnAt = (width: number, more: Partial<ChartOptionInput> = {}) => draw(displayed, R, { width, height: 150 }, {
    stacked: false, valueLabels: undefined, rowLabels: { name: 'Average', byCategory: new Map(R.map((row, i) => [row, itemAt(texts, i)])) }, rowLabelWidth: 'auto', ...more,
  }).total;
  it.each([['fixed-pitch rows', {}], ['rows that share the height', { rowPitch: undefined }]] as const)('writes the values of all rows whole or none of them at every width of %s, and loses none as it grows', (_, more) => {
    let before: string[] = [];
    const seen = new Set<string>();
    for (let width = 40; width <= 400; width += 1) {
      const now = drawnAt(width, more);
      expect(before.filter(text => !now.includes(text)), `${width}px`).toEqual([]);
      before = now;
      seen.add(now.join());
    }
    expect([...seen]).toEqual(['', texts.join()]);
  });
  it('says that a row has no value where its own text has no room', () => {
    const rowLabels = { name: 'Average', byCategory: new Map([['R3', 'Not measured on this row at all']]) };
    const at = (width: number) => draw([bar('a', 'chart-blue', R, [5, 6, null])], R, { width, height: 150 }, { stacked: false, valueLabels: undefined, rowLabels, emptyCategoryLabel: 'None' });
    expect(at(600)).toMatchObject({ total: ['Not measured on this row at all'], segment: expect.not.arrayContaining(['None']) });
    expect(at(300)).toMatchObject({ total: [], segment: expect.arrayContaining(['None']) });
  });
});

describe('minMax uses outlines on the bars (#3325)', () => {
  const displayed = [bar('a', 'chart-blue', R, [800, 300, 100]), bar('b', 'chart-series-1', R, [100, 100, 100])];
  const extremes = seriesExtremes(displayed);
  it.each([
    { stacked: false, startAlign: false, lang: 'ko' },
    { stacked: true, startAlign: false, lang: 'ko' },
    { stacked: true, startAlign: true, lang: 'en' },
  ] as const)('draws no min/max text with stacked=$stacked, startAlign=$startAlign and lang=$lang', ({ stacked, startAlign, lang }) => {
    const { segment, total } = draw(displayed, R, { ...wide, width: 800 }, { stacked, startAlign, lang, extremes });
    expect([...segment, ...total].filter(text => /최소|최대|\bmin\b|\bmax\b/i.test(text))).toEqual([]);
  });
  it('keeps plain stacked segment values and totals', () => {
    const { segment, total } = draw(displayed, R, { ...wide, width: 800 }, { extremes });
    expect(segment).toEqual(expect.arrayContaining(['800', '300', '100']));
    expect(total).toEqual(['900', '400', '200']);
  });
  it.each([false, true])('renders different line styles and colours with stacked=%s', stacked => {
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: wide.height });
    const palette = resolveChartPalette(displayed);
    try {
      chart.setOption({ ...buildChartOption(baselineInput({ displayed, categories: R, palette, stacked, extremes })), animation: false });
      const paths = chart.renderToSVGString().match(/<path\b[^>]*stroke-width="3"[^>]*>/g) ?? [];
      expect(palette.minMax.min).not.toBe(palette.minMax.max);
      expect(paths.find(path => path.includes(`stroke="${palette.minMax.max}"`))).toBeDefined();
      expect(paths.find(path => path.includes(`stroke="${palette.minMax.max}"`))).not.toContain('stroke-dasharray');
      expect(paths.find(path => path.includes(`stroke="${palette.minMax.min}"`))).toContain('stroke-dasharray');
    } finally { chart.dispose(); }
  });
});

it('draws the visible value mark at its independent coordinate after reorder and zoom', () => {
  const categories = ['R3', 'R2', 'R1'];
  const displayed = [bar('a', 'chart-blue', categories, [10, 20, 30]), bar('b', 'chart-series-1', categories, [5, 5, 5])];
  const input = baselineInput({
    displayed, categories, palette: resolveChartPalette(displayed), rowPitch: undefined, markLines: undefined, extremes: undefined,
    zoom: [0, 50], categoryValueMarks: { label: 'Actual', byCategory: new Map([['R1', 60], ['R3', 50]]) },
  });
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 200 });
  try {
    chart.setOption({ ...buildChartOption(input), animation: false });
    const paths = chart.renderToSVGString().split('\n').filter(line => line.includes('d="M0 -1L1 0L0 1L-1 0Z"'));
    expect(paths).toHaveLength(1);
    const matrix = itemAt(paths, 0).match(/transform="matrix\(4,0,0,4,([^,]+),([^,]+)\)"/)!; const x = itemAt(matrix, 1); const y = itemAt(matrix, 2);
    const expected = chart.convertToPixel({ gridIndex: 0 }, [50, 'R3']); const expectedX = itemAt(expected, 0); const expectedY = itemAt(expected, 1);
    expect(Number(x)).toBeCloseTo(expectedX);
    expect(Number(y)).toBeCloseTo(expectedY);
    expect(expectedX).toBeGreaterThan(chart.convertToPixel({ xAxisIndex: 0 }, 15));
  } finally {
    chart.dispose();
  }
});

it('includes a negative category mark on the horizontal value axis', () => {
  const input = baselineInput({ categoryValueMarks: { label: 'Actual', byCategory: new Map([['R1', -10]]) } });
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 200 });
  try {
    chart.setOption({ ...buildChartOption(input), animation: false });
    const leftEdge = chart.convertToPixel({ xAxisIndex: 0 }, -10);
    expect(chart.containPixel({ gridIndex: 0 }, [leftEdge, 45])).toBe(true);
    expect(leftEdge).toBeLessThan(chart.convertToPixel({ xAxisIndex: 0 }, 0));
  } finally {
    chart.dispose();
  }
});

describe('totals are drawn by ECharts (F1)', () => {
  const displayed = [bar('a', 'chart-blue', R, [800, 300, null]), bar('b', 'chart-series-1', R, [100, 200, 200])];
  it('draws a complete total and a partial total, plain', () => {
    expect(draw(displayed, R, wide).total).toEqual(['900', '500', '≥ 200']);
  });
  it('draws them in the fixed column with startAlign', () => {
    expect(draw(displayed, R, wide, { startAlign: true }).total).toEqual(['900', '500', '≥ 200']);
  });
  it('draws a server total of a measure that is not added', () => {
    const d = [bar('a', 'chart-blue', R, [8, 3, 2])];
    const totals = resolveRowTotals({ displayed: d, categories: R, mayClientSum: false, allShown: true, serverTotals: new Map([['R1', 0.5], ['R3', 0.7]]) });
    expect(draw(d, R, wide, { totals }, false).total).toEqual(['0.5', '0.7']);
  });
});

describe('a segment label that does not fit is not drawn (F4)', () => {
  const displayed = [bar('a', 'chart-blue', R, [800, 30, 400]), bar('b', 'chart-series-1', R, [100, 7, 400])];
  it('keeps the wide segments and drops the narrow ones, and a 0 or null has no label', () => {
    expect(draw(displayed, R, wide, { valueLabels: 'segment' }).segment).toEqual(['800', '400', '100', '400']);
    const withZero = [bar('a', 'chart-blue', R, [800, 0, null]), bar('b', 'chart-series-1', R, [100, 200, 200])];
    expect(draw(withZero, R, wide, { valueLabels: 'segment' }).segment).toEqual(['800', '100', '200', '200']);
  });
  it('drops every label when the bar is too thin for the text, with the pitch at its minimum and without a pitch', () => {
    expect(draw(displayed, R, { width: 600, height: 60 }, { valueLabels: 'segment', rowPitch: undefined }).segment).toEqual([]);
    expect(draw(displayed, R, { width: 600, height: 150 }, { valueLabels: 'segment', rowPitch: undefined }).segment).toContain('800');
  });
  it('drops a label that the long Korean category names squeeze out of a narrow chart', () => {
    const cats = ['사출성형 설비 제1공장 A동 보조 모듈', '사출성형 설비 제2공장 B동 보조 모듈'];
    const d = [bar('a', 'chart-blue', cats, [120, 40]), bar('b', 'chart-series-1', cats, [30, 1000])];
    const roomy = draw(d, cats, { width: 900, height: 120 }, { valueLabels: 'segment', rowPitch: undefined }).segment;
    const narrow = draw(d, cats, { width: 420, height: 120 }, { valueLabels: 'segment', rowPitch: undefined }).segment;
    expect(roomy).toContain('120');
    expect(narrow).not.toContain('120');
    // The fixture's own format, never a compact one.
    expect(roomy).toContain('1000');
    expect(roomy).not.toContain('1천');
    expect(narrow).not.toContain('1천');
  });
  it('keeps the same rule in lanes', () => {
    const lanes = draw(displayed, R, wide, { valueLabels: 'segment', startAlign: true }).segment;
    expect(lanes).toContain('800');
    expect(lanes).not.toContain('7');
  });
});

it('keeps the segment numbers when minMax is off (control)', () => {
  const displayed = [bar('a', 'chart-blue', R, [800, 300, 100]), bar('b', 'chart-series-1', R, [100, 100, 100])];
  expect(draw(displayed, R, wide, { valueLabels: 'segment' }).segment).toContain('800');
});

// A category dataZoom (no rowPitch) filters rows out and ECharts renumbers the rest; the fit decision follows the resolved segment box, not that index (G1).
describe('a zoom window that excludes leading rows (G1)', () => {
  const C = ['R1', 'R2', 'R3', 'R4'];
  const displayed = [bar('a', 'chart-blue', C, [900, 12, 1, 600]), bar('b', 'chart-series-1', C, [100, 100, 40, 100])];
  it('still drops an ordinary narrow number and keeps the wide ones', () => {
    const drawn = draw(displayed, C, { width: 600, height: 200 }, { valueLabels: 'segment', rowPitch: undefined, zoom: [25, 100] }).segment;
    expect(drawn).not.toContain('12');
    expect(drawn.filter(t => t === '600')).toHaveLength(1);
  });
});

describe('a label that yields leaves nothing behind (G3)', () => {
  const SURFACE = '#fedcba';
  const svgOf = (displayed: ChartSeries[], size: { width: number; height: number }, more: Partial<ChartOptionInput> = {}) => {
    const palette = { ...resolveChartPalette(displayed), labelSurface: SURFACE };
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: size.width, height: size.height });
    chart.setOption({ ...buildChartOption({
      displayed, categories: R, previousIds: new Set(), xType: 'category', horizontal: true, zoom: [0, 100], brushMode: false, selection: null, annotations: [], noteSpans: [], noteLevels: [], timeExtent: 0,
      chartWidth: size.width, markLines: undefined, unit: 's', lang: 'ko', stacked: true, valueFormat: v => String(v), palette, valueLabels: 'segment', rowPitch: undefined, ...more,
    }), animation: false });
    const svg = chart.renderToSVGString();
    chart.dispose();
    return svg;
  };
  // A second, unmeasured series: one shown series draws no segment label (06 §16), and this one has no segment to draw.
  const heat = (values: (number | null)[]) => [bar('a', 'chart-heat-div-0', R, values), bar('b', 'chart-series-1', R, [null, null, null])];
  // A background or hit target is a path in the surface colour with an area; the collapsed label of a yielded number leaves at most an empty path (`M0 0Z`: no area, nothing to see or hover).
  const boxes = (svg: string) => [...svg.matchAll(/<path d="([^"]*)"[^>]*fill="#fedcba"/g)].filter(([, d]) => d !== 'M0 0Z').length;
  const texts = (svg: string) => markTexts(svg).length;
  it('draws a surface box for every number that fits (control)', () => {
    const svg = svgOf(heat([800, 400, 600]), wide);
    expect([boxes(svg), texts(svg)]).toEqual([3, 3]);
  });
  it.each([
    ['a narrow segment', heat([1000, 1, 1000]), wide, 2],
    ['a zero and a null', heat([800, 0, null]), wide, 1],
    ['a bar too thin for the text', heat([800, 400, 600]), { width: 600, height: 40 }, 0],
  ] as const)('has no text, background or padding box for %s', (_, d, size, drawn) => {
    const svg = svgOf([...d], size);
    expect([boxes(svg), texts(svg)]).toEqual([drawn, drawn]);
  });
});
