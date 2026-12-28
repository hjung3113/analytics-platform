// Store-level regression tests for row heights (#3660): flushed waiting edits (N1), opening-scoped fit baseline (N2),
// and drag-to-stored edit ownership (N5).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openScope, reconcileWorkspaceDeclaration, settleWaitingRows } from '../scope';
import { WORKSPACE_WRITE_DELAY_MS } from '../storage';
import { createMemoryHandle, createPaneOwner, holdWorkspace, type PaneView } from '../store';
import type { Command, Viewport, WorkspaceSpec } from '../types';
import { group, rowsIn, specOf, type Declared } from './rowHeightSession';

const upper = group('main', 'tab');
const record = (rows: [node: ReturnType<typeof group>, px: number][], rest: object = {}) =>
  ({ version: 2, preset: 'base', layout: { mode: 'stack', rows: rows.map(([node, px]) => ({ node, px })) }, ...rest });

describe('Decision 1: a measurement never causes a write', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('a consumed waiting edit writes nothing when a measurement arrives, and a next edit stores the settled heights', () => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    const writes: string[] = [];
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); writes.push(value); },
    };
    const d: Declared = { steps: false, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const keys = { current: 'test:d1-consumed-no-write' };
    const initial = record([[upper, 302], [group('third'), 280]], { preferredSeen: { main: 302 } });
    map.set(keys.current, JSON.stringify(initial));

    const observed: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const opened = openScope({ spec, viewport: observed }, initial);
    let view: PaneView = {
      rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
      declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null,
    };
    const handle = holdWorkspace(keys, storage, next => { view = next; }, createPaneOwner());
    const env = (viewport: Viewport | null) => ({ spec, viewport, keys, writable: true });
    handle.present(view, env(observed));
    // Now narrow (viewport null) and reset: 280 !== 215 at lastFit 860, so this is an immediate edit with a waiting row.
    handle.present(view, env(null));
    handle.dispatch([{ type: 'reset' }], () => null);
    expect(view.edit).not.toBeNull();
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(map.get(keys.current)!).layout.rows[1].px).toBeUndefined();

    // First measurement settles in memory only; nothing is written again.
    const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: observed });
    view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
    handle.present(view, env(observed));
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(rowsIn(view.state.layout).map(({ px }) => px)).toEqual([302, 215]);
    expect(JSON.parse(map.get(keys.current)!).layout.rows[1].px).toBeUndefined();

    // A next edit stores the whole arrangement, including the settled 215px height.
    handle.dispatch([{ type: 'activate', panelId: 'tab' }], () => observed);
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(2);
    expect(JSON.parse(map.get(keys.current)!).layout.rows.map((r: { px?: number }) => r.px)).toEqual([302, 215]);
    handle.release();
  });

  it('a consumed waiting edit writes nothing when a measurement arrives after the storage was replaced', () => {
    vi.useFakeTimers();
    const writesB: string[] = [];
    const mapB = new Map<string, string>();
    const storageA = {
      getItem: () => null,
      setItem: () => { throw new Error('quota exceeded'); },
    };
    const storageB = {
      getItem: (key: string) => mapB.get(key) ?? null,
      setItem: (key: string, value: string) => { mapB.set(key, value); writesB.push(value); },
    };
    const d: Declared = { steps: false, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const keys = { current: 'test:d1-retarget' };
    const initial = record([[upper, 302], [group('third'), 280]], { preferredSeen: { main: 302 } });
    const existingInB = record([[upper, 302], [group('third'), 500]], { preferredSeen: { main: 302 } });
    mapB.set(keys.current, JSON.stringify(existingInB));

    const observed: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const opened = openScope({ spec, viewport: null }, initial);
    let view: PaneView = {
      rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
      declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null,
    };
    const handle = holdWorkspace(keys, storageA, next => { view = next; }, createPaneOwner());
    const env = (viewport: Viewport | null) => ({ spec, viewport, keys, writable: true });
    handle.present(view, env(null));
    handle.dispatch([{ type: 'reset' }], () => null);
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(view.edit?.consumed).toBe(true);

    // Replace storage with B, then measure: must not write over B's [302, 500].
    handle.retarget(storageB);
    const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: observed });
    view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
    handle.present(view, env(observed));
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writesB).toHaveLength(0);
    expect(JSON.parse(mapB.get(keys.current)!).layout.rows.map((r: { px?: number }) => r.px)).toEqual([302, 500]);
    handle.release();
  });

  it('a consumed waiting edit writes nothing when a measurement arrives after another window stored a newer arrangement', () => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    const writes: string[] = [];
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); writes.push(value); },
    };
    const d: Declared = { steps: false, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const keys = { current: 'test:d1-other-window' };
    const initial = record([[upper, 302], [group('third'), 280]], { preferredSeen: { main: 302 } });
    map.set(keys.current, JSON.stringify(initial));

    const observed: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const opened = openScope({ spec, viewport: null }, initial);
    let view: PaneView = {
      rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
      declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null,
    };
    const handle = holdWorkspace(keys, storage, next => { view = next; }, createPaneOwner());
    const env = (viewport: Viewport | null) => ({ spec, viewport, keys, writable: true });
    handle.present(view, env(null));
    handle.dispatch([{ type: 'reset' }], () => null);
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(1);

    // Another window writes a newer arrangement [302, 500] directly to storage.
    const newer = record([[upper, 302], [group('third'), 500]], { preferredSeen: { main: 302 } });
    map.set(keys.current, JSON.stringify(newer));

    // First window widens and measures: must not overwrite [302, 500] with [302, 215].
    const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: observed });
    view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
    handle.present(view, env(observed));
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(map.get(keys.current)!).layout.rows.map((r: { px?: number }) => r.px)).toEqual([302, 500]);
    handle.release();
  });

  it('a reopened pane settles waiting rows in memory and has no edit', () => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    const writes: string[] = [];
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); writes.push(value); },
    };
    const d: Declared = { steps: false, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const keys = { current: 'test:d1-reopen' };
    const storedWaiting = {
      version: 2, preset: 'base',
      layout: { mode: 'stack', rows: [{ node: upper, px: 302 }, { node: group('third') }] },
      preferredSeen: { main: 302 },
    };
    map.set(keys.current, JSON.stringify(storedWaiting));

    const openAt = (fitBaseline: number) => {
      const vp: Viewport = { visible: 600, fitBaseline, oneRow: 300 };
      const opened = openScope({ spec, viewport: null }, JSON.parse(map.get(keys.current)!));
      let view: PaneView = {
        rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
        declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null,
      };
      const handle = holdWorkspace(keys, storage, next => { view = next; }, createPaneOwner());
      handle.present(view, { spec, viewport: null, keys, writable: true });
      const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: vp });
      view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
      handle.present(view, { spec, viewport: vp, keys, writable: true });
      vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
      handle.release();
      return { px: rowsIn(view.state.layout).map(({ px }) => px), edit: view.edit };
    };

    expect(openAt(860)).toEqual({ px: [302, 215], edit: null });
    expect(openAt(1240)).toEqual({ px: [302, 310], edit: null });
    expect(writes).toHaveLength(0);
  });

  it('an edit still pending within 300ms is stored with the settled heights', () => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    const writes: string[] = [];
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); writes.push(value); },
    };
    const d: Declared = { steps: false, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const keys = { current: 'test:d1-within-debounce' };
    const initial = record([[upper, 302], [group('third'), 280]], { preferredSeen: { main: 302 } });
    map.set(keys.current, JSON.stringify(initial));

    const observed: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const opened = openScope({ spec, viewport: null }, initial);
    let view: PaneView = {
      rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
      declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null,
    };
    const handle = holdWorkspace(keys, storage, next => { view = next; }, createPaneOwner());
    const env = (viewport: Viewport | null) => ({ spec, viewport, keys, writable: true });
    handle.present(view, env(null));
    handle.dispatch([{ type: 'reset' }], () => null);
    expect(writes).toHaveLength(0);

    // Measurement arrives before the 300ms debounce timer fires.
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS / 2);
    const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: observed });
    view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
    handle.present(view, env(observed));
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(map.get(keys.current)!).layout.rows.map((r: { px?: number }) => r.px)).toEqual([302, 215]);
    handle.release();
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('N2: remembered fit height is scoped to one opening, %s', (_, steps) => {
  afterEach(() => { vi.useRealTimers(); });

  it.each<Command>([{ type: 'reset' }, { type: 'preset', id: 'base' }])('$type in a newly entered scope B waits for B’s own observation (1240 -> 310, 860 -> 215)', command => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    let writeCount = 0;
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); writeCount++; },
    };
    const d: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const savedB = record([[upper, 302], [group('third'), 215]], { preferredSeen: { main: 302 } });
    const keys = { current: `test:n2-${steps}-${command.type}` };
    map.set(`${keys.current}:scopes`, JSON.stringify([['B', JSON.stringify(savedB)]]));

    const runFor = (fitB: number, useStorage: boolean) => {
      map.set(`${keys.current}:scopes`, JSON.stringify([['B', JSON.stringify(savedB)]]));
      writeCount = 0;
      const owner = createPaneOwner();
      let view!: PaneView;
      const handle = useStorage
        ? holdWorkspace(keys, storage, next => { view = next; }, owner)
        : createMemoryHandle(next => { view = next; }, owner);
      const env = (viewport: Viewport | null) => ({ spec, viewport, keys: useStorage ? keys : null, writable: useStorage });

      // Present scope A with fitBaseline 860.
      const vpA: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
      const openA = openScope({ spec, viewport: vpA }, null);
      view = { rev: 1, opening: { scope: 'A', opened: openA, at: 0 }, state: openA.state, edit: null, declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null };
      handle.present(view, env(vpA));

      // Enter scope B without a valid observation.
      const openB = openScope({ spec, viewport: null }, savedB);
      view = { rev: 2, opening: { scope: 'B', opened: openB, own: true, at: 0 }, state: openB.state, edit: null, declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null };
      handle.present(view, env(null));

      // Dispatch reset/preset while scope B has no observation yet.
      handle.dispatch([command], () => null);
      // Must NOT have settled to 215 from scope A's fitBaseline 860; replacing stored 215 by waiting is an edit at once.
      expect(rowsIn(view.state.layout).map(({ px }) => px)).toEqual([302, undefined]);
      expect(view.edit).not.toBeNull();
      vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
      expect(writeCount).toBe(useStorage ? 1 : 0);

      // Now scope B gets its first valid observation.
      const vpB: Viewport = { visible: 600, fitBaseline: fitB, oneRow: 300 };
      const settled = settleWaitingRows({ state: view.state, opened: view.opening.opened }, { spec, viewport: vpB });
      view = { ...view, opening: { ...view.opening, opened: settled.opened }, state: settled.state };
      handle.present(view, env(vpB));
      vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
      handle.release();
      return { px: rowsIn(view.state.layout).map(({ px }) => px), edited: view.edit !== null, writes: writeCount };
    };

    // Scope B observes 1240 -> 1240 / 4 = 310 (waiting write only; measurement writes nothing).
    expect(runFor(1240, true)).toEqual({ px: [302, 310], edited: true, writes: 1 });
    expect(runFor(1240, false)).toEqual({ px: [302, 310], edited: true, writes: 0 });
    // Scope B observes 860 -> 860 / 4 = 215 (still an edit from the unmeasured reset; measurement writes nothing).
    expect(runFor(860, true)).toEqual({ px: [302, 215], edited: true, writes: 1 });
    expect(runFor(860, false)).toEqual({ px: [302, 215], edited: true, writes: 0 });
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('N5: dragging to the stored height makes the arrangement the person’s, %s', (_, steps) => {
  it.each<Command>([
    { type: 'resizeRow', index: 0, px: 900 },
    { type: 'engineEdit', edit: { kind: 'resizeRow', index: 0, heights: [900, 215] } },
  ])('$type removing a limit marks edit ownership so a new defaultLayoutRevision does not overwrite it', command => {
    const d0: Declared = { steps, shown: { third: true }, prefs: { main: 900 }, minimum: 200, revision: 0 };
    const d1: Declared = { ...d0, revision: 1 };
    const spec0 = specOf(d0);
    const spec1 = specOf(d1);
    const vp600: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const vp1000: Viewport = { visible: 1000, fitBaseline: 860, oneRow: 300 };

    for (const useStorage of [false, true]) {
      const map = new Map<string, string>();
      const keys = { current: `test:n5-${steps}-${command.type}` };
      const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
      const opened = openScope({ spec: spec0, viewport: vp600 }, null);
      let view: PaneView = {
        rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
        declaration: { identity: 'd0', ids: spec0.panelIds, defaultLayoutRevision: '0' }, removedSeq: null,
      };
      const handle = useStorage
        ? holdWorkspace(keys, storage, next => { view = next; }, createPaneOwner())
        : createMemoryHandle(next => { view = next; }, createPaneOwner());
      const env = { spec: spec0, viewport: vp1000, keys: useStorage ? keys : null, writable: useStorage };
      handle.present(view, env);

      // Drag row 0 from drawn 600 to stored 900: stored px is still 900, limit is gone.
      handle.dispatch([command], () => vp1000);
      expect(view.edit).not.toBeNull();
      // A new defaultLayoutRevision must NOT overwrite the arrangement.
      const followDefault = !view.opening.opened.hasStoredState && view.edit === null;
      expect(followDefault).toBe(false);
      const reconciled = reconcileWorkspaceDeclaration(
        { state: view.state, opened: view.opening.opened },
        { followsDefault: followDefault, seen: view.state.layout, rowMinimum: spec0.rowMinimum },
        { spec: spec1, viewport: { visible: 650, fitBaseline: 860, oneRow: 300 } },
      );
      expect(rowsIn(reconciled.state.layout).map(({ px }) => px)).toEqual([900, 215]);
      handle.release();
    }
  });

  it('a reset that only recomputes limits is still no edit, so a new defaultLayoutRevision applies', () => {
    const d0: Declared = { steps, shown: { third: true }, prefs: { main: 900 }, minimum: 200, revision: 0 };
    const spec0 = specOf(d0);
    const vp600: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
    const vp1000: Viewport = { visible: 1000, fitBaseline: 860, oneRow: 300 };
    const opened = openScope({ spec: spec0, viewport: vp600 }, null);
    let view: PaneView = {
      rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null,
      declaration: { identity: 'd0', ids: spec0.panelIds, defaultLayoutRevision: '0' }, removedSeq: null,
    };
    const handle = createMemoryHandle(next => { view = next; }, createPaneOwner());
    handle.present(view, { spec: spec0, viewport: vp1000, keys: null, writable: false });
    handle.dispatch([{ type: 'reset' }], () => vp1000);
    expect(view.edit).toBeNull();
    handle.release();
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('FIX6-A: narrow reset before any measurement is kept across leave and reopen, %s', (_, steps) => {
  afterEach(() => { vi.useRealTimers(); });

  it.each(['scopeChange', 'release', 'pagehide'] as const)('keeps reset when leaving via %s before first measurement', leaveBy => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
    };
    const d: Declared = { steps, shown: {}, prefs: {}, minimum: 200, revision: 0 };
    const spec = specOf(d);
    const savedA = record([[upper, 200]]);
    const keys = { current: `test:fix6a-${steps}-${leaveBy}` };
    map.set(`${keys.current}:scopes`, JSON.stringify([['A', JSON.stringify(savedA)]]));

    const owner = createPaneOwner();
    let view!: PaneView;
    const handle = holdWorkspace(keys, storage, next => { view = next; }, owner);
    const env = (viewport: Viewport | null) => ({ spec, viewport, keys, writable: true });

    // Open scope A narrow (no measurement yet) with stored main=200px.
    const openA = openScope({ spec, viewport: null }, savedA);
    view = { rev: 1, opening: { scope: 'A', opened: openA, own: true, at: 0 }, state: openA.state, edit: null, declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null };
    handle.present(view, env(null));

    // Reset while narrow: must be an edit at once.
    handle.dispatch([{ type: 'reset' }], () => null);
    expect(view.edit).not.toBeNull();

    // Leave before any measurement and before debounce timer fires.
    if (leaveBy === 'scopeChange') {
      const openB = openScope({ spec, viewport: null }, null);
      view = { rev: 2, opening: { scope: 'B', opened: openB, own: false, at: 0 }, state: openB.state, edit: null, declaration: { identity: 'd0', ids: spec.panelIds }, removedSeq: null };
      handle.present(view, env(null));
      handle.release();
    } else if (leaveBy === 'release') {
      handle.release();
    } else {
      window.dispatchEvent(new Event('pagehide'));
      handle.release();
    }

    // Reopen scope A from storage in a wide window (fitBaseline 860): reset must be kept, not stale 200px.
    const scopes = new Map<string, string>(JSON.parse(map.get(`${keys.current}:scopes`)!));
    const storedAfter = JSON.parse(scopes.get('A')!);
    if (steps) expect(storedAfter.layout).toEqual({ mode: 'stack' });
    else expect(storedAfter.layout.rows[0].px).toBeUndefined();
    const reopened = openScope({ spec, viewport: { visible: 600, fitBaseline: 860, oneRow: 300 } }, storedAfter);
    // Single automatic row stays without px in storage (never reverts to 200px).
    expect(rowsIn(reopened.state.layout).map(({ px }) => px)).toEqual([undefined]);
  });
});

describe('«기본 배치» with steps, in two panes and in an untouched one (#4748)', () => {
  afterEach(() => { vi.useRealTimers(); });
  const declared = (shown: Declared['shown']): Declared => ({ steps: true, shown, prefs: {}, minimum: 200, revision: 0 });
  const declaredSpec = specOf;
  // Rows take the heights of the preset, shared out over the area, when no panel asks for one.
  const sharedOut = (d: Declared): WorkspaceSpec => { const { panelIds, primaryId, initialMode, initialPreset, presets, awayIds } = specOf(d); return { panelIds, primaryId, initialMode, initialPreset, presets, awayIds }; };
  const area: Viewport = { visible: 600, fitBaseline: 860, oneRow: 300 };
  function pane(map: Map<string, string>, d: Declared, specOf: (d: Declared) => WorkspaceSpec = declaredSpec) {
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
    const keys = { current: 'test:4748-two-panes' }, reopened = vi.fn(), env = (now: Declared, viewport = area) => ({ spec: specOf(now), viewport, keys, writable: true });
    const input = map.get(keys.current), opened = openScope({ spec: specOf(d), viewport: area }, input === undefined ? null : JSON.parse(input));
    let view: PaneView = { rev: 1, opening: { scope: null, opened, at: 0 }, state: opened.state, edit: null, declaration: { identity: JSON.stringify(d), ids: specOf(d).panelIds }, removedSeq: null };
    const handle = holdWorkspace(keys, storage, (next, again) => { view = next; if (again) reopened(); }, createPaneOwner());
    handle.present(view, env(d));
    return {
      handle, reopened, view: () => view, dispatch: (command: Command, viewport = area) => { handle.dispatch([command], () => viewport); handle.present(view, env(d, viewport)); },
      go(next: Declared) {
        const { state, opened: opening, stores } = reconcileWorkspaceDeclaration({ state: view.state, opened: view.opening.opened }, { followsDefault: false, stepChanged: true, seen: view.state.layout, rowMinimum: specOf(d).rowMinimum }, { spec: specOf(next), viewport: area });
        view = { ...view, state, opening: { ...view.opening, opened: opening }, edit: view.edit && stores ? { consumed: false } : view.edit, declaration: { identity: JSON.stringify(next), ids: specOf(next).panelIds } };
        handle.present(view, env(next));
      },
    };
  }
  it.each([['is still owed', 0], ['was written', WORKSPACE_WRITE_DELAY_MS]])('leaves the other pane alone when this one goes to another step while the reset %s', (_, wait) => {
    vi.useFakeTimers();
    const map = new Map<string, string>(), here = pane(map, declared({ third: true })), other = pane(map, declared({ third: true }));
    here.dispatch({ type: 'hide', panelId: 'third' }); here.dispatch({ type: 'reset' });
    vi.advanceTimersByTime(wait); other.reopened.mockClear();
    here.go(declared({ third: true, detail: true }));
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(other.reopened).not.toHaveBeenCalled();
    expect([...map.values()]).toEqual([JSON.stringify({ version: 2, preset: 'base', layout: { mode: 'stack' } })]);
    here.handle.release(); other.handle.release();
  });
  it('stores nothing for a reset in another area where nobody arranged anything', () => {
    const map = new Map<string, string>(), { handle, view, dispatch } = pane(map, declared({ third: true }), sharedOut), before = view().state;
    dispatch({ type: 'reset' }, { visible: 900, fitBaseline: 1100, oneRow: 500 });
    expect(view().state.layout).not.toEqual(before.layout); expect(view().edit).toBeNull();
    handle.release(); expect(map.size).toBe(0);
  });
});
