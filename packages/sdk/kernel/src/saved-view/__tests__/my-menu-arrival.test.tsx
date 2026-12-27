import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildQuery, emptyGlobal, groupId, spaceId, type MenuViewPanels, type SavedViewSupport } from '@ap/contracts';
import { ScreenContentLoading, useHostPlatform, useLeaveRequest, useMyMenus, useSavedViews } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider, useSavedViewSupport, useUnsavedGuard } from '../../index';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';
import { useSavedViewPanels } from '../useSavedViewPanels';

const key = 'platform:saved-view:main-selected:v2:["u1","home"]';
const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const label = { ko: '조회', en: 'Query' };
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['level', 'filter'] };
const menu = {
  group: groupId('overview'), label, description: label, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: false },
};
const panelsX: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'panel-x', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] },
  ],
};
const panelsY: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'panel-y', source: { kind: 'declared', panel: 'bar' }, inputs: [], outputs: [] },
  ],
};
const panelsZ: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'panel-z', source: { kind: 'declared', panel: 'scatter' }, inputs: [], outputs: [] },
  ],
};
const panelsW: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'panel-w', source: { kind: 'declared', panel: 'made' }, inputs: [], outputs: [] },
  ],
};
const LOADING_KO = '뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.';
const FAILED_KO = '뷰의 패널을 다시 불러오지 못했습니다. 뷰 목록에서 다시 시도하거나 뷰를 다시 여세요.';

const menuView = (id: string, panels: MenuViewPanels | null) => testSavedView({
  id, name: `View ${id}`, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
  context: period, page: [['filter', id]], savedScopeId: 'MEM', panels,
});

function setup({ extraViews = [], startOn = '/plain', validateScopeHold, validateScope, hideBodyOnInvalidScope = false, withPanels = true }: {
  extraViews?: ReturnType<typeof testSavedView>[];
  startOn?: string;
  validateScopeHold?: Promise<void>;
  validateScope?: (id: string, signal?: AbortSignal) => Promise<{ status: 'valid' | 'forbidden' | 'unknown_scope'; grantedRooms: string[] }>;
  hideBodyOnInvalidScope?: boolean;
  withPanels?: boolean;
} = {}) {
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
    menus: [
      { ...menu, id: 'home', path: '/', primary: true, savedViewSupport: support, pageKeys: support.pageKeys, contextResetKeys: ['level'],
        drill: { levels: [{ key: 'level', label }] }, query: { mode: 'apply', autoApplyDefault: true } },
      { ...menu, id: 'plain', path: '/plain', pageKeys: [], features: { ...menu.features, savedView: false } },
    ],
  });
  window.history.replaceState(null, '', registry.canonicalHref(startOn));
  const store = createFakeSavedViewStore([menuView('x', panelsX), menuView('y', panelsY), menuView('z', panelsZ), ...extraViews]);
  const session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const baseAdapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const adapter = validateScope
    ? { ...baseAdapter, validateScope }
    : validateScopeHold
      ? {
          ...baseAdapter,
          validateScope: async (id: string, signal?: AbortSignal) => {
            await validateScopeHold;
            return baseAdapter.validateScope(id, signal);
          },
        }
      : baseAdapter;
  const panelOpens = vi.fn();
  let host!: ReturnType<typeof useHostPlatform>;
  let views!: ReturnType<typeof useSavedViews>;
  let leave!: ReturnType<typeof useLeaveRequest>;
  let dirty!: (value: boolean) => void;
  let setPageLoading!: (value: boolean) => void;
  let setSlot!: (next: { value: MenuViewPanels | null; unsaved?: 'easy' | 'costly' | null; lifetime?: object }) => void;
  let open!: ReturnType<typeof useMyMenus>['open'];
  let selectionRequest!: ReturnType<typeof useMyMenus>['selectionRequest'];

  function PanelBody() {
    const [slot, keepSlot] = useState<{ value: MenuViewPanels | null; unsaved: 'easy' | 'costly' | null; lifetime: object }>(() => ({
      value: null, unsaved: null, lifetime: {},
    }));
    setSlot = next => keepSlot(prev => ({
      value: next.value,
      unsaved: next.unsaved ?? null,
      lifetime: next.lifetime ?? {},
    }));
    useSavedViewPanels({
      value: slot.value,
      lifetime: slot.lifetime,
      unsaved: slot.unsaved,
      onOpen: (outcome, viewId) => {
        panelOpens(outcome, viewId);
        if (outcome !== 'unreadable') keepSlot({ value: outcome, unsaved: null, lifetime: {} });
      },
    });
    return null;
  }

  // Minimal host: registers only `value`, `lifetime`, `unsaved`, and `onOpen` (no `current`, no `onViewIdChange`).
  function Probe() {
    const [on, setOn] = useState(false);
    const [pageLoading, keepPageLoading] = useState(false);
    dirty = setOn;
    setPageLoading = keepPageLoading;
    useUnsavedGuard(on, { leaves: 'address' });
    host = useHostPlatform();
    views = useSavedViews();
    leave = useLeaveRequest();
    const myMenus = useMyMenus();
    open = myMenus.open;
    selectionRequest = myMenus.selectionRequest;
    if (pageLoading) return <ScreenContentLoading />;
    if (hideBodyOnInvalidScope && host.scope.scopeId !== null && host.scope.status !== 'valid') return null;
    return withPanels ? <PanelBody /> : null;
  }

  const mount = () => render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
        <Probe />
      </PlatformProvider>
    </I18nProvider>,
  );

  return {
    store, panelOpens, mount,
    get host() { return host; },
    get views() { return views; },
    get leave() { return leave; },
    get selectionRequest() { return selectionRequest; },
    dirty: (v = true) => act(() => dirty(v)),
    setPageLoading: (v: boolean) => act(() => setPageLoading(v)),
    setWork: (value: MenuViewPanels | null, unsaved: 'easy' | 'costly' | null = value ? 'easy' : null) =>
      act(() => setSlot({ value, unsaved })),
    openMyMenu: (id: string, address = '/?scopeId=MEM', options?: Parameters<NonNullable<typeof open>>[3]) =>
      act(() => open?.('home', id, address, options)),
    renew: () => act(() => listeners.forEach(listener => listener())),
    flush: () => act(async () => { await Promise.resolve(); await Promise.resolve(); }),
    ready: async () => { await act(async () => {}); await waitFor(() => expect(views.status).toBe('ready')); },
    selection: (id: string | null) => expect(views.selected?.view.id ?? null).toBe(id),
    blockTexts: () => views.readSaveBlocks().map(b => (typeof b === 'string' ? b : b.ko)),
  };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.sessionStorage.clear(); });

describe('My Menu arrival while another view is selected (#4880)', () => {
  it('asking (empty slot): blocked with loading, nothing delivered, also when the list fails', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = test.store.list.bind(test.store);
    let failList = true;
    test.store.list = async q => {
      if (failList) throw new Error('list failed');
      return origList(q);
    };
    test.mount();
    test.openMyMenu('y');
    await waitFor(() => expect(test.views.status).toBe('unavailable'));
    // Even though the list failed, Y is what is waited for -> loading reason (not failed).
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.views.saveBlocked.map(b => (typeof b === 'string' ? b : b.ko))).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();
    const saveCallsBefore = test.store.calls.length;
    await act(async () => {
      expect(await test.views.saveAs({ name: 'Early', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });
    expect(test.store.calls.length).toBe(saveCallsBefore);

    // Now list succeeds while Y is still reading: still blocked with loading, X not handed over.
    failList = false;
    act(() => test.views.refresh());
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();

    // Y arrives -> Y's panels delivered, allowed to save.
    await act(async () => { releaseY(); });
    await waitFor(() => test.selection('y'));
    expect(test.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it('asking (W on screen): allowed and stores W, W stays; pick is given up when Y resolves', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    test.setWork(panelsW);

    expect(test.views.readSaveBlocks()).toEqual([]);
    await act(async () => {
      expect(await test.views.saveAs({ name: 'CopyW', kind: 'menu-view' })).toMatchObject({ ok: true });
    });
    const saved = [...test.store.rows.values()].find(v => v.name === 'CopyW');
    expect(saved?.kind === 'menu-view' ? saved.panels : null).toEqual(panelsW);

    await act(async () => { releaseY(); });
    await test.flush();
    expect(test.panelOpens).not.toHaveBeenCalled();
  });

  it('Y cannot be opened: selection clears, nothing delivered, save allowed', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('missing-y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('missing-y');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);

    await act(async () => { releaseY(); });
    await waitFor(() => test.selection(null));
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it('given up with W on screen: W stays, X is behind it, overwrite of X asks naming panels that would go and writes W after confirm', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();

    // User makes W while Y is reading -> Y is given up on resolution.
    test.setWork(panelsW, 'costly');
    await act(async () => { releaseY(); });
    await test.flush();
    test.selection('x');
    // A host that says only `unsaved`, `lifetime` and `onOpen`: W is kept, X is not opened over it.
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.views.readSaveBlocks()).toEqual([]);

    // Later overwrite of X asks and names the panels of X that would go, and after confirm X holds W.
    const start = test.views.startSave();
    const over = start.overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy).not.toBeNull();
    expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);

    await act(async () => {
      const res = await over.save({ confirmedVersion: over.loss!.newerCopy!.version });
      expect(res).toMatchObject({ ok: true });
    });
    const updatedX = test.store.rows.get('x');
    expect(updatedX?.kind === 'menu-view' ? updatedX.panels : null).toEqual(panelsW);
  });

  it('given up with empty slot (address changed): blocked until X is back, then X comes back and save is allowed', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = test.store.list.bind(test.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    test.store.list = async q => { await listHold; return origList(q); };
    test.mount();
    test.openMyMenu('y', '/?scopeId=MEM');
    await test.flush();

    // Address changes on the same menu while Y is read and the slot stays empty -> pick is given up, blocked until X is back.
    act(() => test.host.navigate('/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']])));
    await test.flush();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();

    releaseList();
    await test.ready();
    await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(test.views.readSaveBlocks()).toEqual([]);

    await act(async () => { releaseY(); });
    await test.flush();
    test.selection('x');
    expect(test.panelOpens).toHaveBeenCalledTimes(1);
  });

  it('given up after W made and closed while list is held: blocked until X is back, then X comes back and save is allowed', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = test.store.list.bind(test.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    test.store.list = async q => { await listHold; return origList(q); };
    test.mount();
    test.openMyMenu('y', '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]));
    await test.flush();

    // User makes W, Y resolves and cancels (given up), then user closes W while list is still held -> empty slot stays blocked until list returns X.
    test.setWork(panelsW);
    await act(async () => { releaseY(); });
    test.setWork(null);
    await test.flush();
    expect(test.blockTexts()).toEqual([LOADING_KO]);

    releaseList();
    await test.ready();
    await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it('list failed after pick is given up: blocked with failed reason, and pick ends before onOutcome runs', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    let releaseZ!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.store.getHold.set('z', new Promise(resolve => { releaseZ = resolve; }));
    test.store.list = async () => { throw new Error('list failed'); };
    let blocksInOutcome: string[] | null = null;
    test.mount();
    test.openMyMenu('y', '/?scopeId=MEM', {
      onOutcome: () => { blocksInOutcome = test.blockTexts(); },
    });
    await waitFor(() => expect(test.views.status).toBe('unavailable'));
    expect(test.blockTexts()).toEqual([LOADING_KO]);

    // A newer select(z) supersedes Y's intent while the slot stays empty; when Y resolves, end() runs before onOutcome so the failed list reason applies immediately.
    void test.views.select('z');
    await act(async () => { releaseY(); });
    await test.flush();
    expect(blocksInOutcome).toEqual([FAILED_KO]);
    expect(test.blockTexts()).toEqual([FAILED_KO]);
    await act(async () => { releaseZ(); });
  });

  it('second pick, same menu, of X: with W, W stays and X is behind it; with empty slot, X comes back', async () => {
    // Part A: W on screen
    const testW = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY1!: () => void;
    testW.store.getHold.set('y', new Promise(resolve => { releaseY1 = resolve; }));
    testW.mount();
    testW.openMyMenu('y');
    await testW.ready();
    testW.setWork(panelsW);

    // Second click on X in My Menu while on destination menu -> replaces arrival pick Y with current pick X.
    testW.openMyMenu('x');
    await testW.flush();
    testW.selection('x');
    expect(testW.panelOpens).not.toHaveBeenCalled();
    const over = testW.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);
    await act(async () => { releaseY1(); });
    await testW.flush();
    testW.selection('x');
    expect(testW.panelOpens).not.toHaveBeenCalled();
    expect(testW.views.readSaveBlocks()).toEqual([]);
    cleanup();

    // Part B: empty slot
    const testEmpty = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY2!: () => void;
    testEmpty.store.getHold.set('y', new Promise(resolve => { releaseY2 = resolve; }));
    testEmpty.mount();
    testEmpty.openMyMenu('y');
    await testEmpty.ready();
    expect(testEmpty.panelOpens).not.toHaveBeenCalled();

    testEmpty.openMyMenu('x');
    await waitFor(() => expect(testEmpty.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(testEmpty.views.readSaveBlocks()).toEqual([]);
    await act(async () => { releaseY2(); });
    await testEmpty.flush();
    testEmpty.selection('x');
    expect(testEmpty.panelOpens).toHaveBeenCalledTimes(1);
    expect(testEmpty.views.readSaveBlocks()).toEqual([]);
  });

  it('second pick, same menu, of Z: opens Z with its panels', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();

    test.openMyMenu('z');
    await test.flush();
    expect(test.selectionRequest?.viewId).toBe('z');
    await act(async () => {
      const id = test.selectionRequest?.take();
      if (id) await test.views.select(id, { via: 'my-menus' });
    });
    await waitFor(() => test.selection('z'));
    expect(test.panelOpens).toHaveBeenCalledWith(panelsZ, 'z');
    await act(async () => { releaseY(); });
  });

  it('second pick from another menu: asks for the new pick only; late answer of older pick leaves loading block and delivers nothing, then Z opens', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    let releaseZ!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.store.getHold.set('z', new Promise(resolve => { releaseZ = resolve; }));
    test.mount();

    // First pick Y from plain, then leave back to plain and pick Z.
    test.openMyMenu('y');
    await test.ready();
    act(() => test.host.navigate('/plain'));
    await test.flush();
    test.openMyMenu('z');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();

    // Late answer of older pick Y arrives while Z is still being read: still blocked with loading and nothing is delivered.
    await act(async () => { releaseY(); });
    await test.flush();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();
    test.selection('x');

    // Z's own answer then opens Z.
    await act(async () => { releaseZ(); });
    await waitFor(() => test.selection('z'));
    expect(test.panelOpens).toHaveBeenCalledTimes(1);
    expect(test.panelOpens).toHaveBeenCalledWith(panelsZ, 'z');
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it('late answer of older pick (N1) after second pick is given up: does not re-enter asking or block X from returning', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    let releaseZ!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.store.getHold.set('z', new Promise(resolve => { releaseZ = resolve; }));
    test.mount();
    // First pick Y from plain
    test.openMyMenu('y');
    await test.ready();
    // Leave back to plain
    act(() => test.host.navigate('/plain'));
    await test.flush();
    // Hold list for the second arrival
    const origList = test.store.list.bind(test.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    test.store.list = async q => { await listHold; return origList(q); };
    // Second pick Z from plain at X's address
    test.openMyMenu('z', '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]));
    await test.flush();
    test.setWork(panelsW);
    await act(async () => { releaseZ(); });
    test.setWork(null);
    // Late answer of older pick Y arrives before list finishes: must not re-enter asking.
    await act(async () => { releaseY(); });
    releaseList();
    await test.ready();
    test.selection('x');
    expect(test.views.readSaveBlocks()).toEqual([]);
    expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x');
  });

  it('question open (another guard, empty slot): stays asking until answered; leave opens Y, stay restores X', async () => {
    // Part A: stay
    const testStay = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY1!: () => void;
    testStay.store.getHold.set('y', new Promise(resolve => { releaseY1 = resolve; }));
    testStay.mount();
    testStay.openMyMenu('y');
    await testStay.ready();
    // Form guard dirty before Y's read finishes (slot is empty) -> apply returns 'held'.
    testStay.dirty(true);
    await act(async () => { releaseY1(); });
    await waitFor(() => expect(testStay.leave).not.toBeNull());
    // While question is open: arrival NOT judged, X NOT handed over, empty slot still blocked with loading!
    expect(testStay.panelOpens).not.toHaveBeenCalled();
    expect(testStay.blockTexts()).toEqual([LOADING_KO]);

    // Stay (cancel): asking ends, X's panels come back!
    act(() => testStay.leave?.cancel());
    await waitFor(() => expect(testStay.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(testStay.views.readSaveBlocks()).toEqual([]);
    cleanup();

    // Part B: leave
    const testLeave = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY2!: () => void;
    testLeave.store.getHold.set('y', new Promise(resolve => { releaseY2 = resolve; }));
    testLeave.mount();
    testLeave.openMyMenu('y');
    await testLeave.ready();
    testLeave.dirty(true);
    await act(async () => { releaseY2(); });
    await waitFor(() => expect(testLeave.leave).not.toBeNull());
    expect(testLeave.panelOpens).not.toHaveBeenCalled();
    expect(testLeave.blockTexts()).toEqual([LOADING_KO]);

    // Leave (confirm): Y's panels delivered, allowed!
    act(() => testLeave.leave?.confirm());
    await waitFor(() => testLeave.selection('y'));
    expect(testLeave.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    expect(testLeave.views.readSaveBlocks()).toEqual([]);
  });

  it('question open with W on screen: W can be saved while open; stay keeps W with X behind it; leave opens Y over W', async () => {
    // Part A: stay with W on screen when Y opens the discard question
    let releaseScope1!: () => void;
    const testStay = setup({ validateScopeHold: new Promise<void>(resolve => { releaseScope1 = resolve; }) });
    window.sessionStorage.setItem(key, 'x');
    let releaseY1!: () => void;
    testStay.store.getHold.set('y', new Promise(resolve => { releaseY1 = resolve; }));
    testStay.mount();
    testStay.openMyMenu('y');
    await testStay.flush();
    // W and a dirty guard are present before Y's apply starts, so the question opens with W on screen when Y resolves.
    testStay.setWork(panelsW, 'costly');
    testStay.dirty(true);
    await act(async () => { releaseScope1(); });
    await testStay.ready();
    await act(async () => { releaseY1(); });
    await waitFor(() => expect(testStay.leave).not.toBeNull());
    expect(testStay.views.readSaveBlocks()).toEqual([]);
    expect(testStay.panelOpens).not.toHaveBeenCalled();

    // Stay keeps W with X behind it, and overwrite asks naming X's removed panels.
    act(() => testStay.leave?.cancel());
    await testStay.flush();
    testStay.selection('x');
    expect(testStay.panelOpens).not.toHaveBeenCalled();
    const over = testStay.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);
    cleanup();

    // Part B: leave with W on screen when Y opens the discard question
    let releaseScope2!: () => void;
    const testLeave = setup({ validateScopeHold: new Promise<void>(resolve => { releaseScope2 = resolve; }) });
    window.sessionStorage.setItem(key, 'x');
    let releaseY2!: () => void;
    testLeave.store.getHold.set('y', new Promise(resolve => { releaseY2 = resolve; }));
    testLeave.mount();
    testLeave.openMyMenu('y');
    await testLeave.flush();
    testLeave.setWork(panelsW, 'costly');
    testLeave.dirty(true);
    await act(async () => { releaseScope2(); });
    await testLeave.ready();
    await act(async () => { releaseY2(); });
    await waitFor(() => expect(testLeave.leave).not.toBeNull());
    expect(testLeave.views.readSaveBlocks()).toEqual([]);
    expect(testLeave.panelOpens).not.toHaveBeenCalled();

    // Leave delivers Y's panels over W.
    act(() => testLeave.leave?.confirm());
    await waitFor(() => testLeave.selection('y'));
    expect(testLeave.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    expect(testLeave.views.readSaveBlocks()).toEqual([]);
  });

  it('condition set as X (N2): blocked while asking on empty slot, allowed once W is made or after end, and its record is taken when Y is given up', async () => {
    const csX = testSavedView({
      id: 'cs-x', name: 'Cond X', kind: 'condition-set', context: period, savedScopeId: 'MEM',
    });
    const test = setup({ extraViews: [csX] });
    window.sessionStorage.setItem(key, 'cs-x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();

    // Blocked with loading while asking on an empty slot (section 14/15), then allowed once W is made.
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    test.setWork(panelsW, 'costly');
    await test.flush();
    expect(test.views.readSaveBlocks()).toEqual([]);
    await act(async () => { releaseY(); });
    await test.flush();
    test.selection('cs-x');
    expect(test.panelOpens).not.toHaveBeenCalled();

    // Condition set record was taken (not held back by W), so overwrite succeeds.
    await act(async () => {
      expect(await test.views.saveToSelected()).toMatchObject({ ok: true, value: { view: { id: 'cs-x', version: 2 } } });
    });
  });

  it('equal panels (N2): when W equals X and Y is given up, X opens cleanly and overwrite does not ask', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();

    // Make panels equal to X's panels while Y is reading -> Y cancels, then X restores.
    test.setWork(panelsX, 'easy');
    await act(async () => { releaseY(); });
    await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    test.selection('x');
    // Handover settled because equal panels opened as X's own -> overwrite does not ask.
    const over = test.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss).toBeNull();
  });

  it('X has no panels or no X: blocked with loading while asking on empty slot, then allowed after end', async () => {
    const noPanelsX = menuView('empty-x', null);
    const test = setup({ extraViews: [noPanelsX] });
    window.sessionStorage.setItem(key, 'empty-x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    await act(async () => { releaseY(); });
    await waitFor(() => test.selection('y'));
    expect(test.views.readSaveBlocks()).toEqual([]);
    cleanup();
    window.sessionStorage.clear();

    const testNone = setup();
    let releaseY2!: () => void;
    testNone.store.getHold.set('y', new Promise(resolve => { releaseY2 = resolve; }));
    testNone.mount();
    testNone.openMyMenu('y');
    await testNone.ready();
    expect(testNone.blockTexts()).toEqual([LOADING_KO]);
    await act(async () => { releaseY2(); });
    await waitFor(() => testNone.selection('y'));
    expect(testNone.views.readSaveBlocks()).toEqual([]);
  });

  it('W is closed after the end: empty slot is allowed and stays empty', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    test.setWork(panelsW, 'costly');
    await act(async () => { releaseY(); });
    await test.flush();
    expect(test.panelOpens).not.toHaveBeenCalled();

    // User closes W after the pick ended -> allowed, stays empty.
    test.setWork(null, null);
    await test.flush();
    expect(test.views.readSaveBlocks()).toEqual([]);
    expect(test.panelOpens).not.toHaveBeenCalled();
  });

  it('Scope change while asking: new arrival, pick dropped, X comes back on empty slot', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);

    // Scope change drops the pick and starts a new arrival; X restores on the empty slot.
    act(() => test.host.setGlobal({ scopeId: 'FDRY' }));
    await test.ready();
    await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(test.views.readSaveBlocks()).toEqual([]);
    await act(async () => { releaseY(); });
    await test.flush();
    test.selection('x');
    expect(test.panelOpens).toHaveBeenCalledTimes(1);
  });

  it('session renewal while asking: new arrival, pick dropped, X comes back on empty slot', async () => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.panelOpens).not.toHaveBeenCalled();

    // Session renewal retires the pick's generation and starts a new arrival; X restores on the empty slot.
    test.renew();
    await test.ready();
    await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
    expect(test.views.readSaveBlocks()).toEqual([]);
    await act(async () => { releaseY(); });
    await test.flush();
    test.selection('x');
    expect(test.panelOpens).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['list before pick end', true],
    ['list after pick end', false],
  ] as const)('C1: differing address (%s, W): X stays selected behind W', async (_order, listBefore) => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = test.store.list.bind(test.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    if (!listBefore) {
      test.store.list = async q => { await listHold; return origList(q); };
    }
    test.mount();
    // Default link `/?scopeId=MEM` differs from X's conditions (`period` + `filter=x`).
    test.openMyMenu('y');
    if (listBefore) await test.ready();
    else await test.flush();
    expect(test.host.page).not.toEqual([['filter', 'x']]);
    expect(test.host.global.from).not.toBe(period.from);

    test.setWork(panelsW, 'costly');
    await act(async () => { releaseY(); });
    await test.flush();
    if (!listBefore) {
      releaseList();
      await test.ready();
    }
    await test.flush();
    test.selection('x');
    expect(test.panelOpens).not.toHaveBeenCalled();
    const over = test.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy).not.toBeNull();
    expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);
  });

  it.each([
    ['list first: X back', true],
    ['list later: X cleared, nothing handed over, saving allowed', false],
  ] as const)('C1: empty slot (address change to differing address), %s — matches same steps without a pick', async (_label, listBefore) => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const otherAddress = '/?scopeId=MEM&filter=other';

    const runScenario = async (withPick: boolean) => {
      const test = setup();
      window.sessionStorage.setItem(key, 'x');
      let releaseY!: () => void;
      if (withPick) test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
      const origList = test.store.list.bind(test.store);
      let releaseList!: () => void;
      const listHold = new Promise<void>(resolve => { releaseList = resolve; });
      if (!listBefore) {
        test.store.list = async q => { await listHold; return origList(q); };
      }
      test.mount();
      if (withPick) test.openMyMenu('y', '/?scopeId=MEM');
      else act(() => test.host.navigate(xAddress));
      if (listBefore) await test.ready();
      else await test.flush();

      act(() => test.host.navigate(otherAddress));
      await test.flush();
      if (!listBefore) {
        releaseList();
        await test.ready();
      }
      if (listBefore) await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
      else await waitFor(() => test.selection(null));
      if (withPick) {
        await act(async () => { releaseY(); });
        await test.flush();
      }
      const selected = test.views.selected?.view.id ?? null;
      const opened = test.panelOpens.mock.calls.map(([panels, id]) => ({ panels, id }));
      const blocks = test.blockTexts();
      let saveOk = false;
      await act(async () => {
        const res = await test.views.saveAs({ name: `AfterAddressChange-${withPick ? 'pick' : 'plain'}`, kind: 'menu-view' });
        saveOk = res.ok;
      });
      cleanup();
      window.sessionStorage.clear();
      return { selected, opened, blocks, saveOk };
    };

    const withPick = await runScenario(true);
    const withoutPick = await runScenario(false);
    expect(withPick).toEqual(withoutPick);
    if (listBefore) {
      expect(withPick).toEqual({ selected: 'x', opened: [{ panels: panelsX, id: 'x' }], blocks: [], saveOk: true });
    } else {
      expect(withPick).toEqual({ selected: null, opened: [], blocks: [], saveOk: true });
    }
  });

  it.each([
    ['empty slot, list before', 'empty', true],
    ['empty slot, list after', 'empty', false],
    ['W after mount, list before', 'work', true],
    ['W after mount, list after', 'work', false],
  ] as const)('C1: late screen support registration (%s): second click X before page mounts keeps X', async (_label, slotKind, listBefore) => {
    const registry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
      menus: [
        { ...menu, id: 'home', path: '/', primary: true, savedViews: 'screen', pageKeys: support.pageKeys, contextResetKeys: ['level'],
          drill: { levels: [{ key: 'level', label }] }, query: { mode: 'apply', autoApplyDefault: false } },
        { ...menu, id: 'plain', path: '/plain', pageKeys: [], features: { ...menu.features, savedView: false } },
      ],
    });
    window.history.replaceState(null, '', registry.canonicalHref('/plain'));
    window.sessionStorage.setItem(key, 'x');
    const store = createFakeSavedViewStore([menuView('x', panelsX), menuView('y', panelsY)]);
    let releaseY!: () => void;
    store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = store.list.bind(store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    if (!listBefore) {
      store.list = async q => { await listHold; return origList(q); };
    }
    const session = testSession(['platform:view']);
    const adapter = testAdapter({ session: () => session });
    const panelOpens = vi.fn();
    let views!: ReturnType<typeof useSavedViews>;
    let open!: ReturnType<typeof useMyMenus>['open'];
    let setPageMounted!: (v: boolean) => void;
    let setSlot!: (next: { value: MenuViewPanels | null; unsaved: 'easy' | 'costly' | null; lifetime?: object }) => void;

    function LazyPage() {
      useSavedViewSupport(support);
      views = useSavedViews();
      const [slot, keepSlot] = useState<{ value: MenuViewPanels | null; unsaved: 'easy' | 'costly' | null; lifetime: object }>(() => ({
        value: null, unsaved: null, lifetime: {},
      }));
      setSlot = next => keepSlot({ value: next.value, unsaved: next.unsaved, lifetime: next.lifetime ?? {} });
      useSavedViewPanels({
        value: slot.value,
        lifetime: slot.lifetime,
        unsaved: slot.unsaved,
        onOpen: (outcome, viewId) => {
          panelOpens(outcome, viewId);
          if (outcome !== 'unreadable') keepSlot({ value: outcome, unsaved: null, lifetime: {} });
        },
      });
      return null;
    }

    function Shell() {
      const host = useHostPlatform();
      open = useMyMenus().open;
      const [mounted, setMounted] = useState(false);
      setPageMounted = setMounted;
      if (host.route?.menu.id !== 'home' || !mounted) return null;
      return <LazyPage />;
    }

    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
          <Shell />
        </PlatformProvider>
      </I18nProvider>,
    );

    // Pick Y from another menu at a differing address; before the lazy page mounts, click X in My Menu.
    act(() => open?.('home', 'y', '/?scopeId=MEM'));
    act(() => open?.('home', 'x', '/?scopeId=MEM'));
    // Now the lazy page mounts and registers its support.
    act(() => setPageMounted(true));
    if (listBefore) {
      await waitFor(() => expect(views?.status).toBe('ready'));
    } else {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    }

    if (slotKind === 'work') {
      act(() => setSlot({ value: panelsW, unsaved: 'costly' }));
      if (!listBefore) {
        releaseList();
        await waitFor(() => expect(views?.status).toBe('ready'));
      }
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(views?.selected?.view.id).toBe('x');
      if (listBefore) {
        expect(panelOpens).toHaveBeenCalledWith(panelsX, 'x');
      } else {
        expect(panelOpens).not.toHaveBeenCalled();
        const over = views!.startSave().overwrite();
        expect(over.refused).toBeNull();
        expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);
      }
    } else {
      if (!listBefore) {
        releaseList();
        await waitFor(() => expect(views?.status).toBe('ready'));
      }
      await waitFor(() => expect(panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
      expect(views?.selected?.view.id).toBe('x');
      expect(views?.readSaveBlocks()).toEqual([]);
    }
    await act(async () => { releaseY(); });
  });

  it.each([
    ['list before pick end', true],
    ['list after pick end', false],
  ] as const)('C1: X deleted meanwhile (%s): cleared, same result', async (_order, listBefore) => {
    const test = setup();
    window.sessionStorage.setItem(key, 'x');
    test.store.rows.delete('x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    const origList = test.store.list.bind(test.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    if (!listBefore) {
      test.store.list = async q => { await listHold; return origList(q); };
    }
    test.mount();
    test.openMyMenu('y');
    if (listBefore) await test.ready();
    else await test.flush();

    test.setWork(panelsW, 'costly');
    await act(async () => { releaseY(); });
    await test.flush();
    if (!listBefore) {
      releaseList();
      await test.ready();
    }
    await waitFor(() => test.selection(null));
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it('C1 control: ordinary entry at differing address clears X, including with an open question from the ordinary picker', async () => {
    // Part A: ordinary entry with no pick
    const plain = setup();
    window.sessionStorage.setItem(key, 'x');
    plain.mount();
    act(() => plain.host.navigate('/?scopeId=MEM'));
    await plain.ready();
    await waitFor(() => plain.selection(null));
    cleanup();
    window.sessionStorage.clear();

    // Part B: ordinary entry with an open question from the ordinary view picker while list is pending -> ready
    const withQuestion = setup();
    window.sessionStorage.setItem(key, 'x');
    const origList = withQuestion.store.list.bind(withQuestion.store);
    let releaseList!: () => void;
    const listHold = new Promise<void>(resolve => { releaseList = resolve; });
    withQuestion.store.list = async q => { await listHold; return origList(q); };
    withQuestion.mount();
    act(() => withQuestion.host.navigate('/?scopeId=MEM'));
    await withQuestion.flush();

    withQuestion.dirty(true);
    let pendingSelect!: Promise<unknown>;
    act(() => { pendingSelect = withQuestion.views.select('z'); });
    await waitFor(() => expect(withQuestion.leave).not.toBeNull());

    releaseList();
    await withQuestion.ready();
    // Cancel the ordinary picker's question: the entry had no sidebar pick, so X is still compared and cleared.
    act(() => withQuestion.leave?.cancel());
    await act(async () => { await pendingSelect; });
    await waitFor(() => withQuestion.selection(null));
  });

  it.each(['error', 'forbidden'] as const)('C2: Scope %s with ready list clears loading and matches no-pick saveAs; valid retry reads and opens Y', async verdict => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);

    // Reference: same arrival without a pick
    let releaseRefScope!: () => void;
    const refScopeHold = new Promise<void>(resolve => { releaseRefScope = resolve; });
    const ref = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        await refScopeHold;
        if (verdict === 'error') throw new Error('scope error');
        return { status: 'forbidden', grantedRooms: [] };
      },
    });
    window.sessionStorage.setItem(key, 'x');
    ref.mount();
    act(() => ref.host.navigate(xAddress));
    await ref.ready();
    releaseRefScope();
    await waitFor(() => expect(ref.host.scope.status).toBe(verdict));
    await ref.flush();
    expect(ref.blockTexts()).toEqual([]);
    let refSave!: Awaited<ReturnType<typeof ref.views.saveAs>>;
    await act(async () => { refSave = await ref.views.saveAs({ name: 'Ref', kind: 'menu-view' }); });
    cleanup();
    window.sessionStorage.clear();

    // Arrival with a pick
    let scopeOutcome: 'pending' | 'fail' | 'valid' = 'pending';
    let releasePickScope!: () => void;
    const pickScopeHold = new Promise<void>(resolve => { releasePickScope = resolve; });
    const test = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        if (scopeOutcome === 'pending') await pickScopeHold;
        if (scopeOutcome === 'fail') {
          if (verdict === 'error') throw new Error('scope error');
          return { status: 'forbidden', grantedRooms: [] };
        }
        return { status: 'valid', grantedRooms: [] };
      },
    });
    window.sessionStorage.setItem(key, 'x');
    const getSpy = vi.spyOn(test.store, 'get');
    test.mount();
    test.openMyMenu('y', xAddress);
    await test.ready();
    // While Scope validation is pending: blocked with loading, Y not read yet.
    expect(test.host.scope.status).toBe('validating');
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(getSpy).not.toHaveBeenCalled();

    // Scope check ends without valid: no loading reason, Y still not read, saveAs matches no-pick arrival.
    scopeOutcome = 'fail';
    releasePickScope();
    await waitFor(() => expect(test.host.scope.status).toBe(verdict));
    await test.flush();
    expect(test.blockTexts()).toEqual([]);
    expect(getSpy).not.toHaveBeenCalled();
    let pickSave!: Awaited<ReturnType<typeof test.views.saveAs>>;
    await act(async () => { pickSave = await test.views.saveAs({ name: 'Pick', kind: 'menu-view' }); });
    expect(pickSave).toEqual(refSave);

    // Retry makes Scope valid: Y is read, opens, saving allowed.
    scopeOutcome = 'valid';
    act(() => test.host.retryScope());
    await waitFor(() => expect(test.host.scope.status).toBe('valid'));
    await waitFor(() => test.selection('y'));
    expect(getSpy).toHaveBeenCalledWith('y');
    expect(test.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    expect(test.views.readSaveBlocks()).toEqual([]);
    await act(async () => {
      expect(await test.views.saveAs({ name: 'AfterRetry', kind: 'menu-view' })).toMatchObject({ ok: true });
    });
  });

  it.each(['failed', 'pending'] as const)('C2: Scope failed with list %s matches no-pick save reason and saveAs', async listKind => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const run = async (withPick: boolean) => {
      const test = setup({
        hideBodyOnInvalidScope: true,
        validateScope: async () => { throw new Error('scope error'); },
      });
      window.sessionStorage.setItem(key, 'x');
      let releaseList!: () => void;
      if (listKind === 'failed') {
        test.store.list = async () => { throw new Error('list failed'); };
      } else {
        const origList = test.store.list.bind(test.store);
        const hold = new Promise<void>(resolve => { releaseList = resolve; });
        test.store.list = async q => { await hold; return origList(q); };
      }
      test.mount();
      if (withPick) test.openMyMenu('y', xAddress);
      else act(() => test.host.navigate(xAddress));
      await waitFor(() => expect(test.host.scope.status).toBe('error'));
      if (listKind === 'failed') await waitFor(() => expect(test.views.status).toBe('unavailable'));
      else await test.flush();
      const blocks = test.blockTexts();
      let saveRes!: Awaited<ReturnType<typeof test.views.saveAs>>;
      await act(async () => { saveRes = await test.views.saveAs({ name: `ScopeFail-${listKind}`, kind: 'menu-view' }); });
      releaseList?.();
      cleanup();
      window.sessionStorage.clear();
      return { blocks, saveRes };
    };

    const withPick = await run(true);
    const withoutPick = await run(false);
    expect(withPick).toEqual(withoutPick);
    expect(withPick.blocks).toEqual([listKind === 'failed' ? FAILED_KO : LOADING_KO]);
    expect(withPick.saveRes).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
  });

  it.each(['opens', 'fails', 'work', 'address-change'] as const)('C2: Scope fails then retry valid with Y held (%s): X never handed over while asking', async ending => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const pickId = ending === 'fails' ? 'missing-y' : 'y';
    let scopeStep: 'fail' | 'retry-hold' | 'valid' = 'fail';
    let releaseRetryScope!: () => void;
    const retryScopeHold = new Promise<void>(resolve => { releaseRetryScope = resolve; });
    const test = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        if (scopeStep === 'fail') throw new Error('scope error');
        if (scopeStep === 'retry-hold') await retryScopeHold;
        return { status: 'valid', grantedRooms: [] };
      },
    });
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set(pickId, new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu(pickId, xAddress);
    await test.ready();
    await waitFor(() => expect(test.host.scope.status).toBe('error'));
    await test.flush();

    // 1. Scope failed with ready list: nothing of X handed over, no loading reason, saveAs unavailable.
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.blockTexts()).toEqual([]);
    await act(async () => {
      expect(await test.views.saveAs({ name: 'AtFailed', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'unavailable' });
    });

    // 2. Retry checking again (validating): nothing of X handed over, loading reason, saveAs blocked.
    scopeStep = 'retry-hold';
    act(() => test.host.retryScope());
    await waitFor(() => expect(test.host.scope.status).toBe('validating'));
    await test.flush();
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    await act(async () => {
      expect(await test.views.saveAs({ name: 'AtChecking', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });

    // 3. Scope becomes valid while Y's by-ID read is HELD: nothing of X handed over, loading reason, saveAs blocked.
    scopeStep = 'valid';
    releaseRetryScope();
    await waitFor(() => expect(test.host.scope.status).toBe('valid'));
    await test.ready();
    await test.flush();
    expect(test.panelOpens).not.toHaveBeenCalled();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    await act(async () => {
      expect(await test.views.saveAs({ name: 'AtReadingY', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });

    // 4. Four ends:
    if (ending === 'opens') {
      await act(async () => { releaseY(); });
      await waitFor(() => test.selection('y'));
      expect(test.panelOpens).toHaveBeenCalledTimes(1);
      expect(test.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
      expect(test.views.readSaveBlocks()).toEqual([]);
      await act(async () => {
        expect(await test.views.saveAs({ name: 'AfterOpenY', kind: 'menu-view' })).toMatchObject({ ok: true });
      });
    } else if (ending === 'fails') {
      await act(async () => { releaseY(); });
      await waitFor(() => test.selection(null));
      expect(test.panelOpens).not.toHaveBeenCalled();
      expect(test.views.readSaveBlocks()).toEqual([]);
      await act(async () => {
        expect(await test.views.saveAs({ name: 'AfterFailY', kind: 'menu-view' })).toMatchObject({ ok: true });
      });
    } else if (ending === 'work') {
      test.setWork(panelsW, 'costly');
      expect(test.views.readSaveBlocks()).toEqual([]);
      await act(async () => { releaseY(); });
      await test.flush();
      test.selection('x');
      expect(test.panelOpens).not.toHaveBeenCalled();
      const over = test.views.startSave().overwrite();
      expect(over.refused).toBeNull();
      expect(over.loss?.newerCopy).not.toBeNull();
      expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toEqual(['panel-x']);
    } else {
      act(() => test.host.navigate('/?scopeId=MEM&filter=other'));
      await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(panelsX, 'x'));
      test.selection('x');
      expect(test.views.readSaveBlocks()).toEqual([]);
      await act(async () => { releaseY(); });
      await test.flush();
      expect(test.panelOpens).toHaveBeenCalledTimes(1);
    }
  });

  it('C2: Scope failed with W on screen (body stays mounted) answers saveAs identically to arrival without a pick', async () => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);

    const runWithW = async (withPick: boolean) => {
      const test = setup({
        hideBodyOnInvalidScope: false,
        validateScope: async () => { throw new Error('scope error'); },
      });
      window.sessionStorage.setItem(key, 'x');
      test.mount();
      if (withPick) test.openMyMenu('y', xAddress);
      else act(() => test.host.navigate(xAddress));
      await test.ready();
      await waitFor(() => expect(test.host.scope.status).toBe('error'));
      test.setWork(panelsW, 'costly');
      await test.flush();
      const blocks = test.blockTexts();
      let res!: Awaited<ReturnType<typeof test.views.saveAs>>;
      await act(async () => { res = await test.views.saveAs({ name: 'WorkOnFailedScope', kind: 'menu-view' }); });
      const savedPanels = res.ok && res.value.view.kind === 'menu-view' ? res.value.view.panels : null;
      cleanup();
      window.sessionStorage.clear();
      return { blocks, ok: res.ok, savedPanels };
    };

    const withPick = await runWithW(true);
    const withoutPick = await runWithW(false);
    expect(withPick).toEqual(withoutPick);
    expect(withPick).toEqual({ blocks: [], ok: true, savedPanels: panelsW });
  });

  it('section 12 (corrected in 14/15): X missing from ready list allows saving on failed Scope and without pick, blocks with loading while Y is read on valid Scope, and retry/open/give-up still work', async () => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);

    const runSaveCheck = async (scopeKind: 'failed' | 'valid', withPick: boolean) => {
      const test = setup({
        hideBodyOnInvalidScope: true,
        validateScope: async () => {
          if (scopeKind === 'failed') throw new Error('scope error');
          return { status: 'valid', grantedRooms: [] };
        },
      });
      test.store.rows.delete('x');
      window.sessionStorage.setItem(key, 'x');
      let releaseY!: () => void;
      if (withPick) test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
      test.mount();
      if (withPick) test.openMyMenu('y', xAddress);
      else act(() => test.host.navigate(xAddress));
      await test.ready();
      await waitFor(() => expect(test.host.scope.status).toBe(scopeKind === 'failed' ? 'error' : 'valid'));
      await test.flush();
      const blocks = test.blockTexts();
      const refused = test.views.startSave().refused;
      let saveRes!: Awaited<ReturnType<typeof test.views.saveAs>>;
      await act(async () => { saveRes = await test.views.saveAs({ name: `S12-${scopeKind}-${withPick}`, kind: 'menu-view' }); });
      releaseY?.();
      cleanup();
      window.sessionStorage.clear();
      return { blocks, refused, saveOk: saveRes.ok, saveReason: saveRes.ok ? null : saveRes.reason };
    };

    const failedNoPick = await runSaveCheck('failed', false);
    const failedWithPick = await runSaveCheck('failed', true);
    const validNoPick = await runSaveCheck('valid', false);
    const validWithPick = await runSaveCheck('valid', true);
    const allowed = { blocks: [], refused: null, saveOk: true, saveReason: null };
    const blocked = { blocks: [LOADING_KO], refused: { ok: false, reason: 'invalid', code: 'blocked' }, saveOk: false, saveReason: 'invalid' };
    expect({ failedNoPick, failedWithPick, validNoPick, validWithPick }).toEqual({
      failedNoPick: allowed,
      failedWithPick: allowed,
      validNoPick: allowed,
      validWithPick: blocked,
    });
    expect(failedWithPick).toEqual(failedNoPick);

    // Failed Scope + pick: retry valid still reads and opens Y.
    let scopeFails = true;
    const failedRetry = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        if (scopeFails) throw new Error('scope error');
        return { status: 'valid', grantedRooms: [] };
      },
    });
    failedRetry.store.rows.delete('x');
    window.sessionStorage.setItem(key, 'x');
    const getSpy = vi.spyOn(failedRetry.store, 'get');
    failedRetry.mount();
    failedRetry.openMyMenu('y', xAddress);
    await failedRetry.ready();
    await waitFor(() => expect(failedRetry.host.scope.status).toBe('error'));
    await failedRetry.flush();
    expect(failedRetry.blockTexts()).toEqual([]);
    expect(failedRetry.views.startSave().refused).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
    scopeFails = false;
    act(() => failedRetry.host.retryScope());
    await waitFor(() => expect(failedRetry.host.scope.status).toBe('valid'));
    await waitFor(() => failedRetry.selection('y'));
    expect(getSpy).toHaveBeenCalledWith('y');
    expect(failedRetry.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    cleanup();
    window.sessionStorage.clear();

    // Valid Scope + pick: blocked while Y is held, then Y opens and lifts the block.
    const validOpens = setup();
    validOpens.store.rows.delete('x');
    window.sessionStorage.setItem(key, 'x');
    let releaseOpenY!: () => void;
    validOpens.store.getHold.set('y', new Promise(resolve => { releaseOpenY = resolve; }));
    validOpens.mount();
    validOpens.openMyMenu('y', xAddress);
    await validOpens.ready();
    await validOpens.flush();
    expect(validOpens.blockTexts()).toEqual([LOADING_KO]);
    expect(validOpens.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => { releaseOpenY(); });
    await waitFor(() => validOpens.selection('y'));
    expect(validOpens.panelOpens).toHaveBeenCalledWith(panelsY, 'y');
    expect(validOpens.views.readSaveBlocks()).toEqual([]);
    cleanup();
    window.sessionStorage.clear();

    // Valid Scope + pick: blocked while Y is held; giving up Y clears the stale ID and lifts the block.
    const validGivenUp = setup();
    validGivenUp.store.rows.delete('x');
    window.sessionStorage.setItem(key, 'x');
    let releaseGiveUpY!: () => void;
    validGivenUp.store.getHold.set('y', new Promise(resolve => { releaseGiveUpY = resolve; }));
    validGivenUp.mount();
    validGivenUp.openMyMenu('y', xAddress);
    await validGivenUp.ready();
    await validGivenUp.flush();
    expect(validGivenUp.blockTexts()).toEqual([LOADING_KO]);
    expect(validGivenUp.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    act(() => validGivenUp.host.navigate('/?scopeId=MEM&filter=other'));
    await waitFor(() => expect(window.sessionStorage.getItem(key)).toBe(''));
    validGivenUp.selection(null);
    expect(validGivenUp.views.readSaveBlocks()).toEqual([]);
    expect(validGivenUp.panelOpens).not.toHaveBeenCalled();
    await act(async () => { releaseGiveUpY(); });
    await validGivenUp.flush();
    expect(validGivenUp.panelOpens).not.toHaveBeenCalled();
    validGivenUp.selection(null);
  });

  it.each(['failed', 'valid'] as const)('section 12 (corrected in 14/15): X in ready list but denied (%s Scope)', async scopeKind => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const test = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        if (scopeKind === 'failed') throw new Error('scope error');
        return { status: 'valid', grantedRooms: [] };
      },
    });
    const origList = test.store.list.bind(test.store);
    test.store.list = async q => (await origList(q)).map(item => (!item.denied && item.view.id === 'x' ? { id: 'x', denied: true, reason: 'scope' as const } : item));
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y', xAddress);
    await test.ready();
    await waitFor(() => expect(test.host.scope.status).toBe(scopeKind === 'failed' ? 'error' : 'valid'));
    await test.flush();
    expect(test.views.menuViews.some(item => item.denied && item.id === 'x')).toBe(true);
    if (scopeKind === 'failed') {
      expect(test.blockTexts()).toEqual([]);
      expect(test.views.startSave().refused).toBeNull();
      await act(async () => {
        expect(await test.views.saveAs({ name: `Denied-${scopeKind}`, kind: 'menu-view' })).toMatchObject({ ok: true });
      });
    } else {
      expect(test.blockTexts()).toEqual([LOADING_KO]);
      expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
      await act(async () => {
        expect(await test.views.saveAs({ name: `Denied-${scopeKind}`, kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
      });
    }
    releaseY();
  });

  it('section 13: list being read again (refresh) blocks with loading even when X was absent from earlier ready list (failed Scope)', async () => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const test = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => { throw new Error('scope error'); },
    });
    test.store.rows.delete('x');
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y', xAddress);
    await test.ready();
    await waitFor(() => expect(test.host.scope.status).toBe('error'));
    await test.flush();
    expect(test.blockTexts()).toEqual([]);

    // Hold the next list read and trigger refresh: list is on its way again.
    let releaseSecondList!: () => void;
    test.store.listHold = new Promise(resolve => { releaseSecondList = resolve; });
    act(() => test.views.refresh());
    await test.flush();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => {
      expect(await test.views.saveAs({ name: 'WhileRereading', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });

    releaseSecondList();
    releaseY();
  });

  it.each(['valid', 'failed'] as const)('section 13: list failed with pick blocks with %s-Scope reason', async scopeKind => {
    const xAddress = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'x']]);
    const test = setup({
      hideBodyOnInvalidScope: true,
      validateScope: async () => {
        if (scopeKind === 'failed') throw new Error('scope error');
        return { status: 'valid', grantedRooms: [] };
      },
    });
    test.store.rows.delete('x');
    test.store.list = async () => { throw new Error('list failed'); };
    window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y', xAddress);
    await waitFor(() => expect(test.host.scope.status).toBe(scopeKind === 'failed' ? 'error' : 'valid'));
    await waitFor(() => expect(test.views.status).toBe('unavailable'));
    await test.flush();
    expect(test.blockTexts()).toEqual([scopeKind === 'valid' ? LOADING_KO : FAILED_KO]);
    expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => {
      expect(await test.views.saveAs({ name: `ListFail-${scopeKind}`, kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });
    releaseY();
  });

  it('section 13: ready list of an earlier Scope does not clear blocking for a pick on a new Scope while its list is loading', async () => {
    const test = setup({ startOn: '/?scopeId=MEM' });
    test.store.rows.delete('x');
    window.sessionStorage.setItem(key, 'x');
    test.mount();
    await test.ready();
    await test.flush();

    // Leave to another menu and re-enter on a different Scope with a pick while the new Scope's list is held.
    act(() => test.host.navigate('/plain'));
    await test.flush();
    window.sessionStorage.setItem(key, 'x');
    let releaseList!: () => void;
    test.store.listHold = new Promise(resolve => { releaseList = resolve; });
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.openMyMenu('y', '/?scopeId=FDRY');
    await test.flush();
    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => {
      expect(await test.views.saveAs({ name: 'NewScopeLoading', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });
    releaseList();
    releaseY();
  });

  it('section 13 (without a pick): view just saved and absent from an earlier ready list is still found via orderListAndRead', async () => {
    // A cross-menu pick starts a new `gen`, so `fresh` from an earlier write never carries into a pick arrival; tested without a pick on the same `gen`.
    const test = setup({ startOn: '/?scopeId=MEM' });
    const origList = test.store.list.bind(test.store);
    let createdId = '';
    test.store.list = async q => {
      const items = await origList(q);
      return items.filter(item => !item.denied && item.view.id !== createdId);
    };
    test.mount();
    await test.ready();
    // Create a new menu view with panels (via store.save so list stays on its earlier seq without it), then select it so `fresh.seq > loaded.seq`.
    const created = await test.store.save({
      schemaVersion: 1, kind: 'menu-view', name: 'JustSaved', menuId: 'home', menuSchemaVersion: 1,
      context: period, page: [['filter', 'fresh']], savedScopeId: 'MEM', chartOptions: {}, layout: null, panels: panelsX,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    createdId = created.value.view.id;
    await act(async () => {
      expect(await test.views.select(createdId)).toMatchObject({ ok: true });
    });
    await test.flush();
    // Ready list does not contain `createdId`, yet `orderListAndRead` resolves it from `fresh`.
    expect(test.views.status).toBe('ready');
    expect(test.views.menuViews.some(item => !item.denied && item.view.id === createdId)).toBe(false);
    test.selection(createdId);
    // With the page body away on the same `gen`, saving answers `unavailable` (as with X), not free.
    test.setPageLoading(true);
    await test.flush();
    expect(test.blockTexts()).toEqual([]);
    expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'unavailable' });
    await act(async () => {
      expect(await test.views.saveAs({ name: 'JustSavedAway', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'unavailable' });
    });
  });

  it.each([
    ['no X', 'none'],
    ['X gone', 'gone'],
    ['X a condition set', 'condition-set'],
    ['X without panels', 'no-panels'],
  ] as const)('section 14/15 (%s): empty slot while Y is read is blocked with loading in readSaveBlocks, startSave().refused and saveAs', async (_label, xKind) => {
    const extraViews = xKind === 'condition-set'
      ? [testSavedView({ id: 'cs-x', name: 'Cond X', kind: 'condition-set', context: period, savedScopeId: 'MEM' })]
      : xKind === 'no-panels'
        ? [menuView('empty-x', null)]
        : [];
    const test = setup({ extraViews });
    if (xKind === 'gone') {
      test.store.rows.delete('x');
      window.sessionStorage.setItem(key, 'x');
    } else if (xKind === 'condition-set') {
      window.sessionStorage.setItem(key, 'cs-x');
    } else if (xKind === 'no-panels') {
      window.sessionStorage.setItem(key, 'empty-x');
    }
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    await test.flush();

    expect(test.blockTexts()).toEqual([LOADING_KO]);
    expect(test.views.startSave().refused).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    await act(async () => {
      expect(await test.views.saveAs({ name: `Blocked-${xKind}`, kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
    });

    await act(async () => { releaseY(); });
    await waitFor(() => test.selection('y'));
    expect(test.views.readSaveBlocks()).toEqual([]);
  });

  it.each(['opens', 'fails-null', 'fails-reject', 'given-up-W', 'given-up-address'] as const)(
    'section 14/15 (no X): block lifts when pick ends (%s)',
    async ending => {
      const test = setup();
      let releaseY!: () => void;
      let rejectY!: (err: Error) => void;
      if (ending === 'fails-reject') {
        const origGet = test.store.get.bind(test.store);
        test.store.get = id => id === 'y'
          ? new Promise((_resolve, reject) => { rejectY = reject; })
          : origGet(id);
      } else {
        if (ending === 'fails-null') test.store.rows.delete('y');
        test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
      }
      test.mount();
      test.openMyMenu('y');
      await test.ready();
      await test.flush();
      expect(test.blockTexts()).toEqual([LOADING_KO]);

      if (ending === 'opens') {
        await act(async () => { releaseY(); });
        await waitFor(() => test.selection('y'));
      } else if (ending === 'fails-null') {
        await act(async () => { releaseY(); });
        await test.flush();
      } else if (ending === 'fails-reject') {
        await act(async () => { rejectY(new Error('timeout')); });
        await test.flush();
      } else if (ending === 'given-up-W') {
        test.setWork(panelsW, 'costly');
        await test.flush();
        expect(test.views.readSaveBlocks()).toEqual([]);
        await act(async () => { releaseY(); });
        await test.flush();
      } else {
        act(() => test.host.navigate('/?scopeId=MEM&filter=other'));
        await test.flush();
        await act(async () => { releaseY(); });
        await test.flush();
      }

      expect(test.views.readSaveBlocks()).toEqual([]);
      expect(test.views.startSave().refused).toBeNull();
    },
  );

  it('section 14/15 (no X with W on screen): allowed while Y is read and stores W', async () => {
    const test = setup();
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    expect(test.blockTexts()).toEqual([LOADING_KO]);

    test.setWork(panelsW, 'costly');
    await test.flush();
    expect(test.views.readSaveBlocks()).toEqual([]);
    expect(test.views.startSave().refused).toBeNull();
    let res!: Awaited<ReturnType<typeof test.views.saveAs>>;
    await act(async () => { res = await test.views.saveAs({ name: 'NoXWithW', kind: 'menu-view' }); });
    expect(res).toMatchObject({ ok: true, value: { view: { kind: 'menu-view', panels: panelsW } } });

    await act(async () => { releaseY(); });
    await test.flush();
  });

  it('section 14/15 (no X with failed Scope): answers identically to arrival without a pick', async () => {
    const run = async (withPick: boolean) => {
      const test = setup({
        hideBodyOnInvalidScope: true,
        validateScope: async () => { throw new Error('scope error'); },
      });
      let releaseY!: () => void;
      if (withPick) test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
      test.mount();
      if (withPick) test.openMyMenu('y');
      else act(() => test.host.navigate('/?scopeId=MEM'));
      await test.ready();
      await waitFor(() => expect(test.host.scope.status).toBe('error'));
      await test.flush();
      const blocks = test.blockTexts();
      const refused = test.views.startSave().refused;
      let res!: Awaited<ReturnType<typeof test.views.saveAs>>;
      await act(async () => { res = await test.views.saveAs({ name: `NoXScopeFail-${withPick}`, kind: 'menu-view' }); });
      releaseY?.();
      cleanup();
      window.sessionStorage.clear();
      return { blocks, refused, ok: res.ok };
    };
    const withPick = await run(true);
    const withoutPick = await run(false);
    expect(withPick).toEqual(withoutPick);
    expect(withPick).toEqual({ blocks: [], refused: null, ok: true });
  });

  it.each([
    ['without X', false],
    ['with X', true],
  ] as const)('section 14/15: page mounted without a panel slot is not blocked while Y is read (%s)', async (_label, hasX) => {
    const test = setup({ withPanels: false });
    if (hasX) window.sessionStorage.setItem(key, 'x');
    let releaseY!: () => void;
    test.store.getHold.set('y', new Promise(resolve => { releaseY = resolve; }));
    test.mount();
    test.openMyMenu('y');
    await test.ready();
    await test.flush();

    expect(test.views.readSaveBlocks()).toEqual([]);
    expect(test.views.startSave().refused).toBeNull();
    await act(async () => {
      expect(await test.views.saveAs({ name: `NoSlot-${hasX}`, kind: 'menu-view' })).toMatchObject({ ok: true });
    });
    await act(async () => { releaseY(); });
    await test.flush();
  });

  it('section 15: open question of the ordinary picker without a pick (no X) is not blocked', async () => {
    const test = setup({ startOn: '/?scopeId=MEM' });
    test.mount();
    await test.ready();
    test.dirty(true);
    await test.flush();
    await act(async () => {
      expect(await test.views.select('y')).toEqual({ ok: false, reason: 'held' });
    });
    await waitFor(() => expect(test.leave).not.toBeNull());

    expect(test.views.readSaveBlocks()).toEqual([]);
    expect(test.views.startSave().refused).toBeNull();
    act(() => test.leave?.cancel());
  });
});
