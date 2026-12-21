import { expect, it } from 'vitest';
import { drawPx, drawTracks } from '../draw';
import { insert, insertDrop, removePanels, resizeLayout, resizePair, resizeWeights } from '../edit';
import { CAP, FULL, sumWeights } from '../shares';
import { isValidTree, type FreeBranch, type FreeGroup, type Layout, flattenChild, type FreeNode } from '../tree';
import { normalizeTree } from '../normalize';

// Resize and insert boundaries
{
const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
const row = (sizes: number[], ...children: FreeGroup[]): FreeBranch & { dir: 'row' } => ({ type: 'branch', dir: 'row', sizes, children });
const half = { ofTarget: FULL / 2 };

it('rejects incompatible stack and slot insertions without changing the layout or shares', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const fit: Layout = { mode: 'fit', root: a };
  const stack: Layout = { mode: 'stack', rows: [{ node: a }] };
  const split = row([1, 1], b, c);
  const tab = { panels: ['b'], path: [], index: 1, tab: { group: ['a', 'b'], at: 1 } };
  const fixed = { panels: ['b'], path: [], index: 1, share: { px: 400 } };
  expect(insert(fit, split, { slot: tab, path: [], row: 0, index: 1 }, half)).toEqual({ layout: fit, rebased: false });
  expect(insert(fit, b, { below: 0 }, half)).toEqual({ layout: fit, rebased: false });
  expect(insert(stack, { ...split, dir: 'column' }, { rowAt: 1 }, half)).toEqual({ layout: stack, rebased: false });
  expect(insert(fit, b, { slot: fixed, below: 1 }, half)).toEqual({ layout: fit, rebased: false });
  expect(insert(stack, b, { slot: tab, below: 1 }, half)).toEqual({ layout: stack, rebased: false });
  const invalidShare = { panels: ['b'], path: [], index: 1, share: { w: 1, of: 2 }, branch: row([1, 1], a, b) };
  expect(insert(stack, b, { slot: invalidShare, below: 1 }, half)).toEqual({ layout: stack, rebased: false });
});

it('uses the first path segment as the stack row and resizes only its addressed branch', () => {
  const layout: Layout = { mode: 'stack', rows: [{ node: group('a'), px: 230 }, {
    node: row([1, 1], group('b'), group('c')),
    px: 440,
  }] };
  expect(resizeLayout(layout, [], [20, 80])).toEqual({ layout, rebased: false });
  const result = resizeLayout(layout, [1], [20, 80]);
  expect(result.layout).toEqual({ ...layout, rows: [
    layout.rows[0], { ...layout.rows[1], node: row([40, 160], group('b'), group('c')) },
  ] });
});

it('leaves a captured flatten slot unapplied when the flattened track no longer exists', () => {
  const sibling = row([1, 1], group('c'), group('d'));
  const start: Layout = { mode: 'fit', root: {
    type: 'branch', dir: 'row', sizes: [1, 1], children: [group('a'), {
      type: 'branch', dir: 'column', sizes: [1, 1], children: [group('b'), sibling],
    }],
  } };
  const { slots } = removePanels(start, new Set(['b']));
  const edited: Layout = { mode: 'fit', root: row([1, 1], group('a'), group('e')) };
  const slot = slots.find((slot) => 'flatten' in slot && slot.flatten);
  if (!slot || !('flatten' in slot)) throw new Error('expected a captured flatten slot');
  expect(insert(edited, group('b'), { slot: { ...slot, flattenAt: 2 }, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: edited, rebased: false });
});

it('rejects an unknown panel, repeated id and invalid node kind in an otherwise valid tree', () => {
  const allowed = new Set(['a', 'b']);
  expect(isValidTree(row([1, 1], group('a'), group('b')), allowed)).toBe(true);
  expect(isValidTree(row([1, 1], group('a'), group('c')), allowed)).toBe(false);
  expect(isValidTree(row([1, 1], group('a'), group('a')), allowed)).toBe(false);
  expect(isValidTree({ ...row([1, 1], group('a'), group('b')), type: 'other' }, allowed)).toBe(false);
});

it('preserves weights when a resize reports an invalid extent, pixel vector or constraint violation', () => {
  const weights = [2, 3, 5];
  const limits = [{ minimum: 1, maximum: 30 }, { minimum: 17, maximum: 39 }, { minimum: 12, maximum: 99 }];
  const original = { sizes: weights, fallback: false, rebased: false };
  for (const [extent, px] of [
    [0, [0, 0, 0]], [CAP + 1, [20, 30, CAP - 49]], [100, [20, 30.5, 49.5]], [100, [20, 16, 64]],
    [100, [20, 40, 40]], [101, [20, 30, 50]], [100, [50, 50]], [100, [30, 30, 40, 0]],
  ] as const) {
    expect(resizeWeights(weights, extent, limits, px, { index: 0 })).toEqual(original);
  }
});

it('keeps valid boundary pixels and uses the full vector when a pair cannot explain the drag', () => {
  const weights = [20, 30, 50];
  const limits = [{ minimum: 1, maximum: 30 }, { minimum: 17, maximum: 39 }, { minimum: 12, maximum: 99 }];
  const vector = [30, 39, 31];
  for (const pair of [undefined, { index: -1 }, { index: 0 }, { index: 2 }]) {
    const edited = resizeWeights(weights, 100, limits, vector, pair);
    expect(edited).toEqual({ sizes: [60, 78, 62], fallback: true, rebased: false });
    expect(drawTracks(edited.sizes, 100, limits)).toEqual(vector);
  }
  expect(resizeWeights([2, 5], 7, [{ minimum: 0, maximum: 7 }, { minimum: 0, maximum: 7 }], [0, 7]))
    .toEqual({ sizes: [1, 14], fallback: true, rebased: false });
  const unbounded = [{ minimum: 0, maximum: Infinity }, { minimum: 0, maximum: Infinity }];
  expect(resizeWeights([1, 1], CAP / 2, unbounded, [1, CAP / 2 - 1]))
    .toEqual({ sizes: [2, CAP - 2], fallback: true, rebased: false });
  expect(resizeWeights([1, 1], CAP / 2 + 1, unbounded, [1, CAP / 2]))
    .toEqual({ sizes: [1, CAP / 2], fallback: true, rebased: false });
});

it('resizes a pair without touching other siblings even when the legal pair range is one pixel', () => {
  const weights = [1, 3, 8];
  expect(resizePair(weights, 0, 20, [3, 1])).toEqual([3, 1, 8]);
  expect(resizePair(weights, 0, 1, [0, 0])).toEqual([2, 2, 8]);
  const limits = Array.from({ length: 3 }, () => ({ minimum: 0, maximum: Infinity }));
  expect(resizeWeights([20, 30, 50], 50, limits, [6, 19, 25], { index: 0 }))
    .toEqual({ sizes: [12, 38, 50], fallback: false, rebased: false });
});

it('keeps exactly cap-sized insertions and one-unit siblings without unnecessary rebasing', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const start: Layout = { mode: 'fit', root: row([CAP / 4, CAP / 4], a, b) };
  expect(insert(start, c, { root: 'right' }, half)).toEqual({
    layout: { mode: 'fit', root: row([CAP / 4, CAP / 4, CAP / 2], a, b, c) }, rebased: false,
  });
  const tiny: Layout = { mode: 'fit', root: row([CAP / 2 - 1, 1], a, b) };
  expect(insert(tiny, c, { panelId: 'b', position: 'right' }, half)).toEqual({
    layout: { mode: 'fit', root: row([CAP - 2, 1, 1], a, b, c) }, rebased: false,
  });
});

it('retains the untouched stack row and saved track height during a native split drop', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const untouched = { node: group('other'), px: 210 };
  const original: Layout = { mode: 'stack', rows: [untouched, { node: row([1, 9], a, b), px: 330 }, { node: c, px: 500 }] };
  const { layout } = removePanels(original, new Set(['c']));
  if (!layout) throw new Error('expected two surviving rows');
  expect(insertDrop(original, layout, c, { panelId: 'a', position: 'right' })).toEqual({
    mode: 'stack', rows: [untouched, { node: row([333_333, 333_333, 333_333], a, c, b), px: 330 }],
  });
});

it('repays a near-total restored credit at the cap without erasing surviving tracks', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const d = group('d');
  const current: Layout = { mode: 'fit', root: row([CAP - 2, 1, 1], a, c, d) };
  const slot = {
    panels: ['b'], path: [], index: 1, recipient: 'a',
    branch: row([1, CAP - 2, 1], a, b, c),
    share: { w: CAP - 2, of: CAP },
  };
  const restored = insert(current, b, { slot, path: [], row: 0, index: 1 }, half);
  expect(restored).toEqual({ layout: { mode: 'fit', root: row([1, 66_999_997, 1, 1], a, b, c, d) }, rebased: true });
});

it('draws a standalone panel in the unconstrained viewport and measures both child axes', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const size = { width: 400, height: 300 };
  expect(drawPx({ mode: 'fit', root: a }, size)).toEqual({
    groups: [{ group: a, box: { x: 0, y: 0, ...size } }], splits: [],
  });
  const root: FreeBranch = { type: 'branch', dir: 'column', sizes: [1, 1], children: [a, row([1, 1], b, c)] };
  expect(drawPx({ mode: 'fit', root }, size).groups).toEqual([
    { group: a, box: { x: 0, y: 0, width: 400, height: 150 } },
    { group: b, box: { x: 0, y: 150, width: 200, height: 150 } },
    { group: c, box: { x: 200, y: 150, width: 200, height: 150 } },
  ]);
  const limits = (node: FreeGroup) => ({
    width: { minimum: 60, maximum: 300 },
    height: { minimum: node.active === 'b' ? 180 : 10, maximum: 210 },
  });
  expect(drawPx({ mode: 'fit', root }, size, limits).groups).toEqual([
    { group: a, box: { x: 0, y: 0, width: 400, height: 120 } },
    { group: b, box: { x: 0, y: 120, width: 200, height: 180 } },
    { group: c, box: { x: 200, y: 120, width: 200, height: 180 } },
  ]);
});
}


// Bounded edits of read-only inputs
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const row = (sizes: number[], ...children: FreeNode[]): FreeBranch => ({ type: 'branch', dir: 'row', sizes, children });

it('removes a middle child from a read-only branch without modifying its inputs', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(group);
  const root = row([5, 7, 11], a!, b!, c!);
  Object.freeze(root.children);
  Object.freeze(root.sizes);

  const removed = removePanels({ mode: 'fit', root }, new Set(['b']));

  expect(root.children).toEqual([a, b, c]);
  expect(removed.layout).toEqual({ mode: 'fit', root: row([5, 11], a!, c!) });
});

it('flattens exactly the selected middle child between untouched siblings', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(group);
  const nested = row([4, 2], b!, c!);
  const root = row([5, 6, 7], a!, nested, d!);

  expect(flattenChild(root, 1, nested).branch).toStrictEqual(row([5, 4, 2, 7], a!, b!, c!, d!));
});

it('sums each weight as a positive contribution to the branch budget', () => {
  expect(sumWeights([5, 7, 11])).toBe(23);
});
}


// Multi-track inserts and shared branch references
{
it('preserves a multi-track payload when dropped at a group centre', () => {
  const p = { type: 'group' as const, panels: ['p'], active: 'p' };
  const a = { type: 'group' as const, panels: ['a'], active: 'a' };
  const b = { type: 'group' as const, panels: ['b'], active: 'b' };
  const payload: FreeNode = { type: 'branch', dir: 'row', sizes: [50, 50], children: [a, b] };
  const layout: Layout = { mode: 'fit', root: p };
  expect(insert(layout, payload, { panelId: 'p', position: 'center' }, { ofTarget: 500_000 }).layout).toEqual({
    mode: 'fit', root: { type: 'branch', dir: 'column', sizes: [500_000, 500_000], children: [p, payload] },
  });
});

it('only treats the currently traversed path as cyclic when reading a branch alias', () => {
  const group = (active: string) => ({ type: 'group', panels: [active], active });
  const first = { type: 'branch', dir: 'column', sizes: [11, 89], children: [group('a'), group('b')] };
  const second = { ...first, children: [group('c'), group('d')] };
  const snapshots = [first.children, second.children];
  let reads = 0;
  const alias = {
    ...first,
    metadata: true,
    get children() {
      return snapshots[Math.min(reads, 1)]!;
    },
  };
  const root = { type: 'branch', dir: 'row', sizes: [30, 70], children: [alias, alias] };
  expect(normalizeTree(root, undefined, (node) => {
    if (node === alias) reads++;
    return node.sizes as number[];
  })).toEqual({ ...root, children: [first, second] });
});
}
