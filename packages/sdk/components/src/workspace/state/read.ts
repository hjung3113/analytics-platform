import { CAP, sumWeights } from '../../dock/engine/shares';
import { activate } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { isStackRowNode, locatePanel, panelOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import { weightFromPercent } from '../../dock/schema';
import { validPreferred } from '../../dock/workspaceGeometry';
import { keepUnchangedHiddenLayout } from './hiddenLayout';
import { migrate } from './migrate';
import { allocateStackRows, enteringStackWeights, fitRows, withDeclaredPreferencesSeen } from './rows';
import { layoutPanelOrder, reconcileStage, singleGroup } from './stage';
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
  keepUndeclared?: { except: ReadonlySet<string> },
): WorkspaceState {
  const { spec } = ctx;
  const preset = presetOf(spec, state.preset)?.id ?? spec.initialPreset;
  const layout = repairedLayout(state.layout);
  if (!layout) return initializedWorkspace(ctx, { mode: state.layout.mode, presetId: preset });
  const known = new Set(spec.panelIds);
  const selected = state.panels && Object.entries(state.panels).filter(([id, intent]) =>
    (known.has(id) || spec.awayIds?.has(id) || (keepUndeclared !== undefined && !keepUndeclared.except.has(id)))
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
  const stageKnown = keepUndeclared
    ? new Set([...known, ...layoutPanelOrder(layout).filter(id => !keepUndeclared.except.has(id))])
    : known;
  const staged = reconcileStage(repaired, ctx, stageKnown, origin);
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

export function restoreWorkspace(input: unknown, ctx: Ctx): { state: WorkspaceState; hasStoredState: boolean } {
  const saved = parseStoredWorkspace(input, ctx);
  if (!saved) return { state: initializedWorkspace(ctx), hasStoredState: false };
  return { state: normalizeWorkspace(saved, ctx, 'stored'), hasStoredState: true };
}

export function readWorkspace(input: unknown, spec: WorkspaceSpec, context: Ctx): WorkspaceState {
  const ctx = context.spec === spec ? context : { ...context, spec };
  return restoreWorkspace(input, ctx).state;
}
