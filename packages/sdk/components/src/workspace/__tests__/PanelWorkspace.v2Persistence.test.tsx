import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, type GroupDef, type ModuleMenuEntry } from '@ap/kernel';
import * as kernel from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { column, group, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { workspaceStorageKeys } from '../state/storage';
import { holdWorkspace, readWorkspaceRecord, type PaneView } from '../state/store';
import { readBackedRecord } from '../state/__tests__/backedRecord';
import { writeRawBaseRecord } from '../state/__tests__/seedStorage';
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
const legacyPlatformKey = 'platform:workspace:v2:u1:home:v2-only';
const platformKey = 'platform:workspace:preference:v2:["u1","home","v2-only"]';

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
  localStorage.removeItem(`${legacyPlatformKey}:scopes`);
  localStorage.removeItem(`${platformKey}:scopes`);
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
    [`${platformKey}:scopes`], [`${legacyPlatformKey}:scopes`], [platformKey], [legacyPlatformKey],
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
  const saved = { ...base, preset: 'saved', arranged: true };
  const ctx = {
    viewport: null,
    spec: {
      panelIds: ['a'], primaryId: 'a', initialPreset: 'default', initialMode: 'fit' as const,
      presets: [{ id: 'default', layout: group(['a']) }, { id: 'saved', layout: group(['a']) }],
    },
  };

  writeRawBaseRecord(storage, keys, base);
  let latestView: PaneView | null = null;
  const handle = holdWorkspace(keys, storage, view => { latestView = view; });
  try {
    const initial: PaneView = {
      rev: 0,
      opening: { scope: 'saved-view', opened: { state: base, hasStoredState: true, built: false, settled: false }, at: 0 },
      state: base,
      caps: null,
      edit: null,
      declaration: { identity: 'a', ids: ['a'] },
      removedSeq: null,
    };
    handle.present(initial, { spec: ctx.spec, viewport: null, keys, writable: true });
    handle.dispatch([{ type: 'preset', id: 'saved' }], () => null);
    expect(latestView).toMatchObject({ state: saved });
  } finally {
    handle.release();
  }

    expect(readBackedRecord(storage, keys).input).toEqual(base);
    expect(readBackedRecord(storage, keys, 'saved-view').input).toEqual(saved);
    expect(readBackedRecord(storage, keys, 'old').input).toEqual(base);
  expect(storage.getItem.mock.calls.every(([key]) => key.startsWith('platform:workspace:') && !key.startsWith('platform:workspace:v1:'))).toBe(true);
});

it.each([false, true])('restores a colon menu only when its legacy owner is unique (overlap: %s)', async overlap => {
  const menuId = 'module:screen';
  const moduleGroup: GroupDef = { id: 'module:main', module: 'module', label: label('Module'), icon: House, space: spaceId('mars') };
  const primary: ModuleMenuEntry = {
    id: menuId, path: '/fixture', primary: true, label: label('Module'), description: label('Module'), icon: House,
    module: 'module', group: 'module:main', permission: 'module:view', features: testMenu().features,
    query: { mode: 'live' }, pageType: 'analysis', context: testMenu().context, requiresScope: false, pageKeys: [],
    moduleScreen: () => null,
  };
  const menus = [testMenu(), primary, ...(overlap ? [testMenu({ id: 'screen', primary: false, path: '/screen' })] : [])];
  const catalog = createRegistry({ spaces: registry.spaces, groups: [...registry.groups, moduleGroup], menus });
  const user = '00000000-0000-4000-8000-000000000001';
  const current = testSession(['platform:view', 'module:view'], { user: { id: user } });
  const key = `platform:workspace:v2:${user}:${menuId}:v2-only`;
  const saved = JSON.stringify({ version: 2, preset: 'saved', layout: { mode: 'fit', root: group(['b', 'a']) } });
  const storage = memory([[key, saved]]);
  vi.stubGlobal('localStorage', storage);
  window.history.replaceState(null, '', '/fixture');
  try {
    const view = render(<I18nProvider><PlatformProvider registry={catalog} adapter={testAdapter({ session: () => current })}>
      <PanelWorkspace {...props} />
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('tab', { name: 'A' });
    expect(screen.getByRole('radio', { name: overlap ? 'Declared default' : 'Stored preset' })).toBeChecked();
    view.unmount();
    if (!overlap) expect(storage.getItem).toHaveBeenCalledWith(key);
    expect(storage.getItem(key)).toBe(saved);
    expect(storage.setItem.mock.calls.filter(([name]) => name.startsWith('platform:workspace:'))).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  }
});

it.each([
  { retiredId: 'retired:alias', user: 'operator:retired:alias', isUnique: false },
  { retiredId: 'retired:alias:home', user: 'operator:retired:alias', isUnique: false },
  { retiredId: ':', user: '::', isUnique: false },
  { retiredId: 'unrelated', user: 'operator:retired:alias', isUnique: true },
])(
  'checks the registry roster for retired id $retiredId and user $user when a legacy record exists',
  ({ retiredId, user, isUnique }) => {
    const catalog = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: registry.menus,
      retiredMenus: [{ id: retiredId, successor: 'home' }],
    });
    const candidateLookup = vi.spyOn(catalog, 'successorOf');
    const keys = workspaceStorageKeys(user, 'home', 'main', catalog);
    const state: WorkspaceState = { version: 2, preset: 'saved', layout: { mode: 'fit', root: group(['a'], 'a') } };
    const base = `platform:workspace:v2:${user}:home:main`;
    const bytes = JSON.stringify(state);
    const index = JSON.stringify([['saved', bytes]]);
    const storage = memory([[base, bytes], [`${base}:scopes`, index]]);
    // overlay-read: reader contract: legacy base resolution on seeded storage
    expect(readWorkspaceRecord(keys, storage, null).input).toEqual(isUnique ? state : null);
    // overlay-read: reader contract: legacy scope index resolution on seeded storage
    expect(readWorkspaceRecord(keys, storage, 'saved').input).toEqual(isUnique ? state : null);
    expect(candidateLookup.mock.calls.length).toBe(0);
    expect(storage.getItem(base)).toBe(bytes);
    expect(storage.getItem(`${base}:scopes`)).toBe(index);
  },
);

it('remounts a live workspace when two identities had the same legacy key', async () => {
  const catalog = createRegistry({ spaces: [testSpace({ homeMenuId: 'module:screen' })], groups: registry.groups, menus: [
    testMenu({ id: 'module:screen', path: '/' }),
    testMenu({ id: 'screen', path: '/screen', primary: false }),
  ] });
  let identity = { id: 'operator', path: '/' };
  const usePlatformOptional = kernel.usePlatformOptional;
  vi.spyOn(kernel, 'usePlatformOptional').mockImplementation(() => {
    const platform = usePlatformOptional();
    return platform && {
      ...platform, route: catalog.matchRoute(identity.path),
      session: { ...platform.session, user: { ...platform.session.user, id: identity.id } },
    };
  });
  const tree = () => {
    return <I18nProvider><PlatformProvider registry={catalog} adapter={adapter}>
      <PanelWorkspace {...props} />
    </PlatformProvider></I18nProvider>;
  };
  window.history.replaceState(null, '', '/');
  const view = render(tree());
  try {
    await screen.findByRole('tab', { name: 'A' });
    fireEvent.click(screen.getByRole('radio', { name: 'Stored preset' }));
    const before = screen.getByRole('tab', { name: 'A' });
    fireEvent(window, new Event('pagehide'));
    identity = { id: 'operator:module', path: '/screen' };
    view.rerender(tree());
    expect(await screen.findByRole('tab', { name: 'A' })).not.toBe(before);
    expect(screen.getByRole('radio', { name: 'Declared default' })).toBeChecked();
  } finally {
    view.unmount();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  }
});

it('keeps the mounted in-memory store when storage is refused and registry identity changes or storage recovers', async () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  let blocked = true;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      if (blocked) throw new Error('denied');
      return originalLocalStorage?.get ? originalLocalStorage.get.call(window) : originalLocalStorage?.value;
    },
  });
  let currentRegistry = registry;
  const view = render(
    <I18nProvider><PlatformProvider registry={currentRegistry} adapter={adapter}>
      <PanelWorkspace {...props} />
    </PlatformProvider></I18nProvider>,
  );
  try {
    await screen.findByRole('tab', { name: 'A' });
    fireEvent.click(screen.getByRole('radio', { name: 'Stored preset' }));
    expect(screen.getByRole('radio', { name: 'Stored preset' })).toBeChecked();

    // New registry object with the same (user, menu, persistKey) key.
    currentRegistry = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: registry.menus,
    });
    blocked = false;
    view.rerender(
      <I18nProvider><PlatformProvider registry={currentRegistry} adapter={adapter}>
        <PanelWorkspace {...props} />
      </PlatformProvider></I18nProvider>,
    );
    expect(screen.getByRole('radio', { name: 'Stored preset' })).toBeChecked();
  } finally {
    view.unmount();
    if (originalLocalStorage) Object.defineProperty(window, 'localStorage', originalLocalStorage);
    localStorage.clear();
  }
});

it('never shows the earlier user arrangement after a user change or sign-out in the same page', async () => {
  let currentSession: ReturnType<typeof testSession> | null = testSession(['platform:view'], { user: { id: 'alice' } });
  const usePlatformOptional = kernel.usePlatformOptional;
  vi.spyOn(kernel, 'usePlatformOptional').mockImplementation(() => {
    const platform = usePlatformOptional();
    return platform && (currentSession ? { ...platform, session: currentSession } : { ...platform, session: undefined } as unknown as typeof platform);
  });
  const tree = () => (
    <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <PanelWorkspace {...props} />
    </PlatformProvider></I18nProvider>
  );
  const view = render(tree());
  try {
    await screen.findByRole('tab', { name: 'A' });
    fireEvent.click(screen.getByRole('radio', { name: 'Stored preset' }));
    expect(screen.getByRole('radio', { name: 'Stored preset' })).toBeChecked();

    // User change on the same page.
    currentSession = testSession(['platform:view'], { user: { id: 'bob' } });
    view.rerender(tree());
    expect(await screen.findByRole('radio', { name: 'Declared default' })).toBeChecked();

    // Sign-out on the same page.
    currentSession = null;
    view.rerender(tree());
    expect(await screen.findByRole('radio', { name: 'Declared default' })).toBeChecked();
  } finally {
    view.unmount();
    localStorage.clear();
  }
});
