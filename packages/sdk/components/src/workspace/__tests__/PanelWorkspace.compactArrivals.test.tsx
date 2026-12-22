// #4493 A1: below `compactBelow` the user's edit belongs to the declared arrangement. Panels that come and go alone do not change that
// arrangement; another order, direction or weight does. Every step goes through the menu's own buttons and the workspace's real menus.
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activeTabs, groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { useWorkspaceCommands, WorkspaceCommandsHost, type WorkspaceCommand } from '../../dock/WorkspaceCommandsHost';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import { useWorkspacePanelRemove } from '../panelContext';
import { workspace } from '../declaration/compile';
import { column, conditional, split, tabs } from '../declaration/schema';

const text = (ko: string) => ({ ko, en: ko });
const role = (id: string) => ({ title: text(id), render: () => <span>{id}</span> });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const branch = (dir: 'row' | 'column', ...parts: [number, PanelWorkspaceLayout][]): PanelWorkspaceLayout =>
  ({ type: 'branch', dir, sizes: parts.map(([weight]) => weight), children: parts.map(([, child]) => child) });

const observer = installResizeObserver();
beforeEach(() => {
  vi.stubGlobal('innerHeight', 700);
  observer.resize(1200, 700);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The menu: one button per step it can take. Mounted wide, then narrowed. */
async function mountCompact(steps: Record<string, PanelWorkspaceProps>, start: string, host = (children: ReactNode) => children) {
  const storage = memoryStorage();
  function Menu() {
    const [step, setStep] = useState(start);
    return <I18nProvider>
      {Object.keys(steps).map(id => <button key={id} onClick={() => { setStep(id); }}>{`step ${id}`}</button>)}
      {host(<PanelWorkspace {...steps[step]!} persistence={{ key: 'compact-arrivals', storage }} />)}
    </I18nProvider>;
  }
  render(<Menu />);
  await screen.findByRole('tab', { name: 'detail' });
  act(() => { observer.resize(700, 700); });
}
const go = (step: string) => userEvent.click(screen.getByRole('button', { name: `step ${step}` }));
const shows = (...groups: string[][]) => waitFor(() => { expect(groupsOnScreen()).toEqual(groups); });
async function moveDetailToNotes() {
  await userEvent.click(screen.getAllByRole('button', { name: 'detail 동작' })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: 'notes 묶음으로 옮기기' }));
}

const tree = split([50, tabs('overview')], [30, tabs('detail', 'compare')], [20, tabs('notes')]);
const declared = (on: boolean) => workspace({
  key: 'compact', label: text('Compact'), primary: 'overview',
  roles: { overview: role('overview'), detail: role('detail'), notes: role('notes'), compare: conditional(role('compare'), on) },
  layout: tree, compact: { below: 900, layout: tree },
});

/** A menu without `workspace()`: it builds both layouts from the panels it has open. */
const raw = (ids: string[], compactLayout: PanelWorkspaceLayout): PanelWorkspaceProps => ({
  persistKey: 'compact', label: text('Compact'), initialPreset: 'base',
  panels: ids.map(id => ({ id, ...role(id), ...(id === 'overview' && { primary: true }), ...(id.startsWith('compare') && { placement: 'preset' as const }) })),
  presets: [{ id: 'base', label: text('Base'), layout: group(...ids) }],
  compactLayout,
});
const beside = (...extras: string[]) => branch('row', [50, group('overview')], [30, group('detail', ...extras)], [20, group('notes')]);
const three = ['overview', 'detail', 'notes'];

it.each([
  ['workspace()', { off: declared(false), on: declared(true) }],
  ['a raw compactLayout', { off: raw(three, beside()), on: raw([...three, 'compare'], beside('compare')) }],
])('%s: a panel that arrives joins the edited compact arrangement and leaves it as it was', async (_, steps) => {
  await mountCompact(steps, 'off');
  await shows(['overview'], ['detail'], ['notes']);
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await go('on');
  await shows(['overview'], ['notes', 'detail', 'compare']);
  await go('off');
  await shows(['overview'], ['notes', 'detail']);
});

const pair = (...extras: string[]) => branch('row', [50, group('overview', 'notes')], [50, group('detail', ...extras)]);
const inPreset = (ids: string[], layout: PanelWorkspaceLayout): PanelWorkspaceProps => {
  const { compactLayout: _, ...props } = raw(ids, layout);
  return { ...props, compactPreset: 'narrow', presets: [...props.presets, { id: 'narrow', label: text('Narrow'), layout }] };
};

// `extra` declares no `placement`: the compact arrangement alone names its place.
it.each([
  ['compactLayout', raw],
  ['compactPreset', inPreset],
])('%s: a panel without placement opens where the edited compact arrangement names it', async (_, menu) => {
  await mountCompact({ off: menu(three, pair()), on: menu([...three, 'extra'], pair('extra')) }, 'off');
  await shows(['overview', 'notes'], ['detail']);
  await userEvent.click(screen.getByRole('tab', { name: 'notes' }));
  await waitFor(() => { expect(activeTabs()).toEqual(['notes', 'detail']); });
  await go('on');
  await shows(['overview', 'notes'], ['detail', 'extra']);
  expect(activeTabs()).toEqual(['notes', 'detail']);
});

it.each([
  ['compactLayout', raw],
  ['compactPreset', inPreset],
])('%s: a panel without placement follows the declared neighbour the user moved', async (_, menu) => {
  await mountCompact({ off: menu(three, beside()), on: menu([...three, 'extra'], beside('extra')) }, 'off');
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await go('on');
  await shows(['overview'], ['notes', 'detail', 'extra']);
});

it('keeps the edit when the arrival turns a lone child back into a branch', async () => {
  const nested = split([40, tabs('overview')], [40, column([70, tabs('detail')], [30, tabs('compare')])], [20, tabs('notes')]);
  const declare = (on: boolean) => workspace({
    key: 'nested', label: text('Nested'), primary: 'overview',
    roles: { overview: role('overview'), detail: role('detail'), notes: role('notes'), compare: conditional({ ...role('compare'), placement: 'below' }, on) },
    layout: nested, compact: { below: 900, layout: nested },
  });
  // Written out by hand, so the comparison is held to the rule itself and not to whatever the compiler does.
  const written = (middle: PanelWorkspaceLayout) => branch('row', [40, group('overview')], [40, middle], [20, group('notes')]);
  await mountCompact({
    off: { ...declare(false), compactLayout: written(group('detail')) },
    on: { ...declare(true), compactLayout: written(branch('column', [70, group('detail')], [30, group('compare')])) },
  }, 'off');
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await go('on');
  await shows(['overview'], ['notes', 'detail'], ['compare']);
  await go('off');
  await shows(['overview'], ['notes', 'detail']);
});

it.each([
  ['order', branch('row', [50, group('overview')], [30, group('notes')], [20, group('detail')]), [['overview'], ['notes'], ['detail']]],
  ['direction', branch('column', [50, group('overview')], [30, group('detail')], [20, group('notes')]), [['overview'], ['detail'], ['notes']]],
  ['weights', branch('row', [40, group('overview')], [40, group('detail')], [20, group('notes')]), [['overview'], ['detail'], ['notes']]],
  ['groups', branch('row', [50, group('overview', 'detail')], [50, group('notes')]), [['overview', 'detail'], ['notes']]],
])('drops the edit when the menu declares another %s for the same panels', async (_, other, groups) => {
  await mountCompact({ before: raw(three, beside()), after: raw(three, other) }, 'before');
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await go('after');
  await shows(...groups);
});

it('drops the edit when the menu switches to another compact preset, even one with the same tree', async () => {
  const both = (compactPreset: string): PanelWorkspaceProps => {
    const { compactLayout: _, ...props } = raw(three, beside());
    return { ...props, compactPreset, presets: ['base', 'other'].map(id => ({ id, label: text(id), layout: beside() })) };
  };
  await mountCompact({ before: both('base'), after: both('other') }, 'before');
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await go('after');
  await shows(['overview'], ['detail'], ['notes']);
});

it('compares with the arrangement of the last arrival, not of the edit', async () => {
  const one = [...three, 'compare'];
  const two = [...one, 'compare-2'];
  await mountCompact({
    none: raw(three, beside()), one: raw(one, beside('compare')), two: raw(two, beside('compare', 'compare-2')),
    rearranged: raw(two, branch('row', [50, group('overview', 'compare')], [30, group('detail', 'compare-2')], [20, group('notes')])),
  }, 'none');
  await moveDetailToNotes();
  await go('one');
  await shows(['overview'], ['notes', 'detail', 'compare']);
  await go('two');
  await shows(['overview'], ['notes', 'detail', 'compare', 'compare-2']);
  // Only panels that arrived after the edit changed places, so the arrangement of the edit itself cannot tell.
  await go('rearranged');
  await shows(['overview', 'compare'], ['detail', 'compare-2'], ['notes']);
});

it('applies a command given together with the arrival to the edit', async () => {
  await mountCompact({ off: declared(false), on: declared(true) }, 'off');
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await userEvent.click(screen.getAllByRole('button', { name: 'detail 동작' })[0]!);
  const hide = await screen.findByRole('menuitem', { name: '숨기기' });
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'step on', hidden: true }));
    fireEvent.click(hide);
  });
  // Without the edit, notes and detail would be apart again and compare would stand where detail was declared.
  await shows(['overview', 'compare'], ['notes']);
});

it('keeps the edit and the arrival when a command comes from the commit that opens the panel', async () => {
  let commands: readonly WorkspaceCommand[] = [];
  function Reader() { commands = useWorkspaceCommands(); return null; }
  function Overview({ on }: { on: boolean }) {
    // A panel body's layout effect runs before the workspace's own, which still hold the closed arrangement.
    useLayoutEffect(() => { if (on) commands.find(command => command.id === 'show:notes')!.run(); }, [on]);
    return null;
  }
  const declare = (on: boolean) => {
    const props = declared(on);
    return { ...props, panels: props.panels.map(panel => panel.id === 'overview' ? { ...panel, render: () => <Overview on={on} /> } : panel) };
  };
  await mountCompact({ off: declare(false), on: declare(true) }, 'off', children => <WorkspaceCommandsHost><Reader />{children}</WorkspaceCommandsHost>);
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail']);
  await userEvent.click(screen.getByRole('tab', { name: 'notes' }));
  await userEvent.click(screen.getAllByRole('button', { name: 'notes 동작' })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await shows(['overview'], ['detail']);
  await go('on');
  await waitFor(() => { expect(groupsOnScreen().map(ids => [...ids].sort())).toEqual([['overview'], ['compare', 'detail', 'notes']]); });
});

it('keeps the edit when a panel removes itself in the commit that opens another', async () => {
  const layoutOf = (...ids: string[]) => ids.includes('extra')
    ? branch('row', [40, group('overview')], [20, group('detail', ...ids.filter(id => id === 'compare'))], [20, group('notes')], [20, group('extra')])
    : branch('row', [40, group('overview')], [20, group('detail', ...ids.filter(id => id === 'compare'))], [20, group('notes')]);
  function Extra({ on, gone }: { on: boolean; gone: () => void }) {
    const { remove } = useWorkspacePanelRemove();
    useLayoutEffect(() => { if (on) remove(gone); }, [on, remove, gone]);
    return null;
  }
  function Menu() {
    const [ids, setIds] = useState([...three, 'extra']);
    const [gone] = useState(() => () => { setIds(current => current.filter(id => id !== 'extra')); });
    const props = raw(ids, layoutOf(...ids));
    return <I18nProvider>
      <button onClick={() => { setIds([...three, 'extra', 'compare']); }}>open</button>
      <PanelWorkspace {...props} panels={props.panels.map(panel => panel.id === 'extra'
        ? { ...panel, render: () => <Extra on={ids.includes('compare')} gone={gone} /> } : panel)} />
    </I18nProvider>;
  }
  render(<Menu />);
  await screen.findByRole('tab', { name: 'detail' });
  act(() => { observer.resize(700, 700); });
  await moveDetailToNotes();
  await shows(['overview'], ['notes', 'detail'], ['extra']);
  await userEvent.click(screen.getByRole('button', { name: 'open' }));
  await shows(['overview'], ['notes', 'detail', 'compare']);
});

it('keeps the edit when a panel is deleted from its menu', async () => {
  function Menu() {
    const [on, setOn] = useState(true);
    const props = workspace({
      key: 'compact', label: text('Compact'), primary: 'overview',
      roles: { overview: role('overview'), detail: role('detail'), notes: role('notes'), compare: conditional({ ...role('compare'), onRemove: () => { setOn(false); } }, on) },
      layout: tree, compact: { below: 900, layout: tree },
    });
    return <I18nProvider><PanelWorkspace {...props} /></I18nProvider>;
  }
  render(<Menu />);
  await screen.findByRole('tab', { name: 'detail' });
  act(() => { observer.resize(700, 700); });
  await moveDetailToNotes();
  await shows(['overview'], ['compare'], ['notes', 'detail']);
  await userEvent.click(screen.getAllByRole('button', { name: 'compare 동작' })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));
  await shows(['overview'], ['notes', 'detail']);
});
