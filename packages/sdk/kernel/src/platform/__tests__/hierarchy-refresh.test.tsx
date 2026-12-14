import { Activity, useLayoutEffect, useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { createRegistry } from '../../registry/registry';
import { noContext, settleQueries, testAdapter, testSession, testSpace } from '../../testing';
import { useHierarchyRefreshSubscription, useScreenRefusalPending } from '../hierarchy-refresh';
import { PlatformProvider, useHostPlatform } from '../platform';

let inspectRefusalState: ((state: unknown) => void) | undefined;

// Inspect only the notice gate's state so this lifetime regression is deterministic.
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const useState = ((initial?: unknown) => {
    const state = react.useState(initial);
    inspectRefusalState?.(state[0]);
    return state;
  }) as typeof react.useState;
  return { ...react, useState };
});

const label = { ko: '홈', en: 'Home' };
const group = { id: groupId('overview'), label, icon: House, space: spaceId('mars') };
const registry = createRegistry({
  spaces: [testSpace()], groups: [group], menus: [{
    id: 'home', group: group.id, primary: true, label, description: label, icon: House, path: '/',
    permission: 'platform:view', requiresScope: false, pageType: 'analysis', query: { mode: 'live' },
    context: noContext, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false, board: false },
    navTree: { label, Source: () => null },
  }],
});

const answer = (outcome: 'forbidden' | 'ok', request: number) => {
  const response: ApiResponse<unknown> = { outcome, data: null, assessments: [], trust: null, correlationId: String(request) };
  return { request, response };
};

afterEach(cleanup);

it('a released refusal uses a payload-free acceptance marker', async () => {
  window.history.replaceState(null, '', '/');
  let session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const commits: { instance: symbol; revision: number; marker: unknown; pending: boolean; published: number }[] = [];
  let published = 0;
  function Subscriber() {
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => subscribe(event => {
      if (event.reason === 'screen-refusal') published++;
    }), [subscribe]);
    return null;
  }
  function Reader({ read, requestRoute }: { read: ReturnType<typeof answer>; requestRoute?: string }) {
    const { revision } = useHostPlatform();
    const instance = useRef(Symbol());
    let marker: unknown;
    inspectRefusalState = state => { marker = state; };
    let pending: boolean;
    try {
      pending = useScreenRefusalPending(read.response, read, 'home', requestRoute);
    } finally {
      inspectRefusalState = undefined;
    }
    useLayoutEffect(() => { commits.push({ instance: instance.current, revision, marker, pending, published }); });
    return null;
  }
  const ui = (read: ReturnType<typeof answer>, mode: 'visible' | 'hidden' = 'visible', requestRoute?: string) =>
    <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Subscriber />
      <Activity mode={mode}><Reader read={read} {...(requestRoute === undefined ? {} : { requestRoute })} /></Activity>
    </PlatformProvider></I18nProvider>;

  const first = answer('forbidden', 1);
  const view = render(ui(first));
  await settleQueries();
  const released = commits.at(-1)!;
  expect(released).toMatchObject({ pending: false, published: 1 });
  expect.soft(released.marker).not.toBe(first);
  expect.soft(Reflect.ownKeys(released.marker as object)).toEqual([]);

  const success = answer('ok', 2);
  view.rerender(ui(success));
  expect(commits.at(-1)).toMatchObject({ instance: released.instance, pending: false, published: 1 });
  expect.soft(commits.at(-1)?.marker).not.toBe(first);

  const next = answer('forbidden', 3);
  view.rerender(ui(next, 'hidden'));
  act(() => {
    session = testSession(['platform:view'], { user: { id: 'next-user' } });
    listeners.forEach(listener => listener());
  });
  await settleQueries();
  expect(published).toBe(1);
  view.rerender(ui(next, 'visible', 'retired route'));
  expect(commits.at(-1)).toMatchObject({ instance: released.instance, pending: false, published: 1 });
  expect(commits.at(-1)?.revision).toBeGreaterThan(released.revision);

  const current = commits.length;
  view.rerender(ui(next));
  await settleQueries();
  expect(commits[current]).toMatchObject({ pending: true });
  expect(commits.at(-1)).toMatchObject({ instance: released.instance, pending: false, published: 2 });
  expect.soft(commits.at(-1)?.marker).not.toBe(next);
  expect.soft(commits.at(-1)?.marker).not.toBe(released.marker);
  expect.soft(Reflect.ownKeys(commits.at(-1)?.marker as object)).toEqual([]);
  view.rerender(ui(next));
  expect(published).toBe(2);
});
