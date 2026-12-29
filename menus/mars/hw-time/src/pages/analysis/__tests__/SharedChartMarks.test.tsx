// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { memoryStorage, testAdapter } from '@ap/kernel/testing';
import { ANALYSIS_SELECTION_MAX_VALUES, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { addressStateId, type AddressStateStore, type MenuQuery } from '@ap/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hwTime, hwTimeOverview, type HwTimeMatrix, type HwTimeRuns } from '../../../endpoints';
import { manifests } from '../../../index';
import { answer, fixtureMatrix, openPanelPicker, registry, renderOverview, requests, session } from '../test-support';
import { drawn } from '../../../shared/test-support';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  requests.length = 0;
  canvas.options.length = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const drill = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const dayDrill = '&moduleType=PM&drillMotion=Chuck&motionBasis=day';
const date = '2026-09-19';
const over = { value: 9, lower: 3, upper: 4, status: 'over' } as const;
function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === hwTimeOverview.equipmentDays.id) return {
    ...response, data: { rows: ['SYNTH001', 'SYNTH002'].map(equipmentId => ({ equipmentId, date, judgement: over })) },
  };
  if (request.endpoint === hwTimeOverview.matrix.id) {
    const { moduleType } = request.params as { moduleType: string };
    const matrix = fixtureMatrix(moduleType);
    return { ...response, data: { ...matrix, cells: matrix.cells.map(cell => ({
      ...cell, motions: { ...cell.motions, ...(cell.motions.Chuck && { Chuck: over }) },
    })) } };
  }
  return response;
}

const cases = [
  { panel: 'current', chart: 'hw-equipment-days', address: dayDrill, key: 'markDayDrill', brush: true, daily: true },
  { panel: 'equipmentDays', chart: 'hw-equipment-days', address: drill + '&pins=equipmentDays', key: 'markEquipmentDays', brush: true, daily: true },
  { panel: 'heatmap', chart: 'hw-overview-matrix', address: drill + '&pins=heatmap', key: 'markHeatmap', brush: true },
  { panel: 'scatter', chart: 'hw-overview-runs-scatter', address: drill + '&pins=scatter', key: 'markScatter', brush: true },
  { panel: 'donut', chart: 'hw-verdict-donut', address: drill + '&pins=donut', key: 'markDonut', brush: false, point: 1 },
  { panel: 'pareto', chart: 'hw-pareto', address: drill + '&pins=pareto', key: 'markPareto', brush: false },
];
const params = () => new URLSearchParams(window.location.search);
function copiedPage() {
  const copied = params();
  for (const key of ['view', 'v', 'scopeId', 'from', 'to', 'roomNames']) copied.delete(key);
  return '&' + copied;
}
const summary = (panel: ReturnType<typeof within>) => panel.getByRole('region', { name: '선택 요약' });
const table = async (panel: ReturnType<typeof within>) => {
  fireEvent.click(await panel.findByRole('button', { name: '표로 보기' }));
  return within(await panel.findByRole('table'));
};
async function mount(chart: string, panel: string, address: string, response = respond) {
  await renderOverview(address, response, { realChart: chart, showDetail: true, waitForData: panel !== 'current' });
  const region = within(await screen.findByRole('region', { name: 'panel ' + panel }));
  await region.findByRole('region', { name: '선택 요약' });
  return region;
}
async function emit(panel: ReturnType<typeof within>, name: string, data: unknown) {
  const image = await panel.findByRole('img');
  await waitFor(() => expect(canvas.handlers.get(image)?.has(name)).toBe(true));
  act(() => canvas.handlers.get(image)?.get(name)?.(data));
}

it.each([
  { panel: 'current', chart: 'hw-current', address: '' },
  { panel: 'previous', chart: 'hw-previous', address: '&moduleType=PM' },
  { panel: 'moduleMotions', chart: 'hw-module-motions', address: drill + '&pins=moduleMotions' },
])('$panel restores its Frame point and local Brush from the copied address', async ({ panel, chart, address }) => {
  let region = await mount(chart, panel, address);
  const frame = JSON.parse(region.getByTestId(chart).textContent!) as { series: { id: string }[] };
  await emit(region, 'click', { seriesId: frame.series[0]!.id, dataIndex: 0 });
  expect(params().getAll('markFrame')).toHaveLength(1);
  const pointAddress = copiedPage();
  const pointSummary = pointText(region).textContent;
  cleanup();
  region = await mount(chart, panel, pointAddress);
  expect(pointText(region).textContent).toBe(pointSummary);
  await emit(region, 'brushEnd', { areas: [{ coordRange: [0, 1] }] });
  const rangeSummary = summary(region).textContent;
  expect(rangeSummary).toContain('선택 구간:');
  const rangeAddress = copiedPage();
  cleanup();
  region = await mount(chart, panel, rangeAddress);
  expect(summary(region).textContent).toBe(rangeSummary);
  fireEvent.click(region.getByRole('button', { name: '초기화' }));
  expect(params().has('markFrame')).toBe(false);
});

const pointText = (scope: ReturnType<typeof within>) => scope.getByText(/ · /, { selector: 'p[aria-live="polite"]:not([aria-atomic])' });

function frameSeries(region: ReturnType<typeof within>, chart: string) {
  return (JSON.parse(region.getByTestId(chart).textContent!) as {
    series: { id: string; name: string; points: [string, number | null][] }[];
  }).series;
}

it.each(['plot Enter', 'toolbar', 'keyboard movement then Enter'])('uses the restored picker through %s', async via => {
  const original = await mount('hw-current', 'current', '');
  const series = frameSeries(original, 'hw-current').find(({ id }) => id === 'TR')!;
  await emit(original, 'click', { seriesId: series.id, dataIndex: 0 });
  expect(pointText(original).textContent).toContain(series.name);
  const address = copiedPage();
  expect(params().get('row')).toBe(series.points[0]![0]);
  cleanup();
  const reopened = await mount('hw-current', 'current', address);
  const picker = await reopened.findByRole<HTMLSelectElement>('combobox', { name: '차트 지점 선택' });
  expect.soft(picker.selectedOptions[0]?.textContent).toContain(series.name);
  if (via === 'toolbar') fireEvent.click(reopened.getByRole('button', { name: '선택 지점 실행' }));
  else {
    if (via === 'keyboard movement then Enter') {
      fireEvent.change(picker, { target: { value: JSON.stringify(['PM', series.points[0]![0]]) } });
      expect(picker.selectedOptions[0]?.textContent).toContain('PM');
      expect(pointText(reopened).textContent).toContain('TR');
    }
    const plot = reopened.getByRole('group', { name: '차트 지점' });
    plot.focus();
    fireEvent.keyDown(plot, { key: 'Enter' });
  }
  expect(params().get('moduleType')).toBe(via === 'keyboard movement then Enter' ? 'PM' : 'TR');
});

it('names a selectable Frame cell by row, series and formatted value and restores its pressed state', async () => {
  const original = await mount('hw-current', 'current', '');
  const series = frameSeries(original, 'hw-current')[0]!;
  const [row] = series.points[0]!;
  const cellIn = async (region: ReturnType<typeof within>) => {
    const cells = await table(region);
    const button = cells.getAllByRole('button')[0]!;
    expect(button.textContent).toMatch(/\d/);
    return cells.getByRole('button', { name: `${row} · ${series.name} · ${button.textContent}` });
  };
  const unselected = await cellIn(original);
  expect(unselected.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(unselected);
  expect(unselected.getAttribute('aria-pressed')).toBe('true');
  const address = copiedPage();
  cleanup();
  const reopened = await mount('hw-current', 'current', address);
  const selected = await cellIn(reopened);
  expect(selected.getAttribute('aria-pressed')).toBe('true');
  expect(selected.classList.contains('aria-pressed:border-border-selected')).toBe(true);
});

function PanelAddress() {
  const { pageParam, pageParams, setPage } = usePlatform();
  return <><output aria-label="pins">{pageParams('pins').join(',')}</output><output aria-label="trend">{pageParam('trend')}</output>
    <button onClick={() => setPage({ motionEquipment: null }, { replace: true })}>Clear output only</button></>;
}

const panelAddress = (key: string) => screen.getByRole('status', { name: key }).textContent;

async function addMotionPanel() {
  await renderOverview(drill, respond, { realChart: 'hw-module-motions', children: <PanelAddress /> });
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: 'PM1 · Motion별' }));
  const panel = within(await screen.findByRole('region', { name: 'panel moduleMotions' }));
  await panel.findByRole('region', { name: '선택 요약' });
  return panel;
}

it('opens a shared address from a user-built chart without errors or stray selection', async () => {
  await renderOverview(drill, respond, { realChart: 'made:hw-time:chart-1:moduleSeconds:equipment' });
  const picker = within(await openPanelPicker());
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(picker.getByRole('radio', { name: '막대' }));
  fireEvent.click(picker.getByRole('radio', { name: 'Module 평균 동작시간' }));
  fireEvent.click(picker.getByRole('radio', { name: '설비' }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  const original = within(await screen.findByRole('region', { name: 'made:hw-time:chart-1:moduleSeconds:equipment' }));
  fireEvent.click(await original.findByRole('button', { name: '이 지점만 선택' }));
  expect(params().getAll('chart-1.selection')).toHaveLength(1);
  const address = copiedPage();
  cleanup();
  const reopened = await mount('hw-current', 'current', address);
  expect(screen.queryByTestId('made:hw-time:chart-1:moduleSeconds:equipment')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(reopened.queryByText(/ · /, { selector: 'p[aria-live="polite"]:not([aria-atomic])' })).toBeNull();
});

it('pushes one entry per exact point even when its published equipment stays the same', async () => {
  const panel = await addMotionPanel();
  const [first, second] = frameSeries(panel, 'hw-module-motions');
  expect(first!.points[0]![0]).toBe(second!.points[0]![0]);
  const push = vi.spyOn(window.history, 'pushState');
  await emit(panel, 'click', { seriesId: first!.id, dataIndex: 0 });
  const mark = params().get('markFrame');
  const equipment = params().getAll('motionEquipment');
  expect(mark).toBeTruthy();
  expect(equipment).toHaveLength(1);
  expect(push).toHaveBeenCalledTimes(1);
  push.mockClear();
  await emit(panel, 'click', { seriesId: second!.id, dataIndex: 0 });
  expect(params().getAll('motionEquipment')).toEqual(equipment);
  expect(params().get('markFrame')).not.toBe(mark);
  expect(push).toHaveBeenCalledTimes(1);
  act(() => window.history.back());
  await waitFor(() => expect(params().get('markFrame')).toBe(mark));
  expect(pointText(panel).textContent).toContain(first!.name);
  const picker = panel.getByRole<HTMLSelectElement>('combobox', { name: '차트 지점 선택' });
  expect(picker.selectedOptions[0]?.textContent).toContain(first!.name);
  act(() => window.history.forward());
  await waitFor(() => expect(pointText(panel).textContent).toContain(second!.name));
  expect(picker.selectedOptions[0]?.textContent).toContain(second!.name);
});

it('Reset pushes a mark clear when the output is already empty', async () => {
  const panel = await addMotionPanel();
  const [series] = frameSeries(panel, 'hw-module-motions');
  await emit(panel, 'click', { seriesId: series!.id, dataIndex: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Clear output only' }));
  expect(params().has('motionEquipment')).toBe(false);
  expect(pointText(panel).textContent).toContain(series!.name);
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(panel.getByRole('button', { name: '초기화' }));
  expect(params().has('markFrame')).toBe(false);
  expect(push).toHaveBeenCalledTimes(1);
});

it('writes no history when the same Module Motion point is clicked twice', async () => {
  const panel = await addMotionPanel();
  const [series] = frameSeries(panel, 'hw-module-motions');
  const click = { seriesId: series!.id, dataIndex: 0 };
  await emit(panel, 'click', click);
  expect(params().getAll('markFrame')).toHaveLength(1);
  const before = window.location.search;
  const push = vi.spyOn(window.history, 'pushState');
  const replace = vi.spyOn(window.history, 'replaceState');
  await emit(panel, 'click', click);
  expect.soft(push).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(window.location.search).toBe(before);
});

it.each([{ action: '초기화', output: null }, { action: '지우기', output: 'SYNTH001' }])(
  'writes no mark history for $action when only another chart is marked', async ({ action, output }) => {
    const otherMark = JSON.stringify([JSON.stringify(['previous']), 'point', JSON.stringify(['PM1', 'SYNTH001'])]);
    const search = new URLSearchParams([['markFrame', otherMark], ['row', 'SYNTH001']]);
    if (output) search.set('motionEquipment', output);
    const address = drill + '&pins=moduleMotions&' + search;
    const panel = await mount('hw-module-motions', 'moduleMotions', address);
    expect(params().getAll('markFrame')).toEqual([otherMark]);
    expect(params().get('motionEquipment')).toBe(output);
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    fireEvent.click(panel.getByRole('button', { name: action }));
    expect.soft(push).toHaveBeenCalledTimes(output ? 1 : 0);
    // The first push can stamp the departure entry's history index. It still has its output.
    const rewrittenAfterClear = replace.mock.calls.filter(([, , url]) => typeof url === 'string'
      && !new URL(url, window.location.origin).searchParams.has('motionEquipment'));
    expect(rewrittenAfterClear).toHaveLength(0);
    expect(params().has('motionEquipment')).toBe(false);
    expect(params().getAll('markFrame')).toEqual([otherMark]);
  });

it.each([
  { chart: 'hw-overview-runs-trend', published: true },
  { chart: 'hw-overview-runs-trend-verdicts', published: false },
])('removes $chart selections with the trend panel and preserves another panel’s marks', async ({ chart, published }) => {
  const otherMark = JSON.stringify([JSON.stringify(['previous']), 'point', JSON.stringify(['PM1', 'SYNTH001'])]);
  await renderOverview('&moduleType=PM&drillMotion=Chuck&trend=PM1/Chuck&' + new URLSearchParams([['markFrame', otherMark]]), frameReply, { realChart: chart, children: <PanelAddress /> });
  fireEvent.click(await screen.findByRole('button', { name: 'pin trend' }));
  const trend = within(await screen.findByRole('region', { name: 'panel trend' }));
  const frame = within(await drawn(() => trend.getByRole('region', { name: chart })));
  const [series] = frameSeries(frame, chart);
  await emit(frame, 'click', { seriesId: series!.id, dataIndex: 0 });
  await emit(frame, 'brushEnd', { areas: [{ coordRange: [0, 1] }] });
  expect(params().getAll('markFrame')).toHaveLength(published ? 2 : 3);
  expect(params().has('trendRange')).toBe(published);
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(trend.getByRole('button', { name: 'remove trend' }));
  expect(panelAddress('trend')).toBe('');
  expect(params().has('trendRange')).toBe(false);
  expect(panelAddress('pins')).toBe('');
  expect(params().getAll('markFrame')).toEqual([otherMark]);
  expect(push).toHaveBeenCalledTimes(1);
});

it.each(['hw-overview-runs-trend', 'hw-overview-runs-trend-verdicts'])('removes both targets of %s from the removed trend slot', async chart => {
  const otherSlotMark = JSON.stringify([JSON.stringify(['trend', 'other-slot', 'PM2/Chuck']), 'point', JSON.stringify(['sample', date])]);
  await renderOverview('&moduleType=PM&drillMotion=Chuck&trend=PM2/Chuck&' + new URLSearchParams([['markFrame', otherSlotMark]]),
    frameReply, { realChart: chart, children: <PanelAddress /> });
  fireEvent.click(await screen.findByRole('button', { name: 'pin trend' }));
  const trend = within(await screen.findByRole('region', { name: 'panel trend' }));
  const select = async () => {
    const frame = within(await drawn(() => trend.getByRole('region', { name: chart })));
    const [series] = frameSeries(frame, chart);
    await emit(frame, 'click', { seriesId: series!.id, dataIndex: 0 });
  };
  await select();
  const earlier = params().getAll('markFrame');
  expect(earlier).toHaveLength(2);
  fireEvent.click(await screen.findByRole('button', { name: 'point action hw-current trend' }));
  expect(panelAddress('trend')).toBe('PM1/Chuck');
  await select();
  expect(params().getAll('markFrame')).toHaveLength(3);
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(trend.getByRole('button', { name: 'remove trend' }));
  expect(params().getAll('markFrame')).toEqual([otherSlotMark]);
  expect(push).toHaveBeenCalledTimes(1);
});

it('removes a pinned Frame mark and restores the pin and mark together on Back', async () => {
  const panel = await addMotionPanel();
  const [series] = frameSeries(panel, 'hw-module-motions');
  await emit(panel, 'click', { seriesId: series!.id, dataIndex: 0 });
  const mark = params().get('markFrame');
  expect(mark).toBeTruthy();
  expect(panelAddress('pins')).toBe('moduleMotions');
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(panel.getByRole('button', { name: 'remove moduleMotions' }));
  expect(panelAddress('pins')).toBe('');
  expect(params().has('markFrame')).toBe(false);
  expect(push).toHaveBeenCalledTimes(1);
  act(() => window.history.back());
  await waitFor(() => expect(panelAddress('pins')).toBe('moduleMotions'));
  expect(params().get('markFrame')).toBe(mark);
  const restored = within(await screen.findByRole('region', { name: 'panel moduleMotions' }));
  await waitFor(() => expect(pointText(restored).textContent).toContain(series!.name));
});

it.each(['reset', 'remove'])('can %s an extra Module Motion chart reopened by its address mark alone', async action => {
  const original = await mount('hw-module-motions', 'moduleMotions', drill + '&pins=moduleMotions');
  const { series } = JSON.parse(original.getByTestId('hw-module-motions').textContent!) as { series: { id: string }[] };
  await emit(original, 'click', { seriesId: series[0]!.id, dataIndex: 0 });
  const mark = params().get('markFrame')!;
  cleanup();
  const reopened = await mount('hw-module-motions', 'moduleMotions', drill + '&' + new URLSearchParams([['markFrame', mark]]));
  expect(pointText(reopened)).toBeTruthy();
  fireEvent.click(reopened.getByRole('button', { name: action === 'reset' ? '초기화' : 'remove moduleMotions' }));
  expect(params().has('markFrame')).toBe(false);
  if (action === 'reset') expect(screen.getByRole('region', { name: 'panel moduleMotions' })).toBeTruthy();
});

const drawerEquipment = 'SYNTH001';
function frameReply(request: MenuQuery) {
  const response = respond(request);
  if (request.endpoint === hwTimeOverview.runs.id) {
    const data = response.data as HwTimeRuns;
    return { ...response, data: { ...data, daily: [...data.daily, ...data.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
  }
  if (request.endpoint === hwTime.levelRows.id) return { ...response, data: {
    level: 0, limits: { maxRows: 120 }, series: ['PM1', 'PM2'].map(id => ({ id, name: id, color: 'chart-blue' })),
    rows: [{ id: drawerEquipment, equipmentId: drawerEquipment, values: { PM1: 2, PM2: 4 }, total: 6 }],
    totals: { values: {}, total: null },
  } };
  if (request.endpoint === hwTime.trend.id) return { ...response, data: {
    limits: { maxRows: 8 }, rows: [{ id: drawerEquipment, points: [{ at: date, value: 4 }, { at: '2026-09-20', value: 6 }] }],
  } };
  return response;
}

it.each([
  { chart: 'hw-overview-runs-trend', published: true },
  { chart: 'hw-overview-runs-trend-verdicts', published: false },
  { chart: 'hw-time-table-drawer-stack', drawer: true, published: false },
  { chart: 'hw-time-table-drawer-trend', drawer: true, published: false },
])('$chart restores from a fresh mount without changing the equipment channel', async ({ chart, drawer, published }) => {
  const address = drawer ? `&focus=${drawerEquipment}` : drill + '&trend=PM1/Chuck';
  const open = async (search: string) => {
    await renderOverview(search, frameReply, { realChart: chart, showDetail: true });
    return within(await screen.findByRole('region', { name: chart }));
  };
  await renderOverview(address, frameReply, { realChart: chart, showDetail: true });
  if (!drawer) fireEvent.click(await screen.findByRole('radio', { name: '겹쳐 보기' }));
  const original = within(await screen.findByRole('region', { name: chart }));
  const frame = JSON.parse(original.getByTestId(chart).textContent!) as { series: { id: string }[] };
  await emit(original, 'click', { seriesId: frame.series[0]!.id, dataIndex: 0 });
  expect(params().getAll('markFrame')).toHaveLength(1);
  const selection = pointText(original).textContent;
  const pointAddress = copiedPage();
  expect(params().has('motionEquipment')).toBe(false);
  cleanup();
  const reopened = await open(pointAddress);
  expect(pointText(reopened).textContent).toBe(selection);
  await emit(reopened, 'brushEnd', { areas: [{ coordRange: [0, drawer && chart.endsWith('stack') ? 0 : 1] }] });
  const range = summary(reopened).textContent;
  expect(range).toContain('선택 구간:');
  expect(params().getAll('markFrame')).toHaveLength(published ? 1 : 2);
  expect(params().has('trendRange')).toBe(published);
  const rangeAddress = copiedPage();
  cleanup();
  expect(summary(await open(rangeAddress)).textContent).toBe(range);
});

// Links already sent out are fixed text. They are written here as literals, not built with the helpers that read them,
// so a change to the slot id or the mark target cannot move the writer and the reader together.
const storedTrendMark = String.raw`["[\"trend\",\"trend\",\"PM1/Chuck\"]","point","[\"PHOTO0103\",\"09-19\"]"]`;
it.each([
  ['the Module step', '&moduleType=PM&drillMotion=Chuck&drillModule=PM1&markFrame=%5B%22%5B%5C%22trend%5C%22%2C%5C%22trend%5C%22%2C%5C%22PM1%2FChuck%5C%22%5D%22%2C%22point%22%2C%22%5B%5C%22PHOTO0103%5C%22%2C%5C%2209-19%5C%22%5D%22%5D'],
  ['an earlier step with its trend', '&moduleType=PM&drillMotion=Chuck&trend=PM1%2FChuck&markFrame=%5B%22%5B%5C%22trend%5C%22%2C%5C%22trend%5C%22%2C%5C%22PM1%2FChuck%5C%22%5D%22%2C%22point%22%2C%22%5B%5C%22PHOTO0103%5C%22%2C%5C%2209-19%5C%22%5D%22%5D'],
])('emphasizes the trend point of a stored link at %s', async (_step, link) => {
  await renderOverview(link, frameReply, { realChart: 'hw-overview-runs-trend', showDetail: true });
  expect(params().getAll('markFrame')).toEqual([storedTrendMark]);
  const trend = within(await screen.findByRole('region', { name: 'hw-overview-runs-trend' }));
  expect(pointText(trend).textContent).toBe('09-19 · PHOTO0103 · 9.00 초');
});

it('drops bounded Frame marks from Context and drill transitions and excludes them from saved views', async () => {
  function Transitions() {
    const { setGlobal, setPage } = usePlatform();
    return <>
      <button onClick={() => setGlobal({ from: '2026-09-20T09:00:00' })}>Change test Context</button>
      <button onClick={() => setPage({ drillModule: 'PM1' })}>Change test drill</button>
    </>;
  }
  const mark = JSON.stringify([JSON.stringify(['current']), 'point', JSON.stringify(['unknown-series', 'SYNTH001'])]);
  const address = '&moduleType=PM&drillMotion=Chuck&' + new URLSearchParams([['markFrame', mark]]);
  for (const change of ['Change test Context', 'Change test drill']) {
    await renderOverview(address, respond, { children: <Transitions />, realChart: 'hw-current' });
    const frame = within(screen.getByRole('region', { name: 'hw-current' }));
    expect(frame.queryByText(/ · /, { selector: 'p[aria-live="polite"]:not([aria-atomic])' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: change }));
    expect(params().has('markFrame')).toBe(false);
    cleanup();
  }
  const excessive = new URLSearchParams(Array.from({ length: ANALYSIS_SELECTION_MAX_VALUES + 1 }, (_, index) =>
    ['markFrame', JSON.stringify([JSON.stringify(['current']), 'point', JSON.stringify(['unknown-series', `SYNTH${index}`])])]));
  await renderOverview('&' + excessive, respond, { realChart: 'hw-current' });
  expect(screen.getByText(/최대 50개까지 선택/)).toBeTruthy();
  expect(manifests[0]?.savedViewSupport?.pageKeys).not.toContain('markFrame');
  expect(manifests[0]?.savedViewResetKeys).toContain('markFrame');
});

function markDrawing() {
  type MarkStyle = { borderWidth?: number; shadowBlur?: number };
  const options = canvas.options as { series?: { id?: string; data?: { itemStyle?: MarkStyle }[] }[] }[];
  const series = options.slice().reverse().find(option => option.series?.[0]?.data?.length)?.series;
  return {
    marks: series?.[0]?.data?.map(mark => [mark.itemStyle?.borderWidth, mark.itemStyle?.shadowBlur]),
    heatmapRing: series?.find(item => item.id === '__selectionOutline')?.data,
  };
}

it.each(cases)('$panel table selection restores its checkbox and exact summary from a fresh address', async item => {
  const panel = await mount(item.chart, item.panel, item.address);
  await panel.findByRole('img');
  await waitFor(() => expect(markDrawing().marks?.length).toBeGreaterThan(0));
  const unselectedDrawing = markDrawing();
  const checkboxes = (await table(panel)).getAllByRole('checkbox');
  fireEvent.click(checkboxes[item.point ?? 0]!);
  const selected = summary(panel).textContent;
  const drawing = markDrawing();
  expect(drawing).not.toEqual(unselectedDrawing);
  expect(selected).not.toContain('선택 없음');
  const mark = params().get(item.key);
  expect(mark).toBeTruthy();
  expect(params().has('date')).toBe(false);
  expect(params().has('verdict')).toBe(false);
  expect(params().has('focus')).toBe(false);

  cleanup();
  canvas.options.length = 0;
  const reopened = await mount(item.chart, item.panel, item.address.split('&pins=')[0]! + '&' + new URLSearchParams([[item.key, mark!]]));
  expect(summary(reopened).textContent).toBe(selected);
  await reopened.findByRole('img');
  await waitFor(() => expect(markDrawing()).toEqual(drawing));
  expect(reopened.queryByRole('table')).toBeNull();
  expect((await table(reopened)).getAllByRole('checkbox')[item.point ?? 0]?.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(reopened.getByRole('button', { name: '초기화' }));
  expect(summary(reopened).textContent).toContain('선택 없음');
  expect(params().has(item.key)).toBe(false);
});

it.each(cases)('$panel plot selection writes its mark without repurposing link filters', async item => {
  const panel = await mount(item.chart, item.panel, item.address + '&distributionLink=detached');
  const count = requests.length;
  const push = vi.spyOn(window.history, 'pushState');
  await emit(panel, 'click', { componentType: 'series', seriesIndex: 0, dataIndex: item.point ?? 0 });
  expect(params().get(item.key)).toBeTruthy();
  expect(summary(panel).textContent).not.toContain('선택 없음');
  expect(params().get('date')).toBe(item.daily ? date : null);
  expect(params().has('verdict')).toBe(false);
  expect(params().has('motionEquipment')).toBe(false);
  expect(push).toHaveBeenCalledTimes(1);
  const pushed = new URL(String(push.mock.calls[0]?.[2]), window.location.origin);
  expect(pushed.searchParams.get(item.key)).toBe(params().get(item.key));
  expect(pushed.searchParams.has('distributionLink')).toBe(!item.daily);
  if (item.daily) expect(pushed.searchParams.get('date')).toBe(date);
  else expect(requests).toHaveLength(count);
});

it('keeps the equipment-by-date heatmap unjudgeable when its checked Motion has no reading', async () => {
  const panel = await mount('hw-equipment-days', 'current', dayDrill, request => {
    const response = respond(request);
    if (request.endpoint !== hwTimeOverview.equipmentDays.id) return response;
    return { ...response, data: { rows: [{ equipmentId: 'SYNTH001', date, judgement: {
      value: null, lower: 3, upper: 4, status: 'unjudgeable', reason: 'no-criteria',
    } }] } };
  });
  const row = (await table(panel)).getByRole('row', { name: /SYNTH001/ });
  expect(within(row).getByRole('cell', { name: '미측정' }).textContent).toBe('미측정');
  expect(within(row).getByRole('cell', { name: '판정 불가' }).textContent).toBe('판정 불가');
});

it('shows equipment-by-date cell as unjudgeable (not normal) for a partly measured day roll-up', async () => {
  const { rollUpHtm } = await import('../../../endpoints');
  const partlyDay = rollUpHtm(null, [
    { value: 3, lower: 2, upper: 4, status: 'normal' },
    { value: null, lower: 2, upper: 4, status: 'unjudgeable', reason: 'not-measured' },
  ]);
  const panel = await mount('hw-equipment-days', 'current', `${dayDrill}&verdict=unjudgeable`, request => {
    const response = respond(request);
    if (request.endpoint !== hwTimeOverview.equipmentDays.id) return response;
    return { ...response, data: { rows: [{ equipmentId: 'SYNTH001', date, judgement: partlyDay }] } };
  });
  const row = (await table(panel)).getByRole('row', { name: /SYNTH001/ });
  expect(within(row).getByRole('cell', { name: '미측정' }).textContent).toBe('미측정');
  expect(within(row).getByRole('cell', { name: '판정 불가' }).textContent).toBe('판정 불가');
  expect(within(row).getByRole('cell', { name: '일부 Motion이 미측정 상태여서 HTM과 비교할 수 없습니다.' })).toBeTruthy();
  expect(within(row).getByRole('checkbox', { name: /일부 미측정 — 판정 불가/ })).toBeTruthy();
  expect(row.textContent).not.toContain('정상');
  expect(row.textContent).not.toContain('미등록');
});

it.each(cases.filter(item => item.brush))('$panel commits Brush only on end and restores the mark set', async item => {
  const panel = await mount(item.chart, item.panel, item.address);
  fireEvent.click(panel.getByRole('button', { name: '구간 선택' }));
  await emit(panel, 'brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 1] }] }] });
  expect(params().has(item.key)).toBe(false);
  await emit(panel, 'brushEnd', {});
  const marks = params().getAll(item.key);
  expect(marks.length).toBeGreaterThan(0);
  const selected = summary(panel).textContent;
  cleanup();
  const reopened = await mount(item.chart, item.panel, item.address + '&' + new URLSearchParams(marks.map(mark => [item.key, mark])));
  expect(summary(reopened).textContent).toBe(selected);
  expect(params().has('date')).toBe(false);
});

it.each(cases)('$panel opens an unknown mark with an empty selection', async item => {
  const panel = await mount(item.chart, item.panel, item.address + '&' + new URLSearchParams([[item.key, 'missing-mark']]));
  expect(summary(panel).textContent).toContain('선택 없음');
  expect((await table(panel)).queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
});

it.each(cases)('$panel drops a mark whose data is gone on reopening', async item => {
  const panel = await mount(item.chart, item.panel, item.address);
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[item.point ?? 0]!);
  const mark = params().get(item.key);
  expect(mark).toBeTruthy();
  const updated = (request: MenuQuery) => {
    const response = respond(request);
    if (request.endpoint === hwTimeOverview.equipmentDays.id) {
      return { ...response, data: { rows: [{ equipmentId: 'SYNTH003', date, judgement: over }] } };
    }
    if (request.endpoint === hwTimeOverview.runs.id) {
      const data = response.data as HwTimeRuns;
      return { ...response, data: { ...data, points: data.points.map(point => ({ ...point, id: 'changed-' + point.id })) } };
    }
    if (request.endpoint !== hwTimeOverview.matrix.id) return response;
    const data = response.data as HwTimeMatrix;
    if (item.panel === 'donut') return { ...response, data: { ...data,
      cells: data.cells.map(cell => ({ ...cell, motions: Object.fromEntries(Object.keys(cell.motions).map(motion => [motion, { ...over, status: 'normal' }])) })),
    } };
    if (item.panel === 'pareto') return { ...response, data: { ...data, cells: data.cells.filter(cell => cell.moduleId !== 'PM1') } };
    return { ...response, data: { ...data, equipment: ['SYNTH003'], cells: data.cells.slice(0, data.modules.length).map(cell => ({ ...cell, equipmentId: 'SYNTH003' })) } };
  };
  cleanup();
  const reopened = await mount(item.chart, item.panel, item.address + '&' + new URLSearchParams([[item.key, mark!]]), updated);
  expect(summary(reopened).textContent).toContain('선택 없음');
});

it('clears the entire Brush set if one mark is missing', async () => {
  const panel = await mount('hw-equipment-days', 'current', dayDrill);
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[0]!);
  const mark = params().get('markDayDrill')!;
  expect(mark).toBeTruthy();
  cleanup();
  const seed = new URLSearchParams([['markDayDrill', mark], ['markDayDrill', 'missing-mark']]);
  const reopened = await mount('hw-equipment-days', 'current', dayDrill + '&' + seed);
  expect(summary(reopened).textContent).toContain('선택 없음');
});

it('deletes a marked and pinned catalog panel in one write and restores both on Back', async () => {
  function PinState() {
    return <output aria-label="pins">{usePlatform().pageParams('pins').join(',')}</output>;
  }
  const pins = () => screen.getByRole('status', { name: 'pins' }).textContent;
  await renderOverview(drill, respond, { realChart: 'hw-overview-matrix', children: <PinState /> });
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: '설비 × Module 히트맵' }));
  const panel = within(await screen.findByRole('region', { name: 'panel heatmap' }));
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[0]!);
  const selected = summary(panel).textContent;
  const mark = params().get('markHeatmap');
  expect(mark).toBeTruthy();
  expect(pins()).toBe('heatmap');
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(panel.getByRole('button', { name: 'remove heatmap' }));
  expect(params().has('markHeatmap')).toBe(false);
  expect(pins()).toBe('');
  expect(push).toHaveBeenCalledTimes(1);
  act(() => window.history.back());
  await waitFor(() => expect(pins()).toBe('heatmap'));
  expect(params().get('markHeatmap')).toBe(mark);
  const restored = within(await screen.findByRole('region', { name: 'panel heatmap' }));
  await waitFor(() => expect(summary(restored).textContent).toBe(selected));
});

it('excludes absent matrix pairs from address marks while keeping observed zero and null', async () => {
  const missing = JSON.stringify(['PM1', 'SYNTH001']);
  const zero = JSON.stringify(['PM1', 'SYNTH002']);
  const unknown = JSON.stringify(['PM1', 'SYNTH003']);
  const sparse = (request: MenuQuery) => {
    const response = respond(request);
    if (request.endpoint !== hwTimeOverview.matrix.id) return response;
    const data = response.data as HwTimeMatrix;
    const template = data.cells.find(cell => cell.moduleId === 'PM1')!;
    return { ...response, data: { ...data, modules: ['PM1'], equipment: ['SYNTH001', 'SYNTH002', 'SYNTH003'],
      cells: [
        { ...template, equipmentId: 'SYNTH002', motions: { Chuck: { ...over, value: 0 } } },
        { ...template, equipmentId: 'SYNTH003', motions: {} },
      ],
    } };
  };
  const panel = await mount('hw-overview-matrix', 'heatmap', drill + '&pins=heatmap&' + new URLSearchParams([['markHeatmap', missing]]), sparse);
  expect(summary(panel).textContent).toContain('선택 없음');
  const checkbox = (await table(panel)).getByRole('checkbox', { name: /SYNTH001/ }) as HTMLButtonElement;
  expect(checkbox.disabled).toBe(true);
  const push = vi.spyOn(window.history, 'pushState');
  await emit(panel, 'click', { componentType: 'series', seriesIndex: 0, dataIndex: 0 });
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole('button', { name: '구간 선택' }));
  await emit(panel, 'brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0, 1, 2] }] }] });
  await emit(panel, 'brushEnd', {});
  expect(params().getAll('markHeatmap')).toEqual([zero, unknown]);
  const address = new URLSearchParams(params().getAll('markHeatmap').map(mark => ['markHeatmap', mark]));
  cleanup();
  const reopened = await mount('hw-overview-matrix', 'heatmap', drill + '&pins=heatmap&' + address, sparse);
  expect(summary(reopened).textContent).toContain('2칸 선택');
});

it.each(['ko', 'en'] as const)('shows a localized non-blocking incoming cap notice in %s', async lang => {
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', preferences);
  const key = 'markHeatmap';
  const seed = new URLSearchParams(Array.from({ length: ANALYSIS_SELECTION_MAX_VALUES + 1 }, (_, i) => [key, JSON.stringify(['PM1', 'SYNTH' + i])]));
  await renderOverview(drill + '&pins=heatmap&' + seed, respond, { realChart: 'hw-overview-matrix' });
  const panel = within(await screen.findByRole('region', { name: 'panel heatmap' }));
  expect(await panel.findByRole('img')).toBeTruthy();
  expect(await screen.findByText(lang === 'ko' ? '최대 50개까지 선택할 수 있습니다.' : 'You can select up to 50 marks.')).toBeTruthy();
  const selection = panel.getByRole('region', { name: lang === 'ko' ? '선택 요약' : 'Selection summary' });
  expect(selection.textContent).toContain(lang === 'ko' ? '선택 없음' : 'No selection');
});

it('opens an unknown target quietly even when the address repeats it past the limit', async () => {
  const seed = new URLSearchParams(Array.from({ length: ANALYSIS_SELECTION_MAX_VALUES + 1 }, () => ['markHeatmap', 'missing-mark']));
  const panel = await mount('hw-overview-matrix', 'heatmap', drill + '&' + seed);
  expect(summary(panel).textContent).toContain('선택 없음');
  expect(screen.queryByText('최대 50개까지 선택할 수 있습니다.')).toBeNull();
});

it('stores the selected mark behind the Kernel short address', async () => {
  const path = '/mars/hw-time';
  const initial = path + '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
    + drill + '&pins=scatter';
  const puts: string[] = [];
  const store: AddressStateStore = {
    put: async href => { puts.push(href); return { ok: true, value: { id: addressStateId(href) } }; },
    open: async () => ({ ok: false, reason: 'unavailable' }),
  };
  const { default: HwTimePage } = await import('../../../HwTimePage');
  const components = await import('@ap/components');
  const { AnalysisChart } = await vi.importActual<typeof components>('@ap/components');
  vi.spyOn(components, 'AnalysisChart').mockImplementation(AnalysisChart);
  window.history.replaceState(null, '', initial);
  const adapter = testAdapter({ session: () => session, menuQuery: async request => respond(request) });
  function ResolvedPage() {
    const { route } = usePlatform();
    return route?.menu.id === 'hw-time' ? <HwTimePage params={{}} /> : null;
  }
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} addressMode="state" addressStates={store}>
    <ResolvedPage />
  </PlatformProvider></I18nProvider>);
  const panel = within(await screen.findByRole('region', { name: 'panel scatter' }));
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[0]!);
  expect(summary(panel).textContent).toContain('1개 선택');
  await waitFor(() => {
    const href = puts.find(candidate => new URL(candidate, window.location.origin).searchParams.has('markScatter'));
    expect(href).toBeDefined();
    expect(params().get('s')).toBe(addressStateId(href!));
  });
});

it('leaves matrix Details as the only action that writes row and focus', async () => {
  const panel = await mount('hw-overview-matrix', 'heatmap', drill + '&pins=heatmap');
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[0]!);
  const selected = params().get('markHeatmap');
  expect(selected).toBeTruthy();
  expect(params().has('row')).toBe(false);
  expect(params().has('focus')).toBe(false);
  fireEvent.click(within(summary(panel)).getByRole('button', { name: '상세' }));
  expect(params().get('row')).toBe(params().get('focus') + ' · PM1');
  expect(params().get('markHeatmap')).toBe(selected);
});

it('applies the donut verdict only with Details and shares Reset while the verdict stays active', async () => {
  const panel = await mount('hw-verdict-donut', 'donut', drill + '&pins=donut');
  fireEvent.click((await table(panel)).getAllByRole('checkbox')[1]!);
  fireEvent.click(within(summary(panel)).getByRole('button', { name: '상세' }));
  expect(params().get('verdict')).toBe('over');
  expect(params().has('markDonut')).toBe(false);
  expect(summary(panel).textContent).toContain('상한 초과');
  fireEvent.click(panel.getByRole('button', { name: '초기화' }));
  expect(summary(panel).textContent).toContain('선택 없음');
  const afterReset = params();
  expect(afterReset.get('verdict')).toBe('over');
  expect(afterReset.has('markDonut')).toBe(true);
  cleanup();
  const reopened = await mount('hw-verdict-donut', 'donut', drill + '&verdict=over&' + new URLSearchParams([['markDonut', afterReset.get('markDonut')!]]));
  expect(summary(reopened).textContent).toContain('선택 없음');
  fireEvent.click(reopened.getByRole('button', { name: '판정 상한 초과 필터 해제' }));
  expect(params().has('markDonut')).toBe(false);
  expect(params().has('verdict')).toBe(false);
  expect(summary(reopened).textContent).toContain('선택 없음');
});

it('rejects a Brush and an incoming address beyond the mark limit', async () => {
  const ids = Array.from({ length: ANALYSIS_SELECTION_MAX_VALUES + 1 }, (_, i) => 'SYNTH' + i);
  const manyDays = (request: MenuQuery) => request.endpoint === hwTimeOverview.equipmentDays.id
    ? { ...respond(request), data: { rows: ids.map(equipmentId => ({ equipmentId, date, judgement: over })) } }
    : respond(request);
  const panel = await mount('hw-equipment-days', 'current', dayDrill, manyDays);
  fireEvent.click(panel.getByRole('button', { name: '구간 선택' }));
  await emit(panel, 'brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: ids.map((_, i) => i) }] }] });
  await emit(panel, 'brushEnd', {});
  expect(params().has('markDayDrill')).toBe(false);
  expect(summary(panel).textContent).toContain('선택 없음');
  cleanup();
  const seed = new URLSearchParams(ids.map(equipmentId => ['markDayDrill', JSON.stringify([date, equipmentId])]));
  const reopened = await mount('hw-equipment-days', 'current', dayDrill + '&' + seed, manyDays);
  expect(summary(reopened).textContent).toContain('선택 없음');
});

function ResetControls() {
  const { setGlobal, setPage } = usePlatform();
  return <>
    <button onClick={() => setGlobal({ roomNames: ['SYNTH'] })}>Change Context</button>
    <button onClick={() => setPage({ drillModule: null })}>Change drill</button>
    <button onClick={() => setPage({ drillMotion: 'Dechuck' })}>Change Motion</button>
  </>;
}
it.each(['Change Context', 'Change drill'])('%s clears all categorical address keys', async action => {
  const seed = new URLSearchParams(cases.map(item => [item.key, 'missing-mark']));
  await renderOverview(drill + '&' + seed, respond, { children: <ResetControls /> });
  fireEvent.click(screen.getByRole('button', { name: action }));
  for (const item of cases) expect(params().has(item.key)).toBe(false);
});

it('discards the pending matrix Brush when the drill changes on the same chart', async () => {
  await renderOverview(drill + '&pins=heatmap', respond, { realChart: 'hw-overview-matrix', children: <ResetControls /> });
  const panel = within(screen.getByRole('region', { name: 'panel heatmap' }));
  fireEvent.click(await panel.findByRole('button', { name: '구간 선택' }));
  await emit(panel, 'brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [0] }] }] });
  fireEvent.click(screen.getByRole('button', { name: 'Change Motion' }));
  expect(params().get('drillMotion')).toBe('Dechuck');
  await emit(panel, 'brushEnd', {});
  expect(params().has('markHeatmap')).toBe(false);
  expect(summary(panel).textContent).toContain('선택 없음');
});

it.each(['late completion', 'late update and completion', 'first update after Back'])('keeps the mark restored by Back after a Brush %s, then accepts a fresh empty Brush', async late => {
  await renderOverview(drill + '&pins=heatmap', respond, { realChart: 'hw-overview-matrix', children: <ResetControls /> });
  const panel = within(await screen.findByRole('region', { name: 'panel heatmap' }));
  await emit(panel, 'click', { componentType: 'series', seriesIndex: 0, dataIndex: 0 });
  const mark = params().get('markHeatmap');
  expect(mark).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change Motion' }));
  fireEvent.click(await panel.findByRole('button', { name: '구간 선택' }));
  const draw = { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [1] }] }] };
  if (late === 'first update after Back') {
    vi.stubGlobal('PointerEvent', MouseEvent);
    fireEvent.pointerDown(await panel.findByRole('img'), { button: 0 });
  } else await emit(panel, 'brushselected', draw);
  act(() => window.history.back());
  await waitFor(() => expect(params().get('markHeatmap')).toBe(mark));
  const push = vi.spyOn(window.history, 'pushState');
  if (late !== 'late completion') await emit(panel, 'brushselected', draw);
  await emit(panel, 'brushEnd', {});
  expect(push).not.toHaveBeenCalled();
  expect(params().get('markHeatmap')).toBe(mark);
  await emit(panel, 'brushselected', { batch: [{ selected: [{ seriesIndex: 0, dataIndex: [] }] }] });
  await emit(panel, 'brushEnd', {});
  expect(push).toHaveBeenCalledTimes(1);
  expect(params().has('markHeatmap')).toBe(false);
});

it('declares every categorical key for sharing and excludes it from saved views', () => {
  const manifest = manifests[0]!;
  for (const item of cases) {
    expect(manifest.pageKeys).toContain(item.key);
    expect(manifest.repeatedPageKeys).toContain(item.key);
    expect(manifest.hiddenPageKeys).not.toContain(item.key);
    expect(manifest.savedViewSupport?.pageKeys).not.toContain(item.key);
  }
  expect(manifest.savedViewSupport?.pageKeys).toContain('sort');
});
