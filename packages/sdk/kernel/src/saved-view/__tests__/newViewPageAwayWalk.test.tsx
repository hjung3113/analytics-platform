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
type Event = 'renew' | 'changeScope' | 'scopeEnd' | 'scopeFail' | 'listEnd' | 'listFail' | 'pageMount';
const EVENTS: readonly Event[] = ['renew', 'changeScope', 'scopeEnd', 'scopeFail', 'listEnd', 'listFail', 'pageMount'];

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('page-away random walk (#4745)', () => {
  it('never stores a menu view with null panels while a view with panels is open across 32 seeded sequences', async () => {
    const SEEDS = 32;
    const STEPS = 10;
    let sequencesWithRefusal = 0;
    let sequencesWithSave = 0;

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
      const savedDrafts: SavedViewDraft[] = [];

      store.list = async key => {
        if (listGate) await listGate.promise;
        if (listOffline) throw new Error('offline');
        return origList(key);
      };
      store.save = async draft => {
        savedDrafts.push(draft);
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

      function PanelBody() {
        const { revision, global: { scopeId } } = useHostPlatform();
        const [state, setState] = useState(() => ({ value: null as MenuViewPanels | null, revision, scopeId, lifetime: {}, heldBy: null as string | null }));
        if (state.revision !== revision || state.scopeId !== scopeId) {
          setState({ value: null, revision, scopeId, lifetime: {}, heldBy: null });
        }
        useSavedViewPanels({
          value: state.value,
          lifetime: state.lifetime,
          unsaved: null,
          current: () => ({ viewId: state.heldBy, heldBy: state.heldBy, unsaved: null }),
          onOpen: (outcome, viewId) => setState({ value: outcome === 'unreadable' ? null : outcome, revision, scopeId, lifetime: {}, heldBy: viewId ?? null }),
          onViewIdChange: viewId => setState(now => ({ ...now, heldBy: viewId })),
        });
        return null;
      }

      function Harness() {
        useSavedViewSupport(support);
        host = useHostPlatform();
        views = useSavedViews();
        const [mounted, setMounted] = useState(true);
        setPageMounted = setMounted;
        if (!mounted) return <ScreenContentLoading />;
        if (host.scope.status !== 'valid') return null;
        return <PanelBody />;
      }

      window.history.replaceState(null, '', '/?scopeId=MEM');
      render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}><Harness /></PlatformProvider></I18nProvider>);
      await waitFor(() => expect(host.scope.status).toBe('valid'));
      await waitFor(() => expect(views.status).toBe('ready'));
      await act(async () => { await views.select('saved'); });
      await flush();

      let scopeIdx = 0;
      let sawRefusal = false;
      let sawSave = false;
      // Every walk starts from a renewal whose list is held.
      listGate = gateOf();
      act(() => { listeners.forEach(l => l()); });
      await flush();

      const trace: string[] = [];
      for (let step = 0; step < STEPS; step += 1) {
        const ev = EVENTS[Math.floor(rand() * EVENTS.length)]!;
        trace.push(ev);
        if (ev === 'renew') {
          if (!listGate) listGate = gateOf();
          act(() => { listeners.forEach(l => l()); });
        } else if (ev === 'changeScope') {
          scopeIdx = (scopeIdx + 1) % SCOPES.length;
          if (!scopeGate) scopeGate = gateOf();
          if (!listGate) listGate = gateOf();
          act(() => {
            setPageMounted(false);
            host.setGlobal({ scopeId: SCOPES[scopeIdx] });
          });
        } else if (ev === 'scopeEnd') {
          scopeFailNext = false;
          const gate = scopeGate;
          scopeGate = null;
          gate?.release();
          if (host.scope.status === 'error') act(() => { host.retryScope(); });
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
        let res!: Awaited<ReturnType<SavedViews['saveAs']>>;
        await act(async () => {
          res = await views.saveAs({ name: `walk-${seed}-${step}`, kind: 'menu-view' });
        });
        if (!res.ok) {
          sawRefusal = true;
        } else {
          sawSave = true;
          for (let i = beforeCount; i < savedDrafts.length; i += 1) {
            const draft = savedDrafts[i];
            if (draft?.kind === 'menu-view') {
              expect(draft.panels, `seed=${seed} step=${step} trace=[${trace.join(',')}] scope=${host.global.scopeId}/${host.scope.status} selected=${views.selected?.view.id ?? 'null'}`).not.toBeNull();
            }
          }
          // The new view is the open one from here on: the walk is about the way to the first save.
          break;
        }
      }

      if (sawRefusal) sequencesWithRefusal += 1;
      if (sawSave) sequencesWithSave += 1;
      // Release any remaining gates so no promises dangle after cleanup.
      listOffline = false;
      scopeFailNext = false;
      listGate?.release();
      scopeGate?.release();
      await flush();
    }

    expect(sequencesWithRefusal).toBeGreaterThan(0);
    expect(sequencesWithSave).toBeGreaterThan(0);
  });
});
