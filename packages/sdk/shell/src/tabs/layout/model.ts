import { addPanel, isValidDockTree, removePanel } from '@ap/components/dock';
import { isRecord } from '@ap/contracts';
import type { PaneScreen } from '@ap/kernel/host';
import { activateInTree, defaultTree, effectiveTree, fromDockTree, groupHolding, groupsOf, largestGroup, reconcileSelection, toDockTree } from './dockTree';
import { defaultLayoutFor, gridOf, memoryOf, withGrid } from './grid';
import {
  MAX_GROUPS, MAX_PANES, MAX_SHEETS, MAX_TABS, isRatioVector, makeId, parseGridMemory, parsePane,
  type GridLayout, type LayoutNode, type PaneSlot, type Sheet, type TabLayoutDoc,
} from './types';

export { MAX_GROUPS, MAX_PANES, MAX_SHEETS, MAX_TABS, layoutVersionFor } from './types';
export type { Arrangement, GridLayout, GridMemory, LayoutNode, PaneSlot, Sheet, TabLayoutDoc } from './types';

const newSlot = (taken: ReadonlySet<string>): PaneSlot => ({ id: makeId('p', taken), screen: null, previous: null });

export function newSheet(name: string, taken: ReadonlySet<string>): Sheet {
  const slot = newSlot(new Set());
  return { id: makeId('s', taken), name, panes: [slot], selectedPaneId: slot.id, tree: { type: 'group', panes: [slot.id], active: slot.id } };
}

export function freshTabLayoutDoc(prefix: string): TabLayoutDoc {
  const sheet = newSheet(`${prefix} 1`, new Set());
  return { v: 2, activeSheetId: sheet.id, sheets: [sheet] };
}

const indexOfPane = (sheet: Sheet, id: string): number => sheet.panes.findIndex(p => p.id === id);
const layoutOf = (sheet: Sheet): GridLayout => gridOf(sheet).layout;

/** Every pane id appears in exactly one group exactly once; `active` is in its group; sizes are finite positives summing to 100, one per child. Returns a clean copy. `ids` are the panes there are; null takes any, and `seen` then tells them. `maxDepth` bounds recursion for remembered trees without changing sheet/document reads. */
export function cleanTree(node: unknown, ids: ReadonlySet<string> | null, seen: Set<string>, maxDepth = Infinity): LayoutNode | null {
  if (maxDepth < 0 || !isRecord(node)) return null;
  if (node.type === 'group') {
    if (!Array.isArray(node.panes) || node.panes.length === 0 || typeof node.active !== 'string' || !node.panes.includes(node.active)) return null;
    for (const id of node.panes) {
      if (typeof id !== 'string' || id === '' || (ids && !ids.has(id)) || seen.has(id)) return null;
      seen.add(id);
    }
    return { type: 'group', panes: [...node.panes as string[]], active: node.active };
  }
  if (node.type !== 'branch' || (node.dir !== 'row' && node.dir !== 'column') || !Array.isArray(node.children) || node.children.length < 2
    || !isRatioVector(node.sizes, node.children.length)) return null;
  const children: LayoutNode[] = [];
  for (const child of node.children) {
    const clean = cleanTree(child, ids, seen, maxDepth - 1);
    if (!clean) return null;
    children.push(clean);
  }
  return { type: 'branch', dir: node.dir, sizes: [...node.sizes], children };
}

function parseSlots(value: unknown, cap: number, readPane: typeof parsePane): PaneSlot[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > cap) return null;
  const ids = new Set<string>();
  const slots: PaneSlot[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0 || ids.has(item.id)) return null;
    const screen = readPane(item.screen);
    const previous = readPane(item.previous);
    if (screen === undefined || previous === undefined) return null;
    ids.add(item.id);
    slots.push({ id: item.id, screen, previous });
  }
  return slots;
}

export function parseSheet(item: unknown, cap: number, readPane = parsePane): Sheet | null {
  if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0 || typeof item.name !== 'string') return null;
  const panes = parseSlots(item.panes, cap, readPane);
  if (!panes || typeof item.selectedPaneId !== 'string' || !panes.some(p => p.id === item.selectedPaneId)) return null;
  const ids = new Set(panes.map(p => p.id));
  const seen = new Set<string>();
  const tree = cleanTree(item.tree, ids, seen);
  if (!tree || seen.size !== ids.size || groupsOf(tree).length > MAX_GROUPS) return null;
  const sheet: Sheet = { id: item.id, name: item.name, panes, selectedPaneId: item.selectedPaneId, tree };
  const gridMemory = parseGridMemory(item.gridMemory);
  return gridMemory ? { ...sheet, gridMemory } : sheet;
}

/**
 * Validates a stored V2 or V3 value (`v:2`: at most `MAX_PANES` panes per sheet, `v:3`: at most `MAX_TABS`; both: every pane in exactly one group
 * once, at most `MAX_GROUPS` groups). Anything off — shape, version, pane ids, tree, duplicate sheet ids — is null, never a partial document: a
 * `v:2` value holding a fifth pane is corrupt, not trimmed. Only `gridMemory` (the grid renderer's remembered sizes) drops an unreadable entry.
 * The options are for the live tabs, which hold every tab shown, two screens in each, and the period a side screen carries.
 */
export function parseTabLayoutDoc(raw: unknown, { maxSheets = MAX_SHEETS, maxPanes = MAX_TABS, readPane = parsePane } = {}): TabLayoutDoc | null {
  if (!isRecord(raw) || (raw.v !== 2 && raw.v !== 3) || typeof raw.activeSheetId !== 'string' || !Array.isArray(raw.sheets)) return null;
  if (raw.sheets.length < 1 || raw.sheets.length > maxSheets) return null;
  const ids = new Set<string>();
  const sheets: Sheet[] = [];
  for (const item of raw.sheets) {
    const sheet = parseSheet(item, raw.v === 3 ? maxPanes : Math.min(maxPanes, MAX_PANES), readPane);
    if (!sheet || ids.has(sheet.id)) return null;
    ids.add(sheet.id);
    sheets.push(sheet);
  }
  if (!ids.has(raw.activeSheetId)) return null;
  return { v: raw.v, activeSheetId: raw.activeSheetId, sheets };
}

const mapSheet = (doc: TabLayoutDoc, id: string, change: (sheet: Sheet) => Sheet): TabLayoutDoc => {
  const index = doc.sheets.findIndex(s => s.id === id);
  if (index === -1) return doc;
  const next = change(doc.sheets[index]);
  return next === doc.sheets[index] ? doc : { ...doc, sheets: doc.sheets.map((s, i) => (i === index ? next : s)) };
};

export function setActiveSheet(doc: TabLayoutDoc, id: string): TabLayoutDoc {
  return doc.activeSheetId === id || !doc.sheets.some(s => s.id === id) ? doc : { ...doc, activeSheetId: id };
}

export function renameSheet(doc: TabLayoutDoc, id: string, name: string): TabLayoutDoc {
  const next = name.trim();
  return next === '' ? doc : mapSheet(doc, id, s => (s.name === next ? s : { ...s, name: next }));
}

/** Moves a sheet to `toIndex` (clamped). */
export function moveSheet(doc: TabLayoutDoc, id: string, toIndex: number): TabLayoutDoc {
  const from = doc.sheets.findIndex(s => s.id === id);
  if (from === -1) return doc;
  const to = Math.max(0, Math.min(doc.sheets.length - 1, toIndex));
  if (to === from) return doc;
  const sheets = doc.sheets.slice();
  const [moved] = sheets.splice(from, 1);
  sheets.splice(to, 0, moved);
  return { ...doc, sheets };
}

/** `replacement` is the empty sheet that took the place of a deleted last sheet, as created (the undo compares against it). */
export type RemovedSheet = { sheet: Sheet; index: number; wasActive: boolean; replacement: Sheet | null };

/** Removes a sheet. The last sheet is replaced by an empty one (`replacement`) so a document always has a sheet. */
export function removeSheet(doc: TabLayoutDoc, id: string, prefix: string): { doc: TabLayoutDoc; removed: RemovedSheet } | null {
  const index = doc.sheets.findIndex(s => s.id === id);
  if (index === -1) return null;
  const sheet = doc.sheets[index];
  const wasActive = doc.activeSheetId === id;
  if (doc.sheets.length === 1) {
    const blank = newSheet(`${prefix} 1`, new Set([id]));
    return { doc: { ...doc, activeSheetId: blank.id, sheets: [blank] }, removed: { sheet, index, wasActive, replacement: blank } };
  }
  const sheets = doc.sheets.filter(s => s.id !== id);
  const activeSheetId = wasActive ? sheets[Math.min(index, sheets.length - 1)].id : doc.activeSheetId;
  return { doc: { ...doc, activeSheetId, sheets }, removed: { sheet, index, wasActive, replacement: null } };
}

export const samePane = (a: PaneScreen | null, b: PaneScreen | null) => a === b
  || (a !== null && b !== null && a.menuId === b.menuId && a.query === b.query
    && Object.keys(a.params).length === Object.keys(b.params).length && Object.entries(a.params).every(([k, v]) => b.params[k] === v));
const samePanes = (a: Sheet, b: Sheet) => layoutOf(a) === layoutOf(b) && a.panes.length === b.panes.length && a.panes.every((p, i) => samePane(p.screen, b.panes[i].screen));
export const sameSheet = (a: Sheet, b: Sheet) => a.name === b.name && a.selectedPaneId === b.selectedPaneId && samePanes(a, b)
  && JSON.stringify(a.tree) === JSON.stringify(b.tree) && JSON.stringify(a.gridMemory) === JSON.stringify(b.gridMemory);

/** `sheet` with what is selected in `other`: the pane, and the tab each group shows, where `sheet` has them. A click changes nothing else. */
export function selectedAs(sheet: Sheet, other: Sheet): Sheet {
  const shown = new Set(groupsOf(other.tree).map(group => group.active));
  const show = (node: LayoutNode): LayoutNode => (node.type === 'group' ? { ...node, active: node.panes.find(id => shown.has(id)) ?? node.active } : { ...node, children: node.children.map(show) });
  return { ...sheet, selectedPaneId: sheet.panes.some(p => p.id === other.selectedPaneId) ? other.selectedPaneId : sheet.selectedPaneId, tree: show(sheet.tree) };
}

/** Repairs one sheet that broke an invariant; the same object when nothing needed repair. No pane is dropped (a sheet is never cut to a cap); a missing tree becomes the default arrangement. */
function normalizeSheet(sheet: Sheet): Sheet {
  const memory = parseGridMemory(sheet.gridMemory);
  const memoryFits = JSON.stringify(memory) === JSON.stringify(sheet.gridMemory);
  const unique = sheet.panes.filter((p, i) => sheet.panes.findIndex(q => q.id === p.id) === i);
  const ids = new Set(unique.map(p => p.id));
  const seen = new Set<string>();
  const treeFits = unique.length === sheet.panes.length && unique.length > 0 && cleanTree(sheet.tree, ids, seen) !== null && seen.size === ids.size && groupsOf(sheet.tree).length <= MAX_GROUPS;
  const selectedFits = ids.has(sheet.selectedPaneId);
  if (treeFits && selectedFits && memoryFits) return sheet;
  const canonical: Sheet = { ...sheet };
  delete canonical.gridMemory;
  if (memory) canonical.gridMemory = memory;
  let panes = unique.length > 0 ? unique : [newSlot(new Set())];
  if (!treeFits && panes.length === 3) panes = [...panes, newSlot(new Set(panes.map(p => p.id)))];
  const selectedPaneId = panes.some(p => p.id === sheet.selectedPaneId) ? sheet.selectedPaneId : panes[0].id;
  const fitted: Sheet = { ...canonical, panes, selectedPaneId };
  if (treeFits) return fitted;
  // Beyond the V2 cap there is no grid shape: the default arrangement keeps every pane (the extra ones as tabs of the last group).
  if (panes.length > MAX_PANES) return { ...fitted, tree: activateInTree(defaultTree(panes.map(p => p.id)), selectedPaneId) };
  const layout = defaultLayoutFor(panes.length);
  return withGrid(fitted, layout, memoryOf(canonical, layout));
}

/**
 * The one place the document's invariants are enforced after an undo: 1–20 sheets, every sheet's panes, tree and selection consistent
 * (1–8 panes with unique ids, at most 4 groups, every pane in exactly one group, the selected pane one of them), canonical `gridMemory`, and an active sheet
 * that exists. Returns the same object when nothing needed repair, and null for a document with no sheets (nothing to repair it from).
 */
function normalizeTabLayoutDoc(doc: TabLayoutDoc): TabLayoutDoc | null {
  if (doc.sheets.length === 0) return null;
  let changed = false;
  const sheets = doc.sheets.slice(0, MAX_SHEETS).map(sheet => {
    const next = normalizeSheet(sheet);
    if (next !== sheet) changed = true;
    return next;
  });
  if (sheets.length !== doc.sheets.length) changed = true;
  const active = sheets.some(s => s.id === doc.activeSheetId);
  if (!active) changed = true;
  return changed ? { ...doc, activeSheetId: active ? doc.activeSheetId : sheets[0].id, sheets } : doc;
}

/**
 * Undo of `removeSheet`: puts the sheet back where it was. Null — nothing restored — when something changed since: the replacement
 * sheet was edited or removed, the sheet's id is back already, or the document is at 20 sheets again.
 */
export function restoreSheet(doc: TabLayoutDoc, removed: RemovedSheet): TabLayoutDoc | null {
  if (doc.sheets.some(s => s.id === removed.sheet.id)) return null;
  let sheets = doc.sheets;
  const { replacement } = removed;
  if (replacement !== null) {
    const blank = sheets.find(s => s.id === replacement.id);
    if (!blank || !sameSheet(blank, replacement)) return null;
    sheets = sheets.filter(s => s !== blank);
  }
  if (sheets.length >= MAX_SHEETS) return null;
  const at = Math.min(removed.index, sheets.length);
  const next = [...sheets.slice(0, at), removed.sheet, ...sheets.slice(at)];
  return normalizeTabLayoutDoc({ ...doc, sheets: next, activeSheetId: removed.wasActive ? removed.sheet.id : (next.some(s => s.id === doc.activeSheetId) ? doc.activeSheetId : removed.sheet.id) });
}

/**
 * A stored layout document as it is opened: the stored selection and each group's active tab are kept.
 * A selection that is no pane of its sheet becomes the first pane (put in front of its group), and one that disagrees with its group's active tab gives way to that tab (`reconcileSelection`); the same object when nothing does.
 */
export const asStored = (doc: TabLayoutDoc): TabLayoutDoc => {
  const sheets = doc.sheets.map(s => reconcileSelection(indexOfPane(s, s.selectedPaneId) < 0 ? { ...s, selectedPaneId: s.panes[0].id, tree: activateInTree(s.tree, s.panes[0].id) } : s));
  return sheets.every((s, i) => s === doc.sheets[i]) ? doc : { ...doc, sheets };
};

/**
 * Stores a layout tree. A tree that is not exactly the sheet's panes (each in one group
 * once, sizes that sum to 100) is ignored, and so is one the sheet already has or one with more than `MAX_GROUPS` groups. The selection then follows the tree (`reconcileSelection`).
 */
export function setTree(doc: TabLayoutDoc, sheetId: string, tree: LayoutNode): TabLayoutDoc {
  return mapSheet(doc, sheetId, s => {
    if (!isValidDockTree(toDockTree(tree), s.panes.map(p => p.id)) || JSON.stringify(tree) === JSON.stringify(s.tree) || groupsOf(tree).length > MAX_GROUPS) return s;
    return reconcileSelection({ ...s, tree });
  });
}

/**
 * Adds a pane to a sheet. While the sheet has fewer than `MAX_GROUPS` groups it is a new group: on the default
 * arrangement of the sheet's panes the result is the default arrangement of those panes plus the new one; on any other it
 * splits the largest group along its longer side. At `MAX_GROUPS` groups it is a tab of an existing group instead, so no
 * fifth group appears. Selected unless `select` is false. Unchanged at `MAX_TABS` panes.
 */
export function addPane(doc: TabLayoutDoc, sheetId: string, select = true, options?: { id?: string; screen?: PaneScreen | null; inLargest?: boolean }): TabLayoutDoc {
  return mapSheet(doc, sheetId, s => {
    if (s.panes.length >= MAX_TABS) return s;
    const ids = s.panes.map(p => p.id);
    if (options?.id && ids.includes(options.id)) return s;
    if (groupsOf(s.tree).length >= MAX_GROUPS) {
      const anchor = options?.inLargest ? largestGroup(effectiveTree(s)).group.active : s.selectedPaneId;
      return withNewPaneInGroup(s, anchor, options?.screen ?? null, select, options?.id);
    }
    const slot: PaneSlot = options?.id ? { id: options.id, screen: options.screen ?? null, previous: null } : { ...newSlot(new Set(ids)), screen: options?.screen ?? null };
    let tree: LayoutNode;
    if (JSON.stringify(s.tree) === JSON.stringify(defaultTree(ids))) tree = defaultTree([...ids, slot.id]);
    else {
      const target = largestGroup(effectiveTree(s));
      tree = fromDockTree(addPanel(toDockTree(effectiveTree(s)), slot.id, { panelId: target.group.active, position: target.width >= target.height ? 'right' : 'bottom' }));
    }
    return reconcileSelection({ ...s, panes: [...s.panes, slot], selectedPaneId: select ? slot.id : s.selectedPaneId, tree });
  });
}

function withNewPaneInGroup(s: Sheet, anchorPaneId: string, screen: PaneScreen | null, select: boolean, id?: string): Sheet {
  if (s.panes.length >= MAX_TABS || !s.panes.some(p => p.id === anchorPaneId)) return s;
  const taken = new Set(s.panes.map(p => p.id));
  if (id && taken.has(id)) return s;
  const slot: PaneSlot = id ? { id, screen, previous: null } : { ...newSlot(taken), screen };
  const previousActive = groupHolding(s.tree, anchorPaneId)?.active;
  const inserted = fromDockTree(addPanel(toDockTree(s.tree), slot.id, { panelId: anchorPaneId, position: 'center' }));
  // The center insertion puts the new tab in front; without `select` the group keeps the tab it showed, so the selection stays where it was.
  const tree = select || previousActive === undefined ? inserted : activateInTree(inserted, previousActive);
  return reconcileSelection({ ...s, panes: [...s.panes, slot], selectedPaneId: select ? slot.id : s.selectedPaneId, tree });
}

/**
 * Removes an empty pane from the sheet and the tree. Null for a pane with a
 * screen and for a sheet's only pane. A closed selected pane hands the selection to the tab that comes to the front of its group when the group keeps
 * other tabs; a group that disappears hands it to the pane that takes its index.
 */
export function closePane(doc: TabLayoutDoc, sheetId: string, index: number): TabLayoutDoc | null {
  const sheet = doc.sheets.find(s => s.id === sheetId);
  const slot = sheet?.panes[index];
  if (!sheet || !slot || slot.screen !== null || sheet.panes.length <= 1) return null;
  const panes = sheet.panes.filter((_, i) => i !== index);
  const removed = fromDockTree(removePanel(toDockTree(effectiveTree(sheet)), slot.id));
  const sibling = groupHolding(effectiveTree(sheet), slot.id)?.panes.find(id => id !== slot.id);
  const successor = sibling === undefined ? undefined : groupHolding(removed, sibling)?.active;
  const selectedPaneId = sheet.selectedPaneId !== slot.id ? sheet.selectedPaneId : successor ?? panes[Math.min(index, panes.length - 1)].id;
  const tree = activateInTree(removed, selectedPaneId);
  const after = reconcileSelection({ ...sheet, panes, selectedPaneId, tree });
  return mapSheet(doc, sheetId, () => after);
}
