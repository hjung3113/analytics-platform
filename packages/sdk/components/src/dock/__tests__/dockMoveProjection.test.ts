// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { applyWorkspaceCommands } from '../../workspace/state/scope';
import { projectFitDrop } from '../../workspace/fitDrop';
import type { Ctx, WorkspaceState } from '../../workspace/state/types';
import drops from '../../workspace/state/__tests__/main-drop.fixtures.json';
import type { DockEdit } from '../dockTypes';
import { DOCK_GAP, drawDock } from '../layoutGeometry';
import { drawEngineLayout } from '../engineModel';
import { decodeV1Tree, encodeV1Tree } from '../percent';
import { panelOrder } from '../engine/tree';
import { drawnBounds } from './drawnBounds';

const fitMoves = drops.filter(fixture => fixture.kind !== 'panel-add' && fixture.kind !== 'new stack row'
  && !('rows' in fixture) && (!('root' in fixture.target) || ('docked' in fixture && fixture.docked)));

it.each(fitMoves)('T1 projects the engine boxes for $name', ({ before, target, tabIndex }) => {
  const root = decodeV1Tree(before)!;
  const previous = { state: { version: 2, preset: 'base', layout: { mode: 'fit', root } } satisfies WorkspaceState, caps: null };
  const panelIds = panelOrder(root);
  const ctx: Ctx = { spec: { primaryId: 'a', panelIds, initialPreset: 'base',
    presets: [{ id: 'base', layout: encodeV1Tree(root) }] }, viewport: null };
  const edit = { kind: 'drop', panels: ['x'], whole: false, target, tabIndex } as Extract<DockEdit, { kind: 'drop' }>;
  const preview = projectFitDrop(previous, ctx, edit)!;
  const committed = applyWorkspaceCommands(previous, [{ type: 'engineEdit', edit }], ctx).state.layout;
  const panels = panelIds.map(id => ({ id, title: id, minWidth: id === 'x' ? 290 : undefined }));
  const minimum = { width: 240, height: 160 };
  const bounds = { width: 1125.5, height: 675.25 };
  const projected = drawEngineLayout(preview, panels, minimum, bounds, DOCK_GAP).groups;
  const drawing = drawDock(committed, new Map(panels.map(panel => [panel.id, { ...panel, render: () => null }])), minimum, null, []);
  const actual = drawing.groups.map(({ group, box }) => {
    const frame = document.createElement('div');
    for (const [key, value] of Object.entries(box)) frame.style.setProperty(`--dock-group-${key}`, String(value));
    return { panels: group.panels, active: group.active, ...drawnBounds(frame, bounds.width, bounds.height) };
  });
  expect(projected.map(({ group, box }) => ({ panels: group.panels, active: group.active, ...box }))).toEqual(actual);
});
