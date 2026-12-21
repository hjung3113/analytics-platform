import { expect, it, vi } from 'vitest';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import type { WorkspaceState } from '../types';
import { stageOnHandle, writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('held-layout');
const state: WorkspaceState = {
  version: 2, preset: 'main', layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
};
const refusing: PanelWorkspaceStorage = {
  getItem: () => null,
  setItem() { throw new Error('quota'); },
};

it('retains a refused write when a second workspace acquires the same key', () => {
  const first = holdWorkspace(keys, refusing, () => {});
  try {
    writeThroughStore(keys, state, null, refusing);
    const second = holdWorkspace({ ...keys }, refusing, () => {});
    try {
      // overlay-read: reader contract: refused write held while a second holder has the same key
      expect(readWorkspaceRecord(keys, refusing, null).input).toEqual(state);
    } finally {
      second.release();
    }
  } finally {
    first.release();
  }
});

it('registers the first holder and forgets its refused write on final release', () => {
  const first = holdWorkspace(keys, refusing, () => {});
  try {
    writeThroughStore(keys, state, null, refusing);
    // overlay-read: reader contract: refused write held while its holder remains
    expect(readWorkspaceRecord(keys, refusing, null).input).toEqual(state);
  } finally {
    first.release();
  }
  // overlay-read: reader contract: refused write forgotten on final release
  expect(readWorkspaceRecord(keys, refusing, null).input).toBeNull();
});

it('does not promote an equal retry while another refused scope is newer', () => {
  let disk: string | null = null;
  let refuses = true;
  const storage: PanelWorkspaceStorage = {
    getItem: () => disk,
    setItem(_key, value) {
      if (refuses) throw new Error('quota');
      disk = value;
    },
  };
  const holder = holdWorkspace(keys, storage, () => {});
  const write = (scope: string) => writeThroughStore(keys, state, scope, storage);
  try {
    write('A');
    write('B');
    write('A');
    refuses = false;
    write('C');
    const saved: [string, string][] = JSON.parse(disk ?? '[]');
    expect(saved.map(([scope]) => scope)).toEqual(['C', 'B', 'A']);
  } finally {
    holder.release();
  }
});

it('retains the eighth refused scope and drops the oldest on the ninth', () => {
  const holder = holdWorkspace(keys, refusing, () => {});
  const write = (scope: string) => writeThroughStore(keys, state, scope, refusing);
  try {
    for (const scope of 'ABCDEFGH') write(scope);
    // overlay-read: reader contract: refused scoped write held by the holder
    expect(readWorkspaceRecord(keys, refusing, 'A').input).toEqual(state);

    // Writing the ninth scope evicts 'A' (oldest) from refusedScopes while keeping 'B'..'I'.
    // With empty disk and refused setItem, the last Map.set on a non-empty refusedScopes map holds ['B'..'I'].
    const sets = vi.spyOn(Map.prototype, 'set');
    try {
      write('I');
      const refusedMap = [...sets.mock.contexts].reverse().find(
        (ctx): ctx is Map<string, string> => ctx instanceof Map && ctx.size === 8 && ctx.has('I') && !ctx.has('A') && [...ctx.keys()][0] === 'B',
      );
      expect(refusedMap ? [...refusedMap.keys()] : []).toEqual([...'BCDEFGHI']);
    } finally {
      sets.mockRestore();
    }
  } finally {
    holder.release();
  }
});

it('uses the versioned standalone key for physical reads and writes', () => {
  const getItem = vi.fn(() => null);
  const setItem = vi.fn();
  const storage = { getItem, setItem };
  const standaloneKeys = standaloneWorkspaceKeys('saved-layout');
  writeThroughStore(standaloneKeys, state, null, storage);
  expect(getItem).toHaveBeenCalledWith('saved-layout:v2');
  expect(setItem).toHaveBeenCalledWith('saved-layout:v2', JSON.stringify(state));
});

it('tolerates denial of access to the browser storage object itself', () => {
  const getter = vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new Error('denied');
  });
  try {
    const holder = holdWorkspace(keys, undefined, () => {});
    // overlay-read: reader contract: no storage object reads as empty
    expect(readWorkspaceRecord(keys, undefined, null).input).toBeNull();
    stageOnHandle(holder, keys, state, 'A');
    // overlay-read: reader contract: staged bytes read through the store without a storage object
    expect(readWorkspaceRecord(keys, undefined, 'A').input).toEqual(state);
    expect(() => holder.release()).not.toThrow();
  } finally {
    getter.mockRestore();
  }
});
