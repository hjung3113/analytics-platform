import { useLayoutEffect, useRef, useState } from 'react';
import type { useMainTabOptional } from '@ap/kernel/host';
import { MAIN_PANE, paneElementId } from './sideSplit';

type Sides = NonNullable<ReturnType<typeof useMainTabOptional>>['sides'];
/** A screen that came to the side `pane`. `from`: the panes that it takes the focus from, null for an opening, which takes it from any place. `working`: the pane worked in until then. */
type Arrival = { pane: string; from: readonly string[] | null; working: string };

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
 * Asks for the focus (`focusPane`) for a side screen that arrives in the shown tab: at each opening, also of a new range in the same menu; for another opening of
 * one menu that Back or Forward brings, if the one it follows had it; and for another menu in the same card, as by a link in it, if that card had it. History that
 * brings a screen back, a reload and a switch of tabs ask for nothing. `drawn` is the tab whose screens are on the page, null at an address without a menu.
 */
export function useSideArrivals({ sides, openings, tab, drawn, working, focusPane }: {
  sides: Sides; /** The kernel's count of the openings of a tab. */ openings: number; tab: string | null; drawn: string | null; working: string; focusPane: (pane: string) => void;
}) {
  const [seen, setSeen] = useState<{ openings: number; sides: Sides; drawn: string | null; arrivals: readonly Arrival[] }>({ openings, sides, drawn, arrivals: [] });
  if (seen.openings !== openings || seen.sides !== sides || seen.drawn !== drawn) {
    const before = (id: string) => seen.sides.find(one => one.id === id)?.screen;
    // The count does not say which one was opened: it is the one that is new, or shows another address than before.
    const opened = seen.openings === openings ? undefined : sides.find(({ id, screen }) => JSON.stringify(before(id)) !== JSON.stringify(screen))?.id;
    const left = seen.sides.filter(({ id }) => !sides.some(one => one.id === id));
    const arrivals = seen.drawn !== tab ? [] : sides.flatMap(({ id, screen }): Arrival[] => {
      if (id === opened) return [{ pane: id, from: null, working }];
      const was = before(id);
      if (was) return was.menuId === screen.menuId ? [] : [{ pane: id, from: [id], working }];
      const same = left.filter(one => one.screen.menuId === screen.menuId);
      return same.length > 0 ? [{ pane: id, from: same.map(one => one.id), working }] : [];
    });
    setSeen({ openings, sides, drawn, arrivals });
  }
  const { arrivals } = seen;
  const asked = useRef(arrivals);
  useLayoutEffect(() => {
    if (asked.current === arrivals) return;
    asked.current = arrivals;
    const arrival = arrivals.find(({ from, working }) => from === null || from.some(pane => pane === focusedPane(working)));
    if (arrival) focusPane(arrival.pane);
  }, [arrivals, focusPane]);
}
