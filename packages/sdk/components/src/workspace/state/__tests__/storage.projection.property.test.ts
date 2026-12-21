import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { standaloneWorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import type { WorkspaceState } from '../types';
import { readBackedRecord } from './backedRecord';
import { stageOnHandle, writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('projection');
const scope = fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J');
const targetScope = fc.option(scope, { nil: null });
const state = fc.string({ maxLength: 12 }).map((preset): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
  maximized: { panelId: 'a', restore: { openEdges: [] } },
}));
const raw = fc.oneof(fc.constant(''), fc.constant('{'), state.map(value => JSON.stringify(value)));
const index = fc.array(fc.oneof(fc.tuple(scope, raw), fc.constant(null), fc.tuple(scope, fc.integer()), fc.tuple(scope)), { maxLength: 10 });
const rawIndex = fc.oneof(fc.constant(null), fc.constant(''), fc.constant('{'), index.map(value => JSON.stringify(value)));

function copy(base: string | null, indexValue: string | null, targetKeys = keys) {
  const values = new Map<string, string | null>([[targetKeys.current, base], [`${targetKeys.current}:scopes`, indexValue]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

it('projects the same preference as writing to a copy, with zero writes during the read', () => {
  fc.assert(fc.property(fc.option(raw, { nil: null }), rawIndex, targetScope, targetScope, state,
    (base, idx, from, to, value) => {
      const projecting = copy(base, idx);
      const physical = copy(base, idx);
      writeThroughStore(keys, value, from, physical);
      // Physical oracle: a successful write to the copy, read from the adapter and never through the store.
      const expected = readBackedRecord(physical, keys, to, { unreadableAsAbsent: true }).input;

      const holder = holdWorkspace(keys, projecting, () => {});
      try {
        stageOnHandle(holder, keys, value, from);
        // overlay-read: subject; the projecting adapter's held bytes are read through the store
        const actual = readWorkspaceRecord(keys, projecting, to).input;
        expect(actual).toEqual(expected);
        expect(projecting.setItem).not.toHaveBeenCalled();
      } finally {
        holder.release();
      }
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

  // overlay-read: reader contract: first valid scope value wins
  expect(readWorkspaceRecord(keys, storage, 'A').input).toEqual({ ...value, preset: 'first' });
  // overlay-read: reader contract: scope outside the eight-scope index falls back to the base
  expect(readWorkspaceRecord(keys, storage, 'I').input).toEqual({ ...value, preset: 'base' });
});

it('does not evict a scoped preference when projecting an unscoped write', () => {
  const previous: WorkspaceState = { version: 2, preset: 'previous', layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } } };
  const entries = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(id => [id, JSON.stringify(previous)]);
  const storage = copy(null, JSON.stringify(entries));

  const holder = holdWorkspace(keys, storage, () => {});
  try {
    stageOnHandle(holder, keys, { ...previous, preset: 'base edit' }, null);
    // overlay-read: subject; the projected scope entry is read through the store
    expect(readWorkspaceRecord(keys, storage, 'H').input).toEqual(previous);
    expect(storage.setItem).not.toHaveBeenCalled();
  } finally {
    holder.release();
  }
});

it('T1 projects the same preference as writing to a copy held under a storage refusal', () => {
  const physKeys = standaloneWorkspaceKeys('projection-physical');
  const projKeys = standaloneWorkspaceKeys('projection-projecting');
  fc.assert(fc.property(fc.option(raw, { nil: null }), rawIndex, targetScope, targetScope, state, fc.boolean(),
    (base, idx, from, to, value, refuses) => {
      const projecting = copy(base, idx, projKeys);
      const physical = copy(base, idx, physKeys);
      if (refuses) physical.setItem.mockImplementation(() => { throw new Error('quota'); });
      const physHolder = holdWorkspace(physKeys, physical, () => {});
      const projHolder = holdWorkspace(projKeys, projecting, () => {});
      try {
        writeThroughStore(physKeys, value, from, physical);
        // overlay-read: projection oracle; includes refusals, which are the subject
        const expected = readWorkspaceRecord(physKeys, physical, to).input;
        stageOnHandle(projHolder, projKeys, value, from);
        // overlay-read: subject; the projecting adapter's held bytes are read through the store
        expect(readWorkspaceRecord(projKeys, projecting, to).input).toEqual(expected);
        expect(projecting.setItem).not.toHaveBeenCalled();
      } finally {
        projHolder.release();
        physHolder.release();
      }
    }), { seed: 3548, numRuns: 500 });
});

it('T1 keeps index bytes and recency when an equal scoped preference is written', () => {
  fc.assert(fc.property(state, preference => {
    const { maximized: _maximized, ...persisted } = preference;
    const bytes = JSON.stringify([['A', 'null'], ['B', JSON.stringify(persisted)]]);
    const storage = copy(null, bytes);
    writeThroughStore(keys, preference, 'B', storage);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem(`${keys.current}:scopes`)).toBe(bytes);
  }), { seed: 3548, numRuns: 100 });
});
