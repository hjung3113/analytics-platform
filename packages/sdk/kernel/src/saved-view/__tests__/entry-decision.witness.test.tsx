import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { useContext, useLayoutEffect, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type PlatformAdapter, type SavedViewSupport } from '@ap/contracts';
import { useHostPlatform, useLeaveRequest, useSavedViews } from '../../host';
import { AppContext } from '../../platform/contexts';
import { readHistoryIdx } from '../../platform/navigationGuard';
import { slotScreenKey } from '../table-slots';
import { PANELS_SLOT } from '../useSavedViewPanels';
import { createRegistry, I18nProvider, PlatformProvider, useSavedViewSupport, useUnsavedGuard } from '../../index';
import { createFakeSavedViewStore as createFakeStore, noContext, testAdapter, testSavedView, testSession, testSpace, ToastProbe } from '../../testing';

const deadline = 3000;
const beforeDeadline = 2900;
const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const label = { ko: '조회', en: 'Query' };
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['filter'] };
const registry = ({ legacy, registered }: { legacy: boolean; registered: boolean }) => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
  menus: [{
    id: 'home', path: '/', group: groupId('overview'), primary: true, label, description: label, icon: House,
    permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' },
    pageType: 'analysis', pageKeys: ['filter'], savedViews: registered ? 'screen' : undefined, savedViewSupport: registered ? undefined : support,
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

type Event = 'id' | 'null' | 'reject' | 'view' | 'deadline' | 'scope-deadline' | 'expand' | 'collapse' | 'arrive' | 'pick' | 'confirm' | 'notice' | 'valid' | 'failed' | 'retry' | 'deadline>arrive' | 'redeclare' | 'id>deadline';
type Arrival = 'bare' | 'explicit' | 'legacy' | 'scoped' | 'bare-legacy' | 'registered';
type Observation = { replaces: number; pushes: number; toasts: number; selected: string | null; slots: number };

function reference(arrival: Arrival, events: readonly Event[]): Observation {
  const result: Observation = { replaces: Number(arrival === 'legacy'), pushes: 0, toasts: 0, selected: null, slots: 0 };
  let pending = arrival === 'bare' || arrival === 'bare-legacy' || arrival === 'registered';
  let scopeFailed = false;
  let idReady = false;
  let viewReady = false;
  let held = false;
  let originalDeadlineApplies = pending;
  let declaration = 1;
  for (const event of events) {
    switch (event) {
      case 'valid': pending = arrival === 'scoped' && !scopeFailed; break;
      case 'failed': scopeFailed = true; pending = false; break;
      case 'retry': break;
      case 'id': idReady = true; break;
      case 'id>deadline':
        idReady = true;
        // The view read has not started when the deadline fires.
        if (pending) { pending = false; result.replaces += 1; result.toasts += 1; }
        break;
      case 'view': viewReady = true; break;
      case 'expand':
      case 'collapse': result.replaces += 1; break;
      case 'deadline>arrive':
        if (pending) result.toasts += 1;
        // Both actions occur before the next render.
        result.pushes += 1;
        if (pending && arrival === 'bare-legacy') result.replaces += 1;
        pending = false;
        break;
      case 'arrive':
        result.pushes += 1;
        if (pending && arrival === 'bare-legacy') result.replaces += 1;
        pending = false;
        break;
      case 'redeclare': declaration = 2; break;
      case 'pick': held = true; break;
      case 'confirm':
        if (held) { result.pushes += 1; result.selected = 'picked'; result.slots += 1; pending = false; }
        break;
      case 'notice':
        held = false;
        originalDeadlineApplies = false;
        result.toasts = 0;
        // The panels start again with the session, so an open view hands its own out once more (#4733).
        result.slots += Number(result.selected !== null);
        break;
      case 'deadline':
      case 'scope-deadline':
      case 'null':
      case 'reject': {
        const timeout = event === 'deadline' || event === 'scope-deadline';
        if (pending && (event !== 'deadline' || originalDeadlineApplies)) {
          pending = false;
          if (timeout) held = false;
          result.replaces += 1;
          result.toasts += Number(timeout);
        }
        break;
      }
    }
    if (pending && !held && idReady && viewReady) {
      pending = false;
      result.replaces += 1;
      if (declaration === 1) {
        result.selected = 'personal';
        result.slots += 1;
      }
    }
  }
  return result;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(tail => [item, ...tail]));
}

// Place each interruption on both sides of each answer while keeping the other read controlled.
const interrupted: [Arrival, Event[]][] = [];
for (const interruption of ['arrive', 'notice'] as const) {
  for (const order of [
    [interruption, 'id', 'view'], ['id', interruption, 'view'], ['id', 'view', interruption],
    [interruption, 'null'], ['null', interruption], [interruption, 'reject'], ['reject', interruption],
  ] satisfies Event[][]) {
    interrupted.push(['bare', [...order, 'deadline']]);
  }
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
  ...interrupted,
  ['bare', ['expand', 'collapse', 'id', 'view']],
  ['bare', ['id', 'notice', 'deadline', 'view']],
  ['bare', ['pick', 'id', 'confirm', 'deadline', 'view']],
  ['bare', ['id', 'pick', 'view', 'confirm', 'deadline']],
  ['bare', ['id', 'pick', 'deadline', 'confirm', 'view']],
  ['scoped', ['valid', 'id', 'deadline', 'scope-deadline', 'view']],
  ['bare-legacy', ['deadline>arrive']],
  ['bare-legacy', ['id', 'deadline>arrive', 'view']],
  ['bare-legacy', ['deadline', 'arrive']],
  ['bare-legacy', ['arrive', 'deadline']],
  ['bare-legacy', ['null', 'arrive']],
  ['registered', ['id', 'redeclare', 'view']],
  ['registered', ['redeclare', 'id', 'view']],
  ['registered', ['id', 'redeclare', 'deadline', 'view']],
  ['bare', ['view', 'id>deadline']],
  ['bare', ['id>deadline', 'view']],
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(scenarios)('matches the entry model for %s arrival and %j', async (arrival, events) => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  const chosen = registry({ legacy: arrival === 'legacy' || arrival === 'bare-legacy', registered: arrival === 'registered' });
  const search = chosen.canonicalHref({ bare: '/?v=1', 'bare-legacy': '/?v=1', registered: '/?v=1', explicit: '/?v=1&filter=linked', legacy: '/?v=1&filter=linked', scoped: '/?v=1&scopeId=MEM' }[arrival]);
  window.history.replaceState(null, '', search);
  // The canonical starting address is installed before the spies. During a push,
  // the Kernel can stamp position zero on the current entry without changing its address.
  const replaceState = window.history.replaceState.bind(window.history);
  let replaces = 0;
  const replace = vi.spyOn(window.history, 'replaceState').mockImplementation((state, unused, url) => {
    const current = window.location.pathname + window.location.search;
    const numbering = String(url) === current && readHistoryIdx(window.history.state) === null && readHistoryIdx(state) === 0;
    if (!numbering) replaces += 1;
    replaceState(state, unused, url);
  });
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
    const app = useContext(AppContext);
    const slots = app?.internal.savedViewSlots.screen(slotScreenKey('home', host.global.scopeId, '', PANELS_SLOT));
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

  let redeclare = () => {};
  function RegisterSupport({ declaration }: { declaration: SavedViewSupport }) {
    useSavedViewSupport(declaration);
    return null;
  }
  const replacement = { ...support, menuSchemaVersion: 2 };
  function Registration() {
    const [replaced, setReplaced] = useState(false);
    useLayoutEffect(() => {
      redeclare = () => setReplaced(true);
    }, []);
    return <><RegisterSupport declaration={support} />{replaced ? <RegisterSupport declaration={replacement} /> : null}</>;
  }

  render(<I18nProvider><PlatformProvider registry={chosen} adapter={adapter} savedViews={store}><Probe />{arrival === 'registered' ? <Registration /> : null}<ToastProbe /></PlatformProvider></I18nProvider>);
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(beforeDeadline));
  for (const [index, event] of events.entries()) {
    await act(async () => {
      switch (event) {
        case 'id': case 'null': case 'reject': readId = event; id.release(); break;
        case 'id>deadline':
          readId = 'id';
          id.release();
          for (let i = 0; i < 12; i += 1) await Promise.resolve();
          vi.advanceTimersByTime(deadline - beforeDeadline);
          break;
        case 'view': view.release(); break;
        case 'deadline': await vi.advanceTimersByTimeAsync(deadline - beforeDeadline); break;
        case 'scope-deadline': await vi.advanceTimersByTimeAsync(deadline); break;
        case 'expand': host.setDetailExpanded(true); break;
        case 'collapse': host.setDetailExpanded(false); break;
        case 'deadline>arrive':
          vi.advanceTimersByTime(deadline - beforeDeadline);
          host.setPage({ filter: 'linked' });
          break;
        case 'redeclare': redeclare(); break;
        case 'arrive': host.setPage({ filter: 'linked' }); break;
        case 'pick': await views.select(picked.id); break;
        case 'confirm': leave?.confirm(); break;
        case 'notice': listeners.forEach(listener => listener()); break;
        case 'valid': answerScope({ status: 'valid', grantedRooms: [] }); break;
        case 'failed': answerScope({ status: 'forbidden', grantedRooms: [] }); break;
        case 'retry': host.retryScope(); break;
      }
    });
    expect({
      replaces, pushes: push.mock.calls.length,
      toasts: screen.getByRole('list', { name: 'toasts' }).children.length,
      selected: views.selected?.view.id ?? null, slots: delivery.mock.calls.length,
    }, event + JSON.stringify(replace.mock.calls)).toEqual(reference(arrival, events.slice(0, index + 1)));
  }
});
