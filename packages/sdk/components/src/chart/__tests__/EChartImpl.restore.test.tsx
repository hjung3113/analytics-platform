import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ComponentProps } from 'react';
import EChartImpl from '../EChartImpl';
import { commitDockPanelGeometry, observeDockPanelGeometry } from '../../dock/panelGeometry';
import { getChartFontGeneration } from '../chartTextMeasure';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';

echarts.use([SVGRenderer]);

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context), so a `minWidth: 1` media branch is active.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: 320, height: 240 })
    )),
  };
});

type ImplProps = ComponentProps<typeof EChartImpl>;
const THEME_STYLE = '[aria-label] { --text-caption: 12px; } [data-theme="restore-test"] [aria-label] { --text-caption: 14px; }';
const LINE_CURSOR = { brushType: 'lineX', brushMode: 'single', silent: true } as const;

const option = (data: number[], more: Record<string, unknown> = {}) => ({
  animation: false,
  brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
  toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
  xAxis: { type: 'category', data: ['a', 'b', 'c'] }, yAxis: {},
  dataZoom: [{ type: 'inside', xAxisIndex: 0, start: 0, end: 100 }],
  series: [{ id: 's', type: 'bar', data }],
  ...more,
});
const tree = (props: Omit<ImplProps, 'ariaLabel'>, visible = true) => (
  <><style>{THEME_STYLE}</style>
    <WorkspacePanelVisibleContext.Provider value={visible}>
      <div data-dock-panel=""><EChartImpl ariaLabel="restore" {...props} /></div>
    </WorkspacePanelVisibleContext.Provider>
  </>
);
const mount = (props: Omit<ImplProps, 'ariaLabel'>) => {
  const view = render(tree(props));
  const chart = echarts.getInstanceByDom(view.getByRole('img'));
  if (!chart) throw new Error('The chart did not start.');
  return { chart, update: (next: Omit<ImplProps, 'ariaLabel'>, visible?: boolean) => view.rerender(tree(next, visible)) };
};
const restore = (chart: ECharts) => act(() => chart.dispatchAction({ type: 'restore' }));
const drawn = (chart: ECharts) => chart.getOption() as {
  series: { data: number[] }[]; dataZoom: { start: number; end: number }[]; grid: { left: number }[];
  xAxis: { axisLabel: { fontSize: number } }[]; textStyle: { fontFamily: string };
};
const brushType = (chart: ECharts) => (chart as unknown as {
  getModel: () => { getComponent: (type: 'brush') => { brushOption: { brushType?: unknown } } };
}).getModel().getComponent('brush').brushOption.brushType;

afterEach(() => { cleanup(); document.documentElement.removeAttribute('data-theme'); });

describe('the engine\'s restore returns to the last applied option (#3670)', () => {
  it.each([
    { state: 'after a merge', more: {} },
    { state: 'with an active media branch', more: { media: [{ query: { minWidth: 1 }, option: { grid: { left: 77 } } }] } },
  ])('equals a new chart given that option $state', ({ more }) => {
    const { chart, update } = mount({ option: option([1, 2, 3], more) });
    const last = option([7, 8, 9], { ...more, dataZoom: [{ type: 'inside', xAxisIndex: 0, start: 20, end: 70 }] });
    update({ option: last });
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));

    restore(chart);

    expect(drawn(chart).series[0]?.data).toEqual([7, 8, 9]);
    expect(drawn(chart).dataZoom[0]).toMatchObject({ start: 20, end: 70 });
    const restored = chart.getOption();
    cleanup();
    expect(restored).toEqual(mount({ option: last }).chart.getOption());
  });

  it('keeps the text of the theme and the font arrival taken by the last merge', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise<void>(() => {}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    });
    const { chart, update } = mount({ option: option([1, 2, 3]) });
    const generation = getChartFontGeneration();
    act(() => { fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone')); });
    await act(async () => { document.documentElement.setAttribute('data-theme', 'restore-test'); });
    update({ option: option([7, 8, 9]) });

    restore(chart);

    expect(getChartFontGeneration()).toBe(generation + 1);
    expect(drawn(chart).textStyle.fontFamily).toContain(`'font-generation-${generation + 1}'`);
    expect(drawn(chart).xAxis[0]?.axisLabel.fontSize).toBe(14);
  });

  it('arms the Brush cursor again, and leaves it alone when the chart declares none', () => {
    const { chart } = mount({ option: option([1, 2, 3]), brushCursor: LINE_CURSOR });
    expect(brushType(chart)).toBe('lineX');
    const dispatch = vi.spyOn(chart, 'dispatchAction');
    restore(chart);
    expect(brushType(chart)).toBe('lineX');
    expect(dispatch.mock.calls.map(([action]) => (action as { type: string }).type)).toEqual(['restore', 'takeGlobalCursor']);
    cleanup();

    const plain = mount({ option: option([1, 2, 3]) }).chart;
    const plainDispatch = vi.spyOn(plain, 'dispatchAction');
    restore(plain);
    expect(plainDispatch).toHaveBeenCalledTimes(1);
  });

  it('forgets the zoom made before it and keeps the one made after it', () => {
    const omitted = (data: number[]) => option(data, { dataZoom: [{ type: 'inside', xAxisIndex: 0 }] });
    const { chart, update } = mount({ option: omitted([1, 2, 3]) });
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    restore(chart);
    expect(drawn(chart).dataZoom[0]).toMatchObject({ start: 0, end: 100 });
    const setOption = vi.spyOn(chart, 'setOption');
    update({ option: omitted([4, 5, 6]) });
    // An unzoomed chart merges its dataZoom; only a recorded zoom resets it first.
    expect(setOption.mock.calls[0]?.[0]).toEqual({ series: [] });
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 10, end: 40 }));
    update({ option: omitted([7, 8, 9]) });
    expect(drawn(chart).dataZoom[0]).toMatchObject({ start: 10, end: 40 });
  });

  it('is complete before the consumer\'s own restore handler, and the next option merges onto it', () => {
    const seen: number[][] = [];
    const onEvents = { restore: (_: unknown, instance: ECharts) => { seen.push(drawn(instance).series[0]?.data ?? []); } };
    const { chart, update } = mount({ option: option([1, 2, 3]), onEvents });
    update({ option: option([7, 8, 9]), onEvents });
    restore(chart);
    expect(seen).toEqual([[7, 8, 9]]);
    update({ option: option([4, 5, 6]), onEvents });
    expect(drawn(chart).series[0]?.data).toEqual([4, 5, 6]);
  });

  it('is taken by a hidden chart when it shows again, or when its image is copied', () => {
    const last = option([7, 8, 9]);
    const { chart, update } = mount({ option: option([1, 2, 3]) });
    update({ option: last });
    update({ option: last }, false);
    restore(chart);
    update({ option: last }, true);
    expect(drawn(chart).series[0]?.data).toEqual([7, 8, 9]);

    update({ option: last }, false);
    restore(chart);
    chart.getDataURL({ type: 'svg' });
    expect(drawn(chart).series[0]?.data).toEqual([7, 8, 9]);
  });

  it('drops the axis limit that only the restored option had', () => {
    const limited = (data: number[], max: object) => option(data, { yAxis: { id: 'y', type: 'value', ...max } });
    const { chart, update } = mount({ option: limited([1, 2, 3], { max: 99 }) });
    update({ option: limited([7, 8, 9], {}) });
    const yMax = () => (chart.getOption() as { yAxis: { max?: number }[] }).yAxis[0]?.max;
    expect(yMax()).toBeUndefined();
    restore(chart);
    expect(yMax()).toBeUndefined();
  });

  it('is taken by the image copied while a dock change holds the drawing', () => {
    const { chart, update } = mount({ option: option([1, 2, 3]) });
    update({ option: option([7, 8, 9]) });
    const seen: (number[] | undefined)[] = [];
    observeDockPanelGeometry(chart.getDom(), {
      fill: () => {
        chart.dispatchAction({ type: 'restore' });
        seen.push(drawn(chart).series[0]?.data);
        chart.getDataURL({ type: 'svg' });
        seen.push(drawn(chart).series[0]?.data);
      },
    });
    act(() => commitDockPanelGeometry([...document.querySelectorAll('[data-dock-panel]')]));
    expect(seen).toEqual([[1, 2, 3], [7, 8, 9]]);
  });
});
