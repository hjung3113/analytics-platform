import type { PanelWorkspaceLayout, WorkspacePreset } from './types';

/**
 * The declared layout with only the panels in `ids`. An absent panel leaves its group, an empty group goes with its weight, and a branch
 * left with one child becomes that child at the branch's own weight. Weights are relative, so the remaining siblings share the freed space
 * in proportion. `normalizeTree` cannot do this: it flattens nested rows first, which gives other weights.
 */
export function layoutOfPanels(layout: PanelWorkspaceLayout, ids: ReadonlySet<string>): PanelWorkspaceLayout | undefined {
  if (layout.type === 'group') {
    const panels = layout.panels.filter(id => ids.has(id));
    return panels.length ? { type: 'group', panels } : undefined;
  }
  const sizes: number[] = [];
  const children: PanelWorkspaceLayout[] = [];
  for (const [index, child] of layout.children.entries()) {
    const kept = layoutOfPanels(child, ids);
    const weight = layout.sizes[index];
    if (!kept || weight === undefined) continue;
    sizes.push(weight);
    children.push(kept);
  }
  return children.length < 2 ? children[0] : { type: 'branch', dir: layout.dir, sizes, children };
}

const panelsOf = (layout: PanelWorkspaceLayout): string[] => layout.type === 'group' ? layout.panels : layout.children.flatMap(panelsOf);

/** Whether two declarations place the panels they share alike. Panels that only one of them has came or went; they do not change the arrangement. */
export function sameArrangement(left: WorkspacePreset, right: WorkspacePreset): boolean {
  if (left.id !== right.id) return false;
  const others = new Set(panelsOf(right.layout));
  const shared = new Set(panelsOf(left.layout).filter(id => others.has(id)));
  return JSON.stringify(layoutOfPanels(left.layout, shared)) === JSON.stringify(layoutOfPanels(right.layout, shared));
}
