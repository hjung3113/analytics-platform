// Oracle copy from origin/main (a0ad0597d) — test-only, do not import from src.
// eslint-disable-next-line no-restricted-imports -- test-only oracle copy in __tests__/oracle/; never imported by workspace/state production code.
import { useLayoutEffect, useRef } from 'react';
import { owedPreference, type LocalEdit, type ScopeSession } from './scope';
import { announcePreferenceWrite, holdWorkspacePreference, resolveWorkspaceStorage, scopedWorkspaceStorage, writeWorkspacePreference, WORKSPACE_WRITE_DELAY_MS, type WorkspaceStorageTarget, type workspaceStorageKeys } from './storage';
import type { WorkspaceState } from '../../types';

export function useWorkspacePreference({
  keys, storageTarget, session, stored, edit, declaredIds, readOnly,
}: {
  keys: ReturnType<typeof workspaceStorageKeys> | null;
  storageTarget: WorkspaceStorageTarget;
  session: ScopeSession;
  stored: WorkspaceState;
  edit: LocalEdit | null;
  declaredIds: readonly string[];
  readOnly: boolean;
}) {
  const { scope, departure } = session;
  const pending = useRef<(() => void) | null>(null);
  const keyId = keys?.current;
  const legacy = keys?.legacy;
  const { storage } = resolveWorkspaceStorage(storageTarget);

  useLayoutEffect(() => {
    if (keyId === undefined) return;
    const flush = () => pending.current?.();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [keyId]);

  useLayoutEffect(() => {
    if (keyId !== undefined) return holdWorkspacePreference({ current: keyId }, storage);
  }, [keyId, storage]);

  useLayoutEffect(() => {
    if (!departure || departure.edit.consumed || keyId === undefined) return;
    departure.edit.consumed = true;
    const target = departure.scope === undefined ? storage : scopedWorkspaceStorage(departure.scope, storage);
    writeWorkspacePreference({ current: keyId, legacy }, departure.state, target);
  }, [departure, keyId, legacy, storage]);

  useLayoutEffect(() => {
    const state = owedPreference({ session, state: stored, edit, declaredIds, writable: keyId !== undefined && !readOnly });
    if (!state || !edit || keyId === undefined) return;
    const target = scope === undefined ? storage : scopedWorkspaceStorage(scope, storage);
    const withdraw = announcePreferenceWrite({ current: keyId }, state, target);
    const flush = () => {
      pending.current = null;
      clearTimeout(timer);
      withdraw();
      if (edit.consumed) return;
      edit.consumed = true;
      writeWorkspacePreference({ current: keyId, legacy }, state, target);
    };
    const timer = setTimeout(flush, WORKSPACE_WRITE_DELAY_MS);
    pending.current = flush;
    return () => {
      clearTimeout(timer);
      pending.current = null;
      withdraw();
    };
  }, [session, stored, edit, declaredIds, keyId, legacy, scope, storage, readOnly]);
}
