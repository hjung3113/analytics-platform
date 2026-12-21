import { flattenOf, insert, removePanels, type Share } from '../../dock/engine/edit';
import { CAP, FULL, rebase, sumWeights } from '../../dock/engine/shares';
import { isColumn, locate, locatePanel, panelOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { captureAway, captureDepartures, comparePlacementTargets, departureLimit, matchesPlacement, placementTarget, reseatAway, restorePlacement } from './placement';
import { normalizeTree } from '../../dock/engine/normalize';
import { allocateStackRows, applyRowMinimums, carryRows, layoutRows, NEW_ROW_HEIGHT, sharedDeclaration, unsizeSharedRows } from './rows';
import type { Ctx, PanelIntent, PlacementMemory, RowHeightOrigin, SharedRow, WorkspaceSpec, WorkspaceState } from './types';

export const singleGroup = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
const half: Share = { ofTarget: FULL / 2 };

export function layoutPanelOrder(layout: Layout): string[] {
  return layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
}

export function intentOf(state: WorkspaceState, id: string): PanelIntent | undefined {
  return state.panels && Object.hasOwn(state.panels, id) ? state.panels[id] : undefined;
}

function absentLayout(previous: Layout, primary: string): Layout {
  const node = singleGroup(primary);
  return previous.mode === 'fit' ? { mode: 'fit', root: node } : { mode: 'stack', rows: [{ node }] };
}

export function credit(state: WorkspaceState, spec: WorkspaceSpec, departed: FreeNode, parent: FreeBranch, gone: ReadonlySet<string>): number | undefined {
  if (state.layout.mode === 'stack' && parent.dir === 'column') return undefined;
  const ids = panelOrder(departed);
  const id = ids.filter((panelId) => state.memory?.marked?.includes(panelId)).at(-1) ?? ids.at(-1);
  if (id === undefined) return undefined;
  const split = spec.panelSplits?.[id];
  const index = parent.children.indexOf(departed);
  const marked = state.memory?.marked?.includes(id);
  const declared = parent.dir === 'row' && split && 'before' in split ? [split.before] : [];
  const receivers = state.memory?.receivers;
  const explicit = receivers && Object.hasOwn(receivers, id) ? receivers[id] : undefined;
  if (!marked && !(explicit ?? declared).length) return undefined;
  const living = parent.children.map((node) => panelOrder(node).some((panelId) => !gone.has(panelId)));
  const target = parent.children.findIndex((node, at) => living[at] && (explicit ?? declared).some((anchor) => locate(node, anchor)));
  if (target >= 0) return target;
  if (!marked) return undefined;
  for (let distance = 1; distance < living.length; distance++) {
    if (living[index + distance]) return index + distance;
    if (living[index - distance]) return index - distance;
  }
  return undefined;
}

function rowShare(id: string, spec: WorkspaceSpec): Share {
  const split = spec.panelSplits?.[id];
  return split && 'below' in split ? { ofBranch: split.below } : { ofBranch: FULL / 2 };
}

function sharedNode(ids: string[], widths: Record<string, number> | undefined): StackRow['node'] {
  const [first] = ids;
  if (ids.length === 1 && first !== undefined) return singleGroup(first);
  const weights = ids.map((id) => widths?.[id] ?? Math.floor(FULL / ids.length));
  return {
    type: 'branch', dir: 'row',
    sizes: sumWeights(weights) > CAP ? rebase(weights) : weights,
    children: ids.map(singleGroup),
  };
}

function indexAfter(rows: ReturnType<typeof layoutRows>, ids: ReadonlySet<string>, spec: WorkspaceSpec): number {
  const lastPredecessor = rows.reduce((last, { node }, index) =>
    panelOrder(node).some((id) => ids.has(id) || spec.below?.includes(id)) ? index : last, -1);
  return lastPredecessor < 0 ? rows.length : lastPredecessor + 1;
}

function applySharedArrival(
  layout: Layout,
  declaration: SharedRow,
  arrivals: string[],
  state: WorkspaceState,
  spec: WorkspaceSpec,
  order: readonly SharedRow[],
  protectedIds: ReadonlySet<string>,
): { layout: Layout; reserved: boolean } {
  const rows = layoutRows(layout);
  const matching = rows.findIndex(({ node }) => sharedDeclaration(node, [declaration])?.id === declaration.id
    && !panelOrder(node).some((id) => protectedIds.has(id) || state.memory?.marked?.includes(id)));
  const old = rows[matching];
  const existing = old ? panelOrder(old.node) : [];
  const use = new Set([...existing, ...arrivals]);
  const { panels: memberIds } = declaration;
  const ids = memberIds.filter((id) => use.has(id));
  const memory = state.sharedRows?.[declaration.id];
  const reserved = rows.some(({ node }) => {
    const panels = panelOrder(node);
    return panels.some(id => protectedIds.has(id)) && panels.some(id => memberIds.includes(id));
  });
  const node = sharedNode(ids, memory?.widths);
  const without = old ? removePanels(layout, new Set(existing)).layout : layout;
  // The saved layout can hold nothing but this row's members, and the arriving primary must still be placed.
  if (!without) return { layout: layout.mode === 'fit' ? { mode: 'fit', root: node }
    : { mode: 'stack', rows: [{ node, ...(old?.px !== undefined && { px: old.px }) }] }, reserved };
  const index = order.indexOf(declaration);
  const predecessorIds = new Set(order.slice(0, index).flatMap(({ panels }) => [...panels]));
  const beforeOrdinary = spec.below?.length || index > 0;
  const at = beforeOrdinary
    ? indexAfter(layoutRows(without), predecessorIds, spec)
    : matching >= 0 ? matching : layoutRows(without).length;
  const px = reserved ? NEW_ROW_HEIGHT : old?.px;
  return { layout: insert(without, node, { rowAt: at, px }, memory?.share ? { exact: memory.share } : half).layout, reserved };
}

function gcd(left: bigint, right: bigint): bigint {
  while (right !== 0n) [left, right] = [right, left % right];
  return left;
}

function fitSharedRows(layout: Layout, declarations: readonly SharedRow[], state: WorkspaceState): Layout {
  if (layout.mode !== 'fit' || !isColumn(layout.root)) return layout;
  const { root } = layout;
  const ordered = declarations.flatMap(declaration => root.children.flatMap((node, index) =>
    sharedDeclaration(node, [declaration]) ? [{ node, index, declaration }] : []));
  if (!ordered.length) return layout;
  const claimed = new Set(ordered.map(({ index }) => index));
  const base = [];
  for (const [index, node] of root.children.entries()) {
    if (claimed.has(index)) continue;
    const weight = root.sizes[index];
    if (weight === undefined) return layout;
    base.push({ node, weight });
  }
  if (!base.length) return layout;

  const fractions = ordered.map(({ node, declaration }) => ({
    node, share: state.sharedRows?.[declaration.id]?.share ?? { w: 1, of: root.children.length },
  }));
  const denominator = fractions.reduce((total, { share: { of } }) => total / gcd(total, BigInt(of)) * BigInt(of), 1n);
  const declared = fractions.map(({ node, share: { w, of } }) => ({ node, weight: BigInt(w) * (denominator / BigInt(of)) }));
  const reserved = declared.reduce((total, { weight }) => total + weight, 0n);
  if (reserved >= denominator) return layout;
  const baseTotal = BigInt(sumWeights(base.map(({ weight }) => weight)));
  const entries = base.map(({ node, weight }) => ({ node, weight: BigInt(weight) * (denominator - reserved) }));
  const managed = declared.map(({ node, weight }) => ({ node, weight: weight * baseTotal }));
  const at = Math.min(...claimed);
  const combined = [...entries.slice(0, at), ...managed, ...entries.slice(at)];
  const common = combined.reduce((factor, { weight }) => gcd(factor, weight), 0n);
  const total = denominator * baseTotal;
  let prefix = 0n;
  let previous = 0n;
  const sizes = combined.map(({ weight }) => {
    if (total / common <= BigInt(CAP)) return Number(weight / common);
    prefix += weight;
    const boundary = (2n * BigInt(FULL - combined.length) * prefix + total) / (2n * total);
    const size = Number(boundary - previous) + 1;
    previous = boundary;
    return size;
  });
  return { mode: 'fit', root: { ...root, sizes, children: combined.map(({ node }) => node) } };
}

function removeDeparted(state: WorkspaceState, spec: WorkspaceSpec, known: ReadonlySet<string>) {
  const before = layoutPanelOrder(state.layout);
  const departed = before.filter((id) => !known.has(id) || (id !== spec.primaryId && (intentOf(state, id)?.place.at ?? 'free') !== 'free'));
  if (!departed.length) return { layout: state.layout, slots: [], before, awayDeparted: [] as string[], gone: new Set<string>() };
  const gone = new Set(departed);
  const awayDeparted = departed.filter((id) => !known.has(id) && (spec.awayIds?.has(id) ?? false));
  const otherDeparted = departed.filter((id) => !awayDeparted.includes(id));
  if (!otherDeparted.length) return { layout: state.layout, slots: [], before, awayDeparted, gone };
  return {
    ...removePanels(state.layout, new Set(otherDeparted), (node, parent) => credit(state, spec, node, parent, gone), { activeFallback: 'first' }),
    before,
    awayDeparted,
    gone,
  };
}

// Live staging and stored restoration both reconcile through this boundary.
function canonicalPlacementMemory(memory: PlacementMemory | undefined): PlacementMemory | undefined {
  if (!memory) return undefined;
  const { marked, departures, receivers, away } = memory;
  const entries = Object.entries(receivers ?? {});
  const kept = entries.filter(([, ids]) => ids.length > 0);
  const canonical: PlacementMemory = {
    ...(marked?.length ? { marked } : {}),
    ...(departures?.length ? { departures } : {}),
    ...(away?.length ? { away } : {}),
    ...(kept.length ? { receivers: kept.length === entries.length ? receivers : Object.fromEntries(kept) } : {}),
  };
  const keys = Object.keys(canonical) as (keyof PlacementMemory)[];
  if (!keys.length) return undefined;
  return keys.length === Object.keys(memory).length && keys.every(key => canonical[key] === memory[key])
    ? memory : canonical;
}

/** Resolve the current panel set before applying final constraints. */
export function reconcileStage(
  state: WorkspaceState, ctx: Ctx, known = new Set(ctx.spec.panelIds), origin: RowHeightOrigin = 'live',
): WorkspaceState {
  const { spec } = ctx;
  const creditFn = (node: FreeNode, parent: FreeBranch, gone: ReadonlySet<string>) => credit(state, spec, node, parent, gone);
  const removal = removeDeparted(state, spec, known);
  let layout = removal.layout ?? absentLayout(state.layout, spec.primaryId);
  const marked = state.memory?.marked;
  const oldRecords = state.memory?.departures;
  const oldAway = state.memory?.away;
  let departures = removal.slots.length
    ? captureDepartures(removal, oldRecords ?? [], marked ?? [], state.layout)
    : oldRecords;
  let away = oldAway;
  if (removal.awayDeparted.length) {
    const capturedAway = captureAway(layout, oldAway ?? [], new Set(removal.awayDeparted), removal.gone, creditFn);
    layout = capturedAway.layout ?? absentLayout(state.layout, spec.primaryId);
    away = capturedAway.away.length ? capturedAway.away : undefined;
  }
  const present = new Set(layout === state.layout ? removal.before : layoutPanelOrder(layout));
  const arrivals = spec.panelIds.filter((id) => !present.has(id) && (id === spec.primaryId || (intentOf(state, id)?.place.at ?? 'free') === 'free'));
  const restored = new Set<string>();
  const fallback = new Set<string>();
  // Restore `memory.away` panels first by exact unwinding (D4).
  if (away?.length && arrivals.length) {
    const awayReturning = new Set(arrivals.filter((id) => away?.some((record) => record.panelId === id)));
    if (awayReturning.size) {
      const reseated = reseatAway(layout, away, { returning: awayReturning, creditFn });
      layout = reseated.layout;
      away = reseated.away.length ? reseated.away : undefined;
      for (const id of reseated.restored) restored.add(id);
      for (const id of reseated.failed) fallback.add(id);
    }
  }
  // Resolve the historical plan before any restored panel changes a witness.
  const remainingArrivals = arrivals.filter((id) => !restored.has(id) && !fallback.has(id));
  const planned = departures?.length && remainingArrivals.length ? remainingArrivals.flatMap((id) => {
    const record = departures?.find(({ panelId }) => panelId === id);
    if (!record) return [];
    // O-8 keeps the B2 slot for declared returns. The current return path uses the fallback tab.
    const flattened = flattenOf(record.slot);
    const target = flattened && spec.features?.returnTo !== 'slot' ? undefined : placementTarget(layout, record);
    if (target) return [{ record, target }];
    fallback.add(id);
    return [];
  }).sort((left, right) => comparePlacementTargets(left.target, right.target)) : [];
  // A nested return can change the number of physical tracks without changing
  // the original recipient band's share. Repay on that original structure.
  const deferFlatten = layout.mode === 'fit' && planned.length > 1;
  for (const { record, target } of planned) {
    const applied = restorePlacement(layout, record, target, { deferFlatten });
    if (applied) {
      layout = applied.layout;
      restored.add(record.panelId);
    } else {
      fallback.add(record.panelId);
    }
  }
  if (deferFlatten && restored.size && layout.mode === 'fit') {
    const root = normalizeTree(layout.root);
    if (root) layout = { ...layout, root };
  }
  if (marked?.length) for (const id of arrivals) {
    if (marked.includes(id) && !restored.has(id)) fallback.add(id);
  }
  const awaiting = new Set(arrivals.filter((id) => !restored.has(id)));
  // A primary that declares a shared row arrives with that row, not as a tab of the first group.
  const primaryJoinsRow = awaiting.has(spec.primaryId) && !fallback.has(spec.primaryId)
    && !!spec.sharedRows?.some(row => row.panels.includes(spec.primaryId));
  if (!primaryJoinsRow && !locatePanel(layout, spec.primaryId)) {
    const [first] = layoutPanelOrder(layout);
    layout = first === undefined ? absentLayout(layout, spec.primaryId)
      : insert(layout, singleGroup(spec.primaryId), { panelId: first, position: 'center' }, half, { tabIndex: 0 }).layout;
    awaiting.delete(spec.primaryId);
  }

  for (const id of spec.below ?? []) {
    if (!awaiting.has(id) || fallback.has(id)) continue;
    layout = insert(layout, singleGroup(id), { rowAt: layoutRows(layout).length }, rowShare(id, spec)).layout;
    awaiting.delete(id);
  }
  let fittedSharedArrival = false;
  const arrivedShared = new Set<string>();
  const sharedRows = spec.sharedRows ?? [];
  for (const declaration of sharedRows) {
    const { panels: memberIds } = declaration;
    const newMembers = memberIds.filter((id) => awaiting.has(id) && !fallback.has(id));
    if (!newMembers.length) continue;
    const { layout: placed, reserved } = applySharedArrival(layout, declaration, newMembers, state, spec, sharedRows, restored);
    if (!reserved) for (const id of newMembers) arrivedShared.add(id);
    fittedSharedArrival ||= placed !== layout && placed.mode === 'fit';
    layout = placed;
    for (const id of newMembers) awaiting.delete(id);
  }

  if (fittedSharedArrival && sharedRows.length > 1) {
    const declarations = sharedRows.filter(({ panels }) => !panels.some(id => restored.has(id) || marked?.includes(id)));
    layout = fitSharedRows(layout, declarations, state);
  }
  // Settle row lineage before the split pass. Ordinary tabs can preserve a row's membership,
  // but cannot be split anchors in the same transition (C4).
  const splitAnchors = new Set(layoutPanelOrder(layout));
  const splits: [string, { before: string; share: number }][] = [];
  const ordinary: string[] = [];
  for (const id of awaiting) {
    const split = spec.panelSplits?.[id];
    if (split && 'before' in split && split.share > 0 && split.share < FULL
      && !fallback.has(id) && splitAnchors.has(split.before)) {
      splits.push([id, split]);
      splitAnchors.add(id);
    } else {
      ordinary.push(id);
    }
  }
  for (const id of ordinary) {
    const current = locatePanel(layout, spec.primaryId);
    if (!current) break;
    layout = insert(layout, singleGroup(id), { panelId: spec.primaryId, position: 'center' }, half, { tabIndex: current.group.panels.length }).layout;
  }
  layout = carryRows(state.layout, layout, spec);
  let departed = false;
  if (!ordinary.length && layout.mode === 'stack' && state.layout.mode === 'stack') {
    const current = new Set([...layoutPanelOrder(layout), ...awaiting]);
    departed = removal.before.some((id) => !current.has(id));
  }
  if (departed || arrivedShared.size) {
    layout = unsizeSharedRows(layout, state, spec, ({ node }) => departed || panelOrder(node).some(id => arrivedShared.has(id)));
  }
  const sized = allocateStackRows({ ...state, layout }, ctx, { origin });
  layout = sized.layout;
  for (const [id, split] of splits) {
    layout = insert(layout, singleGroup(id), { panelId: split.before, position: 'left' }, { ofTarget: split.share }).layout;
  }
  if (departures?.length && (removal.layout !== state.layout || arrivals.length)) {
    // A newly declared shared row can fill the step while a saved standalone row is away.
    const withoutNewSharedRows = arrivedShared.size && layout.mode === 'stack' ? { ...layout,
      rows: layout.rows.filter(({ node }) => !panelOrder(node).every(id => arrivedShared.has(id))),
    } : layout;
    // A return in this transition frees a slot before the oldest still-away entry can be evicted.
    const kept = departures.filter(record => !present.has(record.panelId) && !arrivals.includes(record.panelId)
      && (matchesPlacement(layout, record) || (spec.awayIds?.has(record.panelId) && record.slot.rowsAfter && withoutNewSharedRows !== layout
        && matchesPlacement(withoutNewSharedRows, record))));
    if (kept.length > departureLimit) {
      const historical = kept.filter(({ slot }) => !flattenOf(slot)).slice(-departureLimit);
      const remaining = departureLimit - historical.length;
      const flattened = remaining ? kept.filter(({ slot }) => flattenOf(slot)).slice(-remaining) : [];
      departures = kept.filter(record => historical.includes(record) || flattened.includes(record));
    } else if (kept.length !== departures.length) {
      departures = kept;
    }
  }
  const oldMemory = state.memory;
  const keptMarks = fallback.size && marked ? marked.filter(id => !fallback.has(id)) : marked;
  const oldReceivers = oldMemory?.receivers;
  let receivers = oldReceivers;
  if (oldReceivers && fallback.size) {
    const entries = Object.entries(oldReceivers);
    const kept = entries.filter(([id]) => !fallback.has(id));
    if (kept.length !== entries.length) receivers = kept.length ? Object.fromEntries(kept) : undefined;
  }
  const memory = canonicalPlacementMemory(
    departures === oldRecords && away === oldAway && keptMarks === marked && receivers === oldReceivers
      ? oldMemory : { marked: keptMarks, departures, away, receivers },
  );

  const final = applyRowMinimums({ ...sized, layout }, spec);
  if (final.layout === state.layout && final.preferredSeen === state.preferredSeen && memory === oldMemory) {
    return state;
  }
  const { memory: _previous, ...base } = final;
  return { ...base, ...(memory ? { memory } : {}) };
}
