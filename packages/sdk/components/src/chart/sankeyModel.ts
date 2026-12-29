import { rankCategories } from './categoryTopN';
import type { SankeyPlace, SankeySelection, SankeySpec, SankeyVisit } from './sankeySpec';

/** The canvas holds one column per step; past this many the last node stands for the rest however far the reader extends. */
export const SANKEY_STEP_CEILING = 60;

type Stop = { column: number; item: string; part?: string; /** 1 for the first time this path is at the item; 0 when the order is unknown. */ visit: number };
/** A from-to total is a flow of two stops whose earlier and later steps are unknown, so both input forms share every rule below. */
type Flow = { stops: readonly Stop[]; value: number };
/** `steps`: columns are positions. `layers`: links have no order but no cycle either. `ends`: a cycle, so left is leaving and right is arriving. */
export type SankeyArrangement = 'steps' | 'layers' | 'ends';
export type SankeyExcluded = { value: number; empty: number; visit: number; unknown: number; step: number };
/** What names a column whatever else the data holds: its step number, or its side. Null in `layers`, where the item alone names its node and the column is only layout. */
export type SankeyPlaceId = number | 'from' | 'to' | null;
export type SankeyColumn = { id: SankeyPlaceId; step?: number };
export type SankeyInput = {
  form: 'paths' | 'totals';
  arrangement: SankeyArrangement;
  flows: Flow[];
  columns: SankeyColumn[];
  itemOrder: ReadonlyMap<string, number>;
  excluded: SankeyExcluded;
  unknownItems: string[];
  /** Only some totals carried a step, so none is used. */
  mixedSteps: boolean;
};

type Visit = { item: string; part?: string };
/** Null for what a payload can hold in place of a visit. */
function visitOf(visit: SankeyVisit | null | undefined): Visit | null {
  if (typeof visit === 'string') return { item: visit };
  if (typeof visit?.item !== 'string') return null;
  return typeof visit.part === 'string' ? { item: visit.item, part: visit.part } : { item: visit.item };
}
const isPosition = (step: unknown) => Number.isSafeInteger(step) && (step as number) >= 1;

/** Checks and orders the input once. Nothing here depends on what the reader has split, extended or pinned. */
export function readSankey(spec: SankeySpec): SankeyInput {
  const itemOrder = new Map<string, number>();
  for (const { id } of spec.items) if (!itemOrder.has(id)) itemOrder.set(id, itemOrder.size);
  const excluded: SankeyExcluded = { value: 0, empty: 0, visit: 0, unknown: 0, step: 0 };
  const unknownItems = new Set<string>();
  /** The visits of one input, or null when the input is left out. */
  const read = (given: readonly SankeyVisit[]): Visit[] | null => {
    const visits = given.map(visitOf).filter(visit => visit !== null);
    if (visits.length < given.length) { excluded.visit += 1; return null; }
    const missing = visits.filter(({ item }) => !itemOrder.has(item));
    for (const { item } of missing) unknownItems.add(item);
    if (missing.length) excluded.unknown += 1;
    return missing.length ? null : visits;
  };
  const counted = (value: unknown) => {
    const valid = typeof value === 'number' && Number.isFinite(value) && value > 0;
    if (!valid) excluded.value += 1;
    return valid;
  };
  const result = { itemOrder, excluded };

  if (spec.paths) {
    const flows: Flow[] = [];
    let longest = 0;
    for (const { steps, value } of spec.paths) {
      if (!counted(value)) continue;
      if (!steps?.length) { excluded.empty += 1; continue; }
      const visits = read(steps);
      if (!visits) continue;
      const seen = new Map<string, number>();
      flows.push({ value, stops: visits.map((visit, column) => {
        const nth = (seen.get(visit.item) ?? 0) + 1;
        seen.set(visit.item, nth);
        return { ...visit, column, visit: nth };
      }) });
      longest = Math.max(longest, visits.length);
    }
    return { ...result, form: 'paths', arrangement: 'steps', flows, unknownItems: [...unknownItems], mixedSteps: false, columns: Array.from({ length: longest }, (_, i) => ({ id: i + 1, step: i + 1 })) };
  }

  const moves: (Move & { value: number })[] = [];
  for (const { from, to, value, step } of spec.totals ?? []) {
    if (!counted(value)) continue;
    if (step !== undefined && !isPosition(step)) { excluded.step += 1; continue; }
    const [start, end] = read([from, to]) ?? [];
    if (start && end) moves.push({ from: start, to: end, step, value });
  }
  const stepped = moves.filter(move => move.step !== undefined).length;
  const arranged = stepped > 0 && stepped === moves.length ? stepColumns(moves) : layerColumns(moves);
  return {
    ...result, form: 'totals', ...arranged, unknownItems: [...unknownItems], mixedSteps: stepped > 0 && stepped < moves.length,
    flows: moves.map((move, index) => {
      const [from, to] = arranged.place(move, index);
      return { value: move.value, stops: [{ ...move.from, column: from, visit: 0 }, { ...move.to, column: to, visit: 0 }] };
    }),
  };
}

type Move = { from: Visit; to: Visit; step?: number };
type Arranged = { arrangement: SankeyArrangement; columns: SankeyColumn[]; place: (move: Move, index: number) => [number, number] };

/** Only the steps the data names become columns, so a far step number does not open thousands of empty ones. */
function stepColumns(moves: readonly Move[]): Arranged {
  const steps = [...new Set(moves.flatMap(({ step = 1 }) => [step, step + 1]))].sort((a, b) => a - b);
  const column = new Map(steps.map((step, index) => [step, index]));
  return { arrangement: 'steps', columns: steps.map(step => ({ id: step, step })), place: ({ step = 1 }) => [column.get(step) ?? 0, column.get(step + 1) ?? 1] };
}

/** Without steps an item is one node, one column after the last item that leads to it. A cycle has no such column. */
function layerColumns(moves: readonly Move[]): Arranged {
  const targets = new Map<string, Set<string>>();
  const waiting = new Map<string, number>();
  for (const { from, to } of moves) {
    const next = targets.get(from.item) ?? new Set();
    targets.set(from.item, next);
    if (!next.has(to.item)) waiting.set(to.item, (waiting.get(to.item) ?? 0) + 1);
    next.add(to.item);
    if (!waiting.has(from.item)) waiting.set(from.item, 0);
  }
  const layer = new Map<string, number>();
  let ready = [...waiting].filter(([, count]) => count === 0).map(([item]) => item);
  for (let depth = 0; ready.length; depth += 1) {
    const next: string[] = [];
    for (const item of ready) {
      layer.set(item, depth);
      for (const target of targets.get(item) ?? []) {
        const left = (waiting.get(target) ?? 0) - 1;
        waiting.set(target, left);
        if (left === 0) next.push(target);
      }
    }
    ready = next;
  }
  if (layer.size < waiting.size) return { arrangement: 'ends', columns: [{ id: 'from' }, { id: 'to' }], place: () => [0, 1] };
  const depth = Math.max(-1, ...layer.values()) + 1;
  return { arrangement: 'layers', columns: Array.from({ length: depth }, () => ({ id: null })), place: ({ from, to }) => [layer.get(from.item) ?? 0, layer.get(to.item) ?? 0] };
}

export type SankeyPart = { kind: 'named'; id: string } | { kind: 'none' } | { kind: 'other' };
export type SankeyNode = {
  key: string;
  column: number;
  /** `other`, `rest` (later steps) and `end` are the chart's own: they have no `item` and are never sent on. */
  kind: 'item' | 'other' | 'rest' | 'end';
  item?: string;
  /** Key of the item's node as a whole, which the parts of a split item share. */
  ref?: string;
  /** Set while the item's node in this column is split. */
  part?: SankeyPart;
  /** `uneven`: parts are named, but their amounts do not add up to the item's, so the item stays whole. */
  parts: 'none' | 'splittable' | 'uneven';
  value: number;
  /** Units that stop here, known only for ordered paths. */
  ended: number;
  /** Some units go on from here, read from the paths: sums of the same units in another order can differ in the last digit. */
  goesOn: boolean;
  /** Units by how many times their path had been at this item. Empty when the order is unknown. */
  visits: Map<number, number>;
  /** What a grouped node holds: item ids, or part ids of one item. Its value is their sum. */
  members: Map<string, number>;
};
export type SankeyLink = { key: string; source: string; target: string; value: number };
type Trace = { nodes: string[]; links: string[]; value: number; path: string };
export type SankeyGraph = {
  /** What the plot draws: the columns up to the fold, and the later-steps node behind it. */
  nodes: SankeyNode[];
  links: SankeyLink[];
  /** Every column, whatever the plot folds: the rows of the table view and the CSV. */
  all: { nodes: SankeyNode[]; links: SankeyLink[] };
  /** The item nodes as if none were split, by `ref`: what a split node is joined back to. */
  wholes: ReadonlyMap<string, SankeyNode>;
  /** Items asked to be split whose parts are `uneven`. */
  unsplit: string[];
  /** Units that enter the chart; for `ends`, all moves. The denominator of every share. */
  total: number;
  columns: SankeyColumn[];
  longest: number;
  /** Fewest and most steps folded into the later-steps node. */
  hidden: [number, number] | null;
  form: SankeyInput['form'];
  arrangement: SankeyArrangement;
  traces: Trace[];
  /** Full, unfolded stops of each distinct path, by path key. */
  paths: ReadonlyMap<string, SankeyPathRow>;
};
export type SankeyPathStop = { item: string; step: number; /** Set where the node is split; null when the visit names no part. */ part?: string | null };
export type SankeyPathRow = { key: string; stops: SankeyPathStop[]; value: number };

/** The key of an item's node at a place, split or not. */
export const nodeRef = (place: SankeyPlaceId, item: string | undefined) => JSON.stringify(['node', place, item]);
const partKey = (place: SankeyPlaceId, item: string, part: SankeyPart) => JSON.stringify(['part', place, item, part.kind, part.kind === 'named' ? part.id : null]);
const add = <K>(map: Map<K, number>, key: K, value: number) => { map.set(key, (map.get(key) ?? 0) + value); };
const sum = (values: Iterable<number>) => { let total = 0; for (const value of values) total += value; return total; };

/**
 * What an item, or a part of it, is worth in one column. A path is there once and counts on both sides. A total is one side only, and what
 * arrives and what leaves are the same units, not two amounts to add, so the worth is the larger side. Every other amount of the
 * chart adds or divides these: a group is the sum of its members, and an item splits only when its parts add up to it.
 */
class Tally {
  arrived = 0;
  left = 0;
  counts = 0;
  integers = true;
  get worth() { return Math.max(this.arrived, this.left); }
  /** Units seen here first: what left beyond what arrived. */
  get entered() { return Math.max(0, this.left - this.arrived); }
  count(value: number, side: 'both' | 'arrived' | 'left') {
    this.counts += 1;
    this.integers &&= Number.isSafeInteger(value);
    if (side !== 'left') this.arrived += value;
    if (side !== 'arrived') this.left += value;
  }
}
type ItemTally = { whole: Tally; /** `undefined`: units that name no part. */ parts: Map<string | undefined, Tally> };

/** By column, then item. */
function tallySankey({ flows, form, columns }: Pick<SankeyInput, 'flows' | 'form' | 'columns'>): Map<string, ItemTally>[] {
  const tallies = columns.map(() => new Map<string, ItemTally>());
  for (const { stops, value } of flows) stops.forEach(({ column, item, part }, index) => {
    const items = tallies[column];
    if (!items) return;
    const tally = items.get(item) ?? { whole: new Tally(), parts: new Map<string | undefined, Tally>() };
    items.set(item, tally);
    const own = tally.parts.get(part) ?? new Tally();
    tally.parts.set(part, own);
    const side = form === 'paths' ? 'both' : index > 0 ? 'arrived' : 'left';
    tally.whole.count(value, side);
    own.count(value, side);
  });
  return tallies;
}

/** Whether the parts hold exactly the item's units. Integers add without error; each addition of other numbers can be off by the last digit of the sum. */
function conserved({ whole, parts }: ItemTally): boolean {
  const divided = sum([...parts.values()].map(part => part.worth));
  const exact = whole.integers && Number.isSafeInteger(whole.worth) && Number.isSafeInteger(divided);
  const rounding = exact ? 0 : (whole.counts + parts.size) * Number.EPSILON * Math.max(divided, whole.worth);
  // A sum too large for a number is Infinity, and so would be what it may be off by.
  return Number.isFinite(divided) && Math.abs(divided - whole.worth) <= rounding;
}

function partsOf({ whole, parts }: ItemTally): SankeyNode['parts'] {
  if (parts.size === 1 && parts.has(undefined)) return 'none';
  return conserved({ whole, parts }) ? 'splittable' : 'uneven';
}

export type SankeyLimits = {
  maxSteps: number; maxItems: number; minShare: number;
  isSplit: (node: { ref: string; step?: number; item: string }) => boolean;
};

/**
 * Input → nodes keyed by (place, item). A flow only links a column to a later one, so whatever the data revisits, the drawn graph has
 * no cycle (ECharts throws on one). Every column is built; `foldSankey` then hides the later ones from the plot.
 */
export function buildSankey(input: SankeyInput, { maxSteps, maxItems, minShare, isSplit }: SankeyLimits): SankeyGraph {
  const { flows, form, arrangement, itemOrder, columns } = input;
  const tallies = tallySankey(input);
  const total = form === 'paths' ? sum(flows.map(({ value }) => value)) : enteredFrom(tallies, 0);
  const nodes = new Map<string, SankeyNode>();
  const wholes = new Map<string, SankeyNode>();
  const unsplit = new Set<string>();
  /** The node each item, or part of it, is drawn as, by column. */
  const drawnAs = tallies.map((items, column) => {
    const { id: place = null, step } = columns[column] ?? {};
    const node = (own: Pick<SankeyNode, 'key' | 'kind' | 'value'> & Partial<SankeyNode>): SankeyNode => ({ column, parts: 'none', ended: 0, goesOn: false, visits: new Map(), members: new Map(), ...own });
    const group = (key: string, members: [string, number][], own: Partial<SankeyNode>) => node({ key, kind: 'other', ...own, members: new Map(members), value: sum(members.map(([, value]) => value)) });
    const worth = [...items].map(([item, { whole }]): [string, number] => [item, whole.worth]);
    const { kept, remainder } = rankCategories(worth, { count: maxItems }, ([, value]) => value);
    const small = [...kept.filter(([, value]) => value < total * minShare), ...remainder];
    // A group of one takes the same row and hides a name.
    const other = small.length > 1 ? group(JSON.stringify(['other', place ?? `layer ${column}`]), small, {}) : undefined;
    if (other) nodes.set(other.key, other);
    return new Map([...items].map(([item, tally]): [string, (part: string | undefined) => { node: SankeyNode | undefined; whole?: SankeyNode }] => {
      if (other?.members.has(item)) return [item, () => ({ node: other })];
      const parts = partsOf(tally);
      const ref = nodeRef(place, item);
      const whole = node({ key: ref, kind: 'item', item, ref, parts, value: tally.whole.worth });
      wholes.set(ref, whole);
      const asked = parts !== 'none' && isSplit({ ref, step, item });
      if (asked && parts === 'uneven') unsplit.add(item);
      if (!asked || parts === 'uneven') {
        nodes.set(ref, whole);
        return [item, () => ({ node: whole })];
      }
      const named = [...tally.parts].flatMap(([part, { worth: value }]): [string, number][] => part === undefined ? [] : [[part, value]]);
      const ranked = rankCategories(named, { count: maxItems }, ([, value]) => value);
      const grouped = ranked.remainder.length > 1 ? ranked.remainder : [];
      const byPart = new Map<string | undefined, SankeyNode>();
      const partNode = (part: SankeyPart, value: number) => node({ key: partKey(place, item, part), kind: 'item', item, ref, part, parts, value });
      for (const [id, value] of grouped.length ? ranked.kept : named) byPart.set(id, partNode({ kind: 'named', id }, value));
      if (grouped.length) {
        const part = { kind: 'other' } as const;
        const rest = group(partKey(place, item, part), grouped, { kind: 'item', item, ref, part, parts });
        for (const [id] of grouped) byPart.set(id, rest);
      }
      const unnamed = tally.parts.get(undefined);
      if (unnamed) byPart.set(undefined, partNode({ kind: 'none' }, unnamed.worth));
      for (const own of byPart.values()) nodes.set(own.key, own);
      return [item, part => ({ node: byPart.get(part), whole })];
    }));
  });

  const paths = new Map<string, SankeyPathRow>();
  const chains = flows.map(({ stops, value }): Omit<Trace, 'links'> => {
    const passed = stops.flatMap(stop => {
      const { node, whole } = drawnAs[stop.column]?.get(stop.item)?.(stop.part) ?? {};
      return node ? [{ stop, node, whole }] : [];
    });
    passed.forEach(({ stop, node, whole }, index) => {
      for (const target of whole ? [node, whole] : [node]) {
        if (index < stops.length - 1) target.goesOn = true;
        else if (form === 'paths') target.ended += value;
        if (stop.visit && target.kind === 'item') add(target.visits, stop.visit, value);
      }
    });
    const path = form === 'paths' ? pathRow(paths, passed.map(({ stop, node }) => ({ item: stop.item, step: stop.column + 1, ...(node.part && { part: stop.part ?? null }) })), value) : '';
    return { nodes: passed.map(({ node }) => node.key), value, path };
  });
  // Where only some units stop, a stub carries them: a ribbon that thins without one reads as a loss. Where every unit stops, no ribbon leaves.
  for (const chain of chains) {
    const last = nodes.get(chain.nodes.at(-1) ?? '');
    if (!last || last.ended === 0 || !last.goesOn) continue;
    const key = JSON.stringify(['end', columns[last.column]?.id]);
    const end = nodes.get(key) ?? { key, column: last.column + 1, kind: 'end', parts: 'none', value: 0, ended: 0, goesOn: false, visits: new Map(), members: new Map() };
    nodes.set(key, end);
    end.value += chain.value;
    chain.nodes.push(key);
  }

  const rank = (n: SankeyNode) => n.kind === 'item' ? itemOrder.get(n.item ?? '') ?? 0 : itemOrder.size + ['other', 'rest', 'end'].indexOf(n.kind);
  const ordered = [...nodes.values()].sort((a, b) => a.column - b.column || rank(a) - rank(b) || compareParts(a.part, b.part));
  const all = { nodes: ordered, links: connect(chains).links };
  const folded = foldSankey(ordered, chains, Math.min(columns.length, maxSteps, SANKEY_STEP_CEILING), input, tallies);
  return { ...folded, all, wholes, unsplit: [...unsplit], total, columns, longest: columns.length, form, arrangement, paths };
}

/** Units that enter at or after a column. */
const enteredFrom = (tallies: readonly Map<string, ItemTally>[], first: number) => sum(tallies.slice(first).flatMap(items => [...items.values()].map(({ whole }) => whole.entered)));

/**
 * Hides the columns from `shown` on behind one node. It holds the units that cross the fold and the units that enter behind it, so the units
 * that enter the chart add up to the total at every fold. Moves wholly behind the fold have no ribbon.
 */
function foldSankey(ordered: readonly SankeyNode[], chains: readonly Omit<Trace, 'links'>[], shown: number, { form, columns, flows }: SankeyInput, tallies: readonly Map<string, ItemTally>[]): Pick<SankeyGraph, 'nodes' | 'links' | 'traces' | 'hidden'> {
  if (shown >= columns.length) return { nodes: [...ordered], ...connect(chains), hidden: null };
  // The stub of units that stop in the last shown column stands beside the later-steps node.
  const front = ordered.filter(node => node.column < shown || (node.kind === 'end' && node.column === shown));
  const visible = new Set(front.map(node => node.key));
  const rest: SankeyNode = { key: JSON.stringify(['rest']), column: shown, kind: 'rest', parts: 'none', value: enteredFrom(tallies, shown), ended: 0, goesOn: false, visits: new Map(), members: new Map() };
  const crossing = chains.flatMap(chain => {
    const nodes = chain.nodes.filter(key => visible.has(key));
    if (!nodes.length) return [];
    if (nodes.length === chain.nodes.length) return [chain];
    rest.value += chain.value;
    return [{ ...chain, nodes: [...nodes, rest.key] }];
  });
  const beyond = form === 'paths' ? flows.map(({ stops }) => stops.length - shown).filter(steps => steps > 0) : [columns.length - shown];
  const at = front.findIndex(node => node.column === shown);
  const nodes = at < 0 ? [...front, rest] : [...front.slice(0, at), rest, ...front.slice(at)];
  return { nodes, ...connect(crossing), hidden: [beyond.reduce((a, b) => Math.min(a, b)), beyond.reduce((a, b) => Math.max(a, b))] };
}

/** Joins the nodes each chain passes with ribbons that chains share. */
function connect(chains: readonly Omit<Trace, 'links'>[]): { links: SankeyLink[]; traces: Trace[] } {
  const links = new Map<string, SankeyLink>();
  const traces = chains.map(chain => ({ ...chain, links: chain.nodes.slice(1).map((target, index) => {
    const source = chain.nodes[index] ?? '';
    const key = JSON.stringify(['flow', source, target]);
    const found = links.get(key) ?? { key, source, target, value: 0 };
    links.set(key, found);
    found.value += chain.value;
    return key;
  }) }));
  return { links: [...links.values()], traces };
}

function pathRow(paths: Map<string, SankeyPathRow>, stops: SankeyPathStop[], value: number): string {
  const key = JSON.stringify(['path', ...stops.map(({ item, part }) => part === undefined ? [item] : [item, part])]);
  const found = paths.get(key);
  if (found) found.value += value;
  else paths.set(key, { key, stops, value });
  return key;
}

const PART_ORDER = { named: 0, other: 1, none: 2 } as const;
function compareParts(a: SankeyPart | undefined, b: SankeyPart | undefined): number {
  if (!a || !b) return 0;
  if (a.kind === 'named' && b.kind === 'named') return a.id.localeCompare(b.id, undefined, { numeric: true });
  return PART_ORDER[a.kind] - PART_ORDER[b.kind];
}

/** Distinct paths, largest first; equal values keep input order. */
export const sankeyPaths = (graph: SankeyGraph): SankeyPathRow[] => [...graph.paths.values()].sort((a, b) => b.value - a.value);

export type SankeyHighlight = { /** Units of the highlight that pass each node. */ nodes: ReadonlyMap<string, number>; /** Units of the highlight on each ribbon. */ links: ReadonlyMap<string, number>; /** Units off the highlight on each ribbon; none where the whole ribbon is lit. */ others: ReadonlyMap<string, number> };

/** The units that pass a node, a split item, a ribbon or a path, everywhere they go. Null when nothing drawn has that key. */
export function highlightSankey(graph: SankeyGraph, key: string): SankeyHighlight | null {
  const whole = graph.wholes.get(key);
  const targets = new Set(whole ? graph.nodes.filter(n => n.ref === key).map(n => n.key) : [key]);
  const nodes = new Map<string, number>();
  const links = new Map<string, number>();
  const others = new Map<string, number>();
  for (const trace of graph.traces) {
    const held = trace.path === key || trace.links.includes(key) || trace.nodes.some(n => targets.has(n));
    if (held) for (const n of trace.nodes) add(nodes, n, trace.value);
    for (const l of trace.links) add(held ? links : others, l, trace.value);
  }
  return nodes.size ? { nodes, links, others } : null;
}

/** What a key means to the menu; null for the chart's own nodes and ribbons that touch one. */
export function selectionOf(graph: SankeyGraph, key: string): SankeySelection | null {
  const find = (id: string) => graph.wholes.get(id) ?? graph.nodes.find(n => n.key === id);
  const place = (node: SankeyNode | undefined): SankeyPlace | null => {
    if (node?.kind !== 'item' || node.item === undefined || node.part?.kind === 'other') return null;
    const step = graph.columns[node.column]?.step;
    return {
      item: node.item, ...(step !== undefined && { step }),
      ...(node.part && { part: node.part.kind === 'named' ? node.part.id : null }),
    };
  };
  const node = place(find(key));
  if (node) return { kind: 'item', ...node };
  const link = graph.links.find(l => l.key === key);
  if (link) {
    const from = place(find(link.source));
    const to = place(find(link.target));
    return from && to ? { kind: 'flow', from, to } : null;
  }
  const path = graph.paths.get(key);
  return path ? { kind: 'path', steps: path.stops } : null;
}
