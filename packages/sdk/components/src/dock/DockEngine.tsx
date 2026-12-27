import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { DOCK_MESSAGES } from './messages';
import { observe, observing } from '../observation';
import { DockChartHeadProvider } from './DockChartHead';
import { DockGroup } from './DockGroup';
import { DockSeparators } from './DockSeparators';
import { DockSurface } from './DockSurface';
import { useOutsidePlaces } from './outsideContent';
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

export type DockEngineProps = Pick<DockLayoutProps, 'panels' | 'layout' | 'renderTab' | 'renderGroupActions' | 'renderGroupTabsEnd' | 'tabA11y' | 'separatorLabel' | 'canDropAt' | 'outside'> & {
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
    separatorLabel, outside } = props;
  const m = useMessages(DOCK_MESSAGES);
  const shared = useMessages(COMPONENTS_MESSAGES);
  const surface = useRef<HTMLDivElement>(null);
  const size = useRef<{ width: number; height: number } | null>(null);
  const slots = useRef(new Map<string, HTMLElement>());
  const committedSources = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const [focusedGroup, setFocusedGroup] = useState<string>();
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
  useDockFloat(surface, props.readOnly || !floating?.panels.length, layoutScope, props.gestureScope, sashGeneration, panelMap, minPanelSize, edit);
  const native = useNativeDockDrag({ ...props, surface, onEdit: edit, interactive: movable, generation: nativeGeneration });
  const { pressSash, pressRow } = useDockSash({
    root: containerRef, surface, committedSources, size, geometry, addressLayout, rows,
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
      return box ? measureDock(dockGeometry(next, panelMap, minPanelSize), box).groups : null;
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
        register={register} beforeRemove={beforeGroupRemove} startDrag={native.startDrag} startPointer={native.startPointer} instanceId={instanceId} contentId={outside?.elementId}
        renderTab={renderTab} renderGroupActions={renderGroupActions} renderGroupTabsEnd={renderGroupTabsEnd} />;
  const renderTree = (handles: ReadonlyMap<string, ReactNode>) => {
    const renderNode = (entry: DrawnNode): ReactNode => {
      if ('group' in entry) return renderGroup(entry);
      return <div key={entry.key} data-dock-split data-dock-expanded={maximizedPanelId === null ? undefined : ''}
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
  return <DockSurface root={containerRef} surface={surface}><DockChartHeadProvider>
    <div ref={surface} data-panel-workspace-renderer data-dock-rows={rows ? '' : undefined}
      className={`${DOCK_SURFACE_CLASS} ${rows ? 'h-(--dock-rows-box)' : 'h-full'} w-full`}
      style={{ '--dock-rows-height': total === undefined ? undefined : `${total}px`, '--dock-rows-box': height === undefined ? undefined : `${height}px` } as CSSProperties}
      {...native.events}
      onFocus={event => {
        if (!ownsDockFocus(event.target, containerRef.current)) return;
        setFocusedGroup(event.target.closest<HTMLElement>('[data-dock-group]')?.dataset.dockGroup);
      }}
      onBlur={event => {
        if (ownsDockFocus(event.relatedTarget, containerRef.current)) return;
        // Disabling the focused control fires focusout with no target after the commit; keep the group active.
        if (event.relatedTarget === null && event.target instanceof Element && event.target.matches(':disabled')) return;
        setFocusedGroup(undefined);
      }}>
      <MeasuredSeparators surface={surface} size={size} committedSources={committedSources} props={props} onEdit={edit} onSash={pressSash} onRow={pressRow} enabled={movable} separators={separators} geometry={geometry} render={renderTree} />
      {!!floating?.panels.length && <div data-dock-floats>{groups.filter(entry => entry.float).map(renderGroup)}</div>}
      {!outside && panels.map(panel => {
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
    {pointerMove && <p role="status" className="sr-only">{status?.kind === 'retry' ? shared('workspaceDropTargetChanged') : ''}</p>}
  </DockChartHeadProvider></DockSurface>;
}

/** The visual groups use CSS lengths. The observer supplies pixel values for
 * separator limits and gesture projection without re-rendering those groups. */
function MeasuredSeparators({ surface, size, committedSources, props, onEdit, onSash, onRow, enabled, separators, geometry, render }: {
  surface: RefObject<HTMLElement | null>;
  size: RefObject<{ width: number; height: number } | null>;
  committedSources: RefObject<Map<HTMLElement, SeparatorDescriptor>>;
  props: DockEngineProps;
  onEdit: DockEngineProps['onEdit'];
  onSash: ReturnType<typeof useDockSash>['pressSash'];
  onRow: ReturnType<typeof useDockSash>['pressRow'];
  enabled: boolean;
  separators: readonly DrawnSeparator[];
  geometry: ReturnType<typeof dockGeometry>;
  render: (separators: ReadonlyMap<string, ReactNode>) => ReactNode;
}) {
  const { layout, addressLayout, panels, minPanelSize, instanceId, separatorLabel, rows, containerRef } = props;
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const root = element.closest<HTMLElement>('[data-dock-layout]');
    // A held separator keeps its surface's size and its own range. The new box gives the range when the hold ends.
    const publish = () => {
      const next = size.current;
      if (!next || !enabled || root?.hasAttribute('data-dock-resizing')) return;
      setDimensions(before => before?.width === next.width && before.height === next.height ? before : next);
    };
    const observer = new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (!entry) return;
      const { width, height } = entry.contentRect;
      size.current = { width, height };
      publish();
    });
    observer.observe(props.rows ? element : containerRef.current ?? element);
    root?.addEventListener(RESIZE_END, publish);
    return () => {
      observer.disconnect();
      root?.removeEventListener(RESIZE_END, publish);
    };
  }, [surface, size, enabled, containerRef, props.rows]);
  const splits = useMemo(() => dimensions && enabled ? measureDock(geometry, dimensions).splits : [], [dimensions, enabled, geometry]);
  const minimums = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  return <DockSeparators layout={layout} addressLayout={addressLayout} splits={splits} minPanelSize={minPanelSize}
    panelMinimums={minimums} contentId={id => props.outside?.elementId(id) ?? `${instanceId}-panel-${id}`} label={separatorLabel} onEdit={onEdit} readPx={Math.round} rows={rows}
    onSash={onSash} onRow={onRow} separators={separators} render={render} enabled={enabled} committedSources={committedSources} />;
}
