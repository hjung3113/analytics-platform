import { StrictMode, Suspense, use } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { column, group, groupsOnScreen, installResizeObserver, row } from '../../dock/__tests__/harness';
import { captureLayout, type CapturedLayout, type LayoutHandover } from '../layoutHandover';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { workspaceStorageKeys } from '../state/storage';
import { readRawRecord, writeRawBaseRecord, writeRawScopeIndex } from '../state/__tests__/seedStorage';
import type { Command, WorkspaceState } from '../state/types';

/** `persistenceHandover` (#4680): a view just saved as new takes the arrangement at the save into its own scope, once. */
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
const recordOf = (scope: string) => readRawRecord(localStorage, keys, scope) as WorkspaceState | null;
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

/** Stands for `useWorkspacePanels`: `from` is a confirmed new save, and what it captured waits until the workspace has taken it. */
let captured: CapturedLayout | undefined;
let read: Parameters<LayoutHandover['attach']>[0] | null = null;
const attach: LayoutHandover['attach'] = next => { read = next; return () => { if (read === next) read = null; }; };
const onTaken = (value: CapturedLayout) => { if (value === captured) captured = undefined; };
const confirmSave = (from: string) => { captured = captureLayout(read, from); };
beforeEach(() => { captured = undefined; read = null; });

/** `away`: the workspace is not mounted. `wait`: something beside it suspends, so React throws the render away. */
type Frame = { scope?: string; from?: string; away?: boolean; wait?: Promise<void>; compact?: boolean };
function Wait({ promise }: { promise: Promise<void> }) { use(promise); return null; }
function Host({ scope, away, wait, compact }: Frame) {
  return away ? null : <>
    <PanelWorkspace panels={panels} presets={presets} initialPreset="base" initialMode="fit" label={label('Workspace')} persistKey="scope-from"
      {...(scope !== undefined && { persistenceScope: scope })} {...(compact && { compactPreset: 'edited' })} persistenceHandover={{ attach, captured, onTaken }} />
    {wait && <Wait promise={wait} />}
  </>;
}
async function mount(first: Frame, strict = false) {
  const view = (frame: Frame) => {
    const body = <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Suspense fallback="waiting"><Host {...frame} /></Suspense></PlatformProvider></I18nProvider>;
    return strict ? <StrictMode>{body}</StrictMode> : body;
  };
  if (first.from !== undefined) confirmSave(first.from);
  const mounted = render(view(first));
  await screen.findByRole('tab', { name: 'a' });
  return { go: (frame: Frame) => act(() => { if (frame.from !== undefined) confirmSave(frame.from); mounted.rerender(view(frame)); }) };
}

describe.each([false, true])('StrictMode %s', strict => {
  it('gives the arrangement once: coming back, the new scope has only what it stored', async () => {
    const { go } = await mount({ scope: 'A' }, strict);
    choose('Edited');
    go({ scope: 'new', from: 'A' });
    expect(captured).toBeUndefined();
    flush();
    localStorage.setItem(indexKey, '[]');
    writeRawScopeIndex(localStorage, keys, [['A', stored('fit', { type: 'preset', id: 'rows' })]]);
    go({ scope: 'new', away: true });
    go({ scope: 'new' });
    expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
    flush();
    expect(scopes()).toEqual(['A']);
  });

  it('a workspace away at the save opens with what was stored then, not with a later edit of the source', async () => {
    const { go } = await mount({ scope: 'A' }, strict);
    choose('Edited');
    go({ scope: 'A', away: true });
    const before = recordOf('A');
    go({ scope: 'new', from: 'A', away: true });
    writeRawScopeIndex(localStorage, keys, [['A', stored('fit', { type: 'preset', id: 'rows' })]]);
    go({ scope: 'new' });
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    flush();
    expect(recordOf('new')).toEqual(before);
    expect(captured).toBeUndefined();
  });

  it('a render React throws away does not use the arrangement up', async () => {
    const { go } = await mount({ scope: 'A' }, strict);
    choose('Edited');
    go({ scope: 'A', away: true });
    let done!: () => void;
    const wait = new Promise<void>(resolve => { done = resolve; });
    await act(async () => { go({ scope: 'new', from: 'A', wait }); });
    expect(screen.queryByRole('radio', { name: 'Edited' })).toBeNull();
    expect(captured).toBeDefined();
    await act(async () => { done(); await wait; });
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(captured).toBeUndefined();
  });

  it('keeps what is on screen, stores it for the new scope and leaves the old one', async () => {
    const { go } = await mount({ scope: 'A' }, strict);
    choose('Edited');
    const shown = groupsOnScreen();
    go({ scope: 'new', from: 'A' });
    expect(groupsOnScreen()).toEqual(shown);
    flush();
    const before = recordOf('A');
    expect(before?.preset).toBe('edited');
    expect(recordOf('new')).toEqual(before);
    choose('Rows');
    flush();
    expect([recordOf('A'), recordOf('new')?.preset]).toEqual([before, 'rows']);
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
  expect(recordOf('new')).toEqual(recordOf('A'));
  expect(recordOf('new')).toMatchObject({ preset: seed.preset });
});

it('a record the new scope already has wins', async () => {
  writeRawScopeIndex(localStorage, keys, [['new', stored('fit', { type: 'preset', id: 'rows' })]]);
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  go({ scope: 'new', from: 'A' });
  expect(screen.getByRole('radio', { name: 'Rows' })).toBeChecked();
  flush();
  expect([recordOf('A')?.preset, recordOf('new')?.preset]).toEqual(['edited', 'rows']);
});

it('an unscoped preference is no record of the new scope', async () => {
  writeRawBaseRecord(localStorage, keys, stored('fit', { type: 'preset', id: 'rows' }));
  const { go } = await mount({ scope: 'A' });
  choose('Edited');
  go({ scope: 'new', from: 'A' });
  expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
});

it('a change to the narrow arrangement stays on screen and in memory', async () => {
  observer.resize(500, 650);
  const { go } = await mount({ scope: 'A', compact: true });
  const tab = () => screen.getByRole('tab', { name: 'c' });
  expect(tab()).toHaveAttribute('aria-selected', 'false');
  fireEvent.keyDown(tab(), { key: 'Enter' });
  expect(tab()).toHaveAttribute('aria-selected', 'true');
  go({ scope: 'new', from: 'A', compact: true });
  expect(tab()).toHaveAttribute('aria-selected', 'true');
  flush();
  expect(scopes()).toEqual([]);
});

it('an edit made in the same update as the save goes along', async () => {
  const { go } = await mount({ scope: 'A' });
  act(() => { choose('Edited'); go({ scope: 'new', from: 'A' }); });
  expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
  flush();
  expect(recordOf('new')?.preset).toBe('edited');
});

it.each([['mounted', false], ['away', true]])('an unreadable record of the source is not handed over (workspace %s)', async (_name, away) => {
  writeRawBaseRecord(localStorage, keys, stored('fit', { type: 'preset', id: 'rows' }));
  localStorage.setItem(indexKey, JSON.stringify([['A', '{']]));
  const { go } = await mount({ scope: 'A' });
  expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
  if (away) go({ scope: 'A', away });
  go({ scope: 'new', from: 'A', away });
  go({ scope: 'new' });
  flush();
  expect(localStorage.getItem(indexKey)).toBe(JSON.stringify([['A', '{']]));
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
  expect(recordOf('new')).toEqual(recordOf('A'));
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
