// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import type { HwTimeMotionDays, HwTimeRuns } from '../../../endpoints';
import { answerDeclarations } from '../../../panels';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const chartId = 'hw-overview-runs-trend';
const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 10 }, { start: 3, end: 4, count: 20 }],
  days: [
    { date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 10, sumSeconds: 20 }], binCounts: [10, 0] },
    { date: '2026-09-20', equipment: [{ equipmentId: 'PHOTO0103', count: 20, sumSeconds: 60 }], binCounts: [0, 20] },
  ],
};
function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.motionDays') return { ...response, outcome: 'ok' as const, data: days };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const panel = (id: string) => within(screen.getByRole('region', { name: `panel ${id}` }));
const counts = () => JSON.parse(panel('motion-distribution').getByTestId('hw-motion-distribution').textContent!).bins.map((bin: { count: number }) => bin.count);
const equipmentCount = () => panel('motion-equipment').getByRole('cell', { name: /^(10|20|30)$/ }).textContent;

it('feeds a range dragged on the trend to every answer through its declared input', async () => {
  await renderOverview(step, respond, { realChart: chartId });
  expect([counts(), equipmentCount()]).toEqual([[10, 20], '30']);
  const whole = panel('motion-breakdown').getByTestId('hw-motion-breakdown').textContent;
  const start = await screen.findByRole('slider', { name: '구간 시작' });
  fireEvent.keyDown(start, { key: 'ArrowRight' });
  fireEvent.keyUp(start, { key: 'ArrowRight' });
  await waitFor(() => expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-20'));
  await settle();
  expect([counts(), equipmentCount()]).toEqual([[0, 20], '20']);
  expect(panel('motion-breakdown').getByTestId('hw-motion-breakdown').textContent).not.toBe(whole);
});

const values = { PM1: 3, PM2: 4 };
const tableRow = { id: 'PHOTO0103', equipmentId: 'PHOTO0103', values, total: 7 };
function respondWithTable(request: MenuQuery) {
  const response = respond(request);
  if (request.endpoint === 'hwTime.tableRows') return { ...response, data: { rows: [{ ...tableRow, ...values }], total: 1 } };
  if (request.endpoint !== 'hwTime.levelRows') return response;
  const series = Object.keys(values).map(id => ({ id, name: id, color: 'chart-blue' }));
  return { ...response, data: { level: 0, series, rows: [tableRow], totals: { values, total: 7 }, limits: { maxRows: 120 } } };
}
const param = (key: string) => new URLSearchParams(location.search).get(key);
const cellAction = () => panel('table').findByRole('button', { name: 'PM2 들어가기' });

// A new column is a new cell component to React: every cell of the table is rebuilt, and the focus or the selected text in it is lost.
it('keeps the raw table cells over a pick, a move and a clear, and a cell action starts from the range chosen last', async () => {
  await renderOverview(`${step}&pins=table`, respondWithTable, { realChart: chartId });
  const action = await cellAction();
  const settled = async (range: string | null) => {
    await waitFor(() => expect(param('trendRange')).toBe(range));
    await settle();
    expect(await cellAction()).toBe(action);
  };
  const press = async (key: string) => {
    const grip = await screen.findByRole('slider', { name: '구간 시작' });
    fireEvent.keyDown(grip, { key });
    fireEvent.keyUp(grip, { key });
  };
  await press('ArrowRight');
  await settled('09-20/09-20');
  await press('ArrowLeft');
  await settled('09-19/09-20');
  fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
  await settled(null);
  await press('ArrowRight');
  await settled('09-20/09-20');
  // The range belongs to PM1: going on to PM2 drops the range and says so, which only a range read at the click can do.
  fireEvent.click(action);
  expect(await screen.findByText('추세 대상이 바뀌어 기존 선택 구간을 지웠습니다.')).toBeTruthy();
  expect([param('drillModule'), param('drillMotion'), param('trendRange')]).toEqual(['PM2', 'Chuck', null]);
});

it('starts a raw table cell action from the Motion chosen after the cell was drawn', async () => {
  await renderOverview('&moduleType=PM&pins=table', respondWithTable);
  const action = await cellAction();
  fireEvent.click(within(screen.getByRole('tree')).getByText('Chuck', { exact: true }));
  await waitFor(() => expect(param('drillMotion')).toBe('Chuck'));
  await settle();
  expect(await cellAction()).toBe(action);
  fireEvent.click(action);
  await waitFor(() => expect([param('drillModule'), param('drillMotion')]).toEqual(['PM2', 'Chuck']));
});

it('offers no answer in «패널 추가»', async () => {
  await renderOverview(step, respond, { realChart: chartId });
  const options = within(await openPanelPicker()).getAllByRole('option').map(option => option.getAttribute('aria-label') ?? option.textContent ?? '');
  expect(options.some(name => name.startsWith('원본 표'))).toBe(true);
  for (const { title } of Object.values(answerDeclarations)) expect(options.filter(name => name.startsWith(title.ko))).toEqual([]);
});
