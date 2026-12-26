import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MenuViewPanels, SavedView } from '@ap/contracts';
import { panelSlots, useWorkspacePanels } from '@ap/components';
import { createRegistry, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform, useSavedViews, type SavedViews } from '@ap/kernel/host';
import { testAdapter, testSavedView as viewOf } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { GROUPS, L1, baseSupport, holdableStore, menu, mountScreen, period, pick, prepareScreen, registry, resetScreen, selector, session, settle, startShare } from './test-support';

beforeEach(prepareScreen);
afterEach(resetScreen);

const TIMEOUT = 15_000;
const LOADING_REASON = '뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.';
const FAILED_REASON = '뷰의 패널을 다시 불러오지 못했습니다. 뷰 목록에서 다시 시도하거나 뷰를 다시 여세요.';

const panelsOf = (...ids: string[]): MenuViewPanels => ({
  version: 1,
  instances: ids.map(id => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] })),
});
type MenuView = Extract<ReturnType<typeof viewOf>, { kind: 'menu-view' }>;
const viewWith = (over: Partial<MenuView>) => viewOf({ ...L1, panels: panelsOf('first'), savedScopeId: 'MEM', ...over } as never) as MenuView;
const mine = viewWith({});
const other = viewWith({ id: 'l2', name: '둘째 뷰' });
const condSet: SavedView = {
  id: 'cs1',
  schemaVersion: 1,
  kind: 'condition-set',
  name: '조건 뷰',
  ownerId: 'u1',
  version: 1,
  updatedAt: 0,
  context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] },
  savedScopeId: 'MEM',
  visibility: { kind: 'private' },
  approval: 'none',
};

let platform: ReturnType<typeof useHostPlatform>;
let savedViews: SavedViews;
let heldByViewId: string | null = null;

function Panels({ withPanels = true }: { withPanels?: boolean }) {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  savedViews = useSavedViews();
  const { revision } = platform;
  const start = (value: MenuViewPanels | null, heldBy: string | null = null) => ({ value, made: false, revision, lifetime: {}, heldBy });
  const [state, setState] = useState(() => start(null));
  if (state.revision !== revision) setState(start(null));
  heldByViewId = state.heldBy;
  useSavedViewPanels({
    value: state.value,
    lifetime: state.lifetime,
    unsaved: state.made ? 'easy' : null,
    current: () => ({ viewId: state.heldBy, heldBy: state.heldBy, unsaved: state.made ? 'easy' : null }),
    onOpen: (outcome, viewId) => setState(start(outcome === 'unreadable' ? null : outcome as MenuViewPanels | null, viewId ?? null)),
    onViewIdChange: (viewId, saved) => {
      setState(now => ({ ...now, heldBy: viewId, ...(saved ? { made: false } : {}) }));
    },
  });
  if (!withPanels) return null;
  const shown = state.value?.instances.map(({ id }) => id) ?? [];
  return <>
    <p>패널: {shown.join() || '선언'}</p>
    {['trend', 'table'].map(id => <button key={id} type="button" onClick={() => setState(now => ({ ...now, made: true, value: panelsOf(...shown, id) }))}>{id} 추가</button>)}
  </>;
}

function NoPanels() {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  savedViews = useSavedViews();
  return <p>패널 없음</p>;
}

const shows = (...ids: string[]) => screen.findByText(`패널: ${ids.join() || '선언'}`);
type User = ReturnType<typeof userEvent.setup>;

async function open(view: SavedView = mine, { withPanels = true, scopeId = 'MEM', extraViews = [other] as SavedView[] } = {}) {
  const user = userEvent.setup();
  const { store, net } = holdableStore([view, ...extraViews]);
  store.groups = GROUPS;
  const listeners = new Set<() => void>();
  const menus = createRegistry({
    spaces: registry.spaces,
    groups: registry.groups,
    menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
  });
  mountScreen(
    store,
    `/?scopeId=${scopeId}&${period}`,
    <>{withPanels ? <Panels /> : <NoPanels />}<GlobalContextBar /></>,
    menus,
    testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }),
  );
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await user.click(selector());
  await pick(user, view.name);
  await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${view.name}`));
  await settle();
  return {
    user, store, net,
    renew: async () => {
      act(() => { listeners.forEach(listener => listener()); });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await settle();
    },
    stored: () => store.rows.get(view.id) as MenuView,
  };
}

const add = (user: User, id: 'trend' | 'table') => user.click(screen.getByRole('button', { name: `${id} 추가` }));
const openSaveMenu = async (user: User, item: string) => {
  await user.click(screen.getByRole('button', { name: '저장' }));
  return screen.findByRole('menuitem', { name: item });
};

describe('case 3: «save as new view» after a renewal, before the panels of the view are back', () => {
  async function renewed(read: 'running' | 'failed', view: SavedView = mine, opts?: { withPanels?: boolean }) {
    const screenOf = await open(view, opts);
    const { net, renew } = screenOf;
    if (read === 'running') net.hold('list'); else net.offline = true;
    await renew();
    if (opts?.withPanels !== false) await shows();
    return screenOf;
  }
  const copies = (rows: Iterable<unknown>) => ([...rows] as SavedView[]).filter(({ id }) => id !== mine.id && id !== other.id && id !== condSet.id);
  /** A person's way to a private copy, as far as the screen lets them go. `beforeSubmit` happens while the named dialog is open. */
  async function saveCopy(user: User, beforeSubmit = async () => {}) {
    const item = await openSaveMenu(user, '새 뷰로 저장');
    if (item.getAttribute('aria-disabled') === 'true') { await user.keyboard('{Escape}'); return; }
    await user.click(item);
    await settle();
    const dialog = screen.queryByRole('dialog', { name: '뷰 저장' });
    if (!dialog) return;
    await user.type(within(dialog).getByLabelText('뷰 이름'), '복사본');
    await beforeSubmit();
    const submit = screen.queryByRole('dialog', { name: '뷰 저장' }) && within(screen.getByRole('dialog', { name: '뷰 저장' })).getByRole('button', { name: '저장' });
    if (submit) await user.click(submit);
    await settle();
  }
  /** The same with the share step. A step the screen no longer offers ends it. */
  async function shareCopy(user: User) {
    const item = await openSaveMenu(user, '새 뷰로 저장');
    const allowed = item.getAttribute('aria-disabled') !== 'true';
    await user.keyboard('{Escape}');
    if (!allowed) return;
    const picker = await startShare(user, '복사본').catch(() => null);
    if (picker) await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await settle();
  }
  const WAYS = [['private', saveCopy], ['share', shareCopy]] as const;
  const CASES = WAYS.flatMap(([way, copy]) => (['running', 'failed'] as const).map(read => [way, read, copy] as const));

  it.each(CASES)('wanted: no new view is ever stored without them (%s, read %s)', async (_way, read, copy) => {
    const { user, store, net } = await renewed(read);
    await copy(user);
    net.offline = false;
    await net.release('list');
    for (const made of copies(store.rows.values())) expect((made as MenuView).panels).toEqual(mine.panels);
  }, TIMEOUT);

  it('wanted: a dialog opened too early does not store a view without them once they are back', async () => {
    const { user, store, net } = await renewed('running');
    await saveCopy(user, async () => { await net.release('list'); await shows('first'); });
    for (const made of copies(store.rows.values())) expect((made as MenuView).panels).toEqual(mine.panels);
  }, TIMEOUT);

  it.each(WAYS)('once the panels are back a new view holds them (%s)', async (_way, copy) => {
    const { user, store, net } = await renewed('running');
    await net.release('list');
    await shows('first');
    await copy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
  }, TIMEOUT);

  it.each([
    ['running', LOADING_REASON],
    ['failed', FAILED_REASON],
  ] as const)('shows the save-block reason in the menu when the renewal list is %s', async (read, reason) => {
    const { user } = await renewed(read);
    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(reason)).toBeVisible();
  }, TIMEOUT);

  it('ends the block after a failed read is retried and succeeds, and saves the restored panels', async () => {
    const { user, store, net } = await renewed('failed');
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    await user.click(selector());
    net.offline = false;
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    await shows('first');
    await user.keyboard('{Escape}');

    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
  }, TIMEOUT);

  it('allows saving panels made since the renewal as a new view', async () => {
    const { user, store, net } = await renewed('running');
    await add(user, 'trend');
    await shows('trend');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: panelsOf('trend') }]);
    await net.release('list');
  }, TIMEOUT);

  it('stays allowed when a condition set is open during renewal', async () => {
    const { user, store, net } = await renewed('running', condSet);
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본' }]);
    await net.release('list');
  }, TIMEOUT);

  it('stays allowed on a screen without panels during renewal', async () => {
    const { user, store, net } = await renewed('running', mine, { withPanels: false });
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본' }]);
    await net.release('list');
  }, TIMEOUT);

  it('refuses direct saveAs of a menu-view while blocked (and even if startSave was taken too early), but allows a condition-set', async () => {
    const { store, net } = await renewed('running');
    const earlyStart = savedViews.startSave();
    expect(earlyStart.refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    let menuRes: unknown;
    await act(async () => { menuRes = await savedViews.saveAs({ name: '차단됨', kind: 'menu-view' }); });
    expect(menuRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    let condRes: unknown;
    await act(async () => { condRes = await savedViews.saveAs({ name: '직접 조건', kind: 'condition-set' }); });
    expect(condRes).toMatchObject({ ok: true });

    // Even after the list finishes and panels come back, the too-early startSave still refuses menu-view saveAs.
    await net.release('list');
    await act(async () => { menuRes = await earlyStart.saveAs({ name: '늦은 시작', kind: 'menu-view' }); });
    expect(menuRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(copies(store.rows.values()).filter(v => v.kind === 'menu-view')).toEqual([]);
  }, TIMEOUT);
});

describe('C6: freshly opened view by ID before the list holds it', () => {
  it.each(['list-before-pick', 'list-ends-after-pick'] as const)('uses the selected entry in the selector, keeps panels attached, and saves via menu and dialog (%s)', async order => {
    const { user, store, net } = await open();
    const created = viewWith({ id: 'created', name: '새로 만든 뷰', version: 1, panels: panelsOf('first') });

    if (order === 'list-ends-after-pick') {
      // List starts BEFORE `created` exists, and its answer is held until after the pick finishes.
      net.hold('listAnswer');
      act(() => { savedViews.refresh(); });
      await settle();
    }

    store.rows.set(created.id, created);
    await act(async () => { expect(await savedViews.select(created.id)).toMatchObject({ ok: true }); });
    await settle();
    expect(heldByViewId).toBe(created.id);

    if (order === 'list-ends-after-pick') {
      await net.release('listAnswer');
      await settle();
      // The older list that omitted `created` must NOT detach its panels or drop its selection.
      expect(heldByViewId).toBe(created.id);
    }

    expect(selector()).toHaveAccessibleName(`저장된 뷰: ${created.name}`);
    // Switch discard dialog also offers «저장하고 이동» for the freshly opened view.
    await add(user, 'trend');
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${other.name}(?! 동작)`) }));
    expect(await screen.findByRole('button', { name: '저장하고 이동' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '취소' }));
    await settle();

    // Menu save entry («현재 뷰에 저장») is offered and works.
    const menuSave = await openSaveMenu(user, '현재 뷰에 저장');
    expect(menuSave).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(menuSave);
    await settle();
    expect(net.updates.filter(u => u.id === created.id).map(u => u.expectedVersion)).toEqual([1]);
    expect((store.rows.get(created.id) as MenuView).version).toBe(2);

    // Dialog save entry («현재 뷰 갱신») is also offered and works.
    await add(user, 'table');
    await user.click(await openSaveMenu(user, '새 뷰로 저장'));
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.click(within(dialog).getByRole('radio', { name: /현재 뷰 갱신/ }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await settle();
    expect(net.updates.filter(u => u.id === created.id).map(u => u.expectedVersion)).toEqual([1, 2]);
    expect((store.rows.get(created.id) as MenuView).version).toBe(3);

    // A later list that denies the view wins: clears selection, detaches panels, and removes «현재 뷰에 저장».
    const origList = store.list.bind(store);
    store.list = async key => (await origList(key)).map(row => (!row.denied && row.view.id === created.id ? { id: created.id, denied: true, reason: '권한 없음' } : row));
    await act(async () => { savedViews.refresh(); });
    await settle();
    expect(savedViews.selected).toBeNull();
    expect(heldByViewId).toBeNull();
    await openSaveMenu(user, '새 뷰로 저장');
    expect(screen.queryByRole('menuitem', { name: '현재 뷰에 저장' })).toBeNull();
  }, TIMEOUT);
});

describe('case 3 with shared workspace (useWorkspacePanels): handed out after renewal', () => {
  const RULES = panelSlots({
    source: { panel: 'bars', reserved: 'held-source' },
    keep: { query: 'pinned', depth: 'held' },
    panels: { bars: {}, first: {} },
  });

  function WorkspaceScreen() {
    useSavedViewSupport(baseSupport);
    platform = useHostPlatform();
    savedViews = useSavedViews();
    const ws = useWorkspacePanels(RULES);
    return <p>워크스페이스 패널: {ws.open.map(p => p.slot).join(',')}</p>;
  }

  it('once the renewal list answers, the shared workspace takes the handed panels before a person can save a new view', async () => {
    const user = userEvent.setup();
    const { store, net } = holdableStore([mine, other]);
    store.groups = GROUPS;
    const listeners = new Set<() => void>();
    const menus = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
    });
    mountScreen(
      store,
      `/?scopeId=MEM&${period}`,
      <><WorkspaceScreen /><GlobalContextBar /></>,
      menus,
      testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }),
    );
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, mine.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${mine.name}`));
    await settle();

    // Renew with list held -> save as new view is blocked.
    net.hold('list');
    act(() => { listeners.forEach(listener => listener()); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await settle();
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    // Release list -> workspace takes the handed panels and a new view stores them (not null).
    await net.release('list');
    await settle();
    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.type(within(dialog).getByLabelText('뷰 이름'), '워크스페이스 복사본');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await settle();
    const made = ([...store.rows.values()] as MenuView[]).find(v => v.name === '워크스페이스 복사본');
    expect(made?.panels).toEqual(mine.panels);
  }, TIMEOUT);
});
