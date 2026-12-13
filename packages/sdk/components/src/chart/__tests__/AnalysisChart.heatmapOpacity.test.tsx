import { act, cleanup, render, screen } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { AnalysisChart, type HeatmapSpec } from '../AnalysisChart';
import type { EChartProps } from '../EChart';
import { itemAt } from '../../itemAt';

echarts.use([ScatterChart, CustomChart, GridComponent, TooltipComponent, BrushComponent, MarkAreaComponent, MarkLineComponent, SVGRenderer]);

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as never);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.removeProperty('--chart-selection-outline');
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const rgb = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number);
const luminance = (color: string) => rgb(color)
  .map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
  .reduce((sum, v, i) => sum + v * itemAt([0.2126, 0.7152, 0.0722], i), 0);
const contrastRatio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

function mount(spec: HeatmapSpec) {
  const wrap = (next: HeatmapSpec) => <I18nProvider><AnalysisChart chartId="heat-opacity" title="Heat" unit="s" spec={next} /></I18nProvider>;
  const view = render(wrap(spec));
  return { ...view, update: (next: HeatmapSpec) => view.rerender(wrap(next)) };
}

function renderSvg(option: Record<string, unknown>, extraSeries?: Record<string, unknown>) {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 300 });
  try {
    const series = option.series as Record<string, unknown>[];
    const nextSeries = extraSeries ? [{ ...series[0], ...extraSeries }, ...series.slice(1)] : series;
    chart.setOption({ ...option, animation: false, stateAnimation: { duration: 0 }, series: nextSeries });
    const svg = chart.renderToSVGString();
    return { svg, chart };
  } finally {
    // caller disposes if needed; dispose only when returning string
  }
}

describe('value heatmap cells draw opaque matching the legend (#4131)', () => {
  it.each<{ scale: HeatmapSpec['scale']; values: (number | null)[]; tokens: ThemeColorToken[] }>([
    {
      scale: { type: 'sequential', domain: [0, 100] },
      values: [0, 25, 50, 75, 100, null],
      tokens: ['chart-heat-seq-0', 'chart-heat-seq-1', 'chart-heat-seq-2', 'chart-heat-seq-3', 'chart-heat-seq-4', 'chart-no-data'],
    },
    {
      scale: { type: 'diverging', pivot: 0, domain: [-20, 20] },
      values: [-20, -10, 0, 10, 20, null],
      tokens: ['chart-heat-div-0', 'chart-heat-div-1', 'chart-heat-div-2', 'chart-heat-div-3', 'chart-heat-div-4', 'chart-no-data'],
    },
    {
      scale: { type: 'threshold', breaks: [10, 20], labels: ['Good', 'Warn', 'Crit'] },
      values: [5, 15, 25, null],
      tokens: ['chart-status-good', 'chart-status-warn', 'chart-status-critical', 'chart-no-data'],
    },
  ])('renders opaque cells without fill-opacity 0.8 for $scale.type scale', async ({ scale, values, tokens }) => {
    mount({
      kind: 'heatmap',
      scale,
      xLabels: values.map((_, i) => `X${i}`),
      yLabels: ['Y0'],
      cells: values.map((value, i) => ({ x: `X${i}`, y: 'Y0', value })),
    });
    await screen.findByRole('img');
    const series = plot.option.series as { itemStyle?: { opacity?: number }; emphasis?: { itemStyle?: { opacity?: number } } }[];
    expect(series[0]?.itemStyle?.opacity).toBe(1);
    expect(series[0]?.emphasis?.itemStyle?.opacity).toBe(1);

    const { svg, chart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
    try {
      const cellPaths = (svg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? []);
      expect(cellPaths).toHaveLength(values.length);
      for (const path of cellPaths) expect(path).not.toContain('fill-opacity="0.');
      expect(cellPaths.map(path => path.match(/fill="([^"]+)"/)?.[1])).toEqual(tokens.map(t => readColorToken(t)));
    } finally {
      chart.dispose();
    }
  });

  it('keeps opacity 1 on large/incremental scatter paths, hover/emphasis, and selection', async () => {
    mount({
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: ['A', 'B'],
      yLabels: ['R1'],
      cells: [{ x: 'A', y: 'R1', value: 0 }, { x: 'B', y: 'R1', value: 100 }],
    });
    await screen.findByRole('img');

    // Large path (LargeSymbolDraw reads series-level itemStyle)
    const { svg: largeSvg, chart: largeChart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40], large: true, largeThreshold: 1 });
    try {
      const displayList = (largeChart.getZr() as unknown as { storage: { getDisplayList: () => { style?: { opacity?: number } }[] } }).storage.getDisplayList();
      expect(displayList.length).toBeGreaterThan(0);
      for (const el of displayList) expect(el.style?.opacity ?? 1).toBe(1);
      expect(largeSvg).not.toContain('fill-opacity="0.');
    } finally {
      largeChart.dispose();
    }

    // Normal/incremental path + hover emphasis
    const { chart: hoverChart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40], progressive: 1, progressiveThreshold: 1 });
    try {
      hoverChart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 1 });
      hoverChart.getZr().animation.update();
      const hoverSvg = hoverChart.renderToSVGString();
      const paths = hoverSvg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? [];
      expect(paths).toHaveLength(2);
      for (const path of paths) expect(path).not.toContain('fill-opacity="0.');
    } finally {
      hoverChart.dispose();
    }

    // Selection keeps opacity 1
    act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, {} as never));
    const { svg: selectedSvg, chart: selectedChart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
    try {
      const paths = selectedSvg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? [];
      expect(paths).toHaveLength(2);
      for (const path of paths) expect(path).not.toContain('fill-opacity="0.');
    } finally {
      selectedChart.dispose();
    }
  });

  it('restyles after theme change between default and violet while remaining opaque', async () => {
    mount({
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: ['A', 'B'],
      yLabels: ['R1'],
      cells: [{ x: 'A', y: 'R1', value: 0 }, { x: 'B', y: 'R1', value: 100 }],
      selectedCell: { x: 'B', y: 'R1' },
    });
    await screen.findByRole('img');
    const blueSelection = readColorToken('chart-selection-outline');

    act(() => {
      document.documentElement.style.setProperty('--chart-selection-outline', '99 91 206');
      document.documentElement.dataset.theme = 'violet';
    });
    await act(async () => {});
    const violetSelection = readColorToken('chart-selection-outline');
    expect(violetSelection).not.toBe(blueSelection);
    const series = plot.option.series as { itemStyle?: { opacity?: number }; data: { itemStyle: { borderColor: string } }[] }[];
    expect(series[0]?.itemStyle?.opacity).toBe(1);
    expect(series[0]?.data[1]?.itemStyle.borderColor).toBe(violetSelection);

    act(() => {
      document.documentElement.style.removeProperty('--chart-selection-outline');
      delete document.documentElement.dataset.theme;
    });
    await act(async () => {});
    const restored = plot.option.series as { itemStyle?: { opacity?: number }; data: { itemStyle: { borderColor: string } }[] }[];
    expect(restored[0]?.itemStyle?.opacity).toBe(1);
    expect(restored[0]?.data[1]?.itemStyle.borderColor).toBe(blueSelection);
  });

  it('computes status backing against opaque fills (e.g. seq-1 needs dark backing at opacity 1)', async () => {
    mount({
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: ['A'],
      yLabels: ['R1'],
      cells: [{ x: 'A', y: 'R1', value: 25, status: { tone: 'danger', label: 'Alert' } }],
    });
    await screen.findByRole('img');
    const { chart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
    try {
      const series = plot.option.series as { z?: number; data: unknown[][]; renderItem?: (p: unknown, a: unknown) => { style: { stroke: string } } }[];
      const backing = series.find(s => s.z === 3);
      const outline = series.find(s => s.z === 4);
      expect(backing).toBeDefined();
      expect(outline).toBeDefined();
      const fill = readColorToken('chart-heat-seq-1');
      const backingStroke = backing!.renderItem!({}, { value: (d: number) => backing!.data[0]![d], coord: () => [20, 20] }).style.stroke;
      const outlineStroke = outline!.renderItem!({}, { value: (d: number) => outline!.data[0]![d], coord: () => [20, 20] }).style.stroke;
      expect(contrastRatio(outlineStroke, backingStroke)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(backingStroke, fill)).toBeGreaterThanOrEqual(3);
    } finally {
      chart.dispose();
    }
  });

  it.each(['default', 'violet'] as const)('keeps selection ring >= 3:1 visible against every heatmap fill in %s theme', async theme => {
    if (theme === 'violet') {
      document.documentElement.style.setProperty('--chart-selection-outline', '99 91 206');
      document.documentElement.dataset.theme = 'violet';
    }
    const specs: HeatmapSpec[] = [
      { kind: 'heatmap', scale: { type: 'sequential', domain: [0, 100] }, xLabels: ['0', '25', '50', '75', '100', 'N'], yLabels: ['Y0'], cells: [0, 25, 50, 75, 100, null].map((value, i) => ({ x: i === 5 ? 'N' : String(value), y: 'Y0', value })) },
      { kind: 'heatmap', scale: { type: 'diverging', pivot: 0, domain: [-20, 20] }, xLabels: ['-20', '-10', '0', '10', '20'], yLabels: ['Y0'], cells: [-20, -10, 0, 10, 20].map(value => ({ x: String(value), y: 'Y0', value })) },
      { kind: 'heatmap', scale: { type: 'threshold', breaks: [10, 20], labels: ['G', 'W', 'C'] }, xLabels: ['5', '15', '25'], yLabels: ['Y0'], cells: [5, 15, 25].map(value => ({ x: String(value), y: 'Y0', value })) },
    ];
    for (const spec of specs) {
      for (const cell of spec.cells) {
        cleanup();
        mount({ ...spec, selectedCell: { x: cell.x, y: cell.y } });
        await screen.findByRole('img');
        const series = plot.option.series as { id?: string; z?: number; data: unknown[]; renderItem?: (p: unknown, a: unknown) => { style: { stroke: string } } }[];
        const idx = spec.cells.indexOf(cell);
        const cellItem = series[0]!.data[idx] as { itemStyle: { color: string; borderColor: string; borderWidth: number } };
        expect(cellItem.itemStyle.borderWidth).toBe(1.5);
        const backing = series.find(s => s.id === '__selectionBacking');
        const direct = contrastRatio(cellItem.itemStyle.borderColor, cellItem.itemStyle.color);
        if (direct < 3) {
          expect(backing).toBeDefined();
          const backingStroke = backing!.renderItem!({}, { value: (d: number) => (backing!.data as unknown[][])[0]![d], coord: () => [20, 20] }).style.stroke;
          expect(contrastRatio(cellItem.itemStyle.borderColor, backingStroke)).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(backingStroke, cellItem.itemStyle.color)).toBeGreaterThanOrEqual(3);
        } else {
          expect(backing).toBeUndefined();
        }
      }
    }
  });

  it('keeps status marker labels on dark value cells opaque and >= 4.5:1', async () => {
    mount({
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: ['A'],
      yLabels: ['R1'],
      cells: [{ x: 'A', y: 'R1', value: 100, status: { tone: 'danger', label: 'High' } }],
    });
    await screen.findByRole('img');
    const { svg } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
    expect(svg).not.toContain('fill-opacity="0.');
    const markerColor = readColorToken('chart-status-critical');
    const chipBg = readColorToken('surface-card');
    expect(contrastRatio(markerColor, chipBg)).toBeGreaterThanOrEqual(4.5);
  });
});
