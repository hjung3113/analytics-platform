import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { Arranged, PanePlace, PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE, paneElementId } from './sideSplit';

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
export function usePanes({ mainTab, arranged, covered, gaveUp }: {
  mainTab: ReturnType<typeof useMainTabOptional>; arranged: Arranged; /** An approval review stands over the panes. */ covered: boolean; /** The code of the tab list could not be loaded. */ gaveUp: boolean;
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
  const [last, setLast] = useState<View | null>(null);
  // A dock that is drawn stays also while its one side screen gives its place to another.
  const needsDock = next?.kind === 'dock' || (next === null && (ids.length > 1 || (ids.length === 1 && last?.tab === tab && last.kind === 'dock')));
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

  // The one request for the focus is the kernel's (`focusRequest`): the pane may have no place yet, or stand behind another, and the dock brings it to the front.
  // It is read here and done; nothing here ends it but that.
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  // Until the arrangement of these screens is the one drawn, a card says only that it was in front in the one before.
  const isDrawn = next !== null && (placed || snapshot.status === 'failed');
  const requestVisible = request !== null && isDrawn && placeOf(request.pane)?.visible === true;
  // An effect, not a layout effect: a menu or a search that closes with the choice holds the focus until the clean-up of its effects, which runs before.
  // Each render tries again, as what held the focus back before may be gone.
  useEffect(() => {
    if (!request || !requestVisible || covered) return;
    const card = document.getElementById(paneElementId(request.pane));
    if (!card || card.hidden) return;
    if (request.focus === 'give' && !card.contains(document.activeElement)) card.focus({ preventScroll: true });
    if (request.focus === 'keep' || card.contains(document.activeElement)) sideFocus?.end(request);
  });

  // The list can be a step behind the address: the dock hears of a pane once it has a place for it.
  const requested = request && (!dock || request.pane === MAIN_PANE || dock.sheet.panes.some(({ id }) => id === request.pane)) ? request.pane : null;

  return {
    kind: view?.kind ?? 'one',
    /** Identity of the currently drawn plain pair (tab and side id), null when no plain pair is shown. */
    pair: view?.kind === 'pair' && view.tab !== null ? { tab: view.tab, side: view.side } : null,
    placeOf, inFront,
    dock: part && dock !== undefined ? { Dock: part.TabDock, sheet: dock?.sheet ?? null, requested, onPlaces, onCorner } : null,
    /** Of the card of a pane that the dock places. */
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone), corner,
    loading: view === null && snapshot.status !== 'failed',
    /** This tab needs the dock, and its code did not load. */
    dockFailed: needsDock && snapshot.status === 'failed',
  };
}
