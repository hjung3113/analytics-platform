import { afterEach, expect, it, vi } from 'vitest';
import { restoreWorkspace } from '../read';
import { RECENT_SCOPE_LIMIT, serializePreference, standaloneWorkspaceKeys, WORKSPACE_WRITE_DELAY_MS, workspaceStorageKeys, type PanelWorkspaceStorage } from '../storage';
import { createWorkspaceStore, parseStoreEntry, resetWorkspaceStoresForTests } from '../store';
import type { Command, Ctx, WorkspaceState } from '../types';
import { writeRawBaseRecord, writeRawScopeIndex } from './seedStorage';

const keys = standaloneWorkspaceKeys('impl12-layout');
const baseCtx: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a'],
    primaryId: 'a',
    initialMode: 'fit',
    initialPreset: 'base',
    presets: [
      { id: 'base', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'current', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'promoted', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'new', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'old', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'other', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'stored', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'refused', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'main', layout: { type: 'group', panels: ['a'], active: 'a' } },
      { id: 'other tab', layout: { type: 'group', panels: ['a'], active: 'a' } },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `p${i}`,
        layout: { type: 'group' as const, panels: ['a'], active: 'a' },
      })),
    ],
  },
};

const state = (preset: string): WorkspaceState => ({
  version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
});

function readState(store: ReturnType<typeof createWorkspaceStore>, scope: string | null): WorkspaceState {
  const entry = store.read(scope);
  if (entry.kind === 'slot') return entry.slot.state;
  const opened = restoreWorkspace(parseStoreEntry(entry), baseCtx);
  store.commit(scope, entry, {
    state: opened.state,
    edited: false,
    hasStoredState: opened.hasStoredState,
    openingState: opened.state,
  });
  return opened.state;
}

function edit(store: ReturnType<typeof createWorkspaceStore>, scope: string | null, ...commands: Command[]): WorkspaceState {
  const before = readState(store, scope);
  expect(store.dispatch(scope, commands, baseCtx, before)).toBe(true);
  return readState(store, scope);
}

function memoryStorage(initial: [string, string][] = []) {
  const values = new Map<string, string>(initial);
  const storage: PanelWorkspaceStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
  return { values, storage };
}

afterEach(() => {
  resetWorkspaceStoresForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('retains eight distinct recent scopes, promotes rewrites and skips malformed entries', () => {
  const { values, storage } = memoryStorage([
    [`${keys.current}:scopes`, JSON.stringify([['s0', serializePreference(state('current')), 'extra'], [3, 'bad'], ['s0', null], 42])],
  ]);
  const store = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(store.read('s0'))).toBeNull();

  writeRawBaseRecord(storage, keys, state('base'));
  // Fresh store reads the seeded base record after verifying malformed s0 was skipped.
  const seeded = createWorkspaceStore(keys, storage);
  for (let index = 1; index <= 8; index++) {
    edit(seeded, `s${index}`, { type: 'preset', id: `p${index}` });
  }
  edit(seeded, 's1', { type: 'preset', id: 'promoted' });
  edit(seeded, 's9', { type: 'preset', id: 'new' });
  seeded.flush();

  const savedIndex = JSON.parse(values.get(`${keys.current}:scopes`)!) as [string, string][];
  expect(savedIndex).toHaveLength(RECENT_SCOPE_LIMIT);
  expect(savedIndex.map(([id]) => id)).toEqual(['s9', 's1', 's8', 's7', 's6', 's5', 's4', 's3']);

  expect(readState(seeded, 's1').preset).toBe('promoted');
  expect(readState(seeded, 's2').preset).toBe('base');
  expect(readState(seeded, 's3').preset).toBe('p3');
  expect(readState(seeded, 's9').preset).toBe('new');
  expect(readState(seeded, 's0').preset).toBe('base');
});

it('uses unscoped browser storage when scope data are corrupt or non-array', () => {
  try {
    writeRawBaseRecord(localStorage, keys, state('base'));
    for (const index of ['{', '{}', '[[false,null]]']) {
      localStorage.setItem(`${keys.current}:scopes`, index);
      const store = createWorkspaceStore(keys, localStorage);
      expect(parseStoreEntry(store.read('somewhere'))).toEqual(state('base'));
    }
    const store = createWorkspaceStore(keys, localStorage);
    edit(store, 'somewhere', { type: 'preset', id: 'current' });
    store.flush();
    expect(parseStoreEntry(createWorkspaceStore(keys, localStorage).read('somewhere'))).toEqual(state('current'));
    expect(parseStoreEntry(createWorkspaceStore(keys, localStorage).read(null))).toEqual(state('base'));
  } finally {
    localStorage.removeItem(keys.current);
    localStorage.removeItem(`${keys.current}:scopes`);
  }
});

it('continues in memory when storage access is refused', () => {
  const blocked: PanelWorkspaceStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  const store = createWorkspaceStore(keys, blocked);
  expect(parseStoreEntry(store.read(null))).toBeNull();
  expect(() => {
    edit(store, null, { type: 'preset', id: 'main' });
    edit(store, 's1', { type: 'preset', id: 'promoted' });
    store.flush();
  }).not.toThrow();
  expect(readState(store, null).preset).toBe('main');
  expect(readState(store, 's1').preset).toBe('promoted');
});

// Replaces the legacy holder refcount test; residual 2 in arrangement.model.property.test.ts
// covers base refused-write survival after unmount, while this also checks scoped isolation and retry.
it.each(['base', 'scoped'] as const)('keeps a refused %s write shown, isolates other keys, and retries on pagehide', kind => {
  const scope = kind === 'base' ? null : 'A';
  let refuses = false;
  const data = new Map<string, string>();
  const storage: PanelWorkspaceStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, next) => {
      if (refuses) throw new Error('quota');
      data.set(key, next);
    },
  };
  const otherKey = standaloneWorkspaceKeys('other-layout');
  const store = createWorkspaceStore(keys, storage);
  const otherStore = createWorkspaceStore(otherKey, storage);

  edit(store, scope, { type: 'preset', id: 'stored' });
  store.flush();
  refuses = true;
  edit(store, scope, { type: 'preset', id: 'refused' });
  store.flush();

  expect(readState(store, scope).preset).toBe('refused');
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read(scope))).toEqual(state('stored'));
  expect(parseStoreEntry(otherStore.read(scope))).toBeNull();

  refuses = false;
  window.dispatchEvent(new Event('pagehide'));
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read(scope))).toEqual(state('refused'));
});

it('retries an equal refused write on the next write, then reads live storage on next open', () => {
  vi.useFakeTimers();
  let refuses = true;
  let writes = 0;
  const data = new Map<string, string>();
  const storage: PanelWorkspaceStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, next) => {
      expect(key).toBe(keys.current);
      if (refuses) throw new Error('quota');
      data.set(key, next);
      writes++;
    },
  };
  vi.stubGlobal('localStorage', storage);
  const store = createWorkspaceStore(keys, storage);
  const unsub = store.subscribe(null, vi.fn());
  try {
    edit(store, null, { type: 'preset', id: 'refused' });
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toBe(0);
    expect(readState(store, null).preset).toBe('refused');

    refuses = false;
    edit(store, null, { type: 'preset', id: 'base' }, { type: 'preset', id: 'refused' });
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toBe(1);

    // Same edit once clean writes nothing further.
    edit(store, null, { type: 'preset', id: 'base' }, { type: 'preset', id: 'refused' });
    vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
    expect(writes).toBe(1);
  } finally {
    unsub();
  }

  const external = serializePreference(state('other tab'));
  data.set(keys.current, external);
  window.dispatchEvent(new StorageEvent('storage', { key: keys.current, newValue: external }));
  expect(parseStoreEntry(store.read(null))).toEqual(state('other tab'));
});

it('writes a scope index containing only valid unique scopes after replacing a saved scope', () => {
  const scopedKeys = workspaceStorageKeys('operator', 'analysis', 'two');
  const key = `${scopedKeys.current}:scopes`;
  const other = serializePreference(state('other'));
  const { values, storage } = memoryStorage([
    [key, JSON.stringify([[1, other], ['bad-value', 7], ['selected', serializePreference(state('old'))], ['another', other]])],
  ]);
  const store = createWorkspaceStore(scopedKeys, storage);
  edit(store, 'selected', { type: 'preset', id: 'new' });
  store.flush();
  expect(JSON.parse(values.get(key)!)).toEqual([['selected', serializePreference(state('new'))], ['another', other]]);
});

it('keeps a fresh scope index clean when its previous value is unreadable or the wrong shape', () => {
  const scopedKeys = workspaceStorageKeys('operator', 'analysis', 'three');
  const key = `${scopedKeys.current}:scopes`;
  for (const malformed of ['{', '{}']) {
    const { values, storage } = memoryStorage([[key, malformed]]);
    const store = createWorkspaceStore(scopedKeys, storage);
    edit(store, 'selected', { type: 'preset', id: 'new' });
    store.flush();
    expect(JSON.parse(values.get(key)!)).toEqual([['selected', serializePreference(state('new'))]]);
  }
});
