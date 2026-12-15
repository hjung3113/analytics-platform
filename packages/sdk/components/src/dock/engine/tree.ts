import { isRecord } from '@ap/contracts';
import { CAP, FULL, allot, refine, sumWeights } from './shares';

export type Weight = number;
export type FreeGroup = { type: 'group'; panels: string[]; active: string };
export type FreeBranch = { type: 'branch'; dir: 'row' | 'column'; sizes: Weight[]; children: FreeNode[] };
export type FreeNode = FreeGroup | FreeBranch;
export type StackRow = { node: FreeGroup | (FreeBranch & { dir: 'row' }); px?: number };
export type Layout = { mode: 'fit'; root: FreeNode } | { mode: 'stack'; rows: StackRow[] };

export function isBranchRecord(node: Record<string, unknown>): node is Record<string, unknown> & {
  type: 'branch'; dir: FreeBranch['dir']; children: unknown[];
} {
  return node.type === 'branch' && (node.dir === 'row' || node.dir === 'column') && Array.isArray(node.children);
}

export function validSizes(sizes: unknown, count: number): sizes is number[] {
  if (!Array.isArray(sizes) || sizes.length !== count) return false;
  let total = 0;
  for (const size of sizes) {
    if (!Number.isInteger(size) || size < 1) return false;
    total += size;
    if (total > CAP) return false;
  }
  return true;
}

export type FlattenShares = { k: number; before: number[] };

export function flattenChild(parent: FreeBranch, index: number, child: FreeBranch) {
  const slot = parent.sizes[index];
  if (slot === undefined || slot <= 0) return { branch: parent, k: 1, rebased: false };
  const total = sumWeights(child.sizes);
  if (total <= 0) return { branch: parent, k: 1, rebased: false };
  const k = Math.ceil(total / slot);
  const rebased = sumWeights(parent.sizes) * k > CAP;
  const reserve = (at: number) => at === index ? child.children.length : 1;
  const reserved = parent.sizes.map((_, at) => reserve(at));
  const outer = rebased
    ? allot(FULL - sumWeights(reserved), parent.sizes).map((weight, at) => weight + reserve(at))
    : refine(parent.sizes, k);
  const weight = outer[index];
  if (weight === undefined) return { branch: parent, k: 1, rebased: false };
  const inner = rebased
    ? allot(weight - child.children.length, child.sizes).map((entry) => entry + 1)
    : allot(weight, child.sizes);
  const sizes = [...outer.slice(0, index), ...inner, ...outer.slice(index + 1)];
  const children = [...parent.children.slice(0, index), ...child.children, ...parent.children.slice(index + 1)];
  return { branch: { ...parent, sizes, children }, k, rebased };
}

export function nodeAt(root: FreeNode, path: readonly number[]): FreeNode | undefined {
  let node: FreeNode | undefined = root;
  for (const index of path) {
    if (node?.type !== 'branch') return undefined;
    node = node.children[index];
  }
  return node;
}

export function locate(root: FreeNode, panelId: string): { group: FreeGroup; path: number[] } | undefined {
  function visit(node: FreeNode, path: number[]): { group: FreeGroup; path: number[] } | undefined {
    if (node.type === 'group') {
      return node.panels.includes(panelId) ? { group: node, path } : undefined;
    }
    for (const [index, child] of node.children.entries()) {
      const result = visit(child, [...path, index]);
      if (result) return result;
    }
    return undefined;
  }
  return visit(root, []);
}

export function locatePanel(layout: Layout, panelId: string) {
  if (layout.mode === 'fit') {
    const match = locate(layout.root, panelId);
    return match && { ...match, row: 0 };
  }
  for (const [row, { node }] of layout.rows.entries()) {
    const match = locate(node, panelId);
    if (match) return { ...match, row };
  }
  return undefined;
}

export function groups(node: FreeNode): FreeGroup[] {
  return node.type === 'group' ? [node] : node.children.flatMap(groups);
}

export function panelOrder(node: FreeNode): string[] {
  const ids: string[] = [];
  function visit(current: FreeNode) {
    if (current.type === 'group') {
      for (const id of current.panels) ids.push(id);
    } else {
      for (const child of current.children) visit(child);
    }
  }
  visit(node);
  return ids;
}

export function isValidTree(root: unknown, allowed: ReadonlySet<string>): root is FreeNode {
  const seen = new Set<string>();
  const seenNodes = new Set<object>();
  function visit(node: unknown, parentDir?: FreeBranch['dir']): boolean {
    if (!isRecord(node) || seenNodes.has(node)) return false;
    seenNodes.add(node);
    if (node.type === 'group') {
      const { panels, active } = node;
      if (!Array.isArray(panels) || panels.length === 0 || typeof active !== 'string' || !panels.includes(active)) return false;
      for (const id of panels) {
        if (typeof id !== 'string' || !allowed.has(id) || seen.has(id)) return false;
        seen.add(id);
      }
      return true;
    }
    if (!isBranchRecord(node)) return false;
    const { dir, children, sizes } = node;
    return dir !== parentDir && children.length >= 2 && validSizes(sizes, children.length)
      && children.every((child) => visit(child, dir));
  }
  return visit(root);
}

export function isColumn(node: FreeNode): node is FreeBranch & { dir: 'column' } {
  return node.type === 'branch' && node.dir === 'column';
}

export function isStackRowNode(node: FreeNode): node is StackRow['node'] {
  return node.type === 'group' || node.dir === 'row';
}

/** Compare coordinate fractions across branches without picking a viewport size. */
export function readingOrder(root: FreeNode): FreeGroup[] {
  // A coordinate can contain the product of several branch totals.
  type Coordinate = { offset: bigint; span: bigint; denominator: bigint };
  const origin: Coordinate = { offset: 0n, span: 1n, denominator: 1n };
  const placed: { group: FreeGroup; x: Coordinate; y: Coordinate }[] = [];
  function walk(node: FreeNode, x: Coordinate, y: Coordinate): void {
    if (node.type === 'group') {
      placed.push({ group: node, x, y });
      return;
    }
    const total = node.sizes.reduce((sum, size) => sum + BigInt(size), 0n);
    const along = node.dir === 'row' ? x : y;
    let offset = along.offset * total;
    for (const [index, child] of node.children.entries()) {
      const weight = node.sizes[index];
      if (weight === undefined || weight <= 0) throw new RangeError('dock: missing or invalid track weight');
      const span = along.span * BigInt(weight);
      const coordinate = { offset, span, denominator: along.denominator * total };
      if (node.dir === 'row') walk(child, coordinate, y);
      else walk(child, x, coordinate);
      offset += span;
    }
  }
  function compare(a: Coordinate, b: Coordinate): number {
    const delta = a.offset * b.denominator - b.offset * a.denominator;
    return Number(delta > 0n) - Number(delta < 0n);
  }
  walk(root, origin, origin);
  return placed.sort((a, b) => compare(a.y, b.y) || compare(a.x, b.x)).map(({ group }) => group);
}
