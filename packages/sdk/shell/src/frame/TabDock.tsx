import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DockLayout, preloadDockEngine, type DockOutside, type DockPanel } from '@ap/components/dock';
import { useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { cn } from '@ap/ui';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupsOf, splitExceedsCap, toDockTree } from '../board/boardDockTree';
import type { LayoutNode, Sheet } from '../board/boardModel';
import { PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH } from '../board/layout';
import { GAP, MAIN_PANE, paneElementId } from './sideSplit';
import { STACK_BELOW, type PanePlace } from './usePanes';

/** The dock's engine, without which a first drawing would have no places to tell. */
export const ready = preloadDockEngine;
const MIN_PANEL_SIZE = { width: PANE_MIN_WIDTH, height: PANE_HEADER_HEIGHT + PANE_BODY_MIN_HEIGHT };
const TEXT = {
  ko: { panes: '한 탭의 화면', between: (a: string, b: string) => `${a} · ${b} 크기 조절` },
  en: { panes: 'Screens of this tab', between: (a: string, b: string) => `Resize ${a} and ${b}` },
};

/**
 * The arrangement of a tab's panes: groups, tabs and the handles between them. The screens stand after it in the page and never move there: each card
 * follows the place that this gives its pane. `sheet` is null without a tab list, and the arrangement then lasts as long as this is drawn.
 */
export function TabDock({ sheet, menus, working, hidden, maximized, onMaximized, onPlaces, onArrange, onWork, onClose, onFocusLost }: {
  sheet: Sheet | null;
  /** The menu of each pane, the first screen (`MAIN_PANE`) first. */
  menus: readonly { pane: string; menuId: string }[];
  working: string; hidden: boolean; maximized: string | null;
  onMaximized: (pane: string | null) => void;
  /** `several`: there is more than one group, also while one is maximized. */
  onPlaces: (places: Readonly<Record<string, PanePlace>>, several: boolean) => void;
  onArrange: (tree: LayoutNode) => void;
  onWork: (pane: string) => void;
  onClose: (pane: string) => void;
  onFocusLost?: (pane: string) => void;
}) {
  const { lang, tx } = useI18n();
  const text = TEXT[lang];
  const registry = useHostPlatformSelector(platform => platform.registry);
  // The list calls the first pane by an id of its own.
  const first = sheet?.panes[0].id ?? 'main';
  const idOf = (pane: string) => (pane === MAIN_PANE ? first : pane);
  const ids = menus.map(({ pane }) => idOf(pane));
  const [own, setOwn] = useState<LayoutNode | null>(null);
  const ownFits = own !== null && JSON.stringify(groupsOf(own).flatMap(({ panes }) => panes).sort()) === JSON.stringify([...ids].sort());
  const tree = sheet ? effectiveTree(sheet) : own && ownFits ? own : defaultTree(ids);
  const arrange = sheet ? onArrange : setOwn;
  const names = new Map(menus.map(({ pane, menuId }) => {
    const menu = registry.menus.find(({ id }) => id === menuId);
    return [idOf(pane), menu ? tx(menu.label) : menuId];
  }));
  const nameOf = (ids: readonly string[]) => names.get(ids[0] ?? '') ?? '';

  const several = groupsOf(tree).length > 1;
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
        onPlaces(Object.fromEntries(places.map(({ panelId, visible, lone }) => [paneOf(panelId), { visible, lone }])), several);
      },
    };
  }, [first, hidden, several, onPlaces]);

  const root = useRef<HTMLDivElement>(null);
  const focusLost = useRef(onFocusLost);
  const firstRef = useRef(first);
  useLayoutEffect(() => {
    focusLost.current = onFocusLost;
    firstRef.current = first;
  }, [onFocusLost, first]);
  // Before React detaches the dock, record which dock tab held focus so the host can hand it to the surviving pane.
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      const at = document.activeElement;
      if (!(at instanceof HTMLElement) || !el?.contains(at)) return;
      const panelId = at.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId;
      if (panelId !== undefined) focusLost.current?.(panelId === firstRef.current ? MAIN_PANE : panelId);
    };
  }, []);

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
      panels={ids.map((id): DockPanel => ({ id, title: names.get(id) ?? id, render: () => null }))} layout={toDockTree(tree)} label={text.panes} outside={outside}
      onLayoutChange={next => { arrange(fromDockTree(next)); }}
      onActivate={id => { arrange(activateInTree(tree, id)); onWork(id === first ? MAIN_PANE : id); }}
      onPanelDelete={id => { if (id !== first) onClose(id); }}
      maximizedPanelId={maximized === null ? null : idOf(maximized)} onMaximizedChange={id => { onMaximized(id === null || id !== first ? id : MAIN_PANE); }}
      renderTab={id => <span data-pane-tab data-pane-working={id === idOf(working) ? '' : undefined} title={names.get(id)} className="min-w-0 max-w-40 truncate">{names.get(id)}</span>}
      separatorLabel={({ before, after }) => text.between(nameOf(before), nameOf(after))}
      currentPanelId={idOf(working)} tabA11y={id => (id === first ? undefined : { keyShortcuts: 'Delete' })}
      canDropAt={({ panelId, position }) => !splitExceedsCap(tree, panelId, position)}
      minPanelSize={MIN_PANEL_SIZE} stackBelow={STACK_BELOW} />
  </div>;
}
