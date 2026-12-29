import { projectDock, removePanel } from '@ap/components/dock';
import { cellOf } from '@ap/kernel/host';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupHolding, groupsOf, toDockTree } from '../board/boardDockTree';
import { GRID_GAP, PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH } from '../board/layout';
import type { LayoutNode, Sheet } from '../board/boardTypes';
import type { PanePlaces } from '../tabs/menuPick';
import { GAP, MAIN_PANE } from './sideSplit';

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
  tree: LayoutNode;
  narrow: boolean;
  width: number;
  scrolls: boolean;
  enlarged: readonly string[] | null;
  placesKey: string;
  places: PanePlaces;
  cardBoxes: Readonly<Partial<Record<string, CardBox>>>;
};

type Target = { sheet: Sheet | null; paneIds: readonly string[] };
type Arrangement = Pick<TabDrawing, 'tree' | 'narrow' | 'enlarged'>;
type Box = { width: number; height: number };
const firstOf = (sheet: Sheet | null) => sheet?.panes[0].id ?? 'main';
const idsOf = (target: Target) => target.sheet?.panes.map(({ id }) => id) ??
  target.paneIds.map(id => id === MAIN_PANE ? firstOf(target.sheet) : id);

/** Draw a prepared dock target in the frame's border box. The caller supplies prior state only for the same owner and tab. */
export function draw(
  target: Target,
  box: Box,
  before: Arrangement | null,
  requested: string | null,
  working: string,
): TabDrawing {
  const ids = idsOf(target);
  const base = dockBaseTree(target.sheet, ids, before?.tree ?? null);
  const first = firstOf(target.sheet);
  const requestedId = requested === MAIN_PANE ? first : requested;
  const asked = requestedId !== null && ids.includes(requestedId) ? requestedId : null;
  const tree = asked === null ? base : activateInTree(base, asked);
  const narrow = isNarrowDock(box.width - 2 * GAP, before?.narrow);
  const enlarged = !narrow && before?.enlarged ? followEnlarged(before.enlarged, tree, asked) : null;
  return project(first, ids, box, { tree, narrow, enlarged }, asked ?? working);
}

/** Fit the committed arrangement to the current address and box when the interactive dock is unavailable. */
export function refit(
  kept: { sheet: Sheet | null; layout: Arrangement },
  paneIds: readonly string[],
  box: Box,
  requested: string | null,
  working: string,
): TabDrawing {
  const first = firstOf(kept.sheet);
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
    tree, narrow, enlarged, width: projection.width, scrolls: projection.width > width,
    // Keep tab order as well as the geometry of the groups that are drawn.
    placesKey: JSON.stringify(projection.places.filter(place => place.box !== null)),
    places: Object.fromEntries(entries.map(([pane, { visible, lone, group }]) => [pane, { visible, lone, group }])),
    cardBoxes: Object.fromEntries(entries.flatMap(([pane, { visible, box }]) => visible && box
      ? [[pane, frameCardBox(box)]] : [])),
  };
}
