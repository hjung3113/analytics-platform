import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { lazy, Suspense, useLayoutEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, buildQuery, emptyGlobal, groupId, spaceId, type AddressStateStore, type MenuView, type MenuViewPanels, type Pair, type SavedViewStore, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, usePlatform, useUnsavedGuard, type MenuPlatform, type SavedViewPanelsOutcome } from '../../index';
import { PaneScreenProvider, useHoldsPanels, useHostPlatform, useLeaveRequest, useMyMenus, useSavedViews, useShareArrival, type SavedViews } from '../../host';
import type { EntryKey } from '../entry-decision';
import { createEntryRunner } from '../entry-runner';
import { ScreenSavedViews } from '../useSavedViews';
import { prepareSavedViewPreview } from '../SavedViewPreview';
import { createFakeSavedViewStore as createFakeStore, noContext, testAdapter, testSavedView as viewOf, testSession, testSpace, testViewCapabilities, ToastProbe, type FakeSavedViewStore as FakeStore } from '../../testing';
import { at } from '../../test-support';

/** A promise the test resolves by hand, to finish a store call out of order. */
function deferred(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'line'], pageKeys: ['filter'] };
const base = { group: groupId('overview'), primary: true, icon: House, label: { ko: '조회', en: 'Query' }, description: { ko: '', en: '' }, permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const, pageKeys: ['filter'], contextResetKeys: ['filter'], query: { mode: 'apply' as const } };
const menu = (id: string, path: string, savedView: boolean, primary = false) => ({ ...base, id, path, primary, savedViews: savedView ? 'screen' as const : undefined, features: { export: false, savedView, annotate: false, compare: false, board: false } });
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: base.label, icon: House, space: spaceId('mars') }], menus: [menu('home', '/', true, true), menu('plain', '/plain', false)] });
const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const query = (lineNames: string[], filter?: string) => buildQuery({ ...emptyGlobal, ...period, lineNames }, filter ? [['filter', filter]] : []);
const L1 = viewOf({ id: 'l1', name: 'L1', context: { ...period, lineNames: ['L1'] } });
const L2 = viewOf({ id: 'l2', name: 'L2', context: { ...period, lineNames: ['L2'] } });
const session = testSession(['platform:view']);

let views: SavedViews; let host: ReturnType<typeof useHostPlatform>;
function Probe() { useSavedViewSupport(support); views = useSavedViews(); host = useHostPlatform(); return <p>{views.status}</p>; }
function NoSupportProbe() { views = useSavedViews(); host = useHostPlatform(); return <p>{views.status}</p>; }
function mount(store: FakeStore | undefined, url = '/') {
  window.history.replaceState(null, '', url);
  const ui = (s: FakeStore | undefined) => <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={s}><Probe /></PlatformProvider></I18nProvider>;
  return render(ui(store));
}

function mountAutoApply(store: FakeStore, Content = Probe, search = '', adapterOverrides: Parameters<typeof testAdapter>[0] = {}) {
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu('home', '/', true, true), pageKeys: [...base.pageKeys, 'returnTo'], query: { mode: 'apply', autoApplyDefault: true } }] });
  window.history.replaceState(null, '', at(chosen.menus, 0).path + search);
  const replace = vi.spyOn(window.history, 'replaceState');
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session, ...adapterOverrides })} savedViews={store}><Content /></PlatformProvider></I18nProvider>);
  return replace;
}
const KEY = 'platform:saved-view:main-selected:v2:["u1","home"]';
beforeEach(() => window.sessionStorage.clear());
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.restoreAllMocks(); });

it('is inactive without an injected store, and the store is a host value, not part of MenuPlatform', () => {
  mount(undefined);
  expect(views.status).toBe('disabled');
  expect(views.menuViews).toEqual([]);
  // @ts-expect-error the store is host-only (ADR-0076)
  const _menu: MenuPlatform['savedViewStore'] = undefined;
  void _menu; void usePlatform;
});
describe('saved-view deletion receipts', () => {
  it.each([{ id: 'l1', version: 2 }, null])('passes the store answer through (%j)', async receipt => {
    const store = createFakeStore([L1]);
    const answer = { ok: true, value: receipt } as const;
    const remove = vi.spyOn(store, 'remove').mockResolvedValue(answer);
    mount(store);
    await waitFor(() => expect(views.status).toBe('ready'));
    const options = { expectedVersion: 1, idempotencyKey: 'delete-key' };
    await act(async () => { expect(await views.remove('l1', options)).toBe(answer); });
    expect(remove).toHaveBeenCalledWith('l1', options);
  });

  const options = { expectedVersion: 2, idempotencyKey: 'restore-key' };
  function withRestore() {
    const store = createFakeStore([]);
    const answer = { ok: true, value: { id: L1.id, version: 3, notRestored: 0 } } as const;
    const restore = vi.fn<NonNullable<SavedViewStore['restore']>>(async () => {
      store.rows.set(L1.id, { ...L1, version: answer.value.version });
      return answer;
    });
    return { store: Object.assign(store, { restore }), restore, answer };
  }

  it('refreshes the mounted list after restore without selecting the view', async () => {
    const { store, answer } = withRestore();
    mount(store);
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(views.conditionSets).toEqual([]);
    await act(async () => { expect(await views.restore(L1.id, options)).toBe(answer); });
    await waitFor(() => expect(views.conditionSets.map(item => item.denied ? item.id : item.view.id)).toEqual([L1.id]));
    expect(views.selected).toBeNull();
  });

  it('publishes the restore after the initiating caller unmounts', async () => {
    const { store, restore, answer } = withRestore();
    const adapter = testAdapter({ session: () => session });
    function Observer() { return <output aria-label="saved-view revision">{useMyMenus().revision}</output>; }
    const tree = (shown: boolean) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
      {shown && <Probe />}<Observer />
    </PlatformProvider></I18nProvider>;
    const mounted = render(tree(true));
    await waitFor(() => expect(views.status).toBe('ready'));
    const undo = views.restore;
    mounted.rerender(tree(false));
    expect(screen.getByLabelText('saved-view revision')).toHaveTextContent('0');
    await act(async () => { expect(await undo(L1.id, options)).toBe(answer); });
    expect(restore).toHaveBeenCalledWith(L1.id, options);
    expect(screen.getByLabelText('saved-view revision')).toHaveTextContent('1');
  });

  it.each(['restore', 'remove'] as const)('refreshes a replacement selector after a confirmed %s', async operation => {
    const target = viewOf({ id: 'target', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1 });
    const removing = operation === 'remove';
    const store = createFakeStore(removing ? [L1, target] : [L1]);
    store.restore = async () => {
      store.rows.set(target.id, { ...target, version: 3 });
      return { ok: true, value: { id: target.id, version: 3, notRestored: 0 } };
    };
    const adapter = testAdapter({ session: () => session });
    function Replacement() {
      useSavedViewSupport(support);
      const { status, menuViews, selected } = useSavedViews();
      return <>
        <output aria-label="replacement list">{status === 'ready' ? menuViews.length : status}</output>
        <output aria-label="replacement selection">{selected?.view.id}</output>
        <ul>{menuViews.map(item => item.denied ? null : <li key={item.view.id}>{item.view.id}</li>)}</ul>
      </>;
    }
    const tree = (initiator: boolean, replacement: boolean) => <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
        {initiator && <Probe />}{replacement && <Replacement />}
      </PlatformProvider>
    </I18nProvider>;
    window.history.replaceState(null, '', `/${query(['L1'])}`);
    window.sessionStorage.setItem(KEY, L1.id);
    const mounted = render(tree(true, false));
    await waitFor(() => expect(views.status).toBe('ready'));
    const { remove, restore } = views;
    mounted.rerender(tree(removing, true));
    await waitFor(() => expect(screen.getByLabelText('replacement list')).toHaveTextContent(removing ? '1' : '0'));
    expect(screen.getByLabelText('replacement selection')).toHaveTextContent(L1.id);

    await act(async () => {
      const result = removing ? await remove(target.id) : await restore(target.id, options);
      expect(result.ok).toBe(true);
    });

    if (removing) expect(screen.queryByText(target.id)).toBeNull();
    else expect(screen.getByText(target.id)).toBeInTheDocument();
    expect(screen.getByLabelText('replacement selection')).toHaveTextContent(L1.id);
  });

  it('returns unavailable if the store has no restore capability', async () => {
    mount(createFakeStore([]));
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(await views.restore(L1.id, options)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

it('ignores a custom group returned by a store and refuses selecting it as a view', async () => {
  const group = { schemaVersion: 1, kind: 'custom-group', name: 'Targets', savedScopeId: 'S', target: { fixed: ['e1'] }, id: 'g1', ownerId: 'u1', version: 1, updatedAt: 1, visibility: { kind: 'private' }, approval: 'none' } as const;
  const store = createFakeStore([L1, group]);
  const get = await store.get('g1');
  if (!get) throw new Error('missing group');
  vi.spyOn(store, 'list').mockResolvedValue([get]);
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(views.conditionSets).toEqual([]);
  expect(views.menuViews).toEqual([]);
  await act(async () => { expect(await views.select('g1')).toEqual({ ok: false, reason: 'wrong-menu' }); });
  expect(views.selected).toBeNull();
  expect(window.location.search).toBe('');
});
it('stays inactive for a menu that does not declare features.savedView', async () => {
  const store = createFakeStore([L1]);
  mount(store, '/plain');
  await act(async () => {});
  expect(views.status).toBe('disabled');
  expect(store.calls).toEqual([]);
  expect(store.reads).toEqual([]);
});

function mountDeclarativeEntry(store: FakeStore, content: ReactNode) {
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{
    ...menu('home', '/', true, true), savedViews: undefined, savedViewSupport: support, query: { mode: 'apply', autoApplyDefault: true },
  }] });
  const bare = chosen.canonicalHref('/');
  window.history.replaceState(null, '', bare);
  const app = <I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}>{content}</PlatformProvider></I18nProvider>;
  render(app);
  return bare;
}

it.each(['ordinary'] as const)('lets the first child layout pick claim a declarative entry in %s', async () => {
  const pick = deferred();
  const defaultId = deferred();
  const defaultView = deferred();
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  const readDefault = store.getDefaultId.bind(store);
  vi.spyOn(store, 'getDefaultId').mockImplementation(async owner => {
    await defaultId.promise;
    return readDefault(owner);
  });
  store.getHold.set('l1', defaultView.promise);
  store.getHold.set('l2', pick.promise);
  const push = vi.spyOn(window.history, 'pushState');
  const applied = vi.fn();
  function LayoutPick() {
    const { select } = useSavedViews();
    const [selectAtMount] = useState(() => select);
    useLayoutEffect(() => {
      void selectAtMount('l2').then(result => { if (result.ok) applied(); });
    }, [selectAtMount]);
    return null;
  }
  const content = <><LayoutPick /><NoSupportProbe /></>;
  const bare = mountDeclarativeEntry(store, content);
  await act(async () => { defaultId.release(); defaultView.release(); });
  expect(window.location.pathname + window.location.search).toBe(bare);
  await act(async () => pick.release());
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected?.view.id).toBe('l2');
  expect(push).toHaveBeenCalledTimes(1);
  expect(applied).toHaveBeenCalledTimes(1);
});

it('drops the old answer and deadline after a same-path child layout write', async () => {
  vi.useFakeTimers();
  const held = deferred();
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  let write: (value: boolean) => void = () => {};
  function LayoutWrite() {
    const { setPage } = useHostPlatform();
    const [ready, setReady] = useState(false);
    write = setReady;
    useLayoutEffect(() => {
      if (!ready) return;
      setPage({ filter: 'child' });
    }, [ready, setPage]);
    return null;
  }
  try {
    mountDeclarativeEntry(store, <><LayoutWrite /><NoSupportProbe /><ToastProbe /></>);
    await act(async () => {});
    expect(store.reads).toContain('get');
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    await act(async () => write(true));
    await act(async () => held.release());
    expect(host.pageParam('filter')).toBe('child');
    expect(host.global.from).toBeNull();
    expect(views.selected).toBeNull();
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

const M1 = viewOf({ id: 'm1', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: { ...period, lineNames: ['L1'] }, page: [], chartOptions: {}, layout: null, panels: null } as never);
const replacementSupport = { ...support, menuSchemaVersion: 3 };
function Redeclared() { useSavedViewSupport(replacementSupport); return null; }
function mountRedeclarable(store: FakeStore) {
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu('home', '/', true, true), query: { mode: 'apply', autoApplyDefault: true } }] });
  window.history.replaceState(null, '', at(chosen.menus, 0).path);
  const adapter = testAdapter({ session: () => session });
  const tree = ({ extra }: { extra: boolean }) => <I18nProvider><PlatformProvider registry={chosen} adapter={adapter} savedViews={store}><Probe />{extra ? <Redeclared /> : null}<ToastProbe /></PlatformProvider></I18nProvider>;
  const ui = render(tree({ extra: false }));
  return () => ui.rerender(tree({ extra: true }));
}

it('restarts the personal default under a replaced declaration and drops the old view answer', async () => {
  const held = deferred();
  const store = createFakeStore([M1], { 'u1:home': 'm1' });
  store.getHold.set('m1', held.promise);
  const replace = vi.spyOn(window.history, 'replaceState');
  const redeclare = mountRedeclarable(store);
  await waitFor(() => expect(store.reads.filter(read => read === 'get')).toHaveLength(1));
  redeclare();
  await waitFor(() => expect(views.support?.menuSchemaVersion).toBe(3));
  await act(async () => held.release());
  await waitFor(() => expect(host.global.from).not.toBeNull());
  expect(host.global.lineNames).toBeNull();
  expect(views.selected).toBeNull();
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('lineNames'))).toHaveLength(0);
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
  expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
});

it('keeps the original deadline when the declaration is replaced during the view read', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([M1], { 'u1:home': 'm1' });
    store.getHold.set('m1', held.promise);
    const redeclare = mountRedeclarable(store);
    await act(async () => {});
    expect(store.reads.filter(read => read === 'get')).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(2900));
    redeclare();
    await act(async () => {});
    expect(views.support?.menuSchemaVersion).toBe(3);
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(1);
    expect(host.global.from).not.toBeNull();
    await act(async () => held.release());
    expect(host.global.lineNames).toBeNull();
    expect(views.selected).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('fills the legacy period when the deadline and a same-path edit land in one batch', async () => {
  vi.useFakeTimers();
  try {
    const chosen = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [{
        ...menu('home', '/', true, true),
        savedViews: undefined,
        context: { ...noContext, time: 'apply' as const, line: 'apply' as const },
        query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true },
        savedViewSupport: support,
      }],
    });
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    window.history.replaceState(null, '', at(chosen.menus, 0).path);
    const replace = vi.spyOn(window.history, 'replaceState');
    render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><NoSupportProbe /><ToastProbe /></PlatformProvider></I18nProvider>);
    await act(async () => {});
    expect(store.reads).toContain('get');
    await act(async () => { vi.advanceTimersByTime(3000); host.setPage({ filter: 'linked' }); });
    await act(async () => {});
    expect(host.pageParam('filter')).toBe('linked');
    expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' });
    expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(1);
    await act(async () => held.release());
    expect(views.selected).toBeNull();
    expect(host.global.lineNames).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('settles a missing default immediately after an adapter replacement', async () => {
  const listeners = new Set<() => void>();
  const original = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const replacement = testAdapter({ session: () => session });
  const chosen = createRegistry({
    spaces: registry.spaces, groups: registry.groups,
    menus: [
      { ...menu('home', '/', true, true), savedViews: undefined, savedViewSupport: support, query: { mode: 'apply', autoApplyDefault: true } },
      menu('plain', '/plain', false),
    ],
  });
  const hold = deferred();
  const store = createFakeStore([], { 'u1:home': 'missing' });
  vi.spyOn(store, 'get').mockImplementation(async () => { await hold.promise; return null; });
  const tree = (adapter: ReturnType<typeof testAdapter>) => <I18nProvider><PlatformProvider registry={chosen} adapter={adapter} savedViews={store}><NoSupportProbe /><ToastProbe /></PlatformProvider></I18nProvider>;
  window.history.replaceState(null, '', at(chosen.menus, 1).path);
  const ui = render(tree(original));
  await act(async () => { listeners.forEach(listener => listener()); });
  expect(host.revision).toBe(1);
  ui.rerender(tree(replacement));
  expect(host.revision).toBe(0);
  await act(async () => { expect(host.navigate(at(chosen.menus, 0).path)).toBe(true); });
  expect(store.get).toHaveBeenCalledWith('missing');
  await act(async () => hold.release());
  expect(host.global.from).not.toBeNull();
  expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
});

it('applies the personal default to a bare route with one replace that Back cannot return to', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  const replace = vi.spyOn(window.history, 'replaceState');
  const push = vi.spyOn(window.history, 'pushState');
  const length = window.history.length;
  mount(store);
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  expect(push).not.toHaveBeenCalled();
  expect(window.history.length).toBe(length);
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('line'))).toHaveLength(1);
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
  expect(window.sessionStorage.getItem(KEY)).toBe('l1');
});

it('restores both non-midnight bounds of a legacy Saved View to the URL', async () => {
  const from = '2026-09-01T08:12:34';
  const to = '2026-09-02T13:45:56';
  const legacy = viewOf({ id: 'legacy', context: { from, to, lineNames: ['L1'] } });
  mount(createFakeStore([legacy]), '/' + query(['L2']));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('legacy'); });
  const params = new URLSearchParams(window.location.search);
  expect(params.get('from')).toBe(from);
  expect(params.get('to')).toBe(to);
});

it('lets the personal default win while its restore is still pending on an auto Apply entry', async () => {
  const held = deferred();
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  const replace = mountAutoApply(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  expect(window.location.search).toBe('');
  await act(async () => held.release());
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
  expect(window.location.search).toBe(query(['L1']));
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
});

it('restores an auto Apply default when the host omits the Saved View control', async () => {
  function Screen() { useSavedViewSupport(support); return <p>Custom context bar</p>; }
  const replace = mountAutoApply(createFakeStore([L1], { 'u1:home': 'l1' }), Screen);
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
});

it('loads the non-opt-in board pane’s Saved Views without requesting the main screen’s lists', async () => {
  const board = menu('board-menu', '/board-menu', true);
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [
    { ...menu('home', '/', true, true), savedViews: undefined, query: { mode: 'apply', autoApplyDefault: true }, savedViewSupport: support },
    { ...board, features: { ...board.features, board: true } },
  ] });
  const paneView = viewOf({ id: 'pane-view', kind: 'menu-view', menuId: board.id, menuSchemaVersion: 1, page: [] });
  const store = createFakeStore([L1, paneView], { 'u1:home': 'l1' });
  const list = vi.spyOn(store, 'list');
  const paneSupport = { ...support, menuId: board.id };
  function PaneControl() {
    useSavedViewSupport(paneSupport);
    const { menuViews } = useSavedViews();
    return <p>{menuViews.map(item => item.denied ? item.id : item.view.id).join(', ')}</p>;
  }
  window.history.replaceState(null, '', '/');
  const mounted = render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}>
    <PaneScreenProvider paneId="background" screen={{ menuId: board.id, params: {}, query: query(['L2']) }} onChange={() => {}} onLeave={() => {}}>
      <PaneControl />
    </PaneScreenProvider>
  </PlatformProvider></I18nProvider>);
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  expect(list.mock.calls.map(([key]) => key.menuId)).toEqual([board.id, null]);
  expect(await mounted.findByText(paneView.id)).toBeInTheDocument();
});

it('restores a declared default through a held lazy main screen with one replace', async () => {
  const held = deferred();
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  function Screen() { useSavedViewSupport(support); return <p>Lazy screen</p>; }
  const component = lazy(async () => { await held.promise; return { default: Screen }; });
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{
    ...menu('home', '/', true, true), savedViews: undefined, features: { ...menu('home', '/', true).features, board: true },
    query: { mode: 'apply', autoApplyDefault: true }, savedViewSupport: support, component,
  }] });
  window.history.replaceState(null, '', chosen.canonicalHref('/'));
  const replace = vi.spyOn(window.history, 'replaceState');
  const Page = component;
  const content = <Suspense fallback={<p>Loading screen</p>}><Page /></Suspense>;
  const mounted = render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}>
    {content}
  </PlatformProvider></I18nProvider>);
  await act(async () => {});
  expect(mounted.queryByText('Lazy screen')).toBeNull();
  await act(async () => held.release());
  expect(window.location.search).toBe(query(['L1']));
  expect(replace).toHaveBeenCalledTimes(1);
});

it('checks a recovered selection on a new parameterized pathname and preserves it on query edits', async () => {
  const chosen = createRegistry({ spaces: [testSpace({ homeMenuId: 'plain' })], groups: registry.groups, menus: [
    menu('plain', '/', false, true), { ...menu('home', '/items/:id', true), query: { mode: 'apply', autoApplyDefault: true } },
  ] });
  window.history.replaceState(null, '', '/items/a' + query(['L1']));
  window.sessionStorage.setItem(KEY, 'l1');
  const store = createFakeStore([L1]);
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
  act(() => { host.setGlobal({ lineNames: ['L2'] }); });
  expect(views.selected?.view.id).toBe('l1');
  act(() => { host.navigate('/items/b' + query(['L2'])); });
  await waitFor(() => expect(window.sessionStorage.getItem(KEY)).toBe(''));
  expect(views.selected).toBeNull();
});

it('keeps the full-screen selection when a background pane materializes its period', async () => {
  const home = menu('home', '/', true, true);
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [
    { ...home, savedViews: undefined, features: { ...home.features, board: true }, query: { mode: 'apply', autoApplyDefault: true }, savedViewSupport: support },
  ] });
  window.history.replaceState(null, '', '/board');
  window.sessionStorage.setItem(KEY, 'l2');
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  const onChange = vi.fn();
  const getDefaultId = vi.spyOn(store, 'getDefaultId');
  function Body() {
    const platform = useHostPlatform();
    host = platform;
    return platform.route?.menu.id === 'home' ? <Probe /> :
      <PaneScreenProvider paneId="background" screen={{ menuId: 'home', params: {}, query: '' }} onChange={onChange} onLeave={() => {}}>{null}</PaneScreenProvider>;
  }
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><Body /></PlatformProvider></I18nProvider>);
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    menuId: 'home', params: {}, query: buildQuery({ ...emptyGlobal, from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' }, []),
  }, 'replace');
  expect(getDefaultId).not.toHaveBeenCalled();
  expect(store.reads).toEqual([]);
  act(() => { host.navigate('/' + query(['L2'])); });
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(views.selected?.view.id).toBe('l2');
  expect(window.sessionStorage.getItem(KEY)).toBe('l2');
});

it('resolves the new Scope default while the old Scope read is still held', async () => {
  const held = deferred();
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  mountAutoApply(store, Probe, '?scopeId=MEM');
  await waitFor(() => {
    expect(host.scope).toMatchObject({ scopeId: 'MEM', status: 'valid' });
    expect(store.reads).toContain('get');
  });
  await store.setDefault({ userId: 'u1', menuId: 'home' }, 'l2');
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => {
    expect(host.scope).toMatchObject({ scopeId: 'FDRY', status: 'valid' });
    expect(host.global).toMatchObject({ scopeId: 'FDRY', lineNames: ['L2'] });
  });
  await act(async () => held.release());
  expect(host.global.lineNames).toEqual(['L2']);
});

it.each(['list', 'get'] as const)('discards a personal default when the %s read outlasts the deadline', async read => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    if (read === 'list') store.listHold = held.promise;
    else store.getHold.set('l1', held.promise);
    const replace = mountAutoApply(store);
    await act(async () => {});
    expect(store.reads).toContain(read);
    expect(host.queryPolicy.autoApplyingDefault).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      held.release();
    });
    expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00', lineNames: null });
    expect(host.queryPolicy.autoApplyingDefault).toBeFalsy();
    expect(replace).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the original auto Apply deadline when detail expansion changes', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    const replace = mountAutoApply(store);
    await act(async () => {});
    expect(store.reads).toContain('get');

    await act(async () => vi.advanceTimersByTimeAsync(2900));
    act(() => host.setDetailExpanded(true));
    expect(host.queryPolicy.autoApplyingDefault).toBe(true);
    expect(host.detailExpanded).toBe(true);
    expect(host.global.from).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00', lineNames: null });
    expect(new URLSearchParams(window.location.search).get('expand')).toBe('1');
    await act(async () => held.release());
    expect(replace).toHaveBeenCalledTimes(2);
    expect(host.global.lineNames).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps both the personal default and current detail expansion on a single materialization before expiry', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    function WithToasts() { return <><Probe /><ToastProbe /></>; }
    const replace = mountAutoApply(store, WithToasts);
    await act(async () => {});
    expect(store.reads).toContain('get');

    await act(async () => vi.advanceTimersByTimeAsync(2900));
    act(() => host.setDetailExpanded(true));
    expect(host.detailExpanded).toBe(true);
    expect(host.global.from).toBeNull();

    await act(async () => held.release());
    expect(host.global).toMatchObject({ ...period, lineNames: ['L1'] });
    expect(host.detailExpanded).toBe(true);
    expect(new URLSearchParams(window.location.search).get('expand')).toBe('1');
    expect(views.selected?.view.id).toBe('l1');
    expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
    expect(replace).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it('emits zero timeout notices when a held get writes its default just before expiry and the timer runs before the queued render', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    function WithToasts() { return <><Probe /><ToastProbe /></>; }
    mountAutoApply(store, WithToasts);
    await act(async () => {});
    expect(store.reads).toContain('get');

    await act(async () => vi.advanceTimersByTimeAsync(2999));
    held.release();
    for (let i = 0; i < 6 && window.location.search === ''; i += 1) await Promise.resolve();
    expect(window.location.search).toBe(query(['L1']));

    vi.advanceTimersByTime(1);
    await act(async () => {});
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
    expect(host.global).toMatchObject({ ...period, lineNames: ['L1'] });
  } finally {
    vi.useRealTimers();
  }
});

it('emits zero timeout notices when a no-write settlement lands just before expiry and the timer runs before the queued render', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([]);
    const getDefaultId = store.getDefaultId.bind(store);
    vi.spyOn(store, 'getDefaultId').mockImplementation(async owner => {
      await held.promise;
      return getDefaultId(owner);
    });
    function WithToasts() { return <><Probe /><ToastProbe /></>; }
    mountAutoApply(store, WithToasts);
    await act(async () => {});

    await act(async () => vi.advanceTimersByTimeAsync(2999));
    held.release();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    vi.advanceTimersByTime(1);
    await act(async () => {});
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
    expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00', lineNames: null });
  } finally {
    vi.useRealTimers();
  }
});

it('lets the deadline win when the shared default id lands just before expiry and the timer runs before the queued render', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    const getDefaultId = store.getDefaultId.bind(store);
    vi.spyOn(store, 'getDefaultId').mockImplementation(async owner => {
      await held.promise;
      return getDefaultId(owner);
    });
    function WithToasts() { return <><Probe /><ToastProbe /></>; }
    const replace = mountAutoApply(store, WithToasts);
    await act(async () => {});

    await act(async () => vi.advanceTimersByTimeAsync(2999));
    held.release();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    vi.advanceTimersByTime(1);
    await act(async () => {});
    expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(1);
    expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00', lineNames: null });
    expect(views.selected).toBeNull();
    expect(store.reads).not.toContain('get');
    expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('emits no notice when the owner tears down while the deadline timer is due', async () => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    const chosen = createRegistry({
      spaces: registry.spaces, groups: registry.groups,
      menus: [{ ...menu('home', '/', true, true), query: { mode: 'apply', autoApplyDefault: true } }],
    });
    // Use an explicit query so the outer MainScreenProvider does not arm its own initial timer.
    window.history.replaceState(null, '', `${at(chosen.menus, 0).path}?lineNames=L2`);
    const settle = vi.fn();
    const revision = 1;
    const entry = createEntryRunner(() => revision);
    const key: EntryKey = {
      path: '/', route: {}, pane: null, address: '/', session, revision,
      scope: { scopeId: null, status: 'none', validatedFor: session, grantedRooms: [] }, store,
    };
    entry.subscribe(() => { if (entry.get().phase.kind === 'done') settle(); });
    let setMounted: (value: boolean) => void = () => {};
    function AfterOwner() {
      // Fires in the layout-cleanup phase while the owner is torn down and before passive useEffect cleanup runs.
      useLayoutEffect(() => () => { vi.advanceTimersByTime(1); }, []);
      return null;
    }
    function OwnerGate() {
      const [mounted, update] = useState(true);
      setMounted = update;
      return mounted ? <><ScreenSavedViews entry={entry} entryKey={key} materialize={() => true}><Probe /></ScreenSavedViews><AfterOwner /></> : null;
    }
    render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><OwnerGate /><ToastProbe /></PlatformProvider></I18nProvider>);
    await act(async () => {});
    expect(store.reads).toContain('get');

    await act(async () => vi.advanceTimersByTimeAsync(2999));
    await act(async () => setMounted(false));
    expect(settle).not.toHaveBeenCalled();
    expect(screen.getByRole('list', { name: 'toasts' })).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { clock: 'with a clock', overrides: {}, from: '2026-09-25T00:00:00', notice: '개인 기본 뷰를 불러오지 못해 기본 기간을 적용했습니다.' },
  { clock: 'without a clock', overrides: { defaultRangeTo: () => null }, from: null, notice: '개인 기본 뷰를 불러오지 못했습니다. 조회 조건을 입력할 수 있습니다.' },
])('shows exactly one timeout notice $clock when the default get is held', async ({ overrides, from, notice }) => {
  vi.useFakeTimers();
  try {
    const held = deferred();
    const store = createFakeStore([L1], { 'u1:home': 'l1' });
    store.getHold.set('l1', held.promise);
    function WithToasts() { return <><Probe /><ToastProbe /></>; }
    mountAutoApply(store, WithToasts, '', overrides);
    await act(async () => {});
    expect(store.reads).toContain('get');
    expect(screen.queryByText(notice)).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(host.queryPolicy.autoApplyingDefault).toBeFalsy();
    expect(screen.getAllByText(notice)).toHaveLength(1);
    await act(async () => held.release());
    expect(screen.getAllByText(notice)).toHaveLength(1);
    expect(views.selected).toBeNull();
    expect(host.global.from).toBe(from);
  } finally {
    vi.useRealTimers();
  }
});

it('resumes the auto Apply default after a denied pick while the old read is held', async () => {
  const held = deferred();
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  mountAutoApply(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  store.getHold.delete('l1');
  store.denied.add('l2');
  await act(async () => { expect(await views.select('l2')).toEqual({ ok: false, reason: 'denied' }); });
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  await act(async () => held.release());
  expect(window.location.search).toBe(query(['L1']));
});

it('preserves an explicit return address when an auto Apply menu has a personal default', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  const search = '?returnTo=%2Fplain';
  mountAutoApply(store, Probe, search);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(window.location.search).toBe(search);
  expect(views.selected).toBeNull();
});

it.each(['no default', 'missing default', 'unavailable list'] as const)(
  'applies the default period only after the saved-view decision settles with %s',
  async outcome => {
    const held = deferred();
    const get = deferred();
    const store = createFakeStore([], outcome === 'missing default' ? { 'u1:home': 'missing' } : {});
    store.listHold = held.promise;
    store.getHold.set('missing', get.promise);
    if (outcome === 'unavailable list') vi.spyOn(store, 'list').mockImplementation(async () => {
      await held.promise;
      throw new Error('unavailable');
    });
    const replace = mountAutoApply(store);
    expect(views.status).toBe('loading');
    expect(window.location.search).toBe('');
    await act(async () => held.release());
    if (outcome === 'missing default') {
      await waitFor(() => expect(store.reads).toContain('get'));
      expect(window.location.search).toBe('');
      await act(async () => get.release());
    }
    await waitFor(() => expect(host.global.from).toBe('2026-09-25T00:00:00'));
    expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
  },
);
it('stores a new view started before the default period was written without that period (#4592)', async () => {
  const get = deferred();
  const store = createFakeStore([], { 'u1:home': 'missing' });
  store.getHold.set('missing', get.promise);
  mountAutoApply(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  expect(host.global.from).toBeNull();
  const start = views.startSave();
  await act(async () => get.release());
  await waitFor(() => expect(host.global.from).toBe('2026-09-25T00:00:00'));
  await act(async () => { expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: { context: {} } } }); });
  expect([...store.rows.values()].map(view => 'context' in view && view.context)).toEqual([{}]);
  expect(host.global.from).toBe('2026-09-25T00:00:00');
  expect(views.selected).toBeNull();
});
it('applies the default period when the saved-view controller is disabled', () => {
  const store = createFakeStore();
  const replace = mountAutoApply(store, NoSupportProbe);
  expect(views.status).toBe('disabled');
  expect(store.reads).toEqual([]);
  expect(host.global.from).toBe('2026-09-25T00:00:00');
  expect(replace).toHaveBeenCalledTimes(1);
});
it.each([
  ['a Context key', query(['L2'])],
  ['a page key', '?filter=x'],
])('the personal default does not overwrite %s in an explicit address or fill other keys', async (_name, url) => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  mount(store, `/${url}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(window.location.search).toBe(url);
  expect(views.selected).toBeNull();
});

it('picking a view writes its Context to the address and keeps the id in the tab, not in the link', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  let outcome: Awaited<ReturnType<SavedViews['select']>> | undefined;
  await act(async () => { outcome = await views.select('l2'); });
  expect(outcome).toEqual({ ok: true, unsupported: [], excludedByScope: [] });
  expect(window.location.search).toBe(query(['L2']));
  expect(window.location.href).not.toContain('l2');
  expect(window.sessionStorage.getItem(KEY)).toBe('l2');
  expect(views.state).toEqual({ modified: false, unsaved: false, unapplied: false });
  // A copied link reproduces the materialized Context in a fresh tab (no selection there).
  const link = window.location.href;
  cleanup(); window.sessionStorage.clear();
  mount(store, link.slice(window.location.origin.length));
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(host.global.lineNames).toEqual(['L2']);
  expect(views.selected).toBeNull();
});

it('a reload keeps the selection when the address still equals the saved copy', async () => {
  const store = createFakeStore([L1]);
  window.sessionStorage.setItem(KEY, 'l1');
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
  expect(views.state.modified).toBe(false);
});
it('a reload drops the selection when the explicit address differs from the saved copy (the address wins)', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  window.sessionStorage.setItem(KEY, 'l1');
  mount(store, `/${query(['L2'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(window.sessionStorage.getItem(KEY)).toBe(''));
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected).toBeNull();
});
it('in-page changes after picking show 수정됨 and keep the selection; Back to a differing address drops it', async () => {
  const store = createFakeStore([L1]);
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  expect(views.selected?.view.id).toBe('l1');
  act(() => window.history.back());
  await waitFor(() => expect(host.global.lineNames).toEqual(['L1']));
  expect(views.selected?.view.id).toBe('l1');
  act(() => window.history.forward());
  await waitFor(() => expect(host.global.lineNames).toEqual(['L2']));
  await waitFor(() => expect(views.selected).toBeNull());
  expect(window.sessionStorage.getItem(KEY)).toBe('');
});

describe('Context reset on saved-view selection', () => {
  const nextPeriod = { ...period, to: '2026-09-03T00:00:00' };

  function mountWithReset(saved: ReturnType<typeof viewOf>, menuId: string, resetKey: string) {
    const declared = createRegistry({
      spaces: [testSpace({ homeMenuId: menuId })], groups: registry.groups, menus: [{
        ...menu(menuId, '/', true, true), pageKeys: [resetKey, 'sort', 'marker'],
        contextResetKeys: [resetKey], savedViewResetKeys: ['marker'],
      }],
    });
    function ResetProbe() {
      useSavedViewSupport({ ...support, menuId, pageKeys: [resetKey, 'sort'] });
      return <NoSupportProbe />;
    }
    window.history.replaceState(null, '', `${at(declared.menus, 0).path}${query(['L1'])}&${resetKey}=outgoing&sort=ascending&marker=old&foreign=kept`);
    render(<I18nProvider><PlatformProvider registry={declared} adapter={testAdapter({ session: () => session })}
      savedViews={createFakeStore([saved])}><ResetProbe /></PlatformProvider></I18nProvider>);
  }

  it.each([
    ['home', 'resultSelection'],
    ['inventory-analysis', 'resultPage'],
  ])('changes Context and drops declared result state in one navigation for %s', async (menuId, resetKey) => {
    const saved = viewOf({ id: 'changed', context: { ...nextPeriod, lineNames: ['L1'] } });
    mountWithReset(saved, menuId, resetKey);
    await waitFor(() => expect(views.status).toBe('ready'));
    const initial = window.location.pathname + window.location.search;
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    await act(async () => { expect(await views.select(saved.id)).toMatchObject({ ok: true }); });
    expect(push).toHaveBeenCalledTimes(1);
    const destination = new URL(String(push.mock.calls[0]?.[2]), window.location.origin);
    expect(destination.searchParams.get('to')).toBe(nextPeriod.to);
    expect(destination.searchParams.get(resetKey)).toBeNull();
    expect(destination.searchParams.get('marker')).toBeNull();
    expect(destination.searchParams.get('sort')).toBe('ascending');
    expect(destination.searchParams.get('foreign')).toBe('kept');
    expect(replace.mock.calls.every(([, , href]) => href === initial)).toBe(true);
    expect(window.location.href).toBe(destination.href);
    expect(host.page).toEqual([['sort', 'ascending']]);
  });

  it('preserves page state when the condition set leaves applied Context unchanged', async () => {
    const saved = viewOf({ id: 'same', context: { ...period, lineNames: ['L1'], roomNames: ['R1'] } });
    mountWithReset(saved, 'home', 'resultSelection');
    await waitFor(() => expect(views.status).toBe('ready'));
    const initial = window.location.href;
    await act(async () => {
      expect(await views.select(saved.id)).toMatchObject({ ok: true, unsupported: [{ kind: 'context', key: 'roomNames' }] });
    });
    expect(views.selected?.view.id).toBe(saved.id);
    expect(window.location.href).toBe(initial);
    expect(host.page).toEqual([['resultSelection', 'outgoing'], ['sort', 'ascending'], ['marker', 'old']]);
  });

  it('restores an explicit menu view’s saved result state with its changed Context', async () => {
    const saved = viewOf({ id: 'menu-view', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
      context: { ...nextPeriod, lineNames: ['L1'] }, page: [['resultSelection', 'saved'], ['sort', 'descending']] });
    mountWithReset(saved, 'home', 'resultSelection');
    await waitFor(() => expect(views.status).toBe('ready'));
    await act(async () => { expect(await views.select(saved.id)).toMatchObject({ ok: true }); });
    const params = new URLSearchParams(window.location.search);
    expect(params.get('to')).toBe(nextPeriod.to);
    expect(params.get('resultSelection')).toBe('saved');
    expect(params.get('sort')).toBe('descending');
    expect(params.get('marker')).toBeNull();
    expect(params.get('foreign')).toBe('kept');
  });
});

const drillPageKeys = ['level', 'detail', 'basis', 'row', 'filter'];
const drillSupport = { ...support, pageKeys: drillPageKeys };
const drillLabel = { ko: '단계', en: 'Level' };
const drillRegistry = createRegistry({
  spaces: registry.spaces, groups: registry.groups, menus: [{
    ...menu('home', '/', true, true), pageKeys: drillPageKeys, contextResetKeys: drillPageKeys,
    drill: { levels: [{ key: 'level', label: drillLabel }, { key: 'detail', label: drillLabel, basisKey: 'basis', bases: [{ id: 'day', label: 'Day' }] }], resetKeys: ['row'] },
  }],
});

it.each([
  { change: 'Context', context: { ...period, lineNames: ['L2'] }, page: [['level', 'PM'], ['detail', 'Chuck'], ['basis', 'day']], cleared: true },
  { change: 'drill', context: { ...period, lineNames: ['L1'] }, page: [['level', 'PM'], ['detail', 'Pump']], cleared: true },
  { change: 'drill basis', context: { ...period, lineNames: ['L1'] }, page: [['level', 'PM'], ['detail', 'Chuck']], cleared: true },
  { change: 'neither', context: { ...period, lineNames: ['L1'] }, page: [['level', 'PM'], ['detail', 'Chuck'], ['basis', 'day']], cleared: false },
] satisfies { change: string; context: MenuView['context']; page: Pair[]; cleared: boolean }[])(
  'applies and previews a saved view with a change to $change using the same transient reset', async ({ context, page, cleared }) => {
    const declared = createRegistry({
      spaces: drillRegistry.spaces, groups: drillRegistry.groups, menus: [{
        ...menu('home', '/', true, true), drill: { levels: [], ...at(drillRegistry.menus, 0).drill, viewKeys: ['rows'] },
        contextResetKeys: drillPageKeys, pageKeys: [...drillPageKeys, 'mark', 'other', 'rows'],
        repeatedPageKeys: ['mark'], savedViewResetKeys: ['mark'],
      }],
    });
    const saved = viewOf({ id: 'changed', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context,
      page: [...page, ['filter', 'saved']], chartOptions: {}, layout: null });
    if (saved.kind !== 'menu-view') throw new Error('Expected a menu view fixture');
    function ProbeDrill() {
      useSavedViewSupport(drillSupport);
      views = useSavedViews();
      host = useHostPlatform();
      return null;
    }
    const initial = query(['L1']) + '&level=PM&detail=Chuck&basis=day&mark=overlap&mark=second&other=kept&rows=source';
    window.history.replaceState(null, '', '/' + initial);
    render(<I18nProvider><PlatformProvider registry={declared} adapter={testAdapter({ session: () => session })}
      savedViews={createFakeStore([saved])}><ProbeDrill /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(views.status).toBe('ready'));
    const preview = prepareSavedViewPreview(saved, drillSupport, host);
    expect(preview).toHaveProperty('href');
    const push = vi.spyOn(window.history, 'pushState');
    await act(async () => { expect(await views.select(saved.id)).toMatchObject({ ok: true }); });
    expect(push).toHaveBeenCalledTimes(1);
    const applied = new URL(String(push.mock.calls[0]?.[2]), window.location.origin);
    expect(preview).toEqual({ href: applied.pathname + applied.search });
    expect(applied.searchParams.getAll('mark')).toEqual(cleared ? [] : ['overlap', 'second']);
    expect(applied.searchParams.get('other')).toBe('kept');
    expect(applied.searchParams.get('filter')).toBe('saved');
    // #4381: the view holds no other view of the step, so neither opens one.
    expect(applied.searchParams.has('rows')).toBe(false);
  },
);

describe('saved view drill history (#3372)', () => {
  const saved = (id: string, page: MenuView['page'] = []) => viewOf({
    id, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: { ...period, lineNames: ['L1'] },
    page, chartOptions: {}, layout: null,
  });
  let panelViewId: string | null;
  function DrillProbe() {
    useSavedViewSupport(drillSupport);
    useSavedViewPanels({
      value: null,
      onOpen: (_, id) => { panelViewId = id ?? null; },
      onViewIdChange: id => { panelViewId = id; },
    });
    views = useSavedViews();
    host = useHostPlatform();
    return null;
  }
  async function pick(id: string) {
    await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
  }
  async function openDrill(page: MenuView['page'] = []) {
    panelViewId = null;
    window.history.replaceState(null, '', '/?scopeId=MEM');
    render(<I18nProvider><PlatformProvider registry={drillRegistry} adapter={testAdapter({ session: () => session })}
      savedViews={createFakeStore([saved('a', page), saved('b', [['filter', 'B']])])}><DrillProbe /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('a');
  }
  async function traverse(direction: 'back' | 'forward', arrived: () => void) {
    act(() => window.history[direction]());
    await waitFor(arrived);
  }

  it('keeps the selection and panel slot on Back, Back, and Forward through two drill levels', async () => {
    await openDrill();
    const check = (modified: boolean) => {
      expect(views.selected?.view.id).toBe('a');
      expect(panelViewId).toBe('a');
      expect(views.state).toEqual({ modified, unsaved: modified, unapplied: false });
    };
    act(() => host.setPage({ level: 'parent' }));
    act(() => host.setPage({ detail: 'child' }));
    check(true);
    await traverse('back', () => expect(host.page).toEqual([['level', 'parent']]));
    check(true);
    await traverse('back', () => expect(host.page).toEqual([]));
    check(false);
    await traverse('forward', () => expect(host.page).toEqual([['level', 'parent']]));
    check(true);
  });

  it.each([['basis', 'day'], ['row', 'picked']])('keeps a view when only %s differs', async (key, value) => {
    await openDrill([['level', 'parent'], ['detail', 'child']]);
    act(() => host.setPage({ [key]: value }));
    await traverse('back', () => expect(host.page.some(([name]) => name === key)).toBe(false));
    await traverse('forward', () => expect(host.page).toContainEqual([key, value]));
    expect(views.selected?.view.id).toBe('a');
    expect(views.state.modified).toBe(true);
  });

  it('clears on a non-drill page difference even within the drill path', async () => {
    await openDrill();
    act(() => host.setPage({ level: 'parent', filter: 'other' }));
    await traverse('back', () => expect(host.page).toEqual([]));
    await traverse('forward', () => expect(host.page).toContainEqual(['filter', 'other']));
    expect(views.selected).toBeNull();
  });

  it.each(['failed list', 'no control'] as const)('clears the selected view on a differing Forward with %s', async variant => {
    const withControl = variant === 'failed list';
    const store = createFakeStore([saved('a')], withControl ? {} : { 'u1:home': 'a' });
    if (withControl) vi.spyOn(store, 'list').mockRejectedValue(new Error('List unavailable'));
    panelViewId = null;
    function Control() {
      views = useSavedViews();
      return null;
    }
    function Screen() {
      useSavedViewSupport(support);
      host = useHostPlatform();
      useSavedViewPanels({
        value: null,
        onOpen: (_, id) => { panelViewId = id ?? null; },
        onViewIdChange: id => { panelViewId = id; },
      });
      return <>{withControl ? <Control /> : null}</>;
    }
    mountAutoApply(store, Screen, withControl ? query(['L2']) : '');
    if (withControl) {
      await waitFor(() => expect(views.status).toBe('unavailable'));
      await pick('a');
      expect(views.selected?.view.id).toBe('a');
    }
    await waitFor(() => expect(panelViewId).toBe('a'));
    if (!withControl) expect(store.reads).not.toContain('list');

    act(() => host.setPage({ filter: 'other' }));
    await traverse('back', () => expect(host.pageParam('filter')).toBeNull());
    expect(panelViewId).toBe('a');
    await traverse('forward', () => expect(host.pageParam('filter')).toBe('other'));
    if (withControl) expect(views.selected).toBeNull();
    expect(panelViewId).toBeNull();
  });

  it.each([
    ['drill-only', {}, 'a'],
    ['non-drill', { filter: 'other' }, null],
  ] as const)('preserves the %s Forward decision when the first list retry succeeds', async (_case, extraPage, expected) => {
    const store = createFakeStore([menuView({ id: 'a', context: { ...period, lineNames: ['L1'] } })]);
    const list = vi.spyOn(store, 'list').mockRejectedValue(new Error('List unavailable'));
    const chosen = createRegistry({ spaces: drillRegistry.spaces, groups: drillRegistry.groups, menus: [
      ...drillRegistry.menus, menu('plain', '/plain', false),
    ] });
    const panelOpens = vi.fn<(outcome: SavedViewPanelsOutcome, id?: string) => void>();
    panelViewId = null;
    function Screen() {
      const { open } = useMyMenus();
      useSavedViewSupport(drillSupport);
      host = useHostPlatform();
      views = useSavedViews();
      useSavedViewPanels({
        value: null,
        onOpen: (outcome, id) => { panelViewId = id ?? null; panelOpens(outcome, id); },
        onViewIdChange: id => { panelViewId = id; },
      });
      return <button onClick={() => open?.('home', 'a', '/?scopeId=MEM')}>Open A from My Menus</button>;
    }
    const checkSelection = (id: string | null) => {
      expect(views.selected?.view.id ?? null).toBe(id);
      expect(panelViewId).toBe(id);
    };

    window.history.replaceState(null, '', '/plain');
    render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })}
      savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
    act(() => screen.getByRole('button', { name: 'Open A from My Menus' }).click());
    await waitFor(() => {
      expect(views.status).toBe('unavailable');
      checkSelection('a');
    });

    act(() => host.setPage({ level: 'parent', ...extraPage }));
    await traverse('back', () => expect(host.page).toEqual([]));
    checkSelection('a');
    await traverse('forward', () => {
      expect(host.pageParam('level')).toBe('parent');
      expect(host.pageParam('filter')).toBe('filter' in extraPage ? extraPage.filter : null);
    });
    expect(views.status).toBe('unavailable');
    checkSelection(expected);

    list.mockRestore();
    act(() => views.refresh());
    await waitFor(() => expect(views.status).toBe('ready'));
    checkSelection(expected);
    expect(panelOpens.mock.calls).toEqual([[heldPanels, 'a']]);
  });

  it('clears on an applied Context difference even with a drill path', async () => {
    await openDrill();
    act(() => host.setGlobal({ lineNames: ['L2'] }));
    act(() => host.setPage({ level: 'parent' }));
    act(() => host.setPage({ detail: 'child' }));
    await traverse('back', () => expect(host.page).toEqual([['level', 'parent']]));
    expect(host.global.lineNames).toEqual(['L2']);
    expect(views.selected).toBeNull();
  });

  it.each([
    ['matching', {}, 'a'],
    ['differing', { level: 'parent' }, undefined],
  ] as const)('uses the full comparison for a %s projection across Scope', async (_match, patch, selectedId) => {
    await openDrill();
    if ('level' in patch) act(() => host.setPage(patch));
    act(() => host.setGlobal({ scopeId: 'FDRY' }));
    await waitFor(() => {
      expect(host.global.scopeId).toBe('FDRY');
      expect(views.status).toBe('ready');
      expect(views.selected?.view.id).toBe('a');
    });
    await traverse('back', () => expect(host.global.scopeId).toBe('MEM'));
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(views.selected?.view.id).toBe(selectedId);
  });

  function mountTraversal({
    url = '/?scopeId=MEM', addressStates, dirty,
  }: { url?: string; addressStates?: AddressStateStore; dirty?: () => boolean } = {}) {
    const store = createFakeStore([menuView({ id: 'a', context: { ...period, lineNames: ['L1'] } })]);
    const panelOpens = vi.fn<(outcome: SavedViewPanelsOutcome, id?: string) => void>();
    let leave: ReturnType<typeof useLeaveRequest> = null;
    window.history.replaceState(null, '', url);
    panelViewId = null;
    function TraversalProbe() {
      useSavedViewSupport(drillSupport);
      host = useHostPlatform();
      views = useSavedViews();
      useShareArrival();
      leave = useLeaveRequest();
      useUnsavedGuard(dirty?.() === true, { leaves: 'address' });
      useSavedViewPanels({
        value: null,
        onOpen: (outcome, id) => { panelViewId = id ?? null; panelOpens(outcome, id); },
        onViewIdChange: id => { panelViewId = id; },
      });
      return null;
    }
    render(<I18nProvider><PlatformProvider registry={drillRegistry} adapter={testAdapter({ session: () => session })}
      savedViews={store} addressMode={addressStates ? 'state' : undefined} addressStates={addressStates}><TraversalProbe /></PlatformProvider></I18nProvider>);
    return { store, panelOpens, leave: () => leave };
  }

  async function departForFoundry() {
    act(() => host.setGlobal({ scopeId: 'FDRY' }));
    await waitFor(() => {
      expect(host.global.scopeId).toBe('FDRY');
      expect(views.status).toBe('ready');
      expect(views.selected?.view.id).toBe('a');
    });
  }

  it.each([
    ['a differing filter', 'filter', 'other', null],
    ['a drill-only difference', 'level', 'parent', 'a'],
  ] as const)('uses the second Back with %s while the destination Scope list is held', async (_case, key, value, expected) => {
    const { store } = mountTraversal();
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('a');
    act(() => host.setPage({ [key]: value }));
    act(() => host.setPage({ filter: 'intermediate' }));
    await departForFoundry();

    const held = deferred();
    store.listHold = held.promise;
    await traverse('back', () => {
      expect(host.global.scopeId).toBe('MEM');
      expect(host.pageParam('filter')).toBe('intermediate');
      expect(views.status).toBe('loading');
    });
    await traverse('back', () => {
      expect(host.pageParam(key)).toBe(value);
      expect(host.pageParam('filter')).not.toBe('intermediate');
      expect(views.status).toBe('loading');
    });
    await act(async () => held.release());
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(views.selected?.view.id ?? null).toBe(expected);
    expect(panelViewId).toBe(expected);
  });

  it('compares the recovered basis after a same-entry replace while the Scope list is held', async () => {
    const { store } = mountTraversal();
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('a');
    act(() => host.setPage({ level: 'parent', detail: 'child', basis: 'day' }));
    const historical = new URL(window.location.href);
    historical.searchParams.set('basis', 'retired');
    window.history.replaceState(window.history.state, '', historical);
    await departForFoundry();

    const held = deferred();
    store.listHold = held.promise;
    await traverse('back', () => {
      expect(host.global.scopeId).toBe('MEM');
      expect(host.page).toEqual([['level', 'parent']]);
      expect(window.location.search).not.toContain('retired');
      expect(views.status).toBe('loading');
    });
    await act(async () => held.release());
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(views.selected).toBeNull();
    expect(panelViewId).toBeNull();
  });

  it.each([
    ['matching', {}, 'a'],
    ['differing', { level: 'parent' }, null],
  ] as const)('delivers panels only for a matching cross-Scope Back (%s)', async (_case, page, expected) => {
    const { store, panelOpens } = mountTraversal();
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('a');
    if ('level' in page) act(() => host.setPage(page));
    await departForFoundry();
    expect(panelOpens).toHaveBeenLastCalledWith(followingPanels, 'a');
    panelOpens.mockClear();

    const held = deferred();
    store.listHold = held.promise;
    await traverse('back', () => {
      expect(host.global.scopeId).toBe('MEM');
      expect(views.status).toBe('loading');
    });
    expect(panelOpens).not.toHaveBeenCalled();
    await act(async () => held.release());
    await waitFor(() => expect(views.status).toBe('ready'));
    expect(panelOpens.mock.calls).toEqual(expected ? [[heldPanels, expected]] : []);
    expect(views.selected?.view.id ?? null).toBe(expected);
    expect(panelViewId).toBe(expected);
  });

  it.each(['Back', 'confirmed Back fallback', 'cross-Scope Back', 'direct open', 'superseded Back'] as const)('resolves a cold short address after %s', async arrival => {
    // Each variant starts with the same address missing from the local tier.
    window.localStorage.clear();
    const full = '/' + buildQuery({ ...emptyGlobal, ...period, lineNames: ['L1'], scopeId: 'MEM' }, [['level', 'cold']]);
    const id = addressStateId(full);
    const short = '/?s=' + id;
    const held = deferred();
    const open = vi.fn<AddressStateStore['open']>(async () => {
      await held.promise;
      return { ok: true, value: { href: full } };
    });
    const addressStates: AddressStateStore = { open, put: async href => ({ ok: true, value: { id: addressStateId(href) } }) };
    if (arrival === 'direct open') window.sessionStorage.setItem(KEY, 'a');
    const { leave } = mountTraversal({
      url: arrival === 'direct open' ? short : undefined, addressStates,
      dirty: () => arrival === 'confirmed Back fallback' && host.pageParam('level') === 'departure',
    });
    if (arrival !== 'direct open') {
      await waitFor(() => expect(views.status).toBe('ready'));
      await pick('a');
      act(() => host.setPage({ level: 'placeholder' }));
      // Keep the guard's history stamp, but make the destination a short entry without a logical address.
      const { apIdx, apSeg } = window.history.state;
      window.history.replaceState({ apIdx, apSeg }, '', short);
      if (arrival === 'cross-Scope Back') await departForFoundry();
      else act(() => host.setPage({ level: 'departure' }));
      if (arrival === 'confirmed Back fallback') {
        const departure = window.location.search;
        await traverse('back', () => {
          expect(leave()).not.toBeNull();
          expect(window.location.search).toBe(departure);
        });
        vi.spyOn(window.history, 'go').mockImplementation(() => { throw new DOMException('rate', 'SecurityError'); });
        act(() => leave()?.confirm());
      } else {
        await traverse('back', () => expect(host.platformScreen).toBe('share'));
      }
    }
    await waitFor(() => expect(open).toHaveBeenCalledWith(id, expect.any(AbortSignal)));
    expect(host.route).toBeNull();
    if (arrival === 'superseded Back') {
      await act(async () => {
        host.navigate(inScope('MEM', ['L1'], 'elsewhere'));
        held.release();
        await open.mock.results[0]?.value;
      });
      await waitFor(() => expect(views.status).toBe('ready'));
      expect(host.pageParam('filter')).toBe('elsewhere');
      expect(views.selected).toBeNull();
      return;
    }
    await act(async () => held.release());
    await waitFor(() => {
      expect(host.pageParam('level')).toBe('cold');
      expect(views.status).toBe('ready');
    });
    const expected = arrival === 'Back' || arrival === 'confirmed Back fallback' ? 'a' : null;
    expect(views.selected?.view.id ?? null).toBe(expected);
    expect(panelViewId).toBe(expected);
  });

  it('clears on a second Back from a still unresolved short address to an unscoped drill', async () => {
    window.localStorage.clear();
    const full = '/' + buildQuery({ ...emptyGlobal, ...period, lineNames: ['L1'], scopeId: 'MEM' }, [['level', 'cold']]);
    const id = addressStateId(full);
    const held = deferred();
    const open = vi.fn<AddressStateStore['open']>(async () => {
      await held.promise;
      return { ok: true, value: { href: full } };
    });
    const addressStates: AddressStateStore = { open, put: async href => ({ ok: true, value: { id: addressStateId(href) } }) };
    const { panelOpens } = mountTraversal({ url: '/', addressStates });
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('a');
    expect(panelViewId).toBe('a');
    act(() => host.setPage({ level: 'unscoped' }));
    const destination = host.appliedUrl;
    expect(host.global.scopeId).toBeNull();
    act(() => host.setPage({ level: 'placeholder' }));
    const { apIdx, apSeg } = window.history.state;
    window.history.replaceState({ apIdx, apSeg }, '', '/?s=' + id);
    act(() => host.setPage({ level: 'departure' }));
    panelOpens.mockClear();

    await traverse('back', () => expect(host.platformScreen).toBe('share'));
    await waitFor(() => expect(open).toHaveBeenCalledWith(id, expect.any(AbortSignal)));
    await traverse('back', () => {
      expect(host.appliedUrl).toBe(destination);
      expect(host.pageParam('level')).toBe('unscoped');
      expect(host.global.scopeId).toBeNull();
      expect(views.status).toBe('ready');
    });
    await act(async () => {
      held.release();
      await open.mock.results[0]?.value;
    });
    expect(host.appliedUrl).toBe(destination);
    expect(views.selected).toBeNull();
    expect(panelViewId).toBeNull();
    expect(panelOpens).not.toHaveBeenCalled();
  });

  it('does not reselect a view after explicit clear and Back', async () => {
    await openDrill();
    act(() => host.setPage({ level: 'parent' }));
    act(() => views.clearSelection());
    await traverse('back', () => expect(host.page).toEqual([]));
    expect(views.selected).toBeNull();
    expect(panelViewId).toBeNull();
  });

  it('compares against B after switching from A and going Back', async () => {
    await openDrill();
    act(() => host.setPage({ level: 'parent' }));
    await pick('b');
    expect(views.selected?.view.id).toBe('b');
    await traverse('back', () => expect(host.page).toEqual([['level', 'parent']]));
    expect(views.selected).toBeNull();
  });
});

it.each([
  ['missing', (s: FakeStore) => void s.rows.delete('l2'), 'unavailable'],
  ['out of permission', (s: FakeStore) => void s.denied.add('l2'), 'denied'],
  ['unreadable', (s: FakeStore) => { s.failGet = true; }, 'unavailable'],
])('a failed restore (%s) leaves the applied address as it was and drops the selection', async (_name, break_, reason) => {
  const store = createFakeStore([L1, L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  break_(store);
  let outcome: Awaited<ReturnType<SavedViews['select']>> | undefined;
  await act(async () => { outcome = await views.select('l2'); });
  expect(outcome).toEqual({ ok: false, reason });
  expect(window.location.search).toBe(query(['L1']));
  expect(views.selected).toBeNull();
  expect(window.sessionStorage.getItem(KEY)).toBe('');
});
it('a view saved for an older menu schema is refused without touching the address', async () => {
  const stale = viewOf({ id: 'old', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 0, context: {}, page: [], chartOptions: {}, layout: null, panels: null } as never);
  mount(createFakeStore([stale]), `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  let outcome: Awaited<ReturnType<SavedViews['select']>> | undefined;
  await act(async () => { outcome = await views.select('old'); });
  expect(outcome).toEqual({ ok: false, reason: 'stale-schema' });
  expect(window.location.search).toBe(query(['L1']));
});
it('lists the Context the menu cannot restore', async () => {
  const wide = viewOf({ id: 'w', context: { ...period, roomNames: ['R1'] } });
  mount(createFakeStore([wide]));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('w'); });
  expect(views.unsupported).toEqual([{ kind: 'context', key: 'roomNames' }]);
  expect(host.global.roomNames).toBeNull();
});

it('saves the APPLIED conditions and never the unapplied draft; a draft shows as 미적용 변경', async () => {
  const store = createFakeStore();
  mount(store, `/${query(['L1'], 'a')}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  act(() => host.queryDraft.setDraftGlobal({ lineNames: ['DRAFT'] }));
  await waitFor(() => expect(views.state.unapplied).toBe(true));
  let saved: Awaited<ReturnType<SavedViews['saveAs']>> | undefined;
  await act(async () => { saved = await views.saveAs({ name: 'mine', kind: 'menu-view' }); });
  expect(saved?.ok).toBe(true);
  const row = store.rows.get('v1') as ReturnType<typeof viewOf> | undefined;
  expect(row?.context).toEqual({ ...period, lineNames: ['L1'] });
  expect(JSON.stringify(row)).not.toContain('DRAFT');
  expect(row).toMatchObject({ kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [['filter', 'a']] });
  await waitFor(() => expect(views.selected?.view.id).toBe('v1'));
});
it('lists successful saves but only selects them when the caller is current (#3642)', async () => {
  const store = createFakeStore();
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));

  await act(async () => {
    expect(await views.saveAs({ name: 'Current', kind: 'menu-view' }))
      .toMatchObject({ ok: true, value: { view: { id: 'v1' } } });
  });
  expect(views.selected?.view.id).toBe('v1');

  const input = { name: 'Cancelled', kind: 'menu-view', isCurrent: () => false } as const;
  await act(async () => {
    expect(await views.saveAs(input)).toMatchObject({ ok: true, value: { view: { id: 'v2' } } });
  });
  await waitFor(() => expect(views.menuViews).toContainEqual(expect.objectContaining({ view: expect.objectContaining({ id: 'v2', name: 'Cancelled' }) })));
  expect(views.selected?.view.id).toBe('v1');
});

it('saving to the selected view uses its version; a conflict reports it and changes nothing', async () => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  store.rows.set('l1', { ...L1, version: 5 });
  let result: Awaited<ReturnType<SavedViews['saveToSelected']>> | undefined;
  await act(async () => { result = await views.saveToSelected(); });
  expect(result).toMatchObject({ ok: false, reason: 'conflict' });
  expect((store.rows.get('l1') as ReturnType<typeof viewOf> | undefined)?.context.lineNames).toEqual(['L1']);
  expect(host.global.lineNames).toEqual(['L2']);
});
// #2046: a conflict rereads the list, so the next save goes at the store's current version instead of conflicting forever.
it('after a conflict the selection stays as 수정됨, and the second save sends the current version and succeeds', async () => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  store.rows.set('l1', { ...L1, version: 5 });
  const update = vi.spyOn(store, 'update');
  let first: Awaited<ReturnType<SavedViews['saveToSelected']>> | undefined;
  await act(async () => { first = await views.saveToSelected(); });
  expect(first).toMatchObject({ ok: false, reason: 'conflict' });
  await waitFor(() => expect(views.selected?.view.version).toBe(5));
  expect(views.selected?.view.id).toBe('l1');
  expect(window.sessionStorage.getItem(KEY)).toBe('l1');
  expect(views.state.modified).toBe(true);
  expect(host.global.lineNames).toEqual(['L2']);
  let second: Awaited<ReturnType<SavedViews['saveToSelected']>> | undefined;
  await act(async () => { second = await views.saveToSelected(); });
  expect(second?.ok).toBe(true);
  expect(update).toHaveBeenLastCalledWith('l1', expect.anything(), { expectedVersion: 5 });
  expect(store.rows.get('l1')).toMatchObject({ version: 6, context: { lineNames: ['L2'] } });
  expect(views.selected?.view.id).toBe('l1');
});
it.each([['conflict', true], ['forbidden', false], ['unavailable', false], ['invalid', false]] as const)('saveToSelected answered %s rereads the view list: %s', async (reason, rereads) => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  store.update = vi.fn(async () => ({ ok: false as const, reason }));
  const before = store.reads.filter(read => read === 'list').length;
  await act(async () => { await views.saveToSelected(); });
  await act(async () => {});
  const after = () => store.reads.filter(read => read === 'list').length;
  if (rereads) await waitFor(() => expect(after()).toBeGreaterThan(before)); else expect(after()).toBe(before);
  expect(views.selected?.view.id).toBe('l1');
  expect(host.global.lineNames).toEqual(['L2']);
});
// #2031: 현재 뷰에 저장 replaces only what this menu supports; stores replace `context`/`page` wholesale, so the patch carries the rest.
async function saveSelected(store: FakeStore, id: string, change: () => void) {
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select(id); });
  act(change);
  await waitFor(() => expect(views.state.modified).toBe(true));
  let result: Awaited<ReturnType<SavedViews['saveToSelected']>> | undefined;
  await act(async () => { result = await views.saveToSelected(); });
  expect(result?.ok).toBe(true);
  // The kept fields are not on this screen: the selected view reads clean after the save.
  await waitFor(() => expect(views.state.modified).toBe(false));
  return store.rows.get(id) as ReturnType<typeof viewOf> | undefined;
}
const relative = viewOf({ id: 'rel', name: 'Last 24h', context: { relativePeriod: { hours: 24 }, lineNames: ['L1'] } });
it('saving to a condition set keeps the Context this menu does not support (condition with its membershipBasis)', async () => {
  const set = viewOf({ id: 'cs', context: { ...period, lineNames: ['L1'], condition: { fab: ['F1'] }, membershipBasis: 'asOf', roomNames: ['R1'] } });
  const row = await saveSelected(createFakeStore([set]), 'cs', () => host.setGlobal({ lineNames: ['L2'] }));
  expect(row?.context).toEqual({ ...period, lineNames: ['L2'], condition: { fab: ['F1'] }, membershipBasis: 'asOf', roomNames: ['R1'] });
});
it('saving to a relative-period view whose period was not changed keeps the relative period and writes no absolute window', async () => {
  const row = await saveSelected(createFakeStore([relative]), 'rel', () => host.setGlobal({ lineNames: ['L2'] }));
  expect(row?.context).toEqual({ relativePeriod: { hours: 24 }, lineNames: ['L2'] });
});
it('saving to a relative-period view whose period was changed stores the absolute window and drops the relative period', async () => {
  const row = await saveSelected(createFakeStore([relative]), 'rel', () => host.setGlobal(period));
  expect(row?.context).toEqual({ ...period, lineNames: ['L1'] });
});
it('saving to a view clears a supported Context key the user emptied instead of keeping the saved value', async () => {
  const row = await saveSelected(createFakeStore([L1]), 'l1', () => host.setGlobal({ lineNames: null }));
  expect(row?.context).toEqual(period);
});
it('saving to a menu view keeps the page keys this menu does not declare and replaces the declared ones', async () => {
  const mv = viewOf({ id: 'mv', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: { ...period, lineNames: ['L1'] }, page: [['filter', 'a'], ['other', 'x']], chartOptions: {}, layout: null, panels: null } as never);
  const row = await saveSelected(createFakeStore([mv]), 'mv', () => host.setPage({ filter: 'b' }));
  expect(row).toMatchObject({ context: { ...period, lineNames: ['L1'] }, page: [['filter', 'b'], ['other', 'x']] });
});
it('rejects an unsavable draft before the store is called', async () => {
  const store = createFakeStore();
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  let result: Awaited<ReturnType<SavedViews['saveAs']>> | undefined;
  await act(async () => { result = await views.saveAs({ name: ' ', kind: 'condition-set' }); });
  expect(result).toMatchObject({ ok: false, reason: 'invalid' });
  expect(store.calls).not.toContain('save');
});

it.each([
  ['a one-sided period', '?from=2026-09-01T00%3A00%3A00'],
  ['an unsupported version', `?v=2&${query(['L2']).slice(1)}`],
])('an address the contract rejects (%s) is not overwritten by the personal default and disables selecting', async (_name, url) => {
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  window.sessionStorage.setItem(KEY, 'l1');
  mount(store, `/${url}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(host.contractError).not.toBeNull();
  expect(window.location.search).toBe(url);
  let outcome: Awaited<ReturnType<SavedViews['select']>> | undefined;
  await act(async () => { outcome = await views.select('l2'); });
  expect(outcome).toEqual({ ok: false, reason: 'unavailable' });
  expect(window.location.search).toBe(url);
});

it.each([
  ['missing', (s: FakeStore) => void s.rows.delete('l1'), 'unavailable'],
  ['revoked', (s: FakeStore) => void s.denied.add('l1'), 'denied'],
  ['unreadable', (s: FakeStore) => { s.failGet = true; }, 'unavailable'],
])('reverting to the saved copy asks the store again: %s', async (_name, break_, reason) => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  break_(store);
  let outcome: Awaited<ReturnType<SavedViews['revertToSaved']>> | undefined;
  await act(async () => { outcome = await views.revertToSaved(); });
  expect(outcome).toEqual({ ok: false, reason });
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected).toBeNull();
});

it('a late restore does not override a newer pick, and a late failure does not drop it', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.getHold.set('l1', slow.promise);
  let first: Promise<unknown> | undefined;
  act(() => { first = views.select('l1'); });
  await act(async () => { await views.select('l2'); });
  expect(window.location.search).toBe(query(['L2']));
  store.rows.delete('l1');
  await act(async () => { slow.release(); await first; });
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected?.view.id).toBe('l2');
  expect(window.sessionStorage.getItem(KEY)).toBe('l2');
});
it('a restore that finishes after the screen is gone writes nothing', async () => {
  const store = createFakeStore([L1]);
  const ui = mount(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.getHold.set('l1', slow.promise);
  let pending: Promise<unknown> | undefined;
  act(() => { pending = views.select('l1'); });
  ui.unmount();
  await act(async () => { slow.release(); await pending; });
  expect(window.location.search).toBe('');
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
});
it('a save that finishes after another pick does not replace that pick', async () => {
  const store = createFakeStore([L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.saveHold = slow.promise;
  let saving: Promise<unknown> | undefined;
  act(() => { saving = views.saveAs({ name: 'mine', kind: 'condition-set' }); });
  await act(async () => { await views.select('l2'); });
  await act(async () => { slow.release(); await saving; });
  expect(views.selected?.view.id).toBe('l2');
  expect(window.sessionStorage.getItem(KEY)).toBe('l2');
});

it('hides the previous store rows at once when the store is replaced, and shows only the new store after it answers', async () => {
  const first = createFakeStore([L1]);
  const ui = mount(first);
  await waitFor(() => expect(views.menuViews.length + views.conditionSets.length).toBe(1));
  window.sessionStorage.setItem(KEY, 'l1');
  const second = createFakeStore([L2]);
  const hold = deferred();
  second.listHold = hold.promise;
  ui.rerender(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={second}><Probe /></PlatformProvider></I18nProvider>);
  expect(views.status).toBe('loading');
  expect(views.conditionSets).toEqual([]);
  expect(views.selected).toBeNull();
  await act(async () => { hold.release(); });
  await waitFor(() => expect(views.conditionSets.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['l2']));
});
it('a session or permission change of the same user hides the old list until the store answers again', async () => {
  const store = createFakeStore([L1]);
  let current = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => current, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } })} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.conditionSets).toHaveLength(1));
  const hold = deferred();
  store.listHold = hold.promise;
  current = testSession([]);
  act(() => listeners.forEach(l => l()));
  expect(views.status).toBe('loading');
  expect(views.conditionSets).toEqual([]);
  await act(async () => { hold.release(); });
  await waitFor(() => expect(views.status).toBe('ready'));
});

it('after a menu without Saved Views, coming back to a bare route applies the personal default again', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  mount(store);
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  await act(async () => { host.navigate('/plain'); });
  expect(views.status).toBe('disabled');
  await act(async () => { host.navigate('/'); });
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
});
it('after a menu without Saved Views, a stored selection that no longer matches the new address is dropped', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  await act(async () => { host.navigate('/plain'); });
  await act(async () => { host.navigate(`/${query(['L2'])}`); });
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(views.selected).toBeNull());
  expect(window.location.search).toBe(query(['L2']));
});

it('a condition set saved while a page key is applied is not 수정됨, also after a reload', async () => {
  const store = createFakeStore();
  const url = `/${query(['L1'], 'a')}`;
  mount(store, url);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.saveAs({ name: 'set', kind: 'condition-set' }); });
  await waitFor(() => expect(views.selected?.view.id).toBe('v1'));
  expect(views.state).toEqual({ modified: false, unsaved: false, unapplied: false });
  cleanup();
  mount(store, url);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(views.selected?.view.id).toBe('v1');
  expect(views.state.modified).toBe(false);
});

it('a restored selection still reports the Context this menu cannot apply', async () => {
  const wide = viewOf({ id: 'w', context: { ...period, roomNames: ['R1'] } });
  window.sessionStorage.setItem(KEY, 'w');
  mount(createFakeStore([wide]), `/${buildQuery({ ...emptyGlobal, ...period }, [])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(views.selected?.view.id).toBe('w');
  expect(views.unsupported).toEqual([{ kind: 'context', key: 'roomNames' }]);
});

// FIX2 (re-review C2, C3, C10, C11, C12)
function mountLive(store: FakeStore, url = '/') {
  const listeners = new Set<() => void>();
  window.history.replaceState(null, '', url);
  const adapter = testAdapter({ session: () => session, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } });
  const ui = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  return { ui, notify: () => act(() => listeners.forEach(l => l())) };
}
const M3 = viewOf({ id: 'm3', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 3, context: { ...period, lineNames: ['L2'] }, page: [], chartOptions: {}, layout: null, panels: null } as never);

it.each([
  ['the revision changes', 'revision'],
  ['the screen is gone', 'unmount'],
])('a save callback kept from before %s sends nothing to the store', async (_name, how) => {
  const store = createFakeStore();
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const stale = views.saveAs;
  if (how === 'revision') { live.notify(); await waitFor(() => expect(views.status).toBe('ready')); } else live.ui.unmount();
  await act(async () => { await stale({ name: 'late', kind: 'condition-set' }); });
  expect(store.calls).not.toContain('save');
  expect(store.rows.size).toBe(0);
});
it('a save that finishes after the address moved to another explicit address does not select the saved view', async () => {
  const store = createFakeStore();
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.saveHold = slow.promise;
  let saving: Promise<unknown> | undefined;
  act(() => { saving = views.saveAs({ name: 'mine', kind: 'condition-set' }); });
  await act(async () => { host.navigate(`/${query(['L2'])}`); });
  await act(async () => { slow.release(); await saving; });
  expect(views.selected).toBeNull();
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
});
it('a save that finishes after the conditions changed and came back does not select the saved view, on a screen without panels (#4523)', async () => {
  const store = createFakeStore();
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.saveHold = slow.promise;
  let saving: ReturnType<SavedViews['saveAs']> | undefined;
  act(() => { saving = views.saveAs({ name: 'mine', kind: 'condition-set' }); });
  await act(async () => { host.navigate(`/${query(['L2'])}`); });
  await act(async () => { host.navigate(`/${query(['L1'])}`); });
  await act(async () => { slow.release(); expect(await saving).toMatchObject({ ok: true }); });
  await waitFor(() => expect(views.conditionSets).toHaveLength(1));
  expect(window.location.search).toBe(query(['L1']));
  expect(views.selected).toBeNull();
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
});
it.each([['condition-set', true], ['menu-view', false]] as const)('a page filter that changed and came back while a %s was saved: the saved view is selected: %s (#4523)', async (kind, selects) => {
  const store = createFakeStore();
  mount(store, `/${query(['L1'], 'a')}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const slow = deferred();
  store.saveHold = slow.promise;
  let saving: ReturnType<SavedViews['saveAs']> | undefined;
  act(() => { saving = views.saveAs({ name: 'mine', kind }); });
  await act(async () => { host.navigate(`/${query(['L1'], 'b')}`); });
  await act(async () => { host.navigate(`/${query(['L1'], 'a')}`); });
  let id: string | undefined;
  await act(async () => { slow.release(); const saved = await saving; id = saved?.ok ? saved.value.view.id : undefined; });
  expect(id).toBeDefined();
  expect(views.selected?.view.id ?? null).toBe(selects ? id : null);
});
it('saving to the selected view makes a slower pick started before it lose', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  const slow = deferred();
  store.getHold.set('l2', slow.promise);
  let picking: Promise<unknown> | undefined;
  act(() => { picking = views.select('l2'); });
  await act(async () => { await views.saveToSelected(); });
  await act(async () => { slow.release(); await picking; });
  expect(window.location.search).toBe(query(['L1']));
  expect(views.selected?.view.id).toBe('l1');
});
it('a delete that finishes after the screen is gone does not clear the stored selection', async () => {
  const store = createFakeStore([L1]);
  const ui = mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  const slow = deferred();
  store.removeHold = slow.promise;
  let removing: Promise<unknown> | undefined;
  act(() => { removing = views.remove('l1'); });
  ui.unmount();
  await act(async () => { slow.release(); await removing; });
  expect(window.sessionStorage.getItem(KEY)).toBe('l1');
});

it('a permission notification keeps a selection that is being edited and still shows 수정됨', async () => {
  const store = createFakeStore([L1]);
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  act(() => host.setGlobal({ lineNames: ['L2'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  live.notify();
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => {});
  expect(views.selected?.view.id).toBe('l1');
  expect(views.state.modified).toBe(true);
  expect(window.sessionStorage.getItem(KEY)).toBe('l1');
});
it('a permission notification that revokes the selected view drops the selection', async () => {
  const store = createFakeStore([L1]);
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  store.rows.delete('l1');
  live.notify();
  // `selected` is hidden while the new generation loads; the stored selection is dropped only when the list answer lacks the view.
  await waitFor(() => expect(views.selected).toBeNull());
  await waitFor(() => expect(window.sessionStorage.getItem(KEY)).toBe(''));
});

it('a restore started under one menu declaration is dropped when the declaration is replaced meanwhile', async () => {
  function Extra() { useSavedViewSupport({ ...support, menuSchemaVersion: 3 }); return null; }
  const store = createFakeStore([M3]);
  window.history.replaceState(null, '', `/${query(['L1'])}`);
  const tree = (extra: boolean) => <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={store}><Probe />{extra ? <Extra /> : null}</PlatformProvider></I18nProvider>;
  const ui = render(tree(false));
  await waitFor(() => expect(views.status).toBe('ready'));
  ui.rerender(tree(true));
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(views.support?.menuSchemaVersion).toBe(3));
  const slow = deferred();
  store.getHold.set('m3', slow.promise);
  let picking: Promise<unknown> | undefined;
  act(() => { picking = views.select('m3'); });
  ui.rerender(tree(false));
  await waitFor(() => expect(views.support?.menuSchemaVersion).toBe(1));
  await act(async () => { slow.release(); await picking; });
  expect(window.location.search).toBe(query(['L1']));
  expect(views.selected).toBeNull();
});

it('reverting to a saved copy that changed in the store selects that new version', async () => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  store.rows.set('l1', { ...L1, version: 2, context: { ...period, lineNames: ['L2'] } });
  await act(async () => { await views.revertToSaved(); });
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected?.view.version).toBe(2);
  expect(views.state.modified).toBe(false);
  let saved: Awaited<ReturnType<SavedViews['saveToSelected']>> | undefined;
  await act(async () => { saved = await views.saveToSelected(); });
  expect(saved?.ok).toBe(true);
});

// FIX4: a default restore dropped by a newer generation or a moved address is tried again on the new one
it('a personal default whose read is overtaken by a permission notification is applied on the new generation', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  const slow = deferred();
  store.getHold.set('l1', slow.promise);
  const live = mountLive(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  live.notify();
  await waitFor(() => expect(views.status).toBe('ready'));
  store.getHold.delete('l1');
  await act(async () => { slow.release(); });
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
});
it('a personal default whose read is overtaken by an address change is applied on the new address', async () => {
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  const slow = deferred();
  store.getHold.set('l1', slow.promise);
  mount(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  store.getHold.delete('l1');
  await act(async () => { host.navigate('/?v=1'); });
  await act(async () => { slow.release(); });
  await waitFor(() => expect(window.location.search).toBe(query(['L1'])));
  await waitFor(() => expect(views.selected?.view.id).toBe('l1'));
});
it('a personal default overtaken by the user\'s own pick is not applied again', async () => {
  const store = createFakeStore([L1, L2], { 'u1:home': 'l1' });
  const slow = deferred();
  store.getHold.set('l1', slow.promise);
  const live = mountLive(store);
  await waitFor(() => expect(store.reads).toContain('get'));
  await act(async () => { await views.select('l2'); });
  live.notify();
  await waitFor(() => expect(views.status).toBe('ready'));
  store.getHold.delete('l1');
  await act(async () => { slow.release(); });
  await act(async () => {});
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected?.view.id).toBe('l2');
});

// No server anchor (defaultRangeTo null, ADR-0098): a relative period has nothing to count back from.
function mountNoAnchor(store: FakeStore, url = '/') {
  window.history.replaceState(null, '', url);
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, defaultRangeTo: () => null })} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
}
it('without a server anchor a relative view is unavailable and writes nothing; an absolute view still restores', async () => {
  const relative = viewOf({ id: 'rel', name: 'Last 24h', context: { relativePeriod: { hours: 24 }, lineNames: ['L1'] } });
  const store = createFakeStore([relative, L2]);
  mountNoAnchor(store);
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = window.location.href;
  let outcome: Awaited<ReturnType<SavedViews['select']>> | undefined;
  await act(async () => { outcome = await views.select('rel'); });
  expect(outcome).toEqual({ ok: false, reason: 'unavailable' });
  expect(window.location.href).toBe(before);
  await act(async () => { outcome = await views.select('l2'); });
  expect(outcome).toEqual({ ok: true, unsupported: [], excludedByScope: [] });
  expect(window.location.search).toBe(query(['L2']));
});

// Approval, sharing and group writes go through the hook.
const writes = {
  update: ['l1', { name: 'renamed' }, { expectedVersion: 1 }],
  setVisibility: ['l1', { kind: 'people', userIds: ['u2'] }, { expectedVersion: 1 }],
  requestOfficial: ['l1', { expectedVersion: 1 }],
  withdraw: ['l1', { expectedVersion: 1 }],
  decide: ['l1', 'approve', 'ok', { expectedVersion: 1 }],
  revoke: ['l1', { expectedVersion: 1 }],
  createGroup: [{ name: 'g', memberIds: ['u2'] }],
  updateGroup: ['g1', { name: 'n' }],
} as const;
type WriteName = keyof typeof writes;
const writeNames = Object.keys(writes) as WriteName[];
const entryWriteNames: WriteName[] = ['update', 'setVisibility', 'requestOfficial', 'withdraw', 'decide', 'revoke'];
const call = (name: WriteName) => (views[name] as (...args: unknown[]) => Promise<unknown>)(...writes[name]);
const stub = (store: FakeStore, name: WriteName, impl: (...args: unknown[]) => Promise<unknown>) => { const spy = vi.fn(impl); (store as unknown as Record<string, unknown>)[name] = spy; return spy; };
it('reports unavailable when the store does not implement withdrawal', async () => {
  const store = createFakeStore([L1]);
  delete store.withdraw;
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = store.reads.length;
  let result: unknown;
  await act(async () => { result = await views.withdraw('l1', { expectedVersion: 1 }); });
  expect(result).toEqual({ ok: false, reason: 'unavailable' });
  expect(store.reads).toHaveLength(before);
});

const listCount = (store: FakeStore) => store.reads.filter(read => read === 'list').length;
const entryAt = (version: number, id = 'l1') => ({ ok: true as const, value: { view: { ...L1, id, version }, capabilities: testViewCapabilities } });

it.each(writeNames)('%s passes its arguments to the store and returns the store Result unchanged', async name => {
  const store = createFakeStore([L1]);
  const answer = { ok: false, reason: 'conflict' };
  const spy = stub(store, name, async () => answer);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  let result: unknown;
  await act(async () => { result = await call(name); });
  expect(spy).toHaveBeenCalledWith(...writes[name]);
  expect(result).toBe(answer);
});
it.each(writeNames)('%s turns a thrown store call into unavailable instead of rejecting', async name => {
  const store = createFakeStore([L1]);
  stub(store, name, async () => { throw new Error('offline'); });
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  let result: unknown;
  await act(async () => { result = await call(name); });
  expect(result).toEqual({ ok: false, reason: 'unavailable' });
});
it.each(writeNames)('%s sends nothing without an enabled Saved View screen', async name => {
  const store = createFakeStore([L1]);
  const spy = stub(store, name, async () => ({ ok: true, value: null }));
  mount(store, '/plain');
  await act(async () => {});
  let result: unknown;
  await act(async () => { result = await call(name); });
  expect(result).toEqual({ ok: false, reason: 'unavailable' });
  expect(spy).not.toHaveBeenCalled();
});
it.each(writeNames.flatMap(name => (['revision', 'unmount'] as const).map(how => [name, how] as const)))('%s kept from before a %s change sends nothing', async (name, how) => {
  const store = createFakeStore([L1]);
  const spy = stub(store, name, async () => ({ ok: true, value: null }));
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const kept = (views[name] as (...args: unknown[]) => Promise<unknown>);
  if (how === 'revision') { live.notify(); await waitFor(() => expect(views.status).toBe('ready')); } else live.ui.unmount();
  let result: unknown;
  await act(async () => { result = await kept(...writes[name]); });
  expect(result).toEqual({ ok: false, reason: 'unavailable' });
  expect(spy).not.toHaveBeenCalled();
});
// #2046: a conflict rereads the list too, so a retry goes at the current version; other failures do not.
it.each(entryWriteNames.flatMap(name => (['ok', 'conflict'] as const).map(answer => [name, answer] as const)))('%s refreshes the view list after a current %s', async (name, answer) => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  stub(store, name, async () => (answer === 'ok' ? entryAt(2) : { ok: false, reason: 'conflict' }));
  const before = listCount(store);
  await act(async () => { await call(name); });
  await waitFor(() => expect(listCount(store)).toBeGreaterThan(before));
});
it.each(entryWriteNames.flatMap(name => (['forbidden', 'unavailable', 'invalid'] as const).map(reason => [name, reason] as const)))('%s answered %s does not refresh the view list', async (name, reason) => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  stub(store, name, async () => ({ ok: false, reason }));
  const before = listCount(store);
  await act(async () => { await call(name); });
  await act(async () => {});
  expect(listCount(store)).toBe(before);
});
it.each(['createGroup', 'updateGroup'] as const)('%s refreshes the view list through the Provider revision', async name => {
  const store = createFakeStore([L1]);
  stub(store, name, async () => ({ ok: true, value: { group: { id: 'g1' } } }));
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = listCount(store);
  await act(async () => { await call(name); });
  await act(async () => {});
  expect(listCount(store)).toBe(before + 2);
});
it.each(entryWriteNames)('a late %s result after the generation changed is returned as is but refreshes and selects nothing', async name => {
  const store = createFakeStore([L1]);
  const slow = deferred();
  const answer = entryAt(5);
  stub(store, name, async () => { await slow.promise; return answer; });
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  let pending: Promise<unknown> | undefined;
  act(() => { pending = call(name); });
  live.notify();
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = listCount(store);
  let result: unknown;
  await act(async () => { slow.release(); result = await pending; });
  expect(result).toBe(answer);
  expect(listCount(store)).toBe(before);
  expect(views.selected?.view.version).toBe(1);
});
it('a completed write for the selected view shows its returned version until the list answers, and never rolls a newer one back', async () => {
  const store = createFakeStore([L1]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  store.listHold = deferred().promise;
  stub(store, 'update', async () => entryAt(3));
  stub(store, 'setVisibility', async () => entryAt(2));
  await act(async () => { await views.update('l1', { name: 'a' }, { expectedVersion: 1 }); });
  expect(views.selected?.view.version).toBe(3);
  await act(async () => { await views.setVisibility('l1', { kind: 'private' }, { expectedVersion: 1 }); });
  expect(views.selected?.view.version).toBe(3);
});
it('a completed write for another view than the selected one leaves the selection alone', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  store.listHold = deferred().promise;
  stub(store, 'requestOfficial', async () => entryAt(4, 'l2'));
  await act(async () => { await views.requestOfficial('l2', { expectedVersion: 1 }); });
  expect(views.selected?.view.id).toBe('l1');
  expect(views.selected?.view.version).toBe(1);
});
it('a write is not a selection intent: an in-flight pick still wins afterwards', async () => {
  const store = createFakeStore([L1, L2]);
  mount(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('l1'); });
  const slow = deferred();
  store.getHold.set('l2', slow.promise);
  let picking: Promise<unknown> | undefined;
  act(() => { picking = views.select('l2'); });
  stub(store, 'revoke', async () => entryAt(2));
  await act(async () => { await views.revoke('l1', { expectedVersion: 1 }); });
  await act(async () => { slow.release(); await picking; });
  expect(window.location.search).toBe(query(['L2']));
  expect(views.selected?.view.id).toBe('l2');
});

// FIX1 (C1): a completed group Result and a callback kept across a user change.
it.each(['createGroup', 'updateGroup'] as const)('a late %s result after the revision changed is returned as is', async name => {
  const store = createFakeStore([L1]);
  const slow = deferred();
  const answer = { ok: true, value: { group: { id: 'g9' } } };
  stub(store, name, async () => { await slow.promise; return answer; });
  const live = mountLive(store, `/${query(['L1'])}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  let pending: Promise<unknown> | undefined;
  act(() => { pending = call(name); });
  live.notify();
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = listCount(store);
  let result: unknown;
  await act(async () => { slow.release(); result = await pending; });
  expect(result).toBe(answer);
  expect(listCount(store)).toBe(before);
});
it.each(['update', 'createGroup'] as const)('%s kept from before a user change sends nothing, and a response held across it is returned as is without a refresh', async name => {
  const store = createFakeStore([L1]);
  const slow = deferred();
  const answer = name === 'update' ? entryAt(4) : { ok: true, value: { group: { id: 'g9' } } };
  const spy = stub(store, name, async () => { await slow.promise; return answer; });
  let current = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  window.history.replaceState(null, '', `/${query(['L1'])}`);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => current, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } })} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  const kept = views[name] as (...args: unknown[]) => Promise<unknown>;
  let pending: Promise<unknown> | undefined;
  act(() => { pending = kept(...writes[name]); });
  expect(spy).toHaveBeenCalledTimes(1);
  current = testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } });
  act(() => listeners.forEach(l => l()));
  await waitFor(() => expect(views.status).toBe('ready'));
  const before = listCount(store);
  let again: unknown;
  await act(async () => { again = await kept(...writes[name]); });
  expect(again).toEqual({ ok: false, reason: 'unavailable' });
  expect(spy).toHaveBeenCalledTimes(1);
  let result: unknown;
  await act(async () => { slow.release(); result = await pending; });
  expect(result).toBe(answer);
  expect(listCount(store)).toBe(before);
});

// #2175: a view records the Scope its content was saved in; another Scope leaves the Site-bound values out and the surface says so.
const inScope = (scopeId: string, lineNames: string[] = [], filter?: string) => `/${buildQuery({ ...emptyGlobal, scopeId, ...period, lineNames: lineNames.length ? lineNames : null }, filter ? [['filter', filter]] : [])}`;
const MEM_VIEW = viewOf({ id: 'm1', name: 'MEM 뷰', context: { ...period, lineNames: ['L1'] }, savedScopeId: 'MEM' });

it('a view saved in another Scope opens without its Line, says why, and is not 수정됨 (#2175)', async () => {
  const store = createFakeStore([MEM_VIEW]);
  mount(store, inScope('FDRY'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('m1'); });
  expect(host.global.lineNames).toBeNull();
  expect(host.global.scopeId).toBe('FDRY');
  expect(window.location.search).not.toContain('lineNames');
  expect(views.scopeExcluded).toEqual({ savedScopeId: 'MEM', keys: ['line'] });
  expect(views.unsupported).toEqual([]);
  expect(views.state.modified).toBe(false);
  act(() => host.setGlobal({ lineNames: ['L7'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
});

it('the same Scope and a view with no recorded Scope apply everything and report nothing excluded (#2175)', async () => {
  const store = createFakeStore([MEM_VIEW, viewOf({ id: 'old', name: '옛 뷰', context: { ...period, lineNames: ['L2'] } })]);
  mount(store, inScope('MEM'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('m1'); });
  await waitFor(() => expect(host.global.lineNames).toEqual(['L1']));
  expect(views.scopeExcluded).toBeNull();
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(host.global.scopeId).toBe('FDRY'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('old'); });
  await waitFor(() => expect(host.global.lineNames).toEqual(['L2']));
  expect(views.scopeExcluded).toBeNull();
});

it('switching Scope while a view is selected gives the same answer as opening it there (#2175)', async () => {
  const store = createFakeStore([MEM_VIEW]);
  mount(store, inScope('MEM'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('m1'); });
  expect(views.scopeExcluded).toBeNull();
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(views.scopeExcluded).toEqual({ savedScopeId: 'MEM', keys: ['line'] }));
  expect(views.state.modified).toBe(false);
});

it('both save paths record the current Scope, and an overwrite across Scopes asks first and writes the new Scope (#2175)', async () => {
  const store = createFakeStore([MEM_VIEW]);
  mount(store, inScope('MEM', ['L1'], 'a'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.saveAs({ name: '새 뷰', kind: 'menu-view' }); });
  expect(store.rows.get('v2')?.savedScopeId).toBe('MEM');
  await act(async () => { await views.saveAs({ name: '새 조건', kind: 'condition-set' }); });
  expect(store.rows.get('v3')?.savedScopeId).toBe('MEM');

  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(host.global.scopeId).toBe('FDRY'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('m1'); });
  expect(views.crossScopeSave).toEqual({ savedScopeId: 'MEM', keys: ['line'] });
  act(() => host.setGlobal({ lineNames: ['L7'] }));
  await waitFor(() => expect(host.global.lineNames).toEqual(['L7']));
  await act(async () => { await views.saveToSelected(); });
  expect(store.rows.get('m1')).toMatchObject({ savedScopeId: 'FDRY', context: { lineNames: ['L7'] } });
  await waitFor(() => expect(views.crossScopeSave).toBeNull());
});

it('a save made with no current Scope records none, and an overwrite with none clears the recorded one (#2175)', async () => {
  const store = createFakeStore([MEM_VIEW]);
  mount(store, `/${query(['L1'], 'a')}`);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.saveAs({ name: '무 Scope', kind: 'menu-view' }); });
  expect(store.rows.get('v2')).not.toHaveProperty('savedScopeId');
  await act(async () => { await views.select('m1'); });
  act(() => host.setGlobal({ lineNames: ['L7'] }));
  await waitFor(() => expect(views.state.modified).toBe(true));
  await act(async () => { await views.saveToSelected(); });
  expect(store.rows.get('m1')).not.toHaveProperty('savedScopeId');
});

it.each(['drill', 'same-path-link'] as const)('switches a pending bare arrival to an explicit legacy candidate on %s and ignores the stale personal default', async action => {
  const chosen = createRegistry({
    spaces: registry.spaces,
    groups: registry.groups,
    menus: [{
      ...menu('home', '/', true, true),
      savedViews: undefined,
      context: { ...noContext, time: 'apply' as const, line: 'apply' as const },
      query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true },
      savedViewSupport: support,
    }],
  });
  const held = deferred();
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  window.history.replaceState(null, '', at(chosen.menus, 0).path);
  const replace = vi.spyOn(window.history, 'replaceState');
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><NoSupportProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(store.reads).toContain('get'));
  expect(host.global.from).toBeNull();
  if (action === 'drill') act(() => host.setPage({ filter: 'linked' }));
  else act(() => { host.navigate(at(chosen.menus, 0).path + '?lineNames=L2'); });
  await waitFor(() => expect(host.global).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' }));
  await act(async () => held.release());
  if (action === 'drill') {
    expect(host.pageParam('filter')).toBe('linked');
    expect(host.global.lineNames).toBeNull();
  } else {
    expect(host.global.lineNames).toEqual(['L2']);
  }
  expect(views.selected).toBeNull();
  expect(replace.mock.calls.filter(([, , url]) => String(url).includes('from='))).toHaveLength(1);
});

it('keeps completed-then-reset, invalid, and history-restored legacy entries exact during or after bare arrival', async () => {
  const chosen = createRegistry({
    spaces: registry.spaces,
    groups: registry.groups,
    menus: [{
      ...menu('home', '/', true, true),
      savedViews: undefined,
      context: { ...noContext, time: 'apply' as const, line: 'apply' as const },
      query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true },
      savedViewSupport: support,
    }],
  });
  const held = deferred();
  const store = createFakeStore([L1], { 'u1:home': 'l1' });
  store.getHold.set('l1', held.promise);
  window.history.replaceState(null, '', at(chosen.menus, 0).path);
  const ui = render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><NoSupportProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(store.reads).toContain('get'));
  act(() => {
    window.history.replaceState(null, '', at(chosen.menus, 0).path + '?v=1&lineNames=L2');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await act(async () => held.release());
  expect(window.location.search).toBe('?v=1&lineNames=L2');
  expect(host.global.from).toBeNull();

  ui.unmount();
  store.getHold.clear();
  window.history.replaceState(null, '', at(chosen.menus, 0).path + '?from=invalid&lineNames=L2');
  const uiInvalid = render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><NoSupportProbe /></PlatformProvider></I18nProvider>);
  await act(async () => {});
  expect(window.location.search).toBe('?from=invalid&lineNames=L2');
  expect(host.global.from).toBeNull();

  uiInvalid.unmount();
  window.history.replaceState(null, '', at(chosen.menus, 0).path);
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><NoSupportProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(host.global.lineNames).toEqual(['L1']));
  act(() => host.resetContext());
  await act(async () => {});
  expect(host.global).toMatchObject({ from: null, to: null, lineNames: null });
});

// #2862 (R2862C): held panel sets follow the Scope rule on a Scope switch, an overwrite with no panel slot, and only on the main screen.
const heldPanels: MenuViewPanels = { version: 1, instances: [
  { id: 'src', source: { kind: 'declared', panel: 'src' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }] },
  { id: 'table', source: { kind: 'declared', panel: 'table' }, outputs: [], inputs: [{ key: 'room', from: 'src.room', mode: 'hold', value: { shape: 'set', values: ['R1'] } }] },
] };
const followingPanels: MenuViewPanels = { ...heldPanels, instances: [heldPanels.instances[0]!, { ...heldPanels.instances[1]!, inputs: [{ key: 'room', from: 'src.room', mode: 'follow' }] }] };
const menuView = (over: Parameters<typeof viewOf>[0]) => viewOf({ kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: period, page: [], chartOptions: {}, layout: null, savedScopeId: 'MEM', panels: heldPanels, ...over });
const HELD_VIEW = menuView({ id: 'h1', name: '선택 유지 뷰' });
let screenPanels: MenuViewPanels | null = null;
let setScreen: (value: MenuViewPanels | null) => void = () => {};
let holdsNow: (() => boolean) | undefined;
let paneHolds: (() => boolean) | undefined;
function PanelScreen() {
  useSavedViewSupport(support); views = useSavedViews(); host = useHostPlatform();
  const [value, update] = useState<MenuViewPanels | null>(null);
  screenPanels = value;
  setScreen = update;
  holdsNow = useHoldsPanels();
  useSavedViewPanels({ value, onOpen: (outcome: SavedViewPanelsOutcome) => { if (outcome !== 'unreadable') update(outcome); } });
  return null;
}
function PaneHolds() { paneHolds = useHoldsPanels(); return null; }
function mountPanels(store: FakeStore, url: string, Content: () => ReactNode = PanelScreen) {
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={store}><Content /></PlatformProvider></I18nProvider>);
}

it('a Scope switch with a view selected hands the new Scope the view panels with held sets following (#2862 R2862C C1)', async () => {
  const store = createFakeStore([HELD_VIEW]);
  mountPanels(store, inScope('MEM'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('h1'); });
  expect(screenPanels).toEqual(heldPanels);
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(views.scopeExcluded).toEqual({ savedScopeId: 'MEM', keys: ['room'], panelKeys: ['room'] }));
  await waitFor(() => expect(screenPanels).toEqual(followingPanels));
  expect(views.state.modified).toBe(false);
  await act(async () => { await views.saveToSelected(); });
  expect(store.rows.get('h1')).toMatchObject({ savedScopeId: 'FDRY', panels: followingPanels });
});

it('an overwrite with no panel slot saves held sets of another Scope as following, and keeps panels otherwise (#2862 R2862C C2)', async () => {
  const store = createFakeStore([HELD_VIEW, menuView({ id: 'h2', name: '같은 Scope' })]);
  mount(store, inScope('FDRY'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('h1'); });
  expect(views.crossScopeSave).toEqual({ savedScopeId: 'MEM', keys: ['room'], panelKeys: ['room'] });
  await act(async () => { await views.saveToSelected(); });
  expect(store.rows.get('h1')).toMatchObject({ savedScopeId: 'FDRY', panels: followingPanels });
  // Like the server, the fake store keeps the stored panels when a patch carries none.
  act(() => host.setGlobal({ scopeId: 'MEM' }));
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('h2'); });
  await act(async () => { await views.saveToSelected(); });
  expect(store.rows.get('h2')).toMatchObject({ savedScopeId: 'MEM', panels: heldPanels });
});

it('reports held panels only for the main screen, not a board pane of the same menu and Scope (#2862 R2862C C3)', async () => {
  function Both() {
    return <><PanelScreen /><PaneScreenProvider paneId="background" screen={{ menuId: 'home', params: {}, query: buildQuery({ ...emptyGlobal, scopeId: 'MEM', ...period }, []) }} onChange={() => {}} onLeave={() => {}}><PaneHolds /></PaneScreenProvider></>;
  }
  mountPanels(createFakeStore([HELD_VIEW]), inScope('MEM'), Both);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('h1'); });
  expect(holdsNow?.()).toBe(true);
  expect(paneHolds?.()).toBe(false);
});

it('a kept selection of another menu schema hands no panels, so it lists no held keys and compares no panels (#2862 R2862C C8)', async () => {
  const stale = menuView({ id: 'h3', name: '옛 스키마', menuSchemaVersion: 0 });
  window.sessionStorage.setItem(KEY, 'h3');
  mountPanels(createFakeStore([stale]), inScope('FDRY'));
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(views.selected?.view.id).toBe('h3'));
  expect(screenPanels).toBeNull();
  expect(views.scopeExcluded).toBeNull();
  expect(views.state.modified).toBe(false);
});

it('a Scope switch turns the screen held sets to following at once, so a new view saved before the list answers carries none (#2862 R2862C-2 C1)', async () => {
  const store = createFakeStore([]);
  mountPanels(store, inScope('MEM'));
  await waitFor(() => expect(views.status).toBe('ready'));
  act(() => setScreen(heldPanels));
  // The list of the new Scope never answers.
  vi.spyOn(store, 'list').mockReturnValue(new Promise(() => {}));
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(host.global.scopeId).toBe('FDRY'));
  expect(screenPanels).toEqual(followingPanels);
  await act(async () => { await views.saveAs({ name: '새 Scope', kind: 'menu-view' }); });
  expect([...store.rows.values()].find(row => row.name === '새 Scope')).toMatchObject({ savedScopeId: 'FDRY', panels: followingPanels });
});

it('a screen with no saved-view list still drops held sets on a Scope switch (#2862 R2862C-2 C1)', async () => {
  function Bare() {
    useSavedViewSupport(support); host = useHostPlatform();
    const [value, update] = useState<MenuViewPanels | null>(heldPanels);
    screenPanels = value;
    useSavedViewPanels({ value, onOpen: (outcome: SavedViewPanelsOutcome) => { if (outcome !== 'unreadable') update(outcome); } });
    return null;
  }
  mountPanels(createFakeStore([]), inScope('MEM'), Bare);
  await waitFor(() => expect(screenPanels).toEqual(heldPanels));
  act(() => host.setGlobal({ scopeId: 'FDRY' }));
  await waitFor(() => expect(host.global.scopeId).toBe('FDRY'));
  expect(screenPanels).toEqual(followingPanels);
});
