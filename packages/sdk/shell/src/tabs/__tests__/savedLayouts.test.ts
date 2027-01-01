import { act, renderHook } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import type { PaneScreen } from '@ap/kernel/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshTabLayoutDoc, moveSheet, renameSheet, setTree, type LayoutNode, type Sheet, type TabLayoutDoc } from '../layout/model';
import { readTabLayoutSession, resetTabLayoutSessionsForTests, useTabLayoutSession } from '../layout/session';
import { closeTab, linkOf, MAX_CLOSED, onTabs, projectionOf, screensOf, shareOf, sheetFromLayout, showTab, startTabs, withLink, withShare, type LiveTabs, type ShownTab } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests, useLiveTabs } from '../liveTabsSession';
import { changeLayouts, layoutList, layoutOfTab, unusedName, type LayoutAction, type LayoutAnswer } from '../savedLayouts';
import { landMove, planMove, type MenuFacts, type TabAction, type TabsState } from '../tabMoves';
import { registry } from './test-support';
import { OPENING, RENAMING, SAVING, UNDOING, type Given } from './layoutTable';

const PERSON = { userId: 'u1', prefix: 'Sheet', registry };
const KEY = 'platform:board:v2:u1';
const hasMenu = ({ menuId }: PaneScreen) => menuId !== 'lost';
const facts: MenuFacts = { startMenuId: 'start', rowOf: () => undefined, addressOf: screen => (hasMenu(screen) ? `/${screen.menuId}${screen.query}` : null), canMount: hasMenu };

const screenOf = (text: string): PaneScreen => { const [menuId, v] = text.split('.'); return { menuId, params: {}, query: v ? `?v=${v}` : '' }; };
const textOf = ({ menuId, query }: PaneScreen) => menuId + query.replace('?v=', '.');
const sheetId = (text: string) => text.split(' ')[0];

function sheetFrom(text: string): Sheet {
  const [id, name, shape] = text.split(' ');
  const [body, share = '50'] = shape.split('@');
  const kind = /[/&]/.exec(body)?.[0] ?? '+';
  const panes = body.split(kind).map((one, i) => ({ id: `p${i}`, screen: one === '_' ? null : screenOf(one), previous: null }));
  const groups = panes.map((pane): LayoutNode => ({ type: 'group', panes: [pane.id], active: pane.id }));
  const row = (children: LayoutNode[], sizes = children.map(() => 100 / children.length)): LayoutNode => ({ type: 'branch', dir: kind === '/' ? 'column' : 'row', sizes, children });
  const tree = groups.length === 1 ? groups[0] : kind === '&' ? { type: 'group' as const, panes: panes.map(pane => pane.id), active: 'p0' }
    : groups.length === 2 ? row(groups, [Number(share), 100 - Number(share)]) : row(groups);
  return { id, name: name.replace('-', ' '), panes, selectedPaneId: 'p0', tree };
}
const boardFrom = (text: string): TabLayoutDoc => { const sheets = text.split(' | ').map(sheetFrom); return { v: 2, activeSheetId: sheets[0].id, sheets }; };
const shapeOf = (screens: readonly PaneScreen[], share: number) => (screens.map(textOf).join('+') || '_') + (share === 50 ? '' : `@${share}`);

/** The state a row writes. A tab's id is `t` and its place; its link has seen what the Board held then. */
function stateOf({ saved, tabs: text, noList }: Given): TabsState {
  const board = boardFrom(saved);
  const read = text.split('|').map((one, at) => {
    const [shape, link] = one.replace(/[*~]/, '').split('=');
    const [body, share] = shape.split('@');
    return { id: `t${at + 1}`, mark: /[*~]/.exec(one)?.[0], screens: body.split('+').map(screenOf), share, link };
  });
  let list = read.slice(1).reduce((doc, { id, screens }) => showTab(doc, { tab: id, screens }), startTabs(null, { tab: 't1', screens: read[0].screens }));
  for (const { id, share, link } of read) {
    if (share) list = withShare(list, id, Number(share));
    const sheet = board.sheets.find(one => one.id === link);
    if (link) list = withLink(list, id, { sheet: link, seen: sheet ? projectionOf(sheet) : { screens: [screenOf('a')], share: 50 } });
  }
  const on = read.find(one => one.mark)!;
  const last: ShownTab = { tab: on.id, screens: on.screens };
  const shown = on.mark === '*' ? last : { tab: on.id, screens: [] };
  return { tabs: noList ? null : showTab(list, last), shown, last };
}

const stored = (): TabLayoutDoc => JSON.parse(localStorage.getItem(KEY)!) as TabLayoutDoc;
/** Sheets in the notation of the table; one that is not in `known` was just made. */
const savedText = (board: TabLayoutDoc, known: readonly string[]) => board.sheets.map(sheet => {
  const { screens, share } = projectionOf(sheet);
  return `${known.includes(sheet.id) ? sheet.id : 'new'} ${sheet.name.replace(' ', '-')} ${shapeOf(screens, share)}`;
}).join(' | ');
function tabsText({ tabs, shown, last }: TabsState, board: TabLayoutDoc, known: readonly string[]) {
  const sheets = (tabs ?? startTabs(null, last!)).board.sheets;
  return sheets.map(sheet => {
    const mark = sheet.id !== shown.tab ? '' : shown.screens.length > 0 ? '*' : '~';
    const link = tabs && layoutOfTab(tabs, sheet.id, board);
    return mark + shapeOf(screensOf(sheet), shareOf(sheet)) + (link ? `=${known.includes(link.sheet.id) ? link.sheet.id : 'new'}${link.elsewhere ? '?' : link.changed ? '!' : ''}` : '');
  }).join('|');
}

/** A window that already holds the Board of the row in memory; a write of another window goes past it, as when its `storage` event is still to come. */
function open(given: Given) {
  localStorage.setItem(KEY, JSON.stringify(boardFrom(given.saved)));
  const session = renderHook(() => useTabLayoutSession(PERSON.userId, PERSON.prefix));
  if (given.elsewhere) localStorage.setItem(KEY, JSON.stringify(boardFrom(given.elsewhere)));
  return session;
}
/** The stored Board edited to `text` as the board does it: a sheet that stays keeps its panes. */
function editedTo(text: string): TabLayoutDoc {
  const held = stored().sheets;
  const board = boardFrom(text);
  return { ...board, sheets: board.sheets.map(sheet => {
    const was = held.find(({ id }) => id === sheet.id);
    return was?.panes.length === sheet.panes.length ? { ...was, name: sheet.name, panes: was.panes.map((pane, i) => ({ ...pane, screen: sheet.panes[i].screen })) } : sheet;
  }) };
}
const inMemory = () => readTabLayoutSession(PERSON.userId, PERSON.prefix).doc;
const NEWER = JSON.stringify({ v: 9, sheets: [] });
const block = (storage: Given['storage']) => {
  if (storage === 'newer') localStorage.setItem(KEY, NEWER);
  return storage === 'refuses' ? vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); }) : null;
};
const ask = (state: TabsState, action: LayoutAction): LayoutAnswer => { let answer!: LayoutAnswer; act(() => { answer = changeLayouts({ ...PERSON, hasMenu }, state, action); }); return answer; };
const landed = (state: TabsState, answer: LayoutAnswer): TabsState => ({ ...state, tabs: answer.list(state.tabs) });
const idsIn = (...texts: (string | undefined)[]) => texts.flatMap(text => text?.split(' | ').map(sheetId) ?? []).filter(id => id !== 'new');

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { vi.restoreAllMocks(); resetTabLayoutSessionsForTests(); resetLiveTabsForTests(); vi.unstubAllGlobals(); });

describe('saving, renaming and deleting a layout (#4523)', () => {
  it.each([...SAVING, ...RENAMING].map(row => ({ name: `${row[0]} → ${row[3]}`, row })))('$name', ({ row: [, given, action, expected, saved, tabs] }) => {
    open(given);
    const blocked = block(given.storage);
    const before = localStorage.getItem(KEY);
    const memory = inMemory();
    const state = stateOf(given);
    const answer = ask(state, action);
    blocked?.mockRestore();
    expect(answer.answer).toBe(expected);
    const known = idsIn(given.saved, given.elsewhere);
    const end = landed(state, answer);
    if (expected !== 'saved') {
      expect([localStorage.getItem(KEY), end.tabs, answer.undo]).toEqual([before, state.tabs, null]);
      if (given.storage) expect(inMemory()).toBe(memory);
    }
    const board = given.storage === 'newer' ? boardFrom(given.saved) : stored();
    if (given.storage !== 'newer') expect(savedText(board, known)).toBe(saved);
    expect(tabsText(end, board, known)).toBe(tabs);
  });

  it('a new layout keeps no previous screen, and the active sheet and the selected pane of the Board stay', () => {
    open({ saved: 'x Daily a+b | y Trend c', tabs: '' });
    const state = stateOf({ saved: 'x Daily a', tabs: '*a' });
    const moved = { ...state, tabs: showTab(state.tabs!, { tab: 't1', screens: [screenOf('b')] }), shown: { tab: 't1', screens: [screenOf('b')] } };
    expect(moved.tabs.board.sheets[0].panes[0].previous).toEqual(screenOf('a'));
    ask(moved, { do: 'save-as', name: 'Mine' });
    expect([stored().activeSheetId, stored().sheets[0].selectedPaneId, stored().sheets[2].panes]).toEqual(['x', 'p0', [{ id: expect.any(String), screen: screenOf('b'), previous: null }]]);
  });

  /** The Board of the tab `*shown`, linked to `sheet`, after a save over it. */
  const savedOver = (sheet: Sheet, shown: string) => {
    const board: TabLayoutDoc = { v: 2, activeSheetId: sheet.id, sheets: [sheet] };
    localStorage.setItem(KEY, JSON.stringify(board));
    const state = stateOf({ saved: 'x Daily a', tabs: `*${shown}` });
    const tabs = withLink(state.tabs!, 't1', { sheet: sheet.id, seen: projectionOf(sheet) });
    expect(changeLayouts({ ...PERSON, hasMenu }, { ...state, tabs }, { do: 'save' }).answer).toBe('saved');
    return stored().sheets[0];
  };
  const withPrevious = (sheet: Sheet, ...previous: (string | null)[]): Sheet => ({ ...sheet, panes: sheet.panes.map((pane, i) => ({ ...pane, previous: previous[i] ? screenOf(previous[i]) : null })) });

  it('saving over a layout keeps what only the board has of it: the previous screens, the arrangement and the selected pane', () => {
    const stacked = { ...withPrevious(sheetFrom('x Daily a/b'), 'c', null), selectedPaneId: 'p1' };
    localStorage.setItem(KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [stacked] } satisfies TabLayoutDoc));
    const tab = sheetFromLayout(stacked, 't1', hasMenu)!;
    const shown = { tab: 't1', screens: [screenOf('a.1'), screenOf('b')], sideIds: ['p1'] };
    const tabs = withLink({ board: { v: 2, activeSheetId: 't1', sheets: [tab] }, closed: [] }, 't1', { sheet: 'x', seen: projectionOf(stacked) });
    expect(changeLayouts({ ...PERSON, hasMenu }, { tabs, shown, last: shown }, { do: 'save' }).answer).toBe('saved');
    expect(stored().sheets[0]).toEqual({ ...stacked, panes: [{ ...stacked.panes[0], screen: screenOf('a.1') }, stacked.panes[1]] });
  });

  it('saving a tab with its two screens side by side over a layout with them over each other stores them side by side', () => {
    const after = savedOver(sheetFrom('x Daily a/b'), 'a+b');
    expect([after.panes.map(({ screen }) => screen && textOf(screen)), after.tree.type === 'branch' && after.tree.dir]).toEqual([['a', 'b'], 'row']);
  });

  it('a pane that gets another menu by a save has the one before as its previous screen, as on the board', () => {
    expect(savedOver(withPrevious(sheetFrom('x Daily a'), 'c'), 'b').panes.map(({ previous }) => previous && textOf(previous))).toEqual(['a']);
  });

  it('saving another width or number of screens keeps the previous screens too', () => {
    const two = withPrevious(sheetFrom('x Daily a+b'), 'c', 'd');
    const previous = (sheet: Sheet) => sheet.panes.map(pane => pane.previous && textOf(pane.previous));
    expect(previous(savedOver(two, 'a+b@30'))).toEqual(['c', 'd']);
    expect(previous(savedOver(two, 'a'))).toEqual(['c']);
    const chosen = (sheet: Sheet) => sheet.panes.findIndex(({ id }) => id === sheet.selectedPaneId);
    expect(['a+b@30', 'a'].map(shown => chosen(savedOver({ ...two, selectedPaneId: two.panes[1].id }, shown)))).toEqual([1, 0]);
  });

  it('a layout whose write was refused is in no later write of the Board', () => {
    const session = open({ saved: 'x Daily a', tabs: '' });
    const blocked = block('refuses');
    expect(ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'save-as', name: 'Mine' }).answer).toBe('failed');
    blocked!.mockRestore();
    act(() => { session.result.current.update(board => renameSheet(board, 'x', 'Week')); });
    expect(savedText(stored(), ['x'])).toBe('x Week a');
  });

  it('goes without a Board on screen too, on empty storage beside the empty sheet of a fresh Board', () => {
    const answer = ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'save-as', name: 'Mine' });
    expect([answer.answer, savedText(stored(), [])]).toEqual(['saved', 'new Sheet-1 _ | new Mine b']);
    expect(layoutList(stored(), null, hasMenu).map(({ name }) => name)).toEqual(['Mine']);
    ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'undo', step: answer.undo! });
    expect(savedText(stored(), [])).toBe('new Sheet-1 _');
  });

  it('replaces an empty sheet when saving a new layout at the limit, keeping all other sheets byte for byte', () => {
    const fullWithEmpty: TabLayoutDoc = {
      v: 2,
      activeSheetId: 's0',
      sheets: [
        sheetFrom('s0 Empty _'),
        ...Array.from({ length: 19 }, (_, i) => sheetFrom(`s${i + 1} Name-${i + 1} a`)),
      ],
    };
    const otherRaw = fullWithEmpty.sheets.slice(1).map(s => JSON.stringify(s));
    localStorage.setItem(KEY, JSON.stringify(fullWithEmpty));
    const state = stateOf({ saved: 'x Daily a', tabs: '*b' });
    const answer = ask(state, { do: 'save-as', name: 'NewOne' });
    expect(answer.answer).toBe('saved');
    const after = stored();
    const emptyId = fullWithEmpty.sheets[0].id;
    expect(after.sheets).toHaveLength(20);
    expect(after.sheets[0].id).not.toBe('s0');
    expect(after.sheets[0].name).toBe('NewOne');
    expect(after.sheets.slice(1).map(s => JSON.stringify(s))).toEqual(otherRaw);
    expect(after.activeSheetId).toBe(after.sheets[0].id);

    // Full without any empty sheet still refuses and leaves stored bytes untouched
    const beforeRefuse = localStorage.getItem(KEY);
    const refused = ask(state, { do: 'save-as', name: 'TooMany' });
    expect(refused.answer).toBe('full');
    expect(localStorage.getItem(KEY)).toBe(beforeRefuse);
  });

  it('C11: at the sheet limit, save-as replaces the empty sheet in place and Undo restores it and its selection', () => {
    const emptySheet = sheetFrom('s0 Empty _');
    const fullWithEmpty: TabLayoutDoc = {
      v: 2,
      activeSheetId: 's0',
      sheets: [
        emptySheet,
        ...Array.from({ length: 19 }, (_, i) => sheetFrom(`s${i + 1} Name-${i + 1} a`)),
      ],
    };
    const emptyRaw = JSON.stringify(emptySheet);
    localStorage.setItem(KEY, JSON.stringify(fullWithEmpty));
    const state = stateOf({ saved: 'x Daily a', tabs: '*b' });
    const saved = ask(state, { do: 'save-as', name: 'NewOne' });
    expect(saved.answer).toBe('saved');
    expect(saved.undo?.of).toBe('save');
    const afterSave = stored();
    const firstId = afterSave.sheets[0].id;
    expect(firstId).not.toBe('s0');
    expect(afterSave.sheets[0].name).toBe('NewOne');
    expect(afterSave.activeSheetId).toBe(firstId);

    // Undo restores the empty sheet in place, keeps activeSheetId = s0, and clears the tab link
    const afterLink = landed(state, saved);
    const undone = ask(afterLink, { do: 'undo', step: saved.undo! });
    expect(undone.answer).toBe('saved');
    const afterUndo = stored();
    expect(afterUndo.sheets[0].id).toBe('s0');
    expect(JSON.stringify(afterUndo.sheets[0])).toBe(emptyRaw);
    expect(afterUndo.activeSheetId).toBe('s0');
    expect(linkOf(landed(afterLink, undone).tabs!, 't1')).toBeUndefined();

    // Undo after another sheet was selected keeps the newer selection; after another sheet was renamed still succeeds
    const saved2 = ask(state, { do: 'save-as', name: 'Second' });
    expect(saved2.answer).toBe('saved');
    const edited = stored();
    // A tab of another window linked to the first layout is not taken for the second one.
    expect(edited.sheets[0].id).not.toBe(firstId);
    const renamedId = edited.sheets[3].id;
    localStorage.setItem(KEY, JSON.stringify({
      ...edited,
      activeSheetId: edited.sheets[5].id,
      sheets: edited.sheets.map(s => (s.id === renamedId ? { ...s, name: 'Renamed' } : s)),
    }));
    const undone2 = ask(landed(state, saved2), { do: 'undo', step: saved2.undo! });
    expect(undone2.answer).toBe('saved');
    expect(stored().activeSheetId).toBe('s5');
    expect(stored().sheets[0].name).toBe('Empty');
    expect(stored().sheets[3].name).toBe('Renamed');

    // Undo after the saved sheet itself was renamed is refused
    const saved3 = ask(state, { do: 'save-as', name: 'Third' });
    expect(saved3.answer).toBe('saved');
    const renamed = renameSheet(stored(), stored().sheets[0].id, 'Changed');
    localStorage.setItem(KEY, JSON.stringify(renamed));
    expect(ask(landed(state, saved3), { do: 'undo', step: saved3.undo! }).answer).toBe('changed');
  });

  it.each(['full', 'not-full'] as const)('C10 (%s board): keeps an unrelated sheet with retired screen and retired previous byte for byte through save and Undo', kind => {
    const legacySheet: Sheet = {
      ...sheetFrom('legacy Legacy old-c'),
      panes: [{ id: 'p0', screen: screenOf('old-c'), previous: screenOf('old-b') }],
    };
    const legacyId = legacySheet.id;
    const legacyRaw = JSON.stringify(legacySheet);
    const sheets: Sheet[] = kind === 'full'
      ? [
          sheetFrom('s0 Empty _'),
          legacySheet,
          ...Array.from({ length: 18 }, (_, i) => sheetFrom(`s${i + 2} Name-${i + 2} a`)),
        ]
      : [sheetFrom('s0 Daily a'), legacySheet];
    const initial: TabLayoutDoc = { v: 2, activeSheetId: 's0', sheets };
    localStorage.setItem(KEY, JSON.stringify(initial));

    const state = stateOf({ saved: 's0 Daily a', tabs: '*b' });
    const saved = ask(state, { do: 'save-as', name: 'NewOne' });
    expect(saved.answer).toBe('saved');
    expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);

    const undone = ask(landed(state, saved), { do: 'undo', step: saved.undo! });
    expect(undone.answer).toBe('saved');
    expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);

    // Also verify save-over (overwrite), rename, and delete + Undo on the same board
    if (kind === 'not-full') {
      const linkedState = stateOf({ saved: 's0 Daily a', tabs: '*b=s0' });
      const overwrote = ask(linkedState, { do: 'save' });
      expect(overwrote.answer).toBe('saved');
      expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);
      const undoneOver = ask(landed(linkedState, overwrote), { do: 'undo', step: overwrote.undo! });
      expect(undoneOver.answer).toBe('saved');
      expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);

      expect(ask(state, { do: 'rename', id: 's0', name: 'Renamed' }).answer).toBe('saved');
      expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);

      const deleted = ask(state, { do: 'delete', id: 's0' });
      expect(deleted.answer).toBe('saved');
      expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);
      expect(ask(state, { do: 'undo', step: deleted.undo! }).answer).toBe('saved');
      expect(JSON.stringify(stored().sheets.find(s => s.id === legacyId))).toBe(legacyRaw);
    }
  });

  it('a window that opened on the Board of a newer build changes it neither in storage nor in memory', () => {
    localStorage.setItem(KEY, NEWER);
    renderHook(() => useTabLayoutSession(PERSON.userId, PERSON.prefix));
    const memory = inMemory();
    const id = memory.sheets[0].id;
    const state = stateOf({ saved: 'x Daily a', tabs: '*b' });
    const actions: LayoutAction[] = [{ do: 'save-as', name: 'Mine' }, { do: 'rename', id, name: 'Mine' }, { do: 'delete', id }];
    expect(actions.map(action => ask(state, action).answer)).toEqual(['newer', 'newer', 'newer']);
    expect([localStorage.getItem(KEY), inMemory() === memory]).toEqual([NEWER, true]);
  });

  it('is refused while storage cannot be read, and leaves what is stored', () => {
    open({ saved: 'x Daily a', tabs: '' });
    const before = localStorage.getItem(KEY);
    const read = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'save-as', name: 'Mine' }).answer).toBe('failed');
    read.mockRestore();
    expect(localStorage.getItem(KEY)).toBe(before);
  });

  it('writes moves of the Board that wait in memory along, but not over what another window stored', () => {
    const session = open({ saved: 'x Daily a', tabs: '' });
    act(() => { session.result.current.update(board => renameSheet(board, 'x', 'Week'), { save: false }); });
    expect(ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'save-as', name: 'Mine' }).answer).toBe('saved');
    expect(savedText(stored(), ['x'])).toBe('x Week a | new Mine b');
    act(() => { session.result.current.update(board => renameSheet(board, 'x', 'Month'), { save: false }); });
    localStorage.setItem(KEY, JSON.stringify(boardFrom('z Other d')));
    expect(ask(stateOf({ saved: 'x Daily a', tabs: '*b' }), { do: 'save-as', name: 'Two' }).answer).toBe('failed');
    expect([savedText(stored(), ['z']), session.result.current.doc.sheets[0].name]).toEqual(['z Other d', 'Month']);
  });
});

describe('undo', () => {
  it.each(UNDOING.map(row => ({ name: `${row[0]} → ${row[4]}`, row })))('$name', ({ row: [, given, action, since, expected, saved, tabs] }) => {
    open(given);
    const first = ask(stateOf(given), action);
    expect(first.answer).toBe('saved');
    let state = landed(stateOf(given), first);
    const known = idsIn(given.saved, since.saved);
    const made = stored().sheets.find(({ id }) => !known.includes(id))?.id;
    if (since.saved) localStorage.setItem(KEY, JSON.stringify(editedTo(made ? since.saved.replace('new', made) : since.saved)));
    if (since.closed) {
      const { tabs: left, next } = closeTab(state.tabs!, state.shown.tab)!;
      const shown = { tab: next.id, screens: screensOf(next) };
      state = { tabs: showTab(left, shown), shown, last: shown };
    }
    const held = stored();
    const blocked = block(since.storage);
    const answer = ask(state, { do: 'undo', step: first.undo! });
    blocked?.mockRestore();
    expect(answer.answer).toBe(expected);
    const end = landed(state, answer);
    const board = since.storage === 'newer' ? held : stored();
    if (since.storage !== 'newer') expect(savedText(board, known)).toBe(saved);
    expect(tabsText(end, board, known)).toBe(tabs);
  });

  it('an undone overwrite can be saved again, also from the tab that was closed and came back', () => {
    const given = { saved: 'x Daily a', tabs: 'c|*a.1=x' };
    open(given);
    const first = ask(stateOf(given), { do: 'save' });
    const { tabs } = landed(stateOf(given), first);
    const closed: TabsState = { tabs: closeTab(tabs!, 't2')!.tabs, shown: { tab: 't1', screens: [screenOf('c')] }, last: null };
    const undone = landed(closed, ask(closed, { do: 'undo', step: first.undo! }));
    const shown = { tab: 't2', screens: [screenOf('a.1')] };
    const back = { ...undone, tabs: showTab(undone.tabs!, shown), shown };
    expect([tabsText(back, stored(), ['x']), ask(back, { do: 'save' }).answer]).toEqual(['c|*a.1=x!', 'saved']);
  });

  it('a click on another pane of the board is no change, a new arrangement is', () => {
    const given = { saved: 'x Daily a', tabs: '*a+b=x' };
    const session = open(given);
    const { undo } = ask(stateOf(given), { do: 'save' });
    act(() => { session.result.current.update(board => ({ ...board, sheets: board.sheets.map(sheet => ({ ...sheet, selectedPaneId: sheet.panes[1].id })) })); });
    const after = stored();
    act(() => { session.result.current.update(board => { const { tree } = board.sheets[0]; return tree.type === 'branch' ? setTree(board, 'x', { ...tree, dir: 'column' }) : board; }); });
    expect(ask(stateOf(given), { do: 'undo', step: undo! }).answer).toBe('changed');
    localStorage.setItem(KEY, JSON.stringify(after));
    expect(ask(stateOf(given), { do: 'undo', step: undo! }).answer).toBe('saved');
  });

  it.each<LayoutAction>([{ do: 'save' }, { do: 'save-as', name: 'Mine' }])('of $do is refused once a pane has another previous screen, which the sheet keeps', action => {
    const given = { saved: 'x Daily a', tabs: '*a+b=x' };
    const session = open(given);
    const { undo } = ask(stateOf(given), action);
    act(() => { session.result.current.update(board => ({ ...board, sheets: board.sheets.map(sheet => ({ ...sheet, panes: sheet.panes.map((pane, i) => (i === sheet.panes.length - 1 ? { ...pane, previous: screenOf('d') } : pane)) })) })); });
    const before = localStorage.getItem(KEY);
    expect([before?.includes('"menuId":"d"'), ask(stateOf(given), { do: 'undo', step: undo! }).answer, localStorage.getItem(KEY)]).toEqual([true, 'changed', before]);
  });

  it('of save as leaves the old link away when another open tab got it since', () => {
    const given = { saved: 'x Daily a', tabs: 'c|*a.1=x' };
    open(given);
    const first = ask(stateOf(given), { do: 'save-as', name: 'Mine' });
    const state = landed(stateOf(given), first);
    const other = { ...state, tabs: withLink(state.tabs!, 't1', { sheet: 'x', seen: projectionOf(stored().sheets[0]) }) };
    expect(tabsText(landed(other, ask(other, { do: 'undo', step: first.undo! })), stored(), ['x'])).toBe('c=x!|*a.1');
  });
});

describe('opening a layout', () => {
  const plan = (state: TabsState, board: TabLayoutDoc, id: string) => planMove(state, { do: 'layout', board, id, newId: 'made' }, facts);
  function carry(state: TabsState, action: TabAction) {
    const move = planMove(state, action, facts);
    const { write } = move;
    const shown = write.do === 'show' ? { tab: write.sheet.id, screens: screensOf(write.sheet) } : state.shown;
    const { tabs, focus } = landMove(move, state.tabs, shown.tab, false);
    return { move, focus, end: { tabs: tabs && showTab(tabs, shown), shown, last: state.last } };
  }
  it.each(OPENING.map(row => ({ name: `${row[0]} → ${row[3]}`, row })))('$name', ({ row: [, given, id, write, after, focus] }) => {
    const state = stateOf(given);
    const board = boardFrom(given.saved);
    const text = JSON.stringify(board);
    const { move, focus: spot, end } = carry(state, { do: 'layout', board, id, newId: 'made' });
    expect(move.full ? 'full' : move.removed ? 'removed' : move.write.do).toBe(write);
    if (move.write.do === 'show') expect(move.write.replace).toBeUndefined();
    expect(tabsText(end, board, idsIn(given.saved))).toBe(after);
    expect(spot === null ? 'caller' : typeof spot === 'string' ? spot : 'side' in spot ? 'side' : `card ${end.tabs!.board.sheets.findIndex(sheet => sheet.id === spot.card) + 1}`).toBe(focus);
    if (write === 'none' || write === 'full' || write === 'removed') expect(end.tabs).toBe(state.tabs);
    expect(JSON.stringify(board)).toBe(text);
  });

  it('keeps the first screen on the right where the layout has it there, with its share', () => {
    const board = boardFrom('x Daily a+b@30');
    const [sheet] = board.sheets;
    if (sheet.tree.type !== 'branch') throw new Error('two screens are a branch');
    const swapped = { ...board, sheets: [{ ...sheet, tree: { ...sheet.tree, children: [...sheet.tree.children].reverse() } }] };
    const { write } = plan(stateOf({ saved: 'x Daily a', tabs: '*c' }), swapped, 'x');
    if (write.do !== 'show') throw new Error('the layout opens');
    expect([screensOf(write.sheet).map(textOf), write.sheet.tree]).toEqual([['a', 'b'], swapped.sheets[0].tree]);
  });
});

describe('the link over the life of a tab', () => {
  const board = boardFrom('x Daily a+b | y Trend c');
  const text = (state: TabsState) => tabsText(state, board, ['x', 'y']);
  const at = (state: TabsState, tab: string, ...screens: string[]): TabsState => { const shown = { tab, screens: screens.map(screenOf) }; return { tabs: showTab(state.tabs!, shown), shown, last: shown }; };
  const start = stateOf({ saved: 'x Daily a+b | y Trend c', tabs: 'c=y|*a+b=x|d' });
  const run = (state: TabsState, change: (tabs: LiveTabs) => LiveTabs): TabsState => ({ ...state, tabs: change(state.tabs!) });
  const withClosed = run(start, tabs => closeTab(tabs, 't1')!.tabs);

  it.each<[string, TabsState, string]>([
    ['navigate', at(start, 't2', 'a.1', 'b'), 'c=y|*a.1+b=x!|d'],
    ['navigate and come back', at(at(start, 't2', 'a.1', 'b'), 't2', 'a', 'b'), 'c=y|*a+b=x|d'],
    ['close the side screen', at(start, 't2', 'a'), 'c=y|*a=x!|d'],
    ['close the side screen and open it again', at(at(start, 't2', 'a'), 't2', 'a', 'b'), 'c=y|*a+b=x|d'],
    ['change the width', run(start, tabs => withShare(tabs, 't2', 30)), 'c=y|*a+b@30=x!|d'],
    ['change the width and put it back', run(start, tabs => withShare(withShare(tabs, 't2', 30), 't2', 50)), 'c=y|*a+b=x|d'],
    ['change a tab and leave it', at(at(start, 't2', 'e'), 't3', 'd'), 'c=y|e=x!|*d'],
    ['name and move the tab', run(start, tabs => onTabs(tabs, doc => moveSheet(renameSheet(doc, 't2', 'My tab'), 't2', 0))), '*a+b=x|c=y|d'],
    ['close another tab and reopen it', at(withClosed, 't1', 'c'), '*c=y|a+b=x|d'],
    ['reopen a tab whose layout another tab has by now', at(run(withClosed, tabs => withLink(tabs, 't3', { sheet: 'y', seen: projectionOf(board.sheets[1]) })), 't1', 'c'), '*c|a+b=x|d=y!'],
    ['go on with one tab', { ...start, tabs: startTabs(start.tabs, start.shown) }, '*a+b=x'],
    ['go on with a closed tab', { ...at(withClosed, 't2', 'a', 'b'), tabs: startTabs(withClosed.tabs, { tab: 't1', screens: [screenOf('c')] }), shown: { tab: 't1', screens: [screenOf('c')] } }, '*c=y'],
  ])('%s', (_name, state, expected) => { expect(text(state)).toBe(expected); });

  it('a copy has none', () => {
    const { list, write } = planMove(start, { do: 'duplicate', id: 't2', newId: 'copy' }, facts);
    if (write.do !== 'show') throw new Error('a copy is shown');
    expect(text({ tabs: list(start.tabs), shown: { tab: 'copy', screens: screensOf(write.sheet) }, last: null })).toBe('c=y|a+b=x|d|*a+b');
  });

  it('goes with a closed tab that drops out of the list, and with the tabs a new list leaves behind', () => {
    const more = Array.from({ length: MAX_CLOSED }, (_, i) => `n${i}`);
    const opened = more.reduce((tabs, tab) => showTab(tabs, { tab, screens: [screenOf('d')] }), start.tabs!);
    const closed = closeTab(opened, 't2')!.tabs;
    expect(linkOf(closed, 't2')).toBeDefined();
    expect(linkOf(more.reduce((tabs, tab) => closeTab(tabs, tab)!.tabs, closed), 't2')).toBeUndefined();
    expect(linkOf(startTabs(start.tabs, { tab: 't3', screens: [screenOf('d')] }), 't2')).toBeUndefined();
  });

  it('the way back of a screen is no part of a layout: it is not stored, and a tab that gains or loses it reads as unchanged', () => {
    open({ saved: 'y Trend c', tabs: '' });
    const shownAs = (first: string, side: string): ShownTab => ({ tab: 'one', screens: [{ ...screenOf('a'), query: first }, { ...screenOf('b'), query: side }] });
    const shown = shownAs('?v=1&returnTo=%2Fmars%2Fc%3Fv%3D1&part=%ED%95%9C+x', '?returnTo=%2Fmars%2Fc');
    const state: TabsState = { tabs: null, shown, last: shown };
    const { tabs } = landed(state, ask(state, { do: 'save-as', name: 'Mine' }));
    // The rest of a query keeps its letters: another spelling would read as a change.
    expect(stored().sheets[1].panes.map(({ screen }) => screen?.query)).toEqual(['?v=1&part=%ED%95%9C+x', '']);
    const changedAt = (first: string, side: string) => layoutOfTab(showTab(tabs!, shownAs(first, side)), 'one', stored())?.changed;
    expect([changedAt('?v=1&part=%ED%95%9C+x', ''), changedAt('?returnTo=%2Fx&v=1&part=%ED%95%9C+x', '?returnTo=%2Fy'), changedAt('?v=2&part=%ED%95%9C+x', '')]).toEqual([false, false, true]);
  });

  it('the period a side screen carries is not part of a layout: a tab reads as unchanged right after it was saved and opened', () => {
    open({ saved: 'y Trend c', tabs: '' });
    const carried: PaneScreen = { ...screenOf('b.1'), carried: { menuId: 'a', before: { from: 'x', to: null } } };
    const shown = { tab: 'one', screens: [screenOf('a'), carried] };
    const state: TabsState = { tabs: null, shown, last: shown };
    const end = landed(state, ask(state, { do: 'save-as', name: 'Mine' }));
    const loaded = (() => { resetTabLayoutSessionsForTests(); return readTabLayoutSession(PERSON.userId, PERSON.prefix).doc; })();
    expect([tabsText(end, loaded, ['y']), JSON.stringify(loaded).includes('carried'), screensOf(end.tabs!.board.sheets[0])[1]]).toEqual(['*a+b.1=new', false, carried]);
  });
});

describe('links in the storage of the window', () => {
  const OWNER = 'https://site.example/ u1';
  const board = boardFrom('x Daily a | y Trend c');
  const { tabs } = stateOf({ saved: 'x Daily a | y Trend c', tabs: '*a.1=x|c=y|d' });
  const list = closeTab(tabs!, 't2')!.tabs;
  const read = () => { resetLiveTabsForTests(); return renderHook(() => useLiveTabs(OWNER, registry)).result.current; };
  const write = (change: (held: LiveTabs | null) => LiveTabs | null) => { const { update } = read(); act(() => { update(change); }); };

  it('come back after a reload, for open and closed tabs, and each window has its own', () => {
    write(() => list);
    const copy = memoryStorage();
    copy.setItem(liveTabsKey(OWNER), sessionStorage.getItem(liveTabsKey(OWNER))!);
    expect([read().tabs, linkOf(list, 't2')?.sheet]).toEqual([list, 'y']);
    const mine = sessionStorage;
    vi.stubGlobal('sessionStorage', copy);
    write(held => held && withLink(held, 't1', null));
    expect(linkOf(read().tabs!, 't1')).toBeUndefined();
    vi.stubGlobal('sessionStorage', mine);
    expect(linkOf(read().tabs!, 't1')?.sheet).toBe('x');
  });

  it('are not written where there are none', () => {
    write(() => startTabs(null, { tab: 'a', screens: [screenOf('a')] }));
    expect(Object.keys(JSON.parse(sessionStorage.getItem(liveTabsKey(OWNER))!) as object)).toEqual(['v', 'board', 'closed']);
  });

  const good = { tab: 't1', sheet: 'x', seen: { screens: [screenOf('a')], share: 50 } };
  it.each<[string, unknown, string[]]>([
    ['is no list', { t1: 'x' }, []],
    ['holds nothing', [null, 7, 'x'], []],
    ['names no tab', [{ ...good, tab: 3 }], []],
    ['names no sheet', [{ ...good, sheet: '' }], []],
    ['has seen nothing', [{ ...good, seen: undefined }], []],
    ['has seen no screen', [{ ...good, seen: { screens: [], share: 50 } }], []],
    ['has seen an empty pane', [{ ...good, seen: { screens: [null], share: 50 } }], []],
    ['has seen three screens', [{ ...good, seen: { screens: ['a', 'b', 'c'].map(screenOf), share: 50 } }], []],
    ['has seen no share', [{ ...good, seen: { ...good.seen, share: '50' } }], []],
    ['has seen a share out of range', [{ ...good, seen: { ...good.seen, share: 100 } }], []],
    ['is of a tab that is not there', [{ ...good, tab: 'z' }], []],
    ['stands beside a good one', [{ ...good, seen: null }, { ...good, tab: 't3' }], ['t3']],
    ['is the second of a tab', [good, { ...good, sheet: 'y' }], ['t1']],
    ['is of a second open tab of a layout', [good, { ...good, tab: 't3' }, { ...good, tab: 't2' }], ['t1', 't2']],
  ])('one that %s costs that link only', (_name, links, kept) => {
    const { links: _links, ...rest } = list;
    sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify({ v: 1, ...rest, links }));
    const back = read().tabs!;
    expect([back.board, back.closed, (back.links ?? []).map(({ tab }) => tab)]).toEqual([list.board, list.closed, kept]);
    if (kept[0] === 't1') expect(layoutOfTab(back, 't1', board)?.sheet.id).toBe('x');
  });
});

describe('the list of layouts', () => {
  it("gives each in the Board's order, with its open tab and where it opens, without the ones that hold no screen", () => {
    const board = boardFrom('w Empty _ | x Daily a+b | y Trend c | z Wide a+b+c+d | v Free d');
    const { tabs } = stateOf({ saved: 'x Daily a+b | y Trend c | v Free d', tabs: '*a.1=x|c=y|d=v' });
    expect(layoutList(board, closeTab(tabs!, 't3')!.tabs, hasMenu)).toEqual([
      { id: 'x', name: 'Daily', screens: [screenOf('a'), screenOf('b')], tab: 't1', changed: true, opens: true, removed: false },
      { id: 'y', name: 'Trend', screens: [screenOf('c')], tab: 't2', changed: false, opens: true, removed: false },
      { id: 'z', name: 'Wide', screens: ['a', 'b', 'c', 'd'].map(screenOf), tab: null, changed: false, opens: true, removed: false },
      { id: 'v', name: 'Free', screens: [screenOf('d')], tab: null, changed: false, opens: true, removed: false },
    ]);
  });
  it('counts no open tab whose own screen is of a menu that is gone, and says which layouts have such a screen', () => {
    const board = boardFrom('x Daily a | y Trend a+lost');
    const { tabs } = stateOf({ saved: 'x Daily a', tabs: 'a+lost=x|*c' });
    expect(layoutList(board, tabs, hasMenu).map(({ id, tab, changed, opens, removed }) => [id, tab, changed, opens, removed])).toEqual([['x', null, false, true, false], ['y', null, false, true, true]]);
  });
  it('opens none that has only screens of removed menus', () => {
    const board = boardFrom('x Daily a+lost | y Trend lost | z Free a+b');
    const { tabs } = stateOf({ saved: 'x Daily a+lost', tabs: '*a=x' });
    expect(layoutList(board, tabs, hasMenu).map(({ id, tab, opens }) => [id, tab, opens])).toEqual([['x', 't1', true], ['y', null, false], ['z', null, true]]);
  });
  it.each([['Mine', 'Mine'], [' Daily ', 'Daily (3)'], ['Daily (2)', 'Daily (2) (2)']])('makes the name %s unused: %s', (name, unused) => {
    expect(unusedName(boardFrom('x Daily a | y Trend c').sheets.concat({ ...freshTabLayoutDoc('n').sheets[0], id: 'n', name: 'Daily (2) ' }), name)).toBe(unused);
  });
});
