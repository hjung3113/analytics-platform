import { act, renderHook } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import type { PaneScreen } from '@ap/kernel/host';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateInTree } from '../layout/dockTree';
import { moveSheet, type Sheet, type TabLayoutDoc } from '../layout/model';
import { readTabLayoutSession, reloadTabLayoutSession, resetTabLayoutSessionsForTests, useTabLayoutSession } from '../layout/session';
import { projectionOf, sheetOf, startTabs, withLink } from '../liveTabs';
import { changeLayouts, type LayoutAction, type LayoutAnswer, type LayoutUndo } from '../savedLayouts';
import type { TabsState } from '../tabMoves';
import { registry } from './test-support';

/**
 * Which fields of the stored Board each action owns (#4523). Another window changes one field between this window's read and its write: a field the action
 * does not own is stored as the other window left it.
 */
const KEY = 'platform:board:v2:u1';
const at = (menuId: string, v = '1'): PaneScreen => ({ menuId, params: {}, query: `?v=${v}` });
const sheet = (id: string, name: string, ...screens: PaneScreen[]): Sheet => sheetOf({ screens, share: 50 }, id, name);
const start = (): TabLayoutDoc => ({ v: 2, activeSheetId: 'x', sheets: [sheet('x', 'Daily', at('a'), at('b')), sheet('y', 'Trend', at('c')), sheet('z', 'Week', at('d'))] });
const isSheet = ({ id }: Sheet, wanted: string) => id === wanted;
const stored = () => JSON.parse(localStorage.getItem(KEY)!) as TabLayoutDoc;
const x = (board: TabLayoutDoc) => board.sheets.find(({ id }) => id === 'x');
const onX = (change: (sheet: Sheet) => Partial<Sheet>) => (board: TabLayoutDoc): TabLayoutDoc => ({ ...board, sheets: board.sheets.map(one => (isSheet(one, 'x') ? { ...one, ...change(one) } : one)) });
const firstPane = (change: Partial<Sheet['panes'][number]>) => onX(({ panes }) => ({ panes: panes.map((pane, i) => (i === 0 ? { ...pane, ...change } : pane)) }));

/** What another window does to each field, and how the field reads. */
const FIELDS = {
  'the order': [board => moveSheet(board, 'y', 2), board => board.sheets.map(({ id }) => id).filter(id => id === 'y' || id === 'z')],
  'other sheets': [board => ({ ...board, sheets: board.sheets.map(one => (isSheet(one, 'y') ? { ...one, name: 'Other' } : one)) }), board => board.sheets.find(({ id }) => id === 'y')],
  'the active sheet': [board => ({ ...board, activeSheetId: 'z' }), board => board.activeSheetId],
  'the name': [onX(() => ({ name: 'Theirs' })), board => x(board)?.name],
  'the screens': [firstPane({ screen: at('a', '9') }), board => x(board)?.panes.map(({ screen }) => screen)],
  'a previous screen': [firstPane({ previous: at('e') }), board => x(board)?.panes.map(({ previous }) => previous)],
  'the arrangement': [onX(({ tree }) => ({ tree: tree.type === 'branch' ? { ...tree, dir: 'column' } : tree })), board => x(board)?.tree],
  'the selected pane': [onX(({ panes }) => ({ selectedPaneId: panes[1].id })), board => x(board)?.selectedPaneId],
} satisfies Record<string, [(board: TabLayoutDoc) => TabLayoutDoc, (board: TabLayoutDoc) => unknown]>;
type Field = keyof typeof FIELDS;

type Outcome = 'kept' | 'own' | 'conflict' | 'changed';
const BOARD_ONLY = { 'the order': 'kept', 'other sheets': 'kept', 'the active sheet': 'kept' } as const;
const ALL = { ...BOARD_ONLY, 'the name': 'kept', 'the screens': 'kept', 'a previous screen': 'kept', 'the arrangement': 'kept', 'the selected pane': 'kept' } as const;
/** An undo puts a sheet back as it was only while the sheet is as the action left it; a click on a pane is no change of it. */
const UNDO = { ...ALL, 'the name': 'changed', 'the screens': 'changed', 'a previous screen': 'changed', 'the arrangement': 'changed' } as const;
type Name = 'save-as' | 'save' | 'rename' | 'delete' | 'undo save-as' | 'undo save' | 'undo delete' | 'move on the board';
/** `own`: the action's value is stored. `conflict`, `changed`: nothing is written, and the person is told. A field that is not named went with the sheet. */
const OWNS: Record<Name, Partial<Record<Field, Outcome>>> = {
  'save-as': ALL,
  save: { ...ALL, 'the screens': 'conflict', 'the arrangement': 'conflict' },
  rename: { ...ALL, 'the name': 'own' },
  delete: BOARD_ONLY,
  'undo save-as': ALL,
  'undo save': UNDO,
  'undo delete': BOARD_ONLY,
  'move on the board': { ...ALL, 'the order': 'own' },
};
const ACTIONS: Partial<Record<Name, LayoutAction>> = {
  'save-as': { do: 'save-as', name: 'Mine' }, save: { do: 'save' }, rename: { do: 'rename', id: 'x', name: 'Mine' }, delete: { do: 'delete', id: 'x' },
};

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { vi.restoreAllMocks(); resetTabLayoutSessionsForTests(); vi.unstubAllGlobals(); });

/** The tab shows `a` with another condition than its layout `x` has. */
function stateOf(board: TabLayoutDoc): TabsState {
  const shown = { tab: 't1', screens: [at('a', '2'), at('b')] };
  return { tabs: withLink(startTabs(null, shown), 't1', { sheet: 'x', seen: projectionOf(board.sheets[0]) }), shown, last: null };
}
const run = (state: TabsState, action: LayoutAction): LayoutAnswer => { let answer!: LayoutAnswer; act(() => { answer = changeLayouts({ userId: 'u1', prefix: 'Sheet', hasMenu: () => true, registry }, state, action); }); return answer; };
const refused = (attempt: () => unknown) => {
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
  attempt();
  blocked.mockRestore();
};

const CASES = (Object.keys(OWNS) as Name[]).flatMap(name => (Object.entries(OWNS[name]) as [Field, Outcome][]).flatMap(([field, outcome]) =>
  (['not heard of', 'taken in', 'taken in, then a refused try'] as const).map(heard => ({ name, field, outcome, heard }))));

it.each(CASES)('$name · another window changed $field ($heard) → $outcome', ({ name, field, outcome, heard }) => {
  localStorage.setItem(KEY, JSON.stringify(start()));
  // Held by this window from here on, with the selection it has on screen.
  const sessionHook = renderHook(() => useTabLayoutSession('u1', 'Sheet'));
  let state = stateOf(start());
  let step: LayoutUndo | null = null;
  if (name.startsWith('undo ')) {
    const first = run(state, ACTIONS[name.slice(5) as Name]!);
    expect(first.answer).toBe('saved');
    state = { ...state, tabs: first.list(state.tabs) };
    step = first.undo;
  }
  const [change, read] = FIELDS[field];
  const theirs = change(stored());
  expect(read(theirs)).not.toEqual(read(stored()));
  localStorage.setItem(KEY, JSON.stringify(theirs));
  if (heard !== 'not heard of') act(() => { reloadTabLayoutSession('u1', 'Sheet'); });
  const ask = () => {
    if (name !== 'move on the board') return run(state, step ? { do: 'undo', step } : ACTIONS[name]!).answer;
    act(() => { sessionHook.result.current.update(board => moveSheet(board, 'z', 0)); });
    return 'saved';
  };
  if (heard === 'taken in, then a refused try' && name !== 'move on the board') refused(ask);
  expect(ask()).toBe(outcome === 'kept' || outcome === 'own' ? 'saved' : outcome);
  if (outcome === 'own') expect(read(stored())).toEqual(name === 'rename' ? 'Mine' : ['z', 'y']);
  else if (name === 'save' && field === 'the screens') expect(stored()).toEqual(theirs);
  else expect(read(stored())).toEqual(read(theirs));
  if (outcome === 'conflict' || outcome === 'changed') expect(stored()).toEqual(theirs);
});

it('an undone delete goes back to its sheet where the board still is where the delete left it, here and in storage', () => {
  localStorage.setItem(KEY, JSON.stringify(start()));
  const state = stateOf(start());
  const { undo } = run(state, { do: 'delete', id: 'x' });
  expect(stored().activeSheetId).toBe('y');
  run(state, { do: 'undo', step: undo! });
  expect([stored().activeSheetId, readTabLayoutSession('u1', 'Sheet').doc.activeSheetId]).toEqual(['x', 'x']);
});

const write = (change: (board: TabLayoutDoc) => TabLayoutDoc) => { localStorage.setItem(KEY, JSON.stringify(change(stored()))); act(() => { reloadTabLayoutSession('u1', 'Sheet'); }); };
const hold = (board: TabLayoutDoc) => { localStorage.setItem(KEY, JSON.stringify(board)); return renderHook(() => useTabLayoutSession('u1', 'Sheet')); };
const active = (id: string) => (board: TabLayoutDoc): TabLayoutDoc => ({ ...board, activeSheetId: id });
const inOrder = (...ids: string[]): TabLayoutDoc => { const board = start(); return { ...board, activeSheetId: ids[0], sheets: ids.map(id => board.sheets.find(one => isSheet(one, id))!) }; };

it('a delete moves the stored selection to the neighbour of the sheet that was selected there, and the board here stays where it is', () => {
  hold(inOrder('z', 'x', 'y'));
  write(active('x'));
  run(stateOf(start()), { do: 'delete', id: 'x' });
  expect([stored().activeSheetId, readTabLayoutSession('u1', 'Sheet').doc.activeSheetId]).toEqual(['y', 'z']);
});

it('an undone delete leaves the sheet another window selected since, also the one this window shows', () => {
  hold(inOrder('x', 'y', 'z'));
  write(active('z'));
  const { undo } = run(stateOf(start()), { do: 'delete', id: 'x' });
  write(active('y'));
  run(stateOf(start()), { do: 'undo', step: undo! });
  expect([stored().activeSheetId, stored().sheets.map(({ id }) => id)]).toEqual(['y', ['x', 'y', 'z']]);
});

it('an undone delete brings back the pane that was selected in storage', () => {
  hold(start());
  write(FIELDS['the selected pane'][0]);
  const before = x(stored());
  const { undo } = run(stateOf(start()), { do: 'delete', id: 'x' });
  run(stateOf(start()), { do: 'undo', step: undo! });
  expect(x(stored())).toEqual(before);
});

const activatePane = (board: TabLayoutDoc, sheetId: string, index: number): TabLayoutDoc => ({
  ...board,
  sheets: board.sheets.map(s => {
    if (s.id !== sheetId) return s;
    const id = s.panes[index]!.id;
    return { ...s, selectedPaneId: id, tree: activateInTree(s.tree, id) };
  }),
});

it('a click on another tab of a board group is no change to an undone save, and stays', () => {
  const grouped = onX(({ panes }) => ({ tree: { type: 'group', panes: panes.map(({ id }) => id), active: panes[0].id } }))(start());
  hold(grouped);
  const { undo } = run(stateOf(grouped), { do: 'save' });
  write(board => activatePane(board, 'x', 1));
  expect(run(stateOf(grouped), { do: 'undo', step: undo! }).answer).toBe('saved');
  expect(x(stored())).toEqual(x(activatePane(grouped, 'x', 1)));
});

it('a click on the board is stored, also over what another window selected', () => {
  localStorage.setItem(KEY, JSON.stringify(start()));
  const sessionHook = renderHook(() => useTabLayoutSession('u1', 'Sheet'));
  localStorage.setItem(KEY, JSON.stringify({ ...start(), activeSheetId: 'z' }));
  act(() => { sessionHook.result.current.update(board => ({ ...board, activeSheetId: 'y' })); });
  expect(stored().activeSheetId).toBe('y');
});
