// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, panelOutputRef, spaceId, type MenuViewPanels } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, useUnsavedGuard, type SavedViewPanelsOutcome } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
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
  encode: value => {
    if (value.kind === 'off') return 'off';
    if (value.kind === 'target') return value.value;
    if (value.kind === 'inherit') return null;
    throw new Error(`Unexpected LinkedCopyTarget kind: ${String((value as { kind?: unknown }).kind)}`);
  },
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
let latestSetPage: ReturnType<typeof usePlatform>['setPage'];
let latestMappingItem: string | null;
let latestLeaveRequest: ReturnType<typeof useLeaveRequest>;
let focusCalls: number;
let focusFollowId: string | null;
let localCloseCalls: number;

function Harness({ owner, ready, denied = false, addPeriod, withLocalClose = true, dirty = false }: {
  owner: string;
  ready: boolean;
  denied?: boolean;
  addPeriod: { from: string; to: string } | null;
  withLocalClose?: boolean;
  dirty?: boolean;
}) {
  const { pageParam, setPage } = usePlatform();
  latestPage = pageParam;
  latestSetPage = setPage;
  latestViews = useSavedViews();
  latestLeaveRequest = useLeaveRequest();
  useUnsavedGuard(dirty, { leaves: 'address' });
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
      // Trigger a follow attempt synchronously during focus return when requested to verify suppression.
      if (focusFollowId !== null) latest.followSelection(focusFollowId, true);
    },
    ...(withLocalClose ? { onLocalClose: () => { localCloseCalls += 1; } } : {}),
  };
  function useReadyFact(mappingItem: string | null) {
    latestMappingItem = mappingItem;
    return ready;
  }
  latest = useLinkedCopies(config, {
    localItem,
    addPeriod,
    useFacts: useReadyFact,
    isReady: value => value,
    isDenied: () => denied,
  });
  return <button type="button" data-tick onClick={() => tick(n => n + 1)}>{String(latest.originalItem)}</button>;
}

async function mount(url: string, {
  owner = 'u1:1:MEM',
  ready = true,
  denied = false,
  addPeriod = { from: RANGE.from, to: RANGE.to } as { from: string; to: string } | null,
  savedViews = createFakeSavedViewStore(),
  withLocalClose = true,
  dirty = false,
} = {}) {
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const adapter = testAdapter({ session: () => session });
  await act(async () => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
        <Harness owner={owner} ready={ready} denied={denied} addPeriod={addPeriod} withLocalClose={withLocalClose} dirty={dirty} />
      </PlatformProvider>
    </I18nProvider>,
  ));
  return {
    rerender: async (next: {
      owner?: string;
      ready?: boolean;
      denied?: boolean;
      addPeriod?: { from: string; to: string } | null;
      withLocalClose?: boolean;
      dirty?: boolean;
    }) => {
      await act(async () => root.render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
            <Harness
              owner={next.owner ?? owner}
              ready={next.ready ?? ready}
              denied={next.denied ?? denied}
              addPeriod={'addPeriod' in next ? next.addPeriod ?? null : addPeriod}
              withLocalClose={next.withLocalClose ?? withLocalClose}
              dirty={next.dirty ?? dirty}
            />
          </PlatformProvider>
        </I18nProvider>,
      ));
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  latestMappingItem = null;
  latestLeaveRequest = null;
  focusCalls = 0;
  focusFollowId = 'during-focus';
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
  const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';

  it('derives target/original/mapping state, handles add hold/follow/rejections, and keeps reveal stable', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: true });
    expect(latest.originalItem).toBe('item-a');
    expect(latestMappingItem).toBe('item-a');
    expect(latest.facts).toBe(true);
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
    // localItem is null, comparison is null, original is open via override -> unlinked encodes inherit (null).
    await act(async () => latest.followSelection('item-b', false));
    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalItem).toBeNull();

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
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison).toEqual({ mode: 'hold', time: HELD });
    expect(latestPage('ovr')).toBe('item-x');
    await act(async () => latest.closeComparison());
    expect(latest.comparison).toBeNull();
    expect(latestPage('ovr')).toBe('off');

    // Open local, close local while original is ready keeps target in ovr.
    await act(async () => latest.openLocal('item-y', true));
    await act(async () => latest.closeLocal());
    expect(latestPage('local')).toBeNull();
    expect(latestPage('ovr')).toBe('item-y');

    // Owner change resets comparison back to page state synchronously.
    await act(async () => latest.openLocal('item-z', true));
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    await rerender({ owner: 'u2:1:MEM' });
    expect(latest.comparison).toBeNull();
    expect(latest.originalItem).toBe('item-z');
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
    expect(latest.originalItem).toBe('item-a');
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
    expect(latest.addition).toBeUndefined();

    // Restoring unreadable copy disables addition.
    await act(async () => { expect(await latestViews.select(unreadable.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toEqual({ mode: 'unreadable' });
    expect(latest.addition).toBeUndefined();

    // openLocal while comparison exists keeps comparison and opens original.
    await act(async () => latest.openLocal('item-a', false));
    expect(latest.originalItem).toBe('item-a');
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

    // closeOriginal when comparison exists and target is null writes null to ovr and closes original slot in the v1 graph.
    await act(async () => latest.closeOriginal());
    expect(latest.originalItem).toBeNull();
    expect(latestPage('ovr')).toBeNull();
    await act(async () => latest.follow());
    let closedSave: Awaited<ReturnType<SavedViews['saveAs']>> | undefined;
    await act(async () => {
      closedSave = await latestViews.saveAs({ name: 'ClosedOriginal', kind: 'menu-view' });
    });
    expect(closedSave).toMatchObject({ ok: true });
    if (closedSave?.ok && closedSave.value.view.kind === 'menu-view') {
      expect(closedSave.value.view.panels?.instances.map(i => i.id)).toEqual(['pub', 'copy']);
    }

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

  it('address-derived graph change (3 -> 2 -> 3) invalidates an earlier Save even when address returns to A', async () => {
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
    expect(latest.originalItem).toBe('item-a');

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
    // Passively select an unlinked item (graph 3 -> 2 instances), then return to A (graph 2 -> 3, address back to A).
    await act(async () => latest.followSelection('unlinked', false));
    expect(latest.originalItem).toBeNull();
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    expect(latest.originalItem).toBe('item-a');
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

  it('unchanged same-item reveal keeps the Save lifetime valid', async () => {
    const store = createFakeSavedViewStore();
    await mount(`${BASE}&local=item-a`, { savedViews: store });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(latest.originalItem).toBe('item-a');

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

  it('keeps active reveal promoted after readiness drops', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');
    await rerender({ ready: true });
    expect(latest.revealRequest?.panelId).toBe('orig');
    // Dropping readiness must not revert the committed reveal back to local-panel.
    await rerender({ ready: false });
    expect(latest.revealRequest?.panelId).toBe('orig');
  });

  it('replaces reveal when localItem arrives via URL change without openLocal', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    const firstSeq = latest.revealRequest!.seq;
    await act(async () => latestSetPage({ local: 'item-b' }));
    expect(latest.revealRequest?.panelId).toBe('local-panel');
    expect(latest.revealRequest!.seq).toBeGreaterThan(firstSeq);
  });

  it('handles first held add from an override-only link with no prior reveal', async () => {
    await mount(`${BASE}&ovr=item-a`, { ready: true });
    expect(latest.revealRequest).toBeNull();
    const opened = await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(opened).toBe('copy');
    expect(latest.revealRequest).toEqual({ panelId: 'copy', seq: 1, restoreHidden: true });
  });

  it('suppresses followSelection synchronously during focus return and clears suppression afterwards', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    focusFollowId = 'blocked-during-focus';

    await act(async () => latest.closeOriginal());
    expect(focusCalls).toBe(1);
    expect(latestPage('ovr')).toBe('off');
    focusFollowId = null;
    await act(async () => latest.openLocal('item-b', true));
    await act(async () => latest.followSelection('after-original-close', true));
    expect(latestPage('ovr')).toBe('after-original-close');

    focusFollowId = 'blocked-during-local-focus';
    await act(async () => latest.closeLocal());
    expect(focusCalls).toBe(2);
    expect(latestPage('ovr')).toBe('after-original-close');
    focusFollowId = null;
    await act(async () => latest.followSelection('after-local-close', true));
    expect(latestPage('ovr')).toBe('after-local-close');
  });

  it('resets state across owner A -> B -> A and ignores stale callbacks from B', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(latest.comparison?.mode).toBe('hold');

    await rerender({ owner: 'B' });
    expect(latest.comparison).toBeNull();
    const staleFollowFromB = latest.follow;

    await rerender({ owner: 'A' });
    expect(latest.comparison).toBeNull();
    await act(async () => staleFollowFromB());
    expect(latest.comparison).toBeNull();
  });

  it('preserves exact override and write count across closeComparison, closeOriginal, and closeLocal', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    try {
      await mount(`${BASE}&local=item-a`, { ready: true });
      await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
      await act(async () => latest.followSelection('item-b', true));
      push.mockClear();
      await act(async () => latest.closeComparison());
      expect(latest.comparison).toBeNull();
      expect(latest.originalItem).toBe('item-b');
      expect(latestPage('ovr')).toBe('item-b');
      expect(push).not.toHaveBeenCalled();

      push.mockClear();
      await act(async () => latest.closeOriginal());
      expect(latestPage('ovr')).toBe('off');
      expect(push).toHaveBeenCalledTimes(1);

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

  it('follows unlinked item to inherit when localItem and comparison are both absent', async () => {
    await mount(`${BASE}&ovr=item-a`, { ready: true });
    await act(async () => latest.followSelection('item-unlinked', false));
    expect(latestPage('ovr')).toBeNull();
  });

  it('does not promote pending linked reveal when effective originalItem differs from reveal.itemId', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');

    // Retarget override to item-b so localItem still matches reveal.itemId while originalItem does not.
    await act(async () => latestSetPage({ ovr: 'item-b' }, { replace: true }));
    expect(latest.originalItem).toBe('item-b');
    await rerender({ ready: true });
    expect(latest.revealRequest?.panelId).toBe('local-panel');
  });

  it('retires pending linked reveal on accepted passive followSelection', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');

    // Accepted passive retarget clears restoreLinked in onWritten, so returning to item-a does not re-promote.
    await act(async () => latest.followSelection('item-b', true));
    expect(latestPage('ovr')).toBe('item-b');
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    await rerender({ ready: true });
    expect(latest.revealRequest?.panelId).toBe('local-panel');
  });

  it('defers closeOriginal purge and focus until guarded write acceptance, and runs same-address synchronously', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: true, dirty: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));

    const order: string[] = [];
    const purge = vi.fn((onRemove: () => void) => {
      order.push('purge');
      onRemove();
    });

    // Cancel keeps original open, held copy, address, purge untouched, and focus untouched.
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    expect(purge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);
    await act(async () => latestLeaveRequest!.cancel());
    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalItem).toBe('item-a');
    expect(latest.comparison?.mode).toBe('hold');
    expect(purge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);

    // Confirm runs purge, retires original, preserves held copy, and returns focus.
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.confirm());
    expect(latestPage('ovr')).toBe('item-a');
    expect(order).toEqual(['purge']);
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison?.mode).toBe('hold');
    expect(focusCalls).toBe(1);

    // Same-address close with purge runs synchronously without a leave prompt.
    await rerender({ dirty: false });
    await act(async () => latest.openLocal('item-a', true));
    await act(async () => latestSetPage({ ovr: 'item-a' }, { replace: true }));
    await rerender({ dirty: true });
    const purgeSync = vi.fn((onRemove: () => void) => onRemove());
    expect(latest.originalItem).toBe('item-a');
    await act(async () => latest.closeOriginal(purgeSync));
    expect(latestLeaveRequest).toBeNull();
    expect(purgeSync).toHaveBeenCalledTimes(1);
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison?.mode).toBe('hold');
    expect(focusCalls).toBe(2);
  });

  it('ignores stale closeOriginal confirmation after cancel, owner change, or slot change', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true, dirty: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));

    // Cancel first closeOriginal, then start a second, change owner A -> B, then confirm.
    const firstPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(firstPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.cancel());
    expect(firstPurge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);

    const ownerPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(ownerPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await rerender({ owner: 'B' });
    expect(latest.comparison).toBeNull();
    await act(async () => latestLeaveRequest!.confirm());
    expect(ownerPurge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);
    expect(latest.comparison).toBeNull();
    expect(latest.originalItem).toBe('item-a');

    // Independent owner-only mismatch: panels stays PAGE_PANELS and originalOpen stays true.
    await rerender({ owner: 'C', dirty: false });
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    await rerender({ owner: 'C', dirty: true });
    const ownerOnlyPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(ownerOnlyPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await rerender({ owner: 'D' });
    await act(async () => latestLeaveRequest!.confirm());
    expect(ownerOnlyPurge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);

    // Independent panels-only mismatch: same owner and originalOpen=true, only panels changes via follow().
    await rerender({ owner: 'D', dirty: false });
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    await rerender({ owner: 'D', dirty: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    const panelsPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(panelsPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latest.follow());
    expect(latest.comparison).toEqual({ mode: 'follow' });
    await act(async () => latestLeaveRequest!.confirm());
    expect(panelsPurge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);
    expect(latest.comparison).toEqual({ mode: 'follow' });
    expect(latest.originalItem).toBe('item-a');
  });

  it('skips closeOriginal confirmation when originalOpen changed under the same owner and panels', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true, dirty: true });
    const purge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    const pendingClose = latestLeaveRequest!;

    // Flip originalOpen true -> false via replace while keeping owner='A' and panels=PAGE_PANELS.
    await act(async () => latestSetPage({ ovr: 'off' }, { replace: true }));
    expect(latest.originalItem).toBeNull();
    await rerender({ owner: 'A', ready: true, dirty: true });
    await act(async () => pendingClose.confirm());
    expect(purge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);
  });

  it('writes target=null when closing original with comparison present and override set to off', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true, dirty: true });
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    await act(async () => latest.followSelection('unlinked', false));
    expect(latestPage('ovr')).toBe('off');

    const purge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.confirm());
    expect(latestPage('ovr')).toBeNull();
    expect(purge).toHaveBeenCalledTimes(1);
    expect(latest.originalItem).toBeNull();

    // Closing an already-null original must not strand focus suppression for the next selection.
    await act(async () => latest.followSelection('item-b', true));
    expect(latestPage('ovr')).toBe('item-b');
  });

  it('recheck 1: stale guarded closeOriginal writes nothing when a held copy is added while pending', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true, dirty: true });
    const purge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();

    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    expect(latest.comparison?.mode).toBe('hold');
    await act(async () => latestLeaveRequest!.confirm());

    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalItem).toBe('item-a');
    expect(latestMappingItem).toBe('item-a');
    expect(latest.comparison?.mode).toBe('hold');
    expect(purge).not.toHaveBeenCalled();
    expect(focusCalls).toBe(0);
  });

  it('recheck 2 / G11: same-item reveal preserves Save lifetime for PF, PU, and O- slots', async () => {
    const startDelayedSave = async (store: ReturnType<typeof createFakeSavedViewStore>, name: string) => {
      let resolveSave!: () => void;
      const originalSave = store.save.bind(store);
      vi.spyOn(store, 'save').mockImplementationOnce(draft => {
        const resultPromise = originalSave(draft);
        return new Promise(resolve => { resultPromise.then(result => { resolveSave = () => resolve(result); }); });
      });
      let pending!: Promise<unknown>;
      await act(async () => { pending = latestViews.saveAs({ name, kind: 'menu-view' }); });
      await vi.waitFor(() => expect(resolveSave).toBeDefined());
      return async () => {
        let result: unknown;
        await act(async () => { resolveSave(); result = await pending; });
        return result;
      };
    };

    const unreadable = testSavedView({
      id: 'v-unreadable-save',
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
    const originalOnly = testSavedView({
      id: 'v-orig-only',
      kind: 'menu-view',
      menuId: 'demo',
      menuSchemaVersion: 1,
      context: { from: RANGE.from, to: RANGE.to },
      page: [['local', 'item-a']],
      chartOptions: {},
      layout: null,
      panels: {
        version: 1,
        instances: [
          { id: 'pub', source: { kind: 'declared', panel: 'pub' }, inputs: [], outputs: [] },
          { id: 'orig', source: { kind: 'declared', panel: 'src/view' }, inputs: [], outputs: [] },
        ],
      },
    });
    const store = createFakeSavedViewStore([unreadable, originalOnly]);
    await mount(`${BASE}&local=item-a`, { savedViews: store });

    // PU
    await act(async () => { expect(await latestViews.select(unreadable.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toEqual({ mode: 'unreadable' });
    const finishPU = await startDelayedSave(store, 'SavePU');
    await act(async () => latest.openLocal('item-a', true));
    expect(await finishPU()).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).toBe('SavePU');

    // PF
    await act(async () => { expect(await latestViews.select(unreadable.id)).toMatchObject({ ok: true }); });
    await act(async () => latest.follow());
    expect(latest.comparison).toEqual({ mode: 'follow' });
    const finishPF = await startDelayedSave(store, 'SavePF');
    await act(async () => latest.openLocal('item-a', true));
    expect(await finishPF()).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).toBe('SavePF');

    // O-
    await act(async () => { expect(await latestViews.select(originalOnly.id)).toMatchObject({ ok: true }); });
    expect(latest.comparison).toBeNull();
    expect(latest.originalItem).toBe('item-a');
    const finishO = await startDelayedSave(store, 'SaveO');
    await act(async () => latest.openLocal('item-a', true));
    expect(await finishO()).toMatchObject({ ok: true });
    expect(latestViews.selected?.view.name).toBe('SaveO');
  });

  it('rejects stale closeOriginal after same-turn Hold -> confirm and after owner A -> B -> A', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true, dirty: true });
    const sameTurnPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(sameTurnPurge));
    expect(latestLeaveRequest).not.toBeNull();
    const pendingSameTurn = latestLeaveRequest!;
    await act(async () => {
      latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' });
      pendingSameTurn.confirm();
    });
    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalItem).toBe('item-a');
    expect(latest.comparison?.mode).toBe('hold');
    expect(sameTurnPurge).not.toHaveBeenCalled();

    // Owner A -> B -> A
    await act(async () => latest.closeComparison());
    expect(latest.comparison).toBeNull();
    const abaPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(abaPurge));
    expect(latestLeaveRequest).not.toBeNull();
    const pendingAba = latestLeaveRequest!;
    await rerender({ owner: 'B' });
    await rerender({ owner: 'A' });
    await act(async () => pendingAba.confirm());
    expect(latestPage('ovr')).toBeNull();
    expect(latest.originalItem).toBe('item-a');
    expect(abaPurge).not.toHaveBeenCalled();
  });

  it('defers closeLocal, closeComparison, and openLocal effects until guarded write acceptance', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true, dirty: true });

    // Cancelled closeLocal
    const localPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeLocal(localPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.cancel());
    expect(latestPage('local')).toBe('item-a');
    expect(localPurge).not.toHaveBeenCalled();
    expect(localCloseCalls).toBe(0);
    expect(focusCalls).toBe(0);
    await act(async () => latest.followSelection('item-b', true));
    expect(latestPage('ovr')).toBe('item-b');

    // Cancelled closeComparison when !B (XH)
    await act(async () => latestSetPage({ ovr: null }, { replace: true }));
    await act(async () => latest.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }));
    await act(async () => latest.closeOriginal());
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.confirm());
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison?.mode).toBe('hold');
    expect(latestPage('ovr')).toBe('item-a');

    const copyPurge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeComparison(copyPurge));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.cancel());
    expect(latestPage('ovr')).toBe('item-a');
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison?.mode).toBe('hold');
    expect(copyPurge).not.toHaveBeenCalled();

    // Cancelled openLocal on copy-only A
    const revealBefore = latest.revealRequest;
    await act(async () => latest.openLocal('item-b', true));
    expect(latestLeaveRequest).not.toBeNull();
    await act(async () => latestLeaveRequest!.cancel());
    expect(latestPage('local')).toBe('item-a');
    expect(latestPage('ovr')).toBe('item-a');
    expect(latest.originalItem).toBeNull();
    expect(latest.comparison?.mode).toBe('hold');
    expect(latest.revealRequest).toBe(revealBefore);
  });

  it('rejects a retained followSelection callback after an explicit closeOriginal', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    const staleFollow = latest.followSelection;
    await act(async () => latest.closeOriginal());
    expect(latestPage('ovr')).toBe('off');
    await act(async () => staleFollow('item-b', true));
    expect(latestPage('ovr')).toBe('off');
    expect(latest.originalItem).toBeNull();
  });

  it('does not push when openLocal sees identical owned raw keys under a noncanonical query', async () => {
    await mount('/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00:00:00&to=2026-11-02T00:00:00&local=item-a', { ready: true, dirty: true });
    const push = vi.spyOn(window.history, 'pushState');
    try {
      await act(async () => latest.openLocal('item-a', true));
      expect(latestLeaveRequest).toBeNull();
      expect(push).not.toHaveBeenCalled();
    } finally {
      push.mockRestore();
    }
  });

  it('vetoes guarded closeLocal when keepTarget flips from pending to ready before confirm', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false, dirty: true });
    const purge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeLocal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    await rerender({ ready: true, dirty: true });
    await act(async () => latestLeaveRequest!.confirm());
    expect(latestPage('local')).toBe('item-a');
    expect(latestPage('ovr')).toBeNull();
    expect(purge).not.toHaveBeenCalled();
    expect(localCloseCalls).toBe(0);
  });

  it('vetoes stale closeOriginal when originalOpen flips false via local removal before confirm', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true, dirty: true });
    const purge = vi.fn((onRemove: () => void) => onRemove());
    await act(async () => latest.closeOriginal(purge));
    expect(latestLeaveRequest).not.toBeNull();
    const pendingClose = latestLeaveRequest!;
    await act(async () => latestSetPage({ local: null }, { replace: true }));
    expect(latest.originalItem).toBeNull();
    await act(async () => pendingClose.confirm());
    expect(latestPage('ovr')).toBeNull();
    expect(purge).not.toHaveBeenCalled();
  });

  it('rejects a retained addition.onAdd after readiness is lost or owner changes', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { owner: 'A', ready: true });
    const staleAdd = latest.addition!.onAdd;
    await rerender({ owner: 'A', ready: false });
    expect(await act(async () => staleAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }))).toBeUndefined();
    expect(latest.comparison).toBeNull();

    await rerender({ owner: 'B', ready: true });
    expect(await act(async () => staleAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' }))).toBeUndefined();
    expect(latest.comparison).toBeNull();
  });

  it('rejects followSelection invoked after unmount', async () => {
    await mount(`${BASE}&local=item-a`, { ready: true });
    const detachedFollow = latest.followSelection;
    act(() => root.unmount());
    root = createRoot(host);
    detachedFollow('item-b', true);
    expect(new URLSearchParams(window.location.search).get('ovr')).toBeNull();
  });

  it('rejects a retained followSelection callback after an address change including away-and-back restoring the same bytes', async () => {
    await mount(`${BASE}&local=item-a&ovr=item-b`, { ready: true });
    const staleFollow = latest.followSelection;

    // External address transition to item-c invalidates the retained callback.
    await act(async () => latestSetPage({ ovr: 'item-c' }));
    expect(latestPage('ovr')).toBe('item-c');
    await act(async () => staleFollow('item-a', true));
    expect(latestPage('ovr')).toBe('item-c');

    // Return to exact original bytes (local=item-a, ovr=item-b); callback must stay invalidated.
    await act(async () => latestSetPage({ ovr: 'item-b' }));
    expect(latestPage('ovr')).toBe('item-b');
    await act(async () => staleFollow('item-a', true));
    expect(latestPage('ovr')).toBe('item-b');

    // Rapid passive selections from the same render continue to work.
    await act(async () => {
      latest.followSelection('item-c', true);
      latest.followSelection('item-d', true);
    });
    expect(latestPage('ovr')).toBe('item-d');
  });

  it('clears pending linked reveal on terminal denial while keeping it armed while pending', async () => {
    const { rerender } = await mount(`${BASE}&local=item-a`, { ready: false, denied: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');

    // Terminal denial retires armed reveal so later readiness does not promote it.
    await rerender({ ready: false, denied: true });
    await rerender({ ready: true, denied: false });
    expect(latest.revealRequest?.panelId).toBe('local-panel');

    // Explicit reopen while already denied also clears immediately.
    await rerender({ ready: false, denied: true });
    await act(async () => latest.openLocal('item-a', true));
    await rerender({ ready: true, denied: false });
    expect(latest.revealRequest?.panelId).toBe('local-panel');

    // Pending (ready=false, denied=false) stays armed and promotes when ready arrives.
    await rerender({ ready: false, denied: false });
    await act(async () => latest.openLocal('item-a', true));
    expect(latest.revealRequest?.panelId).toBe('local-panel');
    await rerender({ ready: true, denied: false });
    expect(latest.revealRequest?.panelId).toBe('orig');
  });
});
