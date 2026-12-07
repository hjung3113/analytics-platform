import { cleanup, render, screen } from '@testing-library/react';
import type { ECharts } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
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
    const series = (plot.option as { series: { data: { itemStyle?: { color?: string } }[] }[] }).series;
    expect(series[0]?.data[1]?.itemStyle?.color).toBeUndefined();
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
    const series = (option as { series: { renderItem: (p: { dataIndex: number }, api: { value: (d: number) => unknown; coord: (pt: unknown[]) => number[]; visual: (k: string) => string }) => { shape: { width: number; height: number }; style: { stroke?: string } } }[] }).series;
    const result = series[0]!.renderItem(
      { dataIndex: 5 },
      { value: () => 0, coord: () => [], visual: () => '#000' },
    );
    expect(result.style.stroke).toBeUndefined();
    expect(result.shape.width).toBeNaN();
    expect(result.shape.height).toBeNaN();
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
    const option = projected.option([]) as { tooltip: { formatter: (p: { seriesIndex: number; dataIndex: number }) => unknown } };
    expect(option.tooltip.formatter({ seriesIndex: 2, dataIndex: 99 })).toBe('');
  });

  it('C4: trackAxisTooltip skips candidates whose convertToPixel returns an empty array', () => {
    const root = document.createElement('div');
    document.body.append(root);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    const tooltipModel = {
      get: () => 10,
      getModel: () => ({ getFont: () => '12px sans-serif', get: () => 12 }),
    };
    const instance = {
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
    } as unknown as ECharts;
    const tracker = trackAxisTooltip(instance)!;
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
    const instance = {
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
    } as unknown as ECharts;
    expect(chartBasisAnchor(instance, plotEl, 's1', 0)).toBeUndefined();
  });

  it('C4: emptyCategorySeries tolerates out-of-range category index and short coordinates', () => {
    const series = emptyCategorySeries(['A'], new Map([['A', 'Empty']]), '#333');
    const renderItem = series.renderItem as (p: unknown, api: unknown) => { style: { y: unknown; text: unknown } };
    const item = renderItem(
      { coordSys: { type: 'cartesian2d', x: 0, width: 100 } },
      { value: () => 5, coord: () => [] },
    );
    expect(item.style.y).toBeUndefined();
    expect(item.style.text).toBeUndefined();
  });

  it('C4: barStatusBackingSeries checks layout guard before requiring piece and tolerates short coord/size', () => {
    const input = baselineInput({
      xType: 'time',
      horizontal: false,
      displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['2026-09-01T00:00:00', 10]] }],
      categories: ['2026-09-01T00:00:00'],
    });
    const seriesList = barStatusBackingSeries(input, new Map(), null, new Set(['2026-09-01T00:00:00']), new Map(), new Set());
    const renderItem = seriesList[0]!.renderItem as (p: unknown, api: unknown) => unknown;
    expect(renderItem({ coordSys: {} }, { value: () => 99, barLayout: () => [] })).toBeUndefined();

    const multiTime = baselineInput({
      xType: 'time',
      horizontal: false,
      displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['2026-09-01T00:00:00', 10], ['2026-09-02T00:00:00', 20]] }],
      categories: ['2026-09-01T00:00:00', '2026-09-02T00:00:00'],
    });
    const multiSeries = barStatusBackingSeries(multiTime, new Map(), null, new Set(['2026-09-01T00:00:00']), new Map(), new Set());
    const multiRender = multiSeries[0]!.renderItem as (p: unknown, api: unknown) => unknown;
    expect(() => multiRender(
      { coordSys: { width: 100 } },
      { value: (d: number) => (d === 3 ? 0 : 1), barLayout: () => [], size: () => [], coord: () => [] },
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
    })!;
    const bounds = boundSeries(projection, new Set());
    for (const b of bounds) {
      const renderItem = b.renderItem as (p: unknown, api: unknown) => unknown;
      expect(() => renderItem({ dataIndex: 0 }, { coord: () => [] })).not.toThrow();
    }
  });

  it('C4: rowLabelSeries and rowGroupSeries tolerate incomplete size/coord arrays', () => {
    setChartTextMeasurer(() => 10);
    const groups = { header: 'G', byCategory: new Map([['R1', { group: 'G1' }]]) };
    const layout = rowGroupLayout(groups, ['R1']);
    const labels = rowLabelSeries(groups, layout, ['R1'], '#000', new Set(), c => c);
    const groupSeries = rowGroupSeries('G', layout, '#000', '#ccc', new Set());
    expect(() => labels.renderItem({ dataIndex: 0, coordSys: { x: 0, y: 0, width: 100, height: 100 } } as never, { size: () => [], coord: () => [] } as never)).not.toThrow();
    expect(() => groupSeries.renderItem({ dataIndex: 0, coordSys: { x: 0, y: 0, width: 100, height: 100 } } as never, { size: () => [], coord: () => [] } as never)).not.toThrow();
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
    const scatterOpt = decorated.option([]) as { series: { type?: string; renderItem?: (p: unknown, api: unknown) => unknown }[] };
    const custom = scatterOpt.series.find(s => s.type === 'custom')!;
    expect(() => custom.renderItem!({ dataIndex: 0, coordSys: { x: 0, y: 0, width: 100, height: 100 } }, { coord: () => [] })).not.toThrow();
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
