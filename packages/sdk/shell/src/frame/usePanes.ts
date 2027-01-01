import { cloneElement, createElement, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FocusEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createScreenModule, drawnPane, recordPlace, sidePlace, useScreenModule, type Place, type useMainTabOptional } from '@ap/kernel/host';
import { canTakeFocus, listenForFocusClaim, notifyFocusLayoutSettled, setLastFocusHolder, TransientOverlayScope } from '@ap/ui';
import { observeBox } from '../tabs/layout/geometry';
import { useLatestRef } from '../latestRef';
import { setKeyOf, type Arranged, type LiveTabsHandle, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, LAYER, OPEN_POPOVER, OPEN_WINDOW, pairPlaces } from './settled';
import { MAIN_PANE, paneElementId, revealPane, sideSplit } from './sideSplit';
import { focusedPane } from './useSideFocus';
import { RegionRetry, ShellBoundary } from './ShellBoundary';
import { reloadApp } from './reload';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

const ignoreLayoutWrite = () => {};
export type Box = { key: string; width: number; height: number };
type DockView = ReturnType<typeof import('./tabDrawing').draw>;
type Scope = { owner: string; tab: string | null; first?: string };
/** Translate a drawing role through the address place it represents. */
function paneIn(pane: string, first: string | undefined, drawing: Picture): string | undefined {
  return paneAt(recordPlace(first, pane === MAIN_PANE ? 'main' : sidePlace(pane)), drawing);
}
function paneAt(place: Place, drawing: Picture): string | undefined {
  return drawnPane(place, drawing.first,
    id => drawing.kind === 'pair' ? drawing.side === id : drawing.kind === 'dock' && drawing.ids.includes(id));
}
export type Picture = Scope & (
  | { kind: 'one' }
  | { kind: 'pair'; side: string; firstPane?: string; share: number; box: Box }
  | { kind: 'dock'; box: Box; sheet: NonNullable<Arranged['dock']>['sheet'] | null;
      ids: readonly string[]; requested: Place | null; working: Place; layout: DockView; part: typeof import('./TabDock'); fitted?: true }
);

type Failure = { rollback: Picture; revision: number } & (
  | { kind: 'download'; error: unknown }
  | { kind: 'render'; reload: boolean }
);
export type Drawn = { view: Picture | null; failure: Failure | null };

/** The pane whose card has the focus inside although it is not in front: a browser takes the focus out of it. */
function hiddenWithFocus(settled: PanePlaces): string | undefined {
  const at = document.activeElement;
  return Object.keys(settled).find(pane => !settled[pane]?.visible && document.getElementById(paneElementId(pane))?.contains(at));
}
type Request = NonNullable<NonNullable<ReturnType<typeof useMainTabOptional>>['focusRequest']>;
/** Does what `request` asks for. Whether it is done. */
function answer(settled: PanePlaces, pane: string, request: Request, reveal: (card: HTMLElement, focused?: Element) => void): boolean {
  if (!settled[pane]?.visible) return false;
  const card = document.getElementById(paneElementId(pane));
  if (!card || card.hidden) return false;
  if (request.focus === 'keep') return true;
  const active = document.activeElement;
  const focused = active && card.contains(active) ? active : undefined;
  if (!focused) {
    card.focus({ preventScroll: true });
    if (!card.contains(document.activeElement)) return false;
  }
  reveal(card, focused);
  return true;
}

/**
 * Which panes of the shown tab a person sees, and how. The arrangement comes from the tab list one commit after the screens, and the dock's code later still.
 * Until both are there the same tab stays as it was drawn before, and another one is `loading`: nothing is drawn in a place it does not have.
 * All that is done to the focus for an address uses the places of the current drawing.
 */
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, area, working, resize, arrange, closePane, firstCloseReason, onWork, main, menuId, revision = 0, reportDownload }: {
  main?: ReactNode; menuId?: string; revision?: number; reportDownload?: (error: unknown) => void;
  mainTab: ReturnType<typeof useMainTabOptional>; owner: string; arranged: Arranged;
  /** An approval review stands over the panes. */ covered: boolean;
  /** The code of the tab list could not be loaded. */ gaveUp: boolean;
  /** The address has a menu screen. */ page: boolean;
  area: RefObject<HTMLElement | null>; working: Place;
  resize?: LiveTabsHandle['resize'] | null;
  arrange?: LiveTabsHandle['arrange'];
  onWork?: (place: Place) => void;
  closePane?: (pane: string, onWritten?: () => void) => void;
  firstCloseReason?: string;
}) {
  const tab = mainTab?.tab ?? null;
  const first = mainTab?.first;
  const sides = mainTab?.sides;
  const ids = useMemo(() => page ? (sides ?? []).map(({ id }) => id) : [], [page, sides]);
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  const set = setKeyOf(ids);
  const key = ids.length === 0 || covered ? null : JSON.stringify([owner, tab, first, set]);
  const [box, setBox] = useState<Box | null>(null);
  const [preview, setPreview] = useState<{ key: string; share: number } | null>(null);
  if (key === null && box !== null) setBox(null);
  const matching = arranged.tab === tab && arranged.first === first && arranged.sides === set;
  const listed = matching ? arranged.dock : null;
  const kind = ids.length === 0 ? 'one' : listed ? 'dock'
    : matching || gaveUp ? (ids.length === 1 ? 'pair' : 'dock') : 'unknown';
  const wantsDock = kind === 'dock' || (kind === 'unknown' && ids.length > 1);
  const measured = box !== null && box.key === key ? box : null;
  const [drawn, setDrawn] = useState<Drawn>({ view: null, failure: null });
  const last = drawn.view ?? drawn.failure?.rollback;
  const kept = last?.owner === owner && last.tab === tab ? last : null;
  const alone = (): Picture => ({ owner, tab, first, kind: 'one' });
  const needsNoDock = kind === 'one' || kind === 'pair';
  let failure = drawn.failure;
  if (failure && (needsNoDock || failure.revision !== revision || failure.rollback.owner !== owner || failure.rollback.tab !== tab)) failure = null;
  const snapshot = useScreenModule((key !== null && wantsDock) || kept?.kind === 'dock' ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;
  if (!failure && key !== null && wantsDock && snapshot.status === 'failed') {
    failure = { kind: 'download', error: snapshot.error, revision, rollback: kept ?? alone() };
  }
  const requested = request?.place ?? null;
  const requestedPane = requested === null ? undefined : drawnPane(requested, first, id => ids.includes(id));
  let view = kept;
  let current = false;
  if (kind === 'one' && (!covered || !page)) {
    view = kept?.kind === 'one' && kept.first === first ? kept : alone();
    current = true;
  } else if (failure || (covered && needsNoDock && kept?.kind === 'dock')) {
    view = null;
  } else if (measured) {
    if (kind === 'pair') {
      const [side] = ids;
      const share = matching ? arranged.share : 50;
      const firstPane = matching ? arranged.firstPane : undefined;
      const size = measured.width === 0 && kept?.kind === 'pair' && kept.box.key === measured.key ? kept.box : measured;
      if (kept?.kind !== 'pair' || kept.box !== size || kept.share !== share || kept.firstPane !== firstPane) view = { owner, tab, first, kind, side, firstPane, share, box: size };
      current = true;
    } else if (kind === 'dock' && part) {
      const sheet = listed?.sheet ?? null;
      view = part.drawPicture(kept, owner, tab, first, measured, sheet, ids, requested, working, part);
      current = true;
    }
  }
  if (view !== drawn.view || failure !== drawn.failure) setDrawn({ view, failure });

  const rollback = failure?.rollback;
  const picture = useMemo<Picture | null>(() => {
    const source = rollback ?? view;
    if (!source) return null;
    if (rollback) {
      const drawnIds = source.kind === 'dock' ? source.ids
        : source.kind === 'pair' ? [MAIN_PANE, source.side] : [MAIN_PANE];
      const kept = [MAIN_PANE, ...ids].flatMap(pane => {
        const from = paneIn(pane, first, source);
        return from !== undefined && drawnIds.includes(from) ? [from] : [];
      });
      if (kept.length === 0) return { owner, tab, first, kind: 'one' };
      if (source.kind !== 'dock') return source;
      return source.part.fitPicture(source, measured, kept, requested, working);
    }
    if (source.kind !== 'dock' || source.first === first) return source;
    // Apply the same front request to the retained dock until the new set has its drawing.
    return source.part.drawPicture(source, source.owner, source.tab, source.first, source.box, source.sheet,
      source.ids.slice(1), requested, working, source.part);
  }, [rollback, measured, view, owner, tab, first, ids, requested, working]);
  const dock = picture?.kind === 'dock' ? picture : null;
  const exposed = !covered && picture && (picture.kind === 'one' || box !== null) ? picture : null;
  const scrollPart = exposed?.kind === 'dock' && exposed.layout.scrolls ? exposed.part : null;
  const scrolls = scrollPart !== null;
  useLayoutEffect(() => {
    const element = area.current;
    if (key === null || !element) return;
    return observeBox(element, entry => {
      const border = entry?.borderBoxSize?.[0];
      const rect = border ? null : element.getBoundingClientRect();
      const width = border?.inlineSize ?? (rect?.width || entry?.contentRect.width || 0);
      const borderHeight = border?.blockSize ?? (rect?.height || entry?.contentRect.height || 0);
      const height = scrollPart?.dockHeight(element, borderHeight) ?? borderHeight;
      setBox(previous => {
        if (previous?.key === key && (width === 0 || (previous.width === width && previous.height === height))) return previous;
        return { key, width, height };
      });
    }, scrolls ? 'content-box' : 'border-box');
  }, [area, key, scrollPart, scrolls]);
  const canWrite = exposed && current && !failure;
  const downloadReportedFor = useRef<string | null>(null);
  const source = JSON.stringify([owner, revision]);
  useLayoutEffect(() => {
    if (downloadReportedFor.current === source) return;
    if (failure?.kind === 'download') {
      downloadReportedFor.current = source;
      reportDownload?.(failure.error);
    } else downloadReportedFor.current = null;
  }, [failure, reportDownload, source]);

  // A dock layout effect acknowledges its actual commit. Capture moves that proof into the
  // failure before parent effects run. A concealed rollback is still available to the next draw.
  const committed = useRef<Picture | null>(null);
  const restoreFocus = useRef<Place | null>(null);
  useInsertionEffect(() => { committed.current = null; restoreFocus.current = null; }, [owner, tab]);
  useLayoutEffect(() => {
    if (rollback || (exposed && !dock)) committed.current = rollback ?? picture;
  }, [rollback, exposed, dock, picture]);
  const onDockBroke = (reload: boolean) => {
    const rollback = committed.current ?? alone();
    committed.current = null;
    restoreFocus.current = null;
    setDrawn(now => now.view !== view ? now : { view: null, failure: { kind: 'render', reload, revision, rollback } });
  };
  // A picture that is still waiting for its replacement keeps the places of the screens it drew.
  const drawnShown = !exposed ? null : exposed.kind === 'pair' ? {
    kind: exposed.kind, places: pairPlaces(exposed.side), share: exposed.share,
    ...sideSplit(exposed.box.width, exposed.tab === null || exposed.firstPane === undefined ? null : { owner: exposed.owner, tab: exposed.tab, ids: [exposed.firstPane, exposed.side] }, exposed.share,
      resize ? (canWrite ? (owner, tab, pair, share, final) => {
        const key = exposed.box.key;
        if (final) {
          setPreview(previous => previous?.key === key ? null : previous);
          resize(owner, tab, pair, share);
        } else {
          setPreview(share === exposed.share ? null : { key, share });
        }
      } : ignoreLayoutWrite) : null, preview?.key === exposed.box.key ? preview.share : undefined),
  } : exposed.kind === 'dock' ? exposed.part.showPicture(exposed, part, !!canWrite, restoreFocus, setDrawn, arrange, closePane)
    : { kind: exposed.kind, places: ALONE };
  const shown = !drawnShown || !exposed || exposed.first === first ? drawnShown : {
    ...drawnShown,
    places: Object.fromEntries([MAIN_PANE, ...ids].flatMap(pane => {
      const from = paneIn(pane, first, exposed);
      return from !== undefined && drawnShown.places[from] ? [[pane, drawnShown.places[from]]] : [];
    })),
    ...(drawnShown.kind === 'dock' && {
      cardBox: Object.fromEntries([MAIN_PANE, ...ids].flatMap(pane => {
        const from = paneIn(pane, first, exposed);
        return from !== undefined && drawnShown.cardBox[from] ? [[pane, drawnShown.cardBox[from]]] : [];
      })),
      cardOf: (pane: string) => drawnShown.cardOf(paneIn(pane, first, exposed) ?? MAIN_PANE),
      corner: null, closePane: undefined, writeDock: undefined,
    }),
  };
  const settled = shown && (!page || current || failure)
    ? Object.fromEntries(Object.entries(shown.places).filter(([pane]) => pane === MAIN_PANE || ids.includes(pane)))
    : null;
  const visiblePlaces = shown?.places ?? ALONE;
  const workingPane = drawnPane(working, first, id => id in visiblePlaces) ?? heirOf(visiblePlaces);

  // The boundary can reject the dock in the same commit that presents the cards.
  const dockCommitted = () => !dock || failure !== null || committed.current === dock;
  const reveal = (pane: HTMLElement, focused?: Element) => {
    if (!area.current) return;
    if (shown?.kind === 'pair' && shown.stacked) revealPane(area.current, pane, focused, 'vertical');
    else if (scrolls) revealPane(area.current, pane, focused);
  };

  /**
   * Where the control `at` stands that has the focus, or had it last: the places of the panes that are right for a focus lost there, best first, and only in this tab.
   * `layered`: it stands in a window, a popover or a menu, over the screens.
   * No panes for a control of the shell that is in no screen; null for one that is not the shell's, whose loss is not for the shell to make good.
   */
  const place = useRef<Scope & { at: Element | null; layered?: boolean; event?: Event; panes: readonly Place[] | null; shows?: boolean }>({ owner, tab, at: null, panes: null });
  const setPlace = (panes: readonly Place[], shows = false) => { place.current = { ...place.current, owner, tab, panes, shows }; };
  // Every arrival comes here first. The shell's own then names its place by React's event, which also comes from the popups and drawers that its parts draw elsewhere.
  const onArrival = (at: Element) => {
    if (at !== place.current.at) place.current = { owner, tab, at, layered: at.closest(LAYER) !== null, panes: at.closest(OPEN_WINDOW) ? [] : null };
  };
  const dockPlace = (at: Element) => dock && at.closest('[data-pane-dock]') ? dock.part.panesAt(dock.layout, dock.first, at) : null;
  /** The one judge of an arrival in the shell: of the place of the focus, and of the screen that is being worked in. The card tells first and names itself, then the shell around it. */
  const onFocus = ({ target, nativeEvent }: FocusEvent, pane?: string) => {
    // A control that handed the focus on as it got it: the event of the one that has it came first.
    if (target !== document.activeElement || place.current.event === nativeEvent) return;
    const card = pane === undefined ? null : recordPlace(first, pane === MAIN_PANE ? 'main' : sidePlace(pane));
    place.current = { owner, tab, at: target, layered: target.closest(LAYER) !== null, event: nativeEvent, panes: card === null ? dockPlace(target) ?? [] : [card] };
    if (card !== null) onWork?.(card);
  };
  /** The card for a focus that nobody nearer takes; null while the arrangement is not final. A review stands in the place of the first screen. */
  const chooseHeir = () => {
    const { panes, shows, layered, ...scope } = place.current;
    if (!panes) return null;
    // A window open over the screens stands in front of all of them. A popover does only for a focus lost in a popover or window: its content can be drawn from
    // outside through a portal, so no home says that they belong together, and a focus on the screen would close it.
    const over = [...document.querySelectorAll<HTMLElement>(layered ? `${OPEN_WINDOW}, ${OPEN_POPOVER}` : OPEN_WINDOW)]
      .filter(layer => layer.matches(OPEN_WINDOW) || canTakeFocus(layer)).at(-1);
    if (over) return over;
    // The screen that is asked for takes the focus once it has its place.
    if (request?.focus === 'give' && sideFocus?.get() === request) return null;
    const places = covered ? ALONE : settled;
    if (!places) return null;
    const here = scope.owner === owner && scope.tab === tab;
    const card = document.getElementById(paneElementId(heirOf(places, here ? panes.flatMap(place => drawnPane(place, first, id => id in places) ?? []) : [])));
    if (card && here && shows) reveal(card);
    return card;
  };
  const heir = useLatestRef({ chooseHeir, onArrival });
  // The last holder of a lost focus. A host that hides the shell takes it away, so that is no loss to make good as the shell comes back.
  useLayoutEffect(() => {
    const letGo = setLastFocusHolder(() => heir.current.chooseHeir());
    const stopListening = listenForFocusClaim(document, at => { heir.current.onArrival(at); });
    if (document.activeElement) heir.current.onArrival(document.activeElement);
    return () => { stopListening(); letGo(); };
  }, [heir]);
  useLayoutEffect(() => {
    const at = document.activeElement;
    // The dock can move the panes around a tab or a divider that keeps the focus.
    const beside = at && dockPlace(at);
    if (beside) setPlace(beside);
    const places = covered ? ALONE : settled;
    if (!places || (!covered && !dockCommitted())) return;
    // A card behind another one lets go of the focus in it. A browser does that itself, a frame later.
    if (!request && !covered && hiddenWithFocus(places) !== undefined) (at as HTMLElement).blur();
    notifyFocusLayoutSettled();
  });
  // The list stores the tab that was drawn. Its report must catch up before the request can end.
  const sheet = shown?.kind === 'dock' ? dock?.sheet : null;
  const tree = sheet ? dock?.layout.tree : undefined;
  const differs = !!(sheet && tree && requestedPane !== undefined && part?.needsConfirmation(sheet, requestedPane));
  useEffect(() => {
    if (differs && canWrite && committed.current === dock && sheet && tree && sideFocus?.get() === request) arrange?.(owner, sheet.id, tree);
  }, [differs, canWrite, dock, sheet, tree, arrange, owner, request, sideFocus]);

  // A closing menu returns focus in its cleanup. Answer after that and retry on each render.
  useEffect(() => {
    if (dockCommitted() && request && sideFocus?.get() === request && settled && requestedPane !== undefined && answer(settled, requestedPane, request, reveal) && (!differs || failure)) {
      // One that only keeps the focus moves none: where the focus is in another screen by now, that one is worked in.
      if (request.focus === 'give' || focusedPane(requestedPane) === requestedPane) onWork?.(request.place);
      sideFocus.end(request);
    }
  });

  const mainVisible = shown?.places[MAIN_PANE]?.visible === true;
  const [mainSeenIn, setMainSeenIn] = useState<string | null>(null);
  const instance = tab === null ? null : JSON.stringify([tab, first]);
  const loading = picture === null && !covered;
  const earlyMain = loading && listed?.places[MAIN_PANE]?.visible === true;
  if ((mainVisible || earlyMain) && instance !== null && mainSeenIn !== instance) setMainSeenIn(instance);
  const liveDock = shown?.kind === 'dock' ? shown : null;
  return {
    shown, onFocus, picture: exposed, workingPane,
    loading,
    skipToContent: (cover: HTMLElement | null) => {
      if (cover) {
        cover.focus();
        // As the cover goes, the screen that the person asked for takes the focus and is scrolled into view. Not where the cover handed the focus on at once.
        if (document.activeElement === cover) setPlace([working], true);
        return;
      }
      const card = document.getElementById(paneElementId(heirOf(visiblePlaces, [workingPane, MAIN_PANE, ...ids])));
      card?.focus({ preventScroll: true });
      if (card && document.activeElement === card) reveal(card);
    },
    main: (render: (body: ReactNode) => ReactElement<ComponentProps<'main'>>, reviewCopy: boolean) => {
      const hidden = !reviewCopy && !mainVisible && !earlyMain;
      const body = createElement('div', { inert: !shown, hidden: !shown && !earlyMain, className: shown || earlyMain ? 'contents' : 'hidden' },
        instance === null || mainSeenIn === instance || mainVisible ? main : null);
      return cloneElement(render(createElement(TransientOverlayScope, { active: mainVisible, children: body })), { hidden, inert: hidden || loading });
    },
    notice: failure && exposed && createElement(RegionRetry, {
      onRetry: failure.kind === 'download' || failure.reload ? reloadApp : () => {
        setDrawn(now => now.failure === failure ? { view: picture, failure: null } : now);
      },
    }),
    dock: part && dock && !dock.fitted && menuId && createElement(ShellBoundary, {
      onFailure: onDockBroke,
      children: createElement(part.TabDock, {
        tab, drawing: dock, firstId: dock.first, firstCloseReason, hidden: !liveDock, working, restoreFocus,
        onShown: () => { committed.current = dock; }, onClosed: setPlace,
        menus: [{ pane: MAIN_PANE, menuId }, ...(mainTab?.sides ?? []).map(({ id, screen }) => ({ pane: id, menuId: screen.menuId }))],
        onMaximized: liveDock?.onMaximized ?? ignoreLayoutWrite, onArrange: liveDock?.writeDock,
        onWork: onWork ?? ignoreLayoutWrite, onClose: liveDock?.closePane ?? ignoreLayoutWrite,
      }),
    }),
  };
}
