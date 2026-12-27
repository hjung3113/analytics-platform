import { itemAt } from '../../itemAt';
import { activate, flattenOf, insert, removePanels, resizeBranchBoundary, resizeLayout, type Share } from '../../dock/engine/edit';
import { FULL, allot, sumWeights } from '../../dock/engine/shares';
import { isColumn, locate, locatePanel, nodeAt, panelOrder, readingOrder, type Layout } from '../../dock/engine/tree';
import { canMoveBelow, dockRoot } from '../../dock/workspaceGeometry';
import { discardHiddenLayout, keepUnchangedHiddenLayout, sameHiddenLayout, stillHidden } from './hiddenLayout';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import { withoutNames } from './lending';
import { mark, recordUserEdit, stillEntered, withoutDeleted } from './otherMode';
import { presetNeighbour, presetOf, presetRoot, singleGroup } from './preset';
import { allocatePresetRows, normalizeWorkspace } from './read';
import { keepSameState } from './sameState';
import { allocateStackRows, applyRowMinimums, automaticRows, carryAutomaticRows, carryRows, clampRow, drawnPx, enteringStackWeights, fitFromStack, fitRows, layoutForDisplay, layoutRows, layoutWithRowPx, newlyAsked, presetEnteringWeights, reopenRows, rowMemberIds, sharedDeclaration, sizeSharedSplit, storedRows, withDeclaredPreferencesSeen } from './rows';
import { matchesPlacement, projectDeparturesToStack, restorePlacement, sameStructure } from './placement';
import { keepLimits, carryOpened, carryRaised, carryWhole, half, heldBy, insertAtPlace, keepFronts, screenWith, wholeOf, withOwnFronts, withPlacesOf, withWhole, type Placement } from './wholeLayout';
import type { Box, Command, Ctx, Edge, PanelIntent, WorkspaceSpec, WorkspaceState } from './types';

function setIntent(state: WorkspaceState, id: string, intent: PanelIntent | undefined): WorkspaceState {
  const panels = new Map(Object.entries(state.panels ?? {}));
  if (intent) panels.set(id, intent);
  else panels.delete(id);
  const { panels: _previous, ...base } = state;
  return panels.size ? { ...base, panels: Object.fromEntries(panels) } : base;
}

function leave(state: WorkspaceState, id: string, intent: PanelIntent, spec: WorkspaceSpec): WorkspaceState {
  const existing = intentOf(state, id);
  if (!locatePanel(state.layout, id)) return setIntent(state, id, { ...existing, ...intent });
  if (spec.awayIds) {
    // Its place stays in the whole layout, so it needs no slot of its own.
    const next = setIntent(state, id, intent);
    const layout = screenWith(next, new Set(layoutPanelOrder(state.layout).filter(other => other !== id)), spec);
    return layout ? { ...next, layout } : state;
  }
  const { layout, slots } = removePanels(state.layout, new Set([id]));
  const slot = slots.find((candidate) => candidate.panels.includes(id));
  return layout ? setIntent({ ...state, layout }, id, { ...intent, ...(slot ? { slot } : {}) }) : state;
}

function matchedShow(state: WorkspaceState, id: string, ctx: Ctx): Layout {
  const { spec } = ctx;
  const preset = presetRoot(presetOf(spec, state.preset), spec.panelIds, spec.primaryId);
  const neighbour = presetNeighbour(state.layout, preset, id);
  const match = neighbour === undefined ? undefined : locatePanel(state.layout, neighbour);
  if (neighbour !== undefined && match) {
    const { group } = match;
    const keepPrimary = group.panels.includes(spec.primaryId);
    return insert(state.layout, singleGroup(id), { panelId: neighbour, position: 'center' }, half,
      keepPrimary ? { tabIndex: group.panels.length } : undefined).layout;
  }
  const rows = layoutRows(state.layout);
  const groups = state.layout.mode === 'fit' ? readingOrder(state.layout.root) : rows.flatMap(({ node }) => readingOrder(node));
  const other = groups.find((group) => !group.panels.includes(spec.primaryId));
  const target = other ? { panelId: other.active, position: 'center' as const } : { panelId: spec.primaryId, position: 'right' as const };
  return insert(state.layout, singleGroup(id), target, half).layout;
}

function pinLayout(state: WorkspaceState, id: string, ctx: Ctx): Layout {
  const { spec } = ctx;
  const preset = presetRoot(presetOf(spec, state.preset), spec.panelIds, spec.primaryId);
  const found = locate(preset, id);
  if (!found || found.group.panels.length !== 1) return matchedShow(state, id, ctx);
  const targetIndex = found.path[0];
  if (spec.below?.includes(id) && isColumn(preset) && found.path.length === 1 && targetIndex !== undefined) {
    const weight = preset.sizes[targetIndex];
    if (weight === undefined) return matchedShow(state, id, ctx);
    const rows = layoutRows(state.layout);
    const prior = new Set(preset.children.slice(0, targetIndex).flatMap(panelOrder));
    const present = new Set(layoutPanelOrder(state.layout));
    const base = rows.reduce((last, { node }, index) => panelOrder(node).some((peer) => prior.has(peer)) ? index : last, -1);
    let total = 0;
    for (const [index, size] of preset.sizes.entries()) {
      const child = preset.children[index];
      if (!child) return matchedShow(state, id, ctx);
      if (index === targetIndex || panelOrder(child).some(peer => present.has(peer))) total += size;
    }
    const share: Share = total > weight ? { exact: { w: weight, of: total } } : half;
    return insert(state.layout, singleGroup(id), { rowAt: base + 1 }, share).layout;
  }
  const removed = removePanels({ mode: 'fit', root: preset }, new Set([id]));
  const slot = removed.slots.find((candidate) => candidate.panels.includes(id));
  const parent = found.path.length ? nodeAt(preset, found.path.slice(0, -1)) : undefined;
  const sourceIndex = found.path.at(-1);
  if (flattenOf(slot) && parent?.type === 'branch' && sourceIndex !== undefined) {
    // A flattened slot comes from collapsing a two-child preset branch.
    const before = parent.dir === 'row' ? 'left' : 'top';
    const after = parent.dir === 'row' ? 'right' : 'bottom';
    const siblingIndex = 1 - sourceIndex;
    const sibling = parent.children[siblingIndex];
    const anchor = sibling && panelOrder(sibling).find(panel => locatePanel(state.layout, panel));
    const w = parent.sizes[sourceIndex];
    const siblingWeight = parent.sizes[siblingIndex];
    if (anchor !== undefined && w !== undefined && siblingWeight !== undefined) {
      return insert(state.layout, singleGroup(id), { panelId: anchor, position: siblingIndex < sourceIndex ? after : before },
        { exact: { w, of: w + siblingWeight } }).layout;
    }
  }
  if (slot) {
    const restored = restorePlacement(state.layout, { panelId: id, slot });
    if (restored) return restored.layout;
  }
  return matchedShow(state, id, ctx);
}

function show(state: WorkspaceState, id: string, ctx: Ctx, { pin }: { pin: boolean }): WorkspaceState {
  if (!ctx.spec.panelIds.includes(id)) return state;
  const intent = intentOf(state, id);
  if (!intent || locatePanel(state.layout, id)) return state;
  const edge = intent.edge;
  const declaration = ctx.spec.sharedRows?.find(({ panels }) => panels.includes(id));
  const next = setIntent(state, id, edge ? { place: { at: 'free' }, edge, ...(intent.slot ? { slot: intent.slot } : {}) } : undefined);
  const placed = ctx.spec.awayIds && locatePanel(wholeOf(state), id) && screenWith(next, new Set([...layoutPanelOrder(state.layout), id]), ctx.spec);
  if (placed) return { ...next, layout: activate(placed, id) };
  const returningHiddenRow = !pin && intent.place.at === 'hidden' && declaration;
  if ((ctx.spec.features?.returnTo === 'slot' || returningHiddenRow) && intent.slot) {
    const restored = restorePlacement(next.layout, { panelId: id, slot: intent.slot });
    if (restored) return { ...next, layout: restored.layout };
  }
  const below = ctx.spec.below?.includes(id);
  const preset = below && state.layout.mode === 'fit'
    ? presetRoot(presetOf(ctx.spec, state.preset), ctx.spec.panelIds, ctx.spec.primaryId) : undefined;
  const hasPresetPeer = preset && presetNeighbour(state.layout, preset, id) !== undefined;
  const showBelow = below && !hasPresetPeer;
  const pendingReturn = !intent.slot && state.memory?.marked?.includes(id);
  if (!pin && (pendingReturn || declaration || showBelow)) return next;
  return { ...next, layout: pin ? pinLayout(state, id, ctx) : matchedShow(state, id, ctx) };
}

function activatePanel(state: WorkspaceState, panelId: string): WorkspaceState {
  const layout = activate(state.layout, panelId);
  return layout === state.layout ? state : { ...state, layout };
}

function move(state: WorkspaceState, { ids, target, tabIndex, native }: Placement, ctx: Ctx,
  { whole = false }: { whole?: boolean } = {},
): WorkspaceState {
  const first = ids[0];
  if (first === undefined) return state;
  if ('panelId' in target) {
    const destination = locatePanel(state.layout, target.panelId);
    if (!destination) return state;
    if (ids.every((id) => destination.group.panels.includes(id))) {
      if (target.position === 'center' && tabIndex === undefined) return activatePanel(state, first);
      if (destination.group.panels.length === ids.length) return state;
    }
  }
  const measured = layoutWithRowPx(state, ctx);
  const source = locatePanel(measured, first);
  const group = { type: 'group' as const, panels: ids, active: source && ids.includes(source.group.active) ? source.group.active : first };
  const removed = removePanels(measured, new Set(ids));
  if (!removed.layout) return state;
  const placed = insertAtPlace(measured, removed.layout, group, { target, ...(tabIndex === undefined ? {} : { at: { tabIndex } }) }, native);
  if (placed === removed.layout) return state;
  const created = whole ? undefined : first;
  const layout = carryRows(measured, activate(placed, group.active), ctx.spec, created);
  let next = sizeSharedSplit({ ...state, layout }, created, ctx);
  for (const id of ids) {
    const existing = intentOf(next, id);
    if (existing?.place.at !== undefined && existing.place.at !== 'free') {
      const edge = existing.edge;
      next = setIntent(next, id, edge ? { place: { at: 'free' }, edge } : undefined);
    }
  }
  if (!ctx.spec.awayIds && next.memory?.departures?.length) {
    const original = next.memory.departures;
    const departures = original.filter(record => matchesPlacement(next.layout, record));
    if (departures.length !== original.length) next = { ...next, memory: { ...next.memory, departures } };
  }
  return mark(next, ids, target);
}

function dropPreferredSeen(state: WorkspaceState, ids: ReadonlySet<string>): WorkspaceState {
  if (!state.preferredSeen) return state;
  const kept = Object.entries(state.preferredSeen).filter(([id]) => !ids.has(id));
  if (kept.length === Object.keys(state.preferredSeen).length) return state;
  const { preferredSeen: _seen, ...base } = state;
  return kept.length ? { ...base, preferredSeen: Object.fromEntries(kept) } : base;
}

function arrangePreset(state: WorkspaceState, id: string, mode: Layout['mode'], ctx: Ctx): WorkspaceState {
  const { spec } = ctx;
  const preset = presetOf(spec, id);
  const shown = spec.panelIds.filter((panelId) => panelId === spec.primaryId || (intentOf(state, panelId)?.place.at ?? 'free') === 'free');
  const root = presetRoot(preset, shown, spec.primaryId);
  const rows = mode === 'stack' ? fitRows(root) : undefined;
  const layout: Layout = rows ? { mode: 'stack', rows } : { mode: 'fit', root };
  const arranged = { ...restore(state), preset: preset?.id ?? id, layout };
  const stage = normalizeWorkspace(arranged, { ...ctx, viewport: null }, 'entry');
  const allocated = allocatePresetRows(stage, ctx);
  if (allocated.layout.mode !== 'stack' || !allocated.preferredSeen) return allocated;
  const unsized = new Set(allocated.layout.rows.flatMap(({ node, px }) => px === undefined ? panelOrder(node) : []));
  return unsized.size ? dropPreferredSeen(allocated, unsized) : allocated;
}

function changeMode(state: WorkspaceState, mode: Layout['mode'], ctx: Ctx): WorkspaceState {
  const { spec } = ctx;
  const stack = spec.stackPreset && spec.presets.find(({ id }) => id === spec.stackPreset);
  const root = fitRootOf(state, ctx);
  if (stack) {
    const fit = presetOf(spec, spec.initialPreset);
    const from = mode === 'stack' ? fit : stack;
    const to = mode === 'stack' ? stack : fit;
    const shown = layoutPanelOrder(state.layout);
    if (to && sameStructure(root, presetRoot(from, shown, spec.primaryId), { ignoreTabOrder: true })) {
      return arrangePreset(state, to.id, mode, ctx);
    }
  }
  if (mode === 'fit') return { ...state, layout: { mode, root } };
  const layout = { mode, rows: fitRows(root) } as const;
  return allocateStackRows(projectDeparturesToStack(state, layout), ctx, {
    entering: enteringStackWeights(layout, root),
  });
}

/** The proportions of a Stack layout in Fit are those the person sees. */
const fitRootOf = (state: WorkspaceState, ctx: Ctx) => {
  const displayed = layoutForDisplay(state, ctx, ctx.viewport?.visible ?? Infinity);
  return displayed.mode === 'fit' ? displayed.root : fitFromStack(displayed.rows);
};

/**
 * The layout kept for `mode`, while the current one is still the arrangement this mode was entered with. A panel the kept layout does
 * not hold joins it: a declared place is left to the stage step, any other is shown beside its preset neighbours.
 */
function restoreOtherMode(state: WorkspaceState, ctx: Ctx): WorkspaceState | undefined {
  const kept = state.otherMode;
  if (!kept || !stillEntered(wholeOf(state), kept)) return undefined;
  const { spec } = ctx;
  const base = { ...state, preset: kept.preset };
  let next = kept.layout.mode === 'stack' ? projectDeparturesToStack(base, kept.layout) : { ...base, layout: kept.layout };
  const declared = new Set([
    ...spec.below ?? [], ...(spec.sharedRows ?? []).flatMap(row => row.panels), ...Object.keys(spec.panelSplits ?? {}),
  ]);
  for (const id of layoutPanelOrder(state.layout)) {
    if (!declared.has(id) && !locatePanel(next.layout, id)) next = { ...next, layout: matchedShow(next, id, ctx) };
  }
  return next;
}

/** Restore the kept layout, or convert the current one; either way keep the layout being left. */
function switchMode(state: WorkspaceState, mode: Layout['mode'], ctx: Ctx): WorkspaceState {
  if (mode === state.layout.mode) return state;
  if (ctx.spec.awayIds) return switchWholeMode(state, mode, ctx);
  const restored = restoreOtherMode(state, ctx);
  // Rows that entered before the first measurement go on waiting for their proportion.
  const settled = finishEdit(state, restored ?? changeMode(state, mode, ctx), ctx, false);
  // The minimums and preferences of now belong to the opening.
  const next = restored ? { ...settled, layout: reopenRows(settled.layout, ctx) } : settled;
  return { ...next, otherMode: { preset: state.preset, layout: state.layout, entered: storedRows(next.layout) } };
}

/**
 * With steps the whole layout changes its mode, and the screen is read from it: `layout` and `entered` of the record then also hold the panels not on
 * screen. A panel nobody placed is not in it. The stage step places it again in the new mode, as at a visit.
 */
function switchWholeMode(state: WorkspaceState, mode: Layout['mode'], ctx: Ctx): WorkspaceState {
  const { spec } = ctx;
  const { wholeLayout: _whole, ...left } = state;
  const whole = wholeOf(state);
  const kept = state.otherMode && stillEntered(whole, state.otherMode) ? state.otherMode : undefined;
  const wholeLayout = kept && keepFronts(withPlacesOf(reopenRows(kept.layout, ctx), whole), whole);
  let next: WorkspaceState;
  if (kept && wholeLayout) {
    const base = { ...left, preset: kept.preset, wholeLayout };
    // The stage step reads the screen from it.
    next = wholeLayout.mode === 'stack' ? projectDeparturesToStack(base, wholeLayout) : { ...base, layout: wholeLayout };
  } else {
    const root = fitRootOf({ ...state, layout: whole }, ctx);
    const converted: Layout = mode === 'fit' ? { mode, root } : { mode, rows: fitRows(root) };
    next = carryWhole({ ...state, wholeLayout: converted }, changeMode(left, mode, ctx), spec);
  }
  const settled = normalizeWorkspace(restore(next), ctx);
  // A row that comes back as the rows of its column opens as each of them.
  const shown = { ...settled, layout: keepFronts(kept ? reopenRows(settled.layout, ctx) : settled.layout, state.layout) };
  const switched = carryWhole(shown, shown, spec);
  return { ...switched, otherMode: { preset: state.preset, layout: wholeOf(carryWhole(state, state, spec)), entered: storedRows(wholeOf(switched)) } };
}

function resizeRow(state: WorkspaceState, index: number, px: number, ctx: Ctx): WorkspaceState {
  const layout = layoutWithRowPx(state, ctx);
  if (layout.mode !== 'stack' || !Number.isInteger(px)) return state;
  const original = layout.rows[index];
  if (!original) return state;
  const drawn = drawnPx(original, ctx.spec, ctx.viewport?.visible ?? Infinity);
  const height = clampRow(px, original.node, { ...ctx, viewport: ctx.viewport && { ...ctx.viewport, visible: Math.max(ctx.viewport.visible, drawn ?? 0) } });
  if (height === drawn) return state;
  // The height the person sees and drags is the one they get, without a limit.
  const rows = layout.rows.map((row, at) => at === index ? { node: row.node, px: height } : row);
  const shared = sharedDeclaration(original.node, ctx.spec.sharedRows);
  const sharedRows = shared ? {
    ...state.sharedRows, [shared.id]: { ...state.sharedRows?.[shared.id], height },
  } : state.sharedRows;
  return { ...state, layout: { mode: 'stack', rows }, ...(sharedRows ? { sharedRows } : {}) };
}

function rememberSharedDimensions(before: WorkspaceState, after: WorkspaceState, ctx: Ctx): WorkspaceState {
  const { spec } = ctx;
  const previousRows = layoutRows(before.layout);
  const nextRows = layoutRows(after.layout);
  const prevFit = before.layout.mode === 'fit' && isColumn(before.layout.root) ? before.layout.root : undefined;
  const nextFit = after.layout.mode === 'fit' && isColumn(after.layout.root) ? after.layout.root : undefined;
  let sharedRows = after.sharedRows;
  for (const [index, { node }] of nextRows.entries()) {
    const shared = sharedDeclaration(node, spec.sharedRows);
    if (!shared) continue;
    const previous = previousRows[index]?.node;
    if (!previous || !sameStructure(previous, node)) continue;
    const saved = sharedRows?.[shared.id];
    const w = nextFit?.sizes[index];
    const of = nextFit && sumWeights(nextFit.sizes);
    const previousW = prevFit?.sizes[index];
    const previousOf = prevFit && sumWeights(prevFit.sizes);
    const share = w && of && previousW && previousOf && BigInt(w) * BigInt(previousOf) !== BigInt(previousW) * BigInt(of) ? { w, of } : undefined;
    const widths = node.type === 'branch' && previous.type === 'branch' &&
      node.sizes.some((weight, at) => {
        const oldWeight = previous.sizes[at];
        return oldWeight !== undefined && BigInt(weight) * BigInt(sumWeights(previous.sizes)) !== BigInt(oldWeight) * BigInt(sumWeights(node.sizes));
      });
    if (!share && !widths) continue;
    let nextWidths = saved?.widths;
    if (widths && node.type === 'branch') {
      const members = rowMemberIds(node);
      const pool = members.reduce((total, id) => total + (saved?.widths?.[id] ?? Math.floor(FULL / members.length)), 0);
      const weights = allot(pool, node.sizes);
      const entries = members.flatMap((id, at): [string, number][] => {
        const weight = weights[at];
        return weight === undefined ? [] : [[id, Math.max(1, weight)]];
      });
      if (entries.length === members.length) nextWidths = { ...nextWidths, ...Object.fromEntries(entries) };
    }
    sharedRows = { ...sharedRows, [shared.id]: { ...saved, ...(share ? { share } : {}), ...(nextWidths ? { widths: nextWidths } : {}) } };
  }
  return sharedRows === after.sharedRows ? after : { ...after, sharedRows };
}

function float(state: WorkspaceState, id: string, box: Box, spec: WorkspaceSpec): WorkspaceState {
  const existing = intentOf(state, id);
  const edge = existing?.edge;
  return leave(state, id, { place: { at: 'float', box }, ...(edge ? { edge } : {}) }, spec);
}

function edgeIntent(state: WorkspaceState, id: string, edge: Edge, open: 'closed' | 'overlay' | 'docked', storedOrder?: number): PanelIntent {
  const old = intentOf(state, id);
  const order = storedOrder ?? (old?.place.at === 'edge' ? old.place.order : Object.values(state.panels ?? {}).length);
  return { place: { at: 'edge', edge, order, open }, edge };
}

function restore(state: WorkspaceState): WorkspaceState {
  if (!state.maximized) return state;
  const { maximized: _snapshot, ...normal } = state;
  return normal;
}

function finishEdit(state: WorkspaceState, next: WorkspaceState, ctx: Ctx, edited = true): WorkspaceState {
  if (next === state) return state;
  const layout = carryAutomaticRows(state, next.layout, ctx);
  const frozen = edited && automaticRows(state, ctx.spec) && layout.mode === 'stack' && layout.rows.some(({ px }) => px !== undefined);
  const settled = restore(layout === next.layout ? next : { ...next, layout });
  const answered = frozen ? withDeclaredPreferencesSeen(settled, ctx.spec) : settled;
  if (!ctx.spec.awayIds) return normalizeWorkspace(answered, ctx, 'live', undefined, edited);
  // The whole does not know this edit yet (`applyStepCommand`), so nothing may be read from it.
  const { wholeLayout: _whole, ...screen } = answered;
  return normalizeWorkspace(screen, ctx, 'live', undefined, edited);
}

function hide(state: WorkspaceState, id: string, ctx: Ctx): WorkspaceState {
  if (!ctx.spec.panelIds.includes(id) || intentOf(state, id)?.place.at === 'hidden') return state;
  const hidden = id === ctx.spec.primaryId ? state : leave(state, id, { place: { at: 'hidden' } }, ctx.spec);
  const intent = intentOf(hidden, id);
  if (!intent?.edge) return finishEdit(state, hidden, ctx);
  const { edge: _edge, ...rest } = intent;
  return finishEdit(state, setIntent(hidden, id, rest), ctx);
}

function replayHides(state: WorkspaceState, record: NonNullable<WorkspaceState['hiddenLayout']>,
  hidden: readonly string[], ctx: Ctx,
): Layout {
  // Undo the listed intents in the simulation. The caller will keep the real slots.
  const base = record.hidden.reduce((current, id) => setIntent(current, id, undefined),
    { ...discardHiddenLayout(state), layout: record.base });
  return hidden.reduce((current, id) => hide(current, id, ctx), base).layout;
}

function validHiddenLayout(state: WorkspaceState, ctx: Ctx): WorkspaceState['hiddenLayout'] {
  const record = state.hiddenLayout;
  return record && stillHidden(state, record.hidden, ctx.spec)
    && sameHiddenLayout(state.layout, replayHides(state, record, record.hidden, ctx)) ? record : undefined;
}

function recordHide(state: WorkspaceState, id: string, ctx: Ctx): WorkspaceState {
  const next = hide(state, id, ctx);
  if (next === state) return state;
  if (!locatePanel(state.layout, id) || intentOf(next, id)?.place.at !== 'hidden') {
    return keepUnchangedHiddenLayout(state.layout, next, ctx.spec);
  }
  const record = validHiddenLayout(state, ctx);
  return { ...next, hiddenLayout: { base: record?.base ?? state.layout, hidden: [...record?.hidden ?? [], id] } };
}

function reopen(state: WorkspaceState, id: string, ctx: Ctx): WorkspaceState | undefined {
  const record = validHiddenLayout(state, ctx);
  if (!record) return undefined;
  const hidden = record.hidden.filter(panelId => panelId !== id);
  const replayed = replayHides(state, record, hidden, ctx);
  const groups = state.layout.mode === 'fit' ? readingOrder(state.layout.root)
    : state.layout.rows.flatMap(({ node }) => readingOrder(node));
  const selected = groups.reduce((layout, group) => activate(layout, group.active), replayed);
  const next = restore(setIntent(discardHiddenLayout(state), id, undefined));
  const layout = activate(selected, id);
  // The undo of a hide gives the saved heights back. That is the answer to what the panel declared while it was hidden.
  const undone = layout.mode === 'stack' ? withDeclaredPreferencesSeen({ ...next, layout }, ctx.spec) : { ...next, layout };
  return applyRowMinimums({ ...undone, ...(hidden.length ? { hiddenLayout: { base: record.base, hidden } } : {}) }, ctx);
}

function resizedFloat(state: WorkspaceState, id: string, box: Box): boolean {
  const place = intentOf(state, id)?.place;
  return place?.at === 'float' && (place.box.width !== box.width || place.box.height !== box.height);
}

function endsHiddenUndo(state: WorkspaceState, command: Command): boolean {
  if (command.type === 'delete') {
    return state.hiddenLayout?.hidden.some(id => id === command.panelId || command.panelIds?.includes(id)) ?? false;
  }
  if (command.type === 'moveFloat') return resizedFloat(state, command.panelId, command.box);
  if (command.type === 'engineEdit') {
    const { edit } = command;
    if (edit.kind === 'float') return resizedFloat(state, edit.panel.panelId, edit.panel);
    return edit.kind === 'resize' || edit.kind === 'resizeRow' || edit.kind === 'resizeBoundary';
  }
  return command.type === 'preset' || command.type === 'reset' || command.type === 'mode'
    || command.type === 'resizeRow' || command.type === 'resizeEdge';
}

function deletePanel(state: WorkspaceState, id: string, declared: boolean): WorkspaceState {
  const { memory, otherMode, wholeLayout, ...base } = state;
  const whole = wholeLayout && (removePanels(wholeLayout, new Set([id])).layout ?? undefined);
  const kept = otherMode && withoutDeleted(otherMode, id);
  const removed = removePanels(state.layout, new Set([id]));
  const marked = memory?.marked?.filter((item) => item !== id);
  const departures = memory?.departures?.flatMap(record => {
    const { panelId, slot, outside } = record;
    if (panelId === id || (slot.remaining && locate(slot.remaining, id))
      || slot.rowsAfter?.some(row => locate(row, id))) return [];
    return outside?.includes(id) ? [{ ...record, outside: outside.filter(peer => peer !== id) }] : [record];
  });
  const receivers = Object.fromEntries(Object.entries(memory?.receivers ?? {}).flatMap(([panelId, candidates]) => {
    const remaining = candidates.filter((candidate) => candidate !== id);
    return panelId === id || !remaining.length ? [] : [[panelId, remaining] as const];
  }));
  const existing = intentOf(state, id);
  const intentUnchanged = declared
    ? existing?.place.at === 'hidden' && !existing.edge && !existing.home && !existing.slot
    : !existing;
  if (intentUnchanged && removed.layout === state.layout && whole === wholeLayout && kept === otherMode && marked?.length === memory?.marked?.length
    && departures?.length === memory?.departures?.length
    && departures?.every((record, index) => record === memory?.departures?.[index]) !== false
    && Object.keys(receivers).length === Object.keys(memory?.receivers ?? {}).length
    && Object.entries(receivers).every(([panelId, candidates]) => candidates.length === memory?.receivers?.[panelId]?.length)) return state;
  const next = {
    ...base, layout: removed.layout ?? state.layout, ...(kept ? { otherMode: kept } : {}), ...(whole ? { wholeLayout: whole } : {}),
    ...(memory ? { memory: { marked, departures, ...(Object.keys(receivers).length ? { receivers } : {}) } } : {}),
  };
  return setIntent(next, id, declared ? { place: { at: 'hidden' } } : undefined);
}

/** True when permanently deleting any non-primary ID changes `state` (layout, intents, or placement memory). */
export function hasDeletedPanelEntries(state: WorkspaceState, ids: readonly string[], primaryId: string): boolean {
  const after = ids.reduce((current, panelId) =>
    panelId === primaryId ? current : deletePanel(current, panelId, false), state);
  return after !== state;
}

/** A declaration comes before a command: the whole layout does not take in what the screen does by itself during one. */
function answerPreferences(state: WorkspaceState, ctx: Ctx): WorkspaceState {
  if (state.layout.mode !== 'stack' || !state.layout.rows.some(({ node, px }) => px !== undefined && newlyAsked(state, node, ctx.spec) !== undefined)) return state;
  const waiting = presetEnteringWeights(state, ctx.spec) !== undefined;
  return carryRaised(state, allocateStackRows(state, ctx, { waiting }), ctx, waiting);
}

/** A workspace with steps keeps the places of all panels in the whole layout, which also reopens a hidden one: it needs no undo record. */
function applyStepCommand(state: WorkspaceState, command: Command, ctx: Ctx): WorkspaceState {
  if (command.type === 'stage' || command.type === 'measure' || command.type === 'constraints' || command.type === 'restoreRows') {
    return reduceCommand(state, command, ctx);
  }
  // These say themselves what the whole is; every other command is an edit of the screen.
  const anew = command.type === 'mode' || command.type === 'preset' || command.type === 'reset';
  const replaced = anew || command.type === 'delete';
  // The first command of the user takes in the panels nobody placed, where they stand.
  const hidingBelow = command.type === 'hide' && ctx.spec.below?.includes(command.panelId) ? command.panelId : undefined;
  const opened = state.wholeLayout && command.type !== 'mode'
    ? carryWhole(state, state, ctx.spec, undefined, undefined, undefined, { hidingBelow }) : state;
  const seen = replaced ? opened : answerPreferences(opened, ctx);
  const next = recordUserEdit(seen, reduceCommand(seen, command, ctx), command);
  if (next === seen) return state;
  const placement = placementOf(command, seen);
  // A new arrangement gave every row its limit anew.
  const held = heldBy(anew ? next : state);
  const resized = command.type === 'resizeRow' ? command.index
    : command.type === 'engineEdit' && command.edit.kind === 'resizeRow' ? command.edit.index : undefined;
  const carried = withOwnFronts(carryWhole(replaced ? next : seen, next, ctx.spec, placement, placed => normalizeWorkspace(placed, ctx), held, { resized }), ctx.spec);
  // Rows read from the whole again keep the limits of the screen. These commands give rows new numbers, so there only what they gave counts.
  const gives = anew || resized !== undefined;
  const edited = keepLimits(carried.layout, next.layout, ctx);
  // Panels that got a row of their own got its number too. A group moves with the height of its row.
  const stood = placement && !movesRow(command, seen) ? removePanels(seen.layout, new Set(placement.ids)).layout ?? seen.layout : seen.layout;
  const layout = gives ? edited : keepLimits(edited, stood, ctx);
  const shown = layout === carried.layout ? carried : { ...carried, layout };
  return replaced ? shown : carryOpened(seen, shown, ctx);
}

/** Whether `command` moves a panel or a group with the row it stands in: a group by its handle, or a panel alone in its row that goes below. */
function movesRow(command: Command, state: WorkspaceState): boolean {
  if (command.type === 'engineEdit') return command.edit.kind === 'drop' && command.edit.whole;
  if (command.type !== 'moveBelow') return false;
  const all = wholeOf(state);
  const source = locatePanel(state.layout, command.panelId) && locatePanel(all, command.panelId);
  return !!source && panelOrder(layoutRows(all)[source.row]?.node ?? source.group).length === 1;
}

/**
 * The place a command gives, as it is named on the screen of `state`, and the panels that get it. A group dragged by its handle is the group as it is in
 * the whole, with its absent tabs, their order and its front tab, also when it shows one tab. A floating frame stands in no group and is its panel alone.
 */
function placementOf(command: Command, state: WorkspaceState): Placement | undefined {
  if (command.type === 'move' || command.type === 'split') return { ids: [command.panelId], target: command.target };
  if (command.type === 'moveBelow') return { ids: [command.panelId], target: { rowAt: layoutRows(state.layout).length } };
  if (command.type !== 'engineEdit' || command.edit.kind !== 'drop') return undefined;
  const { panels, whole, target, tabIndex } = command.edit;
  const [first] = panels;
  if (first === undefined) return undefined;
  const own = whole && locatePanel(state.layout, first) ? locatePanel(wholeOf(state), first)?.group : undefined;
  return { ids: own?.panels ?? panels, front: own?.active, target, tabIndex, native: true };
}

export function applyCommand(state: WorkspaceState, command: Command, { lastFit, ...ctx }: Ctx): WorkspaceState {
  const ids = placementOf(command, state)?.ids;
  const moved = ids && { ids, withRow: movesRow(command, state) };
  // These follow a new declaration, and the minimums of the one before are not known here.
  const rowMinimum = command.type === 'stage' || command.type === 'constraints' ? undefined : ctx.spec.rowMinimum;
  const given: Ctx = { ...ctx, before: ctx.before ?? { layout: state.layout, rowMinimum, moved } };
  const next = editWorkspace(state, command, given);
  // These two build the arrangement from the declaration, also when it is the one in use.
  if (command.type !== 'preset' && command.type !== 'reset') return next;
  return keepSameState(state, next, ctx.viewport || lastFit === undefined ? undefined : editWorkspace(state, command, { ...given, lastFit }));
}

function editWorkspace(state: WorkspaceState, command: Command, ctx: Ctx): WorkspaceState {
  if (ctx.spec.awayIds) return applyStepCommand(state, command, ctx);
  if (command.type === 'hide') return recordHide(state, command.panelId, ctx);
  let before = state;
  if (state.hiddenLayout) {
    if (command.type === 'show' && state.hiddenLayout.hidden.includes(command.panelId)) {
      const reopened = reopen(state, command.panelId, ctx);
      if (reopened) return reopened;
      before = discardHiddenLayout(state);
    } else if (endsHiddenUndo(state, command)) {
      before = discardHiddenLayout(state);
    }
  }
  const next = recordUserEdit(before, reduceCommand(before, command, ctx), command);
  return keepUnchangedHiddenLayout(before.layout, next, ctx.spec);
}

function reduceCommand(state: WorkspaceState, command: Command, ctx: Ctx): WorkspaceState {
  const id = 'panelId' in command ? command.panelId : undefined;
  const primary = id === ctx.spec.primaryId;
  let next: WorkspaceState;
  switch (command.type) {
    case 'hide': return hide(state, command.panelId, ctx);
    case 'activate': return activatePanel(state, command.panelId);
    case 'maximize':
      if (!locatePanel(state.layout, command.panelId)) return state;
      if (state.maximized?.panelId === command.panelId && state.maximized.restore.openEdges.length === 0) return state;
      return { ...state, maximized: { panelId: command.panelId, restore: { openEdges: [] } } };
    case 'restore': return restore(state);
    case 'measure': case 'constraints': case 'restoreRows': {
      const waiting = presetEnteringWeights(state, ctx.spec) !== undefined;
      const sized = carryRaised(state, allocateStackRows(state, ctx, { waiting }), ctx, waiting);
      return sized.wholeLayout === state.wholeLayout ? sized : withWhole(sized, wholeOf(sized));
    }
    case 'stage': return normalizeWorkspace(state, ctx);
    case 'collapse': {
      const allowed = ctx.spec.features?.edges;
      next = primary || !ctx.spec.panelIds.includes(command.panelId) || (allowed && !allowed.includes(command.edge))
        ? state : leave(state, command.panelId, edgeIntent(state, command.panelId, command.edge, 'closed'), ctx.spec);
      break;
    }
    case 'float': case 'moveFloat':
      next = primary || !ctx.spec.panelIds.includes(command.panelId)
        ? state : float(state, command.panelId, command.box, ctx.spec);
      break;
    case 'show': next = show(state, command.panelId, ctx, { pin: false }); break;
    case 'dock': case 'pinOpen': next = show(state, command.panelId, ctx, { pin: true }); break;
    case 'delete': {
      if (primary && !command.panelIds) return state;
      const ids = command.panelIds ? [command.panelId, ...command.panelIds] : [command.panelId];
      const start = ctx.spec.awayIds ? withoutNames(state, wholeOf(state), ids.filter(panelId => panelId !== ctx.spec.primaryId)) : state;
      next = ids.reduce((current, panelId) =>
        panelId === ctx.spec.primaryId
          ? current
          : deletePanel(current, panelId, ctx.spec.panelIds.includes(panelId)),
        start);
      if (next === state) return command.panelIds ? state : restore(state);
      const layout = carryAutomaticRows(state, next.layout, ctx);
      const updated = restore(layout === next.layout ? next : { ...next, layout });
      return normalizeWorkspace(updated, ctx);
    }
    case 'move': case 'split':
      if (!command.added && !ctx.spec.panelIds.includes(command.panelId)) return state;
      next = move(state, { ids: [command.panelId], target: command.target }, ctx);
      break;
    case 'moveBelow': {
      const docked = locatePanel(state.layout, command.panelId);
      if (docked ? !canMoveBelow(dockRoot(state.layout), command.panelId) : intentOf(state, command.panelId)?.place.at !== 'float') return state;
      // Only a row of its own goes down as it is, with its height: not a row shared with a panel absent on this step, and not the row a float left.
      const whole = movesRow(command, state);
      // Counted without the panel: the row it leaves may become several.
      const rest = removePanels(state.layout, new Set([command.panelId])).layout;
      next = move(state, { ids: [command.panelId], target: { rowAt: rest ? layoutRows(rest).length : 0 } }, ctx, { whole });
      break;
    }
    case 'resizeRow': next = resizeRow(state, command.index, command.px, ctx); break;
    case 'engineEdit': {
      const { edit } = command;
      switch (edit.kind) {
        case 'activate': return activatePanel(state, edit.panelId);
        case 'drop':
          next = move(state, { ids: edit.panels, target: edit.target, tabIndex: edit.tabIndex, native: true }, ctx, { whole: edit.whole });
          break;
        case 'float': {
          const { panelId, ...box } = edit.panel;
          next = panelId === ctx.spec.primaryId || !ctx.spec.panelIds.includes(panelId) ? state : float(state, panelId, box, ctx.spec);
          break;
        }
        case 'resizeRow': {
          const height = edit.heights[edit.index];
          next = height === undefined ? state : resizeRow(state, edit.index, height, ctx);
          break;
        }
        case 'resizeBoundary': {
          const layout = resizeBranchBoundary(state.layout, edit.path, edit.index, edit.delta, edit.minimums);
          next = layout === state.layout ? state : { ...state, layout };
          break;
        }
        case 'structure': {
          const before = layoutWithRowPx(state, ctx);
          const layout = before.mode === 'fit' ? { mode: 'fit' as const, root: edit.root }
            : carryRows(before, { mode: 'stack', rows: fitRows(edit.root) }, ctx.spec);
          next = { ...state, layout };
          for (const panelId of layoutPanelOrder(layout)) {
            const intent = intentOf(next, panelId);
            if (intent?.place.at === 'float') next = setIntent(next, panelId, intent.edge ? { place: { at: 'free' }, edge: intent.edge } : undefined);
          }
          break;
        }
        case 'resize': {
          const layout = resizeLayout(state.layout, edit.path, edit.px, edit.index, edit.limits).layout;
          next = layout === state.layout ? state : { ...state, layout };
          break;
        }
      }
      if (edit.kind === 'structure' || edit.kind === 'resize' || edit.kind === 'resizeBoundary') next = rememberSharedDimensions(state, next, ctx);
      break;
    }
    case 'mode': return switchMode(state, command.mode, ctx);
    case 'preset': {
      const { memory: _memory, otherMode: _otherMode, wholeLayout: _wholeLayout, ...base } = state;
      return arrangePreset(base, command.id, state.layout.mode, ctx);
    }
    case 'reset': {
      const { panels, memory: _memory, sharedRows: _sharedRows, otherMode: _otherMode, wholeLayout: _wholeLayout, ...base } = state;
      const rememberedEdges = Object.entries(panels ?? {}).flatMap(([panelId, intent]) =>
        intent.edge ? [[panelId, { place: { at: 'free' as const }, edge: intent.edge }] as const] : []);
      return arrangePreset(rememberedEdges.length ? { ...base, panels: Object.fromEntries(rememberedEdges) } : base,
        state.preset, state.layout.mode, ctx);
    }
    case 'peek': case 'dismiss': case 'dockEdge': {
      if (primary || !ctx.spec.panelIds.includes(command.panelId)) return state;
      const intent = intentOf(state, command.panelId);
      const declaration = ctx.spec.features?.panels?.[command.panelId];
      if (command.type === 'peek' && intent?.place.at !== 'edge' && !declaration?.autoHide) return state;
      const edge = intent?.edge ?? declaration?.dock ?? 'top';
      const open = command.type === 'peek' ? 'overlay' : command.type === 'dismiss' ? 'closed' : 'docked';
      next = leave(state, command.panelId, edgeIntent(state, command.panelId, edge, open), ctx.spec);
      break;
    }
    case 'resizeEdge': {
      const px = Math.max(1, command.px);
      if (state.shell?.edges?.[command.edge]?.px === px) return state;
      return { ...state, shell: { ...state.shell, edges: { ...state.shell?.edges, [command.edge]: { px } } } };
    }
    case 'align':
      if (state.shell?.align?.[command.edge] === command.value) return state;
      return { ...state, shell: { ...state.shell, align: { ...state.shell?.align, [command.edge]: command.value } } };
    case 'popout': {
      if (primary || !ctx.spec.panelIds.includes(command.panelId) || !ctx.spec.features?.panels?.[command.panelId]?.popout) return state;
      const old = intentOf(state, command.panelId);
      if (old?.place.at === 'popout') return state;
      const edge = old?.place.at === 'edge' ? old.place.edge : old?.edge;
      const box = old?.place.at === 'float' ? old.place.box : null;
      const edgeOrder = old?.place.at === 'edge' ? old.place.order : undefined;
      next = leave(state, command.panelId, {
        place: { at: 'popout', box, ...(edgeOrder === undefined ? {} : { edgeOrder }) },
        home: edgeOrder === undefined ? 'free' : 'edge', ...(edge ? { edge } : {}),
      }, ctx.spec);
      break;
    }
    case 'popin': {
      const old = intentOf(state, command.panelId);
      if (old?.place.at !== 'popout') return state;
      if (old.home === 'edge') {
        const edge = edgeIntent(state, command.panelId, old.edge ?? 'top', 'closed', old.place.edgeOrder);
        next = setIntent(state, command.panelId, old.slot ? { ...edge, slot: old.slot } : edge);
      } else next = show(state, command.panelId, ctx, { pin: true });
      break;
    }
  }
  return finishEdit(state, next, ctx);
}
