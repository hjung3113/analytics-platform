/**
 * Pure state of a menu workspace (ADR-0067 decisions 3-5, 18-20): which preset is current, the dock tree, which panels are hidden.
 * Maximize is never part of it. No React, no storage.
 */
import { isRecord } from '@ap/contracts';
import { activatePanel, addPanel, addSplitBeside, groupOf, moveToNewRow, panelOrder, removePanel, splitBesideOf } from '../dock/commands';
import { dockTheme } from '../dock/dockPresentation';
import { dockGroupsInReadingOrder, isValidDockTree, normalizeDockTree, parseFloatingPanels, type DockNode, type DockFloatingPanel, type PanelEdge } from '../dock/schema';
import { forgetPlacement, MAX_STORED_ROW_PX, namedIds, readPendingHeights, readPlacementMemory, WORKSPACE_PANEL_ID, type PlacementMemory } from './workspacePlacement';
import { presetTree, reconcile } from './workspaceReconcile';
import { legacyFitShares, placeSharedRows, readSharedRowSizes, rememberSharedRowSizes, sharedRowOf, type LegacyFitShare, type SharedRow, type SharedRowSize } from './workspaceSharedRows';
import { ROW_MIN_HEIGHT, topLevelRows, validPreferred, withRowShares, type PreferredHeight, type RowMinimum } from './workspaceRows';
import { allocateRows, rowConstraintsOf, rowSizingRequests, sameArrangement, type RowAllocation } from './workspaceRowSizing';

/** The arrangement a preset describes. Structurally the dock tree; `sizes` are ratios (any positive numbers, only their proportions count). */
export type PanelWorkspaceLayout =
  | { type: 'group'; panels: string[]; active?: string }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: PanelWorkspaceLayout[] };

/**
 * `mode` absent = fit (the workspace fills its container); `'stack'` = the top-level rows keep their own px in `rows` (the single source; the
 * layout's top-level shares are their projection). Both are optional so a state written before them still loads and an older reader ignores them.
 */
const AUTOMATIC_HEIGHT = Symbol('workspace automatic height');
// Keep unmapped legacy shares for this mount without adding a field to stored preferences.
const LEGACY_FIT_SHARES = Symbol('workspace legacy fit shares');

/**
 * `preferredSeen`: the last checked `preferredHeight` px for each panel, including panels temporarily absent from the workspace. A stored stack row
 * under its preferred height is raised once on a new or larger declaration (#2786); after that the user's own smaller height stays.
 */
export type WorkspaceState = PlacementMemory & { v: 1; preset: string; layout: DockNode; hidden: string[]; mode?: 'stack'; rows?: number[]; preferredSeen?: Record<string, number>; collapsed?: Record<string, PanelEdge>; floating?: DockFloatingPanel[]; sharedRowSizes?: SharedRowSize[]; [AUTOMATIC_HEIGHT]?: true; [LEGACY_FIT_SHARES]?: LegacyFitShare[] };
export type WorkspacePreset = { id: string; layout: PanelWorkspaceLayout };
export type WorkspacePanelSplit = { before: string; share: number } | { below: number };

/** Static identifiers only: nothing from data can reach a storage key. */
export const WORKSPACE_ID = /^[a-z][a-z0-9._-]{0,63}$/;
export { WORKSPACE_PANEL_ID };

export { presetTree };

export type WorkspaceSpec = {
  panelIds: readonly string[]; primaryId: string; presets: readonly WorkspacePreset[]; initialPreset: string;
  /** Least px of a row in stack mode; default 200. */
  rowMinimum?: RowMinimum;
  /** Height mode of a workspace nobody has touched; a saved preference (fit included) always wins. Default stack (ADR-0130). */
  initialMode?: 'fit' | 'stack';
  /** Preset id the menu arranges its panels in while stacked (ADR-0130): an untouched workspace that starts in stack starts on it, and the mode switch applies it while the arrangement is still the initial preset's. Unknown ids are ignored. */
  stackPreset?: string;
  /** Panels declared with `placement: 'below'` (#2398): when the layout does not hold them yet they open as a new last row, not a tab. */
  below?: readonly string[];
  panelSplits?: Readonly<Record<string, WorkspacePanelSplit>>;
  sharedRows?: readonly SharedRow[];
  /** Panels' declared `preferredHeight` px and the row height they ask for (#2786): restore raises a stored row once when a declaration is new or grew. */
  preferredHeights?: ReadonlyMap<string, number>;
  rowPreferred?: PreferredHeight;
};

/** Refresh the current panels' declarations while remembering the heights of panels outside this panel set. */
function withPreferredSeen(state: WorkspaceState, spec: WorkspaceSpec, previous?: unknown): WorkspaceState {
  const seen = new Map<string, number>();
  if (isRecord(previous)) {
    for (const [id, px] of Object.entries(previous)) {
      if (WORKSPACE_PANEL_ID.test(id) && validPreferred(px)) seen.set(id, px);
    }
  }
  for (const id of spec.panelIds) {
    const px = spec.preferredHeights?.get(id);
    if (validPreferred(px)) seen.set(id, px);
    else seen.delete(id);
  }
  return seen.size ? { ...state, preferredSeen: Object.fromEntries(seen) } : state;
}

function pendingHeightsFor(layout: DockNode, pending: Record<string, number> | undefined): Pick<PlacementMemory, 'pendingRowHeights'> {
  if (!pending) return {};
  const entries = panelOrder(layout).flatMap(id => Object.hasOwn(pending, id) ? [[id, pending[id]!] as const] : []);
  return entries.length ? { pendingRowHeights: Object.fromEntries(entries) } : {};
}

/** The height mode of `state`: fit (no `mode`, no `rows`), or stack with `rows` (absent while they are still to be measured). */
export function withRows(state: WorkspaceState, mode: 'fit' | 'stack', rows?: readonly number[]): WorkspaceState {
  const { mode: _mode, rows: _rows, [AUTOMATIC_HEIGHT]: _automatic, pendingRowHeights, ...base } = state;
  if (mode === 'fit') return base;
  if (!rows) return { ...base, mode: 'stack', ...pendingHeightsFor(base.layout, pendingRowHeights) };
  return { ...base, layout: withRowShares(base.layout, rows), mode: 'stack', rows: [...rows] };
}

/** Adjust measured rows while keeping already-remembered shared heights in sync with their changed rows. */
export function withAdjustedRowHeights(state: WorkspaceState, heights: readonly number[], declarations: readonly SharedRow[]): WorkspaceState {
  if (heights.length === state.rows?.length && heights.every((px, index) => px === state.rows?.[index])) return state;
  const next = withRows(state, 'stack', heights);
  if (!declarations.length || !state.sharedRowSizes?.some(size => size.height !== undefined)) return next;
  const changed = new Map<string, number>();
  topLevelRows(state.layout).forEach((row, index) => {
    const px = heights[index]!;
    if (px === state.rows?.[index]) return;
    const shared = sharedRowOf(row, declarations);
    if (shared) changed.set(shared.id, px);
  });
  return { ...next, sharedRowSizes: state.sharedRowSizes.map(size => {
    const height = changed.get(size.id);
    return height === undefined || size.height === undefined ? size : { ...size, height };
  }) };
}

/**
 * What stack mode needs from the page to size rows: the least height per row, the most a row may be given, the height fit mode gives the layout,
 * the px that make one row fill what the page shows (`oneRow`) and the rows' preferred heights where panels declare them.
 */
export type RowEnv = { minimum: RowMinimum; maximum: number; baseline: number; oneRow: number; preferred?: PreferredHeight };

export const hasAutomaticRows = (state: WorkspaceState): boolean => state[AUTOMATIC_HEIGHT] === true;

/** Auto-fill provenance is local to this mount, and its measured heights are omitted from the saved state. */
export function workspacePreference(state: WorkspaceState, declaredIds?: ReadonlySet<string>): WorkspaceState {
  const preference = hasAutomaticRows(state) ? withRows(state, 'stack') : state;
  if (!declaredIds || !preference.preferredSeen) return preference;
  const entries = Object.entries(preference.preferredSeen).filter(([id]) => declaredIds.has(id));
  const { preferredSeen: _previous, ...layout } = preference;
  return entries.length ? { ...layout, preferredSeen: Object.fromEntries(entries) } : layout;
}

/** Commit the allocator's px and shared-height updates once. */
function withAllocation(state: WorkspaceState, { rows, automatic, pendingRowHeights, sharedHeights }: RowAllocation): WorkspaceState {
  const next = withRows(state, 'stack', rows);
  if (automatic) next[AUTOMATIC_HEIGHT] = true;
  if (pendingRowHeights) next.pendingRowHeights = pendingRowHeights;
  if (sharedHeights?.size) next.sharedRowSizes = state.sharedRowSizes?.map(size => {
    const height = sharedHeights.get(size.id);
    return height === undefined || size.height === undefined ? size : { ...size, height };
  });
  return next;
}

const viewportOf = (env: RowEnv) => ({ maximum: env.maximum, baseline: env.baseline, oneRow: env.oneRow, gap: dockTheme(true).gap });
const pendingOf = (state: WorkspaceState) => new Map(Object.entries(state.pendingRowHeights ?? {}));

export function measureWorkspaceRows(state: WorkspaceState, env: RowEnv, below: readonly string[] = [], sharedRows: readonly SharedRow[] = []): WorkspaceState {
  const automatic = hasAutomaticRows(state);
  const requests = rowSizingRequests(state.layout, { kind: 'measure', viewport: viewportOf(env), rows: state.rows, automatic },
    { below, sharedRows }, state.sharedRowSizes, pendingOf(state));
  const allocation = allocateRows(requests, rowConstraintsOf(requests, env.minimum, env.preferred));
  if (allocation.automatic && automatic && allocation.rows?.length === state.rows?.length
    && allocation.rows?.every((height, index) => height === state.rows![index])) return state;
  return withAllocation(state, allocation);
}

/** Record a user resize before a later visibility change can discard its dimensions. */
export function rememberSharedRows(previous: WorkspaceState, state: WorkspaceState, declarations: readonly SharedRow[]): WorkspaceState {
  if (!declarations.length || !sameArrangement(previous.layout, state.layout)) return state;
  const sharedRowSizes = rememberSharedRowSizes(previous.layout, state.layout, declarations, state.sharedRowSizes ?? [], {
    stack: state.mode === 'stack', previousHeights: previous.rows, heights: state.rows,
  });
  return sharedRowSizes.length ? { ...state, sharedRowSizes } : state;
}

/** Repair a live panel set with the declarations from its previous arrangement. */
export function updateWorkspacePanels(previous: WorkspaceState, spec: WorkspaceSpec, previousBelow: readonly string[],
  maxRow = MAX_STORED_ROW_PX, previousSharedRows = spec.sharedRows,
): WorkspaceState {
  return normalizeWorkspaceState(previous, spec, { maxRow, previousDeclarations: { below: previousBelow, sharedRows: previousSharedRows } });
}

/**
 * `next` is `previous` after an edit; the rows follow it. Fit: no rows. Stack, `keep`: rows that keep their panels keep their px, a new row
 * gets 360, a gone row is dropped (rows still to be measured stay so). Stack, `enter` (preset, `기본 배치`): rows are derived again from the new
 * shares and the baseline, never from the current stack height. `created`: the panel the edit moved into a row of its own (see `reconcileRows`).
 */
export function settleRows(previous: WorkspaceState, next: WorkspaceState, how: 'keep' | 'enter', env: RowEnv, created?: string, below: readonly string[] = [], sharedRows: readonly SharedRow[] = []): WorkspaceState {
  if (next === previous) return previous;
  if (next.mode !== 'stack') return next.mode !== undefined || next.rows !== undefined ? withRows(next, 'fit') : next;
  if (how === 'enter') return measureWorkspaceRows(withRows(next, 'stack'), env, below, sharedRows);
  const declarations = { below, sharedRows };
  const requests = rowSizingRequests(next.layout, {
    kind: 'edit', before: { tree: previous.layout, rows: previous.rows, automatic: hasAutomaticRows(previous), declarations },
    viewport: viewportOf(env), rows: next.rows, created,
  }, declarations, next.sharedRowSizes, pendingOf(next));
  return withAllocation(next, allocateRows(requests, rowConstraintsOf(requests, env.minimum, env.preferred)));
}

/** First viewport clamp and sash events supply px from the caller and share the constraint adapter. */
export function resizeWorkspaceRows(state: WorkspaceState, kind: 'clamp' | 'sash', heights: readonly number[],
  minimum: RowMinimum, maximum: number, sharedRows: readonly SharedRow[],
): WorkspaceState {
  if (state.mode !== 'stack') return state;
  const requests = rowSizingRequests(state.layout, { kind, heights, maximum });
  if (heights.length !== requests.length) return state;
  const rows = allocateRows(requests, rowConstraintsOf(requests, minimum)).rows!;
  return kind === 'clamp' ? withAdjustedRowHeights(state, rows, sharedRows) : rememberSharedRows(state, withRows(state, 'stack', rows), sharedRows);
}

function readStoredRows(raw: unknown): number[] | undefined {
  return Array.isArray(raw) && raw.every(px => typeof px === 'number' && Number.isFinite(px) && px > 0 && px <= MAX_STORED_ROW_PX)
    ? raw.map(px => Math.round(px))
    : undefined;
}

const presetOf = (spec: WorkspaceSpec, id: string) => spec.presets.find(preset => preset.id === id) ?? spec.presets[0]!;

/** The menu's `stackPreset`, only when it names a preset (an exact lookup: `presetOf` would fall back to the first preset). */
const stackPresetOf = (spec: Pick<WorkspaceSpec, 'presets' | 'stackPreset'>) => (spec.stackPreset === undefined ? undefined : spec.presets.find(preset => preset.id === spec.stackPreset));

/** The state of a workspace nobody has touched: nothing hidden, the menu's `initialMode` (default stack, with rows measured after mount); a stack start uses the `stackPreset`, else the initial preset. */
export function initialWorkspaceState(spec: WorkspaceSpec): WorkspaceState {
  const stack = spec.initialMode !== 'fit';
  const preset = (stack ? stackPresetOf(spec) : undefined) ?? presetOf(spec, spec.initialPreset);
  const state = withPreferredSeen({ v: 1, preset: preset.id, layout: presetTree(preset.layout, spec.panelIds, spec.below, spec.sharedRows), hidden: [] }, spec);
  return stack ? { ...state, mode: 'stack' } : state;
}

/** `state` moved from the arrangement of preset `from` to that of preset `to`, only while it still is `from`'s (the user's own arrangement is the user's). */
function moveArrangement(state: WorkspaceState, presets: readonly WorkspacePreset[], from: string, to: string | undefined, below?: readonly string[], sharedRows?: readonly SharedRow[]): WorkspaceState {
  const source = presets.find(preset => preset.id === from);
  const target = to === undefined ? undefined : presets.find(preset => preset.id === to);
  if (!source || !target) return state;
  const shown = panelOrder(state.layout);
  return sameArrangement(state.layout, presetTree(source.layout, shown, below, sharedRows)) ? applyPreset(state, target, below, sharedRows) : state;
}

/**
 * The height mode switch (`화면 맞춤` ↔ `아래로 쌓기`). Fit to stack applies `stackPreset` when the layout is still the initial preset's; stack to fit applies the
 * initial preset when it is still the `stackPreset`'s; any other arrangement is kept. Without a usable `stackPreset` the arrangement is always kept.
 */
export function changeMode(current: WorkspaceState, mode: 'fit' | 'stack', spec: Pick<WorkspaceSpec, 'presets' | 'initialPreset' | 'stackPreset' | 'below' | 'sharedRows'>, env: RowEnv): WorkspaceState {
  const stackPreset = stackPresetOf(spec)?.id;
  if (mode === 'fit') {
    if (current.mode !== 'stack') return current;
    return withRows(stackPreset === undefined ? current : moveArrangement(current, spec.presets, stackPreset, spec.initialPreset, spec.below, spec.sharedRows), 'fit');
  }
  if (current.mode === 'stack') return current;
  const arranged = stackPreset === undefined ? current : moveArrangement(current, spec.presets, spec.initialPreset, stackPreset, spec.below, spec.sharedRows);
  const requests = rowSizingRequests(arranged.layout, { kind: 'enter', viewport: viewportOf(env), automatic: false }, spec, arranged.sharedRowSizes);
  return withAllocation(arranged, allocateRows(requests, rowConstraintsOf(requests, env.minimum, env.preferred)));
}

/**
 * Repairs any value into a valid state for `spec`. Never throws. A wrong `v` or a value that is not an object gives the initial state;
 * an unknown preset keeps the layout and falls back to the initial preset's name; `hidden` keeps known, non-primary, distinct ids; a
 * panel that is neither in the tree nor hidden joins the primary's group (behind its active tab); the primary is never hidden. `mode` other
 * than `'stack'` is fit; stack `rows` that are not finite positive numbers, or not one per top-level row, are dropped (the workspace measures
 * them again), and each is raised to its row's minimum.
 */
export function normalizeWorkspaceState(raw: unknown, spec: WorkspaceSpec, {
  fromStorage = false, maxRow = MAX_STORED_ROW_PX, previousBelow, previousDeclarations = previousBelow && { below: previousBelow },
}: {
  fromStorage?: boolean; maxRow?: number; previousBelow?: readonly string[];
  previousDeclarations?: Pick<WorkspaceSpec, 'below' | 'sharedRows'>;
} = {}): WorkspaceState {
  try {
    if (!isRecord(raw) || raw.v !== 1) return initialWorkspaceState(spec);
    const known = new Set(spec.panelIds);
    const hidden = Array.isArray(raw.hidden)
      ? [...new Set(raw.hidden.filter((id): id is string => typeof id === 'string' && known.has(id) && id !== spec.primaryId))]
      : [];
    const allowed = new Set(spec.panelIds.filter(id => id !== spec.primaryId));
    const collapsed = isRecord(raw.collapsed) ? Object.fromEntries(Object.entries(raw.collapsed).filter((entry): entry is [string, PanelEdge] => allowed.has(entry[0]) && (entry[1] === 'left' || entry[1] === 'top'))) : {};
    const floating = parseFloatingPanels(raw.floating, allowed);
    floating.forEach(panel => { if (!hidden.includes(panel.panelId)) hidden.push(panel.panelId); });
    let extra = { ...(Object.keys(collapsed).length ? { collapsed } : {}), ...(floating.length ? { floating } : {}) };
    const preset = typeof raw.preset === 'string' && spec.presets.some(candidate => candidate.id === raw.preset) ? raw.preset : presetOf(spec, spec.initialPreset).id;
    const shown = spec.panelIds.filter(id => !hidden.includes(id));
    const named = namedIds(raw.layout);
    const shared = spec.sharedRows ?? [];
    const sizes = readSharedRowSizes(raw.sharedRowSizes);
    let legacy = (raw as Partial<WorkspaceState>)[LEGACY_FIT_SHARES] ?? [];
    if (fromStorage && raw.mode !== 'stack' && raw.sharedRowSizes === undefined && isValidDockTree(raw.layout, [...named])) {
      legacy = legacyFitShares(normalizeDockTree(raw.layout, [...named]), spec.primaryId);
    }
    const pending = legacy.filter(({ panels, share }) => {
      const declaration = shared.find(row => panels.every(id => row.panels.includes(id)));
      if (!declaration) return true;
      if (!sizes.some(size => size.id === declaration.id)) sizes.push({ id: declaration.id, share });
      return false;
    });
    extra = { ...extra, ...(sizes.length ? { sharedRowSizes: sizes } : {}), ...(pending.length ? { [LEGACY_FIT_SHARES]: pending } : {}) };
    const placed = shown.filter(id => named.has(id) || id === spec.primaryId);
    const visible = new Set(shown);
    const memory = readPlacementMemory(raw);
    const keptHeights = readPendingHeights(raw.mode === 'stack' ? raw.pendingRowHeights : undefined);
    for (const id of keptHeights.keys()) { if (!Object.hasOwn(memory.movedPanels ?? {}, id)) keptHeights.delete(id); }
    const previous = normalizeDockTree(raw.layout, [...named]);
    const survivors = normalizeDockTree(raw.layout, placed);
    const mode: 'fit' | 'stack' = raw.mode === 'stack' ? 'stack' : 'fit';
    const previousLayout = { tree: previous, rows: mode === 'stack' ? readStoredRows(raw.rows) : undefined, mode };
    const seen = isRecord(raw.preferredSeen) ? raw.preferredSeen : {};
    const unseen = new Set([...(spec.preferredHeights ?? [])].flatMap(([id, px]) => {
      const prior = seen[id];
      return validPreferred(px) && (!validPreferred(prior) || prior < px) ? [id] : [];
    }));
    const stage = reconcile({
      command: { kind: 'stage', previousDeclarations },
      previous: previousLayout,
      departing: new Set([...named].filter(id => !visible.has(id))),
      returning: new Set(shown.filter(id => !named.has(id) && id !== spec.primaryId)),
      context: {
        primaryId: spec.primaryId, catalog: spec.panelIds, shown, named,
        declarations: { sharedRows: shared, below: spec.below, panelSplits: spec.panelSplits },
        survivors, preset: presetOf(spec, preset).layout, memory,
        keptHeights, sharedRowSizes: sizes, automatic: hasAutomaticRows(raw as WorkspaceState),
        unseen, maximum: maxRow, liveRows: previousDeclarations ? (raw as WorkspaceState).rows : undefined,
      },
    });
    const state = { v: 1 as const, preset, layout: stage.tree, hidden, ...extra, ...stage.memory };
    const minimum = spec.rowMinimum ?? (() => ROW_MIN_HEIGHT);
    const withStackRows = mode === 'stack'
      ? withAllocation(state, allocateRows(stage.sizing, rowConstraintsOf(stage.sizing, minimum, spec.rowPreferred)))
      : state;
    return withPreferredSeen(withStackRows, spec, raw.preferredSeen);
  } catch {
    return initialWorkspaceState(spec);
  }
}

function joinPrimary(layout: DockNode, id: string, primaryId: string): DockNode {
  const before = groupActive(layout, primaryId);
  const joined = addPanel(layout, id, { panelId: primaryId, position: 'center' });
  return before ? activatePanel(joined, before) : joined;
}

function groupActive(tree: DockNode, panelId: string): string | undefined {
  const find = (node: DockNode): string | undefined => (node.type === 'group' ? (node.panels.includes(panelId) ? node.active : undefined) : node.children.map(find).find(Boolean));
  return find(tree);
}

/** Switches to `preset`: its arrangement of the panels that are shown; hidden panels stay hidden. The panels stay the same, so nothing remounts. */
export function applyPreset(state: WorkspaceState, preset: WorkspacePreset, below?: readonly string[], sharedRows?: readonly SharedRow[]): WorkspaceState {
  const { movedPanels: _moved, keptPlacements: _kept, tabOnReturn: _tabs, pendingRowHeights: _pending, ...rest } = state;
  return { ...rest, preset: preset.id, layout: presetTree(preset.layout, panelOrder(state.layout), below, sharedRows) };
}

/** `기본 배치`: the current preset's arrangement of every panel; nothing hidden. The height mode is the user's and stays as it is (never reset to `initialMode`). */
export function resetLayout(state: WorkspaceState, preset: WorkspacePreset, below?: readonly string[], sharedRows?: readonly SharedRow[]): WorkspaceState {
  const { sharedRowSizes: _sizes, movedPanels: _moved, keptPlacements: _kept, tabOnReturn: _tabs, pendingRowHeights: _pending, [LEGACY_FIT_SHARES]: _legacy, ...rest } = state;
  return { ...rest, preset: preset.id, layout: presetTree(preset.layout, [...panelOrder(state.layout), ...state.hidden], below, sharedRows), hidden: [], floating: [] };
}

export function collapsePanel(state: WorkspaceState, panelId: string, primaryId: string, edge: PanelEdge): WorkspaceState {
  if (panelId === primaryId) return state;
  const next = hidePanel(state, panelId, primaryId);
  return { ...next, collapsed: { ...next.collapsed, [panelId]: edge }, floating: next.floating?.filter(panel => panel.panelId !== panelId) };
}

export function floatPanel(state: WorkspaceState, panel: DockFloatingPanel, primaryId: string): WorkspaceState {
  if (panel.panelId === primaryId) return state;
  const next = hidePanel(state, panel.panelId, primaryId);
  return { ...next, floating: [...(next.floating ?? []).filter(item => item.panelId !== panel.panelId), panel] };
}

/**
 * Takes `panelId` out of the tree. The space it frees is shared by its siblings in proportion, so no panel (the primary above all) ends
 * up smaller. The primary and a panel that is not shown change nothing.
 */
export function hidePanel(state: WorkspaceState, panelId: string, primaryId: string): WorkspaceState {
  if (panelId === primaryId || !panelOrder(state.layout).includes(panelId)) return state;
  return { ...state, layout: removePanel(state.layout, panelId), hidden: [...state.hidden, panelId] };
}

/**
 * Brings `panelId` back without covering the primary: into the group of a panel that shares its group in `preset` and is still shown
 * (the active tab there, unless that group holds the primary, which then stays active); else into the first group in reading order that
 * does not hold the primary; else to the right of the primary. For a panel listed in `below`, the fallback is a new last row.
 * `declaredBelow` (default `below`) names the declared bottom rows that never return through the beside-neighbour split.
 */
export function showPanel(state: WorkspaceState, panelId: string, primaryId: string, preset: WorkspacePreset, below: readonly string[] = [], sharedRows: readonly SharedRow[] = [], declaredBelow: readonly string[] = below): WorkspaceState {
  if (!state.hidden.includes(panelId)) return state;
  const shown = panelOrder(state.layout);
  const after = { ...forgetPlacement(state, panelId), hidden: state.hidden.filter(id => id !== panelId), ...(state.floating ? { floating: state.floating.filter(panel => panel.panelId !== panelId) } : {}) };
  if (state.tabOnReturn?.includes(panelId)) return { ...after, layout: joinPrimary(state.layout, panelId, primaryId) };
  if (sharedRows.some(row => row.panels.includes(panelId))) {
    return { ...after, layout: placeSharedRows(state.layout, [...shown, panelId], sharedRows, state.sharedRowSizes ?? [], below) };
  }
  const presetLayout = presetTree(preset.layout, [...shown, ...state.hidden], below);
  // A collapsed panel pinned open returns beside its preset neighbour, not into another group as a tab; its remembered edge stays (#2435, #3450).
  // A declared bottom row (`declaredBelow`, also when `below` is not forwarded) never gets a new split beside an upper pane (#3450).
  const beside = state.collapsed?.[panelId] !== undefined && !declaredBelow.includes(panelId) ? splitBesideOf(presetLayout, panelId, new Set(shown)) : undefined;
  if (beside) return { ...after, layout: addSplitBeside(state.layout, panelId, beside) };
  const home = groupOf(presetLayout, panelId);
  const sibling = home?.panels.find(id => id !== panelId && shown.includes(id));
  const appendBelow = sibling === undefined && below.includes(panelId);
  const other = dockGroupsInReadingOrder(state.layout).find(group => !group.panels.includes(primaryId));
  const into = appendBelow ? primaryId : sibling ?? other?.active;
  const primaryActive = groupActive(state.layout, primaryId);
  let layout = addPanel(state.layout, panelId, into !== undefined ? { panelId: into, position: 'center' } : { panelId: primaryId, position: 'right' });
  if (into !== undefined && groupOf(layout, panelId)?.panels.includes(primaryId) && primaryActive) layout = activatePanel(layout, primaryActive);
  if (appendBelow) layout = moveToNewRow(layout, panelId);
  return { ...after, layout };
}

/** The tab that should take focus after `panelId` was hidden: the one now active in the group it left, else the primary's. */
export function tabAfterHide(before: WorkspaceState, after: WorkspaceState, panelId: string, primaryId: string): string {
  const left = groupOf(before.layout, panelId)?.panels.find(id => id !== panelId);
  return (left !== undefined ? groupOf(after.layout, left)?.active : undefined) ?? primaryId;
}

export const sameWorkspaceState = (a: WorkspaceState, b: WorkspaceState) => JSON.stringify(a) === JSON.stringify(b);

export { purgePanelPlacement, rememberPlacement } from './workspacePlacement';
