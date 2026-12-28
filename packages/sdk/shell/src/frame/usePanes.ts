import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isProgrammaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { Arranged, PanePlace, PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE, paneElementId } from './sideSplit';

/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);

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

  const dockFailed = needsDock && snapshot.status === 'failed';

  // The one request for the focus, of an opening, a menu pick and Back alike: the pane may have no place yet, or stand behind another. The dock brings it to
  // the front. It ends once the pane has the focus, with a later request, without its pane, tab or the dock's code, when the shell is hidden, and by the
  // person's next press or key. One that follows the focus in its cell (`follows`) ends also with any other move of it until its screen is drawn. Else a focus
  // event does not count: a menu, a dialog or a review that closes gives the focus back late, and no person did that.
  const [wanted, setWanted] = useState<{ tab: string | null; pane: string; follows?: boolean } | null>(null);
  const wantedVisible = wanted ? placeOf(wanted.pane)?.visible === true : false;
  const wantedHere = wanted && wanted.tab === tab && (wanted.pane === MAIN_PANE || ids.includes(wanted.pane)) && (wantedVisible || !dockFailed) ? wanted : null;
  if (wanted && !wantedHere) setWanted(null);
  const focusPane = useCallback((pane: string) => { setWanted({ tab, pane }); }, [tab]);
  /** What an accepted address asks for in `tab`; with nothing to ask it only ends the request of another tab. */
  const request = useCallback((tab: string, pane: string | null, opened: boolean) => {
    setWanted(now => (pane !== null ? { tab, pane, follows: !opened } : now?.tab === tab ? now : null));
  }, []);
  const drawnRequest = useRef(wantedHere);
  useLayoutEffect(() => { drawnRequest.current = wantedHere; }, [wantedHere]);
  useLayoutEffect(() => {
    const end = () => { setWanted(null); };
    const onFocus = () => {
      const drawn = drawnRequest.current;
      if (!isProgrammaticFocus()) setWanted(now => (now?.follows && now !== drawn ? null : now));
    };
    const onKey = ({ key, repeat }: KeyboardEvent) => { if (!repeat && !MODIFIERS.has(key)) end(); };
    document.addEventListener('pointerdown', end, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    return () => {
      end();
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('pointerdown', end, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
  // An effect, not a layout effect: a menu or a search that closes with the choice holds the focus until the clean-up of its effects, which runs before.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- each render tries again, as what held the focus back before may be gone; it ends with the request
  useEffect(() => {
    if (!wantedHere || !wantedVisible || covered) return;
    const card = document.getElementById(paneElementId(wantedHere.pane));
    if (!card || card.hidden) return;
    if (!card.contains(document.activeElement)) card.focus({ preventScroll: true });
    if (card.contains(document.activeElement)) setWanted(now => (now === wantedHere ? null : now));
  });

  // The list can be a step behind the address: the dock hears of a pane once it has a place for it.
  const dockWanted = wantedHere && (!dock || wantedHere.pane === MAIN_PANE || dock.sheet.panes.some(({ id }) => id === wantedHere.pane)) ? wantedHere.pane : null;

  return {
    kind: view?.kind ?? 'one', placeOf, inFront, focusPane, request,
    dock: part && dock !== undefined ? { Dock: part.TabDock, sheet: dock?.sheet ?? null, wanted: dockWanted, onPlaces, onCorner } : null,
    /** Of the card of a pane that the dock places. */
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone), corner,
    loading: view === null && snapshot.status !== 'failed',
    /** This tab needs the dock, and its code did not load. */
    dockFailed,
  };
}
