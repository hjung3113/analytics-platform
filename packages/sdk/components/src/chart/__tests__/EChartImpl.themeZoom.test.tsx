import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EChartImpl from '../EChartImpl';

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

/** The test theme moves the axis caption from 12px to 14px, so the redraw is observable on the engine model. */
const THEME_STYLE = `[aria-label] { --text-caption: 12px; } [data-theme="theme-zoom-test"] [aria-label] { --text-caption: 14px; }`;

const mount = (option: Record<string, unknown>, ariaLabel: string) => {
  const utils = render(<><style>{THEME_STYLE}</style><EChartImpl option={option} ariaLabel={ariaLabel} /></>);
  const chart = echarts.getInstanceByDom(utils.getByRole('img'))!;
  return { ...utils, chart };
};

const axisFontSize = (chart: ECharts) => (chart.getOption().xAxis as { axisLabel: { fontSize: number } }[])[0]!.axisLabel.fontSize;

/** Bumps the theme revision on the mounted chart without changing the option object, and waits for its typography on the engine. */
const changeTheme = async (chart: ECharts) => {
  const root = document.documentElement;
  const previousTheme = root.getAttribute('data-theme');
  expect(axisFontSize(chart)).toBe(12);
  try {
    root.setAttribute('data-theme', 'theme-zoom-test');
    await waitFor(() => expect(axisFontSize(chart)).toBe(14));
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
      expect(liveZoom(chart)).toMatchObject({ start: 30, end: 60 });
      expect(getByRole('img')).toHaveAttribute('aria-label', 'theme-zoom-media');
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
  type LiveAxis = { id: string; axisLabel: { fontSize: number; color?: string }; nameTextStyle: { fontSize: number } };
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
});
