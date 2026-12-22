import { useState, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { AnalysisChart, type AnalysisChartProps } from '../AnalysisChart';
import { CHART_HEIGHTS, CHART_MARKS } from '../chartMarks';
import type { EChartProps } from '../EChart';
import type { SankeyOutline } from '../sankeySeries';
import type { SankeySelection, SankeySpec } from '../sankeySpec';
import { mount } from './test-support';

await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
const { default: EChartImpl } = await vi.importActual<typeof import('../EChartImpl')>('../EChartImpl');
let plot: EChartProps;
let RealPlot: ComponentType<EChartProps> | undefined;
vi.mock('../EChartImpl', () => ({
  loadSankeySeries: () => import('../sankeySeries'),
  default: (props: EChartProps) => {
    plot = props;
    return RealPlot ? <RealPlot {...props} /> : <div role="img" aria-label={props.ariaLabel} />;
  },
}));
const files: Blob[] = [];
vi.mock('../../table/download', async original => ({ ...await original<object>(), downloadBlob: (blob: Blob) => { files.push(blob); } }));

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => { consoleError = vi.spyOn(console, 'error').mockImplementation(() => {}); files.length = 0; });
afterEach(() => { cleanup(); RealPlot = undefined; vi.restoreAllMocks(); });

type Data = { name: string; value: number; itemStyle: { color: string; borderColor?: string; borderWidth: number; opacity: number }; label: { formatter: string } };
type Link = { source: string; target: string; value: number; lineStyle: { color: string; opacity: number } };
/** The marks, each with the outline drawn on it. */
const series = () => {
  const [marks = { data: [], links: [], outlines: [] }] = (plot.option as { series: { data: Data[]; links: Link[]; outlines: SankeyOutline[] }[] }).series;
  return { ...marks, data: marks.data.map((mark, i): Data => { const { lineWidth: borderWidth = 0, stroke: borderColor } = marks.outlines.find(({ dataType, dataIndex }) => dataType === 'node' && dataIndex === i)?.style ?? {}; return { ...mark, itemStyle: { ...mark.itemStyle, borderWidth, borderColor } }; }) };
};
/** Node at a column by the plain words of its label. */
const words = (text: string) => text.replace(/\{\w+\|([^}]*)\}/g, '$1');
const nodeAt = (label: string, column?: number) => {
  const index = series().data.findIndex(d => words(d.label.formatter).startsWith(label) && (column === undefined || (d as unknown as { depth: number }).depth === column));
  if (index < 0) throw new Error(`no node «${label}»: ${series().data.map(d => words(d.label.formatter)).join(' | ')}`);
  return index;
};
const fire = (event: string, params: object = {}) => { act(() => { plot.onEvents?.[event]?.({ componentType: 'series', seriesIndex: 0, ...params }, {} as never); }); };
const node = (label: string, column?: number) => ({ dataType: 'node', dataIndex: nodeAt(label, column) });
const link = (from: string, to: string) => {
  const name = (key: string) => words(series().data.find(d => d.name === key)?.label.formatter ?? '');
  return { dataType: 'edge', dataIndex: series().links.findIndex(l => name(l.source).startsWith(from) && name(l.target).startsWith(to)) };
};
const summary = () => screen.getByRole('region', { name: '선택 요약' });
const plotBox = () => screen.getByRole('group', { name: /방향키/ });
const tip = (params: object) => (plot.option as { tooltip: { formatter: (p: object) => string } }).tooltip.formatter({ componentType: 'series', ...params });

const items = [
  { id: 'a', label: '가람' }, { id: 'b', label: '나루' }, { id: 'hub', label: '허브' }, { id: 'fix', label: '수리' }, { id: 'out', label: '출하' },
];
/** 95 of the 275 units that ship pass «수리». */
const rework: SankeySpec = {
  kind: 'sankey', items, paths: [
    { steps: ['a', 'hub', 'out'], value: 180 },
    { steps: ['a', 'hub', 'fix', 'hub', 'out'], value: 5 },
    { steps: ['b', 'fix', 'out'], value: 95 },
  ],
};
const slots = (patch: Partial<SankeySpec> = {}): SankeySpec => ({
  kind: 'sankey', items, parts: { label: 'Slot' }, paths: [
    { steps: [{ item: 'a', part: '1' }, 'hub', { item: 'b', part: '1' }], value: 30 },
    { steps: [{ item: 'a', part: '2' }, 'hub', { item: 'b', part: '2' }], value: 50 },
    { steps: ['a', 'hub', { item: 'b', part: '2' }], value: 20 },
  ], ...patch,
} as SankeySpec);

const standalone = (spec: SankeySpec, props: Partial<AnalysisChartProps> = {}) => {
  const wrap = (next: SankeySpec, more = props) => <I18nProvider><AnalysisChart chartId="flow" title="흐름" unit="건" spec={next} {...more} /></I18nProvider>;
  const view = render(wrap(spec));
  return { ...view, update: (next: SankeySpec, more = props) => { view.rerender(wrap(next, more)); } };
};
const ready = () => screen.findByRole('img');

describe('AnalysisChart sankey', () => {
  it('draws a node per step and item, repeats in the colour of the item and named by visit', async () => {
    standalone(rework); await ready();
    expect(words(series().data[nodeAt('허브', 1)]?.label.formatter ?? '')).toBe('허브  185 건 · 66.1%');
    const again = series().data[nodeAt('허브 · 2번째', 3)];
    expect(again?.itemStyle.color).toBe(series().data[nodeAt('허브', 1)]?.itemStyle.color);
    expect(screen.getByText(/서로 다른 경로 3개/)).toBeVisible();
    expect(screen.getByText(/서로 더하지 않습니다/)).toBeVisible();
  });

  it.each([['quiet', undefined], ['quiet', 'quiet'], ['source', 'source']] as const)('look %s (declared %s) differs in the ribbons at rest only', async (look, ribbonColor) => {
    standalone({ ...rework, ribbonColor }); await ready();
    const [ribbon] = series().links;
    const source = series().data.find(d => d.name === ribbon?.source);
    expect(ribbon?.lineStyle.color).toBe(look === 'source' ? source?.itemStyle.color : readColorToken('border-control'));
    expect(source?.itemStyle.color).toBe(readColorToken('chart-series-1'));
    fire('mouseover', node('수리', 1));
    const lit = series().links.find(l => l.source === series().data[nodeAt('수리', 1)]?.name);
    expect(lit?.lineStyle).toMatchObject({ color: series().data[nodeAt('수리', 1)]?.itemStyle.color, opacity: 0.45 });
  });

  it('lights only the units that pass the item, and keeps its other places in full colour', async () => {
    standalone({ kind: 'sankey', items, paths: [{ steps: ['a', 'hub', 'out', 'b'], value: 180 }, { steps: ['fix', 'hub', 'out', 'b'], value: 95 }, { steps: ['b', 'fix'], value: 5 }] }); await ready();
    const before = series().data.map(d => d.value);
    fire('mouseover', node('수리', 0));
    const hub = series().data[nodeAt('허브', 1)]?.name;
    const onward = series().links.filter(l => l.source === hub);
    expect(onward.map(l => [l.value, l.lineStyle.opacity > 0.4])).toEqual([[95, true], [180, false]]);
    expect(series().data.map(d => d.value)).toEqual(before);
    expect(series().data[nodeAt('수리', 1)]?.itemStyle).toMatchObject({ opacity: 1, borderWidth: 0 });
    fire('mouseout', node('수리', 0));
    expect(series().links.filter(l => l.source === hub)).toHaveLength(1);
  });

  it('pins an item and a ribbon, sends the selection and clears with Escape', async () => {
    const onSelectedChange = vi.fn<(s: SankeySelection | null) => void>();
    standalone({ ...rework, onSelectedChange }); await ready();
    fire('click', node('허브 · 2번째', 3));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'hub', step: 4 });
    expect(summary()).toHaveTextContent('4단계 · 허브 · 2번째 · 5 건 · 전체 280 건의 1.8%');
    expect(series().data[nodeAt('허브 · 2번째', 3)]?.itemStyle).toMatchObject({ borderColor: readColorToken('chart-selection-outline'), borderWidth: CHART_MARKS.selectionRingWidth });
    fireEvent.keyDown(plotBox(), { key: 'Escape' });
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
    fire('click', link('가람', '허브'));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'flow', from: { item: 'a', step: 1 }, to: { item: 'hub', step: 2 } });
    expect(summary()).toHaveTextContent('가람 → 허브');
    fire('click', link('가람', '허브'));
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
  });

  it('never sends a synthetic item on', async () => {
    const onSelectedChange = vi.fn(); const onChange = vi.fn();
    const long: SankeySpec = { kind: 'sankey', items, onSelectedChange, maxSteps: 2, minShare: 0.1, paths: [
      { steps: ['hub', 'a'], value: 50 }, { steps: ['hub', 'b', 'out'], value: 40 }, { steps: ['fix', 'a', 'out', 'hub'], value: 4 }, { steps: ['out', 'a'], value: 3 }] };
    standalone(long, { markSelection: { onChange } }); await ready();
    fire('click', node('기타 2개'));
    expect(summary()).toHaveTextContent('기타 2개');
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
    expect(onChange).toHaveBeenLastCalledWith([]);
    onSelectedChange.mockClear(); onChange.mockClear();
    fire('click', node('이후'));
    expect(series().data.some(d => words(d.label.formatter).startsWith('이후'))).toBe(false);
    fire('click', node('종료'));
    expect(onSelectedChange.mock.calls.every(([s]) => s === null)).toBe(true);
    expect(onChange.mock.calls.every(([keys]) => (keys as string[]).length === 0)).toBe(true);
  });

  it('follows markSelection.keys and hands back the key it was given', async () => {
    const seen: (readonly string[])[] = [];
    function Host() {
      const [keys, setKeys] = useState<readonly string[]>([]);
      return <I18nProvider><AnalysisChart chartId="flow" title="흐름" unit="건" spec={rework} markSelection={{ keys, onChange: next => { seen.push(next); setKeys(next); } }} /><button onClick={() => { setKeys([]); }}>outside</button></I18nProvider>;
    }
    render(<Host />); await ready();
    fire('click', node('나루', 0));
    expect(seen.at(-1)).toHaveLength(1);
    expect(summary()).toHaveTextContent('나루');
    fireEvent.click(screen.getByText('outside'));
    expect(summary()).not.toHaveTextContent('나루');
  });

  it('moves between items with the arrow keys, reads their value, pins with Enter', async () => {
    const onSelectedChange = vi.fn();
    standalone({ ...rework, onSelectedChange }); await ready();
    const box = plotBox();
    act(() => { box.focus(); });
    const live = screen.getByTestId('sankey-reading');
    expect(live).toHaveTextContent('1단계 · 가람 · 185 건');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(live).toHaveTextContent('1단계 · 나루 · 95 건');
    fireEvent.keyDown(box, { key: 'ArrowRight' });
    expect(live).toHaveTextContent('2단계 · 수리 · 95 건');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'fix', step: 2 });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
  });

  it('shows the focus ring for the keyboard only, and drops it at a press of the pointer', async () => {
    standalone(rework); await ready();
    const ringed = () => series().data.filter(d => d.itemStyle.borderWidth > 0).length;
    act(() => { plotBox().focus(); });
    expect(ringed()).toBe(1);
    fireEvent.pointerDown(plotBox());
    expect(ringed()).toBe(0);
  });

  it.each(['Enter', ' '])('keeps the keyboard target through a press of the pointer, so «%s» still acts on it', async key => {
    const onSelectedChange = vi.fn();
    standalone({ ...rework, onSelectedChange }); await ready();
    act(() => { plotBox().focus(); });
    fireEvent.keyDown(plotBox(), { key: 'ArrowRight' });
    fireEvent.pointerDown(plotBox()); fireEvent.pointerUp(plotBox());
    fireEvent.keyDown(plotBox(), { key });
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'hub', step: 2 });
  });

  it.each([
    ['item', () => node('나루', 0), { kind: 'item', item: 'b', step: 1 }],
    ['ribbon', () => link('가람', '허브'), { kind: 'flow', from: { item: 'a', step: 1 }, to: { item: 'hub', step: 2 } }],
  ] as const)('makes the %s the pointer picked the keyboard target', async (_, mark, selection) => {
    const onSelectedChange = vi.fn();
    standalone({ ...rework, onSelectedChange }); await ready();
    act(() => { plotBox().focus(); });
    fireEvent.pointerDown(plotBox());
    fire('mousedown', mark()); fire('mouseup', mark()); fire('click', mark());
    fireEvent.pointerUp(plotBox());
    fireEvent.keyDown(plotBox(), { key: 'Enter' });
    expect(onSelectedChange).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(plotBox(), { key: 'Enter' });
    expect(onSelectedChange).toHaveBeenLastCalledWith(selection);
  });

  it('brings the whole label of the item the keyboard reached into view', async () => {
    standalone({ kind: 'sankey', items, paths: [{ steps: Array.from({ length: 12 }, (_, i) => (i % 2 ? 'a' : 'b')), value: 3 }], maxSteps: 12 }); await ready();
    const box = plotBox();
    Object.defineProperty(box, 'clientWidth', { configurable: true, value: 300 });
    act(() => { box.focus(); });
    for (let i = 0; i < 6; i += 1) fireEvent.keyDown(box, { key: 'ArrowRight' });
    const { left, width, data, nodeWidth } = (plot.option as { series: [{ left: number; width: number; nodeWidth: number; data: { localX: number }[] }] }).series[0];
    const start = left + (data[6]?.localX ?? 0) * width;
    const canvas = Number.parseFloat((box.firstElementChild as HTMLElement).style.width);
    // The label budget ends at the side padding in the last column.
    const label = canvas - left - (left + width);
    expect(box.scrollLeft + 300).toBeGreaterThanOrEqual(start + nodeWidth + label);
  });

  it('extends the steps and Reset folds them again', async () => {
    standalone({ ...rework, maxSteps: 2 }); await ready();
    const headings = () => (plot.option as { graphic: { type: string; style: { text?: string } }[] }).graphic.filter(({ type }) => type === 'text').map(g => g.style.text);
    expect(headings()).toEqual(['1단계', '2단계', '이후']);
    fireEvent.click(screen.getByRole('button', { name: '단계 더 보기' }));
    expect(headings()).toContain('4단계');
    fireEvent.click(screen.getByRole('button', { name: '모든 단계' }));
    expect(headings()).toContain('5단계');
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(headings()).toEqual(['1단계', '2단계', '이후']);
  });
});

describe('AnalysisChart sankey parts', () => {
  it('splits the pinned node and joins it back from the summary', async () => {
    const onSelectedChange = vi.fn();
    standalone(slots({ onSelectedChange })); await ready();
    fire('click', node('허브'));
    expect(within(summary()).queryByRole('button', { name: /나누기/ })).toBeNull();
    fire('click', node('가람'));
    fireEvent.click(within(summary()).getByRole('button', { name: 'Slot별로 나누기' }));
    const parts = series().data.filter(d => (d as unknown as { depth: number }).depth === 0);
    expect(parts.map(d => words(d.label.formatter))).toEqual(['Slot 1  30 건 · 30%', 'Slot 2  50 건 · 50%', '미지정  20 건 · 20%']);
    expect(new Set(parts.map(d => d.itemStyle.color)).size).toBe(1);
    // The other item with parts is not split.
    expect(words(series().data[nodeAt('나루')]?.label.formatter ?? '')).toContain('100 건');
    fire('click', node('Slot 2'));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'a', step: 1, part: '2' });
    fire('click', node('미지정'));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'a', step: 1, part: null });
    fireEvent.click(within(summary()).getByRole('button', { name: '합치기' }));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'a', step: 1 });
    expect(words(series().data[nodeAt('가람')]?.label.formatter ?? '')).toContain('100 건');
  });

  it('starts split where the menu says and Reset returns there', async () => {
    standalone(slots({ parts: { label: 'Slot', split: [{ item: 'b', step: 3 }] } })); await ready();
    fire('click', node('Slot 1'));
    fireEvent.click(within(summary()).getByRole('button', { name: '합치기' }));
    expect(() => nodeAt('Slot 1')).toThrow();
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(nodeAt('Slot 1')).toBeGreaterThan(0);
  });
});

describe('AnalysisChart sankey table and CSV', () => {
  it('lists the distinct paths first, selects one from its row, and exports the same rows', async () => {
    const onSelectedChange = vi.fn();
    mount({ ...rework, onSelectedChange }, true); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const [paths] = screen.getAllByRole('table');
    if (!paths) throw new Error('no table');
    const shown = within(paths).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').slice(0, 3).map(cell => cell.textContent));
    expect(shown).toEqual([['가람 → 허브 → 출하', '180', '64.3%'], ['나루 → 수리 → 출하', '95', '33.9%'], ['가람 → 허브 → 수리 → 허브 → 출하', '5', '1.8%']]);
    fireEvent.click(within(paths).getAllByRole('checkbox')[1] as HTMLElement);
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'path', steps: [{ item: 'b', step: 1 }, { item: 'fix', step: 2 }, { item: 'out', step: 3 }] });
    expect(series().links.filter(l => l.lineStyle.opacity > 0.4).map(l => l.value)).toEqual([95, 95]);
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    const text = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => { resolve(String(reader.result)); }; reader.readAsText(files[0] as Blob); });
    const lines = text.trim().split(/\r?\n/);
    const tableRows = screen.getAllByRole('table').reduce((sum, table) => sum + within(table).getAllByRole('row').length - 1, 0);
    expect(lines).toHaveLength(2 + tableRows);
    expect(lines.slice(2, 5).map(line => line.split(',').slice(-3))).toEqual([['가람 → 허브 → 출하', '180', '64.3'], ['나루 → 수리 → 출하', '95', '33.9'], ['가람 → 허브 → 수리 → 허브 → 출하', '5', '1.8']]);
  });
});

describe('AnalysisChart sankey rows of a group', () => {
  it('lists «기타» without a checkbox, and still picks a named item and a path from their rows', async () => {
    const onSelectedChange = vi.fn();
    standalone({ kind: 'sankey', items, onSelectedChange, paths: [{ steps: ['a'], value: 98 }, { steps: ['b'], value: 1 }, { steps: ['hub'], value: 1 }] }); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const row = (table: string, name: RegExp) => within(screen.getByRole('table', { name: table })).getByRole('row', { name });
    expect(within(row('단계별 항목', /기타 2개/)).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(row('단계별 항목', /가람/)).getByRole('checkbox'));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'a', step: 1 });
    fireEvent.click(within(row('경로 분포', /나루/)).getByRole('checkbox'));
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'path', steps: [{ item: 'b', step: 1 }] });
  });

  it('lists the grouped parts of a split item without a checkbox', async () => {
    standalone({ kind: 'sankey', items, maxItemsPerStep: 2, parts: { label: 'Slot', split: [{ item: 'a' }] }, paths: ['1', '2', '3', '4'].map((part, i) => ({ steps: [{ item: 'a', part }], value: 10 - i })) }); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table', { name: '단계별 항목' })).getAllByRole('row').slice(1);
    expect(rows.map(own => [/기타/.test(own.textContent ?? ''), within(own).queryByRole('checkbox') !== null])).toEqual([[false, true], [false, true], [true, false]]);
  });
});

describe('AnalysisChart sankey totals', () => {
  it('draws a cycle as leaving and arriving, says so, and lights only the flows that touch', async () => {
    const onSelectedChange = vi.fn();
    standalone({ kind: 'sankey', items, onSelectedChange, totals: [{ from: 'a', to: 'b', value: 30 }, { from: 'b', to: 'a', value: 20 }, { from: 'a', to: 'a', value: 10 }] }); await ready();
    expect(screen.getByText(/왼쪽은 출발, 오른쪽은 도착/)).toBeVisible();
    fire('click', node('가람', 0));
    expect(summary()).toHaveTextContent('이동 전체 60 건의 66.7%');
    expect(summary()).toHaveTextContent('이 항목에 닿는 흐름만');
    expect(series().links.filter(l => l.lineStyle.opacity > 0.4).map(l => l.value).sort((x, y) => x - y)).toEqual([10, 30]);
    expect(onSelectedChange).toHaveBeenLastCalledWith({ kind: 'item', item: 'a' });
    expect(screen.queryByText(/서로 다른 경로/)).toBeNull();
  });

  it('draws a cycle and a return with the real engine', async () => {
    RealPlot = EChartImpl;
    const view = standalone({ kind: 'sankey', items, totals: [{ from: 'a', to: 'b', value: 3 }, { from: 'b', to: 'a', value: 2 }, { from: 'b', to: 'b', value: 1 }] });
    expect(await screen.findByRole('img')).toBeInTheDocument();
    view.update(rework);
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(screen.queryByText(/차트를 그릴 수 없/)).toBeNull();
    // An unregistered series is only a console message in ECharts, and an empty plot.
    expect(consoleError.mock.calls.flat().join(' ')).not.toMatch(/sankey|cycle|DAG/i);
  });
});

describe('AnalysisChart sankey input and states', () => {
  it('states what was left out and names it for the developer', async () => {
    standalone({ ...rework, paths: [...rework.paths ?? [], { steps: ['a'], value: -1 }, { steps: [], value: 3 }, { steps: ['ghost'], value: 3 }, { steps: ['a'], value: Number.NaN }] }); await ready();
    expect(screen.getByText(/입력 4개 제외/)).toHaveTextContent('0보다 큰 수가 아닌 값 2, 빈 경로 1, 알 수 없는 항목 1');
    expect(consoleError.mock.calls.flat().join(' ')).toMatch(/ghost/);
  });

  it.each([[[]], [[{ steps: ['ghost'], value: 1 }]]])('shows the empty text for %j', async paths => {
    standalone({ kind: 'sankey', items, paths }, { emptyText: '비었습니다' });
    expect(await screen.findByText('비었습니다')).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('reads in English', async () => {
    window.localStorage.clear();
    mount(rework, true); await ready();
    fireEvent.click(screen.getByText('english'));
    expect(screen.getByText(/3 distinct paths/)).toBeVisible();
    fire('mouseover', node('허브 · visit 2', 3));
    expect(tip(node('허브 · visit 2', 3))).toContain('Step 4');
  });

  it('keeps the excluded note, the cycle note and the path count visible in a panel', async () => {
    const cycle = standalone({ kind: 'sankey', items, totals: [{ from: 'a', to: 'b', value: 3 }, { from: 'b', to: 'a', value: 2 }] }, { chrome: 'standard', size: 'fill' }); await ready();
    expect(screen.getAllByText(/왼쪽은 출발, 오른쪽은 도착/).some(el => !el.closest('.sr-only'))).toBe(true);
    cycle.unmount();
    standalone({ ...rework, paths: [...rework.paths ?? [], { steps: ['a'], value: 0 }] }, { chrome: 'standard', size: 'fill' }); await ready();
    expect(summary()).toHaveTextContent('서로 다른 경로 3개');
    expect(screen.getAllByText(/입력 1개 제외/).some(el => !el.closest('.sr-only'))).toBe(true);
  });
});

describe('AnalysisChart sankey selection across refreshes', () => {
  const totals = (first: number): SankeySpec => ({ kind: 'sankey', items, totals: [{ from: 'a', to: 'hub', step: first, value: 5 }, { from: 'hub', to: 'out', step: 3, value: 5 }] });
  /** The menu's own copy of the selection, and what the chart sent. */
  function hosted(spec: SankeySpec) {
    const seen: (readonly string[])[] = [];
    let show: (next: SankeySpec) => void = () => {};
    function Host() {
      const [keys, setKeys] = useState<readonly string[]>([]);
      const [shown, setShown] = useState(spec);
      show = setShown;
      return <I18nProvider><AnalysisChart chartId="flow" title="흐름" unit="건" spec={shown} markSelection={{ keys, onChange: next => { seen.push(next); setKeys(next); } }} /></I18nProvider>;
    }
    render(<Host />);
    return { seen, refresh: (next: SankeySpec) => { act(() => { show(next); }); } };
  }

  it('keeps the selection on the step, not on the column that shows it', async () => {
    const { seen, refresh } = hosted(totals(2)); await ready();
    fire('click', node('허브', 1));
    expect(summary()).toHaveTextContent('3단계 · 허브');
    // Step 1 is new, so every later step moves one column on.
    refresh({ ...totals(2), totals: [{ from: 'hub', to: 'hub', step: 1, value: 5 }, { from: 'a', to: 'hub', step: 2, value: 5 }, { from: 'hub', to: 'out', step: 3, value: 5 }] } as SankeySpec);
    expect(summary()).toHaveTextContent('3단계 · 허브');
    expect(seen).toHaveLength(1);
  });

  it('shows nothing selected when a refresh removes the mark, sends nothing, and Reset still clears it', async () => {
    const { seen, refresh } = hosted(rework); await ready();
    fire('click', node('수리', 1));
    refresh({ ...rework, paths: [{ steps: ['a', 'hub', 'out'], value: 180 }] } as SankeySpec);
    expect(summary()).not.toHaveTextContent('수리');
    expect(seen).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(seen.at(-1)).toEqual([]);
    refresh(rework);
    expect(summary()).not.toHaveTextContent('수리');
  });

  it('keeps an item split on its step when the columns shift', async () => {
    const at = (steps: number[]): SankeySpec => ({ kind: 'sankey', items, parts: { label: 'Slot' }, totals: steps.map(step => ({ from: 'a', to: { item: 'hub', part: String(step) }, step, value: 5 })) });
    const { refresh } = hosted(at([3])); await ready();
    fire('click', node('허브', 1));
    fireEvent.click(within(summary()).getByRole('button', { name: 'Slot별로 나누기' }));
    refresh(at([1, 3]));
    expect(nodeAt('Slot 3', 3)).toBeGreaterThan(0);
    expect(nodeAt('허브', 1)).toBeGreaterThan(0);
  });
});

describe('AnalysisChart sankey wording and controls', () => {
  it('draws the valid rows beside an endpoint that is missing, and counts the bad ones', async () => {
    const bad = [{ from: 'a', value: 1 }, { from: null, to: 'b', value: 1 }, { from: { part: '1' }, to: 'b', value: 1 }];
    standalone({ kind: 'sankey', items, totals: [{ from: 'a', to: 'b', value: 7 }, ...bad] } as unknown as SankeySpec); await ready();
    expect(series().links.map(l => l.value)).toEqual([7]);
    expect(screen.getByText(/입력 3개 제외/)).toHaveTextContent('항목이 없는 방문 3');
  });

  it('says why an item the menu asked to split stays whole', async () => {
    const uneven: SankeySpec = { kind: 'sankey', items, parts: { label: 'Slot', split: [{ item: 'hub' }] }, totals: [{ from: 'a', to: { item: 'hub', part: '1' }, value: 6 }, { from: 'hub', to: 'out', value: 6 }] };
    standalone(uneven); await ready();
    expect(screen.getByText('허브: Slot별로 들어온 양과 나간 양이 맞지 않아 나누지 않았습니다.')).toBeVisible();
    fire('click', node('허브'));
    expect(within(summary()).queryByRole('button', { name: /나누기/ })).toBeNull();
    expect(summary()).toHaveTextContent('나눌 수 없습니다');
  });

  it('says that an item can be split before it is selected', async () => {
    standalone(slots()); await ready();
    expect(summary()).toHaveTextContent('일부 항목은 선택한 뒤 Slot별로 나눌 수 있습니다.');
    expect(tip(node('가람'))).toContain('선택하면 Slot별로 나눌 수 있습니다');
    expect(tip(node('허브'))).not.toContain('나눌 수 있습니다');
    act(() => { plotBox().focus(); });
    expect(screen.getByTestId('sankey-reading')).toHaveTextContent('선택하면 Slot별로');
  });

  it('says when the path count tells parts apart', async () => {
    standalone(slots({ parts: { label: 'Slot', split: [{ item: 'a' }] } })); await ready();
    expect(screen.getByText(/서로 다른 경로 3개\(Slot 구분\)/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByRole('table', { name: '경로 분포(Slot 구분)' })).toBeVisible();
  });

  it('names its three tables', async () => {
    standalone(rework); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    for (const name of ['경로 분포', '단계별 항목', '이어지는 흐름']) expect(screen.getByRole('table', { name })).toBeVisible();
  });

  it('does not speak of steps where the data has none', async () => {
    const totals: SankeySpec = { kind: 'sankey', items, totals: [{ from: 'a', to: 'hub', value: 7 }, { from: 'hub', to: 'out', value: 5 }] };
    const view = standalone(totals); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(view.container).not.toHaveTextContent('단계');
    const [shown] = screen.getAllByRole('table');
    expect(within(shown as HTMLElement).getAllByRole('columnheader').map(cell => cell.textContent)[0]).toBe('항목');
  });

  it('does not speak of steps where columns without an order are folded', async () => {
    const deep: SankeySpec = { kind: 'sankey', items, maxSteps: 2, totals: [{ from: 'a', to: 'b', value: 7 }, { from: 'b', to: 'hub', value: 7 }, { from: 'hub', to: 'fix', value: 7 }, { from: 'fix', to: 'out', value: 7 }] };
    const view = standalone(deep); await ready();
    const rest = nodeAt('이후 3열');
    expect(tip({ dataType: 'node', dataIndex: rest })).toContain('누르면 열을 더 펼칩니다');
    expect(tip({ dataType: 'node', dataIndex: rest })).not.toContain('단계');
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    for (const name of ['열 더 보기', '모든 열']) {
      expect(view.container).not.toHaveTextContent('단계');
      fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(screen.getByRole('button', { name: '처음 2열' })).toBeVisible();
    expect(view.container).not.toHaveTextContent('단계');
    view.update(deep, { chrome: 'standard', size: 'fill' });
    expect(view.container.innerHTML).not.toContain('단계');
  });

  it('says that pressing the later steps shows more, and does not where no more can be drawn', async () => {
    const view = standalone({ ...rework, maxSteps: 2 }); await ready();
    expect(tip(node('이후'))).toContain('누르면 단계를 더 펼칩니다');
    view.update({ kind: 'sankey', items, maxSteps: 60, paths: [{ steps: Array.from({ length: 80 }, (_, i) => (i % 2 ? 'a' : 'b')), value: 1 }] });
    expect(tip(node('이후'))).not.toContain('펼칩니다');
  });

  it('puts the split sentence first in the compact card', async () => {
    standalone(slots(), { chrome: 'standard', size: 'fill' }); await ready();
    expect(summary().textContent).toMatch(/^일부 항목은 선택한 뒤 Slot별로 나눌 수 있습니다\. 서로 다른 경로 \d개/);
  });

  it('takes the shared height when the menu asks for none', async () => {
    standalone({ kind: 'sankey', items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, label: `I${i}` })), minShare: 0, paths: Array.from({ length: 8 }, (_, i) => ({ steps: [`i${i}`], value: i ? 1 : 1000 })) }); await ready();
    expect(plot.height).toBe(CHART_HEIGHTS.hero);
  });

  it('files units that ended under the step they ended after', async () => {
    standalone({ kind: 'sankey', items, paths: [{ steps: ['a', 'hub'], value: 3 }, { steps: ['a', 'hub', 'out'], value: 9 }] }); await ready();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const row = screen.getAllByRole('row').find(own => own.textContent?.includes('2단계에서 끝난 흐름'));
    expect(row).toBeDefined();
    expect(row).not.toHaveTextContent('3단계');
  });

  it('moves focus to the control beside «단계 더 보기» when that one goes', async () => {
    standalone({ ...rework, maxSteps: 3 }); await ready();
    const more = screen.getByRole('button', { name: '단계 더 보기' });
    act(() => { more.focus(); });
    fireEvent.click(more);
    expect(more).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '처음 3단계' })).toHaveFocus();
  });

  it('keeps the selected flow lit while the pointer reads another item', async () => {
    standalone(rework); await ready();
    fire('click', node('수리', 1));
    const lit = () => series().links.filter(l => l.lineStyle.opacity > 0.4).map(l => l.value);
    const before = lit();
    fire('mouseover', node('출하', 2));
    expect(lit()).toEqual(before);
    expect(tip(node('출하', 2))).toContain('선택한 흐름 95 건');
  });

  it('selects on a press whose shapes were redrawn between press and release', async () => {
    standalone(rework); await ready();
    const press = (from: object, to: object) => {
      fireEvent.pointerDown(plotBox());
      fire('mousedown', from); fire('mouseup', to);
      fireEvent.click(plotBox());
    };
    press(node('수리', 1), node('허브', 1));
    expect(summary()).toHaveTextContent('누르면 선택됩니다');
    press(node('수리', 1), node('수리', 1));
    expect(summary()).toHaveTextContent('2단계 · 수리');
    // When ECharts does send its click, the same press is not read twice.
    fireEvent.pointerDown(plotBox());
    fire('mousedown', node('나루', 0)); fire('mouseup', node('나루', 0)); fire('click', node('나루', 0));
    fireEvent.click(plotBox());
    expect(summary()).toHaveTextContent('1단계 · 나루');
    // A right press ends without a click, so the next click off a mark has nothing to finish.
    fireEvent.pointerDown(plotBox());
    fire('mousedown', node('수리', 1)); fire('mouseup', node('수리', 1));
    fireEvent.pointerDown(plotBox());
    fireEvent.click(plotBox());
    expect(summary()).toHaveTextContent('1단계 · 나루');
  });

  it.each([
    ['panel', { chrome: 'standard', size: 'fill' }, 'h-9'],
    ['card', {}, 'h-12'],
  ] as const)('keeps the summary of a %s at one height', async (_, look, height) => {
    standalone(rework, look); await ready();
    const before = summary().className;
    fire('click', node('수리', 1));
    expect(summary().className).toBe(before);
    // Text that needs more room scrolls inside, so the plot keeps its size under the pointer.
    expect(summary()).toHaveClass(height, 'overflow-y-auto');
    expect(summary()).not.toHaveClass('flex-wrap');
  });
});
