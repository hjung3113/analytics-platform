import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { WorkspaceSpec } from '../types';
import { DEFAULT_MIN_PANEL_SIZE } from '../../../dock/dockTypes';
import { engineGroupLimits, toEngineLayout } from '../../../dock/engineModel';
import { drawPx } from '../../../dock/engine/draw';
import type { FreeNode } from '../../../dock/engine/tree';

const group = (panels: string[]) => ({ type: 'group' as const, panels, active: panels[0]! });
const stored = {
  version: 2, preset: 'step',
  layout: { mode: 'fit', root: {
    type: 'branch', dir: 'row', sizes: [230_000, 350_000, 420_000], children: [
      group(['tree']),
      group(['previous']),
      { type: 'branch', dir: 'column', sizes: [610_000, 390_000], children: [group(['current', 'table']), group(['default-trend'])] },
    ],
  } },
};
const panelIds = ['tree', 'previous', 'current', 'table', 'default-trend'];
const spec: WorkspaceSpec = {
  panelIds, primaryId: 'current', initialPreset: 'step', presets: [{ id: 'step', layout: group(panelIds) }],
  below: ['default-trend'],
};
const ctx = { spec, viewport: null };
const panels = panelIds.map(id => ({ id, title: id }));
const limits = () => engineGroupLimits(DEFAULT_MIN_PANEL_SIZE);
const gap = 6;

function descendantWeights(node: FreeNode): unknown[] {
  return node.type === 'group' ? [] : [node.sizes, ...node.children.flatMap(descendantWeights)];
}

it.each([
  { viewport: '1440×900', width: 1116, height: 748, before: [257, 391, 468], nested: [456, 292] },
  { viewport: '1920×1080', width: 1596, height: 928, before: [367, 559, 670], nested: [566, 362] },
])('redraws the +120px outer sash at $viewport without changing off-path weights', ({ width, height, before, nested }) => {
  const initial = readWorkspace(stored, spec, ctx);
  const box = { width, height };
  const serialize = (layout: typeof initial.layout) => toEngineLayout(layout, panels, DEFAULT_MIN_PANEL_SIZE, box, [], gap).grid.root;
  const beforeEngine = serialize(initial.layout);
  expect(beforeEngine.data.map(track => track.size)).toEqual(before);
  const drawing = drawPx(initial.layout, box, limits, gap);
  const changed = applyCommand(initial, {
    type: 'engineEdit', edit: {
      kind: 'resize', path: { row: 0, path: [] }, index: 0,
      px: [before[0]! + 120, before[1]! - 120, before[2]!],
      limits: drawing.splits[0]!.limits,
    },
  }, ctx);
  if (initial.layout.mode !== 'fit' || initial.layout.root.type !== 'branch'
    || changed.layout.mode !== 'fit' || changed.layout.root.type !== 'branch') throw new Error('Expected the fit split');

  const offPath = (root: typeof initial.layout.root) => JSON.stringify(root.children.flatMap(descendantWeights));
  expect(offPath(changed.layout.root)).toBe(offPath(initial.layout.root));
  expect(offPath(changed.layout.root)).toBe('[[610000,390000]]');

  const afterEngine = serialize(changed.layout);
  expect(afterEngine.data.map(track => track.size)).toEqual([before[0]! + 120, before[1]! - 120, before[2]!]);
  const untouched = afterEngine.data[2];
  expect(untouched).toEqual(beforeEngine.data[2]);
  expect(untouched?.type === 'branch' && untouched.data.map(track => track.size)).toEqual(nested);

  const after = drawPx(changed.layout, box, limits, gap);
  expect(after.groups.slice(2)).toEqual(drawing.groups.slice(2));
  // Dockview distributes the fractional part of the measured height into the trailing track.
  const fractional = drawPx(changed.layout, { width, height: height + 0.203125 }, limits, gap);
  expect(fractional.groups.slice(2).map(({ box }) => box.height)).toEqual([
    nested[0]! - 3, nested[1]! - 3 + 0.203125,
  ]);
});
