import { expect, it } from 'vitest';
import { panelOrder } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { layoutRows } from '../rows';
import type { Ctx } from '../types';

const ctx: Ctx = {
  viewport: null,
  spec: {
    primaryId: 'trend', panelIds: ['trend', 'bottom'], below: ['bottom'], initialMode: 'fit', initialPreset: 'base',
    presets: [{
      id: 'base',
      layout: { type: 'branch', dir: 'row', sizes: [50, 50], children: ['trend', 'bottom'].map(id => ({ type: 'group', panels: [id], active: id })) },
    }],
  },
};

it.each([
  { type: 'show', rows: [['trend'], ['bottom']] },
  { type: 'pinOpen', rows: [['trend', 'bottom']] },
] as const)('$type decides whether a declared bottom panel falls back to a new last row', ({ type, rows }) => {
  const state = readWorkspace(null, ctx.spec, ctx);
  const collapsed = applyCommand(state, { type: 'collapse', panelId: 'bottom', edge: 'left' }, ctx);
  const shown = applyCommand(collapsed, { type, panelId: 'bottom' }, ctx);
  expect(layoutRows(shown.layout).map(({ node }) => panelOrder(node))).toEqual(rows);
});
