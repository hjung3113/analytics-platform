import { expect, it } from 'vitest';
import { holdWorkspacePreference, readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, writeWorkspacePreference, workspaceStorageKeys } from '../storage';
import type { WorkspaceState } from '../types';

// Workspace storage key contract
{
const keys = standaloneWorkspaceKeys('impl12-layout');
const state = (preset: string): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
});

it('retains eight distinct recent scopes, promotes rewrites and skips malformed entries', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
  const scoped = (id: string) => scopedWorkspaceStorage(id, storage);
  values.set(`${keys.current}:scopes`, JSON.stringify([['s0', JSON.stringify(state('current')), 'extra'], [3, 'bad'], ['s0', null], 42]));
  expect(readWorkspacePreference(keys, scoped('s0'))).toBeNull();
  writeWorkspacePreference(keys, state('base'), storage);
  for (let index = 1; index <= 8; index++) {
    writeWorkspacePreference(keys, state(`p${index}`), scoped(`s${index}`));
  }
  writeWorkspacePreference(keys, state('promoted'), scoped('s1'));
  writeWorkspacePreference(keys, state('new'), scoped('s9'));
  expect(readWorkspacePreference(keys, scoped('s1'))).toEqual(state('promoted'));
  expect(readWorkspacePreference(keys, scoped('s2'))).toEqual(state('base'));
  expect(readWorkspacePreference(keys, scoped('s3'))).toEqual(state('p3'));
  expect(readWorkspacePreference(keys, scoped('s9'))).toEqual(state('new'));
  expect(readWorkspacePreference(keys, scoped('s0'))).toEqual(state('base'));
});

it('uses unscoped browser storage when scope data are corrupt or non-array', () => {
  try {
    writeWorkspacePreference(keys, state('base'));
    for (const index of ['{', '{}', '[[false,null]]']) {
      localStorage.setItem(`${keys.current}:scopes`, index);
      expect(readWorkspacePreference(keys, scopedWorkspaceStorage('somewhere'))).toEqual(state('base'));
    }
    writeWorkspacePreference(keys, state('current'), scopedWorkspaceStorage('somewhere'));
    expect(readWorkspacePreference(keys, scopedWorkspaceStorage('somewhere'))).toEqual(state('current'));
    expect(readWorkspacePreference(keys)).toEqual(state('base'));
  } finally {
    localStorage.removeItem(keys.current);
    localStorage.removeItem(`${keys.current}:scopes`);
  }
});

it('continues in memory when storage access is refused', () => {
  const blocked = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  expect(readWorkspacePreference(keys, blocked)).toBeNull();
  expect(() => writeWorkspacePreference(keys, state('main'), blocked)).not.toThrow();
  expect(() => writeWorkspacePreference(keys, state('main'), scopedWorkspaceStorage('s1', blocked))).not.toThrow();
});

it.each(['base', 'scoped'] as const)('holds a refused %s write until the last holder releases', kind => {
  let value: string | null = null;
  let refuses = false;
  const storage = {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      if (refuses) throw new Error('quota');
      value = next;
    },
  };
  const target = kind === 'base' ? storage : scopedWorkspaceStorage('A', storage);
  const other = kind === 'base' ? { ...storage } : scopedWorkspaceStorage('A', { ...storage });
  const otherKey = standaloneWorkspaceKeys('other-layout');
  writeWorkspacePreference(keys, state('stored'), target);
  refuses = true;
  writeWorkspacePreference(keys, state('no holder'), target);
  expect(readWorkspacePreference(keys, target)).toEqual(state('stored'));

  const first = holdWorkspacePreference(keys, storage);
  const second = holdWorkspacePreference({ ...keys }, storage);
  writeWorkspacePreference(keys, state('held'), target);
  expect(readWorkspacePreference(keys, target)).toEqual(state('held'));
  expect(readWorkspacePreference(keys, other)).toEqual(state('stored'));
  expect(readWorkspacePreference(otherKey, target)).toEqual(state('stored'));

  first();
  expect(readWorkspacePreference(keys, target)).toEqual(state('held'));
  second();
  expect(readWorkspacePreference(keys, target)).toEqual(state('stored'));
});

it('retries an equal held base on the next write, then reads live storage again', () => {
  const storage = {
    getItem: () => value,
    setItem: (key: string, next: string) => {
      expect(key).toBe(keys.current);
      if (refuses) throw new Error('quota');
      value = next;
      writes++;
    },
  };
  let value: string | null = null;
  let refuses = true;
  let writes = 0;
  const release = holdWorkspacePreference(keys, storage);
  try {
    writeWorkspacePreference(keys, state('refused'), storage);
    refuses = false;
    writeWorkspacePreference(keys, state('refused'), storage);
    expect(writes).toBe(1);
    writeWorkspacePreference(keys, state('refused'), storage);
    expect(writes).toBe(1);
    value = JSON.stringify(state('other tab'));
    expect(readWorkspacePreference(keys, storage)).toEqual(state('other tab'));
  } finally {
    release();
  }
});
}


// Scoped index validation
{
const state = (preset: string): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
});
const memoryStore = (values: Map<string, string>) => ({
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
});

it('writes a scope index containing only valid unique scopes after replacing a saved scope', () => {
  const keys = workspaceStorageKeys('operator', 'analysis', 'two');
  const key = `${keys.current}:scopes`;
  const other = JSON.stringify(state('other'));
  const values = new Map([[key, JSON.stringify([
    [1, other], ['bad-value', 7], ['selected', JSON.stringify(state('old'))], ['another', other],
  ])]]);
  const storage = memoryStore(values);
  writeWorkspacePreference(keys, state('new'), scopedWorkspaceStorage('selected', storage));
  expect(JSON.parse(values.get(key)!)).toEqual([['selected', JSON.stringify(state('new'))], ['another', other]]);
});

it('keeps a fresh scope index clean when its previous value is unreadable or the wrong shape', () => {
  const keys = workspaceStorageKeys('operator', 'analysis', 'three');
  const key = `${keys.current}:scopes`;
  for (const malformed of ['{', '{}']) {
    const values = new Map([[key, malformed]]);
    const storage = memoryStore(values);
    writeWorkspacePreference(keys, state('new'), scopedWorkspaceStorage('selected', storage));
    expect(JSON.parse(values.get(key)!)).toEqual([['selected', JSON.stringify(state('new'))]]);
  }
});
}
