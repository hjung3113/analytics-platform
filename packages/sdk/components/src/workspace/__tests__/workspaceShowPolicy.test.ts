import { expect, it } from 'vitest';
import { panelOrder } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { topLevelRows } from '../workspaceRows';
import { collapsePanel, showPanel, type WorkspaceState } from '../workspaceState';

const group = (id: string): DockNode => ({ type: 'group', panels: [id], active: id });
// The preset names the declared bottom panel beside the primary, so it has no full-width preset row to be pinned into.
const preset = { id: 'base', layout: { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [group('trend'), group('bottom')] } };
const collapsed: WorkspaceState = collapsePanel({ v: 1, preset: 'base', hidden: [], layout: preset.layout }, 'bottom', 'trend', 'left');

it.each([
  ['allow', [['trend'], ['bottom']]],
  ['pin', [['trend', 'bottom']]],
] as const)('%s decides whether a declared bottom panel falls back to a new last row', (policy, rows) => {
  const shown = showPanel(collapsed, 'bottom', 'trend', preset, ['bottom'], [], policy);
  expect(topLevelRows(shown.layout).map(panelOrder)).toEqual(rows);
});
