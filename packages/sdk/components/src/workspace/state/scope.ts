import type { Layout } from '../../dock/engine/tree';
import { applyCommand } from './commands';
import { arrangedOnly, sameRecord } from './declared';
import { initializedWorkspace, normalizeWorkspace, readWorkspace, restoreWorkspace } from './read';
import { awaitsViewport, limitOpenedRows, resolveRowLimits } from './rows';
import { keepSameState } from './sameState';
import { serializePreference } from './storage';
import type { Command, Ctx, RowPlacement, Viewport, WorkspaceSpec, WorkspaceState } from './types';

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
 * default, and one that stands as declared since «기본 배치» opens anew at every step. `seen` is the layout the person was reading, drawn with the minimums `rowMinimum`. `stores` says whether that left something else to store, which a limit is not.
 */
export function reconcileWorkspaceDeclaration({ state, opened }: Opened, { followsDefault, stepChanged = false, seen, rowMinimum, rowPlacement }: { followsDefault: boolean; stepChanged?: boolean; seen: Layout; rowMinimum: WorkspaceSpec['rowMinimum']; rowPlacement?: RowPlacement }, ctx: Ctx): Opened & { stores: boolean } {
  const record: unknown = stepChanged && state.declared !== undefined ? JSON.parse(serializePreference(state)) : undefined;
  const read = (viewport: Ctx['viewport']) => followsDefault ? readWorkspace(null, ctx.spec, { ...ctx, viewport })
    : record ? keepSameState(state, openScope({ ...ctx, viewport }, record).state) : normalizeWorkspace(state, { ...ctx, viewport, before: { layout: seen, rowMinimum, rowPlacement } }, 'live', seen);
  const next = read(ctx.viewport);
  // A declaration arriving with the first measurement owes only its own changes.
  const owed = ctx.viewport && state.layout.mode === 'stack' && state.layout.rows.some(({ px }) => px === undefined) ? read(null) : next;
  return { state: next, opened: followsDefault ? { ...opened, state: next } : opened, stores: !sameRecord(state, owed) };
}

export function applyWorkspaceCommands(state: WorkspaceState, commands: readonly Command[], ctx: Ctx): WorkspaceState {
  return commands.reduce((current, command) => applyCommand(current, command, ctx), state);
}
/** «기본 배치» with steps where nobody arranged anything, now or before: every step stands as declared already, so it only takes the heights of the area and is no edit. A command beside it that changes nothing does not count. */
export function resetUntouched({ state, opened }: Opened, edited: boolean, commands: readonly Command[], ctx: Ctx): Opened | null {
  if (edited || opened.hasStoredState || !ctx.spec.awayIds || !commands.some(({ type }) => type === 'reset')) return null;
  let next = state;
  for (const command of commands) {
    const after = applyCommand(next, command, ctx);
    if (command.type !== 'reset' && after !== next) return null;
    next = keepSameState(next, arrangedOnly(after));
  }
  return { state: next, opened: next === state ? opened : { ...opened, state: next } };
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
  const { state, hasStoredState } = restoreWorkspace(input, ctx, 'opened');
  return { state: hasStoredState ? limitOpenedRows(state, ctx) : state, hasStoredState };
}
