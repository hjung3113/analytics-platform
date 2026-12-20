import { useLayoutEffect, useRef } from 'react';
import type { PanelWorkspaceStorage, WorkspaceKeys } from './state/storage';
import {
  createMemoryHandle,
  holdWorkspace,
  type LocalState,
  type Scope,
  type WorkspaceHandle,
} from './state/store';

export function useWorkspacePreference({
  keys,
  storage,
  scope,
  opening,
  local,
  declaredIds,
  writable,
  onSiblingEdit,
}: {
  keys: WorkspaceKeys | null;
  storage: PanelWorkspaceStorage | undefined;
  scope: Scope;
  opening: { at: number };
  local: LocalState;
  declaredIds: readonly string[];
  writable: boolean;
  onSiblingEdit: () => void;
}) {
  const keyId = keys?.current ?? null;
  const legacy = keys?.legacy;
  const handleRef = useRef<WorkspaceHandle | null>(null);

  // 1. H: hold the entry while mounted.
  useLayoutEffect(() => {
    const handle = keys ? holdWorkspace(keys, storage, onSiblingEdit) : createMemoryHandle();
    handleRef.current = handle;
    return () => {
      handle.release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` keeps the entry identity across new `keys` object or `storage` adapter identities for the same key.
  }, [keyId, onSiblingEdit]);

  // 2. T: update the entry's write target without touching pending edits or opening identity.
  useLayoutEffect(() => {
    handleRef.current?.retarget(storage);
  }, [storage]);

  // 3. E: enter the scope; reopen if a sibling edit landed since opening.at.
  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    if (!handle.enter(scope, opening.at, keys)) {
      onSiblingEdit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keys` is passed for departure legacy ownership on scope switch; registry-only changes update pending keys in C without re-entering.
  }, [scope, opening, onSiblingEdit]);

  // 4. S: set the cursor before any effect that can dispatch.
  useLayoutEffect(() => {
    handleRef.current?.show(local);
  });

  // 5. C: commit unconsumed tokens minted in render.
  useLayoutEffect(() => {
    if (!keys || !writable) return;
    handleRef.current?.commit(local, declaredIds, keys);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `local.state`/`local.edit` and `legacy` cover the inputs that affect an owed pending write.
  }, [local.state, local.edit, declaredIds, writable, legacy]);

  return handleRef;
}
