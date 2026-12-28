import { Maximize2, Minimize2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DockLayout, preloadDockEngine, type DockOutside, type DockPanel } from '@ap/components/dock';
import { useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button, cn } from '@ap/ui';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupsOf, splitExceedsCap, toDockTree } from '../board/boardDockTree';
import type { LayoutNode, Sheet } from '../board/boardModel';
import { GRID_GAP, PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';
import { SHELL_MESSAGES } from '../messages';
import type { PanePlaces } from '../tabs/menuPick';
import { PartName } from '../tabs/PartName';
import { tabNames } from '../tabs/tabNames';
import { tabsText } from '../tabs/text';
import { GAP, MAIN_PANE, paneElementId } from './sideSplit';

/** The dock's engine, without which a first drawing would have no places to tell. */
export const ready = preloadDockEngine;
/** Below this width the dock puts every pane in one group: two panes at their narrowest and the space between them. */
const STACK_BELOW = 2 * PANE_MIN_WIDTH + GRID_GAP;
const MIN_PANEL_SIZE = { width: PANE_MIN_WIDTH, height: PANE_HEADER_HEIGHT + PANE_BODY_MIN_HEIGHT };
const TEXT = {
  ko: { panes: '한 탭의 화면', between: (a: string, b: string) => `${a} · ${b} 크기 조절` },
  en: { panes: 'Screens of this tab', between: (a: string, b: string) => `Resize ${a} and ${b}` },
};

/**
 * A card over the place that the dock gives its pane (`TabDock` sets the variables). While a tab is dragged the pointer goes through to the dock. The
 * close button stands on the line of the maximize button, which a head of one line has higher than a title line. */
const PLACED_CARD = 'absolute left-(--pane-left) top-(--pane-top) z-1 isolate h-(--pane-height) w-(--pane-width) group-has-data-dock-dragging/panes:pointer-events-none has-[[data-workspace-query-row]+[data-page-head-corner]]:[&>button]:top-1';
/** Alone in its group the card covers the tab too, but for its handle at the top left corner, and the head makes room for that. */
const LONE_CARD = '[clip-path:polygon(evenodd,-6px_-6px,calc(100%+6px)_-6px,calc(100%+6px)_calc(100%+6px),-6px_calc(100%+6px),-6px_-6px,9px_9px,27px_9px,27px_33px,9px_33px,9px_9px,-6px_-6px)] [&_[data-workspace-query-row]_[data-platform-page-title]]:ml-4 [&_header:has([data-platform-page-title])]:pl-8';
/** Under the tabs of a group, whose frame has the border and the working mark. */
const GROUPED_CARD = 'rounded-t-none border-0 data-[working=true]:ring-0';
export const placedCard = (lone: boolean | undefined) => cn(PLACED_CARD, lone ? LONE_CARD : GROUPED_CARD);

/** The enlarged group: its panes, and the arrangement they were in. */
type Enlarged = { tree: LayoutNode; panes: readonly string[] };
const panesOf = (tree: LayoutNode) => groupsOf(tree).flatMap(({ panes }) => panes);
/** An arrangement without its sizes and the tabs in front, with the pane `from` called `to`. */
const shapeOf = (tree: LayoutNode, from?: string, to?: string) => JSON.stringify(tree, (key, value: unknown) => (key === 'active' || key === 'sizes' ? undefined : value === from ? to : value));
/**
 * The enlarged group in the arrangement `tree`: the one that still has one of its panes, or the one in its place when its only pane was replaced by another
 * and nothing else changed. Null when it is gone, or only one group is left. The same object while the arrangement is the same.
 */
function followEnlarged(was: Enlarged, tree: LayoutNode): Enlarged | null {
  if (JSON.stringify(was.tree) === JSON.stringify(tree)) return was;
  const groups = groupsOf(tree);
  if (groups.length < 2) return null;
  const [before, now] = [panesOf(was.tree), panesOf(tree)];
  const [gone, came] = [before.filter(id => !now.includes(id)), now.filter(id => !before.includes(id))];
  const replaced = gone.length === 1 && came.length === 1 && was.panes.length === 1 && was.panes[0] === gone[0] && shapeOf(was.tree, gone[0], came[0]) === shapeOf(tree);
  const group = groups.find(({ panes }) => panes.some(id => was.panes.includes(id) || (replaced && id === came[0])));
  return group ? { tree, panes: group.panes } : null;
}

/** The other panes of `node`, the nearest to `id` first: of its group, then of the groups beside it, those that follow it first. */
function nearestTo(node: LayoutNode, id: string): string[] {
  const parts = node.type === 'group' ? node.panes.map(pane => [pane]) : node.children.map(child => groupsOf(child).flatMap(({ panes }) => panes));
  const at = parts.findIndex(panes => panes.includes(id));
  if (at === -1) return [];
  return [...node.type === 'group' ? [] : nearestTo(node.children[at], id), ...parts.flatMap((_, i) => [...parts[at + i + 1] ?? [], ...parts[at - i - 1] ?? []])];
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
        if (document.activeElement === document.body) document.getElementById(paneElementId(pane))?.querySelector<HTMLElement>('[data-pane-maximize]')?.focus({ preventScroll: true });
      });
    };
  }, [pane]);
  return <Button ref={button} type="button" variant="ghost" size="icon-sm" data-pane-maximize aria-label={name} title={name} onClick={() => { onMaximized(on ? null : pane); }}>
    {on ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}</Button>;
}

/**
 * The arrangement of a tab's panes: groups, tabs and the handles between them. The screens stand after it in the page and never move there: each card
 * follows the place that this gives its pane. `sheet` is null without a tab list, and the arrangement then lasts as long as this is drawn.
 */
export function TabDock({ tab, shownTab, area, sheet, menus, working, hidden, wanted, onPlaces, onCorner, onArrange, onWork, onClose }: {
  /** The tab this draws, for as long as it is mounted, and the one that the page has shown since its last commit. */
  tab: string | null; shownTab: RefObject<string | null>;
  /** The box that the panes share. */
  area: RefObject<HTMLElement | null>;
  sheet: Sheet | null;
  /** The menu of each pane, the first screen (`MAIN_PANE`) first. */
  menus: readonly { pane: string; menuId: string }[];
  working: string; hidden: boolean;
  /** A pane that is asked for (`usePanes`): in front from now on, until it has the focus or the request ends. */
  wanted: string | null;
  onPlaces: (places: PanePlaces) => void;
  /** Tells what draws the maximize button at the end of a page's head, null while no pane can be maximized. */
  onCorner: (corner: ((pane: string) => ReactNode) | null) => void;
  onArrange: (tree: LayoutNode) => void;
  onWork: (pane: string) => void;
  /** `onWritten` runs once the close is accepted and in the address. */
  onClose: (pane: string, onWritten?: () => void) => void;
}) {
  const { lang, tx } = useI18n();
  const text = TEXT[lang];
  const { registry, canOpen } = useHostPlatformSelector(({ registry, canOpen }) => ({ registry, canOpen }), 'shallow');
  // The list calls the first pane by an id of its own.
  const first = sheet?.panes[0].id ?? 'main';
  const idOf = (pane: string) => (pane === MAIN_PANE ? first : pane);
  const ids = menus.map(({ pane }) => idOf(pane));
  const [own, setOwn] = useState<LayoutNode | null>(null);
  const ownFits = own !== null && JSON.stringify(groupsOf(own).flatMap(({ panes }) => panes).sort()) === JSON.stringify([...ids].sort());
  const tree = sheet ? effectiveTree(sheet) : own && ownFits ? own : defaultTree(ids);
  const arrange = sheet ? onArrange : setOwn;
  // Each pane is named as a tab of its own among the others of this tab. Without a list only the menus are known.
  const [copies] = useState(() => new Map<string, number>());
  const names = useMemo(() => tabNames(registry, sheet?.panes.flatMap(pane => (pane.screen ? [{ ...sheet, id: pane.id, name: '', panes: [pane] }] : [])) ?? [], copies, { lang, tx, unknown: tabsText(lang).unknown, canOpen }),
    [registry, canOpen, sheet, copies, lang, tx]);
  const menuNames = new Map(menus.map(({ pane, menuId }) => [idOf(pane), registry.has(menuId) ? tx(registry.menuById(menuId).label) : menuId]));
  const fullOf = (id: string) => names.get(id)?.full ?? menuNames.get(id) ?? id;
  const nameOf = ([id = '']: readonly string[]) => { const name = names.get(id); return name ? [name.title, name.parts[0]?.place, name.parts[0]?.period, name.copy].filter(Boolean).join(' ') : menuNames.get(id) ?? ''; };

  // It belongs to the window and to this showing of the tab: no history step and no layout keeps it. The group is enlarged, not one pane of it: another one
  // can come to its front, or take the place of one that Back replaces.
  const [kept, setEnlarged] = useState<Enlarged | null>(null);
  const width = useElementWidth(area, !hidden);
  const wide = !(width > 0 && width < STACK_BELOW);
  const enlarged = wide && kept ? followEnlarged(kept, tree) : null;
  if (kept !== enlarged) setEnlarged(enlarged);
  const canMaximize = wide && groupsOf(tree).length > 1;
  /** The pane in front of the enlarged group, by the id of the list. */
  const maximized = enlarged && (groupsOf(tree).find(({ panes }) => panes.includes(enlarged.panes[0]))?.active ?? null);
  /** The person has ended the maximize, with Escape or the button. */
  const restored = useRef(false);
  const latest = useRef({ tree, first });
  useLayoutEffect(() => { latest.current = { tree, first }; });
  const maximize = useCallback((pane: string | null) => {
    restored.current = pane === null;
    const { tree, first } = latest.current;
    const id = pane === MAIN_PANE ? first : pane;
    const group = id === null ? undefined : groupsOf(tree).find(({ panes }) => panes.includes(id));
    setEnlarged(group ? { tree, panes: group.panes } : null);
  }, []);
  useLayoutEffect(() => {
    onCorner(canMaximize ? pane => <PaneSizeButton pane={pane} on={enlarged?.panes.includes(pane === MAIN_PANE ? first : pane) ?? false} onMaximized={maximize} /> : null);
  }, [canMaximize, enlarged, first, maximize, onCorner]);
  useLayoutEffect(() => () => { onCorner(null); }, [onCorner]);
  const was = useRef<string | null>(null);
  // Runs after the dock's own effect, which gives a lost focus, and one in the dock, to the pane's tab.
  useEffect(() => {
    const before = was.current;
    was.current = maximized;
    if (before === null || maximized !== null) return;
    const byPerson = restored.current;
    restored.current = false;
    if (!byPerson && document.activeElement !== document.body) return;
    const card = document.getElementById(paneElementId(before === first ? MAIN_PANE : before));
    ((byPerson && canMaximize && card?.querySelector<HTMLElement>('[data-pane-maximize]')) || card)?.focus({ preventScroll: true });
  }, [maximized, canMaximize, first]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `ids`, `idOf` and `tree` are new on every render, and neither call is made again once the pane is in front
  useLayoutEffect(() => {
    if (wanted === null || !ids.includes(idOf(wanted))) return;
    if (enlarged && !enlarged.panes.includes(idOf(wanted))) setEnlarged(null);
    const fronted = activateInTree(tree, idOf(wanted));
    if (fronted !== tree) arrange(fronted);
  });

  const outside = useMemo<DockOutside>(() => {
    const paneOf = (id: string) => (id === first ? MAIN_PANE : id);
    return {
      elementId: id => paneElementId(paneOf(id)),
      onPlaces: places => {
        // Under a review the dock has no size to tell, and the cards keep the last one.
        if (hidden) return;
        for (const { panelId, left, top, width, height, visible } of places) {
          const card = document.getElementById(paneElementId(paneOf(panelId)));
          if (!card || !visible) continue;
          // Before the classes that read them: a card that is for a moment as high as its content loses where it was scrolled to.
          const box = { left: left + GAP, top: top + GAP, width, height };
          for (const [name, px] of Object.entries(box)) card.style.setProperty(`--pane-${name}`, `${px}px`);
        }
        onPlaces(Object.fromEntries(places.map(({ panelId, visible, lone }) => [paneOf(panelId), { visible, lone }])));
      },
    };
  }, [first, hidden, onPlaces]);

  const root = useRef<HTMLDivElement>(null);
  /** The pane that Delete on its tab has closed, from the write of its close until its focus is given on. A refused close never gets here. */
  const closing = useRef<string | null>(null);
  const isShown = useCallback(() => shownTab.current === tab, [shownTab, tab]);
  const drawn = useRef({ tree, first });
  // After the dock's own recovery, which knows no place for a tab that is gone and takes the first group.
  useLayoutEffect(() => {
    const gone = closing.current;
    if (gone === null || ids.includes(gone)) return;
    closing.current = null;
    if (document.activeElement !== document.body && !root.current?.contains(document.activeElement)) return;
    const next = nearestTo(drawn.current.tree, gone).find(id => ids.includes(id));
    const tabs = [...root.current?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []];
    const tab = tabs.find(({ dataset }) => dataset.tabPanelId === next);
    // The one its group shows. The closed tab can still be drawn, and selected.
    const shown = tabs.find(one => one.getAttribute('aria-selected') === 'true' && one.dataset.tabPanelId !== gone && one.closest('[role="tablist"]') === tab?.closest('[role="tablist"]'));
    (shown ?? tab)?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => { drawn.current = { tree, first }; });
  // The dock can go while the tab stays, as when Delete leaves a plain pair: the focus on the tab of a pane then moves to the nearest pane that is left.
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      const at = document.activeElement;
      // A question about the pane has had the focus since Delete, so its tab does not.
      const panelId = (el?.contains(at) ? at?.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId : closing.current) ?? undefined;
      const { tree, first } = drawn.current;
      if (panelId !== undefined) queueMicrotask(() => {
        if (!isShown() || document.activeElement !== document.body) return;
        [panelId, ...nearestTo(tree, panelId)].map(id => document.getElementById(paneElementId(id === first ? MAIN_PANE : id))).find(card => card !== null)?.focus({ preventScroll: true });
      });
    };
  }, [isShown]);

  return <div ref={root} data-pane-dock hidden={hidden} inert={hidden} className={cn('absolute inset-2', hidden && 'hidden',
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
        if (id === first) return;
        onClose(id, () => { closing.current = id; });
      }}
      maximizedPanelId={maximized} onMaximizedChange={id => { maximize(id === first ? MAIN_PANE : id); }}
      renderTab={id => {
        const name = names.get(id);
        return <span data-pane-tab data-pane-working={id === idOf(working) ? '' : undefined} title={fullOf(id)} className="flex min-w-0 items-center gap-1.5">
          {name ? name.parts.map((part, at) => <PartName key={at} part={part} width="max-w-40" />) : <span className="max-w-40 truncate">{menuNames.get(id)}</span>}
          {name?.copy && <span className="shrink-0 text-caption font-normal text-text-muted">{name.copy}</span>}
        </span>;
      }}
      separatorLabel={({ before, after }) => text.between(nameOf(before), nameOf(after))}
      currentPanelId={idOf(wanted !== null && ids.includes(idOf(wanted)) ? wanted : working)} tabA11y={id => (id === first ? undefined : { keyShortcuts: 'Delete' })}
      canDropAt={({ panelId, position }) => !splitExceedsCap(tree, panelId, position)}
      minPanelSize={MIN_PANEL_SIZE} stackBelow={STACK_BELOW} />
  </div>;
}
