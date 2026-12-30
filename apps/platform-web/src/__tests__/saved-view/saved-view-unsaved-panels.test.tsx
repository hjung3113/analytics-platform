import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import type { MenuView, PanelInstance, SavedViewContext } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// What the real shell asks before panels nobody saved go away (#4638): the real menus, view selector, leave dialog and `beforeunload`.
// `settle` waits until every call is answered, so the mock's delay is only waiting. A test of a waiting state holds the reply itself.
vi.stubEnv('VITE_MOCK_LATENCY', '0');
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
// `main` registers the panels one menu lends another; the host it would start is replaced by the mount below.
vi.mock('@ap/app-host', async original => {
  const appHost = await original<typeof import('@ap/app-host')>();
  return { ...appHost, startAppHost: async ({ declarations, onAssembly }: Parameters<typeof startAppHost>[0]) => {
    onAssembly?.({ adapter: testAdapter(), topBarTools: null }, appHost.buildRegistry(declarations));
  } };
});
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const hwContext: SavedViewContext = { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] };
const HW = '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const step: [string, string][] = [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']];
const CONFIGURATION = '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000';
const declared = (id: string): PanelInstance => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] });

let unanswered = 0;
/** The list of live tabs stays with the page, so each test with tabs has a person of its own. */
let people = 0;
const settle = async () => {
  for (let quiet = 0; quiet < 3;) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 10); }); });
    quiet = unanswered ? 0 : quiet + 1;
  }
};
const dockPanels = () => [...document.querySelectorAll('[data-dock-panel]')].map(node => node.getAttribute('data-dock-panel')!);
const charts = () => dockPanels().filter(id => id.startsWith('saved-instance-chart-'));

const COUNTED = 'saved-instance-chart-1';
const chart: PanelInstance = { id: 'chart-1', inputs: [], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: 'moduleSeconds' }] } } };
type Page = [string, string][];
/** A table that only highlights the equipment it receives, with the record its connection names. */
const highlighted: PanelInstance[] = [
  { ...declared('table'), inputs: [{ key: 'motionEquipment', from: 'current.motionEquipment', mode: 'follow', use: 'highlight' }] },
  { id: 'current', source: { kind: 'declared', panel: 'moduleMotions' }, inputs: [], outputs: [{ key: 'motionEquipment', dimension: 'equipmentId', shape: 'set' }] },
];
const viewOf = (name: string, page: Page, panels: PanelInstance[], over: Partial<MenuView> = {}) => testSavedView<'menu-view'>({
  id: name, name, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM', context: hwContext, page, chartOptions: {}, layout: null, panels: { version: 1, instances: panels }, ...over,
});
/** `extra` is what the address carries beside the step; the views opened before the change («Base», «Chart», «Set») carry the same, so opening them moves nothing. */
async function mount(address = HW, extra: Page = [], mainTabs = false) {
  // A new browser: no layout and no open view of a screen before.
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const page = [...step, ...extra];
  const store = createFakeSavedViewStore([
    viewOf('Other', step, [declared('pareto')]), viewOf('Base', page, []), viewOf('Chart', page, [chart]), viewOf('Table', page, [declared('table')]), viewOf('Highlighted', page, highlighted), viewOf('Pinned', step, [declared('pareto')], { myMenu: true }),
    viewOf('Config', [['trendItem', 'cfg-000001']], [], { menuId: 'configuration' }),
    testSavedView({ id: 'Set', name: 'Set', kind: 'condition-set', context: hwContext }),
    testSavedView({ id: 'Later', name: 'Later', kind: 'condition-set', context: { ...hwContext, from: '2026-09-21T09:00:00' } }),
  ]);
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  const { user, ...signedIn } = assembled.session();
  const session = { ...signedIn, user: mainTabs ? { ...user, id: `${user.id}-${++people}` } : user };
  const pinned = store.rows.get('Pinned')!;
  store.rows.set('Pinned', { ...pinned, ownerId: session.user.id });
  unanswered = 0;
  const adapter = new Proxy(assembled, { get(target, key) {
    if (key === 'session') return () => session;
    const port: unknown = Reflect.get(target, key);
    if (typeof port !== 'function') return port;
    return (...args: unknown[]) => {
      const answer: unknown = Reflect.apply(port, target, args);
      if (!(answer instanceof Promise)) return answer;
      unanswered++;
      return answer.finally(() => { unanswered--; });
    };
  } });
  window.history.replaceState(null, '', address + extra.map(([key, value]) => `&${key}=${value}`).join(''));
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} mainTabs={mainTabs} slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();
  return store;
}

/** Role queries over a whole screen take most of a test's time, so controls are looked up by their label. Nothing behind an open modal layer counts. */
const labelled = (selector: string, name: string | RegExp) => [...document.querySelectorAll<HTMLElement>(selector)].find(node => {
  const label = node.getAttribute('aria-label') ?? node.textContent!;
  return (typeof name === 'string' ? label === name : name.test(label)) && !node.closest('[aria-hidden="true"], [inert]');
});
const control = (selector: string, name: string | RegExp) => { const found = labelled(selector, name); expect(found, String(name)).toBeDefined(); return found!; };
const titled = (role: string, title: string) => [...document.querySelectorAll<HTMLElement>(`[role=${role}]`)].find(node => document.getElementById(node.getAttribute('aria-labelledby') ?? '')?.textContent === title) ?? null;

/** The query bar folds itself when the page is used, so its controls are opened first and used in the same step. */
const inBar = (name: string | RegExp, use: (control: HTMLElement) => void) => waitFor(() => {
  const folded = labelled('button', '조회 조건 펼치기');
  if (folded) fireEvent.click(folded);
  use(control('button', name));
});
async function pick(name: string) {
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  fireEvent.click(await waitFor(() => {
    const row = [...document.querySelectorAll<HTMLElement>('[data-view-row]')].find(node => node.textContent!.startsWith(name));
    expect(row, name).toBeDefined();
    return row!;
  }));
  await settle();
}
const question = () => titled('dialog', '변경한 내용을 어떻게 할까요?');
async function makeChart() {
  const before = charts().length;
  fireEvent.click(control('button', '패널 추가'));
  const picker = within(await screen.findByRole('dialog', { name: '패널 추가' }));
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(picker.getByRole('radio', { name: '막대' }));
  fireEvent.click(picker.getByRole('radio', { name: 'Module 평균 동작시간' }));
  fireEvent.click(picker.getByRole('radio', { name: '설비' }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  await waitFor(() => expect(charts()).toHaveLength(before + 1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await settle();
}

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try { await import('../../main'); } finally { root.remove(); }
  await Promise.all(preloadWorkspaceEngines());
}, 30_000);
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

async function answer(name: string) {
  fireEvent.click(within(question()!).getByRole('button', { name }));
  await waitFor(() => expect(question()).toBeNull());
  await settle();
}
const leaveQuestion = () => titled('alertdialog', '저장하지 않은 변경이 있습니다');
async function leave() {
  fireEvent.click(control('button', 'Configuration'));
  await settle();
}
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const tab = (id: string) => [...document.querySelectorAll<HTMLElement>('[role=tab][data-tab-panel-id]')].find(node => node.dataset.tabPanelId === id)!;
async function tabMenu(id: string, item: string | RegExp) {
  fireEvent.keyDown(tab(id), { key: 'F10', shiftKey: true });
  fireEvent.click(await waitFor(() => control('[role=menuitem]', item)));
  await settle();
}
async function addListed(pinned: boolean) {
  fireEvent.click(control('button', '패널 추가'));
  const picker = await screen.findByRole('dialog', { name: '패널 추가' });
  if (!pinned) fireEvent.click(within(picker).getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(within(picker).getByRole('option', { name: /^설비 × 날짜 히트맵/ }));
  await waitFor(() => expect(dockPanels()).toContain('equipmentDays'));
  fireEvent.keyDown(picker, { key: 'Escape' });
  await waitFor(() => expect(picker.isConnected).toBe(false));
  await settle();
}
/** Accepts another way the table takes the equipment selection. */
async function editTable(way = '강조만') {
  await tabMenu('table', '패널 설정');
  fireEvent.click(within(within(screen.getByRole('dialog')).getByRole('group', { name: '설비' })).getByRole('radio', { name: way }));
  await settle();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await settle();
}
/** Takes the value axis away from the chart of a stored view: the drawer refuses it, and the chart itself is not the user's change. */
async function refuseEdit() {
  await tabMenu(COUNTED, '패널 설정');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '설비 지우기' }));
  await settle();
}
async function deleteView(name: string) {
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  fireEvent.keyDown(await waitFor(() => { const more = document.querySelector<HTMLElement>(`[data-more-for="${name}"]`); expect(more).not.toBeNull(); return more!; }), { key: 'Enter' });
  fireEvent.click(await waitFor(() => control('[role=menuitem]', '삭제')));
  fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
  await settle();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await settle();
}
/** Runs an item of the save menu and, for a new view, names it in the dialog. */
async function save(item: '현재 뷰에 저장' | '새 뷰로 저장', name?: string) {
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  fireEvent.click(await waitFor(() => control('[role=menuitem]', item)));
  await settle();
  if (name) await nameView(name);
}
async function nameView(name: string) {
  const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: '뷰 이름' }), { target: { value: name } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  await settle();
}

it('asks before a menu view is opened over a chart made with no view, and «취소» keeps the chart', async () => {
  await mount();
  const address = window.location.href;
  await makeChart();
  expect(window.location.href).toBe(address);
  await pick('Other');
  expect({ asked: question() !== null, charts: charts() }).toEqual({ asked: true, charts: [COUNTED] });
  fireEvent.click(within(question()!).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(question()).toBeNull());
  expect(charts()).toHaveLength(1);
});

const openView = async () => {
  let name = '';
  await inBar(/^저장된 뷰: /, button => { name = button.getAttribute('aria-label')!; });
  return name.replace('저장된 뷰: ', '');
};
const WAYS = { 'a menu view': () => pick('Other'), 'a condition set': () => pick('Later'), leave, reload: async () => {} } as const;
type Way = keyof typeof WAYS;
/** Where a way that asks nothing has to end, so a click that did nothing does not pass for one. */
const REACHED: Readonly<Record<Exclude<Way, 'reload'>, () => Promise<void>>> = {
  'a menu view': async () => { expect(await openView()).toBe('Other'); expect(dockPanels()).toContain('pareto'); },
  'a condition set': async () => { expect(await openView()).toBe('Later'); expect(new URLSearchParams(window.location.search).get('from')).toBe('2026-09-21T09:00:00'); },
  leave: async () => { expect(window.location.pathname).toBe('/mars/configuration'); },
};
const OPEN: readonly Way[] = ['a menu view', 'a condition set'], ALL: readonly Way[] = [...OPEN, 'leave', 'reload'];
type Selection = 'no view' | 'menu view' | 'condition set';
type Thing = { extra: Page; change: () => Promise<void>; stored?: true; asks: Readonly<Record<Selection, readonly Way[]>> };
const every = (ways: readonly Way[]) => ({ 'no view': ways, 'menu view': ways, 'condition set': ways });
const table: Page = [['pins', 'table']];
const THINGS: Record<string, Thing> = {
  nothing: { extra: table, change: async () => {}, asks: every([]) },
  // The pin is a page value, whose change already asks with no view and with a menu view. A condition set does not hold it, and Back returns to it.
  'a pinned list panel': { extra: table, change: () => addListed(true), asks: { ...every(OPEN), 'condition set': [] } },
  'a list panel without a pin': { extra: table, change: () => addListed(false), asks: every(OPEN) },
  'a held value': { extra: [...table, ['motionEquipment', 'PHOTO0105']], change: () => tabMenu('table', /^분석 선택 유지 · /), asks: every(OPEN) },
  'a made chart': { extra: table, change: makeChart, asks: every(ALL) },
  'an accepted settings edit': { extra: table, change: editTable, asks: every(ALL) },
  'a refused edit': { extra: table, change: refuseEdit, stored: true, asks: every(ALL) },
  'a layout change': { extra: table, change: () => tabMenu('table', '구간 분포 묶음으로 옮기기'), asks: every([]) },
};
async function reach(selection: Selection, { extra, change, stored }: Thing) {
  await mount(HW, extra);
  if (stored || selection === 'menu view') await pick(stored ? 'Chart' : 'Base');
  if (stored && selection === 'no view') await deleteView('Chart');
  if (selection === 'condition set') await pick('Set');
  expect(await openView()).toBe({ 'no view': '저장하지 않은 조건', 'menu view': stored ? 'Chart' : 'Base', 'condition set': 'Set' }[selection]);
  await change();
}
const asked = () => question() !== null || leaveQuestion() !== null;

it.each((['no view', 'menu view', 'condition set'] as const).flatMap(selection => Object.keys(THINGS).map(name => [selection, name] as const)))('%s, %s', async (selection, name) => {
  const thing = THINGS[name]!, asks = thing.asks[selection];
  await reach(selection, thing);
  expect(asked()).toBe(false);
  const found: Way[] = reloadAsks() ? ['reload'] : [];
  // A way that asks is answered with «취소» or «머무르기» and changes nothing, so the next starts from the same screen; one that does not ask needs a new one.
  let moved = false;
  for (const way of (['a menu view', 'a condition set', 'leave'] as const).toSorted((left, right) => Number(asks.includes(right)) - Number(asks.includes(left)))) {
    if (moved) { cleanup(); await reach(selection, thing); }
    const before = dockPanels();
    await WAYS[way]();
    moved = !asked();
    if (moved) { await REACHED[way](); continue; }
    found.push(way);
    if (question()) await answer('취소');
    else { fireEvent.click(within(leaveQuestion()!).getByRole('button', { name: '머무르기' })); await settle(); }
    expect(dockPanels()).toEqual(before);
  }
  expect(found.sort()).toEqual([...asks].sort());
});

it('asks nothing after «현재 뷰에 저장», and nothing after «새 뷰로 저장»', async () => {
  const store = await mount(HW, table);
  await pick('Base');
  await makeChart();
  await save('현재 뷰에 저장');
  expect(reloadAsks()).toBe(false);
  await pick('Other');
  expect(question()).toBeNull();
  expect(charts()).toEqual([]);
  await addListed(false);
  await makeChart();
  expect(reloadAsks()).toBe(true);
  await save('새 뷰로 저장', 'Mine');
  expect([...store.rows.values()].find(({ name }) => name === 'Mine')).toMatchObject({ kind: 'menu-view', panels: { instances: expect.arrayContaining([expect.objectContaining({ id: 'chart-1' })]) } });
  expect(reloadAsks()).toBe(false);
  await pick('Base');
  expect(question()).toBeNull();
  await leave();
  expect(leaveQuestion()).toBeNull();
});

it('asks for a chart made before Back when a view is opened after it', async () => {
  await mount(HW, table);
  await pick('Other');
  await makeChart();
  await act(async () => { window.history.back(); });
  await settle();
  await inBar(/^저장된 뷰: /, button => { expect(button.getAttribute('aria-label')).not.toContain('Other'); });
  expect(charts()).toEqual([COUNTED]);
  await pick('Base');
  await answer('취소');
  expect(charts()).toEqual([COUNTED]);
});

it('a setting the view stores counts when it is changed to what a fresh panel reads, and not once it is back', async () => {
  await mount(HW, table);
  await pick('Highlighted');
  expect(reloadAsks()).toBe(false);
  await editTable('무시');
  expect(reloadAsks()).toBe(true);
  await leave();
  expect(leaveQuestion()).not.toBeNull();
  fireEvent.click(within(leaveQuestion()!).getByRole('button', { name: '머무르기' }));
  await settle();
  // A panel that only the list opens is easy work, so with the setting back only opening a view asks.
  await addListed(false);
  await editTable('강조만');
  expect(reloadAsks()).toBe(false);
  await pick('Other');
  expect(question()).not.toBeNull();
  await answer('취소');
  await tabMenu('equipmentDays', '삭제');
  await pick('Other');
  await REACHED['a menu view']();
});

/** Makes one call of the store wait until `answer`, as a slow server does. */
function slow(store: Awaited<ReturnType<typeof mount>>, key: 'get' | 'update' | 'save') {
  let answer!: () => void;
  const waits = new Promise<void>(resolve => { answer = resolve; });
  const call = store[key] as (...args: unknown[]) => Promise<unknown>;
  Object.assign(store, { [key]: async (...args: unknown[]) => { await waits; return call(...args); } });
  return async () => { answer(); await settle(); };
}

it('a save that lands holds only the panels it took: a chart made meanwhile still asks', async () => {
  const store = await mount(HW, table);
  await pick('Base');
  await makeChart();
  const update = slow(store, 'update');
  await save('현재 뷰에 저장');
  await makeChart();
  await update();
  expect(store.rows.get('Base')).toMatchObject({ version: 2, panels: { instances: [expect.objectContaining({ id: 'chart-1' })] } });
  expect([charts().length, reloadAsks()]).toEqual([2, true]);
  await leave();
  expect(leaveQuestion()).not.toBeNull();
  fireEvent.click(within(leaveQuestion()!).getByRole('button', { name: '머무르기' }));
  await settle();
  // The saved chart is the view's: without the later one nothing is left to ask about.
  await tabMenu('saved-instance-chart-2', '삭제');
  expect(reloadAsks()).toBe(false);
  await leave();
  await REACHED.leave();
});

it('«저장하고 이동» stays when a chart was made while the save was on its way', async () => {
  const store = await mount(HW, table);
  await pick('Base');
  await makeChart();
  await pick('Other');
  const update = slow(store, 'update');
  await answer('저장하고 이동');
  await makeChart();
  await update();
  expect([await openView(), charts().length, reloadAsks()]).toEqual(['Base', 2, true]);
});

it.each(['현재 뷰에 저장', '저장하고 이동'] as const)('«%s»: a setting put back while the save is on its way differs from what the view now stores, so it asks and stays', async way => {
  const store = await mount(HW, table);
  await pick('Highlighted');
  await editTable('무시');
  const update = slow(store, 'update');
  if (way === '현재 뷰에 저장') await save(way);
  else { await pick('Other'); await answer(way); }
  await editTable('강조만');
  await update();
  const stored = store.rows.get('Highlighted') as MenuView;
  expect([stored.version, stored.panels?.instances.find(({ id }) => id === 'table')?.inputs]).toEqual([2, []]);
  expect([await openView(), reloadAsks()]).toEqual(['Highlighted', true]);
  // What the save wrote is held: with it back on screen nothing is left to ask about.
  await editTable('무시');
  expect(reloadAsks()).toBe(false);
});

/** Another window stores `highlighted` with its table filtering, over version 2, and this one reads the list again, as it does for a new default. */
async function filteredElsewhere(store: Awaited<ReturnType<typeof mount>>) {
  const instances = highlighted.map(panel => panel.id === 'table' ? { ...panel, inputs: panel.inputs.map(input => ({ ...input, use: 'filter' as const })) } : panel);
  expect(await store.update('Highlighted', { panels: { version: 1, instances } }, { expectedVersion: 2 })).toMatchObject({ ok: true });
  const reads = store.reads.length;
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  fireEvent.keyDown(await waitFor(() => { const more = document.querySelector<HTMLElement>('[data-more-for="Other"]'); expect(more).not.toBeNull(); return more!; }), { key: 'Enter' });
  fireEvent.click(await waitFor(() => control('[role=menuitem]', '내 기본으로 지정')));
  await settle();
  expect(store.reads.length).toBeGreaterThan(reads);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await settle();
}

it.each(['the view selected', 'a condition set open'] as const)('the late reply of an older save does not hide an edit made after a newer one, with %s', async how => {
  const store = await mount(HW, table);
  const update = store.update.bind(store);
  let reply!: () => void;
  const waits = new Promise<void>(resolve => { reply = resolve; });
  // The store commits the first save and its reply stays on the way.
  store.update = async (...args) => { store.update = update; const result = await update(...args); await waits; return result; };
  await pick('Highlighted');
  await editTable('무시');
  await save('현재 뷰에 저장');
  await editTable('거르기');
  await filteredElsewhere(store);
  expect([store.rows.get('Highlighted')!.version, reloadAsks()]).toEqual([3, false]);
  if (how === 'a condition set open') await pick('Set');
  await editTable('무시');
  expect(reloadAsks()).toBe(true);
  await act(async () => { reply(); });
  await settle();
  expect([await openView(), store.rows.get('Highlighted')!.version, reloadAsks()]).toEqual([how === 'the view selected' ? 'Highlighted' : 'Set', 3, true]);
});

it.each([['the selector', () => pick('Other')], ['«내 메뉴»', () => pickPinned()]] as const)('«저장하고 이동» from %s stays when a newer save holds the panels by the time its own reply comes', async (_name, choose) => {
  const store = await mount(HW, table);
  const update = store.update.bind(store);
  let reply!: () => void;
  const waits = new Promise<void>(resolve => { reply = resolve; });
  store.update = async (...args) => { store.update = update; const result = await update(...args); await waits; return result; };
  await pick('Highlighted');
  await editTable('무시');
  await choose();
  await answer('저장하고 이동');
  await editTable('거르기');
  await filteredElsewhere(store);
  await editTable('무시');
  expect([store.rows.get('Highlighted')!.version, reloadAsks()]).toEqual([3, true]);
  await act(async () => { reply(); });
  await settle();
  expect([await openView(), dockPanels().includes('pareto'), reloadAsks()]).toEqual(['Highlighted', false, true]);
});

it('the same after the address changed while the save was on its way', async () => {
  const store = await mount(HW, table);
  await pick('Highlighted');
  await editTable('무시');
  const update = slow(store, 'update');
  await save('현재 뷰에 저장');
  await editTable('강조만');
  const before = window.location.href;
  // A pinned list panel is a page value: it asks for nothing on reload by itself.
  await addListed(true);
  expect(window.location.href).not.toBe(before);
  await update();
  expect(reloadAsks()).toBe(true);
});

it('a chart whose view is deleted while a condition set is open is in no view any more, so it asks', async () => {
  await mount(HW, table);
  await pick('Chart');
  await pick('Set');
  expect([await openView(), charts(), reloadAsks()]).toEqual(['Set', [COUNTED], false]);
  await deleteView('Chart');
  expect([await openView(), charts(), reloadAsks()]).toEqual(['Set', [COUNTED], true]);
  await pick('Other');
  expect(question()).not.toBeNull();
});

const pickPinned = async () => {
  if (!document.querySelector('[data-my-menus]')) fireEvent.click(document.querySelector('[data-sidebar-toggle]')!);
  fireEvent.click(await waitFor(() => { const row = document.querySelector<HTMLElement>('[data-my-menus] a[aria-label^="Pinned"]'); expect(row).not.toBeNull(); return row!; }));
  await settle();
};
it.each([['a menu view', () => pick('Other')], ['a condition set', () => pick('Later')], ['«내 메뉴»', pickPinned]])('a chart made while %s is on its way stays, and nothing opens', async (_name, choose) => {
  const store = await mount(HW, table);
  const address = window.location.href, get = slow(store, 'get');
  await choose();
  expect(store.reads).not.toContain('get');
  await makeChart();
  await get();
  expect(store.reads).toContain('get');
  expect({ charts: charts(), view: await openView(), address: window.location.href, asked: asked() }).toEqual({ charts: [COUNTED], view: '저장하지 않은 조건', address, asked: false });
  // The next pick asks, as it would have.
  await choose();
  expect(question()).not.toBeNull();
});

it('a view that is gone from the list holds nothing: closing the chart made over it leaves nothing to ask', async () => {
  const store = await mount(HW, table);
  await pick('Base');
  await makeChart();
  store.update = async () => { store.rows.delete('Base'); return { ok: false, reason: 'conflict' }; };
  await save('현재 뷰에 저장');
  expect([await openView(), charts().length, reloadAsks()]).toEqual(['저장하지 않은 조건', 1, true]);
  await tabMenu(COUNTED, '삭제');
  await pick('Other');
  await REACHED['a menu view']();
});

it('the chart of a view deleted while it is open is in no view any more, so it asks', async () => {
  await mount(HW, table);
  await pick('Chart');
  expect(reloadAsks()).toBe(false);
  await deleteView('Chart');
  expect([await openView(), charts(), reloadAsks()]).toEqual(['저장하지 않은 조건', [COUNTED], true]);
  await pick('Other');
  expect(question()).not.toBeNull();
});

it('Configuration as the edited source: a panel that holds a period asks before a view or a condition set opens, and not when leaving', async () => {
  await mount(CONFIGURATION);
  const before = dockPanels();
  await inBar('새 패널', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  fireEvent.click(await waitFor(() => control('[role=menuitem]', 'HW Time · 선택 유지')));
  await settle();
  const held = dockPanels();
  expect(held).toHaveLength(before.length + 1);
  expect(reloadAsks()).toBe(false);
  for (const view of ['Config', 'Later']) {
    await pick(view);
    await answer('취소');
    expect(dockPanels()).toEqual(held);
  }
  fireEvent.click(control('button', '동작시간분석'));
  await settle();
  expect([leaveQuestion(), window.location.pathname]).toEqual([null, '/mars/hw-time']);
});

it('over a condition set the question keeps a chart in a new view, never in the set', async () => {
  const store = await mount(HW, table);
  await pick('Set');
  await makeChart();
  await pick('Other');
  await answer('새 뷰로 저장하고 이동');
  await nameView('Kept');
  expect([...store.rows.values()].find(({ name }) => name === 'Kept')).toMatchObject({ kind: 'menu-view', panels: { instances: [expect.objectContaining({ id: 'chart-1' })] } });
  expect([...store.rows.values()].find(({ name }) => name === 'Set')).toMatchObject({ version: 1 });
  expect(dockPanels()).toContain('pareto');
  expect(charts()).toEqual([]);
});

/** With live tabs (#4523) a menu opens in a tab of its own, and what the person made in a panel stays in the tab they leave. */
const liveTabs = () => [...document.querySelectorAll<HTMLElement>('[role=tab][data-sheet-id]')];
const liveTab = (name: string) => { const found = liveTabs().find(node => node.textContent!.startsWith(name)); expect(found, name).toBeDefined(); return found!; };
async function showTab(name: string) { fireEvent.click(liveTab(name)); await settle(); }
async function closeTab(name: string) { fireEvent.click(liveTab(name).closest('[data-tab-card]')!.querySelector('[data-tab-close]')!); await settle(); }

it.each(['no view', 'menu view'] as const)('a chart made with %s stays in its tab: going to another tab and back asks nothing, and a reload asks from either tab', async selection => {
  await mount(HW, table, true);
  if (selection === 'menu view') await pick('Base');
  await makeChart();
  const before = dockPanels(), view = await openView();
  await leave();
  expect([leaveQuestion(), window.location.pathname, charts(), reloadAsks()]).toEqual([null, '/mars/configuration', [], true]);
  await showTab('HW Time');
  expect([leaveQuestion(), dockPanels(), await openView(), reloadAsks()]).toEqual([null, before, view, true]);
  // It is still nobody's: opening a view over it asks, as before it was left.
  await pick('Other');
  await answer('취소');
  expect(charts()).toEqual([COUNTED]);
});

it('an accepted settings edit stays in its tab like a made chart', async () => {
  await mount(HW, table, true);
  await editTable();
  await leave();
  expect(leaveQuestion()).toBeNull();
  await showTab('HW Time');
  await tabMenu('table', '패널 설정');
  expect(within(within(screen.getByRole('dialog')).getByRole('group', { name: '설비' })).getByRole('radio', { name: '강조만' }).getAttribute('aria-checked')).toBe('true');
});

it('a settings edit that was not accepted is input: the tab asks for it, and «변경 버리고 이동» keeps the chart beside it', async () => {
  await mount(HW, table, true);
  await makeChart();
  await refuseEdit();
  await leave();
  expect([leaveQuestion() !== null, window.location.pathname]).toEqual([true, '/mars/hw-time']);
  fireEvent.click(within(leaveQuestion()!).getByRole('button', { name: '변경 버리고 이동' }));
  await settle();
  expect(window.location.pathname).toBe('/mars/configuration');
  await showTab('HW Time');
  expect(charts()).toEqual([COUNTED]);
});

it('a closed tab takes its chart along and gives it back when it is opened again', async () => {
  await mount(HW, table, true);
  await makeChart();
  await leave();
  await showTab('HW Time');
  await closeTab('HW Time');
  expect([leaveQuestion(), window.location.pathname, reloadAsks()]).toEqual([null, '/mars/configuration', false]);
  fireEvent.click(control('button', '실행 취소'));
  await settle();
  expect([window.location.pathname, charts(), reloadAsks()]).toEqual(['/mars/hw-time', [COUNTED], true]);
});
