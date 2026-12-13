import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { AnalysisChart, type HeatmapSpec } from '../AnalysisChart';
import type { EChartProps } from '../EChart';
import { heatmapOutlineColors } from '../chartStatus';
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
  document.documentElement.style.removeProperty('--accent-primary-soft');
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

type HeatmapScatter = { data: { itemStyle: { color: string; borderColor: string; borderWidth: number } }[] };
type HeatmapRing = {
  id: string;
  z: number;
  data: number[][];
  renderItem: (params: unknown, api: unknown) => {
    ignore: boolean;
    shape: { x: number; y: number; width: number; height: number };
    style: { stroke: string; lineWidth: number };
  };
};

function drawRings(helpers: HeatmapRing[], width: number, height: number) {
  return helpers.flatMap(({ id, z, data, renderItem }) => data.flatMap(row => {
    const column = itemAt(row, 0);
    const centerX = (column + 1) * (width + 2);
    const ring = renderItem({}, {
      value: (dimension: number) => row[dimension],
      coord: () => [centerX, 50],
      size: () => [width + 2, height + 2],
    });
    const outerInset = ring.shape.x - (centerX - width / 2) - ring.style.lineWidth / 2;
    return ring.ignore ? [] : [{ id, z, column, outerInset, ...ring }];
  }));
}

type SelectionShape = {
  ignore?: boolean;
  shape?: { x: number; y: number; width: number; height: number; pathData?: string };
  style?: { fill?: string; stroke?: string; lineWidth?: number };
  children?: SelectionShape[];
};

function selectionGeometry(columns: number, rows: number, width: number, height: number) {
  const pitchX = width + 2;
  const pitchY = height + 2;
  const plotRect = { x: 0, y: 0, width: columns * pitchX, height: rows * pitchY };
  const center = (x: number, y: number): [number, number] => [(x + 0.5) * pitchX, (rows - y - 0.5) * pitchY];
  const [scatter, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
  const flatten = (item: SelectionShape | undefined): SelectionShape[] => !item || item.ignore ? [] : item.children?.flatMap(flatten) ?? [item];
  const shapes = helpers.filter(helper => helper.id.startsWith('__selection')).flatMap(helper => helper.data.flatMap(row =>
    flatten(helper.renderItem({ coordSys: { type: 'cartesian2d', ...plotRect } }, {
      value: (dimension: number) => row[dimension],
      coord: ([x, y]: [number, number]) => center(x, y),
      size: () => [pitchX, pitchY],
    })),
  ));
  return { center, plotRect, scatter, shapes };
}

describe('heatmap selection on live cell geometry', () => {
  const selectionColor = () => readColorToken('chart-selection-outline');
  const darkColor = () => readColorToken('chart-heat-seq-4');
  const brush = (dataIndex: number[]) => act(() => {
    plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex }] }] }, {} as never);
    plot.onEvents?.brushEnd?.({}, {} as never);
  });
  const grid = (withStatus = false) => {
    const xLabels = ['left', 'middle', 'right'];
    const yLabels = ['bottom', 'center', 'top'];
    return mount({
      kind: 'heatmap', scale: { type: 'sequential', domain: [0, 100] }, xLabels, yLabels,
      cells: yLabels.flatMap(y => xLabels.map(x => ({
        x, y, value: 100,
        ...(withStatus && x === 'middle' && y === 'center' && { status: { tone: 'danger', label: 'Alert' } as const }),
      }))),
    });
  };

  it.each([0.25, 1, 2.76, 4.99, 5, 20])('keeps at least half of a dark cell’s short side visible at %spx', async width => {
    grid();
    await screen.findByRole('img');
    brush([4]);
    const { center, scatter, shapes } = selectionGeometry(3, 3, width, 33);
    const [cx, cy] = center(1, 1);
    let covered = itemAt(scatter.data, 4).itemStyle.borderWidth;
    const left = cx! - width / 2;
    const right = cx! + width / 2;
    const overlap = (start: number, end: number) => Math.max(0, Math.min(end, right) - Math.max(start, left));
    for (const { shape, style } of shapes) {
      if (!shape || cy! < shape.y || cy! > shape.y + shape.height) continue;
      if (style?.fill && style.fill !== 'none') covered += overlap(shape.x, shape.x + shape.width);
      if (style?.stroke) {
        const half = (style.lineWidth ?? 0) / 2;
        covered += overlap(shape.x - half, shape.x + half);
        covered += overlap(shape.x + shape.width - half, shape.x + shape.width + half);
      }
    }
    expect(width - covered).toBeGreaterThanOrEqual(width / 2 - Number.EPSILON * width);
  });

  it('paints the isolated compact selection in the theme color with a contrasting gutter', async () => {
    grid();
    await screen.findByRole('img');
    brush([4]);
    const { center, shapes } = selectionGeometry(3, 3, 2.76, 18);
    const [cx, cy] = center(1, 1);
    const outline = shapes.filter(item => item.style?.fill === selectionColor());
    expect(outline).toHaveLength(4);
    expect(outline.filter(item => item.shape!.y < cy! && item.shape!.y + item.shape!.height > cy!)).toHaveLength(2);
    expect(outline.filter(item => item.shape!.x < cx! && item.shape!.x + item.shape!.width > cx!)).toHaveLength(2);
    const backing = shapes.filter(item => item.style?.fill && item.style.fill !== selectionColor());
    expect(backing).toHaveLength(4);
    for (const { style } of backing) {
      expect(contrastRatio(style!.fill!, darkColor())).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(style!.fill!, selectionColor())).toBeGreaterThanOrEqual(3);
    }
  });

  it('draws only exposed sides of a compact Brush block and keeps its plot edges visible', async () => {
    grid();
    await screen.findByRole('img');
    brush([0, 1, 3, 4]);
    const { shapes, plotRect } = selectionGeometry(3, 3, 2.76, 18);
    const outline = shapes.filter(item => item.style?.fill === selectionColor());
    expect(outline).toHaveLength(8);
    expect(outline.some(item => item.shape!.x === plotRect.x)).toBe(true);
    expect(outline.some(item => item.shape!.y + item.shape!.height === plotRect.height)).toBe(true);
    for (const { shape } of outline) {
      expect(Math.min(shape!.width, shape!.height)).toBeGreaterThanOrEqual(1);
      expect(shape!.x).toBeGreaterThanOrEqual(plotRect.x);
      expect(shape!.y + shape!.height).toBeLessThanOrEqual(plotRect.height);
    }
  });

  it.each([2.76, 20])('keeps the %spx fallback outside the severity outline and backed against dark neighbours', async height => {
    grid(true);
    await screen.findByRole('img');
    brush([4]);
    const { center, shapes } = selectionGeometry(3, 3, 33, height);
    const [, cy] = center(1, 1);
    const outline = shapes.filter(item => item.style?.fill === selectionColor());
    expect(outline).toHaveLength(4);
    const top = outline.find(item => item.shape!.width > item.shape!.height)!;
    expect(top.shape!.height).toBe(1);
    expect(top.shape!.y + top.shape!.height).toBeLessThan(cy! - height / 2);
    const halo = shapes.find(item => item.style?.fill && item.style.fill !== selectionColor() && item.shape!.width > item.shape!.height)!;
    expect(halo.shape!.height).toBeGreaterThan(top.shape!.height);
    expect(contrastRatio(halo.style!.fill!, darkColor())).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(halo.style!.fill!, selectionColor())).toBeGreaterThanOrEqual(3);
    expect(selectionColor()).not.toBe(readColorToken('chart-status-critical'));
    const [, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
    const status = drawRings(helpers.filter(helper => helper.id.startsWith('__status')), 33, height);
    expect(status.find(ring => ring.id === '__statusOutline')?.style.stroke).toBe(readColorToken('chart-status-critical'));
    const statusDepth = Math.max(...status.map(band => band.outerInset + band.style.lineWidth));
    expect(height - 2 * statusDepth).toBeGreaterThanOrEqual(height / 2);
  });
});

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

  it('keeps SVG cells opaque after highlight and selection', async () => {
    mount({
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: ['A', 'B'],
      yLabels: ['R1'],
      cells: [{ x: 'A', y: 'R1', value: 0 }, { x: 'B', y: 'R1', value: 100 }],
    });
    await screen.findByRole('img');

    const { chart: hoverChart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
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
    expect(selectionGeometry(2, 1, 40, 40).shapes.some(shape => shape.style?.stroke === violetSelection)).toBe(true);

    act(() => {
      document.documentElement.style.removeProperty('--chart-selection-outline');
      delete document.documentElement.dataset.theme;
    });
    await act(async () => {});
    const restored = plot.option.series as { itemStyle?: { opacity?: number }; data: { itemStyle: { borderColor: string } }[] }[];
    expect(restored[0]?.itemStyle?.opacity).toBe(1);
    expect(selectionGeometry(2, 1, 40, 40).shapes.some(shape => shape.style?.stroke === blueSelection)).toBe(true);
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
    const [, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
    const rings = drawRings(helpers, 40, 20);
    const backing = rings.find(ring => ring.id === '__statusBacking');
    const outline = rings.find(ring => ring.id === '__statusOutline');
    expect(backing).toBeDefined();
    expect(outline).toBeDefined();
    const fill = readColorToken('chart-heat-seq-1');
    expect(contrastRatio(outline!.style.stroke, backing!.style.stroke)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(backing!.style.stroke, fill)).toBeGreaterThanOrEqual(3);
  });

  describe.each(['default', 'violet'] as const)('%s selection geometry', theme => {
    beforeEach(() => {
      if (theme === 'violet') {
        document.documentElement.style.setProperty('--chart-selection-outline', '99 91 206');
        document.documentElement.dataset.theme = 'violet';
      }
    });

    it.each((['danger', 'warning', 'neutral'] as const).flatMap(tone =>
      ([0, 100] as const).map(value => ({ tone, value })),
    ))('frames the $tone status inside its severity bands on fill $value', async ({ tone, value }) => {
      mount({
        kind: 'heatmap', scale: { type: 'sequential', domain: [0, 100] },
        xLabels: ['T'], yLabels: ['EQ'],
        cells: [{ x: 'T', y: 'EQ', value, status: { tone, label: 'Alert' } }], selectedCell: { x: 'T', y: 'EQ' },
      });
      await screen.findByRole('img');
      const [, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
      const status = helpers.filter(helper => helper.id.startsWith('__status'));
      const stroke = readColorToken('chart-selection-outline');
      const surface = readColorToken('surface-card');

      for (const [width, height] of [[64, 32], [32, 64]] as const) {
        const geometry = selectionGeometry(1, 1, width, height);
        const ring = geometry.shapes.find(shape => shape.style?.stroke === stroke);
        const backing = geometry.shapes.find(shape => shape.style?.stroke === surface);
        expect(ring).toBeDefined();
        expect(backing).toBeDefined();
        const ringWidth = ring!.style!.lineWidth!;
        const backingWidth = backing!.style!.lineWidth!;
        expect(ringWidth).toBeGreaterThanOrEqual(2);
        expect(backing!.shape).toEqual(ring!.shape);
        const ringStart = ring!.shape!.x - ringWidth / 2;
        const backingStart = backing!.shape!.x - backingWidth / 2;
        expect(ringStart - backingStart).toBeGreaterThanOrEqual(1);
        expect(backingStart + backingWidth - (ringStart + ringWidth)).toBeGreaterThanOrEqual(1);
        expect(contrastRatio(stroke, backing!.style!.stroke!)).toBeGreaterThanOrEqual(3);
        const [cx, cy] = geometry.center(0, 0);
        const inset = backing!.shape!.x - (cx - width / 2) - backingWidth / 2;
        const statusDepth = Math.max(...drawRings(status, width, height).map(band => band.outerInset + band.style.lineWidth));
        expect(inset).toBeGreaterThanOrEqual(statusDepth);
        expect(backing!.shape!.y - (cy - height / 2) - backingWidth / 2).toBeCloseTo(inset);
        expect(width - backing!.shape!.width).toBeCloseTo(height - backing!.shape!.height);
        expect(Math.min(width, height) - 2 * (inset + backingWidth)).toBeGreaterThanOrEqual(Math.min(width, height) / 2);
        expect(height - 2 * (inset + backingWidth)).toBeGreaterThan(12);
      }
    });

    it.each([
      { mode: 'controlled', categorical: false },
      { mode: 'click', categorical: false },
      { mode: 'table', categorical: false },
      { mode: 'controlled', categorical: true },
      { mode: 'click', categorical: true },
      { mode: 'table', categorical: true },
    ] as const)('$mode draws a distinct mark in value and categorical neighbours (categorical=$categorical)', async ({ mode, categorical }) => {
      if (categorical) document.documentElement.style.setProperty('--accent-primary-soft', '18 58 122');
      const cells = [
        { x: 'pale', y: 'row', value: 0, category: 'pale' },
        { x: 'dark', y: 'row', value: 100, category: 'dark' },
        { x: 'status', y: 'row', value: 100, category: 'dark', status: { tone: 'danger', label: 'Alert' } as const },
      ];
      const spec: HeatmapSpec = {
        kind: 'heatmap', xLabels: cells.map(cell => cell.x), yLabels: ['row'], cells,
        ...(categorical && { categories: [{ id: 'pale', label: { ko: '밝음', en: 'Pale' }, tone: 'success' }, { id: 'dark', label: { ko: '어두움', en: 'Dark' }, tone: 'info' }] }),
      };
      const view = mount(spec);
      await screen.findByRole('img');

      for (const [index, cell] of cells.entries()) {
        if (mode === 'controlled') {
          view.update({ ...spec, selectedCell: { x: cell.x, y: cell.y } });
        } else if (mode === 'click') {
          const click = () => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: index }, {} as never);
          act(click);
        } else {
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          fireEvent.click(itemAt(screen.getAllByRole('checkbox'), index));
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
        }

        const [scatter, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
        const selection = helpers.filter(helper => helper.id.startsWith('__selection'));
        const status = helpers.filter(helper => helper.id.startsWith('__status'));
        expect(selection.flatMap(helper => helper.data.map(row => row[0]))).toEqual([index]);
        expect(itemAt(scatter.data, index).itemStyle.borderWidth).toBe(0);
        const stroke = readColorToken('chart-selection-outline');
        for (const height of [2, 4, 5, 20, 48]) {
          const { shapes } = selectionGeometry(3, 1, 33, height);
          expect(drawRings(status, 33, height).filter(ring => ring.id === '__statusOutline').map(ring => ring.column)).toEqual([2]);
          const marks = shapes.filter(shape => shape.style?.fill === stroke || shape.style?.stroke === stroke);
          const outer = height < 5 || (cell.status && (height <= 20 || categorical));
          expect(marks).toHaveLength(outer ? 4 : 1);
          const { color } = itemAt(scatter.data, index).itemStyle;
          if (!cell.status && height >= 5 && contrastRatio(stroke, color) < 3) {
            const backing = shapes.find(shape => shape.style?.stroke !== stroke)?.style?.stroke;
            expect(contrastRatio(backing!, color)).toBeGreaterThanOrEqual(3);
            expect(contrastRatio(backing!, stroke)).toBeGreaterThanOrEqual(3);
          }
        }
        if (cell.status && categorical) {
          const { shapes } = selectionGeometry(3, 1, 64, 48);
          expect(shapes.find(shape => shape.style?.stroke === stroke)?.style?.lineWidth).toBe(2);
        }
        expect(selectionGeometry(3, 1, 33, 0).shapes).toHaveLength(0);
        if (mode === 'click') {
          act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: index }, {} as never));
        } else if (mode === 'table') {
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          fireEvent.click(itemAt(screen.getAllByRole('checkbox'), index));
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
        }
      }
    });
  });

  it('keeps Brush theme reads independent of the number of selected cells with the same fill', async () => {
    const xLabels = Array.from({ length: 50 }, (_, index) => `X${index}`);
    const mountChart = () => mount({
      kind: 'heatmap', scale: { type: 'sequential', domain: [0, 100] }, xLabels, yLabels: ['row'],
      cells: xLabels.map(x => ({ x, y: 'row', value: 100 })),
    });
    const styleReads = vi.spyOn(window, 'getComputedStyle');
    const select = async (dataIndex: number[]) => {
      mountChart();
      await screen.findByRole('img');
      styleReads.mockClear();
      act(() => {
        plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex }] }] }, {} as never);
        plot.onEvents?.brushEnd?.({}, {} as never);
      });
      const reads = styleReads.mock.calls.length;
      const [, ...rings] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
      const selection = rings.filter(helper => helper.id.startsWith('__selection'));
      expect(selection.flatMap(helper => helper.data.map(row => row[0]))).toEqual(dataIndex);
      expect(selectionGeometry(xLabels.length, 1, 20, 4).shapes.length).toBeGreaterThan(0);
      expect(styleReads).toHaveBeenCalledTimes(reads);
      cleanup();
      return reads;
    };
    const one = await select([0]);
    const all = await select(xLabels.map((_, index) => index));
    expect(all).toBeLessThanOrEqual(one);
  });

  it('keeps every ordinary cell outline when batching a Brush row into one path', async () => {
    mount({
      kind: 'heatmap', xLabels: ['A', 'B', 'C', 'D'], yLabels: ['row'],
      cells: ['A', 'B', 'C', 'D'].map(x => ({ x, y: 'row', value: 0 })),
    });
    await screen.findByRole('img');
    act(() => {
      plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 1, 3] }] }] }, {} as never);
      plot.onEvents?.brushEnd?.({}, {} as never);
    });
    const outline = selectionGeometry(4, 1, 20, 20).shapes.find(shape => shape.style?.stroke === readColorToken('chart-selection-outline'));
    expect(outline?.shape?.pathData?.match(/M[^h]+/g)).toEqual(['M1 1', 'M23 1', 'M67 1']);
  });

  it('resolves selection contrast once per distinct fill for the option', () => {
    const dark = readColorToken('chart-heat-seq-4');
    const pale = readColorToken('chart-heat-seq-0');
    const read = vi.fn(readColorToken);
    const colors = heatmapOutlineColors(readColorToken('chart-selection-outline'), read, readColorToken('text-primary'));
    const darkPaint = colors.selection(dark);
    expect(darkPaint.backing).toBeDefined();
    expect(colors.selection(pale).backing).toBeUndefined();
    read.mockClear();
    expect(colors.selection(dark)).toBe(darkPaint);
    expect(read).not.toHaveBeenCalled();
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
