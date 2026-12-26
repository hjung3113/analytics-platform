import { describe, expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { automaticRows, layoutRows, layoutWithRowPx } from '../rows';
import type { Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const leaf = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const context = (panels: string[], declarations: Partial<WorkspaceSpec> = {}): Ctx => ({
  viewport: { visible: 800, fitBaseline: 700, oneRow: 700 },
  spec: {
    panelIds: ['trend', ...panels], primaryId: 'trend', initialPreset: 'base',
    presets: [{ id: 'base', layout: leaf('trend') }], rowMinimum: () => 200, ...declarations,
  },
});
const start = (ctx: Ctx) => readWorkspace(null, ctx.spec, ctx);
const heights = (layout: WorkspaceState['layout']) => layoutRows(layout).map(row => row.px);

describe('row sizing across stage repairs', () => {
  it.each([
    { kind: 'declared below panel', prior: { below: ['a'] }, next: { below: ['b'] } },
    { kind: 'shared row ID', prior: { sharedRows: [{ id: 'one', panels: ['a'] }] }, next: { sharedRows: [{ id: 'two', panels: ['b'] }] } },
  ])('D1 keeps automatic height when replacing a $kind in one transition', ({ prior, next }) => {
    const before = context(['a'], prior);
    const state = start(before);
    expect(automaticRows(state, before.spec)).toBe(true);
    const after = context(['b'], next);
    const staged = applyCommand(state, { type: 'stage' }, after);
    expect(automaticRows(staged, after.spec)).toBe(true);
    expect(heights(staged.layout)).toEqual([undefined, undefined]);
  });

  it('keeps automatic height when a shared row loses a member from the catalog', () => {
    const before = start(context(['a', 'b'], { sharedRows: [{ id: 'one', panels: ['a', 'b'] }] }));
    const after = context(['a'], { sharedRows: [{ id: 'one', panels: ['a'] }] });
    const staged = applyCommand(before, { type: 'stage' }, after);
    expect(automaticRows(staged, after.spec)).toBe(true);
    const resized = { ...after, viewport: { visible: 800, fitBaseline: 700, oneRow: 800 } };
    expect(heights(layoutWithRowPx(staged, resized))).toEqual([396, 396]);
  });

  it('keeps automatic height when all members of the same shared row are replaced', () => {
    const before = start(context(['a'], { sharedRows: [{ id: 'one', panels: ['a'] }] }));
    const after = context(['b'], { sharedRows: [{ id: 'one', panels: ['b'] }] });
    const staged = applyCommand(before, { type: 'stage' }, after);
    expect(automaticRows(staged, after.spec)).toBe(true);
    expect(heights(staged.layout)).toEqual([undefined, undefined]);
  });

  it('keeps both measured heights when an automatic shared-row edit encounters a first-row preference', () => {
    const sharedRows = [{ id: 'one', panels: ['a', 'b'] }];
    const before = context(['a', 'b'], { sharedRows });
    const state = start(before);
    expect(heights(layoutWithRowPx(state, before))).toEqual([346, 346]);
    const after = context(['a', 'b'], {
      sharedRows,
      rowPreferred: row => row.type === 'group' && row.active === 'trend' ? 590 : undefined,
    });
    const hidden = applyCommand(state, { type: 'hide', panelId: 'b' }, after);
    expect(automaticRows(hidden, after.spec)).toBe(false);
    expect(heights(hidden.layout)).toEqual([346, 346]);
  });

  it('keeps stored row px on same-count ordinary replacement without prior declarations', () => {
    const previous = {
      version: 2, preset: 'base',
      layout: { mode: 'stack', rows: [
        { node: leaf('trend'), px: 432 },
        { node: { type: 'group', panels: ['q', 'old'], active: 'q' }, px: 286 },
      ] },
    };
    const ctx = context(['q', 'new']);
    expect(heights(readWorkspace(previous, ctx.spec, ctx).layout)).toEqual([432, 286]);
  });
});

it('R3-2 keeps a shared pair automatic through a same-transition split', () => {
  const sharedRows = [{ id: 's', panels: ['a', 'b'] }];
  const before = context(['a'], { sharedRows });
  const unmeasured: WorkspaceState = { version: 2, preset: 'base', layout: {
    mode: 'stack', rows: [{ node: leaf('trend') }, { node: leaf('a') }],
  } };
  const pair = applyCommand(unmeasured, { type: 'measure' }, before);
  const controlCtx = context(['a', 'b'], { sharedRows });
  const splitCtx = context(['a', 'b', 'x'], { sharedRows, panelSplits: { x: { before: 'a', share: 300_000 } } });
  const control = applyCommand(pair, { type: 'stage' }, controlCtx);
  const split = applyCommand(pair, { type: 'stage' }, splitCtx);
  expect(automaticRows(pair, before.spec)).toBe(true);
  expect(automaticRows(control, controlCtx.spec)).toBe(true);
  expect(automaticRows(split, splitCtx.spec)).toBe(true);
  expect(heights(split.layout)).toEqual([undefined, undefined]);
  expect(heights(layoutWithRowPx(split, splitCtx))).toEqual([346, 346]);
  const expected = layoutRows(control.layout)[1]?.node;
  const actual = layoutRows(split.layout)[1]?.node;
  expect(expected).toMatchObject({ sizes: [500_000, 500_000], children: [leaf('a'), leaf('b')] });
  expect(actual).toMatchObject({ sizes: [150_000, 350_000, 500_000], children: [leaf('x'), leaf('a'), leaf('b')] });
});

describe('preserveStackRowHeight', () => {
  it('keeps an existing stored row height when preferredHeight grows, still clamps to minimum, and sizes new rows from preferredHeight', () => {
    const saved: WorkspaceState = {
      version: 2,
      preset: 'base',
      preferredSeen: { trend: 405 },
      layout: {
        mode: 'stack',
        rows: [{ node: leaf('trend'), px: 420 }],
      },
    };
    const withoutOptIn = context(['raw'], {
      initialMode: 'stack',
      sharedRows: [{ id: 'table-pair', panels: ['raw'] }],
      preferredHeights: new Map([['trend', 640], ['raw', 530]]),
      rowPreferred: row => row.type === 'group' && row.active === 'trend' ? 680 : 570,
    });
    const raised = applyCommand(saved, { type: 'stage' }, withoutOptIn);
    expect(heights(raised.layout)).toEqual([680, 570]);

    const withOptIn = context(['raw'], {
      initialMode: 'stack',
      sharedRows: [{ id: 'table-pair', panels: ['raw'] }],
      preferredHeights: new Map([['trend', 640], ['raw', 530]]),
      preserveStackRowHeight: new Set(['trend', 'raw']),
      rowPreferred: row => row.type === 'group' && row.active === 'trend' ? 680 : 570,
    });
    const preserved = applyCommand(saved, { type: 'stage' }, withOptIn);
    expect(heights(preserved.layout)).toEqual([420, 570]);

    // Existing row below its minimum is still clamped up to rowMinimum.
    const tooShort: WorkspaceState = {
      ...saved,
      layout: { mode: 'stack', rows: [{ node: leaf('trend'), px: 120 }] },
    };
    const clamped = applyCommand(tooShort, { type: 'stage' }, withOptIn);
    expect(heights(clamped.layout)).toEqual([200, 570]);
  });
});
