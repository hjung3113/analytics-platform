import {
  type PermissionSelfApproval,
  type ApprovePermissionRequest,
  OPEN_PERMISSION_REQUEST_STATUSES,
  type DecidePermissionRequestBatch,
  type DecidePermissionRequestBatchResult,
  type CapabilityName,
  type DenyPermissionRequest,
  type NeedMoreInfoPermissionRequest,
  type PermissionDecisionResult,
  type RejectPermissionRequest,
  isDeclaredCapabilityId,
} from '@ap/feature-shared/core';
import { assertNoOverlappingDeny } from './deny-overlap.js';
import type { ScopeCatalog } from './scope-catalog.js';
import { assertScopeNarrowing, requestScope, requestedScopeFields, grantedScopeFields, scopeFields } from './site-scope-policy.js';
import { lockRecoveryCommand } from '../../db/recovery-command-lock.js';
import type { RecoveryRecorder } from '../../db/recovery-recorder.js';
// Permission-request decision application service. Decisions mint the actual
// grant/deny rows consumed by check-service; they never execute the originally
// blocked domain action.

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { permissionDenies, permissionRequests } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg-unique-violation.js';
import { lockWorkspaceActor } from '../auth/index.js';
import type { AuditService, CoreAuditEvent } from '../core/audit/index.js';
import { hashRequestBody } from '../core/idempotency/canonicalize.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import type { NotificationNotifier } from '../notifications/index.js';
import { getResolvedWorkspaceSettingsForUpdate } from '../workspace-settings/index.js';
import { type ActorContext, type CheckService, capabilitiesOf } from './check-service.js';
import { writePermissionGrant } from './grant-command.js';
import { validateRequestExpiration, validateSupportedScope } from './supported-scope-policy.js';
import { assertBatchRevisions, lockRequestBatch } from './batch-requests.js';

export interface DecisionServiceDeps {
  scopeCatalog?: ScopeCatalog | undefined;
  recoveryRecorder?: RecoveryRecorder;
  db: Db;
  checkService: CheckService;
  auditService: AuditService;
  idempotencyService: IdempotencyService;
  notify: NotificationNotifier;
  resolveWorkspaceSettings: (
    dbOrTx: Db | Tx,
    workspaceId: string,
  ) => Promise<{ permission_self_approval: PermissionSelfApproval }>;
}

export interface DecisionOptions {
  idempotencyKey?: string | undefined;
}

export type DecisionService = ReturnType<typeof createDecisionService>;

type DecisionAction = 'approve' | 'reject' | 'need_more_info' | 'deny';
type SelfApprovalEnvelope = {
  policy_citation: string;
  peer_reviewer_absence: string;
};
type DecisionBody = {
  expected_revision: number;
  granted_scope_kind?: 'managed_system' | 'site' | 'site_room' | undefined;
  granted_scope_site?: string | null | undefined;
  granted_scope_room?: string | null | undefined;
  granted_managed_system_id?: string | null | undefined;
  reason?: string | undefined;
  note?: string | undefined;
  expiration?: string | null | undefined;
  self_approval?: SelfApprovalEnvelope | undefined;
};
export function createDecisionService(deps: DecisionServiceDeps) {
  async function decide(
    actor: ActorContext,
    requestId: string,
    action: DecisionAction,
    body: DecisionBody,
    options: DecisionOptions = {},
    context?: { tx: Tx; suppressNotification: boolean },
  ): Promise<{ status: number; body: PermissionDecisionResult }> {
    const requestHash = hashRequestBody({
      request_id: requestId,
      action,
      ...body,
    });

    const execute = async (tx: Tx) => {
      await lockRecoveryCommand(tx, actor.workspace_id);
      // Gate before idempotency replay as well: a cached response never
      // bypasses the authoritative workspace.admin capability check.
      const admin = await deps.checkService.checkCapability(
        actor,
        'workspace.admin',
        { workspace_id: actor.workspace_id },
        { tx },
      );
      if (admin.allow !== true) {
        throw new HttpError('permission.denied', 'workspace.admin required');
      }
      const selected = await tx
        .select({ requesterActorId: permissionRequests.requesterActorId })
        .from(permissionRequests)
        .where(
          and(
            eq(permissionRequests.id, requestId),
            eq(permissionRequests.workspaceId, actor.workspace_id),
          ),
        );
      if (!selected[0]) throw new HttpError('not_found.record', 'permission request not found');
      const lockedRequester = await lockWorkspaceActor(tx, {
        workspaceId: actor.workspace_id,
        actorId: selected[0].requesterActorId,
      });
      // The gate above used the role loaded before this lock. A self-decision waited on its own
      // Actor row, so decide again with the locked role and this transaction's current grants.
      if (lockedRequester && lockedRequester.id === actor.actor_id) {
        const refreshed = await deps.checkService.checkCapability(
          { ...actor, role_level: lockedRequester.role_level },
          'workspace.admin',
          { workspace_id: actor.workspace_id },
          { tx },
        );
        if (refreshed.allow !== true) {
          throw new HttpError('permission.denied', 'workspace.admin required');
        }
      }
      const run = async (): Promise<{
        status: number;
        body: PermissionDecisionResult;
      }> => {
        const recovery = await deps.recoveryRecorder?.capture(tx, actor.workspace_id, [
          { type: 'permission_request', id: requestId },
        ]);
        const rows = await tx
          .select()
          .from(permissionRequests)
          .where(
            and(
              eq(permissionRequests.id, requestId),
                eq(permissionRequests.workspaceId, actor.workspace_id),
            ),
          )
          .for('update');
        const request = rows[0];
        if (!request) throw new HttpError('not_found.record', 'permission request not found');
        if (
          !OPEN_PERMISSION_REQUEST_STATUSES.has(request.status) ||
          request.revision !== body.expected_revision
        ) {
          throw new HttpError(
            'conflict.stale_write',
            'permission request status or revision changed',
            {
              current_revision: request.revision,
            },
          );
        }
        // ADR-0157 decision 7: judged against the registry of this moment. A request for a capability the bundle no longer
        // declares can only be rejected (the «선언에 없음» cleanup); approval, deny and questions refuse it.
        const capabilities = capabilitiesOf(deps.checkService);
        const registered = capabilities.has(request.requestedCapability);
        if (!registered && !(action === 'reject' && isDeclaredCapabilityId(request.requestedCapability))) {
          throw new HttpError('validation.unknown_capability', 'unknown capability', {
            capability: request.requestedCapability,
          });
        }
        const capability = request.requestedCapability as CapabilityName;
        const scope = requestScope(request);
        if (action === 'deny' && (capability === 'scope.read' || scope.kind !== 'managed_system' || capabilities.meta(capability).grantScope === 'site_room')) {
          throw new HttpError(
            'validation.failed',
            capability === 'scope.read' ? 'scope.read denies are unsupported' : 'site or site_room request denies are unsupported',
            { fields: [{ path: ['requested_capability'], code: 'custom' }] },
          );
        }
        const grantedScope = { kind: body.granted_scope_kind ?? scope.kind,
          site: body.granted_scope_site === undefined ? scope.site : body.granted_scope_site,
          room: body.granted_scope_room === undefined ? scope.room : body.granted_scope_room };
        const reason = body.reason?.trim();
        const note = body.note?.trim();
        const isSelfApproval = action === 'approve' && request.requesterActorId === actor.actor_id;
        if (action === 'approve') {
          const workspaceSettings = await getResolvedWorkspaceSettingsForUpdate(
            tx,
            actor.workspace_id,
          );
          if (isSelfApproval) {
            if (workspaceSettings.permission_self_approval === 'forbidden') {
              throw new HttpError(
                'permission.denied',
                'self-approval forbidden by workspace policy',
              );
            }
            if (!body.self_approval) {
              throw new HttpError('validation.failed', 'self-approval envelope is required', {
                fields: [{ path: ['self_approval'], code: 'custom' }],
              });
            }
          } else if (body.self_approval) {
            throw new HttpError(
              'validation.failed',
              'self-approval envelope is only valid for self-approval',
              {
                fields: [{ path: ['self_approval'], code: 'custom' }],
              },
            );
          }
        }
        if (action === 'approve' && capabilities.meta(capability).sensitive && !reason) {
          throw new HttpError(
            'validation.sensitive_reason_required',
            'a non-empty reason is required for sensitive capabilities',
            { capability },
          );
        }
        if (
          ((action === 'reject' || action === 'deny') && !reason) ||
          (action === 'need_more_info' && !note)
        ) {
          throw new HttpError('validation.failed', 'a non-empty decision reason is required', {
            fields: [
              {
                path: [action === 'need_more_info' ? 'note' : 'reason'],
                code: 'too_small',
              },
            ],
          });
        }

        let grantedManagedSystemId = request.requestedManagedSystemId;
        // The capability's holder is the requester, not the approving Admin.
        const requester =
          action === 'approve'
            ? await lockWorkspaceActor(tx, {
                workspaceId: actor.workspace_id,
                actorId: request.requesterActorId,
              })
            : null;
        if (action === 'approve') {
          await validateSupportedScope(
            tx,
            actor.workspace_id,
            capability,
            request.requestedManagedSystemId,
            request.requestedObjectType,
            request.requestedObjectId,
            { approval: true, recipientRole: requester?.role_level, scope, scopeCatalog: deps.scopeCatalog, capabilities },
          );
          if (scope.kind !== 'managed_system' || grantedScope.kind !== 'managed_system' ||
            body.granted_scope_site !== undefined || body.granted_scope_room !== undefined) {
            await validateSupportedScope(
              tx, actor.workspace_id, capability,
              body.granted_managed_system_id === undefined ? grantedManagedSystemId : body.granted_managed_system_id,
              null, null,
              { approval: true, recipientRole: requester?.role_level, scope: grantedScope,
                scopeCatalog: deps.scopeCatalog, scopePrefix: 'granted_', capabilities },
            );
            assertScopeNarrowing(scope, grantedScope);
          }
          if (body.granted_managed_system_id !== undefined) {
            if (
              request.requestedManagedSystemId !== null &&
              request.requestedManagedSystemId !== body.granted_managed_system_id
            ) {
              throw new HttpError(
                'validation.failed',
                'approval cannot move or widen requested scope',
                {
                  fields: [{ path: ['granted_managed_system_id'], code: 'custom' }],
                },
              );
            }
            grantedManagedSystemId = body.granted_managed_system_id;
            await validateSupportedScope(
              tx,
              actor.workspace_id,
              capability,
              grantedManagedSystemId,
              null,
              null,
              {
                approval: true,
                scope: grantedScope, scopeCatalog: deps.scopeCatalog, scopePrefix: 'granted_',
                field: 'granted_managed_system_id',
                recipientRole: requester?.role_level,
                capabilities,
              },
            );
          }
        }
        let grantedExpiration = request.requestedExpiration;
        if (action === 'approve' && body.expiration !== undefined) {
          if (body.expiration === null) {
            grantedExpiration = null;
          } else {
            grantedExpiration = new Date(body.expiration);
            if (grantedExpiration.getTime() <= Date.now()) {
              throw new HttpError(
                'validation.failed',
                'approval expiration must be in the future',
                {
                  fields: [{ path: ['expiration'], code: 'custom' }],
                },
              );
            }
          }
        }

        if (action === 'approve' && capability !== 'scope.read') {
          // Judge the requested scope, even if approval narrows it: lift its deny before approval.
          await assertNoOverlappingDeny(tx, actor.workspace_id, request.requesterActorId, capability, request.requestedManagedSystemId);
        }

        if (action === 'approve') validateRequestExpiration(grantedExpiration, 'expiration');

        let grantId: string | undefined;
        let previousGrantId: string | undefined;
        let denyId: string | undefined;
        const status =
          action === 'approve'
            ? 'approved'
            : action === 'need_more_info'
              ? 'needs_more_info'
              : 'rejected';

        try {
          if (action === 'approve') {
            // Policy lock precedes the shared writer's grant-row lock for all approvals.
            validateRequestExpiration(grantedExpiration, 'expiration');
            const result = await writePermissionGrant(tx, {
              workspaceId: request.workspaceId,
              actorId: request.requesterActorId,
              capability,
              capabilities,
              scope: grantedScope,
              managedSystemId: grantedManagedSystemId,
              grantedByActorId: actor.actor_id,
              expiresAt: grantedExpiration,
              reason: reason || null,
              permissionGroupId: request.permissionGroupId,
            });
            grantId = result.item.id;
            previousGrantId = result.previousGrantId;
          }
          if (action === 'deny') {
            const inserted = await tx
              .insert(permissionDenies)
              .values({
                workspaceId: request.workspaceId,
                actorId: request.requesterActorId,
                capability,
                managedSystemId: request.requestedManagedSystemId,
                reason: reason as string,
                createdByActorId: actor.actor_id,
              })
              .returning({ id: permissionDenies.id });
            denyId = inserted[0]?.id;
            if (!denyId)
              throw new HttpError('internal.unexpected', 'permission deny insert returned no row');
          }
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new HttpError(
              action === 'deny'
                ? 'conflict.capability_already_denied'
                : 'conflict.capability_already_granted',
              action === 'deny'
                ? 'actor already has an active capability deny'
                : 'actor already has an active capability grant',
            );
          }
          throw err;
        }

        const updatedAt = new Date();
        await tx
          .update(permissionRequests)
          .set({ status, revision: request.revision + 1, updatedAt })
          .where(eq(permissionRequests.id, request.id));

        const eventType: CoreAuditEvent =
          action === 'approve'
            ? 'permission_approved'
            : action === 'reject'
              ? 'permission_rejected'
              : action === 'need_more_info'
                ? 'permission_needs_more_info'
                : 'permission_denied';
        const detail = {
          previous_revision: request.revision,
          revision: request.revision + 1,
          capability,
          ...scopeFields(scope),
          managed_system_id: request.requestedManagedSystemId,
          requester_actor_id: request.requesterActorId,
          ...(action === 'need_more_info' ? { note: note as string } : { reason: reason || null }),
          ...(grantId ? { grant_id: grantId } : {}),
          ...(previousGrantId ? { previous_grant_id: previousGrantId } : {}),
          ...(action === 'approve'
            ? {
                ...requestedScopeFields(scope),
                ...grantedScopeFields(grantedScope),
                requested_managed_system_id: request.requestedManagedSystemId,
                granted_managed_system_id: grantedManagedSystemId,
                requested_expiration: request.requestedExpiration?.toISOString() ?? null,
                granted_expiration: grantedExpiration?.toISOString() ?? null,
              }
            : {}),
          ...(denyId ? { deny_id: denyId } : {}),
          ...(isSelfApproval ? { self_approval: body.self_approval as SelfApprovalEnvelope } : {}),
        };
        await deps.auditService.record(tx, {
          workspace_id: actor.workspace_id,
          actor_id: actor.actor_id,
          event_type: eventType,
          subject_type: 'permission_request',
          subject_id: request.id,
          summary: `Permission request ${action.replaceAll('_', ' ')}`,
          detail,
        });

        if (!context?.suppressNotification && (action === 'approve' || action === 'reject' || action === 'deny')) {
          const outcome = action === 'approve' ? 'approved' : 'rejected';
          await deps.notify(tx, 'permission_request.decided', {
            workspace_id: actor.workspace_id,
            actor_ids: [request.requesterActorId],
            subject_id: request.id,
            correlation_id: randomUUID(),
            detail: { permission_request_id: request.id, actor_id: actor.actor_id, status: outcome },
            params: { outcome },
          });
        }
        if (recovery) await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'decide');
        return {
          status: 200,
          body: {
            id: request.id,
            revision: request.revision + 1,
            updated_at: updatedAt.toISOString(),
            ...(action === 'approve'
              ? {
                  ...grantedScopeFields(grantedScope),
                  requested_managed_system_id: request.requestedManagedSystemId,
                  granted_managed_system_id: grantedManagedSystemId,
                  requested_expiration: request.requestedExpiration?.toISOString() ?? null,
                  granted_expiration: grantedExpiration?.toISOString() ?? null,
                }
              : {}),
            ...requestedScopeFields(scope),
            status,
            ...(grantId ? { grant_id: grantId } : {}),
            ...(denyId ? { deny_id: denyId } : {}),
          },
        };
      };

      if (!options.idempotencyKey) return run();
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        options.idempotencyKey,
        requestHash,
        run,
      );
    };
    return context ? execute(context.tx) : deps.db.transaction(execute);
  }

  async function decideBatch(actor: ActorContext, batchId: string, body: DecidePermissionRequestBatch, options: DecisionOptions = {}) {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, actor.workspace_id);
      const admin = await deps.checkService.checkCapability(actor, 'workspace.admin', { workspace_id: actor.workspace_id }, { tx });
      if (!admin.allow) throw new HttpError('permission.denied', 'workspace.admin required');
      const locked = await lockRequestBatch(tx, actor, batchId, { ownerOnly: false });
      if (locked.requester?.id === actor.actor_id) {
        const refreshed = await deps.checkService.checkCapability({ ...actor, role_level: locked.requester.role_level },
          'workspace.admin', { workspace_id: actor.workspace_id }, { tx });
        if (!refreshed.allow) throw new HttpError('permission.denied', 'workspace.admin required');
      }
      const run = async (): Promise<{ status: number; body: DecidePermissionRequestBatchResult }> => {
        const rows = locked.rows.filter((row) => OPEN_PERMISSION_REQUEST_STATUSES.has(row.status));
        assertBatchRevisions(rows, body.expected_revisions);
        const approveIds = new Set(body.approve_ids?.map((id) => id.toLowerCase()) ?? []);
        if (body.action === 'approve' && (!approveIds.size || approveIds.size !== body.approve_ids?.length ||
          [...approveIds].some((id) => !rows.some((row) => row.id === id)))) {
          throw new HttpError('validation.failed', 'approve_ids must identify decidable rows of this batch', { fields: [{ path: ['approve_ids'], code: 'custom' }] });
        }
        if (body.action !== 'approve' && body.approve_ids !== undefined) {
          throw new HttpError('validation.failed', 'approve_ids is only valid for approval', { fields: [{ path: ['approve_ids'], code: 'custom' }] });
        }
        const registry = capabilitiesOf(deps.checkService);
        const needsReason = body.action !== 'approve' || rows.some((row) => !approveIds.has(row.id) ||
          (registry.has(row.requestedCapability) && registry.meta(row.requestedCapability).sensitive));
        if (needsReason && !body.reason?.trim()) throw new HttpError('validation.failed', 'a non-empty batch reason is required', { fields: [{ path: ['reason'], code: 'too_small' }] });
        const items: DecidePermissionRequestBatchResult['items'] = [];
        for (const row of rows) {
          let action: DecisionAction = 'reject';
          if (body.action === 'need-more-info') action = 'need_more_info';
          else if (body.action === 'approve' && approveIds.has(row.id)) action = 'approve';
          try {
            const result = await decide(actor, row.id, action, {
              expected_revision: row.revision,
              reason: body.reason,
              ...(action === 'need_more_info' ? { note: body.reason } : {}),
              ...(action === 'approve' ? { granted_managed_system_id: body.granted_managed_system_id,
                expiration: body.expiration, self_approval: body.self_approval } : {}),
            }, {}, { tx, suppressNotification: true });
            items.push({ id: row.id, status: result.body.status, ...(result.body.grant_id ? { grant_id: result.body.grant_id } : {}) });
          } catch (error) {
            if (error instanceof HttpError) throw new HttpError(error.code, error.message, { ...error.detail, request_id: row.id });
            throw error;
          }
        }
        const first = rows[0];
        if (!first) throw new HttpError('internal.unexpected', 'empty permission batch');
        const outcome = items.some((row) => row.status === 'approved') ? 'approved' : 'rejected';
        await deps.notify(tx, 'permission_request.decided', {
          workspace_id: actor.workspace_id, actor_ids: [first.requesterActorId], subject_id: first.id,
          correlation_id: randomUUID(), detail: { permission_request_id: first.id, batch_id: batchId, actor_id: actor.actor_id, status: outcome },
          params: { outcome },
        });
        return { status: 200, body: { batch_id: batchId, items } };
      };
      return options.idempotencyKey ? deps.idempotencyService.runIdempotent(tx, actor.actor_id, options.idempotencyKey,
        hashRequestBody({ command: 'decide_batch', batch_id: batchId, ...body }), run) : run();
    });
  }

  return {
    decideBatch,
    approveRequest: (
      actor: ActorContext,
      requestId: string,
      body: ApprovePermissionRequest,
      options?: DecisionOptions,
    ) => decide(actor, requestId, 'approve', body, options),
    rejectRequest: (
      actor: ActorContext,
      requestId: string,
      body: RejectPermissionRequest,
      options?: DecisionOptions,
    ) => decide(actor, requestId, 'reject', body, options),
    needMoreInfoRequest: (
      actor: ActorContext,
      requestId: string,
      body: NeedMoreInfoPermissionRequest,
      options?: DecisionOptions,
    ) => decide(actor, requestId, 'need_more_info', body, options),
    denyRequest: (
      actor: ActorContext,
      requestId: string,
      body: DenyPermissionRequest,
      options?: DecisionOptions,
    ) => decide(actor, requestId, 'deny', body, options),
  };
}
