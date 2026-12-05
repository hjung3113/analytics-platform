import { expect, it } from 'vitest';
import { drawTracks } from '../draw';
import { activate, insert, removePanels, resizeBranchBoundary, resizeLayout, resizePair, resizeWeights, insertDrop } from '../edit';
import { CAP, FULL } from '../shares';
import type { FreeBranch, FreeNode, Layout, FreeGroup } from '../tree';

// Dock edit contract
{
const tab = (id: string) => ({ type: 'group' as const, active: id, panels: [id] });
const row = (sizes: number[], ...children: FreeNode[]) => ({ type: 'branch' as const, dir: 'row' as const, sizes, children });
const column = (sizes: number[], ...children: FreeNode[]): FreeBranch => ({ ...row(sizes, ...children), dir: 'column' });
const fit = (root: FreeNode) => ({ mode: 'fit' as const, root });
const limits = [{ minimum: 0, maximum: Infinity }, { minimum: 0, maximum: Infinity }];

it('splits a one-unit sibling and preserves the other sibling area', () => {
  const a = tab('a');
  const b = tab('b');
  const c = tab('c');
  const initial = fit(row([3, 1], a, b));
  expect(insert(initial, c, { panelId: 'b', position: 'left' }, { ofTarget: FULL / 2 })).toEqual({
    layout: fit(row([6, 1, 1], a, c, b)), rebased: false,
  });
  expect(insert(fit(row([CAP - 1, 1], a, b)), c, { panelId: 'b', position: 'right' }, { ofTarget: FULL / 2 })).toEqual({
    layout: fit(row([1_999_998, 1, 1], a, b, c)), rebased: true,
  });
});

it('appends exact and fractional shares to the branch without changing existing proportions', () => {
  const a = tab('a');
  const b = tab('b');
  const c = tab('c');
  expect(insert(fit(row([4, 8], a, b)), c, { root: 'left' }, { exact: { w: 2, of: 5 } })).toEqual({
    layout: fit(row([8, 4, 8], c, a, b)), rebased: false,
  });
  expect(insert(fit(row([4, 8], a, b)), c, { root: 'right' }, { ofBranch: FULL / 4 })).toEqual({
    layout: fit(row([4, 8, 4], a, b, c)), rebased: false,
  });
  expect(insert(fit(row([CAP / 4, CAP * 3 / 4], a, b)), c, { root: 'right' }, { ofTarget: FULL - 1 })).toEqual({
    layout: fit(row([1, 2, 999_997], a, b, c)), rebased: true,
  });
});

it('inserts fit rows by position and restores stack rows with their recorded height', () => {
  const a = tab('a');
  const b = tab('b');
  const c = tab('c');
  const d = tab('d');
  const share = { exact: { w: 1, of: 4 } };
  expect(insert(fit(a), b, { rowAt: 0 }, share).layout).toEqual(fit(column([250_000, 750_000], b, a)));
  expect(insert(fit(column([3, 3], a, b)), c, { rowAt: 1 }, share).layout).toEqual(fit(column([3, 2, 3], a, c, b)));

  const initial: Layout = { mode: 'stack', rows: [{ node: a, px: 211 }, { node: b, px: 433 }] };
  const inserted = insert(initial, c, { rowAt: 1, px: 333 }, share).layout;
  expect(inserted).toEqual({ mode: 'stack', rows: [{ node: a, px: 211 }, { node: c, px: 333 }, { node: b, px: 433 }] });
  expect(insert(initial, c, { panelId: 'b', position: 'top' }, share).layout).toEqual({
    mode: 'stack', rows: [{ node: a, px: 211 }, { node: c }, { node: b, px: 433 }],
  });
  expect(insert(initial, d, { root: 'bottom' }, share).layout).toEqual({
    mode: 'stack', rows: [{ node: a, px: 211 }, { node: b, px: 433 }, { node: d }],
  });
  const { layout, slots } = removePanels(inserted, new Set(['c']));
  expect(layout).toEqual(initial);
  expect(insert(initial, c, { slot: slots[0]!, below: 1 }, share).layout).toEqual(inserted);
});

it('projects a collapsed column to stack tracks with the exact carried height', () => {
  const lower = column([1, 2], tab('b'), tab('c'));
  const node = row([1, 2], tab('a'), lower);
  const collapsed = removePanels({ mode: 'stack', rows: [{ node, px: 301 }] }, new Set(['a']));
  expect(collapsed.layout).toEqual({
    mode: 'stack', rows: [{ node: tab('b'), px: 100 }, { node: tab('c'), px: 201 }],
  });
  const automatic = removePanels({ mode: 'stack', rows: [{ node }] }, new Set(['a']));
  expect(automatic.layout).toEqual({ mode: 'stack', rows: [{ node: tab('b') }, { node: tab('c') }] });
});

it('tracks each departed tab and applies the requested active fallback', () => {
  const group = { type: 'group' as const, panels: ['a', 'b', 'c', 'd'], active: 'c' };
  const layout = fit(row([2, 3], tab('other'), group));
  const removed = new Set(['b', 'c']);
  const adjacent = { ...group, panels: ['a', 'd'], active: 'd' };
  const result = removePanels(layout, removed);
  expect(result.layout).toEqual(fit(row([2, 3], tab('other'), adjacent)));
  expect(result.slots).toEqual([
    { path: [1], panels: ['b'], index: 1, remaining: adjacent, tab: { group: group.panels, at: 1 } },
    { path: [1], panels: ['c'], index: 2, remaining: adjacent, tab: { group: group.panels, at: 2 } },
  ]);
  expect(removePanels(layout, removed, undefined, { activeFallback: 'first' }).layout).toEqual(
    fit(row([2, 3], tab('other'), { ...adjacent, active: 'a' })),
  );
  expect(removePanels(layout, new Set(['a'])).layout).toEqual(
    fit(row([2, 3], tab('other'), { ...group, panels: ['b', 'c', 'd'] })),
  );
  expect(removePanels(layout, new Set(['a', 'b', 'c', 'd', 'other'])).layout).toBeNull();
});

it('changes only the addressed stack separator and clamps keyboard moves at both minima', () => {
  const initial: Layout = { mode: 'stack', rows: [
    { node: tab('off'), px: 450 }, { node: row([1, 3, 4], tab('a'), tab('b'), tab('c')), px: 250 },
  ] };
  expect(resizeBranchBoundary(initial, [1], 0, 250_000, [50_000, 250_000])).toEqual({
    mode: 'stack', rows: [
      initial.rows[0], { node: row([250_000, 250_000, 500_000], tab('a'), tab('b'), tab('c')), px: 250 },
    ],
  });
  expect(resizeBranchBoundary(initial, [1], 0, -250_000, [50_000, 250_000])).toEqual({
    mode: 'stack', rows: [
      initial.rows[0], { node: row([50_000, 450_000, 500_000], tab('a'), tab('b'), tab('c')), px: 250 },
    ],
  });
  expect(resizePair([7, 3, 2], 0, 20, [0, 2])).toEqual([8, 2, 2]);
  const sizes = [7, 3, 2];
  expect(resizePair(sizes, 0, 0, [0, 0])).toBe(sizes);
  expect(resizePair(sizes, 0, 2, [8, 3])).toBe(sizes);
  expect(resizePair(sizes, 0, NaN, [0, 0])).toBe(sizes);
  expect(resizeBranchBoundary(initial, [], 0, 1, [0, 0])).toBe(initial);
  expect(resizeBranchBoundary(initial, [1], -1, 1, [0, 0])).toBe(initial);
  expect(resizeBranchBoundary(initial, [1], 2, 1, [0, 0])).toBe(initial);
});

it('retains valid geometry when a renderer edit cannot describe that branch', () => {
  const root = row([1, 2], tab('a'), tab('b'));
  const layout = fit(root);
  for (const [path, px] of [
    [[0], [40, 60]], [[2], [40, 60]], [[], [100]], [[], [0, 100]], [[], [0.5, 99.5]],
  ] as const) {
    expect(resizeLayout(layout, [...path], [...px]).layout).toBe(layout);
  }
  for (const [extent, px] of [
    [0, [0, 0]], [CAP + 1, [1, CAP]], [100, [100]], [100, [1.5, 98.5]], [100, [-1, 101]], [101, [40, 60]],
  ] as const) {
    expect(resizeWeights(root.sizes, extent, limits, px, { index: 0 })).toEqual({
      sizes: root.sizes, fallback: false, rebased: false,
    });
  }
  expect(resizeWeights(root.sizes, 100, [limits[0]!, { minimum: 0, maximum: 59 }], [40, 60]).sizes).toBe(root.sizes);
  const next = resizeWeights(root.sizes, CAP, limits, [CAP / 4, CAP * 3 / 4], { index: -1 });
  expect(next).toEqual({ sizes: [CAP / 4, CAP * 3 / 4], fallback: true, rebased: false });
  expect(drawTracks(next.sizes, CAP, limits)).toEqual([CAP / 4, CAP * 3 / 4]);
});

it('activates only the requested tab within the addressed stack row', () => {
  const other = { node: tab('other'), px: 355 };
  const original: Layout = { mode: 'stack', rows: [other, { node: row([3, 7],
    { type: 'group', panels: ['a', 'b'], active: 'a' }, tab('c')), px: 440 }] };
  expect(activate(original, 'missing')).toBe(original);
  expect(activate(original, 'a')).toBe(original);
  expect(activate(original, 'b')).toEqual({ mode: 'stack', rows: [other, {
    node: row([3, 7], { type: 'group', panels: ['a', 'b'], active: 'b' }, tab('c')), px: 440,
  }] });
});

it('restores an uncredited share at its old position within the branch cap', () => {
  const a = tab('a');
  const b = tab('b');
  const c = tab('c');
  const live = fit(row([CAP / 4, CAP * 3 / 4], a, c));
  const old = removePanels(fit(row([3, 2, 5], a, b, c)), new Set(['b']));
  expect(insert(live, b, { slot: old.slots[0]!, row: 0, path: [], index: 1 }, { ofTarget: FULL / 2 })).toEqual({
    layout: fit(row([250_001, 250_000, 749_999], a, b, c)), rebased: true,
  });
  const almostAll = removePanels(fit(row([1, CAP - 2, 1], a, b, c)), new Set(['b']));
  const resized = fit(row([CAP - 1, 1], a, c));
  expect(insert(resized, b, { slot: almostAll.slots[0]!, row: 0, path: [], index: 1 }, { ofTarget: FULL / 2 })).toEqual({
    layout: fit(row([1, CAP - 2, 1], a, b, c)), rebased: true,
  });
});

it('preserves each donor floor while repaying a credit across several surviving siblings', () => {
  const [a, b, c, d, e, f] = [tab('a'), tab('b'), tab('c'), tab('d'), tab('e'), tab('f')] as const;
  const departure = removePanels(fit(row([1, 33, 1, 1, 1, 4], a, b, c, d, e, f)), new Set(['b']), () => 0);
  expect(departure.layout).toEqual(fit(row([34, 1, 1, 1, 4], a, c, d, e, f)));
  const resized = fit(row([1, 1, 2, 2, 20], a, c, d, e, f));
  expect(insert(resized, b, { slot: departure.slots[0]!, row: 0, path: [], index: 1 }, { ofTarget: FULL / 2 })).toEqual({
    layout: fit(row([1, 21, 1, 1, 1, 1], a, b, c, d, e, f)), rebased: false,
  });
});

it('records the stack row location for departures and keeps unaffected row heights', () => {
  const a = tab('a');
  const b = tab('b');
  const c = tab('c');
  const d = tab('d');
  const branch = row([2, 3, 5], b, c, d);
  const kept = { node: a, px: 321 };
  const start: Layout = { mode: 'stack', rows: [kept, { node: branch, px: 432 }] };
  const result = removePanels(start, new Set(['c']), () => 2);
  const remaining = row([2, 8], b, d);
  expect(result).toEqual({
    layout: { mode: 'stack', rows: [kept, { node: remaining, px: 432 }] },
    slots: [{ path: [], row: 1, panels: ['c'], index: 1, branch, remaining, share: { w: 3, of: 10 }, recipient: 'd' }],
    rebased: false,
  });
  expect(result.layout?.mode === 'stack' && result.layout.rows[0]).toBe(kept);
  expect(insert(result.layout!, c, { slot: result.slots[0]!, row: 1, path: [], index: 1 }, { ofTarget: FULL / 2 }).layout).toEqual(start);
});
}


// Integer resize and placement
{
const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const row = (sizes: number[], ...children: FreeNode[]): FreeBranch & { dir: 'row' } =>
  ({ type: 'branch', dir: 'row', sizes, children });
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const half = { ofTarget: FULL / 2 };
const unbounded = { minimum: 0, maximum: Infinity };

it('rejects an in-range extent that would require over-budget positive weights', () => {
  const weights = [1, 1, 1];
  const limits = [{ minimum: 0, maximum: 0 }, unbounded, unbounded];
  expect(resizeWeights(weights, CAP, limits, [0, 1, CAP - 1]))
    .toEqual({ sizes: weights, fallback: false, rebased: false });
});

it('refines a coarse resize so only the addressed pair changes its proportion', () => {
  const limits = [unbounded, unbounded, unbounded];
  const result = resizeWeights([1, 2, 1], 8, limits, [3, 3, 2], { index: 0 });
  expect(result).toEqual({ sizes: [6, 6, 4], fallback: false, rebased: false });
  expect(drawTracks(result.sizes, 8, limits)).toEqual([3, 3, 2]);
});

it('does not retain an inverse resize whose refinement would exceed the cap', () => {
  const weights = [CAP / 4 + 1, CAP / 4 - 2];
  const extent = CAP / 2;
  const limits = [unbounded, unbounded];
  const result = resizeWeights(weights, extent, limits, [CAP / 4, CAP / 4], { index: 0 });
  expect(result).toEqual({ sizes: [CAP / 2, CAP / 2], fallback: true, rebased: false });
});

it('preserves untouched sibling weights when native resize identifies a non-first separator', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  expect(resizeLayout(fit(row([75, 45, 30], a, b, c)), [], [25, 5, 20], 1))
    .toEqual({ layout: fit(row([75, 15, 60], a, b, c)), rebased: false });
});

it('restores an uncredited departure exactly at the integer cap', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const original = fit(row([CAP / 4, CAP / 2, CAP / 4], a, b, c));
  const { layout, slots: [slot] } = removePanels(original, new Set(['b']));
  if (!layout || !slot) throw new Error('expected a surviving split and its departure slot');
  expect(insert(layout, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: original, rebased: false });
});

it('prepends a panel to a root stack without moving measured rows', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const rows = [{ node: a, px: 90 }, { node: b, px: 140 }];
  const layout: Layout = { mode: 'stack', rows };
  expect(insert(layout, c, { root: 'top' }, half)).toStrictEqual({
    layout: { mode: 'stack', rows: [{ node: c }, ...rows] }, rebased: false,
  });
});

it('preserves measured row records when removing an absent panel', () => {
  const layout: Layout = { mode: 'stack', rows: [{ node: group('a'), px: 310 }] };
  const result = removePanels(layout, new Set(['missing']));
  expect(result.layout).toBe(layout);
  expect(result.slots).toEqual([]);
});

it('retains undefined row height as an absent persisted field when a row returns', () => {
  const [a, b] = [group('a'), group('b')];
  const original: Layout = { mode: 'stack', rows: [{ node: a, px: 400 }, { node: b }] };
  const { layout, slots: [slot] } = removePanels(original, new Set(['b']));
  if (!layout || !slot) throw new Error('expected a surviving row and its departure slot');
  expect(slot.share).toStrictEqual({});
  expect(insert(layout, b, { slot, below: 1 }, half))
    .toStrictEqual({ layout: original, rebased: false });
});

it('keeps the original stack split weights when a tab drop reconstructs its prior shape', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const before: Layout = { mode: 'stack', rows: [{ node: row([12, 1], group('a', 'b'), c), px: 400 }] };
  const { layout } = removePanels(before, new Set(['b']));
  if (!layout) throw new Error('expected a surviving row');
  const dropped = insertDrop(before, layout, b, { panelId: 'a', position: 'center' }, { tabIndex: 1 });
  expect(dropped).toEqual({ mode: 'stack', rows: [{ node: row([12, 1], group('a', 'b'), c), px: 400 }] });
  expect(activate(dropped, 'b')).toEqual({
    mode: 'stack', rows: [{ node: row([12, 1], { ...a, panels: ['a', 'b'], active: 'b' }, c), px: 400 }],
  });
});

it('keeps the integer vector and the original tree when a redraw already matches', () => {
  const [a, b] = [group('a'), group('b')];
  const layout = fit(row([37, 63], a, b));
  expect(resizeLayout(layout, [], [4, 6]).layout).toBe(layout);
});


it('retains unaffected stack row records when another row receives a native tab drop', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const unaffected = { node: row([3, 7], a, b), px: 302 };
  const before: Layout = { mode: 'stack', rows: [{ node: c }, unaffected] };
  const { layout } = removePanels(before, new Set(['c']));
  if (!layout) throw new Error('expected a surviving row');
  const fresh = group('d');
  const withNewRow = insert(layout, fresh, { below: 0 }, half).layout;
  const dropped = insertDrop(before, withNewRow, c, { panelId: 'd', position: 'center' });
  if (dropped.mode !== 'stack') throw new Error('expected stack mode');
  expect(dropped.rows[0]).toEqual({ node: { type: 'group', panels: ['d', 'c'], active: 'c' } });
  expect(dropped.rows[1]).toBe(unaffected);
});

it('falls back to positive weights when the requested track is the whole pair', () => {
  const limits = [unbounded, unbounded, unbounded];
  const result = resizeWeights([1, 2, 7], 5, limits, [2, 0, 3], { index: 0 });
  expect(result).toEqual({ sizes: [4, 1, 6], fallback: true, rebased: false });
  expect(drawTracks(result.sizes, 5, limits)).toEqual([2, 0, 3]);
});

it('does not apply a captured credited slot after its receiver leaves the live branch', () => {
  const [a, b, c, d, e] = [group('a'), group('b'), group('c'), group('d'), group('e')];
  const original = fit(row([20, 30, 40, 10], a, b, c, d));
  const { slots: [slot] } = removePanels(original, new Set(['b']), () => 0);
  if (!slot) throw new Error('expected a departure slot');
  const live = fit(row([3, 4, 5], c, d, e));
  expect(insert(live, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: live, rebased: false });
});

it('repays a credit into a live tab group that has gained an unrelated panel', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const original = fit(row([20, 30, 50], a, b, c));
  const { slots: [slot] } = removePanels(original, new Set(['b']), () => 0);
  if (!slot) throw new Error('expected a departure slot');
  const expanded = group('a', 'new');
  const live = fit(row([50, 50], expanded, c));
  expect(insert(live, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: fit(row([20, 30, 50], expanded, b, c)), rebased: false });
});

it('rebases when removing a parent exposes a same-axis split that exceeds the budget', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')];
  const inner = row([1, 1], c, d);
  const parent: FreeBranch = { type: 'branch', dir: 'column', sizes: [1, 1], children: [b, inner] };
  const original = fit(row([CAP - 1, 1], a, parent));
  const result = removePanels(original, new Set(['b']));
  expect(result.layout).toEqual(fit(row([999_998, 1, 1], a, c, d)));
  expect(result.rebased).toBe(true);
  expect(result.slots[0]).toMatchObject({ panels: ['b'], path: [1], flattenAt: 1 });
});

it('restores a near-total uncredited departure while reserving a unit for each other panel', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const [d, e] = [group('d'), group('e')];
  const original = fit(row([1, CAP - 2, 1], a, b, c));
  const { slots: [slot] } = removePanels(original, new Set(['b']));
  if (!slot) throw new Error('expected a departure slot');
  const resized = fit(row([1, 50, 2, 5], a, c, d, e));
  expect(insert(resized, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: fit(row([1, CAP - 4, 1, 1, 1], a, b, c, d, e)), rebased: true });
});

it('does not double existing weights when splitting a track with room for both panels', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const original = fit(row([CAP / 2, 1], a, b));
  expect(insert(original, c, { panelId: 'a', position: 'right' }, half))
    .toEqual({ layout: fit(row([CAP / 4, CAP / 4, 1], a, c, b)), rebased: false });
});

it('leaves the fit tree unchanged when asked to resize through a terminal group', () => {
  const [a, b] = [group('a'), group('b')];
  const layout = fit(row([1, 2], a, b));
  const resize = () => resizeBranchBoundary(layout, [0], 0, FULL / 4, [1, 1]);
  expect(resize).not.toThrow();
  expect(resize()).toBe(layout);
});

it('ignores a resize whose stack row was removed before reporting the drag', () => {
  const [a, b] = [group('a'), group('b')];
  const layout: Layout = { mode: 'stack', rows: [{ node: row([2, 3], a, b), px: 280 }] };
  const resize = () => resizeLayout(layout, [1], [60, 40]);
  expect(resize).not.toThrow();
  expect(resize()).toEqual({ layout, rebased: false });
});

it('preserves already positive apportioned shares during an over-cap restore', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const original = fit(row([1, FULL - 1, 1], a, b, c));
  const { slots: [slot] } = removePanels(original, new Set(['b']));
  if (!slot) throw new Error('expected a departure slot');
  const resized = fit(row([20, 180], a, c));
  expect(insert(resized, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: fit(row([13, CAP - 134, 121], a, b, c)), rebased: true });
});

it('records a rebase when restoring a credited departure needs additional scale', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const original = fit(row([1, CAP - 2, 1], a, b, c));
  const { slots: [slot] } = removePanels(original, new Set(['b']), () => 0);
  if (!slot) throw new Error('expected a departure slot');
  const resized = fit(row([40_000_000, 1], a, c));
  expect(insert(resized, b, { slot, path: [], row: 0, index: 1 }, half))
    .toEqual({ layout: fit(row([1, 50_999_998, 1], a, b, c)), rebased: true });
});

it('repays a split receiver before any outside sibling or mixed tab group', () => {
  const [a, b, c, d, e] = [group('a'), group('b'), group('c'), group('d'), group('e')];
  const receiver: FreeBranch = { type: 'branch', dir: 'column', sizes: [1, 1, 1], children: [a, b, c] };
  const original = fit(row([30, 30, 40], receiver, d, e));
  const { slots: [slot] } = removePanels(original, new Set(['d']), () => 0);
  if (!slot) throw new Error('expected a departure slot');
  const mixed = group('c', 'x');
  const live = fit(row([25, 20, 15, 40], a, b, mixed, e));
  expect(insert(live, d, { slot, path: [], row: 0, index: 3 }, half))
    .toEqual({ layout: fit(row([8, 7, 15, 30, 40], a, b, mixed, d, e)), rebased: false });
});

it('retains a repaid receiver track that already has exactly one unit', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')];
  const receiver: FreeBranch = { type: 'branch', dir: 'column', sizes: [1, 3], children: [a, b] };
  const original = fit(row([4, 4, 2], receiver, c, d));
  const { slots: [slot] } = removePanels(original, new Set(['c']), () => 0);
  if (!slot) throw new Error('expected a departure slot');
  const live = fit(row([2, 6, 2], a, b, d));
  expect(insert(live, c, { slot, path: [], row: 0, index: 2 }, half))
    .toEqual({ layout: fit(row([1, 3, 4, 2], a, b, c, d)), rebased: false });
});
}
