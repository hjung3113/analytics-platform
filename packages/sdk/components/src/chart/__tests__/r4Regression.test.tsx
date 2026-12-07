import { cleanup, render, screen } from '@testing-library/react';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { itemAt } from '../../itemAt';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { boxPlotData } from '../analysisChartKinds';
import { buildHistogramOption } from '../buildChartOption';
import { trackAxisTooltip } from '../chartAxisTooltip';
import { boundSeries, projectChartBounds } from '../chartBounds';
import { chartBasisAnchor } from '../ChartDrillBasisMenu';
import { emptyCategorySeries } from '../chartEmptyCategories';
import { rowGroupLayout, rowGroupSeries, rowLabelSeries } from '../chartRowGroups';
import { statusFill } from '../chartStatus';
import { barStatusBackingSeries } from '../chartStatusBacking';
import type { EChartProps } from '../EChart';
import { scatterExtras } from '../scatterCategories';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { findSequenceMatches } from '../sequenceMatch';
import * as EChartModule from '../EChart';
import { baselineInput } from '../__fixtures__/baselineInput';

await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({
  default: (props: EChartProps) => {
    plot = props;
    return <div role="img" aria-label={props.ariaLabel} />;
  },
}));

type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;
type RenderParams = Parameters<RenderItem>[0];
type RenderApi = Parameters<RenderItem>[1];

type CoordSysFixture = RenderParams['coordSys'] & {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

function customRenderParams(overrides: {
  dataIndex?: number;
  coordSys?: CoordSysFixture;
} = {}): RenderParams {
  return {
    context: {},
    dataIndex: overrides.dataIndex ?? 0,
    seriesId: 'test',
    seriesName: 'test',
    seriesIndex: 0,
    coordSys: overrides.coordSys ?? { type: 'cartesian2d' },
    encode: {},
    dataIndexInside: 0,
    dataInsideLength: 1,
    itemPayload: {},
  };
}

function customRenderApi(overrides: {
  value?: RenderApi['value'];
  coord?: RenderApi['coord'];
  size?: RenderApi['size'];
  barLayout?: RenderApi['barLayout'];
} = {}): RenderApi {
  return {
    getWidth: () => 0,
    getHeight: () => 0,
    getZr: () => { throw new Error('unused getZr'); },
    getDevicePixelRatio: () => 1,
    value: overrides.value ?? (() => 0),
    ordinalRawValue: () => 0,
    style: () => ({}),
    styleEmphasis: () => ({}),
    visual: () => { throw new Error('unused visual'); },
    barLayout: overrides.barLayout ?? (() => []),
    currentSeriesIndices: () => [],
    font: () => '',
    coord: overrides.coord ?? (() => []),
    size: overrides.size,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getProperty(target: unknown, key: string): unknown {
  return isRecord(target) ? target[key] : undefined;
}

type EChartsMockSurface =
  | {
    isDisposed: () => boolean;
    getDom: () => HTMLElement;
    getWidth: () => number;
    getHeight: () => number;
    getZr: () => { on: () => void };
    getModel: () => {
      getComponent: () => {
        get: () => number;
        getModel: () => { getFont: () => string; get: () => number };
      };
      getSeriesByIndex: () => undefined;
    };
    convertToPixel: () => number[];
  }
  | {
    isDisposed: () => boolean;
    getDom: () => HTMLElement;
    getModel: () => {
      getSeries: () => {
        id: string;
        getData: () => {
          indexOfRawIndex: () => number;
          getItemLayout: () => undefined;
          getLayout: () => number[];
        };
      }[];
    };
  };

// ECharts' public type omits runtime getModel() and requires the full engine surface;
// confine the single test-double boundary cast here to only the methods exercised by these tests.
function mockEChartsInstance(surface: EChartsMockSurface): ECharts {
  return surface as unknown as ECharts;
}

afterEach(() => {
  cleanup();
  setChartTextMeasurer(undefined);
  vi.restoreAllMocks();
});

describe('review round 4 chart regressions', () => {
  it('C3: heatmap leaves cell color undefined when fraction is NaN', async () => {
    const nanSpec: ChartSpec = {
      kind: 'heatmap',
      xLabels: ['a', 'b'],
      yLabels: ['1'],
      cells: [
        { x: 'a', y: '1', value: -Number.MAX_VALUE },
        { x: 'b', y: '1', value: Number.MAX_VALUE },
      ],
    };
    render(<I18nProvider><AnalysisChart chartId="r4-nan" title="NaN" unit="u" spec={nanSpec} /></I18nProvider>);
    await screen.findByRole('img');
    const seriesList = getProperty(plot.option, 'series');
    expect(Array.isArray(seriesList)).toBe(true);
    if (!Array.isArray(seriesList)) return;
    const data = getProperty(itemAt(seriesList, 0), 'data');
    expect(Array.isArray(data)).toBe(true);
    if (!Array.isArray(data)) return;
    const secondDatum = itemAt(data, 1);
    const itemStyle = getProperty(secondDatum, 'itemStyle');
    expect(isRecord(itemStyle)).toBe(true);
    if (!isRecord(itemStyle)) return;
    expect(itemStyle.color).toBeUndefined();
  });

  it('C3: heatmap renders extra threshold labels without throwing', () => {
    const labels: [string, string, string] = ['Good', 'Warn', 'Crit'];
    labels.push('Extra');
    const thresholdSpec: ChartSpec = {
      kind: 'heatmap',
      xLabels: ['a'],
      yLabels: ['1'],
      cells: [{ x: 'a', y: '1', value: 5 }],
      scale: { type: 'threshold', breaks: [10, 20], labels },
    };
    render(<I18nProvider><AnalysisChart chartId="r4-threshold" title="Thresh" unit="u" spec={thresholdSpec} /></I18nProvider>);
    expect(screen.getByText('Extra')).toBeInTheDocument();
  });

  it('C4: buildHistogramOption tolerates out-of-range dataIndex and short api.coord arrays', () => {
    const option = buildHistogramOption({
      spec: { kind: 'histogram', xLabel: 'x', xUnit: 's', bins: [{ start: 0, end: 10, count: 2 }] },
      bins: [{ start: 0, end: 10, count: 2 }],
      rows: [{ key: 'k0', label: '0-10', value: 2 }],
      countLabel: 'Count',
      selectedKey: 'k0',
    });
    const seriesList = getProperty(option, 'series');
    expect(Array.isArray(seriesList)).toBe(true);
    if (!Array.isArray(seriesList)) return;
    const renderItem = getProperty(itemAt(seriesList, 0), 'renderItem');
    expect(typeof renderItem).toBe('function');
    if (typeof renderItem !== 'function') return;
    const result: unknown = renderItem(
      { dataIndex: 5 },
      { value: () => 0, coord: () => [], visual: () => '#000' },
    );
    const style = getProperty(result, 'style');
    const shape = getProperty(result, 'shape');
    expect(isRecord(style)).toBe(true);
    expect(isRecord(shape)).toBe(true);
    if (!isRecord(style) || !isRecord(shape)) return;
    expect(style.stroke).toBeUndefined();
    expect(shape.width).toBeNaN();
    expect(shape.height).toBeNaN();
  });

  it('C4: boxPlotData tooltip returns undefined on out-of-range median group index', () => {
    const projected = boxPlotData(
      {
        kind: 'boxPlot',
        whisker: 'minMax',
        groups: [{ id: 'g1', label: 'G1', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 } }],
      },
      'en',
      's',
    );
    const option = projected.option([]);
    const formatter = getProperty(getProperty(option, 'tooltip'), 'formatter');
    expect(typeof formatter).toBe('function');
    if (typeof formatter !== 'function') return;
    expect(formatter({ seriesIndex: 2, dataIndex: 99 })).toBe('');
  });

  it('C4: trackAxisTooltip skips candidates whose convertToPixel returns an empty array', () => {
    const root = document.createElement('div');
    document.body.append(root);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    const tooltipModel = {
      get: () => 10,
      getModel: () => ({ getFont: () => '12px sans-serif', get: () => 12 }),
    };
    const instance = mockEChartsInstance({
      getZr: () => ({ on: () => {} }),
      getDom: () => root,
      getWidth: () => 300,
      getHeight: () => 20,
      isDisposed: () => false,
      getModel: () => ({
        getComponent: () => tooltipModel,
        getSeriesByIndex: () => undefined,
      }),
      convertToPixel: () => [],
    });
    const tracker = trackAxisTooltip(instance);
    expect(tracker).toBeDefined();
    if (!tracker) return;
    const rows = [
      { value: 1, html: 'A', point: { seriesIndex: 0, dataIndex: 0, category: 'A', value: 1 } },
      { value: 2, html: 'B', point: { seriesIndex: 0, dataIndex: 1, category: 'B', value: 2 } },
    ];
    expect(() => tracker.fit(rows, {
      horizontal: false,
      fixed: [],
      summary: omitted => `+${omitted}`,
    })).not.toThrow();
    root.remove();
  });

  it('C4: chartBasisAnchor returns undefined when linePoints lacks coordinates', () => {
    const plotEl = document.createElement('div');
    const chartEl = document.createElement('div');
    const instance = mockEChartsInstance({
      isDisposed: () => false,
      getDom: () => chartEl,
      getModel: () => ({
        getSeries: () => [{
          id: 's1',
          getData: () => ({
            indexOfRawIndex: () => 0,
            getItemLayout: () => undefined,
            getLayout: () => [10],
          }),
        }],
      }),
    });
    expect(chartBasisAnchor(instance, plotEl, 's1', 0)).toBeUndefined();
  });

  it('C4: emptyCategorySeries tolerates out-of-range category index and short coordinates', () => {
    const series = emptyCategorySeries(['A'], new Map([['A', 'Empty']]), '#333');
    expect(typeof series.renderItem).toBe('function');
    if (typeof series.renderItem !== 'function') return;
    const item = series.renderItem(
      customRenderParams({ coordSys: { type: 'cartesian2d', x: 0, width: 100 } }),
      customRenderApi({ value: () => 5, coord: () => [] }),
    );
    expect(item?.type).toBe('text');
    if (!item || item.type !== 'text') return;
    expect(item.style?.y).toBeUndefined();
    expect(item.style?.text).toBeUndefined();
  });

  it('C4: barStatusBackingSeries checks layout guard before requiring piece and tolerates short coord/size', () => {
    const input = baselineInput({
      xType: 'time',
      horizontal: false,
      displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['2026-09-01T00:00:00', 10]] }],
      categories: ['2026-09-01T00:00:00'],
    });
    const seriesList = barStatusBackingSeries(input, new Map(), null, new Set(['2026-09-01T00:00:00']), new Map(), new Set());
    const renderItem = itemAt(seriesList, 0).renderItem;
    expect(typeof renderItem).toBe('function');
    if (typeof renderItem !== 'function') return;
    expect(renderItem(
      customRenderParams({ coordSys: { type: 'cartesian2d' } }),
      customRenderApi({ value: () => 99, barLayout: () => [] }),
    )).toBeUndefined();

    const multiTime = baselineInput({
      xType: 'time',
      horizontal: false,
      displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['2026-09-01T00:00:00', 10], ['2026-09-02T00:00:00', 20]] }],
      categories: ['2026-09-01T00:00:00', '2026-09-02T00:00:00'],
    });
    const multiSeries = barStatusBackingSeries(multiTime, new Map(), null, new Set(['2026-09-01T00:00:00']), new Map(), new Set());
    const multiRender = itemAt(multiSeries, 0).renderItem;
    expect(typeof multiRender).toBe('function');
    if (typeof multiRender !== 'function') return;
    expect(() => multiRender(
      customRenderParams({ coordSys: { type: 'cartesian2d', width: 100 } }),
      customRenderApi({ value: d => (d === 3 ? 0 : 1), barLayout: () => [], size: () => [], coord: () => [] }),
    )).not.toThrow();
  });

  it('C4: boundSeries tolerates incomplete coordinates', () => {
    const projection = projectChartBounds({
      bounds: new Map([['R1', { lower: 1, upper: 5 }], ['R2', { lower: 2, upper: 6 }]]),
      lang: 'en',
      horizontal: false,
      xType: 'category',
      categories: ['R1', 'R2'],
      displayed: [],
      previousIds: new Set(),
    });
    expect(projection).toBeDefined();
    if (!projection) return;
    const bounds = boundSeries(projection, new Set());
    expect(bounds.map(b => b.id)).toEqual(['__bounds-upper', '__bounds-lower', '__bounds-band']);
    for (const b of bounds) {
      const renderItem = b.renderItem;
      expect(typeof renderItem).toBe('function');
      if (typeof renderItem !== 'function') return;
      expect(() => renderItem(
        customRenderParams({ dataIndex: 0 }),
        customRenderApi({ coord: () => [] }),
      )).not.toThrow();
    }
  });

  it('C4: rowLabelSeries and rowGroupSeries tolerate incomplete size/coord arrays', () => {
    setChartTextMeasurer(() => 10);
    const groups = { header: 'G', byCategory: new Map([['R1', { group: 'G1' }]]) };
    const layout = rowGroupLayout(groups, ['R1']);
    const labels = rowLabelSeries(groups, layout, ['R1'], '#000', new Set(), c => c);
    const groupSeries = rowGroupSeries('G', layout, '#000', '#ccc', new Set());
    const params = customRenderParams({ dataIndex: 0, coordSys: { type: 'cartesian2d', x: 0, y: 0, width: 100, height: 100 } });
    const api = customRenderApi({ size: () => [], coord: () => [] });
    expect(() => labels.renderItem(params, api)).not.toThrow();
    expect(() => groupSeries.renderItem(params, api)).not.toThrow();
  });

  it('C4: scatterExtras categoryGroups tolerates incomplete coordinates', () => {
    setChartTextMeasurer(() => 10);
    const key1 = JSON.stringify(['scatter', 'row', 'p1']);
    const decorated = scatterExtras(
      {
        kind: 'scatter',
        xLabel: 'X',
        xUnit: 'u',
        yLabel: 'Y',
        points: [{ id: 'p1', x: 0, y: 1, category: 'a' }],
        xCategories: { order: ['a'], groups: { header: 'G', byCategory: new Map([['a', { group: 'G1' }]]) } },
      },
      'en',
      's',
      () => ({
        rows: [{ key: key1, label: 'p1', value: 1 }],
        total: 1,
        empty: false,
        headers: ['id', 'label', 'group', 'x', 'y'],
        tableValues: [['p1', 'p1', 'G1', '0', '1']],
        csvHeaders: ['id', 'label', 'group', 'x', 'y'],
        csvValues: [['p1', 'p1', 'G1', 0, 1]],
        summary: 'summary',
        legend: [{ label: 'G', color: 'chart-blue', symbol: 'circle' }],
        seriesKeys: [[key1]],
        option: () => ({ series: [{ data: [{ value: [0, 1], itemStyle: { color: '#000', borderColor: '#000', borderWidth: 1 } }] }] }),
      }),
    );
    const scatterOpt = decorated.option([]);
    const seriesList = getProperty(scatterOpt, 'series');
    expect(Array.isArray(seriesList)).toBe(true);
    if (!Array.isArray(seriesList)) return;
    const custom = seriesList.find(s => getProperty(s, 'type') === 'custom');
    expect(custom).toBeDefined();
    const renderItem = getProperty(custom, 'renderItem');
    expect(typeof renderItem).toBe('function');
    if (typeof renderItem !== 'function') return;
    expect(() => renderItem(
      customRenderParams({ dataIndex: 0, coordSys: { type: 'cartesian2d', x: 0, y: 0, width: 100, height: 100 } }),
      customRenderApi({ coord: () => [] }),
    )).not.toThrow();
  });

  it('C4: statusFill preserves NaN output when surface RGB has fewer than 3 channels', () => {
    vi.spyOn(EChartModule, 'token').mockReturnValue('rgb(1, 2)');
    expect(statusFill('rgb(10,20,30)', 0.5)).toContain('NaN');
  });

  it('C5: findSequenceMatches tolerates sparse patterns without throwing', () => {
    const pattern = new Array<string>(2);
    pattern[1] = 'B';
    const lanes = [{ id: 'a', items: ['A', 'B'] }];
    expect(findSequenceMatches(lanes, pattern, { symbol: s => s })).toEqual([]);
  });

  it('Audit: scatterExtras tolerates undefined entries in seriesKeys', () => {
    const decorated = scatterExtras(
      {
        kind: 'scatter',
        xLabel: 'X',
        xUnit: 'u',
        yLabel: 'Y',
        points: [],
      },
      'en',
      's',
      () => ({
        rows: [],
        total: 0,
        empty: true,
        headers: ['id', 'label', 'group', 'x', 'y'],
        tableValues: [],
        csvHeaders: ['id', 'label', 'group', 'x', 'y'],
        csvValues: [],
        summary: 'summary',
        legend: [{ label: 'G', color: 'chart-blue', symbol: 'circle' }],
        seriesKeys: [[undefined]],
        option: () => ({ series: [{ data: [{ value: [0, 1], itemStyle: { color: '#000', borderColor: '#000', borderWidth: 1 } }] }] }),
      }),
    );
    expect(() => decorated.option([])).not.toThrow();
  });
});
