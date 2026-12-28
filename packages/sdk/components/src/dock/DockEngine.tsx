import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { cn } from '@ap/ui';
import { flushSync } from 'react-dom';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { DOCK_MESSAGES } from './messages';
import { observe, observing } from '../observation';
import { revealDockGroup } from '../visibleArea';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { DockChartHeadProvider } from './DockChartHead';
import { DockGroup } from './DockGroup';
import { DockSeparators } from './DockSeparators';
import { DockSurface } from './DockSurface';
import { useOutsidePlaces } from './outsideContent';
import { PanelHost } from './PanelHost';
import { RetainedPanel } from './RetainedPanel';
import { DOCK_SURFACE_CLASS } from './dockPresentation';
import { dockTabById, DOCK_MOVE_POSITIONS, movableDockTab, ownedDockElements, type MoveEdit } from './dockMoveGeometry';
import { topLevelRows } from './displayModel';
import { panelOrder } from './percent';
import type { DockDrop, DockEdit, DockLayoutProps, DockRows, DockFloating } from './dockTypes';
import type { Layout } from './engine/tree';
import { DOCK_GAP, dockGeometry, drawDock, drawnLayout, measureDock, separatorKey, type DrawnNode, type DrawnSeparator, type DockScrollPosition } from './layoutGeometry';
import type { DockNode } from './schema';
import { useDockFloat } from './useDockFloat';
import { useDockGroupFocus } from './useDockGroupFocus';
import { useDockMove, type DockMovePress } from './useDockMove';
import { RESIZE_END } from './panelGeometry';
import type { SeparatorDescriptor } from './dockSashGesture';
import { useDockSash } from './useDockSash';
import { useNativeDockDrag } from './useNativeDockDrag';
import './dock.css';

export type DockEngineProps = Pick<DockLayoutProps, 'panels' | 'layout' | 'renderTab' | 'renderGroupActions' | 'renderGroupTabsEnd' | 'tabA11y' | 'separatorLabel' | 'canDropAt' | 'outside'> & {
  layoutScope?: string;
  scrollScope?: object;
  gestureScope?: object;
  reveal?: { panelId: string; seq: number } | null;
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
  onTabSelect: (id: string) => void;
  containerRef: RefObject<HTMLElement | null>;
  instanceId: string;
  /** The header host supplies the layout actions for the combined chart head. */
  mergeChartHead: boolean;
  /** Row mode (see `DockRows`); absent = the layout fills its container. */
  rows?: DockRows;
  pointerMove?: { project: (edit: MoveEdit) => Layout | null; scope: object; stored?: object; press: RefObject<DockMovePress | null> };
  floating?: DockFloating;
};

/** Focus belongs to a dock only when the nearest dock layout around it is that dock's; a nested dock owns its own focus. */
function ownsDockFocus(target: EventTarget | null, root: HTMLElement | null): boolean {
  return target instanceof Element && target.closest('[data-dock-layout]') === root;
}
const SCROLL_LINE = '[data-dock-split][data-dock-scrolls]';
function dockScrollbarSize(surface: HTMLElement) {
  const probe = surface.ownerDocument.createElement('div');
  probe.className = 'scrollbar-panel';
  probe.setAttribute('data-dock-scrollbar-probe', '');
  surface.append(probe);
  const size = { scrollbarWidth: probe.offsetWidth - probe.clientWidth, scrollbarHeight: probe.offsetHeight - probe.clientHeight };
  probe.remove();
  return size;
}

const directions = {
  left: 'dockMoveLeft', right: 'dockMoveRight', top: 'dockMoveTop', bottom: 'dockMoveBottom', center: 'dockMoveCenter',
} as const;

export default function DockEngine(props: DockEngineProps) {
  const { panels, drawing, display, layout, addressLayout, layoutScope, visible, maximizedPanelId, minPanelSize, containerRef, instanceId,
    mergeChartHead, rows, floating, interactive, pointerMove, canDropAt, onEdit, renderTab, renderGroupActions, renderGroupTabsEnd, tabA11y,
    separatorLabel, reveal, outside } = props;
  const m = useMessages(DOCK_MESSAGES);
  const shared = useMessages(COMPONENTS_MESSAGES);
  const surface = useRef<HTMLDivElement>(null);
  const parking = useRef<HTMLDivElement>(null);
  const parentVisible = useContext(WorkspacePanelVisibleContext);
  const size = useRef<{ width: number; height: number } | null>(null);
  const wasMaximized = useRef<string | null>(maximizedPanelId);
  const shownReveal = useRef<DockEngineProps['reveal']>(null);
  const gestureBars = useRef<ReturnType<typeof dockScrollbarSize> | undefined>(undefined);
  const slots = useRef(new Map<string, HTMLElement>());
  const committedSources = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const [focusedGroup, setFocusedGroup] = useState<string>();
  useLayoutEffect(() => {
    wasMaximized.current = null;
    const root = containerRef.current;
    if (!root) return;
    for (const line of ownedDockElements(root, SCROLL_LINE)) {
      line.scrollLeft = 0;
      line.scrollTop = 0;
    }
  }, [containerRef, layoutScope, props.scrollScope]);
  useEffect(() => {
    const element = surface.current;
    if (focusedGroup === undefined || !element) return;
    // A disabled control drops focus to the body without leaving the group; clear once focus lands outside.
    const onFocusIn = (event: FocusEvent) => {
      if (!ownsDockFocus(event.target, containerRef.current)) setFocusedGroup(undefined);
    };
    element.ownerDocument.addEventListener('focusin', onFocusIn, true);
    return () => { element.ownerDocument.removeEventListener('focusin', onFocusIn, true); };
  }, [focusedGroup, containerRef]);
  const beforeGroupRemove = useDockGroupFocus(containerRef);
  const panelMap = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  const geometry = useMemo(() => dockGeometry(drawing, panelMap, minPanelSize), [drawing, panelMap, minPanelSize]);
  const { groups, roots, separators } = useMemo(() => drawDock(drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels ?? [], floating?.peekId, geometry, floating?.peekEdge),
    [drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels, floating?.peekId, floating?.peekEdge, geometry]);
  const owners = useMemo(() => new Map(groups.flatMap(entry => entry.group.panels.map(id => [id, entry] as const))), [groups]);
  // Group keys include their paths and panel membership. Pixel geometry and splitter weights do not change ownership.
  const structure = useMemo(() => [maximizedPanelId, floating?.peekId, ...groups.map(entry => entry.key)]
    .map(key => `${key?.length ?? 0}:${key ?? ''}`).join(''), [groups, maximizedPanelId, floating?.peekId]);
  useOutsidePlaces({ outside, slots, groups, visible });
  const title = (id: string) => panelMap.get(id)?.title ?? id;
  const source = (id: string) => panelMap.get(id)?.analysisSelectionSourceId ?? id;
  const movable = interactive && maximizedPanelId === null;
  const total = rows?.heights.reduce((sum, height) => sum + height, 0);
  const height = total === undefined ? undefined : maximizedPanelId && rows?.maximizedHeight !== undefined
    ? rows.maximizedHeight : total + Math.max(0, (rows?.heights.length ?? 0) - 1) * DOCK_GAP;

  // States each committed drawing that differs from the last one, for a page that opted in (`observation.ts`).
  // Limit: a dock that mounts hidden states its first drawing while it is hidden.
  const stated = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!observing()) return;
    const drawn = { height, ...drawnLayout(groups, roots) };
    const text = JSON.stringify(drawn);
    if (text === stated.current) return;
    const first = stated.current === undefined;
    stated.current = text;
    observe('dock-layout', { dock: instanceId, first, ...drawn });
  }, [instanceId, height, groups, roots]);

  const editRef = useRef(onEdit);
  useLayoutEffect(() => { editRef.current = onEdit; }, [onEdit]);
  const edit = useCallback((value: DockEdit) => { editRef.current(value); }, []);
  const register = useCallback((key: string, slot: HTMLElement | null) => {
    if (slot) slots.current.set(key, slot);
    else slots.current.delete(key);
  }, []);

  // A tab press can select its source without changing the layout it drags.
  // Resizes also track selection because they freeze the currently visible bodies.
  const { nativeGeneration, sashGeneration } = useMemo(() => {
    const selected: unknown[] = [];
    const nativeGeneration = JSON.stringify(
      [drawing, minPanelSize, panels.map(({ id, minWidth, minHeight }) => [id, minWidth, minHeight]), floating?.panels],
      (key, value: unknown) => {
        if (key !== 'active') return value;
        selected.push(value);
        return undefined;
      },
    );
    return { nativeGeneration, sashGeneration: nativeGeneration + JSON.stringify(selected) };
  }, [drawing, minPanelSize, panels, floating?.panels]);
  const rowGeneration = useMemo(
    () => (rows ? JSON.stringify([topLevelRows(layout).map(panelOrder), rows.heights, rows.minimums]) : ''),
    [layout, rows],
  );
  // A peek has no float drag or resize handles; closing it on an outside press must not cancel a floating drag that press started.
  const peekId = floating?.peekId;
  const draggableFloats = useMemo(
    () => (floating?.panels ?? []).filter(panel => panel.panelId !== peekId),
    [floating?.panels, peekId],
  );
  const floatGeneration = useMemo(
    () => JSON.stringify([
      drawing,
      minPanelSize,
      panels.filter(({ id }) => id !== peekId).map(({ id, minWidth, minHeight }) => [id, minWidth, minHeight]),
      draggableFloats,
    ]),
    [drawing, minPanelSize, panels, peekId, draggableFloats],
  );
  useDockFloat(surface, props.readOnly || !draggableFloats.length, layoutScope, props.gestureScope, floatGeneration, panelMap, minPanelSize, edit);
  const commitDrop = (drop: MoveEdit) => {
    flushSync(() => edit(drop));
    const [panelId] = drop.panels;
    const root = containerRef.current;
    if (panelId && root) {
      const tab = dockTabById(root, panelId);
      if (tab) revealDockGroup(tab);
    }
  };
  const native = useNativeDockDrag({ ...props, surface, onDrop: commitDrop, interactive: movable, generation: nativeGeneration });

  const { pressSash, pressRow } = useDockSash({
    root: containerRef, surface, committedSources, size, geometry, addressLayout, rows,
    scope: layoutScope, gestureScope: props.gestureScope, generation: sashGeneration, rowGeneration,
    enabled: movable, visible, onEdit: edit,
  });

  const gridGeneration = useMemo(() => ({ scope: pointerMove?.scope, layoutScope, gestureScope: props.gestureScope }),
    [pointerMove?.scope, layoutScope, props.gestureScope]);
  const generation = useMemo(() => ({ gridGeneration, display, stored: pointerMove?.stored }), [gridGeneration, display, pointerMove?.stored]);
  const settlingPress = useRef<string | undefined>(undefined);
  const label = (position: DockDrop['position'], id: string) => m('dockMoveLanding', { title: title(id), direction: m(directions[position]) });
  const { press, status } = useDockMove({
    root: containerRef, generation, gridGeneration, settleGeneration: gridGeneration,
    selectingDuringSettle: () => settlingPress.current !== undefined,
    project: pointerMove && (drop => {
      const next = pointerMove.project(drop);
      if (!next) return null;
      const element = surface.current;
      const root = containerRef.current;
      if (!root || !element) return null;
      const box = size.current ?? element.getBoundingClientRect();
      const lineScroll = new Map<string, DockScrollPosition>();
      const lines = ownedDockElements(root, SCROLL_LINE);
      for (const line of lines) {
        const key = line.dataset.dockSplit;
        if (key) lineScroll.set(key, { left: line.scrollLeft, top: line.scrollTop });
      }
      return measureDock(dockGeometry(next, panelMap, minPanelSize), box, {
        ...(gestureBars.current ??= dockScrollbarSize(element)),
        lineScroll,
      }).groups;
    }),
    title, label, captionText: pointerMove ? DOCK_MOVE_POSITIONS.map(side => label(side, '')).join(' ') : undefined,
    judge: canDropAt, onDrop: commitDrop,
  });
  const pressPointerMove = pointerMove?.press;
  useLayoutEffect(() => {
    if (!pressPointerMove) return;
    pressPointerMove.current = (event, beforeMeasure) => press(event, nativeEvent => {
      gestureBars.current = undefined;
      const root = containerRef.current;
      if (root?.dataset.dockGesturing === 'settling') settlingPress.current = movableDockTab(nativeEvent.target, root)?.dataset.tabPanelId;
      try { beforeMeasure?.(nativeEvent); }
      finally { settlingPress.current = undefined; }
    });
    return () => { pressPointerMove.current = null; };
  }, [pressPointerMove, press, containerRef]);
  const renderGroup = (entry: (typeof groups)[number]) => <DockGroup key={entry.key} entry={entry} title={title} source={source} a11y={tabA11y}
        focused={focusedGroup === entry.key} movable={movable} floatMovable={!props.readOnly} pointerMove={pointerMove !== undefined}
        peek={entry.float?.panelId === floating?.peekId && entry.float !== undefined} bottomInset={rows?.bottomInset} bottomPeekMaxHeight={rows?.bottomPeekMaxHeight}
        chartPanel={mergeChartHead && entry.group.panels.length === 1 && visible.has(entry.group.active) ? entry.group.active : undefined}
        activate={props.onTabSelect}
        register={register} beforeRemove={beforeGroupRemove} startDrag={native.startDrag} startPointer={native.startPointer} instanceId={instanceId} contentId={outside?.elementId}
        renderTab={renderTab} renderGroupActions={renderGroupActions} renderGroupTabsEnd={renderGroupTabsEnd} />;
  const renderTree = (handles: ReadonlyMap<string, ReactNode>, scrollingKeys: ReadonlySet<string>) => {
    const renderNode = (entry: DrawnNode): ReactNode => {
      if ('group' in entry) return renderGroup(entry);
      const scrolls = scrollingKeys.has(entry.key);
      return <div key={entry.key} data-dock-split={entry.key}
        data-dock-expanded={maximizedPanelId === null ? undefined : ''}
        data-dock-scrolls={scrolls ? '' : undefined}
        data-dock-final-scroll-row={rows && scrolls && entry === roots.at(-1) ? '' : undefined}
        className={scrolls ? 'scrollbar-panel' : undefined}
        style={{
          '--dock-group-left': entry.box.left, '--dock-group-top': entry.box.top,
          '--dock-group-width': entry.box.width, '--dock-group-height': entry.box.height,
          // eslint-disable-next-line shadcn/no-inline-styles -- the split owns these generated CSS custom properties.
          ...entry.lengths,
        } as CSSProperties}>
        {entry.separators.map(({ path, index }) => handles.get(separatorKey(path, index)))}
        {entry.children.map(renderNode)}
      </div>;
    };
    return roots.map(renderNode);
  };
  const afterDraw = (width?: number) => {
    const root = containerRef.current ?? surface.current?.closest<HTMLElement>('[data-dock-layout]');
    if (!root) return;
    if (maximizedPanelId !== null) {
      wasMaximized.current = maximizedPanelId;
      shownReveal.current = reveal;
      return;
    }
    const previous = wasMaximized.current;
    const requested = reveal != null && (reveal.seq !== shownReveal.current?.seq || reveal.panelId !== shownReveal.current.panelId);
    if (!requested && !previous) {
      shownReveal.current = reveal;
      return;
    }
    if (!width || width <= 0) return;
    const liveWidth = (rows && surface.current ? surface.current : root).clientWidth;
    if (liveWidth > 0 && Math.abs(liveWidth - width) > 1) return;
    wasMaximized.current = null;
    shownReveal.current = reveal;
    const targetId = requested ? reveal.panelId : previous;
    const tab = targetId && dockTabById(root, targetId);
    if (tab) revealDockGroup(tab);
  };
  return <DockSurface root={containerRef} surface={surface}><DockChartHeadProvider>
    <div ref={surface} data-panel-workspace-renderer data-dock-rows={rows ? '' : undefined}
      className={`${DOCK_SURFACE_CLASS} ${rows ? 'h-(--dock-rows-box)' : 'h-full'} w-full`}
      style={{ '--dock-rows-height': total === undefined ? undefined : `${total}px`, '--dock-rows-box': height === undefined ? undefined : `${height}px` } as CSSProperties}
      {...native.events}
      onFocus={event => {
        if (!ownsDockFocus(event.target, containerRef.current)) return;
        setFocusedGroup(event.target.closest<HTMLElement>('[data-dock-group]')?.dataset.dockGroup);
      }}
      onKeyUp={event => {
        if (event.key !== 'Tab' || !ownsDockFocus(event.target, containerRef.current)) return;
        if (event.target instanceof HTMLElement) revealDockGroup(event.target);
      }}
      onBlur={event => {
        if (ownsDockFocus(event.relatedTarget, containerRef.current)) return;
        // Disabling the focused control fires focusout with no target after the commit; keep the group active.
        if (event.relatedTarget === null && event.target instanceof Element && event.target.matches(':disabled')) return;
        setFocusedGroup(undefined);
      }}>
      {!outside && <div ref={parking} data-dock-parking aria-hidden="true" />}
      <MeasuredSeparators surface={surface} size={size} committedSources={committedSources} props={props} onEdit={edit} onSash={pressSash} onRow={pressRow} enabled={movable} maximizedPanelId={maximizedPanelId} separators={separators} geometry={geometry} render={renderTree} afterDraw={afterDraw} />
      {!!floating?.panels.length && <div data-dock-floats>{groups.filter(entry => entry.float).map(renderGroup)}</div>}
      {!outside && panels.map(panel => {
        const owner = owners.get(panel.id);
        if (owner === undefined) return null;
        const shown = visible.has(panel.id);
        return <RetainedPanel key={panel.id} structure={structure} visible={parentVisible && shown} parking={parking} slot={() => slots.current.get(owner.key)}>
          <PanelHost id={panel.id} panel={panel} instanceId={instanceId} visible={shown} mergeChartHead={mergeChartHead}
            geometry={owner.key + (maximizedPanelId === panel.id ? '/maximized' : '')}
            fitPeek={floating?.peekId === panel.id} peekHeightFloor={floating?.peekHeightFloor} onEdit={edit} />
        </RetainedPanel>;
      })}
      <div ref={native.preview} data-dock-native-target hidden />
    </div>
    {movable && native.tabDrag && rows?.dropBelowLabel && <div ref={native.strip} data-dock-drop-below style={rows.bottomInset ? { '--dock-drop-bottom': `${rows.bottomInset}px` } as CSSProperties : undefined}
      className={cn('sticky', rows.bottomInset ? 'bottom-(--dock-drop-bottom)' : 'bottom-0', 'z-20 -mt-[72px] flex h-[72px] items-center justify-center rounded-lg border-2 border-dashed border-border-strong bg-surface-card text-sm text-text-muted')}>{rows.dropBelowLabel}</div>}
    {pointerMove && <p role="status" className="sr-only">{status?.kind === 'retry' ? shared('workspaceDropTargetChanged') : ''}</p>}
  </DockChartHeadProvider></DockSurface>;
}

/** The visual groups use CSS lengths. The observer supplies pixel values for
 * separator limits and gesture projection without re-rendering those groups. */
function MeasuredSeparators({ surface, size, committedSources, props, onEdit, onSash, onRow, enabled, maximizedPanelId, separators, geometry, render, afterDraw }: {
  surface: RefObject<HTMLElement | null>;
  size: RefObject<{ width: number; height: number } | null>;
  committedSources: RefObject<Map<HTMLElement, SeparatorDescriptor>>;
  props: DockEngineProps;
  onEdit: DockEngineProps['onEdit'];
  onSash: ReturnType<typeof useDockSash>['pressSash'];
  onRow: ReturnType<typeof useDockSash>['pressRow'];
  enabled: boolean;
  maximizedPanelId: string | null;
  separators: readonly DrawnSeparator[];
  geometry: ReturnType<typeof dockGeometry>;
  render: (separators: ReadonlyMap<string, ReactNode>, scrollingKeys: ReadonlySet<string>) => ReactNode;
  afterDraw: (width?: number) => void;
}) {
  const { layout, addressLayout, panels, minPanelSize, instanceId, separatorLabel, rows, containerRef } = props;
  // Content that stands outside the layout would neither move with a line nor be cut by it.
  const scrolls = props.outside === undefined;
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const published = useRef<{ width: number; height: number } | undefined>(undefined);
  const [scrollbars, setScrollbars] = useState<{ scrollbarWidth: number; scrollbarHeight: number }>();
  const latest = useRef({ geometry, enabled, maximizedPanelId, afterDraw, scrolls });
  useLayoutEffect(() => { latest.current = { geometry, enabled, maximizedPanelId, afterDraw, scrolls }; });
  const publish = useCallback(() => {
    const next = size.current;
    const root = surface.current?.closest<HTMLElement>('[data-dock-layout]');
    if (!next || root?.hasAttribute('data-dock-resizing')) return;
    const before = published.current;
    if (before?.width === next.width && before.height === next.height) return;
    const { geometry, enabled, maximizedPanelId, afterDraw, scrolls } = latest.current;
    if (!enabled && (maximizedPanelId !== null || !measureDock(geometry, next, { scrolls }).splits.some(split => split.scrolls))
      && (!before || maximizedPanelId !== null || !measureDock(geometry, before, { scrolls }).splits.some(split => split.scrolls))) {
      afterDraw(next.width);
      return;
    }
    published.current = next;
    setDimensions(next);
  }, [surface, size]);
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const root = element.closest<HTMLElement>('[data-dock-layout]');
    const observer = new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (!entry) return;
      const { width, height } = entry.contentRect;
      size.current = { width, height };
      publish();
    });
    observer.observe(rows ? element : containerRef.current ?? element);
    root?.addEventListener(RESIZE_END, publish);
    return () => {
      observer.disconnect();
      root?.removeEventListener(RESIZE_END, publish);
    };
  }, [surface, size, containerRef, rows, publish]);
  useLayoutEffect(() => { publish(); }, [enabled, geometry, maximizedPanelId, publish]);
  const measuredSplits = useMemo(
    () => dimensions ? measureDock(geometry, dimensions, { ...scrollbars, scrolls }).splits : [],
    [dimensions, geometry, scrollbars, scrolls],
  );
  const scrollingKeys = useMemo(
    () => maximizedPanelId === null
      ? new Set(measuredSplits.filter(split => split.scrolls).map(split => split.key))
      : new Set<string>(),
    [measuredSplits, maximizedPanelId],
  );
  useLayoutEffect(() => {
    const element = surface.current;
    if (scrollingKeys.size === 0 || !element) return;
    const bars = dockScrollbarSize(element);
    if (scrollbars?.scrollbarHeight !== bars.scrollbarHeight || scrollbars.scrollbarWidth !== bars.scrollbarWidth) setScrollbars(bars);
  }, [surface, scrollingKeys, scrollbars]);
  useLayoutEffect(() => { afterDraw(dimensions?.width ?? (!enabled ? size.current?.width : undefined)); });
  const splits = enabled ? measuredSplits : [];
  const minimums = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  return <DockSeparators layout={layout} addressLayout={addressLayout} splits={splits} minPanelSize={minPanelSize}
    panelMinimums={minimums} contentId={id => props.outside?.elementId(id) ?? `${instanceId}-panel-${id}`} label={separatorLabel} onEdit={onEdit} readPx={Math.round} rows={rows}
    onSash={onSash} onRow={onRow} separators={separators} render={handles => render(handles, scrollingKeys)} enabled={enabled} committedSources={committedSources} />;
}
