import { roundProduct, sumWeights } from './shares';
import type { FreeGroup, FreeNode, Layout } from './tree';

export type Limits = { minimum: number; maximum: number };
type Dimensions = { width: number; height: number };
type Box = Dimensions & { x: number; y: number };
type Axis = keyof Dimensions;
type Constraints = Record<Axis, Limits>;
type ConstraintsOf = (group: FreeGroup) => Constraints;

const unconstrained: Limits = { minimum: 0, maximum: Infinity };
const clamp = (px: number, { minimum, maximum }: Limits) => Math.max(minimum, Math.min(maximum, px));

/** Dockview 8.10.0 Splitview.layout and distributeEmptySpace (dockview-core.js:1643,1661). */
export function drawTracks(weights: readonly number[], extent: number, limits: readonly Limits[]): number[] {
  const total = sumWeights(weights);
  if (weights.length && total <= 0) throw new RangeError('dock: invalid track weights');
  const integerExtent = Number.isInteger(extent);
  let assigned = 0;
  const tracks = weights.map((weight, index) => {
    const limit = limits[index];
    if (!limit) throw new RangeError('dock: missing track limit');
    const px = integerExtent
      ? roundProduct(extent, weight, total)
      : Math.floor(extent * weight / total + 0.5);
    const track = clamp(px, limit);
    assigned += track;
    return track;
  });
  let remaining = extent - assigned;
  for (let index = tracks.length - 1; index >= 0 && remaining !== 0; index -= 1) {
    const track = tracks[index];
    const limit = limits[index];
    if (track === undefined || !limit) throw new RangeError('dock: missing track or limit');
    const resized = clamp(track + remaining, limit);
    tracks[index] = resized;
    remaining -= resized - track;
  }
  return tracks;
}

type Measured = { limits: Constraints; children: Measured[] };

function measure(node: FreeNode, constraintsOf: ConstraintsOf): Measured {
  if (node.type === 'group') return { limits: constraintsOf(node), children: [] };
  const children = node.children.map((child) => measure(child, constraintsOf));
  const axis = node.dir === 'row' ? 'width' : 'height';
  function limitsFor(forAxis: Axis): Limits {
    let minimum = 0;
    let maximum = forAxis === axis ? 0 : Infinity;
    for (const { limits } of children) {
      const child = limits[forAxis];
      minimum = forAxis === axis ? minimum + child.minimum : Math.max(minimum, child.minimum);
      maximum = forAxis === axis ? maximum + child.maximum : Math.min(maximum, child.maximum);
    }
    return { minimum, maximum };
  }
  return { children, limits: { width: limitsFor('width'), height: limitsFor('height') } };
}

export function splitLimits(node: Extract<FreeNode, { type: 'branch' }>, constraintsOf: ConstraintsOf): Limits[] {
  const axis = node.dir === 'row' ? 'width' : 'height';
  return node.children.map(child => measure(child, constraintsOf).limits[axis]);
}

type Split = { path: number[]; axis: Axis; tracks: number[]; boundaries: number[]; limits: Limits[] };
type Drawing = { groups: { group: FreeGroup; box: Box }[]; splits: Split[] };

export function drawPx(
  layout: Layout,
  dimensions: Dimensions,
  constraintsOf?: ConstraintsOf,
  gap = 0,
): Drawing {
  const groups: Drawing['groups'] = [];
  const splits: Split[] = [];

  function place(nodes: FreeNode[], tracks: number[], limits: Limits[], axis: Axis, box: Box, path: number[], measured?: Measured[]): void {
    const boundaries: number[] = [];
    splits.push({ path, axis, tracks, boundaries, limits });
    if (nodes.length === 0) return;
    const reduction = gap * (nodes.length - 1) / nodes.length;
    const horizontal = axis === 'width';
    const coordinate = horizontal ? box.x : box.y;
    let prefix = 0;
    for (const [index, child] of nodes.entries()) {
      const track = tracks[index];
      if (track === undefined) throw new RangeError('dock: missing drawn track');
      const start = coordinate + prefix + gap * index / nodes.length;
      const area = horizontal ? { x: start, y: box.y, width: track - reduction, height: box.height }
        : { x: box.x, y: start, width: box.width, height: track - reduction };
      if (child.type === 'group') groups.push({ group: child, box: area });
      else walk(child, area, [...path, index], measured?.[index]);
      prefix += track;
      if (index < nodes.length - 1) boundaries.push(coordinate + prefix + gap * (index + 0.5) / nodes.length - reduction / 2);
    }
  }

  function walk(node: FreeNode, box: Box, path: number[], measured?: Measured): void {
    if (node.type === 'group') {
      groups.push({ group: node, box });
      return;
    }
    const axis = node.dir === 'row' ? 'width' : 'height';
    const children = measured?.children;
    const limits = children ? children.map(child => child.limits[axis]) : Array<Limits>(node.children.length).fill(unconstrained);
    place(node.children, drawTracks(node.sizes, box[axis], limits), limits, axis, box, path, children);
  }

  const box = { x: 0, y: 0, ...dimensions };
  if (layout.mode === 'fit') {
    walk(layout.root, box, [], constraintsOf && measure(layout.root, constraintsOf));
  } else {
    const first = layout.rows[0];
    if (!first) {
      place([], [], [], 'height', box, []);
      return { groups, splits };
    }
    if (layout.rows.length === 1) {
      walk(first.node, { ...box, height: first.px ?? box.height }, [0], constraintsOf && measure(first.node, constraintsOf));
      return { groups, splits };
    }
    const nodes = layout.rows.map(row => row.node);
    const children = constraintsOf ? nodes.map(node => measure(node, constraintsOf)) : undefined;
    const limits = children ? children.map(child => child.limits.height) : Array<Limits>(nodes.length).fill(unconstrained);
    const heights = layout.rows.map((row, index) => {
      if (row.px !== undefined) return row.px;
      const limit = limits[index];
      if (!limit) throw new RangeError('dock: missing row limit');
      return limit.minimum;
    });
    const gaps = (nodes.length - 1) * gap;
    const fixed = layout.rows.every((row) => row.px !== undefined);
    const extent = fixed ? sumWeights(heights) + gaps : box.height;
    // Dockview rounds fractional tracks, so fixed rows get whole ones: up to three rows the gap pixels that do not divide go one each to the
    // first rows (every row within 1px of its height). Four or more rows that do not divide retain the released projection (#3531).
    const share = Math.floor(gaps / nodes.length);
    const tracks = fixed && (gaps % nodes.length === 0 || nodes.length < 4)
      ? heights.map((height, index) => height + share + (index < gaps % nodes.length ? 1 : 0))
      : drawTracks(heights.map((height) => Math.max(1, height)), extent, limits);
    place(nodes, tracks, limits, 'height', { ...box, height: extent }, [], children);
  }
  return { groups, splits };
}
