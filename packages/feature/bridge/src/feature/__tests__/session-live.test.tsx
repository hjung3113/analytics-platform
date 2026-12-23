import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Suspense, use, type PropsWithChildren } from 'react';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import * as core from '@ap/feature-screens/global-screens/core';
import { setFeatureApi } from '../../feature-api';
import { fetchAllManagedSystems, fetchSpaceLinks } from '../space-links';
import { featureQueryClient, resetFeatureSessionForTests, retireFeatureSession, useFeatureSession } from '../session';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  menus: [testMenu()],
});

afterEach(() => {
  cleanup();
  setFeatureApi(null);
  resetFeatureSessionForTests();
  featureQueryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  core.configureApiClient({ basePath: '' });
});

function mountHost(replacementCommit?: Promise<void>, isSessionOver?: () => boolean) {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  let session = testSession(['platform:view'], { user: { id: 'synthetic-first' } });
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const onSessionLost = vi.fn(() => session.user.id);
  setFeatureApi({ basePath: '/api/features', onSessionLost, ...(isSessionOver ? { isSessionOver } : {}) });
  const wrapper = ({ children }: PropsWithChildren) => (
    <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Suspense>{children}</Suspense></PlatformProvider></I18nProvider>
  );
  const { result } = renderHook(() => {
    const { user } = usePlatform();
    // Hold the replacement layout effect while letting the real store publish.
    if (replacementCommit && user?.id === 'synthetic-replacement') use(replacementCommit);
    return useFeatureSession();
  }, { wrapper });
  expect(result.current.status).toBe('ready');
  return {
    adapter,
    result,
    onSessionLost,
    replaceSession() {
      session = testSession(['platform:view'], { user: { id: 'synthetic-replacement' } });
      for (const listener of listeners) listener();
    },
  };
}

it('retires the captured save guard as soon as the host publishes a replacement session', () => {
  const configure = vi.spyOn(core, 'configureApiClient');
  const { result, replaceSession } = mountHost();
  const initiatingSession = result.current;
  const isCurrent = configure.mock.lastCall?.[0].isSessionCurrent;
  expect(isCurrent?.()).toBe(true);
  let currentDuringNotice: boolean | undefined;
  act(() => {
    replaceSession();
    expect(result.current).toBe(initiatingSession);
    currentDuringNotice = isCurrent?.();
  });
  expect(currentDuringNotice).toBe(false);
  expect(result.current).toEqual({ status: 'ready', epoch: 2 });
  expect(configure.mock.lastCall?.[0].isSessionCurrent?.()).toBe(true);
});

it.each([false, true])('reports a 401 before the bridge layout effect only for the live host (replacement published: %s)', async replace => {
  let allowCommit!: () => void;
  const replacementCommit = new Promise<void>(resolve => { allowCommit = resolve; });
  const { result, onSessionLost, replaceSession } = mountHost(replacementCommit);
  const initiatingSession = result.current;
  let finishBody!: (text: string) => void;
  const body = new Promise<string>(resolve => { finishBody = resolve; });
  const response = new Response(null, { status: 401 });
  const readBody = vi.spyOn(response, 'text').mockReturnValue(body);
  vi.stubGlobal('fetch', vi.fn(async () => response));

  await act(async () => {
    const request = core.fetchNavCounts();
    await Promise.resolve();
    expect(readBody).toHaveBeenCalledOnce();
    if (replace) replaceSession();
    finishBody(JSON.stringify({ code: 'auth.session_invalid', message: 'Synthetic session expired' }));
    await expect(request).rejects.toThrow('unauthenticated');
    if (replace) expect(result.current).toBe(initiatingSession);
    allowCommit();
  });
  expect(onSessionLost.mock.results.map(({ value }) => value)).toEqual(replace ? [] : ['synthetic-first']);
  expect(result.current.status).toBe(replace ? 'ready' : 'retired');
});

it.each([200, 401])('drops a read %i that arrives after the next generation is ready: no handling, no cache write, no draft snapshot', async status => {
  const { result, onSessionLost, replaceSession } = mountHost();
  const read = vi.fn(() => ({ title: 'typed' }));
  const unregister = core.registerSessionDraft('voc-compose', read);
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { answer = resolve; })));
  const settled = vi.fn();
  void core.fetchNavCounts().then(data => { featureQueryClient.setQueryData(['late'], data); settled(); }, settled);

  act(() => replaceSession());
  expect(result.current).toEqual({ status: 'ready', epoch: 2 });
  await act(async () => {
    answer(Response.json({ counts: {} }, { status }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  expect(settled).not.toHaveBeenCalled();
  expect(featureQueryClient.getQueryData(['late'])).toBeUndefined();
  expect(onSessionLost).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(result.current).toEqual({ status: 'ready', epoch: 2 });
  unregister();
});

it('both transports name the user of the ready generation, before and right after a session change (#4342)', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ items: [], total: 0 }));
  vi.stubGlobal('fetch', fetchMock);
  const { replaceSession } = mountHost();
  const send = async () => {
    fetchMock.mockClear();
    await Promise.allSettled([core.fetchNavCounts(), fetchAllManagedSystems({ basePath: '/api/features', onSessionLost: () => undefined })]);
    return fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-AP-Session-Actor'));
  };

  expect(await send()).toEqual(['synthetic-first', 'synthetic-first']);
  act(() => replaceSession());
  expect(await send()).toEqual(['synthetic-replacement', 'synthetic-replacement']);
});

it('neither transport sends anything for a retired session, and the next generation sends again (#4342)', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ items: [], total: 0 }));
  vi.stubGlobal('fetch', fetchMock);
  const { adapter, onSessionLost, replaceSession } = mountHost();
  const api = { basePath: '/api/features', onSessionLost };
  act(() => retireFeatureSession(adapter));

  await expect(core.fetchNavCounts()).rejects.toThrow('unauthenticated');
  await expect(fetchAllManagedSystems(api)).rejects.toMatchObject({ status: 401 });
  await expect(fetchSpaceLinks(api, undefined, [adapter, 0, 'synthetic-first'])).rejects.toMatchObject({ status: 401 });
  const reason = new Error('Synthetic abort');
  await expect(fetchSpaceLinks(api, AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(onSessionLost).not.toHaveBeenCalled();

  act(() => replaceSession());
  await fetchAllManagedSystems(api);
  expect(fetchMock).toHaveBeenCalledOnce();
});

describe('a host that says when its session is over (#4342)', () => {
  const host = () => {
    const state = { over: false };
    const onSessionLost = vi.fn();
    return { state, api: { basePath: '/api/features', onSessionLost, isSessionOver: () => state.over } };
  };

  it('is asked at each send by both transports, before the feature session is retired', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ items: [], total: 0 }));
    vi.stubGlobal('fetch', fetchMock);
    const { state, api } = host();
    const { adapter, result } = mountHost(undefined, api.isSessionOver);
    await Promise.allSettled([core.fetchNavCounts(), fetchAllManagedSystems(api)]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    state.over = true;
    await expect(core.fetchNavCounts()).rejects.toThrow('unauthenticated');
    await expect(fetchAllManagedSystems(api)).rejects.toMatchObject({ status: 401 });
    await expect(fetchSpaceLinks(api, undefined, [adapter, 0, 'synthetic-first'])).rejects.toMatchObject({ status: 401 });
    expect(result.current.status).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(api.onSessionLost).not.toHaveBeenCalled();
  });

  it('stops space links with no feature session mounted, for any identity, and a page walk between two pages', async () => {
    const { state, api } = host();
    const row = { id: 'a', slug: 'a', name: 'A' };
    const fetchMock = vi.fn<typeof fetch>(async () => { state.over = true; return Response.json({ items: [row], total: 2 }); });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchAllManagedSystems(api, undefined, 1)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledOnce();

    await expect(fetchSpaceLinks(api, undefined, [{}, 7, 'synthetic-first'])).rejects.toMatchObject({ status: 401 });
    const reason = new Error('Synthetic abort');
    await expect(fetchSpaceLinks(api, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(api.onSessionLost).not.toHaveBeenCalled();
  });
});
