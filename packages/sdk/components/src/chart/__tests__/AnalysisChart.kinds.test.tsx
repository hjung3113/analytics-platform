import type { ComponentType } from 'react';
import { mount } from './test-support';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec, type TimeScatterSpec } from '../AnalysisChart';
import { TimelineViewStore } from '../timeline/timelineView';
import { DockChartHeadProvider, DockChartPaneId, useDockChartSlot } from '../../dock/DockChartHead';
import { readColorToken } from '@ap/ui/theme';
import type { EChartProps } from '../EChart';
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
afterEach(() => { cleanup(); RealPlot = undefined; vi.restoreAllMocks(); });

describe('AnalysisChart scatter', () => {
  it('keeps null points in the accessible table but omits them from grouped plots', async () => {
    mount({ kind: 'scatter', xLabel: 'Time', yLabel: 'Count', xUnit: 's', points: [
      { id: 'a', x: 1, y: 2, group: 'A', label: 'First' },
      { id: 'unknown', x: null, y: 3, group: 'A' },
      { id: 'b', x: 4, y: 5, group: 'B' },
    ] });
    await screen.findByRole('img');
    const option = plot.option as { series: { symbol: string; data: { value: number[] }[] }[] };
    expect(option.series.map(s => s.symbol)).toEqual(['circle', 'rect']);
    expect(option.series.map(s => s.data.map(d => d.value))).toEqual([[[1, 2]], [[4, 5]]]);
    expect(screen.getByText(/1개 미측정/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(4);
    expect(screen.getByRole('table')).toHaveTextContent('Time (s)');
    expect(screen.getByRole('table')).toHaveTextContent('미측정');
    expect(screen.queryByRole('button', { name: '상세' })).toBeNull();
  });

  it('hides the selection summary when showSelectionSummary is false and reports clicked point ids via onSelectedChange', async () => {
    const onSelectedChange = vi.fn();
    render(
      <I18nProvider>
        <AnalysisChart
          chartId="scatter-no-summary"
          title="Scatter"
          unit="s"
          showSelectionSummary={false}
          spec={{
            kind: 'scatter', xLabel: 'Time', yLabel: 'Length', xUnit: 's',
            selectedId: 'a',
            onSelectedChange,
            points: [
              { id: 'a', x: 1, y: 2, group: 'A' },
              { id: 'b', x: 4, y: 5, group: 'B' },
            ],
          }}
        />
      </I18nProvider>,
    );
    await screen.findByRole('img');
    expect(screen.queryByRole('region', { name: '선택 요약' })).toBeNull();
    act(() => { plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 1, dataIndex: 0 }, {} as never); });
    expect(onSelectedChange).toHaveBeenCalledWith('b');
    act(() => { plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never); });
    expect(onSelectedChange).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(onSelectedChange).toHaveBeenCalledWith(null);
  });

  it('keeps controlled scatter under one selection owner: no Brush, Reset and reselect agree with selectedId', async () => {
    const onSelectedChange = vi.fn();
    const renderControlled = (selectedId: string | null) => (
      <I18nProvider>
        <AnalysisChart
          chartId="scatter-controlled"
          title="Controlled Scatter"
          unit="s"
          spec={{
            kind: 'scatter', xLabel: 'Time', yLabel: 'Length', xUnit: 's',
            selectedId,
            onSelectedChange,
            points: [
              { id: 'a', x: 1, y: 2, group: 'A', label: 'Point A' },
              { id: 'b', x: 4, y: 5, group: 'B', label: 'Point B' },
            ],
          }}
        />
      </I18nProvider>
    );

    const { rerender } = render(renderControlled('a'));
    await screen.findByRole('img');

    // Offers no Brush when controlled by onSelectedChange.
    expect(screen.queryByRole('button', { name: '구간 선택' })).toBeNull();

    // Open table to observe checkboxes alongside the plotted mark.
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const boxA = () => screen.getByRole('checkbox', { name: /Point A/ });
    const boxB = () => screen.getByRole('checkbox', { name: /Point B/ });
    expect(boxA()).toBeChecked();
    expect(boxB()).not.toBeChecked();

    // Reset reports null; while owner still holds 'a', scatter keeps drawing 'a' (no local override).
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
    expect(boxA()).toBeChecked();

    // Owner clears selection -> mark and checkbox clear.
    rerender(renderControlled(null));
    expect(boxA()).not.toBeChecked();
    expect(boxB()).not.toBeChecked();

    // Choosing the same point again after Reset reports 'a' and owner re-marks it.
    act(() => { plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }, {} as never); });
    expect(onSelectedChange).toHaveBeenLastCalledWith('a');
    rerender(renderControlled('a'));
    expect(boxA()).toBeChecked();

    // External selection switches to 'b'.
    rerender(renderControlled('b'));
    expect(boxA()).not.toBeChecked();
    expect(boxB()).toBeChecked();
  });

  it.each([true, false])('gives its tools, description and version to the panel head only when it shares a Timeline view (%s)', async paired => {
    const DockHost = ({ children }: { children: React.ReactNode }) => {
      const desc = useDockChartSlot('p1', 'description');
      const toolbar = useDockChartSlot('p1', 'toolbar');
      return (
        <div>
          <div data-testid="dock-head">
            <div data-testid="dock-desc" ref={desc.ref} />
            <div data-testid="dock-toolbar" ref={toolbar.ref} />
          </div>
          <DockChartPaneId.Provider value="p1">{children}</DockChartPaneId.Provider>
        </div>
      );
    };
    render(
      <I18nProvider>
        <DockChartHeadProvider>
          <DockHost>
            <AnalysisChart
              chartId="docked-scatter"
              chrome="standard"
              title="Docked Scatter"
              description="Runs in selected window"
              metricVersion="v2"
              unit="s"
              size="fill"
              spec={{
                kind: 'scatter', xLabel: 'Time', yLabel: 'Length', xType: 'time', ...(paired && { timeView: new TimelineViewStore() }),
                points: [{ id: 'a', x: 1, y: 2, group: 'A' }],
              }}
            />
          </DockHost>
        </DockChartHeadProvider>
      </I18nProvider>,
    );
    await screen.findByRole('img');
    const dockDesc = screen.getByTestId('dock-desc');
    const dockToolbar = screen.getByTestId('dock-toolbar');
    expect(screen.getByRole('button', { name: '차트 설명' })).toBeTruthy();
    expect(screen.getByText(/v2/)).toBeTruthy();
    expect(within(dockToolbar).queryByRole('toolbar') !== null).toBe(paired);
    if (!paired) { expect(dockDesc).toBeEmptyDOMElement(); return; }
    expect(within(dockDesc).getByRole('button', { name: '차트 설명' })).toBeTruthy();
    expect(dockDesc.textContent).toContain('Runs in selected window');
    expect(screen.getByText(/v2/)).toBeTruthy();
  });

  it.each([true, false])('keeps the declared colour of a fifth group only when the scatter shares a Timeline view (%s)', async paired => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tokens = ['chart-series-1', 'chart-series-2', 'chart-series-5', 'chart-series-4', 'chart-series-3'] as const;
    const spec: TimeScatterSpec = {
      kind: 'scatter', xType: 'time', ...(paired && { timeView: new TimelineViewStore() }), xLabel: 'Time', yLabel: 'Length', density: 'quiet',
      groups: tokens.map((color, i) => ({ id: String(i), label: `G${i}`, color })),
      points: tokens.map((_, i) => ({ id: `p${i}`, group: String(i), x: i + 1, y: i + 1 })),
    };
    render(<I18nProvider><AnalysisChart chartId="five" title="Five" unit="s" metricVersion="1" spec={spec} /></I18nProvider>);
    await screen.findByRole('img');
    const option = plot.option as { series: { data: { itemStyle: { color: string } }[] }[] };
    expect(option.series[4]?.data[0]?.itemStyle.color).toBe(readColorToken(paired ? 'chart-series-3' : 'chart-remainder'));
    expect(diagnostic).toHaveBeenCalledTimes(paired ? 0 : 1);
  });
});

describe('AnalysisChart box plot', () => {
  it('renders caller whiskers, median and outliers with matching table data', async () => {
    mount({ kind: 'boxPlot', whisker: 'tukey', groups: [{ id: 'a', label: 'Group A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: [9], n: 12 } }] });
    await screen.findByRole('img');
    const series = (plot.option as { series: { type: string; itemStyle?: { borderColor: string }; data: { value: number[] }[] }[] }).series;
    expect(itemAt(itemAt(series, 0)?.data, 0).value).toEqual([1, 2, 3, 4, 5]);
    expect(itemAt(itemAt(series, 1)?.data, 0).value).toEqual([0, 9]);
    expect(series[0]?.itemStyle?.borderColor).toBe(readColorToken('chart-series-1-stroke'));
    expect(screen.getByText(/수염: 1.5×IQR/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByRole('table')).toHaveTextContent('9');
    expect(screen.getByRole('table')).toHaveTextContent('12');
  });
});

describe('AnalysisChart Pareto', () => {
  it('caps including Other, counts original items and accumulates displayed buckets', async () => {
    mount({ kind: 'pareto', items: [40, 30, 15, 10, 5].map((value, i) => ({ id: String(i), label: `P${i}`, value })), maxItems: 3, cumulativeTarget: 0.9 });
    await screen.findByRole('img');
    const series = (plot.option as { series: { data: ({ value: number } | number)[]; markLine?: { lineStyle: { color: string }; data: { yAxis: number; name: string }[] } }[] }).series;
    expect(series[0]?.data).toEqual(expect.arrayContaining([expect.objectContaining({ value: 40 }), expect.objectContaining({ value: 30 })]));
    expect(series[1]?.data).toEqual([40, 70, 100]);
    expect(series[1]?.markLine?.data).toEqual([{ yAxis: 90, name: '90%' }]);
    expect(series[1]?.markLine?.lineStyle.color).toBe(readColorToken('text-secondary'));
    expect(screen.getByText('원본 5개 항목(화면 3행, 나머지 기타) · 합계 100 ea · 상위 4개 항목이 90% 도달')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[3]).toHaveTextContent('기타30100');
  });
});

const scatter = { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [{ id: 'a', label: 'Alpha', x: 1, y: 2 }, { id: 'b', label: 'Beta', x: 3, y: 4 }] } satisfies ChartSpec;
const stats = { min: 1, q1: 2, median: 3, q3: 4, max: 5 };
const box = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Alpha', stats }, { id: 'b', label: 'Beta', stats }] } satisfies ChartSpec;
const pareto = { kind: 'pareto', items: [{ id: 'a', label: 'Alpha', value: 2 }, { id: 'b', label: 'Beta', value: 1 }] } satisfies ChartSpec;
const selection = () => screen.getByRole('region', { name: '선택 요약' });
const click = (seriesIndex: number, dataIndex: number) => act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex, dataIndex }, {} as never));
const brush = (selections: { seriesIndex: number; dataIndex: number[] }[]) => act(() => plot.onEvents?.brushselected?.({ batch: [{ selected: selections }] }, {} as never));
const end = () => act(() => plot.onEvents?.brushEnd?.({}, {} as never));

it('maps grouped scatter indices past omitted nulls, merges groups and commits only brushEnd', async () => {
  mount({ ...scatter, points: [{ id: 'null', group: 'A', x: null, y: 0 }, { id: 'a', group: 'B', x: 1, y: 2 }, { id: 'b', group: 'A', x: 2, y: 3 }] });
  await screen.findByRole('img');
  const option = plot.option;
  brush([{ seriesIndex: 0, dataIndex: [0] }]);
  brush([{ seriesIndex: 0, dataIndex: [0] }, { seriesIndex: 1, dataIndex: [0] }]);
  expect(plot.option).toBe(option); expect(selection()).toHaveTextContent('선택 없음');
  end(); expect(selection()).toHaveTextContent('2개 선택');
  expect(selection()).not.toHaveTextContent('null');
  const committed = plot.option;
  brush([{ seriesIndex: 1, dataIndex: [0] }, { seriesIndex: 0, dataIndex: [0] }]); end();
  expect(plot.option).toBe(committed);
  click(1, 0); expect(selection()).toHaveTextContent('b · 1개 선택');
});

it.each(['초기화', 'context'])('clears scatter pending selection and ECharts areas on %s', async action => {
  mount(scatter); await screen.findByRole('img');
  const dispatchAction = vi.fn(); act(() => plot.onReady?.({ dispatchAction } as never));
  brush([{ seriesIndex: 0, dataIndex: [0, 1] }]);
  fireEvent.click(screen.getByRole('button', { name: action })); end();
  expect(selection()).toHaveTextContent('선택 없음');
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'brush', areas: [] });
});

it.each([scatter, box, pareto])('preserves $kind selection by ID on reorder, prunes removed IDs and clears on Context', async spec => {
  const view = mount(spec); await screen.findByRole('img');
  click(0, 0); expect(selection()).toHaveTextContent('Alpha');
  const reverse: ChartSpec = spec.kind === 'scatter' ? { ...spec, points: [...spec.points].reverse() } : spec.kind === 'boxPlot' ? { ...spec, groups: [...spec.groups].reverse() } : { ...spec, items: [...spec.items].reverse() };
  view.update(reverse); expect(selection()).toHaveTextContent('Alpha');
  const removed: ChartSpec = spec.kind === 'scatter' ? { ...spec, points: [itemAt(spec.points, 1)] } : spec.kind === 'boxPlot' ? { ...spec, groups: [itemAt(spec.groups, 1)] } : { ...spec, items: [itemAt(spec.items, 1)] };
  view.update(removed); expect(selection()).toHaveTextContent('선택 없음');
  click(0, 0); fireEvent.click(screen.getByRole('button', { name: '초기화' })); expect(selection()).toHaveTextContent('선택 없음');
  click(0, 0); fireEvent.click(screen.getByRole('button', { name: 'context' })); expect(selection()).toHaveTextContent('선택 없음');
});

it('clears pending IDs and cursor on kind change, preserving table visibility', async () => {
  const view = mount(scatter); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  brush([{ seriesIndex: 0, dataIndex: [0] }]);
  view.update(box); expect(screen.getByRole('table')).toBeVisible();
  view.update(scatter); end();
  expect(selection()).toHaveTextContent('선택 없음');
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'false');
});

it('maps box outliers and median marks to the single owning group', async () => {
  mount({ ...box, groups: [{ ...itemAt(box.groups, 0), stats: { ...stats, outliers: [8, 9] } }, itemAt(box.groups, 1)] });
  await screen.findByRole('img');
  click(1, 1); expect(selection()).toHaveTextContent('Alpha');
  click(0, 1); expect(selection()).toHaveTextContent('Beta · 1개 선택');
  click(2, 1); expect(selection()).toHaveTextContent('선택 없음');
});

it('selects multiple Pareto bars, ignores line/reference events and never drills Other', async () => {
  const drill = vi.fn();
  mount({ ...pareto, maxItems: 2, items: [...pareto.items, { id: 'c', label: 'Gamma', value: 1 }], onItemClick: drill }); await screen.findByRole('img');
  click(1, 0); expect(selection()).toHaveTextContent('선택 없음');
  act(() => plot.onEvents?.click?.({ componentType: 'markLine', seriesIndex: 1, dataIndex: 0 }, {} as never));
  expect(selection()).toHaveTextContent('선택 없음');
  click(0, 0); click(0, 1); expect(selection()).toHaveTextContent('2개 선택'); expect(drill).not.toHaveBeenCalled();
  click(0, 0); expect(selection()).toHaveTextContent('기타'); expect(within(selection()).queryByRole('button')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const last = within(screen.getByRole('table')).getAllByRole('row').at(-1)!;
  expect(within(last).queryByRole('button')).toBeNull();
});

it.each([scatter, box, pareto])('supports $kind keyboard selection and explicit drill in table and summary', async spec => {
  const user = userEvent.setup(); const drill = vi.fn();
  const withDrill: ChartSpec = spec.kind === 'scatter' ? { ...spec, onPointClick: drill } : spec.kind === 'boxPlot' ? { ...spec, onGroupClick: drill } : { ...spec, onItemClick: drill };
  mount(withDrill); await screen.findByRole('img');
  const before = window.location.href; const history = vi.spyOn(window.history, 'replaceState');
  await user.click(screen.getByRole('button', { name: '표로 보기' })); await user.tab();
  expect(screen.getAllByRole('checkbox')[0]).toHaveFocus();
  await user.keyboard(' '); expect(screen.getAllByRole('checkbox')[0]).toBeChecked(); expect(drill).not.toHaveBeenCalled();
  await user.tab(); expect(within(screen.getByRole('table')).getAllByRole('button', { name: '상세' })[0]).toHaveFocus();
  await user.keyboard('{Enter}'); expect(drill).toHaveBeenLastCalledWith('a');
  await user.click(within(selection()).getByRole('button', { name: '상세' })); expect(drill).toHaveBeenCalledTimes(2);
  expect(window.location.href).toBe(before); expect(history).not.toHaveBeenCalled();
});

it.each([scatter, box, pareto])('uses English summary, table and toolbar for $kind without inventing drill', async spec => {
  mount(spec); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  expect(screen.getByRole('button', { name: 'Reset' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Selection summary' })).toHaveTextContent('No selection');
  expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
  const region = screen.getByRole('region', { name: 'Chart' });
  expect(document.getElementById(region.getAttribute('aria-describedby')!)).toHaveTextContent(spec.kind === 'boxPlot' ? 'Whiskers' : 'ea'); // The axis of a box plot says its unit (#4605).
});

it('normalizes scatter groups, duplicate IDs and invalid coordinates without losing null rows', async () => {
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ ...scatter, groups: [{ id: 'A', label: 'Declared', color: 'chart-series-3' }, { id: 'A', label: 'Duplicate' }], points: [
    { id: 'a', group: 'A', x: 1, y: 2 }, { id: 'a', group: 'A', x: 99, y: 99 },
    { id: 'bad', x: Infinity, y: 2 }, { id: 'unknown', x: null, y: null },
    ...['B', 'C', 'D', 'E'].map((group, i) => ({ id: group, group, x: i, y: i })),
  ], referenceLines: [{ axis: 'x', value: 2, label: 'X ref' }, { axis: 'y', value: 3, label: 'Y ref' }] });
  await screen.findByRole('img');
  const option = plot.option as { series: { symbol: string; data: { itemStyle: { color: string } }[]; markLine?: { lineStyle: { color: string; type: string }; data: unknown[] } }[] };
  expect(option.series.map(s => s.symbol)).toEqual(['circle', 'rect', 'triangle', 'diamond', 'circle', 'rect']);
  expect(itemAt(itemAt(option.series, 0)?.data, 0).itemStyle.color).toBe(readColorToken('chart-series-3'));
  expect(option.series.at(-1)!.data[0]?.itemStyle.color).toBe(readColorToken('chart-remainder'));
  expect(option.series[0]?.markLine?.lineStyle).toEqual({ color: readColorToken('text-secondary'), type: 'dashed' });
  expect(option.series[0]?.markLine?.data).toEqual([{ name: 'X ref', xAxis: 2, label: { position: 'end', rotate: 0, offset: [0, 8], verticalAlign: 'top' } }, { name: 'Y ref', yAxis: 3 }]);
  expect(screen.getByRole('list', { name: '범례' }).textContent).toBe('Declared기본 그룹BCDE');
  expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('four scatter groups'));
  expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('duplicate ID'));
  expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('non-finite'));
  expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('undeclared'));
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getAllByRole('checkbox')).toHaveLength(6);
});

it('matches scatter legend shapes to their plotted group shapes and uses first-point order', async () => {
  mount({ ...scatter, points: [ { id: 'b', x: 1, y: 2, group: 'B' }, { id: 'a', x: 2, y: 3 }, { id: 'c', x: 3, y: 4, group: 'C' }, { id: 'd', x: 4, y: 5, group: 'D' } ] });
  await screen.findByRole('img');
  const legend = screen.getByRole('list', { name: '범례' });
  expect(legend.textContent).toBe('B기본 그룹CD');
  const samples = legend.querySelectorAll('[data-legend-sample]');
  expect(samples[0]?.querySelector('circle')).toHaveAttribute('fill', readColorToken('chart-series-1'));
  expect(samples[1]).toHaveStyle({ backgroundColor: readColorToken('chart-series-2') });
  expect(samples[2]?.querySelector('path')).toHaveAttribute('d', 'M6 1 L11 11 L1 11 Z');
  expect(samples[3]?.querySelector('path')).toHaveAttribute('d', 'M6 1 L11 6 L6 11 L1 6 Z');
});

it.each([
  { min: 4, q1: 2, median: 3, q3: 4, max: 5 },
  { ...stats, q1: NaN }, { ...stats, outliers: [Infinity] }, { ...stats, n: -1 }, { ...stats, n: 1.5 },
  { ...stats, min: -2, max: 8 },
])('treats invalid box stats $min/$q1/$n as Unknown with a diagnostic', invalid => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ ...box, whisker: 'tukey', groups: [{ id: 'bad', label: 'Bad', stats: invalid }] });
  expect(screen.getByText('데이터 없음')).toBeVisible();
  expect(screen.getByText(/1개 미측정/)).toBeVisible();
  expect(error).toHaveBeenCalledWith(expect.stringContaining('invalid box statistics'));
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getAllByText('미측정')).toHaveLength(7);
});

it.each(['minMax', 'tukey'] as const)('uses caller-owned %s endpoints rather than substituting Tukey fences', async whisker => {
  mount({ ...box, whisker, groups: [{ id: 'a', label: 'Alpha', stats: { ...stats, min: 0, max: 6 } }] }); await screen.findByRole('img');
  const series = (plot.option as { series: { itemStyle?: { color: string }; data: { value: number[] }[] }[] }).series;
  expect(itemAt(itemAt(series, 0)?.data, 0).value).toEqual([0, 2, 3, 4, 6]);
  expect(series[2]?.itemStyle?.color).toBe(readColorToken('chart-median-on-fill'));
  expect(screen.getByText(whisker === 'tukey' ? /수염: 1.5×IQR/ : /수염: 최소–최대/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getByText('미측정')).toBeVisible();
});

it('cycles four box fill/stroke pairs, drops duplicate group IDs and uses neutral references', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ ...box, groups: [...Array.from({ length: 5 }, (_, i) => ({ id: String(i), label: `G${i}`, stats })), { id: '0', label: 'Duplicate', stats }], referenceLines: [{ value: 3, label: 'Reference' }] }); await screen.findByRole('img');
  const series = (plot.option as { series: { data: { itemStyle: { color: string; borderColor: string } }[]; markLine: { lineStyle: { color: string }; data: unknown[] } }[] }).series;
  expect(series[0]?.data).toHaveLength(5);
  expect(itemAt(itemAt(series, 0)?.data, 4).itemStyle).toMatchObject({ color: readColorToken('chart-series-1'), borderColor: readColorToken('chart-series-1-stroke') });
  expect(series[0]?.markLine.lineStyle.color).toBe(readColorToken('text-secondary'));
  expect(series[0]?.markLine.data).toEqual([{ name: 'Reference', yAxis: 3 }]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('duplicate ID'));
});

it('sorts Pareto ties stably and drops negatives, non-finite values and later duplicate IDs', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ kind: 'pareto', items: [{ id: 'a', label: 'A', value: 1 }, { id: 'b', label: 'B', value: 2 }, { id: 'c', label: 'C', value: 2 }, { id: 'a', label: 'Duplicate', value: 10 }, { id: 'bad', label: 'Bad', value: -1 }, { id: 'inf', label: 'Infinity', value: Infinity }] }); await screen.findByRole('img');
  expect((plot.option as { xAxis: { data: string[] } }).xAxis.data).toEqual(['B', 'C', 'A']);
  expect((plot.option as { series: { data: number[] }[] }).series[1]?.data).toEqual([40, 80, 100]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('duplicate ID'));
  expect(error).toHaveBeenCalledWith(expect.stringContaining('negative or non-finite'));
});

it.each([NaN, Infinity, 0, -1, 1.1])('diagnoses invalid target %s and uses neutral 80 percent reference', async cumulativeTarget => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ ...pareto, cumulativeTarget }); await screen.findByRole('img');
  const option = plot.option as { yAxis: { min: number; max?: number }[]; series: { markLine?: { data: unknown[] } }[] };
  expect(option.yAxis[0]?.min).toBe(0); expect(option.yAxis[1]).toMatchObject({ min: 0, max: 100 });
  expect(option.series[1]?.markLine?.data).toEqual([{ name: '80%', yAxis: 80 }]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('invalid Pareto target'));
});

it.each([{ cap: 2.9, length: 2 }, { cap: -1, length: 2 }, { cap: NaN, length: 10 }, { cap: Infinity, length: 10 }, { cap: 30, length: 12 }])('resolves Pareto cap $cap to $length displayed rows', async ({ cap, length }) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mount({ kind: 'pareto', maxItems: cap, items: Array.from({ length: 12 }, (_, i) => ({ id: String(i), label: `I${i}`, value: 12 - i })) }); await screen.findByRole('img');
  expect((plot.option as { series: { data: unknown[] }[] }).series[0]?.data).toHaveLength(length);
});

it('formats Pareto cumulative percentages from unrounded values', async () => {
  mount({ kind: 'pareto', items: ['a', 'b', 'c'].map(id => ({ id, label: id, value: 1 })) }); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table'); expect(table).toHaveTextContent('33.3'); expect(table).toHaveTextContent('66.7'); expect(table).toHaveTextContent('100.0'); expect(table.querySelector('tbody')).not.toHaveTextContent('%');
});

it.each<ChartSpec>([{ ...scatter, points: [{ id: 'a', x: null, y: 1 }] }, { ...box, groups: [{ id: 'a', label: 'A', stats: null }] }, { ...pareto, items: [{ id: 'a', label: 'A', value: 0 }] }, { ...scatter, points: [] }, { ...box, groups: [] }, { ...pareto, items: [] }])('retains summary and table path for empty/all-unknown $kind', spec => {
  mount(spec); expect(screen.getByText('데이터 없음')).toBeVisible(); expect(screen.queryByRole('img')).toBeNull();
  const region = screen.getByRole('region', { name: 'Chart' }); expect(document.getElementById(region.getAttribute('aria-describedby')!)).toHaveTextContent(spec.kind === 'boxPlot' ? '수염' : 'ea');
  expect(region).not.toHaveTextContent('도달');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' })); expect(screen.getByRole('table')).toBeVisible();
});

it.each([scatter, box, pareto])('gates $kind CSV on feature and an active route', async spec => {
  const view = mount(spec, false); await screen.findByRole('img');
  expect(screen.queryByRole('button', { name: '내보내기' })).toBeNull(); view.unmount();
  mount(spec, true, false); await screen.findByRole('img');
  expect(screen.queryByRole('button', { name: '내보내기' })).toBeNull();
});

it.each<{ spec: ChartSpec; expected: string }>([
  { spec: { ...scatter, points: [{ id: 'a', x: 1, y: 2 }, { id: 'b', x: null, y: null }] }, expected: '# Chart · scopeId=MEM · from= · to= · unit=ea\r\nID,이름,그룹,X (s),Y (ea)\r\na,a,기본 그룹,1,2\r\nb,b,기본 그룹,미측정,미측정\r\n' },
  { spec: { ...box, groups: [{ id: 'a', label: 'A', stats: { ...stats, outliers: [8, 9] } }, { id: 'b', label: 'B', stats: null }] }, expected: '# Chart · scopeId=MEM · from= · to= · unit=ea\r\n그룹,Min (ea),Q1 (ea),중앙값 (ea),Q3 (ea),Max (ea),n,이상치 (ea)\r\nA,1,2,3,4,5,미측정,"[8,9]"\r\nB,미측정,미측정,미측정,미측정,미측정,미측정,미측정\r\n' },
  { spec: { ...pareto, maxItems: 2, items: [{ id: 'a', label: 'A', value: 3 }, { id: 'b', label: 'B', value: 2 }, { id: 'c', label: 'C', value: 1 }] }, expected: '# Chart · scopeId=MEM · from= · to= · unit=ea\r\n이름,값 (ea),누적 %\r\nA,3,50\r\n기타,3,100\r\n' },
])('exports the $spec.kind table projection including unknown/synthetic/outlier values', async ({ spec, expected }) => {
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:test'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL); vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    mount(spec, true); await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    const text = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsText(itemAt(blobs, 0)); });
    expect(text).toBe(expected);
    // The CSV keeps numbers as numbers with the unit in the header (#2028 SHE-19), so it has one line per table row, not the cell text.
    expect(text.trimEnd().split('\r\n').length - 2).toBe(within(table).getAllByRole('row').length - 1);
    // The shared download helper revokes the blob URL after the click settles; wait so it runs against this stub.
    await vi.waitFor(() => expect(DownloadURL.revokeObjectURL).toHaveBeenCalledWith('blob:test'), { timeout: 2000 });
  } finally { vi.unstubAllGlobals(); }
});

it.each(['ko', 'en'])('names box tooltip statistics in %s and preserves all data in the keyboard table', async lang => {
  mount(box); await screen.findByRole('img');
  if (lang === 'en') fireEvent.click(screen.getByRole('button', { name: 'english' }));
  const tooltip = (plot.option as { tooltip: { renderMode: string; formatter: (p: { seriesIndex: number; dataIndex: number }) => string } }).tooltip;
  expect(tooltip.renderMode).toBe('html');
  const text = tooltip.formatter({ seriesIndex: 0, dataIndex: 0 });
  expect(text).toContain(lang === 'ko' ? '그룹: Alpha' : 'Group: Alpha');
  expect(text).toContain(lang === 'ko' ? '중앙값: 3 ea' : 'Median: 3 ea');
  expect(text).toContain(lang === 'ko' ? 'n: 미측정' : 'n: Not measured');
});

it('replays a scatter brush activated before the lazy renderer supplies its instance', async () => {
  const view = mount(scatter); await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const dispatchAction = vi.fn();
  RealPlot = props => <EChartImpl {...props} onInit={instance => {
    instance.dispatchAction = dispatchAction;
  }} />;
  view.update(scatter);
  expect(dispatchAction).toHaveBeenCalledWith({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } }, { silent: true });
});

it('does not carry a heatmap coordinate selection into a matching new-kind row ID', async () => {
  const view = mount({ kind: 'heatmap', xLabels: ['scatter'], yLabels: ['a'], cells: [{ x: 'scatter', y: 'a', value: 1 }] });
  await screen.findByRole('img'); click(0, 0);
  expect(selection()).toHaveTextContent('1칸 선택');
  view.update(scatter);
  expect(selection()).toHaveTextContent('선택 없음');
});


it('hides the scatter ECharts toolbox while keeping the header drag toggle', async () => {
  mount(scatter); await screen.findByRole('img');
  expect(plot.option).toMatchObject({ toolbox: { show: false } });
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'true');
});

it('keeps scatter vertical reference labels horizontal inside the top of the grid and centres the x-axis name', async () => {
  mount({ ...scatter, referenceLines: [{ axis: 'x', value: 2, label: 'Target' }, { axis: 'y', value: 3, label: 'Y target' }] });
  await screen.findByRole('img');
  expect(plot.option).toMatchObject({
    grid: { bottom: 56 }, xAxis: { name: 'X (s)', nameLocation: 'middle', nameGap: 32 },
    series: [{ markLine: { data: [
      { name: 'Target', xAxis: 2, label: { position: 'end', rotate: 0, offset: [0, 8], verticalAlign: 'top' } },
      { name: 'Y target', yAxis: 3 },
    ] } }],
  });
});

it.each([
  { refs: [], expectedX: [58, 102], expectedY: [9, 31] },
  { refs: [{ axis: 'x' as const, value: 140, label: 'Upper' }, { axis: 'y' as const, value: -10, label: 'Lower' }], expectedX: [56, 144], expectedY: [-12, 32] },
])('pads scatter value axes around data and includes outside references: $expectedX', async ({ refs, expectedX, expectedY }) => {
  mount({ ...scatter, points: [{ id: 'a', x: 60, y: 10 }, { id: 'b', x: 100, y: 30 }], referenceLines: refs });
  await screen.findByRole('img');
  type Axis = { scale: boolean; min: (extent: { min: number; max: number }) => number; max: (extent: { min: number; max: number }) => number };
  const option = plot.option as { xAxis: Axis; yAxis: Axis };
  expect(option.xAxis.scale).toBe(true); expect(option.yAxis.scale).toBe(true);
  expect([option.xAxis.min({ min: 60, max: 100 }), option.xAxis.max({ min: 60, max: 100 })]).toEqual(expectedX);
  expect([option.yAxis.min({ min: 10, max: 30 }), option.yAxis.max({ min: 10, max: 30 })]).toEqual(expectedY);
});

it.each([
  {
    kind: 'scatter',
    atCapKo: /^0 · Alpha, 1 · Beta, 2 · Gamma · 3개 선택$/,
    overflowKo: /^5개 선택 · 0 · Alpha, 1 · Beta, 2 · Gamma 외 2개$/,
    overflowEn: /^5 selected · 0 · Alpha, 1 · Beta, 2 · Gamma \+2 more$/,
  },
  {
    kind: 'pareto',
    atCapKo: /^Alpha, Beta, Gamma · 3개 선택$/,
    overflowKo: /^5개 선택 · Alpha, Beta, Gamma 외 2개$/,
    overflowEn: /^5 selected · Alpha, Beta, Gamma \+2 more$/,
  },
])('keeps the exact count and at most three $kind labels in both languages', async ({ kind, atCapKo, overflowKo, overflowEn }) => {
  const items = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((label, i) => ({ id: String(i), label, value: 5 - i, x: i, y: i }));
  mount(kind === 'scatter' ? { ...scatter, points: items } : { kind: 'pareto', items });
  await screen.findByRole('img');
  for (let i = 0; i < 3; i++) click(0, i);
  expect(selection()).toHaveTextContent(atCapKo);
  click(0, 3); click(0, 4);
  expect(selection()).toHaveTextContent(overflowKo);
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(screen.getByRole('region', { name: 'Selection summary' })).toHaveTextContent(overflowEn);
});

it.each(['ko', 'en'])('marks an unknown box slot at its category centre and uses the no-data legend swatch in %s', async lang => {
  mount({ ...box, groups: [itemAt(box.groups, 0), { id: 'missing', label: 'Missing', stats: null }, itemAt(box.groups, 1)] });
  await screen.findByRole('img');
  if (lang === 'en') fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(plot.option).toMatchObject({
    yAxis: [{ type: 'value' }, { show: false, min: 0, max: 1 }],
    series: [{}, {}, {}, {
      type: 'custom', yAxisIndex: 1, silent: true, data: [[1, 0.5]],
    }, {
      type: 'scatter', yAxisIndex: 1, symbolSize: 0, silent: true,
      label: { show: true, position: 'inside', formatter: lang === 'ko' ? '미측정' : 'Not measured' }, data: [[1, 0.5]],
    }],
  });
  const legend = screen.getByRole('list', { name: lang === 'ko' ? '범례' : 'Legend' });
  const missing = within(legend).getByText(lang === 'ko' ? '미측정' : 'Not measured').querySelector('rect');
  expect(missing).toHaveAttribute('fill', readColorToken('chart-no-data'));
  expect(missing).toHaveAttribute('stroke', readColorToken('chart-no-data-pattern'));
  expect(missing).toHaveAttribute('stroke-dasharray', '3 2');
});

it.each<ChartSpec>([
  { kind: 'heatmap', xLabels: ['A'], yLabels: ['B'], cells: [{ x: 'A', y: 'B', value: 1 }] },
  { kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 1 }] }, scatter, box, pareto,
])('uses the shared checkbox with Space and canvas selection sharing state for $kind', async spec => {
  const user = userEvent.setup();
  mount(spec); await screen.findByRole('img');
  await user.click(screen.getByRole('button', { name: '표로 보기' })); await user.tab();
  const checkbox = screen.getAllByRole('checkbox')[0];
  expect(checkbox?.tagName).toBe('BUTTON');
  expect(checkbox).toHaveAccessibleName(/^선택 /); expect(checkbox).toHaveFocus();
  await user.keyboard(' '); expect(checkbox).toBeChecked();
  expect(selection()).not.toHaveTextContent('선택 없음');
  click(0, 0); expect(checkbox).not.toBeChecked();
  expect(selection()).toHaveTextContent('선택 없음');
});

it('omits the x-axis title and tightens grid when scatter sets xTitle: false while keeping xLabel in tooltip and table', async () => {
  const user = userEvent.setup();
  mount({ ...scatter, xLabel: '시작', xTitle: false });
  await screen.findByRole('img');
  const option = plot.option as { xAxis: { name?: string }; grid: { top?: number; bottom?: number }; tooltip?: { formatter?: (p: unknown) => string } };
  expect(option.xAxis.name).toBe('');
  expect(option.grid.top).toBe(24);
  expect(option.grid.bottom).toBe(24);
  const tip = option.tooltip?.formatter?.({ seriesIndex: 0, dataIndex: 0 });
  expect(tip).toContain('시작');
  await user.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('columnheader', { name: /시작/ })).toBeInTheDocument();
});

it.each([true, false])('lets the legend caption use the free width only when the scatter shares a Timeline view (%s)', async paired => {
  const full = '23:45:17–23:51:15의 1,516건 · 구간 전 시작 12건 제외';
  render(<I18nProvider><AnalysisChart chartId="cap" title="Scatter" unit="s" chrome="standard" legendCaption={full}
    spec={{ kind: 'scatter', xType: 'time', xLabel: 'Start', yLabel: 'Length', ...(paired && { timeView: new TimelineViewStore() }), points: [{ id: 'a', x: 1, y: 2 }] }} /></I18nProvider>);
  await screen.findByRole('img');
  const captionEl = screen.getByText(full);
  expect(captionEl.className.includes('max-w-56')).toBe(!paired);
  expect(captionEl.className).toContain('truncate');
  expect(captionEl).toHaveAttribute('title', full);
});

it('paints soft scatter groups with the timeline soft shade in both legend and canvas', async () => {
  mount({
    kind: 'scatter', xUnit: 's', xLabel: '시작', yLabel: '길이',
    groups: [
      { id: 'pump', label: 'Pumping', color: 'chart-series-3' },
      { id: 'vent', label: 'Vent', color: 'chart-series-3', soft: true },
    ],
    points: [
      { id: 'p1', x: 1, y: 10, group: 'pump' },
      { id: 'p2', x: 2, y: 20, group: 'vent' },
    ],
  });
  await screen.findByRole('img');
  const option = plot.option as { series: { data: { itemStyle: { color: string } }[] }[] };
  const pumpColor = option.series[0]?.data[0]?.itemStyle.color;
  const ventColor = option.series[1]?.data[0]?.itemStyle.color;
  expect(pumpColor).toBeTruthy();
  expect(ventColor).toBeTruthy();
  expect(ventColor).not.toBe(pumpColor);
  const legend = screen.getByRole('list', { name: '범례' });
  const pumpSwatch = within(legend).getByText('Pumping').querySelector('circle');
  const ventSwatch = within(legend).getByText('Vent').querySelector('circle');
  expect(ventSwatch?.getAttribute('fill')).not.toBe(pumpSwatch?.getAttribute('fill'));
});
