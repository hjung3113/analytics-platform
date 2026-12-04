import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EChartImpl from '../EChartImpl';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

echarts.use([BarChart, DataZoomComponent, GridComponent, SVGRenderer]);

const CHART_WIDTH = 320;
const CHART_HEIGHT = 240;
const ZOOM_MEDIA = [{ query: { minWidth: 1 }, option: { dataZoom: [{ start: 10, end: 90 }] } }];

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context), so the media branch is active.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: CHART_WIDTH, height: CHART_HEIGHT })
    )),
  };
});

type LiveZoom = { start?: number; end?: number; startValue?: unknown; endValue?: unknown; rangeMode?: string[] };

/** The test theme moves the axis caption from 12px to 14px, so the redraw is observable on the SVG. */
const THEME_STYLE = `[aria-label] { --text-caption: 12px; } [data-theme="theme-zoom-test"] [aria-label] { --text-caption: 14px; }`;

const mount = (option: Record<string, unknown>, ariaLabel: string) => {
  const utils = render(<><style>{THEME_STYLE}</style><EChartImpl option={option} ariaLabel={ariaLabel} /></>);
  const chart = echarts.getInstanceByDom(utils.getByRole('img'))!;
  return { ...utils, chart };
};

const CATEGORIES = ['a', 'b', 'c', 'd'];
const categoryLabels = (chart: ECharts) =>
  Array.from(chart.getDom().querySelectorAll<SVGTextElement>('svg text'))
    .filter(label => CATEGORIES.includes(label.textContent ?? ''));

/** Bumps the theme revision with the same option and waits for the new SVG typography. */
const changeTheme = async (chart: ECharts) => {
  const root = document.documentElement;
  const previousTheme = root.getAttribute('data-theme');
  expect(categoryLabels(chart).map(label => label.style.fontSize)).toContain('12px');
  try {
    await act(async () => { root.setAttribute('data-theme', 'theme-zoom-test'); });
    // Wait for the renderer after React's effect, including when the Brush debounce clock is faked.
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(categoryLabels(chart).map(label => label.style.fontSize)).toContain('14px');
  } finally {
    if (previousTheme === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', previousTheme);
  }
};

const liveZoom = (chart: ECharts): LiveZoom => {
  const [zoom] = chart.getOption().dataZoom as LiveZoom[];
  return zoom;
};

afterEach(cleanup);

describe('EChartImpl restores unchanged zoom declarations on a full draw (#3604)', () => {
  it.each([
    { mode: 'replaceMerge', replayMedia: false },
    { mode: 'notMerge with a recreated media zoom', replayMedia: true },
  ])('keeps the moved range on the current model under $mode', async ({ replayMedia }) => {
    const makeOption = (start = 0, end = 100) => ({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
      dataZoom: [{ id: 'zoom', type: 'inside', start, end }],
      ...(replayMedia && { media: [
        { query: { minWidth: 1 }, option: { dataZoom: [{ id: 'zoom', type: 'slider' }] } },
        { query: { minWidth: 1 }, option: { dataZoom: [{ id: 'zoom', type: 'inside', start, end }] } },
      ] }),
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    });
    const ariaLabel = 'full-draw-zoom';
    const tree = (option: ReturnType<typeof makeOption>) => (
      <><style>{THEME_STYLE}</style><EChartImpl option={option} ariaLabel={ariaLabel} /></>
    );
    const { chart, rerender, unmount } = mount(makeOption(), ariaLabel);
    act(() => chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'zoom', start: 30, end: 60 }));
    expect(liveZoom(chart)).toMatchObject({ type: 'inside', start: 30, end: 60 });

    const root = document.documentElement;
    const previousTheme = root.getAttribute('data-theme');
    try {
      await act(async () => {
        root.setAttribute('data-theme', 'theme-zoom-test');
        rerender(tree(makeOption()));
      });
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(categoryLabels(chart).map(label => label.style.fontSize)).toContain('14px');
      expect(liveZoom(chart)).toMatchObject({ type: 'inside', start: 30, end: 60 });

      rerender(tree(makeOption(20, 70)));
      expect(liveZoom(chart)).toMatchObject({ type: 'inside', start: 20, end: 70 });
    } finally {
      unmount();
      if (previousTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', previousTheme);
    }
  });
  it('lets a changed declaration win over a restore on the same zoomed axis', () => {
    const makeOption = (start: number, end: number) => ({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
      dataZoom: [
        { id: 'declared', type: 'inside', xAxisIndex: 0, start, end },
        { id: 'linked', type: 'slider', xAxisIndex: 0, start: 0, end: 100 },
      ],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    });
    const ariaLabel = 'linked-zoom-declarations';
    const { chart, rerender } = mount(makeOption(0, 100), ariaLabel);
    act(() => chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'linked', start: 30, end: 60 }));
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });

    rerender(<><style>{THEME_STYLE}</style><EChartImpl option={makeOption(20, 70)} ariaLabel={ariaLabel} /></>);
    expect(liveZoom(chart)).toMatchObject({ start: 20, end: 70 });
  });

});

describe('EChartImpl theme-only redraw keeps the live zoom (#3573)', () => {
  it('keeps a live zoom over the declared range of an active media branch', async () => {
    const option = {
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
      dataZoom: [{ type: 'inside', start: 0, end: 100 }],
      media: ZOOM_MEDIA, series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const { chart, getByRole, unmount } = mount(option, 'theme-zoom-media');
    expect(liveZoom(chart)).toMatchObject({ start: 10, end: 90 });
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
    try {
      await changeTheme(chart);
      expect(categoryLabels(chart).map(label => label.textContent)).toEqual(['b', 'c']);
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
      expect(getByRole('img')).toHaveAttribute('aria-label', 'theme-zoom-media');
    } finally {
      unmount();
    }
  });

  // Two active branches declare the same zoom id with different types, so the replay builds a new zoom model; the live range must land
  // in the model the engine keeps (#3590 R4-3590 C10).
  it('keeps a live zoom when the media replay rebuilds its model', async () => {
    const option = {
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
      dataZoom: [{ id: 'zoom', type: 'inside', start: 0, end: 100 }],
      media: [
        { query: { minWidth: 1 }, option: { dataZoom: [{ id: 'zoom', type: 'slider' }] } },
        { query: { minWidth: 1 }, option: { dataZoom: [{ id: 'zoom', type: 'inside', start: 10, end: 90 }] } },
      ],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const { chart, unmount } = mount(option, 'theme-zoom-rebuilt');
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom(chart)).toMatchObject({ type: 'inside', start: 30, end: 60 });
    try {
      await changeTheme(chart);
      expect(liveZoom(chart)).toMatchObject({ type: 'inside', start: 30, end: 60 });
    } finally {
      unmount();
    }
  });

  it.each([
    { branch: 'no media branch', media: undefined },
    { branch: 'a media branch declaring percent bounds', media: ZOOM_MEDIA },
  ])('keeps rangeMode and the range of a value zoom ($branch)', async ({ media }) => {
    const option = {
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
      dataZoom: [{ type: 'inside', rangeMode: ['value', 'value'], startValue: 0, endValue: 3 }],
      media, series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const { chart, unmount } = mount(option, 'theme-zoom-range-mode');
    act(() => chart.dispatchAction({ type: 'dataZoom', startValue: 1, endValue: 2 }));
    expect(liveZoom(chart)).toMatchObject({ rangeMode: ['value', 'value'], startValue: 1, endValue: 2 });
    try {
      await changeTheme(chart);
      expect(liveZoom(chart)).toMatchObject({ rangeMode: ['value', 'value'], startValue: 1, endValue: 2 });
    } finally {
      unmount();
    }
  });
});

describe('EChartImpl theme-only redraw touches only the axes (#3573 review R-3586)', () => {
  type LiveAxis = { id: string; axisLabel: { fontSize: number; color?: string; formatter?: unknown }; nameTextStyle: { fontSize: number } };
  const axes = (chart: ECharts, key: 'xAxis' | 'yAxis') => chart.getOption()[key] as LiveAxis[];

  it('keeps a percent move of a zoom declared in value mode (no media branch)', async () => {
    const option = {
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
      dataZoom: [{ type: 'inside', rangeMode: ['value', 'value'], startValue: 0, endValue: 3 }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const { chart, unmount } = mount(option, 'theme-zoom-mode-mismatch');
    // An inside pan sends percent bounds, so the effective mode leaves the declared value mode.
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
    try {
      await changeTheme(chart);
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
    } finally {
      unmount();
    }
  });

  it('keeps the active media branch\'s explicit axis typography and gives a branch-added axis the new defaults', async () => {
    const option = {
      baseOption: {
        xAxis: [{ id: 'bottom', type: 'category', data: ['a', 'b'], axisLabel: { color: 'blue' } }],
        yAxis: [{ id: 'left', type: 'value' }],
        series: [{ type: 'bar', data: [1, 2] }],
      },
      media: [{ query: { minWidth: 1 }, option: {
        xAxis: [{ id: 'bottom', axisLabel: { color: 'red' }, nameTextStyle: { fontSize: 20 } }],
        yAxis: [{ id: 'left' }, { id: 'right', type: 'value', position: 'right' }],
      } }],
    };
    const { chart, unmount } = mount(option, 'theme-zoom-media-axes');
    expect(axes(chart, 'xAxis')[0]).toMatchObject({ axisLabel: { color: 'red' }, nameTextStyle: { fontSize: 20 } });
    expect(axes(chart, 'yAxis').map(axis => axis.axisLabel.fontSize)).toEqual([12, 12]);
    try {
      await changeTheme(chart);
      expect(axes(chart, 'xAxis')[0]).toMatchObject({ axisLabel: { color: 'red', fontSize: 14 }, nameTextStyle: { fontSize: 20 } });
      expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize, axis.nameTextStyle.fontSize])).toEqual([['left', 14, 14], ['right', 14, 14]]);
    } finally {
      unmount();
    }
  });

  // #3590: in a declared panel an equal new option takes one of the equal-drawing exits (nothing else, or only the tooltip moves). An axis
  // the engine built from the theme keeps its own copy of the old text, so new axis text takes the full redraw, as on main, where the
  // resolved branch carried the defaults. The equal-drawing row hands over a structurally equal formatter, and a later tooltip move must
  // still find the axis on the formatter of the option last drawn (R4-3590 C9).
  it.each([
    { exit: 'the equal drawing', move: false },
    { exit: 'the tooltip move', move: true },
  ])('gives a branch-added axis the new defaults when an equal new option would take $exit exit at the theme change', async ({ move }) => {
    const text = { fontSize: 11, fontWeight: 400, color: 'blue' };
    const hosts = [document.createElement('div'), document.createElement('div')];
    hosts.forEach(host => document.body.append(host));
    const formatA = (value: number) => `A${value}`;
    const formatB = (value: number) => `B${value}`;
    const makeOption = (host: HTMLElement, formatter: (value: number) => string) => ({
      xAxis: [{ id: 'bottom', type: 'category', data: ['a', 'b'], axisLabel: { ...text }, nameTextStyle: { ...text } }],
      yAxis: [{ id: 'left', type: 'value', axisLabel: { ...text, formatter }, nameTextStyle: { ...text } }],
      tooltip: { trigger: 'axis', appendTo: host },
      series: [{ type: 'bar', data: [1, 2] }],
      media: [{ query: { minWidth: 1 }, option: { yAxis: [{ id: 'left' }, { id: 'right', type: 'value', position: 'right' }] } }],
    });
    const tree = (option: Record<string, unknown>) => <><style>{THEME_STYLE}</style>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}><EChartImpl option={option} ariaLabel="theme-zoom-equal-option" /></DeclaredQueryPanelContext.Provider>
    </>;
    const { rerender, getByRole, unmount } = render(tree(makeOption(hosts[0]!, formatA)));
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['left', 11], ['right', 12]]);
    const root = document.documentElement;
    try {
      await act(async () => {
        root.setAttribute('data-theme', 'theme-zoom-test');
        rerender(tree(makeOption(hosts[move ? 1 : 0]!, move ? formatA : formatB)));
      });
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize, axis.nameTextStyle.fontSize])).toEqual([['left', 11, 11], ['right', 14, 14]]);
      expect((chart.getOption().tooltip as { appendTo?: unknown }[])[0]!.appendTo).toBe(hosts[move ? 1 : 0]);
      if (!move) {
        act(() => rerender(tree(makeOption(hosts[1]!, formatA))));
        expect((chart.getOption().tooltip as { appendTo?: unknown }[])[0]!.appendTo).toBe(hosts[1]);
        expect(axes(chart, 'yAxis')[0]!.axisLabel.formatter).toBe(formatA);
      }
    } finally {
      root.removeAttribute('data-theme');
      unmount();
      hosts.forEach(host => host.remove());
    }
  });

  // #3590 R5-3590 C12: when every axis declares its text, a theme change with a fresh, equal option changes no axis. Main kept the live
  // zoom there (its drawing stayed equal), and so must the theme patch that the equal-drawing exits now take.
  it.each([
    { exit: 'the equal drawing', move: false },
    { exit: 'the tooltip move', move: true },
  ])('keeps the live zoom of fully styled axes when an equal new option takes $exit exit at the theme change', async ({ move }) => {
    const text = { fontSize: 11, fontWeight: 400, color: 'blue' };
    const hosts = [document.createElement('div'), document.createElement('div')];
    hosts.forEach(host => document.body.append(host));
    const makeOption = (host: HTMLElement) => ({
      xAxis: [{ id: 'bottom', type: 'category', data: ['a', 'b', 'c', 'd'], axisLabel: { ...text }, nameTextStyle: { ...text } }],
      yAxis: [{ id: 'left', type: 'value', axisLabel: { ...text }, nameTextStyle: { ...text } }],
      dataZoom: [{ type: 'inside', start: 0, end: 100 }],
      tooltip: { trigger: 'axis', appendTo: host },
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
      media: [{ query: { minWidth: 1 }, option: { yAxis: [{ id: 'left' }, { id: 'right', type: 'value', position: 'right', axisLabel: { ...text }, nameTextStyle: { ...text } }] } }],
    });
    const tree = (option: Record<string, unknown>) => <><style>{THEME_STYLE}</style>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}><EChartImpl option={option} ariaLabel="theme-zoom-styled" /></DeclaredQueryPanelContext.Provider>
    </>;
    const { rerender, getByRole, unmount } = render(tree(makeOption(hosts[0]!)));
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    const root = document.documentElement;
    try {
      await act(async () => {
        root.setAttribute('data-theme', 'theme-zoom-test');
        rerender(tree(makeOption(hosts[move ? 1 : 0]!)));
      });
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
      expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize, axis.nameTextStyle.fontSize])).toEqual([['left', 11, 11], ['right', 11, 11]]);
      expect((chart.getOption().tooltip as { appendTo?: unknown }[])[0]!.appendTo).toBe(hosts[move ? 1 : 0]);
      if (!move) {
        // The patch kept every callback (this option declares none), so a later tooltip-only move still moves just the tooltip (R6-3590 C13).
        act(() => chart.dispatchAction({ type: 'dataZoom', start: 20, end: 70 }));
        act(() => rerender(tree(makeOption(hosts[1]!))));
        expect((chart.getOption().tooltip as { appendTo?: unknown }[])[0]!.appendTo).toBe(hosts[1]);
        expect(liveZoom(chart)).toMatchObject({ start: 20, end: 70 });
      }
    } finally {
      root.removeAttribute('data-theme');
      unmount();
      hosts.forEach(host => host.remove());
    }
  });

  it('repaints a brushed chart without a debounced brushselected, and a brush gesture still reports one', async () => {
    const BRUSH_DEBOUNCE_MS = 120;
    const drain = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    const option = {
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] }, yAxis: {},
      brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', throttleType: 'debounce', throttleDelay: BRUSH_DEBOUNCE_MS },
      toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const { chart, unmount } = mount(option, 'theme-zoom-brush');
    await drain();
    const selected: unknown[] = [];
    chart.on('brushselected', event => { selected.push(event); });
    try {
      await changeTheme(chart);
      await drain();
      expect(selected).toEqual([]);
      act(() => chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [1, 2] }] }));
      await drain();
      expect(selected).toHaveLength(1);
    } finally {
      unmount();
    }
  });

  it('keeps the explicit name style on the axis targeted by an active media branch', async () => {
    const { chart } = mount({
      xAxis: { type: 'category', data: CATEGORIES },
      yAxis: [{ id: 'left', name: 'Left' }, { id: 'right', name: 'Right' }],
      media: [{ query: { minWidth: 1 }, option: {
        yAxis: [{ name: 'Right', nameTextStyle: { fontSize: 20 } }],
      } }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-name-target');

    expect(axes(chart, 'yAxis').map(axis => axis.nameTextStyle.fontSize)).toEqual([12, 20]);
    await changeTheme(chart);
    expect(axes(chart, 'yAxis').map(axis => axis.nameTextStyle.fontSize)).toEqual([14, 20]);
  });

  it('keeps explicit label color on a root axis with a null id', async () => {
    const { chart } = mount({
      xAxis: { id: null, type: 'category', data: CATEGORIES, axisLabel: { color: 'red' } },
      yAxis: {},
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-null-axis-id');

    expect(axes(chart, 'xAxis')[0].axisLabel.color).toBe('red');
    await changeTheme(chart);
    expect(axes(chart, 'xAxis')[0].axisLabel.color).toBe('red');
  });

  it('applies typography by axis id after a replaceMerge redraw reorders the axes', async () => {
    const shared = {
      xAxis: { type: 'category', data: CATEGORIES },
      dataZoom: [{ type: 'inside' }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    };
    const ariaLabel = 'theme-reordered-axis-ids';
    const { chart, rerender } = mount({ ...shared, yAxis: [{ id: 'a' }, { id: 'b' }] }, ariaLabel);
    rerender(<><style>{THEME_STYLE}</style><EChartImpl
      option={{ ...shared, yAxis: [{ id: 'b', axisLabel: { color: 'red' } }, { id: 'c' }] }}
      ariaLabel={ariaLabel}
    /></>);

    expect(axes(chart, 'yAxis').map(axis => axis.id)).toEqual(['c', 'b']);
    await changeTheme(chart);
    const [c, b] = axes(chart, 'yAxis');
    expect(c.axisLabel).toMatchObject({ fontSize: 14, color: 'rgb(55,65,81)' });
    expect(b.axisLabel).toMatchObject({ fontSize: 14, color: 'red' });
  });

  it('refreshes typography on a key declared only by an inactive media branch', async () => {
    const { chart } = mount({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: { name: 'Value' },
      media: [{ query: { maxWidth: 100 }, option: { yAxis: { nameTextStyle: { fontSize: 20 } } } }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-inactive-key');

    expect(axes(chart, 'yAxis')[0].nameTextStyle.fontSize).toBe(12);
    await changeTheme(chart);
    expect(axes(chart, 'yAxis')[0].nameTextStyle.fontSize).toBe(14);
  });

  it('refreshes the backed-up typography for an axis added on a later resize', async () => {
    const { chart } = mount({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: { id: 'left' },
      media: [{ query: { maxWidth: 100 }, option: {
        yAxis: [{ id: 'left' }, { id: 'right', position: 'right' }],
      } }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-backup-axis');

    expect(axes(chart, 'yAxis').map(axis => axis.id)).toEqual(['left']);
    await changeTheme(chart);
    act(() => chart.resize({ width: 80 }));
    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['left', 14], ['right', 14]]);
  });

  it('delivers the original pending brushselected batch at its original deadline', async () => {
    const debounceMs = 120;
    const elapsedBeforeTheme = 60;
    const coordRange = [1, 2];
    const { chart } = mount({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
      brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', throttleType: 'debounce', throttleDelay: debounceMs },
      toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-pending-brush');
    const selected = vi.fn();
    chart.on('brushselected', selected);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      act(() => chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange }] }));
      vi.advanceTimersByTime(elapsedBeforeTheme);
      await changeTheme(chart);
      vi.advanceTimersByTime(debounceMs - elapsedBeforeTheme - 1);
      expect(selected).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(selected).toHaveBeenCalledWith(expect.objectContaining({
        batch: [expect.objectContaining({
          areas: [expect.objectContaining({ coordRange })],
          selected: [expect.objectContaining({ dataIndex: [1, 2] })],
        })],
      }));
      vi.advanceTimersByTime(debounceMs);
      expect(selected).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
