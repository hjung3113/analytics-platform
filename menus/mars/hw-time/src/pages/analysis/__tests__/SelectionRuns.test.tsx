// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery, Pair } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HwTimeMotionDays, HwTimeRunRow, HwTimeRunSelection, HwTimeRuns } from '../../../endpoints';
import { createMotionRangeSelection, useMotionRangeSelection, useTrendRangeDates } from '../motionRangeSelection';
import { answer, chartRenders, renderOverview, requests, settle } from '../test-support';
import { drawn } from '../../../shared/test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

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
const trendChart = { realChart: 'hw-overview-runs-trend' };
/** Moves the range start with the key held, so the range is only shown. `release` settles it. */
const holdStart = async (key: 'ArrowRight' | 'ArrowLeft') => fireEvent.keyDown(await screen.findByRole('slider', { name: '구간 시작' }), { key });
const release = (key: 'ArrowRight' | 'ArrowLeft' = 'ArrowRight') => fireEvent.keyUp(screen.getByRole('slider', { name: '구간 시작' }), { key });
const runRequests = () => requests.filter(request => request.endpoint === 'hwTime.runRows');
const table = () => within(screen.getByRole('region', { name: '회차 원본' }));
const distribution = () => within(screen.getByRole('region', { name: 'panel motion-distribution' }));
const histogram = () => JSON.parse(distribution().getByTestId('hw-motion-distribution').textContent!).bins as { count: number }[];

it.each([
  ['', 82, '설비 2대'],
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
  expect(line().getByText('선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.')).toBeTruthy();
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
  open();
  await table().findAllByText(first);
  // The view itself is in the address (#4381); its sort and page are not.
  const search = location.search;
  expect(new URLSearchParams(search).get('tableView')).toBe('runs');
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

it('requests only the final range when a live move settles, and writes nothing to the address before', async () => {
  await renderOverview(step, respond, trendChart);
  open();
  await table().findAllByText(first);
  const before = location.href;
  for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowRight'] as const) {
    await holdStart(key);
    await settle();
  }
  expect(line().getByText(/61회차/)).toBeTruthy();
  expect(histogram().reduce((sum, bin) => sum + bin.count, 0)).toBe(61);
  expect(runRequests()).toHaveLength(1);
  expect(table().queryByText(first)).toBeNull();
  expect(location.href).toBe(before);
  release();
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-20');
  await waitFor(() => expect(runRequests()).toHaveLength(2));
  expect(runRequests()[1]?.params).toMatchObject({ fromDate: end, toDate: end });
});

// A line that appears or disappears mid-drag moves the trend, and a moved chart cancels its own drag.
it.each([
  ['a first range', '', 0],
  ['a range replacing an undrawable one', '&trendRange=09-01/09-02', 1],
] as const)('keeps every line above the trend in place while dragging %s', async (_, selection, dropped) => {
  await renderOverview(step + selection, respond, trendChart);
  const lines = () => [...screen.queryAllByText(/^선택 미적용/), ...line().queryAllByRole('status')].map(node => node.textContent);
  const before = lines();
  expect(line().queryAllByRole('status')).toHaveLength(dropped);
  for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowRight'] as const) {
    await holdStart(key);
    await settle();
    expect(lines()).toEqual(before);
  }
  release();
  await settle();
  expect(line().queryAllByRole('status')).toHaveLength(0);
  expect(screen.queryAllByText(/^선택 미적용/)).not.toHaveLength(0);
});

// The lines tell of the settled selection: a pick in the middle of a drag settles at once, the preview never does (#4764).
it('a pick during a drag is told of at once, and ends the line of the earlier target change', async () => {
  await renderOverview(step + savedRange, respond, { ...trendChart, children: <Controls /> });
  chooseModule('PM2');
  const targetLine = '추세 대상이 바뀌어 기존 선택 구간을 지웠습니다.';
  expect(await screen.findByText(targetLine)).toBeTruthy();
  const tree = () => within(screen.getByRole('region', { name: 'panel tree' })).queryAllByText(/^선택 미적용/).length;
  await holdStart('ArrowRight');
  await settle();
  expect([screen.queryAllByText(targetLine).length, tree()]).toEqual([1, 0]);
  fireEvent.click(screen.getByRole('button', { name: 'Choose second equipment' }));
  await settle();
  expect(new URLSearchParams(location.search).get('trendRange')).toBeNull();
  expect(line().getByText(/2026-09-20/)).toBeTruthy();
  expect([screen.queryAllByText(targetLine).length, tree()]).toEqual([0, 1]);
});

it('a day without runs of the picked equipment is told of when the range settles on it, not while it is previewed', async () => {
  const firstDayOnly = (request: MenuQuery) => {
    const reply = respond(request);
    if (request.endpoint !== 'hwTime.motionDays' || reply.outcome !== 'ok') return reply;
    const data = reply.data as HwTimeMotionDays;
    const days = data.days.filter(day => day.date === start);
    return { ...reply, data: { ...data, days, bins: data.bins.map(bin => ({ ...bin, count: days[0]!.binCounts[0]! })) } };
  };
  await renderOverview(`${step}&motionEquipment=${first}`, firstDayOnly, trendChart);
  const text = '선택한 설비 중 현재 조건에 해당하지 않는 설비가 있습니다.';
  const range = () => new URLSearchParams(location.search).get('trendRange');
  const seen = () => line().queryAllByText(text).length;
  const announced = () => screen.getAllByRole('status').filter(node => node.textContent === text).length;
  await waitFor(() => expect(line().getByText(/설비 1대/)).toBeTruthy());
  await holdStart('ArrowRight');
  await waitFor(() => expect(line().getByText(/설비 0대/)).toBeTruthy());
  await settle();
  expect({ range: range(), seen: seen(), announced: announced() }).toEqual({ range: null, seen: 0, announced: 0 });
  // The query did return runs: only the range has none.
  const answers = ['motion-breakdown', 'motion-distribution', 'motion-equipment'].map(id => within(screen.getByRole('region', { name: `panel ${id}` })));
  const reasons = () => answers.map(answer => [answer.queryAllByText('이 구간에는 회차가 없습니다.').length, answer.queryAllByText(/조회는 성공했고/).length, answer.queryAllByRole('button', { name: /조건/ }).length]);
  const rangeOnly = [[1, 0, 0], [1, 0, 0], [1, 0, 0]];
  expect(reasons()).toEqual(rangeOnly);
  release();
  await settle();
  await waitFor(() => expect({ range: range(), seen: seen(), announced: announced() }).toEqual({ range: '09-20/09-20', seen: 1, announced: 1 }));
  expect(reasons()).toEqual(rangeOnly);
});

// The preview reaches only the panels that are linked to the trend's range (#4764).
it('a detached distribution keeps its own chart whatever the trend selects', async () => {
  const reads: Parameters<typeof answer>[0][] = [];
  await renderOverview('&moduleType=PM&drillMotion=Chuck&trend=PM1/Chuck&pins=trend&pins=distribution&distributionLink=detached', request => (reads.push(request), request.endpoint) === 'hwTime.distribution'
    ? { ...answer(request), data: { bins: [{ start: 40, end: 50, count: 82 }], total: 82, equipment: 2, bounds: { lower: null, upper: 40 } } } : respond(request), { ...trendChart, children: <Controls /> });
  const chart = () => screen.getByTestId('hw-overview-distribution');
  const own = () => [screen.queryAllByTestId('hw-overview-distribution').length, screen.queryAllByTestId('hw-motion-distribution').length];
  await waitFor(() => expect(own()).toEqual([1, 0]));
  const first = chart();
  // With nothing selected a link change leaves the chart, and the table a person opened in it, where it is.
  for (const now of ['구간 분포 연결 해제됨', '구간 분포 연결됨']) {
    fireEvent.click(screen.getByRole('button', { name: now }));
    await settle();
    expect(chart()).toBe(first);
  }
  await holdStart('ArrowRight');
  await waitFor(() => expect(line().getByText(/61회차/)).toBeTruthy());
  expect(own()).toEqual([1, 0]);
  release();
  await settle();
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-20');
  expect(own()).toEqual([1, 0]);
  expect(chart()).toBe(first);
  const distribution = within(screen.getByRole('region', { name: 'panel distribution' }));
  expect(distribution.getByText(/^선택 미적용/)).toBeTruthy();
  reads.length = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Choose second equipment' }));
  await settle();
  // The summary's own read only: the detached panel asks for nothing of its own here.
  expect(reads.filter(read => read.endpoint === 'hwTime.motionDays')).toHaveLength(1);
  expect(chart()).toBe(first);
  fireEvent.click(screen.getByRole('button', { name: '구간 분포 연결 해제됨' }));
  await waitFor(() => expect(own()).toEqual([0, 1]));
});

const motionStep = '&moduleType=PM&drillMotion=Chuck';
const savedRange = '&trendRange=09-20/09-20';
const hiddenPairs = (state: { apHidden?: { pairs: Pair[] } } | null): Pair[] => state?.apHidden?.pairs ?? [];
const historyPairs = () => [...new URLSearchParams(location.search), ...hiddenPairs(history.state)].sort();
const pathUp = () => fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
const chooseModule = (id: string) => fireEvent.click(within(screen.getByRole('tree')).getByText(id, { exact: true }));

it.each(['saved', 'direct'] as const)('writes the complete %s range in the breadcrumb history push', async source => {
  await renderOverview(step + (source === 'saved' ? savedRange : ''), respond, trendChart);
  if (source === 'direct') {
    await holdStart('ArrowRight');
    release();
    expect(line().getByText(/61회차/)).toBeTruthy();
  }
  const before = historyPairs();
  const departure = location.href;
  const push = vi.spyOn(history, 'pushState');
  const replace = vi.spyOn(history, 'replaceState');
  pathUp();
  await settle();
  const expected = new URLSearchParams(before);
  expected.delete('drillModule');
  expected.set('trend', 'PM1/Chuck');
  expected.set('trendRange', '09-20/09-20');
  expect(push).toHaveBeenCalledTimes(1);
  const [state, , href] = push.mock.calls[0]!;
  expect([...new URL(String(href), location.origin).searchParams, ...hiddenPairs(state)].sort()).toEqual([...expected].sort());
  // The kernel can stamp the departing entry for its navigation guard. It must never rewrite either entry's page keys.
  for (const [departureState, , departureUrl] of replace.mock.calls) {
    const url = new URL(String(departureUrl), location.origin);
    expect(url.href).toBe(departure);
    expect([...url.searchParams, ...hiddenPairs(departureState)].sort()).toEqual(before);
  }
  expect(historyPairs()).toEqual([...expected].sort());
});

it('restores the complete unfiltered Motion entry after drilling and dragging under StrictMode', async () => {
  await renderOverview(motionStep, respond, { ...trendChart, strict: true });
  const motion = historyPairs();
  chooseModule('PM1');
  await drawn(() => expect(line().getByText(/82회차/)).toBeTruthy());
  const module = historyPairs();
  await holdStart('ArrowRight');
  release();
  expect(line().getByText(/61회차/)).toBeTruthy();
  const ranged = historyPairs();
  expect(ranged).toEqual([...module, ['trendRange', '09-20/09-20']].sort());
  const push = vi.spyOn(history, 'pushState');
  const replace = vi.spyOn(history, 'replaceState');
  act(() => history.back());
  await waitFor(() => expect(line().getByText(/82회차/)).toBeTruthy());
  expect(historyPairs()).toEqual(module);
  act(() => history.back());
  await waitFor(() => expect(line().getByText('회차를 보려면 Module과 Motion을 고르세요.')).toBeTruthy());
  expect(historyPairs()).toEqual(motion);
  act(() => history.go(2));
  await waitFor(() => expect(line().getByText(/61회차/)).toBeTruthy());
  expect(historyPairs()).toEqual(ranged);
  expect(push).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it('keeps the same path chip focused on Back to a cached Context with the same drill', async () => {
  function ApplyAnotherPeriod() {
    const { navigate } = usePlatform();
    return <button onClick={() => {
      const url = new URL(location.href);
      url.searchParams.set('from', '2026-09-20T09:00:00');
      navigate(url.pathname + url.search);
    }}>Apply another period</button>;
  }
  await renderOverview(step, respond, { children: <ApplyAnotherPeriod /> });
  const firstAddress = location.href;
  const currentChart = screen.getByTestId('hw-current');
  fireEvent.click(screen.getByRole('button', { name: 'Apply another period' }));
  await drawn(() => expect(screen.getByTestId('hw-current')).not.toBe(currentChart));
  expect(location.href).not.toBe(firstAddress);
  await settle();
  const chip = screen.getByRole('button', { name: 'Motion: Chuck' });
  chip.focus();
  expect(document.activeElement).toBe(chip);
  act(() => history.back());
  await waitFor(() => expect(location.href).toBe(firstAddress));
  await settle();
  expect(screen.getByRole('button', { name: 'Motion: Chuck' })).toBe(chip);
  expect(document.activeElement).toBe(chip);
});

it.each([
  ['drops', 'PM2', null], ['keeps', 'Chuck', '09-20/09-20'],
] as const)('%s a direct range on a drill to %s as it does a Brush range', async (result, step1, range) => {
  await renderOverview(step, respond, trendChart);
  await holdStart('ArrowRight');
  release();
  chooseModule(step1);
  await settle();
  expect(new URLSearchParams(location.search).get('trendRange')).toBe(range);
  expect(screen.queryAllByText('추세 대상이 바뀌어 기존 선택 구간을 지웠습니다.')).toHaveLength(result === 'drops' ? 1 : 0);
});

it('writes one history entry per settled move and clears a direct range like a Brush range', async () => {
  await renderOverview(step, respond, trendChart);
  const before = historyPairs();
  const push = vi.spyOn(history, 'pushState');
  await holdStart('ArrowRight');
  await holdStart('ArrowRight');
  expect(push).not.toHaveBeenCalled();
  release();
  await settle();
  expect(push).toHaveBeenCalledTimes(1);
  const ranged = historyPairs();
  expect(ranged).toEqual([...before, ['trendRange', '09-20/09-20']].sort());
  fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
  await settle();
  expect(push).toHaveBeenCalledTimes(2);
  expect(historyPairs()).toEqual(before);
  expect(line().getByText(/82회차/)).toBeTruthy();
  act(() => history.back());
  await waitFor(() => expect(line().getByText(/61회차/)).toBeTruthy());
  expect(historyPairs()).toEqual(ranged);
});

it('keeps a direct range when Enter reactivates the current step', async () => {
  await renderOverview(step, respond, trendChart);
  await holdStart('ArrowRight');
  release();
  expect(line().getByText(/61회차/)).toBeTruthy();
  const href = location.href;
  const address = historyPairs();
  const historyLength = history.length;
  expect(new Map(address).get('trendRange')).toBe('09-20/09-20');
  const item = within(screen.getByRole('tree')).getByRole('treeitem', { name: 'PM1' });
  item.focus();
  fireEvent.keyDown(item, { key: 'Enter' });
  await settle();
  expect(location.href).toBe(href);
  expect(historyPairs()).toEqual(address);
  expect(history.length).toBe(historyLength);
  expect(line().getByText(/61회차/)).toBeTruthy();
});

it('restores both complete Module entries when the range text is identical', async () => {
  function RestoreSecondModule() {
    const { setPage } = usePlatform();
    return <>
      <button onClick={() => setPage({ drillModule: 'PM2', trend: 'PM2/Chuck', row: second })}>Open second module</button>
      <button onClick={() => setPage({ trendRange: '09-20/09-20' }, { replace: true })}>Set second range</button>
    </>;
  }
  await renderOverview(step + savedRange + `&row=${first}&trend=PM1/Chuck`, respond, { children: <RestoreSecondModule /> });
  const pm1 = historyPairs();
  fireEvent.click(screen.getByRole('button', { name: 'Open second module' }));
  await waitFor(() => expect(new URLSearchParams(location.search).get('drillModule')).toBe('PM2'));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Set second range' }));
  await settle();
  const pm2 = historyPairs();
  expect(new Map(pm2).get('trendRange')).toBe('09-20/09-20');
  const push = vi.spyOn(history, 'pushState');
  const replace = vi.spyOn(history, 'replaceState');
  act(() => history.back());
  await screen.findByRole('button', { name: 'Module: PM1' });
  expect(historyPairs()).toEqual(pm1);
  act(() => history.forward());
  await screen.findByRole('button', { name: 'Module: PM2' });
  expect(historyPairs()).toEqual(pm2);
  expect(line().queryByText(/추세 대상이 바뀌어/)).toBeNull();
  expect(push).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it.each([
  ['too_large', '조회 범위가 너무 큽니다'],
  ['forbidden', '이 Scope에 접근 권한이 없습니다'],
] as const)('blocks source reads on a %s trend until the range is cleared', async (outcome, title) => {
  await renderOverview(step + savedRange, request => request.endpoint === 'hwTime.runs'
    ? { ...answer(request), outcome, data: null } : respond(request));
  expect(line().queryByText(/82회차|현재 추세에 선택한 구간이 없어/)).toBeNull();
  expect(line().getByText(/회차 수를 불러올 수 없습니다/)).toBeTruthy();
  expect(distribution().queryByTestId('hw-motion-distribution')).toBeNull();
  open();
  expect(await table().findByText(title)).toBeTruthy();
  expect(runRequests()).toHaveLength(0);
  expect(table().queryByRole('button', { name: '다시 시도' })).toBeNull();
  expect(distribution().queryByRole('button', { name: '다시 시도' })).toBeNull();
  fireEvent.click(line().getByRole('button', { name: '구간 지우기' }));
  expect(await table().findByText(/82건 ·/)).toBeTruthy();
  expect(runRequests()).toHaveLength(1);
  expect(runRequests()[0]?.params).not.toHaveProperty('fromDate');
  expect(runRequests()[0]?.params).not.toHaveProperty('toDate');
});

it.each(['transport error', 'retryable response'] as const)('blocks source reads on a %s and retries the trend before resolving the range', async failure => {
  let ready = false;
  await renderOverview(step + savedRange, request => {
    if (request.endpoint !== 'hwTime.runs' || ready) return respond(request);
    if (failure === 'transport error') return Promise.reject(new DOMException('synthetic trend transport failure', 'NetworkError'));
    return { ...answer(request), outcome: 'error', data: null, recovery: { retryable: true } };
  });
  expect(line().queryByText(/82회차|현재 추세에 선택한 구간이 없어/)).toBeNull();
  expect(line().getByText(/회차 수를 불러올 수 없습니다/)).toBeTruthy();
  expect(distribution().queryByTestId('hw-motion-distribution')).toBeNull();
  open();
  expect(await table().findByText('데이터를 불러오지 못했습니다')).toBeTruthy();
  expect(runRequests()).toHaveLength(0);
  const reads = requests.filter(request => request.endpoint === 'hwTime.runs').length;
  ready = true;
  fireEvent.click(table().getByRole('button', { name: '다시 시도' }));
  expect(await table().findByText(/61건 ·/)).toBeTruthy();
  expect(requests.filter(request => request.endpoint === 'hwTime.runs')).toHaveLength(reads + 1);
  expect(runRequests()).toHaveLength(1);
  expect(runRequests()[0]?.params).toMatchObject({ fromDate: end, toDate: end });
});

it('explains a successful absence and reads the full period only after projection settles', async () => {
  await renderOverview(step + '&trendRange=09-01/09-02', respond);
  expect(line().getByText(/82회차/)).toBeTruthy();
  expect(line().getByText(/현재 추세에 선택한 구간이 없어/)).toBeTruthy();
  open();
  expect(await table().findByText(/82건 ·/)).toBeTruthy();
  expect(runRequests()).toHaveLength(1);
  expect(runRequests()[0]?.params).not.toHaveProperty('fromDate');
  expect(runRequests()[0]?.params).not.toHaveProperty('toDate');
});

it('keeps a settled trend read without a response in the failed projection state', () => {
  const refetch = vi.fn();
  const store = createMotionRangeSelection();
  function Probe() {
    const trendDates = useTrendRangeDates({ status: 'done', response: null, missing: [], completedAt: null, refetch });
    const { failure } = useMotionRangeSelection({ store, brush: { from: '09-20', to: '09-20' }, trendDates,
      clearBrush: vi.fn(), distributionLinked: true, toggleDistributionLink: vi.fn() });
    return <button onClick={failure?.refetch}>{failure ? 'Retry trend' : 'No projection failure'}</button>;
  }
  render(<Probe />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry trend' }));
  expect(refetch).toHaveBeenCalledOnce();
});

it('exits trend failure when the saved range is cleared and leaves a detached distribution available', async () => {
  await renderOverview(step + savedRange + '&distributionLink=detached', request => request.endpoint === 'hwTime.runs'
    ? { ...answer(request), outcome: 'forbidden', data: null } : respond(request));
  expect(histogram()[0]?.count).toBe(82);
  open();
  expect(await table().findByText('이 Scope에 접근 권한이 없습니다')).toBeTruthy();
  expect(runRequests()).toHaveLength(0);
  fireEvent.click(line().getByRole('button', { name: '구간 지우기' }));
  expect(await table().findByText(/82건 ·/)).toBeTruthy();
  expect(runRequests()[0]?.params).not.toHaveProperty('fromDate');
});

it('shows the explicit range-drop notice once and clears it for both history arrivals', async () => {
  await renderOverview(step + savedRange, respond);
  chooseModule('PM2');
  expect(await line().findByText(/추세 대상이 바뀌어/)).toBeTruthy();
  act(() => history.back());
  await drawn(() => screen.getByRole('button', { name: 'Module: PM1' }));
  expect(line().queryByText(/추세 대상이 바뀌어/)).toBeNull();
  act(() => history.forward());
  await drawn(() => screen.getByRole('button', { name: 'Module: PM2' }));
  expect(line().queryByText(/추세 대상이 바뀌어/)).toBeNull();
});
