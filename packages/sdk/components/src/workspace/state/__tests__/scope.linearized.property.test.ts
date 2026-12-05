import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { openScope, owedPreference, type LocalEdit } from '../scope';
import { holdWorkspacePreference, readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, writeWorkspacePreference } from '../storage';
import type { Ctx, WorkspaceState } from '../types';

const keys = standaloneWorkspaceKeys('linearized');
const indexKey = `${keys.current}:scopes`;
const initialScopes = [...'ABCDEFGH'];
const root = { type: 'group' as const, panels: ['a', 'b', 'c'], active: 'a' };
const ctx: Ctx = { spec: {
  panelIds: root.panels, primaryId: 'a', initialMode: 'fit', initialPreset: 'base',
  presets: [{ id: 'base', layout: root }],
}, viewport: null };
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
  const read = (scope: string, after?: Parameters<typeof readWorkspacePreference>[2]) =>
    readWorkspacePreference(keys, scopedWorkspaceStorage(scope, storage), after);
  const write = (scope: string, state: WorkspaceState) =>
    writeWorkspacePreference(keys, state, scopedWorkspaceStorage(scope, storage));
  const open = (scope: string, leave: Parameters<typeof openScope>[3] = null) =>
    openScope(scope, ctx, after => read(scope, after), leave);
  const pane = (scope: string) => {
    let session = open(scope);
    let state = session.opened.state;
    let localEdit: LocalEdit | null = null;
    const leave = () => ({ session, state, edit: localEdit, declaredIds: root.panels, writable: true });
    return {
      edit(panelId: string) {
        const next = edit(state, panelId);
        if (next !== state) localEdit = { consumed: false };
        state = next;
      },
      plan(to: string) { return open(to, leave()); },
      tick() {
        const owed = owedPreference(leave());
        if (!owed || !localEdit) return;
        localEdit.consumed = true;
        write(session.scope!, owed);
      },
      commit(plan: ReturnType<typeof openScope>) {
        if (plan.departure && !plan.departure.edit.consumed) {
          plan.departure.edit.consumed = true;
          write(plan.departure.scope!, plan.departure.state);
        }
        localEdit = null;
        session = plan;
        state = plan.opened.state;
      },
    };
  };
  return {
    pane, read, write, storage,
    release: holdWorkspacePreference(keys, storage),
    refuse: (on: boolean) => { refuses = on; },
    index: () => new Map(JSON.parse(bytes) as Index),
  };
}

it('C15 commits a yielded plan without repeating the intervening tick', () => {
  const f = fixture();
  try {
    const pane = f.pane('A');
    pane.edit('c');
    const plan = pane.plan('B');
    pane.tick();
    const bytes = f.storage.getItem(indexKey);
    pane.commit(plan);
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(f.storage.getItem(indexKey)).toBe(bytes);
  } finally {
    f.release();
  }
});

it('C16 refusal preserves eviction and the departed edit until storage accepts a put', () => {
  const f = fixture();
  try {
    const pane = f.pane('X');
    f.refuse(true);
    pane.edit('c');
    const plan = pane.plan('H');
    expect(plan.opened.state).toEqual(base);
    pane.commit(plan);
    expect(f.read('H')).toEqual(base);
    const back = pane.plan('X');
    expect(back.opened.state).toEqual(edit(base, 'c'));
    pane.commit(back);
    f.refuse(false);
    pane.edit('b');
    pane.tick();
    expect(f.index().get('X')).toBe(JSON.stringify(edit(base, 'b')));
    expect(f.index().has('H')).toBe(false);
  } finally {
    f.release();
  }
});

it('C16 two panes each read their opening snapshot and commit into the live index', () => {
  const f = fixture();
  try {
    const left = f.pane('X');
    const right = f.pane('Y');
    left.edit('c');
    right.edit('c');
    const leftPlan = left.plan('A');
    const rightPlan = right.plan('G');
    expect(rightPlan.opened.state).toEqual(stored);
    left.commit(leftPlan);
    right.commit(rightPlan);
    expect(f.index().get('X')).toBe(JSON.stringify(edit(base, 'c')));
    expect(f.index().get('Y')).toBe(JSON.stringify(edit(base, 'c')));
    expect(f.index().has('G')).toBe(false);
  } finally {
    f.release();
  }
});

it('T4 linearizes plans and ticks across two panes and write refusals', () => {
  const step = fc.record({
    pane: fc.constantFrom(0, 1),
    action: fc.constantFrom('edit', 'plan', 'commit', 'tick', 'refuse', 'accept'),
    panel: fc.constantFrom('a', 'b', 'c'),
    scope: fc.integer({ min: 0, max: 4 }),
  });
  fc.assert(fc.property(fc.array(step, { maxLength: 60 }), steps => {
    const f = fixture();
    const panes = [f.pane('X'), f.pane('X')];
    const scopes = [[...'ABCDX'], [...'EFGHX']];
    const model = panes.map(() => ({ scope: 'X', state: base, outstanding: false }));
    let index = initialIndex();
    let published = index;
    let held = false;
    let refuses = false;
    let attempts = 0;
    let pending: { pane: number; to: string; plan: ReturnType<typeof openScope>; opened: WorkspaceState } | undefined;
    const selected = (scope: string, snapshot: Index) => {
      const bytes = snapshot.find(([id]) => id === scope)?.[1];
      return bytes ? JSON.parse(bytes) as WorkspaceState : base;
    };
    const countPublication = (scope: string, state: WorkspaceState) => {
      index = put(index, scope, state);
      if (index === published && !held) return;
      attempts++;
      if (!refuses) published = index;
      held = refuses;
    };
    const flush = (current: (typeof model)[number]) => {
      if (!current.outstanding) return;
      current.outstanding = false;
      countPublication(current.scope, current.state);
    };
    const commit = () => {
      if (!pending) return;
      const { pane, to, plan, opened } = pending;
      const current = model[pane]!;
      flush(current);
      panes[pane]!.commit(plan);
      Object.assign(current, { scope: to, state: opened });
      pending = undefined;
    };

    try {
      for (const { pane, action, panel, scope } of steps) {
        const current = model[pane]!;
        const actual = panes[pane]!;
        const to = scopes[pane]![scope]!;
        if (action === 'refuse' || action === 'accept') {
          refuses = action === 'refuse';
          f.refuse(refuses);
        } else if (action === 'commit' && pending?.pane === pane) {
          commit();
        } else if (action === 'plan' && !pending && to !== current.scope) {
          const snapshot = current.outstanding ? put(index, current.scope, current.state) : index;
          const opened = selected(to, snapshot);
          const plan = actual.plan(to);
          expect(plan.opened.state).toEqual(opened);
          pending = { pane, to, plan, opened };
        } else if (action === 'edit' && pending?.pane !== pane) {
          actual.edit(panel);
          const next = edit(current.state, panel);
          current.outstanding ||= next !== current.state;
          current.state = next;
        } else if (action === 'tick') {
          actual.tick();
          flush(current);
        }
        expect(f.storage.setItem).toHaveBeenCalledTimes(attempts);
      }
      commit();
      f.refuse(false);
      refuses = false;
      f.write('final', base);
      countPublication('final', base);
      expect(f.index()).toEqual(new Map(index));
      expect(f.storage.setItem).toHaveBeenCalledTimes(attempts);
    } finally {
      f.release();
    }
  }), { seed: 3548, numRuns: 500 });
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
