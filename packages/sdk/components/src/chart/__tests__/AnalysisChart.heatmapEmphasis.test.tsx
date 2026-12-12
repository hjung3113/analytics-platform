import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisChart, type HeatmapSpec } from '../AnalysisChart';

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (el: HTMLElement | null, theme?: string | object | null) =>
      actual.init(el, theme, { renderer: 'svg', width: 640, height: 320 }),
  };
});
echarts.use(SVGRenderer);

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
