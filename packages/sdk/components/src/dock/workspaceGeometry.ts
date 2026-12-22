import { DOCK_STRIP_HEIGHT, minAlong, type PanelMinimums } from './displayModel';
import { DEFAULT_MIN_PANEL_SIZE } from './dockTypes';
import { locate, type FreeNode, type Layout } from './engine/tree';

export const WORKSPACE_ID = /^[a-z][a-z0-9._-]{0,63}$/;
export const WORKSPACE_PANEL_ID = /^[a-z][a-z0-9._-]{0,1023}$/;
export const ROW_MIN_HEIGHT = 200;
export const NEW_ROW_HEIGHT = 360;

export function dockRoot(layout: Layout): FreeNode {
  if (layout.mode === 'fit') return layout.root;
  const [first] = layout.rows;
  if (layout.rows.length === 1 && first) return first.node;
  return { type: 'branch', dir: 'column', sizes: layout.rows.map(row => row.px ?? NEW_ROW_HEIGHT), children: layout.rows.map(row => row.node) };
}

export function canMoveBelow(root: FreeNode, id: string): boolean {
  const last = root.type === 'branch' && root.dir === 'column' ? root.children.at(-1) : root;
  return Boolean(locate(root, id)) && !(last?.type === 'group' && last.panels.length === 1 && last.panels[0] === id);
}

/** The least height a row keeps, in px. */
export type RowMinimum = (row: FreeNode) => number;

/** `max(200, the row's own minimum along the column axis)`: the recursive rule of the separators (nested columns add up, a split row takes its tallest part) plus one strip per group. */
export const rowMinimumOf = (panels: PanelMinimums): RowMinimum => row => Math.max(ROW_MIN_HEIGHT, minAlong(row, 'column', DEFAULT_MIN_PANEL_SIZE, panels, DOCK_STRIP_HEIGHT));

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** The px a row asks for, or undefined when no panel in it declares a `preferredHeight` (the row then follows the share formula). */
export type PreferredHeight = (row: FreeNode) => number | undefined;

export const validPreferred = (px: unknown): px is number => typeof px === 'number' && Number.isFinite(px) && px > 0;

/**
 * Preferred px of a row from the panels' declared body heights: a group is its tallest declared body plus the strip (never under its own minimum), a
 * row branch takes its tallest child, a column branch adds its children and the engine gaps. Undeclared parts contribute their minimum.
 */
export const rowPreferredOf = (declared: ReadonlyMap<string, number>, panels: PanelMinimums, gap: number): PreferredHeight => row => {
  const has = (node: FreeNode): boolean => (node.type === 'group' ? node.panels.some(id => declared.has(id)) : node.children.some(has));
  if (!has(row)) return undefined;
  const px = (node: FreeNode): number => {
    if (node.type === 'group') {
      const asked = node.panels.flatMap(id => {
        const height = declared.get(id);
        return height === undefined ? [] : [height + DOCK_STRIP_HEIGHT];
      });
      return Math.max(minAlong(node, 'column', DEFAULT_MIN_PANEL_SIZE, panels, DOCK_STRIP_HEIGHT), ...asked);
    }
    const parts = node.children.map(px);
    return node.dir === 'column' ? sum(parts) + gap * Math.max(0, parts.length - 1) : Math.max(...parts);
  };
  return px(row);
};

// CI time measurement only (#4493); never merged.
