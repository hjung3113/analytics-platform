import { Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelWorkspace } from '../PanelWorkspace';
import { writeRawBaseRecord, writeRawScopeIndex } from '../state/__tests__/seedStorage';
import { standaloneWorkspaceKeys, workspaceStorageKeys, type PanelWorkspaceStorage } from '../state/storage';
import { allPanels, fit, presets } from './test-support';
import { editedFit, sizeScopedPanes } from './scope-concurrent/test-support';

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

it('High 2a: a follower swapping off an adapter as its last holder flushes the pending edit once to the old adapter and leaves no timer', async () => {
  const restoreSize = sizeScopedPanes();
  const oldStorage = memoryStorage();
  const newStorage = memoryStorage();
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  const pane = (name: string, storage: PanelWorkspaceStorage) => (
    <section key={name} aria-label={name}>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: `${name} workspace`, en: `${name} workspace` }}
        persistKey="high-2a-follower-swap"
        persistence={{ key: 'high-2a-follower-swap', storage }}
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
    // Editor leaves while Follower remains on oldStorage (D5: still owed, not written yet).
    view.rerender(<I18nProvider>{pane('Follower', oldStorage)}</I18nProvider>);
    expect(oldStorage.setItem).not.toHaveBeenCalled();
    const oldPagehideAdded = add.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    // Follower swaps from oldStorage to newStorage as last holder.
    view.rerender(<I18nProvider>{pane('Follower', newStorage)}</I18nProvider>);
    expect(oldStorage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(oldStorage.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
    expect(newStorage.setItem).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    const removed = remove.mock.calls.filter(([t]) => t === 'pagehide').map(([, fn]) => fn);
    for (const fn of oldPagehideAdded) expect(removed).toContain(fn);
    act(() => vi.advanceTimersByTime(300));
    expect(oldStorage.setItem).toHaveBeenCalledTimes(1);
    expect(newStorage.setItem).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    restoreSize();
  }
});

it('High 2b: a follower recovering from refused storage as the last holder flushes once to recovered storage and leaves no timer', async () => {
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
    expect(setItem.mock.calls.filter(([k]) => k === keys.current)).toHaveLength(1);
    expect(JSON.parse(backing.getItem(keys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
    // Flush jsdom's 0ms StorageEvent broadcast timer; no 300ms workspace timer may remain.
    act(() => vi.advanceTimersByTime(0));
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
