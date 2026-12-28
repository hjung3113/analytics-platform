import { isRecord } from '@ap/contracts';
import type { Slot } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { CAP, UNIT } from '../../dock/engine/shares';
import { isBranchRecord, isStackRowNode, panelOrder, validSizes, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { MAX_STORED_ROW_PX } from './rows';
import type { Box, DepartureRecord, CornerAlignment, Edge, Fraction, PanelIntent, PanelPlace, PlacementMemory, SharedRowMemory, ShellIntent, WorkspaceState } from './types';

const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isString = (value: unknown): value is string => typeof value === 'string';
export const isEdge = (value: unknown): value is Edge => value === 'left' || value === 'right' || value === 'top' || value === 'bottom';
const enumerable = (raw: object, key: string): boolean => Object.prototype.propertyIsEnumerable.call(raw, key);

function arrayOf<T>(value: unknown, read: (item: unknown) => item is T): value is T[] {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (!read(item)) return false;
  return true;
}

/** Keep a valid value by reference. Remove unknown fields, including fields in nested records. */
function fields<T extends object>(raw: Record<string, unknown>, value: T): T {
  const keys = Object.keys(raw);
  if (keys.length !== Object.keys(value).length) return value;
  for (const key of keys) {
    if (!Object.hasOwn(value, key) || raw[key] !== (value as Record<string, unknown>)[key]) return value;
  }
  return raw as T;
}

function mapRecord<T>(raw: unknown, read: (value: unknown) => T | undefined): Record<string, T> | undefined {
  if (!isRecord(raw)) return undefined;
  const entries = Object.entries(raw).flatMap(([key, value]) => {
    const normalized = read(value);
    return normalized === undefined ? [] : [[key, normalized] as const];
  });
  return entries.length ? fields(raw, Object.fromEntries(entries)) : undefined;
}

function mapArray<T>(items: unknown[], read: (value: unknown) => T | undefined): T[] | undefined {
  let parsed: T[] | undefined;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const value = read(item);
    if (value === undefined) return undefined;
    if (!parsed && value !== item) parsed = items.slice(0, index) as T[];
    parsed?.push(value);
  }
  return parsed ?? items as T[];
}

function readNode(raw: unknown, repair = false): FreeNode | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.type === 'group' && Array.isArray(raw.panels)) {
    const panels = arrayOf(raw.panels, isString) ? raw.panels : repair ? raw.panels.filter(isString) : [];
    if (panels.length === 0) return undefined;
    const active = repair && (typeof raw.active !== 'string' || !panels.includes(raw.active)) ? panels[0] : raw.active;
    if (typeof active !== 'string') return undefined;
    return fields<FreeNode>(raw, { type: 'group', panels, active });
  }
  if (!isBranchRecord(raw)) return undefined;
  const sizes = validSizes(raw.sizes, raw.children.length) ? raw.sizes : undefined;
  if (!repair && !sizes) return undefined;
  const equalWeight = raw.children.length * UNIT <= CAP ? UNIT : 1;
  const children: FreeNode[] = [];
  const weights: number[] = [];
  for (const [index, child] of raw.children.entries()) {
    const node = readNode(child, repair);
    if (!node) {
      if (!repair) return undefined;
      continue;
    }
    children.push(node);
    weights.push(sizes?.[index] ?? equalWeight);
  }
  if (children.length === 0) return undefined;
  // A slot records paths into its original tree and must retain the exact branch shape.
  if (repair && children.length === 1) return children[0];
  const sameLength = children.length === raw.children.length;
  const unchanged = sameLength && children.every((child, index) => child === raw.children[index]);
  return fields<FreeNode>(raw, {
    type: 'branch', dir: raw.dir, sizes: sameLength && sizes ? sizes : weights,
    children: unchanged ? raw.children as FreeNode[] : children,
  });
}

type PresetLayout = (preset: string, mode: Layout['mode']) => Layout;

function validRowPx(px: unknown): px is number {
  return typeof px === 'number' && Number.isFinite(px) && px > 0 && px <= MAX_STORED_ROW_PX;
}

function readLayout(
  raw: unknown,
  fallback: (mode: Layout['mode']) => Layout | undefined,
): Layout | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.mode === 'fit') {
    const root = readNode(raw.root, true);
    return root ? fields<Layout>(raw, { mode: 'fit', root }) : fallback('fit');
  }
  if (raw.mode !== 'stack') return undefined;
  if (!Array.isArray(raw.rows)) return fallback('stack');
  const rows: StackRow[] = [];
  let badPx = false;
  for (const row of raw.rows) {
    if (!isRecord(row)) continue;
    const px = row.px;
    if (px !== undefined && !validRowPx(px)) badPx = true;
    const node = readNode(row.node, true);
    if (node && isStackRowNode(node)) {
      rows.push(fields(row, { node, ...(validRowPx(px) ? { px: Math.max(1, Math.round(px)) } : {}) }));
    }
  }
  if (!rows.length) return fallback('stack');
  if (badPx) return { mode: 'stack', rows: rows.map(({ node }) => ({ node })) };
  const unchanged = rows.length === raw.rows.length && rows.every((row, index) => row === (raw.rows as unknown[])[index]);
  return fields<Layout>(raw, { mode: 'stack', rows: unchanged ? raw.rows as StackRow[] : rows });
}

function readBox(raw: unknown): Box | undefined {
  if (!isRecord(raw) || typeof raw.x !== 'number' || !Number.isSafeInteger(raw.x)
    || typeof raw.y !== 'number' || !Number.isSafeInteger(raw.y) || !positiveInteger(raw.width) || !positiveInteger(raw.height)) return undefined;
  return fields(raw, { x: raw.x, y: raw.y, width: raw.width, height: raw.height });
}

function readPlace(raw: unknown): PanelPlace | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw.at) {
    case 'free': return fields<PanelPlace>(raw, { at: 'free' });
    case 'hidden': return fields<PanelPlace>(raw, { at: 'hidden' });
    case 'edge':
      if (isEdge(raw.edge) && natural(raw.order) && (raw.open === 'closed' || raw.open === 'overlay' || raw.open === 'docked')) {
        return fields<PanelPlace>(raw, { at: 'edge', edge: raw.edge, order: raw.order, open: raw.open });
      }
      return undefined;
    case 'float': {
      const box = readBox(raw.box);
      return box && fields<PanelPlace>(raw, { at: 'float', box });
    }
    case 'popout': {
      const box = raw.box === null ? null : readBox(raw.box);
      return box === undefined ? undefined : fields<PanelPlace>(raw, {
        at: 'popout', box, ...(natural(raw.edgeOrder) ? { edgeOrder: raw.edgeOrder } : {}),
      });
    }
    default: return undefined;
  }
}

function readFraction(raw: unknown): Fraction | undefined {
  return isRecord(raw) && positiveInteger(raw.w) && positiveInteger(raw.of) && raw.w < raw.of && raw.of <= CAP
    ? fields(raw, { w: raw.w, of: raw.of }) : undefined;
}

function readSlot(raw: unknown): Slot | undefined {
  try {
    return readSlotFields(raw);
  } catch {
    // An unreadable optional slot must not discard the underlying layout.
    return undefined;
  }
}

function readSlotFields(raw: unknown): Slot | undefined {
  if (!isRecord(raw) || !arrayOf(raw.panels, isString) || !raw.panels.length || !arrayOf(raw.path, natural) || !natural(raw.index)) return undefined;
  const remaining = readNode(raw.remaining);
  const rowsAfter = Array.isArray(raw.rowsAfter) ? mapArray(raw.rowsAfter, readNode) : undefined;
  const base = {
    panels: raw.panels, path: raw.path, index: raw.index,
    ...(natural(raw.row) ? { row: raw.row } : {}),
    ...(remaining ? { remaining } : {}), ...(rowsAfter ? { rowsAfter } : {}),
  };
  if (isRecord(raw.tab) && arrayOf(raw.tab.group, isString) && natural(raw.tab.at)) {
    return fields(raw, { ...base, tab: fields(raw.tab, { group: raw.tab.group, at: raw.tab.at }) });
  }
  const share = readFraction(raw.share);
  if (!share) {
    if (!isRecord(raw.share) || Object.hasOwn(raw.share, 'w')) return undefined;
    return fields(raw, { ...base, share: fields(raw.share, positiveInteger(raw.share.px) ? { px: raw.share.px } : {}) });
  }
  const branch = readNode(raw.branch);
  if (branch?.type !== 'branch' || raw.index >= branch.children.length) return undefined;
  const collapsed = readNode(raw.collapsed);
  const flatten = isRecord(raw.flatten) && positiveInteger(raw.flatten.k) && arrayOf(raw.flatten.before, positiveInteger)
    ? fields(raw.flatten, { k: raw.flatten.k, before: raw.flatten.before }) : undefined;
  const after = arrayOf(raw.after, positiveInteger) ? raw.after : undefined;
  return fields(raw, {
    ...base, share, branch,
    ...(typeof raw.recipient === 'string' ? { recipient: raw.recipient } : {}),
    ...(collapsed?.type === 'branch' ? { collapsed } : {}),
    ...(collapsed?.type === 'branch' && positiveInteger(raw.survivorWeight) && raw.survivorWeight + share.w <= CAP
      ? { survivorWeight: raw.survivorWeight } : {}),
    ...(flatten && after && natural(raw.flattenAt) ? { flatten, after, flattenAt: raw.flattenAt } : {}),
  });
}

function readIntent(raw: unknown): PanelIntent | undefined {
  if (!isRecord(raw)) return undefined;
  const place = readPlace(raw.place);
  if (!place) return undefined;
  const slot = readSlot(raw.slot);
  return fields<PanelIntent>(raw, {
    place, ...(isEdge(raw.edge) ? { edge: raw.edge } : {}),
    ...(raw.home === 'free' || raw.home === 'edge' ? { home: raw.home } : {}),
    ...(slot ? { slot } : {}),
  });
}

const alignment = (value: unknown): value is CornerAlignment => value === 'center' || value === 'full' || value === 'left' || value === 'right';

function readShell(raw: unknown): ShellIntent | undefined {
  if (!isRecord(raw)) return undefined;
  const edgeSource = isRecord(raw.edges) ? raw.edges : {};
  const edgeEntries: [Edge, { px: number }][] = [];
  for (const [edge, item] of Object.entries(edgeSource)) {
    if (isEdge(edge) && isRecord(item) && positiveInteger(item.px)) edgeEntries.push([edge, fields(item, { px: item.px })]);
  }
  const alignSource = isRecord(raw.align) ? raw.align : {};
  const align = fields(alignSource, {
    ...(alignment(alignSource.top) ? { top: alignSource.top } : {}),
    ...(alignment(alignSource.bottom) ? { bottom: alignSource.bottom } : {}),
  });
  return fields(raw, {
    ...(edgeEntries.length ? { edges: fields(edgeSource, Object.fromEntries(edgeEntries)) } : {}),
    ...(Object.keys(align).length ? { align } : {}),
  });
}

function readMaximized(raw: unknown): WorkspaceState['maximized'] {
  if (!isRecord(raw) || typeof raw.panelId !== 'string' || !isRecord(raw.restore) || !arrayOf(raw.restore.openEdges, isEdge)) return undefined;
  return fields(raw, { panelId: raw.panelId, restore: fields(raw.restore, { openEdges: raw.restore.openEdges }) });
}

function readDeparture(raw: unknown): DepartureRecord | undefined {
  if (!isRecord(raw) || typeof raw.panelId !== 'string') return undefined;
  const slot = readSlot(raw.slot);
  return slot?.panels.includes(raw.panelId) ? fields(raw, {
    panelId: raw.panelId, slot, ...(arrayOf(raw.outside, isString) ? { outside: raw.outside } : {}),
  }) : undefined;
}

function readMemory(raw: unknown): PlacementMemory | undefined {
  if (!isRecord(raw)) return undefined;
  const departures = Array.isArray(raw.departures) ? raw.departures.flatMap((item) => {
    const record = readDeparture(item);
    return record ? [record] : [];
  }) : undefined;
  const sameDepartures = Array.isArray(raw.departures) && departures?.length === raw.departures.length
    && departures.every((record, index) => record === (raw.departures as unknown[])[index]);
  const receivers = mapRecord(raw.receivers, (ids) => arrayOf(ids, isString) && ids.length ? ids : undefined);
  return fields(raw, {
    ...(arrayOf(raw.marked, isString) ? { marked: raw.marked } : {}),
    ...(receivers ? { receivers } : {}),
    ...(sameDepartures ? { departures: raw.departures as DepartureRecord[] } : departures?.length ? { departures } : {}),
  });
}

function readSharedRow(raw: unknown): SharedRowMemory | undefined {
  if (!isRecord(raw)) return undefined;
  const share = readFraction(raw.share);
  const widths = mapRecord(raw.widths, (value) => positiveInteger(value) && value <= CAP ? value : undefined);
  return fields(raw, {
    ...(share ? { share } : {}),
    ...(positiveInteger(raw.height) ? { height: raw.height } : {}),
    ...(widths ? { widths } : {}),
  });
}

/** A layout this code could have written: readable without repair, in canonical form, each panel once. */
function readCanonicalLayout(raw: unknown): { layout: Layout; ids: ReadonlySet<string> } | undefined {
  const layout = readLayout(raw, () => undefined);
  if (!layout || layout !== raw) return undefined;
  const nodes = layout.mode === 'fit' ? [layout.root] : layout.rows.map(row => row.node);
  if (nodes.some(node => normalizeTree(node) !== node)) return undefined;
  const ids = nodes.flatMap(panelOrder);
  const unique = new Set(ids);
  return unique.size === ids.length ? { layout, ids: unique } : undefined;
}

/** The kept other-mode layout: both layouts canonical, of opposite modes, over the same panels. */
function readOtherMode(raw: Record<string, unknown>, layout: Layout): WorkspaceState['otherMode'] {
  try {
    if (!Object.hasOwn(raw, 'otherMode')) return undefined;
    const value = raw.otherMode;
    if (!isRecord(value) || !isString(value.preset) || (value.placed !== undefined && !arrayOf(value.placed, isString))) return undefined;
    const kept = readCanonicalLayout(value.layout);
    const entered = readCanonicalLayout(value.entered);
    if (!kept || !entered || kept.layout.mode === layout.mode || entered.layout.mode !== layout.mode
      || kept.ids.size !== entered.ids.size || [...kept.ids].some(id => !entered.ids.has(id))) return undefined;
    return fields(value, {
      preset: value.preset, layout: kept.layout, entered: entered.layout, ...(value.placed ? { placed: value.placed } : {}),
    });
  } catch {
    // This optional record can be discarded independently of the saved layout.
    return undefined;
  }
}

function readHiddenLayout(raw: Record<string, unknown>, layout: Layout, panels: WorkspaceState['panels']): WorkspaceState['hiddenLayout'] {
  try {
    if (!Object.hasOwn(raw, 'hiddenLayout')) return undefined;
    const value = raw.hiddenLayout;
    if (!isRecord(value) || !arrayOf(value.hidden, isString) || !value.hidden.length) return undefined;
    const base = readCanonicalLayout(value.base);
    if (!base || base.layout.mode !== layout.mode || !panels) return undefined;
    const hiddenIds = new Set(value.hidden);
    if (hiddenIds.size !== value.hidden.length
      || !value.hidden.every(id => base.ids.has(id) && Object.hasOwn(panels, id) && panels[id]?.place.at === 'hidden')) return undefined;
    return fields(value, { base: base.layout, hidden: value.hidden });
  } catch {
    // This optional record can be discarded independently of the saved layout.
    return undefined;
  }
}

/** The places of the panels that are not on screen. Whether they still belong to `layout` needs the declaration (`agreesWithLayout`). */
function readWholeLayout(raw: Record<string, unknown>, layout: Layout): Layout | undefined {
  try {
    const whole = Object.hasOwn(raw, 'wholeLayout') ? readCanonicalLayout(raw.wholeLayout)?.layout : undefined;
    return whole?.mode === layout.mode ? whole : undefined;
  } catch {
    // This optional record can be discarded independently of the saved layout.
    return undefined;
  }
}

function fromV2(
  raw: Record<string, unknown>, presetLayout?: PresetLayout, defaultPreset?: string,
): WorkspaceState | null {
  const preset = typeof raw.preset === 'string' ? raw.preset : defaultPreset;
  if (preset === undefined) return null;
  const layout = readLayout(raw.layout, mode => presetLayout?.(preset, mode));
  if (!layout) return null;
  if (preset === raw.preset && layout === raw.layout && Object.keys(raw).length === 3 && enumerable(raw, 'version')
    && enumerable(raw, 'preset') && enumerable(raw, 'layout')) return raw as WorkspaceState;
  const panels = mapRecord(raw.panels, readIntent);
  const shell = readShell(raw.shell);
  const maximized = readMaximized(raw.maximized);
  const memory = readMemory(raw.memory);
  const sharedRows = mapRecord(raw.sharedRows, readSharedRow);
  const preferredSeen = mapRecord(raw.preferredSeen, (value) => positiveInteger(value) ? value : undefined);
  const hiddenLayout = readHiddenLayout(raw, layout, panels);
  const otherMode = readOtherMode(raw, layout);
  const wholeLayout = readWholeLayout(raw, layout);
  return fields<WorkspaceState>(raw, {
    version: 2, preset, layout,
    ...(panels ? { panels } : {}), ...(shell ? { shell } : {}), ...(maximized ? { maximized } : {}),
    ...(memory ? { memory } : {}), ...(sharedRows ? { sharedRows } : {}), ...(preferredSeen ? { preferredSeen } : {}),
    ...(hiddenLayout ? { hiddenLayout } : {}), ...(otherMode ? { otherMode } : {}),
    ...(wholeLayout ? { wholeLayout } : {}),
  });
}

/** Decode and validate a stored v2 preference. */
export function migrate(
  raw: unknown, presetLayout?: PresetLayout, defaultPreset?: string,
): WorkspaceState | null {
  try {
    return isRecord(raw) && raw.version === 2 ? fromV2(raw, presetLayout, defaultPreset) : null;
  } catch {
    // Hostile or non-JSON values may contain throwing accessors or cyclic records.
    return null;
  }
}
