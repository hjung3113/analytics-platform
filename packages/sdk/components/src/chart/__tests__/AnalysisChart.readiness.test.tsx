import { mount as mountChart } from './test-support';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type ChartSpec } from '../AnalysisChart';
import type { ECharts } from 'echarts/core';
import type { EChartProps } from '../EChart';

const mount = (spec: ChartSpec, canExport = false, hasRoute = true) => mountChart(spec, canExport, hasRoute, false);
await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
const { default: EChartImpl } = await vi.importActual<typeof import('../EChartImpl')>('../EChartImpl');
let ready = true;
let replacementDispatch: ECharts['dispatchAction'] | undefined;
// Defer mounting the real renderer independently for each replacement.
vi.mock('../EChartImpl', () => ({
  default: (props: EChartProps) => ready
    ? <EChartImpl {...props} onReady={instance => {
      if (replacementDispatch) instance.dispatchAction = replacementDispatch;
      props.onReady?.(instance);
    }} />
    : <div role="img" aria-label={props.ariaLabel} />,
}));
afterEach(() => { cleanup(); ready = true; replacementDispatch = undefined; vi.restoreAllMocks(); });

const scatter = { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', label: 'Alpha', x: 1, y: 2 }, { id: 'b', label: 'Beta', x: 3, y: 4 }] } satisfies ChartSpec;
const stats = { min: 1, q1: 2, median: 3, q3: 4, max: 5 };
const box = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Alpha', stats }, { id: 'b', label: 'Beta', stats }] } satisfies ChartSpec;
it.each(['empty', 'kind'] as const)('replays pre-enabled scatter drag on delayed readiness after a %s round trip', async roundTrip => {
  const view = mount(scatter); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  ready = false;
  view.update(roundTrip === 'empty' ? { ...scatter, points: [] } : box);
  view.update(scatter); await screen.findByRole('img');
  if (roundTrip === 'kind') fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'true');
  const dispatchAction = vi.fn();
  replacementDispatch = dispatchAction;
  ready = true;
  view.update(scatter);
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } }, { silent: true });
});
