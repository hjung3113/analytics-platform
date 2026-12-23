import { describe, expect, it } from 'vitest';
import {
  EQUIPMENT_SELECTION_DIMENSION, invalidMenuViewPanels, type AnalysisSelection, type ChartConfig, type MenuViewPanels,
  type PanelInstance, type PanelInstanceInput, type PanelInstanceOutput,
} from '@ap/contracts';
import { apply, panelSlots, project, settle, type PanelEvent, type PanelNow, type PanelSlotDeclaration, type PanelSlotRules, type PanelState } from '../model';

// The three declarations of the design (#4493), section 6. A mark is read as its raw page value.
const frame = (raw: string) => (JSON.parse(raw) as string[])[0]!;
const CONFIGURATION = {
  source: { role: 'matrix', saved: 'always' },
  keep: { query: 'all' }, order: 'declared',
  panels: {
    trend: { address: { item: 'trendItem' } },
    'hw-time-trend': {
      source: 'hw-time/trend', beside: 'hw-time-trend-comparison',
      inputs: { time: { dimension: 'wall-clock', shape: 'range', none: 'page' } },
      address: { item: 'hwTrendItem', inherits: 'trendItem', closed: 'off' },
    },
  },
} satisfies PanelSlotDeclaration;
const HW_TIME = {
  source: { panel: 'moduleMotions', role: { id: 'current', depth: 4 }, reserved: 'held-source' },
  keep: { depth: 'held', query: 'pinned' },
  pins: 'pins', layoutPerView: true,
  panels: {
    table: { beside: 'table-held', inputs: { motionEquipment: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } } },
    trend: {
      address: { item: 'trend' }, clears: ['trendRange'], role: { depth: 4 },
      marks: { key: 'markFrame', of: (raw: string, slot: string) => (JSON.parse(frame(raw)) as string[])[1] === slot },
    },
    moduleMotions: { marks: { key: 'markFrame', of: (raw: string, slot: string) => frame(raw) === JSON.stringify([slot]) } },
    donut: { marks: { key: 'markDonut' } },
    pareto: {},
  },
} satisfies PanelSlotDeclaration;
const ORDERS = {
  source: { panel: 'storeBars', reserved: 'held-source' },
  keep: { depth: 'held', query: 'held' },
  pins: 'pins',
  panels: {
    storeBars: { role: true },
    dayTrend: { role: true },
    regionShare: {},
    orderTable: { beside: 'orderTable-held', inputs: {
      store: { from: 'storeBars', dimension: 'storeId', shape: 'set' },
      day: { from: 'dayTrend', dimension: 'date', shape: 'range' },
    } },
  },
} satisfies PanelSlotDeclaration;
const configuration = panelSlots(CONFIGURATION), hwTime = panelSlots(HW_TIME), orders = panelSlots(ORDERS);

type Page = PanelNow['page'];
const at = (page: Page = {}, more: Partial<PanelNow> = {}): PanelNow => ({ owner: 'u1:1:MEM', depth: 3, query: 'q1', page, ...more });
const instance = (id: string, panel = id, inputs: PanelInstanceInput[] = [], outputs: PanelInstanceOutput[] = []): PanelInstance =>
  ({ id, source: { kind: 'declared', panel }, inputs, outputs });
const graph = (...instances: PanelInstance[]): MenuViewPanels => ({ version: 1, instances });
const set = (...values: string[]): AnalysisSelection => ({ shape: 'set', values });
const range = (from: string, to: string): AnalysisSelection => ({ shape: 'range', from, to });
const hold = (from: string, value: AnalysisSelection): PanelInstanceInput => ({ key: from.split('.')[1]!, from, mode: 'hold', value });
const follow = (from: string): PanelInstanceInput => ({ key: from.split('.')[1]!, from, mode: 'follow' });
const CHART: ChartConfig = { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field: 'quantity' }] };
const chart = (id: string, config = CHART): PanelInstance => ({ id, source: { kind: 'chart', config }, inputs: [], outputs: [] });

/** The state after opening a stored graph under a page, as the screen reaches it. */
const opened = (rules: PanelSlotRules, outcome: MenuViewPanels | null | 'unreadable', now: PanelNow, viewId = 'A'): PanelState => {
  const result = apply(rules, settle(rules, null, now), now, { kind: 'open', outcome, viewId });
  if ('refused' in result) throw new Error(result.refused);
  return settle(rules, result.state, now);
};
/** One gesture whose write the address accepts: the next state is settled against the written page. */
function act(rules: PanelSlotRules, state: PanelState, now: PanelNow, event: PanelEvent) {
  const result = apply(rules, state, now, event);
  if ('refused' in result) throw new Error(`${event.kind} refused: ${result.refused}`);
  const page = { ...now.page };
  for (const [key, value] of Object.entries(result.write?.patch ?? {})) {
    if (value === null) delete page[key]; else page[key] = typeof value === 'string' ? [value] : value;
  }
  const next = { ...now, page };
  return { state: settle(rules, result.state, next), now: next, write: result.write };
}
const run = (rules: PanelSlotRules, state: PanelState, now: PanelNow, ...events: PanelEvent[]) =>
  events.reduce((current, event) => act(rules, current.state, current.now, event), { state, now } as Pick<ReturnType<typeof act>, 'state' | 'now'>);
const refusal = (rules: PanelSlotRules, state: PanelState, now: PanelNow, event: PanelEvent) => {
  const result = apply(rules, state, now, event);
  return 'refused' in result ? result.refused : 'accepted';
};
/** `id F|H<first value>|A` for each drawn panel: A is open only through the address. */
const shape = (rules: PanelSlotRules, state: PanelState, now: PanelNow, only?: string) => project(rules, state, now).open
  .filter(panel => only === undefined || panel.panel === only)
  .map(({ instance, by }) => {
    const held = instance.inputs.find(input => input.mode === 'hold');
    const value = held?.mode === 'hold' ? held.value.shape === 'set' ? held.value.values[0] : held.value.from : undefined;
    return `${instance.id} ${value !== undefined ? `H${value}` : by === 'address' ? 'A' : 'F'}`;
  }).join(', ');
const saved = (rules: PanelSlotRules, state: PanelState, now: PanelNow) => project(rules, state, now).graph;

const EQUIPMENT: PanelInstanceOutput = { key: 'motionEquipment', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' };
const STORE: PanelInstanceOutput = { key: 'store', dimension: 'storeId', shape: 'set' };
const DAY: PanelInstanceOutput = { key: 'day', dimension: 'date', shape: 'range' };
const TIME: PanelInstanceOutput = { key: 'time', dimension: 'wall-clock', shape: 'range' };
const ORIGINAL = 'hw-time-trend', COPY = 'hw-time-trend-comparison', LENT = 'hw-time/trend';

// ---------------------------------------------------------------- 2a

type State = '–' | 'A' | 'F' | 'H' | 'FH' | 'FF' | 'HH' | 'F+pin' | 'H+pin' | 'FH+pin' | 'FF+pin' | 'HH+pin';
type Row = readonly [gesture: string, state: State, target: string, panels: string, patch?: Record<string, readonly string[] | string | null>];
/** T is the table of HW Time and of the orders menu; `H1` holds the stored value and `H2` the new one. «refused»: the gesture does not exist there. */
const TABLE: readonly Row[] = [
  ['Add from the menu', '–', '', 'T F'],
  ['Add from the menu', 'A', '', 'T A'],
  ['Add from the menu', 'F', '', 'T F'],
  ['Add from the menu', 'H', '', 'T H1'],
  ['Add from the menu', 'FH', '', 'T F, T-held H1'],
  ['Add from the menu', 'FF', '', 'T F, T-2 F'],
  ['Add from the menu', 'HH', '', 'T H1, T-held H1'],
  ['Add as following', '–', '', 'T F'],
  ['Add as following', 'A', '', 'T A'],
  ['Add as following', 'F', '', 'T F'],
  ['Add as following', 'H', '', 'T H1, T-2 F'],
  ['Add as following', 'FH', '', 'T F, T-held H1'],
  ['Add as following', 'FF', '', 'T F, T-2 F'],
  ['Add as following', 'HH', '', 'T H1, T-held F'],
  ['Hold as a new panel', '–', '', 'T H2'],
  ['Hold as a new panel', 'A', '', 'T F, T-held H2'],
  ['Hold as a new panel', 'F', '', 'T F, T-held H2'],
  ['Hold as a new panel', 'H', '', 'T H2'],
  ['Hold as a new panel', 'FH', '', 'T F, T-held H2'],
  ['Hold as a new panel', 'FF', '', 'T F, T-2 H2'],
  ['Hold as a new panel', 'HH', '', 'T H2, T-held H1'],
  ['Hold in place', '–', 'T', 'refused'],
  ['Hold in place', 'A', 'T', 'T H2', { pins: null }],
  ['Hold in place', 'F', 'T', 'T H2'],
  ['Hold in place', 'F+pin', 'T', 'T H2', { pins: null }],
  ['Hold in place', 'H', 'T', 'T H2'],
  ['Hold in place', 'FH', 'T', 'T H2, T-held H1'],
  ['Hold in place', 'FH+pin', 'T', 'T H2, T-held H1', { pins: null }],
  ['Hold in place', 'FF', 'T-2', 'T F, T-2 H2'],
  ['Hold in place', 'FF+pin', 'T-2', 'T F, T-2 H2'],
  ['Hold in place', 'HH', 'T-held', 'T H1, T-held H2'],
  ['Follow again', '–', 'T', 'refused'],
  ['Follow again', 'A', 'T', 'refused'],
  ['Follow again', 'F', 'T', 'refused'],
  ['Follow again', 'H', 'T', 'T F'],
  ['Follow again', 'FH', 'T-held', 'T F, T-held F'],
  ['Follow again', 'FF', 'T-2', 'refused'],
  ['Follow again', 'HH', 'T-held', 'T H1, T-held F'],
  ['Follow again', 'H+pin', 'T', 'T F, T-2 A'],
  ['Close', '–', 'T', 'refused'],
  ['Close', 'A', 'T', '', { pins: null }],
  ['Close', 'F', 'T', ''],
  ['Close', 'F+pin', 'T', '', { pins: null }],
  ['Close', 'FH', 'T', 'T-held H1'],
  ['Close', 'FH+pin', 'T', 'T-held H1', { pins: null }],
  ['Close', 'FF', 'T', 'T-2 F'],
  ['Close', 'FF+pin', 'T', 'T-2 F'],
  ['Close', 'H', 'T', ''],
  ['Close', 'H+pin', 'T', 'T-2 A'],
  ['Close', 'H+pin', 'T-2', 'T H1', { pins: null }],
  ['Close', 'FH', 'T-held', 'T F'],
  ['Close', 'FH+pin', 'T-held', 'T F'],
  ['Close', 'HH', 'T', 'T-held H1'],
  ['Close', 'HH+pin', 'T', 'T-held H1', { pins: null }],
  ['Pin', '–', 'T', 'refused'],
  ['Pin', 'F', 'T', 'T F', { pins: ['T'] }],
  ['Pin', 'H', 'T', 'refused'],
  ['Pin', 'FH', 'T', 'T F, T-held H1', { pins: ['T'] }],
  ['Pin', 'FH', 'T-held', 'refused'],
  ['Pin', 'FF', 'T', 'T F, T-2 F', { pins: ['T'] }],
  ['Pin', 'HH', 'T', 'refused'],
  ['Unpin', 'A', 'T', 'T F', { pins: null }],
  ['Unpin', 'F', 'T', 'refused'],
  ['Unpin', 'F+pin', 'T', 'T F', { pins: null }],
  ['Unpin', 'H+pin', 'T-2', 'T H1, T-2 F', { pins: null }],
  ['Unpin', 'FH+pin', 'T', 'T F, T-held H1', { pins: null }],
  ['Unpin', 'FF+pin', 'T', 'T F, T-2 F', { pins: null }],
];
/** The linked trend (o) and its copy (c) with an item selected. No pins and no menu to add from: without an item nothing opens. */
const LINKED: readonly Row[] = [
  ['Add as following', '–', '', 'refused'],
  ['Add as following', 'A', '', 'o A'],
  ['Add as following', 'F', '', 'o F'],
  ['Add as following', 'H', '', 'o F, c H1'],
  ['Add as following', 'FH', '', 'o F, c H1'],
  ['Add as following', 'FF', '', 'o F, c F'],
  ['Add as following', 'HH', '', 'o H1, c F'],
  ['Hold as a new panel', '–', '', 'refused'],
  ['Hold as a new panel', 'A', '', 'o F, c H2'],
  ['Hold as a new panel', 'F', '', 'o F, c H2'],
  ['Hold as a new panel', 'H', '', 'c H2'],
  ['Hold as a new panel', 'FH', '', 'o F, c H2'],
  ['Hold as a new panel', 'FF', '', 'o F, c H2'],
  ['Hold as a new panel', 'HH', '', 'o H2, c H1'],
  ['Hold in place', '–', 'o', 'refused'],
  ['Hold in place', 'A', 'o', 'o H2'],
  ['Hold in place', 'F', 'o', 'o H2'],
  ['Hold in place', 'H', 'c', 'c H2'],
  ['Hold in place', 'FH', 'o', 'o H2, c H1'],
  ['Hold in place', 'FF', 'c', 'o F, c H2'],
  ['Hold in place', 'HH', 'c', 'o H1, c H2'],
  ['Follow again', 'A', 'o', 'refused'],
  ['Follow again', 'F', 'o', 'refused'],
  ['Follow again', 'H', 'c', 'c F'],
  ['Follow again', 'FH', 'c', 'o F, c F'],
  ['Follow again', 'FF', 'c', 'refused'],
  ['Follow again', 'HH', 'o', 'o F, c H1'],
  ['Close', '–', 'o', 'refused'],
  ['Close', 'A', 'o', '', { hwTrendItem: 'off' }],
  ['Close', 'F', 'o', '', { hwTrendItem: 'off' }],
  // D4: the copy still reads the item, so closing the original writes nothing.
  ['Close', 'FH', 'o', 'c H1'],
  ['Close', 'FF', 'o', 'c F'],
  ['Close', 'H', 'c', '', { hwTrendItem: 'off' }],
  // The last sibling of an item panel closed: the original is the page's again.
  ['Close', 'FH', 'c', 'o A'],
  ['Close', 'FF', 'c', 'o A'],
  ['Close', 'HH', 'o', 'c H1'],
  ['Pin', 'F', 'o', 'refused'],
  ['Unpin', 'F', 'o', 'refused'],
];

type Kit = { rules: PanelSlotRules; panel: string; held: (n: 1 | 2) => Record<string, AnalysisSelection>; graphs: Record<'F' | 'H' | 'FH' | 'FF' | 'HH', MenuViewPanels>; name: (id: string) => string; slot: (id: string) => string; open: Page; empty: Page };
const tableKit = (rules: PanelSlotRules, table: string, record: PanelInstance, held: Kit['held']): Kit => {
  const key = Object.keys(held(1))[0]!;
  const h = (id: string) => instance(id, table, [hold(`held-source.${key}`, held(1)[key]!)]);
  return {
    rules, panel: table, held, empty: {}, open: { pins: [table] },
    name: text => text.replaceAll('T', table),
    // `HP:45`: only the declared id keeps its own slot.
    slot: id => id === table ? table : `saved-instance-${id.replace('T', '_0054')}`,
    graphs: {
      F: graph(instance(table)), H: graph(h(table), record), FH: graph(instance(table), h(`${table}-held`), record),
      FF: graph(instance(table), instance(`${table}-2`, table)), HH: graph(h(table), h(`${table}-held`), record),
    },
  };
};
const period = (n: 1 | 2) => range(String(n), '9');
const linkedHold = (id: string) => instance(id, LENT, [hold('matrix.time', period(1))]);
const KITS = {
  'HW Time': tableKit(hwTime, 'table', instance('held-source', 'moduleMotions', [], [EQUIPMENT]), n => ({ motionEquipment: set(String(n)) })),
  orders: tableKit(orders, 'orderTable', instance('held-source', 'storeBars', [], [STORE]), n => ({ store: set(String(n)) })),
  Configuration: {
    rules: configuration, panel: ORIGINAL, held: n => ({ time: period(n) }), empty: {}, open: { trendItem: ['A'] },
    name: text => text.replace(/\bo\b/g, ORIGINAL).replace(/\bc\b/g, COPY), slot: id => id,
    graphs: {
      F: graph(instance('matrix'), instance(ORIGINAL, LENT)),
      H: graph(instance('matrix', 'matrix', [], [TIME]), linkedHold(COPY)),
      FH: graph(instance('matrix', 'matrix', [], [TIME]), instance(ORIGINAL, LENT), linkedHold(COPY)),
      FF: graph(instance('matrix'), instance(ORIGINAL, LENT), instance(COPY, LENT)),
      HH: graph(instance('matrix', 'matrix', [], [TIME]), linkedHold(ORIGINAL), linkedHold(COPY)),
    },
  } satisfies Kit as Kit,
};
type KitName = keyof typeof KITS;
function start(kit: Kit, state: State) {
  const [mode, pin] = state.split('+') as [keyof Kit['graphs'] | '–' | 'A', string?];
  const now = at(mode === 'A' || pin || (kit.panel === ORIGINAL && mode !== '–') ? kit.open : kit.empty);
  return { now, state: opened(kit.rules, mode === '–' || mode === 'A' ? null : kit.graphs[mode], now) };
}
const gesture = (kit: Kit, name: string, target: string): PanelEvent => {
  const slot = kit.slot(kit.name(target));
  switch (name) {
    case 'Add from the menu': return { kind: 'add', panel: kit.panel };
    case 'Add as following': return { kind: 'add', panel: kit.panel, mode: 'follow' };
    case 'Hold as a new panel': return { kind: 'add', panel: kit.panel, mode: 'hold', held: kit.held(2) };
    case 'Hold in place': return { kind: 'hold', slot, held: kit.held(2) };
    case 'Follow again': return { kind: 'follow', slot };
    case 'Close': return { kind: 'close', slot };
    case 'Pin': return { kind: 'pin', slot };
    default: return { kind: 'unpin', slot };
  }
};
const rows = (kit: KitName, table: readonly Row[]) => table.map(([name, state, target, panels, patch]) => ({ kit, name, state, target, panels, patch }));

describe('2a: pair states × gestures', () => {
  it.each([...rows('HW Time', TABLE), ...rows('orders', TABLE), ...rows('Configuration', LINKED)])('$kit: $name ($target) on $state → $panels', ({ kit: kitName, name, state, target, panels, patch }) => {
    const kit = KITS[kitName];
    const before = start(kit, state);
    const event = gesture(kit, name, target);
    if (panels === 'refused') {
      expect(refusal(kit.rules, before.state, before.now, event)).not.toBe('accepted');
      return;
    }
    const after = act(kit.rules, before.state, before.now, event);
    const expected = patch && { patch: Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, Array.isArray(value) ? value.map(kit.name) : value])) };
    expect(after.write).toEqual(expected);
    expect(shape(kit.rules, after.state, after.now, kit.panel)).toBe(kit.name(panels));
    // Every reachable arrangement is one the server accepts, and edits keep the save token (W9, D10).
    const stored = saved(kit.rules, after.state, after.now);
    if (stored) expect(invalidMenuViewPanels(stored)).toBeNull();
    expect(after.state.lifetime).toBe(before.state.lifetime);
  });

  it('comes forward: the panel already open, or the new one and then the first of the new pair', () => {
    const kit = KITS['HW Time'];
    const reveal = (state: PanelState, now: PanelNow) => project(kit.rules, state, now).reveal;
    const held = start(kit, 'H');
    const again = act(kit.rules, held.state, held.now, { kind: 'add', panel: 'table' });
    expect(reveal(again.state, again.now)).toEqual({ panelId: 'table', seq: 1, restoreHidden: true });
    const pair = act(kit.rules, held.state, held.now, { kind: 'add', panel: 'table', mode: 'follow' });
    expect(reveal(pair.state, pair.now)).toEqual({ panelId: 'saved-instance-table-2', seq: 1, restoreHidden: true });
    const next = act(kit.rules, pair.state, pair.now, { kind: 'revealed' });
    expect(reveal(next.state, next.now)).toEqual({ panelId: 'table', seq: 2, restoreHidden: true });
    expect(apply(kit.rules, next.state, next.now, { kind: 'revealed' })).toEqual({ state: next.state });
  });

  it('without a second place, a hold and a follow change the one panel', () => {
    const { beside: _beside, ...table } = HW_TIME.panels.table;
    const rules = panelSlots({ ...HW_TIME, panels: { ...HW_TIME.panels, table } });
    const now = at();
    const held = run(rules, opened(rules, graph(instance('table')), now), now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(shape(rules, held.state, now)).toBe('table H2');
    expect(shape(rules, run(rules, held.state, now, { kind: 'add', panel: 'table', mode: 'follow' }).state, now)).toBe('table F');
  });

  it('changes only the first two of three stored tables, and a drill leaves a held third behind', () => {
    const three = graph(instance('table'), instance('table-2', 'table'), instance('table-3', 'table'));
    const now = at();
    const held = act(hwTime, opened(hwTime, three, now), now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(shape(hwTime, held.state, now)).toBe('table F, table-2 H2, table-3 F');
    expect(project(hwTime, held.state, now).open.map(panel => panel.problem)).toEqual([null, null, 'overflow']);
    const third = graph(instance('table'), instance('table-2', 'table'), instance('table-3', 'table', [hold('held-source.motionEquipment', set('1'))]), instance('held-source', 'moduleMotions', [], [EQUIPMENT]));
    const deeper = at({}, { depth: 4 });
    expect(shape(hwTime, settle(hwTime, opened(hwTime, third, now), deeper), deeper)).toBe('');
  });
});

// ---------------------------------------------------------------- L2 and the page keys

const TREND_MARK = JSON.stringify([JSON.stringify(['trend', 'trend', 'M1/a']), 'point', 'p']);
const MOTION_MARK = JSON.stringify([JSON.stringify(['moduleMotions']), 'point', 'p']);
const OTHER_MARK = JSON.stringify([JSON.stringify(['current']), 'point', 'p']);

describe('L2: closing never reopens under L1', () => {
  it.each<readonly [string, PanelSlotRules, Page, string, Record<string, unknown>]>([
    ['a pin', hwTime, { pins: ['donut', 'pareto'] }, 'donut', { pins: ['pareto'] }],
    ['an item key, with the keys the panel owns', hwTime, { trend: ['M1/a'], trendRange: ['x'], pins: ['trend'], markFrame: [TREND_MARK, OTHER_MARK] }, 'trend', { pins: null, trend: null, trendRange: null, markFrame: [OTHER_MARK] }],
    ['a categorical mark', hwTime, { markDonut: ['1'] }, 'donut', { markDonut: null }],
    ['a frame mark', hwTime, { markFrame: [MOTION_MARK, OTHER_MARK] }, 'moduleMotions', { markFrame: [OTHER_MARK] }],
    ['a pin and a mark at once', hwTime, { pins: ['donut'], markDonut: ['1'] }, 'donut', { pins: null, markDonut: null }],
    ['an inherited item', configuration, { trendItem: ['A'] }, ORIGINAL, { hwTrendItem: 'off' }],
    ['its own item over an inherited one', configuration, { trendItem: ['A'], hwTrendItem: ['B'] }, ORIGINAL, { hwTrendItem: 'off' }],
    ['its own item alone', configuration, { hwTrendItem: ['B'] }, ORIGINAL, { hwTrendItem: null }],
  ])('%s', (_name, rules, page, slot, patch) => {
    const now = at(page);
    const state = settle(rules, null, now);
    expect(project(rules, state, now).open.map(panel => panel.slot)).toContain(slot);
    const closed = act(rules, state, now, { kind: 'close', slot });
    expect(closed.write).toEqual({ patch });
    expect(project(rules, closed.state, closed.now).open.map(panel => panel.slot)).not.toContain(slot);
    expect(settle(rules, closed.state, closed.now)).toBe(closed.state);
  });

  it('writes nothing for a panel no key opens, and nothing at a step where the panel is a fixed role', () => {
    const now = at({ pins: ['donut'] });
    expect(act(hwTime, opened(hwTime, graph(instance('pareto')), now), now, { kind: 'close', slot: 'pareto' }).write).toBeUndefined();
    // The module step draws the trend itself: a stored second trend closes without taking the step's item.
    const module = at({ trend: ['M1/a'] }, { depth: 4 });
    expect(act(hwTime, opened(hwTime, graph(instance('trend-2', 'trend')), module), module, { kind: 'close', slot: 'saved-instance-trend-2' }).write).toBeUndefined();
  });

  it.each([
    ['a ready linked trend keeps its item under its own key', 'ready', {}, { trendItem: null, hwTrendItem: 'A' }],
    ['a linked trend still loading goes with it', 'pending', {}, { trendItem: null }],
    ['its own item is dropped while it is loading', 'pending', { hwTrendItem: ['B'] }, { trendItem: null, hwTrendItem: null }],
    ['its own item stays when it is ready', 'ready', { hwTrendItem: ['B'] }, { trendItem: null }],
    ['«off» goes too, as nothing is left to keep closed', 'ready', { hwTrendItem: ['off'] }, { trendItem: null, hwTrendItem: null }],
  ] as const)('closing the item trend: %s', (_name, status, extra, patch) => {
    const now = at({ trendItem: ['A'], ...extra }, { status: { [ORIGINAL]: status } });
    expect(act(configuration, settle(configuration, null, now), now, { kind: 'close', slot: 'trend' }).write).toEqual({ patch });
  });

  it('closing the item trend keeps the item a held copy reads, ready or not', () => {
    const now = at({ trendItem: ['A'] }, { status: { [ORIGINAL]: 'pending' } });
    const closed = act(configuration, opened(configuration, KITS.Configuration.graphs.H, now), now, { kind: 'close', slot: 'trend' });
    expect(closed.write).toEqual({ patch: { trendItem: null, hwTrendItem: 'A' } });
    expect(project(configuration, closed.state, closed.now).open.map(({ slot, item }) => [slot, item])).toEqual([[COPY, 'A']]);
  });

  it('D7: closing the chart a hold names keeps the held values under the reserved record', () => {
    const now = at();
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]));
    const closed = act(hwTime, opened(hwTime, stored, now), now, { kind: 'close', slot: 'moduleMotions' });
    expect(saved(hwTime, closed.state, now)).toEqual(graph(
      instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
    expect(project(hwTime, closed.state, now).open[0]!.problem).toBeNull();
  });

  it('a closed chart takes a following connection with it, as a dangling one could not be saved', () => {
    const now = at();
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [follow('moduleMotions.motionEquipment')]));
    const closed = act(hwTime, opened(hwTime, stored, now), now, { kind: 'close', slot: 'moduleMotions' });
    expect(saved(hwTime, closed.state, now)).toEqual(graph(instance('table')));
  });
});

// ---------------------------------------------------------------- 2b

describe('2b: address rows', () => {
  it.each<readonly [string, PanelSlotRules, Page, string]>([
    ['a pin', hwTime, { pins: ['donut'] }, 'donut A'],
    ['an item key', hwTime, { trend: ['M1/a'] }, 'trend A'],
    ['a categorical mark', hwTime, { markDonut: ['1'] }, 'donut A'],
    ['a frame mark', hwTime, { markFrame: [MOTION_MARK] }, 'moduleMotions A'],
    ['pins in their own order, then the item, then marks', hwTime, { markDonut: ['1'], trend: ['M1/a'], pins: ['pareto', 'table'] }, 'pareto A, table A, trend A, donut A'],
    ['both trends of an item', configuration, { trendItem: ['A'] }, `trend A, ${ORIGINAL} A`],
    ['the linked trend by its own item', configuration, { hwTrendItem: ['B'] }, `${ORIGINAL} A`],
    ['an orders pin', orders, { pins: ['regionShare'] }, 'regionShare A'],
  ])('R3, R4, R7: %s arrives, leaves and returns', (_name, rules, page, panels) => {
    const empty = settle(rules, null, at());
    const arrived = settle(rules, empty, at(page));
    expect(shape(rules, arrived, at(page))).toBe(panels);
    const left = settle(rules, arrived, at());
    expect(shape(rules, left, at())).toBe('');
    const returned = settle(rules, left, at(page));
    expect(shape(rules, returned, at(page))).toBe(panels);
    expect(saved(rules, returned, at(page))).toBeNull();
    expect(settle(rules, returned, at(page))).toBe(returned);
  });

  it('a mark of the trend alone does not open a trend without an item', () => {
    const now = at({ markFrame: [TREND_MARK] });
    expect(shape(hwTime, settle(hwTime, null, now), now)).toBe('');
  });

  it('R4, R7: a panel the user added stays when the key leaves, and one the user closed stays closed when an unrelated key moves', () => {
    const state = opened(hwTime, graph(instance('donut'), instance('pareto')), at({ pins: ['donut'] }));
    const left = settle(hwTime, state, at());
    expect(shape(hwTime, left, at())).toBe('donut F, pareto F');
    const closed = act(hwTime, left, at(), { kind: 'close', slot: 'pareto' });
    expect(shape(hwTime, settle(hwTime, closed.state, at({ pins: ['donut'] })), at({ pins: ['donut'] }))).toBe('donut F');
  });

  it('R5: a pin beside only a held table opens a following one, and never a third beside a full pair', () => {
    const now = at({ pins: ['table'] });
    const { H, HH } = KITS['HW Time'].graphs;
    expect(shape(hwTime, settle(hwTime, opened(hwTime, H, at()), now), now)).toBe('table H1, table-2 A');
    expect(shape(hwTime, settle(hwTime, opened(hwTime, HH, at()), now), now)).toBe('table H1, table-held H1');
  });

  it('D8: one stored panel under another id satisfies the pin', () => {
    const now = at({ pins: ['donut'] });
    expect(shape(hwTime, opened(hwTime, graph(instance('donut-2', 'donut')), now), now)).toBe('donut-2 F');
  });

  it('an id does not change when a sibling closes, and is then saved because reopening would give another', () => {
    const now = at({ pins: ['table'] });
    const closed = act(hwTime, opened(hwTime, KITS['HW Time'].graphs.H, now), now, { kind: 'close', slot: 'table' });
    expect(project(hwTime, closed.state, closed.now).open.map(panel => panel.slot)).toEqual(['saved-instance-table-2']);
    expect(saved(hwTime, closed.state, closed.now)).toEqual(graph(
      instance('table-2', 'table', [follow('held-source.motionEquipment')]), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
  });

  it('R6: a panel whose opening mark the user clears stays as an added one', () => {
    const now = at({ markDonut: ['1'] });
    const kept = act(hwTime, settle(hwTime, null, now), now, { kind: 'retain', slot: 'donut' });
    expect(shape(hwTime, settle(hwTime, kept.state, at()), at())).toBe('donut F');
  });

  it('R8: an unknown pin opens nothing, and one the opened view lists as missing is removed by a replace', () => {
    const now = at({ pins: ['gone', 'donut', 'other'] });
    const plain = settle(hwTime, null, now);
    expect(shape(hwTime, plain, now)).toBe('donut A');
    expect(project(hwTime, plain, now).pins).toEqual({ missing: [], write: null });
    const state = opened(hwTime, graph(instance('gone')), now);
    expect(project(hwTime, state, now).pins).toEqual({ missing: ['gone'], write: { patch: { pins: ['donut', 'other'] }, replace: true } });
  });

  const openItem = (item: string, linked = true): PanelEvent => ({ kind: 'openItem', panel: 'trend', item, linked });
  it('R1: choosing an item writes it, clears the override and shows the item trend, then the linked one once ready', () => {
    const pending = at({ hwTrendItem: ['off'] }, { status: { [ORIGINAL]: 'pending' } });
    const chosen = act(configuration, settle(configuration, null, pending), pending, openItem('A'));
    expect(chosen.write).toEqual({ patch: { trendItem: 'A', hwTrendItem: null } });
    expect(shape(configuration, chosen.state, chosen.now)).toBe(`trend A, ${ORIGINAL} A`);
    expect(project(configuration, chosen.state, chosen.now).reveal).toEqual({ panelId: 'trend', seq: 1, restoreHidden: true });
    const ready = { ...chosen.now, status: { [ORIGINAL]: 'ready' as const } };
    const shown = settle(configuration, chosen.state, ready);
    expect(project(configuration, shown, ready).reveal).toEqual({ panelId: ORIGINAL, seq: 2, restoreHidden: true });
    expect(settle(configuration, shown, chosen.now)).toBe(shown);
    expect(apply(configuration, shown, ready, openItem('A'))).not.toHaveProperty('write');
  });

  it.each([
    ['another item', { page: { trendItem: ['A'], hwTrendItem: ['B'] } }],
    ['the item gone', { page: {} }],
    ['a lost permission', { status: { [ORIGINAL]: 'denied' } }],
  ] as const)('W13: a waiting linked trend is not shown after %s, even when it is ready later', (_name, change) => {
    const pending = at({}, { status: { [ORIGINAL]: 'pending' } });
    const chosen = act(configuration, settle(configuration, null, pending), pending, openItem('A'));
    const changed = settle(configuration, chosen.state, { ...chosen.now, ...change });
    const later = { ...chosen.now, status: { [ORIGINAL]: 'ready' as const } };
    expect(project(configuration, settle(configuration, changed, later), later).reveal?.panelId).toBe('trend');
  });

  it.each([['the same item', 'A'], ['another item', 'B']])('R1: a linked trend closed beside a copy opens again in front of it for %s', (_name, item) => {
    const now = at({ trendItem: ['A'] });
    const again = act(configuration, opened(configuration, KITS.Configuration.graphs.H, now), now, openItem(item));
    expect(shape(configuration, again.state, again.now, ORIGINAL)).toBe(`${ORIGINAL} F, ${COPY} H1`);
    expect(saved(configuration, again.state, again.now)).toEqual(KITS.Configuration.graphs.FH);
  });

  it('R1: an original stored alone is the page’s again after another item, and stays stored for the same one', () => {
    const now = at({ trendItem: ['A'] });
    const alone = opened(configuration, KITS.Configuration.graphs.F, now);
    expect(saved(configuration, act(configuration, alone, now, openItem('A')).state, now)).toEqual(KITS.Configuration.graphs.F);
    const other = act(configuration, alone, now, openItem('B'));
    expect(saved(configuration, other.state, other.now)).toBeNull();
  });

  it.each<readonly [string, Page, 'H' | null, boolean, string | null]>([
    ['a linked item', { trendItem: ['A'] }, null, true, 'C'],
    ['an unlinked item beside the item trend', { trendItem: ['A'] }, null, false, 'off'],
    ['an unlinked item beside a copy', { hwTrendItem: ['B'] }, 'H', false, 'off'],
    ['an unlinked item with neither', { hwTrendItem: ['B'] }, null, false, null],
    ['a linked item from «off», for the copy that is open', { trendItem: ['A'], hwTrendItem: ['off'] }, 'H', true, 'C'],
  ])('R2: the selection moves to %s in place, without a new history entry', (_name, page, stored, linked, value) => {
    const now = at(page);
    const state = opened(configuration, stored && KITS.Configuration.graphs[stored], now);
    const moved = act(configuration, state, now, { kind: 'select', panel: ORIGINAL, item: 'C', linked });
    expect(moved.write).toEqual({ patch: { hwTrendItem: value }, replace: true });
    expect(project(configuration, moved.state, moved.now).reveal?.seq).toBe(project(configuration, state, now).reveal?.seq);
  });

  it('R2: does nothing with no linked trend open or for the item it already shows', () => {
    const none = at({ trendItem: ['A'], hwTrendItem: ['off'] }), same = at({ trendItem: ['A'] });
    const select: PanelEvent = { kind: 'select', panel: ORIGINAL, item: 'A', linked: true };
    expect(refusal(configuration, settle(configuration, null, none), none, select)).toBe('unchanged');
    expect(refusal(configuration, settle(configuration, null, same), same, select)).toBe('unchanged');
  });

  it.each<readonly [string, Page, 'F' | 'H' | 'unreadable', boolean, string | null]>([
    ['a linked item brings up the listed trend', {}, 'F', true, 'C'],
    ['an unlinked item leaves the listed trend without a key', {}, 'F', false, null],
    ['a linked item is shown beside the reason of an unreadable graph', {}, 'unreadable', true, 'C'],
    ['an unlinked item closes the trend for that reason too', { hwTrendItem: ['B'] }, 'unreadable', false, 'off'],
    ['an unlinked item is «off» with only that reason', {}, 'unreadable', false, 'off'],
    ['a linked item is taken by a lone copy', {}, 'H', true, 'C'],
  ])('R2: a trend that cannot draw yet counts: %s', (_name, page, stored, linked, value) => {
    const rules = panelSlots({ ...CONFIGURATION, unreadable: 'panel' }), now = at(page);
    const state = opened(rules, stored === 'unreadable' ? stored : KITS.Configuration.graphs[stored], now);
    const moved = act(rules, state, now, { kind: 'select', panel: ORIGINAL, item: 'C', linked });
    expect(moved.write).toEqual(value === null ? undefined : { patch: { hwTrendItem: value }, replace: true });
    const linkedTrend = project(rules, moved.state, moved.now).open.find(({ slot }) => slot === ORIGINAL);
    expect(linkedTrend?.item).toBe(linked && stored !== 'H' ? 'C' : undefined);
  });

  it('R2: an item without a link that the trend already has changes nothing', () => {
    const select: PanelEvent = { kind: 'select', panel: ORIGINAL, item: 'A', linked: false };
    for (const stored of [null, KITS.Configuration.graphs.F, KITS.Configuration.graphs.FH]) for (const page of [{ trendItem: ['A'] }, { hwTrendItem: ['A'] }]) {
      expect(refusal(configuration, opened(configuration, stored, at(page)), at(page), select)).toBe('unchanged');
    }
  });

  it('R1: an item without a link lists the trend beside a lone copy too, so the next linked selection shows it', () => {
    const now = at();
    const unlinked = act(configuration, opened(configuration, KITS.Configuration.graphs.H, now), now, openItem('U', false));
    expect(saved(configuration, unlinked.state, unlinked.now)).toEqual(KITS.Configuration.graphs.FH);
    const linked = act(configuration, unlinked.state, unlinked.now, { kind: 'select', panel: ORIGINAL, item: 'A', linked: true });
    expect(shape(configuration, linked.state, linked.now, ORIGINAL)).toBe(`${ORIGINAL} F, ${COPY} H1`);
  });

  it('R3: an arriving item brings its panel forward without unhiding it; the linked trend and an unrelated change do not', () => {
    const first = settle(configuration, null, at({ trendItem: ['A'] }));
    expect(project(configuration, first, at({ trendItem: ['A'] })).reveal).toEqual({ panelId: 'trend', seq: 1 });
    const linked = settle(configuration, first, at({ trendItem: ['A'], hwTrendItem: ['B'] }));
    expect(project(configuration, linked, at()).reveal?.seq).toBe(1);
    expect(project(configuration, settle(configuration, linked, at({ trendItem: ['B'] })), at()).reveal).toEqual({ panelId: 'trend', seq: 2 });
  });
});

// ---------------------------------------------------------------- 2c

describe('W1–W5: drill, query, Scope and user', () => {
  const held = instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), record = instance('held-source', 'moduleMotions', [], [EQUIPMENT]);
  const base = () => {
    const now = at();
    return run(hwTime, opened(hwTime, graph(held, instance('pareto'), record), now), now, { kind: 'chart', instance: chart('chart-1'), pinned: true }).state;
  };
  const deeper = at({}, { depth: 4 }), other = at({}, { query: 'q2' });

  it.each([
    ['depth held: held tables and pinned charts stay', deeper, 'table H1, chart-1 F'],
    ['query pinned: only pinned charts stay', other, 'chart-1 F'],
    ['both at once follow the query', at({}, { depth: 4, query: 'q2' }), 'chart-1 F'],
  ])('HW Time, %s', (_name, now, panels) => {
    const before = base();
    const after = settle(hwTime, before, now);
    expect(shape(hwTime, after, now)).toBe(panels);
    expect(after.dropped).toEqual({ ids: panels.includes('table') ? ['pareto'] : ['table', 'pareto'], seq: 1 });
    expect(after.lifetime).not.toBe(before.lifetime);
    expect(invalidMenuViewPanels(saved(hwTime, after, now))).toBeNull();
    // W2: going back up is the same rule, and what is gone does not return.
    expect(shape(hwTime, settle(hwTime, after, { ...now, depth: 2 }), now)).toBe(panels);
  });

  it.each([['depth', deeper], ['query', other]])('orders, %s held: held tables stay', (_name, now) => {
    const stored = graph(...KITS.orders.graphs.H.instances, instance('regionShare'));
    expect(shape(orders, settle(orders, opened(orders, stored, at()), now), now)).toBe('orderTable H1');
  });

  it.each([['depth', deeper], ['query', other]])('Configuration: everything stays through a %s change, with its save token', (_name, now) => {
    const before = opened(configuration, KITS.Configuration.graphs.FH, at());
    const after = settle(configuration, before, now);
    expect(saved(configuration, after, now)).toEqual(KITS.Configuration.graphs.FH);
    expect(after.lifetime).toBe(before.lifetime);
  });

  it('an edited connection keeps everything through drill and query', () => {
    const now = at();
    const kept = act(hwTime, base(), now, { kind: 'edit', instance: { ...held, inputs: [{ ...hold('held-source.motionEquipment', set('1')), use: 'highlight' }] }, connections: true }).state;
    for (const next of [deeper, other]) expect(shape(hwTime, settle(hwTime, kept, next), next)).toBe('table H1, pareto F, chart-1 F');
    // Another Scope still clears it, and with it the rule.
    const scope = at({}, { owner: 'u1:1:FAB' });
    expect(settle(hwTime, kept, scope).kept).toBe(false);
  });

  it('X3: a pinned table keeps its id across a drill, and address panels follow L1', () => {
    const now = at({ pins: ['table', 'donut'] });
    const state = opened(hwTime, graph(instance('table-2', 'table'), instance('pareto')), now);
    const after = settle(hwTime, state, { ...now, depth: 2 });
    expect(shape(hwTime, after, now)).toBe('table-2 A, donut A');
    expect(after.dropped.ids).toEqual(['pareto']);
  });

  it('W11: a drill that removes the chart a hold names keeps the values', () => {
    const stored = graph(instance('motion-chart', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('motion-chart.motionEquipment', set('1'))]), instance('donut'));
    expect(saved(hwTime, settle(hwTime, opened(hwTime, stored, at()), deeper), deeper)).toEqual(graph(held, record));
  });

  it.each([['W4: Scope', 'u1:1:FAB'], ['W5: session revision', 'u1:2:MEM'], ['W5: user', 'u2:1:MEM']])('%s change clears the panels and the view; what the address names opens', (_name, owner) => {
    const now = at({ pins: ['donut'] });
    const before = act(hwTime, opened(hwTime, graph(held, record), now), now, { kind: 'add', panel: 'table' }).state;
    const next = { ...now, owner };
    const after = settle(hwTime, before, next);
    expect(shape(hwTime, after, next)).toBe('donut A');
    expect({ viewId: after.viewId, notice: after.notice, dropped: after.dropped.ids }).toEqual({ viewId: null, notice: null, dropped: [] });
    expect(after.lifetime).not.toBe(before.lifetime);
    expect(after.reveal.seq).toBeGreaterThanOrEqual(before.reveal.seq);
    expect(saved(hwTime, after, next)).toBeNull();
  });
});

describe('W6–W9, W14, W15, P14: saved graphs', () => {
  const unreadable = [
    instance('later-panel', 'later', [{ ...follow('held-source.motionEquipment'), use: 'highlight' }]),
    instance('table', 'table', [hold('held-source.other', set('x'))]),
  ];
  const TREND = instance('trend');
  it.each<readonly [string, PanelSlotRules, Page, MenuViewPanels]>([
    ['Configuration: matrix alone', configuration, {}, graph(instance('matrix'))],
    ['Configuration: original alone', configuration, { trendItem: ['A'] }, KITS.Configuration.graphs.F],
    ['Configuration: held copy alone', configuration, { trendItem: ['A'] }, KITS.Configuration.graphs.H],
    ['Configuration: following copy alone', configuration, { trendItem: ['A'] }, graph(instance('matrix'), instance(COPY, LENT))],
    ['Configuration: original and held copy', configuration, { trendItem: ['A'] }, KITS.Configuration.graphs.FH],
    ['Configuration: original and held copy, no item', configuration, {}, KITS.Configuration.graphs.FH],
    ['Configuration: original and following copy', configuration, {}, KITS.Configuration.graphs.FF],
    ['Configuration: a copy of another source', configuration, { trendItem: ['A'] }, graph(instance('matrix'), instance(COPY, 'wrong-source'))],
    ['Configuration: a copy with a following input', configuration, {}, graph(instance('matrix', 'matrix', [], [TIME]), instance(COPY, LENT, [follow('matrix.time')]))],
    ['Configuration: a copy reading another output', configuration, {}, graph(instance('matrix', 'matrix', [], [{ ...TIME, key: 'other' }]), instance(COPY, LENT, [hold('matrix.other', period(1))]))],
    ['HW Time: a drawn table and its publisher', hwTime, { pins: ['table'] }, graph(instance('table', 'table', [follow('current.motionEquipment')]), instance('current', 'moduleMotions', [], [EQUIPMENT]))],
    ['HW Time: a hold on a drawn chart', hwTime, {}, graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]))],
    ['HW Time: a range record', hwTime, {}, graph(instance('table', 'table', [hold('held-source.motionEquipment', period(1))]), instance('held-source', 'moduleMotions', [], [{ ...EQUIPMENT, shape: 'range' }]))],
    ['HW Time: a chart, a trend and an opaque id', hwTime, { trend: ['M1/a'] }, graph(chart('chart-1'), TREND, instance('Pareto 2', 'pareto'))],
    ['HW Time: unreadable instances', hwTime, {}, graph(...unreadable, instance('held-source', 'moduleMotions', [], [EQUIPMENT, { ...EQUIPMENT, key: 'other' }]))],
    ['orders: following both charts', orders, {}, graph(instance('orderTable', 'orderTable', [follow('storeBars.store'), follow('dayTrend.day')]), instance('storeBars', 'storeBars', [], [STORE]), instance('dayTrend', 'dayTrend', [], [DAY]))],
    ['orders: a held store and day', orders, {}, graph(instance('orderTable', 'orderTable', [hold('held-source.store', set('1')), hold('held-source.day', period(1))]), instance('held-source', 'storeBars', [], [STORE, DAY]))],
    ['orders: a made chart', orders, {}, graph(chart('chart-1'), instance('regionShare'))],
  ])('%s comes back byte for byte', (_name, rules, page, stored) => {
    expect(invalidMenuViewPanels(stored)).toBeNull();
    for (const depth of [3, 4]) {
      const now = at(page, { depth });
      expect(JSON.stringify(saved(rules, opened(rules, stored, now), now))).toBe(JSON.stringify(stored));
    }
  });

  it.each([
    ['another source', instance(COPY, 'wrong-source'), []],
    ['a following input', instance(COPY, LENT, [follow('matrix.time')]), [TIME]],
    ['another key', instance(COPY, LENT, [hold('matrix.other', period(1))]), [{ ...TIME, key: 'other' }]],
    ['another dimension', instance(COPY, LENT, [hold('matrix.time', period(1))]), [{ ...TIME, dimension: 'date' }]],
  ])('W15: a copy with %s shows a reason in its own place, survives other edits and can be deleted', (_name, copy, outputs) => {
    const now = at({ trendItem: ['A'] });
    const matrix = instance('matrix', 'matrix', [], outputs);
    const state = opened(configuration, graph(matrix, copy), now);
    expect(project(configuration, state, now).open.map(({ slot, problem }) => [slot, problem])).toEqual([['trend', null], [COPY, 'unreadable']]);
    const again = act(configuration, state, now, { kind: 'openItem', panel: 'trend', item: 'A', linked: true });
    expect(saved(configuration, again.state, again.now)).toEqual(graph(matrix, instance(ORIGINAL, LENT), copy));
    const closed = act(configuration, again.state, again.now, { kind: 'close', slot: COPY });
    expect(saved(configuration, closed.state, closed.now)).toBeNull();
  });

  it('W15: an unreadable linked trend is shown without an item, comes back as stored and can be deleted', () => {
    const now = at();
    const stored = graph(instance('matrix', 'matrix', [], [TIME]), instance(ORIGINAL, LENT, [follow('matrix.time')]));
    const state = opened(configuration, stored, now);
    expect(project(configuration, state, now).open.map(({ slot, problem, closable }) => [slot, problem, closable])).toEqual([[ORIGINAL, 'unreadable', true]]);
    expect(saved(configuration, state, now)).toEqual(stored);
    const closed = act(configuration, state, now, { kind: 'close', slot: ORIGINAL });
    expect(project(configuration, closed.state, closed.now).open).toEqual([]);
    expect(saved(configuration, closed.state, closed.now)).toBeNull();
  });

  it('W15: an unreadable copy keeps its connection and its reason when its publisher closes', () => {
    const now = at({ trendItem: ['A'] });
    const stored = graph(instance('matrix'), instance(ORIGINAL, LENT, [], [TIME]), instance(COPY, LENT, [follow(`${ORIGINAL}.time`)]));
    const closed = act(configuration, opened(configuration, stored, now), now, { kind: 'close', slot: ORIGINAL });
    expect(project(configuration, closed.state, closed.now).open.map(({ slot, problem }) => [slot, problem])).toEqual([['trend', null], [COPY, 'unreadable']]);
    expect(saved(configuration, closed.state, closed.now)).toEqual(graph(instance('matrix', 'matrix', [], [TIME]), instance(COPY, LENT, [follow('matrix.time')])));
  });

  it.each(['motionEquipment', 'other'])('a reserved record keeps every output while %s is named, stays hidden, and goes as a whole', key => {
    const now = at();
    const record = instance('held-source', 'moduleMotions', [], [EQUIPMENT, { ...EQUIPMENT, key: 'other' }]);
    const broken = instance('table', 'table', [{ ...hold(`held-source.${key}`, set('x')), key: 'other' }]);
    const added = act(hwTime, opened(hwTime, graph(broken, record), now), now, { kind: 'add', panel: 'donut' });
    expect(saved(hwTime, added.state, now)).toEqual(graph(broken, instance('donut'), record));
    expect(project(hwTime, added.state, now).open.map(({ slot, problem }) => [slot, problem])).toEqual([['table', 'unreadable'], ['donut', null]]);
    expect(saved(hwTime, act(hwTime, added.state, now, { kind: 'close', slot: 'table' }).state, now)).toEqual(graph(instance('donut')));
  });

  it('the always-saved role keeps only the outputs that are named', () => {
    const now = at({ trendItem: ['A'] });
    const stored = graph(instance('matrix', 'matrix', [], [TIME, { ...TIME, key: 'other' }]), linkedHold(COPY));
    const added = act(configuration, opened(configuration, stored, now), now, { kind: 'add', panel: ORIGINAL, mode: 'follow' });
    expect(saved(configuration, added.state, now)).toEqual(KITS.Configuration.graphs.FH);
  });

  it('W15: a hold never replaces an unreadable panel', () => {
    const now = at();
    const broken = instance('table-held', 'table', [hold('held-source.other', set('x'))]);
    const source = instance('held-source', 'moduleMotions', [], [{ ...EQUIPMENT, key: 'other' }]);
    const state = opened(hwTime, graph(instance('table'), broken, source, instance('held-source-2', 'moduleMotions', [], [EQUIPMENT])), now);
    const held = act(hwTime, state, now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(saved(hwTime, held.state, now)?.instances).toContainEqual(broken);
    const both = opened(hwTime, graph({ ...broken, id: 'table' }, broken, source), now);
    expect(refusal(hwTime, both, now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } })).toBe('pair');
  });

  it('a chart stored under a reserved-looking id with nothing a hold can name is drawn, and stays as stored', () => {
    const now = at();
    const drawable = instance('held-source-2', 'moduleMotions'), stored = graph(drawable, instance('donut'));
    const state = opened(hwTime, stored, now);
    expect(project(hwTime, state, now).open.map(({ slot, panel }) => [slot, panel])).toEqual([['saved-instance-held-source-2', 'moduleMotions'], ['donut', 'donut']]);
    expect(saved(hwTime, state, now)).toEqual(stored);
    const added = act(hwTime, state, now, { kind: 'add', panel: 'pareto' });
    expect(saved(hwTime, added.state, now)).toEqual(graph(drawable, instance('donut'), instance('pareto')));
    // Saved with an output it would be the hidden record from then on, so a following or holding table names one of its own.
    for (const event of [{ kind: 'add', panel: 'table' }, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('1') } }] satisfies PanelEvent[]) {
      const table = saved(hwTime, act(hwTime, state, now, event).state, now)!;
      expect(table.instances.find(({ id }) => id === drawable.id)).toEqual(drawable);
      expect(table.instances.at(-1)).toEqual(instance('held-source', 'moduleMotions', [], [EQUIPMENT]));
    }
  });

  it('says a panel can follow again only where following does something', () => {
    const now = at({ trendItem: ['A'] });
    const can = (rules: PanelSlotRules, state: PanelState) => project(rules, state, now).open.map(({ slot, followable }) => [slot, followable]);
    expect(can(configuration, opened(configuration, KITS.Configuration.graphs.FH, now))).toEqual([['trend', false], [ORIGINAL, false], [COPY, true]]);
    const broken = opened(configuration, graph(instance('matrix'), instance(COPY, 'wrong-source')), now);
    expect(can(configuration, broken)).toEqual([['trend', false], [COPY, false]]);
    expect(refusal(configuration, broken, now, { kind: 'follow', slot: COPY })).toBe('unchanged');
    const standIn = panelSlots({ ...CONFIGURATION, unreadable: 'panel' });
    expect(can(standIn, opened(standIn, 'unreadable', now))).toEqual([['trend', false], [ORIGINAL, false], [COPY, true]]);
  });

  it('L3: a new table is saved following whichever chart publishes', () => {
    const table = (from: string) => instance('table', 'table', [follow(`${from}.motionEquipment`)]);
    const add: PanelEvent = { kind: 'add', panel: 'table' };
    const cases: [PanelNow, MenuViewPanels][] = [
      [at(), graph(table('held-source'), instance('held-source', 'moduleMotions', [], [EQUIPMENT]))],
      [at({}, { depth: 4 }), graph(table('current'), instance('current', 'moduleMotions', [], [EQUIPMENT]))],
      [at({ pins: ['moduleMotions'] }), graph(table('moduleMotions'), instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]))],
    ];
    for (const [now, expected] of cases) expect(saved(hwTime, act(hwTime, settle(hwTime, null, now), now, add).state, now)).toEqual(expected);
    const now = at();
    const order = act(orders, settle(orders, null, now), now, { kind: 'add', panel: 'orderTable' });
    expect(saved(orders, order.state, now)).toEqual(graph(instance('orderTable', 'orderTable', [follow('storeBars.store'), follow('dayTrend.day')]),
      instance('storeBars', 'storeBars', [], [STORE]), instance('dayTrend', 'dayTrend', [], [DAY])));
    // D9: closing it leaves nothing of its publishers behind.
    expect(saved(orders, act(orders, order.state, now, { kind: 'close', slot: 'orderTable' }).state, now)).toBeNull();
  });

  it('L3: a chart whose stored output is stale is not the one a new table names', () => {
    const now = at();
    const stale = instance('moduleMotions', 'moduleMotions', [], [{ ...EQUIPMENT, shape: 'range' }]);
    const added = act(hwTime, opened(hwTime, graph(stale), now), now, { kind: 'add', panel: 'table' });
    expect(saved(hwTime, added.state, now)).toEqual(graph(stale, instance('table', 'table', [follow('held-source.motionEquipment')]), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
  });

  it('keeps today’s order: added panels, their publisher, then the reserved record', () => {
    const now = at({}, { depth: 4 });
    const state = run(hwTime, settle(hwTime, null, now), now, { kind: 'add', panel: 'table' }, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } }, { kind: 'add', panel: 'donut' });
    expect(saved(hwTime, state.state, now)?.instances.map(({ id }) => id)).toEqual(['table', 'table-held', 'donut', 'current', 'held-source']);
  });

  it('`order: declared`: the linked trend stands before its copy whichever opened first', () => {
    const now = at({ trendItem: ['A'] });
    const state = act(configuration, opened(configuration, KITS.Configuration.graphs.H, now), now, { kind: 'add', panel: ORIGINAL, mode: 'follow' });
    expect(project(configuration, state.state, now).open.map(panel => panel.slot)).toEqual(['trend', ORIGINAL, COPY]);
    expect(saved(configuration, state.state, now)).toEqual(KITS.Configuration.graphs.FH);
  });

  it('W6, W7: an Open replaces every panel, renews the token and is not a drill', () => {
    const now = at({ pins: ['donut'] });
    const first = act(hwTime, opened(hwTime, graph(instance('pareto')), now), now, { kind: 'add', panel: 'pareto' }).state;
    for (const viewId of ['A', 'B']) {
      const result = apply(hwTime, first, now, { kind: 'open', outcome: KITS['HW Time'].graphs.FH, viewId });
      if ('refused' in result) throw new Error(result.refused);
      const next = at({}, { depth: 4, query: 'q2' });
      const state = settle(hwTime, result.state, next);
      expect(shape(hwTime, state, next)).toBe('table F, table-held H1');
      expect([state.viewId, state.dropped.ids]).toEqual([viewId, []]);
      expect(state.lifetime).not.toBe(first.lifetime);
      expect(settle(hwTime, state, { ...next, query: 'q3' }).entries).toEqual([]);
    }
  });

  it('W8, W9: a save binds the view and moves no panel, also after an edit made meanwhile', () => {
    const now = at();
    const added = act(hwTime, settle(hwTime, null, now), now, { kind: 'chart', instance: chart('chart-1') }).state;
    const edited = act(hwTime, added, now, { kind: 'edit', instance: chart('chart-1', { ...CHART, stack: 'stack' }) }).state;
    expect(edited.lifetime).toBe(added.lifetime);
    const bound = act(hwTime, edited, now, { kind: 'bound', viewId: 'A' }).state;
    expect(bound).toEqual({ ...edited, viewId: 'A' });
    expect(bound.entries).toBe(edited.entries);
    expect(apply(hwTime, bound, now, { kind: 'bound', viewId: 'A' })).toEqual({ state: bound });
  });

  it('P11, P14: a made chart opens in its own place and a new shape redraws it there, without keeping it through a drill', () => {
    const now = at();
    const made = act(orders, settle(orders, null, now), now, { kind: 'chart', instance: chart('chart-1') });
    const again = act(orders, made.state, now, { kind: 'chart', instance: chart('chart-1') });
    expect(project(orders, again.state, now).open.map(panel => panel.slot)).toEqual(['saved-instance-chart-1', 'saved-instance-chart-1-2']);
    const stacked = chart('chart-1', { ...CHART, stack: 'stack' });
    const edited = act(orders, again.state, now, { kind: 'edit', instance: stacked });
    expect(saved(orders, edited.state, now)).toEqual(graph(stacked, chart('chart-1-2')));
    expect(edited.state.kept).toBe(false);
  });

  it('P10: a connection to the chart on screen lists that chart, so the hold names something', () => {
    const now = at({ pins: ['moduleMotions'] });
    const added = act(hwTime, settle(hwTime, null, now), now, { kind: 'add', panel: 'table' });
    const held = instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]);
    const edited = act(hwTime, added.state, now, { kind: 'edit', instance: held, connections: true });
    expect(saved(hwTime, edited.state, now)).toEqual(graph(held, instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT])));
    expect(edited.state.kept).toBe(true);
    expect(refusal(hwTime, added.state, now, { kind: 'edit', instance: instance('table', 'table', [hold('nowhere.motionEquipment', set('1'))]), connections: true })).toBe('invalid');
  });

  it('P5: following again never writes a following input where an empty connection means the page', () => {
    const now = at({ trendItem: ['A'] });
    const state = act(configuration, opened(configuration, KITS.Configuration.graphs.FH, now), now, { kind: 'follow', slot: COPY });
    expect(saved(configuration, state.state, now)).toEqual(KITS.Configuration.graphs.FF);
    const table = act(hwTime, opened(hwTime, KITS['HW Time'].graphs.H, at()), at(), { kind: 'follow', slot: 'table' });
    expect(saved(hwTime, table.state, at())).toEqual(graph(instance('table', 'table', [follow('held-source.motionEquipment')]), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
  });
});

describe('W14: a whole graph that cannot be read', () => {
  const now = at({ trendItem: ['A'] });
  const holdNew: PanelEvent = { kind: 'add', panel: ORIGINAL, mode: 'hold', held: { time: period(1) } };
  const { F, FH } = KITS.Configuration.graphs, MATRIX = graph(instance('matrix'));

  it.each([['Configuration', configuration, now], ['HW Time', hwTime, at({ pins: ['donut'] })], ['orders', orders, at()]])('%s: opens the declared panels with the notice and saves nothing', (_name, rules, page) => {
    const state = opened(rules, 'unreadable', page);
    expect(state.notice).toBe('unreadable');
    expect(saved(rules, state, page)).toBeNull();
    expect(shape(rules, state, page)).toBe(shape(rules, settle(rules, null, page), page));
  });

  it('the mark belongs to its view: it stays for that view and goes with another, with none, with an Open and with the owner', () => {
    const state = opened(hwTime, 'unreadable', at());
    const bind = (viewId: string | null) => act(hwTime, state, at(), { kind: 'bound', viewId }).state.notice;
    expect([bind('A'), bind('B'), bind(null)]).toEqual(['unreadable', null, null]);
    expect(opened(hwTime, null, at()).notice).toBeNull();
    expect(settle(hwTime, state, at({}, { owner: 'u2:1:MEM' })).notice).toBeNull();
  });

  it('closing a panel only the address opened changes the conditions, so the stored graph is still not replaced', () => {
    const closed = act(configuration, opened(configuration, 'unreadable', now), now, { kind: 'close', slot: ORIGINAL });
    expect([closed.write, closed.state.notice, saved(configuration, closed.state, closed.now)]).toEqual([{ patch: { hwTrendItem: 'off' } }, 'unreadable', null]);
  });

  it('closing the reason clears the keys a closed copy would, and none while the trend is open', () => {
    const rules = panelSlots({ ...CONFIGURATION, unreadable: 'panel' });
    const close = (page: PanelNow) => act(rules, opened(rules, 'unreadable', page), page, { kind: 'close', slot: COPY });
    expect(close(at({ hwTrendItem: ['off'] })).write).toEqual({ patch: { hwTrendItem: null } });
    for (const page of [now, at({ trendItem: ['A'], hwTrendItem: ['off'] }), at({ hwTrendItem: ['A'] }), at()]) expect(close(page).write).toBeUndefined();
  });

  it('changed panels are always a graph of their own until a save is confirmed, even when nothing is left', () => {
    const added = run(hwTime, opened(hwTime, 'unreadable', at()), at(), { kind: 'add', panel: 'pareto' });
    expect(added.state.notice).toBe('replaced');
    const emptied = run(hwTime, added.state, at(), { kind: 'close', slot: 'pareto' }).state;
    expect(saved(hwTime, emptied, at())).toEqual(graph());
    const bound = act(hwTime, emptied, at(), { kind: 'bound', viewId: 'A' }).state;
    expect([bound.notice, saved(hwTime, bound, at())]).toEqual([null, null]);
  });

  it('Configuration: whatever follows a change, the graph is what is on screen', () => {
    const held = run(configuration, opened(configuration, 'unreadable', now), now, holdNew);
    expect(saved(configuration, held.state, now)).toEqual(FH);
    const closed = run(configuration, held.state, now, { kind: 'close', slot: COPY });
    expect(saved(configuration, closed.state, now)).toEqual(F);
    // The address takes the original away and brings it back.
    const without = settle(configuration, closed.state, at());
    expect(saved(configuration, without, at())).toEqual(MATRIX);
    expect(saved(configuration, settle(configuration, without, now), now)).toEqual(F);
    const other = run(configuration, closed.state, now, { kind: 'openItem', panel: 'trend', item: 'B' });
    expect(saved(configuration, other.state, other.now)).toEqual(F);
    const both = run(configuration, closed.state, now, { kind: 'close', slot: ORIGINAL });
    expect(saved(configuration, both.state, both.now)).toEqual(MATRIX);
  });

  it.each([['its own view', 'A'], ['another view', 'B'], ['no view', null]])('Configuration: once %s is bound, changed panels go on as a fresh open of them', (_name, viewId) => {
    const held = run(configuration, opened(configuration, 'unreadable', now), now, holdNew);
    for (const changed of [held, run(configuration, held.state, now, { kind: 'close', slot: COPY })]) {
      const stored = saved(configuration, changed.state, now);
      const bound = act(configuration, changed.state, now, { kind: 'bound', viewId }).state;
      expect([changed.state.notice, bound.notice, bound.viewId]).toEqual(['replaced', null, viewId]);
      expect(saved(configuration, bound, now)).toEqual(stored);
      expect(bound.lifetime).toBe(changed.state.lifetime);
      const fresh = opened(configuration, stored, now);
      expect(bound.entries).toEqual(fresh.entries);
    }
  });
});

describe('W10, P9, W24: refusals', () => {
  const full = (count: number) => Array.from({ length: count }, (_, index) => instance(`pareto-${index}`, 'pareto'));
  const refused = (rules: PanelSlotRules, state: PanelState, now: PanelNow, event: PanelEvent) => {
    const before = structuredClone({ ...state, lifetime: null });
    const result = apply(rules, state, now, event);
    expect(result).not.toHaveProperty('state');
    expect({ ...state, lifetime: null }).toEqual(before);
    return 'refused' in result ? result.refused : 'accepted';
  };

  it('refuses every way past 24 instances as a whole, counting the record a table needs', () => {
    const now = at({}, { depth: 3 }), at24 = opened(hwTime, graph(...full(24)), now), at23 = opened(hwTime, graph(...full(23)), now);
    const hold2: PanelEvent = { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } };
    expect(refused(hwTime, at24, now, { kind: 'add', panel: 'donut' })).toBe('instances');
    expect(refused(hwTime, at24, now, { kind: 'chart', instance: chart('chart-1') })).toBe('instances');
    expect(refused(hwTime, at23, now, { kind: 'add', panel: 'table' })).toBe('instances');
    expect(refused(hwTime, at23, now, hold2)).toBe('instances');
    expect(refusal(hwTime, at23, now, { kind: 'add', panel: 'donut' })).toBe('accepted');
    expect(refusal(hwTime, opened(hwTime, graph(...full(22)), now), now, hold2)).toBe('accepted');
    // W24: the menu disables the rows; a new shape and a close still work.
    const { offers } = project(hwTime, at24, now);
    expect([offers.chart, offers.panels.donut!.add, offers.panels.table!.add]).toEqual(['instances', 'instances', 'instances']);
    expect(project(hwTime, at23, now).offers.chart).toBeNull();
    const charts = opened(hwTime, graph(...full(23), chart('chart-1')), now);
    expect(refusal(hwTime, charts, now, { kind: 'edit', instance: chart('chart-1', { ...CHART, stack: 'stack' }) })).toBe('accepted');
    expect(refusal(hwTime, charts, now, { kind: 'close', slot: 'saved-instance-chart-1' })).toBe('accepted');
  });

  it('D13: at the limit an unpin is refused and the pin and panel stay', () => {
    const now = at({ pins: ['donut'] });
    const state = opened(hwTime, graph(...full(24)), now);
    expect(refused(hwTime, state, now, { kind: 'unpin', slot: 'donut' })).toBe('instances');
    expect(settle(hwTime, state, now)).toBe(state);
    expect(refused(hwTime, opened(hwTime, graph(...full(24)), at({ markDonut: ['1'] })), at({ markDonut: ['1'] }), { kind: 'retain', slot: 'donut' })).toBe('instances');
  });

  it('counts a kept configuration at the module step too, where the table needs its own chart', () => {
    const now = at();
    const held = instance('table-held', 'table', [hold('held-source.motionEquipment', set('1'))]), record = instance('held-source', 'moduleMotions', [], [EQUIPMENT]);
    const state = act(hwTime, opened(hwTime, graph(held, ...full(21), record), now), now, { kind: 'edit', instance: held, connections: true }).state;
    expect(refused(hwTime, state, now, { kind: 'add', panel: 'table', mode: 'follow' })).toBe('instances');
    expect(refusal(hwTime, { ...state, kept: false }, now, { kind: 'add', panel: 'table', mode: 'follow' })).toBe('accepted');
  });

  it('refuses a 17th input, an empty or misshaped value and an undeclared input', () => {
    const now = at();
    const state = opened(hwTime, graph(instance('table')), now);
    const inputs = Array.from({ length: 17 }, (_, index) => ({ ...follow('held-source.motionEquipment'), key: `k${index}` }));
    expect(refused(hwTime, state, now, { kind: 'edit', instance: instance('table', 'table', inputs), connections: true })).toBe('inputs');
    for (const held of [{}, { motionEquipment: set() }, { motionEquipment: period(1) }, { other: set('1') }] as Record<string, AnalysisSelection>[]) {
      expect(refused(hwTime, state, now, { kind: 'hold', slot: 'table', held })).toBe('value');
    }
    expect(refused(hwTime, opened(hwTime, graph(instance('donut')), now), now, { kind: 'hold', slot: 'donut', held: { motionEquipment: set('1') } })).toBe('value');
  });

  it('refuses unknown panels and slots, and a hold before the linked trend is ready', () => {
    const now = at({ trendItem: ['A'] }, { status: { [ORIGINAL]: 'pending' } });
    const state = settle(configuration, null, now);
    expect(refused(configuration, state, now, { kind: 'add', panel: 'nope' })).toBe('unknown');
    expect(refused(configuration, state, now, { kind: 'close', slot: COPY })).toBe('unknown');
    expect(refused(configuration, state, now, { kind: 'add', panel: ORIGINAL, mode: 'hold', held: { time: period(1) } })).toBe('notReady');
  });
});

describe('derived: slots, numbering, pins and offers', () => {
  it('only the declared id of the declared panel keeps its own slot; other ids are escaped', () => {
    const stored = graph(instance('donut'), instance('pareto', 'trend'), instance('Table A_1', 'table'), chart('table-held'), instance('donut-2', 'donut'));
    expect(project(hwTime, opened(hwTime, stored, at()), at()).open.map(panel => panel.slot)).toEqual([
      'donut', 'saved-instance-pareto', 'saved-instance-_0054able_0020_0041_005f1', 'saved-instance-table-held', 'saved-instance-donut-2']);
    const linked = graph(instance('matrix'), instance(ORIGINAL, LENT), instance(COPY, LENT));
    expect(project(configuration, opened(configuration, linked, at({ trendItem: ['A'] })), at({ trendItem: ['A'] })).open.map(panel => panel.slot)).toEqual(['trend', ORIGINAL, COPY]);
  });

  it('a new id avoids every id and slot in use, the reserved record included', () => {
    const now = at();
    const added = act(hwTime, opened(hwTime, graph(instance('table', 'donut'), instance('held-source', 'pareto')), now), now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(saved(hwTime, added.state, now)?.instances.map(({ id }) => id)).toEqual(['table', 'held-source', 'table-2', 'held-source-2']);
  });

  it('numbers the second of two in one mode, and offers the pin on the first following one only (D5)', () => {
    const view = (state: State) => {
      const { state: current, now } = start(KITS['HW Time'], state);
      return project(hwTime, current, now).open.map(({ mode, index, numbered, pin }) => [mode, index, numbered, pin]);
    };
    expect(view('FF+pin')).toEqual([['follow', 0, false, { pinned: true }], ['follow', 1, true, null]]);
    expect(view('FH')).toEqual([['follow', 0, false, { pinned: false }], ['hold', 1, false, null]]);
    expect(view('HH')).toEqual([['hold', 0, false, null], ['hold', 1, true, null]]);
  });

  it('gives a held panel its values, and a fixed role no place among the open panels', () => {
    const { state, now } = start(KITS.orders, 'H');
    expect(project(orders, state, now).open[0]!.held).toEqual({ store: { dimension: 'storeId', selection: set('1') } });
    const module = at({ trend: ['M1/a'] }, { depth: 4 });
    expect(shape(hwTime, settle(hwTime, null, module), module)).toBe('');
    expect(shape(hwTime, act(hwTime, settle(hwTime, null, module), module, { kind: 'add', panel: 'trend' }).state, module)).toBe('');
  });

  it('a linked trend with no item draws nothing, while its copy stays with its reason', () => {
    const now = at();
    expect(project(configuration, opened(configuration, KITS.Configuration.graphs.FH, now), now).open.map(({ slot, item }) => [slot, item])).toEqual([[COPY, null]]);
  });

  it('rejects a declaration that cannot work', () => {
    const { panels } = HW_TIME;
    expect(() => panelSlots({ ...HW_TIME, source: { panel: 'nope', reserved: 'held-source' } })).toThrow('nope');
    expect(() => panelSlots({ ...HW_TIME, panels: { ...panels, table: { ...panels.table, beside: 'donut' } } })).toThrow('donut');
    expect(() => panelSlots({ ...HW_TIME, panels: { ...panels, 'a.b': {} } })).toThrow('a.b');
    expect(() => panelSlots({ ...HW_TIME, panels: { ...panels, donut: { beside: 'table-held' } } })).toThrow('table-held');
    for (const name of ['held-source', 'held-source-2', 'current']) {
      expect(() => panelSlots({ ...HW_TIME, panels: { ...panels, donut: { beside: name } } })).toThrow(`"${name}" is a reserved name`);
      expect(() => panelSlots({ ...HW_TIME, panels: { ...panels, [name]: {} } })).toThrow(`"${name}" is a reserved name`);
    }
    expect(() => panelSlots({ ...CONFIGURATION, panels: { ...CONFIGURATION.panels, matrix: {} } })).toThrow('"matrix" is a reserved name');
    expect(() => panelSlots({ ...CONFIGURATION, panels: { [ORIGINAL]: CONFIGURATION.panels[ORIGINAL] } })).toThrow('trendItem');
  });
});

describe('the options a declaration can set', () => {
  const now = at({ trendItem: ['A'] });
  it('`unreadable`: a notice only, or also the reason in the copy’s place, where following gives FF', () => {
    const view = (rules: PanelSlotRules) => project(rules, opened(rules, 'unreadable', now), now).open.map(({ slot, problem }) => [slot, problem]);
    expect(view(configuration)).toEqual([['trend', null], [ORIGINAL, null]]);
    const rules = panelSlots({ ...CONFIGURATION, unreadable: 'panel' });
    expect(view(rules)).toEqual([['trend', null], [ORIGINAL, null], [COPY, 'unreadable']]);
    const state = opened(rules, 'unreadable', now);
    const followed = act(rules, state, now, { kind: 'follow', slot: COPY });
    expect(saved(rules, followed.state, now)).toEqual(KITS.Configuration.graphs.FF);
    expect(saved(rules, act(rules, followed.state, now, { kind: 'close', slot: COPY }).state, now)).toEqual(KITS.Configuration.graphs.F);
    const closed = act(rules, state, now, { kind: 'close', slot: COPY });
    expect(saved(rules, closed.state, now)).toEqual(KITS.Configuration.graphs.F);
    expect(project(rules, closed.state, now).open.map(({ slot }) => slot)).toEqual(['trend', ORIGINAL]);
  });

  it('`again`: a hold offered again beside a held panel, or a hold only while the linked trend is open, every trend follows and no unreadable graph shows', () => {
    const offers = (rules: PanelSlotRules) => (['A', 'F', 'H', 'FH', 'FF', 'HH'] as const).map(state => {
      const page = start(KITS.Configuration, state).now;
      const { hold: canHold, follow: canFollow } = project(rules, opened(rules, state === 'A' ? null : KITS.Configuration.graphs[state], page), page).offers.panels[ORIGINAL]!;
      return `${state}:${canHold ? 'hold' : ''}${canFollow ? 'follow' : ''}`;
    });
    expect(offers(configuration)).toEqual(['A:hold', 'F:hold', 'H:holdfollow', 'FH:hold', 'FF:hold', 'HH:holdfollow']);
    const linked = { ...CONFIGURATION.panels[ORIGINAL], again: false as const };
    expect(offers(panelSlots({ ...CONFIGURATION, panels: { ...CONFIGURATION.panels, [ORIGINAL]: linked } }))).toEqual(['A:hold', 'F:hold', 'H:', 'FH:', 'FF:hold', 'HH:']);
    // Nothing to hold, not ready, or no item: no offer in either form.
    for (const missing of [{ ...now, hold: { time: null } }, { ...now, status: { [ORIGINAL]: 'pending' as const } }, at()]) {
      expect(project(configuration, settle(configuration, null, missing), missing).offers.panels[ORIGINAL]!.hold).toBe(false);
    }
  });

  it('`closePinned`: a panel shown only by its pin can be closed, or not', () => {
    const page = at({ pins: ['donut', 'pareto'], markDonut: ['1'], trend: ['M1/a'] });
    const closable = (rules: PanelSlotRules) => project(rules, opened(rules, graph(instance('pareto')), page), page).open.map(panel => [panel.slot, panel.closable]);
    expect(closable(hwTime)).toEqual([['pareto', true], ['donut', true], ['trend', true]]);
    expect(closable(panelSlots({ ...HW_TIME, closePinned: false }))).toEqual([['pareto', true], ['donut', false], ['trend', true]]);
  });

  it('`closeSource`: the chart a hold names can be closed and hidden, or neither, with the reason', () => {
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]));
    const view = (rules: PanelSlotRules) => project(rules, opened(rules, stored, at()), at()).open.map(({ closable, hideable, reason }) => [closable, hideable, reason]);
    expect(view(hwTime)).toEqual([[true, true, null], [true, true, null]]);
    expect(view(panelSlots({ ...HW_TIME, closeSource: false }))).toEqual([[false, false, 'heldSource'], [true, true, null]]);
  });
});
