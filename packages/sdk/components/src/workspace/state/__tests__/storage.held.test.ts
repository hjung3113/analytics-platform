import { expect, it, vi } from 'vitest';
import {
  holdWorkspacePreference, readWorkspacePreference, scopedWorkspaceStorage,
  standaloneWorkspaceKeys, writeWorkspacePreference, type PanelWorkspaceStorage,
} from '../storage';
import type { WorkspaceState } from '../types';

const keys = standaloneWorkspaceKeys('held-layout');
const state: WorkspaceState = {
  version: 2, preset: 'main', layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
};
const refusing: PanelWorkspaceStorage = {
  getItem: () => null,
  setItem() { throw new Error('quota'); },
};

it('retains a refused write when a second workspace acquires the same key', () => {
  const releaseFirst = holdWorkspacePreference(keys, refusing);
  try {
    writeWorkspacePreference(keys, state, refusing);
    const releaseSecond = holdWorkspacePreference({ ...keys }, refusing);
    try {
      expect(readWorkspacePreference(keys, refusing)).toEqual(state);
    } finally {
      releaseSecond();
    }
  } finally {
    releaseFirst();
  }
});

it('registers the first holder and forgets its refused write on final release', () => {
  const release = holdWorkspacePreference(keys, refusing);
  try {
    writeWorkspacePreference(keys, state, refusing);
    expect(readWorkspacePreference(keys, refusing)).toEqual(state);
  } finally {
    release();
  }
  expect(readWorkspacePreference(keys, refusing)).toBeNull();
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
  const release = holdWorkspacePreference(keys, storage);
  const write = (scope: string) => writeWorkspacePreference(keys, state, scopedWorkspaceStorage(scope, storage));
  try {
    write('A');
    write('B');
    write('A');
    refuses = false;
    write('C');
    const saved: [string, string][] = JSON.parse(disk ?? '[]');
    expect(saved.map(([scope]) => scope)).toEqual(['C', 'B', 'A']);
  } finally {
    release();
  }
});

it('retains the eighth refused scope and drops the oldest on the ninth', () => {
  const release = holdWorkspacePreference(keys, refusing);
  const write = (scope: string) => writeWorkspacePreference(keys, state, scopedWorkspaceStorage(scope, refusing));
  try {
    for (const scope of 'ABCDEFGH') write(scope);
    expect(readWorkspacePreference(keys, scopedWorkspaceStorage('A', refusing))).toEqual(state);

    // Reads use a capped projection even if the retained map grows without bound.
    // With empty disk and a refused setItem, the last Map.set belongs to the retained put.
    const sets = vi.spyOn(Map.prototype, 'set');
    try {
      write('I');
      const retained = sets.mock.contexts.at(-1) as Map<string, string>;
      expect([...retained.keys()]).toEqual([...'BCDEFGHI']);
    } finally {
      sets.mockRestore();
    }
  } finally {
    release();
  }
});

it('uses the versioned standalone key for physical reads and writes', () => {
  const getItem = vi.fn(() => null);
  const setItem = vi.fn();
  const storage = { getItem, setItem };
  writeWorkspacePreference(standaloneWorkspaceKeys('saved-layout'), state, storage);
  expect(getItem).toHaveBeenCalledWith('saved-layout:v2');
  expect(setItem).toHaveBeenCalledWith('saved-layout:v2', JSON.stringify(state));
});

it('tolerates denial of access to the browser storage object itself', () => {
  const getter = vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new Error('denied');
  });
  try {
    const release = holdWorkspacePreference(keys);
    expect(readWorkspacePreference(keys)).toBeNull();
    expect(readWorkspacePreference(keys, scopedWorkspaceStorage('A'), { scope: 'A', state })).toBeNull();
    expect(() => writeWorkspacePreference(keys, state, scopedWorkspaceStorage('A'))).not.toThrow();
    expect(release).not.toThrow();
  } finally {
    getter.mockRestore();
  }
});
