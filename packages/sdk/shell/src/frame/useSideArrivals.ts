import { useLayoutEffect, useRef, useState } from 'react';
import { cellOf, type useMainTabOptional } from '@ap/kernel/host';
import { MAIN_PANE, paneElementId } from './sideSplit';

type Sides = NonNullable<ReturnType<typeof useMainTabOptional>>['sides'];
/** A screen that came to the side `pane`. `from`: the pane that it takes the focus from, null for an opening, which takes it from any place. `working`: the pane worked in until then. */
type Arrival = { pane: string; from: string | null; working: string };

/**
 * Whose the focus is as a screen arrives: of the pane whose dock tab has it, else of the pane worked in, also when the focus went with that pane.
 * Null on any other control, where a person put it. A tab can have the focus without being picked, so the tab counts before `working`.
 */
function focusedPane(working: string): string | null {
  const at = document.activeElement;
  const dockTab = at?.closest<HTMLElement>('[data-pane-dock] [data-tab-panel-id]');
  if (dockTab) return dockTab.dataset.tabPanelId ?? null;
  return at === null || at === document.body || at.closest(`#${paneElementId(MAIN_PANE)}, [data-side-screen]`) ? working : null;
}

/**
 * Asks for the focus (`focusPane`) for a side screen that arrives in the shown tab: at each opening, also of a new range in the same menu; and where another
 * screen or menu stands in a cell now (`cellOf`), as by Back, Forward or a link in it, if that cell had the focus. A screen in a cell that was empty, a reload and
 * a switch of tabs ask for nothing. `drawn` is the tab whose screens are on the page, null at an address without a menu: every tab has cells of its own.
 */
export function useSideArrivals({ sides, opened, tab, drawn, working, focusPane }: {
  sides: Sides; /** The last opening, a new object for each. */ opened: { id: string } | null; tab: string | null; drawn: string | null; working: string; focusPane: (pane: string) => void;
}) {
  const [seen, setSeen] = useState<{ opened: typeof opened; sides: Sides; drawn: string | null; arrivals: readonly Arrival[] }>({ opened, sides, drawn, arrivals: [] });
  if (seen.opened !== opened || seen.sides !== sides || seen.drawn !== drawn) {
    let arrivals: readonly Arrival[] = [];
    if (seen.drawn === tab) {
      if (opened && seen.opened !== opened) arrivals = sides.some(({ id }) => id === opened.id) ? [{ pane: opened.id, from: null, working }] : [];
      else {
        arrivals = sides.flatMap(({ id, screen }) => {
          const was = seen.sides.find(one => cellOf(one.id) === cellOf(id));
          return was && (was.id !== id || was.screen.menuId !== screen.menuId) ? [{ pane: id, from: was.id, working }] : [];
        });
      }
    }
    setSeen({ opened, sides, drawn, arrivals });
  }
  const { arrivals } = seen;
  const asked = useRef(arrivals);
  useLayoutEffect(() => {
    if (asked.current === arrivals) return;
    asked.current = arrivals;
    const arrival = arrivals.find(({ from, working }) => from === null || from === focusedPane(working));
    if (arrival) focusPane(arrival.pane);
  }, [arrivals, focusPane]);
}
