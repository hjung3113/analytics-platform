import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewDraft, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { ScreenContentLoading, useHostPlatform, useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
    label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
    requiresScope: true, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
    query: { mode: 'apply', autoApplyDefault: true }, pageType: 'analysis', pageKeys: [],
    features: { export: false, savedView: true, annotate: false, compare: false, board: false },
  }],
});

const initialPanels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] },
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
  | 'noScope'
  | 'reload'
  | 'makePanels'
  | 'scopeEnd'
  | 'scopeFail'
  | 'listEnd'
  | 'listFail'
  | 'pageMount';
const EVENTS: readonly Event[] = [
  'renew',
  'changeScopeAway',
  'changeScopeMounted',
  'noScope',
  'reload',
  'makePanels',
  'scopeEnd',
  'scopeFail',
  'listEnd',
  'listFail',
  'pageMount',
];

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('open-view panels missing random walk (#4745, #4868)', () => {
  it('never dispatches a menu view with null panels across 64 seeded sequences, and every sequence can save once reads end', async () => {
    const SEEDS = 64;
    const STEPS = 8;
    let sequencesWithRefusal = 0;
    let sequencesWithSave = 0;
    let sequencesEndingWithSave = 0;
    let totalDispatches = 0;
    let failedStoreDispatches = 0;
    let scopeTwiceAfterRenewal = 0;
    let withoutScope = 0;

    // Independent oracle:
    // Every sequence opens `saved`, which has non-null `initialPanels` (`trend`) and `context: {}`, `page: []`.
    // Conditions never mismatch `saved`, `saved` is never deleted, any user-made panel is non-null (`madePanels`),
    // and any saved copy inherits non-null panels before the walk re-selects `saved`.
    // Therefore this screen ALWAYS has non-null panels to store: EVERY dispatched menu-view draft MUST have
    // `draft.panels !== null`, regardless of whether `store.save` returns ok or fails.
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      cleanup();
      window.sessionStorage.clear();
      const rand = mulberry32(seed);
      const session = testSession(['platform:view']);
      const listeners = new Set<() => void>();
      const store = createFakeSavedViewStore([baseView()]);
      const origList = store.list.bind(store);
      const origSave = store.save.bind(store);
      let listGate: ReturnType<typeof gateOf> | null = null;
      let listOffline = false;
      let failNextSave = false;
      const savedDrafts: SavedViewDraft[] = [];

      store.list = async key => {
        if (listGate) await listGate.promise;
        if (listOffline) throw new Error('offline');
        return origList(key);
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
      let setPageMounted!: (v: boolean) => void;
      let makeUserPanels: (() => void) | null = null;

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
          setState({ value: null, made: false, revision, scopeId, lifetime: {}, heldBy: null });
        }
        makeUserPanels = () => setState(now => ({ ...now, made: true, value: madePanels }));
        useSavedViewPanels({
          value: state.value,
          lifetime: state.lifetime,
          unsaved: state.made ? 'easy' : null,
          current: () => ({ viewId: state.heldBy, heldBy: state.heldBy, unsaved: state.made ? 'easy' : null }),
          onOpen: (outcome, viewId) => setState({
            value: outcome === 'unreadable' ? null : outcome,
            made: false,
            revision,
            scopeId,
            lifetime: {},
            heldBy: viewId ?? null,
          }),
          onViewIdChange: (viewId, stored) => setState(now => ({ ...now, heldBy: viewId, ...(stored ? { made: false } : {}) })),
        });
        return null;
      }

      function Harness() {
        useSavedViewSupport(support);
        host = useHostPlatform();
        views = useSavedViews();
        const [mounted, setMounted] = useState(true);
        setPageMounted = setMounted;
        if (!mounted) {
          makeUserPanels = null;
          return <ScreenContentLoading />;
        }
        if (host.scope.status !== 'valid') {
          makeUserPanels = null;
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
      const trace: string[] = [];

      // Vary the starting trigger across seeds (not always a renewal).
      const startMode = seed % 4;
      if (startMode === 0) {
        trace.push('init:renew');
        listGate = gateOf();
        act(() => { listeners.forEach(l => l()); });
      } else if (startMode === 1) {
        trace.push('init:reload');
        listGate = gateOf();
        rendered.unmount();
        rendered = mountApp();
      } else if (startMode === 2) {
        trace.push('init:scopeMounted');
        scopeIdx = 1;
        listGate = gateOf();
        act(() => { host.setGlobal({ scopeId: SCOPES[scopeIdx] }); });
      } else {
        trace.push('init:noScope');
        listGate = gateOf();
        act(() => { host.setGlobal({ scopeId: null }); });
      }
      await flush();

      for (let step = 0; step < STEPS; step += 1) {
        const ev = EVENTS[Math.floor(rand() * EVENTS.length)]!;
        trace.push(ev);
        if (ev === 'renew') {
          if (!listGate) listGate = gateOf();
          act(() => { listeners.forEach(l => l()); });
        } else if (ev === 'changeScopeAway') {
          scopeIdx = (scopeIdx + 1) % SCOPES.length;
          if (!scopeGate) scopeGate = gateOf();
          if (!listGate) listGate = gateOf();
          act(() => {
            setPageMounted(false);
            host.setGlobal({ scopeId: SCOPES[scopeIdx] });
          });
        } else if (ev === 'changeScopeMounted') {
          scopeIdx = (scopeIdx + 1) % SCOPES.length;
          scopeFailNext = false;
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          if (!listGate) listGate = gateOf();
          act(() => {
            setPageMounted(true);
            host.setGlobal({ scopeId: SCOPES[scopeIdx] });
          });
        } else if (ev === 'noScope') {
          if (!listGate) listGate = gateOf();
          act(() => { host.setGlobal({ scopeId: null }); });
        } else if (ev === 'reload') {
          if (!listGate) listGate = gateOf();
          rendered.unmount();
          rendered = mountApp();
        } else if (ev === 'makePanels') {
          if (makeUserPanels) {
            act(() => { makeUserPanels?.(); });
          }
        } else if (ev === 'scopeEnd') {
          scopeFailNext = false;
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          if (host.global.scopeId === null) {
            act(() => { host.setGlobal({ scopeId: SCOPES[scopeIdx] }); });
          } else if (host.scope.status === 'error') {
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
          const gate = listGate;
          listGate = null;
          gate?.release();
          if (views.status === 'unavailable') act(() => { views.refresh(); });
        } else if (ev === 'listFail') {
          listOffline = true;
          const gate = listGate;
          listGate = null;
          if (gate) gate.release();
          else act(() => { views.refresh(); });
        } else if (ev === 'pageMount') {
          act(() => { setPageMounted(true); });
        }
        await flush();

        const beforeCount = savedDrafts.length;
        // Exercise both ok and failed store.save answers; check EVERY dispatched draft regardless.
        failNextSave = rand() < 0.3;
        let res!: Awaited<ReturnType<SavedViews['saveAs']>>;
        await act(async () => {
          res = await views.saveAs({ name: `walk-${seed}-${step}`, kind: 'menu-view' });
        });
        failNextSave = false;

        for (let i = beforeCount; i < savedDrafts.length; i += 1) {
          const draft = savedDrafts[i];
          if (draft?.kind === 'menu-view') {
            expect(
              draft.panels,
              `seed=${seed} step=${step} trace=[${trace.join(',')}] scope=${host.global.scopeId}/${host.scope.status} selected=${views.selected?.view.id ?? 'null'}`,
            ).not.toBeNull();
          }
        }

        if (!res.ok && savedDrafts.length === beforeCount) {
          sawRefusal = true;
        } else if (res.ok) {
          sawSave = true;
          // Do not stop at the first save: select the first view again and keep walking.
          await act(async () => { await views.select('saved'); });
          await flush();
        }
      }

      // The two orders a review found by hand: the walk has to keep meeting them.
      const [, ...afterRenewal] = trace.join(' ').split('renew');
      if (afterRenewal.some(rest => (rest.split('reload')[0]!.match(/changeScope/g) ?? []).length > 1)) scopeTwiceAfterRenewal += 1;
      if (trace.some(event => event.endsWith('noScope'))) withoutScope += 1;

      // End every read and verify this sequence can save cleanly (nobody stays blocked).
      listOffline = false;
      scopeFailNext = false;
      const endList = listGate;
      listGate = null;
      endList?.release();
      const endScope = scopeGate;
      scopeGate = null;
      endScope?.release();
      await flush();
      act(() => {
        setPageMounted(true);
        if (host.global.scopeId === null) host.setGlobal({ scopeId: 'MEM' });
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

      const beforeFinal = savedDrafts.length;
      let finalRes!: Awaited<ReturnType<SavedViews['saveAs']>>;
      await act(async () => {
        finalRes = await views.saveAs({ name: `walk-${seed}-final`, kind: 'menu-view' });
      });
      expect(finalRes, `seed=${seed} final save stayed blocked; trace=[${trace.join(',')}]`).toMatchObject({ ok: true });
      for (let i = beforeFinal; i < savedDrafts.length; i += 1) {
        const draft = savedDrafts[i];
        if (draft?.kind === 'menu-view') {
          expect(draft.panels, `seed=${seed} final save had null panels`).not.toBeNull();
        }
      }
      if (finalRes.ok) sequencesEndingWithSave += 1;

      if (sawRefusal) sequencesWithRefusal += 1;
      if (sawSave) sequencesWithSave += 1;
      rendered.unmount();
    }

    expect(sequencesWithRefusal).toBeGreaterThan(0);
    expect(sequencesWithSave).toBeGreaterThan(0);
    expect(totalDispatches).toBeGreaterThan(0);
    expect(scopeTwiceAfterRenewal).toBeGreaterThan(5);
    expect(withoutScope).toBeGreaterThan(5);
    expect(failedStoreDispatches).toBeGreaterThan(0);
    expect(sequencesEndingWithSave).toBe(SEEDS);
  });
});
