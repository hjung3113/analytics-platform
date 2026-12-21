import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Ctx, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const ctx: Ctx = {
  spec: {
    panelIds: ['a', 'b'],
    primaryId: 'a',
    initialPreset: 'base',
    presets: [],
    sharedRows: [{ id: 'comparison', panels: ['b'] }],
    rowMinimum: () => 750,
  },
  viewport: { visible: 900, fitBaseline: 1000, oneRow: 900 },
};
const base: WorkspaceState = {
  version: 2,
  preset: 'base',
  layout: { mode: 'stack', rows: [{ node: group('a'), px: 750 }, { node: group('b'), px: 500 }] },
};

it('raises a shared row to the new minimum while preserving its remembered height', () => {
  const before = { ...base, sharedRows: { comparison: { height: 420 } } };
  const result = applyCommand(before, { type: 'constraints' }, ctx);
  expect(result.layout).toMatchObject({ mode: 'stack', rows: [{ px: 750 }, { px: 750 }] });
  expect(result.sharedRows).toEqual({ comparison: { height: 420 } });
});

it('leaves shared height absent when allocation raises an unremembered row', () => {
  expect(applyCommand(base, { type: 'constraints' }, ctx).sharedRows).toBeUndefined();
  expect(applyCommand(base, { type: 'constraints' }, { ...ctx, spec: { ...ctx.spec, sharedRows: [] } }).sharedRows).toBeUndefined();
});

it('reuses saved dimensions when the new row minimum already equals the saved height', () => {
  const before = { ...base, sharedRows: { comparison: { height: 750 } } };
  expect(applyCommand(before, { type: 'constraints' }, ctx).sharedRows).toBe(before.sharedRows);
});

it('leaves a row-target move without a receiver panel', () => {
  const fit: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit',
    root: { type: 'branch', dir: 'row', sizes: [500000, 500000], children: [group('a'), group('b')] },
  } };
  const result = applyCommand(fit, { type: 'moveBelow', panelId: 'b' }, ctx);
  expect(result.memory?.marked).toContain('b');
  expect(result.memory?.receivers).toBeUndefined();
});

it('uses the preset ratio when two initial stack rows match the preset', () => {
  const initial: Ctx = { ...ctx, spec: { ...ctx.spec, rowMinimum: undefined, sharedRows: [],
    initialMode: 'stack', presets: [{ id: 'base', layout: {
      type: 'branch', dir: 'column', sizes: [60, 40], children: [group('a'), group('b')],
    } }],
  } };
  expect(readWorkspace(null, initial.spec, initial).layout).toMatchObject({
    mode: 'stack', rows: [{ px: 600 }, { px: 400 }],
  });
});

it('sizes inserted rows independently when the initial row count changes', () => {
  const initial: Ctx = { ...ctx, spec: { ...ctx.spec, panelIds: ['a', 'b', 'c'], rowMinimum: undefined,
    sharedRows: [], below: ['c'], initialMode: 'stack', presets: [{ id: 'base', layout: {
      type: 'branch', dir: 'column', sizes: [60, 40], children: [group('a'), group('b')],
    } }],
  } };
  expect(readWorkspace(null, initial.spec, initial).layout).toMatchObject({
    mode: 'stack', rows: [{ px: 360 }, { px: 360 }, { px: 360 }],
  });
});

it('keeps a restored shared row at its canonical height on first measurement', () => {
  const before: WorkspaceState = { ...base, layout: { mode: 'stack',
    rows: [{ node: group('a'), px: 400 }, { node: group('b'), px: 840 }],
  }, sharedRows: { comparison: { height: 840 } } };
  const first: Ctx = { spec: { ...ctx.spec, rowMinimum: undefined },
    viewport: { visible: 600, fitBaseline: 1000, oneRow: 600 },
  };
  const restored = applyCommand(before, { type: 'restoreRows' }, first);
  expect(restored.layout).toMatchObject({ rows: [{ px: 400 }, { px: 840 }] });
  expect(restored.sharedRows).toEqual({ comparison: { height: 840 } });

  const measured = applyCommand(before, { type: 'constraints' }, first);
  expect(measured.layout).toMatchObject({ rows: [{ px: 400 }, { px: 840 }] });
});

it('uses defaults for unmeasured rows when a restored peer already has pixels', () => {
  const before: WorkspaceState = { ...base, layout: { mode: 'stack', rows: [{ node: group('a'), px: 500 }, { node: group('b') }] } };
  const first: Ctx = { ...ctx, spec: { ...ctx.spec, rowMinimum: undefined, sharedRows: [] } };
  const restored = applyCommand(before, { type: 'restoreRows' }, first);
  expect(restored.layout).toMatchObject({ rows: [{ px: 500 }, { px: 360 }] });
});

it('restores rows without an entering vector', () => {
  const before: WorkspaceState = { ...base, layout: { mode: 'stack', rows: [{ node: group('a') }, { node: group('b') }] } };
  const first: Ctx = { ...ctx, spec: { ...ctx.spec, rowMinimum: undefined, sharedRows: [] } };
  const restored = applyCommand(before, { type: 'restoreRows' }, first);
  expect(restored.layout).toMatchObject({ rows: [{ px: 360 }, { px: 360 }] });
});
