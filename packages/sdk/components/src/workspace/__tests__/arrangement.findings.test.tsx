import { Profiler, StrictMode, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelWorkspace } from '../PanelWorkspace';
import { writeRawBaseRecord, writeRawScopeIndex } from '../state/__tests__/seedStorage';
import { testEnv, testView } from '../state/__tests__/storeTestHelper';
import { standaloneWorkspaceKeys, workspaceStorageKeys, type PanelWorkspaceStorage } from '../state/storage';
import * as storeModule from '../state/store';
import { holdWorkspace, readWorkspaceRecord } from '../state/store';
import type { WorkspaceState } from '../state/types';
import { allPanels, fit, presets } from './test-support';
import { editedFit, sizeScopedPanes } from './scope-concurrent/test-support';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { drawnBounds } from '../../dock/__tests__/drawnBounds';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

function memoryStorage(initial: [string, string][] = []) {
  const map = new Map<string, string>(initial);
  const storage = {
    map,
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { map.set(key, value); }),
  };
  return storage;
}

function ScopedWorkspace({
  persistKey,
  scope,
  ids = ['a', 'b'],
  initialMode = 'fit',
  name = 'Pane',
  removedPanels,
}: {
  persistKey: string;
  scope?: string;
  ids?: string[];
  initialMode?: 'fit' | 'stack';
  name?: string;
  removedPanels?: { ids: readonly string[]; seq: number };
}) {
  return (
    <section aria-label={name}>
      <PanelWorkspace
        panels={allPanels.filter(p => ids.includes(p.id))}
        presets={presets}
        initialPreset="base"
        initialMode={initialMode}
        label={{ ko: `${name} workspace`, en: `${name} workspace` }}
        persistKey={persistKey}
        persistenceScope={scope}
        removedPanels={removedPanels}
      />
    </section>
  );
}

function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider>
    </I18nProvider>
  );
}

function choosePreset(name: 'Base' | 'Edited', container: HTMLElement | Document = document) {
  fireEvent.click(within(container as HTMLElement).getByRole('radio', { name }));
}

function checkedPreset(name: 'Base' | 'Edited', container: HTMLElement | Document = document) {
  return within(container as HTMLElement).getByRole('radio', { name });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('finding 1: returning to an untouched scope keeps the saved base layout', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-1-base-return';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  writeRawBaseRecord(localStorage, keys, editedFit());
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="A" /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    expect(checkedPreset('Edited')).toBeChecked();
    view.rerender(<Providers><ScopedWorkspace persistKey={persistKey} scope="B" /></Providers>);
    expect(checkedPreset('Edited')).toBeChecked();
    view.rerender(<Providers><ScopedWorkspace persistKey={persistKey} scope="A" /></Providers>);
    expect(checkedPreset('Edited')).toBeChecked();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 2: flushing a pending scope preserves another tab write to an unrelated scope', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-2-cross-tab-unrelated';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  writeRawScopeIndex(localStorage, keys, [['X', editedFit('b')]]);
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="X" /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Base');
    // Another tab saves unrelated scope Y before our 300 ms timer fires.
    const otherTabEntry: [string, string][] = [
      ['Y', JSON.stringify(editedFit())],
      ['X', JSON.stringify(editedFit('b'))],
    ];
    localStorage.setItem(indexKey, JSON.stringify(otherTabEntry));
    window.dispatchEvent(new StorageEvent('storage', {
      key: indexKey,
      newValue: JSON.stringify(otherTabEntry),
      storageArea: localStorage,
    }));
    act(() => vi.advanceTimersByTime(300));
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect(saved.map(([id]) => id)).toContain('Y');
    expect(saved.map(([id]) => id)).toContain('X');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 3: reopening after a cross-tab write, clear, or eviction reads live storage', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-3-cross-tab-reopen';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    expect(checkedPreset('Base')).toBeChecked();
    // 1. Another tab writes base while mounted and unedited.
    writeRawBaseRecord(localStorage, keys, editedFit());
    window.dispatchEvent(new StorageEvent('storage', {
      key: keys.current,
      newValue: JSON.stringify(editedFit()),
      storageArea: localStorage,
    }));
    view.unmount();

    const afterWrite = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Edited')).toBeChecked();
    } finally {
      afterWrite.unmount();
    }

    // 2. Another tab clears storage before the next reopen.
    localStorage.clear();
    const afterClear = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Base')).toBeChecked();
    } finally {
      afterClear.unmount();
    }

    // 3. Another tab evicts scope S via a full 8-scope index write.
    writeRawScopeIndex(localStorage, keys, [['S', editedFit()]]);
    const afterSeed = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="S" /></Providers>);
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Edited')).toBeChecked();
    } finally {
      afterSeed.unmount();
    }
    const evicting = [...'ABCDEFGH'].map(id => [id, JSON.stringify(fit())] as const);
    localStorage.setItem(indexKey, JSON.stringify(evicting));
    const afterEvict = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="S" /></Providers>);
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Base')).toBeChecked();
    } finally {
      afterEvict.unmount();
    }
  } finally {
    restoreSize();
  }
});

it('finding 3b: deleting a current tuple key lets the next open fall back to legacy', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-3b-legacy-fallback';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const legacyKey = `platform:workspace:v2:u1:home:${persistKey}`;
  localStorage.setItem(legacyKey, JSON.stringify(editedFit()));
  localStorage.setItem(keys.current, JSON.stringify({ ...editedFit(), preset: 'base' }));
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    expect(checkedPreset('Base')).toBeChecked();
    view.unmount();
    localStorage.removeItem(keys.current);
    const reopened = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Edited')).toBeChecked();
    } finally {
      reopened.unmount();
    }
  } finally {
    restoreSize();
  }
});

it('finding 4: swapping standalone storage keeps the open choice and delivers the pending edit to the new adapter', async () => {
  const restoreSize = sizeScopedPanes();
  const oldStorage = memoryStorage();
  const newStorage = memoryStorage();
  const tree = (storage: PanelWorkspaceStorage) => (
    <I18nProvider>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: 'Standalone', en: 'Standalone' }}
        persistKey="finding-4-swap"
        persistence={{ key: 'finding-4-swap', storage }}
      />
    </I18nProvider>
  );
  const view = render(tree(oldStorage));
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    expect(checkedPreset('Edited')).toBeChecked();
    view.rerender(tree(newStorage));
    expect(checkedPreset('Edited')).toBeChecked();
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(300));
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    expect(newStorage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(newStorage.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 5: a narrower sibling declaration does not remove a panel from an already mounted body', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-5-sibling-declaration';
  const view = render(
    <Providers>
      <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="Wide" />
    </Providers>,
  );
  try {
    const wide = screen.getByRole('region', { name: 'Wide' });
    await within(wide).findByRole('tab', { name: 'c' });
    choosePreset('Edited', wide);
    view.rerender(
      <Providers>
        <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="Wide" />
        <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b']} name="Narrow" />
      </Providers>,
    );
    await within(screen.getByRole('region', { name: 'Narrow' })).findByRole('tab', { name: 'a' });
    expect(within(wide).getByRole('tab', { name: 'c' })).toBeInTheDocument();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 6: reverting an edit before the debounce writes nothing and does not promote scope recency', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-6-reverted-edit';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const initialIndex: [string, string][] = [
    ['T', JSON.stringify(editedFit())],
    ['S', JSON.stringify(fit())],
    ['U', JSON.stringify(editedFit())],
  ];
  const initialBytes = JSON.stringify(initialIndex);
  localStorage.setItem(indexKey, initialBytes);
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="S" /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    setItem.mockClear();
    choosePreset('Edited');
    choosePreset('Base');
    act(() => vi.advanceTimersByTime(300));
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(0);
    expect(localStorage.getItem(indexKey)).toBe(initialBytes);
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 7: an evicted scope does not outlive its last mounted body', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-7-evicted-scope';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const baseRecord = { ...editedFit(), preset: 'base' };
  writeRawBaseRecord(localStorage, keys, baseRecord);
  writeRawScopeIndex(localStorage, keys, [...'ABCDEFGH'].map(s => [s, s === 'H' ? editedFit() : baseRecord] as const));
  const view = render(
    <Providers>
      <ScopedWorkspace key="Holder" persistKey={persistKey} scope="H" name="Holder" />
      <ScopedWorkspace key="Evictor" persistKey={persistKey} scope="I" name="Evictor" />
    </Providers>,
  );
  try {
    const holder = screen.getByRole('region', { name: 'Holder' });
    const evictor = screen.getByRole('region', { name: 'Evictor' });
    await within(holder).findByRole('tab', { name: 'a' });
    expect(checkedPreset('Edited', holder)).toBeChecked();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', evictor);
    act(() => vi.advanceTimersByTime(300));
    // Unmount H, then mount H again — it was evicted from disk so it must show Base.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Evictor" persistKey={persistKey} scope="I" name="Evictor" />
      </Providers>,
    );
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Holder" persistKey={persistKey} scope="H" name="Holder" />
        <ScopedWorkspace key="Evictor" persistKey={persistKey} scope="I" name="Evictor" />
      </Providers>,
    );
    expect(checkedPreset('Base', screen.getByRole('region', { name: 'Holder' }))).toBeChecked();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('finding 8: remounting caps displayed stack row height without rewriting disk, and viewport settle updates pending bytes', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'finding-8-remount-caps';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const stackPresets = [
    {
      id: 'base',
      label: { ko: 'Base', en: 'Base' },
      layout: {
        type: 'branch' as const,
        dir: 'column' as const,
        sizes: [1, 1],
        children: [
          { type: 'group' as const, panels: ['a'] },
          { type: 'group' as const, panels: ['b'] },
        ],
      },
    },
    {
      id: 'edited',
      label: { ko: 'Edited', en: 'Edited' },
      layout: {
        type: 'branch' as const,
        dir: 'column' as const,
        sizes: [1, 1],
        children: [
          { type: 'group' as const, panels: ['b'] },
          { type: 'group' as const, panels: ['a'] },
        ],
      },
    },
  ];
  const tallStack = {
    version: 2 as const,
    preset: 'base',
    layout: {
      mode: 'stack' as const,
      rows: [
        { node: { type: 'group' as const, panels: ['a'], active: 'a' }, px: 800 },
        { node: { type: 'group' as const, panels: ['b'], active: 'b' }, px: 360 },
      ],
    },
  };
  const rowHeights = () => Array.from(document.querySelectorAll<HTMLElement>('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow')));
  writeRawBaseRecord(localStorage, keys, tallStack);
  vi.stubGlobal('innerHeight', 500);
  const remount = render(
    <Providers>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={stackPresets}
        initialPreset="base"
        initialMode="stack"
        label={{ ko: 'Stack', en: 'Stack' }}
        persistKey={persistKey}
      />
    </Providers>,
  );
  try {
    await screen.findByRole('tab', { name: 'a' });
    await waitFor(() => { expect(rowHeights()).toEqual([500, 360]); });
    const saved = JSON.parse(localStorage.getItem(keys.current) ?? 'null');
    expect(saved.layout.rows[0].px).toBe(800);
  } finally {
    remount.unmount();
    vi.unstubAllGlobals();
  }

  // Second half: an edit made before viewport settle is replaced on the pending timer by the settled rows.
  const settleKey = 'finding-8-settle-pending';
  const settleKeys = workspaceStorageKeys('u1', 'home', settleKey, registry);
  vi.stubGlobal('innerHeight', 900);
  const settling = render(
    <Providers>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={stackPresets}
        initialPreset="base"
        initialMode="stack"
        label={{ ko: 'Settle', en: 'Settle' }}
        persistKey={settleKey}
      />
    </Providers>,
  );
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    act(() => vi.advanceTimersByTime(300));
    const saved = JSON.parse(localStorage.getItem(settleKeys.current) ?? 'null');
    expect(saved.preset).toBe('edited');
    expect(saved.layout.mode).toBe('stack');
    expect(saved.layout.rows).toHaveLength(2);
    for (const row of saved.layout.rows) {
      expect(typeof row.px).toBe('number');
    }
  } finally {
    settling.unmount();
    vi.unstubAllGlobals();
    restoreSize();
  }
});

it('finding 9: storage that recovers after an initial getItem throw is read on remount', async () => {
  const restoreSize = sizeScopedPanes();
  let broken = true;
  const saved = JSON.stringify(editedFit());
  const storage: PanelWorkspaceStorage = {
    getItem: () => {
      if (broken) throw new Error('denied');
      return saved;
    },
    setItem: vi.fn(),
  };
  const tree = () => (
    <I18nProvider>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: 'Recover', en: 'Recover' }}
        persistKey="finding-9-recover"
        persistence={{ key: 'finding-9-recover', storage }}
      />
    </I18nProvider>
  );
  const first = render(tree());
  try {
    await screen.findByRole('tab', { name: 'a' });
    expect(checkedPreset('Base')).toBeChecked();
    first.unmount();
    broken = false;
    const second = render(tree());
    try {
      await screen.findByRole('tab', { name: 'a' });
      expect(checkedPreset('Edited')).toBeChecked();
    } finally {
      second.unmount();
    }
  } finally {
    restoreSize();
  }
});

it('finding 10: StrictMode mount and unmounted server render leave no writes, timers, or pagehide listeners', async () => {
  const restoreSize = sizeScopedPanes();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const storage = memoryStorage();
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  const tree = (
    <StrictMode>
      <I18nProvider>
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Strict', en: 'Strict' }}
          persistKey="finding-10-strict"
          persistence={{ key: 'finding-10-strict', storage }}
        />
      </I18nProvider>
    </StrictMode>
  );
  // Abandoned render (never commits effects).
  renderToStaticMarkup(tree);
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);

  const view = render(tree);
  try {
    expect(screen.getByRole('tab', { name: 'a' })).toBeInTheDocument();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    const added = add.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    const removed = remove.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    for (const fn of added) expect(removed).toContain(fn);
    expect(vi.getTimerCount()).toBe(0);
    restoreSize();
  }
});

it('finding 11: unedited open leaves no storage listeners behind after unmount and commits cleanly', async () => {
  const restoreSize = sizeScopedPanes();
  const storage = memoryStorage();
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  const commits: string[] = [];
  const view = render(
    <Profiler id="open" onRender={(_id, phase) => { commits.push(phase); }}>
      <I18nProvider>
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Profile', en: 'Profile' }}
          persistKey="finding-11-profile"
          persistence={{ key: 'finding-11-profile', storage }}
        />
      </I18nProvider>
    </Profiler>,
  );
  try {
    await screen.findByRole('tab', { name: 'a' });
    const storageAdded = add.mock.calls.filter(([t]) => t === 'storage').map(([, fn]) => fn);
    const storageRemoved = remove.mock.calls.filter(([t]) => t === 'storage').map(([, fn]) => fn);
    expect(storageAdded).toHaveLength(0);
    for (const fn of storageAdded) expect(storageRemoved).toContain(fn);
    // Initial mount plus layout-effect measurements (narrow/edges/visible); zero persistence 'update' commits.
    expect(commits.filter(phase => phase === 'update')).toHaveLength(0);
    expect(commits).toEqual(['mount', 'nested-update', 'nested-update', 'nested-update']);
  } finally {
    view.unmount();
    const pagehideAdded = add.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    const pagehideRemoved = remove.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    for (const fn of pagehideAdded) expect(pagehideRemoved).toContain(fn);
    restoreSize();
  }
});

// D1–D5 directed tests (design section 8)
it('D1: a sibling body on the same key and scope follows an accepted edit before any timer', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'd1-sibling-follow';
  const view = render(
    <Providers>
      <ScopedWorkspace persistKey={persistKey} scope="S" name="Left" />
      <ScopedWorkspace persistKey={persistKey} scope="S" name="Right" />
    </Providers>,
  );
  try {
    const left = screen.getByRole('region', { name: 'Left' });
    const right = screen.getByRole('region', { name: 'Right' });
    await within(right).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setItem.mockClear();
    choosePreset('Edited', left);
    expect(checkedPreset('Edited', right)).toBeChecked();
    expect(setItem).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('D2: two panes editing the same scope 200ms apart coalesce into one setItem at 500ms', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'd2-single-deadline';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const view = render(
    <Providers>
      <ScopedWorkspace persistKey={persistKey} scope="S" name="Left" />
      <ScopedWorkspace persistKey={persistKey} scope="S" name="Right" />
    </Providers>,
  );
  try {
    const left = screen.getByRole('region', { name: 'Left' });
    const right = screen.getByRole('region', { name: 'Right' });
    await within(right).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setItem.mockClear();
    choosePreset('Edited', left);
    act(() => vi.advanceTimersByTime(200));
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(0);
    choosePreset('Base', right);
    act(() => vi.advanceTimersByTime(299));
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect(JSON.parse(saved[0]![1])).toMatchObject({ preset: 'base' });
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('D3: an edit in the same act as its body unmount is written immediately', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'd3-edit-and-unmount';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      choosePreset('Edited');
      view.unmount();
    });
    expect(JSON.parse(localStorage.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
  } finally {
    restoreSize();
  }
});

it('D4: a third body opening each of two pending scopes sees both pending edits', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'd4-multi-pending';
  const view = render(
    <Providers>
      <ScopedWorkspace persistKey={persistKey} scope="A" name="PaneA" />
      <ScopedWorkspace persistKey={persistKey} scope="B" name="PaneB" />
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'PaneA' });
    const paneB = screen.getByRole('region', { name: 'PaneB' });
    await within(paneB).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', paneA);
    choosePreset('Edited', paneB);
    view.rerender(
      <Providers>
        <ScopedWorkspace persistKey={persistKey} scope="A" name="PaneA" />
        <ScopedWorkspace persistKey={persistKey} scope="B" name="PaneB" />
        <ScopedWorkspace persistKey={persistKey} scope="A" name="ReaderA" />
      </Providers>,
    );
    expect(checkedPreset('Edited', screen.getByRole('region', { name: 'ReaderA' }))).toBeChecked();
    view.rerender(
      <Providers>
        <ScopedWorkspace persistKey={persistKey} scope="A" name="PaneA" />
        <ScopedWorkspace persistKey={persistKey} scope="B" name="PaneB" />
        <ScopedWorkspace persistKey={persistKey} scope="B" name="ReaderB" />
      </Providers>,
    );
    expect(checkedPreset('Edited', screen.getByRole('region', { name: 'ReaderB' }))).toBeChecked();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('D5: leaving as editor while a sibling stays does not flush early; leaving as last reader writes', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'd5-last-reader-flush';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const view = render(
    <Providers>
      <ScopedWorkspace key="Editor" persistKey={persistKey} scope="S" name="Editor" />
      <ScopedWorkspace key="Sibling" persistKey={persistKey} scope="S" name="Sibling" />
    </Providers>,
  );
  try {
    const editor = screen.getByRole('region', { name: 'Editor' });
    await within(editor).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setItem.mockClear();
    choosePreset('Edited', editor);
    // Editor leaves while Sibling stays: no early write.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Sibling" persistKey={persistKey} scope="S" name="Sibling" />
      </Providers>,
    );
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(0);
    // Sibling leaves (last reader): flushes immediately.
    view.unmount();
    expect(setItem.mock.calls.filter(([k]) => k === indexKey)).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect(JSON.parse(saved[0]![1])).toMatchObject({ preset: 'edited' });
  } finally {
    restoreSize();
  }
});

// High 1, High 2, Medium 1 directed regression tests (FINAL2 review)
it('High 1: an unattempted edit survives when storage access recovers in the same render as a scope switch', async () => {
  const restoreSize = sizeScopedPanes();
  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const backing = originalLocalStorage?.get ? originalLocalStorage.get.call(window) : originalLocalStorage?.value as Storage;
  let blocked = true;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      if (blocked) throw new Error('denied');
      return backing;
    },
  });
  const persistKey = 'high-1-recovery-scope-switch';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="A" /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    expect(checkedPreset('Edited')).toBeChecked();
    blocked = false;
    view.rerender(<Providers><ScopedWorkspace persistKey={persistKey} scope="B" /></Providers>);
    const saved = JSON.parse(backing.getItem(indexKey) ?? '[]') as [string, string][];
    const entryA = saved.find(([id]) => id === 'A');
    expect(entryA).toBeDefined();
    expect(JSON.parse(entryA![1])).toMatchObject({ preset: 'edited' });
    view.rerender(<Providers><ScopedWorkspace persistKey={persistKey} scope="A" /></Providers>);
    expect(checkedPreset('Edited')).toBeChecked();
  } finally {
    view.unmount();
    if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
    backing.clear();
    restoreSize();
  }
});

it('High 1b: an unattempted unscoped edit carries across storage recovery into a scoped view', async () => {
  const restoreSize = sizeScopedPanes();
  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const backing = originalLocalStorage?.get ? originalLocalStorage.get.call(window) : originalLocalStorage?.value as Storage;
  let blocked = true;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      if (blocked) throw new Error('denied');
      return backing;
    },
  });
  const persistKey = 'high-1b-unscoped-recovery-switch';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const view = render(<Providers><ScopedWorkspace persistKey={persistKey} /></Providers>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    blocked = false;
    view.rerender(<Providers><ScopedWorkspace persistKey={persistKey} scope="B" /></Providers>);
    expect(checkedPreset('Edited')).toBeChecked();
    expect(JSON.parse(backing.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
  } finally {
    view.unmount();
    if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
    backing.clear();
    restoreSize();
  }
});

it('High 2b: a follower recovering from refused storage as the last holder flushes once to recovered storage at the edit deadline and leaves no timer', async () => {
  const restoreSize = sizeScopedPanes();
  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const backing = originalLocalStorage?.get ? originalLocalStorage.get.call(window) : originalLocalStorage?.value as Storage;
  let blocked = true;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      if (blocked) throw new Error('denied');
      return backing;
    },
  });
  const persistKey = 'high-2b-follower-sentinel-recovery';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const view = render(
    <Providers>
      <ScopedWorkspace key="Editor" persistKey={persistKey} name="Editor" />
      <ScopedWorkspace key="Follower" persistKey={persistKey} name="Follower" />
    </Providers>,
  );
  try {
    const editor = screen.getByRole('region', { name: 'Editor' });
    const follower = screen.getByRole('region', { name: 'Follower' });
    await within(follower).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    choosePreset('Edited', editor);
    expect(checkedPreset('Edited', follower)).toBeChecked();
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Follower" persistKey={persistKey} name="Follower" />
      </Providers>,
    );
    expect(setItem.mock.calls.filter(([k]) => k === keys.current)).toHaveLength(0);
    blocked = false;
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Follower" persistKey={persistKey} name="Follower" />
      </Providers>,
    );
    // Single browser adapter (D6): no immediate flush on re-render; lands at the original 300ms deadline.
    expect(setItem.mock.calls.filter(([k]) => k === keys.current)).toHaveLength(0);
    act(() => vi.advanceTimersByTime(300));
    expect(setItem.mock.calls.filter(([k]) => k === keys.current)).toHaveLength(1);
    expect(JSON.parse(backing.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
    // Flush jsdom's StorageEvent broadcast timer (clamped to 1ms from inside a timer); no workspace timer may remain.
    act(() => vi.advanceTimersByTime(1));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(300));
    expect(setItem.mock.calls.filter(([k]) => k === keys.current)).toHaveLength(1);
  } finally {
    view.unmount();
    if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
    backing.clear();
    restoreSize();
  }
});

it('Medium 1: a sibling reopen in the same batch as a permanent removal purges the removed panel before marking seq seen', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'medium-1-sibling-reopen-remove';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const hiddenC = {
    version: 2 as const,
    preset: 'base',
    layout: { mode: 'fit' as const, root: { type: 'group' as const, panels: ['a', 'b'], active: 'a' } },
    panels: { c: { place: { at: 'hidden' as const } } },
  };
  writeRawScopeIndex(localStorage, keys, [['S', hiddenC]]);
  const view = render(
    <Providers>
      <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="A" />
      <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="B" />
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'A' });
    await within(paneA).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      const tabB = within(paneA).getByRole('tab', { name: 'b' });
      tabB.focus();
      fireEvent.keyDown(tabB, { key: 'Enter' });
      view.rerender(
        <Providers>
          <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="A" />
          <ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b']} name="B" removedPanels={{ ids: ['c'], seq: 1 }} />
        </Providers>,
      );
    });
    act(() => vi.advanceTimersByTime(300));
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedRecord = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { panels?: Record<string, unknown>; layout: { root: { active: string } } };
    expect(savedRecord.layout.root.active).toBe('b');
    expect(savedRecord.panels?.c).toBeUndefined();
    // Re-declaring c later must not reopen it hidden.
    view.unmount();
    vi.useRealTimers();
    const reopened = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="Reopened" /></Providers>);
    try {
      await waitFor(() => expect(within(screen.getByRole('region', { name: 'Reopened' })).getByRole('tab', { name: 'c' })).toBeInTheDocument());
    } finally {
      reopened.unmount();
    }
  } finally {
    view.unmount();
    restoreSize();
  }
});

// R1–R5 directed cases (ARRANGE5 design §5.4)
const stackPresetsForR = [
  {
    id: 'base',
    label: { ko: 'Base', en: 'Base' },
    layout: {
      type: 'branch' as const,
      dir: 'column' as const,
      sizes: [1, 1],
      children: [
        { type: 'group' as const, panels: ['a'] },
        { type: 'group' as const, panels: ['b'] },
      ],
    },
  },
  {
    id: 'edited',
    label: { ko: 'Edited', en: 'Edited' },
    layout: {
      type: 'branch' as const,
      dir: 'column' as const,
      sizes: [1, 1],
      children: [
        { type: 'group' as const, panels: ['b'] },
        { type: 'group' as const, panels: ['a'] },
      ],
    },
  },
];

function stubLocalStorageAccess() {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const backing = originalLocalStorage?.get ? originalLocalStorage.get.call(window) : originalLocalStorage?.value as Storage;
  let blocked = true;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      if (blocked) throw new Error('denied');
      return backing;
    },
  });
  return {
    backing,
    allow() { blocked = false; },
    restore() {
      if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
      backing.clear();
    },
  };
}

it('R1: wide stack edit survives storage recovery combined with a scope switch to a stack', async () => {
  const restoreSize = sizeScopedPanes();
  const ls = stubLocalStorageAccess();
  const persistKey = 'r1-stack-recovery-scope-switch';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const tree = (scope: string) => (
    <Providers>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={stackPresetsForR}
        initialPreset="base"
        initialMode="stack"
        label={{ ko: 'R1 stack', en: 'R1 stack' }}
        persistKey={persistKey}
        persistenceScope={scope}
      />
    </Providers>
  );
  const view = render(tree('A'));
  try {
    await screen.findByRole('tab', { name: 'a' });
    await waitFor(() => { expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(2); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    expect(checkedPreset('Edited')).toBeChecked();
    ls.allow();
    view.rerender(tree('B'));
    act(() => vi.advanceTimersByTime(300));
    fireEvent(window, new Event('pagehide'));
    const saved = JSON.parse(ls.backing.getItem(indexKey) ?? '[]') as [string, string][];
    const entryA = saved.find(([id]) => id === 'A');
    expect(entryA).toBeDefined();
    expect(JSON.parse(entryA![1])).toMatchObject({ preset: 'edited' });
    view.rerender(tree('A'));
    expect(checkedPreset('Edited')).toBeChecked();
  } finally {
    view.unmount();
    ls.restore();
    restoreSize();
  }
});

it('R2: deferred follower recovery shows the edit in the new scope and writes the base when the last unscoped reader leaves', async () => {
  const restoreSize = sizeScopedPanes();
  const ls = stubLocalStorageAccess();
  const persistKey = 'r2-deferred-follower-recovery';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const view = render(
    <Providers>
      <ScopedWorkspace key="A" persistKey={persistKey} name="A" />
      <ScopedWorkspace key="F" persistKey={persistKey} name="F" />
      <ScopedWorkspace key="G" persistKey={persistKey} name="G" />
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'A' });
    const paneF = screen.getByRole('region', { name: 'F' });
    await within(paneF).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', paneA);
    expect(checkedPreset('Edited', paneF)).toBeChecked();
    // Unmount A; F and G stay unscoped.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="F" persistKey={persistKey} name="F" />
        <ScopedWorkspace key="G" persistKey={persistKey} name="G" />
      </Providers>,
    );
    ls.allow();
    // Re-render only F into empty scope B while G stays un-rerendered.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="F" persistKey={persistKey} scope="B" name="F" />
        <ScopedWorkspace key="G" persistKey={persistKey} name="G" />
      </Providers>,
    );
    expect(checkedPreset('Edited', screen.getByRole('region', { name: 'F' }))).toBeChecked();
    // Unmount G (last unscoped reader).
    view.rerender(
      <Providers>
        <ScopedWorkspace key="F" persistKey={persistKey} scope="B" name="F" />
      </Providers>,
    );
    act(() => vi.advanceTimersByTime(0));
    expect(JSON.parse(ls.backing.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    ls.restore();
    restoreSize();
  }
});

it('R2b: follower recovering alone into empty scope B sees the pending unscoped edit', async () => {
  const restoreSize = sizeScopedPanes();
  const ls = stubLocalStorageAccess();
  const persistKey = 'r2b-solo-follower-recovery';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const view = render(
    <Providers>
      <ScopedWorkspace key="A" persistKey={persistKey} name="A" />
      <ScopedWorkspace key="F" persistKey={persistKey} name="F" />
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'A' });
    const paneF = screen.getByRole('region', { name: 'F' });
    await within(paneF).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', paneA);
    expect(checkedPreset('Edited', paneF)).toBeChecked();
    view.rerender(
      <Providers>
        <ScopedWorkspace key="F" persistKey={persistKey} name="F" />
      </Providers>,
    );
    ls.allow();
    view.rerender(
      <Providers>
        <ScopedWorkspace key="F" persistKey={persistKey} scope="B" name="F" />
      </Providers>,
    );
    expect(checkedPreset('Edited', screen.getByRole('region', { name: 'F' }))).toBeChecked();
    act(() => vi.advanceTimersByTime(0));
    expect(JSON.parse(ls.backing.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    ls.restore();
    restoreSize();
  }
});

it('R3: a first write refused after storage recovery stays held and lands with the next accepted scoped write', async () => {
  const restoreSize = sizeScopedPanes();
  const ls = stubLocalStorageAccess();
  const persistKey = 'r3-refusal-after-recovery';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const view = render(
    <Providers>
      <ScopedWorkspace key="Author" persistKey={persistKey} scope="B" name="Author" />
      <ScopedWorkspace key="Follower" persistKey={persistKey} scope="B" name="Follower" />
    </Providers>,
  );
  try {
    const author = screen.getByRole('region', { name: 'Author' });
    const follower = screen.getByRole('region', { name: 'Follower' });
    await within(follower).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', author);
    expect(checkedPreset('Edited', follower)).toBeChecked();
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Follower" persistKey={persistKey} scope="B" name="Follower" />
      </Providers>,
    );
    ls.allow();
    const originalSetItem = Storage.prototype.setItem;
    let rejectOnce = true;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (rejectOnce && k === indexKey) {
        rejectOnce = false;
        throw new Error('quota');
      }
      return originalSetItem.call(this, k, v);
    });
    // Re-render only follower; advance 300ms so B's write is attempted and refused once.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Follower" persistKey={persistKey} scope="B" name="Follower" />
      </Providers>,
    );
    act(() => vi.advanceTimersByTime(300));
    expect(ls.backing.getItem(indexKey)).toBeNull();
    // Follower switches to C and edits; next accepted scoped write must carry B as well.
    view.rerender(
      <Providers>
        <ScopedWorkspace key="Follower" persistKey={persistKey} scope="C" name="Follower" />
      </Providers>,
    );
    choosePreset('Edited', screen.getByRole('region', { name: 'Follower' }));
    act(() => vi.advanceTimersByTime(300));
    const saved = JSON.parse(ls.backing.getItem(indexKey) ?? '[]') as [string, string][];
    expect(saved.map(([id]) => id).sort()).toEqual(['B', 'C']);
    expect(JSON.parse(saved.find(([id]) => id === 'B')![1])).toMatchObject({ preset: 'edited' });
    expect(JSON.parse(saved.find(([id]) => id === 'C')![1])).toMatchObject({ preset: 'edited' });
  } finally {
    view.unmount();
    ls.restore();
    restoreSize();
  }
});

it('R4: swapping standalone storage mid-drag preserves the column sash gesture and writes to the new adapter', async () => {
  const restoreSize = sizeScopedPanes();
  const splitPresets = [{ id: 'base', label: { ko: 'Base', en: 'Base' }, layout: row([50, 50], group(['a']), group(['b'])) }];
  const oldStorage = memoryStorage();
  const newStorage = memoryStorage();
  const tree = (storage: PanelWorkspaceStorage) => (
    <I18nProvider>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={splitPresets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: 'R4 sash', en: 'R4 sash' }}
        persistKey="r4-sash-swap"
        persistence={{ key: 'r4-sash-swap', storage }}
      />
    </I18nProvider>
  );
  const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }), { pointerId: 1 }));
  };
  const panelWidth = (root: Element) => {
    const frame = root.querySelector('[data-tab-panel-id="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    return drawnBounds(frame, 1200, 650).width;
  };
  const view = render(tree(oldStorage));
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sash = () => document.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const dock = sash().closest('[data-dock-layout]')!;
    const start = panelWidth(dock);
    act(() => pointer('pointerdown', sash(), start, 0));
    view.rerender(tree(newStorage));
    act(() => pointer('pointermove', document, start + 60, 0));
    act(() => pointer('pointerup', document, start + 60, 0));
    expect(panelWidth(dock)).not.toBe(start);
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(299));
    expect(newStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    expect(newStorage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(newStorage.setItem.mock.calls[0]![1]).layout).toMatchObject({ root: { sizes: [550000, 450000] } });
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('R5: a follower swapping X to Y delivers the departed author edit to Y at the original deadline', async () => {
  const restoreSize = sizeScopedPanes();
  const oldStorage = memoryStorage();
  const newStorage = memoryStorage();
  const pane = (name: string, storage: PanelWorkspaceStorage) => (
    <section key={name} aria-label={name}>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: `${name} workspace`, en: `${name} workspace` }}
        persistKey="r5-follower-swap"
        persistence={{ key: 'r5-follower-swap', storage }}
      />
    </section>
  );
  const view = render(
    <I18nProvider>
      {pane('Editor', oldStorage)}
      {pane('Follower', oldStorage)}
    </I18nProvider>,
  );
  try {
    const editor = screen.getByRole('region', { name: 'Editor' });
    const follower = screen.getByRole('region', { name: 'Follower' });
    await within(follower).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', editor);
    expect(checkedPreset('Edited', follower)).toBeChecked();
    view.rerender(<I18nProvider>{pane('Follower', oldStorage)}</I18nProvider>);
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    view.rerender(<I18nProvider>{pane('Follower', newStorage)}</I18nProvider>);
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    expect(newStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(99));
    expect(newStorage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    expect(newStorage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(newStorage.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
    expect(vi.getTimerCount()).toBe(0);
    view.unmount();
    vi.useRealTimers();
    const reopened = render(<I18nProvider>{pane('Reopened', newStorage)}</I18nProvider>);
    try {
      await within(screen.getByRole('region', { name: 'Reopened' })).findByRole('tab', { name: 'a' });
      expect(checkedPreset('Edited', screen.getByRole('region', { name: 'Reopened' }))).toBeChecked();
    } finally {
      reopened.unmount();
    }
  } finally {
    restoreSize();
  }
});

// P1–P5 post-code tests (ARRANGE5 design §5.4)
it('P1: throwing localStorage accessor matches throwing adapter methods including RECHECK High 3a (D6)', () => {
  vi.useFakeTimers();
  const keys = standaloneWorkspaceKeys('p1-denial-equals-refusal');
  const indexKey = `${keys.current}:scopes`;
  const editA = editedFit();
  const newerA = fit();
  const editB = editedFit('b');

  const runSequence = (mode: 'accessor' | 'methods') => {
    const ls = stubLocalStorageAccess();
    const map = new Map<string, string>();
    let denied = true;
    const adapterStorage: PanelWorkspaceStorage = {
      getItem: k => {
        if (denied) throw new Error('denied');
        return map.get(k) ?? null;
      },
      setItem: (k, v) => {
        if (denied) throw new Error('denied');
        map.set(k, v);
      },
    };
    const storageArg = mode === 'accessor' ? undefined : adapterStorage;
    const reads: Record<string, unknown> = {};
    const hA = holdWorkspace(keys, storageArg, () => {});
    const hB = holdWorkspace(keys, storageArg, () => {});
    try {
      hA.present(testView(editA, 'A', { consumed: false }, ['a', 'b']), testEnv(keys, ['a', 'b']));
      vi.advanceTimersByTime(300);
      reads.aAfterRefusal = readWorkspaceRecord(keys, storageArg, 'A').input;

      // Allow access; another tab writes a newer A to the backing store.
      denied = false;
      ls.allow();
      const otherTab = JSON.stringify([['A', JSON.stringify(newerA)]]);
      if (mode === 'accessor') ls.backing.setItem(indexKey, otherTab);
      else map.set(indexKey, otherTab);

      reads.aAfterOtherTab = readWorkspaceRecord(keys, storageArg, 'A').input;

      // Accepted scoped write for B carries held A over the other tab's value.
      hB.present(testView(editB, 'B', { consumed: false }, ['a', 'b']), testEnv(keys, ['a', 'b']));
      vi.advanceTimersByTime(300);
      reads.aAfterBWrite = readWorkspaceRecord(keys, storageArg, 'A').input;
      reads.bAfterBWrite = readWorkspaceRecord(keys, storageArg, 'B').input;

      const raw = mode === 'accessor' ? ls.backing.getItem(indexKey) : map.get(indexKey) ?? null;
      return { reads, raw: JSON.parse(raw ?? '[]') as [string, string][] };
    } finally {
      hB.release();
      hA.release();
      ls.restore();
    }
  };

  const accessorResult = runSequence('accessor');
  const methodsResult = runSequence('methods');
  expect(accessorResult.reads).toEqual(methodsResult.reads);
  expect(accessorResult.raw).toEqual(methodsResult.raw);
  expect(JSON.parse(accessorResult.raw.find(([id]) => id === 'A')![1])).toMatchObject({ preset: 'edited' });
});

it.each([false, true])('C14: first measurement settles a waiting preset without another write (minimum changes: %s)', async changeMinimum => {
  const observer = installResizeObserver();
  observer.resize(1200, 0);
  const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(0);
  vi.stubGlobal('innerHeight', 0);
  const key = `c14-first-measure-${changeMinimum}`;
  const keys = standaloneWorkspaceKeys(key);
  const storage = memoryStorage([[keys.current, JSON.stringify({
    version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: group(['a', 'c']), px: 302 }, { node: group(['b']) }] },
    preferredSeen: { a: 262 },
  })]]);
  const preset = { ...stackPresetsForR[0]!, layout: column([3, 1], group(['a', 'c']), group(['b'])) };
  function Fixture({ measuring }: { measuring: boolean }) {
    const [minimum, setMinimum] = useState(160);
    // The child's measurement and this declaration both update state in the same layout-effect pass.
    useLayoutEffect(() => { if (measuring && changeMinimum) setMinimum(170); }, [measuring]);
    const panels = allPanels.map(panel => panel.id === 'a' ? { ...panel, preferredHeight: 262 } : panel.id === 'b' ? { ...panel, minHeight: minimum } : panel);
    return <I18nProvider><PanelWorkspace panels={panels} presets={[preset]} initialPreset="base" compactBelow={0}
      label={{ ko: 'Stack', en: 'Stack' }} persistKey={key} persistence={{ key, storage }} /></I18nProvider>;
  }
  const view = render(<Fixture measuring={false} />);
  try {
    await screen.findByRole('tab', { name: 'b' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.keyDown(screen.getByRole('tab', { name: 'c' }), { key: 'Enter' });
    act(() => vi.advanceTimersByTime(300));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.map.get(keys.current)!).layout.rows.map((row: { px?: number }) => row.px)).toEqual([302, undefined]);
    vi.stubGlobal('innerHeight', 908);
    clientHeight.mockReturnValue(908);
    act(() => {
      observer.resize(1200, 908);
      window.dispatchEvent(new Event('resize'));
      view.rerender(<Fixture measuring />);
    });
    const heights = Array.from(view.container.querySelectorAll('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow')));
    expect(heights).toEqual([302, 215]);
    act(() => vi.advanceTimersByTime(300));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    clientHeight.mockRestore();
    vi.unstubAllGlobals();
    observer.restore();
  }
});

it('P2: viewport settle replaces pending stack row heights before the deadline', async () => {
  const observer = installResizeObserver();
  observer.resize(1200, 0);
  const clientHeightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(0);
  const storage = memoryStorage();
  const keys = standaloneWorkspaceKeys('p2-settle-replaces-pending');
  // Nothing is stored: the rows of the preset enter Stack, and their share of the fit height waits for the first measurement.
  storage.setItem.mockClear();
  vi.stubGlobal('innerHeight', 0);
  const panelsWithPref = allPanels.map(p => (p.id === 'a' ? { ...p, preferredHeight: 500 } : p));
  const view = render(
    <I18nProvider>
      <PanelWorkspace
        panels={panelsWithPref}
        presets={stackPresetsForR}
        initialPreset="base"
        initialMode="stack"
        compactBelow={0}
        label={{ ko: 'P2 stack', en: 'P2 stack' }}
        persistKey="p2-settle-replaces-pending"
        persistence={{ key: 'p2-settle-replaces-pending', storage }}
      />
    </I18nProvider>,
  );
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Height 0 kept viewport null; activate 'c' while viewport is still unsettled: the preference is answered, the entering row has no height yet.
    const tabC = screen.getByRole('tab', { name: 'c' });
    tabC.focus();
    fireEvent.keyDown(tabC, { key: 'Enter' });
    const preSettle = readWorkspaceRecord(keys, storage, null).input as { layout: { rows: { px?: number }[] } } | null;
    expect(preSettle?.layout.rows.map(({ px }) => px)).toEqual([540, undefined]);
    // Advance 200ms before settling so the original deadline (t=300) differs from the restarted deadline (t=500).
    act(() => vi.advanceTimersByTime(200));
    expect(storage.setItem).not.toHaveBeenCalled();
    // Measure viewport so that the entering row gets its height and the pending record is replaced.
    vi.stubGlobal('innerHeight', 900);
    clientHeightSpy.mockReturnValue(900);
    act(() => {
      observer.resize(1200, 900);
      window.dispatchEvent(new Event('resize'));
    });
    expect(storage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(299));
    expect(storage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(storage.setItem.mock.calls[0]![1]) as { layout: { mode: string; rows: { px: number }[] } };
    expect(saved.layout.mode).toBe('stack');
    // 500px preferred body height + 40px tab-group chrome = 540px settled row height; second row settles to its preset share (426px).
    expect(saved.layout.rows.map(({ px }) => px)).toEqual([540, 426]);
    expect(saved.layout.rows.map(r => r.px)).not.toEqual(preSettle!.layout.rows.map(r => r.px));
  } finally {
    view.unmount();
    clientHeightSpy.mockRestore();
    vi.unstubAllGlobals();
    observer.restore();
  }
});

it('P3: swapping adapters drops refused puts held for the previous adapter', () => {
  vi.useFakeTimers();
  const keys = standaloneWorkspaceKeys('p3-swap-drops-refused');
  const X: PanelWorkspaceStorage = {
    getItem: () => null,
    setItem: vi.fn(() => { throw new Error('quota'); }),
  };
  const recordY = fit(['a', 'b'], 'b');
  const Y: PanelWorkspaceStorage = {
    getItem: k => (k === keys.current ? JSON.stringify(recordY) : null),
    setItem: vi.fn(),
  };
  const holder = holdWorkspace(keys, X, () => {});
  try {
    holder.present(testView(editedFit('a'), null, { consumed: false }, ['a', 'b']), testEnv(keys, ['a', 'b']));
    vi.advanceTimersByTime(300);
    expect(readWorkspaceRecord(keys, X, null).input).toEqual(editedFit('a'));
    holder.retarget(Y);
    expect(readWorkspaceRecord(keys, Y, null).input).toEqual(recordY);
    expect(readWorkspaceRecord(keys, X, null).input).toBeNull();
  } finally {
    holder.release();
  }
});

it('P4: a standalone adapter swap produces no body state update', async () => {
  const restoreSize = sizeScopedPanes();
  const s1 = memoryStorage();
  const s2 = memoryStorage();
  const onViewSpy = vi.fn();
  const origHold = storeModule.holdWorkspace;
  vi.spyOn(storeModule, 'holdWorkspace').mockImplementation((keysArg, storageArg, onViewArg) =>
    origHold(keysArg, storageArg, (nextView, reopened) => {
      onViewSpy(nextView, reopened);
      onViewArg(nextView, reopened);
    }));
  const phases: string[] = [];
  const tree = (storage: PanelWorkspaceStorage) => (
    <Profiler id="p4-swap" onRender={(_id, phase) => { phases.push(phase); }}>
      <I18nProvider>
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'P4', en: 'P4' }}
          persistKey="p4-swap-no-state-update"
          persistence={{ key: 'p4-swap-no-state-update', storage }}
        />
      </I18nProvider>
    </Profiler>
  );
  const view = render(tree(s1));
  try {
    await screen.findByRole('tab', { name: 'a' });
    phases.length = 0;
    view.rerender(tree(s1));
    const baselinePhases = [...phases];
    phases.length = 0;
    onViewSpy.mockClear();
    view.rerender(tree(s2));
    // Swapping the storage adapter adds no body state update beyond a same-prop rerender and does not reopen or issue a view.
    expect(phases).toEqual(baselinePhases);
    expect(onViewSpy).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('P5: one key has one adapter — pending edits follow the newcomer adapter, refused puts stay with the refusing target (D8)', async () => {
  const restoreSize = sizeScopedPanes();
  // First half: body on X edits, second body mounts on Y before deadline -> shows Edited, Y gets the write, X gets none.
  const X = memoryStorage();
  const Y = memoryStorage();
  const pane = (name: string, storage: PanelWorkspaceStorage, key = 'p5-one-key-one-adapter') => (
    <section key={name} aria-label={`Pane-${name}`}>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: name, en: name }}
        persistKey={key}
        persistence={{ key, storage }}
      />
    </section>
  );
  const view = render(<I18nProvider>{pane('First', X)}</I18nProvider>);
  try {
    await within(screen.getByRole('region', { name: 'Pane-First' })).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited', screen.getByRole('region', { name: 'Pane-First' }));
    view.rerender(<I18nProvider>{pane('First', X)}{pane('Second', Y)}</I18nProvider>);
    expect(checkedPreset('Edited', screen.getByRole('region', { name: 'Pane-Second' }))).toBeChecked();
    act(() => vi.advanceTimersByTime(300));
    expect(X.setItem).not.toHaveBeenCalled();
    expect(Y.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(Y.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
  } finally {
    view.unmount();
    vi.useRealTimers();
  }

  // Second half: X refuses a put, then a newcomer reading Y sees Y's stored record, not X's refused bytes.
  const refusedKey = standaloneWorkspaceKeys('p5-refused-target-isolation');
  const refusingX: PanelWorkspaceStorage = {
    getItem: () => null,
    setItem: vi.fn(() => { throw new Error('quota'); }),
  };
  const storedOnY = fit(['a', 'b'], 'b');
  const diskY = memoryStorage([[refusedKey.current, JSON.stringify(storedOnY)]]);
  const holder = holdWorkspace(refusedKey, refusingX, () => {});
  try {
    vi.useFakeTimers();
    holder.present(testView(editedFit('a'), null, { consumed: false }, ['a', 'b']), testEnv(refusedKey, ['a', 'b']));
    vi.advanceTimersByTime(300);
    expect(readWorkspaceRecord(refusedKey, refusingX, null).input).toEqual(editedFit('a'));
    expect(readWorkspaceRecord(refusedKey, diskY, null).input).toEqual(storedOnY);
  } finally {
    holder.release();
    restoreSize();
  }
});

it('uses incoming registry legacy keys when a scope switch flushes a pending edit', async () => {
  const restoreSize = sizeScopedPanes();
  const colonUser = testSession(['platform:view'], { user: { id: 'u1:x', name: 'Colon User' } });
  const colonAdapter = testAdapter({ session: () => colonUser });
  const baseGroup = { id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') };
  const uniqueRegistry = createRegistry({
    spaces: [testSpace()],
    groups: [baseGroup],
    menus: [testMenu()],
  });
  const ambiguousRegistry = Object.create(uniqueRegistry) as typeof uniqueRegistry;
  Object.defineProperty(ambiguousRegistry, 'retiredMenuIds', {
    value: [...(uniqueRegistry.retiredMenuIds ?? []), 'x:home'],
    enumerable: true,
  });
  const persistKey = 'registry-change-departure';
  const legacyIndexKey = `platform:workspace:v2:u1:x:home:${persistKey}:scopes`;
  const currentKeys = workspaceStorageKeys('u1:x', 'home', persistKey, uniqueRegistry);
  const indexKey = `${currentKeys.current}:scopes`;
  localStorage.setItem(legacyIndexKey, JSON.stringify([['Z', JSON.stringify(editedFit('b'))]]));

  const tree = (reg: typeof uniqueRegistry, scope: string) => (
    <I18nProvider>
      <PlatformProvider registry={reg} adapter={colonAdapter}>
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Registry test', en: 'Registry test' }}
          persistKey={persistKey}
          persistenceScope={scope}
        />
      </PlatformProvider>
    </I18nProvider>
  );

  const view = render(tree(uniqueRegistry, 'A'));
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    // Simultaneously swap registry (making legacy ownership ambiguous) and switch scope A -> B.
    view.rerender(tree(ambiguousRegistry, 'B'));
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect(saved.map(([id]) => id)).toEqual(['A']);
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('H10: last release flushes pending bytes and leaves zero pending timers', async () => {
  const restoreSize = sizeScopedPanes();
  const storage = memoryStorage();
  const persistKey = 'h10-last-release-timer-and-bytes';
  const view = render(
    <I18nProvider>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: 'H10', en: 'H10' }}
        persistKey={persistKey}
        persistence={{ key: persistKey, storage }}
      />
    </I18nProvider>,
  );
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    choosePreset('Edited');
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(300));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('pagehide drains multiple pending scopes in edit order', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'pagehide-edit-order';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  // Mount scope A before scope B.
  const view = render(
    <Providers>
      <section aria-label="Scope-A">
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Scope A', en: 'Scope A' }}
          persistKey={persistKey}
          persistenceScope="A"
        />
      </section>
      <section aria-label="Scope-B">
        <PanelWorkspace
          panels={allPanels.slice(0, 2)}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Scope B', en: 'Scope B' }}
          persistKey={persistKey}
          persistenceScope="B"
        />
      </section>
    </Providers>,
  );
  try {
    const scopeA = screen.getByRole('region', { name: 'Scope-A' });
    const scopeB = screen.getByRole('region', { name: 'Scope-B' });
    await within(scopeB).findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Edit B first, then A — index must put most recently edited (A) first.
    act(() => { fireEvent.click(within(scopeB).getByRole('radio', { name: 'Edited' })); });
    act(() => { fireEvent.click(within(scopeA).getByRole('radio', { name: 'Edited' })); });
    act(() => { fireEvent(window, new Event('pagehide')); });
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect(saved.map(([id]) => id)).toEqual(['A', 'B']);
  } finally {
    view.unmount();
    restoreSize();
  }
});

it.each(['a', 'b'] as const)('I1: a command base is the handle view — same-turn follow, Delete, and follow-up activation (%s) keep deleted panel absent across display, pending, and storage', async followTab => {
  const restoreSize = sizeScopedPanes();
  const persistKey = `i1-handle-view-base-${followTab}`;
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const customSplit: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: {
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        sizes: [500_000, 500_000],
        children: [
          { type: 'group', panels: ['a', 'b'], active: 'a' },
          { type: 'group', panels: ['c'], active: 'c' },
        ],
      },
    },
  };
  writeRawScopeIndex(localStorage, keys, [['S', customSplit]]);

  let onAfterDelete: (() => void) | undefined;
  function Harness() {
    const [bIds, setBIds] = useState(['a', 'b', 'c']);
    const panelsFor = (ids: string[], onRemove?: () => void) => allPanels
      .filter(p => ids.includes(p.id))
      .map(p => (p.id === 'c' && onRemove ? { ...p, onRemove } : p));
    return (
      <Providers>
        <section aria-label="Pane-A">
          <PanelWorkspace
            panels={panelsFor(['a', 'b', 'c'])}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'A workspace', en: 'A workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsFor(bIds, () => {
              onAfterDelete?.();
              setBIds(current => current.filter(id => id !== 'c'));
            })}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'c' });

    const tabBA = paneA.querySelector<HTMLElement>('[data-tab-panel-id="b"]')!;
    const tabFollow = paneB.querySelector<HTMLElement>(`[data-tab-panel-id="${followTab}"]`)!;
    const syncPendingAfterFollow: { value: { layout: unknown; panels?: Record<string, unknown> } | null } = { value: null };
    onAfterDelete = () => {
      tabFollow.focus();
      tabFollow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      syncPendingAfterFollow.value = readWorkspaceRecord(keys, undefined, 'S').input as {
        layout: unknown;
        panels?: Record<string, unknown>;
      } | null;
    };
    await userEvent.click(within(paneB).getByRole('button', { name: 'c 동작' }));
    const deleteItem = await screen.findByRole('menuitem', { name: '삭제' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      tabBA.focus();
      tabBA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      deleteItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    // Synchronously inside onRemove (before setBIds commits), pending must already exclude C.
    expect(syncPendingAfterFollow.value?.panels?.c).toBeUndefined();
    expect(JSON.stringify(syncPendingAfterFollow.value?.layout)).not.toContain('"c"');
    expect(JSON.stringify(syncPendingAfterFollow.value?.layout)).toContain(`"active":"${followTab}"`);

    // Display check on Pane B before flush.
    expect(within(paneB).queryByRole('tab', { name: 'c' })).toBeNull();
    expect(within(paneB).getByRole('tab', { name: followTab })).toHaveAttribute('aria-selected', 'true');

    // Pending check before flush.
    const pendingRecord = readWorkspaceRecord(keys, undefined, 'S').input as {
      layout: unknown;
      panels?: Record<string, unknown>;
    } | null;
    expect(pendingRecord?.panels?.c).toBeUndefined();
    expect(JSON.stringify(pendingRecord?.layout)).not.toContain('"c"');
    expect(JSON.stringify(pendingRecord?.layout)).toContain(`"active":"${followTab}"`);

    // Flush via last release and check stored bytes.
    view.unmount();
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedRecord = JSON.parse(saved.find(([id]) => id === 'S')![1]) as {
      layout: unknown;
      panels?: Record<string, unknown>;
    };
    expect(savedRecord.panels?.c).toBeUndefined();
    expect(JSON.stringify(savedRecord.layout)).not.toContain('"c"');
    expect(JSON.stringify(savedRecord.layout)).toContain(`"active":"${followTab}"`);

    // Re-adding C in a fresh reopen must place it in the default group.
    vi.useRealTimers();
    const reopened = render(<Providers><ScopedWorkspace persistKey={persistKey} scope="S" ids={['a', 'b', 'c']} name="Reopened" /></Providers>);
    try {
      const paneReopened = screen.getByRole('region', { name: 'Reopened' });
      await within(paneReopened).findByRole('tab', { name: 'c' });
      const groupsInReopened = [...paneReopened.querySelectorAll('[role=tablist]')].map(list =>
        [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(tab => tab.dataset.tabPanelId).sort(),
      );
      expect(groupsInReopened).toEqual([['a', 'b', 'c']]);
    } finally {
      reopened.unmount();
    }
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('I2: follower is reopened from the scope own owed bytes at acceptance even when eight newer pending scopes evict it from projection', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'i2-reopen-from-owed-bytes';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const customSplit: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: {
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        sizes: [500_000, 500_000],
        children: [
          { type: 'group', panels: ['a', 'b'], active: 'a' },
          { type: 'group', panels: ['c'], active: 'c' },
        ],
      },
    },
  };
  writeRawBaseRecord(localStorage, keys, customSplit);
  const extraScopes = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'];

  function Harness() {
    const [bIds, setBIds] = useState(['a', 'b', 'c']);
    const panelsFor = (ids: string[], onRemove?: () => void) => allPanels
      .filter(p => ids.includes(p.id))
      .map(p => (p.id === 'c' && onRemove ? { ...p, onRemove } : p));
    return (
      <Providers>
        <section aria-label="Pane-A">
          <PanelWorkspace
            panels={panelsFor(['a', 'b', 'c'])}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'A workspace', en: 'A workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsFor(bIds, () => setBIds(current => current.filter(id => id !== 'c')))}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        {extraScopes.map(scope => (
          <section key={scope} aria-label={`Pane-${scope}`}>
            <PanelWorkspace
              panels={panelsFor(['a', 'b'])}
              presets={presets}
              initialPreset="base"
              initialMode="fit"
              label={{ ko: scope, en: scope }}
              persistKey={persistKey}
              persistenceScope={scope}
            />
          </section>
        ))}
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'c' });

    const tabBA = paneA.querySelector<HTMLElement>('[data-tab-panel-id="b"]')!;
    const extraRadios = extraScopes.map(scope =>
      within(screen.getByRole('region', { name: `Pane-${scope}` })).getByRole('radio', { name: 'Edited' }),
    );
    await userEvent.click(within(paneB).getByRole('button', { name: 'c 동작' }));
    const deleteItem = await screen.findByRole('menuitem', { name: '삭제' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    try {
      act(() => {
        // 1. A edits S to activate b. Follower reopen must read pending.state directly, never storage projection.
        getItemSpy.mockClear();
        tabBA.focus();
        tabBA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(getItemSpy).not.toHaveBeenCalled();
        // 2. Eight newer scopes queue pending edits before the deadline, evicting S from index projection.
        for (const radio of extraRadios) {
          radio.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }
        // 3. B deletes c in the same turn.
        deleteItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(getItemSpy).not.toHaveBeenCalled();
      });
    } finally {
      getItemSpy.mockRestore();
    }
    act(() => vi.advanceTimersByTime(300));

    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { layout: unknown };
    const serialized = JSON.stringify(savedS.layout);
    expect(serialized).not.toContain('"c"');
    expect(serialized).toContain('"active":"b"');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('I3: built-in Delete narrows the handle declaration for the rest of the turn so a preset inside onRemove cannot re-stage the deleted panel', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'i3-delete-narrows-declaration';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const customSplit: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: {
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        sizes: [500_000, 500_000],
        children: [
          { type: 'group', panels: ['a', 'b'], active: 'a' },
          { type: 'group', panels: ['c'], active: 'c' },
        ],
      },
    },
  };
  writeRawScopeIndex(localStorage, keys, [['S', customSplit]]);

  let onAfterDelete: (() => void) | undefined;
  function Harness() {
    const [bIds, setBIds] = useState(['a', 'b', 'c']);
    const panelsFor = (ids: string[], onRemove?: () => void) => allPanels
      .filter(p => ids.includes(p.id))
      .map(p => (p.id === 'c' && onRemove ? { ...p, onRemove } : p));
    return (
      <Providers>
        <section aria-label="Pane-A">
          <PanelWorkspace
            panels={panelsFor(['a', 'b', 'c'])}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'A workspace', en: 'A workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsFor(bIds, () => {
              onAfterDelete?.();
              setBIds(current => current.filter(id => id !== 'c'));
            })}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'c' });

    const tabBA = paneA.querySelector<HTMLElement>('[data-tab-panel-id="b"]')!;
    const editedRadioB = within(paneB).getByRole('radio', { name: 'Edited' });
    const syncPending: { value: { preset: string; layout: unknown } | null } = { value: null };
    onAfterDelete = () => {
      editedRadioB.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      syncPending.value = readWorkspaceRecord(keys, undefined, 'S').input as {
        preset: string;
        layout: unknown;
      } | null;
    };
    await userEvent.click(within(paneB).getByRole('button', { name: 'c 동작' }));
    const deleteItem = await screen.findByRole('menuitem', { name: '삭제' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      tabBA.focus();
      tabBA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      deleteItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    // Synchronously inside onRemove (before setBIds commits), pending must already exclude C.
    expect(syncPending.value?.preset).toBe('edited');
    expect(JSON.stringify(syncPending.value?.layout)).not.toContain('"c"');

    // Display and pending must agree and both must exclude C.
    expect(within(paneB).queryByRole('tab', { name: 'c' })).toBeNull();
    const pendingRecord = readWorkspaceRecord(keys, undefined, 'S').input as {
      preset: string;
      layout: unknown;
    } | null;
    expect(pendingRecord?.preset).toBe('edited');
    expect(JSON.stringify(pendingRecord?.layout)).not.toContain('"c"');

    act(() => vi.advanceTimersByTime(300));
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { preset: string; layout: unknown };
    expect(savedS.preset).toBe('edited');
    expect(JSON.stringify(savedS.layout)).not.toContain('"c"');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('I4: one opening per accepted sibling edit — Delete token survives so a subsequent declaration-only change is written', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'i4-one-opening-per-sibling-edit';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const panelsABCD = [
    ...allPanels,
    { id: 'd', title: { ko: 'd', en: 'd' }, render: () => <input aria-label="d" /> },
  ];
  const customSplit: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: {
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        sizes: [500_000, 500_000],
        children: [
          { type: 'group', panels: ['a', 'b'], active: 'a' },
          { type: 'group', panels: ['c'], active: 'c' },
        ],
      },
    },
  };
  writeRawScopeIndex(localStorage, keys, [['S', customSplit]]);

  let addD!: () => void;
  function Harness() {
    const [bIds, setBIds] = useState(['a', 'b', 'c']);
    addD = () => setBIds(current => (current.includes('d') ? current : [...current, 'd']));
    const panelsFor = (ids: string[], onRemove?: () => void) => panelsABCD
      .filter(p => ids.includes(p.id))
      .map(p => (p.id === 'c' && onRemove ? { ...p, onRemove } : p));
    return (
      <Providers>
        <section aria-label="Pane-A">
          <PanelWorkspace
            panels={panelsFor(['a', 'b', 'c'])}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'A workspace', en: 'A workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsFor(bIds, () => setBIds(current => current.filter(id => id !== 'c')))}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'c' });

    const tabBA = paneA.querySelector<HTMLElement>('[data-tab-panel-id="b"]')!;
    await userEvent.click(within(paneB).getByRole('button', { name: 'c 동작' }));
    const deleteItem = await screen.findByRole('menuitem', { name: '삭제' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      tabBA.focus();
      tabBA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      deleteItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    // Let the Delete settle (consumed token still marks this opening as edited).
    act(() => vi.advanceTimersByTime(300));
    const afterDelete = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const deleteSaved = JSON.parse(afterDelete.find(([id]) => id === 'S')![1]) as { layout: unknown };
    expect(JSON.stringify(deleteSaved.layout)).not.toContain('"c"');

    // Host adds D without another user edit or scope switch.
    act(() => addD());
    act(() => vi.advanceTimersByTime(300));

    const afterAddD = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const addDSaved = JSON.parse(afterAddD.find(([id]) => id === 'S')![1]) as { layout: unknown };
    expect(JSON.stringify(addDSaved.layout)).toContain('"d"');
    expect(JSON.stringify(addDSaved.layout)).not.toContain('"c"');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('I5: render-derived view is adopted only if it descends from the handle view — a child layout effect dispatch during declaration change survives and is reconciled', async () => {
  const restoreSize = sizeScopedPanes();
  const storage = memoryStorage();
  const persistKey = 'i5-lineage-adoption';
  const keys = standaloneWorkspaceKeys(persistKey);
  const panelsABCD = [
    ...allPanels,
    { id: 'd', title: { ko: 'd', en: 'd' }, render: () => <input aria-label="d" /> },
  ];

  function ChildTrigger({ fire }: { fire: boolean }) {
    useLayoutEffect(() => {
      if (!fire) return;
      const radio = document.querySelector<HTMLInputElement>('[role="radio"][aria-label="Edited"]')
        ?? Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'))
          .find(el => el.textContent?.trim() === 'Edited');
      radio?.click();
    }, [fire]);
    return <input aria-label="a" />;
  }

  let triggerAddDAndDispatch!: () => void;
  function Harness() {
    const [state, setState] = useState({ ids: ['a', 'b'], fire: false });
    triggerAddDAndDispatch = () => setState({ ids: ['a', 'b', 'd'], fire: true });
    useLayoutEffect(() => {
      if (!state.fire) return;
      // Runs right after PanelWorkspace's present(view1, env1): if present adopted the stale base view1,
      // activating tab b here runs on base instead of edited and overwrites the preset back to base.
      const tabB = document.querySelector<HTMLElement>('[data-tab-panel-id="b"]');
      tabB?.focus();
      tabB?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }, [state.fire]);
    const panels = panelsABCD
      .filter(p => state.ids.includes(p.id))
      .map(p => (p.id === 'a' ? { ...p, render: () => <ChildTrigger fire={state.fire} /> } : p));
    return (
      <I18nProvider>
        <PanelWorkspace
          panels={panels}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'I5 workspace', en: 'I5 workspace' }}
          persistKey={persistKey}
          persistence={{ key: persistKey, storage }}
        />
      </I18nProvider>
    );
  }

  const view = render(<Harness />);
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => triggerAddDAndDispatch());
    act(() => vi.advanceTimersByTime(300));

    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(screen.getByRole('tab', { name: 'd' })).toBeInTheDocument();
    const saved = JSON.parse(storage.map.get(keys.current) ?? 'null') as { preset: string; layout: unknown } | null;
    expect(saved?.preset).toBe('edited');
    expect(JSON.stringify(saved?.layout)).toContain('"d"');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('RECHECK4-1: follower reconciles raw accepted opening against incoming spec and keeps newly declared preset Wide', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'recheck4-1-follower-new-preset';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const basePresets = [
    { id: 'base', label: { ko: 'Base', en: 'Base' }, layout: { type: 'group' as const, panels: ['a', 'b'] } },
  ];
  const widePresets = [
    ...basePresets,
    {
      id: 'wide',
      label: { ko: 'Wide', en: 'Wide' },
      layout: {
        type: 'branch' as const,
        dir: 'row' as const,
        sizes: [70, 30],
        children: [
          { type: 'group' as const, panels: ['a'] },
          { type: 'group' as const, panels: ['b'] },
        ],
      },
    },
  ];
  const panelsAB = allPanels.filter(p => p.id === 'a' || p.id === 'b');

  function SelectWideBetween({ fire }: { fire: boolean }) {
    useLayoutEffect(() => {
      if (!fire) return;
      const paneA = document.querySelector<HTMLElement>('[aria-label="Pane-A"]');
      const wideRadio = paneA && Array.from(paneA.querySelectorAll<HTMLElement>('[role="radio"]'))
        .find(el => el.textContent?.trim() === 'Wide');
      wideRadio?.click();
    }, [fire]);
    return null;
  }

  let addWide!: () => void;
  function Harness() {
    const [withWide, setWithWide] = useState(false);
    addWide = () => setWithWide(true);
    const activePresets = withWide ? widePresets : basePresets;
    return (
      <Providers>
        <section aria-label="Pane-A">
          <PanelWorkspace
            panels={panelsAB}
            presets={activePresets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'A workspace', en: 'A workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
        <SelectWideBetween fire={withWide} />
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsAB}
            presets={activePresets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'a' });

    act(() => addWide());

    expect(within(paneA).getByRole('radio', { name: 'Wide' })).toBeChecked();
    expect(within(paneB).getByRole('radio', { name: 'Wide' })).toBeChecked();
    const pendingAfterAdd = readWorkspaceRecord(keys, undefined, 'S').input as { preset: string } | null;
    expect(pendingAfterAdd?.preset).toBe('wide');

    // A height-mode edit in the follower must preserve Wide in both panes and storage.
    await userEvent.click(within(paneB).getByRole('button', { name: '높이 방식' }));
    const stackItem = await screen.findByRole('menuitemradio', { name: '아래로 쌓기' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      stackItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    act(() => vi.advanceTimersByTime(300));

    expect(within(paneA).getByRole('radio', { name: 'Wide' })).toBeChecked();
    expect(within(paneB).getByRole('radio', { name: 'Wide' })).toBeChecked();
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { preset: string; layout: { mode: string } };
    expect(savedS.preset).toBe('wide');
    expect(savedS.layout.mode).toBe('stack');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('RECHECK4-2: Suspense hide and reconnect of one pane while a sibling keeps the entry alive preserves edit provenance so a later declaration-only change is saved', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'recheck4-2-suspense-reconnect';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const panelsABD = [
    ...allPanels.filter(p => p.id === 'a' || p.id === 'b'),
    { id: 'd', title: { ko: 'd', en: 'd' }, render: () => <input aria-label="d" /> },
  ];

  let suspendGate: Promise<void> | null = null;
  let resolveGate: (() => void) | null = null;
  function Suspender({ active }: { active: boolean }) {
    if (active && suspendGate) throw suspendGate;
    return null;
  }

  let suspendA!: () => void;
  let resumeA!: () => void;
  let addD!: () => void;
  function Harness() {
    const [suspended, setSuspended] = useState(false);
    const [aIds, setAIds] = useState(['a', 'b']);
    suspendA = () => {
      suspendGate = new Promise<void>(resolve => { resolveGate = resolve; });
      setSuspended(true);
    };
    resumeA = () => {
      const done = resolveGate;
      suspendGate = null;
      resolveGate = null;
      setSuspended(false);
      done?.();
    };
    addD = () => setAIds(current => (current.includes('d') ? current : [...current, 'd']));
    const panelsFor = (ids: string[]) => panelsABD.filter(p => ids.includes(p.id));
    return (
      <Providers>
        <section aria-label="Pane-A">
          <Suspense fallback={<div data-testid="pane-a-fallback">suspended</div>}>
            <Suspender active={suspended} />
            <PanelWorkspace
              panels={panelsFor(aIds)}
              presets={presets}
              initialPreset="base"
              initialMode="fit"
              label={{ ko: 'A workspace', en: 'A workspace' }}
              persistKey={persistKey}
              persistenceScope="S"
            />
          </Suspense>
        </section>
        <section aria-label="Pane-B">
          <PanelWorkspace
            panels={panelsFor(['a', 'b'])}
            presets={presets}
            initialPreset="base"
            initialMode="fit"
            label={{ ko: 'B workspace', en: 'B workspace' }}
            persistKey={persistKey}
            persistenceScope="S"
          />
        </section>
      </Providers>
    );
  }

  const view = render(<Harness />);
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    await within(paneA).findByRole('tab', { name: 'a' });

    // 1. Edit in A and flush via pagehide (token becomes consumed while entry stays alive via B).
    await userEvent.click(within(paneA).getByRole('radio', { name: 'Edited' }));
    act(() => window.dispatchEvent(new Event('pagehide')));
    const afterEdit = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    expect((JSON.parse(afterEdit.find(([id]) => id === 'S')![1]) as { preset: string }).preset).toBe('edited');

    // 2. Suspend only A's subtree while B keeps the entry alive.
    act(() => suspendA());
    expect(within(paneA).getByTestId('pane-a-fallback')).toBeInTheDocument();

    // 3. Reconnect A.
    act(() => resumeA());
    await within(paneA).findByRole('tab', { name: 'a' });
    expect(within(paneA).getByRole('radio', { name: 'Edited' })).toBeChecked();

    // 4. Add D to A without another user gesture; edit provenance must still trigger a save.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => addD());
    act(() => vi.advanceTimersByTime(300));

    expect(within(paneA).getByRole('tab', { name: 'd' })).toBeInTheDocument();
    const afterAddD = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(afterAddD.find(([id]) => id === 'S')![1]) as { preset: string; layout: unknown };
    expect(savedS.preset).toBe('edited');
    expect(JSON.stringify(savedS.layout)).toContain('"d"');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('RECHECK4-3: StrictMode effect replay with a parent layout-effect selection keeps memory-only workspace on Edited for the next gesture', async () => {
  const restoreSize = sizeScopedPanes();
  const panelsAB = allPanels.filter(p => p.id === 'a' || p.id === 'b');

  function Harness() {
    const selected = useRef(false);
    useLayoutEffect(() => {
      if (selected.current) return;
      selected.current = true;
      const radio = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'))
        .find(el => el.textContent?.trim() === 'Edited');
      radio?.click();
    }, []);
    return (
      <I18nProvider>
        <PanelWorkspace
          panels={panelsAB}
          presets={presets}
          initialPreset="base"
          initialMode="fit"
          label={{ ko: 'Memory StrictMode', en: 'Memory StrictMode' }}
          persistKey="recheck4-3-memory-strictmode"
        />
      </I18nProvider>
    );
  }

  const view = render(<StrictMode><Harness /></StrictMode>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));

    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(document.querySelector('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('RECHECK5-2: equivalent sibling opening from A keeps B’s held sash drag alive and releasing saves B’s width', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'recheck5-2-equivalent-sibling-sash';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const panelsAB = allPanels.filter(p => p.id === 'a' || p.id === 'b');
  const splitPresets = [
    { id: 'split', label: { ko: 'Split', en: 'Split' }, layout: row([50, 50], group(['a']), group(['b'])) },
    { id: 'splitAlt', label: { ko: 'SplitAlt', en: 'SplitAlt' }, layout: row([50, 50], group(['a']), group(['b'])) },
  ];
  const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  };
  const widthOf = (pane: Element) => {
    const frame = pane.querySelector('[data-tab-panel-id="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    return drawnBounds(frame, 1200, 650).width;
  };
  const paint = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });

  const view = render(
    <Providers>
      <section aria-label="Pane-A">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          label={{ ko: 'A workspace', en: 'A workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
      <section aria-label="Pane-B">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          label={{ ko: 'B workspace', en: 'B workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'b' });
    const dockB = paneB.querySelector('[data-dock-layout]')!;
    const sashB = paneB.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const start = widthOf(paneB);

    act(() => pointer('pointerdown', sashB, start, 0));
    act(() => pointer('pointermove', document, start + 60, 0));
    await paint();
    expect(dockB).toHaveAttribute('data-dock-resizing');
    expect(widthOf(paneB)).toBe(start + 60);

    // Selecting an equivalent preset in A (like a host effect click, without ending B's pointer) produces an accepted sibling opening with identical geometry.
    act(() => within(paneA).getByRole('radio', { name: 'SplitAlt' }).click());
    expect(within(paneB).getByRole('radio', { name: 'SplitAlt' })).toBeChecked();
    expect(dockB).toHaveAttribute('data-dock-resizing');

    act(() => pointer('pointerup', document, start + 60, 0));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    act(() => window.dispatchEvent(new Event('pagehide')));

    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { preset: string; layout: { root: { sizes: number[] } } };
    expect(savedS.preset).toBe('splitAlt');
    expect(savedS.layout.root.sizes).toEqual([550000, 450000]);
    expect(widthOf(paneB)).toBe(start + 60);
    expect(widthOf(paneA)).toBe(start + 60);
  } finally {
    view.unmount();
    localStorage.removeItem(indexKey);
    restoreSize();
  }
});

it('RECHECK5-2: geometry-changing sibling opening from A still cancels B’s held sash drag', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'recheck5-2-geometry-sibling-sash';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const panelsAB = allPanels.filter(p => p.id === 'a' || p.id === 'b');
  const splitPresets = [
    { id: 'split', label: { ko: 'Split', en: 'Split' }, layout: row([50, 50], group(['a']), group(['b'])) },
    { id: 'reordered', label: { ko: 'Reordered', en: 'Reordered' }, layout: row([50, 50], group(['b']), group(['a'])) },
  ];
  const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  };
  const widthOf = (pane: Element, id: string) => {
    const frame = pane.querySelector(`[data-tab-panel-id="${id}"]`)!.closest<HTMLElement>('[data-dock-group]')!;
    return drawnBounds(frame, 1200, 650).width;
  };
  const paint = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });

  const view = render(
    <Providers>
      <section aria-label="Pane-A">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          label={{ ko: 'A workspace', en: 'A workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
      <section aria-label="Pane-B">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          label={{ ko: 'B workspace', en: 'B workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'b' });
    const dockB = paneB.querySelector('[data-dock-layout]')!;
    const sashB = paneB.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const start = widthOf(paneB, 'a');

    act(() => pointer('pointerdown', sashB, start, 0));
    act(() => pointer('pointermove', document, start + 60, 0));
    await paint();
    expect(dockB).toHaveAttribute('data-dock-resizing');

    // Selecting a different layout in A (like a host effect click, without ending B's pointer) changes B's geometry and must cancel B's held sash.
    act(() => within(paneA).getByRole('radio', { name: 'Reordered' }).click());
    expect(dockB).not.toHaveAttribute('data-dock-resizing');

    act(() => pointer('pointerup', document, start + 60, 0));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    act(() => window.dispatchEvent(new Event('pagehide')));

    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { preset: string; layout: { root: { sizes: number[] } } };
    expect(savedS.preset).toBe('reordered');
    expect(savedS.layout.root.sizes).toEqual([500000, 500000]);
  } finally {
    view.unmount();
    localStorage.removeItem(indexKey);
    restoreSize();
  }
});

it('C9: equivalent sibling opening from A keeps compact B’s held sash drag alive', async () => {
  const restoreSize = sizeScopedPanes();
  const persistKey = 'c9-compact-equivalent-sibling-sash';
  const keys = workspaceStorageKeys('u1', 'home', persistKey);
  const indexKey = `${keys.current}:scopes`;
  const panelsAB = allPanels.filter(p => p.id === 'a' || p.id === 'b');
  const splitPresets = [
    { id: 'split', label: { ko: 'Split', en: 'Split' }, layout: row([50, 50], group(['a']), group(['b'])) },
    { id: 'splitAlt', label: { ko: 'SplitAlt', en: 'SplitAlt' }, layout: row([50, 50], group(['a']), group(['b'])) },
  ];
  const compactLayout = row([60, 40], group(['a']), group(['b']));
  const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  };
  const widthOf = (pane: Element) => {
    const frame = pane.querySelector('[data-tab-panel-id="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    return drawnBounds(frame, 1200, 650).width;
  };
  const paint = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });

  const view = render(
    <Providers>
      <section aria-label="Pane-A">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          label={{ ko: 'A workspace', en: 'A workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
      <section aria-label="Pane-B">
        <PanelWorkspace
          panels={panelsAB}
          presets={splitPresets}
          initialPreset="split"
          initialMode="fit"
          compactBelow={2000}
          compactLayout={compactLayout}
          label={{ ko: 'B workspace', en: 'B workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
    </Providers>,
  );
  try {
    const paneA = screen.getByRole('region', { name: 'Pane-A' });
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'b' });
    const dockB = paneB.querySelector('[data-dock-layout]')!;
    const sashB = paneB.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const start = widthOf(paneB);

    act(() => pointer('pointerdown', sashB, start, 0));
    act(() => pointer('pointermove', document, start + 60, 0));
    await paint();
    expect(dockB).toHaveAttribute('data-dock-resizing');
    expect(widthOf(paneB)).toBe(start + 60);

    // Selecting an equivalent preset in A keeps B's temporary 60/40 compact projection identical.
    act(() => within(paneA).getByRole('radio', { name: 'SplitAlt' }).click());
    expect(dockB).toHaveAttribute('data-dock-resizing');

    act(() => pointer('pointerup', document, start + 60, 0));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    act(() => window.dispatchEvent(new Event('pagehide')));

    expect(widthOf(paneB)).toBe(start + 60);
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as { preset: string; layout: { root: { sizes: number[] } } };
    expect(savedS.preset).toBe('splitAlt');
    expect(savedS.layout.root.sizes).toEqual([500000, 500000]);
  } finally {
    view.unmount();
    localStorage.removeItem(indexKey);
    restoreSize();
  }
});

it('C9: sibling reveal in another Stack row keeps B’s held drag alive when the saved row exceeds the viewport', async () => {
  const restoreSize = sizeScopedPanes();
  vi.stubGlobal('innerHeight', 650);
  const persistKey = 'c9-capped-sibling-reveal';
  const keys = workspaceStorageKeys('u1', 'home', persistKey, registry);
  const indexKey = `${keys.current}:scopes`;
  const panelsABC = allPanels.filter(p => p.id === 'a' || p.id === 'b' || p.id === 'c');
  const stackPresets = [
    { id: 'base', label: { ko: 'Base', en: 'Base' }, layout: column([50, 50], group(['a']), group(['b', 'c'], 'b')) },
  ];
  const savedStack = {
    version: 2 as const,
    preset: 'base',
    layout: {
      mode: 'stack' as const,
      rows: [
        { node: { type: 'group' as const, panels: ['a'], active: 'a' }, px: 310 },
        { node: { type: 'group' as const, panels: ['b', 'c'], active: 'b' }, px: 900 },
      ],
    },
  };
  writeRawScopeIndex(localStorage, keys, [['S', savedStack]]);
  const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  };
  const paint = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  const renderTree = (revealA: { panelId: string; seq: number } | null) => (
    <Providers>
      <section aria-label="Pane-A">
        <PanelWorkspace
          panels={panelsABC}
          presets={stackPresets}
          initialPreset="base"
          initialMode="stack"
          label={{ ko: 'A workspace', en: 'A workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
          revealRequest={revealA}
        />
      </section>
      <section aria-label="Pane-B">
        <PanelWorkspace
          panels={panelsABC}
          presets={stackPresets}
          initialPreset="base"
          initialMode="stack"
          label={{ ko: 'B workspace', en: 'B workspace' }}
          persistKey={persistKey}
          persistenceScope="S"
        />
      </section>
    </Providers>
  );

  const view = render(renderTree(null));
  try {
    const paneB = screen.getByRole('region', { name: 'Pane-B' });
    await within(paneB).findByRole('tab', { name: 'c' });
    const dockB = paneB.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSashes = () => Array.from(paneB.querySelectorAll<HTMLElement>('[data-dock-row-separator]'));
    await waitFor(() => {
      expect(rowSashes().map(el => el.getAttribute('aria-valuenow'))).toEqual(['310', '650']);
    });

    const firstRowSash = rowSashes()[0]!;
    act(() => pointer('pointerdown', firstRowSash, 100, 310));
    act(() => pointer('pointermove', document, 100, 370));
    await paint();
    expect(dockB).toHaveAttribute('data-dock-resizing');
    expect(rowSashes().map(el => el.getAttribute('aria-valuenow'))).toEqual(['370', '650']);

    view.rerender(renderTree({ panelId: 'c', seq: 1 }));
    expect(within(paneB).getByRole('tab', { name: 'c' })).toHaveAttribute('aria-selected', 'true');
    expect(dockB).toHaveAttribute('data-dock-resizing');
    expect(rowSashes().map(el => el.getAttribute('aria-valuenow'))).toEqual(['370', '650']);

    act(() => pointer('pointerup', document, 100, 370));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    act(() => window.dispatchEvent(new Event('pagehide')));

    expect(rowSashes().map(el => el.getAttribute('aria-valuenow'))).toEqual(['370', '650']);
    const saved = JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][];
    const savedS = JSON.parse(saved.find(([id]) => id === 'S')![1]) as {
      layout: { mode: string; rows: { px: number; node: { active?: string } }[] };
    };
    expect(savedS.layout.mode).toBe('stack');
    expect(savedS.layout.rows.map(item => item.px)).toEqual([370, 900]);
    expect(savedS.layout.rows[1]?.node.active).toBe('c');
  } finally {
    view.unmount();
    localStorage.removeItem(indexKey);
    vi.unstubAllGlobals();
    restoreSize();
  }
});
