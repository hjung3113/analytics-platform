import { locate, panelOrder, readingOrder } from '../dock/engine/tree';
import { usePublishAnalysisWorkspace } from '../chart/NextAnalysisBridge';
import { ToolbarAnalysisPanelAdd } from '../chart/NextAnalysisItems';
import { useCompactPageDensity } from '../pageDensity';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useI18n, useMessages, usePlatformOptional, type AnalysisSelectionChip, type Text } from '@ap/kernel';
import { useReadOnlyPreviewTabs, useTabDisplay, type TabDisplay } from '@ap/kernel/host';
import { cn, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, useIsTruncated } from '@ap/ui';
import type { LucideIcon } from 'lucide-react';
import type { DockChartCloseFocus } from '../dock/DockChartHead';
import { focusGroupAfterLeave, focusRevealedTab, focusSoon, focusTabInPlace, focusTabSoon } from '../dock/focusTab';
import { DockLayoutBase } from '../dock/DockLayout';
import type { MoveEdit } from '../dock/dockMoveGeometry';
import { RESIZE_END } from '../dock/panelGeometry';
import type { DockPanel, DockRows } from '../dock/dockTypes';
import { DOCK_GAP } from '../dock/layoutGeometry';
import { dockLayoutMenu } from '../dock/layoutMenu';
import { clampFloatingPanel, isRail, PANEL_EDGES, readDockShare, roundDockInput, type DockFloatingPanel, type PanelEdge } from '../dock/schema';
import { useRegisterWorkspaceCommands, useWorkspaceDepth, WorkspaceDepthProvider, type WorkspaceCommand } from '../dock/WorkspaceCommandsHost';
import { InWorkspacePanelProvider, useInWorkspacePanel, WorkspacePanelRemoveProvider, type WorkspacePanelRemove } from './panelContext';
import { PlatformPageHeadInLine, PlatformPageOneLineHead } from '../archetypes/pageHost';
import { WorkspaceQueryBarContext } from '../archetypes/WorkspaceQueryBar';
import { PanelBadge } from './PanelBadge';
import { AnalysisPanelAddContext, hasCategorizedPanels, type AnalysisPanelAddition, type AnalysisPanelDestinations, type PanelAddItem } from './PanelAdd';
import { PanelAddDragContext, usePanelAddDrag, type PanelAddPlacement } from './PanelAddDrag';
import { COMPONENTS_MESSAGES } from '../messages';
import { PANEL_RECIPE_ITEM } from '../panel-recipe/panelRecipe';
import { MODE_PREFIX, PRESET_PREFIX, RESET_ID, SHOW_PREFIX, WorkspaceToolbar } from './WorkspaceToolbar';
import { WorkspaceGroupActions } from './WorkspaceGroupActions';
import { WorkspaceSelectionDrag } from './WorkspaceSelectionDrag';
import { WorkspaceQueryHeads } from './WorkspaceQueryHeads';
import { WorkspaceEdgeFocus, WorkspaceEdges } from './WorkspaceEdges';
import { createPortal } from 'react-dom';
import { useWorkspaceEdgeSlot, WorkspaceEdgeSlotBoundary } from './edgeSlot';
import { sameRecord, standaloneWorkspaceKeys, storedWorkspaceDeletesPanels, workspaceStorageKeys, type PanelWorkspaceStorage } from './state/storage';
import { applyCommand } from './state/commands';
import { normalizeWorkspace } from './state/read';
import { layoutForDisplay } from './state/rows';
import { applyWorkspaceCommands, reconcileWorkspaceDeclaration, settleWaitingRows } from './state/scope';
import { readWorkspaceRecord, type PaneView } from './state/store';
import { useWorkspacePreference } from './useWorkspacePreference';
import { enterScope, type LayoutHandover } from './layoutHandover';
import { applyCompactFronts, carryCompactFronts, compactFrontsOf, compactStateOf, nextCompactChosen, survivingCompactChosen, type CompactArrangement, type CompactEdit, type CompactFronts } from './compactEdit';
import { WorkspacePrimaryStrip } from './WorkspacePrimaryStrip';
import { projectFitDrop } from './fitDrop';
import type { Command, Ctx, PanelWorkspaceLayout, Viewport, WorkspacePanelSplit, WorkspaceSpec } from './state/types';
import { canMoveBelow, dockRoot, rowMinimumOf, rowPreferredOf, validPreferred, WORKSPACE_ID, WORKSPACE_PANEL_ID, NEW_ROW_HEIGHT, ROW_MIN_HEIGHT } from '../dock/workspaceGeometry';
import { useRegisterPageFlow } from '../pageFlow';
import { alignUnderChrome, claimRowPlacement, claimScrollPadding, restoreScrollOffset, scrollContainerOf, stickyChromeHeight, useVisibleAreaHeight, type RowPlacement } from '../visibleArea';

export type { PanelWorkspaceLayout, WorkspacePanelSplit } from './state/types';
export type { PanelWorkspaceStorage } from './state/storage';

function WorkspaceTabTitle({ title }: { title: string }) {
  const label = useRef<HTMLSpanElement>(null);
  const clipped = useIsTruncated(label);
  const [open, setOpen] = useState(false);
  const attachedTab = useRef<Element | null>(null);
  const hovered = useRef(false);

  // The dock may reparent this label into a new tab after a move.
  useLayoutEffect(() => {
    const tab = label.current?.closest('[role="tab"]') ?? null;
    const focus = () => setOpen(tab?.matches(':focus-visible') ?? false);
    const close = () => setOpen(false);
    if (attachedTab.current !== tab) {
      attachedTab.current = tab;
      hovered.current = false;
      focus();
    }
    if (!tab) return;
    tab.addEventListener('focus', focus);
    tab.addEventListener('blur', close);
    tab.addEventListener('dragstart', close);
    return () => {
      tab.removeEventListener('focus', focus);
      tab.removeEventListener('blur', close);
      tab.removeEventListener('dragstart', close);
    };
  });
  // If the portal was hovered when it disappeared, the Radix grace area no longer tracks that pointer.
  useLayoutEffect(() => {
    if (!clipped && !hovered.current && !attachedTab.current?.matches(':focus-visible')) setOpen(false);
  }, [clipped]);

  // The tab already has the full accessible name; the tooltip is a visual way to recover the clipped label.
  return <Tooltip open={clipped && open} onOpenChange={setOpen}>
    <TooltipTrigger asChild data-state={undefined} aria-describedby={undefined}
      onPointerMove={event => { if (event.pointerType !== 'touch') hovered.current = true; }}
      onPointerLeave={() => {
        hovered.current = false;
        if (!clipped && !attachedTab.current?.matches(':focus-visible')) setOpen(false);
      }}
      onPointerDown={() => setOpen(false)}><span ref={label} className="min-w-0 truncate">{title}</span></TooltipTrigger>
    {clipped && <TooltipContent portal side="bottom" align="start" className="max-w-xs wrap-anywhere">{title}</TooltipContent>}
  </Tooltip>;
}

/**
 * Where a workspace outside a `PlatformProvider` keeps its local preference (#1953). `key` names the preference without `persistKey`: two
 * workspaces on one page need two keys, and the app names the user in it when several people share a browser. A new `key` remounts the
 * workspace and reads that key; a new `storage` under the same key is used from the next write on (nothing is re-read or copied).
 * `storage` defaults to `localStorage`; every access is guarded and a refusing storage leaves the preference in memory.
 */
export type PanelWorkspacePersistence = { key: string; storage?: PanelWorkspaceStorage };

export type PanelWorkspaceSelectionDrop = {
  /** Return a visible rejection reason or undefined to accept this selection. Called by the drag preview and the panel menu. */
  reason?: (chip: AnalysisSelectionChip) => Text | undefined;
  /** Apply a selection from a chip drop or the panel's explicit hold action. */
  onDrop: (chip: AnalysisSelectionChip) => void;
};

export type PanelWorkspacePanel = {
  /**
   * Stable slot identifier (`^[a-z][A-Za-z0-9._-]{0,1023}$`; a declared panel key such as `equipmentDays` is used as it is). The 1,024-character cap bounds the local layout record and fits every v1 instance ID losslessly (200 UTF-16 code units escape to at most 1,015 characters). The id is stored in the layout value, not in the storage key, so the menu must pass a static id, never a data value; the development check sees only its characters and length.
   */
  id: string;
  /** Declaration used for the recipe when its id differs from this workspace slot id. */
  declarationId?: string;
  /** Declared analysis selection source hosted here when its id differs from this layout id. */
  analysisSelectionSourceId?: string;
  /** Opt in to holding analysis selections in this panel (#2917). */
  analysisSelectionDrop?: PanelWorkspaceSelectionDrop;
  /** Offer Panel settings and pass the menu trigger after the menu closes. */
  onOpenSettings?: (trigger: HTMLButtonElement) => void;
  title: Text;
  /** Icon in the collapsed rails and chip rows; absent = first character of the translated title. */
  icon?: LucideIcon;
  /** Collapse is on by default. False removes collapse actions; summary appears beside the title of a top or bottom chip. */
  collapse?: false | { summary?: Text };
  /** Floating inside the workspace is on by default. The primary panel can never float. */
  float?: false;
  render: () => ReactNode;
  /** Opt-in for user-added panels only. Delete calls the consumer to remove the panel from its configuration. Primary panels ignore it. */
  onRemove?: () => void;
  /**
   * Opt-in deferred removal callback for panels whose close may wait on an address write or guard.
   * The workspace invokes this with a continuation that purges kept placement and updates menu focus only when accepted.
   */
  onRemoveRequest?: (remove: (onRemoved: () => void) => void) => void;
  /** Exactly one panel is primary (the first when none is): it can never be hidden and keeps the space other panels free. */
  primary?: boolean;
  /** px; default 240 × 160. */
  minWidth?: number;
  minHeight?: number;
  /**
   * px of the panel body (below the 40px strip) at which its content does not overflow. A stacked row whose panels declare it starts that tall (the
   * tallest panel of a row; rows stacked inside a row add up). The height is stored whole and drawn up to the area visible at that moment, never below the
   * row's minimum. Undeclared rows keep the default.
   * A stored stack row below its preferred height is raised once for a new or increased declaration (#2786), in the same way.
   */
  preferredHeight?: number;
  /** Keeps an existing stack row height when a new or increased preferred height would raise it. */
  preserveStackRowHeight?: boolean;
  /**
   * Signals that the panel holds something while it is a background tab or hidden (`추세 · 2 rows added`, partial data). Drawn in the tab (count above 99
   * as `99+`; `warning` adds a triangle, never colour alone) and spoken as the tab's `aria-description`; the title and the tab's name never change.
   * A hidden panel's `warning` marks the `숨긴 패널 n` button, and its `다시 보기` item carries the `description`. Changing it does not remount panels
   * and is not announced through a live region.
   */
  badge?: { count?: number; tone?: 'neutral' | 'warning'; description: Text };
  /**
   * @deprecated Use `collapse`. The summary is used by the collapsed top tab; there is no separate minimize button.
   */
  minimize?: { summary?: Text };
  /**
   * Where the panel opens when the layout does not hold it yet (#2398): absent = a tab in the primary panel's group, or the place
   * the compact arrangement names while that shows; `'below'` = a new last row
   * (full width). Applies when the panel first joins `panels` (a panel the user added) and to presets that do not name it. A layout the user
   * already arranged, stored or not, is never moved by it. `{ row }` gives same-row panels a shared lower row in declaration
   * order. The workspace keeps its height and split as members leave or return. `'preset'` opens it as a tab beside the first panel in its group
   * of the current preset that the layout holds (the rule of `다시 보기`), else in the primary panel's group.
   */
  placement?: 'below' | 'preset' | { row: string; as?: 'tabs' };
  /**
   * Opt-in (#2398): a pin button in the panel header. The menu owns what pinning means (with `usePinnedPanels`, the panel stays in `panels` at
   * the next drill step); the SDK only draws the state and calls `onToggle`.
   */
  pin?: { pinned: boolean; onToggle: () => void };
  /**
   * The panel must stay (#2862: another panel holds this panel's selection). «숨기기» and «삭제» stay disabled with `reason`;
   * collapsing and floating, which keep the panel, still work. The menu sets it and removes it when nothing depends on the panel.
   */
  keep?: { reason: Text };
};

export type PanelWorkspacePreset = { id: string; label: Text; layout: PanelWorkspaceLayout };

export type PanelWorkspaceProps = {
  /** Menu-declared actions for the active panel, after all platform items and a separator. Absent/empty leaves the menu unchanged; primary panels are not filtered. */
  panelMenuItems?: (panelId: string) => readonly { id: string; label: Text; onSelect: () => void }[];
  /** Return the recipe opener for this declaration and slot, or omit it if no recipe is available. */
  panelRecipe?: (declarationId: string, slotId: string) => (() => void) | undefined;
  panels: readonly PanelWorkspacePanel[];
  /** Temporarily absent panel IDs whose layout intent should survive until they return. Declared IDs are ignored. */
  awayPanels?: readonly string[];
  /**
   * Placement when a layout already exists and a panel joins. `{ before, share }` splits off that percentage
   * immediately to the left of the named panel's group, or falls back to the usual placement if the anchor is
   * absent. Keep this entry declared when the incoming panel is absent so its width returns to the anchor
   * when it leaves, if it is alone in a group and both groups still share the same horizontal branch.
   * `{ below }` sets the starting fit share of a `placement: 'below'` row.
   */
  panelSplits?: Readonly<Record<string, WorkspacePanelSplit>>;
  presets: readonly PanelWorkspacePreset[];
  initialPreset: string;
  /** Reapply the declared default in place when this revision changes and the layout has no stored preference or local edit. */
  defaultLayoutRevision?: string;
  /** Preset shown below `compactBelow` (in memory only). Choose either this or `compactLayout`. */
  compactPreset?: string;
  /** Display-only arrangement below `compactBelow`. Choose either this or `compactPreset`. Adds no preset command. */
  compactLayout?: PanelWorkspaceLayout;
  /** Static identifier of this workspace within its menu (`^[a-z][a-z0-9._-]{0,63}$`): part of the local preference key. */
  persistKey: string;
  /** Accessible name of the region. */
  label: Text;
  /** Container width in px under which the compact arrangement is shown. Default 900. */
  compactBelow?: number;
  /** Height mode of a workspace nobody has touched. A saved preference, a saved `화면 맞춤` included, always wins; `기본 배치` keeps the user's mode. Below `compactBelow` fit shows and the stored mode is untouched. Default `stack` (`fit` keeps the old start; the user switches in the toolbar's `⋯`). */
  initialMode?: 'fit' | 'stack';
  /**
   * Preset id the menu arranges its panels in while stacked. A workspace nobody has touched that starts in stack starts on it (else on `initialPreset`).
   * Switching `화면 맞춤` → `아래로 쌓기` applies it only while the layout is still `initialPreset`'s arrangement, and switching back applies
   * `initialPreset` only while it is still `stackPreset`'s: a layout the user changed is kept. Switching back to the mode just left restores its
   * layout and preset, sizes included, while the arrangement is unchanged (every menu, with or without `stackPreset`; ADR-0130). An unknown id is
   * ignored. Nothing stored is rewritten on load.
   */
  stackPreset?: string;
  /**
   * Brings `panelId` to the front of its tab group when `seq` changes (a menu counts up: `{ panelId: 'trend', seq: n + 1 }`). Only the active tab
   * changes for an existing panel: a hidden panel stays hidden, another panel's maximize is kept (it is a no-op, not queued)
   * and focus stays where it is by default. A panel added with the reveal request becomes active, ending maximize if it joins a different group.
   * An explicit user action can opt into `restoreHidden` to show a hidden panel, ending another panel's maximize so the restored
   * panel is visible. Use `exitMaximize` to end another panel's maximize for an already placed target. A restored hidden panel
   * returns to the place it was hidden from until a layout edit or a declaration that raises a visible row. After that it uses
   * its regular placement rules. Moving a floating box or an edge panel without resizing keeps the record when the free layout
   * stays the same. Collapsed and floating panels keep their placement. Pass `focus: true` for an explicit open action to focus
   * the tab and scroll its row into view.
   * A newer request, a cleared request (`null`), a Scope change or user input cancels pending focus.
   * An unknown `panelId` and a repeated `seq` do not activate a panel. A request present on mount is not applied, unless it has
   * `onHandled`: that marks a request no workspace has taken yet. It is called once the request is taken, also when nothing had to move;
   * leave it out of the request from then on, so that the next mount does not apply it again.
   */
  revealRequest?: { panelId: string; seq: number; restoreHidden?: boolean; exitMaximize?: boolean; focus?: boolean; onHandled?: () => void } | null;
  /**
   * Panels permanently removed by the consumer (for example a bulk reset dropping un-pinned extra panels) when a finite `seq` changes.
   * Clears kept dock places (`departures`, `marked`, `receivers`, and per-panel intents, including records already normalised out of memory)
   * as well as maximize/peek for non-primary IDs absent from `panels`, including IDs listed in `awayPanels`.
   * Non-finite `seq`, mount values, and `persistenceScope` transitions are ignored.
   */
  removedPanels?: { ids: readonly string[]; seq: number } | null;
  /**
   * Local preference of a standalone workspace (no `PlatformProvider`, #1953). Without it a standalone workspace keeps its layout in memory.
   * Inside a `PlatformProvider` it is ignored: the platform key names the session user and the routed menu, so one person's layout never
   * shows for another on a shared browser and two menus never share a key.
   */
  persistence?: PanelWorkspacePersistence;
  /**
   * Optional layout identity inside the platform's user, menu and persistKey. A change reads that scope's saved layout into the open
   * workspace. Panels stay mounted (#3128), applied edits stay with the departing scope, and in-flight separator resizes
   * and add-panel placements are cancelled. The last eight scopes
   * written per key are retained. An unused scope starts with the unscoped preference, if one exists.
   */
  persistenceScope?: string;
  /**
   * With `persistenceScope`: hands the arrangement at a confirmed new save to the view it made, once (#4680). Pass on what `useWorkspacePanels`
   * gives with `layoutPerView`; a menu does not make one. Left out, every scope change opens the arrangement of the new scope.
   */
  persistenceHandover?: LayoutHandover;
  /**
   * Opt-in (#2416): the menu's own workspace actions, e.g. `PanelAddMenu`. Drawn at the end of the workspace toolbar, right-aligned before the
   * height-mode `⋯`; inside a command host (the board), where the toolbar is not drawn, they get a right-aligned row above the panels.
   * Absent = output unchanged.
   */
  toolbarActions?: ReactNode;
  /** Lets declared `PanelAddMenu` rows in `toolbarActions` split above or below a group. `onAdd` declares that panel in the same update. */
  panelAddDrag?: boolean;
  /** Catalog and add handler for panels that follow the chart's URL selection. */
  analysisPanelAddition?: AnalysisPanelAddition;
  /**
   * Edges a panel can be collapsed to: `left` and `right` are icon rails, `top` and `bottom` chip rows. Default left and top; an empty array disables
   * them all. A panel saved on an edge that is not enabled is in the hidden list and keeps that edge. Below 692px strips and floating are off.
   */
  edges?: PanelEdge[];
  /**
   * Stays under the page's sticky head once no more than its own height of the primary panel's group is left below that head, in Stack only and never
   * while a panel is maximized. It covers `height` px, from 1 to 200, and adds none to the page; where that is more than half of the visible height, or leaves no room for a peek above the bottom chips, there is no strip. The menu owns what it draws and the state of it, which must live above the
   * workspace: the content is mounted only while the strip shows, and has no vertical scroll area of its own. `label` names the region.
   */
  primaryStrip?: { label: Text; height: number; render: () => ReactNode };
};

const DEFAULT_COMPACT_BELOW = 900;
/** px: the visible height the rows are painted for until the first measure (and where nothing can be measured). No row height is worked out from it. */
const DEFAULT_VISIBLE = 900;
/** px: the toolbar row and its gap, for the baseline of a workspace that has not been shown fitted yet. */
const TOOLBAR_CHROME = 48;
const WORKSPACE_RAIL_PX = 36;
const EDGE_BREAKPOINT = 692;
const DEFAULT_EDGES: PanelEdge[] = ['left', 'top'];
const EDGE_LABEL = {
  left: 'workspaceLeftEdge', top: 'workspaceTopEdge', right: 'workspaceRightEdge', bottom: 'workspaceBottomEdge',
} as const satisfies Record<PanelEdge, string>;
const FLOAT_SMALL = { width: 560, height: 440 };
const FLOAT_LARGE = { width: 760, height: 560 };
const FLOAT_INSET = 8;
const PEEK_TOP = 48;
/** Body fallback for fill-height content, plus the workspace's single panel header. */
const PEEK_BODY_FLOOR = 200;
const PEEK_HEADER_HEIGHT = 42;
/** px: the least a bottom peek keeps between the strip and the bottom chips: its header and some body. */
const PEEK_LEAST = PEEK_HEADER_HEIGHT + 48;
const bottomRowOf = (workspace: HTMLElement | null) => workspace?.querySelector<HTMLElement>(':scope > [data-workspace-edge-row="bottom"]') ?? null;
/** px the bottom chips take from the height of the workspace, with the gap above them; 0 without them. Reads layout. */
const bottomRowRoom = (workspace: HTMLElement | null) => {
  const row = bottomRowOf(workspace);
  return row && workspace ? row.getBoundingClientRect().height + (parseFloat(getComputedStyle(workspace).rowGap) || 0) : 0;
};
const validRemovedSeq = (request: PanelWorkspaceProps['removedPanels']): number | null =>
  request !== undefined && request !== null && Number.isFinite(request.seq) ? request.seq : null;

/** Body remove action of one panel: the primary panel and a kept panel refuse and name why (panelContext `useWorkspacePanelRemove`). */
const panelRemove = (id: string, primaryId: string, panel: PanelWorkspacePanel | undefined, removePanel: (id: string, onRemove?: () => void) => void): WorkspacePanelRemove => {
  if (id === primaryId) return { remove: () => {}, blocked: COMPONENTS_MESSAGES.workspacePrimaryBlocked };
  if (panel?.keep) return { remove: () => {}, blocked: panel.keep.reason };
  return { remove: onRemove => removePanel(id, onRemove), blocked: null };
};

/** `viewport` when it holds for the workspace as it is known now, or `null`: a render and a command alike wait for the next measurement then. */
const validViewport = (viewport: Viewport | null, { canMeasure, visible }: { canMeasure: boolean; visible: number | null }): Viewport | null =>
  canMeasure && viewport !== null && viewport.visible === visible ? viewport : null;

/** px a strip may be high: as much as the least height of a row, so it never outgrows a workspace. */
const isStripHeight = (height: number) => Number.isFinite(height) && height >= 1 && height <= ROW_MIN_HEIGHT;

/** Development-only diagnostics; production renders on with the repair rules of the state. */
function useDevChecks(props: PanelWorkspaceProps) {
  const { panels, awayPanels, presets, initialPreset, compactPreset, stackPreset, persistKey } = props;
  const hasCompactLayout = props.compactLayout !== undefined;
  const stripHeight = props.primaryStrip?.height;
  const signature = JSON.stringify([panels.map(panel => [panel.id, panel.primary === true]), awayPanels, presets.map(preset => preset.id),
    initialPreset, compactPreset, hasCompactLayout, stackPreset, persistKey, String(stripHeight)]);
  /** StrictMode runs the effect twice for one mount. */
  const checked = useRef<string | null>(null);
  useEffect(() => {
    if (process.env.NODE_ENV === 'production' || checked.current === signature) return;
    checked.current = signature;
    const problems: string[] = [];
    if (panels.filter(panel => panel.primary).length !== 1) problems.push('exactly one panel must be primary (the first is used)');
    if (!WORKSPACE_ID.test(persistKey)) problems.push(`persistKey "${persistKey}" must match ${String(WORKSPACE_ID)}`);
    for (const panel of panels) if (!WORKSPACE_PANEL_ID.test(panel.id)) problems.push(`panel id "${panel.id}" must match ${String(WORKSPACE_PANEL_ID)}`);
    if (new Set(panels.map(panel => panel.id)).size !== panels.length) problems.push('panel ids must be unique');
    for (const id of new Set(awayPanels)) {
      if (panels.some(panel => panel.id === id)) problems.push(`awayPanels contains declared panel "${id}" (ignored)`);
    }
    if (!presets.some(preset => preset.id === initialPreset)) problems.push(`initialPreset "${initialPreset}" is not a preset`);
    if (compactPreset !== undefined && !presets.some(preset => preset.id === compactPreset)) problems.push(`compactPreset "${compactPreset}" is not a preset`);
    if (compactPreset !== undefined && hasCompactLayout) problems.push('choose either compactPreset or compactLayout');
    if (stackPreset !== undefined && !presets.some(preset => preset.id === stackPreset)) problems.push(`stackPreset "${stackPreset}" is not a preset`);
    if (stripHeight !== undefined && !isStripHeight(stripHeight)) problems.push(`primaryStrip height ${stripHeight} must be between 1 and ${ROW_MIN_HEIGHT} (no strip is shown)`);
    if (problems.length > 0) console.error(`[PanelWorkspace] ${problems.join('; ')}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `signature` serialises exactly the inputs read above, so the check re-runs only when they change, not on every new array identity
  }, [signature]);
}

/**
 * **Decided** (ADR-0067 decision 22, met by #690: #755, #756): a menu's panels in a dock layout the user can rearrange. The menu declares the panels, a few
 * named arrangements (presets) and which panel is primary; the platform owns the tabs, drag, split, maximize, the hidden-panel list, the
 * default layout and the local preference. Use it for dense analysis menus with four or more panels (06 §12); everything else keeps
 * `AnalysisLayout`.
 *
 * - **Remount 0.** Switching preset, `기본 배치`, moving, splitting, tab choice and maximize re-arrange panels that stay mounted, so their
 *   state and queries are untouched. A hidden panel's subtree unmounts: state that must survive hiding lives above the workspace.
 * - **Toolbar or host.** Alone, a toolbar row sits above the panels. Inside a `WorkspaceCommandsHost` (the board pane) there is no
 *   toolbar and the same commands go to the host's menu.
 * - **Compact.** Under `compactBelow`, use either `compactPreset` or `compactLayout` to project a temporary arrangement. Edits belong to
 *   that arrangement and the stored layout returns on widening. With neither declaration the panels stack into one tab group.
 * - **Local preference.** A tuple of user, menu and persistKey in `localStorage` (written 300 ms after a change, flushed on
 *   unmount and `pagehide`); read once on mount and again when `persistenceScope` changes, never by a query. Without a user or a routed menu it stays in memory. Two panes showing
 *   the same menu and `persistKey` share it; the last writer wins. Maximize is never stored.
 * - **Standalone.** Without a `PlatformProvider` (an app outside the platform, under `I18nProvider`) the layout stays in memory unless
 *   `persistence` names a key and optionally a storage; inside a `PlatformProvider` `persistence` is ignored.
 * - **Fill.** Give the page `layout="fill"` so the workspace takes the height under the header.
 * - **Height mode.** `아래로 쌓기` (default, ADR-0130): the top-level rows keep
 *   their own px heights, the workspace is as tall as they are (plus a strip that takes a tab for a new row) and the page scrolls; a workspace with one
 *   row fills what the page shows. `화면 맞춤`: the workspace fills the remaining height and the panels share it. The user chooses per workspace in the
 *   toolbar's `⋯` or the host menu; it is stored with the layout. Below `compactBelow` stack is off (fit shows) and comes back on widening.
 */
export function PanelWorkspace(props: PanelWorkspaceProps) {
  const platform = usePlatformOptional();
  const session = platform?.session;
  const revision = platform?.revision;
  const scopeId = platform?.scope.scopeId;
  const dragScope = useMemo(() => ({ session, revision, scopeId }), [session, revision, scopeId]);
  useDevChecks(props);
  const persistenceScope = platform ? props.persistenceScope : undefined;
  const registry = platform?.registry;
  const userId = session?.user.id;
  const menuId = platform?.route?.menu.id;
  const standaloneKey = platform ? undefined : props.persistence?.key;
  const keys = useMemo(() => {
    if (registry && userId && menuId) return workspaceStorageKeys(userId, menuId, props.persistKey, registry);
    return standaloneKey ? standaloneWorkspaceKeys(standaloneKey) : null; // O-1 owner decision
  }, [registry, userId, menuId, props.persistKey, standaloneKey]);
  const [firstPanel] = props.panels;
  if (!firstPanel) return null;
  const primaryId = (props.panels.find(panel => panel.primary) ?? firstPanel).id;
  const storage = platform ? undefined : props.persistence?.storage;
  // A persistKey (or menu, or user, or standalone key) change is a different workspace: its body remounts and restores that key's state on its own.
  // A layout scope change (a saved view) keeps the body and its panels mounted; the body reads that scope's layout in place (#3128).
  const canHoldSelection = platform !== null && props.panels.some(panel => panel.analysisSelectionDrop);
  const bodyKey = keys ? JSON.stringify(['stored', keys.current]) : JSON.stringify(['memory', props.persistKey]);
  return <WorkspaceBody key={bodyKey} {...props} primaryId={primaryId} persistenceScope={persistenceScope} keys={keys} storage={storage} dragScope={dragScope} canHoldSelection={canHoldSelection} />;
}

type WorkspacePersistence = {
  keys: ReturnType<typeof workspaceStorageKeys> | null;
  storage: PanelWorkspaceStorage | undefined;
};

function WorkspaceBody({ persistKey, panels, primaryId, awayPanels, panelSplits, presets: given, initialPreset, defaultLayoutRevision, compactPreset, compactLayout, stackPreset, label, compactBelow = DEFAULT_COMPACT_BELOW, initialMode, revealRequest, removedPanels, toolbarActions, analysisPanelAddition, panelMenuItems, panelAddDrag, panelRecipe, edges = DEFAULT_EDGES, primaryStrip, persistenceScope, persistenceHandover, keys, storage, dragScope, canHoldSelection }: PanelWorkspaceProps & WorkspacePersistence & { primaryId: string; dragScope: object; canHoldSelection: boolean }) {
  const readOnly = useReadOnlyPreviewTabs() !== null;
  const tabDisplay = useTabDisplay<CompactFronts>(`compact-front:${persistKey}`);
  const densePage = useCompactPageDensity();
  const { tx } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const depth = useWorkspaceDepth() + 1;
  const [firstGiven] = given;
  const firstPreset: PanelWorkspacePreset = firstGiven ?? { id: initialPreset, label: COMPONENTS_MESSAGES.workspaceLayout, layout: { type: 'group', panels: panels.map(panel => panel.id) } };
  const presets = firstGiven ? given : [firstPreset];
  const panelMinimums = new Map(panels.map(panel => [panel.id, { minWidth: panel.minWidth, minHeight: panel.minHeight }]));
  const rowMinimum = rowMinimumOf(panelMinimums);
  const declaredHeights = new Map(panels.flatMap(panel => (validPreferred(panel.preferredHeight) ? [[panel.id, panel.preferredHeight] as const] : [])));
  const rowPreferred = declaredHeights.size > 0 ? rowPreferredOf(declaredHeights, panelMinimums, DOCK_GAP) : undefined;
  const preserveStackRowHeight = new Set(panels.filter(panel => panel.preserveStackRowHeight).map(panel => panel.id));
  const below = panels.filter(panel => panel.placement === 'below' && panel.id !== primaryId).map(panel => panel.id);
  const presetIds = panels.filter(panel => panel.placement === 'preset').map(panel => panel.id);
  const declaredRows = new Map<string, { panels: string[]; as?: 'tabs' }>();
  for (const panel of panels) {
    if (typeof panel.placement !== 'object') continue;
    const { row, as } = panel.placement;
    const entry = declaredRows.get(row);
    if (entry) {
      entry.panels.push(panel.id);
      if (as === 'tabs') entry.as = 'tabs';
    } else {
      declaredRows.set(row, { panels: [panel.id], ...(as === 'tabs' && { as: 'tabs' }) });
    }
  }
  const sharedRows = Array.from(declaredRows, ([id, entry]) => ({ id, ...entry }));
  const splitUnits = panelSplits && Object.fromEntries(Object.entries(panelSplits).flatMap(([id, split]) => {
    const units = readDockShare('before' in split ? split.share : split.below);
    if (units === undefined) return [];
    const value: WorkspacePanelSplit = 'before' in split ? { before: split.before, share: units } : { below: units };
    return [[id, value] as const];
  }));
  const panelIds = panels.map(panel => panel.id);
  // An empty list still says that this workspace has steps.
  const away = awayPanels && new Set(awayPanels.filter(id => !panelIds.includes(id)));
  const spec: WorkspaceSpec = { panelIds, awayIds: away, primaryId, presets, initialPreset, rowMinimum, initialMode, stackPreset, below, presetIds, panelSplits: splitUnits, sharedRows, preferredHeights: declaredHeights, rowPreferred, preserveStackRowHeight };
  const titleOf = (id: string) => { const panel = panels.find(candidate => candidate.id === id); return panel ? tx(panel.title) : id; };
  /** The panel's badge with its description localised. */
  const summaryOf = (id: string) => { const panel = panels.find(candidate => candidate.id === id); const summary = panel?.collapse && panel.collapse.summary !== undefined ? panel.collapse.summary : panel?.minimize?.summary; return summary ? tx(summary) : ''; };
  const badgeOf = (id: string) => { const badge = panels.find(candidate => candidate.id === id)?.badge; return badge ? { count: badge.count, tone: badge.tone ?? 'neutral', description: tx(badge.description) } : undefined; };

  const workspace = useContext(WorkspaceQueryBarContext);
  const oneLine = useContext(PlatformPageOneLineHead);
  const headInLine = useContext(PlatformPageHeadInLine);
  const inPanel = useInWorkspacePanel();
  // Wait for a page's lasting head form before measuring the first visible height (two-line → one-line / toolbar registration).
  const waitingForToolbar = !inPanel && workspace !== null && (!workspace.line?.active || workspace.toolbarTarget === null);
  const waitingForOneLine = !inPanel && oneLine && !headInLine;
  const headState = `${workspace !== null}:${workspace?.line?.active === true}:${workspace?.toolbarTarget !== null}:${oneLine}:${headInLine}`;
  const [settledHead, setSettledHead] = useState<string | null>(null);
  useEffect(() => {
    if (waitingForToolbar || waitingForOneLine) setSettledHead(headState);
  }, [waitingForToolbar, waitingForOneLine, headState]);
  const headReady = (!waitingForToolbar && !waitingForOneLine) || settledHead === headState;

  const root = useRef<HTMLDivElement>(null);
  const visible = useVisibleAreaHeight(root, headReady);
  const maxRow = visible ?? DEFAULT_VISIBLE;
  const [bottomRoom, setBottomRoom] = useState(0);
  // The most a resize or a maximized panel gets: what the bottom chips leave. A row with its own height is drawn and stored as without them.
  const clearRow = Math.max(0, maxRow - bottomRoom);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const useCompactLayout = compactLayout !== undefined && compactPreset === undefined;
  const compactSpec = useCompactLayout
    ? { ...presets.find(preset => preset.id === initialPreset) ?? firstPreset, layout: compactLayout }
    : compactLayout === undefined ? presets.find(preset => preset.id === compactPreset) : undefined;
  const hasCompactArrangement = compactSpec !== undefined;
  // Below `compactBelow` the declared compact arrangement is shown in memory.
  // Only the side of `compactBelow` (and whether width was measured) is state: a resize that stays on one side re-renders nothing (#823).
  // A workspace that finds kept fronts was narrow when left: start narrow so the first commit already shows the compact arrangement (#4754).
  const [widthMode, setWidthMode] = useState<'pending-wide' | 'pending-narrow' | 'wide' | 'narrow'>(() =>
    tabDisplay?.left !== undefined && hasCompactArrangement ? 'pending-narrow' : 'pending-wide');
  const narrow = widthMode === 'narrow' || widthMode === 'pending-narrow';
  const measured = widthMode === 'wide' || widthMode === 'narrow';
  const widthReady = measured || !hasCompactArrangement;
  const canMeasureRows = widthReady && !narrow;
  // The next time the workspace is wide it measures again, also at the same visible height.
  if (!canMeasureRows && viewport !== null) setViewport(null);
  const observed = validViewport(viewport, { canMeasure: canMeasureRows, visible });
  const ctx: Ctx = { spec, viewport: observed };
  const scopeKey = persistenceScope ?? null;
  const writable = keys !== null && !readOnly;
  const read = () => readWorkspaceRecord(keys, storage, scopeKey);
  const step = JSON.stringify([primaryId, spec.panelIds, away && [...away].sort(), initialPreset, stackPreset, below, presetIds, sharedRows, panelSplits, presets.map(preset => [preset.id, preset.layout])]);
  const panelIdentity = JSON.stringify([step, initialMode, defaultLayoutRevision,
    panels.map(panel => [panel.id, panel.minHeight, panel.minWidth, panel.preferredHeight, panel.preserveStackRowHeight])]);
  const declaration = { identity: panelIdentity, step, ids: spec.panelIds, defaultLayoutRevision, rowMinimum, rowPlacement: { sharedRows, panelSplits: splitUnits } };
  const removedSeq = validRemovedSeq(removedPanels);
  const handover = persistenceScope === undefined ? undefined : persistenceHandover;
  const captured = handover?.captured;
  const enter = (shown: PaneView | null) => enterScope({ keys, storage, scope: scopeKey, captured }, shown, ctx, { declaration, removedSeq });
  const [view, setView] = useState<PaneView>(() => enter(null).view);
  const { opening, state: storedState, edit } = view;
  const seenPanels = view.declaration;
  const seenRemovedSeq = view.removedSeq;
  const [edgesNarrow, setEdgesNarrow] = useState(false);
  // The side of `compactBelow` as the effects below must see it in the very commit that learns it (the state is still last render's there).
  const narrowNow = useRef(narrow);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    // Seeded before the first paint: a narrow first view must not measure or store rows. Width 0 decides nothing.
    const applyWidth = (width: number) => {
      if (!(width > 0)) return;
      const nextNarrow = width < compactBelow;
      narrowNow.current = nextNarrow;
      setWidthMode(nextNarrow ? 'narrow' : 'wide');
      setEdgesNarrow(width < EDGE_BREAKPOINT);
    };
    applyWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') {
      setWidthMode(current => (current === 'pending-narrow' ? 'narrow' : current === 'pending-wide' ? 'wide' : current));
      return;
    }
    const observer = new ResizeObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry) applyWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [compactBelow]);
  const arrangement: CompactArrangement | null = narrow && compactSpec
    ? { key: JSON.stringify([compactSpec.id, compactSpec.layout]), declared: compactSpec } : null;
  const compact = arrangement !== null;
  // An arrival without `placement` opens where the compact arrangement names it; one it does not name joins the primary's group.
  const compactCtx = useCompactLayout && compactSpec
    ? { spec: { ...spec, presetIds: panelIds, presets: presets.map(preset => preset.id === compactSpec.id ? compactSpec : preset) }, viewport: null }
    : { spec: { ...spec, presetIds: panelIds }, viewport: null };
  const stored = storedState;
  const derived = compactSpec && compact ? applyCommand({ ...stored, layout: { mode: 'fit', root: dockRoot(stored.layout) } },
    { type: 'preset', id: compactSpec.id }, compactCtx) : stored;
  const [compactMemory, setCompactMemory] = useState<{ owner: TabDisplay<CompactFronts> | null; edit: CompactEdit | null; kept: CompactFronts | null }>(() => ({
    owner: tabDisplay,
    edit: null,
    kept: tabDisplay?.left ?? null,
  }));
  const ownerChanged = compactMemory.owner !== tabDisplay;
  const compactEdit = ownerChanged ? null : compactMemory.edit;
  const keptFronts = ownerChanged ? (tabDisplay?.left ?? null) : compactMemory.kept;
  const scopeChanged = opening.scope !== scopeKey;
  const compactState = compactStateOf(compactEdit, arrangement);
  const carriedCompact = !scopeChanged && compactEdit !== null && compactEdit.carryFronts && compactState === null && arrangement !== null
    ? carryCompactFronts(compactEdit, derived) : null;
  const restoredCompact = !scopeChanged && compactEdit === null && keptFronts !== null && arrangement !== null
    ? applyCompactFronts(keptFronts, derived) : null;
  if (!scopeChanged) {
    if (ownerChanged) {
      if (restoredCompact !== null && arrangement !== null && keptFronts !== null) {
        const chosen = survivingCompactChosen(keptFronts.chosen, restoredCompact);
        const restoredEdit = restoredCompact !== derived || chosen.length > 0
          ? { arrangement, state: restoredCompact, chosen, carryFronts: true } : null;
        setCompactMemory({ owner: tabDisplay, edit: restoredEdit, kept: null });
      } else {
        setCompactMemory({ owner: tabDisplay, edit: null, kept: measured && !compact ? null : keptFronts });
      }
    } else if (compactEdit !== null && compactEdit.arrangement.key !== arrangement?.key) {
      // Same arrangement moves the full edit forward; a new arrangement carries only the active tabs (unless reset ended carry).
      const nextCompact = arrangement && compactState
        ? normalizeWorkspace(compactState, compactCtx, 'live', compactState.layout)
        : carriedCompact;
      const nextEdit: CompactEdit | null = arrangement && nextCompact
        ? {
          arrangement,
          state: nextCompact,
          chosen: survivingCompactChosen(compactEdit.chosen, nextCompact),
          carryFronts: compactEdit.carryFronts,
        } : null;
      setCompactMemory({ owner: tabDisplay, edit: nextEdit, kept: null });
    } else if (restoredCompact !== null && arrangement !== null && keptFronts !== null) {
      const chosen = survivingCompactChosen(keptFronts.chosen, restoredCompact);
      const restoredEdit = restoredCompact !== derived || chosen.length > 0
        ? { arrangement, state: restoredCompact, chosen, carryFronts: true } : null;
      setCompactMemory({ owner: tabDisplay, edit: restoredEdit, kept: null });
    } else if (measured && !compact && keptFronts !== null) {
      setCompactMemory({ owner: tabDisplay, edit: compactEdit, kept: null });
    }
  }
  const [maximized, setMaximized] = useState<string | null>(null);
  const [peek, setPeek] = useState<DockFloatingPanel | null>(null);

  const removing = removedSeq !== null && removedSeq !== seenRemovedSeq;
  if (scopeChanged) {
    const { view: entered, carried } = enter(view);
    setView(entered);
    if (ownerChanged) setCompactMemory({ owner: tabDisplay, edit: null, kept: tabDisplay?.left ?? null });
    else if (!carried) setCompactMemory({ owner: tabDisplay, edit: null, kept: null });
    setMaximized(null);
    setPeek(null);
  } else if (removing || seenPanels.identity !== panelIdentity) {
    const declarationChanged = seenPanels.identity !== panelIdentity;
    const deleteIds = removing && removedPanels
      ? [...new Set(removedPanels.ids)].filter(id => id !== primaryId && !spec.panelIds.includes(id))
      : [];
    if (maximized !== null && deleteIds.includes(maximized)) setMaximized(null);
    if (peek !== null && !spec.panelIds.includes(peek.panelId)) setPeek(null);
    const [firstDeleted, ...remainingDeleted] = deleteIds;
    const deleteCommand: Command | null = firstDeleted !== undefined
      ? { type: 'delete', panelId: firstDeleted, panelIds: remainingDeleted }
      : null;
    const before = { layout: storedState.layout, rowMinimum: seenPanels.rowMinimum };
    const afterDeletes = deleteCommand
      ? applyWorkspaceCommands(storedState, [deleteCommand], { ...ctx, before }) : storedState;
    const followDefault = defaultLayoutRevision !== undefined && defaultLayoutRevision !== seenPanels.defaultLayoutRevision
      && !opening.opened.hasStoredState && edit === null;
    const current = { state: afterDeletes, opened: opening.opened };
    const reconciled = followDefault || declarationChanged
      ? reconcileWorkspaceDeclaration(current, { followsDefault: followDefault, stepChanged: step !== seenPanels.step, seen: before.layout, rowMinimum: before.rowMinimum, rowPlacement: seenPanels.rowPlacement }, ctx) : { ...current, stores: false };
    const deletedChange = !sameRecord(storedState, afterDeletes);
    const memoryDeleteWrite = deletedChange && (edit !== null || opening.opened.hasStoredState);
    const storedDeleteWrite = !memoryDeleteWrite && deleteIds.length > 0 && writable
      && storedWorkspaceDeletesPanels(read().input, deleteIds, ctx);
    const shouldWrite = memoryDeleteWrite || storedDeleteWrite
      || (edit !== null && reconciled.stores);
    // Even a consumed token marks this opening as edited.
    const nextEdit = shouldWrite ? { consumed: false } : edit;
    setView({
      ...view,
      opening: reconciled.opened === opening.opened ? opening : { ...opening, opened: reconciled.opened },
      state: reconciled.state,
      edit: nextEdit,
      declaration: declarationChanged ? declaration : seenPanels,
      removedSeq: removing ? removedSeq : seenRemovedSeq,
    });
    if (arrangement !== null && compactState !== null && compactEdit !== null) {
      const compactDeleted = deleteCommand
        ? applyCommand(compactState, deleteCommand, compactCtx)
        : compactState;
      const nextCompact = declarationChanged ? normalizeWorkspace(compactDeleted, compactCtx, 'live', compactState.layout) : compactDeleted;
      if (nextCompact !== compactState) {
        setCompactMemory({
          owner: tabDisplay,
          edit: {
            arrangement,
            state: nextCompact,
            chosen: survivingCompactChosen(compactEdit.chosen, nextCompact),
            carryFronts: compactEdit.carryFronts,
          },
          kept: null,
        });
      }
    }
  } else if (observed) {
    const { state, opened } = settleWaitingRows({ state: storedState, opened: opening.opened }, { spec, viewport: observed });
    if (state !== storedState) setView({ ...view, opening: opened === opening.opened ? opening : { ...opening, opened }, state });
  }
  const state = compact ? (compactState ?? carriedCompact ?? restoredCompact ?? derived) : stored;
  useLayoutEffect(() => {
    if (!tabDisplay || !measured || keptFronts !== null) return;
    tabDisplay.keep(compact && compactEdit !== null && compactEdit.carryFronts ? compactFrontsOf(compactEdit) : undefined);
  }, [tabDisplay, measured, keptFronts, compact, compactEdit]);
  const docked = useMemo(() => dockRoot(state.layout), [state.layout]);
  const shown = panelOrder(docked);
  // The main result is always docked. What the user chose for it as an ordinary panel waits until it is one again.
  const intentFor = (id: string) => id === spec.primaryId ? undefined : state.panels?.[id];
  const hiddenIds = spec.panelIds.filter(id => (intentFor(id)?.place.at ?? 'free') !== 'free');

  const [maximizeChrome, setMaximizeChrome] = useState<number | null>(null);
  const maximizedId = !scopeChanged && maximized !== null && shown.includes(maximized) ? maximized : null;
  const stackActive = stored.layout.mode === 'stack' && !narrow;
  const fitSlot = useRef<HTMLDivElement>(null);
  const lastFit = useRef<{ scope: string | null; px: number } | null>(null);
  const canSampleFit = useCallback(
    () => !hasCompactArrangement || (canMeasureRows && !narrowNow.current),
    [hasCompactArrangement, canMeasureRows],
  );
  useLayoutEffect(() => {
    const element = fitSlot.current;
    if (!element || stackActive || !canSampleFit()) return;
    const read = (height: number) => {
      if (height > 0 && canSampleFit()) lastFit.current = { scope: scopeKey, px: Math.floor(height) };
    };
    read(element.getBoundingClientRect().height);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { const entry = entries[entries.length - 1]; if (entry) read(entry.contentRect.height); });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [stackActive, scopeKey, canSampleFit]);
  useRegisterPageFlow(stackActive);

  const onView = useCallback((next: PaneView, reopened: boolean) => {
    setView(next);
    if (reopened) {
      setCompactMemory(current => ({ owner: current.owner, edit: null, kept: null }));
      setMaximized(null);
      setPeek(null);
    }
  }, []);
  const live = useRef({ arrangement, narrow, canMeasureRows, visible, derived, compactCtx, maxRow, stackActive, panels, primaryId, maximizedId, scopeKey });
  useLayoutEffect(() => { live.current = { arrangement, narrow, canMeasureRows, visible, derived, compactCtx, maxRow, stackActive, panels, primaryId, maximizedId, scopeKey }; });
  const handleRef = useWorkspacePreference({
    keys,
    storage,
    view,
    env: { spec, viewport: observed, keys, writable },
    onView,
  });
  const attach = handover?.attach;
  useLayoutEffect(() => attach?.(() => handleRef.current?.newest() ?? null), [attach, handleRef]);
  // Only a committed opening uses it up.
  useEffect(() => { if (captured) handover?.onTaken(captured); }, [captured, handover]);
  /** px that automatic rows (one, or a pair) fill of what the page shows: the scroll container less the workspace offset, toolbar and bottom chips with their gaps, and page bottom padding. */
  const oneRowHeight = useCallback(() => {
    const element = root.current;
    const container = element ? scrollContainerOf(element) : null;
    if (!element) return NEW_ROW_HEIGHT;
    const area = container ? container.clientHeight : window.innerHeight;
    const top = element.getBoundingClientRect().top;
    const offset = container ? top - container.getBoundingClientRect().top + container.scrollTop : top + window.scrollY;
    const toolbar = element.querySelector<HTMLElement>('[data-workspace-toolbar], [data-workspace-actions]');
    const above = toolbar ? toolbar.getBoundingClientRect().height + (parseFloat(getComputedStyle(element).rowGap) || 0) : 0;
    const page = element.closest('[data-platform-page-content]');
    const padding = page ? parseFloat(getComputedStyle(page).paddingBottom) || 0 : 0;
    return Math.floor(area - offset - above - bottomRowRoom(element) - padding);
  }, []);
  /** The area as it is now, or `null` when it cannot be known: the workspace is narrow, waiting for its first width, or has no visible height yet. */
  const readViewport = useCallback((): Viewport | null => {
    const { canMeasureRows, visible, scopeKey: liveScope } = live.current;
    if (!canMeasureRows || narrowNow.current || visible === null) return null;
    const fitBaseline = (lastFit.current?.scope === liveScope ? lastFit.current.px : null) ?? Math.max(NEW_ROW_HEIGHT, visible - TOOLBAR_CHROME);
    return validViewport({ visible, fitBaseline, oneRow: oneRowHeight() }, { canMeasure: true, visible });
  }, [oneRowHeight]);
  const dispatch = useCallback((...commands: Command[]) => {
    const { arrangement, derived, compactCtx } = live.current;
    if (arrangement !== null) {
      setCompactMemory(memory => {
        const previous = memory.edit;
        const base = compactStateOf(previous, arrangement)
          ?? (previous?.carryFronts ? carryCompactFronts(previous, derived) : derived);
        const next = commands.reduce((state, command) => applyCommand(state, command, compactCtx), base);
        const isReset = commands.some(command => command.type === 'reset');
        if (isReset
          && JSON.stringify(next.layout) === JSON.stringify(derived.layout)
          && JSON.stringify(next.panels ?? null) === JSON.stringify(derived.panels ?? null)) {
          return { owner: memory.owner, edit: null, kept: null };
        }
        const chosen = nextCompactChosen(previous?.carryFronts ? previous.chosen : [], commands, next);
        return { owner: memory.owner, edit: { arrangement, state: next, chosen, carryFronts: !isReset }, kept: null };
      });
    } else {
      handleRef.current?.dispatch(commands, readViewport);
    }
  }, [readViewport, handleRef]);
  const projectMove = (edit: MoveEdit) => projectFitDrop(view.state, { spec, viewport: null }, edit);
  const moveScope = useMemo(() => ({ dragScope, scopeKey, panelIdentity }), [dragScope, scopeKey, panelIdentity]);
  const removePanel = useCallback((id: string, onRemove?: () => void) => {
    const { arrangement, derived, compactCtx, panels: livePanels, primaryId: livePrimary } = live.current;
    if (id === livePrimary) return;
    const panel = livePanels.find(candidate => candidate.id === id);
    if (panel?.keep) return;
    const callback = onRemove ?? panel?.onRemove;
    if (!callback) return;
    setMaximized(current => current === id ? null : current);
    setPeek(current => current?.panelId === id ? null : current);
    const command: Command = { type: 'delete', panelId: id };
    handleRef.current?.dispatch([command], readViewport, 'ifTouched');
    if (arrangement !== null) {
      const compactRemoval = { ...compactCtx, spec: { ...compactCtx.spec, panelIds: compactCtx.spec.panelIds.filter(panelId => panelId !== id) } };
      setCompactMemory(memory => {
        const previous = memory.edit;
        const base = compactStateOf(previous, arrangement)
          ?? (previous?.carryFronts ? carryCompactFronts(previous, derived) : derived);
        const next = applyCommand(base, command, compactRemoval);
        return {
          owner: memory.owner,
          edit: {
            arrangement,
            state: next,
            chosen: survivingCompactChosen(previous?.carryFronts ? previous.chosen : [], next),
            carryFronts: previous?.carryFronts ?? true,
          },
          kept: null,
        };
      });
    }
    callback();
  }, [readViewport, handleRef]);
  const savedScroll = useRef<number | null>(null);
  const cancelRestore = useRef<(() => void) | null>(null);
  const rowAlignment = useRef<RowPlacement | null>(null);
  useLayoutEffect(() => () => { rowAlignment.current?.cancel(); }, [dragScope, persistenceScope, stackActive]);
  const revealWatch = useRef<({ panelId: string } & ReturnType<typeof focusRevealedTab>) | null>(null);
  const focusReveal = useCallback((panelId: string) => {
    const element = root.current;
    if (!element) return;
    revealWatch.current?.dispose();
    cancelRestore.current?.();
    rowAlignment.current?.cancel();
    revealWatch.current = { panelId, ...focusRevealedTab(element, panelId) };
  }, []);

  // A reveal persists like a user activation. The seq present at mount counts as handled, unless its sender still waits for an answer.
  const knownIds = panels.map(panel => panel.id).join('|');
  const handledSeq = useRef(revealRequest?.onHandled ? undefined : revealRequest?.seq);
  const revealSeq = revealRequest?.seq;
  const revealId = revealRequest?.panelId;
  const restoreHidden = revealRequest?.restoreHidden;
  const exitMaximize = revealRequest?.exitMaximize;
  const revealFocus = revealRequest?.focus;
  const onRevealHandled = revealRequest?.onHandled;
  const previouslyCommittedPanels = useRef(seenPanels.ids);
  const [dockReveal, setDockReveal] = useState<{ panelId: string; seq: number } | null>(null);
  const localRevealSeq = useRef(0);
  const exitMaximizeView = useCallback(({
    keepPanelId,
    clearSavedScroll = true,
    clearPeek = false,
  }: { keepPanelId?: string; clearSavedScroll?: boolean; clearPeek?: boolean } = {}) => {
    const currentMaximized = live.current.maximizedId;
    const shouldExit = keepPanelId === undefined
      ? true
      : currentMaximized !== null && currentMaximized !== keepPanelId;
    if (shouldExit) {
      if (clearSavedScroll) savedScroll.current = null;
      setMaximized(null);
    }
    if (clearPeek) setPeek(null);
  }, []);
  const revealPanel = useCallback((panelId: string, {
    show = false,
    exitMaximize = false,
    clearSavedScroll = false,
    focus = false,
    seq,
  }: { show?: boolean; exitMaximize?: boolean; clearSavedScroll?: boolean; focus?: boolean; seq?: number }) => {
    if (exitMaximize) {
      exitMaximizeView({ keepPanelId: panelId, clearSavedScroll: focus || clearSavedScroll });
    }
    const activation = { type: 'activate', panelId } as const;
    if (show) dispatch({ type: 'show', panelId }, activation);
    else dispatch(activation);
    // The one-group narrow display has its own selection.
    setDockReveal({ panelId, seq: seq ?? --localRevealSeq.current });
    if (focus) focusReveal(panelId);
  }, [dispatch, exitMaximizeView, focusReveal]);
  useLayoutEffect(() => () => { revealWatch.current?.stopWatching(); }, [revealSeq, revealId]);
  useLayoutEffect(() => () => {
    revealWatch.current?.dispose();
    revealWatch.current = null;
  }, [dragScope, persistenceScope, stackActive]);
  useLayoutEffect(() => {
    const watch = revealWatch.current;
    if (watch && (!shown.includes(watch.panelId) || (maximizedId !== null && maximizedId !== watch.panelId))) {
      watch.dispose();
      revealWatch.current = null;
    }
  });
  useEffect(() => {
    if (!widthReady || revealSeq === undefined || revealId === undefined || revealSeq === handledSeq.current) return;
    handledSeq.current = revealSeq;
    onRevealHandled?.();
    if (!knownIds.split('|').includes(revealId)) {
      if (process.env.NODE_ENV !== 'production') console.error(`[PanelWorkspace] revealRequest names "${revealId}", which is not a panel`);
      return;
    }
    const addedWithReveal = !previouslyCommittedPanels.current.includes(revealId);
    const hidden = revealId !== primaryId && state.panels?.[revealId]?.place.at === 'hidden';
    const restoring = restoreHidden === true && hidden;
    const targetGroup = locate(docked, revealId)?.group;
    if (!restoring && !targetGroup) return;
    let shouldExitMaximize = false;
    if (maximizedId !== null && maximizedId !== revealId) {
      const explicitlyRevealing = exitMaximize === true && (!hidden || restoring);
      if (!restoring && !explicitlyRevealing && !(addedWithReveal && targetGroup)) return;
      shouldExitMaximize = restoring || explicitlyRevealing || !targetGroup?.panels.includes(maximizedId);
    }
    revealPanel(revealId, { show: restoring, exitMaximize: shouldExitMaximize, focus: revealFocus === true, seq: revealSeq });
  }, [widthReady, revealSeq, revealId, restoreHidden, exitMaximize, revealFocus, onRevealHandled, knownIds, primaryId, maximizedId, state, docked, revealPanel]);
  useEffect(() => { previouslyCommittedPanels.current = seenPanels.ids; }, [seenPanels.ids]);
  const setMode = useCallback((mode: 'fit' | 'stack') => {
    if (live.current.narrow) return;
    if (mode === 'stack' && fitSlot.current && !live.current.stackActive && canSampleFit()) {
      const height = fitSlot.current.getBoundingClientRect().height;
      if (height > 0) lastFit.current = { scope: live.current.scopeKey, px: Math.floor(height) };
    }
    dispatch({ type: 'mode', mode });
  }, [dispatch, canSampleFit]);

  // The automatic heights are a viewport projection. Only fixed or inherited heights enter storage.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !canMeasureRows || narrowNow.current || visible === null) return;
    const measure = () => {
      const next = readViewport();
      if (next) setViewport(previous => previous?.visible === next.visible && previous.fitBaseline === next.fitBaseline && previous.oneRow === next.oneRow ? previous : next);
    };
    let deferred = false;
    const dockElement = () => fitSlot.current?.querySelector('[data-dock-layout]') ?? null;
    const schedule = () => {
      if (dockElement()?.hasAttribute('data-dock-resizing')) { deferred = true; return; }
      measure();
    };
    const flushDeferred = (event: Event) => {
      if (!deferred || event.target !== dockElement()) return;
      deferred = false;
      measure();
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const container = scrollContainerOf(element);
    let observed = new Set<Element>();
    const bind = () => {
      const targets = new Set<Element>([element]);
      const toolbar = element.querySelector('[data-workspace-toolbar], [data-workspace-actions]');
      if (toolbar) targets.add(toolbar);
      const bottomChips = bottomRowOf(element);
      if (bottomChips) targets.add(bottomChips);
      mutations?.observe(element, { childList: true });
      // Upstream chrome can move this root even when the scrollport and the root keep their sizes.
      for (let node: HTMLElement = element; node !== container && node.parentElement; node = node.parentElement) {
        for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) targets.add(sibling);
        targets.add(node.parentElement);
        mutations?.observe(node.parentElement, { childList: true });
      }
      observed.forEach(target => { if (!targets.has(target)) resize?.unobserve(target); });
      targets.forEach(target => { if (!observed.has(target)) resize?.observe(target); });
      observed = targets;
    };
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { bind(); schedule(); });
    bind();
    schedule();
    element.addEventListener(RESIZE_END, flushDeferred, true);
    window.addEventListener('resize', schedule);
    return () => {
      resize?.disconnect();
      mutations?.disconnect();
      element.removeEventListener(RESIZE_END, flushDeferred, true);
      window.removeEventListener('resize', schedule);
    };
  }, [canMeasureRows, visible, readViewport]);

  const isFloating = (id: string) => intentFor(id)?.place.at === 'float'
    && panels.some(panel => panel.id === id && panel.float !== false);
  const rememberedEdge = (id: string) => intentFor(id)?.edge ?? null;
  // A remembered edge that `edges` currently disables is a projection only: the saved edge stays, and the panel joins the hidden list (#3594).
  const edgeEnabled = (edge: PanelEdge) => !edgesNarrow && edges.includes(edge);
  const edgeOf = (id: string) => {
    const edge = rememberedEdge(id);
    return edge !== null && edgeEnabled(edge) && panels.find(panel => panel.id === id)?.collapse !== false && !isFloating(id) ? edge : null;
  };
  const hasBottom = hiddenIds.some(id => edgeOf(id) === 'bottom');
  useLayoutEffect(() => {
    const row = hasBottom ? bottomRowOf(root.current) : null;
    const measure = () => { setBottomRoom(row ? bottomRowRoom(root.current) : 0); };
    measure();
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => { observer.disconnect(); };
  }, [hasBottom, densePage]);
  const hiddenListIds = hiddenIds.filter(id => edgesNarrow || (!edgeOf(id) && !isFloating(id)));
  const shape = JSON.stringify({
    narrow,
    temporary: compact && useCompactLayout,
    stack: stored.layout.mode === 'stack',
    presets: presets.map(preset => [preset.id, tx(preset.label)]),
    current: state.preset,
    hidden: hiddenListIds.map(id => [id, titleOf(id), badgeOf(id)?.description ?? null, badgeOf(id)?.tone === 'warning', null]),
  });
  const commands = useMemo<readonly WorkspaceCommand[]>(() => {
    const parsed = JSON.parse(shape) as { narrow: boolean; temporary: boolean; stack: boolean; presets: [string, string][]; current: string; hidden: [string, string, string | null, boolean, string | null][] };
    const presetReason = parsed.temporary ? 'workspaceTemporaryLayout' : 'workspaceCompactPresetOff';
    const modeReason = parsed.temporary ? 'workspaceTemporaryLayout' : 'workspaceModeOff';
    return [
      ...parsed.presets.map(([id, text]): WorkspaceCommand => ({
        id: `${PRESET_PREFIX}${id}`, label: text, kind: 'radio', checked: id === parsed.current, disabled: parsed.narrow, description: parsed.narrow ? m(presetReason) : undefined,
        run: () => {
          if (!live.current.narrow) {
            exitMaximizeView({ clearPeek: true });
            dispatch({ type: 'preset', id });
          }
        },
      })),
      ...(['fit', 'stack'] as const).map((mode): WorkspaceCommand => ({
        id: `${MODE_PREFIX}${mode}`, label: m(mode === 'fit' ? 'workspaceModeFit' : 'workspaceModeStack'), kind: 'radio', group: 'mode', groupLabel: m('workspaceHeightMode'),
        checked: (mode === 'stack') === parsed.stack, disabled: parsed.narrow, description: parsed.narrow ? m(modeReason) : undefined, run: () => { setMode(mode); },
      })),
      ...parsed.hidden.map(([id, text, description, warning, chip]): WorkspaceCommand => ({
        id: `${SHOW_PREFIX}${id}`, label: m('workspaceShowPanel', { title: text }), kind: 'action', description: description ?? undefined, warning: warning || undefined, chip: chip ?? undefined,
        run: () => { revealPanel(id, { show: true, exitMaximize: true, clearSavedScroll: true }); },
        afterClose: () => { focusReveal(id); },
      })),
      {
        id: RESET_ID, label: m('workspaceResetLayout'), kind: 'action',
        run: () => { exitMaximizeView({ clearPeek: true }); dispatch({ type: 'reset' }); },
      },
    ];
  }, [shape, dispatch, exitMaximizeView, revealPanel, focusReveal, setMode, m]);
  const hosted = useRegisterWorkspaceCommands(commands, depth);

  const edgeButtons = useRef(new Map<string, HTMLButtonElement>());
  const hiddenTrigger = useRef<HTMLButtonElement>(null);
  const hiddenMenu = useRef<HTMLDivElement>(null);
  const setEdgeButton = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) edgeButtons.current.set(id, node);
    else edgeButtons.current.delete(id);
  }, []);
  const focusEdge = useCallback((id: string, pressed?: EventTarget | null) => {
    const alive = () => root.current?.isConnected === true;
    if (!(pressed instanceof Node)) {
      focusSoon(() => edgeButtons.current.get(id), undefined, alive);
      return;
    }
    let exempt = true;
    const expire = () => {
      if (!exempt) return;
      exempt = false;
      document.removeEventListener('pointercancel', expire, true);
      document.removeEventListener('pointerdown', expire, true);
      document.removeEventListener('keydown', expire, true);
    };
    document.addEventListener('pointercancel', expire, true);
    document.addEventListener('pointerdown', expire, true);
    document.addEventListener('keydown', expire, true);
    focusSoon(
      () => edgeButtons.current.get(id),
      target => {
        if (!exempt || !(target instanceof Node) || !target.contains(pressed)) return false;
        expire();
        return true;
      },
      alive,
      expire,
    );
  }, []);
  const [edgeTooltipEscapes] = useState(() => new WeakSet<globalThis.KeyboardEvent>());
  const [selectionDragPresses] = useState(() => new WeakSet<PointerEvent>());
  const activePeek = !scopeChanged && peek && state.panels?.[peek.panelId]?.place.at === 'edge' && edgeOf(peek.panelId) !== null ? peek : null;
  const dismissPeek = useCallback((pressed?: EventTarget | null) => {
    setPeek(null);
    if (peek) focusEdge(peek.panelId, pressed);
  }, [peek, focusEdge]);
  const rememberEdgeTooltipEscape = (event: globalThis.KeyboardEvent) => {
    // Radix calls this before it prevents the native Escape event to dismiss the tooltip.
    if (!event.defaultPrevented) edgeTooltipEscapes.add(event);
  };
  const rememberSelectionDragPress = useCallback((event: PointerEvent) => {
    // Selection chip presses belong to this workspace's drag gesture before they reach the document listener.
    selectionDragPresses.add(event);
  }, [selectionDragPresses]);
  const dismissPeekOnEscape = useCallback((event: globalThis.KeyboardEvent) => {
    if (event.key !== 'Escape' || (event.defaultPrevented && !edgeTooltipEscapes.has(event))
      || document.querySelector('[role="menu"][data-state="open"]')) return false;
    dismissPeek();
    return true;
  }, [dismissPeek, edgeTooltipEscapes]);
  const isOutsidePeek = useCallback((event: PointerEvent) => {
    if (!activePeek || !(event.target instanceof Element) || selectionDragPresses.has(event)) return false;
    if (event.target.closest('[data-workspace-edge-panel], [role="menu"], [data-radix-popper-content-wrapper]')) return false;
    // Scrolling this workspace's chip row with its buttons keeps the peek, as scrolling it with a wheel does. The row can be in a portal.
    const scrolled = event.target.closest('[data-workspace-edge-scroll]')?.closest('[data-workspace-edge-row]');
    if (scrolled && Array.from(edgeButtons.current.values()).some(chip => scrolled.contains(chip))) return false;
    const group = event.target.closest<HTMLElement>('[data-dock-floating]');
    if (group?.dataset.dockFloating === activePeek.panelId && root.current?.contains(group)) return false;
    // The engine renders the floating body beside the group. Nested workspaces can reuse its panel id.
    const host = event.target.closest(`[data-dock-panel="${activePeek.panelId}"]`);
    return !host || host.closest('[data-panel-workspace]') !== root.current;
  }, [activePeek, selectionDragPresses]);
  const dismissPeekBeforeGridPress = (event: PointerEvent) => {
    if (!isOutsidePeek(event)) return;
    // DockLayout commits this with the grid activation. The grid press owns focus.
    setPeek(null);
  };
  // Dismissing is durable: a disabled edge that is enabled again does not bring the peek back (#3594).
  useEffect(() => {
    const edge = peek && state.panels?.[peek.panelId]?.edge;
    if (peek && (edgesNarrow || !edges.includes(edge ?? 'top'))) setPeek(null);
  }, [edges, edgesNarrow, peek, state.panels]);
  useEffect(() => {
    if (!activePeek) return;
    const outside = (event: PointerEvent) => { if (isOutsidePeek(event)) dismissPeek(event.target); };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (!dismissPeekOnEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [activePeek, dismissPeek, dismissPeekOnEscape, isOutsidePeek]);
  const floatingPanels = edgesNarrow ? [] : [...Object.entries(state.panels ?? {}).flatMap(([panelId, { place }]) => place.at === 'float' && isFloating(panelId) ? [{ panelId, ...place.box }] : []), ...(activePeek ? [activePeek] : [])];
  const peekPanel = panels.find(panel => panel.id === activePeek?.panelId);
  const peekHeightFloor = Math.max(PEEK_BODY_FLOOR, peekPanel?.preferredHeight ?? 0, peekPanel?.minHeight ?? 0) + PEEK_HEADER_HEIGHT;
  const dockIds = JSON.stringify(panels.filter(panel => shown.includes(panel.id) || floatingPanels.some(item => item.panelId === panel.id)).map(panel => panel.id));
  const dockDeclarations = useMemo<DockPanel[]>(() => panels.map(panel => ({
    id: panel.id, title: tx(panel.title), minWidth: panel.minWidth, minHeight: panel.minHeight, primary: panel.id === primaryId,
    analysisSelectionSourceId: panel.analysisSelectionSourceId,
    render: () => <InWorkspacePanelProvider value>
      <WorkspacePanelRemoveProvider value={panelRemove(panel.id, primaryId, panel, removePanel)}>
        {panel.render()}
      </WorkspacePanelRemoveProvider>
    </InWorkspacePanelProvider>,
  })), [panels, primaryId, removePanel, tx]);
  const dockPanels = useMemo(() => {
    const ids = new Set<string>(JSON.parse(dockIds));
    return dockDeclarations.filter(panel => ids.has(panel.id));
  }, [dockDeclarations, dockIds]);
  // Only labels and badges change the tab renderer; panel body updates do not rebuild it.
  type TabLabel = [title: string, badge: [count: number | null, tone: 'neutral' | 'warning', description: string] | null];
  const tabSignature = JSON.stringify(panels.map(panel => [panel.id, [tx(panel.title), panel.badge ? [panel.badge.count ?? null, panel.badge.tone ?? 'neutral', tx(panel.badge.description)] : null]]));
  const tabLabels = useMemo(() => new Map(JSON.parse(tabSignature) as [string, TabLabel][]), [tabSignature]);
  const renderTab = useCallback((panelId: string) => {
    const [title, badge] = tabLabels.get(panelId) ?? [panelId, null];
    return <><WorkspaceTabTitle title={title} />{badge && <PanelBadge count={badge[0] ?? undefined} tone={badge[1]} description={badge[2]} />}</>;
  }, [tabLabels]);
  const tabA11y = useCallback((panelId: string) => {
    const badge = tabLabels.get(panelId)?.[1];
    return badge ? { description: badge[2] } : undefined;
  }, [tabLabels]);
  const reading = readingOrder(docked);
  const focusTab = (panelId: string) => { focusTabSoon(() => root.current, panelId); };
  const closeFocus = useRef<DockChartCloseFocus | null>(null);
  const moveAdded = useCallback((id: string, target: PanelAddPlacement) => {
    dispatch({ type: 'activate', panelId: id }, { type: 'move', panelId: id, target, added: true });
  }, [dispatch]);
  const [placement, setPlacement] = useState<{ id: string; target: PanelAddPlacement; scope: object } | null>(null);
  const addScope = useMemo(() => ({ dragScope, persistenceScope }), [dragScope, persistenceScope]);
  let addBlocked: string | undefined;
  if (narrow) addBlocked = m('panelAddDropNarrow');
  else if (maximizedId) addBlocked = m('panelAddDropMaximized');
  const addDrag = usePanelAddDrag(fitSlot, { layout: docked, scope: addScope, blocked: addBlocked,
    place: (id, target) => { setPlacement({ id, target, scope: addScope }); } });
  useLayoutEffect(() => {
    if (!placement) return;
    setPlacement(null);
    if (panelAddDrag && !addBlocked && placement.scope === addScope) moveAdded(placement.id, placement.target);
  }, [placement, panelAddDrag, addBlocked, addScope, moveAdded]);
  const moveBelow = (id: string) => {
    dispatch({ type: 'moveBelow', panelId: id });
    return revealRow(id);
  };
  /** The new row's header goes under the sticky chrome once the engine has laid the row out (it grows the box over a few frames, so the alignment is repeated). */
  const revealRow = (panelId: string) => {
    rowAlignment.current?.cancel();
    const element = root.current;
    const port = element ? scrollContainerOf(element) : null;
    if (!element || !port) return;
    const alignment: RowPlacement = {
      isCurrent: () => rowAlignment.current === alignment && root.current === element
        && element.isConnected && live.current.stackActive && scrollContainerOf(element) === port,
      cancel: () => {
        timers.forEach(timer => clearTimeout(timer));
        release();
        if (rowAlignment.current === alignment) rowAlignment.current = null;
      },
    };
    const release = claimRowPlacement(port, alignment);
    rowAlignment.current = alignment;
    const timers = [0, 40, 120, 300].map(delay =>
      setTimeout(() => {
        if (!alignment.isCurrent()) { alignment.cancel(); return; }
        const tab = Array.from(element.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]')).find(item => item.dataset.tabPanelId === panelId);
        const header = tab?.closest<HTMLElement>('.dv-groupview');
        if (header) alignUnderChrome(header, element);
      }, delay));
    return alignment;
  };

  // In a short board pane the strip would cover the rows it stands over: at least as much stays free as it takes, and with bottom chips also room for a peek.
  const stripHeight = primaryStrip && isStripHeight(primaryStrip.height) && visible !== null && primaryStrip.height * 2 <= visible
    && (bottomRoom === 0 || clearRow - primaryStrip.height >= PEEK_LEAST) ? primaryStrip.height : 0;
  const display = stackActive ? layoutForDisplay(stored, { spec, viewport }, maxRow) : undefined;
  let rows: DockRows | undefined;
  if (display?.mode === 'stack') {
    const heights: number[] = [];
    const minimums: number[] = [];
    for (const { node, px } of display.rows) {
      if (px === undefined) break;
      const minimum = rowMinimum(node);
      heights.push(Math.max(px, minimum));
      minimums.push(minimum);
    }
    if (heights.length === display.rows.length) rows = {
      heights, minimums, maximum: clearRow,
      dropBelowLabel: m('workspaceDropBelow'),
      bottomInset: bottomRoom,
      bottomPeekMaxHeight: Math.max(0, clearRow - stripHeight),
      maximizedHeight: maximizeChrome !== null && maximizedId !== null ? Math.max(0, clearRow - maximizeChrome) : undefined,
    };
  }

  const cancelPrimaryFocus = useRef<(() => void) | null>(null);
  const focusPrimaryInPlace = useCallback(() => {
    cancelPrimaryFocus.current?.();
    cancelPrimaryFocus.current = focusTabInPlace(() => root.current, () => [live.current.primaryId, live.current.maximizedId ?? live.current.primaryId]);
  }, []);
  // Passive: the strip's own clean-up may still ask for the focus while the workspace unmounts.
  useEffect(() => () => { cancelPrimaryFocus.current?.(); }, []);
  // Page scroll padding (D8): the browser's own scrolling to a focused element stops under the sticky chrome; the strip claims its own, and one that comes or goes has this claim look for the container again. The CSS variable is defined below the scroll container, so px it is.
  useLayoutEffect(() => {
    const element = root.current;
    const container = element && stackActive ? scrollContainerOf(element) : null;
    if (!element || !container) return;
    return claimScrollPadding(container, stickyChromeHeight(element.closest('[data-platform-page]')));
  }, [stackActive, visible, stripHeight]);

  // Maximize in stack mode (D7): the box is the visible height under the toolbar and above the bottom chips, and the workspace top goes under the sticky chrome; restoring returns the scroll position.
  const hasRows = rows !== undefined;
  const maximizing = hasRows && maximizedId !== null;
  const wasMaximizing = useRef(false);
  /** Every maximize request goes through here: the scroll position is read before the shorter box can clamp it. */
  const requestMaximized = (panelId: string | null) => {
    if (panelId !== null && maximizedId === null && live.current.stackActive && root.current) {
      const container = scrollContainerOf(root.current);
      savedScroll.current = container ? container.scrollTop : null;
    }
    setMaximized(panelId);
  };
  useLayoutEffect(() => {
    cancelRestore.current?.();
    cancelRestore.current = null;
    const was = wasMaximizing.current;
    wasMaximizing.current = maximizing;
    const element = root.current;
    const container = element ? scrollContainerOf(element) : null;
    if (maximizing && !was && element) {
      rowAlignment.current?.cancel();
      const toolbar = element.querySelector<HTMLElement>('[data-workspace-toolbar]');
      setMaximizeChrome(toolbar ? toolbar.getBoundingClientRect().height + (parseFloat(getComputedStyle(element).rowGap) || 0) : 0);
      alignUnderChrome(element, element);
    } else if (!maximizing && was) {
      const saved = savedScroll.current;
      savedScroll.current = null;
      if (hasRows && saved !== null && container) cancelRestore.current = restoreScrollOffset(container, saved);
    } else if (!maximizing && !hasRows) savedScroll.current = null;
    return () => { cancelRestore.current?.(); cancelRestore.current = null; };
  }, [maximizing, hasRows]);

  const groupActions = (group: { panels: string[]; active: string }) => {
    const id = group.active;
    const panel = panels.find(panel => panel.id === id);
    const pin = panel?.pin;
    const floating = floatingPanels.find(panel => panel.panelId === id);
    const isPeek = activePeek?.panelId === id;
    const remembered = floating ? rememberedEdge(id) : null;
    const closeEdge = remembered && edgeEnabled(remembered) ? remembered : floating && edgeEnabled('top') ? 'top' : null;
    // An opted-out panel's stored edge is projected into the hidden list even when that edge is enabled.
    const hidesOnClose = !isPeek && (closeEdge === null || panel?.collapse === false);
    const hideBlocked = panel?.keep ? { reason: tx(panel.keep.reason) } : undefined;
    const area = () => {
      const rect = fitSlot.current?.querySelector('[data-dock-layout]')?.getBoundingClientRect();
      return { width: rect?.width || FLOAT_LARGE.width, height: rect?.height || FLOAT_LARGE.height };
    };
    const collapse = (edge: PanelEdge, { fromMenu }: { fromMenu: boolean }) => {
      setPeek(null); setMaximized(null);
      // A top chip may sit in a DrillLayout path row, outside this workspace's root.
      if (fromMenu) closeFocus.current = () => { focusEdge(id); };
      else focusEdge(id);
      dispatch({ type: 'collapse', panelId: id, edge });
    };
    const float = () => {
      setPeek(null); setMaximized(null);
      // «띄우기» is offered only to a docked panel or the open peek; it opens at the standard place, never in the peek box (#3450).
      const box = clampFloatingPanel({ panelId: id, x: FLOAT_INSET, y: FLOAT_INSET, ...FLOAT_SMALL }, area());
      closeFocus.current = () => { focusTab(id); };
      dispatch({ type: 'float', panelId: id, box: { x: roundDockInput(box.x), y: roundDockInput(box.y), width: roundDockInput(box.width), height: roundDockInput(box.height) } });
    };
    const pinOpen = () => {
      setPeek(null);
      dispatch({ type: 'pinOpen', panelId: id });
      focusTab(id);
    };
    const changeBox = (change: Partial<DockFloatingPanel>) => {
      if (!floating) return;
      const box = clampFloatingPanel({ ...floating, ...change }, area());
      dispatch({ type: 'moveFloat', panelId: id, box: { x: roundDockInput(box.x), y: roundDockInput(box.y), width: roundDockInput(box.width), height: roundDockInput(box.height) } });
      closeFocus.current = () => { focusTab(id); };
    };
    const menu = dockLayoutMenu(docked, id, { maximized: maximizedId !== null && group.panels.includes(maximizedId), orderOf: other => reading.indexOf(other as (typeof reading)[number]) });
    const relativeMoves = panelAddDrag && !addBlocked && !floating ? reading.flatMap(other => {
      const target = other.active === id ? other.panels.find(candidate => candidate !== id) : other.active;
      if (!target) return [];
      return (['top', 'bottom'] as const).map(position => ({
        id: `sdk:move:${target}:${position}`, label: m(position === 'top' ? 'panelMoveAboveGroup' : 'panelMoveBelowGroup', { title: titleOf(target) }),
        onSelect: () => { closeFocus.current = () => { focusTab(id); }; moveAdded(id, { panelId: target, position }); },
      }));
    }) : [];
    /** Runs before the panel is hidden or deleted; the result moves focus once it is gone. */
    const prepareToLeave = () => {
      setMaximized(null);
      return focusGroupAfterLeave(() => root.current, id, () => live.current.primaryId);
    };
    const openRecipe = panelRecipe?.(panel?.declarationId ?? id, id);
    return <WorkspaceGroupActions key={id} panelId={id} title={titleOf(id)} titleOf={titleOf} menu={menu} closeFocus={closeFocus} pin={pin}
      onOpenSettings={panel?.onOpenSettings}
      selectionDrop={canHoldSelection ? panel?.analysisSelectionDrop : undefined}
      menuItems={[...relativeMoves, ...(panelMenuItems?.(id).map(item => ({ ...item, label: tx(item.label) })) ?? [])]}
      recipeItem={openRecipe && { label: tx(PANEL_RECIPE_ITEM), onSelect: openRecipe }}
      edgeActions={id === primaryId || edgesNarrow ? undefined : {
        collapse: panel?.collapse === false ? {} : Object.fromEntries(PANEL_EDGES.filter(edge => edges.includes(edge)).map(edge =>
          [edge, () => { collapse(edge, { fromMenu: true }); }])),
        float: panel?.float !== false && (!floating || activePeek?.panelId === id) ? float : undefined,
        overlay: floating ? {
          pin: pinOpen,
          closeLabel: hidesOnClose ? 'workspaceHide' : 'workspaceCollapse',
          closeBlocked: hidesOnClose ? hideBlocked : undefined,
          close: isPeek ? () => { dismissPeek(); } : () => {
            if (closeEdge && !hidesOnClose) { collapse(closeEdge, { fromMenu: false }); return; }
            setPeek(null); setMaximized(null);
            dispatch(closeEdge ? { type: 'collapse', panelId: id, edge: closeEdge } : { type: 'hide', panelId: id });
            focusTab(primaryId);
          },
          position: isPeek ? undefined : place => {
            const size = area(); changeBox(place === 'top-left' ? { x: FLOAT_INSET, y: FLOAT_INSET } : { x: (size.width - floating.width) / 2, y: (size.height - floating.height) / 2 });
          },
          size: isPeek ? undefined : size => { changeBox(size === 'small' ? FLOAT_SMALL : FLOAT_LARGE); },
        } : undefined,
      }}
      onMaximize={(maximize, fromMenu) => { if (!maximize && fromMenu) closeFocus.current = () => { focusTab(id); }; requestMaximized(maximize ? id : null); }}
      onSplit={position => { if (!menu.maximized && menu.split) { closeFocus.current = () => { focusTab(id); }; const target = menu.split; dispatch({ type: 'split', panelId: id, target: { panelId: target, position } }); } }}
      onMove={target => { closeFocus.current = () => { focusTab(id); }; dispatch({ type: 'move', panelId: id, target: { panelId: target, position: 'center' } }); }}
      onMoveBelow={rows && canMoveBelow(docked, id) ? () => {
        const alignment = moveBelow(id);
        closeFocus.current = () => { focusTabSoon(() => root.current, id, alignment); };
      } : undefined}
      hideBlocked={hideBlocked}
      onRemove={id !== primaryId && (panel?.onRemoveRequest || panel?.onRemove) ? () => {
        if (panel.onRemoveRequest) {
          // The guard may accept before or after the menu has closed; focus moves once both have happened.
          let menuClosed = false;
          let focusLeft: (() => void) | null = null;
          closeFocus.current = opener => {
            menuClosed = true;
            if (focusLeft) focusLeft();
            else opener?.focus();
          };
          panel.onRemoveRequest(onRemoved => {
            const { panels: livePanels, primaryId: livePrimary } = live.current;
            const livePanel = livePanels.find(candidate => candidate.id === id);
            if (id === livePrimary || !livePanel || livePanel.keep) return;
            focusLeft = prepareToLeave();
            if (menuClosed) focusLeft();
            removePanel(id, onRemoved);
          });
          return;
        }
        closeFocus.current = prepareToLeave();
        removePanel(id);
      } : undefined}
      onHide={id === primaryId ? undefined : () => {
        closeFocus.current = prepareToLeave();
        dispatch({ type: 'hide', panelId: id });
      }}
      />;
  };

  const edgeItems = (edge: PanelEdge) => panels.filter(panel => hiddenIds.includes(panel.id) && edgeOf(panel.id) === edge)
    .map(panel => ({ id: panel.id, title: titleOf(panel.id), summary: summaryOf(panel.id), icon: panel.icon }));
  const itemsOn = { left: edgeItems('left'), top: edgeItems('top'), right: edgeItems('right'), bottom: edgeItems('bottom') };
  const edgeSlot = useWorkspaceEdgeSlot(itemsOn.top.length > 0);
  const railPx = (edge: 'left' | 'right') => itemsOn[edge].length ? WORKSPACE_RAIL_PX : 0;
  const hasRight = itemsOn.right.length > 0;
  const peekBox = useCallback((id: string, trigger: HTMLElement, edge: PanelEdge | null) => {
    const dock = fitSlot.current?.querySelector('[data-dock-layout]')?.getBoundingClientRect();
    const area = { width: dock?.width || FLOAT_LARGE.width, height: dock?.height || FLOAT_LARGE.height };
    // From a rail the peek opens at that end of the dock, from a chip row at the chip.
    let x = Math.max(0, trigger.getBoundingClientRect().left - (dock?.left ?? 0));
    if (edge && isRail(edge)) x = edge === 'left' ? 0 : area.width;
    return clampFloatingPanel({ panelId: id, x, y: PEEK_TOP, width: FLOAT_SMALL.width, height: Math.min(FLOAT_SMALL.height, Math.max(1, area.height - PEEK_TOP)) }, area);
  }, []);
  const openPeek = (id: string, trigger: HTMLElement) => {
    if (activePeek?.panelId === id) { dismissPeek(); return; }
    setPeek(peekBox(id, trigger, edgeOf(id)));
  };
  // A change of owner can move a top chip while its workspace and peek stay mounted.
  const previousEdgeOwner = useRef(edgeSlot.owner);
  const peekEdge = activePeek ? edgeOf(activePeek.panelId) : null;
  useLayoutEffect(() => {
    if (previousEdgeOwner.current === edgeSlot.owner) return;
    previousEdgeOwner.current = edgeSlot.owner;
    if (!activePeek || peekEdge !== 'top') return;
    const trigger = edgeButtons.current.get(activePeek.panelId);
    if (!trigger) return;
    const { x } = peekBox(activePeek.panelId, trigger, peekEdge);
    if (x !== activePeek.x) setPeek({ ...activePeek, x });
  }, [activePeek, edgeSlot.owner, peekBox, peekEdge]);

  const destinations: AnalysisPanelDestinations | null = analysisPanelAddition ? {
    ...analysisPanelAddition,
    categorized: hasCategorizedPanels(analysisPanelAddition.items),
    // A panel in view on any of its slots stays only for its `again` mode (#2862 ②); one only collapsed or floating is not offered, as before.
    // `placed` is always the workspace's own value, never a field the menu passed.
    items: analysisPanelAddition.items.flatMap((item): (PanelAddItem & { placed: boolean })[] => {
      const slots = item.slots ?? [item.id];
      // `collapsed` also remembers the edge of a panel pinned open again (#2435), so it means collapsed only while the panel is hidden (#3450).
      const inView = slots.some(slot => shown.includes(slot) && !isFloating(slot));
      if (inView) return item.again ? [{ ...item, placed: true }] : [];
      if (slots.some(slot => (hiddenIds.includes(slot) && state.panels?.[slot]?.edge) || isFloating(slot))) return [];
      return [{ ...item, placed: false }];
    }),
  } : null;
  usePublishAnalysisWorkspace(panels.map(panel => panel.analysisSelectionSourceId ?? panel.id), destinations);
  const toolbar = destinations?.toolbarDraft && destinations.items.length
    ? <><ToolbarAnalysisPanelAdd workspace={destinations} />{toolbarActions}</>
    : toolbarActions;
  const actions = panelAddDrag && toolbar !== undefined ? <PanelAddDragContext.Provider value={addDrag.start}>{toolbar}</PanelAddDragContext.Provider> : toolbar;
  // #3999 (owner decision 1A): no strip box. Inside a DrillLayout the top chips go to the end of its path row; else a plain row above the panels.
  const strip = (edge: PanelEdge) => <WorkspaceEdges edge={edge} items={itemsOn[edge]} label={m(EDGE_LABEL[edge])} peekId={activePeek?.panelId ?? null}
    onPeek={openPeek} onTooltipEscape={rememberEdgeTooltipEscape} setButton={setEdgeButton} alignEnd={edge === 'top' && edgeSlot.host !== null} sticky={edge === 'bottom' && rows !== undefined}
    style={isRail(edge) ? { '--workspace-rail-width': `${railPx(edge)}px` } as CSSProperties : undefined} />;
  const topEdges = strip('top');
  return <WorkspaceDepthProvider value={depth}>
    <WorkspaceEdgeSlotBoundary value={edgeSlot.boundary}>
    <AnalysisPanelAddContext.Provider value={destinations}>
    <div ref={root} data-panel-workspace data-workspace-mode={rows ? 'stack' : 'fit'} data-workspace-compact={compact ? '' : undefined} data-workspace-density={densePage ? 'compact' : undefined} className={cn(rows ? 'flex w-full min-w-0 flex-col' : 'flex h-full min-h-0 w-full min-w-0 flex-col', densePage ? 'gap-1.5' : 'gap-2')}
      onKeyDown={event => {
        if (activePeek) {
          if (!dismissPeekOnEscape(event.nativeEvent)) return;
        } else if (event.key === 'Escape' && !event.defaultPrevented && maximizedId) {
          requestMaximized(null);
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      {!hosted && <WorkspaceToolbar label={tx(label)} commands={commands} onShown={focusReveal} actions={actions} hiddenFocus={{ trigger: hiddenTrigger, menu: hiddenMenu }} />}
      <WorkspaceEdgeFocus root={root} primaryId={primaryId} edgeButtons={edgeButtons} hiddenTrigger={hiddenTrigger} hiddenMenu={hiddenMenu}
        hiddenIds={hiddenListIds} peekId={activePeek?.panelId} edgeOf={edgeOf} />
      {hosted && actions !== undefined && <div data-workspace-actions className="flex items-center justify-end gap-2">{actions}</div>}
      {edgeSlot.host ? createPortal(topEdges, edgeSlot.host) : topEdges}
      <div data-workspace-frame className={cn('flex min-w-0 flex-col', !rows && 'min-h-0 flex-1', stripHeight > 0 && 'relative')}>
        <div className={cn('grid min-w-0', hasRight ? 'grid-cols-[var(--workspace-free-start)_minmax(0,1fr)_var(--workspace-free-end)]' : 'grid-cols-[var(--workspace-free-start)_minmax(0,1fr)]', !rows && 'min-h-0 flex-1')}
          style={{ '--workspace-free-start': `${railPx('left')}px`, '--workspace-free-end': hasRight ? `${railPx('right')}px` : undefined } as CSSProperties}>
          {strip('left')}
          <div ref={fitSlot} data-workspace-dock className={cn('col-start-2 min-h-0 min-w-0', canHoldSelection && 'relative [&>[data-dock-layout]]:isolate', addDrag.overlays && 'isolate')}>
            <WorkspaceQueryHeads><TooltipProvider><DockLayoutBase panels={dockPanels} layout={state.layout} label={tx(label)} rows={rows} reveal={dockReveal} renderTab={renderTab} tabA11y={tabA11y}
              layoutScope={persistenceScope} scrollScope={dragScope} gestureScope={moveScope}
              floating={edgesNarrow ? undefined : { panels: floatingPanels, peekId: activePeek?.panelId, peekEdge: peekEdge ?? undefined, peekHeightFloor, onDismissPeek: () => { dismissPeek(); },
                onBeforeGridPress: activePeek ? dismissPeekBeforeGridPress : undefined }}
              pointerMove={!narrow && state.layout.mode === 'fit' ? { project: projectMove, scope: moveScope, stored } : undefined}
              onEdit={edit => {
                if (edit.kind === 'drop' && 'below' in edit.target) {
                  if (edit.panels[0]) moveBelow(edit.panels[0]);
                  return;
                }
                if (edit.kind === 'activate' && !edit.user) return;
                if (edit.kind === 'float' && edit.panel.panelId === activePeek?.panelId) return;
                dispatch({ type: 'engineEdit', edit });
              }}
              maximizedPanelId={maximizedId} onMaximizedChange={requestMaximized}
              renderGroupActions={groupActions} mergeChartHead
              separatorLabel={({ dir, before: [before], after: [after] }) => {
                if (before === undefined) return m('workspaceLayout');
                if (after === undefined) return m('workspaceSeparatorRowBottom', { before: titleOf(before) });
                return m(dir === 'row' ? 'workspaceSeparatorColumns' : 'workspaceSeparatorRows', { before: titleOf(before), after: titleOf(after) });
              }}
              narrow={compactSpec ? false : narrow} /></TooltipProvider></WorkspaceQueryHeads>
            {canHoldSelection && <WorkspaceSelectionDrag root={fitSlot} panels={panels} onPress={rememberSelectionDragPress} />}
            {panelAddDrag && <>{addDrag.overlays}<p role="status" data-panel-add-status className={addDrag.status ? 'pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-md border border-border-subtle bg-surface-canvas px-2 py-1 text-sm text-text-primary' : 'sr-only'}>{addDrag.status}</p></>}
          </div>
          {strip('right')}
        </div>
        {primaryStrip && stripHeight > 0 && stackActive && maximizedId === null && <WorkspacePrimaryStrip root={root} primaryId={primaryId}
          label={tx(primaryStrip.label)} height={stripHeight} render={primaryStrip.render} onFocusLost={focusPrimaryInPlace} />}
      </div>
      {/* Never in the drill path row: that row is above the panels. */}
      {strip('bottom')}
    </div>
    </AnalysisPanelAddContext.Provider>
    </WorkspaceEdgeSlotBoundary>
  </WorkspaceDepthProvider>;
}
