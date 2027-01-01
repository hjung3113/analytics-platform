import { act, renderHook } from '@testing-library/react';
import type { PaneScreen } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from '../../board/boardDockTree';
import type { LayoutNode, Sheet } from '../../board/boardModel';
import { closeTab, dockSheetOf, MAX_LIVE_TABS, shareOf, showTab, startTabs, withShare, withTree, type LiveTabs, type ShownTab } from '../liveTabs';
import { liveTabsKey, resetLiveTabsForTests, useLiveTabs } from '../liveTabsSession';
import { readStoredPairArrangement, type StoredPairArrangement } from '../storedArrangement';
import { registry } from './test-support';

const OWNER = 'https://site.example/ u1';
const screen = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '?v=1' });
const group = (active: string, ...others: string[]): LayoutNode => ({ type: 'group', panes: [active, ...others], active });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });

const entry = (tab: string, sides: readonly [id: string, menu: string][]): ShownTab => ({
  tab,
  screens: [screen('a'), ...sides.map(([, menu]) => screen(menu))],
  ...(sides.length > 0 ? { sideIds: sides.map(([id]) => id) } : {}),
});

/** Deterministic PRNG (Mulberry32) so generated agreement cases are repeatable. */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const treePaneIds = (tree: LayoutNode): string[] => groupsOf(tree).flatMap(g => g.panes);

function writeAndReadFull(tabs: LiveTabs): LiveTabs {
  const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
  act(() => { result.current.update(() => tabs); });
  unmount();
  resetLiveTabsForTests();
  const reloaded = renderHook(() => useLiveTabs(OWNER, registry));
  const loaded = reloaded.result.current.tabs!;
  reloaded.unmount();
  return loaded;
}

beforeEach(() => { vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { resetLiveTabsForTests(); vi.unstubAllGlobals(); });

it('8. agrees with liveTabsSession + showTab + shareOf/dockSheetOf across seeded generated open, closed, plain, dock, and remembered sets', () => {
  const rand = mulberry32(4978);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const shares = [22, 30, 33.5, 41.2, 50, 62.5, 70, 78];
  const sidePool: readonly [string, string][] = [['s1', 'b'], ['s2', 'c'], ['s3', 'd'], ['s4', 'e']];

  let plainCount = 0;
  let dockCount = 0;
  let rememberedCount = 0;
  let closedCount = 0;

  for (let trial = 0; trial < 25; trial += 1) {
    const tabIds = ['t1', 't2', 't3', 't4'];
    let doc = startTabs(null, entry('t1', [sidePool[0]]));

    for (const tabId of tabIds) {
      // Open tab and apply several arrangement mutations so both sheet.tree and sheet.arrangements are populated.
      const steps = 4 + Math.floor(rand() * 4);
      for (let step = 0; step < steps; step += 1) {
        const mode = Math.floor(rand() * 5);
        if (mode === 0) {
          // Plain pair at a chosen share.
          const side = pick(sidePool);
          doc = showTab(doc, entry(tabId, [side]));
          doc = withShare(doc, tabId, pick(shares), side[0]);
        } else if (mode === 1) {
          // Stacked (column) pair.
          const side = pick(sidePool);
          doc = showTab(doc, entry(tabId, [side]));
          const firstId = doc.board.sheets.find(s => s.id === tabId)!.panes[0].id;
          const share = pick(shares);
          doc = withTree(doc, tabId, branch('column', [share, 100 - share], group(firstId), group(side[0])));
        } else if (mode === 2) {
          // Swapped row pair (side on the left).
          const side = pick(sidePool);
          doc = showTab(doc, entry(tabId, [side]));
          const firstId = doc.board.sheets.find(s => s.id === tabId)!.panes[0].id;
          const share = pick(shares);
          doc = withTree(doc, tabId, branch('row', [share, 100 - share], group(side[0]), group(firstId)));
        } else if (mode === 3) {
          // Grouped pair (tabs in one group).
          const side = pick(sidePool);
          doc = showTab(doc, entry(tabId, [side]));
          const firstId = doc.board.sheets.find(s => s.id === tabId)!.panes[0].id;
          doc = withTree(doc, tabId, rand() < 0.5 ? group(firstId, side[0]) : group(side[0], firstId));
        } else {
          // Three screens or single screen to push previous 2-screen sets into sheet.arrangements.
          doc = showTab(doc, rand() < 0.5 ? entry(tabId, []) : entry(tabId, [sidePool[0], sidePool[1]]));
        }
      }
    }

    // Close one or two tabs so closed tabs are also checked.
    const toClose = rand() < 0.5 ? ['t4'] : ['t3', 't4'];
    for (const tabId of toClose) {
      const closed = closeTab(doc, tabId);
      if (closed) doc = closed.tabs;
    }

    const loaded = writeAndReadFull(doc);
    const allSheets: { sheet: Sheet; isClosed: boolean }[] = [
      ...loaded.board.sheets.map(sheet => ({ sheet, isClosed: false })),
      ...loaded.closed.map(({ sheet }) => ({ sheet, isClosed: true })),
    ];

    for (const { sheet, isClosed } of allSheets) {
      const firstId = sheet.panes[0].id;
      const candidates: { tree: LayoutNode; remembered: boolean }[] = [
        { tree: sheet.tree, remembered: false },
        ...(sheet.arrangements ?? []).map(tree => ({ tree, remembered: true })),
      ];

      for (const { tree, remembered } of candidates) {
        const ids = treePaneIds(tree);
        if (ids.length !== 2 || !ids.includes(firstId)) continue;
        const sideId = ids.find(id => id !== firstId)!;

        const shown = showTab(loaded, { tab: sheet.id, screens: [screen('a'), screen('b')], sideIds: [sideId] });
        const active = shown.board.sheets.find(s => s.id === sheet.id)!;
        const expected: StoredPairArrangement = dockSheetOf(active)
          ? { kind: 'dock' }
          : { kind: 'pair', share: shareOf(active) };

        const actual = readStoredPairArrangement(OWNER, sheet.id, sideId);
        expect(actual, `trial=${trial} tab=${sheet.id} side=${sideId} remembered=${remembered} closed=${isClosed}`).toEqual(expected);

        if (expected.kind === 'pair') plainCount += 1;
        else dockCount += 1;
        if (remembered) rememberedCount += 1;
        if (isClosed) closedCount += 1;
      }
    }
  }

  expect(plainCount).toBeGreaterThan(0);
  expect(dockCount).toBeGreaterThan(0);
  expect(rememberedCount).toBeGreaterThan(0);
  expect(closedCount).toBeGreaterThan(0);
});

it('9. agrees with liveTabsSession + showTab on invalid and valid stored trees (#4978 C4)', () => {
  const firstId = 'p0';
  const sideId = 's1';
  const tabId = 't1';
  const baseOnePaneSheet = (arrangements: unknown[]) => ({
    v: 1,
    board: {
      v: 2,
      activeSheetId: tabId,
      sheets: [{
        id: tabId,
        name: '',
        panes: [{ id: firstId, screen: screen('a'), previous: null }],
        selectedPaneId: firstId,
        tree: group(firstId),
        arrangements,
      }],
    },
    closed: [],
  });

  const fullDrawn = (raw: string): StoredPairArrangement => {
    sessionStorage.setItem(liveTabsKey(OWNER), raw);
    resetLiveTabsForTests();
    const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
    const loaded = result.current.tabs;
    unmount();
    const shown = loaded
      ? showTab(loaded, { tab: tabId, screens: [screen('a'), screen('b')], sideIds: [sideId] })
      : startTabs(null, { tab: tabId, screens: [screen('a'), screen('b')], sideIds: [sideId] });
    const active = shown.board.sheets.find(s => s.id === tabId)!;
    return dockSheetOf(active) ? { kind: 'dock' } : { kind: 'pair', share: shareOf(active) };
  };

  const cases: { name: string; raw: string; expectedEarly: StoredPairArrangement | null; expectedDrawn: StoredPairArrangement }[] = [
    {
      name: 'remembered row with invalid sum [30, 30]',
      raw: JSON.stringify(baseOnePaneSheet([{ type: 'branch', dir: 'row', sizes: [30, 30], children: [group(firstId), group(sideId)] }])),
      expectedEarly: null,
      expectedDrawn: { kind: 'pair', share: 50 },
    },
    {
      name: 'remembered group with foreign active id',
      raw: JSON.stringify(baseOnePaneSheet([{ type: 'group', panes: [firstId, sideId], active: 'foreign' }])),
      expectedEarly: null,
      expectedDrawn: { kind: 'pair', share: 50 },
    },
    {
      name: 'remembered branch with bad direction',
      raw: JSON.stringify(baseOnePaneSheet([{ type: 'branch', dir: 'diagonal', sizes: [30, 70], children: [group(firstId), group(sideId)] }])),
      expectedEarly: null,
      expectedDrawn: { kind: 'pair', share: 50 },
    },
    {
      name: 'invalid current tree of this exact pair with a valid remembered tree',
      raw: JSON.stringify({
        v: 1,
        board: {
          v: 2,
          activeSheetId: tabId,
          sheets: [{
            id: tabId,
            name: '',
            panes: [
              { id: firstId, screen: screen('a'), previous: null },
              { id: sideId, screen: screen('b'), previous: null },
            ],
            selectedPaneId: firstId,
            tree: { type: 'branch', dir: 'row', sizes: [30, 30], children: [group(firstId), group(sideId)] },
            arrangements: [branch('row', [40, 60], group(firstId), group(sideId))],
          }],
        },
        closed: [],
      }),
      expectedEarly: null,
      expectedDrawn: { kind: 'pair', share: 50 },
    },
    {
      name: 'invalid remembered tree skipped before valid remembered tree',
      raw: JSON.stringify(baseOnePaneSheet([
        { type: 'branch', dir: 'row', sizes: [30, 30], children: [group(firstId), group(sideId)] },
        branch('row', [35, 65], group(firstId), group(sideId)),
      ])),
      expectedEarly: { kind: 'pair', share: 35 },
      expectedDrawn: { kind: 'pair', share: 35 },
    },
    {
      name: 'valid control: plain pair [30, 70]',
      raw: JSON.stringify(baseOnePaneSheet([branch('row', [30, 70], group(firstId), group(sideId))])),
      expectedEarly: { kind: 'pair', share: 30 },
      expectedDrawn: { kind: 'pair', share: 30 },
    },
    {
      name: 'valid control: grouped pair',
      raw: JSON.stringify(baseOnePaneSheet([group(firstId, sideId)])),
      expectedEarly: { kind: 'dock' },
      expectedDrawn: { kind: 'dock' },
    },
    {
      name: 'valid control: stacked column pair',
      raw: JSON.stringify(baseOnePaneSheet([branch('column', [40, 60], group(firstId), group(sideId))])),
      expectedEarly: { kind: 'dock' },
      expectedDrawn: { kind: 'dock' },
    },
  ];

  for (const c of cases) {
    sessionStorage.setItem(liveTabsKey(OWNER), c.raw);
    const early = readStoredPairArrangement(OWNER, tabId, sideId);
    const earlyDrawn: StoredPairArrangement = early === null || early.kind === 'new' ? { kind: 'pair', share: 50 } : early;
    const full = fullDrawn(c.raw);
    expect(early, c.name).toEqual(c.expectedEarly);
    expect(full, c.name).toEqual(c.expectedDrawn);
    expect(earlyDrawn, c.name).toEqual(full);
  }
});

describe('says «side by side» only where the list ends with exactly these two side by side', () => {
  const pane = (id: string, menu = 'a') => ({ id, screen: screen(menu), previous: null });
  const sheet = (id: string, panes: ReturnType<typeof pane>[], tree: unknown, more: object = {}) => ({ id, name: '', panes, selectedPaneId: panes[0]!.id, tree, ...more });
  const doc = (sheets: unknown[], more: object = {}) => JSON.stringify({ v: 1, board: { v: 2, activeSheetId: 't1', sheets }, closed: [], ...more });
  const one = (more: object = {}) => sheet('t1', [pane('p0')], group('p0'), more);
  const three = branch('row', [50, 50], group('p0'), group('s1', 's2'));
  /** What the list draws for `t1` with the first screen and `side`, by the way `WindowTabs` goes. */
  const listDraws = (raw: string | null, side: string, several: boolean) => {
    sessionStorage.clear();
    if (raw !== null) sessionStorage.setItem(liveTabsKey(OWNER), raw);
    resetLiveTabsForTests();
    const { result, unmount } = renderHook(() => useLiveTabs(OWNER, registry));
    const held = result.current.tabs;
    unmount();
    const now: ShownTab = { tab: 't1', screens: [screen('a'), screen('b')], sideIds: [side] };
    const active = (held && several ? showTab(held, now) : startTabs(held, now)).board.sheets.find(({ id }) => id === 't1')!;
    return dockSheetOf(active) || active.panes[1]?.id !== side || active.panes.length !== 2 ? 'other' : 'side by side';
  };

  it.each<[string, string | null, string, string | null]>([
    ['nothing stored', null, 's1', 'new'],
    ['one screen', doc([one()]), 's1', 'new'],
    ['one screen, other sets without this side remembered', doc([one({ arrangements: [branch('row', [50, 50], group('p0'), group('s3', 's2')), group('p0', 's2')] })]), 's1', 'new'],
    ['one screen, a wider set with this side remembered', doc([one({ arrangements: [three, group('p0', 's2')] })]), 's1', null],
    ['one screen, a wider set with the cell of this side remembered', doc([one({ arrangements: [three] })]), 's1~2', null],
    ['this pair remembered side by side', doc([one({ arrangements: [branch('row', [30, 70], group('p0'), group('s1'))] })]), 's1', 'pair'],
    ['this pair remembered as a group', doc([one({ arrangements: [group('s1', 'p0')] })]), 's1', 'dock'],
    ['this pair shown as a group', doc([sheet('t1', [pane('p0'), pane('s1', 'b')], group('s1', 'p0'))]), 's1', 'dock'],
    ['another pair shown as a group, its side replaced', doc([sheet('t1', [pane('p0'), pane('s1', 'b')], group('s1', 'p0'))]), 's1~2', null],
    ['three shown, one closed', doc([sheet('t1', [pane('p0'), pane('s1', 'b'), pane('s2', 'c')], three)]), 's1', null],
    ['the first screen has the cell of the side', doc([sheet('t1', [pane('side')], group('side'), { arrangements: [group('side', 'side~1')] })]), 'side~2', null],
    ['a group that cannot be told', doc([one({ arrangements: [{ type: 'group', panes: ['p0', 's1'], active: 'foreign' }] })]), 's1', null],
    ['a remembered value that is no tree', doc([one({ arrangements: [{ panes: 's1' }] })]), 's1', null],
    ['another tab only', doc([sheet('t2', [pane('p0')], group('p0'))]), 's1', 'new'],
    ['a full list without this tab', doc(Array.from({ length: MAX_LIVE_TABS }, (_, i) => sheet(`o${i}`, [pane('p0')], group('p0')))), 's1', 'new'],
    ['a closed tab with this pair as a group', doc([sheet('t2', [pane('p0')], group('p0'))], { closed: [{ index: 0, sheet: one({ arrangements: [group('s1', 'p0')] }) }] }), 's1', 'dock'],
    ['main kept the place of the closed side in a group', doc([sheet('t1', [pane('p0'), { ...pane('s1'), screen: null as never }], group('s1', 'p0'))]), 's1', 'dock'],
    ['main kept two such places', doc([sheet('t1', [pane('p0'), { ...pane('s1'), screen: null as never }, { ...pane('s2'), screen: null as never }], three)]), 's1', null],
    ['text that is no JSON', '{', 's1', null],
    ['an older version', JSON.stringify({ v: 0, board: { v: 2, sheets: [] } }), 's1', null],
    ['a list without tabs', JSON.stringify({ v: 1, board: { v: 2 } }), 's1', null],
  ])('%s', (_name, raw, side, early) => {
    const drawn = [true, false].map(several => listDraws(raw, side, several));
    sessionStorage.clear();
    if (raw !== null) sessionStorage.setItem(liveTabsKey(OWNER), raw);
    expect(readStoredPairArrangement(OWNER, 't1', side)?.kind ?? null).toBe(early);
    if (early === 'pair' || early === 'new') expect(drawn).toEqual(['side by side', 'side by side']);
  });

  it('is not certain where the storage cannot be read', () => {
    vi.stubGlobal('sessionStorage', { getItem() { throw new Error('blocked'); } });
    expect(readStoredPairArrangement(OWNER, 't1', 's1')).toBeNull();
  });

  it('holds for generated lists, for the sets they hold and for sets they do not', () => {
    const rand = mulberry32(4523);
    const told = { pair: 0, new: 0, dock: 0, none: 0 };
    for (let trial = 0; trial < 60; trial += 1) {
      let list = startTabs(null, entry('t1', []));
      for (let step = 0; step < 6; step += 1) {
        const sides = (['s1', 's2', 's3'] as const).filter(() => rand() < 0.4).map((id): [string, string] => [rand() < 0.3 ? `${id}~2` : id, 'b']);
        list = showTab(list, entry('t1', sides));
        const ids = list.board.sheets.find(({ id }) => id === 't1')!.panes.map(({ id }) => id);
        if (ids.length > 1 && rand() < 0.6) list = withTree(list, 't1', rand() < 0.5 ? group(ids[1]!, ...ids.filter(id => id !== ids[1])) : branch('column', [40, 60], group(ids[0]!), group(ids[1]!, ...ids.slice(2))));
      }
      const raw = JSON.stringify({ v: 1, ...writeAndReadFull(list) });
      for (const side of ['s1', 's1~2', 's2', 's3', 's4']) {
        sessionStorage.setItem(liveTabsKey(OWNER), raw);
        const kind = readStoredPairArrangement(OWNER, 't1', side)?.kind ?? 'none';
        told[kind] += 1;
        if (kind === 'pair' || kind === 'new') expect([listDraws(raw, side, true), listDraws(raw, side, false)], `${trial} ${side}`).toEqual(['side by side', 'side by side']);
      }
    }
    expect(Object.values(told).every(count => count > 0), JSON.stringify(told)).toBe(true);
  });
});
