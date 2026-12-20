import { afterEach, expect, it } from 'vitest';
import { readWorkspace, restoreWorkspace } from '../read';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../storage';
import { createWorkspaceStore, parseStoreEntry, resetWorkspaceStoresForTests } from '../store';
import type { Ctx, WorkspaceState } from '../types';
import { writeRawBaseRecord, writeRawScopeIndex } from './seedStorage';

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

const ctx: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'main', initialMode: 'fit',
    presets: [
      { id: 'main', layout: root },
      { id: 'edited', layout: root },
    ],
  },
};

function setup(storage?: PanelWorkspaceStorage) {
  const values = new Map<string, string>();
  const target: PanelWorkspaceStorage = storage ?? {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
  writeRawBaseRecord(target, keys, base);
  writeRawScopeIndex(target, keys, [['retained', retained], ['old', saved]]);
  const store = createWorkspaceStore(keys, target);
  const read = (id: string) => parseStoreEntry(createWorkspaceStore(keys, target).read(id));
  const write = (id: string, preset: string) => {
    const entry = store.read(id);
    const before = entry.kind === 'slot' ? entry.slot.state : (() => {
      const opened = restoreWorkspace(parseStoreEntry(entry), ctx);
      store.commit(id, entry, { state: opened.state, edited: false, hasStoredState: opened.hasStoredState, openingState: opened.state });
      return opened.state;
    })();
    expect(store.dispatch(id, [{ type: 'preset', id: preset }], ctx, before)).toBe(true);
    store.flush();
  };
  return { read, write, store };
}

afterEach(() => {
  resetWorkspaceStoresForTests();
  localStorage.removeItem(keys.current);
  localStorage.removeItem(`${keys.current}:scopes`);
});

it('falls back to the unscoped layout after evicting a scope updated in v2', () => {
  const { read, write } = setup();
  expect(read('old')).toEqual(saved);
  write('old', 'edited');
  expect(read('old')).toMatchObject({ preset: 'edited' });
  for (let i = 0; i < 8; i++) write(`new-${i}`, 'edited');
  expect(read('old')).toEqual(base);
});

it('preserves a retained v2 scope until enough newer scopes evict it', () => {
  const { read, write } = setup();
  write('old', 'edited');
  const state = readWorkspace(read('retained'), ctx.spec, ctx);
  expect(state.layout).toEqual({ mode: 'fit', root: { ...root, sizes: [600000, 400000] } });
  for (let i = 0; i < 7; i++) write(`new-${i}`, 'edited');
  expect(read('retained')).toEqual(base);
});

it('starts a scoped v2 index in browser storage without any v1 data', () => {
  writeRawBaseRecord(localStorage, keys, base);
  const store = createWorkspaceStore(keys, localStorage);
  expect(parseStoreEntry(store.read('new'))).toEqual(base);
  const entry = store.read('new');
  const opened = restoreWorkspace(parseStoreEntry(entry), ctx);
  store.commit('new', entry, { state: opened.state, edited: false, hasStoredState: opened.hasStoredState, openingState: opened.state });
  expect(store.dispatch('new', [{ type: 'preset', id: 'edited' }], ctx, opened.state)).toBe(true);
  store.flush();
  expect(parseStoreEntry(createWorkspaceStore(keys, localStorage).read('new'))).toMatchObject({ preset: 'edited' });
  expect(parseStoreEntry(createWorkspaceStore(keys, localStorage).read('other'))).toEqual(base);
});
