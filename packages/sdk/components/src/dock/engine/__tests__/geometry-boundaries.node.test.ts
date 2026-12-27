import { expect, it } from 'vitest';
import { drawTracks, splitLimits } from '../draw';
import { insert, removePanels, resizeBranchBoundary, resizeLayout, resizeWeights } from '../edit';
import { CAP, FULL } from '../shares';
import { shellFrame } from '../shell';
import type { FreeBranch, FreeNode, Layout } from '../tree';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });

it('adds finite width limits along a nested horizontal split', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const d = group('d');
  const inner = branch('row', [1, 1], a, b);
  const outer = branch('row', [1, 1], branch('column', [1, 1], inner, c), d);
  const widths = {
    a: { minimum: 10, maximum: 20 }, b: { minimum: 30, maximum: 45 },
    c: { minimum: 10, maximum: 90 }, d: { minimum: 10, maximum: 20 },
  };
  expect(splitLimits(outer, ({ active }) => ({
    width: widths[active as keyof typeof widths],
    height: { minimum: 5, maximum: 25 },
  }))).toEqual([{ minimum: 40, maximum: 65 }, { minimum: 10, maximum: 20 }]);
  expect(drawTracks([2, 1], 60, [{ minimum: 40, maximum: 65 }, { minimum: 10, maximum: 20 }]))
    .toEqual([40, 20]);
});

// Skipped by the owner's decision on #3660: no product code calls `shellFrame()` yet. Turn it on again when product code calls it.
it.skip('assigns a right-aligned top corner and left-aligned bottom corner to the matching strip', () => {
  const frame = shellFrame({ x: 10, y: 20, width: 100, height: 80 }, { left: 11, right: 13, top: 8, bottom: 6 },
    { stripHeight: 4, align: { top: 'right', bottom: 'left' } });
  expect(frame).toEqual({
    strip: { x: 10, y: 20, width: 100, height: 4 },
    top: { x: 21, y: 24, width: 89, height: 8 },
    bottom: { x: 10, y: 94, width: 87, height: 6 },
    left: { x: 10, y: 24, width: 11, height: 70 },
    right: { x: 97, y: 32, width: 13, height: 68 },
    free: { x: 21, y: 32, width: 76, height: 62 },
  });
});

it('retains a one-pixel resize and declines a redraw that already rounds to the reported vector', () => {
  const open = [{ minimum: 0, maximum: Infinity }, { minimum: 0, maximum: Infinity }];
  expect(resizeWeights([1, 2], 1, open, [1, 0])).toEqual({ sizes: [2, 1], fallback: true, rebased: false });
  const exact = [37, 63];
  const unchanged = resizeWeights(exact, 10, open, [4, 6], { index: 0 });
  expect(unchanged.sizes).toBe(exact);
  expect(unchanged.fallback).toBe(false);
});

it('preserves a one-pixel panel from an accepted native resize', () => {
  const a = group('a');
  const b = group('b');
  const layout: Layout = { mode: 'fit', root: branch('row', [1, 1], a, b) };
  expect(resizeLayout(layout, [], [1, 9])).toEqual({
    layout: { mode: 'fit', root: branch('row', [2, 18], a, b) }, rebased: false,
  });
  expect(resizeLayout(layout, [99], [1, 9]).layout).toBe(layout);
  expect(resizeLayout(layout, [0, 0], [1, 9]).layout).toBe(layout);
});

it('moves a keyboard boundary left and observes the original shares outside the split', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const inner = branch('row', [CAP / 2, CAP / 2], a, b);
  const fit: Layout = { mode: 'fit', root: branch('column', [1, 2], c, inner) };
  const delta = -FULL / 4;
  const minimums: [number, number] = [FULL / 8, FULL / 8];
  expect(resizeBranchBoundary(fit, [1], 0, delta, minimums)).toEqual({
    mode: 'fit', root: branch('column', [1, 2], c, branch('row', [CAP / 4, 3 * CAP / 4], a, b)),
  });
  for (const index of [-1, 1]) expect(resizeBranchBoundary(fit, [1], index, delta, minimums)).toBe(fit);
  expect(resizeBranchBoundary(fit, [1], 0, 0, minimums)).toBe(fit);
});

it('preserves the stored split when a reported track count, extent, or limit is invalid', () => {
  const unbounded = { minimum: 0, maximum: Infinity };
  const weights = [60, 40];
  const reports = [
    { extent: 100, px: [20.5, 79.5], limits: [unbounded, unbounded] },
    { extent: 100, px: [10, 90], limits: [{ minimum: 20, maximum: Infinity }, unbounded] },
    { extent: 100, px: [90, 10], limits: [{ minimum: 0, maximum: 80 }, unbounded] },
    { extent: 100, px: [50, 30, 20], limits: [unbounded, unbounded, unbounded] },
    { extent: 0, px: [0, 0], limits: [unbounded, unbounded] },
    { extent: CAP + 1, px: [1, CAP], limits: [unbounded, unbounded] },
  ];
  for (const { extent, px, limits } of reports) {
    const result = resizeWeights(weights, extent, limits, px, { index: 0 });
    expect(result.sizes).toBe(weights);
    expect(result.fallback).toBe(false);
  }
});

it('uses bounded whole-track fallback when the requested separator has no neighbour', () => {
  const limits = Array.from({ length: 3 }, () => ({ minimum: 0, maximum: Infinity }));
  const weights = [3, 2, 5];
  const px = [4, 4, 2];
  for (const index of [-1, 2]) {
    expect(resizeWeights(weights, 10, limits, px, { index }))
      .toEqual({ sizes: [8, 8, 4], fallback: true, rebased: false });
  }
  expect(resizeWeights([CAP / 2, CAP / 2], CAP / 2, limits.slice(0, 2), [1, CAP / 2 - 1], { index: 0 }))
    .toEqual({ sizes: [2, CAP - 2], fallback: false, rebased: false });
});

it('flattens both surviving horizontal splits after two adjacent column branches collapse', () => {
  const [a, b, c, d, e, f, x, y] = [
    group('a'), group('b'), group('c'), group('d'), group('e'), group('f'), group('x'), group('y'),
  ] as const;
  const first = branch('column', [1, 1], x, branch('row', [1, 1, 1], a, b, c));
  const second = branch('column', [1, 1], y, branch('row', [1, 1], d, e));
  const layout: Layout = { mode: 'fit', root: branch('row', [30, 40, 30], first, second, f) };
  const removed = removePanels(layout, new Set(['x', 'y']));
  expect(removed.layout).toEqual({ mode: 'fit', root: branch('row', [10, 10, 10, 20, 20, 30], a, b, c, d, e, f) });
  expect(removed.slots.map((slot) => [slot.panels, slot.path, 'flattenAt' in slot ? slot.flattenAt : undefined]))
    .toEqual([[['x'], [0], 0], [['y'], [1], 3]]);
  expect(removed.rebased).toBe(false);
});

it('keeps one unit with the original group when an exact split rounds to the full share', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const layout: Layout = { mode: 'fit', root: branch('row', [2, 3], a, b) };
  expect(insert(layout, c, { panelId: 'a', position: 'left' }, { exact: { w: CAP - 1, of: CAP } }))
    .toEqual({ layout: { mode: 'fit', root: branch('row', [1, 1, 3], c, a, b) }, rebased: false });
});

// Skipped by the owner's decision on #3660: no product code calls `shellFrame()` yet. Turn it on again when product code calls it.
it.skip('gives a full-width strip both corners while preserving the free viewport', () => {
  const outer = { x: 5, y: 10, width: 100, height: 80 };
  const parts = { left: 10, right: 20, top: 5, bottom: 15 };
  const frame = shellFrame(outer, parts, { align: { top: 'full', bottom: 'full' } });
  expect(frame.top).toEqual({ x: 5, y: 10, width: 100, height: 5 });
  expect(frame.bottom).toEqual({ x: 5, y: 75, width: 100, height: 15 });
  expect(frame.left).toEqual({ x: 5, y: 15, width: 10, height: 60 });
  expect(frame.right).toEqual({ x: 85, y: 15, width: 20, height: 60 });
  expect(frame.free).toEqual({ x: 15, y: 15, width: 70, height: 60 });
});

it('subtracts uncredited departures from the saved budget only for the credited slot', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')] as const;
  const start = branch('row', [2, 3, 5, 7], a, b, c, d);
  const gone = new Set(['b', 'c']);
  const live = branch('row', [5, 7], a, d);
  expect(removePanels({ mode: 'fit', root: start }, gone, departed => departed === b ? 0 : undefined)).toEqual({
    layout: { mode: 'fit', root: live }, rebased: false,
    slots: [
      { path: [], panels: ['b'], index: 1, branch: start, remaining: live, share: { w: 3, of: 12 }, recipient: 'a' },
      { path: [], panels: ['c'], index: 2, branch: start, remaining: live, share: { w: 5, of: 17 } },
    ],
  });
  const collapsed = branch('row', [2, 3, 5], a, b, c);
  expect(removePanels({ mode: 'fit', root: collapsed }, gone, departed => departed === b ? 0 : undefined)).toEqual({
    layout: { mode: 'fit', root: a }, rebased: false,
    slots: [
      { path: [], panels: ['b'], index: 1, branch: collapsed, collapsed, remaining: a, share: { w: 3, of: 5 }, recipient: 'a' },
      { path: [], panels: ['c'], index: 2, branch: collapsed, collapsed, remaining: a, share: { w: 5, of: 10 }, survivorWeight: 5 },
    ],
  });
});
