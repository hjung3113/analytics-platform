// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews } from '@ap/kernel/testing';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HwTimeRuns } from '../../../endpoints';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const view = (id: string) => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
  page: [...new URLSearchParams(step.slice(1))], chartOptions: {}, layout: null, panels: null,
});

function Views() {
  const { status, selected, select, saveAs } = useSavedViews();
  return <>
    <output data-testid="saved-view">{`${status}:${selected?.view.id}`}</output>
    <button onClick={() => void select('A')}>Open A</button>
    <button onClick={() => void select('B')}>Open B</button>
    <button onClick={() => void saveAs({ name: 'Copy', kind: 'menu-view' })}>Save as</button>
  </>;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const current = () => screen.getByTestId('saved-view').textContent;
const runs = () => screen.queryByRole('region', { name: '회차 원본' });
async function open(id: 'A' | 'B') {
  fireEvent.click(screen.getByRole('button', { name: `Open ${id}` }));
  await waitFor(() => expect(current()).toBe(`ready:${id}`));
  await settle();
}
async function openRunsInA() {
  await renderOverview(step, undefined, { savedViews: createFakeSavedViewStore([view('A'), view('B')]), children: <Views /> });
  await waitFor(() => expect(current()).toContain('ready'));
  await open('A');
  expect(runs()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '회차 원본 보기' }));
  expect(await screen.findByRole('region', { name: '회차 원본' })).toBeTruthy();
}

it('does not carry the Runs table into another saved view', async () => {
  await openRunsInA();
  await open('B');
  expect(runs()).toBeNull();
  expect(screen.queryByRole('region', { name: 'panel run-source' })).toBeNull();
});

it('keeps the Runs table open when the current view is saved', async () => {
  await openRunsInA();
  fireEvent.click(screen.getByRole('button', { name: 'Save as' }));
  await waitFor(() => expect(current()).not.toBe('ready:A'));
  await settle();
  expect(runs()).not.toBeNull();
});

it('closes the Runs table when the same saved view is opened again', async () => {
  await openRunsInA();
  await open('A');
  expect(runs()).toBeNull();
});

const back = async () => {
  await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 60)); });
  await settle();
};

// A step change resets the panel configuration without opening a view. The runs are a view of their Module, held by the address (#4381).
it('ends the Runs choice with a step up, and Back returns to it', async () => {
  await openRunsInA();
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  expect(runs()).toBeNull();
  await back();
  expect(runs()).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  fireEvent.click(within(screen.getByRole('tree')).getByText('PM1', { exact: true }));
  await settle();
  expect(runs()).toBeNull();
});

// What the raw table shows, by the tables that are open (#4493 P12). Deleting the table that shows Runs is left out: it is fault X2.
function Conditions() {
  const { setGlobal } = usePlatform();
  const { select, saveAs } = useSavedViews();
  const [copy, setCopy] = useState<string>();
  return <>
    <button onClick={() => setGlobal({ from: '2026-09-20T09:00:00' })}>Change period</button>
    <button onClick={() => setGlobal({ scopeId: 'FDRY', roomNames: ['PHOTO'] })}>Change Scope</button>
    <button onClick={() => void saveAs({ name: 'Copy', kind: 'menu-view' }).then(result => { if (result.ok) setCopy(result.value.view.id); })}>Save copy</button>
    <button disabled={!copy} onClick={() => copy && void select(copy)}>Open copy</button>
  </>;
}
async function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
}
async function addTable({ pin }: { pin: boolean }) {
  const picker = within(await openPanelPicker());
  if (!pin) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('option', { name: '원본 표' }));
  await settle();
}
const setUp = {
  none: async () => {},
  following: () => addTable({ pin: false }),
  pinned: () => addTable({ pin: true }),
  held: () => press('hold table'),
  both: async () => { await addTable({ pin: false }); await press('hold table'); },
};
async function openTables(tables: keyof typeof setUp) {
  await renderOverview(step, undefined, { savedViews: createFakeSavedViewStore([view('A'), view('B')]), children: <><Views /><Conditions /></> });
  await waitFor(() => expect(current()).toContain('ready'));
  await open('A');
  await setUp[tables]();
}
const showRuns = () => press('회차 원본 보기');
const showOwnRows = () => press('설비별 집계 보기');
/** Drills from the root to the Module step through the hierarchy. */
async function drillToModule() {
  for (const name of ['PM', 'Chuck', 'PM1']) {
    fireEvent.click(within(screen.getByRole('tree')).getAllByText(name, { exact: true })[0]!);
    await settle();
  }
}
/** Every raw table on screen with what it shows. */
const tables = () => Object.fromEntries(screen.queryAllByRole('region', { name: /^panel (table|run-source|saved-instance-table.*)$/ }).map(panel =>
  [panel.getAttribute('aria-label')!.slice('panel '.length), within(panel).queryByRole('region', { name: '회차 원본' }) ? 'runs' : 'own rows']));
const front = () => screen.getByRole('tab', { selected: true }).textContent;
const heldSlot = 'saved-instance-table-held';

it.each([
  { open: 'following', runs: { table: 'runs' }, own: { table: 'own rows' }, fronts: ['table', 'table'] },
  { open: 'both', runs: { table: 'runs', [heldSlot]: 'own rows' }, own: { table: 'own rows', [heldSlot]: 'own rows' }, fronts: ['table', 'table'] },
  { open: 'held', runs: { 'run-source': 'runs', table: 'own rows' }, own: { table: 'own rows' }, fronts: ['run-source', 'table'] },
  { open: 'none', runs: { 'run-source': 'runs' }, own: { 'run-source': 'own rows' }, fronts: ['run-source', 'run-source'] },
] as const)('shows Runs and goes back to own rows with these tables open: $open', async ({ open: arrangement, runs: withRuns, own, fronts }) => {
  await openTables(arrangement);
  await showRuns();
  expect([tables(), front()]).toEqual([withRuns, fronts[0]]);
  await showOwnRows();
  expect([tables(), front()]).toEqual([own, fronts[1]]);
});

it('goes back through own rows and Runs to the screen without a table', async () => {
  await openTables('none');
  await showRuns();
  await showOwnRows();
  await back();
  expect(tables()).toEqual({ 'run-source': 'runs' });
  await back();
  expect(tables()).toEqual({});
});

it('ends the Runs choice when its temporary table is deleted, so a table opened later shows its own rows', async () => {
  await openTables('none');
  await showRuns();
  await press('remove run-source');
  expect(tables()).toEqual({});
  await addTable({ pin: false });
  expect(tables()).toEqual({ table: 'own rows' });
});

it.each([
  { open: 'pinned', up: { table: 'own rows' }, down: { table: 'runs' } },
  // The drill closes an unpinned table; the runs then show in the temporary one.
  { open: 'following', up: {}, down: { 'run-source': 'runs' } },
  { open: 'held', up: { table: 'own rows' }, down: { 'run-source': 'runs', table: 'own rows' } },
] as const)('returns to the Runs with Back after a step up with these tables open: $open', async ({ open: arrangement, up, down }) => {
  await openTables(arrangement);
  await showRuns();
  await press('Motion: Chuck');
  expect(tables()).toEqual(up);
  await back();
  expect(tables()).toEqual(down);
});

it.each(['Change period', 'Change Scope'])('%s ends the Runs choice', async change => {
  await openTables('pinned');
  await showRuns();
  expect(tables()).toEqual({ table: 'runs' });
  await press(change);
  await drillToModule();
  expect((screen.getByRole('button', { name: '회차 원본 보기' }) as HTMLButtonElement).disabled).toBe(false);
  expect(tables()).toEqual({ table: 'own rows' });
});

it('does not save the Runs choice: the saved view opens its table with own rows', async () => {
  await openTables('following');
  await showRuns();
  await press('Save copy');
  expect(tables()).toEqual({ table: 'runs' });
  await open('B');
  expect(tables()).toEqual({});
  await press('Open copy');
  await waitFor(() => expect(current()).not.toBe('ready:B'));
  expect(tables()).toEqual({ table: 'own rows' });
});

it.each([
  { open: 'following', remove: 'remove table', left: {} },
  { open: 'pinned', remove: 'remove table', left: {} },
  { open: 'both', remove: 'remove table', left: { [heldSlot]: 'own rows' } },
] as const)('deleting the table that shows Runs opens nothing in its place, and a later table shows its own rows: $open', async ({ open: arrangement, remove, left }) => {
  await openTables(arrangement);
  await showRuns();
  await press(remove);
  expect(tables()).toEqual(left);
  await addTable({ pin: false });
  // Beside a held table the toolbar row says «이미 있음» and opens nothing.
  expect(tables()).toEqual(arrangement === 'both' ? left : { table: 'own rows' });
});

it('says «이미 있음» on the «원본 표» row beside a held table and opens no other', async () => {
  await openTables('held');
  const before = tables();
  const row = within(await openPanelPicker()).getByRole('option', { name: /원본 표/ });
  expect(row.textContent).toContain('이미 있음');
  fireEvent.click(row);
  await settle();
  expect(tables()).toEqual(before);
  expect(new URLSearchParams(location.search).getAll('pins')).toEqual([]);
});

it('treats a dragged range as a Brush range: no view stores it, and opening one with the same conditions keeps it', async () => {
  let views: ReturnType<typeof useSavedViews> | undefined;
  function Probe() { views = useSavedViews(); return null; }
  await renderOverview(step, request => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.runs') return response;
    const data = response.data as HwTimeRuns;
    return { ...response, data: { ...data, daily: [...data.daily, ...data.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
  }, { savedViews: createFakeSavedViewStore([view('A'), view('B')]), children: <><Views /><Probe /></>, realChart: 'hw-overview-runs-trend' });
  await waitFor(() => expect(current()).toContain('ready'));
  await open('A');
  const range = () => new URLSearchParams(location.search).get('trendRange');
  const handle = await screen.findByRole('slider', { name: '구간 끝' });
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  fireEvent.keyUp(handle, { key: 'ArrowLeft' });
  await settle();
  expect(range()).toBe('09-19/09-19');
  fireEvent.click(screen.getByRole('button', { name: 'Save as' }));
  await waitFor(() => expect(current()).not.toBe('ready:A'));
  await settle();
  const copy = views?.selected?.view;
  expect(copy?.name).toBe('Copy');
  expect(JSON.stringify(copy)).not.toMatch(/trendRange|09-19\/09-19/);
  await open('B');
  expect(range()).toBe('09-19/09-19');
  expect(screen.getByRole('region', { name: '분석 선택 요약' }).textContent).toContain('2026-09-19 ·');
});

it.each(['remove table', 'Motion: Chuck'])('opens no table after going back to own rows, then «%s»', async gesture => {
  await openTables('following');
  await showRuns();
  await showOwnRows();
  await press(gesture);
  expect(tables()).toEqual({});
  if (gesture !== 'remove table') fireEvent.click(within(screen.getByRole('tree')).getByText('PM1', { exact: true }));
  await settle();
  expect(tables()).toEqual({});
});

it.each([
  { open: 'following', change: 'hold table', moved: { table: 'runs', [heldSlot]: 'own rows' } },
  { open: 'none', change: 'add', moved: { table: 'runs' } },
] as const)('keeps one table showing Runs when another opens: $open', async ({ open: arrangement, change, moved }) => {
  await openTables(arrangement);
  await showRuns();
  await (change === 'add' ? addTable({ pin: false }) : press(change));
  expect(tables()).toEqual(moved);
});
