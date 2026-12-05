import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { restoreWorkspace } from '../read';
import { openScope, owedPreference, type LocalEdit } from '../scope';
import { readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, writeWorkspacePreference } from '../storage';
import type { Ctx, WorkspaceState } from '../types';

const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
const keys = standaloneWorkspaceKeys('transition');
const indexKey = `${keys.current}:scopes`;
const a = { type: 'group' as const, panels: ['a', 'b'], active: 'a' };
const b = { ...a, active: 'b' };
const ctx: Ctx = { spec: {
  panelIds: ['a', 'b'], primaryId: 'a', initialMode: 'fit', initialPreset: 'base',
  presets: [{ id: 'base', layout: a }],
}, viewport: null };
const base: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: a } };
const saved: WorkspaceState = { ...base, layout: { mode: 'fit', root: b } };

function memory() {
  const values = new Map([[keys.current, JSON.stringify(base)],
    [indexKey, JSON.stringify(ids.slice(0, 8).map(id => [id, JSON.stringify(saved)]))]]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

it('opens and flushes like the physically ordered transition across a full index', () => {
  const step = fc.oneof(
    fc.record({ kind: fc.constant('edit' as const), panelId: fc.constantFrom('a', 'b') }),
    fc.record({ kind: fc.constant('switch' as const), scope: fc.constantFrom(...ids) }),
    fc.record({ kind: fc.constantFrom('tick' as const, 'pagehide' as const) }),
  );
  fc.assert(fc.property(fc.array(step, { maxLength: 50 }), steps => {
    const actual = memory();
    const oracle = memory();
    const target = (scope: string, storage: ReturnType<typeof memory>) => scopedWorkspaceStorage(scope, storage);
    const readActual = (scope: string, after: Parameters<typeof readWorkspacePreference>[2]) =>
      readWorkspacePreference(keys, target(scope, actual), after);
    let scope = 'I';
    let session = openScope(scope, ctx, after => readActual(scope, after), null);
    let state = session.opened.state;
    let localEdit: LocalEdit | null = null;
    let oracleState = restoreWorkspace(readWorkspacePreference(keys, target(scope, oracle)), ctx).state;
    let outstanding = false;
    const lastWritten = new Map<string, WorkspaceState>(ids.slice(0, 8).map(id => [id, saved]));
    const leave = () => ({ session, state, edit: localEdit, declaredIds: ctx.spec.panelIds, writable: true });
    const writeOracle = () => {
      if (!outstanding) return null;
      outstanding = false;
      writeWorkspacePreference(keys, oracleState, target(scope, oracle));
      lastWritten.set(scope, oracleState);
      return oracleState;
    };
    expect(actual.setItem).not.toHaveBeenCalled();
    for (const step of steps) {
      if (step.kind === 'edit') {
        const next = applyCommand(state, { type: 'activate', panelId: step.panelId }, ctx);
        if (next !== state) localEdit = { consumed: false };
        state = next;
        const expected = applyCommand(oracleState, { type: 'activate', panelId: step.panelId }, ctx);
        outstanding ||= expected !== oracleState;
        oracleState = expected;
      } else if (step.kind === 'switch' && step.scope !== scope) {
        const expectedDeparture = writeOracle();
        const writesBefore = actual.setItem.mock.calls.length;
        const next = openScope(step.scope, ctx, after => readActual(step.scope, after), leave());
        expect(actual.setItem).toHaveBeenCalledTimes(writesBefore);
        expect(next.departure).toEqual(expectedDeparture ? { scope, state: expectedDeparture, edit: localEdit } : null);
        if (next.departure) {
          const previous = actual.getItem(indexKey)!;
          const entries = JSON.parse(previous) as [string, string][];
          const equal = entries.find(([id]) => id === scope)?.[1] === JSON.stringify(expectedDeparture);
          writeWorkspacePreference(keys, next.departure.state, scopedWorkspaceStorage(next.departure.scope!, actual));
          if (equal) {
            expect(actual.getItem(indexKey)).toBe(previous);
            expect(actual.setItem).toHaveBeenCalledTimes(writesBefore);
          } else {
            const [[id, record]] = JSON.parse(actual.getItem(indexKey)!);
            expect(id).toBe(scope);
            expect(JSON.parse(record)).toEqual(expectedDeparture);
          }
        }
        scope = step.scope;
        const index: [string, string][] = JSON.parse(actual.getItem(indexKey)!);
        if (!index.some(([id]) => id === scope)) expect(next.opened.state).toEqual(base);
        session = next;
        state = next.opened.state;
        localEdit = null;
        oracleState = restoreWorkspace(readWorkspacePreference(keys, target(scope, oracle)), ctx).state;
      } else if (step.kind !== 'switch') {
        const expected = writeOracle();
        const owed = owedPreference(leave());
        expect(owed).toEqual(expected);
        if (owed && localEdit) {
          localEdit.consumed = true;
          writeWorkspacePreference(keys, owed, target(scope, actual));
        }
      }
      expect(state).toEqual(oracleState);
      expect(actual.values).toEqual(oracle.values);
      expect(actual.setItem).toHaveBeenCalledTimes(oracle.setItem.mock.calls.length);
    }
    for (const [id, serialized] of JSON.parse(actual.getItem(indexKey)!) as [string, string][]) {
      expect(JSON.parse(serialized)).toEqual(lastWritten.get(id));
    }
  }), {
    seed: 3548, numRuns: 300, examples: [
      [[{ kind: 'edit', panelId: 'b' }, { kind: 'switch', scope: 'H' }]],
      [[{ kind: 'switch', scope: 'A' }]],
      [[{ kind: 'switch', scope: 'F' }, { kind: 'edit', panelId: 'a' },
        { kind: 'edit', panelId: 'b' }, { kind: 'switch', scope: 'A' }]],
    ],
  });
});

it('filters scoped height declarations for an outstanding edit', () => {
  const opened = { state: base, hasStoredState: true };
  const state = { ...saved, preferredSeen: { a: 480, inactive: 360 } };
  const preference = { ...saved, preferredSeen: { a: 480 } };
  const session = { scope: 'A', opened, departure: null };
  const departure = { session, state, edit: { consumed: false }, declaredIds: ['a', 'b'], writable: true };

  expect(owedPreference(departure)).toEqual(preference);
  expect(owedPreference({ ...departure, writable: false })).toBeNull();
  expect(owedPreference({ ...departure, edit: null })).toBeNull();
  expect(owedPreference({ ...departure, session: { ...session, scope: undefined } })).toBe(state);
  expect(owedPreference({ ...departure, declaredIds: ['b'] })).toEqual(saved);
});

it('owes a stack preference only when a local edit is outstanding', () => {
  const state: WorkspaceState = { ...base, layout: { mode: 'stack', rows: [{ node: a }] } };
  const opened = { state, hasStoredState: false };
  const session = { scope: 'A', opened, departure: null };
  const departure = { session, state, edit: null, declaredIds: ['a', 'b'], writable: true };
  expect(owedPreference(departure)).toBeNull();
  expect(owedPreference({ ...departure, edit: { consumed: false } })).toEqual(state);
  expect(owedPreference({ ...departure, session: { ...session, opened: { ...opened, hasStoredState: true } } })).toBeNull();
});
