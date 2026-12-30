import type { ReactNode } from 'react';
import type { DockDropPosition } from './percent';
import type { Target } from './engine/edit';
import type { Limits } from './engine/draw';
import type { StoredPx } from './engine/rowLimit';
import type { FreeNode, LayoutAddress } from './engine/tree';
import type { DockNode, DockFloatingPanel, PanelEdge } from './schema';

export type DockEdit =
  | { kind: 'drop'; panels: string[]; whole: boolean; target: Target; tabIndex?: number }
  | { kind: 'resize'; path: LayoutAddress; px: number[]; index: number; limits: Limits[] }
  | { kind: 'resizeBoundary'; path: LayoutAddress; index: number; delta: number; minimums: [number, number] }
  | { kind: 'resizeRow'; index: number; heights: StoredPx[] }
  | { kind: 'activate'; panelId: string; user?: true }
  | { kind: 'float'; panel: DockFloatingPanel }
  | { kind: 'structure'; root: FreeNode };

/** Internal workspace capability; BoardDock keeps floating disabled. Peek geometry is never persisted. */
export type DockFloating = {
  panels: readonly DockFloatingPanel[];
  peekId?: string;
  /** The edge the peek opened from: `right` holds it to the right end of the dock, `bottom` to the bottom of what shows of it. */
  peekEdge?: PanelEdge;
  /** Minimum outer peek height, including its single tabbar; still capped by available space and 440px. */
  peekHeightFloor?: number;
  onDismissPeek: () => void;
  onBeforeGridPress?: (event: PointerEvent) => void;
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
  /** PanelWorkspace's primary panel: its body carries `data-workspace-primary`, where checks find the current result. Absent elsewhere. */
  primary?: boolean;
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

/** Where the content of a panel belongs, in px from the top left corner of the layout. */
export type DockPlace = {
  panelId: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** False behind another tab and under a maximized panel; the box then says nothing. */
  visible: boolean;
  /** The only panel of its group: the box is the whole group with its strip. Else it is the part under the strip. */
  lone: boolean;
};
/** For a host that draws the content of the panels itself, outside the layout, so that no element of it ever moves in the page. */
export type DockOutside = {
  /** The id of the element with a panel's content. It takes focus by script (`tabindex="-1"`) and stands after the layout in the page. */
  elementId: (panelId: string) => string;
  /** The places after each change of them, also while a separator is dragged. Called before the page is painted, so it must be cheap. */
  onPlaces: (places: readonly DockPlace[]) => void;
};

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
  /** An interrupted boundary drag's proposed layout, computed against the layout at press. A host that keeps layouts by set of panes may save it there. */
  onInterruptedResize?: (next: DockNode) => void;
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
  /**
   * The host draws the panels' content outside the layout: the layout draws empty places and `render` is not called. A tab controls the
   * host's element, Tab goes from a tab through that element to the next tab and back, and Escape in it ends a maximize. The host hides the content of a
   * place that is not `visible`. While a tab is dragged the layout has `data-dock-dragging`, for the host to let the pointer through its content.
   */
  outside?: DockOutside;
  /** px, for Home/End and clamps. Default `{ width: 240, height: 160 }`. */
  minPanelSize?: { width: number; height: number };
  /** Host-measured narrow projection. Shows all panels in one tab group without changing the stored layout. */
  narrow?: boolean;
  /** Accessible name of the region. */
  label: string;
};

export const DEFAULT_MIN_PANEL_SIZE = { width: 240, height: 160 } as const;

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
  dropBelowLabel?: string;
  /** px the host keeps at the bottom of the visible area; the drop strip and a bottom peek stand above it. Default 0. */
  bottomInset?: number;
  /** px cap on the height of a bottom peek (visible height above bottom chips, less an eligible primary strip). Absent = no extra cap. */
  bottomPeekMaxHeight?: number;
  /** px: while a panel is maximized the box is this tall instead of `sum(heights)` + gaps (the visible height under the toolbar); rows keep their px. */
  maximizedHeight?: number;
};
