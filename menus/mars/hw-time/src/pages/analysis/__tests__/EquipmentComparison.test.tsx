// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CUSTOM_GROUP_AXIS, type ApiResponse, type MenuQuery, type PanelInstance } from '@ap/contracts';
import { createFakeSavedViewStore, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import type { HwTimeRuns } from '../../../endpoints';
import { answer, fixtureMatrix, HELD_SOURCE_ID, heldOutput, openPanelPicker, renderOverview, requests, settle } from '../test-support';

const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

const action = '다른 설비와 비교';
const first = 'PHOTO0103';
const second = 'PHOTO0105';
const group = { [CUSTOM_GROUP_AXIS]: ['test-comparison-group'] };
const date = '2026-09-22';
const applied = { scopeId: 'MEM', roomNames: ['PHOTO'], condition: null, selection: [first, second], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const runs = () => requests.filter(request => request.endpoint === 'hwTime.runs' && (request.params as { drillMotion?: string }).drillMotion === 'Pump');

function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.matrix') {
    const matrix = fixtureMatrix((request.params as { moduleType: string }).moduleType);
    for (const cell of matrix.cells) {
      if (cell.equipmentId === second && cell.moduleId === 'PM1' && cell.motions.Pump) {
        cell.motions.Pump.value = 9;
      }
    }
    return { ...response, data: matrix };
  }
  if (request.endpoint === 'hwTime.distribution') {
    return { ...response, data: { bins: [{ start: 4, end: 5, count: 12 }], equipment: 2, total: 12, bounds: { lower: null, upper: null } } };
  }
  if (request.endpoint === 'hwTime.motionDays') {
    return { ...response, outcome: 'ok' as const, data: {
      bins: [{ start: 4, end: 5, count: 12 }], bounds: { lower: null, upper: null },
      days: [{ date, equipment: [{ equipmentId: second, count: 12, sumSeconds: 48 }], binCounts: [12] }],
    } };
  }
  if (request.endpoint === 'hwTime.runs') {
    const { drillModule, drillMotion } = request.params as { drillModule: string; drillMotion: string };
    return { ...response, data: { points: [
      { id: 'source', equipmentId: first, moduleId: drillModule, motion: drillMotion, seconds: 5, at: '2026-09-22T12:00:00' },
      { id: 'peer', equipmentId: second, moduleId: drillModule, motion: drillMotion, seconds: 7, at: '2026-09-22T12:00:00' },
      { id: 'wrong-tuple', equipmentId: first, moduleId: 'PM2', motion: drillMotion, seconds: 99, at: '2026-09-22T12:00:00' },
      { id: 'outside-period', equipmentId: first, moduleId: drillModule, motion: drillMotion, seconds: 100, at: '2026-09-26T09:00:00' },
    ], daily: [], shown: 4, total: 4, bounds: [] } };
  }
  return response;
}

beforeEach(() => {
  requests.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount() {
  await renderOverview(`&moduleType=PM&trend=PM2/Chuck&pins=distribution&motionEquipment=${second}&date=${date}&equipmentGroup=${encodeURIComponent(JSON.stringify(group))}`, respond, {
    realChart: 'hw-current',
    savedViews: createFakeSavedViewStore([testSavedView({
      id: group[CUSTOM_GROUP_AXIS][0], kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: [first, second] },
    })]),
    listEquipmentFacts: async () => ({ version: 'comparison-fixture', items: [first, second, 'PHOTO0106'].map(equipmentId => ({ equipmentId, room: 'PHOTO', axes: {} })) }),
  });
  await screen.findByTestId('hw-motion-distribution');
  const chart = screen.getByRole('region', { name: 'hw-current' });
  await waitFor(() => expect([...engine.handlers.keys()].some(element => chart.contains(element))).toBe(true));
  return chart;
}

function gesture(chart: HTMLElement, event: 'click' | 'contextmenu', category: string) {
  const handlers = [...engine.handlers].find(([element]) => chart.contains(element))?.[1];
  expect(handlers?.has(event)).toBe(true);
  act(() => handlers!.get(event)!({ name: category, seriesId: 'Pump', event: { event: { preventDefault() {} } } }));
}

async function comparison() {
  return JSON.parse((await screen.findByTestId('hw-equipment-comparison')).textContent!);
}

const comparisonId = (equipment: string) => `${equipment}/PM/PM1/Pump`;

it('restores ordered sources, ignores unavailable observations and falls back from an unavailable active source', async () => {
  const unavailable = comparisonId('PHOTO0999');
  const page = new URLSearchParams([
    ['compareSource', comparisonId(second)], ['compareSource', unavailable],
    ['compareSource', comparisonId(first)], ['compareActive', unavailable],
  ]);
  await renderOverview(`&moduleType=PM&${page}`, respond);
  const tabs = within(screen.getByRole('tablist', { name: action }));
  const secondTab = tabs.getByRole('tab', { name: `${second} · PM1 · Pump` });
  expect(tabs.getAllByRole('tab')).toEqual([secondTab, tabs.getByRole('tab', { name: `${first} · PM1 · Pump` })]);
  expect(secondTab.getAttribute('aria-selected')).toBe('true');
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 9 }] });
  fireEvent.click(screen.getByRole('button', { name: '설비 비교 닫기' }));
  expect(new URLSearchParams(location.search).getAll('compareSource')).toEqual([comparisonId(first)]);
  fireEvent.click(screen.getByRole('button', { name: '설비 비교 닫기' }));
  expect(new URLSearchParams(location.search).has('compareSource')).toBe(false);
  expect(new URLSearchParams(location.search).has('compareActive')).toBe(false);
});

it('restores only sources admitted by the current Motion filter', async () => {
  const page = new URLSearchParams([
    ['compareSource', comparisonId(first)], ['compareSource', `${first}/PM/PM1/Chuck`],
  ]);
  await renderOverview(`&moduleType=PM&motion=PM/Chuck&${page}`, respond);
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 2 }] });
  const tabs = within(screen.getByRole('tablist', { name: action }));
  expect(tabs.getAllByRole('tab')).toEqual([tabs.getByRole('tab', { name: `${first} · PM1 · Chuck` })]);
  expect(runs()).toHaveLength(0);
});

it('keeps the active comparison usable during a secondary matrix read and preserves its failed sibling on close', async () => {
  const secondary = `${first}/TR/TR1/Pick`;
  let finishMatrix!: (response: ApiResponse<unknown>) => void;
  const pendingMatrix = new Promise<ApiResponse<unknown>>(resolve => { finishMatrix = resolve; });
  let secondaryReads = 0;
  await renderOverview(`&moduleType=PM&compareSource=${comparisonId(first)}&compareSource=${secondary}`, request => {
    if (request.endpoint === 'hwTime.matrix' && (request.params as { moduleType: string }).moduleType === 'TR' && ++secondaryReads === 1) {
      return pendingMatrix;
    }
    return respond(request);
  });
  await waitFor(() => expect(secondaryReads).toBe(1));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 4 }] });
  const tabs = within(screen.getByRole('tablist', { name: action }));
  expect(tabs.getByRole('tab', { name: /TR1 · Pick/ })).toBeTruthy();
  await act(async () => finishMatrix({ outcome: 'timeout', data: null, trust: null, assessments: [], correlationId: 'matrix-retry', recovery: { retryable: true } }));
  fireEvent.click(screen.getByRole('button', { name: '설비 비교 닫기' }));
  expect(new URLSearchParams(location.search).getAll('compareSource')).toEqual([secondary]);
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 2 }] });
  expect(secondaryReads).toBe(2);
});

it('offers address recovery for malformed workbench keys before issuing analysis queries', async () => {
  await renderOverview(`&moduleType=PM&compareSource=${comparisonId(first)}&compareSource=invalid&compareActive=invalid&distributionLink=linked`, respond, { waitForData: false });
  await screen.findByText('필터 값이 올바르지 않습니다');
  expect(requests.some(request => request.endpoint === 'hwTime.matrix')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '초기화' }));
  const cleared = new URLSearchParams(location.search);
  for (const key of ['compareSource', 'compareActive', 'distributionLink']) expect(cleared.has(key)).toBe(false);
  expect(cleared.get('moduleType')).toBe('PM');
});

it('opens from the selected bar in two actions and reuses the fleet query when the source mark changes', async () => {
  const chart = await mount();
  const original = screen.getByTestId('hw-motion-distribution');
  const originalRequests = requests.filter(request => request.endpoint === 'hwTime.motionDays');
  expect(runs()).toHaveLength(0);
  gesture(chart, 'click', `${first} · PM1`);
  const next = within(chart).getByRole('group', { name: '다음 분석' });
  expect(runs()).toHaveLength(0);
  fireEvent.click(within(next).getByRole('button', { name: action }));
  expect(await comparison()).toMatchObject({
    points: [{ id: 'source', category: first, y: 5, group: 'source' }, { id: 'peer', category: second, y: 7, group: 'peers' }],
    referenceLines: [{ axis: 'y', value: 4, label: '선택값 4.00 초' }],
  });
  expect(runs()).toEqual([expect.objectContaining({ params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' }, context: expect.objectContaining(applied) })]);
  const panel = screen.getByTestId('hw-equipment-comparison');
  gesture(chart, 'click', `${second} · PM1`);
  fireEvent.click(within(next).getByRole('button', { name: action }));
  expect(await comparison()).toMatchObject({
    points: [{ id: 'source', group: 'peers' }, { id: 'peer', group: 'source' }],
    referenceLines: [{ axis: 'y', value: 9 }],
  });
  fireEvent.mouseDown(screen.getByRole('tab', { name: `${first} · PM1 · Pump` }), { button: 0 });
  await waitFor(async () => expect(await comparison()).toMatchObject({ referenceLines: [{ value: 4 }] }));
  await settle();
  expect(runs()).toHaveLength(1);
  expect(screen.getByTestId('hw-equipment-comparison')).toBe(panel);
  expect(screen.getByTestId('hw-motion-distribution')).toBe(original);
  expect(requests.filter(request => request.endpoint === 'hwTime.motionDays')).toEqual(originalRequests);
  expect(new URLSearchParams(location.search).get('motionEquipment')).toBe(second);
});

it('uses the context-menu target and the keyboard cursor while preserving the earlier mark', async () => {
  const chart = await mount();
  gesture(chart, 'click', `${first} · PM1`);
  const previous = location.search;
  gesture(chart, 'contextmenu', `${second} · PM1`);
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 9 }] });
  const withComparison = new URLSearchParams(location.search);
  expect(withComparison.getAll('compareSource')).toEqual([comparisonId(second)]);
  expect(withComparison.get('compareActive')).toBe(comparisonId(second));
  withComparison.delete('compareSource');
  withComparison.delete('compareActive');
  expect(withComparison.toString()).toBe(new URLSearchParams(previous).toString());

  fireEvent.click(screen.getByRole('button', { name: '설비 비교 닫기' }));
  expect(screen.queryByTestId('hw-equipment-comparison')).toBeNull();

  const tools = within(chart);
  const picker = tools.getByRole('combobox', { name: '차트 지점 선택' });
  fireEvent.change(picker, { target: { value: JSON.stringify(['Pump', `${second} · PM1`]) } });
  const beforeKeyboard = location.search;
  fireEvent.keyDown(tools.getByRole('button', { name: '지점 동작' }), { key: 'Enter' });
  const keyboardAction = await screen.findByRole('menuitem', { name: action });
  fireEvent.keyDown(keyboardAction, { key: 'Enter' });
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 9 }] });
  const keyboardComparison = new URLSearchParams(location.search);
  expect(keyboardComparison.getAll('compareSource')).toEqual([comparisonId(second)]);
  expect(keyboardComparison.get('compareActive')).toBe(comparisonId(second));
  keyboardComparison.delete('compareSource');
  keyboardComparison.delete('compareActive');
  expect(keyboardComparison.toString()).toBe(new URLSearchParams(beforeKeyboard).toString());
  expect(new URLSearchParams(location.search).getAll('markFrame')).toEqual(new URLSearchParams(previous).getAll('markFrame'));
});

it.each(['hw-current', 'hw-module-motions'])('publishes the first equipment when clicking %s with an empty set', async realChart => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', respond, { realChart, showSelectionChips: true });
  if (realChart === 'hw-module-motions') {
    fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: 'PM1 · Motion별' }));
  }
  const chart = await screen.findByRole('region', { name: realChart });
  await waitFor(() => expect([...engine.handlers.keys()].some(element => chart.contains(element))).toBe(true));
  expect(new URLSearchParams(location.search).getAll('motionEquipment')).toEqual([]);
  const push = vi.spyOn(window.history, 'pushState');
  gesture(chart, 'click', first);
  expect(new URLSearchParams(location.search).getAll('motionEquipment')).toEqual([first]);
  expect(new URLSearchParams(location.search).get('markFrame')).toBeTruthy();
  expect(push).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('button', { name: `설비 ${first}` })).toBeTruthy();
});

it.each(['hw-current', 'hw-module-motions'])('preserves the published set and scoped distribution for a mark on %s', async realChart => {
  const added = realChart === 'hw-module-motions';
  const page: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']];
  const publisher: PanelInstance = { id: 'moduleMotions', source: { kind: 'declared', panel: 'moduleMotions' }, inputs: [], outputs: [heldOutput] };
  const following: PanelInstance = { id: 'table', source: { kind: 'declared', panel: 'table' }, outputs: [],
    inputs: [{ key: heldOutput.key, from: `${publisher.id}.${heldOutput.key}`, mode: 'follow' }] };
  const held: PanelInstance = { id: 'table-2', source: { kind: 'declared', panel: 'table' }, outputs: [],
    inputs: [{ key: heldOutput.key, from: `${HELD_SOURCE_ID}.${heldOutput.key}`, mode: 'hold', value: { shape: 'set', values: [first, second] } }] };
  const savedViews = createFakeSavedViewStore([testSavedView({
    id: 'comparison', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: applied.from, to: applied.to },
    page: [...page, [heldOutput.key, second]], chartOptions: {}, layout: null,
    panels: { version: 1, instances: [publisher, following, held, { ...publisher, id: HELD_SOURCE_ID }] },
  })]);
  let views: SavedViews | undefined;
  function LoadView() {
    views = useSavedViews();
    return null;
  }
  await renderOverview(`&${new URLSearchParams(page)}&trendRange=09-20/09-20&motionEquipment=${second}`, request => {
    const response = respond(request);
    if (request.endpoint === 'hwTime.runs') {
      const baseline = answer(request).data as HwTimeRuns;
      return { ...response, data: { ...response.data as HwTimeRuns, daily: baseline.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' })) } };
    }
    if (request.endpoint === 'hwTime.motionDays') return { ...response, outcome: 'ok', data: {
      bounds: { lower: null, upper: null },
      bins: [{ start: 2, end: 3, count: 1 }],
      days: [{ date: '2026-09-20', equipment: [{ equipmentId: second, count: 1, sumSeconds: 2 }], binCounts: [1] }],
    } };
    return response;
  }, { realChart, showSelectionChips: true, ...(added && { savedViews, children: <LoadView /> }) });
  if (added) {
    await waitFor(() => expect(views?.status).toBe('ready'));
    await act(async () => { expect(await views?.select('comparison')).toMatchObject({ ok: true }); });
  }
  const distribution = await screen.findByTestId('hw-motion-distribution');
  const originalData = distribution.textContent;
  const chipName = `설비 ${second}`;
  expect(await screen.findByRole('button', { name: chipName })).toBeTruthy();
  const chartElement = screen.getByRole('region', { name: realChart });
  await waitFor(() => expect([...engine.handlers.keys()].some(element => chartElement.contains(element))).toBe(true));
  const chart = within(chartElement);
  const rows = () => requests.filter(request => request.endpoint === 'hwTime.tableRows')
    .map(request => (request.params as { motionEquipment?: string[] }).motionEquipment);
  if (added) await waitFor(() => expect(rows()).toEqual(expect.arrayContaining([[second], [first, second]])));
  const beforeComparison = rows();

  gesture(chartElement, 'click', first);
  expect(new URLSearchParams(location.search).getAll('motionEquipment')).toEqual([second]);
  expect(screen.getByRole('button', { name: chipName })).toBeTruthy();
  fireEvent.click(within(chart.getByRole('group', { name: '다음 분석' })).getByRole('button', { name: action }));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 4 }] });
  expect(screen.getByTestId('hw-motion-distribution')).toBe(distribution);
  expect(distribution.textContent).toBe(originalData);

  await settle();
  if (added) expect(rows()).toEqual(beforeComparison);
  fireEvent.change(chart.getByRole('combobox', { name: '차트 지점 선택' }), { target: { value: JSON.stringify(['Pump', first]) } });
  fireEvent.click(chart.getByRole('button', { name: '이 지점만 선택' }));
  await waitFor(() => expect(new URLSearchParams(location.search).getAll('motionEquipment')).toEqual([first]));
  if (added) {
    await waitFor(() => expect(rows()).toContainEqual([first]));
    expect(rows().slice(beforeComparison.length)).toEqual([[first]]);
  }
});
