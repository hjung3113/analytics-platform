import { activate } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { isStackRowNode, locatePanel, panelOrder, type Layout } from '../../dock/engine/tree';
import { isDeclaredRecord, type DeclaredRecord } from './declared';
import { keepUnchangedHiddenLayout } from './hiddenLayout';
import { migrate } from './migrate';
import { presetOf, presetRoot } from './preset';
import { allocateStackRows, fitRows, presetEnteringWeights } from './rows';
import { reconcileStage } from './stage';
import { agreesWithLayout, carryRaised, wholeOf, withOwnFronts, withoutDroppedPutAway, withWhole } from './wholeLayout';
import type { Ctx, RowHeightOrigin, WorkspaceSpec, WorkspaceState } from './types';

function repairedLayout(layout: Layout): Layout | null {
  if (layout.mode === 'fit') {
    const root = normalizeTree(layout.root);
    return root === layout.root ? layout : root && { mode: 'fit', root };
  }
  const seen = new Set<string>();
  const rows = layout.rows.flatMap((row) => {
    const allowed = new Set(panelOrder(row.node).filter((id) => !seen.has(id)));
    const node = normalizeTree(row.node, allowed);
    if (!node) return [];
    for (const id of panelOrder(node)) seen.add(id);
    if (node === row.node) return [row];
    return isStackRowNode(node) ? [{ ...row, node }] : fitRows(node);
  });
  if (!rows.length) return null;
  return rows.length === layout.rows.length && rows.every((row, index) => row === layout.rows[index])
    ? layout : { mode: 'stack', rows };
}

export function initializedWorkspace(ctx: Ctx, { mode = ctx.spec.initialMode ?? 'stack', presetId }: { mode?: Layout['mode']; presetId?: string } = {}): WorkspaceState {
  const { spec } = ctx;
  const preset = presetOf(spec, presetId ?? (mode === 'stack' ? spec.stackPreset ?? spec.initialPreset : spec.initialPreset));
  const root = presetRoot(preset, spec.panelIds, spec.primaryId);
  const raw: WorkspaceState = {
    version: 2, preset: preset?.id ?? spec.initialPreset,
    layout: mode === 'stack' ? { mode: 'stack', rows: fitRows(root) } : { mode: 'fit', root },
    ...(spec.features?.corners ? { shell: { align: spec.features.corners } } : {}),
  };
  const stage = reconcileStage(raw, { ...ctx, viewport: null }, undefined, { origin: 'entry' });
  return allocatePresetRows(stage, ctx);
}

/** Staging can add rows the preset never placed. Those start at their own heights. */
export function allocatePresetRows(stage: WorkspaceState, ctx: Ctx): WorkspaceState {
  const waiting = presetEnteringWeights(stage, ctx.spec) !== undefined;
  return carryRaised(stage, allocateStackRows(stage, ctx, { waiting }), ctx, waiting);
}

/**
 * The whole layout of a stored state, when it still belongs to its `layout`. With steps, the undo record of an older hide is read as one: from
 * then on the whole layout alone says where a hidden panel was.
 */
function withOwnWhole(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const { wholeLayout, hiddenLayout, ...rest } = state;
  const whole = wholeLayout ?? (spec.awayIds && hiddenLayout?.base);
  const trusted = whole && agreesWithLayout(whole, state, spec) ? whole : undefined;
  const undo = spec.awayIds ? undefined : hiddenLayout;
  if (trusted === wholeLayout && undo === hiddenLayout) return state;
  return { ...rest, ...(undo ? { hiddenLayout: undo } : {}), ...(trusted ? { wholeLayout: trusted } : {}) };
}

/** `seen` is the layout the user was reading, when the caller has already taken panels out of `state`. */
export function normalizeWorkspace(
  input: WorkspaceState,
  given: Ctx,
  origin: RowHeightOrigin = 'live',
  seen?: Layout,
  edited = false,
): WorkspaceState {
  const { spec } = given;
  const ctx: Ctx = origin === 'live' ? { ...given, before: given.before ?? { layout: seen ?? input.layout, rowMinimum: spec.rowMinimum } } : given;
  const state = withoutDroppedPutAway(origin === 'stored' || origin === 'opened' || (spec.awayIds && input.hiddenLayout) ? withOwnWhole(input, spec) : input, spec);
  const preset = presetOf(spec, state.preset)?.id ?? spec.initialPreset;
  const layout = repairedLayout(state.layout);
  if (!layout) return initializedWorkspace(ctx, { mode: state.layout.mode, presetId: preset });
  const known = new Set(spec.panelIds);
  const selected = state.panels && Object.entries(state.panels).filter(([id, intent]) =>
    (known.has(id) || spec.awayIds?.has(id))
      // With steps, the main result of one step is an ordinary panel at another, where it is put away again.
      && (id !== spec.primaryId || spec.awayIds)
      && (intent.place.at !== 'free' || intent.edge || intent.slot || intent.home));
  const panels = selected?.length === Object.keys(state.panels ?? {}).length ? state.panels
    : selected?.length ? Object.fromEntries(selected) : undefined;

  let repaired = layout === state.layout && preset === state.preset && panels === state.panels
    ? state : { ...state, layout, preset };
  if (panels !== state.panels) {
    const { panels: _old, ...base } = repaired;
    repaired = panels ? { ...base, panels } : base;
  }
  const staged = withOwnFronts(reconcileStage(repaired, ctx, known, { origin, edited }), spec);
  // The primary comes to the front when the layout did not hold it (new, returning or put away) or when the front tab
  // of its group left here. Otherwise the user's tab stays.
  const front = locatePanel(seen ?? layout, spec.primaryId)?.group.active;
  const promoted = front && locatePanel(staged.layout, front) ? staged : { ...staged, layout: activate(staged.layout, spec.primaryId) };
  // With steps, it comes to the front on this screen only.
  const selectedTab = spec.awayIds && promoted.layout !== staged.layout ? withWhole(promoted, wholeOf(staged)) : promoted;
  const next = keepUnchangedHiddenLayout(state.layout, selectedTab, spec);
  if (!next.maximized || next.layout === state.layout) return next;
  const { maximized: _snapshot, ...normal } = next;
  return normal;
}

export function parseStoredWorkspace(input: unknown, ctx: Ctx): WorkspaceState | null {
  const { spec } = ctx;
  const defaultPreset = presetOf(spec, spec.initialPreset)?.id ?? spec.initialPreset;
  return migrate(input, (id, mode) => {
    const preset = presetOf(spec, id);
    const root = presetRoot(preset, spec.panelIds, spec.primaryId);
    return mode === 'fit' ? { mode, root } : { mode, rows: fitRows(root) };
  }, defaultPreset);
}

/** A record of another step can name a preset this one does not have. Stacked, a step then starts from its own stack preset. */
const withPresetHere = (record: DeclaredRecord, { presets, stackPreset }: WorkspaceSpec) =>
  stackPreset && record.layout.mode === 'stack' && !presets.some(({ id }) => id === record.preset) ? { ...record, preset: stackPreset } : record;

export function restoreWorkspace(input: unknown, ctx: Ctx, origin: 'stored' | 'opened' = 'stored'): { state: WorkspaceState; hasStoredState: boolean } {
  const declared = ctx.spec.awayIds && isDeclaredRecord(input) ? input : null;
  const saved = parseStoredWorkspace(declared ? withPresetHere(declared, ctx.spec) : input, ctx);
  if (!saved) return { state: initializedWorkspace(ctx), hasStoredState: false };
  const state = normalizeWorkspace(saved, ctx, origin);
  return { state: declared ? { ...state, declared: declared.preset } : state, hasStoredState: true };
}

export function readWorkspace(input: unknown, spec: WorkspaceSpec, context: Ctx): WorkspaceState {
  const ctx = context.spec === spec ? context : { ...context, spec };
  return restoreWorkspace(input, ctx).state;
}
