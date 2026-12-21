import { CAP, sumWeights } from '../../dock/engine/shares';
import { activate } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { isStackRowNode, locatePanel, panelOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import { roundDockInput, weightFromPercent } from '../../dock/schema';
import { validPreferred } from '../../dock/workspaceGeometry';
import { keepUnchangedHiddenLayout } from './hiddenLayout';
import { migrate } from './migrate';
import { sameGeometry, sameProportions } from './placement';
import { allocateStackRows, enteringStackWeights, fitRows, withDeclaredPreferencesSeen } from './rows';
import { reconcileStage, singleGroup } from './stage';
import type { Ctx, RowHeightOrigin, WorkspacePreset, WorkspaceSpec, WorkspaceState } from './types';

function declaredWeights(branch: Record<string, unknown>, count: number): number[] | undefined {
  const { sizes } = branch;
  if (!Array.isArray(sizes) || sizes.length !== count) return undefined;
  let largest = 0;
  for (const size of sizes) {
    if (!validPreferred(size)) return undefined;
    largest = Math.max(largest, size);
  }
  const scaled = sizes.map(size => size / largest);
  const total = scaled.reduce((sum, size) => sum + size, 0);
  for (const [index, size] of scaled.entries()) {
    const share = size / total * 100;
    if (share === 0) return undefined;
    scaled[index] = weightFromPercent(share);
  }
  return sumWeights(scaled) <= CAP ? scaled : undefined;
}

/** Strict geometry equality that also matches raw preset sizes after `declaredWeights` rounding. */
export function samePresetGeometry(node: FreeNode, presetNode: FreeNode): boolean {
  if (sameGeometry(node, presetNode)) return true;
  if (node.type !== 'branch' || presetNode.type !== 'branch' || node.dir !== presetNode.dir) return false;
  if (node.children.length !== presetNode.children.length) return false;
  const weights = sameProportions(node.sizes, presetNode.sizes)
    ? node.sizes
    : declaredWeights({ sizes: node.sizes }, node.children.length);
  if (!weights || !sameProportions(weights, presetNode.sizes)) return false;
  return node.children.every((child, index) => {
    const peer = presetNode.children[index];
    return peer !== undefined && samePresetGeometry(child, peer);
  });
}

export function presetRoot(preset: WorkspacePreset | undefined, ids: readonly string[], fallback: string): FreeNode {
  try {
    return normalizeTree(preset?.layout, new Set(ids), declaredWeights) ?? singleGroup(fallback);
  } catch {
    // A malformed preset falls back to the primary group. The stage places the other panels.
    return singleGroup(fallback);
  }
}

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

export function presetOf(spec: WorkspaceSpec, id: string): WorkspacePreset | undefined {
  return spec.presets.find((preset) => preset.id === id)
    ?? spec.presets.find((preset) => preset.id === spec.initialPreset)
    ?? spec.presets[0];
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

export function isArranged(state: WorkspaceState, spec?: WorkspaceSpec): boolean {
  if (state.arranged === false) return false;
  if (state.arranged === true) return true;
  return spec ? hasStoredUserArrangement(state, spec) : false;
}

/**
 * Classifies an old v2 record that omits `arranged`:
 * "arranged" when it carries user geometry or arrangement intent (non-default preset, non-free panel intent,
 * drag/move memory, shared-row dimensions, hidden undo record, or geometry/tab order/row height differing from
 * the mode's declared preset); "default" otherwise.
 */
export function hasStoredUserArrangement(saved: WorkspaceState, spec: WorkspaceSpec): boolean {
  if (saved.panels && Object.values(saved.panels).some(intent => intent.place.at !== 'free')) return true;
  if (saved.memory?.marked?.length || saved.memory?.receivers) return true;
  if (saved.sharedRows && Object.keys(saved.sharedRows).length > 0) return true;
  if (saved.hiddenLayout) return true;
  const modePresetId = presetOf(spec, saved.layout.mode === 'stack' ? spec.stackPreset ?? spec.initialPreset : spec.initialPreset)?.id
    ?? spec.initialPreset;
  if (saved.preset !== modePresetId) return true;
  const expected = presetRoot(presetOf(spec, modePresetId), spec.panelIds, spec.primaryId);
  if (saved.layout.mode === 'fit') return !samePresetGeometry(saved.layout.root, expected);
  const expectedRows = fitRows(expected);
  if (saved.layout.rows.length !== expectedRows.length) return true;
  return saved.layout.rows.some((row, index) => {
    const expectedRow = expectedRows[index];
    if (!expectedRow || !samePresetGeometry(row.node, expectedRow.node)) return true;
    if (row.px !== undefined) {
      const preferred = spec.rowPreferred?.(row.node);
      if (!validPreferred(preferred) || row.px !== roundDockInput(preferred)) return true;
    }
    return false;
  });
}

export function restoreWorkspace(
  input: unknown,
  ctx: Ctx,
  options?: { classify?: boolean },
): { state: WorkspaceState; hasStoredState: boolean; arranged?: boolean } {
  const saved = parseStoredWorkspace(input, ctx);
  if (!saved) return { state: initializedWorkspace(ctx), hasStoredState: false, arranged: false };
  const hasNonFree = saved.panels !== undefined && Object.values(saved.panels).some(intent => intent.place.at !== 'free');
  if (saved.arranged === false && !hasNonFree) {
    return {
      state: { ...initializedWorkspace(ctx, { mode: saved.layout.mode }), arranged: false },
      hasStoredState: true,
      arranged: false,
    };
  }
  const arranged = options?.classify === false ? undefined : saved.arranged ?? hasStoredUserArrangement(saved, ctx.spec);
  return {
    state: normalizeWorkspace(saved, ctx, 'stored'),
    hasStoredState: true,
    ...(arranged !== undefined ? { arranged } : {}),
  };
}

export function readWorkspace(input: unknown, spec: WorkspaceSpec, context: Ctx): WorkspaceState {
  const ctx = context.spec === spec ? context : { ...context, spec };
  return restoreWorkspace(input, ctx, { classify: false }).state;
}
