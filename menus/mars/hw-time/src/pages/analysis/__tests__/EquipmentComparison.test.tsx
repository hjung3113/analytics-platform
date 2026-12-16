// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CUSTOM_GROUP_AXIS, type MenuQuery } from '@ap/contracts';
import { createFakeSavedViewStore, testSavedView } from '@ap/kernel/testing';
import type { HwTimeRuns } from '../../../endpoints';
import { answer, fixtureMatrix, renderOverview, requests, settle } from '../test-support';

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
  await screen.findByTestId('hw-overview-distribution');
  const chart = screen.getByRole('region', { name: 'hw-current' });
  await waitFor(() => expect([...engine.handlers.keys()].some(element => chart.contains(element))).toBe(true));
  return chart;
}

function gesture(chart: HTMLElement, event: 'click' | 'contextmenu', equipmentId: string) {
  const handlers = [...engine.handlers].find(([element]) => chart.contains(element))?.[1];
  expect(handlers?.has(event)).toBe(true);
  act(() => handlers!.get(event)!({ name: `${equipmentId} · PM1`, seriesId: 'Pump', event: { event: { preventDefault() {} } } }));
}

async function comparison() {
  return JSON.parse((await screen.findByTestId('hw-equipment-comparison')).textContent!);
}

it('opens from the selected bar in two actions and reuses the fleet query when the source mark changes', async () => {
  const chart = await mount();
  const original = screen.getByTestId('hw-overview-distribution');
  const originalRequests = requests.filter(request => request.endpoint === 'hwTime.distribution');
  expect(runs()).toHaveLength(0);
  gesture(chart, 'click', first);
  const next = within(chart).getByRole('group', { name: '다음 분석' });
  expect(runs()).toHaveLength(0);
  fireEvent.click(within(next).getByRole('button', { name: action }));
  expect(await comparison()).toMatchObject({
    points: [{ id: 'source', category: first, y: 5, group: 'source' }, { id: 'peer', category: second, y: 7, group: 'peers' }],
    referenceLines: [{ axis: 'y', value: 4 }],
  });
  expect(screen.getByText('선택값 4.00 초', { exact: true })).toBeTruthy();
  expect(screen.getByText('다른 설비 1대 · 표시 2/4회', { exact: true })).toBeTruthy();
  expect(runs()).toEqual([expect.objectContaining({ params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' }, context: expect.objectContaining(applied) })]);
  const panel = screen.getByTestId('hw-equipment-comparison');
  gesture(chart, 'click', second);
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
  expect(screen.getByTestId('hw-overview-distribution')).toBe(original);
  expect(requests.filter(request => request.endpoint === 'hwTime.distribution')).toEqual(originalRequests);
  expect(new URLSearchParams(location.search).get('motionEquipment')).toBe(second);
});

it('uses the context-menu target and the keyboard cursor while preserving the earlier mark', async () => {
  const chart = await mount();
  gesture(chart, 'click', first);
  const previous = location.search;
  gesture(chart, 'contextmenu', second);
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 9 }] });
  expect(location.search).toBe(previous);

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
  expect(location.search).toBe(beforeKeyboard);
  expect(new URLSearchParams(location.search).getAll('markFrame')).toEqual(new URLSearchParams(previous).getAll('markFrame'));
});

it('keeps the published equipment chip and the scoped distribution when the source chart selects a different bar', async () => {
  await renderOverview(`&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-20/09-20&motionEquipment=${second}`, request => {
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
  }, { realChart: 'hw-current', showSelectionChips: true });
  const distribution = await screen.findByTestId('hw-motion-distribution');
  const originalData = distribution.textContent;
  const chipName = `설비 ${second}`;
  expect(await screen.findByRole('button', { name: chipName })).toBeTruthy();
  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  fireEvent.change(chart.getByRole('combobox', { name: '차트 지점 선택' }), { target: { value: JSON.stringify(['Pump', first]) } });
  fireEvent.click(chart.getByRole('button', { name: '이 지점만 선택' }));
  expect(new URLSearchParams(location.search).getAll('motionEquipment')).toEqual([second]);
  expect(screen.getByRole('button', { name: chipName })).toBeTruthy();
  fireEvent.click(within(chart.getByRole('group', { name: '다음 분석' })).getByRole('button', { name: action }));
  expect(await comparison()).toMatchObject({ referenceLines: [{ value: 4 }] });
  expect(screen.getByTestId('hw-motion-distribution')).toBe(distribution);
  expect(distribution.textContent).toBe(originalData);
});
