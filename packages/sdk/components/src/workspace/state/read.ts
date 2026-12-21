import { activate } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { isStackRowNode, locatePanel, panelOrder, type Layout } from '../../dock/engine/tree';
import { asArranged, buildCold, buildDefault, defaultPresetId, defaultRowWeights, followStatus, markFollowing, presetOf, presetRoot } from './follow';
import { keepUnchangedHiddenLayout } from './hiddenLayout';
import { migrate } from './migrate';
import { allocateStackRows, enteringStackWeights, fitRows, withDeclaredPreferencesSeen } from './rows';
import { reconcileStage } from './stage';
import type { Ctx, RowHeightOrigin, Viewport, WorkspaceSpec, WorkspaceState } from './types';

export { presetOf, presetRoot };

export type ScopeOpening = Readonly<{
  state: WorkspaceState;
  hasStoredState: boolean;
  built: boolean;
  legacy: boolean;
  settled: boolean;
}>;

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
    return buildDefault(null, ctx, mode, { fronts: null });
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

/** Settle Stack row heights once; only an untouched freshly built opening gets declared preset weights. */
export function settle(current: WorkspaceState, opening: ScopeOpening, ctx: Ctx & { viewport: Viewport }): WorkspaceState {
  if (current.layout.mode !== 'stack') return current;
  const asBuilt = opening.built && current === opening.state;
  return allocateStackRows(current, ctx, asBuilt ? { entering: defaultRowWeights(current, ctx.spec) } : undefined);
}

function settleOpening(cold: ScopeOpening, ctx: Ctx & { viewport: Viewport }): ScopeOpening {
  if (cold.state.layout.mode !== 'stack') return cold;
  const state = settle(cold.state, cold, ctx);
  return { ...cold, state, settled: true };
}

function resolve(saved: WorkspaceState | null, spec: WorkspaceSpec): ScopeOpening {
  if (!saved) {
    return {
      state: buildCold(null, spec, spec.initialMode ?? 'stack', { fronts: null }),
      hasStoredState: false,
      built: true,
      legacy: false,
      settled: false,
    };
  }
  const legacy = typeof saved.arranged !== 'boolean';
  switch (followStatus(saved, spec)) {
    case 'moved':
      return {
        state: buildCold(saved, spec, saved.layout.mode, { fronts: saved.layout }),
        hasStoredState: true,
        built: true,
        legacy,
        settled: false,
      };
    case 'current':
      return {
        state: markFollowing(normalizeWorkspace(saved, { spec, viewport: null }, 'stored'), spec),
        hasStoredState: true,
        built: false,
        legacy,
        settled: false,
      };
    case 'arranged':
      return {
        state: asArranged(normalizeWorkspace(saved, { spec, viewport: null }, 'stored')),
        hasStoredState: true,
        built: false,
        legacy,
        settled: false,
      };
  }
}

/** Single opening path: resolves cold first, then settles if a viewport is available. */
export function openWorkspace(input: unknown, ctx: Ctx): ScopeOpening {
  const cold = resolve(parseStoredWorkspace(input, ctx), ctx.spec);
  return ctx.viewport ? settleOpening(cold, { spec: ctx.spec, viewport: ctx.viewport }) : cold;
}

export function readWorkspace(input: unknown, spec: WorkspaceSpec, context: Ctx): WorkspaceState {
  const ctx = context.spec === spec ? context : { ...context, spec };
  return openWorkspace(input, ctx).state;
}
