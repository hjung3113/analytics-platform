import { Component, cloneElement, createElement, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from 'react';
import { programmaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { LayoutNode } from '../board/boardModel';
import { isFocusUnclaimed, TransientOverlayScope } from '@ap/ui';
import { observeBox } from '../board/layout';
import { setKeyOf, type Arranged, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, pairPlaces } from './settled';
import { MAIN_PANE, paneElementId, sideSplit, type LoseFocus } from './sideSplit';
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

type FocusFrameProps = {
  area: RefObject<HTMLElement | null>;
  picture: Picture | null;
  held: RefObject<boolean>;
  dockPart: typeof import('./TabDock') | undefined;
  dockCommitted: () => boolean;
  children: ReactNode;
};
export type LayoutReveal = { target: Element | null; offset: number };

export function paneAround(area: HTMLElement, element: Element) {
  const card = element.closest<HTMLElement>('#platform-main, [data-side-screen]');
  if (card?.parentElement === area) return card;
  const dock = element.closest('[data-pane-dock]');
  if (dock?.parentElement === area) return element.closest<HTMLElement>('[data-dock-separator], [data-dock-group]');
  return null;
}

export function horizontallyVisible(area: HTMLElement, element: Element, width = area.clientWidth) {
  const start = area.getBoundingClientRect().left + area.clientLeft;
  const end = start + width;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || width <= 0) return false;
  return rect.width > width ? rect.right > start && rect.left < end : rect.left > start - 1 && rect.right < end + 1;
}

const clampOffset = (area: HTMLElement, offset: number) => Math.min(offset, Math.max(0, area.scrollWidth - area.clientWidth));

export function checkRevealScroll(area: HTMLElement, pending: LayoutReveal) {
  if (pending.target && area.scrollLeft !== clampOffset(area, pending.offset)) pending.target = null;
}

/** Reads the live scroll position just before the draw, then checks focus after cards and dock have been placed. */
export class PaneLayoutFocus extends Component<FocusFrameProps, object, LayoutReveal | null> {
  pending: LayoutReveal | null = null;

  getSnapshotBeforeUpdate(previous: FocusFrameProps) {
    const { area: { current: area }, picture: next, held } = this.props;
    const before = previous.picture;
    if (!area || !before || !next || before.owner !== next.owner || before.tab !== next.tab) {
      this.pending = null;
      return null;
    }
    if (before === next || (before.kind === 'one' && next.kind === 'one')) return null;
    if (before.kind === 'pair' && next.kind === 'pair' && before.box.width === next.box.width
      && before.share === next.share && before.side === next.side) return null;
    if (before.kind === 'dock' && next.kind === 'dock' && before.box.width === next.box.width
      && before.layout.width === next.layout.width && before.layout.placesKey === next.layout.placesKey) return null;
    if (!held.current && (next.kind !== 'dock' || !next.layout.scrolls)) return null;
    if (this.pending) {
      checkRevealScroll(area, this.pending);
      return this.pending;
    }
    const at = area.ownerDocument.activeElement;
    const pane = at && paneAround(area, at);
    // ResizeObserver can report the new viewport before the old cards have been placed again.
    const width = before.kind !== 'one' && before.box.width > 0 && area.offsetWidth > 0
      ? area.clientWidth + before.box.width - area.offsetWidth : area.clientWidth;
    const target = at && pane && !pane.closest('[hidden], [inert]') && horizontallyVisible(area, at, width) ? at : null;
    return { target, offset: area.scrollLeft };
  }

  componentDidUpdate(_previous: FocusFrameProps, _state: object, snapshot: LayoutReveal | null) {
    const { area: { current: area }, picture, held, dockCommitted } = this.props;
    if (!snapshot || !area) return;
    if (held.current) {
      this.pending = snapshot;
      if (area.ownerDocument.activeElement !== snapshot.target) snapshot.target = null;
      // Resizing can clamp scrollLeft without a manual scroll.
      snapshot.offset = clampOffset(area, snapshot.offset);
    } else if (picture?.kind === 'dock') picture.part.revealLayout(area, picture, dockCommitted, snapshot.target);
  }

  leaveFocus = (at: Element) => {
    // A window losing focus sends focusout while its active element stays put.
    if (this.pending?.target === at && at.ownerDocument.activeElement !== at) this.pending.target = null;
  };

  componentWillUnmount() { this.pending = null; }

  trackNativeDrag(event: DragEvent, endDrag: () => void) {
    return this.props.dockPart?.trackNativeDrag(event, endDrag);
  }

  finishHold = () => {
    const { area: { current: area }, picture, dockCommitted } = this.props;
    const pending = this.pending;
    this.pending = null;
    if (area && pending && picture?.kind === 'dock') picture.part.finishReveal(area, picture, dockCommitted, pending);
  };

  render() { return this.props.children; }
}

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
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, area, layoutFocus, working, resize, arrange, closePane, onWork, main, shownTab, menuId, revision = 0, reportDownload }: {
  main?: ReactNode; shownTab?: RefObject<string | null>; menuId?: string; revision?: number; reportDownload?: (error: unknown) => void;
  mainTab: ReturnType<typeof useMainTabOptional>; owner: string; arranged: Arranged;
  /** An approval review stands over the panes. */ covered: boolean;
  /** The code of the tab list could not be loaded. */ gaveUp: boolean;
  /** The address has a menu screen. */ page: boolean;
  area: RefObject<HTMLElement | null>; layoutFocus?: RefObject<PaneLayoutFocus | null>; working: string;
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
  useInsertionEffect(() => { committed.current = null; }, [owner, tab]);
  useLayoutEffect(() => {
    if (rollback || (exposed && !dock)) committed.current = rollback ?? picture;
  }, [rollback, exposed, dock, picture]);
  const onDockBroke = (reload: boolean) => {
    const rollback = committed.current ?? alone();
    committed.current = null;
    setDrawn(now => now.view !== view ? now : { view: null, failure: { kind: 'render', reload, revision, rollback } });
  };
  const shown = !exposed ? null : exposed.kind === 'pair' ? {
    kind: exposed.kind, places: pairPlaces(exposed.side), share: exposed.share,
    ...sideSplit(exposed.box.width, exposed.tab === null ? null : { tab: exposed.tab, side: exposed.side }, exposed.share, resize ? (canWrite ? resize : ignoreLayoutWrite) : null),
  } : exposed.kind === 'dock' ? exposed.part.showPicture(exposed, part, !!canWrite, setDrawn, arrange, closePane)
    : { kind: exposed.kind, places: ALONE };
  const settled = shown && (!page || current || failure)
    ? Object.fromEntries(Object.entries(shown.places).filter(([pane]) => pane === MAIN_PANE || ids.includes(pane)))
    : null;

  // The boundary can reject the dock in the same commit that presents the cards.
  const dockCommitted = () => !dock || failure !== null || committed.current === dock;
  const reveal = (pane: HTMLElement, focused?: Element) => {
    if (!scrolls || !dock || !area.current) return;
    dock.part.revealForFocus(area.current, layoutFocus?.current?.pending ?? null, pane, focused);
  };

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
    if (!places || (!covered && !dockCommitted())) return;
    const prefer = lost.current;
    lost.current = null;
    const isLost = prefer ? isFocusUnclaimed() || hiddenWithFocus(places) !== undefined : !request && !covered && hiddenWithFocus(places) !== undefined;
    if (isLost) programmaticFocus(() => document.getElementById(paneElementId(heirOf(places, prefer ?? [])))?.focus({ preventScroll: true }));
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
    shown, loseFocus, onPersonActs, picture: exposed, dockPart: dock?.part, dockCommitted,
    loading,
    skipToContent: (cover: HTMLElement | null) => {
      if (cover) {
        cover.focus();
        // The link's keydown and the cover's focusin precede this request.
        loseFocus(working);
        return;
      }
      const places = shown?.places ?? ALONE;
      document.getElementById(paneElementId(heirOf(places, [working, MAIN_PANE, ...ids])))?.focus();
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
    dock: part && dock && !dock.fitted && shownTab && menuId && createElement(ShellBoundary, {
      onFailure: onDockBroke,
      children: createElement(part.TabDock, {
        tab, shownTab, drawing: dock, hidden: !liveDock, working, onShown: () => { committed.current = dock; },
        menus: [{ pane: MAIN_PANE, menuId }, ...(mainTab?.sides ?? []).map(({ id, screen }) => ({ pane: id, menuId: screen.menuId }))],
        onMaximized: liveDock?.onMaximized ?? ignoreLayoutWrite, onArrange: liveDock?.writeDock,
        onWork: onWork ?? ignoreLayoutWrite, onClose: liveDock?.closePane ?? ignoreLayoutWrite,
      }),
    }),
  };
}
