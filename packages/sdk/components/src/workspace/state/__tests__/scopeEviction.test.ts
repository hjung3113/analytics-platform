import { afterEach, expect, it } from 'vitest';
import { readWorkspace } from '../read';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../storage';
import { holdWorkspace } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import { readBackedRecord } from './backedRecord';
import { testEnv, testView, writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('scope-eviction');
const primary = { type: 'group' as const, panels: ['a'], active: 'a' };
const root = {
  type: 'branch' as const, dir: 'row' as const, sizes: [500000, 500000],
  children: [primary, { type: 'group' as const, panels: ['b'], active: 'b' }],
};
const base: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root: primary } };
const updated: WorkspaceState = { version: 2, preset: 'main', layout: { mode: 'fit', root } };
const saved: WorkspaceState = { ...updated, layout: { mode: 'fit', root: { ...root, sizes: [300_000, 700_000] } } };
const retained: WorkspaceState = { ...updated, layout: { mode: 'fit', root: { ...root, sizes: [600_000, 400_000] } } };

function setup(storage?: PanelWorkspaceStorage) {
  const values = new Map<string, string>();
  const target: PanelWorkspaceStorage = storage ?? {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
  writeThroughStore(keys, base, null, target);
  // Every "was written" read goes to the backing storage, never to the store's pending overlay.
  const read = (id: string) => readBackedRecord(target, keys, id).input;
  const write = (id: string, record = updated) => writeThroughStore(keys, record, id, target);
  write('old', saved);
  write('retained', retained);
  return { read, write, target };
}

afterEach(() => {
  localStorage.removeItem(keys.current);
  localStorage.removeItem(`${keys.current}:scopes`);
});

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

it('reopens an evicted scope that was mounted as the base record', () => {
  const { read, write, target } = setup();
  const holder = holdWorkspace(keys, target, () => {});
  try {
    holder.present(testView(saved, 'old', null, ['a', 'b']), testEnv(keys, ['a', 'b']));
    expect(read('old')).toEqual(saved);
    for (let i = 0; i < 8; i++) write(`new-${i}`);
    expect(read('old')).toEqual(base);
  } finally {
    holder.release();
  }
});

it('starts a scoped v2 index in browser storage without any v1 data', () => {
  writeThroughStore(keys, base, null, localStorage);
  expect(readBackedRecord(localStorage, keys, 'new').input).toEqual(base);
  writeThroughStore(keys, updated, 'new', localStorage);
  expect(readBackedRecord(localStorage, keys, 'new').raw).not.toBeNull();
  expect(readBackedRecord(localStorage, keys, 'new').input).toEqual(updated);
  expect(readBackedRecord(localStorage, keys, 'other').input).toEqual(base);
});
