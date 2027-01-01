import type { PaneScreen } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultTree, groupsOf } from '../layout/dockTree';
import { MAX_TABS, setTree, type LayoutNode, type Sheet, type TabLayoutDoc } from '../layout/model';
import { resetTabLayoutSessionsForTests } from '../layout/session';
import { browserStorage, loadTabLayoutDoc } from '../layout/store';
import { MAX_SCREENS, projectionOf, sameProjection, screensOf, sheetFromLayout, showTab, startTabs, withLink, type LiveTabs } from '../liveTabs';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { changeLayouts, layoutOfTab } from '../savedLayouts';
import type { TabsState } from '../tabMoves';
import { registry } from './test-support';

const PERSON = { userId: 'u1', prefix: 'Sheet', registry };
const V2_KEY = 'platform:board:v2:u1';
const V1_KEY = 'platform:board:u1';
const screen = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const hasMenu = ({ menuId }: PaneScreen) => !menuId.startsWith('lost');

const group = (panes: string[], active = panes[0]): LayoutNode => ({ type: 'group', panes, active });
const branch = (dir: 'row' | 'column', sizes: number[], children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });

function makeSheet(id: string, name: string, entries: readonly [string, PaneScreen | null, (PaneScreen | null)?][], tree?: LayoutNode): Sheet {
  const panes = entries.map(([paneId, s, prev]) => ({ id: paneId, screen: s, previous: prev ?? null }));
  return { id, name, panes, selectedPaneId: panes[0].id, tree: tree ?? defaultTree(panes.map(p => p.id)) };
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { vi.restoreAllMocks(); resetTabLayoutSessionsForTests(); resetLiveTabsForTests(); vi.unstubAllGlobals(); });

describe('opening stored sheets of three to eight screens (#4523)', () => {
  it('lets a tab show as many screens as a layout holds', () => {
    expect(MAX_SCREENS).toBe(MAX_TABS);
  });

  const v1Raw = JSON.stringify({
    v: 1,
    activeSheetId: 'v1s',
    sheets: [{ id: 'v1s', name: 'Legacy', layout: '2x2', panes: [screen('a'), null, screen('b'), screen('c')], selected: 0 }],
  });

  const eightTree = branch('row', [40, 60], [
    branch('column', [50, 50], [group(['p0', 'p4'], 'p0'), group(['p2', 'p6'], 'p6')]),
    branch('column', [30, 70], [group(['p1', 'p5'], 'p1'), group(['p3', 'p7'], 'p3')]),
  ]);
  const eightSheet = makeSheet('s8', 'Eight', [
    ['p0', screen('a')], ['p1', screen('b')], ['p2', screen('c')], ['p3', screen('d')],
    ['p4', screen('e')], ['p5', screen('f')], ['p6', screen('g')], ['p7', screen('h')],
  ], eightTree);

  const cases: {
    name: string;
    setup: () => Sheet;
    expectedFirst: string | null;
    expectedSides: readonly [string, string][];
    checkTree?: (tree: LayoutNode) => void;
  }[] = [
    {
      name: 'v1 stored sheet with an empty pane',
      setup: () => {
        localStorage.setItem(V1_KEY, v1Raw);
        return loadTabLayoutDoc(browserStorage, PERSON.userId, PERSON.prefix).doc.sheets[0];
      },
      expectedFirst: 'a',
      expectedSides: [['pv1_2', 'b'], ['pv1_3', 'c']],
    },
    {
      name: 'v2 sheet with empty panes dropped and tree sizes kept',
      setup: () => {
        const tree = branch('row', [30, 70], [group(['p0']), branch('column', [40, 60], [group(['p1']), branch('row', [50, 50], [group(['p2']), group(['p3'])])])]);
        const s = makeSheet('s2', 'ThreeOfFour', [['p0', screen('a')], ['p1', null], ['p2', screen('b')], ['p3', screen('c')]], tree);
        localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: s.id, sheets: [s] }));
        return loadTabLayoutDoc(browserStorage, PERSON.userId, PERSON.prefix).doc.sheets[0];
      },
      expectedFirst: 'a',
      expectedSides: [['p2', 'b'], ['p3', 'c']],
      checkTree: tree => {
        // Removing empty p1 flattens the inner row into the outer row, preserving p0's 30% and splitting 70% into [35, 35].
        expect(tree.type === 'branch' && tree.sizes).toEqual([30, 35, 35]);
        expect(groupsOf(tree).flatMap(g => g.panes)).toEqual(['p0', 'p2', 'p3']);
      },
    },
    {
      name: 'removed menu first promotes first openable pane to panes[0] without moving it in the tree',
      setup: () => {
        const tree = branch('row', [25, 75], [group(['p0']), branch('column', [50, 50], [group(['p1']), group(['p2'])])]);
        return makeSheet('r1', 'RemovedFirst', [['p0', screen('lost')], ['p1', screen('a')], ['p2', screen('b')]], tree);
      },
      expectedFirst: 'a',
      expectedSides: [['p0', 'lost'], ['p2', 'b']],
      checkTree: tree => {
        expect(groupsOf(tree).flatMap(g => g.panes)).toEqual(['p0', 'p1', 'p2']);
        expect(tree.type === 'branch' && tree.sizes).toEqual([25, 75]);
      },
    },
    {
      name: 'removed menu in the middle stays in its pane and tree slot',
      setup: () => makeSheet('r2', 'RemovedMid', [['p0', screen('a')], ['p1', screen('lost')], ['p2', screen('b')]]),
      expectedFirst: 'a',
      expectedSides: [['p1', 'lost'], ['p2', 'b']],
    },
    {
      name: 'removed menu everywhere is not opened',
      setup: () => makeSheet('r3', 'AllRemoved', [['p0', screen('lost1')], ['p1', screen('lost2')], ['p2', screen('lost3')]]),
      expectedFirst: null,
      expectedSides: [],
    },
    {
      name: 'menu that lost board support still has an address and opens as panes[0]',
      setup: () => makeSheet('nb', 'NoBoardSupport', [['p0', screen('plain-no-board')], ['p1', screen('b')], ['p2', screen('c')]]),
      expectedFirst: 'plain-no-board',
      expectedSides: [['p1', 'b'], ['p2', 'c']],
    },
    {
      name: 'v3 sheet with eight panes in four groups',
      setup: () => {
        localStorage.setItem(V2_KEY, JSON.stringify({ v: 3, activeSheetId: eightSheet.id, sheets: [eightSheet] }));
        return loadTabLayoutDoc(browserStorage, PERSON.userId, PERSON.prefix).doc.sheets[0];
      },
      expectedFirst: 'a',
      expectedSides: [['p1', 'b'], ['p2', 'c'], ['p3', 'd'], ['p4', 'e'], ['p5', 'f'], ['p6', 'g'], ['p7', 'h']],
      checkTree: tree => {
        expect(groupsOf(tree)).toHaveLength(4);
        expect(tree).toEqual(eightTree);
      },
    },
  ];

  it.each(cases)('$name', ({ setup, expectedFirst, expectedSides, checkTree }) => {
    const saved = setup();
    const v1Before = localStorage.getItem(V1_KEY);
    const v2Before = localStorage.getItem(V2_KEY);
    const savedBefore = JSON.stringify(saved);

    const opened = sheetFromLayout(saved, 'tab-new', hasMenu);

    // Opening writes nothing to the saved Board and does not mutate the input sheet.
    expect(localStorage.getItem(V1_KEY)).toBe(v1Before);
    expect(localStorage.getItem(V2_KEY)).toBe(v2Before);
    expect(JSON.stringify(saved)).toBe(savedBefore);

    if (expectedFirst === null) {
      expect(opened).toBeNull();
      return;
    }
    expect(opened).not.toBeNull();
    expect(opened!.id).toBe('tab-new');
    expect(opened!.panes[0].screen?.menuId).toBe(expectedFirst);
    expect(opened!.panes.slice(1).map(p => [p.id, p.screen?.menuId])).toEqual(expectedSides);
    checkTree?.(opened!.tree);
    // Freshly opened tab is never "changed".
    expect(sameProjection(projectionOf(saved), projectionOf(opened!))).toBe(true);
  });
});

describe('comparison and saving for three to eight screens (#4523)', () => {
  const tree3 = (sizes: [number, number] = [50, 50], sub: [number, number] = [50, 50], dir: 'row' | 'column' = 'row'): LayoutNode =>
    branch(dir, sizes, [group(['p0']), branch('column', sub, [group(['p1']), group(['p2'])])]);

  const threeSheet = (sizes: [number, number] = [50, 50], sub: [number, number] = [50, 50]) =>
    makeSheet('x', 'Three', [['p0', screen('a'), screen('prevA')], ['p1', screen('b'), screen('prevB')], ['p2', screen('c'), screen('prevC')]], tree3(sizes, sub));

  it('detects another size, place or screen as changed, and ignores float noise and active tab', () => {
    const base = threeSheet([33.333, 66.667], [50, 50]);
    const noisy = threeSheet([33.3333, 66.6667], [50.0001, 49.9999]);
    const resized = threeSheet([40, 60], [50, 50]);
    const moved = makeSheet('x', 'Three', [['p0', screen('a')], ['p1', screen('b')], ['p2', screen('c')]], tree3([33.333, 66.667], [50, 50], 'column'));
    const edited = makeSheet('x', 'Three', [['p0', screen('a', '?v=2')], ['p1', screen('b')], ['p2', screen('c')]], tree3([33.333, 66.667], [50, 50]));
    const groupedA = makeSheet('x', 'Three', [['p0', screen('a')], ['p1', screen('b')], ['p2', screen('c')]], branch('row', [50, 50], [group(['p0', 'p1'], 'p0'), group(['p2'])]));
    const groupedB = makeSheet('x', 'Three', [['p0', screen('a')], ['p1', screen('b')], ['p2', screen('c')]], branch('row', [50, 50], [group(['p0', 'p1'], 'p1'), group(['p2'])]));

    expect(sameProjection(projectionOf(base), projectionOf(noisy))).toBe(true);
    expect(sameProjection(projectionOf(groupedA), projectionOf({ ...groupedB, selectedPaneId: 'p1' }))).toBe(true);
    expect(sameProjection(projectionOf(base), projectionOf(resized))).toBe(false);
    expect(sameProjection(projectionOf(base), projectionOf(moved))).toBe(false);
    expect(sameProjection(projectionOf(base), projectionOf(edited))).toBe(false);
  });

  function stateForTab(sheet: Sheet, linkSheet?: Sheet): TabsState {
    const board: TabLayoutDoc = { v: sheet.panes.length > 4 ? 3 : 2, activeSheetId: sheet.id, sheets: [sheet] };
    let tabs: LiveTabs = { board, closed: [] };
    if (linkSheet) tabs = withLink(tabs, sheet.id, { sheet: linkSheet.id, seen: projectionOf(linkSheet) });
    const shown = { tab: sheet.id, screens: screensOf(sheet), sideIds: sheet.panes.slice(1).flatMap(p => (p.screen ? [p.id] : [])) };
    return { tabs, shown, last: shown };
  }

  it('saves over a 3-pane layout keeping previous by id and keeping stored empty panes only when arrangement is unchanged', () => {
    const savedTree = branch('row', [40, 60], [group(['p0']), branch('column', [50, 50], [group(['p1']), branch('row', [50, 50], [group(['p2']), group(['p3'])])])]);
    const saved = makeSheet('x', 'WithEmpty', [
      ['p0', screen('a'), screen('prev0')],
      ['p1', null, null],
      ['p2', screen('b'), screen('prev2')],
      ['p3', screen('c'), screen('prev3')],
    ], savedTree);
    localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [saved] }));

    // Open in tab (empty p1 dropped), edit p0 query (same arrangement), save over x
    const opened = sheetFromLayout(saved, 't1', hasMenu)!;
    const editedTab: Sheet = { ...opened, panes: opened.panes.map((p, i) => (i === 0 ? { ...p, screen: screen('a', '?v=2') } : p)) };
    const first = changeLayouts({ ...PERSON, hasMenu }, stateForTab(editedTab, saved), { do: 'save' });
    expect(first.answer).toBe('saved');
    const afterSameArr = (JSON.parse(localStorage.getItem(V2_KEY)!) as TabLayoutDoc).sheets[0];
    // Stored empty pane p1 stays and previous is kept by id!
    expect(afterSameArr.panes.map(p => [p.id, p.screen?.menuId ?? null, p.previous?.menuId ?? null])).toEqual([
      ['p0', 'a', 'prev0'], ['p1', null, null], ['p2', 'b', 'prev2'], ['p3', 'c', 'prev3'],
    ]);

    // Undo restores saved
    const undone = changeLayouts({ ...PERSON, hasMenu }, stateForTab(editedTab, afterSameArr), { do: 'undo', step: first.undo! });
    expect(undone.answer).toBe('saved');
    expect((JSON.parse(localStorage.getItem(V2_KEY)!) as TabLayoutDoc).sheets[0]).toEqual(saved);

    // Now change arrangement (resize) and save over x -> stored empty pane p1 is dropped, previous kept by id!
    const resizedBoard = setTree({ v: 2, activeSheetId: 't1', sheets: [opened] }, 't1', { ...(opened.tree as Extract<LayoutNode, { type: 'branch' }>), sizes: [60, 20, 20] });
    const resizedTab = resizedBoard.sheets[0];
    const second = changeLayouts({ ...PERSON, hasMenu }, stateForTab(resizedTab, saved), { do: 'save' });
    expect(second.answer).toBe('saved');
    const afterDiffArr = (JSON.parse(localStorage.getItem(V2_KEY)!) as TabLayoutDoc).sheets[0];
    expect(afterDiffArr.panes.map(p => [p.id, p.screen?.menuId ?? null, p.previous?.menuId ?? null])).toEqual([
      ['p0', 'a', 'prev0'], ['p2', 'b', 'prev2'], ['p3', 'c', 'prev3'],
    ]);
    expect(afterDiffArr.tree.type === 'branch' && afterDiffArr.tree.sizes).toEqual([60, 20, 20]);
  });

  it.each<{ name: string; order: string[]; moved: string; previous: string | null }>([
    { name: 'two panes that changed places', order: ['p1', 'p0', 'p2'], moved: 'p1', previous: 'prev1' },
    { name: 'a pane that was closed and opened again elsewhere', order: ['p0', 'p2', 'new'], moved: 'new', previous: null },
  ])('saves $name where the tab shows them, though the shape of the arrangement is the same', ({ order, moved: movedId, previous }) => {
    const saved = makeSheet('x', 'Places', [['p0', screen('a')], ['p1', screen('b'), screen('prev1')], ['p2', screen('c')]], branch('row', [40, 30, 30], [group(['p0']), group(['p1']), group(['p2'])]));
    localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [saved] }));
    const opened = sheetFromLayout(saved, 't1', hasMenu)!;
    const moved: Sheet = {
      ...opened,
      panes: [opened.panes[0], opened.panes[2], { ...opened.panes[1], id: movedId }],
      tree: branch('row', [40, 30, 30], order.map(id => group([id]))),
    };
    expect(changeLayouts({ ...PERSON, hasMenu }, stateForTab(moved, saved), { do: 'save' }).answer).toBe('saved');
    const after = (JSON.parse(localStorage.getItem(V2_KEY)!) as TabLayoutDoc).sheets[0];
    expect(sameProjection(projectionOf(after), projectionOf(moved))).toBe(true);
    expect(after.panes.find(({ id }) => id === movedId)).toEqual({ id: movedId, screen: screen('b'), previous: previous && screen(previous) });
  });

  it('save-as writes v3 for five or more screens, and refuses conflict or removed panes on save', () => {
    const base = threeSheet();
    localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [base] }));

    // Save-as 5-pane tab writes v:3
    const five = makeSheet('t5', '', [
      ['p0', screen('a')], ['p1', screen('b')], ['p2', screen('c')], ['p3', screen('d')], ['p4', screen('e')],
    ]);
    const savedAs = changeLayouts({ ...PERSON, hasMenu }, stateForTab(five), { do: 'save-as', name: 'Five' });
    expect(savedAs.answer).toBe('saved');
    const storedBoard = JSON.parse(localStorage.getItem(V2_KEY)!) as TabLayoutDoc;
    expect(storedBoard.v).toBe(3);
    expect(storedBoard.sheets.at(-1)!.panes).toHaveLength(5);

    // Conflict when another window resized x
    const opened = sheetFromLayout(base, 't1', hasMenu)!;
    const edited = { ...opened, panes: opened.panes.map((p, i) => (i === 0 ? { ...p, screen: screen('a', '?v=9') } : p)) };
    const elsewhere = threeSheet([70, 30], [50, 50]);
    localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [elsewhere] }));
    const state = stateForTab(edited, base);
    expect(layoutOfTab(state.tabs!, 't1', { v: 2, activeSheetId: 'x', sheets: [elsewhere] })?.elsewhere).toBe(true);
    expect(changeLayouts({ ...PERSON, hasMenu }, state, { do: 'save' }).answer).toBe('conflict');

    // Removed pane in stored layout -> 'removed' refusal as today
    const withRemoved = makeSheet('x', 'Three', [['p0', screen('a')], ['p1', screen('lost')], ['p2', screen('c')]], tree3());
    localStorage.setItem(V2_KEY, JSON.stringify({ v: 2, activeSheetId: 'x', sheets: [withRemoved] }));
    expect(changeLayouts({ ...PERSON, hasMenu }, stateForTab(edited, withRemoved), { do: 'save' }).answer).toBe('removed');
  });

  it('keeps an untouched tab of two screens starting from showTab without Projection.tree', () => {
    const doc = showTab(startTabs(null, { tab: 'a', screens: [screen('a')] }), { tab: 'a', screens: [screen('a'), screen('b')], sideIds: ['side'] });
    expect(projectionOf(doc.board.sheets[0]).tree).toBeUndefined();
  });
});
