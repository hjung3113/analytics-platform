import { isRecord } from '@ap/contracts';
import { addPanel, addSplitBeside, groupOf, moveToNewRow, panelOrder, removeSplitToAnchor, splitBesideOf } from '../dock/commands';
import { canonicalDockTree, dockBranch, dockGroupsInReadingOrder, normalizeDockTree, type DockNode, type PanelEdge } from '../dock/schema';
import { captureDepartures, forgetPlacement, hasTrackedDeparture, isPlacementReturn, keepAbsentPlacements, MAX_STORED_ROW_PX, matchReturningPlacements, namedIds, restoreSlot, type PlacementMemory } from './workspacePlacement';
import { topLevelRows } from './workspaceRows';
import { rowSizingRequests, sameArrangement, type RowSizingRequest } from './workspaceRowSizing';
import { emitSharedRows, presetSharedRows, type SharedRow, type SharedRowSize } from './workspaceSharedRows';
import type { PanelWorkspaceLayout, WorkspacePanelSplit, WorkspacePreset, WorkspaceSpec } from './workspaceState';

type Group = Extract<DockNode, { type: 'group' }>;

type Declarations = {
  sharedRows?: readonly SharedRow[];
  below?: readonly string[];
  panelSplits?: Readonly<Record<string, WorkspacePanelSplit>>;
};

/**
 * Placement sources in order of precedence.
 *
 * | Command | Placement sources, highest priority first |
 * | --- | --- |
 * | Stage | Surviving slot → tracked record or tracked primary fallback → shared row → resolved split-before → declared below → primary tab. Bootstrap uses the preset for untracked panels. |
 * | Show | Surviving slot → explicit fallback → affected shared row → pin-open at its own declared preset bottom slot → collapsed-neighbour split → shown preset sibling → allowed below → nonprimary group or primary-right. Consume show history. |
 * | Preset/reset | Shared row → named slot → unnamed below → first preset group. Clear placement history. |
 * | Mode change | Surviving slot, or target preset when the arrangement matches the source of a usable preset pair. |
 */
type Mode = 'fit' | 'stack';
type PreviousLayout = { tree: DockNode; rows?: readonly number[]; mode: Mode };
type PresetDeclarations = Pick<Declarations, 'below' | 'sharedRows'>;
type ModePresets = Pick<WorkspaceSpec, 'presets' | 'initialPreset' | 'stackPreset' | 'below' | 'sharedRows'>;
type StageCommand = {
  kind: 'stage'; previousDeclarations?: Declarations; previous: PreviousLayout;
  departing: ReadonlySet<string>; returning: ReadonlySet<string>; context: ReconcileContext;
};
/** How a shown panel uses the declared bottom rows: a new last row, that only while rows are automatic, or its own preset row. */
export type ShowBelowPolicy = 'allow' | 'automatic' | 'pin';
type ShowCommand = {
  kind: 'show'; id: string; belowPolicy: ShowBelowPolicy; tree: DockNode;
  primaryId: string; preset: WorkspacePreset; hidden: readonly string[]; edge?: PanelEdge;
  below: readonly string[]; sharedRows: readonly SharedRow[];
  sharedRowSizes: readonly SharedRowSize[]; memory: PlacementMemory; automatic: boolean;
};
type ReconcileCommand = StageCommand | ShowCommand
  | { kind: 'preset' | 'reset'; preset: WorkspacePreset; shown: readonly string[]; declarations: PresetDeclarations }
  | { kind: 'modeChange'; target: Mode; tree: DockNode; spec: ModePresets };

type ReconcileContext = {
  primaryId: string;
  catalog: readonly string[];
  shown: readonly string[];
  named: ReadonlySet<string>;
  declarations: Declarations;
  /** The validated projection before any departure credit is transferred. */
  survivors: DockNode;
  preset: PanelWorkspaceLayout;
  memory: PlacementMemory;
  keptHeights: ReadonlyMap<string, number>;
  sharedRowSizes: readonly SharedRowSize[];
  automatic: boolean;
  unseen: ReadonlySet<string>;
  maximum: number;
  liveRows?: readonly number[];
};

type ReconciledLayout = {
  tree: DockNode;
  memory: PlacementMemory;
  sizing: readonly RowSizingRequest[];
};

/** Ratios -> shares of 100; anything unusable is left for `normalizeDockTree` (equal shares). */
function toShares(layout: unknown): unknown {
  if (!isRecord(layout) || layout.type !== 'branch' || !Array.isArray(layout.children)) return layout;
  const children = layout.children.map(toShares);
  const sizes = layout.sizes;
  const usable = Array.isArray(sizes) && sizes.length === children.length && sizes.every(size => typeof size === 'number' && Number.isFinite(size) && size > 0);
  const total = usable ? (sizes as number[]).reduce((sum, size) => sum + size, 0) : 0;
  return { ...layout, children, sizes: usable ? (sizes as number[]).map(size => (size / total) * 100) : undefined };
}

/** The preset's tree over exactly `ids` (panels the preset does not name join its first group; ids it names that are not in `ids` are dropped). */
export function presetTree(layout: PanelWorkspaceLayout, ids: readonly string[], below: readonly string[] = [], sharedRows: readonly SharedRow[] = []): DockNode {
  let tree = normalizeDockTree(toShares(layout), ids);
  // #2398: a `placement: 'below'` panel the preset does not name becomes a new last row instead of a tab in the first group.
  const named = namedIds(layout);
  for (const id of below) if (ids.includes(id) && !named.has(id) && panelOrder(tree).length > 1) tree = moveToNewRow(tree, id);
  return presetSharedRows(tree, ids, sharedRows, below);
}

const singleton = (id: string): Group => ({ type: 'group', panels: [id], active: id });
const validShare = (share: number) => Number.isFinite(share) && share > 0 && share < 100;

export function reconcile(command: StageCommand): ReconciledLayout;
export function reconcile(command: ShowCommand): Pick<ReconciledLayout, 'tree' | 'memory'>;
export function reconcile(command: Extract<ReconcileCommand, { kind: 'preset' | 'reset' | 'modeChange' }>): { tree: DockNode; preset?: string };
export function reconcile(command: ReconcileCommand) {
  switch (command.kind) {
    case 'stage': return reconcileStage(command);
    case 'show': return reconcileShow(command);
    case 'preset':
    case 'reset': return {
      tree: presetTree(command.preset.layout, command.shown, command.declarations.below, command.declarations.sharedRows),
      preset: command.preset.id,
    };
    case 'modeChange': {
      const { tree, target, spec } = command;
      const initial = spec.presets.find(preset => preset.id === spec.initialPreset);
      const stack = spec.stackPreset === undefined ? undefined : spec.presets.find(preset => preset.id === spec.stackPreset);
      const [from, to] = target === 'stack' ? [initial, stack] : [stack, initial];
      if (from && to) {
        const shown = panelOrder(tree);
        if (sameArrangement(tree, presetTree(from.layout, shown, spec.below, spec.sharedRows))) {
          return reconcile({ kind: 'preset', preset: to, shown, declarations: spec });
        }
      }
      return { tree };
    }
  }
}

function reconcileShow({ id, belowPolicy, tree, primaryId, preset, hidden, edge, below, sharedRows,
  sharedRowSizes, memory, automatic }: ShowCommand): Pick<ReconciledLayout, 'tree' | 'memory'> {
  const nextMemory = forgetPlacement(memory, id);
  if (memory.tabOnReturn?.includes(id)) {
    return { tree: appendPrimaryTabs(tree, primaryId, new Set([id])), memory: nextMemory };
  }
  const newLastRow = belowPolicy === 'allow' || (belowPolicy === 'automatic' && automatic);
  const allowedBelow = newLastRow ? below : [];
  const affected = new Set(sharedRows.filter(row => row.panels.includes(id)).map(row => row.id));
  if (affected.size) {
    const layout = emitSharedRows(tree, sharedRows, sharedRowSizes, allowedBelow, {
      affected, arriving: new Set([id]), moved: new Set(Object.keys(memory.movedPanels ?? {})),
    });
    return { tree: layout, memory: nextMemory };
  }
  const shown = new Set(panelOrder(tree));
  if (belowPolicy === 'pin' && edge !== undefined && below.includes(id)) {
    const projected = presetTree(preset.layout, [...shown, id], below);
    const pinned = pinPresetRow(tree, projected, id);
    if (pinned) return { tree: pinned, memory: nextMemory };
  }
  const presetLayout = presetTree(preset.layout, [...shown, ...hidden], allowedBelow);
  const noBeside = belowPolicy === 'pin' ? below : allowedBelow;
  const beside = edge !== undefined && !noBeside.includes(id) ? splitBesideOf(presetLayout, id, shown) : undefined;
  if (beside) return { tree: addSplitBeside(tree, id, beside), memory: nextMemory };
  const sibling = groupOf(presetLayout, id)?.panels.find(panel => panel !== id && shown.has(panel));
  if (sibling === undefined && allowedBelow.includes(id)) {
    const tabbed = appendPrimaryTabs(tree, primaryId, new Set([id]));
    return { tree: moveToNewRow(tabbed, id), memory: nextMemory };
  }
  const other = dockGroupsInReadingOrder(tree).find(group => !group.panels.includes(primaryId));
  const into = sibling ?? other?.active;
  const layout = into !== undefined && groupOf(tree, into)?.panels.includes(primaryId)
    ? appendPrimaryTabs(tree, primaryId, new Set([id]))
    : addPanel(tree, id, into !== undefined ? { panelId: into, position: 'center' } : { panelId: primaryId, position: 'right' });
  return { tree: layout, memory: nextMemory };
}

/** Restore a preset's full-width slot while keeping the live content and proportions of the other rows. */
function pinPresetRow(tree: DockNode, preset: DockNode, id: string): DockNode | undefined {
  if (preset.type !== 'branch' || preset.dir !== 'column') return;
  const slot = preset.children.findIndex(row => row.type === 'group' && row.panels.length === 1 && row.active === id);
  if (slot < 1) return;
  const projectedOrder = new Map(preset.children.flatMap((row, index) => panelOrder(row).map(panel => [panel, index] as const)));
  const rows = [...topLevelRows(tree)];
  const next = rows.findIndex(row => panelOrder(row).every(panel => (projectedOrder.get(panel) ?? slot) > slot));
  const index = next < 0 ? rows.length : next;
  const share = preset.sizes[slot]!;
  const base = tree.type === 'branch' && tree.dir === 'column' ? tree.sizes : [100];
  const sizes = base.map(size => size * (100 - share) / 100);
  rows.splice(index, 0, singleton(id));
  sizes.splice(index, 0, share);
  return dockBranch('column', sizes, rows);
}

/** Finalize stage positions and history, then emit row facts for allocation. */
function reconcileStage({ previousDeclarations, previous, departing, returning, context }: StageCommand): ReconciledLayout {
  const { primaryId, catalog, shown, named, declarations, survivors, preset, sharedRowSizes } = context;
  const { sharedRows = [], below = [], panelSplits = {} } = declarations;
  const known = new Set(catalog);
  const visible = new Set(shown);
  const keptHeights = new Map(context.keptHeights);
  let memory = context.memory;
  const bootstrap = !shown.some(id => named.has(id));
  let base = survivors;

  const movedDeparture = hasTrackedDeparture(memory, named, visible);
  const credited = Object.entries(panelSplits).filter(([id, split]) =>
    'before' in split && departing.has(id) && !known.has(id) && !Object.hasOwn(memory.movedPanels ?? {}, id));
  if (credited.length || movedDeparture) {
    let tree = previous.tree;
    for (const [id, split] of credited) {
      if ('before' in split) tree = removeSplitToAnchor(tree, id, split.before);
    }
    if (movedDeparture) {
      const heights = new Map<string, number | undefined>();
      const rows = previous.mode === 'stack' && !context.automatic ? previous.rows : undefined;
      if (rows || keptHeights.size) {
        topLevelRows(previous.tree).forEach((row, index) => {
          const ids = panelOrder(row);
          if (ids.some(id => visible.has(id))) return;
          for (const id of ids) heights.set(id, keptHeights.get(id) ?? rows?.[index]);
        });
      }
      const captured = captureDepartures(tree, visible, memory, heights);
      tree = captured.layout ?? survivors;
      memory = captured.memory;
    }
    if (!bootstrap) base = normalizeDockTree(tree, shown.filter(id => named.has(id) || id === primaryId));
  }

  if (bootstrap) base = presetTree(preset, shown.filter(id => id === primaryId || !isPlacementReturn(memory, id)), below, sharedRows);
  const initiallyPlaced = new Set(panelOrder(base));
  const incoming = bootstrap ? new Set([...returning].filter(id => !initiallyPlaced.has(id))) : returning;
  const matched = matchReturningPlacements(base, memory, incoming);
  const reserved = new Set<string>();
  const replay = (node: DockNode): DockNode => {
    const current = node.type === 'branch' ? { ...node, children: node.children.map(replay) } : node;
    const record = matched.claims.get(node);
    if (record === undefined) return current;
    const [id] = record.absent;
    if (record.height !== undefined) keptHeights.set(id, record.height);
    panelOrder(node).forEach(peer => reserved.add(peer));
    return restoreSlot(record, current);
  };
  const restored = matched.claims.size ? canonicalDockTree(replay(base)) : base;
  const affected = changedSharedRows(sharedRows, visible, named);
  const sharedMembers = new Set(sharedRows.flatMap(row => row.panels));
  const arrivals = planArrivals(restored, incoming, memory, sharedMembers, panelSplits, below);
  let tree = emitBottomRows(restored, arrivals.bottom);
  if (!bootstrap && affected.size) {
    const enteringShared = new Set([...incoming].filter(id => sharedMembers.has(id) && !isPlacementReturn(memory, id)));
    tree = emitSharedRows(tree, sharedRows, sharedRowSizes, below, {
      affected, arriving: enteringShared, reserved, moved: new Set(Object.keys(memory.movedPanels ?? {})),
    });
  }
  // A split joins its anchor only after shared membership is settled, so it cannot turn a changing shared row into a mixed one.
  const beforeSplits = tree;
  tree = emitSplits(tree, arrivals.splits);
  const placed = new Set(panelOrder(tree));
  const tabs = new Set([...incoming].filter(id => !placed.has(id)));
  tree = appendPrimaryTabs(tree, primaryId, tabs);
  // The transition without its split arrivals: it names each row's shared row and decides whether shared heights follow lineage.
  const settled = appendPrimaryTabs(beforeSplits, primaryId, tabs);
  const placementChanged = movedDeparture || matched.claims.size > 0;
  const match = arrivals.bottom.length > 0 || placementChanged ||
    (!bootstrap && (affected.size > 0 || (sharedRowSizes.length > 0 && named.size !== panelOrder(settled).length)));
  const sizing = rowSizingRequests(tree, previous.mode === 'fit' ? { kind: 'fit' } : {
    kind: 'stage', before: {
      tree: previous.tree, rows: previous.rows, automatic: context.automatic,
      declarations: previousDeclarations ?? declarations,
    },
    match, tracked: placementChanged, live: previousDeclarations !== undefined, liveRows: context.liveRows,
    maximum: context.maximum, storedMaximum: MAX_STORED_ROW_PX,
    // A split only widens the row of its anchor, so each row keeps its index and the row a split extended keeps its shared height.
    settled: topLevelRows(settled),
  }, declarations, sharedRowSizes, keptHeights, context.unseen);
  return { tree, memory: keepAbsentPlacements(matched.memory, known, tree, tabs), sizing };
}

function changedSharedRows(rows: readonly SharedRow[], visible: ReadonlySet<string>, named: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(rows.filter(row => row.panels.some(id => visible.has(id) !== named.has(id))).map(row => row.id));
}

type DeclaredSlot = { node: Group; share: number };
type DeclaredSplit = DeclaredSlot & { before: string };

/** A split anchors on a panel placed before the arrivals, or on an earlier declared arrival. */
function planArrivals(tree: DockNode, incoming: ReadonlySet<string>, memory: PlacementMemory, shared: ReadonlySet<string>,
  panelSplits: Readonly<Record<string, WorkspacePanelSplit>>, below: readonly string[]) {
  const anchors = new Set(panelOrder(tree));
  const splits: DeclaredSplit[] = [];
  const bottom: DeclaredSlot[] = [];
  const belowIds = new Set(below);
  for (const id of incoming) {
    if (isPlacementReturn(memory, id) || shared.has(id)) continue;
    const split = panelSplits[id];
    if (split && 'before' in split && validShare(split.share) && anchors.has(split.before)) {
      splits.push({ node: singleton(id), share: split.share, before: split.before });
    } else if (belowIds.has(id)) {
      const share = split && 'below' in split && validShare(split.below) ? split.below : 50;
      bottom.push({ node: singleton(id), share });
    } else continue;
    anchors.add(id);
  }
  return { splits, bottom };
}

/** Below slots consume the sequential column budget. */
function emitBottomRows(tree: DockNode, bottom: readonly DeclaredSlot[]): DockNode {
  if (!bottom.length) return tree;
  const column = tree.type === 'branch' && tree.dir === 'column' ? tree : undefined;
  const entries: { node: DockNode; share: number }[] = (column?.children ?? [tree]).map((node, index) => ({ node, share: column?.sizes[index] ?? 100 }));
  entries.push(...bottom);
  const baseCount = entries.length - bottom.length;
  const sizes = entries.map(({ share }, index) => {
    let weight = share;
    const firstLater = Math.max(0, index - baseCount + 1);
    // Keep the legacy operation order so a serialized no-op keeps the same precision.
    for (let at = firstLater; at < bottom.length; at++) {
      const remaining = 100 - bottom[at]!.share;
      weight = !column && index === 0 && at === 0 ? remaining : weight * remaining / 100;
    }
    return weight;
  });
  return dockBranch('column', sizes, entries.map(entry => entry.node));
}

/** Each split takes its share of the group that holds its anchor when it is emitted; the weights are local to that group. */
function emitSplits(tree: DockNode, splits: readonly DeclaredSplit[]): DockNode {
  if (!splits.length) return tree;
  const slots = (group: Group, weight: number): { node: DockNode; weight: number }[] => {
    const entries = splits.filter(split => group.panels.includes(split.before)).flatMap(({ node, share }) => {
      const added = weight * share / 100;
      weight -= added;
      return slots(node, added);
    });
    return [...entries, { node: group, weight }];
  };
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') {
      const entries = slots(node, 100);
      return entries.length === 1 ? node : dockBranch('row', entries.map(entry => entry.weight), entries.map(entry => entry.node));
    }
    const entries = node.children.flatMap((child, index) => {
      const weight = node.sizes[index]!;
      if (node.dir === 'row' && child.type === 'group') return slots(child, weight);
      return [{ node: walk(child), weight }];
    });
    return dockBranch(node.dir, entries.map(entry => entry.weight), entries.map(entry => entry.node));
  };
  return walk(tree);
}

function appendPrimaryTabs(tree: DockNode, primaryId: string, tabs: ReadonlySet<string>): DockNode {
  if (!tabs.size) return tree;
  const visit = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(visit) };
    return node.panels.includes(primaryId) ? { ...node, panels: [...node.panels, ...tabs] } : node;
  };
  return visit(tree);
}
