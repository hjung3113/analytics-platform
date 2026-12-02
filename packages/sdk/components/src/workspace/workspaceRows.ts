/**
 * Pure row model of a workspace in stack mode (#686): the top level of the layout is a column of rows, each with its own px height. Px is the
 * single source; the layout's top-level shares are only a projection of it (`withRowShares`). No React, no DOM: the caller measures and passes
 * px in.
 */
import { moveToNewRow, panelOrder } from '../dock/commands';
import { DOCK_STRIP_HEIGHT, minAlong, topLevelRows, type PanelMinimums } from '../dock/displayModel';
import { DEFAULT_MIN_PANEL_SIZE } from '../dock/dockTypes';
import { dockTheme } from '../dock/dockPresentation';
import type { DockNode } from '../dock/schema';

export { topLevelRows };

/** px: no row is ever lower than this, whatever its panels declare. */
export const ROW_MIN_HEIGHT = 200;
/** px height of a row the user creates (`아래 새 줄로 옮기기`, a tab dropped under the last row). */
export const NEW_ROW_HEIGHT = 360;

/** The least height a row keeps, in px. */
export type RowMinimum = (row: DockNode) => number;

/** A taller stored value is corrupt. The storage limit takes precedence over the declared minimum and effective viewport cap. */
export const MAX_STORED_ROW_PX = 20000;

/** Nested columns add up and a split row takes its tallest part, including one strip per group. */
export const rowMinimumOf = (panels: PanelMinimums): RowMinimum => row =>
  Math.min(MAX_STORED_ROW_PX, Math.max(ROW_MIN_HEIGHT, minAlong(row, 'column', DEFAULT_MIN_PANEL_SIZE, panels, DOCK_STRIP_HEIGHT)));

/**
 * Scale the bodies inside an oversized row together. Dockview constrains whole tracks before subtracting its share of the gap.
 * Bound each declaration before summing so a declaration larger than the storage limit cannot dominate the other panels' minimums.
 */
export function stackPanelMinimums(layout: DockNode, panels: PanelMinimums, minimum: RowMinimum): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  const gap = dockTheme(true).gap;
  for (const row of topLevelRows(layout)) {
    if (minimum(row) < MAX_STORED_ROW_PX) continue;
    const bounded = new Map(panelOrder(row).map(id => [id,
      Math.min(panels.get(id)?.minHeight ?? DEFAULT_MIN_PANEL_SIZE.height, MAX_STORED_ROW_PX - DOCK_STRIP_HEIGHT),
    ]));
    const requirement = (node: DockNode, scale: number, inset: number, output?: Map<string, number>): number => {
      if (node.type === 'group') {
        return Math.max(...node.panels.map(id => {
          const track = Math.ceil(bounded.get(id)! * scale + DOCK_STRIP_HEIGHT + inset);
          output?.set(id, track);
          return track;
        }));
      }
      if (node.dir === 'row') return Math.max(...node.children.map(child => requirement(child, scale, inset, output)));
      // Pass the parent inset and this split's gap to the child tracks so both are included in the native branch minimum.
      const count = node.children.length;
      const childInset = (inset + gap * (count - 1)) / count;
      return sum(node.children.map(child => requirement(child, scale, childInset, output)));
    };
    // A horizontal branch can change which child is tallest as the bodies shrink and the strips stay fixed.
    let scale = 1;
    if (requirement(row, scale, 0) > MAX_STORED_ROW_PX) {
      let lower = 0;
      let upper = scale;
      while (upper - lower > Number.EPSILON) {
        const middle = (lower + upper) / 2;
        if (requirement(row, middle, 0) <= MAX_STORED_ROW_PX) lower = middle;
        else upper = middle;
      }
      scale = lower;
    }
    requirement(row, scale, 0, result);
  }
  return result;
}

/** Within `[minimum, maximum]`; a minimum above the maximum wins (a row never gets less than it needs, even when that is more than one screen). */
export const clampRow = (px: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(px, maximum));

export type AllocatedRowHeight = { px: number; minimum: number; maximum: number };

/** Round within the effective whole-pixel interval. The minimum wins over the viewport cap if the interval is empty. */
export function commitRowPx({ px, minimum = 0, maximum = Infinity }: { px: number; minimum?: number; maximum?: number }): number {
  return Math.min(MAX_STORED_ROW_PX, clampRow(Math.round(px), Math.ceil(minimum), Math.floor(maximum)));
}

export function isStoredRowPx(value: unknown): value is number {
  return validPreferred(value) && value <= MAX_STORED_ROW_PX;
}

/** The v1 pending, kept and shared height fields all require positive whole px. */
export function readRowPx(value: unknown): number | undefined {
  if (!isStoredRowPx(value)) return undefined;
  const px = commitRowPx({ px: value });
  return px > 0 ? px : undefined;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** The px a row asks for, or undefined when no panel in it declares a `preferredHeight` (the row then follows the share formula). */
export type PreferredHeight = (row: DockNode) => number | undefined;

export const validPreferred = (px: unknown): px is number => typeof px === 'number' && Number.isFinite(px) && px > 0;

/**
 * Preferred px of a row from the panels' declared body heights: a group is its tallest declared body plus the strip (never under its own minimum), a
 * row branch takes its tallest child, a column branch adds its children and the engine gaps. Undeclared parts contribute their minimum.
 */
export const rowPreferredOf = (declared: ReadonlyMap<string, number>, panels: PanelMinimums, gap = dockTheme(true).gap): PreferredHeight => row => {
  const has = (node: DockNode): boolean => (node.type === 'group' ? node.panels.some(id => declared.has(id)) : node.children.some(has));
  if (!has(row)) return undefined;
  const px = (node: DockNode): number => {
    if (node.type === 'group') {
      const asked = node.panels.flatMap(id => (declared.has(id) ? [declared.get(id)! + DOCK_STRIP_HEIGHT] : []));
      return Math.max(minAlong(node, 'column', DEFAULT_MIN_PANEL_SIZE, panels, DOCK_STRIP_HEIGHT), ...asked);
    }
    const parts = node.children.map(px);
    return node.dir === 'column' ? sum(parts) + gap * Math.max(0, parts.length - 1) : Math.max(...parts);
  };
  return px(row);
};

/** What `enterRows` also needs: the one-row height and the preferred heights. */
export type EnterEnv = { oneRow: number; preferred?: PreferredHeight };

export function isFillRow(rows: readonly DockNode[], preferred?: PreferredHeight): boolean {
  return rows.length === 1 && preferred?.(rows[0]!) === undefined;
}

/**
 * Entering stack mode: a row whose panels declare a preferred height gets it; one row with nothing declared gets `env.oneRow`; each other row gets `round(share × max(baseline, rows × 360))` px, within its bounds. `baseline` is the height fit mode gives
 * the layout (measured by the caller the same way in both modes).
 */
export function enterRows(layout: DockNode, baseline: number, minimum: RowMinimum, maximum: number, env?: EnterEnv): number[] {
  const rows = topLevelRows(layout);
  // One row with nothing declared: it fills what the page shows (no page scrollbar on first load), whatever the 360 floor would say.
  if (env && isFillRow(rows, env.preferred)) return [clampRow(env.oneRow, minimum(rows[0]!), maximum)];
  const shares = layout.type === 'branch' && layout.dir === 'column' ? layout.sizes : [100];
  const total = Math.max(baseline, rows.length * NEW_ROW_HEIGHT);
  return rows.map((row, index) => clampRow(env?.preferred?.(row) ?? Math.round((shares[index]! / 100) * total), minimum(row), maximum));
}

/**
 * A structural change (drop, move, hide, show, move below) from `prevLayout` to `nextLayout`. Rows are matched by provenance, not by position:
 * the rows that survive (same panels first, then the largest overlap, the earlier row on a tie) keep their px (raised to their minimum, never
 * lowered) before anything is allocated; a row without a predecessor is new and gets its preferred height (`preferred`) when its panels declare one, else 360, within its bounds; a row that no longer exists is
 * dropped. `created` is the panel an edit moved into a row of its own (`아래 새 줄로 옮기기`, a drop on the strip, a split above or below): that row
 * is always new, even when its panels equal an old row's, so the net change is the new row less the row the panel left. A drag the layout alone
 * cannot explain (rows swapped by a drop at the top or bottom) has no `created`: a row that keeps its panels keeps its px wherever it went.
 */
export function reconcileRows(prevLayout: DockNode, prevRows: readonly number[], nextLayout: DockNode, minimum: RowMinimum, maximum: number, created?: string, preferred?: PreferredHeight): number[] {
  const next = topLevelRows(nextLayout);
  return matchRowHeights(prevLayout, prevRows, next, created).map((px, index) => {
    const row = next[index]!;
    return px === undefined ? clampRow(preferred?.(row) ?? NEW_ROW_HEIGHT, minimum(row), maximum) : Math.max(minimum(row), px);
  });
}

/** Lineage only. A row with no matching predecessor has no retained px. */
export function matchRowHeights(prevLayout: DockNode, prevRows: readonly number[], next: readonly DockNode[], created?: string): (number | undefined)[] {
  const before = topLevelRows(prevLayout).map(panelOrder);
  const after = next.map(panelOrder);
  const heights: (number | undefined)[] = next.map(() => undefined);
  const taken = new Set<number>();
  const isCreated = (ids: readonly string[]) => created !== undefined && ids.length === 1 && ids[0] === created;
  const give = (at: number, index: number) => { heights[at] = prevRows[index]!; taken.add(index); };
  const shared = (old: readonly string[], ids: readonly string[]) => old.filter(id => ids.includes(id)).length;
  // Same panels first: an unchanged row never loses its px to a row that only overlaps it.
  after.forEach((ids, at) => {
    if (isCreated(ids)) return;
    const index = before.findIndex((old, candidate) => !taken.has(candidate) && prevRows[candidate] !== undefined && old.length === ids.length && shared(old, ids) === ids.length);
    if (index >= 0) give(at, index);
  });
  // Then the remaining survivors, the largest overlap first.
  const candidates = after.flatMap((ids, at) => (heights[at] !== undefined || isCreated(ids) ? [] : before.map((old, index) => ({ at, index, overlap: shared(old, ids) }))))
    .filter(candidate => candidate.overlap > 0 && !taken.has(candidate.index) && prevRows[candidate.index] !== undefined)
    .sort((x, y) => y.overlap - x.overlap || x.at - y.at || x.index - y.index);
  for (const { at, index } of candidates) if (heights[at] === undefined && !taken.has(index)) give(at, index);
  return heights;
}

/** The same layout with its top-level shares set to the rows' px proportions (a layout that is not a column of `rows.length` rows is returned as it is). */
export function withRowShares(layout: DockNode, rows: readonly number[]): DockNode {
  if (layout.type !== 'branch' || layout.dir !== 'column' || rows.length !== layout.children.length) return layout;
  const total = sum(rows);
  const sizes = rows.map(px => Math.round((px / total) * 1e6) / 1e4);
  sizes[sizes.length - 1] = Math.round((100 - sum(sizes.slice(0, -1))) * 1e4) / 1e4;
  return { ...layout, sizes };
}

/** Whether `아래 새 줄로 옮기기` would change anything: false for a panel that already is alone in the last row. */
export function canMoveBelow(layout: DockNode, panelId: string): boolean {
  try { return JSON.stringify(moveToNewRow(layout, panelId)) !== JSON.stringify(layout); } catch { return false; }
}

export { moveToNewRow };
