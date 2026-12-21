import { expect, it } from 'vitest';
import { drawPx } from '../draw';
import { type FreeNode } from '../tree';

const group = (active: string) => ({ type: 'group' as const, active, panels: [active] });

it('draws each nested box and separator coordinate for fractional tracks and finite limits', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const root: FreeNode = { type: 'branch', dir: 'column', sizes: [3, 1], children: [
    { type: 'branch', dir: 'row', sizes: [1, 1], children: [a, b] }, c,
  ] };
  const width = { minimum: 0, maximum: Infinity };
  const { groups, splits } = drawPx({ mode: 'fit', root }, { width: 401.5, height: 300 }, ({ active }) => ({
    width, height: active === 'c' ? { minimum: 55, maximum: 100 } : { minimum: 150, maximum: 220 },
  }), 5);
  expect(groups).toEqual([
    { group: a, box: { x: 0, y: 0, width: 198.5, height: 217.5 } },
    { group: b, box: { x: 203.5, y: 0, width: 198, height: 217.5 } },
    { group: c, box: { x: 0, y: 222.5, width: 401.5, height: 77.5 } },
  ]);
  expect(splits).toEqual([
    { path: [], axis: 'height', tracks: [220, 80], boundaries: [220],
      limits: [{ minimum: 150, maximum: 220 }, { minimum: 55, maximum: 100 }] },
    { path: [0], axis: 'width', tracks: [201, 200.5], boundaries: [201], limits: [width, width] },
  ]);
});

it('uses the viewport for a lone automatic row and borrows measured minima for mixed rows', () => {
  const dimensions = { width: 500, height: 400 };
  const a = group('a');
  const b = group('b');
  const limits = { minimum: 100, maximum: 500 };
  const constraint = () => ({ width: limits, height: limits });
  expect(drawPx({ mode: 'stack', rows: [{ node: a }] }, dimensions, constraint)).toEqual({
    groups: [{ group: a, box: { x: 0, y: 0, ...dimensions } }], splits: [],
  });
  expect(drawPx({ mode: 'stack', rows: [{ node: a, px: 300 }, { node: b }] }, dimensions, constraint, 4)).toEqual({
    groups: [
      { group: a, box: { x: 0, y: 0, width: 500, height: 298 } },
      { group: b, box: { x: 0, y: 302, width: 500, height: 98 } },
    ],
    splits: [{ path: [], axis: 'height', tracks: [300, 100], boundaries: [300], limits: [limits, limits] }],
  });
});

it('keeps fixed stack geometry when the gaps cannot divide evenly across the tracks', () => {
  const rows = [300, 500, 350, 425].map((px, index) => ({ node: group(String(index)), px }));
  const { groups, splits } = drawPx({ mode: 'stack', rows }, { width: 500, height: 400 }, undefined, 6);
  expect(groups.map(({ box }) => [box.y, box.height])).toEqual([
    [0, 298.5], [304.5, 501.5], [812, 349.5], [1167.5, 425.5],
  ]);
  expect(splits[0]?.tracks).toEqual([303, 506, 354, 430]);
  expect(splits[0]?.boundaries).toEqual([301.5, 809, 1164.5]);
});
