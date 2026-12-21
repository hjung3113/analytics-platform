import { useLayoutEffect, useRef } from 'react';
import type { PanelWorkspaceStorage, WorkspaceKeys } from './state/storage';
import {
  createMemoryHandle,
  holdWorkspace,
  type PaneEnv,
  type PaneView,
  type WorkspaceHandle,
} from './state/store';

export function useWorkspacePreference({
  keys,
  storage,
  view,
  env,
  onView,
}: {
  keys: WorkspaceKeys | null;
  storage: PanelWorkspaceStorage | undefined;
  view: PaneView;
  env: PaneEnv;
  onView: (view: PaneView, reopened: boolean) => void;
}) {
  const keyId = keys?.current ?? null;
  const handleRef = useRef<WorkspaceHandle | null>(null);

  // 1. H: hold the entry while mounted.
  useLayoutEffect(() => {
    const handle = keys ? holdWorkspace(keys, storage, onView) : createMemoryHandle(onView);
    handleRef.current = handle;
    return () => {
      handle.release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` keeps the entry identity across new `keys` object or `storage` adapter identities for the same key.
  }, [keyId, onView]);

  // 2. T: update the entry's write target without touching pending edits or opening identity.
  useLayoutEffect(() => {
    handleRef.current?.retarget(storage);
  }, [storage]);

  // 3. P: present the committed view and env so the handle adopts render-derived views by lineage and owes tokens.
  useLayoutEffect(() => {
    handleRef.current?.present(view, env);
  });

  return handleRef;
}
