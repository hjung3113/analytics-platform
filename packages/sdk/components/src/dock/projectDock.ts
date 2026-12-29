import { DOCK_STRIP_HEIGHT } from './displayModel';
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
  panelIds?: readonly string[];
  narrow?: boolean;
  maximizedPanelId?: string | null;
  currentPanelId?: string;
}): { tree: DockNode; visible: ReadonlySet<string>; places: ProjectedPlace[] } {
  const { box, minPanelSize, panelIds, narrow, maximizedPanelId, currentPanelId } = options;
  const { layout } = preparePercentDockLayout(tree);
  const projected = projectDockLayout(layout, { narrow, panelIds, maximizedPanelId, currentPanelId });
  const { groups } = measureDock(dockGeometry(projected.layout, new Map(), minPanelSize), box, { scrolls: false });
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
  return { tree: encodeV1Tree(projected.tree), visible: projected.visible, places };
}
