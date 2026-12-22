import { act, cleanup, render, within } from '@testing-library/react';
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
  const chart = echarts.getInstanceByDom(within(view.container).getByRole('img'));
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
    restore(chart);
    expect(brushType(chart)).toBe('lineX');
    cleanup();

    const plain = mount({ option: option([1, 2, 3]) }).chart;
    restore(plain);
    expect(brushType(plain)).toBeUndefined();
  });

  it('forgets a Brush cursor the chart no longer declares', () => {
    const same = option([1, 2, 3]);
    const { chart, update } = mount({ option: same, brushCursor: LINE_CURSOR });
    update({ option: same });
    restore(chart);
    expect(brushType(chart)).toBeUndefined();
  });

  it('leaves the cursor of a connected chart alone', () => {
    const a = mount({ option: option([1, 2, 3]), brushCursor: { brushType: 'lineX', brushMode: 'single' } }).chart;
    const b = mount({ option: option([4, 5, 6]), brushCursor: { brushType: 'rect', brushMode: 'single' } }).chart;
    a.group = b.group = 'restore-group';
    echarts.connect('restore-group');
    onTestFinished(() => echarts.disconnect('restore-group'));
    const peerCursor = vi.fn();
    b.on('globalcursortaken', peerCursor);

    act(() => a.dispatchAction({ type: 'restore', escapeConnect: true }));
    expect([brushType(a), brushType(b)]).toEqual(['lineX', 'rect']);
    // A plain restore reaches the peer as the engine's own action, and each chart keeps its own cursor.
    restore(a);
    expect([brushType(a), brushType(b)]).toEqual(['lineX', 'rect']);
    expect(peerCursor).not.toHaveBeenCalled();
  });

  it('does not report its cursor to a handler that resets the chart on a cursor change', () => {
    let calls = 0;
    const onEvents = { globalcursortaken: (_: unknown, instance: ECharts) => { if (++calls < 6) instance.dispatchAction({ type: 'restore' }); } };
    const cursor = { brushType: 'lineX', brushMode: 'single' } as const;
    const { chart } = mount({ option: option([1, 2, 3]), brushCursor: cursor, onEvents });
    calls = 0;
    act(() => chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect' } }));
    expect(calls).toBe(1);
    expect(brushType(chart)).toBe('lineX');
  });

  it('ends a Brush in progress and still reports the emptied selection from the repaired chart', () => {
    const seen: unknown[] = [];
    const brushEnd = vi.fn();
    const onEvents = {
      brushend: brushEnd,
      brushselected: (event: unknown, instance: ECharts) => {
        const { areas } = (event as { batch: { areas: unknown[] }[] }).batch[0]!;
        seen.push({ areas: areas.length, data: drawn(instance).series[0]?.data, cursor: brushType(instance) });
      },
    };
    const { chart, update } = mount({ option: option([1, 2, 3]), brushCursor: LINE_CURSOR, onEvents });
    update({ option: option([7, 8, 9]), brushCursor: LINE_CURSOR, onEvents });
    const pointer = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number) => act(() => {
      chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: x, zrY: 100 }));
    });
    pointer('mousedown', 80);
    pointer('mousemove', 160);
    expect(seen).toEqual([{ areas: 1, data: [7, 8, 9], cursor: 'lineX' }]);
    seen.length = 0;

    restore(chart);
    expect(seen).toEqual([{ areas: 0, data: [7, 8, 9], cursor: 'lineX' }]);
    pointer('mousemove', 200);
    pointer('mouseup', 200);
    expect(brushEnd).not.toHaveBeenCalled();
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

  it('puts the snapshot back once more for a handler that itself resets', () => {
    const seen: unknown[] = [];
    const onEvents = { restore: (_: unknown, instance: ECharts) => {
      seen.push(drawn(instance).series[0]?.data);
      if (seen.length === 1) instance.dispatchAction({ type: 'restore' });
    } };
    const { chart, update } = mount({ option: option([1, 2, 3]), onEvents });
    update({ option: option([7, 8, 9]), onEvents });
    restore(chart);
    expect(seen).toEqual([[7, 8, 9], [7, 8, 9]]);
  });

  it('repairs a hidden chart at once, and paints it when it shows', () => {
    const seen: unknown[] = [];
    const onEvents = { restore: (_: unknown, instance: ECharts) => { seen.push(drawn(instance).series[0]?.data); } };
    const { chart, update } = mount({ option: option([1, 2, 3]), onEvents });
    update({ option: option([7, 8, 9]), onEvents });
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }, { flush: true }));
    // Props that arrive while the chart is hidden wait for it to show.
    update({ option: option([4, 5, 6]), onEvents }, false);
    const painted = chart.getDom().innerHTML;

    restore(chart);
    act(() => chart.getZr().flush());
    expect(seen).toEqual([[7, 8, 9]]);
    expect(drawn(chart).dataZoom[0]).toMatchObject({ start: 0, end: 100 });
    expect(chart.getDom().innerHTML).toBe(painted);

    update({ option: option([4, 5, 6]), onEvents }, true);
    act(() => chart.getZr().flush());
    expect(drawn(chart).series[0]?.data).toEqual([4, 5, 6]);
    expect(chart.getDom().innerHTML).not.toBe(painted);
  });

  it('repairs a chart held by a dock change at once, and paints it when the hold ends or its image is copied', () => {
    const { chart, update } = mount({ option: option([1, 2, 3]) });
    update({ option: option([7, 8, 9]) });
    const seen: unknown[] = [];
    chart.on('restore', () => { seen.push(drawn(chart).series[0]?.data); });
    const zoom = () => act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }, { flush: true }));
    const hold = (fill: () => void) => {
      const release = observeDockPanelGeometry(chart.getDom(), { fill });
      act(() => commitDockPanelGeometry([...document.querySelectorAll('[data-dock-panel]')]));
      release?.();
    };
    zoom();
    const zoomed = chart.getDom().innerHTML;
    hold(() => {
      chart.dispatchAction({ type: 'restore' });
      expect(seen).toEqual([[7, 8, 9]]);
      chart.getZr().flush();
      expect(chart.getDom().innerHTML).toBe(zoomed);
    });
    act(() => chart.getZr().flush());
    expect(chart.getDom().innerHTML).not.toBe(zoomed);

    zoom();
    hold(() => {
      chart.dispatchAction({ type: 'restore' });
      chart.getDataURL({ type: 'svg' });
      expect(chart.getDom().innerHTML).not.toBe(zoomed);
    });
    expect(seen).toEqual([[7, 8, 9], [7, 8, 9]]);
  });

  it('keeps an option that waits for its frame in the queue', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(run => frames.push(run));
    onTestFinished(() => { vi.mocked(window.requestAnimationFrame).mockRestore(); });
    const seen: unknown[] = [];
    const queued = (data: number[]) => ({
      option: option(data, { dataZoom: [] }), markContinuity: true,
      onEvents: { restore: (_: unknown, instance: ECharts) => { seen.push(drawn(instance).series[0]?.data); } },
    });
    const { chart, update } = mount(queued([1, 2, 3]));
    update(queued([7, 8, 9]));
    expect(drawn(chart).series[0]?.data).toEqual([1, 2, 3]);

    restore(chart);
    expect(seen).toEqual([[1, 2, 3]]);
    expect(drawn(chart).series[0]?.data).toEqual([1, 2, 3]);
    act(() => { for (const run of frames.splice(0)) run(0); });
    expect(drawn(chart).series[0]?.data).toEqual([7, 8, 9]);
  });

  it('returns to the option being applied when an event of that very apply resets the chart', () => {
    let resets = 1;
    const onEvents = { updated: (_: unknown, instance: ECharts) => { if (resets-- > 0) instance.dispatchAction({ type: 'restore' }); } };
    const { chart, update } = mount({ option: option([1, 2, 3]), onEvents });
    resets = 1;
    update({ option: option([7, 8, 9]), onEvents });
    expect(drawn(chart).series[0]?.data).toEqual([7, 8, 9]);
  });

  it('does nothing for a chart that is gone, also when a handler of the restore removes it', () => {
    const onEvents = { restore: () => { cleanup(); } };
    const { chart } = mount({ option: option([1, 2, 3]), onEvents });
    restore(chart);
    expect(chart.isDisposed()).toBe(true);
    const setOption = vi.spyOn(chart, 'setOption');
    chart.dispatchAction({ type: 'restore' });
    expect(setOption).not.toHaveBeenCalled();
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
});
