// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answer, renderOverview } from './test-support';
import { memoryStorage } from '@ap/kernel/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import type { HwTimeMotionDays } from '../../endpoints';

const moduleStep = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const pins = '&pins=distribution&pins=table';
const equipmentId = 'PHOTO0103';
const data: HwTimeMotionDays = {
  bounds: { lower: null, upper: null },
  bins: [{ start: 2, end: 3, count: 1 }, { start: 3, end: 4, count: 2 }],
  days: [
    { date: '2026-09-19', equipment: [{ equipmentId, count: 1, sumSeconds: 2 }], binCounts: [1, 0] },
    { date: '2026-09-20', equipment: [{ equipmentId, count: 2, sumSeconds: 6 }], binCounts: [0, 2] },
  ],
};
function respond(request: MenuQuery): ApiResponse<unknown> {
  const response = answer(request);
  if (request.endpoint === 'hwTime.distribution') return { ...response, data: { bins: [], bounds: data.bounds, total: 0, equipment: 0 } };
  if (request.endpoint === 'hwTime.motionDays') return { ...answer({ ...request, endpoint: 'hwTime.runs' }), data };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as import('../../endpoints').HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}

function layout() {
  return JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!) as {
    ids: string[];
    persistKey: string;
    preset: { layout: unknown };
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('starts outside the linked layout on a first visit', async () => {
  await renderOverview('', respond);
  expect(layout().ids).toEqual(['tree', 'current']);
  expect(layout().persistKey).toBe('hw-time-v2');
});

it.each(['step 1 drill', 'step 4 deep link'])('%s declares the accepted arrangement under the existing key', async entry => {
  await renderOverview(entry === 'step 4 deep link' ? moduleStep + pins : pins, respond);
  if (entry !== 'step 4 deep link') {
    const tree = within(screen.getByRole('tree', { name: '계층' }));
    for (const name of ['PM', 'Chuck', 'PM1']) fireEvent.click(await tree.findByText(name, { exact: true }));
  }
  await waitFor(() => {
    const config = layout();
    expect(config.persistKey).toBe('hw-time-v2');
    expect(config.ids).not.toContain('distribution');
    expect(config.preset.layout).toMatchObject({ dir: 'column', children: [
      { dir: 'row', children: [
        { panels: ['tree', 'previous'] },
        { panels: ['motion-breakdown', 'current'] },
        { panels: ['motion-distribution', 'table'] },
        { panels: ['motion-equipment'] },
      ] },
      { panels: ['default-trend'] },
    ] });
  });
  const title = await screen.findByRole('radio', { name: '겹쳐 보기' });
  expect(title.getAttribute('aria-checked')).toBe('true');
});

it('feeds restored Brush dates into the answers, keeps them in split and clears the URL with the header', async () => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', respond);
  const list = within(await within(screen.getByRole('region', { name: 'panel motion-equipment' })).findByRole('table'));
  expect(await list.findByText('3.00')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '나눠 보기' }));
  expect(list.getByText('3.00')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
  expect(new URLSearchParams(location.search).has('trendRange')).toBe(false);
  expect(await list.findByText('2.67')).toBeTruthy();
});

it.each(['error', 'too_large'] as const)('keeps the workspace and trend in place for an answer query with outcome %s', async outcome => {
  await renderOverview(moduleStep, request => request.endpoint === 'hwTime.motionDays'
    ? { ...respond(request), data: null, outcome } : respond(request));
  expect(screen.getByRole('tree', { name: '계층' })).toBeTruthy();
  expect(screen.getByTestId('hw-overview-trend')).toBeTruthy();
  expect(screen.queryByRole('table', { name: '설비 목록' })).toBeNull();
  for (const id of ['motion-breakdown', 'motion-distribution', 'motion-equipment']) {
    expect(within(screen.getByRole('region', { name: `panel ${id}` })).getByRole(outcome === 'error' ? 'alert' : 'status')).toBeTruthy();
  }
});


it('keeps the existing tree, trend and tabs while only the three answers await data', async () => {
  let complete: (() => void) | undefined;
  await renderOverview(moduleStep + pins, request => request.endpoint === 'hwTime.motionDays'
    ? new Promise(resolve => { complete = () => resolve(respond(request)); })
    : respond(request));
  const tree = screen.getByRole('tree', { name: '계층' });
  const trend = screen.getByTestId('hw-overview-trend');
  const tablist = screen.getByRole('tablist', { name: 'workspace test tabs' });
  const answers = ['motion-breakdown', 'motion-distribution', 'motion-equipment'].map(id =>
    screen.getByRole('region', { name: `panel ${id}` }));
  for (const panel of answers) expect(within(panel).getByRole('status')).toBeTruthy();
  expect(document.querySelectorAll('[data-motion-population]')).toHaveLength(0);

  await act(async () => complete?.());
  await within(answers[2]!).findByRole('table');
  expect(screen.getByRole('tree', { name: '계층' })).toBe(tree);
  expect(screen.getByTestId('hw-overview-trend')).toBe(trend);
  expect(screen.getByRole('tablist', { name: 'workspace test tabs' })).toBe(tablist);
  expect(document.querySelectorAll('[data-motion-population]')).toHaveLength(3);
});
