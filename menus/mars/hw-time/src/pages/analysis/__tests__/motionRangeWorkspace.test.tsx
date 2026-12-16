// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { answer, renderOverview } from '../test-support';
import { useMenuQuery, usePlatform } from '@ap/kernel';
import { hwTimeOverview } from '../../../endpoints';
import { memoryStorage } from '@ap/kernel/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import type { HwTimeMotionDays } from '../../../endpoints';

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
  const runs = response.data as import('../../../endpoints').HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}

function layout() {
  return JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!) as {
    ids: string[];
    persistKey: string;
    placement: Record<string, unknown>;
    preset: { layout: unknown };
  };
}

beforeAll(() => { HTMLElement.prototype.scrollIntoView ??= vi.fn(); });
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
    expect(config.ids).toContain('table');
    expect(config.placement.table).toEqual({ row: 'table-pair' });
    expect(config.preset.layout).toMatchObject({ dir: 'column', children: [
      { dir: 'row', sizes: [20, 25, 23, 32], children: [
        { panels: ['tree', 'previous'] },
        { panels: ['motion-breakdown', 'current'] },
        { panels: ['motion-distribution'] },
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

it.each([
  ['ko', 'PHOTO0103 상세 열기', '합성 데이터 · 조회 기간 전체'],
  ['en', 'Open PHOTO0103 details', 'Synthetic data · full query period'],
] as const)('labels equipment detail as full query period with a selected range in %s', async (lang, trigger, subtitle) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => {
    if (request.endpoint !== 'hwTime.levelRows') return respond(request);
    return { ...answer(request), data: {
      level: 0, series: [{ id: 'PM1', name: 'PM1', color: 'chart-1' }],
      rows: [{ id: equipmentId, equipmentId, values: { PM1: 12.34 }, total: 12.34 }],
      totals: { values: { PM1: 12.34 }, total: 12.34 }, limits: { maxRows: 120 },
    } };
  }, { showDetail: true });
  const list = within(screen.getByRole('region', { name: 'panel motion-equipment' }));
  expect(await list.findByText('3.00')).toBeTruthy();
  fireEvent.click(await list.findByRole('button', { name: trigger }));

  const drawer = within(await screen.findByRole('dialog', { name: /PHOTO0103/ }));
  expect(await drawer.findByText(/^12\.34 /)).toBeTruthy();
  expect(drawer.getByText(subtitle)).toBeTruthy();
});

it('keeps the row-detail subtitle when equipment detail has no data', async () => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20&focus=PHOTO0103', respond, { showDetail: true });
  const drawer = within(await screen.findByRole('dialog', { name: /PHOTO0103/ }));
  expect(await drawer.findByText('이 단계에 없는 행입니다.')).toBeTruthy();
  expect(drawer.getByText('행 상세 · 합성 데이터')).toBeTruthy();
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

it.each([
  ['', '전체 기간', 3],
  ['&trendRange=09-20/09-20', '선택 구간', 2],
] as const)('names the answer population in each panel for range %s', async (selection, label, runs) => {
  await renderOverview(moduleStep + selection, respond);
  const headers = [...document.querySelectorAll('[data-motion-population]')];
  expect(headers.map(header => header.textContent)).toEqual(
    Array<string>(3).fill(`${label}PM1 · Chuck · 설비 1대 · ${runs}건`),
  );
  for (const header of headers) expect(header.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
});

it.each(['Module time', 'one equipment', 'all equipment'])('tracks the distribution query basis when the trend uses %s', async setting => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', respond);
  const trend = within(screen.getByTestId('hw-overview-trend'));
  const distribution = within(screen.getByRole('region', { name: 'panel motion-distribution' }));
  const settingsTrigger = trend.getByRole('button', { name: '패널 표시 설정' });
  const basis = '조회 조건 · 동작 시간';
  const usesOwnConditions = setting !== 'all equipment';

  async function changeSettings(active: boolean) {
    fireEvent.click(settingsTrigger);
    const settings = within(screen.getByRole('dialog', { name: '패널 표시 설정' }));
    if (setting === 'Module time') {
      fireEvent.keyDown(settings.getByRole('combobox', { name: '값' }), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('option', { name: active ? 'Module 시간' : '고른 Motion 회차 시간' }));
    } else if (active) {
      fireEvent.click(settings.getByRole('button', { name: '필터 추가' }));
      fireEvent.click(await screen.findByRole('button', { name: '설비' }));
      const equipment = within(await screen.findByRole('dialog', { name: '설비' }));
      fireEvent.click(equipment.getByRole('checkbox', { name: equipmentId }));
      if (setting === 'all equipment') fireEvent.click(equipment.getByRole('checkbox', { name: 'PHOTO0105' }));
      fireEvent.click(equipment.getByRole('button', { name: '적용' }));
    } else {
      fireEvent.click(settings.getByRole('button', { name: '모두 지우기' }));
    }
    fireEvent.click(settingsTrigger);
  }

  function expectAnswer(panel: typeof distribution, linked: boolean, note: boolean, phase: string) {
    const label = linked ? '선택 구간' : '전체 기간';
    const population = panel.getByRole('group', { name: label });
    const count = `PM1 · Chuck · 설비 1대 · ${linked ? 2 : 3}건`;
    const caption = within(population).getByText(count);
    expect.soft(caption.getAttribute('title'), `${phase} tooltip`).toBe(note ? `${count}\n${basis}` : count);
    expect.soft(panel.queryByRole('group', { name: label, description: note ? basis : '' }) === population,
      `${phase} accessible description`).toBe(true);
  }

  expectAnswer(distribution, true, false, 'initially linked');
  await changeSettings(true);
  expectAnswer(distribution, true, usesOwnConditions, 'changed while linked');
  fireEvent.click(trend.getByRole('button', { name: '구간 분포 연결됨' }));
  expectAnswer(distribution, false, usesOwnConditions, 'just detached');
  expect(JSON.parse(distribution.getByTestId('hw-motion-distribution').textContent!).bins).toEqual(data.bins);
  const siblings = ['motion-breakdown', 'motion-equipment'].map(id => within(screen.getByRole('region', { name: `panel ${id}` })));
  for (const sibling of siblings) expectAnswer(sibling, true, usesOwnConditions, 'sibling after detachment');
  await changeSettings(false);
  expectAnswer(distribution, false, false, 'reset while detached');
  if (setting === 'Module time') {
    await changeSettings(true);
    expectAnswer(distribution, false, true, 'changed while detached');
    await changeSettings(false);
    expectAnswer(distribution, false, false, 'cleared while detached');
  }
});

it('preserves the linked trend view, value and panel filter across verdict and date changes', async () => {
  function Links() {
    const { setPage } = usePlatform();
    return <>
      <button onClick={() => setPage({ verdict: 'over' })}>Set verdict</button>
      <button onClick={() => setPage({ verdict: null })}>Clear verdict</button>
      <button onClick={() => setPage({ date: '2026-09-20' })}>Set date</button>
    </>;
  }

  await renderOverview(moduleStep, respond, { children: <Links /> });
  const trend = () => within(screen.getByTestId('hw-overview-trend'));
  const settingsTrigger = () => trend().getByRole('button', { name: '패널 표시 설정' });
  const openSettings = async () => {
    fireEvent.click(settingsTrigger());
    return within(await screen.findByRole('dialog', { name: '패널 표시 설정' }));
  };
  const split = () => trend().getByRole('radio', { name: '나눠 보기' });
  const settings = await openSettings();
  fireEvent.click(settings.getByRole('button', { name: '필터 추가' }));
  fireEvent.click(await screen.findByRole('button', { name: '설비' }));
  const equipment = within(await screen.findByRole('dialog', { name: '설비' }));
  fireEvent.click(equipment.getByRole('checkbox', { name: equipmentId }));
  fireEvent.click(equipment.getByRole('button', { name: '적용' }));
  fireEvent.keyDown(settings.getByRole('combobox', { name: '값' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'Module 시간' }));
  fireEvent.click(settingsTrigger());
  fireEvent.click(split());

  for (const [action, key, value] of [
    ['Set verdict', 'verdict', 'over'],
    ['Clear verdict', 'verdict', null],
    ['Set date', 'date', '2026-09-20'],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(new URLSearchParams(location.search).get(key)).toBe(value));
    expect.soft(split().getAttribute('aria-checked'), action).toBe('true');
    const current = await openSettings();
    expect.soft(current.getByRole('combobox', { name: '값' }).textContent, action).toBe('Module 시간');
    expect.soft(current.queryByRole('button', { name: `설비: ${equipmentId}` }), action).toBeTruthy();
    fireEvent.click(settingsTrigger());
  }
});

it.each(['겹쳐 보기', '나눠 보기'])('puts the view and settings before the date range in %s', async view => {
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', respond);
  const trend = within(screen.getByTestId('hw-overview-trend'));
  fireEvent.click(trend.getByRole('radio', { name: view }));
  const toggle = trend.getByRole('radio', { name: '나눠 보기' });
  const settings = trend.getByLabelText('패널 표시 설정');
  const range = screen.getByText('09-20', { selector: '[data-motion-range]' });
  const clear = trend.getByRole('button', { name: '구간 지우기' });
  expect(toggle.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(settings.compareDocumentPosition(range) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(range.compareDocumentPosition(clear) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  if (view === '나눠 보기') {
    const table = trend.getByRole('button', { name: '표로 보기' });
    expect(clear.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it('reports unreadable motionDays data in the answer panels and keeps the trend', async () => {
  await renderOverview(moduleStep, request => request.endpoint === 'hwTime.motionDays'
    ? { ...respond(request), data: { rows: [] } } : respond(request));
  expect(screen.getByTestId('hw-overview-trend')).toBeTruthy();
  for (const id of ['motion-breakdown', 'motion-distribution', 'motion-equipment']) {
    expect(within(screen.getByRole('region', { name: `panel ${id}` })).getByRole('alert')).toBeTruthy();
  }
});

const answerPanels = ['motion-breakdown', 'motion-distribution', 'motion-equipment'];
const populations = () => [...document.querySelectorAll('[data-motion-population]')].map(node => node.textContent);
async function expectPopulations(label: string, runs: number) {
  await waitFor(() => expect(populations()).toEqual(Array<string>(3).fill(`${label}PM1 · Chuck · 설비 1대 · ${runs}건`)));
}

it.each(['error', 'empty', 'no candidates'] as const)('uses motionDays when a shared Brush meets a trend with %s', async outcome => {
  let complete: (() => void) | undefined;
  let retry = false;
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request => {
    if (request.endpoint !== 'hwTime.runs' || retry) return respond(request);
    const runs = respond(request);
    const reply = outcome === 'no candidates'
      ? { ...runs, data: { ...runs.data as import('../../../endpoints').HwTimeRuns, daily: [] } }
      : { ...runs, outcome, data: null, ...(outcome === 'error' && { recovery: { retryable: true } }) };
    return new Promise(resolve => { complete = () => resolve(reply); });
  });
  for (const id of answerPanels) expect(within(screen.getByRole('region', { name: `panel ${id}` })).getByRole('status')).toBeTruthy();
  expect(populations()).toEqual([]);
  await act(async () => complete?.());
  await expectPopulations('전체 기간', 3);
  if (outcome === 'error') {
    retry = true;
    fireEvent.click(within(screen.getByRole('region', { name: 'panel default-trend' })).getByRole('button', { name: '다시 시도' }));
    await expectPopulations('선택 구간', 2);
  }
});

function RefreshTrend() {
  const query = useMenuQuery(hwTimeOverview.runs, { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' });
  return <button onClick={query.refetch}>Refresh fixture trend</button>;
}

it('withdraws the Brush date map when the trend response is replaced by a failure', async () => {
  let replace = false;
  await renderOverview(moduleStep + '&trendRange=09-20/09-20', request =>
    request.endpoint === 'hwTime.runs' && replace ? { ...respond(request), outcome: 'error', data: null } : respond(request),
  { children: <RefreshTrend /> });
  await expectPopulations('선택 구간', 2);
  replace = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fixture trend' }));
  await expectPopulations('전체 기간', 3);
});

it.each(['empty', 'ok'] as const)('shows empty answer panels in A for a motionDays response of %s', async outcome => {
  await renderOverview(moduleStep, request => request.endpoint === 'hwTime.motionDays' ? {
    ...respond(request), outcome, data: outcome === 'empty' ? null : { ...data, days: [] },
  } : respond(request));
  expect(screen.getByTestId('hw-overview-trend')).toBeTruthy();
  for (const id of answerPanels) {
    const body = within(screen.getByRole('region', { name: `panel ${id}` }));
    expect(body.getByText('조건에 맞는 결과가 없습니다')).toBeTruthy();
    expect(body.getByText(/조회는 성공했고 결과가 0건입니다/)).toBeTruthy();
    expect(body.queryByRole('table')).toBeNull();
  }
});

it('keeps split default on an unlinked step-4 trend and opens overlay when a shared point mark targets it', async () => {
  await renderOverview(moduleStep + '&trend=PM2/Chuck', respond);
  expect(screen.getByRole('radio', { name: '나눠 보기' }).getAttribute('aria-checked')).toBe('true');
  cleanup();

  const mark = JSON.stringify([JSON.stringify(['trend', 'trend', 'PM2/Chuck']), 'point', JSON.stringify([equipmentId, '09-19'])]);
  await renderOverview(moduleStep + '&trend=PM2/Chuck&' + new URLSearchParams([['markFrame', mark]]), respond);
  expect(screen.getByRole('radio', { name: '겹쳐 보기' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('radio', { name: '나눠 보기' }));
  expect(screen.getByRole('radio', { name: '나눠 보기' }).getAttribute('aria-checked')).toBe('true');
});

it('clears trendRange from the range control while preserving a shared point mark on the linked trend', async () => {
  const mark = JSON.stringify([JSON.stringify(['trend', 'trend', 'PM1/Chuck']), 'point', JSON.stringify([equipmentId, '09-19'])]);
  await renderOverview(moduleStep + '&trendRange=09-20/09-20&' + new URLSearchParams([['markFrame', mark]]), respond);
  await expectPopulations('선택 구간', 2);
  fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
  await expectPopulations('전체 기간', 3);
  const search = new URLSearchParams(location.search);
  expect(search.has('trendRange')).toBe(false);
  expect(search.getAll('markFrame')).toEqual([mark]);
});
