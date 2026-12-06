import { describe, expect, it } from 'vitest';
import { decodeV1Tree, encodeV1Tree } from '../../../dock/percent';
import type { DockNode } from '../../../dock/schema';
import type { Target } from '../../../dock/engine/edit';
import { panelOrder, type FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { fitFromStack, fitRows } from '../rows';
import type { Ctx, WorkspaceState } from '../types';
import fixtures from './main-drop.fixtures.json';

type RecordedDrop = {
  kind: string;
  name: string;
  before: DockNode;
  rows?: number[];
  target: Target;
  tabIndex?: number;
  docked?: boolean;
  expected: DockNode;
  expectedRows?: number[];
};

function assertDropTree(actual: FreeNode, expected: DockNode, native: boolean, rows?: number[]) {
  if (actual.type === 'group' || expected.type === 'group') {
    expect(actual).toEqual(expected);
    return;
  }
  expect(actual.dir).toBe(expected.dir);
  const count = expected.children.length;
  expect(actual.children).toHaveLength(count);
  const equalShare = Math.round(10_000 / count) / 100;
  const roundedEqual = Array.from({ length: count }, (_, index) => index === count - 1
    ? Math.round((100 - equalShare * (count - 1)) * 100) / 100 : equalShare);
  const reference = rows ?? (native && expected.sizes.every((size, index) => size === roundedEqual[index])
    ? Array<number>(count).fill(1) : expected.sizes.map(share => Math.round(share * 10_000)));
  const total = actual.sizes.reduce((sum, weight) => sum + BigInt(weight), 0n);
  const referenceTotal = reference.reduce((sum, weight) => sum + BigInt(weight), 0n);
  expect(actual.sizes.map(weight => BigInt(weight) * referenceTotal))
    .toEqual(reference.map(weight => BigInt(weight) * total));
  actual.children.forEach((child, index) => assertDropTree(child, expected.children[index]!, native));
}

describe('released drop sizing', () => {
  it.each(fixtures as RecordedDrop[])('$name', ({ kind, before, rows, target, tabIndex, docked, expected, expectedRows }) => {
    const decoded = decodeV1Tree(before)!;
    const initial: WorkspaceState = {
      version: 2, preset: 'base',
      layout: rows
        ? { mode: 'stack', rows: fitRows(decoded).map((row, index) => ({ ...row, px: rows[index] })) }
        : { mode: 'fit', root: decoded },
      ...('root' in target && !docked ? {
        panels: { x: { place: { at: 'float', box: { x: 0, y: 0, width: 400, height: 300 } } } },
      } : {}),
    };
    const root = initial.layout.mode === 'fit' ? initial.layout.root : fitFromStack(initial.layout.rows);
    const panelIds = [...new Set([...panelOrder(root), 'x'])];
    const ctx: Ctx = {
      spec: { primaryId: 'a', panelIds, initialPreset: 'base', presets: [{ id: 'base', layout: encodeV1Tree(root) }] },
      viewport: rows ? { visible: 900, fitBaseline: 900, oneRow: 900 } : null,
    };
    const native = kind !== 'panel-add' && kind !== 'new stack row';
    const active = kind === 'panel-add' ? applyCommand(initial, { type: 'activate', panelId: 'x' }, ctx) : initial;
    let next;
    if (kind === 'panel-add') {
      next = applyCommand(active, { type: 'move', panelId: 'x', target, added: true }, ctx);
    } else if (kind === 'new stack row') {
      next = applyCommand(active, { type: 'moveBelow', panelId: 'x' }, ctx);
    } else {
      next = applyCommand(active, { type: 'engineEdit', edit: { kind: 'drop', panels: ['x'], whole: false, target, tabIndex } }, ctx);
    }
    const layout = next.layout;
    expect(layout.mode).toBe(rows ? 'stack' : 'fit');
    if (layout.mode === 'stack') expect(layout.rows.map(row => row.px)).toEqual(expectedRows);
    const after = layout.mode === 'fit' ? layout.root : fitFromStack(layout.rows);
    assertDropTree(after, expected, native, expectedRows);
    if (native && initial.layout.mode === 'fit' && layout.mode === 'fit') {
      const unchanged = new Map<string, number[]>();
      function shape(node: FreeNode, visit: (key: string, sizes: number[]) => void): string {
        if (node.type === 'group') return JSON.stringify([...node.panels].sort());
        const key = JSON.stringify([node.dir, ...node.children.map(child => shape(child, visit))]);
        visit(key, node.sizes);
        return key;
      }
      shape(root, (key, sizes) => unchanged.set(key, sizes));
      shape(after, (key, sizes) => {
        if (unchanged.has(key)) expect(sizes).toBe(unchanged.get(key));
      });
    }
  });
});
