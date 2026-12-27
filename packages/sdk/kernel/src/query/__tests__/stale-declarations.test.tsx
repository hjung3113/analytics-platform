import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import { defineAction, defineEndpoint, groupId, spaceId, type ActionResponse, type ApiResponse, type ClientErrorReport, type MenuView, type PlatformAdapter } from '@ap/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { PlatformProvider } from '../../platform/platform';
import { useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { SavedViewPreview } from '../../saved-view/SavedViewPreview';
import { memoryStorage, noContext, settleQueries, testAdapter, testSavedView, testSession, testSpace } from '../../testing';
import { useMenuAction, type MenuActionState } from '../action';
import { useProtectedPlatformQuery } from '../protected-query';
import { useMenuFetch, useMenuQuery, usePlatformQuery, type MenuFetch } from '../query';

const STALE = `declarations_stale: web sha256:${'a'.repeat(64)}, server sha256:${'b'.repeat(64)}`;
const list = defineEndpoint<{ page: number }, unknown>({
  id: 'fx.list', menuId: 'home', paramKeys: { page: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
const save = defineAction<{ text: string }, unknown>({
  id: 'fx.save', menuId: 'home', inputKeys: { text: true }, permission: 'platform:view', requiresScope: false, concurrency: 'none', invalidates: [list],
});
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/home', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' }, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});

const session = testSession(['platform:view']);
const answer = (message?: string): ApiResponse<never> => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'srv-1', ...(message === undefined ? {} : { message }) });
const written = (message: string): ActionResponse<never> => ({ outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'srv-2', message });

type Probe = { fetch: MenuFetch<{ page: number }, unknown>; write: MenuActionState<{ text: string }, unknown> };
function mount(over: Partial<PlatformAdapter>) {
  const probe = {} as Probe;
  function Screen() {
    const fetch = useMenuFetch(list);
    const write = useMenuAction(save);
    useLayoutEffect(() => { Object.assign(probe, { fetch, write }); });
    return null;
  }
  const adapter = testAdapter({ session: () => session, ...over });
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Screen /></PlatformProvider></I18nProvider>);
  return probe;
}
const reporter = () => vi.fn(async (_report: ClientErrorReport) => ({ accepted: true }));

beforeEach(() => {
  window.history.replaceState(null, '', '/home?v=1');
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); });

describe('stale declarations report (#4459)', () => {
  it('sends one report for several stale queries and actions, without the digests', async () => {
    const reportClientError = reporter();
    const probe = mount({ menuQuery: async () => answer(STALE), menuAction: async () => written(STALE), reportClientError });
    await settleQueries();
    await act(async () => {
      const answers = await Promise.all([1, 2, 3].map(page => probe.fetch.fetch({ page })));
      expect(answers.map(item => item.message)).toEqual([STALE, STALE, STALE]);
      expect((await probe.write.run({ text: 'a' })).message).toBe(STALE);
    });
    expect(reportClientError.mock.calls).toEqual([[{ correlationId: expect.any(String), menuId: 'home', spaceId: 'mars', path: '/mars/home', name: 'declarations_stale' }]]);
  });

  it('reports a stale answer to an action alone', async () => {
    const reportClientError = reporter();
    const probe = mount({ menuAction: async () => written(STALE), reportClientError });
    await settleQueries();
    await act(async () => { await probe.write.run({ text: 'a' }); });
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it('reports nothing for other failures', async () => {
    const reportClientError = reporter();
    const messages = ['handler_failed', 'contract_violation: declarations_stale', 'declarations_stale_other: x', undefined];
    const probe = mount({ menuQuery: async ({ params }) => answer(messages[(params as { page: number }).page]), menuAction: async () => written('handler_failed'), reportClientError });
    await settleQueries();
    await act(async () => {
      await Promise.all(messages.map((_message, page) => probe.fetch.fetch({ page })));
      await probe.write.run({ text: 'a' });
    });
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('keeps the slot when the screen has no route to report under', async () => {
    window.history.replaceState(null, '', '/nowhere');
    const reportClientError = reporter();
    const probe = mount({ menuAction: async () => written(STALE), reportClientError });
    await settleQueries();
    await act(async () => { await probe.write.run({ text: 'a' }); });
    expect(reportClientError).not.toHaveBeenCalled();
    act(() => { window.history.pushState(null, '', '/home?v=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await settleQueries();
    await act(async () => { await probe.write.run({ text: 'a' }); });
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it.each<[string, PlatformAdapter['reportClientError']]>([
    ['rejects', async () => { throw new Error('offline'); }],
    ['throws', () => { throw new Error('broken'); }],
  ])('answers as before when the report %s', async (_name, reportClientError) => {
    const probe = mount({ menuQuery: async () => answer(STALE), menuAction: async () => written(STALE), reportClientError });
    await settleQueries();
    await act(async () => {
      expect(await probe.fetch.fetch({ page: 1 })).toMatchObject({ outcome: 'error', message: STALE, correlationId: 'srv-1' });
      expect(await probe.write.run({ text: 'a' })).toMatchObject({ outcome: 'error', message: STALE, correlationId: 'srv-2' });
    });
  });

  // A menu may read another menu's endpoint through the adapter, with no declaration of its own to go through `menuRequest`.
  it.each([
    ['usePlatformQuery', usePlatformQuery],
    ['useProtectedPlatformQuery', useProtectedPlatformQuery],
  ] as const)('reports a stale answer to a read the caller runs through %s', async (_name, useRead) => {
    const reportClientError = reporter();
    let shown: string | undefined;
    function Screen() {
      const { adapter } = useHostPlatform();
      const query = useRead<unknown>(signal => adapter.menuQuery({ endpoint: 'other.menu', context: {}, params: {} }, signal), { identity: 'session' });
      useLayoutEffect(() => { shown = query.response?.message; });
      return null;
    }
    const adapter = testAdapter({ session: () => session, menuQuery: async () => answer(STALE), reportClientError });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Screen /></PlatformProvider></I18nProvider>);
    await settleQueries();
    expect(shown).toBe(STALE);
    expect(reportClientError.mock.calls).toEqual([[expect.objectContaining({ menuId: 'home', name: 'declarations_stale' })]]);
  });

  it('sends one report for the main screen and a read-only preview opened twice', async () => {
    const reportClientError = reporter();
    const menuQuery = vi.fn(async () => answer(STALE));
    const view = testSavedView({ id: 'v', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
    let setOpen: (open: boolean) => void = () => {};
    function Read({ page }: { page: number }) { useMenuQuery(list, { page }); return null; }
    function Page() {
      const [open, set] = useState(false);
      useLayoutEffect(() => { setOpen = set; }, []);
      return <><Read page={1} />{open && <SavedViewPreview view={view} href="/home?v=1" readOnly><Read page={2} /></SavedViewPreview>}</>;
    }
    const adapter = testAdapter({ session: () => session, menuQuery, reportClientError });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page /></PlatformProvider></I18nProvider>);
    await settleQueries();
    for (const open of [true, false, true]) {
      const before = menuQuery.mock.calls.length;
      act(() => setOpen(open));
      await settleQueries();
      if (open) expect(menuQuery.mock.calls.length).toBeGreaterThan(before);
    }
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });
});
