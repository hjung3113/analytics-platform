import { activate, removePanels, type Target } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { CAP, sumWeights } from '../../dock/engine/shares';
import { isStackRowNode, locatePanel, readingOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import { weightFromPercent } from '../../dock/schema';
import { validPreferred } from '../../dock/workspaceGeometry';
import { sameHiddenLayout } from './hiddenLayout';
import { sameProportions } from './placement';
import { allocateStackRows, enteringStackWeights, fitRows, MAX_STORED_ROW_PX, withDeclaredPreferencesSeen } from './rows';
import { intentOf, layoutPanelOrder, reconcileStage, singleGroup } from './stage';
import type { Command, Ctx, Viewport, WorkspacePreset, WorkspaceSpec, WorkspaceState } from './types';

export type ArrangementClass = 'arrange' | 'reset' | 'mode' | 'keep';

const VIEWPORT_FREE: Viewport = { visible: MAX_STORED_ROW_PX, fitBaseline: 0, oneRow: MAX_STORED_ROW_PX };

/** True while the workspace arrangement still follows the declared default (separately from height mode). */
export function followsDefault(state: WorkspaceState): boolean {
  return state.arranged === false;
}

/** Return a copy of `state` without the `arranged` marker or `defaultRevision` stamp (absence means arranged). */
export function stripArranged(state: WorkspaceState): WorkspaceState {
  if (!Object.hasOwn(state, 'arranged') && !Object.hasOwn(state, 'defaultRevision')) return state;
  const { arranged: _arranged, defaultRevision: _defaultRevision, ...rest } = state;
  return rest;
}

/** True when a following state was built from a different revision than the current declaration. */
export function defaultMoved(state: WorkspaceState, spec: WorkspaceSpec): boolean {
  return followsDefault(state)
    && spec.defaultRevision !== undefined
    && state.defaultRevision !== spec.defaultRevision;
}

/** Stamp a legacy following state in memory with `arranged: false` and the spec's revision (if any). */
export function markFollowing(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const { defaultRevision: _old, ...rest } = state;
  return {
    ...rest,
    arranged: false,
    ...(spec.defaultRevision !== undefined ? { defaultRevision: spec.defaultRevision } : {}),
  };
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

/** Single builder for every following state (fresh open, reopen, settle, reset, mode switch, revision, membership). */
export function defaultArrangement(prev: WorkspaceState | null, ctx: Ctx, mode: Layout['mode'], seen?: Layout): WorkspaceState {
  const { spec } = ctx;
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

  const staged = reconcileStage(withDeclaredPreferencesSeen(raw, spec), { ...ctx, viewport: null });
  const allocated = allocateStackRows(staged, ctx, { entering: enteringStackWeights(staged.layout, root) });
  const prevLayout = seen ?? prev?.layout;
  let finalLayout = prevLayout ? carryFrontTabs(prevLayout, allocated.layout) : allocated.layout;
  if (prevLayout) {
    const prevPrimaryFront = locatePanel(prevLayout, spec.primaryId)?.group.active;
    if (!prevPrimaryFront || !locatePanel(finalLayout, prevPrimaryFront)) {
      finalLayout = activate(finalLayout, spec.primaryId);
    }
  }
  const maximized = prev?.maximized && locatePanel(finalLayout, prev.maximized.panelId)
    ? prev.maximized
    : undefined;

  return {
    version: 2,
    preset: allocated.preset,
    layout: finalLayout,
    arranged: false,
    ...(spec.defaultRevision !== undefined ? { defaultRevision: spec.defaultRevision } : {}),
    ...(allocated.panels ? { panels: allocated.panels } : {}),
    ...(allocated.shell ? { shell: allocated.shell } : {}),
    ...(maximized ? { maximized } : {}),
    ...(allocated.preferredSeen ? { preferredSeen: allocated.preferredSeen } : {}),
  };
}

function samePresetNode(node: FreeNode, refNode: FreeNode): boolean {
  if (node === refNode) return true;
  if (node.type === 'group') {
    return refNode.type === 'group'
      && node.panels.length === refNode.panels.length
      && node.panels.every((id, index) => id === refNode.panels[index]);
  }
  if (refNode.type !== 'branch' || node.dir !== refNode.dir) return false;
  if (node.children.length !== refNode.children.length) return false;
  if (!sameProportions(node.sizes, refNode.sizes)) {
    const normNode = declaredWeights({ sizes: node.sizes }, node.children.length);
    const normRef = declaredWeights({ sizes: refNode.sizes }, refNode.children.length);
    if (!normNode || !normRef || !sameProportions(normNode, normRef)) return false;
  }
  return node.children.every((child, index) => {
    const peer = refNode.children[index];
    return peer !== undefined && samePresetNode(child, peer);
  });
}

function sameArrangement(saved: Layout, ref: Layout): boolean {
  if (saved.mode !== ref.mode) return false;
  if (saved.mode === 'fit' && ref.mode === 'fit') {
    return samePresetNode(saved.root, ref.root);
  }
  if (saved.mode !== 'stack' || ref.mode !== 'stack') return false;
  if (saved.rows.length !== ref.rows.length) return false;
  return saved.rows.every((row, index) => {
    const refRow = ref.rows[index];
    if (!refRow || !samePresetNode(row.node, refRow.node)) return false;
    return row.px === undefined || row.px === refRow.px;
  });
}

function restrictLayout(layout: Layout, allowed: ReadonlySet<string>): Layout | null {
  const departed = layoutPanelOrder(layout).filter((id) => !allowed.has(id));
  if (!departed.length) return layout;
  const removed = removePanels(layout, new Set(departed)).layout;
  if (!removed) return null;
  if (removed.mode === 'fit') return removed;
  const rows = removed.rows.flatMap((row) => isStackRowNode(row.node) ? [row] : fitRows(row.node));
  return rows.length ? { mode: 'stack', rows } : null;
}

/**
 * Decide whether an unmarked stored record is provably the default arrangement (D2).
 * Does not depend on the current viewport and never rewrites storage.
 */
export function provablyDefault(saved: WorkspaceState, spec: WorkspaceSpec): boolean {
  const mode = saved.layout.mode;
  if (saved.preset !== defaultPresetId(spec, mode) || hasEvidence(saved)) return false;
  const savedOrder = layoutPanelOrder(saved.layout);
  const savedIds = new Set(savedOrder);
  const free = spec.panelIds.filter((id) => savedIds.has(id));
  const [firstFree] = free;
  if (firstFree === undefined) return false;
  const refSpec: WorkspaceSpec = {
    ...spec,
    panelIds: free,
    primaryId: free.includes(spec.primaryId) ? spec.primaryId : firstFree,
  };
  const ref = defaultArrangement(null, { spec: refSpec, viewport: VIEWPORT_FREE }, mode);
  const restricted = restrictLayout(saved.layout, new Set(free));
  if (!restricted) return false;
  return sameArrangement(restricted, ref.layout);
}

/** Decide how a freshly decoded stored record opens under the current declaration. */
export function openAs(saved: WorkspaceState, spec: WorkspaceSpec): 'restore-following' | 'rebuild' | 'arranged' {
  if (saved.preset !== defaultPresetId(spec, saved.layout.mode) || hasEvidence(saved)) return 'arranged';
  if (followsDefault(saved)) return defaultMoved(saved, spec) ? 'rebuild' : 'restore-following';
  if (!provablyDefault(saved, spec)) return 'arranged';
  const sameSet = samePanelIdSet(layoutPanelOrder(saved.layout), freePanelIds(saved, spec));
  return sameSet || spec.defaultRevision === undefined ? 'restore-following' : 'rebuild';
}

/** True when a following unmeasured Stack state still has the builder's structure (ignoring active tab and row px). */
export function settlesAsBuilt(state: WorkspaceState, ctx: Ctx): boolean {
  return followsDefault(state)
    && state.layout.mode === 'stack'
    && state.layout.rows.every((row) => row.px === undefined)
    && !state.hiddenLayout
    && !state.memory?.away?.length
    && !state.memory?.departures?.length
    && sameHiddenLayout(state.layout, defaultArrangement(state, { ...ctx, viewport: null }, 'stack').layout);
}

export function samePanelIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return set.size === right.length && right.every((id) => set.has(id));
}
