// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answer, fixtureMatrix, renderOverview, requests, reveals, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const equipment = 'PHOTO0103';
const type = '&moduleType=PM';
const motion = `${type}&drillMotion=Chuck`;
const module = `${motion}&drillModule=PM1`;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  requests.length = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const address = () => Object.fromEntries(['moduleType', 'drillMotion', 'drillModule', 'motionEquipment', 'tableView', 'trend', 'trendRange']
  .flatMap(key => { const values = new URLSearchParams(location.search).getAll(key); return values.length ? [[key, values.join(',')]] : []; }));
const labels = (chart = 'hw-current') => JSON.parse(screen.getByTestId(chart).textContent!).actions as string[];
const runs = () => screen.queryByRole('region', { name: '회차 원본' });
async function choose(id: 'module' | 'runs', chart = 'hw-current') {
  fireEvent.click(screen.getByRole('button', { name: `point action ${chart} ${id}` }));
  await settle();
}
async function back() {
  await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 60)); });
}

it('names both next screens first, and only for a point with a Module', async () => {
  await renderOverview();
  expect(labels()).not.toContain('모듈 상세');
  cleanup();
  await renderOverview(type);
  expect(labels()).toEqual(['모듈 상세', '회차 원본', 'Chuck로 내려가기', 'HTM 추세 열기', '다른 설비와 비교']);
  cleanup();
  // At the Module choice «모듈 상세» is the step down itself.
  await renderOverview(motion);
  expect(labels()).toEqual(['모듈 상세', '회차 원본', 'HTM 추세 열기', '다른 설비와 비교']);
});

it('leaves out «모듈 상세» on the Module screen it would open', async () => {
  await renderOverview(module);
  expect(labels()).not.toContain('모듈 상세');
  expect(labels()).toContain('회차 원본');
});

it('offers no next screen for a point without a value', async () => {
  await renderOverview(type, request => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.matrix') return response;
    const matrix = fixtureMatrix((request.params as { moduleType: string }).moduleType);
    for (const cell of matrix.cells) if (cell.motions.Chuck) cell.motions.Chuck.value = null;
    return { ...response, data: matrix };
  });
  expect(labels()).not.toContain('모듈 상세');
  expect(labels()).not.toContain('회차 원본');
});

it.each([['type', type], ['motion', motion]])('opens the Module screen of the point from the %s step with its equipment, one Back away', async (_step, search) => {
  await renderOverview(search);
  const before = address();
  await choose('module');
  expect(address()).toEqual({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', motionEquipment: equipment });
  expect(runs()).toBeNull();
  await back();
  expect(address()).toEqual(before);
});

it.each([['type', type], ['motion', motion], ['module', module]])('opens the source runs of the point from the %s step, one Back away', async (_step, search) => {
  await renderOverview(search);
  const before = address();
  await choose('runs');
  expect(address()).toEqual({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', motionEquipment: equipment, tableView: 'runs' });
  await waitFor(() => expect(runs()).not.toBeNull());
  expect(requests.filter(request => request.endpoint === 'hwTime.runRows').at(-1)?.params)
    .toMatchObject({ moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck', motionEquipment: [equipment] });
  // The table comes to the front with the focus, wherever the point was.
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('run-source');
  expect(reveals).toHaveBeenLastCalledWith('run-source', { focus: true });
  await back();
  expect(address()).toEqual(before);
  expect(runs()).toBeNull();
});

it('reads the runs of the point, not of the trend that was open', async () => {
  await renderOverview(`${module}&trend=PM2/Chuck&trendRange=09-19/09-19`);
  await choose('runs');
  expect(address()).toEqual({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', motionEquipment: equipment, tableView: 'runs' });
  expect(screen.getByRole('region', { name: '분석 선택 요약' }).textContent).toContain('추세 대상이 바뀌어');
});

it('keeps the range of the same Module and Motion', async () => {
  await renderOverview(`${module}&trendRange=09-19/09-19`);
  await choose('runs');
  expect(address()).toMatchObject({ trendRange: '09-19/09-19', tableView: 'runs' });
});

it('follows a move to another Module and ends with a step up', async () => {
  await renderOverview(`${module}&tableView=runs`);
  await waitFor(() => expect(runs()).not.toBeNull());
  fireEvent.click(within(screen.getByRole('tree')).getByText('PM2', { exact: true }));
  await settle();
  expect(address()).toMatchObject({ drillModule: 'PM2', tableView: 'runs' });
  expect(runs()).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  expect(address()).toEqual({ moduleType: 'PM', drillMotion: 'Chuck' });
  await back();
  expect(address()).toMatchObject({ drillModule: 'PM2', tableView: 'runs' });
  expect(runs()).not.toBeNull();
});

it('asks before it reads another table view than the one it knows', async () => {
  await renderOverview(`${module}&tableView=other`, undefined, { waitForData: false });
  expect(await screen.findByRole('button', { name: '초기화' })).toBeTruthy();
  expect(screen.queryByTestId('hw-current')).toBeNull();
});
