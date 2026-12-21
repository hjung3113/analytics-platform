import type { Layout } from '../../dock/engine/tree';
import { applyCommand } from './commands';
import { defaultArrangement, followsDefault, freePanelIds, samePanelIdSet } from './follow';
import { normalizeWorkspace, restoreWorkspace } from './read';
import { carryRowCaps, openingRowCaps, type RowCaps, type RowMove } from './rows';
import { layoutPanelOrder } from './stage';
import type { Command, Ctx, Viewport, WorkspaceState } from './types';

export type ScopeOpening = Readonly<{ state: WorkspaceState; hasStoredState: boolean }>;

/** Settles row heights once, preserving any edit made before the first measurement. */
export function settleViewport(state: WorkspaceState, opened: ScopeOpening, ctx: Ctx): WorkspaceState {
  if (followsDefault(state)) return defaultArrangement(state, ctx, state.layout.mode);
  return applyCommand(state, { type: opened.hasStoredState ? 'restoreRows' : 'measure' }, ctx);
}

type RowProjection = Readonly<{ state: WorkspaceState; caps: RowCaps | null }>;

export function settleOpeningRows(
  current: WorkspaceState,
  opened: ScopeOpening,
  ctx: Ctx & { viewport: Viewport },
): RowProjection & { opened: ScopeOpening } {
  const state = settleViewport(current, opened, ctx);
  const untouched = current === opened.state;
  const opening = untouched || !opened.hasStoredState ? state : settleViewport(opened.state, opened, ctx);
  const caps = opened.hasStoredState ? openingRowCaps(opening.layout, ctx.viewport.visible) : null;
  return {
    state,
    opened: untouched ? { ...opened, state } : opened,
    caps: carryRowCaps(caps, opening.layout, state.layout, ctx.spec),
  };
}

export function reconcileWorkspaceDeclaration(
  previous: RowProjection,
  ctx: Ctx,
  seen?: Layout,
  options?: { revisionChanged?: boolean; declaredIds?: readonly string[] },
): RowProjection {
  const declaredChanged = options?.declaredIds !== undefined && !samePanelIdSet(options.declaredIds, ctx.spec.panelIds);
  const freeChanged = !samePanelIdSet(layoutPanelOrder(previous.state.layout), freePanelIds(previous.state, ctx.spec));
  if (followsDefault(previous.state) && (options?.revisionChanged || declaredChanged || freeChanged)) {
    return { state: defaultArrangement(previous.state, ctx, previous.state.layout.mode, seen), caps: null };
  }
  const state = normalizeWorkspace(previous.state, ctx, 'live', seen);
  const caps = carryRowCaps(previous.caps, previous.state.layout, state.layout, ctx.spec);
  return { state, caps };
}

export function applyWorkspaceCommands(
  previous: RowProjection,
  commands: readonly Command[],
  ctx: Ctx,
): RowProjection {
  let move: RowMove | undefined;
  const onRowMove = previous.caps ? (edit: RowMove) => { move = edit; } : undefined;
  const state = commands.reduce((state, command) => applyCommand(state, command, ctx, onRowMove), previous.state);
  if (!previous.caps) return state === previous.state ? previous : { state, caps: null };
  const resize = commands.find(command => command.type === 'resizeRow'
    || (command.type === 'engineEdit' && command.edit.kind === 'resizeRow'));
  const resized = resize?.type === 'resizeRow' ? resize.index
    : resize?.type === 'engineEdit' && resize.edit.kind === 'resizeRow' ? resize.edit.index : undefined;
  if (state === previous.state && resized === undefined) return previous;
  const replacesRows = commands.some(command => command.type === 'preset' || command.type === 'reset');
  const caps = replacesRows ? null : carryRowCaps(previous.caps, previous.state.layout, state.layout, ctx.spec, { resized, move });
  return { state, caps };
}

// A local command creates the first token for an opening. Declaration changes
// that alter its preference renew the token. A save and departure share it.
export type LocalEdit = { consumed: boolean };

export function filterScopedPreferredSeen(state: WorkspaceState, declaredIds: readonly string[]): WorkspaceState {
  const { preferredSeen, ...rest } = state;
  const visiblePrefs = preferredSeen && Object.fromEntries(Object.entries(preferredSeen).filter(([id]) => declaredIds.includes(id)));
  return { ...rest, ...(visiblePrefs && Object.keys(visiblePrefs).length ? { preferredSeen: visiblePrefs } : {}) };
}

export function owedPreference(state: WorkspaceState, scope: string | null, declaredIds: readonly string[]): WorkspaceState {
  return scope === null ? state : filterScopedPreferredSeen(state, declaredIds);
}

export function isFitDrop(state: WorkspaceState, commands: readonly Command[]): boolean {
  return state.layout.mode === 'fit'
    && commands.length === 1
    && commands[0]?.type === 'engineEdit'
    && commands[0].edit.kind === 'drop'
    && !('below' in commands[0].edit.target);
}

/** Opens the incoming scope over the provided stored input. */
export function openScope(ctx: Ctx, input: unknown): ScopeOpening {
  return restoreWorkspace(input, ctx);
}
