import { useEffect } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount } from './test-support';
import type { ChartSpec } from '../AnalysisChart';
import type { EChartProps } from '../EChart';

const setOption = vi.fn();
vi.mock('../EChartImpl', () => ({ default: MockPlot }));
function MockPlot(props: EChartProps) {
  useEffect(() => { setOption(props.option, { notMerge: true }); }, [props.option]);
  return <div role="img" aria-label={props.ariaLabel} />;
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it.each<{ kind: ChartSpec['kind']; spec: ChartSpec; changed: ChartSpec }>([
  {
    kind: 'heatmap',
    spec: { kind: 'heatmap', xLabels: ['A'], yLabels: ['B'], cells: [{ x: 'A', y: 'B', value: 1 }] },
    changed: { kind: 'heatmap', xLabels: ['A'], yLabels: ['B'], cells: [{ x: 'A', y: 'B', value: 2 }] },
  },
  {
    kind: 'donut',
    spec: { kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] },
    changed: { kind: 'donut', slices: [{ id: 'a', label: 'A', value: 2 }] },
  },
  {
    kind: 'scatter',
    spec: { kind: 'scatter', points: [{ id: 'a', x: 1, y: 2 }], xLabel: 'X', yLabel: 'Y', xUnit: 's' },
    changed: { kind: 'scatter', points: [{ id: 'a', x: 1, y: 3 }], xLabel: 'X', yLabel: 'Y', xUnit: 's' },
  },
  {
    kind: 'boxPlot',
    spec: { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 } }] },
    changed: { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 6 } }] },
  },
  {
    kind: 'pareto',
    spec: { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 1 }] },
    changed: { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 2 }] },
  },
])('preserves $kind option on unrelated renders and equal data, and updates on changed data', async ({ spec, changed }) => {
  const view = mount(spec);
  await screen.findByRole('img');
  // The plot's DOM can commit before its passive effect runs (slow CI): wait for the first setOption itself.
  await waitFor(() => expect(setOption).toHaveBeenCalled());
  const calls = setOption.mock.calls.length;
  view.update(spec);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(setOption).toHaveBeenCalledTimes(calls);
  // An equal inline spec is the same drawing (#4426); changed data is a new one.
  view.update({ ...spec });
  expect(setOption).toHaveBeenCalledTimes(calls);
  view.update(changed);
  expect(setOption).toHaveBeenCalledTimes(calls + 1);
});
