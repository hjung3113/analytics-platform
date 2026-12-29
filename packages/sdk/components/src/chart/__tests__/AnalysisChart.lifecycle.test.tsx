import { mount as mountChart } from './test-support';
import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EChartProps } from '../EChart';

let props: EChartProps;
let armed = false;
let rect = { width: 600, height: 240 };
let currentOption: EChartProps['option'] | undefined;
let resize: ResizeObserverCallback;
const handlers = new Map<string, (params: unknown) => void>();
const emit = (name: string, params: unknown) => handlers.get(name)?.(params);
const selected = (indices: number[]) => emit('brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: indices }] }] });
const instance = {
  isDisposed: () => false,
  dispose: () => handlers.clear(),
  resize: vi.fn(),
  getWidth: () => 400,
  getHeight: () => 240,
  on: (name: string, handler: (params: unknown) => void) => handlers.set(name, handler),
  off: (name: string) => handlers.delete(name),
  getModel: () => ({ getComponent: () => ({ coordinateSystem: { getRect: () => rect } }) }),
  setOption: (option: EChartProps['option'], options?: { lazyUpdate?: boolean }) => {
    if (options?.lazyUpdate) return;
    // Model replacement resets ECharts' brush cursor, then finishes layout.
    currentOption = option;
    armed = false;
    emit('finished', {});
  },
  dispatchAction: vi.fn((action: { type: string; key?: string; brushOption?: { brushType: string | false } }, options?: { silent?: boolean }) => {
    if (action.type === 'takeGlobalCursor') {
      armed = action.key === 'brush' && action.brushOption?.brushType === 'rect';
      if (!options?.silent) {
        emit('globalcursortaken', action);
        selected([]);
      }
    }
  }),
};
vi.mock('echarts/core', () => ({ init: () => instance, use: vi.fn(), registerAction: vi.fn(), registerProcessor: vi.fn(), PRIORITY: { PROCESSOR: { FILTER: 1000 } } }));
const { default: EChartImpl } = await vi.importActual<typeof import('../EChartImpl')>('../EChartImpl');
vi.mock('../EChartImpl', () => ({
  default: function ObservedEChartImpl(next: EChartProps) {
    useLayoutEffect(() => { props = next; }, [next]);
    return <EChartImpl {...next} />;
  },
}));
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); armed = false; currentOption = undefined; rect = { width: 600, height: 240 }; });
const cellSize = () => (currentOption as { series: { symbolSize: number[] }[] } | undefined)?.series[0]?.symbolSize;
const fittedCellSize = [292, 112];
// Suspense can reveal the image before ECharts applies its first option and binds the Brush events.
const waitForBrushReady = (expectedCellSize?: number[]) => waitFor(() => {
  expect(screen.getByRole('img')).toBeInTheDocument();
  expect(handlers.has('globalcursortaken')).toBe(true);
  if (expectedCellSize) expect(cellSize()).toEqual(expectedCellSize);
});
const waitForHeatmap = () => waitForBrushReady(fittedCellSize);

const mount = () => mountChart({ kind: 'heatmap', xLabels: ['09', '10'], yLabels: ['A', 'B'], cells: [{ x: '09', y: 'A', value: 1 }, { x: '10', y: 'B', value: 2 }] }, false, true, false, false);
it('keeps rectangle mode across empty activation events, option replacement and repeated drags', async () => {
  mount(); await waitForHeatmap();
  act(() => instance.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect' } }));
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'true');
  const before = props.option;
  act(() => selected([]));
  expect(props.option).toBe(before);
  expect(armed).toBe(true);
  act(() => selected([0]));
  act(() => emit('brushEnd', {}));
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('1칸 선택');
  expect(armed).toBe(true);
  const after = props.option;
  act(() => selected([0]));
  expect(props.option).toBe(after);
  expect(armed).toBe(true);
  act(() => selected([0, 1]));
  act(() => emit('brushEnd', {}));
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('2칸 선택');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(armed).toBe(true);
  act(() => instance.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: false } }));
  expect(armed).toBe(false);
});
it('sizes cells from the laid-out grid and recomputes after resize', async () => {
  mount(); await waitForHeatmap();
  act(() => {
    rect = { width: 300, height: 120 };
    resize([{ contentRect: new DOMRect(0, 0, 320, 160) } as ResizeObserverEntry], {} as ResizeObserver);
  });
  await waitFor(() => expect(cellSize()).toEqual([142, 52]));
});

it('keeps the option unchanged during a drag and commits only the final selection on brushEnd', async () => {
  mount(); await waitForHeatmap();
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const before = props.option;
  for (const indices of [[0], [1], [0, 1]]) {
    act(() => selected(indices));
    expect(summary).toHaveTextContent('선택 없음');
    expect(props.option).toBe(before);
  }
  act(() => emit('brushEnd', {}));
  expect(summary).toHaveTextContent('2칸 선택');
  const committed = props.option;
  act(() => selected([1, 0]));
  expect(props.option).toBe(committed);
  act(() => emit('brushEnd', {}));
  expect(props.option).toBe(committed);
});

const mountScatter = () => mountChart({ kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', group: 'A', x: 1, y: 2 }, { id: 'null', group: 'A', x: null, y: 4 }, { id: 'b', group: 'B', x: 3, y: 4 }] }, false, true, false, false);
it('restores scatter rectangle cursor after lazy readiness, replacement and repeated grouped drags', async () => {
  mountScatter(); await waitForBrushReady();
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const before = props.option;
  expect(armed).toBe(true);
  act(() => selected([0]));
  expect(props.option).toBe(before);
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('선택 없음');
  act(() => emit('brushEnd', {}));
  expect(armed).toBe(true);
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('a · 1개 선택');
  const committed = props.option;
  expect(armed).toBe(true);
  act(() => emit('brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0] }, { seriesIndex: 1, dataIndex: [0] }] }] }));
  expect(props.option).toBe(committed);
  act(() => emit('brushEnd', {}));
  expect(armed).toBe(true);
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('2개 선택');
  const final = props.option;
  expect(armed).toBe(true);
  act(() => emit('brushselected', { batch: [{ selected: [{ seriesIndex: 1, dataIndex: [0] }, { seriesIndex: 0, dataIndex: [0] }] }] }));
  act(() => emit('brushEnd', {}));
  expect(props.option).toBe(final);
  act(() => instance.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: false } }));
  expect(armed).toBe(false);
});
it('an outside cursor grab presses the Brush button and rectangle mode survives an option replacement (#3630)', async () => {
  const view = mount(); await waitForHeatmap();
  const button = () => screen.getByRole('button', { name: '구간 선택' });
  expect(button()).toHaveAttribute('aria-pressed', 'false');
  const before = props.option;
  act(() => instance.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect' } }));
  await waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'true'));
  view.update({ kind: 'heatmap', xLabels: ['09', '10', '11'], yLabels: ['A', 'B'], cells: [{ x: '09', y: 'A', value: 1 }, { x: '11', y: 'B', value: 3 }] });
  await waitFor(() => expect(props.option).not.toBe(before));
  // The replacement resets the engine's cursor; the chart puts the rectangle mode back.
  await waitFor(() => expect(armed).toBe(true));
  expect(button()).toHaveAttribute('aria-pressed', 'true');
  // The chart's own silent dispatch emits nothing, so the handler does not run for it.
  fireEvent.click(button());
  expect(button()).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(button());
  expect(button()).toHaveAttribute('aria-pressed', 'true');
});
