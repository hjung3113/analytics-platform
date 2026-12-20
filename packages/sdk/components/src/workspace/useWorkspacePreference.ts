import { useLayoutEffect, useRef } from 'react';
import type { PanelWorkspaceStorage, WorkspaceKeys } from './state/storage';
import {
  createMemoryHandle,
  holdWorkspace,
  type LocalState,
  type PendingDeparture,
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
  opening: { at: number; departure?: PendingDeparture | null };
  local: LocalState;
  declaredIds: readonly string[];
  writable: boolean;
  onSiblingEdit: () => void;
}) {
  const keyId = keys?.current ?? null;
  const legacy = keys?.legacy;
  const departure = opening.departure ?? null;
  const handleRef = useRef<WorkspaceHandle | null>(null);
  const retiringRef = useRef<{ keyId: string | null; handle: WorkspaceHandle } | null>(null);
  const unmountingRef = useRef(false);
  const heldKeyRef = useRef<string | null>(keyId);
  const heldStorageRef = useRef<PanelWorkspaceStorage | undefined>(storage);
  const heldScopeRef = useRef<Scope>(scope);
  const swappedRef = useRef(false);

  // 1. U: flush when leaving as the scope's last reader on unmount only.
  useLayoutEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
      if (retiringRef.current) {
        const retiring = retiringRef.current;
        retiringRef.current = null;
        retiring.handle.release();
      }
      handleRef.current?.leave();
    };
  }, []);

  // 2. H: hold the entry while mounted; withdraw unflushed edit on storage swap.
  useLayoutEffect(() => {
    const retiring = retiringRef.current;
    retiringRef.current = null;
    if (retiring) {
      retiring.handle.release(retiring.keyId === keyId ? storage : undefined);
    }
    const handle = keys ? holdWorkspace(keys, storage, onSiblingEdit) : createMemoryHandle();
    handleRef.current = handle;
    const wasSwap = keyId !== null && heldKeyRef.current === keyId && heldStorageRef.current !== storage && heldScopeRef.current === scope;
    heldKeyRef.current = keyId;
    heldStorageRef.current = storage;
    heldScopeRef.current = scope;
    swappedRef.current = wasSwap;
    return () => {
      if (!unmountingRef.current) {
        handle.withdraw();
        retiringRef.current = { keyId, handle };
      } else {
        handle.release();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` keeps the entry identity across new `keys` object identities for the same key.
  }, [keyId, storage, onSiblingEdit]);

  // 2b. D: flush a departing scope's owed edit carried across a storage change in the same render.
  useLayoutEffect(() => {
    if (!departure || departure.edit.consumed || !keys) return;
    handleRef.current?.flushDeparture(departure);
  }, [departure, keys, storage]);

  // 3. E: enter the scope; reopen if a sibling edit landed since opening.at.
  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    heldScopeRef.current = scope;
    const skipStaleCheck = swappedRef.current;
    swappedRef.current = false;
    if (!handle.enter(scope, opening.at, skipStaleCheck)) {
      onSiblingEdit();
    }
  }, [storage, scope, opening, onSiblingEdit]);

  // 4. S: set the cursor before any effect that can dispatch.
  useLayoutEffect(() => {
    handleRef.current?.show(local);
  });

  // 5. C: commit unconsumed tokens minted in render or withdrawn by storage swap.
  useLayoutEffect(() => {
    if (!keys || !writable) return;
    handleRef.current?.commit(local, declaredIds, keys);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `local.state`/`local.edit` and `legacy` cover the inputs that affect an owed pending write.
  }, [local.state, local.edit, declaredIds, writable, storage, legacy]);

  return handleRef;
}
