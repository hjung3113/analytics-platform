import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TimelineComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EChartImpl from '../EChartImpl';

echarts.use([BarChart, GridComponent, SVGRenderer]);

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context), so a `minWidth: 1` branch is active.
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: 320, height: 240 })
    )),
  };
});

/** The SDK axis caption is 13px here, so an SDK default differs from the engine's own 12px. */
const CAPTION_STYLE = '[aria-label] { --text-caption: 13px; }';
const ACTIVE = { minWidth: 1 };

type LiveAxis = { id: string; name?: string; axisLabel: { fontSize?: number; color?: string } };
const axes = (chart: ECharts, key: 'xAxis' | 'yAxis') => chart.getOption()[key] as LiveAxis[];

const mount = (option: Record<string, unknown>, ariaLabel: string) => {
  const { getByRole } = render(<><style>{CAPTION_STYLE}</style><EChartImpl option={option} ariaLabel={ariaLabel} /></>);
  return echarts.getInstanceByDom(getByRole('img'))!;
};

const chartOption = (yAxis: unknown[], branchYAxis: unknown[], query: Record<string, number> = ACTIVE) => ({
  baseOption: {
    xAxis: { type: 'category', data: ['a', 'b'] },
    yAxis,
    series: [{ type: 'bar', data: [1, 2] }],
  },
  media: [{ query, option: { yAxis: branchYAxis } }],
});

afterEach(cleanup);

it.each([false, true])('preserves timeline options when the engine registers TimelineComponent (explicit base: %s)', explicitBase => {
  echarts.use([TimelineComponent]);
  const timeline = Object.freeze({ axisType: 'category', data: Object.freeze(['first', 'second']), autoPlay: false });
  const base = Object.freeze({
    xAxis: { type: 'category', data: ['a'] }, yAxis: { type: 'value' },
    series: [{ id: 'timeline-bars', type: 'bar', data: [1] }],
  });
  // ECharts accepts root timeline even alongside an explicit baseOption, for legacy declarations.
  const options = Object.freeze([
    Object.freeze({}),
    Object.freeze({ useUTC: false, textStyle: Object.freeze({ fontFamily: 'serif' }), series: [{ id: 'timeline-bars', data: [2] }] }),
  ]);
  const chart = mount(Object.freeze({ ...(explicitBase ? { baseOption: base } : base), timeline, options }), 'timeline-options');
  expect(chart.getOption()).toMatchObject({ useUTC: true, timeline: [{ currentIndex: 0 }], series: [{ data: [1] }] });
  chart.dispatchAction({ type: 'timelineChange', currentIndex: 1 });
  expect(chart.getOption()).toMatchObject({
    useUTC: false, textStyle: { fontFamily: 'serif' }, timeline: [{ currentIndex: 1 }], series: [{ data: [2] }],
  });
  expect(base).not.toHaveProperty('timeline');
});

// A media branch entry is an added axis only when ECharts adds it: matched by id, then name, then index (#3590).
describe('EChartImpl first draw gives SDK axis typography only to axes a media branch adds (#3590)', () => {
  it('keeps the base explicit font when a branch targets the base axis by an id of another type', () => {
    const chart = mount(chartOption(
      [{ id: 1, type: 'value', axisLabel: { fontSize: 20 } }],
      [{ id: '1', position: 'right' }],
    ), 'first-draw-id-type');

    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['1', 20]]);
  });

  it('keeps the base explicit font on a name-targeted axis and styles the axis the index pass adds', () => {
    const chart = mount(chartOption(
      [{ name: 'Left', type: 'value' }, { name: 'Right', type: 'value', axisLabel: { fontSize: 20 } }],
      [{}, { type: 'value', position: 'right', offset: 40 }, { name: 'Right', axisLabel: { color: 'red' } }],
    ), 'first-draw-name-target');

    expect(axes(chart, 'yAxis').map(axis => [axis.name, axis.axisLabel.fontSize, axis.axisLabel.color])).toEqual([
      ['Left', 13, expect.any(String)],
      ['Right', 20, 'red'],
      ['', 13, expect.any(String)],
    ]);
  });

  it('styles an axis without id that the engine adds because an id-matched entry holds the base slot', () => {
    const chart = mount(chartOption(
      [{ id: 'left', type: 'value', axisLabel: { fontSize: 20 } }],
      [{ type: 'value', position: 'right' }, { id: 'left' }],
    ), 'first-draw-id-slot');

    expect(axes(chart, 'yAxis').map(axis => axis.axisLabel.fontSize)).toEqual([20, 13]);
  });

  it('keeps the empty base slot the first draw holds, so the branch fills it and patches the next axis', () => {
    const chart = mount({
      baseOption: {
        xAxis: { type: 'category', data: ['a', 'b'] },
        yAxis: [null, { type: 'value', axisLabel: { fontSize: 20 } }],
        series: [{ type: 'bar', yAxisIndex: 1, data: [1, 2] }],
      },
      media: [{ query: ACTIVE, option: { yAxis: [{ type: 'value' }, {}] } }],
    }, 'first-draw-base-hole');

    expect(axes(chart, 'yAxis').map(axis => axis.axisLabel.fontSize)).toEqual([13, 20]);
  });

  it('styles an axis the branch rebuilds by changing its type', () => {
    const chart = mount({
      baseOption: {
        xAxis: { type: 'category', data: ['a', 'b'] },
        yAxis: { id: 1, type: 'value', axisLabel: { fontSize: 20 } },
        series: [{ type: 'bar', data: [1, 2] }],
      },
      media: [{ query: ACTIVE, option: { yAxis: { id: '1', type: 'log' } } }],
    }, 'first-draw-subtype');

    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['1', 13]]);
  });

  it('keeps an earlier active branch\'s explicit font on the axis it rebuilt when a later branch repeats the type', () => {
    const chart = mount({
      baseOption: { xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: { id: 'v', type: 'value' }, series: [{ type: 'bar', data: [1, 2] }] },
      media: [
        { query: { minWidth: 1 }, option: { yAxis: { id: 'v', type: 'log', axisLabel: { fontSize: 20 } } } },
        { query: { maxWidth: 400 }, option: { yAxis: { id: 'v', type: 'log' } } },
      ],
    }, 'first-draw-repeated-type');

    expect(axes(chart, 'yAxis').map(axis => axis.axisLabel.fontSize)).toEqual([20]);
  });

  it('keeps an explicit font on a rebuilt axis when a resize applies a later branch that repeats the type', () => {
    const chart = mount({
      baseOption: { xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: { id: 'v', type: 'value' }, series: [{ type: 'bar', data: [1, 2] }] },
      media: [
        { query: { maxWidth: 320 }, option: { yAxis: { id: 'v', type: 'log', axisLabel: { fontSize: 20 } } } },
        { query: { minWidth: 321 }, option: { yAxis: { id: 'v', type: 'log' } } },
      ],
    }, 'first-draw-resize-repeated-type');
    act(() => chart.resize({ width: 400 }));

    expect(axes(chart, 'yAxis').map(axis => axis.axisLabel.fontSize)).toEqual([20]);
  });

  it('keeps an earlier branch\'s explicit font on an axis it added when a later branch patches that axis', () => {
    // Both branches are active; the second, declared later, patches the axis the first one added.
    const chart = mount({
      ...chartOption([{ id: 'left', type: 'value' }], []),
      media: [
        { query: ACTIVE, option: { yAxis: [{ id: 'right', type: 'value', axisLabel: { fontSize: 20 } }] } },
        { query: ACTIVE, option: { yAxis: [{ id: 'right', position: 'right' }] } },
      ],
    }, 'first-draw-later-patch');

    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['left', 13], ['right', 20]]);
  });

  it('gives the SDK font to the axis a later branch adds after an earlier branch renamed the axis it names', () => {
    const chart = mount({
      ...chartOption([{ name: 'Left', type: 'value' }, { id: 'r', name: 'Right', type: 'value', axisLabel: { fontSize: 20 } }], []),
      media: [
        { query: ACTIVE, option: { yAxis: [{ id: 'r', name: 'Renamed' }] } },
        { query: ACTIVE, option: { yAxis: [{}, {}, { name: 'Right', type: 'value' }] } },
      ],
    }, 'first-draw-renamed');

    expect(axes(chart, 'yAxis').map(axis => [axis.name, axis.axisLabel.fontSize])).toEqual([['Left', 13], ['Renamed', 20], ['Right', 13]]);
  });

  it('still draws when an inactive branch repeats an id the engine would reject on applying it', () => {
    const chart = mount(chartOption(
      [{ id: 'left', type: 'value', axisLabel: { fontSize: 20 } }],
      [{ id: 'extra', type: 'value' }, { id: 'extra', type: 'value' }],
      { maxWidth: 1 },
    ), 'first-draw-inactive-duplicate');

    expect(axes(chart, 'yAxis').map(axis => [axis.id, axis.axisLabel.fontSize])).toEqual([['left', 20]]);
  });
});
