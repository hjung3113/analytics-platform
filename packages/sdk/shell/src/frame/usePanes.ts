import { cloneElement, createElement, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FocusEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { LayoutNode } from '../board/boardModel';
import { listenForFocusClaim, notifyFocusLayoutSettled, setLastFocusHolder, TransientOverlayScope } from '@ap/ui';
import { observeBox } from '../board/layout';
import { useLatestRef } from '../latestRef';
import { setKeyOf, type Arranged, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, OPEN_WINDOW, pairPlaces } from './settled';
import { MAIN_PANE, paneElementId, sideSplit } from './sideSplit';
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
type Scope = { owner: string; tab: string | null };
export type Picture = Scope & (
  | { kind: 'one' }
  | { kind: 'pair'; side: string; share: number; box: Box }
  | { kind: 'dock'; box: Box; sheet: NonNullable<Arranged['dock']>['sheet'] | null;
      ids: readonly string[]; requested: string | null; working: string; layout: DockView; part: typeof import('./TabDock'); fitted?: true }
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
function answer(settled: PanePlaces, request: Request, reveal: (card: HTMLElement, focused?: Element) => void): boolean {
  if (!settled[request.pane]?.visible) return false;
  const card = document.getElementById(paneElementId(request.pane));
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
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, area, working, resize, arrange, closePane, onWork, main, menuId, revision = 0, reportDownload }: {
  main?: ReactNode; menuId?: string; revision?: number; reportDownload?: (error: unknown) => void;
  mainTab: ReturnType<typeof useMainTabOptional>; owner: string; arranged: Arranged;
  /** An approval review stands over the panes. */ covered: boolean;
  /** The code of the tab list could not be loaded. */ gaveUp: boolean;
  /** The address has a menu screen. */ page: boolean;
  area: RefObject<HTMLElement | null>; working: string;
  resize?: ((tab: string, side: string, share: number) => void) | null;
  arrange?: (tab: string, tree: LayoutNode) => void;
  onWork?: (pane: string) => void;
  closePane?: (pane: string, onWritten?: () => void) => void;
}) {
  const tab = mainTab?.tab ?? null;
  const sides = mainTab?.sides;
  const ids = useMemo(() => page ? (sides ?? []).map(({ id }) => id) : [], [page, sides]);
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  const set = setKeyOf(ids);
  const key = ids.length === 0 || covered ? null : JSON.stringify([owner, tab, set]);
  const [box, setBox] = useState<Box | null>(null);
  if (key === null && box !== null) setBox(null);
  const matching = arranged.tab === tab && arranged.sides === set;
  const listed = matching ? arranged.dock : null;
  const kind = ids.length === 0 ? 'one' : listed ? 'dock'
    : matching || gaveUp ? (ids.length === 1 ? 'pair' : 'dock') : 'unknown';
  const wantsDock = kind === 'dock' || (kind === 'unknown' && ids.length > 1);
  const measured = box !== null && box.key === key ? box : null;
  const [drawn, setDrawn] = useState<Drawn>({ view: null, failure: null });
  const last = drawn.view ?? drawn.failure?.rollback;
  const kept = last?.owner === owner && last.tab === tab ? last : null;
  const alone = (): Picture => ({ owner, tab, kind: 'one' });
  const needsNoDock = kind === 'one' || kind === 'pair';
  let failure = drawn.failure;
  if (failure && (needsNoDock || failure.revision !== revision || failure.rollback.owner !== owner || failure.rollback.tab !== tab)) failure = null;
  const snapshot = useScreenModule((key !== null && wantsDock) || kept?.kind === 'dock' ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;
  if (!failure && key !== null && wantsDock && snapshot.status === 'failed') {
    failure = { kind: 'download', error: snapshot.error, revision, rollback: kept ?? alone() };
  }
  const requested = request && (request.pane === MAIN_PANE || ids.includes(request.pane)) ? request.pane : null;
  let view = kept;
  let current = false;
  if (kind === 'one' && (!covered || !page)) {
    view = kept?.kind === 'one' ? kept : { owner, tab, kind };
    current = true;
  } else if (failure || (covered && needsNoDock && kept?.kind === 'dock')) {
    view = null;
  } else if (measured) {
    if (kind === 'pair') {
      const [side] = ids;
      const share = matching ? arranged.share : 50;
      const size = measured.width === 0 && kept?.kind === 'pair' && kept.box.key === measured.key ? kept.box : measured;
      if (kept?.kind !== 'pair' || kept.box !== size || kept.share !== share) view = { owner, tab, kind, side, share, box: size };
      current = true;
    } else if (kind === 'dock' && part) {
      const sheet = listed?.sheet ?? null;
      view = part.drawPicture(kept, owner, tab, measured, sheet, ids, requested, working, part);
      current = true;
    }
  }
  if (view !== drawn.view || failure !== drawn.failure) setDrawn({ view, failure });

  const rollback = failure?.rollback;
  const picture = useMemo<Picture | null>(() => {
    if (!rollback) return view;
    if (rollback.kind !== 'dock') return rollback;
    return rollback.part.fitPicture(rollback, measured, ids, requested, working);
  }, [rollback, measured, view, ids, requested, working]);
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
  const restoreFocus = useRef<string | null>(null);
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
  const shown = !exposed ? null : exposed.kind === 'pair' ? {
    kind: exposed.kind, places: pairPlaces(exposed.side), share: exposed.share,
    ...sideSplit(exposed.box.width, exposed.tab === null ? null : { tab: exposed.tab, side: exposed.side }, exposed.share, resize ? (canWrite ? resize : ignoreLayoutWrite) : null),
  } : exposed.kind === 'dock' ? exposed.part.showPicture(exposed, part, !!canWrite, restoreFocus, setDrawn, arrange, closePane)
    : { kind: exposed.kind, places: ALONE };
  const settled = shown && (!page || current || failure)
    ? Object.fromEntries(Object.entries(shown.places).filter(([pane]) => pane === MAIN_PANE || ids.includes(pane)))
    : null;

  // The boundary can reject the dock in the same commit that presents the cards.
  const dockCommitted = () => !dock || failure !== null || committed.current === dock;
  const reveal = (pane: HTMLElement, focused?: Element) => {
    if (!scrolls || !dock || !area.current) return;
    dock.part.revealPane(area.current, pane, focused);
  };

  /**
   * Where the control `at` stands that has the focus, or had it last: the panes that are right for a focus lost there, best first, and only in this tab.
   * No panes for a control of the shell that is in no screen; null for one that is not the shell's, whose loss is not for the shell to make good.
   */
  const place = useRef<Scope & { at: Element | null; event?: Event; panes: readonly string[] | null; shows?: boolean }>({ owner, tab, at: null, panes: null });
  const setPlace = (panes: readonly string[], shows = false) => { place.current = { ...place.current, owner, tab, panes, shows }; };
  // Every arrival comes here first. The shell's own then names its place by React's event, which also comes from the popups and drawers that its parts draw elsewhere.
  const onArrival = (at: Element) => {
    if (at !== place.current.at) place.current = { owner, tab, at, panes: at.closest(OPEN_WINDOW) ? [] : null };
  };
  const dockPlace = (at: Element) => dock && at.closest('[data-pane-dock]') ? dock.part.panesAt(dock, at) : null;
  /** The card tells first and names itself, then the shell around it. */
  const onFocus = ({ target, nativeEvent }: FocusEvent, pane?: string) => {
    // A control that handed the focus on as it got it: the event of the one that has it came first.
    if (target !== document.activeElement || place.current.event === nativeEvent) return;
    place.current = { owner, tab, at: target, event: nativeEvent, panes: pane === undefined ? dockPlace(target) ?? [] : [pane] };
  };
  /** The card for a focus that nobody nearer takes; null while the arrangement is not final. A review stands in the place of the first screen. */
  const chooseHeir = () => {
    const { panes, shows, ...scope } = place.current;
    if (!panes) return null;
    // A window open over the screens stands in front of all of them.
    const over = [...document.querySelectorAll<HTMLElement>(OPEN_WINDOW)].at(-1);
    if (over) return over;
    const places = covered ? ALONE : settled;
    if (!places) return null;
    const here = scope.owner === owner && scope.tab === tab;
    const card = document.getElementById(paneElementId(heirOf(places, here ? panes : [])));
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
  const differs = !!(sheet && tree && requested !== null && part?.needsConfirmation(sheet, requested));
  useEffect(() => {
    if (differs && canWrite && committed.current === dock && sheet && tree && sideFocus?.get() === request) arrange?.(sheet.id, tree);
  }, [differs, canWrite, dock, sheet, tree, arrange, request, sideFocus]);

  // A closing menu returns focus in its cleanup. Answer after that and retry on each render.
  useEffect(() => {
    if (dockCommitted() && request && sideFocus?.get() === request && settled && answer(settled, request, reveal) && (!differs || failure)) {
      onWork?.(request.pane);
      sideFocus.end(request);
    }
  });

  const mainVisible = shown?.places[MAIN_PANE]?.visible === true;
  const [mainSeenIn, setMainSeenIn] = useState<string | null>(null);
  const loading = picture === null && !covered;
  const earlyMain = loading && listed?.places[MAIN_PANE]?.visible === true;
  if ((mainVisible || earlyMain) && tab !== null && mainSeenIn !== tab) setMainSeenIn(tab);
  const liveDock = shown?.kind === 'dock' ? shown : null;
  return {
    shown, onFocus, picture: exposed,
    loading,
    skipToContent: (cover: HTMLElement | null) => {
      if (cover) {
        cover.focus();
        // As the cover goes, the screen that the person asked for takes the focus and is scrolled into view.
        setPlace([working], true);
        return;
      }
      const places = shown?.places ?? ALONE;
      const card = document.getElementById(paneElementId(heirOf(places, [working, MAIN_PANE, ...ids])));
      card?.focus();
      if (card && document.activeElement === card) reveal(card);
    },
    main: (render: (body: ReactNode) => ReactElement<ComponentProps<'main'>>, reviewCopy: boolean) => {
      const hidden = !reviewCopy && !mainVisible && !earlyMain;
      const body = createElement('div', { inert: !shown, hidden: !shown && !earlyMain, className: shown || earlyMain ? 'contents' : 'hidden' },
        tab === null || mainSeenIn === tab || mainVisible ? main : null);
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
        tab, drawing: dock, hidden: !liveDock, working, restoreFocus, onShown: () => { committed.current = dock; }, onClosed: setPlace,
        menus: [{ pane: MAIN_PANE, menuId }, ...(mainTab?.sides ?? []).map(({ id, screen }) => ({ pane: id, menuId: screen.menuId }))],
        onMaximized: liveDock?.onMaximized ?? ignoreLayoutWrite, onArrange: liveDock?.writeDock,
        onWork: onWork ?? ignoreLayoutWrite, onClose: liveDock?.closePane ?? ignoreLayoutWrite,
      }),
    }),
  };
}
