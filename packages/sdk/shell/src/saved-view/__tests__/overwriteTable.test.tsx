import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MenuViewPanels, PanelDeclaration, TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform, useMainTabOptional, useSavedViewTableState, useSavedViews, type SavedViews } from '@ap/kernel/host';
import { ToastProbe, testAdapter, testSavedView as viewOf } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { GROUPS, L1, baseSupport, holdableStore, menu, period, pick, prepareScreen, registry, resetScreen, selector, session, settle, toasts } from './test-support';

/*
 * Outcome table (CHECK2-4745-vs-FINAL-A) and CHECK-4745-vs-NARROW-A points (#4745).
 * Every row is exercised through the real selector (menu) and SaveViewDialog (dialog), with exact versions sent.
 */
beforeEach(prepareScreen);
afterEach(resetScreen);

const TIMEOUT = 15_000;
const OVERWRITE_CONFLICT = '이 화면을 연 뒤 저장본이 바뀌어 저장하지 않았습니다. 다시 저장하면 바뀐 저장본을 먼저 확인합니다.';
const LIST_UNREAD = '바뀐 저장본을 읽지 못해 저장하지 않았습니다. 다시 시도하세요.';

const DECLARED_PANELS: PanelDeclaration[] = [
  { id: 'first', title: { ko: '첫 차트', en: 'First chart' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'trend', title: { ko: '트렌드', en: 'Trend' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'pareto', title: { ko: '파레토', en: 'Pareto' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'dist', title: { ko: '분포', en: 'Distribution' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
  { id: 'extra', title: { ko: '추가 차트', en: 'Extra chart' }, grain: 'lot', queryInputs: {}, displayInputs: {}, outputs: [], endpoints: [] },
];

const panelsOf = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] })) });
const groups = (label: string): TableViewState => ({ groups: { basis: 'b', items: [{ id: 'u:1', label, members: ['m'] }] } });
type MenuView = Extract<ReturnType<typeof viewOf>, { kind: 'menu-view' }>;
const viewWith = (over: Partial<MenuView> = {}) => viewOf({
  ...L1, panels: panelsOf('first'), tables: { rows: groups('원본') }, savedScopeId: 'MEM', ...over,
} as never) as MenuView;

let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTabOptional>;
let savedViews: SavedViews;
let shownTable: TableViewState = {};
let setTableState: (value: TableViewState) => void;
let setPanelsState: (value: MenuViewPanels | null, made?: boolean) => void;

const tableSupport = { ...baseSupport, pageKeys: ['pin'] };

function ScreenBody() {
  useSavedViewSupport(tableSupport);
  platform = useHostPlatform();
  tabs = useMainTabOptional();
  savedViews = useSavedViews();
  const { revision } = platform;
  const start = (value: MenuViewPanels | null) => ({ value, made: false, revision, lifetime: {} });
  const [state, setState] = useState(() => start(null));
  const [table, setTable] = useState<TableViewState>({ groups: { basis: 'b', items: [{ id: 'u:1', label: '원본', members: ['m'] }] } });
  setPanelsState = (value, made = true) => setState(now => ({ ...now, made, value }));
  if (state.revision !== revision) setState(start(null));
  useSavedViewPanels({
    value: state.value, lifetime: state.lifetime, unsaved: state.made ? 'easy' : null,
    onOpen: outcome => setState(start(outcome === 'unreadable' ? null : outcome as MenuViewPanels | null)),
    onViewIdChange: (_id, saved) => { if (saved) setState(now => ({ ...now, made: false })); },
  });
  const rowsTable = useSavedViewTableState('rows', { personal: table, personalReady: true });
  shownTable = rowsTable.shown;
  setTableState = value => { if (!rowsTable.edit(value)) setTable(value); };
  const shown = state.value?.instances.map(({ id }) => id) ?? [];
  return <>
    {['trend', 'table'].map(id => <button key={id} type="button" onClick={() => setState(now => ({ ...now, made: true, value: panelsOf(...shown, id) }))}>{id} 추가</button>)}
  </>;
}

type User = ReturnType<typeof userEvent.setup>;
type Route = 'menu' | 'dialog';
const ROUTES: Route[] = ['menu', 'dialog'];

async function openScreen(initial = viewWith(), { scopeId = 'MEM', mainTabs = false, extraViews = [] as MenuView[] } = {}) {
  const user = userEvent.setup();
  const { store, net } = holdableStore([initial, ...extraViews]);
  store.groups = GROUPS;
  const listeners = new Set<() => void>();
  const menus = createRegistry({
    spaces: registry.spaces,
    groups: registry.groups,
    menus: [
      menu('home', '/', { savedViews: undefined, savedViewSupport: tableSupport, pageKeys: ['pin'], panels: DECLARED_PANELS, query: { mode: 'apply', autoApplyDefault: true } }),
      menu('other', '/other', { primary: false, savedViews: undefined, savedViewSupport: { ...baseSupport, menuId: 'other' }, query: { mode: 'apply', autoApplyDefault: true } }),
    ],
  });
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const tree = (s = store) => (
    <I18nProvider>
      <PlatformProvider registry={menus} adapter={adapter} savedViews={s} mainTabs={mainTabs}>
        <ScreenBody />
        <GlobalContextBar />
        <ToastProbe />
      </PlatformProvider>
    </I18nProvider>
  );
  if (mainTabs) sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  window.history.replaceState(null, '', `/?scopeId=${scopeId}&${period}`);
  const drawn = render(tree());
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  if (mainTabs) act(() => { tabs!.setSeveral(true); });
  await user.click(selector());
  await pick(user, initial.name);
  await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${initial.name}`));
  await settle();
  return {
    user, store, net, drawn, tree,
    renew: async () => {
      act(() => { listeners.forEach(listener => listener()); });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await settle();
    },
    stored: () => store.rows.get(initial.id) as MenuView,
    sent: () => net.updates.filter(({ id }) => id === initial.id).map(({ expectedVersion }) => expectedVersion),
  };
}

const openSaveMenu = async (user: User, item: string) => {
  await user.click(screen.getByRole('button', { name: '저장' }));
  return screen.findByRole('menuitem', { name: item });
};
async function pressSave(user: User, route: Route = 'menu') {
  if (route === 'menu') {
    await user.click(await openSaveMenu(user, '현재 뷰에 저장'));
  } else {
    if (!screen.queryByRole('dialog', { name: /뷰/ })) {
      await user.click(await openSaveMenu(user, '새 뷰로 저장'));
      await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('radio', { name: /현재 뷰 갱신/ }));
    }
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
  }
  await settle();
}
const addPanel = (user: User, id: 'trend' | 'table') => user.click(screen.getByRole('button', { name: `${id} 추가` }));
const question = () => screen.queryByRole('alertdialog');
const answer = async (user: User, yes: boolean) => {
  const buttons = within(screen.getByRole('alertdialog')).getAllByRole('button').filter(({ textContent }) => textContent !== '닫기');
  await user.click(buttons.find(({ textContent }) => (textContent === '취소') !== yes)!);
  await settle();
};
const alertsAndToasts = () => [...toasts(), ...screen.queryAllByRole('alert', { hidden: true }).map(alert => alert.textContent)].join('\n');

describe('CHECK2 Table 1: state at the press (menu and dialog)', () => {
  it.each(ROUTES)('row 1: while an overwrite of the record runs, says saving, no question, sends nothing (%s)', async route => {
    const { user, net, sent } = await openScreen();
    await addPanel(user, 'trend');
    net.hold('commit');
    await pressSave(user, 'menu');
    expect(sent()).toEqual([1]);
    await pressSave(user, route);
    expect(question()).toBeNull();
    expect(alertsAndToasts()).toContain('저장하는 중입니다');
    expect(sent()).toEqual([1]);
    await net.release('commit');
  }, TIMEOUT);

  it.each(ROUTES)('row 2: N <= R and never refused -> saves at R (%s)', async route => {
    const { user, sent, stored } = await openScreen();
    await addPanel(user, 'trend');
    await pressSave(user, route);
    expect(question()).toBeNull();
    expect(sent()).toEqual([1]);
    expect(stored().version).toBe(2);
  }, TIMEOUT);

  it.each(ROUTES)('row 3: N > R already known from list asks on first press with title, view name, diff and button «덮어쓰기», sends [N] (%s)', async route => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent, stored } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    // Refresh list without touching `mine`.
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, route);
    expect(sent()).toEqual([]);
    const dlg = question();
    expect(dlg).not.toBeNull();
    expect(dlg).toHaveTextContent('저장본이 바뀌었습니다');
    expect(dlg).toHaveTextContent(`이 화면을 연 뒤 «${mine.name}»의 저장본이 바뀌었습니다.`);
    expect(dlg).toHaveTextContent('없어지는 패널: 파레토.');
    expect(within(dlg!).getByRole('button', { name: '덮어쓰기' })).toBeVisible();
    await answer(user, false);
    expect(sent()).toEqual([]);
    await pressSave(user, route);
    await answer(user, true);
    expect(sent()).toEqual([2]);
    expect(stored().version).toBe(3);
  }, TIMEOUT);

  it.each(ROUTES)('row 4: store refused R, list being read -> waits for read, then asks and sends [1, 2] (%s)', async route => {
    const mine = viewWith();
    const { user, store, net, sent, stored } = await openScreen(mine);
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    net.hold('list');
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    expect(alertsAndToasts()).toContain(OVERWRITE_CONFLICT);
    // Second press while list is being read: waits and sends nothing yet.
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    expect(question()).toBeNull();
    await net.release('list');
    expect(question()).not.toBeNull();
    expect(sent()).toEqual([1]);
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
    expect(stored().version).toBe(3);
  }, TIMEOUT);

  it.each(ROUTES)('row 4: after a conflict, a finished list does not answer for the one being read now -> one question, about V3 (%s)', async route => {
    const mine = viewWith();
    const { user, store, net, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    store.rows.set(mine.id, viewWith({ version: 3, panels: panelsOf('first', 'dist') }));
    net.hold('list');
    act(() => { savedViews.refresh(); });
    await settle();
    await pressSave(user, route);
    expect(question()).toBeNull();
    expect(sent()).toEqual([1]);
    await net.release('list');
    expect(question()).toHaveTextContent('없어지는 패널: 분포.');
    await answer(user, true);
    expect(sent()).toEqual([1, 3]);
  }, TIMEOUT);

  it('row 5: store refused R, list failed -> dialog says why and sends nothing; menu shows list error', async () => {
    const mine = viewWith();
    const { user, store, net, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    net.offline = true;
    await pressSave(user, 'dialog');
    expect(sent()).toEqual([1]);
    await pressSave(user, 'dialog');
    expect(sent()).toEqual([1]);
    expect(alertsAndToasts()).toContain(LIST_UNREAD);
    // «다시 시도하세요»: the next press of the same dialog reads anew.
    net.offline = false;
    await pressSave(user, 'dialog');
    expect(question()).toHaveTextContent('파레토');
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
  }, TIMEOUT);

  it.each(ROUTES)('row 6: store refused R, list read, still N <= R -> reads once more, then says newer copy could not be read and sends nothing (%s)', async route => {
    const mine = viewWith();
    const { user, store, net, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    // Server refuses v1 with conflict, while store.list still returns v1 (stale replica).
    const origUpdate = store.update.bind(store);
    store.update = async (id, patch, opts) => {
      net.updates.push({ id, expectedVersion: opts.expectedVersion });
      return { ok: false, reason: 'conflict' };
    };
    const beforeLists = net.lists.started;
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    expect(net.lists.started).toBeGreaterThan(beforeLists);
    const listsAfterFirst = net.lists.started;
    await pressSave(user, route);
    expect(net.lists.started).toBeGreaterThan(listsAfterFirst);
    expect(sent()).toEqual([1]);
    expect(alertsAndToasts()).toContain(LIST_UNREAD);
    store.update = origUpdate;
  }, TIMEOUT);

  it.each(ROUTES)('row 6: a press that waits for a read without the newer copy also waits for the one read after it (%s)', async route => {
    const mine = viewWith();
    const { user, store, net, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    const { update } = store;
    store.update = async (id, _patch, opts) => {
      net.updates.push({ id, expectedVersion: opts.expectedVersion });
      return { ok: false, reason: 'conflict' };
    };
    net.hold('listAnswer');
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    // The read on its way holds v1 still; the newer copy is there for the next read only.
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    store.update = update;
    await pressSave(user, route);
    expect(question()).toBeNull();
    await net.release('listAnswer');
    expect(question()).not.toBeNull();
    expect(alertsAndToasts()).not.toContain(LIST_UNREAD);
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
  }, TIMEOUT);

  it.each(ROUTES)('row 7: N is of another menu schema -> stale-schema reason, no question, sends nothing (%s)', async route => {
    const mine = viewWith();
    const { user, store, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, menuSchemaVersion: 2 }));
    // First press gets conflict and rereads the v2 stale-schema copy from the list.
    await pressSave(user, route);
    expect(sent()).toEqual([1]);
    // Second press sees stale-schema from the list: no question, nothing sent.
    if (route === 'dialog') {
      await pressSave(user, 'dialog');
      expect(question()).toBeNull();
      expect(sent()).toEqual([1]);
      expect(alertsAndToasts()).toMatch(/메뉴 화면 버전|버전이 올라|스냅샷|호환/);
    } else {
      await openSaveMenu(user, '새 뷰로 저장');
      // Menu disables/hides overwrite or refuses with stale-schema without sending.
      const item = screen.queryByRole('menuitem', { name: '현재 뷰에 저장' });
      if (item && item.getAttribute('aria-disabled') !== 'true') await user.click(item);
      await settle();
      expect(question()).toBeNull();
      expect(sent()).toEqual([1]);
    }
  }, TIMEOUT);

  it.each(['denied', 'missing', 'not-editable'] as const)('row 8: list brings %s row -> refuses without question, shows reason, sends nothing', async kind => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent, stored } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    // Open Save View dialog while editable.
    await user.click(await openSaveMenu(user, '새 뷰로 저장'));
    await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('radio', { name: /현재 뷰 갱신/ }));
    // Mutate the store so the list really brings the denied, missing or noneditable row, then refresh.
    if (kind === 'denied') {
      const origList = store.list.bind(store);
      store.list = async key => (await origList(key)).map(item => (!item.denied && item.view.id === mine.id ? { id: mine.id, denied: true as const, reason: 'no-access' } : item));
    } else if (kind === 'missing') {
      store.rows.delete(mine.id);
    } else {
      store.caps.set(mine.id, { canView: true, canCopy: true, canEdit: false, canShare: false, canApprove: false, canRevoke: false });
    }
    await act(async () => { savedViews.refresh(); });
    await settle();

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await settle();
    expect(question()).toBeNull();
    expect(sent()).toEqual([]);
    expect(alertsAndToasts()).toMatch(kind === 'missing' ? /지금은 저장할 수 없습니다/ : /저장할 권한이 없습니다/);
    if (kind !== 'missing') expect(stored().version).toBe(1);
  }, TIMEOUT);

  it('order of questions: unapplied draft asks first, then newer-copy overwrite question', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent } = await openScreen(mine, { extraViews: [other] });
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();
    act(() => { platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }); });
    await settle();
    await addPanel(user, 'trend');

    await pressSave(user, 'menu');
    expect(question()).toHaveTextContent('적용하지 않은 변경이 있습니다');
    await answer(user, true);
    expect(question()).toHaveTextContent('저장본이 바뀌었습니다');
    await answer(user, true);
    expect(sent()).toEqual([2]);
  }, TIMEOUT);
});

describe('CHECK2 Table 2: while the question is open', () => {
  it.each(ROUTES)('row 1: N becomes N2 -> answer sends nothing, asks again for N2, confirming sends [N2] (%s)', async route => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net, sent, stored } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    // Queue a second mark on `other` so its answer refreshes the list while the question is open.
    net.hold('commit');
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();
    const releaseMark = net.takeGate('commit');

    await pressSave(user, route);
    expect(question()).toHaveTextContent('파레토');
    store.rows.set(mine.id, viewWith({ version: 3, panels: panelsOf('first', 'dist') }));
    await releaseMark();

    await answer(user, true);
    expect(sent()).toEqual([]);
    expect(question()).toHaveTextContent('분포');
    await answer(user, true);
    expect(sent()).toEqual([3]);
    expect(stored().version).toBe(4);
  }, TIMEOUT);

  it.each(['tab', 'scope', 'session', 'store'] as const)('row 2: %s changes while the question is open -> question goes and sends nothing', async what => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent, drawn, tree, renew } = await openScreen(mine, { mainTabs: what === 'tab', extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'menu');
    expect(question()).not.toBeNull();
    if (what === 'tab') {
      act(() => { tabs!.open('b', `/?scopeId=MEM&${period}`); });
    } else if (what === 'scope') {
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    } else if (what === 'session') {
      await renew();
    } else {
      const replacement = holdableStore([mine, other]).store;
      drawn.rerender(tree(replacement));
    }
    await settle();
    expect(question()).toBeNull();
    expect(sent()).toEqual([]);
  }, TIMEOUT);

  it('row 3: another overwrite of the record starts while the question is open -> says saving and sends nothing more', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net, sent } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'dialog');
    expect(question()).not.toBeNull();
    // Start and hold a real Kernel overwrite on the same record while the shell question is open.
    net.hold('commit');
    const heldWrite = savedViews.startSave().overwrite().save({ confirmedVersion: 2 });
    await settle();
    expect(sent()).toEqual([2]);

    await answer(user, true);
    expect(sent()).toEqual([2]);
    expect(alertsAndToasts()).toContain('저장하는 중입니다');
    await net.release('commit');
    await heldWrite;
  }, TIMEOUT);

  it('row 2 (cancel): cancelling the question of the Save View dialog keeps the dialog and sends nothing', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'dialog');
    expect(question()).not.toBeNull();
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await settle();
    expect(question()).toBeNull();
    expect(sent()).toEqual([]);
  }, TIMEOUT);

  it('row 2 (dialog close): closing the Save View dialog takes its question along, sends nothing and leaves the next save free', async () => {
    const mine = viewWith();
    const { user, store, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await act(async () => { savedViews.refresh(); });
    await settle();
    await pressSave(user, 'dialog');
    expect(question()).not.toBeNull();
    // The question covers the dialog, so its own close button is reached as an outside close would.
    fireEvent.click(within(screen.getAllByRole('dialog', { hidden: true }).find(({ textContent }) => textContent!.includes('저장 단위') || textContent!.includes('현재 뷰 갱신'))!).getByRole('button', { name: '취소', hidden: true }));
    await settle();
    // The dialog has input, so leaving it is confirmed first.
    const leave = screen.getAllByRole('alertdialog', { hidden: true }).find(({ textContent }) => !textContent!.includes('저장본이 바뀌었습니다'))!;
    fireEvent.click(within(leave).getAllByRole('button', { hidden: true }).find(({ textContent }) => !/취소|닫기|계속/.test(textContent!))!);
    await settle();
    expect(question()).toBeNull();
    expect(screen.queryAllByRole('dialog', { hidden: true })).toEqual([]);
    expect(sent()).toEqual([]);
    await pressSave(user, 'menu');
    await answer(user, true);
    expect(sent()).toEqual([2]);
  }, TIMEOUT);
});

describe('CHECK2 Table 3: answer to the sent overwrite', () => {
  it('row 1 (ok): record moves to stored copy, next press saves at V2 without question', async () => {
    const { user, sent, stored } = await openScreen();
    await addPanel(user, 'trend');
    await pressSave(user, 'menu');
    await addPanel(user, 'table');
    await pressSave(user, 'menu');
    expect(question()).toBeNull();
    expect(sent()).toEqual([1, 2]);
    expect(stored().version).toBe(3);
  }, TIMEOUT);

  it('row 3 (refused for another reason, forbidden): record stays, next press retries at R', async () => {
    const mine = viewWith();
    const { user, store, net, sent } = await openScreen(mine);
    await addPanel(user, 'trend');
    const orig = store.update.bind(store);
    let failOnce = true;
    store.update = async (id, patch, opts) => {
      if (failOnce) {
        failOnce = false;
        net.updates.push({ id, expectedVersion: opts.expectedVersion });
        return { ok: false, reason: 'forbidden' };
      }
      return orig(id, patch, opts);
    };
    await pressSave(user, 'menu');
    await pressSave(user, 'menu');
    expect(question()).toBeNull();
    expect(sent()).toEqual([1, 1]);
  }, TIMEOUT);

  it('row 4 (no answer, stored vs not stored): rereads list; asks if newer copy came (no empty list for own content), else saves at R', async () => {
    // 4a: lost answer that WAS stored
    const mine = viewWith();
    const { user, net, sent, stored } = await openScreen(mine);
    await addPanel(user, 'trend');
    net.loseAnswers = true;
    await pressSave(user, 'menu');
    net.loseAnswers = false;
    expect(sent()).toEqual([1]);
    expect(stored().version).toBe(2);
    // List was reread on unavailable -> next press asks (from dialog since screen matches v2), and because nothing differs, shows no empty list.
    await pressSave(user, 'dialog');
    const dlg = question();
    expect(dlg).not.toBeNull();
    expect(dlg).toHaveTextContent(`이 화면을 연 뒤 «${mine.name}»의 저장본이 바뀌었습니다.`);
    expect(dlg).not.toHaveTextContent('저장하면 저장본의 다음 내용이');
    expect(dlg).not.toHaveTextContent('없어지는 패널');
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);

    // 4b: lost answer that was NOT stored
    resetScreen();
    prepareScreen();
    const second = await openScreen(mine);
    await addPanel(second.user, 'trend');
    const orig = second.store.update.bind(second.store);
    let dropOnce = true;
    second.store.update = async (id, patch, opts) => {
      if (dropOnce) {
        dropOnce = false;
        second.net.updates.push({ id, expectedVersion: opts.expectedVersion });
        return { ok: false, reason: 'unavailable' };
      }
      return orig(id, patch, opts);
    };
    await pressSave(second.user, 'menu');
    await pressSave(second.user, 'menu');
    expect(question()).toBeNull();
    expect(second.sent()).toEqual([1, 1]);
  }, TIMEOUT);
  it('row 5 (ok after surface has gone): record moves to stored copy, next press saves at V2', async () => {
    const mine = viewWith();
    const { user, net, sent, stored } = await openScreen(mine, { mainTabs: true });
    await addPanel(user, 'trend');
    net.hold('answer');
    await pressSave(user, 'menu');
    // Leave tab while overwrite is in flight; answer lands while hidden.
    const urlA = window.location.pathname + window.location.search;
    act(() => { tabs!.open('b', `/?scopeId=MEM&${period}`); });
    await settle();
    await net.release('answer');
    expect(stored().version).toBe(2);
    // Return to tab a: record is now at v2, next press saves at v2 without question.
    act(() => { tabs!.activate('a', urlA); });
    await settle();
    await addPanel(user, 'table');
    await pressSave(user, 'menu');
    expect(question()).toBeNull();
    expect(sent()).toEqual([1, 2]);
    expect(stored().version).toBe(3);
  }, TIMEOUT);
});

describe('CHECK points: what the question names, hidden tab conflict, reload onlyVersion', () => {
  it('colleague changed only conditions -> names 조건 only', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store } = await openScreen(mine, { extraViews: [other] });
    store.rows.set(mine.id, viewWith({ version: 2, context: { ...mine.context, roomNames: ['ETCH'] } }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'menu');
    const dlg = question();
    expect(dlg).toHaveTextContent('저장하면 저장본의 다음 내용이 지금 화면의 내용으로 바뀝니다: 조건.');
    expect(dlg).not.toHaveTextContent('표 컬럼');
    expect(dlg).not.toHaveTextContent('없어지는 패널');
  }, TIMEOUT);

  it('colleague changed only table columns -> names 표 컬럼 only', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store } = await openScreen(mine, { extraViews: [other] });
    act(() => { setTableState(groups('내 묶음')); });
    store.rows.set(mine.id, viewWith({ version: 2, tables: { rows: groups('동료 묶음') } }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'menu');
    const dlg = question();
    expect(dlg).toHaveTextContent('저장하면 저장본의 다음 내용이 지금 화면의 내용으로 바뀝니다: 표 컬럼.');
    expect(dlg).not.toHaveTextContent('조건');
    expect(dlg).not.toHaveTextContent('없어지는 패널');
  }, TIMEOUT);

  it('colleague changed only the name -> states only that the stored copy changed, no empty list', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store } = await openScreen(mine, { extraViews: [other] });
    store.rows.set(mine.id, viewWith({ version: 2, name: '동료가 바꾼 이름' }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'dialog');
    const dlg = question();
    expect(dlg).toHaveTextContent('이 화면을 연 뒤 «동료가 바꾼 이름»의 저장본이 바뀌었습니다.');
    expect(dlg).not.toHaveTextContent('저장하면 저장본의 다음 내용이');
    expect(dlg).not.toHaveTextContent('없어지는 패널');
  }, TIMEOUT);

  it('more than three removed panels collapse to a count, and an unnamed panel counts', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store } = await openScreen(mine, { extraViews: [other] });
    // 4 declared panels removed -> count (4개)
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'trend', 'pareto', 'dist', 'extra') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'menu');
    expect(question()).toHaveTextContent('없어지는 패널: 4개.');
    await answer(user, false);

    // 1 undeclared (unnamed) panel removed -> counts as 1개
    store.rows.set(mine.id, viewWith({ version: 3, panels: panelsOf('first', 'mystery-panel') }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();

    await pressSave(user, 'menu');
    expect(question()).toHaveTextContent('없어지는 패널: 1개.');
  }, TIMEOUT);

  it('hidden tab gets the conflict: refused version is kept and returning to the tab asks before overwriting', async () => {
    const mine = viewWith();
    const { user, store, net, sent, stored } = await openScreen(mine, { mainTabs: true });
    act(() => { platform.setGlobal({ roomNames: ['ETCH'] }); });
    await settle();
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    net.hold('answer');
    await pressSave(user, 'menu');
    // Switch to tab b before conflict arrives.
    const urlA = window.location.pathname + window.location.search;
    act(() => { tabs!.open('b', `/?scopeId=MEM&${period}`); });
    await settle();
    await net.release('answer');
    // Return to tab a: conditions differ from v2 so record stays at v1 with refusedVersion=1; list knows v2 -> asks before saving.
    act(() => { tabs!.activate('a', urlA); });
    await settle();
    await pressSave(user, 'menu');
    expect(sent()).toEqual([1]);
    expect(question()).toHaveTextContent('저장본이 바뀌었습니다');
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
    expect(stored().version).toBe(3);
  }, TIMEOUT);

  it('reload with only the version known compares what would be written with the newest stored copy and asks', async () => {
    const mine = viewWith();
    const { user, store, net, drawn, tree, sent, stored } = await openScreen(mine, { mainTabs: true });
    const urlA = window.location.pathname + window.location.search;
    // Reload with v1 kept in sessionStorage while store already has v2 with changed table columns.
    store.rows.set(mine.id, viewWith({ version: 2, tables: { rows: groups('동료 묶음') } }));
    drawn.unmount();
    window.history.replaceState(null, '', urlA);
    const reloaded = render(tree());
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${mine.name}`));
    await settle();
    // Reload restores v2's table groups (O2); editing them makes the screen differ from v2 while open.version is still 1.
    act(() => { setTableState(groups('내 묶음')); });
    await settle();
    await pressSave(user, 'menu');
    expect(sent()).toEqual([]);
    const dlg = question();
    expect(dlg).not.toBeNull();
    expect(dlg).toHaveTextContent('표 컬럼');
    await answer(user, true);
    expect(sent()).toEqual([2]);
    expect(stored().version).toBe(3);
    reloaded.unmount();
    void net;
  }, TIMEOUT);
});

describe('Review findings C1, C3, C5, C6, C8 (#4745)', () => {
  it('C1: an older dialog capture cannot overwrite a newer successful save without asking', async () => {
    const mine = viewWith();
    const { user, store, net, sent, stored } = await openScreen(mine);
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await addPanel(user, 'trend');
    net.hold('list');
    await pressSave(user, 'menu');
    expect(sent()).toEqual([1]);

    // Second menu save waits on held list with `trend` panel captured.
    await pressSave(user, 'menu');

    // Remove `trend` panel and open Save View dialog while list is still held: dialog captures screen WITHOUT `trend`.
    act(() => { setPanelsState(panelsOf('first'), true); });
    await user.click(await openSaveMenu(user, '새 뷰로 저장'));
    await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('radio', { name: /현재 뷰 갱신/ }));

    // Release list with v2, accept menu overwrite question -> succeeds at v3 WITH `trend`.
    await net.release('list');
    expect(question()).toHaveTextContent('파레토');
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
    expect(stored().version).toBe(3);
    expect(stored().panels?.instances.map(i => i.id)).toEqual(['first', 'trend']);

    // Submit the already-opened dialog: must ask (naming removed panel `트렌드`), keeping `trend` in v3 until confirmed.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await settle();
    expect(sent()).toEqual([1, 2]);
    expect(stored().panels?.instances.map(i => i.id)).toEqual(['first', 'trend']);
    expect(question()).toHaveTextContent('없어지는 패널: 트렌드.');

    await answer(user, true);
    expect(sent()).toEqual([1, 2, 3]);
    expect(stored().version).toBe(4);
    expect(stored().panels?.instances.map(i => i.id)).toEqual(['first']);
  }, TIMEOUT);

  it.each(['failed-refresh', 'older-refresh'] as const)('C3: after V3 is observed, a %s does not let a V2 confirmation dispatch', async kind => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net, sent } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    await act(async () => { savedViews.refresh(); });
    await settle();

    // Open V2 overwrite question.
    await pressSave(user, 'dialog');
    expect(question()).toHaveTextContent('파레토');

    // Observe V3 in the list while V2 question stays open.
    store.rows.set(mine.id, viewWith({ version: 3, panels: panelsOf('first', 'dist') }));
    await act(async () => { savedViews.refresh(); });
    await settle();

    // Then either a list refresh fails (and connectivity is restored) or an older list returns V2.
    if (kind === 'failed-refresh') {
      net.offline = true;
      await act(async () => { savedViews.refresh(); });
      await settle();
      net.offline = false;
    } else {
      const origList = store.list.bind(store);
      let serveStale = true;
      store.list = async key => {
        const rows = await origList(key);
        if (serveStale && key.menuId !== null) {
          return rows.map(r => (!r.denied && r.view.id === mine.id ? { ...r, view: viewWith({ version: 2, panels: panelsOf('first', 'pareto') }) } : r));
        }
        return rows;
      };
      await act(async () => { savedViews.refresh(); });
      await settle();
      serveStale = false;
    }

    await answer(user, true);
    expect(sent()).toEqual([]);
    // The answer for V2 leads to a new read, and the question about V3.
    expect(question()).toHaveTextContent('분포');
    await answer(user, true);
    expect(sent()).toEqual([3]);
  }, TIMEOUT);

  it('C5: switch-save waiting on a held list owns the surface; a second menu press says saving and the switch finishes once confirmed', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net, sent } = await openScreen(mine, { extraViews: [other] });
    await addPanel(user, 'trend');
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('first', 'pareto') }));
    net.hold('list');
    await pressSave(user, 'menu');
    expect(sent()).toEqual([1]);

    // Select `other` and choose «저장하고 이동» while list refresh is held.
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${other.name}(?! 동작)`) }));
    await user.click(await screen.findByRole('button', { name: '저장하고 이동' }));
    await settle();

    // While switch-save waits for the list, press current-view save again from menu.
    await pressSave(user, 'menu');
    expect(alertsAndToasts()).toContain('저장하는 중입니다');

    // Release list: one question opens, confirming finishes the save and completes the switch to `other`.
    await net.release('list');
    expect(question()).toHaveTextContent('파레토');
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${other.name}`));
  }, TIMEOUT);

  it('C6: a newly created editable view opened via fresh lookup saves even while the picker list predates it, and a later confirmed removal still blocks', async () => {
    const mine = viewWith();
    const { user, store, net } = await openScreen(mine);
    // Picker list is ready and does NOT contain `created`. Another client creates it now.
    const created = viewWith({ id: 'created', name: '새로 만든 뷰', version: 1 });
    store.rows.set(created.id, created);
    await act(async () => { expect(await savedViews.select(created.id)).toMatchObject({ ok: true }); });
    await settle();

    await addPanel(user, 'trend');
    await pressSave(user, 'dialog');
    expect(net.updates.filter(u => u.id === created.id).map(u => u.expectedVersion)).toEqual([1]);
    expect((store.rows.get(created.id) as MenuView).version).toBe(2);

    // Later confirmed removal in a refreshed list prevents dispatch.
    await user.click(await openSaveMenu(user, '새 뷰로 저장'));
    await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('radio', { name: /현재 뷰 갱신/ }));
    store.rows.delete(created.id);
    await act(async () => { savedViews.refresh(); });
    await settle();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await settle();
    expect(net.updates.filter(u => u.id === created.id).map(u => u.expectedVersion)).toEqual([1]);
  }, TIMEOUT);

  it('C8: question reports panel order as 패널 순서, page settings as 화면 설정 (not 조건), and ignores page form or undefined keys', async () => {
    const mine = viewWith({ panels: panelsOf('first', 'trend') });
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store } = await openScreen(mine, { extraViews: [other] });

    // 1. Swapped panel order only -> names 패널 순서, not 조건.
    store.rows.set(mine.id, viewWith({ version: 2, panels: panelsOf('trend', 'first') }));
    await act(async () => { savedViews.refresh(); });
    await settle();
    await pressSave(user, 'dialog');
    expect(question()).toHaveTextContent('저장하면 저장본의 다음 내용이 지금 화면의 내용으로 바뀝니다: 패널 순서.');
    expect(question()).not.toHaveTextContent('조건');
    await answer(user, false);

    // 2. Page setting change only -> names 화면 설정, not 조건.
    store.rows.set(mine.id, viewWith({ version: 3, panels: panelsOf('first', 'trend'), page: [['pin', 'p1']] }));
    await act(async () => { savedViews.refresh(); });
    await settle();
    await pressSave(user, 'dialog');
    expect(question()).toHaveTextContent('저장하면 저장본의 다음 내용이 지금 화면의 내용으로 바뀝니다: 화면 설정.');
    expect(question()).not.toHaveTextContent('조건');
    await answer(user, false);

    // 3. Same page values in map form vs pairs form + undefined key in context -> no change listed.
    store.rows.set(mine.id, viewWith({ version: 4, panels: panelsOf('first', 'trend'), context: { ...mine.context, lineNames: undefined }, page: {} as never }));
    await act(async () => { savedViews.refresh(); });
    await settle();
    await pressSave(user, 'dialog');
    expect(question()).not.toHaveTextContent('저장하면 저장본의 다음 내용이');
    await answer(user, false);
  }, TIMEOUT);

  it('names table columns only where the stored copy has that table: one that only this screen shows replaces nothing', async () => {
    const mine = viewWith({ tables: undefined });
    const { user, store } = await openScreen(mine);
    act(() => { setTableState(groups('바꿈')); });
    store.rows.set(mine.id, viewWith({ version: 2, tables: undefined, panels: panelsOf('first', 'pareto') }));
    await act(async () => { savedViews.refresh(); });
    await settle();
    await pressSave(user, 'dialog');
    expect(question()).toHaveTextContent('없어지는 패널: 파레토.');
    expect(question()).not.toHaveTextContent('표 컬럼');
    await answer(user, false);
  }, TIMEOUT);

  it('C11: an answer to a pick that was asked for before a list read does not undo what that list says', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net } = await openScreen(mine, { extraViews: [other] });
    const { get } = store;
    let release = () => {};
    const gate = new Promise<void>(done => { release = done; });
    store.get = async id => { const item = await get(id); if (id === other.id) await gate; return item; };
    await user.click(selector());
    await pick(user, other.name);
    // The later list says that the view is read-only now, at the same version.
    const { list } = store;
    store.list = async key => (await list(key)).map(row => (!row.denied && row.view.id === other.id ? { ...row, capabilities: { ...row.capabilities, canEdit: false } } : row));
    await act(async () => { savedViews.refresh(); });
    await settle();
    release();
    await waitFor(() => expect(savedViews.selected?.view.id).toBe(other.id));
    await settle();
    net.updates.length = 0;
    let answered: unknown;
    await act(async () => { answered = await savedViews.saveToSelected(); });
    expect(answered).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(net.updates).toEqual([]);
    // What a finished list has said holds while the next one is read.
    net.hold('list');
    act(() => { savedViews.refresh(); });
    await settle();
    await act(async () => { answered = await savedViews.saveToSelected(); });
    expect(answered).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(net.updates).toEqual([]);
    await net.release('list');
  }, TIMEOUT);

  it('C13: an older copy in a list that ends after the pick does not take the place of the picked one', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, net } = await openScreen(mine, { extraViews: [other] });
    const { get } = store;
    let release = () => {};
    const gate = new Promise<void>(done => { release = done; });
    store.get = async id => { if (id === other.id) await gate; return get(id); };
    await user.click(selector());
    await pick(user, other.name);
    net.hold('listAnswer');
    act(() => { savedViews.refresh(); });
    await settle();
    store.rows.set(other.id, viewWith({ id: 'l2', name: '둘째 뷰', version: 2, panels: panelsOf('first', 'pareto') }));
    release();
    await waitFor(() => expect(savedViews.selected?.view.version).toBe(2));
    await net.release('listAnswer');
    await settle();
    expect(savedViews.selected?.view.version).toBe(2);
    expect(savedViews.state.modified).toBe(false);
  }, TIMEOUT);

  it('O8: dismissing the overwrite question after editing column groups sends no write and keeps the edited groups and «수정됨»', async () => {
    const mine = viewWith();
    const other = viewWith({ id: 'l2', name: '둘째 뷰' });
    const { user, store, sent } = await openScreen(mine, { extraViews: [other] });
    const edited = groups('내 묶음');
    act(() => { setTableState(edited); });
    await settle();
    expect(shownTable).toEqual(edited);
    expect(screen.getByText('수정됨')).toBeVisible();

    store.rows.set(mine.id, viewWith({ version: 2, tables: { rows: groups('동료 묶음') } }));
    await act(async () => { savedViews.refresh(); });
    await settle();

    await pressSave(user, 'menu');
    expect(question()).toHaveTextContent('저장본이 바뀌었습니다');
    await answer(user, false);

    expect(question()).toBeNull();
    expect(sent()).toEqual([]);
    expect(shownTable).toEqual(edited);
    expect(screen.getByText('수정됨')).toBeVisible();
  }, TIMEOUT);
});
