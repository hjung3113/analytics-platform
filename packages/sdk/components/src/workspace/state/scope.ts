import type { Layout } from '../../dock/engine/tree';
import { applyCommand } from './commands';
import { initializedWorkspace, normalizeWorkspace, restoreWorkspace } from './read';
import { carryRowCaps, openingRowCaps, type RowCaps, type RowMove } from './rows';
import type { Command, Ctx, Viewport, WorkspaceState } from './types';

export type ScopeOpening = Readonly<{ state: WorkspaceState; hasStoredState: boolean }>;

/** Settles row heights once, preserving any edit made before the first measurement. */
export function settleViewport(state: WorkspaceState, opened: ScopeOpening, ctx: Ctx): WorkspaceState {
  if (opened.hasStoredState) return applyCommand(state, { type: 'restoreRows' }, ctx);
  return state === opened.state ? initializedWorkspace(ctx) : applyCommand(state, { type: 'measure' }, ctx);
}

type RowProjection = Readonly<{ state: WorkspaceState; caps: RowCaps | null }>;

export function settleOpeningRows(
  current: WorkspaceState,
  opened: ScopeOpening,
  ctx: Ctx & { viewport: Viewport },
  switched: RowCaps | null = null,
): RowProjection & { opened: ScopeOpening } {
  const state = settleViewport(current, opened, ctx);
  const untouched = current === opened.state;
  const opening = untouched || !opened.hasStoredState ? state : settleViewport(opened.state, opened, ctx);
  // An opening in Fit has no rows of its own to cap: only a later switch into Stack did.
  const [caps, from] = opened.state.layout.mode !== 'stack' ? [switched, current.layout]
    : [opened.hasStoredState ? openingRowCaps(opening.layout, ctx.viewport.visible) : null, opening.layout];
  return {
    state,
    opened: untouched ? { ...opened, state } : opened,
    caps: carryRowCaps(caps, from, state.layout, ctx.spec),
  };
}

export function reconcileWorkspaceDeclaration(previous: RowProjection, ctx: Ctx, seen?: Layout): RowProjection {
  const state = normalizeWorkspace(previous.state, ctx, 'live', seen);
  const caps = carryRowCaps(previous.caps, previous.state.layout, state.layout, ctx.spec);
  return { state, caps };
}

export function applyWorkspaceCommands(
  previous: RowProjection,
  commands: readonly Command[],
  ctx: Ctx,
  /** Called for each command that changed the state. A projection leaves it out. */
  onAccepted?: (command: Command) => void,
): RowProjection {
  let move: RowMove | undefined;
  const onRowMove = previous.caps ? (edit: RowMove) => { move = edit; } : undefined;
  const state = commands.reduce((state, command) => {
    const next = applyCommand(state, command, ctx, onRowMove);
    if (next !== state) onAccepted?.(command);
    return next;
  }, previous.state);
  // A switch into Stack draws a row kept taller than the visible area at that height; the stored height stays.
  if (previous.state.layout.mode === 'fit' && state.layout.mode === 'stack') {
    return { state, caps: ctx.viewport ? openingRowCaps(state.layout, ctx.viewport.visible) : null };
  }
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
