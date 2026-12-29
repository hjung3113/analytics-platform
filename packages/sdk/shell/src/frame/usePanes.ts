import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { programmaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import { isFocusUnclaimed } from '@ap/ui';
import { setKeyOf, type Arranged, type ArrangementToken, type PanePlace, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, pairPlaces, settledOf, type DockAnswer, type Target } from './settled';
import { MAIN_PANE, paneElementId, type LoseFocus } from './sideSplit';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

/** How a tab is drawn: its first screen alone, with the side screen `side` in a plain pair, or by the dock, with `dock` null when there is no list to keep it. */
type View = { tab: string | null } & Exclude<Target, { kind: 'unknown' }>;
const sameView = (a: View | null, b: View) => a?.tab === b.tab && a.kind === b.kind
  && (a.kind !== 'pair' || (b.kind === 'pair' && a.side === b.side)) && (a.kind !== 'dock' || (b.kind === 'dock' && a.dock === b.dock));

/** What the address asks for, from what the tab list has told. */
function targetOf(tab: string | null, ids: readonly string[], arranged: Arranged, gaveUp: boolean): Target {
  const [side] = ids;
  if (side === undefined) return { kind: 'one' };
  const told = arranged.tab === tab ? arranged.dock : null;
  if (told && told.sheet.panes.length === ids.length + 1 && ids.every(id => told.sheet.panes.some(pane => pane.id === id))) return { kind: 'dock', dock: told };
  // The report can still be of the screens before, or not be there at all: until it is of these, the pair only stands in.
  if (ids.length === 1 && !told && (arranged.tab === tab || arranged.tab === null || gaveUp)) return { kind: 'pair', side, final: gaveUp || (arranged.tab === tab && arranged.sides === setKeyOf(ids)) };
  return gaveUp ? { kind: 'dock', dock: null } : { kind: 'unknown', several: ids.length > 1 };
}

/** The pane whose card has the focus inside although it is not in front: a browser takes the focus out of it. */
function hiddenWithFocus(settled: PanePlaces): string | undefined {
  const at = document.activeElement;
  return Object.keys(settled).find(pane => !settled[pane]?.visible && document.getElementById(paneElementId(pane))?.contains(at));
}
type Request = NonNullable<NonNullable<ReturnType<typeof useMainTabOptional>>['focusRequest']>;
/** Does what `request` asks for. Whether it is done. */
function answer(settled: PanePlaces, request: Request): boolean {
  if (!settled[request.pane]?.visible) return false;
  const card = document.getElementById(paneElementId(request.pane));
  if (!card || card.hidden) return false;
  if (request.focus === 'keep') return true;
  if (!card.contains(document.activeElement)) card.focus({ preventScroll: true });
  return card.contains(document.activeElement);
}

/**
 * Which panes of the shown tab a person sees, and how. The arrangement comes from the tab list one commit after the screens, and the dock's code later still.
 * Until both are there the same tab stays as it was drawn before, and another one is `loading`: nothing is drawn in a place it does not have.
 * All that is done to the focus for an address is done here, and only with the places that `settledOf` gives.
 */
export function usePanes({ mainTab, arranged, covered, gaveUp, page }: {
  mainTab: ReturnType<typeof useMainTabOptional>; arranged: Arranged; /** An approval review stands over the panes. */ covered: boolean; /** The code of the tab list could not be loaded. */ gaveUp: boolean; /** The address has a menu screen. */ page: boolean;
}) {
  const tab = mainTab?.tab ?? null;
  const ids = (mainTab?.sides ?? []).map(({ id }) => id);
  const target = targetOf(tab, ids, arranged, gaveUp);
  const next: View | null = target.kind === 'unknown' ? null : { tab, ...target };
  const [last, setLast] = useState<View | null>(null);
  // A dock that is drawn stays also while its one side screen gives its place to another.
  const needsDock = next?.kind === 'dock' || (next === null && (ids.length > 1 || (ids.length === 1 && last?.tab === tab && last.kind === 'dock')));
  const snapshot = useScreenModule(needsDock ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;

  const [front, setFront] = useState<{ tab: string | null; of: ArrangementToken; places: PanePlaces } | null>(null);
  const sheet = next?.kind === 'dock' ? next.dock : null;
  const idList = JSON.stringify(ids);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- each arrangement of a tab has a token of its own, also where the ids are the same
  const token = useMemo<ArrangementToken>(() => ({ ids: idList }), [tab, sheet, idList]);
  /** The arrangement that the dock could not draw. */
  const [broke, setBroke] = useState<ArrangementToken | null>(null);
  const onPlaces = useCallback((of: ArrangementToken, places: PanePlaces) => {
    setFront(now => (now?.tab === tab && now.of === of && JSON.stringify(now.places) === JSON.stringify(places) ? now : { tab, of, places }));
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
      return snapshot.status === 'failed' ? ALONE[MAIN_PANE] : dock?.places[MAIN_PANE];
    }
    return (view.kind === 'pair' ? pairPlaces(view.side) : ALONE)[pane] ?? { visible: false, lone: true, group: 0 };
  };
  const inFront = [MAIN_PANE, ...ids].filter(pane => placeOf(pane)?.visible);
  let answered: DockAnswer = { kind: front ? 'old' : 'coming' };
  if (snapshot.status === 'failed') answered = { kind: 'failed' };
  else if (front?.of === token) answered = { kind: 'now', places: front.places };
  else if (broke === token) answered = { kind: 'broke' };
  const shown = Object.fromEntries([MAIN_PANE, ...ids].flatMap(pane => { const place = placeOf(pane); return place ? [[pane, place]] : []; }));
  const settled = settledOf(target, answered, page, shown);

  // The one request for the focus is the kernel's (`focusRequest`): the pane may have no place yet, or stand behind another, and the dock brings it to the front.
  // It is read here and done; nothing here ends it but that.
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  /** The focus is lost, and these panes would be right for it; null while it is not. Ends as it is given, or as the person acts. */
  const lost = useRef<readonly string[] | null>(null);
  // Who loses the focus can draw apart from the shell, as the messages do.
  const [, wake] = useReducer((n: number) => n + 1, 0);
  const loseFocus = useCallback<LoseFocus>((...prefer) => { lost.current = prefer; wake(); }, []);
  const onPersonActs = useCallback(() => { lost.current = null; }, []);
  // A host that hides the shell takes its cards away, and that is no loss to make good as it comes back. Ahead of the effect that gives.
  useLayoutEffect(() => { lost.current = null; }, []);
  // The one place that gives a lost focus. A review stands in the place of the first screen.
  useLayoutEffect(() => {
    const places = covered ? ALONE : settled;
    if (!places) return;
    const prefer = lost.current;
    lost.current = null;
    const isLost = prefer ? isFocusUnclaimed() || hiddenWithFocus(places) !== undefined : !request && !covered && hiddenWithFocus(places) !== undefined;
    if (isLost) programmaticFocus(() => document.getElementById(paneElementId(heirOf(places, prefer ?? [])))?.focus({ preventScroll: true }));
  });
  // An effect, not a layout effect: a menu or a search that closes with the choice holds the focus until the clean-up of its effects, which runs before.
  // Each render tries again, as what held the focus back before may be gone.
  useEffect(() => {
    if (request && settled && !covered && answer(settled, request)) sideFocus?.end(request);
  });

  // The list can be a step behind the address: the dock hears of a pane once it has a place for it.
  const requested = request && (!dock || request.pane === MAIN_PANE || dock.sheet.panes.some(({ id }) => id === request.pane)) ? request.pane : null;

  return {
    kind: view?.kind ?? 'one',
    /** Identity of the currently drawn plain pair (tab and side id), null when no plain pair is shown. */
    pair: view?.kind === 'pair' && view.tab !== null ? { tab: view.tab, side: view.side } : null,
    placeOf, inFront,
    dock: part && dock !== undefined ? { Dock: part.TabDock, sheet: dock?.sheet ?? null, requested, onPlaces, onCorner } : null,
    token, onDockBroke: setBroke, loseFocus, onPersonActs,
    /** Of the card of a pane that the dock places. */
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone), corner,
    loading: view === null && snapshot.status !== 'failed',
    /** This tab needs the dock, and its code did not load. */
    dockFailed: needsDock && snapshot.status === 'failed',
  };
}
