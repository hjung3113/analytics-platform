import { UNIT } from './engine/shares';
import type { Edge } from './engine/tree';
export { groups as dockGroups } from './engine/tree';

export const roundDockInput = (value: number): number => Math.round(value);
export const percentToUnits = (value: number): number => roundDockInput(value * UNIT);

/** O-3 gives every positive input share at least one weight unit. */
export const weightFromPercent = (value: number): number => Math.max(1, percentToUnits(value));

export function readDockShare(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100
    ? weightFromPercent(value) : undefined;
}

/** Workspace-only local preference. Coordinates and dimensions are container-relative px. */
export type DockFloatingPanel = { panelId: string; x: number; y: number; width: number; height: number };
export type PanelEdge = Edge;
/** Every edge a panel collapses to, in the order the menus list them. */
export const PANEL_EDGES = ['left', 'top', 'right', 'bottom'] as const satisfies readonly PanelEdge[];
/** Left and right are icon rails; top and bottom are rows of chips. */
export const isRail = (edge: PanelEdge): edge is 'left' | 'right' => edge === 'left' || edge === 'right';

/** Clamp on display/load, never to the screen or the browser window. */
export function clampFloatingPanel(panel: DockFloatingPanel, area: { width: number; height: number }): DockFloatingPanel {
  const width = Math.min(panel.width, Math.max(1, area.width));
  const height = Math.min(panel.height, Math.max(1, area.height));
  return { ...panel, width, height, x: Math.max(0, Math.min(panel.x, area.width - width)), y: Math.max(0, Math.min(panel.y, area.height - height)) };
}

/** Released percent tree for the board and workspace preset declarations. */
export type DockNode =
  | { type: 'group'; panels: string[]; active: string }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: DockNode[] };
