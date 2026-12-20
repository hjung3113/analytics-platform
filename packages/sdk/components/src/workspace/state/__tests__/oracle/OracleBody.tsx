// Transcribed from origin/main (a0ad0597d) packages/sdk/components/src/workspace/PanelWorkspace.tsx
// lines 410-415 (read, session, local), 453-465 (scope-switch branch),
// 565-584 (non-compact dispatch, updater form), and 782-785 (useWorkspacePreference call).
// Test-only oracle body: fit mode, viewport: null, renders nothing.
// eslint-disable-next-line no-restricted-imports -- test-only oracle copy in __tests__/oracle/; never imported by workspace/state production code.
import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../../types';
import { applyWorkspaceCommands, openScope, type LocalEdit } from './scope';
import {
  readWorkspacePreference,
  scopedWorkspaceStorage,
  type PanelWorkspaceStorage,
  type PreferenceWrite,
  type workspaceStorageKeys,
} from './storage';
import { useWorkspacePreference } from './useWorkspacePreference';

export type OracleBodyHandle = {
  getState: () => WorkspaceState;
  edit: (...commands: Command[]) => void;
};

export function OracleBody({
  keys,
  storage,
  scope,
  spec,
  handleRef,
  onState,
}: {
  keys: ReturnType<typeof workspaceStorageKeys> | null;
  storage: PanelWorkspaceStorage | undefined;
  scope: string | undefined;
  spec: WorkspaceSpec;
  handleRef?: MutableRefObject<OracleBodyHandle | null>;
  onState?: (state: WorkspaceState) => void;
}) {
  const ctx: Ctx = { spec, viewport: null };
  const storageTarget = scope === undefined ? storage : scopedWorkspaceStorage(scope, storage);
  const read = (after: PreferenceWrite | null) => keys ? readWorkspacePreference(keys, storageTarget, after) : null;
  const [session, setSession] = useState(() => openScope(scope, ctx, read, null));
  const [local, setLocal] = useState<{ state: WorkspaceState; edit: LocalEdit | null; caps: null }>(
    () => ({ state: session.opened.state, edit: null, caps: null }),
  );
  const { state: storedState, edit } = local;

  if (session.scope !== scope) {
    const next = openScope(scope, ctx, read, {
      session,
      state: storedState,
      edit,
      declaredIds: spec.panelIds,
      writable: keys !== null,
    });
    setSession(next);
    setLocal({ state: next.opened.state, edit: null, caps: null });
  }

  const live = useRef({ ctx });
  useLayoutEffect(() => { live.current = { ctx }; });

  const dispatch = useCallback((...commands: Command[]) => {
    const editToken: LocalEdit = { consumed: false };
    setLocal(previous => {
      const next = applyWorkspaceCommands(previous, commands, live.current.ctx);
      if (next === previous) return previous;
      return { state: next.state, caps: null, edit: next.state === previous.state ? previous.edit : editToken };
    });
  }, []);

  const stateRef = useRef(local.state);
  useLayoutEffect(() => {
    stateRef.current = local.state;
    onState?.(local.state);
  });

  useLayoutEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      getState: () => stateRef.current,
      edit: dispatch,
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, dispatch]);

  useWorkspacePreference({
    keys,
    storageTarget,
    session,
    stored: storedState,
    edit,
    declaredIds: spec.panelIds,
    readOnly: false,
  });

  return null;
}
