// #4493 A1: a role the menu turns on while the workspace is mounted opens where the declared tree names it. Every step goes
// through the menu's own button and the workspace's real radios, menus and buttons.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { workspace } from '../declaration/compile';
import { column, conditional, named, split, tabs, type WorkspaceRole } from '../declaration/schema';

const text = (ko: string) => ({ ko, en: ko });
const role = (id: string, extra: Partial<WorkspaceRole> = {}): WorkspaceRole => ({ title: text(id), render: () => <span>{id}</span>, ...extra });

const observer = installResizeObserver();
beforeEach(() => {
  vi.stubGlobal('innerHeight', 700);
  observer.resize(1200, 700);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The menu: one button turns its optional roles on and off. */
function Menu({ declare, start, storage }: { declare: (on: boolean) => PanelWorkspaceProps; start: boolean; storage: ReturnType<typeof memoryStorage> }) {
  const [on, setOn] = useState(start);
  return <I18nProvider>
    <button onClick={() => { setOn(!on); }}>toggle</button>
    <PanelWorkspace {...declare(on)} persistence={{ key: 'declared-arrivals', storage }} />
  </I18nProvider>;
}
const mount = (declare: (on: boolean) => PanelWorkspaceProps, start = false) =>
  render(<Menu declare={declare} start={start} storage={memoryStorage()} />);

const toggle = async (id: string, on: boolean) => {
  await userEvent.click(screen.getByRole('button', { name: 'toggle' }));
  if (on) await screen.findByRole('tab', { name: id });
  else await waitFor(() => { expect(screen.queryByRole('tab', { name: id })).toBeNull(); });
};
const share = (before: string, after: string, dir: '너비' | '높이' = '너비') =>
  Number(screen.getByRole('separator', { name: `${before} · ${after} 사이 ${dir}` }).getAttribute('aria-valuenow'));
async function choose(panelId: string, item: string) {
  await userEvent.click(screen.getAllByRole('button', { name: `${panelId} 동작` })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}
async function setMode(mode: 'fit' | 'stack') {
  await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: mode === 'fit' ? '화면 맞춤' : '아래로 쌓기' }));
  await waitFor(() => { expect(document.querySelector('[data-panel-workspace]')!.getAttribute('data-workspace-mode')).toBe(mode); });
}

const compared = (mode: 'fit' | 'stack') => (on: boolean) => workspace({
  key: 'compared', label: text('Compared'), primary: 'overview', mode,
  roles: { overview: role('overview'), detail: role('detail'), notes: role('notes'), compare: conditional(role('compare'), on) },
  layout: split([50, tabs('overview')], [30, tabs('detail', 'compare')], [20, tabs('notes')]),
});
const besideDetail = [['overview'], ['detail', 'compare'], ['notes']];

it.each(['fit', 'stack'] as const)('%s: opens compare beside detail on first open and when it is switched on while mounted', async (mode) => {
  mount(compared(mode), true);
  await screen.findByRole('tab', { name: 'compare' });
  expect(groupsOnScreen()).toEqual(besideDetail);
  cleanup();

  mount(compared(mode));
  await screen.findByRole('tab', { name: 'detail' });
  expect(groupsOnScreen()).toEqual([['overview'], ['detail'], ['notes']]);
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual(besideDetail);
  // An arrival the user did not ask to see leaves the front tab alone, as arrivals beside the primary do.
  expect(screen.getByRole('tab', { name: 'detail' })).toHaveAttribute('aria-selected', 'true');
});

it('follows the neighbour of the layout the mode radio chose', async () => {
  mount(on => workspace({
    key: 'named-neighbours', label: text('Named'), primary: 'overview', mode: 'fit',
    roles: { overview: role('overview'), detail: role('detail'), notes: role('notes'), compare: conditional(role('compare'), on) },
    layout: named({ fit: 'wide', stack: 'tall' }, {
      wide: { label: text('Wide'), tree: split([50, tabs('overview')], [30, tabs('detail', 'compare')], [20, tabs('notes')]) },
      tall: { label: text('Tall'), tree: column([40, tabs('overview')], [30, tabs('detail')], [30, tabs('notes', 'compare')]) },
    }),
  }));
  await screen.findByRole('tab', { name: 'detail' });
  await setMode('stack');
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual([['overview'], ['detail'], ['notes', 'compare']]);
  await toggle('compare', false);
  await setMode('fit');
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual(besideDetail);
});

it('follows a neighbour the user moved and moves nothing else', async () => {
  mount(compared('fit'));
  await screen.findByRole('tab', { name: 'detail' });
  await choose('detail', 'notes 묶음으로 옮기기');
  await waitFor(() => { expect(groupsOnScreen()).toEqual([['overview'], ['notes', 'detail']]); });
  const width = share('overview', 'notes');
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual([['overview'], ['notes', 'detail', 'compare']]);
  expect(share('overview', 'notes')).toBe(width);
});

it('joins the primary when the user hid every declared neighbour', async () => {
  mount(compared('fit'));
  await screen.findByRole('tab', { name: 'detail' });
  await choose('detail', '숨기기');
  await waitFor(() => { expect(groupsOnScreen()).toEqual([['overview'], ['notes']]); });
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual([['overview', 'compare'], ['notes']]);
});

it('returns compare beside detail after it was hidden, switched off and on, and after 기본 배치', async () => {
  mount(compared('fit'), true);
  await screen.findByRole('tab', { name: 'compare' });
  await userEvent.click(screen.getByRole('tab', { name: 'compare' }));
  await choose('compare', '숨기기');
  await waitFor(() => { expect(groupsOnScreen()).toEqual([['overview'], ['detail'], ['notes']]); });
  await userEvent.click(screen.getByRole('button', { name: 'toggle' }));
  await toggle('compare', true);
  expect(groupsOnScreen()).toEqual(besideDetail);
  await choose('detail', 'notes 묶음으로 옮기기');
  await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
  await waitFor(() => { expect(groupsOnScreen()).toEqual(besideDetail); });
});

/** A drill-shaped tree: an optional column nested beside the primary, over an optional last row. */
const drilled = (previous: boolean, trend: boolean) => workspace({
  key: 'drilled', label: text('Drilled'), primary: 'current', mode: 'fit',
  roles: {
    tree: role('tree'),
    previous: conditional(role('previous', { placement: { before: 'current', share: 34 } }), previous),
    current: role('current'),
    trend: conditional(role('trend', { placement: { below: 40 } }), trend),
  },
  layout: column([60, split([20, tabs('tree')], [80, split([34, tabs('previous')], [66, tabs('current')])])], [40, tabs('trend')]),
});

it('opens a nested tree at the authored widths while its inner role is absent', async () => {
  mount(() => drilled(false, false));
  await screen.findByRole('tab', { name: 'current' });
  expect(groupsOnScreen()).toEqual([['tree'], ['current']]);
  await waitFor(() => { expect(share('tree', 'current')).toBe(20); });
});

it('gives a declared column its share on every return and hands the width back when it leaves', async () => {
  mount(on => drilled(on, false));
  await screen.findByRole('tab', { name: 'current' });
  await waitFor(() => { expect(share('tree', 'current')).toBe(20); });
  for (let round = 0; round < 2; round++) {
    await toggle('previous', true);
    expect(groupsOnScreen()).toEqual([['tree'], ['previous'], ['current']]);
    // 34% of the 80 the primary held, leaving the hierarchy its 20.
    await waitFor(() => { expect(share('previous', 'current')).toBe(34); });
    await toggle('previous', false);
    await waitFor(() => { expect(share('tree', 'current')).toBe(20); });
  }
});

it('opens a declared last row at its share on every return', async () => {
  mount(on => drilled(true, on));
  await screen.findByRole('tab', { name: 'current' });
  for (let round = 0; round < 2; round++) {
    await toggle('trend', true);
    expect(groupsOnScreen()).toEqual([['tree'], ['previous'], ['current'], ['trend']]);
    const row = screen.getAllByRole('separator').find(item => item.getAttribute('aria-label')?.endsWith('사이 높이'));
    expect(row).toHaveAttribute('aria-valuenow', '60');
    await toggle('trend', false);
    expect(groupsOnScreen()).toEqual([['tree'], ['previous'], ['current']]);
  }
});

it('opens two panels sharing a tab row below in the same tab group while keeping the primary share', async () => {
  const shared = (bars: boolean, scatter: boolean) => workspace({
    key: 'shared-tab-row', label: text('Shared tab row'), primary: 'timeline', mode: 'fit',
    roles: {
      timeline: role('timeline'),
      bars: conditional(role('bars', { placement: { row: 'range', as: 'tabs', below: 45 } }), bars),
      scatter: conditional(role('scatter', { placement: { row: 'range', as: 'tabs', below: 45 } }), scatter),
    },
    layout: tabs('timeline'),
  });
  let setOpen: ((next: readonly [boolean, boolean]) => void) | undefined;
  const Harness = () => {
    const [open, set] = useState<readonly [boolean, boolean]>([false, false]);
    setOpen = set;
    return <I18nProvider><PanelWorkspace {...shared(open[0], open[1])} /></I18nProvider>;
  };
  render(<Harness />);
  await screen.findByRole('tab', { name: 'timeline' });
  expect(groupsOnScreen()).toEqual([['timeline']]);

  act(() => { setOpen?.([true, false]); });
  await screen.findByRole('tab', { name: 'bars' });
  expect(groupsOnScreen()).toEqual([['timeline'], ['bars']]);
  const oneRow = screen.getAllByRole('separator').filter(item => item.getAttribute('aria-label')?.endsWith('사이 높이'));
  expect(oneRow).toHaveLength(1);
  expect(oneRow[0]).toHaveAttribute('aria-valuenow', '55');

  act(() => { setOpen?.([true, true]); });
  await screen.findByRole('tab', { name: 'scatter' });
  expect(groupsOnScreen()).toEqual([['timeline'], ['bars', 'scatter']]);
  const sameRow = screen.getAllByRole('separator').filter(item => item.getAttribute('aria-label')?.endsWith('사이 높이'));
  expect(sameRow).toHaveLength(1);
  expect(sameRow[0]).toHaveAttribute('aria-valuenow', '55');
});
