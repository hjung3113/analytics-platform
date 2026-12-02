import { isRecord } from '@ap/contracts';
import { panelOrder } from '../dock/commands';
import { dockBranch, normalizeDockTree, type DockNode } from '../dock/schema';
import { roundRowPx, topLevelRows } from './workspaceRows';

export type SharedRow = { id: string; panels: readonly string[] };
export type SharedRowSize = { id: string; share?: number; height?: number; widths?: Record<string, number> };

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const share = (value: unknown): value is number => positive(value) && value <= 100;
const stableShare = (value: number) => Number(value.toPrecision(12));
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function readSharedRowSizes(raw: unknown): SharedRowSize[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(entry => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return [];
    const widths = isRecord(entry.widths) ? Object.entries(entry.widths).filter((pair): pair is [string, number] => share(pair[1])) : [];
    return [{
      id: entry.id,
      ...(share(entry.share) && entry.share < 100 ? { share: entry.share } : {}),
      ...(positive(entry.height) && entry.height <= 20000 ? { height: roundRowPx(entry.height) } : {}),
      ...(widths.length > 1 ? { widths: Object.fromEntries(widths) } : {}),
    }];
  });
}

function rowMembers(row: DockNode): string[] {
  const children = row.type === 'branch' && row.dir === 'row' ? row.children : [row];
  if (children.some(child => child.type !== 'group' || child.panels.length !== 1)) return [];
  return panelOrder(row);
}

export function sharedRowOf(row: DockNode, declarations: readonly SharedRow[]) {
  const members = rowMembers(row);
  return members.length ? declarations.find(item => members.every(id => item.panels.includes(id))) : undefined;
}

export type LegacyFitShare = { panels: readonly string[]; share: number };

/** Read fit shares by the stored panels before visibility can redistribute them. */
export function legacyFitShares(layout: DockNode, primaryId: string): LegacyFitShare[] {
  if (layout.type !== 'branch' || layout.dir !== 'column') return [];
  return layout.children.flatMap((row, index) => {
    const panels = rowMembers(row);
    return panels.length && !panels.includes(primaryId) ? [{ panels, share: layout.sizes[index]! }] : [];
  });
}

/** Save only dimensions changed by a resize in the same arrangement. Hidden columns keep their relative weights. */
export function rememberSharedRowSizes(previous: DockNode, layout: DockNode, declarations: readonly SharedRow[], sizes: readonly SharedRowSize[], { stack, previousHeights, heights }: {
  stack: boolean; previousHeights?: readonly number[]; heights?: readonly number[];
}): SharedRowSize[] {
  const result = new Map(sizes.map(value => [value.id, value]));
  const beforeRows = topLevelRows(previous);
  topLevelRows(layout).forEach((row, index) => {
    const declaration = sharedRowOf(row, declarations);
    if (!declaration) return;
    const old = result.get(declaration.id);
    const height = stack && heights?.[index] !== previousHeights?.[index] ? heights?.[index] : undefined;
    const rowShare = !stack && previous.type === 'branch' && layout.type === 'branch' && layout.dir === 'column'
      && previous.sizes[index] !== layout.sizes[index] ? layout.sizes[index] : undefined;
    const before = beforeRows[index];
    let widths: SharedRowSize['widths'];
    if (row.type === 'branch' && before?.type === 'branch' && row.sizes.some((size, at) => size !== before.sizes[at])) {
      const members = rowMembers(row);
      const weights = old?.widths ?? {};
      const pool = sum(members.map(id => Object.hasOwn(weights, id) ? weights[id]! : 100 / members.length));
      widths = { ...weights, ...Object.fromEntries(members.map((id, at) => [id, stableShare((row.sizes[at]! * pool) / 100)])) };
    }
    if (height === undefined && rowShare === undefined && widths === undefined) return;
    result.set(declaration.id, {
      ...old, id: declaration.id,
      ...(height !== undefined ? { height } : {}),
      ...(rowShare !== undefined ? { share: rowShare } : {}),
      ...(widths ? { widths } : {}),
    });
  });
  return [...result.values()];
}


/** Rebuild affected slots, using actual standalone rows as anchors and for the shared budget. */
export function emitSharedRows(layout: DockNode, declarations: readonly SharedRow[], sizes: readonly SharedRowSize[], below: readonly string[], {
  affected, arriving, reserved, moved,
}: { affected: ReadonlySet<string>; arriving: ReadonlySet<string>; reserved?: ReadonlySet<string>; moved?: ReadonlySet<string> }): DockNode {
  if (!affected.size) return layout;
  const slots = new Map<string, DockNode>();
  const order = new Map(declarations.map((row, index) => [row.id, index]));
  const entries = topLevelRows(layout).map((node, index) => {
    const row = sharedRowOf(node, declarations);
    const ids = panelOrder(node);
    const id = row && !ids.some(id => reserved?.has(id)) && !ids.every(id => moved?.has(id)) ? row.id : undefined;
    if (id !== undefined && (!slots.has(id) || ids.length > panelOrder(slots.get(id)!).length)) slots.set(id, node);
    const weight = layout.type === 'branch' && layout.dir === 'column' ? layout.sizes[index]! : 100;
    return { node, weight, id };
  });
  for (const entry of entries) if (entry.id !== undefined && slots.get(entry.id) !== entry.node) entry.id = undefined;
  const remembered = new Map(sizes.map(size => [size.id, size]));
  for (const row of declarations) {
    if (!affected.has(row.id)) continue;
    const slot = slots.get(row.id);
    const existing = new Set(slot ? panelOrder(slot) : []);
    const panels = row.panels.filter(id => existing.has(id) || arriving.has(id));
    if (!panels.length) continue;
    const children: DockNode[] = panels.map(id => ({ type: 'group', panels: [id], active: id }));
    const widths = remembered.get(row.id)?.widths ?? {};
    const weights = panels.map(id => Object.hasOwn(widths, id) ? widths[id]! : 100 / panels.length);
    const node = children.length === 1 ? children[0]! : dockBranch('row', weights.map(weight => stableShare((weight * 100) / sum(weights))), children);
    const current = entries.find(entry => entry.node === slot);
    if (current) {
      current.node = node;
      continue;
    }
    const rank = order.get(row.id)!;
    const next = entries.findIndex(entry => entry.id !== undefined && order.get(entry.id)! > rank);
    const previous = entries.reduce((anchor, entry, index) =>
      entry.id !== undefined && order.get(entry.id)! < rank ? index : anchor, -1);
    let position = next >= 0 ? next : previous + 1;
    if (next < 0 && previous < 0) {
      const tail = entries.findIndex(entry => entry.id === undefined && entry.node.type === 'group'
        && entry.node.panels.length === 1 && below.includes(entry.node.active));
      position = tail >= 0 ? tail : entries.length;
    }
    entries.splice(position, 0, { node, weight: 0, id: row.id });
  }
  if (!entries.some(entry => entry.id !== undefined)) return layout;
  if (entries.length === 1) return entries[0]!.node;
  const fallback = 100 / entries.length;
  const baseTotal = sum(entries.flatMap(entry => entry.id === undefined ? [entry.weight] : []));
  const sharedTotal = sum(entries.flatMap(entry => entry.id === undefined ? [] : [remembered.get(entry.id)?.share ?? fallback]));
  // A row saved while other rows were absent can claim too much when all return together.
  const budget = sharedTotal < 100 ? sharedTotal : 100 - fallback;
  return dockBranch('column', entries.map(entry => {
    if (entry.id !== undefined) return ((remembered.get(entry.id)?.share ?? fallback) * budget) / sharedTotal;
    return (((entry.weight / baseTotal) * 100) * (100 - budget)) / 100;
  }), entries.map(entry => entry.node));
}

export function presetSharedRows(layout: DockNode, shown: readonly string[], declarations: readonly SharedRow[], below: readonly string[]): DockNode {
  const arriving = new Set(declarations.flatMap(row => row.panels.filter(id => shown.includes(id))));
  if (!arriving.size) return layout;
  const base = normalizeDockTree(layout, shown.filter(id => !arriving.has(id)));
  return emitSharedRows(base, declarations, [], below, { affected: new Set(declarations.map(row => row.id)), arriving });
}
