import { Fragment } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../state/storage';
import { resetWorkspaceStoresForTests } from '../state/store';
import type { WorkspaceState } from '../state/types';
import { PanelWorkspace } from '../PanelWorkspace';
import { sizeScopedPanes } from './scope-concurrent/test-support';
import { allPanels, chooseEdited, presets } from './test-support';

const keys = standaloneWorkspaceKeys('preference-effects');
const original: WorkspaceState = {
  version: 2, preset: 'base', layout: { mode: 'fit', root: { type: 'group', panels: ['a', 'b'], active: 'a' } },
};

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
    resetWorkspaceStoresForTests();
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
    expect(storage.getItem.mock.calls).toEqual([[keys.current]]);
    expect(localStorage.getItem(keys.current)).toBeNull();
  } finally {
    view.unmount();
    resetWorkspaceStoresForTests();
    restoreSize();
    vi.restoreAllMocks();
    localStorage.removeItem(keys.current);
  }
});
