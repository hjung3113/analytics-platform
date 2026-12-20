import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { DockChartHeadProvider } from './DockChartHead';
import { DockGroup } from './DockGroup';
import { DockSeparators, type DockRect } from './DockSeparators';
import { DockSurface } from './DockSurface';
import { PanelHost } from './PanelHost';
import { RetainedPanel } from './RetainedPanel';
import { DOCK_SURFACE_CLASS } from './dockPresentation';
import { DOCK_MOVE_POSITIONS, movableDockTab, type MoveEdit } from './dockMoveGeometry';
import type { DockDrop, DockEdit, DockLayoutProps, DockRows, DockFloating } from './dockTypes';
import type { Layout } from './engine/tree';
import { drawEngineLayout } from './engineModel';
import { DOCK_GAP, drawDock, type DrawnSeparator } from './layoutGeometry';
import type { DockNode } from './schema';
import { useDockFloat } from './useDockFloat';
import { useDockGroupFocus } from './useDockGroupFocus';
import { useDockMove, type DockMovePress } from './useDockMove';
import { useDockSash } from './useDockSash';
import { useNativeDockDrag } from './useNativeDockDrag';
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
  const slots = useRef(new Map<string, HTMLElement>());
  const [focusedGroup, setFocusedGroup] = useState<string>();
  const beforeGroupRemove = useDockGroupFocus(containerRef);
  const panelMap = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  const { groups, separators } = useMemo(() => drawDock(drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels ?? [], floating?.peekId),
    [drawing, panelMap, minPanelSize, maximizedPanelId, floating?.panels, floating?.peekId]);
  const owners = useMemo(() => new Map(groups.flatMap(entry => entry.group.panels.map(id => [id, entry] as const))), [groups]);
  const title = (id: string) => panelMap.get(id)?.title ?? id;
  const source = (id: string) => panelMap.get(id)?.analysisSelectionSourceId ?? id;
  const movable = interactive && maximizedPanelId === null;
  const total = rows?.heights.reduce((sum, height) => sum + height, 0);
  const height = total === undefined ? undefined : maximizedPanelId && rows?.maximizedHeight !== undefined
    ? rows.maximizedHeight : total + Math.max(0, (rows?.heights.length ?? 0) - 1) * DOCK_GAP;

  const editRef = useRef(onEdit);
  useLayoutEffect(() => { editRef.current = onEdit; }, [onEdit]);
  const edit = useCallback((value: DockEdit) => { editRef.current(value); }, []);
  const register = useCallback((key: string, slot: HTMLElement | null) => {
    if (slot) slots.current.set(key, slot);
    else slots.current.delete(key);
  }, []);

  const native = useNativeDockDrag({ ...props, surface, onEdit: edit, interactive: movable });
  useDockFloat(surface, props.readOnly || !floating?.panels.length, layoutScope, panelMap, minPanelSize, edit);
  const sashGeneration = JSON.stringify([drawing, minPanelSize, panels.map(({ id, minWidth, minHeight }) => [id, minWidth, minHeight]), floating?.panels]);
  const pressSash = useDockSash({
    root: containerRef, surface, size, drawing, addressLayout, panels, minimum: minPanelSize,
    scope: layoutScope, generation: sashGeneration, enabled: movable, onEdit: edit,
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
      return box ? drawEngineLayout(next, panels, minPanelSize, box, DOCK_GAP).groups : null;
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
  return <DockSurface root={containerRef} surface={surface}><DockChartHeadProvider>
    <div ref={surface} data-panel-workspace-renderer data-dock-rows={rows ? '' : undefined}
      className={`${DOCK_SURFACE_CLASS} ${rows ? 'h-(--dock-rows-box)' : 'h-full'} w-full`}
      style={height === undefined ? undefined : { '--dock-rows-height': `${total}px`, '--dock-rows-box': `${height}px` } as CSSProperties}
      {...native.events}
      onFocus={event => {
        const target = event.target;
        if (target.closest('[data-dock-layout]') !== containerRef.current) return;
        setFocusedGroup(target.closest<HTMLElement>('[data-dock-group]')?.dataset.dockGroup);
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedGroup(undefined);
      }}>
      {groups.map(entry => <DockGroup key={entry.key} entry={entry} title={title} source={source} a11y={tabA11y}
        focused={focusedGroup === entry.key} movable={movable} floatMovable={!props.readOnly} pointerMove={pointerMove !== undefined}
        peek={entry.float?.panelId === floating?.peekId && entry.float !== undefined}
        chartPanel={mergeChartHead && entry.group.panels.length === 1 && visible.has(entry.group.active) ? entry.group.active : undefined}
        register={register} beforeRemove={beforeGroupRemove} startDrag={native.startDrag} startPointer={native.startPointer} instanceId={instanceId}
        renderTab={renderTab} renderGroupActions={renderGroupActions} renderGroupTabsEnd={renderGroupTabsEnd} />)}
      {panels.map(panel => {
        const owner = owners.get(panel.id);
        if (owner === undefined) return null;
        return <RetainedPanel key={panel.id} slot={() => slots.current.get(owner.key)}>
          <PanelHost id={panel.id} panel={panel} instanceId={instanceId} visible={visible.has(panel.id)} mergeChartHead={mergeChartHead}
            geometry={JSON.stringify(owner.box)}
            fitPeek={floating?.peekId === panel.id} peekHeightFloor={floating?.peekHeightFloor} onEdit={edit} />
        </RetainedPanel>;
      })}
      <div ref={native.preview} data-dock-native-target hidden />
    </div>
    {movable && native.tabDrag && rows?.dropBelowLabel && <div ref={native.strip} data-dock-drop-below className="sticky bottom-0 z-20 -mt-[72px] flex h-[72px] items-center justify-center rounded-lg border-2 border-dashed border-border-strong bg-surface-card text-sm text-text-muted">{rows.dropBelowLabel}</div>}
    {pointerMove && <p role="status" className="sr-only">{status?.kind === 'retry' ? m('workspaceDropTargetChanged') : ''}</p>}
    <MeasuredSeparators surface={surface} size={size} props={props} onSash={pressSash} enabled={movable} separators={separators} />
  </DockChartHeadProvider></DockSurface>;
}

/** The visual groups use CSS lengths. The observer supplies pixel values for
 * separator limits and gesture projection without re-rendering those groups. */
function MeasuredSeparators({ surface, size, props, onSash, enabled, separators }: {
  surface: RefObject<HTMLElement | null>;
  size: RefObject<{ width: number; height: number } | null>;
  props: DockEngineProps;
  onSash: ReturnType<typeof useDockSash>;
  enabled: boolean;
  separators: readonly DrawnSeparator[];
}) {
  const { layout, drawing, addressLayout, panels, minPanelSize, instanceId, separatorLabel, onEdit, rows, containerRef, layoutScope } = props;
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (!entry) return;
      const { width, height } = entry.contentRect;
      size.current = { width, height };
      if (enabled) setDimensions(before => before?.width === width && before.height === height ? before : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [surface, size, enabled]);
  const rects = useMemo(() => {
    const result: Record<string, DockRect> = {};
    if (dimensions) for (const { box, group } of drawEngineLayout(drawing, panels, minPanelSize, dimensions, DOCK_GAP).groups) {
      for (const id of group.panels) result[id] = { left: box.x, top: box.y, width: box.width, height: box.height };
    }
    return result;
  }, [dimensions, drawing, panels, minPanelSize]);
  const minimums = useMemo(() => new Map(panels.map(panel => [panel.id, panel])), [panels]);
  return enabled && <DockSeparators layout={layout} addressLayout={addressLayout} rects={rects} minPanelSize={minPanelSize}
    panelMinimums={minimums} instanceId={instanceId} label={separatorLabel} onEdit={onEdit} readPx={Math.round} rows={rows}
    containerRef={containerRef} layoutScope={layoutScope} onSash={onSash} separators={separators} />;
}
