import { rankCategories } from './categoryTopN';
import type { SankeyPlace, SankeySelection, SankeySpec, SankeyVisit } from './sankeySpec';

/** The canvas holds one column per step; past this many the last node stands for the rest however far the reader extends. */
export const SANKEY_STEP_CEILING = 60;

type Stop = { column: number; item: string; part?: string; /** 1 for the first time this path is at the item; 0 when the order is unknown. */ visit: number };
/** A from-to total is a flow of two stops whose earlier and later steps are unknown, so both input forms share every rule below. */
type Flow = { stops: readonly Stop[]; value: number };
/** `steps`: columns are positions. `layers`: links have no order but no cycle either. `ends`: a cycle, so left is leaving and right is arriving. */
export type SankeyArrangement = 'steps' | 'layers' | 'ends';
export type SankeyExcluded = { value: number; empty: number; unknown: number; step: number };
export type SankeyInput = {
  form: 'paths' | 'totals';
  arrangement: SankeyArrangement;
  flows: Flow[];
  columns: { step?: number }[];
  itemOrder: ReadonlyMap<string, number>;
  excluded: SankeyExcluded;
  unknownItems: string[];
  /** Only some totals carried a step, so none is used. */
  mixedSteps: boolean;
};

const visitOf = (visit: SankeyVisit) => typeof visit === 'string' ? { item: visit } : { item: visit.item, part: visit.part };
const isPosition = (step: unknown) => Number.isSafeInteger(step) && (step as number) >= 1;

/** Checks and orders the input once. Nothing here depends on what the reader has split, extended or pinned. */
export function readSankey(spec: SankeySpec): SankeyInput {
  const itemOrder = new Map<string, number>();
  for (const { id } of spec.items) if (!itemOrder.has(id)) itemOrder.set(id, itemOrder.size);
  const excluded: SankeyExcluded = { value: 0, empty: 0, unknown: 0, step: 0 };
  const unknownItems = new Set<string>();
  const known = (visits: readonly { item: string }[]) => {
    const missing = visits.filter(({ item }) => !itemOrder.has(item));
    for (const { item } of missing) unknownItems.add(String(item));
    if (missing.length) excluded.unknown += 1;
    return missing.length === 0;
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
      const visits = steps.map(visitOf);
      if (!known(visits)) continue;
      const seen = new Map<string, number>();
      flows.push({ value, stops: visits.map((visit, column) => {
        const nth = (seen.get(visit.item) ?? 0) + 1;
        seen.set(visit.item, nth);
        return { ...visit, column, visit: nth };
      }) });
      longest = Math.max(longest, visits.length);
    }
    return { ...result, form: 'paths', arrangement: 'steps', flows, unknownItems: [...unknownItems], mixedSteps: false, columns: Array.from({ length: longest }, (_, i) => ({ step: i + 1 })) };
  }

  const moves: { from: ReturnType<typeof visitOf>; to: ReturnType<typeof visitOf>; step?: number; value: number }[] = [];
  for (const { from, to, value, step } of spec.totals ?? []) {
    if (!counted(value)) continue;
    if (step !== undefined && !isPosition(step)) { excluded.step += 1; continue; }
    const ends = { from: visitOf(from), to: visitOf(to) };
    if (known([ends.from, ends.to])) moves.push({ ...ends, step, value });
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

type Move = { from: { item: string }; to: { item: string }; step?: number };
type Arranged = { arrangement: SankeyArrangement; columns: { step?: number }[]; place: (move: Move, index: number) => [number, number] };

/** Only the steps the data names become columns, so a far step number does not open thousands of empty ones. */
function stepColumns(moves: readonly Move[]): Arranged {
  const steps = [...new Set(moves.flatMap(({ step = 1 }) => [step, step + 1]))].sort((a, b) => a - b);
  const column = new Map(steps.map((step, index) => [step, index]));
  return { arrangement: 'steps', columns: steps.map(step => ({ step })), place: ({ step = 1 }) => [column.get(step) ?? 0, column.get(step + 1) ?? 1] };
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
  if (layer.size < waiting.size) return { arrangement: 'ends', columns: [{}, {}], place: () => [0, 1] };
  const depth = Math.max(-1, ...layer.values()) + 1;
  return { arrangement: 'layers', columns: Array.from({ length: depth }, () => ({})), place: ({ from, to }) => [layer.get(from.item) ?? 0, layer.get(to.item) ?? 0] };
}

export type SankeyPart = { kind: 'named'; id: string } | { kind: 'none' } | { kind: 'other' };
export type SankeyNode = {
  key: string;
  column: number;
  /** `other`, `rest` (later steps) and `end` are the chart's own: they have no `item` and are never sent on. */
  kind: 'item' | 'other' | 'rest' | 'end';
  item?: string;
  /** Set while the item's node in this column is split. */
  part?: SankeyPart;
  splittable: boolean;
  value: number;
  /** Units that stop here, known only for ordered paths. */
  ended: number;
  /** Units by how many times their path had been at this item. Empty when the order is unknown. */
  visits: Map<number, number>;
  /** What a grouped node holds: item ids, or part ids of one item. */
  members: Map<string, number>;
};
export type SankeyLink = { key: string; source: string; target: string; value: number };
type Trace = { nodes: string[]; links: string[]; value: number; path: string };
export type SankeyGraph = {
  nodes: SankeyNode[];
  links: SankeyLink[];
  /** The item nodes as if none were split, by `nodeRef`: what a split node is joined back to. */
  wholes: ReadonlyMap<string, SankeyNode>;
  /** Units that enter the chart; for `ends`, all moves. The denominator of every share. */
  total: number;
  columns: { step?: number }[];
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

/** The key of an item's node in a column, split or not. */
export const nodeRef = (column: number, item: string | undefined) => JSON.stringify(['node', column, item]);
const ownKey = (column: number, kind: 'other' | 'rest' | 'end') => JSON.stringify([kind, column]);
const partKey = (column: number, item: string, part: SankeyPart) => JSON.stringify(['part', column, item, part.kind, part.kind === 'named' ? part.id : null]);
const add = <K>(map: Map<K, number>, key: K, value: number) => { map.set(key, (map.get(key) ?? 0) + value); };

export type SankeyLimits = {
  maxSteps: number; maxItems: number; minShare: number;
  isSplit: (node: { column: number; step?: number; item: string }) => boolean;
};

/**
 * Input → nodes keyed by (column, item). A flow only links a column to a later one, so whatever the data revisits, the drawn graph has
 * no cycle (ECharts throws on one).
 */
export function buildSankey(input: SankeyInput, { maxSteps, maxItems, minShare, isSplit }: SankeyLimits): SankeyGraph {
  const { flows, form, arrangement, itemOrder, columns } = input;
  const total = sankeyTotal(input);
  const shown = Math.min(columns.length, maxSteps, SANKEY_STEP_CEILING);
  const visible = (stop: Stop) => stop.column < shown;

  const values = through(flows, form, stop => visible(stop) ? stop.column : undefined, stop => stop.item);
  const grouped = new Map<number, Set<string>>();
  for (const [column, byItem] of values) {
    const { kept, remainder } = rankCategories([...byItem], { count: maxItems }, ([, value]) => value);
    const small = [...kept.filter(([, value]) => value < total * minShare), ...remainder];
    // A group of one would only hide a name.
    grouped.set(column, new Set(small.length > 1 ? small.map(([item]) => item) : []));
  }
  const isGrouped = (stop: Stop) => grouped.get(stop.column)?.has(stop.item) ?? false;
  const splitRefs = new Set<string>();
  const splittable = new Set<string>();
  for (const { stops } of flows) for (const stop of stops) {
    if (stop.part === undefined || !visible(stop) || isGrouped(stop)) continue;
    const ref = nodeRef(stop.column, stop.item);
    splittable.add(ref);
    if (isSplit({ column: stop.column, step: columns[stop.column]?.step, item: stop.item })) splitRefs.add(ref);
  }
  const keptParts = new Map<string, Set<string>>();
  for (const [ref, byPart] of through(flows, form, stop => splitRefs.has(nodeRef(stop.column, stop.item)) ? nodeRef(stop.column, stop.item) : undefined, stop => stop.part)) {
    const named = [...byPart].flatMap(([part, value]) => part === undefined ? [] : [[part, value] as const]);
    const { kept, remainder } = rankCategories(named, { count: maxItems }, ([, value]) => value);
    keptParts.set(ref, new Set((remainder.length === 1 ? named : kept).map(([part]) => part)));
  }
  const partOf = (stop: Stop): SankeyPart | undefined => {
    const ref = nodeRef(stop.column, stop.item);
    if (!splitRefs.has(ref)) return undefined;
    if (stop.part === undefined) return { kind: 'none' };
    return keptParts.get(ref)?.has(stop.part) ? { kind: 'named', id: stop.part } : { kind: 'other' };
  };

  const nodes = new Map<string, SankeyNode>();
  const wholes = new Map<string, SankeyNode>();
  const flowIn = new Map<string, number>();
  const flowOut = new Map<string, number>();
  const links = new Map<string, SankeyLink>();
  const paths = new Map<string, SankeyPathRow>();
  const node = (into: Map<string, SankeyNode>, key: string, fresh: Pick<SankeyNode, 'column' | 'kind' | 'item' | 'part'>) => {
    let found = into.get(key);
    if (!found) into.set(key, found = { key, splittable: splittable.has(key) || (fresh.item !== undefined && fresh.part !== undefined), value: 0, ended: 0, visits: new Map(), members: new Map(), ...fresh });
    return found;
  };
  let hidden: [number, number] | null = null;

  const traces = flows.flatMap(({ stops, value }): Trace[] => {
    const front = stops.filter(visible);
    if (!front.length) return [];
    const keys = front.map((stop, index) => {
      const ended = form === 'paths' && index === stops.length - 1 ? value : 0;
      const pass = (target: SankeyNode) => {
        target.value += value;
        target.ended += ended;
        if (stop.visit && target.kind === 'item') add(target.visits, stop.visit, value);
        add(index > 0 ? flowIn : flowOut, target.key, form === 'totals' ? value : 0);
        return target;
      };
      if (isGrouped(stop)) {
        const other = pass(node(nodes, ownKey(stop.column, 'other'), { column: stop.column, kind: 'other' }));
        add(other.members, stop.item, value);
        return other.key;
      }
      const base = { column: stop.column, kind: 'item', item: stop.item } as const;
      const ref = nodeRef(stop.column, stop.item);
      const whole = pass(node(wholes, ref, base));
      const part = partOf(stop);
      if (!part) { nodes.set(ref, whole); return ref; }
      const own = pass(node(nodes, partKey(stop.column, stop.item, part), { ...base, part }));
      if (part.kind === 'other' && stop.part !== undefined) add(own.members, stop.part, value);
      return own.key;
    });
    const beyond = form === 'paths' ? stops.length - shown : columns.length - shown;
    if (front.length < stops.length) {
      const rest = node(nodes, ownKey(shown, 'rest'), { column: shown, kind: 'rest' });
      rest.value += value;
      keys.push(rest.key);
      hidden = hidden ? [Math.min(hidden[0], beyond), Math.max(hidden[1], beyond)] : [beyond, beyond];
    }
    const path = form === 'paths' ? pathRow(paths, stops, value, partOf) : '';
    return [{ nodes: keys, links: [], value, path }];
  });

  if (form === 'totals') {
    // One total is only one side of a node: what arrives and what leaves are the same units, not two amounts to add.
    for (const target of new Set([...nodes.values(), ...wholes.values()])) {
      if (target.kind !== 'rest') target.value = Math.max(flowIn.get(target.key) ?? 0, flowOut.get(target.key) ?? 0);
      if (target.kind === 'other' || target.part?.kind === 'other') regroup(target, values, form, flows);
    }
  }
  // Where only some units stop, a stub carries them: a ribbon that thins without one reads as a loss. Where every unit stops, no ribbon leaves.
  for (const trace of traces) {
    const last = nodes.get(trace.nodes.at(-1) ?? '');
    if (!last || last.kind === 'rest' || last.ended === 0 || last.ended >= last.value * (1 - 1e-9)) continue;
    const end = node(nodes, ownKey(last.column + 1, 'end'), { column: last.column + 1, kind: 'end' });
    end.value += trace.value;
    trace.nodes.push(end.key);
  }
  for (const trace of traces) {
    trace.links = trace.nodes.slice(1).map((target, index) => {
      const source = trace.nodes[index] ?? '';
      const key = JSON.stringify(['flow', source, target]);
      const found = links.get(key) ?? { key, source, target, value: 0 };
      links.set(key, found);
      found.value += trace.value;
      return key;
    });
  }

  const rank = (n: SankeyNode) => n.kind === 'item' ? itemOrder.get(n.item ?? '') ?? 0 : itemOrder.size + ['other', 'rest', 'end'].indexOf(n.kind);
  return {
    nodes: [...nodes.values()].sort((a, b) => a.column - b.column || rank(a) - rank(b) || compareParts(a.part, b.part)),
    links: [...links.values()], wholes, total, columns, longest: columns.length, hidden, form, arrangement, traces, paths,
  };
}

/** Value by `outer` then `inner`. A total counts on the side it touches, and a node is the larger side. */
function through<O, I>(flows: readonly Flow[], form: SankeyInput['form'], outer: (stop: Stop) => O | undefined, inner: (stop: Stop) => I): Map<O, Map<I, number>> {
  const sides = [new Map<O, Map<I, number>>(), new Map<O, Map<I, number>>()] as const;
  for (const { stops, value } of flows) stops.forEach((stop, index) => {
    const column = outer(stop);
    if (column === undefined) return;
    const side = sides[form === 'totals' && index > 0 ? 1 : 0];
    const values = side.get(column) ?? new Map<I, number>();
    side.set(column, values);
    add(values, inner(stop), value);
  });
  for (const [column, arriving] of sides[1]) {
    const leaving = sides[0].get(column) ?? new Map<I, number>();
    sides[0].set(column, leaving);
    for (const [key, value] of arriving) leaving.set(key, Math.max(leaving.get(key) ?? 0, value));
  }
  return sides[0];
}

/** Members of a group in the totals form: each member is its larger side too. */
function regroup(target: SankeyNode, values: Map<number, Map<string, number>>, form: SankeyInput['form'], flows: readonly Flow[]) {
  const own = target.kind === 'other' ? values.get(target.column)
    : through(flows, form, stop => stop.column === target.column && stop.item === target.item ? 0 : undefined, stop => stop.part ?? '').get(0);
  for (const member of target.members.keys()) target.members.set(member, own?.get(member) ?? 0);
}

function pathRow(paths: Map<string, SankeyPathRow>, stops: readonly Stop[], value: number, partOf: (stop: Stop) => SankeyPart | undefined): string {
  const row = stops.map((stop): SankeyPathStop => ({ item: stop.item, step: stop.column + 1, ...(partOf(stop) && { part: stop.part ?? null }) }));
  const key = JSON.stringify(['path', ...row.map(({ item, part }) => part === undefined ? [item] : [item, part])]);
  const found = paths.get(key);
  if (found) found.value += value;
  else paths.set(key, { key, stops: row, value });
  return key;
}

const PART_ORDER = { named: 0, other: 1, none: 2 } as const;
function compareParts(a: SankeyPart | undefined, b: SankeyPart | undefined): number {
  if (!a || !b) return 0;
  if (a.kind === 'named' && b.kind === 'named') return a.id.localeCompare(b.id, undefined, { numeric: true });
  return PART_ORDER[a.kind] - PART_ORDER[b.kind];
}

function sankeyTotal({ flows, form, arrangement }: SankeyInput): number {
  const all = flows.reduce((sum, { value }) => sum + value, 0);
  if (form === 'paths' || arrangement === 'ends') return all;
  // Units that enter: at each node, what leaves beyond what arrived.
  const balance = new Map<string, number>();
  for (const { stops, value } of flows) stops.forEach((stop, index) => add(balance, nodeRef(stop.column, stop.item), index === 0 ? value : -value));
  return [...balance.values()].reduce((sum, value) => sum + Math.max(0, value), 0);
}

/** Distinct paths, largest first; equal values keep input order. */
export const sankeyPaths = (graph: SankeyGraph): SankeyPathRow[] => [...graph.paths.values()].sort((a, b) => b.value - a.value);

export type SankeyHighlight = { nodes: ReadonlySet<string>; /** Value of each ribbon that belongs to the highlight; the rest of the ribbon stays unlit. */ links: ReadonlyMap<string, number> };

/** The units that pass a node, a split item, a ribbon or a path, everywhere they go. Null when nothing drawn has that key. */
export function highlightSankey(graph: SankeyGraph, key: string): SankeyHighlight | null {
  const whole = graph.wholes.get(key);
  const targets = new Set(whole ? graph.nodes.filter(n => n.column === whole.column && n.item === whole.item).map(n => n.key) : [key]);
  const nodes = new Set<string>();
  const links = new Map<string, number>();
  for (const trace of graph.traces) {
    if (trace.path !== key && !trace.links.includes(key) && !trace.nodes.some(n => targets.has(n))) continue;
    for (const n of trace.nodes) nodes.add(n);
    for (const l of trace.links) add(links, l, trace.value);
  }
  return nodes.size ? { nodes, links } : null;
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
