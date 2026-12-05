import { cleanup, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { column, group, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { readWorkspacePreference, scopedWorkspaceStorage, workspaceStorageKeys, writeWorkspacePreference } from '../state/storage';
import type { WorkspaceState } from '../state/types';

const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: label('Overview'), icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const observer = installResizeObserver();
beforeEach(() => observer.resize(1200));
afterAll(() => observer.restore());
const props: PanelWorkspaceProps = {
  panels: [
    { id: 'a', title: label('A'), primary: true, render: () => <input aria-label="a" /> },
    { id: 'b', title: label('B'), render: () => <input aria-label="b" /> },
  ],
  presets: [
    { id: 'default', label: label('Declared default'), layout: group(['a', 'b']) },
    { id: 'saved', label: label('Stored preset'), layout: group(['b', 'a']) },
  ],
  initialPreset: 'default', initialMode: 'fit', persistKey: 'v2-only', label: label('Workspace'),
};
const oldRecord = JSON.stringify({ v: 1, preset: 'saved', layout: group(['b', 'a']) });
const oldPlatformKey = 'platform:workspace:v1:u1:home:v2-only';

function memory(entries: [string, string][] = []) {
  const values = new Map(entries);
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(oldPlatformKey);
  localStorage.removeItem(`${oldPlatformKey}:scopes`);
  localStorage.removeItem('platform:workspace:v2:u1:home:v2-only:scopes');
});

it.each(['fit', 'stack'] as const)('opens the declared %s default without reading v1 platform keys and writes nothing', async (initialMode) => {
  localStorage.setItem(oldPlatformKey, oldRecord);
  localStorage.setItem(`${oldPlatformKey}:scopes`, JSON.stringify([['saved-view', oldRecord]]));
  const read = vi.spyOn(Storage.prototype, 'getItem');
  const write = vi.spyOn(Storage.prototype, 'setItem');
  const mounted = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <PanelWorkspace {...props} initialMode={initialMode} persistenceScope="saved-view" presets={[
      { ...props.presets[0]!, layout: column([2, 1], group(['a']), group(['b'])) },
      props.presets[1]!,
    ]} />
  </PlatformProvider></I18nProvider>);

  await screen.findByRole('tab', { name: 'A' });
  expect(screen.getByRole('radio', { name: 'Declared default' })).toBeChecked();
  expect(mounted.container.querySelector('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', initialMode);
  if (initialMode === 'stack') expect(mounted.container.querySelectorAll('[data-dock-row-separator]')).toHaveLength(2);
  mounted.unmount();
  expect(read.mock.calls.filter(([key]) => key.startsWith('platform:workspace:'))).toEqual([
    ['platform:workspace:v2:u1:home:v2-only:scopes'], ['platform:workspace:v2:u1:home:v2-only'],
  ]);
  const workspaceWrites = write.mock.calls.filter(([key]) => key.startsWith('platform:workspace:'));
  expect(workspaceWrites).toEqual([]);
});

it('ignores the standalone bare key and opens without writing', async () => {
  const storage = memory([['standalone', oldRecord]]);
  const mounted = render(<I18nProvider><PanelWorkspace {...props} persistence={{ key: 'standalone', storage }} /></I18nProvider>);

  await screen.findByRole('tab', { name: 'A' });
  expect(screen.getByRole('radio', { name: 'Declared default' })).toBeChecked();
  mounted.unmount();
  expect(storage.getItem.mock.calls).toEqual([['standalone:v2']]);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('round-trips scoped and unscoped v2, consulting only v2 keys on the first scoped write', () => {
  const keys = workspaceStorageKeys('u1', 'home', 'v2-only');
  const storage = memory([[`${oldPlatformKey}:scopes`, JSON.stringify([['old', oldRecord]])]]);
  const base: WorkspaceState = { version: 2, preset: 'default', layout: { mode: 'fit', root: group(['a'], 'a') } };
  const scoped = scopedWorkspaceStorage('saved-view', storage);
  const saved = { ...base, preset: 'saved' };

  writeWorkspacePreference(keys, base, storage);
  writeWorkspacePreference(keys, saved, scoped);
  expect(readWorkspacePreference(keys, storage)).toEqual(base);
  expect(readWorkspacePreference(keys, scoped)).toEqual(saved);
  expect(readWorkspacePreference(keys, scopedWorkspaceStorage('old', storage))).toEqual(base);
  expect(storage.getItem.mock.calls.every(([key]) => key.startsWith('platform:workspace:v2:'))).toBe(true);
});
