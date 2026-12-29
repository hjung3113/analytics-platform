import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAppHost } from '@ap/app-host';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { addressStateId } from '@ap/contracts';
import type { AddressStateStore, PlatformAdapter, SavedViewStore, ShareSnapshotStore } from '@ap/contracts';
import { bootstrapHttpAdapter, type BootstrapResult, type HttpAdapterOptions } from '@ap/http-adapter';
import * as bridge from '@ap/feature-bridge';
import { PermissionRequestsScreen } from '@/features/home/permission-requests/PermissionRequestsScreen';
import { useSurveyBuilderController } from '@/features/surveys/components/builder/hooks/useSurveyBuilderController';
import type { Survey } from '@/features/surveys/types';
import { useTriageCommand } from '@/features/voc/hooks/useTriageCommand';
import { useTriageOwnWrites } from '@/features/voc/hooks/useTriageOwnWrites';
import { useVocCreateMutation } from '@/features/voc/hooks/useVocCreateMutation';
import { apiClient } from '@/lib/api/client';
import { fetchNavCounts } from '@/lib/api/nav';
import { registerSessionDraft } from '@/lib/session-draft/registry';
import { createRealAssembly, loginHref } from '../http-assembly';
import { LOGIN_RETURN_KEY } from '../login-return';
import { savedLoginHref } from './login-attempt';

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
        expect(replace).toHaveBeenCalledExactlyOnceWith(savedLoginHref(route));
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
      expect(atNavigation).toHaveBeenCalledExactlyOnceWith(savedLoginHref(route));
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
      expect(replace).toHaveBeenCalledExactlyOnceWith(savedLoginHref(route));
      app.unmount();
      vi.unstubAllGlobals();

      window.history.replaceState(null, '', route);
      const freshLogin = await assemblyFor({ kind: 'login' }, { where: () => window.location }).create();
      expect(freshLogin).toEqual({ redirect: '/auth/login?return_to=' + encodeURIComponent(route) });
      await create();
      expect(window.location.pathname + window.location.search).toBe(route);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
      sessionStorage.removeItem(LOGIN_RETURN_KEY);
      window.history.replaceState(null, '', '/');
    }
  });

  // A short address without a query is written with one only when the window opens over it, so the login must carry the spelling the entry showed.
  it.each<[string, { window: boolean; pasted?: string; same: boolean }]>([
    ['the tab that was active, under the open window', { window: true, same: true }],
    ['the tab that was active, without the window', { window: false, same: true }],
    ['another tab, for a pasted link with other conditions', { window: true, pasted: '/mars/report?v=1&filter=ETCH', same: false }],
  ])('returns over a short address without a query to %s', async (_name, { window: opened, pasted, same }) => {
    const route = '/mars/report';
    const session = testSession(['platform:view'], { user: { id: 'u1' } });
    const adapter = testAdapter({ session: () => session });
    const put = vi.fn<AddressStateStore['put']>(() => new Promise(() => {}));
    const { create, seen } = assemblyFor({ ...ready, adapter, addressStates: { ...addressStates, put } }, { ...empty, where: () => window.location });
    let platform!: ReturnType<typeof useHostPlatform>;
    let tabs!: ReturnType<typeof useMainTab>;
    const Probe = () => { platform = useHostPlatform(); tabs = useMainTab(); return null; };
    const mount = async () => {
      const outcome = await create();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      return render(<I18nProvider><PlatformProvider registry={registry} adapter={outcome.adapter} addressMode={outcome.addressMode} addressStates={outcome.addressStates} mainTabs><Probe /></PlatformProvider></I18nProvider>);
    };
    const here = () => window.location.pathname + window.location.search;
    try {
      window.history.replaceState(null, '', route);
      const app = await mount();
      act(() => { tabs.setSeveral(true); });
      if (opened) act(() => { platform.setSettingsOpen(true); });
      expect([here().startsWith(route + '?s='), platform.settingsOpen]).toEqual([opened, opened]);
      const { tab } = tabs;

      const replace = vi.fn<(href: string) => void>();
      vi.stubGlobal('location', { ...window.location, replace });
      await act(async () => { seen[0]!.onSessionLost!(); });
      const login = replace.mock.calls[0]![0];
      app.unmount();
      vi.unstubAllGlobals();

      if (pasted) sessionStorage.removeItem(LOGIN_RETURN_KEY);
      window.history.replaceState(null, '', pasted ?? new URL(login, window.location.origin).searchParams.get('return_to'));
      await mount();
      expect([tabs.tab === tab, platform.settingsOpen]).toEqual([same, opened && !pasted]);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
      sessionStorage.clear();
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
      const login = blocked ? '/auth/login?return_to=' + encodeURIComponent(route) : savedLoginHref(route);
      await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(login));
      app.unmount();
      vi.unstubAllGlobals();

      window.history.replaceState(null, '', new URL(login, window.location.origin).searchParams.get('return_to'));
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
            await expect(requestSpaceSystems()).rejects.toMatchObject({ status: 401 });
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
  const refusal = () => Response.json({ code: 'auth.session_invalid', message: 'Synthetic session expired' }, { status: 401 });

  /**
   * The real assembly, session store and app host over one controlled server. `server.userId` is whom the cookie names. Like the server's
   * guard, a feature call that names another account is refused; a call `answerFeature` does not answer waits for the test.
   */
  async function mountLiveApp({ Screen, draftLabel = 'Draft', userId = 'synthetic-first', atEnd, answerFeature = () => undefined }: { Screen?: () => ReactNode; draftLabel?: string | RegExp; userId?: string; /** Runs in the call that reports the confirmed end, ahead of the host's own handling. */ atEnd?: () => void; answerFeature?: (path: string, method: string, userId: string) => Response | undefined } = {}) {
    const menu = testMenu({ id: 'report', path: '/report' });
    const space = testSpace({ homeMenuId: menu.id });
    const container = document.createElement('div');
    document.body.append(container);
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', '/report');
    const server = { signIn: 'live' as SignIn, csrfToken: 'token-1', bootstraps: 0, userId, checkHeld: false, onCheck: () => {} };
    let releaseCheck = () => {};
    const waiting: ((response: Response) => void)[] = [];
    const featureCalls: string[] = [];
    const featureActors = new Set<string | null>();
    const actionTokens: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/features/')) {
        featureCalls.push(`${init?.method} ${path}`);
        const actor = new Headers(init?.headers).get('X-AP-Session-Actor');
        featureActors.add(actor);
        if (actor !== null && actor !== server.userId) return refusal();
        const answer = answerFeature(path.slice('/api/features'.length), init?.method ?? 'GET', server.userId);
        if (answer) return answer;
        return new Promise<Response>(resolve => { waiting.push(resolve); });
      }
      if (path.endsWith('/platform/bootstrap')) {
        server.bootstraps += 1;
        // The answer belongs to the cookie the request came with, however late it arrives.
        const answer = server.signIn === 'live'
          ? Response.json({ session: testSession(['platform:view'], { user: { id: server.userId } }), publishedMetrics: [], defaultRangeTo: null, sessionVersion: `v-${server.userId}`, csrfToken: server.csrfToken })
          : new Response(null, { status: server.signIn === 'over' ? 401 : 503 });
        server.onCheck();
        if (server.checkHeld) await new Promise<void>(resolve => { releaseCheck = resolve; });
        return answer;
      }
      if (path.endsWith('/menu-action')) actionTokens.push(new Headers(init?.headers).get('X-CSRF-Token'));
      return new Response(null, { status: server.signIn === 'live' ? 404 : 401 });
    }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const reload = vi.fn(() => ({ mounted: container.hasChildNodes(), cache: bridge.featureQueryClient.getQueryData(cacheKey) }));
    const bootstrap = (options: HttpAdapterOptions) => bootstrapHttpAdapter({ ...options, onSessionLost: details => { atEnd?.(); options.onSessionLost?.(details); } });
    const create = createRealAssembly({ ...empty, bootstrap, where: () => ({ pathname: '/report', search: '' }), reload });
    let teardown: (() => void) | undefined;
    let adapter!: PlatformAdapter;
    let assembled!: { featureApi?: bridge.FeatureApi; spaceSystems?: (signal: AbortSignal, identity: readonly unknown[]) => Promise<unknown> };
    const cacheKey = ['protected fixture'];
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
        assembled = outcome;
        return outcome;
      },
      declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
      equipmentAxes: [],
      queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
      onAssembly: assembly => bridge.setFeatureApi(assembly.featureApi ?? null),
      children: () => (Screen ? <Screen /> : <DraftScreen />),
    }));
    bridge.featureQueryClient.setQueryData(cacheKey, 'cached data');
    const navigate = vi.fn(() => ({ mounted: container.hasChildNodes(), cache: bridge.featureQueryClient.getQueryData(cacheKey) }));
    vi.stubGlobal('location', { ...window.location, replace: navigate });
    const draftBox = () => within(container).getByLabelText(draftLabel);
    const draft = draftBox();
    fireEvent.change(draft, { target: { value: 'typed' } });
    return {
      draft, draftBox, releaseCheck: () => act(async () => { releaseCheck(); }),
      server, featureCalls, featureActors, actionTokens, navigate, reload, adapter, container,
      expectDraftKept() {
        expect(draftBox()).toBe(draft);
        expect(draft).toHaveValue('typed');
      },
      rejectWaiting: () => act(async () => {
        for (const resolve of waiting.splice(0)) resolve(refusal());
      }),
      answerWaiting: (body: unknown) => act(async () => {
        for (const resolve of waiting.splice(0)) resolve(Response.json(body));
      }),
      /** Another tab signed in as another account; this page's own check then finds it. */
      changeAccount: () => act(async () => {
        server.userId = 'synthetic-second';
        (assembled.featureApi!).onSessionLost();
        await new Promise(resolve => { setTimeout(resolve, 0); });
      }),
      featureApi: assembled.featureApi!,
      spaceSystems: assembled.spaceSystems!,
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
      // The feature refusals alone opened one check, and it is still unanswered.
      expect(app.server.bootstraps).toBe(2);
      expect(app.navigate).not.toHaveBeenCalled();
      expect((await refused).map(result => result.status === 'rejected' && result.reason)).toEqual([expect.objectContaining({ message: 'unauthenticated' }), expect.objectContaining({ status: 401 })]);
      await act(async () => { await expect(app.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never)).resolves.toMatchObject({ message: 'session_expired' }); });
      expect(app.server.bootstraps).toBe(2);
      expect(app.navigate).not.toHaveBeenCalled();
      app.expectDraftKept();

      await app.releaseCheck();
      expect(app.navigate).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=%2Freport');
      expect(app.navigate).toHaveReturnedWith({ mounted: false, cache: undefined });
    } finally {
      app.cleanUp();
    }
  });

  const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });

  describe('requests between the confirmed end and the teardown', () => {
    it.each(['login needed', 'upload-interrupted'] as const)('sends no feature request queued before the app is down (%s)', async reason => {
      const mountedAtSend: boolean[] = [];
      let late: Promise<PromiseSettledResult<unknown>[]> | undefined;
      const app = await mountLiveApp({
        atEnd: () => queueMicrotask(() => {
          mountedAtSend.push(app.container.hasChildNodes());
          late = Promise.allSettled([
            apiClient('PATCH', '/surveys/synthetic', { body: {} }),
            bridge.fetchSpaceLinks(app.featureApi, undefined, [app.adapter, 0, 'synthetic-first']),
            bridge.fetchAllManagedSystems(app.featureApi),
          ]);
        }),
      });
      try {
        if (reason === 'upload-interrupted') {
          // An upload still in flight when the end is confirmed.
          vi.stubGlobal('XMLHttpRequest', class { upload = {}; open() {} setRequestHeader() {} send() {} abort() {} });
          void app.adapter.uploadFile!({ file: new Blob(['x']), name: 'a.txt', idempotencyKey: 'key' } as never);
        }
        app.server.signIn = 'over';
        app.server.checkHeld = true;
        await act(async () => { app.featureApi.onSessionLost(); });
        expect(late).toBeUndefined();
        await app.releaseCheck();

        expect(mountedAtSend).toEqual([true]);
        expect(app.container).toBeEmptyDOMElement();
        expect(app.featureCalls).toEqual([]);
        expect((await late!).map(result => result.status === 'rejected' && result.reason)).toEqual([
          expect.objectContaining({ status: 401, code: 'auth.session_invalid' }), expect.objectContaining({ status: 401 }), expect.objectContaining({ status: 401 }),
        ]);
        if (reason === 'upload-interrupted') await act(async () => { screen.getByRole('button', { name: '로그인 계속' }).click(); });
        expect(app.navigate).toHaveBeenCalledExactlyOnceWith('/auth/login?return_to=%2Freport');
      } finally {
        app.cleanUp();
      }
    });

    it.each(['login needed', 'account-changed'] as const)('sends no space-links request during or after the end when no feature screen was mounted (%s)', async reason => {
      const asked: Promise<unknown>[] = [];
      const ask = () => { asked.push(app.spaceSystems(new AbortController().signal, [app.adapter, 0, 'synthetic-first']).catch((error: unknown) => error)); };
      const TeardownProbe = () => {
        useLayoutEffect(() => () => { if (ended) ask(); }, []);
        return <input aria-label="Draft" />;
      };
      let ended = false;
      const app = await mountLiveApp({ Screen: TeardownProbe, atEnd: () => { ended = true; ask(); queueMicrotask(ask); } });
      try {
        ask();
        expect(app.featureCalls).toEqual(['GET /api/features/managed-systems/space-links']);
        app.server.userId = 'synthetic-second';
        if (reason === 'login needed') app.server.signIn = 'over';
        await act(async () => { app.featureApi.onSessionLost(); });
        await settle();
        ask();

        expect(app.container).toBeEmptyDOMElement();
        expect(asked).toHaveLength(5); // before; at the end, in a microtask, in the unmount; afterwards
        expect(app.featureCalls).toHaveLength(1);
        expect(await Promise.all(asked.slice(1))).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ status: 401 })));
        expect(reason === 'login needed' ? app.navigate : app.reload).toHaveBeenCalledOnce();
      } finally {
        app.cleanUp();
      }
    });
  });

  describe('permission request history after a refused withdrawal', () => {
    const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const SYSTEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const AT = '2026-10-20T00:00:00.000Z';
    const WITHDRAWN = { id: REQUEST_ID, status: 'cancelled', revision: 4, updated_at: AT };
    const HistoryScreen = () => (
      <bridge.FeatureBridge><PermissionRequestsScreen tabs={{ active: 'history', onChange: () => undefined }} /></bridge.FeatureBridge>
    );

    /** The withdrawal waits for the test. Every other call is answered for the account of the cookie it came with. */
    async function mountHistory(onSave: () => Response | undefined = () => undefined) {
      let status = 'pending';
      const app = await mountLiveApp({
        Screen: HistoryScreen,
        draftLabel: /^사유/,
        answerFeature: (path, method, userId) => {
          if (method !== 'GET') {
            const saved = onSave();
            if (saved) status = 'cancelled';
            return saved;
          }
          if (path.startsWith('/permission-requests/mine')) {
            return Response.json({ requests: [{ id: REQUEST_ID, requested_capability: 'voc.read', requested_managed_system_id: SYSTEM_ID, reason: `Request of ${userId}`, requested_object_type: null, requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null, revision: 3, requested_expiration: null, updated_at: AT, return_route_intent: null, status, created_at: AT }] });
          }
          if (path.startsWith('/managed-systems')) {
            return Response.json({ items: [{ id: SYSTEM_ID, slug: 'system', name: `System of ${userId}`, description: null, archived_at: null, external_key: null, created_at: AT, updated_at: AT }], total: 1 });
          }
          return Response.json({ items: [] });
        },
      });
      const view = within(app.container);
      const withdraw = async () => {
        fireEvent.click(await view.findByRole('button', { name: /^요청 철회/ }));
        await act(async () => { fireEvent.click(view.getByRole('button', { name: '철회' })); });
      };
      await view.findByText('Request of synthetic-first');
      await withdraw();
      return { app, view, withdraw, saves: () => app.featureCalls.filter(call => call.startsWith('POST')).length };
    }

    // The check is answered for the first account; then the cookie belongs to another one before the list is read again.
    it.each([
      { arrival: 'after the check was answered', checkHeld: false },
      { arrival: 'while the check is still open', checkHeld: true },
    ])('shows nothing of another account when the refresh is refused $arrival, then opens the page again for that account', async ({ checkHeld }) => {
      const { app, view, saves } = await mountHistory();
      try {
        app.server.checkHeld = checkHeld;
        app.server.onCheck = () => { app.server.userId = 'synthetic-second'; };
        const shown: string[] = [];
        const observer = new MutationObserver(() => { shown.push(app.container.textContent ?? ''); });
        observer.observe(app.container, { childList: true, characterData: true, subtree: true });
        await app.rejectWaiting();
        await settle();

        if (checkHeld) {
          // The refresh joined the open check, whose answer still names the first account; the next refusal asks again.
          app.server.checkHeld = false;
          await app.releaseCheck();
          await settle();
          expect(app.server.bootstraps).toBe(2);
          app.expectDraftKept();
          expect(app.container).not.toHaveTextContent('synthetic-second');
          await act(async () => { fireEvent.click(view.getByRole('button', { name: '다시 확인' })); });
        }
        await waitFor(() => expect(app.reload).toHaveBeenCalledOnce());
        await settle();
        observer.disconnect();

        expect(shown.filter(text => text.includes('synthetic-second'))).toEqual([]);
        expect(app.reload).toHaveReturnedWith({ mounted: false, cache: undefined });
        expect(app.reload).toHaveBeenCalledOnce();
        expect(app.server.bootstraps).toBe(3);
        expect(app.adapter.session().user.id).toBe('synthetic-first');
        expect(app.draft).not.toBeInTheDocument();
        expect([...app.featureActors]).toEqual(['synthetic-first']);
        expect(saves()).toBe(1);
        expect(app.navigate).not.toHaveBeenCalled();
      } finally {
        app.cleanUp();
      }
    });

    it('reads the list again and accepts a new save when the same person signed in again', async () => {
      let attempts = 0;
      // The first withdrawal waits for the test; the second one is accepted.
      const { app, view, withdraw, saves } = await mountHistory(() => (++attempts === 1 ? undefined : Response.json(WITHDRAWN)));
      try {
        const reads = () => app.featureCalls.filter(call => call.startsWith('GET /api/features/permission-requests/mine')).length;
        const before = reads();
        app.server.csrfToken = 'token-2';
        await app.rejectWaiting();
        await settle();

        expect(view.getByText('Request of synthetic-first')).toBeInTheDocument();
        expect(reads()).toBe(before + 1);
        expect(saves()).toBe(1);
        await withdraw();
        expect(saves()).toBe(2);
        expect(await view.findByText('철회')).toBeInTheDocument();
        expect(view.queryByRole('button', { name: /^요청 철회/ })).not.toBeInTheDocument();
        app.expectDraftKept();
        expect(app.navigate).not.toHaveBeenCalled();
      } finally {
        app.cleanUp();
      }
    });
  });

  it('refuses a VOC submitted after the cookie moved to another account, creates nothing and does not send it again', async () => {
    const created: string[] = [];
    const errors: unknown[] = [];
    function SubmitScreen() {
      const { mutate } = useVocCreateMutation({ idempotencyKey: 'synthetic-key', onError: error => { errors.push(error); } });
      return <><input aria-label="Draft" /><button type="button" onClick={() => mutate({ title: 'synthetic' } as never)}>Submit</button></>;
    }
    const app = await mountLiveApp({
      Screen: () => <bridge.FeatureBridge><SubmitScreen /></bridge.FeatureBridge>,
      answerFeature: (path, method, userId) => {
        if (method !== 'POST' || path !== '/vocs') return undefined;
        created.push(userId);
        return Response.json({ id: 'v', display_id: 'VOC-1' }, { status: 201 });
      },
    });
    try {
      const late = expect(fetchNavCounts()).rejects.toMatchObject({ message: 'unauthenticated' });
      app.server.onCheck = () => { app.server.userId = 'synthetic-second'; };
      await app.rejectWaiting();
      await late;
      expect(app.adapter.session().user.id).toBe('synthetic-first'); // the check was answered before the cookie changed
      app.expectDraftKept();

      await act(async () => { fireEvent.click(within(app.container).getByRole('button', { name: 'Submit' })); });
      await waitFor(() => expect(app.reload).toHaveBeenCalledOnce());
      await settle();

      expect(created).toEqual([]);
      expect(errors).toEqual([expect.objectContaining({ status: 401 })]);
      expect(app.featureCalls.filter(call => call.startsWith('POST'))).toEqual(['POST /api/features/vocs']);
      expect(app.container).toBeEmptyDOMElement();
      expect(app.reload).toHaveBeenCalledOnce();
      expect(app.navigate).not.toHaveBeenCalled();
    } finally {
      app.cleanUp();
    }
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

  describe('the account of the cookie changed under an open page', () => {
    const SURVEY = {
      id: '11111111-1111-4111-8111-111111111111', workspace_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_id: 'SRV-1', type: 'discovery', status: 'draft', title: 'Saved title', description: null,
      primary_managed_system_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', analytics_area_id: null, operator_actor_id: null, responses_identity_protected: true, created_by: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      opened_at: null, closed_at: null, created_at: '2026-10-20T00:00:00.000Z', updated_at: '2026-10-20T00:00:00.000Z',
      questions: [],
    } as unknown as Survey;

    function SurveyScreen() {
      const builder = useSurveyBuilderController({
        sharedRead: { state: 'known', value: SURVEY },
        canManage: true,
        onBack: () => undefined,
      });
      return (
        <>
          <input aria-label="Draft" value={builder.title} onChange={event => builder.onTitleChange(event.target.value)} />
          <button type="button" onClick={() => builder.add('text')}>Add</button>
          <button type="button" onClick={() => { if (builder.selected) builder.patch({ ...builder.selected, prompt: 'Synthetic question' }); }}>Prompt</button>
          <button type="button" onClick={() => { void builder.save(); }}>Save</button>
        </>
      );
    }

    const VOC_ID = '22222222-2222-4222-8222-222222222222';
    function TriageScreen() {
      const ownWrites = useTriageOwnWrites();
      const command = useTriageCommand({ ownWrites, voc: { id: VOC_ID, triage_state: 'untriaged', severity: null, owner_user_id: null, owner_team_id: null, analytics_area_id: null, updated_at: 'rev-1' } as never });
      return (
        <>
          <input aria-label="Draft" />
          <button type="button" onClick={() => { command.commit({ kind: 'confirm', vocId: VOC_ID, ifMatch: 'rev-1', severity: 'low', ownerUserId: null, ownerTeamId: null, analyticsAreaId: null }); }}>Confirm</button>
          <button type="button" onClick={() => command.undoLast()}>Undo</button>
        </>
      );
    }

    // Answer the first write after the account changes and verify that the screen sends no follow-up request.
    it.each([
      {
        sequence: 'survey save',
        Screen: SurveyScreen,
        press: ['Add', 'Prompt', 'Save'],
        first: `PUT /api/features/surveys/${SURVEY.id}/draft`,
        answer: { ...SURVEY, updated_at: '2026-10-20T00:00:00.001Z', outcome_task_link: null },
      },
      { sequence: 'triage undo', Screen: TriageScreen, press: ['Confirm', 'Undo'], first: `PATCH /api/features/vocs/${VOC_ID}`, answer: { id: VOC_ID, triage_state: 'triaged', updated_at: 'rev-2' } },
    ])('ends a $sequence at the request already sent and opens the page again once', async ({ Screen, press, first, answer }) => {
      const app = await mountLiveApp({
        Screen: () => <bridge.FeatureBridge><Screen /></bridge.FeatureBridge>,
        answerFeature: (_path, method, userId) => (userId === 'synthetic-second' && method !== 'GET' ? Response.json({ id: 'created' }) : undefined),
      });
      try {
        for (const name of press) await act(async () => { fireEvent.click(within(app.container).getByRole('button', { name })); });
        expect(app.featureCalls).toEqual([first]);
        await app.changeAccount();
        await app.answerWaiting(answer);
        await settle();

        expect(app.featureCalls).toEqual([first]);
        expect([...app.featureActors]).toEqual(['synthetic-first']);
        expect(app.reload).toHaveBeenCalledOnce();
        expect(app.reload).toHaveReturnedWith({ mounted: false, cache: undefined });
        expect(app.navigate).not.toHaveBeenCalled();
        expect(app.adapter.session().user.id).toBe('synthetic-first');
      } finally {
        app.cleanUp();
      }
    });

    it('asks for the reload once however often the other account is answered', async () => {
      const app = await mountLiveApp();
      try {
        const refused = Promise.allSettled([fetchNavCounts(), apiClient('POST', '/vocs', { body: {} })]);
        app.server.userId = 'synthetic-second';
        await app.rejectWaiting();
        await refused;
        await app.changeAccount();
        await app.changeAccount();
        expect(app.reload).toHaveBeenCalledOnce();
        expect(app.server.bootstraps).toBe(2);
        expect(app.navigate).not.toHaveBeenCalled();
      } finally {
        app.cleanUp();
      }
    });

    it('does not reload the new document, whose first session is that account, when it checks again', async () => {
      const app = await mountLiveApp({ userId: 'synthetic-second' });
      try {
        await app.changeAccount();
        await app.changeAccount();
        expect(app.server.bootstraps).toBe(3);
        expect(app.reload).not.toHaveBeenCalled();
        expect(app.navigate).not.toHaveBeenCalled();
        app.expectDraftKept();
      } finally {
        app.cleanUp();
      }
    });

    it('sends nothing of the old account through either transport once the other one was found', async () => {
      const app = await mountLiveApp();
      try {
        const spaceLinks = () => bridge.fetchSpaceLinks(app.featureApi, undefined, [app.adapter, 0, 'synthetic-first']);
        const late = () => Promise.allSettled([
          apiClient('POST', '/vocs', { body: {} }), fetchNavCounts(), spaceLinks(), bridge.fetchAllManagedSystems(app.featureApi),
          app.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never),
        ]);
        let atReload: ReturnType<typeof late> | undefined;
        app.reload.mockImplementation(() => { atReload = late(); return { mounted: false, cache: undefined }; });
        const sent = () => vi.mocked(fetch).mock.calls.map(([input]) => String(input)).filter(path => !path.endsWith('/platform/bootstrap'));
        const before = sent().length;
        await app.changeAccount();
        for (const results of [await atReload!, await late()]) {
          expect(results.map(result => (result.status === 'rejected' ? result.reason : result.value))).toEqual([
            expect.objectContaining({ status: 401, code: 'auth.session_invalid' }), expect.objectContaining({ message: 'unauthenticated' }),
            expect.objectContaining({ status: 401 }), expect.objectContaining({ status: 401 }), expect.objectContaining({ message: 'session_expired' }),
          ]);
        }
        expect(sent()).toHaveLength(before);
        expect(app.reload).toHaveBeenCalledOnce();
      } finally {
        app.cleanUp();
      }
    });

    it('leaves the old account’s form drafts unread to the next one', async () => {
      const read = vi.fn(() => ({ title: 'typed by the first account' }));
      const DraftForm = () => {
        useLayoutEffect(() => registerSessionDraft('voc-compose', read), []);
        return bridge.useFeatureSession().status === 'ready' ? <input aria-label="Draft" /> : null;
      };
      vi.stubGlobal('sessionStorage', memoryStorage());
      const storage = sessionStorage;
      const drafts = () => Object.keys(storage).concat(Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '')).filter(key => key.startsWith('draft:'));
      const app = await mountLiveApp({ Screen: DraftForm });
      try {
        await app.changeAccount();
        expect(read).toHaveBeenCalledOnce();
        expect(storage.getItem(LOGIN_RETURN_KEY)).toBeNull();
      } finally {
        app.cleanUp();
      }
      vi.stubGlobal('sessionStorage', storage);
      const next = await mountLiveApp({ userId: 'synthetic-second' });
      try {
        expect(drafts()).toEqual([]);
        expect(next.draftBox()).toHaveValue('typed');
      } finally {
        next.cleanUp();
      }
    });
  });
});

describe('another account signed in from another tab (#4342)', () => {
  it('reloads each open tab once: one from its next refused request, one from its own poll', async () => {
    vi.useFakeTimers();
    let userId = 'synthetic-first';
    const tab = async () => {
      const reload = vi.fn();
      const fetchTab = vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (path.endsWith('/platform/bootstrap')) return Response.json({ session: testSession(['platform:view'], { user: { id: userId } }), publishedMetrics: [], defaultRangeTo: null, sessionVersion: `v-${userId}`, csrfToken: `token-${userId}` });
        if (path.endsWith('/session-state')) return Response.json({ sessionVersion: `v-${userId}` });
        return new Response(null, { status: userId === 'synthetic-first' ? 404 : 401 });
      });
      const outcome = await createRealAssembly({ ...empty, bootstrap: options => bootstrapHttpAdapter({ ...options, fetch: fetchTab as typeof fetch }), where: () => where, reload })();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      const changed = vi.fn();
      outcome.adapter.subscribe(changed);
      return { adapter: outcome.adapter, reload, changed };
    };
    try {
      const [first, second] = [await tab(), await tab()];
      userId = 'synthetic-second';
      await first.adapter.menuQuery({ endpoint: 'test.read', context: {}, params: {} } as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(first.reload).toHaveBeenCalledOnce();
      expect(second.reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(second.reload).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(900_000);
      for (const { reload, changed, adapter: own } of [first, second]) {
        expect(reload).toHaveBeenCalledOnce();
        expect(changed).not.toHaveBeenCalled();
        expect(own.session().user.id).toBe('synthetic-first');
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the address after the account changed (#4342)', () => {
  const menu = testMenu({ id: 'report', path: '/report', pageKeys: ['filter'] });
  const space = testSpace({ homeMenuId: menu.id });
  const registry = createRegistry({ menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] });

  // `published`: an adapter that swaps the user in place, which the Kernel supports. The reload must leave the next account at the same place.
  const Arrival = () => {
    const { url } = useHostPlatform();
    return <output>{url}</output>;
  };
  it.each(['published', 'reloaded'] as const)('keeps the short address and asks the server for it as the new account (%s)', async change => {
    const route = '/mars/report';
    const logical = route + '?v=1&filter=PHOTO';
    const id = addressStateId(logical);
    const ownKey = 'platform:address-state:v1:' + JSON.stringify([window.location.origin + '/', 'engineer']) + ':' + id;
    const put = vi.fn<AddressStateStore['put']>(() => new Promise(() => {}));
    let session = testSession(['platform:view'], { user: { id: 'engineer' } });
    const listeners = new Set<() => void>();
    const live = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    const reload = vi.fn();
    const { create, seen } = assemblyFor({ ...ready, adapter: live, addressStates: { ...addressStates, put } }, { ...empty, where: () => window.location, reload });
    try {
      const outcome = await create();
      if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
      window.history.replaceState(null, '', logical);
      const mount = () => render(<I18nProvider><PlatformProvider registry={registry} adapter={outcome.adapter} addressMode={outcome.addressMode} addressStates={outcome.addressStates}><Arrival /></PlatformProvider></I18nProvider>);
      const app = mount();
      await waitFor(() => expect(put).toHaveBeenCalledOnce());
      expect(window.location.search).toBe('?s=' + id);
      expect(screen.getByRole('status')).toHaveTextContent(logical);
      const history = window.history.length;

      const next = testSession(['platform:view'], { user: { id: 'admin' } });
      if (change === 'published') act(() => { session = next; for (const listener of listeners) listener(); });
      else {
        await act(async () => { seen[0]!.onSessionLost!({ reason: 'account-changed' }); });
        expect(reload).toHaveBeenCalledOnce();
        app.unmount();
        session = next;
        mount();
      }

      expect(put.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(localStorage.getItem(ownKey)).toBeNull();
      expect(sessionStorage.getItem(LOGIN_RETURN_KEY)).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent(route + '?s=' + id);
      expect(put).toHaveBeenCalledOnce();
      expect(window.location.pathname + window.location.search).toBe(route + '?s=' + id);
      expect(window.history.length).toBe(history);
    } finally {
      cleanup();
      localStorage.removeItem(ownKey);
      window.history.replaceState(null, '', '/');
    }
  });

  // The first account's page ends as above; the document opened next starts at the same address, with the first account's history copy still there.
  it.each([
    { answer: 'published', message: null, open: (href: string) => Response.json({ ok: true, value: { href } }) },
    { answer: 'unavailable', message: '이 공유 링크는 열 수 없습니다.', open: () => Response.json({ ok: false, reason: 'unavailable' }) },
    { answer: 'refused', message: '공유 링크를 불러오지 못했습니다.', open: () => new Response(null, { status: 403 }) },
  ])('opens the short address in a new document under the second account’s session ($answer)', async ({ message, open }) => {
    const route = '/mars/report';
    const logical = route + '?v=1&filter=PHOTO';
    const id = addressStateId(logical);
    let userId = 'synthetic-first';
    const commands: { op: string; id: string; token: string | null }[] = [];
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/platform/bootstrap')) return Response.json({ session: testSession(['platform:view'], { user: { id: userId } }), publishedMetrics: [], defaultRangeTo: null, sessionVersion: `v-${userId}`, csrfToken: `token-${userId}` });
      if (!path.endsWith('/address-states/commands')) return new Response(null, { status: 404 });
      const command = JSON.parse(String(init?.body)) as { op: string; id: string };
      commands.push({ op: command.op, id: command.id, token: new Headers(init?.headers).get('X-CSRF-Token') });
      return command.op === 'open' ? open(logical) : Response.json({ ok: true, value: { id: command.id } });
    }));
    const reload = vi.fn();
    const shown: string[] = [];
    const Shown = () => {
      const { url } = useHostPlatform();
      useLayoutEffect(() => { shown.push(url); }, [url]);
      return null;
    };
    const teardowns: (() => void)[] = [];
    const containers: HTMLElement[] = [];
    const openDocument = async () => {
      const container = document.createElement('div');
      document.body.append(container);
      containers.push(container);
      const create = createRealAssembly({ ...empty, bootstrap: bootstrapHttpAdapter, where: () => window.location, reload });
      let assembled!: Extract<Awaited<ReturnType<typeof create>>, { adapter: PlatformAdapter }>;
      await act(() => startAppHost({
        container,
        createAssembly: async input => {
          teardowns.push(input.retireApp!);
          const outcome = await create(input);
          if (!('adapter' in outcome)) throw new Error('Expected a ready assembly');
          assembled = outcome;
          return outcome;
        },
        declarations: { menus: [menu], spaces: [space], groups: [{ id: menu.group, label: menu.label, icon: menu.icon, space: space.id }] },
        equipmentAxes: [],
        queryHistory: { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} },
        children: () => <Shown />,
      }));
      return { container, assembled };
    };
    try {
      window.history.replaceState(null, '', logical);
      const first = await openDocument();
      await waitFor(() => expect(commands).toEqual([{ op: 'put', id, token: 'token-synthetic-first' }]));
      expect(window.location.search).toBe('?s=' + id);
      userId = 'synthetic-second';
      await act(async () => { first.assembled.featureApi!.onSessionLost(); });
      await waitFor(() => expect(reload).toHaveBeenCalledOnce());
      expect(first.container).toBeEmptyDOMElement();
      expect(window.history.state).toMatchObject({ apAddr: { href: logical } });
      commands.length = 0;
      shown.length = 0;

      const second = await openDocument();
      await waitFor(() => expect(commands).toEqual([{ op: 'open', id, token: 'token-synthetic-second' }]));
      expect(second.assembled.adapter.session().user.id).toBe('synthetic-second');
      expect(shown[0]).toBe(route + '?s=' + id);
      if (message === null) {
        await waitFor(() => expect(shown.at(-1)).toBe(logical));
      } else {
        expect(await within(second.container).findByText(message)).toBeInTheDocument();
        expect(shown.filter(url => url.includes('PHOTO'))).toEqual([]);
        expect(second.container).not.toHaveTextContent('PHOTO');
      }
      expect(window.location.pathname + window.location.search).toBe(route + '?s=' + id);
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      for (const teardown of teardowns) act(teardown);
      for (const container of containers) container.remove();
      vi.unstubAllGlobals();
      localStorage.clear();
      window.history.replaceState(null, '', '/');
    }
  });

  it('retires the app and reloads in the call that reports the change, even when a step before it fails', async () => {
    const order: string[] = [];
    const { create, seen } = assemblyFor(ready, { ...empty, reload: () => { order.push('reload'); } });
    await create({ retireApp: () => { order.push('retire'); throw new Error('Synthetic teardown failure'); } });
    expect(() => seen[0]!.onSessionLost!({ reason: 'account-changed' })).toThrow('Synthetic teardown failure');
    expect(order).toEqual(['retire', 'reload']);
    seen[0]!.onSessionLost!({ reason: 'account-changed' });
    expect(order).toEqual(['retire', 'reload']);
  });
});
