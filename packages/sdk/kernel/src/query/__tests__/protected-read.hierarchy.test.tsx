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
  ])('$reader of another menu makes no signal and shows the refusal at once', async ({ useRead }) => {
    const { signals, shown } = await answer(useRead, response);
    expect.soft(signals).toEqual([]);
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
