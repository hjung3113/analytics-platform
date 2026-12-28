import { useLayoutEffect, useState } from 'react';
import { cellOf, type useMainTabOptional } from '@ap/kernel/host';
import { MAIN_PANE, paneElementId } from './sideSplit';

type Sides = NonNullable<ReturnType<typeof useMainTabOptional>>['sides'];
const DOCK_TAB = '[data-pane-dock] [data-tab-panel-id]';

/**
 * The pane that has the focus now, on its dock tab, on its card or inside; `working` when nothing on the page has it. Null on any other control, where a person
 * put it. `working` alone does not say it: a press on a control that takes no focus moves that and leaves the focus where it is.
 */
function focusedPane(working: string): string | null {
  const at = document.activeElement;
  if (at === null || at === document.body) return working;
  const dockTab = at.closest<HTMLElement>(DOCK_TAB);
  if (dockTab) return dockTab.dataset.tabPanelId ?? null;
  const card = at.closest<HTMLElement>(`#${paneElementId(MAIN_PANE)}, [data-side-screen]`);
  return card && (card.dataset.sideScreen ?? MAIN_PANE);
}

/** Nobody has moved the focus from `at` since. A card or tab that goes gives it to the first screen or another tab for now, which is no move of a person. */
function isStillAt(at: Element | null): boolean {
  const now = document.activeElement;
  if (now === at || now === null || now === document.body) return true;
  return at?.isConnected === false && (now.id === paneElementId(MAIN_PANE) || now.matches(DOCK_TAB));
}

/**
 * Asks for the focus (`focusPane`) for a side screen that arrives in the shown tab: at each opening, also of a new range in the same menu; and where another
 * screen or menu stands in a cell now (`cellOf`), as by Back, Forward or a link in it, if that cell had the focus. A screen in a cell that was empty, a reload and
 * a switch of tabs ask for nothing. `drawn` is the tab whose screens are on the page, null at an address without a menu: every tab has cells of its own.
 */
export function useSideArrivals({ sides, opened, tab, drawn, working, focusPane }: {
  sides: Sides; /** The last opening, a new object for each. */ opened: { id: string } | null; tab: string | null; drawn: string | null; working: string; focusPane: (pane: string) => void;
}) {
  const [seen, setSeen] = useState<{ opened: typeof opened; sides: Sides; drawn: string | null; arrival: { pane: string; /** What had the focus, none for an opening, which takes it from any place. */ from?: { at: Element | null } } | null }>({ opened, sides, drawn, arrival: null });
  if (seen.opened !== opened || seen.sides !== sides || seen.drawn !== drawn) {
    let arrival: typeof seen.arrival = null;
    if (seen.drawn === tab) {
      if (opened && seen.opened !== opened) arrival = sides.some(({ id }) => id === opened.id) ? { pane: opened.id } : null;
      else {
        // The page still has the screens of before, so this is the pane that has the focus as they change.
        const from = seen.sides.find(({ id }) => id === focusedPane(working));
        const pane = from && sides.find(({ id, screen }) => cellOf(id) === cellOf(from.id) && (id !== from.id || screen.menuId !== from.screen.menuId))?.id;
        if (pane !== undefined) arrival = { pane, from: { at: document.activeElement } };
      }
    }
    setSeen({ opened, sides, drawn, arrival });
  }
  const { arrival } = seen;
  // React can render again or wait before this, and the person can go elsewhere meanwhile.
  useLayoutEffect(() => { if (arrival && (!arrival.from || isStillAt(arrival.from.at))) focusPane(arrival.pane); }, [arrival, focusPane]);
}
