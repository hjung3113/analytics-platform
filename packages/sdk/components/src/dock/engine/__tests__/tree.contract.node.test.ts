import { expect, it } from 'vitest';
import { normalizeTree } from '../normalize';
import { CAP } from '../shares';
import { flattenChild, groups, isValidTree, nodeAt, readingOrder, type FreeBranch } from '../tree';

const group = (active: string) => ({ type: 'group' as const, active, panels: [active] });

it('reserves one unit per nested track when flattening would cross the integer cap', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const d = group('d');
  const child: FreeBranch = { type: 'branch', dir: 'row', sizes: [1, 1], children: [b, c] };
  const tree: FreeBranch = { type: 'branch', dir: 'row', sizes: [CAP / 2, 1, CAP / 2 - 1], children: [a, child, d] };
  const expected = { ...tree, sizes: [499_999, 1, 1, 499_999], children: [a, b, c, d] };
  expect(flattenChild(tree, 1, child)).toEqual({ branch: expected, rebased: true, k: 2 });
  expect(normalizeTree(tree)).toEqual(expected);
  expect(isValidTree(expected, new Set(['a', 'b', 'c', 'd']))).toBe(true);
});

it('rejects repeated records and returns groups in exact visual reading order', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const d = group('d');
  const column = (sizes: number[], ...children: FreeBranch['children']): FreeBranch =>
    ({ type: 'branch', dir: 'column', sizes, children });
  const tree: FreeBranch = {
    type: 'branch', dir: 'row', sizes: [31, 17], children: [column([14, 9], a, c), column([5, 18], b, d)],
  };
  const allowed = new Set(['a', 'b', 'c', 'd']);
  expect(groups(tree)).toEqual([a, c, b, d]);
  expect(readingOrder(tree)).toEqual([a, b, d, c]);
  expect(nodeAt(tree, [1, 0])).toBe(b);
  expect(nodeAt(tree, [1, 0, 0])).toBeUndefined();
  expect(isValidTree(tree, allowed)).toBe(true);
  expect(isValidTree({ ...tree, sizes: [CAP, 1] }, allowed)).toBe(false);
  expect(isValidTree({ ...tree, sizes: [1, 0.5] }, allowed)).toBe(false);
  expect(isValidTree({ ...tree, children: [tree.children[0], tree.children[0]] }, allowed)).toBe(false);
  expect(isValidTree({ ...tree, children: [a, { ...b, active: 'd' }] }, allowed)).toBe(false);
  const cyclic = { ...tree, children: [a, b] } as FreeBranch;
  cyclic.children[1] = cyclic;
  expect(isValidTree(cyclic, allowed)).toBe(false);
  expect(normalizeTree(cyclic)).toEqual(a);
});
