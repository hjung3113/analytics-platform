import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { holdWorkspacePreference, readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, writeWorkspacePreference } from '../storage';
import type { WorkspaceState } from '../types';

const keys = standaloneWorkspaceKeys('projection');
const scope = fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J');
const targetScope = fc.option(scope, { nil: undefined });
const state = fc.string({ maxLength: 12 }).map((preset): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
  maximized: { panelId: 'a', restore: { openEdges: [] } },
}));
const raw = fc.oneof(fc.constant(''), fc.constant('{'), state.map(value => JSON.stringify(value)));
const index = fc.array(fc.oneof(fc.tuple(scope, raw), fc.constant(null), fc.tuple(scope, fc.integer()), fc.tuple(scope)), { maxLength: 10 });
const rawIndex = fc.oneof(fc.constant(null), fc.constant(''), fc.constant('{'), index.map(value => JSON.stringify(value)));

function copy(base: string | null, index: string | null) {
  const values = new Map<string, string | null>([[keys.current, base], [`${keys.current}:scopes`, index]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

it('projects the same preference as writing to a copy, with zero writes during the read', () => {
  fc.assert(fc.property(fc.option(raw, { nil: null }), rawIndex, targetScope, targetScope, state,
    (base, index, from, to, state) => {
      const projecting = copy(base, index);
      const physical = copy(base, index);
      writeWorkspacePreference(keys, state, from === undefined ? physical : scopedWorkspaceStorage(from, physical));
      const expected = readWorkspacePreference(keys, to === undefined ? physical : scopedWorkspaceStorage(to, physical));
      const actual = readWorkspacePreference(keys, to === undefined ? projecting : scopedWorkspaceStorage(to, projecting), { scope: from, state });
      expect(actual).toEqual(expected);
      expect(projecting.setItem).not.toHaveBeenCalled();
    }), { seed: 3548, numRuns: 500 });
});

it('keeps the first valid scope value and drops entries outside the eight-scope index', () => {
  const value = { version: 2, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } } };
  const entries = [
    ['A', JSON.stringify({ ...value, preset: 'malformed' }), 'extra'],
    ['A', JSON.stringify({ ...value, preset: 'first' })],
    ['A', JSON.stringify({ ...value, preset: 'duplicate' })],
    ...['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(id => [id, JSON.stringify({ ...value, preset: id })]),
  ];
  const storage = copy(JSON.stringify({ ...value, preset: 'base' }), JSON.stringify(entries));

  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('A', storage))).toEqual({ ...value, preset: 'first' });
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('I', storage))).toEqual({ ...value, preset: 'base' });
});

it('does not evict a scoped preference when projecting an unscoped write', () => {
  const previous: WorkspaceState = { version: 2, preset: 'previous', layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } } };
  const entries = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(id => [id, JSON.stringify(previous)]);
  const storage = copy(null, JSON.stringify(entries));

  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('H', storage), {
    scope: undefined, state: { ...previous, preset: 'base edit' },
  })).toEqual(previous);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('T1 projects the same preference as writing to a copy held under a storage refusal', () => {
  fc.assert(fc.property(fc.option(raw, { nil: null }), rawIndex, targetScope, targetScope, state, fc.boolean(),
    (base, index, from, to, state, refuses) => {
      const projecting = copy(base, index);
      const physical = copy(base, index);
      if (refuses) physical.setItem.mockImplementation(() => { throw new Error('quota'); });
      const release = holdWorkspacePreference(keys, physical);
      try {
        const target = (scope: string | undefined, storage: ReturnType<typeof copy>) =>
          scope === undefined ? storage : scopedWorkspaceStorage(scope, storage);
        writeWorkspacePreference(keys, state, target(from, physical));
        expect(readWorkspacePreference(keys, target(to, projecting), { scope: from, state }))
          .toEqual(readWorkspacePreference(keys, target(to, physical)));
        expect(projecting.setItem).not.toHaveBeenCalled();
      } finally {
        release();
      }
    }), { seed: 3548, numRuns: 500 });
});

it('T1 keeps index bytes and recency when an equal scoped preference is written', () => {
  fc.assert(fc.property(state, preference => {
    const { maximized: _maximized, ...persisted } = preference;
    const bytes = JSON.stringify([['A', 'null'], ['B', JSON.stringify(persisted)]]);
    const storage = copy(null, bytes);
    writeWorkspacePreference(keys, preference, scopedWorkspaceStorage('B', storage));
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem(`${keys.current}:scopes`)).toBe(bytes);
  }), { seed: 3548, numRuns: 100 });
});
