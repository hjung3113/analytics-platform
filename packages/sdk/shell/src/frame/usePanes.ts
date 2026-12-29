import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { programmaticFocus } from '@ap/components';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import type { LayoutNode } from '../board/boardModel';
import { isFocusUnclaimed } from '@ap/ui';
import { setKeyOf, type Arranged, type PanePlace, type PanePlaces } from '../tabs/menuPick';
import { ALONE, heirOf, pairPlaces } from './settled';
import { MAIN_PANE, paneElementId, type LoseFocus } from './sideSplit';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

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
export function usePanes({ mainTab, owner, arranged, covered, gaveUp, page, area, working, resize, arrange, closePane, onWork }: {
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
    let live = true;
    const measure = (entry?: ResizeObserverEntry) => {
      if (!live) return;
      const border = entry?.borderBoxSize?.[0];
      const rect = border ? null : element.getBoundingClientRect();
      const width = border?.inlineSize ?? (rect?.width || entry?.contentRect.width || 0);
      const height = border?.blockSize ?? (rect?.height || entry?.contentRect.height || 0);
      setBox(previous => {
        if (previous?.key === key && (width === 0 || (previous.width === width && previous.height === height))) return previous;
        return { key, width, height };
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => measure(entries.at(-1)));
    observer?.observe(element, { box: 'border-box' });
    return () => { live = false; observer?.disconnect(); };
  }, [area, key]);

  const matching = arranged.tab === tab && arranged.sides === set;
  const listed = matching ? arranged.dock : null;
  const kind = ids.length === 0 ? 'one' : listed ? 'dock'
    : matching || gaveUp ? (ids.length === 1 ? 'pair' : 'dock') : 'unknown';
  const wantsDock = kind === 'dock' || (kind === 'unknown' && ids.length > 1);
  const [drawn, setDrawn] = useState<{ view: Picture | null; before: Picture | null; failed: boolean }>(
    { view: null, before: null, failed: false },
  );
  const kept = drawn.view?.owner === owner && drawn.view.tab === tab ? drawn.view : null;
  const broke = drawn.failed && kept !== null && kind !== 'one';
  const snapshot = useScreenModule(wantsDock || kept?.kind === 'dock' ? tabDockModule : undefined);
  const part = snapshot.status === 'ready' ? snapshot.value : null;
  const dockFailed = wantsDock && snapshot.status === 'failed';
  const measured = box !== null && box.key === key ? box : null;
  const requested = request && (request.pane === MAIN_PANE || ids.includes(request.pane)) ? request.pane : null;
  let view = kept;
  let current = false;
  if (kind === 'one' && (!covered || !page)) {
    view = kept?.kind === 'one' ? kept : { owner, tab, kind };
    current = true;
  } else if (!covered && (broke || dockFailed)) {
    view = kept ?? { owner, tab, kind: 'one' };
  } else if (measured && !covered && !broke) {
    if (kind === 'pair' && ids[0] !== undefined) {
      const side = ids[0];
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
  if (view !== drawn.view) setDrawn({ view, before: view?.kind === 'dock' ? kept : null, failed: broke });

  const concealed = covered || (box === null && view !== null && view.kind !== 'one');
  const places = view?.kind === 'dock' ? view.layout.places : view?.kind === 'pair' ? pairPlaces(view.side) : view ? ALONE : null;
  const placeOf = (pane: string): PanePlace | undefined => places
    ? places[pane] ?? { visible: false, lone: true, group: 0 }
    : pane === MAIN_PANE ? listed?.places[pane] : undefined;
  const shown = Object.fromEntries([MAIN_PANE, ...ids].flatMap(pane => {
    const place = placeOf(pane);
    return place ? [[pane, place]] : [];
  }));
  const inFront = Object.keys(shown).filter(pane => shown[pane].visible);
  const settled = !concealed && (!page || current || broke || dockFailed) ? shown : null;
  const dock = view?.kind === 'dock' ? view : null;
  const canWrite = current && !concealed && !broke && !dockFailed;

  // A boundary can fail on an unrelated update while the same drawing is still in place.
  const lastDock = useRef<Picture | null>(null);
  const onDockShown = useCallback((drawing: Picture) => { lastDock.current = drawing; }, []);
  const onDockBroke = useCallback(() => {
    const last = lastDock.current;
    setDrawn(now => {
      if (now.failed || !now.view) return now;
      const { owner, tab } = now.view;
      const view = last === now.view ? last : now.before ?? { owner, tab, kind: 'one' };
      return { view, before: null, failed: true };
    });
  }, []);
  const onDockRetry = useCallback(() => { setDrawn(now => ({ ...now, failed: false })); }, []);
  const onMaximized = (enlarged: readonly string[] | null) => {
    if (!dock || !part || !canWrite) return;
    const layout = part.draw({ sheet: dock.sheet, paneIds: dock.ids }, dock.box, { ...dock.layout, enlarged }, dock.requested, dock.working);
    setDrawn({ view: { ...dock, layout }, before: dock, failed: false });
  };
  const writeDock = canWrite && dock ? (tab: string | null, tree: LayoutNode) => {
    if (dock.sheet) {
      if (tab === dock.sheet.id) arrange?.(tab, tree);
    } else if (part) {
      const layout = part.draw({ sheet: null, paneIds: dock.ids }, dock.box, { ...dock.layout, tree }, dock.requested, dock.working);
      setDrawn(now => {
        if (now.failed || now.view?.kind !== 'dock' || now.view.box.key !== dock.box.key) return now;
        return { view: { ...dock, layout }, before: dock, failed: false };
      });
    }
  } : undefined;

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
  const sheet = dock?.sheet;
  const tree = dock?.layout.tree;
  const differs = !!(sheet && tree && requested !== null && part?.needsConfirmation(sheet, requested));
  useEffect(() => {
    if (differs && canWrite && sheet && tree && sideFocus?.get() === request) arrange?.(sheet.id, tree);
  }, [differs, canWrite, sheet, tree, arrange, request, sideFocus]);

  // A closing menu returns focus in its cleanup. Answer after that and retry on each render.
  useEffect(() => {
    if (request && sideFocus?.get() === request && settled && !covered && answer(settled, request) && (!differs || broke || dockFailed)) {
      onWork?.(request.pane);
      sideFocus.end(request);
    }
  });

  return {
    resize: resize && !canWrite ? ignoreLayoutWrite : resize ?? null,
    arrange: writeDock,
    closeDockPane: (canWrite && closePane) || ignoreLayoutWrite,
    kind: view?.kind ?? 'one',
    pair: view?.kind === 'pair' && view.tab !== null ? { tab: view.tab, side: view.side, share: view.share, width: view.box.width } : null,
    placeOf, inFront, concealed,
    dock: part && dock ? { Dock: part.TabDock, drawing: dock } : null,
    dockBoundary: part && (dock !== null || broke),
    onDockBroke, onDockShown, onDockRetry, onMaximized, loseFocus, onPersonActs,
    cardOf: (pane: string) => part?.placedCard(placeOf(pane)?.lone),
    cardBox: (pane: string) => dock?.layout.cardBoxes[pane],
    sizeButton: dock && part && !broke ? part.sizeButton(dock, onMaximized) : null,
    loading: view === null,
    dockFailed,
  };
}
