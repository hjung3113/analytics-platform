import { act, renderHook } from '@testing-library/react';
import { cellOf, type PaneScreen } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from '../layout/dockTree';
import { MAX_GROUPS, type LayoutNode, type Sheet, type TabLayoutDoc } from '../layout/model';
import { resetTabLayoutSessionsForTests } from '../layout/session';
import {
  closeTab,
  dockSheetOf,
  isPlainPair,
  projectionOf,
  returnTab,
  screensOf,
  setKeyOf,
  shareOf,
  sheetFromLayout,
  showTab,
  sideIdsOf,
  startTabs,
  withLink,
  withShare,
  withTree,
  type LiveTabs,
  type ShownTab,
} from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests, useLiveTabs } from '../liveTabsSession';
import { changeLayouts, layoutOfTab } from '../savedLayouts';
import { registry } from './test-support';
import { readStoredPairArrangement } from '../storedArrangement';
import { planMove, type MenuFacts } from '../tabMoves';

/** Per-set arrangements of a live tab (#4523 PR 2): one arrangement per set of pane ids, no parked empty panes. */
const OWNER = 'https://site.example/ u1';
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const BOARD_KEY = 'platform:board:v2:u1';
const screen = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const group = (active: string, ...others: string[]): LayoutNode => ({ type: 'group', panes: [active, ...others], active });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });
const tabOf = (tabs: LiveTabs, id = 't') => tabs.board.sheets.find(sheet => sheet.id === id)!;
const entry = (sides: [id: string, menu: string][], first = 'a', tab = 't'): ShownTab => ({
  tab,
  screens: [screen(first), ...sides.map(([, menu]) => screen(menu))],
  ...(sides.length > 0 ? { sideIds: sides.map(([id]) => id) } : {}),
});
const show = (tabs: LiveTabs, sides: [id: string, menu: string][], first = 'a', tab = 't') => showTab(tabs, entry(sides, first, tab));
const start = (sides: [id: string, menu: string][] = [], first = 'a', tab = 't') => startTabs(null, entry(sides, first, tab));
const roundTrip = (tabs: LiveTabs): LiveTabs => {
  const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
  act(() => { result.current.update(() => tabs); });
  unmount();
  resetLiveTabsForTests();
  const reloaded = renderHook(() => useLiveTabs(OWNER, registry));
  const next = reloaded.result.current.tabs!;
  reloaded.unmount();
  return next;
};
const storeRaw = (value: object): LiveTabs | null => {
  sessionStorage.setItem(liveTabsKey(OWNER), JSON.stringify({ v: 1, ...value }));
  resetLiveTabsForTests();
  const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
  const loaded = result.current.tabs;
  unmount();
  return loaded;
};
const treeIds = (tree: LayoutNode) => groupsOf(tree).flatMap(g => g.panes);

beforeEach(() => { vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { resetLiveTabsForTests(); resetTabLayoutSessionsForTests(); vi.unstubAllGlobals(); });

describe('one arrangement per set of screens (#4523)', () => {
  it('A/B at 70, B closed, C opened and set to 30, Back twice to A/B: 70; Forward again to A/C: 30', () => {
    let doc = start([['b', 'mb']]);
    doc = withShare(doc, 't', 70);
    doc = show(doc, []);
    doc = show(doc, [['c', 'mc']]);
    doc = withShare(doc, 't', 30);

    // Back twice: A/C -> A -> A/B
    doc = show(doc, []);
    doc = show(doc, [['b', 'mb']]);
    expect(shareOf(tabOf(doc))).toBe(70);

    // Forward twice: A/B -> A -> A/C
    doc = show(doc, []);
    doc = show(doc, [['c', 'mc']]);
    expect(shareOf(tabOf(doc))).toBe(30);
  });

  it('A/B at 70, B replaced by D: D has B cell and share; D set to 40; Back to A/B: 70', () => {
    let doc = withShare(start([['b', 'mb']]), 't', 70);
    const p0 = tabOf(doc).panes[0].id;
    doc = show(doc, [['b~d', 'md']]);
    expect(shareOf(tabOf(doc))).toBe(70);
    expect(tabOf(doc).tree).toEqual(branch('row', [70, 30], group(p0), group('b~d')));

    doc = withShare(doc, 't', 40);
    expect(shareOf(tabOf(doc))).toBe(40);

    doc = show(doc, [['b', 'mb']]);
    expect(shareOf(tabOf(doc))).toBe(70);
    expect(tabOf(doc).tree).toEqual(branch('row', [70, 30], group(p0), group('b')));
  });

  it('two screens replaced in one move stand in their own cells, and one that closes in that move leaves the others there', () => {
    let doc = start([['b', 'mb'], ['c', 'mc'], ['e', 'me']]);
    const p0 = tabOf(doc).panes[0].id;
    doc = withTree(doc, 't', branch('row', [20, 30, 50], group('b'), branch('column', [35, 65], group(p0), group('e')), group('c')));

    doc = show(doc, [['c~2', 'mc'], ['b~2', 'mb']]);
    expect(groupsOf(tabOf(doc).tree).map(({ panes }) => panes)).toEqual([['b~2'], [p0], ['c~2']]);
  });

  it('keeps the remembered arrangements when the id of the first pane gives way to a side screen', () => {
    let doc = withShare(start([['b', 'mb']]), 't', 70);
    // A saved layout can give the first screen the id of a side screen.
    doc = JSON.parse(JSON.stringify(doc).replaceAll(`"${tabOf(doc).panes[0].id}"`, '"side"')) as LiveTabs;
    // One screen in between, so that the pair is only remembered as the id gives way.
    doc = withShare(show(show(doc, []), [['side~y', 'my']]), 't', 40);
    expect([tabOf(doc).panes[0].id, shareOf(tabOf(doc))]).toEqual(['first', 40]);

    doc = show(doc, [['b', 'mb']]);
    expect(tabOf(doc).tree).toEqual(branch('row', [70, 30], group('first'), group('b')));
  });

  it('A/B/C rearranged and resized; C closed; A/B set; Back restores A/B/C shape, sizes and front tab, Forward keeps A/B', () => {
    let doc = start([['b', 'mb'], ['c', 'mc']]);
    const p0 = tabOf(doc).panes[0].id;
    const customThree: LayoutNode = branch('row', [35, 65], { type: 'group', panes: [p0, 'b'], active: 'b' }, group('c'));
    doc = withTree(doc, 't', customThree);
    expect(tabOf(doc).tree).toEqual(customThree);

    // Close C -> A/B, then set A/B to 62/38
    doc = show(doc, [['b', 'mb']]);
    expect(tabOf(doc).panes.map(p => p.id)).toEqual([p0, 'b']);
    doc = withTree(doc, 't', branch('row', [62, 38], group(p0), group('b')));
    expect(shareOf(tabOf(doc))).toBe(62);

    // Back to A/B/C: own shape, sizes and front tab ('b')
    doc = show(doc, [['b', 'mb'], ['c', 'mc']]);
    expect(tabOf(doc).tree).toEqual(customThree);
    expect(tabOf(doc).selectedPaneId).toBe('b');

    // Forward to A/B: keeps its own 62/38
    doc = show(doc, [['b', 'mb']]);
    expect(shareOf(tabOf(doc))).toBe(62);
    expect(tabOf(doc).tree).toEqual(branch('row', [62, 38], group(p0), group('b')));
  });

  it('keeps two stacked screens stacked on replacement, and keeps the tree when sides arrive in another order', () => {
    let doc = start([['b', 'mb']]);
    const p0 = tabOf(doc).panes[0].id;
    const stacked = branch('column', [35, 65], group(p0), group('b'));
    doc = withTree(doc, 't', stacked);

    doc = show(doc, [['b~d', 'md']]);
    expect(tabOf(doc).tree).toEqual(branch('column', [35, 65], group(p0), group('b~d')));

    // Same set in another order: same tree, panes in the entry's order
    let three = start([['b', 'mb'], ['c', 'mc']]);
    const p0Three = tabOf(three).panes[0].id;
    const treeBefore = tabOf(three).tree;
    three = show(three, [['c', 'mc'], ['b', 'mb']]);
    expect(tabOf(three).tree).toEqual(treeBefore);
    expect(tabOf(three).panes.map(p => p.id)).toEqual([p0Three, 'c', 'b']);
    expect(screensOf(tabOf(three)).map(s => s.menuId)).toEqual(['a', 'mc', 'mb']);
  });

  it('opens a new side on the right after three closed sides (defect 3.4)', () => {
    let doc = start([['s1', 'm1'], ['s2', 'm2'], ['s3', 'm3']]);
    const p0 = tabOf(doc).panes[0].id;
    doc = show(doc, [['s2', 'm2'], ['s3', 'm3']]);
    doc = show(doc, [['s3', 'm3']]);
    doc = show(doc, []);
    doc = show(doc, [['s4', 'm4']]);
    const sheet = tabOf(doc);
    expect(sheet.panes.map(p => p.id)).toEqual([p0, 's4']);
    expect(isPlainPair(sheet)).toBe(true);
    expect(dockSheetOf(sheet)).toBeNull();
    expect(sheet.tree).toEqual(branch('row', [50, 50], group(p0), group('s4')));
  });

  it('keeps the last pair ratio across close and reopen with a new id, and across a reload', () => {
    let doc = withShare(start([['s1', 'm1']]), 't', 68);
    doc = show(doc, []);
    doc = show(doc, [['s2', 'm2']]);
    expect(shareOf(tabOf(doc))).toBe(68);

    // Resize A/s2 to 34 while gridMemory still has 68 -> reload must keep 34, not 68
    doc = withShare(doc, 't', 34);
    doc = roundTrip(doc);
    expect(shareOf(tabOf(doc))).toBe(34);

    // Close s2, reload, open s3 -> inherits 34
    doc = show(doc, []);
    doc = roundTrip(doc);
    doc = show(doc, [['s3', 'm3']]);
    expect(shareOf(tabOf(doc))).toBe(34);
  });

  it('keeps at most 10 sets with the shown one: on the eleventh set the oldest is gone and the shown one is kept', () => {
    let doc = start([]);
    for (let i = 1; i <= 11; i += 1) {
      doc = show(doc, [[`s${i}`, `m${i}`]]);
      doc = withShare(doc, 't', 20 + i * 5); // s1: 25, s2: 30, ..., s11: 75
    }
    const sheet = tabOf(doc);
    expect(shareOf(sheet)).toBe(75);
    expect(sheet.arrangements).toHaveLength(9);

    // s2 is still remembered (30); check before evicting it
    const toS2 = show(doc, [['s2', 'm2']]);
    expect(shareOf(tabOf(toS2))).toBe(30);

    // s1 was evicted: going from 1 screen to s1 gets the last pair ratio (75), not s1's old 25
    const toS1 = show(show(doc, []), [['s1', 'm1']]);
    expect(shareOf(tabOf(toS1))).toBe(75);
  });

  describe('stored lists (legacy parked panes and unreadable arrangements)', () => {
    it.each<[string, LayoutNode, readonly string[], readonly string[], LayoutNode]>([
      ['the group of a closed side screen', group('s1', 'p0'), ['s1'], ['s1'], group('s1', 'p0')],
      ['three screens after both side screens closed', branch('row', [30, 70], group('p0'), group('s2', 's1')), ['s1', 's2'], ['s1', 's2'], branch('row', [30, 70], group('p0'), group('s2', 's1'))],
      ['one of two closed side screens', branch('column', [30, 70], group('p0'), group('s2', 's1')), ['s1', 's2'], ['s1'], branch('column', [30, 70], group('p0'), group('s1'))],
    ])('gives back the arrangement that main kept with an empty pane: %s', (_name, tree, parked, back, expected) => {
      const legacy: Sheet = {
        id: 't1', name: '', selectedPaneId: 'p0', tree,
        panes: [{ id: 'p0', screen: screen('a'), previous: null }, ...parked.map(id => ({ id, screen: null, previous: null }))],
      };
      const loaded = storeRaw({ board: { v: 2, activeSheetId: 't1', sheets: [legacy] }, closed: [] })!;
      expect(loaded.board.sheets[0]!.panes.map(({ id }) => id)).toEqual(['p0']);
      const entry = { tab: 't1', screens: [screen('a'), ...back.map(() => screen('b'))], sideIds: [...back] };
      for (const list of [showTab(loaded, entry), startTabs(loaded, entry)]) expect(list.board.sheets[0]!.tree).toEqual(expected);
    });

    it('drops parked empty panes on read for a plain pair (preserving its share), a dock sheet, and a closed tab', () => {
      const legacyPlainPair: Sheet = {
        id: 'pair',
        name: '',
        panes: [
          { id: 'p0', screen: screen('a'), previous: null },
          { id: 's1', screen: screen('b'), previous: null },
          { id: 's2', screen: null, previous: null },
        ],
        selectedPaneId: 'p0',
        tree: branch('row', [50, 50], group('p0'), branch('column', [50, 50], group('s1'), group('s2'))),
        gridMemory: { '1x2': { columns: [66, 34], rows: [[100], [100]], collapsed: [] } },
      };
      const legacyDock: Sheet = {
        id: 'dock',
        name: '',
        panes: [
          { id: 'p0', screen: screen('a'), previous: null },
          { id: 's1', screen: screen('b'), previous: null },
          { id: 's2', screen: screen('c'), previous: null },
          { id: 's3', screen: null, previous: null },
        ],
        selectedPaneId: 'p0',
        tree: branch('row', [40, 60], group('p0'), branch('column', [30, 30, 40], group('s1'), group('s2'), group('s3'))),
      };
      const legacyClosed: Sheet = {
        id: 'gone',
        name: 'Old',
        panes: [
          { id: 'p0', screen: screen('a'), previous: null },
          { id: 's1', screen: screen('b'), previous: null },
          { id: 's2', screen: null, previous: null },
        ],
        selectedPaneId: 'p0',
        tree: branch('row', [50, 50], group('p0'), branch('column', [50, 50], group('s1'), group('s2'))),
        gridMemory: { '1x2': { columns: [72, 28], rows: [[100], [100]], collapsed: [] } },
      };
      const loaded = storeRaw({
        board: { v: 2, activeSheetId: 'pair', sheets: [legacyPlainPair, legacyDock] },
        closed: [{ sheet: legacyClosed, index: 1 }],
      });
      expect(loaded).not.toBeNull();

      const pair = tabOf(loaded!, 'pair');
      expect(pair.panes.map(p => p.id)).toEqual(['p0', 's1']);
      expect(isPlainPair(pair)).toBe(true);
      expect(shareOf(pair)).toBe(66);

      const dock = tabOf(loaded!, 'dock');
      expect(dock.panes.map(p => p.id)).toEqual(['p0', 's1', 's2']);
      expect(treeIds(dock.tree).sort()).toEqual(['p0', 's1', 's2']);

      const closed = loaded!.closed[0].sheet;
      expect(closed.panes.map(p => p.id)).toEqual(['p0', 's1']);
      expect(isPlainPair(closed)).toBe(true);
      expect(shareOf(closed)).toBe(72);
    });

    it('drops only unreadable entries of arrangements and keeps the tab and valid entries', () => {
      const valid = branch('row', [70, 30], group('p0'), group('s2'));
      const shownTree = branch('row', [50, 50], group('p0'), group('s1'));
      const badTree = { type: 'branch', dir: 'row', sizes: [60, 60], children: [group('p0'), group('bad')] };
      const noFirst = branch('row', [50, 50], group('s3'), group('s4'));
      const tooManyGroups = branch('row', [20, 20, 20, 20, 20], group('p0'), group('g1'), group('g2'), group('g3'), group('g4'));
      const singlePane = group('p0');
      const duplicateSet = branch('row', [40, 60], group('p0'), group('s2'));
      const sheet = {
        id: 't',
        name: '',
        panes: [
          { id: 'p0', screen: screen('a'), previous: null },
          { id: 's1', screen: screen('b'), previous: null },
        ],
        selectedPaneId: 'p0',
        tree: shownTree,
        arrangements: [badTree, noFirst, tooManyGroups, singlePane, shownTree, valid, duplicateSet],
      };
      const loaded = storeRaw({ board: { v: 2, activeSheetId: 't', sheets: [sheet] }, closed: [] });
      expect(loaded).not.toBeNull();
      const kept = tabOf(loaded!, 't').arrangements;
      expect(kept).toEqual([valid]);
    });
  });

  describe('duplicate, close/reopen, and saved layouts (item 8)', () => {
    const facts: MenuFacts = { startMenuId: 'home', rowOf: () => undefined, addressOf: s => `/${s.menuId}`, canMount: () => true };
    const hasMenu = () => true;

    it('copies arrangements on duplicate and keeps them across close and reopen (and reload)', () => {
      let doc = withShare(start([['b', 'mb']]), 't', 72);
      doc = show(doc, [['c', 'mc']]);
      doc = withShare(doc, 't', 33);
      // Add a second tab so 't' can be closed too
      doc = showTab(doc, { tab: 'other', screens: [screen('other')] });

      const move = planMove({ tabs: doc, shown: entry([['c', 'mc']]), last: null }, { do: 'duplicate', id: 't', newId: 'dup' }, facts);
      const duplicated = move.list(doc)!;
      expect(tabOf(duplicated, 'dup').arrangements).toEqual(tabOf(doc, 't').arrangements);
      const dupBack = show(duplicated, [['b', 'mb']], 'a', 'dup');
      expect(shareOf(tabOf(dupBack, 'dup'))).toBe(72);

      // Close 't', reload, reopen -> keeps arrangements
      const closed = roundTrip(closeTab(duplicated, 't')!.tabs);
      const reopened = returnTab(closed, 't');
      const tBack = show(reopened, [['b', 'mb']], 'a', 't');
      expect(shareOf(tabOf(tBack, 't'))).toBe(72);
    });

    it('neither stores nor compares arrangements in a saved layout, and opens from a layout without any', () => {
      let doc = withShare(start([['b', 'mb']]), 't', 70);
      doc = show(doc, [['c', 'mc']]);
      doc = withShare(doc, 't', 40);
      const shown = entry([['c', 'mc']]);
      const saved = changeLayouts({ userId: 'u1', prefix: 'Sheet', hasMenu, registry }, { tabs: doc, shown, last: shown }, { do: 'save-as', name: 'My Layout' });
      expect(saved.answer).toBe('saved');
      const board = JSON.parse(localStorage.getItem(BOARD_KEY)!) as TabLayoutDoc;
      const storedSheet = board.sheets.at(-1)!;
      expect(storedSheet.arrangements).toBeUndefined();

      // Linked tab is not marked changed even though it holds arrangements
      const linked = saved.list(doc)!;
      expect(layoutOfTab(linked, 't', board)?.changed).toBe(false);

      // Leaving to another set, resizing it, and coming back to A/C at 40 still reports unchanged
      let visited = show(linked, [['d', 'md']]);
      visited = withShare(visited, 't', 65);
      visited = show(visited, [['c', 'mc']]);
      expect(layoutOfTab(visited, 't', board)?.changed).toBe(false);

      // Opening a tab from the saved layout starts without arrangements
      const fromLayout = sheetFromLayout(storedSheet, 'fresh', hasMenu)!;
      expect(fromLayout.arrangements).toBeUndefined();
      // Even if a layout object somehow carried arrangements, sheetFromLayout drops them
      const tainted = { ...storedSheet, arrangements: tabOf(doc).arrangements };
      expect(sheetFromLayout(tainted, 'fresh2', hasMenu)!.arrangements).toBeUndefined();
    });
  });

  describe('addressed arrangement reports and deep stored trees (#4523 A2)', () => {
    const deepNode = (depth: number, leaf: object): object => {
      let node: object = leaf;
      for (let i = 0; i < depth; i += 1) {
        node = { type: 'branch', dir: 'row', sizes: [50, 50], children: [node, { type: 'group', panes: [`d${i}`], active: `d${i}` }] };
      }
      return node;
    };

    it('delivers a dock tree of A/B/C after the list has A/B without changing A/B, and delivers another tab tree to that tab', () => {
      let doc = withShare(start([['b', 'mb']]), 't', 70, 'b');
      const p0 = tabOf(doc).panes[0].id;
      doc = show(doc, [['b', 'mb'], ['c', 'mc']]);
      const initialThree = branch('row', [57, 43], group(p0, 'b'), group('c'));
      doc = withTree(doc, 't', initialThree);
      doc = show(doc, [['b', 'mb']]);
      const abBefore = structuredClone(tabOf(doc).tree);
      expect(shareOf(tabOf(doc))).toBe(70);

      const delivered = branch('row', [65, 35], group(p0, 'b'), group('c'));
      doc = withTree(doc, 't', delivered);
      expect(tabOf(doc).tree).toEqual(abBefore);
      expect(shareOf(tabOf(doc))).toBe(70);

      const back = show(doc, [['b', 'mb'], ['c', 'mc']]);
      expect(tabOf(back).tree).toEqual(delivered);

      // Another tab receives its own tree while 't' is active.
      let two = showTab(doc, { tab: 't2', screens: [screen('x'), screen('y'), screen('z')], sideIds: ['y1', 'z1'] });
      const t2p0 = tabOf(two, 't2').panes[0].id;
      two = showTab(two, { tab: 't', screens: [screen('a'), screen('b')], sideIds: ['b'] });
      const t2Tree = branch('row', [33, 67], group(t2p0, 'y1'), group('z1'));
      two = withTree(two, 't2', t2Tree);
      expect(tabOf(two, 't').tree).toEqual(abBefore);
      expect(tabOf(two, 't2').tree).toEqual(t2Tree);
    });

    it('updates the last plain-pair ratio even when the report arrives for a pair that is no longer shown', () => {
      let doc = withShare(start([['b', 'mb']]), 't', 70, 'b');
      doc = show(doc, []);
      // Late resize for A/B while A is alone -> updates remembered A/B AND the ratio for a new pair.
      doc = withShare(doc, 't', 42, 'b');
      expect(tabOf(doc).panes).toHaveLength(1);
      const nextPair = show(doc, [['c', 'mc']]);
      expect(shareOf(tabOf(nextPair))).toBe(42);
    });

    it('writes a pair resize to the remembered pair after first-screen promotion', () => {
      const initial = start([['b', 'mb']]);
      const first = tabOf(initial).panes[0].id;
      const promoted = showTab(initial, { tab: 't', first: 'b', screens: [screen('mb')] });
      const resized = withShare(promoted, 't', 61, [first, 'b']);
      expect(tabOf(resized).tree).toEqual(tabOf(promoted).tree);
      expect(shareOf(tabOf(show(resized, [['b', 'mb']])))).toBe(61);
      expect(withShare(resized, 't', 62, [first, 'evicted'])).toBe(resized);
    });

    it('ignores reports for an unknown tab, a set without the first pane, or an invalid tree', () => {
      const doc = start([['b', 'mb'], ['c', 'mc']]);
      const p0 = tabOf(doc).panes[0].id;
      // Unknown tab
      expect(withTree(doc, 'missing', branch('row', [40, 60], group(p0), group('b')))).toBe(doc);
      expect(withShare(doc, 'missing', 40, 'b')).toBe(doc);
      // Set without first pane
      expect(withTree(doc, 't', branch('row', [40, 60], group('b'), group('c')))).toBe(doc);
      expect(withShare(doc, 't', 40, p0)).toBe(doc);
      expect(withShare(doc, 't', 40, '')).toBe(doc);
      // Invalid trees (bad sizes, duplicate pane, > MAX_GROUPS)
      expect(withTree(doc, 't', branch('row', [0, 100], group(p0), group('b')))).toBe(doc);
      expect(withTree(doc, 't', branch('row', [50, 50], group(p0), group(p0)))).toBe(doc);
      expect(withTree(doc, 't', branch('row', [20, 20, 20, 20, 20], group(p0), group('b'), group('c'), group('d'), group('e')))).toBe(doc);
      expect(withShare(doc, 't', 0, 'b')).toBe(doc);
      expect(withShare(doc, 't', 100, 'b')).toBe(doc);
    });

    it('keeps the ten-set limit and the shown set when an eleventh set arrives through a late report', () => {
      let doc = start([['s1', 'm1']]);
      const p0 = tabOf(doc).panes[0].id;
      for (let i = 1; i <= 10; i += 1) {
        doc = show(doc, [[`s${i}`, `m${i}`]]);
        doc = withShare(doc, 't', 30 + i, `s${i}`);
      }
      const shownTree = structuredClone(tabOf(doc).tree);
      expect(tabOf(doc).arrangements).toHaveLength(9);

      const eleventh = branch('row', [62, 38], group(p0), group('s11'));
      doc = withTree(doc, 't', eleventh);
      expect(tabOf(doc).tree).toEqual(shownTree);
      expect(tabOf(doc).arrangements).toHaveLength(9);
      expect(tabOf(doc).arrangements!.at(-1)).toEqual(eleventh);
      // Oldest set s1 was evicted, s2..s9 remain, s11 is latest
      expect(tabOf(doc).arrangements!.some(t => treeIds(t).includes('s1'))).toBe(false);
      expect(tabOf(doc).arrangements!.some(t => treeIds(t).includes('s2'))).toBe(true);
    });

    it('drops a 6,000-deep remembered tree or link without losing the other tab or good entries', () => {
      let doc = withShare(start([['b', 'mb']]), 't', 70, 'b');
      doc = show(doc, [['c', 'mc']]);
      doc = showTab(doc, { tab: 't2', screens: [screen('x')] });
      const p0 = tabOf(doc, 't').panes[0].id;
      const goodArr = tabOf(doc, 't').arrangements![0];

      const tooDeepArr = deepNode(6000, { type: 'group', panes: [p0, 'z'], active: p0 });
      const tainted = {
        ...doc,
        board: {
          ...doc.board,
          sheets: doc.board.sheets.map((s, index) => (index === 0 ? { ...s, arrangements: [goodArr, tooDeepArr] } : s)),
        },
        links: [
          { tab: 't', sheet: 'good-layout', seen: { screens: [screen('a'), screen('mc')], share: 50 } },
          { tab: 't2', sheet: 'deep-layout', seen: { screens: [screen('x'), screen('y')], share: 50, tree: deepNode(6000, { type: 'group', panes: [0, 1] }) } },
        ],
      };

      const loaded = storeRaw(tainted);
      expect(loaded).not.toBeNull();
      expect(loaded!.board.sheets.map(s => s.id)).toEqual(['t', 't2']);
      expect(tabOf(loaded!, 't').arrangements).toEqual([goodArr]);
      expect(loaded!.links?.map(l => l.sheet)).toEqual(['good-layout']);
    });
  });

  describe('seeded generated model test', () => {
    it('matches the plain set -> last arrangement model across random history, edits and reloads', () => {
      const rand = mulberry32(45232026);
      const pickInt = (max: number) => Math.floor(rand() * max);

      let nextId = 1;
      const newSide = (over?: string): [string, string] => {
        const n = nextId++;
        return [over === undefined ? `s${n}` : `${cellOf(over)}~${n}`, `m${n}`];
      };

      let history: ShownTab[] = [entry([])];
      let cursor = 0;
      let doc = startTabs(null, history[0]);
      const p0 = tabOf(doc).panes[0].id;

      // Plain model: ordered map from setKey -> last arrangement left in (oldest first, max 10 including shown)
      const model = new Map<string, LayoutNode>();
      const recordTree = (key: string, tree: LayoutNode, inPlace = false) => {
        if (inPlace && model.has(key)) {
          model.set(key, structuredClone(tree));
          return;
        }
        model.delete(key);
        model.set(key, structuredClone(tree));
        while (model.size > 10) {
          const oldest = model.keys().next().value!;
          model.delete(oldest);
        }
      };
      const recordModel = (sheet: Sheet) => {
        if (sheet.panes.length <= 1) return;
        recordTree(setKeyOf(sheet.panes.map(p => p.id)), sheet.tree);
      };

      const assertInvariants = (currentEntry: ShownTab, stepName: string) => {
        const sheet = tabOf(doc);
        const expectedSideIds = currentEntry.sideIds ?? [];
        expect(sheet.panes.map(p => p.id), `${stepName}: panes ids`).toEqual([p0, ...expectedSideIds]);
        expect(screensOf(sheet), `${stepName}: screens`).toEqual(currentEntry.screens);
        expect(treeIds(sheet.tree).sort(), `${stepName}: tree ids`).toEqual([p0, ...expectedSideIds].sort());
        expect(groupsOf(sheet.tree).length, `${stepName}: groups <= MAX_GROUPS`).toBeLessThanOrEqual(MAX_GROUPS);
        const shownKey = setKeyOf(sheet.panes.map(p => p.id));
        const arr = sheet.arrangements ?? [];
        const seen = new Set<string>();
        for (const tree of arr) {
          const key = setKeyOf(treeIds(tree));
          expect(key, `${stepName}: shown set not in arrangements`).not.toBe(shownKey);
          expect(seen.has(key), `${stepName}: no duplicate set`).toBe(false);
          seen.add(key);
        }
        expect(arr.length, `${stepName}: arrangements cap`).toBeLessThanOrEqual(sheet.panes.length > 1 ? 9 : 10);
      };

      let backToChangedSet = 0;
      let storeAndRead = 0;
      let lateReports = 0;

      for (let step = 0; step < 220; step += 1) {
        const currentEntry = history[cursor];
        const currentSides = (currentEntry.sideIds ?? []).map((id, i): [string, string] => [id, currentEntry.screens[i + 1].menuId]);
        const currentKey = setKeyOf([p0, ...currentSides.map(([id]) => id)]);
        const action = pickInt(10);

        if (action === 0 && currentSides.length < 7) {
          // Open new side
          const next = entry([...currentSides, newSide()]);
          history = [...history.slice(0, cursor + 1), next];
          cursor += 1;
          doc = showTab(doc, next);
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} open`);
        } else if (action === 1 && currentSides.length > 0) {
          // Close a random side
          const drop = pickInt(currentSides.length);
          const next = entry(currentSides.filter((_, i) => i !== drop));
          const nextKey = setKeyOf([p0, ...(next.sideIds ?? [])]);
          const expected = next.screens.length > 1 ? model.get(nextKey) : undefined;
          history = [...history.slice(0, cursor + 1), next];
          cursor += 1;
          doc = showTab(doc, next);
          if (expected) expect(tabOf(doc).tree, `step ${step} close->known`).toEqual(expected);
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} close`);
        } else if (action === 2 && currentSides.length > 0) {
          // Replace a random side
          const at = pickInt(currentSides.length);
          const nextSides = currentSides.map((pair, i) => (i === at ? newSide(pair[0]) : pair));
          const next = entry(nextSides);
          const expected: unknown = JSON.parse(JSON.stringify(tabOf(doc).tree).replaceAll(`"${currentSides[at][0]}"`, `"${nextSides[at][0]}"`));
          history = [...history.slice(0, cursor + 1), next];
          cursor += 1;
          doc = showTab(doc, next);
          expect(tabOf(doc).tree, `step ${step} replaced in its cell`).toEqual(expected);
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} replace`);
        } else if (action === 3 && currentSides.length >= 2) {
          // Reorder sides (same set)
          const rotated = [...currentSides.slice(1), currentSides[0]];
          const next = entry(rotated);
          const beforeTree = structuredClone(tabOf(doc).tree);
          history = [...history.slice(0, cursor + 1), next];
          cursor += 1;
          doc = showTab(doc, next);
          expect(tabOf(doc).tree, `step ${step} reorder keeps tree`).toEqual(beforeTree);
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} reorder`);
        } else if (action === 4 && cursor > 0) {
          // Back
          cursor -= 1;
          const next = history[cursor];
          const nextKey = setKeyOf([p0, ...(next.sideIds ?? [])]);
          const expected = next.screens.length > 1 ? model.get(nextKey) : undefined;
          doc = showTab(doc, next);
          if (expected && nextKey !== currentKey) {
            backToChangedSet += 1;
            expect(tabOf(doc).tree, `step ${step} back`).toEqual(expected);
          }
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} back`);
        } else if (action === 5 && cursor < history.length - 1) {
          // Forward
          cursor += 1;
          const next = history[cursor];
          const nextKey = setKeyOf([p0, ...(next.sideIds ?? [])]);
          const expected = next.screens.length > 1 ? model.get(nextKey) : undefined;
          doc = showTab(doc, next);
          if (expected) expect(tabOf(doc).tree, `step ${step} forward`).toEqual(expected);
          recordModel(tabOf(doc));
          assertInvariants(next, `step ${step} forward`);
        } else if (action === 6 && currentSides.length >= 1) {
          // Resize: model takes what was requested, not what the code returned.
          const sheet = tabOf(doc);
          const share = 20 + pickInt(60);
          if (isPlainPair(sheet) && sheet.tree.type === 'branch') {
            const expected: LayoutNode = { ...sheet.tree, sizes: [share, 100 - share] };
            doc = withShare(doc, 't', share, currentSides[0][0]);
            expect(tabOf(doc).tree, `step ${step} resize plain pair`).toEqual(expected);
            recordTree(currentKey, expected);
          } else if (sheet.tree.type === 'branch' && sheet.tree.children.length === 2) {
            const expected: LayoutNode = { ...sheet.tree, sizes: [share, 100 - share] };
            doc = withTree(doc, 't', expected);
            expect(tabOf(doc).tree, `step ${step} resize branch`).toEqual(expected);
            recordTree(currentKey, expected);
          }
          assertInvariants(currentEntry, `step ${step} resize`);
        } else if (action === 7 && currentSides.length >= 1) {
          // Rearrange: model takes the requested tree directly.
          const ids = [p0, ...currentSides.map(([id]) => id)];
          const mode = pickInt(3);
          const share = 25 + pickInt(50);
          let nextTree: LayoutNode;
          if (mode === 0) {
            const active = ids[pickInt(ids.length)];
            nextTree = { type: 'group', panes: ids, active };
          } else if (mode === 1) {
            nextTree = branch('column', [share, 100 - share], group(ids[0]), { type: 'group', panes: ids.slice(1), active: ids.at(-1)! });
          } else {
            nextTree = branch('row', [share, 100 - share], { type: 'group', panes: ids.slice(1), active: ids[1] }, group(ids[0]));
          }
          doc = withTree(doc, 't', nextTree);
          expect(tabOf(doc).tree, `step ${step} rearrange`).toEqual(nextTree);
          recordTree(currentKey, nextTree);
          assertInvariants(currentEntry, `step ${step} rearrange`);
        } else if (action === 8) {
          // Store and read back: compare shown tree to the model too.
          doc = roundTrip(doc);
          storeAndRead += 1;
          if (currentSides.length >= 1) {
            expect(tabOf(doc).tree, `step ${step} reload tree`).toEqual(model.get(currentKey));
          }
          assertInvariants(currentEntry, `step ${step} reload`);
        } else if (action === 9) {
          // Late report for a remembered set that is no longer shown.
          const nonShown = [...model.entries()].filter(([key]) => key !== currentKey);
          if (nonShown.length > 0) {
            const [targetKey, prevTree] = nonShown[pickInt(nonShown.length)];
            const ids = treeIds(prevTree);
            const share = 20 + pickInt(60);
            const shownBefore = structuredClone(tabOf(doc).tree);
            const sidesOfTarget = ids.filter(id => id !== p0);
            let delivered: LayoutNode;
            if (sidesOfTarget.length === 1 && pickInt(2) === 0) {
              delivered = branch('row', [share, 100 - share], group(p0), group(sidesOfTarget[0]));
              doc = withShare(doc, 't', share, sidesOfTarget[0]);
            } else {
              delivered = branch('column', [share, 100 - share], group(p0), { type: 'group', panes: sidesOfTarget, active: sidesOfTarget[0] });
              doc = withTree(doc, 't', delivered);
            }
            expect(tabOf(doc).tree, `step ${step} late report leaves shown unchanged`).toEqual(shownBefore);
            recordTree(targetKey, delivered, true);
            lateReports += 1;
            assertInvariants(currentEntry, `step ${step} late report`);
          }
        }
      }

      expect(backToChangedSet).toBeGreaterThan(0);
      expect(storeAndRead).toBeGreaterThan(0);
      expect(lateReports).toBeGreaterThan(0);
    });
  });

  describe('projected arrangements from remembered trees (#4523 E3)', () => {
    const otherTab = (): Sheet => ({
      id: 'other',
      name: '',
      panes: [{ id: 'op0', screen: screen('other'), previous: null }],
      selectedPaneId: 'op0',
      tree: group('op0'),
    });
    const loadSheet = (sheet: Sheet, closed: boolean): LiveTabs => {
      const raw = closed
        ? { board: { v: 2, activeSheetId: 'other', sheets: [otherTab()] }, closed: [{ sheet, index: 0 }] }
        : { board: { v: sheet.panes.length > 4 ? 3 : 2, activeSheetId: sheet.id, sheets: [sheet] }, closed: [] };
      const loaded = storeRaw(raw);
      expect(loaded).not.toBeNull();
      return loaded!;
    };
    const saveAndReloadRaw = (tabs: LiveTabs): void => {
      sessionStorage.clear();
      resetLiveTabsForTests();
      const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
      act(() => { result.current.update(() => tabs); });
      unmount();
      resetLiveTabsForTests();
    };
    const pairMemory = (share: number) => ({ '1x2': { columns: [share, 100 - share], rows: [[100], [100]], collapsed: [] } });
    const treeA = branch(
      'row',
      [70, 30],
      { type: 'group', panes: ['p0', 'b'], active: 'b' },
      branch('column', [40, 60], group('c'), group('d')),
    );
    const subsetTable: readonly [sides: readonly string[], expected: LayoutNode][] = [
      [[], group('p0')],
      [['b'], { type: 'group', panes: ['p0', 'b'], active: 'b' }],
      [['c'], branch('row', [64, 36], group('p0'), group('c'))],
      [['d'], branch('row', [64, 36], group('p0'), group('d'))],
      [['b', 'c'], branch('row', [70, 30], { type: 'group', panes: ['p0', 'b'], active: 'b' }, group('c'))],
      [['b', 'd'], branch('row', [70, 30], { type: 'group', panes: ['p0', 'b'], active: 'b' }, group('d'))],
      [['c', 'd'], branch('row', [70, 30], group('p0'), branch('column', [40, 60], group('c'), group('d')))],
      [['b', 'c', 'd'], treeA],
    ];
    const sidesOf = (ids: readonly string[]): [string, string][] => ids.map(id => [id, `m-${id}`]);

    describe.each([
      ['open tab', false],
      ['closed tab', true],
    ] as const)('%s', (_label, closed) => {
      it('(a) projects A/B/C from parked A+B (B in front) | column(C, D) at 70/30', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: treeA,
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
            { id: 'd', screen: null, previous: null },
          ],
        };
        const loaded = loadSheet(legacy, closed);
        const next = show(loaded, [['b', 'mb'], ['c', 'mc']], 'a', 't1');
        expect(tabOf(next, 't1').tree).toEqual(
          branch('row', [70, 30], { type: 'group', panes: ['p0', 'b'], active: 'b' }, group('c')),
        );
      });

      it('(b) restores 70 for A/B from parked A | column(B, C) at 50/50 with gridMemory 1x2 at 70', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: branch('row', [50, 50], group('p0'), branch('column', [50, 50], group('b'), group('c'))),
          gridMemory: pairMemory(70),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
          ],
        };
        const loaded = loadSheet(legacy, closed);
        const next = show(loaded, [['b', 'mb']], 'a', 't1');
        expect(shareOf(tabOf(next, 't1'))).toBe(70);
        expect(tabOf(next, 't1').tree).toEqual(branch('row', [70, 30], group('p0'), group('b')));
      });

      it('(c) restores 70 for A/B when C closes from shown A | column(B, C) at 50/50 with gridMemory 1x2 at 70', () => {
        const stored: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: branch('row', [50, 50], group('p0'), branch('column', [50, 50], group('b'), group('c'))),
          gridMemory: pairMemory(70),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: screen('mb'), previous: null },
            { id: 'c', screen: screen('mc'), previous: null },
          ],
        };
        const loaded = loadSheet(stored, closed);
        const next = show(loaded, [['b', 'mb']], 'a', 't1');
        expect(shareOf(tabOf(next, 't1'))).toBe(70);
        expect(tabOf(next, 't1').tree).toEqual(branch('row', [70, 30], group('p0'), group('b')));
      });

      it('(d) places s1 into parked s1~2 cell when the entry asks for s1', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: branch('column', [35, 65], group('p0'), group('s1~2')),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 's1~2', screen: null, previous: null },
          ],
        };
        const loaded = loadSheet(legacy, closed);
        const next = show(loaded, [['s1', 'm1']], 'a', 't1');
        expect(tabOf(next, 't1').tree).toEqual(branch('column', [35, 65], group('p0'), group('s1')));
      });

      it('matches the hand-written table for every subset of {b, c, d} with gridMemory 1x2 at 64', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: treeA,
          gridMemory: pairMemory(64),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
            { id: 'd', screen: null, previous: null },
          ],
        };
        for (const [sides, expected] of subsetTable) {
          const loaded = loadSheet(legacy, closed);
          const next = show(loaded, sidesOf(sides), 'a', 't1');
          expect(tabOf(next, 't1').tree, `subset [${sides.join(',')}]`).toEqual(expected);
        }
      });

      it('matches the same table when reaching A/B/C/D, A/B/C, A/B, A/C, A in one list', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: treeA,
          gridMemory: pairMemory(64),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
            { id: 'd', screen: null, previous: null },
          ],
        };
        const byKey = new Map(subsetTable.map(([sides, tree]) => [sides.join(','), tree]));
        let doc = loadSheet(legacy, closed);
        for (const sides of [['b', 'c', 'd'], ['b', 'c'], ['b'], ['c'], []] as const) {
          doc = show(doc, sidesOf(sides), 'a', 't1');
          expect(tabOf(doc, 't1').tree, `step [${sides.join(',')}]`).toEqual(byKey.get(sides.join(',')));
        }
      });

      it('renames the first pane in the remembered old tree when its id gives way', () => {
        const legacy: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'side',
          tree: branch('row', [70, 30], { type: 'group', panes: ['side', 'b'], active: 'b' }, branch('column', [40, 60], group('c'), group('d'))),
          panes: [
            { id: 'side', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
            { id: 'd', screen: null, previous: null },
          ],
        };
        let doc = loadSheet(legacy, closed);
        doc = show(doc, [['side~2', 'ms']], 'a', 't1');
        expect(tabOf(doc, 't1').panes[0].id).toBe('first');
        doc = show(doc, [['b', 'mb'], ['c', 'mc']], 'a', 't1');
        expect(tabOf(doc, 't1').tree).toEqual(
          branch('row', [70, 30], { type: 'group', panes: ['first', 'b'], active: 'b' }, group('c')),
        );
      });

      it('gives back an old arrangement as main had it, and from the next step on follows the rules of this version', () => {
        const legacy: Sheet = {
          id: 't1', name: '', selectedPaneId: 'p0',
          tree: branch('row', [20, 30, 50], group('p0'), group('b'), group('c')),
          panes: [{ id: 'p0', screen: screen('a'), previous: null }, { id: 'b', screen: null, previous: null }, { id: 'c', screen: null, previous: null }],
        };
        const pair = show(loadSheet(legacy, closed), [['b', 'mb']], 'a', 't1');
        expect(shareOf(tabOf(pair, 't1'))).toBeCloseTo(40);
        // Main would give A/C 28.6 here, from the one tree it had. The last pair width is the rule now.
        const next = show(show(pair, [], 'a', 't1'), [['c', 'mc']], 'a', 't1');
        expect(shareOf(tabOf(next, 't1'))).toBeCloseTo(40);
      });

      it('loses no screen and no condition of a stored list of main, whatever steps follow', () => {
        const rand = mulberry32(closed ? 4524 : 4523);
        const ids = ['b', 'c', 'd', 'e'];
        const treeOf = (panes: string[], depth: number): LayoutNode => {
          if (panes.length === 1 || depth === 2 || rand() < 0.2) return { type: 'group', panes, active: panes[Math.floor(rand() * panes.length)] };
          const at = 1 + Math.floor(rand() * (panes.length - 1)), share = 20 + Math.floor(rand() * 60);
          return branch(rand() < 0.5 ? 'row' : 'column', [share, 100 - share], treeOf(panes.slice(0, at), depth + 1), treeOf(panes.slice(at), depth + 1));
        };
        const conditions = (id: string) => screen(`m-${id}`, `?from=${id}&eq=${id}-1`);
        let steps = 0;
        for (let trial = 0; trial < 60; trial += 1) {
          const sides = ids.slice(0, 2 + Math.floor(rand() * 3));
          const parked = sides.filter((_, i) => i === 0 || rand() < 0.6);
          const legacy: Sheet = {
            id: 't1', name: '', selectedPaneId: 'p0', tree: treeOf(['p0', ...sides], 0),
            panes: [{ id: 'p0', screen: screen('a', '?eq=first'), previous: null }, ...sides.map(id => ({ id, screen: parked.includes(id) ? null : conditions(id), previous: null }))],
          };
          let doc = loadSheet(legacy, closed);
          const read = closed ? doc.closed[0].sheet : tabOf(doc, 't1');
          expect(screensOf(read)).toEqual([screen('a', '?eq=first'), ...sides.filter(id => !parked.includes(id)).map(conditions)]);
          expect(read.arrangements).toEqual([legacy.tree]);
          for (let step = 0; step < 6; step += 1, steps += 1) {
            const asked = sides.filter(() => rand() < 0.5);
            const screens = [screen('a', '?eq=first'), ...asked.map(conditions)];
            doc = showTab(doc, { tab: 't1', screens, sideIds: asked });
            const sheet = tabOf(doc, 't1');
            expect(screensOf(sheet)).toEqual(screens);
            expect(treeIds(sheet.tree).sort()).toEqual(['p0', ...asked].sort());
          }
        }
        expect(steps).toBe(360);
      });

      it('storedArrangement returns null (not new) for s1 in a converted three-screen tree, and agrees or returns null across the table', () => {
        const legacyThree: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: branch('column', [30, 70], group('p0'), group('s2', 's1')),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 's1', screen: null, previous: null },
            { id: 's2', screen: null, previous: null },
          ],
        };
        const converted = loadSheet(legacyThree, closed);
        const convertedSheet = closed ? converted.closed[0].sheet : tabOf(converted, 't1');
        expect(convertedSheet.panes.map(p => p.id)).toEqual(['p0']);
        expect(convertedSheet.arrangements).toEqual([legacyThree.tree]);
        saveAndReloadRaw(converted);
        expect(readStoredPairArrangement(OWNER, 't1', 's1')).toBeNull();

        const legacyA: Sheet = {
          id: 't1',
          name: '',
          selectedPaneId: 'p0',
          tree: treeA,
          gridMemory: pairMemory(64),
          panes: [
            { id: 'p0', screen: screen('a'), previous: null },
            { id: 'b', screen: null, previous: null },
            { id: 'c', screen: null, previous: null },
            { id: 'd', screen: null, previous: null },
          ],
        };
        const convertedA = loadSheet(legacyA, closed);
        saveAndReloadRaw(convertedA);
        for (const side of ['b', 'c', 'd', 'z']) {
          const early = readStoredPairArrangement(OWNER, 't1', side);
          const full = tabOf(show(convertedA, [[side, `m-${side}`]], 'a', 't1'), 't1');
          const actualKind = dockSheetOf(full) ? 'dock' : 'pair';
          if (early !== null) {
            if (early.kind === 'new') expect(actualKind, `side=${side}`).toBe('pair');
            else if (early.kind === 'pair') expect([actualKind, shareOf(full)], `side=${side}`).toEqual(['pair', early.share]);
            else expect(actualKind, `side=${side}`).toBe('dock');
          }
        }
      });
    });
  });
});
