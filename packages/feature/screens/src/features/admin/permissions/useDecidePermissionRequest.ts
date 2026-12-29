import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, isCurrentAdminData } from '../../../lib/api/admin-read-denial';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import {
  type PermissionRequestDecisionAction,
  decidePermissionRequest,
  permissionRequestAdminDetailKey,
} from '../../../lib/api/permission-admin';
import {
  permissionRequestOwnerDetailKey,
  permissionRequestsMineKey,
} from '../../../lib/api/permission-requests';
import type { ApiError } from '../../../lib/api/types';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionScopeCandidatesKey } from '../../../lib/api/permission-scope-candidates';
import { useHostLang, useHostNotice } from '../../../lib/host/host-seam';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { decidePermissionRequestBatch } from '../../../lib/api/permission-groups';
import { fetchPermissionRequestAdminDetail } from '../../../lib/api/permission-admin';
import { PERMISSION_DECISION_TEXT } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GROUP_TEXT } from '../../../lib/copy/permission-groups';
import type { ApprovePermissionRequest, PermissionDecisionResult } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export const permissionRequestsReviewKey = ['permission-requests', 'review'] as const;
type ReviewDecisionResult = PermissionDecisionResult & { reviewRevisions?: Record<string, number> };

export interface DecidePermissionRequestArgs {
  batch?: { id: string; revisions: Record<string, number>; approveIds: string[] };
  id: string;
  expectedRevision: number;
  action: PermissionRequestDecisionAction;
  reason: string;
  idempotencyKey: string;
  selfApproval?: ApprovePermissionRequest['self_approval'];
  grantedManagedSystemId?: ApprovePermissionRequest['granted_managed_system_id'];
  grantedScope?: { site: string; room: string };
  expiration?: ApprovePermissionRequest['expiration'];
}

export function useDecidePermissionRequest(
  onSettled?: (succeeded: boolean) => void,
  onStale?: () => void,
  onSucceeded?: (result: ReviewDecisionResult) => void,
): UseMutationResult<ReviewDecisionResult, ApiError, DecidePermissionRequestArgs> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const lang = useHostLang();
  const groupCopy = PERMISSION_GROUP_TEXT[lang];
  const decisionCopy = PERMISSION_DECISION_TEXT[lang];

  return useMutation({
    // A write that waited for the connection would go out after the review behind it changed.
    networkMode: 'always',
    mutationFn: async ({
      batch,
      id,
      expectedRevision,
      action,
      reason,
      idempotencyKey,
      selfApproval,
      expiration,
      grantedManagedSystemId,
      grantedScope,
    }: DecidePermissionRequestArgs) => {
      if (batch) {
        if (action === 'deny') throw new Error('Batch deny is not supported');
        const result = await decidePermissionRequestBatch(batch.id, {
          action, expected_revisions: batch.revisions, reason,
          ...(action === 'approve' ? { approve_ids: batch.approveIds } : {}),
          ...(expiration !== undefined ? { expiration } : {}),
          ...(selfApproval ? { self_approval: selfApproval } : {}),
          ...(grantedManagedSystemId !== undefined ? { granted_managed_system_id: grantedManagedSystemId } : {}),
        }, idempotencyKey);
        const members = await Promise.all(Object.keys(batch.revisions).map(memberId => fetchPermissionRequestAdminDetail(memberId)));
        const fresh = members.find(item => item.id === id);
        if (!fresh) throw new Error('Batch response omitted the selected request');
        const outcome = result.items.find(item => item.id === id);
        if (!outcome) throw new Error('Batch response omitted the selected request');
        return { id, revision: fresh.revision, status: outcome.status, updated_at: fresh.updated_at, reviewRevisions: Object.fromEntries(members.map(item => [item.id, item.revision])) };
      }
      return decidePermissionRequest(
        id,
        action,
        reason,
        idempotencyKey,
        expectedRevision,
        selfApproval,
        expiration,
        grantedManagedSystemId,
        grantedScope,
      );
    },
    retry: false,
    onSettled: (data, _error, _args, boundary) => {
      onSettled?.(data !== undefined && canAcceptAdminWrite(queryClient, boundary));
    },
    onMutate: () => adminDataBoundary(queryClient),
    onSuccess: async (data, args, boundary) => {
      if (!canAcceptAdminWrite(queryClient, boundary)) return;
      onSucceeded?.(data);
      notify({ tone: 'success', message: args.batch && args.action === 'approve' ? groupCopy.decided(args.batch.approveIds.length, Object.keys(args.batch.revisions).length - args.batch.approveIds.length) : decisionCopy.decided });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionRequestsReviewKey }),
        queryClient.invalidateQueries({ queryKey: permissionRequestAdminDetailKey(args.id) }),
        queryClient.invalidateQueries({ queryKey: permissionRequestOwnerDetailKey(args.id) }),
        ...(args.batch ? [queryClient.invalidateQueries({ queryKey: ['permission-requests'] }), queryClient.invalidateQueries({ queryKey: ['permission-grants'] }), queryClient.invalidateQueries({ queryKey: ['permission-grant-options'] })] : []),
        queryClient.invalidateQueries({ queryKey: permissionRequestsMineKey }),
        queryClient.invalidateQueries({ queryKey: permissionCheckRootKey }),
        invalidateRecovery(queryClient),
        queryClient.invalidateQueries({ queryKey: ['managed-system-scope'] }),
        queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
      ]);
    },
    onError: async (error: ApiError, args, boundary) => {
      if (!isCurrentAdminData(queryClient, boundary)) return;
      adminWriteDenied(queryClient, permissionRequestsReviewKey, error);
      notify({ tone: 'error', message: mapUnknownError(error, { lang }).message });
      if (error.code === 'conflict.stale_write') {
        onStale?.();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: permissionRequestsReviewKey }),
          queryClient.invalidateQueries({ queryKey: permissionRequestAdminDetailKey(args.id) }),
          ...(args.batch ? Object.keys(args.batch.revisions).flatMap(id => [queryClient.invalidateQueries({ queryKey: permissionRequestAdminDetailKey(id) }), queryClient.invalidateQueries({ queryKey: permissionRequestOwnerDetailKey(id) })]) : []),
          queryClient.invalidateQueries({ queryKey: permissionRequestOwnerDetailKey(args.id) }),
          queryClient.invalidateQueries({ queryKey: permissionRequestsMineKey }),
          queryClient.invalidateQueries({ queryKey: permissionCheckRootKey }),
          queryClient.invalidateQueries({ queryKey: ['managed-system-scope'] }),
          queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
          queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
          invalidateRecovery(queryClient),
        ]);
      }
    },
  });
}
