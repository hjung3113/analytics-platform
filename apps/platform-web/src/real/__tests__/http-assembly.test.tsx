import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAppHost } from '@ap/app-host';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { addressStateId } from '@ap/contracts';
import type { AddressStateStore, PlatformAdapter, SavedViewStore, ShareSnapshotStore } from '@ap/contracts';
import { bootstrapHttpAdapter, type BootstrapResult, type HttpAdapterOptions } from '@ap/http-adapter';
import * as bridge from '@ap/feature-bridge';
import { PermissionRequestsScreen } from '@/features/home/permission-requests/PermissionRequestsScreen';
import { apiClient } from '@/lib/api/client';
import { fetchNavCounts } from '@/lib/api/nav';
import { registerSessionDraft } from '@/lib/session-draft/registry';
import { createRealAssembly, loginHref } from '../http-assembly';
import { LOGIN_RETURN_KEY } from '../login-return';

// Passthrough spy: the assembly's real source must hand the store's signal and session identity on to the transport.
vi.mock('@ap/feature-bridge', async (original) => {
  const actual = await original<typeof import('@ap/feature-bridge')>();
  return { ...actual, fetchSpaceLinks: vi.fn(actual.fetchSpaceLinks) };
});

const where = { pathname: '/analytics/cycle-time', search: '?v=1&scopeId=MEM&from=2026-09-25T09:00:00' };
const adapter = { session: () => ({ user: { id: 'u1' } }) } as unknown as PlatformAdapter;
const store = { list: vi.fn(async () => []), getDefaultId: vi.fn(async () => null), save: vi.fn() } as unknown as SavedViewStore;
const importLocal = vi.fn();
const shareSnapshots: ShareSnapshotStore = { issue: vi.fn(), open: vi.fn(), revoke: vi.fn() };
const addressStates: AddressStateStore = { put: vi.fn(), open: vi.fn() };
const ready: BootstrapResult = { kind: 'ready', adapter, store, importLocal, shareSnapshots, addressStates };
const empty = { importEnvironment: () => ({ storage: { length: 0, key: () => null, getItem: () => null, setItem: () => undefined }, locks: undefined }) };

function assemblyFor(result: BootstrapResult, extra: Partial<Parameters<typeof createRealAssembly>[0]> = empty) {
  const seen: HttpAdapterOptions[] = [];
  const create = createRealAssembly({ bootstrap: async options => { seen.push(options); return result; }, where: () => where, ...extra });
  return { create, seen };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('real assembly (#154)', () => {
  it('the spaceSystems source passes the feature API, the abort signal and the store\'s session identity to fetchSpaceLinks (#1289 node j)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    const outcome = await assemblyFor(ready).create();
    const { spaceSystems, featureApi } = outcome as unknown as { spaceSystems: (signal: AbortSignal, identity: readonly unknown[]) => Promise<unknown>; featureApi: object };
    const signal = new AbortController().signal;
    const identity = [adapter, 3, 'u1'];
    await spaceSystems(signal, identity).catch(() => undefined);
    expect(bridge.fetchSpaceLinks).toHaveBeenCalledWith(featureApi, signal, identity);
  });


  it('ready → the adapter, the server-backed SavedViewStore (ADR-0099) and the feature API, with no top-bar tools (ADR-0071)', async () => {
    const outcome = await assemblyFor(ready).create();
    // The adapter is decorated once (notice writes refresh Home, #1106): every other member is the bootstrap's own.
    expect(outcome).toEqual({ adapter: expect.objectContaining({ session: adapter.session }), topBarTools: null, serverPreferences: true, savedViews: expect.any(Object), shareSnapshots, addressMode: 'state', addressStates, featureApi: { basePath: '/api/features', onSessionLost: expect.any(Function) }, spaceSystems: expect.any(Function), invalidation: { subscribe: expect.any(Function) } });
    // The wrapped real store is injected, not the browser-local simulation: its reads reach the HTTP store.
    const injected = (outcome as { savedViews: SavedViewStore }).savedViews;
    await injected.list({ userId: 'u1', menuId: null });
    expect(store.list).toHaveBeenCalledOnce();
    expect(injected.save).toBe(store.save);
    expect((outcome as { shareSnapshots: ShareSnapshotStore }).shareSnapshots).toBe(shareSnapshots);
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    (outcome as { featureApi: { onSessionLost: () => void } }).featureApi.onSessionLost();
    expect(replace).toHaveBeenCalledWith(loginHref(where));
  });

  it('offers the actor\'s local rows once and lets the first list wait for that attempt', async () => {
    const actor = 'u1';
    const data = new Map([[`platform:saved-views:v1:${JSON.stringify([1, actor, null])}`, JSON.stringify({ schemaVersion: 1, views: [{ id: 'u1||1', schemaVersion: 1, kind: 'condition-set', name: 'n', ownerId: actor, version: 1, updatedAt: 1, visibility: { kind: 'private' }, approval: 'none', context: {} }] })]]);
    const storage = { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    const locks = { request: <T,>(_n: string, cb: () => Promise<T>) => cb() };
    const send = vi.fn(async (c: { rows: { legacyKey: string }[] }) => ({ ok: true as const, value: { defaults: [], results: c.rows.map(r => ({ legacyKey: r.legacyKey, status: 'imported' as const, id: 's' })) } }));
    const { create } = assemblyFor({ ...ready, importLocal: send as never }, { importEnvironment: () => ({ storage, locks }) });
    const outcome = await create();
    await (outcome as { savedViews: SavedViewStore }).savedViews.list({ userId: actor, menuId: null });
    expect(send).toHaveBeenCalledOnce();
    expect(store.list).toHaveBeenCalled();
    expect(data.get(`platform:saved-views:v1:${JSON.stringify([1, actor, null])}`)).toContain('"name":"n"');
  });

  it('login → redirect to /auth/login with return_to fully encoded (an unencoded & would cut the Context)', async () => {
    const outcome = await assemblyFor({ kind: 'login' }).create();
    expect(outcome).toEqual({ redirect: '/auth/login?return_to=%2Fanalytics%2Fcycle-time%3Fv%3D1%26scopeId%3DMEM%26from%3D2026-09-25T09%3A00%3A00' });
    const href = (outcome as { redirect: string }).redirect;
    expect(new URL(href, 'http://x').searchParams.get('return_to')).toBe(where.pathname + where.search);
  });

  it('unavailable → a static screen with the message, the correlation id and a retry button', async () => {
    const outcome = await assemblyFor({ kind: 'unavailable', correlationId: 'req-abc' }).create();
    expect('screen' in outcome).toBe(true);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render((outcome as { screen: React.ReactNode }).screen);
    expect(screen.getByText('서버에 연결할 수 없습니다')).toBeInTheDocument();
    expect(screen.getByText('req-abc')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reload).toHaveBeenCalledOnce();
  });
  it.each<[string, number | undefined, string]>([
    ['a wait in seconds', 30, '30초 후 다시 시도해 주세요.'],
    ['90 s rounds up to minutes', 90, '2분 후 다시 시도해 주세요.'],
    ['no value', undefined, '잠시 후 다시 시도해 주세요.'],
  ])('throttled (%s) → the rate-limit static screen with the correlation id and a retry button (#1179)', async (_name, seconds, wait) => {
    const result: BootstrapResult = seconds === undefined ? { kind: 'throttled', correlationId: 'req-429' } : { kind: 'throttled', correlationId: 'req-429', retryAfterSeconds: seconds };
    const outcome = await assemblyFor(result).create();
    expect('screen' in outcome).toBe(true);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render((outcome as { screen: React.ReactNode }).screen);
    expect(screen.getByText('요청이 너무 많습니다')).toBeInTheDocument();
    // The description lines are sibling text nodes separated by <br/>, like Unavailable's — matched as substrings of the block.
    expect(screen.getByText(wait, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('문제가 계속되면 아래 번호를 담당자에게 알려 주세요.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('req-429')).toBeInTheDocument();
    expect(screen.queryByText('서버에 연결할 수 없습니다')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each(['/', '/demo/'])('throttled → Home links to the deployment path %s', async (basePath) => {
    const outcome = await assemblyFor({ kind: 'throttled', correlationId: 'req-429' }).create({ basePath });
    render((outcome as { screen: React.ReactNode }).screen);
    expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute('href', basePath);
  });

  it('onSessionLost → the same login redirect', async () => {
    const { create, seen } = assemblyFor(ready);
    await create();
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    seen[0]!.onSessionLost!();
    expect(replace).toHaveBeenCalledWith(loginHref(where));
  });

  it.each([
    { lang: 'ko', blocked: false, description: '다시 로그인한 뒤 파일을 다시 골라 올리세요.', button: '로그인 계속' },
    { lang: 'en', blocked: true, description: 'Sign in again, then pick the file again to upload it. Your previous conditions will not be restored after you sign in.', button: 'Continue to sign in' },
  ])('acknowledges an interrupted upload before navigating ($lang, return-state storage blocked: $blocked)', async ({ lang, blocked, description, button }) => {
    const target = blocked ? { ...where, search: `?filter=${'x'.repeat(2200)}` } : where;
    const { create, seen } = assemblyFor(ready, { ...empty, where: () => target });
    await create();
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    const previousLang = document.documentElement.lang;
    document.documentElement.lang = lang;
    const storage = blocked
      ? vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); })
      : undefined;
    try {
      await act(async () => { seen[0]!.onSessionLost!({ reason: 'upload-interrupted' }); });
      expect(replace).not.toHaveBeenCalled();
      expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(description);
      await userEvent.click(screen.getByRole('button', { name: button }));
      expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(target.pathname + target.search));
    } finally {
      storage?.mockRestore();
      document.documentElement.lang = previousLang;
    }
  });

  it('clears only the departing user’s local address cache and outbox before redirecting on session loss', async () => {
    const { create, seen } = assemblyFor(ready);
    await create();
    const key = (userId: string) => 'platform:address-state:v1:' + JSON.stringify([window.location.origin + '/', userId]) + ':AAAAAAAAAAAAAAAA';
    const pending = JSON.stringify({ href: '/report?v=1', usedAt: 1, acknowledgedAt: null, pending: true });
    localStorage.setItem(key('u1'), pending);
    localStorage.setItem(key('u2'), pending);
    const replace = vi.fn(() => {
      expect(localStorage.getItem(key('u1'))).toBeNull();
      expect(localStorage.getItem(key('u2'))).toBe(pending);
    });
    vi.stubGlobal('location', { origin: window.location.origin, replace });
    try {
      seen[0]!.onSessionLost!();
      expect(replace).toHaveBeenCalledOnce();
    } finally {
      localStorage.removeItem(key('u1'));
      localStorage.removeItem(key('u2'));
    }
  });
});

describe('session-loss retirement', () => {
  it.each(['acknowledgement', 'direct navigation'] as const)('retires protected content before %s', async path => {
    const menu = testMenu({ id: 'report', path: '/report' });
    const space = testSpace({ homeMenuId: menu.id });
    const route = '/mars/report';
    const search = `?filter=${'x'.repeat(2200)}`;
    const { create, seen } = assemblyFor({ ...ready, adapter: testAdapter(), addressStates: { ...addressStates } }, { ...empty, where: () => ({ pathname: route, search }) });
    const container = document.createElement('div');
    document.body.append(container);
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', route);
    const storage = memoryStorage();
    const write = storage.setItem.bind(storage);
    const save = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      if (path === 'acknowledgement' && key === LOGIN_RETURN_KEY) throw new Error('Return address storage failed');
      write(key, value);
    });
    vi.stubGlobal('sessionStorage', storage);
    const replace = vi.fn(() => container.hasChildNodes());
    const cacheKey = ['protected fixture'];
    const beforeRetire = vi.fn(() => ({
      attemptedSave: save.mock.calls.some(([key]) => key === LOGIN_RETURN_KEY),
      returnAddress: storage.getItem(LOGIN_RETURN_KEY),
      cache: bridge.featureQueryClient.getQueryData(cacheKey),
    }));
    let teardown: (() => void) | undefined;
    function ProtectedContent() {
      const session = bridge.useFeatureSession();
      return session.status === 'ready' ? <p>Protected session content</p> : null;
    }
    try {
      await act(async () => startAppHost({
        container,
        createAssembly: input => {
          teardown = input.retireApp;
          return create({ ...input, retireApp: () => { beforeRetire(); input.retireApp?.(); } });
        },
        declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
        equipmentAxes: [],
        queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
        onAssembly: assembly => bridge.setFeatureApi(assembly.featureApi ?? null),
        children: () => <ProtectedContent />,
      }));
      expect(within(container).getByText('Protected session content')).toBeInTheDocument();
      bridge.featureQueryClient.setQueryData(cacheKey, 'cached data');
      vi.stubGlobal('location', { ...window.location, replace });
      await act(async () => {
        seen[0]!.onSessionLost!();
        seen[0]!.onSessionLost!();
      });

      if (path === 'acknowledgement') {
        expect(screen.getByRole('alertdialog')).toBeVisible();
        expect(replace).not.toHaveBeenCalled();
      } else {
        expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(route));
      }
      expect(container).toBeEmptyDOMElement();
      expect(beforeRetire).toHaveBeenCalledOnce();
      const snapshot = beforeRetire.mock.results[0]?.value;
      expect(snapshot).toMatchObject({ attemptedSave: true, cache: undefined });
      if (path === 'direct navigation') {
        expect(JSON.parse(snapshot?.returnAddress ?? 'null')).toMatchObject({ path: route, search });
      }
    } finally {
      const proceed = screen.queryByRole('button', { name: '로그인 계속' });
      if (proceed) await act(async () => { proceed.click(); });
      if (teardown) act(teardown);
      bridge.setFeatureApi(null);
      bridge.featureQueryClient.clear();
      vi.unstubAllGlobals();
      container.remove();
      window.history.replaceState(null, '', originalUrl);
    }
    if (path === 'acknowledgement') {
      expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(route + search));
    }
    expect(replace).toHaveReturnedWith(false);
  });
});

describe('session-loss reporter ordering', () => {
  it.each(['adapter', 'feature 401', 'layout effect'] as const)('saves the return address and draft before retirement via %s', async reporter => {
    const menu = testMenu({ id: 'report', path: '/report' });
    const space = testSpace({ homeMenuId: menu.id });
    const route = '/report';
    const search = `?filter=${'x'.repeat(2200)}`;
    const { create, seen } = assemblyFor({ ...ready, adapter: testAdapter(), addressStates: { ...addressStates } }, { ...empty, where: () => ({ pathname: route, search }) });
    const container = document.createElement('div');
    document.body.append(container);
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', route);
    const storage = memoryStorage();
    const write = storage.setItem.bind(storage);
    const cacheKey = ['protected fixture'];
    const cache = () => bridge.featureQueryClient.getQueryData<string>(cacheKey);
    const atReturnWrite = vi.fn(() => cache());
    vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      if (key === LOGIN_RETURN_KEY) atReturnWrite();
      write(key, value);
    });
    vi.stubGlobal('sessionStorage', storage);
    const readDraft = vi.fn(() => ({ cached: cache() ?? null, returnSaved: storage.getItem(LOGIN_RETURN_KEY) !== null }));
    const atNavigation = vi.fn(() => ({ mounted: container.hasChildNodes(), cache: cache() }));
    let teardown: (() => void) | undefined;
    const report = () => seen[0]!.onSessionLost!();

    function ProtectedContent() {
      const session = bridge.useFeatureSession();
      const [confirmed, setConfirmed] = useState(false);
      useLayoutEffect(() => registerSessionDraft('report', readDraft), []);
      useLayoutEffect(() => { if (confirmed) report(); }, [confirmed]);
      return session.status === 'ready' ? <button onClick={() => setConfirmed(true)}>Protected session content</button> : null;
    }

    try {
      await act(() => startAppHost({
        container,
        createAssembly: input => { teardown = input.retireApp; return create(input); },
        declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
        equipmentAxes: [],
        queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
        onAssembly: assembly => bridge.setFeatureApi(assembly.featureApi ?? null),
        children: () => <ProtectedContent />,
      }));
      const protectedButton = within(container).getByRole('button', { name: 'Protected session content' });
      bridge.featureQueryClient.setQueryData(cacheKey, 'cached data');
      vi.stubGlobal('location', { ...window.location, replace: atNavigation });
      await act(async () => {
        if (reporter === 'layout effect') protectedButton.click();
        else if (reporter === 'adapter') report();
        else {
          const fetch = vi.fn(async () => new Response(null, { status: 401 }));
          vi.stubGlobal('fetch', fetch);
          await expect(fetchNavCounts()).rejects.toThrow();
          expect(fetch).toHaveBeenCalledWith('/api/features/nav/counts', expect.any(Object));
        }
      });

      expect(atReturnWrite).toHaveBeenCalledOnce();
      expect(atReturnWrite).toHaveReturnedWith('cached data');
      expect(readDraft).toHaveBeenCalledOnce();
      expect(readDraft).toHaveReturnedWith({ cached: 'cached data', returnSaved: true });
      expect(atNavigation).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=%2Freport');
      expect(atNavigation).toHaveReturnedWith({ mounted: false, cache: undefined });
    } finally {
      if (teardown) act(teardown);
      bridge.setFeatureApi(null);
      bridge.featureQueryClient.clear();
      vi.unstubAllGlobals();
      container.remove();
      window.history.replaceState(null, '', originalUrl);
    }
  });
});

describe('session loss under a sub-path deployment', () => {
  it('clears the departing user’s cache of the injected base path, not the origin root', async () => {
    const { create, seen } = assemblyFor(ready);
    await create({ basePath: '/demo/' });
    const key = (base: string) => 'platform:address-state:v1:' + JSON.stringify([window.location.origin + base, 'u1']) + ':AAAAAAAAAAAAAAAA';
    const pending = JSON.stringify({ href: '/report?v=1', usedAt: 1, acknowledgedAt: null, pending: true });
    localStorage.setItem(key('/demo/'), pending);
    localStorage.setItem(key('/'), pending);
    const replace = vi.fn(() => {
      expect(localStorage.getItem(key('/demo/'))).toBeNull();
      expect(localStorage.getItem(key('/'))).toBe(pending);
    });
    vi.stubGlobal('location', { origin: window.location.origin, replace });
    try {
      seen[0]!.onSessionLost!();
      expect(replace).toHaveBeenCalledOnce();
    } finally {
      localStorage.removeItem(key('/demo/'));
      localStorage.removeItem(key('/'));
    }
  });
});

describe('session loss while the current short address is still pending', () => {
  const menu = testMenu({ id: 'report', path: '/report', pageKeys: ['filter'] });
  const space = testSpace({ homeMenuId: menu.id });
  const registry = createRegistry({
    menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }],
  });

  it('keeps a same-path bookmark condition-free after an interrupted state login as the same actor', async () => {
    const route = '/mars/report';
    const logical = route + '?v=1&filter=PHOTO';
    const put = vi.fn<AddressStateStore['put']>(() => new Promise(() => {}));
    const session = testSession(['platform:view'], { user: { id: 'u1' } });
    const adapter = testAdapter({ session: () => session });
    const { create, seen } = assemblyFor({ ...ready, adapter, addressStates: { ...addressStates, put } }, { ...empty, where: () => window.location });
    try {
      const outcome = await create();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      window.history.replaceState(null, '', logical);
      const app = render(<I18nProvider><PlatformProvider registry={registry} adapter={outcome.adapter} addressMode={outcome.addressMode} addressStates={outcome.addressStates}><div /></PlatformProvider></I18nProvider>);
      await waitFor(() => expect(put).toHaveBeenCalledWith(logical, expect.anything()));

      const replace = vi.fn();
      vi.stubGlobal('location', { ...window.location, replace });
      await act(async () => { seen[0]!.onSessionLost!(); });
      const redirect = '/auth/login?return_to=' + encodeURIComponent(route);
      expect(replace).toHaveBeenCalledExactlyOnceWith(redirect);
      app.unmount();
      vi.unstubAllGlobals();

      window.history.replaceState(null, '', route);
      const freshLogin = await assemblyFor({ kind: 'login' }, { where: () => window.location }).create();
      expect(freshLogin).toEqual({ redirect });
      await create();
      expect(window.location.pathname + window.location.search).toBe(route);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
      sessionStorage.removeItem(LOGIN_RETURN_KEY);
      window.history.replaceState(null, '', '/');
    }
  });

  it.each(['same actor', 'different actor', 'blocked storage'] as const)('handles login return for %s', async scenario => {
    const route = '/mars/report';
    const query = '?v=1&filter=PHOTO' + (scenario === 'blocked storage' ? 'a'.repeat(2200) : '');
    const logical = route + query;
    const id = addressStateId(logical);
    const key = (userId: string) => 'platform:address-state:v1:' + JSON.stringify([window.location.origin + '/', userId]) + ':' + id;
    const ownKey = key('engineer');
    const otherKey = key('admin');
    const pending = JSON.stringify({ href: logical, usedAt: Date.now(), acknowledgedAt: null, pending: true });
    const put = vi.fn<AddressStateStore['put']>(() => new Promise(() => {}));
    let replace!: ReturnType<typeof vi.fn>;
    try {
      let session = testSession(['platform:view'], { user: { id: 'engineer' } });
      const adapter = testAdapter({ session: () => session });
      const { create, seen } = assemblyFor({ ...ready, adapter, addressStates: { ...addressStates, put } }, { ...empty, where: () => window.location });
      const outcome = await create();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      window.history.replaceState(null, '', logical);
      const mount = (mounted: typeof outcome) => render(<I18nProvider><PlatformProvider registry={registry} adapter={mounted.adapter} addressMode={mounted.addressMode} addressStates={mounted.addressStates}><div /></PlatformProvider></I18nProvider>);
      let app = mount(outcome);
      await waitFor(() => expect(put).toHaveBeenCalledWith(logical, expect.objectContaining({ id })));
      expect(window.location.search).toBe('?s=' + id);
      expect(localStorage.getItem(ownKey)).toContain('"pending":true');
      localStorage.setItem(otherKey, pending);
      if (scenario === 'same actor') {
        // Leave the durable row as the only copy of the logical href at expiry.
        window.history.replaceState({ apIdx: window.history.state.apIdx }, '', window.location.href);
      }

      const blocked = scenario === 'blocked storage'
        ? vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); })
        : undefined;
      const originalLocation = window.location;
      replace = vi.fn(() => {
        expect(localStorage.getItem(ownKey)).toBeNull();
        expect(localStorage.getItem(otherKey)).toBe(pending);
      });
      vi.stubGlobal('location', { ...originalLocation, replace });
      await act(async () => { seen[0]!.onSessionLost!(); });
      if (blocked) {
        expect(replace).not.toHaveBeenCalled();
        expect(screen.getByRole('alertdialog')).toBeVisible();
        expect(localStorage.getItem(ownKey)).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: '로그인 계속' }));
        blocked.mockRestore();
        expect(sessionStorage.getItem(LOGIN_RETURN_KEY)).toBeNull();
      } else {
        expect(JSON.parse(sessionStorage.getItem(LOGIN_RETURN_KEY)!)).toMatchObject({ path: route, search: query, actorId: 'engineer' });
      }

      expect(put.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(route)));
      app.unmount();
      vi.unstubAllGlobals();

      window.history.replaceState(null, '', route);
      if (scenario === 'different actor') session = testSession(['platform:view'], { user: { id: 'admin' } });
      const returned = await create();
      expect(sessionStorage.getItem(LOGIN_RETURN_KEY)).toBeNull();
      expect(window.location.search).toBe(scenario === 'same actor' ? query : '');
      if (scenario === 'same actor') {
        if (!('adapter' in returned)) throw new Error('Expected a ready assembly after login');
        app = mount(returned);
        expect(window.location.search).toBe('?s=' + id);
        app.unmount();
      }
    } finally {
      cleanup();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      localStorage.removeItem(ownKey);
      localStorage.removeItem(otherKey);
      sessionStorage.removeItem(LOGIN_RETURN_KEY);
      window.history.replaceState(null, '', '/');
    }
  });
});

describe('session-loss acknowledgement', () => {
  it.each(['upload XHR', 'shared recheck', 'feature API 401', 'feature API 401 after cancellation'] as const)(
    'handles loss reported first by %s', async (source) => {
      const xhr = new XMLHttpRequest();
      const send = vi.spyOn(xhr, 'send').mockImplementation(() => {});
      vi.spyOn(xhr, 'abort').mockImplementation(() => { xhr.dispatchEvent(new Event('abort')); });
      vi.spyOn(xhr, 'status', 'get').mockReturnValue(401);
      const expireUpload = () => {
        xhr.dispatchEvent(new Event('load'));
      };
      let signedIn = true;
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        if (signedIn && String(input).endsWith('/platform/bootstrap')) {
          return Response.json({ session: testSession(['platform:view']), publishedMetrics: [], defaultRangeTo: null, sessionVersion: 'v1', csrfToken: 'token' });
        }
        return new Response(null, { status: 401 });
      }));
      const create = createRealAssembly({ ...empty, where: () => where, bootstrap: options => bootstrapHttpAdapter({ ...options, createUploadXhr: () => xhr }) });
      const outcome = await create();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      const requestSpaceSystems = () => outcome.spaceSystems?.(
        new AbortController().signal, [outcome.adapter, 0, outcome.adapter.session().user.id],
      );
      const replace = vi.fn();
      vi.stubGlobal('location', { ...window.location, replace });
      const controller = new AbortController();
      const upload = outcome.adapter.uploadFile!(
        { file: new Blob(['payload']), name: 'report.txt', idempotencyKey: 'upload-key' }, controller.signal,
      );
      try {
        expect(send).toHaveBeenCalledOnce();
        signedIn = false;
        await act(async () => {
          switch (source) {
            case 'upload XHR':
              expireUpload();
              await upload;
              break;
            case 'shared recheck':
              await outcome.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never);
              break;
            case 'feature API 401 after cancellation':
              controller.abort();
              await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
              await expect(requestSpaceSystems()).rejects.toMatchObject({ status: 401 });
              break;
            case 'feature API 401':
              await expect(requestSpaceSystems()).rejects.toMatchObject({ status: 401 });
              break;
          }
        });
        if (source !== 'feature API 401 after cancellation') {
          expect(replace).not.toHaveBeenCalled();
          expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('다시 로그인한 뒤 파일을 다시 골라 올리세요.');
          await act(async () => {
            if (source !== 'upload XHR') expireUpload();
            await upload;
            // The session is over, so a read that starts now is neither sent nor settled (#4342).
            const sent = vi.mocked(fetch).mock.calls.length;
            const settled = vi.fn();
            requestSpaceSystems()?.then(settled, settled);
            await new Promise(resolve => { setTimeout(resolve); });
            expect(fetch).toHaveBeenCalledTimes(sent);
            expect(settled).not.toHaveBeenCalled();
          });
          expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
          await userEvent.click(screen.getByRole('button', { name: '로그인 계속' }));
        } else {
          expect(screen.queryByRole('alertdialog')).toBeNull();
        }
        expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(where.pathname + where.search));
      } finally {
        controller.abort();
        await upload.catch(() => undefined);
        const proceed = screen.queryByRole('button', { name: '로그인 계속' });
        if (proceed) await userEvent.click(proceed);
      }
    },
  );

  it('unmounts the signed-in app before showing the upload acknowledgement', async () => {
    const menu = testMenu({ id: 'report', path: '/report' });
    const space = testSpace({ homeMenuId: menu.id });
    const container = document.createElement('div');
    document.body.append(container);
    const originalPath = window.location.pathname + window.location.search;
    window.history.replaceState(null, '', '/mars/report');
    const replace = vi.fn();
    const stopWork = vi.fn();
    function ProtectedContent() {
      useEffect(() => stopWork, []);
      return <div>Protected session content</div>;
    }
    const target = { pathname: '/mars/report', search: '' };
    let teardown: (() => void) | undefined;
    const { create, seen } = assemblyFor({ ...ready, adapter: testAdapter() }, { ...empty, where: () => target });
    try {
      await act(async () => startAppHost({
        container, equipmentAxes: [],
        createAssembly: input => { teardown = input.retireApp; return create(input); },
        declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
        queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
        children: () => <ProtectedContent />,
      }));
      expect(screen.getByText('Protected session content')).toBeInTheDocument();
      stopWork.mockClear(); // StrictMode may rehearse the effect on mount.
      vi.stubGlobal('location', { ...window.location, replace });
      await act(async () => { seen[0]!.onSessionLost!({ reason: 'upload-interrupted' }); });
      expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('다시 로그인한 뒤 파일을 다시 골라 올리세요.');
      expect(replace).not.toHaveBeenCalled();
      expect(container).toBeEmptyDOMElement();
      expect(stopWork).toHaveBeenCalledOnce();
      await userEvent.click(screen.getByRole('button', { name: '로그인 계속' }));
      expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=' + encodeURIComponent(target.pathname + target.search));
    } finally {
      const proceed = screen.queryByRole('button', { name: '로그인 계속' });
      if (proceed) await userEvent.click(proceed);
      if (teardown) act(teardown);
      vi.unstubAllGlobals();
      container.remove();
      window.history.replaceState(null, '', originalPath);
    }
  });
});

describe('a feature 401 of an earlier sign-in (#4342)', () => {
  type SignIn = 'live' | 'over' | 'unreachable';

  /** The real assembly, session store and app host over one controlled server. Feature calls wait for `answer`. */
  async function mountLiveApp({ Screen, answerFeature = () => undefined }: { Screen?: () => ReactNode; answerFeature?: (path: string, method: string) => Response | undefined } = {}) {
    const menu = testMenu({ id: 'report', path: '/report' });
    const space = testSpace({ homeMenuId: menu.id });
    const container = document.createElement('div');
    document.body.append(container);
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', '/report');
    const server = { signIn: 'live' as SignIn, csrfToken: 'token-1', bootstraps: 0, userId: 'synthetic-first', checkHeld: false };
    let releaseCheck = () => {};
    const waiting: { path: string; resolve: (response: Response) => void }[] = [];
    const featureCalls: string[] = [];
    const actionTokens: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/features/')) {
        featureCalls.push(`${init?.method} ${path}`);
        const answer = answerFeature(path.slice('/api/features'.length), init?.method ?? 'GET');
        if (answer) return answer;
        return new Promise<Response>(resolve => { waiting.push({ path: path.slice('/api/features'.length), resolve }); });
      }
      if (path.endsWith('/platform/bootstrap')) {
        server.bootstraps += 1;
        if (server.checkHeld) await new Promise<void>(resolve => { releaseCheck = resolve; });
        if (server.signIn !== 'live') return new Response(null, { status: server.signIn === 'over' ? 401 : 503 });
        return Response.json({ session: testSession(['platform:view'], { user: { id: server.userId } }), publishedMetrics: [], defaultRangeTo: null, sessionVersion: `v-${server.userId}`, csrfToken: server.csrfToken });
      }
      if (path.endsWith('/menu-action')) actionTokens.push(new Headers(init?.headers).get('X-CSRF-Token'));
      return new Response(null, { status: server.signIn === 'live' ? 404 : 401 });
    }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const create = createRealAssembly({ ...empty, bootstrap: bootstrapHttpAdapter, where: () => ({ pathname: '/report', search: '' }) });
    let teardown: (() => void) | undefined;
    let adapter!: PlatformAdapter;
    function DraftScreen() {
      return bridge.useFeatureSession().status === 'ready' ? <input aria-label="Draft" /> : null;
    }
    await act(() => startAppHost({
      container,
      createAssembly: async input => {
        teardown = input.retireApp;
        const outcome = await create(input);
        if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
        adapter = outcome.adapter;
        return outcome;
      },
      declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
      equipmentAxes: [],
      queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
      onAssembly: assembly => bridge.setFeatureApi(assembly.featureApi ?? null),
      children: () => (Screen ? <Screen /> : <DraftScreen />),
    }));
    const cacheKey = ['protected fixture'];
    bridge.featureQueryClient.setQueryData(cacheKey, 'cached data');
    const navigate = vi.fn(() => ({ mounted: container.hasChildNodes(), cache: bridge.featureQueryClient.getQueryData(cacheKey) }));
    vi.stubGlobal('location', { ...window.location, replace: navigate });
    const draftBox = () => within(container).getByLabelText(Screen ? /^사유/ : 'Draft');
    const draft = draftBox();
    if (Screen) fireEvent.change(draft, { target: { value: 'typed' } });
    else await userEvent.type(draft, 'typed');
    return {
      draft, draftBox, releaseCheck: () => act(async () => { releaseCheck(); }),
      waitingPaths: () => waiting.map(call => call.path),
      takeWaiting(index: number) {
        const [call] = waiting.splice(index, 1);
        if (!call) throw new Error('No such call is waiting');
        return call.resolve;
      },
      server, featureCalls, actionTokens, navigate, adapter, container,
      expectDraftKept() {
        expect(draftBox()).toBe(draft);
        expect(draft).toHaveValue('typed');
      },
      rejectWaiting: () => act(async () => {
        for (const { resolve } of waiting.splice(0)) resolve(Response.json({ code: 'auth.session_invalid', message: 'Synthetic session expired' }, { status: 401 }));
      }),
      cleanUp() {
        vi.useRealTimers();
        if (teardown) act(teardown);
        bridge.setFeatureApi(null);
        bridge.featureQueryClient.clear();
        vi.unstubAllGlobals();
        container.remove();
        window.history.replaceState(null, '', originalUrl);
      },
    };
  }

  it.each([
    { call: 'read', start: () => fetchNavCounts(), sent: 'GET /api/features/nav/counts', failure: { message: 'unauthenticated' } },
    { call: 'save', start: () => apiClient('POST', '/vocs', { body: { title: 'synthetic' } }), sent: 'POST /api/features/vocs', failure: { status: 401 } },
  ])('keeps the screen when a late $call is refused after the same user signed in again', async ({ start, sent, failure }) => {
    const app = await mountLiveApp();
    try {
      const late = expect(start()).rejects.toMatchObject(failure);
      app.server.csrfToken = 'token-2'; // the same user signed in again in another tab
      await app.rejectWaiting();
      await late;

      expect(app.navigate).not.toHaveBeenCalled();
      app.expectDraftKept();
      expect(app.server.bootstraps).toBe(2);
      expect(app.featureCalls).toEqual([sent]); // never resent
      await act(async () => { await app.adapter.menuAction!({ action: 'test.write', idempotencyKey: 'key', params: {}, context: {} } as never); });
      expect(app.actionTokens).toEqual(['token-2']);
    } finally {
      app.cleanUp();
    }
  });

  it('goes to login once, with the app already down, when the session is over and several calls are refused together', async () => {
    const app = await mountLiveApp();
    try {
      const refused = Promise.allSettled([fetchNavCounts(), apiClient('POST', '/vocs', { body: {} })]);
      app.server.signIn = 'over';
      app.server.checkHeld = true;
      await app.rejectWaiting();
      // Each source settled with its own refusal while the one check they share is still unanswered.
      expect((await refused).map(result => result.status === 'rejected' && result.reason)).toEqual([expect.objectContaining({ message: 'unauthenticated' }), expect.objectContaining({ status: 401 })]);
      await act(async () => { await expect(app.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never)).resolves.toMatchObject({ message: 'session_expired' }); });
      expect(app.server.bootstraps).toBe(2);
      expect(app.navigate).not.toHaveBeenCalled();
      app.expectDraftKept();

      await app.releaseCheck();
      expect((await refused).map(result => result.status)).toEqual(['rejected', 'rejected']);

      expect(app.navigate).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=%2Freport');
      expect(app.navigate).toHaveReturnedWith({ mounted: false, cache: undefined });
    } finally {
      app.cleanUp();
    }
  });

  describe('permission request history while the session is checked', () => {
    const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const SYSTEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const AT = '2026-10-20T00:00:00.000Z';
    const HistoryScreen = () => (
      <bridge.FeatureBridge><PermissionRequestsScreen tabs={{ active: 'history', onChange: () => undefined }} /></bridge.FeatureBridge>
    );

    /** The server answers each read for whoever the cookie names NOW. The withdrawal and the system names wait for the test. */
    async function mountHistory() {
      const cookie = { userId: 'synthetic-first', request: 'first request' };
      const system = () => Response.json({ items: [{ id: SYSTEM_ID, slug: 'system', name: `System of ${cookie.userId}`, description: null, archived_at: null, external_key: null, created_at: AT, updated_at: AT }], total: 1 });
      const app = await mountLiveApp({
        Screen: HistoryScreen,
        answerFeature: (path, method) => {
          if (path.startsWith('/permission-requests/mine')) {
            return Response.json({ requests: [{ id: REQUEST_ID, requested_capability: 'voc.read', requested_managed_system_id: SYSTEM_ID, reason: `${cookie.userId}: ${cookie.request}`, requested_object_type: null, requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null, revision: 3, requested_expiration: null, updated_at: AT, return_route_intent: null, status: 'pending', created_at: AT }] });
          }
          if (path.endsWith('/cancel') || path.startsWith('/managed-systems')) return undefined;
          return method === 'GET' ? Response.json({ items: [] }) : undefined;
        },
      });
      const view = within(app.container);
      await view.findByText('synthetic-first: first request');
      const lateReads = app.waitingPaths().map(() => app.takeWaiting(0));
      fireEvent.click(view.getByRole('button', { name: /^요청 철회/ }));
      await act(async () => { fireEvent.click(view.getByRole('button', { name: '철회' })); });
      app.server.checkHeld = true;
      const refuse = app.takeWaiting(0);
      return {
        app, view, cookie,
        /** The withdrawal is refused, then the reads sent before the refusal are answered for the cookie's present owner. */
        async refuseWithdrawal() {
          await act(async () => { refuse(Response.json({ code: 'auth.session_invalid', message: 'Synthetic session expired' }, { status: 401 })); });
          await act(async () => { for (const answer of lateReads) answer(system()); });
          // The query library renders a result from a timer: give a wrongly delivered answer the time to show.
          await act(async () => {
            if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(20);
            else await new Promise(resolve => { setTimeout(resolve, 20); });
          });
        },
        answerSystems: () => act(async () => { while (app.waitingPaths().length > 0) app.takeWaiting(0)(system()); }),
      };
    }

    it.each([
      { result: 'the same account', userId: 'synthetic-first', signIn: 'live' },
      { result: 'another account', userId: 'synthetic-second', signIn: 'live' },
      { result: 'no answer', userId: 'synthetic-first', signIn: 'unreachable' },
    ] as const)('sends and shows nothing until the check answers, then follows $result', async ({ userId, signIn }) => {
      const { app, view, cookie, refuseWithdrawal, answerSystems } = await mountHistory();
      try {
        Object.assign(cookie, { userId, request: 'later request' });
        app.server.userId = userId;
        app.server.csrfToken = 'token-2';
        app.server.signIn = signIn;
        const sent = app.featureCalls.length;
        if (signIn === 'unreachable') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        await refuseWithdrawal();

        expect(app.server.bootstraps).toBe(2);
        expect(app.featureCalls).toHaveLength(sent);
        expect(view.getByText('synthetic-first: first request')).toBeInTheDocument();
        expect(app.container).not.toHaveTextContent('synthetic-second');
        expect(app.container).not.toHaveTextContent(/System of/);
        app.expectDraftKept();

        app.server.checkHeld = false;
        await app.releaseCheck();
        if (signIn === 'unreachable') {
          expect(app.featureCalls).toHaveLength(sent);
          app.expectDraftKept();
          expect(view.getByText('요청을 불러오지 못했습니다.')).toBeInTheDocument();
          app.server.signIn = 'live';
          await act(() => vi.advanceTimersByTimeAsync(5_000));
          // The system names come back by the query's own retry; the list has none and waits for the reader.
          await act(() => vi.advanceTimersByTimeAsync(5_000));
          vi.useRealTimers();
          await act(async () => { fireEvent.click(view.getByRole('button', { name: '다시 확인' })); });
        }
        expect(await view.findByText(`${userId}: later request`)).toBeInTheDocument();
        await waitFor(() => expect(app.waitingPaths()).not.toHaveLength(0));
        await answerSystems();
        expect(await view.findByText(new RegExp(`System of ${userId}`))).toBeInTheDocument();
        expect(app.featureCalls.filter(call => call.startsWith('POST'))).toHaveLength(1);
        expect(app.navigate).not.toHaveBeenCalled();

        if (userId === 'synthetic-first') {
          app.expectDraftKept();
          fireEvent.click(await view.findByRole('button', { name: /^요청 철회/ }));
          await act(async () => { fireEvent.click(view.getByRole('button', { name: '철회' })); });
          expect(app.featureCalls.filter(call => call.startsWith('POST'))).toHaveLength(2);
        } else {
          expect(app.draft).not.toBeInTheDocument();
          expect(app.draftBox()).toHaveValue('');
          expect(app.container).not.toHaveTextContent('synthetic-first');
        }
      } finally {
        app.cleanUp();
      }
    });
  });

  it('waits for a later check to confirm the loss when the first one gets no answer', async () => {
    const app = await mountLiveApp();
    try {
      const refused = Promise.allSettled([fetchNavCounts()]);
      app.server.signIn = 'unreachable';
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      await app.rejectWaiting();
      await refused;
      expect(app.navigate).not.toHaveBeenCalled();
      app.expectDraftKept();

      app.server.signIn = 'over';
      await act(() => vi.advanceTimersByTimeAsync(4_999));
      expect(app.navigate).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(app.navigate).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=%2Freport');
    } finally {
      app.cleanUp();
    }
  });
});
