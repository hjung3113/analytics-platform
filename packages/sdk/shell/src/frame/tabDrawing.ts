import { projectDock, removePanel } from '@ap/components/dock';
import type { RefObject } from 'react';
import { cellOf, drawnPane, recordPlace, sideIdsOver, sidePlace, type Place } from '@ap/kernel/host';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupHolding, groupsOf, toDockTree } from '../tabs/layout/dockTree';
import { GRID_GAP, PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH } from '../tabs/layout/geometry';
import type { LayoutNode, Sheet } from '../tabs/layout/types';
import type { LiveTabsHandle, PanePlaces } from '../tabs/menuPick';
import { GAP, MAIN_PANE } from './sideSplit';
import type { Box as FrameBox, Drawn, Picture } from './usePanes';

/** The inner dock stacks below 692px, corresponding to 708px across the padded frame. */
const STACK_BELOW = 2 * PANE_MIN_WIDTH + GRID_GAP;
export const MIN_PANEL_SIZE = { width: PANE_MIN_WIDTH, height: PANE_HEADER_HEIGHT + PANE_BODY_MIN_HEIGHT };

export const isNarrowDock = (width: number, before = false) => width > 0 ? width < STACK_BELOW : before;

export function dockBaseTree(sheet: Sheet | null, ids: readonly string[], own: LayoutNode | null): LayoutNode {
  if (sheet) return effectiveTree(sheet);
  const ownIds = own && groupsOf(own).flatMap(({ panes }) => panes);
  return own && ownIds?.length === ids.length && ownIds.every(id => ids.includes(id)) ? own : defaultTree(ids);
}

/** The group of `tree` that has one of the cells `cells`. */
const groupWith = (tree: LayoutNode, cells: readonly string[]) => groupsOf(tree).find(({ panes }) => panes.some(id => cells.includes(cellOf(id))));
/**
 * The cells of the enlarged group, `was` until now, in the arrangement `tree`: null when none of them is there, or only one group is left. Where they stand in
 * several groups now, it is the one with `asked`, the screen to be shown. The same list while they are the same.
 */
export function followEnlarged(was: readonly string[], tree: LayoutNode, asked: string | null): readonly string[] | null {
  const cells = asked !== null && was.includes(cellOf(asked)) ? [cellOf(asked)] : was;
  const now = groupsOf(tree).length < 2 ? undefined : (groupWith(tree, cells) ?? groupWith(tree, was))?.panes.map(cellOf);
  if (!now || (asked !== null && !now.includes(cellOf(asked)))) return null;
  return now.join() === was.join() ? was : now;
}

export const enlargedPanel = (tree: LayoutNode, cells: readonly string[] | null) =>
  cells ? groupWith(tree, cells)?.active ?? null : null;

type CardBox = { left: number; top: number; width: number; height: number };
export const frameCardBox = ({ left, top, width, height }: CardBox): CardBox =>
  ({ left: left + GAP, top: top + GAP, width, height });

type TabDrawing = {
  firstPaneId: string;
  tree: LayoutNode;
  narrow: boolean;
  width: number;
  scrolls: boolean;
  enlarged: readonly string[] | null;
  places: PanePlaces;
  cardBoxes: Readonly<Partial<Record<string, CardBox>>>;
};

type Target = { sheet: Sheet | null; paneIds: readonly string[]; first?: string };
type Arrangement = Pick<TabDrawing, 'tree' | 'narrow' | 'enlarged'>;
type Box = { width: number; height: number };
const idsOf = ({ sheet, paneIds }: Target, first: string) => sheet?.panes.map(({ id }) => id) ??
  paneIds.map(id => id === MAIN_PANE ? first : id);

/** Draw a prepared dock target in the frame's border box. The caller supplies prior state only for the same owner and tab. */
export function draw(
  target: Target,
  box: Box,
  before: Arrangement | null,
  requested: string | null,
  working: string,
): TabDrawing {
  const first = target.sheet?.panes[0].id ?? target.first ?? sideIdsOver(target.paneIds.filter(id => id !== MAIN_PANE))('main');
  const ids = idsOf(target, first);
  const base = dockBaseTree(target.sheet, ids, before?.tree ?? null);
  const requestedId = requested === MAIN_PANE ? first : requested;
  const asked = requestedId !== null && ids.includes(requestedId) ? requestedId : null;
  const tree = asked === null ? base : activateInTree(base, asked);
  const narrow = isNarrowDock(box.width - 2 * GAP, before?.narrow);
  const enlarged = !narrow && before?.enlarged ? followEnlarged(before.enlarged, tree, asked) : null;
  return project(first, ids, box, { tree, narrow, enlarged }, asked ?? working);
}

/** Fit the committed arrangement to the current address and box when the interactive dock is unavailable. */
export function refit(
  kept: { layout: Arrangement & { firstPaneId: string } },
  paneIds: readonly string[],
  box: Box,
  requested: string | null,
  working: string,
): TabDrawing {
  const { firstPaneId: first } = kept.layout;
  const ids = paneIds.map(pane => pane === MAIN_PANE ? first : pane);
  let { tree } = kept.layout;
  for (const { panes } of groupsOf(tree)) {
    for (const pane of panes) {
      if (!ids.includes(pane)) tree = fromDockTree(removePanel(toDockTree(tree), pane));
    }
  }
  const { enlarged: before, narrow } = kept.layout;
  const enlarged = before ? followEnlarged(before, tree, null) : null;
  const asked = requested === MAIN_PANE ? first : requested;
  return project(first, ids, box, { tree, narrow, enlarged }, asked !== null && groupHolding(tree, asked) ? asked : working);
}

type DockPicture = Extract<Picture, { kind: 'dock' }>;

export function drawPicture(kept: Picture | null, owner: string, tab: string | null, first: string | undefined, box: FrameBox, sheet: Sheet | null,
  ids: readonly string[], requested: Place | null, working: Place, part: DockPicture['part']): DockPicture {
  if (kept?.kind === 'dock' && !kept.fitted && kept.box === box && kept.sheet === sheet
    && kept.first === first && kept.requested === requested && kept.working === working) return kept;
  const before = kept?.kind === 'dock' ? kept.layout : null;
  const paneIds = [MAIN_PANE, ...ids];
  return { owner, tab, first, kind: 'dock', box, sheet, ids: paneIds, requested, working, part,
    layout: draw({ sheet, paneIds, first }, box, before, role(requested, first, paneIds), role(working, first, paneIds) ?? MAIN_PANE) };
}

function role(place: Place | null, first: string | undefined, ids: readonly string[]) {
  return place === null ? null : drawnPane(place, first, id => ids.includes(id), ids.includes(MAIN_PANE)) ?? null;
}

export function fitPicture(rollback: DockPicture, measured: FrameBox | null, paneIds: readonly string[], requested: Place | null, working: Place): DockPicture {
  // The committed dock supplies its arrangement and projector even if a download failed.
  const box = measured ?? rollback.box;
  return { ...rollback, box, ids: paneIds, requested, working, fitted: true,
    layout: refit(rollback, paneIds, box, role(requested, rollback.first, paneIds), role(working, rollback.first, paneIds) ?? MAIN_PANE) };
}

export function showPicture(dock: DockPicture, part: DockPicture['part'] | null, canWrite: boolean,
  restoreFocus: RefObject<Place | null>, setDrawn: (update: (now: Drawn) => Drawn) => void, arrange?: LiveTabsHandle['arrange'],
  closePane?: (pane: string, onWritten?: () => void) => void) {
  const redraw = (patch: Partial<Pick<DockPicture['layout'], 'tree' | 'enlarged'>>) => {
    if (!part || !canWrite) return;
    setDrawn(now => {
      const view = now.view;
      if (now.failure || view?.kind !== 'dock' || view.box.key !== dock.box.key) return now;
      const { sheet, ids, box, layout, requested, working } = view;
      return { ...now, view: { ...view, layout: draw({ sheet, paneIds: ids, first: view.first }, box, { ...layout, ...patch },
        role(requested, view.first, ids), role(working, view.first, ids) ?? MAIN_PANE) } };
    });
  };
  const onMaximized = (enlarged: readonly string[] | null) => {
    if (!part || !canWrite) return;
    const panel = enlarged === null ? enlargedPanel(dock.layout.tree, dock.layout.enlarged) : null;
    restoreFocus.current = panel === null ? null : recordPlace(dock.first, panel === dock.layout.firstPaneId ? 'main' : sidePlace(panel));
    redraw({ enlarged });
  };
  const writeDock = canWrite ? (tab: string | null, tree: LayoutNode, interrupted?: boolean) => {
    if (!dock.sheet) redraw({ tree });
    else if (tab === dock.sheet.id) arrange?.(dock.owner, tab, tree, interrupted);
  } : undefined;
  return {
    kind: dock.kind, places: dock.layout.places, scrollArea: dock.layout.scrolls ? scrollArea(dock.layout.width) : undefined,
    cardBox: dock.layout.cardBoxes, cardOf: (pane: string) => dock.part.placedCard(dock.layout.places[pane]?.lone),
    corner: (!dock.fitted && part?.sizeButton(dock, onMaximized)) || null, writeDock, onMaximized, closePane: canWrite ? closePane : undefined,
  };
}

export function dockHeight(area: HTMLElement, borderHeight: number) {
  // The border width alone decides whether we scroll. A classic scrollbar only changes the drawing height.
  const clientHeight = area.clientHeight;
  return area.offsetHeight > clientHeight ? clientHeight : borderHeight;
}

function scrollArea(width: number) {
  return {
    // Leave the same floor before and after the drawing.
    width: `${width + 2 * GAP}px`,
    // Chromium scrolls to a focused button only when none of it shows. The padding, as wide as a short button, counts one cut at the edge as hidden.
    className: 'overflow-x-auto scroll-px-15 overflow-y-hidden scrollbar-pane-floor before:pointer-events-none before:absolute before:top-0 before:left-0 before:h-px before:w-(--pane-scroll-width)',
  };
}

function project(first: string, ids: readonly string[], box: Box, arrangement: Arrangement, working: string): TabDrawing {
  const { tree, enlarged } = arrangement;
  const width = Math.max(0, box.width - 2 * GAP);
  const narrow = isNarrowDock(width, arrangement.narrow);
  const projection = projectDock(toDockTree(tree), {
    box: { width, height: Math.max(0, box.height - 2 * GAP) },
    fitWidth: true, narrow, panelIds: ids, maximizedPanelId: enlargedPanel(tree, enlarged),
    currentPanelId: working === MAIN_PANE ? first : working, minPanelSize: MIN_PANEL_SIZE,
  });
  const entries = projection.places.map(({ panelId, ...place }) => [panelId === first ? MAIN_PANE : panelId, place] as const);
  return {
    firstPaneId: first, tree, narrow, enlarged, width: projection.width, scrolls: projection.width > width,
    places: Object.fromEntries(entries.map(([pane, { visible, lone, group }]) => [pane, { visible, lone, group }])),
    cardBoxes: Object.fromEntries(entries.flatMap(([pane, { visible, box }]) => visible && box
      ? [[pane, frameCardBox(box)]] : [])),
  };
}
