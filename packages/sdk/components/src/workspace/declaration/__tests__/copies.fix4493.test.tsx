// @vitest-environment jsdom
// #4493 fix-round witnesses (Finding 4, explicit Open delivery) and mutation-survivor killers for copies.ts.
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, type SavedViewPanelsOutcome } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import {
  restoreLinkedCopyGraph,
  useLinkedCopies,
  type LinkedCopiesConfig,
  type LinkedCopyAddress,
  type LinkedCopyGraphSpec,
} from '../copies';

const SPEC: LinkedCopyGraphSpec = {
  publisher: 'pub',
  original: 'orig',
  copy: 'copy',
  source: 'src/view',
  time: { key: 'time', dimension: 'wall-clock' },
};

const STRICT_ADDRESS: LinkedCopyAddress<string> = {
  localKey: 'local',
  overrideKey: 'ovr',
  decode: raw => raw === 'off' ? { kind: 'off' } : raw !== null ? { kind: 'target', value: raw } : { kind: 'inherit' },
  encode: value => {
    if (value.kind === 'off') return 'off';
    if (value.kind === 'target') return value.value;
    if (value.kind === 'inherit') return null;
    throw new Error(`Unexpected LinkedCopyTarget kind: ${String((value as { kind?: unknown }).kind)}`);
  },
};

const RANGE = { shape: 'range' as const, from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const analytics = menuPermission('analytics:view');
const ping = defineEndpoint<Record<string, never>, string>({
  id: 'demo.ping', menuId: 'demo', permission: analytics, requiresScope: true, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const menu = testMenu({
  id: 'demo', path: '/demo', group: groupId('g'), permission: analytics, requiresScope: true,
  context: contextCapabilities(ping.context),
  query: { mode: 'apply', autoApplyDefault: true },
  pageKeys: ['local', 'ovr'],
  features: { ...NO_FEATURES, savedView: true },
  savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['local', 'ovr'] },
  panels: [{ id: 'pub', title: { ko: '발행', en: 'Pub' }, grain: 'item', endpoints: [ping], displayInputs: {}, outputs: [], queryInputs: { context: ['scopeId', 'time'], page: [] } }],
});
const registry = createRegistry({
  permissions: [analytics],
  spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [menu],
});

type HookResult = ReturnType<typeof useLinkedCopies<string, boolean>>;

let host: HTMLDivElement;
let root: Root;
let latest: HookResult;
let latestViews: SavedViews;
let latestPage: (key: string) => string | null;
let latestSetPage: ReturnType<typeof usePlatform>['setPage'];
let focusCalls: number;
let focusFollowId: string | null;

function Harness({ owner, ready, addPeriod, address = STRICT_ADDRESS, onPageParam }: {
  owner: string;
  ready: boolean;
  addPeriod: { from: string; to: string } | null;
  address?: LinkedCopyAddress<string>;
  onPageParam?: (fn: (key: string) => string | null) => void;
}) {
  const { pageParam, setPage } = usePlatform();
  latestPage = pageParam;
  latestSetPage = setPage;
  onPageParam?.(pageParam);
  latestViews = useSavedViews();
  const localItem = pageParam('local');
  const [, tick] = useState(0);
  const config: LinkedCopiesConfig<string> = {
    ...SPEC,
    local: 'local-panel',
    originalTitle: { ko: '원본', en: 'Original' },
    address,
    owner,
    focusReturn: () => {
      focusCalls += 1;
      if (focusFollowId !== null) latest.followSelection(focusFollowId, true);
    },
  };
  function useReadyFact() { return ready; }
  latest = useLinkedCopies(config, {
    localItem,
    addPeriod,
    useFacts: useReadyFact,
    isReady: value => value,
  });
  return <button type="button" data-tick onClick={() => tick(n => n + 1)}>{String(latest.originalOpen)}</button>;
}

async function mount(url: string, { owner = 'u1:1:MEM', ready = true, addPeriod = { from: RANGE.from, to: RANGE.to } as { from: string; to: string } | null, savedViews = createFakeSavedViewStore() } = {}) {
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const adapter = testAdapter({ session: () => session });
  await act(async () => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
        <Harness owner={owner} ready={ready} addPeriod={addPeriod} />
      </PlatformProvider>
    </I18nProvider>,
  ));
  return {
    rerender: async (next: { owner?: string; ready?: boolean; addPeriod?: { from: string; to: string } | null }) => {
      await act(async () => root.render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
            <Harness owner={next.owner ?? owner} ready={next.ready ?? ready} addPeriod={'addPeriod' in next ? next.addPeriod ?? null : addPeriod} />
          </PlatformProvider>
        </I18nProvider>,
      ));
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  focusCalls = 0;
  focusFollowId = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';

describe('#4493 fix round — useLinkedCopies witnesses & survivor killers', () => {
  it('Finding 4 (G11): address-derived graph change (3 -> 2 -> 3) invalidates an earlier Save even when address returns to A', async () => {
    const unreadable = testSavedView({
      id: 'v-unreadable',
      kind: 'menu-view',
      menuId: 'demo',
      menuSchemaVersion: 1,
      context: { from: RANGE.from, to: RANGE.to },
      page: [['local', 'item-a']],
      chartOptions: {},
      layout: null,
      panels: null,
      panelsUnreadable: true,
    } as Parameters<typeof testSavedView>[0]);
    const store = createFakeSavedViewStore([unreadable]);
    await mount(`${BASE}&local=item-a`, { savedViews: store });

    // Open unreadable view, then Follow again -> page-derived original + follow copy (3 instances).
    await act(async () => { expect(await latestViews.select(unreadable.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toEqual({ mode: 'unreadable' });
    await act(async () => latest.follow());
    expect(latest.comparison).toEqual({ mode: 'follow' });
    expect(latest.originalOpen).toBe(true);

    // Start delayed Save on A.
    let resolveSave!: () => void;
    const originalSave = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementationOnce(draft => {
      const resultPromise = originalSave(draft);
      return new Promise(resolve => {
        resultPromise.then(result => { resolveSave = () => resolve(result); });
      });
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = latestViews.saveAs({ name: 'RaceGraph', kind: 'menu-view' });
    });
    await vi.waitFor(() => expect(resolveSave).toBeDefined());

    const startUrl = window.location.href;
    // Passively select an unlinked item (graph 3 -> 2 instances), then passively select A (graph 2 -> 3, address back to A).
    await act(async () => latest.followSelection('unlinked', false));
    expect(latest.originalOpen).toBe(false);
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    expect(latest.originalOpen).toBe(true);
    expect(latestPage('local')).toBe('item-a');
    expect(latestPage('ovr')).toBeNull();
    const afterUrl = window.location.href;

    let result: unknown;
    await act(async () => {
      resolveSave();
      result = await pending;
    });
    expect(afterUrl).toBe(startUrl);
    expect(result).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).not.toBe('RaceGraph');
  });

  it('Finding 3 control (G11): unchanged same-item reveal keeps the Save lifetime valid', async () => {
    const store = createFakeSavedViewStore();
    await mount(`${BASE}&local=item-a`, { savedViews: store });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(latest.originalOpen).toBe(true);

    let resolveSave!: () => void;
    const originalSave = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementationOnce(draft => {
      const resultPromise = originalSave(draft);
      return new Promise(resolve => {
        resultPromise.then(result => { resolveSave = () => resolve(result); });
      });
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = latestViews.saveAs({ name: 'ControlSave', kind: 'menu-view' });
    });
    await vi.waitFor(() => expect(resolveSave).toBeDefined());

    await act(async () => latest.openLocal('item-a', true));
    await act(async () => {
      resolveSave();
      await pending;
    });
    expect(latestViews.selected?.view.name).toBe('ControlSave');
  });

  it('explicit Open delivery rotates lifetime even when outcome is graph-free null', async () => {
    const pageView = testSavedView({
      id: 'v-page',
      kind: 'menu-view',
      menuId: 'demo',
      menuSchemaVersion: 1,
      context: { from: RANGE.from, to: RANGE.to },
      page: [['local', 'item-a']],
      chartOptions: {},
      layout: null,
      panels: null,
    });
    const store = createFakeSavedViewStore([pageView]);
    await mount(`${BASE}&local=item-a`, { savedViews: store });

    let resolveSave!: () => void;
    const originalSave = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementationOnce(draft => {
      const resultPromise = originalSave(draft);
      return new Promise(resolve => {
        resultPromise.then(result => { resolveSave = () => resolve(result); });
      });
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = latestViews.saveAs({ name: 'BeforeOpen', kind: 'menu-view' });
    });
    await vi.waitFor(() => expect(resolveSave).toBeDefined());

    await act(async () => { await latestViews.select(pageView.id); });
    let result: unknown;
    await act(async () => {
      resolveSave();
      result = await pending;
    });
    expect(result).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).not.toBe('BeforeOpen');
  });

  it('kills promotion-commit survivor (:223): active reveal stays promoted after readiness drops', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');
    await rerender({ ready: true });
    expect(latest.revealRequest?.panelId).toBe('orig');
    // Dropping readiness must not revert the committed reveal back to local-panel.
    await rerender({ ready: false });
    expect(latest.revealRequest?.panelId).toBe('orig');
  });

  it('kills arrival-driven local-item replacement survivor (:216)', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    const firstSeq = latest.revealRequest!.seq;
    // Simulate URL/arrival change without calling openLocal.
    await act(async () => latestSetPage({ local: 'item-b' }));
    expect(latest.revealRequest?.panelId).toBe('local-panel');
    expect(latest.revealRequest!.seq).toBeGreaterThan(firstSeq);
  });

  it('kills first held add from override-only link survivor (:347)', async () => {
    await mount(`${BASE}&ovr=item-a`, { ready: true });
    expect(latest.revealRequest).toBeNull();
    const opened = await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(opened).toBe('copy');
    expect(latest.revealRequest).toEqual({ panelId: 'copy', seq: 1, restoreHidden: true });
  });

  it('kills focus suppression survivors (:250, :268, :300) when opposite slot stays open', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    focusFollowId = 'blocked-during-focus';

    // Close original while local stays open: focusReturn runs and suppresses followSelection synchronously, then clears.
    await act(async () => latest.closeOriginal());
    expect(focusCalls).toBe(1);
    expect(latestPage('ovr')).toBe('off');
    // Suppression must be cleared after closeOriginal returns focus.
    focusFollowId = null;
    await act(async () => latest.openLocal('item-b', true));
    await act(async () => latest.followSelection('after-original-close', true));
    expect(latestPage('ovr')).toBe('after-original-close');

    // Close local while original stays open (ready=true keeps override): focusReturn suppresses then clears.
    focusFollowId = 'blocked-during-local-focus';
    await act(async () => latest.closeLocal());
    expect(focusCalls).toBe(2);
    expect(latestPage('ovr')).toBe('after-original-close');
    focusFollowId = null;
    await act(async () => latest.followSelection('after-local-close', true));
    expect(latestPage('ovr')).toBe('after-local-close');
  });

  it('kills owner reset A -> B -> A survivor (:165) and owner guard (:191)', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(latest.comparison?.mode).toBe('hold');

    await rerender({ owner: 'B' });
    expect(latest.comparison).toBeNull();
    const staleFollowFromB = latest.follow;

    await rerender({ owner: 'A' });
    expect(latest.comparison).toBeNull();
    // A stale action captured under B must not mutate A.
    await act(async () => staleFollowFromB());
    expect(latest.comparison).toBeNull();
  });

  it('kills close override and write-count survivors (:270, :302, :312, :324) with strict Inherit codec (:274, :290)', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    try {
      // Open local with ready=true, add hold copy, close comparison while original is open with non-null ovr.
      await mount(`${BASE}&local=item-a`, { ready: true });
      await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
      await act(async () => latest.followSelection('item-b', true));
      push.mockClear();
      await act(async () => latest.closeComparison());
      expect(latest.comparison).toBeNull();
      expect(latest.originalOpen).toBe(true);
      expect(latestPage('ovr')).toBe('item-b');
      expect(push).not.toHaveBeenCalled();

      // closeOriginal with comparison=null and local=item-a writes 'off' once.
      push.mockClear();
      await act(async () => latest.closeOriginal());
      expect(latestPage('ovr')).toBe('off');
      expect(push).toHaveBeenCalledTimes(1);

      // Reopen local, closeLocal while original is not ready and no comparison -> ovr=null.
      await act(async () => latest.openLocal('item-c', false));
      push.mockClear();
      await act(async () => latest.closeLocal());
      expect(latestPage('local')).toBeNull();
      expect(latestPage('ovr')).toBe('item-c');
      expect(push).toHaveBeenCalledTimes(1);
    } finally {
      push.mockRestore();
    }
  });

  it('restoreLinkedCopyGraph handles unreadable and null outcomes cleanly', () => {
    expect(restoreLinkedCopyGraph(SPEC, null)).toEqual({ original: 'page', comparison: null });
    expect(restoreLinkedCopyGraph(SPEC, 'unreadable' as SavedViewPanelsOutcome)).toEqual({ original: 'page', comparison: { mode: 'unreadable' } });
  });

  it('addition is hidden when addPeriod is missing even if ready and comparison is null (:324)', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true, addPeriod: null });
    expect(latest.addition).toBeUndefined();
  });

  it('follows unlinked item to inherit when localItem and comparison are both absent (:290)', async () => {
    await mount(`${BASE}&ovr=item-a`, { ready: true });
    await act(async () => latest.followSelection('item-unlinked', false));
    expect(latestPage('ovr')).toBeNull();
  });

  it('closeLocal with comparison and null mappingItem encodes inherit strictly (:274)', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    await act(async () => latest.followSelection('unlinked', false));
    expect(latestPage('ovr')).toBe('off');
    await act(async () => latest.closeLocal());
    expect(latestPage('local')).toBeNull();
    expect(latestPage('ovr')).toBeNull();
  });
});
