import { panelOrder, type Layout } from '../../dock/engine/tree';
import type { PanelIntent, WorkspaceState } from './types';

export function layoutPanelOrder(layout: Layout): string[] {
  return layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
}

export function intentOf(state: WorkspaceState, id: string): PanelIntent | undefined {
  return state.panels && Object.hasOwn(state.panels, id) ? state.panels[id] : undefined;
}
