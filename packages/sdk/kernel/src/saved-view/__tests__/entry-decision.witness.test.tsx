import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type PlatformAdapter, type SavedViewSupport } from '@ap/contracts';
import { useHostPlatform, useLeaveRequest, useSavedViews } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider, useUnsavedGuard } from '../../index';
import { createFakeSavedViewStore as createFakeStore, noContext, testAdapter, testSavedView, testSession, testSpace, ToastProbe, useTestSavedViewTableSlots } from '../../testing';

const deadline = 3000;
const beforeDeadline = 2900;
const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const label = { ko: '조회', en: 'Query' };
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['filter'] };
const registry = (legacy: boolean) => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
  menus: [{
    id: 'home', path: '/', group: groupId('overview'), primary: true, label, description: label, icon: House,
    permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' },
    pageType: 'analysis', pageKeys: ['filter'], savedViewSupport: support,
    features: { export: false, savedView: true, annotate: false, compare: false, board: false },
    query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: legacy },
  }],
});
const row = (id: string) => testSavedView({ id, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: period, page: [['filter', id]], chartOptions: {}, layout: null, panels: null });
const personal = row('personal');
const picked = row('picked');

function deferred() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

type Event = 'id' | 'null' | 'reject' | 'view' | 'deadline' | 'expand' | 'pick' | 'confirm' | 'notice' | 'valid' | 'failed' | 'retry';
type Arrival = 'bare' | 'explicit' | 'legacy' | 'scoped';
type Observation = { replaces: number; pushes: number; toasts: number; selected: string | null; slots: number };

function reference(arrival: Arrival, events: readonly Event[]): Observation {
  const result: Observation = { replaces: Number(arrival === 'legacy'), pushes: 0, toasts: 0, selected: null, slots: 0 };
  let pending = arrival === 'bare';
  let scopeFailed = false;
  let idReady = false;
  let viewReady = false;
  let held = false;
  for (const event of events) {
    switch (event) {
      case 'valid': pending = arrival === 'scoped' && !scopeFailed; break;
      case 'failed': scopeFailed = true; pending = false; break;
      case 'retry': break;
      case 'id': idReady = true; break;
      case 'view': viewReady = true; break;
      case 'expand': result.replaces += 1; break;
      case 'pick': held = true; break;
      case 'confirm':
        if (held) { result.pushes += 1; result.selected = 'picked'; result.slots += 1; pending = false; }
        break;
      case 'notice': held = false; break;
      case 'deadline':
      case 'null':
      case 'reject':
        if (pending) { pending = false; result.replaces += 1; result.toasts += Number(event === 'deadline'); }
        break;
    }
    if (pending && !held && idReady && viewReady) {
      pending = false;
      result.replaces += 1;
      result.selected = 'personal';
      result.slots += 1;
    }
  }
  return result;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(tail => [item, ...tail]));
}

const scenarios: [Arrival, Event[]][] = [
  ...permutations<Event>(['id', 'view', 'deadline', 'expand']).map((order): [Arrival, Event[]] => ['bare', order]),
  ...permutations<Event>(['null', 'deadline']).map((order): [Arrival, Event[]] => ['bare', order]),
  ...permutations<Event>(['reject', 'deadline']).map((order): [Arrival, Event[]] => ['bare', order]),
  ['explicit', ['null', 'pick', 'confirm', 'notice']],
  ['explicit', ['null', 'pick', 'notice', 'confirm']],
  ['explicit', ['id', 'view', 'deadline']],
  ['legacy', ['deadline', 'view', 'id']],
  ['scoped', ['id', 'valid', 'view', 'deadline']],
  ['scoped', ['failed', 'retry', 'valid', 'id', 'view', 'deadline']],
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(scenarios)('matches the entry model for %s arrival and %j', async (arrival, events) => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  const chosen = registry(arrival === 'legacy');
  const search = chosen.canonicalHref({ bare: '/?v=1', explicit: '/?v=1&filter=linked', legacy: '/?v=1&filter=linked', scoped: '/?v=1&scopeId=MEM' }[arrival]);
  window.history.replaceState(null, '', search);
  const replace = vi.spyOn(window.history, 'replaceState');
  const push = vi.spyOn(window.history, 'pushState');
  const id = deferred();
  const view = deferred();
  const store = createFakeStore([personal, picked]);
  store.getHold.set(personal.id, view.promise);
  let readId: 'id' | 'null' | 'reject' = 'id';
  vi.spyOn(store, 'getDefaultId').mockImplementation(async () => {
    await id.promise;
    if (readId === 'reject') throw new Error('default unavailable');
    return readId === 'id' ? personal.id : null;
  });
  const session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  let answerScope: (result: Awaited<ReturnType<PlatformAdapter['validateScope']>>) => void = () => {};
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    validateScope: () => new Promise(resolve => { answerScope = resolve; }),
  });
  let host!: ReturnType<typeof useHostPlatform>;
  let views!: ReturnType<typeof useSavedViews>;
  let leave: ReturnType<typeof useLeaveRequest> = null;
  const delivery = vi.fn();
  function Probe() {
    host = useHostPlatform();
    views = useSavedViews();
    leave = useLeaveRequest();
    useUnsavedGuard(events.includes('pick'), { leaves: 'address' });
    const slots = useTestSavedViewTableSlots('home', host.global.scopeId);
    useLayoutEffect(() => {
      if (!slots) return;
      const apply = slots.apply.bind(slots);
      // restore delegates to apply internally. Count the outer delivery once.
      const restore = slots.restore.bind({ ...slots, apply });
      const restoreSpy = vi.spyOn(slots, 'restore').mockImplementation((...args) => { delivery(); restore(...args); });
      const applySpy = vi.spyOn(slots, 'apply').mockImplementation((...args) => { delivery(); apply(...args); });
      return () => { restoreSpy.mockRestore(); applySpy.mockRestore(); };
    }, [slots]);
    return null;
  }

  render(<I18nProvider><PlatformProvider registry={chosen} adapter={adapter} savedViews={store}><Probe /><ToastProbe /></PlatformProvider></I18nProvider>);
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(beforeDeadline));
  for (const event of events) {
    await act(async () => {
      switch (event) {
        case 'id': case 'null': case 'reject': readId = event; id.release(); break;
        case 'view': view.release(); break;
        case 'deadline': await vi.advanceTimersByTimeAsync(deadline - beforeDeadline); break;
        case 'expand': host.setDetailExpanded(true); break;
        case 'pick': await views.select(picked.id); break;
        case 'confirm': leave?.confirm(); break;
        case 'notice': listeners.forEach(listener => listener()); break;
        case 'valid': answerScope({ status: 'valid', grantedRooms: [] }); break;
        case 'failed': answerScope({ status: 'forbidden', grantedRooms: [] }); break;
        case 'retry': host.retryScope(); break;
      }
    });
    const addressWrites = (calls: typeof replace.mock.calls) => calls.filter(([, , url]) => url != null && String(url) !== search).length;
    expect({
      replaces: addressWrites(replace.mock.calls), pushes: addressWrites(push.mock.calls),
      toasts: screen.getByRole('list', { name: 'toasts' }).children.length,
      selected: views.selected?.view.id ?? null, slots: delivery.mock.calls.length,
    }, event + JSON.stringify(replace.mock.calls)).toEqual(reference(arrival, events.slice(0, events.indexOf(event) + 1)));
  }
});
