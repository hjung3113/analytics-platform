import { useLayoutEffect } from 'react';
import { cellOf, type useMainTabOptional } from '@ap/kernel/host';
import { useLatestRef } from '../latestRef';
import { MAIN_PANE, paneElementId } from './sideSplit';

/**
 * The pane that has the focus now, on its dock tab, on its card or inside; `working` when nothing on the page has it. Null on any other control, where a person
 * put it. `working` alone does not say it: a press on a control that takes no focus moves that and leaves the focus where it is.
 */
function focusedPane(working: string): string | null {
  const at = document.activeElement;
  if (at === null || at === document.body) return working;
  const dockTab = at.closest<HTMLElement>('[data-pane-dock] [data-tab-panel-id]');
  if (dockTab) return dockTab.dataset.tabPanelId ?? null;
  const card = at.closest<HTMLElement>(`#${paneElementId(MAIN_PANE)}, [data-side-screen]`);
  return card && (card.dataset.sideScreen ?? MAIN_PANE);
}

/**
 * Asks for the focus (`request`) for the screen that an accepted address opens, and for the one that it puts in the cell that has the focus, as by Back, Forward
 * or a link in it. A screen in a cell that was empty, a reload and a switch of tabs ask for nothing. The kernel tells it before React draws, so the focus is read
 * while the screens of before are still on the page. `drawn` is the tab of those, null at an address without a menu: every tab has cells of its own.
 */
export function useSideArrivals({ subscribeSides, drawn, working, request }: {
  subscribeSides: NonNullable<ReturnType<typeof useMainTabOptional>>['subscribeSides'] | undefined; drawn: string | null; working: string;
  request: (tab: string, pane: string | null, opened: boolean) => void;
}) {
  const page = useLatestRef({ drawn, working });
  useLayoutEffect(() => subscribeSides?.(({ tab, opened, replaced }) => {
    if (opened !== null) { request(tab, opened, true); return; }
    const from = page.current.drawn === tab ? focusedPane(page.current.working) : null;
    request(tab, replaced.find(id => from !== null && cellOf(id) === cellOf(from)) ?? null, false);
  }), [subscribeSides, page, request]);
}
