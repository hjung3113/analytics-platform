import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Suspense, use, type PropsWithChildren } from 'react';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import * as core from '@ap/feature-screens/global-screens/core';
import { setFeatureApi, type FeatureApi } from '../../feature-api';
import { featureQueryClient, resetFeatureSessionForTests, useFeatureSession } from '../session';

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

function mountHost(replacementCommit?: Promise<void>, sessionCheck?: FeatureApi['sessionCheck']) {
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
  setFeatureApi({ basePath: '/api/features', onSessionLost, ...(sessionCheck ? { sessionCheck } : {}) });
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

it('closes the gap between the host publishing a replacement and the bridge layout effect, for reads already sent and new ones (#4342)', async () => {
  let allowCommit!: () => void;
  const replacementCommit = new Promise<void>(resolve => { allowCommit = resolve; });
  // The check itself says «confirmed»: only the host generation tells the old screen apart here.
  const { result, replaceSession } = mountHost(replacementCommit, () => ({ state: 'confirmed', revision: 0, started: 0, settled: Promise.resolve() }));
  const initiatingSession = result.current;
  let answer!: (response: Response) => void;
  const send = vi.fn(() => new Promise<Response>(resolve => { answer = resolve; }));
  vi.stubGlobal('fetch', send);
  const settled = vi.fn();

  await act(async () => {
    core.fetchNavCounts().then(settled, settled);
    replaceSession();
    core.fetchNavCounts().then(settled, settled);
    answer(Response.json({ counts: {} }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(result.current).toBe(initiatingSession);
    expect(send).toHaveBeenCalledOnce();
    expect(settled).not.toHaveBeenCalled();
    allowCommit();
  });
  expect(result.current).toEqual({ status: 'ready', epoch: 2 });
});
