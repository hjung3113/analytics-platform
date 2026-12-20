import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace, restoreWorkspace } from '../read';
import { standaloneWorkspaceKeys, workspaceStorageKeys } from '../storage';
import { createWorkspaceStore, parseStoreEntry } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import { writeRawBaseRecord } from './seedStorage';

const root = { type: 'group' as const, panels: ['a'], active: 'a' };
const legacy = { v: 1, preset: 'main', layout: root };
const state: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root } };
const ctx: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a'],
    primaryId: 'a',
    initialMode: 'fit',
    initialPreset: 'main',
    presets: [
      { id: 'main', layout: root },
      { id: 'edited', layout: root },
      { id: 'scope', layout: root },
    ],
  },
};

function memory(entries: [string, string][] = []) {
  const values = new Map(entries);
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

function readState(store: ReturnType<typeof createWorkspaceStore>, scope: string | null): WorkspaceState {
  const entry = store.read(scope);
  if (entry.kind === 'slot') return entry.slot.state;
  const opened = restoreWorkspace(parseStoreEntry(entry), ctx);
  store.commit(scope, entry, {
    state: opened.state,
    edited: false,
    hasStoredState: opened.hasStoredState,
    openingState: opened.state,
  });
  return opened.state;
}

function writePreset(store: ReturnType<typeof createWorkspaceStore>, scope: string | null, preset: string) {
  const before = readState(store, scope);
  expect(store.dispatch(scope, [{ type: 'preset', id: preset }], ctx, before)).toBe(true);
  store.flush();
}

it('separates colliding legacy identities, even when a persist key ends in the old index suffix', () => {
  const keys = workspaceStorageKeys('a', 'module:screen', 'main');
  const other = workspaceStorageKeys('a:module', 'screen', 'main');
  const suffix = workspaceStorageKeys('a', 'module:screen', 'main:scopes');
  const storage = memory();
  const edited = { ...state, preset: 'edited' };

  const store = createWorkspaceStore(keys, storage);
  writePreset(store, 's', 'main');
  const suffixStore = createWorkspaceStore(suffix, storage);
  writePreset(suffixStore, null, 'edited');

  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read('s'))).toEqual(state);
  expect(parseStoreEntry(createWorkspaceStore(suffix, storage).read(null))).toEqual(edited);
  expect(parseStoreEntry(createWorkspaceStore(other, storage).read('s'))).toBeNull();
});

it('inherits the legacy base and scope index until their tuple records take precedence', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const scoped = { ...state, preset: 'scope' };
  const legacyIndex = JSON.stringify(Array.from({ length: 8 }, (_, i) => [String(i), JSON.stringify(scoped)]));
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);

  const initialStore = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(initialStore.read('7'))).toEqual(scoped);
  expect(parseStoreEntry(initialStore.read('new'))).toEqual(state);

  const edited = { ...state, preset: 'edited' };
  writePreset(initialStore, 'new', 'edited');
  writePreset(initialStore, null, 'edited');

  const reopened = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(reopened.read('new'))).toEqual(edited);
  expect(parseStoreEntry(reopened.read('0'))).toEqual(scoped);
  expect(parseStoreEntry(reopened.read('7'))).toEqual(edited);
  expect(storage.getItem(`${base}:scopes`)).toBe(legacyIndex);
  expect(storage.getItem(base)).toBe(JSON.stringify(state));
});

it('preserves a shared standalone record while restoring the uniquely owned platform scope index', () => {
  const keys = workspaceStorageKeys('operator', 'home', 'v2');
  const standalone = standaloneWorkspaceKeys('platform:workspace:v2:operator:home');
  const scoped = { ...state, preset: 'scope' };
  const legacyIndex = JSON.stringify([['saved', JSON.stringify(scoped)]]);
  const indexKey = `${standalone.current}:scopes`;
  const storage = memory([[indexKey, legacyIndex]]);
  writeRawBaseRecord(storage, standalone, state);
  storage.setItem.mockClear();

  expect(parseStoreEntry(createWorkspaceStore(standalone, storage).read(null))).toEqual(state);
  const platformStore = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(platformStore.read(null))).toBeNull();
  expect(parseStoreEntry(platformStore.read('missing'))).toBeNull();
  expect(parseStoreEntry(platformStore.read('saved'))).toEqual(scoped);
  expect(storage.setItem).not.toHaveBeenCalled();

  writePreset(platformStore, null, 'main');
  writePreset(platformStore, 'edited', 'main');
  expect(storage.getItem(keys.current)).toBe(JSON.stringify(state));
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read('saved'))).toEqual(scoped);
  expect(storage.getItem(standalone.current)).toBe(JSON.stringify(state));
  expect(storage.getItem(indexKey)).toBe(legacyIndex);
});

it.each(['current', 'missing'] as const)('skips legacy ownership when storage is %s', status => {
  const retiredIds = vi.fn((): readonly string[] => []);
  const registry = { menus: [], get retiredMenuIds() { return retiredIds(); }, has: vi.fn(() => false), successorOf: vi.fn(() => null) };
  const keys = workspaceStorageKeys(`operator${':segment'.repeat(64)}`, 'home', 'main', registry);
  const stored = JSON.stringify(state);
  const index = JSON.stringify([['saved', stored]]);
  const storage = status === 'current' ? memory([[keys.current, stored], [`${keys.current}:scopes`, index]]) : memory();

  const store = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(store.read(null))).toEqual(status === 'current' ? state : null);
  expect(parseStoreEntry(store.read('saved'))).toEqual(status === 'current' ? state : null);
  writePreset(store, 'saved', 'edited');
  expect(registry.has.mock.calls.length).toBe(0);
  expect(registry.successorOf.mock.calls.length).toBe(0);
  expect(retiredIds.mock.calls.length).toBe(0);
});

it('keeps an unreadable legacy scope on the declared default when migrating the index', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const legacyIndex = JSON.stringify([['unreadable', '{']]);
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);

  const store = createWorkspaceStore(keys, storage);
  expect(parseStoreEntry(store.read('unreadable'))).toBeNull();
  writePreset(store, 'edited', 'edited');
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read('unreadable'))).toBeNull();
  expect(storage.getItem(`${keys.current}:scopes`)).toBe(
    JSON.stringify([['edited', JSON.stringify({ ...state, preset: 'edited' })], ['unreadable', 'null']]),
  );
  expect(storage.getItem(`${base}:scopes`)).toBe(legacyIndex);
});

it('does not adopt a legacy record an older workspace could have written with a nonstatic persist key', () => {
  const keys = workspaceStorageKeys('u1', 'module:screen', 'main', {
    has: id => ['module', 'module:screen'].includes(id),
    successorOf: () => null,
  });
  const legacyKey = 'platform:workspace:v2:u1:module:screen:main';
  const storage = memory([[legacyKey, JSON.stringify(state)]]);
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read(null))).toBeNull();
  expect(storage.getItem(legacyKey)).toBe(JSON.stringify(state));
});

it('uses the present tuple record even when it is unreadable and an old value exists', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const storage = memory([
    ['platform:workspace:v1:u1:home:main', JSON.stringify(legacy)], // O-1 owner decision
    ['platform:workspace:v2:u1:home:main', JSON.stringify(state)],
    [keys.current, '{'],
  ]);
  expect(parseStoreEntry(createWorkspaceStore(keys, storage).read(null))).toBeNull();
  expect(storage.getItem.mock.calls).toEqual([[keys.current]]);
});

it('K15 persists a declared maximize snapshot and exits it on a structural command', () => {
  const detail = { type: 'group' as const, panels: ['detail'], active: 'detail' };
  const split = { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [root, detail] };
  const maxCtx: Ctx = { viewport: null, spec: {
    panelIds: ['a', 'detail'], primaryId: 'a', initialPreset: 'main', initialMode: 'fit',
    presets: [{ id: 'main', layout: split }],
    features: { persistMaximize: true },
  } };
  const shown = readWorkspace(undefined, maxCtx.spec, maxCtx);
  const maximized = applyCommand(shown, { type: 'maximize', panelId: 'detail' }, maxCtx);
  const keys = standaloneWorkspaceKeys('maximize');
  const storage = memory();
  const store = createWorkspaceStore(keys, storage);

  const withoutMax = createWorkspaceStore(keys, storage);
  const entry1 = withoutMax.read(null);
  const opened1 = restoreWorkspace(parseStoreEntry(entry1), maxCtx);
  withoutMax.commit(null, entry1, { state: opened1.state, edited: false, hasStoredState: opened1.hasStoredState, openingState: opened1.state });
  expect(withoutMax.dispatch(null, [{ type: 'maximize', panelId: 'detail' }], maxCtx, opened1.state)).toBe(true);
  withoutMax.flush();
  expect(readWorkspace(parseStoreEntry(createWorkspaceStore(keys, storage).read(null)), maxCtx.spec, maxCtx)).toEqual(shown);

  const entry2 = store.read(null);
  const opened2 = restoreWorkspace(parseStoreEntry(entry2), maxCtx);
  store.commit(null, entry2, { state: opened2.state, edited: false, hasStoredState: opened2.hasStoredState, openingState: opened2.state });
  expect(store.dispatch(null, [{ type: 'maximize', panelId: 'detail' }], maxCtx, opened2.state, { persistMaximize: true })).toBe(true);
  store.flush();
  const restored = readWorkspace(parseStoreEntry(createWorkspaceStore(keys, storage).read(null)), maxCtx.spec, maxCtx);
  expect(restored).toEqual(maximized);
  expect(readWorkspace(restored, maxCtx.spec, maxCtx)).toBe(restored);
  expect(restored.layout).toEqual(shown.layout);
  const hidden = applyCommand(restored, { type: 'hide', panelId: 'detail' }, maxCtx);
  expect(hidden.maximized).toBeUndefined();
  expect(hidden.layout).toEqual({ mode: 'fit', root });
  expect(hidden.panels?.detail?.place).toEqual({ at: 'hidden' });
  expect(hidden.panels?.a).toBeUndefined();
});
