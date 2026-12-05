import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { expect, it, vi } from 'vitest';
import { readWorkspacePreference, standaloneWorkspaceKeys, workspaceStorageKeys, writeWorkspacePreference } from '../storage';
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

it('uses a present v2 value even when the old value exists or the v2 value cannot be used', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'main');
  const storage = memory([
    ['platform:workspace:v1:u1:home:main', JSON.stringify(legacy)], // O-1 owner decision
    ['platform:workspace:v2:u1:home:main', '{'],
  ]);
  expect(readWorkspacePreference(keys, storage)).toBeNull();
  expect(storage.getItem.mock.calls).toEqual([['platform:workspace:v2:u1:home:main']]);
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
