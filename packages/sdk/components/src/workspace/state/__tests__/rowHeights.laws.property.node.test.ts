// The laws of row heights (#3660). A row holds a height, which is stored, and a limit of the drawing, which is only in memory. Whoever gives a row a number
// the person did not drag sets its limit too, from the visible height of that moment. A number the person dragged has no limit.
//
// 1 Stored: the same events give the same stored heights, whatever the visible height was at each of them.
//   Exception: a number that is defined by the screen (a share of it, or the look of it) depends on the screen at the moment it is worked out.
// 2 Drawn: a row is drawn at max(minimum, min(height, the visible height when its number was given, or at the first observation after that)).
//   Exception, with steps: the parts of one row of the whole layout share its one limit, so in a window lower than the wished heights a part can change
//   height when its sibling leaves or returns, never above the sum of the parts as drawn, until the next opening.
// 3 After an opening, drawn = max(minimum, min(stored, visible)).
// 4 An observation changes no stored height except of a row that waits for an entry proportion.
// 5 A preference is recorded only when the row, the shared memory and the whole layout hold it.
// 6 A dragged height is not limited before the next opening, and a declaration changes no shared row whose own members stayed.
//   Exceptions, with steps: a row without a height of its own in the whole layout opens again at each step; a height only a minimum raised goes back;
//   a member that leaves or returns divides its row. Without steps, a panel that leaves gives every shared row its remembered height again (#3647).
//
// Each sequence of events runs twice, with two histories of the visible height. Laws 1 and 4 to 6 compare states, and law 1 goes on with the other rows
// when a number was worked out from the screen. Law 2 compares the drawing with `rowHeightLimits`, which works out one height for every row from the
// events and never reads a limit from the state. `rowHeights.sequences` holds fixed sequences with the drawn heights written out.
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { locatePanel } from '../../../dock/engine/tree';
import { serializePreference } from '../storage';
import type { Command, WorkspaceState } from '../types';
import { carryWhole, wholeOf } from '../wholeLayout';
import { declare, declaredIds, dispatch, drawnHeights, enter, followsDefault, group, isAutomatic, minimumOf, MEMBERS, observe, open, panelsOf, preferenceOf, rowsIn, specOf, split, UNIVERSE,
  type Area, type Declared, type PanelId, type Session } from './rowHeightSession';
import { anewAt, drawnAt, follow, observedAt, sharesOf, type Gesture, type History } from './rowHeightLimits';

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
  | { do: 'reorder' | 'reset' }
  | { do: 'mode'; mode: 'fit' | 'stack' }
  | { do: 'preset'; id: 'base' | 'wide' };
type Event =
  | { on: 'act'; acts: Act[] }
  /** The visible height of either history. */
  | { on: 'area'; areas: [Area, Area] }
  | { on: 'declare'; shown: Declared['shown']; prefs: Declared['prefs']; minimum?: number; revise: boolean }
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
  { weight: 1, arbitrary: fc.record({ do: fc.constantFrom('reorder' as const, 'reset' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('mode' as const), mode: fc.constantFrom('fit' as const, 'stack' as const, 'stack' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('preset' as const), id: fc.constantFrom('base' as const, 'wide' as const) }) },
);
const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 6, arbitrary: fc.array(act, { minLength: 1, maxLength: 2 }).map((acts): Event => ({ on: 'act', acts })) },
  { weight: 4, arbitrary: fc.tuple(areas, areas).map((pair): Event => ({ on: 'area', areas: pair })) },
  { weight: 5, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: toggled, prefs: preferences, revise: fc.nat(5).map(at => at === 0) }) },
  { weight: 1, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: toggled, prefs: preferences, revise: fc.boolean(), minimum: fc.constantFrom(200, 200, RAISED_MINIMUM) }) },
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
const draggedRow = (a: Act) => a.do === 'resize' || a.do === 'dockResize' ? a.row : undefined;
function gestureOf(a: Act, s: Session, d: Declared): Gesture {
  // The first command takes the panels nobody placed into the whole layout, where they stand.
  const all = rowsIn(wholeOf(s.state.wholeLayout ? carryWhole(s.state, s.state, specOf(d)) : s.state));
  const asGroup = (a.do === 'drop' && a.whole) || (a.do === 'moveBelow' && all.some(({ panels }) => panels.length === 1 && panels[0] === a.id));
  const moves = a.do === 'moveBelow' || a.do === 'move' || a.do === 'split' || a.do === 'drop' || a.do === 'dropBelow';
  return { dragged: draggedRow(a), moved: a.do === 'drop' && a.whole ? groupOf(s, a.id) : moves ? [a.id] : [], asGroup, command: true, keepsPlaces: a.do === 'hide' || a.do === 'show' };
}

function declaredAfter(d: Declared, e: Extract<Event, { on: 'declare' | 'open' }>): Declared {
  if (e.on === 'open') return { ...d, shown: { ...d.shown, ...e.shown } };
  return { ...d, shown: { ...d.shown, ...e.shown }, prefs: { ...d.prefs, ...e.prefs }, minimum: e.minimum ?? d.minimum, revision: d.revision + Number(e.revise) };
}

// ---- law 2: how high a row is drawn ---------------------------------------------------------------------------------------------------------
/** What was checked: rows compared between the histories and rows `free` of it, drawn rows, drawn rows after a drag, dispatches of two commands. */
const counts = { runs: 0, compared: 0, drawn: 0, dragged: 0, batches: 0, free: 0, ended: {} as Record<string, number> };
const rowsOf = (s: Session) => rowsIn(s.state.layout);

function checkDrawn(s: Session, history: History, d: Declared, area: Area, label: string): void {
  if (area === null || !law(2) || s.state.layout.mode !== 'stack') return;
  const drawn = drawnHeights(s, d, area);
  history.screen.forEach((row, at) => {
    if (row.px === undefined) return;
    counts.drawn += 1;
    expect(drawn[at], `law 2, ${label}: ${row.panels.join('+')} holds ${row.px} and is drawn on ${area}`).toBe(drawnAt(row, minimumOf(d, row.panels), area));
  });
}

// ---- law 1: what a session stores -----------------------------------------------------------------------------------------------------------
const samePanels = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.length === right.panels.length && left.panels.every(id => right.panels.includes(id));
const isMember = (id: string) => (MEMBERS as readonly string[]).includes(id);
const holdersOf = ({ layout, wholeLayout, hiddenLayout, otherMode }: WorkspaceState) =>
  ({ screen: rowsIn(layout), whole: rowsIn(wholeLayout), undo: rowsIn(hiddenLayout?.base), kept: rowsIn(otherMode?.layout) });
/** What the holders store, without the numbers of the panels in `free`. The height that members share is one of their numbers. */
const storedOf = (state: WorkspaceState, free: ReadonlySet<string>) => ({
  mode: state.layout.mode, memory: [...free].some(isMember) ? 'free' : state.sharedRows?.details?.height,
  seen: Object.fromEntries(Object.entries(state.preferredSeen ?? {}).filter(([id]) => !free.has(id))),
  ...Object.fromEntries(Object.entries(holdersOf(state)).map(([holder, rows]) => [holder, rows.map(({ panels, px }) => [panels, panels.some(id => free.has(id)) ? 'free' : px])])),
});
const serialized = (state: WorkspaceState) => serializePreference(state);
const unsizedIn = (s: Session) => rowsOf(s).flatMap(({ panels, px }) => px === undefined ? panels : []);
/** The panels of the rows that wait for their entry proportion. */
const waitingIn = (s: Session, d: Declared) => isAutomatic(s, d) ? [] : unsizedIn(s);
/** The panels that stand in one row with one of `free` in any holder: their number comes from the same row. */
function withRowmates(free: Iterable<string>, states: WorkspaceState[]): Set<string> {
  const all = new Set(free);
  const rows = states.flatMap(state => Object.values(holdersOf(state)).flat());
  for (let size = -1; size !== all.size;) {
    size = all.size;
    rows.filter(({ panels }) => panels.some(id => all.has(id))).forEach(({ panels }) => { panels.forEach(id => all.add(id)); });
  }
  return all;
}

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
  const waiting = area === null ? [] : waitingIn(before, d);
  const free = withRowmates(waiting, [before.state]);
  expect(storedOf(after.state, free), `law 4, ${label}: an observation changed a stored height`).toEqual(storedOf(before.state, free));
  if (waiting.length === 0) return;
  expect(waitingIn(after, d), `law 4, ${label}: a row still waits`).toEqual([]);
  // An opening nobody touched gets the heights it would have got if the area had been known at once.
  if (before.state === before.opened.state) expect(rowsOf(after), `law 4, ${label}: an entry proportion`).toEqual(rowsOf(open(before.scope, before.records, d, area)));
}
function checkRecorded(before: Session, after: Session, d: Declared, label: string, command?: Act['do']): void {
  if (!law(5)) return;
  const { sharedRows, wholeLayout, hiddenLayout, preferredSeen } = after.state;
  for (const [id, asked] of Object.entries(preferredSeen ?? {})) {
    if (asked <= (before.state.preferredSeen?.[id] ?? 0)) continue;
    const holding = (layout: WorkspaceState['layout'] | undefined) => rowsIn(layout).find(({ panels }) => panels.includes(id));
    const [row, whole, undo] = [holding(after.state.layout), holding(wholeLayout), holding(hiddenLayout?.base)];
    // The undo of a hide gives the saved height back, whatever the panel declared meanwhile (`commands.reopenDeclaration`).
    const saved = holding(before.state.hiddenLayout?.base);
    if (command === 'show' && saved && row && row.px === saved.px) continue;
    expect(row ?? whole ?? undo, `law 5, ${label}: ${id} asked ${asked} and no row holds it`).toBeDefined();
    const memory = sharedRows?.details?.height;
    // A row without a height takes the remembered one, else the preference, when it gets one.
    for (const [holder, own] of Object.entries({ row, whole, undo })) if (own) expect(own.px ?? (own.apart && own.panels.every(isMember) ? memory : undefined) ?? asked, `law 5, ${label}: ${id} asked ${asked}, ${holder}`).toBeGreaterThanOrEqual(asked);
    if (memory !== undefined && row?.apart && row.panels.every(isMember)) expect(memory, `law 5, ${label}: ${id} in the shared memory`).toBeGreaterThanOrEqual(asked);
  }
}
function checkDeclared(before: Session, after: Session, d0: Declared, d: Declared, label: string): void {
  if (!law(6) || before.state.layout.mode === 'fit') return;
  const [was, now] = [panelsOf(before), panelsOf(after)];
  const arrived = now.filter(id => !was.includes(id));
  const departed = was.filter(id => !now.includes(id));
  for (const row of rowsOf(after)) {
    const old = rowsOf(before).find(({ panels }) => panels.length === row.panels.length && panels.every(id => row.panels.includes(id)));
    if (!old || old.px === undefined || !row.apart || !row.panels.every(isMember)) continue;
    const own = rowsIn(before.state.wholeLayout ?? before.state.layout).find(({ panels }) => row.panels.some(id => panels.includes(id)));
    // With steps, a row without a height of its own in the whole layout opens again at every step, by the same rules.
    if (d.steps && own?.px === undefined) continue;
    const minimum = minimumOf(d, row.panels);
    const remembered = before.state.sharedRows?.details?.height;
    // #3647, without steps: a panel that leaves gives every shared row its remembered height again, unless an ordinary tab arrives too.
    const again = !d.steps && departed.length > 0 && remembered !== undefined;
    const bases = again ? [remembered, ...(arrived.length > 0 ? [old.px] : [])] : [old.px];
    const asked = preferenceOf(d, row.panels) ?? 0;
    const owed = asked > (preferenceOf(d0, row.panels) ?? 0) || row.panels.some(id => (before.state.preferredSeen?.[id] ?? 0) < (d.prefs[id as PanelId] ?? 0));
    // With steps, a member that leaves or returns to a column of the row divides it anew. And the whole layout does not take a height that only a
    // minimum raised, so the row goes back to its own once that minimum has ended.
    const siblings = own?.panels.some(id => !row.panels.includes(id) && (arrived.includes(id) || departed.includes(id)));
    const share = d.steps && (siblings || (old.px === RAISED_MINIMUM && minimum < RAISED_MINIMUM))
      ? sharesOf(before.state.wholeLayout, now, after.state, d).find(({ panels }) => panels.some(id => row.panels.includes(id)))?.px : undefined;
    if (share !== undefined) bases.push(share);
    const allowed = bases.flatMap(px => [Math.max(px, minimum), ...(owed ? [Math.max(px, minimum, asked)] : [])]);
    expect(allowed, `law 6, ${label}: ${row.panels.join('+')} kept its members`).toContain(row.px);
  }
}
/** The height the person dragged a row to, for as long as that row is there. */
type Drag = { panels: string[]; px: number };
/** With steps, the panels of one row of the whole layout share its height, so a drag of a part ends when another part leaves or returns. */
const stillWhole = (drags: Drag[], before: Session, after: Session) => drags.filter(({ panels }) => {
  const [was, now] = [panelsOf(before), panelsOf(after)];
  const own = rowsIn(before.state.wholeLayout).filter(row => row.panels.some(id => panels.includes(id))).flatMap(row => row.panels);
  return own.every(id => panels.includes(id) || was.includes(id) === now.includes(id));
});
function checkDragged(drags: Drag[], s: Session, d: Declared, area: Area, label: string): void {
  if (!law(6) || area === null) return;
  const drawn = drawnHeights(s, d, area);
  rowsOf(s).forEach((row, at) => {
    const drag = drags.find(other => samePanels(other, row));
    if (!drag) return;
    counts.dragged += 1;
    expect(drawn[at], `law 6, ${label}: ${row.panels.join('+')} was dragged to ${drag.px}`).toBeGreaterThanOrEqual(drag.px);
  });
}

// ---- two histories of one sequence ----------------------------------------------------------------------------------------------------------
type Side = { s: Session; area: Area; history: History; drags: Drag[] };
/** Why two histories may differ from here on. Each is an exception that the model names, or the report does. */
type Ended = 'proportion used up while unmeasured' | 'minimum changed while a proportion waited' | 'automatic rows frozen' | 'proportion as seen in Fit' | 'edited in one history';

function run(start: Start, d0: Declared, bases: [Area, Area], drawnEvents: readonly Event[]): void {
  const n = numbers();
  let d: Declared = { ...d0, prefs: n.prefs(d0.prefs) };
  const first: Start = { ...start, main: n.next(start.main), lower: n.next(start.lower), memory: start.memory === null ? null : n.next(start.memory), seen: n.prefs(start.seen) };
  const begin = [n.area(bases[0]), n.area(bases[1])] as [Area, Area];
  const events = drawnEvents.map((e): Event => e.on === 'area' ? { ...e, areas: [n.area(e.areas[0]), n.area(e.areas[1])] }
    : e.on === 'declare' ? { ...e, prefs: n.prefs(e.prefs) } : e);
  const record = recordOf(first);
  const sides = begin.map((area): Side => {
    const s = open('A', record === undefined ? {} : { A: record }, d, area);
    checkOpened(s, d, area, 'open');
    return { s, area, history: anewAt(s, area), drags: [] };
  }) as [Side, Side];
  /** By scope, the panels whose number was worked out from the screen, so that it may differ between the two histories. */
  const freed: Record<string, Set<string>> = {};
  /** The scopes where only one history follows the default arrangement, so that only the screen is comparable. */
  const parted = new Set<string>();
  counts.runs += 1;
  const compare = (label: string) => {
    if (!law(1)) return;
    const [mine, theirs] = [sides[0].s, sides[1].s];
    const states = [mine.state, theirs.state];
    // Automatic rows that only one history has frozen are the look of its screen, and so is the number of a row that came to stand beside them.
    if (isAutomatic(mine, d) !== isAutomatic(theirs, d)) end('automatic rows frozen', sides.flatMap(({ s }) => isAutomatic(s, d) ? unsizedIn(s) : []));
    const free = freed[mine.scope] ?? new Set();
    if ([...free].some(isMember)) {
      // A row that took the height the members share took the number of the freed member.
      rowsOf(mine).forEach(({ panels, px }, at) => {
        if (panels.some(isMember) && px === mine.state.sharedRows?.details?.height && rowsOf(theirs)[at]?.px === theirs.state.sharedRows?.details?.height) panels.forEach(id => free.add(id));
      });
    }
    const waiting = sides.flatMap(({ s }) => waitingIn(s, d));
    // A freed height decides whether the undo record is still lower than an answer, and whether the whole layout says more than the screen.
    const [undo, other] = states.map(({ hiddenLayout }) => rowsIn(hiddenLayout?.base));
    if (free.size + waiting.length > 0 && undo?.length !== other?.length) [...undo ?? [], ...other ?? []].forEach(({ panels }) => { panels.forEach(id => free.add(id)); });
    const kept = withRowmates(free, states);
    // A row that waits in one history only is compared when it has its number.
    const all = withRowmates([...kept, ...waiting], states);
    const apart = (['wholeLayout', 'hiddenLayout'] as const).filter(holder => all.size > 0 && (parted.has(mine.scope) || !mine.state[holder] !== !theirs.state[holder]));
    const without = (state: WorkspaceState): WorkspaceState => ({ ...state, ...Object.fromEntries(apart.map(holder => [holder, undefined])) });
    const compared = rowsOf(mine).filter(({ panels }) => !panels.some(id => all.has(id))).length;
    counts.compared += compared;
    counts.free += rowsOf(mine).length - compared;
    expect(storedOf(without(theirs.state), all), `law 1, ${label}: stored on ${sides[1].area}, and on ${sides[0].area}`).toEqual(storedOf(without(mine.state), all));
    // A preset or reset whose proportion waits differs from the arrangement it finds, which the measured one can equal. Nothing else is an edit in one history.
    const unlike = mine.edited !== theirs.edited || mine.opened.hasStoredState !== theirs.opened.hasStoredState;
    if (unlike) expect(all.size, `law 1, ${label}: an edit in one history only`).toBeGreaterThan(0);
    // From the event on that brought both histories to the same numbers, they are compared again.
    freed[mine.scope] = !unlike && isDeepStrictEqual(serialized(mine.state), serialized(theirs.state)) ? new Set() : kept;
  };
  const end = (why: Ended, panels: string[]) => {
    if (panels.length === 0) return;
    const scope = sides[0].s.scope;
    freed[scope] = new Set([...freed[scope] ?? [], ...panels]);
    counts.ended[why] = (counts.ended[why] ?? 0) + 1;
  };
  /** The rows that had no number before the event and got one from it, or left. */
  const spend = (before: Session[], dBefore: Declared) => {
    before.forEach((s, at) => {
      const now = unsizedIn(sides[at as 0 | 1].s);
      const spent = unsizedIn(s).filter(id => !now.includes(id));
      if (!isAutomatic(s, dBefore)) end('proportion used up while unmeasured', spent);
      // They are frozen at the heights they were drawn at.
      else if (sides[0].area !== sides[1].area) end('automatic rows frozen', spent);
    });
  };
  compare('open');
  sides.forEach(({ s, history, area }) => { checkDrawn(s, history, d, area, 'open'); });
  events.forEach((e, index) => {
    const label = `event ${index} ${JSON.stringify(e)}`;
    if (e.on === 'area') {
      sides.forEach((side, at) => {
        const before = side.s;
        const area = e.areas[at as 0 | 1];
        side.area = area;
        side.s = observe(before, d, area);
        checkObserved(before, side.s, d, area, label);
        side.history = observedAt(side.history, side.s, area);
        checkDrawn(side.s, side.history, d, area, label);
        checkDragged(side.drags, side.s, d, area, label);
        // Only an opening nobody touched still knows its proportions.
        if (area !== null && before.state !== before.opened.state) end('proportion used up while unmeasured', waitingIn(before, d));
      });
      compare(label);
      return;
    }
    if (e.on === 'act') {
      const batches = sides.map(({ s }) => ({ from: s, commands: [] as Command[] }));
      for (const act of e.acts) {
        const before = sides.map(({ s }) => s);
        const reach = Math.min(...sides.map(({ area }) => area ?? Infinity));
        const a: Act = act.do === 'resize' || act.do === 'dockResize' ? { ...act, px: n.next(Math.min(act.px, reach), -1) } : act;
        const commands = sides.map(({ s }) => commandOf(a, s, reach));
        const row = draggedRow(a);
        // A drag that ends where the row is drawn is no drag, and the two histories do not draw it at the same height.
        if (row !== undefined && sides.some(({ s, area }) => {
          const px = Math.max(minimumOf(d, rowsOf(s)[row]?.panels ?? []), Math.min(a.do === 'resize' || a.do === 'dockResize' ? a.px : 0, reach));
          return [drawnHeights(s, d, area ?? 1_000_000)[row], rowsOf(s)[row]?.px].includes(px);
        })) continue;
        const dAct = a.do === 'delete' && a.id !== 'main' ? { ...d, shown: { ...d.shown, [a.id]: false } } : d;
        sides.forEach((side, at) => {
          const command = commands[at];
          if (!command) return;
          const s0 = side.s;
          batches[at]?.commands.push(command);
          side.s = dispatch(s0, [command], dAct, side.area);
          const anew = a.do === 'preset' || a.do === 'reset';
          // A preset or reset that finds the same heights still gives them anew.
          if (side.s.state === s0.state && !anew) return;
          // A panel that a preset leaves away keeps its record; a reset forgets it.
          if (anew) side.history = anewAt(side.s, side.area, a.do === 'preset' ? side.history.left : undefined);
          // Rows that enter Stack or come back to it are answers of that moment, as at an opening (12-08-height-mode-switch).
          else if (a.do === 'mode' && a.mode === 'stack' && s0.state.layout.mode === 'fit') side.history = anewAt(side.s, side.area, side.history.left);
          else side.history = follow(side.history, s0, side.s, side.area, dAct, d, gestureOf(a, s0, d));
          checkRecorded(s0, side.s, dAct, label, a.do);
          checkDrawn(side.s, side.history, dAct, side.area, label);
          const { moved } = gestureOf(a, s0, d);
          // A panel that is moved gives an answer to the row it gets, and divides or joins the ones it leaves and enters.
          const touched = new Set([...rowsOf(s0), ...rowsOf(side.s)].filter(({ panels }) => panels.some(id => moved.includes(id))).flatMap(({ panels }) => panels));
          side.drags = anew || a.do === 'mode' ? [] : side.drags.filter(({ panels }) => !panels.some(id => touched.has(id) || (a.do === 'delete' && id === a.id)));
          const target = row === undefined ? undefined : rowsOf(s0)[row];
          if (target && (a.do === 'resize' || a.do === 'dockResize')) side.drags = [...side.drags.filter(({ panels }) => !panels.some(id => target.panels.includes(id))), { panels: target.panels, px: Math.max(a.px, minimumOf(d, target.panels)) }];
          side.drags = stillWhole(side.drags, s0, side.s);
          checkDragged(side.drags, side.s, dAct, side.area, label);
        });
        d = dAct;
        spend(before, d);
        if (a.do === 'mode' && a.mode === 'stack' && before.some(s => s.state.layout.mode === 'fit')) {
          const sizes = before.map(({ state }) => JSON.stringify(state.layout.mode === 'fit' && state.layout.root.type === 'branch' ? state.layout.root.sizes : []));
          const [mine, theirs] = sides.map(({ s }) => JSON.stringify(rowsOf(s)));
          // With steps, a row of the whole that shows some of its parts needs a height at once, so the proportion cannot wait.
          const [left, right] = sides.map(({ s }) => rowsOf(s).map(({ px }) => px));
          const spent = (own: Side, px?: number, other?: number) => own.area === null && px === 360 && other !== px;
          if (d.steps) end('proportion used up while unmeasured', rowsOf(sides[0].s).flatMap(({ panels }, at) => spent(sides[0], left?.[at], right?.[at]) || spent(sides[1], right?.[at], left?.[at]) ? panels : []));
          if (sizes[0] !== sizes[1] && mine !== theirs) end('proportion as seen in Fit', sides.flatMap(({ s }) => rowsOf(s).flatMap(({ panels }) => panels)));
        }
        compare(label);
      }
      // Two commands of one dispatch are reduced before anything is observed. That gives the same heights and limits as one after the other.
      batches.forEach(({ from, commands }, at) => {
        const side = sides[at as 0 | 1];
        if (!law(2) || commands.length < 2 || commands.some(({ type }) => type === 'delete')) return;
        counts.batches += 1;
        expect(dispatch(from, commands, d, side.area).state, `law 2, ${label}: in one dispatch on ${side.area}`).toEqual(side.s.state);
      });
      return;
    }
    const dBefore = d;
    d = declaredAfter(d, e);
    const before = sides.map(({ s }) => s);
    // The measured history has given the row its share under the minimum of then.
    const waited = before.map(s => waitingIn(s, dBefore));
    if (d.minimum !== dBefore.minimum && (waited[0]?.length === 0) !== (waited[1]?.length === 0)) end('minimum changed while a proportion waited', waited.flat());
    sides.forEach(side => {
      const s0 = side.s;
      const anewDefault = e.on === 'declare' && followsDefault(s0, dBefore, d);
      if (e.on === 'open') {
        side.s = enter(s0, e.scope, dBefore, d, side.area);
        side.history = anewAt(side.s, side.area);
        side.drags = [];
        checkOpened(side.s, d, side.area, label);
      } else {
        side.s = declare(s0, dBefore, d, side.area);
        side.history = anewDefault ? anewAt(side.s, side.area) : follow(side.history, s0, side.s, side.area, d, dBefore, { moved: [], asGroup: false, command: false });
        if (!anewDefault) { checkDeclared(s0, side.s, dBefore, d, label); checkRecorded(s0, side.s, d, label); }
      }
      checkDrawn(side.s, side.history, d, side.area, label);
      // Without steps, a panel that left and comes back gets a new answer, or what its record says (law 2).
      // A shared row takes the remembered height with it (#3647).
      const left = d.steps ? [] : panelsOf(s0).filter(id => !declaredIds(d).includes(id));
      const again = left.length > 0 && s0.state.sharedRows?.details?.height !== undefined;
      side.drags = anewDefault ? [] : side.drags.filter(({ panels }) => !panels.some(id => left.includes(id)) && !(again && panels.every(isMember)));
      side.drags = stillWhole(side.drags, s0, side.s);
      checkDragged(side.drags, side.s, d, side.area, label);
    });
    if (e.on === 'declare' && !before.every(s => followsDefault(s, dBefore, d))) spend(before, dBefore);
    // Only the history without that edit follows the new default, or finds nothing stored.
    const follows = before.map(s => e.on === 'declare' ? followsDefault(s, dBefore, d) : s.edited);
    if (follows[0] !== follows[1]) {
      parted.add(before[0]?.scope ?? '');
      end('edited in one history', sides.flatMap(({ s }) => panelsOf(s)));
    }
    if (e.on === 'open') before.filter(s => s.edited).forEach(s => { freed[s.scope] = new Set([...freed[s.scope] ?? [], ...waitingIn(s, dBefore)]); });
    compare(label);
  });
}

describe.each([['without steps', false], ['with steps', true]])('row heights %s', (name, steps) => {
  it.each(seeds)('hold their laws in every history of the visible height (seed %i)', seed => {
    Object.assign(counts, { runs: 0, compared: 0, drawn: 0, dragged: 0, batches: 0, free: 0, ended: {} });
    fc.assert(fc.property(start, declaration(steps), fc.tuple(areas, areas), fc.array(event, { maxLength: 14 }), run), { seed, numRuns: runs });
    process.stdout.write(`LAWS ${name} seed ${seed}: ${JSON.stringify(counts)}\n`);
  }, 600_000);
});
