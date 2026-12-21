import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import type { Ctx, WorkspaceState } from '../types';

it('credits the recorded tab destination when the marked group leaves (seed 31213)', () => {
  const panelIds = ['trend', 'p2', 'p1', 'p3'];
  const ctx: Ctx = {
    spec: { panelIds, primaryId: 'trend', initialPreset: 'base', presets: [] },
    viewport: null,
  };
  const initial: WorkspaceState = {
    version: 2,
    preset: 'base',
    layout: {
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        sizes: [355372, 280992, 90909, 272727],
        children: panelIds.map(id => ({ type: 'group', panels: [id], active: id })),
      },
    },
  };
  const split = applyCommand(initial, { type: 'move', panelId: 'p1', target: { panelId: 'p3', position: 'left' } }, ctx);
  const tabbed = applyCommand(split, { type: 'move', panelId: 'p1', target: { panelId: 'p2', position: 'center' } }, ctx);
  const moved = applyCommand(tabbed, { type: 'move', panelId: 'p2', target: { panelId: 'trend', position: 'bottom' } }, ctx);
  const departed = applyCommand(moved, { type: 'stage' }, { ...ctx, spec: { ...ctx.spec, panelIds: ['trend', 'p3'] } });

  expect(departed.layout).toMatchObject({ mode: 'fit', root: { sizes: [636364, 136363] } });
  expect(tabbed.memory?.receivers?.p1).toEqual(['p2']);
});
