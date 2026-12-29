import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useCallback, useLayoutEffect, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { useMainTabOptional } from '@ap/kernel/host';
import { groupsOf } from '../../board/boardDockTree';
import type { LayoutNode, Sheet } from '../../board/boardModel';
import { setKeyOf, type Arranged, type ArrangementToken, type PanePlaces } from '../../tabs/menuPick';
import { MAIN_PANE } from '../sideSplit';

type StubDockProps = {
  sheet: Sheet | null;
  working: string;
  menus: readonly { pane: string }[];
  token: ArrangementToken;
  onPlaces: (of: ArrangementToken, places: PanePlaces) => void;
};

let stubNarrow = false;
let holdReports = false;
let instanceCount = 0;
let report: (places: PanePlaces) => void;

/** Computes places from `sheet` the way TabDock + DockLayout do (wide: each group's active; narrow: one group with working active). */
function placesOfSheet(sheet: Sheet, narrow: boolean, working: string): PanePlaces {
  const first = sheet.panes[0].id;
  const paneOf = (id: string) => (id === first ? MAIN_PANE : id);
  const groups = groupsOf(sheet.tree);
  if (narrow) {
    const all = groups.flatMap(g => g.panes.map(paneOf));
    const active = all.includes(working) ? working : paneOf(groups[0]?.active ?? first);
    return Object.fromEntries(all.map(pane => [pane, { visible: pane === active, lone: all.length === 1, group: 0 }]));
  }
  const out: Record<string, { visible: boolean; lone: boolean; group: number }> = {};
  for (const [group, g] of groups.entries()) {
    const lone = g.panes.length === 1;
    for (const id of g.panes) out[paneOf(id)] = { visible: id === g.active, lone, group };
  }
  return out;
}

vi.mock('../TabDock', () => ({
  ready: async () => {},
  placedCard: () => '',
  TabDock: ({ sheet, menus, working, token, onPlaces }: StubDockProps) => {
    const [instance] = useState(() => ++instanceCount);
    const [maximized, setMaximized] = useState<string | null>(null);
    const active = !stubNarrow && sheet && groupsOf(sheet.tree).length > 1 && sheet.panes.some(({ id }) => id === maximized) ? maximized : null;
    if (active !== maximized) setMaximized(active);
    const tell = useCallback((places: PanePlaces) => { onPlaces(token, places); }, [onPlaces, token]);
    // Reports whenever the sheet or onPlaces identity changes (just like TabDock + useOutsidePlaces).
    useLayoutEffect(() => {
      report = tell;
      if (!sheet || holdReports) return;
      const places = placesOfSheet(sheet, stubNarrow, working);
      const group = active && groupsOf(sheet.tree).find(({ panes }) => panes.includes(active));
      const front = group && (group.active === sheet.panes[0].id ? MAIN_PANE : group.active);
      report(!group ? places : Object.fromEntries(Object.entries(places).map(([pane, place]) => [pane, { ...place, visible: pane === front }])));
    }, [sheet, active, working, tell]);
    return <span data-dock-instance={instance} data-dock-panes={JSON.stringify(sheet ? sheet.panes.map(({ id }) => id) : menus.map(({ pane }) => pane))}>
      {sheet?.panes.map(({ id }) => <button type="button" key={id} data-maximize-pane={id} aria-pressed={id === active}
        onClick={() => { setMaximized(id === active ? null : id); }}>{id}</button>)}
    </span>;
  },
}));

import { tabDockModule, usePanes } from '../usePanes';

const group = (active: string, ...others: string[]): LayoutNode => ({ type: 'group', panes: [active, ...others], active });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });

const makeSheet = (tab: string, first: string, sideIds: readonly string[], tree: LayoutNode): Sheet => ({
  id: tab,
  name: '',
  panes: [first, ...sideIds].map(id => ({ id, screen: { menuId: id, params: {}, query: '' }, previous: null })),
  selectedPaneId: first,
  tree,
});

const dockArranged = (tab: string, sheet: Sheet): Arranged => ({
  tab,
  sides: setKeyOf(sheet.panes.slice(1).map(p => p.id)),
  share: 50,
  dock: { sheet, places: placesOfSheet(sheet, false, MAIN_PANE) },
});

const pairArranged = (tab: string, side: string): Arranged => ({
  tab,
  sides: setKeyOf([side]),
  share: 40,
  dock: null,
});

const oneArranged = (tab: string): Arranged => ({
  tab,
  sides: setKeyOf([]),
  share: 50,
  dock: null,
});

const makeMainTab = (tab: string, sideIds: readonly string[]) => ({
  tab,
  sides: sideIds.map(id => ({ id, screen: { menuId: id, params: {}, query: '' } })),
  several: false,
  sideOpenings: 0,
}) as unknown as ReturnType<typeof useMainTabOptional>;

type Snapshot = { kind: string; loading: boolean; inFront: string[]; share?: number; places: (PanePlaces[string] | undefined)[] };

/** Drives the real `usePanes` with the real `StubTabDock` reporting from a layout effect. */
function Harness({ step, arranged, working, log, owner = "owner", gaveUp = false }: {
  step: { tab: string; sideIds: readonly string[] };
  arranged: Arranged;
  working: string;
  log: Snapshot[];
  owner?: string;
  gaveUp?: boolean;
}) {
  const panes = usePanes({
    mainTab: makeMainTab(step.tab, step.sideIds),
    arranged,
    page: true,
    covered: false,
    owner,
    gaveUp,
  });

  useLayoutEffect(() => {
    const pair = panes.pair;
    log.push({
      kind: panes.kind, loading: panes.loading, inFront: [...panes.inFront],
      share: pair?.share,
      places: [MAIN_PANE, ...step.sideIds].map(panes.placeOf),
    });
  });

  const Dock = panes.dock?.Dock;
  return Dock ? <Dock
    tab={step.tab}
    shownTab={{ current: step.tab }}
    area={{ current: null }}
    sheet={panes.dock!.sheet}
    menus={[MAIN_PANE, ...step.sideIds].map(pane => ({ pane, menuId: pane }))}
    working={working}
    hidden={false}
    requested={panes.dock!.requested}
    token={panes.token}
    onPlaces={panes.dock!.onPlaces}
    onArrange={() => {}}
    onWork={() => {}}
    onClose={() => {}}
  /> : null;
}

beforeAll(async () => {
  await tabDockModule.load();
});

afterEach(() => {
  cleanup();
  stubNarrow = false;
  holdReports = false;
});

// Grouped 3-pane sheet where saved tree has s1 & s2 active (hiding main), while narrow shows working (main).
const sheet3 = makeSheet('t1', 'p0', ['s1', 's2'], branch('row', [50, 50], group('s1', 'p0'), group('s2')));
// 4-pane sheet adding s3 to the second group (tree active: s1, s3).
const sheet4 = makeSheet('t1', 'p0', ['s1', 's2', 's3'], branch('row', [50, 50], group('s1', 'p0'), group('s3', 's2')));
// 3-pane sheet with s2 replaced by s3 (tree active: s1, s3).
const sheetReplaced = makeSheet('t1', 'p0', ['s1', 's3'], branch('row', [50, 50], group('s1', 'p0'), group('s3')));
// Second dock tab with the SAME side ids ['s1', 's2'] but different tree active panes (p0, s2).
const sheetTab2 = makeSheet('t2', 'p0', ['s1', 's2'], branch('row', [50, 50], group('p0', 's1'), group('s2')));

type Case = {
  name: string;
  narrow: boolean;
  from: { tab: string; sideIds: readonly string[]; arranged: Arranged; working: string };
  to: { tab: string; sideIds: readonly string[]; arranged: Arranged; working: string };
  sameTab: boolean;
  expectedOldInFront: string[];
  expectedNewInFront: string[];
  expectedFinalKind: 'one' | 'pair' | 'dock';
};

const CASES: Case[] = [
  // dock 3 -> 4
  {
    name: 'dock 3 -> 4 (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2', 's3'], arranged: dockArranged('t1', sheet4), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: ['s1', 's2'],
    expectedNewInFront: ['s1', 's3'],
    expectedFinalKind: 'dock',
  },
  {
    name: 'dock 3 -> 4 (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2', 's3'], arranged: dockArranged('t1', sheet4), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'dock',
  },
  // dock 4 -> 3
  {
    name: 'dock 4 -> 3 (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2', 's3'], arranged: dockArranged('t1', sheet4), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: ['s1'], // s3 was removed from ids; s1 stays in front until sheet3 reports
    expectedNewInFront: ['s1', 's2'],
    expectedFinalKind: 'dock',
  },
  {
    name: 'dock 4 -> 3 (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2', 's3'], arranged: dockArranged('t1', sheet4), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'dock',
  },
  // dock with one side replaced
  {
    name: 'dock side replaced (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's3'], arranged: dockArranged('t1', sheetReplaced), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: ['s1'], // s2 removed from ids, s3 not yet known to old view
    expectedNewInFront: ['s1', 's3'],
    expectedFinalKind: 'dock',
  },
  {
    name: 'dock side replaced (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's3'], arranged: dockArranged('t1', sheetReplaced), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'dock',
  },
  // plain pair -> dock
  {
    name: 'plain pair -> dock (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1'], arranged: pairArranged('t1', 's1'), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE, 's1'],
    expectedNewInFront: ['s1', 's2'],
    expectedFinalKind: 'dock',
  },
  {
    name: 'plain pair -> dock (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1'], arranged: pairArranged('t1', 's1'), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE, 's1'],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'dock',
  },
  // dock -> plain pair
  {
    name: 'dock -> plain pair (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1'], arranged: pairArranged('t1', 's1'), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: ['s1'],
    expectedNewInFront: [MAIN_PANE, 's1'],
    expectedFinalKind: 'pair',
  },
  {
    name: 'dock -> plain pair (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: ['s1'], arranged: pairArranged('t1', 's1'), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE],
    expectedNewInFront: [MAIN_PANE, 's1'],
    expectedFinalKind: 'pair',
  },
  // dock -> one
  {
    name: 'dock -> one (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: [], arranged: oneArranged('t1'), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'one',
  },
  {
    name: 'dock -> one (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't1', sideIds: [], arranged: oneArranged('t1'), working: MAIN_PANE },
    sameTab: true,
    expectedOldInFront: [MAIN_PANE],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'one',
  },
  // tab switch between two docks (same side ids, different active panes)
  {
    name: 'tab switch between two docks (wide)',
    narrow: false,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: MAIN_PANE },
    to: { tab: 't2', sideIds: ['s1', 's2'], arranged: dockArranged('t2', sheetTab2), working: MAIN_PANE },
    sameTab: false,
    expectedOldInFront: ['s1', 's2'],
    expectedNewInFront: [MAIN_PANE, 's2'],
    expectedFinalKind: 'dock',
  },
  {
    name: 'tab switch between two docks (narrow)',
    narrow: true,
    from: { tab: 't1', sideIds: ['s1', 's2'], arranged: dockArranged('t1', sheet3), working: 's1' },
    to: { tab: 't2', sideIds: ['s1', 's2'], arranged: dockArranged('t2', sheetTab2), working: MAIN_PANE },
    sameTab: false,
    expectedOldInFront: ['s1'],
    expectedNewInFront: [MAIN_PANE],
    expectedFinalKind: 'dock',
  },
];

describe('usePanes warm handoffs at every commit (#4978 C3)', () => {
  it.each(CASES)('$name', ({ narrow, from, to, sameTab, expectedOldInFront, expectedNewInFront, expectedFinalKind }) => {
    stubNarrow = narrow;
    const log: Snapshot[] = [];
    const view = render(<Harness step={{ tab: from.tab, sideIds: from.sideIds }} arranged={from.arranged} working={from.working} log={log} />);

    // Clear initial mount commits; record every commit of the handoff:
    // 1. Address (mainTab) changes while WindowTabs' arranged is still one commit behind.
    // 2. WindowTabs reports the new arranged, then TabDock measures and reports the new sheet's places.
    log.length = 0;

    act(() => {
      view.rerender(<Harness step={{ tab: to.tab, sideIds: to.sideIds }} arranged={from.arranged} working={to.working} log={log} />);
    });
    act(() => {
      view.rerender(<Harness step={{ tab: to.tab, sideIds: to.sideIds }} arranged={to.arranged} working={to.working} log={log} />);
    });

    expect(log.length).toBeGreaterThan(0);
    const oldKey = JSON.stringify(expectedOldInFront);
    const newKey = JSON.stringify(expectedNewInFront);

    for (const [index, snap] of log.entries()) {
      if (sameTab) {
        expect(snap.loading, `commit ${index} showed cover`).toBe(false);
        const got = JSON.stringify(snap.inFront);
        expect([oldKey, newKey], `commit ${index} had unexpected inFront ${got}`).toContain(got);
      } else {
        // Different tab: t1's places must never be drawn for t2; before t2 reports, view is covered (loading), then t2's own places appear.
        if (!snap.loading) {
          expect(snap.inFront, `commit ${index} drew tab 2 without its own places`).toEqual(expectedNewInFront);
        } else {
          expect(snap.inFront).not.toEqual(expectedOldInFront);
        }
      }
    }

    const last = log[log.length - 1]!;
    expect(last.loading).toBe(false);
    expect(last.kind).toBe(expectedFinalKind);
    expect(last.inFront).toEqual(expectedNewInFront);
  });
});

const tab = 't1';
const one = oneArranged(tab);
const pair = { ...pairArranged(tab, 's1'), share: 30 };
const grouped = makeSheet(tab, 'p0', ['s1'], group('p0', 's1'));
const stacked = makeSheet(tab, 'p0', ['s1'], branch('column', [50, 50], group('p0'), group('s1')));
const dock = dockArranged(tab, sheet3);
const pending: Arranged = { tab: null, sides: null, share: 50, dock: null };

function drawing(sideIds: string[], arranged: Arranged, options: { working?: string; owner?: string; gaveUp?: boolean; tab?: string } = {}) {
  const log: Snapshot[] = [];
  const element = (sideIds: string[], arranged: Arranged, options: { working?: string; owner?: string; gaveUp?: boolean; tab?: string }) =>
    <Harness step={{ tab: options.tab ?? tab, sideIds }} arranged={arranged} working={options.working ?? MAIN_PANE} log={log} owner={options.owner} gaveUp={options.gaveUp} />;
  const view = render(element(sideIds, arranged, options));
  const step = (sideIds: string[], arranged: Arranged, options = {}) => {
    log.length = 0;
    view.rerender(element(sideIds, arranged, options));
  };
  return { step, log, current: () => log.at(-1), dock: () => view.container.querySelector<HTMLElement>('[data-dock-instance]') };
}

it.each([
  { name: 'reload one', sides: [], arranged: one, front: [MAIN_PANE], kind: 'one' },
  { name: 'reload a stored 30% pair before the list', sides: ['s1'], arranged: pair, front: [MAIN_PANE, 's1'], kind: 'pair' },
  { name: 'reload a grouped pair', sides: ['s1'], arranged: dockArranged(tab, grouped), front: [MAIN_PANE], kind: 'dock' },
  { name: 'reload three panes', sides: ['s1', 's2'], arranged: dock, front: ['s1', 's2'], kind: 'dock' },
])('$name', ({ sides, arranged, front, kind }) => {
  const view = drawing(sides, arranged);
  expect(view.current()).toMatchObject({ kind, loading: false, inFront: front });
  if (kind === 'pair') expect(view.log[0].share).toBe(30);
  if (kind === 'dock') expect(view.log[0].loading).toBe(true);
});

it('list failure uses the stored plain width, or a default pair for a grouped pair', () => {
  const view = drawing(['s1'], pair, { gaveUp: true });
  expect(view.current()).toMatchObject({ kind: 'pair', share: 30 });
  view.step(['s1'], { ...pending }, { gaveUp: true });
  expect(view.current()).toMatchObject({ kind: 'pair', share: 50 });
  view.step(['s1', 's2'], pending, { gaveUp: true });
  expect(view.dock()?.dataset.dockPanes).toBe(JSON.stringify([MAIN_PANE, 's1', 's2']));
});

it.each([
  { name: 'opening a familiar pair waits for its width', from: one, previous: [], arrived: pair, front: [MAIN_PANE], share: undefined },
  { name: 'replacing a side holds the old share until the new pair is ready', from: pair, previous: ['s1'], arrived: { ...pairArranged(tab, 's2'), share: 60 }, front: [MAIN_PANE], share: 30 },
])('$name', ({ from, previous, arrived, front, share }) => {
  const next = previous.length ? 's2' : 's1';
  const view = drawing(previous, from);
  view.step([next], { ...from, share: 50 });
  expect(view.current()).toMatchObject({ inFront: front, share });
  view.step([next], arrived);
  expect(view.current()).toMatchObject({ kind: 'pair', share: arrived.share, inFront: [MAIN_PANE, next] });
});

it('a dock report cannot change the width of the waiting pair', () => {
  const view = drawing(['s1'], pair);
  view.step(['s1', 's2'], dock);
  expect(view.log.filter(({ kind }) => kind === 'pair').map(({ share }) => share)).toEqual([30]);
  expect(view.current()?.kind).toBe('dock');
});

it.each([
  { name: 'closing a pane keeps the old sheet and its pane ids until the list reports', from: sheet4, to: sheet3 },
  { name: 'closing to one group holds the dock instance', from: sheet3, to: grouped },
  { name: 'Back to a stacked pair holds the dock instance', from: sheet3, to: stacked },
])('$name', ({ from, to }) => {
  const ids = (sheet: Sheet) => sheet.panes.slice(1).map(({ id }) => id);
  const view = drawing(ids(from), dockArranged(tab, from));
  const instance = view.dock();
  view.step(ids(to), dockArranged(tab, from));
  expect(view.dock()).toBe(instance);
  expect(JSON.parse(instance!.dataset.dockPanes!)).toEqual(from.panes.map(({ id }) => id));
  view.step(ids(to), dockArranged(tab, to));
  expect(view.dock()).toBe(instance);
  expect(JSON.parse(instance!.dataset.dockPanes!)).toEqual(to.panes.map(({ id }) => id));
});

it.each(['16 closing', '22 Back', '24 Forward', '42 skipping steps'])('%s to a plain pair keeps the dock until the list reports', name => {
  const view = drawing(['s1', 's2'], dock);
  const instance = view.dock();
  const side = name.startsWith('42') ? 's3' : 's1';
  view.step([side], dock);
  expect(view.dock()).toBe(instance);
  expect(view.current()?.inFront).toEqual(side === 's1' ? ['s1'] : []);
  view.step([side], pairArranged(tab, side));
  expect(view.current()).toMatchObject({ kind: 'pair', inFront: [MAIN_PANE, side] });
  expect(view.dock()).toBeNull();
});

it.each(['23 Back from one to the grouped pair', '41 Back from the board to a dock'])('%s measures afresh', name => {
  const sheet = name.startsWith('23') ? stacked : sheetTab2;
  const ids = sheet.panes.slice(1).map(({ id }) => id);
  const arranged = dockArranged(tab, sheet);
  const view = drawing(ids, arranged);
  act(() => { report({ [MAIN_PANE]: { visible: false, lone: true, group: 0 }, s1: { visible: true, lone: true, group: 0 } }); });
  view.step([], one);
  holdReports = true;
  view.step(ids, one);
  view.step(ids, arranged);
  expect(view.log.every(({ inFront }) => inFront.includes(MAIN_PANE))).toBe(true);
  act(() => { report(placesOfSheet(sheet, false, MAIN_PANE)); });
  expect(view.current()?.inFront).toContain(MAIN_PANE);
});

it('a pair stays drawn until the grouped sheet reports', () => {
  const view = drawing(['s1'], pair);
  view.step(['s1'], dockArranged(tab, grouped));
  expect(view.log[0]).toMatchObject({ kind: 'pair', share: 30, inFront: [MAIN_PANE, 's1'] });
  expect(view.current()).toMatchObject({ kind: 'dock', inFront: [MAIN_PANE] });
});

it('a plain width returns in the first commit after a grouped pair', () => {
  const view = drawing(['s1'], dockArranged(tab, grouped));
  view.step(['s1'], pair);
  expect(view.log[0]).toMatchObject({ kind: 'pair', share: 30 });
});

it('changing only the active tab retires reports from the old target', () => {
  const initial = { ...sheet3, selectedPaneId: 's2' };
  const view = drawing(['s1', 's2'], dockArranged(tab, initial));
  const late = report;
  const selected = { ...initial, tree: branch('row', [50, 50], { type: 'group', panes: ['s1', 'p0'], active: 'p0' }, group('s2')) };
  holdReports = true;
  view.step(['s1', 's2'], dockArranged(tab, selected));
  expect(view.current()?.inFront).toEqual(['s1', 's2']);
  act(() => { late({ [MAIN_PANE]: { visible: true, lone: true, group: 0 } }); });
  expect(view.current()?.inFront).toEqual(['s1', 's2']);
  act(() => { report(placesOfSheet(selected, false, MAIN_PANE)); });
  expect(view.current()?.inFront).toEqual([MAIN_PANE, 's2']);
});

it('resizing a pair draws the new share at once', () => {
  const view = drawing(['s1'], pair);
  view.step(['s1'], { ...pair, share: 35 });
  expect(view.log[0]).toMatchObject({ kind: 'pair', share: 35 });
});

it('working pane changes inside a narrow target', () => {
  stubNarrow = true;
  const view = drawing(['s1', 's2'], dock);
  view.step(['s1', 's2'], dock, { working: 's2' });
  expect(view.current()?.inFront).toEqual(['s2']);
});

it.each([{ name: 'another tab', options: { tab: 't2' } }, { name: '35 another owner', options: { owner: 'other' } }])('$name cannot show the old pair', ({ options }) => {
  const view = drawing(['s1'], pair);
  view.step(['s1'], options.tab ? pair : { ...pending }, options);
  expect(view.current()).toMatchObject({ loading: true, inFront: [] });
});

it.each(['38 condition edit', '44 split size edit'])('%s inside a target keeps its report callback', name => {
  const view = drawing(['s1', 's2'], dock);
  const before = report;
  const sheet = name.startsWith('38')
    ? { ...sheet3, panes: sheet3.panes.map(pane => ({ ...pane, screen: { ...pane.screen!, query: '?v=1' } })) }
    : { ...sheet3, tree: branch('row', [60, 40], group('s1', 'p0'), group('s2')) };
  view.step(['s1', 's2'], dockArranged(tab, sheet));
  expect(report).toBe(before);
  expect(view.current()?.inFront).toEqual(['s1', 's2']);
});

it('a new pair can open at 50 before the list', () => {
  const view = drawing([], pending);
  view.step(['s1'], { ...pair, share: 50 });
  expect(view.current()).toMatchObject({ kind: 'pair', share: 50 });
  view.step(['s1'], pair);
  expect(view.current()).toMatchObject({ share: 30 });
});

it('dock failure keeps a pair of the same or another set', () => {
  const view = drawing(['s1'], pair);
  const failed = { status: 'failed', error: new Error('dock unavailable') } as const;
  const status = vi.spyOn(tabDockModule, 'status').mockReturnValue(failed);
  try {
    view.step(['s1'], dockArranged(tab, grouped));
    expect(view.current()).toMatchObject({ kind: 'pair', share: 30, inFront: [MAIN_PANE, 's1'] });
    view.step(['s1', 's2'], dock);
    expect(view.current()).toMatchObject({ kind: 'pair', share: 30, loading: false, inFront: [MAIN_PANE, 's1'] });
    const cold = drawing(['s1', 's2'], dock);
    expect(cold.current()).toMatchObject({ kind: 'one', loading: false, inFront: [MAIN_PANE] });
  } finally {
    status.mockRestore();
  }
});

it.each(['11 opening a third screen', '25 Back to a dock pair'])('%s keeps the drawing while dock code is pending', name => {
  const back = name.startsWith('25');
  const view = drawing(back ? [] : ['s1'], back ? one : pair);
  const loading = { status: 'loading' } as const;
  const status = vi.spyOn(tabDockModule, 'status').mockReturnValue(loading);
  try {
    const ids = back ? ['s1'] : ['s1', 's2'];
    view.step(ids, back ? one : pair);
    expect(view.current()?.loading).toBe(false);
    view.step(ids, back ? dockArranged(tab, stacked) : dock);
    expect(view.current()).toMatchObject({ kind: back ? 'one' : 'pair', loading: false, inFront: back ? [MAIN_PANE] : [MAIN_PANE, 's1'] });
    expect(view.dock()).toBeNull();
    status.mockRestore();
    view.step(ids, back ? dockArranged(tab, stacked) : dock);
    expect(view.current()).toMatchObject({ kind: 'dock', loading: false });
  } finally {
    status.mockRestore();
  }
});

it('closing the last side draws one screen in the first commit', () => {
  const view = drawing(['s1'], pair);
  view.step([], pair);
  expect(view.log[0]).toMatchObject({ kind: 'one', inFront: [MAIN_PANE], loading: false });
});

it('an uncertain reader answer keeps a cold pair behind the cover', () => {
  const view = drawing(['s1'], pending);
  expect(view.current()).toMatchObject({ loading: true, inFront: [] });
  view.step(['s1'], pair);
  expect(view.current()).toMatchObject({ loading: false, share: 30, inFront: [MAIN_PANE, 's1'] });
});

it('Back waits for the arrangement of the requested set', () => {
  const view = drawing(['s1', 's2'], dock);
  view.step(['s1'], dockArranged(tab, { ...sheet4, selectedPaneId: 'p0' }));
  expect(view.current()).toMatchObject({ kind: 'dock', loading: false, inFront: ['s1'] });
  expect(view.dock()?.dataset.dockPanes).toBe(JSON.stringify(['p0', 's1', 's2']));
  view.step(['s1'], pair);
  expect(view.current()).toMatchObject({ kind: 'pair', share: 30 });
});
