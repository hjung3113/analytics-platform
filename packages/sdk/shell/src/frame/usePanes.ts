import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import { GRID_GAP, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';
import type { LayoutNode, Sheet } from '../board/boardModel';
import type { Arranged } from '../tabs/menuPick';
import { GAP, MAIN_PANE, paneElementId } from './sideSplit';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

/** Below this width the dock puts every pane in one group: two panes at their narrowest and the space between them. */
export const STACK_BELOW = 2 * PANE_MIN_WIDTH + GRID_GAP;
/** What the dock says of a pane: whether it is in front, and whether it is alone in its group. */
export type PanePlace = { visible: boolean; lone: boolean };
/** How a tab is drawn: its first screen alone, with the side screen `side` in a plain pair, or by the dock, with `sheet` null when there is no list to keep it. */
type View = { tab: string | null } & ({ kind: 'one' } | { kind: 'pair'; side: string } | { kind: 'dock'; sheet: Sheet | null });
const sameView = (a: View | null, b: View) => a?.tab === b.tab && a.kind === b.kind
  && (a.kind !== 'pair' || (b.kind === 'pair' && a.side === b.side)) && (a.kind !== 'dock' || (b.kind === 'dock' && a.sheet === b.sheet));

/**
 * Which panes of the shown tab a person sees, and how. The arrangement comes from the tab list one commit after the screens, and the dock's code later still.
 * Until both are there the same tab stays as it was drawn before, and another one is `loading`: nothing is drawn in a place it does not have.
 */
export function usePanes({ mainTab, area, covered, arranged, arrange, gaveUp }: {
  mainTab: ReturnType<typeof useMainTabOptional>; area: RefObject<HTMLElement | null>; /** A review has the whole area. */ covered: boolean;
  arranged: Arranged; arrange: (tree: LayoutNode) => void; /** The code of the tab list could not be loaded. */ gaveUp: boolean;
}) {
  const tab = mainTab?.tab ?? null;
  const ids = (mainTab?.sides ?? []).map(({ id }) => id);
  const told = arranged.tab === tab ? arranged.dock : null;
  const [first] = ids;
  let next: View | null = null;
  if (first === undefined) next = { tab, kind: 'one' };
  else if (told && told.panes.length === ids.length + 1 && ids.every(id => told.panes.some(pane => pane.id === id))) next = { tab, kind: 'dock', sheet: told };
  else if (ids.length === 1 && !told) next = { tab, kind: 'pair', side: first };
  else if (gaveUp) next = { tab, kind: 'dock', sheet: null };
  const snapshot = useScreenModule(next?.kind === 'dock' || (next === null && ids.length > 1) ? tabDockModule : undefined);
  const Dock = snapshot.status === 'ready' ? snapshot.value.TabDock : null;

  const [front, setFront] = useState<{ tab: string | null; places: Readonly<Record<string, PanePlace>>; several: boolean } | null>(null);
  const onPlaces = useCallback((places: Readonly<Record<string, PanePlace>>, several: boolean) => {
    setFront(now => (now?.tab === tab && now.several === several && JSON.stringify(now.places) === JSON.stringify(places) ? now : { tab, places, several }));
  }, [tab]);
  const placed = next?.kind !== 'dock' || (Dock !== null && front?.tab === tab);
  const [last, setLast] = useState<View | null>(null);
  if (next && placed && !sameView(last, next)) setLast(next);
  const kept = last?.tab === tab ? last : null;
  const view = next && placed ? next : kept;
  /** Also before the first places are there: the dock says them as it is drawn. */
  const sheet = next?.kind === 'dock' ? next.sheet : view?.kind === 'dock' ? view.sheet : undefined;

  const placeOf = (pane: string): PanePlace | undefined => {
    if (view?.kind === 'dock') return front?.places[pane];
    return { visible: pane === MAIN_PANE || (view?.kind === 'pair' && view.side === pane), lone: true };
  };
  const inFront = [MAIN_PANE, ...ids].filter(pane => placeOf(pane)?.visible);

  // It belongs to the window: no history step and no layout keeps it.
  const [enlarged, setEnlarged] = useState<{ tab: string | null; pane: string } | null>(null);
  const width = useElementWidth(area, sheet !== undefined && !covered) - 2 * GAP;
  const wide = view?.kind === 'dock' && !(width > 0 && width < STACK_BELOW);
  const maximized = wide && enlarged?.tab === tab && (enlarged.pane === MAIN_PANE || ids.includes(enlarged.pane)) ? enlarged.pane : null;
  if (enlarged && enlarged.pane !== maximized) setEnlarged(null);
  const maximize = useCallback((pane: string | null) => { setEnlarged(pane === null ? null : { tab, pane }); }, [tab]);
  const was = useRef<string | null>(null);
  // Runs after the dock's own effect, which gives focus to the pane's tab.
  useEffect(() => {
    const before = was.current;
    was.current = maximized;
    if (before === null || maximized !== null) return;
    const card = document.getElementById(paneElementId(before));
    const { activeElement } = document;
    if (!card || (activeElement !== document.body && !card.contains(activeElement) && !activeElement?.closest('[data-pane-dock]'))) return;
    (card.querySelector<HTMLElement>('[data-pane-maximize]') ?? card).focus({ preventScroll: true });
  }, [maximized]);

  return {
    kind: view?.kind ?? 'one', placeOf, inFront,
    dock: Dock && sheet !== undefined ? { Dock, sheet, onPlaces, arrange } : null,
    loading: view === null && snapshot.status !== 'failed',
    maximized, maximize, canMaximize: wide && front?.several === true,
  };
}
