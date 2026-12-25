// @vitest-environment jsdom
// Baseline of `main` for #4493 rows M02 (titles/primary; geometry in 4493-baseline-hwtime-geometry.spec.ts), M04, M05, M07, M08, M10 (list order/deltas; sticky header in 4493-baseline-hwtime-geometry.spec.ts).
// Tests only: each asserts observable behavior through the mounted workspace without importing private controls.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { useMenuQuery, usePlatform } from '@ap/kernel';
import { hwTimeOverview } from '../../../endpoints';
import { memoryStorage } from '@ap/kernel/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import type { HwTimeMotionDays, HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview, requests } from '../test-support';

const moduleStep = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const equipmentId = 'PHOTO0103';
const otherId = 'PHOTO0105';
const panel = (id: string) => within(screen.getByRole('region', { name: `panel ${id}` }));
const trend = () => within(screen.getByTestId('hw-overview-trend'));
const summary = () => within(screen.getByRole('region', { name: '분석 선택 요약' }));
const data: HwTimeMotionDays = {
  bounds: { lower: null, upper: null },
  bins: [{ start: 2, end: 3, count: 1 }, { start: 3, end: 4, count: 2 }],
  days: [
    { date: '2026-09-19', equipment: [{ equipmentId, count: 1, sumSeconds: 2 }, { equipmentId: otherId, count: 3, sumSeconds: 6 }], binCounts: [1, 0] },
    { date: '2026-09-20', equipment: [{ equipmentId, count: 2, sumSeconds: 6 }, { equipmentId: otherId, count: 3, sumSeconds: 18 }], binCounts: [0, 2] },
  ],
};
function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.distribution') return { ...response, data: { bins: [], bounds: data.bounds, total: 0, equipment: 0 } };
  if (request.endpoint === 'hwTime.motionDays') return { ...answer({ ...request, endpoint: 'hwTime.runs' }), data };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}
const chart = (id: string) => JSON.parse(screen.getByTestId(id).textContent!);

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

beforeAll(() => { HTMLElement.prototype.scrollIntoView ??= vi.fn(); });
beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('M02 marks the mean-by-equipment answer primary and shows the three answer titles in the real dock', async () => {
  await renderOverview(moduleStep, respond, { realWorkspace: true });
  const dock = () => document.querySelector('[data-panel-workspace]')!;
  await waitFor(() => expect(dock().querySelector('[data-dock-panel="motion-equipment"] table')).not.toBeNull());
  expect([...dock().querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['motion-breakdown']);
  expect(dock().querySelector('[role="tab"][data-tab-panel-id="motion-breakdown"]')?.textContent).toBe('설비별 평균');
  expect(dock().querySelector('[role="tab"][data-tab-panel-id="motion-distribution"]')?.textContent).toBe('구간 분포');
  expect(dock().querySelector('[role="tab"][data-tab-panel-id="motion-equipment"]')?.textContent).toBe('설비 목록');
  expect(within(dock().querySelector<HTMLElement>('[data-dock-panel="motion-breakdown"]')!).getByText('설비별 평균')).toBeTruthy();
  expect(within(dock().querySelector<HTMLElement>('[data-dock-panel="motion-distribution"]')!).getByRole('region', { name: '구간 분포' })).toBeTruthy();
});

it.each([
  ['2026-09-20', '2026-09-20', '09-20/09-20', '09-20'],
  ['2026-09-19', '2026-09-22', '09-19/09-22', '09-19 → 09-22'],
  ['2025-12-30', '2026-01-02', '12-30/01-02', '2025-12-30 → 2026-01-02'],
])('M04 shows %s → %s as «%s» in the mounted trend controls and clears the address range', async (from, to, rangeParam, label) => {
  const crossYear = from.slice(0, 4) !== to.slice(0, 4);
  const rangeData: HwTimeMotionDays = {
    ...data,
    days: [
      { date: from, equipment: [{ equipmentId, count: 1, sumSeconds: 2 }], binCounts: [1, 0] },
      ...(from === to ? [] : [{ date: to, equipment: [{ equipmentId: otherId, count: 2, sumSeconds: 8 }], binCounts: [0, 2] }]),
    ],
  };
  function CrossYearControls() {
    const { setGlobal, setPage } = usePlatform();
    return <>
      <button onClick={() => setGlobal({ from: '2025-12-30T00:00:00', to: '2026-01-03T00:00:00' })}>Apply cross-year period</button>
      <button onClick={() => setPage({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', trendRange: rangeParam })}>Apply range</button>
    </>;
  }
  await renderOverview(crossYear ? moduleStep : `${moduleStep}&trendRange=${rangeParam}`, request => {
    const matchesPeriod = !crossYear || (request.context.from === '2025-12-30T00:00:00' && request.context.to === '2026-01-03T00:00:00');
    if (!matchesPeriod) return respond(request);
    const response = answer(request);
    if (request.endpoint === 'hwTime.motionDays') return { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: rangeData };
    if (request.endpoint === 'hwTime.runs') {
      const runs = response.data as HwTimeRuns;
      const base = runs.daily[0]!;
      const dates = from === to ? [from] : [from, to];
      return { ...response, data: { ...runs, daily: dates.map((date, i) => ({ ...base, id: `r-${i}`, at: `${date}T00:00:00` })) } };
    }
    return respond(request);
  }, crossYear ? { children: <CrossYearControls /> } : undefined);
  if (crossYear) {
    fireEvent.click(screen.getByRole('button', { name: 'Apply cross-year period' }));
    await waitFor(() => expect(new URLSearchParams(location.search).get('from')).toBe('2025-12-30T00:00:00'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));
    await waitFor(() => expect(new URLSearchParams(location.search).get('trendRange')).toBe(rangeParam));
  }
  await panel('motion-equipment').findByRole('table');
  expect(await trend().findByText(label, { selector: '[data-motion-range]' })).toBeTruthy();
  const clear = trend().getByRole('button', { name: '구간 지우기' });
  expect(clear.hasAttribute('disabled')).toBe(false);
  fireEvent.click(clear);
  await waitFor(() => expect(new URLSearchParams(location.search).has('trendRange')).toBe(false));
  expect(trend().getByText('전체 기간', { selector: '[data-motion-range]' })).toBeTruthy();
  expect(trend().getByRole('button', { name: '구간 지우기' }).hasAttribute('disabled')).toBe(true);
});

it('M04 shows «전체 기간» and disables clear without a range or a Brush, and enables it for a Brush alone without resolved dates', async () => {
  await renderOverview(moduleStep, respond);
  await panel('motion-equipment').findByRole('table');
  expect(trend().getByText('전체 기간', { selector: '[data-motion-range]' })).toBeTruthy();
  expect(trend().getByRole('button', { name: '구간 지우기' }).hasAttribute('disabled')).toBe(true);

  cleanup();
  await renderOverview(moduleStep + '&trendRange=09-19/09-20', request => {
    const response = answer(request);
    if (request.endpoint === 'hwTime.runs') return { ...response, data: { ...(response.data as HwTimeRuns), daily: [] } };
    return respond(request);
  });
  await waitFor(() => expect(screen.getByTestId('hw-overview-trend')).toBeTruthy());
  const clear = trend().getByRole('button', { name: '구간 지우기' });
  expect(trend().getByText('전체 기간', { selector: '[data-motion-range]' })).toBeTruthy();
  expect(clear.hasAttribute('disabled')).toBe(false);
  fireEvent.click(clear);
  await waitFor(() => expect(new URLSearchParams(location.search).has('trendRange')).toBe(false));
  expect(trend().getByRole('button', { name: '구간 지우기' }).hasAttribute('disabled')).toBe(true);
});

it('M05 reports linked, detached and relinked as a pressed toggle, writes the address flag each way and keeps the same button', async () => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', respond);
  const button = trend().getByRole('button', { name: '구간 분포 연결됨' });
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(new URLSearchParams(location.search).has('distributionLink')).toBe(false);

  fireEvent.click(button);
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(button.textContent).toBe('구간 분포 연결 해제됨');
  expect(new URLSearchParams(location.search).get('distributionLink')).toBe('detached');
  await waitFor(() => expect(panel('motion-distribution').getByText(/^선택 미적용/)).toBeTruthy());

  fireEvent.click(button);
  expect(trend().getByRole('button', { name: '구간 분포 연결됨' })).toBe(button);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(new URLSearchParams(location.search).has('distributionLink')).toBe(false);
  await waitFor(() => expect(panel('motion-distribution').queryByText(/^선택 미적용/)).toBeNull());
});

it.each([
  ['ko', '구간 분포 연결 해제됨'],
  ['en', 'Range distribution unlinked'],
])('M05 names the mounted toggle after the distribution in %s', async (lang, label) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  await renderOverview(moduleStep + '&distributionLink=detached', respond);
  const button = trend().getByRole('button', { name: label });
  expect(button.getAttribute('aria-pressed')).toBe('false');
});

it('M07 isolates a failed trend: the answers show the failure and no rows, and a retry from an answer restores the range counts', async () => {
  let retry = false;
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => {
    if (request.endpoint !== 'hwTime.runs' || retry) return respond(request);
    return { ...respond(request), outcome: 'error', data: null, recovery: { retryable: true } };
  });
  const retries = ['motion-breakdown', 'motion-distribution', 'motion-equipment'].map(id =>
    within(panel(id).getByRole('alert')).getByRole('button', { name: '다시 시도' }));
  expect(screen.queryByRole('table', { name: '설비 목록' })).toBeNull();
  expect(screen.queryByTestId('hw-motion-distribution')).toBeNull();
  await summary().findByText(/회차 수를 불러올 수 없습니다/);
  expect(summary().queryByText(/\d회차/)).toBeNull();
  expect(within(screen.getByRole('region', { name: 'panel default-trend' })).getByText(/^선택 미적용/)).toBeTruthy();

  retry = true;
  const baseline = requests.length;
  fireEvent.click(retries[2]!);
  await summary().findByText(/5회차/);
  expect(within(await panel('motion-equipment').findByRole('table')).getByRole('cell', { name: '3.00' })).toBeTruthy();
  expect(requests.slice(baseline).map(request => request.endpoint)).toEqual(['hwTime.runs']);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('M07 keeps the settled range, count and rows while the trend is read again, then takes the new answer when the selected date disappears', async () => {
  let resolve!: (value: ApiResponse<unknown>) => void;
  const promise = new Promise<ApiResponse<unknown>>(done => { resolve = done; });
  let replace = false;
  let entered = false;
  function RefreshTrend() {
    const query = useMenuQuery(hwTimeOverview.runs, { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' });
    return <button onClick={query.refetch}>Refresh fixture trend</button>;
  }
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => {
    if (request.endpoint === 'hwTime.runs' && replace) {
      entered = true;
      return promise;
    }
    return respond(request);
  }, { children: <RefreshTrend /> });
  await summary().findByText(/5회차/);
  const table = await panel('motion-equipment').findByRole('table');
  const readRows = () => within(within(screen.getByRole('table', { name: '설비 목록' })).getAllByRole('rowgroup')[1]!).getAllByRole('row')
    .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
  const rangeLabel = () => screen.getByTestId('hw-overview-trend').querySelector('[data-motion-range]')?.textContent;
  const distBins = () => chart('hw-motion-distribution').bins.map((bin: { count: number }) => bin.count);
  const settledRangeRows = readRows();
  const settledRangeLabel = rangeLabel();
  expect(settledRangeLabel).toBe('09-20');
  expect(settledRangeRows).toEqual([
    [otherId, '3', '6.00', '+2.000'],
    [equipmentId, '2', '3.00', '+0.333'],
  ]);
  expect(distBins()).toEqual([0, 2]);

  replace = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fixture trend' }));
  await waitFor(() => expect(entered).toBe(true));
  // While the refreshed runs request is pending, keep the settled range label, count, table node, row values, and bins.
  expect(summary().getByText(/5회차/)).toBeTruthy();
  expect(rangeLabel()).toBe(settledRangeLabel);
  expect(screen.getByRole('table', { name: '설비 목록' })).toBe(table);
  expect(readRows()).toEqual(settledRangeRows);
  expect(distBins()).toEqual([0, 2]);

  const next = respond(requests.filter(request => request.endpoint === 'hwTime.runs').at(-1)!);
  // Remove the selected date (2026-09-20) so the settled result must visibly change from 5회차 to the full-period 9회차.
  const withoutSelectedDate = { ...next, data: { ...(next.data as HwTimeRuns), daily: (next.data as HwTimeRuns).daily.filter(row => !row.at.startsWith('2026-09-20')) } } as ApiResponse<unknown>;
  await act(async () => resolve(withoutSelectedDate));
  await summary().findByText(/9회차/);
  expect(rangeLabel()).toBe('전체 기간');
  expect(distBins()).toEqual([1, 2]);
  expect(readRows()).toEqual([
    [otherId, '6', '4.00', '0.000'],
    [equipmentId, '3', '2.67', '0.000'],
  ]);
});

it('M08 keeps the histogram ceiling on the full period, with bounds only when the server has them', async () => {
  let bounds: HwTimeMotionDays['bounds'] = { lower: null, upper: null };
  // The full-period bin counts exceed anything the selected days hold, so the ceiling can only come from the full period.
  const full = { ...data, bins: [{ start: 2, end: 3, count: 7 }, { start: 3, end: 4, count: 2 }] };
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => request.endpoint === 'hwTime.motionDays'
    ? { ...respond(request), data: { ...full, bounds } } : respond(request));
  await panel('motion-equipment').findByRole('table');
  const read = () => chart('hw-motion-distribution');
  expect(read().bins.map((bin: { count: number }) => bin.count)).toEqual([0, 2]);
  expect(read().yMax).toBe(7);
  expect(read().referenceLines).toEqual([]);
  expect(read().xUnit).toBe('초');
  bounds = { lower: 2.5, upper: 3.5 };
  cleanup();
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => request.endpoint === 'hwTime.motionDays'
    ? { ...respond(request), data: { ...full, bounds } } : respond(request));
  await panel('motion-equipment').findByRole('table');
  expect(read().referenceLines).toEqual([
    { id: 'htm-lower', value: 2.5, label: 'HTM 하한 2.5 초', tone: 'warning' },
    { id: 'htm-upper', value: 3.5, label: 'HTM 상한 3.5 초', tone: 'danger' },
  ]);
});

it('M08 draws horizontal mean bars at a 28px row pitch', async () => {
  await renderOverview(moduleStep, respond);
  await panel('motion-equipment').findByRole('table');
  await panel('motion-breakdown').findByTestId('hw-motion-breakdown', {}, { timeout: 5000 });
  const frame = chart('hw-motion-breakdown');
  expect(frame.series[0].points).toEqual([[otherId, 4], [equipmentId, 8 / 3]]);
  expect(frame.rowPitch).toBe(28);
});

it('M10 lists means in descending order with signed deltas, marks the current row and reorders when the range changes', async () => {
  const reorderData: HwTimeMotionDays = {
    bounds: { lower: null, upper: null },
    bins: [{ start: 2, end: 3, count: 1 }, { start: 3, end: 4, count: 2 }],
    days: [
      { date: '2026-09-19', equipment: [{ equipmentId, count: 1, sumSeconds: 8 }, { equipmentId: otherId, count: 2, sumSeconds: 4 }], binCounts: [1, 0] },
      { date: '2026-09-20', equipment: [{ equipmentId, count: 2, sumSeconds: 6 }, { equipmentId: otherId, count: 3, sumSeconds: 18 }], binCounts: [0, 2] },
    ],
  };
  function RangeSwitch() {
    const { setPage } = usePlatform();
    return <button onClick={() => setPage({ trendRange: '09-19/09-19' })}>Select 09-19</button>;
  }
  await renderOverview(moduleStep + '&trendRange=09-20/09-20&focus=' + equipmentId, request => {
    if (request.endpoint === 'hwTime.motionDays') return { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: reorderData };
    return respond(request);
  }, { showDetail: true, children: <RangeSwitch /> });
  const tableEl = await screen.findByRole('table', { name: '설비 목록' });
  const table = within(tableEl);
  await table.findByRole('row', { name: /PHOTO0105/ });

  expect(table.getByRole('columnheader', { name: /평균/ }).getAttribute('aria-sort')).toBe('descending');
  const readRows = () => within(table.getAllByRole('rowgroup')[1]!).getAllByRole('row')
    .map(row => [row.getAttribute('aria-current'), ...within(row).getAllByRole('cell').map(cell => cell.textContent)]);
  expect(readRows()).toEqual([
    [null, otherId, '3', '6.00', '+1.600'],
    ['true', equipmentId, '2', '3.00', '-1.667'],
  ]);
  expect(within(within(table.getAllByRole('rowgroup')[1]!).getAllByRole('row')[1]!).getByRole('button', { name: 'PHOTO0103 상세 열기' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Select 09-19' }));
  await waitFor(() => expect(readRows().map(row => row[1])).toEqual([equipmentId, otherId]));
  expect(readRows()).toEqual([
    ['true', equipmentId, '1', '8.00', '+3.333'],
    [null, otherId, '2', '2.00', '-2.400'],
  ]);
});
