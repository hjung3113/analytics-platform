import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { StatusBadge } from '@ap/ui';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import type { EChartProps } from '../EChart';
import { downloadChartCsv } from '../analysisChartCsv';
import { itemAt } from '../../itemAt';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
vi.mock('../analysisChartCsv', () => ({ downloadChartCsv: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
const heat: HeatmapSpec = { kind: 'heatmap', xLabels: ['A', 'B'], yLabels: ['Row'], scale: { type: 'threshold', breaks: [10, 20], labels: ['Low', 'Medium', 'High'] }, cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: null }] };
function mount(spec: HeatmapSpec, chrome?: 'standard') {
  const wrap = (next: HeatmapSpec) => <I18nProvider><AnalysisChart chartId="heat" title="Heat" unit="s" spec={next} chrome={chrome} exportActions={{ exportAllowed: true }} /></I18nProvider>;
  const view = render(wrap(spec));
  return { ...view, update: (next: HeatmapSpec) => view.rerender(wrap(next)) };
}
type Datum = { itemStyle: { color: string }; label?: { show: boolean; color: string; formatter: () => string; rich?: unknown } };
const option = () => plot.option as { series: { id?: string; z?: number; data: Datum[] }[]; tooltip: { formatter: (params: { dataIndex: number }) => string } };

it('names held values in the legend, tooltip, accessible description and table', async () => {
  mount({ ...heat, nullLabel: '비교 보류' });
  await screen.findByRole('img');
  const region = await screen.findByRole('region', { name: 'Heat' });
  expect(within(region).getByText('비교 보류')).toBeVisible();
  expect(region).toHaveAccessibleDescription(/1칸 비교 보류/);
  expect(option().tooltip.formatter({ dataIndex: 1 })).toBe('B · Row: 비교 보류');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getByRole('cell', { name: '비교 보류' })).toBeVisible();
});

it('follows the controlled cell coordinates across updates and clears the border on null', async () => {
  const view = mount({ ...heat, selectedCell: { x: 'A', y: 'Row' } });
  await screen.findByRole('img');
  const missing = () => option().series.find(series => series.id === '__missingOutline')?.data;
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(missing()).toEqual([{ value: [1, 0, 0], stroke: readColorToken('chart-no-data-pattern') }]);
  view.update({ ...heat, selectedCell: { x: 'B', y: 'Row' } });
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(missing()).toEqual([{ value: [1, 0, 0], stroke: readColorToken('chart-no-data-pattern') }]);
  view.update({ ...heat, selectedCell: null });
  expect(selection()).toBeUndefined();
  expect(missing()).toEqual([{ value: [1, 0, 0], stroke: readColorToken('chart-no-data-pattern') }]);
});

it('uses the highlighted cell in the selection summary on initial render, update and clear', async () => {
  const spec = { ...heat, xLabels: ['008', '009'], yLabels: ['Step 20 / Seq 3'], cells: [
    { x: '008', y: 'Step 20 / Seq 3', value: 15 },
    { x: '009', y: 'Step 20 / Seq 3', value: 17 },
  ] };
  const selectedCell = { x: '008', y: 'Step 20 / Seq 3', label: 'Step 20 / Seq 3 · EQ008' };
  const view = mount({ ...spec, selectedCell });
  await screen.findByRole('img');
  const summary = screen.getByRole('region', { name: '선택 요약' });
  expect(summary).toHaveTextContent('Step 20 / Seq 3 · EQ008 · 1칸 선택');
  view.update({ ...spec, selectedCell: { x: '009', y: 'Step 20 / Seq 3' } });
  expect(summary).toHaveTextContent('Step 20 / Seq 3 · 009 · 1칸 선택');
  view.update({ ...spec, selectedCell: null });
  expect(summary).toHaveTextContent('선택 없음');
});

it('keeps controlled heatmap summary and actions on the controlled cell after a local selection', async () => {
  const user = userEvent.setup(); const activate = vi.fn(); const details = vi.fn();
  mount({ ...heat, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' }, cellActivation: { on: 'dblclick', onActivate: activate }, onCellClick: details });
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, {} as never));
  const selection = screen.getByRole('region', { name: '선택 요약' });
  expect(selection).toHaveTextContent('Controlled A · 1칸 선택');
  expect(selection).not.toHaveTextContent('B');

  const activateButton = screen.getByRole('button', { name: '선택 지점 실행' });
  activateButton.focus(); await user.keyboard('{Enter}');
  expect(activate).toHaveBeenCalledExactlyOnceWith('A', 'Row');
  await user.click(within(selection).getByRole('button', { name: '상세' }));
  expect(details).toHaveBeenCalledExactlyOnceWith('A', 'Row');
});

it('treats controlled null as no heatmap selection and disables cell actions despite a local selection', async () => {
  const user = userEvent.setup(); const activate = vi.fn(); const details = vi.fn();
  mount({ ...heat, selectedCell: null, cellActivation: { on: 'dblclick', onActivate: activate }, onCellClick: details });
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, {} as never));
  const selection = screen.getByRole('region', { name: '선택 요약' });
  expect(selection).toHaveTextContent('선택 없음');
  const activateButton = screen.getByRole('button', { name: '선택 지점 실행' });
  expect(activateButton).toBeDisabled();
  const detailsButton = within(selection).getByRole('button', { name: '상세' });
  expect(detailsButton).toBeDisabled();
  await user.click(activateButton); await user.click(detailsButton);
  expect(activate).not.toHaveBeenCalled(); expect(details).not.toHaveBeenCalled();
});

it.each([null, { x: 'B', y: 'Row', label: 'Controlled B' }])('activates the heatmap cell checked with Space ahead of controlled selection %j', async selectedCell => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  mount({ ...heat, selectedCell, cellActivation: { on: 'click', onActivate } });
  await screen.findByRole('img');
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });
  const fallback = selectedCell ? 'Controlled B · 미측정 · 1칸 선택' : '선택 없음';
  expect(summary).toHaveTextContent(fallback);

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  const checkbox = screen.getByRole('checkbox', { name: '선택 Row · A' });
  checkbox.focus();
  await user.keyboard(' ');
  expect(checkbox).toBeChecked();
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
  expect(activate).toBeEnabled();
  expect(onActivate).not.toHaveBeenCalled();
  await user.click(activate);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');

  await user.click(checkbox);
  expect(summary).toHaveTextContent(fallback);
});

it('rejects a held cell or multiple checked cells as the controlled heatmap action target', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  mount({ ...heat, xLabels: [...heat.xLabels, 'C'], cells: [...heat.cells, { x: 'C', y: 'Row', value: 17 }],
    nullLabel: '보류', selectedCell: null, cellActivation: { on: 'click', onActivate } });
  await screen.findByRole('img');
  await user.click(screen.getByRole('button', { name: '표로 보기' }));

  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });
  const valuedA = screen.getByRole('checkbox', { name: '선택 Row · A' });
  const valuedC = screen.getByRole('checkbox', { name: '선택 Row · C' });
  const heldB = screen.getByRole('checkbox', { name: '선택 Row · B · 보류' });
  await user.click(valuedA);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
  await user.click(activate);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');

  await user.click(valuedC);
  expect(summary).toHaveTextContent('선택 없음');
  expect(activate).toBeDisabled();

  await user.click(heldB);
  await user.click(valuedA);
  await user.click(valuedC);
  expect(heldB).toBeChecked();
  expect(summary).toHaveTextContent('선택 없음');
  expect(activate).toBeDisabled();
});

it.each(['plot click', 'Brush completion'] as const)('restores controlled heatmap actions after %s with a valued row still checked', async gesture => {
  const user = userEvent.setup();
  mount({ ...heat, nullLabel: '보류', selectedCell: null, cellActivation: { on: 'dblclick', onActivate: vi.fn() } });
  await screen.findByRole('img');
  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  const valued = screen.getByRole('checkbox', { name: '선택 Row · A' });
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });
  await user.click(valued);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
  expect(activate).toBeEnabled();

  if (gesture === 'plot click') {
    const held = screen.getByRole('checkbox', { name: '선택 Row · B · 보류' });
    await user.click(held);
    expect(held).toBeChecked();
    act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 1 }, {} as never));
    expect(held).not.toBeChecked();
  } else {
    const brush = screen.getByRole('button', { name: '구간 선택' });
    await user.click(brush);
    act(() => plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0] }] }] }, {} as never));
    act(() => plot.onEvents?.brushEnd?.({}, {} as never));
    await user.click(brush);
  }

  expect(valued).toBeChecked();
  expect(summary).toHaveTextContent('선택 없음');
  expect(activate).toBeDisabled();
});

it('activates a clicked canvas cell once while the heatmap table is open', async () => {
  const onActivate = vi.fn();
  mount({ ...heat, selectedCell: null, cellActivation: { on: 'click', onActivate } });
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('선택 없음');
});

it('default heatmap preserves numeric values across rendering, events, tooltip, table and CSV', async () => {
  const view = mount(heat); await screen.findByRole('img');
  expect(option().tooltip.formatter({ dataIndex: 0 })).toBe('A · Row: 15 s');
  expect(option().series[0]?.data.map(d => d.itemStyle.color)).toEqual([readColorToken('chart-status-warn'), readColorToken('chart-no-data')]);
  act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never));
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
  fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
  const baseline = { html: view.container.innerHTML.replace(/_r_[^_]+_/g, '_id_'), option: JSON.parse(JSON.stringify(plot.option)), events: Object.keys(plot.onEvents ?? {}), csv: vi.mocked(downloadChartCsv).mock.calls[0]?.slice(1) };
  expect(baseline).toMatchSnapshot();
  view.update({ ...heat, cells: heat.cells.map(c => ({ ...c, category: 'ignored-without-categories' })) });
  expect(view.container.innerHTML.replace(/_r_[^_]+_/g, '_id_')).toBe(baseline.html);
  expect(JSON.parse(JSON.stringify(plot.option))).toEqual(baseline.option);
});

const categories: NonNullable<HeatmapSpec['categories']> = [
  { id: 'ok', label: { ko: '정상', en: 'Normal' }, tone: 'success' },
  { id: 'over', label: { ko: '초과', en: 'Over' }, tone: 'danger' },
];
it.each([undefined, 'standard'] as const)('uses category fills and legend with %s chrome; carries labels to tooltip, table, CSV and accessible selection', async chrome => {
  const status = { tone: 'warning' as const, label: 'Check', reason: 'Review' };
  mount({ ...heat, categories, cells: [{ ...itemAt(heat.cells, 0), category: 'ok', status }, { ...itemAt(heat.cells, 1), category: 'over' }] }, chrome);
  await screen.findByRole('img');
  expect(option().series[0]?.data.map(d => d.itemStyle.color)).toEqual([readColorToken('accent-success-soft'), readColorToken('accent-danger-soft')]);
  expect(screen.getByText('정상')).toBeVisible(); expect(screen.getByText('초과')).toBeVisible();
  expect(screen.queryByText('Medium')).toBeNull(); expect(screen.queryByText('Low')).toBeNull();
  expect(option().series.some(s => s.z === 4)).toBe(true);
  expect(itemAt(itemAt(option().series, 0)?.data, 0).label?.formatter()).toContain('15');
  expect(itemAt(itemAt(option().series, 0)?.data, 0).label?.formatter()).toContain('◆');
  expect(option().tooltip.formatter({ dataIndex: 0 })).toBe('A · Row: 15 s · 정상 · ◆ Check · Review');
  expect(option().tooltip.formatter({ dataIndex: 1 })).toBe('B · Row: 미측정 · 초과');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getAllByRole('columnheader').map(c => c.textContent)).toEqual(['x', 'y', '값 (s)', '범주', '상태', '선택']);
  fireEvent.click(screen.getByRole('checkbox', { name: '선택 Row · A · 정상' }));
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('Row · A · 정상');
  fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
  fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
  expect(downloadChartCsv).toHaveBeenCalledWith(expect.anything(), ['x', 'y', '값 (s)', '범주', '상태', '사유'], [['A', 'Row', 15, '정상', 'Check', 'Review'], ['B', 'Row', '미측정', '초과', '', '']]);
});

it('uses translated category labels and treats missing or unknown category ids as unknown, preserving values', async () => {
  vi.stubGlobal('localStorage', { getItem: () => 'en', setItem: () => undefined });
  mount({ ...heat, categories, cells: [{ ...itemAt(heat.cells, 0), category: 'missing' }, itemAt(heat.cells, 1)] });
  await screen.findByRole('img');
  expect(screen.getByText('Normal')).toBeVisible();
  expect(option().series[0]?.data.map(d => d.itemStyle.color)).toEqual([readColorToken('chart-no-data'), readColorToken('chart-no-data')]);
  expect(option().tooltip.formatter({ dataIndex: 0 })).toBe('A · Row: 15 s · Unknown');
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  expect(screen.getByRole('checkbox', { name: 'Select Row · A · Unknown' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect(downloadChartCsv).toHaveBeenCalledWith(expect.anything(), ['x', 'y', 'Value (s)', 'Category'], [['A', 'Row', 15, 'Unknown'], ['B', 'Row', 'Not measured', 'Unknown']]);
});

it.each([
  ['success', 'accent-success-soft', 'text-text-success-label'],
  ['warning', 'accent-warn-soft', 'text-text-warning-label'],
  ['danger', 'accent-danger-soft', 'text-text-danger-label'],
  ['neutral', 'accent-neutral-soft', 'text-text-secondary'],
  ['info', 'accent-info-soft', 'text-text-info-label'],
] as const)('uses existing paired tokens with at least 4.5:1 value text contrast for %s', async (tone, fill, text) => {
  mount({ ...heat, categories: [{ id: 'c', label: { ko: '범주', en: 'Category' }, tone }], cells: [{ ...itemAt(heat.cells, 0), category: 'c' }] });
  await screen.findByRole('img');
  const cell = itemAt(itemAt(option().series, 0)?.data, 0);
  expect(cell?.itemStyle.color).toBe(readColorToken(fill));
  expect(cell?.label).toMatchObject({ show: true, color: readColorToken(text.slice('text-'.length) as Parameters<typeof readColorToken>[0]) });
  expect(cell?.label?.formatter()).toBe('15');
  render(<StatusBadge tone={tone}>Badge pair</StatusBadge>);
  expect(screen.getByText('Badge pair')).toHaveClass(`bg-${fill}`, text);
  const luminance = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * itemAt([0.2126, 0.7152, 0.0722], i), 0);
  const a = luminance(cell?.itemStyle.color); const b = luminance(cell?.label!.color);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
});

it('moves the heatmap outline, summary and action target together when picking a cell in the table', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const twoValued: HeatmapSpec = {
    ...heat,
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'click', onActivate },
  };
  mount(twoValued);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });

  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));

  expect(summary).toHaveTextContent('Row · B · 1칸 선택');
  expect(selection()).toEqual([[1, 0, 0]]);
  await user.click(activate);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('B', 'Row');
});

it.each(['canvas click', 'Brush completion'] as const)('returns outline, summary and action target to the controlled cell after %s', async gesture => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const threeValued: HeatmapSpec = {
    ...heat,
    xLabels: ['A', 'B', 'C'],
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }, { x: 'C', y: 'Row', value: 30 }],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'dblclick', onActivate },
  };
  mount(threeValued);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');

  if (gesture === 'canvas click') {
    act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 2 }, {} as never));
  } else {
    const brush = screen.getByRole('button', { name: '구간 선택' });
    await user.click(brush);
    act(() => plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex: [2] }] }] }, {} as never));
    act(() => plot.onEvents?.brushEnd?.({}, {} as never));
    await user.click(brush);
  }

  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
  await user.click(activate);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');
});

it('keeps table pick across same-coordinate selectedCell re-renders and resets when coordinates change or clear to null', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const baseSpec: HeatmapSpec = {
    ...heat,
    xLabels: ['A', 'B', 'C'],
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }, { x: 'C', y: 'Row', value: 30 }],
    selectedCell: { x: 'A', y: 'Row', label: 'Controlled A1' },
    cellActivation: { on: 'click', onActivate },
  };
  const view = mount(baseSpec);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');

  // Re-render with a fresh object having the same x/y coordinates: table pick stays active.
  view.update({ ...baseSpec, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A2' } });
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');

  // Re-render with new x/y coordinates: controlled cell C applies and stale checkbox is cleared.
  view.update({ ...baseSpec, selectedCell: { x: 'C', y: 'Row', label: 'Controlled C' } });
  expect(selection()).toEqual([[2, 0, 0]]);
  expect(summary).toHaveTextContent('Controlled C · 1칸 선택');
  expect(screen.getByRole('checkbox', { name: '선택 Row · B' })).not.toBeChecked();
  await user.click(activate);
  expect(onActivate).toHaveBeenLastCalledWith('C', 'Row');

  // Next table pick works cleanly, then controlled null clears selection.
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · A' }));
  expect(selection()).toEqual([[0, 0, 0]]);
  view.update({ ...baseSpec, selectedCell: null });
  expect(selection()).toBeUndefined();
  expect(summary).toHaveTextContent('선택 없음');
  expect(activate).toBeDisabled();
});

it('falls back to controlled cell when the table-picked cell disappears from new data', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const fullSpec: HeatmapSpec = {
    ...heat,
    xLabels: ['A', 'B', 'C'],
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }, { x: 'C', y: 'Row', value: 30 }],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'click', onActivate },
  };
  const view = mount(fullSpec);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));
  expect(selection()).toEqual([[1, 0, 0]]);

  // Updating B's value keeps B selected.
  view.update({ ...fullSpec, cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 25 }, { x: 'C', y: 'Row', value: 30 }] });
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');

  // Removing B from data restores controlled cell A.
  view.update({ ...fullSpec, xLabels: ['A', 'C'], cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'C', y: 'Row', value: 30 }] });
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
  await user.click(activate);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');

  // Re-adding B later keeps controlled A selected.
  view.update(fullSpec);
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');

  // If multiple rows [B, C] were checked in the table (controlled A active) and C disappears, controlled A stays selected.
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · C' }));
  expect(selection()).toEqual([[0, 0, 0]]);
  view.update({ ...fullSpec, xLabels: ['A', 'B'], cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }] });
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
});

it.each([
  ['uncheck', null, undefined, '선택 없음'],
  ['uncheck', { x: 'A', y: 'Row', label: 'Controlled A' }, [[0, 0, 0]], 'Controlled A · 1칸 선택'],
  ['reset', null, undefined, '선택 없음'],
  ['reset', { x: 'A', y: 'Row', label: 'Controlled A' }, [[0, 0, 0]], 'Controlled A · 1칸 선택'],
] as const)('clearing table selection via %s restores controlled state %j', async (method, selectedCell, expectedOutline, expectedSummary) => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const spec: HeatmapSpec = {
    ...heat,
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }],
    selectedCell,
    cellActivation: { on: 'click', onActivate },
  };
  mount(spec);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  const checkboxB = screen.getByRole('checkbox', { name: '선택 Row · B' });
  await user.click(checkboxB);
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');

  if (method === 'uncheck') await user.click(checkboxB);
  else await user.click(screen.getByRole('button', { name: '초기화' }));

  expect(checkboxB).not.toBeChecked();
  expect(selection()).toEqual(expectedOutline);
  expect(summary).toHaveTextContent(expectedSummary);
  if (selectedCell === null) {
    expect(activate).toBeDisabled();
  } else {
    expect(activate).toBeEnabled();
    await user.click(activate);
    expect(onActivate).toHaveBeenCalledExactlyOnceWith('A', 'Row');
  }
});

it('keeps a canvas-clicked cell checked in the table view when selectedCell updates to that cell', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const baseSpec: HeatmapSpec = {
    ...heat,
    xLabels: ['A', 'B', 'C'],
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: 22 }, { x: 'C', y: 'Row', value: 30 }],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'click', onActivate },
  };
  const view = mount(baseSpec);
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });

  act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 2 }, {} as never));
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('C', 'Row');

  view.update({ ...baseSpec, selectedCell: { x: 'C', y: 'Row' } });
  expect(selection()).toEqual([[2, 0, 0]]);
  expect(summary).toHaveTextContent('Row · C · 1칸 선택');

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('checkbox', { name: '선택 Row · C' })).toBeChecked();
});

it('keeps a table-picked cell through numeric-to-null-to-numeric refreshes and derives execute availability from the current cell', async () => {
  const user = userEvent.setup();
  const onActivate = vi.fn();
  const onCellClick = vi.fn();
  const makeSpec = (bCell: HeatmapSpec['cells'][number]): HeatmapSpec => ({
    ...heat,
    nullLabel: '보류',
    cells: [{ x: 'A', y: 'Row', value: 15 }, bCell],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'click', onActivate },
    onCellClick,
  });
  const view = mount(makeSpec({ x: 'B', y: 'Row', value: 22 }));
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });
  const activate = within(summary).getByRole('button', { name: '선택 지점 실행' });
  const details = within(summary).getByRole('button', { name: '상세' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B' }));
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');
  expect(activate).toBeEnabled();
  await user.click(activate);
  expect(onActivate).toHaveBeenLastCalledWith('B', 'Row');

  // Numeric -> null: B stays checked, outlined, summarized and targeted; execute follows current cell (enabled when actionable).
  view.update(makeSpec({ x: 'B', y: 'Row', value: null }));
  expect(screen.getByRole('checkbox', { name: '선택 Row · B · 보류' })).toBeChecked();
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 보류 · 1칸 선택');
  expect(activate).toBeEnabled();
  expect(details).toBeEnabled();
  await user.click(activate);
  expect(onActivate).toHaveBeenLastCalledWith('B', 'Row');
  await user.click(details);
  expect(onCellClick).toHaveBeenLastCalledWith('B', 'Row');

  // Null with actionable: false disables execute and Details while keeping outline and summary on B.
  view.update(makeSpec({ x: 'B', y: 'Row', value: null, actionable: false }));
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 보류 · 1칸 선택');
  expect(activate).toBeDisabled();
  expect(details).toBeDisabled();

  // Null -> numeric: nothing moves; B stays active and execute returns.
  view.update(makeSpec({ x: 'B', y: 'Row', value: 30 }));
  expect(screen.getByRole('checkbox', { name: '선택 Row · B' })).toBeChecked();
  expect(selection()).toEqual([[1, 0, 0]]);
  expect(summary).toHaveTextContent('Row · B · 1칸 선택');
  expect(activate).toBeEnabled();
  await user.click(activate);
  expect(onActivate).toHaveBeenLastCalledWith('B', 'Row');
});

it('keeps the controlled cell when an initially checked unknown cell later receives a numeric value', async () => {
  const user = userEvent.setup();
  const makeSpec = (bValue: number | null): HeatmapSpec => ({
    ...heat,
    nullLabel: '보류',
    cells: [{ x: 'A', y: 'Row', value: 15 }, { x: 'B', y: 'Row', value: bValue }],
    selectedCell: { x: 'A', y: 'Row' },
    cellActivation: { on: 'click', onActivate: vi.fn() },
  });
  const view = mount(makeSpec(null));
  await screen.findByRole('img');
  const selection = () => option().series.find(series => series.id === '__selectionOutline')?.data;
  const summary = screen.getByRole('region', { name: '선택 요약' });

  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.click(screen.getByRole('checkbox', { name: '선택 Row · B · 보류' }));
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');

  view.update(makeSpec(22));
  expect(selection()).toEqual([[0, 0, 0]]);
  expect(summary).toHaveTextContent('Row · A · 1칸 선택');
});
