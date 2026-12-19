import { GripVertical } from 'lucide-react';
import { dockTheme, dockDndEdges, dockDropOverlayModel } from './dockPresentation';
import { watchGripFit } from './gripFit';
/**
 * The only module that imports the layout engine (`dockview-react`, ADR-0067 decision 2). Loaded lazily by `DockLayout`; nothing in
 * its signature or output exposes an engine type or the engine's JSON.
 */
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject,
} from 'react';
import {
  DockviewReact, getPanelData, type DockviewApi, type DockviewReadyEvent, type DockviewWillDropEvent, type DockviewWillShowOverlayLocationEvent, type GroupDragEvent, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps, type IDockviewPanelProps, type PanelTransfer,
} from 'dockview-react';
import { useMessages } from '@ap/kernel';
import { TransientOverlayScope } from '@ap/ui';
import { useAnalysisSelectionSourceHighlighted } from '@ap/kernel/host';
import { groupOf } from './percent';
import { topLevelRows } from './displayModel';
import { activate } from './engine/edit';
import { splitLimits } from './engine/draw';
import { nodeAt, panelOrder, type FreeNode, type Layout } from './engine/tree';
import { DockSeparators, type DockRect } from './DockSeparators';
import type { DockDrop, DockEdit, DockLayoutProps, DockPanel, DockRows, DockFloating } from './dockTypes';
import { drawEngineLayout, engineGroupLimits, layoutAddress, readEngineStructure, toEngineLayout, type EngineBranch, type EngineLayout } from './engineModel';
import { DockChartHeadProvider, DockChartLayoutActionsSlot, DockChartMaximizeTarget, DockChartPaneEngaged, DockChartPaneId, useDockChartSlot } from './DockChartHead';
import { PanelBoundary } from './PanelBoundary';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { PageBoundContext, PageFlowContext } from '../pageFlow';
import { menuAfterRebuild } from './focusTab';
import { isProgrammaticFocus, programmaticFocus } from './programmaticFocus';
import { clampFloatingPanel, type DockNode } from './schema';
import { COMPONENTS_MESSAGES } from '../messages';
import { DOCK_MOVE_POSITIONS, movableDockTab, type MoveEdit } from './dockMoveGeometry';
import { useDockMove, type DockMovePress } from './useDockMove';
import { commitDockPanelGeometry, deferDockPanelReveal } from './panelGeometry';
import './dock.css';

export type DockEngineProps = Pick<DockLayoutProps, 'panels' | 'layout' | 'renderTab' | 'renderGroupActions' | 'renderGroupTabsEnd' | 'tabA11y' | 'separatorLabel' | 'canDropAt'> & {
  layoutScope?: string;
  /** What the engine shows: `layout`, or the one-group stack of the narrow display. */
  display: DockNode;
  drawing: Layout;
  addressLayout: Layout;
  /** False in the narrow display or preview: no drag and drop or dock layout reports. */
  interactive: boolean;
  readOnly: boolean;
  /** Effective maximized panel (null in the narrow display). */
  maximizedPanelId: string | null;
  /** Panels whose content is on screen; everything else is inert and its overlays are closed. */
  visible: ReadonlySet<string>;
  minPanelSize: { width: number; height: number };
  onEdit: (edit: DockEdit) => void;
  containerRef: RefObject<HTMLElement | null>;
  instanceId: string;
  /** The header host supplies the layout actions for the combined chart head. */
  mergeChartHead: boolean;
  /** Row mode (see `DockRows`); absent = the layout fills its container. */
  rows?: DockRows;
  pointerMove?: { project: (edit: MoveEdit) => Layout | null; scope: object; stored?: object; press: RefObject<DockMovePress | null> };
  floating?: DockFloating;
};

type Context = {
  instanceId: string;
  /** A tab drag can move a panel of this dock now. */
  movable: boolean;
  panels: ReadonlyMap<string, DockPanel>;
  visible: ReadonlySet<string>;
  active: ReadonlySet<string>;
  focused: ReadonlySet<string>;
  display: DockNode;
  renderTab: DockEngineProps['renderTab'];
  renderGroupActions: DockEngineProps['renderGroupActions'];
  renderGroupTabsEnd: DockEngineProps['renderGroupTabsEnd'];
  mergeChartHead: boolean;
  tabA11y: DockEngineProps['tabA11y'];
  /** Counts the reconciles: the engine rebuilds tab elements in one, so what is set on them from outside is set again. */
  reconciles: number;
  /** Counts the engine's own panel moves: it puts a retained header into a new tab element there, with no reconcile (an accepted move skips `applyLayout`). */
  moves: number;
  floating?: DockFloating;
  onEdit: (edit: DockEdit) => void;
};

const EngineContext = createContext<Context | null>(null);
function useEngine(): Context {
  const value = useContext(EngineContext);
  if (!value) throw new Error('dock: engine component rendered outside DockEngine');
  return value;
}

/** The panel's content root. Visibility is derived from the layout, not from engine events, so a reconcile never flickers it. */
function PanelHost({ api }: IDockviewPanelProps) {
  const engine = useEngine();
  const id = api.id;
  const parentVisible = useContext(WorkspacePanelVisibleContext);
  const visible = engine.visible.has(id);
  const panel = engine.panels.get(id);
  // The retained body is outside its header strip and can contain controls beside the chart.
  const trackEngagement = engine.mergeChartHead && parentVisible && visible;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => {
    if (!engine.mergeChartHead || trackEngagement) return;
    setHovered(false);
    setFocused(false);
  }, [engine.mergeChartHead, trackEngagement]);
  const sourceHighlighted = useAnalysisSelectionSourceHighlighted(panel?.analysisSelectionSourceId ?? id);
  const content = useRef<HTMLDivElement>(null);
  const fitPeek = engine.floating?.peekId === id;
  const peekHeightFloor = engine.floating?.peekHeightFloor ?? PEEK_HEIGHT;
  useLayoutEffect(() => {
    const element = content.current;
    if (!fitPeek || !element) return;
    const fit = () => {
      if (api.location.type !== 'floating') return;
      // The content keeps `h-full` so fill-height bodies (charts) get a height. Its natural height is read with the height released for this one
      // synchronous read (no paint in between), so the measure never echoes the peek's current size: short content shrinks back to the floor.
      element.style.height = 'auto';
      const natural = element.scrollHeight;
      element.style.height = '';
      const available = (element.closest('[data-dock-layout]')?.getBoundingClientRect().height ?? 0) - PEEK_TOP;
      if (available > 0) api.group.api.setSize({ height: Math.min(PEEK_HEIGHT, available, Math.max(peekHeightFloor, Math.ceil(natural) + HEADER_HEIGHT)) });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    fit();
    return () => { observer.disconnect(); };
  }, [api, fitPeek, peekHeightFloor, engine.reconciles]);
  return <div id={`${engine.instanceId}-panel-${id}`} data-dock-panel={id} data-dock-visible={visible} data-workspace-primary={panel?.primary ? '' : undefined} data-analysis-source-highlighted={visible && sourceHighlighted ? '' : undefined} inert={!visible} tabIndex={-1} className="h-full min-h-0 min-w-0 scrollbar-panel overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
    onPointerOver={trackEngagement ? event => {
      if (event.target instanceof Node && event.currentTarget.contains(event.target)) setHovered(true);
    } : undefined}
    onPointerOut={trackEngagement ? event => {
      if (event.currentTarget.contains(event.target as Node) && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setHovered(false);
    } : undefined}
    onBlur={trackEngagement ? event => {
      if (event.currentTarget.contains(event.target) && !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    } : undefined}
    onFocus={event => {
      if (trackEngagement && event.currentTarget.contains(event.target)) setFocused(true);
      // Focus moving into the panel from outside it is the user choosing the panel. Not: focus the dock itself moved, or an event of a nested
      // layout (its panel belongs to that layout's edit channel).
      if (isProgrammaticFocus()) return;
      const root = event.currentTarget.closest('[data-dock-layout]');
      if (event.target instanceof Element && event.target.closest('[data-dock-layout]') !== root) return;
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) engine.onEdit({ kind: 'activate', panelId: id, user: true });
    }}>
    {/* A panel is a page-flow boundary: a workspace stacked inside it scrolls inside the panel and never changes the page around the dock. */}
    <PageFlowContext.Provider value={null}><PageBoundContext.Provider value={null}><TransientOverlayScope active={visible}><WorkspacePanelVisibleContext.Provider value={parentVisible && visible}><div ref={content} data-dock-panel-content className="h-full min-w-0 w-full"><DockChartPaneId.Provider value={engine.mergeChartHead ? id : null}><DockChartPaneEngaged.Provider value={trackEngagement && (hovered || focused)}><PanelBoundary render={panel?.render} /></DockChartPaneEngaged.Provider></DockChartPaneId.Provider></div></WorkspacePanelVisibleContext.Provider></TransientOverlayScope></PageBoundContext.Provider></PageFlowContext.Provider>
  </div>;
}

/** Our tab content. There is no close button: closing is a platform command, never the engine's (ADR-0067 decision 7). */
function DockTab({ api }: IDockviewPanelHeaderProps) {
  const engine = useEngine();
  const id = api.id;
  const mark = useRef<HTMLSpanElement>(null);
  const sourceHighlighted = useAnalysisSelectionSourceHighlighted(engine.panels.get(id)?.analysisSelectionSourceId ?? id);
  const a11y = engine.tabA11y?.(id);
  const description = a11y?.description;
  const keyShortcuts = a11y?.keyShortcuts;
  // The tab element belongs to the engine; the host's spoken extras are set on it from the content the engine puts inside.
  useLayoutEffect(() => {
    const tab = mark.current?.closest<HTMLElement>('[role="tab"]');
    if (!tab) return;
    const set = (name: string, value: string | undefined) => { if (value === undefined) tab.removeAttribute(name); else tab.setAttribute(name, value); };
    set('aria-description', description);
    set('aria-keyshortcuts', keyShortcuts);
  }, [description, keyShortcuts, engine.reconciles, engine.moves]);
  // The title is the handle wherever this panel's tab can move it: not maximised, not the narrow or read-only display, not a floating window.
  const movable = engine.movable && !engine.floating?.panels.some(panel => panel.panelId === id);
  return <span ref={mark} data-dock-tab={id} data-dock-title={movable ? '' : undefined} data-analysis-source-highlighted={sourceHighlighted && !engine.visible.has(id) ? '' : undefined} className="t-card-title flex min-w-0 items-center truncate">
    {movable && <GripVertical aria-hidden="true" data-dock-grip-icon />}
    {engine.renderTab?.(id, { active: engine.active.has(id), groupFocused: engine.focused.has(id) }) ?? <span className="min-w-0 truncate">{engine.panels.get(id)?.title ?? id}</span>}
  </span>;
}

/** Fired on the layout root when a sash drag ends and the panel contents are released. */
const RESIZE_END = 'dock-resize-end';
const PEEK_TOP = 48;
const PEEK_HEIGHT = 440;
const HEADER_HEIGHT = 42;

function GroupActions({ activePanel, panels, group: engineGroup }: IDockviewHeaderActionsProps) {
  const engine = useEngine();
  const slot = useRef<HTMLDivElement>(null);
  const [stripWidth, setStripWidth] = useState<number>();
  const anchor = activePanel?.id ?? panels[0]?.id;
  const { display, floating, renderGroupActions } = engine;
  const group = useMemo(() => renderGroupActions && anchor ? groupOf(display, anchor) ?? (floating?.panels.some(panel => panel.panelId === anchor) ? { type: 'group' as const, panels: panels.map(panel => panel.id), active: anchor } : undefined) : undefined,
    [anchor, display, floating, renderGroupActions, panels]);
  const chart = useDockChartSlot(engine.mergeChartHead && panels.length === 1 && anchor && engine.visible.has(anchor) ? anchor : undefined, 'toolbar');
  const drawn = group !== undefined || chart.singleChart;
  const { publishStripWidth } = chart;
  const [hostWidth, setHostWidth] = useState(0);
  // The Frame's tools get what the host's own head content (the board's chips, a pin) leaves of the strip (#3052).
  const chartStripWidth = chart.singleChart && stripWidth !== undefined ? Math.max(0, stripWidth - hostWidth) : undefined;
  useLayoutEffect(() => {
    if (chartStripWidth === undefined) return;
    publishStripWidth(chartStripWidth);
    return () => { publishStripWidth(undefined); };
  }, [publishStripWidth, chartStripWidth]);
  useLayoutEffect(() => (engine.movable ? watchGripFit(engineGroup.element, RESIZE_END) : undefined), [engine.movable, engineGroup]);
  // Registering the workspace actions changes the chart context; keep the host's action props stable across that update.
  const actions = useMemo(() => group && renderGroupActions?.(group, { stripWidth: stripWidth ?? 0 }), [group, renderGroupActions, stripWidth]);
  // The header strip is the slot's container; its width is what the host fits the tabs and its own content into.
  useLayoutEffect(() => {
    const strip = slot.current?.closest<HTMLElement>('.dv-tabs-and-actions-container');
    if (!strip) return;
    // While a sash is dragged the width is read once, when the drag ends (`DockEngine` announces it), not on every frame.
    const root = strip.closest('[data-dock-layout]');
    const measure = () => { if (!root?.hasAttribute('data-dock-resizing')) setStripWidth(Math.floor(strip.getBoundingClientRect().width + 0.5)); };
    measure();
    root?.addEventListener(RESIZE_END, measure);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(strip);
    return () => { observer?.disconnect(); root?.removeEventListener(RESIZE_END, measure); };
  }, [drawn]);
  useLayoutEffect(() => {
    const own = slot.current;
    if (!own || !chart.singleChart) { setHostWidth(0); return; }
    const host = Array.from(own.children).filter(child => !child.hasAttribute('data-dock-chart-toolbar-slot'));
    const measure = () => { setHostWidth(Math.floor(host.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0) + 0.5)); };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    host.forEach(child => observer?.observe(child));
    return () => { observer?.disconnect(); };
  }, [chart.singleChart, actions]);
  if (!drawn) return null;
  return <div ref={slot} data-dock-group-actions data-dock-active={group?.active ?? anchor} data-dock-chart-head={chart.singleChart ? '' : undefined} className="flex h-full min-w-0 items-center">
    {chart.singleChart && <div ref={chart.ref} data-dock-chart-toolbar-slot className="min-w-0 flex-1 self-stretch" />}
    <DockChartMaximizeTarget.Provider value={chart.singleChart ? chart.maximize : undefined}>
      <DockChartLayoutActionsSlot.Provider value={chart.singleChart ? chart.registerLayoutActions : undefined}>
        {actions}
      </DockChartLayoutActionsSlot.Provider>
    </DockChartMaximizeTarget.Provider>
  </div>;
}

/** The host's slot right after the group's last tab (dockview's left header actions, which sit after the tab list). */
function GroupTabsEnd({ activePanel, panels }: IDockviewHeaderActionsProps) {
  const engine = useEngine();
  const anchor = activePanel?.id ?? panels[0]?.id;
  const group = engine.renderGroupTabsEnd && anchor ? groupOf(engine.display, anchor) : undefined;
  const chart = useDockChartSlot(engine.mergeChartHead && panels.length === 1 && anchor && engine.visible.has(anchor) ? anchor : undefined, 'description');
  if (!group && !chart.singleChart) return null;
  return <div data-dock-group-tabs-end data-dock-active={group?.active ?? anchor} className="flex h-full min-w-0 items-center">
    {chart.singleChart && <div ref={chart.ref} className="flex items-center empty:hidden" />}
    {group && engine.renderGroupTabsEnd?.(group)}
  </div>;
}

const COMPONENTS = { panel: PanelHost };
const TAB_COMPONENTS = { tab: DockTab };
/** Module-level so the option object keeps its identity across renders (a new one re-applies the theme). */
const THEME = dockTheme;
type SerializedLayout = Parameters<DockviewApi['fromJSON']>[0];

// Dockview's group API sets a leaf size. A split can contain whole branches, so reach its
// BranchNode sizing and sash lifecycle through the live grid. Keep this version-specific access here.
type LiveBranch = {
  children: readonly LiveBranch[];
  getChildSize(index: number): number;
  resizeChild(index: number, size: number): void;
  splitview: { onDidSashEnd(listener: () => void): { dispose(): void } };
};
type LiveDock = {
  component: {
    gridview: { root: LiveBranch };
    _updatePositionsFrameId?: number;
    overlayRenderContainer: { updateAllPositions(): void };
    floatingGroups: readonly {
      group: { id: string };
      position(bounds: { left: number; top: number; width: number; height: number }): void;
    }[];
  };
};

function sizeDockBranch(branch: LiveBranch, drawing: EngineBranch): void {
  // Dockview balances a resized child against siblings starting at the end of the split.
  // Set tracks from first to last, leaving the final track to absorb the remainder.
  drawing.data.slice(0, -1).forEach(({ size }, index) => {
    if (branch.children[index] && branch.getChildSize(index) !== size) branch.resizeChild(index, size);
  });
  // Laying out a parent can scale its descendants, so correct those after the parent.
  drawing.data.forEach((child, index) => {
    const liveChild = branch.children[index];
    if (child.type === 'branch' && liveChild && typeof liveChild.resizeChild === 'function') sizeDockBranch(liveChild, child);
  });
}

function ownPanelHosts(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-dock-panel]')).filter(host => host.closest('[data-dock-layout]') === root);
}

function overlayBox(host: HTMLElement) {
  const style = host.closest<HTMLElement>('.dv-render-overlay')?.style;
  return { size: style?.width && style.height ? `${style.width}x${style.height}` : undefined, hidden: style?.visibility === 'hidden' };
}

const sameRects = (a: Record<string, DockRect>, b: Record<string, DockRect>) => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => {
    const x = a[key]; const y = b[key];
    return x !== undefined && y !== undefined && x.left === y.left && x.top === y.top && x.width === y.width && x.height === y.height;
  });
};

function activateTree(root: FreeNode, panelId: string): FreeNode {
  const layout = activate({ mode: 'fit', root }, panelId);
  return layout.mode === 'fit' ? layout.root : root;
}

const readEnginePx = (value: number) => Math.round(value);

function readSashTracks(root: EngineBranch, path: readonly number[]): number[] | undefined {
  let branch = root;
  for (const index of path) {
    const next = branch.data[index];
    if (next?.type !== 'branch') return undefined;
    branch = next;
  }
  // Serialized child sizes are content boxes. Invert the splitview margin to recover tracks.
  const reduction = THEME.gap * (branch.data.length - 1) / branch.data.length;
  return branch.data.map(child => readEnginePx(child.size + reduction));
}

type SashGesture = {
  press: PointerEvent;
  phase: 'pressed' | 'released' | 'settling';
  needsNativeShutdown: boolean;
  nativeEndSubscription: { dispose(): void };
  axis: 'clientX' | 'clientY';
  path: number[];
  start: number;
  index: number;
  moved: boolean;
  /** The pointer's last place: the press, then each move. */
  last: { clientX: number; clientY: number };
  before: number[];
};

export default function DockEngine({
  panels, layout, display: root, drawing, addressLayout, interactive, readOnly, maximizedPanelId, visible, minPanelSize, onEdit, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, separatorLabel, canDropAt,
  containerRef, instanceId, rows, floating, pointerMove, layoutScope,
}: DockEngineProps) {
  const display = root;
  const m = useMessages(COMPONENTS_MESSAGES);
  const moveEnabled = pointerMove !== undefined;
  const [api, setApi] = useState<DockviewApi | null>(null);
  const apiRef = useRef(api);
  useLayoutEffect(() => { apiRef.current = api; }, [api]);
  const [epoch, setEpoch] = useState(0);
  // Counts real reconciles (`fromJSON` drops the engine's maximize, even when only titles or minimum sizes changed).
  const [reconciles, setReconciles] = useState(0);
  const [moves, setMoves] = useState(0);
  const [rects, setRects] = useState<Record<string, DockRect>>({});
  const [focusedPanel, setFocusedPanel] = useState<string | null>(null);
  const applying = useRef(false);
  const applied = useRef<{ key: string; meta: string; limits: string; width: number; height: number } | null>(null);
  const pending = useRef<DockEdit | null>(null);
  const pendingPointerDrop = useRef(false);
  const dragging = useRef<SashGesture | null>(null);
  // A box or metadata change that came while a sash was dragged waits for its release (loading screens resize and retitle while the person drags, #4429).
  const deferred = useRef(false);
  const [released, setReleased] = useState(0);
  const appliedScope = useRef({ value: layoutScope });
  const dragTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frozen = useRef<HTMLElement[]>([]);
  const fitFrame = useRef<number | undefined>(undefined);
  const fitBefore = useRef(new Map<HTMLElement, ReturnType<typeof overlayBox>>());
  const maximized = useRef<string | null>(null);
  const priorVisible = useRef(visible);

  const queuePanelFit = useCallback((target: DockviewApi, hosts: readonly HTMLElement[]) => {
    for (const host of hosts) if (!fitBefore.current.has(host)) fitBefore.current.set(host, overlayBox(host));
    if (!fitBefore.current.size) return;
    // In 8.11 updateAllPositions invalidates the cache and queues each overlay's write.
    // Join that same frame *after* those writes, including floating group positioning.
    (target as unknown as LiveDock).component.overlayRenderContainer.updateAllPositions();
    if (fitFrame.current !== undefined) cancelAnimationFrame(fitFrame.current);
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = undefined;
      const before = fitBefore.current;
      fitBefore.current = new Map();
      for (const host of before.keys()) deferDockPanelReveal(host, false);
      const root = containerRef.current;
      if (!root || root.hasAttribute('data-dock-resizing')) return;
      const committed: HTMLElement[] = [];
      for (const [host, box] of before) {
        if (!host.isConnected || host.dataset.dockVisible !== 'true' || host.closest('[data-dock-layout]') !== root) continue;
        const after = overlayBox(host);
        if (after.size && !after.hidden && (box.hidden || after.size !== box.size)) committed.push(host);
      }
      commitDockPanelGeometry(committed);
    });
  }, [containerRef]);
  useLayoutEffect(() => () => {
    if (fitFrame.current !== undefined) cancelAnimationFrame(fitFrame.current);
    fitFrame.current = undefined;
    for (const host of fitBefore.current.keys()) deferDockPanelReveal(host, false);
    fitBefore.current.clear();
  }, [api]);

  const key = useMemo(() => JSON.stringify(root), [root]);
  const arrangement = useMemo(() => moveEnabled
    ? JSON.stringify(root, (field, value: unknown) => field === 'active' ? undefined : value)
    : undefined, [moveEnabled, root]);
  const panelMinimums = useMemo(() => new Map(panels.map(panel => [panel.id, { minWidth: panel.minWidth, minHeight: panel.minHeight }])), [panels]);
  // No floating capability and none floating are the same engine tree: a workspace turns floating off below its narrow width, and a drawer
  // opening beside it crosses that width. Keyed apart, every open and close rebuilt all groups and dropped focus in their headers (#3140, #3166).
  const floatingKey = JSON.stringify(floating?.panels ?? []);
  const rowKey = JSON.stringify(rows?.heights ?? []);
  const declarations = useMemo(() => panels.map(panel => [panel.id, panel.title, panel.minWidth, panel.minHeight] as const), [panels]);
  const gridDeclaration = useMemo(() => {
    if (!moveEnabled) return undefined;
    const ids = new Set(panelOrder(root));
    return JSON.stringify([declarations.filter(([id]) => ids.has(id)), minPanelSize]);
  }, [root, moveEnabled, declarations, minPanelSize]);
  // What decides the geometry: a change here cancels a running sash drag. A title change (`meta` without `limits`) does not.
  const limits = useMemo(() => JSON.stringify([
    panels.map(panel => [panel.id, panel.minWidth, panel.minHeight]), minPanelSize, floatingKey, rowKey,
  ]), [panels, minPanelSize, floatingKey, rowKey]);
  const meta = useMemo(() => JSON.stringify([
    declarations, minPanelSize, floatingKey, rowKey,
  ]), [declarations, minPanelSize, floatingKey, rowKey]);
  // The effects below run on what changed (key, meta, epoch), not on every new object identity; they read the rest from here.
  const rowsTotal = rows ? rows.heights.reduce((sum, height) => sum + height, 0) : undefined;
  const rowsBox = rows && rowsTotal !== undefined ? (maximizedPanelId && rows.maximizedHeight !== undefined ? rows.maximizedHeight : rowsTotal + Math.max(0, rows.heights.length - 1) * THEME.gap) : undefined;
  const live = useRef({ interactive, onEdit, root, drawing, addressLayout, panels, panelMinimums, minPanelSize, floating, rows, key, meta, limits, box: { width: 0, height: 0 } });
  useLayoutEffect(() => { live.current = { interactive, onEdit, root, drawing, addressLayout, panels, panelMinimums, minPanelSize, floating, rows, key, meta, limits, box: { width, height } }; });
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const width = dimensions?.width ?? 0;
  const height = rowsBox ?? dimensions?.height ?? 0;
  const panelMap = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!api || !container || container.hasAttribute('data-dock-gesturing')) return;
    const base = container.getBoundingClientRect();
    const next: Record<string, DockRect> = {};
    for (const panel of api.panels) {
      const box = panel.group.element.getBoundingClientRect();
      next[panel.id] = { left: box.left - base.left, top: box.top - base.top, width: box.width, height: box.height };
    }
    setRects(previous => (sameRects(previous, next) ? previous : next));
  }, [api, containerRef]);
  const frame = useRef(0);
  const scheduleMeasure = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(measure);
  }, [measure]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); }, []);

  // The latest `canDropAt`, read by the preview subscription and the drop handler (one function, so both judge alike) without resubscribing.
  const canDrop = useRef(canDropAt);
  useLayoutEffect(() => { canDrop.current = canDropAt; });
  const groupDrags = useRef<WeakMap<PanelTransfer, { group: GroupDragEvent['group']; origin: Node }> | null>(null);
  const refused = useCallback((event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent, data = event.getData()): boolean => {
    const judge = canDrop.current;
    const wholeGroup = data?.panelId === null && !data.tabGroupId;
    const drag = wholeGroup ? groupDrags.current?.get(data) : undefined;
    // Reconciliation replaces group objects and can give the old ID to a different group.
    if (wholeGroup && (!drag || !live.current.interactive || data.viewId !== event.api.id
      || !drag.origin.isConnected || !drag.group.element.isConnected || event.api.getGroup(data.groupId) !== drag.group)) return true;
    // Each floating window belongs to one panel. In particular, a primary or opted-out tab cannot enter a floating group by a drop.
    if (event.kind !== 'edge' && event.group?.panels.some(panel => live.current.floating?.panels.some(item => item.panelId === panel.id))) return true;
    // A temporary peek stays hidden until its explicit pin action restores its place.
    if (data?.panelId && data.panelId === live.current.floating?.peekId) return true;
    const source = drag?.group ?? (data?.groupId ? apiRef.current?.getGroup(data.groupId) : undefined);
    if (source?.panels.some(panel => panel.id === live.current.floating?.peekId)) return true;
    // A dragged whole group has no panel id: it keeps the engine's behaviour.
    if (!judge || !data?.panelId) return false;
    const target = event.kind === 'edge' ? undefined : event.group;
    return !judge({ panelId: data.panelId, targetGroupPanelIds: target ? target.panels.map(panel => panel.id) : [], position: event.position });
  }, []);
  const onReady = useCallback((event: DockviewReadyEvent) => {
    // The borderless, unpadded host's bounds give the same fractional box as the observer.
    // Dockview can report its grid minimum even when the host is still unmeasurable.
    const container = containerRef.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      const width = rect.width || container.clientWidth;
      const height = rect.height || container.clientHeight;
      if (width > 0 && height > 0) setDimensions(previous => previous ?? { width, height });
    }
    setApi(event.api);
    event.api.onWillDragGroup(({ group, nativeEvent }) => {
      const origin = nativeEvent.target;
      if (!(origin instanceof Node)) return;
      const previous = getPanelData();
      // Both native backends announce the source before publishing the transfer, in the same event handler.
      queueMicrotask(() => {
        const data = getPanelData();
        if (data?.panelId === null && !data.tabGroupId && data !== previous
          && data.viewId === event.api.id && data.groupId === group.id) {
          (groupDrags.current ??= new WeakMap()).set(data, { group, origin });
        }
      });
    });
    // A refused place draws no preview; the drag effect stays `none` there because nothing accepts it.
    event.api.onWillShowOverlay(overlay => { if (refused(overlay)) overlay.preventDefault(); });
  }, [containerRef, refused]);

  // While a sash is dragged the panel contents keep the size they had when it started and what overflows is clipped: the frame and the separators
  // move live, the contents (charts, tables) are laid out again once, when the drag ends. Only this layout's own panels, not a layout nested in one.
  const freeze = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const hosts = Array.from(root.querySelectorAll<HTMLElement>('[data-dock-panel]')).filter(host => host.closest('[data-dock-layout]') === root);
    const sizes = hosts.map(host => ({ host, width: host.clientWidth, height: host.clientHeight }));
    root.setAttribute('data-dock-resizing', '');
    for (const { host, width, height } of sizes) {
      host.setAttribute('data-dock-frozen', '');
      const content = host.querySelector<HTMLElement>('[data-dock-panel-content]');
      if (content && width > 0 && height > 0) { content.style.width = `${width}px`; content.style.height = `${height}px`; }
    }
    frozen.current = hosts;
  }, [containerRef]);
  const thaw = useCallback(() => {
    const root = containerRef.current;
    if (!root?.hasAttribute('data-dock-resizing')) return;
    for (const host of frozen.current) {
      host.removeAttribute('data-dock-frozen');
      const content = host.querySelector<HTMLElement>('[data-dock-panel-content]');
      if (content) { content.style.width = ''; content.style.height = ''; }
    }
    frozen.current = [];
    root.removeAttribute('data-dock-resizing');
    root.dispatchEvent(new Event(RESIZE_END));
  }, [containerRef]);
  // Dockview's document cancel is shared by every active sash. Send it only when this sash still needs it.
  const cancelNativeSash = useCallback(() => {
    const gesture = dragging.current;
    if (!gesture?.needsNativeShutdown) return;
    gesture.needsNativeShutdown = false;
    // Scope can commit during capture before Dockview's target listener installs its document listeners.
    if (gesture.press.eventPhase === Event.CAPTURING_PHASE) {
      gesture.press.stopPropagation();
      return;
    }
    containerRef.current?.ownerDocument.dispatchEvent(new Event('pointercancel'));
  }, [containerRef]);
  // A layout puts the tracks back to the shares saved before the press, and Dockview's own shell lays out on every box change. Its move handler
  // works from the press, so repeating the last move puts the dragged sash back under the pointer in the new box (#4429).
  const followBox = useCallback((target: DockviewApi) => {
    const gesture = dragging.current;
    const { box } = live.current;
    applying.current = true;
    try {
      target.layout(box.width, box.height);
      if (gesture?.moved) containerRef.current?.ownerDocument.dispatchEvent(Object.assign(new Event('pointermove'), { ...gesture.last, pointerId: gesture.press.pointerId }));
    } finally { applying.current = false; }
  }, [containerRef]);
  const endDrag = useCallback(() => {
    clearTimeout(dragTimer.current);
    dragging.current?.nativeEndSubscription.dispose();
    dragging.current = null;
    thaw();
    // The one exit of every sash drag: what waited for it (a box or title change, #4429) is applied now, whatever ended the drag.
    if (deferred.current) {
      deferred.current = false;
      setReleased(value => value + 1);
    }
  }, [thaw]);
  const report = useCallback((edit: DockEdit) => {
    // Native layout and activation notifications can describe the same gesture in one commit.
    if (JSON.stringify(edit) === JSON.stringify(pending.current)) return;
    pending.current = edit;
    live.current.onEdit(edit);
    setEpoch(value => value + 1);
  }, []);
  // The press itself may activate a tab and close a peek before the gesture starts.
  const gridGeneration = useMemo(() => ({ scope: pointerMove?.scope, arrangement, gridDeclaration, width, height, moveEnabled }),
    [pointerMove?.scope, arrangement, gridDeclaration, width, height, moveEnabled]);
  const moveGeneration = useMemo(() => ({ gridGeneration, key, meta, stored: pointerMove?.stored }),
    [gridGeneration, key, meta, pointerMove?.stored]);
  const settleGeneration = useMemo(() => ({ gridGeneration, meta }), [gridGeneration, meta]);
  const settlingPress = useRef<string | undefined>(undefined);
  const landingDirections = {
    left: 'dockMoveLeft', right: 'dockMoveRight', top: 'dockMoveTop', bottom: 'dockMoveBottom', center: 'dockMoveCenter',
  } as const;
  const titleForMove = (id: string) => panelMap.get(id)?.title ?? id;
  const labelForMove = (position: DockDrop['position'], id: string) => m('dockMoveLanding', {
    title: titleForMove(id),
    direction: m(landingDirections[position]),
  });
  const { press: pressDockMove, selectSettlingBody, status: dockMoveStatus } = useDockMove({
    root: containerRef,
    generation: moveGeneration,
    gridGeneration,
    settleGeneration,
    selectingDuringSettle: () => settlingPress.current !== undefined,
    project: pointerMove && (edit => {
      const next = pointerMove.project(edit);
      return next ? drawEngineLayout(next, panels, minPanelSize, { width, height }, THEME.gap).groups : null;
    }),
    title: titleForMove,
    label: labelForMove,
    captionText: moveEnabled ? DOCK_MOVE_POSITIONS.map(side => labelForMove(side, '')).join(' ') : undefined,
    judge: canDropAt,
    onSettled: scheduleMeasure,
    onDrop(edit) {
      pendingPointerDrop.current = true;
      report(edit);
    },
  });
  const pressPointerMove = pointerMove?.press;
  useLayoutEffect(() => {
    if (!pressPointerMove) return;
    pressPointerMove.current = (event, beforeMeasure) => pressDockMove(event, press => {
      const root = containerRef.current;
      if (root?.dataset.dockGesturing === 'settling') settlingPress.current = movableDockTab(press.target, root)?.dataset.tabPanelId;
      try { beforeMeasure?.(press); }
      finally { settlingPress.current = undefined; }
    });
    return () => { pressPointerMove.current = null; };
  }, [pressPointerMove, pressDockMove, containerRef]);

  const commitResize = useCallback((target: DockviewApi) => {
    const gesture = dragging.current;
    if (gesture?.phase !== 'released') return;
    gesture.phase = 'settling';
    cancelNativeSash();
    if (dragging.current !== gesture) return;
    // Keep the tracks owned until the synchronous resize-end listeners have returned. A scope
    // commit there restores its tracks in place and clears this gesture before it can report.
    thaw();
    if (dragging.current !== gesture) return;
    endDrag();
    scheduleMeasure();
    if (!gesture.moved || !live.current.interactive || target.hasMaximizedGroup()) return;
    const { root: stored, addressLayout: currentLayout, minPanelSize: minimum } = live.current;
    const { path, before, index } = gesture;
    const address = layoutAddress(currentLayout, path);
    if (!address) return;
    const branch = nodeAt(stored, path);
    if (branch?.type !== 'branch') return;
    const px = readSashTracks((target.toJSON() as unknown as EngineLayout).grid.root, path);
    if (!px || before.length !== px.length || before.every((size, at) => size === px[at])) return;
    const limits = splitLimits(branch, group => engineGroupLimits(minimum, live.current.panelMinimums.get(group.active)));
    report({ kind: 'resize', path: address, px, index, limits });
  }, [cancelNativeSash, thaw, endDrag, scheduleMeasure, report]);
  const reportChangedFloats = useCallback((target: DockviewApi, json: EngineLayout) => {
    const current = live.current.floating;
    if (!current) return false;
    const boxes = new Map((json.floatingGroups ?? []).flatMap(({ data, position }) => data.views.map(id => [id, position] as const)));
    let changed = false;
    for (const panel of current.panels) {
      if (panel.panelId === current.peekId) continue;
      const box = boxes.get(panel.panelId);
      if (!box) continue;
      const [x, y, width, height] = [box.left, box.top, box.width, box.height].map(readEnginePx) as [number, number, number, number];
      const expected = clampFloatingPanel(panel, target);
      if (x !== readEnginePx(expected.x) || y !== readEnginePx(expected.y) || width !== readEnginePx(expected.width) || height !== readEnginePx(expected.height)) {
        report({ kind: 'float', panel: { panelId: panel.panelId, x, y, width, height } });
        changed = true;
      }
    }
    return changed;
  }, [report]);
  const check = useCallback((target: DockviewApi) => {
    if (applying.current) return;
    if (dragging.current) {
      if (dragging.current.phase === 'released') commitResize(target);
      return;
    }
    scheduleMeasure();
    if (readOnly) return;
    const current = live.current;
    if (target.hasMaximizedGroup()) {
      if (!current.interactive) return;
      const panelId = target.activePanel?.id;
      const group = panelId && groupOf(current.root, panelId);
      if (panelId && group && group.active !== panelId) report({ kind: 'activate', panelId });
      return;
    }
    const json = target.toJSON() as unknown as EngineLayout;
    if (reportChangedFloats(target, json)) return;
    if (!current.interactive) return;
    const root = readEngineStructure(json.grid, current.root);
    if (JSON.stringify(root) === current.key) return;
    const panelId = target.activePanel?.id;
    if (panelId && JSON.stringify(activateTree(current.root, panelId)) === JSON.stringify(root)) {
      report({ kind: 'activate', panelId });
    } else report({ kind: 'structure', root });
  }, [scheduleMeasure, commitResize, report, reportChangedFloats, readOnly]);
  useEffect(() => {
    if (!api) return;
    const subscriptions = [api.onDidLayoutChange(() => { check(api); }), api.onDidActivePanelChange(() => { if (!dragging.current) check(api); }), api.onDidMovePanel(() => { setMoves(value => value + 1); })];
    const container = containerRef.current;
    // Dockview publishes the final sash layout in a microtask after pointerup. The timer
    // also commits when the sash stopped sending notifications before release.
    const up = (event: PointerEvent) => {
      const gesture = dragging.current;
      if (gesture?.phase !== 'pressed' || gesture.press.pointerId !== event.pointerId) return;
      // Dockview stores the tracks as they are at its own pointerup, right after this one.
      if (deferred.current) followBox(api);
      gesture.phase = 'released';
      clearTimeout(dragTimer.current);
      dragTimer.current = setTimeout(() => {
        if (dragging.current === gesture) commitResize(api);
      }, 0);
    };
    const move = (event: PointerEvent) => {
      const gesture = dragging.current;
      if (gesture?.phase !== 'pressed' || gesture.press.pointerId !== event.pointerId) return;
      gesture.last = { clientX: event.clientX, clientY: event.clientY };
      if (event[gesture.axis] !== gesture.start) gesture.moved = true;
    };
    const down = (event: PointerEvent) => {
      const sash = event.target instanceof Element ? event.target.closest('.dv-sash') : null;
      if ((event.button !== undefined && event.button !== 0) || !live.current.interactive || api.hasMaximizedGroup() || !sash || sash.closest('[data-dock-layout]') !== container) return;
      // A press while the pointer of the running drag is still down is not a new drag: nothing is thawed or frozen again mid-gesture.
      if (dragging.current && dragging.current.phase !== 'released') {
        event.stopPropagation();
        return;
      }
      // A released drag still waiting for its timer is owed to the parent: settle it before the next one starts.
      if (dragging.current) {
        const scope = appliedScope.current;
        commitResize(api);
        if (appliedScope.current !== scope) {
          event.stopPropagation();
          return;
        }
      }
      const axis = sash.closest('.dv-horizontal, .dv-vertical')?.classList.contains('dv-vertical') ? 'clientY' : 'clientX';
      const index = Array.from(sash.parentElement?.children ?? []).indexOf(sash);
      const path: number[] = [];
      // Dockview 8.10 has shell splits outside the serialized free grid.
      const grid = sash.closest('.dv-grid-view');
      if (!grid) return;
      let view = sash.closest('.dv-view');
      while (view?.closest('.dv-grid-view') === grid) {
        path.unshift(Array.from(view.parentElement?.children ?? []).indexOf(view));
        view = view.parentElement?.closest('.dv-view') ?? null;
      }
      const before = readSashTracks((api.toJSON() as unknown as EngineLayout).grid.root, path);
      if (!before) return;
      const { component } = api as unknown as LiveDock;
      let branch: LiveBranch | undefined = component.gridview.root;
      for (const child of path) branch = branch?.children[child];
      const splitview = branch?.splitview;
      if (!splitview) return;
      const gesture: SashGesture = {
        press: event, phase: 'pressed', needsNativeShutdown: true, axis, path, start: event[axis], index, moved: false, last: { clientX: event.clientX, clientY: event.clientY }, before,
        // Dockview 8.11 emits this on the branch after removing its native document listeners.
        nativeEndSubscription: splitview.onDidSashEnd(() => { gesture.needsNativeShutdown = false; }),
      };
      dragging.current = gesture;
      freeze();
    };
    container?.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      if (dragging.current) cancelNativeSash();
      endDrag();
      subscriptions.forEach(subscription => { subscription.dispose(); });
      container?.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, [api, check, commitResize, containerRef, cancelNativeSash, endDrag, followBox, freeze]);

  // A tab drag of this layout opens the row strip (#2508); `dropOver` is the strip's accept highlight.
  const [dropOver, setDropOver] = useState(false);
  const [tabDrag, setTabDrag] = useState(false);
  /** Draws the current integer layout at the engine's measured size and brings focus back to the tab it had. */
  const applyLayout = useCallback((target: DockviewApi, box: { width: number; height: number }) => {
    const { drawing: wanted, panels: wantedPanels, minPanelSize: minimum, key: appliedKey, meta: appliedMeta, limits: appliedLimits } = live.current;
    const focusedBefore = containerRef.current?.contains(document.activeElement) ? document.activeElement : null;
    // A group's ⋯ (or merged chart «더보기») is rebuilt with its header: focus goes to that group's tab, and on to the new menu only while a
    // caller claims it (#3140, `menuAfterRebuild`).
    const focusedMenuPanel = focusedBefore instanceof HTMLElement && focusedBefore.matches('[data-dock-group-menu]')
      ? focusedBefore.closest<HTMLElement>('[data-dock-group-actions]')?.dataset.dockActive : undefined;
    const focusedTabId = focusedBefore instanceof HTMLElement ? focusedBefore.closest<HTMLElement>('[role="tab"]')?.dataset.tabPanelId ?? focusedMenuPanel : undefined;
    // `fromJSON` replaces the tab nodes; a drag whose source is gone never delivers its `dragend` to the window, so the strip would stay (#2508).
    setTabDrag(false);
    setDropOver(false);
    applying.current = true;
    try {
      if (dragging.current) {
        cancelNativeSash();
        endDrag();
      }
      if (target.width !== box.width || target.height !== box.height) target.layout(box.width, box.height);
      target.fromJSON(toEngineLayout(wanted, wantedPanels, minimum, box, live.current.floating?.panels, THEME.gap) as unknown as SerializedLayout, { reuseExistingPanels: true });
      if (!applied.current || pendingPointerDrop.current) {
        const { component } = target as unknown as LiveDock;
        // The first load and a pointer drop need the retained overlays at their committed boxes
        // before the next paint. A drop starts its translate animation from those boxes.
        if (component._updatePositionsFrameId !== undefined) {
          cancelAnimationFrame(component._updatePositionsFrameId);
          component._updatePositionsFrameId = undefined;
          component.overlayRenderContainer.updateAllPositions();
        }
      }
      for (const item of live.current.floating?.panels ?? []) {
        const panel = target.getPanel(item.panelId);
        if (panel?.api.location.type === 'floating') panel.group.element.dataset.dockFloating = item.panelId;
      }
    } finally {
      applying.current = false;
    }
    applied.current = { key: appliedKey, meta: appliedMeta, limits: appliedLimits, ...box };
    if (focusedBefore instanceof HTMLElement && !focusedBefore.isConnected) {
      // The same panel's tab if it is still there (the tab is rebuilt when its title changes), else the first active tab.
      const tabs = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []);
      const tab = tabs.find(item => focusedTabId !== undefined && item.dataset.tabPanelId === focusedTabId) ?? tabs.find(item => item.getAttribute('aria-selected') === 'true');
      if (tab) programmaticFocus(() => { tab.focus({ preventScroll: true }); });
      const layout = containerRef.current;
      if (tab && layout && focusedMenuPanel !== undefined && tab.dataset.tabPanelId === focusedMenuPanel) menuAfterRebuild(layout, focusedMenuPanel, tab);
    }
    setReconciles(value => value + 1);
    pendingPointerDrop.current = false;
    scheduleMeasure();
  }, [containerRef, scheduleMeasure, cancelNativeSash, endDrag]);

  const resizeLayout = useCallback((target: DockviewApi, box: { width: number; height: number }, restore = false) => {
    const { drawing: wanted, panels: wantedPanels, minPanelSize: minimum, key: appliedKey, meta: appliedMeta, limits: appliedLimits, floating: currentFloating } = live.current;
    applying.current = true;
    try {
      if (dragging.current) {
        cancelNativeSash();
        endDrag();
      }
      if (restore) target.exitMaximizedGroup();
      if (restore || target.width !== box.width || target.height !== box.height) target.layout(box.width, box.height);
      const drawn = toEngineLayout(wanted, wantedPanels, minimum, box, currentFloating?.panels, THEME.gap);
      const { component } = target as unknown as LiveDock;
      // The hidden tracks keep their cached sizes while maximized. Correct the visible grid on restore.
      if (!target.hasMaximizedGroup()) sizeDockBranch(component.gridview.root, drawn.grid.root);
      for (const { data, position } of drawn.floatingGroups ?? []) {
        component.floatingGroups.find(item => item.group.id === data.id)?.position(position);
      }
    } finally {
      applying.current = false;
    }
    applied.current = { key: appliedKey, meta: appliedMeta, limits: appliedLimits, ...box };
    scheduleMeasure();
  }, [cancelNativeSash, endDrag, scheduleMeasure]);

  useLayoutEffect(() => {
    const previous = priorVisible.current;
    priorVisible.current = visible;
    const container = containerRef.current;
    // A stack-height reconcile can replace group elements and drop maximize before the next
    // effect sees the engine. Preserve the overlay baseline before any geometry is applied.
    if (api && container && (maximized.current !== maximizedPanelId || (maximizedPanelId && applied.current?.key !== key))) {
      for (const host of ownPanelHosts(container)) {
        const id = host.dataset.dockPanel ?? '';
        const revealing = !previous.has(id) && visible.has(id);
        const box = fitBefore.current.get(host) ?? overlayBox(host);
        fitBefore.current.set(host, revealing ? { ...box, hidden: true } : box);
        if (revealing) deferDockPanelReveal(host, true);
      }
    }
  }, [api, containerRef, key, maximizedPanelId, visible]);

  // Apply measured px on every extent change. Dockview must not scale an earlier draw to a new viewport.
  useLayoutEffect(() => {
    const scopeChanged = appliedScope.current.value !== layoutScope;
    if (scopeChanged) appliedScope.current = { value: layoutScope };
    if (!api) return;
    const answer = pending.current;
    pending.current = null;
    const previous = applied.current;
    if (scopeChanged && dragging.current) {
      // The old sash may have changed live tracks even when the two stored layouts are equal.
      if (previous?.key === key && previous.meta === meta) resizeLayout(api, { width, height });
      else applyLayout(api, { width, height });
      return;
    }
    // Same arrangement and the same geometry rules, a new box or panel titles: neither replaces the layout, so the drag goes on and this runs
    // again once it ended. Anything else that decides the geometry falls through, cancels the drag and is applied now.
    if (dragging.current && previous && key === previous.key && previous.limits === limits && !answer) {
      const gesture = dragging.current;
      deferred.current = true;
      followBox(api);
      // Dockview's shell answers the same box change in the next animation frame, which it asked for before this one.
      requestAnimationFrame(() => { if (dragging.current === gesture && gesture.phase === 'pressed') followBox(api); });
      return;
    }
    const geometryChanged = !previous || previous.meta !== meta || previous.width !== width || previous.height !== height;
    const pressed = settlingPress.current && api.getPanel(settlingPress.current);
    if (pressed && previous && !geometryChanged && key !== previous.key
      && JSON.stringify(activateTree(JSON.parse(previous.key) as FreeNode, pressed.id)) === key) {
      // A tab selection during the settle can update the existing group and its live overlay in
      // place. Rebuilding this unchanged grid would discard the animations attached to it.
      applying.current = true;
      try { pressed.api.setActive(); }
      finally { applying.current = false; }
      selectSettlingBody(pressed.group.element);
      applied.current = { ...previous, key };
      return;
    }
    const sizing = answer?.kind === 'resize' || answer?.kind === 'resizeBoundary';
    if (!geometryChanged && (sizing || (answer?.kind === 'activate' && key !== previous.key)) && !api.hasMaximizedGroup()) {
      const measured = readEngineStructure((api.toJSON() as unknown as EngineLayout).grid, live.current.root);
      if (JSON.stringify(measured) === key) {
        // A sash already changed the live tracks. Fit the stored shares in place, including any rounding or keyboard delta.
        if (sizing) resizeLayout(api, { width, height });
        else applied.current = { key, meta, limits, width, height };
        return;
      }
    }
    if (previous && previous.meta === meta && previous.key === key && !answer && geometryChanged) {
      resizeLayout(api, { width, height });
      return;
    }
    if (geometryChanged || previous.key !== key || answer) applyLayout(api, { width, height });
  }, [api, key, meta, limits, width, height, layoutScope, epoch, released, applyLayout, followBox, resizeLayout, selectSettlingBody]);

  // Maximize is the engine's group maximize and is never stored, so it is re-asserted after every reconcile. The engine hides the other groups
  // with the px size they had, and gives that size back on restore whatever the container became meanwhile: a resize in between leaves the
  // shares skewed (and below the minimum), so every restore puts the stored shares back at the current size. The size at the start of the
  // maximize and at the restore cannot tell whether it changed in between (1440 -> 600 -> 1440 looks unchanged), and re-applying equal shares
  // changes nothing.
  useLayoutEffect(() => {
    if (!api) return;
    const target = maximizedPanelId ? api.getPanel(maximizedPanelId) : undefined;
    maximized.current = maximizedPanelId;
    if (maximizedPanelId && dragging.current) {
      cancelNativeSash();
      endDrag();
    }
    if (target) {
      if (!target.api.isMaximized()) target.api.maximize();
    } else if (api.hasMaximizedGroup()) {
      resizeLayout(api, { width, height }, true);
    }
    if (fitBefore.current.size) queuePanelFit(api, []);
    scheduleMeasure();
  }, [api, maximizedPanelId, key, epoch, reconciles, scheduleMeasure, resizeLayout, width, height, queuePanelFit, cancelNativeSash, endDrag]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setDimensions(previous => width === previous?.width && height === previous.height ? previous : { width, height });
      scheduleMeasure();
    });
    observer.observe(container);
    return () => { observer.disconnect(); };
  }, [containerRef, scheduleMeasure]);

  // The engine draws each panel in an overlay and re-reads the group's DOM box only when it lays the group out. A layout that learns its new
  // width before the DOM column above the groups grows (a pane maximized with no window resize) leaves the groups at their old box, and the
  // DOM catching up later is no engine event: the overlay, and the chart in it, kept the old width (#1173). A group whose own box changes is
  // laid out again at its current size, which makes the engine re-read it. Not while a sash drags: the contents are held at their size then.
  useEffect(() => {
    const root = containerRef.current;
    if (!api || !root || typeof ResizeObserver === 'undefined') return;
    // `observed` is filled when a group is handed to the observer, `seen` holds the last delivered box (nothing until the first delivery): a group
    // removed before its first delivery must still be released.
    const observed = new Set<Element>();
    const seen = new Map<Element, { width: number; height: number; modelWidth: number; modelHeight: number }>();
    const observer = new ResizeObserver(entries => {
      const corrected = new Set<string>();
      for (const { target, contentRect } of entries) {
        if (!observed.has(target)) continue;
        const group = api.groups.find(item => item.element === target);
        if (!group) continue;
        const box = { width: Math.round(contentRect.width), height: Math.round(contentRect.height), modelWidth: group.width, modelHeight: group.height };
        const before = seen.get(target);
        seen.set(target, box);
        if (!before || (before.width === box.width && before.height === box.height) || root.hasAttribute('data-dock-resizing')) continue;
        group.relayout();
        // The regular grid/float resize already updated the engine's model. A DOM box
        // that catches up independently needs a new overlay commit, even much later.
        const independent = Math.abs((box.width - before.width) - (box.modelWidth - before.modelWidth)) > 1
          || Math.abs((box.height - before.height) - (box.modelHeight - before.modelHeight)) > 1;
        if (independent && group.api.location.type === 'grid' && group.activePanel) corrected.add(group.activePanel.id);
      }
      if (corrected.size) queuePanelFit(api, ownPanelHosts(root).filter(host => corrected.has(host.dataset.dockPanel ?? '')));
    });
    const sync = () => {
      const current = new Set<Element>(api.groups.map(group => group.element));
      for (const element of observed) if (!current.has(element)) { observer.unobserve(element); observed.delete(element); seen.delete(element); }
      for (const element of current) if (!observed.has(element)) { observed.add(element); observer.observe(element); }
    };
    sync();
    const subscriptions = [api.onDidAddGroup(sync), api.onDidRemoveGroup(sync), api.onDidLayoutChange(sync)];
    return () => { subscriptions.forEach(subscription => { subscription.dispose(); }); observer.disconnect(); };
  }, [api, containerRef, queuePanelFit]);

  // The engine makes every group container a `region` named after its active panel, which duplicates the panel's own region name (a chart
  // card) and is no landmark of ours: each group's tab panel is already labelled by its tab. Removed on mount and whenever the engine sets
  // them again (title or active panel change).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const strip = (group: Element) => { group.removeAttribute('role'); group.removeAttribute('aria-label'); };
    const stripAll = () => { container.querySelectorAll('.dv-groupview').forEach(strip); };
    stripAll();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof Element && record.target.classList.contains('dv-groupview')) strip(record.target);
        else if (record.type === 'childList' && Array.from(record.addedNodes).some(node => node instanceof Element && (node.classList.contains('dv-groupview') || node.querySelector('.dv-groupview')))) stripAll();
      }
    });
    observer.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['role', 'aria-label'] });
    return () => { observer.disconnect(); };
  }, [containerRef, api]);

  // Row mode: the engine's own grid (the first `.dv-grid-view` inside the wrapper; a layout nested in a panel comes after it) is marked, so `dock.css`
  // switches off the sashes of this grid only and a nested layout keeps its pointer sashes.
  const rowsWrapper = useRef<HTMLDivElement>(null);
  const rowMode = rows !== undefined;
  useEffect(() => {
    const grid = rowMode && api ? rowsWrapper.current?.querySelector('.dv-grid-view') : null;
    if (!grid) return;
    grid.setAttribute('data-dock-rows-grid', '');
    return () => { grid.removeAttribute('data-dock-rows-grid'); };
  }, [api, rowMode]);

  // Which group holds focus drives the tab's `groupFocused`.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const panelAt = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      return target.closest<HTMLElement>('[data-dock-panel]')?.dataset.dockPanel ?? target.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId ?? null;
    };
    const focusIn = (event: FocusEvent) => { setFocusedPanel(panelAt(event.target)); };
    const focusOut = (event: FocusEvent) => { if (!(event.relatedTarget instanceof Node && container.contains(event.relatedTarget))) setFocusedPanel(null); };
    container.addEventListener('focusin', focusIn);
    container.addEventListener('focusout', focusOut);
    return () => { container.removeEventListener('focusin', focusIn); container.removeEventListener('focusout', focusOut); };
  }, [containerRef]);

  // A drag from another instance, or one that is not a panel, is refused (the engine already ignores foreign payloads, `viewId` mismatch at
  // main.esm.mjs:11510/11538; this makes the refusal explicit). `onUnhandledDragOver` is never accepted.
  const onWillDrop = useCallback((event: DockviewWillDropEvent) => {
    const data = event.getData();
    if (event.defaultPrevented || !live.current.interactive || !data || data.viewId !== event.api.id || refused(event, data)) {
      event.preventDefault();
      return;
    }
    if (data.tabGroupId) return;
    const source = groupDrags.current?.get(data)?.group;
    const panels = data.panelId ? [data.panelId] : source?.panels.map(panel => panel.id);
    const group = event.group;
    const anchor = group?.panels.find(panel => !panels?.includes(panel.id))?.id;
    const position = event.position === 'left' || event.position === 'right' || event.position === 'top' || event.position === 'bottom'
      ? event.position : 'center';
    event.preventDefault();
    if (!panels?.length || (event.kind !== 'edge' && !group)) return;
    const commitDrop = (edit: Extract<DockEdit, { kind: 'drop' }>) => {
      // The structural render can replace Dockview's snapshot before its geometry notification arrives.
      if (live.current.floating?.panels.length) reportChangedFloats(event.api, event.api.toJSON() as unknown as EngineLayout);
      report(edit);
    };
    if (event.kind === 'edge') {
      if (position !== 'center') commitDrop({ kind: 'drop', panels, whole: !data.panelId, target: { root: position } });
    } else if (group && anchor) {
      const tabs = group.panels;
      const oldIndex = tabs.findIndex(panel => panel.id === data.panelId);
      // Dockview's header index already accounts for removal of the source tab.
      const tabIndex = position === 'center'
        ? event.index ?? (event.kind === 'header_space' ? tabs.length - (oldIndex >= 0 ? 1 : 0) : undefined)
        : undefined;
      if (position === 'center' && oldIndex >= 0 && (tabIndex === undefined || oldIndex === tabIndex)) return;
      commitDrop({ kind: 'drop', panels, whole: !data.panelId, target: { panelId: anchor, position }, tabIndex });
    }
  }, [refused, report, reportChangedFloats]);

  // A cancelled engine drag (Escape) ends with `dragend` on its source tab or group strip. The group showing the preview can miss this event
  // and leave its in-place overlay visible. The source's `dragend` reaches the window, so every
  // overlay still shown is told the drag ended the way the engine does it for its own target (dockview-core main.esm.mjs `onDragEnd` -> `removeDropTarget`).
  // Where the overlay lives differs by Droptarget: a tab or header target draws its dropzone inside its own element, so a bubbling `dragend` from the
  // dropzone reaches it; the content target is built on `.dv-content-container` but, with `dndPanelOverlay: 'group'`, draws the dropzone in that
  // element's parent (`getOverlayOutline`), making the dropzone a sibling the bubbling event never reaches. So the dropzone's host also gets a non-bubbling
  // `dragend` on each child other than the dropzone (a child owning no overlay ignores it). The pointer-backend content target uses the same element
  // and outline, so it is covered too. No drop is committed (only an anchored override target commits on `dragend`, and this theme has none), the layout
  // is untouched, and only dropzones inside this container are reached, so a nested dock relays its own.
  const strip = useRef<HTMLDivElement>(null);
  const endTabDrag = useCallback(() => {
    setTabDrag(false);
    setDropOver(false);
  }, []);
  // Dockview has populated its transfer by the time dragstart bubbles here. Only this dock's tab opens the strip.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !api) return;
    const start = (event: DragEvent) => {
      const data = getPanelData();
      if (!event.defaultPrevented && data?.panelId && data.viewId === api.id) setTabDrag(true);
    };
    const dropOutside = (event: DragEvent) => {
      // Let the strip's native listener consume its own drop before hiding the target.
      if (event.target instanceof Node && strip.current?.contains(event.target)) return;
      endTabDrag();
    };
    container.addEventListener('dragstart', start);
    window.addEventListener('dragend', endTabDrag, true);
    window.addEventListener('drop', dropOutside, true);
    return () => {
      container.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', endTabDrag, true);
      window.removeEventListener('drop', dropOutside, true);
    };
  }, [api, containerRef, endTabDrag]);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let relaying = false;
    const ended = () => {
      if (relaying) return;
      relaying = true;
      try {
        container.querySelectorAll('.dv-drop-target-dropzone').forEach(zone => {
          zone.dispatchEvent(new Event('dragend', { bubbles: true }));
          Array.from(zone.parentElement?.children ?? []).forEach(sibling => {
            if (sibling !== zone) sibling.dispatchEvent(new Event('dragend'));
          });
        });
      } finally {
        relaying = false;
      }
    };
    window.addEventListener('dragend', ended, true);
    return () => { window.removeEventListener('dragend', ended, true); };
  }, [containerRef]);

  // The strip under the last row accepts one tab of this layout: not a whole group, not another layout's tab, not outside data. Every drag over the strip
  // ends here, taken or refused: an ancestor dock (the board around a pane) must never act on a drop released over it. These are native listeners on the
  // strip itself, which see the event before any ancestor's: React's own handlers run at the root, after the ancestors' native ones.
  const stripShown = tabDrag && rows?.dropBelowLabel !== undefined && interactive && maximizedPanelId === null;
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element || !stripShown) return;
    const accepted = () => {
      const data = getPanelData();
      return data && data.panelId && data.viewId === api?.id && data.panelId !== live.current.floating?.peekId ? data.panelId : null;
    };
    const effect = (event: DragEvent, value: 'move' | 'none') => { const transfer = event.dataTransfer as DataTransfer | null | undefined; if (transfer) transfer.dropEffect = value; };
    const enter = (event: DragEvent) => { event.stopPropagation(); };
    const over = (event: DragEvent) => {
      event.stopPropagation();
      if (accepted()) { event.preventDefault(); effect(event, 'move'); setDropOver(true); } else { effect(event, 'none'); setDropOver(false); }
    };
    const leave = () => { setDropOver(false); };
    const drop = (event: DragEvent) => {
      event.stopPropagation();
      endTabDrag();
      const panelId = accepted();
      if (!panelId) return;
      event.preventDefault();
      report({ kind: 'drop', panels: [panelId], whole: false, target: { below: topLevelRows(layout).length } });
    };
    element.addEventListener('dragenter', enter);
    element.addEventListener('dragover', over);
    element.addEventListener('dragleave', leave);
    element.addEventListener('drop', drop);
    return () => { element.removeEventListener('dragenter', enter); element.removeEventListener('dragover', over); element.removeEventListener('dragleave', leave); element.removeEventListener('drop', drop); };
  }, [stripShown, api, endTabDrag, report, layout]);

  const movable = interactive && !maximizedPanelId;
  const context = useMemo<Context>(() => {
    const focusGroup = focusedPanel ? groupOf(display, focusedPanel)?.panels ?? [] : [];
    const active = new Set<string>();
    const collect = (node: DockNode) => { if (node.type === 'group') active.add(node.active); else node.children.forEach(collect); };
    collect(display);
    floating?.panels.forEach(panel => { active.add(panel.panelId); });
    return { instanceId, panels: panelMap, visible, active, focused: new Set(focusGroup), display: display, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, reconciles, moves, onEdit, floating, movable };
  }, [instanceId, panelMap, visible, focusedPanel, display, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, reconciles, moves, onEdit, floating, movable]);

  return <EngineContext.Provider value={context}><DockChartHeadProvider>
    <div ref={rowsWrapper} data-dock-rows={rows ? '' : undefined} className={rows ? 'h-(--dock-rows-box) w-full' : 'h-full w-full'} style={rowsTotal === undefined ? undefined : { '--dock-rows-height': `${rowsTotal}px`, '--dock-rows-box': `${rowsBox}px` } as CSSProperties}>
      <DockviewReact components={COMPONENTS} tabComponents={TAB_COMPONENTS} defaultTabComponent={DockTab} rightHeaderActionsComponent={GroupActions} leftHeaderActionsComponent={GroupTabsEnd}
        onReady={onReady} onWillDrop={onWillDrop} theme={THEME} dndEdges={dockDndEdges} dropOverlayModel={dockDropOverlayModel} defaultRenderer="always" singleTabMode="fullwidth"
        disableAutoResizing disableFloatingGroups floatingGroupBounds="boundedWithinViewport" floatingGroupDragHandle={floating ? 'tabbar' : undefined} disableDnd={!interactive} announcements={false} />
    </div>
    {moveEnabled && <p role="status" className="sr-only">{dockMoveStatus?.kind === 'retry' ? m('workspaceDropTargetChanged') : ''}</p>}
    {stripShown && <div ref={strip} data-dock-drop-below
      className={`sticky bottom-0 z-20 -mt-[72px] flex h-[72px] items-center justify-center rounded-lg border-2 border-dashed text-sm ${dropOver ? 'border-accent-primary bg-surface-row-hover text-text-primary' : 'border-border-strong bg-surface-card text-text-muted'}`}>{rows?.dropBelowLabel}</div>}
    {interactive && !maximizedPanelId && <DockSeparators layout={layout} addressLayout={addressLayout} rects={rects} minPanelSize={minPanelSize} panelMinimums={panelMinimums} instanceId={instanceId} label={separatorLabel} onEdit={report} readPx={readEnginePx} rows={rows} containerRef={containerRef} layoutScope={layoutScope} />}
  </DockChartHeadProvider></EngineContext.Provider>;
}

