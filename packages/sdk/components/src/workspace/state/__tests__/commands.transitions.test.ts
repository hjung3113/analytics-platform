import { expect, it } from 'vitest';
import { type Slot, removePanels } from '../../../dock/engine/edit';
import type { FreeNode, StackRow } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';
import { layoutWithRowPx } from '../rows';
import { readWorkspace } from '../read';

// Panel intent and mode changes
{
const tabs = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const p = tabs('p');
const a = tabs('a');
const b = tabs('b');
const c = tabs('c');
const pa = tabs('p', 'a');
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const context = (panelIds: string[], spec: Partial<WorkspaceSpec> = {}): Ctx => ({
  spec: { panelIds, primaryId: 'p', presets: [], initialPreset: 'base', ...spec },
  viewport: null,
});
const measured = { visible: 710, oneRow: 601, fitBaseline: 900 };

function shape(node: FreeNode): unknown {
  return node.type === 'group' ? node.panels : node.children.map(shape);
}
function layoutShape(state: WorkspaceState): unknown {
  return state.layout.mode === 'fit' ? shape(state.layout.root) : state.layout.rows.map(row => shape(row.node));
}

const pinCases: [string, FreeNode, FreeNode, string[], unknown][] = [
  ['joins the preset tab peer', branch('row', [35, 65], p, tabs('b', 'a')), branch('row', [35, 65], p, b), [], [['p'], ['b', 'a']]],
  ['inserts at the preset below row', branch('column', [40, 20, 40], p, a, b), branch('column', [40, 40], p, b), ['a'], [['p'], ['a'], ['b']]],
  ['reopens a flattened pair next to the first surviving sibling', branch('row', [40, 60], p, branch('column', [75, 25], b, a)),
    branch('row', [2, 3], p, b), [], [['p'], [['b'], ['a']]]],
  ['restores the middle of a three-child branch', branch('row', [20, 30, 50], p, a, b), branch('row', [2, 5], p, b), [], [['p'], ['a'], ['b']]],
  ['joins a secondary group when absent from the preset', branch('row', [30, 70], p, b), branch('row', [3, 7], p, b), [], [['p'], ['b', 'a']]],
];
it.each(pinCases)('T-pin: %s', (_label, preset, root, below, expected) => {
  const ctx = context(['p', 'a', 'b'], { below, presets: [{ id: 'base', layout: preset }] });
  const state = { ...fit(root), panels: { a: { place: { at: 'hidden' as const } } } };
  const pinned = applyCommand(state, { type: 'pinOpen', panelId: 'a' }, ctx);
  expect(layoutShape(pinned)).toEqual(expected);
  expect(pinned.panels?.a).toBeUndefined();
  if (_label === 'inserts at the preset below row' || _label === 'restores the middle of a three-child branch') {
    if (pinned.layout.mode !== 'fit' || pinned.layout.root.type !== 'branch') throw new Error('Expected a fit branch');
    const { sizes } = pinned.layout.root;
    expect(sizes[1]! / sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(below.length ? 0.2 : 0.3, 8);
  }
});

const survivingRoot = branch('column', [2, 3, 5], p, b, c);
const originalBranch = branch('column', [2, 4, 3, 5], p, a, b, c);
const projected: Slot = { panels: ['a'], path: [], index: 1, branch: originalBranch, share: { w: 2, of: 7 }, remaining: survivingRoot };
const modeCases: [string, Slot, boolean][] = [
  ['projects a root column slot', projected, true],
  ['keeps a tab slot', { panels: ['a'], path: [], index: 1, tab: { group: ['p', 'a'], at: 1 }, remaining: survivingRoot }, false],
  ['keeps a row branch slot', { ...projected, branch: { ...originalBranch, dir: 'row' as const } }, false],
  ['keeps a nested column slot', { ...projected, path: [0] }, false],
  ['keeps a flattened column slot', { ...projected, flatten: { k: 1, before: [2, 3, 5] } }, false],
  ['keeps a slot with no remaining witness', { ...projected, remaining: undefined }, false],
  ['keeps a slot with different remaining structure', { ...projected, remaining: branch('column', [2, 3, 5], b, p, c) }, false],
];
it.each(modeCases)('T-mode: %s', (_label, slot, shouldProject) => {
  const state = { ...fit(survivingRoot), memory: { departures: [{ panelId: 'a', slot, outside: ['p'] }] } };
  const ctx = context(['p', 'b', 'c']);
  const next = applyCommand(state, { type: 'mode', mode: 'stack' }, ctx);
  expect(next.memory?.departures).toEqual(shouldProject
    ? [{ panelId: 'a', slot: { panels: ['a'], path: [], index: 1, share: {}, rowsAfter: [p, b, c] } }]
    : state.memory.departures);
  if (shouldProject) {
    const back = applyCommand(next, { type: 'mode', mode: 'fit' }, ctx);
    expect(back.memory?.departures).toEqual(next.memory?.departures);
    expect(layoutShape(back)).toEqual([['p'], ['b'], ['c']]);
  }
});

const enterCases: [string, FreeNode, Ctx['viewport'], string[], (number | undefined)[]][] = [
  ['group without viewport', pa, null, ['p', 'a'], [undefined]],
  ['group with viewport', pa, measured, ['p', 'a'], [undefined]],
  ['row without viewport', branch('row', [1, 2], p, a), null, ['p', 'a'], [undefined]],
  ['row with viewport', branch('row', [1, 2], p, a), measured, ['p', 'a'], [undefined]],
  ['two rows without viewport', branch('column', [2, 3], p, a), null, ['p', 'a'], [undefined, undefined]],
  ['two rows with viewport', branch('column', [2, 3], p, a), measured, ['p', 'a'], [360, 540]],
  ['three rows without viewport', branch('column', [1, 3, 6], p, a, b), null, ['p', 'a', 'b'], [undefined, undefined, undefined]],
  ['three rows with viewport', branch('column', [1, 3, 6], p, a, b), measured, ['p', 'a', 'b'], [200, 324, 648]],
];
it.each(enterCases)('T-enter: %s', (_label, root, viewport, ids, heights) => {
  const next = applyCommand(fit(root), { type: 'mode', mode: 'stack' }, { ...context(ids), viewport });
  if (next.layout.mode !== 'stack') throw new Error('Expected stack mode');
  expect(next.layout.rows.map(row => row.px)).toEqual(heights);
});

const showCases: [boolean, boolean, 'fit' | 'stack', unknown][] = [
  [false, false, 'fit', [['p'], ['b', 'a']]],
  [false, true, 'fit', [['p', 'a'], ['b']]],
  [true, false, 'fit', [[['p'], ['b']], ['a']]],
  [true, true, 'fit', [['p', 'a'], ['b']]],
  [false, false, 'stack', [[['p'], ['b', 'a']]]],
  [false, true, 'stack', [[['p', 'a'], ['b']]]],
  [true, false, 'stack', [[['p'], ['b']], ['a']]],
  [true, true, 'stack', [[['p'], ['b']], ['a']]],
];
it.each(showCases)('T-show: below=%s preset peer=%s mode=%s', (isBelow, hasPeer, mode, expected) => {
  const node = branch('row', [2, 3], p, b);
  const preset = hasPeer ? branch('row', [40, 60], pa, b) : branch('column', [40, 60], node, a);
  const ctx = context(['p', 'a', 'b'], { below: isBelow ? ['a'] : [], presets: [{ id: 'base', layout: preset }] });
  const base = fit(node);
  const layout = mode === 'fit' ? base.layout : { mode: 'stack' as const, rows: [{ node }] };
  const hidden = { ...base, layout, panels: { a: { place: { at: 'hidden' as const } } } };
  const next = applyCommand(hidden, { type: 'show', panelId: 'a' }, ctx);
  expect(layoutShape(next)).toEqual(expected);
  expect(next.panels?.a).toBeUndefined();
});

const box = { x: 17, y: 21, width: 350, height: 220 };
const intentRoot = branch('row', [2, 3, 5], p, a, b);
const intentHome = fit(intentRoot);
const intentCtx = context(['p', 'a', 'b'], {
  features: { edges: ['right'], returnTo: 'slot', panels: { a: { autoHide: true, popout: true, dock: 'right' } } },
});
const command = (state: WorkspaceState, type: Extract<Command, { panelId: string }>['type']) =>
  applyCommand(state, { type, panelId: 'a' } as Command, intentCtx);
const collapse = (state: WorkspaceState) => applyCommand(state, { type: 'collapse', panelId: 'a', edge: 'right' }, intentCtx);

it.each(['hide', 'collapse', 'float', 'popout'] as const)('T-intent: %s saves a slot and returns exactly', departure => {
  const next = departure === 'collapse' ? collapse(intentHome)
    : departure === 'float' ? applyCommand(intentHome, { type: departure, panelId: 'a', box }, intentCtx)
      : command(intentHome, departure);
  const intent = next.panels?.a;
  expect(intent?.slot).toMatchObject({ panels: ['a'], path: [], index: 1, branch: intentRoot, share: { w: 3, of: 10 } });
  expect(intent?.edge).toBe(departure === 'collapse' ? 'right' : undefined);
  expect(intent?.home).toBe(departure === 'popout' ? 'free' : undefined);
  expect(layoutShape(next)).toEqual([['p'], ['b']]);
  const returnType = departure === 'hide' ? 'show' : departure === 'collapse' ? 'pinOpen' : departure === 'float' ? 'dock' : 'popin';
  const back = command(next, returnType);
  expect(back.layout).toEqual(intentHome.layout);
  expect(back.panels?.a).toEqual(departure === 'collapse' ? { place: { at: 'free' }, edge: 'right', slot: intent?.slot } : undefined);
});

it('T-intent: carries the edge, slot and edge home through peek, dock, popout and popin', () => {
  const collapsed = collapse(intentHome);
  const slot = collapsed.panels?.a?.slot;
  const overlay = command(collapsed, 'peek');
  const docked = command(overlay, 'dockEdge');
  const undocked = command(docked, 'dismiss');
  for (const [state, open] of [[overlay, 'overlay'], [docked, 'docked'], [undocked, 'closed']] as const) {
    expect(state.panels?.a).toEqual({ place: { at: 'edge', edge: 'right', order: 0, open }, edge: 'right', slot });
  }
  const away = command(docked, 'popout');
  expect(away.panels?.a).toEqual({ place: { at: 'popout', box: null, edgeOrder: 0 }, edge: 'right', slot, home: 'edge' });
  expect(command(away, 'popin')).toEqual(undocked);
  expect(command(undocked, 'pinOpen').layout).toEqual(intentHome.layout);
});

it('T-intent: floats away from an edge and returns from popout to the free layout', () => {
  const collapsed = collapse(intentHome);
  const slot = collapsed.panels?.a?.slot;
  const floating = applyCommand(collapsed, { type: 'float', panelId: 'a', box }, intentCtx);
  expect(floating.panels?.a).toEqual({ place: { at: 'float', box }, edge: 'right', slot });
  const moved = applyCommand(floating, { type: 'moveFloat', panelId: 'a', box: { ...box, x: 23 } }, intentCtx);
  const away = command(moved, 'popout');
  expect(away.panels?.a).toEqual({ place: { at: 'popout', box: { ...box, x: 23 } }, edge: 'right', slot, home: 'free' });
  const back = command(away, 'popin');
  expect(back.layout).toEqual(intentHome.layout);
  expect(back.panels?.a).toEqual({ place: { at: 'free' }, edge: 'right', slot });
});

it.each(['move', 'split'] as const)('T-intent: %s discards the old slot on explicit placement and retains the remembered edge', type => {
  const state = collapse(intentHome);
  const moved = applyCommand(state, { type, panelId: 'a', target: { panelId: 'b', position: 'center' } }, intentCtx);
  expect(layoutShape(moved)).toEqual([['p'], ['b', 'a']]);
  expect(moved.panels?.a).toEqual({ place: { at: 'free' }, edge: 'right' });
  expect(moved.memory?.receivers).toEqual({ a: ['b'] });
});

it('T-enter: applies the preset weights when staging leaves its stack row count intact', () => {
  const root = branch('column', [10, 30, 60], p, a, b);
  const spec = context(['p', 'a', 'b'], { presets: [{ id: 'base', layout: root }] }).spec;
  const ctx = { spec, viewport: measured };
  const state = applyCommand(fit(root), { type: 'mode', mode: 'stack' }, ctx);
  const next = applyCommand(state, { type: 'preset', id: 'base' }, ctx);
  if (next.layout.mode !== 'stack') throw new Error('Expected stack mode');
  expect(next.layout.rows.map(row => row.px)).toEqual([200, 324, 648]);
});

it('T-enter: drops the preset weights when staging adds a declared bottom row', () => {
  const root = branch('column', [20, 80], p, a);
  const spec = context(['p', 'a', 'b'], { below: ['b'], presets: [{ id: 'base', layout: root }] }).spec;
  const ctx = { spec, viewport: measured };
  const state = applyCommand(fit(root), { type: 'mode', mode: 'stack' }, ctx);
  const next = applyCommand(state, { type: 'preset', id: 'base' }, ctx);
  if (next.layout.mode !== 'stack') throw new Error('Expected stack mode');
  expect(next.layout.rows.map(row => [shape(row.node), row.px])).toEqual([[['p'], 360], [['a'], 360], [['b'], 360]]);
});
}


// Visibility, shell edges and measured rows
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const a = group('a');
const b = group('b');
const c = group('c');
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const stack = (...rows: StackRow[]): WorkspaceState => ({ ...fit(a), layout: { mode: 'stack', rows } });
const context = (panelIds: string[], root: FreeNode = a): Ctx => ({
  spec: { panelIds, primaryId: 'a', initialMode: 'fit', initialPreset: 'base', presets: [{ id: 'base', layout: root }] },
  viewport: null,
});

it('reopens a stack panel beside the first non-primary group when its preset peers are gone', () => {
  const ctx = context(['a', 'b', 'c']);
  const state: WorkspaceState = { ...stack({ node: a, px: 380 }, { node: c, px: 460 }), panels: { b: { place: { at: 'hidden' } } } };
  expect(applyCommand(state, { type: 'show', panelId: 'b' }, ctx)).toEqual(
    stack({ node: a, px: 380 }, { node: { ...b, panels: ['c', 'b'] }, px: 460 }),
  );
});

it('clears the old edge when an edge panel is hidden', () => {
  const ctx = context(['a', 'b']);
  const state: WorkspaceState = {
    ...fit(a), panels: { b: { place: { at: 'edge', edge: 'left', open: 'closed', order: 1 }, edge: 'left' } },
  };
  expect(applyCommand(state, { type: 'hide', panelId: 'b' }, ctx)).toEqual({
    ...fit(a), panels: { b: { place: { at: 'hidden' } } },
  });
});

it('retains the old edge when moving an edge panel onto a live group', () => {
  const ctx = context(['a', 'b']);
  const state: WorkspaceState = {
    ...fit(a), panels: { b: { place: { at: 'edge', edge: 'left', open: 'closed', order: 1 }, edge: 'left' } },
  };
  const moved = applyCommand(state, { type: 'move', panelId: 'b', target: { panelId: 'a', position: 'center' } }, ctx);
  expect(moved).toEqual({
    ...fit({ ...b, panels: ['a', 'b'] }), arranged: true, panels: { b: { place: { at: 'free' }, edge: 'left' } },
    memory: { marked: ['b'], receivers: { b: ['a'] } },
  });
});

it('carries measured stack heights through a renderer structure edit', () => {
  const ctx = context(['a', 'b']);
  const root = { type: 'branch' as const, dir: 'column' as const, children: [b, a], sizes: [1, 1] };
  const result = applyCommand(stack({ node: a, px: 380 }, { node: b, px: 460 }), { type: 'engineEdit', edit: { kind: 'structure', root } }, ctx);
  expect(result).toEqual({ ...stack({ node: b, px: 460 }, { node: a, px: 380 }), arranged: true });
});

it('clears placement snapshots through a preset switch', () => {
  const base = context(['a']);
  const ctx = { ...base, spec: { ...base.spec, presets: [...base.spec.presets, { id: 'alternate', layout: a }] } };
  const state: WorkspaceState = { ...fit(a), memory: { marked: ['a'] } };
  expect(applyCommand(state, { type: 'preset', id: 'alternate' }, ctx)).toEqual({
    ...fit(a), preset: 'alternate', arranged: true,
  });
});

it('uses the top shell edge when docking a panel without a remembered or declared edge', () => {
  const ctx = context(['a', 'b'], { type: 'branch', dir: 'row', sizes: [1, 1], children: [a, b] });
  const live = readWorkspace(null, ctx.spec, ctx);
  const closed = applyCommand(live, { type: 'dockEdge', panelId: 'b' }, ctx);
  expect(closed.layout).toEqual(fit(a).layout);
  expect(closed.panels?.b).toMatchObject({ place: { at: 'edge', edge: 'top', open: 'docked', order: 0 }, edge: 'top' });
});

it('repairs a later stack tab group without losing its measured height', () => {
  const ctx = context(['a', 'b', 'c']);
  const state = stack({ node: a, px: 380 }, { node: { type: 'group', panels: ['a', 'b', 'c'], active: 'c' }, px: 460 });
  expect(readWorkspace(state, ctx.spec, ctx)).toEqual({
    ...stack({ node: a, px: 380 }, { node: { ...c, panels: ['b', 'c'] }, px: 460 }), arranged: true,
  });
});

it('applies the newly split row minimum after inserting into a measured row', () => {
  const base = context(['a', 'b']);
  const spec = {
    ...base.spec, panelSplits: { b: { before: 'a', share: 500_000 } },
    rowMinimum: (node: FreeNode) => node.type === 'branch' ? 500 : 300,
  };
  const result = readWorkspace(stack({ node: a, px: 380 }), spec, { ...base, spec });
  expect(result.layout).toMatchObject({ mode: 'stack', rows: [{ node: { type: 'branch', dir: 'row', children: [b, a] }, px: 500 }] });
});

it('uses fallback tab placement when a restored branch replaces another return’s tab target', () => {
  const ctx = context(['a', 'b', 'c']);
  const spec = { ...ctx.spec, below: ['c'] };
  const original = fit({ type: 'branch', dir: 'row', sizes: [2, 1], children: [a, b] });
  const removal = removePanels(original.layout, new Set(['b']));
  const state: WorkspaceState = {
    ...fit(a), memory: { departures: [
      { panelId: 'b', slot: removal.slots[0]! },
      { panelId: 'c', slot: { panels: ['c'], path: [], index: 1, remaining: a, tab: { group: ['a', 'c'], at: 1 } } },
    ] },
  };
  const restored = readWorkspace(state, spec, { ...ctx, spec });
  expect(restored).toEqual({
    ...fit({
      type: 'branch', dir: 'row', sizes: [2, 1],
      children: [{ ...a, panels: ['a', 'c'] }, b],
    }),
    arranged: false,
  });
});

it('keeps a measured companion height instead of redistributing the automatic viewport', () => {
  const base = context(['a', 'b']);
  const ctx: Ctx = {
    spec: { ...base.spec, below: ['b'] }, viewport: { visible: 900, fitBaseline: 1000, oneRow: 900 },
  };
  const state = stack({ node: a }, { node: b, px: 405 });
  expect(layoutWithRowPx(state, ctx)).toEqual(stack({ node: a, px: 360 }, { node: b, px: 405 }).layout);
});
}
