import { fromConfirmed, useCheckQuery, type Decided } from '../../../../lib/query/use-read';
import { armWrite } from '../../../../lib/query/armWrite';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { fetchPermissionCheckViaClient } from '../../../../lib/api/permission-reads';
import {
  approveTaskRequest,
  rejectTaskRequest,
  requestMoreEvidenceForTaskRequest,
} from '../../../../lib/api/task-requests';
import type { ApiError } from '../../../../lib/api/types';
import { hasValidationField } from '../../../../lib/api/validationFields';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { useHostNavigate, useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { invalidateNavCounts } from '../../../../lib/query/navCounts';
import { draftRecord, draftString, useFormDraftAcrossExpiry } from '../../../../lib/session-draft/useFormDraftAcrossExpiry';
import type { TaskRequestDto } from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import type { DecisionAction, DecisionDialogState } from './TaskRequestDecisionDialog';
import {
  canApproveTaskRequest,
  canRejectTaskRequest,
  canRequestEvidenceForTaskRequest,
} from './predicates';
import { decisionReasonError } from './decisionReasonError';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';

export interface UseTaskRequestDecisionArgs {
  item: TaskRequestDto;
  readReady: boolean;
  confirmedItem?: TaskRequestDto;
  currentActorId: string | null;
  currentRole: string | null;
  /** Called after the approve toast action navigates, so the queue follows the reopened request. */
  onReopen?: ((id: string) => void) | undefined;
  onDecisionAnswer?: ((result: TaskRequestDto) => void) | undefined;
}

export interface UseTaskRequestDecisionResult {
  dialog: DecisionDialogState | null;
  isSubmitting: boolean;
  isPending: boolean;
  /** Last decision mutation's settled result, independent of dialog/toast state. */
  result: TaskRequestDto | null;
  /** Last decision mutation's settled error, independent of dialog/toast state. */
  error: ApiError | null;
  isSelfApproval: boolean;
  canApprove: boolean;
  canReject: boolean;
  canRequestEvidence: boolean;
  canSelfApprove: boolean;
  approve: () => void;
  requestEvidence: () => void;
  reject: () => void;
  submitDecision: ((event: React.FormEvent<HTMLFormElement>) => void) | undefined;
  changeValue: (value: string) => void;
  close: () => void;
}

export function useTaskRequestDecision({
  item,
  currentActorId,
  readReady,
  confirmedItem = item,
  currentRole,
  onReopen,
  onDecisionAnswer,
}: UseTaskRequestDecisionArgs): UseTaskRequestDecisionResult {
  const queryClient = useQueryClient();
  const navigate = useHostNavigate();
  const { notify } = useHostNotice();
  const { canLink, notifyError } = useHostSeam();
  const isSelfApproval = currentActorId === item.requester_actor_id;
  const [decisionDialog, setDecisionDialog] = React.useState<DecisionDialogState | null>(null);
  const [isDecisionSubmitting, setIsDecisionSubmitting] = React.useState(false);
  const decisionSubmittingRef = React.useRef(false);
  const lastItemIdRef = React.useRef(item.id);
  // One Idempotency-Key per open dialog until success, so a retry after a lost response replays the same request.
  const keyRef = React.useRef<string | null>(null);
  // The last submitted action + normalized body. A retry reuses the key only for an identical payload (a lost response must
  // replay); a different payload under the same key would be rejected as key reuse, so only then is the key rotated.
  const sentRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (lastItemIdRef.current === item.id) return;
    lastItemIdRef.current = item.id;
    keyRef.current = null;
    sentRef.current = null;
    setDecisionDialog(null);
    setIsDecisionSubmitting(false);
    decisionSubmittingRef.current = false;
  }, [item.id]);

  // The open decision and its typed reason are kept across a session expiry (#1887) and reopen for the same request.
  const { discard: discardDraft } = useFormDraftAcrossExpiry({
    key: `task-request-decision:${item.id}`,
    read: () =>
      decisionDialog !== null && decisionDialog.requestId === item.id && decisionDialog.value !== ''
        ? { action: decisionDialog.action, value: decisionDialog.value }
        : null,
    parse: (value) => {
      const record = draftRecord(value);
      const action = record === null ? null : draftString(record, 'action');
      const text = record === null ? null : draftString(record, 'value');
      const decision: DecisionAction | null =
        action === 'approve' || action === 'request-more-evidence' || action === 'reject' ? action : null;
      return text !== null && decision !== null ? { action: decision, value: text } : null;
    },
    restore: (draft) => setDecisionDialog({ requestId: item.id, action: draft.action, value: draft.value, error: null }),
  });

  const selfApprovalCheck = useCheckQuery({
    queryKey: permissionCheckQueryKey({ capability: 'task_request.self_approve', managedSystemId: item.primary_managed_system_id }),
    queryFn: ({ signal }) =>
      fetchPermissionCheckViaClient('task_request.self_approve', {
        managedSystemId: item.primary_managed_system_id,
        signal,
      }),
    enabled: isSelfApproval && currentRole !== 'admin',
    staleTime: 60 * 1000,
  });
  const canSelfApprove = currentRole === 'admin' || (selfApprovalCheck.confirmed?.state === 'approved');
  const approvalReadReady = readReady && (!isSelfApproval || currentRole === 'admin' || selfApprovalCheck.confirmed !== undefined);
  const canApprove = canApproveTaskRequest(item.status);
  const canReject = canRejectTaskRequest(item.status);
  const canRequestEvidence = canRequestEvidenceForTaskRequest(item.status);
  const decisionBlocked =
    decisionDialog !== null &&
    decisionDialog.requestId === item.id &&
    (Boolean(decisionDialog.blocked) ||
      (decisionDialog.action === 'approve' && !canApprove) ||
      (decisionDialog.action === 'reject' && !canReject) ||
      (decisionDialog.action === 'request-more-evidence' && !canRequestEvidence));
  const dialog: DecisionDialogState | null =
    decisionDialog === null
      ? null
      : decisionBlocked
        ? {
            ...decisionDialog,
            blocked: true,
            error: decisionDialog.error ?? TASK_REQUEST_COPY.decisionAlreadyHandled,
            reasonInvalid: decisionDialog.error !== null ? (decisionDialog.reasonInvalid ?? false) : false,
          }
        : decisionDialog;

  const request = fromConfirmed({ request: { confirmed: readReady ? confirmedItem : undefined } }, ({ request }) =>
    decisionDialog?.action !== 'approve' || !isSelfApproval || canSelfApprove ? request.id : undefined);
  const decisionMutation = useMutation<
    TaskRequestDto,
    ApiError,
    { request: Decided<string>; action: 'approve' | 'reject' | 'request-more-evidence'; reason?: string; note?: string }
  >({
    mutationFn: async (vars) => {
      const { request, ...decision } = vars;
      const payload = JSON.stringify(decision);
      if (sentRef.current !== null && sentRef.current !== payload) keyRef.current = mintIdempotencyKey();
      const key = (keyRef.current ??= mintIdempotencyKey());
      sentRef.current = payload;
      if (vars.action === 'approve') {
        return approveTaskRequest(request.value, vars.reason ? { reason: vars.reason } : {}, key);
      }
      if (vars.action === 'reject') {
        return rejectTaskRequest(request.value, { reason: vars.reason ?? '' }, key);
      }
      return requestMoreEvidenceForTaskRequest(request.value, { note: vars.note ?? '' }, key);
    },
    onSuccess: (result, variables) => {
      onDecisionAnswer?.(result);
      keyRef.current = null;
      sentRef.current = null;
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['task-request'] });
      void queryClient.invalidateQueries({ queryKey: ['home-pending-task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['home-my-tasks'] });
      const href = searchHref('/tasks', { view: 'requests', param: item.id });
      notify({
        tone: 'success',
        message: TASK_REQUEST_COPY.decisions[variables.action],
        ...(variables.action === 'approve' && canLink(href)
          ? {
              action: {
                label: TASK_REQUEST_COPY.convertToTask,
                onAction: () => {
                  navigate(href);
                  onReopen?.(item.id);
                },
              },
            }
          : {}),
      });
    },
    onError: (err) => {
      decisionSubmittingRef.current = false;
      setIsDecisionSubmitting(false);
      // #561: computed outside the updater; React runs updaters during render, so a throw
      // there (a non-ApiError has no envelope) would take down the whole screen.
      const invalidTransition = hasValidationField(err, 'status', 'invalid_transition');
      const message = invalidTransition
        ? TASK_REQUEST_COPY.decisionAlreadyHandled
        : mapUnknownError(err).message;
      // Only a validation rejection points at the reason field; invalid_transition and 409/404/429/network do not.
      const reasonInvalid =
        !invalidTransition &&
        (err?.code === 'validation.failed' || err?.code === 'validation.sensitive_reason_required');
      if (invalidTransition) {
        invalidateNavCounts(queryClient);
        void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
        void queryClient.invalidateQueries({ queryKey: ['task-request'] });
        void queryClient.invalidateQueries({ queryKey: ['home-pending-task-requests'] });
      } else if (err?.status === 409 || err?.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
        void queryClient.invalidateQueries({ queryKey: ['task-request'] });
      }
      setDecisionDialog((current) => {
        if (current) {
          return {
            ...current,
            error: message,
            reasonInvalid,
            ...(invalidTransition ? { blocked: true } : {}),
          };
        }
        notifyError(message);
        return current;
      });
    },
  });

  const completedAnswer = decisionMutation.data;
  React.useEffect(() => {
    if (!completedAnswer || !decisionSubmittingRef.current) return;
    decisionSubmittingRef.current = false;
    setIsDecisionSubmitting(false);
    setDecisionDialog(null);
    discardDraft();
  }, [completedAnswer, discardDraft]);

  function approve(): void {
    if (!approvalReadReady || !canApprove) return;
    if (isSelfApproval && !canSelfApprove) {
      notifyError('본인 승인에는 범위가 지정된 권한이 필요합니다.');
      return;
    }
    keyRef.current = mintIdempotencyKey();
    sentRef.current = null;
    setDecisionDialog({ requestId: item.id, action: 'approve', value: '', error: null });
  }

  function requestEvidence(): void {
    if (!readReady || !canRequestEvidence) return;
    keyRef.current = mintIdempotencyKey();
    sentRef.current = null;
    setDecisionDialog({
      requestId: item.id,
      action: 'request-more-evidence',
      value: '',
      error: null,
    });
  }

  function reject(): void {
    if (!readReady || !canReject) return;
    keyRef.current = mintIdempotencyKey();
    sentRef.current = null;
    setDecisionDialog({ requestId: item.id, action: 'reject', value: '', error: null });
  }

  function submitDecision(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!request || !decisionDialog || decisionSubmittingRef.current || decisionBlocked) return;
    const value = decisionDialog.value.trim();
    const error = decisionReasonError(decisionDialog.action, isSelfApproval, value);
    if (error) {
      setDecisionDialog((current) =>
        current ? { ...current, error, reasonInvalid: true } : current,
      );
      return;
    }
    decisionSubmittingRef.current = true;
    setIsDecisionSubmitting(true);
    if (decisionDialog.action === 'approve') {
      decisionMutation.mutate(value ? { request, action: 'approve', reason: value } : { request, action: 'approve' });
      return;
    }
    decisionMutation.mutate(
      decisionDialog.action === 'reject'
        ? { request, action: 'reject', reason: value }
        : { request, action: 'request-more-evidence', note: value },
    );
  }

  function changeValue(value: string): void {
    setDecisionDialog((current) =>
      current
        ? { ...current, value, error: current.blocked || decisionBlocked ? current.error : null }
        : current,
    );
  }

  function close(): void {
    if (decisionSubmittingRef.current) return;
    setDecisionDialog(null);
    discardDraft();
  }

  return {
    dialog,
    isSubmitting: isDecisionSubmitting,
    isPending: decisionMutation.isPending,
    result: decisionMutation.data ?? null,
    error: decisionMutation.error ?? null,
    isSelfApproval,
    canApprove: approvalReadReady && canApprove,
    canReject: readReady && canReject,
    canRequestEvidence: readReady && canRequestEvidence,
    canSelfApprove,
    approve,
    requestEvidence,
    reject,
    submitDecision: armWrite({ request }, () =>
      decisionDialog?.requestId === item.id && !decisionBlocked &&
      (decisionDialog.action !== 'approve' || !isSelfApproval || canSelfApprove)
        ? submitDecision : undefined,
    ),
    changeValue,
    close,
  };
}
