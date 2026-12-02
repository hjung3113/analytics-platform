import { dockTheme, dockDndEdges, dockDropOverlayModel } from './dockPresentation';
/**
 * The only module that imports the layout engine (`dockview-react`, ADR-0067 decision 2). Loaded lazily by `DockLayout`; nothing in
 * its signature or output exposes an engine type or the engine's JSON.
 */
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject,
} from 'react';
import {
  DockviewReact, getPanelData, type DockviewApi, type DockviewReadyEvent, type DockviewWillDropEvent, type DockviewWillShowOverlayLocationEvent, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps, type IDockviewPanelProps,
} from 'dockview-react';
import { TransientOverlayScope, prefersReducedMotion } from '@ap/ui';
import { useAnalysisSelectionSourceHighlighted } from '@ap/kernel/host';
import { groupOf, panelOrder } from './commands';
import { DockSeparators, type DockRect } from './DockSeparators';
import type { DockLayoutProps, DockPanel, DockPlacementEdit, DockRows, DockFloating } from './dockTypes';
import { fromEngineLayout, keepStoredSizes, sameDockTree, toEngineLayout, type EngineLayout } from './engineModel';
import { DockChartHeadProvider, DockChartLayoutActionsSlot, DockChartMaximizeTarget, DockChartPaneEngaged, DockChartPaneId, useDockChartSlot } from './DockChartHead';
import { PanelBoundary } from './PanelBoundary';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { PageBoundContext, PageFlowContext } from '../pageFlow';
import { menuAfterRebuild } from './focusTab';
import { isProgrammaticFocus, programmaticFocus } from './programmaticFocus';
import { canonicalDockTree, type DockNode } from './schema';
import './dock.css';

export type DockEngineProps = Pick<DockLayoutProps, 'panels' | 'layout' | 'onLayoutChange' | 'renderTab' | 'renderGroupActions' | 'renderGroupTabsEnd' | 'tabA11y' | 'separatorLabel' | 'canDropAt'> & {
  /** What the engine shows: `layout`, or the one-group stack of the narrow display. */
  display: DockNode;
  /** False in the narrow display or preview: no drag and drop or dock layout reports. */
  interactive: boolean;
  readOnly: boolean;
  /** Effective maximized panel (null in the narrow display). */
  maximizedPanelId: string | null;
  /** Panels whose content is on screen; everything else is inert and its overlays are closed. */
  visible: ReadonlySet<string>;
  minPanelSize: { width: number; height: number };
  onActivate: (panelId: string) => void;
  containerRef: RefObject<HTMLElement | null>;
  instanceId: string;
  /** The header host supplies the layout actions for the combined chart head. */
  mergeChartHead: boolean;
  /** Row mode (see `DockRows`); absent = the layout fills its container. */
  rows?: DockRows;
  /** Single report for every accepted, completed placement edit (tab, whole group, or re-docked float). */
  onPlacement?: (edit: DockPlacementEdit) => void;
  floating?: DockFloating;
};

type Context = {
  instanceId: string;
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
  onActivate: (panelId: string) => void;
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
  return <div id={`${engine.instanceId}-panel-${id}`} data-dock-panel={id} data-dock-visible={visible} data-analysis-source-highlighted={visible && sourceHighlighted ? '' : undefined} inert={!visible} tabIndex={-1} className="h-full min-h-0 min-w-0 scrollbar-panel overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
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
      // layout (its panel belongs to that layout's `onActivate`).
      if (isProgrammaticFocus()) return;
      const root = event.currentTarget.closest('[data-dock-layout]');
      if (event.target instanceof Element && event.target.closest('[data-dock-layout]') !== root) return;
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) engine.onActivate(id);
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
  return <span ref={mark} data-dock-tab={id} data-analysis-source-highlighted={sourceHighlighted && !engine.visible.has(id) ? '' : undefined} className="t-card-title flex min-w-0 items-center truncate">
    {engine.renderTab?.(id, { active: engine.active.has(id), groupFocused: engine.focused.has(id) }) ?? <span className="min-w-0 truncate">{engine.panels.get(id)?.title ?? id}</span>}
  </span>;
}

/** Fired on the layout root when a sash drag ends and the panel contents are released. */
const RESIZE_END = 'dock-resize-end';
const PEEK_TOP = 48;
const PEEK_HEIGHT = 440;
const HEADER_HEIGHT = 42;

function GroupActions({ activePanel, panels }: IDockviewHeaderActionsProps) {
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
  // Registering the workspace actions changes the chart context; keep the host's action props stable across that update.
  const actions = useMemo(() => group && renderGroupActions?.(group, { stripWidth: stripWidth ?? 0 }), [group, renderGroupActions, stripWidth]);
  // The header strip is the slot's container; its width is what the host fits the tabs and its own content into.
  useLayoutEffect(() => {
    const strip = slot.current?.closest<HTMLElement>('.dv-tabs-and-actions-container');
    if (!strip) return;
    // While a sash is dragged the width is read once, when the drag ends (`DockEngine` announces it), not on every frame.
    const root = strip.closest('[data-dock-layout]');
    const measure = () => { if (!root?.hasAttribute('data-dock-resizing')) setStripWidth(Math.round(strip.getBoundingClientRect().width)); };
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
    const measure = () => { setHostWidth(Math.round(host.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0))); };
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
const THEME = dockTheme(true);
const rowTrackMargin = (count: number) => THEME.gap * (count - 1) / count;

/** A native edit can be accepted without rebuilding if it kept the exact root tracks. */
function hasRowTracks(api: DockviewApi, wanted: DockNode, heights: readonly number[] | undefined): boolean {
  if (!heights || wanted.type !== 'branch' || wanted.dir !== 'column' || api.hasMaximizedGroup()) return true;
  const { grid } = api.toJSON();
  if (grid.orientation !== 'VERTICAL' || !Array.isArray(grid.root.data) || grid.root.data.length !== heights.length) return false;
  const margin = rowTrackMargin(heights.length);
  // Summing fractional margins can leave a subpixel floating-point remainder on the last track.
  return grid.root.data.every((child, index) => child.size !== undefined && Math.abs(child.size - (heights[index]! + margin)) < 1e-6);
}

/** Inner sashes edit the measured split. The disabled root sashes leave the stored row shares in charge. */
function keepRowShares(tree: DockNode, stored: DockNode): DockNode {
  return tree.type === 'branch' && stored.type === 'branch' && stored.dir === 'column' ? { ...tree, sizes: stored.sizes } : tree;
}
type SerializedLayout = Parameters<DockviewApi['fromJSON']>[0];

const sameRects = (a: Record<string, DockRect>, b: Record<string, DockRect>) => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => {
    const x = a[key]; const y = b[key]!;
    return x !== undefined && x.left === y.left && x.top === y.top && x.width === y.width && x.height === y.height;
  });
};

/**
 * The tree the engine shows. While a group is maximized `toJSON` is not used (it leaves and re-enters maximize, dockview-core
 * main.esm.mjs:2473-2506); the group's tab order and active tab are read from the group API instead (`api.groups` :3901, `group.panels` and
 * `group.activePanel` :11956-11959) onto the stored layout. Panels cannot cross groups meanwhile (the other groups are hidden).
 */
function readEngine(api: DockviewApi, stored: DockNode): ReturnType<typeof fromEngineLayout> {
  if (!api.hasMaximizedGroup()) return fromEngineLayout(api.toJSON() as unknown as EngineLayout);
  const groups = api.groups;
  const read = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(read) };
    const engine = groups.find(candidate => candidate.panels.some(panel => panel.id === node.panels[0]));
    const ids = engine?.panels.map(panel => panel.id) ?? [];
    if (!engine || ids.length !== node.panels.length || !ids.every(id => node.panels.includes(id))) return node;
    const active = engine.activePanel?.id;
    return { type: 'group', panels: ids, active: active && ids.includes(active) ? active : node.active };
  };
  return { tree: canonicalDockTree(read(stored)), measured: false, floating: [] };
}

export default function DockEngine({
  panels, layout, display, interactive, readOnly, maximizedPanelId, visible, minPanelSize, onLayoutChange, onActivate, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, separatorLabel, canDropAt,
  containerRef, instanceId, rows, floating, onPlacement,
}: DockEngineProps) {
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
  const applied = useRef<{ key: string; meta: string; tracks: string } | null>(null);
  // `emitted`: the key of the tree last reported to the parent (it already shows in the engine); `pending`: a report awaits the parent's answer.
  const emitted = useRef<string | null>(null);
  const emittedFloating = useRef<string | null>(null);
  const pending = useRef(false);
  // Dockview moves synchronously after onWillDrop and can emit layout events mid-move. Read the tree after the move completes.
  const pendingPlacement = useRef<Omit<DockPlacementEdit, 'layout' | 'floating'> | null>(null);
  // `dragging`: a sash drag is live or its final notification is still due; `released`: the pointer is up and `dragTimer` is the fallback that lowers it.
  const dragging = useRef(false);
  const released = useRef(false);
  const dragTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sashStart = useRef<DockNode | null>(null);
  // `deferred`: a sash drag changed the sizes and the parent has not been told yet (it is told once, when the drag ends); `frozen`: the panel hosts held at their size.
  const deferred = useRef(false);
  const frozen = useRef<HTMLElement[]>([]);
  const canonicalDisplay = useMemo(() => canonicalDockTree(display), [display]);
  const key = useMemo(() => JSON.stringify(canonicalDisplay), [canonicalDisplay]);
  const panelMinimums = useMemo(() => new Map(panels.map(panel => [panel.id, { minWidth: panel.minWidth, minHeight: panel.minHeight }])), [panels]);
  // No floating capability and none floating are the same engine tree: a workspace turns floating off below its narrow width, and a drawer
  // opening beside it crosses that width. Keyed apart, every open and close rebuilt all groups and dropped focus in their headers (#3140, #3166).
  const floatingKey = JSON.stringify(floating?.panels ?? []);
  const meta = useMemo(() => JSON.stringify([panels.map(panel => [panel.id, panel.title, panel.minWidth, panel.minHeight]), minPanelSize, floatingKey]), [panels, minPanelSize, floatingKey]);
  // Reconcile against the tree, metadata and row px independently; measuring rows can keep the same tree and shares.
  const rowsTotal = rows ? rows.heights.reduce((sum, height) => sum + height, 0) : undefined;
  // Include the spaces between the rows in the engine box.
  const rowsBox = rows && rowsTotal !== undefined ? (maximizedPanelId && rows.maximizedHeight !== undefined ? rows.maximizedHeight : rowsTotal + Math.max(0, rows.heights.length - 1) * THEME.gap) : undefined;
  const rowHeights = rows?.heights;
  const tracks = rowHeights?.join(',') ?? '';
  const live = useRef({ layout, interactive, onLayoutChange, onPlacement, canonicalDisplay, panels, minPanelSize, rowsBox, rowHeights, tracks, maximizedPanelId, floating });
  useLayoutEffect(() => { live.current = { layout, interactive, onLayoutChange, onPlacement, canonicalDisplay, panels, minPanelSize, rowsBox, rowHeights, tracks, maximizedPanelId, floating }; });
  const panelMap = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!api || !container) return;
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
  const refused = useCallback((event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent): boolean => {
    const judge = canDrop.current;
    const data = event.getData();
    // Each floating window belongs to one panel. In particular, a primary or opted-out tab cannot enter a floating group by a drop.
    if (event.kind !== 'edge' && event.group?.panels.some(panel => live.current.floating?.panels.some(item => item.panelId === panel.id))) return true;
    // A temporary peek stays hidden until its explicit pin action restores its place.
    if (data?.panelId && data.panelId === live.current.floating?.peekId) return true;
    const source = data?.groupId ? apiRef.current?.getGroup(data.groupId) : undefined;
    if (source?.panels.some(panel => panel.id === live.current.floating?.peekId)) return true;
    // A dragged whole group has no panel id: it keeps the engine's behaviour.
    if (!judge || !data?.panelId) return false;
    const target = event.kind === 'edge' ? undefined : event.group;
    return !judge({ panelId: data.panelId, targetGroupPanelIds: target ? target.panels.map(panel => panel.id) : [], position: event.position });
  }, []);
  const onReady = useCallback((event: DockviewReadyEvent) => {
    setApi(event.api);
    // A refused place draws no preview; the drag effect stays `none` there because nothing accepts it.
    event.api.onWillShowOverlay(overlay => { if (refused(overlay)) overlay.preventDefault(); });
  }, [refused]);

  // Report what the user did to the engine (drag, sash, tab drop, tab activation) as a new tree. Sizes are only news while a sash is being
  // dragged: the engine's own px rounding, gaps and minimum sizes would otherwise differ from `layout` by a fraction on every load.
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
  // Clears the gesture without telling the parent: cancel (a caller-owned layout lands), dispose (unmount) and the tail of settling.
  const endDrag = useCallback(() => {
    clearTimeout(dragTimer.current);
    dragging.current = false;
    sashStart.current = null;
    released.current = false;
    deferred.current = false;
    thaw();
  }, [thaw]);
  const report = useCallback((next: DockNode, placement?: Omit<DockPlacementEdit, 'layout'>) => {
    const nextKey = JSON.stringify(next);
    // The engine fires several events for one change (active, move, layout) before the parent's commit; the same tree is reported once.
    if (nextKey === emitted.current) return;
    emitted.current = nextKey;
    pending.current = true;
    if (placement && live.current.onPlacement) live.current.onPlacement({ ...placement, layout: next });
    else live.current.onLayoutChange(next);
    // A parent that ignores the change leaves the engine ahead of `layout`; the epoch makes the reconcile below run and win.
    setEpoch(value => value + 1);
  }, []);
  const check = useCallback((target: DockviewApi, drop?: Omit<DockPlacementEdit, 'layout' | 'floating'>) => {
    if (applying.current || pendingPlacement.current) return;
    // A sash drag is measured and reported when it ends, not on every frame of it.
    const sashDrag = dragging.current && !released.current;
    if (!sashDrag) scheduleMeasure();
    if (readOnly) return;
    const current = live.current;
    if (!current.interactive && !current.floating) return;
    const shown = canonicalDockTree(current.layout);
    const read = readEngine(target, shown);
    const placement = drop && !sameDockTree(read.tree, shown, { sizes: false, ignoreActive: true }) ? drop : undefined;
    if (current.floating && !target.hasMaximizedGroup()) {
      const persistent = read.floating.filter(panel => panel.panelId !== current.floating?.peekId);
      const expected = current.floating.panels.filter(panel => panel.panelId !== current.floating?.peekId);
      if (JSON.stringify(persistent) !== JSON.stringify(expected)) {
        if (!current.interactive) {
          // Compact display shows a projection of the dock tree. Only report geometry from it.
          if (JSON.stringify(persistent.map(panel => panel.panelId)) === JSON.stringify(expected.map(panel => panel.panelId))) {
            current.floating.onChange(persistent, current.layout);
          }
          return;
        }
        const nextTree = keepStoredSizes(read.tree, shown);
        const floatKey = JSON.stringify([persistent, nextTree]);
        if (floatKey === emittedFloating.current) return;
        emittedFloating.current = floatKey;
        const placed = new Set(panelOrder(nextTree));
        const returned = expected.filter(item => placed.has(item.panelId) && !persistent.some(panel => panel.panelId === item.panelId));
        const moved = placement?.panelIds.filter(id => placed.has(id));
        if (current.onPlacement && (moved?.length || returned.length)) {
          current.onPlacement({
            panelIds: moved?.length ? moved : returned.map(item => item.panelId),
            anchor: placement?.anchor,
            layout: nextTree,
            singleTab: placement?.singleTab ?? returned.length === 1,
            floating: persistent,
          });
        } else {
          current.floating.onChange(persistent, nextTree);
        }
        return;
      }
    }
    if (!current.interactive) return;
    const structural = !sameDockTree(read.tree, shown, { sizes: false });
    const resized = !structural && dragging.current && read.measured && !sameDockTree(read.tree, sashStart.current ?? shown, { sizes: true, tolerance: 0.05 });
    // The first measured notification after the pointer is up is the drag's own final one: it consumes the permission before the parent is told,
    // so nothing later (a reconcile, a window resize) can be reported as this drag's sizes.
    if (released.current && read.measured) endDrag();
    if (!structural && !resized) return;
    // The sizes of a drag in progress are only remembered; the final notification (or the release timer) tells the parent once.
    if (resized && sashDrag) { deferred.current = true; return; }
    // Only a sash drag brings the engine's sizes along; any other change keeps the stored shares (the engine's px are rounded and clamped).
    if (structural) {
      const nextTree = keepStoredSizes(read.tree, shown);
      report(nextTree, placement);
      return;
    }
    report(current.rowHeights ? keepRowShares(read.tree, shown) : read.tree);
  }, [scheduleMeasure, endDrag, report, readOnly]);
  useEffect(() => {
    if (!api) return;
    const subscriptions = [api.onDidLayoutChange(() => { check(api); }), api.onDidActivePanelChange(() => { check(api); }), api.onDidMovePanel(() => { setMoves(value => value + 1); check(api); })];
    const container = containerRef.current;
    // The engine ends a sash drag on a document `pointerup` (dockview-core main.esm.mjs:1519-1532), after this window-capture handler. Its sash-end
    // event becomes a layout change (:2159-2161), propagates up the grid (:2225-2231, :2576-2578) and is buffered by `BaseGrid` (:2974-2977) into
    // `onDidLayoutChange`, an `AsapEvent` fired from `queueMicrotask` (:2952-2953, :300-307). That notification is the drag's final one and `check`
    // consumes the permission there. A drag that changed nothing sends none, so the timer lowers the flag once the dispatch and its microtasks are
    // done; `applyLayout` lowers it too when a caller-owned layout lands first.
    // No final notification came: lower the flag, and tell the parent the sizes the drag left in the engine, if it changed any.
    const settle = () => {
      const owed = deferred.current && released.current;
      const start = sashStart.current;
      endDrag();
      scheduleMeasure();
      if (!owed) return;
      const current = live.current;
      const shown = canonicalDockTree(current.layout);
      const read = readEngine(api, shown);
      if (current.interactive && read.measured && sameDockTree(read.tree, shown, { sizes: false }) && !sameDockTree(read.tree, start ?? shown, { sizes: true, tolerance: 0.05 })) {
        report(current.rowHeights ? keepRowShares(read.tree, shown) : read.tree);
      }
    };
    const up = () => {
      if (!dragging.current || released.current) return;
      released.current = true;
      clearTimeout(dragTimer.current);
      dragTimer.current = setTimeout(settle, 0);
    };
    const down = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest('.dv-sash'))) return;
      // A press while the pointer of the running drag is still down is not a new drag: nothing is thawed or frozen again mid-gesture.
      if (dragging.current && !released.current) return;
      // A released drag still waiting for its timer is owed to the parent: settle it before the next one starts.
      if (dragging.current) settle();
      if (live.current.rowHeights) {
        // A width minimum or rounding can make the drawn inner split differ from its stored shares before the gesture.
        const read = readEngine(api, live.current.canonicalDisplay);
        if (read.measured) sashStart.current = read.tree;
      }
      dragging.current = true;
      freeze();
    };
    container?.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      endDrag();
      subscriptions.forEach(subscription => { subscription.dispose(); });
      container?.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, [api, check, containerRef, endDrag, freeze, report, scheduleMeasure]);

  // A tab drag of this layout opens the row strip (#2508); `dropOver` is the strip's accept highlight.
  const [dropOver, setDropOver] = useState(false);
  const [tabDrag, setTabDrag] = useState(false);
  /** Puts the live engine on `live.current.canonicalDisplay` (shares at the engine's current size) and brings focus back to the tab it had. */
  const applyLayout = useCallback((target: DockviewApi, appliedKey: string, appliedMeta: string) => {
    const { canonicalDisplay: wanted, panels: wantedPanels, minPanelSize: minimum, rowsBox: total, rowHeights, tracks, maximizedPanelId, floating } = live.current;
    const focusedBefore = containerRef.current?.contains(document.activeElement) ? document.activeElement : null;
    // A group's ⋯ (or merged chart «더보기») is rebuilt with its header: focus goes to that group's tab, and on to the new menu only while a
    // caller claims it (#3140, `menuAfterRebuild`).
    const focusedMenuPanel = focusedBefore instanceof HTMLElement && focusedBefore.matches('[data-dock-group-menu]')
      ? focusedBefore.closest<HTMLElement>('[data-dock-group-actions]')?.dataset.dockActive : undefined;
    const focusedTabId = focusedBefore instanceof HTMLElement ? focusedBefore.closest<HTMLElement>('[role="tab"]')?.dataset.tabPanelId ?? focusedMenuPanel : undefined;
    if (released.current) endDrag();
    // `fromJSON` replaces the tab nodes; a drag whose source is gone never delivers its `dragend` to the window, so the strip would stay (#2508).
    setTabDrag(false);
    setDropOver(false);
    applying.current = true;
    try {
      // `fromJSON` ends with a forced relayout at the size the engine had when it started, which would scale every row of the new layout to the
      // old height until the ResizeObserver tells the engine the new one. Put the engine on the new height first, so that size is the new one.
      if (total !== undefined && target.height !== total) target.layout(target.width, total);
      const serialized = toEngineLayout(wanted, wantedPanels, minimum, { width: target.width, height: total ?? target.height }, floating?.panels);
      const children = serialized.grid.root.data;
      const exactRows = !maximizedPanelId && serialized.grid.orientation === 'VERTICAL' && rowHeights?.length === children.length ? rowHeights : undefined;
      const margin = exactRows ? rowTrackMargin(exactRows.length) : 0;
      if (exactRows) {
        // Dockview subtracts an equal share of the total gap from each track it draws.
        children.forEach((child, index) => { child.size = exactRows[index]! + margin; });
      }
      // Proportional layout rounds the tracks on every relayout, including when only the width changes.
      // Keep fractional gap shares for a stack whose box height is already fixed by its rows.
      target.updateOptions({ proportionalLayout: Number.isInteger(margin) });
      target.fromJSON(serialized as unknown as SerializedLayout, { reuseExistingPanels: true });
      for (const item of floating?.panels ?? []) {
        const panel = target.getPanel(item.panelId);
        if (panel?.api.location.type === 'floating') panel.group.element.dataset.dockFloating = item.panelId;
      }
    } finally {
      applying.current = false;
    }
    applied.current = { key: appliedKey, meta: appliedMeta, tracks };
    emitted.current = null;
    emittedFloating.current = null;
    pendingPlacement.current = null;
    if (focusedBefore instanceof HTMLElement && !focusedBefore.isConnected) {
      // The same panel's tab if it is still there (the tab is rebuilt when its title changes), else the first active tab.
      const tabs = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []);
      const tab = tabs.find(item => focusedTabId !== undefined && item.dataset.tabPanelId === focusedTabId) ?? tabs.find(item => item.getAttribute('aria-selected') === 'true');
      if (tab) programmaticFocus(() => { tab.focus({ preventScroll: true }); });
      const layout = containerRef.current;
      if (tab && layout && focusedMenuPanel !== undefined && tab.dataset.tabPanelId === focusedMenuPanel) menuAfterRebuild(layout, focusedMenuPanel, tab);
    }
    setReconciles(value => value + 1);
    scheduleMeasure();
  }, [containerRef, scheduleMeasure, endDrag]);

  // Bring the engine to `display` without remounting any panel: `fromJSON(…, { reuseExistingPanels: true })` re-parents the live panels
  // (dockview-core main.esm.mjs:17640). Never `clear()` and never `close()` (those dispose panels, D9).
  useEffect(() => {
    if (!api) return;
    const { canonicalDisplay: wanted, panels: wantedPanels, rowHeights } = live.current;
    const engineIds = api.panels.map(panel => panel.id).sort().join('\n');
    const wantedIds = wantedPanels.map(panel => panel.id).sort().join('\n');
    const answered = pending.current;
    pending.current = false;
    let rebuild: boolean;
    if (!applied.current || applied.current.meta !== meta || applied.current.tracks !== tracks || engineIds !== wantedIds) rebuild = true;
    else if (applied.current.key !== key) rebuild = key !== emitted.current || !hasRowTracks(api, wanted, rowHeights);
    else if (answered) rebuild = true;
    else {
      rebuild = !sameDockTree(readEngine(api, wanted).tree, wanted, { sizes: false });
    }
    if (!rebuild) { applied.current = { key, meta, tracks }; return; }
    applyLayout(api, key, meta);
  }, [api, key, meta, tracks, epoch, applyLayout]);

  // Row mode: the container height and the top-level shares change together. The engine would otherwise relayout the new height with the old
  // shares (every row scaled) and correct it a frame later, which moves rows the user did not touch. Here, before paint, the live engine is
  // put on the new shares at the new height; the reconcile effect above then finds nothing left to do.
  useLayoutEffect(() => {
    if (!api || rowsBox === undefined || !applied.current || applied.current.meta !== meta) return;
    if (applied.current.tracks === tracks && (applied.current.key === key || key === emitted.current)) return;
    applyLayout(api, key, meta);
  }, [api, rowsBox, key, meta, tracks, applyLayout]);

  // Maximize is the engine's group maximize and is never stored, so it is re-asserted after every reconcile. The engine hides the other groups
  // with the px size they had, and gives that size back on restore whatever the container became meanwhile: a resize in between leaves the
  // shares skewed (and below the minimum), so every restore puts the stored shares back at the current size. The size at the start of the
  // maximize and at the restore cannot tell whether it changed in between (1440 -> 600 -> 1440 looks unchanged), and re-applying equal shares
  // changes nothing.
  useEffect(() => {
    if (!api) return;
    const target = maximizedPanelId ? api.getPanel(maximizedPanelId) : undefined;
    if (target) {
      if (!target.api.isMaximized()) {
        api.updateOptions({ proportionalLayout: true });
        target.api.maximize();
      }
    } else if (api.hasMaximizedGroup()) {
      api.exitMaximizedGroup();
      if (applied.current) applyLayout(api, applied.current.key, applied.current.meta);
    }
    scheduleMeasure();
  }, [api, maximizedPanelId, key, epoch, reconciles, scheduleMeasure, applyLayout]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(scheduleMeasure);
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
    const seen = new Map<Element, string>();
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        if (!observed.has(target)) continue;
        const box = `${Math.round(contentRect.width)}x${Math.round(contentRect.height)}`;
        const before = seen.get(target);
        seen.set(target, box);
        if (before === undefined || before === box || root.hasAttribute('data-dock-resizing')) continue;
        api.groups.find(group => group.element === target)?.relayout();
      }
    });
    const sync = () => {
      const current = new Set<Element>(api.groups.map(group => group.element));
      for (const element of observed) if (!current.has(element)) { observer.unobserve(element); observed.delete(element); seen.delete(element); }
      for (const element of current) if (!observed.has(element)) { observed.add(element); observer.observe(element); }
    };
    sync();
    const subscriptions = [api.onDidAddGroup(sync), api.onDidRemoveGroup(sync), api.onDidLayoutChange(sync)];
    return () => { subscriptions.forEach(subscription => { subscription.dispose(); }); observer.disconnect(); };
  }, [api, containerRef]);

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
  const onRowPanelDrop = rows?.onPanelDrop;
  const onWillDrop = useCallback((event: DockviewWillDropEvent) => {
    pendingPlacement.current = null;
    const data = event.getData();
    if (!data || data.viewId !== event.api.id) { event.preventDefault(); return; }
    if (refused(event)) event.preventDefault();
    const acceptedPanelId = event.defaultPrevented ? null : data.panelId;
    if (!live.current.onPlacement) onRowPanelDrop?.(acceptedPanelId);
    if (event.defaultPrevented || !live.current.onPlacement) return;
    const panelIds = data.panelId !== null
      ? [data.panelId]
      : (apiRef.current?.getGroup(data.groupId)?.panels.map(panel => panel.id) ?? []);
    if (!panelIds.length) return;
    const anchor = event.kind === 'edge' ? undefined : event.group?.panels.find(panel => !panelIds.includes(panel.id))?.id;
    const drop = { panelIds, anchor, singleTab: data.panelId !== null };
    pendingPlacement.current = drop;
    queueMicrotask(() => {
      if (pendingPlacement.current !== drop) return;
      pendingPlacement.current = null;
      check(event.api, drop);
    });
  }, [check, onRowPanelDrop, refused]);

  // A cancelled native drag (Escape) ends with `dragend` on the dragged tab, which is not inside the group showing the preview, so the engine's own
  // `dragend` listeners never hear it and its in-place overlay stays visible. The tab's `dragend` reaches this container (and the window), so every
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
  const onDropBelow = rows?.onDropBelow;
  const stripShown = tabDrag && onDropBelow !== undefined && interactive && maximizedPanelId === null;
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
      onDropBelow(panelId);
    };
    element.addEventListener('dragenter', enter);
    element.addEventListener('dragover', over);
    element.addEventListener('dragleave', leave);
    element.addEventListener('drop', drop);
    return () => { element.removeEventListener('dragenter', enter); element.removeEventListener('dragover', over); element.removeEventListener('dragleave', leave); element.removeEventListener('drop', drop); };
  }, [stripShown, api, onDropBelow, endTabDrag]);

  const context = useMemo<Context>(() => {
    const focusGroup = focusedPanel ? groupOf(canonicalDisplay, focusedPanel)?.panels ?? [] : [];
    const active = new Set<string>();
    const collect = (node: DockNode) => { if (node.type === 'group') active.add(node.active); else node.children.forEach(collect); };
    collect(canonicalDisplay);
    floating?.panels.forEach(panel => { active.add(panel.panelId); });
    return { instanceId, panels: panelMap, visible, active, focused: new Set(focusGroup), display: canonicalDisplay, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, reconciles, moves, onActivate, floating };
  }, [instanceId, panelMap, visible, focusedPanel, canonicalDisplay, renderTab, renderGroupActions, renderGroupTabsEnd, mergeChartHead, tabA11y, reconciles, moves, onActivate, floating]);

  // Separator keys change the layout without the engine having moved: the parent's answer is applied to the engine (or reverted if it ignores it).
  const separate = (next: DockNode) => {
    emitted.current = null;
    pending.current = true;
    onLayoutChange(next);
    setEpoch(value => value + 1);
  };

  return <EngineContext.Provider value={context}><DockChartHeadProvider>
    <div ref={rowsWrapper} data-dock-rows={rows ? '' : undefined} className={rows ? 'h-(--dock-rows-box) w-full' : 'h-full w-full'} style={rowsTotal === undefined ? undefined : { '--dock-rows-height': `${rowsTotal}px`, '--dock-rows-box': `${rowsBox}px` } as CSSProperties}>
      <DockviewReact components={COMPONENTS} tabComponents={TAB_COMPONENTS} defaultTabComponent={DockTab} rightHeaderActionsComponent={GroupActions} leftHeaderActionsComponent={GroupTabsEnd}
        onReady={onReady} onWillDrop={onWillDrop} theme={dockTheme(prefersReducedMotion())} dndEdges={dockDndEdges} dropOverlayModel={dockDropOverlayModel} defaultRenderer="always" singleTabMode="fullwidth"
        disableFloatingGroups floatingGroupBounds="boundedWithinViewport" floatingGroupDragHandle={floating ? 'tabbar' : undefined} disableDnd={!interactive} announcements={false} />
    </div>
    {stripShown && <div ref={strip} data-dock-drop-below
      className={`sticky bottom-0 z-20 -mt-[72px] flex h-[72px] items-center justify-center rounded-lg border-2 border-dashed text-sm ${dropOver ? 'border-accent-primary bg-surface-row-hover text-text-primary' : 'border-border-strong bg-surface-card text-text-muted'}`}>{rows?.dropBelowLabel}</div>}
    {interactive && !maximizedPanelId && <DockSeparators layout={layout} rects={rects} minPanelSize={minPanelSize} panelMinimums={panelMinimums} instanceId={instanceId} label={separatorLabel} onChange={separate} rows={rows} containerRef={containerRef} />}
  </DockChartHeadProvider></EngineContext.Provider>;
}

