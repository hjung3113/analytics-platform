import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewDraft, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, useUnsavedGuard } from '../../index';
import { ScreenContentLoading, useHostPlatform, useLeaveRequest, useMyMenus, useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: ['filter'] };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [
    {
      id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
      label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
      requiresScope: true, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
      query: { mode: 'apply', autoApplyDefault: true }, pageType: 'analysis', pageKeys: ['filter'],
      features: { export: false, savedView: true, annotate: false, compare: false, board: false },
    },
    {
      id: 'plain', group: groupId('g'), path: '/plain', icon: House,
      label: { ko: 'P', en: 'P' }, description: { ko: '', en: '' }, permission: 'platform:view',
      requiresScope: false, context: { ...noContext, time: 'apply' },
      query: { mode: 'apply', autoApplyDefault: false }, pageType: 'analysis', pageKeys: [],
      features: { export: false, savedView: false, annotate: false, compare: false, board: false },
    },
  ],
});

const initialPanels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] },
  ],
};
const otherPanels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'other', source: { kind: 'declared', panel: 'other' }, inputs: [], outputs: [] },
  ],
};
const madePanels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'made', source: { kind: 'declared', panel: 'made' }, inputs: [], outputs: [] },
  ],
};

const baseView = () => testSavedView({
  id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
  savedScopeId: 'MEM', context: {}, page: [], chartOptions: {}, layout: null, panels: initialPanels,
});
const otherView = () => testSavedView({
  id: 'other', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
  savedScopeId: 'MEM', context: {}, page: [['filter', 'other']], chartOptions: {}, layout: null, panels: otherPanels,
});

const flush = () => act(async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
});

const gateOf = () => {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCOPES = ['MEM', 'FDRY', 'SLSI'] as const;
type Event =
  | 'renew'
  | 'changeScopeAway'
  | 'changeScopeMounted'
  | 'scopeBack'
  | 'scopeAwayBack'
  | 'noScope'
  | 'reload'
  | 'makePanels'
  | 'closeMade'
  | 'pick'
  | 'myMenuArrival'
  | 'myMenuArrivalNoX'
  | 'myMenuArrivalScopeFail'
  | 'myMenuArrivalDeletedX'
  | 'pickEnd'
  | 'secondPick'
  | 'dirtyGuard'
  | 'questionLeave'
  | 'questionStay'
  | 'scopeEnd'
  | 'scopeFail'
  | 'listEnd'
  | 'listFail'
  | 'listRetry'
  | 'pageMount';
const EVENTS: readonly Event[] = [
  'renew',
  'renew',
  'changeScopeAway',
  'changeScopeMounted',
  'scopeBack',
  'scopeAwayBack',
  'noScope',
  'reload',
  'makePanels',
  'makePanels',
  'makePanels',
  'closeMade',
  'closeMade',
  'closeMade',
  'closeMade',
  'closeMade',
  'closeMade',
  'pick',
  'myMenuArrival',
  'myMenuArrival',
  'myMenuArrivalNoX',
  'myMenuArrivalScopeFail',
  'myMenuArrivalScopeFail',
  'myMenuArrivalDeletedX',
  'myMenuArrivalDeletedX',
  'pickEnd',
  'pickEnd',
  'secondPick',
  'secondPick',
  'dirtyGuard',
  'questionLeave',
  'questionLeave',
  'questionLeave',
  'questionLeave',
  'questionLeave',
  'questionLeave',
  'questionStay',
  'questionStay',
  'questionStay',
  'questionStay',
  'questionStay',
  'questionStay',
  'scopeEnd',
  'scopeEnd',
  'scopeFail',
  'listEnd',
  'listEnd',
  'listEnd',
  'listFail',
  'listRetry',
  'pageMount',
];

const LOADING_KO = '뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.';

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('open-view panels missing random walk (#4745, #4868, #4880)', () => {
  const SEEDS = 150;
  const STEPS = 14;
  // Groups keep each test well under the time limit on a slow machine; the last test reads what all of them met.
  const GROUPS = Array.from({ length: 10 }, (_, group) => [group * 15 + 1, (group + 1) * 15] as const);
  let sequencesWithRefusal = 0;
  let sequencesWithSave = 0;
  let sequencesEndingWithSave = 0;
  let totalDispatches = 0;
  let failedStoreDispatches = 0;
  let scopeTwiceAfterRenewal = 0;
  let withoutScope = 0;
  let sequencesWithRoundTrip = 0;
  let sequencesWithC8Order = 0;
  let sequencesWithMyMenuArrival = 0;
  let sequencesWithNoXArrival = 0;
  let sequencesWithSecondPick = 0;
  let sequencesWithQuestionOpen = 0;
  let sequencesWithQuestionLeave = 0;
  let sequencesWithQuestionStay = 0;
  let sequencesWithWDuringRead = 0;
  let sequencesWithScopeFailPickRetry = 0;
  let sequencesWithScopeFailPickEndRetry = 0;
  let sequencesWithDeletedXArrival = 0;

  it.each(GROUPS)('holds all oracles across seeded sequences %i to %i with My Menu arrivals (with and without X), questions, round trips, C8 orders, and recovery', async (first, last) => {
    for (let seed = first; seed <= last; seed += 1) {
      cleanup();
      window.sessionStorage.clear();
      const rand = mulberry32(seed);
      const session = testSession(['platform:view']);
      const listeners = new Set<() => void>();
      const store = createFakeSavedViewStore([baseView(), otherView()]);
      const origList = store.list.bind(store);
      const origSave = store.save.bind(store);
      const origGet = store.get.bind(store);
      let listGate: ReturnType<typeof gateOf> | null = null;
      let pickGate: ReturnType<typeof gateOf> | null = null;
      const takePickGate = () => { const g = pickGate; pickGate = null; return g; };
      const takeListGate = () => { const g = listGate; listGate = null; return g; };
      let listOffline = false;
      let failNextSave = false;
      const savedDrafts: SavedViewDraft[] = [];

      // Harness log for Oracle 1 (no lost panels), Oracle 3 (W never gone unless person chose a view), and C8 order tracking.
      let arrivalEpoch = 0;
      let shownSinceArrival = false;
      let closedByUser = false;
      let onOpenAfterClose = false;
      let listSucceededEpoch = -1;
      let userHasW = false;
      let personChoseView = false;
      let scriptedSelected: 'saved' | 'other' | null = 'saved';
      let scriptedClear = false;
      let arrivalPickBeforeX: 'saved' | 'other' | null = null;
      let givenUpExpectedX: 'saved' | 'other' | null = null;
      let activeArrivalPick: object | null = null;
      let pickChoseOwner: object | null = null;
      let arrivalPickActive = false;
      let arrivalQuestionOpen = false;
      let slotHasPanels = false;
      const savedFilterOf = (id: 'saved' | 'other') => (id === 'other' ? 'other' : null);
      const currentUrlFilter = () => new URLSearchParams(window.location.search).get('filter');
      const markArrival = () => {
        arrivalEpoch += 1;
        shownSinceArrival = false;
        closedByUser = false;
        onOpenAfterClose = false;
        listSucceededEpoch = -1;
        userHasW = false;
        slotHasPanels = false;
        if (scriptedSelected === null) scriptedClear = true;
      };

      store.list = async key => {
        const myEpoch = arrivalEpoch;
        if (listGate) await listGate.promise;
        if (listOffline) throw new Error('offline');
        const rows = await origList(key);
        if (myEpoch === arrivalEpoch) listSucceededEpoch = arrivalEpoch;
        return rows;
      };
      store.get = async id => {
        const owner = id === 'other' ? activeArrivalPick : null;
        if (id === 'other' && pickGate) await pickGate.promise;
        const result = await origGet(id);
        if (owner !== null && owner === activeArrivalPick && !userHasW) {
          personChoseView = true;
          pickChoseOwner = owner;
        }
        return result;
      };
      store.save = async draft => {
        savedDrafts.push(draft);
        totalDispatches += 1;
        if (failNextSave) {
          failNextSave = false;
          failedStoreDispatches += 1;
          return { ok: false, reason: 'unavailable' };
        }
        return origSave(draft);
      };

      let scopeGate: ReturnType<typeof gateOf> | null = null;
      let scopeFailNext = false;
      const baseAdapter = testAdapter({
        session: () => session,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      });
      const origValidate = baseAdapter.validateScope.bind(baseAdapter);
      const adapter = {
        ...baseAdapter,
        validateScope: async (id: string, signal?: AbortSignal) => {
          if (scopeGate) await scopeGate.promise;
          if (scopeFailNext) {
            scopeFailNext = false;
            throw new Error('scope check failed');
          }
          return origValidate(id, signal);
        },
      };

      let host!: ReturnType<typeof useHostPlatform>;
      let views!: SavedViews;
      let leave!: ReturnType<typeof useLeaveRequest>;
      let openMyMenu!: ReturnType<typeof useMyMenus>['open'];
      let setDirty!: (v: boolean) => void;
      let setPageMounted!: (v: boolean) => void;
      let pageMounted = true;
      let makeUserPanels: (() => void) | null = null;
      let closeUserPanels: (() => boolean) | null = null;
      const trace: string[] = [];

      function PanelBody() {
        const { revision, global: { scopeId } } = useHostPlatform();
        const [state, setState] = useState(() => ({
          value: null as MenuViewPanels | null,
          made: false,
          revision,
          scopeId,
          lifetime: {},
          heldBy: null as string | null,
        }));
        if (state.revision !== revision || state.scopeId !== scopeId) {
          userHasW = false;
          slotHasPanels = false;
          setState({ value: null, made: false, revision, scopeId, lifetime: {}, heldBy: null });
        }
        slotHasPanels = state.heldBy !== null || state.made;
        makeUserPanels = () => {
          shownSinceArrival = true;
          userHasW = true;
          slotHasPanels = true;
          scriptedClear = false;
          closedByUser = false;
          onOpenAfterClose = false;
          setState(now => ({ ...now, made: true, value: madePanels }));
        };
        closeUserPanels = () => {
          if (!state.made || state.heldBy !== null) return false;
          closedByUser = true;
          onOpenAfterClose = false;
          userHasW = false;
          slotHasPanels = false;
          setState(now => ({ ...now, made: false, value: null, heldBy: null }));
          return true;
        };
        useSavedViewPanels({
          value: state.value,
          lifetime: state.lifetime,
          unsaved: state.made ? 'easy' : null,
          current: () => ({ viewId: state.heldBy, heldBy: state.heldBy, unsaved: state.made ? 'easy' : null }),
          onOpen: (outcome, viewId) => {
            // Oracle 3: W is never gone unless the person chose a view.
            expect(
              userHasW && !personChoseView,
              `Oracle 3 (W replaced by automatic view ${viewId ?? 'null'}) seed=${seed} trace=[${trace.join(',')}]`,
            ).toBe(false);
            // Oracle 4: nothing is handed over automatically while an arrival pick or discard question is asking.
            expect(
              (arrivalPickActive || leave !== null) && !personChoseView,
              `Oracle 4 (automatic view ${viewId ?? 'null'} handed over while asking) seed=${seed} trace=[${trace.join(',')}]`,
            ).toBe(false);
            userHasW = false;
            const nextVal = outcome === 'unreadable' ? null : outcome;
            if (nextVal !== null) shownSinceArrival = true;
            if (closedByUser) onOpenAfterClose = true;
            setState({
              value: nextVal,
              made: false,
              revision,
              scopeId,
              lifetime: {},
              heldBy: viewId ?? null,
            });
          },
          onViewIdChange: (viewId, stored) => {
            if (stored !== undefined) {
              userHasW = false;
              setState(now => ({ ...now, heldBy: viewId, ...(stored ? { made: false } : {}) }));
            }
          },
        });
        return null;
      }

      function Harness() {
        useSavedViewSupport(support);
        const [dirty, keepDirty] = useState(false);
        setDirty = keepDirty;
        useUnsavedGuard(dirty, { leaves: 'address' });
        host = useHostPlatform();
        views = useSavedViews();
        leave = useLeaveRequest();
        openMyMenu = useMyMenus().open;
        const [mounted, setMounted] = useState(true);
        setPageMounted = (v: boolean) => { pageMounted = v; setMounted(v); };
        if (host.route?.menu.id !== 'home') {
          makeUserPanels = null;
          closeUserPanels = null;
          userHasW = false;
          slotHasPanels = false;
          return null;
        }
        if (!mounted) {
          makeUserPanels = null;
          closeUserPanels = null;
          userHasW = false;
          slotHasPanels = false;
          return <ScreenContentLoading />;
        }
        if (host.scope.status !== 'valid') {
          makeUserPanels = null;
          closeUserPanels = null;
          userHasW = false;
          slotHasPanels = false;
          return null;
        }
        return <PanelBody />;
      }

      const mountApp = () => render(
        <I18nProvider>
          <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
            <Harness />
          </PlatformProvider>
        </I18nProvider>,
      );

      window.history.replaceState(null, '', '/?scopeId=MEM');
      let rendered = mountApp();
      await flush();
      await waitFor(() => {
        expect(host.scope.status).toBe('valid');
        expect(views.status).toBe('ready');
      }, { interval: 1, timeout: 1000 });
      await act(async () => { await views.select('saved'); });
      await flush();

      let scopeIdx = 0;
      let sawRefusal = false;
      let sawSave = false;
      let sawRoundTrip = false;
      let sawMyMenuArrival = false;
      let sawNoXArrival = false;
      let sawSecondPick = false;
      let sawQuestionOpen = false;
      let sawQuestionLeave = false;
      let sawQuestionStay = false;
      let sawWDuringRead = false;
      let sawScopeFailPickRetry = false;
      let sawScopeFailPickEnd = false;
      let sawScopeFailPickEndRetry = false;
      let sawDeletedXArrival = false;
      // C8 stage: 0=none, 1=roundTrip(held), 2=renew(held), 3=makePanels(held), 4=listReady, 5=closeMade
      let c8Stage = 0;
      let sawC8Order = false;

      const doMyMenuArrival = async ({ holdList = false, differingAddress = false, failScope = false, deleteX = false, clearX = false, freshRegistry = false }: { holdList?: boolean; differingAddress?: boolean; failScope?: boolean; deleteX?: boolean; clearX?: boolean; freshRegistry?: boolean } = {}) => {
        const curScope = host.global.scopeId ?? SCOPES[scopeIdx]!;
        act(() => { setDirty(false); });
        await flush();
        act(() => { host.navigate('/plain'); });
        await flush();
        if (freshRegistry) {
          rendered.unmount();
          rendered = mountApp();
          await flush();
        }
        if (clearX) {
          window.sessionStorage.clear();
          scriptedSelected = null;
          scriptedClear = true;
        } else if (deleteX && scriptedSelected === 'saved') {
          store.rows.delete('saved');
        }
        if (!pickGate) pickGate = gateOf();
        if (holdList && !listGate) listGate = gateOf();
        if (failScope) {
          scopeGate = gateOf();
          scopeFailNext = true;
        }
        const xStillInStore = scriptedSelected !== null && store.rows.has(scriptedSelected);
        arrivalPickBeforeX = xStillInStore ? scriptedSelected : null;
        if (!xStillInStore) {
          scriptedSelected = null;
          scriptedClear = true;
        }
        givenUpExpectedX = null;
        const myPick = {};
        activeArrivalPick = myPick;
        arrivalPickActive = true;
        arrivalQuestionOpen = false;
        sawScopeFailPickEnd = false;
        markArrival();
        const address = differingAddress ? `/?scopeId=${curScope}&filter=away` : `/?scopeId=${curScope}`;
        act(() => {
          setPageMounted(true);
          openMyMenu?.('home', 'other', address, {
            onOutcome: outcome => {
              if (pickChoseOwner === myPick) {
                personChoseView = false;
                pickChoseOwner = null;
              }
              if (activeArrivalPick !== myPick) return;
              activeArrivalPick = null;
              arrivalPickActive = false;
              if (outcome.ok) {
                scriptedSelected = 'other';
                scriptedClear = false;
                arrivalPickBeforeX = null;
                givenUpExpectedX = null;
              } else if (outcome.reason === 'held') {
                // Discard question is open; Oracle 4 continues watching via `leave !== null`.
                arrivalQuestionOpen = true;
              } else if (outcome.reason === 'cancelled') {
                if (arrivalPickBeforeX !== null) {
                  givenUpExpectedX = arrivalPickBeforeX;
                  arrivalPickBeforeX = null;
                }
              } else {
                scriptedSelected = null;
                scriptedClear = true;
                arrivalPickBeforeX = null;
                givenUpExpectedX = null;
              }
            },
          });
        });
        await flush();
        if (failScope) {
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          await flush();
        }
        sawMyMenuArrival = true;
        if (clearX) sawNoXArrival = true;
        c8Stage = 0;
      };

      const dropPickByAddressWrite = () => {
        if (arrivalPickBeforeX !== null) {
          if (listSucceededEpoch !== arrivalEpoch && currentUrlFilter() !== savedFilterOf(arrivalPickBeforeX)) {
            scriptedClear = true;
            scriptedSelected = null;
            givenUpExpectedX = null;
          } else {
            givenUpExpectedX = arrivalPickBeforeX;
          }
          arrivalPickBeforeX = null;
        }
        activeArrivalPick = null;
        arrivalPickActive = false;
        arrivalQuestionOpen = false;
      };

      const doScopeBack = async (awayInB: boolean) => {
        const curScope = host.global.scopeId ?? SCOPES[scopeIdx]!;
        const curIdx = SCOPES.indexOf(curScope as typeof SCOPES[number]);
        scopeIdx = curIdx >= 0 ? curIdx : 0;
        const bScope = SCOPES[(scopeIdx + 1) % SCOPES.length]!;
        const aScope = SCOPES[scopeIdx]!;
        if (!listGate) listGate = gateOf();
        scopeFailNext = false;
        const sGate = scopeGate;
        scopeGate = null;
        sGate?.release();
        dropPickByAddressWrite();
        markArrival();
        act(() => {
          if (awayInB) setPageMounted(false);
          host.setGlobal({ scopeId: bScope });
        });
        await flush();
        markArrival();
        act(() => {
          if (awayInB) setPageMounted(true);
          host.setGlobal({ scopeId: aScope });
        });
        await flush();
        sawRoundTrip = true;
        c8Stage = 1;
      };

      // Vary the starting trigger across seeds (including round trip + renewal for C8 and My Menu arrival / question for #4880).
      const startMode = seed % 11;
      if (startMode === 0) {
        trace.push('init:renew');
        listGate = gateOf();
        markArrival();
        act(() => { listeners.forEach(l => l()); });
      } else if (startMode === 1) {
        trace.push('init:reload');
        listGate = gateOf();
        markArrival();
        rendered.unmount();
        rendered = mountApp();
      } else if (startMode === 2) {
        trace.push('init:scopeMounted');
        scopeIdx = 1;
        listGate = gateOf();
        markArrival();
        act(() => { host.setGlobal({ scopeId: SCOPES[scopeIdx] }); });
      } else if (startMode === 3) {
        trace.push('init:noScope');
        listGate = gateOf();
        markArrival();
        act(() => { host.setGlobal({ scopeId: null }); });
      } else if (startMode === 4) {
        trace.push('init:myMenuArrival+W');
        await doMyMenuArrival({ holdList: true, differingAddress: true });
        if (makeUserPanels) {
          sawWDuringRead = true;
          act(() => { makeUserPanels?.(); });
        }
      } else if (startMode === 5 || startMode === 6) {
        trace.push('init:myMenuArrival+question');
        await doMyMenuArrival();
        act(() => { setDirty(true); });
        await flush();
        const gate = takePickGate();
        gate?.release();
        await flush();
        if (leave) sawQuestionOpen = true;
      } else if (startMode === 7) {
        trace.push('init:scopeBack+renew+makePanels');
        await doScopeBack(seed % 2 === 0);
        markArrival();
        act(() => { listeners.forEach(l => l()); });
        await flush();
        if (makeUserPanels) {
          act(() => { makeUserPanels?.(); });
          c8Stage = 3;
        } else {
          c8Stage = 2;
        }
      } else if (startMode === 8 || startMode === 9) {
        trace.push('init:c8Ready');
        await doScopeBack(seed % 2 === 0);
        markArrival();
        act(() => { listeners.forEach(l => l()); });
        await flush();
        if (makeUserPanels) {
          act(() => { makeUserPanels?.(); });
          const gate = takeListGate();
          gate?.release();
          await flush();
          if (views.status === 'ready') c8Stage = 4;
        }
      } else {
        trace.push('init:myMenuArrival+scopeFail');
        await doMyMenuArrival({ failScope: true });
      }
      await flush();

      for (let step = 0; step < STEPS; step += 1) {
        const ev = EVENTS[Math.floor(rand() * EVENTS.length)]!;
        trace.push(ev);
        if (ev === 'renew') {
          if (!listGate) listGate = gateOf();
          if (arrivalPickBeforeX !== null) {
            givenUpExpectedX = arrivalPickBeforeX;
            arrivalPickBeforeX = null;
          }
          activeArrivalPick = null;
          arrivalPickActive = false;
          markArrival();
          act(() => { listeners.forEach(l => l()); });
          if (c8Stage === 1) c8Stage = 2;
          else c8Stage = 0;
        } else if (ev === 'changeScopeAway') {
          scopeIdx = (scopeIdx + 1) % SCOPES.length;
          if (!scopeGate) scopeGate = gateOf();
          if (!listGate) listGate = gateOf();
          dropPickByAddressWrite();
          markArrival();
          act(() => {
            setPageMounted(false);
            host.setGlobal({ scopeId: SCOPES[scopeIdx] });
          });
          c8Stage = 0;
        } else if (ev === 'changeScopeMounted') {
          scopeIdx = (scopeIdx + 1) % SCOPES.length;
          scopeFailNext = false;
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          if (!listGate) listGate = gateOf();
          dropPickByAddressWrite();
          markArrival();
          act(() => {
            setPageMounted(true);
            host.setGlobal({ scopeId: SCOPES[scopeIdx] });
          });
          c8Stage = 0;
        } else if (ev === 'scopeBack') {
          await doScopeBack(false);
        } else if (ev === 'scopeAwayBack') {
          await doScopeBack(true);
        } else if (ev === 'noScope') {
          if (!listGate) listGate = gateOf();
          dropPickByAddressWrite();
          markArrival();
          act(() => { host.setGlobal({ scopeId: null }); });
          c8Stage = 0;
        } else if (ev === 'reload') {
          if (!listGate) listGate = gateOf();
          arrivalPickBeforeX = null;
          givenUpExpectedX = null;
          activeArrivalPick = null;
          arrivalPickActive = false;
          if (scriptedSelected !== null && currentUrlFilter() !== savedFilterOf(scriptedSelected)) {
            scriptedClear = true;
            scriptedSelected = null;
          }
          markArrival();
          rendered.unmount();
          rendered = mountApp();
          c8Stage = 0;
        } else if (ev === 'makePanels') {
          if (makeUserPanels) {
            if (pickGate !== null) sawWDuringRead = true;
            act(() => { makeUserPanels?.(); });
            if (c8Stage === 2 && listGate !== null) c8Stage = 3;
          }
        } else if (ev === 'closeMade') {
          if (closeUserPanels) {
            let closed = false;
            act(() => { closed = closeUserPanels?.() ?? false; });
            if (closed && c8Stage === 4) {
              c8Stage = 5;
              sawC8Order = true;
            }
          }
        } else if (ev === 'pick') {
          if (host.scope.status === 'valid' && pageMounted && host.route?.menu.id === 'home') {
            personChoseView = true;
            let outcome!: Awaited<ReturnType<SavedViews['select']>>;
            await act(async () => { outcome = await views.select('saved'); });
            personChoseView = false;
            if (outcome.ok) {
              scriptedSelected = 'saved';
              scriptedClear = false;
              arrivalPickBeforeX = null;
              givenUpExpectedX = null;
              activeArrivalPick = null;
              arrivalPickActive = false;
              c8Stage = 0;
            } else if (outcome.reason !== 'held' && outcome.reason !== 'cancelled') {
              scriptedSelected = null;
              scriptedClear = true;
              arrivalPickBeforeX = null;
              givenUpExpectedX = null;
              activeArrivalPick = null;
              arrivalPickActive = false;
              c8Stage = 0;
            }
          }
        } else if (ev === 'myMenuArrival') {
          if (!leave && scopeGate === null && host.scope.status === 'valid') {
            await doMyMenuArrival({ holdList: rand() < 0.5, differingAddress: rand() < 0.5 });
          }
        } else if (ev === 'myMenuArrivalNoX') {
          if (!leave && scopeGate === null && host.scope.status === 'valid') {
            await doMyMenuArrival({ holdList: rand() < 0.5, differingAddress: rand() < 0.5, clearX: true });
          }
        } else if (ev === 'myMenuArrivalScopeFail') {
          if (!leave && scopeGate === null && host.scope.status === 'valid') {
            await doMyMenuArrival({ failScope: true });
          }
        } else if (ev === 'myMenuArrivalDeletedX') {
          if (!leave && scopeGate === null && host.scope.status === 'valid' && scriptedSelected === 'saved' && store.rows.has('saved')) {
            listOffline = false;
            takeListGate()?.release();
            const failScope = rand() < 0.5;
            await doMyMenuArrival({ holdList: false, failScope, deleteX: true, freshRegistry: failScope });
            await waitFor(() => {
              expect(views.status, `Deleted-X arrival list ready seed=${seed} step=${step}`).toBe('ready');
              expect(host.scope.status, `Deleted-X arrival scope seed=${seed} step=${step}`).toBe(failScope ? 'error' : 'valid');
            }, { interval: 1, timeout: 1000 });
            await flush();
            if (failScope) {
              expect(
                views.readSaveBlocks(),
                `Deleted-X arrival readSaveBlocks seed=${seed} step=${step} failScope=${failScope} trace=[${trace.join(',')}]`,
              ).toEqual([]);
              expect(
                views.startSave().refused,
                `Deleted-X arrival startSave().refused seed=${seed} step=${step} failScope=${failScope} trace=[${trace.join(',')}]`,
              ).toBeNull();
            } else {
              expect(
                views.readSaveBlocks().map(b => (typeof b === 'string' ? b : b.ko)),
                `Deleted-X arrival readSaveBlocks seed=${seed} step=${step} failScope=${failScope} trace=[${trace.join(',')}]`,
              ).toEqual([LOADING_KO]);
              expect(
                views.startSave().refused,
                `Deleted-X arrival startSave().refused seed=${seed} step=${step} failScope=${failScope} trace=[${trace.join(',')}]`,
              ).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
            }
            sawDeletedXArrival = true;
          }
        } else if (ev === 'pickEnd') {
          const gate = takePickGate();
          if (gate) {
            if (arrivalPickActive && host.scope.status === 'error') sawScopeFailPickEnd = true;
            gate.release();
            await flush();
          }
        } else if (ev === 'secondPick') {
          if (host.route?.menu.id === 'home' && host.scope.status === 'valid') {
            const duringArrival = pickGate !== null || leave !== null;
            const curScope = host.global.scopeId ?? SCOPES[scopeIdx]!;
            activeArrivalPick = null;
            arrivalPickActive = false;
            act(() => { openMyMenu?.('home', 'saved', `/?scopeId=${curScope}`); });
            if (duringArrival) {
              sawSecondPick = true;
              if (arrivalPickBeforeX !== null) {
                givenUpExpectedX = arrivalPickBeforeX;
                arrivalPickBeforeX = null;
              }
            }
          }
        } else if (ev === 'dirtyGuard') {
          if (host.route?.menu.id === 'home') act(() => { setDirty(true); });
        } else if (ev === 'questionLeave') {
          if (leave) {
            sawQuestionLeave = true;
            personChoseView = true;
            activeArrivalPick = null;
            arrivalPickActive = false;
            arrivalQuestionOpen = false;
            act(() => { setDirty(false); leave?.confirm(); });
            await flush();
            personChoseView = false;
            scriptedSelected = 'other';
            scriptedClear = false;
            arrivalPickBeforeX = null;
            givenUpExpectedX = null;
          }
        } else if (ev === 'questionStay') {
          if (leave) {
            sawQuestionStay = true;
            activeArrivalPick = null;
            arrivalPickActive = false;
            arrivalQuestionOpen = false;
            act(() => { setDirty(false); leave?.cancel(); });
            if (arrivalPickBeforeX !== null) {
              givenUpExpectedX = arrivalPickBeforeX;
              arrivalPickBeforeX = null;
            }
          }
        } else if (ev === 'scopeEnd') {
          scopeFailNext = false;
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          if (host.global.scopeId === null) {
            activeArrivalPick = null;
            arrivalPickActive = false;
            markArrival();
            act(() => { host.setGlobal({ scopeId: SCOPES[scopeIdx] }); });
            c8Stage = 0;
          } else if (host.scope.status === 'error') {
            if (arrivalPickActive) {
              sawScopeFailPickRetry = true;
              if (sawScopeFailPickEnd) sawScopeFailPickEndRetry = true;
            }
            act(() => { host.retryScope(); });
          }
        } else if (ev === 'scopeFail') {
          if (scopeGate) {
            const gate = scopeGate;
            scopeGate = null;
            scopeFailNext = true;
            gate.release();
          }
        } else if (ev === 'listEnd') {
          listOffline = false;
          const gate = takeListGate();
          gate?.release();
          if (views.status === 'unavailable') act(() => { views.refresh(); });
        } else if (ev === 'listFail') {
          listOffline = true;
          const gate = listGate;
          listGate = null;
          if (gate) gate.release();
          else act(() => { views.refresh(); });
        } else if (ev === 'listRetry') {
          if (views.status === 'unavailable') {
            listOffline = false;
            if (!listGate) listGate = gateOf();
            act(() => { views.refresh(); });
          }
        } else if (ev === 'pageMount') {
          act(() => { setPageMounted(true); });
        }
        await flush();

        if (leave) sawQuestionOpen = true;
        else arrivalQuestionOpen = false;
        if (c8Stage === 3 && listGate === null && !listOffline && views.status === 'ready') {
          c8Stage = 4;
        }

        // Oracle 5 (section 14/15): while the pick is asking on a valid or pending Scope and the slot is empty, saving is refused with the loading reason.
        const pickAskingOnEmpty = (arrivalPickActive || arrivalQuestionOpen) && !slotHasPanels
          && host.route?.menu.id === 'home'
          && (host.scope.status === 'valid' || host.scope.status === 'validating' || host.global.scopeId === null);
        if (pickAskingOnEmpty) {
          expect(
            views.readSaveBlocks().map(b => (typeof b === 'string' ? b : b.ko)),
            `Oracle 5 (pick asking readSaveBlocks) seed=${seed} step=${step} trace=[${trace.join(',')}]`,
          ).toEqual([LOADING_KO]);
          expect(
            views.startSave().refused,
            `Oracle 5 (pick asking startSave().refused) seed=${seed} step=${step} trace=[${trace.join(',')}]`,
          ).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
        }

        // Oracle 2: no refusal without a cause. The harness knows what it answered, so the controller's own status is not asked.
        const settledAndPresent = listGate === null && !listOffline && scopeGate === null && !scopeFailNext && pickGate === null && !leave
          && listSucceededEpoch === arrivalEpoch && host.scope.status === 'valid' && host.global.scopeId !== null && pageMounted && host.route?.menu.id === 'home';
        if (settledAndPresent) {
          expect(
            views.readSaveBlocks(),
            `Oracle 2 (readSaveBlocks) seed=${seed} step=${step} trace=[${trace.join(',')}] scope=${host.global.scopeId}/${host.scope.status}`,
          ).toEqual([]);
          if (givenUpExpectedX !== null) {
            expect(
              views.selected?.view.id ?? null,
              `Given-up arrival kept X seed=${seed} step=${step} trace=[${trace.join(',')}]`,
            ).toBe(givenUpExpectedX);
          }
        }

        const beforeCount = savedDrafts.length;
        // Probe saveAs on many steps (and always after closeMade or myMenuArrivalNoX); skipping some steps lets multi-step orders like makePanels -> listEnd -> closeMade finish before a save re-selects `saved`.
        const runSave = ev === 'closeMade' || ev === 'myMenuArrivalNoX' || rand() < 0.35;
        if (runSave) {
          const hadMadePanels = userHasW;
          let res!: Awaited<ReturnType<SavedViews['saveAs']>>;
          // Exercise both ok and failed store.save answers; check EVERY dispatched draft regardless.
          failNextSave = rand() < 0.3;
          await act(async () => {
            res = await views.saveAs({ name: `walk-${seed}-${step}`, kind: 'menu-view' });
          });
          failNextSave = false;

          if (pickAskingOnEmpty) {
            expect(
              res,
              `Oracle 5 (pick asking saveAs) seed=${seed} step=${step} trace=[${trace.join(',')}]`,
            ).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
          }

          if (settledAndPresent) {
            const isBlocked = !res.ok && res.reason === 'invalid' && 'code' in res && res.code === 'blocked';
            expect(
              isBlocked,
              `Oracle 2 (saveAs blocked) seed=${seed} step=${step} trace=[${trace.join(',')}] res=${JSON.stringify(res)}`,
            ).toBe(false);
          }

          // Oracle 1: no lost panels of an open view. Permission for an empty save holds only while the latest scripted act on the slot was an emptying one.
          const intentionalEmpty = !hadMadePanels && !pickAskingOnEmpty && (scriptedClear || (shownSinceArrival && closedByUser && !onOpenAfterClose && listSucceededEpoch === arrivalEpoch));
          for (let i = beforeCount; i < savedDrafts.length; i += 1) {
            const draft = savedDrafts[i];
            if (draft?.kind === 'menu-view') {
              if (hadMadePanels) {
                expect(
                  draft.panels,
                  `Oracle 1 (made panels must be saved) seed=${seed} step=${step} trace=[${trace.join(',')}]`,
                ).toEqual(madePanels);
              } else if (!intentionalEmpty) {
                expect(
                  draft.panels,
                  `Oracle 1 (null panels) seed=${seed} step=${step} trace=[${trace.join(',')}] scope=${host.global.scopeId}/${host.scope.status} selected=${views.selected?.view.id ?? 'null'}`,
                ).not.toBeNull();
              }
            }
          }

          if (!res.ok && savedDrafts.length === beforeCount) {
            sawRefusal = true;
          } else if (res.ok) {
            const savedEmpty = res.value.view.kind === 'menu-view' && res.value.view.panels === null;
            sawSave = true;
            scriptedClear = false;
            arrivalPickBeforeX = null;
            givenUpExpectedX = null;
            activeArrivalPick = null;
            arrivalPickActive = false;
            // Do not stop at the first save: select the first view again and keep walking.
            personChoseView = true;
            let reselect!: Awaited<ReturnType<SavedViews['select']>>;
            await act(async () => { reselect = await views.select('saved'); });
            personChoseView = false;
            if (reselect.ok) {
              scriptedSelected = 'saved';
              scriptedClear = false;
            } else if (reselect.reason !== 'held' && reselect.reason !== 'cancelled') {
              scriptedSelected = null;
              scriptedClear = true;
            } else if (savedEmpty) {
              scriptedClear = true;
            }
            await flush();
            c8Stage = 0;
          }
        }
      }

      // The orders a review found by hand: the walk has to keep meeting them.
      const [, ...afterRenewal] = trace.join(' ').split('renew');
      if (afterRenewal.some(rest => (rest.split('reload')[0]!.match(/changeScope|scopeBack|scopeAwayBack/g) ?? []).length > 1)) scopeTwiceAfterRenewal += 1;
      if (trace.some(event => event.endsWith('noScope'))) withoutScope += 1;
      if (sawRoundTrip) sequencesWithRoundTrip += 1;
      if (sawC8Order) sequencesWithC8Order += 1;
      if (sawMyMenuArrival) sequencesWithMyMenuArrival += 1;
      if (sawNoXArrival) sequencesWithNoXArrival += 1;
      if (sawSecondPick) sequencesWithSecondPick += 1;
      if (sawQuestionOpen) sequencesWithQuestionOpen += 1;
      if (sawQuestionLeave) sequencesWithQuestionLeave += 1;
      if (sawQuestionStay) sequencesWithQuestionStay += 1;
      if (sawWDuringRead) sequencesWithWDuringRead += 1;
      if (sawScopeFailPickRetry) sequencesWithScopeFailPickRetry += 1;
      if (sawScopeFailPickEndRetry) sequencesWithScopeFailPickEndRetry += 1;
      if (sawDeletedXArrival) sequencesWithDeletedXArrival += 1;

      // End every read and verify this sequence can save cleanly (nobody stays blocked).
      listOffline = false;
      scopeFailNext = false;
      const endPick = takePickGate();
      if (endPick) {
        endPick.release();
        await flush();
      }
      if (leave) {
        act(() => { setDirty(false); leave?.cancel(); });
        await flush();
        if (arrivalPickBeforeX !== null) {
          givenUpExpectedX = arrivalPickBeforeX;
          arrivalPickBeforeX = null;
        }
      } else {
        act(() => { setDirty(false); });
      }
      const endList = listGate;
      listGate = null;
      endList?.release();
      const endScope = scopeGate;
      scopeGate = null;
      endScope?.release();
      await flush();
      act(() => {
        setPageMounted(true);
        if (host.global.scopeId === null) { markArrival(); host.setGlobal({ scopeId: 'MEM' }); }
        else if (host.scope.status === 'error') host.retryScope();
      });
      await flush();
      if (views.status === 'unavailable') {
        act(() => { views.refresh(); });
        await flush();
      }
      await waitFor(() => {
        expect(host.scope.status, `seed=${seed} scope`).toBe('valid');
        expect(views.status, `seed=${seed} views`).toBe('ready');
      }, { interval: 1, timeout: 1000 });
      await flush();

      expect(
        views.readSaveBlocks(),
        `Oracle 2 (final readSaveBlocks) seed=${seed} trace=[${trace.join(',')}]`,
      ).toEqual([]);
      if (givenUpExpectedX !== null) {
        expect(
          views.selected?.view.id ?? null,
          `Given-up arrival kept X (final) seed=${seed} trace=[${trace.join(',')}]`,
        ).toBe(givenUpExpectedX);
      }

      const beforeFinal = savedDrafts.length;
      const hadMadeFinal = userHasW;
      let finalRes!: Awaited<ReturnType<SavedViews['saveAs']>>;
      await act(async () => {
        finalRes = await views.saveAs({ name: `walk-${seed}-final`, kind: 'menu-view' });
      });
      expect(finalRes, `seed=${seed} final save stayed blocked; trace=[${trace.join(',')}]`).toMatchObject({ ok: true });
      const intentionalEmptyFinal = !hadMadeFinal && (scriptedClear || (shownSinceArrival && closedByUser && !onOpenAfterClose && listSucceededEpoch === arrivalEpoch));
      for (let i = beforeFinal; i < savedDrafts.length; i += 1) {
        const draft = savedDrafts[i];
        if (draft?.kind === 'menu-view') {
          if (hadMadeFinal) {
            expect(draft.panels, `seed=${seed} final save lost made panels`).toEqual(madePanels);
          } else if (!intentionalEmptyFinal) {
            expect(draft.panels, `seed=${seed} final save had null panels`).not.toBeNull();
          }
        }
      }
      if (finalRes.ok) sequencesEndingWithSave += 1;

      if (sawRefusal) sequencesWithRefusal += 1;
      if (sawSave) sequencesWithSave += 1;
      rendered.unmount();
    }
  });

  it('met every kind of sequence often enough across all groups', () => {
    const counts = {
      SEEDS, STEPS, sequencesWithRefusal, sequencesWithSave, sequencesEndingWithSave,
      totalDispatches, failedStoreDispatches, scopeTwiceAfterRenewal, withoutScope,
      sequencesWithRoundTrip, sequencesWithC8Order, sequencesWithMyMenuArrival,
      sequencesWithNoXArrival, sequencesWithSecondPick, sequencesWithQuestionOpen, sequencesWithQuestionLeave,
      sequencesWithQuestionStay, sequencesWithWDuringRead, sequencesWithScopeFailPickRetry,
      sequencesWithScopeFailPickEndRetry, sequencesWithDeletedXArrival,
    };
    expect(sequencesWithRefusal).toBeGreaterThan(0);
    expect(sequencesWithSave).toBeGreaterThan(0);
    expect(totalDispatches).toBeGreaterThan(0);
    expect(scopeTwiceAfterRenewal, JSON.stringify(counts)).toBeGreaterThan(5);
    expect(withoutScope).toBeGreaterThan(5);
    expect(sequencesWithRoundTrip).toBeGreaterThan(10);
    expect(sequencesWithC8Order, JSON.stringify(counts)).toBeGreaterThanOrEqual(3);
    expect(sequencesWithMyMenuArrival).toBeGreaterThan(0);
    expect(sequencesWithNoXArrival, JSON.stringify(counts)).toBeGreaterThan(0);
    expect(sequencesWithSecondPick, JSON.stringify(counts)).toBeGreaterThan(0);
    expect(sequencesWithQuestionOpen).toBeGreaterThan(0);
    expect(sequencesWithQuestionLeave, JSON.stringify(counts)).toBeGreaterThanOrEqual(5);
    expect(sequencesWithQuestionStay, JSON.stringify(counts)).toBeGreaterThanOrEqual(5);
    expect(sequencesWithWDuringRead).toBeGreaterThan(0);
    expect(sequencesWithScopeFailPickRetry, JSON.stringify(counts)).toBeGreaterThan(0);
    expect(sequencesWithScopeFailPickEndRetry, JSON.stringify(counts)).toBeGreaterThan(0);
    expect(sequencesWithDeletedXArrival, JSON.stringify(counts)).toBeGreaterThan(0);
    expect(failedStoreDispatches).toBeGreaterThan(0);
    expect(sequencesEndingWithSave).toBe(SEEDS);
  });
});
