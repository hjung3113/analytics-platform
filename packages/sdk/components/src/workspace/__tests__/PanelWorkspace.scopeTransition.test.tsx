import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { expect, it, vi } from 'vitest';
import { group, groupsOnScreen, installResizeObserver, row } from '../../dock/__tests__/harness';
import { seedWorkspacePreference } from './workspacePreferenceSeed';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';

const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: label('Overview'), icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const presets: PanelWorkspaceProps['presets'] = [
  { id: 'base', label: label('Base'), layout: group(['a', 'b']) },
  { id: 'saved', label: label('Saved'), layout: row([50, 50], group(['a']), group(['b'])) },
  { id: 'edited', label: label('Edited'), layout: row([30, 70], group(['b']), group(['a'])) },
];

it('flushes a pending scope edit before retrieving the layout of the scope it evicts', async () => {
  const observer = installResizeObserver();
  const storage = localStorage;
  const currentKey = 'platform:workspace:preference:v2:["u1","home","scope-transition"]';
  const currentIndex = `${currentKey}:scopes`;
  const spec = { panelIds: ['a', 'b'], primaryId: 'a', presets, initialPreset: 'base' };
  const destination = { key: 'scope-transition', platform: { user: 'u1', menu: 'home' }, storage };
  seedWorkspacePreference(spec, { mode: 'fit', commands: [{ type: 'preset', id: 'base' }] }, destination);
  for (const scope of ['A', 's7', 's6', 's5', 's4', 's3', 's2', 's1']) {
    seedWorkspacePreference(spec, { preset: 'saved', mode: 'fit' }, { ...destination, scope });
  }
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const panels = ['a', 'b'].map(id => ({ id, title: label(id), primary: id === 'a', render: () => <input aria-label={id} /> }));
  const view = (scope: string) => (
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <PanelWorkspace panels={panels} presets={presets} initialPreset="saved" initialMode="fit" label={label('Workspace')}
          persistKey="scope-transition" persistenceScope={scope} />
      </PlatformProvider>
    </I18nProvider>
  );

  try {
    const mounted = render(view('B'));
    const panel = await screen.findByRole('textbox', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(screen.getByRole('radio', { name: 'Edited' }));
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    const scopeIds = () => JSON.parse(storage.getItem(currentIndex) ?? '[]').map(([id]: [string]) => id);
    expect(scopeIds()).not.toContain('B');

    mounted.rerender(view('A'));

    expect(scopeIds()).toEqual(['B', 's1', 's2', 's3', 's4', 's5', 's6', 's7']);
    expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
    expect(groupsOnScreen()).toEqual([['a', 'b']]);
    expect(screen.getByRole('textbox', { name: 'a' })).toBe(panel);

    fireEvent(window, new Event('pagehide'));
    expect(scopeIds()[0]).toBe('B');

    mounted.rerender(view('B'));
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Saved' }));
    fireEvent(window, new Event('pagehide'));
    const [[id, saved]] = JSON.parse(storage.getItem(currentIndex)!);
    expect(id).toBe('B');
    expect(JSON.parse(saved).preset).toBe('saved');
  } finally {
    cleanup();
    for (const key of [currentKey, currentIndex]) storage.removeItem(key);
    vi.useRealTimers();
    observer.restore();
  }
});
