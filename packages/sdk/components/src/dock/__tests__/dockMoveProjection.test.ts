// @vitest-environment jsdom
import { createDockview } from 'dockview-react';
import { afterAll, expect, it } from 'vitest';
import { applyWorkspaceCommands } from '../../workspace/state/scope';
import { projectFitDrop } from '../../workspace/fitDrop';
import type { Ctx, WorkspaceState } from '../../workspace/state/types';
import drops from '../../workspace/state/__tests__/main-drop.fixtures.json';
import type { DockEdit } from '../dockTypes';
import { dockTheme } from '../dockPresentation';
import { drawEngineLayout, toEngineLayout } from '../engineModel';
import { decodeV1Tree, encodeV1Tree } from '../percent';
import { panelOrder } from '../engine/tree';
import { installResizeObserver } from './harness';

const observer = installResizeObserver();
afterAll(() => observer.restore());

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
  const host = document.body.appendChild(document.createElement('div'));
  const api = createDockview(host, { disableAutoResizing: true, theme: dockTheme, defaultRenderer: 'always',
    createComponent: () => ({ element: document.createElement('div'), init() {} }) });
  try {
    api.layout(bounds.width, bounds.height);
    api.fromJSON(toEngineLayout(committed, panels, minimum, bounds, [], dockTheme.gap) as ReturnType<typeof api.toJSON>);
    api.layout(bounds.width, bounds.height);
    const projected = drawEngineLayout(preview, panels, minimum, bounds, dockTheme.gap).groups;
    expect(projected.map(({ group, box }) => ({ panels: group.panels, active: group.active, width: box.width, height: box.height })))
      .toEqual(api.groups.map(group => ({ panels: group.panels.map(panel => panel.id), active: group.activePanel?.id,
        width: group.api.width, height: group.api.height })));
  } finally {
    api.dispose();
    host.remove();
  }
});
