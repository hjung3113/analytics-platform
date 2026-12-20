import { type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type Scope, type WorkspaceHandle } from '../store';
import type { WorkspaceState } from '../types';

const dummyBase: WorkspaceState = {
  version: 2,
  preset: '__dummy__',
  layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
};

/** Flushes a single state write through the real store (without touching storage directly). */
export function writeThroughStore(
  keys: WorkspaceKeys,
  state: WorkspaceState,
  scope: Scope,
  storage: PanelWorkspaceStorage | undefined,
  declaredIds: readonly string[] = ['a', 'b', 'c'],
): void {
  const handle = holdWorkspace(keys, storage, () => {});
  try {
    handle.enter(scope, 0, true);
    handle.show({ state: dummyBase, caps: null, edit: null });
    handle.commit({ state, caps: null, edit: { consumed: false } }, declaredIds, keys);
    handle.leave();
  } finally {
    handle.release();
  }
}

/** Stages a pending edit on an already-held handle without flushing it yet. */
export function stageOnHandle(
  handle: WorkspaceHandle,
  keys: WorkspaceKeys,
  state: WorkspaceState,
  scope: Scope,
  declaredIds: readonly string[] = ['a', 'b', 'c'],
): void {
  handle.enter(scope, 0, true);
  handle.show({ state: dummyBase, caps: null, edit: null });
  handle.commit({ state, caps: null, edit: { consumed: false } }, declaredIds, keys);
}

/** Reads the record directly through the store's pure read rule. */
export function readThroughStore(
  keys: WorkspaceKeys,
  scope: Scope,
  storage: PanelWorkspaceStorage | undefined,
): unknown {
  return readWorkspaceRecord(keys, storage, scope).input;
}
