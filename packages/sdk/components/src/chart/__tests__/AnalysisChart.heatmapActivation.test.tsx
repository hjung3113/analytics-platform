import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { mount } from './test-support';
import { I18nProvider } from '@ap/kernel';
import { PanelPreviewContext } from '../../workspace/panelPreview';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import type { EChartProps } from '../EChart';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" />; } }));
afterEach(cleanup);
const heat: HeatmapSpec = { kind: 'heatmap', xLabels: ['X', 'empty'], yLabels: ['Y'], cells: [{ x: 'X', y: 'Y', value: 0, status: { tone: 'danger', label: 'High' } }] };
const gesture = (name: 'click' | 'dblclick', params = { componentType: 'series', seriesIndex: 0, dataIndex: 0 }) => act(() => plot.onEvents?.[name]?.(params, {} as never));

it('draws the selected heatmap outline as a pixel rectangle above the status rings', async () => {
  mount(heat);
  await screen.findByRole('img');
  gesture('click');
  type Ring = { id: string; type: string; z: number; silent: boolean; renderItem: (params: unknown, api: {
    value: (dimension: number) => number; coord: () => number[]; size: () => number[];
  }) => unknown };
  const series = (plot.option as { series: Ring[] }).series;
  const ring = series.find(item => item.id === '__selectionOutline');
  expect(ring).toMatchObject({ type: 'custom', silent: true });
  expect(ring!.z).toBeGreaterThan(series.find(item => item.id === '__statusOutline')!.z);
  expect(ring!.renderItem({ coordSys: { type: 'cartesian2d', x: 0, y: 0, width: 204, height: 102 } }, {
    value: () => 0, coord: () => [51, 51], size: () => [102, 102],
  })).toMatchObject({
    type: 'rect', style: { fill: 'none', lineWidth: 1.5 },
  });
});

it('activates on click while keeping selection and Details separate', async () => {
  const onActivate = vi.fn(); const onCellClick = vi.fn();
  mount({ ...heat, cellActivation: { on: 'click', onActivate }, onCellClick });
  await screen.findByRole('img'); gesture('click');
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('X', 'Y');
  const selection = screen.getByRole('region', { name: '선택 요약' });
  expect(selection).toHaveTextContent('1칸 선택'); expect(onCellClick).not.toHaveBeenCalled();
  fireEvent.click(within(selection).getByRole('button', { name: '상세' }));
  expect(onCellClick).toHaveBeenCalledExactlyOnceWith('X', 'Y'); expect(onActivate).toHaveBeenCalledTimes(1);
});
it('selects on single click and activates only on double click', async () => {
  const onActivate = vi.fn(); mount({ ...heat, cellActivation: { on: 'dblclick', onActivate } });
  await screen.findByRole('img'); gesture('click');
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('1칸 선택');
  expect(onActivate).not.toHaveBeenCalled(); gesture('dblclick');
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('X', 'Y');
});
it('registers a double-click listener only for a heatmap that opts into it', async () => {
  mount(heat); await screen.findByRole('img'); expect(Object.keys(plot.onEvents ?? {})).not.toContain('dblclick'); cleanup();
  mount({ ...heat, cellActivation: { on: 'click', onActivate: vi.fn() } }); await screen.findByRole('img'); expect(Object.keys(plot.onEvents ?? {})).not.toContain('dblclick'); cleanup();
  mount({ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] }); await screen.findByRole('img'); expect(Object.keys(plot.onEvents ?? {})).not.toContain('dblclick'); cleanup();
  mount({ ...heat, cellActivation: { on: 'dblclick', onActivate: vi.fn() } }); await screen.findByRole('img'); expect(Object.keys(plot.onEvents ?? {})).toContain('dblclick');
});
it('keeps Details-only behavior without cellActivation', async () => {
  const onCellClick = vi.fn(); mount({ ...heat, onCellClick }); await screen.findByRole('img');
  gesture('click'); gesture('dblclick'); expect(onCellClick).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '선택 지점 실행' })).toBeNull();
});
it.each(['click', 'dblclick'] as const)('ignores empty coordinates and silent status series for %s', async on => {
  const onActivate = vi.fn(); mount({ ...heat, cellActivation: { on, onActivate } }); await screen.findByRole('img');
  gesture(on, { componentType: 'grid', seriesIndex: 0, dataIndex: 0 });
  gesture(on, { componentType: 'series', seriesIndex: 0, dataIndex: 20 });
  gesture(on, { componentType: 'series', seriesIndex: 1, dataIndex: 0 });
  gesture(on, { componentType: 'series', seriesIndex: 2, dataIndex: 0 });
  expect(onActivate).not.toHaveBeenCalled();
});
it.each(['click', 'dblclick'] as const)('activates a table-selected cell with Enter for %s', async on => {
  const user = userEvent.setup(); const onActivate = vi.fn();
  mount({ ...heat, cellActivation: { on, onActivate } }); await screen.findByRole('img');
  const activate = screen.getByRole('button', { name: '선택 지점 실행' }); expect(activate).toBeDisabled();
  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.tab(); expect(screen.getByRole('checkbox')).toHaveFocus(); await user.keyboard(' ');
  expect(activate).toBeEnabled(); activate.focus(); await user.keyboard('{Enter}');
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('X', 'Y');
});
it('does not activate while rectangle selection is enabled', async () => {
  const onActivate = vi.fn(); mount({ ...heat, cellActivation: { on: 'click', onActivate } }); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' })); gesture('click');
  expect(onActivate).not.toHaveBeenCalled(); expect(screen.getByRole('button', { name: '선택 지점 실행' })).toBeDisabled();
});

const heatWithInactiveCell: HeatmapSpec = {
  ...heat,
  cells: [{ x: 'empty', y: 'Y', value: null, actionable: false }, { ...heat.cells[0]!, actionable: true }],
};

it('keeps an unshareable heatmap cell selectable by a local chart', async () => {
  mount({ ...heatWithInactiveCell, cells: heatWithInactiveCell.cells.map(cell => ({ ...cell, markSelectable: false })) });
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const checkbox = within(screen.getByRole('row', { name: /empty/ })).getByRole('checkbox');
  fireEvent.click(checkbox);
  expect(checkbox).toBeChecked();
});

it.each(['click', 'dblclick'] as const)('skips a non-actionable cell and activates its sibling on canvas %s', async on => {
  const onActivate = vi.fn();
  mount({ ...heatWithInactiveCell, cellActivation: { on, onActivate } });
  await screen.findByRole('img');
  gesture(on);
  expect(onActivate).not.toHaveBeenCalled();
  gesture(on, { componentType: 'series', seriesIndex: 0, dataIndex: 1 });
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('X', 'Y');
});

it('omits Details for a non-actionable cell selected in the table', async () => {
  mount({ ...heatWithInactiveCell, onCellClick: vi.fn() });
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const row = screen.getByRole('row', { name: /empty/ });
  const checkbox = within(row).getByRole('checkbox');
  fireEvent.click(checkbox);
  expect(checkbox).toBeChecked();
  expect(within(row).queryByRole('button', { name: '상세' })).toBeNull();
  expect(within(screen.getByRole('region', { name: '선택 요약' })).queryByRole('button', { name: '상세' })).toBeNull();
});

it('disables keyboard execution after selecting a non-actionable cell in the table', async () => {
  mount({ ...heatWithInactiveCell, cellActivation: { on: 'click', onActivate: vi.fn() } });
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  fireEvent.click(within(screen.getByRole('row', { name: /empty/ })).getByRole('checkbox'));
  expect(screen.getByRole('button', { name: '선택 지점 실행' })).toBeDisabled();
});

it('hides the selection summary, play and details controls in a heatmap preview', async () => {
  render(<I18nProvider><PanelPreviewContext.Provider value>
    <AnalysisChart chartId="preview" title="Preview" unit="s" spec={{ ...heat, selectedCell: { x: 'X', y: 'Y' },
      cellActivation: { on: 'click', onActivate: vi.fn() }, onCellClick: vi.fn() }} />
  </PanelPreviewContext.Provider></I18nProvider>);
  await screen.findByRole('img');
  expect.soft(screen.queryByRole('region', { name: '선택 요약' })).toBeNull();
  expect.soft(screen.queryByRole('button', { name: '선택 지점 실행' })).toBeNull();
  expect(screen.queryByRole('button', { name: '상세' })).toBeNull();
});
