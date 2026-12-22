import type { SankeyGraph, SankeyNode } from './sankeyModel';
import { nodeRef } from './sankeyModel';

/** A node's label is a name line and a value line; a part of a split node has one line, under a name line for the whole item. */
export const SANKEY_LABEL = { line: 15, gap: 2 } as const;
const NODE_GAP = 12;
const PART_GAP = 2;
/** Least height of the fullest column: below it ribbons are too thin to compare, so the plot scrolls instead. */
const MIN_FLOW = 96;
const FIT_STEPS = 40;
/** Kept free where a node can be split: its name line and the gaps between a few parts. */
const SPLIT_ROOM = 24;

type Box = { y: number; height: number };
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
 */
export function layoutSankey(graph: SankeyGraph, asked: number): SankeyLayout {
  const columns: Entry[][] = graph.arrangement === 'layers' ? layered(graph) : byColumn(graph.nodes);
  const joined = columns.map(column => [...new Set(column.flatMap(entry => {
    if ('lane' in entry || !entry.part) return [entry];
    const whole = graph.wholes.get(nodeRef(entry.column, entry.item));
    return whole ? [whole] : [];
  }))]);
  const fullest = Math.max(0, ...columns.map(nodes => nodes.reduce((sum, n) => sum + n.value, 0)));
  if (!fullest) return { scale: 0, height: asked, nodes: new Map(), groups: [] };
  const height = Math.max(asked, Math.ceil(needed(columns, MIN_FLOW / fullest)));
  const room = graph.nodes.some(node => node.splittable) ? SPLIT_ROOM : 0;
  const scale = Math.min(fit(columns, height, height / fullest), fit(joined, height - room, height / fullest));
  const placed = columns.map(nodes => place(nodes, scale));
  return { scale, height, nodes: new Map(placed.flatMap(column => column.boxes)), groups: placed.flatMap(column => column.groups) };
}

function byColumn(nodes: readonly SankeyNode[]): SankeyNode[][] {
  const columns: SankeyNode[][] = [];
  for (const node of nodes) (columns[node.column] ??= []).push(node);
  return columns.filter(Boolean);
}

/** Nodes and lanes of each column, ordered by the middle of what flows into them. The parts of a split node count as one, so splitting reorders nothing. */
function layered(graph: SankeyGraph): Entry[][] {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const unit = (entry: Entry) => 'lane' in entry ? entry.lane : entry.part ? nodeRef(entry.column, entry.item) : entry.key;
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

const needed = (columns: readonly Entry[][], scale: number) => Math.max(...columns.map(nodes => place(nodes, scale).end));

/** The largest scale up to `high` at which every column fits `height`. */
function fit(columns: readonly Entry[][], height: number, high: number): number {
  if (needed(columns, high) <= height) return high;
  let low = 0;
  for (let i = 0; i < FIT_STEPS; i += 1) {
    const middle = (low + high) / 2;
    if (needed(columns, middle) <= height) low = middle; else high = middle;
  }
  return low;
}

function place(nodes: readonly Entry[], scale: number) {
  const boxes: [string, Box][] = [];
  const groups: SankeyLayout['groups'] = [];
  let bottom = -NODE_GAP;
  let labelBottom = -SANKEY_LABEL.gap;
  let open: string | null = null;
  for (const node of nodes) {
    const height = node.value * scale;
    if ('lane' in node) {
      bottom += NODE_GAP + height;
      open = null;
      continue;
    }
    const label = node.part ? SANKEY_LABEL.line : SANKEY_LABEL.line * 2;
    const key = node.part ? nodeRef(node.column, node.item) : null;
    const inside = key !== null && key === open;
    const above = key !== null && !inside ? SANKEY_LABEL.line : 0;
    const free = inside ? PART_GAP : NODE_GAP;
    const y = Math.max(bottom + free + above, labelBottom + (inside ? 0 : SANKEY_LABEL.gap) + above + (label - height) / 2);
    boxes.push([node.key, { y, height }]);
    bottom = y + height;
    labelBottom = y + (height + label) / 2;
    const group = groups.at(-1);
    if (inside && group) group.height = bottom - group.y;
    else if (key !== null) groups.push({ key, column: node.column, y, height, name: Math.min(y, y + (height - label) / 2) - SANKEY_LABEL.line / 2 });
    open = key;
  }
  return { boxes, groups, end: Math.max(bottom, labelBottom) };
}
