import type { SankeyGraph, SankeyNode } from './sankeyModel';

/** Every label is one line; the parts of a split node have a line above them with the name of the whole item. */
export const SANKEY_LABEL = { line: 15, gap: 2 } as const;
const PART_GAP = 2;
/** Free px between nodes, between their labels, and the height each label counts for. */
type Spacing = { node: number; label: number; line: number };
const ROOMY: Spacing = { node: 12, label: SANKEY_LABEL.gap, line: SANKEY_LABEL.line };
/** A height that cannot grow: nodes stand closer, and where labels still do not fit, there is room for one name in two to four. */
const TIGHT: readonly Spacing[] = [1, 2, 3, 4].map(names => ({ node: names < 4 ? 4 : 1, label: 0, line: SANKEY_LABEL.line / names }));
/** Least height of the fullest column: below it ribbons are too thin to compare, so the plot scrolls instead. */
const MIN_FLOW = 96;
/** The same where the height cannot grow. */
const TIGHT_FLOW = 24;
const FIT_STEPS = 40;
/** Kept free where a node can be split: its name line and the gaps between a few parts. */
const SPLIT_ROOM = 24;

export type Box = { y: number; height: number };
/** Room a ribbon needs in a column it passes without stopping. */
type Lane = { lane: string; value: number };
type Entry = SankeyNode | Lane;
export type SankeyLayout = {
  /** px per unit. */
  scale: number;
  /** At least the asked height; more when the labels need it. */
  height: number;
  nodes: ReadonlyMap<string, Box>;
  /** Box around the parts of each split node, and the middle of its name line above. */
  groups: (Box & { key: string; column: number; name: number })[];
};

/**
 * Places nodes top down in declared order at one scale. ECharts keeps one gap for every pair and rescales the whole chart when a column
 * gains nodes. Here the scale is the one the chart has with nothing split, with room kept for a split, so splitting a node moves its own
 * column and nothing else; only a split that needs more than that room lowers the scale. `layers` alone has ribbons longer than one column:
 * each keeps a lane in the columns between, and as an item stands in one column only, columns there follow their inflow instead.
 *
 * `bounded`: the plot stands in a panel of the asked height, where a taller drawing would be cut at the edge. Names are thinned there
 * (`chartTextFit.ts`) before the drawing grows.
 */
export function layoutSankey(graph: SankeyGraph, asked: number, { bounded = false } = {}): SankeyLayout {
  const columns: Entry[][] = graph.arrangement === 'layers' ? layered(graph) : byColumn(graph.nodes);
  const joined = columns.map(column => [...new Set(column.flatMap(entry => {
    if ('lane' in entry || !entry.part) return [entry];
    const whole = graph.wholes.get(entry.ref ?? '');
    return whole ? [whole] : [];
  }))]);
  const fullest = Math.max(0, ...columns.map(nodes => nodes.reduce((sum, n) => sum + n.value, 0)));
  if (!fullest) return { scale: 0, height: asked, nodes: new Map(), groups: [] };
  const roomy = Math.ceil(needed(columns, MIN_FLOW / fullest));
  if (bounded && roomy > asked) return tightLayout(columns, fullest, asked);
  const height = Math.max(asked, roomy);
  const room = graph.nodes.some(node => node.parts === 'splittable') ? SPLIT_ROOM : 0;
  const scale = Math.min(fit(columns, height, height / fullest), fit(joined, height - room, height / fullest));
  return { scale, height, ...collect(columns.map(nodes => place(nodes, scale))) };
}

/** Each column takes the widest spacing its own nodes allow, so a column of two keeps its names beside a column of nine. */
function tightLayout(columns: readonly Entry[][], fullest: number, asked: number): SankeyLayout {
  const least = TIGHT_FLOW / fullest;
  const spacings = columns.map(nodes => TIGHT.find(spacing => place(nodes, least, spacing).end <= asked) ?? TIGHT.at(-1));
  const height = Math.max(asked, Math.ceil(needed(columns, least, spacings)));
  const scale = fit(columns, height, height / fullest, spacings);
  return { scale, height, ...collect(columns.map((nodes, column) => place(nodes, scale, spacings[column]))) };
}

const collect = (placed: readonly ReturnType<typeof place>[]) => ({ nodes: new Map(placed.flatMap(({ boxes }) => boxes)), groups: placed.flatMap(({ groups }) => groups) });

/**
 * The nodes of a column left without a name: from the largest down, the earlier of two equal ones first, a name stays where it overlaps none
 * that stayed. `from` is the room from which on a name is written, 0 for one that always is: a name that needs more room comes after all that need
 * less, so it takes a free place only. One that is never written (`Infinity`) takes none.
 */
export function thinned(boxes: readonly (readonly [string, Box])[], from: (key: string) => number): string[] {
  const apart = SANKEY_LABEL.line - 1e-6;
  /** The middles of the names that stayed, by the strip they are in: a strip holds one at most, so only the strips beside it can hold an overlap. */
  const kept = new Map<number, number>();
  const ordered = boxes.map(([key, box]) => ({ key, box, room: from(key) })).sort((a, b) => a.room === b.room ? b.box.height - a.box.height : a.room - b.room);
  return ordered.flatMap(({ key, box: { y, height }, room }) => {
    const middle = y + height / 2;
    const strip = Math.floor(middle / apart);
    if ([strip - 1, strip, strip + 1].some(near => Math.abs((kept.get(near) ?? Infinity) - middle) < apart) || room === Infinity) return [key];
    kept.set(strip, middle);
    return [];
  });
}

function byColumn(nodes: readonly SankeyNode[]): SankeyNode[][] {
  const columns: SankeyNode[][] = [];
  for (const node of nodes) (columns[node.column] ??= []).push(node);
  return columns.filter(Boolean);
}

/** Nodes and lanes of each column, ordered by the middle of what flows into them. The parts of a split node count as one, so splitting reorders nothing. */
function layered(graph: SankeyGraph): Entry[][] {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const unit = (entry: Entry) => 'lane' in entry ? entry.lane : entry.part ? entry.ref ?? entry.key : entry.key;
  const columns: Entry[][] = byColumn(graph.nodes);
  const inflow = new Map<string, Map<string, number>>();
  const flow = (from: string, to: string, value: number) => {
    const sources = inflow.get(to) ?? new Map<string, number>();
    inflow.set(to, sources.set(from, (sources.get(from) ?? 0) + value));
  };
  const lanes = new Map<string, Lane>();
  for (const { source, target, value } of graph.links) {
    const [from, to] = [nodes.get(source), nodes.get(target)];
    if (!from || !to) continue;
    let previous = unit(from);
    for (let column = from.column + 1; column < to.column; column += 1) {
      const key = JSON.stringify(['lane', column, unit(from), unit(to)]);
      const lane = lanes.get(key) ?? { lane: key, value: 0 };
      if (!lanes.has(key)) { lanes.set(key, lane); columns[column]?.push(lane); }
      lane.value += value;
      flow(previous, key, value);
      previous = key;
    }
    flow(previous, unit(to), value);
  }
  const middles = new Map<string, number>();
  return columns.map(column => {
    const weight = (entry: Entry) => {
      const sources = [...inflow.get(unit(entry)) ?? []];
      const total = sources.reduce((sum, [, value]) => sum + value, 0);
      return total ? sources.reduce((sum, [source, value]) => sum + (middles.get(source) ?? 0) * value, 0) / total : 0;
    };
    const ordered = column.map(entry => ({ entry, at: weight(entry) })).sort((a, b) => a.at - b.at).map(({ entry }) => entry);
    const sizes = new Map<string, number>();
    for (const entry of ordered) sizes.set(unit(entry), (sizes.get(unit(entry)) ?? 0) + entry.value);
    let end = 0;
    for (const [key, size] of sizes) { middles.set(key, end + size / 2); end += size; }
    return ordered;
  });
}

const needed = (columns: readonly Entry[][], scale: number, spacings?: readonly (Spacing | undefined)[]) => Math.max(...columns.map((nodes, column) => place(nodes, scale, spacings?.[column]).end));

/** The largest scale up to `high` at which every column fits `height`. */
function fit(columns: readonly Entry[][], height: number, high: number, spacings?: readonly (Spacing | undefined)[]): number {
  if (needed(columns, high, spacings) <= height) return high;
  let low = 0;
  for (let i = 0; i < FIT_STEPS; i += 1) {
    const middle = (low + high) / 2;
    if (needed(columns, middle, spacings) <= height) low = middle; else high = middle;
  }
  return low;
}

function place(nodes: readonly Entry[], scale: number, spacing: Spacing = ROOMY) {
  const boxes: [string, Box][] = [];
  const groups: SankeyLayout['groups'] = [];
  let bottom = -spacing.node;
  let labelBottom = -spacing.label;
  /** Where the last label ends when its name is drawn: the name line of a split item is never thinned, so it stays clear of it. */
  let nameBottom = -spacing.label;
  let open: string | null = null;
  for (const node of nodes) {
    const height = node.value * scale;
    if ('lane' in node) {
      bottom += spacing.node + height;
      open = null;
      continue;
    }
    const key = node.part ? node.ref ?? null : null;
    const inside = key !== null && key === open;
    const above = key !== null && !inside ? SANKEY_LABEL.line : 0;
    const free = inside ? PART_GAP : spacing.node;
    const [before, line] = above ? [nameBottom, SANKEY_LABEL.line] : [labelBottom, spacing.line];
    // The name line stands on top of a first part taller than itself, and around the middle of a lower one.
    const centred = (line - height) / 2;
    const y = Math.max(bottom + free + above, before + (inside ? 0 : spacing.label) + above + (above ? Math.max(0, centred) : centred));
    boxes.push([node.key, { y, height }]);
    bottom = y + height;
    labelBottom = y + (height + spacing.line) / 2;
    nameBottom = y + (height + SANKEY_LABEL.line) / 2;
    const group = groups.at(-1);
    if (inside && group) group.height = bottom - group.y;
    else if (key !== null) groups.push({ key, column: node.column, y, height, name: Math.min(y, y + (height - SANKEY_LABEL.line) / 2) - SANKEY_LABEL.line / 2 });
    open = key;
  }
  return { boxes, groups, end: Math.max(bottom, labelBottom) };
}
