import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { observe, observing } from '../observation';
import { revealDockGroup } from '../visibleArea';
import { hasPressedPointer, trackPointerPress } from '../workspace/pointerOwner';
import { isRecoveryFocus, programmaticFocus } from './programmaticFocus';
import { DockChartHeadProvider } from './DockChartHead';
import { DockGroup } from './DockGroup';
import { DockSeparators } from './DockSeparators';
import { DockSurface } from './DockSurface';
import { PanelHost } from './PanelHost';
import { RetainedPanel } from './RetainedPanel';
import { DOCK_SURFACE_CLASS } from './dockPresentation';
import { dockTabById, DOCK_MOVE_POSITIONS, movableDockTab, ownedDockElements, type MoveEdit } from './dockMoveGeometry';
import { focusRevealing } from './focusTab';
import { topLevelRows } from './displayModel';
import { panelOrder } from './percent';
import type { DockDrop, DockEdit, DockLayoutProps, DockRows, DockFloating } from './dockTypes';
import type { Layout } from './engine/tree';
import { DOCK_GAP, dockGeometry, drawDock, drawnLayout, measureDock, sameLiveDockLine, separatorKey, type DrawnNode, type DrawnSeparator, type DockScrollPosition } from './layoutGeometry';
import type { DockNode } from './schema';
import { useDockFloat } from './useDockFloat';
import { useDockGroupFocus } from './useDockGroupFocus';
import { useDockMove, type DockMovePress } from './useDockMove';
import { RESIZE_END } from './panelGeometry';
import type { SeparatorDescriptor } from './dockSashGesture';
import { useDockSash } from './useDockSash';
import { useNativeDockDrag } from './useNativeDockDrag';
import './dock.css';

export type DockEngineProps = Pick<DockLayoutProps, 'panels' | 'layout' | 'renderTab' | 'renderGroupActions' | 'renderGroupTabsEnd' | 'tabA11y' | 'separatorLabel' | 'canDropAt'> & {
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
function dockScrollbarSize(surface: HTMLElement, line?: HTMLElement) {
  const read = (box: HTMLElement) => ({ scrollbarWidth: box.offsetWidth - box.clientWidth, scrollbarHeight: box.offsetHeight - box.clientHeight });
  if (line) return read(line);
  const probe = surface.ownerDocument.createElement('div');
  probe.className = 'scrollbar-panel';
  probe.setAttribute('data-dock-scrollbar-probe', '');
  surface.append(probe);
  const size = read(probe);
  probe.remove();
  return size;
}

const directions = {
  left: 'dockMoveLeft', right: 'dockMoveRight', top: 'dockMoveTop', bottom: 'dockMoveBottom', center: 'dockMoveCenter',
} as const;

export default function DockEngine(props: DockEngineProps) {
  const { panels, drawing, display, layout, addressLayout, layoutScope, visible, maximizedPanelId, minPanelSize, containerRef, instanceId,
    mergeChartHead, rows, floating, interactive, pointerMove, canDropAt, onEdit, renderTab, renderGroupActions, renderGroupTabsEnd, tabA11y,
    separatorLabel, reveal } = props;
  const m = useMessages(COMPONENTS_MESSAGES);
  const surface = useRef<HTMLDivElement>(null);
  const size = useRef<{ width: number; height: number } | null>(null);
  const onDimensionsRef = useRef<((next: { width: number; height: number }) => void) | null>(null);
  const liveLines = useRef(new Map<string, DockScrollPosition>());
  const savedLines = useRef<Map<string, DockScrollPosition> | undefined>(undefined);
  const pendingScroll = useRef<{ panelId: string } | Map<string, DockScrollPosition> | undefined>(undefined);
  const wasMaximized = useRef<string | null>(maximizedPanelId);
  const shownReveal = useRef<DockEngineProps['reveal']>(null);
  const scrollOwner = useMemo(() => ({ layoutScope, scrollScope: props.scrollScope }), [layoutScope, props.scrollScope]);
  const drawnOwner = useRef(scrollOwner);
  const measurement = useRef<{ target: HTMLElement; width: number } | undefined>(undefined);
  const gestureBars = useRef<ReturnType<typeof dockScrollbarSize> | undefined>(undefined);
  const slots = useRef(new Map<string, HTMLElement>());
  const committedSources = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const [focusedGroup, setFocusedGroup] = useState<string>();
  const applyPendingScroll = useCallback(() => {
    const pending = pendingScroll.current;
    const root = containerRef.current;
    const measured = measurement.current;
    if (!pending || !root || !measured || wasMaximized.current !== null || root.dataset.dockNarrow === 'true' || hasPressedPointer(root)) return;
    // A resize can commit the wide/restored tree before the observer reports its new width.
    const width = measured.target.clientWidth;
    if (width > 0 && Math.abs(width - measured.width) > 1) return;
    pendingScroll.current = undefined;
    if ('panelId' in pending) {
      const tab = dockTabById(root, pending.panelId);
      if (tab) revealDockGroup(tab);
      return;
    }
    for (const line of ownedDockElements(root, SCROLL_LINE)) {
      const identity = line.dataset.dockLine;
      if (identity === undefined) continue;
      const position = pending.get(identity);
      if (!position) continue;
      line.scrollLeft = position.left;
      line.scrollTop = position.top;
      liveLines.current.set(identity, { left: line.scrollLeft, top: line.scrollTop });
    }
  }, [containerRef]);
  useLayoutEffect(() => {
    const root = containerRef.current ?? surface.current?.closest<HTMLElement>('[data-dock-layout]');
    return root ? trackPointerPress(root, () => { pendingScroll.current = undefined; }, applyPendingScroll) : undefined;
  }, [containerRef, scrollOwner, props.gestureScope, applyPendingScroll]);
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
  const { groups, roots, separators } = useMemo(() => drawDock(drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels ?? [], floating?.peekId, geometry),
    [drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels, floating?.peekId, geometry]);
  const owners = useMemo(() => new Map(groups.flatMap(entry => entry.group.panels.map(id => [id, entry] as const))), [groups]);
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
  useDockFloat(surface, props.readOnly || !floating?.panels.length, layoutScope, props.gestureScope, sashGeneration, panelMap, minPanelSize, edit);
  const committed = useRef({ scrollOwner, nativeGeneration });
  useLayoutEffect(() => { committed.current = { scrollOwner, nativeGeneration }; }, [scrollOwner, nativeGeneration]);
  const commitDrop = (drop: MoveEdit) => {
    const before = committed.current;
    flushSync(() => edit(drop));
    const after = committed.current;
    const [panelId] = drop.panels;
    if (panelId === undefined || before.scrollOwner !== after.scrollOwner
      || before.nativeGeneration === after.nativeGeneration) return;
    pendingScroll.current = { panelId };
    applyPendingScroll();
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
        const key = line.dataset.dockLine;
        if (key) lineScroll.set(key, { left: line.scrollLeft, top: line.scrollTop });
      }
      return measureDock(dockGeometry(next, panelMap, minPanelSize), box, {
        ...(gestureBars.current ??= dockScrollbarSize(element, lines[0])),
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
        peek={entry.float?.panelId === floating?.peekId && entry.float !== undefined}
        chartPanel={mergeChartHead && entry.group.panels.length === 1 && visible.has(entry.group.active) ? entry.group.active : undefined}
        activate={props.onTabSelect}
        register={register} beforeRemove={beforeGroupRemove} startDrag={native.startDrag} startPointer={native.startPointer} instanceId={instanceId}
        renderTab={renderTab} renderGroupActions={renderGroupActions} renderGroupTabsEnd={renderGroupTabsEnd} />;
  const renderTree = (handles: ReadonlyMap<string, ReactNode>, scrollingKeys: ReadonlySet<string>) => {
    const renderNode = (entry: DrawnNode): ReactNode => {
      if ('group' in entry) return renderGroup(entry);
      const scrolls = scrollingKeys.has(entry.key);
      return <div key={entry.key} data-dock-split={entry.key}
        data-dock-line={entry.line}
        data-dock-expanded={maximizedPanelId === null ? undefined : ''}
        data-dock-scrolls={scrolls ? '' : undefined}
        className={scrolls ? 'scrollbar-panel' : undefined}
        onScroll={scrolls ? event => {
          if (entry.line && event.target === event.currentTarget) {
            const { scrollLeft: left, scrollTop: top } = event.currentTarget;
            const before = liveLines.current.get(entry.line);
            if (before?.left !== left || before.top !== top) pendingScroll.current = undefined;
            liveLines.current.set(entry.line, { left, top });
          }
        } : undefined}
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
    const scopeChanged = drawnOwner.current !== scrollOwner;
    drawnOwner.current = scrollOwner;
    if (scopeChanged) {
      pendingScroll.current = undefined;
      savedLines.current = undefined;
    }
    const previous = wasMaximized.current;
    wasMaximized.current = maximizedPanelId;
    if (reveal && (reveal.seq !== shownReveal.current?.seq || reveal.panelId !== shownReveal.current.panelId)) {
      pendingScroll.current = { panelId: reveal.panelId };
    }
    shownReveal.current = reveal;
    if (pendingScroll.current && 'panelId' in pendingScroll.current && !owners.has(pendingScroll.current.panelId)) {
      pendingScroll.current = undefined;
    }
    if (!scopeChanged && previous === null && maximizedPanelId !== null) savedLines.current = liveLines.current;
    const restored = previous !== null && maximizedPanelId === null;
    const requested = pendingScroll.current !== undefined && 'panelId' in pendingScroll.current;
    if (restored) {
      pendingScroll.current ??= savedLines.current;
      savedLines.current = undefined;
    }
    const oldLines = [...liveLines.current.keys()];
    liveLines.current = new Map();
    for (const line of ownedDockElements(root, SCROLL_LINE)) {
      const identity = line.dataset.dockLine;
      if (identity === undefined) continue;
      if (scopeChanged || (oldLines.length > 0 && !oldLines.some(old => sameLiveDockLine(old, identity)))) {
        line.scrollLeft = 0;
        line.scrollTop = 0;
      }
      liveLines.current.set(identity, { left: line.scrollLeft, top: line.scrollTop });
    }
    measurement.current = width && width > 0 ? { target: rows && surface.current ? surface.current : root, width } : undefined;
    applyPendingScroll();
    if (!restored || requested) return;
    const { activeElement, body } = root.ownerDocument;
    if (activeElement === body || activeElement === null || ownsDockFocus(activeElement, root)) {
      const tab = dockTabById(root, previous);
      if (tab) programmaticFocus(() => { focusRevealing(tab, root, rows !== undefined); }, 'recovery');
    }
  };
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    const root = element.closest<HTMLElement>('[data-dock-layout]');
    // A held separator keeps its surface's size and its own range. The new box gives the range when the hold ends.
    const publish = () => {
      const next = size.current;
      if (!next || root?.hasAttribute('data-dock-resizing')) return;
      onDimensionsRef.current?.(next);
    };
    const observer = new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (!entry) return;
      const { width, height } = entry.contentRect;
      size.current = { width, height };
      publish();
    });
    observer.observe(rows ? element : root ?? element);
    root?.addEventListener(RESIZE_END, publish);
    return () => {
      observer.disconnect();
      root?.removeEventListener(RESIZE_END, publish);
    };
  }, [rows]);
  return <DockSurface root={containerRef} surface={surface}><DockChartHeadProvider>
    <div ref={surface} data-panel-workspace-renderer data-dock-rows={rows ? '' : undefined}
      className={`${DOCK_SURFACE_CLASS} ${rows ? 'h-(--dock-rows-box)' : 'h-full'} w-full`}
      style={{ '--dock-rows-height': total === undefined ? undefined : `${total}px`, '--dock-rows-box': height === undefined ? undefined : `${height}px` } as CSSProperties}
      {...native.events}
      onFocus={event => {
        if (!ownsDockFocus(event.target, containerRef.current)) return;
        const group = event.target.closest<HTMLElement>('[data-dock-group]');
        setFocusedGroup(group?.dataset.dockGroup);
        // The reveal itself guards active presses, including text fields matching :focus-visible.
        if (group && event.target.matches(':focus-visible')) {
          revealDockGroup(group, { recovery: isRecoveryFocus() });
        }
      }}
      onBlur={event => {
        if (ownsDockFocus(event.relatedTarget, containerRef.current)) return;
        // Disabling the focused control fires focusout with no target after the commit; keep the group active.
        if (event.relatedTarget === null && event.target instanceof Element && event.target.matches(':disabled')) return;
        setFocusedGroup(undefined);
      }}>
      <MeasuredSeparators surface={surface} size={size} onDimensionsRef={onDimensionsRef} committedSources={committedSources} props={props} onEdit={edit} onSash={pressSash} onRow={pressRow} enabled={movable} maximizedPanelId={maximizedPanelId} separators={separators} geometry={geometry} render={renderTree} afterDraw={afterDraw} />
      {!!floating?.panels.length && <div data-dock-floats>{groups.filter(entry => entry.float).map(renderGroup)}</div>}
      {panels.map(panel => {
        const owner = owners.get(panel.id);
        if (owner === undefined) return null;
        return <RetainedPanel key={panel.id} slot={() => slots.current.get(owner.key)}>
          <PanelHost id={panel.id} panel={panel} instanceId={instanceId} visible={visible.has(panel.id)} mergeChartHead={mergeChartHead}
            geometry={owner.key + (maximizedPanelId === panel.id ? '/maximized' : '')}
            fitPeek={floating?.peekId === panel.id} peekHeightFloor={floating?.peekHeightFloor} onEdit={edit} />
        </RetainedPanel>;
      })}
      <div ref={native.preview} data-dock-native-target hidden />
    </div>
    {movable && native.tabDrag && rows?.dropBelowLabel && <div ref={native.strip} data-dock-drop-below className="sticky bottom-0 z-20 -mt-[72px] flex h-[72px] items-center justify-center rounded-lg border-2 border-dashed border-border-strong bg-surface-card text-sm text-text-muted">{rows.dropBelowLabel}</div>}
    {pointerMove && <p role="status" className="sr-only">{status?.kind === 'retry' ? m('workspaceDropTargetChanged') : ''}</p>}
  </DockChartHeadProvider></DockSurface>;
}

/** The visual groups use CSS lengths. The observer supplies pixel values for
 * separator limits and gesture projection without re-rendering those groups. */
function MeasuredSeparators({ surface, size, onDimensionsRef, committedSources, props, onEdit, onSash, onRow, enabled, maximizedPanelId, separators, geometry, render, afterDraw }: {
  surface: RefObject<HTMLElement | null>;
  size: RefObject<{ width: number; height: number } | null>;
  onDimensionsRef: RefObject<((next: { width: number; height: number }) => void) | null>;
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
  const { layout, addressLayout, panels, minPanelSize, instanceId, separatorLabel, rows } = props;
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const published = useRef<{ width: number; height: number } | undefined>(undefined);
  const [scrollbars, setScrollbars] = useState<{ scrollbarWidth: number; scrollbarHeight: number }>();
  useLayoutEffect(() => {
    const update = (next: { width: number; height: number }) => {
      const before = published.current;
      if (before?.width === next.width && before.height === next.height) return;
      // With separators off, only a box used to draw a scrolling line needs a render.
      if (!enabled && (maximizedPanelId !== null || !measureDock(geometry, next).splits.some(split => split.scrolls))
        && (!before || maximizedPanelId !== null || !measureDock(geometry, before).splits.some(split => split.scrolls))) {
        afterDraw(next.width);
        return;
      }
      published.current = next;
      setDimensions(next);
    };
    onDimensionsRef.current = update;
    if (size.current) update(size.current);
    return () => {
      if (onDimensionsRef.current === update) onDimensionsRef.current = null;
    };
  }, [geometry, enabled, maximizedPanelId, onDimensionsRef, size, afterDraw]);
  const measuredSplits = useMemo(
    () => dimensions ? measureDock(geometry, dimensions, scrollbars).splits : [],
    [dimensions, geometry, scrollbars],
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
    const root = element.closest<HTMLElement>('[data-dock-layout]');
    const bars = dockScrollbarSize(element, root ? ownedDockElements(root, SCROLL_LINE)[0] : undefined);
    if (scrollbars?.scrollbarHeight !== bars.scrollbarHeight || scrollbars.scrollbarWidth !== bars.scrollbarWidth) setScrollbars(bars);
  }, [surface, scrollingKeys, scrollbars, afterDraw]);
  useLayoutEffect(() => { afterDraw(dimensions?.width ?? (!enabled ? size.current?.width : undefined)); });
  const splits = enabled ? measuredSplits : [];
  const minimums = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  return <DockSeparators layout={layout} addressLayout={addressLayout} splits={splits} minPanelSize={minPanelSize}
    panelMinimums={minimums} instanceId={instanceId} label={separatorLabel} onEdit={onEdit} readPx={Math.round} rows={rows}
    onSash={onSash} onRow={onRow} separators={separators} render={handles => render(handles, scrollingKeys)} enabled={enabled} committedSources={committedSources} />;
}
