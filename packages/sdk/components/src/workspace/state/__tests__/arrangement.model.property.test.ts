import fc from 'fast-check';
import { afterEach, expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { filterScopedPreferredSeen } from '../scope';
import { RECENT_SCOPE_LIMIT, scopedWorkspaceStorage, standaloneWorkspaceKeys, WORKSPACE_WRITE_DELAY_MS, type PanelWorkspaceStorage } from '../storage';
import { createWorkspaceStore, getWorkspaceStore, parseStoreEntry } from '../store';
import type { Ctx, WorkspaceState } from '../types';

const SCOPES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
const PANELS = ['a', 'b', 'c'] as const;
const root = { type: 'group' as const, panels: [...PANELS], active: 'a' };
const ctx: Ctx = {
  spec: {
    panelIds: [...PANELS],
    primaryId: 'a',
    initialMode: 'fit',
    initialPreset: 'base',
    presets: [
      { id: 'base', layout: root },
      { id: 'edited', layout: { type: 'group', panels: ['b', 'a', 'c'], active: 'b' } },
    ],
  },
  viewport: null,
};
const initialState = restoreWorkspace(null, ctx).state;
const externalState = (preset: string): WorkspaceState => ({ ...initialState, preset });

function makeStorage() {
  const data = new Map<string, string>();
  let refuses = false;
  const writes: { key: string; value: string }[] = [];
  const storage: PanelWorkspaceStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (refuses) throw new Error('quota');
      data.set(key, value);
      writes.push({ key, value });
    },
  };
  return {
    storage,
    data,
    writes,
    setRefuses: (next: boolean) => { refuses = next; },
    isRefusing: () => refuses,
  };
}

function readState(store: ReturnType<typeof createWorkspaceStore>, scope: string | null): WorkspaceState {
  const entry = store.read(scope);
  if (entry.kind === 'slot') return entry.slot.state;
  const opened = restoreWorkspace(parseStoreEntry(entry), ctx);
  store.commit(scope, entry, {
    state: opened.state,
    edited: false,
    hasStoredState: opened.hasStoredState,
    openingState: opened.state,
  });
  return opened.state;
}

function serialize(state: WorkspaceState, scope: string | null): string {
  const { maximized: _max, ...rest } = scope !== null ? filterScopedPreferredSeen(state, ctx.spec.panelIds) : state;
  return JSON.stringify(rest);
}

afterEach(() => {
  vi.useRealTimers();
});

it('satisfies the four arrangement invariants across generated multi-body event sequences', () => {
  const step = fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('edit' as const), body: fc.integer({ min: 0, max: 2 }), panel: fc.constantFrom(...PANELS) }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('switch' as const), body: fc.integer({ min: 0, max: 2 }), scope: fc.option(fc.constantFrom(...SCOPES), { nil: null }) }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('mount' as const), body: fc.integer({ min: 0, max: 2 }), scope: fc.option(fc.constantFrom(...SCOPES), { nil: null }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('unmount' as const), body: fc.integer({ min: 0, max: 2 }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuse' as const), on: fc.boolean() }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('tick' as const) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('pagehide' as const) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('external' as const), scope: fc.option(fc.constantFrom(...SCOPES), { nil: null }), preset: fc.constantFrom('base', 'edited') }) },
  );

  fc.assert(fc.property(fc.array(step, { minLength: 1, maxLength: 60 }), (steps) => {
    vi.useFakeTimers();
    const disk = makeStorage();
    const keys = standaloneWorkspaceKeys('model-arrangement');
    const scopesKey = `${keys.current}:scopes`;
    const store = createWorkspaceStore(keys, disk.storage, { attachWindowListeners: true });

    // Track model state for the 4 invariants.
    let modelBase: string | null = null;
    let modelScopes: [string, string][] = [];
    let modelBaseDirty = false;
    let modelScopesDirty = false;
    let diskBaseOverridden = false;
    let diskScopesOverridden = false;
    let lastBaseSeq = -1;
    const lastScopeSeq = new Map<string, number>();
    let seq = 0;
    let lastWrittenBaseSeq = -1;
    let lastWrittenScopesSeq = -1;
    const seqBySerialized = new Map<string, number>();

    type Body = { scope: string | null; unsub: () => void } | null;
    const bodies: Body[] = [null, null, null];
    const hasSub = (scope: string | null) => bodies.some((b) => b !== null && b.scope === scope);
    const hasBaseReader = () => bodies.some((b) => {
      if (!b) return false;
      if (b.scope === null) return true;
      return !modelScopes.some(([id]) => id === b.scope);
    });

    const modelEffective = (scope: string | null) => {
      if (scope !== null) {
        const found = modelScopes.find(([id]) => id === scope);
        if (found) return found[1];
      }
      return modelBase;
    };

    const assertMonotonic = () => {
      if (disk.data.has(keys.current)) {
        const raw = disk.data.get(keys.current)!;
        const writtenSeq = seqBySerialized.get(`base:${raw}`);
        if (writtenSeq !== undefined) {
          expect(writtenSeq).toBeGreaterThanOrEqual(lastWrittenBaseSeq);
          lastWrittenBaseSeq = writtenSeq;
        }
      }
      if (disk.data.has(scopesKey)) {
        const parsed = JSON.parse(disk.data.get(scopesKey)!) as [string, string][];
        // Invariant 4: at most 8 entries.
        expect(parsed.length).toBeLessThanOrEqual(RECENT_SCOPE_LIMIT);
        const writtenSeq = seqBySerialized.get(`scopes:${disk.data.get(scopesKey)!}`);
        if (writtenSeq !== undefined) {
          expect(writtenSeq).toBeGreaterThanOrEqual(lastWrittenScopesSeq);
          lastWrittenScopesSeq = writtenSeq;
        }
      }
    };

    const checkFlushParity = () => {
      if (disk.isRefusing()) return;
      if (!modelBaseDirty && !diskBaseOverridden && modelBase !== null) {
        expect(disk.data.get(keys.current)).toBe(modelBase);
      }
      if (!modelScopesDirty && !diskScopesOverridden && disk.data.has(scopesKey)) {
        expect(JSON.parse(disk.data.get(scopesKey)!)).toEqual(modelScopes);
      }
    };

    const flushModel = () => {
      if (!disk.isRefusing()) {
        modelBaseDirty = false;
        modelScopesDirty = false;
      } else {
        expect(store.dirty).toBe(modelBaseDirty || modelScopesDirty);
      }
      checkFlushParity();
      assertMonotonic();
    };

    try {
      for (const action of steps) {
        if (action.kind === 'refuse') {
          disk.setRefuses(action.on);
        } else if (action.kind === 'mount') {
          bodies[action.body]?.unsub();
          const scope = action.scope;
          const listener = vi.fn();
          bodies[action.body] = { scope, unsub: store.subscribe(scope, listener) };
          // Invariant 1: any open shows the last accepted edit for (key, scope).
          const observed = readState(store, scope);
          if (!hasSub(scope) && modelEffective(scope) !== null) {
            expect(serialize(observed, scope)).toBe(modelEffective(scope));
          }
        } else if (action.kind === 'unmount') {
          const body = bodies[action.body];
          if (body) {
            body.unsub();
            bodies[action.body] = null;
            store.flush();
            flushModel();
          }
        } else if (action.kind === 'switch') {
          const body = bodies[action.body];
          if (body) {
            body.unsub();
            bodies[action.body] = { scope: action.scope, unsub: store.subscribe(action.scope, vi.fn()) };
          }
        } else if (action.kind === 'edit') {
          const body = bodies[action.body];
          if (!body) continue;
          const { scope } = body;
          const before = readState(store, scope);
          const expectedNext = applyCommand(before, { type: 'activate', panelId: action.panel }, ctx);
          const accepted = store.dispatch(scope, [{ type: 'activate', panelId: action.panel }], ctx, before);
          expect(accepted).toBe(true);
          if (expectedNext !== before) {
            const bytes = serialize(expectedNext, scope);
            if (scope === null) {
              const unchanged = !modelBaseDirty && modelBase === bytes;
              if (!unchanged) {
                modelBase = bytes;
                modelBaseDirty = true;
                diskBaseOverridden = false;
                lastBaseSeq = ++seq;
                seqBySerialized.set(`base:${bytes}`, lastBaseSeq);
              }
            } else {
              const existing = modelScopes.find(([id]) => id === scope);
              if (!existing || existing[1] !== bytes) {
                modelScopes = ([[scope, bytes] as [string, string], ...modelScopes.filter(([id]) => id !== scope)]).slice(0, RECENT_SCOPE_LIMIT);
                modelScopesDirty = true;
                diskScopesOverridden = false;
                lastScopeSeq.set(scope, ++seq);
                seqBySerialized.set(`scopes:${JSON.stringify(modelScopes)}`, seq);
              }
            }
          }
          // Invariant 4: memory scope index never exceeds 8 entries.
          expect(store.scopeIds.length).toBeLessThanOrEqual(RECENT_SCOPE_LIMIT);
          // Every mounted reader on the same scope sees the exact same state immediately.
          for (const other of bodies) {
            if (other && other.scope === scope) {
              expect(readState(store, other.scope)).toEqual(expectedNext);
            }
          }
        } else if (action.kind === 'tick') {
          vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
          flushModel();
        } else if (action.kind === 'pagehide') {
          window.dispatchEvent(new Event('pagehide'));
          flushModel();
        } else if (action.kind === 'external') {
          if (action.scope === null) {
            const value = JSON.stringify(externalState(action.preset));
            disk.data.set(keys.current, value);
            const protectedBase = modelBaseDirty || hasBaseReader();
            store.handleStorageEvent(keys.current, value);
            if (!protectedBase) {
              modelBase = value;
              diskBaseOverridden = false;
            } else {
              diskBaseOverridden = true;
            }
          } else {
            const incomingBytes = JSON.stringify(externalState(action.preset));
            const value = JSON.stringify([[action.scope, incomingBytes]]);
            disk.data.set(scopesKey, value);
            store.handleStorageEvent(scopesKey, value);
            if (!modelScopesDirty) {
              const kept = modelScopes.filter(([id]) => hasSub(id));
              if (!kept.some(([id]) => id === action.scope) && !hasSub(action.scope) && kept.length < RECENT_SCOPE_LIMIT) {
                kept.push([action.scope, incomingBytes]);
              }
              modelScopes = kept;
              diskScopesOverridden = modelScopes.length !== 1 || modelScopes[0]![0] !== action.scope;
            } else {
              diskScopesOverridden = true;
            }
          }
        }
      }

      // Final flush with storage accepting writes verifies invariants 2 & 3.
      disk.setRefuses(false);
      for (const body of bodies) body?.unsub();
      store.flush();
      if (modelBase !== null && modelBaseDirty) expect(disk.data.get(keys.current)).toBe(modelBase);
      if (modelScopesDirty) {
        const stored = JSON.parse(disk.data.get(scopesKey) ?? '[]') as [string, string][];
        expect(stored.length).toBeLessThanOrEqual(RECENT_SCOPE_LIMIT);
        expect(stored).toEqual(modelScopes);
      }
      expect(store.dirty).toBe(false);
      // Invariant 1 after all bodies unmounted: reading each scope in model returns its last accepted value.
      if (modelBase !== null) {
        expect(serialize(readState(store, null), null)).toBe(modelBase);
      }
      for (const [scope, bytes] of modelScopes) {
        expect(serialize(readState(store, scope), scope)).toBe(bytes);
      }
      assertMonotonic();
    } finally {
      for (const body of bodies) body?.unsub();
      store.flush();
      vi.useRealTimers();
    }
  }), {
    seed: 4443,
    numRuns: 400,
    examples: [
      [SCOPES.slice(0, 9).flatMap((scope, i) => [
        { kind: 'mount' as const, body: 0, scope },
        { kind: 'edit' as const, body: 0, panel: i % 2 === 0 ? 'b' as const : 'c' as const },
      ])],
    ],
  });
});

it('residual 1: keeps an edit dispatched in the same batch as an unmount', () => {
  vi.useFakeTimers();
  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('residual-unmount-batch');
  const store = getWorkspaceStore(keys, disk.storage);
  const unsub = store.subscribe(null, vi.fn());
  const before = readState(store, null);

  // Event handler runs outside React; unmount happens before any render/effect.
  const accepted = store.dispatch(null, [{ type: 'activate', panelId: 'b' }], ctx, before);
  expect(accepted).toBe(true);
  unsub();
  store.flush();

  expect(disk.data.get(keys.current)).toBeDefined();
  expect(JSON.parse(disk.data.get(keys.current)!).layout.root.active).toBe('b');
  expect(readState(store, null).layout).toMatchObject({ root: { active: 'b' } });
});

it('residual 2: keeps a refused write in memory after the last holder unmounts and retries on next pagehide', () => {
  vi.useFakeTimers();
  const disk = makeStorage();
  disk.setRefuses(true);
  const keys = standaloneWorkspaceKeys('residual-refused-write');
  const store = getWorkspaceStore(keys, disk.storage);
  const unsub = store.subscribe(null, vi.fn());
  const before = readState(store, null);

  store.dispatch(null, [{ type: 'activate', panelId: 'c' }], ctx, before);
  unsub();
  store.flush();

  // Storage refused the write, yet memory keeps it even with zero mounted bodies.
  expect(disk.data.has(keys.current)).toBe(false);
  expect(store.dirty).toBe(true);
  expect(readState(getWorkspaceStore(keys, disk.storage), null).layout).toMatchObject({ root: { active: 'c' } });

  // When storage recovers, pagehide retries and lands the write.
  disk.setRefuses(false);
  window.dispatchEvent(new Event('pagehide'));
  expect(store.dirty).toBe(false);
  expect(JSON.parse(disk.data.get(keys.current)!).layout.root.active).toBe('c');
});

it('residual 3: updates two mounted subscribers on one key immediately on edit', () => {
  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('residual-two-bodies');
  const store = createWorkspaceStore(keys, disk.storage);
  const firstListener = vi.fn();
  const secondListener = vi.fn();
  const unsub1 = store.subscribe('S', firstListener);
  const unsub2 = store.subscribe('S', secondListener);
  try {
    const before = readState(store, 'S');
    firstListener.mockClear();
    secondListener.mockClear();
    expect(store.dispatch('S', [{ type: 'activate', panelId: 'b' }], ctx, before)).toBe(true);
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).toHaveBeenCalledTimes(1);
    expect(readState(store, 'S').layout).toMatchObject({ root: { active: 'b' } });
  } finally {
    unsub1();
    unsub2();
    store.flush();
  }
});

it('refuses a dispatch whose base arrangement is stale', () => {
  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('stale-base');
  const store = createWorkspaceStore(keys, disk.storage);
  const initial = readState(store, null);
  expect(store.dispatch(null, [{ type: 'activate', panelId: 'b' }], ctx, initial)).toBe(true);
  const listener = vi.fn();
  const unsub = store.subscribe(null, listener);
  try {
    expect(store.dispatch(null, [{ type: 'activate', panelId: 'c' }], ctx, initial)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(readState(store, null).layout).toMatchObject({ root: { active: 'b' } });
  } finally {
    unsub();
    store.flush();
  }
});

it('does not move a mounted workspace on another tab storage event, but shows it on the next open', () => {
  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('external-tab');
  const store = createWorkspaceStore(keys, disk.storage);
  const listener = vi.fn();
  const unsub = store.subscribe(null, listener);
  const external = JSON.stringify(externalState('edited'));
  try {
    // Mounted body stays on its current arrangement.
    store.handleStorageEvent(keys.current, external);
    expect(listener).not.toHaveBeenCalled();
    expect(readState(store, null).preset).toBe('base');
  } finally {
    unsub();
  }
  // Unmounted and clean: next external event updates memory for the next open.
  store.handleStorageEvent(keys.current, external);
  expect(readState(store, null).preset).toBe('edited');
});

it('uses the same code path for a workspace with no storage', () => {
  const store = createWorkspaceStore(null, null);
  expect(store.persistent).toBe(false);
  const initial = readState(store, null);
  const listener = vi.fn();
  const unsub = store.subscribe(null, listener);
  try {
    expect(store.dispatch(null, [{ type: 'activate', panelId: 'b' }], ctx, initial)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readState(store, null).layout).toMatchObject({ root: { active: 'b' } });
    expect(store.dirty).toBe(false);
    expect(store.dispatch(null, [{ type: 'activate', panelId: 'c' }], ctx, initial)).toBe(false);
  } finally {
    unsub();
  }
});

it('filters scoped preferredSeen declarations and keeps recency on equal scoped edits', () => {
  const state: WorkspaceState = { ...initialState, preferredSeen: { a: 480, inactive: 360 } };
  expect(filterScopedPreferredSeen(state, ['a', 'b'])).toEqual({ ...initialState, preferredSeen: { a: 480 } });
  expect(filterScopedPreferredSeen(state, ['b'])).toEqual(initialState);

  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('equal-recency');
  const aBytes = JSON.stringify(initialState);
  const bBytes = JSON.stringify(applyCommand(initialState, { type: 'preset', id: 'edited' }, ctx));
  disk.data.set(`${keys.current}:scopes`, JSON.stringify([['A', aBytes], ['B', bBytes]]));
  const store = createWorkspaceStore(keys, disk.storage);
  const before = readState(store, 'B');
  expect(store.dispatch('B', [{ type: 'preset', id: 'base' }, { type: 'preset', id: 'edited' }], ctx, before)).toBe(true);
  // Equal scoped write preserves recency order and writes nothing.
  expect(store.scopeIds).toEqual(['A', 'B']);
  expect(store.dirty).toBe(false);
  expect(disk.writes).toHaveLength(0);
});

it('retains the scope key helper compatibility with scopedWorkspaceStorage', () => {
  const disk = makeStorage();
  const keys = standaloneWorkspaceKeys('compat-helper');
  expect(scopedWorkspaceStorage('A', disk.storage)).toBeDefined();
  const store = createWorkspaceStore(keys, disk.storage);
  expect(store.read('A').kind).toBe('empty');
});
