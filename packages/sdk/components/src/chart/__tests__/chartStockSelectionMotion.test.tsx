import { act, cleanup, render } from '@testing-library/react';
import { LegendComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import type { ECharts, EChartsCoreOption, SeriesModel } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import EChartImpl from '../EChartImpl';

echarts.use([LegendComponent, SVGRenderer]);

const WIDTH = 640;
const HEIGHT = 360;
const DURATION = 300;
const NORMAL = '#990000';
const SELECTED = '#009900';
const EMPHASIS = '#990099';
const AXES = { xAxis: { type: 'value', min: 0, max: 10 }, yAxis: { type: 'value' } };
const STYLE = {
  selectedMode: 'multiple',
  itemStyle: { color: NORMAL },
  select: { itemStyle: { color: SELECTED } },
  emphasis: { itemStyle: { color: EMPHASIS } },
  stateAnimation: { duration: DURATION },
};

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (element: HTMLElement, theme: string | object | null) => {
      const renderer = element.getAttribute('aria-label') === 'Progressive scatter' ? 'canvas' : 'svg';
      const chart = actual.init(element, theme, { renderer, width: WIDTH, height: HEIGHT });
      chart.getZr().animation.pause();
      return chart;
    },
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Canvas uses its real painter and storage. Only drawing commands have a jsdom stand-in.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const context = { canvas: this, measureText: (value: string) => ({ width: String(value).length * 7 }) };
    return new Proxy(context, {
      get: (target, key) => Reflect.has(target, key) ? Reflect.get(target, key) : () => undefined,
    }) as CanvasRenderingContext2D;
  });
  applyMotionPreference('on');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-motion');
});

function draw(option: EChartsCoreOption, label = 'Stock selection') {
  const tree = (next: EChartsCoreOption) => (
    <EChartImpl ariaLabel={label} option={next} markContinuity />
  );
  const view = render(tree(option));
  const chart = echarts.getInstanceByDom(view.getByRole('img', { name: label }))!;
  return { chart, redraw: (next: EChartsCoreOption) => view.rerender(tree(next)) };
}

function model(chart: ECharts) {
  return (chart as unknown as { getModel(): {
    getSeriesByIndex(index: number): SeriesModel;
    isSeriesFiltered(series: SeriesModel): boolean;
  } }).getModel();
}

function data(chart: ECharts, seriesIndex = 0) {
  return model(chart).getSeriesByIndex(seriesIndex).getData();
}

type Mark = ReturnType<ReturnType<typeof data>['getItemGraphicEl']>;
type StateAnimator = Mark['animators'][number] & { __fromStateTransition?: string };
type StyledMark = Mark & { style: { fill: string }; __hoverStyle?: { fill: string }; __inHover?: number };

function path(chart: ECharts, dataIndex: number, seriesIndex = 0) {
  const mark = data(chart, seriesIndex).getItemGraphicEl(dataIndex) as Mark & { getSymbolPath?(): Mark };
  return mark?.getSymbolPath?.() ?? mark;
}

function rgb(value: string) {
  const { style } = document.createElement('span');
  style.color = value;
  return style.color;
}

function fill(mark: Mark) {
  const styled = mark as StyledMark;
  const style = styled.__inHover ? styled.__hoverStyle : styled.style;
  return rgb(style!.fill);
}

function stateTracks(mark: Mark) {
  return (mark.animators as StateAnimator[])
    .filter(animator => animator.__fromStateTransition)
    .map(animator => animator.getMaxTime());
}

function paint(chart: ECharts) {
  const zr = chart.getZr();
  zr.animation.update();
  zr.flush();
}

function settle(chart: ECharts) {
  // Start clips at the frozen time, then advance past their complete duration.
  paint(chart);
  vi.setSystemTime(new Date().getTime() + DURATION);
  paint(chart);
}

function expectSelected(mark: Mark) {
  expect.soft(fill(mark)).toBe(rgb(SELECTED));
  expect.soft(mark.currentStates).toContain('select');
  expect.soft(stateTracks(mark)).toEqual([]);
}

it.each(['line', 'bar', 'scatter', 'pie', 'pie datum'] as const)(
  'paints a hidden option selection on the first native legend reveal frame for %s',
  kind => {
    const type = kind === 'pie datum' ? 'pie' : kind;
    const target = kind === 'pie datum' ? 'a' : 'Series';
    const option = (names: string[], selectedMap: Record<string, boolean>) => ({
      legend: { data: [target] },
      xAxis: type === 'scatter' ? AXES.xAxis : { type: 'category', data: names },
      yAxis: AXES.yAxis,
      series: [{
        id: 's', name: 'Series', type, ...STYLE, selectedMap,
        ...(type === 'line' && { symbol: 'circle' }),
        data: names.map((name, index) => ({ name, value: type === 'scatter' ? [index + 1, index + 2] : index + 2 })),
      }],
    });
    const { chart } = draw(option(['a', 'b', 'c'], { a: false }));
    const hidden = path(chart, 0);
    chart.dispatchAction({ type: 'legendUnSelect', name: target });
    const changed = option(['a', 'd'], { a: true });
    chart.setOption({ xAxis: changed.xAxis, series: changed.series });
    settle(chart);
    const series = model(chart).getSeriesByIndex(0);
    if (kind === 'pie datum') {
      expect(data(chart).getName(0)).toBe('d');
    } else {
      expect(model(chart).isSeriesFiltered(series)).toBe(true);
      expect(series.isSelected(0)).toBe(true);
    }
    expect(chart.getZr().storage.getDisplayList(true)).not.toContain(hidden);

    chart.dispatchAction({ type: 'legendSelect', name: target });
    chart.getZr().flush();
    const mark = path(chart, 0);
    expect(data(chart).getName(0)).toBe('a');
    expect(chart.getZr().storage.getDisplayList(true)).toContain(mark);
    expectSelected(mark);
    settle(chart);
    expectSelected(mark);
  },
);

it('paints the cleared option selection on a reused pie sector when the series returns', () => {
  const { chart } = draw({
    legend: { data: ['Pie'] },
    series: [{
      id: 'pie', type: 'pie', name: 'Pie', ...STYLE,
      data: [{ name: 'a', value: 2 }, { name: 'b', value: 3 }], selectedMap: { a: true },
    }],
  });
  const sector = path(chart, 0);
  expectSelected(sector);
  chart.dispatchAction({ type: 'legendUnSelect', name: 'Pie' });
  chart.setOption({ series: [{ id: 'pie', selectedMap: { a: false } }] });
  expect(chart.getZr().storage.getDisplayList(true)).not.toContain(sector);

  chart.dispatchAction({ type: 'legendSelect', name: 'Pie' });
  chart.getZr().flush();
  expect(path(chart, 0)).toBe(sector);
  expect.soft(fill(sector)).toBe(rgb(NORMAL));
  expect.soft(stateTracks(sector)).toEqual([]);
  settle(chart);
  expect(fill(sector)).toBe(rgb(NORMAL));
});

it('paints the option selection on the first dataZoom re-entry frame', () => {
  const option = (selected: boolean) => ({
    xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: AXES.yAxis,
    dataZoom: [{ type: 'inside', start: 50, end: 100, filterMode: 'filter' }],
    series: [{ id: 's', type: 'bar', data: [1, 2, 3, 4], ...STYLE, selectedMap: { a: selected } }],
  });
  const { chart, redraw } = draw(option(false));
  redraw(option(true));
  paint(chart);
  expect(data(chart).getName(0)).toBe('c');

  chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
  chart.getZr().flush();
  const mark = path(chart, 0);
  expect(data(chart).getName(0)).toBe('a');
  expect(chart.getZr().storage.getDisplayList(true)).toContain(mark);
  expectSelected(mark);
  settle(chart);
  expectSelected(mark);
});

function drawProgressive(selectedMap: 'all' | Record<string, boolean>) {
  // Spend the engine's frame budget after each batch, independently of CPU speed.
  let tick = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + tick++);
  return draw({
    ...AXES,
    series: [
      {
        id: 'scatter', type: 'scatter', ...STYLE, selectedMap, large: false,
        progressive: 1, progressiveThreshold: 1,
        data: ['a', 'b', 'c'].map((name, index) => ({ name, value: [index + 1, index + 1] })),
      },
      { id: 'bar', type: 'bar', ...STYLE, progressive: 0, data: [[5, 5]], selectedMap: {} },
    ],
  }, 'Progressive scatter').chart;
}

it('keeps the first Canvas batch selected while later batches paint their own first selected frame', () => {
  const chart = drawProgressive('all');
  const first = path(chart, 0);
  expect(path(chart, 1)).toBeUndefined();
  expect(chart.getZr().storage.getDisplayList(true)).toContain(first);
  expectSelected(first);
  for (const index of [1, 2]) {
    paint(chart);
    const mark = path(chart, index);
    expect(chart.getZr().storage.getDisplayList(true)).toContain(mark);
    expectSelected(mark);
    for (let earlier = 0; earlier < index; earlier++) expectSelected(path(chart, earlier));
    expect(path(chart, 0)).toBe(first);
  }
  settle(chart);
  for (const index of [0, 1, 2]) expectSelected(path(chart, index));
});

it('keeps explicit state animations on progressive scatter and an ordinary series in the same chart', () => {
  const chart = drawProgressive({ a: true, c: true });
  const first = path(chart, 0);
  const bar = path(chart, 0, 1);
  chart.dispatchAction({ type: 'unselect', seriesIndex: 0, dataIndex: 0 });
  paint(chart);
  expect(path(chart, 2)).toBeUndefined();
  expect.soft(fill(first)).toBe(rgb(SELECTED));
  expect.soft(stateTracks(first)).toEqual([DURATION]);

  const second = path(chart, 1);
  chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 1 });
  chart.dispatchAction({ type: 'select', seriesIndex: 1, dataIndex: 0 });
  paint(chart);
  // Canvas progressive emphasis paints in the engine's hover layer.
  expect.soft(fill(second)).toBe(rgb(EMPHASIS));
  expect.soft(second.currentStates).toContain('emphasis');
  expect.soft(stateTracks(second)).toEqual([]);
  expect.soft(fill(bar)).toBe(rgb(NORMAL));
  expect.soft(stateTracks(bar)).toEqual([DURATION]);
  settle(chart);
  expect.soft(fill(first)).toBe(rgb(NORMAL));
  expectSelected(bar);
  expectSelected(path(chart, 2));

  chart.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: 1 });
  paint(chart);
  expect.soft(fill(second)).toBe(rgb(NORMAL));
  chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 1 });
  paint(chart);
  expect.soft(fill(second)).toBe(rgb(NORMAL));
  expect.soft(stateTracks(second)).toEqual([DURATION]);
  settle(chart);
  expectSelected(second);
});

it('retains user selection through a data-only update and applies an explicit override immediately', () => {
  const { chart } = draw({
    xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: AXES.yAxis,
    series: [{ id: 's', type: 'bar', ...STYLE, data: [2, 3] }],
  });
  const mark = path(chart, 0);
  chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 0 });
  paint(chart);
  expect(fill(mark)).toBe(rgb(NORMAL));
  expect(stateTracks(mark)).toEqual([DURATION]);
  settle(chart);

  chart.setOption({ series: [{ id: 's', data: [3, 4] }] });
  expect(path(chart, 0)).toBe(mark);
  expectSelected(mark);
  settle(chart);
  expectSelected(mark);

  chart.setOption({ series: [{ id: 's', selectedMap: { a: false } }] });
  expect(path(chart, 0)).toBe(mark);
  expect(fill(mark)).toBe(rgb(NORMAL));
  expect(stateTracks(mark)).toEqual([]);
  settle(chart);
  expect(fill(mark)).toBe(rgb(NORMAL));
});

it('keeps the native option selection transition on a non-stock boxplot', () => {
  const { chart } = draw({
    xAxis: { type: 'category', data: ['a'] }, yAxis: AXES.yAxis,
    series: [{ id: 'box', type: 'boxplot', ...STYLE, data: [[1, 2, 3, 4, 5]], selectedMap: { a: true } }],
  });
  const mark = path(chart, 0);
  expect(fill(mark)).toBe(rgb(NORMAL));
  expect(stateTracks(mark)).toEqual([DURATION]);
  settle(chart);
  expectSelected(mark);
});
