import { stackedTree, visiblePanelIds } from './displayModel';
import { activate } from './engine/edit';
import { locate, type Layout } from './engine/tree';
import { dockGroups } from './schema';
import { dockRoot } from './workspaceGeometry';

/** The projection shared by the renderer and external cards. Workspace preview may override the active tab of a displayed group. */
export function projectDockLayout(layout: Layout, { narrow, panelIds, currentPanelId, maximizedPanelId, selection }: {
  narrow?: boolean;
  panelIds?: readonly string[];
  currentPanelId?: string;
  maximizedPanelId?: string | null;
  selection?: ReadonlyMap<string, string>;
}) {
  const root = dockRoot(layout);
  let displayed: Layout = narrow ? { mode: 'fit', root: stackedTree(root, currentPanelId, panelIds) } : layout;
  const display = dockRoot(displayed);
  if (selection) {
    for (const group of dockGroups(display)) {
      const first = group.panels[0];
      if (first === undefined) continue;
      const selected = selection.get(first);
      if (selected && group.active !== selected && group.panels.includes(selected)) displayed = activate(displayed, selected);
    }
  }
  const tree = selection ? dockRoot(displayed) : display;
  const maximized = !narrow && maximizedPanelId && locate(root, maximizedPanelId) ? maximizedPanelId : null;
  return { layout: displayed, tree, maximized, visible: visiblePanelIds(tree, maximized) };
}
