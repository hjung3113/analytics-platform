import { expect, it } from 'vitest';
import { FULL } from '../../../dock/engine/shares';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { layoutWithRowPx } from '../rows';
import type { Ctx, WorkspaceSpec, WorkspaceState, Command } from '../types';

// Declared destinations and restored geometry
{
const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const split = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const context = (layout: FreeNode, panelIds: string[], overrides: Partial<WorkspaceSpec> = {}): Ctx => ({
  spec: { panelIds, primaryId: 'a', initialPreset: 'base', presets: [{ id: 'base', layout }], ...overrides },
  viewport: null,
});

it('returns a below-declared panel to its living preset tab peer without activating it', () => {
  const a = group('a');
  const ctx = context(group('a', 'b'), ['a', 'b'], { below: ['b'] });
  const hidden: WorkspaceState = { ...fit(a), panels: { b: { place: { at: 'hidden' } } } };
  const reopened = applyCommand(hidden, { type: 'show', panelId: 'b' }, ctx);
  expect(reopened).toEqual(fit(group('a', 'b')));
});

it('pins a below-declared panel between surviving preset rows using their saved shares', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')];
  const ctx = context(split('column', [20, 30, 30, 20], a, b, c, d), ['a', 'b', 'c', 'd'], { below: ['b'] });
  const hidden: WorkspaceState = {
    ...fit(split('column', [20, 30], a, c)),
    panels: { b: { place: { at: 'hidden' } }, d: { place: { at: 'hidden' } } },
  };
  const reopened = applyCommand(hidden, { type: 'pinOpen', panelId: 'b' }, ctx);
  expect(reopened).toEqual({
    ...fit(split('column', [20, 30, 30], a, b, c)), panels: { d: { place: { at: 'hidden' } } },
  });
});

it('pins a below-declared panel after a predecessor that has gained a tab', () => {
  const [a, b, c, d] = [group('a'), group('b'), group('c'), group('d')];
  const ctx = context(split('column', [20, 30, 30, 20], a, b, c, d), ['a', 'b', 'c', 'd'], { below: ['b'] });
  const hidden: WorkspaceState = {
    ...fit(split('column', [20, 30], group('a', 'd'), c)),
    panels: { b: { place: { at: 'hidden' } } },
  };
  expect(applyCommand(hidden, { type: 'pinOpen', panelId: 'b' }, ctx).layout)
    .toEqual({ mode: 'fit', root: split('column', [20, 21, 30], group('a', 'd'), b, c) });
});

it('remembers an edge and its order through external popout and popin', () => {
  const [a, b, c] = [group('a'), group('b'), group('c')];
  const root = split('row', [5, 2, 3], a, b, c);
  const ctx = context(root, ['a', 'b', 'c'], { features: { panels: { b: { popout: true } } } });
  const popOutFree = () => applyCommand(fit(root), { type: 'popout', panelId: 'b' }, ctx);
  expect(popOutFree).not.toThrow();
  expect(popOutFree().panels?.b).toMatchObject({ home: 'free', place: { at: 'popout', box: null } });
  const docked = applyCommand(fit(root), { type: 'collapse', panelId: 'c', edge: 'left' }, ctx);
  const bothDocked = applyCommand(docked, { type: 'collapse', panelId: 'b', edge: 'right' }, ctx);
  const popped = applyCommand(bothDocked, { type: 'popout', panelId: 'b' }, ctx);
  expect(popped.panels?.b).toMatchObject({ home: 'edge', edge: 'right', place: { at: 'popout', edgeOrder: 1, box: null } });
  const returned = applyCommand(popped, { type: 'popin', panelId: 'b' }, ctx);
  expect(returned.panels?.b).toMatchObject({ edge: 'right', place: { at: 'edge', edge: 'right', order: 1, open: 'closed' } });
  expect(returned.layout).toEqual({ mode: 'fit', root: a });
});

it('ignores peek and popout without panel declarations and leaves no sidecar records', () => {
  const [a, b] = [group('a'), group('b')];
  const root = split('row', [2, 1], a, b);
  const ctx = context(root, ['a', 'b'], { features: { edges: ['left'] } });
  const state = fit(root);
  const popout = () => applyCommand(state, { type: 'popout', panelId: 'b' }, ctx);
  const peek = () => applyCommand(state, { type: 'peek', panelId: 'b' }, ctx);
  const popin = () => applyCommand(state, { type: 'popin', panelId: 'b' }, ctx);
  expect(popout).not.toThrow();
  expect(peek).not.toThrow();
  expect(popin).not.toThrow();
  expect(popout()).toBe(state);
  expect(peek()).toBe(state);
  expect(popin()).toBe(state);
});

it('opens and docks an edge panel without an auto-hide or popout declaration', () => {
  const [a, b] = [group('a'), group('b')];
  const root = split('row', [2, 1], a, b);
  const ctx = context(root, ['a', 'b']);
  const original = fit(root);
  const edge = applyCommand(original, { type: 'collapse', panelId: 'b', edge: 'left' }, ctx);
  const peeked = applyCommand(edge, { type: 'peek', panelId: 'b' }, ctx);
  expect(peeked.panels?.b?.place).toEqual({ at: 'edge', edge: 'left', order: 0, open: 'overlay' });
  const docked = applyCommand(peeked, { type: 'dockEdge', panelId: 'b' }, ctx);
  expect(docked.panels?.b?.place).toEqual({ at: 'edge', edge: 'left', order: 0, open: 'docked' });
  expect(docked.layout).toEqual({ mode: 'fit', root: a });
});

it('drops a whole tab group into another split with its prior active tab selected', () => {
  const [b, c] = [group('b'), group('c')];
  const a = { ...group('a', 'x'), active: 'x' };
  const root = split('row', [1, 2, 3], a, b, c);
  const ctx = context(root, ['a', 'x', 'b', 'c']);
  const dropped = applyCommand(fit(root), {
    type: 'engineEdit', edit: { kind: 'drop', target: { panelId: 'c', position: 'center' }, panels: ['a', 'x'], whole: true },
  }, ctx);
  expect(dropped.layout).toEqual({
    mode: 'fit', root: split('row', [FULL / 2, FULL / 2], b, { ...group('c', 'a', 'x'), active: 'x' }),
  });
});

it('restores a maximized workspace without discarding the exact stored split', () => {
  const root = split('row', [1, 2], group('a'), group('b'));
  const ctx = context(root, ['a', 'b']);
  const state = fit(root);
  const maximized = applyCommand(state, { type: 'maximize', panelId: 'b' }, ctx);
  expect(maximized.maximized).toEqual({ panelId: 'b', restore: { openEdges: [] } });
  expect(applyCommand(maximized, { type: 'restore' }, ctx)).toEqual(state);
});

it('retains automatic row heights at the exact two-row minimums', () => {
  const [a, b] = [group('a'), group('b')];
  const root = split('column', [1, 1], a, b);
  const ctx: Ctx = {
    ...context(root, ['a', 'b'], { below: ['b'], rowMinimum: node => node === a ? 300 : 299 }),
    viewport: { visible: 605, fitBaseline: 605, oneRow: 605 },
  };
  const state: WorkspaceState = { ...fit(root), layout: { mode: 'stack', rows: [{ node: a }, { node: b }] } };
  expect(layoutWithRowPx(state, ctx)).toEqual({
    mode: 'stack', rows: [{ node: a, px: 300 }, { node: b, px: 299 }],
  });
  const impossible = { ...ctx, spec: { ...ctx.spec, rowMinimum: (node: FreeNode) => node === a ? 301 : 299 } };
  expect(layoutWithRowPx(state, impossible)).toEqual({
    mode: 'stack', rows: [{ node: a, px: 605 }, { node: b, px: 360 }],
  });
});

it('uses a remembered shared height instead of automatic halves after restoration', () => {
  const [a, b] = [group('a'), group('b')];
  const root = split('column', [1, 1], a, b);
  const ctx: Ctx = {
    ...context(root, ['a', 'b'], { sharedRows: [{ id: 'monitor', panels: ['b'] }] }),
    viewport: { visible: 900, fitBaseline: 900, oneRow: 900 },
  };
  const state: WorkspaceState = {
    ...fit(root),
    layout: { mode: 'stack', rows: [{ node: a }, { node: b }] },
    sharedRows: { monitor: { height: 425 } },
  };
  expect(layoutWithRowPx(state, ctx)).toEqual({
    mode: 'stack', rows: [{ node: a, px: 360 }, { node: b, px: 425 }],
  });
});

it('restores the fit preset from an unchanged one-row stack preset and keeps a resized one arranged', () => {
  const [a, b] = [group('a'), group('b')];
  const root = { type: 'branch' as const, dir: 'row' as const, sizes: [7, 11], children: [a, b] };
  const fitRoot = split('column', [400_000, 600_000], a, b);
  const ctx = context(fitRoot, ['a', 'b'], {
    presets: [{ id: 'base', layout: fitRoot }, { id: 'stacked', layout: root }], stackPreset: 'stacked',
  });
  const initial = readWorkspace(null, ctx.spec, ctx);
  expect(applyCommand(initial, { type: 'mode', mode: 'fit' }, ctx)).toEqual({ ...fit(fitRoot), arranged: false });

  const resized = applyCommand(initial, { type: 'resizeRow', index: 0, px: 500 }, ctx);
  expect(resized.arranged).toBe(true);
  expect(resized.layout).toEqual({
    mode: 'stack',
    rows: [{ node: { type: 'branch', dir: 'row', sizes: [388889, 611111], children: [a, b] }, px: 500 }],
  });
  const toFit = applyCommand(resized, { type: 'mode', mode: 'fit' }, ctx);
  expect(toFit.arranged).toBe(true);
  expect(toFit.layout).toEqual({ mode: 'fit', root: resized.layout.mode === 'stack' ? resized.layout.rows[0]!.node : root });
});

it('forgets a removed preference so the same panel height can be applied when it is declared again', () => {
  const [a, b] = [group('a'), group('b')];
  const root = split('column', [1, 1], a, b);
  const ctx: Ctx = { ...context(root, ['a', 'b']), viewport: { visible: 900, fitBaseline: 900, oneRow: 900 } };
  const state: WorkspaceState = {
    ...fit(root),
    layout: { mode: 'stack', rows: [{ node: a, px: 410 }, { node: b, px: 425 }] },
    preferredSeen: { b: 580 },
  };
  const forgotten = applyCommand(state, { type: 'measure' }, ctx);
  expect(forgotten.preferredSeen).toBeUndefined();
  const again = { ...ctx, spec: {
    ...ctx.spec, preferredHeights: new Map([['b', 580]]), rowPreferred: (node: FreeNode) => node === b ? 580 : undefined,
  } };
  const resized = applyCommand(forgotten, { type: 'measure' }, again);
  expect(resized.layout).toEqual({ mode: 'stack', rows: [{ node: a, px: 410 }, { node: b, px: 580 }] });
});
}


// Positioning, explicit drops and preset fallbacks
{
const group = (...panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const branch = <Dir extends 'row' | 'column'>(dir: Dir, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const p = group('p');
const a = group('a');
const b = group('b');
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const state = (layout: Layout): WorkspaceState => ({ version: 2, preset: 'base', layout });
const ctx: Ctx = { spec: { primaryId: 'p', initialPreset: 'base', panelIds: ['p', 'a', 'b'], presets: [] }, viewport: null };

it('shows a preset tab next to the primary without switching the selected panel', () => {
  const live = branch('row', [25, 75], p, b);
  const input: WorkspaceState = { ...state(fit(live)), panels: { a: { place: { at: 'hidden' } } } };
  const preset = branch('row', [25, 75], group('p', 'a'), b);
  const result = applyCommand(input, { type: 'show', panelId: 'a' }, { ...ctx, spec: { ...ctx.spec, presets: [{ id: 'base', layout: preset }] } });
  expect(result.layout).toEqual(fit({ ...live, children: [group('p', 'a'), b] }));
  expect(result.panels).toBeUndefined();
});

it('pins a declared below row before its first unrelated neighbour', () => {
  const preset = branch('column', [20, 30, 50], a, group('p', 'b'), group('c'));
  const input: WorkspaceState = {
    ...state(fit(branch('column', [60, 40], p, group('c')))),
    panels: { a: { place: { at: 'hidden' } }, b: { place: { at: 'hidden' } } },
  };
  const spec = { ...ctx.spec, panelIds: ['p', 'a', 'b', 'c'], below: ['a'], presets: [{ id: 'base', layout: preset }] };
  const result = applyCommand(input, { type: 'pinOpen', panelId: 'a' }, { ...ctx, spec });
  expect(result.layout).toEqual(fit(branch('column', [25, 60, 40], a, p, group('c'))));
});

it('drops a partially overlapping payload into a target tab group without losing the source tab', () => {
  const input = state(fit(branch('row', [30, 70], group('p', 'a'), b)));
  const edit = { kind: 'drop' as const, panels: ['a', 'b'], whole: false, target: { panelId: 'p', position: 'center' as const } };
  const moved = applyCommand(input, { type: 'engineEdit', edit }, ctx);
  expect(moved.layout).toEqual(fit({ ...group('p', 'a', 'b'), active: 'a' }));
  expect(moved.memory).toEqual({ marked: ['a', 'b'], receivers: { a: ['p'], b: ['p'] } });
});

it('clears remembered receiver when a later explicit drop targets a row instead of a panel', () => {
  const input: WorkspaceState = { ...state(fit(branch('row', [30, 70], p, group('a', 'b')))),
    memory: { marked: ['a'], receivers: { a: ['p'], b: ['p'] } },
  };
  const result = applyCommand(input, { type: 'move', panelId: 'a', target: { rowAt: 0 } }, ctx);
  expect(result.layout).toEqual(fit(branch('column', [500_000, 500_000], a, branch('row', [30, 70], p, b))));
  expect(result.memory).toEqual({ marked: ['a'], receivers: { b: ['p'] } });
});

it('uses a fallback preset ID with and without declared presets', () => {
  const input = state(fit(branch('row', [33, 67], p, group('a', 'b'))));
  const command: Command = { type: 'preset', id: 'unknown' };
  const fallback = { id: 'default', layout: group('p', 'b') };
  const result = applyCommand(input, command, { ...ctx, spec: { ...ctx.spec, presets: [fallback] } });
  expect(result.preset).toBe('default');
  expect(result.layout).toEqual(fit(group('p', 'b', 'a')));
  const undeclared = applyCommand(input, command, ctx);
  expect(undeclared.preset).toBe('base');
  expect(undeclared.layout).toEqual(fit(group('p', 'a', 'b')));
});

it('falls back to a new right track when pinning against an obsolete saved witness', () => {
  const input: WorkspaceState = {
    ...state(fit(p)), panels: { a: {
      place: { at: 'hidden' },
      slot: { panels: ['a'], path: [], index: 1, remaining: group('p', 'b'), tab: { group: ['p', 'a', 'b'], at: 1 } },
    } },
  };
  const spec = { ...ctx.spec, panelIds: ['p', 'a'], features: { returnTo: 'slot' as const } };
  const result = applyCommand(input, { type: 'pinOpen', panelId: 'a' }, { ...ctx, spec });
  expect(result.layout).toEqual(fit(branch('row', [500_000, 500_000], p, a)));
  expect(result.panels).toBeUndefined();
});

it('keeps the live workspace geometry when a mode preset no longer matches its topology', () => {
  const edited = branch('row', [30, 70], p, group('a', 'b'));
  const input = state(fit(edited));
  const spec = { ...ctx.spec, stackPreset: 'stack', presets: [
    { id: 'base', layout: group('p', 'a', 'b') },
    { id: 'stack', layout: branch('column', [30, 30, 40], p, a, b) },
  ] };
  expect(applyCommand(input, { type: 'mode', mode: 'stack' }, { ...ctx, spec })).toEqual({
    ...input, arranged: true, layout: { mode: 'stack', rows: [{ node: edited }] },
  });
});

it('selects and explicitly reorders tabs inside a single destination group', () => {
  const input = state(fit(group('p', 'a', 'b')));
  const selected = applyCommand(input, { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'center' } }, ctx);
  expect(selected.layout).toEqual(fit({ ...group('p', 'a', 'b'), active: 'b' }));
  expect(selected.memory).toBeUndefined();
  const edit = { kind: 'drop' as const, panels: ['b'], whole: false, tabIndex: 0, target: { panelId: 'p', position: 'center' as const } };
  const reordered = applyCommand(selected, { type: 'engineEdit', edit }, ctx);
  expect(reordered.layout).toEqual(fit(group('b', 'p', 'a')));
  expect(reordered.memory?.receivers).toEqual({ b: ['p'] });
});

it('keeps the original layout when a full group is dropped onto its own edge', () => {
  const layout = fit(branch('row', [26, 74], p, group('a', 'b')));
  const input = state(layout);
  const edit = { kind: 'drop' as const, whole: true, panels: ['a', 'b'], target: { panelId: 'a', position: 'right' as const } };
  expect(applyCommand(input, { type: 'engineEdit', edit }, ctx)).toBe(input);
});

it('does not remove a source group for a native drop whose panel target vanished', () => {
  const input = state(fit(branch('row', [27, 73], p, group('a', 'b'))));
  const edit = { kind: 'drop' as const, whole: true, panels: ['a', 'b'], target: { panelId: 'missing', position: 'center' as const } };
  expect(applyCommand(input, { type: 'engineEdit', edit }, ctx)).toBe(input);
});

it('records an initial float for a declared panel without a live group', () => {
  const input = state(fit(branch('row', [25, 75], p, b)));
  const box = { x: 40, y: 60, width: 300, height: 240 };
  const floating = applyCommand(input, { type: 'float', panelId: 'a', box }, ctx);
  expect(floating.layout).toBe(input.layout);
  expect(floating.panels).toEqual({ a: { place: { at: 'float', box } } });
  const reduced = { ...ctx, spec: { ...ctx.spec, panelIds: ['p', 'b'] } };
  expect(applyCommand(floating, { type: 'moveFloat', panelId: 'a', box }, reduced)).toBe(floating);
});
}
