// #4493 F2: the kept other-mode layout. Pure state: repeated switches without an edit, tab order, and the stored record's reader.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { migrate } from '../migrate';
import { readWorkspace } from '../read';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = <Dir extends FreeBranch['dir']>(dir: Dir, sizes: number[], children: FreeNode[]): FreeBranch & { dir: Dir } => ({ type: 'branch', dir, sizes, children });

const shapes: ((weight: () => number) => FreeNode)[] = [
  w => branch('column', [w(), w()], [branch('row', [w(), w(), w()], [group('a'), group('b'), group('c')]), group('d', 'e')]),
  w => branch('row', [w(), w()], [group('a'), branch('column', [w(), w(), w()], [group('b'), group('c'), group('d', 'e')])]),
  w => branch('column', [w(), w(), w()], [group('a'), branch('row', [w(), w()], [group('b', 'c'), group('d')]), group('e')]),
  w => branch('column', [w(), w()], [branch('row', [w(), w()], [group('a'), group('b', 'c')]), branch('row', [w(), w()], [group('d'), group('e')])]),
];

function world(root: FreeNode, visible: number): { spec: WorkspaceSpec; ctx: Ctx; start: WorkspaceState } {
  const spec: WorkspaceSpec = {
    panelIds: ['a', 'b', 'c', 'd', 'e'], primaryId: 'a', initialMode: 'fit', initialPreset: 'base',
    presets: [{ id: 'base', layout: root }],
  };
  const ctx: Ctx = { spec, viewport: { visible, fitBaseline: visible - 60, oneRow: visible - 60 } };
  return { spec, ctx, start: readWorkspace(undefined, spec, ctx) };
}

const run = (state: WorkspaceState, ctx: Ctx, ...commands: Command[]) => commands.reduce((next, command) => applyCommand(next, command, ctx), state);
const stored = (state: WorkspaceState) => migrate(JSON.parse(JSON.stringify(state)));

it('15. switching modes without an edit keeps both layouts exactly, at viewports where row minimums apply', () => {
  fc.assert(fc.property(
    fc.constantFrom(...shapes),
    fc.array(fc.oneof(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 1_000_000 })), { minLength: 8, maxLength: 8 }),
    fc.constantFrom(240, 420, 1000),
    fc.integer({ min: 2, max: 8 }),
    (shape, weights, visible, rounds) => {
      let at = 0;
      const { ctx, start } = world(shape(() => weights[at++]!), visible);
      let state = run(start, ctx, { type: 'mode', mode: 'stack' });
      const stack = state.layout;
      for (let round = 0; round < rounds; round++) {
        state = run(state, ctx, { type: 'mode', mode: 'fit' });
        expect(state.layout).toEqual(start.layout);
        expect(state.otherMode?.layout).toEqual(stack);
        expect(stored(state)).toEqual(JSON.parse(JSON.stringify(state)));
        state = run(state, ctx, { type: 'mode', mode: 'stack' });
        expect(state.layout).toEqual(stack);
        expect(state.otherMode?.layout).toEqual(start.layout);
        expect(stored(state)).toEqual(JSON.parse(JSON.stringify(state)));
      }
    }), { seed: 4493, numRuns: 200 });
});

it('a tab order changed while stacked reaches the kept Fit group', () => {
  const root = branch('column', [6, 4], [group('a'), group('b', 'c', 'd', 'e')]);
  const { ctx, start } = world(root, 1000);
  const state = run(start, ctx, { type: 'mode', mode: 'stack' },
    { type: 'engineEdit', edit: { kind: 'drop', panels: ['d'], whole: false, target: { panelId: 'b', position: 'center' }, tabIndex: 0 } },
    { type: 'mode', mode: 'fit' });
  expect(state.layout.mode === 'fit' && state.layout.root.type === 'branch' && state.layout.root.children[1])
    .toEqual({ type: 'group', panels: ['d', 'b', 'c', 'e'], active: 'd' });
});

it('a permanently deleted panel also leaves the list of hand-placed arrivals', () => {
  const root = branch('column', [6, 4], [group('a'), group('b', 'c', 'd', 'e')]);
  const { ctx, start } = world(root, 1000);
  const placed = run(start, ctx, { type: 'hide', panelId: 'c' }, { type: 'mode', mode: 'stack' }, { type: 'show', panelId: 'c' },
    { type: 'move', panelId: 'c', target: { panelId: 'a', position: 'center' } });
  expect(placed.otherMode?.placed).toEqual(['c']);
  const deleted = run(placed, ctx, { type: 'delete', panelId: 'c' });
  expect(deleted.otherMode).toBeDefined();
  expect(JSON.stringify(deleted.otherMode)).not.toContain('"c"');
});

describe('reading a stored kept layout', () => {
  const fit: Layout = { mode: 'fit', root: branch('row', [3, 7], [group('a'), group('b')]) };
  const stack: Layout = { mode: 'stack', rows: [{ node: group('a') }, { node: group('b'), px: 480 }] };
  const record = { version: 2, preset: 'base', layout: stack };
  const kept = { preset: 'base', layout: fit, entered: stack };

  it('round-trips a canonical record by reference', () => {
    const state = { ...record, otherMode: kept };
    expect(migrate(state)).toBe(state);
  });

  it.each<[string, unknown]>([
    ['not a record', 'kept'],
    ['a preset that is not a string', { ...kept, preset: 1 }],
    ['an unreadable layout', { ...kept, layout: { mode: 'fit', root: { type: 'group', panels: [] } } }],
    ['no entered layout', { preset: 'base', layout: fit }],
    ['a layout in need of repair', { ...kept, layout: { mode: 'fit', root: { ...group('a', 'b'), active: 'z' } } }],
    ['a single-child branch', { ...kept, layout: { mode: 'fit', root: branch('row', [1], [group('a', 'b')]) } }],
    ['the current mode kept', { ...kept, layout: stack }],
    ['the other mode entered', { ...kept, entered: fit }],
    ['different panel sets', { ...kept, layout: { mode: 'fit', root: group('a') } }],
    ['a placed list that is not all strings', { ...kept, placed: ['b', 1] }],
    ['a panel twice', { ...kept, layout: { mode: 'fit', root: branch('row', [1, 1], [group('a', 'b'), group('a')]) } }],
  ])('drops only the kept layout when it has %s', (_name, otherMode) => {
    expect(migrate({ ...record, otherMode })).toEqual(record);
  });
});
