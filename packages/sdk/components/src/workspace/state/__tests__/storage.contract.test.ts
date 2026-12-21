import { afterEach, expect, it } from 'vitest';
import { RECENT_SCOPE_LIMIT, serializePreference, standaloneWorkspaceKeys, workspaceStorageKeys, type PanelWorkspaceStorage } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import { readBackedRecord } from './backedRecord';
import type { WorkspaceState } from '../types';
import { writeRawBaseRecord } from './seedStorage';
import { testEnv, testView, writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('impl12-layout');
const state = (preset: string): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
});

function memoryStorage(initial: [string, string][] = []) {
  const values = new Map<string, string>(initial);
  const storage: PanelWorkspaceStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
  return { values, storage };
}

afterEach(() => {
  localStorage.removeItem(keys.current);
  localStorage.removeItem(`${keys.current}:scopes`);
});

it('retains eight distinct recent scopes, promotes rewrites and skips malformed entries', () => {
  const { values, storage } = memoryStorage([
    [`${keys.current}:scopes`, JSON.stringify([['s0', serializePreference(state('current')), 'extra'], [3, 'bad'], ['s0', null], 42])],
  ]);
  // overlay-read: reader contract: malformed scope entry reads as absent
  expect(readWorkspaceRecord(keys, storage, 's0').input).toBeNull();
  writeRawBaseRecord(storage, keys, state('base'));
  for (let index = 1; index <= 8; index++) {
    writeThroughStore(keys, state(`p${index}`), `s${index}`, storage);
  }
  writeThroughStore(keys, state('promoted'), 's1', storage);
  writeThroughStore(keys, state('new'), 's9', storage);

  const savedIndex = JSON.parse(values.get(`${keys.current}:scopes`)!) as [string, string][];
  expect(savedIndex).toHaveLength(RECENT_SCOPE_LIMIT);
  expect(savedIndex.map(([id]) => id)).toEqual(['s9', 's1', 's8', 's7', 's6', 's5', 's4', 's3']);

  // overlay-read: reader contract: promoted scope re-read after the writes
  expect(readWorkspaceRecord(keys, storage, 's1').input).toEqual(state('promoted'));
  // overlay-read: reader contract: evicted scope falls back to the base
  expect(readWorkspaceRecord(keys, storage, 's2').input).toEqual(state('base'));
  // overlay-read: reader contract: retained scope re-read after the writes
  expect(readWorkspaceRecord(keys, storage, 's3').input).toEqual(state('p3'));
  // overlay-read: reader contract: newest scope re-read after the writes
  expect(readWorkspaceRecord(keys, storage, 's9').input).toEqual(state('new'));
  // overlay-read: reader contract: dropped malformed scope falls back to the base
  expect(readWorkspaceRecord(keys, storage, 's0').input).toEqual(state('base'));
  // Physical: the rewrites reached backing storage.
  expect(readBackedRecord(storage, keys, 's1').input).toEqual(state('promoted'));
  expect(readBackedRecord(storage, keys, 's9').input).toEqual(state('new'));
  expect(readBackedRecord(storage, keys, 's2').input).toEqual(state('base'));
  // Physical: the retained scope keeps its own payload, not the base or a neighbour's.
  expect(readBackedRecord(storage, keys, 's3')).toEqual({ raw: serializePreference(state('p3')), input: state('p3') });
});

it('uses unscoped browser storage when scope data are corrupt or non-array', () => {
  writeRawBaseRecord(localStorage, keys, state('base'));
  for (const index of ['{', '{}', '[[false,null]]']) {
    localStorage.setItem(`${keys.current}:scopes`, index);
    // overlay-read: reader contract: corrupt scope index reads the base
    expect(readWorkspaceRecord(keys, localStorage, 'somewhere').input).toEqual(state('base'));
  }
  writeThroughStore(keys, state('current'), 'somewhere', localStorage);
  // overlay-read: reader contract: scope written over a corrupt index is read back
  expect(readWorkspaceRecord(keys, localStorage, 'somewhere').input).toEqual(state('current'));
  // overlay-read: reader contract: base is untouched by a scope write
  expect(readWorkspaceRecord(keys, localStorage, null).input).toEqual(state('base'));
  // Physical: the write reached browser storage.
  expect(readBackedRecord(localStorage, keys, 'somewhere')).toEqual({
    raw: serializePreference(state('current')), input: state('current'),
  });
  // Physical: the scope write left the base record as written.
  expect(readBackedRecord(localStorage, keys)).toEqual({ raw: serializePreference(state('base')), input: state('base') });
});

it('continues in memory when storage access is refused', () => {
  const blocked: PanelWorkspaceStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  // overlay-read: reader contract: refused storage access reads as empty
  expect(readWorkspaceRecord(keys, blocked, null).input).toBeNull();
  expect(() => writeThroughStore(keys, state('main'), null, blocked)).not.toThrow();
  expect(() => writeThroughStore(keys, state('main'), 's1', blocked)).not.toThrow();
});

it.each(['base', 'scoped'] as const)('holds a refused %s write until the last holder releases', kind => {
  let value: string | null = null;
  let refuses = false;
  const storage: PanelWorkspaceStorage = {
    getItem: () => value,
    setItem: (_key, next) => {
      if (refuses) throw new Error('quota');
      value = next;
    },
  };
  const scope = kind === 'base' ? null : 'A';
  const other = { ...storage };
  const otherKey = standaloneWorkspaceKeys('other-layout');
  writeThroughStore(keys, state('stored'), scope, storage);
  refuses = true;
  writeThroughStore(keys, state('no holder'), scope, storage);
  // overlay-read: reader contract: refused write leaves the stored value
  expect(readWorkspaceRecord(keys, storage, scope).input).toEqual(state('stored'));

  const first = holdWorkspace(keys, storage, () => {});
  const second = holdWorkspace({ ...keys }, storage, () => {});
  writeThroughStore(keys, state('held'), scope, storage);
  // overlay-read: reader contract: held refused write is overlaid while holders remain
  expect(readWorkspaceRecord(keys, storage, scope).input).toEqual(state('held'));
  // overlay-read: reader contract: held bytes stay with their own keys
  expect(readWorkspaceRecord(keys, other, scope).input).toEqual(state('stored'));
  // overlay-read: reader contract: held bytes stay with their own keys
  expect(readWorkspaceRecord(otherKey, storage, scope).input).toEqual(state('stored'));

  first.release();
  // overlay-read: reader contract: held refused write survives the first release
  expect(readWorkspaceRecord(keys, storage, scope).input).toEqual(state('held'));
  second.release();
  // overlay-read: reader contract: held refused write is dropped by the last release
  expect(readWorkspaceRecord(keys, storage, scope).input).toEqual(state('stored'));
});

it('retries an equal held base on the next write, then reads live storage again', () => {
  let value: string | null = null;
  let refuses = true;
  let writes = 0;
  const storage: PanelWorkspaceStorage = {
    getItem: () => value,
    setItem: (key, next) => {
      expect(key).toBe(keys.current);
      if (refuses) throw new Error('quota');
      value = next;
      writes++;
    },
  };
  const holder = holdWorkspace(keys, storage, () => {});
  try {
    writeThroughStore(keys, state('refused'), null, storage);
    refuses = false;
    writeThroughStore(keys, state('refused'), null, storage);
    expect(writes).toBe(1);
    writeThroughStore(keys, state('refused'), null, storage);
    expect(writes).toBe(1);
    value = JSON.stringify(state('other tab'));
    // overlay-read: reader contract: live storage is read again after the held write is dropped
    expect(readWorkspaceRecord(keys, storage, null).input).toEqual(state('other tab'));
  } finally {
    holder.release();
  }
});

it.each(['base', 'scoped'] as const)('does not retry refused %s bytes on a subsequent pagehide', kind => {
  const scope = kind === 'base' ? null : 's1';
  let attempts = 0;
  const storage: PanelWorkspaceStorage = {
    getItem: () => null,
    setItem: () => {
      attempts++;
      throw new Error('quota');
    },
  };
  const holder = holdWorkspace(keys, storage, () => {});
  try {
    holder.present(testView(state('refused'), scope, { consumed: false }, ['a', 'b']), testEnv(keys, ['a', 'b']));
    window.dispatchEvent(new Event('pagehide'));
    expect(attempts).toBe(1);
    window.dispatchEvent(new Event('pagehide'));
    expect(attempts).toBe(1);
  } finally {
    holder.release();
  }
});

it('writes a scope index containing only valid unique scopes after replacing a saved scope', () => {
  const scopedKeys = workspaceStorageKeys('operator', 'analysis', 'two');
  const key = `${scopedKeys.current}:scopes`;
  const other = serializePreference(state('other'));
  const { values, storage } = memoryStorage([
    [key, JSON.stringify([[1, other], ['bad-value', 7], ['selected', serializePreference(state('old'))], ['another', other]])],
  ]);
  writeThroughStore(scopedKeys, state('new'), 'selected', storage);
  expect(JSON.parse(values.get(key)!)).toEqual([['selected', serializePreference(state('new'))], ['another', other]]);
});

it('keeps a fresh scope index clean when its previous value is unreadable or the wrong shape', () => {
  const scopedKeys = workspaceStorageKeys('operator', 'analysis', 'three');
  const key = `${scopedKeys.current}:scopes`;
  for (const malformed of ['{', '{}']) {
    const { values, storage } = memoryStorage([[key, malformed]]);
    writeThroughStore(scopedKeys, state('new'), 'selected', storage);
    expect(JSON.parse(values.get(key)!)).toEqual([['selected', serializePreference(state('new'))]]);
  }
});
