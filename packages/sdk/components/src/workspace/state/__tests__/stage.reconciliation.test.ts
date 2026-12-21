import { expect, it } from 'vitest';
import type { FreeNode, StackRow, FreeGroup } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { automaticRows } from '../rows';
import type { Ctx, WorkspaceState, WorkspaceSpec } from '../types';

// Stage repair and row projection
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = <Dir extends 'row' | 'column'>(dir: Dir, ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes: children.map(() => 1), children });
const a = group('a');
const b = group('b');
const c = group('c');
const d = group('d');
const e = group('e');
const fit = (root: FreeNode): WorkspaceState => ({ version: 2, preset: 'base', layout: { mode: 'fit', root } });
const stack = (...rows: StackRow[]): WorkspaceState => ({ ...fit(a), layout: { mode: 'stack', rows } });
const ctx: Ctx = {
  viewport: null,
  spec: { panelIds: ['a', 'b', 'c', 'd', 'e'], initialPreset: 'base', primaryId: 'a', presets: [{ id: 'base', layout: a }] },
};

it('pins beside the primary when every member of the flattened preset sibling is hidden', () => {
  const preset = branch('row', a, branch('column', b, branch('row', c, d)));
  const spec = { ...ctx.spec, panelIds: ['a', 'b', 'c', 'd'], presets: [{ id: 'base', layout: preset }] };
  const state: WorkspaceState = {
    ...fit(a),
    panels: { b: { place: { at: 'hidden' } }, c: { place: { at: 'hidden' } }, d: { place: { at: 'hidden' } } },
  };
  const pinned = applyCommand(state, { type: 'pinOpen', panelId: 'b' }, { ...ctx, spec });
  expect(pinned.layout).toEqual({ mode: 'fit', root: { ...branch('row', a, b), sizes: [500_000, 500_000] } });
  expect(Object.keys(pinned.panels ?? {})).toEqual(['c', 'd']);
});

it('recovers the stack preset after an unusable structure report removes every row', () => {
  const preset = branch('column', a, b);
  const spec = { ...ctx.spec, initialMode: 'fit' as const, panelIds: ['a', 'b'], presets: [{ id: 'base', layout: preset }] };
  const root = branch('column', branch('column', a, b));
  const next = applyCommand(stack({ node: a, px: 480 }, { node: b, px: 320 }),
    { type: 'engineEdit', edit: { kind: 'structure', root } }, { ...ctx, spec });
  expect(next).toEqual({ ...stack({ node: a }, { node: b }), arranged: true });
});

it('uses the first measured predecessor when two rows have equal overlap', () => {
  const spec = { ...ctx.spec, panelIds: ['a', 'b', 'c', 'd', 'e'] };
  const state = stack(
    { node: { ...branch('row', a, b), dir: 'row' }, px: 450 },
    { node: { ...branch('row', c, d), dir: 'row' }, px: 630 },
    { node: e, px: 800 },
  );
  const root = branch('column', branch('row', a, c), branch('row', b, d), e);
  const next = applyCommand(state, { type: 'engineEdit', edit: { kind: 'structure', root } }, { ...ctx, spec });
  expect(next.layout).toEqual(stack(
    { node: { ...branch('row', a, c), dir: 'row' }, px: 450 },
    { node: { ...branch('row', b, d), dir: 'row' }, px: 630 },
    { node: e, px: 800 },
  ).layout);
});

it('only projects automatic stack rows for stack layouts', () => {
  expect(automaticRows(fit(a), ctx.spec)).toBe(false);
});

it('keeps v2 stage placement when a repaired record contains an obsolete v1 marker', () => {
  const raw = {
    ...fit(branch('column', branch('row', a, b), c)),
    v: 1,
    obsolete: true,
  };
  const spec = { ...ctx.spec, panelIds: ['a', 'b'], sharedRows: [{ id: 'row', panels: ['b', 'c'] }] };
  expect(readWorkspace(raw, spec, { ...ctx, spec })).toEqual({ ...fit(branch('row', a, b)), arranged: true });
});

it('keeps an unrelated first row when every released shared-row member leaves', () => {
  const raw = stack({ node: a, px: 480 }, { node: { ...branch('row', b, c), sizes: [500_000, 500_000] }, px: 620 });
  const spec = { ...ctx.spec, panelIds: ['a'], sharedRows: [{ id: 'abandoned', panels: ['b', 'c'] }] };
  expect(readWorkspace(raw, spec, { ...ctx, spec }).layout).toEqual(stack({ node: a, px: 480 }).layout);
});
}


// Shared rows and fallback arrivals
{
const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const a = group('a');
const baseSpec: WorkspaceSpec = {
  primaryId: 'a', initialPreset: 'base', panelIds: ['a', 'b', 'c'], presets: [{ id: 'base', layout: a }],
};

it('applies distinct saved fit fractions to two newly declared shared rows', () => {
  const spec: WorkspaceSpec = {
    ...baseSpec,
    sharedRows: [{ id: 'first', panels: ['b'] }, { id: 'second', panels: ['c'] }],
  };
  const saved: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: { mode: 'fit', root: a },
    sharedRows: { first: { share: { w: 1, of: 4 } }, second: { share: { w: 1, of: 5 } } },
  };
  expect(readWorkspace(saved, spec, { spec, viewport: null }).layout).toEqual({
    mode: 'fit',
    root: { type: 'branch', dir: 'column', sizes: [11, 5, 4], children: [a, group('b'), group('c')] },
  });
});

it('uses fallback placement if only one tab still matches a saved departure group', () => {
  const spec: WorkspaceSpec = { ...baseSpec, panelIds: ['a', 'd', 'b'] };
  const saved: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: { mode: 'fit', root: group('a', 'd') },
    memory: {
      marked: ['b'],
      departures: [{
        panelId: 'b',
        slot: { panels: ['b'], path: [], index: 1, remaining: group('a', 'c'), tab: { group: ['a', 'b', 'c'], at: 1 } },
      }],
    },
  };
  const read = readWorkspace(saved, spec, { spec, viewport: null });
  expect(read.layout).toEqual({ mode: 'fit', root: group('a', 'd', 'b') });
  expect(read.memory).toBeUndefined();
});
}
