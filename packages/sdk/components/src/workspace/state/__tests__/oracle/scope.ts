// Oracle copy from origin/main (a0ad0597d) — test-only, do not import from src.
import type { Layout } from '../../../../dock/engine/tree';
import { applyCommand } from '../../commands';
import { initializedWorkspace, normalizeWorkspace, restoreWorkspace } from '../../read';
import { carryRowCaps, openingRowCaps, type RowCaps, type RowMove } from '../../rows';
import type { PreferenceWrite } from './storage';
import type { Command, Ctx, Viewport, WorkspaceState } from '../../types';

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

export function reconcileWorkspaceDeclaration(previous: RowProjection, ctx: Ctx, seen?: Layout): RowProjection {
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
type DepartureWrite = PreferenceWrite & { edit: LocalEdit };

export type ScopeSession = Readonly<{
  scope: string | undefined;
  opened: ScopeOpening;
  viewportSettled?: true;
  departure: DepartureWrite | null;
}>;

export type ScopeDeparture = Readonly<{
  session: ScopeSession;
  state: WorkspaceState;
  declaredIds: readonly string[];
  writable: boolean;
  edit: LocalEdit | null;
}>;

export function owedPreference({ session, state, declaredIds, writable, edit }: ScopeDeparture): WorkspaceState | null {
  if (!writable || !edit || edit.consumed) return null;
  if (session.scope === undefined) return state;
  const { preferredSeen, ...rest } = state;
  const visiblePrefs = preferredSeen && Object.fromEntries(Object.entries(preferredSeen).filter(([id]) => declaredIds.includes(id)));
  return { ...rest, ...(visiblePrefs && Object.keys(visiblePrefs).length ? { preferredSeen: visiblePrefs } : {}) };
}

/** Plans the departing write and opens the incoming scope over its projected result. */
export function openScope(
  scope: string | undefined,
  ctx: Ctx,
  read: (after: PreferenceWrite | null) => unknown,
  departing: ScopeDeparture | null,
): ScopeSession {
  const owed = departing && owedPreference(departing);
  const departure = departing?.edit && owed ? { scope: departing.session.scope, state: owed, edit: departing.edit } : null;
  const opened = restoreWorkspace(read(departure), ctx);
  return { scope, opened, departure };
}
