import { ChevronDown, GripVertical } from 'lucide-react';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@ap/ui';
import { useMessages } from '@ap/kernel';
import { DOCK_MESSAGES } from './messages';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent } from 'react';
import { useAnalysisSelectionSourceHighlighted } from '@ap/kernel/host';
import { DockChartLayoutActionsSlot, DockChartMaximizeTarget, useDockChartSlot } from './DockChartHead';
import type { DockEngineProps } from './DockEngine';
import { watchGripFit } from './gripFit';
import type { DrawnGroup } from './layoutGeometry';
import { RESIZE_END } from './panelGeometry';

/* eslint-disable shadcn/no-unknown-classes -- the dock stylesheet defines these compatibility classes used by menu styles. */
const groupClass = {
  scroll: 'dv-scrollable',
  tabs: 'dv-tabs-container',
  handle: 'dv-void-container',
  actions: 'dv-right-actions-container',
  content: 'dv-content-container',
};
/* eslint-enable shadcn/no-unknown-classes */

type HeaderProps = Pick<DockEngineProps, 'renderGroupActions' | 'renderGroupTabsEnd'>;
type GroupProps = HeaderProps & Pick<DockEngineProps, 'renderTab' | 'instanceId'> & {
  entry: DrawnGroup;
  title: (id: string) => string;
  source: (id: string) => string;
  a11y: DockEngineProps['tabA11y'];
  focused: boolean;
  movable: boolean;
  floatMovable: boolean;
  pointerMove: boolean;
  peek: boolean;
  /** px kept free under a group held to the bottom. */
  bottomInset?: number;
  /** px cap on the height of a group held to the bottom. */
  bottomPeekMaxHeight?: number;
  chartPanel?: string;
  /** The element with a panel's content, where the host draws it. */
  contentId?: (panelId: string) => string;
  register: (key: string, slot: HTMLElement | null) => void;
  beforeRemove: (group: HTMLElement) => void;
  activate: (id: string) => void;
  startDrag: (event: DragEvent, entry: DrawnGroup, panelId?: string, origin?: HTMLElement) => void;
  startPointer: (event: PointerEvent, entry: DrawnGroup, panelId?: string, origin?: HTMLElement) => void;
};

export const DockGroup = memo(function DockGroup({
  entry, title, source, a11y, focused, movable, floatMovable, pointerMove, peek, bottomInset = 0, bottomPeekMaxHeight, chartPanel, register, beforeRemove, activate, startDrag, startPointer,
  instanceId, contentId, renderTab, renderGroupActions, renderGroupTabsEnd,
}: GroupProps) {
  const frame = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const overflow = useTabOverflow(tabs, entry.group.active, entry.group.panels.length);
  const { group, float, key } = entry;
  const slot = useCallback((node: HTMLElement | null) => register(key, node), [register, key]);
  const tabMove = movable && !float;
  const nativeTabMove = movable && (float ? !peek : !pointerMove);
  useLayoutEffect(() => {
    const group = frame.current;
    return () => { if (group) beforeRemove(group); };
  }, [beforeRemove]);
  useEffect(() => {
    if (!tabMove || !frame.current) return;
    return watchGripFit(frame.current, RESIZE_END);
  }, [tabMove]);

  const box = {
    '--dock-group-left': entry.box.left, '--dock-group-top': entry.box.top,
    '--dock-group-width': entry.box.width, '--dock-group-height': entry.box.height,
    '--dock-group-bottom': entry.anchor && `${bottomInset}px`,
    '--dock-group-max-height': entry.anchor === 'bottom' && bottomPeekMaxHeight !== undefined ? `${bottomPeekMaxHeight}px` : undefined,
  } as CSSProperties;
  return <div ref={frame} data-dock-group={key} data-dock-floating={float?.panelId} data-dock-float-anchor={entry.anchor} hidden={entry.hidden}
    className={`dv-groupview${focused ? ' dv-active-group' : ''}`} style={box}>
    <div ref={strip} className={`dv-tabs-and-actions-container${group.panels.length === 1 ? ' dv-single-tab dv-full-width-single-tab' : ''}`}>
      <div className={groupClass.scroll}>
        <div ref={tabs} className={groupClass.tabs} role="tablist"
          onDragStart={nativeTabMove ? event => {
            const tab = (event.target as Element).closest<HTMLElement>('[data-tab-panel-id]');
            if (tab?.dataset.tabPanelId) startDrag(event, entry, tab.dataset.tabPanelId, tab);
          } : undefined}
          onPointerDown={nativeTabMove ? event => {
            const tab = (event.target as Element).closest<HTMLElement>('[data-tab-panel-id]');
            if (tab?.dataset.tabPanelId) startPointer(event, entry, tab.dataset.tabPanelId, tab);
          } : undefined}>
          {group.panels.map(id => <DockTab key={id} id={id} title={title(id)} source={source(id)} instanceId={instanceId} controls={contentId?.(id) ?? `${instanceId}-panel-${id}`}
            active={id === group.active} focused={focused} movable={tabMove} draggable={nativeTabMove}
            description={a11y?.(id)?.description} keyShortcuts={a11y?.(id)?.keyShortcuts} renderTab={renderTab} />)}
        </div>
      </div>
      {overflow && <TabOverflow group={group} title={title} activate={activate} tabs={tabs} />}
      <GroupTabsEnd group={group} chartPanel={chartPanel} renderGroupTabsEnd={renderGroupTabsEnd} />
      <div className={groupClass.handle} draggable={movable && !peek} onDragStart={movable && !peek ? event => {
        if (float && !event.shiftKey) event.preventDefault();
        else startDrag(event, entry);
      } : undefined}
        onPointerDown={movable && !peek ? event => {
          if (!float || event.shiftKey) startPointer(event, entry);
        } : undefined}
        data-dock-float-handle={float && floatMovable && !peek ? '' : undefined} />
      <div className={groupClass.actions}>
        <GroupActions group={group} chartPanel={chartPanel} strip={strip} renderGroupActions={renderGroupActions} />
      </div>
    </div>
    {float && floatMovable && !peek && ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(edge =>
      <div key={edge} data-dock-float-resize={edge} />)}
    <div ref={slot} data-dock-slot className={groupClass.content} />
  </div>;
});

function revealTab(list: HTMLElement, tab: HTMLElement) {
  const left = tab.offsetLeft;
  const right = left + tab.offsetWidth;
  if (left < list.scrollLeft) list.scrollLeft = left;
  else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
}

function useTabOverflow(list: React.RefObject<HTMLDivElement | null>, active: string, count: number) {
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = list.current;
    if (!element || count < 2) return;
    const root = element.closest('[data-dock-layout]');
    const board = root?.parentElement?.hasAttribute('data-board-dock');
    const wheel = (event: WheelEvent) => {
      const delta = event.deltaX || event.deltaY;
      const max = element.scrollWidth - element.clientWidth;
      const current = element.scrollLeft;
      if (!delta || max <= 0 || (delta < 0 ? current <= 0 : current >= max)) return;
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1;
      element.scrollLeft = Math.min(max, Math.max(0, current + delta * unit));
    };
    const reveal = () => {
      const tab = element.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) revealTab(element, tab);
    };
    const focus = (event: FocusEvent) => {
      const tab = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[role="tab"]') : null;
      if (tab?.parentElement === element) revealTab(element, tab);
    };
    const measure = () => {
      if (root?.hasAttribute('data-dock-resizing')) return;
      const last = element.lastElementChild;
      if (!board && last instanceof HTMLElement) setOverflow(last.offsetLeft + last.offsetWidth > element.clientWidth + 1);
      reveal();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const tab of element.children) observer.observe(tab);
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('focusin', focus);
    root?.addEventListener(RESIZE_END, measure);
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('focusin', focus);
      root?.removeEventListener(RESIZE_END, measure);
    };
  }, [list, count]);
  useEffect(() => {
    const element = list.current;
    const tab = element?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (element && tab && count > 1) revealTab(element, tab);
  }, [list, count, active]);
  return count > 1 && overflow;
}

function TabOverflow({ group, title, activate, tabs }: {
  group: Group;
  title: (id: string) => string;
  activate: (id: string) => void;
  tabs: React.RefObject<HTMLDivElement | null>;
}) {
  const m = useMessages(DOCK_MESSAGES);
  const selected = useRef<string | undefined>(undefined);
  const label = m('dockMoreTabs');
  return <div data-dock-tab-overflow className="flex shrink-0 items-center">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}><ChevronDown aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent onCloseAutoFocus={event => {
        const id = selected.current;
        selected.current = undefined;
        const tab = [...tabs.current?.children ?? []].find(element => (element as HTMLElement).dataset.tabPanelId === id);
        if (!(tab instanceof HTMLElement)) return;
        event.preventDefault();
        tab.focus({ preventScroll: true });
      }}>
        {group.panels.map(id => <DropdownMenuItem key={id} onSelect={() => { selected.current = id; activate(id); }}>{title(id)}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

const DockTab = memo(function DockTab({
  id, title, source, instanceId, controls, active, focused, movable, draggable, description, keyShortcuts, renderTab,
}: {
  id: string; title: string; source: string; instanceId: string; controls: string; active: boolean; focused: boolean; movable: boolean; draggable: boolean;
  description?: string; keyShortcuts?: string; renderTab: DockEngineProps['renderTab'];
}) {
  const highlighted = useAnalysisSelectionSourceHighlighted(source);
  return <div id={`${instanceId}-tab-${id}`} className={`dv-tab${active ? ' dv-active-tab' : ''}`} role="tab" tabIndex={active ? 0 : -1}
    aria-label={title} aria-selected={active} aria-controls={controls} aria-description={description} aria-keyshortcuts={keyShortcuts}
    data-tab-panel-id={id} draggable={draggable}>
    <span data-dock-tab={id} data-dock-title={movable ? '' : undefined} data-analysis-source-highlighted={highlighted && !active ? '' : undefined}
      className="t-card-title flex min-w-0 items-center truncate">
      {movable && <GripVertical aria-hidden="true" data-dock-grip-icon />}
      {renderTab?.(id, { active, groupFocused: focused }) ?? <span className="min-w-0 truncate">{title}</span>}
    </span>
  </div>;
});

type Group = DrawnGroup['group'];

function GroupTabsEnd({ group, chartPanel, renderGroupTabsEnd }: Pick<HeaderProps, 'renderGroupTabsEnd'> & { group: Group; chartPanel?: string }) {
  const chart = useDockChartSlot(chartPanel, 'description');
  if (!renderGroupTabsEnd && !chart.singleChart) return null;
  return <div data-dock-group-tabs-end data-dock-active={group.active} className="flex h-full min-w-min items-center">
    {chart.singleChart && <div ref={chart.ref} className="flex items-center empty:hidden" />}
    {renderGroupTabsEnd?.(group)}
  </div>;
}

function GroupActions({ group, chartPanel, strip, renderGroupActions }: Pick<HeaderProps, 'renderGroupActions'> & {
  group: Group; chartPanel?: string; strip: React.RefObject<HTMLDivElement | null>;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [stripWidth, setStripWidth] = useState(0);
  const [hostWidth, setHostWidth] = useState(0);
  const chart = useDockChartSlot(chartPanel, 'toolbar');
  const { publishStripWidth } = chart;
  const drawn = renderGroupActions !== undefined || chart.singleChart;
  const actions = useMemo(() => renderGroupActions?.(group, { stripWidth }), [group, renderGroupActions, stripWidth]);
  const hasHostActions = actions !== null && actions !== undefined;

  useEffect(() => {
    const element = strip.current;
    const root = element?.closest('[data-dock-layout]');
    if (!drawn || !element || !root) return;
    let pendingWidth: number | undefined;
    const publishWidth = () => {
      if (pendingWidth === undefined) return;
      setStripWidth(pendingWidth);
      pendingWidth = undefined;
    };
    const observer = new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (!entry) return;
      pendingWidth = Math.round(entry.contentRect.width);
      if (!root.hasAttribute('data-dock-resizing')) publishWidth();
    });
    observer.observe(element);
    // The committed width can equal the last reported width from the gesture.
    root.addEventListener(RESIZE_END, publishWidth);
    return () => {
      observer.disconnect();
      root.removeEventListener(RESIZE_END, publishWidth);
    };
  }, [drawn, strip]);
  useLayoutEffect(() => {
    const row = slot.current;
    const root = row?.closest('[data-dock-layout]');
    if (!row || !root || !chart.singleChart || !hasHostActions) return;
    // Sum the host's own boxes, never a box the chart toolbar sits in: the toolbar's content cannot move its own budget,
    // and a host that overflows the row still counts at its full width.
    let pending: number | undefined;
    const publish = () => {
      if (pending === undefined) return;
      setHostWidth(pending);
      pending = undefined;
    };
    const hosts = () => [...row.children].filter((child): child is HTMLElement =>
      child instanceof HTMLElement && !child.hasAttribute('data-dock-chart-toolbar-slot') && child.getClientRects().length > 0);
    const measure = () => {
      const view = row.ownerDocument.defaultView;
      if (!view) return;
      const gap = parseFloat(view.getComputedStyle(row).columnGap) || 0;
      const items = hosts();
      pending = Math.round(items.reduce((sum, item) => {
        const style = view.getComputedStyle(item);
        return sum + item.getBoundingClientRect().width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
      }, gap * items.length));
      if (!root.hasAttribute('data-dock-resizing')) publish();
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      for (const item of row.children) if (item instanceof HTMLElement && !item.hasAttribute('data-dock-chart-toolbar-slot')) sizes.observe(item);
    };
    // A host element drawn, removed or restyled later changes the sum without resizing anything already observed.
    const children = new MutationObserver(() => { watch(); measure(); });
    children.observe(row, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    watch();
    measure();
    root.addEventListener(RESIZE_END, publish);
    return () => {
      sizes.disconnect();
      children.disconnect();
      root.removeEventListener(RESIZE_END, publish);
      setHostWidth(0);
    };
  }, [chart.singleChart, hasHostActions]);
  useLayoutEffect(() => {
    if (!chart.singleChart) return;
    publishStripWidth(Math.max(0, stripWidth - (hasHostActions ? hostWidth : 0)));
    return () => { publishStripWidth(undefined); };
  }, [chart.singleChart, stripWidth, hostWidth, publishStripWidth, hasHostActions]);

  if (!drawn) return null;
  // The host's elements stay direct children, beside the chart toolbar, so each one sets its own order and minimum width.
  return <div ref={slot} data-dock-group-actions data-dock-active={group.active} data-dock-chart-head={chart.singleChart ? '' : undefined}
    className="flex h-full min-w-0 items-center">
    {chart.singleChart && <div ref={chart.ref} data-dock-chart-toolbar-slot className="min-w-0 flex-1 self-stretch" />}
    {hasHostActions && <DockChartMaximizeTarget.Provider value={chart.singleChart ? chart.maximize : undefined}>
      <DockChartLayoutActionsSlot.Provider value={chart.singleChart ? chart.registerLayoutActions : undefined}>
        {actions}
      </DockChartLayoutActionsSlot.Provider>
    </DockChartMaximizeTarget.Provider>}
  </div>;
}
