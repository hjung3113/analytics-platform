import { panelOrder } from '../dock/commands';
import { normalizeDockTree, type DockNode } from '../dock/schema';
import { sharedRowOf, type SharedRow, type SharedRowSize } from './workspaceSharedRows';
import {
  clampRow, enterRows, matchRowHeights, NEW_ROW_HEIGHT, reconcileRows, topLevelRows, validPreferred, type PreferredHeight, type RowMinimum,
} from './workspaceRows';

type Declarations = { below?: readonly string[]; sharedRows?: readonly SharedRow[] };
type RowHistory = { tree: DockNode; rows?: readonly number[]; automatic: boolean; declarations: Declarations };
type Viewport = { maximum: number; baseline: number; oneRow: number; gap: number };

type Companion = { kind: 'shared' | 'below'; id: string };
type RowProjection = { tree: DockNode; nodes: readonly DockNode[]; companion?: Companion };

// The event describes the sizing inputs common to the finalized rows.
type SizingEvent =
  | { kind: 'fit' }
  | {
    kind: 'stage'; before: RowHistory; match: boolean; tracked: boolean; live: boolean; liveRows?: readonly number[]; maximum: number; storedMaximum: number;
    /** The final rows without this transition's split arrivals. They name each row's shared row; the final rows give everything else. */
    settled: readonly DockNode[];
  }
  | { kind: 'edit'; before: RowHistory; viewport: Viewport; rows?: readonly number[]; created?: string }
  | { kind: 'measure' | 'enter'; viewport: Viewport; rows?: readonly number[]; automatic: boolean; baseline?: RowProjection }
  | { kind: 'clamp' | 'sash'; heights: readonly number[]; maximum: number };

export type RowSizingRequest = {
  node: DockNode;
  projection: RowProjection;
  event: SizingEvent;
  kept: readonly (readonly [string, number])[];
  shared?: { id: string; height?: number };
  raise: boolean;
};

type RowConstraint = { minimum: number; preferred?: number; baseline?: { minimum: number; preferred?: number } };
export type RowAllocation = {
  rows?: number[];
  automatic?: boolean;
  pendingRowHeights?: Record<string, number>;
  sharedHeights?: ReadonlyMap<string, number>;
};

/** Compare shape and group membership, ignoring ratios, active tabs and tab order. */
export function sameArrangement(a: DockNode, b: DockNode): boolean {
  if (a.type === 'group' || b.type === 'group') return a.type === 'group' && b.type === 'group' && a.panels.length === b.panels.length && a.panels.every(id => b.panels.includes(id));
  return a.dir === b.dir && a.children.length === b.children.length && a.children.every((child, index) => sameArrangement(child, b.children[index]!));
}

function companionOf(
  nodes: readonly DockNode[], { sharedRows = [], below = [] }: Declarations, sizes: readonly SharedRowSize[] = [], settled = nodes,
): Companion | undefined {
  if (nodes.length !== 2) return;
  const row = nodes[1]!;
  const shared = sharedRowOf(settled[1]!, sharedRows);
  if (shared && !sizes.some(size => size.id === shared.id && size.height !== undefined)) return { kind: 'shared', id: shared.id };
  if (row.type === 'group' && row.panels.length === 1 && below.includes(row.active)) return { kind: 'below', id: row.active };
}

function projectRows(tree: DockNode, declarations: Declarations, sizes: readonly SharedRowSize[], settled?: readonly DockNode[]): RowProjection {
  const nodes = topLevelRows(tree);
  return { tree, nodes, companion: companionOf(nodes, declarations, sizes, settled) };
}

export function rowSizingRequests(
  tree: DockNode, event: SizingEvent, declarations: Declarations = {}, sizes: readonly SharedRowSize[] = [],
  kept: ReadonlyMap<string, number> = new Map(), unseen?: ReadonlySet<string>,
): RowSizingRequest[] {
  const settled = event.kind === 'stage' ? event.settled : undefined;
  const projection = projectRows(tree, declarations, sizes, settled);
  if (event.kind === 'fit') return projection.nodes.map(node => ({ node, projection, event, kept: [], raise: false }));
  const facts = projection.nodes.map((node, index) => {
    const ids = panelOrder(node);
    const saved = ids.flatMap(id => {
      const height = kept.get(id);
      return height === undefined ? [] : [[id, height] as const];
    });
    const declared = sharedRowOf(settled?.[index] ?? node, declarations.sharedRows ?? []);
    const height = sizes.find(size => size.id === declared?.id)?.height;
    return { node, projection, kept: saved, shared: declared && { id: declared.id, height }, raise: ids.some(id => unseen?.has(id)) };
  });
  if (event.kind === 'measure' && facts.some(row => row.kept.length)) {
    // Away-stage baseline excludes entire restored rows. Its row order maps onto the unkept final rows.
    const ids = facts.flatMap(row => row.kept.length ? [] : panelOrder(row.node));
    if (ids.length) event = { ...event, baseline: projectRows(normalizeDockTree(tree, ids), declarations, sizes) };
  }
  return facts.map(row => ({ ...row, event }));
}

/** Evaluate caller policies once for each finalized or projected baseline node. */
export function rowConstraintsOf(
  requests: readonly RowSizingRequest[], minimum: RowMinimum, preferred?: PreferredHeight,
): readonly RowConstraint[] {
  const evaluated = new Map<DockNode, RowConstraint>();
  const evaluate = (node: DockNode) => {
    const previous = evaluated.get(node);
    if (previous) return previous;
    const constraint = { minimum: minimum(node), preferred: preferred?.(node) };
    evaluated.set(node, constraint);
    return constraint;
  };
  const event = requests[0]?.event;
  const baseline = event?.kind === 'measure' ? event.baseline : undefined;
  let index = 0;
  return requests.map(({ node, kept }) => {
    const base = kept.length ? undefined : baseline?.nodes[index++];
    return { ...evaluate(node), baseline: base && evaluate(base) };
  });
}

function followsAutomatic(before: RowHistory, next: RowProjection, { unchanged }: { unchanged: boolean }): boolean {
  if (!before.automatic) return false;
  if (unchanged && sameArrangement(before.tree, next.tree)) return true;
  const old = topLevelRows(before.tree);
  if (!sameArrangement(old[0]!, next.nodes[0]!)) return false;
  if (old.length === 1) return next.companion !== undefined;
  if (old.length !== 2) return false;
  if (next.nodes.length === 1) return true;
  const companion = companionOf(old, before.declarations);
  if (companion !== undefined) return companion.id === next.companion?.id && companion.kind === next.companion.kind && (unchanged || companion.kind === 'shared');
  // A caller with only current shared declarations can still identify surviving members.
  const candidate = next.companion;
  return candidate?.kind === 'shared' && panelOrder(old[1]!).some(id => panelOrder(next.nodes[1]!).includes(id));
}

function raisedHeight(px: number, { minimum, preferred }: RowConstraint, maximum: number): number {
  return validPreferred(preferred) && px < preferred ? Math.max(px, clampRow(preferred, minimum, maximum)) : px;
}

function allocateStage(
  requests: readonly RowSizingRequest[], constraints: readonly RowConstraint[], event: Extract<SizingEvent, { kind: 'stage' }>,
): RowAllocation {
  const { before, match, tracked, liveRows, maximum, storedMaximum } = event;
  const projection = requests[0]!.projection;
  const old = topLevelRows(before.tree);
  const automatic = event.live && followsAutomatic(before, projection, { unchanged: true });
  const belowRemoved = event.live && !automatic && liveRows?.length === 2 && old.length === 2 && projection.nodes.length === 1
    && companionOf(old, { below: before.declarations.below }) !== undefined && sameArrangement(old[0]!, projection.nodes[0]!);
  const positional = !match || old.length !== before.rows?.length;
  const lineage = !positional ? matchRowHeights(before.tree, before.rows!, projection.nodes) : undefined;
  if (!belowRemoved && !lineage && before.rows?.length !== requests.length) {
    const pending = requests.flatMap(({ kept, raise }, index) => {
      const { preferred } = constraints[index]!;
      return kept.map(([id, px]) => [id, raise && validPreferred(preferred) && px < preferred ? Math.round(Math.min(preferred, storedMaximum)) : px] as const);
    });
    return { automatic, pendingRowHeights: pending.length ? Object.fromEntries(pending) : undefined };
  }

  const previousIds = new Set(panelOrder(before.tree));
  const sharedHeights = new Map<string, number>();
  const cap = Math.min(maximum, storedMaximum);
  const rows = requests.map(({ node, kept, shared, raise }, index) => {
    const constraint = constraints[index]!;
    const { minimum, preferred } = constraint;
    let px: number;
    if (belowRemoved) px = liveRows[0]!;
    else if (!lineage) px = Math.max(minimum, before.rows![index]!);
    else {
      const survives = panelOrder(node).some(id => previousIds.has(id));
      const restored = !survives ? kept[0]?.[1] : undefined;
      const matched = lineage[index];
      const fresh = clampRow(preferred ?? NEW_ROW_HEIGHT, minimum, cap);
      if (restored !== undefined) px = clampRow(restored, minimum, cap);
      // A tracked repair retains the legacy fallback for a survivor that lost the lineage tie-break.
      else if (tracked && survives) px = Math.max(minimum, matched ?? fresh);
      else px = Math.max(minimum, shared?.height ?? matched ?? fresh);
    }
    const height = raise ? raisedHeight(px, constraint, cap) : px;
    if (height !== px && shared?.height !== undefined) sharedHeights.set(shared.id, height);
    return height;
  });
  return { rows, automatic, sharedHeights };
}

function enterHeights(projection: RowProjection, constraints: readonly RowConstraint[], viewport: Viewport): number[] {
  const byNode = new Map(projection.nodes.map((node, index) => [node, constraints[index]!]));
  return enterRows(projection.tree, viewport.baseline, node => byNode.get(node)!.minimum, viewport.maximum, {
    oneRow: viewport.oneRow, preferred: node => byNode.get(node)!.preferred,
  });
}

/** Choose viewport fill or baseline px, with remembered shared heights on the baseline path. */
function measureHeights(
  projection: RowProjection, constraints: readonly RowConstraint[], viewport: Viewport,
  shared: readonly (number | undefined)[], { automatic, rows, allowFill }: { automatic: boolean; rows?: readonly number[]; allowFill: boolean },
): RowAllocation {
  const first = constraints[0]!;
  const pair = projection.nodes.length === 2;
  const fill = allowFill && (automatic || (first.preferred === undefined && (projection.nodes.length === 1 || (!rows && projection.companion))));
  if (!fill || first.preferred !== undefined) {
    if (fill && rows?.length === projection.nodes.length) return { rows: [...rows] };
    const heights = enterHeights(projection, constraints, viewport);
    return { rows: heights.map((px, index) => Math.max(constraints[index]!.minimum, (!fill ? shared[index] : undefined) ?? px)) };
  }
  const available = clampRow(viewport.oneRow, first.minimum, viewport.maximum);
  if (!pair) return { rows: [available], automatic: true };
  const last = constraints[1]!;
  const split = available - viewport.gap;
  const top = Math.ceil(split / 2);
  const bottom = split - top;
  const heights = top >= first.minimum && bottom >= last.minimum
    ? [top, bottom]
    : [available, clampRow(last.preferred ?? NEW_ROW_HEIGHT, last.minimum, viewport.maximum)];
  return { rows: heights, automatic: true };
}

function allocateMeasurement(requests: readonly RowSizingRequest[], constraints: readonly RowConstraint[],
  event: Extract<SizingEvent, { kind: 'measure' | 'enter' }>,
): RowAllocation {
  const { projection } = requests[0]!;
  const { viewport, baseline } = event;
  const shared = requests.map(row => row.shared?.height);
  if (event.kind === 'enter' || !requests.some(row => row.kept.length)) {
    return measureHeights(projection, constraints, viewport, shared, { ...event, allowFill: event.kind === 'measure' });
  }
  const baselineHeights = baseline && measureHeights(baseline, constraints.flatMap(row => row.baseline ? [row.baseline] : []),
    viewport, requests.flatMap((row, index) => row.kept.length ? [] : [shared[index]]), { automatic: false, allowFill: true }).rows;
  let baseIndex = 0;
  return { rows: requests.map(({ kept }, index) => {
    const { minimum, preferred } = constraints[index]!;
    if (kept.length) return clampRow(kept[0]![1], minimum, viewport.maximum);
    const base = baselineHeights?.[baseIndex++];
    return Math.max(minimum, shared[index] ?? base ?? clampRow(preferred ?? NEW_ROW_HEIGHT, minimum, viewport.maximum));
  }) };
}

/** Allocate each row's final px. Only the caller commits the height projection to the dock tree. */
export function allocateRows(requests: readonly RowSizingRequest[], constraints: readonly RowConstraint[]): RowAllocation {
  const first = requests[0];
  if (!first) return {};
  const { event, projection } = first;
  switch (event.kind) {
    case 'fit': return {};
    case 'stage': return allocateStage(requests, constraints, event);
    case 'measure':
    case 'enter': return allocateMeasurement(requests, constraints, event);
    case 'edit': {
      const { before, viewport, created } = event;
      const shared = requests.map(row => row.shared?.height);
      if (followsAutomatic(before, projection, { unchanged: false })) {
        return measureHeights(projection, constraints, viewport, shared, { automatic: true, rows: event.rows, allowFill: true });
      }
      if (before.rows?.length !== topLevelRows(before.tree).length) {
        const pending = requests.flatMap(row => row.kept);
        return { pendingRowHeights: pending.length ? Object.fromEntries(pending) : undefined };
      }
      if (sameArrangement(before.tree, projection.tree)) {
        const byNode = new Map(projection.nodes.map((node, index) => [node, constraints[index]!]));
        return { rows: reconcileRows(before.tree, before.rows, projection.tree, node => byNode.get(node)!.minimum, viewport.maximum,
          created, node => byNode.get(node)!.preferred) };
      }
      // A structural edit offers its lineage as the baseline for a manually sized shared row.
      const baseline = matchRowHeights(before.tree, before.rows, projection.nodes, created);
      return { rows: baseline.map((px, index) => {
        const { minimum, preferred } = constraints[index]!;
        return Math.max(minimum, shared[index] ?? px ?? clampRow(preferred ?? NEW_ROW_HEIGHT, minimum, viewport.maximum));
      }) };
    }
    case 'clamp':
    case 'sash':
      return { rows: event.heights.map((px, index) => {
        const cap = event.kind === 'sash' ? Math.max(event.maximum, px) : event.maximum;
        return clampRow(px, constraints[index]!.minimum, cap);
      }) };
  }
}
