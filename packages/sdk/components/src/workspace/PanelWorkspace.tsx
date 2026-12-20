import { locate, panelOrder, readingOrder } from '../dock/engine/tree';
import { usePublishAnalysisWorkspace } from '../chart/NextAnalysisBridge';
import { ToolbarAnalysisPanelAdd } from '../chart/NextAnalysisItems';
import { useCompactPageDensity } from '../pageDensity';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { useI18n, useMessages, usePlatformOptional, type AnalysisSelectionChip, type Text } from '@ap/kernel';
import { useReadOnlyPreviewTabs } from '@ap/kernel/host';
import { cn, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, useIsTruncated } from '@ap/ui';
import type { LucideIcon } from 'lucide-react';
import type { DockChartCloseFocus } from '../dock/DockChartHead';
import { focusRevealedTab, focusSoon, focusTabSoon } from '../dock/focusTab';
import { DockLayoutBase } from '../dock/DockLayout';
import type { MoveEdit } from '../dock/dockMoveGeometry';
import type { DockPanel, DockRows } from '../dock/dockTypes';
import { DOCK_GAP } from '../dock/layoutGeometry';
import { dockLayoutMenu } from '../dock/layoutMenu';
import { clampFloatingPanel, readDockShare, roundDockInput, type DockFloatingPanel, type PanelEdge } from '../dock/schema';
import { useRegisterWorkspaceCommands, useWorkspaceDepth, WorkspaceDepthProvider, type WorkspaceCommand } from '../dock/WorkspaceCommandsHost';
import { InWorkspacePanelProvider, WorkspacePanelRemoveProvider, type WorkspacePanelRemove } from './panelContext';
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
import { standaloneWorkspaceKeys, storedWorkspaceDeletesPanels, workspaceStorageKeys, type PanelWorkspaceStorage } from './state/storage';
import { applyCommand } from './state/commands';
import { readWorkspace, normalizeWorkspace } from './state/read';
import { layoutForDisplay, type RowCaps } from './state/rows';
import { applyWorkspaceCommands, openScope, reconcileWorkspaceDeclaration, settleOpeningRows } from './state/scope';
import { createWorkspaceStore, getWorkspaceStore, parseStoreEntry, type StoreEntry, type WorkspaceSlot } from './state/store';
import { projectFitDrop } from './fitDrop';
import type { Command, Ctx, PanelWorkspaceLayout, Viewport, WorkspacePanelSplit, WorkspaceSpec, WorkspaceState } from './state/types';
import { canMoveBelow, dockRoot, rowMinimumOf, rowPreferredOf, validPreferred, WORKSPACE_ID, WORKSPACE_PANEL_ID, NEW_ROW_HEIGHT } from '../dock/workspaceGeometry';
import { useRegisterPageFlow } from '../pageFlow';
import { alignUnderChrome, claimRowPlacement, restoreScrollOffset, scrollContainerOf, stickyChromeHeight, useVisibleAreaHeight, type RowPlacement } from '../visibleArea';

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
   * Stable slot identifier (`^[a-z][a-z0-9._-]{0,1023}$`). The 1,024-character cap bounds the local layout record and fits every v1 instance ID losslessly (200 UTF-16 code units escape to at most 1,015 characters), and the static alphabet keeps data values out of storage keys.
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
  /** Icon in the collapsed left rail; absent = first character of the translated title. */
  icon?: LucideIcon;
  /** Collapse is on by default. False removes collapse actions; summary appears beside the top tab's title. */
  collapse?: false | { summary?: Text };
  /** Floating inside the workspace is on by default. The primary panel can never float. */
  float?: false;
  render: () => ReactNode;
  /** Opt-in for user-added panels only. Delete calls the consumer to remove the panel from its configuration. Primary panels ignore it. */
  onRemove?: () => void;
  /** Exactly one panel is primary (the first when none is): it can never be hidden and keeps the space other panels free. */
  primary?: boolean;
  /** px; default 240 × 160. */
  minWidth?: number;
  minHeight?: number;
  /**
   * px of the panel body (below the 40px strip) at which its content does not overflow. A stacked row whose panels declare it starts that tall (the
   * tallest panel of a row; rows stacked inside a row add up), within the row's minimum and the visible height. Undeclared rows keep the default.
   * A stored stack row below its preferred height is raised once for a new or increased declaration (#2786), within the row's limits.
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
   * Where the panel opens when the layout does not hold it yet (#2398): absent = a tab in the primary panel's group; `'below'` = a new last row
   * (full width). Applies when the panel first joins `panels` (a panel the user added) and to presets that do not name it. A layout the user
   * already arranged, stored or not, is never moved by it. `{ row }` gives same-row panels a shared lower row in declaration
   * order. The workspace keeps its height and split as members leave or return.
   */
  placement?: 'below' | { row: string };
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
   * `initialPreset` only while it is still `stackPreset`'s: a layout the user changed is kept. An unknown id is ignored. Nothing stored is rewritten on load.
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
   * An unknown `panelId` and a repeated `seq` do not activate a panel. A request present on mount is not applied.
   */
  revealRequest?: { panelId: string; seq: number; restoreHidden?: boolean; exitMaximize?: boolean; focus?: boolean } | null;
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
   * Opt-in (#2416): the menu's own workspace actions, e.g. `PanelAddMenu`. Drawn at the end of the workspace toolbar, right-aligned before the
   * height-mode `⋯`; inside a command host (the board), where the toolbar is not drawn, they get a right-aligned row above the panels.
   * Absent = output unchanged.
   */
  toolbarActions?: ReactNode;
  /** Lets declared `PanelAddMenu` rows in `toolbarActions` split above or below a group. `onAdd` declares that panel in the same update. */
  panelAddDrag?: boolean;
  /** Catalog and add handler for panels that follow the chart's URL selection. */
  analysisPanelAddition?: AnalysisPanelAddition;
  /** Enabled collapsed edges. Default left and top; an empty array disables the edge strips. Below 692px strips and floating are off. */
  edges?: ('left' | 'top')[];
};

const DEFAULT_COMPACT_BELOW = 900;
/** px: the visible height assumed until the first measure (and where nothing can be measured). */
const DEFAULT_VISIBLE = 900;
/** px: the toolbar row and its gap, for the baseline of a workspace that has not been shown fitted yet. */
const TOOLBAR_CHROME = 48;
const WORKSPACE_RAIL_PX = 36;
const EDGE_BREAKPOINT = 692;
const DEFAULT_EDGES: PanelEdge[] = ['left', 'top'];
const FLOAT_SMALL = { width: 560, height: 440 };
const FLOAT_LARGE = { width: 760, height: 560 };
const FLOAT_INSET = 8;
const PEEK_TOP = 48;
/** Body fallback for fill-height content, plus the workspace's single panel header. */
const PEEK_BODY_FLOOR = 200;
const PEEK_HEADER_HEIGHT = 42;
const validRemovedSeq = (request: PanelWorkspaceProps['removedPanels']): number | null =>
  request !== undefined && request !== null && Number.isFinite(request.seq) ? request.seq : null;

/** Body remove action of one panel: the primary panel and a kept panel refuse and name why (panelContext `useWorkspacePanelRemove`). */
const panelRemove = (id: string, primaryId: string, panel: PanelWorkspacePanel | undefined, removePanel: (id: string, onRemove?: () => void) => void): WorkspacePanelRemove => {
  if (id === primaryId) return { remove: () => {}, blocked: COMPONENTS_MESSAGES.workspacePrimaryBlocked };
  if (panel?.keep) return { remove: () => {}, blocked: panel.keep.reason };
  return { remove: onRemove => removePanel(id, onRemove), blocked: null };
};

/** Development-only diagnostics; production renders on with the repair rules of the state. */
function useDevChecks(props: PanelWorkspaceProps) {
  const { panels, awayPanels, presets, initialPreset, compactPreset, stackPreset, persistKey } = props;
  const hasCompactLayout = props.compactLayout !== undefined;
  const signature = JSON.stringify([panels.map(panel => [panel.id, panel.primary === true]), awayPanels, presets.map(preset => preset.id),
    initialPreset, compactPreset, hasCompactLayout, stackPreset, persistKey]);
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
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

function WorkspaceBody({ panels, primaryId, awayPanels, panelSplits, presets: given, initialPreset, defaultLayoutRevision, compactPreset, compactLayout, stackPreset, label, compactBelow = DEFAULT_COMPACT_BELOW, initialMode, revealRequest, removedPanels, toolbarActions, analysisPanelAddition, panelMenuItems, panelAddDrag, panelRecipe, edges = DEFAULT_EDGES, persistenceScope, keys, storage, dragScope, canHoldSelection }: PanelWorkspaceProps & WorkspacePersistence & { primaryId: string; dragScope: object; canHoldSelection: boolean }) {
  const readOnly = useReadOnlyPreviewTabs() !== null;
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
  const declaredRows = new Map<string, string[]>();
  for (const panel of panels) {
    if (typeof panel.placement !== 'object') continue;
    const { row } = panel.placement;
    const members = declaredRows.get(row);
    if (members) members.push(panel.id);
    else declaredRows.set(row, [panel.id]);
  }
  const sharedRows = Array.from(declaredRows, ([id, members]) => ({ id, panels: members }));
  const splitUnits = panelSplits && Object.fromEntries(Object.entries(panelSplits).flatMap(([id, split]) => {
    const units = readDockShare('before' in split ? split.share : split.below);
    if (units === undefined) return [];
    const value: WorkspacePanelSplit = 'before' in split ? { before: split.before, share: units } : { below: units };
    return [[id, value] as const];
  }));
  const panelIds = panels.map(panel => panel.id);
  const away = awayPanels?.length ? new Set(awayPanels.filter(id => !panelIds.includes(id))) : undefined;
  const spec: WorkspaceSpec = { panelIds, awayIds: away, primaryId, presets, initialPreset, rowMinimum, initialMode, stackPreset, below, panelSplits: splitUnits, sharedRows, preferredHeights: declaredHeights, rowPreferred, preserveStackRowHeight };
  const titleOf = (id: string) => { const panel = panels.find(candidate => candidate.id === id); return panel ? tx(panel.title) : id; };
  /** The panel's badge with its description localised. */
  const summaryOf = (id: string) => { const panel = panels.find(candidate => candidate.id === id); const summary = panel?.collapse && panel.collapse.summary !== undefined ? panel.collapse.summary : panel?.minimize?.summary; return summary ? tx(summary) : ''; };
  const badgeOf = (id: string) => { const badge = panels.find(candidate => candidate.id === id)?.badge; return badge ? { count: badge.count, tone: badge.tone ?? 'neutral', description: tx(badge.description) } : undefined; };

  const root = useRef<HTMLDivElement>(null);
  const visible = useVisibleAreaHeight(root, true);
  const maxRow = visible ?? DEFAULT_VISIBLE;
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const ctx: Ctx = { spec, viewport };
  const scopeKey = persistenceScope ?? null;
  const keyId = keys?.current ?? null;
  const store = useMemo(
    () => readOnly ? createWorkspaceStore(null, null) : getWorkspaceStore(keys, storage),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` keeps the mounted non-persistent store when `keys` gets a new object identity for the same key and storage is refused.
    [keyId, storage, readOnly],
  );
  const readOnlySource = useMemo(
    () => readOnly && keys ? getWorkspaceStore(keys, storage) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` matches the store identity key above.
    [keyId, storage, readOnly],
  );
  const subscribeStore = useCallback((listener: () => void) => store.subscribe(scopeKey, listener), [store, scopeKey]);
  const getStoreSnapshot = useCallback(() => store.read(scopeKey), [store, scopeKey]);
  const entry = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
  const rawEntry = readOnlySource && entry.kind === 'empty' ? readOnlySource.read(scopeKey) : entry;
  const panelIdentity = JSON.stringify([primaryId, spec.panelIds, away && [...away].sort(), initialPreset, initialMode, stackPreset, defaultLayoutRevision, below, sharedRows, panelSplits,
    panels.map(panel => [panel.id, panel.minHeight, panel.minWidth, panel.preferredHeight, panel.preserveStackRowHeight]), presets.map(preset => [preset.id, preset.layout])]);
  const declaration = { scope: scopeKey, identity: panelIdentity, ids: spec.panelIds, defaultLayoutRevision };
  const [seenPanels, setSeenPanels] = useState(declaration);
  const removedSeq = validRemovedSeq(removedPanels);
  const [seenRemovedSeq, setSeenRemovedSeq] = useState<number | null>(() => removedSeq);
  // Below `compactBelow` the declared compact arrangement is shown in memory.
  // Only the side of `compactBelow` is state: a resize that stays on one side re-renders nothing (#823).
  const [narrow, setNarrow] = useState(false);
  const [edgesNarrow, setEdgesNarrow] = useState(false);
  // The side of `compactBelow` as the effects below must see it in the very commit that learns it (the state is still last render's there).
  const narrowNow = useRef(false);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    // Seeded before the first paint: a narrow first view must not measure or store rows.
    const width = element.getBoundingClientRect().width;
    if (width > 0) { narrowNow.current = width < compactBelow; setNarrow(narrowNow.current); setEdgesNarrow(width < EDGE_BREAKPOINT); }
    const observer = new ResizeObserver(entries => { const entry = entries[entries.length - 1]; if (entry) { narrowNow.current = entry.contentRect.width < compactBelow; setNarrow(narrowNow.current); setEdgesNarrow(entry.contentRect.width < EDGE_BREAKPOINT); } });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [compactBelow]);
  const useCompactLayout = compactLayout !== undefined && compactPreset === undefined;
  const compactSpec = useCompactLayout
    ? { ...presets.find(preset => preset.id === initialPreset) ?? firstPreset, layout: compactLayout }
    : compactLayout === undefined ? presets.find(preset => preset.id === compactPreset) : undefined;
  const compactKey = narrow && compactSpec ? JSON.stringify([compactSpec.id, compactSpec.layout]) : null;
  const compact = compactKey !== null;
  const compactCtx = useCompactLayout && compactSpec
    ? { spec: { ...spec, presets: presets.map(preset => preset.id === compactSpec.id ? compactSpec : preset) }, viewport: null }
    : { spec, viewport: null };
  const [compactEdit, setCompactEdit] = useState<{ key: string; state: WorkspaceState } | null>(null);
  const compactState = compactEdit?.key === compactKey ? compactEdit.state : null;
  if (compactEdit !== null && compactState === null) setCompactEdit(null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const [peek, setPeek] = useState<DockFloatingPanel | null>(null);

  const scopeChanged = seenPanels.scope !== scopeKey;
  const removing = !scopeChanged && removedSeq !== null && removedSeq !== seenRemovedSeq;
  const declarationChanged = !scopeChanged && seenPanels.identity !== panelIdentity;
  const deleteIds = removing && removedPanels
    ? [...new Set(removedPanels.ids)].filter(id => id !== primaryId && !spec.panelIds.includes(id))
    : [];
  const [firstDeleted, ...remainingDeleted] = deleteIds;
  const deleteCommand: Command | null = firstDeleted !== undefined
    ? { type: 'delete', panelId: firstDeleted, panelIds: remainingDeleted }
    : null;

  const [openingView, setOpeningView] = useState<{ scope: string | null; caps: RowCaps | null; viewportSettled: boolean; edited: boolean; opened: boolean }>(
    () => ({ scope: scopeKey, caps: null, viewportSettled: false, edited: false, opened: false }),
  );
  const currentCaps = openingView.scope === scopeKey ? openingView.caps : null;
  const currentSettled = openingView.scope === scopeKey && openingView.viewportSettled;
  const currentEdited = openingView.scope === scopeKey && openingView.edited;
  const currentOpened = openingView.scope === scopeKey && openingView.opened;

  let baseSlot: WorkspaceSlot;
  let baseCaps: RowCaps | null = currentCaps;
  let needsCommit = false;
  let shouldPersistCommit = false;
  if (rawEntry.kind !== 'slot' || ((scopeChanged || !currentOpened) && !rawEntry.slot.edited)) {
    const input = rawEntry.kind === 'slot'
      ? parseStoreEntry(rawEntry.serialized === null ? { kind: 'empty' } : { kind: 'raw', serialized: rawEntry.serialized })
      : parseStoreEntry(rawEntry);
    const opened = openScope(ctx, input);
    baseSlot = {
      state: opened.state,
      edited: false,
      hasStoredState: opened.hasStoredState,
      openingState: opened.state,
    };
    baseCaps = null;
    needsCommit = true;
  } else {
    baseSlot = rawEntry.slot;
    if (scopeChanged || !currentOpened) {
      const reconciled = reconcileWorkspaceDeclaration({ state: baseSlot.state, caps: baseCaps }, ctx, baseSlot.seen ?? baseSlot.state.layout);
      if (reconciled.state !== baseSlot.state || reconciled.caps !== baseCaps) {
        baseSlot = { ...baseSlot, state: reconciled.state, seen: baseSlot.state.layout };
        baseCaps = reconciled.caps;
        needsCommit = true;
      }
    }
  }

  let presentedSlot = baseSlot;
  let nextCaps = baseCaps;
  let nextSettled = currentSettled;
  let nextEditedFlag = currentEdited;
  if (removing || declarationChanged) {
    const afterDeletes = deleteCommand
      ? applyWorkspaceCommands({ state: baseSlot.state, caps: baseCaps }, [deleteCommand], ctx)
      : { state: baseSlot.state, caps: baseCaps };
    const followDefault = defaultLayoutRevision !== undefined && defaultLayoutRevision !== seenPanels.defaultLayoutRevision
      && !baseSlot.hasStoredState && !baseSlot.edited && !currentEdited;
    let reconciled = afterDeletes;
    let openingState = baseSlot.openingState;
    if (followDefault) {
      const nextState = readWorkspace(null, spec, ctx);
      reconciled = { state: nextState, caps: null };
      openingState = nextState;
    } else if (declarationChanged) {
      reconciled = reconcileWorkspaceDeclaration(afterDeletes, ctx, baseSlot.seen ?? baseSlot.state.layout);
    }
    nextCaps = reconciled.caps;
    const deletedChange = afterDeletes.state !== baseSlot.state;
    const memoryDeleteWrite = deletedChange && (currentEdited || baseSlot.edited || baseSlot.hasStoredState);
    const persistedRaw = rawEntry.kind === 'slot' ? rawEntry.serialized : rawEntry.kind === 'raw' ? rawEntry.serialized : null;
    const storedDeleteWrite = !memoryDeleteWrite && deleteIds.length > 0 && keys !== null && !readOnly
      && persistedRaw !== null && storedWorkspaceDeletesPanels(parseStoreEntry({ kind: 'raw', serialized: persistedRaw }), deleteIds, ctx);
    shouldPersistCommit = memoryDeleteWrite || storedDeleteWrite
      || (currentEdited && reconciled.state !== baseSlot.state);
    nextEditedFlag = shouldPersistCommit || currentEdited;
    const nextSlotEdited = shouldPersistCommit || baseSlot.edited;
    if (reconciled.state !== baseSlot.state || nextSlotEdited !== baseSlot.edited || openingState !== baseSlot.openingState) {
      presentedSlot = {
        ...baseSlot,
        state: reconciled.state,
        edited: nextSlotEdited,
        openingState,
        seen: deleteCommand ? baseSlot.state.layout : undefined,
      };
      needsCommit = true;
    } else if (shouldPersistCommit) {
      needsCommit = true;
    }
  } else if (!currentSettled && presentedSlot.state.layout.mode === 'stack' && !narrow && viewport !== null) {
    const settled = settleOpeningRows(presentedSlot.state, { state: presentedSlot.openingState, hasStoredState: presentedSlot.hasStoredState }, { spec, viewport });
    presentedSlot = {
      ...presentedSlot,
      state: settled.state,
      openingState: settled.opened.state,
    };
    nextCaps = settled.caps;
    nextSettled = true;
    needsCommit = true;
  }

  const storedState = presentedSlot.state;
  const caps = nextCaps;

  // Flush the departing scope on scope switch and any pending edit on unmount.
  const previousScope = useRef(scopeKey);
  const syncRef = useRef({
    panelIds: spec.panelIds, deleteIds, deleteCommand, compactCtx, compactState,
  });
  useLayoutEffect(() => {
    syncRef.current = { panelIds: spec.panelIds, deleteIds, deleteCommand, compactCtx, compactState };
  });
  useLayoutEffect(() => {
    const { panelIds: currentIds, deleteIds: currentDeleteIds, deleteCommand: currentDelete, compactCtx: currentCompactCtx, compactState: currentCompactState } = syncRef.current;
    if (previousScope.current !== scopeKey) {
      previousScope.current = scopeKey;
      store.flush();
      setSeenPanels({ scope: scopeKey, identity: panelIdentity, ids: currentIds, defaultLayoutRevision });
      setSeenRemovedSeq(removedSeq);
      setOpeningView({ scope: scopeKey, caps: nextCaps, viewportSettled: nextSettled, edited: nextEditedFlag, opened: true });
      setCompactEdit(null);
      setMaximized(null);
      setPeek(null);
      return;
    }
    if (openingView.scope !== scopeKey || openingView.caps !== nextCaps || openingView.viewportSettled !== nextSettled || openingView.edited !== nextEditedFlag || !openingView.opened) {
      setOpeningView({ scope: scopeKey, caps: nextCaps, viewportSettled: nextSettled, edited: nextEditedFlag, opened: true });
    }
    if (removing) setSeenRemovedSeq(removedSeq);
    if (declarationChanged) setSeenPanels({ scope: scopeKey, identity: panelIdentity, ids: currentIds, defaultLayoutRevision });
    if (removing && maximized !== null && currentDeleteIds.includes(maximized)) setMaximized(null);
    if (removing && peek !== null && !currentIds.includes(peek.panelId)) setPeek(null);
    if ((removing || declarationChanged) && compactKey !== null && currentCompactState !== null) {
      const compactDeleted = currentDelete
        ? applyCommand(currentCompactState, currentDelete, currentCompactCtx)
        : currentCompactState;
      const nextCompact = declarationChanged ? normalizeWorkspace(compactDeleted, currentCompactCtx, 'live', currentCompactState.layout) : compactDeleted;
      if (nextCompact !== currentCompactState) setCompactEdit({ key: compactKey, state: nextCompact });
    }
  }, [
    scopeKey,
    openingView.scope,
    openingView.caps,
    openingView.viewportSettled,
    openingView.edited,
    openingView.opened,
    nextCaps,
    nextSettled,
    nextEditedFlag,
    removing,
    removedSeq,
    declarationChanged,
    panelIdentity,
    defaultLayoutRevision,
    maximized,
    peek,
    compactKey,
    store,
  ]);
  useLayoutEffect(() => {
    if (!needsCommit) return;
    store.commit(scopeKey, entry, presentedSlot, {
      persist: shouldPersistCommit && !readOnly,
      declaredIds: spec.panelIds,
    });
  });
  useLayoutEffect(() => () => { store.flush(); }, [store]);
  const stored = storedState;
  const derived = compactSpec && compact ? applyCommand({ ...stored, layout: { mode: 'fit', root: dockRoot(stored.layout) } },
    { type: 'preset', id: compactSpec.id }, compactCtx) : stored;
  const state = compact ? (compactState ?? derived) : stored;
  const docked = useMemo(() => dockRoot(state.layout), [state.layout]);
  const shown = panelOrder(docked);
  const hiddenIds = spec.panelIds.filter(id => {
    const intent = state.panels?.[id];
    return intent !== undefined && intent.place.at !== 'free';
  });

  const [maximizeChrome, setMaximizeChrome] = useState<number | null>(null);
  const maximizedId = !scopeChanged && maximized !== null && shown.includes(maximized) ? maximized : null;
  const stackActive = stored.layout.mode === 'stack' && !narrow;
  const fitSlot = useRef<HTMLDivElement>(null);
  const lastFit = useRef<number | null>(null);
  useLayoutEffect(() => {
    const element = fitSlot.current;
    if (!element || stackActive) return;
    const read = (height: number) => { if (height > 0) lastFit.current = Math.floor(height); };
    read(element.getBoundingClientRect().height);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { const entry = entries[entries.length - 1]; if (entry) read(entry.contentRect.height); });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [stackActive]);
  useRegisterPageFlow(stackActive);

  const live = useRef({ store, scopeKey, entry, presentedSlot, caps, viewportSettled: nextSettled, edited: nextEditedFlag, compactKey, narrow, derived, ctx, compactCtx, maxRow, stackActive, panels, primaryId, maximizedId, readOnly });
  useLayoutEffect(() => { live.current = { store, scopeKey, entry, presentedSlot, caps, viewportSettled: nextSettled, edited: nextEditedFlag, compactKey, narrow, derived, ctx, compactCtx, maxRow, stackActive, panels, primaryId, maximizedId, readOnly }; });
  /** px that make one row fill what the page shows: the scroll container less the workspace offset, toolbar and its gap, and page bottom padding. */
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
    return Math.floor(area - offset - above - padding);
  }, []);
  const readViewport = useCallback((): Viewport => ({
    visible: live.current.maxRow,
    fitBaseline: lastFit.current ?? Math.max(NEW_ROW_HEIGHT, live.current.maxRow - TOOLBAR_CHROME),
    oneRow: oneRowHeight(),
  }), [oneRowHeight]);
  const dispatch = useCallback((...commands: Command[]) => {
    const { store, scopeKey, entry, presentedSlot, compactKey, derived, ctx, compactCtx, narrow, readOnly } = live.current;
    if (compactKey !== null) {
      setCompactEdit(previous => ({
        key: compactKey,
        state: commands.reduce((state, command) => applyCommand(state, command, compactCtx),
          previous?.key === compactKey ? previous.state : derived),
      }));
    } else {
      const fitDrop = derived.layout.mode === 'fit' && commands.length === 1
        && commands[0]?.type === 'engineEdit' && commands[0].edit.kind === 'drop' && !('below' in commands[0].edit.target);
      const context = { ...ctx, viewport: narrow || fitDrop ? null : readViewport() };
      const current: StoreEntry = store.read(scopeKey);
      const baseSlot = current.kind === 'slot' ? current.slot
        : current === entry ? presentedSlot : null;
      if (!baseSlot) return;
      const accepted = store.dispatch(scopeKey, commands, context, baseSlot.state, {
        declaredIds: ctx.spec.panelIds,
        persist: !readOnly,
        caps: live.current.caps,
        onCaps: updated => {
          live.current.caps = updated;
          setOpeningView(previous => previous.scope === scopeKey && previous.caps !== updated
            ? { ...previous, caps: updated } : previous);
        },
        ...(current.kind === 'slot' ? {} : { expected: current, seed: baseSlot }),
      });
      if (accepted && !readOnly) {
        const after = store.read(scopeKey);
        if (after.kind === 'slot' && after.slot.state !== baseSlot.state) {
          live.current.edited = true;
          setOpeningView(previous => previous.scope === scopeKey && !previous.edited
            ? { ...previous, edited: true } : previous);
        }
      }
    }
  }, [readViewport]);
  const projectMove = (edit: MoveEdit) => projectFitDrop({ state: storedState, caps }, { spec, viewport: null }, edit);
  const moveScope = useMemo(() => ({ dragScope, scopeKey, panelIdentity }), [dragScope, scopeKey, panelIdentity]);
  const removePanel = useCallback((id: string, onRemove?: () => void) => {
    const { store, scopeKey, entry, presentedSlot, edited: liveEdited, compactKey, narrow, derived, ctx, compactCtx, panels: livePanels, primaryId: livePrimary, readOnly } = live.current;
    if (id === livePrimary) return;
    const panel = livePanels.find(candidate => candidate.id === id);
    if (panel?.keep) return;
    const callback = onRemove ?? panel?.onRemove;
    if (!callback) return;
    setMaximized(current => current === id ? null : current);
    setPeek(current => current?.panelId === id ? null : current);
    const command: Command = { type: 'delete', panelId: id };
    // The callback removes the declaration. Purge the record here so its hidden intent cannot survive as a step absence.
    const spec = { ...ctx.spec, panelIds: ctx.spec.panelIds.filter(panelId => panelId !== id) };
    const context = { spec, viewport: narrow ? null : readViewport() };
    const current = store.read(scopeKey);
    const baseSlot = current.kind === 'slot' ? current.slot
      : current === entry ? presentedSlot : null;
    if (baseSlot) {
      const shouldPersist = !readOnly && (liveEdited || baseSlot.edited || baseSlot.hasStoredState);
      const accepted = store.dispatch(scopeKey, [command], context, baseSlot.state, {
        declaredIds: spec.panelIds,
        persist: shouldPersist,
        caps: live.current.caps,
        onCaps: updated => {
          live.current.caps = updated;
          setOpeningView(previous => previous.scope === scopeKey && previous.caps !== updated
            ? { ...previous, caps: updated } : previous);
        },
        ...(current.kind === 'slot' ? {} : { expected: current, seed: baseSlot }),
      });
      if (accepted && shouldPersist) {
        const after = store.read(scopeKey);
        if (after.kind === 'slot' && after.slot.state !== baseSlot.state) {
          live.current.edited = true;
          setOpeningView(previous => previous.scope === scopeKey && !previous.edited
            ? { ...previous, edited: true } : previous);
        }
      }
    }
    if (compactKey !== null) {
      const compactRemoval = { ...compactCtx, spec: { ...compactCtx.spec, panelIds: spec.panelIds } };
      setCompactEdit(previous => ({
        key: compactKey,
        state: applyCommand(previous?.key === compactKey ? previous.state : derived, command, compactRemoval),
      }));
    }
    callback();
  }, [readViewport]);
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

  // A reveal persists like a user activation. The seq present at mount counts as handled.
  const knownIds = panels.map(panel => panel.id).join('|');
  const handledSeq = useRef(revealRequest?.seq);
  const revealSeq = revealRequest?.seq;
  const revealId = revealRequest?.panelId;
  const restoreHidden = revealRequest?.restoreHidden;
  const exitMaximize = revealRequest?.exitMaximize;
  const revealFocus = revealRequest?.focus;
  const previouslyCommittedPanels = useRef(seenPanels.ids);
  const [dockReveal, setDockReveal] = useState<{ panelId: string; seq: number } | null>(null);
  const localRevealSeq = useRef(0);
  const revealPanel = useCallback((panelId: string, {
    show = false,
    exitMaximize = false,
    clearSavedScroll = false,
    focus = false,
    seq,
  }: { show?: boolean; exitMaximize?: boolean; clearSavedScroll?: boolean; focus?: boolean; seq?: number }) => {
    const currentMaximized = live.current.maximizedId;
    if (exitMaximize && currentMaximized !== null && currentMaximized !== panelId) {
      if (focus || clearSavedScroll) savedScroll.current = null;
      setMaximized(null);
    }
    const activation = { type: 'activate', panelId } as const;
    if (show) dispatch({ type: 'show', panelId }, activation);
    else dispatch(activation);
    // The one-group narrow display has its own selection.
    setDockReveal({ panelId, seq: seq ?? --localRevealSeq.current });
    if (focus) focusReveal(panelId);
  }, [dispatch, focusReveal]);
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
    if (revealSeq === undefined || revealId === undefined || revealSeq === handledSeq.current) return;
    handledSeq.current = revealSeq;
    if (!knownIds.split('|').includes(revealId)) {
      if (process.env.NODE_ENV !== 'production') console.error(`[PanelWorkspace] revealRequest names "${revealId}", which is not a panel`);
      return;
    }
    const addedWithReveal = !previouslyCommittedPanels.current.includes(revealId);
    const hidden = state.panels?.[revealId]?.place.at === 'hidden';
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
  }, [revealSeq, revealId, restoreHidden, exitMaximize, revealFocus, knownIds, maximizedId, state, docked, revealPanel]);
  useEffect(() => { previouslyCommittedPanels.current = seenPanels.ids; }, [seenPanels.ids]);
  const setMode = useCallback((mode: 'fit' | 'stack') => {
    if (live.current.narrow) return;
    if (mode === 'stack' && fitSlot.current && !live.current.stackActive) {
      const height = fitSlot.current.getBoundingClientRect().height;
      if (height > 0) lastFit.current = Math.floor(height);
    }
    dispatch({ type: 'mode', mode });
  }, [dispatch]);

  // The automatic heights are a viewport projection. Only fixed or inherited heights enter storage.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || narrowNow.current || visible === null) return;
    const measure = () => {
      const next = readViewport();
      setViewport(previous => previous?.visible === next.visible && previous.fitBaseline === next.fitBaseline && previous.oneRow === next.oneRow ? previous : next);
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const container = scrollContainerOf(element);
    let observed = new Set<Element>();
    const bind = () => {
      const targets = new Set<Element>([element]);
      const toolbar = element.querySelector('[data-workspace-toolbar], [data-workspace-actions]');
      if (toolbar) targets.add(toolbar);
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
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { bind(); measure(); });
    bind();
    measure();
    window.addEventListener('resize', measure);
    return () => { resize?.disconnect(); mutations?.disconnect(); window.removeEventListener('resize', measure); };
  }, [narrow, visible, readViewport]);

  const isFloating = (id: string) => state.panels?.[id]?.place.at === 'float'
    && panels.some(panel => panel.id === id && panel.float !== false);
  const rememberedEdge = (id: string) => {
    const edge = state.panels?.[id]?.edge;
    return edge === 'left' || edge === 'top' ? edge : null;
  };
  // A remembered edge that `edges` currently disables is a projection only: the saved edge stays, and the panel joins the hidden list (#3594).
  const edgeEnabled = (edge: PanelEdge) => !edgesNarrow && edges.includes(edge);
  const edgeOf = (id: string) => {
    const edge = rememberedEdge(id);
    return edge !== null && edgeEnabled(edge) && panels.find(panel => panel.id === id)?.collapse !== false && !isFloating(id) ? edge : null;
  };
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
        run: () => { if (!live.current.narrow) dispatch({ type: 'preset', id }); },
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
        run: () => { dispatch({ type: 'reset' }); },
      },
    ];
  }, [shape, dispatch, revealPanel, focusReveal, setMode, m]);
  const hosted = useRegisterWorkspaceCommands(commands, depth);

  const edgeButtons = useRef(new Map<string, HTMLButtonElement>());
  const hiddenTrigger = useRef<HTMLButtonElement>(null);
  const hiddenMenu = useRef<HTMLDivElement>(null);
  const setEdgeButton = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) edgeButtons.current.set(id, node);
    else edgeButtons.current.delete(id);
  }, []);
  const focusEdge = useCallback((id: string) => { focusSoon(() => edgeButtons.current.get(id)); }, []);
  const [edgeTooltipEscapes] = useState(() => new WeakSet<globalThis.KeyboardEvent>());
  const [selectionDragPresses] = useState(() => new WeakSet<PointerEvent>());
  const activePeek = !scopeChanged && peek && state.panels?.[peek.panelId]?.place.at === 'edge' && edgeOf(peek.panelId) !== null ? peek : null;
  const dismissPeek = useCallback(() => {
    setPeek(null);
    if (peek) focusEdge(peek.panelId);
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
    if (peek && (edgesNarrow || !edges.includes(edge === 'left' || edge === 'top' ? edge : 'top'))) setPeek(null);
  }, [edges, edgesNarrow, peek, state.panels]);
  useEffect(() => {
    if (!activePeek) return;
    const outside = (event: PointerEvent) => { if (isOutsidePeek(event)) dismissPeek(); };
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

  const display = stackActive ? layoutForDisplay(stored, ctx, caps) : undefined;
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
      heights, minimums, maximum: maxRow,
      dropBelowLabel: m('workspaceDropBelow'),
      maximizedHeight: maximizeChrome !== null && maximizedId !== null ? Math.max(0, maxRow - maximizeChrome) : undefined,
    };
  }

  // Page scroll padding (D8): the browser's own scrolling to a focused element stops under the sticky chrome. The CSS variable is defined below the scroll container, so px it is.
  useLayoutEffect(() => {
    const element = root.current;
    const container = element && stackActive ? scrollContainerOf(element) : null;
    if (!element || !container) return;
    const previous = container.style.scrollPaddingTop;
    container.style.scrollPaddingTop = `${stickyChromeHeight(element.closest('[data-platform-page]'))}px`;
    return () => { container.style.scrollPaddingTop = previous; };
  }, [stackActive, visible]);

  // Maximize in stack mode (D7): the box is the visible height under the toolbar and the workspace top goes under the sticky chrome; restoring returns the scroll position.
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
    const prepareToLeave = () => {
      setMaximized(null);
      const peer = locate(docked, id)?.group.panels.find(panelId => panelId !== id);
      const next = applyCommand(state, { type: 'hide', panelId: id }, ctx);
      const active = peer && locate(dockRoot(next.layout), peer)?.group.active;
      closeFocus.current = () => { focusTab(active || primaryId); };
    };
    const openRecipe = panelRecipe?.(panel?.declarationId ?? id, id);
    return <WorkspaceGroupActions key={id} panelId={id} title={titleOf(id)} titleOf={titleOf} menu={menu} closeFocus={closeFocus} pin={pin}
      onOpenSettings={panel?.onOpenSettings}
      selectionDrop={canHoldSelection ? panel?.analysisSelectionDrop : undefined}
      menuItems={[...relativeMoves, ...(panelMenuItems?.(id).map(item => ({ ...item, label: tx(item.label) })) ?? [])]}
      recipeItem={openRecipe && { label: tx(PANEL_RECIPE_ITEM), onSelect: openRecipe }}
      edgeActions={id === primaryId || edgesNarrow ? undefined : {
        left: panel?.collapse !== false && edges.includes('left') ? () => { collapse('left', { fromMenu: true }); } : undefined,
        top: panel?.collapse !== false && edges.includes('top') ? () => { collapse('top', { fromMenu: true }); } : undefined,
        float: panel?.float !== false && (!floating || activePeek?.panelId === id) ? float : undefined,
        overlay: floating ? {
          pin: pinOpen,
          closeLabel: hidesOnClose ? 'workspaceHide' : 'workspaceCollapse',
          closeBlocked: hidesOnClose ? hideBlocked : undefined,
          close: isPeek ? dismissPeek : () => {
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
      onRemove={id !== primaryId && panel?.onRemove ? () => {
        prepareToLeave();
        removePanel(id);
      } : undefined}
      onHide={id === primaryId ? undefined : () => {
        prepareToLeave();
        dispatch({ type: 'hide', panelId: id });
      }}
      />;
  };

  const edgeItems = (edge: PanelEdge) => panels.filter(panel => hiddenIds.includes(panel.id) && edgeOf(panel.id) === edge)
    .map(panel => ({ id: panel.id, title: titleOf(panel.id), summary: summaryOf(panel.id), icon: panel.icon }));
  const leftItems = edgeItems('left');
  const topItems = edgeItems('top');
  const hasTop = topItems.length > 0;
  const edgeSlot = useWorkspaceEdgeSlot(hasTop);
  const railPx = leftItems.length ? WORKSPACE_RAIL_PX : 0;
  const peekBox = useCallback((id: string, trigger: HTMLElement, edge: PanelEdge | null) => {
    const dock = fitSlot.current?.querySelector('[data-dock-layout]')?.getBoundingClientRect();
    const area = { width: dock?.width || FLOAT_LARGE.width, height: dock?.height || FLOAT_LARGE.height };
    const left = edge === 'left' ? 0 : Math.max(0, trigger.getBoundingClientRect().left - (dock?.left ?? 0));
    return clampFloatingPanel({ panelId: id, x: left, y: PEEK_TOP, width: FLOAT_SMALL.width, height: Math.min(FLOAT_SMALL.height, Math.max(1, area.height - PEEK_TOP)) }, area);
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
  const topEdges = <WorkspaceEdges edge="top" items={topItems} label={m('workspaceTopEdge')} peekId={activePeek?.panelId ?? null}
    onPeek={openPeek} onTooltipEscape={rememberEdgeTooltipEscape} setButton={setEdgeButton} alignEnd={edgeSlot.host !== null} />;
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
      <div data-workspace-frame className={cn('flex min-w-0 flex-col', !rows && 'min-h-0 flex-1')}>
        <div className={cn('grid min-w-0 grid-cols-[var(--workspace-free-start)_minmax(0,1fr)]', !rows && 'min-h-0 flex-1')}
          style={{ '--workspace-free-start': `${railPx}px` } as CSSProperties}>
          <WorkspaceEdges edge="left" items={leftItems} style={{ '--workspace-rail-width': `${railPx}px` } as CSSProperties} label={m('workspaceLeftEdge')} peekId={activePeek?.panelId ?? null} onPeek={openPeek} onTooltipEscape={rememberEdgeTooltipEscape} setButton={setEdgeButton} />
          <div ref={fitSlot} data-workspace-dock className={cn('col-start-2 min-h-0 min-w-0', canHoldSelection && 'relative [&>[data-dock-layout]]:isolate', addDrag.overlays && 'isolate')}>
            <WorkspaceQueryHeads><TooltipProvider><DockLayoutBase panels={dockPanels} layout={state.layout} label={tx(label)} rows={rows} reveal={dockReveal} renderTab={renderTab} tabA11y={tabA11y}
              layoutScope={persistenceScope} gestureScope={moveScope}
              floating={edgesNarrow ? undefined : { panels: floatingPanels, peekId: activePeek?.panelId, peekHeightFloor, onDismissPeek: dismissPeek,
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
        </div>
      </div>
    </div>
    </AnalysisPanelAddContext.Provider>
    </WorkspaceEdgeSlotBoundary>
  </WorkspaceDepthProvider>;
}
