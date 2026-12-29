import { memo, useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { PlatformProvider, useHostPlatform } from '../platform';
import { usePlatformSelector, useReadHostPlatform } from '../subscriptions';
import type { Derivation } from '../../stable-derivation';

const { scratch } = vi.hoisted(() => ({ scratch: vi.fn() }));
vi.mock('../subscriptions', async importOriginal => {
  const actual = await importOriginal<typeof import('../subscriptions')>();
  const { useMemo } = await import('react');
  return {
    ...actual,
    useScreenSubscription(definition: Parameters<typeof actual.useScreenSubscription>[0]) {
      const checked = useMemo(() => ({
        ...definition,
        derive(...args: Parameters<typeof definition.derive>) {
          const live = definition.derive(...args);
          scratch(live, definition.derive, args);
          return live;
        },
      }), [definition]);
      return actual.useScreenSubscription(checked);
    },
  };
});

function data(value: unknown): unknown {
  if (typeof value === 'function') return '[function]';
  if (Array.isArray(value)) return value.map(data);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, data(item)]));
  }
  return value;
}

const fixtureSpace = testSpace({ homeMenuId: 'synthetic-menu' });
const group = groupId('synthetic-group');
const label = { ko: 'Fixture', en: 'Fixture' };
const registry = createRegistry({
  spaces: [fixtureSpace], groups: [{ id: group, label, icon: House, space: fixtureSpace.id }],
  menus: [testMenu({
    id: 'synthetic-menu', group, path: '/', context: { ...noContext, time: 'apply' },
    query: { mode: 'apply' }, pageType: 'analysis', pageKeys: ['page', 'filter'],
  })],
});
const id = 'synthetic-menu';
const path = registry.menuById(id).path;
const scopeId = 'fixture-scope';
const events = ['page', 'navigate', 'global', 'reset', 'detail', 'permission', 'scope', 'verdict', 'draft', 'pop', 'favorite'] as const;
const origins = ['event', 'native', 'timer', 'promise', 'layout'] as const;
type Event = typeof events[number];
type Origin = typeof origins[number];

afterEach(() => {
  cleanup();
  scratch.mockReset();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

it('keeps the same derived screen and committed readers across generated input sequences', async () => {
  type Publication = ReturnType<Parameters<typeof import('../subscriptions').useScreenSubscription>[0]['derive']>;
  type Derive = Parameters<typeof import('../subscriptions').useScreenSubscription>[0]['derive'];
  type Previous = Publication & { cells: Derivation; state: { cells: Derivation } };
  scratch.mockImplementation((current: Publication, derive: Derive, [values, previous, event, dispatch, committed, chart, published]: Parameters<Derive>) => {
    // These cells identify an existing route, entry or chart registration. A scratch derivation must keep those owners.
    const before = previous as Previous | undefined;
    const owners = ['route', 'localAvailability', 'scopeView', 'arrival', 'key'];
    const seed = before && { ...before, cells: undefined,
      state: { ...before.state, cells: new Map([...before.state.cells].filter(([key]) => owners.includes(key))) } };
    const fresh = derive(values, seed, event, dispatch, committed, chart, published);
    expect(data(current.snapshot)).toEqual(data(fresh.snapshot));
    const mainData = (publication: Publication) => ({
      leave: publication.main?.leave,
      savedViewEntry: publication.main?.savedViewEntry,
      traversal: publication.main?.traversal,
      pick: publication.main?.myMenus.pick,
      settledEntry: publication.settledEntry,
    });
    expect(data(mainData(current))).toEqual(data(mainData(fresh)));
    for (const key of ['page', 'filter']) {
      expect(current.snapshot.pageParam(key)).toBe(fresh.snapshot.pageParam(key));
      expect(current.snapshot.pageParams(key)).toEqual(fresh.snapshot.pageParams(key));
    }
    expect(current.snapshot.returnOrigin()).toEqual(fresh.snapshot.returnOrigin());
    expect(current.snapshot.linkTo(id)).toBe(fresh.snapshot.linkTo(id));
  });

  let random = 444306;
  const schedule = origins.flatMap(origin => events.map(event => ({ event, origin })));
  for (let i = schedule.length - 1; i > 0; i--) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const j = random % (i + 1);
    [schedule[i], schedule[j]] = [schedule[j]!, schedule[i]!];
  }
  let session = testSession(['platform:view'], { user: { id: 'fixture-user' } });
  const listeners = new Set<() => void>();
  let answer: ((value: Awaited<ReturnType<PlatformAdapter['validateScope']>>) => void) | undefined;
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    validateScope: () => new Promise(resolve => { answer = resolve; }),
  });

  let resolveVerdict = false;
  let checkedVerdict = false;
  let invoke: (() => void) | undefined;
  const native = () => invoke?.();
  window.addEventListener('fixture-menu-edit', native);
  let api!: ReturnType<typeof useHostPlatform>;
  let pageRenders = 0;
  const Page = memo(function Page() {
    pageRenders++;
    const page = usePlatformSelector(p => p.pageParam('page'));
    const read = useReadHostPlatform();
    useLayoutEffect(() => { expect(read().pageParam('page')).toBe(page); });
    return null;
  });
  type Observation = { serial: number; page: string | null; url: string; rooms: readonly string[] | null };
  const commits: Observation[] = [];
  const renders: Observation[] = [];
  let active: { event: Event; origin: Origin; serial: number } | undefined;
  function Reader({ layout }: { layout: number }) {
    const whole = useHostPlatform();
    const selected = usePlatformSelector(p => p.url);
    const read = useReadHostPlatform();
    const [serial, setSerial] = useState(0);
    function perform() {
      if (!active) return;
      const { event, serial } = active;
      setSerial(serial);
      switch (event) {
        case 'page': whole.setPage({ page: String(serial) }); break;
        case 'navigate': whole.navigate(path + '?v=1&page=' + serial, { run: () => true }); break;
        case 'global': whole.setGlobal({ roomNames: ['fixture-room-' + serial] }); break;
        case 'reset': whole.resetContext(); break;
        case 'detail': whole.setDetailExpanded(!whole.detailExpanded); break;
        case 'permission':
          session = testSession(whole.canOpen(id) ? [] : ['platform:view'], { user: { id: 'fixture-user' } });
          for (const listener of listeners) listener();
          break;
        case 'scope': whole.setGlobal({ scopeId: whole.scope.scopeId === null ? scopeId : null }); break;
        case 'verdict':
          if (answer && whole.scope.status === 'validating') {
            resolveVerdict = true;
            answer({ status: 'valid', grantedRooms: ['fixture-room'] });
          }
          break;
        case 'draft': whole.queryDraft.setDraftPage({ filter: String(serial) }); break;
        case 'pop':
          window.history.replaceState({ apIdx: serial % 2, apSeg: 'fixture' }, '', path + '?v=1&page=' + serial);
          window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
          break;
        case 'favorite': whole.toggleFavorite(id); break;
      }
    }
    const observation = { serial, url: whole.url, page: whole.pageParam('page'), rooms: whole.global.roomNames };
    renders.push(observation);
    useLayoutEffect(() => {
      api = whole;
      expect(selected).toBe(whole.url);
      expect(read()).toBe(whole);
      commits.push(observation);
    });
    useLayoutEffect(() => { if (layout > 0) invoke?.(); }, [layout]);
    useLayoutEffect(() => { invoke = perform; });
    return <button type="button" onClick={perform}>Change</button>;
  }
  const view = (layout: number) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Reader layout={layout} /><Page /></PlatformProvider></I18nProvider>;
  window.history.replaceState(null, '', path + '?v=1&page=2');
  const ui = render(view(0));
  try {
    for (const [index, { event, origin }] of schedule.entries()) {
      const serial = index + 10;
      active = { event, origin, serial };
      renders.length = 0;
      const priorPage = api.pageParam('page');
      const priorRenders = pageRenders;
      const priorDerivations = scratch.mock.calls.length;
      const priorRooms = api.global.roomNames;
      const wasFavorite = api.favorites.includes(id);
      const wasAllowed = api.canOpen(id);
      resolveVerdict = false;
      if (origin === 'layout') ui.rerender(view(serial));
      else if (origin === 'event') fireEvent.click(ui.getByRole('button', { name: 'Change' }));
      else if (origin === 'native') await act(async () => { window.dispatchEvent(new Event('fixture-menu-edit')); });
      else if (origin === 'timer') await act(() => new Promise<void>(done => setTimeout(() => { invoke?.(); done(); }, 0)));
      else await act(async () => { await Promise.resolve(); invoke?.(); });
      const end = commits.at(-1)!;
      expect(end.serial, event + '/' + origin).toBe(serial);
      if (['page', 'navigate', 'pop'].includes(event)) {
        expect(end.page).toBe(String(serial));
        for (const render of renders.filter(render => render.serial === serial)) expect(render.page).toBe(end.page);
      }
      if (event === 'global' || event === 'reset') {
        const rooms = event === 'global' ? ['fixture-room-' + serial] : null;
        expect(end.rooms).toEqual(rooms);
        for (const render of renders.filter(render => render.serial === serial)) expect(render.rooms).toEqual(rooms);
      }
      if (event === 'favorite') expect(api.favorites.includes(id)).toBe(!wasFavorite);
      if (event === 'permission') expect(api.canOpen(id)).toBe(!wasAllowed);
      if (event === 'draft' && wasAllowed) expect(api.queryDraft.draft.page).toContainEqual(['filter', String(serial)]);
      if (resolveVerdict && wasAllowed) {
        await act(async () => { await Promise.resolve(); });
        expect(api.scope.status).toBe('valid');
        checkedVerdict = true;
      }
      // These always change what the screen shows, so each was compared with a derivation from scratch. The other events may change nothing.
      const changed = ['page', 'navigate', 'pop', 'global', 'permission'].includes(event)
        || (event === 'reset' && priorRooms !== null) || (wasAllowed && (event === 'draft' || resolveVerdict));
      if (changed) expect(scratch.mock.calls.length, event + '/' + origin).toBeGreaterThan(priorDerivations);
      if ((event === 'favorite' || event === 'draft') && api.pageParam('page') === priorPage) expect(pageRenders, event + '/' + origin).toBe(priorRenders);
    }
    expect(checkedVerdict).toBe(true);
  } finally {
    window.removeEventListener('fixture-menu-edit', native);
  }
});
