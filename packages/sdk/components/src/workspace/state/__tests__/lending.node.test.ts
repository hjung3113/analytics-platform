// #4493: the space of a panel that a step lacks goes to the panels on screen that had it, in their own ratio (`lending.ts`).
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import old from './lentRecords.old.json';
import { draw, group, panelsOf, reload, row, stage, visit, wholeOf } from './steps.inputs';

const ids = ['p', 'a', 'b', 'c', 'x'];
const context = (away: readonly string[] = []): Ctx => ({ viewport: null, spec: {
  panelIds: ids.filter(id => !away.includes(id)), awayIds: new Set(away), primaryId: 'p', initialPreset: 'base', presets: [{ id: 'base', layout: group('p') }],
} });
/** `x` is at the full step only. */
const [full, fewer] = [context(), context(['x'])];
const run = (state: WorkspaceState, ctx: Ctx, ...commands: Command[]) => commands.reduce((current, command) => applyCommand(current, command, ctx), state);
const move = (panelId: string, target: string, position: 'center' | 'left' | 'right'): Command => ({ type: 'move', panelId, target: { panelId: target, position } });
const open = (state: WorkspaceState) => [full, fewer].map(ctx => draw(visit(state, ctx).layout));
const from = (...[sizes, ...tracks]: Parameters<typeof row>) => stage({ version: 2, preset: 'base', layout: { mode: 'fit', root: row(sizes, ...tracks) } }, full);

/** `x` took half of the group of `a` and `b`. */
const taken = () => run(from([40, 60], group('p', 'c', 'x'), group('a', 'b')), full, move('x', 'a', 'right'));

describe('the space of an absent panel', () => {
  it('goes to every panel it was taken from, in their own ratio', () => {
    expect(open(taken())).toEqual(['row[40.0 (p c) | 30.0 (a b) | 30.0 (x)]', 'row[40.0 (p c) | 60.0 (a b)]']);
    expect(open(run(taken(), full, move('b', 'a', 'right')))).toEqual(['row[40.0 (p c) | 15.0 (a) | 15.0 (b) | 30.0 (x)]', 'row[40.0 (p c) | 30.0 (a) | 30.0 (b)]']);
    const uneven: Command = { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 1, delta: 50_000, minimums: [1, 1] } };
    expect(open(run(taken(), full, move('b', 'a', 'right'), uneven))).toEqual(['row[40.0 (p c) | 20.0 (a) | 10.0 (b) | 30.0 (x)]', 'row[40.0 (p c) | 40.0 (a) | 20.0 (b)]']);
  });

  it('goes to a panel that split one of them too, at either step', () => {
    for (const ctx of [full, fewer]) expect(open(run(visit(taken(), ctx), ctx, move('c', 'a', 'right')))).toEqual(
      ['row[40.0 (p) | 15.0 (a b) | 15.0 (c) | 30.0 (x)]', 'row[40.0 (p) | 30.0 (a b) | 30.0 (c)]']);
  });

  it('goes no longer to one that moved away', () => {
    const split = run(taken(), full, move('b', 'a', 'right'));
    const leave = move('b', 'p', 'center');
    expect(open(run(split, full, leave))).toEqual(['row[47.1 (p c b) | 17.6 (a) | 35.3 (x)]', 'row[47.1 (p c b) | 52.9 (a)]']);
    expect(open(run(visit(split, fewer), fewer, leave))).toEqual(['row[57.1 (p c b) | 14.3 (a) | 28.6 (x)]', 'row[57.1 (p c b) | 42.9 (a)]']);
  });

  it('shares nothing with a new track at an outer edge, which took its space from all', () => {
    const start = from([40, 30, 30], group('p', 'c'), group('a', 'b'), group('x'));
    expect(open(run(visit(start, fewer), fewer, { type: 'move', panelId: 'c', target: { root: 'right' } }))).toEqual(
      ['row[20.0 (p) | 15.0 (a b) | 15.0 (x) | 50.0 (c)]', 'row[28.6 (p) | 21.4 (a b) | 50.0 (c)]']);
  });

  const toEdge: Command = { type: 'move', panelId: 'c', target: { root: 'right' } };
  it('stays with the panels it was taken from when a new track comes at an outer edge', () => {
    expect(open(run(taken(), full, toEdge))).toEqual(['row[20.0 (p) | 15.0 (a b) | 15.0 (x) | 50.0 (c)]', 'row[20.0 (p) | 30.0 (a b) | 50.0 (c)]']);
  });

  it('is shared with a track dropped at an outer edge, after which all tracks weigh the same', () => {
    const start = from([40, 30, 30], group('p', 'c'), group('a', 'b'), group('x'));
    const dropped = run(visit(start, fewer), fewer, { type: 'engineEdit', edit: { kind: 'drop', panels: ['c'], whole: false, target: { root: 'right' } } });
    expect(open(dropped)[1]).toBe('row[33.3 (p) | 33.3 (a b) | 33.3 (c)]');
    expect(dropped.memory?.receivers?.x).toBeUndefined();
  });

  it('is shared by all when the panel was on screen while a track came at an outer edge', () => {
    const start = run(from([40, 30, 30], group('p', 'c'), group('a', 'b'), group('x')), full, toEdge);
    expect(open(start)).toEqual(['row[20.0 (p) | 15.0 (a b) | 15.0 (x) | 50.0 (c)]', 'row[23.5 (p) | 17.6 (a b) | 58.8 (c)]']);
  });

  it('goes to the declared neighbour when nobody placed the panel, and to all while it is hidden', () => {
    const split = (ctx: Ctx): Ctx => ({ ...ctx, spec: { ...ctx.spec, panelSplits: { x: { before: 'a', share: 300_000 } } } });
    const start = from([40, 30, 30], group('p', 'c'), group('a', 'b'), group('x'));
    expect(draw(visit(start, split(fewer)).layout)).toBe('row[40.0 (p c) | 60.0 (a b)]');
    expect(draw(run(visit(start, split(full)), split(full), { type: 'hide', panelId: 'x' }).layout)).toBe('row[57.1 (p c) | 42.9 (a b)]');
  });

  it('goes to them too when the menu no longer knows a panel nobody placed', () => {
    const start: WorkspaceState = { ...from([40, 30, 30], group('p', 'c'), group('a', 'b'), group('x')), memory: { receivers: { x: ['a', 'b'] } } };
    const unknown: Ctx = { ...fewer, spec: { ...fewer.spec, awayIds: new Set() } };
    expect(draw(visit(visit(start, fewer), unknown).layout)).toBe('row[40.0 (p c) | 60.0 (a b)]');
    expect(draw(wholeOf(stage(start, unknown)))).toBe('row[40.0 (p c) | 60.0 (a b)]');
  });

  it('goes to the tab mates of a deleted one, also with another panel between', () => {
    const start = run(from([40, 60], group('p', 'c', 'b', 'x'), group('a')), full, move('x', 'a', 'right'), move('b', 'a', 'center'), move('c', 'x', 'left'));
    expect(open(start)).toEqual(['row[40.0 (p) | 30.0 (a b) | 15.0 (c) | 15.0 (x)]', 'row[40.0 (p) | 45.0 (a b) | 15.0 (c)]']);
    for (const ctx of [full, fewer]) expect(open(run(visit(start, ctx), ctx, { type: 'delete', panelId: 'a' }))[1]).toBe('row[40.0 (p) | 45.0 (b) | 15.0 (c)]');
  });
});

// Written by the code before this rule, which gave the space to the first name only (`lentRecords.old.json`).
describe.each(old)('a record of $code at the $step step with $name, $record.layout.mode', ({ name, step, record }) => {
  const [here, there] = step === 'full' ? [full, fewer] : [fewer, full];
  const stored = record as unknown as WorkspaceState;
  it('opens as it was stored, and again after a visit to the other step', () => {
    const opened = reload(stored, here);
    expect(opened.layout).toEqual(stored.layout);
    expect(draw(visit(visit(opened, there), here).layout)).toBe(draw(stored.layout));
    expect(panelsOf(visit(opened, full).layout).sort()).toEqual([...ids].sort());
  });

  it('loses the whole layout and nothing else, only where the screen shares otherwise now', () => {
    const { wholeLayout, ...rest } = stored;
    const otherwise = step === 'fewer' && name === 'several names in two tracks';
    expect(reload(stored, here)).toEqual(wholeLayout && !otherwise ? { ...rest, wholeLayout } : rest);
    expect(wholeLayout !== undefined).toBe(step === 'fewer');
  });
});
