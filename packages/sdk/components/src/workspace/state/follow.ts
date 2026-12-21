import { activate, type Target } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { CAP, sumWeights } from '../../dock/engine/shares';
import { locatePanel, readingOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import { weightFromPercent } from '../../dock/schema';
import { validPreferred } from '../../dock/workspaceGeometry';
import { allocateStackRows, enteringStackWeights, fitRows, withDeclaredPreferencesSeen } from './rows';
import { intentOf, reconcileStage, singleGroup } from './stage';
import type { Command, Ctx, WorkspacePreset, WorkspaceSpec, WorkspaceState } from './types';

export type ArrangementClass = 'arrange' | 'reset' | 'mode' | 'keep';
export type FollowStatus = 'arranged' | 'current' | 'moved';
export type Carry = { fronts: Layout | null };

/** Mark a state as arranged by the user and drop any default revision stamp. */
export function asArranged(state: WorkspaceState): WorkspaceState {
  if (state.arranged === true && !Object.hasOwn(state, 'defaultRevision')) return state;
  const { defaultRevision: _defaultRevision, ...rest } = state;
  return { ...rest, arranged: true };
}

/** Stamp a following state with `arranged: false` and the spec's revision (if any). */
export function markFollowing(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  if (state.arranged === false && state.defaultRevision === spec.defaultRevision) return state;
  const { defaultRevision: _old, ...rest } = state;
  return {
    ...rest,
    arranged: false,
    ...(spec.defaultRevision !== undefined ? { defaultRevision: spec.defaultRevision } : {}),
  };
}

/**
 * Single classifier for whether a workspace state is arranged, following the current default,
 * or following a moved default. Never consults geometry. Records without a written boolean
 * `arranged` marker (written before #4443) are arranged.
 */
export function followStatus(state: WorkspaceState, spec: WorkspaceSpec): FollowStatus {
  if (state.arranged === false) {
    const sameDefault = state.preset === defaultPresetId(spec, state.layout.mode)
      && state.defaultRevision === spec.defaultRevision;
    return sameDefault ? 'current' : 'moved';
  }
  return 'arranged';
}

export function presetOf(spec: WorkspaceSpec, id: string): WorkspacePreset | undefined {
  return spec.presets.find((preset) => preset.id === id)
    ?? spec.presets.find((preset) => preset.id === spec.initialPreset)
    ?? spec.presets[0];
}

export function defaultPresetId(spec: WorkspaceSpec, mode: Layout['mode']): string {
  const id = mode === 'stack' ? spec.stackPreset ?? spec.initialPreset : spec.initialPreset;
  return presetOf(spec, id)?.id ?? spec.initialPreset;
}

export function declaredWeights(branch: Record<string, unknown>, count: number): number[] | undefined {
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

/** True when a drop lands on the centre of the panel(s)' own group without reordering tabs (degenerates to activation). */
export function isOwnGroupCenterDrop(layout: Layout, ids: readonly string[], target: Target, tabIndex?: number): boolean {
  if (!('panelId' in target) || target.position !== 'center' || tabIndex !== undefined) return false;
  const destination = locatePanel(layout, target.panelId);
  return destination !== undefined && ids.every((id) => destination.group.panels.includes(id));
}

function assertNever(value: never): never {
  throw new Error(`workspace: unclassified command ${JSON.stringify(value)}`);
}

/** Classify a command strictly by kind, never by diffing geometry before and after. */
export function classify(command: Command, state: WorkspaceState): ArrangementClass {
  switch (command.type) {
    case 'resizeRow':
    case 'moveBelow':
    case 'preset':
      return 'arrange';
    case 'move':
    case 'split':
      return isOwnGroupCenterDrop(state.layout, [command.panelId], command.target) ? 'keep' : 'arrange';
    case 'engineEdit': {
      const { edit } = command;
      switch (edit.kind) {
        case 'resize':
        case 'resizeBoundary':
        case 'resizeRow':
        case 'structure':
          return 'arrange';
        case 'drop':
          return isOwnGroupCenterDrop(state.layout, edit.panels, edit.target, edit.tabIndex) ? 'keep' : 'arrange';
        case 'activate':
        case 'float':
          return 'keep';
        default:
          return assertNever(edit);
      }
    }
    case 'reset':
      return 'reset';
    case 'mode':
      return 'mode';
    case 'hide':
    case 'show':
    case 'pinOpen':
    case 'dock':
    case 'dockEdge':
    case 'collapse':
    case 'peek':
    case 'dismiss':
    case 'float':
    case 'popout':
    case 'popin':
    case 'delete':
    case 'stage':
    case 'activate':
    case 'moveFloat':
    case 'maximize':
    case 'restore':
    case 'resizeEdge':
    case 'align':
    case 'measure':
    case 'constraints':
    case 'restoreRows':
      return 'keep';
    default:
      return assertNever(command);
  }
}

/** True when a record carries explicit arrangement evidence that forbids default-following. */
export function hasEvidence(state: WorkspaceState): boolean {
  if (state.memory?.marked?.length) return true;
  if (state.memory?.receivers && Object.keys(state.memory.receivers).length > 0) return true;
  if (state.sharedRows && Object.values(state.sharedRows).some((row) =>
    row.height !== undefined || row.share !== undefined || row.widths !== undefined)) return true;
  return false;
}

/**
 * Carry front tabs across a default rebuild (D5):
 * for each rebuilt group whose declared front panel is `d`, if the previous group that contained `d`
 * had a front panel that is still in the rebuilt group, keep that panel in front; otherwise keep `d`.
 */
function carryFrontTabs(prevLayout: Layout, nextLayout: Layout): Layout {
  const groups = nextLayout.mode === 'fit'
    ? readingOrder(nextLayout.root)
    : nextLayout.rows.flatMap(({ node }) => readingOrder(node));
  let layout = nextLayout;
  for (const group of groups) {
    const declaredFront = group.active;
    const prevMatch = locatePanel(prevLayout, declaredFront);
    if (!prevMatch) continue;
    const prevFront = prevMatch.group.active;
    if (prevFront !== declaredFront && group.panels.includes(prevFront)) {
      layout = activate(layout, prevFront);
    }
  }
  return layout;
}

export function freePanelIds(state: WorkspaceState | null, spec: WorkspaceSpec): string[] {
  return spec.panelIds.filter((panelId) =>
    panelId === spec.primaryId || !state || (intentOf(state, panelId)?.place.at ?? 'free') === 'free');
}

/** Declared column weights for a built Stack state when every preset track maps to a destination row. */
export function defaultRowWeights(state: WorkspaceState, spec: WorkspaceSpec): number[] | undefined {
  if (state.layout.mode !== 'stack') return undefined;
  const preset = presetOf(spec, defaultPresetId(spec, 'stack'));
  const root = presetRoot(preset, freePanelIds(state, spec), spec.primaryId);
  return enteringStackWeights(state.layout, root);
}

/** Settle a freshly built Stack state using its declared preset row weights. */
export function settleBuilt(state: WorkspaceState, ctx: Ctx): WorkspaceState {
  if (!ctx.viewport || state.layout.mode !== 'stack') return state;
  return allocateStackRows(state, ctx, { entering: defaultRowWeights(state, ctx.spec) });
}

/** Build a following state without measuring a viewport (rows have no `px`). */
export function buildCold(
  prev: WorkspaceState | null,
  spec: WorkspaceSpec,
  mode: Layout['mode'],
  carry: Carry,
): WorkspaceState {
  const presetId = defaultPresetId(spec, mode);
  const preset = presetOf(spec, presetId);
  const free = freePanelIds(prev, spec);
  const root = presetRoot(preset, free, spec.primaryId);
  const layout: Layout = mode === 'stack' ? { mode: 'stack', rows: fitRows(root) } : { mode: 'fit', root };

  const known = new Set(spec.panelIds);
  const carriedPanels = prev?.panels
    ? Object.entries(prev.panels).filter(([id, intent]) =>
        (known.has(id) || spec.awayIds?.has(id))
          && id !== spec.primaryId
          && (intent.place.at !== 'free' || intent.edge || intent.slot || intent.home))
    : undefined;
  const panels = carriedPanels?.length ? Object.fromEntries(carriedPanels) : undefined;
  const shell = prev?.shell ?? (spec.features?.corners ? { align: spec.features.corners } : undefined);
  const preferredSeen = prev?.preferredSeen;

  const raw: WorkspaceState = {
    version: 2,
    preset: preset?.id ?? presetId,
    layout,
    ...(panels ? { panels } : {}),
    ...(shell ? { shell } : {}),
    ...(preferredSeen ? { preferredSeen } : {}),
  };

  const staged = reconcileStage(withDeclaredPreferencesSeen(raw, spec), { spec, viewport: null });
  const finalLayout = carry.fronts ? carryFrontTabs(carry.fronts, staged.layout) : staged.layout;
  const maximized = prev?.maximized && locatePanel(finalLayout, prev.maximized.panelId)
    ? prev.maximized
    : undefined;

  return {
    version: 2,
    preset: staged.preset,
    layout: finalLayout,
    arranged: false,
    ...(spec.defaultRevision !== undefined ? { defaultRevision: spec.defaultRevision } : {}),
    ...(staged.panels ? { panels: staged.panels } : {}),
    ...(staged.shell ? { shell: staged.shell } : {}),
    ...(maximized ? { maximized } : {}),
    ...(staged.preferredSeen ? { preferredSeen: staged.preferredSeen } : {}),
  };
}

/** Single builder for every following state; warm build is `settleBuilt(buildCold(...), ctx)`. */
export function buildDefault(
  prev: WorkspaceState | null,
  ctx: Ctx,
  mode: Layout['mode'],
  carry: Carry,
): WorkspaceState {
  const cold = buildCold(prev, ctx.spec, mode, carry);
  return ctx.viewport ? settleBuilt(cold, ctx) : cold;
}
