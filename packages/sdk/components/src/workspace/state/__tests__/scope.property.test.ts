import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { owedPreference } from '../scope';
import { standaloneWorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import type { Ctx, WorkspaceState } from '../types';

const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
const keys = standaloneWorkspaceKeys('transition');
const indexKey = `${keys.current}:scopes`;
const a = { type: 'group' as const, panels: ['a', 'b'], active: 'a' };
const b = { ...a, active: 'b' };
const ctx: Ctx = {
  spec: {
    panelIds: ['a', 'b'], primaryId: 'a', initialMode: 'fit', initialPreset: 'base',
    presets: [{ id: 'base', layout: a }],
  },
  viewport: null,
};
const base: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: a } };
const saved: WorkspaceState = { ...base, layout: { mode: 'fit', root: b } };

function memory() {
  const values = new Map([
    [keys.current, JSON.stringify(base)],
    [indexKey, JSON.stringify(ids.slice(0, 8).map(id => [id, JSON.stringify(saved)]))],
  ]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

it('opens and flushes like the physically ordered transition across a full index', () => {
  vi.useFakeTimers();
  const step = fc.oneof(
    fc.record({ kind: fc.constant('edit' as const), panelId: fc.constantFrom('a', 'b') }),
    fc.record({ kind: fc.constant('switch' as const), scope: fc.constantFrom(...ids) }),
    fc.record({ kind: fc.constantFrom('tick' as const, 'pagehide' as const) }),
  );
  fc.assert(fc.property(fc.array(step, { maxLength: 50 }), steps => {
    const actual = memory();
    const handle = holdWorkspace(keys, actual, () => {});
    let scope = 'I';
    let r = readWorkspaceRecord(keys, actual, scope);
    let state = restoreWorkspace(r.input, ctx).state;
    let edit = null as { consumed: boolean } | null;
    handle.enter(scope, r.at);
    handle.show({ state, caps: null, edit });
    const lastWritten = new Map<string, WorkspaceState>(ids.slice(0, 8).map(id => [id, saved]));
    let pending: WorkspaceState | null = null;
    let released = false;
    try {
      for (const s of steps) {
        if (s.kind === 'edit') {
          const next = handle.dispatch([{ type: 'activate', panelId: s.panelId }], ctx, { state, caps: null, edit }, {
            declaredIds: ctx.spec.panelIds, mint: true, writable: true, keys,
          });
          if (next && next.state !== state) {
            state = next.state;
            edit = next.edit;
            pending = state;
          }
        } else if (s.kind === 'switch' && s.scope !== scope) {
          const prevScope = scope;
          const prevPending = pending;
          const nextRec = readWorkspaceRecord(keys, actual, s.scope);
          const opened = restoreWorkspace(nextRec.input, ctx).state;
          handle.enter(s.scope, nextRec.at);
          if (prevPending) {
            lastWritten.set(prevScope, prevPending);
            pending = null;
          }
          scope = s.scope;
          state = opened;
          edit = null;
          handle.show({ state, caps: null, edit: null });
          const index: [string, string][] = JSON.parse(actual.getItem(indexKey)!);
          if (!index.some(([id]) => id === scope)) expect(opened).toEqual(base);
        } else if (s.kind === 'tick') {
          vi.advanceTimersByTime(300);
          if (pending) {
            lastWritten.set(scope, pending);
            pending = null;
          }
        } else if (s.kind === 'pagehide') {
          window.dispatchEvent(new Event('pagehide'));
          if (pending) {
            lastWritten.set(scope, pending);
            pending = null;
          }
        }
      }
      if (pending) lastWritten.set(scope, pending);
      handle.release();
      released = true;
      for (const [id, serialized] of JSON.parse(actual.getItem(indexKey)!) as [string, string][]) {
        expect(JSON.parse(serialized)).toEqual(lastWritten.get(id));
      }
    } finally {
      if (!released) handle.release();
    }
  }), {
    seed: 3548,
    numRuns: 300,
    examples: [
      [[{ kind: 'edit', panelId: 'b' }, { kind: 'switch', scope: 'H' }]],
      [[{ kind: 'switch', scope: 'A' }]],
      [[{ kind: 'switch', scope: 'F' }, { kind: 'edit', panelId: 'a' },
        { kind: 'edit', panelId: 'b' }, { kind: 'switch', scope: 'A' }]],
    ],
  });
  vi.useRealTimers();
});

it('filters scoped height declarations for an outstanding edit', () => {
  const state = { ...saved, preferredSeen: { a: 480, inactive: 360 } };
  const preference = { ...saved, preferredSeen: { a: 480 } };
  expect(owedPreference(state, 'A', ['a', 'b'])).toEqual(preference);
  expect(owedPreference(state, null, ['a', 'b'])).toBe(state);
  expect(owedPreference(state, 'A', ['b'])).toEqual(saved);
});

it('owes a stack preference only when a local edit is applied', () => {
  const state: WorkspaceState = { ...base, layout: { mode: 'stack', rows: [{ node: a }] } };
  const edited = applyCommand(state, { type: 'activate', panelId: 'b' }, ctx);
  expect(owedPreference(edited, 'A', ['a', 'b'])).toEqual(edited);
  expect(owedPreference(state, 'A', ['a', 'b'])).toEqual(state);
});
