import { Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { RotateCw, ServerCrash } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import { useReadOnlyPreviewTabs } from '@ap/kernel/host';
import { Button, isFocusUnclaimed } from '@ap/ui';
import { LoadingBlock, StateMessage } from '../StateView';
import { Panel } from '../archetypes/Panel';
import { canStartPointerPress } from '../workspace/pointerOwner';
import { ChunkLoadBoundary, useLazyChunk } from '../lazyChunk';
import { engineChunk } from './engineChunk';
import { groupOf, preparePercentDockLayout } from './percent';
import { stackedTree, visiblePanelIds } from './displayModel';
import { DEFAULT_MIN_PANEL_SIZE, type DockEdit, type DockFloating, type DockLayoutProps, type DockRows } from './dockTypes';
import { focusRevealing } from './focusTab';
import { revealDockGroup } from '../visibleArea';
import { outsideContentAround, skipForOneStep, useOutsideDock } from './outsideContent';
import { programmaticFocus, type ProgrammaticFocusKind } from './programmaticFocus';
import { dockGroups } from './schema';
import { activate as activateGroup } from './engine/edit';
import { panelOrder, readingOrder, type Layout } from './engine/tree';
import { dockRoot } from './workspaceGeometry';
import { dockTabById, dockTabChoice, movableDockTab, type MoveEdit } from './dockMoveGeometry';
import type { DockMovePress } from './useDockMove';

/** The tab the event is on, if it belongs to the layout rooted at `root` (a nested layout's tabs belong to that layout). */
const tabOf = (target: EventTarget | null, root: Element | null) => {
  const tab = target instanceof Element ? target.closest<HTMLElement>('[role="tab"][data-tab-panel-id]') : null;
  return tab && tab.closest('[data-dock-layout]') === root ? tab : null;
};
/** The header slots of a group, in DOM (= Tab) order: after the tabs, then the right side. */
const ignoreActivation = () => {};
const SLOT = '[data-dock-tab-overflow], [data-dock-group-tabs-end], [data-dock-group-actions]';
const NAVIGATION_KEYS = new Set(['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
function previewTabIndex(key: string | undefined, index: number, length: number): number {
  switch (key) {
    case 'Home': return 0;
    case 'End': return length - 1;
    case 'ArrowLeft':
    case 'ArrowUp': return (index + length - 1) % length;
    case 'ArrowRight':
    case 'ArrowDown': return (index + 1) % length;
    case undefined:
    default: return index;
  }
}
const TABBABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable="true"]';

/** What Tab can reach inside `root`, in DOM order: not disabled, not `tabindex=-1`, not inside an `inert`/`hidden` subtree, not hidden from layout. */
function tabbablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
    && !element.closest('[inert], [hidden]') && (typeof element.checkVisibility !== 'function' || element.checkVisibility({ visibilityProperty: true })));
}

/**
 * Where Tab lands in a panel that has nothing to stop at: the panel content's own focus target (its first `tabindex="-1"` descendant, e.g. the
 * pane root the host selects on focus), else the panel element itself.
 */
const focusTargetOf = (panel: HTMLElement): HTMLElement => Array.from(panel.querySelectorAll<HTMLElement>('[tabindex="-1"]')).find(element => !element.closest('[inert], [hidden]')) ?? panel;

/** True when nothing before `target` in `items` is a place of its own: the items before it are all its ancestors (a roving-focus wrapper hands focus to its item). */
const startsAt = (items: readonly HTMLElement[], target: HTMLElement) => {
  const at = items.indexOf(target);
  return at >= 0 && items.slice(0, at).every(item => item.contains(target));
};

/**
 * Timers and observers that a keyboard menu gesture leaves running after the key press (opening, the first-item safety net, the focus return).
 * The layout cancels whatever is left when it unmounts, so none of them reaches `document` after the layout is gone (#3074).
 */
type PendingWork = {
  later: (run: () => void, ms: number) => void;
  observe: (observer: MutationObserver) => void;
  cancel: () => void;
};

function pendingWork(): PendingWork {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const observers = new Set<MutationObserver>();
  return {
    later(run, ms) { const id = setTimeout(() => { timers.delete(id); run(); }, ms); timers.add(id); },
    observe(observer) { observers.add(observer); },
    cancel() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const observer of observers) observer.disconnect();
      observers.clear();
    },
  };
}

/** The open menu of a trigger: Radix names it in `aria-controls` while it is open. */
const menuOf = (trigger: HTMLElement) => { const id = trigger.getAttribute('aria-controls'); return id ? document.getElementById(id) : null; };

/**
 * Opens the actions of the group whose active tab is `panelId` the way a keyboard user would: a `keydown` that Radix `DropdownMenuTrigger`
 * answers by opening with its first item focused (otherwise a `click`). The trigger may belong to a tab that was only just made active, so it
 * is looked for until the host has drawn it.
 */
function openGroupMenu(root: HTMLElement, tab: HTMLElement, rowMode: boolean, pending: PendingWork, tries = 0): void {
  const panelId = tab.dataset.tabPanelId;
  const slots = Array.from(root.querySelectorAll<HTMLElement>('[data-dock-group-actions]')).filter(item => item.closest('[data-dock-layout]') === root);
  // The tab's own slot once the host shows it; after a while the group's slot whatever it shows (a host that did not follow the activation).
  const slot = slots.find(item => item.dataset.dockActive === panelId) ?? (tries >= 10 ? tab.closest('.dv-groupview')?.querySelector<HTMLElement>('[data-dock-group-actions]') : undefined);
  const trigger = slot?.querySelector<HTMLElement>('[data-dock-group-menu]');
  if (!trigger) { if (tries < 10 && root.isConnected) pending.later(() => { openGroupMenu(root, tab, rowMode, pending, tries + 1); }, 30); return; }
  programmaticFocus(() => { focusRevealing(trigger, root, rowMode); }, 'interaction');
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
  // Radix opens a keyboard-opened menu on its first item; this is the safety net for a menu that did not.
  // A popover focuses its first ordinary control instead.
  const focusFirst = (attempt: number) => {
    const menu = menuOf(trigger);
    if (!menu) { if (attempt < 10) pending.later(() => { focusFirst(attempt + 1); }, 30); return; }
    const first = menu.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"]):not([data-disabled])');
    const onItem = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement) && document.activeElement.matches('[role^="menuitem"]');
    if (first && !onItem) first.focus({ preventScroll: true });
  };
  if (trigger.getAttribute('aria-haspopup') !== 'dialog') pending.later(() => { focusFirst(0); }, 0);
  returnToTab(trigger, tab, root, rowMode, pending);
}

/**
 * The menu was opened from a tab, so closing it without choosing returns focus to that tab and not to the trigger Radix would use. A choice
 * that moved focus elsewhere (the host's follow-up) keeps it: only a focus that comes to rest on the trigger is moved.
 */
function returnToTab(trigger: HTMLElement, tab: HTMLElement, root: HTMLElement, rowMode: boolean, pending: PendingWork): void {
  let opened = false;
  const observer = new MutationObserver(() => {
    if (trigger.getAttribute('aria-expanded') === 'true') { opened = true; return; }
    if (!opened) return;
    observer.disconnect();
    const settle = (attempt: number) => {
      if (!root.isConnected) return;
      const focus = document.activeElement;
      if (focus === trigger) {
        const target = tab.isConnected ? tab : Array.from(root.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]')).find(item => item.dataset.tabPanelId === tab.dataset.tabPanelId && tabOf(item, root));
        if (target) programmaticFocus(() => { focusRevealing(target, root, rowMode); }, 'recovery');
      } else if ((isFocusUnclaimed() || focus?.closest('[role="menu"]')) && attempt < 10) {
        pending.later(() => { settle(attempt + 1); }, 30);
      }
    };
    pending.later(() => { settle(0); }, 0);
  });
  observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'] });
  pending.observe(observer);
  pending.later(() => { if (!opened) observer.disconnect(); }, 1000);
}

/**
 * Takes Tab out of the layout: the first focusable after `root` (forward) or the last one before it (backward) in document order, ignoring what is
 * inside the layout. The engine keeps panels in tree order, which is not the reading order, so the browser's own step would run back into the layout.
 * Returns false when the page has nothing there (the browser's step stays). `own` is content of this layout that stands outside it. A layout inside
 * such content of another one stays in it, and hands the step past its end to that layout.
 */
function leave(root: HTMLElement, backward: boolean, rowMode: boolean, own: (element: HTMLElement) => boolean = () => false): boolean {
  const around = outsideContentAround(root);
  const outside = tabbablesIn(around?.content ?? document.body).filter(element => !root.contains(element) && !element.contains(root) && !own(element));
  const position = (element: HTMLElement) => root.compareDocumentPosition(element);
  const target = backward
    ? outside.filter(element => position(element) & Node.DOCUMENT_POSITION_PRECEDING).pop()
    : outside.find(element => position(element) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (!target) return around?.leave(backward) ?? false;
  focusRevealing(target, root, rowMode);
  return true;
}

/**
 * Controlled dock layout (ADR-0067): the caller owns a `DockNode` tree, the engine renders it and reports what the user did to it.
 * Host-only entry `@ap/components/dock`; the engine is a lazy chunk and never appears in this API.
 *
 * - **Never rebuilds.** A new `layout` is reconciled onto the live engine; no panel remounts, nothing is closed (D9).
 * - **No engine close.** Tabs have no close button and Delete/Backspace on a tab never closes it; `onPanelDelete` lets the host give the key a meaning (D7).
 * - **Activation is the user's.** `onActivate` fires only for pointer/keyboard use of a tab or focus moving into a panel (D6).
 * - **Hidden means inert.** A panel that is not on screen (background tab, hidden by a maximize, hidden by the narrow display) is `inert`
 *   and its Radix overlays are closed (D13).
 * - **Separators.** Every boundary between sibling groups has a focusable `role="separator"` (docs/16 §4); pointer drag is the engine's sash.
 * - **Group menu.** `renderGroupActions` output marks its menu trigger `data-dock-group-menu`; Shift+F10, ContextMenu or a right-click on a tab activates
 *   that tab and opens it with its first item focused.
 */
export function DockLayout(props: DockLayoutProps) {
  const board = useMemo(() => preparePercentDockLayout(props.layout), [props.layout]);
  return <DockLayoutBase {...props} onTabActivate={props.onActivate ?? ignoreActivation} layout={board.layout} onEdit={edit => {
    if (edit.kind === 'activate' && edit.user) {
      return;
    }
    const next = board.apply(edit.kind === 'activate' ? { kind: 'activate', panelId: edit.panelId } : edit);
    if (next !== props.layout) props.onLayoutChange(next);
  }} />;
}

type DockContentProps = Omit<DockLayoutProps, 'layout' | 'onLayoutChange' | 'onActivate'> & {
  onEdit: (edit: DockEdit) => void;
  onTabActivate?: (id: string) => void;
  layoutScope?: string;
  scrollScope?: object;
  gestureScope?: object;
  rows?: DockRows;
  reveal?: { panelId: string; seq: number } | null;
  floating?: DockFloating;
  pointerMove?: { project: (edit: MoveEdit) => Layout | null; scope: object; stored?: object };
};

type WorkspaceDockProps = DockContentProps & { layout: Layout };

function drawingFor(layout: Layout, rows?: DockRows): Layout {
  if (layout.mode === 'fit') return layout;
  if (!rows) return { mode: 'fit', root: dockRoot(layout) };
  const measured: typeof layout.rows = [];
  for (const [index, row] of layout.rows.entries()) {
    const px = rows.heights[index];
    // Workspace supplies a complete set. Keep the original sizing if a row has no display measurement.
    if (px === undefined) return layout;
    measured.push({ node: row.node, px });
  }
  return { mode: 'stack', rows: measured };
}

/** Internal workspace capabilities: rows, reveal and floating. */
export function DockLayoutBase(props: WorkspaceDockProps) {
  const { rows, reveal, panels, layout: addressLayout, onEdit, maximizedPanelId = null, onMaximizedChange, onPanelDelete, renderTab, renderGroupActions, renderGroupTabsEnd, separatorLabel, stackBelow, label, currentPanelId, tabA11y, canDropAt, outside } = props;
  const layout = useMemo(() => dockRoot(addressLayout), [addressLayout]);
  const { t } = useI18n();
  const instanceId = useId();
  const container = useRef<HTMLDivElement>(null);
  const pressMove = useRef<DockMovePress | null>(null);
  const { Component: DockEngine, failed, attempt, onError, retry } = useLazyChunk(engineChunk);
  const previewTabs = useReadOnlyPreviewTabs();
  const [previewSelection, setPreviewSelection] = useState<ReadonlyMap<string, string>>(() => new Map());

  const minWidth = props.minPanelSize?.width ?? DEFAULT_MIN_PANEL_SIZE.width;
  const minHeight = props.minPanelSize?.height ?? DEFAULT_MIN_PANEL_SIZE.height;
  const minPanelSize = useMemo(() => ({ width: minWidth, height: minHeight }), [minWidth, minHeight]);

  // A controlled projection already has its width. Observer-driven internal docks only need the side of the limit.
  const limit = props.narrow === undefined ? stackBelow : undefined;
  const measureBeforeReport = limit !== undefined && outside !== undefined;
  const [stack, setStack] = useState<{ narrow: boolean; limit?: number }>({ narrow: false });
  useLayoutEffect(() => {
    const element = container.current;
    if (!element || limit === undefined) return;
    let live = true;
    const measure = (width: number) => {
      if (!live) return;
      setStack(previous => {
        const narrow = measureBeforeReport && width <= 0 ? previous.narrow : width < limit;
        return previous.limit === limit && previous.narrow === narrow ? previous : { narrow, limit };
      });
    };
    if (measureBeforeReport) {
      const style = getComputedStyle(element);
      const edges = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
        .reduce((total, value) => total + (parseFloat(value) || 0), 0);
      measure(element.getBoundingClientRect().width - edges);
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (entry) measure(entry.contentRect.width);
    });
    observer?.observe(element);
    return () => {
      live = false;
      observer?.disconnect();
      if (measureBeforeReport) setStack(previous => ({ narrow: previous.narrow }));
    };
  }, [limit, measureBeforeReport]);
  const narrow = props.narrow ?? (limit !== undefined && stack.narrow);
  const waitForWidth = measureBeforeReport && stack.limit !== limit;
  const placedOutside = useMemo(() => outside && waitForWidth ? { ...outside, onPlaces: () => {} } : outside, [outside, waitForWidth]);
  /** Row mode is on screen (D8): programmatic focus then also reveals the element in the page's scroll container. */
  const rowMode = rows !== undefined && !narrow;

  // Narrow display: the user's tab choice there is display-only and ends when the first group's own active tab changes.
  const firstActive = dockGroups(layout)[0]?.active ?? '';
  const [choice, setChoice] = useState<{ base: string; id: string } | null>(null);
  const stackedChoice = choice && choice.base === firstActive ? choice.id : undefined;
  const known = useMemo(() => new Set(panelOrder(layout)), [layout]);
  // A host's reveal request (internal): the narrow display shows that panel, as a user's tab choice would, so a later choice still replaces it.
  const [seenReveal, setSeenReveal] = useState(reveal);
  if (reveal !== seenReveal) {
    setSeenReveal(reveal);
    if (reveal && known.has(reveal.panelId)) setChoice({ base: firstActive, id: reveal.panelId });
  }
  // The host's current panel wins over the display-only choice: it is the panel the host works on, so it is the one shown.
  const shown = currentPanelId !== undefined && known.has(currentPanelId) ? currentPanelId : stackedChoice;
  const projection = useMemo<Layout>(() => narrow
    ? { mode: 'fit', root: stackedTree(layout, shown, panels.map(panel => panel.id)) } : addressLayout,
  [narrow, layout, shown, panels, addressLayout]);
  const displayedLayout = useMemo(() => {
    let displayed = projection;
    if (!previewTabs) return displayed;
    for (const group of dockGroups(dockRoot(projection))) {
      const first = group.panels[0];
      if (first === undefined) continue;
      const selected = previewSelection.get(first);
      if (selected && group.active !== selected && group.panels.includes(selected)) displayed = activateGroup(displayed, selected);
    }
    return displayed;
  }, [projection, previewTabs, previewSelection]);
  const display = useMemo(() => dockRoot(displayedLayout), [displayedLayout]);
  const maximized = !narrow && maximizedPanelId !== null && known.has(maximizedPanelId) ? maximizedPanelId : null;
  // Workspace edges have their own breakpoint; a compact dock can still host a peek above that edge breakpoint.
  const floating = props.floating;
  const visible = useMemo(() => new Set([...visiblePanelIds(display, maximized), ...(floating?.panels.map(panel => panel.panelId) ?? [])]), [display, maximized, floating]);

  const drawingRows = rowMode ? rows : undefined;
  const drawing = useMemo(() => drawingFor(displayedLayout, drawingRows), [displayedLayout, drawingRows]);
  const pointerMove = !narrow && !previewTabs && !maximized && !rows && props.pointerMove ? {
    scope: props.pointerMove.scope,
    stored: props.pointerMove.stored,
    project(edit: MoveEdit) {
      const next = props.pointerMove?.project(edit);
      return next ? drawingFor(next, drawingRows) : null;
    },
    press: pressMove,
  } : undefined;

  const onTabActivate = props.onTabActivate;
  const editDock = useCallback((edit: DockEdit) => {
    if (edit.kind === 'activate' && edit.user) {
      if (previewTabs) return;
      onTabActivate?.(edit.panelId);
      if (narrow) {
        setChoice({ base: firstActive, id: edit.panelId });
        if (onTabActivate) return;
      }
    }
    onEdit(edit);
  }, [previewTabs, narrow, firstActive, onEdit, onTabActivate]);
  const activate = useCallback((panelId: string) => {
    editDock({ kind: 'activate', panelId, user: true });
    if (onTabActivate && !narrow && !previewTabs && groupOf(display, panelId)?.active !== panelId) {
      onEdit({ kind: 'activate', panelId });
    }
  }, [editDock, onTabActivate, narrow, previewTabs, display, onEdit]);

  const focusTab = useCallback((panelId: string, kind: ProgrammaticFocusKind) => {
    const root = container.current;
    const tab = root && dockTabById(root, panelId);
    if (tab) programmaticFocus(() => { focusRevealing(tab, root, rowMode); }, kind);
    return tab;
  }, [rowMode]);
  useLayoutEffect(() => {
    const root = container.current;
    if (!previewTabs || failed || !root) return;
    previewTabs.set(root, (target, key) => {
      const id = (key === undefined ? dockTabChoice(target, root) : tabOf(target, root))?.dataset.tabPanelId;
      if (!id || (key !== undefined && !NAVIGATION_KEYS.has(key))) return false;
      const group = groupOf(display, id);
      if (!group) return false;
      const first = group.panels[0];
      const choice = group.panels[previewTabIndex(key, group.panels.indexOf(id), group.panels.length)];
      if (first === undefined || choice === undefined) return false;
      // The reveal reads the line as the chosen tab draws it.
      if (choice !== group.active) flushSync(() => { setPreviewSelection(previous => new Map(previous).set(first, choice)); });
      const tab = focusTab(choice, 'interaction');
      if (tab && (key === undefined || choice !== id)) revealDockGroup(tab);
      return true;
    });
    // The preview fieldset stops keyup before it reaches the dock's handler.
    const onTabUp = ({ key, target }: globalThis.KeyboardEvent) => {
      if (key === 'Tab' && target instanceof HTMLElement && target.closest('[data-dock-layout]') === root) revealDockGroup(target);
    };
    root.ownerDocument.addEventListener('keyup', onTabUp, true);
    return () => {
      previewTabs.delete(root);
      root.ownerDocument.removeEventListener('keyup', onTabUp, true);
    };
  }, [display, failed, focusTab, previewTabs]);
  // Keyboard menu gestures leave timers and an observer running; cancel what is left when the layout goes (#3074).
  const [menuWork] = useState(pendingWork);
  useEffect(() => () => { menuWork.cancel(); }, [menuWork]);
  // Recover focus in the restore commit. Horizontal reveal may still need the measured line.
  const { layoutScope, scrollScope } = props;
  const transition = useRef({ maximized, reveal, layoutScope, scrollScope });
  useLayoutEffect(() => {
    const previous = transition.current;
    transition.current = { maximized, reveal, layoutScope, scrollScope };
    if (!previous.maximized || maximized || previous.layoutScope !== layoutScope || previous.scrollScope !== scrollScope) return;
    if (reveal && (reveal.seq !== previous.reveal?.seq || reveal.panelId !== previous.reveal.panelId)) return;
    const focus = document.activeElement;
    if (isFocusUnclaimed() || focus?.closest('[data-dock-layout]') === container.current) focusTab(previous.maximized, 'recovery');
  }, [maximized, reveal, layoutScope, scrollScope, focusTab]);

  /**
   * Tab order of a group: its active tab, the buttons of its header slots (`renderGroupTabsEnd` after the tabs, then `renderGroupActions`), then its visible panel's content; then the
   * next group's tab, groups in reading order (the engine's DOM puts every tab strip before every panel, in tree order). Only the steps between
   * those parts, and the step out of a panel's first or last stop, are made here; Tab inside the slot or the content is the browser's.
   * Returns whether it moved focus. After the last group (and before the first) focus leaves for the next (previous) focusable outside the layout.
   */
  const reading = useMemo(() => {
    const order = new Map<string, number>();
    readingOrder(display).forEach((group, index) => { group.panels.forEach(id => { order.set(id, index); }); });
    return order;
  }, [display]);
  const outsideElement = (id: string) => (outside ? document.getElementById(outside.elementId(id)) : null);
  const outsideAround = (element: Element) => (outside ? panels.map(({ id }) => outsideElement(id)).find(content => content?.contains(element)) ?? null : null);
  const leaveLayout = (root: HTMLElement, backward: boolean) => {
    if (leave(root, backward, rowMode, element => outsideAround(element) !== null)) return true;
    // Nothing follows in the page. The browser's own step would run into content that stands later in the page than the last panel's.
    if (!backward) skipForOneStep(panels.flatMap(({ id }) => outsideElement(id) ?? []));
    return false;
  };
  /** `past`: Tab goes on from the end, or the start, of this content. */
  const moveTabStop = (target: EventTarget | null, backward: boolean, past?: HTMLElement): boolean => {
    const root = container.current;
    if (!root || !(target instanceof HTMLElement)) return false;
    const landingOf = (panel: HTMLElement) => (outside ? panel : focusTargetOf(panel));
    const stops = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id][aria-selected="true"]'))
      .filter(tab => tabOf(tab, root) !== null && (typeof tab.checkVisibility !== 'function' || tab.checkVisibility({ visibilityProperty: true })))
      .map(tab => {
        const id = tab.dataset.tabPanelId ?? '';
        const group = tab.closest('.dv-groupview');
        const panel = outside ? (visible.has(id) ? outsideElement(id) : null) : Array.from(root.querySelectorAll<HTMLElement>('[data-dock-panel]')).find(item => item.dataset.dockPanel === id && item.dataset.dockVisible === 'true' && item.closest('[data-dock-layout]') === root) ?? null;
        const header = group?.querySelector(':scope > .dv-tabs-and-actions-container');
        const slots = Array.from(header?.querySelectorAll<HTMLElement>(SLOT) ?? []);
        return { tab, panel, group, slots, order: reading.get(id) ?? 0 };
      })
      .sort((a, b) => a.order - b.order);
    type Stop = (typeof stops)[number];
    const slotItems = (stop: Stop) => stop.slots.flatMap(slot => tabbablesIn(slot));
    const contentItems = (stop: Stop) => (stop.panel ? tabbablesIn(stop.panel) : []);
    /** The first (or last) place Tab can stop in the group: tab, then slot, then content. */
    const enter = (stop: Stop, last: boolean) => {
      const content = contentItems(stop);
      const slotStops = slotItems(stop);
      focusRevealing(last ? (content[content.length - 1] ?? (stop.panel ? landingOf(stop.panel) : undefined) ?? slotStops[slotStops.length - 1] ?? stop.tab) : stop.tab, root, rowMode);
    };
    const focusContentStart = (stop: Stop) => { const first = contentItems(stop)[0] ?? (stop.panel ? landingOf(stop.panel) : undefined); if (first) focusRevealing(first, root, rowMode); };
    /** Past a group's last stop: the next group's tab; after the last group, the first focusable after the layout (whatever the engine's DOM order is). */
    const after = (at: number): boolean => {
      const next = stops[at + 1];
      if (next) { focusRevealing(next.tab, root, rowMode); return true; }
      return leaveLayout(root, false);
    };
    const tab = tabOf(target, root);
    if (tab) {
      const at = stops.findIndex(stop => stop.group === tab.closest('.dv-groupview'));
      const stop = stops[at];
      if (!stop) return false;
      if (!backward) {
        const inSlot = slotItems(stop)[0];
        if (inSlot) { focusRevealing(inSlot, root, rowMode); return true; }
        if (!stop.panel) return after(at);
        focusContentStart(stop);
        return true;
      }
      if (at === 0) return leaveLayout(root, true);
      const previous = stops[at - 1];
      if (!previous) return false;
      enter(previous, true);
      return true;
    }
    const slot = target.closest<HTMLElement>(SLOT);
    if (slot && slot.closest('[data-dock-layout]') === root) {
      const at = stops.findIndex(stop => stop.slots.includes(slot));
      const stop = stops[at];
      if (!stop) return false;
      const items = slotItems(stop);
      if (backward) {
        if (!startsAt(items, target)) return false;
        focusRevealing(stop.tab, root, rowMode);
        return true;
      }
      if (target !== items[items.length - 1]) return false;
      if (!stop.panel) return after(at);
      focusContentStart(stop);
      return true;
    }
    const panel = outside ? past ?? outsideAround(target) : target.closest<HTMLElement>('[data-dock-panel]');
    if (!panel || (!outside && panel.closest('[data-dock-layout]') !== root)) return false;
    const at = stops.findIndex(stop => stop.panel === panel);
    const stop = stops[at];
    if (!stop) return false;
    const items = tabbablesIn(panel);
    const fallback = landingOf(panel);
    if (backward) {
      // The first stop of the content: the panel itself, its focus target, or the first control (a roving wrapper in front of it does not count).
      if (!past && target !== panel && target !== fallback && !startsAt(items, target)) return false;
      const inSlot = slotItems(stop);
      focusRevealing(inSlot[inSlot.length - 1] ?? stop.tab, root, rowMode);
      return true;
    }
    // Focus on the panel itself (content outside the layout that holds it, or a control in it went away) goes on to what the panel holds now.
    if (!past && target === panel && items[0]) { focusRevealing(items[0], root, rowMode); return true; }
    if (!past && target !== panel && target !== (items[items.length - 1] ?? fallback)) return false;
    return after(at);
  };

  useOutsideDock(outside !== undefined, { contentAround: outsideAround, leave: (content, backward) => moveTabStop(content, backward, content) }, (event, content) => {
    if (event.key === 'Escape' && maximized !== null && content === outsideElement(maximized)) {
      event.preventDefault();
      onMaximizedChange?.(null);
    } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey && moveTabStop(event.target, event.shiftKey)) event.preventDefault();
  });

  /** The menu of a tab's group, for that tab: a background tab becomes the active (and the host's current) one first, as a click on it would. */
  const openTabMenu = (tab: HTMLElement): boolean => {
    const root = container.current;
    const id = tab.dataset.tabPanelId;
    if (!root || !id) return false;
    if (tab.getAttribute('aria-selected') !== 'true') activate(id);
    openGroupMenu(root, tab, rowMode, menuWork);
    return true;
  };
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    // Focused tabs route Delete and Backspace through the platform command.
    const tab = (event.key === 'Delete' || event.key === 'Backspace') ? tabOf(event.target, container.current) : null;
    if (tab) {
      event.preventDefault();
      event.stopPropagation();
      if (tab.dataset.tabPanelId) onPanelDelete?.(tab.dataset.tabPanelId);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tab = tabOf(event.target, container.current);
    if (event.key === 'Escape') {
      // Whatever consumed Escape first (menu, popover, dialog: they call preventDefault) keeps it; only the innermost maximize ends.
      if (event.defaultPrevented) return;
      if (floating?.peekId) {
        event.preventDefault(); event.stopPropagation(); floating.onDismissPeek(); return;
      }
      if (!maximized) return;
      event.preventDefault();
      event.stopPropagation();
      onMaximizedChange?.(null);
      return;
    }
    if (tab && ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu')) {
      if (openTabMenu(tab)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.defaultPrevented && moveTabStop(event.target, event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (tab && NAVIGATION_KEYS.has(event.key)) {
      const tabs = Array.from(tab.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []);
      const selected = tabs[previewTabIndex(event.key, tabs.indexOf(tab), tabs.length)];
      const id = selected?.dataset.tabPanelId;
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      // Focus goes first: a consumer that answers the choice may move it on in the commit. The reveal reads the line as the chosen tab draws it.
      flushSync(() => {
        activate(id);
        if (selected !== tab) focusTab(id, 'interaction');
      });
      const chosen = selected !== tab && container.current && dockTabById(container.current, id);
      if (chosen) revealDockGroup(chosen);
    }
  };

  const deferredActivation = useRef<number | undefined>(undefined);
  const cancelActivation = useCallback(() => {
    if (deferredActivation.current !== undefined) cancelAnimationFrame(deferredActivation.current);
    deferredActivation.current = undefined;
  }, []);
  useLayoutEffect(() => cancelActivation, [cancelActivation, props.layoutScope, props.gestureScope]);
  if (failed) {
    return <div role="region" aria-label={label} data-dock-layout="error" className="h-full w-full">
      <StateMessage tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('stateError')}
        action={<Button size="sm" variant="secondary" onClick={retry}><RotateCw className="size-3.5" aria-hidden />{t('retry')}</Button>} />
    </div>;
  }
  return <div ref={container} role="region" aria-label={label} data-dock-layout data-dock-pointer-move={pointerMove ? '' : undefined} data-dock-narrow={narrow} className={rows && !narrow ? 'relative min-h-0 w-full min-w-0 overflow-clip' : 'relative h-full min-h-0 w-full min-w-0 overflow-hidden'}
    onKeyDownCapture={onKeyDownCapture} onKeyDown={onKeyDown}
    onContextMenu={event => {
      const tab = tabOf(event.target, container.current);
      if (tab && openTabMenu(tab)) event.preventDefault();
    }}
    onClickCapture={event => {
      const root = event.currentTarget;
      const tab = dockTabChoice(event.target, root);
      if (tab) revealDockGroup(tab);
      if (!pointerMove || event.detail === 0) return;
      const { pointerType } = event.nativeEvent as PointerEvent;
      if (pointerType === 'touch' || pointerType === 'pen') movableDockTab(event.target, root)?.focus({ preventScroll: true });
    }}
    onDragStartCapture={event => {
      cancelActivation();
      if (pointerMove && movableDockTab(event.target, container.current)) event.preventDefault();
    }}
    onPointerDownCapture={event => {
      const root = event.currentTarget;
      const tab = dockTabChoice(event.target, root);
      const id = tab?.dataset.tabPanelId;
      if (!id || !canStartPointerPress(event, root)) return;
      const mouse = event.pointerType === 'mouse';
      let activated = false;
      const claimed = pressMove.current?.(event.nativeEvent, nativeEvent => {
        // Reconcile selection and the outside press before the gesture reads the live tab and grid.
        flushSync(() => {
          activate(id);
          if (mouse) floating?.onBeforeGridPress?.(nativeEvent);
        });
        activated = true;
      });
      if (!activated) {
        cancelActivation();
        if (mouse && tab?.draggable && !event.shiftKey && tab.ownerDocument.defaultView?.navigator.userAgent.includes('Firefox/')) {
          deferredActivation.current = requestAnimationFrame(() => {
            deferredActivation.current = undefined;
            if (tabOf(tab, root) && canStartPointerPress(event.nativeEvent, root)) activate(id);
          });
        } else activate(id);
      }
      if (claimed) {
        if (mouse) {
          const content = event.currentTarget.parentElement?.closest<HTMLElement>('[tabindex]');
          // The claimed press suppresses native mouse focus. Carry its modality to the content.
          const mouseFocus = { preventScroll: true, focusVisible: false };
          programmaticFocus(() => content?.focus(mouseFocus), 'interaction');
        }
        event.preventDefault();
        // Keep claimed touch and pen presses from reaching document listeners.
        if (event.pointerType === 'touch' || event.pointerType === 'pen') event.stopPropagation();
      }
    }}>
    <ChunkLoadBoundary key={attempt} onError={onError}>
      <Suspense fallback={<Panel><LoadingBlock rows={6} height={240} /></Panel>}>
        <DockEngine panels={panels} layout={layout} display={display} drawing={drawing} addressLayout={addressLayout} interactive={!narrow && !previewTabs} readOnly={previewTabs !== null} maximizedPanelId={maximized} visible={visible} minPanelSize={minPanelSize}
          onEdit={editDock} onTabSelect={activate} renderTab={renderTab} renderGroupActions={renderGroupActions} renderGroupTabsEnd={renderGroupTabsEnd} tabA11y={tabA11y} separatorLabel={separatorLabel} canDropAt={canDropAt} outside={placedOutside}
          containerRef={container} pointerMove={pointerMove} instanceId={instanceId} mergeChartHead={props.mergeChartHead ?? false} rows={narrow ? undefined : rows} floating={floating} layoutScope={props.layoutScope} scrollScope={props.scrollScope} gestureScope={props.gestureScope} reveal={reveal} />
      </Suspense>
    </ChunkLoadBoundary>
  </div>;
}
