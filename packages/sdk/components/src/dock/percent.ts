import { isRecord } from '@ap/contracts';
import { activate, insert, insertDrop, removePanels, resizeBranchBoundary, resizeLayout, resizePair } from './engine/edit';
import { normalizeTree } from './engine/normalize';
import { CAP, FULL, UNIT, sumWeights } from './engine/shares';
import { isBranchRecord, locate, panelOrder as enginePanelOrder, readingOrder, type FreeNode, type Layout } from './engine/tree';
import { percentToUnits, weightFromPercent, type DockNode } from './schema';

type DockEdge = 'left' | 'right' | 'top' | 'bottom';
type DockDropPosition = 'center' | DockEdge;
export { readDockShare as readLegacyPercent } from './schema';

export type { DockDropPosition, DockEdge, DockNode };

const percentSumTolerance = 0.01;
const half = { ofTarget: FULL / 2 };

/** The released percent format accepts totals within one hundredth of 100. */
export function validPercentSizes(value: unknown, count: number): value is number[] {
  if (!Array.isArray(value) || value.length !== count) return false;
  let total = 0;
  for (const size of value) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return false;
    total += size;
  }
  return Math.abs(total - 100) <= percentSumTolerance;
}

type DockBranch = Extract<DockNode, { type: 'branch' }>;
type Originals = WeakMap<number[], DockBranch>;

/** Parse the released tree without using a panel declaration. */
export function decodeV1Tree(raw: unknown, panelIds?: readonly string[]): FreeNode | null {
  return decodeTree(raw, panelIds);
}

function decodeTree(raw: unknown, panelIds?: readonly string[], originals?: Originals): FreeNode | null {
  return normalizeTree(raw, panelIds ? new Set(panelIds) : undefined, (branch, count) => {
    const { sizes } = branch;
    if (!validPercentSizes(sizes, count)) return undefined;
    const weights = sizes.map(weightFromPercent);
    if (sumWeights(weights) > CAP) return undefined;
    originals?.set(weights, branch as DockBranch);
    return weights;
  });
}

export function encodeV1Tree(node: FreeNode, originals?: Originals, percent = (weight: number, total: number) => weight / total * 100): DockNode {
  if (node.type === 'group') return node;
  const original = originals?.get(node.sizes);
  const children = node.children.map((child) => encodeV1Tree(child, originals, percent));
  if (original?.children.every((child, index) => child === children[index])) return original;
  const total = original ? 0 : sumWeights(node.sizes);
  return {
    type: 'branch',
    dir: node.dir,
    sizes: original?.sizes ?? node.sizes.map((weight) => percent(weight, total)),
    children,
  };
}

export function normalizeDockTree(raw: unknown, panelIds: readonly string[]): DockNode {
  const ids = [...new Set(panelIds)];
  let root: FreeNode | null;
  try {
    root = decodeV1Tree(raw, ids);
  } catch {
    // A hostile value (for example, a throwing getter) is handled as an absent layout.
    root = null;
  }
  if (!root) return { type: 'group', panels: ids, active: ids[0] ?? '' };
  const ordered = enginePanelOrder(root);
  const present = new Set(ordered);
  const missing = ids.filter((id) => !present.has(id));
  const [active] = missing;
  const [first] = ordered;
  if (active !== undefined && first !== undefined) {
    const anchor = locate(root, first);
    if (!anchor) return encodeV1Tree(root);
    const added = insert(fit(root), { type: 'group', panels: missing, active },
      { panelId: first, position: 'center' }, half,
      { tabIndex: anchor.group.panels.length });
    root = fitRoot(added.layout);
  }
  return encodeV1Tree(root);
}

/** Validate the percent format before any repair; valid released trees may be nested. */
export function isValidDockTree(tree: unknown, panelIds: readonly string[]): boolean {
  const expected = new Set(panelIds);
  const seen = new Set<string>();
  const visiting = new Set<object>();
  function check(node: unknown): boolean {
    if (!isRecord(node) || visiting.has(node)) return false;
    if (node.type === 'group') {
      const { panels, active } = node;
      if (!Array.isArray(panels) || !panels.length || typeof active !== 'string' || !panels.includes(active)) return false;
      return panels.every((id: unknown) => {
        if (typeof id !== 'string' || !expected.has(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }
    if (!isBranchRecord(node)
      || node.children.length < 2 || !validPercentSizes(node.sizes, node.children.length)) return false;
    visiting.add(node);
    const valid = node.children.every(check);
    visiting.delete(node);
    return valid;
  }
  return check(tree) && seen.size === expected.size;
}

export function dockGroupsInReadingOrder(tree: DockNode) {
  const root = decodeV1Tree(tree);
  return root ? readingOrder(root) : [];
}

const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });

function fitRoot(layout: Layout): FreeNode {
  // Board edits start in fit mode and reject stack-only drop targets.
  return (layout as Extract<Layout, { mode: 'fit' }>).root;
}

function editTree(tree: DockNode, edit: (root: FreeNode, originals: Originals) => FreeNode): DockNode {
  const originals: Originals = new WeakMap();
  const root = decodeTree(tree, undefined, originals);
  if (!root) throw new RangeError('dock: empty layout');
  const next = edit(root, originals);
  return next === root ? tree : encodeV1Tree(next, originals);
}

function requirePanel(root: FreeNode, panelId: string) {
  const found = locate(root, panelId);
  if (!found) throw new RangeError(`dock: unknown panel "${panelId}"`);
  return found.group;
}

export function panelOrder(tree: DockNode): string[] {
  return enginePanelOrder(tree);
}

export function groupOf(tree: DockNode, panelId: string): { panels: string[]; active: string } | undefined {
  const group = locate(tree, panelId)?.group;
  return group && { panels: [...group.panels], active: group.active };
}

export function activatePanel(tree: DockNode, panelId: string): DockNode {
  return editTree(tree, (root) => {
    requirePanel(root, panelId);
    return fitRoot(activate(fit(root), panelId));
  });
}

export function movePanel(tree: DockNode, panelId: string, target: { panelId: string; position: DockDropPosition }): DockNode {
  return editTree(tree, (root) => {
    const source = requirePanel(root, panelId);
    if (source === requirePanel(root, target.panelId)) {
      if (target.position === 'center') return fitRoot(activate(fit(root), panelId));
      if (source.panels.length === 1) return root;
    }
    const { layout: removed } = removePanels(fit(root), new Set([panelId]));
    if (!removed) return root;
    const { layout: placed } = insert(removed, { type: 'group', panels: [panelId], active: panelId }, target, half);
    return placed === removed ? root : fitRoot(placed);
  });
}

export function addPanel(tree: DockNode, panelId: string, near: { panelId: string; position: 'center' | 'right' | 'bottom' }): DockNode {
  return editTree(tree, (root) => {
    if (locate(root, panelId)) throw new RangeError(`dock: panel "${panelId}" already exists`);
    requirePanel(root, near.panelId);
    return fitRoot(insert(fit(root), { type: 'group', panels: [panelId], active: panelId }, near, half).layout);
  });
}

export function removePanel(tree: DockNode, panelId: string): DockNode {
  return editTree(tree, (root) => {
    const before = fit(root);
    const { layout } = removePanels(before, new Set([panelId]));
    if (!layout) throw new RangeError('dock: cannot remove the last panel');
    if (layout === before) throw new RangeError(`dock: unknown panel "${panelId}"`);
    return fitRoot(layout);
  });
}

export function resizeBoundary(tree: DockNode, branchPath: readonly number[], index: number, deltaPercent: number, minPercent: [number, number]): DockNode {
  // Paths in the released host API address the released tree, including same-direction nesting.
  function resize(node: DockNode, depth: number): DockNode {
    if (node.type !== 'branch') throw new RangeError('dock: no branch at that path');
    if (depth < branchPath.length) {
      const at = branchPath[depth];
      if (at === undefined) throw new RangeError('dock: no branch at that path');
      const child = node.children[at];
      if (!child) throw new RangeError('dock: no branch at that path');
      const updated = resize(child, depth + 1);
      return updated === child ? node : { ...node, children: node.children.map((item, i) => i === at ? updated : item) };
    }
    if (!Number.isInteger(index) || index < 0 || index + 1 >= node.children.length) {
      throw new RangeError('dock: no boundary at that index');
    }
    const previous = node.sizes.map(percentToUnits);
    const sizes = resizePair(previous, index, percentToUnits(deltaPercent), [percentToUnits(minPercent[0]), percentToUnits(minPercent[1])]);
    if (sizes === previous) return node;
    const left = sizes[index];
    const right = sizes[index + 1];
    if (left === undefined || right === undefined) return node;
    const percent = [...node.sizes];
    percent[index] = left / UNIT;
    percent[index + 1] = right / UNIT;
    return { ...node, sizes: percent };
  }
  return resize(tree, 0);
}

/** Decode the released tree once so Board edits address the same integer layout it draws. */
export function preparePercentDockLayout(tree: DockNode) {
  const originals: Originals = new WeakMap();
  const root = decodeTree(tree, undefined, originals);
  const layout = fit(root ?? { type: 'group', panels: [], active: '' });
  return {
    layout,
    apply(edit: import('./dockTypes').DockEdit): DockNode {
      if (!root) return tree;
      const next = fitRoot(applyBoardEdit(layout, root, edit));
      return next === root ? tree : encodeV1Tree(next, originals,
        edit.kind === 'resizeBoundary' ? (weight, total) => weight * 100 / total : undefined);
    },
  };
}

function applyBoardEdit(layout: Layout, root: FreeNode, edit: import('./dockTypes').DockEdit): Layout {
  switch (edit.kind) {
    case 'activate':
      return activate(layout, edit.panelId);
    case 'resizeBoundary':
      return resizeBranchBoundary(layout, edit.path, edit.index, edit.delta, edit.minimums);
    case 'resize':
      return resizeLayout(layout, edit.path, edit.px, edit.index, edit.limits).layout;
    case 'drop': {
      const first = edit.panels[0];
      if (!first || 'below' in edit.target) return layout;
      const source = locate(root, first)?.group;
      const destination = 'panelId' in edit.target ? locate(root, edit.target.panelId)?.group : undefined;
      if (source && destination === source) {
        if ('position' in edit.target && edit.target.position === 'center' && edit.tabIndex === undefined) return layout;
        if (edit.panels.length === source.panels.length) return layout;
      }
      const removed = removePanels(layout, new Set(edit.panels)).layout;
      if (!removed) return layout;
      const active = source && edit.panels.includes(source.active) ? source.active : first;
      const group = { type: 'group' as const, panels: edit.panels, active };
      const at = edit.tabIndex === undefined ? undefined : { tabIndex: edit.tabIndex };
      const placed = insertDrop(layout, removed, group, edit.target, at);
      return placed === removed ? layout : activate(placed, active);
    }
    case 'structure':
      return fit(edit.root);
    case 'float':
    case 'resizeRow':
    default:
      return layout;
  }
}
