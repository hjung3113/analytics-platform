import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, LegendComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts, SeriesModel } from 'echarts/core';
import type { CustomSeriesOption } from 'echarts/charts';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { I18nProvider } from '@ap/kernel';
import { applyMotionPreference } from '@ap/ui';
import EChartImpl, { resolveOption } from '../EChartImpl';
import { baseTextStyle, EChart } from '../EChart';
import { chartAxisTextStyle, chartMarkFontSize } from '../chartMarks';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { itemAt } from '../../itemAt';

echarts.use([BarChart, DataZoomComponent, GridComponent, LegendComponent, SVGRenderer]);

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
  return itemAt(chart.getOption().dataZoom as LiveZoom[], 0);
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

    expect(axes(chart, 'xAxis')[0]?.axisLabel.color).toBe('red');
    await changeTheme(chart);
    expect(axes(chart, 'xAxis')[0]?.axisLabel.color).toBe('red');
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

    expect(axes(chart, 'yAxis').map(axis => axis.id)).toEqual(['b', 'c']);
    await changeTheme(chart);
    const [b, c] = axes(chart, 'yAxis');
    expect(c?.axisLabel).toMatchObject({ fontSize: 14, color: 'rgb(55,65,81)' });
    expect(b?.axisLabel).toMatchObject({ fontSize: 14, color: 'red' });
  });

  it('refreshes typography on a key declared only by an inactive media branch', async () => {
    const { chart } = mount({
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: { name: 'Value' },
      media: [{ query: { maxWidth: 100 }, option: { yAxis: { nameTextStyle: { fontSize: 20 } } } }],
      series: [{ type: 'bar', data: [1, 2, 3, 4] }],
    }, 'theme-inactive-key');

    expect(axes(chart, 'yAxis')[0]?.nameTextStyle.fontSize).toBe(12);
    await changeTheme(chart);
    expect(axes(chart, 'yAxis')[0]?.nameTextStyle.fontSize).toBe(14);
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

describe('EChartImpl applies whole options and keeps live zoom (#3607)', () => {
  const numericPlot = {
    animation: false,
    xAxis: { type: 'value', min: 0, max: 100 },
    yAxis: { type: 'value', min: 0, max: 100 },
    series: [{ type: 'scatter', data: [[0, 0], [30, 30], [60, 60], [100, 100]] }],
  };
  const moveZoom = (chart: ECharts, dataZoomId: string) =>
    act(() => chart.dispatchAction({ type: 'dataZoom', dataZoomId, start: 30, end: 60 }));
  const draw = (option: Record<string, unknown>, ariaLabel: string) =>
    <><style>{THEME_STYLE}</style><EChartImpl option={option} ariaLabel={ariaLabel} /></>;
  const zooms = (chart: ECharts) => chart.getOption().dataZoom as (LiveZoom & { id: string })[];

  describe('zoom model resets keep direct EChart interactions', () => {
    const makeOption = (seriesId: string, zoom: Record<string, unknown> = {}) => ({
      ...numericPlot,
      grid: { left: 20, right: 20, top: 20, bottom: 20 },
      brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
      dataZoom: [{ id: 'z', type: 'inside', throttle: 0, ...zoom }],
      series: numericPlot.series.map(series => ({ ...series, id: seriesId })),
    });
    const label = 'zoom-reset-interaction';
    const draw = (option: ReturnType<typeof makeOption>) => <I18nProvider><EChart option={option} ariaLabel={label} /></I18nProvider>;
    const mountChart = async (option: ReturnType<typeof makeOption>) => {
      const { findByRole, rerender } = render(draw(option));
      const plot = await findByRole('img', { name: label });
      const chart = await waitFor(() => {
        const instance = echarts.getInstanceByDom(plot);
        assert.isDefined(instance, 'Zoom chart instance is ready');
        return instance;
      });
      return { chart, apply: (next: ReturnType<typeof makeOption>) => rerender(draw(next)) };
    };
    const pointer = (chart: ECharts, type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
      act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: x, zrY: y })));
    };

    it.each([
      { reset: 'omitted ends after a user zoom', zoom: {}, moved: true, expected: { start: 30, end: 60 } },
      {
        reset: 'a removed rangeMode',
        zoom: { start: 20, end: 70, startValue: 5, endValue: 90 },
        before: { rangeMode: ['value', 'value'] },
        moved: false,
        expected: { start: 20, end: 70 },
      },
    ])('preserves the Brush selection with $reset', async ({ zoom, before, moved, expected }) => {
      const { chart, apply } = await mountChart(makeOption('before', { ...zoom, ...before }));
      if (moved) moveZoom(chart, 'z');
      const selection = { brushType: 'lineX', xAxisIndex: 0, coordRange: [37, 53] };
      const brushAreas = () => (chart as unknown as {
        getModel(): { getComponent(type: 'brush'): { areas: unknown[] } };
      }).getModel().getComponent('brush').areas;
      act(() => chart.dispatchAction({ type: 'brush', areas: [selection] }));
      expect(brushAreas()).toMatchObject([selection]);

      apply(makeOption('after', zoom));

      expect(liveZoom(chart)).toMatchObject(expected);
      expect(brushAreas()).toMatchObject([selection]);
    });

    it('continues an in-progress pan across a reset of omitted zoom ends', async () => {
      const { chart, apply } = await mountChart(makeOption('before'));
      moveZoom(chart, 'z');
      const [x, y] = chart.convertToPixel({ gridIndex: 0 }, [45, 50]) as [number, number];
      const [movedX] = chart.convertToPixel({ gridIndex: 0 }, [51, 50]) as [number, number];
      pointer(chart, 'mousedown', x, y);

      apply(makeOption('after'));
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
      pointer(chart, 'mousemove', movedX, y);
      pointer(chart, 'mouseup', movedX, y);

      const { start, end } = liveZoom(chart);
      expect(start).toBeCloseTo(24);
      expect(end).toBeCloseTo(54);
    });

    it('ends an in-progress Brush drag once across a reset of omitted zoom ends', async () => {
      const { chart, apply } = await mountChart(makeOption('before'));
      moveZoom(chart, 'z');
      const brushEnd = vi.fn();
      chart.on('brushend', brushEnd);
      act(() => chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } }));
      const [startX, y] = chart.convertToPixel({ gridIndex: 0 }, [37, 50]) as [number, number];
      const [middleX] = chart.convertToPixel({ gridIndex: 0 }, [45, 50]) as [number, number];
      const [endX] = chart.convertToPixel({ gridIndex: 0 }, [53, 50]) as [number, number];
      pointer(chart, 'mousedown', startX, y);
      pointer(chart, 'mousemove', middleX, y);

      apply(makeOption('after'));
      expect(brushEnd).not.toHaveBeenCalled();
      pointer(chart, 'mousemove', endX, y);
      pointer(chart, 'mouseup', endX, y);

      expect(brushEnd).toHaveBeenCalledTimes(1);
      expect(brushEnd).toHaveBeenCalledWith(expect.objectContaining({ areas: [expect.objectContaining({ coordRange: [37, 53] })] }));
    });
  });

  it.each([false, true])('preserves the brush debounce on equal zoom redraw (pending: %s)', pending => {
    const delay = 120;
    const option = {
      animation: false,
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
      dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
      brush: { xAxisIndex: 0, brushType: 'lineX', throttleType: 'debounce', throttleDelay: delay },
      toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
      series: [{ id: 'before', type: 'bar', data: [1, 2, 3, 4] }],
    };
    const label = 'zoom-brush-debounce';
    const selected = vi.fn();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const { chart, rerender } = mount(option, label);
      chart.on('brushselected', selected);
      moveZoom(chart, 'z');
      vi.advanceTimersByTime(delay);
      selected.mockClear();
      const coordRange = [1, 2];
      if (pending) {
        act(() => chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange }] }));
      }
      vi.advanceTimersByTime(delay / 2);
      const setOption = vi.spyOn(chart, 'setOption');
      const dispatch = vi.spyOn(chart, 'dispatchAction');
      rerender(draw({ ...option, series: [{ id: 'after', type: 'bar', data: [4, 3, 2, 1] }] }, label));
      const calls = [setOption.mock.calls.length, dispatch.mock.calls.filter(([action]) => action.type === 'dataZoom').length];
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
      vi.advanceTimersByTime(delay / 2 - 1);
      expect(selected).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      if (pending) {
        expect(selected).toHaveBeenCalledWith(expect.objectContaining({
          batch: [expect.objectContaining({
            areas: [expect.objectContaining({ coordRange })],
            selected: [expect.objectContaining({ seriesId: 'before', dataIndex: [1, 2] })],
          })],
        }));
      }
      vi.advanceTimersByTime(delay);
      expect(selected).toHaveBeenCalledTimes(pending ? 1 : 0);
      expect(calls).toEqual([2, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])('draws a changed linked zoom group like a fresh chart (transitive: %s)', transitive => {
    const makeOption = (lastStart: number) => ({
      ...numericPlot,
      dataZoom: [
        { id: 'a', type: 'inside', xAxisIndex: 0 },
        ...(transitive ? [{ id: 'b', type: 'slider', xAxisIndex: 0, yAxisIndex: 0, start: 0, end: 100 }] : []),
        { id: 'c', type: 'slider', ...(transitive ? { yAxisIndex: 0 } : { xAxisIndex: 0 }), start: lastStart, end: 100 },
      ],
    });
    const label = 'linked-zoom';
    const { chart, rerender, unmount } = mount(makeOption(0), label);
    moveZoom(chart, 'a');

    const next = makeOption(20);
    rerender(draw(next, label));
    const ranges = (instance: ECharts) => zooms(instance).map(({ id, start, end }) => [id, start, end]);
    const redrawn = ranges(chart);
    unmount();
    const fresh = mount(next, 'fresh-linked-zoom').chart;
    expect(redrawn).toEqual(ranges(fresh));
  });

  it('draws all zooms like a fresh chart when a slider joins the existing x axis', () => {
    const inside = { id: 'a', type: 'inside', xAxisIndex: 0, start: 0, end: 100 };
    const label = 'added-linked-zoom';
    const { chart, rerender, unmount } = mount({ ...numericPlot, dataZoom: [inside] }, label);
    const ranges = (instance: ECharts) => zooms(instance).map(({ id, start, end }) => [id, start, end]);
    moveZoom(chart, 'a');
    expect(ranges(chart)).toEqual([['a', 30, 60]]);

    const next = {
      ...numericPlot,
      dataZoom: [inside, { id: 'b', type: 'slider', xAxisIndex: 0, start: 0, end: 100 }],
    };
    rerender(draw(next, label));
    const redrawn = ranges(chart);
    unmount();
    const fresh = mount(next, 'fresh-added-linked-zoom').chart;
    expect(redrawn).toEqual(ranges(fresh));
  });

  it('lets an active media entry without an id supply its changed range', () => {
    const makeOption = (start: number, end: number) => ({
      baseOption: { ...numericPlot, dataZoom: [{ id: 'z', type: 'inside', xAxisIndex: 0, start: 0, end: 100 }] },
      media: [{ query: { minWidth: 1 }, option: {
        dataZoom: [{ id: 'other', type: 'inside', yAxisIndex: 0 }, { start, end }],
      } }],
    });
    const label = 'idless-media';
    const { chart, rerender } = mount(makeOption(10, 90), label);
    moveZoom(chart, 'z');
    rerender(draw(makeOption(20, 70), label));
    expect(zooms(chart).find(zoom => zoom.id === 'z')).toMatchObject({ start: 20, end: 70 });
  });

  it('resets a zoom when only an inactive declaration of its id changes', () => {
    const makeOption = (start: number) => ({
      ...numericPlot,
      dataZoom: [{ id: 'z', type: 'inside', xAxisIndex: 0, start: 0, end: 100 }],
      media: [{ query: { maxWidth: 100 }, option: { dataZoom: [{ id: 'z', start, end: 90 }] } }],
    });
    const label = 'inactive-zoom-declaration';
    const { chart, rerender } = mount(makeOption(10), label);
    moveZoom(chart, 'z');
    rerender(draw(makeOption(20), label));
    expect(liveZoom(chart)).toMatchObject({ start: 0, end: 100 });
    act(() => chart.resize({ width: 80 }));
    expect(liveZoom(chart)).toMatchObject({ start: 20, end: 90 });
  });

  it('replaces a zoom when its id changes but its type and axes stay the same', () => {
    const makeOption = (id: string) => ({
      ...numericPlot, dataZoom: [{ id, type: 'inside', xAxisIndex: 0, start: 10, end: 90 }],
    });
    const label = 'zoom-id-replaced';
    const { chart, rerender } = mount(makeOption('before'), label);
    moveZoom(chart, 'before');
    rerender(draw(makeOption('after'), label));
    expect(zooms(chart)).toMatchObject([{ id: 'after', start: 10, end: 90 }]);
  });

  const freshChart = (option: Record<string, unknown>, label: string) => {
    const { getByRole } = render(draw(option, label));
    return echarts.getInstanceByDom(getByRole('img', { name: label }))!;
  };
  const ranges = (chart: ECharts) => zooms(chart).map(({ id, start, end, startValue, endValue }) => ({
    id, start, end, startValue, endValue,
  }));

  it.each([
    { removed: 'start', before: { start: 20, end: 90 }, after: { end: 70 }, moved: false },
    { removed: 'start after a user zoom', before: { start: 20, end: 90 }, after: { end: 70 }, moved: true },
    {
      removed: 'rangeMode',
      before: { start: 20, end: 70, startValue: 5, endValue: 90, rangeMode: ['value', 'value'] },
      after: { start: 20, end: 70, startValue: 5, endValue: 90 },
      moved: false,
    },
    {
      removed: 'xAxisId',
      before: { start: 0, end: 100, xAxisId: 'x2' },
      after: { start: 0, end: 100 },
      moved: false,
    },
  ])('draws a root zoom like a fresh chart after removing $removed', ({ before, after, moved }) => {
    const makeOption = (zoom: Record<string, unknown>) => ({
      ...numericPlot,
      xAxis: [{ ...numericPlot.xAxis, id: 'x1' }, { ...numericPlot.xAxis, id: 'x2', max: 200 }],
      dataZoom: [{ id: 'z', type: 'inside', ...zoom }],
    });
    const label = 'zoom-removed-key';
    const { chart, rerender } = mount(makeOption(before), label);
    if (moved) moveZoom(chart, 'z');
    const next = makeOption(after);

    rerender(draw(next, label));

    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-removed-key')));
  });

  it('draws omitted zoom ends like a fresh chart when an axis move changes the targets', () => {
    const makeOption = (gridIndex: number) => ({
      animation: false,
      grid: [{ top: 0, height: 60 }, { top: 100, height: 60 }],
      xAxis: [0, gridIndex, 1].map(grid => ({ type: 'category', data: CATEGORIES, gridIndex: grid })),
      yAxis: [{ type: 'value', gridIndex: 0 }, { type: 'value', gridIndex: 1 }],
      series: [
        { id: 's0', type: 'bar', data: [1, 2, 3], xAxisIndex: 0, yAxisIndex: 0 },
        { id: 's1', type: 'bar', data: [1, 2, 3], xAxisIndex: 2, yAxisIndex: 1 },
      ],
      dataZoom: [
        { id: 'a', type: 'inside' },
        { id: 'b', type: 'slider', xAxisIndex: 1, start: 0, end: 100 },
      ],
    });
    const label = 'zoom-axis-move-omitted-ends';
    const { chart, rerender } = mount(makeOption(1), label);
    moveZoom(chart, 'a');
    const next = makeOption(0);

    rerender(draw(next, label));

    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-axis-move-omitted-ends')));
  });

  it('keeps a zoom dispatched from updated on the next equal-declaration apply', () => {
    const makeOption = (start: number, end: number) => ({
      ...numericPlot,
      dataZoom: [{ id: 'z', type: 'inside', start, end }],
    });
    const label = 'zoom-during-updated';
    const { chart, rerender } = mount(makeOption(0, 100), label);
    const zoomOnUpdated = () => {
      chart.off('updated', zoomOnUpdated);
      chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', start: 30, end: 60 });
    };
    chart.on('updated', zoomOnUpdated);
    rerender(draw(makeOption(5, 95), label));
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });

    const next = makeOption(5, 95);
    rerender(draw(next, label));

    const fresh = freshChart(next, 'fresh-zoom-during-updated');
    moveZoom(fresh, 'z');
    expect(ranges(chart)).toEqual(ranges(fresh));
  });

  it('lets a changed slider formatter reset all linked zooms like a fresh chart', () => {
    const makeOption = (labelFormatter: () => string) => ({
      ...numericPlot,
      dataZoom: [
        { id: 'a', type: 'inside', xAxisIndex: 0, start: 0, end: 100 },
        { id: 'b', type: 'slider', xAxisIndex: 0, start: 0, end: 100, labelFormatter },
      ],
    });
    const label = 'zoom-formatter-identity';
    const { chart, rerender } = mount(makeOption(() => 'first'), label);
    moveZoom(chart, 'a');
    const next = makeOption(() => 'second');

    rerender(draw(next, label));

    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-formatter')));
  });

  it('lets the declaration win when an axis move alone changes the targets', () => {
    const makeOption = (gridIndex: number) => ({
      animation: false,
      grid: [{ top: 0, height: 60 }, { top: 100, height: 60 }],
      xAxis: [0, gridIndex, 1].map(grid => ({ type: 'category', data: CATEGORIES, gridIndex: grid })),
      yAxis: [{ type: 'value', gridIndex: 0 }, { type: 'value', gridIndex: 1 }],
      series: [
        { id: 's0', type: 'bar', data: [1, 2, 3], xAxisIndex: 0, yAxisIndex: 0 },
        { id: 's1', type: 'bar', data: [1, 2, 3], xAxisIndex: 2, yAxisIndex: 1 },
      ],
      dataZoom: [
        { id: 'a', type: 'inside', start: 0, end: 100 },
        { id: 'b', type: 'slider', xAxisIndex: 1, start: 0, end: 100 },
      ],
    });
    const label = 'zoom-axis-move';
    const { chart, rerender } = mount(makeOption(1), label);
    moveZoom(chart, 'a');
    const next = makeOption(0);

    rerender(draw(next, label));

    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-axis-move')));
  });

  it('uses the base start when a changed anonymous media zoom declares only the end', () => {
    const makeOption = (end: number) => ({
      baseOption: { ...numericPlot, dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }] },
      media: [{ query: { minWidth: 100 }, option: { dataZoom: [{ end }] } }],
    });
    const label = 'zoom-media-end-only';
    const { chart, rerender } = mount(makeOption(90), label);
    moveZoom(chart, 'z');
    const next = makeOption(70);

    rerender(draw(next, label));

    expect(liveZoom(chart)).toMatchObject({ start: 0, end: 70 });
    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-media-end')));
  });

  it('replays an inactive branch after a series-only apply without user input', () => {
    const makeOption = (data: number[]) => ({
      baseOption: {
        ...numericPlot,
        xAxis: { type: 'category', data: CATEGORIES },
        series: [{ type: 'bar', data }],
        dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
      },
      media: [{ query: { maxWidth: 100 }, option: { dataZoom: [{ id: 'z', start: 20, end: 70 }] } }],
    });
    const label = 'zoom-inactive-branch';
    const { chart, rerender } = mount(makeOption([1, 2, 3, 4]), label);
    const refreshed = makeOption([4, 3, 2, 1]);
    rerender(draw(refreshed, label));
    act(() => chart.resize({ width: 80 }));
    expect(liveZoom(chart)).toMatchObject({ start: 20, end: 70 });

    // ECharts keeps the last branch range when the width stops matching. A new apply uses the declaration.
    act(() => chart.resize({ width: CHART_WIDTH }));
    expect(liveZoom(chart)).toMatchObject({ start: 20, end: 70 });
    const next = makeOption([1, 2, 3, 4]);
    rerender(draw(next, label));

    expect(ranges(chart)).toEqual(ranges(freshChart(next, 'fresh-zoom-after-resize')));
  });

  it.each(['declaration', 'action'])('uses native range precedence for a later %s with both range forms', source => {
    const makeOption = (bounds: LiveZoom) => ({
      ...numericPlot,
      dataZoom: [{ id: 'z', type: 'inside', xAxisIndex: 0, ...bounds }],
    });
    const initial = { start: 0, end: 100, startValue: 0, endValue: 100 };
    const both = { start: 20, end: 70, startValue: 5, endValue: 90 };
    const label = 'zoom-both-range-forms';
    const { chart, rerender } = mount(makeOption(initial), label);
    const moveByValue = (target: ECharts) =>
      act(() => target.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', startValue: 30, endValue: 60 }));
    const moveByBoth = (target: ECharts) =>
      act(() => target.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', ...both }));
    moveByValue(chart);
    rerender(draw(makeOption(initial), label));
    expect(liveZoom(chart)).toMatchObject({ startValue: 30, endValue: 60 });

    const fresh = freshChart(makeOption(source === 'declaration' ? both : initial), 'fresh-zoom-both-range-forms');
    if (source === 'declaration') {
      rerender(draw(makeOption(both), label));
    } else {
      moveByBoth(chart);
      moveByValue(fresh);
      moveByBoth(fresh);
    }

    expect(ranges(chart)).toEqual(ranges(fresh));
  });

  it('keeps the raw one-ended action and value mode on an ordinary media reapply', () => {
    const makeOption = (data: number[][]) => ({
      ...numericPlot,
      dataZoom: [{ type: 'inside', xAxisIndex: 0, rangeMode: ['value', 'percent'] }],
      media: [{ query: { minWidth: 1 }, option: { dataZoom: [{ startValue: 20, end: 90 }] } }],
      series: [{ type: 'scatter', data }],
    });
    const label = 'zoom-raw-one-ended-action';
    const { chart, rerender } = mount(makeOption([[35, 3]]), label);
    const getZoomModel = () => (chart as unknown as {
      getModel: () => { getComponent: (type: string) => { settledOption: object; getRangePropMode: () => string[] } };
    }).getModel().getComponent('dataZoom');
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    act(() => chart.dispatchAction({ type: 'dataZoom', end: 50 }));
    const settled = { ...getZoomModel().settledOption };

    rerender(draw(makeOption([[40, 3]]), label));

    expect(liveZoom(chart)).toMatchObject({ start: 0, end: 50 });
    expect(getZoomModel().getRangePropMode()).toEqual(['value', 'percent']);
    expect(getZoomModel().settledOption).toEqual(settled);
  });

  it('sends the resolved media option whole and keeps the live range without a datazoom event', () => {
    const makeOption = (data: number[]) => ({
      animation: false,
      xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
      dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
      media: [{ query: { minWidth: 1 }, option: { dataZoom: [{ id: 'z', start: 10, end: 90 }] } }],
      series: [{ type: 'bar', data }],
    });
    const label = 'zoom-option-unchanged';
    const { chart, rerender } = mount(makeOption([1, 2, 3, 4]), label);
    moveZoom(chart, 'z');
    const apply = vi.spyOn(chart, 'setOption');
    const zoomEvent = vi.fn();
    chart.on('datazoom', zoomEvent);
    const next = makeOption([4, 3, 2, 1]);

    rerender(draw(next, label));

    expect(apply).toHaveBeenCalledTimes(1);
    expect(zoomEvent).not.toHaveBeenCalled();
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
    expect(apply.mock.calls[0]?.[0]).toEqual(resolveOption(next, {
      axisText: chartAxisTextStyle(chart.getDom()),
      baseText: { ...baseTextStyle },
      markSize: chartMarkFontSize(chart.getDom()),
      tooltipHost: () => null,
    }));
  });

  it('keeps independent datazoom listeners and the zoom after rebinding onEvents', () => {
    const makeOption = () => ({
      ...numericPlot,
      dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
      media: [{ query: { minWidth: 1 }, option: { dataZoom: [{ id: 'z', start: 10, end: 90 }] } }],
    });
    const external = vi.fn();
    const consumer = vi.fn();
    const label = 'zoom-rebound-listeners';
    const tree = (onEvents: ComponentProps<typeof EChartImpl>['onEvents']) =>
      <EChartImpl option={makeOption()} ariaLabel={label} onEvents={onEvents} />;
    const { rerender, getByRole } = render(tree({ datazoom: consumer }));
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    chart.on('datazoom', external);

    rerender(tree({ click: vi.fn() }));
    moveZoom(chart, 'z');
    rerender(tree({ click: vi.fn() }));

    expect(consumer).not.toHaveBeenCalled();
    expect(external).toHaveBeenCalledTimes(1);
    expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
  });

  it('keeps raw value bounds through a theme redraw before the axis grows', async () => {
    const makeOption = (max: number) => ({
      ...numericPlot,
      xAxis: { ...numericPlot.xAxis, max },
      dataZoom: [{ id: 'z', type: 'inside', xAxisIndex: 0, startValue: 0, endValue: 100 }],
    });
    const label = 'raw-value-zoom';
    const { chart, rerender } = mount(makeOption(100), label);
    act(() => chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', startValue: 20, endValue: 140 }));
    const root = document.documentElement;
    const previousTheme = root.getAttribute('data-theme');
    try {
      const applied = vi.spyOn(chart, 'setOption');
      await act(async () => { root.setAttribute('data-theme', 'theme-zoom-test'); });
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(applied).toHaveBeenCalled();
      rerender(draw(makeOption(200), label));
      expect(liveZoom(chart)).toMatchObject({ startValue: 20, endValue: 140 });
    } finally {
      if (previousTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', previousTheme);
    }
  });

  it('keeps an unset value end of a mixed zoom when the axis grows', () => {
    const makeOption = (min: number) => ({
      ...numericPlot,
      xAxis: { ...numericPlot.xAxis, min },
      dataZoom: [{ id: 'z', type: 'inside', xAxisIndex: 0, rangeMode: ['value', 'percent'], end: 100 }],
    });
    const label = 'unset-value-zoom';
    const { chart, rerender } = mount(makeOption(0), label);
    act(() => chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', end: 70 }));
    rerender(draw(makeOption(0), label));
    rerender(draw(makeOption(-100), label));
    expect(liveZoom(chart)).toMatchObject({ rangeMode: ['value', 'percent'], startValue: -100, end: 70 });
  });
});

it.each(['flat', 'media'] as const)('changes live pointer and highlight motion without resetting the open chart (%s)', async (shape) => {
  const previous = document.documentElement.getAttribute('data-motion');
  applyMotionPreference('on');
  const drawing = {
    animationDurationUpdate: 300,
    stateAnimation: { duration: 300 },
    xAxis: { type: 'category', data: CATEGORIES },
    yAxis: {},
    tooltip: { trigger: 'axis', axisPointer: { type: 'line' } },
    brush: { xAxisIndex: 0 },
    dataZoom: { type: 'inside', start: 0, end: 100 },
    series: [{ type: 'bar', data: [1, 2, 3, 4], emphasis: { itemStyle: { color: 'red' } } }],
  };
  const option = shape === 'flat' ? drawing : {
    baseOption: drawing,
    media: [{ query: { minWidth: 1 }, option: { tooltip: { axisPointer: { animation: 'auto' } }, series: { animation: true } } }],
  };
  const { chart, getByRole, unmount } = mount(option, 'live motion');
  const pointer = (category: string) => {
    chart.dispatchAction({ type: 'updateAxisPointer', x: chart.convertToPixel({ xAxisIndex: 0 }, category), y: 100 });
    chart.getZr().flush();
  };
  const highlight = () => {
    chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 2 });
    chart.getZr().flush();
  };
  const elements = () => chart.getZr().storage.getDisplayList();
  const pointerAnimating = () => elements().some(el => el.type === 'Line' && el.animators.length > 0);
  const highlightAnimating = () => elements().some(el => el.animators.some(animator => (
    '__fromStateTransition' in animator && animator.__fromStateTransition === 'emphasis'
  )));
  const brushModel = () => (chart as unknown as {
    getModel(): { getComponent(type: 'brush'): { areas: unknown[] } };
  }).getModel().getComponent('brush');
  try {
    chart.dispatchAction({ type: 'dataZoom', start: 25, end: 100 });
    chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [1, 2] }] });
    chart.getZr().flush();
    const zoom = liveZoom(chart);
    const brush = brushModel();
    const areas = structuredClone(brush.areas);
    expect(areas).toHaveLength(1);
    pointer('b');
    pointer('c');
    expect(pointerAnimating()).toBe(true);
    await frame();
    expect(pointerAnimating()).toBe(true);

    act(() => applyMotionPreference('reduce'));
    pointer('d');
    expect(pointerAnimating()).toBe(false);
    highlight();
    await frame();
    expect(highlightAnimating()).toBe(false);

    act(() => applyMotionPreference('on'));
    pointer('b');
    expect(pointerAnimating()).toBe(true);
    chart.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: 2 });
    chart.getZr().flush();
    highlight();
    await frame();
    expect(highlightAnimating()).toBe(true);
    expect(echarts.getInstanceByDom(getByRole('img'))).toBe(chart);
    expect(liveZoom(chart)).toEqual(zoom);
    expect(brushModel()).toBe(brush);
    expect(brushModel().areas).toEqual(areas);
  } finally {
    unmount();
    if (previous === null) document.documentElement.removeAttribute('data-motion');
    else document.documentElement.setAttribute('data-motion', previous);
  }
});

const motionDrawing = {
  xAxis: { type: 'category', data: CATEGORIES }, yAxis: {},
  tooltip: { trigger: 'axis', axisPointer: { type: 'line' } },
};
const frame = () => act(async () => { await new Promise(requestAnimationFrame); });
function movePointer(chart: ECharts, category: string, action = 'updateAxisPointer') {
  chart.dispatchAction({ type: action, x: chart.convertToPixel({ xAxisIndex: 0 }, category), y: 90 });
  chart.getZr().flush();
}
function pointAnimation(chart: ECharts) {
  return chart.getZr().storage.getDisplayList().some(el => el.type.toLowerCase() === 'line' && el.animators.length > 0);
}
function setMotion(choice: 'on' | 'reduce' | 'follow') {
  act(() => applyMotionPreference(choice));
}
function marks(values: number[]) {
  return values.map((value, index) => ({ name: itemAt(CATEGORIES, index), value }));
}
function bars(data = marks([1, 2, 3, 4])) {
  return { id: 's', type: 'bar', data, selectedMode: 'multiple', emphasis: { itemStyle: { color: 'red' } } };
}
function draw(option: Record<string, unknown>, label: string) {
  const view = render(<EChartImpl option={option} ariaLabel={label} markContinuity />);
  return { ...view, chart: echarts.getInstanceByDom(view.getByRole('img', { name: label }))! };
}

function seriesMark(chart: ECharts, dataIndex: number) {
  const data = (chart as unknown as { getModel(): { getSeriesByIndex(index: number): SeriesModel } })
    .getModel().getSeriesByIndex(0).getData();
  const mark = data.getItemGraphicEl(dataIndex);
  assert(mark, `Expected a rendered mark at index ${dataIndex}`);
  return mark;
}

function isMarkPainted(chart: ECharts, mark: ReturnType<typeof seriesMark>) {
  return chart.getZr().storage.getDisplayList().some(element => element === mark);
}

type MotionPointer = { animation?: boolean; value?: number; status?: string };
function motionOption(chart: ECharts) {
  return chart.getOption() as {
    animation?: boolean;
    series: { animation?: boolean; selectedMap?: Record<string, boolean> }[];
    tooltip: { axisPointer: MotionPointer }[];
    xAxis: { axisPointer: MotionPointer }[];
    grid: { left: number }[];
  };
}

describe('real-engine chart motion', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (value: string) => ({ width: String(value).length * 7 }),
    } as CanvasRenderingContext2D);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('data-motion');
  });

  const declared = { animationDuration: 400 };
  it.each([
    ['global', { ...motionDrawing, ...declared, series: [bars()] }],
    ['series', { ...motionDrawing, series: [{ ...bars(), ...declared }] }],
    ['media', { ...motionDrawing, series: [bars()], media: [{ query: { minWidth: 1 }, option: declared }] }],
    ['baseOption', { baseOption: { ...motionDrawing, ...declared, series: [bars()] } }],
  ] as const)('plays declared %s drawing animation in On and finishes it in Reduce', (_scope, option) => {
    setMotion('on');
    const { chart } = mount(option, 'declared animation');
    const zr = chart.getZr();
    zr.flush();
    expect(zr.animation.isFinished()).toBe(false);
    const declaration = motionOption(chart);
    const calls = [vi.spyOn(chart, 'setOption'), vi.spyOn(chart, 'dispatchAction'), vi.spyOn(chart, 'resize')];
    setMotion('reduce');
    zr.flush();
    expect(zr.animation.isFinished()).toBe(true);
    expect(motionOption(chart)).toEqual(declaration);
    setMotion('on');
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });

  it('preserves a declared update duration when the SDK reuses bars', async () => {
    setMotion('on');
    const duration = 400;
    const option = { ...motionDrawing, dataZoom: [], animationDurationUpdate: duration, series: [bars()] };
    const label = 'retained update duration';
    const { chart, rerender } = draw(option, label);
    rerender(<EChartImpl option={{ ...option, series: [bars(marks([3, 4, 1, 2]))] }} ariaLabel={label} markContinuity />);
    await frame();
    expect(chart.getZr().animation.isFinished()).toBe(false);
    expect(chart.getOption().animationDurationUpdate).toBe(duration);
  });

  it('preserves pointer, tooltip and deferred emphasis motion around a lazy Calm drawing', async () => {
    setMotion('on');
    const transitionDuration = 0.4;
    const series = (data?: ReturnType<typeof marks>) => ({ ...bars(data), stateAnimation: { duration: 400 } });
    const option = {
      ...motionDrawing, dataZoom: [], series: [series()],
      xAxis: { ...motionDrawing.xAxis, id: 'pointer-axis' },
      tooltip: { ...motionDrawing.tooltip, id: 'pointer-tip', transitionDuration, axisPointer: { type: 'line', animation: true } },
    };
    const label = 'interaction around drawing';
    const { chart, rerender, getByRole } = draw(option, label);
    movePointer(chart, 'b');
    movePointer(chart, 'c');
    const zr = chart.getZr();
    const pointerClips = zr.storage.getDisplayList().filter(el => el.type.toLowerCase() === 'line')
      .flatMap(el => el.animators.map(animator => animator.getClip())).filter(clip => clip !== null);
    expect(pointerClips.length).toBeGreaterThan(0);
    rerender(<EChartImpl option={{ ...option, series: [series(marks([1, 2, 3]))] }} ariaLabel={label} markContinuity />);
    zr.flush();
    expect(pointerClips.some(clip => clip.animation === zr.animation)).toBe(true);
    await frame();
    expect(pointerClips.some(clip => clip.animation === zr.animation)).toBe(true);
    chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 1 });
    movePointer(chart, 'a');
    movePointer(chart, 'b');
    const tooltip = getByRole('img').nextElementSibling?.firstElementChild as HTMLElement | null;
    expect(tooltip?.textContent).toContain('b');
    expect(tooltip?.style.transition).toContain(`${transitionDuration}s`);
    expect(pointAnimation(chart)).toBe(true);
    await frame();
    expect(pointAnimation(chart)).toBe(true);
    expect(zr.storage.getDisplayList().some(el => el.animators.some(animator =>
      '__fromStateTransition' in animator && animator.__fromStateTransition === 'emphasis'))).toBe(true);
  });

  it('runs animated zoom and Brush actions and hides stock bars on the legend paint', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    setMotion('on');
    const seriesName = 'values';
    const brushFill = '#13579b';
    const { chart } = mount({
      ...motionDrawing, series: [{ ...bars(), name: seriesName }],
      dataZoom: { type: 'inside', start: 0, end: 100 },
      legend: { data: [seriesName] }, brush: { xAxisIndex: 0, brushStyle: { color: brushFill } },
    }, 'action motion');
    const zr = chart.getZr();
    const zoomDuration = 400;
    chart.dispatchAction({ type: 'dataZoom', start: 0, end: 75, animation: { duration: zoomDuration } });
    zr.flush();
    expect(liveZoom(chart)).toMatchObject({ start: 0, end: 75 });
    const zoomedBar = seriesMark(chart, 0);
    const zoomAnimator = zoomedBar.animators.find(animator =>
      animator.scope === 'update' && animator.getMaxTime() === zoomDuration);
    expect(zoomAnimator?.getClip()?.animation === zr.animation).toBe(true);
    chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [0, 1] }] });
    zr.flush();
    const brush = (chart as unknown as { getModel(): { getComponent(type: 'brush'): { areas: unknown[] } } })
      .getModel().getComponent('brush');
    expect(brush.areas).toMatchObject([{ coordRange: [0, 1] }]);
    expect(chart.getDom().querySelector(`svg [fill="${brushFill}"]`)).toBeInTheDocument();
    expect(zr.animation.isFinished()).toBe(false);

    for (const choice of ['on', 'reduce'] as const) {
      setMotion(choice);
      zr.flush();
      const bar = seriesMark(chart, 0);
      expect(isMarkPainted(chart, bar)).toBe(true);
      const animate = vi.spyOn(bar, 'animateTo');
      chart.dispatchAction({ type: 'legendToggleSelect', name: seriesName });
      zr.flush();
      expect.soft(isMarkPainted(chart, bar), choice).toBe(false);
      expect.soft(bar.parent === null, choice).toBe(true);
      expect.soft(animate, choice).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ scope: 'leave' }));
      chart.dispatchAction({ type: 'legendToggleSelect', name: seriesName });
      zr.flush();
      expect(isMarkPainted(chart, seriesMark(chart, 0))).toBe(true);
    }
  });

  it('keeps overlapping media animation declarations on both switches', () => {
    setMotion('on');
    const { chart } = mount({
      ...motionDrawing, series: [bars()],
      media: [
        { query: { minWidth: 1 }, option: {
          animation: false, series: [{ id: 's', animation: false }], tooltip: { axisPointer: { animation: false } },
        } },
        { query: { minWidth: 1 }, option: { series: [{ id: 's', barWidth: 20 }], tooltip: { confine: true } } },
        { query: { minWidth: CHART_WIDTH + 1 }, option: { tooltip: { axisPointer: { animation: true } } } },
      ],
    }, 'overlapping media');
    for (const choice of ['on', 'reduce', 'on'] as const) {
      setMotion(choice);
      const { animation, series, tooltip } = motionOption(chart);
      expect([animation, itemAt(series, 0).animation, itemAt(tooltip, 0).axisPointer.animation]).toEqual([false, false, false]);
      movePointer(chart, 'b');
      movePointer(chart, 'c');
      expect(pointAnimation(chart)).toBe(false);
    }
    // Crossing the boundary opts back into pointer animation. The declaration must survive while Reduce suppresses its paint.
    chart.resize({ width: CHART_WIDTH + 80 });
    expect(itemAt(motionOption(chart).tooltip, 0).axisPointer.animation).toBe(true);
    movePointer(chart, 'b');
    expect(pointAnimation(chart)).toBe(true);
    setMotion('reduce');
    movePointer(chart, 'd');
    expect(itemAt(motionOption(chart).tooltip, 0).axisPointer.animation).toBe(true);
    expect(pointAnimation(chart)).toBe(false);
  });

  it('keeps a click-pinned tooltip and its axis pointer together across both switches', async () => {
    setMotion('on');
    const { chart, getByRole } = mount({
      ...motionDrawing,
      xAxis: { ...motionDrawing.xAxis, axisPointer: { value: 'a' } },
      tooltip: { ...motionDrawing.tooltip, triggerOn: 'click' },
      series: [bars()],
    }, 'click tooltip');
    movePointer(chart, 'c', 'showTip');
    await frame();
    const read = () => ({
      pointer: itemAt(motionOption(chart).xAxis, 0).axisPointer,
      tooltip: getByRole('img').nextElementSibling?.firstElementChild as HTMLElement | null,
    });
    const { pointer, tooltip } = read();
    expect(pointer).toMatchObject({ value: 2, status: 'show' });
    expect(tooltip?.textContent).toContain('c');
    const content = tooltip?.textContent;
    const visibility = tooltip && getComputedStyle(tooltip).visibility;
    expect(visibility).toBe('visible');
    for (const choice of ['reduce', 'on'] as const) {
      setMotion(choice);
      const check = () => {
        const current = read();
        expect(current.pointer).toMatchObject({ value: pointer.value, status: pointer.status });
        expect(current.tooltip?.textContent).toBe(content);
        expect(current.tooltip && getComputedStyle(current.tooltip).visibility).toBe(visibility);
      };
      check();
      await frame();
      check();
    }
  });

  it('switches without engine actions and keeps selection and emphasis', async () => {
    setMotion('on');
    const { chart, getByRole } = mount({
      ...motionDrawing, series: [bars()],
      dataZoom: { type: 'inside', start: 0, end: 100 }, brush: { xAxisIndex: 0 },
    }, 'engine actions');
    chart.dispatchAction({ type: 'dataZoom', start: 10, end: 90 });
    chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [1, 2] }] });
    chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 1 });
    chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 2 });
    await frame();
    const emphasized = () => chart.getZr().storage.getDisplayList().filter(el => el.currentStates?.includes('emphasis'));
    const brush = (chart as unknown as { getModel(): { getComponent(type: 'brush'): { areas: unknown[] } } })
      .getModel().getComponent('brush');
    const areas = structuredClone(brush.areas);
    const zoom = liveZoom(chart);
    const selected = structuredClone(itemAt(motionOption(chart).series, 0).selectedMap);
    const elements = emphasized();
    expect(areas).toHaveLength(1);
    expect(selected).toEqual({ b: true });
    expect(elements.length).toBeGreaterThan(0);
    const calls = [vi.spyOn(chart, 'setOption'), vi.spyOn(chart, 'dispatchAction'), vi.spyOn(chart, 'resize')];
    for (const choice of ['reduce', 'on'] as const) {
      setMotion(choice);
      await frame();
      for (const call of calls) expect(call).not.toHaveBeenCalled();
      expect(echarts.getInstanceByDom(getByRole('img'))).toBe(chart);
      expect(liveZoom(chart)).toEqual(zoom);
      expect(brush.areas).toEqual(areas);
      expect(itemAt(motionOption(chart).series, 0).selectedMap).toEqual(selected);
      expect(emphasized()).toEqual(elements);
    }
  });

  const renderCustom: CustomSeriesOption['renderItem'] = (_params, api) => {
    const [x, y] = api.coord([api.value(0), api.value(1)]);
    return {
      type: 'rect', shape: { x: x ?? 0, y: y ?? 0, width: 10, height: 10 },
      style: { fill: 'blue' }, transition: ['shape'],
      enterFrom: { shape: { x: 0 } }, emphasis: { style: { fill: 'red' } },
    };
  };

  const seriesCases = [
    { type: 'line', data: [1, 2, 3, 4], update: [3, 4, 1, 2] },
    { type: 'bar', data: [1, 2, 3, 4], update: [3, 4, 1, 2] },
    { type: 'scatter', data: [1, 2, 3, 4], update: [3, 4, 1, 2] },
    { type: 'pie', data: marks([1, 2, 3, 4]), update: marks([3, 4, 1, 2]) },
    { type: 'boxplot', data: [[1, 2, 3, 4, 5], [2, 3, 4, 5, 6], [1, 2, 3, 4, 5], [2, 3, 4, 5, 6]],
      update: [[2, 3, 4, 5, 6], [1, 2, 3, 4, 5], [2, 3, 4, 5, 6], [1, 2, 3, 4, 5]] },
    { type: 'custom', renderItem: renderCustom, data: [[0, 1], [1, 2], [2, 3], [3, 4]],
      update: [[0, 3], [1, 4], [2, 1], [3, 2]] },
  ];

  function stagedDrawing(series: Record<string, unknown>, animation: boolean) {
    return {
      ...motionDrawing,
      animation, animationDuration: 400, animationDurationUpdate: 400,
      stateAnimation: { duration: animation ? 300 : 0 },
      tooltip: { ...motionDrawing.tooltip, axisPointer: { type: 'line', animation } },
      xAxis: { ...motionDrawing.xAxis, axisPointer: { animation } },
      dataZoom: { type: 'inside', start: 0, end: 100 },
      series: [{ id: 's', ...series, animation, emphasis: { itemStyle: { color: 'red' } } }],
      media: [
        { query: { minWidth: CHART_WIDTH + 1 }, option: { grid: { left: 54 }, animation, series: [{ id: 's', animation }] } },
        { option: { grid: { left: 40 }, animation } },
      ],
    };
  }

  async function runStages(chart: ECharts, update: () => void, inspect: (stage: string) => void) {
    const check = (stage: string) => {
      chart.getZr().flush();
      inspect(stage);
    };
    check('first draw');
    update();
    check('data update');
    chart.dispatchAction({ type: 'dataZoom', start: 20, end: 90, animation: { duration: 400 } });
    check('zoom payload');
    const original = itemAt(motionOption(chart).grid, 0).left;
    chart.resize({ width: CHART_WIDTH + 80 });
    expect(itemAt(motionOption(chart).grid, 0).left).toBe(54);
    expect(original).toBe(40);
    check('media resize');
    movePointer(chart, 'b');
    movePointer(chart, 'c');
    check('pointer movement');
    chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 2 });
    await frame();
    check('emphasis');
  }

  it.each(seriesCases)('paints every $type stage with no active animators in Reduce', async ({ update, ...series }) => {
    setMotion('reduce');
    const option = stagedDrawing(series, true);
    const label = 'reduced animation stages';
    const { chart, rerender } = mount(option, label);
    expect(motionOption(chart).animation).toBe(true);
    expect(itemAt(motionOption(chart).series, 0).animation).toBe(true);
    await runStages(chart, () => {
      rerender(<><style>{THEME_STYLE}</style><EChartImpl option={stagedDrawing({ ...series, data: update }, true)} ariaLabel={label} /></>);
    }, stage => {
      expect(chart.getZr().animation.isFinished(), stage).toBe(true);
      expect(chart.getZr().storage.getDisplayList().every(el => el.animators.length === 0), stage).toBe(true);
    });
  });

  it('paints the same staged SVG as a declaration with animation disabled at every layer', async () => {
    const { update, ...series } = itemAt(seriesCases, 1);
    const collect = async (animation: boolean) => {
      setMotion(animation ? 'reduce' : 'on');
      const label = 'SVG motion oracle';
      const { chart, rerender, unmount } = mount(stagedDrawing(series, animation), label);
      const snapshots = new Map<string, string>();
      await runStages(chart, () => {
        rerender(<><style>{THEME_STYLE}</style><EChartImpl option={stagedDrawing({ ...series, data: update }, animation)} ariaLabel={label} /></>);
      }, stage => {
        const svg = chart.getDom().querySelector('svg')!;
        snapshots.set(stage, svg.outerHTML.replace(/rgb\(255,\s*0,\s*0\)/g, 'red').replace(/zr\d+-/g, 'zr-'));
      });
      unmount();
      return snapshots;
    };
    const instant = await collect(false);
    const reduced = await collect(true);
    for (const [stage, expected] of instant) expect(reduced.get(stage), stage).toBe(expected);
  });

  it.each(['on', 'reduce'] as const)('detaches a dropped bar on the first paint in %s', async choice => {
    vi.useFakeTimers({ toFake: ['Date'] });
    setMotion(choice);
    const option = { ...motionDrawing, dataZoom: [], series: [bars()] };
    const label = 'dropped bar';
    const { chart, rerender } = draw(option, label);
    const zr = chart.getZr();
    const dropped = seriesMark(chart, CATEGORIES.length - 1);
    expect(isMarkPainted(chart, dropped)).toBe(true);
    const animate = vi.spyOn(dropped, 'animateTo');
    const painted = vi.fn(() => isMarkPainted(chart, dropped));
    zr.on('rendered', painted);
    rerender(<EChartImpl option={{ ...option, series: [bars(marks([1, 2, 3]))] }} ariaLabel={label} markContinuity />);
    await frame();
    zr.off('rendered', painted);
    expect.soft(painted.mock.results[0]?.value).toBe(false);
    expect.soft(dropped.parent === null).toBe(true);
    expect.soft(animate).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ scope: 'leave' }));
  });

  it('completes a declared custom leave callback on the first reduced paint', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    setMotion('on');
    const duration = 400;
    const series = {
      id: 's', type: 'custom', coordinateSystem: 'none', data: [1],
      renderItem: () => ({
        type: 'rect', shape: { x: 10, y: 10, width: 20, height: 20 },
        style: { fill: 'blue', opacity: 1, leaveTo: { opacity: 0 } },
        updateAnimation: { duration },
      }),
    };
    const option = { dataZoom: [], series: [series] };
    const label = 'custom leave';
    const { chart, rerender } = draw(option, label);
    const zr = chart.getZr();
    const leaving = seriesMark(chart, 0);
    rerender(<EChartImpl option={{ ...option, series: [{ ...series, data: [] }] }} ariaLabel={label} markContinuity />);
    await frame();
    expect(leaving.animators.some(animator =>
      animator.scope === 'custom-leave' && animator.getMaxTime() === duration)).toBe(true);
    expect(isMarkPainted(chart, leaving)).toBe(true);
    expect(leaving.parent).not.toBeNull();
    const painted = vi.fn(() => isMarkPainted(chart, leaving));
    zr.on('rendered', painted);
    setMotion('reduce');
    zr.flush();
    zr.off('rendered', painted);
    expect(painted.mock.results[0]?.value).toBe(false);
    expect(leaving.parent).toBeNull();
    expect(zr.animation.isFinished()).toBe(true);
  });

  it('completes scatter group animation on the first reduced paint', () => {
    setMotion('on');
    const option = { ...motionDrawing, animationDurationUpdate: 400,
      series: [{ id: 's', type: 'scatter', data: marks([1, 2, 3, 4]) }] };
    const { chart } = mount(option, 'scatter groups');
    chart.setOption({ series: [{ id: 's', data: marks([3, 4, 1, 2]) }] });
    const groups = chart.getZr().storage.getDisplayList().flatMap(el => el.parent?.isGroup ? [el.parent] : []);
    const active = groups.filter(el => el.animators.length > 0);
    expect(active.length).toBeGreaterThan(0);
    setMotion('reduce');
    chart.getZr().flush();
    expect(active.every(el => el.animators.length === 0)).toBe(true);
    expect(chart.getZr().animation.isFinished()).toBe(true);
  });

  it.each([
    ['follow', false, true], ['follow', true, false], ['on', false, true],
    ['on', true, true], ['reduce', false, false], ['reduce', true, false],
  ] as const)('paints with choice %s and OS reduce %s', (choice, os, animates) => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: os })));
    setMotion(choice);
    const { chart } = mount({
      ...motionDrawing, animation: true, animationDuration: 400,
      series: [bars()],
    }, 'chart motion choice');
    chart.getZr().flush();
    expect(chart.getZr().animation.isFinished()).toBe(!animates);
  });

  it('continues to paint when an incompatible engine omits scene-root access', () => {
    setMotion('on');
    const { chart } = mount({
      ...motionDrawing, animation: true, animationDuration: 400, series: [bars()],
    }, 'incompatible engine');
    const zr = chart.getZr();
    const rendered = vi.fn();
    zr.on('rendered', rendered);
    const roots = vi.spyOn(zr.storage, 'getRoots').mockImplementation(() => {
      throw new Error('Changed zrender scene-root API');
    });
    try {
      setMotion('reduce');
      expect(() => zr.flush()).not.toThrow();
      expect(rendered).toHaveBeenCalledOnce();
      expect(chart.getDom().querySelector('svg path')).toBeInTheDocument();
    } finally {
      roots.mockRestore();
    }
  });
});
