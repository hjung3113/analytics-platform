// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, panelOutputRef, spaceId, type MenuViewPanels } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, type SavedViewPanelsOutcome } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import {
  restoreLinkedCopyGraph,
  serializeLinkedCopyGraph,
  useLinkedCopies,
  type LinkedCopiesConfig,
  type LinkedCopyAddress,
  type LinkedCopyGraphSpec,
  type LinkedCopySlotState,
} from '../copies';

const SPEC: LinkedCopyGraphSpec = {
  publisher: 'pub',
  original: 'orig',
  copy: 'copy',
  source: 'src/view',
  time: { key: 'time', dimension: 'wall-clock' },
};

const ADDRESS: LinkedCopyAddress<string> = {
  localKey: 'local',
  overrideKey: 'ovr',
  decode: raw => raw === 'off' ? { kind: 'off' } : raw !== null ? { kind: 'target', value: raw } : { kind: 'inherit' },
  encode: value => value.kind === 'off' ? 'off' : value.kind === 'target' ? value.value : null,
};

const RANGE = { shape: 'range' as const, from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const HELD = { dimension: 'wall-clock', selection: RANGE };

describe('serializeLinkedCopyGraph', () => {
  it('returns null for page-derived state with no copy and for unreadable copies', () => {
    expect(serializeLinkedCopyGraph(SPEC, { original: 'page', comparison: null }, { originalOpen: false })).toBeNull();
    expect(serializeLinkedCopyGraph(SPEC, { original: 'page', comparison: null }, { originalOpen: true })).toBeNull();
    expect(serializeLinkedCopyGraph(SPEC, { original: 'open', comparison: { mode: 'unreadable' } }, { originalOpen: true })).toBeNull();
    // With a follow copy present, even original: 'page' serializes a v1 graph.
    expect(serializeLinkedCopyGraph(SPEC, { original: 'page', comparison: { mode: 'follow' } }, { originalOpen: false })).toEqual({
      version: 1,
      instances: [
        { id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] },
        { id: 'copy', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] },
      ],
    });
  });

  it('serializes publisher-only, original-only, follow copy, and hold copy shapes accurately', () => {
    expect(serializeLinkedCopyGraph(SPEC, { original: 'closed', comparison: null }, { originalOpen: false })).toEqual({
      version: 1,
      instances: [{ id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] }],
    });

    expect(serializeLinkedCopyGraph(SPEC, { original: 'open', comparison: null }, { originalOpen: true })).toEqual({
      version: 1,
      instances: [
        { id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] },
        { id: 'orig', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] },
      ],
    });

    expect(serializeLinkedCopyGraph(SPEC, { original: 'closed', comparison: { mode: 'follow' } }, { originalOpen: false })).toEqual({
      version: 1,
      instances: [
        { id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] },
        { id: 'copy', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] },
      ],
    });

    const held = serializeLinkedCopyGraph(SPEC, { original: 'open', comparison: { mode: 'hold', time: HELD } }, { originalOpen: true });
    expect(held).toEqual({
      version: 1,
      instances: [
        {
          id: 'pub',
          source: { kind: 'declared', panel: 'pub' },
          inputs: [],
          outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }],
        },
        { id: 'orig', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] },
        {
          id: 'copy',
          source: { kind: 'declared', panel: 'src/view' },
          inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
          outputs: [],
        },
      ],
    });
  });
});

describe('restoreLinkedCopyGraph', () => {
  const pubNode = (outputs: MenuViewPanels['instances'][number]['outputs'] = []) => ({
    id: 'pub',
    source: { kind: 'declared' as const, panel: 'pub' },
    inputs: [],
    outputs,
  });
  const origNode = { id: 'orig', source: { kind: 'declared' as const, panel: 'src/view' }, inputs: [], outputs: [] };

  it('restores null, unreadable, original-only, closed-only, follow, and valid hold outcomes', () => {
    expect(restoreLinkedCopyGraph(SPEC, null)).toEqual({ original: 'page', comparison: null });
    expect(restoreLinkedCopyGraph(SPEC, 'unreadable')).toEqual({ original: 'page', comparison: { mode: 'unreadable' } });

    expect(restoreLinkedCopyGraph(SPEC, { version: 1, instances: [pubNode()] })).toEqual({
      original: 'closed',
      comparison: null,
    });
    expect(restoreLinkedCopyGraph(SPEC, { version: 1, instances: [pubNode(), origNode] })).toEqual({
      original: 'open',
      comparison: null,
    });
    expect(restoreLinkedCopyGraph(SPEC, {
      version: 1,
      instances: [pubNode(), { id: 'copy', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] }],
    })).toEqual({ original: 'closed', comparison: { mode: 'follow' } });

    const validHold: SavedViewPanelsOutcome = {
      version: 1,
      instances: [
        origNode,
        pubNode([{ key: 'time', dimension: 'wall-clock', shape: 'range' }]),
        {
          id: 'copy',
          source: { kind: 'declared', panel: 'src/view' },
          inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
          outputs: [],
        },
      ],
    };
    expect(restoreLinkedCopyGraph(SPEC, validHold)).toEqual({
      original: 'open',
      comparison: { mode: 'hold', time: HELD },
    });
  });

  it('rejects mismatched sources, extra/invalid inputs, and unresolvable publishers as unreadable (or closed for original)', () => {
    const badOriginalKind = {
      version: 1 as const,
      instances: [pubNode(), { id: 'orig', source: { kind: 'custom' as never, panel: 'src/view' }, inputs: [], outputs: [] }],
    };
    expect(restoreLinkedCopyGraph(SPEC, badOriginalKind)).toEqual({ original: 'closed', comparison: null });

    const badOriginalPanel = {
      version: 1 as const,
      instances: [pubNode(), { id: 'orig', source: { kind: 'declared' as const, panel: 'other/view' }, inputs: [], outputs: [] }],
    };
    expect(restoreLinkedCopyGraph(SPEC, badOriginalPanel)).toEqual({ original: 'closed', comparison: null });

    const cases: { name: string; instances: MenuViewPanels['instances'] }[] = [
      {
        name: 'copy wrong source kind',
        instances: [pubNode(), { id: 'copy', source: { kind: 'custom' as never, panel: 'src/view' }, inputs: [], outputs: [] }],
      },
      {
        name: 'copy wrong source panel',
        instances: [pubNode(), { id: 'copy', source: { kind: 'declared', panel: 'wrong/view' }, inputs: [], outputs: [] }],
      },
      {
        name: 'two inputs',
        instances: [
          pubNode([{ key: 'time', dimension: 'wall-clock', shape: 'range' }]),
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [
              { key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE },
              { key: 'extra', mode: 'follow', from: panelOutputRef('pub', 'time') },
            ],
            outputs: [],
          },
        ],
      },
      {
        name: 'non-hold input',
        instances: [
          pubNode([{ key: 'time', dimension: 'wall-clock', shape: 'range' }]),
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'follow', from: panelOutputRef('pub', 'time') }],
            outputs: [],
          },
        ],
      },
      {
        name: 'wrong input key',
        instances: [
          pubNode([{ key: 'other', dimension: 'wall-clock', shape: 'range' }]),
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'other', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
      {
        name: 'wrong input from even when that publisher exists',
        instances: [
          pubNode([{ key: 'time', dimension: 'wall-clock', shape: 'range' }]),
          { id: 'other', source: { kind: 'declared', panel: 'other' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('other', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
      {
        name: 'missing publisher',
        instances: [
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
      {
        name: 'wrong publisher source kind',
        instances: [
          { id: 'pub', source: { kind: 'custom' as never, panel: 'pub' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
      {
        name: 'wrong publisher source panel',
        instances: [
          { id: 'pub', source: { kind: 'declared', panel: 'other' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
      {
        name: 'publisher missing output',
        instances: [
          pubNode([]),
          {
            id: 'copy',
            source: { kind: 'declared', panel: 'src/view' },
            inputs: [{ key: 'time', mode: 'hold', from: panelOutputRef('pub', 'time'), value: RANGE }],
            outputs: [],
          },
        ],
      },
    ];

    for (const item of cases) {
      expect(restoreLinkedCopyGraph(SPEC, { version: 1, instances: item.instances }), item.name).toEqual({
        original: 'closed',
        comparison: { mode: 'unreadable' },
      });
    }
  });
});

const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({
  id: 'demo.main',
  menuId: 'demo',
  permission,
  requiresScope: true,
  paramKeys: {},
  kinds: [],
  mergeTimeDomain: false,
  context: { time: 'apply' },
});
const menu = testMenu({
  id: 'demo',
  path: '/demo',
  group: groupId('demo'),
  permission,
  requiresScope: true,
  context: contextCapabilities(endpoint.context),
  query: { mode: 'apply', autoApplyDefault: true },
  features: { ...NO_FEATURES, savedView: true },
  pageKeys: ['local', 'ovr'],
  savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['local', 'ovr'] },
  panels: [{
    id: 'pub',
    title: { ko: '발행', en: 'Publisher' },
    grain: 'item',
    endpoints: [endpoint],
    displayInputs: {},
    outputs: [],
    queryInputs: { context: ['scopeId', 'time'], page: [] },
  }],
});
const registry = createRegistry({
  permissions: [permission],
  spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: groupId('demo'), label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [menu],
});

type HookResult = ReturnType<typeof useLinkedCopies<string, boolean>>;

let host: HTMLDivElement;
let root: Root;
let latest: HookResult;
let latestViews: SavedViews;
let latestPage: (key: string) => string | null;
let focusCalls: number;
let localCloseCalls: number;

function Harness({ owner, ready, addPeriod, withLocalClose = true }: {
  owner: string;
  ready: boolean;
  addPeriod: { from: string; to: string } | null;
  withLocalClose?: boolean;
}) {
  const { pageParam } = usePlatform();
  latestPage = pageParam;
  latestViews = useSavedViews();
  const localItem = pageParam('local');
  const [, tick] = useState(0);
  const config: LinkedCopiesConfig<string> = {
    ...SPEC,
    local: 'local-panel',
    originalTitle: { ko: '원본', en: 'Original' },
    address: ADDRESS,
    owner,
    focusReturn: () => {
      focusCalls += 1;
      // Trigger a follow attempt synchronously during focus return to verify suppression.
      latest.followSelection('during-focus', true);
    },
    ...(withLocalClose ? { onLocalClose: () => { localCloseCalls += 1; } } : {}),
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

async function mount(url: string, { owner = 'u1:1:MEM', ready = true, addPeriod = { from: RANGE.from, to: RANGE.to } as { from: string; to: string } | null, savedViews = createFakeSavedViewStore(), withLocalClose = true } = {}) {
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const adapter = testAdapter({ session: () => session });
  await act(async () => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
        <Harness owner={owner} ready={ready} addPeriod={addPeriod} withLocalClose={withLocalClose} />
      </PlatformProvider>
    </I18nProvider>,
  ));
  return {
    rerender: async (next: { owner?: string; ready?: boolean; addPeriod?: { from: string; to: string } | null; withLocalClose?: boolean }) => {
      await act(async () => root.render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
            <Harness owner={next.owner ?? owner} ready={next.ready ?? ready} addPeriod={'addPeriod' in next ? next.addPeriod ?? null : addPeriod} withLocalClose={next.withLocalClose ?? withLocalClose} />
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
  localCloseCalls = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('useLinkedCopies', () => {
  const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00:00:00&to=2026-11-02T00:00:00';

  it('derives target/original/mapping state, handles add hold/follow/rejections, and keeps reveal stable', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: true });
    expect(latest.target).toBe('item-a');
    expect(latest.originalOpen).toBe(true);
    expect(latest.originalItem).toBe('item-a');
    expect(latest.mappingItem).toBe('item-a');
    expect(latest.originalReady).toBe(true);
    expect(latest.revealRequest).toEqual({ panelId: 'local-panel', seq: 1 });

    // Unrelated re-render keeps revealRequest identity stable.
    const firstReveal = latest.revealRequest;
    await act(async () => host.querySelector<HTMLButtonElement>('[data-tick]')!.click());
    expect(latest.revealRequest).toBe(firstReveal);

    // Addition is available when ready + addPeriod + no hold copy.
    expect(latest.addition).toBeDefined();
    expect(latest.addition!.hold).toBe(true);
    expect(latest.addition!.returnsOpened).toBe(true);
    expect(latest.addition!.items).toEqual([{
      id: 'orig',
      title: { ko: '원본', en: 'Original' },
      again: 'hold',
      slots: ['orig', 'copy'],
    }]);
    expect(latest.addition!.toolbarDraft?.(latest.addition!.items[0]!)).toEqual({
      source: 'src/view',
      inputs: { time: RANGE },
    });

    // Wrong source is ignored.
    expect(latest.addition!.onAdd({ source: 'other/view', inputs: { time: RANGE }, mode: 'hold' })).toBeUndefined();
    expect(latest.comparison).toBeNull();

    // Hold with non-range input is ignored.
    expect(latest.addition!.onAdd({ source: 'src/view', inputs: { time: { shape: 'set', values: ['a'] } }, mode: 'hold' })).toBeUndefined();
    expect(latest.comparison).toBeNull();

    // Follow add reveals original and returns original id without creating a copy.
    const openedFollow = await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'follow' }));
    expect(openedFollow).toBe('orig');
    expect(latest.comparison).toBeNull();
    expect(latest.revealRequest).toEqual({ panelId: 'orig', seq: 2, restoreHidden: true });

    // Hold add creates a held copy, opens original, reveals copy, and hides addition.
    const openedHold = await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(openedHold).toBe('copy');
    expect(latest.comparison).toEqual({ mode: 'hold', time: HELD });
    expect(latest.addition).toBeUndefined();
    expect(latest.revealRequest).toEqual({ panelId: 'copy', seq: 3, restoreHidden: true });

    // Follow switches the held copy to follow and re-enables addition.
    await act(async () => latest.follow());
    expect(latest.comparison).toEqual({ mode: 'follow' });
    expect(latest.addition).toBeDefined();

    // Without addPeriod, addition is unavailable.
    await rerender({ addPeriod: null });
    expect(latest.addition).toBeUndefined();
  });

  it('promotes delayed linked reveal only for the same item and never for openLocal(id, false)', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false });
    await act(async () => latest.openLocal('item-a', false));
    expect(latest.revealRequest).toEqual({ panelId: 'local-panel', seq: 2, restoreHidden: true });
    await rerender({ ready: true });
    expect(latest.revealRequest).toEqual({ panelId: 'local-panel', seq: 2, restoreHidden: true });

    // Delayed linked reveal waits for ready, then promotes to orig once.
    await rerender({ ready: false });
    await act(async () => latest.openLocal('item-b', true));
    expect(latest.revealRequest).toEqual({ panelId: 'local-panel', seq: 3, restoreHidden: true });
    await rerender({ ready: true });
    expect(latest.revealRequest).toEqual({ panelId: 'orig', seq: 4, restoreHidden: true });

    // Stale linked reveal is not consumed when localItem moves away before ready returns.
    await rerender({ ready: false });
    await act(async () => latest.openLocal('item-c', true));
    await act(async () => latest.followSelection('item-d', false));
    expect(latestPage('ovr')).toBe('off');
    await rerender({ ready: true });
    expect(latest.revealRequest?.panelId).toBe('local-panel');
  });

  it('covers followSelection, closeLocal, closeOriginal, closeComparison, focusReturn, and owner reset', async () => {
    const { rerender } = await mount(`${BASE}&ovr=item-a`, { ready: true });
    // localItem is null, comparison is null, originalOpen is true via override -> unlinked encodes inherit (null).
    await act(async () => latest.followSelection('item-b', false));
    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalOpen).toBe(false);

    // Neither open nor comparison -> followSelection is a no-op.
    await act(async () => latest.followSelection('item-c', true));
    expect(latestPage('ovr')).toBeNull();

    // Open local item and verify same-item and available=false guards.
    await act(async () => latest.openLocal('item-a', true));
    expect(latestPage('local')).toBe('item-a');
    expect(latestPage('ovr')).toBeNull();
    await act(async () => latest.followSelection('item-a', true));
    expect(latestPage('ovr')).toBeNull();
    await act(async () => latest.followSelection('item-b', true, false));
    expect(latestPage('ovr')).toBeNull();
    await act(async () => latest.followSelection('item-b', true, true));
    expect(latestPage('ovr')).toBe('item-b');

    // Close original with no comparison while localItem is set -> writes off and triggers focusReturn once.
    await act(async () => latest.closeOriginal());
    expect(latestPage('ovr')).toBe('off');
    expect(focusCalls).toBe(1);

    // Close local with not ready and no comparison -> clears override to null and invokes onLocalClose.
    await rerender({ ready: false });
    await act(async () => latest.closeLocal());
    expect(localCloseCalls).toBe(1);
    expect(latestPage('local')).toBeNull();
    expect(latestPage('ovr')).toBeNull();
    expect(focusCalls).toBe(2);

    // Open again, add hold copy, close original (keeps target), close comparison (writes off because original closed & local set).
    await rerender({ ready: true });
    await act(async () => latest.openLocal('item-x', true));
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    await act(async () => latest.closeOriginal());
    expect(latest.originalOpen).toBe(false);
    expect(latest.comparison).toEqual({ mode: 'hold', time: HELD });
    expect(latestPage('ovr')).toBe('item-x');
    await act(async () => latest.closeComparison());
    expect(latest.comparison).toBeNull();
    expect(latestPage('ovr')).toBe('off');

    // Open local, close local while originalReady keeps target in ovr.
    await act(async () => latest.openLocal('item-y', true));
    await act(async () => latest.closeLocal());
    expect(latestPage('local')).toBeNull();
    expect(latestPage('ovr')).toBe('item-y');

    // Add hold copy with target=null (via closeOriginal when ovr is off), verifying nextOverride is null when comparison exists and target is null.
    await act(async () => latest.openLocal('item-z', true));
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    // Owner change resets comparison back to page state synchronously.
    await rerender({ owner: 'u2:1:MEM' });
    expect(latest.comparison).toBeNull();
    expect(latest.originalOpen).toBe(true);
  });

  it('keeps closeComparison override untouched when original is open, and restores saved-view graphs via useSavedViewPanels', async () => {
    const saved = testSavedView({
      id: 'v-hold',
      kind: 'menu-view',
      menuId: 'demo',
      menuSchemaVersion: 1,
      context: { from: RANGE.from, to: RANGE.to },
      page: [['local', 'item-a']],
      chartOptions: {},
      layout: null,
      panels: serializeLinkedCopyGraph(SPEC, { original: 'open', comparison: { mode: 'hold', time: HELD } } satisfies LinkedCopySlotState, { originalOpen: true }),
    });
    await mount(`${BASE}&local=item-a`, { savedViews: createFakeSavedViewStore([saved]) });
    await act(async () => { expect(await latestViews.select(saved.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toEqual({ mode: 'hold', time: HELD });
    expect(latest.originalOpen).toBe(true);
    await act(async () => latest.closeComparison());
    expect(latest.comparison).toBeNull();
    expect(latestPage('ovr')).toBeNull();
  });

  it('does not bind a stale Save response when the working copy graph changes in flight', async () => {
    const store = createFakeSavedViewStore();
    await mount(`${BASE}&local=item-a`, { savedViews: store });
    // Normal Save with unchanged working graph binds the new saved view.
    let normalSave: Awaited<ReturnType<SavedViews['saveAs']>> | undefined;
    await act(async () => {
      normalSave = await latestViews.saveAs({ name: 'Normal', kind: 'menu-view' });
    });
    expect(normalSave).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).toBe('Normal');

    // Now delay Save and mutate the working copy graph while it is in flight.
    let resolveSave!: (value: unknown) => void;
    const originalSave = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementationOnce(draft => new Promise(resolve => {
      resolveSave = (value) => resolve(value as Awaited<ReturnType<typeof originalSave>>);
      void originalSave(draft);
    }));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = latestViews.saveAs({ name: 'Race', kind: 'menu-view' });
    });
    await act(async () => {
      latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' });
    });
    const fakeEntry = {
      view: testSavedView({
        id: 'race-view',
        kind: 'menu-view',
        menuId: 'demo',
        menuSchemaVersion: 1,
        context: { from: RANGE.from, to: RANGE.to },
        page: [['local', 'item-a']],
        chartOptions: {},
        layout: null,
        panels: null,
      }),
      capabilities: { canView: true, canEdit: true, canDelete: true, canShare: true, canSetDefault: true },
    };
    await act(async () => {
      resolveSave({ ok: true, value: fakeEntry });
      await pending;
    });
    // Because the lifetime token rotated when the hold copy was added, the stale Save did not replace the bound selection.
    expect(latestViews.selected?.view.name).toBe('Normal');
    expect(latestViews.selected?.view.id).not.toBe('race-view');
    // Verify the saved view captured the held v1 graph after hold.
    let holdSave: Awaited<ReturnType<SavedViews['saveAs']>> | undefined;
    await act(async () => {
      holdSave = await latestViews.saveAs({ name: 'Held', kind: 'menu-view' });
    });
    expect(holdSave).toMatchObject({ ok: true, value: { view: { panels: { version: 1 } } } });
    if (holdSave?.ok && holdSave.value.view.kind === 'menu-view') {
      expect(holdSave.value.view.panels?.instances.map(i => i.id)).toEqual(['pub', 'orig', 'copy']);
    }
    expect(latestViews.selected?.view.name).toBe('Held');
  });

  it('covers comparison-open local reopen, null-target closeOriginal/closeLocal, unreadable addition, stale owner update, and omitted onLocalClose', async () => {
    const unreadable = testSavedView({
      id: 'v-bad',
      kind: 'menu-view',
      menuId: 'demo',
      menuSchemaVersion: 1,
      context: { from: RANGE.from, to: RANGE.to },
      page: [['local', 'item-a']],
      chartOptions: {},
      layout: null,
      panels: { version: 1, instances: [{ id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] }, { id: 'copy', source: { kind: 'declared', panel: 'wrong/src' }, inputs: [], outputs: [] }] },
    });
    const { rerender } = await mount(`${BASE}`, { savedViews: createFakeSavedViewStore([unreadable]), withLocalClose: false });
    expect(latest.revealRequest).toBeNull();
    expect(latest.originalItem).toBeNull();
    expect(latest.originalReady).toBe(false);

    // Restoring unreadable copy disables addition.
    await act(async () => { expect(await latestViews.select(unreadable.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toEqual({ mode: 'unreadable' });
    expect(latest.addition).toBeUndefined();

    // openLocal while comparison exists keeps comparison and sets original: 'open'.
    await act(async () => latest.openLocal('item-a', false));
    expect(latest.originalOpen).toBe(true);
    expect(latest.comparison).toEqual({ mode: 'unreadable' });

    // Capture a stale follow action from owner u1:1:MEM before switching owner.
    const staleFollow = latest.follow;

    // followSelection writes 'off' with replaceState (never pushState) when comparison exists even if localItem is null.
    await act(async () => latest.closeLocal());
    expect(localCloseCalls).toBe(0);
    expect(latestPage('local')).toBeNull();
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    try {
      await act(async () => latest.followSelection('item-u', false));
      expect(push).not.toHaveBeenCalled();
      expect(replace).toHaveBeenCalled();
      expect(latestPage('ovr')).toBe('off');
    } finally {
      push.mockRestore();
      replace.mockRestore();
    }

    // closeLocal when comparison exists and mappingItem is null encodes inherit (null).
    await act(async () => latest.openLocal('item-a', false));
    await act(async () => latest.followSelection('item-u', false));
    expect(latestPage('ovr')).toBe('off');
    await act(async () => latest.closeLocal());
    expect(latestPage('ovr')).toBeNull();

    // closeOriginal when comparison exists and target is null writes null to ovr.
    await act(async () => latest.closeOriginal());
    expect(latest.originalOpen).toBe(false);
    expect(latestPage('ovr')).toBeNull();

    // Stale follow callback from previous owner is ignored after owner changes.
    await rerender({ owner: 'u9:1:MEM' });
    expect(latest.comparison).toBeNull();
    await act(async () => staleFollow());
    expect(latest.comparison).toBeNull();

    // closeOriginal with comparison === null and localItem === null clears ovr to null.
    await act(async () => latest.closeOriginal());
    expect(latestPage('ovr')).toBeNull();
    expect(focusCalls).toBeGreaterThanOrEqual(1);
  });
});
