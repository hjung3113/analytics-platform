import type { ReactNode } from 'react';
import type { DockDropPosition } from './commands';
import type { DockNode, DockFloatingPanel } from './schema';

/** Internal workspace capability; BoardDock keeps floating disabled. Peek geometry is never persisted. */
export type DockFloating = {
  panels: readonly DockFloatingPanel[];
  peekId?: string;
  /** Minimum outer peek height, including its single tabbar; still capped by available space and 440px. */
  peekHeightFloor?: number;
  onChange: (panels: DockFloatingPanel[], tree: DockNode) => void;
  onDismissPeek: () => void;
};

export type DockPanel = {
  id: string;
  analysisSelectionSourceId?: string;
  /** Accessible name of the tab and the panel, already localised. */
  title: string;
  render: () => ReactNode;
  /** px, this panel's own minimum; falls back to `minPanelSize`. The engine enforces it; the platform separators' keyboard limits still use `minPanelSize`. */
  minWidth?: number;
  minHeight?: number;
};

/** A dragged tab over a place of the layout; `position` is one edge of the group (a split) or its middle (joins the group's tabs). */
export type DockDrop = {
  /** The dragged tab. */
  panelId: string;
  /** The tabs of the group under the pointer; empty over the layout's outer edge or when there is no group. */
  targetGroupPanelIds: readonly string[];
  position: DockDropPosition;
};

export type DockSeparatorInfo = { dir: 'row' | 'column'; before: string[]; after: string[] };

export type DockLayoutProps = {
  panels: readonly DockPanel[];
  /**
   * Whether a dragged tab may be dropped at a place. False draws no drop preview there and refuses the drop; the other places are
   * unaffected. Called while dragging, so it must be pure and cheap. Not called for a dragged whole group. Absent = every place accepts.
   */
  canDropAt?: (drop: DockDrop) => boolean;
  /** Normalised by the caller (`normalizeDockTree`). */
  layout: DockNode;
  /** Drag, sash drag, separator keys, tab drop and user tab activation. */
  onLayoutChange: (next: DockNode) => void;
  /** User activation only: pointer on a tab, Enter/Space/arrows on a tab, focus moving into a panel. Never for engine-originated changes. */
  onActivate?: (panelId: string) => void;
  maximizedPanelId?: string | null;
  onMaximizedChange?: (panelId: string | null) => void;
  /**
   * Delete/Backspace on a focused tab. The engine's own close stays blocked either way; this is the host's chance to give the key a
   * meaning (the board empties the pane). Receives the tab's panel id.
   */
  onPanelDelete?: (panelId: string) => void;
  /** Tab content; the default is the title. The tab itself (role, focus, drag) belongs to the engine. */
  renderTab?: (panelId: string, state: { active: boolean; groupFocused: boolean }) => ReactNode;
  /**
   * Header-right slot of every group (its active tab's area, e.g. the pane's chips and `⋯` menu), a sibling of the tab list. `stripWidth` is the
   * px width of the group's whole header strip, for a host that fits its content against the tabs. The element that opens the group's menu
   * carries `data-dock-group-menu`: Shift+F10, the ContextMenu key and a right-click on a tab activate that tab (through `onActivate`), then
   * open it with the keyboard, so its first item has focus (a `keydown` for Radix `DropdownMenuTrigger`, otherwise a `click`).
   *
   * Hooks on the content (plain attributes, CSS only): a tab element the host marks `data-dock-tab-compact` (background tabs only) collapses its parts marked
   * `data-dock-tab-shrinkable` (the action marked `data-dock-tab-action` shows on hover and focus only); `data-dock-wrap` moves the slot to its
   * own row under the tabs; `data-dock-selected` gives the whole strip the host's selection surface and bar.
   */
  renderGroupActions?: (group: { panels: string[]; active: string }, state: { stripWidth: number }) => ReactNode;
  /**
   * Header-left slot of every group: right after its last tab, outside the tab list (never inside a `role=tab`), e.g. an add button. The
   * group is the displayed one, as for `renderGroupActions`. Tab order of a group: its active tab, this slot, the header-right slot, the content.
   */
  renderGroupTabsEnd?: (group: { panels: string[]; active: string }) => ReactNode;
  /**
   * Opt-in (default off): a group with one tab whose panel holds a single Chart Frame draws one 36px head line (#3050, #3052). The Frame's tools join
   * the strip, the host's header-right slot stays beside them, and the host joins the Frame's maximize and `⋯` through `useDockChartMerge`.
   */
  mergeChartHead?: boolean;
  /**
   * The panel the host treats as current (the board's selected pane). The narrow display shows it, so what the user sees and what the host
   * works on stay the same panel; without it the narrow display follows the first group's active tab and the user's own tab choice.
   */
  currentPanelId?: string;
  /**
   * Spoken extras of a panel's tab, set on the engine's tab element (the engine owns it): `description` is its `aria-description`, `keyShortcuts`
   * its `aria-keyshortcuts` (the keys the tab answers to, e.g. `Delete Shift+F10`).
   */
  tabA11y?: (panelId: string) => { description?: string; keyShortcuts?: string } | undefined;
  separatorLabel: (info: DockSeparatorInfo) => string;
  /** px, for Home/End and clamps. Default `{ width: 240, height: 160 }`. */
  minPanelSize?: { width: number; height: number };
  /** Container px: below it every panel sits in ONE tab group (display only, nothing is reported or stored). */
  stackBelow?: number;
  /** Accessible name of the region. */
  label: string;
};

export const DEFAULT_MIN_PANEL_SIZE = { width: 240, height: 160 } as const;

/**
 * Internal (`DockLayoutBase`, never on public `DockLayoutProps`): one engine report for an accepted,
 * completed drag placement (tab drop, whole-group drop, or persistent float re-docked into the grid).
 */
export type DockPlacementEdit = {
  /** Panels moved by this drop (one tab or every tab of a dragged group). */
  panelIds: readonly string[];
  /** A panel in the target group dropped beside/into; absent for an outer-edge drop. */
  anchor?: string;
  /** The resulting dock tree after the accepted move. */
  layout: DockNode;
  /** True when a single tab was dragged; false for a whole-group drag (row swaps keep their heights). */
  singleTab: boolean;
  /** Present when a persistent float was re-docked into the grid: the remaining persistent floats. */
  floating?: DockFloatingPanel[];
};

/**
 * Internal (`DockLayoutBase`, never on the public `DockLayoutProps`): the layout's top-level rows keep their own px height. The layout is
 * `sum(heights)` tall (the caller scrolls), the platform separators own the boundaries between rows and below the last one, and a strip
 * under the last row takes a dropped tab. Absent = the layout fills its container and shares it by percent, as everywhere else.
 */
export type DockRows = {
  /** px of each top-level row, in layout order; the length is the number of rows of `layout`. */
  heights: readonly number[];
  /** px least height of each row. */
  minimums: readonly number[];
  /** px most a user resize may give a row (the visible area). */
  maximum: number;
  onHeightsChange: (heights: number[]) => void;
  /** A single tab dropped on the strip under the last row. Without it there is no strip. */
  onDropBelow?: (panelId: string) => void;
  dropBelowLabel?: string;
  /**
   * The engine's own drop (a tab on a group's edge or centre, or a drop that is a whole group, then `null`) is about to be reported as a new
   * layout. Called before that report, once per drop, with the dropped tab's id: the layout alone cannot say which panel moved. The caller
   * keeps the id until the next layout report and uses it once.
   */
  onPanelDrop?: (panelId: string | null) => void;
  /** px: while a panel is maximized the box is this tall instead of `sum(heights)` + gaps (the visible height under the toolbar); rows keep their px. */
  maximizedHeight?: number;
};
