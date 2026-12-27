import { invalidateRecovery } from '../../../lib/query/recovery';
// useTriageCommand.ts — command hook for the triage panel (issue #481).
// Owns the undo state machine: composes useUndoableMutation with the triage
// transport, compensation policy, and error policy. TriagePanel calls only
// this hook and keeps panel state + input assembly + toast UI.
//
// Call-order contract (design §3):
//   - the PANEL handler fires onOptimisticRemove BEFORE commit() and holds
//     the panelLocked guard before the remove;
//   - snapshot() runs synchronously inside mutate() before the PATCH starts,
//     so it still sees the pre-auto-advance voc row;
//   - undo of an in-flight call restores the row immediately. The forward
//     PATCH is never aborted (#857): an abort cannot un-send a request;
//   - when that PATCH succeeds, a compensating PATCH follows, whether undo
//     came before or after it settled. When it fails, nothing is compensated;
//   - compensation restores the row only after the compensating PATCH
//     resolves.

import { ApiError } from '../../../lib/api/types';
import { useHostNotice } from '../../../lib/host/host-seam';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { isOlderUpdatedAt } from '../../../lib/updated-at';
import type { VocListItem } from '@ap/feature-shared';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { runTriageCompensation } from '../lib/triage-compensation';
import {
  COMPENSATE_FAILURE_TOAST,
  REFETCH_FAILURE_TOAST,
  classifyTriageMutationError,
  isRefetchFailure,
} from '../lib/triage-error-policy';
import { buildTriageSnapshot } from '../lib/triage-payload';
import { patchVocTriage } from '../lib/triage-transport';
import {
  type TriageInput,
  type TriageOutput,
  type TriageSnapshot,
  isTriageFullOutput,
} from '../lib/triage-types';
import { refreshInboxPagesAfterOwnershipChange } from '../lib/voc-list-pages-cache';
import type { TriageQueueOutcome, WriteVersionSource } from './useTriageQueue';
import { type CallToken, useUndoableMutation } from './useUndoableMutation';

export interface UseTriageCommandArgs {
  voc: VocListItem;
  serverReviewPostponedAt?: string | null;
  knownVersions?: ReadonlyMap<string, string>;
  getKnownVersion?: (vocId: string) => string | undefined;
  onWriteVersion?: (
    input: TriageInput,
    updatedAt: string | undefined,
    source: WriteVersionSource,
  ) => void;
  onConfirmSuccess?: ((voc: VocListItem) => void) | undefined;
  onProcessed?: ((delta: 1 | -1) => void) | undefined;
  onMutationFailure?: ((vocId: string) => void) | undefined;
  onQueueOutcome?: ((input: TriageInput, outcome: TriageQueueOutcome) => void) | undefined;
  onOptimisticRollback?: ((vocId: string, input?: TriageInput) => void) | undefined;
  onOptimisticRestore?:
    | ((vocId: string, input?: TriageInput, markVersion?: string) => void)
    | undefined;
  onDraftRollback?: ((input: TriageInput) => void) | undefined;
  onDraftDiscard?: ((input: TriageInput) => void) | undefined;
}

export interface UseTriageCommandResult {
  panelLocked: boolean;
  isSubmitting: boolean;
  awaitingRefresh: boolean;
  isAwaitingRefresh: (vocId: string, updatedAt: string) => boolean;
  commit: (input: TriageInput, onFailure?: () => void) => CallToken;
  undoLast: (token?: CallToken) => void;
}

export function useTriageCommand({
  voc,
  serverReviewPostponedAt = null,
  knownVersions,
  getKnownVersion,
  onWriteVersion,
  onConfirmSuccess,
  onOptimisticRestore,
  onOptimisticRollback,
  onDraftRollback,
  onDraftDiscard,
  onQueueOutcome,
  onMutationFailure,
  onProcessed,
}: UseTriageCommandArgs): UseTriageCommandResult {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const countedRef = React.useRef(new WeakSet<TriageInput>());
  const undoneRef = React.useRef(new WeakSet<TriageInput>());
  const failuresRef = React.useRef(new WeakMap<TriageInput, () => void>());
  const invalidateTriageLists = () => {
    void queryClient.invalidateQueries({ queryKey: ['vocs', 'triage'] });
  };
  const refetchVocDetailAfterWrite = (vocId: string, output: TriageOutput | null | undefined) => {
    if (output && !isTriageFullOutput(output)) {
      void queryClient.invalidateQueries({
        queryKey: ['voc', vocId],
        refetchType: 'active',
      });
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: ['voc', vocId],
      exact: true,
      refetchType: 'active',
    });
  };
  const refreshInboxIfOwnerChanged = (
    input: TriageInput,
    prior: Pick<TriageSnapshot, 'ownerUserId' | 'ownerTeamId'>,
  ) => {
    if (input.kind !== 'skip' &&
      (input.ownerUserId !== prior.ownerUserId || input.ownerTeamId !== prior.ownerTeamId)) {
      refreshInboxPagesAfterOwnershipChange(queryClient);
    }
  };

  // Panel-level lock for idempotency_key_reuse (per spec §5.3 + PLAN-21 §307)
  const [panelLocked, setPanelLocked] = React.useState(false);

  const getKnownVersionRef = React.useRef(getKnownVersion);
  getKnownVersionRef.current = getKnownVersion;

  const onWriteVersionRef = React.useRef(onWriteVersion);
  onWriteVersionRef.current = onWriteVersion;

  // Stable ref so the hook callbacks always see the latest restore handler.
  // We deliberately do NOT keep a ref to voc.id here: VocTriageScreen
  // auto-advances the selected VOC after optimistic remove, so a vocIdRef would
  // point at the NEXT row by the time onError/onAbort fires (REV-1 #5). All
  // queue side-effects must close over the original mutation input instead.
  const onProcessedRef = React.useRef(onProcessed);
  onProcessedRef.current = onProcessed;

  const onMutationFailureRef = React.useRef(onMutationFailure);
  onMutationFailureRef.current = onMutationFailure;

  const onOptimisticRollbackRef = React.useRef(onOptimisticRollback);
  onOptimisticRollbackRef.current = onOptimisticRollback;

  const onQueueOutcomeRef = React.useRef(onQueueOutcome);
  onQueueOutcomeRef.current = onQueueOutcome;

  const onOptimisticRestoreRef = React.useRef(onOptimisticRestore);
  onOptimisticRestoreRef.current = onOptimisticRestore;

  const onDraftRollbackRef = React.useRef(onDraftRollback);
  onDraftRollbackRef.current = onDraftRollback;

  const onDraftDiscardRef = React.useRef(onDraftDiscard);
  onDraftDiscardRef.current = onDraftDiscard;

  const {
    mutate: undoableMutate,
    undoLast,
    state: mutationState,
  } = useUndoableMutation<TriageInput, TriageOutput, TriageSnapshot & { input: TriageInput }>({
    // No AbortSignal. An abort cannot un-send a forward PATCH the server may
    // already have committed (#857). The refetch and the compensating PATCH
    // are likewise not tied to the forward call's lifetime.
    mutationFn: async (input: TriageInput): Promise<TriageOutput> => {
      try {
        const output = await patchVocTriage(input);
        const answeredVersion =
          output != null && isTriageFullOutput(output) ? output.updated_at : undefined;
        onWriteVersionRef.current?.(input, answeredVersion, 'forward');
        onDraftDiscardRef.current?.(input);
        refreshInboxIfOwnerChanged(input, {
          ownerUserId: voc.owner_user_id ?? null,
          ownerTeamId: voc.owner_team_id ?? null,
        });
        if (!undoneRef.current.has(input)) {
          countedRef.current.add(input);
          onProcessedRef.current?.(1);
          if (input.kind === 'confirm' && voc.reporter_facing_status === 'received') {
            onConfirmSuccess?.(voc);
          }
        }
        refetchVocDetailAfterWrite(input.vocId, output);
        void invalidateRecovery(queryClient);
        invalidateNavCounts(queryClient);
        invalidateTriageLists();
        return output;
      } catch (err) {
        failuresRef.current.get(input)?.();
        if (undoneRef.current.has(input)) {
          onQueueOutcomeRef.current?.(input, 'late-failure');
        }
        if (err instanceof ApiError && err.code === 'conflict.stale_write') {
          invalidateTriageLists();
        }
        throw err;
      } finally {
        failuresRef.current.delete(input);
      }
    },
    // REV-1 #3: snapshot from the PRIOR voc values (what compensate must
    // restore the VOC to), NOT from staged panelState (the new values the
    // user just chose). If we snapshot staged values, the compensating
    // PATCH writes the new values back instead of the prior state and
    // permanently mutates severity/owner/AA.
    snapshot: (input: TriageInput) => ({
      ...buildTriageSnapshot(input, {
        triageState: voc.triage_state,
        reviewPostponedAt: serverReviewPostponedAt,
        severity: voc.severity ?? null,
        ownerUserId: voc.owner_user_id ?? null,
        ownerTeamId: voc.owner_team_id ?? null,
        analyticsAreaId: voc.analytics_area_id ?? null,
      }),
      input,
    }),
    compensateFn: async (snapshot, output: TriageOutput | null) => {
      try {
        let compensatedVersion: string | undefined;
        await runTriageCompensation({
          queryClient,
          snapshot,
          output,
          onCompensated: (compensatedOutput) => {
            compensatedVersion =
              compensatedOutput != null && isTriageFullOutput(compensatedOutput)
                ? compensatedOutput.updated_at
                : undefined;
            onWriteVersionRef.current?.(snapshot.input, compensatedVersion, 'compensate');
            refetchVocDetailAfterWrite(snapshot.vocId, compensatedOutput);
          },
          restore: (vocId: string) => {
            refreshInboxIfOwnerChanged(snapshot.input, snapshot);
            if (onQueueOutcomeRef.current) {
              onOptimisticRestoreRef.current?.(vocId, snapshot.input, compensatedVersion);
            } else {
              onOptimisticRestoreRef.current?.(vocId);
            }
            onQueueOutcomeRef.current?.(snapshot.input, 'compensated');
            if (countedRef.current.delete(snapshot.input)) {
              onProcessedRef.current?.(-1);
            }
          },
        });
        void invalidateRecovery(queryClient);
        invalidateNavCounts(queryClient);
        invalidateTriageLists();
      } catch (err) {
        onQueueOutcomeRef.current?.(snapshot.input, 'compensation-failure');
        invalidateTriageLists();
        // REV-4 case 1: the refetch-failure toast fires exactly once, here —
        // BEFORE the rethrow; onCompensateError sees the __refetchFailure tag
        // and skips so the user never sees the toast twice.
        if (isRefetchFailure(err)) {
          notify({ tone: 'error', message: REFETCH_FAILURE_TOAST });
        }
        throw err;
      }
    },
    // REV-1 #1: when the user undoes while the PATCH is still in-flight, the
    // hook fires onAbort with the original input and leaves the request
    // running (#857). Restore the row from that input — never current props,
    // which may already point at the auto-advanced VOC. Compensation runs
    // later, only if the forward PATCH succeeds.
    onAbort: (input: TriageInput) => {
      undoneRef.current.add(input);
      onDraftDiscardRef.current?.(input);
      onOptimisticRestoreRef.current?.(input.vocId, ...(onQueueOutcomeRef.current ? [input] : []));
      invalidateTriageLists();
    },
    // REV-4: surface a toast when compensateFn rejects. Two paths land here:
    //   a) Refetch failure — compensateFn already toasted and tagged the
    //      error with __refetchFailure; skip toasting again here.
    //   b) Compensating PATCH failure (e.g. 409) — toast the generic undo error.
    onCompensateError: (err: unknown) => {
      if (isRefetchFailure(err)) {
        // Already toasted by the compensateFn catch block.
        return;
      }
      notify({ tone: 'error', message: COMPENSATE_FAILURE_TOAST });
    },
    // Error matrix (PLAN-21 §302-307): handle via onError so we get the actual error object.
    // REV-1 #5: use the original input.vocId (closure on the failing mutate call),
    // never vocIdRef.current — VocTriageScreen auto-advances the selected VOC after
    // optimistic remove, so vocIdRef.current points at the NEXT row, not the failed one.
    onError: (err: unknown, input: TriageInput) => {
      const decision = classifyTriageMutationError(err);
      if (decision.restore || decision.lockPanel) {
        onMutationFailureRef.current?.(input.vocId);
      }
      if (decision.restore) {
        onDraftRollbackRef.current?.(input);
        (onOptimisticRollbackRef.current ?? onOptimisticRestoreRef.current)?.(
          input.vocId,
          ...(onQueueOutcomeRef.current ? [input] : []),
        );
      }
      if (!decision.restore) {
        onDraftDiscardRef.current?.(input);
        onQueueOutcomeRef.current?.(input, decision.lockPanel ? 'locked' : 'archived');
        invalidateTriageLists();
      }
      if (decision.lockPanel) {
        setPanelLocked(true);
      }
      notify({
        tone: decision.toast.level === 'warning' ? 'warning' : 'error',
        message: decision.toast.message,
      });
    },
  });

  // Reset the VOC-specific lock before committing a newly selected panel.
  const [lockVocId, setLockVocId] = React.useState(voc.id);
  if (lockVocId !== voc.id) {
    setLockVocId(voc.id);
    setPanelLocked(false);
  }

  const detailFetching = useIsFetching({ queryKey: ['voc', voc.id], exact: true }) > 0;
  const knownVersion = knownVersions?.get(voc.id);
  const awaitingRefresh =
    detailFetching &&
    knownVersion !== undefined &&
    isOlderUpdatedAt(voc.updated_at, knownVersion);
  const isAwaitingRefresh = React.useCallback(
    (vocId: string, updatedAt: string): boolean => {
      const recorded = getKnownVersionRef.current?.(vocId);
      return (
        recorded !== undefined &&
        isOlderUpdatedAt(updatedAt, recorded) &&
        queryClient.isFetching({ queryKey: ['voc', vocId], exact: true }) > 0
      );
    },
    [queryClient],
  );

  return {
    panelLocked,
    isSubmitting: mutationState === 'pending',
    awaitingRefresh,
    isAwaitingRefresh,
    // commit returns the per-call token unchanged so the panel's toast can
    // bind its undo to THIS call only (REV-3 Cluster X). The hook does not
    // perform optimistic remove or own the UndoToast.
    commit: (input, onFailure) => {
      if (onFailure) failuresRef.current.set(input, onFailure);
      return undoableMutate(input);
    },
    undoLast,
  };
}
