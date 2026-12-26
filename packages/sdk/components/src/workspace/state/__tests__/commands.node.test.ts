import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import * as normalizer from '../../../dock/engine/normalize';
import { shellFrame } from '../../../dock/engine/shell';
import type { FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { migrate } from '../migrate';
import * as migration from '../migrate';
import { readWorkspace } from '../read';
import { layoutForDisplay } from '../rows';
import { reconcileStage } from '../stage';
import type { Command, Ctx, PanelPlace, WorkspaceSpec, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const layout = { type: 'branch' as const, dir: 'row' as const, sizes: [6, 4], children: [group('a'), group('b')] };
const spec: WorkspaceSpec = {
  initialMode: 'fit', panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'base', presets: [{ id: 'base', layout }],
};
const ctx: Ctx = { spec, viewport: { visible: 1000, fitBaseline: 720, oneRow: 720 } };
const positions = (node: FreeNode): string[][] => node.type === 'group' ? [node.panels] : node.children.flatMap(positions);
const preferences = (state: WorkspaceState) => JSON.parse(JSON.stringify(state)) as unknown;

it('credits the actual drop target after a reload and restores the added split (I9, G4)', () => {
  const declared = { ...spec, panelIds: ['a', 'b', 'c', 'd'] };
  const context = { ...ctx, spec: declared };
  const initial = readWorkspace({ version: 2, preset: 'base', layout: { mode: 'fit', root: {
    ...layout, sizes: [400_000, 300_000, 300_000], children: [group('a'), group('b'), group('d')],
  } } }, declared, context);
  const moved = applyCommand(initial, { type: 'move', panelId: 'c', target: { panelId: 'b', position: 'right' }, added: true }, context);
  const all = readWorkspace(preferences(moved), declared, context);
  const reduced = { ...declared, panelIds: ['a', 'b', 'd'] };
  const away = applyCommand(all, { type: 'stage' }, { ...context, spec: reduced });
  expect(away.layout.mode === 'fit' && away.layout.root.type === 'branch' && away.layout.root.sizes).toEqual([400_000, 300_000, 300_000]);
  expect(readWorkspace(preferences(away), declared, context)).toEqual(moved);
});

it('restores an explicit split six times through a live and stored stage change (#3451)', () => {
  const all = { ...ctx, spec: { ...spec, panelIds: ['a', 'b', 'c'] } };
  const start = readWorkspace(undefined, all.spec, all);
  const moved = applyCommand(start, { type: 'move', panelId: 'c', target: { panelId: 'a', position: 'bottom' } }, all);
  let current = moved;
  for (let index = 0; index < 6; index++) {
    const away = applyCommand(current, { type: 'stage' }, ctx);
    expect(readWorkspace(preferences(away), ctx.spec, ctx)).toEqual(away);
    current = readWorkspace(index % 2 ? away : preferences(away), all.spec, all);
    expect(current).toEqual(moved);
  }
});

it.each(['stack row', 'tabs'] as const)('keeps %s exact on six live and stored stage round trips (K4)', (kind) => {
  const declared = { ...spec, initialMode: 'stack' as const, panelIds: ['a', 'b', 'c'] };
  const context = { ...ctx, spec: declared };
  const initial = readWorkspace({
    version: 2, preset: 'base', layout: { mode: 'stack', rows: [
      { node: kind === 'tabs' ? { type: 'group', panels: ['a', 'c'], active: 'a' } : group('a'), px: 480 },
      { node: group('b'), px: 632 },
      ...(kind === 'stack row' ? [{ node: group('c'), px: 556 }] : []),
    ] }, memory: { marked: ['c'] },
  }, declared, context);
  let state = initial;
  for (let i = 0; i < 6; i++) {
    const left = applyCommand(state, { type: 'stage' }, ctx);
    expect(readWorkspace(preferences(left), spec, ctx)).toEqual(left);
    const live = readWorkspace(left, declared, context);
    const stored = readWorkspace(preferences(left), declared, context);
    expect(stored).toEqual(live);
    expect(live).toEqual(initial);
    state = i % 2 ? live : stored;
  }
});

it('preserves unrelated branch weights and reference through credited departure (#3535)', () => {
  const untouched = { ...layout, sizes: [1, 4, 100], children: ['b', 'c', 'd'].map(group) };
  const current: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: {
      type: 'branch', dir: 'column', sizes: [6, 4], children: [{ ...layout, children: [group('x'), group('a')] }, untouched],
    } },
  };
  const declarations = { ...spec, panelIds: ['a', 'b', 'c', 'd'], panelSplits: { x: { before: 'a', share: 300_000 } } };
  const next = readWorkspace(current, declarations, { ...ctx, spec: declarations });
  expect(next.layout.mode === 'fit' && next.layout.root.type === 'branch' && next.layout.root.children[1]).toBe(untouched);
});

it('restores a moved panel without rewriting the unrelated one-unit floor branch (C2)', () => {
  const unrelated = { ...layout, sizes: [1, 999_999], children: [group('b'), group('d')] };
  const declared = { ...spec, panelIds: ['a', 'b', 'c', 'd'] };
  const context = { ...ctx, spec: declared };
  const initial: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: {
      type: 'branch', dir: 'column', sizes: [6, 4], children: [
        { ...layout, sizes: [2, 2], children: [group('a'), group('c')] }, unrelated,
      ],
    } }, memory: { marked: ['c'], receivers: { c: ['a'] } },
  };
  const reduced = { ...declared, panelIds: ['a', 'b', 'd'] };
  const away = applyCommand(initial, { type: 'stage' }, { ...context, spec: reduced });
  expect(readWorkspace(preferences(away), declared, context)).toEqual(initial);
  expect(readWorkspace(away, declared, context).layout).toEqual(initial.layout);
});

it('replays the one-unit fraction by charging the resized recipient (R3-1)', () => {
  const declared = { ...spec, panelIds: ['a', 'b', 'c'] };
  const context = { ...ctx, spec: declared };
  const initial: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: {
      ...layout, sizes: [400_000, 1, 599_999], children: ['a', 'c', 'b'].map(group),
    } }, memory: { marked: ['c'], receivers: { c: ['a'] } },
  };
  const away = applyCommand(initial, { type: 'stage' }, ctx);
  const resized: WorkspaceState = { ...away, layout: { mode: 'fit', root: { ...layout, sizes: [50, 999_950] } } };
  const rejoined = readWorkspace(preferences(resized), declared, context);
  expect(rejoined.layout.mode === 'fit' && rejoined.layout.root.type === 'branch' && rejoined.layout.root.sizes).toEqual([49, 1, 999_950]);
});

it('exits maximize on structural commands and puts the primary back on the layout', () => {
  const start = readWorkspace(undefined, spec, ctx);
  const maximized = applyCommand(start, { type: 'maximize', panelId: 'b' }, ctx);
  expect(maximized.maximized?.panelId).toBe('b');
  const hidden = applyCommand(maximized, { type: 'hide', panelId: 'b' }, ctx);
  expect(hidden.maximized).toBeUndefined();
  expect(hidden.panels?.b?.place).toEqual({ at: 'hidden' });
  expect(applyCommand(hidden, { type: 'hide', panelId: 'a' }, ctx)).toBe(hidden);
  const restored = applyCommand(hidden, { type: 'show', panelId: 'b' }, ctx);
  expect(restored.layout.mode === 'fit' && positions(restored.layout.root)).toEqual([['a'], ['b']]);
});

it('produces the same stage state from the live and stored maximized preference (I5, I14)', () => {
  const start = readWorkspace(undefined, spec, ctx);
  const maximized = applyCommand(start, { type: 'maximize', panelId: 'b' }, ctx);
  const reduced = { ...spec, panelIds: ['a'] };
  const context = { ...ctx, spec: reduced };
  const live = applyCommand(maximized, { type: 'stage' }, context);
  expect(live.maximized).toBeUndefined();
  expect(readWorkspace(preferences(maximized), reduced, context)).toEqual(live);
});

it('stores a raised row minimum through reload (#3539)', () => {
  const raw = { version: 2, preset: 'base', layout: {
    mode: 'stack', rows: [{ node: group('a'), px: 20_000 }, { node: group('b'), px: 530 }],
  } };
  const declared = { ...spec, rowMinimum: (node: FreeNode) => node.type === 'group' && node.active === 'a' ? 20500 : 200 };
  const context = { ...ctx, spec: declared };
  const first = readWorkspace(raw, declared, context);
  expect(first.layout.mode === 'stack' && first.layout.rows.map(({ px }) => px)).toEqual([20500, 530]);
  // The limit is not stored; the minimum draws the row as high after the reload.
  const reread = readWorkspace(preferences(first), declared, context);
  expect(preferences(reread)).toEqual(preferences(first));
  expect(layoutForDisplay(reread, context, 600)).toEqual(layoutForDisplay(first, context, 600));
  expect(reread.layout.mode === 'stack' && reread.layout.rows.map(({ px }) => px)).toEqual([20500, 530]);
});

it('keeps the row height when moving an existing row to the bottom', () => {
  const declared = { ...spec, panelIds: ['a', 'b', 'c'] };
  const context = { ...ctx, spec: declared };
  const start = readWorkspace({
    version: 2, preset: 'base', layout: { mode: 'stack', rows: [
      { node: group('a'), px: 480 }, { node: group('b'), px: 632 }, { node: group('c'), px: 556 },
    ] },
  }, declared, context);
  const moved = applyCommand(start, { type: 'moveBelow', panelId: 'b' }, context);
  expect(moved.layout.mode === 'stack' && moved.layout.rows.map(({ node, px }) => [positions(node), px]))
    .toEqual([[[['a']], 480], [[['c']], 556], [[['b']], 632]]);
});

it('reads a valid v2 layout through exactly one migration and normalization (K8)', () => {
  const current = readWorkspace(undefined, spec, ctx);
  const migrateSpy = vi.spyOn(migration, 'migrate');
  const normalizeSpy = vi.spyOn(normalizer, 'normalizeTree');
  try {
    expect(readWorkspace(current, spec, ctx)).toBe(current);
    expect(migrateSpy).toHaveBeenCalledTimes(1);
    expect(normalizeSpy).toHaveBeenCalledTimes(1);
  } finally {
    migrateSpy.mockRestore();
    normalizeSpy.mockRestore();
  }
});

it('keeps a canonical fitted preference byte-identical to full stage reconciliation (I1)', () => {
  const weights = fc.array(fc.integer({ min: 1, max: 50_000 }), { minLength: 2, maxLength: 16 });
  fc.assert(fc.property(weights, fc.nat(), (sizes, choice) => {
    const panelIds = sizes.map((_, index) => `p${index}`);
    const at = choice % sizes.length;
    const tabs = [panelIds[at]!, 'tab'];
    const children = panelIds.map((id, index) => index === at
      ? { type: 'branch' as const, dir: 'column' as const, sizes: [3, 7], children: [{ ...group(id), panels: tabs }, group('nested')] }
      : group(id));
    const root = { ...layout, sizes, children };
    const declared = { ...spec, panelIds: [...panelIds, 'tab', 'nested'], primaryId: panelIds[0]! };
    const context = { ...ctx, spec: declared };
    const state: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
    const resolved = readWorkspace(state, declared, context);
    expect(resolved).toBe(state);
    expect(JSON.stringify(resolved)).toBe(JSON.stringify(reconcileStage(state, context)));
    expect(JSON.stringify(readWorkspace(preferences(state), declared, context))).toBe(JSON.stringify(state));
    const replaced = { ...declared, panelIds: [...declared.panelIds.filter(id => id !== 'tab'), 'arrival'] };
    const next = { ...ctx, spec: replaced };
    expect(readWorkspace(state, replaced, next)).toEqual(reconcileStage(state, next));
  }), { numRuns: Number(process.env.FC_NUM_RUNS ?? 1000), seed: Number(process.env.FC_SEED ?? 3548) });
}, 30_000);

it('keeps hidden panels off-tree when switching presets and mode, then shows them on reset', () => {
  const alternate = { ...layout, dir: 'column' as const };
  const declared: WorkspaceSpec = { ...spec, stackPreset: 'alternate', presets: [...spec.presets, { id: 'alternate', layout: alternate }] };
  const context = { ...ctx, spec: declared };
  const initial = readWorkspace(undefined, declared, context);
  const hidden = applyCommand(initial, { type: 'hide', panelId: 'b' }, context);
  const switched = applyCommand(hidden, { type: 'mode', mode: 'stack' }, context);
  expect(switched.preset).toBe('alternate');
  expect(switched.panels?.b?.place).toEqual({ at: 'hidden' });
  const selected = applyCommand(switched, { type: 'preset', id: 'base' }, context);
  expect(selected.panels?.b?.place).toEqual({ at: 'hidden' });
  const reset = applyCommand(selected, { type: 'reset' }, context);
  expect(reset.panels?.b?.place).toBeUndefined();
  expect(reset.layout.mode === 'stack' && reset.layout.rows.flatMap(({ node }) => positions(node))).toEqual([['a'], ['b']]);
});

it('projects arbitrary input onto a byte-stable valid workspace (I1, I5)', () => {
  const saved = fc.record({
    v: fc.constant(1),
    preset: fc.constant('base'),
    layout: fc.record({ ...{ type: fc.constant('group'), active: fc.string() }, panels: fc.array(fc.constantFrom('a', 'b', 'c')) }),
    hidden: fc.array(fc.constantFrom('a', 'b', 'c')),
  });
  fc.assert(fc.property(fc.oneof(saved, fc.jsonValue()), (raw) => {
    const read = readWorkspace(raw, spec, ctx);
    expect(migrate(read)).toBe(read);
    expect(JSON.stringify(readWorkspace(read, spec, ctx))).toBe(JSON.stringify(read));
    expect(readWorkspace(preferences(read), spec, ctx)).toEqual(read);
    if (read.layout.mode !== 'fit') throw new Error('Expected the fitted workspace');
    const free = positions(read.layout.root).flat();
    const hidden = Object.keys(read.panels ?? {});
    expect([...free, ...hidden].sort()).toEqual(['a', 'b']);
    expect(free).toContain('a');
  }), { numRuns: Number(process.env.FC_NUM_RUNS ?? 1000), seed: Number(process.env.FC_SEED ?? 3548) });
}, 30_000);


it('K15 keeps collapse, overlay and an explicitly docked edge exclusive', () => {
  const declared: WorkspaceSpec = { ...spec, features: { edges: ['right'], corners: { top: 'left' }, panels: { b: { dock: 'right', autoHide: true as const } } } };
  const context = { ...ctx, spec: declared };
  const initial = readWorkspace(undefined, declared, context);
  expect(initial.shell?.align).toEqual({ top: 'left' });
  expect(applyCommand(initial, { type: 'peek', panelId: 'b' }, ctx)).toBe(initial);
  expect(applyCommand(initial, { type: 'peek', panelId: 'b' }, context).panels?.b?.place)
    .toEqual({ at: 'edge', edge: 'right', order: 0, open: 'overlay' });
  expect(applyCommand(initial, { type: 'collapse', panelId: 'b', edge: 'top' }, context)).toBe(initial);
  expect(applyCommand(initial, { type: 'dockEdge', panelId: 'b' }, context).panels?.b?.place)
    .toEqual({ at: 'edge', edge: 'right', order: 0, open: 'docked' });
  let state = initial;
  const hidden: [Command, PanelPlace][] = [
    [{ type: 'collapse', panelId: 'b', edge: 'right' }, { at: 'edge', edge: 'right', order: 0, open: 'closed' }],
    [{ type: 'peek', panelId: 'b' }, { at: 'edge', edge: 'right', order: 0, open: 'overlay' }],
    [{ type: 'dismiss', panelId: 'b' }, { at: 'edge', edge: 'right', order: 0, open: 'closed' }],
    [{ type: 'dockEdge', panelId: 'b' }, { at: 'edge', edge: 'right', order: 0, open: 'docked' }],
  ];
  for (const [command, place] of hidden) {
    state = applyCommand(state, command, context);
    expect(state.panels?.b?.place).toEqual(place);
    expect(state.panels?.b?.slot?.panels).toEqual(['b']);
    expect(state.panels?.a).toBeUndefined();
    expect(state.layout).toEqual({ mode: 'fit', root: group('a') });
    expect(readWorkspace(state, declared, context)).toBe(state);
    expect(readWorkspace(preferences(state), declared, context)).toEqual(state);
  }

  const sized = applyCommand(state, { type: 'resizeEdge', edge: 'right', px: 180 }, context);
  const aligned = applyCommand(sized, { type: 'align', edge: 'top', value: 'full' }, context);
  expect(aligned.shell).toEqual({ edges: { right: { px: 180 } }, align: { top: 'full' } });
  expect(readWorkspace(preferences(aligned), declared, context)).toEqual(aligned);
});

// Skipped by the owner's decision on #3660: no product code calls `shellFrame()` yet. Turn it on again when product code calls it.
it.skip('K15 draws a docked edge and a full-width strip where the commands put them', () => {
  const declared: WorkspaceSpec = { ...spec, features: { edges: ['right'], corners: { top: 'left' }, panels: { b: { dock: 'right', autoHide: true as const } } } };
  const context = { ...ctx, spec: declared };
  const docked = applyCommand(readWorkspace(undefined, declared, context), { type: 'dockEdge', panelId: 'b' }, context);
  const sized = applyCommand(docked, { type: 'resizeEdge', edge: 'right', px: 180 }, context);
  const aligned = applyCommand(sized, { type: 'align', edge: 'top', value: 'full' }, context);
  const frame = shellFrame({ x: 0, y: 0, width: 960, height: 640 },
    { right: aligned.shell?.edges?.right?.px, top: 80 }, { align: aligned.shell?.align });
  expect(frame.top).toEqual({ x: 0, y: 0, width: 960, height: 80 });
  expect(frame.right).toEqual({ x: 780, y: 80, width: 180, height: 560 });
  expect(frame.free).toEqual({ x: 0, y: 80, width: 780, height: 560 });
});

it('K15 keeps a floating panel out of the tree through a model popout and popin', () => {
  const declared: WorkspaceSpec = { ...spec, features: { panels: { b: { popout: true } } } };
  const context = { ...ctx, spec: declared };
  const initial = readWorkspace(undefined, declared, context);
  const maximized = applyCommand(initial, { type: 'maximize', panelId: 'b' }, context);
  const floating = applyCommand(maximized, { type: 'float', panelId: 'b', box: { x: 30, y: 40, width: 320, height: 400 } }, context);
  const box = { x: 40, y: 50, width: 340, height: 400 };
  const moved = applyCommand(floating, { type: 'moveFloat', panelId: 'b', box }, context);
  expect(applyCommand(moved, { type: 'popout', panelId: 'b' }, ctx)).toBe(moved);
  const popped = applyCommand(moved, { type: 'popout', panelId: 'b' }, context);
  expect(floating.maximized).toBeUndefined();
  expect(moved.panels?.b?.place).toEqual({ at: 'float', box });
  expect(popped.panels?.b).toMatchObject({ place: { at: 'popout', box }, home: 'free' });
  expect(popped.panels?.a).toBeUndefined();
  expect(popped.layout).toEqual({ mode: 'fit', root: group('a') });
  expect(readWorkspace(popped, declared, context)).toBe(popped);
  expect(readWorkspace(preferences(popped), declared, context)).toEqual(popped);
  expect(applyCommand(popped, { type: 'popin', panelId: 'b' }, context)).toEqual(initial);

  const collapsed = applyCommand(initial, { type: 'collapse', panelId: 'b', edge: 'left' }, context);
  const edgePopout = applyCommand(collapsed, { type: 'popout', panelId: 'b' }, context);
  expect(edgePopout.panels?.b?.place).toEqual({ at: 'popout', box: null, edgeOrder: 0 });
  expect(edgePopout.panels?.b?.home).toBe('edge');
  expect(applyCommand(edgePopout, { type: 'popout', panelId: 'b' }, context)).toBe(edgePopout);
  const reloaded = readWorkspace(preferences(edgePopout), declared, context);
  expect(applyCommand(reloaded, { type: 'popin', panelId: 'b' }, context)).toEqual(collapsed);
});

it.each([
  { away: { type: 'hide', panelId: 'b' }, back: { type: 'show', panelId: 'b' } },
  { away: { type: 'collapse', panelId: 'b', edge: 'left' }, back: { type: 'pinOpen', panelId: 'b' } },
  { away: { type: 'float', panelId: 'b', box: { x: 20, y: 30, width: 300, height: 350 } }, back: { type: 'dock', panelId: 'b' } },
] satisfies { away: Command; back: Command }[])('K15 returns from $away.type to a declared exact slot', ({ away, back }) => {
  const declared = { ...spec, features: { returnTo: 'slot' as const } };
  const context = { ...ctx, spec: declared };
  const root = { type: 'branch' as const, dir: 'column' as const, sizes: [13, 7], children: [group('b'), group('a')] };
  const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
  expect(readWorkspace(start, declared, context)).toBe(start);
  const absent = applyCommand(start, away, context);
  expect(absent.layout).toEqual({ mode: 'fit', root: group('a') });
  expect(absent.panels?.b?.slot).toBeDefined();
  const stored = readWorkspace(preferences(absent), declared, context);
  expect(stored).toEqual(absent);
  const restored = applyCommand(stored, back, context);
  expect(restored.layout).toEqual(start.layout);
  expect(readWorkspace(preferences(restored), declared, context)).toEqual(restored);
  // Older preferences have slots but no exact hide undo. Keep testing their opt-in policy.
  const { hiddenLayout: _undo, ...legacy } = absent;
  expect(applyCommand(legacy, back, context).layout).toEqual(start.layout);
  expect(applyCommand(legacy, back, ctx).layout).not.toEqual(start.layout);
});

// Skipped by the owner's decision on #3660: no product code calls `shellFrame()` yet. Turn it on again when product code calls it.
it.skip('assigns opposing corners to declared strips and clamps oversize shell parts', () => {
  const outer = { x: 17, y: 23, width: 500, height: 400 };
  const frame = shellFrame(outer, { left: 70, right: 90, top: 40, bottom: 60 },
    { stripHeight: 17, align: { top: 'right', bottom: 'left' } });
  expect(frame).toEqual({
    strip: { x: 17, y: 23, width: 500, height: 17 },
    top: { x: 87, y: 40, width: 430, height: 40 },
    bottom: { x: 17, y: 363, width: 410, height: 60 },
    left: { x: 17, y: 40, width: 70, height: 323 },
    right: { x: 427, y: 80, width: 90, height: 343 },
    free: { x: 87, y: 80, width: 340, height: 283 },
  });
  const clamped = shellFrame(outer, { left: 450, right: 100, top: 700, bottom: 50 }, { stripHeight: 17 });
  expect(clamped.free).toEqual({ x: 467, y: 423, width: 0, height: 0 });
  expect(clamped.right.width).toBe(50);
  expect(clamped.bottom.height).toBe(0);
  expect(shellFrame(outer, {}, { stripHeight: 800 }).strip).toEqual(outer);
});
