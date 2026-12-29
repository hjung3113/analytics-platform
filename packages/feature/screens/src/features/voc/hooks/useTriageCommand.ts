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

import { captureApiSessionUser } from '../../../lib/api/client';
import { withRequestedId } from '../../../lib/api/path';
import { ApiError } from '../../../lib/api/types';
import { captureVocDetailWithdrawal } from '../../../lib/cross-system/useVocDetail';
import { vocDetailResultSchema } from '../../../lib/cross-system/vocDetailSchema';
import { getMountedHostNotice, useHostNotice } from '../../../lib/host/host-seam';
import { refreshSaveRead } from '../../../lib/query/useSaveFrame';
import { vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import type { VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { runTriageCompensation } from '../lib/triage-compensation';
import {
  COMPENSATE_FAILURE_TOAST,
  REFETCH_FAILURE_TOAST,
  classifyTriageMutationError,
  isRefetchFailure,
  isTriageArchiveRejection,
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
import type { TriageOwnWrites } from './useTriageOwnWrites';
import { type CallToken, useUndoableMutation } from './useUndoableMutation';

export interface UseTriageCommandArgs {
  voc: VocListItem;
  ownWrites: TriageOwnWrites;
  undoPostponement?: string | null | undefined;
  onConfirmSuccess?: ((voc: VocListItem) => void) | undefined;
  onProcessed?: ((delta: 1 | -1) => void) | undefined;
  onMutationFailure?: ((vocId: string) => void) | undefined;
  /** The server refused the command because the VOC is archived or gone. */
  onArchived?: ((vocId: string) => void) | undefined;
  onOptimisticRollback?: ((vocId: string) => void) | undefined;
  onOptimisticRestore?: ((vocId: string) => void) | undefined;
  onDraftRollback?: ((input: TriageInput) => void) | undefined;
  onDraftDiscard?: ((input: TriageInput) => void) | undefined;
}

export interface UseTriageCommandResult {
  panelLocked: boolean;
  isSubmitting: boolean;
  commit: (input: TriageInput, onFailure?: () => void) => CallToken;
  undoLast: (token?: CallToken) => void;
}

type TriageCommandSnapshot = TriageSnapshot & {
  input: TriageInput;
  base: VocListItem;
  isCommandUserActive: () => boolean;
};

function parseTriageSummary(vocId: string, output: TriageOutput): VocSummaryEnvelope | null {
  try {
    const parsed = withRequestedId(vocDetailResultSchema, vocId)(output);
    return 'title' in parsed ? null : parsed;
  } catch {
    return null;
  }
}

export function useTriageCommand({
  voc,
  ownWrites,
  undoPostponement,
  onConfirmSuccess,
  onOptimisticRestore,
  onOptimisticRollback,
  onDraftRollback,
  onDraftDiscard,
  onArchived,
  onMutationFailure,
  onProcessed,
}: UseTriageCommandArgs): UseTriageCommandResult {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const countedRef = React.useRef(new WeakSet<TriageInput>());
  const undoneRef = React.useRef(new WeakSet<TriageInput>());
  const failuresRef = React.useRef(new WeakMap<TriageInput, () => void>());
  const invalidateTriageLists = () => {
    void queryClient.invalidateQueries({ queryKey: ['vocs', 'triage'], refetchType: 'none' });
    for (const query of queryClient.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], type: 'active' })) {
      refreshSaveRead(queryClient, query.queryKey);
    }
  };
  const settleAnswer = (
    boundary: 'forward' | 'compensate',
    input: TriageInput,
    output: TriageOutput | null | undefined,
    withdraw?: () => boolean,
  ): boolean => {
    let summaryApplied = false;
    let settledOutput = output;
    if (output != null && !isTriageFullOutput(output)) {
      const validatedSummary = parseTriageSummary(input.vocId, output);
      settledOutput = validatedSummary;
      if (validatedSummary !== null) {
        summaryApplied = withdraw?.() ?? false;
        if (summaryApplied) ownWrites.dropVoc(input.vocId);
      }
      void queryClient.invalidateQueries({
        queryKey: vocDetailQueryKey(input.vocId),
        refetchType: 'active',
      });
    }
    if (boundary === 'forward') ownWrites.answer(input, settledOutput);
    else ownWrites.end(input, settledOutput);
    if (input.kind !== 'skip' && isTriageFullOutput(output)) {
      refreshSaveRead(queryClient, vocDetailQueryKey(input.vocId));
    }
    return summaryApplied;
  };
  const recoverStaleWrite = (vocId: string, err: unknown): boolean => {
    if (!(err instanceof ApiError && err.code === 'conflict.stale_write')) return false;
    invalidateTriageLists();
    void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vocId), exact: true });
    return true;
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

  const onArchivedRef = React.useRef(onArchived);
  onArchivedRef.current = onArchived;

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
  } = useUndoableMutation<TriageInput, TriageOutput, TriageCommandSnapshot>({
    isCommandUserActive: (snapshot) => snapshot.isCommandUserActive(),
    // No AbortSignal. An abort cannot un-send a forward PATCH the server may
    // already have committed (#857). The refetch and the compensating PATCH
    // are likewise not tied to the forward call's lifetime.
    mutationFn: async (input, { isCommandUserActive }) => {
      try {
        const withdraw = captureVocDetailWithdrawal(queryClient, input.vocId);
        const output = await patchVocTriage(input);
        if (!isCommandUserActive()) return output;
        const summaryApplied = settleAnswer('forward', input, output, withdraw);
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
        void invalidateRecovery(queryClient);
        if (!summaryApplied) invalidateNavCounts(queryClient);
        invalidateTriageLists();
        return output;
      } catch (err) {
        if (isCommandUserActive()) {
          failuresRef.current.get(input)?.();
          if (isTriageArchiveRejection(err)) {
            ownWrites.archived(input, false);
            invalidateTriageLists();
          } else ownWrites.answer(input);
          recoverStaleWrite(input.vocId, err);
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
        reviewPostponedAt: undoPostponement === undefined ? voc.review_postponed_at : undoPostponement,
        severity: voc.severity ?? null,
        ownerUserId: voc.owner_user_id ?? null,
        ownerTeamId: voc.owner_team_id ?? null,
        analyticsAreaId: voc.analytics_area_id ?? null,
      }),
      input,
      base: voc,
      isCommandUserActive: captureApiSessionUser(),
    }),
    compensateFn: async (snapshot, output: TriageOutput | null) => {
      const { isCommandUserActive } = snapshot;
      if (!isCommandUserActive()) return;
      const restore = snapshot.wasConfirm
        ? { ...snapshot.base, review_postponed_at: snapshot.reviewPostponedAt }
        : snapshot.base;
      ownWrites.begin(snapshot.input, restore, true);
      try {
        let withdraw: (() => boolean) | undefined;
        const compensated = await runTriageCompensation({
          queryClient,
          snapshot,
          output,
          isCommandUserActive,
          beforePatch: () => {
            withdraw = captureVocDetailWithdrawal(queryClient, snapshot.vocId);
          },
          restore: (vocId) => {
            if (!isCommandUserActive()) return;
            refreshInboxIfOwnerChanged(snapshot.input, snapshot);
            onOptimisticRestoreRef.current?.(vocId);
            if (countedRef.current.delete(snapshot.input)) {
              onProcessedRef.current?.(-1);
            }
          },
        });
        if (!isCommandUserActive()) return;
        const summaryApplied = settleAnswer('compensate', snapshot.input, compensated, withdraw);
        void invalidateRecovery(queryClient);
        if (!summaryApplied) invalidateNavCounts(queryClient);
        invalidateTriageLists();
      } catch (err) {
        if (isCommandUserActive()) {
          if (isTriageArchiveRejection(err)) ownWrites.archived(snapshot.input, true);
          else ownWrites.end(snapshot.input);
          if (!recoverStaleWrite(snapshot.input.vocId, err)) invalidateTriageLists();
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
      ownWrites.undo(input);
      onDraftDiscardRef.current?.(input);
      onOptimisticRestoreRef.current?.(input.vocId);
      invalidateTriageLists();
    },
    onCompensateError: (err, { isCommandUserActive }) => {
      if (!isCommandUserActive()) return;
      getMountedHostNotice(notify)({
        tone: 'error',
        message: isRefetchFailure(err) ? REFETCH_FAILURE_TOAST : COMPENSATE_FAILURE_TOAST,
      });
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
        (onOptimisticRollbackRef.current ?? onOptimisticRestoreRef.current)?.(input.vocId);
      }
      if (!decision.restore) {
        onDraftDiscardRef.current?.(input);
        if (!decision.lockPanel) onArchivedRef.current?.(input.vocId);
        if (!isTriageArchiveRejection(err)) invalidateTriageLists();
      }
      if (decision.lockPanel) {
        setPanelLocked(true);
      }
      getMountedHostNotice(notify)({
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

  return {
    panelLocked,
    isSubmitting: mutationState === 'pending',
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
