import { activate } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { isStackRowNode, locatePanel, panelOrder, type Layout } from '../../dock/engine/tree';
import { defaultArrangement, defaultPresetId, followsDefault, presetOf, presetRoot, resolvesAsFollowing, stripArranged } from './follow';
import { keepUnchangedHiddenLayout } from './hiddenLayout';
import { migrate } from './migrate';
import { allocateStackRows, enteringStackWeights, fitRows, withDeclaredPreferencesSeen } from './rows';
import { reconcileStage } from './stage';
import type { Ctx, RowHeightOrigin, WorkspaceSpec, WorkspaceState } from './types';

export { presetOf, presetRoot };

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
  if (presetId === undefined || presetId === defaultPresetId(spec, mode)) {
    return defaultArrangement(null, ctx, mode);
  }
  const preset = presetOf(spec, presetId);
  const root = presetRoot(preset, spec.panelIds, spec.primaryId);
  const raw: WorkspaceState = {
    version: 2, preset: preset?.id ?? spec.initialPreset,
    layout: mode === 'stack' ? { mode: 'stack', rows: fitRows(root) } : { mode: 'fit', root },
    ...(spec.features?.corners ? { shell: { align: spec.features.corners } } : {}),
  };
  const stage = reconcileStage(withDeclaredPreferencesSeen(raw, spec), { ...ctx, viewport: null });
  return allocateStackRows(stage, ctx, { entering: enteringStackWeights(stage.layout, root) });
}

/** `seen` is the layout the user was reading, when the caller has already taken panels out of `state`. */
export function normalizeWorkspace(
  state: WorkspaceState,
  ctx: Ctx,
  origin: RowHeightOrigin = 'live',
  seen?: Layout,
): WorkspaceState {
  const { spec } = ctx;
  const preset = presetOf(spec, state.preset)?.id ?? spec.initialPreset;
  const layout = repairedLayout(state.layout);
  if (!layout) return initializedWorkspace(ctx, { mode: state.layout.mode, presetId: preset });
  const known = new Set(spec.panelIds);
  const selected = state.panels && Object.entries(state.panels).filter(([id, intent]) =>
    (known.has(id) || spec.awayIds?.has(id))
      && id !== spec.primaryId
      && (intent.place.at !== 'free' || intent.edge || intent.slot || intent.home));
  const panels = selected?.length === Object.keys(state.panels ?? {}).length ? state.panels
    : selected?.length ? Object.fromEntries(selected) : undefined;

  let repaired = layout === state.layout && preset === state.preset && panels === state.panels
    ? state : { ...state, layout, preset };
  if (panels !== state.panels) {
    const { panels: _old, ...base } = repaired;
    repaired = panels ? { ...base, panels } : base;
  }
  const staged = reconcileStage(repaired, ctx, known, origin);
  // The primary comes to the front when the layout did not hold it (new, returning or put away) or when the front tab
  // of its group left here. Otherwise the user's tab stays.
  const front = locatePanel(seen ?? layout, spec.primaryId)?.group.active;
  const selectedTab = front && locatePanel(staged.layout, front) ? staged : { ...staged, layout: activate(staged.layout, spec.primaryId) };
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

function sameOptionalRecord<T>(left: T | undefined, right: T | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameState(left: WorkspaceState, right: WorkspaceState): boolean {
  return left.version === right.version
    && left.preset === right.preset
    && followsDefault(left) === followsDefault(right)
    && sameOptionalRecord(left.layout, right.layout)
    && sameOptionalRecord(left.panels, right.panels)
    && sameOptionalRecord(left.shell, right.shell)
    && sameOptionalRecord(left.maximized, right.maximized)
    && sameOptionalRecord(left.memory, right.memory)
    && sameOptionalRecord(left.sharedRows, right.sharedRows)
    && sameOptionalRecord(left.preferredSeen, right.preferredSeen)
    && sameOptionalRecord(left.hiddenLayout, right.hiddenLayout);
}

export function restoreWorkspace(
  input: unknown,
  ctx: Ctx,
): { state: WorkspaceState; hasStoredState: boolean } {
  const saved = parseStoredWorkspace(input, ctx);
  if (!saved) return { state: defaultArrangement(null, ctx, ctx.spec.initialMode ?? 'stack'), hasStoredState: false };
  if (resolvesAsFollowing(saved, ctx.spec)) {
    const rebuilt = defaultArrangement(saved, ctx, saved.layout.mode);
    return {
      state: followsDefault(saved) && sameState(saved, rebuilt) ? saved : rebuilt,
      hasStoredState: true,
    };
  }
  return {
    state: normalizeWorkspace(stripArranged(saved), ctx, 'stored'),
    hasStoredState: true,
  };
}

export function readWorkspace(input: unknown, spec: WorkspaceSpec, context: Ctx): WorkspaceState {
  const ctx = context.spec === spec ? context : { ...context, spec };
  return restoreWorkspace(input, ctx).state;
}
