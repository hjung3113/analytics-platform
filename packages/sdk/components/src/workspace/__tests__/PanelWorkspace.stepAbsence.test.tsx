import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const key = 'test:step-absence';
const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]) => ({ type: 'group' as const, panels });
const panel = (id: string, name: string) => ({ id, title: title(name), render: () => <div>{name} body</div> });
const main = { ...panel('main', 'Main'), primary: true };
const table = panel('table', 'Table');
const distribution = panel('distribution', 'Distribution');
const answer = { ...panel('answer', 'Answer'), placement: { row: 'answers' } };

function setup() {
  const storage = memoryStorage();
  const panels = (a: boolean) => a ? [main, table, answer] : [main, distribution, table];
  const workspace = (a: boolean, props: Partial<PanelWorkspaceProps> = {}) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="step-absence" persistence={{ key, storage }}
      panels={panels(a)} awayPanels={a ? ['distribution'] : undefined}
      defaultLayoutRevision={a ? 'motion' : 'classic'} initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: a
        ? { type: 'branch', dir: 'column', sizes: [2, 1], children: [group('main', 'table'), group('answer')] }
        : group('main', 'distribution', 'table') }]}
      {...props} />
  </I18nProvider>;
  const flush = () => {
    fireEvent(window, new Event('pagehide'));
    const saved = storage.getItem(`${key}:v2`);
    return saved === null ? null : JSON.parse(saved) as WorkspaceState;
  };
  return { storage, workspace, flush };
}

async function chooseDistribution(item: string) {
  const tab = await screen.findByRole('tab', { name: 'Distribution' });
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}

async function stack() {
  await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));
}

const floating = () => document.querySelector('[data-dock-floating="distribution"]');

it.each([
  ['docked', false], ['hidden', false], ['floating', false],
  ['docked', true], ['hidden', true], ['floating', true],
  ['separate row', true],
] as const)('restores the %s distribution across A (reload in A: %s)', async (intent, reload) => {
  const { workspace, flush } = setup();
  const classic = render(workspace(false));
  await screen.findByRole('tab', { name: 'Distribution' });
  await stack();
  if (intent === 'hidden') await chooseDistribution('숨기기');
  if (intent === 'floating') await chooseDistribution('띄우기');
  if (intent === 'separate row') await chooseDistribution('아래 새 줄로 옮기기');
  const before = flush();
  expect(before?.layout.mode).toBe('stack');

  classic.rerender(workspace(true));
  await screen.findByRole('tab', { name: 'Answer' });
  if (reload) {
    flush();
    classic.unmount();
  }
  const a = reload ? render(workspace(true)) : classic;
  await screen.findByRole('tab', { name: 'Answer' });
  expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull();
  expect(floating()).toBeNull();
  expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: /^(Main|Table) 동작$/ }));
  expect(screen.queryByRole('menuitem', { name: /Distribution/ })).toBeNull();
  await userEvent.keyboard('{Escape}');

  a.rerender(workspace(false));
  if (intent === 'docked' || intent === 'separate row') {
    const groups = intent === 'docked' ? [['main', 'distribution', 'table']] : [['main', 'table'], ['distribution']];
    await waitFor(() => expect(groupsOnScreen()).toEqual(groups));
    expect(document.querySelector('[data-workspace-mode]')).toHaveAttribute('data-workspace-mode', 'stack');
  } else if (intent === 'hidden') {
    expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: '숨긴 패널 1' }));
    expect(screen.getByRole('menuitem', { name: 'Distribution 다시 보기' })).toBeVisible();
  } else {
    await waitFor(() => expect(floating()).toBeInTheDocument());
  }
  if (intent === 'hidden' || intent === 'floating') expect(flush()?.panels?.distribution).toEqual(before?.panels?.distribution);
});

it('restores a hidden panel across an ordinary step switch after saving the new step', async () => {
  const { workspace, flush } = setup();
  const ordinary = (panels: PanelWorkspaceProps['panels']) => workspace(false, {
    panels, defaultLayoutRevision: undefined,
    awayPanels: panels.includes(distribution) ? undefined : ['distribution'],
  });
  const view = render(ordinary([main, distribution, table]));
  await chooseDistribution('숨기기');
  view.rerender(ordinary([main, table]));
  await stack();
  flush();
  view.unmount();
  const returned = render(ordinary([main, table]));
  returned.rerender(ordinary([main, distribution, table]));
  expect(await screen.findByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
  expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull();
});

it('purges hidden intent when the already-absent panel is permanently removed', async () => {
  const { workspace, flush } = setup();
  const view = render(workspace(false));
  await chooseDistribution('숨기기');
  view.rerender(workspace(true));
  expect(flush()?.panels?.distribution?.place).toEqual({ at: 'hidden' });
  view.rerender(workspace(true, { removedPanels: { seq: 1, ids: ['distribution'] } }));
  expect(flush()?.panels?.distribution).toBeUndefined();
  view.rerender(workspace(false));
  expect(await screen.findByRole('tab', { name: 'Distribution' })).toBeInTheDocument();
});

it.each([
  [false, 'restore'], [true, 'restore'], [false, 'live'], [true, 'live'],
] as const)('keeps only declared or away hidden intents (away: %s, %s)', async (away, entry) => {
  const { storage, workspace, flush } = setup();
  const absent = Array.from({ length: 20 }, (_, index) => `absent-${index}`);
  const saved: WorkspaceState = {
    version: 2, preset: 'step', layout: { mode: 'fit', root: { ...group('main', 'answer'), active: 'main' } },
    panels: Object.fromEntries(['table', ...absent].map(id => [id, { place: { at: 'hidden' } }])),
  };
  storage.setItem(`${key}:v2`, JSON.stringify(saved));
  const withdrawn = workspace(true, { awayPanels: away ? absent : undefined });
  if (entry === 'live') {
    const view = render(workspace(true, {
      awayPanels: undefined,
      panels: [main, table, answer, ...absent.map(id => panel(id, id))],
    }));
    expect(screen.getByRole('button', { name: '숨긴 패널 21' })).toBeEnabled();
    view.rerender(withdrawn);
  } else {
    render(withdrawn);
  }
  await screen.findByRole('tab', { name: 'Answer' });
  expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
  await stack();
  expect(Object.keys(flush()?.panels ?? {})).toEqual(away ? ['table', ...absent] : ['table']);
});

it('drops retained intent when a still-absent ID leaves the away declaration', async () => {
  const { workspace, flush } = setup();
  const view = render(workspace(false));
  await chooseDistribution('숨기기');
  view.rerender(workspace(true));
  expect(flush()?.panels?.distribution?.place.at).toBe('hidden');
  view.rerender(workspace(true, { awayPanels: [] }));
  expect(flush()?.panels?.distribution).toBeUndefined();
  view.rerender(workspace(false));
  expect(await screen.findByRole('tab', { name: 'Distribution' })).toBeInTheDocument();
});

it('docks a reused slot that was hidden and then withdrawn without an away declaration', async () => {
  const { workspace } = setup();
  const item = panel('item-1', 'Item');
  const withItem = workspace(false, { panels: [main, item], presets: [{ id: 'step', label: title('Step'), layout: group('main', 'item-1') }] });
  const view = render(withItem);
  await userEvent.click(await screen.findByRole('tab', { name: 'Item' }));
  await userEvent.click(screen.getByRole('button', { name: 'Item 동작' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  view.rerender(workspace(false, { panels: [main] }));
  view.rerender(withItem);
  await waitFor(() => expect(groupsOnScreen()).toEqual([['main', 'item-1']]));
});

it.each([false, true])('restores the old tab index only for an away panel (away: %s)', async away => {
  const { workspace } = setup();
  const a = { ...panel('a', 'A'), primary: true };
  const x = panel('x', 'X');
  const b = panel('b', 'B');
  const presets = [{ id: 'step', label: title('Step'), layout: group('a', 'x', 'b') }];
  const view = render(workspace(false, { panels: [a, x, b], presets }));
  await screen.findByRole('tab', { name: 'X' });
  view.rerender(workspace(false, { panels: [a, b], presets, awayPanels: away ? ['x'] : undefined }));
  await waitFor(() => expect(groupsOnScreen()).toEqual([['a', 'b']]));
  view.rerender(workspace(false, { panels: [a, x, b], presets }));
  await waitFor(() => expect(groupsOnScreen()).toEqual(away ? [['a', 'x', 'b']] : [['a', 'b', 'x']]));
});

it('reopens a v2 A preference saved without a distribution entry', async () => {
  const { storage, workspace } = setup();
  const saved: WorkspaceState = {
    version: 2, preset: 'step', layout: { mode: 'fit', root: {
      type: 'branch', dir: 'row', sizes: [1, 1], children: [
        { ...group('main', 'table'), active: 'table' }, { ...group('answer'), active: 'answer' },
      ],
    } },
  };
  storage.setItem(`${key}:v2`, JSON.stringify(saved));
  render(workspace(true));
  await screen.findByRole('tab', { name: 'Answer' });
  expect(groupsOnScreen()).toEqual([['main', 'table'], ['answer']]);
  expect(screen.getByRole('tab', { name: 'Table' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
  expect(storage.getItem(`${key}:v2`)).toBe(JSON.stringify(saved));
});

it('shows a hidden panel as the main result, and hides it again where it is not', async () => {
  const { workspace, flush } = setup();
  const classic = render(workspace(false, { awayPanels: [] }));
  await screen.findByRole('tab', { name: 'Distribution' });
  await chooseDistribution('숨기기');
  await waitFor(() => { expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull(); });
  const hidden = flush()?.panels?.distribution;
  expect(hidden).toBeDefined();

  const asMain = { awayPanels: [], panels: [{ ...distribution, primary: true }, table, panel('main', 'Main')] };
  classic.rerender(workspace(false, asMain));
  await screen.findByRole('tab', { name: 'Distribution' });
  expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
  expect(flush()?.panels?.distribution).toEqual(hidden);

  classic.rerender(workspace(false, { awayPanels: [] }));
  await waitFor(() => { expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull(); });
  expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
});

it('keeps a panel hidden at the full step, and its place, across a visit to the other step with a reload', async () => {
  const { workspace, flush } = setup();
  const presets = [{ id: 'step', label: title('Step'), layout: { type: 'branch' as const, dir: 'row' as const, sizes: [2, 1], children: [group('main', 'table'), group('distribution', 'answer')] } }];
  const full = { panels: [main, distribution, table, answer], awayPanels: [], presets };
  const other = { panels: [main, table], awayPanels: ['distribution', 'answer'], presets };
  const first = render(workspace(false, full));
  await screen.findByRole('tab', { name: 'Distribution' });
  const before = groupsOnScreen();
  await chooseDistribution('숨기기');
  await waitFor(() => { expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull(); });
  // An empty list still says that the workspace has steps, so the place of the hidden panel is kept here already.
  expect(JSON.stringify(flush()?.wholeLayout)).toContain('"distribution"');

  first.rerender(workspace(false, other));
  await waitFor(() => { expect(screen.queryByRole('tab', { name: 'Answer' })).toBeNull(); });
  flush();
  cleanup();
  const again = render(workspace(false, other));
  await screen.findByRole('tab', { name: 'Table' });
  again.rerender(workspace(false, full));
  await screen.findByRole('tab', { name: 'Answer' });
  expect(screen.queryByRole('tab', { name: 'Distribution' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Distribution/ }));
  await screen.findByRole('tab', { name: 'Distribution' });
  expect(groupsOnScreen()).toEqual(before);
});
