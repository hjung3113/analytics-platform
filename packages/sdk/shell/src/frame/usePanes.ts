import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { programmaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { LayoutNode } from '../board/boardModel';
import { activateInTree, effectiveTree, reconcileSelection } from '../board/boardDockTree';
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

type DockTarget = Extract<Target, { kind: 'dock' }>;
const ignoreLayoutWrite = () => {};
type Corner = (pane: string) => ReactNode;
type Drawing = Extract<Target, { kind: 'one' | 'pair' }>
  | (DockTarget & { token: ArrangementToken; places: PanePlaces; corner: Corner | null });

/** Names the layout in view, including active group tabs and excluding geometry. */
function dockName(dock: Arranged['dock'], ids: readonly string[]) {
  return dock ? JSON.stringify([dock.sheet.panes.map(({ id }) => id), effectiveTree(dock.sheet)],
    (key, value: unknown) => key === 'sizes' ? undefined : value) : JSON.stringify(ids);
}

function targetOf(owner: string, tab: string | null, ids: readonly string[], arranged: Arranged, gaveUp: boolean): Target {
  const [side] = ids;
  const scope = { owner, tab };
  if (side === undefined) return { ...scope, kind: 'one', name: '' };
  const matching = arranged.tab === tab && arranged.sides === setKeyOf(ids);
  if (matching && arranged.dock) return { ...scope, kind: 'dock', dock: arranged.dock, name: dockName(arranged.dock, ids) };
  if (ids.length === 1 && (matching || gaveUp)) {
    return { ...scope, kind: 'pair', side, share: matching ? arranged.share : 50, name: side };
  }
  if (gaveUp) return { ...scope, kind: 'dock', dock: null, name: dockName(null, ids) };
  return { ...scope, kind: 'unknown', several: ids.length > 1, name: JSON.stringify(ids) };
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
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, resize, arrange, closePane, onWork }: {
  mainTab: ReturnType<typeof useMainTabOptional>; owner: string; arranged: Arranged;
  /** An approval review stands over the panes. */ covered: boolean;
  /** The code of the tab list could not be loaded. */ gaveUp: boolean;
  /** The address has a menu screen. */ page: boolean;
  resize?: ((tab: string, side: string, share: number) => void) | null;
  arrange?: (tab: string, tree: LayoutNode) => void;
  onWork?: (pane: string) => void;
  closePane?: (pane: string, onWritten?: () => void) => void;
}) {
  const tab = mainTab?.tab ?? null;
  const ids = page ? (mainTab?.sides ?? []).map(({ id }) => id) : [];
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  const raw = targetOf(owner, tab, ids, arranged, gaveUp);
  const listed = raw.kind === 'dock' ? raw.dock : null;
  const requested = raw.kind === 'dock' && request && (request.pane === MAIN_PANE || ids.includes(request.pane)) ? request.pane : null;
  const fronted = useMemo(() => {
    if (!listed || requested === null) return listed;
    const { sheet } = listed;
    const tree = effectiveTree(sheet);
    const next = activateInTree(tree, requested === MAIN_PANE ? sheet.panes[0].id : requested);
    if (tree === next) return listed;
    const updated = reconcileSelection({ ...sheet, tree: next });
    const group = listed.places[requested]?.group;
    const places = Object.fromEntries(Object.entries(listed.places).map(([pane, place]) =>
      [pane, place.group === group ? { ...place, visible: pane === requested } : place]));
    return { sheet: updated, places };
  }, [listed, requested]);
  const target = raw.kind === 'dock' && fronted !== listed ? { ...raw, dock: fronted, name: dockName(fronted, ids) } : raw;
  const [waitingForReveal, setWaitingForReveal] = useState(false);
  const [drawn, setDrawn] = useState<Drawing | null>(null);
  const kept = drawn?.owner === owner && drawn.tab === tab ? drawn : null;
  const measuring = target.kind === 'dock' ? target
    : target.kind === 'unknown' && kept?.kind === 'dock' ? kept : null;
  if (covered && !waitingForReveal) setWaitingForReveal(true);
  else if (!covered && !measuring && waitingForReveal) setWaitingForReveal(false);
  const latestDock = target.kind === 'unknown' && measuring && arranged.tab === tab && arranged.dock
    && dockName(arranged.dock, ids) === measuring.name ? arranged.dock : measuring?.dock;
  const needsDock = measuring !== null || (target.kind === 'unknown' && target.several);
  const snapshot = useScreenModule(needsDock ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;
  const name = measuring?.name;
  // The identity survives size, query and selection changes that leave the same group tabs in front.
  const token = useMemo<ArrangementToken>(() => ({ ids: JSON.stringify([owner, tab, name]) }), [owner, tab, name]);
  const committed = useRef<{ token: ArrangementToken; target: DockTarget } | null>(null);
  useInsertionEffect(() => {
    committed.current = measuring && part && !covered ? { token, target: { ...measuring, dock: latestDock ?? null } } : null;
    return () => { committed.current = null; };
  });
  const [broke, setBroke] = useState<ArrangementToken | null>(null);
  const onPlaces = useCallback((of: ArrangementToken, places: PanePlaces, corner: Corner | null = null) => {
    const current = committed.current;
    if (!current || current.token !== of) return;
    setDrawn(now => now?.kind === 'dock' && now.token === of && now.corner === corner
      && JSON.stringify(now.places) === JSON.stringify(places) ? now : { ...current.target, token: of, places, corner });
    setWaitingForReveal(false);
    setBroke(now => now === of ? null : now);
  }, []);

  const dockFailed = needsDock && snapshot.status === 'failed';
  const failed = dockFailed || (measuring !== null && broke === token);
  let view = kept;
  if (target.kind === 'one' || target.kind === 'pair') {
    if (kept?.kind !== target.kind || kept.name !== target.name
      || (target.kind === 'pair' && kept.kind === 'pair' && kept.share !== target.share)) view = target;
  } else if (failed) {
    view = kept ?? { kind: 'one', owner, tab, name: '' };
  } else if (measuring && kept?.kind === 'dock' && kept.token === token && kept.dock !== latestDock) {
    view = { ...kept, dock: latestDock ?? null };
  }
  if (view !== drawn) setDrawn(view);

  const places = view?.kind === 'dock' ? view.places : view?.kind === 'pair' ? pairPlaces(view.side) : view ? ALONE : null;
  const placeOf = (pane: string): PanePlace | undefined => places
    ? places[pane] ?? { visible: false, lone: true, group: 0 }
    : pane === MAIN_PANE ? latestDock?.places[pane] : undefined;
  const shown = Object.fromEntries([MAIN_PANE, ...ids].flatMap(pane => {
    const place = placeOf(pane);
    return place ? [[pane, place]] : [];
  }));
  const inFront = Object.keys(shown).filter(pane => shown[pane].visible);
  let answered: DockAnswer = { kind: view?.kind === 'dock' ? 'old' : 'coming' };
  if (dockFailed) answered = { kind: 'failed' };
  else if (failed) answered = { kind: 'broke' };
  else if (view?.kind === 'dock' && view.token === token) answered = { kind: 'now', places: view.places };
  // Keep the covered cards concealed until the dock answers for the newly visible box.
  const revealing = !covered && waitingForReveal && measuring !== null && !failed;
  const settled = revealing ? null : settledOf(target, answered, page, shown);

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
  // The list stores the tab that was drawn. Its report must catch up before the request can end.
  const differs = fronted !== listed;
  const canConfirm = !covered && view?.kind === 'dock' && view.token === token && settled !== null && !failed;
  useEffect(() => {
    if (differs && canConfirm && fronted && sideFocus?.get() === request) arrange?.(fronted.sheet.id, fronted.sheet.tree);
  }, [differs, canConfirm, fronted, arrange, request, sideFocus]);

  // A closing menu returns focus in its cleanup. Answer after that and retry on each render.
  useEffect(() => {
    if (request && sideFocus?.get() === request && settled && !covered && answer(settled, request) && (!differs || failed)) {
      onWork?.(request.pane);
      sideFocus.end(request);
    }
  });

  const dock = latestDock;
  // A kept drawing is still focusable, but only the answer to the current target can edit its layout.
  const canWrite = target.kind === 'pair'
    || (target.kind === 'dock' && !failed && !revealing && view?.kind === 'dock' && view.token === token);

  return {
    resize: resize && !canWrite ? ignoreLayoutWrite : resize ?? null,
    arrange: canWrite ? arrange : undefined,
    closeDockPane: (canWrite && closePane) || ignoreLayoutWrite,
    kind: view?.kind ?? 'one',
    /** Identity of the currently drawn plain pair (tab and side id), null when no plain pair is shown. */
    pair: view?.kind === 'pair' && view.tab !== null ? { tab: view.tab, side: view.side, share: view.share } : null,
    placeOf, inFront, revealing,
    dock: part && measuring ? { Dock: part.TabDock, sheet: dock?.sheet ?? null, requested, onPlaces } : null,
    token, onDockBroke: setBroke, loseFocus, onPersonActs,
    /** Of the card of a pane that the dock places. */
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone), corner: view?.kind === 'dock' ? view.corner : null,
    loading: view === null,
    /** This tab needs the dock, and its code did not load. */
    dockFailed,
  };
}
