import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { collectMarks } from '../../__tests__/observedMarks';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import EChartImpl from '../EChartImpl';

echarts.use([BarChart, DataZoomComponent, GridComponent, SVGRenderer]);

// The real engine draws with SVG at a fixed size: jsdom has no canvas 2d context.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: 320, height: 240 })),
  };
});

let seen: ReturnType<typeof collectMarks>;
beforeEach(() => { seen = collectMarks(); });
afterEach(() => { cleanup(); seen.stop(); });

const option = (data: number[], range: Record<string, unknown> = {}) => ({
  xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
  dataZoom: [{ id: 'wheel', type: 'inside', ...range }, { id: 'bar', type: 'slider', ...range }],
  series: [{ type: 'bar', data }],
});
const tree = (value: ReturnType<typeof option>, visible = true) => (
  <WorkspacePanelVisibleContext.Provider value={visible}><EChartImpl option={value} ariaLabel="trend" /></WorkspacePanelVisibleContext.Provider>
);
const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
const zoom = (view: ReturnType<typeof render>, start: number, end: number) => {
  const chart = echarts.getInstanceByDom(view.container.querySelector<HTMLElement>('[aria-label="trend"]')!)!;
  act(() => { chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'wheel', start, end }); });
};

it('states a zoom once, with the range of the engine, and nothing for another redraw of it', async () => {
  const view = render(tree(option([1, 2, 3, 4])));
  await frame();
  expect(seen.of('chart-range')).toEqual([]);
  // Before the axis: the engine moves the window inside it, so a copied action would read -20 to 60.
  zoom(view, -20, 60);
  await frame();
  const drawn = [{ chart: 'trend', axis: 'x0', unit: 'percent', start: 0, end: 80 }];
  expect(seen.of('chart-range')).toEqual(drawn);
  view.rerender(tree(option([4, 3, 2, 1])));
  await frame();
  expect(seen.of('chart-range')).toEqual(drawn);
  zoom(view, 0, 100);
  await frame();
  expect(seen.of('chart-range').slice(1)).toMatchObject([{ start: 0, end: 100 }]);
});

it('states a declared range by value when the chart opens on it', async () => {
  render(tree(option([1, 2, 3, 4], { startValue: 1, endValue: 2 })));
  await frame();
  expect(seen.of('chart-range')).toEqual([{ chart: 'trend', axis: 'x0', unit: 'value', start: 1, end: 2 }]);
});

it('states a range set while the panel is hidden only when the panel draws it', async () => {
  const view = render(tree(option([1, 2, 3, 4])));
  await frame();
  view.rerender(tree(option([1, 2, 3, 4]), false));
  zoom(view, 25, 75);
  await frame();
  expect(seen.of('chart-range')).toEqual([]);
  view.rerender(tree(option([1, 2, 3, 4])));
  await frame();
  expect(seen.of('chart-range')).toMatchObject([{ start: 25, end: 75 }]);
});

it('decides when the engine starts whether to watch: a page opts in before it loads', async () => {
  seen.stop();
  const view = render(tree(option([1, 2, 3, 4])));
  await frame();
  seen = collectMarks();
  zoom(view, 25, 75);
  await frame();
  expect(seen.of('chart-range')).toEqual([]);
});
