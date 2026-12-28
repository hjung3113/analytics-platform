import fc from 'fast-check';
import { expect, it } from 'vitest';
import type { FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { initializedWorkspace, readWorkspace } from '../read';
import type { Ctx, Layout, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const branch = <Direction extends 'row' | 'column'>(dir: Direction, sizes: number[], ...children: FreeNode[]) =>
  ({ type: 'branch' as const, dir, sizes, children });
const box = { x: 8, y: 10, width: 240, height: 180 };

function checkpoint(mode: Layout['mode'], weight: number, height: number) {
  const row = branch('row', [60, 40], group('p'),
    branch('column', [30, 70], group('d'), branch('row', [weight, 100], group('a'), group('b'))));
  const ctx: Ctx = {
    spec: {
      panelIds: ['p', 'a', 'b', 'c', 'edge', 'float'], primaryId: 'p', initialPreset: 'base', initialMode: mode,
      presets: [{ id: 'base', layout: group('p') }],
      sharedRows: [{ id: 'bottom', panels: ['c'] }], preferredHeights: new Map([['p', height]]),
    },
    viewport: null,
  };
  const start: WorkspaceState = {
    version: 2, preset: 'base',
    layout: mode === 'fit' ? { mode, root: branch('column', [73, 27], row, group('c')) }
      : { mode, rows: [{ node: row, px: height }, { node: group('c'), px: 360 }] },
    memory: { marked: ['d'] },
    panels: {
      edge: { place: { at: 'edge', edge: 'left', order: 0, open: 'closed' }, edge: 'left', home: 'edge' },
      float: { place: { at: 'float', box }, home: 'free' },
    },
    sharedRows: { bottom: { share: { w: 1, of: 3 }, height: 360, widths: { c: 10 } } },
    shell: { edges: { left: { px: 300 } }, align: { top: 'right' } },
    preferredSeen: { p: height },
  };
  const away = applyCommand(start, { type: 'stage' }, ctx);
  expect(away.memory?.departures?.[0]?.slot).toHaveProperty('flatten');
  expect(away.memory?.departures?.[0]?.slot).toHaveProperty('collapsed');
  return { ctx, stored: { ...away, maximized: { panelId: 'p', restore: { openEdges: [] } } } };
}

type ObjectPath = readonly (string | number)[];

function edit(stored: WorkspaceState, path: ObjectPath, change: (parent: Record<string | number, unknown>, field: string | number) => void) {
  const copy = structuredClone(stored);
  const parent = path.slice(0, -1).reduce<unknown>((node, key) => (node as Record<string | number, unknown>)[key], copy);
  change(parent as Record<string | number, unknown>, path.at(-1)!);
  return copy;
}

it('P-hostile reads a malformed subtree as absent or falls back for required state', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 100 }), fc.integer({ min: 360, max: 500 }), (weight, height) => {
    const hostile = [null, 0, 'invalid', [false], {}, true];
    for (const mode of ['fit', 'stack'] as const) {
      const { ctx, stored } = checkpoint(mode, weight, height);
      const read = (input: unknown) => readWorkspace(input, ctx.spec, ctx);
      expect(read(stored)).toBe(stored);
      const slot = ['memory', 'departures', 0, 'slot'] as const;
      const optional: ObjectPath[] = [
        ['maximized'], ['shell', 'align', 'top'],
        ['panels', 'float', 'place', 'box'], ['panels', 'edge', 'home'], ['panels', 'edge', 'edge'],
        ['sharedRows', 'bottom', 'share'], ['sharedRows', 'bottom', 'height'], ['sharedRows', 'bottom', 'widths', 'c'],
        ['preferredSeen', 'p'], [...slot, 'flatten'], [...slot, 'collapsed'], ['memory', 'departures'],
      ];
      for (const path of optional) {
        const missing = read(edit(stored, path, (parent, field) => { delete parent[field]; }));
        for (const value of hostile) {
          expect(read(edit(stored, path, (parent, field) => { parent[field] = value; })),
            `${mode} ${path.join('.')} = ${JSON.stringify(value)}`).toEqual(missing);
        }
      }
      const required: ObjectPath[] = [
        ['version'], ['layout'],
      ];
      const initial = initializedWorkspace(ctx);
      for (const path of required) {
        for (const value of hostile) {
          expect(read(edit(stored, path, (parent, field) => { parent[field] = value; })),
            `${mode} ${path.join('.')} = ${JSON.stringify(value)}`).toEqual(initial);
        }
      }
      const field = mode === 'fit' ? 'root' : 'rows';
      const declaredRoot = group('p');
      const layout = mode === 'fit' ? { mode, root: declaredRoot } : { mode, rows: [{ node: declaredRoot }] };
      const repaired = read({ ...stored, layout });
      for (const value of hostile) {
        expect(read(edit(stored, ['layout', field], (parent, key) => { parent[key] = value; })),
          `${mode} layout.${field} = ${JSON.stringify(value)}`).toEqual(repaired);
      }
    }
  }), { seed: 3548, numRuns: 100 });
  // 100 fixed-seed runs take about 1 s alone; shared CI runners have exceeded the 5 s default.
}, 30_000);
