import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { column, group, groupsOnScreen, installResizeObserver, row } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { workspaceStorageKeys } from '../state/storage';
import { readRawRecord, writeRawBaseRecord, writeRawScopeIndex } from '../state/__tests__/seedStorage';
import type { Command, WorkspaceState } from '../state/types';

/** `persistenceScopeFrom` (#4680): a view just saved as new takes the arrangement on screen into its own scope. */
const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: label('Overview'), icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const ids = ['a', 'b', 'c', 'd'];
const panels = ids.map(id => ({ id, title: label(id), primary: id === 'a', render: () => <input aria-label={id} /> }));
const presets: PanelWorkspaceProps['presets'] = [
  { id: 'base', label: label('Base'), layout: group(ids) },
  { id: 'edited', label: label('Edited'), layout: row([30, 70], group(['b', 'c']), group(['a', 'd'])) },
  { id: 'rows', label: label('Rows'), layout: column([50, 50], group(['a', 'b']), group(['c', 'd'])) },
];
const keys = workspaceStorageKeys('u1', 'home', 'scope-from');
const indexKey = `${keys.current}:scopes`;
function stored(mode: 'fit' | 'stack', ...commands: Command[]): WorkspaceState {
  const ctx = { spec: { panelIds: ids, primaryId: 'a', presets, initialPreset: 'base' }, viewport: { visible: 650, fitBaseline: 650, oneRow: 650 } };
  return commands.reduce((state, command) => applyCommand(state, command, ctx), initializedWorkspace(ctx, { mode }));
}
const read = (scope: string) => readRawRecord(localStorage, keys, scope) as WorkspaceState | null;
const scopes = () => (JSON.parse(localStorage.getItem(indexKey) ?? '[]') as [string, string][]).map(([id]) => id);
const flush = () => fireEvent(window, new Event('pagehide'));
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
  localStorage.clear();
  observer = installResizeObserver();
  observer.resize(1200, 650);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(650);
});
afterEach(() => { cleanup(); observer.restore(); vi.restoreAllMocks(); localStorage.clear(); });

type Frame = { scope?: string; from?: string };
async function mount(first: Frame, strict = false) {
  const view = ({ scope, from }: Frame) => {
    const body = <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <PanelWorkspace panels={panels} presets={presets} initialPreset="base" initialMode="fit" label={label('Workspace')} persistKey="scope-from"
        {...(scope !== undefined && { persistenceScope: scope })} {...(from !== undefined && { persistenceScopeFrom: from })} />
    </PlatformProvider></I18nProvider>;
    return strict ? <StrictMode>{body}</StrictMode> : body;
  };
  const mounted = render(view(first));
  await screen.findByRole('tab', { name: 'a' });
  return { go: (frame: Frame) => act(() => mounted.rerender(view(frame))) };
}

describe.each([false, true])('StrictMode %s', strict => {
  it('keeps what is on screen, stores it for the new scope and leaves the old one', async () => {
    const { go } = await mount({ scope: 'A' }, strict);
    choose('Edited');
    const shown = groupsOnScreen();
    go({ scope: 'new', from: 'A' });
    expect(groupsOnScreen()).toEqual(shown);
    flush();
    const before = read('A');
    expect(before?.preset).toBe('edited');
    expect(read('new')).toEqual(before);
    choose('Rows');
    flush();
    expect([read('A'), read('new')?.preset]).toEqual([before, 'rows']);
    go({ scope: 'A' });
    expect(groupsOnScreen()).toEqual(shown);
  });
});

it.each([
  ['row heights, a floating and a collapsed panel', () => stored('stack', { type: 'preset', id: 'rows' }, { type: 'resizeRow', index: 0, px: 900 },
    { type: 'collapse', panelId: 'd', edge: 'right' }, { type: 'float', panelId: 'b', box: { x: 20, y: 30, width: 400, height: 300 } })],
  ['tab order, the front tab and a hidden panel', () => stored('fit', { type: 'preset', id: 'edited' }, { type: 'activate', panelId: 'd' }, { type: 'hide', panelId: 'c' })],
])('takes %s along', async (_name, state) => {
  const seed = state();
  writeRawScopeIndex(localStorage, keys, [['A', seed]]);
  const { go } = await mount({ scope: 'A' });
  const shown = groupsOnScreen();
  go({ scope: 'new', from: 'A' });
  expect(groupsOnScreen()).toEqual(shown);
  flush();
  expect(read('new')).toEqual(read('A'));
  expect(read('new')).toMatchObject({ preset: seed.preset });
});

it('a record the new scope already has wins', async () => {
  writeRawScopeIndex(localStorage, keys, [['new', stored('fit', { type: 'preset', id: 'rows' })]]);
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  go({ scope: 'new', from: 'A' });
  expect(screen.getByRole('radio', { name: 'Rows' })).toBeChecked();
  flush();
  expect([read('A')?.preset, read('new')?.preset]).toEqual(['edited', 'rows']);
});

it('an unscoped preference is no record of the new scope', async () => {
  writeRawBaseRecord(localStorage, keys, stored('fit', { type: 'preset', id: 'rows' }));
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  go({ scope: 'new', from: 'A' });
  expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
});

it('an arrangement nobody touched is not stored', async () => {
  const { go } = await mount({ scope: 'A' });
  go({ scope: 'new', from: 'A' });
  flush();
  expect(scopes()).toEqual([]);
});

it.each([['no scope to come from', undefined], ['one that is not on screen', 'elsewhere']])('a scope change with %s opens the new scope as before', async (_name, from) => {
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  go({ scope: 'B', ...(from !== undefined && { from }) });
  expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
  flush();
  expect(scopes()).toEqual(['A']);
});

it('a workspace that mounts after the save opens the arrangement of the scope before it', async () => {
  writeRawScopeIndex(localStorage, keys, [['A', stored('fit', { type: 'preset', id: 'edited' })]]);
  await mount({ scope: 'new', from: 'A' });
  expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
  flush();
  expect(read('new')).toEqual(read('A'));
});

it('keeps the eight most recent scopes', async () => {
  const old = stored('fit', { type: 'preset', id: 'rows' });
  writeRawScopeIndex(localStorage, keys, ['A', 's1', 's2', 's3', 's4', 's5', 's6', 's7'].map(id => [id, old] as const));
  const { go } = await mount({ scope: 'A' });
  go({ scope: 'new', from: 'A' });
  flush();
  expect(scopes()).toEqual(['new', 'A', 's1', 's2', 's3', 's4', 's5', 's6']);
});

it('ends a maximised panel, as every scope change does', async () => {
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  const maximized = () => screen.queryByRole('button', { name: '원래 크기로' });
  fireEvent.click(screen.getByRole('button', { name: 'a 최대화' }));
  expect(maximized()).not.toBeNull();
  go({ scope: 'new', from: 'A' });
  expect(maximized()).toBeNull();
  expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
});
