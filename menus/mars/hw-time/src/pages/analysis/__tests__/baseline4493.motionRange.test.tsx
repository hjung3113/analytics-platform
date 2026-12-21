// @vitest-environment jsdom
// Baseline of `main` for #4493 rows M02, M04, M05, M07, M08, M10. Tests only: each asserts what the menu renders today.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useMenuQuery } from '@ap/kernel';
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
type LayoutNode = { dir?: string; sizes?: number[]; panels?: string[]; children?: LayoutNode[] };
function layout() {
  return JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!) as {
    ids: string[]; primary: string; preset: { layout: LayoutNode & { children: LayoutNode[] } };
  };
}
const chart = (id: string) => JSON.parse(screen.getByTestId(id).textContent!);

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

// Loaded after test-support so the components see its canvas-less chart harness.
const { MotionDistributionLinkControl, MotionRangeControl } = await import('../MotionRangePanels');
const { createMotionRangeSelection } = await import('../motionRangeSelection');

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

it('M02 keeps the mean-by-equipment answer primary, the 20/25/23/32 column widths and a 60/40 row share with the trend alone below', async () => {
  await renderOverview(moduleStep, respond);
  await panel('motion-equipment').findByRole('table');
  const config = layout();
  expect(config.primary).toBe('motion-breakdown');
  expect(config.ids).toEqual(['tree', 'previous', 'current', 'motion-breakdown', 'motion-distribution', 'motion-equipment', 'default-trend']);
  expect(config.preset.layout.sizes).toEqual([60, 40]);
  const top = config.preset.layout.children[0]!;
  expect(top).toMatchObject({ dir: 'row', sizes: [20, 25, 23, 32] });
  expect((top.children ?? []).map(group => group.panels)).toEqual([
    ['tree', 'previous'], ['motion-breakdown', 'current'], ['motion-distribution'], ['motion-equipment'],
  ]);
  expect(config.preset.layout.children[1]).toEqual({ type: 'group', panels: ['default-trend'] });
});

it('M02 declares the minimum widths and titles of the three linked answers', async () => {
  await renderOverview(moduleStep, respond);
  await panel('motion-equipment').findByRole('table');
  const titles = JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!).titles;
  expect(titles).toMatchObject({ 'motion-breakdown': '설비별 평균', 'motion-distribution': '구간 분포', 'motion-equipment': '설비 목록' });
  expect(panel('motion-breakdown').getByText('설비별 평균')).toBeTruthy();
  expect(panel('motion-distribution').getByRole('region', { name: '구간 분포' })).toBeTruthy();
});

it.each([
  ['2026-09-20', '2026-09-20', '09-20'],
  ['2026-09-19', '2026-09-22', '09-19 → 09-22'],
  ['2025-12-30', '2026-01-02', '2025-12-30 → 2026-01-02'],
])('M04 shows %s → %s as «%s» and enables the clear button', async (from, to, label) => {
  const store = createMotionRangeSelection();
  store.setLocal({ from, to });
  const clearBrush = vi.fn();
  render(<I18nProvider><MotionRangeControl link={{ store, brush: { from, to }, clearBrush, distributionLinked: true, toggleDistributionLink: () => {}, trendDates: { kind: 'none' } }} /></I18nProvider>);
  expect(screen.getByText(label, { selector: '[data-motion-range]' })).toBeTruthy();
  const clear = screen.getByRole('button', { name: '구간 지우기' });
  expect(clear.hasAttribute('disabled')).toBe(false);
  fireEvent.click(clear);
  expect(clearBrush).toHaveBeenCalledOnce();
  expect(screen.getByText('전체 기간', { selector: '[data-motion-range]' })).toBeTruthy();
  expect(clear.hasAttribute('disabled')).toBe(false);
});

it('M04 shows «전체 기간» and disables clear without a range or a Brush, and enables it for a Brush alone', async () => {
  const store = createMotionRangeSelection();
  const link = { store, brush: null as { from: string; to: string } | null, clearBrush: () => {}, distributionLinked: true, toggleDistributionLink: () => {}, trendDates: { kind: 'none' as const } };
  const view = render(<I18nProvider><MotionRangeControl link={link} /></I18nProvider>);
  expect(screen.getByText('전체 기간', { selector: '[data-motion-range]' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '구간 지우기' }).hasAttribute('disabled')).toBe(true);
  view.rerender(<I18nProvider><MotionRangeControl link={{ ...link, brush: { from: '2026-09-19', to: '2026-09-20' }, trendDates: { kind: 'pending' } }} /></I18nProvider>);
  expect(screen.getByRole('button', { name: '구간 지우기' }).hasAttribute('disabled')).toBe(false);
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
  const id = JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!).ids;
  expect(id.filter((value: string) => value.startsWith('motion-'))).toEqual(['motion-breakdown', 'motion-distribution', 'motion-equipment']);
});

it('M05 names the toggle after the distribution in both languages', () => {
  const run = (lang: string) => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', lang);
    vi.stubGlobal('localStorage', storage);
    render(<I18nProvider><MotionDistributionLinkControl link={{ store: createMotionRangeSelection(), brush: null, clearBrush: () => {}, distributionLinked: false, toggleDistributionLink: () => {}, trendDates: { kind: 'none' } }} /></I18nProvider>);
    const button = screen.getByRole('button');
    const text = button.textContent!;
    cleanup();
    return { text, pressed: button.getAttribute('aria-pressed') };
  };
  expect(run('ko')).toEqual({ text: '구간 분포 연결 해제됨', pressed: 'false' });
  expect(run('en')).toEqual({ text: 'Range distribution unlinked', pressed: 'false' });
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

it('M07 keeps the settled range, count and rows while the trend is read again, then takes the new answer', async () => {
  let resolve!: (value: ApiResponse<unknown>) => void;
  const promise = new Promise<ApiResponse<unknown>>(done => { resolve = done; });
  let replace = false;
  function RefreshTrend() {
    const query = useMenuQuery(hwTimeOverview.runs, { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' });
    return <button onClick={query.refetch}>Refresh fixture trend</button>;
  }
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request =>
    request.endpoint === 'hwTime.runs' && replace ? promise : respond(request), { children: <RefreshTrend /> });
  await summary().findByText(/5회차/);
  const table = await panel('motion-equipment').findByRole('table');

  replace = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fixture trend' }));
  expect(summary().getByText(/5회차/)).toBeTruthy();
  expect(screen.getByRole('table', { name: '설비 목록' })).toBe(table);
  expect(screen.getByTestId('hw-motion-distribution')).toBeTruthy();

  const next = respond(requests.filter(request => request.endpoint === 'hwTime.runs').at(-1)!);
  const narrowed = { ...next, data: { ...(next.data as HwTimeRuns), daily: (next.data as HwTimeRuns).daily.filter(row => row.at.startsWith('2026-09-20')) } } as ApiResponse<unknown>;
  await act(async () => resolve(narrowed));
  await panel('motion-equipment').findByRole('cell', { name: '3.00' });
  expect(screen.getByRole('table', { name: '설비 목록' })).toBeTruthy();
  expect(summary().getByText(/5회차/)).toBeTruthy();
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
    { id: 'htm-lower', value: 2.5, label: 'HTM 하한 2.5s', tone: 'warning' },
    { id: 'htm-upper', value: 3.5, label: 'HTM 상한 3.5s', tone: 'danger' },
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

it('M10 lists means in descending order with signed deltas against the full period and marks the current row', async () => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20&focus=' + equipmentId, respond, { showDetail: true });
  const table = within(screen.getByRole('table', { name: '설비 목록' }));
  await table.findByRole('row', { name: /PHOTO0105/ });
  expect(table.getByRole('columnheader', { name: /평균/ }).getAttribute('aria-sort')).toBe('descending');
  const rows = within(table.getAllByRole('rowgroup')[1]!).getAllByRole('row');
  expect(rows.map(row => [row.getAttribute('aria-current'), ...within(row).getAllByRole('cell').map(cell => cell.textContent)])).toEqual([
    [null, otherId, '3', '6.00', '+2.000'],
    ['true', equipmentId, '2', '3.00', '+0.333'],
  ]);
  expect(rows[1]!.getAttribute('aria-current')).toBe('true');
  expect(rows[0]!.getAttribute('aria-current')).toBeNull();
  expect(within(rows[1]!).getByRole('button', { name: 'PHOTO0103 상세 열기' })).toBeTruthy();
});
