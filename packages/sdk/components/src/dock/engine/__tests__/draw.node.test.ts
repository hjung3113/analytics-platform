import fc from 'fast-check';
import { expect, it } from 'vitest';
import { drawPx, drawTracks, splitLimits, type Limits } from '../draw';
import { resizeWeights } from '../edit';
import { readingOrder, type FreeNode, type Layout, type StackRow } from '../tree';
import fixtures from './main-dockview.fixtures.json';

const unconstrained: Limits = { minimum: 0, maximum: Infinity };
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const settings = {
  seed: Number(process.env.FC_SEED ?? 3548),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 1000),
};

it('rounds tracks independently and adjusts the last track first', () => {
  expect(drawTracks([1, 1, 1], 1000, Array(3).fill(unconstrained))).toEqual([333, 333, 334]);
  expect(drawTracks([1, 1, 1, 1], 1000, [
    unconstrained, { ...unconstrained, minimum: 400 }, unconstrained, { ...unconstrained, minimum: 110 },
  ])).toEqual([250, 400, 240, 110]);
});

it('uses further tracks when the last one reaches its maximum', () => {
  expect(drawTracks([1, 1, 1], 1000, [unconstrained, unconstrained, { minimum: 0, maximum: 330 }])).toEqual([333, 337, 330]);
});

it('matches the exact per-track rounding and clamping law', () => {
  const track = fc.record({
    weight: fc.integer({ min: 1, max: 500_000 }),
    minimum: fc.integer({ min: 0, max: 200 }),
    feasibleExtra: fc.integer({ min: 0, max: 240 }),
    slack: fc.integer({ min: 0, max: 160 }),
  });
  fc.assert(fc.property(fc.array(track, { minLength: 2, maxLength: 8 }), (tracks) => {
    const extent = tracks.reduce((total, item) => total + item.minimum + item.feasibleExtra, 0);
    const weights = tracks.map(({ weight }) => weight);
    const sum = weights.reduce((total, weight) => total + BigInt(weight), 0n);
    const limits = tracks.map(({ minimum, feasibleExtra, slack }) => ({ minimum, maximum: minimum + feasibleExtra + slack }));
    const expected = weights.map((weight, index) => {
      const { minimum, maximum } = limits[index]!;
      const nearest = Number((2n * BigInt(extent) * BigInt(weight) + sum) / (2n * sum));
      return Math.min(maximum, Math.max(minimum, nearest));
    });
    let delta = extent - expected.reduce((total, px) => total + px, 0);
    for (let i = expected.length - 1; i >= 0; i -= 1) {
      const { minimum, maximum } = limits[i]!;
      const px = expected[i]!;
      const change = Math.sign(delta) * Math.min(delta < 0 ? -delta : delta, delta < 0 ? px - minimum : maximum - px);
      expected[i] = px + change;
      delta -= change;
    }
    expect(drawTracks(weights, extent, limits)).toEqual(expected);
    expect(delta).toBe(0);
  }), settings);
});

it('keeps an exact reading order across independently weighted columns', () => {
  const column = (sizes: number[], first: string, second: string) => ({
    type: 'branch' as const, dir: 'column' as const, sizes, children: [group(first), group(second)],
  });
  const root: FreeNode = {
    type: 'branch', dir: 'row', sizes: [1, 1],
    children: [column([3, 9], 'a', 'c'), column([1, 3], 'b', 'd')],
  };
  expect(readingOrder(root).map((item) => item.active)).toEqual(['a', 'b', 'c', 'd']);
});

it('stores the full track vector when a constrained drag changes tracks outside the pair', () => {
  const limits = [unconstrained, { ...unconstrained, minimum: 400 }, unconstrained, unconstrained];
  const target = [250, 400, 200, 150];
  const edit = resizeWeights([1, 1, 1, 1], 1000, limits, target, { index: 0 });
  expect(edit.fallback).toBe(true);
  expect(drawTracks(edit.sizes, 1000, limits)).toEqual(target);
});

it('preserves unaffected weights when the original branch already draws the target', () => {
  const weights = [511, 1009, 37];
  const px = drawTracks(weights, 1000, Array(3).fill(unconstrained));
  expect(resizeWeights(weights, 1000, Array(3).fill(unconstrained), px, { index: 0 }).sizes).toBe(weights);
});

it('exactly reproduces feasible integer vectors', () => {
  const positive = fc.array(fc.integer({ min: 1, max: 300 }), { minLength: 2, maxLength: 8 });
  fc.assert(fc.property(positive, fc.integer({ min: 1, max: 2000 }), (target, weight) => {
    const extent = target.reduce((total, px) => total + px, 0);
    const limits = target.map(() => unconstrained);
    const sizes = target.map(() => weight);
    const edit = resizeWeights(sizes, extent, limits, target, { index: 0 });
    const rendered = drawTracks(edit.sizes, extent, limits);
    expect(rendered).toEqual(target);
    const total = rendered.reduce((sum, px) => sum + BigInt(px), 0n);
    expect(total).toBe(BigInt(extent));
  }), settings);
});

type RecordedTree =
  { type: string; panels?: string[]; panes?: string[]; active?: string; dir?: string; sizes?: number[]; children?: RecordedTree[] };

function savedWeights(node: RecordedTree): FreeNode {
  const panels = node.panels ?? node.panes;
  if (node.type === 'group' && panels && node.active) return { type: 'group', panels, active: node.active };
  if (node.type !== 'branch' || (node.dir !== 'row' && node.dir !== 'column') || !node.sizes || !node.children) {
    throw new Error('Invalid recorded tree');
  }
  return { type: 'branch', dir: node.dir,
    sizes: node.sizes.map((size) => Math.max(1, Math.floor(size * 10_000 + 0.5))),
    children: node.children.map(savedWeights) };
}

function geometry(layout: Layout, box: number[], minWidth: number, minHeight: number) {
  return drawPx(layout, { width: box[0]!, height: box[1]! }, () => ({
    width: { minimum: minWidth, maximum: Infinity }, height: { minimum: minHeight, maximum: Infinity },
  }), 6).groups.map(({ group, box }) => ({ panels: group.panels, active: group.active, ...box }));
}

it('matches the pinned Dockview recordings at all workspace and board boxes', () => {
  const mismatches: unknown[] = [];
  function compare(fixture: string, layout: Layout, boxes: typeof fixtures.board[number]['boxes'], minWidth: number, minHeight: number) {
    for (const { box, groups } of boxes) {
      const next = geometry(layout, box, minWidth, minHeight);
      expect(next.map((group) => group.panels)).toEqual(groups.map((group) => group.panels));
      for (const [index, main] of groups.entries()) {
        const candidate = next[index]!;
        if (main.width !== candidate.width || main.height !== candidate.height || main.active !== candidate.active) {
          mismatches.push({ fixture, box, group: main.panels, main, candidate });
        }
      }
    }
  }

  for (const [index, fixture] of fixtures.workspace.entries()) {
    const read = fixture.reads.find((read) => read.boxes);
    if (!read?.boxes) throw new Error('Missing baseline viewport');
    const root = savedWeights(read.expected.layout);
    const heights = 'rows' in read.expected ? read.expected.rows : undefined;
    const nodes = root.type === 'branch' && root.dir === 'column' ? root.children : [root];
    const layout: Layout = heights ? {
      mode: 'stack', rows: nodes.map((node, at) => ({ node: node as StackRow['node'], px: heights[at] })),
    } : { mode: 'fit', root };
    compare(`workspace ${index} ${fixture.tags.join(',')}`, layout, read.boxes, 240, 160);
  }

  for (const [index, fixture] of fixtures.board.entries()) {
    compare(`board ${index}`, { mode: 'fit', root: savedWeights(fixture.expected.sheets[0]!.tree) }, fixture.boxes, 340, 162);
  }
  expect(mismatches).toEqual([]);
});

it.each(fixtures.gap.map((record, index) => ({ ...record, count: index + 1 })))(
  'draws the recorded stack row tracks for $count rows',
  ({ px, count, main, compensated }) => {
    const layout: Layout = {
      mode: 'stack', rows: px.map((height, index) => ({ node: group(String(index)), px: height })),
    };
    const drawn = geometry(layout, [1280, 720], 240, 160).map(({ height }) => height);
    expect(drawn).toEqual(count <= 3 ? compensated : main);
  },
);

it('places separator boundaries at the midpoint of the visible gap', () => {
  const root: FreeNode = { type: 'branch', dir: 'row', sizes: [1, 1], children: [group('a'), group('b')] };
  const { groups, splits } = drawPx({ mode: 'fit', root }, { width: 1000, height: 720 }, undefined, 6);
  const [left, right] = groups;
  expect(splits[0]?.boundaries).toEqual([(left!.box.x + left!.box.width + right!.box.x) / 2]);
});

it('derives nested sash limits along both axes', () => {
  const inner = { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1], children: [group('a'), group('b')] };
  const tree = { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1], children: [inner, group('c')] };
  const constraint = ({ active }: { active: string }) => {
    const base = ['a', 'b', 'c'].indexOf(active) + 1;
    return { width: { minimum: base * 10, maximum: 100 - base },
      height: { minimum: base * 20, maximum: 200 - base } };
  };
  expect(splitLimits(tree, constraint)).toEqual([{ minimum: 20, maximum: 98 }, { minimum: 30, maximum: 97 }]);
  expect(splitLimits(inner, constraint)).toEqual([{ minimum: 20, maximum: 199 }, { minimum: 40, maximum: 198 }]);
});

it('reports separator paths and finite descendant limits in deeply nested fits', () => {
  const deep = { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1], children: [group('a'), group('b')] };
  const middle = { type: 'branch' as const, dir: 'column' as const, sizes: [1, 1], children: [deep, group('c')] };
  const root = { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1], children: [middle, group('d')] };
  const layout = { mode: 'fit' as const, root };
  const box = { width: 800, height: 600 };
  const finite = { minimum: 20, maximum: 120 };
  const dimensions = { width: finite, height: finite };
  const expectedPaths = [[], [0], [0, 0]];
  expect(drawPx(layout, box).splits.map(split => split.path)).toEqual(expectedPaths);
  const splits = drawPx(layout, box, ({ active }) => active === 'c'
    ? { ...dimensions, width: { minimum: 10, maximum: 270 } } : dimensions).splits;
  expect(splits.map(split => split.path)).toEqual(expectedPaths);
  expect(splits.map(split => split.axis)).toEqual(['width', 'height', 'width']);
  expect(splits[0]?.limits).toEqual([{ minimum: 40, maximum: 240 }, finite]);
});

it('draws mixed stack rows against the viewport and keeps the nested path of a sole row', () => {
  const box = { width: 800, height: 720 };
  const mixed = drawPx({ mode: 'stack', rows: [{ node: group('a'), px: 300 }, { node: group('b') }] }, box);
  expect(mixed.splits.map(({ path, tracks }) => ({ path, tracks }))).toEqual([{ path: [], tracks: [718, 2] }]);
  const node = { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1], children: [group('a'), group('b')] };
  const sole = drawPx({ mode: 'stack', rows: [{ node, px: 480 }] }, box);
  expect(sole.splits.map(({ path, tracks }) => ({ path, tracks }))).toEqual([{ path: [0], tracks: [400, 400] }]);
  expect(sole.groups.map(({ box: area }) => area.height)).toEqual([480, 480]);
});
