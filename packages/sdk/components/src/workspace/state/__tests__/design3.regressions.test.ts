import { afterEach, describe, expect, it, vi } from 'vitest';
import { panelOrder, type FreeBranch, type FreeGroup, type FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { openScopePane, reconcilePane, settlePane } from '../pane';
import { openWorkspace } from '../read';
import { openScope, reconcileWorkspaceDeclaration, settleOpeningRows } from '../scope';
import type { PanelWorkspaceStorage } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type PaneView } from '../store';
import type { Ctx, Viewport, WorkspaceSpec, WorkspaceState } from '../types';
import { readBackedRecord } from './backedRecord';

function createTestStorage(): PanelWorkspaceStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

const group = (panels: string[], active = panels[0]!): FreeGroup => ({ type: 'group', panels, active });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const col = (sizes: number[], ...children: FreeNode[]) => branch('column', sizes, ...children);
const row = (sizes: number[], ...children: FreeNode[]) => branch('row', sizes, ...children);

const vp = (h: number): Viewport => ({ visible: h, fitBaseline: h, oneRow: h });

function makeKeys(tag: string) {
  return { current: `platform:workspace:preference:v2:["u","m","${tag}"]` };
}

function rowHeights(state: WorkspaceState): Array<number | undefined> {
  return state.layout.mode === 'stack' ? state.layout.rows.map((r) => r.px) : [];
}

function allPanelIds(state: WorkspaceState): string[] {
  const ids = state.layout.mode === 'fit'
    ? panelOrder(state.layout.root)
    : state.layout.rows.flatMap((r) => panelOrder(r.node));
  return [...ids].sort();
}

describe('design 3 regressions (#4443)', () => {
  const releases: Array<() => void> = [];
  afterEach(() => {
    while (releases.length) releases.pop()?.();
    vi.useRealTimers();
  });

  it('T-C8a: explicit pick of mode default writes arranged: true and keeps split across author, sibling, and reload on revision', () => {
    vi.useFakeTimers();
    const storage = createTestStorage();
    const keys = makeKeys('tc8a');
    const baseSpec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 'h',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'h', layout: row([50, 50], group(['a']), group(['b'])) },
        { id: 'v', layout: col([50, 50], group(['a']), group(['b'])) },
      ],
    };
    const nextSpec: WorkspaceSpec = {
      ...baseSpec,
      defaultRevision: 'v2',
      presets: [
        { id: 'h', layout: col([50, 50], group(['a']), group(['b'])) },
        { id: 'v', layout: row([50, 50], group(['a']), group(['b'])) },
      ],
    };
    const viewport = vp(900);
    const declaration = { identity: 'v1', ids: baseSpec.panelIds };

    const openedA = openScope({ spec: baseSpec, viewport }, null);
    let viewA: PaneView = {
      rev: 0,
      opening: { scope: null, opened: openedA, viewportSettled: true, at: 0 },
      state: openedA.state,
      caps: null,
      edit: null,
      declaration,
      removedSeq: null,
    };
    const handleA = holdWorkspace(keys, storage, (next) => { viewA = next; });
    releases.push(() => handleA.release());
    handleA.present(viewA, { spec: baseSpec, viewport, keys, writable: true });

    const openedB = openScope({ spec: baseSpec, viewport }, null);
    let viewB: PaneView = {
      rev: 0,
      opening: { scope: null, opened: openedB, viewportSettled: true, at: 0 },
      state: openedB.state,
      caps: null,
      edit: null,
      declaration,
      removedSeq: null,
    };
    const handleB = holdWorkspace(keys, storage, (next) => { viewB = next; });
    releases.push(() => handleB.release());
    handleB.present(viewB, { spec: baseSpec, viewport, keys, writable: true });

    handleA.dispatch([{ type: 'preset', id: 'v' }], () => viewport);
    handleA.dispatch([{ type: 'preset', id: 'h' }], () => viewport);

    // Flush by reading after releasing a check via handle state + JSON round-trip.
    expect(viewA.state.arranged).toBe(true);
    expect(viewB.state.arranged).toBe(true);

    // Durable boundary: let the write deadline pass and read the backing storage while both handles are still held.
    // The store's overlay would answer with the pending dispatch even when nothing was written.
    vi.advanceTimersByTime(300);
    const record = readBackedRecord(storage, keys);
    expect(record.raw, 'saved base record in storage').not.toBeNull();
    expect((record.input as WorkspaceState | null)?.arranged).toBe(true);

    const authorNext = reconcileWorkspaceDeclaration({ state: viewA.state, caps: viewA.caps }, { spec: nextSpec, viewport });
    const siblingNext = reconcileWorkspaceDeclaration({ state: viewB.state, caps: viewB.caps }, { spec: nextSpec, viewport });
    const reloadedNext = openScope({ spec: nextSpec, viewport }, record.input);

    expect(authorNext.state.layout.mode === 'fit' && authorNext.state.layout.root.type === 'branch' && authorNext.state.layout.root.dir).toBe('row');
    expect(siblingNext.state.layout.mode === 'fit' && siblingNext.state.layout.root.type === 'branch' && siblingNext.state.layout.root.dir).toBe('row');
    expect(reloadedNext.state.layout.mode === 'fit' && reloadedNext.state.layout.root.type === 'branch' && reloadedNext.state.layout.root.dir).toBe('row');
  });

  it('T-C8b: default preset id change on a marked following record rebuilds on both live and direct open', () => {
    const v1Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 'base',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'base', layout: row([50, 50], group(['a']), group(['b'])) },
      ],
    };
    const v2Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 'next',
      initialMode: 'fit',
      defaultRevision: 'v2',
      presets: [
        { id: 'base', layout: row([50, 50], group(['a']), group(['b'])) },
        { id: 'next', layout: col([50, 50], group(['a']), group(['b'])) },
      ],
    };
    const viewport = vp(900);
    const v1Opened = openScope({ spec: v1Spec, viewport }, null);
    const v1Bytes = JSON.parse(JSON.stringify(v1Opened.state)) as unknown;

    const liveNext = reconcileWorkspaceDeclaration({ state: v1Opened.state, caps: null }, { spec: v2Spec, viewport });
    const reopenedNext = openScope({ spec: v2Spec, viewport }, v1Bytes);

    expect(liveNext.state.preset).toBe('next');
    expect(reopenedNext.state.preset).toBe('next');
    expect(liveNext.state.layout.mode === 'fit' && liveNext.state.layout.root.type === 'branch' && liveNext.state.layout.root.dir).toBe('column');
    expect(reopenedNext.state.layout.mode === 'fit' && reopenedNext.state.layout.root.type === 'branch' && reopenedNext.state.layout.root.dir).toBe('column');
  });

  it('T-C4: unmeasured Stack bytes settle identically cold and warm (360/360), while untouched no-bytes stays 250/750', () => {
    const spec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'stack',
      defaultRevision: 'v1',
      presets: [
        { id: 'p', layout: col([25, 75], group(['a', 'b'], 'a'), group(['c'])) },
      ],
    };
    const viewport = vp(1000);
    const coldFresh = openScope({ spec, viewport: null }, null);
    const touchedBeforeMeasure = applyCommand(coldFresh.state, { type: 'activate', panelId: 'b' }, { spec, viewport: null });
    const markedBytes = JSON.parse(JSON.stringify(touchedBeforeMeasure)) as Record<string, unknown>;
    const legacyBytes = JSON.parse(JSON.stringify(touchedBeforeMeasure)) as Record<string, unknown>;
    delete legacyBytes.arranged;
    delete legacyBytes.defaultRevision;

    // Untouched no-bytes stays 250/750.
    const freshSettled = settleOpeningRows(coldFresh.state, coldFresh, { spec, viewport });
    expect(rowHeights(freshSettled.state)).toEqual([250, 750]);

    // Marked bytes without px: cold-then-settle === warm === [360, 360].
    const markedCold = openScope({ spec, viewport: null }, markedBytes);
    const markedColdSettled = settleOpeningRows(markedCold.state, markedCold, { spec, viewport });
    const markedWarm = openScope({ spec, viewport }, markedBytes);
    expect(rowHeights(markedColdSettled.state)).toEqual([360, 360]);
    expect(rowHeights(markedWarm.state)).toEqual([360, 360]);

    // Legacy bytes without px: cold-then-settle === warm === [360, 360].
    const legacyCold = openScope({ spec, viewport: null }, legacyBytes);
    const legacyColdSettled = settleOpeningRows(legacyCold.state, legacyCold, { spec, viewport });
    const legacyWarm = openScope({ spec, viewport }, legacyBytes);
    expect(rowHeights(legacyColdSettled.state)).toEqual([360, 360]);
    expect(rowHeights(legacyWarm.state)).toEqual([360, 360]);
  });

  function arrangedFourColumnWithBCAndHiddenD() {
    const baseSpec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c', 'd'],
      primaryId: 'a',
      initialPreset: 'four',
      initialMode: 'fit',
      presets: [
        { id: 'four', layout: row([25, 25, 25, 25], group(['a']), group(['b']), group(['c']), group(['d'])) },
      ],
    };
    const viewport = vp(900);
    const opened = openScope({ spec: baseSpec, viewport }, null);
    // Make it arranged via a boundary resize edit.
    const arranged = applyCommand(opened.state, {
      type: 'engineEdit',
      edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 50000, minimums: [10000, 10000] },
    }, { spec: baseSpec, viewport });
    expect(arranged.arranged).not.toBe(false);
    // B goes away, then C goes away.
    const bAwaySpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'c', 'd'],
      awayIds: new Set(['b']),
    };
    const afterBAway = reconcileWorkspaceDeclaration({ state: arranged, caps: null }, { spec: bAwaySpec, viewport });
    const awaySpec: WorkspaceSpec = {
      ...baseSpec,
      panelIds: ['a', 'd'],
      awayIds: new Set(['b', 'c']),
    };
    const afterAway = reconcileWorkspaceDeclaration(afterBAway, { spec: awaySpec, viewport });
    // Hide D while it is still declared.
    const afterHideD = applyCommand(afterAway.state, { type: 'hide', panelId: 'd' }, { spec: awaySpec, viewport });
    return { awaySpec, baseSpec, viewport, afterHideD };
  }

  it('T-C9a: stale away witness does not block arranged Fit -> Stack conversion or lose panels on return', () => {
    const { awaySpec, baseSpec, viewport, afterHideD } = arrangedFourColumnWithBCAndHiddenD();
    expect(afterHideD.memory?.away?.map((r) => r.panelId)).toEqual(['b', 'c']);
    const toStack = applyCommand(afterHideD, { type: 'mode', mode: 'stack' }, { spec: awaySpec, viewport });
    expect(toStack.layout.mode).toBe('stack');

    for (const order of [['b', 'c'], ['c', 'b']] as const) {
      let current = toStack;
      const declared = new Set(['a', 'd']);
      for (const returningId of order) {
        declared.add(returningId);
        const remainingAway = new Set([...['b', 'c']].filter((id) => !declared.has(id)));
        const nextSpec: WorkspaceSpec = {
          ...baseSpec,
          panelIds: [...declared],
          ...(remainingAway.size ? { awayIds: remainingAway } : {}),
        };
        current = reconcileWorkspaceDeclaration({ state: current, caps: null }, { spec: nextSpec, viewport }).state;
      }
      expect(current.layout.mode).toBe('stack');
      expect(allPanelIds(current)).toEqual(['a', 'b', 'c']);
    }
  });

  it('T-C9b: stale away witness does not block permanent delete of C, preserving B record', () => {
    const { awaySpec, viewport, afterHideD } = arrangedFourColumnWithBCAndHiddenD();
    const deleteSpec: WorkspaceSpec = { ...awaySpec, awayIds: new Set(['b']) };
    const deleted = applyCommand(afterHideD, { type: 'delete', panelId: 'c' }, { spec: deleteSpec, viewport });
    expect(deleted.memory?.away?.some((r) => r.panelId === 'c') ?? false).toBe(false);
    expect(deleted.memory?.away?.some((r) => r.panelId === 'b') ?? false).toBe(true);
    expect(allPanelIds(deleted)).not.toContain('c');
  });

  it('T-C10a: reset on mode default uses declared front tab, exits maximize, shows hidden panels, and follows default', () => {
    const spec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'p', layout: row([50, 50], group(['a', 'b'], 'a'), group(['c'])) },
      ],
    };
    const ctx: Ctx = { spec, viewport: vp(900) };
    const opened = openScope(ctx, null);
    const activeB = applyCommand(opened.state, { type: 'activate', panelId: 'b' }, ctx);
    const hiddenC = applyCommand(activeB, { type: 'hide', panelId: 'c' }, ctx);
    const maxedB = applyCommand(hiddenC, { type: 'maximize', panelId: 'b' }, ctx);
    expect(maxedB.maximized?.panelId).toBe('b');

    const reset = applyCommand(maxedB, { type: 'reset' }, ctx);
    expect(reset.arranged).toBe(false);
    expect(reset.maximized).toBeUndefined();
    expect(allPanelIds(reset)).toEqual(['a', 'b', 'c']);
    const firstGroup = reset.layout.mode === 'fit' && reset.layout.root.type === 'branch' && reset.layout.root.children[0];
    expect(firstGroup && firstGroup.type === 'group' ? firstGroup.active : undefined).toBe('a');
  });

  it('T-C10b: revision rebuild honors newly declared front C when B left, and keeps B when B stayed', () => {
    const v1Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'p', layout: group(['a', 'b'], 'a') },
      ],
    };
    const v2ReplacedSpec: WorkspaceSpec = {
      panelIds: ['a', 'c'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v2',
      presets: [
        { id: 'p', layout: group(['a', 'c'], 'c') },
      ],
    };
    const v2KeptSpec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v2',
      presets: [
        { id: 'p', layout: group(['a', 'b', 'c'], 'c') },
      ],
    };
    const viewport = vp(900);
    const opened = openScope({ spec: v1Spec, viewport }, null);
    const activeB = applyCommand(opened.state, { type: 'activate', panelId: 'b' }, { spec: v1Spec, viewport });

    const replaced = reconcileWorkspaceDeclaration({ state: activeB, caps: null }, { spec: v2ReplacedSpec, viewport });
    expect(replaced.state.layout.mode === 'fit' && replaced.state.layout.root.type === 'group' ? replaced.state.layout.root.active : undefined).toBe('c');

    const kept = reconcileWorkspaceDeclaration({ state: activeB, caps: null }, { spec: v2KeptSpec, viewport });
    // B stays front when B stayed in the group that contained declared front C (if C was in prev group);
    // wait: if C is brand new in v2, prevMatch for C is undefined, so declared front C wins.
    expect(kept.state.layout.mode === 'fit' && kept.state.layout.root.type === 'group' ? kept.state.layout.root.active : undefined).toBe('c');

    // When C already existed in the same group as B and v2 declares C front, B stays front.
    const v1WithCSpec: WorkspaceSpec = {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [
        { id: 'p', layout: group(['a', 'b', 'c'], 'a') },
      ],
    };
    const openedWithC = openScope({ spec: v1WithCSpec, viewport }, null);
    const activeBWithC = applyCommand(openedWithC.state, { type: 'activate', panelId: 'b' }, { spec: v1WithCSpec, viewport });
    const keptExistingC = reconcileWorkspaceDeclaration({ state: activeBWithC, caps: null }, { spec: v2KeptSpec, viewport });
    expect(keptExistingC.state.layout.mode === 'fit' && keptExistingC.state.layout.root.type === 'group' ? keptExistingC.state.layout.root.active : undefined).toBe('b');
  });

  it('T-C13: unmarked Stack record without row px stays stored on revision flush, keeping author, sibling, and reload at 360/360', () => {
    vi.useFakeTimers();
    let writeCount = 0;
    const data = new Map<string, string>();
    const storage: PanelWorkspaceStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        writeCount += 1;
        data.set(key, value);
      },
    };
    const keys = makeKeys('tc13');
    const v1Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 's',
      stackPreset: 's',
      initialMode: 'stack',
      defaultRevision: 'v1',
      presets: [{ id: 's', layout: col([25, 75], group(['a']), group(['b'])) }],
    };
    const v2Spec: WorkspaceSpec = {
      ...v1Spec,
      defaultRevision: 'v2',
      presets: [{ id: 's', layout: col([25, 75], group(['a']), group(['b'])) }],
    };
    const viewport = vp(1000);
    // Seed an unmarked v2 Stack record with rows A and B and no row px.
    data.set(keys.current, JSON.stringify({
      version: 2,
      preset: 's',
      layout: { mode: 'stack', rows: [{ node: group(['a']) }, { node: group(['b']) }] },
    }));
    writeCount = 0;

    // Cold author, warm same-key sibling.
    // overlay-read: seed open through the store, before any hold
    let authorView = openScopePane(readWorkspaceRecord(keys, storage, null).input, { spec: v1Spec, viewport: null }, {
      scope: null,
      at: 0,
      declaration: { identity: 'v1', ids: v1Spec.panelIds },
      removedSeq: null,
    });
    // overlay-read: seed open through the store, before any hold
    let siblingView = openScopePane(readWorkspaceRecord(keys, storage, null).input, { spec: v1Spec, viewport }, {
      scope: null,
      at: 0,
      declaration: { identity: 'v1', ids: v1Spec.panelIds },
      removedSeq: null,
    });
    const authorHandle = holdWorkspace(keys, storage, (next) => { authorView = next; });
    const siblingHandle = holdWorkspace(keys, storage, (next) => { siblingView = next; });
    releases.push(() => authorHandle.release(), () => siblingHandle.release());
    authorHandle.present(authorView, { spec: v1Spec, viewport: null, keys, writable: true });
    siblingHandle.present(siblingView, { spec: v1Spec, viewport, keys, writable: true });

    // Advance declaration revision while the author is cold, present both, and let the 300ms timer flush.
    authorView = reconcilePane(authorView, { spec: v2Spec, viewport: null }, {
      declaration: { identity: 'v2', ids: v2Spec.panelIds },
      declarationChanged: true,
      deleteIds: [],
      removedSeq: null,
      writable: true,
      // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
      readInput: () => readWorkspaceRecord(keys, storage, null).input,
    }).view;
    siblingView = reconcilePane(siblingView, { spec: v2Spec, viewport }, {
      declaration: { identity: 'v2', ids: v2Spec.panelIds },
      declarationChanged: true,
      deleteIds: [],
      removedSeq: null,
      writable: true,
      // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
      readInput: () => readWorkspaceRecord(keys, storage, null).input,
    }).view;
    authorHandle.present(authorView, { spec: v2Spec, viewport: null, keys, writable: true });
    // Mirror React: after author's present notifies sibling, sibling reconciles with incoming v2 declaration before presenting.
    if (siblingView.declaration.identity !== 'v2') {
      siblingView = reconcilePane(siblingView, { spec: v2Spec, viewport }, {
        declaration: { identity: 'v2', ids: v2Spec.panelIds },
        declarationChanged: true,
        deleteIds: [],
        removedSeq: null,
        writable: true,
        // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
        readInput: () => readWorkspaceRecord(keys, storage, null).input,
      }).view;
    }
    siblingHandle.present(siblingView, { spec: v2Spec, viewport, keys, writable: true });
    vi.advanceTimersByTime(300);

    // Measure author after the timer flush.
    const measuredAuthor = settlePane(authorView, { spec: v2Spec, viewport });
    const reloaded = openWorkspace(readBackedRecord(storage, keys).input, { spec: v2Spec, viewport }).state;
    // A queued edit would surface as a write once the handles go; the no-write claim holds through release.
    releases.unshift(() => expect(writeCount, 'writes after release').toBe(0));

    expect(rowHeights(measuredAuthor.state)).toEqual([360, 360]);
    expect(rowHeights(siblingView.state)).toEqual([360, 360]);
    expect(rowHeights(reloaded)).toEqual([360, 360]);
    expect(writeCount).toBe(0);
  });

  it.each(['before', 'after'] as const)(
    'T-C13b (%s deadline): marked following cold rebuild after a real edit writes the owed bytes at the deadline and agrees on author, sibling, and reload',
    (measureAt) => {
    vi.useFakeTimers();
    let writeCount = 0;
    const data = new Map<string, string>();
    const storage: PanelWorkspaceStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        writeCount += 1;
        data.set(key, value);
      },
    };
    const keys = makeKeys('tc13b');
    const v1Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 's',
      stackPreset: 's',
      initialMode: 'stack',
      defaultRevision: 'v1',
      presets: [{ id: 's', layout: col([25, 75], group(['a']), group(['b'])) }],
    };
    const revision = (value: string): WorkspaceSpec => ({
      ...v1Spec,
      defaultRevision: value,
      presets: [{ id: 's', layout: col([25, 75], group(['a']), group(['b'])) }],
    });
    const v2Spec = revision('v2');
    const v3Spec = revision('v3');
    const viewport = vp(1000);
    // Start with a marked following v1 Stack record with rows A and B and no row px.
    const seedBytes = JSON.stringify({
      version: 2,
      preset: 's',
      arranged: false,
      defaultRevision: 'v1',
      layout: { mode: 'stack', rows: [{ node: group(['a']) }, { node: group(['b']) }] },
    });
    data.set(keys.current, seedBytes);

    // overlay-read: seed open through the store, before any hold
    let authorView = openScopePane(readWorkspaceRecord(keys, storage, null).input, { spec: v1Spec, viewport: null }, {
      scope: null,
      at: 0,
      declaration: { identity: 'v1', ids: v1Spec.panelIds },
      removedSeq: null,
    });
    // overlay-read: seed open through the store, before any hold
    let siblingView = openScopePane(readWorkspaceRecord(keys, storage, null).input, { spec: v1Spec, viewport }, {
      scope: null,
      at: 0,
      declaration: { identity: 'v1', ids: v1Spec.panelIds },
      removedSeq: null,
    });
    const authorHandle = holdWorkspace(keys, storage, (next) => { authorView = next; });
    const siblingHandle = holdWorkspace(keys, storage, (next) => { siblingView = next; });
    releases.push(() => authorHandle.release(), () => siblingHandle.release());
    authorHandle.present(authorView, { spec: v1Spec, viewport: null, keys, writable: true });
    siblingHandle.present(siblingView, { spec: v1Spec, viewport, keys, writable: true });

    // A real edit on the author handle (top-bar alignment) mints an edit token and owes bytes; nothing has reached disk yet.
    authorHandle.dispatch([{ type: 'align', edge: 'top', value: 'right' }], () => null);
    // Aligning is not arranging: the edit stays default-following and keeps both Stack rows A and B.
    expect(authorView.state.arranged).toBe(false);
    expect(rowHeights(authorView.state)).toEqual([undefined, undefined]);
    siblingHandle.present(siblingView, { spec: v1Spec, viewport, keys, writable: true });
    // Pre-deadline: the store overlay carries the pending alignment while the physical map still holds the seed.
    // overlay-read: owed snapshot before the deadline: the overlay carries the pending alignment
    const pendingEdit = readWorkspaceRecord(keys, storage, null).input as WorkspaceState | null;
    expect(pendingEdit).not.toBeNull();
    expect(pendingEdit?.shell?.align?.top).toBe('right');
    expect(pendingEdit?.arranged).toBe(false);
    expect(JSON.parse(seedBytes).shell).toBeUndefined();
    expect(data.get(keys.current)).toBe(seedBytes);
    // The activation's write lands at its own deadline before any revision arrives.
    vi.advanceTimersByTime(300);
    const afterEdit = data.get(keys.current)!;
    expect(writeCount).toBe(1);
    expect(afterEdit).not.toBe(seedBytes);

    // Two declaration revisions arrive while the author stays cold; each reconciles and presents both handles.
    const advance = (nextSpec: WorkspaceSpec, identity: string) => {
      const declaration = { identity, ids: nextSpec.panelIds };
      authorView = reconcilePane(authorView, { spec: nextSpec, viewport: null }, {
        declaration,
        declarationChanged: true,
        deleteIds: [],
        removedSeq: null,
        writable: true,
        // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
        readInput: () => readWorkspaceRecord(keys, storage, null).input,
      }).view;
      siblingView = reconcilePane(siblingView, { spec: nextSpec, viewport }, {
        declaration,
        declarationChanged: true,
        deleteIds: [],
        removedSeq: null,
        writable: true,
        // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
        readInput: () => readWorkspaceRecord(keys, storage, null).input,
      }).view;
      authorHandle.present(authorView, { spec: nextSpec, viewport: null, keys, writable: true });
      // Mirror React: after author's present notifies sibling, sibling reconciles with the incoming declaration before presenting.
      if (siblingView.declaration.identity !== identity) {
        siblingView = reconcilePane(siblingView, { spec: nextSpec, viewport }, {
          declaration,
          declarationChanged: true,
          deleteIds: [],
          removedSeq: null,
          writable: true,
          // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
          readInput: () => readWorkspaceRecord(keys, storage, null).input,
        }).view;
      }
      siblingHandle.present(siblingView, { spec: nextSpec, viewport, keys, writable: true });
    };
    advance(v2Spec, 'v2');
    advance(v3Spec, 'v3');

    const measureAuthor = () => {
      authorView = settlePane(authorView, { spec: v3Spec, viewport });
      authorHandle.present(authorView, { spec: v3Spec, viewport, keys, writable: true });
    };
    if (measureAt === 'before') measureAuthor();
    // Owed snapshot right before the deadline, after any measurement: a present replaces the pending payload.
    // overlay-read: owed snapshot before the deadline: the overlay carries the pending edit
    const owed = readWorkspaceRecord(keys, storage, null).input as WorkspaceState;
    expect(owed.arranged).toBe(false);
    expect(owed.defaultRevision).toBe('v3');
    expect(JSON.stringify(owed)).not.toBe(afterEdit);
    // Measured before the deadline the owed rows carry restore heights; measured after, they carry no px.
    const owedHeights = measureAt === 'before' ? [360, 360] : [undefined, undefined];
    expect(rowHeights(owed)).toEqual(owedHeights);

    vi.advanceTimersByTime(300);
    // Physical boundary: read getItem, not the store overlay, before any release can flush.
    const physical = JSON.parse(data.get(keys.current) ?? 'null') as WorkspaceState | null;
    expect(writeCount).toBe(2);
    expect(physical).toEqual(JSON.parse(JSON.stringify(owed)));
    expect(rowHeights(physical!)).toEqual(owedHeights);
    if (measureAt === 'after') measureAuthor();

    const reloaded = openWorkspace(physical, { spec: v3Spec, viewport }).state;

    expect(physical?.arranged).toBe(false);
    expect(physical?.defaultRevision).toBe('v3');
    // The cold rebuild re-declares from v3 and settles both restored rows: author, warm sibling and reload agree
    // on the restore heights, not the preset weights.
    expect(allPanelIds(reloaded)).toEqual(['a', 'b']);
    expect(rowHeights(authorView.state)).toEqual([360, 360]);
    expect(rowHeights(siblingView.state)).toEqual([360, 360]);
    expect(rowHeights(reloaded)).toEqual([360, 360]);
    expect(authorView.state.layout).toEqual(reloaded.layout);
    expect(siblingView.state.layout).toEqual(reloaded.layout);
    },
  );

  it('T-C14: unmarked Fit record with 70/30 split concealed in hiddenLayout stays arranged on revision and restores 70/30 on show', () => {
    vi.useFakeTimers();
    let writeCount = 0;
    const data = new Map<string, string>();
    const storage: PanelWorkspaceStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        writeCount += 1;
        data.set(key, value);
      },
    };
    const keys = makeKeys('tc14');
    const v1Spec: WorkspaceSpec = {
      panelIds: ['a', 'b'],
      primaryId: 'a',
      initialPreset: 'p',
      initialMode: 'fit',
      defaultRevision: 'v1',
      presets: [{ id: 'p', layout: row([50, 50], group(['a']), group(['b'])) }],
    };
    const v2Spec: WorkspaceSpec = {
      ...v1Spec,
      defaultRevision: 'v2',
      presets: [{ id: 'p', layout: row([50, 50], group(['a']), group(['b'])) }],
    };
    const viewport = vp(900);
    // Generate unmarked v2 bytes: start 50/50, resize to 70/30, hide B (concealing 70/30 inside hiddenLayout.base).
    const baseState: WorkspaceState = {
      version: 2,
      preset: 'p',
      layout: { mode: 'fit', root: row([500_000, 500_000], group(['a']), group(['b'])) },
    };
    const resized = applyCommand(baseState, {
      type: 'engineEdit',
      edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 200_000, minimums: [10_000, 10_000] },
    }, { spec: v1Spec, viewport });
    const hidden = applyCommand(resized, { type: 'hide', panelId: 'b' }, { spec: v1Spec, viewport });
    const unmarked = JSON.parse(JSON.stringify(hidden)) as Record<string, unknown>;
    delete unmarked.arranged;
    delete unmarked.defaultRevision;
    data.set(keys.current, JSON.stringify(unmarked));
    writeCount = 0;

    // overlay-read: seed open through the store, before any hold
    let view = openScopePane(readWorkspaceRecord(keys, storage, null).input, { spec: v1Spec, viewport }, {
      scope: null,
      at: 0,
      declaration: { identity: 'v1', ids: v1Spec.panelIds },
      removedSeq: null,
    });
    const handle = holdWorkspace(keys, storage, (next) => { view = next; });
    releases.push(() => handle.release());
    handle.present(view, { spec: v1Spec, viewport, keys, writable: true });
    expect(writeCount).toBe(0);

    // Trigger live revision to v2 and flush.
    view = reconcilePane(view, { spec: v2Spec, viewport }, {
      declaration: { identity: 'v2', ids: v2Spec.panelIds },
      declarationChanged: true,
      deleteIds: [],
      removedSeq: null,
      writable: true,
      // overlay-read: live `readInput` mirror: the reconcile path reads the overlay
      readInput: () => readWorkspaceRecord(keys, storage, null).input,
    }).view;
    handle.present(view, { spec: v2Spec, viewport, keys, writable: true });
    vi.advanceTimersByTime(300);

    // Show B in the live pane and after reload: exact 70/30 geometry must survive.
    const liveShown = applyCommand(view.state, { type: 'show', panelId: 'b' }, { spec: v2Spec, viewport });
    const reloaded = openWorkspace(readBackedRecord(storage, keys).input, { spec: v2Spec, viewport }).state;
    // A queued edit would surface as a write once the handle goes; the no-write claim holds through release.
    releases.unshift(() => expect(writeCount, 'writes after release').toBe(0));
    const reloadedShown = applyCommand(reloaded, { type: 'show', panelId: 'b' }, { spec: v2Spec, viewport });

    const rootSizes = (s: WorkspaceState) =>
      s.layout.mode === 'fit' && s.layout.root.type === 'branch' ? s.layout.root.sizes : null;
    expect(rootSizes(liveShown)).toEqual([700_000, 300_000]);
    expect(rootSizes(reloadedShown)).toEqual([700_000, 300_000]);
    expect(writeCount).toBe(0);
  });
});
