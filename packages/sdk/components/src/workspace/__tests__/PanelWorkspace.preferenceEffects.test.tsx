import { Fragment } from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import type { LocalEdit } from '../state/scope';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../state/storage';
import { readWorkspaceRecord, type PaneEnv, type PaneView } from '../state/store';
import type { WorkspaceState } from '../state/types';
import { useWorkspacePreference } from '../useWorkspacePreference';
import { PanelWorkspace } from '../PanelWorkspace';
import { ScopeProviders, sizeScopedPanes } from './scope-concurrent/test-support';
import { allPanels, chooseEdited, indexKey, keys as scopedKeys, presets } from './test-support';

const keys = standaloneWorkspaceKeys('preference-effects');
const declaredIds = ['a', 'b', 'c'];
const original: WorkspaceState = {
  version: 2, preset: 'base', layout: { mode: 'fit', root: { type: 'group', panels: declaredIds, active: 'a' } },
};
const edited: WorkspaceState = {
  ...original, layout: { mode: 'fit', root: { type: 'group', panels: declaredIds, active: 'b' } },
};
const laterEdit: WorkspaceState = {
  ...original, layout: { mode: 'fit', root: { type: 'group', panels: declaredIds, active: 'c' } },
};
const initialOpening = { scope: null, opened: { state: original, hasStoredState: false, built: true, settled: false }, at: 0 };
const declaration = { identity: declaredIds.join(','), ids: declaredIds };
const noop = () => {};

function mount(storage: PanelWorkspaceStorage, persistenceKeys: typeof keys | null = keys) {
  return renderHook(({ target, stored, readOnly, edit }) => {
    const view: PaneView = {
      rev: 0,
      opening: initialOpening,
      state: stored,
      caps: null,
      edit,
      declaration,
      removedSeq: null,
    };
    const env: PaneEnv = {
      spec: { panelIds: declaredIds, primaryId: 'a', presets: [], initialPreset: 'base' },
      viewport: null,
      keys: persistenceKeys,
      writable: persistenceKeys !== null && !readOnly,
    };
    useWorkspacePreference({
      keys: persistenceKeys,
      storage: target,
      view,
      env,
      onView: noop,
    });
  }, { initialProps: { target: storage, stored: original, readOnly: false, edit: null as LocalEdit | null } });
}

it('suppresses workspace writes while preview is read-only', () => {
  vi.useFakeTimers();
  const storage = { getItem: () => null, setItem: vi.fn() };
  const view = mount(storage);
  try {
    view.rerender({ target: storage, stored: edited, edit: { consumed: false }, readOnly: true });
    act(() => vi.advanceTimersByTime(300));
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(storage.setItem).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it('does not schedule a persistence write without a storage key', () => {
  vi.useFakeTimers();
  const storage = { getItem: () => null, setItem: vi.fn() };
  try {
    const view = mount(storage, null);
    try {
      view.rerender({ target: storage, stored: edited, edit: { consumed: false }, readOnly: false });
      expect(vi.getTimerCount()).toBe(0);
      act(() => window.dispatchEvent(new Event('pagehide')));
      expect(storage.setItem).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  } finally {
    vi.useRealTimers();
  }
});

it('starts a new debounce after an edit is flushed on pagehide', () => {
  vi.useFakeTimers();
  const storage = { getItem: () => null, setItem: vi.fn() };
  const view = mount(storage);
  try {
    view.rerender({ target: storage, stored: edited, edit: { consumed: false }, readOnly: false });
    act(() => vi.advanceTimersByTime(100));
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(storage.setItem).toHaveBeenCalledTimes(1);

    // An edit back to the opening value is a new engine snapshot.
    view.rerender({ target: storage, stored: { ...original }, edit: { consumed: false }, readOnly: false });
    act(() => vi.advanceTimersByTime(299));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(storage.setItem).toHaveBeenLastCalledWith(keys.current, JSON.stringify(original));
    expect(storage.setItem).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it('debounces again when a second edit arrives before the first timer expires', () => {
  vi.useFakeTimers();
  const storage = { getItem: () => null, setItem: vi.fn() };
  const view = mount(storage);
  try {
    view.rerender({ target: storage, stored: edited, edit: { consumed: false }, readOnly: false });
    act(() => vi.advanceTimersByTime(100));
    view.rerender({ target: storage, stored: laterEdit, edit: { consumed: false }, readOnly: false });
    act(() => vi.advanceTimersByTime(299));
    expect(storage.setItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(storage.setItem.mock.calls).toEqual([[keys.current, JSON.stringify(laterEdit)]]);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it('holds refused writes on the replacement storage adapter and releases it on unmount', () => {
  const previous = { getItem: () => null, setItem: vi.fn() };
  const replacement = {
    getItem: () => null,
    setItem: vi.fn(() => { throw new Error('quota'); }),
  };
  const view = mount(previous);
  const edit = { consumed: false };
  try {
    view.rerender({ target: previous, stored: edited, edit, readOnly: false });
    view.rerender({ target: replacement, stored: edited, edit, readOnly: false });
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(previous.setItem).not.toHaveBeenCalled();
    // overlay-read: live owed read; the retargeted refused write is held in memory
    expect(readWorkspaceRecord(keys, replacement, null).input).toEqual(edited);
  } finally {
    view.unmount();
  }
  // overlay-read: reader contract; the refused write held in memory is dropped on unmount
  expect(readWorkspaceRecord(keys, replacement, null).input).toBeNull();
});

it('unregisters its pagehide listener on unmount', () => {
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  try {
    const view = mount({ getItem: () => null, setItem: vi.fn() });
    view.unmount();
    const listener = add.mock.calls.find(([name]) => name === 'pagehide')?.[1];
    expect(listener).toEqual(expect.any(Function));
    expect(remove).toHaveBeenCalledWith('pagehide', listener);
  } finally {
    remove.mockRestore();
    add.mockRestore();
  }
});

it('flushes an unscoped departure and gives the incoming scope a fresh debounce', async () => {
  const restoreSize = sizeScopedPanes();
  const workspace = (scope?: string) => <ScopeProviders>
    <PanelWorkspace panels={allPanels.slice(0, 2)} presets={presets} initialPreset="base" initialMode="fit"
      label={{ ko: 'Workspace', en: 'Workspace' }} persistKey="scope-interleaving" persistenceScope={scope} />
  </ScopeProviders>;
  const view = render(workspace());
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    chooseEdited();
    act(() => vi.advanceTimersByTime(100));
    expect(localStorage.getItem(scopedKeys.current)).toBeNull();

    view.rerender(workspace('A'));
    expect(JSON.parse(localStorage.getItem(scopedKeys.current) ?? 'null')).toMatchObject({ preset: 'edited' });
    expect(localStorage.getItem(indexKey)).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Base' }));
    act(() => vi.advanceTimersByTime(299));
    expect(localStorage.getItem(indexKey)).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(localStorage.getItem(indexKey)).not.toBeNull();
  } finally {
    view.unmount();
    vi.useRealTimers();
    vi.restoreAllMocks();
    restoreSize();
    localStorage.removeItem(scopedKeys.current);
    localStorage.removeItem(indexKey);
  }
});

it('does not attempt a refused pagehide write again after a same-edit rerender and the original deadline', () => {
  vi.useFakeTimers();
  const storage = { getItem: () => null, setItem: vi.fn(() => { throw new Error('quota'); }) };
  const view = mount(storage);
  const edit = { consumed: false };
  try {
    view.rerender({ target: storage, stored: edited, edit, readOnly: false });
    act(() => vi.advanceTimersByTime(100));
    act(() => window.dispatchEvent(new Event('pagehide')));
    view.rerender({ target: storage, stored: { ...edited }, edit, readOnly: false });
    act(() => vi.advanceTimersByTime(300));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

const standalone = (storage: PanelWorkspaceStorage) => <I18nProvider>
  <PanelWorkspace panels={allPanels.slice(0, 2)} presets={presets} initialPreset="base" initialMode="fit"
    label={{ ko: 'Workspace', en: 'Workspace' }} persistKey="preference-effects"
    persistence={{ key: 'preference-effects', storage }} />
</I18nProvider>;

it('opens a replacement workspace with the choice that the replaced one has not stored yet', async () => {
  const restoreSize = sizeScopedPanes();
  const stored = new Map<string, string>();
  const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: vi.fn((key: string, value: string) => { stored.set(key, value); }) };
  const view = render(<Fragment key="first">{standalone(storage)}</Fragment>);
  try {
    await screen.findByRole('tab', { name: 'a' });
    chooseEdited();
    expect(storage.setItem).not.toHaveBeenCalled();
    view.rerender(<Fragment key="second">{standalone(storage)}</Fragment>);
    await screen.findByRole('tab', { name: 'a' });
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    restoreSize();
    vi.restoreAllMocks();
  }
});

it('uses a standalone Web Storage adapter carrying its own scope metadata', async () => {
  const restoreSize = sizeScopedPanes();
  const saved = { ...original, layout: { mode: 'fit', root: { type: 'group', panels: ['a', 'b'], active: 'a' } } };
  const storage = { scope: 'adapter metadata', getItem: vi.fn<PanelWorkspaceStorage['getItem']>(() => JSON.stringify(saved)), setItem: vi.fn<PanelWorkspaceStorage['setItem']>() };
  const view = render(standalone(storage));
  try {
    await screen.findByRole('tab', { name: 'a' });
    chooseEdited();
    fireEvent(window, new Event('pagehide'));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(storage.setItem.mock.calls[0]?.[0]).toBe(keys.current);
    expect(storage.getItem.mock.calls).toEqual([[keys.current], [keys.current]]);
    expect(localStorage.getItem(keys.current)).toBeNull();
  } finally {
    view.unmount();
    restoreSize();
    vi.restoreAllMocks();
    localStorage.removeItem(keys.current);
  }
});

it.each([false, true])('delivers only a pending edit when standalone storage is replaced (already flushed=%s)', async flushed => {
  const restoreSize = sizeScopedPanes();
  const oldStorage = { getItem: () => null, setItem: vi.fn() };
  const replacement = { getItem: vi.fn(() => null), setItem: vi.fn<PanelWorkspaceStorage['setItem']>() };
  const view = render(standalone(oldStorage));
  try {
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    chooseEdited();
    if (flushed) fireEvent(window, new Event('pagehide'));
    view.rerender(standalone(replacement));
    act(() => vi.advanceTimersByTime(300));
    expect(oldStorage.setItem).toHaveBeenCalledTimes(flushed ? 1 : 0);
    expect(replacement.setItem).toHaveBeenCalledTimes(flushed ? 0 : 1);
    expect(replacement.getItem).toHaveBeenCalledTimes(flushed ? 0 : 1);
    if (!flushed) expect(JSON.parse(replacement.setItem.mock.calls[0]![1])).toMatchObject({ preset: 'edited' });
  } finally {
    view.unmount();
    restoreSize();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
