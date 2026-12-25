// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, PANEL_INSTANCES_MAX, type ApiResponse, type MenuQuery, type PanelInstance, type PlatformAdapter } from '@ap/contracts';
import { useI18n, usePlatform, type Lang } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { MOTION_EQUIPMENT_KEY } from '../../endpoints';
import { answer, fixtureMatrix, openPanelPicker, renderOverview, requests, session } from './test-support';
import { drawn } from '../../shared/test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const context = { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const step4: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']];
const output = { key: 'selection', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } as const;
const bar = (id: string, measure: string): PanelInstance => ({ id, inputs: [], outputs: [output],
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: measure }] } } });
const line = (id: string, measure: string): PanelInstance => ({ id, inputs: [], outputs: [],
  source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'day', type: 'time' }, measures: [{ field: measure }], split: { field: 'equipment' } } } });
const days = (request: MenuQuery) => request.endpoint !== 'hwTime.equipmentDays' ? answer(request) : { ...answer(request), data: { rows: [
  { equipmentId: 'PHOTO0103', date: '2026-09-19', judgement: { value: 4, lower: null, upper: null, status: 'normal' } },
  { equipmentId: 'PHOTO0103', date: '2026-09-20', judgement: { value: 5, lower: null, upper: null, status: 'normal' } },
  { equipmentId: 'PHOTO0105', date: '2026-09-19', judgement: { value: 6, lower: null, upper: null, status: 'normal' } },
] } };
/** The id `MadeChartFrame` gives a chart of this menu; without a measure, whichever it draws now. */
const made = (id: string, measure: string) => `made:hw-time:${id}:${measure}:equipment`;
const madeOf = (id: string) => new RegExp(`^made:hw-time:${id}:`);
const chart = (id: string) => JSON.parse(screen.getByTestId(madeOf(id)).textContent!) as { series: { id: string; unit?: string; points: [string, number | null][] }[] };
const points = (id: string) => chart(id).series.map(series => [series.id, series.points]);

let views: SavedViews;
let setLang: (lang: Lang) => void;
function Views() {
  ({ setLang } = useI18n());
  const { setGlobal, setPage } = usePlatform();
  views = useSavedViews();
  return <>
    <button onClick={() => setPage({ drillModule: 'PM1' })}>Drill to PM1</button>
    <button onClick={() => setGlobal({ from: '2026-09-20T09:00:00' })}>Change period</button>
  </>;
}
const step3 = step4.filter(([key]) => key !== 'drillModule');
async function mount(instances: PanelInstance[] | null, { realChart, realWorkspace = true, page = step4, respond = days, subscribe, onStore }: {
  realChart?: string; realWorkspace?: boolean; page?: [string, string][]; respond?: (request: MenuQuery) => ApiResponse<unknown>; subscribe?: PlatformAdapter['subscribe']; onStore?: (store: ReturnType<typeof createFakeSavedViewStore>) => void;
} = {}) {
  const store = createFakeSavedViewStore([testSavedView({
    id: 'saved', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context, page, chartOptions: {}, layout: null, panels: instances && { version: 1, instances },
  })]);
  onStore?.(store);
  const open = async (id: string) => {
    await renderOverview('', respond, { savedViews: store, children: <Views />, realWorkspace, showDetail: true, realChart, ...(subscribe && { sessionAdapter: { session: () => session, subscribe } }) });
    await waitFor(() => expect(views.status).toBe('ready'));
    await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
  };
  await open('saved');
  return open;
}
async function saveAs(name: string) {
  const saved = await act(() => views.saveAs({ name, kind: 'menu-view' }));
  if (!saved.ok || saved.value.view.kind !== 'menu-view') throw new Error(`Failed to save ${name}`);
  return saved.value.view;
}
async function create(kind: string, measure: string, { pin = true } = {}) {
  const picker = within(await openPanelPicker());
  const pinning = picker.getByRole('checkbox', { name: '추가하면 고정' });
  if ((pinning.getAttribute('aria-checked') === 'true') !== pin) fireEvent.click(pinning);
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(picker.getByRole('radio', { name: kind }));
  fireEvent.click(picker.getByRole('radio', { name: measure }));
  fireEvent.click(picker.getByRole('radio', { name: '설비' }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '패널 추가' })).toBeNull());
}
async function openSettings(name: string) {
  fireEvent.keyDown(await screen.findByRole('tab', { name }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  return within(await screen.findByRole('dialog', { name }));
}

beforeEach(() => { requests.length = 0; vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('draws a bar made with «종류로 만들기», saves it in a view and reopens it with the same instance', async () => {
  const open = await mount(null);
  await create('막대', 'Module 평균 동작시간');
  expect(await screen.findByRole('tab', { name: 'Module 평균 동작시간 · 설비' })).toBeTruthy();
  expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', 20], ['PHOTO0105', 20]]]]);
  expect(chart('chart-1').series[0]?.unit).toBe('초');
  const view = await saveAs('Generated bar');
  expect(view.panels?.instances).toEqual([bar('chart-1', 'moduleSeconds')]);

  cleanup();
  await open(view.id);
  expect(await screen.findByRole('tab', { name: 'Module 평균 동작시간 · 설비' })).toBeTruthy();
  expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', 20], ['PHOTO0105', 20]]]]);
  expect((await saveAs('Reopened')).panels?.instances).toEqual([bar('chart-1', 'moduleSeconds')]);
});

it.each([['moduleSeconds', 20], ['motionSeconds', 4]] as const)('keeps equipment with an omitted cell in a configured %s bar table', async (measure, measured) => {
  const respond = (request: MenuQuery) => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.matrix') return response;
    const matrix = fixtureMatrix('PM');
    return { ...response, data: { ...matrix, cells: [matrix.cells[0]!] } };
  };
  await mount([bar('chart-1', measure)], { respond, realChart: made('chart-1', measure), realWorkspace: false });
  const chart = within(await screen.findByRole('region', { name: made('chart-1', measure) }));
  fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
  const table = within(await chart.findByRole('table'));
  expect(table.getByRole('row', { name: /PHOTO0103/ }).textContent).toContain(String(measured));
  expect(table.queryByRole('row', { name: /PHOTO0105/ })?.textContent ?? '').toContain('—');
  fireEvent.click(chart.getByRole('button', { name: / 더보기$/ }));
  const picker = within(await screen.findByRole('combobox', { name: '차트 지점 선택' }));
  expect(picker.getByRole('option', { name: /PHOTO0103/ })).toBeTruthy();
  expect(picker.queryByRole('option', { name: /PHOTO0105/ })).toBeNull();
});

it('draws a line over the days of the drilled Module and Motion', async () => {
  await mount(null);
  await create('선', 'Motion 평균 동작시간');
  expect(await screen.findByRole('tab', { name: 'Motion 평균 동작시간 · 설비' })).toBeTruthy();
  await waitFor(() => expect(points('chart-1')).toEqual([
    ['PHOTO0103', [['2026-09-19T00:00:00', 4], ['2026-09-20T00:00:00', 5]]],
    ['PHOTO0105', [['2026-09-19T00:00:00', 6], ['2026-09-20T00:00:00', null]]],
  ]));
  expect(requests.filter(request => request.endpoint === 'hwTime.equipmentDays').map(request => request.params))
    .toContainEqual({ moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' });
});

it('publishes a generated bar selection that a saved table input reads', async () => {
  const table: PanelInstance = { id: 'table', source: { kind: 'declared', panel: 'table' }, outputs: [],
    inputs: [{ key: MOTION_EQUIPMENT_KEY, from: 'chart-1.selection', mode: 'follow' }] };
  await mount([bar('chart-1', 'motionSeconds'), table], { realChart: made('chart-1', 'motionSeconds'), realWorkspace: false });
  const frame = within(await screen.findByRole('region', { name: made('chart-1', 'motionSeconds') }));
  fireEvent.click(await frame.findByRole('button', { name: '이 지점만 선택' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).getAll('chart-1.selection')).toEqual(['PHOTO0103']));
  await waitFor(() => expect(requests.some(request => ['hwTime.levelRows', 'hwTime.tableRows'].includes(request.endpoint)
    && (request.params as Record<string, unknown>)[MOTION_EQUIPMENT_KEY]?.toString() === 'PHOTO0103')).toBe(true));
});

it('publishes an equipment that was observed and never one that was not', async () => {
  const respond = (request: MenuQuery) => {
    if (request.endpoint !== 'hwTime.matrix') return answer(request);
    const matrix = fixtureMatrix('PM');
    return { ...answer(request), data: { ...matrix, cells: matrix.cells.filter(cell => cell.equipmentId !== 'PHOTO0103') } };
  };
  await mount([bar('chart-1', 'moduleSeconds')], { respond, realChart: made('chart-1', 'moduleSeconds'), realWorkspace: false });
  expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', null], ['PHOTO0105', 20]]]]);
  const frame = within(await screen.findByRole('region', { name: made('chart-1', 'moduleSeconds') }));
  // The first point that can be picked: the first bar is the one never observed.
  fireEvent.click(await frame.findByRole('button', { name: '이 지점만 선택' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).getAll('chart-1.selection')).toEqual(['PHOTO0105']));
});

it.each([['bar', bar], ['line', line]] as const)('writes the unit of a made %s in the reader\'s language', async (_kind, createChart) => {
  await mount([createChart('chart-1', 'moduleSeconds')]);
  const units = () => [...new Set(chart('chart-1').series.map(({ unit }) => unit))];
  await waitFor(() => expect(units()).toEqual(['초']));
  act(() => setLang('en'));
  await waitFor(() => expect(units()).toEqual(['s']));
});

it('shows the reason on a saved chart the menu can no longer make and draws the others', async () => {
  const retired = bar('chart-1', 'retiredSeconds');
  await mount([retired, line('chart-2', 'moduleSeconds')]);
  expect(await screen.findByText('이 메뉴에 없는 지표입니다')).toBeTruthy();
  expect(screen.queryByTestId(madeOf('chart-1'))).toBeNull();
  await waitFor(() => expect(points('chart-2').map(([id]) => id)).toEqual(['PHOTO0103', 'PHOTO0105']));
  expect((await saveAs('Kept')).panels?.instances).toEqual([retired, line('chart-2', 'moduleSeconds')]);
});

it('redraws on a drawer mapping change and blocks saving while the mapping is rejected', async () => {
  await mount([bar('chart-1', 'moduleSeconds')]);
  const drawer = await openSettings('Module 평균 동작시간 · 설비');
  fireEvent.click(drawer.getByRole('button', { name: 'Motion 평균 동작시간' }));
  await waitFor(() => expect(points('chart-1')).toEqual([['motionSeconds', [['PHOTO0103', 4], ['PHOTO0105', 4]]]]));
  expect(screen.getByRole('tab', { name: 'Motion 평균 동작시간 · 설비' })).toBeTruthy();
  expect((await saveAs('Remapped')).panels?.instances).toEqual([bar('chart-1', 'motionSeconds')]);

  const remapped = within(screen.getByRole('dialog', { name: 'Motion 평균 동작시간 · 설비' }));
  fireEvent.click(remapped.getByRole('button', { name: '설비 지우기' }));
  await waitFor(() => expect(views.saveBlocked).toEqual([{ ko: '지표와 기준을 고르세요', en: 'Choose a measure and a breakdown' }]));
  await expect(act(() => views.saveAs({ name: 'Blocked', kind: 'menu-view' }))).resolves.toMatchObject({ ok: false, code: 'blocked' });
  await expect(act(() => views.saveToSelected())).resolves.toMatchObject({ ok: false, code: 'blocked' });
  expect(points('chart-1')).toEqual([['motionSeconds', [['PHOTO0103', 4], ['PHOTO0105', 4]]]]);

  fireEvent.click(remapped.getByRole('button', { name: '설비' }));
  await waitFor(() => expect(views.saveBlocked).toEqual([]));
  expect((await saveAs('Fixed')).panels?.instances).toEqual([bar('chart-1', 'motionSeconds')]);
});

it('keeps a chart added with «추가하면 고정» through a drill and a period change and drops an unpinned one', async () => {
  await mount(null, { page: step3 });
  await create('막대', 'Module 평균 동작시간');
  await create('막대', 'Motion 평균 동작시간', { pin: false });
  await waitFor(() => expect(screen.getAllByText('Module 단계에서 그릴 수 있습니다.')).toHaveLength(2));

  fireEvent.click(screen.getByRole('button', { name: 'Drill to PM1' }));
  await waitFor(() => expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', 20], ['PHOTO0105', 20]]]]));
  expect(screen.queryByRole('tab', { name: 'Motion 평균 동작시간 · 설비' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change period' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('from')).toBe('2026-09-20T09:00:00'));
  expect(await screen.findByRole('tab', { name: 'Module 평균 동작시간 · 설비' })).toBeTruthy();
});

const BOTH = [bar('chart-1', 'moduleSeconds'), bar('chart-2', 'motionSeconds')];
const drillAndOverwrite = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Drill to PM1' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drillModule')).toBe('PM1'));
  const written = await act(() => views.saveToSelected());
  if (!written.ok || written.value.view.kind !== 'menu-view') throw new Error('Failed to save over the view');
  return written.value.view;
};

it('keeps the charts of an opened view through a drill and in the save after it (#4733)', async () => {
  await mount(BOTH, { page: step3 });
  await waitFor(() => expect(screen.getAllByText('Module 단계에서 그릴 수 있습니다.')).toHaveLength(2));
  const view = await drillAndOverwrite();
  expect(view.panels?.instances).toEqual(BOTH);
  expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', 20], ['PHOTO0105', 20]]]]);
  expect(points('chart-2')).toEqual([['motionSeconds', [['PHOTO0103', 4], ['PHOTO0105', 4]]]]);
});

it('keeps a chart added without a pin once a view holds it (#4733)', async () => {
  await mount(null, { page: step3 });
  await create('막대', 'Module 평균 동작시간');
  await create('막대', 'Motion 평균 동작시간', { pin: false });
  expect((await saveAs('Pins are not stored')).panels?.instances).toEqual(BOTH);
  expect((await drillAndOverwrite()).panels?.instances).toEqual(BOTH);
});

it('opens the charts of the view again when the session is renewed, without one made since, and a save then keeps them (#4733)', async () => {
  const listeners = new Set<() => void>();
  await mount(BOTH, { page: step3, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  await create('막대', 'Module 평균 동작시간');
  await waitFor(() => expect(screen.getAllByText('Module 단계에서 그릴 수 있습니다.')).toHaveLength(3));
  await act(async () => { listeners.forEach(listener => listener()); });
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(screen.getAllByText('Module 단계에서 그릴 수 있습니다.')).toHaveLength(2));
  expect((await drillAndOverwrite()).panels?.instances).toEqual(BOTH);
  expect(points('chart-1')).toEqual([['moduleSeconds', [['PHOTO0103', 20], ['PHOTO0105', 20]]]]);
});

it('keeps a chart made while the views are read again after a renewal, and stores nothing over the view until it is opened again (#4733)', async () => {
  const listeners = new Set<() => void>();
  let store!: ReturnType<typeof createFakeSavedViewStore>;
  await mount(BOTH, { page: step3, onStore: made => { store = made; }, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const { list } = store;
  let answer = () => {};
  const read = new Promise<void>(done => { answer = done; });
  store.list = async key => { await read; return list(key); };
  await act(async () => { listeners.forEach(listener => listener()); });
  await screen.findByRole('button', { name: '패널 추가' });
  await create('막대', 'Module 평균 동작시간');
  await act(async () => answer());
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(screen.getAllByText('Module 단계에서 그릴 수 있습니다.')).toHaveLength(1);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'not-reopened' }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 1, panels: { instances: BOTH } });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect((await drillAndOverwrite()).panels?.instances).toEqual(BOTH);
});

it('refuses a generated chart past the saved panel limit', async () => {
  const others = Array.from({ length: PANEL_INSTANCES_MAX }, (_, index): PanelInstance => ({
    id: `other-${index}`, source: { kind: 'declared', panel: 'retired' }, inputs: [], outputs: [],
  }));
  await mount(others);
  await create('막대', 'Module 평균 동작시간');
  expect(screen.queryByRole('tab', { name: 'Module 평균 동작시간 · 설비' })).toBeNull();
  expect((await saveAs('Full')).panels?.instances).toEqual(others);
});

it.each([
  ['before the Module step', step3, 'Module 단계에서 그릴 수 있습니다.'],
  ['when the Motion checks leave out part of the Module', [...step4, ['motion', 'PM/Chuck']] as [string, string][], 'Dechuck · Pump · Transfer · Vent이 표시 조건에서 빠져 있음'],
])('explains a chart it cannot query %s', async (_name, page, reason) => {
  await mount([bar('chart-1', 'moduleSeconds')], { page });
  const body = within(document.querySelector<HTMLElement>('[data-dock-panel="saved-instance-chart-1"]')!);
  expect(await body.findByText(reason)).toBeTruthy();
  expect(screen.queryByTestId(madeOf('chart-1'))).toBeNull();
});

it('names the field by its label when the received rows cannot be drawn', async () => {
  const duplicated = (request: MenuQuery) => {
    const response = days(request);
    if (request.endpoint !== 'hwTime.equipmentDays') return response;
    const { rows } = response.data as { rows: unknown[] };
    return { ...response, data: { rows: [...rows, rows[0]] } };
  };
  await mount([line('chart-1', 'moduleSeconds')], { respond: duplicated });
  expect(await screen.findByText(/^받은 데이터로 이 차트를 그릴 수 없습니다: (날짜|설비)$/)).toBeTruthy();
});

it('unblocks saving when the drawer closes with a rejected mapping', async () => {
  await mount([bar('chart-1', 'moduleSeconds')]);
  const drawer = await openSettings('Module 평균 동작시간 · 설비');
  fireEvent.click(drawer.getByRole('button', { name: '설비 지우기' }));
  await waitFor(() => expect(views.saveBlocked).toHaveLength(1));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(views.saveBlocked).toEqual([]);
  expect((await saveAs('Unchanged')).panels?.instances).toEqual([bar('chart-1', 'moduleSeconds')]);
});

it('keeps resetting a chart on a period change after a mapping-only edit', async () => {
  await mount([bar('chart-1', 'moduleSeconds')]);
  const drawer = await openSettings('Module 평균 동작시간 · 설비');
  fireEvent.click(drawer.getByRole('button', { name: 'Motion 평균 동작시간' }));
  expect(await screen.findByRole('tab', { name: 'Motion 평균 동작시간 · 설비' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change period' }));
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'Motion 평균 동작시간 · 설비' })).toBeNull());
});

it.each([['bar', bar], ['line', line]] as const)('recovers the filtered Motion from a configured %s chart', async (_kind, createChart) => {
  await mount([createChart('chart-1', 'motionSeconds')], {
    page: [...step4, ['motion', 'PM/Chuck']], realWorkspace: false,
  });
  const body = within(screen.getByRole('region', { name: /panel .*chart-1/ }));
  expect(body.getByText('Pump이 표시 조건에서 빠져 있음')).toBeTruthy();
  expect(requests.some(request => request.endpoint === 'hwTime.equipmentDays')).toBe(false);
  const band = within(screen.getByRole('group', { name: '필터로 가려진 결과' }));
  expect(band.getByText('Pump이 표시 조건에서 빠져 있음')).toBeTruthy();
  fireEvent.click(band.getByRole('button', { name: '필터에서 다시 표시' }));
  expect(await drawn(() => body.getByTestId(madeOf('chart-1')))).toBeTruthy();
});
