import { itemAt } from '../../itemAt';
import { activate, flattenOf, insert, removePanels, type Share } from '../../dock/engine/edit';
import { CAP, FULL, rebase, sumWeights } from '../../dock/engine/shares';
import { sizeOf } from '../../dock/engine/rowLimit';
import { isColumn, locate, locatePanel, nodeAt, panelOrder, type FreeBranch, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import { namesOf } from './lending';
import { captureDepartures, comparePlacementTargets, departureLimit, matchesPlacement, placementTarget, restorePlacement } from './placement';
import { normalizeTree } from '../../dock/engine/normalize';
import { presetNeighbour, presetOf, presetRoot, singleGroup } from './preset';
import { allocateStackRows, applyRowMinimums, automaticRows, carryRows, layoutRows, NEW_ROW_HEIGHT, answerRow, presetEnteringWeights, restoreSharedRowHeights, samePanels, sharedDeclaration } from './rows';
import { alreadyShown, carryRaised, carryWhole, heldBy, keepLimits, notLowered, project, wholeOf, withWhole, without } from './wholeLayout';
import type { Ctx, PlacementMemory, RowHeightOrigin, SharedRow, WorkspaceSpec, WorkspaceState } from './types';

const half: Share = { ofTarget: FULL / 2 };

function absentLayout(previous: Layout, primary: string): Layout {
  const node = singleGroup(primary);
  return previous.mode === 'fit' ? { mode: 'fit', root: node } : { mode: 'stack', rows: [{ node }] };
}

function rowShare(id: string, spec: WorkspaceSpec): Share {
  const split = spec.panelSplits?.[id];
  return split && 'below' in split ? { ofBranch: split.below } : { ofBranch: FULL / 2 };
}

function sharedNode(ids: string[], widths: Record<string, number> | undefined, as?: SharedRow['as']): StackRow['node'] {
  const [first] = ids;
  if (ids.length === 1 && first !== undefined) return singleGroup(first);
  if (as === 'tabs' && first !== undefined) return { type: 'group', panels: ids, active: first };
  const weights = ids.map((id) => widths?.[id] ?? Math.floor(FULL / ids.length));
  return {
    type: 'branch', dir: 'row',
    sizes: sumWeights(weights) > CAP ? rebase(weights) : weights,
    children: ids.map(singleGroup),
  };
}

function indexAfter(rows: StackRow[], ids: ReadonlySet<string>, spec: WorkspaceSpec): number {
  const lastPredecessor = rows.reduce((last, { node }, index) =>
    panelOrder(node).some((id) => ids.has(id) || spec.below?.includes(id)) ? index : last, -1);
  return lastPredecessor < 0 ? rows.length : lastPredecessor + 1;
}

function applySharedArrival(
  layout: Layout,
  declaration: SharedRow,
  arrivals: string[],
  state: WorkspaceState,
  ctx: Ctx,
  order: readonly SharedRow[],
  protectedIds: ReadonlySet<string>,
): { layout: Layout; reserved: boolean } {
  const { spec } = ctx;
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
  if (declaration.as === 'tabs' && old && old.node.type === 'group') {
    const existingGroup = old.node;
    const added = memberIds.filter(id => arrivals.includes(id) && !existingGroup.panels.includes(id));
    const last = added.at(-1);
    if (last === undefined) return { layout, reserved };
    const group: StackRow['node'] = { type: 'group', panels: [...existingGroup.panels, ...added], active: last };
    const next: Layout = layout.mode === 'stack'
      ? { mode: 'stack', rows: layout.rows.map((row, at) => at === matching ? { ...row, node: group } : row) }
      : { mode: 'fit', root: isColumn(layout.root) ? { ...layout.root, children: layout.root.children.map((child, at) => at === matching ? group : child) } : group };
    return { layout: next, reserved };
  }
  const node = sharedNode(ids, memory?.widths, declaration.as);
  const without = old ? removePanels(layout, new Set(existing)).layout : layout;
  // The saved layout can hold nothing but this row's members, and the arriving primary must still be placed.
  if (!without) return { layout: layout.mode === 'fit' ? { mode: 'fit', root: node }
    : { mode: 'stack', rows: [{ node, ...sizeOf(old ?? {}) }] }, reserved };
  const index = order.indexOf(declaration);
  const predecessorIds = new Set(order.slice(0, index).flatMap(({ panels }) => [...panels]));
  const beforeOrdinary = spec.below?.length || index > 0;
  const at = beforeOrdinary
    ? indexAfter(layoutRows(without), predecessorIds, spec)
    : matching >= 0 ? matching : layoutRows(without).length;
  const declared = declaredShare(declaration, spec);
  const size = sizeOf((reserved ? answerRow({ node: singleGroup(spec.primaryId) }, NEW_ROW_HEIGHT, ctx) : old) ?? {});
  return { layout: insert(without, node, { rowAt: at, ...size }, memory?.share ? { exact: memory.share } : declared ? { ofBranch: declared.w } : half).layout, reserved };
}

/**
 * Add `arrivals` to the row the user already has some of the declared members in. The row, its order and the ratios between those members stay, so
 * the layout without the arrivals is still the whole one.
 */
function joinSharedRow(layout: Layout, declaration: SharedRow, arrivals: readonly string[], placed: ReadonlySet<string>): Layout | undefined {
  const rows = layoutRows(layout);
  const index = rows.findIndex(({ node }) => sharedDeclaration(node, [declaration]) && panelOrder(node).some(id => placed.has(id)));
  const old = rows[index]?.node;
  if (!old) return undefined;
  if (declaration.as === 'tabs' && old.type === 'group') {
    const added = declaration.panels.filter(id => arrivals.includes(id) && !old.panels.includes(id));
    const last = added.at(-1);
    if (last === undefined) return layout;
    const node: StackRow['node'] = { type: 'group', panels: [...old.panels, ...added], active: last };
    if (layout.mode === 'stack') return { mode: 'stack', rows: layout.rows.map((row, at) => at === index ? { ...row, node } : row) };
    return { mode: 'fit', root: isColumn(layout.root) ? { ...layout.root, children: layout.root.children.map((child, at) => at === index ? node : child) } : node };
  }
  const tracks = old.type === 'branch' ? old.children.map((node, at) => ({ node, weight: itemAt(old.sizes, at) })) : [{ node: old, weight: FULL }];
  const weight = Math.max(1, Math.round(sumWeights(tracks.map(track => track.weight)) / tracks.length));
  for (const id of declaration.panels.filter(panelId => arrivals.includes(panelId))) {
    const earlier = declaration.panels.slice(0, declaration.panels.indexOf(id));
    const at = tracks.reduce((last, { node }, position) => panelOrder(node).some(other => earlier.includes(other)) ? position + 1 : last, 0);
    tracks.splice(at, 0, { node: singleGroup(id), weight });
  }
  const sizes = tracks.map(track => track.weight);
  const node: StackRow['node'] = { type: 'branch', dir: 'row', sizes: sumWeights(sizes) > CAP ? rebase(sizes) : sizes, children: tracks.map(track => track.node) };
  if (layout.mode === 'stack') return { mode: 'stack', rows: layout.rows.map((row, at) => at === index ? { ...row, node } : row) };
  return { mode: 'fit', root: isColumn(layout.root) ? { ...layout.root, children: layout.root.children.map((child, at) => at === index ? node : child) } : node };
}

function gcd(left: bigint, right: bigint): bigint {
  while (right !== 0n) [left, right] = [right, left % right];
  return left;
}

/** The share a member declares with `{ below }`: what a shared row starts with before anybody dragged it. */
function declaredShare({ panels }: SharedRow, spec: WorkspaceSpec) {
  for (const id of panels) { const split = spec.panelSplits?.[id]; if (split && 'below' in split) return { w: split.below, of: FULL }; }
  return undefined;
}

function fitSharedRows(layout: Layout, declarations: readonly SharedRow[], state: WorkspaceState, spec: WorkspaceSpec): Layout {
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
    node, share: state.sharedRows?.[declaration.id]?.share ?? declaredShare(declaration, spec) ?? { w: 1, of: root.children.length },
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

/** The user hid, floated or collapsed this panel. */
function isPutAway(state: WorkspaceState, id: string): boolean {
  return (intentOf(state, id)?.place.at ?? 'free') !== 'free';
}

/** Without steps: the track that takes the space of `departed`: the one it was taken from, or for a panel the user moved the nearest. */
function credit(state: WorkspaceState, spec: WorkspaceSpec, departed: FreeNode, parent: FreeBranch, gone: ReadonlySet<string>): number | undefined {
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

function removeDeparted(state: WorkspaceState, spec: WorkspaceSpec, known: ReadonlySet<string>) {
  const before = layoutPanelOrder(state.layout);
  // With steps, the whole layout keeps the places (`openStep`).
  const departed = spec.awayIds ? [] : before.filter(id => !known.has(id) || (id !== spec.primaryId && isPutAway(state, id)));
  if (!departed.length) return { layout: state.layout, slots: [], before };
  const gone = new Set(departed);
  return {
    ...removePanels(state.layout, gone, (departed, parent) => credit(state, spec, departed, parent, gone), { activeFallback: 'first' }),
    before,
  };
}

/**
 * Put arrivals nobody placed where the preset has them: in their group, or beside the nearest split that has a panel of `from`. Only the space
 * of that neighbour is divided, and `receivers` gives it back when they leave. Members of a shared row the preset keeps apart wait for that row,
 * and a panel that declares another row says nothing about the place of the panels the preset groups it with.
 */
function placeByPreset(from: Layout, ids: ReadonlySet<string>, spec: WorkspaceSpec, preset: FreeNode) {
  const { sharedRows = [], below, primaryId, presetIds = [] } = spec;
  let layout = from;
  const receivers: Record<string, string[]> = {};
  for (const id of panelOrder(preset).filter(panelId => ids.has(panelId))) {
    const found = locate(preset, id);
    if (!found) continue;
    const { group, path } = found;
    // A panel declared as a tab of the preset waits for its group, also when that group arrives with a shared row.
    if (id !== primaryId && presetIds.includes(id) && group.panels.some(other => other !== id
      && (locatePanel(layout, other) || (ids.has(other) && !presetIds.includes(other))))) continue;
    const shared = sharedRows.find(({ panels }) => panels.includes(id));
    const parent = nodeAt(preset, path.slice(0, -1));
    const beside = parent?.type === 'branch' && parent.dir === 'row' ? parent : group;
    if (shared && panelOrder(beside).every(panelId => shared.panels.includes(panelId))) continue;
    const stands = (panelId: string) => panelId !== id && !below?.includes(panelId)
      && sharedRows.every(other => other === shared || !other.panels.includes(panelId)) && locatePanel(layout, panelId) !== undefined;
    const peer = group.panels.find(stands);
    if (peer !== undefined) {
      const tabIndex = (locatePanel(layout, peer)?.group.panels.indexOf(peer) ?? 0) + Number(group.panels.indexOf(peer) < group.panels.indexOf(id));
      layout = insert(layout, singleGroup(id), { panelId: peer, position: 'center' }, half, { tabIndex }).layout;
      if (id === primaryId) layout = activate(layout, id);
      if (receivers[peer]) receivers[id] = receivers[peer];
      continue;
    }
    // A declared split names the neighbour that gives the space.
    if (id !== primaryId && spec.panelSplits?.[id]) continue;
    for (let depth = path.length - 1; depth >= 0; depth--) {
      const split = nodeAt(preset, path.slice(0, depth));
      // A member of a shared row goes above or below others only with its row.
      if (split?.type !== 'branch' || (shared && split.dir === 'column')) continue;
      const index = itemAt(path, depth);
      const anchors = split.children.map((node, at) => at === index ? undefined : panelOrder(node).find(stands));
      const held = [...anchors.keys()].filter(at => anchors[at] !== undefined);
      const before = held.filter(at => at < index).at(-1);
      const at = before ?? held[0];
      const panelId = at === undefined ? undefined : anchors[at];
      if (at === undefined || panelId === undefined) continue;
      const neighbours = locatePanel(layout, panelId)?.group.panels ?? [];
      // The tracks between this one and the next present one arrive after it and take their part of its share.
      const w = sumWeights(split.sizes.slice(index, before === undefined ? index + 1 : held.find(other => other > index)));
      const [start, end] = split.dir === 'row' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
      layout = insert(layout, singleGroup(id), { panelId, position: before === undefined ? start : end },
        { exact: { w, of: w + itemAt(split.sizes, at) } }).layout;
      receivers[id] = receivers[panelId] ?? neighbours.filter(member => !ids.has(member));
      break;
    }
  }
  return { layout, receivers };
}

/**
 * The panels of `held` that neither this step nor another one has, and whose place is given up. One the user placed keeps it until it is deleted
 * (#3451): the menu may add it again. As many are kept as there are departure records without steps, and the ones that just left are the newest.
 */
function forgotten(state: WorkspaceState, spec: WorkspaceSpec, held: ReadonlySet<string>): Set<string> {
  const dropped = new Set([...held].filter(id => !spec.panelIds.includes(id) && !spec.awayIds?.has(id)));
  if (!spec.awayIds || !dropped.size) return dropped;
  const onScreen = new Set(layoutPanelOrder(state.layout));
  const placed = state.memory?.marked?.filter(id => dropped.has(id)) ?? [];
  for (const id of [...placed.filter(id => !onScreen.has(id)), ...placed.filter(id => onScreen.has(id))].slice(-departureLimit)) dropped.delete(id);
  return dropped;
}

/** The layout this step starts from, before any panel arrives, and the whole it is a part of. */
function openStep(state: WorkspaceState, spec: WorkspaceSpec, removed: Layout, isShown: (id: string) => boolean): { layout: Layout; whole: Layout | null } {
  const current = wholeOf(state);
  if (!spec.awayIds && !state.wholeLayout) return { layout: removed, whole: null };
  const held = new Set(layoutPanelOrder(current));
  const dropped = forgotten(state, spec, held);
  const whole = without(current, { ids: dropped, namesOf: (id, parent) => namesOf(state, spec, id, parent) });
  if (!whole) return { layout: absentLayout(removed, spec.primaryId), whole };
  const shown = new Set([...held].filter(isShown));
  const present = layoutPanelOrder(state.layout);
  const same = present.length === shown.size && present.every(id => shown.has(id));
  return { layout: same ? state.layout : project(whole, shown, state, spec) ?? absentLayout(removed, spec.primaryId), whole };
}

// Live staging and stored restoration both reconcile through this boundary.
function canonicalPlacementMemory(memory: PlacementMemory | undefined): PlacementMemory | undefined {
  if (!memory) return undefined;
  const { marked, departures, receivers } = memory;
  const entries = Object.entries(receivers ?? {});
  const kept = entries.filter(([, ids]) => ids.length > 0);
  const canonical: PlacementMemory = {
    ...(marked?.length ? { marked } : {}),
    ...(departures?.length ? { departures } : {}),
    ...(kept.length ? { receivers: kept.length === entries.length ? receivers : Object.fromEntries(kept) } : {}),
  };
  const keys = Object.keys(canonical) as (keyof PlacementMemory)[];
  if (!keys.length) return undefined;
  return keys.length === Object.keys(memory).length && keys.every(key => canonical[key] === memory[key])
    ? memory : canonical;
}

/** `edited`: a command changed the layout, and this stage ends it. */
export type Staging = { origin?: RowHeightOrigin; edited?: boolean };

/** Resolve the current panel set before applying final constraints. */
export function reconcileStage(
  state: WorkspaceState, ctx: Ctx, known = new Set(ctx.spec.panelIds), { origin = 'live', edited = false }: Staging = {},
): WorkspaceState {
  const { spec } = ctx;
  const removal = removeDeparted(state, spec, known);
  const isShown = (id: string) => id === spec.primaryId || (known.has(id) && !isPutAway(state, id));
  const opened = openStep(state, spec, removal.layout ?? absentLayout(state.layout, spec.primaryId), isShown);
  let { layout } = opened;
  const marked = state.memory?.marked;
  const oldRecords = state.memory?.departures;
  let departures = removal.slots.length ? captureDepartures(removal, oldRecords ?? [], marked ?? [], state.layout) : oldRecords;
  const present = new Set(layout === state.layout ? removal.before : layoutPanelOrder(layout));
  const arrivals = spec.panelIds.filter((id) => !present.has(id) && isShown(id));
  const restored = new Set<string>();
  const fallback = new Set<string>();
  // Resolve the historical plan before any restored panel changes a witness.
  const availableSlots = departures;
  const returning = availableSlots?.length && arrivals.length ? arrivals.flatMap((id) => {
    const record = availableSlots.find(({ panelId }) => panelId === id);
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
  const deferFlatten = layout.mode === 'fit' && returning.length > 1;
  for (const { record, target } of returning) {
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
  let presetReceivers: Record<string, string[]> = {};
  if (spec.awayIds) {
    // The main result opens there even when the place it once had is gone. Others with a declared row below go there.
    const unplaced = new Set([...awaiting].filter(id => id === spec.primaryId || (!fallback.has(id) && !spec.below?.includes(id))));
    fallback.delete(spec.primaryId);
    if (unplaced.size) {
      ({ layout, receivers: presetReceivers } = placeByPreset(layout, unplaced, spec, presetRoot(presetOf(spec, state.preset), spec.panelIds, spec.primaryId)));
      for (const id of layoutPanelOrder(layout)) awaiting.delete(id);
    }
  }
  // A primary that declares a shared row arrives with that row, not as a tab of the first group.
  const primaryJoinsRow = awaiting.has(spec.primaryId) && !fallback.has(spec.primaryId)
    && !!spec.sharedRows?.some(row => row.panels.includes(spec.primaryId));
  if (!primaryJoinsRow && !locatePanel(layout, spec.primaryId)) {
    const [first] = layoutPanelOrder(layout);
    if (first === undefined) layout = absentLayout(layout, spec.primaryId);
    else if (spec.awayIds) {
      // With steps it can be here for this step only, so it joins no group of the user.
      presetReceivers[spec.primaryId] = presetReceivers[first] ?? locatePanel(layout, first)?.group.panels ?? [];
      layout = insert(layout, singleGroup(spec.primaryId), { panelId: first, position: 'left' }, half).layout;
    } else layout = insert(layout, singleGroup(spec.primaryId), { panelId: first, position: 'center' }, half, { tabIndex: 0 }).layout;
    awaiting.delete(spec.primaryId);
  }

  for (const id of spec.below ?? []) {
    if (!awaiting.has(id) || fallback.has(id)) continue;
    layout = insert(layout, singleGroup(id), { rowAt: layoutRows(layout).length }, rowShare(id, spec)).layout;
    awaiting.delete(id);
  }
  let fittedSharedArrival = false;
  const reservedShared = new Set<string>();
  const placed = new Set(opened.whole ? layoutPanelOrder(opened.whole) : []);
  const sharedRows = spec.sharedRows ?? [];
  for (const declaration of sharedRows) {
    const { panels: memberIds } = declaration;
    const newMembers = memberIds.filter((id) => awaiting.has(id) && !fallback.has(id));
    if (!newMembers.length) continue;
    const joined = spec.awayIds && joinSharedRow(layout, declaration, newMembers, placed);
    if (joined) {
      layout = joined;
      for (const id of newMembers) awaiting.delete(id);
      continue;
    }
    const { layout: arranged, reserved } = applySharedArrival(layout, declaration, newMembers, state, ctx, sharedRows, restored);
    if (reserved) for (const id of newMembers) reservedShared.add(id);
    fittedSharedArrival ||= arranged !== layout && arranged.mode === 'fit';
    layout = arranged;
    for (const id of newMembers) awaiting.delete(id);
  }

  if (fittedSharedArrival && sharedRows.length > 1) {
    const declarations = sharedRows.filter(({ panels }) => !panels.some(id => restored.has(id) || marked?.includes(id) || placed.has(id)));
    layout = fitSharedRows(layout, declarations, state, spec);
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
  const preset = ordinary.some(id => spec.presetIds?.includes(id))
    ? presetRoot(presetOf(spec, state.preset), spec.panelIds, spec.primaryId) : undefined;
  for (const id of ordinary) {
    const neighbour = preset && spec.presetIds?.includes(id) ? presetNeighbour(layout, preset, id) : undefined;
    const panelId = neighbour ?? spec.primaryId;
    const current = locatePanel(layout, panelId);
    if (!current) break;
    layout = insert(layout, singleGroup(id), { panelId, position: 'center' }, half, { tabIndex: current.group.panels.length }).layout;
    if (presetReceivers[panelId]) presetReceivers[id] = presetReceivers[panelId];
  }
  // With steps, the screen of another step says nothing about the height of a row nobody placed.
  layout = carryRows(spec.awayIds ? opened.layout : state.layout, layout, spec);
  // A raise counts from what the screen drew. The whole layout can hold the same height with a limit of another moment.
  if (spec.awayIds) layout = keepLimits(layout, state.layout, ctx);
  // A height is the answer of the row as it will be, so the split panels are in it first.
  for (const [id, split] of splits) {
    layout = insert(layout, singleGroup(id), { panelId: split.before, position: 'left' }, { ofTarget: split.share }).layout;
  }
  const divided = layout;
  const { layout: arranged, heights } = restoreSharedRowHeights(layout, state, ctx, reservedShared, restored, spec.awayIds ? opened.whole : null, origin);
  layout = arranged;
  const priorWaits = state.layout.mode === 'stack' ? state.layout.rows.filter(({ px }) => px === undefined) : [];
  const shares = !edited && priorWaits.length && !automaticRows({ ...state, layout }, spec) ? presetEnteringWeights({ ...state, layout }, spec) : undefined;
  const waits = ({ node }: StackRow) => shares !== undefined && priorWaits.some(old => samePanels(old.node, node));
  const sized = allocateStackRows({ ...state, layout }, ctx, { origin, waiting: waits, arrivingTabs: new Set(ordinary), restoring: heights });
  layout = sized.layout;
  if (departures?.length && (removal.layout !== state.layout || arrivals.length)) {
    // A return in this transition frees a slot before the oldest still-away entry can be evicted.
    // With steps, only an older version wrote them, and the screen of one step does not say that a place is gone.
    const kept = departures.filter(record => !present.has(record.panelId) && !arrivals.includes(record.panelId) && (spec.awayIds || matchesPlacement(layout, record)));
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
  // With steps every arrival is placed anew, so what it took its space from at an earlier visit no longer holds.
  const anew = spec.awayIds ? new Set(arrivals.filter(id => fallback.has(id) || !presetReceivers[id])) : fallback;
  if (oldReceivers && anew.size) {
    const entries = Object.entries(oldReceivers);
    const kept = entries.filter(([id]) => !anew.has(id));
    if (kept.length !== entries.length) receivers = kept.length ? Object.fromEntries(kept) : undefined;
  }
  if (Object.entries(presetReceivers).some(([id, ids]) => ids.join('\n') !== receivers?.[id]?.join('\n'))) receivers = { ...receivers, ...presetReceivers };
  const memory = canonicalPlacementMemory(departures === oldRecords && keptMarks === marked && receivers === oldReceivers
    ? oldMemory : { marked: keptMarks, departures, receivers });

  const raised = applyRowMinimums({ ...sized, layout }, ctx);
  // Without steps, a part of a row that this stage divided can take the remembered height too. That does not lower the part either.
  const onScreen = keepLimits(raised.layout, state.layout, ctx);
  const kept = spec.awayIds ? onScreen : notLowered(onScreen, divided, ctx);
  const staged = kept === raised.layout ? raised : { ...raised, layout: kept };
  const whole = spec.awayIds && opened.whole ? carryRaised({ ...state, layout: arranged }, { ...staged, wholeLayout: opened.whole }, ctx, waits).wholeLayout : undefined;
  // A panel nobody placed is opened again at every stage. When that gives the arrangement on screen, the screen stays, with its front tabs.
  const final = spec.awayIds && staged.layout !== state.layout && alreadyShown(staged.layout, state.layout) ? { ...staged, layout: state.layout } : staged;
  const { memory: _memory, wholeLayout: _whole, ...base } = final;
  const shown: WorkspaceState = { ...base, ...(memory ? { memory } : {}), ...(whole ? { wholeLayout: whole } : {}) };
  // A step is no edit, so the whole keeps every place. Only an arrival whose own record or mark says where it was enters it.
  const recorded = arrivals.some(id => restored.has(id) || marked?.includes(id));
  const next = !whole ? shown
    : recorded ? carryWhole(shown, shown, spec, undefined, undefined, heldBy(state)) : withWhole(shown, whole);
  return final.layout === state.layout && final.preferredSeen === state.preferredSeen && memory === oldMemory && next.wholeLayout === state.wholeLayout
    ? state : next;
}
