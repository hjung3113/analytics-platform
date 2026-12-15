import { expect, it } from 'vitest';
import {
  activatePanel,
  addPanel,
  preparePercentDockLayout,
  dockGroupsInReadingOrder,
  groupOf,
  isValidDockTree,
  movePanel,
  normalizeDockTree,
  removePanel,
  type DockNode,
  validPercentSizes,
} from '../../percent';
import { resizeBoundary } from '../../index';
import type { DockEdit } from '../../dockTypes';
import { insert } from '../edit';
import { normalizeTree } from '../normalize';
import { CAP } from '../shares';
import { flattenChild, nodeAt, readingOrder, type FreeNode } from '../tree';

const applyPercentEdit = (tree: DockNode, edit: DockEdit) => preparePercentDockLayout(tree).apply(edit);

// Percent adapter contract
{
const tab = (id: string) => ({ type: 'group' as const, active: id, panels: [id] });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const drop = (panels: string[], target: Extract<DockEdit, { kind: 'drop' }>['target'], tabIndex?: number): DockEdit =>
  ({ kind: 'drop', panels, whole: panels.length > 1, target, tabIndex });

it('appends missing panels to the first surviving group and repairs unreadable saved trees', () => {
  const layout = branch('row', [25, 75],
    { type: 'group', active: 'invalid', panels: ['a', 'invalid'] }, tab('b'));
  expect(normalizeDockTree(layout, ['b', 'a', 'c', 'b', 'd'])).toEqual(branch('row', [25, 75],
    { type: 'group', active: 'a', panels: ['a', 'c', 'd'] }, tab('b')));
  expect(normalizeDockTree({ get type() { throw new Error('unreadable'); } }, ['b', 'a'])).toEqual(
    { type: 'group', active: 'b', panels: ['b', 'a'] },
  );
  expect(normalizeDockTree(null, [])).toEqual({ type: 'group', active: '', panels: [] });
  expect(dockGroupsInReadingOrder(branch('column', [70, 30], tab('b'), tab('a')))).toEqual([tab('b'), tab('a')]);
  expect(dockGroupsInReadingOrder({ ...tab(''), panels: [] })).toEqual([]);
});

it('rejects malformed released weights, cycles and duplicate panel placements', () => {
  const a = tab('a');
  const b = tab('b');
  const tree = branch('row', [0.01, 99.99], a, b);
  expect(isValidDockTree(tree, ['a', 'b'])).toBe(true);
  expect(isValidDockTree(branch('row', [50, 50.009], a, b), ['a', 'b'])).toBe(true);
  for (const invalid of [
    { ...tree, sizes: 100 }, { ...tree, sizes: [100] }, { ...tree, sizes: ['40', 60] },
    { ...tree, sizes: [0, 100] }, { ...tree, sizes: [-1, 101] },
    { ...tree, sizes: [Infinity, -Infinity] }, { ...tree, sizes: [50, 49.989] },
    { ...tree, children: [a, a] }, { ...tree, dir: 'stack' },
    branch('row', [100], a), { ...a, active: 1 }, { ...a, active: 'b' }, { ...a, panels: [] }, null,
  ]) {
    expect(isValidDockTree(invalid, ['a', 'b'])).toBe(false);
  }
  expect(isValidDockTree(tree, ['a', 'b', 'c'])).toBe(false);
  expect(isValidDockTree(tree, ['a'])).toBe(false);
  const cyclic = branch('row', [50, 50], a, b);
  cyclic.children[1] = cyclic;
  expect(isValidDockTree(cyclic, ['a', 'b'])).toBe(false);
});

it('reports invalid host edits and keeps no-op commands on the same released tree', () => {
  const a = tab('a');
  const b = tab('b');
  const tree = branch('row', [40, 60], a, b);
  expect(() => activatePanel({ ...a, panels: [] }, 'a')).toThrow('empty layout');
  expect(() => activatePanel(tree, 'missing')).toThrow('unknown panel "missing"');
  expect(() => addPanel(tree, 'a', { panelId: 'b', position: 'right' })).toThrow('already exists');
  expect(() => addPanel(tree, 'c', { panelId: 'missing', position: 'right' })).toThrow('unknown panel');
  expect(() => removePanel(a, 'a')).toThrow('cannot remove the last panel');
  expect(() => removePanel(tree, 'missing')).toThrow('unknown panel');
  expect(movePanel(tree, 'a', { panelId: 'a', position: 'top' })).toBe(tree);
  expect(applyPercentEdit(tree, { kind: 'activate', panelId: 'missing' })).toBe(tree);
  expect(applyPercentEdit(tree, { kind: 'resizeRow', index: 0, heights: [500] })).toBe(tree);
  expect(groupOf(tree, 'missing')).toBeUndefined();
  const group = groupOf(tree, 'a')!;
  group.panels.push('c');
  expect(tree.children[0]).toEqual(tab('a'));
});

it('applies the host sash to a nested branch without quantizing unrelated percentages', () => {
  const inner = branch('column', [25, 75], tab('a'), tab('b'));
  const c = tab('c');
  const tree = branch('row', [39.123456, 60.876544], inner, c);
  expect(() => resizeBoundary(tree, [2], 0, 1, [0, 0])).toThrow('no branch at that path');
  expect(() => resizeBoundary(tree, [1], 0, 1, [0, 0])).toThrow('no branch at that path');
  for (const index of [-1, 0.5, 1]) {
    expect(() => resizeBoundary(tree, [0], index, 1, [0, 0])).toThrow('no boundary at that index');
  }
  expect(resizeBoundary(tree, [0], 0, 0, [10, 20])).toBe(tree);
  expect(applyPercentEdit(tree, { kind: 'resizeBoundary', path: { row: 0, path: [0] }, index: 0, delta: 800000, minimums: [100000, 200000] }))
    .toEqual(branch('row', tree.sizes, branch('column', [80, 20], tab('a'), tab('b')), c));
  expect(applyPercentEdit(tree, { kind: 'resize', path: { row: 0, path: [0] }, px: [20, 80], index: 0,
    limits: [{ minimum: 0, maximum: 100 }, { minimum: 0, maximum: 100 }] }))
    .toEqual(branch('row', tree.sizes, branch('column', [20, 80], tab('a'), tab('b')), c));
});

it('refuses a legacy boundary resize when the second child has no share', () => {
  const tree: DockNode = branch('row', [100], tab('a'), tab('b'));
  expect(resizeBoundary(tree, [], 0, 2, [0, 0])).toBe(tree);
  expect(tree).toEqual(branch('row', [100], tab('a'), tab('b')));
});

it('keeps dropped tabs active and retains exact weights on unaffected board branches', () => {
  const source = { type: 'group' as const, active: 'b', panels: ['a', 'b', 'c'] };
  const right = branch('column', [23.45789, 76.54211], tab('d'), tab('e'));
  const tree = branch('row', [45, 55], source, right);
  expect(applyPercentEdit(tree, drop([], { root: 'right' }))).toBe(tree);
  expect(applyPercentEdit(tree, drop(['a'], { below: 0 }))).toBe(tree);
  expect(applyPercentEdit(tree, drop(['a'], { panelId: 'b', position: 'center' }))).toBe(tree);
  expect(applyPercentEdit(tree, drop(['a', 'b', 'c'], { panelId: 'b', position: 'top' }))).toBe(tree);
  expect(applyPercentEdit(source, drop(['a', 'b', 'c'], { root: 'right' }))).toBe(source);
  expect(applyPercentEdit(tree, drop(['a'], { panelId: 'gone', position: 'right' }))).toBe(tree);
  expect(applyPercentEdit(tree, drop(['a'], { panelId: 'b', position: 'center' }, 2))).toEqual(
    branch('row', [45, 55], { type: 'group', active: 'a', panels: ['b', 'c', 'a'] }, right),
  );
  const moved = applyPercentEdit(tree, drop(['a', 'b'], { root: 'left' }));
  expect(moved).toEqual(branch('row', [1 / 3 * 100, 1 / 3 * 100, 1 / 3 * 100],
    { type: 'group', active: 'b', panels: ['a', 'b'] }, tab('c'), right));
  expect(moved.type === 'branch' && moved.children[2]).toBe(right);
  expect(applyPercentEdit(tree, { kind: 'structure', root: branch('row', [1, 3], tab('x'), tab('y')) })).toEqual(
    branch('row', [25, 75], tab('x'), tab('y')),
  );
});
}


// Board percent normalization
{
const group = (...panels: string[]): Extract<DockNode, { type: 'group' }> => ({ type: 'group', panels, active: panels[0]! });
const row = (sizes: number[], ...children: DockNode[]): DockNode =>
  ({ type: 'branch', dir: 'row', sizes, children });

it('preserves the board byte values when an activation changes no tab', () => {
  const original = row([33.333_333, 66.666_667], group('a', 'b'), group('c'));
  expect(applyPercentEdit(original, { kind: 'activate', panelId: 'a' })).toBe(original);
  expect(applyPercentEdit(original, { kind: 'activate', panelId: 'b' })).toEqual(
    row([33.333_333, 66.666_667], { ...group('a', 'b'), active: 'b' }, group('c')),
  );
});

it('honors an explicit native tab index and preserves the previous split ratio', () => {
  const original = row([29, 71], group('a', 'b', 'c'), group('d'));
  const dropped = applyPercentEdit(original, {
    kind: 'drop', panels: ['c'], whole: false, target: { panelId: 'a', position: 'center' }, tabIndex: 0,
  });
  expect(dropped).toEqual(row([29, 71], { type: 'group', panels: ['c', 'a', 'b'], active: 'c' }, group('d')));
});

it('declines cyclic and malformed board trees with an otherwise matching panel set', () => {
  const cyclic: { type: string; dir: string; sizes: number[]; children: unknown[] } =
    { type: 'branch', dir: 'row', sizes: [20, 80], children: [] };
  cyclic.children.push(cyclic, group('a'));
  const validate = () => isValidDockTree(cyclic, ['a']);
  expect(validate).not.toThrow();
  expect(validate()).toBe(false);
  const scalarPanels = () => isValidDockTree({ type: 'group', panels: 'a', active: 'a' }, ['a']);
  expect(scalarPanels).not.toThrow();
  expect(scalarPanels()).toBe(false);
  const nullPanels = () => isValidDockTree({ type: 'group', panels: null, active: 'a' }, ['a']);
  expect(nullPanels).not.toThrow();
  expect(nullPanels()).toBe(false);
  expect(isValidDockTree(row([NaN, 100], group('a'), group('b')), ['a', 'b'])).toBe(false);
});
}


// Percent adapter and integer tree boundaries
{
const tabs = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const p = tabs('p');
const a = tabs('a');
const b = tabs('b');
const ab = tabs('a', 'b');
const tree = branch('row', [30, 70], p, ab);
const withActiveB = { ...ab, active: 'b' };

type Drop = Extract<DockEdit, { kind: 'drop' }>;
const drop = (panels: string[], target: Drop['target'], tabIndex?: number): Drop =>
  ({ kind: 'drop', panels, whole: false, target, tabIndex });

const cases: [string, DockNode, DockEdit, DockNode | 'same'][] = [
  ['absent dragged ID and absent destination', tree, drop(['missing'], { panelId: 'absent', position: 'left' }), 'same'],
  ['absent dragged ID with a live destination', tree, drop(['new'], { panelId: 'p', position: 'center' }),
    branch('row', [50, 50], { ...tabs('p', 'new'), active: 'new' }, ab)],
  ['live source and missing destination', tree, drop(['b'], { panelId: 'absent', position: 'center' }), 'same'],
  ['same group center without index', tree, drop(['b'], { panelId: 'a', position: 'center' }), 'same'],
  ['same group center with an index', tree, drop(['b'], { panelId: 'a', position: 'center' }, 0),
    branch('row', [30, 70], p, { ...withActiveB, panels: ['b', 'a'] })],
  ['same group edge of a subset', tree, drop(['b'], { panelId: 'a', position: 'top' }),
    branch('row', [50, 50], p, branch('column', [50, 50], b, a))],
  ['same group edge of the full group', tree, drop(['a', 'b'], { panelId: 'a', position: 'top' }), 'same'],
  ['root edge', tree, drop(['b'], { root: 'top' }),
    branch('column', [50, 50], b, branch('row', [50, 50], p, a))],
  ['moves a whole group and preserves the active tab', branch('row', [30, 70], p, withActiveB),
    { ...drop(['a', 'b'], { panelId: 'p', position: 'center' }), whole: true },
    { ...tabs('p', 'a', 'b'), active: 'b' }],
];
it.each(cases)('applyPercentEdit: %s', (_title, input, edit, expected) => {
  const updated = applyPercentEdit(input, edit);
  if (expected === 'same') expect(updated).toBe(input);
  else expect(updated).toEqual(expected);
});

it('insert refuses a branch as a saved tab payload', () => {
  const layout = { mode: 'fit' as const, root: p };
  const slot = { panels: ['a'], path: [], index: 1, remaining: p, tab: { group: ['p', 'a'], at: 1 } };
  const group = branch('row', [1, 1], a, b);
  expect(insert(layout, group, { slot, row: 0, path: [], index: 1 }, { ofTarget: 0 }).layout).toBe(layout);
});

it('normalizes a non-string entry that occurs after a valid tab', () => {
  expect(normalizeTree({ type: 'group', panels: ['p', 5, 'a'], active: 'p' })).toEqual(tabs('p', 'a'));
});

it('keeps exact original weights at the flattening capacity boundary', () => {
  const child = branch('row', [2, 3], a, b);
  const parent = branch('row', [CAP - 10, 10], p, child);
  const result = flattenChild(parent, 1, child);
  expect(result.rebased).toBe(false);
  expect(result.branch.sizes).toEqual([CAP - 10, 4, 6]);
});

it('a layout path missing before its last segment resolves to undefined', () => {
  expect(nodeAt(tree, [7, 0])).toBeUndefined();
});

it('orders all groups at the same vertical offset left to right', () => {
  const root = branch('row', [1, 1, 1, 1, 1], ...Array.from({ length: 5 }, (_, index) =>
    branch('column', [3, 7], tabs(`top-${index}`), tabs(`bottom-${index}`))));
  expect(readingOrder(root).map(group => group.active)).toEqual([
    'top-0', 'top-1', 'top-2', 'top-3', 'top-4', 'bottom-0', 'bottom-1', 'bottom-2', 'bottom-3', 'bottom-4',
  ]);
});

it('refuses percent weights that look numeric without a numeric type', () => {
  expect(validPercentSizes([new Number(35), 65], 2)).toBe(false);
});

it('returns the complete group by identity when every declared panel is already present', () => {
  expect(normalizeDockTree(ab, ['a', 'b'])).toBe(ab);
});

it('validates each tab against the declared panel IDs', () => {
  expect(isValidDockTree(branch('row', [30, 70], p, ab), ['p', 'a', 'different'])).toBe(false);
});

it('rejects a branch whose layout weights exceed the percent tolerance', () => {
  expect(isValidDockTree({}, [])).toBe(false);
  expect(isValidDockTree(branch('row', [30, 70.02], p, a), ['p', 'a'])).toBe(false);
});

it('reuses a released layout with exact nesting when selecting the current tab', () => {
  const nested = branch('row', [65, 35], p, branch('row', [36, 64], a, b));
  expect(activatePanel(nested, 'a')).toBe(nested);
});
}
