// @vitest-environment jsdom
import { afterAll, afterEach, expect, it } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { applyWorkspaceCommands } from '../../workspace/state/scope';
import { projectFitDrop } from '../../workspace/fitDrop';
import type { Ctx, WorkspaceState } from '../../workspace/state/types';
import drops from '../../workspace/state/__tests__/main-drop.fixtures.json';
import type { DockEdit } from '../dockTypes';
import { dockGeometry, measureDock } from '../layoutGeometry';
import { decodeV1Tree, encodeV1Tree } from '../percent';
import { panelOrder } from '../engine/tree';
import { drawnBounds } from './drawnBounds';
import { installResizeObserver, mountDock } from './harness';

const observer = installResizeObserver();
afterEach(cleanup);
afterAll(observer.restore);

const fitMoves = drops.filter(fixture => fixture.kind !== 'panel-add' && fixture.kind !== 'new stack row'
  && !('rows' in fixture) && (!('root' in fixture.target) || ('docked' in fixture && fixture.docked)));

it.each(fitMoves)('T1 projects the engine boxes for $name', async ({ before, target, tabIndex }) => {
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
  const projected = measureDock(dockGeometry(preview, new Map(panels.map(panel => [panel.id, { ...panel, render: () => null }])), minimum), bounds).groups;
  if (committed.mode !== 'fit') throw new Error('Expected a fitted layout');
  const { container } = mountDock({ layout: encodeV1Tree(committed.root), ids: panelIds,
    props: { minPanelSize: minimum, panels: panels.map(panel => ({ ...panel, render: () => null })) } });
  await screen.findAllByRole('tab');
  const actual = [...container.querySelectorAll<HTMLElement>('[data-dock-group]')];
  expect(actual).toHaveLength(projected.length);
  projected.forEach(({ group, box }, index) => {
    const frame = actual[index]!;
    expect([...frame.querySelectorAll<HTMLElement>('[role=tab]')].map(tab => tab.dataset.tabPanelId)).toEqual(group.panels);
    expect(frame.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.dataset.tabPanelId).toBe(group.active);
    expect(drawnBounds(frame, bounds.width, bounds.height)).toEqual({
      x: expect.closeTo(box.x), y: expect.closeTo(box.y), width: expect.closeTo(box.width), height: expect.closeTo(box.height),
    });
  });
});
