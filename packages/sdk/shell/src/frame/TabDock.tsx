import { Maximize2, Minimize2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { DockLayout, preloadDockEngine, type DockOutside, type DockPanel } from '@ap/components/dock';
import { useI18n } from '@ap/kernel';
import { cellOf, drawnPane, recordPlace, sidePlace, useHostPlatformSelector, type Place } from '@ap/kernel/host';
import { Button, cn, isFocusUnclaimed } from '@ap/ui';
import { activateInTree, effectiveTree, fromDockTree, groupsOf, splitExceedsCap, toDockTree } from '../board/boardDockTree';
import type { LayoutNode, Sheet } from '../board/boardModel';
import { SHELL_MESSAGES } from '../messages';
import { PartName } from '../tabs/PartName';
import { tabNames } from '../tabs/tabNames';
import { tabsText } from '../tabs/text';
import { enlargedPanel, frameCardBox, MIN_PANEL_SIZE, type draw } from './tabDrawing';
import type { PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE, paneElementId } from './sideSplit';

export { dockHeight, draw, drawPicture, fitPicture, refit, showPicture } from './tabDrawing';

/** Reveal a pane horizontally without touching its scroll position or any other ancestor. */
export function revealPane(area: HTMLElement, pane: HTMLElement, focused: Element = pane) {
  if (area.scrollWidth <= area.clientWidth || pane.hidden) return;
  const room = area.clientWidth;
  const card = pane.getBoundingClientRect();
  if (card.width === 0) return;
  const { left, right, width } = card.width > room && focused !== pane ? focused.getBoundingClientRect() : card;
  if (width === 0) return;
  const start = area.getBoundingClientRect().left + area.clientLeft;
  const end = start + room;
  if (width > room) {
    // Keep any visible part of an oversized target. Otherwise show its nearest edge.
    if (right <= start) area.scrollLeft += Math.floor(right - end);
    else if (left >= end) area.scrollLeft += Math.ceil(left - start);
  } else if (left <= start - 1) area.scrollLeft += Math.floor(left - start);
  else if (right >= end + 1) area.scrollLeft += Math.ceil(right - end);
}

export function needsConfirmation(sheet: Sheet, pane: string) {
  const base = effectiveTree(sheet);
  return activateInTree(base, pane === MAIN_PANE ? sheet.panes[0].id : pane) !== base;
}

type Drawing = {
  sheet: Sheet | null;
  ids: readonly string[];
  requested: string | null;
  working: string;
  layout: ReturnType<typeof draw>;
};

/** The dock engine must be ready before the frame can show a dock drawing. */
export const ready = preloadDockEngine;
const TEXT = {
  ko: { panes: '한 탭의 화면', between: (a: string, b: string) => `${a} · ${b} 크기 조절` },
  en: { panes: 'Screens of this tab', between: (a: string, b: string) => `Resize ${a} and ${b}` },
};

/**
 * A card over the place that the dock gives its pane (`TabDock` sets the variables). While a tab is dragged the pointer goes through to the dock. The
 * close button stands on the line of the maximize button, which a head of one line has higher than a title line. */
const PLACED_CARD = 'absolute left-(--pane-left) top-(--pane-top) z-1 isolate h-(--pane-height) w-(--pane-width) group-has-data-dock-dragging/panes:pointer-events-none has-[[data-workspace-query-row]+[data-page-head-corner]]:[&_[data-pane-close]]:top-1';
/** Alone in its group the card covers the tab too, but for its handle at the top left corner, and the head makes room for that. */
const LONE_CARD = '[clip-path:polygon(evenodd,-6px_-6px,calc(100%+6px)_-6px,calc(100%+6px)_calc(100%+6px),-6px_calc(100%+6px),-6px_-6px,9px_9px,27px_9px,27px_33px,9px_33px,9px_9px,-6px_-6px)] [&_[data-workspace-query-row]_[data-platform-page-title]]:ml-4 [&_header:has([data-platform-page-title])]:pl-8';
/** Under the tabs of a group, whose frame has the border and the working mark. */
const GROUPED_CARD = 'rounded-t-none border-0 data-[working=true]:ring-0';
export const placedCard = (lone: boolean | undefined) => cn(PLACED_CARD, lone ? LONE_CARD : GROUPED_CARD);

/** The other panes of `node`, the nearest to `id` first: of its group, then of the groups beside it, those that follow it first. */
function nearestTo(node: LayoutNode, id: string): string[] {
  const parts = node.type === 'group' ? node.panes.map(pane => [pane]) : node.children.map(child => groupsOf(child).flatMap(({ panes }) => panes));
  const at = parts.findIndex(panes => panes.includes(id));
  if (at === -1) return [];
  return [...node.type === 'group' ? [] : nearestTo(node.children[at], id), ...parts.flatMap((_, i) => [...parts[at + i + 1] ?? [], ...parts[at - i - 1] ?? []])];
}

export type DockHeir = (first: string | undefined, places: PanePlaces) => string | undefined;

/** Find the visible pane in the nearest group that survived the departure. */
function dockHeir(ids: readonly string[], first: string, firstId: string | undefined): DockHeir {
  const records = ids.map(id => recordPlace(firstId, id === first ? 'main' : sidePlace(id)));
  return (nextFirst, places) => {
    const front = Object.keys(places).filter(pane => places[pane].visible);
    for (const record of records) {
      const pane = drawnPane(record, nextFirst, id => places[id] !== undefined);
      if (pane === undefined) continue;
      const place = places[pane];
      const heir = front.find(id => id === pane || (place?.group !== undefined && place.group === places[id].group));
      if (heir !== undefined) return heir;
    }
    return front[0];
  };
}

/** Maximizes `pane`, or puts it back. Its page draws it, and draws another one where its head changes its form, before or as this one goes: the focus moves to that. */
export function PaneSizeButton({ pane, on, onMaximized }: { pane: string; on: boolean; onMaximized: (pane: string | null) => void }) {
  const { lang } = useI18n();
  const name = SHELL_MESSAGES[on ? 'paneRestore' : 'paneMaximize'][lang];
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = button.current;
    return () => {
      if (element !== document.activeElement) return;
      queueMicrotask(() => {
        if (isFocusUnclaimed()) document.getElementById(paneElementId(pane))?.querySelector<HTMLElement>('[data-pane-maximize]')?.focus({ preventScroll: true });
      });
    };
  }, [pane]);
  return <Button ref={button} type="button" variant="ghost" size="icon-sm" data-pane-maximize aria-label={name} title={name} onClick={event => {
    event.currentTarget.focus({ preventScroll: true });
    onMaximized(on ? null : pane);
  }}>
    {on ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}</Button>;
}

export function sizeButton({ layout }: Drawing, change: (cells: readonly string[] | null) => void) {
  if (layout.narrow || groupsOf(layout.tree).length < 2) return null;
  return (pane: string) => <PaneSizeButton pane={pane}
    on={layout.enlarged?.includes(cellOf(pane === MAIN_PANE ? layout.firstPaneId : pane)) ?? false}
    onMaximized={next => {
      const group = groupsOf(layout.tree).find(({ panes }) => panes.includes(next === MAIN_PANE ? layout.firstPaneId : next ?? ''));
      change(group ? group.panes.map(cellOf) : null);
    }} />;
}

/**
 * The arrangement of a tab's panes: groups, tabs and the handles between them. The screens stand after it in the page and never move there: each card
 * follows the same drawing. The dock sends user edits back to the frame.
 */
export function TabDock({ tab, shownTab, drawing, firstId, firstCloseReason, menus, working, hidden, restoreFocus, onMaximized, onArrange, onWork, onClose, onShown, onFocusLeft }: {
  /** The tab this draws, for as long as it is mounted, and the one that the page has shown since its last commit. */
  tab: string | null; shownTab: RefObject<string | null>;
  drawing: Drawing;
  firstId?: string;
  firstCloseReason?: string;
  menus: readonly { pane: string; menuId: string }[];
  working: string; hidden: boolean;
  restoreFocus: RefObject<string | null>;
  onMaximized: (cells: readonly string[] | null) => void;
  onArrange: ((tab: string | null, tree: LayoutNode) => void) | undefined;
  onWork: (pane: string) => void;
  /** `onWritten` runs once the close is accepted and in the address. */
  onClose: (pane: string, onWritten?: () => void) => void;
  onShown?: () => void;
  onFocusLeft?: (heir: DockHeir) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { onShown?.(); });
  const { lang, tx } = useI18n();
  const text = TEXT[lang];
  const { registry, canOpen } = useHostPlatformSelector(({ registry, canOpen }) => ({ registry, canOpen }), 'shallow');
  const { sheet, layout: { tree, narrow, enlarged, places, firstPaneId: first }, requested } = drawing;
  const idOf = (pane: string) => pane === MAIN_PANE ? first : pane;
  const ids = sheet ? sheet.panes.map(({ id }) => id) : drawing.ids.map(idOf);
  const arrange = (next: LayoutNode) => onArrange?.(sheet?.id ?? tab, next);
  // Each pane is named as a tab of its own among the others of this tab. Without a list only the menus are known.
  const [copies] = useState(() => new Map<string, number>());
  const names = useMemo(() => tabNames(registry, sheet?.panes.flatMap(pane => (pane.screen ? [{ ...sheet, id: pane.id, name: '', panes: [pane] }] : [])) ?? [], copies, { lang, tx, unknown: tabsText(lang).unknown, canOpen }),
    [registry, canOpen, sheet, copies, lang, tx]);
  const menuNames = new Map(menus.map(({ pane, menuId }) => [idOf(pane), registry.has(menuId) ? tx(registry.menuById(menuId).label) : menuId]));
  const fullOf = (id: string) => names.get(id)?.full ?? menuNames.get(id) ?? id;
  const nameOf = ([id = '']: readonly string[]) => { const name = names.get(id); return name ? [name.title, name.parts[0]?.place, name.parts[0]?.period, name.copy].filter(Boolean).join(' ') : menuNames.get(id) ?? ''; };

  const canMaximize = !narrow && groupsOf(tree).length > 1;
  const maximized = enlargedPanel(tree, enlarged);
  // Runs after the dock's own effect, which gives a lost focus, and one in the dock, to the pane's tab.
  useEffect(() => {
    const pane = restoreFocus.current;
    restoreFocus.current = null;
    if (pane === null || maximized !== null || !canMaximize) return;
    const card = document.getElementById(paneElementId(pane === first ? MAIN_PANE : pane));
    const button = card?.querySelector<HTMLElement>('[data-pane-maximize]');
    const area = root.current?.parentElement;
    button?.focus({ preventScroll: true });
    if (area && card && button && document.activeElement === button) revealPane(area, card, button);
  }, [maximized, canMaximize, first, restoreFocus]);
  const canArrange = onArrange !== undefined;
  const outside = useMemo<DockOutside>(() => {
    const paneOf = (id: string) => id === first ? MAIN_PANE : id;
    return {
      elementId: id => paneElementId(paneOf(id)),
      onPlaces: places => {
        if (hidden || !canArrange) return;
        for (const { panelId, left, top, width, height, visible } of places) {
          const card = document.getElementById(paneElementId(paneOf(panelId)));
          if (!card || !visible || width === 0) continue;
          for (const [name, px] of Object.entries(frameCardBox({ left, top, width, height }))) {
            card.style.setProperty(`--pane-${name}`, `${px}px`);
          }
        }
      },
    };
  }, [first, hidden, canArrange]);

  /** The pane that Delete on its tab has closed, from the write of its close until its focus is given on. A refused close never gets here. */
  const closing = useRef<{ record: Place; heir: DockHeir } | null>(null);
  const isShown = useCallback(() => shownTab.current === tab, [shownTab, tab]);
  const drawn = useRef({ tree, first, firstId });
  // After the dock's own recovery, which knows no place for a tab that is gone and takes the first group.
  useLayoutEffect(() => {
    const closed = closing.current;
    if (!closed || drawnPane(closed.record, firstId, id => ids.includes(id)) !== undefined) return;
    closing.current = null;
    if (!isFocusUnclaimed() && !root.current?.contains(document.activeElement)) return;
    const pane = closed.heir(firstId, places);
    if (pane === undefined) return;
    const heir = [...root.current?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []]
      .find(tab => tab.dataset.tabPanelId === idOf(pane));
    heir?.focus({ preventScroll: true });
    if (document.activeElement === heir) onWork(pane);
  });
  useLayoutEffect(() => { drawn.current = { tree, first, firstId }; });
  // The dock can go while the tab stays, as when Delete leaves a plain pair: the focus on the tab of a pane then moves to the nearest pane that is left.
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      const at = document.activeElement;
      // A question about the pane has had the focus since Delete, so its tab does not.
      const panelId = el?.contains(at) ? at?.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId : undefined;
      const { tree, first, firstId } = drawn.current;
      const separator = el?.contains(at) ? at?.closest('[data-dock-separator]') : null;
      const controls = separator?.getAttribute('aria-controls')?.split(' ');
      const preferred = panelId !== undefined ? [panelId, ...nearestTo(tree, panelId)]
        : controls?.flatMap(control => groupsOf(tree).flatMap(group =>
          group.panes.filter(id => paneElementId(id === first ? MAIN_PANE : id) === control)));
      const heir = closing.current?.heir ?? (preferred && dockHeir(preferred, first, firstId));
      if (heir) queueMicrotask(() => {
        if (isShown() && isFocusUnclaimed()) onFocusLeft?.(heir);
      });
    };
  }, [isShown, onFocusLeft]);

  return <div ref={root} data-pane-dock hidden={hidden} inert={hidden}
    style={drawing.layout.scrolls ? { '--pane-dock-width': `${drawing.layout.width}px` } as CSSProperties : undefined}
    className={cn('absolute inset-2', hidden && 'hidden', drawing.layout.scrolls && 'w-(--pane-dock-width)',
    // The floor shows between the groups, whose frames look like the cards.
    '[&_.ap-dock]:bg-transparent! [&_.dv-groupview]:rounded-lg! [&_.dv-groupview]:border-border-pane! [&_.dv-groupview]:shadow-none!',
    '[&_.dv-groupview:has([data-pane-working])]:border-accent-primary! [&_.dv-groupview:has([data-pane-working])]:ring-1 [&_.dv-groupview:has([data-pane-working])]:ring-accent-primary',
    // Of the tab of a lone pane only the handle is to be seen, so the focus ring goes around that; the card shows the name.
    '[&_.dv-single-tab_[data-pane-tab]]:sr-only',
    '[&_.dv-single-tab_.dv-tab:focus-visible]:outline-none! [&_.dv-single-tab_.dv-tab:focus-visible_[data-dock-title]]:outline-2 [&_.dv-single-tab_.dv-tab:focus-visible_[data-dock-title]]:-outline-offset-2 [&_.dv-single-tab_.dv-tab:focus-visible_[data-dock-title]]:outline-focus-ring',
    // Over the cards while a tab is dragged, with nothing of it but the places to drop on.
    'has-data-dock-dragging:z-5 has-data-dock-dragging:[&_.dv-groupview]:border-transparent! has-data-dock-dragging:[&_.dv-groupview]:bg-transparent! has-data-dock-dragging:[&_.dv-single-tab]:border-transparent! has-data-dock-dragging:[&_.dv-single-tab]:bg-transparent! has-data-dock-dragging:[&_.dv-single-tab_[data-dock-title]]:bg-transparent!')}>
    <DockLayout
      panels={ids.map((id): DockPanel => ({ id, title: fullOf(id), render: () => null }))} layout={toDockTree(tree)} label={text.panes} outside={outside}
      onLayoutChange={next => { arrange(fromDockTree(next)); }}
      onActivate={id => { arrange(activateInTree(tree, id)); onWork(id === first ? MAIN_PANE : id); }}
      onPanelDelete={id => {
        const pane = id === first ? MAIN_PANE : id;
        onClose(pane, () => {
          closing.current = {
            record: recordPlace(firstId, pane === MAIN_PANE ? 'main' : sidePlace(pane)),
            heir: dockHeir(nearestTo(tree, id), first, firstId),
          };
        });
      }}
      maximizedPanelId={maximized} onMaximizedChange={id => {
        const group = groupsOf(tree).find(({ panes }) => id !== null && panes.includes(id));
        onMaximized(group ? group.panes.map(cellOf) : null);
      }}
      renderTab={id => {
        const name = names.get(id);
        return <span data-pane-tab data-pane-working={id === idOf(working) ? '' : undefined} title={fullOf(id)} className="flex min-w-0 items-center gap-1.5">
          {name ? name.parts.map((part, at) => <PartName key={at} part={part} width="max-w-40" />) : <span className="max-w-40 truncate">{menuNames.get(id)}</span>}
          {name?.copy && <span className="shrink-0 text-caption font-normal text-text-muted">{name.copy}</span>}
        </span>;
      }}
      separatorLabel={({ before, after }) => text.between(nameOf(before), nameOf(after))}
      currentPanelId={idOf(requested !== null && ids.includes(idOf(requested)) ? requested : drawing.working)}
      tabA11y={id => id === first && firstCloseReason ? { description: firstCloseReason } : { keyShortcuts: 'Delete' }}
      canDropAt={({ panelId, position }) => !splitExceedsCap(tree, panelId, position)}
      minPanelSize={MIN_PANEL_SIZE} narrow={narrow} />
  </div>;
}
