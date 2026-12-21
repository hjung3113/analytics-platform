import { describe, expect, it } from 'vitest';
import { drawEngineLayout } from '../engineModel';
import { insertDrop, removePanels } from '../engine/edit';
import { groups } from '../engine/tree';
import { drawDock } from '../layoutGeometry';
import { decodeV1Tree, encodeV1Tree } from '../percent';
import type { DockNode } from '../schema';

const group = (panels: string[], active = panels[0]!): DockNode => ({ type: 'group', panels, active });
const row = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'row', sizes, children });
const column = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'column', sizes, children });
const PANELS = ['a', 'b', 'c', 'd'].map(id => ({ id, title: `T${id}`, render: () => null }));
const MIN = { width: 100, height: 50 };

const fit = (tree: DockNode) => ({ mode: 'fit' as const, root: decodeV1Tree(tree)! });

const draw = (tree: DockNode, width = 800, height = 600) => drawEngineLayout(fit(tree), PANELS, MIN, { width, height }, 0);

describe('renderer layout projection', () => {
  it.each<[string, DockNode]>([
    ['one group', group(['a', 'b', 'c', 'd'], 'c')],
    ['a row', row([60, 40], group(['a', 'b'], 'b'), group(['c', 'd']))],
    ['a column', column([25, 75], group(['a']), group(['b', 'c', 'd']))],
    ['nested row/column', row([30, 70], group(['a']), column([40, 60], group(['b']), row([50, 50], group(['c']), group(['d']))))],
  ])('%s draws the stored tab order and selection without changing the tree', (_name, tree) => {
    const layout = fit(tree);
    const before = encodeV1Tree(layout.root);
    const projected = drawDock(layout, new Map(PANELS.map(panel => [panel.id, panel])), MIN, null, []);
    expect(projected.groups.map(({ group }) => group)).toEqual(groups(layout.root));
    expect(encodeV1Tree(layout.root)).toEqual(before);
  });

  it('refuses a drop whose destination has disappeared without changing the active tab', () => {
    const original = fit(row([60, 40], group(['a', 'b'], 'a'), group(['c'])));
    const removed = removePanels(original, new Set(['b'])).layout!;
    const invalid = insertDrop(original, removed, { type: 'group', panels: ['b'], active: 'b' }, { panelId: 'departed', position: 'center' });
    expect(invalid).toBe(removed);
    expect(groups(original.root)[0]?.active).toBe('a');
  });

  it('keeps surviving split weights and gives a new branch equal shares', () => {
    const original = fit(row([60, 40], group(['a', 'b']), column([25, 75], group(['c']), group(['d']))));
    const removed = removePanels(original, new Set(['b'])).layout!;
    const next = insertDrop(original, removed, { type: 'group', panels: ['b'], active: 'b' }, { root: 'right' });
    expect(next.mode).toBe('fit');
    if (next.mode !== 'fit') throw new Error('Expected fit layout');
    const saved = encodeV1Tree(next.root);
    expect(saved).toEqual(row(Array<number>(3).fill(1 / 3 * 100), group(['a']), column([25, 75], group(['c']), group(['d'])), group(['b'])));
  });

  it('draws each group with the declared active panel minimum', () => {
    const drawing = draw(row([5, 95], group(['a']), group(['b'])));
    expect(drawing.groups.map(({ group, box }) => [group.active, box.width, box.height])).toEqual([['a', 100, 600], ['b', 700, 600]]);
  });

  it('projects row tracks to widths and column tracks to heights', () => {
    expect(draw(row([25, 75], group(['a']), group(['b']))).groups.map(({ box }) => [box.width, box.height]))
      .toEqual([[200, 600], [600, 600]]);
    expect(draw(column([25, 75], group(['a']), group(['b']))).groups.map(({ box }) => [box.width, box.height]))
      .toEqual([[800, 150], [800, 450]]);
  });

  it('flattens a same-direction nest before drawing the three tracks', () => {
    const drawing = draw(row([50, 50], group(['a']), row([50, 50], group(['b']), group(['c']))));
    expect(drawing.splits).toHaveLength(1);
    expect(drawing.groups.map(({ box }) => box.width)).toEqual([400, 200, 200]);
  });
});
