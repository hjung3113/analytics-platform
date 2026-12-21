import { expect, it } from 'vitest';
import { normalizeTree } from '../normalize';
import { CAP, UNIT, sumWeights } from '../shares';
import { isValidTree, readingOrder, type FreeBranch, type FreeNode } from '../tree';
import { splitLimits } from '../draw';

// Tree validation and track traversal
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = (dir: 'row' | 'column', ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes: children.map(() => 1), children });

it('repairs mixed groups without choosing a departed active tab or retaining extra attributes', () => {
  const a = group('a');
  const b = group('b');
  expect(normalizeTree({ ...branch('row', a, b), panels: ['obsolete'], metadata: true }))
    .toEqual(branch('row', a, b));
  expect(normalizeTree({ ...a, metadata: true })).toEqual(a);
  expect(normalizeTree({ ...a, panels: ['a', 'b', 'gone', 'c', 42], active: 'gone' }, new Set(['a', 'b', 'c'])))
    .toEqual({ type: 'group', panels: ['a', 'b', 'c'], active: 'a' });
  expect(normalizeTree({ type: 'group', panels: true, active: 'a' })).toBeNull();
});

it('rebases missing weights only when the number of default tracks exceeds the integer budget', () => {
  const lastWithinBudget = Math.floor(CAP / UNIT);
  for (const count of [lastWithinBudget, lastWithinBudget + 1]) {
    const children = Array.from({ length: count }, (_, index) => group(String(index)));
    const tree = normalizeTree({ type: 'branch', dir: 'row', children });
    expect(tree?.type).toBe('branch');
    if (tree?.type !== 'branch') throw new Error('Expected one branch');
    expect(tree.children).toEqual(children);
    expect(sumWeights(tree.sizes)).toBe(Math.min(CAP, count * UNIT));
    expect(tree.sizes.every(size => size >= UNIT - 1 && size <= UNIT)).toBe(true);
  }
});

it('rejects cyclic, degenerate, and malformed trees at the validation boundary', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const cycle = branch('row', a, b);
  cycle.children[0] = cycle;
  const allowed = new Set(['a', 'b', 'c']);
  for (const invalid of [
    null, cycle, branch('column', a), branch('row', a, branch('row', b, c)),
    { ...a, panels: null }, { ...a, panels: [] }, { ...a, active: 1 },
    { ...branch('row', a, b), sizes: [0, 5] },
  ]) expect(isValidTree(invalid, allowed)).toBe(false);
});

it('orders nested horizontal groups by absolute x when their vertical starts coincide', () => {
  const [a, b, c, d, e, f] = [group('a'), group('b'), group('c'), group('d'), group('e'), group('f')] as const;
  const left = branch('column', branch('row', a, b), c);
  const right = branch('column', branch('row', d, e), f);
  expect(readingOrder(branch('row', left, right))).toEqual([a, b, d, e, c, f]);
});
}


// Axis limits and canonical tree repair
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const split = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });

it('sums both vertical limits through a nested column inside a horizontal track', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')];
  const column = split('column', [2, 3], a, b);
  const root = split('column', [1, 2], split('row', [1, 2], column, c), d);
  const heights = {
    a: { minimum: 20, maximum: 40 }, b: { minimum: 30, maximum: 50 },
    c: { minimum: 36, maximum: 150 }, d: { minimum: 10, maximum: 40 },
  };
  expect(splitLimits(root, ({ active }) => ({
    height: heights[active as keyof typeof heights],
    width: { minimum: 12, maximum: 45 },
  }))).toEqual([{ minimum: 50, maximum: 90 }, { minimum: 10, maximum: 40 }]);
});

it('flattens adjacent horizontal children while retaining the intervening column split', () => {
  const [a, b, c, d, e, f] = [group('a'), group('b'), group('c'), group('d'), group('e'), group('f')];
  const column = split('column', [1, 2], c, d);
  const original = split('row', [2, 3, 2], split('row', [1, 1], a, b), column, split('row', [1, 1], e, f));
  expect(normalizeTree(original)).toEqual(split('row', [1, 1, 3, 1, 1], a, b, column, e, f));
});

it('rejects an object-cycle even when the allowed panel set is empty', () => {
  const tree: FreeBranch = { type: 'branch', dir: 'row', sizes: [1, 1], children: [] };
  const child: FreeBranch = { type: 'branch', dir: 'column', sizes: [1, 1], children: [tree, group('a')] };
  tree.children.push(child, group('b'));
  const validate = () => isValidTree(tree, new Set());
  expect(validate).not.toThrow();
  expect(validate()).toBe(false);
});
}
