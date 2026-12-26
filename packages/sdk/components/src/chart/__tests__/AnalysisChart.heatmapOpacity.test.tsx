import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useContext } from 'react';
import { I18nProvider } from '@ap/kernel';
import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import type { EChartProps } from '../EChart';
import { heatmapOutlineColors } from '../chartStatus';
import { itemAt } from '../../itemAt';
import { CHART_ECHARTS_THEME, CHART_MARKS } from '../chartMarks';
import { HEATMAP_CATEGORY_TOKENS, UNKNOWN_HEATMAP_CATEGORY_TOKENS } from '../heatmapCategories';
import { heatmapCellRadius, heatmapMinCanvasHeight, heatmapSymbolSize } from '../analysisChartGeometry';
import { heatmapSharedMeanings, heatmapStates, type HeatmapRenderedId, type HeatmapReachStep, type HeatmapSample } from '../heatmap.design';
import { HeatmapGridContext, heatmapHoverByDom, heatmapSizeByGrid, type HeatmapGridSpec } from '../heatmapGridContext';

echarts.use([ScatterChart, CustomChart, GridComponent, TooltipComponent, BrushComponent, MarkAreaComponent, MarkLineComponent, SVGRenderer]);

let plot: EChartProps;
let gridSpec: HeatmapGridSpec | null;
vi.mock('../EChartImpl', () => ({ default: function Plot(props: EChartProps) {
  gridSpec = useContext(HeatmapGridContext);
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as never);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.removeProperty('--chart-selection-outline');
  document.documentElement.style.removeProperty('--accent-info-soft');
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const rgb = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number);
const luminance = (color: string) => rgb(color)
  .map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
  .reduce((sum, v, i) => sum + v * itemAt([0.2126, 0.7152, 0.0722], i), 0);
const contrastRatio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

function mount(spec: HeatmapSpec, sample?: HeatmapSample, onMarkChange?: (keys: readonly string[]) => void) {
  const wrap = (next: HeatmapSpec) => (
    <I18nProvider>
      <AnalysisChart chartId="heat-opacity" title={sample?.title ?? 'Heat'} unit={sample?.unit ?? 's'}
        height={sample?.height} spec={next}
        markSelection={sample?.bindMarkSelection && onMarkChange ? { keys: [], onChange: onMarkChange } : undefined}
      />
    </I18nProvider>
  );
  const view = render(wrap(spec));
  return { ...view, update: (next: HeatmapSpec) => view.rerender(wrap(next)) };
}

function renderSvg(option: Record<string, unknown>, extraSeries?: Record<string, unknown>, width = 600) {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: 300 });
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
  clip?: boolean;
  z: number;
  data: number[][];
  renderItem: (params: unknown, api: unknown) => {
    ignore: boolean;
    shape: { x: number; y: number; width: number; height: number };
    style: { stroke: string; lineWidth: number };
  };
};

/** The place of a row, which a ring writes next to its colour. */
const placeOf = (row: number[] | { value: number[] }) => Array.isArray(row) ? row : row.value;
const pitchFor = (side: number) => side + Math.min(8, side / 3);

function drawRings(helpers: HeatmapRing[], width: number, height: number) {
  return helpers.flatMap(({ id, z, data, renderItem }) => data.map(placeOf).flatMap(row => {
    const column = itemAt(row, 0);
    const centerX = (column + 1) * pitchFor(width);
    const ring = renderItem({}, {
      value: (dimension: number) => row[dimension],
      coord: () => [centerX, 50],
      size: () => [pitchFor(width), pitchFor(height)],
    });
    const outerInset = ring.shape.x - (centerX - width / 2) - ring.style.lineWidth / 2;
    return ring.ignore ? [] : [{ id, z, column, outerInset, ...ring }];
  }));
}

type SelectionShape = {
  ignore?: boolean;
  clipPath?: SelectionShape;
  shape?: { x: number; y: number; width: number; height: number; pathData?: string };
  style?: { fill?: string; stroke?: string; lineWidth?: number; lineDash?: string };
  children?: SelectionShape[];
};

function selectionGeometry(columns: number, rows: number, width: number, height: number) {
  const pitchX = pitchFor(width);
  const pitchY = pitchFor(height);
  const plotRect = { x: 0, y: 0, width: columns * pitchX, height: rows * pitchY };
  const center = (x: number, y: number): [number, number] => [(x + 0.5) * pitchX, (rows - y - 0.5) * pitchY];
  const [scatter, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
  const flatten = (item: SelectionShape | undefined): SelectionShape[] => !item || item.ignore ? [] : item.children?.flatMap(flatten).map(child => ({ ...child, clipPath: item.clipPath ?? child.clipPath })) ?? [item];
  const selection = helpers.filter(helper => helper.id.startsWith('__selection'));
  const shapes = selection.flatMap(helper => helper.data.flatMap(row =>
    flatten(helper.renderItem({ coordSys: { type: 'cartesian2d', ...plotRect } }, {
      value: (dimension: number) => row[dimension],
      coord: ([x, y]: [number, number]) => center(x, y),
      size: () => [pitchX, pitchY],
    })),
  ));
  return { center, plotRect, scatter, selection, shapes };
}

const segmentsOf = (shape: SelectionShape | undefined) =>
  [...(shape?.shape?.pathData ?? '').matchAll(/M([^ ]+) ([^L]+)L([^ ]+) ([^M]+)/g)]
    .map(([, x1, y1, x2, y2]) => [Number(x1), Number(y1), Number(x2), Number(y2)] as const);

describe('heatmap selection on live cell geometry', () => {
  const selectionColor = () => readColorToken('chart-selection-outline');
  const darkColor = () => readColorToken('chart-heat-seq-4');
  const brush = (dataIndex: number[]) => act(() => {
    plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex }] }] }, {} as never);
    plot.onEvents?.brushEnd?.({}, {} as never);
  });
  const grid = (withStatus = false, withNull = false) => {
    const xLabels = ['left', 'middle', 'right'];
    const yLabels = ['bottom', 'center', 'top'];
    return mount({
      kind: 'heatmap', scale: { type: 'sequential', domain: [0, 100] }, xLabels, yLabels,
      cells: yLabels.flatMap(y => xLabels.map(x => ({
        x, y, value: withNull && x === 'middle' && y === 'center' ? null : 100,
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
      if (shape?.pathData) {
        const half = (style?.lineWidth ?? 0) / 2;
        for (const [x1, y1, x2, y2] of segmentsOf({ shape })) {
          if (cy < Math.min(y1, y2) - half || cy > Math.max(y1, y2) + half) continue;
          covered += overlap(Math.min(x1, x2) - half, Math.max(x1, x2) + half);
        }
        continue;
      }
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

  it.each([
    { index: 4, location: 'center', status: false, unknown: false },
    { index: 4, location: 'status', status: true, unknown: false },
    { index: 4, location: 'unknown', status: false, unknown: true },
    { index: 0, location: 'corner', status: false, unknown: false },
  ])('draws a fully backed 2px box outside the selected $location fill', async ({ index, status, unknown }) => {
    grid(status, unknown);
    await screen.findByRole('img');
    brush([index]);
    const width = 2.76;
    const height = 18;
    const { center, shapes, plotRect, selection } = selectionGeometry(3, 3, width, height);
    const [cx, cy] = center(index % 3, Math.floor(index / 3));
    const stroke = shapes.find(item => item.style?.stroke === selectionColor());
    const halo = shapes.find(item => item.style?.stroke === readColorToken('surface-card'));
    expect(stroke?.style).toMatchObject({ fill: 'none', lineWidth: 2 });
    expect(stroke?.style?.lineDash).toBe(unknown ? 'dashed' : undefined);
    expect(halo?.style).toMatchObject({ fill: 'none', lineWidth: 4 });
    expect(halo?.shape?.pathData).toBe(stroke?.shape?.pathData);

    if (index === 0) {
      expect(selection[0]?.clip).toBe(false);
      expect(Math.max(...segmentsOf(stroke).map(([, y]) => y)) + 2).toBeGreaterThanOrEqual(plotRect.height);
      expect(Math.min(...segmentsOf(stroke).map(([x]) => x)) - 2).toBeLessThanOrEqual(plotRect.x);
    }
    const segments = segmentsOf(stroke);
    expect(segments).toHaveLength(4);
    const vertical = segments.filter(([x1, , x2]) => x1 === x2).map(([x]) => x).sort((a, b) => a - b);
    const horizontal = segments.filter(([, y1, , y2]) => y1 === y2).map(([, y]) => y).sort((a, b) => a - b);
    expect(vertical[1]! - vertical[0]!).toBeGreaterThanOrEqual(8 - 1e-6);
    expect(horizontal[1]! - horizontal[0]!).toBeGreaterThanOrEqual(8 - 1e-6);
    expect(vertical[0]! + 2).toBeLessThanOrEqual(cx - width / 2 + 1e-6);
    expect(vertical[1]! - 2).toBeGreaterThanOrEqual(cx + width / 2 - 1e-6);
    expect(horizontal[0]! + 2).toBeLessThanOrEqual(cy - height / 2 + 1e-6);
    expect(horizontal[1]! - 2).toBeGreaterThanOrEqual(cy + height / 2 - 1e-6);
  });

  it('colors the summary glyph like the status legend while retaining its text', async () => {
    grid(true);
    await screen.findByRole('img');
    brush([4]);
    const summary = screen.getByRole('region', { name: '선택 요약' });
    const glyph = within(summary).getByText('■');
    const legendGlyph = document.querySelector('[data-chart-status-legend] text');
    expect(glyph.style.getPropertyValue('--chart-status-text-color')).toBe(legendGlyph?.getAttribute('fill'));
    expect(summary).toHaveTextContent('center · middle: ■ Alert');
    expect(glyph).not.toHaveAttribute('aria-hidden');
  });

  it('keeps summary glyph color reads bounded during a same-status Brush selection', async () => {
    const labels = Array.from({ length: 50 }, (_, index) => `T${index}`);
    mount({
      kind: 'heatmap', xLabels: labels, yLabels: ['EQ1'], scale: { type: 'sequential', domain: [0, 100] },
      cells: labels.map(x => ({ x, y: 'EQ1', value: 100, status: { tone: 'danger', label: 'Alert' } })),
    });
    await screen.findByRole('img');
    const reads = vi.spyOn(window, 'getComputedStyle');
    brush([0]);
    const one = reads.mock.calls.length;
    reads.mockClear();
    brush(labels.map((_, index) => index));
    const all = reads.mock.calls.length;
    expect(within(screen.getByRole('region', { name: '선택 요약' })).getAllByText('■')).toHaveLength(labels.length);
    expect(all).toBeLessThanOrEqual(one);
  });

  it('leaves shared edges open and outlines a hole and a disconnected cell', async () => {
    const labels = ['A', 'B', 'C', 'D', 'E'];
    mount({
      kind: 'heatmap', xLabels: labels, yLabels: labels, scale: { type: 'sequential', domain: [0, 100] },
      cells: labels.flatMap(y => labels.map(x => ({ x, y, value: 100 }))),
    });
    await screen.findByRole('img');
    brush([0, 1, 2, 5, 7, 10, 11, 12, 24]);
    const { shapes, center } = selectionGeometry(5, 5, 2.76, 18);
    const outline = shapes.find(item => item.style?.stroke === selectionColor());
    const segments = segmentsOf(outline);
    expect(segments).toHaveLength(20);
    const [hx, hy] = center(1, 1);
    expect(segments.filter(([x1, y1, x2, y2]) =>
      (x1 === x2 && Math.abs(x1 - hx) < 3 && Math.min(y1, y2) < hy && Math.max(y1, y2) > hy)
      || (y1 === y2 && Math.abs(y1 - hy) < 16 && Math.min(x1, x2) < hx && Math.max(x1, x2) > hx))).toHaveLength(4);
    const mask = outline?.clipPath?.shape?.pathData?.split('M').slice(2);
    const selected = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2], [4, 4]];
    expect(mask).toEqual(selected.map(([x, y]) => {
      const [cx, cy] = center(x!, y!);
      return `${cx - 2.76 / 2} ${cy - 9}v18h2.76v-18Z`;
    }));
  });

  it.each([2.76, 6])('keeps the %spx fallback outside the severity outline and backed against dark neighbours', async height => {
    grid(true);
    await screen.findByRole('img');
    brush([4]);
    const { center, shapes } = selectionGeometry(3, 3, 33, height);
    const [, cy] = center(1, 1);
    const outline = shapes.find(item => item.style?.stroke === selectionColor());
    const top = Math.min(...segmentsOf(outline).map(([, y]) => y));
    expect(outline?.style?.lineWidth).toBe(2);
    expect(top + 2).toBeLessThanOrEqual(cy - height / 2 + 1e-6);
    const halo = shapes.find(item => item.style?.stroke === readColorToken('surface-card'));
    expect(halo?.style?.lineWidth).toBe(4);
    expect(halo?.shape?.pathData).toBe(outline?.shape?.pathData);
    expect(contrastRatio(halo!.style!.stroke!, darkColor())).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(halo!.style!.stroke!, selectionColor())).toBeGreaterThanOrEqual(3);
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

  const stableLabelScales = ['default', 'rest', 'scale-flat', 'scale-diverging', 'scale-diverging-reversed', 'scale-threshold', 'categorical'] as const;
  const stableLabelCases = (['blue', 'violet'] as const).flatMap(theme => stableLabelScales.flatMap(id =>
    (['marker', 'border'] as const).map(statusDisplay => ({ theme, id, statusDisplay }))));

  it.each(stableLabelCases)('renders stable SVG value and glyph contrast for $theme/$id/$statusDisplay', async ({ theme, id, statusDisplay }) => {
    if (theme === 'violet') {
      document.documentElement.dataset.theme = 'violet';
      document.documentElement.style.setProperty('--accent-info-soft', '240 239 251');
    }
    const sample = heatmapStates[id === 'default' ? 'rest' : id].sample;
    const sequentialValues = [-100, -60, -20, 30, 100];
    const values = { default: sequentialValues, rest: sequentialValues, 'scale-flat': [30], 'scale-diverging': [-20, -10, 0, 10, 20],
      'scale-diverging-reversed': [-20, -10, 0, 10, 20], 'scale-threshold': [0, 10, 20], categorical: [0, 10, 20, 30, 100, 101] }[id];
    const scale: HeatmapSpec['scale'] = id === 'rest' ? { type: 'sequential', domain: [-100, 100] } : id === 'default' ? undefined : sample.spec.scale;
    const verdicts = [{ tone: 'danger', label: 'High' }, { tone: 'warning', label: 'Low' }, { tone: 'neutral', label: 'Unjudgeable' }, undefined] as const;
    const cells = [...values, null].map((value, index) => ({ x: `X${index}`, y: 'Row', value, category: sample.spec.categories?.[index]?.id, status: verdicts[index % verdicts.length] }));
    mount({ ...sample.spec, scale, statusDisplay, cells, xLabels: cells.map(cell => cell.x), yLabels: ['Row'], selectedCell: { x: cells.at(-2)!.x, y: 'Row' } });
    await screen.findByRole('img');
    const { chart, svg } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [98, 80] }, 900);
    try {
      const rendered = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const text = [...rendered.querySelectorAll('text')];
      const fills = [...rendered.querySelectorAll('path[ecmeta_series_index="0"]')];
      expect(fills).toHaveLength(cells.length);
      for (const [index, cell] of cells.entries()) {
        const label = text.find(item => item.textContent === (cell.value === null ? '미측정' : `${cell.value}`));
        const bg = fills[index]?.getAttribute('fill');
        expect(label, `visible value ${cell.value}`).toBeDefined();
        expect(bg).toBeTruthy();
        expect(label?.hasAttribute('fill-opacity')).toBe(false);
        const fg = label?.getAttribute('fill');
        expect(contrastRatio(fg!, bg!), `${cell.value} s: ${fg} vs ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const glyph of ['■', '◆', '○']) {
        const label = text.find(item => item.textContent === glyph);
        const expected = statusDisplay === 'marker' && cells.some(cell => ({ danger: '■', warning: '◆', neutral: '○' })[cell.status?.tone ?? 'danger'] === glyph && cell.status);
        if (!expected) expect(label).toBeUndefined();
        else {
          expect(label).toBeDefined();
          const backing = label?.previousElementSibling?.getAttribute('fill');
          expect(backing).toBeTruthy();
          expect(contrastRatio(label!.getAttribute('fill')!, backing!)).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(chart.getZr().animation.isFinished()).toBe(true);
      const frame = (markup: string) => markup.replace(/-cls-\d+/g, '-cls');
      expect(frame(chart.renderToSVGString())).toBe(frame(svg));
    } finally {
      chart.dispose();
    }
  });

  it.each(['43 107 203', '119 119 119'])('uses readable value text on a resolved categorical fill of %s', async rgbChannels => {
    document.documentElement.style.setProperty('--accent-info-soft', rgbChannels);
    mount({ kind: 'heatmap', xLabels: ['A'], yLabels: ['Row'],
      categories: [{ id: 'info', label: { ko: '참고', en: 'Info' }, tone: 'info' }],
      cells: [{ x: 'A', y: 'Row', value: 30, category: 'info' }] });
    await screen.findByRole('img');
    const { chart, svg } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [98, 80] });
    try {
      const rendered = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const label = [...rendered.querySelectorAll('text')].find(item => item.textContent === '30');
      const fill = rendered.querySelector('path[ecmeta_series_index="0"]')?.getAttribute('fill');
      expect(fill).toBe(`rgb(${rgbChannels.replaceAll(' ', ',')})`);
      const backing = label?.previousElementSibling?.getAttribute('fill');
      const effectiveFill = rgbChannels === '119 119 119' ? backing : fill;
      expect(effectiveFill).toMatch(/^rgb\(/);
      expect(contrastRatio(label!.getAttribute('fill')!, effectiveFill!)).toBeGreaterThanOrEqual(4.5);
    } finally {
      chart.dispose();
    }
  });

  it.each(['blue', 'violet'])('keeps the mid-blue 30 s and darkest 100 s readable from rendered to finished in %s', async theme => {
    if (theme === 'violet') document.documentElement.dataset.theme = 'violet';
    const spec: HeatmapSpec = { kind: 'heatmap', xLabels: ['A', 'B'], yLabels: ['Row'], scale: { type: 'sequential', domain: [-120, 100] },
      cells: [{ x: 'A', y: 'Row', value: 30 }, { x: 'B', y: 'Row', value: 100 }] };
    mount(spec);
    await screen.findByRole('img');
    const node = document.createElement('div');
    const chart = echarts.init(node, CHART_ECHARTS_THEME, { renderer: 'svg', width: 1440, height: 900 });
    const frame = () => ['30', '100'].map((value, i) => {
      const label = [...node.querySelectorAll('text')].find(el => el.textContent === value);
      const fill = readColorToken(i === 0 ? 'chart-heat-seq-3' : 'chart-heat-seq-4');
      const background = node.querySelector(`path[fill="${fill}"]`);
      return { text: label?.getAttribute('fill'), fill: background?.getAttribute('fill'), opacity: label?.getAttribute('fill-opacity') };
    });
    try {
      let first: ReturnType<typeof frame> | undefined;
      chart.on('rendered', () => { first ??= frame(); });
      const finished = new Promise<ReturnType<typeof frame>>(resolve => { chart.on('finished', () => resolve(frame())); });
      const [series, ...helpers] = plot.option.series as Record<string, unknown>[];
      chart.setOption({ ...plot.option, series: [{ ...series, symbolSize: [140, 80] }, ...helpers] });
      const settled = await finished;
      expect(first).toEqual(settled);
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      expect(frame()).toEqual(settled);
      expect(chart.getZr().animation.isFinished()).toBe(true);
      for (const pair of settled) {
        expect(pair.text).toBeTruthy();
        expect(pair.fill).toBeTruthy();
        expect(pair.opacity).toBeNull();
        expect(contrastRatio(pair.text!, pair.fill!)).toBeGreaterThanOrEqual(4.5);
      }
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

  it('backs a low-contrast status on an opaque fill with the card surface', async () => {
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
    expect(contrastRatio(outline!.style.stroke, fill)).toBeLessThan(3);
    expect(backing!.style.stroke).toBe(readColorToken('surface-card'));
    expect(contrastRatio(outline!.style.stroke, backing!.style.stroke)).toBeGreaterThanOrEqual(3);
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
    ))('frames the $tone status outside its severity bands on fill $value', async ({ tone, value }) => {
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
        expect(ring).toBeDefined();
        expect(geometry.shapes).toHaveLength(1);
        const ringWidth = ring!.style!.lineWidth!;
        expect(ringWidth).toBe(1.5);
        expect(contrastRatio(stroke, surface)).toBeGreaterThanOrEqual(3);
        const [cx, cy] = geometry.center(0, 0);
        const ringStart = ring!.shape!.x - ringWidth / 2;
        expect(ringStart).toBeCloseTo(cx - width / 2 - 1 - ringWidth);
        expect(ring!.shape!.y - ringWidth / 2).toBeCloseTo(cy - height / 2 - 1 - ringWidth);
        expect(drawRings(status, width, height).every(band => band.outerInset >= 0)).toBe(true);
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
      if (categorical) document.documentElement.style.setProperty('--accent-info-soft', '18 58 122');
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
          const compact = height < 8;
          expect(marks).toHaveLength(1);
          expect(marks[0]?.style?.lineWidth).toBe(compact ? 2 : 1.5);
          const backing = compact ? shapes.find(shape => shape.style?.stroke !== stroke)?.style?.stroke : readColorToken('surface-card');
          expect(contrastRatio(backing!, stroke)).toBeGreaterThanOrEqual(3);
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
    const starts = [...(outline?.shape?.pathData ?? '').matchAll(/M([^ ]+) ([^H]+)/g)];
    expect(starts).toHaveLength(3);
    for (const [i, column] of [0, 1, 3].entries()) {
      expect(Number(starts[i]?.[1])).toBeCloseTo((column + 0.5) * pitchFor(20) - 8);
      expect(Number(starts[i]?.[2])).toBeCloseTo(pitchFor(20) / 2 - 11.75);
    }
  });

  it('resolves status contrast once per tone and fill for the option', () => {
    const dark = readColorToken('chart-heat-seq-4');
    const read = vi.fn(readColorToken);
    const colors = heatmapOutlineColors(read, readColorToken('text-primary'));
    const status = { tone: 'danger', label: 'Alert' } as const;
    const first = colors.status(status, dark);
    read.mockClear();
    expect(colors.status(status, dark)).toBe(first);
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


function assertNever(value: never): never {
  throw new Error(`Unhandled heatmap state: ${String(value)}`);
}

describe('owner-picked heatmap marks (#4131, #4132)', () => {
  it('inherits the shared selection, focus and value-preservation meanings', () => {
    expect(heatmapSharedMeanings.selection.trim().length).toBeGreaterThan(0);
    expect(heatmapSharedMeanings.focus.trim().length).toBeGreaterThan(0);
    expect(heatmapSharedMeanings.valuePreservation.trim().length).toBeGreaterThan(0);
  });

  for (const [state, design] of Object.entries(heatmapStates)) {
    if ('reason' in design) {
      it(`${state} documents why it is not drawn`, () => {
        expect(design.reason.trim().length).toBeGreaterThan(0);
      });
      continue;
    }
    it(state, async () => {
      const id = state as HeatmapRenderedId;
      const { sample } = design;
      const baseSpec = sample.spec;
      if (sample.layout === 'narrow-ramp') {
        vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(110);
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(32);
      }
      const onActivate = vi.fn();
      const onCellClick = vi.fn();
      const onMarkChange = vi.fn();
      const mountedSpec: HeatmapSpec = {
        ...baseSpec,
        ...(sample.activation && { cellActivation: { on: 'click' as const, onActivate } }),
        ...(sample.activation === 'execute-and-details' && { onCellClick }),
      };
      const mounted = mount(mountedSpec, sample, onMarkChange);
      let currentSpec = mountedSpec;
      const applyStep = (step: HeatmapReachStep) => {
        switch (step.kind) {
          case 'open-table':
          case 'close-table':
            fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
            break;
          case 'enable-brush':
            fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
            break;
          case 'select': {
            const label = `선택 ${step.y} · ${step.x}`;
            const box = screen.getByRole('checkbox', { name: name => name === label || name.startsWith(`${label} · `) });
            if (box.getAttribute('aria-checked') !== 'true') fireEvent.click(box);
            break;
          }
          case 'update-value':
            currentSpec = {
              ...currentSpec,
              cells: currentSpec.cells.map(cell => cell.x === step.x && cell.y === step.y
                ? { ...cell, value: step.value }
                : cell),
            };
            mounted.update(currentSpec);
            break;
          default:
            assertNever(step);
        }
      };
      const steps = sample.steps ?? [];
      const reach = () => steps.forEach(applyStep);
      if (id === 'empty') {
        expect(screen.queryByRole('img')).toBeNull();
        expect(screen.getByText('데이터 없음')).toHaveClass('text-text-secondary');
        return;
      }
      await screen.findByRole('img');
      const getSeries = () => plot.option.series as [
        HeatmapScatter & { symbol: string; itemStyle?: { opacity?: number }; data: { itemStyle: { color: string }; label: { color: string; formatter: () => string; rich?: { status?: { backgroundColor: string }; statusGap?: { height: number } } } }[] },
        ...HeatmapRing[],
      ];
      const getHelpers = () => getSeries().slice(1) as HeatmapRing[];
      const [scatter, ...helpers] = getSeries();

      switch (id) {
        case 'rest': {
          expect(scatter.itemStyle?.opacity).toBe(1);
          expect(heatmapSymbolSize(20, 20, 1, 1)).toEqual([15, 15]);
          expect(scatter.symbol).toContain('path://M2');
          expect(heatmapCellRadius(2, 20)).toBe(1);
          const { svg, chart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
          try {
            const cellPaths = svg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? [];
            expect(cellPaths).toHaveLength(2);
            for (const path of cellPaths) expect(path).not.toContain('fill-opacity="0.');
            expect(cellPaths.map(path => path.match(/fill="([^"]+)"/)?.[1])).toEqual([
              readColorToken('chart-heat-seq-0'),
              readColorToken('chart-heat-seq-4'),
            ]);
          } finally { chart.dispose(); }
          break;
        }
        case 'hover': {
          const dom = document.createElement('div');
          const updateHover = vi.fn();
          heatmapHoverByDom.set(dom, updateHover);
          const fakeChart = { getDom: () => dom } as never;
          plot.onEvents?.mouseover?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, fakeChart);
          expect(updateHover).toHaveBeenLastCalledWith(['A', 'SYN']);
          plot.onEvents?.mouseout?.({}, fakeChart);
          expect(updateHover).toHaveBeenLastCalledWith();
          plot.onEvents?.globalout?.({}, fakeChart);
          expect(updateHover).toHaveBeenCalledTimes(3);
          break;
        }
        case 'hover-on-selected': {
          const dom = document.createElement('div');
          const updateHover = vi.fn();
          heatmapHoverByDom.set(dom, updateHover);
          const fakeChart = { getDom: () => dom } as never;
          plot.onEvents?.mouseover?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, fakeChart);
          expect(updateHover).not.toHaveBeenCalled();
          plot.onEvents?.mouseover?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, fakeChart);
          expect(updateHover).toHaveBeenCalledExactlyOnceWith(['B', 'SYN']);
          break;
        }
        case 'unknown': {
          expect(scatter.data[0]?.itemStyle.color).toBe(readColorToken('chart-no-data'));
          const [ring] = drawRings(helpers.filter(helper => helper.id === '__missingOutline'), 40, 40);
          expect(ring).toMatchObject({
            outerInset: 0,
            style: { stroke: readColorToken('chart-no-data-pattern'), lineWidth: CHART_MARKS.heatmapUnknownWidth, lineDash: 'dashed' },
          });
          expect(scatter.data[0]?.label.formatter()).toBe('미측정');
          const tooltip = plot.option.tooltip as { formatter: (params: { dataIndex: number }) => string };
          expect(tooltip.formatter({ dataIndex: 0 })).toContain('미측정');
          break;
        }
        case 'verdict-marker': {
          const rings = drawRings(helpers.filter(helper => helper.id.startsWith('__status')), 40, 20);
          const outline = rings.find(ring => ring.id === '__statusOutline');
          const backing = rings.find(ring => ring.id === '__statusBacking');
          expect(outline?.style.stroke).toBe(readColorToken('chart-status-critical'));
          expect(backing?.style.stroke).toBe(readColorToken('surface-card'));
          expect(contrastRatio(outline!.style.stroke, backing!.style.stroke)).toBeGreaterThanOrEqual(3);
          expect(scatter.data[0]?.label.formatter()).toContain('{status|■}');
          expect(scatter.data[0]?.label.rich?.statusGap?.height).toBe(CHART_MARKS.heatmapStatusLabelGap);
          break;
        }
        case 'verdict-border': {
          const rings = drawRings(helpers.filter(helper => helper.id.startsWith('__status')), 40, 20);
          expect(rings.find(ring => ring.id === '__statusOutline')?.style.stroke).toBe(readColorToken('chart-status-critical'));
          expect(rings.find(ring => ring.id === '__statusBacking')?.style.stroke).toBe(readColorToken('surface-card'));
          expect(scatter.data[0]?.label.formatter()).not.toContain('{status|');
          const tooltip = plot.option.tooltip as { formatter: (params: { dataIndex: number }) => string };
          expect(tooltip.formatter({ dataIndex: 0 })).toContain('■ 경고');
          expect(document.querySelector('[data-chart-status-legend]')).not.toBeNull();
          break;
        }
        case 'unknown+verdict': {
          expect(scatter.data[0]?.itemStyle.color).toBe(readColorToken('chart-no-data'));
          expect(helpers.find(helper => helper.id === '__missingOutline')).toBeUndefined();
          const [statusRing] = drawRings(helpers.filter(helper => helper.id === '__statusOutline'), 40, 40);
          expect(statusRing?.style).toMatchObject({ stroke: readColorToken('chart-status-critical'), lineDash: 'dashed' });
          break;
        }
        case 'darkest+selected': {
          const { center, shapes, scatter: selected } = selectionGeometry(2, 1, 40, 40);
          const stroke = readColorToken('chart-selection-outline');
          expect(selected.data[0]?.itemStyle.color).toBe(readColorToken('chart-heat-seq-4'));
          expect(shapes).toHaveLength(1);
          const mark = itemAt(shapes, 0);
          expect(mark.style).toMatchObject({ stroke, lineWidth: CHART_MARKS.selectionRingWidth });
          expect(shapes.some(shape => shape.style?.stroke === readColorToken('surface-card'))).toBe(false);
          const [cx] = center(0, 0);
          expect(mark.shape!.x + mark.style!.lineWidth! / 2).toBeCloseTo(cx - 20 - CHART_MARKS.heatmapSelectionOffset);
          break;
        }
        case 'verdict+selected': {
          const { center, shapes, scatter: selected } = selectionGeometry(2, 1, 40, 40);
          const stroke = readColorToken('chart-selection-outline');
          expect(selected.data[0]?.itemStyle.color).toBe(readColorToken('chart-heat-seq-4'));
          const mark = itemAt(shapes.filter(shape => shape.style?.stroke === stroke), 0);
          expect(mark.style?.lineWidth).toBe(CHART_MARKS.selectionRingWidth);
          const [cx] = center(0, 0);
          expect(mark.shape!.x + mark.style!.lineWidth! / 2).toBeCloseTo(cx - 20 - CHART_MARKS.heatmapSelectionOffset);
          const severity = helpers.filter(helper => helper.id.startsWith('__statusOutline'));
          expect(drawRings(severity, 40, 40)[0]?.style.stroke).toBe(readColorToken('chart-status-critical'));
          expect(scatter.data[0]?.label.rich?.status?.backgroundColor).toBe(readColorToken('surface-card'));
          expect(scatter.data[0]?.label.rich?.statusGap?.height).toBe(CHART_MARKS.heatmapStatusLabelGap);
          break;
        }
        case 'unknown+selected': {
          const stroke = readColorToken('chart-selection-outline');
          const { shapes } = selectionGeometry(2, 1, 40, 40);
          const mark = itemAt(shapes.filter(shape => shape.style?.stroke === stroke), 0);
          expect(mark.style).toMatchObject({ stroke, lineWidth: CHART_MARKS.selectionRingWidth });
          expect(mark.style?.lineDash).toBeUndefined();
          expect(drawRings(helpers.filter(helper => helper.id === '__missingOutline'), 40, 40)[0]?.style).toMatchObject({
            stroke: readColorToken('chart-no-data-pattern'),
            lineWidth: CHART_MARKS.heatmapUnknownWidth,
            lineDash: 'dashed',
          });
          // Today's local selection: roomy stays solid, compact isolated unknown draws dashed.
          cleanup();
          const { selectedCell: _omitted, ...uncontrolled } = baseSpec;
          mount(uncontrolled);
          await screen.findByRole('img');
          act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
          const roomyLocal = selectionGeometry(2, 1, 40, 40).shapes.find(shape => shape.style?.stroke === stroke);
          const compactLocal = selectionGeometry(2, 1, 2.76, 18).shapes.find(shape => shape.style?.stroke === stroke);
          expect(roomyLocal?.style?.lineDash).toBeUndefined();
          expect(compactLocal?.style?.lineDash).toBe('dashed');
          break;
        }
        case 'selected+drag': {
          reach();
          expect(helpers.some(helper => helper.id.startsWith('__selectionOutline'))).toBe(true);
          expect(plot.option.brush).toMatchObject({
            inBrush: { liftZ: 0 },
            brushStyle: {
              color: 'transparent',
              borderColor: readColorToken('chart-selection-outline'),
              borderWidth: CHART_MARKS.heatmapBrushWidth,
              borderType: 'dashed',
            },
          });
          const drag = (dataIndex: number[]) => act(() => {
            plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex }] }] }, {} as never);
          });
          const endDrag = () => act(() => { plot.onEvents?.brushEnd?.({}, {} as never); });
          const expectControlledCell = () => {
            expect(getHelpers().find(helper => helper.id === '__selectionOutline')?.data).toEqual([[0, 0, 0]]);
            expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('SYN · A');
          };
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          const second = screen.getByRole('checkbox', { name: '선택 SYN · B' });
          drag([1]);
          expectControlledCell();
          expect(second).not.toBeChecked();
          drag([]);
          endDrag();
          expectControlledCell();
          expect(second).not.toBeChecked();
          drag([1]);
          endDrag();
          expect(second).toBeChecked();
          expectControlledCell();
          break;
        }
        case 'adjacent-selected': {
          reach();
          const { shapes } = selectionGeometry(2, 1, 40, 40);
          const stroke = readColorToken('chart-selection-outline');
          const marks = shapes.filter(shape => shape.style?.stroke === stroke);
          expect(marks).toHaveLength(1);
          expect(marks[0]?.style?.lineWidth).toBe(CHART_MARKS.selectionRingWidth);
          expect(marks[0]?.shape?.pathData?.match(/M/g)).toHaveLength(2);
          expect(shapes.some(shape => shape.style?.stroke === readColorToken('surface-card'))).toBe(false);
          break;
        }
        case 'compact-selected': {
          expect(heatmapSymbolSize(10, 4, 1, 1)).toEqual([7.5, 3]);
          const { shapes } = selectionGeometry(24, 3, 4, 18);
          const stroke = shapes.find(shape => shape.style?.stroke === readColorToken('chart-selection-outline'));
          const halo = shapes.find(shape => shape.style?.stroke === readColorToken('surface-card'));
          expect(stroke?.style?.lineWidth).toBe(CHART_MARKS.heatmapCompactSelectionWidth);
          expect(halo?.style?.lineWidth).toBe(CHART_MARKS.heatmapCompactSelectionWidth + 2 * CHART_MARKS.heatmapCompactSelectionHalo);
          expect(halo?.shape?.pathData).toBe(stroke?.shape?.pathData);
          break;
        }
        case 'compact-adjacent': {
          reach();
          const { shapes } = selectionGeometry(5, 5, 2.76, 18);
          const stroke = shapes.find(shape => shape.style?.stroke === readColorToken('chart-selection-outline'));
          const halo = shapes.find(shape => shape.style?.stroke === readColorToken('surface-card'));
          expect(segmentsOf(stroke)).toHaveLength(20);
          expect(halo?.style?.lineWidth).toBe(CHART_MARKS.heatmapCompactSelectionWidth + 2 * CHART_MARKS.heatmapCompactSelectionHalo);
          break;
        }
        case 'cell-label-overflow': {
          expect(baseSpec.cells[0]?.value).toBeNull();
          const item = scatter.data[0]!;
          expect(item.label.formatter()).toBe('미측정');
          heatmapSizeByGrid.set(gridSpec!, [18, 40]);
          expect(item.label.formatter()).toBe('');
          expect(helpers.find(helper => helper.id === '__missingOutline')?.data).toEqual([{ value: [0, 0, 0], stroke: readColorToken('chart-no-data-pattern') }]);
          const tooltip = plot.option.tooltip as { formatter: (params: { dataIndex: number }) => string };
          expect(tooltip.formatter({ dataIndex: 0 })).toContain('미측정');
          heatmapSizeByGrid.set(gridSpec!, [42, 40]);
          expect(item.label.formatter()).toBe('미측정');
          break;
        }
        case 'ramp-narrow': {
          const legend = screen.getByRole('group', { name: /0.*20.*100/ });
          expect(within(legend).getByText('0')).toBeVisible();
          expect(within(legend).getByText('100')).toBeVisible();
          expect(within(legend).getByText('20').parentElement).toHaveClass('invisible');
          expect(legend.querySelectorAll('[data-heatmap-step]')).toHaveLength(5);
          break;
        }
        case 'scale-diverging': {
          const { svg, chart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
          try {
            const cellPaths = svg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? [];
            expect(cellPaths.map(path => path.match(/fill="([^"]+)"/)?.[1])).toEqual([
              'chart-heat-div-0', 'chart-heat-div-1', 'chart-heat-div-2', 'chart-heat-div-3', 'chart-heat-div-4',
            ].map(t => readColorToken(t as ThemeColorToken)));
          } finally { chart.dispose(); }
          expect(screen.getByText('기준 0')).toBeInTheDocument();
          break;
        }
        case 'scale-diverging-reversed': {
          const colors = [...design.tokens].reverse().map(color => readColorToken(color));
          expect(scatter.data.map(cell => cell.itemStyle.color)).toEqual(colors);
          const legend = screen.getByRole('group', { name: /-20.*20/ });
          const steps = legend.querySelectorAll('[data-heatmap-step]');
          expect(steps).toHaveLength(colors.length);
          colors.forEach((color, index) => expect(steps[index]).toHaveStyle({ 'background-color': color }));
          break;
        }
        case 'scale-threshold': {
          const { svg, chart } = renderSvg(plot.option as Record<string, unknown>, { symbolSize: [40, 40] });
          try {
            const cellPaths = svg.match(/<path[^>]*ecmeta_series_index="0"[^>]*>/g) ?? [];
            expect(cellPaths.map(path => path.match(/fill="([^"]+)"/)?.[1])).toEqual([
              'chart-status-good', 'chart-status-warn', 'chart-status-critical',
            ].map(t => readColorToken(t as ThemeColorToken)));
          } finally { chart.dispose(); }
          for (const label of ['양호', '주의', '경고']) expect(screen.getByText(label)).toBeInTheDocument();
          break;
        }
        case 'scale-flat': {
          const steps = screen.getByRole('group', { name: '7' }).querySelectorAll('[data-heatmap-step]');
          expect(steps).toHaveLength(1);
          expect(scatter.data[0]?.itemStyle.color).toBe(readColorToken('chart-heat-seq-2'));
          expect(steps[0]).toHaveStyle({ backgroundColor: readColorToken('chart-heat-seq-2') });
          break;
        }
        case 'categorical': {
          const expectedTones = ['success', 'warning', 'danger', 'neutral', 'info'] as const;
          expect(scatter.itemStyle?.opacity).toBe(1);
          for (const [index, tone] of expectedTones.entries()) {
            const pair = HEATMAP_CATEGORY_TOKENS[tone];
            expect(scatter.data[index]?.itemStyle.color).toBe(readColorToken(pair.fill));
            expect(scatter.data[index]?.label.color).toBe(readColorToken(pair.text));
            const category = itemAt(baseSpec.categories ?? [], index);
            const legendItem = screen.getByText(category.label.ko);
            const swatch = legendItem.querySelector('[aria-hidden="true"]')
              ?? legendItem.parentElement?.querySelector('[aria-hidden="true"]');
            expect(swatch).toHaveStyle({ 'background-color': readColorToken(pair.fill) });
          }
          break;
        }
        case 'categorical-unknown': {
          expect(scatter.data[1]?.itemStyle.color).toBe(readColorToken(UNKNOWN_HEATMAP_CATEGORY_TOKENS.fill));
          expect(scatter.data[1]?.label.color).toBe(readColorToken(UNKNOWN_HEATMAP_CATEGORY_TOKENS.text));
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          expect(within(screen.getByRole('table')).getByText('미확인')).toBeInTheDocument();
          break;
        }
        case 'sparse-empty-coord': {
          expect(scatter.data).toHaveLength(2);
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          expect(screen.getAllByRole('checkbox')).toHaveLength(2);
          expect(screen.getByText(/4칸 데이터 없음/)).toBeInTheDocument();
          break;
        }
        case 'controlled-vs-local': {
          expect(selectionGeometry(2, 1, 40, 40).selection[0]?.data.map(row => row[0])).toEqual([0]);
          reach();
          expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('SYN · B');
          expect(selectionGeometry(2, 1, 40, 40).selection[0]?.data.map(row => row[0])).toEqual([1]);
          fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
          expect(onActivate).toHaveBeenCalledExactlyOnceWith('B', 'SYN');
          mounted.update?.({ ...mountedSpec, selectedCell: null });
          expect(selectionGeometry(2, 1, 40, 40).selection).toHaveLength(0);
          break;
        }
        case 'non-actionable': {
          expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('SYN · A');
          expect(screen.getByRole('button', { name: '선택 지점 실행' })).toBeDisabled();
          expect(screen.getByRole('button', { name: '상세' })).toBeDisabled();
          break;
        }
        case 'unshareable': {
          reach();
          const checkboxes = screen.getAllByRole('checkbox');
          expect(checkboxes[0]).toBeDisabled();
          expect(checkboxes[1]).toBeEnabled();
          act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
          expect(onMarkChange).not.toHaveBeenCalled();
          break;
        }
        case 'scroll-viewport': {
          const img = screen.getByRole('img');
          const scrollRegion = img.parentElement!;
          expect(scrollRegion).toHaveAttribute('tabindex', '0');
          expect(scrollRegion).toHaveClass('overflow-y-auto');
          expect(plot.height).toBeGreaterThanOrEqual(heatmapMinCanvasHeight(baseSpec.yLabels.length, baseSpec.minRowHeight!));
          const canvas = img.appendChild(document.createElement('canvas'));
          expect(fireEvent.mouseDown(canvas, { shiftKey: true, button: 0 })).toBe(false);
          break;
        }
        case 'table-view': {
          reach();
          const first = screen.getByRole('checkbox', { name: '선택 SYN · A' });
          expect(first).toBeChecked();
          expect(selectionGeometry(2, 1, 40, 40).selection[0]?.data.map(row => row[0])).toEqual([0]);
          expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('SYN · A');
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, {} as never));
          fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
          expect(screen.getByRole('checkbox', { name: '선택 SYN · A' })).toBeChecked();
          expect(screen.getByRole('checkbox', { name: '선택 SYN · B' })).toBeChecked();
          expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('SYN · B');
          break;
        }
        case 'table-view-initial-unknown':
        case 'table-view-updated-unknown': {
          const initiallyUnknown = id === 'table-view-initial-unknown';
          const selectedX = initiallyUnknown ? 'A' : 'B';
          const selectedColumn = initiallyUnknown ? 0 : 1;
          const checkbox = () => screen.getByRole('checkbox', { name: /^선택 SYN · B/ });
          const checkSelection = (value: string) => {
            expect(within(checkbox().closest('tr')!).getByRole('cell', { name: value })).toBeInTheDocument();
            expect(checkbox()).toBeChecked();
            expect(getHelpers().find(helper => helper.id === '__selectionOutline')?.data[0]?.[0]).toBe(selectedColumn);
            expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent(`SYN · ${selectedX}`);
            const callsBeforeClick = onActivate.mock.calls.length;
            fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
            expect(onActivate).toHaveBeenCalledTimes(callsBeforeClick + 1);
            expect(onActivate).toHaveBeenLastCalledWith(selectedX, 'SYN');
          };
          for (const step of steps) {
            if (step.kind === 'update-value') checkSelection(initiallyUnknown ? '미측정' : '90');
            applyStep(step);
          }
          checkSelection(initiallyUnknown ? '90' : '미측정');
          expect(onActivate).toHaveBeenCalledTimes(2);
          break;
        }
        case 'brush-mode': {
          reach();
          const brushBtn = screen.getByRole('button', { name: '구간 선택' });
          expect(brushBtn).toHaveAttribute('aria-pressed', 'true');
          expect(plot.brushCursor?.brushType).toBe('rect');
          act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
          expect(onActivate).not.toHaveBeenCalled();
          break;
        }
        default:
          assertNever(id);
      }
    });
  }
});

it('keeps Shift+click from triggering the native keyboard focus frame on the heatmap viewport', async () => {
  mount({ kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'], cells: [{ x: 'A', y: 'SYN', value: 0 }], minRowHeight: 24 });
  const img = await screen.findByRole('img');
  const canvas = img.appendChild(document.createElement('canvas'));
  expect(fireEvent.mouseDown(canvas, { shiftKey: true, button: 0 })).toBe(false);
});

it('draws five solid numeric legend steps at the actual rounding boundaries with units', async () => {
  mount({ kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'], cells: [{ x: 'A', y: 'SYN', value: 25 }], scale: { type: 'sequential', domain: [0, 100] } });
  await screen.findByRole('img');
  const legend = screen.getByRole('group', { name: /0.*100/ });
  for (const boundary of ['20', '40', '60', '80']) expect(legend).toHaveTextContent(boundary);
  expect(legend.querySelectorAll('[data-heatmap-step]')).toHaveLength(5);
});

it('keeps the legend accessible while hiding labels that would overlap at a narrow width', async () => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(110);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(32);
  mount({ kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'], cells: [{ x: 'A', y: 'SYN', value: 25 }], scale: { type: 'sequential', domain: [0, 100] } });
  await screen.findByRole('img');
  const legend = screen.getByRole('group', { name: /0.*20.*100/ });
  expect(within(legend).getByText('0')).toBeVisible();
  expect(within(legend).getByText('100')).toBeVisible();
  expect(within(legend).getByText('20').parentElement).toHaveClass('invisible');
  expect(legend.querySelectorAll('[data-heatmap-step]')).toHaveLength(5);
});

it.each([
  { width: 168, placement: 'hidden', outerVisible: false },
  { width: 176, placement: 'shifted', outerVisible: false },
  { width: 224, placement: 'shifted', outerVisible: false },
  { width: 320, placement: 'centered', outerVisible: true },
])('keeps only threshold cuts eligible to shift at $width px ($placement)', async ({ width, placement, outerVisible }) => {
  const textWidth = 28;
  const endpointWidth = 18;
  const minimumGap = 8;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent === '-16' || this.textContent === '16' ? endpointWidth : textWidth;
  });
  mount({
    kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'], cells: [{ x: 'A', y: 'SYN', value: 0 }],
    scale: { type: 'diverging', domain: [-16, 16], pivot: 0, pivotLabel: 'Baseline' },
  });
  await screen.findByRole('img');
  const legend = screen.getByRole('group', { name: /-16.*-4.*4.*16.*Baseline/ });
  for (const name of ['-16', '16', 'Baseline']) expect(within(legend).getByText(name)).toBeVisible();
  for (const name of ['-12', '12']) {
    const label = within(legend).getByText(name).parentElement!;
    expect(label.style.transform).toBe('');
    if (outerVisible) expect(label).toBeVisible();
    else expect(label).toHaveClass('invisible');
  }
  const baselineLeft = width / 2 - textWidth / 2;
  const baselineRight = baselineLeft + textWidth;
  for (const { name, cut, side } of [
    { name: '-4', cut: width * 3 / 8, side: 'left' },
    { name: '4', cut: width * 5 / 8, side: 'right' },
  ]) {
    const label = within(legend).getByText(name).parentElement!;
    if (placement === 'hidden') {
      expect(label).toHaveClass('invisible');
      continue;
    }
    expect(label).not.toHaveClass('invisible');
    const shift = Number(label.style.transform.match(/^translateX\((.+)px\)$/)?.[1] ?? 0);
    const left = cut + shift - textWidth / 2;
    const right = left + textWidth;
    if (placement === 'shifted') expect(Math.abs(shift)).toBeGreaterThan(0);
    else expect(shift).toBe(0);
    expect(left).toBeLessThanOrEqual(cut);
    expect(right).toBeGreaterThanOrEqual(cut);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width);
    const baselineGap = side === 'left' ? baselineLeft - right : left - baselineRight;
    if (placement === 'shifted') expect(baselineGap).toBe(minimumGap);
    else expect(baselineGap).toBeGreaterThanOrEqual(minimumGap);
    const neighborRight = outerVisible ? width / 8 + textWidth / 2 : endpointWidth;
    expect(side === 'left' ? left - neighborRight : width - neighborRight - right).toBeGreaterThanOrEqual(minimumGap);
  }
});

it.each([100, 600])('draws selection last over all cell borders in a %spx-wide plot', async width => {
  mount({
    kind: 'heatmap', xLabels: ['A', 'B', 'C', ...Array.from({ length: 17 }, (_, i) => `M${i}`)], yLabels: ['SYN'],
    selectedCell: { x: 'A', y: 'SYN' },
    scale: { type: 'sequential', domain: [0, 100] },
    cells: [
      { x: 'A', y: 'SYN', value: 50, status: { tone: 'danger', label: 'Alert' } },
      { x: 'B', y: 'SYN', value: null },
      { x: 'C', y: 'SYN', value: 0 },
    ],
  });
  await screen.findByRole('img');
  const { chart } = renderSvg(plot.option as Record<string, unknown>, undefined, width);
  try {
    const display = chart.getZr().storage.getDisplayList(true) as unknown as { style?: { stroke?: string; lineWidth?: number; lineDash?: unknown } }[];
    const strokes = display.filter(item => (item.style?.lineWidth ?? 0) > 0);
    const selection = strokes.findIndex(item => item.style?.stroke === readColorToken('chart-selection-outline'));
    expect(selection).toBeGreaterThan(-1);
    for (const color of ['chart-status-critical', 'chart-no-data-pattern'] as const) {
      const layers = strokes.flatMap((item, index) => item.style?.stroke === readColorToken(color) ? [index] : []);
      expect(layers.length).toBeGreaterThan(0);
      expect(Math.max(...layers)).toBeLessThan(selection);
    }
    if (width === 600) {
      const backing = strokes.findIndex(item => item.style?.stroke === readColorToken('surface-card') && item.style.lineWidth === 2);
      expect(backing).toBeGreaterThan(-1);
      expect(backing).toBeLessThan(selection);
    }
  } finally { chart.dispose(); }
});

it('keeps the missing dash inside the same bounds as the cell fill', async () => {
  mount({
    kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'],
    cells: [{ x: 'A', y: 'SYN', value: null }],
  });
  await screen.findByRole('img');
  const [scatter, ...helpers] = plot.option.series as [HeatmapScatter, ...HeatmapRing[]];
  expect(scatter.data[0]?.itemStyle.borderWidth).toBe(0);
  const [border] = drawRings(helpers, 40, 40);
  expect(border).toMatchObject({ outerInset: 0, style: { stroke: readColorToken('chart-no-data-pattern'), lineDash: 'dashed' } });
  expect(border!.shape.width + border!.style.lineWidth).toBe(40);
  expect(border!.shape.height + border!.style.lineWidth).toBe(40);
});

it.each(['full', 'standard'] as const)('shows one middle swatch and the sole value in a flat %s legend', async chrome => {
  const spec: HeatmapSpec = { kind: 'heatmap', xLabels: ['A'], yLabels: ['SYN'], cells: [{ x: 'A', y: 'SYN', value: 7 }] };
  render(<I18nProvider><AnalysisChart chartId="flat" title="Flat" unit="s" spec={spec} chrome={chrome} /></I18nProvider>);
  await screen.findByRole('img');
  const steps = screen.getByRole('group', { name: '7' }).querySelectorAll('[data-heatmap-step]');
  expect(steps).toHaveLength(1);
  const color = (plot.option.series as HeatmapScatter[])[0]?.data[0]?.itemStyle.color;
  expect(color).toBe(readColorToken('chart-heat-seq-2'));
  expect(steps[0]).toHaveStyle({ 'background-color': color });
});

it.each([
  { scale: { type: 'sequential', domain: [0.1, 0.9] }, cut: 0.2, text: '0.2', colors: ['chart-heat-seq-0', 'chart-heat-seq-1'] },
  { scale: { type: 'diverging', domain: [-1.6, 1.6], pivot: 0 }, cut: -1.2, text: '-1.2', colors: ['chart-heat-div-0', 'chart-heat-div-1'] },
  { scale: { type: 'sequential', domain: [1, 1.000000000000008] }, cut: 1.000000000000003, text: '1.000000000000003', colors: ['chart-heat-seq-0', 'chart-heat-seq-1'] },
] as const)('owns the displayed $cut s cut in the upper step of $scale.type', async ({ scale, cut, text, colors }) => {
  const epsilon = Number.EPSILON;
  const xLabels = ['Below', 'At', 'Above'];
  const spec: HeatmapSpec = {
    kind: 'heatmap', xLabels, yLabels: ['SYN'], scale: { ...scale, domain: [...scale.domain] },
    cells: xLabels.map((x, index) => ({ x, y: 'SYN', value: [cut - epsilon, cut, cut + epsilon][index]! })),
  };
  mount(spec);
  await screen.findByRole('img');
  expect(screen.getAllByText(`${text}`)).toHaveLength(1);
  expect((plot.option.series as HeatmapScatter[])[0]?.data.map(item => item.itemStyle.color)).toEqual([
    readColorToken(colors[0]), readColorToken(colors[1]), readColorToken(colors[1]),
  ]);
});

it('paints an uninterrupted compact perimeter across a missing cell in the selected region', async () => {
  mount({
    kind: 'heatmap', xLabels: ['A', 'B', 'C'], yLabels: ['SYN'],
    cells: [{ x: 'A', y: 'SYN', value: 0 }, { x: 'B', y: 'SYN', value: null }, { x: 'C', y: 'SYN', value: 100 }],
  });
  await screen.findByRole('img');
  act(() => {
    plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 1, 2] }] }] }, {} as never);
    plot.onEvents?.brushEnd?.({}, {} as never);
  });
  const { shapes } = selectionGeometry(3, 1, 2.76, 18);
  const stroke = readColorToken('chart-selection-outline');
  const outlines = shapes.filter(shape => shape.style?.stroke === stroke);
  expect(outlines).toHaveLength(1);
  expect(outlines[0]?.style?.lineDash).toBeUndefined();
  expect(segmentsOf(outlines[0])).toHaveLength(8);
});

it('does not format an unused heatmap boundary when rendering a donut', async () => {
  const valueFormat = vi.fn(String);
  render(<I18nProvider><AnalysisChart chartId="donut" title="Donut" unit="s"
    spec={{ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 7 }], valueFormat }} /></I18nProvider>);
  await screen.findByRole('img');
  expect(valueFormat).toHaveBeenCalledWith(7);
  expect(valueFormat).not.toHaveBeenCalledWith(0);
});

it('formats all diverging legend endpoints and cuts with a signed valueFormat', async () => {
  mount({
    kind: 'heatmap', xLabels: ['A', 'B'], yLabels: ['SYN'],
    scale: { type: 'diverging', domain: [-1.6, 1.6], pivot: 0 },
    valueFormat: value => `${value > 0 ? '+' : ''}${value}`,
    cells: [{ x: 'A', y: 'SYN', value: -1.6 }, { x: 'B', y: 'SYN', value: 1.6 }],
  });
  await screen.findByRole('img');
  const legend = screen.getByRole('group', { name: /-1\.6 · -1\.2 · -0\.4 · \+0\.4 · \+1\.2 · \+1\.6/ });
  for (const label of ['-1.6', '-1.2', '-0.4', '+0.4', '+1.2', '+1.6']) {
    expect(within(legend).getByText(label)).toBeInTheDocument();
  }
});

it.each([
  { domain: [0, 1] as [number, number], expectedTicks: ['0', '1'], cells: [0.1, 0.3, 0.7, 0.9], colors: ['chart-heat-seq-0', 'chart-heat-seq-1', 'chart-heat-seq-3', 'chart-heat-seq-4'] as const },
  { domain: [0, 2] as [number, number], expectedTicks: ['0', '1', '2'], cells: [0.2, 0.7, 1.3, 1.8], colors: ['chart-heat-seq-0', 'chart-heat-seq-1', 'chart-heat-seq-3', 'chart-heat-seq-4'] as const },
])('hides repeated legend ticks from an integer formatter on $domain without moving cuts or cell colours', async ({ domain, expectedTicks, cells, colors }) => {
  const xLabels = ['A', 'B', 'C', 'D'];
  mount({
    kind: 'heatmap', xLabels, yLabels: ['SYN'],
    scale: { type: 'sequential', domain },
    valueFormat: value => String(Math.round(value)),
    cells: xLabels.map((x, index) => ({ x, y: 'SYN', value: cells[index]! })),
  });
  await screen.findByRole('img');
  const expectedName = expectedTicks.join(' · ');
  const legend = screen.getByRole('group', { name: expectedName });
  expect(legend).toHaveAttribute('title', expectedName);
  expect([...legend.querySelectorAll('[data-heatmap-tick]')].map(node => node.textContent)).toEqual(expectedTicks);
  const steps = [...legend.querySelectorAll<HTMLElement>('[data-heatmap-step]')];
  expect(steps.map(step => Number(Number.parseFloat(step.style.width).toFixed(6)))).toEqual([20, 20, 20, 20, 20]);
  expect((plot.option.series as HeatmapScatter[])[0]?.data.map(item => item.itemStyle.color)).toEqual(
    colors.map(token => readColorToken(token)),
  );
});
