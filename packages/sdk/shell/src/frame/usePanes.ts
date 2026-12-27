import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createScreenModule, useScreenModule, type useMainTabOptional } from '@ap/kernel/host';
import { GRID_GAP, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';
import type { LayoutNode, Sheet } from '../board/boardModel';
import type { Arranged } from '../tabs/menuPick';
import { MAIN_PANE, paneElementId } from './sideSplit';

/** The dock and what places the cards over it. A tab of one screen, or of two side by side, never asks for it, so the start-up chunk has none of it. */
export const tabDockModule = createScreenModule(async () => {
  const part = await import('./TabDock');
  await part.ready();
  return part;
});

/** Below this width the dock puts every pane in one group: two panes at their narrowest and the space between them. */
export const STACK_BELOW = 2 * PANE_MIN_WIDTH + GRID_GAP;
/** What the dock says of a pane: whether it is in front, and whether it is alone in its group. */
export type PanePlace = { visible: boolean; lone: boolean };
/** How a tab is drawn: its first screen alone, with the side screen `side` in a plain pair, or by the dock, with `sheet` null when there is no list to keep it. */
type View = { tab: string | null } & ({ kind: 'one' } | { kind: 'pair'; side: string } | { kind: 'dock'; sheet: Sheet | null });
const sameView = (a: View | null, b: View) => a?.tab === b.tab && a.kind === b.kind
  && (a.kind !== 'pair' || (b.kind === 'pair' && a.side === b.side)) && (a.kind !== 'dock' || (b.kind === 'dock' && a.sheet === b.sheet));

/** Which panes are in front according to the tab's tree, available before the dock loads or measures. */
function treePlaces(sheet: Sheet): Record<string, PanePlace> {
  const first = sheet.panes[0]?.id;
  const out: Record<string, PanePlace> = {};
  const walk = (node: LayoutNode) => {
    if (node.type === 'group') {
      const active = node.panes.includes(sheet.selectedPaneId) ? sheet.selectedPaneId : node.active;
      const lone = node.panes.length === 1;
      for (const id of node.panes) out[id === first ? MAIN_PANE : id] = { visible: id === active, lone };
    } else node.children.forEach(walk);
  };
  walk(sheet.tree);
  return out;
}

/** The sheet's tree with `pane` active in its group; null if `pane` is not in the tree or already active. */
function activatePaneInTree(sheet: Sheet, pane: string): LayoutNode | null {
  const target = pane === MAIN_PANE ? sheet.panes[0]?.id : pane;
  if (!target) return null;
  let changed = false;
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.type === 'group') {
      if (!node.panes.includes(target) || node.active === target) return node;
      changed = true;
      return { ...node, active: target };
    }
    return { ...node, children: node.children.map(walk) };
  };
  const next = walk(sheet.tree);
  return changed ? next : null;
}

/** The surviving pane left where `closedPane` stood in `sheet`, else `MAIN_PANE`. */
function neighbourPane(sheet: Sheet | null, closedPane: string, surviving: ReadonlySet<string>): string {
  if (surviving.has(closedPane)) return closedPane;
  if (!sheet) return MAIN_PANE;
  const first = sheet.panes[0]?.id;
  const toPane = (id: string) => (id === first ? MAIN_PANE : id);
  const target = closedPane === MAIN_PANE ? first : closedPane;
  if (!target) return MAIN_PANE;
  const panesIn = (node: LayoutNode): string[] => (node.type === 'group' ? node.panes : node.children.flatMap(panesIn));
  const find = (node: LayoutNode): string | null | undefined => {
    if (node.type === 'group') {
      const at = node.panes.indexOf(target);
      if (at === -1) return undefined;
      for (let d = 1; d < node.panes.length; d += 1) {
        for (const i of [at + d, at - d]) {
          const id = node.panes[i];
          if (id !== undefined && surviving.has(toPane(id))) return toPane(id);
        }
      }
      return null;
    }
    const childIdx = node.children.findIndex(child => panesIn(child).includes(target));
    if (childIdx === -1) return undefined;
    const inner = find(node.children[childIdx]);
    if (typeof inner === 'string') return inner;
    for (let d = 1; d < node.children.length; d += 1) {
      for (const i of [childIdx + d, childIdx - d]) {
        const sibling = node.children[i];
        if (!sibling) continue;
        const hit = panesIn(sibling).map(toPane).find(id => surviving.has(id));
        if (hit !== undefined) return hit;
      }
    }
    return null;
  };
  const found = find(sheet.tree);
  return typeof found === 'string' ? found : MAIN_PANE;
}

/**
 * Which panes of the shown tab a person sees, and how. The arrangement comes from the tab list one commit after the screens, and the dock's code later still.
 * Until both are there the same tab stays as it was drawn before, and another one is `loading`: nothing is drawn in a place it does not have.
 */
export function usePanes({ mainTab, area, covered, arranged, arrange, onWork, gaveUp }: {
  mainTab: ReturnType<typeof useMainTabOptional>; area: RefObject<HTMLElement | null>; /** A review has the whole area. */ covered: boolean;
  arranged: Arranged; arrange: (tree: LayoutNode) => void; onWork: (pane: string) => void; /** The code of the tab list could not be loaded. */ gaveUp: boolean;
}) {
  const tab = mainTab?.tab ?? null;
  const ids = (mainTab?.sides ?? []).map(({ id }) => id);
  const told = arranged.tab === tab ? arranged.dock : null;
  const [first] = ids;
  let next: View | null = null;
  if (first === undefined) next = { tab, kind: 'one' };
  else if (told && told.panes.length === ids.length + 1 && ids.every(id => told.panes.some(pane => pane.id === id))) next = { tab, kind: 'dock', sheet: told };
  else if (ids.length === 1 && !told && (arranged.tab === tab || arranged.tab === null || gaveUp)) next = { tab, kind: 'pair', side: first };
  else if (gaveUp) next = { tab, kind: 'dock', sheet: null };
  const snapshot = useScreenModule(next?.kind === 'dock' || (next === null && ids.length > 1) ? tabDockModule : undefined);
  const Dock = snapshot.status === 'ready' ? snapshot.value.TabDock : null;

  const [front, setFront] = useState<{ tab: string | null; places: Readonly<Record<string, PanePlace>>; several: boolean } | null>(null);
  const onPlaces = useCallback((places: Readonly<Record<string, PanePlace>>, several: boolean) => {
    setFront(now => (now?.tab === tab && now.several === several && JSON.stringify(now.places) === JSON.stringify(places) ? now : { tab, places, several }));
  }, [tab]);
  const placed = next?.kind !== 'dock' || (Dock !== null && front?.tab === tab);
  const [last, setLast] = useState<View | null>(null);
  if (next && placed && !sameView(last, next)) setLast(next);
  const kept = last?.tab === tab ? last : null;
  const view = next && placed ? next : kept;
  /** Also before the first places are there: the dock says them as it is drawn. */
  const sheet = next?.kind === 'dock' ? next.sheet : view?.kind === 'dock' ? view.sheet : undefined;
  const fromTree = sheet ? treePlaces(sheet) : null;

  const placeOf = (pane: string): PanePlace | undefined => {
    if (view?.kind === 'dock') return front?.tab === tab ? front.places[pane] : fromTree?.[pane];
    if (view === null) {
      if (pane !== MAIN_PANE) return undefined;
      return snapshot.status === 'failed' ? { visible: true, lone: true } : fromTree?.[MAIN_PANE];
    }
    return { visible: pane === MAIN_PANE || (view.kind === 'pair' && view.side === pane), lone: true };
  };
  const inFront = [MAIN_PANE, ...ids].filter(pane => placeOf(pane)?.visible);

  // It belongs to the window: no history step and no layout keeps it.
  const [enlarged, setEnlarged] = useState<{ tab: string | null; pane: string } | null>(null);
  const width = useElementWidth(area, sheet !== undefined && !covered);
  const wide = view?.kind === 'dock' && !(width > 0 && width < STACK_BELOW);
  const maximized = wide && enlarged?.tab === tab && (enlarged.pane === MAIN_PANE || ids.includes(enlarged.pane)) ? enlarged.pane : null;
  if (enlarged && enlarged.pane !== maximized) setEnlarged(null);
  const maximize = useCallback((pane: string | null) => { setEnlarged(pane === null ? null : { tab, pane }); }, [tab]);
  const was = useRef<string | null>(null);
  // Runs after the dock's own effect, which gives focus to the pane's tab.
  useEffect(() => {
    const before = was.current;
    was.current = maximized;
    if (before === null || maximized !== null) return;
    const card = document.getElementById(paneElementId(before));
    const { activeElement } = document;
    if (!card || (activeElement !== document.body && !card.contains(activeElement) && !activeElement?.closest('[data-pane-dock]'))) return;
    (card.querySelector<HTMLElement>('[data-pane-maximize]') ?? card).focus({ preventScroll: true });
  }, [maximized]);

  // F4: go to a pane by id — bring it to the front if behind another tab or maximized pane, then focus it.
  const [wanted, setWanted] = useState<{ tab: string | null; pane: string } | null>(null);
  const focusPane = useCallback((pane: string) => {
    setEnlarged(now => (now && now.pane !== pane ? null : now));
    onWork(pane);
    setWanted({ tab, pane });
  }, [tab, onWork]);
  const wantedVisible = wanted ? placeOf(wanted.pane)?.visible === true : false;
  useLayoutEffect(() => {
    if (!wanted) return;
    if (wanted.tab !== tab || (wanted.pane !== MAIN_PANE && !ids.includes(wanted.pane))) { setWanted(null); return; }
    if (sheet && !treePlaces(sheet)[wanted.pane]?.visible) {
      const activated = activatePaneInTree(sheet, wanted.pane);
      if (activated) { arrange(activated); return; }
    }
    if (!wantedVisible) return;
    const card = document.getElementById(paneElementId(wanted.pane));
    if (!card || card.hidden) return;
    setWanted(null);
    card.focus({ preventScroll: true });
  }, [wanted, wantedVisible, tab, ids, sheet, arrange]);

  // F6: when the dock unmounts (e.g. Delete leaves a plain pair) while focus was on a dock tab, hand focus to the surviving neighbour pane.
  const lostDockFocus = useRef<{ tab: string | null; pane: string; sheet: Sheet | null } | null>(null);
  const sheetRef = useRef<Sheet | null>(null);
  useLayoutEffect(() => { sheetRef.current = sheet ?? null; }, [sheet]);
  const onFocusLost = useCallback((pane: string) => {
    lostDockFocus.current = { tab, pane, sheet: sheetRef.current };
  }, [tab]);
  const hasDock = Dock !== null && sheet !== undefined;
  useLayoutEffect(() => {
    if (hasDock || !lostDockFocus.current) return;
    const lost = lostDockFocus.current;
    lostDockFocus.current = null;
    if (lost.tab !== tab) return;
    if (document.activeElement !== document.body && document.activeElement !== null) return;
    const target = neighbourPane(lost.sheet, lost.pane, new Set([MAIN_PANE, ...ids]));
    (document.getElementById(paneElementId(target)) ?? document.getElementById(paneElementId(MAIN_PANE)))?.focus({ preventScroll: true });
  }, [hasDock, tab, ids]);

  return {
    kind: view?.kind ?? 'one', placeOf, inFront, focusPane,
    dock: Dock && sheet !== undefined ? { Dock, sheet, onPlaces, arrange, onFocusLost } : null,
    loading: view === null && snapshot.status !== 'failed',
    maximized, maximize, canMaximize: wide && front?.several === true,
  };
}
