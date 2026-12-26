import type { ComponentType } from 'react';
import { House } from 'lucide-react';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { mount, ChangeContext } from './test-support';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { AnalysisSectionContext } from '../../archetypes/AnalysisSectionContext';
import { AnalysisChart, type AnalysisChartProps, type ChartSpec } from '../AnalysisChart';
import { readColorToken, type ThemeColorToken } from '@ap/ui/theme';
import type { EChartProps } from '../EChart';
import { groupId, spaceId } from '@ap/contracts';
import { itemAt } from '../../itemAt';

await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
const { default: EChartImpl } = await vi.importActual<typeof import('../EChartImpl')>('../EChartImpl');
let plot: EChartProps;
let RealPlot: ComponentType<EChartProps> | undefined;
vi.mock('../EChartImpl', () => ({
  default: (props: EChartProps) => {
    plot = props;
    return RealPlot ? <RealPlot {...props} /> : <div role="img" aria-label={props.ariaLabel} />;
  },
}));
const heat: ChartSpec = { kind: 'heatmap', xLabels: ['09', '10'], yLabels: ['A', 'B'], cells: [{ x: '09', y: 'A', value: 0 }, { x: '10', y: 'A', value: null }] };
afterEach(() => { cleanup(); RealPlot = undefined; vi.restoreAllMocks(); });

it.each([
  { spec: { kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 5 }] }, numericColumns: 2 },
  { spec: { kind: 'topNBar', items: [{ id: 'a', label: 'Alpha', value: 5, colorToken: 'chart-blue' }] }, numericColumns: 1 },
] satisfies { spec: ChartSpec; numericColumns: number }[])('aligns the numeric columns of the $spec.kind data table', ({ spec, numericColumns }) => {
  mount(spec);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = within(screen.getByRole('table'));
  const [name, ...headers] = table.getAllByRole('columnheader').slice(0, -1);
  const [label, ...cells] = table.getAllByRole('cell').slice(0, -1);
  expect(name).not.toHaveClass('text-right');
  expect(label).not.toHaveClass('tabular-nums');
  expect(headers).toHaveLength(numericColumns);
  expect(cells).toHaveLength(numericColumns);
  for (const header of headers) expect(header).toHaveClass('text-right');
  for (const cell of cells) expect(cell).toHaveClass('text-right', 'tabular-nums');
});

it('renders the empty-content slot only when the chart is empty and retains the default without it', async () => {
  const empty: ChartSpec = { ...heat, cells: [] };
  const renderChart = (spec: ChartSpec, emptyContent?: React.ReactNode) => render(<I18nProvider>
    <AnalysisChart chartId="empty-slot" title="Chart" unit="ea" spec={spec} emptyContent={emptyContent} />
  </I18nProvider>);
  const { unmount } = renderChart(empty);
  expect(screen.getByText('데이터 없음')).toBeVisible();
  unmount();

  const emptyContent = <button type="button">Open filters</button>;
  const { unmount: unmountCustom } = renderChart(empty, emptyContent);
  expect(screen.getByRole('button', { name: 'Open filters' })).toBeVisible();
  expect(screen.queryByText('데이터 없음')).toBeNull();
  unmountCustom();

  renderChart(heat, emptyContent);
  expect(await screen.findByRole('img')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Open filters' })).toBeNull();
});

it('hides the legend and its caption when custom empty content replaces the plot', async () => {
  const spec: ChartSpec = {
    kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y',
    groups: [{ id: 'runs', label: 'Runs' }], points: [],
  };
  const chart = (next: ChartSpec, emptyContent?: React.ReactNode) => <I18nProvider>
    <AnalysisChart chartId="empty-legend" title="Chart" unit="ea" chrome="standard" legendPlacement="bottom"
      legendCaption="Run population" spec={next} emptyContent={emptyContent} />
  </I18nProvider>;
  const legend = () => screen.queryByRole('group', { name: '범례' });
  const { rerender } = render(chart(spec));
  expect(screen.getByText('데이터 없음')).toBeVisible();
  expect(legend()).toHaveTextContent('Runs');
  expect(legend()).toHaveTextContent('Run population');

  const emptyContent = <p>No runs match</p>;
  rerender(chart(spec, emptyContent));
  expect(screen.getByText('No runs match')).toBeVisible();
  expect(legend()).toBeNull();
  expect(screen.queryByText('Run population')).toBeNull();

  rerender(chart({ ...spec, points: [{ id: 'one', x: 1, y: 2, group: 'runs' }] }, emptyContent));
  expect(await screen.findByRole('img')).toBeVisible();
  expect(screen.queryByText('No runs match')).toBeNull();
  expect(legend()).toHaveTextContent('Runs');
  expect(legend()).toHaveTextContent('Run population');
});

describe('AnalysisChart heatmap', () => {
  it('distinguishes zero, unknown and missing in plot, summary and same-data table', async () => {
    mount(heat);
    await screen.findByRole('img');
    const option = plot.option as { series: { data: { value: unknown[] }[] }[] };
    expect(option.series[0]?.data.map(d => d.value)).toEqual([[0, 0, 0], [1, 0, null]]);
    expect(screen.getByText(/2칸 데이터 없음/)).toHaveTextContent('1칸 미측정');
    const section = screen.getByRole('region', { name: 'Chart' });
    expect(section).toHaveAccessibleDescription(expect.stringContaining('단위: ea'));
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(rows[1]).toHaveTextContent('0');
    expect(rows[2]).toHaveTextContent('미측정');
    expect(rows[3]).toHaveTextContent('칸이 없는 행 1개');
    expect(within(rows[4]!).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['', 'B', '데이터 없음', '']);
  });
});

describe('AnalysisChart donut', () => {
  it('uses five distinct series colours for five auto-coloured slices', async () => {
    mount({ kind: 'donut', slices: [50, 40, 30, 20, 10].map((value, i) => ({ id: String(i), label: `S${i}`, value })) });
    await screen.findByRole('img');
    const data = option().series[0]?.data;
    const palette: ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-green'];
    expect(data?.map(slice => slice.itemStyle.color)).toEqual(palette.map(name => readColorToken(name)));
  });

  it('colours retained slices in display order and preserves the explicit and Other colours', async () => {
    mount({ kind: 'donut', slices: [10, 50, 20, 60, 30, 40].map(value => ({
      id: String(value), label: `S${value}`, value, ...(value === 50 ? { color: 'chart-green' as const } : {}),
    })) });
    await screen.findByRole('img');
    const data = option().series[0]?.data;
    const palette: ThemeColorToken[] = ['chart-series-1', 'chart-green', 'chart-series-2', 'chart-series-3', 'chart-remainder'];
    expect(data?.map(slice => slice.name)).toEqual(['S60', 'S50', 'S40', 'S30', '기타']);
    expect(data?.map(slice => slice.itemStyle.color)).toEqual(palette.map(name => readColorToken(name)));
  });

  it('groups smallest slices into Other, keeps Unclassified separate, and preserves the denominator', async () => {
    mount({ kind: 'donut', slices: [10, 9, 8, 7, 6, 5].map((value, i) => ({ id: String(i), label: `S${i}`, value })), total: 50, maxSlices: 3 });
    await screen.findByRole('img');
    const series = (plot.option as { series: { data: { name: string; value: number }[] }[] }).series[0];
    expect(series?.data.map(d => [d.name, d.value])).toEqual([['S0', 10], ['S1', 9], ['기타', 26], ['미분류', 5]]);
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('%');
    expect(rows[1]).toHaveTextContent('S01020');
    expect(screen.getByText('50')).toBeTruthy();
  });
});

type CapturedOption = { series: { id?: string; type: string; emphasis: { focus: string }; data: { value: unknown; name?: string; itemStyle: { color: string; borderColor: string; borderWidth: number; borderType?: string } }[] }[]; brush: { inBrush: object; outOfBrush: object }; tooltip: { formatter: (params: { dataIndex: number }) => string } };
const option = () => plot.option as CapturedOption;
const clickPlot = (index: number) => act(() => plot.onEvents?.click?.({ componentType: 'series', dataIndex: index }, {} as never));
const brushPlot = (indices: number[]) => act(() => plot.onEvents?.brushselected?.({ batch: [{ selected: [{ seriesIndex: 0, dataIndex: indices }] }] }, {} as never));
const selection = () => screen.getByRole('region', { name: '선택 요약' });

it.each<{ scale: import('../heatmapOption').HeatmapSpec['scale']; values: number[]; tokens: ThemeColorToken[] }>([
  { scale: { type: 'sequential', domain: [0, 100] }, values: [0, 25, 50, 75, 100], tokens: ['chart-heat-seq-0', 'chart-heat-seq-1', 'chart-heat-seq-2', 'chart-heat-seq-3', 'chart-heat-seq-4'] },
  { scale: { type: 'diverging', pivot: 10, domain: [-30, 20] }, values: [-30, -10, 10, 30, 50], tokens: ['chart-heat-div-0', 'chart-heat-div-1', 'chart-heat-div-2', 'chart-heat-div-3', 'chart-heat-div-4'] },
  { scale: { type: 'diverging', pivot: 10, domain: [-30, 20], lowerIsBetter: false }, values: [-30, 10, 50], tokens: ['chart-heat-div-4', 'chart-heat-div-2', 'chart-heat-div-0'] },
  { scale: { type: 'threshold', breaks: [10, 20], labels: ['양호', '주의', '위험'] }, values: [0, 10, 20], tokens: ['chart-status-good', 'chart-status-warn', 'chart-status-critical'] },
])('maps $scale to public palette tokens, including inclusive threshold boundaries', async ({ scale, values, tokens }) => {
  mount({ kind: 'heatmap', scale, xLabels: values.map(String), yLabels: ['Y'], cells: values.map(value => ({ x: String(value), y: 'Y', value })) });
  await screen.findByRole('img');
  expect(option().series[0]?.data.map(d => d.itemStyle.color)).toEqual(tokens.map(name => readColorToken(name)));
  if (scale?.type === 'threshold') for (const label of scale.labels) expect(screen.getByText(label)).toBeTruthy();
});

it('uses dashed unknown markers and outline selection without changing ramp colours', async () => {
  mount(heat); await screen.findByRole('img');
  expect(itemAt(itemAt(option().series, 0)?.data, 1).itemStyle).toMatchObject({ color: readColorToken('chart-no-data'), borderWidth: 0 });
  expect(option().series.find(series => series.id === '__missingOutline')?.data).toEqual([{ value: [1, 0, 0], stroke: readColorToken('chart-no-data-pattern') }]);
  expect(option().tooltip.formatter({ dataIndex: 0 })).toBe('09 · A: 0 ea');
  expect(option().tooltip.formatter({ dataIndex: 1 })).toBe('10 · A: 미측정');
  const color = itemAt(itemAt(option().series, 0)?.data, 0).itemStyle.color;
  brushPlot([0, 1]);
  act(() => plot.onEvents?.brushEnd?.({}, {} as never));
  expect(selection()).toHaveTextContent('2칸 선택');
  expect(itemAt(itemAt(option().series, 0)?.data, 0).itemStyle.color).toBe(color);
  expect(option().series.find(serie => serie.id === '__selectionOutline')).toMatchObject({ type: 'custom', silent: true });
  expect(itemAt(itemAt(option().series, 0)?.data, 0).itemStyle).toMatchObject({ color, borderWidth: 0 });
  expect(option().series.find(series => series.id === '__selectionOutline')?.data).toEqual([[0, 0, 0], [1, 0, 1]]);
  expect(option().series[0]?.emphasis.focus).toBe('none');
  expect(option().brush.inBrush).toEqual({ liftZ: 0 }); expect(option().brush.outOfBrush).toEqual({});
});

it('shares canvas/table selection, drills only via Details, resets, clears on Context and prunes removed keys', async () => {
  const drill = vi.fn(); const view = mount({ ...heat, onCellClick: drill });
  await screen.findByRole('img'); const url = window.location.href;
  const history = vi.spyOn(window.history, 'replaceState');
  clickPlot(0); expect(selection()).toHaveTextContent('A · 09'); expect(drill).not.toHaveBeenCalled();
  fireEvent.click(within(selection()).getByRole('button', { name: '상세' })); expect(drill).toHaveBeenLastCalledWith('09', 'A');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const boxes = screen.getAllByRole('checkbox'); expect(boxes[0]).toBeChecked();
  fireEvent.click(itemAt(boxes, 1)); expect(selection()).toHaveTextContent('2칸 선택');
  const table = screen.getByRole('table'); fireEvent.click(itemAt(within(table).getAllByRole('button', { name: '상세' }), 1));
  expect(drill).toHaveBeenCalledTimes(2); expect(drill).toHaveBeenLastCalledWith('10', 'A');
  expect(window.location.href).toBe(url); expect(history).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '초기화' })); expect(selection()).toHaveTextContent('선택 없음');
  brushPlot([0, 1]); act(() => plot.onEvents?.brushEnd?.({}, {} as never)); view.update({ ...heat, cells: [itemAt(heat.cells, 0)] });
  expect(selection()).toHaveTextContent('1칸 선택');
  fireEvent.click(screen.getByRole('button', { name: 'context' })); expect(selection()).toHaveTextContent('선택 없음');
  history.mockClear(); clickPlot(0); expect(history).not.toHaveBeenCalled();
});

it('reports invalid cells and threshold breaks without throwing and preserves valid cells', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ ...heat, cells: [...heat.cells, { x: 'outside', y: 'A', value: 5 }], scale: { type: 'threshold', breaks: [5, 5], labels: ['a', 'b', 'c'] } });
  await screen.findByRole('img'); expect(option().series[0]?.data).toHaveLength(2); expect(error).toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith('AnalysisChart: threshold breaks must be increasing; using sequential scale');
  expect(option().series[0]?.data.map(cell => cell.itemStyle.color)).toEqual([readColorToken('chart-heat-seq-2'), readColorToken('chart-no-data')]);
});

it('selects a donut slice without drill, switches centre, and drills only on Details', async () => {
  const drill = vi.fn(); mount({ kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 20 }, { id: 'b', label: 'Beta', value: 80 }], onSliceClick: drill });
  await screen.findByRole('img'); expect(screen.getByText('100')).toBeTruthy();
  clickPlot(0); expect(screen.getByText('20')).toBeTruthy(); expect(drill).not.toHaveBeenCalled();
  fireEvent.click(within(selection()).getByRole('button', { name: '상세' })); expect(drill).toHaveBeenCalledExactlyOnceWith('a');
  clickPlot(0); expect(screen.getByText('100')).toBeTruthy(); expect(selection()).toHaveTextContent('선택 없음');
  clickPlot(1); fireEvent.click(screen.getByRole('button', { name: '초기화' })); expect(screen.getByText('100')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' })); fireEvent.click(itemAt(screen.getAllByRole('checkbox'), 1));
  expect(selection()).toHaveTextContent('Beta'); expect(screen.getAllByRole('checkbox')[0]).not.toBeChecked();
});

it('drops negative donut slices, diagnoses total below sum and uses the sum', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ kind: 'donut', total: 1, slices: [{ id: 'a', label: 'Alpha', value: 10 }, { id: 'bad', label: 'Bad', value: -3 }] });
  await screen.findByRole('img'); expect(option().series[0]?.data).toHaveLength(1); expect(screen.getByText('10')).toBeTruthy(); expect(error).toHaveBeenCalledWith(expect.stringContaining('negative')); expect(error).toHaveBeenCalledWith(expect.stringContaining('total'));
});

it('shows an empty state for a zero denominator', () => {
  mount({ kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 0 }] });
  expect(screen.getByText('데이터 없음')).toBeTruthy(); expect(screen.queryByRole('img')).toBeNull();
});

it.each([1, 9])('clamps maxSlices %i and preserves explicit colours with ordered defaults', async maxSlices => {
  mount({ kind: 'donut', maxSlices, slices: [{ id: 'a', label: 'A', value: 100, color: 'chart-series-3' }, ...[40, 30, 20, 10, 5].map((value, i) => ({ id: String(i), label: `S${i}`, value }))] });
  await screen.findByRole('img'); const data = option().series[0]?.data;
  expect(data).toHaveLength(maxSlices === 1 ? 2 : 5);
  expect(data?.[0]?.itemStyle.color).toBe(readColorToken('chart-series-3'));
  expect(data?.at(-1)?.itemStyle.color).toBe(readColorToken('chart-remainder'));
  if (maxSlices === 9) expect(data?.slice(1, 4).map(d => d.itemStyle.color)).toEqual(['chart-series-1', 'chart-series-2', 'chart-series-3'].map(c => readColorToken(c as ThemeColorToken)));
});

it.each([false, true])('gates export with features.export=%s and offers no Compare/Annotate', async enabled => {
  mount(heat, enabled); await screen.findByRole('img');
  expect(!!screen.queryByRole('button', { name: '내보내기' })).toBe(enabled);
  expect(screen.queryByRole('button', { name: '비교' })).toBeNull(); expect(screen.queryByRole('button', { name: '주석' })).toBeNull();
});

it('clears the ECharts brush areas as well as local selection on Reset and Context change', async () => {
  mount(heat); await screen.findByRole('img');
  const dispatchAction = vi.fn(); act(() => plot.onReady?.({ dispatchAction } as never));
  brushPlot([0]);
  fireEvent.click(screen.getByRole('button', { name: '초기화' }));
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'brush', areas: [] });
  dispatchAction.mockClear(); brushPlot([0]); fireEvent.click(screen.getByRole('button', { name: 'context' }));
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'brush', areas: [] });
});

it.each<{ spec: ChartSpec; expected: string }>([
  { spec: heat, expected: '# Chart · scopeId=MEM · from= · to= · unit=ea\r\nx,y,값 (ea)\r\n09,A,0\r\n10,A,미측정\r\n' },
  { spec: { kind: 'donut', slices: [{ id: 'a', label: 'Alpha, One', value: 20 }, { id: 'b', label: 'Beta', value: 80 }], total: 200 }, expected: '# Chart · scopeId=MEM · from= · to= · unit=ea\r\n이름,값 (ea),%\r\n"Alpha, One",20,10\r\nBeta,80,40\r\n미분류,100,50\r\n' },
])('exports the table projection for $spec.kind as CSV', async ({ spec, expected }) => {
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:test'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    mount(spec, true); await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(blobs).toHaveLength(1);
    const text = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(itemAt(blobs, 0)); });
    expect(text).toBe(expected); expect(DownloadURL.revokeObjectURL).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(DownloadURL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  } finally { vi.unstubAllGlobals(); }
});


it('selects and drills from the table with Tab, Space and Enter', async () => {
  const user = userEvent.setup(); const drill = vi.fn();
  mount({ ...heat, onCellClick: drill }); await screen.findByRole('img');
  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  await user.tab(); expect(screen.getAllByRole('checkbox')[0]).toHaveFocus();
  await user.keyboard(' '); expect(screen.getAllByRole('checkbox')[0]).toBeChecked(); expect(selection()).toHaveTextContent('1칸 선택');
  expect(drill).not.toHaveBeenCalled(); await user.tab();
  expect(within(screen.getByRole('table')).getAllByRole('button', { name: '상세' })[0]).toHaveFocus();
  await user.keyboard('{Enter}'); expect(drill).toHaveBeenCalledExactlyOnceWith('09', 'A');
});

it('uses English chart, table, unknown, aggregate and drill copy', async () => {
  mount({ ...heat, onCellClick: vi.fn() }); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  expect(screen.getAllByText('Not measured')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Selection summary' })).toHaveTextContent('No selection');
  expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(2);
  expect(screen.getByRole('checkbox', { name: 'Select A · 09' })).toBeTruthy();
});

// #1167 A-2: a forced full interval overlaps once labels are wide. The names go through the one fitting rule (#4604), and nothing beside it
// thins them; `chartTextLayout.render.test.ts` reads what is drawn.
it.each([1, 24, 25])('never overlaps axis labels while keeping every fitting label (%i categories)', async count => {
  mount({ ...heat, xLabels: Array.from({ length: count }, (_, i) => String(i)), yLabels: Array.from({ length: count }, (_, i) => String(i)), cells: [{ x: '0', y: '0', value: 1 }] });
  await screen.findByRole('img');
  const axes = plot.option as { xAxis: { axisLabel: object }; yAxis: { axisLabel: object } };
  expect(axes.xAxis.axisLabel).toMatchObject({ fitNames: {} });
  expect(axes.yAxis.axisLabel).toMatchObject({ fitNames: { all: false } });
  for (const { axisLabel } of [axes.xAxis, axes.yAxis]) for (const rule of ['interval', 'hideOverlap', 'width', 'overflow']) expect(axisLabel).not.toHaveProperty(rule);
});

it('marks the diverging pivot at the neutral midpoint in both languages', async () => {
  const view = mount({ ...heat, scale: { type: 'diverging', pivot: 60, domain: [30, 80] } });
  await screen.findByRole('img');
  const pivot = screen.getByText('60 목표');
  expect(pivot.parentElement).toHaveClass('left-1/2');
  expect(pivot.parentElement?.querySelector('[aria-hidden]')).toHaveClass('border-l');
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(screen.getByText('60 target')).toBeTruthy();
  view.update({ ...heat, scale: { type: 'sequential' } });
  expect(screen.queryByText('60 target')).toBeNull();
});

it.each(['full', 'standard'] as const)('uses the supplied diverging pivot label in %s chrome', chrome => {
  render(<I18nProvider><AnalysisChart chartId="pivot" title="Pivot" unit="ea" chrome={chrome}
    spec={{ ...heat, scale: { type: 'diverging', pivot: 60, pivotLabel: '기준 60' } }} /></I18nProvider>);
  expect(screen.getByText('기준 60')).toBeInTheDocument();
  expect(screen.queryByText('60 목표')).toBeNull();
});

it.each(['full', 'standard'] as const)('uses the shared reset and brush controls in %s chrome', chrome => {
  render(<I18nProvider><AnalysisChart chartId="tools" title="Tools" unit="ea" chrome={chrome} spec={heat} /></I18nProvider>);
  for (const name of ['초기화', '구간 선택']) {
    const button = screen.getByRole('button', { name });
    expect(button.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(button.textContent).toBe(chrome === 'full' ? name : '');
  }
});

it('puts keyboard-operable rectangle selection in the header instead of over the grid', async () => {
  const user = userEvent.setup();
  const dispatchAction = vi.fn();
  RealPlot = props => <EChartImpl {...props} onInit={instance => {
    instance.dispatchAction = dispatchAction;
  }} />;
  mount(heat); await screen.findByRole('img');
  expect((plot.option as { brush: { toolbox: string[] } }).brush.toolbox).toEqual([]);
  const toolbar = screen.getByRole('toolbar', { name: '차트 동작' });
  const button = within(toolbar).getByRole('button', { name: '구간 선택' });
  within(toolbar).getByRole('button', { name: '초기화' }).focus();
  // Tools follow the contract order Brush → Reset (#2736).
  await user.tab({ shift: true }); expect(button).toHaveFocus();
  await user.keyboard('{Enter}'); expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } }, { silent: true });
  await user.keyboard(' '); expect(button).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(screen.getByRole('button', { name: 'Brush' })).toBeTruthy();
});

it.each([
  { lang: 'ko', count: 1, expected: 'A · 09 · 1칸 선택' },
  { lang: 'ko', count: 3, expected: 'A · 09, A · 10, A · 11 · 3칸 선택' },
  { lang: 'ko', count: 5, expected: '5칸 선택 · A · 13–09' },
  { lang: 'ko', count: 25, expected: '25칸 선택 · E–A · 13–09' },
  { lang: 'en', count: 1, expected: 'A · 09 · 1 selected' },
  { lang: 'en', count: 3, expected: 'A · 09, A · 10, A · 11 · 3 selected' },
  { lang: 'en', count: 5, expected: '5 cells selected · A · 13–09' },
  { lang: 'en', count: 25, expected: '25 cells selected · E–A · 13–09' },
])('summarizes $count heatmap cells in $lang with axis-ordered ranges above three cells', async ({ lang, count, expected }) => {
  const xLabels = ['13', '12', '11', '10', '09'];
  const yLabels = ['E', 'D', 'C', 'B', 'A'];
  mount({ kind: 'heatmap', xLabels, yLabels, cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1 }))).reverse(), onCellClick: vi.fn() });
  await screen.findByRole('img');
  if (lang === 'en') fireEvent.click(screen.getByRole('button', { name: 'english' }));
  brushPlot(Array.from({ length: count }, (_, i) => i));
  act(() => plot.onEvents?.brushEnd?.({}, {} as never));
  const summary = screen.getByRole('region', { name: lang === 'ko' ? '선택 요약' : 'Selection summary' });
  expect(summary.textContent).toBe(expected + (count === 1 ? (lang === 'ko' ? '상세' : 'Details') : ''));
  expect(within(summary).queryAllByRole('button')).toHaveLength(count === 1 ? 1 : 0);
});

it.each(['초기화', 'context'])('clears the pending drag on %s so brushEnd cannot restore it', async action => {
  mount(heat); await screen.findByRole('img');
  clickPlot(1);
  brushPlot([0]);
  fireEvent.click(screen.getByRole('button', { name: action }));
  act(() => plot.onEvents?.brushEnd?.({}, {} as never));
  expect(selection()).toHaveTextContent('선택 없음');
});


const sizeSession = testSession(['platform:view']);
const sizeAdapter = testAdapter({ session: () => sizeSession });
function sizedChart(props: Partial<AnalysisChartProps> = {}, context: React.ContextType<typeof AnalysisSectionContext> = null) {
  const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: true, compare: true, annotate: true, savedView: false }, pageKeys: [] }] });
  return <I18nProvider><PlatformProvider adapter={sizeAdapter} registry={registry}>
    <AnalysisSectionContext.Provider value={context}><AnalysisChart chartId="size" title="Sized" unit="ea" spec={heat} {...props} /></AnalysisSectionContext.Provider>
  </PlatformProvider></I18nProvider>;
}
it.each<ChartSpec>([
  heat,
  { kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 1 }] },
  { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', x: 1, y: 2 }] },
  { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Alpha', stats: { min: 0, q1: 1, median: 2, q3: 3, max: 4 } }, { id: 'b', label: 'Beta', stats: null }] },
  { kind: 'pareto', items: [{ id: 'a', label: 'Alpha', value: 1 }] },
])('aligns the $kind summary and legend in the shared head before the plot', async spec => {
  const { container } = render(sizedChart({ spec, description: 'Details' }, { title: 'Section', kind: 'chart', density: 'compact', collapse() {} }));
  const image = await screen.findByRole('img');
  const region = screen.getByRole('region', { name: 'Sized' });
  const summary = document.getElementById(region.getAttribute('aria-describedby')!.split(' ')[0]!);
  const head = container.querySelector('[data-analysis-chart-head]');
  // The axis of a box plot says its unit, so its summary does not (#4605).
  expect(region).toHaveAccessibleDescription(expect.stringContaining(spec.kind === 'boxPlot' ? '2개 그룹' : 'ea'));
  expect(head).toContainElement(summary);
  const legend = spec.kind === 'heatmap' ? head?.querySelector<HTMLDivElement>('header + div') : screen.getByRole('list', { name: '범례' });
  expect(head).toContainElement(legend ?? null);
  expect(summary?.compareDocumentPosition(image)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(legend?.compareDocumentPosition(image)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(container.querySelector('[data-analysis-chart-body]')?.firstElementChild).toContainElement(image);
});
it('hides the heatmap toolbox while retaining the header brush control', async () => {
  mount(heat);
  await screen.findByRole('img');
  expect(plot.option).toMatchObject({ toolbox: { show: false } });
  expect(screen.getByRole('button', { name: '구간 선택' })).toBeVisible();
});
it.each([
  [undefined, 280], ['regular', 280], ['compact', 200], ['hero', 360],
] as const)('uses %s AnalysisChart plot height %s', async (size, height) => {
  render(sizedChart({ size })); await screen.findByRole('img'); expect(plot.height).toBe(height);
});
it('preserves rich compact descriptions in a keyboard tooltip and keeps metric version visible', async () => {
  const user = userEvent.setup();
  const { container } = render(sizedChart({ size: 'compact', description: <strong>Rich details</strong>, metricVersion: 'v1' }));
  await screen.findByRole('img');
  expect(screen.getByText(/Metric|지표 버전/)).toBeVisible();
  // Only the ⓘ button's persistent screen-reader description holds it until the tooltip opens (#2364).
  expect(screen.getByText('Rich details').closest('.sr-only')).toBeInTheDocument();
  await user.tab();
  expect(screen.getByRole('button', { name: '차트 설명' })).toHaveFocus();
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip).toHaveTextContent('Rich details');
  expect(tooltip.querySelector('strong')).toBeTruthy();
  expect(screen.getByRole('button', { name: '차트 설명' })).toHaveAccessibleDescription('Rich details');
  expect(container.querySelector('header + div')).toHaveClass('text-tiny');
  for (const name of ['초기화', '구간 선택', '표로 보기']) expect(screen.getByRole('button', { name })).toBeVisible();
});
it('keeps selection, table, brush and focused actions across size changes', async () => {
  const view = render(sizedChart()); await screen.findByRole('img'); clickPlot(0);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const brush = screen.getByRole('button', { name: '구간 선택' }); fireEvent.click(brush); brush.focus();
  view.rerender(sizedChart({ size: 'compact' }));
  expect(brush).toHaveFocus(); expect(brush).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('table')).toBeVisible(); expect(selection()).toHaveTextContent('1칸 선택');
});
it.each([
  [{ kind: 'chart', density: 'compact' }, {}, 200, true],
  [{ kind: 'chart', density: 'compact', span: 'full' }, {}, 360, false],
  [{ kind: 'chart', density: 'compact' }, { size: 'regular' }, 280, false],
  [{ kind: 'chart', span: 'full' }, { size: 'compact' }, 200, true],
  [{ kind: 'chart', density: 'compact' }, { height: 333 }, 333, true],
  [{ kind: 'kpi', density: 'compact', span: 'full' }, {}, 280, false],
  [{ kind: 'breakdown', density: 'compact' }, {}, 280, false],
] as const)('resolves AnalysisChart context %j and overrides %j', async (context, props, height, compact) => {
  render(sizedChart({ description: 'Details', ...props }, { title: 'Section', collapse() {}, ...context }));
  await screen.findByRole('img'); expect(plot.height).toBe(height);
  expect(screen.queryByRole('button', { name: '차트 설명' }) !== null).toBe(compact);
});

it.each<ChartSpec>([
  { ...heat, scale: { type: 'threshold', breaks: [1, 2], labels: ['Good', 'Warning', 'Critical'] } },
  { kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 1 }] },
  { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', x: 1, y: 2, group: 'a' }], groups: [{ id: 'a', label: 'Alpha' }] },
  { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Alpha', stats: { min: 0, q1: 1, median: 2, q3: 3, max: 4 } }, { id: 'b', label: 'Beta', stats: null }] },
  { kind: 'pareto', items: [{ id: 'a', label: 'Alpha', value: 1 }] },
])('uses compact legend text while preserving $kind symbols and labels', async spec => {
  const { container } = render(sizedChart({ spec, size: 'compact' })); await screen.findByRole('img');
  const legend = spec.kind === 'heatmap' ? container.querySelector('header + div')! : screen.getByRole('list', { name: '범례' });
  expect(legend).toHaveClass('text-tiny'); expect(legend).not.toHaveClass('text-xs');
  expect(legend.textContent?.length).toBeGreaterThan(0);
  expect(legend.querySelectorAll('svg, [aria-hidden]')).not.toHaveLength(0);
  expect(legend.querySelector('.text-xs')).toBeNull();
});
it.each([undefined, 'Details', <em key="rich">Details</em>])('keeps version visible with description %j in every chart size', description => {
  const view = render(sizedChart({ description, metricVersion: 'v1' }));
  expect(screen.getByText(/지표 버전/)).toBeVisible();
  if (description) expect(screen.getByText(/Details/)).toBeVisible();
  view.rerender(sizedChart({ size: 'compact', description, metricVersion: 'v1', height: 321 }));
  expect(screen.getByText(/지표 버전/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '차트 설명' }) !== null).toBe(Boolean(description));
});

it('retains the focused description control when leaving compact size', async () => {
  const view = render(sizedChart({ size: 'compact', description: 'Details' }));
  const info = screen.getByRole('button', { name: '차트 설명' });
  act(() => info.focus()); await screen.findByRole('tooltip');
  view.rerender(sizedChart({ size: 'regular', description: 'Details' }));
  expect(info).toHaveFocus(); expect(info).toBeVisible();
  const reset = screen.getByRole('button', { name: '초기화' });
  act(() => reset.focus());
  expect(screen.queryByRole('button', { name: '차트 설명' })).toBeNull();
});


it.each([['Export title', 'Export title'], [<strong>Rich title</strong>, 'size']] as const)('exports applied context, metric version and unit with title %s', async (title, expectedTitle) => {
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:metadata'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&from=2026-10-01T00:00:00&to=2026-10-02T00:00:00');
    render(sizedChart({ title, metricVersion: 'v2', unit: 'kg' }));
    fireEvent.click(await screen.findByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(itemAt(blobs, 0));
    });
    expect(text.split('\r\n')[0]).toBe(`# ${expectedTitle} · scopeId=MEM · from=2026-10-01T00:00:00 · to=2026-10-02T00:00:00 · metricVersion=v2 · unit=kg`);
    expect(DownloadURL.revokeObjectURL).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(DownloadURL.revokeObjectURL).toHaveBeenCalledWith('blob:metadata');
  } finally { vi.unstubAllGlobals(); }
});
