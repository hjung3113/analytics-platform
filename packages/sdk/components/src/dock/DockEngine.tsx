import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { observe, observing } from '../observation';
import { revealDockGroup } from '../visibleArea';
import { hasPressedPointer, trackPointerPress } from '../workspace/pointerOwner';
import { isRecoveryFocus } from './programmaticFocus';
import { DockChartHeadProvider } from './DockChartHead';
import { DockGroup } from './DockGroup';
import { DockSeparators } from './DockSeparators';
import { DockSurface } from './DockSurface';
import { PanelHost } from './PanelHost';
import { RetainedPanel } from './RetainedPanel';
import { DOCK_SURFACE_CLASS } from './dockPresentation';
import { DOCK_MOVE_POSITIONS, movableDockTab, type MoveEdit } from './dockMoveGeometry';
import { topLevelRows } from './displayModel';
import { panelOrder } from './percent';
import type { DockDrop, DockEdit, DockLayoutProps, DockRows, DockFloating } from './dockTypes';
import type { Layout } from './engine/tree';
import { DOCK_GAP, dockGeometry, drawDock, drawnLayout, measureDock, separatorKey, type DrawnNode, type DrawnSeparator } from './layoutGeometry';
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
  gestureScope?: object;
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
const directions = {
  left: 'dockMoveLeft', right: 'dockMoveRight', top: 'dockMoveTop', bottom: 'dockMoveBottom', center: 'dockMoveCenter',
} as const;

export default function DockEngine(props: DockEngineProps) {
  const { panels, drawing, display, layout, addressLayout, layoutScope, visible, maximizedPanelId, minPanelSize, containerRef, instanceId,
    mergeChartHead, rows, floating, interactive, pointerMove, canDropAt, onEdit, renderTab, renderGroupActions, renderGroupTabsEnd, tabA11y,
    separatorLabel } = props;
  const m = useMessages(COMPONENTS_MESSAGES);
  const surface = useRef<HTMLDivElement>(null);
  const size = useRef<{ width: number; height: number } | null>(null);
  const scrollbarHeightRef = useRef(0);
  const onDimensionsRef = useRef<((next: { width: number; height: number }) => void) | null>(null);
  const liveSplitScrolls = useRef(new Map<string, number>());
  const savedSplitScrolls = useRef<Map<string, number> | null>(null);
  const wasMaximized = useRef<string | null>(maximizedPanelId);
  const slots = useRef(new Map<string, HTMLElement>());
  const committedSources = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const [focusedGroup, setFocusedGroup] = useState<string>();
  useLayoutEffect(() => {
    const root = containerRef.current ?? surface.current?.closest<HTMLElement>('[data-dock-layout]');
    return root ? trackPointerPress(root) : undefined;
  }, [containerRef]);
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
  const native = useNativeDockDrag({ ...props, surface, onEdit: edit, interactive: movable, generation: nativeGeneration });
  useLayoutEffect(() => {
    liveSplitScrolls.current.clear();
    savedSplitScrolls.current = null;
  }, [layoutScope, props.gestureScope]);

  const { pressSash, pressRow } = useDockSash({
    root: containerRef, surface, committedSources, size, scrollbarHeight: scrollbarHeightRef, geometry, addressLayout, rows,
    scope: layoutScope, gestureScope: props.gestureScope, generation: sashGeneration, rowGeneration,
    enabled: movable, visible, onEdit: edit,
  });

  const gridGeneration = useMemo(() => ({ scope: pointerMove?.scope, layoutScope }),
    [pointerMove?.scope, layoutScope]);
  const generation = useMemo(() => ({ gridGeneration, display, stored: pointerMove?.stored }), [gridGeneration, display, pointerMove?.stored]);
  const settlingPress = useRef<string | undefined>(undefined);
  const label = (position: DockDrop['position'], id: string) => m('dockMoveLanding', { title: title(id), direction: m(directions[position]) });
  const { press, status } = useDockMove({
    root: containerRef, generation, gridGeneration, settleGeneration: gridGeneration,
    selectingDuringSettle: () => settlingPress.current !== undefined,
    project: pointerMove && (drop => {
      const next = pointerMove.project(drop);
      if (!next) return null;
      const box = size.current ?? surface.current?.getBoundingClientRect();
      if (!box) return null;
      const scrollLeft = new Map<string, number>();
      if (surface.current) {
        for (const el of surface.current.querySelectorAll<HTMLElement>('[data-dock-split][data-dock-scrolls]')) {
          const key = el.dataset.dockSplit;
          if (key && el.scrollLeft > 0) scrollLeft.set(key, el.scrollLeft);
        }
      }
      return measureDock(dockGeometry(next, panelMap, minPanelSize), box, {
        scrollbarHeight: scrollbarHeightRef.current,
        scrollLeft,
      }).groups;
    }),
    title, label, captionText: pointerMove ? DOCK_MOVE_POSITIONS.map(side => label(side, '')).join(' ') : undefined,
    judge: canDropAt, onDrop: edit,
  });
  const pressPointerMove = pointerMove?.press;
  useLayoutEffect(() => {
    if (!pressPointerMove) return;
    pressPointerMove.current = (event, beforeMeasure) => press(event, nativeEvent => {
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
        data-dock-expanded={maximizedPanelId === null ? undefined : ''}
        data-dock-scrolls={scrolls ? '' : undefined}
        className={scrolls ? 'scrollbar-panel' : undefined}
        onScroll={scrolls ? event => { liveSplitScrolls.current.set(entry.key, event.currentTarget.scrollLeft); } : undefined}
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
  useLayoutEffect(() => {
    const previous = wasMaximized.current;
    wasMaximized.current = maximizedPanelId;
    if (previous === null && maximizedPanelId !== null) {
      savedSplitScrolls.current = new Map(liveSplitScrolls.current);
      return;
    }
    if (previous !== null && maximizedPanelId === null) {
      const saved = savedSplitScrolls.current;
      savedSplitScrolls.current = null;
      if (saved && surface.current) {
        for (const el of surface.current.querySelectorAll<HTMLElement>('[data-dock-split][data-dock-scrolls]')) {
          const key = el.dataset.dockSplit;
          if (key === undefined) continue;
          const left = saved.get(key);
          if (left !== undefined && left > 0) {
            el.scrollLeft = left;
            liveSplitScrolls.current.set(key, el.scrollLeft);
          }
        }
      }
    }
  }, [maximizedPanelId]);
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
        // A pressed control (including text fields that match :focus-visible on pointer press) stays under the pointer;
        // only visible keyboard focus with no active pointer press reveals on focusin.
        if (group && !hasPressedPointer(containerRef.current) && event.target.matches(':focus-visible')) {
          revealDockGroup(group, { recovery: isRecoveryFocus() });
        }
      }}
      onBlur={event => {
        if (ownsDockFocus(event.relatedTarget, containerRef.current)) return;
        // Disabling the focused control fires focusout with no target after the commit; keep the group active.
        if (event.relatedTarget === null && event.target instanceof Element && event.target.matches(':disabled')) return;
        setFocusedGroup(undefined);
      }}>
      <MeasuredSeparators surface={surface} size={size} onDimensionsRef={onDimensionsRef} scrollbarHeightRef={scrollbarHeightRef} committedSources={committedSources} props={props} onEdit={edit} onSash={pressSash} onRow={pressRow} enabled={movable} maximizedPanelId={maximizedPanelId} separators={separators} geometry={geometry} render={renderTree} />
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
function MeasuredSeparators({ surface, size, onDimensionsRef, scrollbarHeightRef, committedSources, props, onEdit, onSash, onRow, enabled, maximizedPanelId, separators, geometry, render }: {
  surface: RefObject<HTMLElement | null>;
  size: RefObject<{ width: number; height: number } | null>;
  onDimensionsRef: RefObject<((next: { width: number; height: number }) => void) | null>;
  scrollbarHeightRef: RefObject<number>;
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
}) {
  const { layout, addressLayout, panels, minPanelSize, instanceId, separatorLabel, rows } = props;
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [scrollbarHeight, setScrollbarHeight] = useState(0);
  useLayoutEffect(() => {
    const update = (next: { width: number; height: number }) => {
      setDimensions(before => before?.width === next.width && before.height === next.height ? before : next);
    };
    onDimensionsRef.current = update;
    if (size.current) update(size.current);
    return () => {
      if (onDimensionsRef.current === update) onDimensionsRef.current = null;
    };
  }, [onDimensionsRef, size]);
  const measuredSplits = useMemo(
    () => dimensions ? measureDock(geometry, dimensions, { scrollbarHeight }).splits : [],
    [dimensions, geometry, scrollbarHeight],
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
    const scroller = element.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]');
    if (!scroller) return;
    const nextBar = Math.max(0, scroller.offsetHeight - scroller.clientHeight);
    scrollbarHeightRef.current = nextBar;
    setScrollbarHeight(before => before === nextBar ? before : nextBar);
  }, [scrollingKeys, dimensions, surface, scrollbarHeightRef]);
  const splits = enabled ? measuredSplits : [];
  const minimums = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  return <DockSeparators layout={layout} addressLayout={addressLayout} splits={splits} minPanelSize={minPanelSize}
    panelMinimums={minimums} instanceId={instanceId} label={separatorLabel} onEdit={onEdit} readPx={Math.round} rows={rows}
    onSash={onSash} onRow={onRow} separators={separators} render={handles => render(handles, scrollingKeys)} enabled={enabled} committedSources={committedSources} />;
}
