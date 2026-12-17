import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { expect, it, vi } from 'vitest';
import { readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, workspaceStorageKeys, writeWorkspacePreference } from '../storage';
import type { Ctx, WorkspaceState } from '../types';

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
  const scope = scopedWorkspaceStorage('s', storage);
  writeWorkspacePreference(keys, state, scope);
  writeWorkspacePreference(suffix, edited, storage);
  expect(readWorkspacePreference(keys, scope)).toEqual(state);
  expect(readWorkspacePreference(suffix, storage)).toEqual(edited);
  expect(readWorkspacePreference(other, scope)).toBeNull();
});

it('inherits the legacy base and scope index until their tuple records take precedence', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const scoped = { ...state, preset: 'scope' };
  const legacyIndex = JSON.stringify(Array.from({ length: 8 }, (_, i) => [String(i), JSON.stringify(scoped)]));
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);
  const target = (scope: string) => scopedWorkspaceStorage(scope, storage);
  expect(readWorkspacePreference(keys, target('7'))).toEqual(scoped);
  expect(readWorkspacePreference(keys, target('new'))).toEqual(state);

  const edited = { ...state, preset: 'edited' };
  writeWorkspacePreference(keys, edited, target('new'));
  writeWorkspacePreference(keys, edited, storage);
  expect(readWorkspacePreference(keys, target('new'))).toEqual(edited);
  expect(readWorkspacePreference(keys, target('0'))).toEqual(scoped);
  expect(readWorkspacePreference(keys, target('7'))).toEqual(edited);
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
  writeWorkspacePreference(standalone, state, storage);
  storage.setItem.mockClear();

  expect(readWorkspacePreference(standalone, storage)).toEqual(state);
  expect(readWorkspacePreference(keys, storage)).toBeNull();
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('missing', storage))).toBeNull();
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('saved', storage))).toEqual(scoped);
  expect(storage.setItem).not.toHaveBeenCalled();

  writeWorkspacePreference(keys, state, storage);
  writeWorkspacePreference(keys, state, scopedWorkspaceStorage('edited', storage));
  expect(storage.getItem(keys.current)).toBe(JSON.stringify(state));
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('saved', storage))).toEqual(scoped);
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
  const target = scopedWorkspaceStorage('saved', storage);
  expect(readWorkspacePreference(keys, storage)).toEqual(status === 'current' ? state : null);
  expect(readWorkspacePreference(keys, target)).toEqual(status === 'current' ? state : null);
  writeWorkspacePreference(keys, state, target);
  expect(registry.has.mock.calls.length).toBe(0);
  expect(registry.successorOf.mock.calls.length).toBe(0);
  expect(retiredIds.mock.calls.length).toBe(0);
});

it('keeps an unreadable legacy scope on the declared default when migrating the index', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const base = 'platform:workspace:v2:u1:home:main';
  const legacyIndex = JSON.stringify([['unreadable', '{']]);
  const storage = memory([[base, JSON.stringify(state)], [`${base}:scopes`, legacyIndex]]);
  const blocked = scopedWorkspaceStorage('unreadable', storage);
  expect(readWorkspacePreference(keys, blocked)).toBeNull();
  writeWorkspacePreference(keys, state, scopedWorkspaceStorage('edited', storage));
  expect(readWorkspacePreference(keys, blocked)).toBeNull();
  expect(storage.getItem(`${keys.current}:scopes`)).toBe(JSON.stringify([['edited', JSON.stringify(state)], ['unreadable', 'null']]));
  expect(storage.getItem(`${base}:scopes`)).toBe(legacyIndex);
});

it('does not adopt a legacy record an older workspace could have written with a nonstatic persist key', () => {
  const keys = workspaceStorageKeys('u1', 'module:screen', 'main', {
    has: id => ['module', 'module:screen'].includes(id),
    successorOf: () => null,
  });
  const legacy = 'platform:workspace:v2:u1:module:screen:main';
  const storage = memory([[legacy, JSON.stringify(state)]]);
  expect(readWorkspacePreference(keys, storage)).toBeNull();
  expect(storage.getItem(legacy)).toBe(JSON.stringify(state));
});

it('uses the present tuple record even when it is unreadable and an old value exists', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const storage = memory([
    ['platform:workspace:v1:u1:home:main', JSON.stringify(legacy)], // O-1 owner decision
    ['platform:workspace:v2:u1:home:main', JSON.stringify(state)],
    [keys.current, '{'],
  ]);
  expect(readWorkspacePreference(keys, storage)).toBeNull();
  expect(storage.getItem.mock.calls).toEqual([[keys.current]]);
});

it('K15 persists a declared maximize snapshot and exits it on a structural command', () => {
  const detail = { type: 'group' as const, panels: ['detail'], active: 'detail' };
  const split = { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [root, detail] };
  const ctx: Ctx = { viewport: null, spec: {
    panelIds: ['a', 'detail'], primaryId: 'a', initialPreset: 'main', initialMode: 'fit',
    presets: [{ id: 'main', layout: split }],
    features: { persistMaximize: true },
  } };
  const shown = readWorkspace(undefined, ctx.spec, ctx);
  const maximized = applyCommand(shown, { type: 'maximize', panelId: 'detail' }, ctx);
  const keys = standaloneWorkspaceKeys('maximize');
  const storage = memory();
  writeWorkspacePreference(keys, maximized, storage);
  expect(readWorkspace(readWorkspacePreference(keys, storage), ctx.spec, ctx)).toEqual(shown);
  writeWorkspacePreference(keys, maximized, storage, ctx.spec.features);
  const restored = readWorkspace(readWorkspacePreference(keys, storage), ctx.spec, ctx);
  expect(restored).toEqual(maximized);
  expect(readWorkspace(restored, ctx.spec, ctx)).toBe(restored);
  expect(restored.layout).toEqual(shown.layout);
  const hidden = applyCommand(restored, { type: 'hide', panelId: 'detail' }, ctx);
  expect(hidden.maximized).toBeUndefined();
  expect(hidden.layout).toEqual({ mode: 'fit', root });
  expect(hidden.panels?.detail?.place).toEqual({ at: 'hidden' });
  expect(hidden.panels?.a).toBeUndefined();
});
