import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Ctx, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const ctx: Ctx = {
  spec: {
    panelIds: ['a', 'b', 'c'],
    primaryId: 'a',
    initialPreset: 'base',
    presets: [],
    sharedRows: [{ id: 'comparison', panels: ['b', 'c'] }],
    preferredHeights: new Map([['b', 800], ['c', 500]]),
    rowPreferred: node => node.type === 'group' ? (node.active === 'b' ? 800 : node.active === 'c' ? 500 : undefined) : undefined,
  },
  viewport: { visible: 900, fitBaseline: 1000, oneRow: 900 },
};
const state: WorkspaceState = {
  version: 2,
  preset: 'base',
  layout: { mode: 'stack', rows: [
    { node: group('a'), px: 400 }, { node: group('b'), px: 400 }, { node: group('c'), px: 400 },
  ] },
};

it('reads a missing saved row height when an unrelated shared height exists', () => {
  const saved = {
    ...state,
    layout: { mode: 'stack', rows: [{ node: group('a'), px: 400 }, { node: group('b') }, { node: group('c'), px: 400 }] },
    sharedRows: { other: { height: 500 } },
  };
  const spec = { ...ctx.spec, preferredHeights: undefined, rowPreferred: undefined };
  const result = readWorkspace(saved, spec, { ...ctx, spec });
  expect(result.sharedRows).toEqual({ other: { height: 500 } });
});

it('gives memory a new preference that a minimum already covers', () => {
  const spec = { ...ctx.spec, rowMinimum: () => 800 };
  const saved = { ...state, sharedRows: { comparison: { height: 420 } } };
  const result = applyCommand(saved, { type: 'constraints' }, { ...ctx, spec });
  // `b` asks 800 and `c` 500: both are answered, so the memory they share holds the higher one.
  expect(result.preferredSeen).toEqual({ b: 800, c: 500 });
  expect(result.sharedRows).toEqual({ comparison: { height: 800 } });
});

it('leaves memory absent when a declared preference raises an unremembered row', () => {
  const result = applyCommand(state, { type: 'constraints' }, ctx);
  expect(result.sharedRows).toBeUndefined();
});

it('keeps an earlier preferred raise when a second row is raised to the old remembered height', () => {
  const saved = { ...state, sharedRows: { comparison: { height: 500 } } };
  const result = applyCommand(saved, { type: 'constraints' }, ctx);
  expect(result.sharedRows).toEqual({ comparison: { height: 800 } });
});
