import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { layoutWithRowPx } from '../rows';
import { readWorkspace } from '../read';
import { type Command, type Ctx, type WorkspaceState } from '../types';

const group = (active: string) => ({ type: 'group' as const, active, panels: [active] });
const column = (sizes: number[], ...panels: string[]) =>
  ({ type: 'branch' as const, dir: 'column' as const, sizes, children: panels.map(group) });
const row = (sizes: number[], ...panels: string[]) =>
  ({ type: 'branch' as const, dir: 'row' as const, sizes, children: panels.map(group) });

const context: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a', 'b', 'c'], primaryId: 'a', initialPreset: 'fit', initialMode: 'fit', stackPreset: 'stack',
    presets: [
      { id: 'fit', layout: row([2, 3, 5], 'a', 'b', 'c') },
      { id: 'stack', layout: column([2, 3, 5], 'a', 'b', 'c') },
    ],
  },
};
const initial = () => readWorkspace(null, context.spec, context);

it('switches between matching declared presets while retaining hidden panels until reset', () => {
  const state = applyCommand(initial(), { type: 'hide', panelId: 'b' }, context);
  const stacked = applyCommand(state, { type: 'mode', mode: 'stack' }, context);
  expect(stacked.preset).toBe('stack');
  expect(stacked.layout).toEqual({ mode: 'stack', rows: [{ node: group('a') }, { node: group('c') }] });
  expect(stacked.panels?.b?.place).toEqual({ at: 'hidden' });
  expect(applyCommand(stacked, { type: 'mode', mode: 'stack' }, context)).toBe(stacked);
  const fitted = applyCommand(stacked, { type: 'mode', mode: 'fit' }, context);
  expect(fitted.preset).toBe('fit');
  expect(fitted.layout).toEqual({ mode: 'fit', root: row([200_000, 500_000], 'a', 'c') });
  expect(applyCommand(fitted, { type: 'reset' }, context)).toEqual({ ...initial(), arranged: false });
});

it('protects the primary and keeps unsupported or ineffective gestures as no-ops', () => {
  const state = initial();
  const commands: Command[] = [
    { type: 'restore' }, { type: 'hide', panelId: 'missing' }, { type: 'maximize', panelId: 'missing' },
    { type: 'hide', panelId: 'a' }, { type: 'delete', panelId: 'a' }, { type: 'collapse', panelId: 'a', edge: 'left' },
    { type: 'float', panelId: 'a', box: { x: 0, y: 0, width: 200, height: 200 } },
    { type: 'peek', panelId: 'a' }, { type: 'peek', panelId: 'b' }, { type: 'popout', panelId: 'b' },
    { type: 'moveBelow', panelId: 'missing' }, { type: 'activate', panelId: 'missing' },
    { type: 'move', panelId: 'b', target: { panelId: 'missing', position: 'center' } },
    { type: 'engineEdit', edit: { kind: 'drop', panels: [], whole: false, target: { root: 'left' } } },
    { type: 'engineEdit', edit: { kind: 'drop', panels: ['a', 'b', 'c'], whole: true, target: { root: 'left' } } },
    { type: 'engineEdit', edit: { kind: 'drop', panels: ['b'], whole: true, target: { panelId: 'b', position: 'left' } } },
    { type: 'restoreRows' },
  ];
  for (const command of commands) expect(applyCommand(state, command, context), command.type).toBe(state);
  expect(layoutWithRowPx(state, context)).toBe(state.layout);
  const constrained: Ctx = { ...context, spec: { ...context.spec, features: { edges: ['bottom'] } } };
  expect(applyCommand(state, { type: 'collapse', panelId: 'b', edge: 'left' }, constrained)).toBe(state);
});

it('restores an engine-floated panel on structure readback and clears its transient geometry', () => {
  const state = initial();
  const panel = { panelId: 'b', x: 36, y: 42, width: 430, height: 220 };
  const free = applyCommand(state, { type: 'engineEdit', edit: { kind: 'float', panel } }, context);
  expect(free.panels?.b?.place).toEqual({ at: 'float', box: { x: 36, y: 42, width: 430, height: 220 } });
  expect(free.layout).toEqual({ mode: 'fit', root: row([200_000, 500_000], 'a', 'c') });
  const moved = applyCommand(free, { type: 'moveFloat', panelId: 'b', box: { x: 40, y: 55, width: 410, height: 230 } }, context);
  expect(moved.panels?.b?.place).toEqual({ at: 'float', box: { x: 40, y: 55, width: 410, height: 230 } });
  const root = row([5, 2, 3], 'a', 'c', 'b');
  const next = applyCommand(moved, { type: 'engineEdit', edit: { kind: 'structure', root } }, context);
  const { arranged: _arranged, ...arrangedState } = state;
  expect(next).toEqual({ ...arrangedState, layout: { mode: 'fit', root } });
  expect(applyCommand(next, { type: 'engineEdit', edit: { kind: 'float', panel: { ...panel, panelId: 'a' } } }, context)).toBe(next);
});

it('records shared-row width and height from independent fit separators', () => {
  const ctx: Ctx = { ...context, spec: {
    ...context.spec, sharedRows: [{ id: 'comparison', panels: ['b', 'c'] }],
    presets: [{ id: 'fit', layout: { type: 'branch', dir: 'column', sizes: [1, 1], children: [group('a'), row([1, 1], 'b', 'c')] } }],
  } };
  const before = readWorkspace(null, ctx.spec, ctx);
  const wider = applyCommand(before, { type: 'engineEdit', edit: {
    kind: 'resizeBoundary', path: { row: 0, path: [1] }, index: 0, delta: 250000, minimums: [100000, 100000],
  } }, ctx);
  expect(wider.sharedRows?.comparison).toEqual({ widths: { b: 750_000, c: 250_000 } });
  const taller = applyCommand(wider, { type: 'engineEdit', edit: {
    kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: -125000, minimums: [100000, 100000],
  } }, ctx);
  expect(taller.sharedRows?.comparison).toEqual({
    widths: { b: 750_000, c: 250_000 }, share: { w: 625_000, of: 1_000_000 },
  });
  expect(readWorkspace(JSON.parse(JSON.stringify(taller)), ctx.spec, ctx)).toEqual(taller);
});

it('restores saved stack heights and clamps a resized shared row', () => {
  const ctx: Ctx = {
    viewport: { visible: 900, fitBaseline: 1000, oneRow: 864 },
    spec: { ...context.spec, sharedRows: [{ id: 'comparison', panels: ['b'] }], rowMinimum: () => 225 },
  };
  const before: WorkspaceState = {
    version: 2, preset: 'stack', layout: { mode: 'stack', rows: [{ node: group('a'), px: 225 }, { node: group('b'), px: 648 }, { node: group('c'), px: 225 }] },
  };
  const entry = applyCommand(before, { type: 'restoreRows' }, ctx);
  const heights = (state: WorkspaceState) => state.layout.mode === 'stack' && state.layout.rows.map(({ px }) => px);
  expect(heights(entry)).toEqual([225, 648, 225]);
  const same = applyCommand(entry, { type: 'restoreRows' }, ctx);
  expect(same).toBe(entry);
  expect(applyCommand(entry, { type: 'resizeRow', index: 5, px: 200 }, ctx)).toBe(entry);
  expect(applyCommand(entry, { type: 'resizeRow', index: 1, px: 330.5 }, ctx)).toBe(entry);
  const taller = applyCommand(entry, { type: 'engineEdit', edit: { kind: 'resizeRow', index: 1, heights: [225, 940, 225] } }, ctx);
  expect(heights(taller)).toEqual([225, 900, 225]);
  expect(taller.sharedRows?.comparison?.height).toBe(900);
});
