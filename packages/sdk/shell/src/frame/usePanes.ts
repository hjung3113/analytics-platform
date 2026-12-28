import { useCallback, useLayoutEffect, useState, type ReactNode } from 'react';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { Arranged, PanePlace, PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE, paneElementId } from './sideSplit';
import { untilFocusMoves } from './untilFocusMoves';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

/** How a tab is drawn: its first screen alone, with the side screen `side` in a plain pair, or by the dock, with `dock` null when there is no list to keep it. */
type View = { tab: string | null } & ({ kind: 'one' } | { kind: 'pair'; side: string } | { kind: 'dock'; dock: Arranged['dock'] });
const sameView = (a: View | null, b: View) => a?.tab === b.tab && a.kind === b.kind
  && (a.kind !== 'pair' || (b.kind === 'pair' && a.side === b.side)) && (a.kind !== 'dock' || (b.kind === 'dock' && a.dock === b.dock));

/**
 * Which panes of the shown tab a person sees, and how. The arrangement comes from the tab list one commit after the screens, and the dock's code later still.
 * Until both are there the same tab stays as it was drawn before, and another one is `loading`: nothing is drawn in a place it does not have.
 */
export function usePanes({ mainTab, arranged, onWork, gaveUp }: {
  mainTab: ReturnType<typeof useMainTabOptional>; arranged: Arranged; onWork: (pane: string) => void; /** The code of the tab list could not be loaded. */ gaveUp: boolean;
}) {
  const tab = mainTab?.tab ?? null;
  const ids = (mainTab?.sides ?? []).map(({ id }) => id);
  const told = arranged.tab === tab ? arranged.dock : null;
  const [first] = ids;
  let next: View | null = null;
  if (first === undefined) next = { tab, kind: 'one' };
  else if (told && told.sheet.panes.length === ids.length + 1 && ids.every(id => told.sheet.panes.some(pane => pane.id === id))) next = { tab, kind: 'dock', dock: told };
  else if (ids.length === 1 && !told && (arranged.tab === tab || arranged.tab === null || gaveUp)) next = { tab, kind: 'pair', side: first };
  else if (gaveUp) next = { tab, kind: 'dock', dock: null };
  const needsDock = next?.kind === 'dock' || (next === null && ids.length > 1);
  const snapshot = useScreenModule(needsDock ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;

  const [front, setFront] = useState<{ tab: string | null; places: PanePlaces } | null>(null);
  const onPlaces = useCallback((places: PanePlaces) => {
    setFront(now => (now?.tab === tab && JSON.stringify(now.places) === JSON.stringify(places) ? now : { tab, places }));
  }, [tab]);
  /** Draws the maximize button of a pane, null while there is nothing to maximize. The function goes in as a value, not as an updater. */
  const [corner, setCorner] = useState<((pane: string) => ReactNode) | null>(null);
  const onCorner = useCallback((next: ((pane: string) => ReactNode) | null) => { setCorner(() => next); }, []);
  const placed = next?.kind !== 'dock' || (part !== null && front?.tab === tab);
  const [last, setLast] = useState<View | null>(null);
  if (next && placed && !sameView(last, next)) setLast(next);
  const kept = last?.tab === tab ? last : null;
  const view = next && placed ? next : kept;
  /** Also before the first places are there: the dock says them as it is drawn. */
  const dock = next?.kind === 'dock' ? next.dock : view?.kind === 'dock' ? view.dock : undefined;

  const placeOf = (pane: string): PanePlace | undefined => {
    if (view?.kind === 'dock') return front?.tab === tab ? front.places[pane] : dock?.places[pane];
    if (view === null) {
      if (pane !== MAIN_PANE) return undefined;
      return snapshot.status === 'failed' ? { visible: true, lone: true } : dock?.places[MAIN_PANE];
    }
    return { visible: pane === MAIN_PANE || (view.kind === 'pair' && view.side === pane), lone: true };
  };
  const inFront = [MAIN_PANE, ...ids].filter(pane => placeOf(pane)?.visible);

  const dockFailed = needsDock && snapshot.status === 'failed';

  // Go to a pane by its id. One that has no place yet, or stands behind another, waits here until the dock has brought it to the front. The wait ends
  // when the person moves the focus, and when the dock's code fails, as no place comes any more.
  const [wanted, setWanted] = useState<{ tab: string | null; pane: string } | null>(null);
  const wantedVisible = wanted ? placeOf(wanted.pane)?.visible === true : false;
  const wantedHere = wanted && wanted.tab === tab && (wanted.pane === MAIN_PANE || ids.includes(wanted.pane)) && (wantedVisible || !dockFailed) ? wanted : null;
  if (wanted && !wantedHere) setWanted(null);
  const focusPane = useCallback((pane: string) => {
    onWork(pane);
    setWanted({ tab, pane });
  }, [tab, onWork]);
  useLayoutEffect(() => (wantedHere ? untilFocusMoves(() => { setWanted(null); }) : undefined), [wantedHere]);
  useLayoutEffect(() => {
    if (!wantedHere || !wantedVisible) return;
    const card = document.getElementById(paneElementId(wantedHere.pane));
    if (!card || card.hidden) return;
    setWanted(null);
    card.focus({ preventScroll: true });
    // `ids` is new in each render: under a review the card is still hidden, and the wait goes on.
  }, [wantedHere, wantedVisible, ids]);

  return {
    kind: view?.kind ?? 'one',
    /** Identity of the currently drawn plain pair (tab and side id), null when no plain pair is shown. */
    pair: view?.kind === 'pair' && view.tab !== null ? { tab: view.tab, side: view.side } : null,
    placeOf, inFront, focusPane,
    dock: part && dock !== undefined ? { Dock: part.TabDock, sheet: dock?.sheet ?? null, wanted: wantedHere?.pane ?? null, onPlaces, onCorner } : null,
    /** Of the card of a pane that the dock places. */
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone), corner,
    loading: view === null && snapshot.status !== 'failed',
    /** This tab needs the dock, and its code did not load. */
    dockFailed,
  };
}
