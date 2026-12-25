import type { Layout } from '../../dock/engine/tree';
import { applyCommand } from './commands';
import { initializedWorkspace, normalizeWorkspace, readWorkspace, restoreWorkspace } from './read';
import { awaitsViewport, limitOpenedRows, resolveRowLimits } from './rows';
import type { Command, Ctx, Viewport, WorkspaceState } from './types';

export type ScopeOpening = Readonly<{ state: WorkspaceState; hasStoredState: boolean }>;
type Opened = Readonly<{ state: WorkspaceState; opened: ScopeOpening }>;

/** Gives the rows of an opening the heights that need the area. An edit made before it was known stays. */
export function settleViewport(state: WorkspaceState, opened: ScopeOpening, ctx: Ctx): WorkspaceState {
  if (opened.hasStoredState) return applyCommand(state, { type: 'restoreRows' }, ctx);
  return state === opened.state ? initializedWorkspace(ctx) : applyCommand(state, { type: 'measure' }, ctx);
}

/**
 * What waited for the area once the workspace sees it, after an opening, a declaration, a reset or a new default layout alike. The same `state` when
 * nothing waits. It is no edit.
 */
export function settleWaitingRows({ state, opened }: Opened, ctx: Ctx & { viewport: Viewport }): Opened {
  if (!awaitsViewport(state, ctx.spec)) return { state, opened };
  const unsized = state.layout.mode === 'stack' && state.layout.rows.some(({ px }) => px === undefined);
  const next = resolveRowLimits(unsized ? settleViewport(state, opened, ctx) : state, ctx.viewport);
  return { state: next, opened: state === opened.state ? { ...opened, state: next } : opened };
}

/**
 * The state after the menu declared other panels, heights or a new default layout. An arrangement nobody touched opens anew from the new
 * default. `seen` is the layout the person was reading.
 */
export function reconcileWorkspaceDeclaration({ state, opened }: Opened, { followsDefault, seen }: { followsDefault: boolean; seen: Layout }, ctx: Ctx): Opened {
  if (!followsDefault) return { state: normalizeWorkspace(state, ctx, 'live', seen), opened };
  const next = readWorkspace(null, ctx.spec, ctx);
  return { state: next, opened: { ...opened, state: next } };
}

export const applyWorkspaceCommands = (state: WorkspaceState, commands: readonly Command[], ctx: Ctx): WorkspaceState =>
  commands.reduce((current, command) => applyCommand(current, command, ctx), state);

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
  const { state, hasStoredState } = restoreWorkspace(input, ctx, 'opened');
  return { state: hasStoredState ? limitOpenedRows(state, ctx) : state, hasStoredState };
}
