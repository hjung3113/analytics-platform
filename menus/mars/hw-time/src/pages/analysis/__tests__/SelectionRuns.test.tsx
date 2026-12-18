// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HwTimeRunRow, HwTimeRunSelection, HwTimeRuns } from '../../../endpoints';
import { answer, chartRenders, renderOverview, requests, settle } from '../test-support';

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const start = '2026-09-19';
const end = '2026-09-20';
const first = 'PHOTO0103';
const second = 'PHOTO0105';
const rows: HwTimeRunRow[] = [start, end].flatMap((date, day) => [first, second].flatMap((equipmentId, equipment) =>
  Array.from({ length: 10 + day * 20 + equipment }, (_, i) => ({
    id: [date, equipmentId, i].join('/'), equipmentId, moduleId: 'PM1', motion: 'Chuck',
    at: `${date}T12:00:00`, seconds: i + 1, judgement: { value: i + 1, lower: 1, upper: 50, status: 'normal' },
  }))));

function respond(request: MenuQuery) {
  const reply = answer(request);
  if (request.endpoint === 'hwTime.runs') {
    const runs = reply.data as HwTimeRuns;
    return { ...reply, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: `${end}T00:00:00` }))] } };
  }
  const params = request.params as HwTimeRunSelection & { page: number; pageSize: number; sorting: { id: string; desc: boolean }[] };
  const selected = params.motionEquipment;
  const population = rows.filter(row => selected === undefined || selected.includes(row.equipmentId));
  if (request.endpoint === 'hwTime.motionDays') {
    const days = [start, end].flatMap(date => {
      const day = population.filter(row => row.at.startsWith(date));
      return day.length ? [{ date, binCounts: [day.length], equipment: [first, second].flatMap(equipmentId => {
        const matching = day.filter(row => row.equipmentId === equipmentId);
        return matching.length ? [{ equipmentId, count: matching.length, sumSeconds: matching.reduce((sum, row) => sum + row.seconds, 0) }] : [];
      }) }] : [];
    });
    return days.length ? { ...reply, outcome: 'ok' as const, data: { days, bins: [{ start: 0, end: 50, count: population.length }], bounds: { lower: null, upper: null } } }
      : { ...reply, outcome: 'empty' as const, data: null };
  }
  if (request.endpoint !== 'hwTime.runRows') return reply;
  const matching = population.filter(row => row.at.slice(0, 10) >= (params.fromDate ?? start) && row.at.slice(0, 10) <= (params.toDate ?? end));
  if (params.sorting[0]?.id === 'seconds') matching.sort((a, b) => (a.seconds - b.seconds) * (params.sorting[0]!.desc ? -1 : 1));
  return matching.length ? { ...reply, data: { rows: matching.slice(params.page * params.pageSize, (params.page + 1) * params.pageSize), total: matching.length } }
    : { ...reply, outcome: 'empty' as const, data: null };
}

function Controls() {
  const { setPage } = usePlatform();
  return <button onClick={() => setPage({ motionEquipment: [second] })}>Choose second equipment</button>;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  requests.length = 0;
  chartRenders.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const line = () => within(screen.getByRole('region', { name: '분석 선택 요약' }));
const open = () => fireEvent.click(screen.getByRole('button', { name: '회차 원본 보기' }));
const runRequests = () => requests.filter(request => request.endpoint === 'hwTime.runRows');
const table = () => within(screen.getByRole('region', { name: '회차 원본' }));
const distribution = () => within(screen.getByRole('region', { name: 'panel motion-distribution' }));
const histogram = () => JSON.parse(distribution().getByTestId('hw-motion-distribution').textContent!).bins as { count: number }[];

it.each([
  ['', 82, '선택 없음'],
  [`&motionEquipment=${first}`, 40, first],
  ['&trendRange=09-20/09-20', 61, end],
  [`&motionEquipment=${first}&trendRange=09-20/09-20`, 30, first],
] as const)('keeps the line, histogram and server total aligned for %s', async (selection, count, label) => {
  await renderOverview(step + selection, respond);
  expect(line().getByText(new RegExp(label)).textContent).toContain(`${count}회차`);
  expect(histogram().reduce((sum, bin) => sum + bin.count, 0)).toBe(count);
  expect(distribution().queryByText(/선택 미적용|조회 기간 전체/)).toBeNull();
  expect(runRequests()).toHaveLength(0);
  open();
  expect(await table().findByText(new RegExp(`${count}건 ·`))).toBeTruthy();
  expect(runRequests()[0]?.params).toMatchObject({ moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck',
    ...(selection.includes('motionEquipment') && { motionEquipment: [first] }),
    ...(selection.includes('trendRange') && { fromDate: end, toDate: end }), page: 0 });
  expect(await table().findAllByText(first)).not.toHaveLength(0);
  if (selection.includes('motionEquipment')) expect(table().queryByText(second)).toBeNull();
  fireEvent.click(table().getByRole('button', { name: '설비별 집계 보기' }));
  expect(screen.queryByRole('region', { name: '회차 원본' })).toBeNull();
});

it('keeps an empty selection answer distinct from failures and reports unavailable equipment', async () => {
  await renderOverview(step + '&motionEquipment=PHOTO0999', respond);
  expect(line().getByText(/0회차/)).toBeTruthy();
  expect(screen.getByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeTruthy();
  open();
  expect(await table().findByText('조건에 맞는 결과가 없습니다')).toBeTruthy();
});

it.each(['error', 'forbidden'] as const)('uses the shared %s outcome without a zero count', async outcome => {
  await renderOverview(step, request => request.endpoint === 'hwTime.runRows'
    ? { ...answer(request), outcome, data: null } : respond(request));
  open();
  expect(await (outcome === 'error' ? table().findByRole('alert') : table().findByText('이 Scope에 접근 권한이 없습니다'))).toBeTruthy();
  expect(table().queryByText(/0회차/)).toBeNull();
  expect(line().getByText(/82회차/)).toBeTruthy();
});

it('explains why source runs are disabled before a Module and Motion are known', async () => {
  await renderOverview('', respond);
  expect((screen.getByRole('button', { name: '회차 원본 보기' }) as HTMLButtonElement).disabled).toBe(true);
  expect(line().getByText('회차를 보려면 Module과 Motion을 고르세요.')).toBeTruthy();
});

it('pages and sorts server-side without redrawing charts or changing URL state', async () => {
  await renderOverview(step + `&motionEquipment=${first}&pins=table`, respond);
  const search = location.search;
  open();
  await table().findAllByText(first);
  const renders = chartRenders.mock.calls.length;
  fireEvent.click(table().getByRole('button', { name: '다음' }));
  await waitFor(() => expect(runRequests().at(-1)?.params).toMatchObject({ page: 1, motionEquipment: [first] }));
  await table().findAllByText(first);
  fireEvent.click(table().getByRole('button', { name: '소요 시간 (초)' }));
  await waitFor(() => expect(runRequests().at(-1)?.params).toMatchObject({ page: 0, sorting: [{ id: 'seconds', desc: true }] }));
  await table().findAllByText(first);
  expect(chartRenders.mock.calls).toHaveLength(renders);
  expect(location.search).toBe(search);
});

it('withdraws the old count and rows while the next selection is loading, even if the old request finishes last', async () => {
  const pending: (() => void)[] = [];
  await renderOverview(step + `&motionEquipment=${first}`, request => {
    if (request.endpoint === 'hwTime.runRows' || (request.endpoint === 'hwTime.motionDays'
      && (request.params as HwTimeRunSelection).motionEquipment?.includes(second))) {
      return new Promise(resolve => pending.push(() => resolve(respond(request))));
    }
    return respond(request);
  }, { children: <Controls /> });
  expect(line().getByText(/40회차/)).toBeTruthy();
  open();
  await waitFor(() => expect(runRequests()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Choose second equipment' }));
  expect(line().queryByText(/40회차/)).toBeNull();
  expect(distribution().queryByTestId('hw-motion-distribution')).toBeNull();
  expect(table().queryByText(first)).toBeNull();
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1]?.());
  await waitFor(() => expect(pending).toHaveLength(3));
  await act(async () => pending[2]?.());
  expect(await table().findAllByText(second)).not.toHaveLength(0);
  await act(async () => { pending[0]?.(); });
  expect(table().queryByText(first)).toBeNull();
  expect(line().getByText(/42회차/)).toBeTruthy();
  expect(histogram()[0]?.count).toBe(42);
});

it('explains detached distribution and other panels, while the line and linked list retain the selection', async () => {
  await renderOverview(step + `&pins=donut&pins=scatter&motionEquipment=${first}&trendRange=09-20/09-20`, respond);
  expect(histogram()[0]?.count).toBe(30);
  fireEvent.click(screen.getByRole('button', { name: '구간 분포 연결됨' }));
  await waitFor(() => expect(histogram()[0]?.count).toBe(82));
  expect(distribution().getByText(/^선택 미적용/)).toBeTruthy();
  for (const id of ['tree', 'current', 'previous', 'donut', 'scatter', 'default-trend']) {
    expect(within(screen.getByRole('region', { name: `panel ${id}` })).getByText(/^선택 미적용/)).toBeTruthy();
  }
  expect(line().getByText(/30회차/)).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'panel motion-equipment' })).queryByText(second)).toBeNull();
});

it('retains a compatible range and equipment across drill steps and explains a dropped range', async () => {
  await renderOverview(step + `&motionEquipment=${first}&trendRange=09-20/09-20`, respond);
  const choose = (name: string) => fireEvent.click(within(screen.getByRole('tree')).getByText(name, { exact: true }));
  choose('Chuck');
  await waitFor(() => expect(line().getByText(/30회차/)).toBeTruthy());
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-20');
  choose('PM2');
  expect(await screen.findByText('추세 대상이 바뀌어 기존 선택 구간을 지웠습니다.')).toBeTruthy();
  expect(new URLSearchParams(location.search).get('motionEquipment')).toBe(first);
  expect(new URLSearchParams(location.search).has('trendRange')).toBe(false);
});

it('requests only the final range when a live drag settles', async () => {
  const components = await import('@ap/components');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview(step, respond);
  open();
  await table().findAllByText(first);
  const update = (from: string, to: string) => frames.mock.calls.filter(([props]) => props.chartId === 'hw-overview-runs-trend')
    .at(-1)?.[0].directRange?.onChange({ from, to });
  const pointer = (target: Element | Window, type: string) => fireEvent(target, Object.assign(new MouseEvent(type, {
    bubbles: true, button: 0,
  }), { pointerId: 1 }));
  pointer(screen.getByTestId('hw-overview-runs-trend'), 'pointerdown');
  act(() => update('09-19', '09-19'));
  await settle();
  act(() => update('09-20', '09-20'));
  await settle();
  expect(runRequests()).toHaveLength(1);
  expect(table().queryByText(first)).toBeNull();
  pointer(window, 'pointerup');
  await waitFor(() => expect(runRequests()).toHaveLength(2));
  expect(runRequests()[1]?.params).toMatchObject({ fromDate: end, toDate: end });
});

// A line that appears or disappears mid-drag moves the trend, and a moved chart cancels its own drag.
it.each([
  ['a first range', '', 0],
  ['a range replacing an undrawable one', '&trendRange=09-01/09-02', 1],
] as const)('keeps every line above the trend in place while dragging %s', async (_, selection, dropped) => {
  const components = await import('@ap/components');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview(step + selection, respond);
  const update = (date: string) => act(() => frames.mock.calls.filter(([props]) => props.chartId === 'hw-overview-runs-trend')
    .at(-1)?.[0].directRange?.onChange({ from: date, to: date }));
  const pointer = (target: Element | Window, type: string) => fireEvent(target, Object.assign(new MouseEvent(type, {
    bubbles: true, button: 0,
  }), { pointerId: 1 }));
  const lines = () => [...screen.queryAllByText(/^선택 미적용/), ...line().queryAllByRole('status')].map(node => node.textContent);
  const before = lines();
  expect(line().queryAllByRole('status')).toHaveLength(dropped);
  pointer(screen.getByTestId('hw-overview-runs-trend'), 'pointerdown');
  for (const date of ['09-19', '09-20']) {
    update(date);
    await settle();
    expect(lines()).toEqual(before);
  }
  pointer(window, 'pointerup');
  await settle();
  expect(line().queryAllByRole('status')).toHaveLength(0);
  expect(screen.queryAllByText(/^선택 미적용/)).not.toHaveLength(0);
});
