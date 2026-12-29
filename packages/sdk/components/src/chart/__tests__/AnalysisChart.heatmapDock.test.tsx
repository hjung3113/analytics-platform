import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel } from '../../workspace/PanelWorkspace';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import { heatmapSymbolSize } from '../analysisChartGeometry';
import { cellKey } from '../analysisChartData';
import { CHART_MARKS } from '../chartMarks';

echarts.use([ScatterChart, CustomChart, BrushComponent, GridComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

type Counts = { eagerSetOption: number; lazySetOption: number; resize: number };

const state = vi.hoisted(() => ({
  charts: [] as ECharts[],
  counts: new WeakMap<ECharts, Counts>(),
}));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: 420, height: 240 });
      const counts: Counts = { eagerSetOption: 0, lazySetOption: 0, resize: 0 };
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], opts?: Parameters<typeof origSetOption>[1]) => {
        const lazy = typeof opts === 'object' && opts !== null && 'lazyUpdate' in opts && Boolean(opts.lazyUpdate);
        if (lazy) counts.lazySetOption += 1;
        else counts.eagerSetOption += 1;
        return origSetOption(option, opts);
      }) as typeof instance.setOption;
      const origResize = instance.resize.bind(instance);
      instance.resize = ((opts?: Parameters<typeof origResize>[0]) => {
        counts.resize += 1;
        return origResize({ width: 420, height: 240, ...opts });
      }) as typeof instance.resize;
      state.charts.push(instance);
      state.counts.set(instance, counts);
      return instance;
    }),
  };
});

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  observer.resize(1200, 600);
  state.charts.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const flushFrames = () => act(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await new Promise(resolve => setTimeout(resolve, 25));
});

const heatmapSpec: HeatmapSpec = {
  kind: 'heatmap',
  xLabels: ['PM1', 'PM2'],
  yLabels: ['EQ1', 'EQ2'],
  scale: { type: 'threshold', breaks: [10, 20], labels: ['Low', 'Mid', 'High'] },
  cells: [
    { x: 'PM1', y: 'EQ1', value: 15, status: { tone: 'danger', label: 'Critical' } },
    { x: 'PM2', y: 'EQ2', value: 25 },
  ],
};

describe('C3: heatmap mounted in a hidden dock tab draws with real cell sizes in 1 engine apply on first show', () => {
  it('draws 0 times while hidden and reaches exact cell and status outline sizes in 1 apply on first show', async () => {
    const panels: PanelWorkspacePanel[] = [
      { id: 'overview', title: { ko: '요약', en: 'Overview' }, primary: true, render: () => <div>Overview Body</div> },
      {
        id: 'matrix',
        title: { ko: '매트릭스', en: 'Matrix' },
        render: () => <AnalysisChart chartId="dock-heatmap" title="Result Matrix" unit="s" spec={heatmapSpec} />,
      },
    ];
    const layout: PanelWorkspaceLayout = {
      type: 'group',
      panels: ['overview', 'matrix'],
      active: 'overview',
    };

    render(
      <I18nProvider>
        <PanelWorkspace
          label={{ ko: '분석 작업 영역', en: 'Analysis workspace' }}
          persistKey="heatmap-dock-c3-test"
          persistence={{ key: 'heatmap-dock-c3-test', storage: memoryStorage() }}
          panels={panels}
          presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout }]}
          initialPreset="default"
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getByText('Overview Body')).toBeInTheDocument());
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(state.charts.length).toBe(1));
    await flushFrames();

    const chart = state.charts[0]!;
    const counts = state.counts.get(chart)!;
    // Hidden at mount: 0 engine applies.
    expect(counts.eagerSetOption).toBe(0);
    expect(counts.lazySetOption).toBe(0);

    // Open the hidden heatmap tab for the first time.
    const matrixTab = screen.getByRole('tab', { name: '매트릭스' });
    fireEvent.keyDown(matrixTab, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('tab', { name: '매트릭스', selected: true })).toBeInTheDocument());
    await flushFrames();

    // Must reach correct cell sizes in exactly 1 engine apply, not a 0x0 apply followed by a second one.
    expect(counts.eagerSetOption).toBe(1);
    expect(counts.lazySetOption).toBe(0);

    const rect = (chart as unknown as {
      getModel: () => { getComponent: (name: string) => { coordinateSystem: { getRect: () => { width: number; height: number } } } };
    }).getModel().getComponent('grid').coordinateSystem.getRect();
    const expectedSize = heatmapSymbolSize(rect.width, rect.height, heatmapSpec.xLabels.length, heatmapSpec.yLabels.length);
    expect(expectedSize[0]).toBeGreaterThan(0);
    expect(expectedSize[1]).toBeGreaterThan(0);

    const seriesOption = (chart.getOption().series as { symbolSize?: number[] }[])[0];
    expect(seriesOption?.symbolSize).toEqual(expectedSize);

    const visualSize = (chart as unknown as {
      getModel: () => { getSeriesByIndex: (index: number) => { getData: () => { getItemVisual: (idx: number, key: string) => unknown } } };
    }).getModel().getSeriesByIndex(0).getData().getItemVisual(0, 'symbolSize');
    expect(visualSize).toEqual(expectedSize);

    // Status outline ring is also rendered with non-zero geometry on the same first apply.
    const svg = chart.getDom().querySelector('svg');
    expect(svg).not.toBeNull();
    const outlinePaths = Array.from(svg!.querySelectorAll('path')).filter(path => path.getAttribute('stroke-width') === '2');
    expect(outlinePaths.length).toBeGreaterThan(0);
  });
});

describe('a heatmap drawn on a grid without height', () => {
  // The rings are the unfilled strokes; a status cell's label badge is a filled 2px box and is not one.
  const rings = (chart: ECharts) => chart.getDom().querySelectorAll('svg path[fill="none"][stroke-width="2"]').length;
  const cellHeight = (chart: ECharts) => (chart.getOption().series as { symbolSize?: number[] }[])[0]!.symbolSize![1]!;

  it('draws rings once it has room, and no cells again when the room goes away', async () => {
    observer.resize(1200, 30);
    render(<I18nProvider><AnalysisChart chartId="low-heatmap" title="Result Matrix" unit="s" spec={heatmapSpec} /></I18nProvider>);
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(state.charts.length).toBe(1));
    await flushFrames();
    const chart = state.charts[0]!;
    expect(chart.getHeight()).toBe(30);

    observer.resize(1200, 240);
    await flushFrames();
    expect(cellHeight(chart)).toBeGreaterThan(0);
    expect(rings(chart)).toBeGreaterThan(0);

    observer.resize(1200, 30);
    await flushFrames();
    expect(cellHeight(chart)).toBe(0);
    expect(rings(chart)).toBe(0);
  });
});

it('draws the latest shared mark when a hidden heatmap is revealed and gains room', async () => {
  const onChange = vi.fn();
  const plot = (visible: boolean, key: string) => (
    <I18nProvider>
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <AnalysisChart chartId="shared-heatmap" title="Result Matrix" unit="s" spec={heatmapSpec}
          markSelection={{ keys: [key], onChange }} />
      </WorkspacePanelVisibleContext.Provider>
    </I18nProvider>
  );
  observer.resize(1200, 30);
  const view = render(plot(false, cellKey('PM1', 'EQ1')));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(state.charts).toHaveLength(1));
  const chart = state.charts[0]!;
  const counts = state.counts.get(chart)!;
  const restoredKey = cellKey('PM2', 'EQ2');
  view.rerender(plot(false, restoredKey));
  await flushFrames();
  expect(counts.eagerSetOption + counts.lazySetOption).toBe(0);

  const outlines = () => chart.getDom().querySelectorAll(`svg path[fill="none"][stroke-width="${CHART_MARKS.selectionRingWidth}"]`);
  view.rerender(plot(true, restoredKey));
  await flushFrames();
  expect(chart.getHeight()).toBe(30);
  expect(outlines()).toHaveLength(0);
  expect(counts.eagerSetOption).toBe(1);

  observer.resize(1200, 240);
  await flushFrames();
  const series = chart.getOption().series as { id?: string; data?: number[][] }[];
  expect(series.find(s => s.id === '__selectionOutline')?.data).toEqual([[1, 1, 0]]);
  expect(outlines()).toHaveLength(1);
  const path = outlines()[0]?.getAttribute('d');

  observer.resize(1000, 180);
  await flushFrames();
  expect(outlines()).toHaveLength(1);
  expect(outlines()[0]?.getAttribute('d')).not.toBe(path);
  expect(counts.eagerSetOption).toBe(1);
  expect(counts.lazySetOption).toBe(0);
  expect(onChange).not.toHaveBeenCalled();
});

it('hides status and selection rings when the margins exceed the plot height and restores them on growth', async () => {
  // The full ECharts bundle registers legacy containLabel globally. Register it last
  // so this SDK consumer configuration does not affect the existing core-only cases.
  const { LegacyGridContainLabel } = await import('echarts/features');
  echarts.use(LegacyGridContainLabel);
  const cellHeight = (chart: ECharts) => (chart.getOption().series as { symbolSize?: number[] }[])[0]!.symbolSize![1]!;
  const crampedHeight = 36;
  observer.resize(1200, crampedHeight);
  render(
    <I18nProvider>
      <AnalysisChart chartId="cramped-heatmap" title="Result Matrix" unit="s" spec={heatmapSpec}
        markSelection={{ keys: [cellKey('PM2', 'EQ2')], onChange: vi.fn() }} />
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(state.charts).toHaveLength(1));
  await flushFrames();
  const chart = state.charts[0]!;
  const outlines = () => (chart.getZr().storage.getDisplayList() as {
    type: string; style: { fill?: string; stroke?: string; lineWidth?: number };
  }[]).filter(mark => mark.type === 'rect' && mark.style.fill === 'none' && mark.style.stroke);
  expect(chart.getHeight()).toBe(crampedHeight);
  expect(cellHeight(chart)).toBe(0);
  expect(outlines()).toHaveLength(0);

  observer.resize(1200, 240);
  await flushFrames();
  expect(cellHeight(chart)).toBeGreaterThan(0);
  expect(outlines().map(mark => mark.style.lineWidth))
    .toEqual(expect.arrayContaining([2, CHART_MARKS.selectionRingWidth]));

  observer.resize(1200, crampedHeight);
  await flushFrames();
  expect(cellHeight(chart)).toBe(0);
  expect(outlines()).toHaveLength(0);
});
