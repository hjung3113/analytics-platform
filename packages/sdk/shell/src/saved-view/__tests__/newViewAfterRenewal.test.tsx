import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MenuViewPanels, SavedView } from '@ap/contracts';
import { panelSlots, useWorkspacePanels } from '@ap/components';
import { createRegistry, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform, useMainTab, useMyMenus, useSavedViews, type SavedViews } from '@ap/kernel/host';
import { testAdapter, testSavedView as viewOf } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { GROUPS, L1, baseSupport, gateOf, holdableStore, menu, mountScreen, period, pick, prepareScreen, registry, resetScreen, selector, session, settle, startShare, toasts } from './test-support';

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
const mine = viewWith({ myMenu: true });
const other = viewWith({ id: 'l2', name: '둘째 뷰', panels: panelsOf('second') });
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
let myMenus: ReturnType<typeof useMyMenus>;
let heldByViewId: string | null = null;
let setSlotBlock: (reason: string | undefined) => void = () => {};

function Panels({ withPanels = true }: { withPanels?: boolean }) {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  savedViews = useSavedViews();
  myMenus = useMyMenus();
  const { revision, global: { scopeId } } = platform;
  const start = (value: MenuViewPanels | null, heldBy: string | null = null) => ({ value, made: false, revision, scopeId, lifetime: {}, heldBy });
  const [state, setState] = useState(() => start(null));
  const [slotBlock, updateSlotBlock] = useState<string | undefined>(undefined);
  setSlotBlock = updateSlotBlock;
  if (state.revision !== revision || state.scopeId !== scopeId) setState(start(null));
  heldByViewId = state.heldBy;
  useSavedViewPanels({
    value: state.value,
    lifetime: state.lifetime,
    unsaved: state.made ? 'easy' : null,
    saveBlocked: slotBlock,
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
    <button type="button" onClick={() => setState(now => ({ ...now, made: false, value: null, heldBy: null }))}>패널 비우기</button>
  </>;
}

function NoPanels() {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  savedViews = useSavedViews();
  return <p>패널 없음</p>;
}

/** Body gated on Scope `valid`, matching `PlatformPage`. */
function GatedBody({ withPanels = true }: { withPanels?: boolean }) {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  savedViews = useSavedViews();
  myMenus = useMyMenus();
  if (platform.scope.status !== 'valid') return <p>Scope 확인 중</p>;
  return withPanels ? <Panels /> : <NoPanels />;
}

const shows = (...ids: string[]) => screen.findByText(`패널: ${ids.join() || '선언'}`);
type User = ReturnType<typeof userEvent.setup>;

async function openGated(view: SavedView | null = mine, { withPanels = true, scopeId = 'MEM' as string | null, extraViews = [other] as SavedView[], reloadId = null as string | null, holdInitial = false, holdInitialScope }: { withPanels?: boolean; scopeId?: string | null; extraViews?: SavedView[]; reloadId?: string | null; holdInitial?: boolean; holdInitialScope?: boolean } = {}) {
  const holdScopeInit = holdInitialScope ?? holdInitial;
  const user = userEvent.setup();
  const initialRows = view ? [view, ...extraViews] : extraViews;
  const { store, net } = holdableStore(initialRows);
  store.groups = GROUPS;
  const listeners = new Set<() => void>();
  let scopeGate: ReturnType<typeof gateOf> | null = null;
  let scopeFailNext = false;
  if (reloadId !== null) {
    window.sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'home'])}`, reloadId);
  }
  if (holdScopeInit) scopeGate = gateOf();
  if (holdInitial) net.hold('list');
  const baseAdapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const origValidate = baseAdapter.validateScope.bind(baseAdapter);
  const adapter = {
    ...baseAdapter,
    validateScope: async (id: string, signal?: AbortSignal) => {
      if (scopeGate) await scopeGate.promise;
      if (scopeFailNext) {
        scopeFailNext = false;
        throw new Error('scope validation failed');
      }
      return origValidate(id, signal);
    },
  };
  const menus = createRegistry({
    spaces: registry.spaces,
    groups: registry.groups,
    menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
  });
  const url = `/?${scopeId !== null ? `scopeId=${scopeId}&` : ''}${period}${reloadId !== null && scopeId !== null ? '&roomNames=PHOTO' : ''}`;
  mountScreen(
    store,
    url,
    <><GatedBody withPanels={withPanels} /><GlobalContextBar /></>,
    menus,
    adapter,
  );
  if (holdInitial || scopeId === null) {
    await settle();
  } else {
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    if (view !== null) {
      await user.click(selector());
      await pick(user, view.name);
      await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${view.name}`));
    }
    await settle();
  }
  return {
    user, store, net,
    holdScope: () => { scopeGate = gateOf(); },
    failScope: async () => {
      const gate = scopeGate;
      scopeGate = null;
      scopeFailNext = true;
      gate?.release();
      await waitFor(() => expect(platform.scope.status).toBe('error'));
      await settle();
    },
    releaseScope: async () => {
      const gate = scopeGate;
      scopeGate = null;
      gate?.release();
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await settle();
    },
    renew: async ({ waitValid = true } = {}) => {
      act(() => { listeners.forEach(listener => listener()); });
      if (waitValid) await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await settle();
    },
  };
}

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

describe('case 3 & #4868: «save as new view» while the open view has not reached this screen', () => {
  async function renewed(read: 'running' | 'failed', view: SavedView = mine, opts?: { withPanels?: boolean }) {
    const screenOf = await open(view, opts);
    const { net, renew } = screenOf;
    if (read === 'running') net.hold('list'); else net.offline = true;
    await renew();
    if (opts?.withPanels !== false) await shows();
    return screenOf;
  }
  const copies = (rows: Iterable<unknown>) => ([...rows] as SavedView[]).filter(({ id }) => id !== mine.id && id !== other.id && id !== condSet.id);
  /** A person's way to a private copy when the action is enabled; fails loudly if any expected surface is missing. */
  async function saveCopy(user: User, beforeSubmit = async () => {}) {
    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.type(within(dialog).getByLabelText('뷰 이름'), '복사본');
    await beforeSubmit();
    await user.click(within(screen.getByRole('dialog', { name: '뷰 저장' })).getByRole('button', { name: '저장' }));
    await settle();
  }
  /** A person's way to share a new copy when the action is enabled; never swallows failures. */
  async function shareCopy(user: User) {
    const picker = await startShare(user, '복사본');
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await settle();
  }
  const WAYS = [['private', saveCopy], ['share', shareCopy]] as const;
  const READS = [
    ['running', LOADING_REASON],
    ['failed', FAILED_REASON],
  ] as const;

  it.each(READS)('blocks new menu-view and first-share entry while awaiting (%s), storing zero copies', async (read, reason) => {
    const { user, store, net } = await renewed(read);
    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(reason)).toBeVisible();
    await user.click(item);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    expect(net.saves).toEqual([]);
    await user.keyboard('{Escape}');
    net.offline = false;
    await net.release('list');
    expect(copies(store.rows.values())).toEqual([]);
  }, TIMEOUT);

  it('closes a dialog opened before renewal, shows the block on the new screen, and refuses the pre-renewal start with zero store.save calls (C5)', async () => {
    const { user, net, renew } = await open();
    const preRenewalStart = savedViews.startSave();
    expect(preRenewalStart.refused).toBeNull();

    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.type(within(dialog).getByLabelText('뷰 이름'), '복사본');

    net.hold('list');
    await renew();
    await shows();

    // A renewal bumps revision, which makes a new screen and remounts the control (closing the pre-renewal dialog).
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    // Pre-renewal startSave refuses via left() with zero store.save calls.
    let directRes: unknown;
    await act(async () => { directRes = await preRenewalStart.saveAs({ name: '직접 복사본', kind: 'menu-view' }); });
    expect(directRes).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(net.saves).toEqual([]);
    await net.release('list');
  }, TIMEOUT);

  it.each(WAYS)('once the panels are back a new view holds them (%s)', async (_way, copy) => {
    const { user, store, net } = await renewed('running');
    await net.release('list');
    await shows('first');
    await copy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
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

  it('re-watches made panels after a Scope change while awaiting renewal (C1)', async () => {
    const { user, store, net } = await renewed('failed');
    await act(async () => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await settle();
    await shows();

    // Still blocked before making panels in the new Scope.
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    // Making panels in the new Scope lifts the block and saves them.
    await add(user, 'trend');
    await shows('trend');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: panelsOf('trend') }]);
    net.offline = false;
  }, TIMEOUT);

  it.each(READS)('blocks while the page is away before the new Scope panel slot registers, then saves a made panel (%s, C1)', async (read, reason) => {
    const { user, store, net, holdScope, releaseScope, renew } = await openGated();
    if (read === 'running') net.hold('list'); else net.offline = true;
    await renew();
    await shows();

    holdScope();
    act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await settle();
    expect(platform.scope.status).toBe('validating');

    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(reason)).toBeVisible();
    await user.keyboard('{Escape}');

    let directRes: unknown;
    await act(async () => { directRes = await savedViews.saveAs({ name: '직접 복사본', kind: 'menu-view' }); });
    expect(directRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(savedViews.startSave().overwrite().refused).toMatchObject({ ok: false, reason: 'unavailable', code: 'not-reopened' });
    expect(net.saves).toEqual([]);

    // After the Scope check ends and the slot registers, it stays blocked until a panel is made.
    await releaseScope();
    await shows();
    const stillBlocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(stillBlocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(reason)).toBeVisible();
    await user.keyboard('{Escape}');

    await add(user, 'trend');
    await shows('trend');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: panelsOf('trend') }]);
    net.offline = false;
    await net.release('list');
  }, TIMEOUT);

  it.each(['renew-scope-renew', 'scope-then-renew'] as const)('keeps blocking across renewal/Scope orders while the slot has not registered (%s, C1)', async order => {
    const { user, store, net, holdScope, releaseScope, renew } = await openGated();
    if (order === 'renew-scope-renew') {
      net.hold('list');
      await renew();
      await shows();
      holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
      await renew({ waitValid: false });
    } else {
      holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
      net.hold('list');
      await renew({ waitValid: false });
    }
    expect(platform.scope.status).toBe('validating');

    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    let directRes: unknown;
    await act(async () => { directRes = await savedViews.saveAs({ name: '직접 복사본', kind: 'menu-view' }); });
    expect(directRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(net.saves).toEqual([]);

    await releaseScope();
    await shows();
    const stillBlocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(stillBlocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    await add(user, 'trend');
    await shows('trend');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: panelsOf('trend') }]);
    await net.release('list');
  }, TIMEOUT);

  it('allows a screen without panels once the page is there after Scope validation (C1)', async () => {
    const { user, store, net, holdScope, releaseScope, renew } = await openGated(mine, { withPanels: false });
    net.hold('list');
    await renew();

    holdScope();
    act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await settle();
    expect(platform.scope.status).toBe('validating');

    // While the page is away, the awaiting view with panels still blocks.
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    // Once the page is there and registers no panel slot, saving is allowed and the reason is gone.
    await releaseScope();
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY' }]);
    await net.release('list');
  }, TIMEOUT);

  it.each(['running', 'failed'] as const)('keeps startSave.refused=blocked while overwrite() and saveToSelected() answer not-reopened, and slot block comes first (C2, %s)', async read => {
    const { user, net } = await renewed(read);
    const start = savedViews.startSave();
    expect(start.refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(start.overwrite().refused).toMatchObject({ ok: false, reason: 'unavailable', code: 'not-reopened' });
    let overwriteRes: unknown;
    await act(async () => { overwriteRes = await savedViews.saveToSelected(); });
    expect(overwriteRes).toMatchObject({ ok: false, reason: 'unavailable', code: 'not-reopened' });

    // Awaiting + made: startSave is allowed, overwrite still answers not-reopened.
    await add(user, 'trend');
    await shows('trend');
    const afterMade = savedViews.startSave();
    expect(afterMade.refused).toBeNull();
    expect(afterMade.overwrite().refused).toMatchObject({ ok: false, reason: 'unavailable', code: 'not-reopened' });
    await act(async () => { overwriteRes = await savedViews.saveToSelected(); });
    expect(overwriteRes).toMatchObject({ ok: false, reason: 'unavailable', code: 'not-reopened' });

    // A slot's own block comes first in every row (blocks overwrite and direct condition-set too).
    act(() => { setSlotBlock('슬롯 저장 차단'); });
    const slotStart = savedViews.startSave();
    expect(slotStart.refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(slotStart.overwrite().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => { overwriteRes = await savedViews.saveToSelected(); });
    expect(overwriteRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    let condRes: unknown;
    await act(async () => { condRes = await savedViews.saveAs({ name: '차단된 조건', kind: 'condition-set' }); });
    expect(condRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });

    act(() => { setSlotBlock(undefined); });
    net.offline = false;
    await net.release('list');
  }, TIMEOUT);

  it('reopens the current view via My Menus even while the picker list failed, lifting the block (C3)', async () => {
    const { user, store, net } = await renewed('failed');
    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    // Picker list is still offline, but store.get (by-ID read) succeeds.
    act(() => {
      myMenus.open?.('home', mine.id, `/?scopeId=MEM&${period}`);
    });
    await shows('first');
    await settle();

    // Block is lifted and new view saves with the reopened panels.
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
    net.offline = false;
  }, TIMEOUT);

  it('updates the shown block text from failed to loading when a list read starts via listRevision (C6)', async () => {
    const { user, net } = await renewed('failed');
    const failedItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(failedItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.keyboard('{Escape}');

    // Start a held replacement list read via listRevision (createGroup publishes without calling refresh()).
    net.offline = false;
    net.hold('list');
    await act(async () => { await savedViews.createGroup({ name: '테스트 그룹', memberIds: [] }); });
    await settle();

    const loadingItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(loadingItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    expect(screen.queryByText(FAILED_REASON)).toBeNull();
    await user.keyboard('{Escape}');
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

  it.each(['held', 'failed'] as const)('refuses new menu view after renewal, list success while Scope check runs, then Scope failure with %s list, and saves panels once page returns (C1 recheck 2)', async nextList => {
    const { user, store, net, holdScope, failScope, renew } = await openGated();
    net.hold('list');
    await renew();
    await shows();

    // Switch to a never-visited Scope while its check runs.
    holdScope();
    act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await settle();
    expect(platform.scope.status).toBe('validating');

    // The list succeeds and queues the view's panels to nobody while Scope validation is still pending.
    await net.release('list');
    expect(platform.scope.status).toBe('validating');

    // Scope check fails transiently and the replacement list is held or fails.
    if (nextList === 'held') net.hold('list'); else net.offline = true;
    await failScope();
    expect(platform.scope.status).toBe('error');
    expect(savedViews.selected).toBeNull();

    // No dialog opens, failure toast is shown, direct menu-view saveAs is refused, zero store.save calls.
    expect(savedViews.startSave().refused).toEqual({ ok: false, reason: 'unavailable' });
    const item = await openSaveMenu(user, '새 뷰로 저장');
    await user.click(item);
    await waitFor(() => expect(toasts()).toContain('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    let directRes: unknown;
    await act(async () => { directRes = await savedViews.saveAs({ name: '직접 복사본', kind: 'menu-view' }); });
    expect(directRes).toEqual({ ok: false, reason: 'unavailable' });
    expect(net.saves).toEqual([]);

    // When Scope recovers and the page comes back, the queued panels are there and a new view stores them.
    net.offline = false;
    await net.release('list');
    act(() => { platform.retryScope(); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await shows('first');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: panelsOf('first') }]);
  }, TIMEOUT);

  it.each([
    { row: 'nothing open', kind: 'none', expected: 'allowed' },
    { row: 'condition set open', kind: 'condition-set', expected: 'allowed' },
    { row: 'menu view without panels', kind: 'no-panels', expected: 'allowed' },
    { row: 'menu view with panels (via record)', kind: 'with-panels', expected: 'refused' },
    { row: 'nothing known yet (reload while list and Scope check held)', kind: 'unknown', expected: 'refused' },
  ] as const)('page-away table: $row -> $expected', async ({ kind, expected }) => {
    const noPanelsView = viewWith({ id: 'np1', name: '패널 없는 뷰', panels: null });
    let env: Awaited<ReturnType<typeof openGated>>;
    if (kind === 'none') {
      env = await openGated(null);
      env.holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
    } else if (kind === 'condition-set') {
      env = await openGated(condSet);
      env.net.hold('list');
      env.holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
      expect(savedViews.selected).toBeNull();
    } else if (kind === 'no-panels') {
      env = await openGated(noPanelsView);
      env.net.hold('list');
      env.holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
      expect(savedViews.selected).toBeNull();
    } else if (kind === 'with-panels') {
      env = await openGated(mine);
      env.net.hold('list');
      env.holdScope();
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await settle();
      expect(savedViews.selected).toBeNull();
    } else {
      env = await openGated(mine, { reloadId: mine.id, holdInitial: true });
      expect(savedViews.selected).toBeNull();
    }

    expect(platform.scope.status).toBe('validating');
    const early = savedViews.startSave();
    if (expected === 'allowed') {
      expect(early.refused).toBeNull();
      let menuRes: unknown;
      await act(async () => { menuRes = await savedViews.saveAs({ name: '새 메뉴 뷰', kind: 'menu-view' }); });
      expect(menuRes).toMatchObject({ ok: true });
      expect(env.net.saves).toHaveLength(1);
    } else {
      expect(early.refused).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
      const item = await openSaveMenu(env.user, '새 뷰로 저장');
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByText(LOADING_REASON)).toBeVisible();
      await env.user.click(item);
      expect(screen.queryByRole('dialog')).toBeNull();
      await env.user.keyboard('{Escape}');
      let menuRes: unknown;
      await act(async () => { menuRes = await savedViews.saveAs({ name: '거절될 뷰', kind: 'menu-view' }); });
      expect(menuRes).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
      expect(env.net.saves).toEqual([]);

      // Direct condition-set save is not widened; check with a fresh startSave without changing selection for the early-start check below.
      await env.net.release('list');
      await env.releaseScope();
      await shows('first');
      // A start taken while page was away without knowledge must still not send later without panels.
      let lateRes: unknown;
      await act(async () => { lateRes = await early.saveAs({ name: '늦은 전송', kind: 'menu-view' }); });
      expect(lateRes).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
      expect(env.net.saves).toEqual([]);
      // Once the page is back, a new start saves with the panels intact.
      let okRes: unknown;
      await act(async () => { okRes = await savedViews.saveAs({ name: '복귀 후 저장', kind: 'menu-view' }); });
      expect(okRes).toMatchObject({ ok: true });
      expect(env.net.saves).toMatchObject([{ kind: 'menu-view', panels: panelsOf('first') }]);
    }
    await env.net.release('list');
    await env.releaseScope();
  }, TIMEOUT);

  it('#4868 reload: body mounted, list held then failed disables with each reason and zero store.save, then saves panels once list ends', async () => {
    const { user, store, net } = await openGated(mine, { reloadId: mine.id, holdInitial: true, holdInitialScope: false });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await shows();

    const loadingItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(loadingItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.click(loadingItem);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    net.offline = true;
    await net.release('list');
    await settle();
    const failedItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(failedItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.click(failedItem);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    await user.click(selector());
    net.offline = false;
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    await shows('first');
    await user.keyboard('{Escape}');

    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
  }, TIMEOUT);

  it('#4868 Scope change without a renewal: body mounted, list held then failed disables with each reason and zero store.save, then saves panels', async () => {
    const { user, store, net } = await open();
    net.hold('list');
    act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await shows();

    const loadingItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(loadingItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.click(loadingItem);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    net.offline = true;
    await net.release('list');
    await settle();
    const failedItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(failedItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.click(failedItem);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    await user.click(selector());
    net.offline = false;
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    await shows('first');
    await user.keyboard('{Escape}');

    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: mine.panels }]);
  }, TIMEOUT);

  it('RECHECK3 C1: renewal, Scope B page away, list ends, then Scope C valid with list held blocks until Scope C list ends', async () => {
    const { user, store, net, holdScope, releaseScope, renew } = await openGated();
    net.hold('list');
    await renew();
    await shows();

    // Switch to Scope B (FDRY) with Scope check held so its body is away.
    holdScope();
    act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
    await settle();
    expect(platform.scope.status).toBe('validating');

    // Scope B's list ends while Scope B's body is still away (takes record for FDRY and queues panels to nobody).
    await net.release('list');
    expect(platform.scope.status).toBe('validating');

    // Switch to Scope C (SLSI) with its list held, and let Scope C validate and mount its body.
    net.hold('list');
    act(() => { platform.setGlobal({ scopeId: 'SLSI' }); });
    await releaseScope();
    await shows();

    const blocked = await openSaveMenu(user, '새 뷰로 저장');
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.click(blocked);
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    await user.keyboard('{Escape}');
    let directRes: unknown;
    await act(async () => { directRes = await savedViews.saveAs({ name: '직접 복사본', kind: 'menu-view' }); });
    expect(directRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(net.saves).toEqual([]);

    await net.release('list');
    await shows('first');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'SLSI', panels: mine.panels }]);
  }, TIMEOUT);

  it('RECHECK3 C7: menu requiring a Scope with none in the address and view kept from tab blocks while list held/failed, unavailable after list, then saves once Scope is chosen', async () => {
    const { user, store, net } = await openGated(mine, { scopeId: null, reloadId: mine.id, holdInitial: true, holdInitialScope: false });
    expect(platform.scope.status).toBe('none');
    expect(platform.global.scopeId).toBeNull();

    const loadingItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(loadingItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    net.offline = true;
    await net.release('list');
    await settle();
    const failedItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(failedItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(FAILED_REASON)).toBeVisible();
    await user.keyboard('{Escape}');
    expect(net.saves).toEqual([]);

    // Once the list succeeds while Scope is still none, b is false and a alone holds -> unavailable, no dialog, zero saves.
    net.offline = false;
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    await settle();
    await user.keyboard('{Escape}');
    expect(savedViews.startSave().refused).toEqual({ ok: false, reason: 'unavailable' });
    const unavailItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(unavailItem).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(unavailItem);
    await waitFor(() => expect(toasts()).toContain('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(net.saves).toEqual([]);

    // Choosing a Scope mounts the body, restores panels, and saves them.
    act(() => { platform.setGlobal({ scopeId: 'MEM' }); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await shows('first');
    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'MEM', panels: mine.panels }]);
  }, TIMEOUT);

  it('never blocked: made panels in new Scope without renewal, deleted view once list ends, view without panels, condition set, screen without panels, host reading no lists', async () => {
    // 1. Made panels in the new Scope (no renewal, list held).
    {
      const { user, store, net } = await open();
      net.hold('list');
      act(() => { platform.setGlobal({ scopeId: 'FDRY' }); });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await shows();
      await add(user, 'trend');
      await shows('trend');
      await saveCopy(user);
      expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', savedScopeId: 'FDRY', panels: panelsOf('trend') }]);
      await net.release('list');
      resetScreen();
      prepareScreen();
    }

    // 2. Deleted view once the list ends (unblocks after list resolves without the view).
    {
      const { user, store, net } = await openGated(mine, { reloadId: mine.id, holdInitial: true, holdInitialScope: false });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await shows();
      const blocked = await openSaveMenu(user, '새 뷰로 저장');
      expect(blocked).toHaveAttribute('aria-disabled', 'true');
      await user.keyboard('{Escape}');

      store.rows.delete(mine.id);
      await net.release('list');
      await settle();
      await saveCopy(user);
      expect(copies(store.rows.values())).toMatchObject([{ name: '복사본' }]);
      resetScreen();
      prepareScreen();
    }

    // 3. View without panels during renewal with list held.
    {
      const noPanelsView = viewWith({ id: 'np1', name: '패널 없는 뷰', panels: null });
      const { user, store, net } = await renewed('running', noPanelsView);
      await saveCopy(user);
      expect(copies(store.rows.values()).filter(v => v.id !== noPanelsView.id)).toMatchObject([{ name: '복사본' }]);
      await net.release('list');
      resetScreen();
      prepareScreen();
    }

    // 4. Host that reads no lists (no active useSavedViews picker while ScreenSavedViews stays mounted).
    {
      window.sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'home'])}`, mine.id);
      const { store, net } = holdableStore([mine, other]);
      store.groups = GROUPS;
      net.hold('list');
      let setShowPicker!: (show: boolean) => void;
      function Picker() {
        savedViews = useSavedViews();
        return null;
      }
      function PanelsOnly() {
        const { revision, global: { scopeId } } = useHostPlatform();
        const start = (value: MenuViewPanels | null, heldBy: string | null = null) => ({ value, revision, scopeId, lifetime: {}, heldBy });
        const [state, setState] = useState(() => start(null));
        if (state.revision !== revision || state.scopeId !== scopeId) setState(start(null));
        useSavedViewPanels({
          value: state.value,
          lifetime: state.lifetime,
          current: () => ({ viewId: state.heldBy, heldBy: state.heldBy, unsaved: null }),
          onOpen: (outcome, viewId) => setState(start(outcome === 'unreadable' ? null : outcome as MenuViewPanels | null, viewId ?? null)),
          onViewIdChange: viewId => setState(now => ({ ...now, heldBy: viewId })),
        });
        return <p>패널: {state.value?.instances.map(({ id }) => id).join() || '선언'}</p>;
      }
      function Host() {
        useSavedViewSupport(baseSupport);
        platform = useHostPlatform();
        const [show, setShow] = useState(true);
        setShowPicker = setShow;
        return <><PanelsOnly />{show ? <Picker /> : null}</>;
      }
      const menus = createRegistry({
        spaces: registry.spaces,
        groups: registry.groups,
        menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
      });
      mountScreen(
        store,
        `/?scopeId=MEM&${period}&roomNames=PHOTO`,
        <Host />,
        menus,
        testAdapter({ session: () => session }),
      );
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await shows();
      // While the picker reads lists, the unreached reloaded view blocks.
      expect(savedViews.readSaveBlocks()).toHaveLength(1);

      // Stop reading lists (unmount picker) on the same screen -> never blocked.
      act(() => { setShowPicker(false); });
      await settle();

      expect(savedViews.readSaveBlocks()).toEqual([]);
      expect(savedViews.startSave().refused).toBeNull();
      let res: unknown;
      await act(async () => { res = await savedViews.saveAs({ name: '목록 없는 복사본', kind: 'menu-view' }); });
      expect(res).toMatchObject({ ok: true });
      await net.release('list');
    }
  }, TIMEOUT);

  it('never stays blocked after the renewal list judged arrival and user-made panels are cleared', async () => {
    const { user, store, net } = await renewed('running');
    await add(user, 'trend');
    await shows('trend');
    // List finishes while user-made panel is on screen: arrival is judged, reopens() declines to overwrite, record stays at old revision.
    await net.release('list');
    await settle();
    // User clears the made panel: slot now has heldBy === null && unsaved === null, but arrival was already judged.
    await user.click(screen.getByRole('button', { name: '패널 비우기' }));
    await shows();

    await saveCopy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: null }]);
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

    // A later list that no longer gives the view wins: clears selection, detaches panels, and removes «현재 뷰에 저장».
    const origList = store.list.bind(store);
    store.list = async key => (await origList(key)).map(row => (!row.denied && row.view.id === created.id ? { id: created.id, denied: true, reason: '권한 없음' } : row));
    await act(async () => { savedViews.refresh(); });
    await settle();
    expect(savedViews.selected).toBeNull();
    expect(heldByViewId).toBeNull();
    await openSaveMenu(user, '새 뷰로 저장');
    expect(screen.queryByRole('menuitem', { name: '현재 뷰에 저장' })).toBeNull();
  }, TIMEOUT);

  it.each([
    ['denied', 'denied'],
    ['missing', 'unavailable'],
  ] as const)('hands nothing out when a newer list ends with a picked view %s before its by-ID read resolves (C4)', async (outcome, expectedReason) => {
    const { store } = await open();
    const getGate = gateOf();
    const origGet = store.get.bind(store);
    store.get = async id => {
      const answer = await origGet(id);
      if (id === other.id) await getGate.promise;
      return answer;
    };

    // Start by-ID pick for `other` and hold its reply.
    const pickPromise = savedViews.select(other.id);
    await settle();

    // A newer list finishes with `other` no longer given by the list.
    const origList = store.list.bind(store);
    store.list = async key => {
      const rows = await origList(key);
      return outcome === 'denied'
        ? rows.map(r => (!r.denied && r.view.id === other.id ? { id: other.id, denied: true, reason: '권한 없음' } : r))
        : rows.filter(r => r.denied || r.view.id !== other.id);
    };
    await act(async () => { savedViews.refresh(); });
    await settle();

    // Release the older by-ID reply for `other`: it must hand nothing out.
    let pickResult: unknown;
    await act(async () => {
      getGate.release();
      pickResult = await pickPromise;
    });
    await settle();

    expect(pickResult).toMatchObject({ ok: false, reason: expectedReason });
    expect(heldByViewId).not.toBe(other.id);
    expect(screen.queryByText('패널: second')).toBeNull();
    expect(savedViews.selected?.view.id).not.toBe(other.id);
  }, TIMEOUT);

  it('ignores an older list that no longer gives a view when a newer by-ID pick resolves (C4)', async () => {
    const { store, net } = await open();
    // Start a list that omits `other`, and hold its answer.
    const origList = store.list.bind(store);
    store.list = async key => (await origList(key)).filter(r => r.denied || r.view.id !== other.id);
    net.hold('listAnswer');
    act(() => { savedViews.refresh(); });
    await settle();

    // Now start a by-ID pick for `other` (newer seq than the held list) and hold its reply until the older list finishes.
    const getGate = gateOf();
    const origGet = store.get.bind(store);
    store.get = async id => {
      const answer = await origGet(id);
      if (id === other.id) await getGate.promise;
      return answer;
    };
    const pickPromise = savedViews.select(other.id);
    await settle();

    // Let the older list finish first, then release the newer by-ID pick.
    await net.release('listAnswer');
    let pickResult: unknown;
    await act(async () => {
      getGate.release();
      pickResult = await pickPromise;
    });
    await settle();

    expect(pickResult).toMatchObject({ ok: true });
    expect(heldByViewId).toBe(other.id);
    await shows('second');
  }, TIMEOUT);

  it.each([
    ['denied', 'denied'],
    ['missing', 'unavailable'],
  ] as const)('keeps the decision of a list that no longer gives the view (%s) after a later list fails before the by-ID read resolves (C4)', async (outcome, expectedReason) => {
    const { store, net } = await open();
    const getGate = gateOf();
    const origGet = store.get.bind(store);
    store.get = async id => {
      const answer = await origGet(id);
      if (id === other.id) await getGate.promise;
      return answer;
    };

    // Start by-ID pick for `other` and hold its reply.
    const pickPromise = savedViews.select(other.id);
    await settle();

    // A newer list finishes and no longer gives `other`.
    const origList = store.list.bind(store);
    store.list = async key => {
      const rows = await origList(key);
      return outcome === 'denied'
        ? rows.map(r => (!r.denied && r.view.id === other.id ? { id: other.id, denied: true, reason: '권한 없음' } : r))
        : rows.filter(r => r.denied || r.view.id !== other.id);
    };
    await act(async () => { savedViews.refresh(); });
    await settle();

    // A subsequent list fails before the held by-ID answer arrives.
    net.offline = true;
    await act(async () => { savedViews.refresh(); });
    await settle();

    let pickResult: unknown;
    await act(async () => {
      getGate.release();
      pickResult = await pickPromise;
    });
    await settle();

    expect(pickResult).toMatchObject({ ok: false, reason: expectedReason });
    expect(heldByViewId).not.toBe(other.id);
    expect(screen.queryByText('패널: second')).toBeNull();
    expect(savedViews.selected?.view.id).not.toBe(other.id);
    net.offline = false;
  }, TIMEOUT);

  it('opens a by-ID pick when this screen has only failed lists and no finished list (C4)', async () => {
    const { net, renew } = await open();
    net.offline = true;
    await renew();
    // Run another failed list on the same screen.
    await act(async () => { savedViews.refresh(); });
    await settle();

    let pickResult: unknown;
    await act(async () => { pickResult = await savedViews.select(other.id); });
    await settle();

    expect(pickResult).toMatchObject({ ok: true });
    expect(heldByViewId).toBe(other.id);
    await shows('second');
    net.offline = false;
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

  it('never blocked on tab return with kept panels while the list is held (real useWorkspacePanels)', async () => {
    const user = userEvent.setup();
    const { store, net } = holdableStore([mine, other]);
    store.groups = GROUPS;
    const menus = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [
        menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } }),
        menu('other', '/other', { primary: false, savedViews: undefined, query: undefined, features: { export: false, savedView: false, annotate: false, compare: false } }),
      ],
    });
    let tabs!: ReturnType<typeof useMainTab>;
    function TabbedHost() {
      tabs = useMainTab();
      const atHome = useHostPlatform().route?.menu.features.savedView === true;
      return atHome ? <><WorkspaceScreen /><GlobalContextBar /></> : <p>다른 탭</p>;
    }
    const { I18nProvider, PlatformProvider } = await import('@ap/kernel');
    const { ToastProbe } = await import('@ap/kernel/testing');
    const { render } = await import('@testing-library/react');
    const homeUrl = `/?scopeId=MEM&${period}&roomNames=PHOTO`;
    window.sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
    window.history.replaceState(null, '', homeUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={menus} adapter={testAdapter({ session: () => session })} savedViews={store} mainTabs>
          <TabbedHost />
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    act(() => { tabs.setSeveral(true); });
    await user.click(selector());
    await pick(user, mine.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${mine.name}`));
    await settle();
    expect(screen.getByText('워크스페이스 패널: first')).toBeVisible();

    // Leave to a second tab (tab A keeps its PanelState with heldBy = mine.id via useTabWork).
    act(() => { tabs.open('b', '/other'); });
    await waitFor(() => expect(screen.getByText('다른 탭')).toBeVisible());

    // Return to tab A while the view list is held: kept panels have heldBy !== null, so saving a new view is allowed immediately.
    net.hold('list');
    act(() => { tabs.activate('a', homeUrl); });
    await waitFor(() => expect(screen.getByText('워크스페이스 패널: first')).toBeVisible());
    await settle();

    const item = await openSaveMenu(user, '새 뷰로 저장');
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.type(within(dialog).getByLabelText('뷰 이름'), '탭 복귀 복사본');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await settle();
    const made = ([...store.rows.values()] as MenuView[]).find(v => v.name === '탭 복귀 복사본');
    expect(made?.panels).toEqual(mine.panels);
    await net.release('list');
  }, TIMEOUT);

  it('blocks «새 뷰로 저장» and the first step of sharing with loading reason on a My Menu arrival pick without X (#4880)', async () => {
    const user = userEvent.setup();
    const { store, net } = holdableStore([mine, other]);
    store.groups = GROUPS;
    const menus = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [
        menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } }),
        menu('other', '/other', { primary: false, savedViews: undefined, query: undefined, features: { export: false, savedView: false, annotate: false, compare: false } }),
      ],
    });
    function TwoMenuHost() {
      const host = useHostPlatform();
      platform = host;
      myMenus = useMyMenus();
      return host.route?.menu.features.savedView === true ? <><Panels /><GlobalContextBar /></> : <p>다른 메뉴</p>;
    }
    const homeUrl = `/?scopeId=MEM&${period}`;
    mountScreen(store, '/other', <TwoMenuHost />, menus, testAdapter({ session: () => session }));
    await screen.findByText('다른 메뉴');

    // Arrive on home via My Menus with NO X selected and Y's by-ID read held.
    let releaseGet!: () => void;
    store.getHold.set(mine.id, new Promise<void>(resolve => { releaseGet = resolve; }));
    act(() => { myMenus.open?.('home', mine.id, homeUrl); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await settle();

    // «새 뷰로 저장» is disabled with the loading reason, and no save is sent.
    expect(savedViews.selected).toBeNull();
    const blockedItem = await openSaveMenu(user, '새 뷰로 저장');
    expect(blockedItem).toHaveAttribute('aria-disabled', 'true');
    expect(blockedItem).toHaveAccessibleDescription(LOADING_REASON);
    expect(screen.getByText(LOADING_REASON)).toBeVisible();
    await user.click(blockedItem);
    expect(store.calls).toEqual([]);
    await user.keyboard('{Escape}');

    // Release Y's read: Y opens, then the save-and-share flow succeeds and stores Y's panels.
    await act(async () => { releaseGet(); });
    await shows('first');
    await settle();
    const picker = await startShare(user);
    const shareSave = within(picker).getByRole('button', { name: '공유 대상 저장' });
    expect(shareSave).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(shareSave);
    await waitFor(() => expect(store.calls).toEqual(['save', 'setVisibility']));
    const made = ([...store.rows.values()] as MenuView[]).find(v => v.name === '공유 뷰');
    expect(made?.panels).toEqual(mine.panels);
    await net.release('list');
  }, TIMEOUT);
});
