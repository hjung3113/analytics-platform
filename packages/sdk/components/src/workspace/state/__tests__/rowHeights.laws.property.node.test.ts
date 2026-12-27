// The laws of row heights (#3660). A row holds a height, which is stored, and a limit of the drawing, which is only in memory. Whoever gives a row a number
// the person did not drag sets its limit too, from the visible height of that moment. A number the person dragged has no limit.
//
// 1 Stored: the same events give the same stored heights, whatever the visible height was at each of them.
//   Exception: a number that is defined by the screen (a share of it, or the look of it) depends on the screen at the moment it is worked out.
// 2 Drawn: a row is drawn at max(minimum, min(height, the visible height when its number was given, or at the first observation after that)).
//   Exception, with steps: the parts of one row of the whole layout share its one limit, so in a window lower than the wished heights a part can change
//   height when its sibling leaves or returns, never above the sum of the parts as drawn, until the next opening.
// 3 After an opening, drawn = max(minimum, min(stored, visible)).
// 4 An observation changes no stored height except of a row that waits for an entry proportion, in the holder that waits.
// 5 A preference is recorded when the row, the shared memory and the whole layout hold it, and then only. One rule stands beside it: a height that the
//   person's own action sets or restores comes before a preference declared earlier.
// 6 A dragged row is drawn at the height of the drag until it is divided, takes an answer or is opened again, and a declaration changes no shared row whose
//   own members stayed. With steps such a row is taken from the whole layout again when the step shows other panels of it. Without steps, a panel that
//   leaves gives every shared row its remembered height again, if no ordinary tab comes with it (#3647).
//
// Each sequence of events runs twice, with two histories of the visible height. Law 1 compares every stored height of the two: one may differ only in the
// row and the holder where it was worked out from the screen, or that took its number from there. Law 2 compares the drawing with `rowHeightLimits`, which
// works out one height for every row from the events and never reads a limit from the state.
//
// After an event the expectation reads which rows there are, their weights and their stored heights from the engine, except the height of a drag and the end
// of an undo record, which the event decides. So a wrong division, record or default height is not seen here by law 2 alone: law 1 (between the histories),
// law 6 and the literal heights of `rowHeights.sequences` («what the expectation reads from the engine») own those.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { flattenOf, removePanels, type Slot } from '../../../dock/engine/edit';
import { locatePanel, type Layout } from '../../../dock/engine/tree';
import { matchesPlacement } from '../placement';
import type { Command, WorkspaceState } from '../types';
import { carryWhole, wholeOf } from '../wholeLayout';
import { declare, declaredIds, dispatch, drawnHeights, enter, followsDefault, group, isAutomatic, minimumOf, MEMBERS, observe, open, panelsOf, preferenceOf, rowsIn, specOf, split, UNIVERSE,
  type Area, type Declared, type PanelId, type Session } from './rowHeightSession';
import { anewAt, askedAnew, drawnAt, enteredAt, expectedWaitingPx, follow, observedAt, observedHeight, settleHistory, sharesOf, type Gesture, type History } from './rowHeightLimits';

const only = (process.env.HEIGHT_LAWS ?? '').split(',').filter(Boolean);
const law = (id: number) => only.length === 0 || only.includes(String(id));
const runs = Number(process.env.HEIGHT_RUNS ?? 1500);
const seeds = (process.env.HEIGHT_SEEDS ?? '3660').split(',').map(Number);

// ---- events ---------------------------------------------------------------------------------------------------------------------------------
/** Every number of a run is used once, so that a stored height names what gave it. Two reserved kinds repeat: the 360 default and the minimums. */
function numbers() {
  const used = new Set([200, 300, 360, 700, 860]);
  const next = (base: number, step: 1 | -1 = 1): number => {
    let n = base;
    while (used.has(n)) n += step;
    used.add(n);
    return n;
  };
  const preferences = new Map<string, number>();
  return {
    next,
    area: (area: Area): Area => area === null ? null : next(area),
    /** A panel that declares the same height again declares nothing new. */
    prefs: (prefs: Declared['prefs']): Declared['prefs'] => Object.fromEntries(Object.entries(prefs).map(([id, base]) => {
      const key = `${id} ${base}`;
      const px = preferences.get(key) ?? next(base);
      preferences.set(key, px);
      return [id, px];
    })),
  };
}
type Numbers = ReturnType<typeof numbers>;

/** No event but a minimum gives this height. */
const RAISED_MINIMUM = 700;

type Act =
  | { do: 'hide' | 'show' | 'moveBelow' | 'activate' | 'delete'; id: PanelId }
  | { do: 'move' | 'split' | 'drop'; id: PanelId; to: PanelId; at: 'center' | 'top' | 'bottom' | 'left' | 'right'; whole: boolean }
  | { do: 'dropBelow'; id: PanelId; row: number }
  | { do: 'resize' | 'dockResize'; row: number; px: number }
  /** A drag that ends at the stored height, which is no height the person sees while the row is limited. */
  | { do: 'resizeToStored'; row: number }
  | { do: 'reorder' | 'reset' }
  | { do: 'mode'; mode: 'fit' | 'stack' }
  | { do: 'preset'; id: 'base' | 'wide' };
type Event =
  | { on: 'act'; acts: Act[] }
  /** The visible height of either history. */
  | { on: 'area'; areas: [Area, Area] }
  | { on: 'declare'; shown: Declared['shown']; prefs: Declared['prefs']; minimum?: number; revise: boolean; areas?: [Area, Area] }
  /** A reload, or another scope, together with what changed in the same render. */
  | { on: 'open'; scope: 'A' | 'B'; shown: Declared['shown'] };

const areas = fc.constantFrom<Area>(300, 400, 600, 900, null);
const panel = fc.constantFrom(...UNIVERSE);
const heights = fc.oneof(fc.integer({ min: 200, max: 1100 }), fc.constantFrom(250, 300, 360, 500, 850));
const toggled = fc.dictionary(fc.constantFrom('detail', 'peer', 'third', 'low', 'extra'), fc.boolean(), { maxKeys: 2 }) as fc.Arbitrary<Declared['shown']>;
const preferences = fc.dictionary(fc.constantFrom('main', 'detail', 'peer', 'third'), fc.constantFrom(300, 480, 900), { maxKeys: 2 }) as fc.Arbitrary<Declared['prefs']>;
const act: fc.Arbitrary<Act> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom('hide' as const, 'show' as const, 'hide' as const, 'show' as const, 'moveBelow' as const, 'activate' as const, 'delete' as const), id: panel }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constantFrom('move' as const, 'split' as const, 'drop' as const), id: panel, to: panel, at: fc.constantFrom('center' as const, 'top' as const, 'bottom' as const, 'left' as const, 'right' as const), whole: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('dropBelow' as const), id: panel, row: fc.nat(3) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom('resize' as const, 'dockResize' as const), row: fc.nat(3), px: heights }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('resizeToStored' as const), row: fc.nat(3) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constantFrom('reorder' as const, 'reset' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('mode' as const), mode: fc.constantFrom('fit' as const, 'stack' as const, 'stack' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('preset' as const), id: fc.constantFrom('base' as const, 'wide' as const) }) },
);
const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 6, arbitrary: fc.array(act, { minLength: 1, maxLength: 2 }).map((acts): Event => ({ on: 'act', acts })) },
  { weight: 4, arbitrary: fc.tuple(areas, areas).map((pair): Event => ({ on: 'area', areas: pair })) },
  { weight: 5, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: toggled, prefs: preferences, revise: fc.nat(5).map(at => at === 0) }) },
  { weight: 1, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: toggled, prefs: preferences, revise: fc.boolean(), minimum: fc.constantFrom(200, 200, RAISED_MINIMUM) }) },
  { weight: 1, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: fc.constant({}), prefs: fc.constant({}), revise: fc.constant(false), minimum: fc.constantFrom(200, RAISED_MINIMUM), areas: fc.tuple(areas, areas) }) },
  { weight: 1, arbitrary: fc.record({ on: fc.constant('open' as const), scope: fc.constantFrom('A' as const, 'B' as const), shown: toggled }) },
);
type Start = { rows: 'none' | 'main' | 'detail' | 'pair' | 'column'; main: number; lower: number; memory: number | null; seen: Declared['prefs']; hidden: boolean };
const start: fc.Arbitrary<Start> = fc.record({
  rows: fc.constantFrom('none', 'main', 'detail', 'detail', 'pair', 'pair', 'column'), main: heights, lower: heights,
  memory: fc.option(heights, { nil: null }), seen: preferences, hidden: fc.boolean(),
});
const declaration = (steps: boolean): fc.Arbitrary<Declared> => fc.record({
  steps: fc.constant(steps), shown: fc.record({ detail: fc.boolean(), peer: fc.boolean(), third: fc.boolean(), low: fc.boolean(), extra: fc.boolean() }),
  prefs: preferences, minimum: fc.constantFrom(200, 200, 200, RAISED_MINIMUM), revision: fc.constant(0),
});

function recordOf(s: Start): string | undefined {
  if (s.rows === 'none') return undefined;
  const pair = split('row', [1, 1], group('detail'), group('peer'));
  const lower = { main: [], detail: [group('detail')], pair: [pair], column: [split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'))] }[s.rows];
  return JSON.stringify({
    version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: group('main', 'tab'), px: s.main }, ...lower.map(node => ({ node, px: s.lower }))] },
    ...(s.memory === null ? {} : { sharedRows: { details: { height: s.memory } } }), ...(Object.keys(s.seen).length ? { preferredSeen: s.seen } : {}),
    ...(s.hidden && s.rows === 'main' ? { panels: { detail: { place: { at: 'hidden' } } } } : {}),
  } satisfies WorkspaceState | Record<string, unknown>);
}

/** The panels a drop of the whole group takes along. */
const groupOf = (s: Session, id: PanelId): string[] => locatePanel(s.state.layout, id)?.group.panels ?? [id];

/** The command for the panels and rows on screen, or none. A drag is the same gesture in both histories only inside what both can see. */
function commandOf(a: Act, s: Session, reach: number): Command | undefined {
  const present = new Set(panelsOf(s));
  const { layout } = s.state;
  switch (a.do) {
    case 'hide': case 'show': case 'activate': case 'moveBelow': return { type: a.do, panelId: a.id };
    case 'delete': return a.id === 'main' ? undefined : { type: 'delete', panelId: a.id };
    case 'move': case 'split': return present.has(a.id) && present.has(a.to) ? { type: a.do, panelId: a.id, target: { panelId: a.to, position: a.at } } : undefined;
    case 'drop': return present.has(a.id) && present.has(a.to)
      ? { type: 'engineEdit', edit: { kind: 'drop', panels: a.whole ? groupOf(s, a.id) : [a.id], whole: a.whole, target: { panelId: a.to, position: a.at } } } : undefined;
    case 'dropBelow': return layout.mode === 'stack' && present.has(a.id)
      ? { type: 'engineEdit', edit: { kind: 'drop', panels: [a.id], whole: false, target: { below: Math.min(a.row, layout.rows.length) } } } : undefined;
    case 'resize': return { type: 'resizeRow', index: a.row, px: Math.min(a.px, reach) };
    case 'dockResize': {
      if (layout.mode !== 'stack' || a.row >= layout.rows.length) return undefined;
      return { type: 'engineEdit', edit: { kind: 'resizeRow', index: a.row, heights: layout.rows.map(({ px }, at) => at === a.row ? Math.min(a.px, reach) : px ?? 360) } };
    }
    case 'resizeToStored': return undefined;
    case 'reorder': {
      if (layout.mode !== 'stack' || layout.rows.length < 2) return undefined;
      const nodes = layout.rows.map(({ node }) => node).reverse();
      return { type: 'engineEdit', edit: { kind: 'structure', root: split('column', nodes.map(() => 1), ...nodes) } };
    }
    case 'mode': return { type: 'mode', mode: a.mode };
    case 'preset': return { type: 'preset', id: a.id };
    case 'reset': return { type: 'reset' };
  }
}
const draggedBy = (a: Act) => a.do === 'resize' || a.do === 'dockResize' ? { row: a.row, px: a.px } : undefined;
function gestureOf(a: Act, s: Session, d: Declared): Gesture {
  // The first command takes the panels nobody placed into the whole layout, where they stand.
  const all = rowsIn(wholeOf(s.state.wholeLayout ? carryWhole(s.state, s.state, specOf(d)) : s.state));
  const asGroup = (a.do === 'drop' && a.whole) || (a.do === 'moveBelow' && all.some(({ panels }) => panels.length === 1 && panels[0] === a.id));
  const moves = a.do === 'moveBelow' || a.do === 'move' || a.do === 'split' || a.do === 'drop' || a.do === 'dropBelow';
  return { command: a.do, ...('id' in a ? { id: a.id } : {}), dragged: draggedBy(a), moved: a.do === 'drop' && a.whole ? groupOf(s, a.id) : moves ? [a.id] : [], asGroup };
}

function declaredAfter(d: Declared, e: Extract<Event, { on: 'declare' | 'open' }>): Declared {
  if (e.on === 'open') return { ...d, shown: { ...d.shown, ...e.shown } };
  return { ...d, shown: { ...d.shown, ...e.shown }, prefs: { ...d.prefs, ...e.prefs }, minimum: e.minimum ?? d.minimum, revision: d.revision + Number(e.revise) };
}

// ---- law 2: how high a row is drawn ---------------------------------------------------------------------------------------------------------
/** What was checked: rows compared between the histories and rows `free` of it, drawn rows, drawn rows after a drag, dispatches of two commands. */
const counts = { runs: 0, compared: 0, drawn: 0, dragged: 0, batches: 0, free: 0, wholeWithScreenRow: 0, wholeWithoutScreenRow: 0, simultaneous: 0, ended: {} as Record<string, number> };

function checkDrawn(s: Session, history: History, d: Declared, area: Area, label: string): void {
  if (area === null || !law(2) || s.state.layout.mode !== 'stack') return;
  const drawn = drawnHeights(s, d, area);
  history.screen.forEach((row, at) => {
    expect(rowsOf(s)[at]?.px, `law 2, ${label}: ${row.panels.join('+')} stores`).toBe(row.px);
    if (row.px === undefined) return;
    counts.drawn += 1;
    expect(drawn[at], `law 2, ${label}: ${row.panels.join('+')} holds ${row.px} and is drawn on ${area}`).toBe(drawnAt(row, minimumOf(d, row.panels), area));
  });
}

// ---- laws 1 and 4: what a session stores ----------------------------------------------------------------------------------------------------
type Numbered = { panels: string[]; px: number | undefined };
/** One stored height: of a row of `holder`, of the place a panel left, or the one that members share. */
type Cell = Numbered & { holder: string };
const samePanels = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.length === right.panels.length && left.panels.every(id => right.panels.includes(id));
const meets = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.some(id => right.panels.includes(id));
const isMember = (id: string) => (MEMBERS as readonly string[]).includes(id);
const rowsOf = (s: Session) => rowsIn(s.state.layout);
function cellsOf(state: WorkspaceState, whole = state.wholeLayout): Cell[] {
  const rows = (holder: string, layout: Layout | undefined) => rowsIn(layout).map(({ panels, px }): Cell => ({ holder, panels, px }));
  const place = (holder: string, id: string, share: Slot['share'] | undefined): Cell[] => share && 'px' in share ? [{ holder, panels: [id], px: share.px }] : [];
  return [
    ...rows('screen', state.layout), ...rows('whole', whole), ...rows('kept', state.otherMode?.layout), ...rows('undo', state.hiddenLayout?.base),
    ...(state.memory?.departures ?? []).flatMap(({ panelId, slot }) => place('left', panelId, slot.share)),
    ...Object.entries(state.panels ?? {}).flatMap(([id, { slot }]) => place('hidden', id, slot?.share)),
    { holder: 'memory', panels: [], px: state.sharedRows?.details?.height },
  ];
}
type Differing = Omit<Cell, 'px'> & { px: [number | undefined, number | undefined] };
/** The cells that do not hold the same number in both states. One that only one of them has holds none in the other. */
function differences(mine: WorkspaceState, theirs: WorkspaceState): Differing[] {
  const cells = new Map<string, Differing>();
  [mine, theirs].forEach((state, side) => {
    for (const { holder, panels, px } of cellsOf(state, wholeOf(state))) {
      const key = JSON.stringify([holder, [...panels].sort()]);
      const cell = cells.get(key) ?? { holder, panels, px: [undefined, undefined] };
      cell.px[side as 0 | 1] = px;
      cells.set(key, cell);
    }
  });
  return [...cells.values()].filter(({ px }) => px[0] !== px[1]);
}
/**
 * Whether the number of `cell` can be that of `source`, which differed before: in one history at least it still is, or `cell` holds a part or the sum of
 * it (`isSum`: a row of the whole layout that stands on screen as several), or it is a row that waited in one history and has its number since this event.
 */
function comesFrom(cell: Differing, source: Differing, isSum: boolean): boolean {
  const shared = cell.holder === 'memory' || source.holder === 'memory';
  if (!(shared ? [...cell.panels, ...source.panels].every(isMember) : meets(cell, source))) return false;
  return cell.px.some((px, at) => px === source.px[at]) || (!shared && (isSum || !samePanels(cell, source) || source.px.includes(undefined)));
}
const unsizedIn = (s: Session) => rowsOf(s).filter(({ px }) => px === undefined);
/** The rows that wait for their entry proportion. */
const waitingIn = (s: Session, d: Declared) => isAutomatic(s, d) ? [] : unsizedIn(s);

// ---- laws 3 to 6 ----------------------------------------------------------------------------------------------------------------------------
function checkOpened(s: Session, d: Declared, area: Area, label: string): void {
  if (!law(3) || area === null || !s.opened.hasStoredState) return;
  const drawn = drawnHeights(s, d, area);
  rowsOf(s).forEach(({ panels, px }, at) => {
    if (px !== undefined) expect(drawn[at], `law 3, ${label}: ${panels.join('+')} holds ${px}`).toBe(Math.max(minimumOf(d, panels), Math.min(px, area)));
  });
}
function checkObserved(before: Session, after: Session, d: Declared, area: Area, label: string): void {
  if (!law(4)) return;
  const waits = area === null ? [] : waitingIn(before, d);
  const expected = area === null ? [] : expectedWaitingPx(before, d);
  const screenAfter = rowsOf(after);
  const isWaiting = ({ holder, panels, px }: Cell) => px === undefined && (holder === 'screen' || holder === 'whole') && waits.some(row => meets(row, { panels }));
  expect(cellsOf(after.state), `law 4, ${label}: an observation changed a stored height`).toEqual(cellsOf(before.state).map(cell => {
    if (!isWaiting(cell)) return cell;
    const px = observedHeight(expected, before, cell);
    if (cell.holder === 'whole') {
      if (px === undefined) counts.wholeWithoutScreenRow += 1;
      else counts.wholeWithScreenRow += 1;
    }
    return { ...cell, px };
  }));
  if (waits.length === 0) return;
  expect(waitingIn(after, d), `law 4, ${label}: a row still waits`).toEqual([]);
  screenAfter.forEach((row, index) => {
    expect(row.px, `law 4, ${label}: waiting row ${index} (${row.panels.join('+')})`).toBe(expected[index]);
  });
  // An opening nobody touched gets the heights it would have got if the area had been known at once.
  if (before.state === before.opened.state) expect(screenAfter, `law 4, ${label}: an entry proportion`).toEqual(rowsOf(open(before.scope, before.records, d, area)));
}

/**
 * Law 5, both ways: only a sized row (holding `px`) records its preference, and one that is recorded now has its height in every holder. The one rule
 * beside it: a height that the person's own action sets or restores (`act`) comes before a preference declared earlier. An automatic row without `px`
 * has not answered.
 */
function checkRecorded(before: Session, after: Session, d: Declared, label: string, act?: Act): void {
  const { layout, wholeLayout, sharedRows, preferredSeen } = after.state;
  if (!law(5)) return;
  const recorded = Object.entries(preferredSeen ?? {}).filter(([id, px]) => px !== before.state.preferredSeen?.[id]).map(([id]) => id);
  expect(recorded.filter(id => !rowsOf(after).some(({ panels, px }) => px !== undefined && panels.includes(id))), `law 5, ${label}: recorded without a sized row`).toEqual([]);
  if (layout.mode === 'fit') return;
  const wholeRows = rowsIn(wholeLayout);
  const undone = act?.do === 'show' && !!before.state.hiddenLayout?.hidden.includes(act.id);
  for (const row of rowsOf(after)) for (const id of row.panels) {
    const asked = d.prefs[id as PanelId];
    const exact = wholeRows.find(other => samePanels(other, row));
    if (exact && recorded.includes(id)) {
      expect(exact.px, `law 5, ${label}: recorded ${id} without a sized whole row`).toBeDefined();
    }
    if (row.px === undefined) {
      const cleared = act?.do === 'preset' || act?.do === 'reset';
      expect(preferredSeen?.[id], `law 5, ${label}: unsized row ${id} must not record anew`).toBe(cleared || asked === undefined ? undefined : before.state.preferredSeen?.[id]);
      continue;
    }
    expect(preferredSeen?.[id], `law 5, ${label}: ${id} stands in a row and asks ${asked}`).toBe(asked);
    if (asked === undefined || asked <= (before.state.preferredSeen?.[id] ?? 0)) continue;
    const frozen = act !== undefined && unsizedIn(before).some(old => old.panels.includes(id));
    if (undone || frozen) continue;
    const memory = row.apart && row.panels.every(isMember) ? sharedRows?.details?.height : undefined;
    const projected = wholeRows.find(({ panels }) => panels.includes(id))?.px;
    const holders = [row.px, ...(exact ? [exact.px] : projected === undefined ? [] : [projected]), ...(memory === undefined ? [] : [memory])];
    for (const px of holders) expect(px, `law 5, ${label}: ${id} asked ${asked}, in ${JSON.stringify(holders)}`).toBeGreaterThanOrEqual(asked);
  }
}

/** The panels that came to the screen with no valid record of a place, and with no declared row or a mark that they once had another: they become tabs. */
function ordinaryArrivals(before: Session, after: Session): string[] {
  const { memory, layout } = before.state;
  const now = panelsOf(after);
  const rest = removePanels(layout, new Set(panelsOf(before).filter(id => !now.includes(id)))).layout;
  return now.filter(id => !panelsOf(before).includes(id)).filter(id => {
    const record = memory?.departures?.find(({ panelId }) => panelId === id);
    const group = locatePanel(after.state.layout, id)?.group.panels;
    const followedSlot = record && ('tab' in record.slot || group?.length === 1);
    if (followedSlot && rest && !flattenOf(record.slot) && matchesPlacement(rest, record)) return false;
    return id === 'extra' || !!record || !!memory?.marked?.includes(id);
  });
}
/** #3647, without steps: when a panel leaves and no ordinary tab comes, every shared row takes its remembered height again. */
const remembersAgain = (before: Session, after: Session, d: Declared) => !d.steps && before.state.sharedRows?.details?.height !== undefined
  && panelsOf(before).some(id => !panelsOf(after).includes(id)) && ordinaryArrivals(before, after).length === 0;

/** With steps, a step whose panels of the whole layout are not those on screen takes its rows from the whole layout again. */
function stepsAnew(before: Session, after: Session): boolean {
  const [was, now] = [panelsOf(before), panelsOf(after)];
  const shown = rowsIn(wholeOf(before.state)).flatMap(({ panels }) => panels).filter(id => now.includes(id));
  return was.length !== shown.length || was.some(id => !shown.includes(id));
}
function checkDeclared(before: Session, after: Session, d: Declared, label: string): void {
  if (!law(6) || before.state.layout.mode === 'fit' || isAutomatic(after, d)) return;
  const [again, anew] = [remembersAgain(before, after, d), d.steps && stepsAnew(before, after)];
  const remembered = before.state.sharedRows?.details?.height;
  const whole = anew ? sharesOf(wholeOf(before.state), panelsOf(after), after.state, d) : [];
  for (const row of rowsOf(after)) {
    const old = rowsOf(before).find(other => samePanels(other, row));
    if (!old || old.px === undefined || !row.apart || !row.panels.every(isMember)) continue;
    // A row without a height of its own in the whole layout opens there as for the first time.
    const own = anew ? whole.find(other => meets(other, row))?.px ?? remembered ?? preferenceOf(d, row.panels) ?? 360 : again ? remembered ?? 0 : old.px;
    expect(row.px, `law 6, ${label}: ${row.panels.join('+')} kept its members`).toBe(Math.max(own, minimumOf(d, row.panels), askedAnew(before, d, row.panels) ?? 0));
  }
}

/** A declaration places no panel. */
const declared: Gesture = { moved: [], asGroup: false };
/** The height the person dragged a row to, and with steps the panels on screen of its row of the whole layout. */
type Drag = { panels: string[]; px: number; beside: string[] };
const besideOf = (row: { panels: string[] }, s: Session) => rowsIn(wholeOf(s.state)).filter(other => meets(other, row)).flatMap(({ panels }) => panels).filter(id => panelsOf(s).includes(id)).sort();
/**
 * The drag of a row after an event: it goes on with the row, also when another panel comes into it, until the row is divided, takes an answer or is opened again.
 * With steps, the parts of one row of the whole layout share its height, so a part is divided anew when another part leaves or returns.
 */
function followDrag({ panels, px, beside }: Drag, before: Session, after: Session, d: Declared, { command, moved, asGroup }: Gesture, undo: History['undo']): Drag[] {
  const [was, now] = [panelsOf(before), panelsOf(after)];
  // A group that keeps a row to itself moves with its height. In another row it takes the height of that row.
  const own = asGroup && rowsOf(after).some(row => samePanels(row, { panels: moved }) && samePanels(row, { panels })) ? panels : panels.filter(id => !moved.includes(id));
  const [row, ...others] = rowsOf(after).filter(other => meets(other, { panels: own }));
  if (!own.length || others.length) return [];
  // A row that is away comes back as it was, by the undo record or the whole layout. There, a part leaves its height to the parts that stay, and a new
  // arrangement of the screen opens it again.
  const kept = d.steps ? command !== 'reorder' && beside.every(id => panels.includes(id)) : undo;
  if (!row) return kept ? [{ panels, px, beside }] : [];
  const changed = was.length !== now.length || was.some(id => !now.includes(id));
  const whole = rowsIn(wholeOf(before.state)).filter(other => meets(other, { panels: own }));
  const divided = d.steps && moved.length === 0 && besideOf(row, after).join() !== beside.join();
  const unplaced = d.steps && changed && whole.length === 0;
  const memberCame = row.panels.some(id => isMember(id) && !was.includes(id)) && row.panels.every(isMember);
  const remembered = !d.steps && before.state.sharedRows?.details?.height !== undefined && row.panels.every(isMember) && (memberCame || remembersAgain(before, after, d));
  const answered = Math.max(minimumOf(d, row.panels), askedAnew(before, d, row.panels) ?? 0) > px;
  return divided || unplaced || remembered || answered ? [] : [{ panels: row.panels, px, beside: besideOf(row, after) }];
}
function checkDragged(drags: Drag[], s: Session, d: Declared, area: Area, label: string): void {
  if (!law(6) || area === null) return;
  const drawn = drawnHeights(s, d, area);
  rowsOf(s).forEach((row, at) => {
    const drag = drags.find(other => samePanels(other, row));
    if (!drag) return;
    counts.dragged += 1;
    expect(drawn[at], `law 6, ${label}: ${row.panels.join('+')} was dragged to ${drag.px}`).toBe(drag.px);
  });
}

// ---- two histories of one sequence ----------------------------------------------------------------------------------------------------------
type Side = { s: Session; area: Area; history: History; drags: Drag[] };
/** Why two histories may differ from here on. Each is an exception that the model names, or the report does. */
type Ended = 'proportion used up while unmeasured' | 'minimum changed while a proportion waited' | 'automatic rows frozen' | 'proportion as seen in Fit' | 'edited in one history';

function run(start: Start, d0: Declared, bases: [Area, Area], drawnEvents: readonly Event[], literalPreferences = false): void {
  const n = numbers();
  const prefs = literalPreferences ? (given: Declared['prefs']) => given : n.prefs;
  let d: Declared = { ...d0, prefs: prefs(d0.prefs) };
  const first: Start = { ...start, main: n.next(start.main), lower: n.next(start.lower), memory: start.memory === null ? null : n.next(start.memory), seen: n.prefs(start.seen) };
  const begin = [n.area(bases[0]), n.area(bases[1])] as [Area, Area];
  const events = drawnEvents.map((e): Event => e.on === 'area' ? { ...e, areas: [n.area(e.areas[0]), n.area(e.areas[1])] }
    : e.on === 'declare' ? { ...e, prefs: prefs(e.prefs), ...(e.areas ? { areas: [n.area(e.areas[0]), n.area(e.areas[1])] } : {}) } : e);
  const record = recordOf(first);
  const records: Session['records'] = record === undefined ? {} : { A: record };
  const sides = begin.map((area): Side => {
    const s = open('A', records, d, area);
    checkOpened(s, d, area, 'open');
    return { s, area, history: anewAt(s, area), drags: [] };
  }) as [Side, Side];
  /** By scope, the stored heights that differ between the two histories, each because it comes from the screen. */
  const free: Record<string, Differing[]> = {};
  /** By scope and panel, the exact `[mine, theirs]` preference pair answered when an automatic row froze in one history only (law 5). */
  const frozenAuto: Record<string, Map<string, readonly [number | undefined, number | undefined]>> = {};
  /** The rows whose number this event worked out from the screen. */
  let spent: string[][] = [];
  /** The scopes where only one history follows the default arrangement, so that only the arrangement on screen is comparable. */
  const parted = new Set<string>();
  const editedInOne = new Set<string>();
  counts.runs += 1;
  const compare = (label: string, opens = false, before?: Session[], dBefore = d, declaration = false) => {
    const [mine, theirs] = [sides[0].s, sides[1].s];
    const { scope } = mine;
    if (law(1)) {
      // Automatic rows that only one history has frozen are the look of its screen.
      if (isAutomatic(mine, d) !== isAutomatic(theirs, d)) {
        const unsized = sides.flatMap(({ s }) => isAutomatic(s, d) ? unsizedIn(s) : []);
        end('automatic rows frozen', unsized);
      }
      if (before) {
        const answered = sides.map(({ s }) => rowsOf(s).filter(({ px }) => px !== undefined).flatMap(({ panels }) => panels));
        for (const id of declaredIds(d)) {
          // Opening with a newly declared panel may answer it. Reopening alone cannot replace an earlier pair.
          if (opens && (declaredIds(dBefore).includes(id) || frozenAuto[scope]?.has(id))) continue;
          const sized = answered.map(panels => panels.includes(id));
          if (sized[0] === sized[1]) continue;
          const answering = sized[0] ? 0 : 1;
          const previous = before[answering]!;
          const freezes = !opens && isAutomatic(previous, dBefore) && unsizedIn(previous).some(({ panels }) => panels.includes(id));
          const declaredNow = declaration && (dBefore.prefs[id as PanelId] !== d.prefs[id as PanelId] || !panelsOf(previous).includes(id));
          if (!freezes && !declaredNow) continue;
          const pair = before.map(({ state }, at) => at === answering ? d.prefs[id as PanelId] : state.preferredSeen?.[id]);
          if (pair[0] !== pair[1]) {
            const map = frozenAuto[scope] ?? (frozenAuto[scope] = new Map());
            map.set(id, [pair[0], pair[1]]);
          }
        }
      }
      const ignored = frozenAuto[scope];
      if (ignored) {
        for (const [id, [left, right]] of ignored) {
          const [a, b] = [mine.state.preferredSeen?.[id], theirs.state.preferredSeen?.[id]];
          if (a === b || a !== left || b !== right) ignored.delete(id);
        }
      }
      // An opening reads what was saved, which can still differ where the two screens had become the same.
      const [saved, other] = [mine, theirs].map(({ records }) => JSON.parse(records[scope] ?? '{"layout":{"mode":"stack","rows":[]}}') as WorkspaceState) as [WorkspaceState, WorkspaceState];
      const from = [...free[scope] ?? [], ...opens ? differences(saved, other) : []];
      const waiting = sides.flatMap(({ s }) => waitingIn(s, d));
      const rows = parted.has(scope) ? [] : differences(mine.state, theirs.state);
      const now = rows.filter(cell => cell.holder === 'screen' && [...waiting, ...spent.map(panels => ({ panels }))].some(row => meets(row, cell)));
      // Whether an answer is higher than a row of the undo record, which ends it, depends on heights that already differ.
      const undone = !mine.state.hiddenLayout !== !theirs.state.hiddenLayout && from.some(({ holder }) => holder === 'undo');
      const unexplained = rows.filter(cell => !now.includes(cell) && !(undone && cell.holder === 'undo') && ![...from, ...now].some(source => comesFrom(cell, source, cell.holder === 'whole' && rowsOf(mine).filter(row => meets(row, cell)).length > 1)));
      expect(unexplained, `law 1, ${label}: stored on ${sides[0].area}, and on ${sides[1].area}`).toEqual([]);
      const filteredSeen = (prefs: WorkspaceState['preferredSeen']) => Object.fromEntries(Object.entries(prefs ?? {}).filter(([id]) => !ignored?.has(id)));
      const seen = ({ state }: Session) => ({ mode: state.layout.mode, rows: rowsOf({ ...mine, state }).map(({ panels }) => panels), ...(parted.has(scope) ? {} : { seen: filteredSeen(state.preferredSeen) }) });
      expect(seen(theirs), `law 1, ${label}: the arrangement and the recorded preferences`).toEqual(seen(mine));
      // Whether a preset or reset changes a proportion is seen at the last known fit height, which can be another one in each history. Then the rows differ. Nothing else is an edit in one history.
      const unlike = mine.edited !== theirs.edited || mine.opened.hasStoredState !== theirs.opened.hasStoredState;
      if (unlike && !editedInOne.has(scope)) expect(rows.length + from.length + Number(parted.has(scope)), `law 1, ${label}: an edit in one history only`).toBeGreaterThan(0);
      const differing = rows.filter(({ holder }) => holder === 'screen').length;
      counts.compared += rowsOf(mine).length - differing;
      counts.free += differing;
      free[scope] = rows;
      if (unlike) editedInOne.add(scope); else editedInOne.delete(scope);
    }
    spent = [];
  };
  const end = (why: Ended, rows: { panels: string[] }[]) => {
    if (rows.length === 0) return;
    spent.push(...rows.map(({ panels }) => panels));
    counts.ended[why] = (counts.ended[why] ?? 0) + 1;
  };
  /** The rows that had no number before the event and got one from it. */
  const spend = (before: Session[], dBefore: Declared) => {
    before.forEach((s, at) => {
      const now = rowsOf(sides[at as 0 | 1].s).filter(({ px }) => px !== undefined);
      const given = now.filter(row => unsizedIn(s).some(old => meets(old, row)));
      if (!isAutomatic(s, dBefore)) end('proportion used up while unmeasured', given);
      // They are frozen at the heights they were drawn at.
      else if (sides[0].area !== sides[1].area) end('automatic rows frozen', given);
    });
  };
  compare('open');
  sides.forEach(({ s, history, area }) => { checkDrawn(s, history, d, area, 'open'); });
  events.forEach((e, index) => {
    const label = `event ${index} ${JSON.stringify(e)}`;
    // Receiving the same minimum only changes the viewport. PanelWorkspace sees the same declaration identity.
    const measurement = e.on === 'area' ? e.areas : e.on === 'declare' && e.minimum === d.minimum ? e.areas : undefined;
    if (measurement) {
      sides.forEach((side, at) => {
        const before = side.s;
        const area = measurement[at as 0 | 1];
        side.area = area;
        side.s = observe(before, d, area);
        checkObserved(before, side.s, d, area, label);
        side.history = observedAt(side.history, before, side.s, d, area);
        checkDrawn(side.s, side.history, d, area, label);
        checkDragged(side.drags, side.s, d, area, label);
      });
      compare(label);
      return;
    }
    if (e.on === 'act') {
      const dBatch = d;
      const batches = sides.map(({ s }) => ({ from: s, commands: [] as Command[] }));
      for (const act of e.acts) {
        const before = sides.map(({ s }) => s);
        const reach = Math.min(...sides.map(({ area }) => area ?? Infinity));
        const stored = act.do === 'resizeToStored' ? before.map(s => rowsOf(s)[act.row]?.px) : [];
        const a: Act = act.do === 'resize' || act.do === 'dockResize' ? { ...act, px: n.next(Math.min(act.px, reach), -1) }
          : act.do === 'resizeToStored' && stored[0] !== undefined && stored[0] === stored[1] && stored[0] <= reach ? { do: 'resize', row: act.row, px: stored[0] } : act;
        const commands = sides.map(({ s }) => commandOf(a, s, reach));
        const drag = draggedBy(a);
        // A drag that ends where the row is drawn is no drag, and the two histories do not draw it at the same height.
        if (drag && sides.some(({ s, area }) => drawnHeights(s, d, area ?? 1_000_000)[drag.row] === Math.max(minimumOf(d, rowsOf(s)[drag.row]?.panels ?? []), drag.px))) continue;
        const dAct = a.do === 'delete' && a.id !== 'main' ? { ...d, shown: { ...d.shown, [a.id]: false } } : d;
        sides.forEach((side, at) => {
          const command = commands[at];
          if (!command) return;
          const s0 = side.s;
          batches[at]?.commands.push(command);
          side.s = dispatch(s0, [command], dAct, side.area);
          const gesture = gestureOf(a, s0, d);
          const anew = a.do === 'preset' || a.do === 'reset';
          // A preset or reset that finds the same heights still gives them anew.
          if (side.s.state === s0.state && !anew) return;
          // A panel that a preset leaves away keeps its record; a reset forgets it.
          if (anew) side.history = anewAt(side.s, side.area, a.do === 'preset' ? side.history.left : undefined);
          else if (a.do === 'mode' && a.mode === 'stack' && s0.state.layout.mode === 'fit') side.history = enteredAt(s0, side.s, side.area, dAct, side.history.left);
          else side.history = follow(side.history, s0, side.s, side.area, dAct, d, gesture);
          checkRecorded(s0, side.s, dAct, label, a);
          checkDrawn(side.s, side.history, dAct, side.area, label);
          side.drags = anew || a.do === 'mode' ? [] : side.drags.flatMap(old => followDrag(old, s0, side.s, dAct, gesture, side.history.undo));
          const target = drag && rowsOf(s0)[drag.row];
          if (target) side.drags = [...side.drags.filter(old => !meets(old, target)), { panels: target.panels, px: Math.max(drag.px, minimumOf(d, target.panels)), beside: besideOf(target, side.s) }];
          checkDragged(side.drags, side.s, dAct, side.area, label);
        });
        d = dAct;
        if ((a.do === 'preset' || a.do === 'reset') && sides[0].s.state.layout.mode === 'stack') {
          for (const { panels } of rowsOf(sides[0].s)) for (const id of panels) frozenAuto[sides[0].s.scope]?.delete(id);
        }
        spend(before, d);
        if (a.do === 'mode' && a.mode === 'stack' && before.some(s => s.state.layout.mode === 'fit')) {
          const sizes = before.map(({ state }) => JSON.stringify(state.layout.mode === 'fit' && state.layout.root.type === 'branch' ? state.layout.root.sizes : []));
          const [mine, theirs] = sides.map(({ s }) => JSON.stringify(rowsOf(s)));
          // Without a measurement, an own Fit-to-Stack switch does not wait for Fit weights and answers at 360px (floored by minimum) at once.
          const [left, right] = sides.map(({ s }) => rowsOf(s).map(({ px }) => px));
          const atPlain = (own: Side, panels: readonly string[], px?: number, other?: number) => own.area === null && px === Math.max(360, minimumOf(d, panels)) && other !== px;
          end('proportion used up while unmeasured', rowsOf(sides[0].s).flatMap(({ panels }, at) => atPlain(sides[0], panels, left?.[at], right?.[at]) || atPlain(sides[1], panels, right?.[at], left?.[at]) ? [{ panels }] : []));
          if (sizes[0] !== sizes[1] && mine !== theirs) end('proportion as seen in Fit', sides.flatMap(({ s }) => rowsOf(s)));
        }
        compare(label, false, before);
      }
      // Two commands of one dispatch are reduced before anything is observed or declared, and a deleted panel is undeclared for all of them.
      batches.forEach(({ from, commands }, at) => {
        const { area } = sides[at as 0 | 1];
        if (!law(2) || commands.length < 2) return;
        counts.batches += 1;
        const deleted = commands.flatMap(command => command.type === 'delete' ? [command.panelId] : []);
        const narrowed = deleted.length ? { ...dBatch, deleted } : dBatch;
        const [together, apart] = [dispatch(from, commands, narrowed, area), commands.reduce((s, command) => dispatch(s, [command], narrowed, area), from)]
          .map(s => declare(s, narrowed, d, area).state);
        expect(together, `law 2, ${label}: in one dispatch on ${area}`).toEqual(apart);
      });
      return;
    }
    if (e.on === 'area') return;
    const dBefore = d;
    d = declaredAfter(d, e);
    const before = sides.map(({ s }) => s);
    // The measured history has given the row its share under the minimum of then.
    const waited = before.map(s => waitingIn(s, dBefore));
    if (d.minimum !== dBefore.minimum && (waited[0]?.length === 0) !== (waited[1]?.length === 0)) end('minimum changed while a proportion waited', waited.flat());
    sides.forEach((side, at) => {
      const firstMeasurement = e.on === 'declare' && e.areas && side.area === null && e.areas[at as 0 | 1] !== null;
      if (e.on === 'declare' && e.areas) side.area = e.areas[at as 0 | 1];
      const s0 = side.s;
      const anewDefault = e.on === 'declare' && followsDefault(s0, dBefore, d);
      if (e.on === 'open') {
        side.s = enter(s0, e.scope, dBefore, d, side.area);
        side.history = anewAt(side.s, side.area);
        side.drags = [];
        checkOpened(side.s, d, side.area, label);
      } else {
        side.s = declare(s0, dBefore, d, side.area);
        side.history = anewDefault ? anewAt(side.s, side.area) : follow(side.history, s0, side.s, side.area, d, dBefore, declared);
        if (firstMeasurement && waitingIn(s0, dBefore).length) {
          counts.simultaneous += 1;
          const expected = expectedWaitingPx(s0, d);
          const waiting = waitingIn(s0, dBefore);
          for (const row of rowsOf(side.s)) {
            if (!waiting.some(old => samePanels(old, row))) continue;
            expect(row.px, `law 4, ${label}: a measurement and minimum together`).toBe(observedHeight(expected, s0, row));
          }
          const wholeBefore = rowsIn(s0.state.wholeLayout);
          if (wholeBefore.length) {
            expect(rowsIn(side.s.state.wholeLayout ?? side.s.state.layout), `law 4, ${label}: whole layout at a measurement and minimum`).toEqual(
              wholeBefore.map(row => ({ ...row, px: row.px ?? (waiting.some(old => samePanels(old, row)) ? observedHeight(expected, s0, row) : undefined) })),
            );
          }
        }
        if (e.areas && side.area !== null) side.history = settleHistory(side.history, side.area);
        if (!anewDefault) { checkDeclared(s0, side.s, d, label); checkRecorded(s0, side.s, d, label); }
      }
      checkDrawn(side.s, side.history, d, side.area, label);
      side.drags = anewDefault || e.on === 'open' ? [] : side.drags.flatMap(old => followDrag(old, s0, side.s, d, declared, side.history.undo));
      checkDragged(side.drags, side.s, d, side.area, label);
    });
    if (e.on === 'declare' && before.every(s => followsDefault(s, dBefore, d))) frozenAuto[sides[0].s.scope]?.clear();
    if (e.on === 'declare' && !before.every(s => followsDefault(s, dBefore, d))) spend(before, dBefore);
    // Only the history without that edit follows the new default, or finds nothing stored.
    const follows = before.map(s => e.on === 'declare' ? followsDefault(s, dBefore, d) : s.edited);
    if (follows[0] !== follows[1]) {
      parted.add(before[0]?.scope ?? '');
      end('edited in one history', sides.flatMap(({ s }) => rowsOf(s)));
    }
    compare(label, e.on === 'open', before, dBefore, true);
  });
}

it('C17: a previously answered preference still sizes the exact waiting whole row on return', () => {
  run(
    { rows: 'detail', main: 250, lower: 200, memory: null, seen: { detail: 900 }, hidden: false },
    { steps: true, shown: { third: true }, prefs: { detail: 300 }, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'act', acts: [{ do: 'reorder' }, { do: 'dropBelow', id: 'main', row: 0 }] },
      { on: 'declare', shown: { third: false, detail: true }, prefs: {}, revise: true },
    ],
  );
});

it('C17: remembered height and an older preference fill a returning whole row together', () => {
  run(
    { rows: 'detail', main: 200, lower: 250, memory: 200, seen: { detail: 900 }, hidden: false },
    { steps: true, shown: { third: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'act', acts: [{ do: 'reorder' }] },
      { on: 'declare', shown: { peer: true, detail: true }, prefs: { detail: 300 }, revise: true },
    ],
  );
});

it('C19 104729: a surviving part takes its share of the refitted whole row when its siblings go away', () => {
  run(
    { rows: 'column', main: 200, lower: 250, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { detail: true, peer: false, third: true, low: false, extra: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'act', acts: [{ do: 'move', id: 'main', to: 'extra', at: 'top', whole: false }, { do: 'resizeToStored', row: 0 }] },
      { on: 'declare', shown: {}, prefs: {}, revise: false, minimum: 700 },
      { on: 'act', acts: [{ do: 'move', id: 'third', to: 'detail', at: 'center', whole: false }, { do: 'dropBelow', id: 'main', row: 2 }] },
      { on: 'declare', shown: { third: false, detail: false }, prefs: {}, revise: true },
    ],
  );
});

it('C19 54321: a part keeps its share of a whole-row limit after a sibling is moved', () => {
  run(
    { rows: 'column', main: 200, lower: 850, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { detail: true, peer: false, third: true, low: false, extra: false }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'declare', shown: { extra: true }, prefs: {}, revise: true },
      { on: 'act', acts: [{ do: 'drop', id: 'main', to: 'third', at: 'top', whole: true }, { do: 'dropBelow', id: 'detail', row: 2 }] },
    ],
  );
});

it('a preference raised under a minimum lends its draw to a later split', () => {
  run(
    { rows: 'column', main: 200, lower: 250, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { detail: true }, prefs: {}, minimum: 700, revision: 0 },
    [300, 300],
    [
      { on: 'declare', shown: {}, prefs: { third: 900 }, revise: true },
      { on: 'declare', shown: { third: true }, prefs: {}, revise: true },
      { on: 'declare', shown: { extra: true }, prefs: {}, revise: true },
    ],
  );
});

it('moving a sibling after a minimum-only raise preserves the whole limit', () => {
  run(
    { rows: 'column', main: 250, lower: 250, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { peer: true, third: true }, prefs: {}, minimum: 700, revision: 0 },
    [300, 300],
    [
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: true },
      { on: 'declare', shown: { extra: true }, prefs: {}, revise: true },
      { on: 'act', acts: [{ do: 'move', id: 'peer', to: 'main', at: 'center', whole: false }] },
    ],
  );
});

it('a shared remembered height can be the first whole-row answer above its preference', () => {
  run(
    { rows: 'pair', main: 250, lower: 250, memory: 304, seen: {}, hidden: false },
    { steps: true, shown: { low: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'act', acts: [{ do: 'reorder' }, { do: 'hide', id: 'main' }] },
      { on: 'declare', shown: { detail: true }, prefs: { detail: 300 }, revise: true },
      { on: 'declare', shown: { peer: true }, prefs: {}, revise: true },
    ],
  );
});

it('a raised whole row keeps the prior screen draw when its minimum later falls', () => {
  run(
    { rows: 'none', main: 200, lower: 250, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { low: true }, prefs: {}, minimum: 200, revision: 0 },
    [400, 300],
    [
      { on: 'declare', shown: { third: true }, prefs: {}, revise: true },
      { on: 'declare', shown: {}, prefs: { detail: 480 }, revise: false, minimum: 700 },
      { on: 'act', acts: [{ do: 'hide', id: 'low' }, { do: 'move', id: 'main', to: 'main', at: 'center', whole: false }] },
      { on: 'area', areas: [300, 300] },
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: true },
      { on: 'declare', shown: {}, prefs: {}, revise: false, minimum: 200, areas: [300, 300] },
    ],
  );
});

it('a returning row answers a preference from the screen draw, even if its away record was taller', () => {
  run(
    { rows: 'none', main: 250, lower: 200, memory: 200, seen: {}, hidden: false },
    { steps: true, shown: {}, prefs: {}, minimum: 200, revision: 0 },
    [900, 300],
    [
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: false },
      { on: 'act', acts: [{ do: 'resize', row: 0, px: 250 }, { do: 'hide', id: 'main' }] },
      { on: 'declare', shown: { detail: false }, prefs: {}, revise: true },
      { on: 'area', areas: [300, 300] },
      { on: 'declare', shown: { third: true }, prefs: { detail: 900 }, revise: true },
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: true },
    ],
  );
});

it('a panel coming back as an ordinary tab leaves an unrelated shared row at its own height', () => {
  run(
    { rows: 'detail', main: 250, lower: 250, memory: 250, seen: {}, hidden: false },
    { steps: false, shown: { low: true, peer: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: true },
      { on: 'act', acts: [{ do: 'move', id: 'low', to: 'detail', at: 'bottom', whole: false }, { do: 'move', id: 'main', to: 'main', at: 'center', whole: false }] },
      { on: 'declare', shown: { low: false }, prefs: {}, revise: false },
      { on: 'act', acts: [{ do: 'dropBelow', id: 'detail', row: 0 }] },
      { on: 'declare', shown: { low: true, peer: false }, prefs: {}, revise: false },
    ],
  );
});

it('a returning whole row supplies its limit when the former screen row splits', () => {
  run(
    { rows: 'column', main: 200, lower: 360, memory: null, seen: {}, hidden: false },
    { steps: true, shown: {}, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'area', areas: [300, 300] },
      { on: 'declare', shown: { third: true }, prefs: {}, revise: true },
      { on: 'declare', shown: { peer: true }, prefs: {}, revise: false },
      { on: 'declare', shown: { extra: true }, prefs: {}, revise: true },
    ],
  );
});

it.each([false, true])('a command preserves the minimum draw of its waiting destination (steps %s)', steps => {
  run(
    { rows: 'none', main: 250, lower: 200, memory: null, seen: {}, hidden: false },
    { steps, shown: { detail: true, third: true }, prefs: { main: 300 }, minimum: 700, revision: 0 },
    [300, null],
    [
      { on: 'act', acts: [{ do: 'move', id: 'main', to: 'third', at: 'center', whole: false }, { do: 'hide', id: 'main' }] },
      { on: 'declare', shown: {}, prefs: {}, revise: false, minimum: 200, areas: [300, 300] },
    ],
  );
});

it('a waiting joined limit is resolved from its parts even when each part fits at first measurement', () => {
  run(
    { rows: 'column', main: 200, lower: 200, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { detail: true, low: true, extra: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, null],
    [
      { on: 'act', acts: [{ do: 'delete', id: 'low' }, { do: 'hide', id: 'extra' }] },
      { on: 'area', areas: [300, 300] },
    ],
  );
});

it('a returning placed row keeps its limit when an unplaced panel joins it again', () => {
  run(
    { rows: 'none', main: 200, lower: 200, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { peer: true, low: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'declare', shown: { detail: true }, prefs: {}, revise: true },
      { on: 'area', areas: [300, 300] },
      { on: 'act', acts: [{ do: 'move', id: 'peer', to: 'main', at: 'bottom', whole: false }] },
      { on: 'declare', shown: { peer: false, third: true }, prefs: {}, revise: false, minimum: 200 },
      { on: 'declare', shown: { peer: true }, prefs: {}, revise: true },
    ],
  );
});

it('observation does not assign a whole row the height of a screen row that already had one', () => {
  run(
    { rows: 'none', main: 200, lower: 250, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { peer: true, low: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, 300],
    [
      { on: 'area', areas: [300, 300] },
      { on: 'act', acts: [{ do: 'hide', id: 'tab' }] },
      { on: 'declare', shown: { peer: false }, prefs: {}, revise: true },
      { on: 'declare', shown: { peer: true }, prefs: {}, revise: true },
    ],
  );
});

it('opening with a newly declared panel accounts for only the history that can answer it', () => {
  run(
    { rows: 'none', main: 200, lower: 200, memory: null, seen: {}, hidden: false },
    { steps: true, shown: { extra: true }, prefs: {}, minimum: 200, revision: 0 },
    [300, null],
    [
      { on: 'declare', shown: {}, prefs: { peer: 300 }, revise: false },
      { on: 'act', acts: [{ do: 'move', id: 'extra', to: 'main', at: 'right', whole: false }] },
      { on: 'open', scope: 'A', shown: { peer: true } },
    ],
  );
});

it('C13: resumes comparing preferredSeen once a later common declaration is answered after automatic-row freeze', () => {
  const s0: Start = { rows: 'none', main: 300, lower: 300, memory: null, seen: {}, hidden: false };
  const d0: Declared = { steps: false, shown: { third: true }, prefs: { third: 300 }, minimum: 200, revision: 0 };
  // Side 0 opens measured (600), side 1 opens unmeasured (null): dragging freezes automatic rows in side 0 only, then both freeze and answer 900.
  run(s0, d0, [600, null], [
    { on: 'act', acts: [{ do: 'resize', row: 0, px: 280 }] },
    { on: 'area', areas: [600, 400] },
    { on: 'act', acts: [{ do: 'resize', row: 0, px: 290 }] },
    { on: 'declare', shown: {}, prefs: { third: 900 }, revise: false },
    { on: 'act', acts: [{ do: 'mode', mode: 'fit' }] },
  ], true);
});

describe.each([['without steps', false], ['with steps', true]])('row heights %s', (name, steps) => {
  it.each(seeds)('hold their laws in every history of the visible height (seed %i)', seed => {
    Object.assign(counts, { runs: 0, compared: 0, drawn: 0, dragged: 0, batches: 0, free: 0, wholeWithScreenRow: 0, wholeWithoutScreenRow: 0, simultaneous: 0, ended: {} });
    fc.assert(fc.property(start, declaration(steps), fc.tuple(areas, areas), fc.array(event, { maxLength: 14 }), (initial, d, areas, events) => run(initial, d, areas, events)), { seed, numRuns: runs });
    process.stdout.write(`LAWS ${name} seed ${seed}: ${JSON.stringify(counts)}\n`);
  }, 600_000);
});
