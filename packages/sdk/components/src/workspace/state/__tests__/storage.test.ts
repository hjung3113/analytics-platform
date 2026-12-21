import { expect, it, vi } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { serializePreference, standaloneWorkspaceKeys, workspaceStorageKeys } from '../storage';
import { readWorkspaceRecord } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import { readBackedRecord } from './backedRecord';
import { writeRawBaseRecord } from './seedStorage';
import { writeThroughStore } from './storeTestHelper';

const root = { type: 'group' as const, panels: ['a'], active: 'a' };
const legacy = { v: 1, preset: 'main', layout: root };
const state: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root } };

function memory(entries: [string, string][] = []) {
  const values = new Map(entries);
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

it('separates colliding legacy identities, even when a persist key ends in the old index suffix', () => {
  const keys = workspaceStorageKeys('a', 'module:screen', 'main');
  const other = workspaceStorageKeys('a:module', 'screen', 'main');
  const suffix = workspaceStorageKeys('a', 'module:screen', 'main:scopes');
  const storage = memory();
  const edited = { ...state, preset: 'edited' };

  writeThroughStore(keys, state, 's', storage);
  writeThroughStore(suffix, edited, null, storage);

  // overlay-read: reader contract: key resolution after a write with no holder
  expect(readWorkspaceRecord(keys, storage, 's').input).toEqual(state);
  // overlay-read: reader contract: key resolution after a write with no holder
  expect(readWorkspaceRecord(suffix, storage, null).input).toEqual(edited);
  // overlay-read: reader contract: key resolution of a colliding key
  expect(readWorkspaceRecord(other, storage, 's').input).toBeNull();
  // Physical: both writes reached backing storage.
  expect(readBackedRecord(storage, keys, 's').input).toEqual(state);
  expect(readBackedRecord(storage, suffix).input).toEqual(edited);
  expect(readBackedRecord(storage, other, 's').raw).toBeNull();
});

it('inherits the legacy base and scope index until their tuple records take precedence', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const scoped = { ...state, preset: 'scope' };
  const legacyIndex = JSON.stringify(Array.from({ length: 8 }, (_, i) => [String(i), JSON.stringify(scoped)]));
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);

  // overlay-read: reader contract: legacy index inheritance
  expect(readWorkspaceRecord(keys, storage, '7').input).toEqual(scoped);
  // overlay-read: reader contract: legacy base inheritance
  expect(readWorkspaceRecord(keys, storage, 'new').input).toEqual(state);

  const edited = { ...state, preset: 'edited' };
  writeThroughStore(keys, edited, 'new', storage);
  writeThroughStore(keys, edited, null, storage);

  // overlay-read: reader contract: promoted scope takes precedence over the legacy index
  expect(readWorkspaceRecord(keys, storage, 'new').input).toEqual(edited);
  // overlay-read: reader contract: legacy entries stay readable beside promoted ones
  expect(readWorkspaceRecord(keys, storage, '0').input).toEqual(scoped);
  // overlay-read: reader contract: the evicted scope `7` falls back to the newly written base
  expect(readWorkspaceRecord(keys, storage, '7').input).toEqual(edited);
  // Physical: both writes reached the tuple record and its index.
  expect(readBackedRecord(storage, keys, 'new').input).toEqual(edited);
  expect(readBackedRecord(storage, keys, '7').input).toEqual(edited);
  expect(readBackedRecord(storage, keys).input).toEqual(edited);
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

  // overlay-read: reader contract: standalone ownership
  expect(readWorkspaceRecord(standalone, storage, null).input).toEqual(state);
  // overlay-read: reader contract: standalone ownership
  expect(readWorkspaceRecord(keys, storage, null).input).toBeNull();
  // overlay-read: reader contract: standalone ownership
  expect(readWorkspaceRecord(keys, storage, 'missing').input).toBeNull();
  // overlay-read: reader contract: restoring the platform scope index from the legacy one
  expect(readWorkspaceRecord(keys, storage, 'saved').input).toEqual(scoped);
  expect(storage.setItem).not.toHaveBeenCalled();

  writeThroughStore(keys, state, null, storage);
  writeThroughStore(keys, state, 'edited', storage);
  expect(storage.getItem(keys.current)).toBe(JSON.stringify(state));
  // overlay-read: reader contract: the shared legacy scope stays beside the written one
  expect(readWorkspaceRecord(keys, storage, 'saved').input).toEqual(scoped);
  // Physical: both writes reached backing storage.
  expect(readBackedRecord(storage, keys).input).toEqual(state);
  expect(readBackedRecord(storage, keys, 'edited').input).toEqual(state);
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

  // overlay-read: reader contract: legacy ownership lookup skipped
  expect(readWorkspaceRecord(keys, storage, null).input).toEqual(status === 'current' ? state : null);
  // overlay-read: reader contract: legacy ownership lookup skipped
  expect(readWorkspaceRecord(keys, storage, 'saved').input).toEqual(status === 'current' ? state : null);
  writeThroughStore(keys, { ...state, preset: 'edited' }, 'saved', storage);
  expect(registry.has.mock.calls.length).toBe(0);
  expect(registry.successorOf.mock.calls.length).toBe(0);
  expect(retiredIds.mock.calls.length).toBe(0);
});

it('keeps an unreadable legacy scope on the declared default when migrating the index', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const legacyIndex = JSON.stringify([['unreadable', '{']]);
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);

  // overlay-read: reader contract: unreadable legacy scope
  expect(readWorkspaceRecord(keys, storage, 'unreadable').input).toBeNull();
  writeThroughStore(keys, { ...state, preset: 'edited' }, 'edited', storage);
  // overlay-read: reader contract: unreadable legacy scope after index migration
  expect(readWorkspaceRecord(keys, storage, 'unreadable').input).toBeNull();
  // Physical: the migration write reached the tuple index.
  expect(readBackedRecord(storage, keys, 'edited').input).toEqual({ ...state, preset: 'edited' });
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
  // overlay-read: reader contract: nonstatic persist key is not adopted
  expect(readWorkspaceRecord(keys, storage, null).input).toBeNull();
  expect(storage.getItem(legacyKey)).toBe(JSON.stringify(state));
});

it('uses the present tuple record even when it is unreadable and an old value exists', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const storage = memory([
    ['platform:workspace:v1:u1:home:main', JSON.stringify(legacy)], // O-1 owner decision
    ['platform:workspace:v2:u1:home:main', JSON.stringify(state)],
    [keys.current, '{'],
  ]);
  // overlay-read: reader contract: unreadable present record does not fall back to the old value
  expect(readWorkspaceRecord(keys, storage, null).input).toBeNull();
  expect(storage.getItem.mock.calls).toEqual([[keys.current]]);
});

it('K15 persists a declared maximize snapshot and exits it on a structural command', () => {
  const detail = { type: 'group' as const, panels: ['detail'], active: 'detail' };
  const split = { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [root, detail] };
  const maxCtx: Ctx = {
    viewport: null,
    spec: {
      panelIds: ['a', 'detail'], primaryId: 'a', initialPreset: 'main', initialMode: 'fit',
      presets: [{ id: 'main', layout: split }],
      features: { persistMaximize: true },
    },
  };
  const shown = readWorkspace(undefined, maxCtx.spec, maxCtx);
  const maximized = applyCommand(shown, { type: 'maximize', panelId: 'detail' }, maxCtx);
  const keys = standaloneWorkspaceKeys('maximize');
  const storage = memory();

  storage.setItem(keys.current, serializePreference(maximized, false));
  // Reload inputs come from the backing storage: the persisted codec round trip is the subject.
  const unflagged = readBackedRecord(storage, keys);
  expect(unflagged.raw).toBe(serializePreference(maximized, false));
  // The unflagged snapshot must decode to a record; a malformed one would reopen as the declared layout.
  expect(unflagged.input).toEqual(expect.objectContaining({ layout: expect.anything() }));
  expect(readWorkspace(unflagged.input, maxCtx.spec, maxCtx)).toEqual(shown);

  storage.setItem(keys.current, serializePreference(maximized, true));
  const flagged = readBackedRecord(storage, keys);
  expect(flagged.raw).toBe(serializePreference(maximized, true));
  const restored = readWorkspace(flagged.input, maxCtx.spec, maxCtx);
  expect(restored).toEqual(maximized);
  expect(readWorkspace(restored, maxCtx.spec, maxCtx)).toBe(restored);
  expect(restored.layout).toEqual(shown.layout);
  const hidden = applyCommand(restored, { type: 'hide', panelId: 'detail' }, maxCtx);
  expect(hidden.maximized).toBeUndefined();
  expect(hidden.layout).toEqual({ mode: 'fit', root });
  expect(hidden.panels?.detail?.place).toEqual({ at: 'hidden' });
  expect(hidden.panels?.a).toBeUndefined();
});
