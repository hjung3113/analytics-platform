import { expect, it } from 'vitest';
import { readWorkspace } from '../read';
import { readWorkspacePreference, scopedWorkspaceStorage, standaloneWorkspaceKeys, writeWorkspacePreference } from '../storage';
import type { Ctx, WorkspaceState } from '../types';

const keys = standaloneWorkspaceKeys('scope-eviction');
const primary = { type: 'group' as const, panels: ['a'], active: 'a' };
const root = {
  type: 'branch' as const, dir: 'row' as const, sizes: [500000, 500000],
  children: [primary, { type: 'group' as const, panels: ['b'], active: 'b' }],
};
const base: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root: primary } };
const updated: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root } };
const saved: WorkspaceState = { ...updated, layout: { mode: 'fit', root: { ...root, sizes: [300_000, 700_000] } } };

function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };

  writeWorkspacePreference(keys, base, storage);
  const target = (id: string) => scopedWorkspaceStorage(id, storage);
  const read = (id: string) => readWorkspacePreference(keys, target(id));
  const write = (id: string, record = updated) => writeWorkspacePreference(keys, record, target(id));
  write('old', saved);
  write('retained', { ...updated, layout: { mode: 'fit', root: { ...root, sizes: [600_000, 400_000] } } });
  return { read, write };
}

it('falls back to the unscoped layout after evicting a scope updated in v2', () => {
  const { read, write } = setup();
  expect(read('old')).toEqual(saved);
  write('old');
  expect(read('old')).toEqual(updated);
  for (let i = 0; i < 8; i++) write(`new-${i}`);
  expect(read('old')).toEqual(base);
});

it('preserves a retained v2 scope until enough newer scopes evict it', () => {
  const { read, write } = setup();
  write('old');
  const ctx: Ctx = {
    viewport: null,
    spec: {
      panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'main', initialMode: 'fit',
      presets: [{ id: 'main', layout: root }],
    },
  };
  const state = readWorkspace(read('retained'), ctx.spec, ctx);
  expect(state.layout).toEqual({ mode: 'fit', root: { ...root, sizes: [600000, 400000] } });
  for (let i = 0; i < 7; i++) write(`new-${i}`);
  expect(read('retained')).toEqual(base);
});

it('starts a scoped v2 index in browser storage without any v1 data', () => {
  writeWorkspacePreference(keys, base);
  const scoped = scopedWorkspaceStorage('new');
  expect(readWorkspacePreference(keys, scoped)).toEqual(base);
  writeWorkspacePreference(keys, updated, scoped);
  expect(readWorkspacePreference(keys, scoped)).toEqual(updated);
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('other'))).toEqual(base);
});
