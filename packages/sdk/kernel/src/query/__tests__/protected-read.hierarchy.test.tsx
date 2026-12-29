import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { useHierarchyRefreshSubscription } from '../../platform/hierarchy-refresh';
import { PlatformProvider } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { useProtectedPlatformQuery } from '../protected-query';
import { useProtectedRead } from '../protected-read';

type Row = { name: string };
type Reply = ApiResponse<Row>;
const label = { ko: '항목', en: 'Item' };
const groups = ['overview', 'secondary'].map(id => ({ id: groupId(id), label, icon: House, space: spaceId('mars') }));
const menu = {
  label, description: label, icon: House, permission: 'platform:view', requiresScope: false, context: noContext,
  pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  navTree: { label, Source: () => null },
} as const;
// Both menus own a hierarchy; the screen shown at `/` is `home`.
const registry = createRegistry({
  spaces: [testSpace()], groups,
  menus: [
    { ...menu, id: 'home', group: groups[0]!.id, primary: true, path: '/' },
    { ...menu, id: 'other', group: groups[1]!.id, primary: true, path: '/other' },
  ],
});
const endpointOf = (menuId: string) => defineEndpoint<Record<string, never>, Row>({
  id: `fixture.${menuId}`, menuId, paramKeys: {}, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false,
});
const endpoints = { home: endpointOf('home'), other: endpointOf('other') };

const refusals = [
  { refusal: 'forbidden', response: { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'r1' } },
  { refusal: 'a missing resource', response: { outcome: 'error', message: 'http_404', data: null, assessments: [], trust: null, correlationId: 'r2' } },
] satisfies { refusal: string; response: Reply }[];
const homeSignal = [[{ reason: 'screen-refusal', menuId: 'home' }]];
const otherSignal = [[{ reason: 'screen-refusal', menuId: 'other' }]];

/** Mounts one reader on the `home` screen, answers it, and returns the signals and what each commit after the answer showed. */
async function answer(useRead: (reply: () => Promise<Reply>) => Reply | null, response: Reply) {
  let resolve!: (reply: Reply) => void;
  const held = new Promise<Reply>(done => { resolve = done; });
  const signals = vi.fn();
  const shown: (string | null)[] = [];
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, menuQuery: async () => await held as ApiResponse<never> });
  function Subscriber() {
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => subscribe(signals), [subscribe]);
    return null;
  }
  function Reader() {
    const read = useRead(() => held);
    useLayoutEffect(() => { shown.push(read?.outcome ?? null); });
    return null;
  }
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Subscriber /><Reader /></PlatformProvider></I18nProvider>);
  await act(async () => {});
  expect(shown.at(-1)).toBeNull();
  const waiting = shown.length;
  await act(async () => resolve(response));
  return { signals: signals.mock.calls, shown: shown.slice(waiting) };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(refusals)('hierarchy signal of a protected read answered with $refusal', ({ response }) => {
  const read = (menuId: keyof typeof endpoints) => () => {
    const result = useProtectedRead(endpoints[menuId], {});
    return result.status === 'loading' ? null : result.response;
  };
  const query = (options?: { endpointMenuId: string }) => (reply: () => Promise<Reply>) => useProtectedPlatformQuery(reply, options).response;

  it.each([
    { reader: '`useProtectedRead`', useRead: read('other') },
    { reader: '`useProtectedPlatformQuery`', useRead: query({ endpointMenuId: 'other' }) },
  ])('$reader of another menu signals that menu and shows the refusal at once', async ({ useRead }) => {
    const { signals, shown } = await answer(useRead, response);
    expect.soft(signals).toEqual(otherSignal);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(shown.map(() => response.outcome));
  });

  it.each([
    { reader: '`useProtectedRead` of the screen menu', useRead: read('home') },
    { reader: '`useProtectedPlatformQuery` naming the screen menu', useRead: query({ endpointMenuId: 'home' }) },
    { reader: '`useProtectedPlatformQuery` without the option', useRead: query() },
  ])('$reader signals once and then shows the refusal', async ({ useRead }) => {
    const { signals, shown } = await answer(useRead, response);
    expect(signals).toEqual(homeSignal);
    expect(shown.at(-1)).toBe(response.outcome);
  });
});

type Owner = keyof typeof endpoints | undefined;

/** Mounts a direct reader whose `endpointMenuId` alone changes, and settles its one request by hand. */
async function mountSwitching(first: Owner) {
  let resolve!: (reply: Reply) => void;
  let reject!: (reason: unknown) => void;
  const run = vi.fn(() => new Promise<Reply>((done, fail) => { resolve = done; reject = fail; }));
  const signals = vi.fn();
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  let shown: string | null = null;
  function Subscriber() {
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => subscribe(signals), [subscribe]);
    return null;
  }
  function Reader({ owner }: { owner: Owner }) {
    const { response } = useProtectedPlatformQuery(run, { pageInputs: 'same', endpointMenuId: owner });
    useLayoutEffect(() => { shown = response?.outcome ?? null; });
    return null;
  }
  const tree = (owner: Owner) => (
    <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Subscriber /><Reader owner={owner} /></PlatformProvider></I18nProvider>
  );
  const view = render(tree(first));
  await act(async () => {});
  expect(run).toHaveBeenCalledTimes(1);
  return {
    run, signals, shown: () => shown,
    switchTo: (owner: Owner) => act(async () => view.rerender(tree(owner))),
    resolve: (response: Reply) => act(async () => resolve(response)),
    reject: (reason: unknown) => act(async () => reject(reason)),
  };
}

describe.each(refusals)('`endpointMenuId` changing around one request answered with $refusal', ({ response }) => {
  it.each<{ from: Owner; to: Owner; expected: unknown[] }>([
    { from: 'other', to: 'home', expected: otherSignal },
    { from: 'home', to: 'other', expected: homeSignal },
    { from: undefined, to: 'other', expected: homeSignal },
  ])('counts for the menu it was sent for when $from becomes $to while pending', async ({ from, to, expected }) => {
    const reader = await mountSwitching(from);
    await reader.switchTo(to);
    expect(reader.shown()).toBeNull();
    await reader.resolve(response);
    expect(reader.signals.mock.calls).toEqual(expected);
    expect(reader.shown()).toBe(response.outcome);
    expect(reader.run).toHaveBeenCalledTimes(1);
  });

  it('does not repeat the signal when a shown refusal is followed by a different endpoint menu', async () => {
    const reader = await mountSwitching('other');
    await reader.resolve(response);
    expect(reader.shown()).toBe(response.outcome);
    expect(reader.signals.mock.calls).toEqual(otherSignal);
    await reader.switchTo('home');
    expect(reader.signals.mock.calls).toEqual(otherSignal);
    expect(reader.shown()).toBe(response.outcome);
    expect(reader.run).toHaveBeenCalledTimes(1);
  });
});

it.each<{ from: Owner; to: Owner; expected: unknown[] }>([
  { from: 'other', to: 'home', expected: otherSignal },
  { from: 'home', to: 'other', expected: homeSignal },
])('a rejected read with http_404 counts for the menu it was sent for when $from becomes $to while pending', async ({ from, to, expected }) => {
  const reader = await mountSwitching(from);
  await reader.switchTo(to);
  // The error envelope's message is `String(reason)`; an `Error` would prefix it and not count as a missing resource.
  await reader.reject('http_404');
  expect(reader.signals.mock.calls).toEqual(expected);
  expect(reader.shown()).toBe('error');
});
