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
//   a returning member divides its row.
//
// Each sequence of events runs twice, with two histories of the visible height. Laws 1 and 4 to 6 compare states. Law 2 compares the drawing with
// `rowHeightLimits`, which works the heights out from the events and never reads a limit from the state. A wrong expectation there can only hide a fault
// by accepting too much. So the test counts the checks that accept more than one height and fails above `BOUNDS`, and `rowHeights.sequences` holds
// fixed sequences with the drawn heights written out.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { locatePanel } from '../../../dock/engine/tree';
import type { Command, WorkspaceState } from '../types';
import { declare, declaredIds, dispatch, drawnHeights, enter, followsDefault, group, isAutomatic, minimumOf, observe, open, panelsOf, preferenceOf, rowsIn, split, UNIVERSE,
  type Area, type Declared, type PanelId, type Session } from './rowHeightSession';
import { anewAt, expectedHeights, follow, observedAt, placesIn, shareOneLimit, type Gesture, type History } from './rowHeightLimits';

const only = (process.env.HEIGHT_LAWS ?? '').split(',').filter(Boolean);
const law = (id: number) => only.length === 0 || only.includes(String(id));
const runs = Number(process.env.HEIGHT_RUNS ?? 1500);
const seeds = (process.env.HEIGHT_SEEDS ?? '3660').split(',').map(Number);

// ---- events ---------------------------------------------------------------------------------------------------------------------------------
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
  { weight: 1, arbitrary: fc.record({ on: fc.constant('declare' as const), shown: toggled, prefs: preferences, revise: fc.boolean(), minimum: fc.constantFrom(200, 200, 700) }) },
  { weight: 1, arbitrary: fc.record({ on: fc.constant('open' as const), scope: fc.constantFrom('A' as const, 'B' as const), shown: toggled }) },
);
type Start = { rows: 'none' | 'main' | 'detail' | 'pair' | 'column'; main: number; lower: number; memory: number | null; seen: Declared['prefs']; hidden: boolean };
const start: fc.Arbitrary<Start> = fc.record({
  rows: fc.constantFrom('none', 'main', 'detail', 'detail', 'pair', 'pair', 'column'), main: heights, lower: heights,
  memory: fc.option(heights, { nil: null }), seen: preferences, hidden: fc.boolean(),
});
const declaration = (steps: boolean): fc.Arbitrary<Declared> => fc.record({
  steps: fc.constant(steps), shown: fc.record({ detail: fc.boolean(), peer: fc.boolean(), third: fc.boolean(), low: fc.boolean(), extra: fc.boolean() }),
  prefs: preferences, minimum: fc.constantFrom(200, 200, 200, 700), revision: fc.constant(0),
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
function gestureOf(a: Act, s: Session): Gesture {
  const asGroup = a.do === 'drop' && a.whole;
  const moves = a.do === 'moveBelow' || a.do === 'move' || a.do === 'split' || a.do === 'drop' || a.do === 'dropBelow';
  return { dragged: draggedRow(a), moved: asGroup ? groupOf(s, a.id) : moves ? [a.id] : [], asGroup };
}

function declaredAfter(d: Declared, e: Extract<Event, { on: 'declare' | 'open' }>): Declared {
  if (e.on === 'open') return { ...d, shown: { ...d.shown, ...e.shown } };
  return { ...d, shown: { ...d.shown, ...e.shown }, prefs: { ...d.prefs, ...e.prefs }, minimum: e.minimum ?? d.minimum, revision: d.revision + Number(e.revise) };
}

// ---- law 2: how high a row is drawn ---------------------------------------------------------------------------------------------------------
/** `several`: drawn checks where more than one height would do. `shared`: those that only the exception of parts with one limit lets pass. */
const counts = { runs: 0, compared: 0, drawn: 0, several: 0, shared: 0, ended: {} as Record<string, number> };
const rowsOf = (s: Session) => rowsIn(s.state.layout);

function checkDrawn(s: Session, history: History, d: Declared, area: Area, label: string): void {
  if (area === null || !law(2) || s.state.layout.mode !== 'stack') return;
  const drawn = drawnHeights(s, d, area);
  history.rows.forEach((row, at) => {
    if (row.px === undefined) return;
    const { heights, within } = expectedHeights(row, minimumOf(d, row.panels), area);
    const height = drawn[at] ?? 0;
    counts.drawn += 1;
    if (heights.length > 1) counts.several += 1;
    if (heights.some(one => Math.abs(height - one.height) <= one.loose)) return;
    if (height <= within) counts.shared += 1;
    else expect(height, `law 2, ${label}: ${row.panels.join('+')} holds ${row.px} and is drawn on ${area}`).toBe(heights[0]?.height);
  });
}

// ---- law 1: what a session stores -----------------------------------------------------------------------------------------------------------
const holdersOf = ({ layout, wholeLayout, hiddenLayout, otherMode, sharedRows, preferredSeen }: WorkspaceState) => ({
  screen: layout.mode === 'fit' ? 'fit' : rowsIn(layout), whole: rowsIn(wholeLayout), undo: rowsIn(hiddenLayout?.base), kept: rowsIn(otherMode?.layout),
  memory: sharedRows?.details?.height, seen: preferredSeen,
});
const unsized = (s: Session) => rowsOf(s).some(({ px }) => px === undefined);
/** Rows that wait for their entry proportion. */
const waits = (s: Session, d: Declared) => unsized(s) && !isAutomatic(s, d);

// ---- laws 3 to 6 ----------------------------------------------------------------------------------------------------------------------------
function checkOpened(s: Session, d: Declared, area: Area, label: string): void {
  if (!law(3) || area === null || !s.opened.hasStoredState) return;
  const drawn = drawnHeights(s, d, area);
  rowsOf(s).forEach(({ panels, px }, at) => {
    if (px !== undefined) expect(drawn[at], `law 3, ${label}: ${panels.join('+')} holds ${px}`).toBe(Math.max(minimumOf(d, panels), Math.min(px, area)));
  });
}
function checkObserved(before: Session, after: Session, d: Declared, label: string): void {
  if (!law(4) || waits(before, d)) return;
  expect(holdersOf(after.state), `law 4, ${label}: an observation changed a stored height`).toEqual(holdersOf(before.state));
}
function checkRecorded(before: Session, after: Session, d: Declared, label: string): void {
  if (!law(5) || before.state.layout.mode === 'fit' || after.state.layout.mode === 'fit' || isAutomatic(after, d)) return;
  const memory = after.state.sharedRows?.details?.height;
  for (const [id, asked] of Object.entries(after.state.preferredSeen ?? {})) {
    if (asked <= (before.state.preferredSeen?.[id] ?? 0)) continue;
    const row = rowsOf(after).find(({ panels }) => panels.includes(id));
    // A panel that is put away has no row to raise. Its row takes the preference when it is a new one.
    if (!row) continue;
    expect(row.px, `law 5, ${label}: ${id} asked ${asked}`).toBeGreaterThanOrEqual(asked);
    const whole = rowsIn(after.state.wholeLayout).find(({ panels }) => panels.includes(id));
    if (whole?.px !== undefined) expect(whole.px, `law 5, ${label}: ${id} in the whole layout`).toBeGreaterThanOrEqual(asked);
    const shared = row.apart && row.panels.every(member => ['detail', 'peer', 'third'].includes(member));
    if (shared && memory !== undefined && rowsOf(after).filter(({ panels }) => panels.some(member => ['detail', 'peer', 'third'].includes(member))).length === 1) {
      expect(memory, `law 5, ${label}: ${id} in the shared memory`).toBeGreaterThanOrEqual(asked);
    }
    const undo = rowsIn(after.state.hiddenLayout?.base).find(({ panels }) => panels.includes(id));
    if (undo?.px !== undefined) expect(undo.px, `law 5, ${label}: ${id} in the undo record`).toBeGreaterThanOrEqual(asked);
  }
}
function checkDeclared(before: Session, after: Session, d0: Declared, d: Declared, label: string): void {
  if (!law(6) || before.state.layout.mode === 'fit') return;
  const ids = declaredIds(d);
  const departed = !d.steps && panelsOf(before).some(id => !ids.includes(id));
  for (const row of rowsOf(after)) {
    const old = rowsOf(before).find(({ panels }) => panels.length === row.panels.length && panels.every(id => row.panels.includes(id)));
    if (!old || old.px === undefined || !row.apart || !row.panels.every(id => ['detail', 'peer', 'third'].includes(id))) continue;
    // #3647: without steps, a panel that leaves gives every shared row its remembered height again, unless an ordinary tab arrives with it.
    if (departed && after.state.sharedRows?.details?.height !== undefined) continue;
    // With steps, a row without a height of its own in the whole layout opens again at every step, by the same rules.
    const own = rowsIn(before.state.wholeLayout ?? before.state.layout).find(({ panels }) => row.panels.some(id => panels.includes(id)));
    if (d.steps && own?.px === undefined) continue;
    // A row on screen that is a part of one there goes back to its share of that height when the minimum that raised it ends.
    if (d.steps && own && own.panels.length > row.panels.length && old.px === minimumOf(d0, row.panels) && rowsOf(before).some(other => other !== old && other.panels.some(id => own.panels.includes(id)))) continue;
    // Another panel came into a column of the row: that divides it.
    const arrived = panelsOf(after).filter(id => !panelsOf(before).includes(id));
    if (own?.panels.some(id => !row.panels.includes(id) && (arrived.includes(id) || !['detail', 'peer', 'third'].includes(id)))) continue;
    const floor = Math.max(old.px, minimumOf(d, row.panels));
    const asked = preferenceOf(d, row.panels) ?? 0;
    // The whole layout does not take a height that only a minimum raised, so the row goes back to its own when the minimum ends.
    const asleep = d.steps && own?.px !== undefined ? [Math.max(own.px, minimumOf(d, row.panels)), Math.max(own.px, minimumOf(d, row.panels), asked)] : [];
    if (asked > (preferenceOf(d0, row.panels) ?? 0) || row.panels.some(id => (before.state.preferredSeen?.[id] ?? 0) < (d.prefs[id as PanelId] ?? 0))) {
      expect([floor, Math.max(floor, asked), ...asleep], `law 6, ${label}: ${row.panels.join('+')}`).toContain(row.px);
    } else if (!asleep.includes(row.px ?? 0)) expect(row.px, `law 6, ${label}: ${row.panels.join('+')} kept its members`).toBe(floor);
  }
}

// ---- two histories of one sequence ----------------------------------------------------------------------------------------------------------
type Side = { s: Session; area: Area; history: History };
/** Why two histories may differ from here on. Each is an exception that the model names, or the report does. */
type Ended = 'proportion used up while unmeasured' | 'minimum changed while a proportion waited' | 'automatic rows frozen' | 'proportion as seen in Fit';

function run(first: Start, d0: Declared, begin: [Area, Area], events: readonly Event[]): void {
  let d = d0;
  const record = recordOf(first);
  const sides = begin.map((area): Side => {
    const s = open('A', record === undefined ? {} : { A: record }, d, area);
    checkOpened(s, d, area, 'open');
    return { s, area, history: anewAt(s, area) };
  }) as [Side, Side];
  let ended: Ended | undefined;
  counts.runs += 1;
  let entered = sides.map(({ s }) => waits(s, d));
  const compare = (label: string) => {
    if (ended || !law(1) || sides.some(({ s }) => waits(s, d))) return;
    counts.compared += 1;
    expect(holdersOf(sides[1].s.state), `law 1, ${label}: stored on ${sides[1].area}, and on ${sides[0].area}`).toEqual(holdersOf(sides[0].s.state));
  };
  const end = (why: Ended) => { if (!ended) { ended = why; counts.ended[why] = (counts.ended[why] ?? 0) + 1; } };
  /** Ends the comparison where an unmeasured history had to give a number it could not know. */
  const spend = (before: Session[], dBefore: Declared) => {
    before.forEach((s, at) => {
      const now = sides[at as 0 | 1];
      if (waits(s, dBefore) && now.s.state !== s.state) end('proportion used up while unmeasured');
      const [mine, theirs] = [unsized(s) && isAutomatic(s, dBefore), rowsOf(now.s)];
      // They are frozen at the heights they were drawn at.
      if (mine && theirs.some(({ px }) => px !== undefined) && sides[0].area !== sides[1].area) end('automatic rows frozen');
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
        checkObserved(before, side.s, d, label);
        side.history = observedAt(side.history, side.s, area);
        checkDrawn(side.s, side.history, d, area, label);
        // Only an opening nobody touched still knows its proportions.
        if (area !== null && entered[at] && waits(before, d) && before.state !== before.opened.state) end('proportion used up while unmeasured');
      });
      compare(label);
      return;
    }
    if (e.on === 'act') {
      for (const a of e.acts) {
        const before = sides.map(({ s }) => s);
        const reach = Math.min(...sides.map(({ area }) => area ?? Infinity));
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
          side.s = dispatch(s0, [command], dAct, side.area);
          const places = placesIn(side.history);
          const anew = a.do === 'preset' || a.do === 'reset';
          // A preset or reset that finds the same heights still gives them anew.
          if (side.s.state === s0.state && !anew) return;
          // A panel that a preset leaves away keeps its record; a reset forgets it.
          if (anew) side.history = { ...anewAt(side.s, side.area), ...(a.do === 'preset' ? { away: places } : {}) };
          // Rows that enter Stack or come back to it are answers of that moment, as at an opening (12-08-height-mode-switch).
          else if (a.do === 'mode' && a.mode === 'stack' && s0.state.layout.mode === 'fit') side.history = anewAt(side.s, side.area);
          else {
            side.history = follow(side.history, side.s, side.area, dAct, d, gestureOf(a, s0));
            if (d.steps) side.history = shareOneLimit(side.history, s0, places, side.s, side.area, d);
          }
          checkRecorded(s0, side.s, dAct, label);
          checkDrawn(side.s, side.history, dAct, side.area, label);
        });
        d = dAct;
        spend(before, d);
        entered = sides.map(({ s }) => waits(s, d));
        if (a.do === 'mode' && a.mode === 'stack' && before.some(s => s.state.layout.mode === 'fit')) {
          const sizes = before.map(({ state }) => JSON.stringify(state.layout.mode === 'fit' && state.layout.root.type === 'branch' ? state.layout.root.sizes : []));
          const [mine, theirs] = sides.map(({ s }) => JSON.stringify(rowsOf(s)));
          // With steps, a row of the whole that shows some of its parts needs a height at once, so the proportion cannot wait.
          const [left, right] = sides.map(({ s }) => rowsOf(s).map(({ px }) => px));
          const spent = (own: Side, px?: number, other?: number) => own.area === null && px === 360 && other !== px;
          if (d.steps && left?.some((px, at) => spent(sides[0], px, right?.[at]) || spent(sides[1], right?.[at], px))) end('proportion used up while unmeasured');
          if (sizes[0] !== sizes[1] && mine !== theirs) end('proportion as seen in Fit');
        }
        compare(label);
      }
      return;
    }
    const dBefore = d;
    d = declaredAfter(d, e);
    const before = sides.map(({ s }) => s);
    // The measured history has given the row its share under the minimum of then.
    if (d.minimum !== dBefore.minimum && waits(before[0] as Session, dBefore) !== waits(before[1] as Session, dBefore)) end('minimum changed while a proportion waited');
    sides.forEach(side => {
      const s0 = side.s;
      if (e.on === 'open') {
        side.s = enter(s0, e.scope, dBefore, d, side.area);
        side.history = anewAt(side.s, side.area);
        checkOpened(side.s, d, side.area, label);
      } else {
        const anew = followsDefault(s0, dBefore, d);
        side.s = declare(s0, dBefore, d, side.area);
        const places = placesIn(side.history);
        side.history = anew ? anewAt(side.s, side.area) : follow(side.history, side.s, side.area, d, dBefore);
        if (d.steps && !anew) side.history = shareOneLimit(side.history, s0, places, side.s, side.area, dBefore);
        if (!anew) { checkDeclared(s0, side.s, dBefore, d, label); checkRecorded(s0, side.s, d, label); }
      }
      checkDrawn(side.s, side.history, d, side.area, label);
    });
    if (e.on === 'declare' && !before.every(s => followsDefault(s, dBefore, d))) spend(before, dBefore);
    if (e.on === 'open' && before.some(s => waits(s, dBefore) && s.edited)) end('proportion used up while unmeasured');
    entered = sides.map(({ s }) => waits(s, d));
    compare(label);
  });
}

/**
 * The most that law 2 may accept, in % of its checks: `several` heights, and heights that only the exception of a `shared` limit allows. The bounds are a
 * little above what the tests need, so an expectation that gets looser turns them red. Without steps there is no shared limit.
 */
const BOUNDS = { plain: { several: 0.3, shared: 0 }, steps: { several: 2, shared: 0.1 } };

describe.each([['without steps', false], ['with steps', true]])('row heights %s', (name, steps) => {
  it.each(seeds)('hold their laws in every history of the visible height (seed %i)', seed => {
    Object.assign(counts, { runs: 0, compared: 0, drawn: 0, several: 0, shared: 0, ended: {} });
    fc.assert(fc.property(start, declaration(steps), fc.tuple(areas, areas), fc.array(event, { maxLength: 14 }), run), { seed, numRuns: runs });
    const share = (count: number) => 100 * count / Math.max(1, counts.drawn);
    const [several, shared] = [share(counts.several), share(counts.shared)];
    process.stdout.write(`LAWS ${name} seed ${seed}: several heights accepted ${several.toFixed(3)} %, shared limit ${shared.toFixed(3)} % ${JSON.stringify(counts)}\n`);
    const bound = steps ? BOUNDS.steps : BOUNDS.plain;
    expect(several, 'share of drawn checks that accept several heights, in %').toBeLessThan(bound.several);
    expect(shared, 'share of drawn checks that only a shared limit lets pass, in %').toBeLessThanOrEqual(bound.shared);
  }, 600_000);
});
