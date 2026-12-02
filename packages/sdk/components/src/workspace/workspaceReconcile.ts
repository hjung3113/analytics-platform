import { isRecord } from '@ap/contracts';
import { moveToNewRow, panelOrder, removeSplitToAnchor } from '../dock/commands';
import { canonicalDockTree, dockBranch, dockGroups, normalizeDockTree, type DockNode } from '../dock/schema';
import { captureDepartures, hasTrackedDeparture, isPlacementReturn, keepAbsentPlacements, MAX_STORED_ROW_PX, matchReturningPlacements, namedIds, restoreSlot, type PlacementMemory } from './workspacePlacement';
import { topLevelRows } from './workspaceRows';
import { rowSizingRequests, type RowSizingRequest } from './workspaceRowSizing';
import { placeSharedRows, type SharedRow, type SharedRowSize } from './workspaceSharedRows';
import type { PanelWorkspaceLayout, WorkspacePanelSplit } from './workspaceState';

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
 *
 * Stage is the active command in this pass. Explicit commands move here after row allocation.
 */
export type ReconcileCommand =
  | { kind: 'stage'; previousDeclarations?: Declarations }
  | { kind: 'show'; id: string; belowPolicy: 'allow' | 'automatic' | 'pin' }
  | { kind: 'preset'; id: string }
  | { kind: 'reset' }
  | { kind: 'modeChange'; target: 'fit' | 'stack' };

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
  return placeSharedRows(tree, ids, sharedRows, [], below);
}

const singleton = (id: string): Group => ({ type: 'group', panels: [id], active: id });
const validShare = (share: number) => Number.isFinite(share) && share > 0 && share < 100;

/** Finalize stage positions and history, then emit row facts for allocation. */
export function reconcile({ command, previous, departing, returning, context }: {
  command: Extract<ReconcileCommand, { kind: 'stage' }>;
  previous: { tree: DockNode; rows?: readonly number[]; mode: 'fit' | 'stack' };
  departing: ReadonlySet<string>;
  returning: ReadonlySet<string>;
  context: ReconcileContext;
}): ReconciledLayout {
  const { primaryId, catalog, shown, named, declarations, survivors, preset, sharedRowSizes } = context;
  const { sharedRows = [], below = [], panelSplits = {} } = declarations;
  const known = new Set(catalog);
  const visible = new Set(shown);
  const keptHeights = new Map(context.keptHeights);
  let memory = context.memory;
  const bootstrap = !shown.some(id => named.has(id));
  let base = survivors;

  switch (command.kind) {
    case 'stage': {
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
      const sharedChanged = sharedRows.some(row => row.panels.some(id => visible.has(id) !== named.has(id)));
      const sharedArrivals = sharedRows.filter(row => row.panels.some(id => incoming.has(id) && !isPlacementReturn(memory, id)));
      const managed = sharedChanged ? sharedRows.map(row => {
        // Preserve the restored slot across an arrival in a separate declared row (F10-1).
        // The stage still uses the legacy shared rebuild for departures and same-row changes.
        const protectRestoredPeers = sharedArrivals.some(arrival => arrival.id !== row.id);
        const panels = row.panels.filter(id => !isPlacementReturn(memory, id) && !(protectRestoredPeers && reserved.has(id)));
        return { ...row, panels };
      }) : sharedRows;
      const sharedMembers = new Set(managed.flatMap(row => row.panels));
      const arrivals = planArrivals(restored, incoming, memory, sharedMembers, panelSplits, below);
      // The declared weights feed the shared budget when it changes. The emitted tree supplies the final fit shares.
      let tree = emitDeclarations(restored, arrivals.splits, arrivals.bottom);
      if (!bootstrap && sharedChanged) {
        const placed = new Set(panelOrder(tree));
        tree = placeSharedRows(tree, shown.filter(id => placed.has(id) || sharedMembers.has(id)), managed, sharedRowSizes, below);
      }
      const placed = new Set(panelOrder(tree));
      const tabs = new Set([...incoming].filter(id => !placed.has(id)));
      tree = appendPrimaryTabs(tree, primaryId, tabs);
      const placementChanged = movedDeparture || matched.claims.size > 0;
      const match = arrivals.bottom.length > 0 || placementChanged ||
        (!bootstrap && (sharedChanged || (sharedRowSizes.length > 0 && named.size !== shown.length)));
      const sizing = rowSizingRequests(tree, previous.mode === 'fit' ? { kind: 'fit' } : {
        kind: 'stage', before: {
          tree: previous.tree, rows: previous.rows, automatic: context.automatic,
          declarations: command.previousDeclarations ?? declarations,
        },
        match, tracked: placementChanged, live: command.previousDeclarations !== undefined, liveRows: context.liveRows,
        maximum: context.maximum, storedMaximum: MAX_STORED_ROW_PX,
      }, declarations, sharedRowSizes, keptHeights, context.unseen);
      return { tree, memory: keepAbsentPlacements(matched.memory, known, tree, tabs), sizing };
    }
  }
}

type DeclaredSlot = { node: Group; share: number };

function planArrivals(tree: DockNode, incoming: ReadonlySet<string>, memory: PlacementMemory, shared: ReadonlySet<string>,
  panelSplits: Readonly<Record<string, WorkspacePanelSplit>>, below: readonly string[]) {
  const anchors = new Map(dockGroups(tree).flatMap(group => group.panels.map(id => [id, group] as const)));
  const splits = new Map<Group, DeclaredSlot[]>();
  const bottom: DeclaredSlot[] = [];
  const belowIds = new Set(below);
  for (const id of incoming) {
    if (isPlacementReturn(memory, id) || shared.has(id)) continue;
    const split = panelSplits[id];
    if (split && 'before' in split && validShare(split.share)) {
      const anchor = anchors.get(split.before);
      if (anchor) {
        const node = singleton(id);
        const slots = splits.get(anchor) ?? [];
        slots.push({ node, share: split.share });
        splits.set(anchor, slots);
        anchors.set(id, node);
        continue;
      }
    }
    if (belowIds.has(id)) {
      const share = split && 'below' in split && validShare(split.below) ? split.below : 50;
      const node = singleton(id);
      bottom.push({ node, share });
      anchors.set(id, node);
    }
  }
  return { splits, bottom };
}

/** Split slot weights are local to their anchor. Below slots consume the sequential column budget. */
function emitDeclarations(tree: DockNode, splits: ReadonlyMap<Group, readonly DeclaredSlot[]>, bottom: readonly DeclaredSlot[]): DockNode {
  if (!splits.size && !bottom.length) return tree;
  const slots = (group: Group, weight: number): { node: DockNode; weight: number }[] => {
    const before = splits.get(group) ?? [];
    const entries = before.flatMap(({ node, share }) => {
      const added = weight * share / 100;
      weight -= added;
      return slots(node, added);
    });
    return [...entries, { node: group, weight }];
  };
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') {
      if (!splits.has(node)) return node;
      const entries = slots(node, 100);
      return dockBranch('row', entries.map(entry => entry.weight), entries.map(entry => entry.node));
    }
    const entries = node.children.flatMap((child, index) => {
      const weight = node.sizes[index]!;
      if (node.dir === 'row' && child.type === 'group') return slots(child, weight);
      return [{ node: walk(child), weight }];
    });
    return dockBranch(node.dir, entries.map(entry => entry.weight), entries.map(entry => entry.node));
  };
  const base = walk(tree);
  if (!bottom.length) return base;
  const column = base.type === 'branch' && base.dir === 'column' ? base : undefined;
  const entries = (column?.children ?? [base]).map((node, index) => ({ node, share: column?.sizes[index] ?? 100 }));
  entries.push(...bottom.map(({ node, share }) => ({ node: walk(node), share })));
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

function appendPrimaryTabs(tree: DockNode, primaryId: string, tabs: ReadonlySet<string>): DockNode {
  if (!tabs.size) return tree;
  const visit = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(visit) };
    return node.panels.includes(primaryId) ? { ...node, panels: [...node.panels, ...tabs] } : node;
  };
  return visit(tree);
}
