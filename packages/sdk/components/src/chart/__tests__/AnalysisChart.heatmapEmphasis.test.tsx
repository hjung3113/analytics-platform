import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { LegacyGridContainLabel } from 'echarts/features';
import { CanvasRenderer, SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';

echarts.use([ScatterChart, CustomChart, GridComponent, TooltipComponent, BrushComponent, MarkAreaComponent, MarkLineComponent, LegacyGridContainLabel, CanvasRenderer, SVGRenderer]);

const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

const CHART_WIDTH = 480;
// The strip of column names is a line of 12px, the font size: this measure gives a wide glyph only 7px.
const CHART_HEIGHT = 245;

type SymbolPath = {
  scaleX?: number;
  scaleY?: number;
  currentStates?: string[];
  contain?: (x: number, y: number) => boolean;
  style?: { fill?: string; stroke?: string; lineWidth?: number; opacity?: number };
  getTextContent?: () => {
    style?: { text?: string };
    ignore?: boolean;
    childrenRef: () => {
      type: string;
      style: { text?: string; lineWidth?: number; fill?: string; stroke?: string };
      shape: { x: number; y: number; height: number };
      getBoundingRect: () => { x: number; y: number; width: number; height: number };
    }[];
  } | undefined;
};
type SymbolGroup = SymbolPath & {
  childAt: (index: number) => SymbolPath | undefined;
};
type ChartLike = {
  convertToPixel: (finder: string, value: number[]) => number[];
  dispatchAction: (action: object) => void;
  resize: (size: { width: number; height: number }) => void;
  getModel: () => {
    getSeriesByIndex: (index: number) => {
      pipelineContext?: { progressiveRender: boolean };
      getData: () => {
        count: () => number;
        getItemGraphicEl: (index: number) => SymbolGroup | undefined;
      };
    } | undefined;
  };
  getZr: () => {
    handler: { dispatch: (name: string, event: object) => void };
    flush: () => void;
    storage: { getDisplayList: (update: boolean) => (SymbolPath & { silent?: boolean })[] };
    animation: { update: (force?: boolean) => void };
  };
};

const state = vi.hoisted(() => ({ charts: [] as ChartLike[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const fromRestoreTest = el?.getAttribute('aria-label') === 'Heatmap';
      const dimensions = fromRestoreTest ? { width: 640, height: 320 } : { width: CHART_WIDTH, height: CHART_HEIGHT };
      const renderer = el?.getAttribute('aria-label') === 'Heat hit' ? 'canvas' : 'svg';
      const instance = actual.init(el, theme, { renderer, ...dimensions });
      if (renderer === 'canvas') instance.getZr().animation.pause();
      state.charts.push(instance as unknown as ChartLike);
      return instance;
    }),
  };
});

function readScatterCells(chart: ChartLike) {
  act(() => {
    chart.getZr().animation.update(true);
    chart.getZr().flush();
  });
  const data = chart.getModel().getSeriesByIndex(0)?.getData();
  if (!data) return [];
  const cells: { dataIndex: number; fill: string | undefined; opacity: number; scaleX: number; scaleY: number; stroke: string | undefined; lineWidth: number | undefined; states: string[] }[] = [];
  for (let i = 0; i < data.count(); i++) {
    const path = data.getItemGraphicEl(i)?.childAt(0);
    if (!path) continue;
    cells.push({
      dataIndex: i,
      fill: path.style?.fill,
      opacity: path.style?.opacity ?? 1,
      scaleX: path.scaleX ?? 1,
      scaleY: path.scaleY ?? 1,
      stroke: path.style?.stroke,
      lineWidth: path.style?.lineWidth,
      states: path.currentStates ?? [],
    });
  }
  return cells;
}

function pointerEvent(x: number, y: number) {
  return { zrX: x, zrY: y, offsetX: x, offsetY: y, button: 0, buttons: 1 };
}

beforeEach(() => {
  state.charts = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: (text: string) => ({ width: text.length * 7 }) } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([{ rows: 1, columns: 1, form: 'above' }, { rows: 6, columns: 1, form: 'beside' }, { rows: 6, columns: 12, form: 'none' }] as const)(
  'leaves room for the status marker in a heatmap of $rows rows and $columns columns',
  async ({ rows, columns, form }) => {
    const spec: HeatmapSpec = {
      kind: 'heatmap',
      scale: { type: 'sequential', domain: [0, 100] },
      xLabels: Array.from({ length: columns }, (_, i) => `M${i + 1}`),
      yLabels: Array.from({ length: rows }, (_, i) => `SYN-${i}`),
      cells: [{ x: 'M1', y: 'SYN-0', value: 84, status: { tone: 'danger', label: 'Alert' } }],
    };
    render(<I18nProvider><AnalysisChart chartId="heat-spacing" title="Heat" unit="s" spec={spec} /></I18nProvider>);
    await screen.findByRole('img', { name: 'Heat' });
    await waitFor(() => { expect(state.charts).toHaveLength(1); });
    await waitFor(() => {
      const chart = state.charts[0]!;
      expect(readScatterCells(chart)).toHaveLength(1);
      const path = chart.getModel().getSeriesByIndex(0)?.getData().getItemGraphicEl(0)?.childAt(0);
      const children = path?.getTextContent?.()?.childrenRef() ?? [];
      const badge = children.find(el => el.type === 'rect' && el.style.fill === readColorToken('surface-card'));
      expect(badge).toBeDefined();
      const value = children.find(el => el.style.text === '84');
      if (form === 'none') {
        expect(value).toBeUndefined();
        return;
      }
      const box = value!.getBoundingRect();
      const halfStroke = (badge!.style.lineWidth ?? 0) / 2;
      if (form === 'above') {
        expect(badge!.shape.y - halfStroke - (box.y + box.height)).toBeGreaterThanOrEqual(1);
      } else {
        // A cell too low for two lines holds both on one (#4605).
        expect(badge!.shape.x - halfStroke - (box.x + box.width)).toBeGreaterThanOrEqual(1);
        expect(Math.abs(badge!.shape.y + badge!.shape.height / 2 - (box.y + box.height / 2))).toBeLessThan(2);
      }
    });
  },
);

it('reuses dense scatter marks across a resize and skips their hidden text', async () => {
  const spec: HeatmapSpec = {
    kind: 'heatmap',
    scale: { type: 'sequential', domain: [0, 100] },
    xLabels: ['M1'],
    yLabels: Array.from({ length: 64 }, (_, i) => `SYN-${i}`),
    cells: [{ x: 'M1', y: 'SYN-0', value: 84 }],
  };
  render(<I18nProvider><AnalysisChart chartId="heat-dense" title="Heat" unit="s" spec={spec} /></I18nProvider>);
  await screen.findByRole('img', { name: 'Heat' });
  const chart = state.charts[0]!;
  const mark = () => chart.getModel().getSeriesByIndex(0)?.getData().getItemGraphicEl(0)?.childAt(0);
  await waitFor(() => { expect(mark()).toBeDefined(); });
  const before = mark();
  expect(before?.getTextContent?.()).toBeUndefined();
  act(() => chart.resize({ width: CHART_WIDTH - 1, height: CHART_HEIGHT }));
  expect(mark()).toBe(before);
  expect(mark()?.getTextContent?.()).toBeUndefined();
});

describe('heatmap cells keep resting fill colour and size in hover, highlight and selected states (#4131)', () => {
  let prevNode = env.node;

  beforeEach(() => {
    prevNode = env.node;
    env.node = false;
  });

  afterEach(() => {
    env.node = prevNode;
  });

  it.each([
    { columns: 3, rows: 2, index: 0 },
    { columns: 80, rows: 50, index: 3999 },
  ])('uses rounded live hit geometry for cell $index before and after resize', async ({ columns, rows, index }) => {
    const xLabels = Array.from({ length: columns }, (_, i) => `M${i}`);
    const yLabels = Array.from({ length: rows }, (_, i) => `SYN-${i}`);
    const spec: HeatmapSpec = {
      kind: 'heatmap', xLabels, yLabels,
      cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 84 }))),
    };
    // Run the Canvas scheduler with jsdom supplying the drawing context. Hit areas are real zrender objects.
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, measureText: (value: string) => ({ width: value.length * 7 }) }, {
        get: (context, key) => Reflect.get(context, key) ?? (() => undefined),
      }) as never;
    });
    render(<I18nProvider><AnalysisChart chartId="heat-hit" title="Heat hit" unit="s" spec={spec} /></I18nProvider>);
    await screen.findByRole('img', { name: 'Heat hit' });
    await waitFor(() => expect(state.charts).toHaveLength(1));
    const chart = state.charts[0]!;
    const series = () => chart.getModel().getSeriesByIndex(0)!;
    const data = () => series().getData();
    expect(series().pipelineContext?.progressiveRender).toBe(index > 0);
    if (index > 0) {
      expect(data().getItemGraphicEl(0)).toBeDefined();
      expect(data().getItemGraphicEl(index)).toBeUndefined();
    }
    const assertHitGeometry = () => {
      const mark = () => data().getItemGraphicEl(index)?.childAt(0);
      // Progressive drawing takes as many frames as the machine needs, so step frames instead of waiting on the clock.
      // Each frame draws at least one cell.
      let frame = 0;
      do {
        act(() => {
          chart.getZr().animation.update();
          chart.getZr().flush();
        });
        frame += 1;
      } while (!mark() && frame < columns * rows);
      expect(mark()).toBeDefined();
      const [cx, cy] = chart.convertToPixel('grid', [index % columns, Math.floor(index / columns)]);
      const cell = mark()!;
      expect(cell.contain!(cx!, cy!)).toBe(true);
      const edgeInset = 0.05;
      expect(cell.contain!(cx! - cell.scaleX! + edgeInset, cy! - cell.scaleY! + edgeInset)).toBe(false);
    };
    assertHitGeometry();
    act(() => chart.resize({ width: CHART_WIDTH + 100, height: CHART_HEIGHT + 60 }));
    assertHitGeometry();
  });

  it.each<{
    name: string;
    spec: HeatmapSpec;
    expectedFills: string[];
    expectedTooltip: string;
  }>([
    {
      name: 'value heatmap (pale and dark cells)',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: [0, 100] },
        xLabels: ['A', 'B'],
        yLabels: ['R1'],
        cells: [{ x: 'A', y: 'R1', value: 0 }, { x: 'B', y: 'R1', value: 100 }],
      },
      expectedFills: [readColorToken('chart-heat-seq-0'), readColorToken('chart-heat-seq-4')],
      expectedTooltip: 'A · R1: 0 s',
    },
    {
      name: 'categorical heatmap',
      spec: {
        kind: 'heatmap',
        categories: [
          { id: 'ok', label: { ko: '정상', en: 'OK' }, tone: 'success' },
          { id: 'bad', label: { ko: '초과', en: 'Over' }, tone: 'danger' },
        ],
        xLabels: ['A', 'B'],
        yLabels: ['R1'],
        cells: [{ x: 'A', y: 'R1', value: 10, category: 'ok' }, { x: 'B', y: 'R1', value: 90, category: 'bad' }],
      },
      expectedFills: [readColorToken('accent-success-soft'), readColorToken('accent-danger-soft')],
      expectedTooltip: 'A · R1: 10 s',
    },
    {
      name: 'status heatmap cell (marker)',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: [0, 100] },
        xLabels: ['A', 'B'],
        yLabels: ['R1'],
        cells: [
          { x: 'A', y: 'R1', value: 100, status: { tone: 'danger', label: 'Alert' } },
          { x: 'B', y: 'R1', value: 0 },
        ],
      },
      expectedFills: [readColorToken('chart-heat-seq-4'), readColorToken('chart-heat-seq-0')],
      expectedTooltip: 'A · R1: 100 s',
    },
    {
      name: 'status heatmap cell (border)',
      spec: {
        kind: 'heatmap',
        statusDisplay: 'border',
        scale: { type: 'sequential', domain: [0, 100] },
        xLabels: ['A', 'B'],
        yLabels: ['R1'],
        cells: [
          { x: 'A', y: 'R1', value: 100, status: { tone: 'warning', label: 'Warn' } },
          { x: 'B', y: 'R1', value: 0 },
        ],
      },
      expectedFills: [readColorToken('chart-heat-seq-4'), readColorToken('chart-heat-seq-0')],
      expectedTooltip: 'A · R1: 100 s',
    },
  ])('$name keeps resting fill and geometry across hover, highlight, and hover-click-leave', async ({ spec, expectedFills, expectedTooltip }) => {
    render(<I18nProvider><AnalysisChart chartId="heat-emph" title="Heat" unit="s" spec={spec} /></I18nProvider>);
    await screen.findByRole('img', { name: 'Heat' });
    await waitFor(() => { expect(state.charts).toHaveLength(1); });
    const chart = state.charts[0]!;
    await waitFor(() => { expect(readScatterCells(chart)).toHaveLength(2); });

    const resting = readScatterCells(chart);
    expect(resting.map(c => c.fill)).toEqual(expectedFills);
    const restingSizes = resting.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }));

    const [x0, y0] = chart.convertToPixel('grid', [0, 0]);
    const [x1, y1] = chart.convertToPixel('grid', [1, 0]);

    // 1. Hover first cell: tooltip appears, fill & size stay identical to resting
    act(() => { chart.getZr().handler.dispatch('mousemove', pointerEvent(x0!, y0!)); });
    await waitFor(() => {
      const tip = [...document.body.querySelectorAll<HTMLElement>('div')].find(node => node.textContent?.includes(expectedTooltip));
      expect(tip).toBeDefined();
    });
    const hoveredFirst = readScatterCells(chart);
    for (const c of hoveredFirst) expect(c.states).not.toContain('emphasis');
    expect(hoveredFirst.map(c => c.fill)).toEqual(expectedFills);
    expect(hoveredFirst.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }))).toEqual(restingSizes);

    const hoverOutlines = () => chart.getZr().storage.getDisplayList(true).filter(mark =>
      mark.silent && mark.style?.stroke === readColorToken('chart-selection-outline') && mark.style?.opacity === 0.35);
    expect(hoverOutlines()).toHaveLength(1);
    expect(hoverOutlines()[0]?.style).toMatchObject({ fill: 'none', lineWidth: 1 });

    // Hover second cell too
    act(() => { chart.getZr().handler.dispatch('mousemove', pointerEvent(x1!, y1!)); });
    const hoveredSecond = readScatterCells(chart);
    for (const c of hoveredSecond) expect(c.states).not.toContain('emphasis');
    expect(hoveredSecond.map(c => c.fill)).toEqual(expectedFills);
    expect(hoveredSecond.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }))).toEqual(restingSizes);

    // 2. Highlight action: fill & size stay identical to resting
    act(() => {
      chart.getZr().handler.dispatch('mousemove', pointerEvent(1, 1));
      chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 0 });
    });
    const highlighted = readScatterCells(chart);
    expect(hoverOutlines()).toHaveLength(0);
    for (const c of highlighted) expect(c.states).not.toContain('emphasis');
    expect(highlighted.map(c => c.fill)).toEqual(expectedFills);
    expect(highlighted.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }))).toEqual(restingSizes);
    act(() => { chart.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: 0 }); });

    // 3. Reproduce stuck hover-click-leave sequence: hover cell 0, click it, move pointer out of plot
    act(() => {
      const zr = chart.getZr().handler;
      zr.dispatch('mousemove', pointerEvent(x0!, y0!));
      zr.dispatch('mousedown', pointerEvent(x0!, y0!));
      zr.dispatch('mouseup', pointerEvent(x0!, y0!));
      zr.dispatch('click', pointerEvent(x0!, y0!));
    });
    await waitFor(() => { expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('1칸 선택'); });
    act(() => { chart.getZr().handler.dispatch('mousemove', pointerEvent(1, 1)); });
    await act(() => new Promise(resolve => setTimeout(resolve, 60)));

    const afterClickLeave = readScatterCells(chart);
    for (const c of afterClickLeave) expect(c.states).not.toContain('emphasis');
    expect(afterClickLeave.map(c => c.fill)).toEqual(expectedFills);
    expect(afterClickLeave.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }))).toEqual(restingSizes);
    // The status selection is a separate custom ring covered by the live geometry tests.
    if (!spec.cells[0]?.status) {
      const mark = chart.getModel().getSeriesByIndex(1)?.getData().getItemGraphicEl(0);
      expect(mark?.style?.stroke).toBe(readColorToken('chart-selection-outline'));
      expect(mark?.style?.lineWidth).toBe(1.5);
    }

    // 4. Table selection on second cell also preserves fill and size
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]!);
    await waitFor(() => { expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('2칸 선택'); });
    const afterTableSelect = readScatterCells(chart);
    expect(afterTableSelect.map(c => c.fill)).toEqual(expectedFills);
    expect(afterTableSelect.map(c => ({ scaleX: c.scaleX, scaleY: c.scaleY, opacity: c.opacity }))).toEqual(restingSizes);

    // Brush the selected cell and its neighbour while the real engine paints the cover.
    const labels = () => {
      const data = chart.getModel().getSeriesByIndex(0)?.getData();
      return [0, 1].map(index => {
        const text = data?.getItemGraphicEl(index)?.childAt(0)?.getTextContent?.();
        return text?.ignore ? undefined : text?.style?.text;
      });
    };
    const beforeBrush = labels();
    expect(beforeBrush[0]).toMatch(/^\d/);
    expect(beforeBrush[1]).toMatch(/^\d/);
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    act(() => {
      const zr = chart.getZr().handler;
      zr.dispatch('mousedown', pointerEvent(x0! - 20, y0! - 20));
      zr.dispatch('mousemove', pointerEvent(x1! + 20, y1! + 20));
    });
    expect(labels()).toEqual(beforeBrush);
    expect(readScatterCells(chart).map(cell => cell.fill)).toEqual(expectedFills);
    act(() => {
      chart.getZr().handler.dispatch('mouseup', pointerEvent(x1! + 20, y1! + 20));
      chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: false } });
    });

  });
});

describe('shared heatmap selection (#4091)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  type CellPath = { scaleX: number; scaleY: number; style: { fill: string; opacity: number } };
  type HeatmapRuntime = {
    getModel: () => { getSeriesByIndex: (index: number) => {
      getData: () => { getItemGraphicEl: (index: number) => { getSymbolPath: () => CellPath } };
    } };
  };

  it.each(['numeric', 'categorical'] as const)('keeps %s heatmap fills and cell sizes identical after clicking and reopening', async mode => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
    const xLabels = ['Left', 'Center', 'Right'];
    const spec: HeatmapSpec = {
      kind: 'heatmap', xLabels, yLabels: ['Row'], statusDisplay: 'border',
      ...(mode === 'categorical' ? { categories: [{ id: 'over', label: { en: 'Over', ko: '초과' }, tone: 'danger' }] }
        : { scale: { type: 'threshold', breaks: [1, 2], labels: ['Low', 'Mid', 'High'] } }),
      cells: xLabels.map((x, index) => ({
        x, y: 'Row', value: index + 1,
        ...(x === 'Center' ? { category: 'over', status: { tone: 'danger', label: 'Over' } } : {}),
      })),
    };
    const save = vi.fn<(keys: readonly string[]) => void>();
    function Plot({ initialKeys }: { initialKeys: readonly string[] }) {
      const [keys, setKeys] = useState(initialKeys);
      return <I18nProvider><AnalysisChart chartId="heat" title="Heatmap" unit="s" spec={spec} markSelection={{
        keys, onChange: next => { save(next); setKeys(next); },
      }} /></I18nProvider>;
    }

    const mount = async (initialKeys: readonly string[]) => {
      const view = render(<Plot initialKeys={initialKeys} />);
      await act(() => vi.dynamicImportSettled());
      const chart = echarts.getInstanceByDom(screen.getByRole('img', { name: 'Heatmap' }))!;
      const runtime = chart as unknown as HeatmapRuntime;
      const readCells = () => {
        const data = runtime.getModel().getSeriesByIndex(0).getData();
        return xLabels.map((_, index) => {
          const { scaleX, scaleY, style } = data.getItemGraphicEl(index).getSymbolPath();
          return { scaleX, scaleY, fill: style.fill, opacity: style.opacity };
        });
      };
      await waitFor(() => expect(readCells()[1]?.scaleX).toBeGreaterThan(0));
      return { chart, readCells, unmount: view.unmount };
    };

    const clicked = await mount([]);
    const [zrX, zrY] = clicked.chart.convertToPixel('grid', [1, 0]) as number[];
    const zr = clicked.chart.getZr();
    act(() => {
      for (const type of ['mousemove', 'mousedown', 'mouseup', 'click'] as const) {
        zr.handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX, zrY }));
      }
    });
    expect(save).toHaveBeenCalledTimes(1);
    const [savedKeys] = save.mock.calls[0]!;
    expect(savedKeys).toHaveLength(1);
    act(() => {
      zr.handler.dispatch('mousemove', Object.assign(new MouseEvent('mousemove'), { zrX, zrY }));
      zr.animation.update();
    });
    const selectedSeries = (chart: typeof clicked.chart) =>
      (chart.getOption().series as { id?: string; data?: unknown[] }[]).find(series => series.id === '__selectionOutline')?.data;
    const clickOutline = selectedSeries(clicked.chart);
    expect(clickOutline).toEqual([[1, 0, 0]]);
    const clickCells = clicked.readCells();
    clicked.unmount();

    const reopened = await mount(savedKeys);
    expect(selectedSeries(reopened.chart)).toEqual(clickOutline);
    expect(clickCells).toEqual(reopened.readCells());
  });
});
