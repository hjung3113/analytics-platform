import { act, renderHook } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, onTestFinished } from 'vitest';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { CHART_ECHARTS_THEME } from '../chartMarks';
import '../chartTextLayout';
import { setChartTextMeasurer, useChartFontGeneration } from '../chartTextMeasure';

echarts.use([BarChart, CustomChart, LineChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const groupedCategories = ['Row-Alpha-001', 'Row-Bravo-002'];
const chartWidth = 212;
const rowGroups = {
  header: 'Equipment',
  byCategory: new Map(groupedCategories.map(row => [row, { group: 'G' }])),
};

function simulateWebFont() {
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  let resolveReady!: () => void;
  const ready = new Promise<void>(resolve => { resolveReady = resolve; });
  const fonts = Object.assign(new EventTarget(), { status: 'loading', ready });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  let loaded = false;
  const measureText = (text: string, font?: string) => {
    const glyphWidth = loaded && font?.includes('Inter Variable') ? 7 : 10;
    const boldExtra = /\b(?:bold|700)\b/.test(font ?? '') ? 1 : 0;
    return { width: [...text].length * (glyphWidth + boldExtra) };
  };
  echarts.setPlatformAPI({ measureText });
  setChartTextMeasurer((text, font) => measureText(text, font).width);
  const { unmount } = renderHook(() => useChartFontGeneration({ enabled: true }));
  onTestFinished(() => {
    unmount();
    setChartTextMeasurer(undefined);
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
  });
  return () => {
    act(() => {
      loaded = true;
      fonts.status = 'loaded';
      fonts.dispatchEvent(new Event('loadingdone'));
      resolveReady();
    });
  };
}

function draw(extra: BaselineOverrides, categories = groupedCategories) {
  const displayed: ChartSeries[] = [{ id: 'rows', name: 'Rows', color: 'chart-blue', points: categories.map((row, n) => [row, n + 1]) }];
  const input = baselineInput({ displayed, categories, chartWidth, activeCategory: categories[0], extremes: undefined, markLines: [], ...extra });
  const option = buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) });
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width: chartWidth, height: 160 });
  try {
    chart.setOption({ ...option, animation: false });
    const svg = chart.renderToSVGString();
    const rowTexts = [...svg.matchAll(/<text[^>]*>(Row-[^<]*)<\/text>/g)].map(match => match[1]);
    const axes = option.yAxis as { axisLabel: { fontFamily: string } };
    const series = option.series as { id: string }[];
    return {
      rowTexts,
      // Short, or on two lines.
      cut: rowTexts.some(text => !categories.includes(text ?? '')),
      hasRowLabelSeries: series.some(item => item.id === '__rowLabels'),
      fontFamily: axes.axisLabel.fontFamily,
    };
  } finally {
    chart.dispose();
  }
}

it('draws grouped row labels whole and drops their hover when the web font fits', () => {
  const loadFont = simulateWebFont();
  const fallback = draw({ rowGroups });
  expect(fallback.rowTexts).toHaveLength(groupedCategories.length);
  expect(fallback.cut).toBe(true);
  expect(fallback.hasRowLabelSeries).toBe(true);
  expect(fallback.cut).toBe(fallback.hasRowLabelSeries);

  loadFont();
  const loaded = draw({ rowGroups });
  expect(loaded.cut, 'loaded row text has no ellipsis').toBe(false);
  expect(loaded.rowTexts).toEqual(groupedCategories);
  expect(loaded.hasRowLabelSeries).toBe(false);
  expect(loaded.cut).toBe(loaded.hasRowLabelSeries);
  expect(loaded.fontFamily).not.toBe(fallback.fontFamily);
});

it('draws every ungrouped auto-width row label whole after the web font loads', () => {
  const categories = ['Row-Charl-003', 'Row-Delta-004'];
  const loadFont = simulateWebFont();
  const fallback = draw({ rowLabelWidth: 'auto' }, categories);
  expect(fallback.rowTexts).toHaveLength(categories.length);
  expect(fallback.cut).toBe(true);

  loadFont();
  const loaded = draw({ rowLabelWidth: 'auto' }, categories);
  expect(loaded.cut, 'loaded auto-width row text has no ellipsis').toBe(false);
  expect(loaded.rowTexts).toEqual(categories);
});
