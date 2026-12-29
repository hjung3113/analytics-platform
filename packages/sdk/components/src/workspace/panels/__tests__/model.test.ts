import { describe, expect, it } from 'vitest';
import {
  EQUIPMENT_SELECTION_DIMENSION, invalidMenuViewPanels, type AnalysisSelection, type ChartConfig, type MenuViewPanels,
  type PanelInstance, type PanelInstanceInput, type PanelInstanceOutput,
} from '@ap/contracts';
import { apply, panelSlots, settle, unsavedOf, type PanelApplied, type PanelEvent, type PanelNow, type PanelRule, type PanelSlotDeclaration, type PanelSlotRules, type PanelState } from '../model';
import type { CapturedLayout } from '../../layoutHandover';
import { project, settingsOf, type SettingsFacts } from '../projection';

/** A page and a Registry that say nothing of a panel's inputs. */
const UNDECLARED: SettingsFacts = { uses: () => ({}), read: () => null };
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
      address: { item: 'trend' }, clears: ['trendRange'], role: { depth: 4, slot: 'default-trend' },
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
  return written(rules, now, result);
}
function written(rules: PanelSlotRules, now: PanelNow, result: Exclude<PanelApplied, { refused: unknown }>) {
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
const unmarked = (entries: PanelState['entries']) => entries.map(({ unsaved: _unsaved, inView: _inView, ...entry }) => entry);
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
    expect(shape(hwTime, settle(hwTime, opened(hwTime, third, now), deeper), deeper)).toBe('trend F');
  });

  it('a mode change of three stored tables of one mode goes to the second only, both ways', () => {
    const now = at(), names = ['table', 'table-2', 'table-3'];
    const held = graph(...names.map(id => instance(id, 'table', [hold('held-source.motionEquipment', set('1'))])), instance('held-source', 'moduleMotions', [], [EQUIPMENT]));
    const followed = act(hwTime, opened(hwTime, held, now), now, { kind: 'add', panel: 'table', mode: 'follow' });
    expect(shape(hwTime, followed.state, now)).toBe('table H1, table-2 F, table-3 H1');
    const following = act(hwTime, opened(hwTime, graph(...names.map(id => instance(id, 'table'))), now), now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(shape(hwTime, following.state, now)).toBe('table F, table-2 H2, table-3 F');
  });

  it('the pinned table beside a held one is stored too once a hold is taken', () => {
    const now = at({ pins: ['table'] });
    const held = graph(instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), instance('held-source', 'moduleMotions', [], [EQUIPMENT]));
    const before = opened(hwTime, held, now);
    expect(shape(hwTime, before, now)).toBe('table H1, table-2 A');
    const after = act(hwTime, before, now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('2') } });
    expect(shape(hwTime, after.state, after.now)).toBe('table H2, table-2 F');
    expect(after.write).toBeUndefined();
    expect(after.state.entries.filter(({ by }) => by === 'user').map(entry => entry.instance.id)).toEqual(['table', 'table-2', 'held-source']);
  });

  it('a hold taken again as a new panel filters, while a hold changed in place keeps how the panel receives it', () => {
    const now = at(), value = { motionEquipment: set('2') };
    const stored = graph(instance('table', 'table', [{ ...hold('held-source.motionEquipment', set('1')), use: 'highlight' }]), instance('held-source', 'moduleMotions', [], [EQUIPMENT]));
    const uses = (event: PanelEvent) => act(hwTime, opened(hwTime, stored, now), now, event).state.entries[0]!.instance.inputs;
    expect(uses({ kind: 'add', panel: 'table', mode: 'hold', held: value })).toEqual([hold('held-source.motionEquipment', set('2'))]);
    expect(uses({ kind: 'hold', slot: 'table', held: value })).toEqual([{ ...hold('held-source.motionEquipment', set('2')), use: 'highlight' }]);
  });

  it('the menu brings a held table forward and takes no pin on it; of a held and a following one it takes the following one', () => {
    const now = at(), held = instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), source = instance('held-source', 'moduleMotions', [], [EQUIPMENT]);
    const add = (...tables: PanelInstance[]) => act(hwTime, opened(hwTime, graph(...tables, source), now), now, { kind: 'add', panel: 'table', pin: true });
    const alone = add(held);
    expect([alone.write, shape(hwTime, alone.state, now), project(hwTime, alone.state, now).reveal?.panelId]).toEqual([undefined, 'table H1', 'table']);
    const pair = add(held, instance('table-2', 'table'));
    expect([pair.write, project(hwTime, pair.state, pair.now).reveal?.panelId]).toEqual([{ patch: { pins: ['table'] } }, 'saved-instance-table-2']);
  });

  it('a pin on a chart its mark opened makes it the user’s at the same slot, within the limit', () => {
    const rules = panelSlots({ ...HW_TIME, closePinned: false }), now = at({ markDonut: ['1'] });
    const pin: PanelEvent = { kind: 'pin', slot: 'donut' };
    const pinned = act(rules, settle(rules, null, now), now, pin);
    expect(pinned.write).toEqual({ patch: { pins: ['donut'] } });
    expect(saved(rules, pinned.state, pinned.now)).toEqual(graph(instance('donut')));
    expect(project(rules, pinned.state, pinned.now).open.map(({ slot, by, closable, pin: own }) => [slot, by, closable, own])).toEqual([['donut', 'user', true, { pinned: true }]]);
    const full = graph(...Array.from({ length: 24 }, (_, index) => chart(`chart-${index + 1}`)));
    expect(refusal(rules, opened(rules, full, now), now, pin)).toBe('instances');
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

  it.each<[string, Page]>([
    ['no key', {}], ['its item', { trend: ['M1/a'] }], ['its pin', { pins: ['trend'] }],
  ])('deleting one of two stored trends keeps the other open and saved with %s in the address', (_name, page) => {
    const now = at(page), stored = graph(instance('trend-2', 'trend'), instance('trend'));
    const closed = act(hwTime, opened(hwTime, stored, now), now, { kind: 'close', slot: 'saved-instance-trend-2' });
    expect(closed.write).toBeUndefined();
    expect(shape(hwTime, closed.state, closed.now)).toBe('trend F');
    expect(saved(hwTime, closed.state, closed.now)).toEqual(graph(instance('trend')));
    // It is still the user's: it does not leave with the key.
    expect(shape(hwTime, settle(hwTime, closed.state, at()), at())).toBe('trend F');
  });

  it.each<[string, Page]>([
    ['its item', { trendItem: ['A'] }], ['its own item', { hwTrendItem: ['A'] }], ['«off»', { trendItem: ['A'], hwTrendItem: ['off'] }], ['no item', {}],
  ])('the original of a pair is the address’s again when it is alone, with %s: nothing is saved, as in the release', (_name, page) => {
    const now = at(page), closed = act(configuration, opened(configuration, KITS.Configuration.graphs.FH, now), now, { kind: 'close', slot: COPY });
    expect(saved(configuration, closed.state, closed.now)).toBeNull();
    // Not listed any more, so without an item a selection does not bring it back.
    const again = refusal(configuration, closed.state, closed.now, { kind: 'select', panel: ORIGINAL, item: 'B', linked: true });
    expect(again).toBe(project(configuration, closed.state, closed.now).open.some(({ slot }) => slot === ORIGINAL) ? 'accepted' : 'unchanged');
  });

  it('an original that shows without an item stays the user’s when it is alone and no key opens it', () => {
    const rules = panelSlots({ ...CONFIGURATION, panels: { ...CONFIGURATION.panels, [ORIGINAL]: { ...CONFIGURATION.panels[ORIGINAL], address: { item: 'hwTrendItem' } } } });
    const { FH, F } = KITS.Configuration.graphs;
    const close = (page: Page) => {
      const now = at(page), closed = act(rules, opened(rules, FH, now), now, { kind: 'close', slot: COPY });
      return [shape(rules, closed.state, closed.now), saved(rules, closed.state, closed.now)];
    };
    expect(close({})).toEqual([`${ORIGINAL} F`, F]);
    expect(close({ hwTrendItem: ['A'] })).toEqual([`${ORIGINAL} A`, null]);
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
    ['depth held: held tables and pinned charts stay', deeper, 'trend F, table H1, chart-1 F'],
    ['query pinned: only pinned charts stay', other, 'chart-1 F'],
    ['both at once follow the query', at({}, { depth: 4, query: 'q2' }), 'trend F, chart-1 F'],
  ])('HW Time, %s', (_name, now, panels) => {
    // Without an opened view the layout on screen stays through a query change, so what closes leaves it.
    const before = act(hwTime, base(), at(), { kind: 'bound', viewId: null }).state;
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
    for (const [next, drawn] of [[deeper, 'trend F, '], [other, '']] as const) expect(shape(hwTime, settle(hwTime, kept, next), next)).toBe(`${drawn}table H1, pareto F, chart-1 F`);
    // Another Scope still clears it, and with it the rule.
    const scope = at({}, { owner: 'u1:1:FAB' });
    expect(settle(hwTime, kept, scope).kept).toBe(false);
  });

  describe('a made chart a view holds stays until it is closed or the view lets it go (#4733)', () => {
    const now = at({}, { depth: 2 }), VIEW = graph(chart('chart-1'), instance('pareto'));
    const changes = [['a step', { ...now, depth: 3 }], ['another period', { ...now, query: 'q2' }]] as const;
    const ids = (state: PanelState, then: PanelNow) => saved(hwTime, state, then)?.instances.map(({ id }) => id) ?? [];
    const make = (state: PanelState, id: string, pinned = false) => act(hwTime, state, now, { kind: 'chart', instance: chart(id), ...(pinned && { pinned }) }).state;
    const start = settle(hwTime, null, now);

    it.each(changes)('opened from a view, through %s: a save still writes it, and an unpinned list panel goes', (_name, then) => {
      expect(ids(settle(hwTime, opened(hwTime, VIEW, now), then), then)).toEqual(['chart-1']);
    });
    it.each(changes)('added without a pin and saved to a view, through %s', (_name, then) => {
      const added = make(start, 'chart-1');
      expect(ids(settle(hwTime, added, then), then)).toEqual([]);
      const bound = act(hwTime, added, now, { kind: 'bound', viewId: 'A', stored: saved(hwTime, added, now) }).state;
      expect(ids(settle(hwTime, bound, then), then)).toEqual(['chart-1']);
    });
    it('added without a pin while the view was being saved: no view holds it, so a step closes it', () => {
      const first = make(start, 'chart-1'), both = make(first, 'chart-2');
      const bound = act(hwTime, both, now, { kind: 'bound', viewId: 'A', stored: saved(hwTime, first, now), taken: first.entries }).state;
      expect(ids(settle(hwTime, bound, changes[0][1]), changes[0][1])).toEqual(['chart-1']);
    });
    it.each([['made', make(start, 'chart-1')], ['opened', opened(hwTime, VIEW, now)]])('a %s chart closed while the view was being saved: another one under its id is not held, and an edited one still is', (_name, first) => {
      const pressed = make(first, 'chart-2'), bind = (state: PanelState) => act(hwTime, state, now, { kind: 'bound', viewId: 'A', stored: saved(hwTime, pressed, now), taken: pressed.entries }).state;
      const again = make(act(hwTime, pressed, now, { kind: 'close', slot: 'saved-instance-chart-1' }).state, 'chart-1');
      expect(ids(settle(hwTime, bind(again), changes[0][1]), changes[0][1])).toEqual(['chart-2']);
      const edited = act(hwTime, pressed, now, { kind: 'edit', instance: chart('chart-1', { ...CHART, stack: 'stack' }) }).state;
      expect(ids(settle(hwTime, bind(edited), changes[0][1]), changes[0][1])).toEqual(['chart-1', 'chart-2']);
    });
    it('a view that is gone leaves the user\'s own pin to decide', () => {
      const both = make(make(start, 'chart-1'), 'chart-2', true);
      const held = act(hwTime, both, now, { kind: 'bound', viewId: 'A', stored: saved(hwTime, both, now) }).state;
      const gone = act(hwTime, held, now, { kind: 'bound', viewId: null, stored: null }).state;
      expect([ids(gone, now), ids(settle(hwTime, gone, changes[0][1]), changes[0][1])]).toEqual([['chart-1', 'chart-2'], ['chart-2']]);
      // Only the selection went: the view still holds them.
      const cleared = act(hwTime, held, now, { kind: 'bound', viewId: null }).state;
      expect(ids(settle(hwTime, cleared, changes[0][1]), changes[0][1])).toEqual(['chart-1', 'chart-2']);
    });
    it('goes when the user closes it', () => {
      const closed = act(hwTime, opened(hwTime, VIEW, now), now, { kind: 'close', slot: 'saved-instance-chart-1' }).state;
      expect(ids(settle(hwTime, closed, changes[0][1]), changes[0][1])).toEqual([]);
    });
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
      expect(shape(hwTime, state, next)).toBe('trend F, table F, table-held H1');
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
    const stored = saved(hwTime, edited, now);
    const bound = act(hwTime, edited, now, { kind: 'bound', viewId: 'A', stored }).state;
    // Only which view holds the panels, and what it holds of each, changes (#4638).
    expect({ ...bound, entries: unmarked(bound.entries) }).toEqual({ ...edited, viewId: 'A', heldBy: 'A', entries: unmarked(edited.entries) });
    expect(apply(hwTime, bound, now, { kind: 'bound', viewId: 'A', stored })).toEqual({ state: bound });
  });

  describe('`handover` waits for the layout of a new view only while that view is selected (#4680)', () => {
    const now = at();
    const bind = (state: PanelState, viewId: string | null, handover?: CapturedLayout | false) =>
      act(hwTime, state, now, { kind: 'bound', viewId, ...(handover !== undefined && { stored: saved(hwTime, state, now) }), ...(handover && { handover }) }).state;
    const layout = (from: string): CapturedLayout => ({ from, stored: { getItem: () => null, setItem: () => {} } });
    const first = layout('none'), second = layout('A');
    const start = opened(hwTime, null, now);
    const made = bind(bind(start, 'A', first), 'B', second);

    it('is what the last new save captured', () => {
      expect(bind(start, 'A', first).handover).toBe(first);
      expect(made.handover).toBe(second);
    });

    it('stays when the new view is saved over, and through a drill', () => {
      expect(bind(made, 'B', false).handover).toBe(second);
      expect(settle(hwTime, made, at({}, { depth: 2 })).handover).toBe(second);
    });

    it('is taken once, and an answer for an earlier value leaves the later one', () => {
      const take = (handover: CapturedLayout) => act(hwTime, made, now, { kind: 'taken', handover }).state;
      expect(take(first)).toBe(made);
      const taken = take(second);
      expect(taken.handover).toBeUndefined();
      expect(bind(taken, 'B', false).handover).toBeUndefined();
    });

    it.each<[string, () => PanelState]>([
      ['a save over another view', () => bind(made, 'A', false)],
      ['the selection is cleared', () => bind(made, null)],
      ['another view opens', () => act(hwTime, made, now, { kind: 'open', outcome: null, viewId: 'A' }).state],
      ['the new view opens again', () => act(hwTime, made, now, { kind: 'open', outcome: null, viewId: 'B' }).state],
      ['other conditions', () => settle(hwTime, made, at({}, { query: 'q2' }))],
      ['another Scope', () => settle(hwTime, made, at({}, { owner: 'u1:1:MEM2' }))],
    ])('goes when %s', (_name, next) => { expect(next().handover).toBeUndefined(); });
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

  it.each([['a drill', { depth: 2 }], ['a query change', { query: 'q2' }]])('%s closes panels but keeps the mark, with the panels changed or not', (_name, move) => {
    const untouched = opened(hwTime, 'unreadable', at());
    const changed = run(hwTime, untouched, at(), { kind: 'add', panel: 'pareto' }).state;
    expect([untouched, changed].map(state => settle(hwTime, state, at({}, move)).notice)).toEqual(['unreadable', 'replaced']);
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
      const bound = act(configuration, changed.state, now, { kind: 'bound', viewId, ...(viewId !== null && { stored }) }).state;
      expect([changed.state.notice, bound.notice, bound.viewId]).toEqual(['replaced', null, viewId]);
      expect(saved(configuration, bound, now)).toEqual(stored);
      expect(bound.lifetime).toBe(changed.state.lifetime);
      const fresh = opened(configuration, stored, now);
      // Without a view nothing holds the panels, so what the user made stays marked (#4638).
      expect(viewId === null ? unmarked(bound.entries) : bound.entries).toEqual(viewId === null ? unmarked(fresh.entries) : fresh.entries);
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

  it('gives a held panel its values, and lists the panel a step draws once, also after an add', () => {
    const { state, now } = start(KITS.orders, 'H');
    expect(project(orders, state, now).open[0]!.held).toEqual({ store: { dimension: 'storeId', selection: set('1') } });
    const module = at({ trend: ['M1/a'] }, { depth: 4 });
    expect(shape(hwTime, settle(hwTime, null, module), module)).toBe('trend F');
    expect(shape(hwTime, act(hwTime, settle(hwTime, null, module), module, { kind: 'add', panel: 'trend' }).state, module)).toBe('trend F');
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
    // The page keeps one value and one publisher of a key, whichever way round the two inputs are written.
    const store = { dimension: 'storeId', shape: 'set' } as const, named = { inputs: { store: { ...store, from: 'bars' } } }, plain = { inputs: { store } };
    const read = (left: PanelRule, right: PanelRule) => () => panelSlots({ source: { panel: 'sales', reserved: 'held-source' }, keep: { query: 'all' }, panels: { sales: {}, bars: {}, left, right } });
    expect(read(named, plain)).toThrow('"store" is read from two panels');
    expect(read(plain, named)).toThrow('"store" is read from two panels');
    expect(read(plain, { inputs: { store: { ...store, from: 'sales' } } })).not.toThrow();
    expect(read(named, { inputs: { store: { ...store, none: 'page' } } })).not.toThrow();
  });
});

describe('G1–G5: stored shapes of HW Time', () => {
  const MODULE = at({}, { depth: 4 }).depth;
  const followsMade = (from: string) => instance('table', 'table', [follow(`${from}.motionEquipment`)]);

  it('G1: a chart that leaves the list but stays by its pin keeps a hold on it readable after a drill', () => {
    const now = at({ pins: ['moduleMotions'] });
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]));
    const deeper = { ...now, depth: MODULE };
    const drilled = settle(hwTime, opened(hwTime, stored, now), deeper);
    expect(shape(hwTime, drilled, deeper)).toBe('trend F, table H1, moduleMotions A');
    expect(project(hwTime, drilled, deeper).open.map(({ problem }) => problem)).toEqual([null, null, null]);
    expect(saved(hwTime, drilled, deeper)).toEqual(graph(instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
  });

  it.each([['a drill', { depth: MODULE }, 'trend F, '], ['a query change', { query: 'q2' }, '']])('of two charts, %s keeps the one that carries the pin', (_name, change, drawn) => {
    const now = at({ pins: ['moduleMotions'] }), next = { ...now, ...change };
    const stored = graph(instance('moduleMotions-2', 'moduleMotions'), instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]));
    const state = opened(hwTime, stored, now);
    expect(project(hwTime, state, now).open.filter(({ pin }) => pin?.pinned).map(({ slot }) => slot)).toEqual(['moduleMotions']);
    const kept = settle(hwTime, state, next);
    expect(shape(hwTime, kept, next)).toBe(`${drawn}moduleMotions A`);
    expect(saved(hwTime, kept, next)).toBeNull();
  });

  it('a chart that declares no input is never connected to the reserved record', () => {
    const now = at(), { H } = KITS['HW Time'].graphs;
    const added = act(hwTime, opened(hwTime, H, now), now, { kind: 'add', panel: 'moduleMotions', mode: 'follow' });
    expect(saved(hwTime, added.state, now)?.instances.find(({ id }) => id === 'moduleMotions')).toEqual(instance('moduleMotions'));
    const held = { motionEquipment: set('2') };
    expect(refusal(hwTime, opened(hwTime, H, now), now, { kind: 'add', panel: 'moduleMotions', mode: 'hold', held })).toBe('value');
    expect(refusal(hwTime, added.state, now, { kind: 'hold', slot: 'moduleMotions', held })).toBe('value');
  });

  it('G2: at the step that draws a panel itself, its keys open no second one behind it', () => {
    const now = at({ trend: ['M1/a'], pins: ['trend'] }, { depth: MODULE });
    expect(settle(hwTime, null, now).entries).toEqual([]);
    const above = { ...now, depth: 3 };
    const arrived = settle(hwTime, null, above);
    expect(shape(hwTime, arrived, above)).toBe('trend A');
    expect(settle(hwTime, arrived, now).entries).toEqual([]);
  });

  it('G3: pinning and unpinning the panel a step draws changes only the pin', () => {
    const now = at({ pins: ['donut'] }, { depth: MODULE });
    const pinned = act(hwTime, settle(hwTime, null, now), now, { kind: 'pin', slot: 'default-trend' });
    expect(pinned.write).toEqual({ patch: { pins: ['donut', 'trend'] } });
    const unpinned = act(hwTime, pinned.state, pinned.now, { kind: 'unpin', slot: 'default-trend' });
    expect(unpinned.write).toEqual({ patch: { pins: ['donut'] } });
    expect(saved(hwTime, unpinned.state, unpinned.now)).toBeNull();
  });

  it('G4: a chart that cannot draw is not the one a new table follows', () => {
    const now = at({ pins: ['moduleMotions'] }, { status: { moduleMotions: 'denied' } });
    const added = act(hwTime, settle(hwTime, null, now), now, { kind: 'add', panel: 'table' });
    expect(saved(hwTime, added.state, now)).toEqual(graph(followsMade('held-source'), instance('held-source', 'moduleMotions', [], [EQUIPMENT])));
  });

  it('G5: a gesture writes known pins only, and a tolerated pin is never one to remove', () => {
    const rules = panelSlots({ ...HW_TIME, toleratedPins: ['later'] });
    const now = at({ pins: ['later', 'donut', 'table'] });
    const state = settle(rules, null, now);
    const pins = (event: PanelEvent) => act(rules, state, now, event).write?.patch.pins;
    expect(pins({ kind: 'close', slot: 'donut' })).toEqual(['table']);
    expect(pins({ kind: 'unpin', slot: 'donut' })).toEqual(['table']);
    expect(pins({ kind: 'add', panel: 'pareto', pin: true })).toEqual(['donut', 'table', 'pareto']);
    expect(pins({ kind: 'hold', slot: 'table', held: { motionEquipment: set('2') } })).toEqual(['donut']);
    // A gesture that moves no pin leaves the key alone.
    expect(pins({ kind: 'add', panel: 'pareto' })).toBeUndefined();
    const listed = opened(rules, graph(instance('later')), now);
    expect(project(rules, listed, now).pins).toEqual({ missing: [], write: null });
  });
});

describe('what a menu that draws its own role panels reads from the model', () => {
  const role = panelSlots({ ...HW_TIME, panels: { ...HW_TIME.panels, trend: { ...HW_TIME.panels.trend, role: { depth: 4, slot: 'default-trend' } }, table: { ...HW_TIME.panels.table, forward: true } } });
  const module = (page: Page = {}) => at(page, { depth: 4 });
  const TABLE_HOLD = instance('table', 'table', [hold('held-source.motionEquipment', set('1'))]), RECORD = instance('held-source', 'moduleMotions', [], [EQUIPMENT]);

  it('role `slot`: listed first at its step under that slot, with its pin and nothing to close', () => {
    const now = module({ trend: ['M1/a'], pins: ['trend'] });
    const open = project(role, opened(role, graph(instance('trend')), now), now).open;
    expect(open.map(({ slot, panel, by, item, pin, closable }) => ({ slot, panel, by, item, pin, closable })))
      .toEqual([{ slot: 'default-trend', panel: 'trend', by: 'role', item: 'M1/a', pin: { pinned: true }, closable: false }]);
    expect(refusal(role, settle(role, null, now), now, { kind: 'close', slot: 'default-trend' })).toBe('unchanged');
  });

  it('Q4: a trend listed at the step that draws it stays in the graph, and is the open one a step up', () => {
    const now = module(), state = opened(role, graph(instance('trend')), now);
    expect(saved(role, state, now)).toEqual(graph(instance('trend')));
    expect(shape(role, settle(role, state, at()), at())).toBe('');
    const held = opened(role, graph(instance('trend')), at());
    expect(shape(role, held, at())).toBe('trend F');
  });

  it('Q3: one listed trend answers the item under any id', () => {
    const now = at({ trend: ['M1/a'] });
    expect(shape(role, opened(role, graph(instance('trend-2', 'trend')), now), now)).toBe('trend-2 F');
  });

  it('`away`: kept in the graph and named apart, never the panel that publishes', () => {
    const now = at({}, { away: ['moduleMotions'] });
    const state = opened(role, graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('pareto')), now);
    const view = project(role, state, now);
    expect([view.open.map(({ slot }) => slot), view.away, view.selection.slot]).toEqual([['pareto'], ['moduleMotions'], null]);
    expect(view.graph?.instances.map(({ id }) => id)).toEqual(['moduleMotions', 'pareto']);
    expect(project(role, state, at()).selection.slot).toBe('moduleMotions');
  });

  it('`away` at the depth that draws the panel: not drawn, and its slot keeps its place', () => {
    const now = module(), away = { ...now, away: ['trend'] };
    const view = (at: PanelNow) => { const { open, away: kept } = project(role, settle(role, null, at), at); return [open.map(({ slot }) => slot), kept]; };
    expect(view(now)).toEqual([['default-trend'], []]);
    expect(view(away)).toEqual([[], ['default-trend']]);
    // Where the panel is the source, it publishes from the slot its depth draws, added by the user or not.
    const own = panelSlots({ source: { panel: 'bars', reserved: 'held-source' }, keep: { query: 'all' }, panels: { bars: { role: { depth: 4, slot: 'chart' } } } });
    const slot = (graph: MenuViewPanels | null, at: PanelNow) => project(own, opened(own, graph, at), at).selection.slot;
    expect([slot(null, now), slot(graph(instance('bars')), now), slot(graph(instance('bars')), at())]).toEqual(['chart', 'chart', 'bars']);
    expect(slot(null, { ...now, away: ['bars'] })).toBeNull();
  });

  describe('`closeSource: false`: which chart a hold keeps, by how the hold came about and what followed', () => {
    const rules = panelSlots({ ...HW_TIME, closeSource: false });
    const CHART = instance('moduleMotions'), SECOND = instance('motions-b', 'moduleMotions'), TABLE = instance('table');
    const held = (n: string) => ({ motionEquipment: set(n) }), from = (id: string) => hold(`${id}.motionEquipment`, set('1'));
    const add: PanelEvent = { kind: 'add', panel: 'table', mode: 'hold', held: held('1') };
    const holdIt = (n = '1', slot = 'table'): PanelEvent => ({ kind: 'hold', slot, held: held(n) });
    const edit = (inputs: PanelInstanceInput[], id = 'table'): PanelEvent => ({ kind: 'edit', instance: instance(id, 'table', inputs), connections: true });
    const map = (inputs: PanelInstanceInput[]): PanelEvent => ({ kind: 'edit', instance: instance('table', 'table', inputs) });
    const save: PanelEvent = { kind: 'bound', viewId: 'B' }, letGo: PanelEvent = { kind: 'follow', slot: 'table' };
    const FOLLOWS = graph(CHART, instance('table', 'table', [follow('held-source.motionEquipment')]), RECORD);
    const STORED = graph(CHART, TABLE_HOLD, RECORD), up = { depth: 2 }, both = ['moduleMotions', 'saved-instance-motions-b'];
    const unreadable: PanelEvent[] = [{ kind: 'add', panel: 'moduleMotions' }, { kind: 'add', panel: 'table' }];

    it.each<[name: string, outcome: MenuViewPanels | 'unreadable', steps: (PanelEvent | Partial<PanelNow>)[], kept: string[]]>([
      ['a following table', graph(CHART, TABLE), [], []],
      ['held by its action or a drop', graph(CHART, TABLE), [holdIt()], ['moduleMotions']],
      ['held by «새 패널»', graph(CHART), [add], ['moduleMotions']],
      ['held beside a following one by «새 패널»', graph(CHART, TABLE), [add], ['moduleMotions']],
      ['held in the settings, naming the chart', graph(CHART, TABLE), [edit([from('moduleMotions')])], ['moduleMotions']],
      ['held in the settings, naming the reserved source', FOLLOWS, [edit([from('held-source')])], ['moduleMotions']],
      ['held in the settings, then only how it receives changes', FOLLOWS, [edit([from('held-source')]), edit([{ ...from('held-source'), use: 'highlight' }])], ['moduleMotions']],
      ['held, then an edit that is no connection', graph(CHART, TABLE), [holdIt(), map([from('held-source')])], ['moduleMotions']],
      ['held with no chart open, which opens later', graph(TABLE), [holdIt(), { kind: 'add', panel: 'moduleMotions' }], []],
      ['held by its action with two charts open', graph(CHART, SECOND, TABLE), [holdIt()], []],
      // No build writes a chart with this output, so only the values matter here: they stay in the table.
      ['held in the settings, naming the reserved source, with two charts open and the first one stale',
        graph(instance('moduleMotions', 'moduleMotions', [], [{ ...EQUIPMENT, dimension: 'module' }]), SECOND, instance('table', 'table', [follow('held-source.motionEquipment')]), RECORD), [edit([from('held-source')])], []],
      ['held in the settings naming one of two charts', graph(CHART, SECOND, TABLE), [edit([from('motions-b')])], both.slice(1)],
      ['opened, the stored input names the chart', graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [from('moduleMotions')])), [], ['moduleMotions']],
      ['opened, the stored input names the reserved source', STORED, [], []],
      ['opened, then how it receives changes', STORED, [edit([{ ...from('held-source'), use: 'highlight' }])], []],
      ['opened, then held again with the same value', STORED, [holdIt()], ['moduleMotions']],
      ['opened, then held again with another value', STORED, [holdIt('2')], ['moduleMotions']],
      ['a save of the view', graph(CHART, TABLE), [holdIt(), save], ['moduleMotions']],
      ['a save that replaces an unreadable view, held by the action', 'unreadable', [...unreadable, holdIt(), save], ['moduleMotions']],
      ['a save that replaces an unreadable view, held by «새 패널»', 'unreadable', [unreadable[0]!, add, save], ['moduleMotions']],
      ['a save that replaces an unreadable view, following', 'unreadable', [...unreadable, save], []],
      ['a save that replaces an unreadable view, then follow', 'unreadable', [...unreadable, holdIt(), save, letGo], []],
      ['the view opened again after the save', graph(CHART, TABLE), [holdIt(), save, { kind: 'open', outcome: STORED, viewId: 'B' }], []],
      ['follow', graph(CHART, TABLE), [holdIt(), letGo], []],
      ['follow in the settings', graph(CHART, TABLE), [holdIt(), edit([follow('held-source.motionEquipment')])], []],
      ['follow, then hold again', graph(CHART, TABLE), [holdIt(), letGo, holdIt()], ['moduleMotions']],
      ['follow and hold again in the settings', FOLLOWS, [edit([from('held-source')]), edit([follow('held-source.motionEquipment')]), edit([from('held-source')])], ['moduleMotions']],
      ['the held table is deleted', graph(CHART, TABLE), [holdIt(), { kind: 'close', slot: 'table' }], []],
      ['two held tables, one follows', graph(CHART, TABLE, instance('table-2', 'table')), [holdIt(), holdIt('2', 'saved-instance-table-2'), letGo], ['moduleMotions']],
      ['the chart is pinned and unpinned', graph(CHART, TABLE), [holdIt(), { kind: 'pin', slot: 'moduleMotions' }, { kind: 'unpin', slot: 'moduleMotions' }], ['moduleMotions']],
      ['another chart is added and deleted', graph(CHART, TABLE), [holdIt(), { kind: 'add', panel: 'pareto' }, { kind: 'close', slot: 'pareto' }], ['moduleMotions']],
      ['a drill closes the chart, which is added again', graph(CHART, TABLE), [holdIt(), up, { kind: 'add', panel: 'moduleMotions' }], []],
      ['a drill keeps the chart by its pin', graph(CHART, TABLE), [holdIt(), { kind: 'pin', slot: 'moduleMotions' }, up], []],
      ['a drill after an edited connection', FOLLOWS, [edit([from('held-source')]), up], ['moduleMotions']],
      ['a query change after an edited connection', FOLLOWS, [edit([from('held-source')]), { query: 'q2' }], ['moduleMotions']],
      ['a query change', graph(CHART, TABLE), [holdIt(), { query: 'q2' }, { kind: 'add', panel: 'moduleMotions' }], []],
      ['another owner', graph(CHART, TABLE), [holdIt(), { owner: 'u2:1:MEM' }, { kind: 'add', panel: 'moduleMotions' }], []],
    ])('%s', (_name, outcome, steps, kept) => {
      let now = at(), state = opened(rules, outcome, now);
      for (const step of steps) {
        if ('kind' in step) ({ state, now } = act(rules, state, now, step));
        else { now = { ...now, ...step }; state = settle(rules, state, now); }
      }
      const charts = project(rules, state, now).open.filter(({ panel }) => panel === 'moduleMotions');
      expect(charts.filter(({ reason }) => reason === 'heldSource').map(({ slot }) => slot)).toEqual(kept);
      for (const { hideable, reason } of charts) expect(hideable).toBe(reason === null);
      // Session knowledge only: a save never names the slot.
      expect(saved(rules, state, now)?.instances.every(stored => !('from' in stored)) ?? true).toBe(true);
    });

    it('with an input of its own publisher each, a hold keeps the chart of the input it holds', () => {
      const pair = panelSlots({ ...ORDERS, closeSource: false, panels: { ...ORDERS.panels, storeBars: {}, dayTrend: {} } });
      const now = at(), base = opened(pair, graph(instance('storeBars'), instance('dayTrend'), instance('orderTable')), now);
      const kept = (state: PanelState) => project(pair, state, now).open.filter(({ reason }) => reason).map(({ slot }) => slot);
      const day = act(pair, base, now, { kind: 'hold', slot: 'orderTable', held: { day: range('2026-11-01', '2026-11-02') } }).state;
      expect(kept(day)).toEqual(['dayTrend']);
      expect(kept(act(pair, day, now, { kind: 'hold', slot: 'orderTable', held: { store: set('1') } }).state)).toEqual(['storeBars', 'dayTrend']);
    });
  });

  it('`reads`: nothing for «Ignore», the live panel for a follow of the reserved record, the declaration for a new one', () => {
    const now = at({ pins: ['moduleMotions'] });
    const reads = (rules: PanelSlotRules, state: PanelState) => project(rules, state, now).open.find(({ slot }) => slot === 'table')?.reads;
    expect(reads(role, opened(role, graph(instance('table', 'table', [follow('held-source.motionEquipment')]), RECORD), now)))
      .toEqual([follow('moduleMotions.motionEquipment')]);
    expect(reads(role, opened(role, graph(instance('table')), now))).toEqual([]);
    expect(reads(role, settle(role, null, at({ pins: ['table'] })))).toBeUndefined();
  });

  it('selection: a chart saved with a stale output still publishes, under an id no stored panel names', () => {
    const now = at(), stale = instance('moduleMotions', 'moduleMotions', [], [{ ...EQUIPMENT, dimension: 'module' }]);
    const { selection } = project(role, opened(role, graph(stale), now), now);
    expect(selection.publishers.get('motionEquipment')).toBe('moduleMotions-2');
    expect(selection.instances).toContainEqual(stale);
    expect(selection.slot).toBe('moduleMotions');
  });

  it('settings: a panel its address opened, the source a new connection names, and what the rules do not keep', () => {
    const now = at({ pins: ['table'] }), state = settle(role, null, now);
    const settings = (at: PanelNow, slot: string) => settingsOf(role, state, at, slot, UNDECLARED);
    expect(settings(now, 'table')).toMatchObject({ panel: { id: 'table' }, connections: [{ key: 'motionEquipment', use: 'ignore', to: { filter: { ...follow('held-source.motionEquipment'), use: 'filter' } } }] });
    // The address opened it, so it has no connection of its own to edit yet.
    expect(settings(now, 'table')?.panel.inputs).toEqual([]);
    expect(settings(module(), 'table')?.connections[0]?.to.filter).toEqual({ ...follow('current.motionEquipment'), use: 'filter' });
    expect(settings(module(), 'current')).toEqual({ panel: instance('current', 'moduleMotions'), connections: [] });
    expect(settings(now, 'tree')).toBeNull();
    expect(saved(role, state, now)).toBeNull();
  });

  it('an output no input declares is kept for no one when its chart closes', () => {
    const other: PanelInstanceOutput = { key: 'other', dimension: 'module', shape: 'set' }, now = at();
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [other]), instance('table', 'table', [hold('moduleMotions.other', set('1'))]));
    const closed = act(role, opened(role, stored, now), now, { kind: 'close', slot: 'moduleMotions' });
    expect(saved(role, closed.state, now)).toEqual(graph(instance('table')));
  });

  it('a query change with a view leaves that view’s layout, so nothing is taken out of it; without one it is', () => {
    const next = at({}, { query: 'q2' });
    const withView = settle(role, opened(role, graph(TABLE_HOLD, RECORD), at()), next);
    expect([withView.viewId, withView.dropped.ids]).toEqual([null, []]);
    const loose = settle(role, run(role, settle(role, null, at()), at(), { kind: 'add', panel: 'pareto' }).state, next);
    expect(loose.dropped.ids).toEqual(['pareto']);
    const drilled = settle(role, opened(role, graph(instance('pareto')), at()), module());
    expect([drilled.viewId, drilled.dropped.ids]).toEqual(['A', ['pareto']]);
    // What a drill closed was a place in that view's layout too.
    expect(settle(role, drilled, { ...module(), query: 'q2' }).dropped.ids).toEqual([]);
  });

  it('a closed panel waits to leave the layout until it is open again, and one the address opened keeps its place', () => {
    const now = at({ trend: ['M1/a'] }), added = run(role, settle(role, null, now), now, { kind: 'add', panel: 'pareto' }).state;
    const drilled = settle(role, added, module({ trend: ['M1/a'] }));
    expect(drilled.dropped).toEqual({ ids: ['pareto'], seq: 1 });
    const again = act(role, drilled, module(), { kind: 'add', panel: 'pareto' }).state;
    expect(settle(role, again, module()).dropped).toEqual({ ids: [], seq: 1 });
    // A second drill, with no workspace mounted in between, adds to what waits.
    const other = act(role, drilled, module(), { kind: 'add', panel: 'donut' }).state;
    expect(settle(role, other, at()).dropped).toEqual({ ids: ['pareto', 'donut'], seq: 2 });
  });

  it('a pin belongs to the panel under the declared key when that one takes it, else to the first that does', () => {
    const now = at({ pins: ['table'] });
    const pins = (...instances: PanelInstance[]) => project(role, opened(role, graph(...instances), now), now).open.map(({ slot, pin }) => [slot, pin]);
    expect(pins(instance('table~1', 'table'), instance('table'))).toEqual([['saved-instance-table_007e1', null], ['table', { pinned: true }]]);
    expect(pins(instance('table~1', 'table'), { ...TABLE_HOLD, id: 'table' }, RECORD)).toEqual([['saved-instance-table_007e1', { pinned: true }], ['table', null]]);
  });

  it('a stored panel under the id of the publishing role is never given its output', () => {
    const stored = graph(instance('current', 'donut'), instance('pareto')), now = module();
    const added = act(role, opened(role, stored, now), now, { kind: 'add', panel: 'table' });
    expect(saved(role, added.state, now)).toEqual(graph(instance('current', 'donut'), instance('pareto'),
      instance('table', 'table', [follow('current-2.motionEquipment')]), instance('current-2', 'moduleMotions', [], [EQUIPMENT])));
    const { selection, open } = project(role, added.state, now);
    expect([selection.publishers.get('motionEquipment'), selection.slot]).toEqual(['current-2', 'current']);
    expect(open.map(({ slot }) => slot)).toEqual(['default-trend', 'saved-instance-current', 'pareto', 'table']);
  });

  it('`forward` and `show`: focus and maximize go with the request, and a shown slot waits for the pair before it', () => {
    const now = at(), first = act(role, settle(role, null, now), now, { kind: 'add', panel: 'table' });
    const pair = act(role, first.state, now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('1') } });
    const reveal = (state: PanelState) => project(role, state, now).reveal;
    expect(reveal(pair.state)).toMatchObject({ panelId: 'saved-instance-table-held', restoreHidden: true, focus: true, exitMaximize: true });
    const shown = act(role, pair.state, now, { kind: 'show', slot: 'tree', options: { focus: true } });
    expect(reveal(shown.state)).toEqual(reveal(pair.state));
    const second = act(role, shown.state, now, { kind: 'revealed' });
    expect(reveal(second.state)?.panelId).toBe('table');
    expect(reveal(act(role, second.state, now, { kind: 'revealed' }).state)).toEqual({ panelId: 'tree', seq: reveal(second.state)!.seq + 1, focus: true });
    // A drill ends what was still waiting.
    expect(reveal(settle(role, shown.state, module()))).toBeNull();
  });
});

describe('every event changes only what its row names', () => {
  const rules = panelSlots({ ...HW_TIME, closeSource: false });
  type Step = PanelEvent | Partial<PanelNow>;
  type Current = Pick<ReturnType<typeof act>, 'state' | 'now'>;
  const play = (current: Current, ...steps: Step[]) => steps.reduce<Current>(({ state, now }, step) => {
    if ('kind' in step) return act(rules, state, now, step);
    const next = { ...now, ...step };
    return { state: settle(rules, state, next), now: next };
  }, current);
  /** What a user can tell of each open panel, and the state's own facts. */
  const facts = ({ state, now }: Current): Record<string, unknown> => ({
    ...Object.fromEntries(project(rules, state, now).open.map(({ instance: { id, inputs }, by, mode, reads, reason }) => {
      const held = inputs.flatMap(input => input.mode === 'hold' && input.value.shape === 'set' ? input.value.values : []);
      const reading = mode === 'hold' ? `holds ${held.join()}` : reads ? `reads ${reads.length}` : 'follows';
      const kept = state.entries.some(entry => entry.instance.id === id && entry.pinned);
      return [id, [by, reading, reason === 'heldSource' && 'locked', kept && 'made pinned'].filter(Boolean).join(' ')];
    })),
    page: now.page, kept: state.kept, notice: state.notice, viewId: state.viewId,
  });

  const page = { trend: ['M1/a'], pins: ['donut'] };
  const held = (value: string) => ({ motionEquipment: set(value) });
  // Every fact only the session knows at once: a source that is locked, a made chart that is pinned, a table that follows, and two panels of the address.
  const SESSION: Step[] = [
    { kind: 'add', panel: 'moduleMotions' }, { kind: 'chart', instance: chart('chart-1'), pinned: true },
    { kind: 'add', panel: 'table', mode: 'hold', held: held('1') }, { kind: 'add', panel: 'table', mode: 'follow' },
  ];
  const START = {
    trend: 'address follows', donut: 'address follows', moduleMotions: 'user follows locked', 'chart-1': 'user follows made pinned',
    table: 'user holds 1', 'table-2': 'user follows', page, kept: false, viewId: 'A',
  };
  const session = (outcome: 'unreadable' | null) => play({ state: opened(rules, outcome, at(page)), now: at(page) }, ...SESSION);
  const [SECOND, UNLOCKED] = ['saved-instance-table-2', { moduleMotions: 'user follows' }];
  const save: PanelEvent = { kind: 'bound', viewId: 'A' };

  // The changes are the whole change: a fact that is not named must be as it was. A new kind of event needs a row to pass the typecheck.
  type EventRow = readonly [name: string, step: Step | readonly Step[], changes: Record<string, unknown>];
  const ROWS = {
    add: [
      ['another panel', { kind: 'add', panel: 'pareto' }, { pareto: 'user follows' }],
      ['a hold beside a held and a following table', { kind: 'add', panel: 'table', mode: 'hold', held: held('2') }, { table: 'user holds 2' }],
    ],
    chart: [['a second made chart', { kind: 'chart', instance: chart('chart-2') }, { 'chart-2': 'user follows' }]],
    hold: [
      ['the held table, with another value', { kind: 'hold', slot: 'table', held: held('2') }, { table: 'user holds 2' }],
      ['the following table', { kind: 'hold', slot: SECOND, held: held('2') }, { 'table-2': 'user holds 2' }],
    ],
    narrow: [['one of the two values of the held table', [{ kind: 'hold', slot: 'table', held: { motionEquipment: set('2', '1') } }, { kind: 'narrow', slot: 'table', held: held('1') }], {}]],
    follow: [['the held table', { kind: 'follow', slot: 'table' }, { table: 'user reads 1', ...UNLOCKED }]],
    edit: [
      ['the shape of the made chart', { kind: 'edit', instance: chart('chart-1', { ...CHART, stack: 'stack' }) }, {}],
      ['the following table ignores the selection', { kind: 'edit', instance: instance('table-2', 'table'), connections: true }, { 'table-2': 'user reads 0', kept: true }],
    ],
    close: [
      ['the held table', { kind: 'close', slot: 'table' }, { table: undefined, ...UNLOCKED }],
      ['the following table', { kind: 'close', slot: SECOND }, { 'table-2': undefined }],
      ['the made chart', { kind: 'close', slot: 'saved-instance-chart-1' }, { 'chart-1': undefined }],
      ['the trend of the address', { kind: 'close', slot: 'trend' }, { trend: undefined, page: { pins: ['donut'] } }],
    ],
    pin: [['the following table', { kind: 'pin', slot: SECOND }, { page: { ...page, pins: ['donut', 'table'] } }]],
    unpin: [['the panel only its pin opened', { kind: 'unpin', slot: 'donut' }, { donut: 'user follows', page: { trend: ['M1/a'] } }]],
    retain: [['the trend of the address', { kind: 'retain', slot: 'trend' }, { trend: 'user follows' }]],
    openItem: [['another trend', { kind: 'openItem', panel: 'trend', item: 'M1/b' }, { page: { ...page, trend: ['M1/b'] } }]],
    select: [['another trend', { kind: 'select', panel: 'trend', item: 'M1/b', linked: true }, { page: { ...page, trend: ['M1/b'] } }]],
    show: [['the made chart', { kind: 'show', slot: 'saved-instance-chart-1' }, {}]],
    revealed: [['what came forward', { kind: 'revealed' }, {}]],
    taken: [['no layout waits', { kind: 'taken', handover: { from: 'none', stored: { getItem: () => null, setItem: () => {} } } }, {}]],
    bound: [
      ['a save', save, { notice: null }],
      ['a Save As', { kind: 'bound', viewId: 'B' }, { notice: null, viewId: 'B' }],
      ['the view is let go', { kind: 'bound', viewId: null }, { notice: null, viewId: null }],
    ],
    open: [['another view', { kind: 'open', outcome: graph(instance('pareto')), viewId: 'B' },
      { moduleMotions: undefined, 'chart-1': undefined, table: undefined, 'table-2': undefined, pareto: 'user follows', notice: null, viewId: 'B' }]],
    drill: [['one step up', { depth: 2 }, { moduleMotions: undefined, 'table-2': undefined }]],
    query: [['other conditions', { query: 'q2' }, { moduleMotions: undefined, table: undefined, 'table-2': undefined, viewId: null }]],
    owner: [['another Scope', { owner: 'u1:1:FAB' },
      { moduleMotions: undefined, 'chart-1': undefined, table: undefined, 'table-2': undefined, notice: null, viewId: null }]],
  } satisfies Record<PanelEvent['kind'] | 'drill' | 'query' | 'owner', readonly EventRow[]>;

  describe.each([['an unreadable', 'unreadable', 'replaced'], ['a readable', null, null]] as const)('from %s view', (_view, outcome, notice) => {
    it('starts with every fact in place', () => { expect(facts(session(outcome))).toEqual({ ...START, notice }); });

    it.each(Object.entries(ROWS).flatMap(([kind, list]) => (list as readonly EventRow[]).map(([name, step, changes]) => ({ kind, name, step, changes }))))('$kind: $name', ({ step, changes }) => {
      expect(facts(play(session(outcome), ...[step].flat()))).toEqual({ ...START, notice, ...changes });
    });

    // A lost fact may show only one gesture later.
    it('a save, then the chart a table follows is deleted: as without the save', () => {
      const deleted: PanelEvent = { kind: 'close', slot: 'moduleMotions' };
      expect(facts(play(session(outcome), save, deleted))).toEqual({ ...facts(play(session(outcome), deleted)), notice: null });
    });
  });
});

describe('narrowing a hold', () => {
  const role = panelSlots(HW_TIME);
  const now = at();
  const start = act(role, settle(role, null, now), now, { kind: 'add', panel: 'table', mode: 'hold', held: { motionEquipment: set('1', '2') } });
  it.each([
    ['a value it does not hold', set('1', '3')], ['no value', set()], ['the same values', set('1', '2')], ['more', set('1', '2', '3')],
  ])('refuses %s', (_name, value) => {
    expect(apply(role, start.state, now, { kind: 'narrow', slot: project(role, start.state, now).open.find(({ mode }) => mode === 'hold')!.slot, held: { motionEquipment: value } })).toEqual({ refused: 'unchanged' });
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
    // The item opens the trend as well, so it is not there only by its pin.
    const both = at({ pins: ['trend'], trend: ['M1/a'] }), rules = panelSlots({ ...HW_TIME, closePinned: false });
    const state = settle(rules, null, both);
    expect(project(rules, state, both).open.map(panel => [panel.slot, panel.closable])).toEqual([['trend', true]]);
    expect(act(rules, state, both, { kind: 'close', slot: 'trend' })).toMatchObject({ state: { entries: [] }, now: { page: {} } });
  });

  it('`closeSource`: the chart a hold names can be closed and hidden, or neither, with the reason', () => {
    const stored = graph(instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('table', 'table', [hold('moduleMotions.motionEquipment', set('1'))]));
    const view = (rules: PanelSlotRules) => project(rules, opened(rules, stored, at()), at()).open.map(({ closable, hideable, reason }) => [closable, hideable, reason]);
    expect(view(hwTime)).toEqual([[true, true, null], [true, true, null]]);
    expect(view(panelSlots({ ...HW_TIME, closeSource: false }))).toEqual([[false, false, 'heldSource'], [true, true, null]]);
  });
});

describe('names a save writes (#4493)', () => {
  /** mulberry32: the same seed gives the same gestures. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  type Setup = { rules: PanelSlotRules; start: PanelNow; depths: readonly number[]; items: readonly string[]; held: (n: 1 | 2) => Record<string, AnalysisSelection>; marks: (slot: string) => Page };
  const mark = (...parts: string[]) => JSON.stringify([JSON.stringify(parts)]);
  const SETUPS = {
    'HW Time': { rules: hwTime, start: at({}, { depth: 4 }), depths: [2, 3, 4], items: ['trend'], held: KITS['HW Time'].held,
      marks: (slot: string): Page => slot === 'donut' ? { markDonut: ['1'] } : { markFrame: [slot.includes('trend') ? mark('trend', slot) : mark(slot)] } },
    Configuration: { rules: configuration, start: at(), depths: [3], items: ['trendItem', 'hwTrendItem'], held: KITS.Configuration.held, marks: (): Page => ({}) },
  } satisfies Record<string, Setup>;

  /** One sequence from an empty screen: every gesture a menu offers, address moves, drills, query changes, saves and opens of its own saves. */
  function* sequence({ rules, start, depths, items, held, marks }: Setup, seed: number, length: number): Generator<{ log: readonly string[]; graph: MenuViewPanels; seen: ReadonlySet<string>; drawn: readonly string[] }> {
    const next = random(seed), pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    const log: string[] = [], history: PanelNow[] = [], seen = new Set<string>();
    let now = start, state = settle(rules, null, now), stored: { graph: MenuViewPanels | null; now: PanelNow } | null = null;
    const move = (to: PanelNow) => { history.push(now); now = to; state = settle(rules, state, now); };
    const gesture = (event: PanelEvent) => {
      const result = apply(rules, state, now, event);
      if ('refused' in result) return;
      ({ state, now } = written(rules, now, result));
      seen.add(event.kind);
    };
    const connect = (slot: string): PanelEvent | null => {
      const settings = settingsOf(rules, state, now, slot, UNDECLARED), to = settings?.connections[0]?.to, from = to?.filter?.from;
      if (!settings || !from || !Object.keys(rules.panels.find(({ source }) => settings.panel.source.kind === 'declared' && source === settings.panel.source.panel)?.inputs ?? {}).length) return null;
      // An input that reads the page by itself follows by having no connection.
      const input = pick([null, to?.follow === null ? null : follow(from), hold(from, Object.values(held(pick([1, 2])))[0]!)]);
      return { kind: 'edit', instance: { ...settings.panel, inputs: input ? [input] : [] }, connections: true };
    };
    let view = project(rules, state, now);
    for (let step = 0; step < length; step += 1) {
      const slots = view.open.map(({ slot }) => slot);
      const panel = pick(rules.panels).key, slot = slots.length ? pick(slots) : 'none', other = pick(['1', '2'] as const);
      const name = pick(['add', 'add', 'add', 'follow new', 'hold new', 'hold', 'follow', 'close', 'pin', 'unpin', 'retain', 'settings', 'chart', 'mark', 'item', 'openItem', 'select', 'drill', 'drill', 'query', 'back', 'back', 'save', 'save', 'open', 'open']);
      log.push(`${name} ${slot}/${panel}`);
      switch (name) {
        case 'add': gesture({ kind: 'add', panel, pin: next() < 0.3 }); break;
        case 'follow new': gesture({ kind: 'add', panel, mode: 'follow' }); break;
        case 'hold new': gesture({ kind: 'add', panel, mode: 'hold', held: held(pick([1, 2])) }); break;
        case 'hold': gesture({ kind: 'hold', slot, held: held(pick([1, 2])) }); break;
        case 'follow': case 'close': case 'pin': case 'unpin': case 'retain': gesture({ kind: name, slot }); break;
        case 'settings': { const event = connect(slot); if (event) gesture(event); break; }
        case 'chart': if (next() < 0.3) gesture({ kind: 'chart', instance: chart('chart-1'), pinned: next() < 0.5 }); break;
        case 'mark': move({ ...now, page: { ...now.page, ...marks(slot) } }); break;
        case 'item': move({ ...now, page: { ...now.page, [pick(items)]: next() < 0.3 ? [] : [other] } }); break;
        case 'openItem': gesture({ kind: 'openItem', panel: pick(rules.panels.filter(({ address }) => address)).key, item: other, linked: next() < 0.7 }); break;
        case 'select': gesture({ kind: 'select', panel, item: other, linked: next() < 0.7 }); break;
        case 'drill': move({ ...now, depth: pick(depths) }); break;
        case 'query': if (next() < 0.3) move({ ...now, query: `q${other}` }); break;
        case 'back': { const last = history.pop(); if (last) { now = last; state = settle(rules, state, now); } break; }
        case 'save': stored = { graph: view.graph, now }; state = act(rules, state, now, { kind: 'bound', viewId: 'A' }).state; break;
        case 'open': if (stored) { now = stored.now; state = opened(rules, stored.graph, now); } break;
      }
      view = project(rules, state, now);
      if (view.graph) yield { log, graph: view.graph, seen, drawn: view.open.map(({ slot }) => slot) };
    }
  }

  // A second table keeps the released name `table-2`; every other panel has its declared name, and a pair its `beside` name.
  const NAMES: Record<keyof typeof SETUPS, Record<string, RegExp>> = {
    'HW Time': { table: /^table(-held|-2)?$/, trend: /^trend$/, moduleMotions: /^(moduleMotions|current|held-source(-\d+)?)$/, donut: /^donut$/, pareto: /^pareto$/ },
    Configuration: { matrix: /^matrix$/, trend: /^trend$/, [LENT]: /^hw-time-trend(-comparison)?$/ },
  };
  const GESTURES = { 'HW Time': ['add', 'hold', 'follow', 'close', 'pin', 'unpin', 'retain', 'edit', 'chart', 'openItem', 'select'], Configuration: ['add', 'hold', 'follow', 'close', 'retain', 'edit', 'chart', 'openItem', 'select'] };

  const upTo = (last: number) => Array.from({ length: last }, (_, index) => index + 1);
  // The last three are named because a hold that keeps a closed chart's name numbers the chart only about once in 7,000 seeds, too rare for a run from 1.
  const SEEDS = { 'HW Time': [...upTo(52), 6083, 10857, 22357], Configuration: upTo(111) };

  it.each(['HW Time', 'Configuration'] as const)('%s: random gestures from an empty screen never save a panel under another name, an input under another key, nor a source nothing draws under a panel’s name', name => {
    const odd: string[] = [], used = new Set<string>(), ids = new Set<string>();
    for (const seed of SEEDS[name]) if (odd.length === 0) for (const { log, graph: written, seen, drawn } of sequence(SETUPS[name], seed, 40)) {
      seen.forEach(kind => used.add(kind));
      for (const { id, source, inputs } of written.instances) {
        // Every input names the output of its own key, so none can follow another key of the reserved record.
        for (const { key, from } of inputs) if (!from.endsWith(`.${key}`)) odd.push(`seed ${seed}: ${id} reads ${from} as ${key} after ${log.join(' > ')}`);
        if (source.kind !== 'declared') continue;
        ids.add(id);
        const hidden = id === 'moduleMotions' && !drawn.includes(id);
        if (!NAMES[name][source.panel]!.test(id) || hidden) odd.push(`seed ${seed}: ${id}<${source.panel}>${hidden ? ' is not drawn' : ''} after ${log.join(' > ')}`);
      }
    }
    expect(odd.slice(0, 1)).toEqual([]);
    // The seeds do reach every gesture, both of a pair and the reserved source.
    expect([...used].sort()).toEqual([...GESTURES[name]].sort());
    expect([...ids]).toEqual(expect.arrayContaining(name === 'HW Time' ? ['table', 'table-held', 'table-2', 'moduleMotions', 'held-source', 'current'] : [ORIGINAL, COPY]));
  });

  it('Configuration: a trend that follows beside a held original takes the second name of the pair', () => {
    const now = at({ trendItem: ['A'] }), held = { time: period(2) };
    const alone = run(configuration, settle(configuration, null, now), now,
      { kind: 'add', panel: ORIGINAL, mode: 'hold', held }, { kind: 'follow', slot: COPY }, { kind: 'close', slot: ORIGINAL },
      { kind: 'add', panel: ORIGINAL, mode: 'hold', held }, { kind: 'close', slot: COPY });
    expect(shape(configuration, alone.state, alone.now, ORIGINAL)).toBe(`${ORIGINAL} H2`);
    const pair = run(configuration, alone.state, alone.now, { kind: 'add', panel: ORIGINAL, mode: 'follow' });
    expect(shape(configuration, pair.state, pair.now, ORIGINAL)).toBe(`${ORIGINAL} H2, ${COPY} F`);
    expect(saved(configuration, pair.state, pair.now)?.instances.map(({ id }) => id)).toEqual(['matrix', ORIGINAL, COPY]);
  });

  it('a mark on a chart of another name opens no second chart beside the one that is open', () => {
    const now = at({ markFrame: [mark('saved-instance-module_004dotions-2')] });
    const added = act(hwTime, settle(hwTime, null, now), now, { kind: 'add', panel: 'moduleMotions' });
    expect(shape(hwTime, added.state, added.now)).toBe('moduleMotions F');
    const closed = act(hwTime, added.state, added.now, { kind: 'close', slot: 'moduleMotions' });
    expect(saved(hwTime, closed.state, closed.now)).toBeNull();
  });

  it('a stored chart of another name keeps it, and a mark on the declared name still opens that one', () => {
    const now = at({ pins: ['moduleMotions'] }), stored = graph(instance('moduleMotions-2', 'moduleMotions'));
    expect(shape(hwTime, opened(hwTime, stored, now), now)).toBe('moduleMotions-2 F');
    const marked = at({ pins: ['moduleMotions'], markFrame: [mark('moduleMotions')] }), state = opened(hwTime, stored, marked);
    expect(shape(hwTime, state, marked)).toBe('moduleMotions-2 F, moduleMotions A');
    expect(saved(hwTime, state, marked)).toEqual(stored);
  });
});

// ---------------------------------------------------------------- what goes away unsaved (#4638)

describe('unsaved', () => {
  const D3 = at({ pins: ['table'], motionEquipment: ['E1'] }), HELD = { motionEquipment: set('E9') };
  const start = settle(hwTime, null, D3);
  const level = (state: PanelState, now: PanelNow = D3, refused = false) => unsavedOf(hwTime, state, now, refused);
  const after = (...events: PanelEvent[]) => { const { state, now } = run(hwTime, start, D3, ...events); return level(state, now); };
  const CHART_ADDED: PanelEvent = { kind: 'chart', instance: chart('chart') };
  const table = (use?: 'highlight'): PanelInstance => ({ ...instance('table'), inputs: [{ ...follow('held-source.motionEquipment'), ...(use && { use }) } as PanelInstanceInput] });

  it.each<[string, PanelEvent[], 'costly' | 'easy' | null]>([
    ['nothing', [], null],
    ['a made chart', [CHART_ADDED], 'costly'],
    ['a pinned made chart', [{ ...CHART_ADDED, pinned: true } as PanelEvent], 'costly'],
    ['an edit of a panel the address opens', [{ kind: 'edit', instance: table('highlight'), connections: true }], 'costly'],
    ['a list panel', [{ kind: 'add', panel: 'pareto' }], 'easy'],
    ['a pinned list panel', [{ kind: 'add', panel: 'pareto', pin: true }], null],
    ['a held copy', [{ kind: 'add', panel: 'table', mode: 'hold', held: HELD }], 'easy'],
    ['a value held in place', [{ kind: 'hold', slot: 'table', held: HELD }], 'easy'],
    ['a second following panel beside the pinned one', [{ kind: 'add', panel: 'table', mode: 'hold', held: HELD }, { kind: 'follow', slot: 'saved-instance-table-held' }], 'easy'],
    ['held and followed again', [{ kind: 'hold', slot: 'table', held: HELD }, { kind: 'follow', slot: 'table' }], 'easy'],
    ['kept', [{ kind: 'retain', slot: 'table' }], null],
    ['pinned later', [{ kind: 'retain', slot: 'table' }, { kind: 'unpin', slot: 'table' }], null],
    ['an item opened', [{ kind: 'openItem', panel: 'trend', item: 'A' }], null],
    ['an item picked', [{ kind: 'openItem', panel: 'trend', item: 'A' }, { kind: 'select', panel: 'trend', item: 'B', linked: true }], null],
    ['a made chart closed again', [CHART_ADDED, { kind: 'close', slot: 'saved-instance-chart' }], null],
    ['an easy change after a costly one', [{ kind: 'edit', instance: table('highlight'), connections: true }, { kind: 'hold', slot: 'table', held: HELD }], 'costly'],
    ['a made chart and a list panel', [{ kind: 'add', panel: 'pareto' }, CHART_ADDED], 'costly'],
  ])('%s', (_name, events, expected) => { expect(after(...events)).toBe(expected); });

  it('an edit undone by hand is what the address opens anyway; of a panel only the list opens it leaves what adding it left', () => {
    const { inputs } = saved(hwTime, run(hwTime, start, D3, { kind: 'retain', slot: 'table' }).state, D3)!.instances.find(({ id }) => id === 'table')!;
    const back: PanelEvent = { kind: 'edit', instance: { ...instance('table'), inputs }, connections: true };
    expect(after({ kind: 'edit', instance: table('highlight'), connections: true }, back)).toBeNull();
    const bare3 = at({ motionEquipment: ['E1'] });
    const added = run(hwTime, settle(hwTime, null, bare3), bare3, { kind: 'add', panel: 'table' }, { kind: 'edit', instance: table('highlight'), connections: true });
    expect(level(added.state, added.now)).toBe('costly');
    const undone = run(hwTime, added.state, added.now, back);
    expect(level(undone.state, undone.now)).toBe('easy');
  });

  it('a pin that goes with the address leaves the panel the user added', () => {
    const { state } = run(hwTime, start, D3, { kind: 'add', panel: 'pareto', pin: true });
    expect(level(state, D3)).toBe('easy');
  });

  it('panels of a view, and an address panel stored under another name, are not the user’s change', () => {
    const now = at({ pins: ['moduleMotions'], markFrame: [JSON.stringify([JSON.stringify(['moduleMotions'])])] });
    const state = opened(hwTime, graph(chart('chart'), instance('moduleMotions-2', 'moduleMotions')), now);
    expect(level(state, now)).toBeNull();
    const renamed = settle(hwTime, { ...start, entries: [{ instance: instance('table-2', 'table'), by: 'address' }] }, D3);
    expect(saved(hwTime, renamed, D3)).not.toBeNull();
    expect(level(renamed)).toBeNull();
  });

  it('a save that lists an address panel under its other name leaves it the address’s', () => {
    const renamed = settle(hwTime, { ...start, entries: [{ instance: instance('table-2', 'table'), by: 'address' }] }, D3);
    expect(level(act(hwTime, renamed, D3, { kind: 'bound', viewId: 'A', stored: saved(hwTime, renamed, D3) }).state)).toBeNull();
  });

  it('a refused edit counts by itself, also where a save would write no panel', () => {
    expect(saved(hwTime, start, D3)).toBeNull();
    expect(level(start, D3, true)).toBe('costly');
  });

  it('a chart that stays through other conditions stays unsaved', () => {
    const { state } = run(hwTime, start, D3, { ...CHART_ADDED, pinned: true } as PanelEvent);
    const later = at(D3.page, { query: 'q2' });
    expect(level(settle(hwTime, state, later), later)).toBe('costly');
  });

  /** `press` takes the graph a save writes, `land` binds it, and `now` changes the screen around the panels. */
  type Step = PanelEvent | 'press' | { land: string | null } | { now: Partial<PanelNow> };
  const follows = (use?: 'filter' | 'highlight', from = 'held-source'): PanelInstance => ({ ...instance('table'), inputs: [{ ...follow(`${from}.motionEquipment`), ...(use && { use }) }] });
  const RECORD = instance('held-source', 'moduleMotions', [], [EQUIPMENT]), STACKED: ChartConfig = { ...CHART, stack: 'stack' };
  const VIEW = graph(follows('highlight'), instance('pareto'), chart('chart'), RECORD);
  const connect = (edited: PanelInstance): PanelEvent => ({ kind: 'edit', instance: edited, connections: true });
  const shapeTo = (config: ChartConfig): PanelEvent => ({ kind: 'edit', instance: chart('chart', config) });
  const ADD: PanelEvent = { kind: 'add', panel: 'pareto' }, HOLD: PanelEvent = { kind: 'hold', slot: 'table', held: HELD }, FOLLOW: PanelEvent = { kind: 'follow', slot: 'table' };
  const GONE: PanelEvent = { kind: 'bound', viewId: null }, CLOSE_CHART: PanelEvent = { kind: 'close', slot: 'saved-instance-chart' };
  const play = (view: MenuViewPanels | null, steps: readonly Step[], from: PanelNow = D3) => {
    let now = from, state = view ? opened(hwTime, view, now) : settle(hwTime, null, now), pressed: MenuViewPanels | null = null;
    for (const step of steps) {
      if (step === 'press') pressed = saved(hwTime, state, now);
      else if ('now' in step) { now = { ...now, ...step.now }; state = settle(hwTime, state, now); }
      else ({ state, now } = act(hwTime, state, now, 'land' in step ? { kind: 'bound', viewId: step.land, stored: pressed } : step));
    }
    return level(state, now);
  };
  // The panels are what a view holds, or work: every event against that one rule (#4638).
  it.each<[event: string, view: MenuViewPanels | null, steps: readonly Step[], 'costly' | 'easy' | null]>([
    ['open: everything is held', VIEW, [], null],
    ['open over a made chart: only what the view holds is there', null, [CHART_ADDED, { kind: 'open', outcome: VIEW, viewId: 'B' }], null],
    ['save lands with a made chart', null, [CHART_ADDED, 'press', { land: 'A' }], null],
    ['save lands with a list panel', null, [ADD, 'press', { land: 'A' }], null],
    ['save lands over the open view with its edit', VIEW, [shapeTo(STACKED), 'press', { land: 'A' }], null],
    ['save lands without a chart made meanwhile', null, ['press', CHART_ADDED, { land: 'A' }], 'costly'],
    ['save lands without a second chart', VIEW, ['press', { ...CHART_ADDED, instance: chart('chart-2') } as PanelEvent, { land: 'A' }], 'costly'],
    ['save lands without a list panel added meanwhile', null, [CHART_ADDED, 'press', ADD, { land: 'A' }], 'easy'],
    ['save lands with an older version of a chart', null, [CHART_ADDED, 'press', shapeTo(STACKED), { land: 'A' }], 'costly'],
    ['save lands with an older version, edited back to it afterwards', null, [CHART_ADDED, 'press', shapeTo(STACKED), { land: 'A' }, shapeTo(CHART)], null],
    ['save lands with a version held in place meanwhile', VIEW, ['press', HOLD, { land: 'A' }], 'easy'],
    ['refused save', null, [CHART_ADDED, 'press'], 'costly'],
    ['refused save over the view', VIEW, ['press'], null],
    ['binding gone: held panels stay held', VIEW, [GONE], null],
    ['binding gone: work stays work', VIEW, [CHART_ADDED, GONE], 'costly'],
    ['binding gone: an edit made afterwards counts', VIEW, [GONE, shapeTo(STACKED)], 'costly'],
    ['the view itself is gone: its chart is in no view', VIEW, [{ ...GONE, stored: null } as PanelEvent], 'costly'],
    ['the view itself is gone: its chart was closed', graph(chart('chart'), instance('pareto')), [{ ...GONE, stored: null } as PanelEvent, CLOSE_CHART], 'easy'],
    ['the view that holds the panels is gone while another selection is open', VIEW, [GONE, { ...GONE, stored: null } as PanelEvent], 'costly'],
    ['the view that holds the panels is gone, told twice', VIEW, [{ ...GONE, stored: null } as PanelEvent, CLOSE_CHART, { kind: 'close', slot: 'table' }, { kind: 'close', slot: 'pareto' }, { ...GONE, stored: null } as PanelEvent], null],
    ['edit back during the save: the shape', VIEW, [shapeTo(STACKED), 'press', shapeTo(CHART), { land: 'A' }], 'costly'],
    ['edit back during the save: the connection', VIEW, [connect(follows('filter')), 'press', connect(follows('highlight')), { land: 'A' }], 'costly'],
    ['edit back during the save, and once more to what it wrote', VIEW, [shapeTo(STACKED), 'press', shapeTo(CHART), { land: 'A' }, shapeTo(STACKED)], null],
    ['follow back during the save of a hold', VIEW, [HOLD, 'press', FOLLOW, { land: 'A' }], 'costly'],
    ['hold during the save of a new chart', null, [CHART_ADDED, { now: { page: {} } }, { kind: 'add', panel: 'table' }, 'press', HOLD, { land: 'A' }], 'easy'],
    ['edit back during the save, landing while a condition set is open', VIEW, [shapeTo(STACKED), 'press', shapeTo(CHART), GONE, { land: null }], 'costly'],
    ['save lands while a condition set is open', VIEW, [shapeTo(STACKED), 'press', GONE, { land: null }], null],
    ['nothing during the save', VIEW, [ADD, 'press', { land: 'A' }], null],
    ['nothing during the save of panels that still follow whichever publishes', null, [{ now: { page: {} } }, { kind: 'add', panel: 'table' }, 'press', { land: 'A' }], null],
    ['the source cannot draw any more when the save lands', null, [{ now: { page: {} } }, { kind: 'add', panel: 'moduleMotions' }, { kind: 'add', panel: 'table' }, 'press', { now: { status: { moduleMotions: 'denied' } } }, { land: 'A' }], null],
    // The other period closed the following panels and moved nothing in the rest, so what stays equals what was written.
    ['period during the save', VIEW, ['press', { now: { query: 'q2' } }, { land: 'A' }], null],
    ['period during the save of a chart kept through it', VIEW, [{ kind: 'chart', instance: chart('chart-2'), pinned: true }, 'press', { now: { query: 'q2' } }, { land: 'A' }], null],
    ['drill during the save', VIEW, ['press', { now: { depth: 4 } }, { land: 'A' }], null],
    ['add beside a view', graph(chart('chart')), [ADD], 'easy'],
    ['a panel of the view closed and added again', VIEW, [{ kind: 'close', slot: 'pareto' }, ADD], 'easy'],
    ['chart beside a view', graph(instance('pareto')), [CHART_ADDED], 'costly'],
    ['edit of a chart of the view', VIEW, [shapeTo(STACKED)], 'costly'],
    ['edit back to what the view holds', VIEW, [shapeTo(STACKED), shapeTo(CHART)], null],
    ['finding 2: edit of a stored setting to what a fresh panel reads', VIEW, [connect(follows('filter'))], 'costly'],
    ['finding 2: edit of a stored setting to «무시»', VIEW, [connect(instance('table'))], 'costly'],
    ['finding 2: edit back to a stored setting leaves the other panel only', graph(follows('highlight'), RECORD), [ADD, connect(follows('filter')), connect(follows('highlight'))], 'easy'],
    ['edit back to fresh of a list panel', null, [ADD, { now: { page: {} } }, { kind: 'add', panel: 'table' }, connect(follows('highlight')), connect(follows())], 'easy'],
    ['edit to «무시» of a panel the address opens', null, [connect(instance('table'))], 'costly'],
    ['hold in a view', VIEW, [HOLD], 'easy'],
    ['hold in an edited panel of a view', VIEW, [connect(follows('filter')), HOLD], 'costly'],
    ['hold after an edit was undone', VIEW, [connect(follows('filter')), connect(follows('highlight')), HOLD], 'easy'],
    ['follow back to what the view holds', VIEW, [HOLD, FOLLOW], null],
    ['follow what the view holds held', graph(instance('table', 'table', [hold('held-source.motionEquipment', set('E9'))]), RECORD), [FOLLOW], 'easy'],
    ['hold the stored value again', graph(instance('table', 'table', [hold('held-source.motionEquipment', set('E9'))]), RECORD), [FOLLOW, HOLD], null],
    ['retain', VIEW, [{ kind: 'retain', slot: 'table' }], null],
    ['pin', VIEW, [{ kind: 'pin', slot: 'pareto' }], null],
    ['unpin', VIEW, [{ kind: 'unpin', slot: 'table' }], null],
    ['close a panel of the view', VIEW, [CLOSE_CHART], 'easy'],
    ['close the made chart', VIEW, [{ ...CHART_ADDED, instance: chart('chart-2') } as PanelEvent, { kind: 'close', slot: 'saved-instance-chart-2' }], null],
    ['drill', VIEW, [{ now: { depth: 4 } }], null],
    ['drill with a chart kept through it', VIEW, [{ kind: 'chart', instance: chart('chart-2'), pinned: true }, { now: { depth: 4 } }], 'costly'],
    ['period', VIEW, [{ now: { query: 'q2' } }], null],
    ['period with a chart kept through it', VIEW, [{ kind: 'chart', instance: chart('chart-2'), pinned: true }, { now: { query: 'q2' } }], 'costly'],
    ['Scope', VIEW, [CHART_ADDED, { now: { owner: 'u1:1:FND' } }], null],
    ['Scope whose panels are handed over without a view', null, [{ now: { owner: 'u1:1:FND' } }, { kind: 'open', outcome: VIEW, viewId: null }], 'costly'],
  ])('%s', (_event, view, steps, expected) => { expect(play(view, steps)).toBe(expected); });

  // What the person closed is judged against the graph that was opened or saved (#4523).
  const ONLY_CHART = graph(chart('chart')), CLOSE_PARETO: PanelEvent = { kind: 'close', slot: 'pareto' };
  const PAIR = graph(instance('pareto'), instance('donut')), THREE = graph(follows(), instance('pareto'), instance('donut'), RECORD);
  const CLOSE_DONUT: PanelEvent = { kind: 'close', slot: 'donut' }, ADD_DONUT: PanelEvent = { kind: 'add', panel: 'donut' };
  it.each<[event: string, view: MenuViewPanels | null, steps: readonly Step[], 'costly' | 'easy' | null]>([
    ['the only panel', ONLY_CHART, [CLOSE_CHART], 'easy'],
    ['one, and another edited', VIEW, [CLOSE_PARETO, shapeTo(STACKED)], 'costly'],
    ['one, and the selection went', ONLY_CHART, [CLOSE_CHART, GONE], 'easy'],
    ['one, and the view is gone', ONLY_CHART, [CLOSE_CHART, { ...GONE, stored: null } as PanelEvent], null],
    ['one, and the view opened again', VIEW, [CLOSE_CHART, { kind: 'open', outcome: VIEW, viewId: 'A' }], null],
    ['one, and a save without it', VIEW, [CLOSE_CHART, 'press', { land: 'A' }], null],
    ['one the save had taken', VIEW, ['press', CLOSE_CHART, { land: 'A' }], 'easy'],
    ['a made chart the save had taken', null, [CHART_ADDED, 'press', CLOSE_CHART, { land: 'A' }], 'easy'],
    ['a made chart no save took', null, [CHART_ADDED, CLOSE_CHART, 'press', { land: 'A' }], null],
    ['one, and the address opens it again as the view holds it', graph(instance('pareto'), chart('chart')), [CLOSE_PARETO, { now: { page: { ...D3.page, pins: ['pareto'] } } }], null],
    ['one, and a new chart of the same id', ONLY_CHART, [CLOSE_CHART, CHART_ADDED], 'costly'],
    ['one, then a new chart of the same id', ONLY_CHART, [CLOSE_CHART, CHART_ADDED, CLOSE_CHART], 'easy'],
    // The place is the one in the graph that was opened or saved, in whichever sequence the panels were closed.
    ['two, the first one first, and added in the order of the view', PAIR, [CLOSE_PARETO, CLOSE_DONUT, ADD, ADD_DONUT], null],
    ['two, the second one first, and added in the order of the view', PAIR, [CLOSE_DONUT, CLOSE_PARETO, ADD, ADD_DONUT], null],
    ['two, the first one first, and added the other way round', PAIR, [CLOSE_PARETO, CLOSE_DONUT, ADD_DONUT, ADD], 'easy'],
    ['two, the second one first, and added the other way round', PAIR, [CLOSE_DONUT, CLOSE_PARETO, ADD_DONUT, ADD], 'easy'],
    ['the first of two, which then stands after the second', PAIR, [CLOSE_PARETO, ADD], 'easy'],
    ['the last two of three, and added in the order of the view', THREE, [CLOSE_PARETO, CLOSE_DONUT, ADD, ADD_DONUT], null],
    ['the first two of three, which then stand after the third', THREE, [{ kind: 'close', slot: 'table' }, CLOSE_PARETO, { kind: 'add', panel: 'table' }, ADD], 'easy'],
    ['two the save had taken, and added in its order', null, [ADD, ADD_DONUT, 'press', CLOSE_PARETO, CLOSE_DONUT, { land: 'A' }, ADD, ADD_DONUT], null],
    ['two the save had taken, and added the other way round', null, [ADD, ADD_DONUT, 'press', CLOSE_PARETO, CLOSE_DONUT, { land: 'A' }, ADD_DONUT, ADD], 'easy'],
    ['two that a save took in another order than the view had, and added in its order', PAIR, [CLOSE_PARETO, ADD, 'press', CLOSE_DONUT, CLOSE_PARETO, { land: 'A' }, ADD_DONUT, ADD], null],
    ['by a drill', graph(instance('table')), [{ now: { depth: 4 } }], null],
    ['by other conditions', graph(instance('table')), [{ now: { query: 'q2' } }], null],
  ])('closed: %s', (_event, view, steps, expected) => { expect(play(view, steps)).toBe(expected); });

  it('says which view holds the panels, also after only the selection went', () => {
    const holder = (...events: PanelEvent[]) => run(hwTime, opened(hwTime, VIEW, D3), D3, ...events).state.heldBy;
    const open = settle(hwTime, null, D3), id = opened(hwTime, VIEW, D3).viewId;
    expect([open.heldBy, holder(), holder(GONE), holder(GONE, { ...GONE, stored: VIEW } as PanelEvent)]).toEqual([null, id, id, id]);
    expect([holder({ kind: 'bound', viewId: 'B', stored: null }), holder(GONE, { ...GONE, stored: null } as PanelEvent), holder({ kind: 'open', outcome: null, viewId: 'C' })]).toEqual(['B', null, 'C']);
  });

  it.each<[string, PanelInstance, PanelInstance, Partial<PanelNow>, same: boolean]>([
    ['a declared use written out', follows(), follows('filter'), {}, true],
    ['a use the panel declares itself', follows(), follows('highlight'), { uses: { table: { motionEquipment: 'highlight' } } }, true],
    ['a use the panel does not declare', follows('highlight'), follows(), {}, false],
    ['the record and the chart that publishes', follows(), follows(undefined, 'moduleMotions'), { page: { ...D3.page, pins: ['table', 'moduleMotions'] } }, true],
    ['the other chart, which does not publish', follows(), follows(undefined, 'moduleMotions-2'), {}, false],
    ['members in another order', instance('table', 'table', [hold('held-source.motionEquipment', set('E1', 'E2'))]), instance('table', 'table', [hold('held-source.motionEquipment', set('E2', 'E1'))]), {}, true],
    ['another member', instance('table', 'table', [hold('held-source.motionEquipment', set('E1', 'E2'))]), instance('table', 'table', [hold('held-source.motionEquipment', set('E1'))]), {}, false],
    ['a chart with its keys in another order', chart('table'), chart('table', { measures: CHART.measures, x: CHART.x, kind: CHART.kind, version: 1 }), {}, true],
    ['a chart of another field', chart('table'), chart('table', { ...CHART, measures: [{ field: 'amount' }] }), {}, false],
  ])('the same panel: %s', (_name, held, edited, more, same) => {
    const now = { ...D3, ...more };
    const others = edited.inputs.some(({ from }) => from.startsWith('moduleMotions-2')) ? [instance('moduleMotions', 'moduleMotions', [], [EQUIPMENT]), instance('moduleMotions-2', 'moduleMotions', [], [EQUIPMENT])] : [];
    const { state, now: later } = act(hwTime, opened(hwTime, graph(held, ...others, RECORD), now), now, connect(edited));
    expect(level(state, later)).toBe(same ? null : 'costly');
  });

  it.each<[string, PanelEvent, 'costly' | null]>([
    ['its panels saved in their place', { kind: 'bound', viewId: 'A', stored: graph(chart('chart')) }, null],
    ['a save that had no chart yet', { kind: 'bound', viewId: 'A', stored: null }, 'costly'],
    ['no view', GONE, 'costly'],
  ])('over unreadable panels: %s', (_name, event, expected) => {
    const made = run(hwTime, opened(hwTime, 'unreadable', D3), D3, CHART_ADDED);
    expect(level(made.state)).toBe('costly');
    expect(level(run(hwTime, made.state, D3, event).state)).toBe(expected);
  });

  it('never reaches what a save writes', () => {
    expect(JSON.stringify(saved(hwTime, run(hwTime, start, D3, CHART_ADDED).state, D3))).not.toMatch(/unsaved|inView/);
  });
});
