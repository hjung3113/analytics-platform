import fc from 'fast-check';
import { expect, it } from 'vitest';
import { panelOrder, type FreeGroup, type Layout } from '../../../dock/engine/tree';
import { reconcileStage } from '../stage';
import { layoutWithRowPx } from '../rows';
import { readWorkspace } from '../read';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
const spec = (ids: string[], overrides?: Partial<WorkspaceSpec>): WorkspaceSpec => ({
  panelIds: ids, primaryId: 'trend', initialPreset: 'base', presets: [{ id: 'base', layout: group('trend') }], ...overrides,
});
const viewport = { fitBaseline: 720, oneRow: 720, visible: 1000 };
const ctx = (declarations: WorkspaceSpec): Ctx => ({ spec: declarations, viewport });
const state = (layout: Layout, extra?: Partial<WorkspaceState>): WorkspaceState => ({ version: 2, preset: 'base', layout, ...extra });
const heights = (layout: Layout) => layout.mode === 'stack' ? layout.rows.map(({ px }) => px) : [];
const together = (names: string[], active: string) => ({ type: 'group' as const, panels: names, active });
const baseline = state({ mode: 'stack', rows: [
  { node: together(['trend', 'z'], 'trend'), px: 480 },
  { node: { type: 'branch', dir: 'row', sizes: [1, 1], children: [group('a'), group('b')] }, px: 360 },
] }, { sharedRows: { s: { height: 555 } } });

it.each([
  { name: 'only the tab departs', added: [], topLevel: false, controlPx: [480, 360], splitPx: [480, 555] },
  { name: 'an ordinary tab replaces the departure', added: ['y'], topLevel: false, controlPx: [480, 360], splitPx: [480, 555] },
  { name: 'a top-level ordinary row departs and an ordinary tab arrives', added: ['y'], topLevel: true, controlPx: [480, 555], splitPx: [480, 555] },
])('preserves the other row height when a split arrives and $name (#3546, R4-1, R5-1)', ({ added, topLevel, controlPx, splitPx }) => {
  const start = topLevel && baseline.layout.mode === 'stack'
    ? { ...baseline, layout: { mode: 'stack' as const, rows: [
      { node: group('trend'), px: 480 },
      { ...baseline.layout.rows[1]!, px: 555 },
      { node: group('z'), px: 360 },
    ] } }
    : baseline;
  const declarations = spec(['trend', 'a', 'b', ...added], { sharedRows: [{ id: 's', panels: ['a', 'b'] }] });
  const control = reconcileStage(start, ctx(declarations));
  const tested = reconcileStage(start, ctx({ ...declarations, panelIds: [...declarations.panelIds, 'x'], panelSplits: { x: { before: 'a', share: 300_000 } } }));
  expect(heights(control.layout)).toEqual(controlPx);
  expect(heights(tested.layout)).toEqual(splitPx);
});

it('fills an automatic pair after replacing a below panel without storing px (D1)', () => {
  const original = state({ mode: 'stack', rows: [{ node: group('trend') }, { node: group('a') }] });
  const context = ctx(spec(['trend', 'b'], { below: ['b'] }));
  const changed = reconcileStage(original, context);
  expect(heights(changed.layout)).toEqual([undefined, undefined]);
  expect(heights(layoutWithRowPx(changed, context))).toEqual([356, 356]);
});

it('processes lower rows, then shared rows, then splits, while reserving ordinary tabs (C1, C4)', () => {
  const original = state({ mode: 'stack', rows: [{ node: group('trend'), px: 480 }, { node: group('a'), px: 360 }] });
  const context = ctx(spec(['trend', 'x', 'a', 'b', 'z', 'y', 'c'], {
    below: ['c'], sharedRows: [{ id: 's', panels: ['a', 'b'] }],
    panelSplits: { x: { before: 'a', share: 300_000 }, z: { before: 'y', share: 300_000 } },
  }));
  const changed = reconcileStage(original, context).layout;
  expect(changed.mode === 'stack' && changed.rows.map(({ node }) => panelOrder(node))).toEqual([['trend', 'z', 'y'], ['c'], ['x', 'a', 'b']]);
});

it('leaves fit row weights proportional when a departing declared split was actually in a different row (K5b)', () => {
  const current = state({ mode: 'fit', root: {
    type: 'branch', dir: 'column', sizes: [188_245, 462_837, 348_919], children: [
      group('d'), { type: 'branch', dir: 'row', sizes: [1, 1], children: [group('a'), group('trend')] }, group('e'),
    ],
  } });
  const result = reconcileStage(current, ctx(spec(['trend', 'a', 'd'], {
    panelSplits: { e: { before: 'trend', share: 300_000 } },
  })));
  expect(result.layout.mode === 'fit' && result.layout.root.type === 'branch' && result.layout.root.sizes).toEqual([188_245, 462_837]);
});

it.each([
  { name: 'remembered', initial: [480, 360], memory: 555, stored: [480, 555], visible: [480, 555] },
  { name: 'automatic', initial: [], memory: undefined, stored: [undefined, undefined], visible: [356, 356] },
])('keeps $name shared heights when a split extends the row (R3-2)', ({ initial, memory, stored, visible }) => {
  const original = state({ mode: 'stack', rows: [
    { node: group('trend'), ...(initial[0] !== undefined ? { px: initial[0] } : {}) },
    { node: group('a'), ...(initial[1] !== undefined ? { px: initial[1] } : {}) },
  ] }, memory === undefined ? undefined : { sharedRows: { s: { height: memory } } });
  const context = ctx(spec(['trend', 'a', 'b', 'x'], {
    sharedRows: [{ id: 's', panels: ['a', 'b'] }], panelSplits: { x: { before: 'a', share: 300_000 } },
  }));
  const changed = reconcileStage(original, context);
  expect(heights(changed.layout)).toEqual(stored);
  expect(heights(layoutWithRowPx(changed, context))).toEqual(visible);
});

it('reuses the untouched row and applies live minima in state (#3539, #3540)', () => {
  const first = { node: group('trend'), px: 300 };
  const second = { node: group('a'), px: 500 };
  const current = state({ mode: 'stack', rows: [first, second] });
  const changed = reconcileStage(current, ctx(spec(['trend', 'a'], { rowMinimum: (node) => panelOrder(node)[0] === 'trend' ? 20_500 : 200 })));
  expect(heights(changed.layout)).toEqual([20_500, 500]);
  expect(changed.layout.mode === 'stack' && changed.layout.rows[1]).toBe(second);
});

it('matches split-free row allocation plus the split for generated stack transitions (I11)', () => {
  fc.assert(fc.property(fc.integer({ min: 200, max: 1000 }), fc.integer({ min: 1, max: 999_999 }), (px, share) => {
    const original = state({ mode: 'stack', rows: [{ node: group('trend'), px }, { node: group('a'), px: 360 }] });
    const declarations = spec(['trend', 'a', 'b'], { sharedRows: [{ id: 's', panels: ['a', 'b'] }] });
    const control = reconcileStage(original, ctx(declarations));
    if (control.layout.mode !== 'stack') throw new Error('Expected stack controls');
    const companion = control.layout.rows[1]!;
    if (companion.node.type !== 'branch') throw new Error('Expected shared row');
    const [a, b] = companion.node.sizes;
    const raw = Number((2n * BigInt(a!) * BigInt(share) + 1_000_000n) / 2_000_000n);
    const splitWeight = Math.max(1, Math.min(a! - 1, raw));
    const expected = { mode: 'stack', rows: [control.layout.rows[0], {
      ...companion, node: { ...companion.node, sizes: [splitWeight, a! - splitWeight, b], children: [group('x'), ...companion.node.children] },
    }] };
    const result = reconcileStage(original, ctx({
      ...declarations, panelIds: [...declarations.panelIds, 'x'], panelSplits: { x: { before: 'a', share } },
    }));
    expect(result.layout).toEqual(expected);
  }), { numRuns: Number(process.env.FC_NUM_RUNS ?? 1000), seed: Number(process.env.FC_SEED ?? 3548) });
}, 30_000);

it('does not rewrite a valid fit state on consecutive reads (#3534)', () => {
  const context = ctx(spec(['trend', 'a', 'b']));
  const initial = readWorkspace({ version: 2, preset: 'base', layout: { mode: 'fit', root: {
    type: 'branch', dir: 'row', sizes: [9_804, 9_804, 980_392], children: context.spec.panelIds.map(group),
  } } }, context.spec, context);
  expect(JSON.stringify(readWorkspace(initial, context.spec, context))).toBe(JSON.stringify(initial));
  expect(reconcileStage(initial, context)).toBe(initial);
});
