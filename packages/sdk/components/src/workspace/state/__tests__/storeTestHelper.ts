import { type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';
import { holdWorkspace, readWorkspaceRecord, type PaneEnv, type PaneView, type Scope, type WorkspaceHandle } from '../store';
import type { WorkspaceState } from '../types';

const dummyBase: WorkspaceState = {
  version: 2,
  preset: '__dummy__',
  layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
};

export function testEnv(
  keys: WorkspaceKeys | null,
  declaredIds: readonly string[] = ['a', 'b', 'c'],
  writable = true,
): PaneEnv {
  return {
    spec: {
      panelIds: declaredIds,
      primaryId: declaredIds[0] ?? 'a',
      presets: [],
      initialPreset: 'base',
    },
    viewport: null,
    keys,
    writable,
  };
}

export function testView(
  state: WorkspaceState,
  scope: Scope,
  edit: { consumed: boolean } | null,
  declaredIds: readonly string[] = ['a', 'b', 'c'],
  at = 0,
  rev = 0,
): PaneView {
  return {
    rev,
    opening: { scope, opened: { state: dummyBase, hasStoredState: false, built: true, settled: false }, at },
    state,
    caps: null,
    edit,
    declaration: { identity: declaredIds.join(','), ids: declaredIds },
    removedSeq: null,
  };
}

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
    // overlay-read: live store clock for the write this helper is about to stage
    const at = readWorkspaceRecord(keys, storage, scope).at;
    handle.present(testView(state, scope, { consumed: false }, declaredIds, at), testEnv(keys, declaredIds));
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
  // overlay-read: live store clock for the edit this helper is about to stage
  const at = readWorkspaceRecord(keys, undefined, scope).at;
  handle.present(testView(state, scope, { consumed: false }, declaredIds, at), testEnv(keys, declaredIds));
}
