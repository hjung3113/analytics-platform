import { DOCK_STRIP_HEIGHT, minAlong } from './displayModel';
import { projectDockLayout } from './dockProjection';
import type { DockPlace } from './dockTypes';
import { dockGeometry, measureDock } from './layoutGeometry';
import { encodeV1Tree, preparePercentDockLayout, type DockNode } from './percent';

type DockSize = { width: number; height: number };
type ProjectedPlace = Pick<DockPlace, 'panelId' | 'visible' | 'lone'> & {
  group: number;
  /** Relative to the dock. A group hidden by maximize has no layout box. */
  box: Pick<DockPlace, 'left' | 'top' | 'width' | 'height'> | null;
};

/** First boxes for external cards, before the dock can report their live positions. */
export function projectDock(tree: DockNode, options: {
  box: DockSize;
  minPanelSize: DockSize;
  /** The host can grow the whole dock with its cards and scroll them together. */
  fitWidth?: boolean;
  panelIds?: readonly string[];
  narrow?: boolean;
  maximizedPanelId?: string | null;
  currentPanelId?: string;
}): { tree: DockNode; visible: ReadonlySet<string>; places: ProjectedPlace[]; width: number } {
  const { box, minPanelSize, fitWidth, panelIds, narrow, maximizedPanelId, currentPanelId } = options;
  const { layout } = preparePercentDockLayout(tree);
  const projected = projectDockLayout(layout, { narrow, panelIds, maximizedPanelId, currentPanelId });
  const shownTree = encodeV1Tree(projected.tree);
  // A column shares width; a row combines its track floors. Gaps are cut out of those tracks by the dock.
  const width = fitWidth && projected.maximized === null && shownTree.type === 'branch'
    ? Math.max(box.width, minAlong(shownTree, 'row', minPanelSize))
    : box.width;
  const { groups } = measureDock(dockGeometry(projected.layout, new Map(), minPanelSize), { ...box, width }, { scrolls: false });
  const places = groups.flatMap(({ group, box: measured }, index): ProjectedPlace[] => {
    const maximized = projected.maximized;
    const shown = maximized === null || group.panels.includes(maximized);
    const lone = group.panels.length === 1;
    const { x, y, width, height } = maximized === null ? measured : { x: 0, y: 0, ...box };
    // A lone card covers the whole group. A grouped card occupies the slot below the strip and inside the 1px frame.
    const content = !shown ? null : lone ? { left: x, top: y, width, height } : {
      left: x + 1, top: y + 1 + DOCK_STRIP_HEIGHT, width: Math.max(0, width - 2), height: Math.max(0, height - 2 - DOCK_STRIP_HEIGHT),
    };
    return group.panels.map(panelId => ({ panelId, visible: projected.visible.has(panelId), lone, group: index, box: content }));
  });
  return { tree: shownTree, visible: projected.visible, places, width };
}
