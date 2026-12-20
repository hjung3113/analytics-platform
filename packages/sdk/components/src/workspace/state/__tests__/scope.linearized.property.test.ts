import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { standaloneWorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import { writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('linearized');
const indexKey = `${keys.current}:scopes`;
const initialScopes = [...'ABCDEFGH'];
const root = { type: 'group' as const, panels: ['a', 'b', 'c'], active: 'a' };
const ctx: Ctx = {
  spec: {
    panelIds: root.panels, primaryId: 'a', initialMode: 'fit', initialPreset: 'base',
    presets: [{ id: 'base', layout: root }],
  },
  viewport: null,
};
const base = restoreWorkspace(null, ctx).state;
const stored = applyCommand(base, { type: 'activate', panelId: 'b' }, ctx);
const edit = (state: WorkspaceState, panelId: string) => applyCommand(state, { type: 'activate', panelId }, ctx);
const initialIndex = () => initialScopes.map(scope => [scope, JSON.stringify(stored)] as const);
type Index = ReturnType<typeof initialIndex>;

function put(index: Index, scope: string, state: WorkspaceState): Index {
  const bytes = JSON.stringify(state);
  if (index.some(([id, value]) => id === scope && value === bytes)) return index;
  return [[scope, bytes], ...index.filter(([id]) => id !== scope)].slice(0, 8) as Index;
}

function fixture() {
  let bytes = JSON.stringify(initialIndex());
  let refuses = false;
  const storage = {
    getItem: (key: string) => key === indexKey ? bytes : JSON.stringify(base),
    setItem: vi.fn((key: string, value: string) => {
      expect(key).toBe(indexKey);
      if (refuses) throw new Error('quota');
      bytes = value;
    }),
  };
  const holder = holdWorkspace(keys, storage, () => {});
  const read = (scope: string) => readWorkspaceRecord(keys, storage, scope).input;
  const write = (scope: string, state: WorkspaceState) => writeThroughStore(keys, state, scope, storage, root.panels);
  const pane = (initialScope: string) => {
    let scope = initialScope;
    let stale = false;
    let h = holdWorkspace(keys, storage, () => { stale = true; });
    const initial = readWorkspaceRecord(keys, storage, scope);
    let state = restoreWorkspace(initial.input, ctx).state;
    let localEdit = null as { consumed: boolean } | null;
    h.enter(scope, initial.at);
    h.show({ state, caps: null, edit: localEdit });
    return {
      syncIfStale() {
        if (!stale) return;
        stale = false;
        const r = readWorkspaceRecord(keys, storage, scope);
        state = restoreWorkspace(r.input, ctx).state;
        localEdit = null;
        h.enter(scope, r.at);
        h.show({ state, caps: null, edit: null });
      },
      edit(panelId: string) {
        const current = { state, caps: null, edit: localEdit };
        const result = h.dispatch([{ type: 'activate', panelId }], ctx, current, {
          declaredIds: root.panels, mint: true, writable: true, keys,
        });
        if (result) {
          state = result.state;
          localEdit = result.edit;
        }
      },
      switchTo(to: string) {
        const r = readWorkspaceRecord(keys, storage, to);
        const opened = restoreWorkspace(r.input, ctx).state;
        h.enter(to, r.at);
        scope = to;
        state = opened;
        localEdit = null;
        h.show({ state, caps: null, edit: null });
        return opened;
      },
      tick() {
        h.release();
        h = holdWorkspace(keys, storage, () => { stale = true; });
        h.enter(scope, readWorkspaceRecord(keys, storage, scope).at);
        h.show({ state, caps: null, edit: localEdit });
      },
      release() {
        h.release();
      },
    };
  };
  return {
    pane,
    read,
    write,
    storage,
    release: () => holder.release(),
    refuse: (on: boolean) => { refuses = on; },
    index: () => new Map(JSON.parse(bytes) as Index),
  };
}

it('C15 commits a yielded plan without repeating the intervening tick', () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const pane = f.pane('A');
    pane.edit('c');
    pane.tick();
    const bytes = f.storage.getItem(indexKey);
    pane.switchTo('B');
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(f.storage.getItem(indexKey)).toBe(bytes);
    pane.release();
  } finally {
    f.release();
    vi.useRealTimers();
  }
});

it('C16 refusal preserves eviction and the departed edit until storage accepts a put', () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const pane = f.pane('X');
    f.refuse(true);
    pane.edit('c');
    expect(pane.switchTo('H')).toEqual(base);
    expect(f.read('H')).toEqual(base);
    expect(pane.switchTo('X')).toEqual(edit(base, 'c'));
    f.refuse(false);
    pane.edit('b');
    pane.tick();
    expect(f.index().get('X')).toBe(JSON.stringify(edit(base, 'b')));
    expect(f.index().has('H')).toBe(false);
    pane.release();
  } finally {
    f.release();
    vi.useRealTimers();
  }
});

it('C16 two panes each read their opening snapshot and commit into the live index', () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const left = f.pane('X');
    const right = f.pane('Y');
    left.edit('c');
    right.edit('c');
    // Under D4, reading G sees both pending edits in edit order, so Y evicted G and G falls back to base.
    expect(right.switchTo('G')).toEqual(base);
    left.switchTo('A');
    expect(f.index().get('X')).toBe(JSON.stringify(edit(base, 'c')));
    expect(f.index().get('Y')).toBe(JSON.stringify(edit(base, 'c')));
    expect(f.index().has('G')).toBe(false);
    left.release();
    right.release();
  } finally {
    f.release();
    vi.useRealTimers();
  }
});

it('T4 linearizes switches and flushes across two panes and write refusals', () => {
  vi.useFakeTimers();
  const step = fc.record({
    pane: fc.constantFrom(0, 1),
    action: fc.constantFrom('edit', 'switch', 'tick', 'refuse', 'accept'),
    panel: fc.constantFrom('a', 'b', 'c'),
    scope: fc.integer({ min: 0, max: 4 }),
  });
  fc.assert(fc.property(fc.array(step, { maxLength: 60 }), steps => {
    const f = fixture();
    const panes = [f.pane('X'), f.pane('X')];
    const scopes = [[...'ABCD'], [...'EFGH']];
    const model = panes.map((_p, i) => ({ scope: 'X', state: base, pool: scopes[i]! }));
    let index = initialIndex();
    let published = index;
    let held = false;
    let refuses = false;
    let attempts = 0;
    const pending = new Map<string, WorkspaceState>();
    const selected = (scope: string, snapshot: Index) => {
      const bytes = snapshot.find(([id]) => id === scope)?.[1];
      return bytes ? JSON.parse(bytes) as WorkspaceState : base;
    };
    const projectedIndex = () => {
      let current = index;
      for (const [scope, st] of pending) current = put(current, scope, st);
      return current;
    };
    const flushScope = (scope: string) => {
      const owed = pending.get(scope);
      if (!owed) return;
      pending.delete(scope);
      index = put(index, scope, owed);
      if (index === published && !held) return;
      attempts++;
      if (!refuses) published = index;
      held = refuses;
    };
    const readersOf = (scope: string) => model.filter(m => m.scope === scope).length;

    try {
      for (const { pane, action, panel, scope } of steps) {
        const current = model[pane]!;
        const actual = panes[pane]!;
        const to = current.pool[scope % current.pool.length]!;
        if (action === 'refuse' || action === 'accept') {
          refuses = action === 'refuse';
          f.refuse(refuses);
        } else if (action === 'switch' && to !== current.scope) {
          const oldScope = current.scope;
          const opened = selected(to, projectedIndex());
          expect(actual.switchTo(to)).toEqual(opened);
          current.scope = to;
          current.state = opened;
          if (readersOf(oldScope) === 0) flushScope(oldScope);
        } else if (action === 'edit') {
          const next = edit(current.state, panel);
          if (next !== current.state) {
            actual.edit(panel);
            pending.delete(current.scope);
            pending.set(current.scope, next);
            // D1: sibling panes on the same scope follow the accepted edit immediately.
            for (const p of panes) p.syncIfStale();
            for (const m of model) {
              if (m.scope === current.scope) m.state = next;
            }
          }
        } else if (action === 'tick') {
          if (readersOf(current.scope) === 1) {
            actual.tick();
            flushScope(current.scope);
          }
        }
        expect(f.storage.setItem).toHaveBeenCalledTimes(attempts);
      }
      for (const p of panes) p.release();
      f.refuse(false);
      refuses = false;
      for (const s of [...pending.keys()]) flushScope(s);
      f.write('final', base);
      index = put(index, 'final', base);
      expect(f.index()).toEqual(new Map(index));
    } finally {
      f.release();
    }
  }), { seed: 3548, numRuns: 300 });
  vi.useRealTimers();
});

it('keeps the recency of a refused edit that returns to the physical storage value', () => {
  const f = fixture();
  try {
    f.refuse(true);
    f.write('G', edit(stored, 'c'));
    f.write('X', base);
    f.write('G', stored);
    f.refuse(false);
    f.write('Y', base);
    expect([...f.index().keys()]).toEqual(['Y', 'G', 'X', 'A', 'B', 'C', 'D', 'E']);
    expect(f.read('G')).toEqual(stored);
  } finally {
    f.release();
  }
});
