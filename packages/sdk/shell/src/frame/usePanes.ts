import { cloneElement, createElement, Fragment, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from 'react';
import { programmaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, useHostPlatformSelector, type useMainTabOptional } from '@ap/kernel/host';
import type { LayoutNode } from '../board/boardModel';
import { isFocusUnclaimed, TransientOverlayScope } from '@ap/ui';
import { observeBox } from '../board/layout';
import { setKeyOf, type Arranged, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, pairPlaces } from './settled';
import { MAIN_PANE, paneElementId, sideSplit, type LoseFocus } from './sideSplit';
import { ScreenPartBody } from './screenPart';
import { ShellBoundary } from './ShellBoundary';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

/**
 * Says that the code of the dock did not load, above the screens that are drawn without it. It comes with the first tab that needs the dock, and stays
 * hidden on the others. The notice is unnamed. Keeping the boundary mounted avoids repeating the client-error report,
 * which includes the route. A new user or server revision starts over.
 */
function DockFailure({ shown }: { shown: boolean }) {
  const failed = useSyncExternalStore(tabDockModule.subscribe, () => tabDockModule.status().status === 'failed');
  const source = useHostPlatformSelector(({ session, revision }) => `${session.user.id}|${revision}`);
  const [told, setTold] = useState({ source, here: false });
  if (told.source !== source || (failed && shown && !told.here)) setTold({ source, here: failed && shown });
  return failed && told.here && createElement('div', { hidden: !shown }, createElement(ShellBoundary, {
    children: createElement(ScreenPartBody, { module: tabDockModule, pending: null, children: () => null }),
  }));
}

const ignoreLayoutWrite = () => {};
type Box = { key: string; width: number; height: number };
type DockView = ReturnType<typeof import('./tabDrawing').draw>;
type Scope = { owner: string; tab: string | null };
type Picture = Scope & (
  | { kind: 'one' }
  | { kind: 'pair'; side: string; share: number; box: Box }
  | { kind: 'dock'; box: Box; sheet: NonNullable<Arranged['dock']>['sheet'] | null;
      ids: readonly string[]; requested: string | null; working: string; layout: DockView }
);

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
 * All that is done to the focus for an address uses the places of the current drawing.
 */
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, area, working, resize, arrange, closePane, onWork, main, shownTab, menuId, revision = 0 }: {
  main?: ReactNode; shownTab?: RefObject<string | null>; menuId?: string; revision?: number;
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
  const ids = page ? (mainTab?.sides ?? []).map(({ id }) => id) : [];
  const sideFocus = mainTab?.sideFocus;
  const request = mainTab?.focusRequest?.tab === tab ? mainTab.focusRequest : null;
  const set = setKeyOf(ids);
  const key = ids.length === 0 || covered ? null : JSON.stringify([owner, tab, set]);
  const [box, setBox] = useState<Box | null>(null);
  if (key === null && box !== null) setBox(null);
  useLayoutEffect(() => {
    const element = area.current;
    if (key === null || !element) return;
    return observeBox(element, entry => {
      const border = entry?.borderBoxSize?.[0];
      const rect = border ? null : element.getBoundingClientRect();
      const width = border?.inlineSize ?? (rect?.width || entry?.contentRect.width || 0);
      const height = border?.blockSize ?? (rect?.height || entry?.contentRect.height || 0);
      setBox(previous => {
        if (previous?.key === key && (width === 0 || (previous.width === width && previous.height === height))) return previous;
        return { key, width, height };
      });
    }, 'border-box');
  }, [area, key]);

  const matching = arranged.tab === tab && arranged.sides === set;
  const listed = matching ? arranged.dock : null;
  const kind = ids.length === 0 ? 'one' : listed ? 'dock'
    : matching || gaveUp ? (ids.length === 1 ? 'pair' : 'dock') : 'unknown';
  const wantsDock = kind === 'dock' || (kind === 'unknown' && ids.length > 1);
  const measured = box !== null && box.key === key ? box : null;
  // The sign records failure. The magnitude is the boundary key for the whole attempt.
  const [drawn, setDrawn] = useState({ view: null as Picture | null, attempt: 1, revision, needsDock: false });
  const kept = drawn.view?.owner === owner && drawn.view.tab === tab ? drawn.view : null;
  // An exposed healthy dock can still be the last drawing while a plain pair gets its box.
  const needsDock = kind !== 'one' && (kind !== 'pair' || (!covered && !measured && drawn.needsDock && drawn.attempt > 0));
  const ended = (drawn.view !== null && kept === null) || (drawn.needsDock && !needsDock)
    || (drawn.attempt < 0 && drawn.revision !== revision);
  const attempt = ended ? Math.abs(drawn.attempt) + 1 : drawn.attempt;
  const broke = attempt < 0;
  const snapshot = useScreenModule(wantsDock || kept?.kind === 'dock' ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;
  const dockFailed = wantsDock && snapshot.status === 'failed';
  const requested = request && (request.pane === MAIN_PANE || ids.includes(request.pane)) ? request.pane : null;
  let view = kept;
  let current = false;
  if (kind === 'one' && (!covered || !page)) {
    view = kept?.kind === 'one' ? kept : { owner, tab, kind };
    current = true;
  } else if (!covered && (broke || dockFailed)) {
    view = kept ?? { owner, tab, kind: 'one' };
  } else if (measured && !covered) {
    if (kind === 'pair') {
      const [side] = ids;
      const share = matching ? arranged.share : 50;
      const size = measured.width === 0 && kept?.kind === 'pair' && kept.box.key === measured.key ? kept.box : measured;
      if (kept?.kind !== 'pair' || kept.box !== size || kept.share !== share) view = { owner, tab, kind, side, share, box: size };
      current = true;
    } else if (kind === 'dock' && part) {
      const sheet = listed?.sheet ?? null;
      if (kept?.kind !== 'dock' || kept.box !== measured || kept.sheet !== sheet
        || kept.requested !== requested || kept.working !== working) {
        const before = kept?.kind === 'dock' ? kept.layout : null;
        view = { owner, tab, kind, box: measured, sheet, ids: [MAIN_PANE, ...ids], requested, working,
          layout: part.draw({ sheet, paneIds: [MAIN_PANE, ...ids] }, measured, before, requested, working) };
      }
      current = true;
    }
  }
  if (view !== drawn.view || attempt !== drawn.attempt || needsDock !== drawn.needsDock) {
    setDrawn({ ...drawn, view, attempt, needsDock });
  }

  const dock = view?.kind === 'dock' ? view : null;
  const exposed = !covered && view && (view.kind === 'one' || box !== null) ? view : null;
  const canWrite = exposed && current && !broke && !dockFailed;
  const notice = useRef<HTMLDivElement>(null);

  // Only a committed arrangement can survive a render failure.
  const lastGood = useRef<Picture | null>(null);
  useInsertionEffect(() => { lastGood.current = null; }, [owner, tab]);
  useLayoutEffect(() => { if (exposed && (!dock || broke)) lastGood.current = exposed; }, [exposed, dock, broke]);
  const dockKey = Math.abs(attempt);
  const onDockBroke = useCallback(() => {
    const last = lastGood.current;
    lastGood.current = null;
    setDrawn(now => now.attempt !== dockKey || now.view?.owner !== owner || now.view.tab !== tab ? now : {
      ...now,
      view: last?.owner === owner && last.tab === tab ? last : { owner, tab, kind: 'one' },
      attempt: -dockKey, revision,
    });
  }, [owner, tab, dockKey, revision]);
  const redraw = (patch: Partial<Pick<DockView, 'tree' | 'enlarged'>>) => {
    if (!dock || !part || !canWrite) return;
    setDrawn(now => {
      const view = now.view;
      if (now.attempt !== attempt || view?.kind !== 'dock' || view.box.key !== dock.box.key) return now;
      const { sheet, ids, box, layout, requested, working } = view;
      return { ...now, view: { ...view, layout: part.draw({ sheet, paneIds: ids }, box, { ...layout, ...patch }, requested, working) } };
    });
  };
  const onMaximized = (enlarged: readonly string[] | null) => { redraw({ enlarged }); };
  const writeDock = canWrite && dock ? (tab: string | null, tree: LayoutNode) => {
    if (!dock.sheet) redraw({ tree });
    else if (tab === dock.sheet.id) arrange?.(tab, tree);
  } : undefined;

  const shown = !exposed ? null : exposed.kind === 'pair' ? {
    kind: exposed.kind, places: pairPlaces(exposed.side), share: exposed.share,
    ...sideSplit(exposed.box.width, exposed.tab === null ? null : { tab: exposed.tab, side: exposed.side }, exposed.share, resize ? (canWrite ? resize : ignoreLayoutWrite) : null),
  } : exposed.kind === 'dock' ? {
    kind: exposed.kind, places: exposed.layout.places,
    cardBox: exposed.layout.cardBoxes, cardOf: (pane: string) => part?.placedCard(exposed.layout.places[pane]?.lone),
    corner: (!broke && part?.sizeButton(exposed, onMaximized)) || null, writeDock, onMaximized, closePane: canWrite ? closePane : undefined,
  } : { kind: exposed.kind, places: ALONE };
  const settled = shown && (!page || current || broke || dockFailed)
    ? Object.fromEntries(Object.entries(shown.places).filter(([pane]) => pane === MAIN_PANE || ids.includes(pane)))
    : null;

  // The boundary can reject the dock in the same commit that presents the cards.
  const dockCommitted = () => !dock || broke || lastGood.current === dock;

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
    if (differs && canWrite && lastGood.current === dock && sheet && tree && sideFocus?.get() === request) arrange?.(sheet.id, tree);
  }, [differs, canWrite, dock, sheet, tree, arrange, request, sideFocus]);

  // A closing menu returns focus in its cleanup. Answer after that and retry on each render.
  useEffect(() => {
    if (dockCommitted() && request && sideFocus?.get() === request && settled && answer(settled, request) && (!differs || broke || dockFailed)) {
      onWork?.(request.pane);
      sideFocus.end(request);
    }
  });

  const mainVisible = shown?.places[MAIN_PANE]?.visible === true;
  const [mainSeenIn, setMainSeenIn] = useState<string | null>(null);
  const earlyMain = view === null && !covered && listed?.places[MAIN_PANE]?.visible === true;
  if ((mainVisible || earlyMain) && tab !== null && mainSeenIn !== tab) setMainSeenIn(tab);
  const liveDock = shown?.kind === 'dock' ? shown : null;
  return {
    shown, loseFocus, onPersonActs,
    loading: view === null && !covered,
    main: (render: (body: ReactNode) => ReactElement<ComponentProps<'main'>>, reviewCopy: boolean) => {
      const hidden = !reviewCopy && !mainVisible && !earlyMain;
      const body = createElement('div', { inert: !shown, hidden: !shown && !earlyMain, className: shown || earlyMain ? 'contents' : 'hidden' },
        tab === null || mainSeenIn === tab || mainVisible ? main : null);
      return cloneElement(render(createElement(TransientOverlayScope, { active: mainVisible, children: body })), { hidden, inert: hidden });
    },
    notices: createElement(Fragment, null, createElement(DockFailure, { shown: dockFailed && shown !== null }), createElement('div', { ref: notice, hidden: covered })),
    dock: part && needsDock && (dock || broke) && shownTab && menuId && createElement(ShellBoundary, {
      key: dockKey, keyed: true,
      fallback: ({ retry, reloadRequired }) => createElement(part.DockGone, {
        onGone: broke ? undefined : onDockBroke, notice,
        onRetry: reloadRequired ? retry : () => {
          setDrawn(now => now.attempt === -dockKey ? { ...now, attempt: dockKey + 1 } : now);
        },
      }),
      children: dock && createElement(part.TabDock, {
        tab, shownTab, drawing: dock, hidden: !liveDock, working, onShown: () => { lastGood.current = dock; },
        menus: [{ pane: MAIN_PANE, menuId }, ...(mainTab?.sides ?? []).map(({ id, screen }) => ({ pane: id, menuId: screen.menuId }))],
        onMaximized: liveDock?.onMaximized ?? ignoreLayoutWrite, onArrange: liveDock?.writeDock,
        onWork: onWork ?? ignoreLayoutWrite, onClose: liveDock?.closePane ?? ignoreLayoutWrite,
      }),
    }),
  };
}
