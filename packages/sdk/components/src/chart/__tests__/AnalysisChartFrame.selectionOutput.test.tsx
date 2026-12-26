import { frameOverrides } from '../__fixtures__/frameOverrides';
import { PlatformPage } from '../../archetypes/PlatformPage';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { AnalysisPanelAddContext, type AnalysisPanelAddition, type AnalysisPanelDraft, type PanelAddItem } from '../../workspace/PanelAdd';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';
import { PanelSettingsDrawer } from '../../workspace/PanelSettingsDrawer';
import { AnalysisSelectionChipZone } from '../../filters/AnalysisSelectionChipZone';
import { stubCompactTableGeometry } from '../../testing';
import * as visibleArea from '../../visibleArea';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useEffect, useId, useState, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import userEvent from '@testing-library/user-event';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, ANALYSIS_SELECTION_MAX_VALUES } from '@ap/kernel';
import { PaneScreenProvider, type PaneScreen } from '@ap/kernel/host';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { EQUIPMENT_SELECTION_DIMENSION, defineEndpoint, groupId, parseDateTime, spaceId, type AnalysisSelection, type ApiResponse, type MenuQuery, type PlatformAdapter, type ScopeCheck } from '@ap/contracts';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { Button, DetailPanelSlotProvider, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, SurfacePauseScope, useDetailPanelSlotHost } from '@ap/ui';
import type { EChartProps } from '../EChart';
import * as nextAnalysisBridge from '../NextAnalysisBridge';
import { toMs } from '../analysisChartShared';
import { itemAt } from '../../itemAt';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: true, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view', 'analytics:view']);
const none = async () => ({ data: null, assessments: [], trust: null, correlationId: 'fixture', outcome: 'empty' as const });
const adapter = testAdapter({ session: () => session, getEntity: none, listAnnotations: none, saveAnnotation: none });
const tree = (props: Partial<AnalysisChartFrameProps>) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
  <AnalysisChartFrame chartId="sel" title="Sel" series={[]} unit="s" {...frameOverrides(props)} /></PlatformProvider></I18nProvider>;
const summary = () => screen.getByRole('region', { name: '선택 요약' });
const brush = (range: [number, number]) => act(() => plot.onEvents?.brushEnd?.({ areas: [{ coordRange: range }] }, { dispatchAction: () => {} } as never));
const dataOf = (id: string) => (plot.option as unknown as { series: { id: string; data: unknown[] }[] }).series.find(s => s.id === id)!.data;
beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); });

const A: ChartSeries = { id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['a', 1], ['b', 2], ['c', 3]] };
const B: ChartSeries = { id: 'b', name: 'B', color: 'chart-series-3', kind: 'bar', points: [['a', 1], ['c', 3]] };

const output = { panelId: 'trend', key: 'range' };
const rangeRegistry = createRegistry({
  spaces: registry.spaces, groups: registry.groups,
  menus: registry.menus.map(menu => ({ ...menu, pageKeys: [output.key], contextResetKeys: [output.key], panels: [{
    id: output.panelId, title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'day', endpoints: [],
    outputs: [{ key: output.key, action: 'select', selection: { shape: 'range', dimension: 'date' } }],
  }] })),
});

it('creates a URL range with the chart form, edits it through the chip, and clears it from the chart', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const user = userEvent.setup();
  const series: ChartSeries[] = [{ ...A, points: [['c', 3], ['b', 2], ['a', 1]] }];
  const rowGroups = { header: 'Group', byCategory: new Map([['b', { group: 'B', label: 'Bravo' }]]) };
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisSelectionChipZone />
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" xType="category" orientation="horizontal" horizontal={{ rowGroups }} analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('img');
  const search = () => new URLSearchParams(window.location.search);
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: '구간 시작' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '선택' }));
  expect(search().get('range')).toBe('c/a');
  expect(within(summary()).queryByRole('combobox', { name: '구간 시작' })).toBeNull();
  const chip = screen.getByRole('button', { name: 'date c – a' });
  chip.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('dialog')).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(chip);
  await user.keyboard('{Enter}');
  const picker = screen.getByRole('dialog');
  fireEvent.click(itemAt(within(picker).getAllByRole('combobox'), 0));
  fireEvent.click(await screen.findByRole('option', { name: 'Group: B · Bravo' }));
  fireEvent.click(within(picker).getByRole('button', { name: '적용' }));
  expect(search().get('range')).toBe('b/a');
  expect(summary().textContent).toContain('선택 구간: Group: B · Bravo –');
  fireEvent.click(within(summary()).getByRole('button', { name: '지우기' }));
  expect(search().has('range')).toBe(false);
  expect(within(summary()).queryByText(/선택 구간:/)).toBeNull();
  await user.keyboard('{Enter}'); // Brush off (#3141)
  await user.keyboard('{Enter}');
  expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: '구간 시작' })).toBeTruthy();
});

it('clears an omitted keyboard draft endpoint when the Top N ranking changes', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const second: ChartSeries = { ...B, points: [['a', 6], ['c', 7]] };
  const frame = (visibleSeriesIds: string[]) => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={[A, second]} visibleSeriesIds={visibleSeriesIds}
      unit="s" xType="category" orientation="horizontal" reaggregation="sum" categoryTopN={{ count: 2 }} analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>;
  const view = render(frame(['a']));
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const editor = () => within(screen.getByRole('dialog', { name: '시작과 끝으로 구간 선택' }));
  const start = () => editor().getByRole('combobox', { name: '구간 시작' });
  expect(editor().getByRole('combobox', { name: '구간 끝' })).toHaveTextContent('b');
  fireEvent.click(start());
  const category = await screen.findByRole('option', { name: 'b' });
  expect(screen.queryByRole('option', { name: '기타' })).not.toBeInTheDocument();
  fireEvent.click(category);
  expect(start()).toHaveTextContent('b');

  view.rerender(frame(['b']));
  expect(start()).toHaveTextContent('c');
  fireEvent.click(editor().getByRole('button', { name: '선택' }));
  expect(new URLSearchParams(window.location.search).get(output.key)).toBe('c/a');
});

it('replaces a keyboard range draft when hiding its endpoint before Apply', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const frame = (middle: number | null) => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={[{ ...A, points: [['a', 1], ['b', middle], ['c', 3]] }]}
      unit="s" xType="category" orientation="horizontal" horizontal={{ hideEmptyCategories: true }} analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>;
  const view = render(frame(2));
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const editor = within(screen.getByRole('dialog', { name: '시작과 끝으로 구간 선택' }));
  const start = editor.getByRole('combobox', { name: '구간 시작' });
  fireEvent.click(start);
  fireEvent.click(await screen.findByRole('option', { name: 'b' }));
  expect(start).toHaveTextContent('b');

  view.rerender(frame(null));
  fireEvent.click(editor.getByRole('button', { name: '선택' }));
  expect(new URLSearchParams(window.location.search).get(output.key)).toBe('a/c');
});

it('restores a shared wall-clock range and writes a quick range using the same bounds', () => {
  const day = '2026-09-01';
  const at = (hour: string) => `${day}T${hour}:00:00`;
  const url = new URLSearchParams({ v: '1', scopeId: 'MEM', from: at('00'), to: at('02'), range: `${at('00')}/${at('01')}` });
  window.history.replaceState(null, '', `/?${url}`);
  const series: ChartSeries[] = [{ ...A, points: [[at('00'), 1], [at('01'), 2]] }];
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisSelectionChipZone />
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>);
  expect(summary().textContent).toContain(`선택 구간: ${day} 00:00 – ${day} 01:00`);
  fireEvent.click(within(summary()).getByRole('button', { name: '1시간' }));
  expect(new URLSearchParams(window.location.search).get('range')).toBe(`${at('01')}/${at('02')}`);
  const chip = screen.getByRole('button', { name: `date ${at('01')} – ${at('02')}` });
  fireEvent.click(chip);
  expect(within(screen.getByRole('dialog')).getAllByRole('textbox')).toHaveLength(2);
});

it.each(['chip edit', 'deep link'] as const)('keeps an equal time range out of the global period after a %s', async source => {
  const from = '2026-09-01T00:00:00';
  const end = '2026-09-01T01:00:00';
  const to = '2026-09-01T02:00:00';
  const expectedRange = `${from}/${from}`;
  window.history.replaceState(null, '', `/?${new URLSearchParams({ v: '1', scopeId: 'MEM', from, to, range: source === 'chip edit' ? `${from}/${end}` : expectedRange })}`);
  const series: ChartSeries[] = [{ ...A, points: [[from, 1], [end, 2]] }];
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisSelectionChipZone />
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('img', { name: 'Sel: A' });
  if (source === 'chip edit') {
    fireEvent.click(screen.getByRole('button', { name: `date ${from} – ${end}` }));
    const picker = within(screen.getByRole('dialog'));
    fireEvent.change(itemAt(picker.getAllByRole('textbox'), 1), { target: { value: from } });
    fireEvent.click(picker.getByRole('button', { name: '적용' }));
  }
  // The chip may hold the zero-length range; the time-axis chart neither draws nor offers it as a period.
  const apply = screen.queryByRole('button', { name: '분석 구간으로 적용' });
  expect.soft(apply).toBeNull();
  if (apply) {
    fireEvent.click(apply);
    const confirmation = screen.queryByRole('group', { name: '구간 적용 확인' });
    if (confirmation) fireEvent.click(within(confirmation).getByRole('button', { name: '적용' }));
  }
  const search = new URLSearchParams(window.location.search);
  expect(search.get('range')).toBe(expectedRange);
  expect([search.get('from'), search.get('to')]).toEqual([from, to]);
});

it.each([
  ['category', output, false],
  ['category', undefined, true],
  ['time', output, true],
] as const)('renders the global apply control by axis (%s) and URL output (%j)', async (xType, selectionOutput, shown) => {
  const from = '2026-09-01T00:00:00';
  const to = '2026-09-01T02:00:00';
  const series = xType === 'time' ? [{ ...A, points: [[from, 1], [to, 2]] as ChartSeries['points'] }] : [A];
  const params = new URLSearchParams({ v: '1', scopeId: 'MEM', from, to });
  if (selectionOutput) params.set('range', xType === 'time' ? `${from}/${to}` : 'a/a');
  window.history.replaceState(null, '', `/?${params}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={selectionOutput ? rangeRegistry : registry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" xType={xType} analysisSelectionOutput={selectionOutput} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('img');
  if (!selectionOutput) brush([0, 0]);
  expect(within(summary()).getByText(/선택 구간:/)).toBeTruthy();
  expect(within(summary()).queryByRole('button', { name: '분석 구간으로 적용' }) !== null).toBe(shown);
  expect(within(summary()).queryByText('시간축에서만 분석 구간으로 적용할 수 있습니다.') !== null).toBe(xType === 'category' && shown);
});

it('closes the global-period confirmation when the same frame leaves the time axis', async () => {
  const from = '2026-09-01T00:00:00';
  const to = '2026-09-01T02:00:00';
  window.history.replaceState(null, '', `/?${new URLSearchParams({ v: '1', scopeId: 'MEM', from, to, range: `${from}/${to}` })}`);
  const series: ChartSeries[] = [{ ...A, points: [[from, 1], [to, 2]] }];
  const frame = (xType: 'time' | 'category') => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" xType={xType} analysisSelectionOutput={output} />
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(frame('time'));
  await screen.findByRole('img');
  fireEvent.click(within(summary()).getByRole('button', { name: '분석 구간으로 적용' }));
  expect(screen.getByRole('group', { name: '구간 적용 확인' })).toBeTruthy();
  rerender(frame('category'));
  expect(screen.queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
});

const setOutput = { panelId: 'bars', key: 'equipment' };
const setRegistry = createRegistry({
  spaces: registry.spaces, groups: registry.groups,
  menus: registry.menus.map(menu => ({ ...menu, pageKeys: [setOutput.key], repeatedPageKeys: [setOutput.key], contextResetKeys: [setOutput.key], panels: [{
    id: setOutput.panelId, title: { ko: '설비', en: 'Equipment' }, queryInputs: {}, displayInputs: {}, grain: 'day', endpoints: [],
    outputs: [{ key: setOutput.key, action: 'select', selection: { shape: 'set', dimension: EQUIPMENT_SELECTION_DIMENSION } }],
  }] })),
});
const nextRow = () => screen.getByRole('group', { name: '다음 분석' });
const search = () => new URLSearchParams(window.location.search);
const pointClick = (name: string, modifiers = {}) => act(() => plot.onEvents?.click?.({
  seriesId: 'a', name, event: { event: modifiers },
}, {} as never));
const setChart = (series = A) => render(<I18nProvider><PlatformProvider adapter={adapter} registry={setRegistry}>
  <AnalysisChartFrame chartId="set" title="Set" series={[series]} unit="s" xType="category" orientation="horizontal"
    analysisSelectionOutput={setOutput} nextAnalysis />
</PlatformProvider></I18nProvider>);

it.each([['set', setRegistry, setOutput], ['range', rangeRegistry, output]] as const)(
  'clears an exact point without replacing history when the %s output is already empty', async (_shape, registry, output) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const onChange = vi.fn();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="exact" title="Exact" series={[A]} unit="s" xType="category" nextAnalysis
        analysisSelectionOutput={output} markSelection={{ pointKeys: [JSON.stringify(['a', 'b'])], onChange }} />
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    fireEvent.click(within(nextRow()).getByRole('button', { name: '지우기' }));
    expect(onChange).toHaveBeenCalledWith({ pointKeys: [], range: null }, { replace: false });
  },
);

it.each([false, true])('keeps legacy behavior unless nextAnalysis is enabled (%s)', async nextAnalysis => {
  const from = '2026-09-01T00:00:00';
  const mid = '2026-09-01T01:00:00';
  const to = '2026-09-01T02:00:00';
  window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}`);
  render(tree({ series: [{ ...A, points: [[from, 1], [mid, 2], [to, 3]] }], nextAnalysis }));
  await screen.findByRole('img');
  expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull();
  brush([parseDateTime(mid, 'from').getTime(), parseDateTime(to, 'to').getTime()]);
  if (!nextAnalysis) {
    expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull();
    expect(within(summary()).getByRole('button', { name: '분석 구간으로 적용' })).toBeTruthy();
    expect(within(summary()).getByRole('button', { name: '지우기' })).toBeTruthy();
    return;
  }
  expect(search().get('from')).toBe(from);
  expect(summary().contains(nextRow())).toBe(false);
  const condition = within(nextRow()).getByRole('button', { name: '조건으로' });
  fireEvent.click(condition);
  expect(search().get('from')).toBe(from);
  await userEvent.setup().keyboard('{Escape}');
  expect(screen.queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
  expect(document.activeElement).toBe(condition);
  fireEvent.click(condition);
  fireEvent.click(within(screen.getByRole('group', { name: '구간 적용 확인' })).getByRole('button', { name: '적용' }));
  expect(search().get('from')).toBe(mid);
});

it('tabs from the plot to the category range actions and restores focus on Escape', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&range=a/b');
  const user = userEvent.setup();
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={[A]} unit="s" xType="category" analysisSelectionOutput={output} nextAnalysis
      pointActions={[{ id: 'point', label: 'Point', onSelect: vi.fn() }]}
      selectionActions={() => <DropdownMenu><DropdownMenuTrigger asChild><Button>Extra actions</Button></DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>Extra item</DropdownMenuItem></DropdownMenuContent></DropdownMenu>} />
  </PlatformProvider></I18nProvider>);
  const plotGroup = (await screen.findByRole('img')).parentElement!;
  expect(within(nextRow()).queryByRole('button', { name: '조건으로' })).toBeNull();
  const trigger = within(nextRow()).getByRole('button', { name: 'Extra actions' });
  plotGroup.focus();
  for (let i = 0; i < 8 && document.activeElement !== trigger; i += 1) await user.tab();
  expect(document.activeElement).toBe(trigger);
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('menuitem', { name: 'Extra item' })).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(within(nextRow()).getByRole('button', { name: '지우기' }));
  expect(search().has(output.key)).toBe(false);
});

it('exports point clicks, toggles by x, and applies equipment only on an explicit press', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&selectedEquipmentIds=prior');
  setChart();
  await screen.findByRole('img');
  expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull();
  pointClick('a');
  pointClick('b', { metaKey: true });
  pointClick('a', { shiftKey: true });
  expect(search().getAll(setOutput.key)).toEqual(['b']);
  expect(search().getAll('selectedEquipmentIds')).toEqual(['prior']);
  const user = userEvent.setup();
  screen.getByRole('button', { name: '선택에 지점 추가' }).focus();
  await user.keyboard('{Enter}');
  expect(search().getAll(setOutput.key)).toEqual(['b', 'a']);
  await user.keyboard('{Enter}');
  expect(search().getAll(setOutput.key)).toEqual(['b']);
  within(nextRow()).getByRole('button', { name: '조건으로' }).focus();
  await user.keyboard('{Enter}');
  expect(search().getAll('selectedEquipmentIds')).toEqual(['b']);
});

it.each([
  ['Safari: contextmenu then click', { button: 0, buttons: 1 }, 'ctrl'],
  ['Safari, Ctrl released before the button: contextmenu then a plain click', { button: 0, buttons: 1 }, 'plain'],
  ['Chromium: contextmenu only', { button: 0, buttons: 1 }, null],
  ['Firefox release: primary remapped to button 2', { button: 2, buttons: 1 }, null],
] as const)('writes one add and one undo step for a macOS Ctrl+click (%s)', async (_, press, thenClick) => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  setChart();
  await screen.findByRole('img');
  // Each press starts with the chart's mousedown on the mark, as ECharts sends it.
  const down = () => act(() => plot.onEvents?.mousedown?.({ seriesId: 'a' }, {} as never));
  down();
  pointClick('a');
  down();
  const menu = new MouseEvent('contextmenu', { ctrlKey: true, ...press, cancelable: true });
  act(() => plot.onEvents?.contextmenu?.({ seriesId: 'a', name: 'b', event: { event: menu } }, {} as never));
  if (thenClick) pointClick('b', { ctrlKey: thenClick === 'ctrl', button: 0 });
  expect(menu.defaultPrevented).toBe(true);
  expect(search().getAll(setOutput.key)).toEqual(['a', 'b']);
  // A later Ctrl click (Windows) is a new press and selects.
  down();
  pointClick('a', { ctrlKey: true });
  expect(search().getAll(setOutput.key)).toEqual(['b']);
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
  await waitFor(() => expect(search().getAll(setOutput.key)).toEqual(['a', 'b']));
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
  await waitFor(() => expect(search().getAll(setOutput.key)).toEqual(['a']));
});

it('keeps a full set intact, announces the limit, and allows removing a value', async () => {
  const points = Array.from({ length: ANALYSIS_SELECTION_MAX_VALUES + 1 }, (_, i): [string, number] => [`E${i}`, i]);
  const params = new URLSearchParams({ v: '1', scopeId: 'MEM' });
  for (const [x] of points.slice(1)) params.append(setOutput.key, x);
  window.history.replaceState(null, '', `/?${params}`);
  setChart({ ...A, points });
  await screen.findByRole('img');
  pointClick('E0', { shiftKey: true });
  expect(search().getAll(setOutput.key)).toEqual(params.getAll(setOutput.key));
  expect(within(nextRow()).getByRole('status').textContent).toContain(String(ANALYSIS_SELECTION_MAX_VALUES));
  pointClick('E1', { metaKey: true });
  expect(search().getAll(setOutput.key)).toHaveLength(ANALYSIS_SELECTION_MAX_VALUES - 1);
  fireEvent.click(within(nextRow()).getByRole('button', { name: '지우기' }));
  expect(search().getAll(setOutput.key)).toEqual([]);
});

it('disables applying a shared set containing an invalid global equipment ID', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&selectedEquipmentIds=prior&equipment=%20&equipment=a');
  setChart();
  const apply = within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '조건으로' });
  expect(apply).toHaveProperty('disabled', true);
  expect(document.getElementById(apply.getAttribute('aria-describedby')!)?.textContent).toContain('설비 ID');
  fireEvent.click(apply);
  expect(search().getAll('selectedEquipmentIds')).toEqual(['prior']);
  expect(search().getAll(setOutput.key)).toEqual([' ', 'a']);
});

it.each(['metaKey', 'ctrlKey'] as const)('undoes two pointer selections with %s despite row replacements', async modifier => {
  const rowRegistry = createRegistry({ spaces: setRegistry.spaces, groups: setRegistry.groups,
    menus: setRegistry.menus.map(menu => ({ ...menu, pageKeys: [...(menu.pageKeys ?? []), 'row'] })) });
  function Bars() {
    const { setPage } = usePlatform();
    return <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" orientation="horizontal"
      analysisSelectionOutput={setOutput} nextAnalysis
      horizontal={{ onActiveCategoryChange: row => setPage({ row }, { replace: true, preserveSelectionUndo: true }) }} />;
  }
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rowRegistry}><Bars /></PlatformProvider></I18nProvider>);
  await screen.findByRole('img');
  pointClick('a');
  pointClick('b');
  expect(search().getAll(setOutput.key)).toEqual(['b']);
  expect(search().get('row')).toBe('b');
  fireEvent.keyDown(document.body, { key: 'z', [modifier]: true });
  await waitFor(() => expect(search().getAll(setOutput.key)).toEqual(['a']));
  expect(search().get('row')).toBe('b');
  fireEvent.keyDown(document.body, { key: 'z', [modifier]: true });
  await waitFor(() => expect(search().getAll(setOutput.key)).toEqual([]));
  expect(search().get('row')).toBe('a');
});

it('does not keep the selection undo step across a drill write whose first array member is empty', async () => {
  const drillRegistry = createRegistry({ spaces: setRegistry.spaces, groups: setRegistry.groups,
    menus: setRegistry.menus.map(menu => ({ ...menu, pageKeys: [...(menu.pageKeys ?? []), 'drillModule'], contextResetKeys: [...(menu.contextResetKeys ?? []), 'drillModule'],
      drill: { levels: [{ key: 'drillModule', label: { ko: 'Module', en: 'Module' } }] } })) });
  let page: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function Bars() {
    const { setPage } = usePlatform();
    page = setPage;
    return <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" orientation="horizontal"
      analysisSelectionOutput={setOutput} nextAnalysis />;
  }
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={drillRegistry}><Bars /></PlatformProvider></I18nProvider>);
  await screen.findByRole('img');
  pointClick('a');
  expect(search().getAll(setOutput.key)).toEqual(['a']);
  act(() => page!({ drillModule: ['', 'PM1'] }, { replace: true, preserveSelectionUndo: true }));
  expect(search().get('drillModule')).toBe('PM1');
  // The Kernel takes an undo by calling preventDefault in the keydown and then going back in history; `true` means it declined.
  const back = vi.spyOn(window.history, 'go');
  expect(fireEvent.keyDown(document.body, { key: 'z', metaKey: true })).toBe(true);
  expect(back).not.toHaveBeenCalled();
  back.mockRestore();
  expect(search().get('drillModule')).toBe('PM1');
  expect(search().getAll(setOutput.key)).toEqual(['a']);
});

it('treats an explicit null output as suspended from the first mount', async () => {
  const from = '2026-09-01T00:00:00';
  const to = '2026-09-01T02:00:00';
  window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}`);
  const series: ChartSeries[] = [{ ...A, points: [[from, 1], [to, 2]] }];
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" nextAnalysis analysisSelectionOutput={null} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('img');
  brush([parseDateTime(from, 'from').getTime(), parseDateTime(to, 'to').getTime()]);
  expect(screen.queryByText(/선택 구간:/)).toBeNull();
  expect(screen.queryByRole('button', { name: '분석 구간으로 적용' })).toBeNull();
  expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull();
  expect(search().has(output.key)).toBe(false);
});

it('hides the local range and closes confirmation while the output is suspended', async () => {
  const from = '2026-09-01T00:00:00';
  const to = '2026-09-01T02:00:00';
  window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}`);
  const series: ChartSeries[] = [{ ...A, points: [[from, 1], [to, 2]] }];
  const frame = (analysisSelectionOutput?: typeof output) => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={series} unit="s" nextAnalysis analysisSelectionOutput={analysisSelectionOutput} />
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(frame(output));
  await screen.findByRole('img');
  brush([parseDateTime(from, 'from').getTime(), parseDateTime(to, 'to').getTime()]);
  const apply = () => within(nextRow()).getByRole('button', { name: '조건으로' });
  fireEvent.click(apply());
  expect(screen.getByRole('group', { name: '구간 적용 확인' })).toBeTruthy();
  rerender(frame());
  expect(screen.queryByRole('button', { name: '분석 구간으로 적용' })).toBeNull();
  expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull();
  expect(screen.queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
  expect(screen.queryByRole('region', { name: '선택 요약' })).toBeNull();
  rerender(frame(output));
  expect(screen.queryByRole('group', { name: '구간 적용 확인' })).toBeNull();
  fireEvent.click(apply());
  expect(screen.getByRole('group', { name: '구간 적용 확인' })).toBeTruthy();
});

it('highlights a shared set on first render and replaces it on plain click', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
  setChart();
  await screen.findByRole('img');
  expect(dataOf('a')[0]).toMatchObject({ value: 1, label: { show: true }, itemStyle: { borderWidth: expect.any(Number) } });
  pointClick('b');
  expect(search().getAll(setOutput.key)).toEqual(['b']);
});

it('points More help at the Next Analysis row when enabled', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
  setChart();
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: / 더보기$/ }));
  expect(screen.getByText(/다음 분석.*조건으로/)).toBeTruthy();
});

it.each([['a', true], ['a&equipment=b', false]])('offers the declared next drill level for %s', async (values, single) => {
  const level = { key: 'step', label: { ko: '단계', en: 'Step' } };
  const declared = createRegistry({
    spaces: setRegistry.spaces, groups: setRegistry.groups,
    menus: setRegistry.menus.map(menu => ({
      ...menu, pageKeys: [...menu.pageKeys, level.key], contextResetKeys: [...menu.contextResetKeys!, level.key], drill: { levels: [level] },
      panels: [{ ...menu.panels![0]!, outputs: [{ key: setOutput.key, action: 'select',
        selection: { shape: 'set', dimension: EQUIPMENT_SELECTION_DIMENSION, drillLevel: level.key } }] }],
    })),
  });
  window.history.replaceState(null, '', `/?v=1&scopeId=MEM&equipment=${values}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={declared}>
    <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput} nextAnalysis />
  </PlatformProvider></I18nProvider>);
  const drill = within(nextRow()).getByRole('button', { name: '나누기' });
  if (!single) {
    expect(drill.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(drill.getAttribute('aria-describedby')!)?.textContent).toMatch(/하나/);
    return;
  }
  const user = userEvent.setup();
  await user.click(drill);
  await user.click(screen.getByRole('menuitem', { name: '단계 · a' }));
  expect(search().get('step')).toBe('a');
  expect(within(nextRow()).queryByRole('button', { name: '나누기' })).toBeNull();
});

it('leaves standard items absent on an output without relevant declarations', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
  setChart();
  expect(within(nextRow()).queryByRole('button', { name: /나누기|새 패널|다른 분석/ })).toBeNull();
});

it('renders object destinations, describes link conditions, and keeps permission-denied rows disabled', async () => {
  const [source] = setRegistry.menus;
  const label = (name: string) => ({ ko: name, en: name });
  const destination = (id: string) => ({ ...source!, id, primary: false, path: `/${id}/:id`, aliases: [], label: label(id),
    pageKeys: [], repeatedPageKeys: [], contextResetKeys: [], panels: [], opensObject: { equipment: { param: 'id' } } });
  const linked = createRegistry({
    spaces: setRegistry.spaces, groups: setRegistry.groups,
    menus: [{ ...source!, panels: [{ ...source!.panels![0]!, outputs: [{ key: setOutput.key, action: 'select',
      selection: { shape: 'set', dimension: EQUIPMENT_SELECTION_DIMENSION, objectKind: 'equipment' } }] }] },
    { ...destination('allowed'), pageKeys: ['date', 'returnTo'], context: { ...noContext, time: 'apply' },
      query: { mode: 'apply', required: { page: [{ key: 'date', label: label('Date') }] } } },
    { ...destination('denied'), permission: 'console:access' }, destination('absent'),
    { ...destination('dropped'), path: '/dropped', pageKeys: ['eqp'], opensObject: { equipment: { pageKey: 'eqp' } } }],
  });
  const has = linked.has;
  const destinations = linked.objectDestinations;
  vi.spyOn(linked, 'has').mockImplementation(id => id !== 'absent' && has(id));
  // Simulate a stale destination index so the resolver returns a dropped page key.
  vi.spyOn(linked, 'objectDestinations').mockImplementation(kind => destinations(kind).map(menu => (
    menu.id === 'dropped' ? { ...menu, opensObject: { equipment: { pageKey: 'extra' } } } : menu
  )));
  function RoutedChart() {
    const { route } = usePlatform();
    return route?.menu.id === source!.id
      ? <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput} nextAnalysis />
      : null;
  }
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={linked}><RoutedChart /></PlatformProvider></I18nProvider>);
  const user = userEvent.setup();
  await user.click(within(nextRow()).getByRole('button', { name: '다른 분석' }));
  expect(screen.queryByRole('menuitem', { name: 'absent' })).toBeNull();
  const allowed = screen.getByRole('menuitem', { name: 'allowed' });
  const description = (item: HTMLElement) => document.getElementById(item.getAttribute('aria-describedby')!)?.textContent;
  expect(description(allowed)).toContain('전달: a');
  expect(description(allowed)).toMatch(/allowed.*Date/);
  expect(description(screen.getByRole('menuitem', { name: 'dropped' }))).toContain('extra');
  const denied = screen.getByRole('menuitem', { name: 'denied' });
  expect(denied.getAttribute('aria-disabled')).toBe('true');
  expect(description(denied)).toContain('권한');
  await user.click(denied);
  expect(await screen.findByRole('menu')).toBeTruthy();
  await user.click(allowed);
  expect(window.location.pathname).toBe('/mars/allowed/a');
  expect(search().get('returnTo')).toContain('equipment=a');
});

it('explains unavailable single-value actions before the menu’s range actions', async () => {
  const level = { key: 'step', label: { ko: '단계', en: 'Step' } };
  const declared = createRegistry({
    spaces: rangeRegistry.spaces, groups: rangeRegistry.groups,
    menus: rangeRegistry.menus.map(menu => ({
      ...menu, pageKeys: [...menu.pageKeys, level.key], contextResetKeys: [...menu.contextResetKeys!, level.key], drill: { levels: [level] },
      panels: menu.panels!.map(panel => ({ ...panel, outputs: panel.outputs.map(item =>
        ({ ...item, selection: { ...item.selection!, drillLevel: level.key, objectKind: 'equipment' } })) })),
    })),
  });
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM&range=a/b');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={declared}>
    <AnalysisChartFrame chartId="sel" title="Sel" series={[A]} unit="s" xType="category" analysisSelectionOutput={output} nextAnalysis
      selectionActions={() => <Button>Extra</Button>} />
  </PlatformProvider></I18nProvider>);
  const buttons = within(nextRow()).getAllByRole('button');
  expect(buttons.map(button => button.textContent)).toEqual(['나누기', '다른 분석', '주석 남기기', 'Extra', '지우기']);
  for (const item of buttons.slice(0, 2)) {
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(item.getAttribute('aria-describedby')!)?.textContent).toMatch(/하나/);
  }
});

const chipLabel = (name: string) => ({ ko: name, en: name });
const chipRegistry = createRegistry({
  spaces: setRegistry.spaces, groups: setRegistry.groups,
  menus: setRegistry.menus.flatMap(menu => [{
    ...menu, pageKeys: [...menu.pageKeys, 'step'], contextResetKeys: [...menu.contextResetKeys!, 'step'],
    drill: { levels: [{ key: 'step', label: chipLabel('단계') }] },
    panels: [
      { ...menu.panels![0]!, outputs: [{ ...menu.panels![0]!.outputs[0]!,
        selection: { shape: 'set' as const, dimension: EQUIPMENT_SELECTION_DIMENSION, drillLevel: 'step', objectKind: 'equipment' } }] },
      { id: 'receiver', title: chipLabel('수신 패널'), grain: 'day', endpoints: [],
        queryInputs: {}, displayInputs: { page: [{ key: setOutput.key, selection: 'highlight' as const }] }, outputs: [] },
      { id: 'receiver-two', title: chipLabel('둘째 수신 패널'), grain: 'day', endpoints: [],
        queryInputs: {}, displayInputs: { page: [{ key: setOutput.key, selection: 'highlight' as const }] }, outputs: [] },
    ],
  }, {
    ...menu, id: 'equipment-detail', path: '/equipment/:id', primary: false, aliases: [],
    pageKeys: ['returnTo'], repeatedPageKeys: [], contextResetKeys: [], panels: [],
    label: chipLabel('설비 상세'), opensObject: { equipment: { param: 'id' } },
  }]),
});
const chipSlots = { contextBar: <AnalysisSelectionChipZone /> };
const chipControls = () => within(screen.getByRole('group', { name: '분석 선택' }));
const chipMore = () => chipControls().getByRole('button', { name: /a 동작$/ });
const chipItems = () => within(screen.getByRole('menu')).getAllByRole('menuitem');

describe('Next Analysis focus reveal (#3010)', () => {
  const confirmation = () => within(screen.getByRole('group', { name: '구간 적용 확인' }));

  async function mountTimeRange() {
    const from = '2026-09-01T00:00:00';
    const mid = '2026-09-01T01:00:00';
    const to = '2026-09-01T02:00:00';
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}&range=${mid}/${to}`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry} slots={chipSlots}>
      <PlatformPage><AnalysisChartFrame chartId="sel" title="Sel" unit="s" nextAnalysis analysisSelectionOutput={output}
        series={[{ ...A, points: [[from, 1], [mid, 2], [to, 3]] }]} /></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img', { name: 'Sel: A' });
    return userEvent.setup();
  }

  it('reveals the focused confirm button when opened from a selection chip', async () => {
    const user = await mountTimeRange();
    const chip = chipControls().getByRole('button', { name: /date .* 동작$/ });
    await user.click(chip);
    const reveal = vi.spyOn(visibleArea, 'revealFocused');
    try {
      await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
      const apply = confirmation().getByRole('button', { name: '적용' });
      expect(apply).toHaveFocus();
      expect(reveal).toHaveBeenCalledExactlyOnceWith(apply, { bottomInset: expect.any(Function) });
      await user.keyboard('{Escape}');
      expect(chip).toHaveFocus();
      expect(reveal).toHaveBeenCalledTimes(1);
    } finally {
      reveal.mockRestore();
    }
  });

  it.each([
    ['취소', '조건으로'],
    ['적용', '구간 선택'],
  ])('reveals the focused button after period confirmation closes via %s', async (action, destination) => {
    const user = await mountTimeRange();
    const opener = within(nextRow()).getByRole('button', { name: '조건으로' });
    const target = destination === '조건으로' ? opener : screen.getByRole('button', { name: destination });
    if (action === '적용') {
      await user.click(chipControls().getByRole('button', { name: /date .* 동작$/ }));
      await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
    } else await user.click(opener);
    const reveal = vi.spyOn(visibleArea, 'revealFocused');
    try {
      await user.click(confirmation().getByRole('button', { name: action }));
      expect(target).toHaveFocus();
      expect(reveal).toHaveBeenCalledExactlyOnceWith(target, { bottomInset: expect.any(Function) });
    } finally {
      reveal.mockRestore();
    }
  });

  it.each(['지우기', '조건으로'])('reveals the focused plot after keyboard activation of %s in a separate row', async action => {
    function ChartWithSeparateRow() {
      const [target, setTarget] = useState<HTMLDivElement | null>(null);
      return <>
        <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" orientation="horizontal"
          analysisSelectionOutput={setOutput} nextAnalysis nextAnalysisTarget={target} />
        <div ref={setTarget} />
      </>;
    }
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={setRegistry}>
      <ChartWithSeparateRow />
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    const target = screen.getByRole('group', { name: '차트 지점' });
    pointClick('a');
    within(nextRow()).getByRole('button', { name: action }).focus();
    const reveal = vi.spyOn(visibleArea, 'revealFocused');
    try {
      await userEvent.setup().keyboard('{Enter}');
      expect(target).toHaveFocus();
      expect(reveal).toHaveBeenCalledExactlyOnceWith(target, { bottomInset: expect.any(Function) });
    } finally {
      reveal.mockRestore();
    }
  });
});

describe('Chart focus reveal after the action commits (#3010 fix round)', () => {
  function stubPageScroll() {
    const scroller = screen.getByRole('main');
    Object.defineProperty(scroller, 'clientHeight', { value: 500 });
    vi.spyOn(scroller.querySelector('[data-page-sticky-header]')!, 'getBoundingClientRect')
      .mockReturnValue({ height: 50 } as DOMRect);
    return scroller;
  }

  async function mountTimeChart({ selected = true }: { selected?: boolean } = {}) {
    const from = '2026-09-01T00:00:00';
    const mid = '2026-09-01T01:00:00';
    const to = '2026-09-01T02:00:00';
    const search = new URLSearchParams({ v: '1', scopeId: 'MEM', from, to });
    if (selected) search.set('range', `${mid}/${to}`);
    window.history.replaceState(null, '', `/?${search}`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
      <main style={{ overflowY: 'auto' }}><PlatformPage>
        <InWorkspacePanelProvider value>
          <div data-testid="dock-body" style={{ overflowY: 'auto' }}>
            <AnalysisChartFrame chartId="sel" title="Sel" unit="s" nextAnalysis analysisSelectionOutput={output}
              series={[{ ...A, points: [[from, 1], [mid, 2], [to, 3]] }]} />
          </div>
        </InWorkspacePanelProvider>
      </PlatformPage></main>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img', { name: 'Sel: A' });
    Object.defineProperty(screen.getByTestId('dock-body'), 'clientHeight', { value: 560 });
    return stubPageScroll();
  }

  it('reveals the sticky-row opener using the geometry after Cancel collapses the confirmation', async () => {
    const scroller = await mountTimeChart();
    const opener = within(nextRow()).getByRole('button', { name: '조건으로' });
    const confirmation = () => screen.queryByRole('group', { name: '구간 적용 확인' });
    fireEvent.click(opener);
    scroller.scrollTop = 0;
    const rect = vi.spyOn(opener, 'getBoundingClientRect').mockImplementation(() => {
      const top = (confirmation() ? 466 : 524) - scroller.scrollTop;
      return { top, bottom: top + 32 } as DOMRect;
    });
    try {
      fireEvent.click(within(confirmation()!).getByRole('button', { name: '취소' }));
      expect(confirmation()).toBeNull();
      expect(opener).toHaveFocus();
      expect(scroller.scrollTop).toBe(56);
    } finally {
      rect.mockRestore();
    }
  });

  it('reveals the focused plot only after point Clear removes the sticky action row', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={setRegistry}>
      <InWorkspacePanelProvider value>
        <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" orientation="horizontal"
          analysisSelectionOutput={setOutput} nextAnalysis />
      </InWorkspacePanelProvider>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    const target = screen.getByRole('group', { name: '차트 지점' });
    pointClick('a');
    const row = nextRow();
    const connectedAtReveal: boolean[] = [];
    const reveal = vi.spyOn(visibleArea, 'revealFocused').mockImplementation(() => { connectedAtReveal.push(row.isConnected); });
    try {
      fireEvent.click(within(row).getByRole('button', { name: '지우기' }));
      expect(target).toHaveFocus();
      expect(row.isConnected).toBe(false);
      expect(connectedAtReveal).toEqual([false]);
    } finally {
      reveal.mockRestore();
    }
  });

  it.each([
    { action: '지우기', selected: true },
    { action: '선택', selected: false },
  ])('reveals Brush below the sticky page header after $action', async ({ action, selected }) => {
    const scroller = await mountTimeChart({ selected });
    const toggle = screen.getByRole('button', { name: '구간 선택' });
    if (!selected) fireEvent.click(toggle);
    const controls = selected ? nextRow() : screen.getByRole('group', { name: '시작과 끝으로 구간 선택' });
    scroller.scrollTop = 100;
    const rect = vi.spyOn(toggle, 'getBoundingClientRect').mockImplementation(() => {
      const top = 120 - scroller.scrollTop;
      return { top, bottom: top + 28 } as DOMRect;
    });
    try {
      fireEvent.click(within(controls).getByRole('button', { name: action }));
      expect(toggle).toHaveFocus();
      expect(scroller.scrollTop).toBe(70);
    } finally {
      rect.mockRestore();
    }
  });
});

function FittedChips() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [summary, setSummary] = useState<HTMLSpanElement | null>(null);
  return <div ref={setContainer} data-testid="chip-row">
    <span ref={setSummary}>조회 요약</span>
    <AnalysisSelectionChipZone fit={{ container, summary }} />
  </div>;
}

function stubChipMeasurements() {
  const observers = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { observers.set(target, this.callback); }
    unobserve(target: Element) { observers.delete(target); }
    disconnect() {}
  });
  return (container: HTMLElement) => {
    const measure = (target: Element, width: number) => observers.get(target)!(
      [{ target, contentRect: { width, height: 26 } } as ResizeObserverEntry], {} as ResizeObserver);
    act(() => {
      measure(screen.getByTestId('chip-row'), 300);
      measure(screen.getByText('조회 요약'), 100);
      measure(container.querySelector('[data-analysis-chip-probe]')!, 400);
    });
  };
}

const fittedChipRegistry = createRegistry({
  spaces: rangeRegistry.spaces, groups: rangeRegistry.groups,
  menus: rangeRegistry.menus.map(menu => ({ ...menu,
    pageKeys: [...menu.pageKeys, setOutput.key], repeatedPageKeys: [setOutput.key],
    contextResetKeys: [...menu.contextResetKeys!, setOutput.key], panels: [...menu.panels!, ...setRegistry.menus[0]!.panels!],
  })),
});

function chipPage(frame: 'live' | 'unmounted' | 'suspended', onAdd = vi.fn(), hold = false) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={chipRegistry} slots={chipSlots}>
    <PlatformPage><ChartChipWorkspace frame={frame} onAdd={onAdd} hold={hold} /></PlatformPage>
  </PlatformProvider></I18nProvider>;
}

function ChartChipWorkspace({ frame, onAdd, hold = false }: { frame: 'live' | 'unmounted' | 'suspended'; onAdd: Mock<(draft: AnalysisPanelDraft) => void>; hold?: boolean }) {
  const { route } = usePlatform();
  const id = useId();
  if (route?.menu.id !== 'home') return null;
  return <PanelWorkspace label={chipLabel('Workspace')} persistKey={`chip-${id.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`} initialMode="stack"
      presets={[{ id: 'chip', label: chipLabel('Preset'), layout: { type: 'group', panels: ['bars', 'neighbor'], active: 'bars' } }]}
      initialPreset="chip"
      analysisPanelAddition={{ items: [{ id: 'receiver', title: chipLabel('수신 패널') }], onAdd, hold }}
      panels={[{ id: 'bars', title: chipLabel('Bars'), primary: true, render: () => frame === 'unmounted' ? null :
        <AnalysisChartFrame chartId="chip" title="Chip chart" series={[A]} unit="s" xType="category"
          analysisSelectionOutput={frame === 'live' ? setOutput : null} nextAnalysis /> },
        { id: 'neighbor', title: chipLabel('옆 패널'), render: () => <p>옆 패널 본문</p> }]} />;
}

/**
 * Adds the receiver panel for real: it joins the source panel's group as the active tab, as in HW Time. `below` opens it as a new row
 * instead and keeps a second candidate, so the source panel and its row «새 패널» stay in place.
 */
function AddingWorkspace({ below = false, hold = false, again, slot, returnsOpened = slot !== undefined, stray = false, category, extraCandidate = below, holds }: {
  below?: boolean; hold?: boolean; again?: 'follow' | 'hold'; slot?: string; returnsOpened?: boolean; stray?: boolean;
  category?: PanelAddItem['category']; extraCandidate?: boolean; holds?: readonly string[];
}) {
  const { route } = usePlatform();
  const [added, setAdded] = useState(false);
  const [reveal, setReveal] = useState<{ panelId: string; seq: number } | null>(null);
  if (route?.menu.id !== 'home') return null;
  // `slot`: the added panel opens under its own id (a second instance), named in the item's `slots` and returned by `onAdd` (#2862 ②).
  const opened = slot ?? 'receiver';
  return <PanelWorkspace label={chipLabel('Workspace')} persistKey="adding" initialMode="stack"
    presets={[{ id: 'chip', label: chipLabel('Preset'), layout: { type: 'group', panels: ['bars'], active: 'bars' } }]} initialPreset="chip"
    revealRequest={reveal}
    analysisPanelAddition={{ items: [{ id: 'receiver', title: chipLabel('수신 패널'), again, category, holds, ...(slot ? { slots: [slot] } : {}), ...(stray ? { placed: true } : {}) } as PanelAddItem,
      ...(extraCandidate ? [{ id: 'receiver-two', title: chipLabel('둘째 수신 패널') }] : [])], onAdd: () => {
      setAdded(true);
      setReveal(current => ({ panelId: opened, seq: (current?.seq ?? 0) + 1 }));
      return slot;
    }, hold, returnsOpened }}
    panels={[{ id: 'bars', title: chipLabel('Bars'), primary: true, render: () =>
      <AnalysisChartFrame chartId="adding" title="Adding chart" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput} nextAnalysis /> },
      ...(added ? [{ id: opened, title: chipLabel('수신 패널'), placement: below ? 'below' as const : undefined, render: () => <p>수신 패널 본문</p> }] : [])]} />;
}

describe('Next analysis chip actions', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['조건으로', '나누기', '새 패널', '다른 분석'] as const)('runs the same row action from the chip: %s', async action => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    const onAdd = vi.fn();
    render(chipPage('live', onAdd));
    const rowItems = within(await screen.findByRole('group', { name: '다음 분석' })).getAllByRole('button');
    const user = userEvent.setup();
    await user.click(chipMore());
    expect(chipItems().map(item => item.getAttribute('aria-label') ?? item.textContent))
      .toEqual(rowItems.map(item => item.textContent));
    const item = screen.getByRole('menuitem', { name: action });
    if (action === '조건으로') {
      await user.click(item);
      expect(search().getAll('selectedEquipmentIds')).toEqual(['a']);
      expect(search().has('equipment')).toBe(false);
    } else {
      item.focus();
      await user.keyboard('{ArrowRight}');
      if (action === '나누기') {
        await user.click(await screen.findByRole('menuitem', { name: '단계 · a' }));
        expect(search().get('step')).toBe('a');
      } else if (action === '새 패널') {
        await user.click(await screen.findByRole('menuitem', { name: '수신 패널' }));
        expect(onAdd).toHaveBeenCalledExactlyOnceWith({ source: 'home/receiver', inputs: { equipment: { shape: 'set', values: ['a'] } } });
        expect(chipMore()).toHaveFocus();
      } else {
        await user.click(await screen.findByRole('menuitem', { name: '설비 상세' }));
        expect(window.location.pathname).toBe('/mars/equipment-detail/a');
      }
    }
  });

  it.each([
    ['수신 패널 · 선택 유지', 'hold'],
    ['수신 패널', undefined],
  ] as const)('offers follow and hold when the workspace holds, and adds %s (#2862)', async (name, mode) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    const onAdd = vi.fn();
    render(chipPage('live', onAdd, true));
    const user = userEvent.setup();
    await user.click(chipMore());
    const item = screen.getByRole('menuitem', { name: '새 패널' });
    item.focus();
    await user.keyboard('{ArrowRight}');
    const choice = await screen.findByRole('menuitem', { name });
    expect(choice).toHaveAccessibleDescription(mode ? '지금 선택으로 고정' : '선택을 따라감');
    await user.click(choice);
    expect(onAdd).toHaveBeenCalledExactlyOnceWith({ source: 'home/receiver', inputs: { equipment: { shape: 'set', values: ['a'] } }, ...(mode && { mode }) });
    expect(chipMore()).toHaveFocus();
  });

  const addFromRow = async (item = '수신 패널') => {
    const user = userEvent.setup();
    within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: item }));
  };

  const addingPage = (below: boolean, hold = false, again?: 'follow' | 'hold', slot?: string, extra: { returnsOpened?: boolean; stray?: boolean; holds?: readonly string[] } = {}) => <I18nProvider><PlatformProvider adapter={adapter} registry={chipRegistry} slots={chipSlots}>
    <PlatformPage><AddingWorkspace below={below} hold={hold} again={again} slot={slot} {...extra} /></PlatformPage>
  </PlatformProvider></I18nProvider>;
  const tabOf = (id: string) => screen.getAllByRole('tab').find(tab => tab.dataset.tabPanelId === id);

  it('keeps focus on the row «새 패널» trigger when the addition leaves its panel in place', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver')).toBeDefined());
    await waitFor(() => expect(within(nextRow()).getByRole('button', { name: '새 패널' })).toHaveFocus());
    // Two charts on one output keep apart: the key names the chart as well.
    expect(JSON.parse(within(nextRow()).getByRole('button', { name: '새 패널' }).dataset.focusKey!)).toEqual(['next-analysis-panel', 'adding', setOutput.panelId, setOutput.key]);
  });

  it('moves focus to the added panel tab when the new tab covers the row «새 패널» trigger', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(false));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver')).toHaveFocus());
    expect(tabOf('receiver')).toHaveAttribute('aria-selected', 'true');
    expect(document.querySelector('[data-dock-panel="bars"]')).toHaveAttribute('inert');
  });

  const offeredAfterAdd = async () => {
    const user = userEvent.setup();
    within(nextRow()).getByRole('button', { name: '새 패널' }).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: '둘째 수신 패널' });
    return screen.getAllByRole('menuitem').map(item => item.textContent ?? '').filter(text => text.startsWith('수신 패널'))
      .map(text => text.replace(/(선택을 따라감|지금 선택으로 고정)$/, ''));
  };
  it.each([
    ['no `again` (as before)', true, undefined, []],
    ['`again: hold`', true, 'hold', ['수신 패널 · 선택 유지']],
    ['`again: follow`', true, 'follow', ['수신 패널']],
    ['`again: hold` without the addition `hold`', false, 'hold', []],
    ['`again: follow` without the addition `hold`', false, 'follow', ['수신 패널']],
  ] as const)('a placed panel with %s offers only that mode in «새 패널» (#2862 ②)', async (_name, hold, again, offered) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true, hold, again));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver')).toBeDefined());
    expect(await offeredAfterAdd()).toEqual(offered);
  });

  it('judges a panel placed by its `slots`, not only its id (#2862 ② R C3)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true, true, undefined, 'receiver-copy'));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver-copy')).toBeDefined());
    expect(await offeredAfterAdd()).toEqual([]);
  });

  it('hands focus to the slot `onAdd` names when the new tab covers the trigger (#2862 ② R C4)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(false, false, undefined, 'receiver-copy'));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver-copy')).toHaveFocus());
  });

  it('ignores a value `onAdd` returns unless the addition opts in with `returnsOpened` (#2862 ② R2 C10)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(false, false, undefined, 'receiver-copy', { returnsOpened: false }));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver-copy')).toBeDefined());
    await act(async () => {});
    expect(tabOf('receiver-copy')).not.toHaveFocus();
    // Existing callback shapes still type-check: async and value-returning ones.
    const additions: AnalysisPanelAddition[] = [{ items: [], onAdd: async () => {} }, { items: [], onAdd: draft => [draft].length }];
    expect(additions).toHaveLength(2);
  });

  it('does not offer a placed panel again once its only slot is collapsed (#2862 ② R2 C3)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true, true, 'follow', 'receiver-copy'));
    await addFromRow();
    await waitFor(() => expect(tabOf('receiver-copy')).toBeDefined());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '수신 패널 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '위로 접기' }));
    expect(await offeredAfterAdd()).toEqual([]);
  });

  it('offers both modes for a panel not placed, whatever stray `placed` the menu passed (#2862 ② R2 C8)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true, true, 'hold', undefined, { stray: true }));
    const user = userEvent.setup();
    within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: '둘째 수신 패널' });
    const names = screen.getAllByRole('menuitem').map(item => item.textContent ?? '').filter(text => text.startsWith('수신 패널'))
      .map(text => text.replace(/(선택을 따라감|지금 선택으로 고정)$/, ''));
    expect(names).toEqual(['수신 패널', '수신 패널 · 선택 유지']);
  });

  it.each([
    ['holds the picked key', ['equipment'], undefined, ['수신 패널', '수신 패널 · 선택 유지', '둘째 수신 패널', '둘째 수신 패널 · 선택 유지']],
    ['holds another key only', ['region'], undefined, ['수신 패널', '둘째 수신 패널', '둘째 수신 패널 · 선택 유지']],
    ['is placed and could only be held again', ['region'], 'hold', ['둘째 수신 패널', '둘째 수신 패널 · 선택 유지']],
  ] as const)('offers «선택 유지» by what the panel can hold: it %s (#4493)', async (_name, holds, again, expected) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(true, true, again, again && 'bars', { holds, returnsOpened: false }));
    const user = userEvent.setup();
    within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: '둘째 수신 패널' });
    expect(screen.getAllByRole('menuitem').map(item => (item.textContent ?? '').replace(/(선택을 따라감|지금 선택으로 고정)$/, ''))
      .filter(name => name.includes('수신 패널'))).toEqual(expected);
  });

  it('moves focus to the added panel tab after «선택 유지» too, by the panel id of the held choice (#2862 R C5)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPage(false, true));
    await addFromRow('수신 패널 · 선택 유지');
    await waitFor(() => expect(tabOf('receiver')).toHaveFocus());
  });

  it.each(['unmounted', 'suspended'] as const)('shows only declaration actions after the live frame is %s', async frame => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    const onAdd = vi.fn();
    const view = render(chipPage('live', onAdd));
    await screen.findByRole('group', { name: '다음 분석' });
    const user = userEvent.setup();
    await user.click(chipMore());
    expect(screen.getByRole('menuitem', { name: '조건으로' })).toBeVisible();
    await user.keyboard('{Escape}');
    view.rerender(chipPage(frame, onAdd));
    await user.click(chipMore());
    expect(chipItems().map(item => item.textContent)).toEqual(['나누기', '새 패널', '다른 분석', '지우기']);
  });

  it('falls back to declarations when the source panel stays mounted in a background tab', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(chipPage('live'));
    await screen.findByRole('group', { name: '다음 분석' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: '옆 패널' }));
    await screen.findByText('옆 패널 본문');
    await user.click(chipMore());
    expect(chipItems().map(item => item.textContent)).toEqual(['나누기', '새 패널', '다른 분석', '지우기']);
  });

  it.each(['hidden', 'absent', 'duplicate'] as const)('hides add actions for a %s source without a unique add-enabled owner', async source => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    const onAdd = vi.fn();
    const workspaces = [
      { id: 'owner', source: source !== 'absent', add: false },
      { id: 'other', source: source === 'duplicate', add: true },
    ];
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={chipRegistry} slots={chipSlots}>
      <PlatformPage>{workspaces.map(workspace => {
        const panelId = workspace.source ? setOutput.panelId : 'unrelated';
        return <PanelWorkspace key={workspace.id} label={chipLabel(workspace.id)} persistKey={workspace.id}
          presets={[{ id: 'only', label: chipLabel('Preset'), layout: { type: 'group', panels: ['primary', panelId], active: panelId } }]}
          initialPreset="only"
          analysisPanelAddition={workspace.add ? { items: [{ id: 'receiver', title: chipLabel('수신 패널') }], onAdd } : undefined}
          panels={[
            { id: 'primary', title: chipLabel('Primary'), primary: true, render: () => null },
            { id: panelId, title: chipLabel(workspace.id === 'owner' ? 'Bars' : 'Other bars'), render: () => workspace.source
              ? <AnalysisChartFrame chartId={workspace.id} title="Chart" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput} nextAnalysis />
              : null },
          ]} />;
      })}</PlatformPage>
    </PlatformProvider></I18nProvider>);
    const user = userEvent.setup();
    if (source === 'hidden') {
      await screen.findByRole('group', { name: '다음 분석' });
      await user.click(screen.getByRole('button', { name: 'Bars 동작' }));
      await user.click(screen.getByRole('menuitem', { name: '숨기기' }));
      await waitFor(() => expect(screen.queryByRole('group', { name: '다음 분석' })).toBeNull());
    }
    if (source === 'duplicate') await waitFor(() => expect(screen.getAllByRole('group', { name: '다음 분석' })).toHaveLength(2));
    await user.click(chipMore());
    expect(onAdd).not.toHaveBeenCalled();
    expect(chipItems().map(item => item.textContent)).toEqual(['나누기', '다른 분석', '지우기']);
  });

  it('uses the set output drill declaration when a local point drill is also configured', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    const value = vi.fn(() => 'local-value');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={chipRegistry}>
      <AnalysisChartFrame chartId="set" title="Set" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput}
        nextAnalysis nextAnalysisPointDrill={{ level: 'step', value }} />
    </PlatformProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(within(nextRow()).getByRole('button', { name: '나누기' }));
    await user.click(screen.getByRole('menuitem', { name: '단계 · a' }));
    expect(search().get('step')).toBe('a');
    expect(value).not.toHaveBeenCalled();
  });

  it.each(['inline', 'folded'] as const)('returns period cancellation to the origin chip actions in the %s surface', async surface => {
    const from = '2026-09-01T00:00:00';
    const mid = '2026-09-01T01:00:00';
    const to = '2026-09-01T02:00:00';
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}&range=${mid}/${to}&equipment=a`);
    const foldChips = stubChipMeasurements();
    const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={fittedChipRegistry} slots={{ contextBar: <FittedChips /> }}>
      <PlatformPage><AnalysisChartFrame chartId="sel" title="Sel" unit="s" nextAnalysis analysisSelectionOutput={output}
        series={[{ ...A, points: [[from, 1], [mid, 2], [to, 3]] }]} /></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img', { name: /Sel/ });
    const user = userEvent.setup();
    const origin = { name: /date .* 동작$/ };
    const list = () => screen.queryByRole('dialog', { name: '분석 선택' });
    if (surface === 'folded') {
      foldChips(container);
      await user.click(chipControls().getByRole('button', { name: '+1 ›' }));
    }
    await user.click((surface === 'folded' ? within(list()!) : chipControls()).getByRole('button', origin));
    await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
    expect(within(screen.getByRole('group', { name: '구간 적용 확인' })).getByRole('button', { name: '적용' })).toHaveFocus();
    expect(list()).toBeNull();
    await user.keyboard('{Escape}');
    const restored = surface === 'folded' ? within(await screen.findByRole('dialog', { name: '분석 선택' })) : chipControls();
    expect(restored.getByRole('button', origin)).toHaveFocus();
    expect(search().get('from')).toBe(from);
    // Applying clears the selection with the period, so focus goes to the chart's brush tool, not the vanishing chip.
    await user.click(restored.getByRole('button', origin));
    await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
    await user.click(within(screen.getByRole('group', { name: '구간 적용 확인' })).getByRole('button', { name: '적용' }));
    expect(search().get('from')).toBe(mid);
    await waitFor(() => expect(screen.queryByRole('button', origin)).toBeNull());
    expect(list()).toBeNull();
    expect(screen.getByRole('button', { name: '구간 선택' })).toHaveFocus();
  });

  it('shares disabled reasons and leaves a blocked action open', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a&equipment=b');
    render(chipPage('live'));
    const row = within(await screen.findByRole('group', { name: '다음 분석' }));
    const user = userEvent.setup();
    await user.click(chipControls().getByRole('button', { name: /동작$/ }));
    const drill = screen.getByRole('menuitem', { name: '나누기' });
    const reason = (item: HTMLElement) => document.getElementById(item.getAttribute('aria-describedby')!)?.textContent;
    expect(drill).toHaveAttribute('aria-disabled', 'true');
    expect(reason(drill)).toBe(reason(row.getByRole('button', { name: '나누기' })));
    await user.click(drill);
    expect(screen.getByRole('menu')).toBeVisible();
    expect(search().has('step')).toBe(false);
  });

  it('shares plain range actions and returns from period confirmation to the chip', async () => {
    const from = '2026-09-01T00:00:00';
    const mid = '2026-09-01T01:00:00';
    const to = '2026-09-01T02:00:00';
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM&from=${from}&to=${to}`);
    const onSelect = vi.fn();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry} slots={chipSlots}>
      <PlatformPage><AnalysisChartFrame chartId="sel" title="Sel" unit="s" nextAnalysis analysisSelectionOutput={output}
        series={[{ ...A, points: [[from, 1], [mid, 2], [to, 3]] }]}
        selectionActions={[{ id: 'extra', label: '추가 동작', onSelect }]} /></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    brush([parseDateTime(mid, 'from').getTime(), parseDateTime(to, 'to').getTime()]);
    expect(within(nextRow()).getByRole('button', { name: '추가 동작' })).toBeVisible();
    const more = chipControls().getByRole('button', { name: /동작$/ });
    const user = userEvent.setup();
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: '추가 동작' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ from: mid, to }));
    expect(more).toHaveFocus();
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
    const confirmation = within(screen.getByRole('group', { name: '구간 적용 확인' }));
    expect(confirmation.getByRole('button', { name: '적용' })).toHaveFocus();
    expect(search().get('from')).toBe(from);
    await user.keyboard('{Escape}');
    expect(more).toHaveFocus();
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: '조건으로' }));
    await user.click(within(screen.getByRole('group', { name: '구간 적용 확인' })).getByRole('button', { name: '적용' }));
    expect(search().get('from')).toBe(mid);
  });

  it.each(['{Enter}', ' ', '{ArrowDown}'])('opens chip actions with %j and restores focus on Escape', async key => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(chipPage('live'));
    const user = userEvent.setup();
    const more = chipMore();
    chipControls().getByRole('button', { name: /선택 지우기$/ }).focus();
    await user.tab();
    expect(more).toHaveFocus();
    await user.keyboard(key);
    expect(screen.getByRole('menuitem', { name: '나누기' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(more).toHaveFocus();
  });
});

describe('Categorized panel picker from a selection (#2744)', () => {
  const category = { id: 'detail', title: chipLabel('상세') };
  const disabledReason = '이 선택으로는 현재 단계를 분석할 수 없습니다.';
  const foldedRegistry = createRegistry({
    spaces: fittedChipRegistry.spaces, groups: fittedChipRegistry.groups,
    menus: fittedChipRegistry.menus.map(menu => ({ ...menu,
      panels: [...menu.panels!, ...chipRegistry.menus[0]!.panels!.filter(panel => panel.id.startsWith('receiver'))],
    })),
  });
  const mountPicker = async (entry: 'chart' | 'chip' | 'folded chip', categorized = true, hold = false) => {
    const folded = entry === 'folded chip';
    const fold = folded ? stubChipMeasurements() : undefined;
    const range = folded ? '&from=2026-09-01T00:00:00&to=2026-09-01T02:00:00&range=2026-09-01T01:00:00/2026-09-01T02:00:00' : '';
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM&equipment=a${range}`);
    const onAdd = vi.fn();
    const items: PanelAddItem[] = [
      { id: 'receiver', title: chipLabel('수신 패널'), kind: 'table' },
      { id: 'receiver-two', title: chipLabel('둘째 수신 패널'), disabledReason: chipLabel(disabledReason) },
      // Categories opt in at the catalog level even if the categorized entry doesn't accept this input.
      { id: 'bars', title: chipLabel('입력을 받지 않는 패널'), again: 'follow', ...(categorized && { category }) },
    ];
    const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={folded ? foldedRegistry : chipRegistry}
      slots={folded ? { contextBar: <FittedChips /> } : chipSlots}>
      <PlatformPage><PanelWorkspace label={chipLabel('Workspace')} persistKey="selection-picker" initialMode="stack"
        presets={[{ id: 'only', label: chipLabel('Preset'), layout: { type: 'group', panels: ['bars'] } }]} initialPreset="only"
        analysisPanelAddition={{ items, onAdd, hold }}
        panels={[{ id: 'bars', title: chipLabel('Bars'), primary: true, render: () =>
          <AnalysisChartFrame chartId="picker" title="Picker chart" series={[A]} unit="s" xType="category" analysisSelectionOutput={setOutput} nextAnalysis /> }]} />
      </PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('group', { name: '다음 분석' });
    const user = userEvent.setup();
    if (fold) {
      fold(container);
      await user.click(chipControls().getByRole('button', { name: '+1 ›' }));
    }
    const opener = entry === 'chart' ? within(nextRow()).getByRole('button', { name: '새 패널' })
      : folded ? within(screen.getByRole('dialog', { name: '분석 선택' })).getByRole('button', { name: /a 동작$/ }) : chipMore();
    await user.click(opener);
    if (entry !== 'chart') {
      const item = screen.getByRole('menuitem', { name: '새 패널' });
      item.focus();
      await user.keyboard(categorized ? '{Enter}' : '{ArrowRight}');
    }
    return { user, opener, onAdd };
  };
  const picker = () => within(screen.getByRole('dialog', { name: '새 패널' }));
  const entries = ['chart', 'chip'] as const;
  const addingPickerPage = (panelCategory?: PanelAddItem['category']) =>
    <I18nProvider><PlatformProvider adapter={adapter} registry={chipRegistry} slots={chipSlots}>
      <PlatformPage><AddingWorkspace below extraCandidate={false} category={panelCategory} slot="receiver-copy" /></PlatformPage>
    </PlatformProvider></I18nProvider>;

  beforeEach(() => vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }));
  afterEach(() => vi.unstubAllGlobals());

  it('focuses the returned tab when the categorized picker adds its last candidate in a new row', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&equipment=a');
    render(addingPickerPage(category));
    const user = userEvent.setup();
    await user.click(within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }));
    await user.click(picker().getByRole('option', { name: '수신 패널' }));
    const added = await screen.findByRole('tab', { name: '수신 패널' });
    expect(added).toHaveAttribute('data-tab-panel-id', 'receiver-copy');
    expect(screen.getByRole('img', { name: /Adding chart/ })).toBeVisible();
    expect(within(nextRow()).queryByRole('button', { name: '새 패널' })).toBeNull();
    await waitFor(() => expect(added).toHaveFocus());
  });

  it.each(entries)('keeps the flat add menu for an uncategorized catalog from %s', async entry => {
    const { user, onAdd } = await mountPicker(entry, false);
    expect(screen.queryByRole('dialog', { name: '새 패널' })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: '수신 패널' }));
    expect(onAdd).toHaveBeenCalledExactlyOnceWith({ source: 'home/receiver', inputs: { equipment: { shape: 'set', values: ['a'] } } });
  });

  it.each(entries)('labels the input and lists only compatible panels from %s', async entry => {
    const { user, onAdd } = await mountPicker(entry);
    expect(picker().getByText('입력: equipmentId a')).toBeVisible();
    const column = picker().getByRole('group', { name: /^기타/ });
    expect(within(column).getAllByRole('option').map(option => option.getAttribute('aria-label'))).toEqual(['수신 패널', '둘째 수신 패널']);
    expect(picker().queryByText('종류로 만들기')).toBeNull();
    expect(picker().queryByRole('checkbox', { name: '추가하면 고정' })).toBeNull();
    expect(picker().getByRole('combobox')).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');
    const unavailable = within(column).getByRole('option', { name: '둘째 수신 패널' });
    expect(unavailable).toHaveAttribute('aria-selected', 'true');
    expect(unavailable).toHaveTextContent(disabledReason);
    expect(unavailable).toHaveAccessibleDescription(expect.stringContaining(disabledReason));
    expect(within(picker().getByRole('complementary')).getByText(disabledReason)).toBeVisible();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it.each(entries)('adds from %s with the exact selection draft', async entry => {
    const { user, onAdd, opener } = await mountPicker(entry, true, true);
    const column = within(picker().getByRole('group', { name: /^기타/ }));
    await user.click(column.getByRole('option', { name: '수신 패널 · 선택 유지' }));
    expect(onAdd).toHaveBeenCalledExactlyOnceWith({ source: 'home/receiver', inputs: { equipment: { shape: 'set', values: ['a'] } }, mode: 'hold' });
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each([...entries, 'folded chip'] as const)('returns focus to the %s opener on Escape', async entry => {
    const { user, opener } = await mountPicker(entry);
    expect(picker().getByRole('combobox')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '새 패널' })).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  const rangeStart = '2026-09-01T01:00:00';
  const rangeEnd = '2026-09-01T02:00:00';
  const pickerSession = testSession(['platform:view', 'analytics:view'], {
    scopes: ['MEM', 'FDRY'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 })),
  });
  const scopeAdapter = testAdapter({ session: () => pickerSession });
  const labeledRegistry = createRegistry({
    spaces: foldedRegistry.spaces, groups: foldedRegistry.groups,
    menus: foldedRegistry.menus.map(menu => {
      const panels = menu.panels!;
      const writer = panels.find(panel => panel.id === setOutput.panelId)!;
      const firstWriter = { ...writer, id: 'labeled-bars', outputs: writer.outputs.map(item => ({
        ...item, selection: { ...item.selection!, label: chipLabel('설비') },
      })) };
      return { ...menu, panels: [firstWriter, ...panels.map(panel => panel.id === 'receiver' ? {
        ...panel, displayInputs: { page: [...panel.displayInputs.page!, { key: output.key, selection: 'highlight' as const }] },
      } : panel)] };
    }),
  });

  async function mountRoundOne({ folded, selected }: { folded?: boolean; selected: AnalysisSelection }) {
    const isRange = selected.shape === 'range';
    const activeOutput = isRange ? output : setOutput;
    const params = new URLSearchParams({ v: '1', scopeId: 'MEM', from: '2026-09-01T00:00:00', to: rangeEnd });
    if (isRange) params.set(output.key, `${selected.from}/${selected.to}`);
    else selected.values.forEach(value => params.append(setOutput.key, value));
    if (folded) params.set(output.key, `${rangeStart}/${rangeEnd}`);
    window.history.replaceState(null, '', `/?${params}`);
    const measure = folded ? stubChipMeasurements() : undefined;
    const onAdd = vi.fn();
    let changeScope!: () => void;
    function ScopeControl() {
      const { setGlobal } = usePlatform();
      changeScope = () => setGlobal({ scopeId: 'FDRY' });
      return <button type="button">Outside control</button>;
    }
    const tree = (receiverTitle: string) => <I18nProvider><PlatformProvider adapter={scopeAdapter} registry={labeledRegistry}
      slots={folded ? { contextBar: <FittedChips /> } : chipSlots}>
      <ScopeControl />
      <PlatformPage><PanelWorkspace label={chipLabel('Workspace')} persistKey="selection-picker-round-one" initialMode="stack"
        presets={[{ id: 'only', label: chipLabel('Preset'), layout: { type: 'group', panels: [activeOutput.panelId] } }]} initialPreset="only"
        analysisPanelAddition={{ items: [{ id: 'receiver', title: chipLabel(receiverTitle), category }], onAdd }}
        panels={[{ id: activeOutput.panelId, title: chipLabel('Chart panel'), primary: true, render: () =>
          <AnalysisChartFrame chartId="picker-round-one" title="Picker chart" unit="s" analysisSelectionOutput={activeOutput} nextAnalysis
            xType={isRange ? 'time' : 'category'} series={isRange ? [{ ...A, points: [[rangeStart, 1], [rangeEnd, 2]] }] : [A]} /> },
          { id: 'labeled-bars', title: chipLabel('Labeled writer'), render: () => null }]} />
      </PlatformPage>
    </PlatformProvider></I18nProvider>;
    const { container, rerender } = render(tree('수신 패널'));
    await screen.findByRole('group', { name: '다음 분석' });
    const user = userEvent.setup();
    if (measure) {
      measure(container);
      await user.click(chipControls().getByRole('button', { name: '+1 ›' }));
    }
    const chipOpener = () => (folded ? within(screen.getByRole('dialog', { name: '분석 선택' })) : chipControls())
      .getByRole('button', { name: isRange ? /date .* 동작$/ : /설비 .* 동작$/ });
    const openChipPicker = async () => {
      await user.click(chipOpener());
      await user.click(screen.getByRole('menuitem', { name: '새 패널' }));
    };
    return { user, onAdd, changeScope, chipOpener, openChipPicker, fallback: container.querySelector('[data-platform-page-content]')!,
      renameReceiver: (title: string) => rerender(tree(title)) };
  }

  it.each([...entries, 'folded chip'] as const)('moves focus to the page when Scope removes the %s picker and opener', async entry => {
    const { user, changeScope, chipOpener, openChipPicker, fallback } = await mountRoundOne({
      folded: entry === 'folded chip', selected: { shape: 'set', values: ['a'] },
    });
    const opener = entry === 'chart' ? within(nextRow()).getByRole('button', { name: '새 패널' }) : chipOpener();
    if (entry === 'chart') await user.click(opener);
    else await openChipPicker();
    expect(picker().getByRole('combobox')).toHaveFocus();
    act(changeScope);
    expect(search().get('scopeId')).toBe('FDRY');
    expect(opener).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '새 패널' })).toBeNull();
    await waitFor(() => expect(fallback).toHaveFocus());
  });

  it('keeps focus already claimed by a surviving control when Scope removes the chip picker', async () => {
    const { changeScope, openChipPicker } = await mountRoundOne({ selected: { shape: 'set', values: ['a'] } });
    await openChipPicker();
    const outside = screen.getByRole('button', { name: 'Outside control' });
    act(() => {
      outside.focus();
      changeScope();
    });
    await act(() => new Promise(resolve => { setTimeout(resolve, 0); }));
    expect(screen.queryByRole('dialog', { name: '새 패널' })).toBeNull();
    expect(outside).toHaveFocus();
  });

  it('builds chip actions on demand and keeps the subscription mounted during the picker handoff', async () => {
    const subscribe = vi.spyOn(nextAnalysisBridge, 'usePublishedNextAnalysis');
    try {
      const { user, chipOpener, renameReceiver } = await mountRoundOne({ selected: { shape: 'set', values: ['a'] } });
      expect(subscribe).not.toHaveBeenCalled();
      await user.click(chipOpener());
      expect(subscribe).toHaveBeenCalledWith({ ...setOutput, panelId: 'labeled-bars' });
      await user.click(screen.getByRole('menuitem', { name: '새 패널' }));
      expect(picker().getByRole('option', { name: '수신 패널' })).toBeVisible();
      renameReceiver('바뀐 수신 패널');
      expect(picker().getByRole('option', { name: '바뀐 수신 패널' })).toBeVisible();
      await user.keyboard('{Escape}');
      subscribe.mockClear();
      renameReceiver('닫힌 뒤 바뀐 수신 패널');
      expect(subscribe).not.toHaveBeenCalled();
    } finally {
      subscribe.mockRestore();
    }
  });

  it.each([
    { key: setOutput.key, selected: { shape: 'set', values: ['a', 'b'] }, label: '설비 a 외 1' },
    { key: output.key, selected: { shape: 'range', from: rangeStart, to: rangeEnd }, label: `date ${rangeStart} – ${rangeEnd}` },
  ] satisfies { key: string; selected: AnalysisSelection; label: string }[])('shares the exact $key label and draft across chart and chip', async ({ key, selected, label }) => {
    const { user, onAdd, openChipPicker } = await mountRoundOne({ selected });
    await user.click(within(nextRow()).getByRole('button', { name: '새 패널' }));
    expect(picker().getByText(`입력: ${label}`)).toBeVisible();
    await user.click(picker().getByRole('option', { name: '수신 패널' }));
    const draft = { source: 'home/receiver', inputs: { [key]: selected } };
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(draft);
    await openChipPicker();
    expect(picker().getByText(`입력: ${label}`)).toBeVisible();
    await user.click(picker().getByRole('option', { name: '수신 패널' }));
    expect(onAdd.mock.calls).toEqual([[draft], [draft]]);
  });
});

type SourceRow = { id: string };
type SourcePage = { rows: SourceRow[]; total?: number; truncated?: boolean };
type ReadSourceRows = (request: MenuQuery, signal?: AbortSignal) => Promise<ApiResponse<SourcePage>>;
const sourceEndpoint = defineEndpoint<{ selected: string[] }, SourcePage>({
  id: 'fixture.sourceRows', menuId: 'home', paramKeys: { selected: true }, permission: 'platform:view',
  requiresScope: true, context: {}, kinds: [], mergeTimeDomain: false, limits: { maxRows: 2 },
});
const sourceDeclaration = {
  endpoint: sourceEndpoint,
  params: (selection: AnalysisSelection) => ({
    selected: selection.shape === 'set' ? selection.values : [selection.from, selection.to],
  }),
  columns: [{ id: 'id', header: 'Source ID', value: (row: SourceRow) => row.id }],
  getRowId: (row: SourceRow) => row.id,
};
function SourceRowsSlot() {
  const { ref } = useDetailPanelSlotHost();
  return <aside ref={ref} />;
}
function sourceRowsChart({ outcome = 'ok', data = { rows: [{ id: 'source-1' }] }, declared = true, url = 'equipment=a',
  axis = 'category', mounted = true, validateScope, readRows, maxRows, wrapChart, fittedChips = false, closeOnSuperseded, publishOnPointClick }: {
  outcome?: ApiResponse<SourcePage>['outcome']; data?: SourcePage | null; declared?: boolean;
  url?: string; axis?: 'category' | 'time'; mounted?: boolean; validateScope?: PlatformAdapter['validateScope'];
  readRows?: ReadSourceRows;
  maxRows?: number;
  wrapChart?: (chart: ReactNode) => ReactNode;
  fittedChips?: boolean;
  closeOnSuperseded?: boolean;
  publishOnPointClick?: boolean;
} = {}) {
  const menuQuery = vi.fn(readRows ?? (async () => ({ ...await none(), data, outcome })));
  const sourceAdapter = testAdapter({ session: () => session, menuQuery, ...(validateScope && { validateScope }) });
  const range = url.includes('range=');
  const dates = ['2026-09-01T00:00:00', '2026-09-01T01:00:00'];
  const series = axis === 'time' ? { ...A, points: dates.map((date, index): [string, number] => [date, index + 1]) } : A;
  window.history.replaceState(null, '', `/?v=1&scopeId=MEM&${url}`);
  const chartRegistry = fittedChips ? fittedChipRegistry : range ? rangeRegistry : chipRegistry;
  const rowDeclaration = maxRows === undefined ? sourceDeclaration : { ...sourceDeclaration, maxRows };
  const declaration = closeOnSuperseded === undefined ? rowDeclaration : { ...rowDeclaration, closeOnSuperseded };
  function SourceChart() {
    const [pointKeys, setPointKeys] = useState<readonly string[]>([]);
    return <AnalysisChartFrame chartId="source" title="Source" unit="s" series={[series]} xType={axis} nextAnalysis
      analysisSelectionOutput={range ? output : setOutput} selectionActions={({ from }) => <Button>{publishOnPointClick === undefined ? 'Extra' : `Extra ${from}`}</Button>}
      markSelection={publishOnPointClick === undefined ? undefined : {
        pointKeys, publishOnPointClick, onChange: patch => setPointKeys(patch.pointKeys ?? []),
      }} nextAnalysisRows={declared ? declaration : undefined} />;
  }
  const chart = mounted && <SourceChart />;
  const { container } = render(<I18nProvider><PlatformProvider adapter={sourceAdapter} registry={chartRegistry}
    slots={fittedChips ? { contextBar: <FittedChips /> } : chipSlots}>
    <DetailPanelSlotProvider><PlatformPage>
      <AnalysisPanelAddContext.Provider value={{ items: [{ id: 'receiver', title: chipLabel('수신 패널'), placed: false }], onAdd: vi.fn() }}>
        {wrapChart ? wrapChart(chart) : chart}
      </AnalysisPanelAddContext.Provider>
    </PlatformPage><SourceRowsSlot /></DetailPanelSlotProvider>
  </PlatformProvider></I18nProvider>);
  return Object.assign(menuQuery, { container });
}
const sourceRowButton = () => within(nextRow()).getByRole('button', { name: '원본 행' });
const sourceDrawer = () => screen.findByRole('dialog', { name: '원본 행' });

describe('Next analysis source rows', () => {
  let restoreGeometry: () => void;
  beforeEach(() => { restoreGeometry = stubCompactTableGeometry(800); });
  afterEach(() => { restoreGeometry(); });

  it('keeps the published set and source rows while a plain click marks a different point', async () => {
    sourceRowsChart({ publishOnPointClick: false });
    await screen.findByRole('img', { name: /Source/ });
    pointClick('b');
    expect(search().getAll(setOutput.key)).toEqual(['a']);
    expect(within(nextRow()).getByRole('button', { name: 'Extra b' })).toBeVisible();
    await userEvent.click(sourceRowButton());
    expect(await within(await sourceDrawer()).findByText('source-1')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: '이 지점만 선택' }));
    expect(search().getAll(setOutput.key)).toEqual(['b']);
    pointClick('a', { shiftKey: true });
    expect(search().getAll(setOutput.key)).toEqual(['b', 'a']);
  });

  it.each([
    { incoming: 'settings', closeOnSuperseded: true, restoresRows: false },
    { incoming: 'rows', closeOnSuperseded: true, restoresRows: false },
    { incoming: 'settings', closeOnSuperseded: undefined, restoresRows: true },
  ])('shares the detail slot when $incoming opens (closeOnSuperseded=$closeOnSuperseded)', async ({ incoming, closeOnSuperseded, restoresRows }) => {
    function Workspace({ chart }: { chart: ReactNode }) {
      const [settings, setSettings] = useState(false);
      const panel = { id: 'target', source: { kind: 'declared', panel: 'target' } as const, inputs: [], outputs: [] };
      return <>{chart}<button onClick={() => setSettings(true)}>Open settings</button>
        {settings && <PanelSettingsDrawer title={{ ko: '대상', en: 'Target' }} panel={panel} value={{ version: 1, instances: [panel] }}
          selectionOf={() => null} onChange={vi.fn()} onClose={() => setSettings(false)} />}
      </>;
    }
    sourceRowsChart({ closeOnSuperseded, wrapChart: chart => <Workspace chart={chart} /> });
    const opens = {
      settings: async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
        return screen.findByRole('dialog', { name: '대상' });
      },
      rows: async () => { await userEvent.click(sourceRowButton()); return sourceDrawer(); },
    };
    await opens[incoming === 'settings' ? 'rows' : 'settings']();
    const active = await opens[incoming === 'settings' ? 'settings' : 'rows']();
    fireEvent.keyDown(active, { key: 'Escape' });
    if (restoresRows) expect(await sourceDrawer()).toBeVisible();
    else expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['equipment=a', ['나누기', '새 패널', '다른 분석', '원본 행', '조건으로', '지우기']],
    ['range=a/b', ['원본 행', '주석 남기기', 'Extra', '지우기']],
  ] as const)('places the action in the next-analysis order (%s)', (url, expected) => {
    sourceRowsChart({ url });
    expect(within(nextRow()).getAllByRole('button').map(button => button.textContent)).toEqual(expected);
  });

  it.each([{ declared: false }, { url: 'other=1' }, { mounted: false }])('hides the action without both a mounted declaration and selection (%j)', async options => {
    const menuQuery = sourceRowsChart(options);
    expect(screen.queryByRole('button', { name: '원본 행' })).toBeNull();
    if (!options.url) {
      await userEvent.setup().click(chipMore());
      expect(screen.queryByRole('menuitem', { name: '원본 행' })).toBeNull();
    }
    expect(menuQuery).not.toHaveBeenCalled();
  });

  it.each([
    { url: 'equipment=a&equipment=b', subtitle: 'a, b', selected: ['a', 'b'] },
    { url: 'from=2026-09-01T00:00:00&to=2026-09-01T01:00:00&range=2026-09-01T00:00:00/2026-09-01T01:00:00',
      axis: 'time' as const, subtitle: /2026-09-01 00:00.*→.*2026-09-01 01:00/, selected: ['2026-09-01T00:00:00', '2026-09-01T01:00:00'] },
  ])('reads the selected rows through the scoped adapter ($url)', async ({ url, axis, subtitle, selected }) => {
    const menuQuery = sourceRowsChart({ url, axis });
    expect(menuQuery).not.toHaveBeenCalled();
    await userEvent.setup().click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    expect(drawer.getByText(subtitle)).toBeVisible();
    expect(await drawer.findByRole('cell', { name: 'source-1' })).toBeVisible();
    expect(menuQuery).toHaveBeenCalledExactlyOnceWith({
      endpoint: sourceEndpoint.id, context: { scopeId: 'MEM' }, params: { selected },
    }, expect.any(AbortSignal));
  });

  it('waits for the server to validate the selected Scope before requesting rows', async () => {
    let finishValidation!: (scope: ScopeCheck) => void;
    const validation = new Promise<ScopeCheck>(resolve => { finishValidation = resolve; });
    const menuQuery = sourceRowsChart({ validateScope: () => validation });
    await userEvent.setup().click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    expect(menuQuery).not.toHaveBeenCalled();
    await act(async () => { finishValidation({ status: 'valid', grantedRooms: [] }); });
    expect(await drawer.findByRole('cell', { name: 'source-1' })).toBeVisible();
    expect(menuQuery).toHaveBeenCalledTimes(1);
  });

  it('follows an edited selection and closes when it is cleared', async () => {
    const menuQuery = sourceRowsChart();
    await screen.findByRole('img', { name: /Source/ });
    await userEvent.setup().click(sourceRowButton());
    const drawer = await sourceDrawer();
    await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
    pointClick('b');
    expect(within(drawer).getByText('b')).toBeVisible();
    await waitFor(() => expect(menuQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: { selected: ['b'] } }), expect.any(AbortSignal),
    ));
    await userEvent.setup().click(within(nextRow()).getByRole('button', { name: '지우기' }));
    expect(drawer).not.toBeInTheDocument();
  });

  it('does not display rows from B under the subtitle of cached selection A', async () => {
    const respond = async (request: MenuQuery): Promise<ApiResponse<SourcePage>> => {
      const { selected } = request.params as { selected: string[] };
      return { ...await none(), outcome: 'ok', data: { rows: [{ id: `source-${selected[0]}` }] } };
    };
    // Keep revalidation pending so the final A row can only come from the cache.
    const readRows = vi.fn<ReadSourceRows>()
      .mockImplementationOnce(respond)
      .mockImplementationOnce(respond)
      .mockImplementation(() => new Promise(() => {}));
    sourceRowsChart({ readRows });
    await screen.findByRole('img', { name: /Source/ });
    fireEvent.click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    expect(await drawer.findByRole('cell', { name: 'source-a' })).toBeVisible();
    pointClick('b');
    expect(await drawer.findByRole('cell', { name: 'source-b' })).toBeVisible();
    pointClick('a');
    expect(drawer.getByText('a', { exact: true })).toBeVisible();
    expect(drawer.queryByRole('cell', { name: 'source-b' })).not.toBeInTheDocument();
    expect(await drawer.findByRole('cell', { name: 'source-a' })).toBeVisible();
  });

  it('aborts pending source rows when the surface pauses and requests them again on resume', async () => {
    function PausableChart({ children }: { children: ReactNode }) {
      const [paused, setPaused] = useState(false);
      return <>
        <button type="button" onClick={() => setPaused(!paused)}>{paused ? 'Resume surface' : 'Pause surface'}</button>
        <SurfacePauseScope paused={paused}>{children}</SurfacePauseScope>
      </>;
    }
    const readRows = vi.fn<ReadSourceRows>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ data: { rows: [{ id: 'resumed-row' }] }, assessments: [], trust: null, correlationId: 'fixture', outcome: 'ok' });
    const menuQuery = sourceRowsChart({ readRows, wrapChart: chart => <PausableChart>{chart}</PausableChart> });
    fireEvent.click(sourceRowButton());
    await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
    const signal = menuQuery.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Pause surface' }));
    expect(signal?.aborted).toBe(true);
    expect(menuQuery).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Resume surface' }));
    expect(await within(await sourceDrawer()).findByRole('cell', { name: 'resumed-row' })).toBeVisible();
    expect(menuQuery).toHaveBeenCalledTimes(2);
  });

  it('reports all capped rows available across the table pages', async () => {
    const cap = 120;
    sourceRowsChart({ maxRows: cap, data: { rows: Array.from({ length: cap + 1 }, (_, index) => ({ id: `source-${index + 1}` })) } });
    const user = userEvent.setup();
    await user.click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    expect(await drawer.findByText(`표에서 원본 행 ${cap}개를 볼 수 있습니다. 조회 한도에 도달했습니다.`)).toBeVisible();
    expect(await drawer.findByRole('cell', { name: 'source-1' })).toBeVisible();
    expect(drawer.getByRole('table')).toHaveAttribute('aria-rowcount', String(cap + 1));
    const next = drawer.getByRole('button', { name: '다음' });
    await user.click(next);
    expect(await drawer.findByRole('cell', { name: 'source-101' })).toBeVisible();
    expect(next).toBeDisabled();
  });

  it.each([
    { rows: [{ id: 'source-1' }], total: 3 },
    { rows: [{ id: 'source-1' }], truncated: true },
    { rows: [{ id: 'source-1' }, { id: 'source-2' }, { id: 'source-3' }] },
  ])('discloses the number of rows shown for a capped result (%j)', async data => {
    sourceRowsChart({ data });
    await userEvent.setup().click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    const shown = Math.min(data.rows.length, 2);
    expect(await drawer.findByText(`표에서 원본 행 ${shown}개를 볼 수 있습니다. 조회 한도에 도달했습니다.`)).toBeVisible();
    expect(await drawer.findAllByRole('cell')).toHaveLength(shown);
  });

  it.each([
    { outcome: 'forbidden' as const, data: null, message: /권한이 없/ },
    { outcome: 'too_large' as const, data: null, message: '조회 범위가 너무 큽니다' },
    { outcome: 'empty' as const, data: null, message: '조건에 맞는 결과가 없습니다' },
    { outcome: 'ok' as const, data: { rows: [] }, message: '조건에 맞는 결과가 없습니다' },
  ])('shows the result state inside the drawer ($outcome)', async ({ outcome, data, message }) => {
    sourceRowsChart({ outcome, data });
    await userEvent.setup().click(sourceRowButton());
    const drawer = within(await sourceDrawer());
    const state = await drawer.findByText(message, { selector: '[role="alert"] div, [role="status"] div' });
    expect(state).toBeVisible();
    expect(drawer.queryByRole('table')).toBeNull();
  });

  it.each(['Escape', 'close button'])('returns keyboard focus to the row opener after %s', async closeWith => {
    sourceRowsChart();
    const user = userEvent.setup();
    const opener = sourceRowButton();
    within(nextRow()).getByRole('button', { name: '다른 분석' }).focus();
    await user.tab();
    expect(opener).toHaveFocus();
    await user.keyboard('{Enter}');
    const drawer = await sourceDrawer();
    const close = within(drawer).getByRole('button', { name: '상세 닫기' });
    expect(close).toHaveFocus();
    await user.tab();
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    if (closeWith === 'Escape') {
      await user.click(within(drawer).getByRole('button', { name: '크게 보기' }));
      expect(within(drawer).getByRole('button', { name: '원래 크기로' })).toHaveAttribute('aria-pressed', 'true');
      await user.keyboard('{Escape}');
      expect(drawer).toBeInTheDocument();
      await user.keyboard('{Escape}');
    } else await user.click(close);
    expect(drawer).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each(['Escape', 'close button'])('opens the same drawer from the chip and returns focus after %s', async closeWith => {
    sourceRowsChart();
    const user = userEvent.setup();
    const opener = chipMore();
    await user.click(opener);
    await user.click(screen.getByRole('menuitem', { name: '원본 행' }));
    const drawer = await sourceDrawer();
    const close = within(drawer).getByRole('button', { name: '상세 닫기' });
    expect(close).toHaveFocus();
    if (closeWith === 'Escape') await user.keyboard('{Escape}');
    else await user.click(close);
    expect(drawer).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each(['Escape', 'close button'])('returns focus to the originating chip in the folded list after %s', async closeWith => {
    const foldChips = stubChipMeasurements();
    const { container } = sourceRowsChart({ fittedChips: true, url: 'range=a/b&equipment=a' });
    foldChips(container);
    const user = userEvent.setup();
    await user.click(chipControls().getByRole('button', { name: '+1 ›' }));
    const list = () => screen.queryByRole('dialog', { name: '분석 선택' });
    const origin = { name: /date .* 동작$/ };
    await user.click(within(list()!).getByRole('button', origin));
    await user.click(screen.getByRole('menuitem', { name: '원본 행' }));
    const drawer = await sourceDrawer();
    const close = within(drawer).getByRole('button', { name: '상세 닫기' });
    expect(close).toHaveFocus();
    expect(list()).toBeNull();
    if (closeWith === 'Escape') await user.keyboard('{Escape}');
    else await user.click(close);
    expect(drawer).not.toBeInTheDocument();
    const restored = within(await screen.findByRole('dialog', { name: '분석 선택' }));
    await waitFor(() => expect(restored.getByRole('button', origin)).toHaveFocus());
  });
});

describe('directRange reconciles with shared markSelection ranges', () => {
  const lineSeries: ChartSeries[] = [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'line', points: [['a', 1], ['b', 2], ['c', 3]] }];

  async function readyDirectChart() {
    const img = await screen.findByRole('img');
    const chart = {
      getDom: () => img,
      getWidth: () => 200,
      isDisposed: () => false,
      getModel: () => ({ getComponent: () => ({ coordinateSystem: { getRect: () => ({ x: 0, y: 24, width: 120, height: 60 }) } }) }),
      convertToPixel: (_axis: unknown, index: number) => 20 + index * 40,
      on: vi.fn(),
      off: vi.fn(),
    };
    act(() => plot.onReady?.(chart as never));
    return img.parentElement!;
  }

  it('hides directRange while a shared markSelection.range is drawn and clears valid or unrenderable markSelection.range on direct change', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const markChange = vi.fn();
    const directChange = vi.fn();
    const { rerender } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="sel" title="Sel" series={lineSeries} unit="s" xType="category"
        directRange={{ value: { from: 'a', to: 'b' }, onChange: directChange }}
        markSelection={{ pointKeys: [JSON.stringify(['a', 'a'])], range: { from: 'b', to: 'c' }, onChange: markChange }} />
    </PlatformProvider></I18nProvider>);
    const host = await readyDirectChart();
    const startSlider = await waitFor(() => {
      const el = host.querySelector<HTMLButtonElement>('[data-range-grip="start"]');
      expect(el).toBeTruthy();
      return el!;
    });
    // One visible range: while markSelection.range is active, the direct range handle is hidden and Brush summary wins.
    expect(within(summary()).getByText(/선택 구간: b – c/)).toBeTruthy();
    expect(startSlider.hasAttribute('data-active')).toBe(false);

    fireEvent.keyDown(startSlider, { key: 'ArrowRight' });
    expect(markChange).toHaveBeenCalledWith({ range: null });
    expect(directChange).toHaveBeenCalledWith({ from: 'b', to: 'c' });

    markChange.mockClear();
    directChange.mockClear();
    // An unrenderable markSelection.range is also cleared when the user starts a direct range.
    rerender(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="sel" title="Sel" series={lineSeries} unit="s" xType="category"
        directRange={{ value: null, onChange: directChange }}
        markSelection={{ pointKeys: [JSON.stringify(['a', 'a'])], range: { from: 'missing-a', to: 'missing-b' }, onChange: markChange }} />
    </PlatformProvider></I18nProvider>);
    fireEvent.keyDown(startSlider, { key: 'ArrowRight' });
    expect(markChange).toHaveBeenCalledWith({ range: null });
    expect(directChange).toHaveBeenCalledWith({ from: 'b', to: 'c' });
  });

  type Range = { from: string; to: string };
  type Changed = { horizontal?: boolean; points?: [string, number][] };
  const search = () => new URLSearchParams(window.location.search).get('range');
  const grip = (host: HTMLElement, name: string) => host.querySelector<HTMLElement>(`[data-range-grip="${name}"]`)!;
  function pointer(target: EventTarget, type: string, clientX: number, clientY = 10) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
    Object.assign(event, { pointerId: 1, isPrimary: true });
    act(() => { target.dispatchEvent(event); });
  }
  const frame = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
  const x = (index: number) => 20 + index * 40;
  /** Draws a new range from one category to another; `null` leaves the pointer down. */
  async function sweep(host: HTMLElement, from: number, to: number, end: string | null = 'pointerup') {
    pointer(grip(host, 'sweep'), 'pointerdown', x(from));
    pointer(window, 'pointermove', x(to));
    await frame();
    if (end) pointer(window, end, x(to));
  }
  const shownRange = (host: HTMLElement) => {
    const active = ['start', 'end'].map(name => grip(host, name));
    return active[0]!.firstElementChild!.hasAttribute('hidden') ? null : active.map(node => node.getAttribute('aria-valuetext')).join('/');
  };

  async function mountDirect({ range, mark, late, first = 'a' }: { range?: string; mark?: Range; late?: { apply: (screen: PaneScreen) => void }; first?: string } = {}) {
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM${range ? `&range=${range}` : ''}`);
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    const markChange = vi.fn();
    const directChange = vi.fn();
    const proposals: string[] = [];
    // The consumer's own value is not echoed: with an output the chart must not depend on it.
    const chartWith = ({ horizontal, points = [] }: Changed = {}) => <AnalysisChartFrame chartId="sel" title="Sel" series={[{ ...lineSeries[0]!, points: [[first, 1], ['b', 2], ['c', 3], ...points] }]} unit="s" xType="category" nextAnalysis {...(horizontal && { orientation: 'horizontal' })}
      analysisSelectionOutput={output} directRange={{ value: null, onChange: directChange }}
      markSelection={{ pointKeys: [], range: mark ?? null, onChange: markChange }} />;
    // A board pane whose host applies a proposal when it chooses to.
    function Pane({ children }: { children: ReactNode }) {
      const [current, setCurrent] = useState<PaneScreen>({ menuId: 'home', params: {}, query: window.location.search });
      useEffect(() => { late!.apply = setCurrent; }, []);
      return <PaneScreenProvider paneId="one" screen={current} onLeave={() => {}}
        onChange={next => { proposals.push(new URLSearchParams(next.query).get('range') ?? ''); }}>{children}</PaneScreenProvider>;
    }
    const page = (changed?: Changed) => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>{late ? <Pane>{chartWith(changed)}</Pane> : chartWith(changed)}</PlatformProvider></I18nProvider>;
    const { rerender } = render(page());
    const host = await readyDirectChart();
    host.getBoundingClientRect = () => new DOMRect(0, 0, 120, 100);
    await waitFor(() => expect(grip(host, 'start')).toBeTruthy());
    await frame();
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    // A push first stamps the entry it leaves with a replace of the same address. Only a call that changes the address is a write.
    const left = window.location.pathname + window.location.search;
    const writes = () => push.mock.calls.length + replace.mock.calls.filter(([, , url]) => url != null && !String(url).endsWith(left)).length;
    return { host, directChange, markChange, proposals, writes, push, change: (changed: Changed) => rerender(page(changed)) };
  }
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const cancels = {
    pointercancel: () => pointer(window, 'pointercancel', x(1)),
    blur: () => { act(() => { window.dispatchEvent(new Event('blur')); }); },
    'lost capture': (host: HTMLElement) => pointer(host, 'lostpointercapture', x(1)),
  };

  it.each([
    ['no range', undefined],
    ['another range', 'b/c'],
    ['a range the axis cannot draw', 'gone-a/gone-b'],
  ])('previews a pointer move without touching an output that holds %s', async (_name, range) => {
    const { host, directChange, writes } = await mountDirect({ range });
    await sweep(host, 0, 1, null);
    expect(directChange.mock.calls).toEqual([[{ from: 'a', to: 'b' }, 'drag']]);
    expect(shownRange(host)).toBe('a/b');
    expect(search()).toBe(range ?? null);
    expect(writes()).toBe(0);
    pointer(window, 'pointerup', x(1));
    expect(directChange.mock.lastCall).toEqual([{ from: 'a', to: 'b' }]);
    expect(search()).toBe('a/b');
    expect(writes()).toBe(1);
  });

  it('writes one push at release and shows the range it wrote', async () => {
    const { host, push, writes } = await mountDirect({ range: 'b/c' });
    await sweep(host, 0, 1);
    expect(shownRange(host)).toBe('a/b');
    expect(push).toHaveBeenCalledOnce();
    expect(writes()).toBe(1);
    expect(within(summary()).getByText(/선택 구간: a – b/)).toBeTruthy();
  });

  it('writes nothing at a release on the range the output already holds', async () => {
    const { host, directChange, writes } = await mountDirect({ range: 'a/b' });
    await sweep(host, 0, 1);
    expect(directChange.mock.lastCall).toEqual([{ from: 'a', to: 'b' }]);
    expect(writes()).toBe(0);
    expect(shownRange(host)).toBe('a/b');
  });

  it.each(Object.entries(cancels))('puts the output range back on %s without a write', async (_name, cancel) => {
    const { host, directChange, writes } = await mountDirect({ range: 'b/c' });
    await sweep(host, 0, 1, null);
    cancel(host);
    expect(directChange.mock.lastCall).toEqual([{ from: 'b', to: 'c' }]);
    expect(directChange).toHaveBeenCalledTimes(2);
    expect(shownRange(host)).toBe('b/c');
    expect(writes()).toBe(0);
  });

  it.each<[string, Changed]>([
    ['its categories change', { points: [['d', 4]] }],
    ['it turns horizontal', { horizontal: true }],
  ])('puts the output range back without a write when %s under the gesture', async (_name, changed) => {
    const { host, directChange, writes, change } = await mountDirect({ range: 'b/c' });
    await sweep(host, 0, 1, null);
    change(changed);
    await waitFor(() => expect(directChange.mock.lastCall).toEqual([{ from: 'b', to: 'c' }]));
    pointer(window, 'pointerup', x(1));
    expect(directChange).toHaveBeenCalledTimes(2);
    expect(search()).toBe('b/c');
    expect(writes()).toBe(0);
  });

  it('writes two presses on the rail once, at the second press', async () => {
    const { host, directChange, writes } = await mountDirect();
    const press = (index: number) => { pointer(grip(host, 'sweep'), 'pointerdown', x(index)); pointer(window, 'pointerup', x(index)); };
    press(2);
    expect(directChange.mock.calls).toEqual([[{ from: 'c', to: 'c' }, 'drag']]);
    expect(writes()).toBe(0);
    press(0);
    expect(directChange.mock.lastCall).toEqual([{ from: 'a', to: 'c' }]);
    expect(search()).toBe('a/c');
    expect(writes()).toBe(1);
  });

  it('drops the first rail press when the next press is somewhere else', async () => {
    const { host, directChange, writes } = await mountDirect({ range: 'b/c' });
    pointer(grip(host, 'sweep'), 'pointerdown', x(0));
    pointer(window, 'pointerup', x(0));
    pointer(document.body, 'pointerdown', 400);
    expect(directChange.mock.lastCall).toEqual([{ from: 'b', to: 'c' }]);
    expect(shownRange(host)).toBe('b/c');
    expect(writes()).toBe(0);
  });

  it('drops a first rail press on the one day already picked when the next press is somewhere else', async () => {
    const { host, directChange, writes } = await mountDirect({ range: 'a/a' });
    const press = (index: number) => { pointer(grip(host, 'sweep'), 'pointerdown', x(index)); pointer(window, 'pointerup', x(index)); };
    press(0);
    pointer(document.body, 'pointerdown', 400);
    pointer(window, 'pointerup', 400);
    press(2);
    expect(writes()).toBe(0);
    expect(search()).toBe('a/a');
    expect(directChange.mock.calls).toEqual([[{ from: 'c', to: 'c' }, 'drag']]);
    press(1);
    expect(search()).toBe('b/c');
    expect(writes()).toBe(1);
  });

  it.each(['key up', 'blur'])('writes a held, repeating handle key once on %s', async end => {
    const { host, directChange, writes } = await mountDirect({ range: 'a/c' });
    const start = grip(host, 'start');
    start.focus();
    fireEvent.keyDown(start, { key: 'ArrowRight' });
    fireEvent.keyDown(start, { key: 'ArrowRight', repeat: true });
    expect(directChange.mock.calls).toEqual([[{ from: 'b', to: 'c' }, 'drag'], [{ from: 'c', to: 'c' }, 'drag']]);
    expect(writes()).toBe(0);
    if (end === 'blur') act(() => start.blur());
    else fireEvent.keyUp(start, { key: 'ArrowRight' });
    fireEvent.blur(start);
    expect(directChange.mock.lastCall).toEqual([{ from: 'c', to: 'c' }]);
    expect(search()).toBe('c/c');
    expect(writes()).toBe(1);
  });

  it.each(['double-click on the band', 'Escape on a handle'])('clears the output once on %s', async how => {
    const { host, directChange, writes } = await mountDirect({ range: 'a/b' });
    if (how === 'Escape on a handle') fireEvent.keyDown(grip(host, 'end'), { key: 'Escape' });
    else act(() => { host.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x(0), clientY: 50 })); });
    expect(directChange.mock.calls).toEqual([[null]]);
    expect(search()).toBeNull();
    expect(writes()).toBe(1);
    expect(shownRange(host)).toBeNull();
  });

  it.each([
    ['the write', 'b/c', { replace: true }],
    ['no write', 'a/b', { replace: false }],
  ])('clears a stray mark range at release in the history step of %s', async (_name, range, options) => {
    const { host, markChange } = await mountDirect({ range, mark: { from: 'b', to: 'b' } });
    await sweep(host, 0, 1);
    expect(markChange.mock.calls).toEqual([[{ range: null }, options]]);
    expect(search()).toBe('a/b');
  });

  it('draws the output range with the handles only, not as a second band', async () => {
    const { host } = await mountDirect({ range: 'a/b' });
    expect(shownRange(host)).toBe('a/b');
    expect(grip(host, 'start').hasAttribute('data-active')).toBe(true);
    expect(JSON.stringify((plot.option as { series: { markArea?: unknown }[] }).series.map(series => series.markArea))).not.toContain('선택');
  });

  it('ends the gesture and reports the new range when the address changes under it', async () => {
    const { host, directChange } = await mountDirect({ range: 'b/c' });
    await sweep(host, 0, 1, null);
    act(() => { window.history.replaceState(null, '', '/?v=1&scopeId=MEM&range=c/c'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(shownRange(host)).toBe('c/c'));
    expect(directChange.mock.lastCall).toEqual([{ from: 'c', to: 'c' }]);
    directChange.mockClear();
    pointer(window, 'pointerup', x(1));
    expect(directChange).not.toHaveBeenCalled();
    expect(search()).toBe('c/c');
  });

  it('keeps the released range while a pane host has not handed it back, then follows the host', async () => {
    const late = { apply: (_screen: PaneScreen) => {} };
    const { host, proposals } = await mountDirect({ range: 'b/c', late });
    await sweep(host, 0, 1);
    expect(proposals).toEqual(['a/b']);
    expect(shownRange(host)).toBe('a/b');
    act(() => late.apply({ menuId: 'home', params: {}, query: '?v=1&scopeId=MEM&range=a/b' }));
    expect(shownRange(host)).toBe('a/b');
    act(() => late.apply({ menuId: 'home', params: {}, query: '?v=1&scopeId=MEM&range=b/c' }));
    expect(shownRange(host)).toBe('b/c');
  });

  it('shows the output range again when the write is refused', async () => {
    // The address joins the ends with a slash, so it cannot carry an end that has one.
    const { host, directChange, writes } = await mountDirect({ range: 'b/c', first: 'a/1' });
    await sweep(host, 0, 1);
    expect(directChange.mock.calls).toEqual([[{ from: 'a/1', to: 'b' }, 'drag'], [{ from: 'b', to: 'c' }]]);
    expect(shownRange(host)).toBe('b/c');
    expect(search()).toBe('b/c');
    expect(writes()).toBe(0);
  });
});

describe('one reveal of the action row after a pointer drag (#4522)', () => {
  const category = { series: [A], xType: 'category' as const };
  const clear = () => screen.getByRole('button', { name: '지우기' });
  async function watch(run: (reveal: Mock) => void | Promise<void>) {
    const reveal = vi.spyOn(visibleArea, 'revealFocused');
    try { await run(reveal as unknown as Mock); } finally { reveal.mockRestore(); }
  }
  async function mountFrame(props: Partial<AnalysisChartFrameProps>, search = '') {
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM${search}`);
    const node = (next: Partial<AnalysisChartFrameProps>) => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
      <AnalysisChartFrame chartId="sel" title="Sel" series={[]} unit="s" {...frameOverrides({ ...category, ...next })} />
    </PlatformProvider></I18nProvider>;
    const view = render(node(props));
    await screen.findByRole('img');
    return (next: Partial<AnalysisChartFrameProps>) => view.rerender(node(next));
  }

  it.each([
    { owner: 'the chart', props: {} },
    { owner: 'the URL', props: { analysisSelectionOutput: output } },
  ])('reveals the actions of a range $owner owns, once per drag', async ({ props }) => {
    await mountFrame(props);
    await watch(reveal => {
      brush([0, 1]);
      expect(reveal).toHaveBeenCalledExactlyOnceWith(clear().parentElement, expect.anything());
      brush([0, 1]);
      expect(reveal).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole('button', { name: '확대' }));
      expect(reveal).toHaveBeenCalledTimes(2);
    });
  });

  const day = '2026-09-01';
  const at = (hour: string) => `${day}T${hour}:00:00`;
  const time = { series: [{ ...A, points: [[at('00'), 1], [at('01'), 2], [at('02'), 3]] as [string, number][] }], xType: 'time' as const };
  const period = `&${new URLSearchParams({ from: at('00'), to: at('03') })}`;
  const brushHours = (from: string, to: string) => brush([toMs(at(from)), toMs(at(to))]);

  it('closes the open range editor in the commit that settles the drag, so the row is measured with its quick ranges', async () => {
    await mountFrame({ ...time, nextAnalysis: false }, period);
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    await watch(reveal => {
      let measured: string[] = [];
      reveal.mockImplementation((row: HTMLElement) => { measured = within(row).getAllByRole('button').map(button => button.textContent ?? ''); });
      brushHours('00', '01');
      expect(measured).toEqual(expect.arrayContaining(['1시간', '전체', '지우기']));
      expect(screen.queryByRole('group', { name: '시작과 끝으로 구간 선택' })).toBeNull();
      expect(measured).toEqual(within(clear().parentElement!).getAllByRole('button').map(button => button.textContent));
    });
  });

  it.each([false, true])('takes focus out of the editor it closes without a scroll (next analysis: %s)', async nextAnalysis => {
    await mountFrame({ ...time, nextAnalysis, ...(nextAnalysis ? { analysisSelectionOutput: output } : {}) }, period);
    const trigger = screen.getByRole('button', { name: '구간 선택' });
    fireEvent.click(trigger);
    act(() => screen.getByRole('combobox', { name: '구간 시작' }).focus());
    const focus = vi.spyOn(trigger, 'focus');
    brushHours('00', '01');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
    // A plain focus() makes the browser scroll back to the trigger.
    expect(focus.mock.calls.length).toBeGreaterThan(0);
    for (const [options] of focus.mock.calls) expect(options).toEqual({ preventScroll: true });
  });

  it('shows the apply confirmation once when the action row opens it', async () => {
    await mountFrame(time, period);
    brushHours('00', '01');
    await watch(reveal => {
      fireEvent.click(screen.getByRole('button', { name: '분석 구간으로 적용' }));
      const confirm = screen.getByRole('group', { name: '구간 적용 확인' });
      expect(reveal).toHaveBeenCalledExactlyOnceWith(confirm, expect.anything());
      fireEvent.click(screen.getByRole('button', { name: '확대' }));
      expect(reveal).toHaveBeenCalledTimes(1);
    });
  });

  const AB = { from: 'a', to: 'b' };
  const BC = { from: 'b', to: 'c' };
  /** A menu that keeps its own range whatever the chart proposes. */
  const kept = (range: { from: string; to: string } | null) => ({ markSelection: { range, onChange: () => {} } });

  // Decided for #4522 (FIX5): the drag scrolls in its own handler or not at all. The test that let a range echoed one commit later scroll is gone
  // with the request that waited for it.
  it('does not scroll for a range the menu takes in a later commit', async () => {
    const rerender = await mountFrame(kept(null));
    await watch(reveal => {
      brush([0, 1]);
      rerender(kept(AB));
      expect(clear()).toBeVisible();
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not scroll when Reset makes the menu restore the range it declined', async () => {
    const menu = { answer: (_: typeof AB | null) => {} };
    function Menu() {
      const [range, setRange] = useState(AB);
      menu.answer = next => { if (next === null) setRange(BC); };
      return <AnalysisChartFrame chartId="sel" title="Sel" unit="s" series={[A]} xType="category" orientation="vertical"
        markSelection={{ range, onChange: next => { if (next.range !== undefined) menu.answer(next.range); } }} />;
    }
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}><Menu /></PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    await watch(reveal => {
      brush([1, 2]);
      fireEvent.click(screen.getByRole('button', { name: '초기화' }));
      expect(summary().textContent).toContain('b – c');
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not scroll when a new period brings the declined range back', async () => {
    const frame = (range: typeof AB, to: string) => <I18nProvider><AnalysisChartFrame chartId="sel" title="Sel" unit="s" {...time}
      period={{ from: at('00'), to: at(to) }} markSelection={{ range, onChange: () => {} }} /></I18nProvider>;
    const first = { from: at('00'), to: at('01') };
    const second = { from: at('01'), to: at('02') };
    const view = render(frame(first, '03'));
    await screen.findByRole('img');
    await watch(reveal => {
      brushHours('01', '02');
      view.rerender(frame(second, '04'));
      expect(summary().textContent).toContain('01:00 –');
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not scroll when a chart hidden under Activity comes back with the declined range', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const node = (range: typeof AB, mode: 'visible' | 'hidden') => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
      <Activity mode={mode}><AnalysisChartFrame chartId="sel" title="Sel" unit="s" series={[A]} xType="category" orientation="vertical" {...kept(range)} /></Activity>
    </PlatformProvider></I18nProvider>;
    const view = render(node(AB, 'visible'));
    await screen.findByRole('img');
    await watch(reveal => {
      brush([1, 2]);
      view.rerender(node(AB, 'hidden'));
      view.rerender(node(BC, 'hidden'));
      view.rerender(node(BC, 'visible'));
      expect(summary().textContent).toContain('b – c');
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not show an open apply confirmation again when its chart comes back under Activity', async () => {
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM${period}`);
    const node = (mode: 'visible' | 'hidden') => <I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}>
      <Activity mode={mode}><AnalysisChartFrame chartId="sel" title="Sel" unit="s" {...time} /></Activity>
    </PlatformProvider></I18nProvider>;
    const view = render(node('visible'));
    await screen.findByRole('img');
    brushHours('00', '01');
    await watch(reveal => {
      fireEvent.click(screen.getByRole('button', { name: '분석 구간으로 적용' }));
      expect(reveal).toHaveBeenCalledTimes(1);
      view.rerender(node('hidden'));
      view.rerender(node('visible'));
      expect(screen.getByRole('group', { name: '구간 적용 확인' })).toBeVisible();
      expect(reveal).toHaveBeenCalledTimes(1);
    });
  });

  it('shows only the apply confirmation when the menu takes the dragged range in the same commit', async () => {
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM${period}`);
    const first = { from: at('00'), to: at('01') };
    const second = { from: at('01'), to: at('02') };
    function Menu() {
      const [range, setRange] = useState(first);
      return <div onClickCapture={() => setRange(second)}>
        <AnalysisChartFrame chartId="sel" title="Sel" unit="s" {...time} markSelection={{ range, onChange: () => {} }} />
      </div>;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}><Menu /></PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    await watch(reveal => {
      brushHours('01', '02');
      fireEvent.click(screen.getByRole('button', { name: '분석 구간으로 적용' }));
      expect(summary().textContent).toContain('01:00 –');
      expect(reveal).toHaveBeenCalledExactlyOnceWith(screen.getByRole('group', { name: '구간 적용 확인' }), expect.anything());
    });
  });

  it('does not scroll for a declined drag, nor when the menu restores that range later', async () => {
    const rerender = await mountFrame(kept(AB));
    await watch(reveal => {
      brush([1, 2]);
      rerender(kept(AB));
      rerender(kept(AB));
      rerender(kept(BC));
      expect(summary().textContent).toContain('b – c');
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  // Decided for #4522 (FIX6): the reader dragged this range and it is selected, so its actions are shown whether or not the menu took the proposal.
  it('reveals the actions when the dragged range is already the selection a menu keeps', async () => {
    await mountFrame(kept(AB));
    await watch(reveal => {
      brush([0, 1]);
      expect(reveal).toHaveBeenCalledExactlyOnceWith(clear().parentElement, expect.anything());
    });
  });

  it('does not scroll for a drag with no area after a declined one', async () => {
    const rerender = await mountFrame(kept(AB));
    await watch(reveal => {
      brush([1, 2]);
      act(() => plot.onEvents?.brushEnd?.({ areas: [] }, { dispatchAction: () => {} } as never));
      rerender(kept(BC));
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not scroll for a drag that fails to snap after a declined one', async () => {
    const first = { from: at('00'), to: at('01') };
    const second = { from: at('01'), to: at('02') };
    const rerender = await mountFrame({ ...time, ...kept(first) }, period);
    await watch(reveal => {
      brushHours('01', '02');
      brushHours('01', '01');
      rerender({ ...time, ...kept(second) });
      expect(summary().textContent).toContain('01:00 –');
      expect(reveal).not.toHaveBeenCalled();
    });
  });

  it('does not scroll to the actions when the reader clears the range and the menu answers with the declined one', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    function Menu() {
      const [range, setRange] = useState(AB);
      return <AnalysisChartFrame chartId="sel" title="Sel" unit="s" series={[A]} xType="category" orientation="vertical"
        markSelection={{ range, onChange: next => { if (next.range === null) setRange(BC); } }} />;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={rangeRegistry}><Menu /></PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    await watch(reveal => {
      brush([1, 2]);
      const row = clear().parentElement;
      fireEvent.click(clear());
      expect(summary().textContent).toContain('b – c');
      // Clear shows the brush button it focuses; the action row stays where it is.
      expect(reveal.mock.calls.filter(([element]) => element === row)).toEqual([]);
    });
  });

  it('leaves the scroll alone for a saved range, the range editor and a next-analysis row', async () => {
    await watch(async reveal => {
      await mountFrame({ analysisSelectionOutput: output }, '&range=a/b');
      expect(clear()).toBeVisible();
      expect(reveal).not.toHaveBeenCalled();
      cleanup();

      await mountFrame({});
      fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
      reveal.mockClear(); // opening the editor reveals its first field
      fireEvent.click(within(screen.getByRole('group', { name: '시작과 끝으로 구간 선택' })).getByRole('button', { name: '선택' }));
      expect(clear()).toBeVisible();
      expect(reveal).not.toHaveBeenCalled();
      cleanup();

      await mountFrame({ analysisSelectionOutput: output, nextAnalysis: true });
      brush([0, 1]);
      expect(clear()).toBeVisible();
      expect(reveal).not.toHaveBeenCalled();
    });
  });
});
