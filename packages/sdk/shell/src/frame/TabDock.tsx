import { Maximize2, Minimize2 } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DockLayout, preloadDockEngine, type DockOutside, type DockPanel } from '@ap/components/dock';
import { useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button, cn } from '@ap/ui';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupsOf, splitExceedsCap, toDockTree } from '../board/boardDockTree';
import type { LayoutNode, Sheet } from '../board/boardModel';
import { PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH } from '../board/layout';
import { SHELL_MESSAGES } from '../messages';
import { PartName } from '../tabs/PartName';
import { tabNames } from '../tabs/tabNames';
import { tabsText } from '../tabs/text';
import { GAP, MAIN_PANE, paneElementId } from './sideSplit';
import { STACK_BELOW, type PanePlace } from './usePanes';

/** The dock's engine, without which a first drawing would have no places to tell. */
export const ready = preloadDockEngine;
const MIN_PANEL_SIZE = { width: PANE_MIN_WIDTH, height: PANE_HEADER_HEIGHT + PANE_BODY_MIN_HEIGHT };
const TEXT = {
  ko: { panes: '한 탭의 화면', between: (a: string, b: string) => `${a} · ${b} 크기 조절` },
  en: { panes: 'Screens of this tab', between: (a: string, b: string) => `Resize ${a} and ${b}` },
};

const toId = (sheet: Sheet, pane: string) => (pane === MAIN_PANE ? sheet.panes[0].id : pane);
/** The arrangement of `sheet` with `pane` in front in its group; null where it is so already. */
export function withInFront(sheet: Sheet, pane: string): LayoutNode | null {
  const tree = effectiveTree(sheet);
  const next = activateInTree(tree, toId(sheet, pane));
  return next === tree ? null : next;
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
  /** The dock went away with the focus on the tab of a pane: that pane and the ones `nearest` to it. */
  onFocusLost: (nearest: readonly string[]) => void;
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
  const drawn = useRef({ onFocusLost, tree, first });
  useLayoutEffect(() => { drawn.current = { onFocusLost, tree, first }; });
  // Before React detaches the dock, record which dock tab held focus so the host can hand it to the surviving pane.
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      const at = document.activeElement;
      if (!(at instanceof HTMLElement) || !el?.contains(at)) return;
      const panelId = at.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId;
      const { onFocusLost, tree, first } = drawn.current;
      if (panelId !== undefined) onFocusLost([panelId, ...nearestTo(tree, panelId)].map(id => (id === first ? MAIN_PANE : id)));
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
      panels={ids.map((id): DockPanel => ({ id, title: fullOf(id), render: () => null }))} layout={toDockTree(tree)} label={text.panes} outside={outside}
      onLayoutChange={next => { arrange(fromDockTree(next)); }}
      onActivate={id => { arrange(activateInTree(tree, id)); onWork(id === first ? MAIN_PANE : id); }}
      onPanelDelete={id => { if (id !== first) onClose(id); }}
      maximizedPanelId={maximized === null ? null : idOf(maximized)} onMaximizedChange={id => { onMaximized(id === null || id !== first ? id : MAIN_PANE); }}
      renderTab={id => {
        const name = names.get(id);
        return <span data-pane-tab data-pane-working={id === idOf(working) ? '' : undefined} title={fullOf(id)} className="flex min-w-0 items-center gap-1.5">
          {name ? name.parts.map((part, at) => <PartName key={at} part={part} width="max-w-40" />) : <span className="max-w-40 truncate">{menuNames.get(id)}</span>}
          {name?.copy && <span className="shrink-0 text-caption font-normal text-text-muted">{name.copy}</span>}
        </span>;
      }}
      separatorLabel={({ before, after }) => text.between(nameOf(before), nameOf(after))}
      currentPanelId={idOf(working)} tabA11y={id => (id === first ? undefined : { keyShortcuts: 'Delete' })}
      canDropAt={({ panelId, position }) => !splitExceedsCap(tree, panelId, position)}
      minPanelSize={MIN_PANEL_SIZE} stackBelow={STACK_BELOW} />
  </div>;
}
