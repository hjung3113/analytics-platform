import { openWorkspace } from './read';
import { openingRowCaps } from './rows';
import { applyWorkspaceCommands, reconcileWorkspaceDeclaration, settleOpeningRows, type ScopeOpening } from './scope';
import { storedWorkspaceDeletesPanels } from './storage';
import type { Declaration, PaneView, Scope } from './store';
import type { Command, Ctx, Viewport } from './types';

/** Open a scope (mount or scope change) using the single cold-first opening path. */
export function openScopePane(
  input: unknown,
  ctx: Ctx,
  meta: {
    scope: Scope;
    at: number;
    declaration: Declaration;
    removedSeq: number | null;
  },
): PaneView {
  const opened = openWorkspace(input, ctx);
  const caps = opened.settled && opened.hasStoredState && ctx.viewport
    ? openingRowCaps(opened.state.layout, ctx.viewport.visible)
    : null;
  return {
    rev: 0,
    opening: {
      scope: meta.scope,
      opened,
      ...(opened.settled ? { viewportSettled: true as const } : {}),
      at: meta.at,
    },
    state: opened.state,
    caps,
    edit: null,
    declaration: meta.declaration,
    removedSeq: meta.removedSeq,
  };
}

/** Reconcile panel removals and declaration changes on an open pane view. */
export function reconcilePane(
  view: PaneView,
  ctx: Ctx,
  options: {
    declaration: Declaration;
    declarationChanged: boolean;
    deleteIds: readonly string[];
    removedSeq: number | null;
    writable: boolean;
    readInput: () => unknown;
  },
): { view: PaneView; deleteCommand: Command | null } {
  const { deleteIds, declarationChanged, declaration, removedSeq, writable, readInput } = options;
  const [firstDeleted, ...remainingDeleted] = deleteIds;
  const deleteCommand: Command | null = firstDeleted !== undefined
    ? { type: 'delete', panelId: firstDeleted, panelIds: remainingDeleted }
    : null;
  const afterDeletes = deleteCommand
    ? applyWorkspaceCommands({ state: view.state, caps: view.caps }, [deleteCommand], ctx)
    : { state: view.state, caps: view.caps };
  const reconciled = declarationChanged
    ? reconcileWorkspaceDeclaration(afterDeletes, ctx, view.state.layout)
    : { ...afterDeletes, rebuilt: false };
  const deletedChange = afterDeletes.state !== view.state;
  const memoryDeleteWrite = deletedChange && (view.edit !== null || view.opening.opened.hasStoredState);
  const storedDeleteWrite = !memoryDeleteWrite && deleteIds.length > 0 && writable
    && storedWorkspaceDeletesPanels(readInput(), deleteIds, ctx);
  const legacyRebuildWrite = reconciled.rebuilt && view.opening.opened.legacy && writable;
  const shouldWrite = memoryDeleteWrite || storedDeleteWrite || legacyRebuildWrite
    || (view.edit !== null && reconciled.state !== view.state);
  // Even a consumed token marks this opening as edited.
  const nextEdit = shouldWrite ? { consumed: false } : view.edit;
  const nextOpened: ScopeOpening = reconciled.rebuilt && !view.opening.viewportSettled
    ? {
        ...view.opening.opened,
        state: reconciled.state,
        built: afterDeletes.state === view.opening.opened.state,
        ...(legacyRebuildWrite ? { legacy: false } : {}),
      }
    : legacyRebuildWrite
      ? { ...view.opening.opened, legacy: false }
      : view.opening.opened;
  return {
    deleteCommand,
    view: {
      ...view,
      opening: nextOpened === view.opening.opened ? view.opening : { ...view.opening, opened: nextOpened },
      state: reconciled.state,
      caps: reconciled.caps,
      edit: nextEdit,
      declaration: declarationChanged ? declaration : view.declaration,
      removedSeq,
    },
  };
}

/** Settle Stack row heights once on the first measurement for a cold-opened pane. */
export function settlePane(
  view: PaneView,
  ctx: Ctx & { viewport: Viewport },
): PaneView {
  const { state, opened, caps } = settleOpeningRows(view.state, view.opening.opened, ctx);
  return {
    ...view,
    opening: { ...view.opening, viewportSettled: true, opened },
    state,
    caps,
  };
}
