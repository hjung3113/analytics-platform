import { createDockview } from 'dockview-react';
import { describe, expect, it } from 'vitest';
import { readEngineStructure, toEngineLayout, type EngineLayout } from '../engineModel';
import { decodeV1Tree } from '../percent';
import type { DockNode } from '../schema';
import { installResizeObserver } from './harness';

const group = (panels: string[], active = panels[0]!): DockNode => ({ type: 'group', panels, active });
const row = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'row', sizes, children });
const column = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'column', sizes, children });
const PANELS = ['a', 'b', 'c', 'd'].map(id => ({ id, title: `T${id}` }));
const MIN = { width: 100, height: 50 };

const fit = (tree: DockNode) => ({ mode: 'fit' as const, root: decodeV1Tree(tree)! });

describe('engine layout round trip', () => {
  it.each<[string, DockNode]>([
    ['one group', group(['a', 'b', 'c', 'd'], 'c')],
    ['a row', row([60, 40], group(['a', 'b'], 'b'), group(['c', 'd']))],
    ['a column', column([25, 75], group(['a']), group(['b', 'c', 'd']))],
    ['nested row/column', row([30, 70], group(['a']), column([40, 60], group(['b']), row([50, 50], group(['c']), group(['d']))))],
  ])('%s survives to the engine shape and back', (_name, tree) => {
    const engine = toEngineLayout(fit(tree), PANELS, MIN, { width: 1200, height: 800 });
    expect(readEngineStructure(engine.grid, fit(tree).root)).toEqual(fit(tree).root);
  });

  it('refuses a native readback with an empty leaf and a changed sibling', () => {
    const tree = row([60, 40], group(['a', 'b'], 'a'), group(['c']));
    const previous = fit(tree).root;
    const bounds = { width: 800, height: 600 };
    const incomplete = toEngineLayout({
      mode: 'fit', root: row([60, 40], group(['a', 'b'], 'b'), group([], '')),
    }, PANELS.slice(0, 2), MIN, bounds);
    const observer = installResizeObserver();
    const host = document.body.appendChild(document.createElement('div'));
    const createComponent = () => ({ element: document.createElement('div'), init() {} });
    const api = createDockview(host, {
      disableAutoResizing: true,
      createComponent,
      createTabComponent: createComponent,
    });
    try {
      api.layout(bounds.width, bounds.height);
      api.fromJSON(incomplete as ReturnType<typeof api.toJSON>);
      const { grid } = api.toJSON() as unknown as EngineLayout;
      expect(grid.root.data).toMatchObject([
        { type: 'leaf', data: { views: ['a', 'b'], activeView: 'b' } },
        { type: 'leaf', data: { views: [], activeView: undefined } },
      ]);
      expect(readEngineStructure(grid, previous)).toBe(previous);
      expect(previous).toEqual(fit(tree).root);
    } finally {
      api.dispose();
      host.remove();
      observer.restore();
    }
  });

  it('keeps matching split weights and ignores native sizes for a new split', () => {
    const survivingColumn = column([25, 75], group(['c']), group(['d']));
    const previous = fit(row([60, 40], group(['a', 'b']), survivingColumn));
    const next = fit(row([80, 10, 10], group(['a']), column([80, 20], group(['c']), group(['d'])), group(['b'])));
    const engine = toEngineLayout(next, PANELS, MIN, { width: 1200, height: 800 });
    expect(readEngineStructure(engine.grid, previous.root)).toEqual({
      type: 'branch', dir: 'row', sizes: [1, 1, 1],
      children: [group(['a']), fit(survivingColumn).root, group(['b'])],
    });
  });

  it('describes every panel as always-rendered with our components and the minimum size', () => {
    const engine = toEngineLayout(fit(row([50, 50], group(['a']), group(['b']))), PANELS.slice(0, 2), MIN, { width: 800, height: 600 });
    expect(engine.panels.a).toEqual({ id: 'a', contentComponent: 'panel', tabComponent: 'tab', title: 'Ta', renderer: 'always', minimumWidth: 100, minimumHeight: 50 });
    expect(Object.keys(engine.panels)).toEqual(['a', 'b']);
  });

  it('puts px sizes on the engine convention: children carry the extent along their parent, the root the orthogonal one', () => {
    const engine = toEngineLayout(fit(row([25, 75], group(['a']), group(['b']))), PANELS.slice(0, 2), MIN, { width: 800, height: 600 });
    expect(engine.grid.orientation).toBe('HORIZONTAL');
    expect(engine.grid.root.size).toBe(600);
    expect(engine.grid.root.data.map(node => node.size)).toEqual([200, 600]);
    const column = toEngineLayout(fit({ type: 'branch', dir: 'column', sizes: [25, 75], children: [group(['a']), group(['b'])] }), PANELS.slice(0, 2), MIN, { width: 800, height: 600 });
    expect(column.grid.orientation).toBe('VERTICAL');
    expect(column.grid.root.size).toBe(800);
    expect(column.grid.root.data.map(node => node.size)).toEqual([150, 450]);
  });

  it('a same-direction nest is flattened before it reaches the engine', () => {
    const engine = toEngineLayout(fit(row([50, 50], group(['a']), row([50, 50], group(['b']), group(['c'])))), PANELS.slice(0, 3), MIN, { width: 800, height: 600 });
    expect(engine.grid.root.data).toHaveLength(3);
    expect(engine.grid.root.data.map(node => node.size)).toEqual([400, 200, 200]);
  });
});
