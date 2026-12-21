import type { Layout } from '../../dock/engine/tree';
import { applyCommand } from './commands';
import { buildDefault, followStatus } from './follow';
import { normalizeWorkspace, openWorkspace, settle, type ScopeOpening } from './read';
import { carryRowCaps, openingRowCaps, type RowCaps, type RowMove } from './rows';
import type { Command, Ctx, Viewport, WorkspaceState } from './types';

export type { ScopeOpening };

/** Settles row heights once, preserving any edit made before the first measurement. */
export function settleViewport(state: WorkspaceState, opened: ScopeOpening, ctx: Ctx): WorkspaceState {
  if (!ctx.viewport) return state;
  return settle(state, opened, { spec: ctx.spec, viewport: ctx.viewport });
}

type RowProjection = Readonly<{ state: WorkspaceState; caps: RowCaps | null }>;

export function settleOpeningRows(
  current: WorkspaceState,
  opened: ScopeOpening,
  ctx: Ctx & { viewport: Viewport },
): RowProjection & { opened: ScopeOpening } {
  const state = settle(current, opened, ctx);
  const untouched = current === opened.state;
  const opening = untouched || !opened.hasStoredState ? state : settle(opened.state, opened, ctx);
  const caps = opened.hasStoredState ? openingRowCaps(opening.layout, ctx.viewport.visible) : null;
  return {
    state,
    opened: untouched ? { ...opened, state, settled: true } : { ...opened, settled: true },
    caps: carryRowCaps(caps, opening.layout, state.layout, ctx.spec),
  };
}

export function reconcileWorkspaceDeclaration(
  previous: RowProjection,
  ctx: Ctx,
  seen?: Layout,
): RowProjection & { rebuilt: boolean } {
  if (followStatus(previous.state, ctx.spec) === 'moved') {
    return {
      state: buildDefault(previous.state, ctx, previous.state.layout.mode, { fronts: seen ?? previous.state.layout }),
      caps: null,
      rebuilt: true,
    };
  }
  const state = normalizeWorkspace(previous.state, ctx, 'live', seen);
  const caps = carryRowCaps(previous.caps, previous.state.layout, state.layout, ctx.spec);
  return { state, caps, rebuilt: false };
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
  return openWorkspace(input, ctx);
}
