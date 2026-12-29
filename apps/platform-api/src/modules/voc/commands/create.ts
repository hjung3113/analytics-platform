// VOC creation command and its idempotent entry point.
import { assertBodyAttachmentsLinked } from './attachment-content.js';
import { randomUUID } from 'node:crypto';
import { lockRecoveryCommand } from '../../../db/recovery-command-lock.js';

import { type CreateVocRequest, SHARED_ALLOWLISTS } from '@ap/feature-shared';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import { sanitizeRichContentOrThrow } from '../../../lib/rich-content/sanitize-or-throw.js';
import { listWorkspaceInternalActorContexts } from '../../auth/index.js';
import { assertActiveAnalyticsAreaForManagedSystem } from '../../analytics-areas/index.js';
import {
  LinkAttachmentsRejected,
  linkAttachments,
  linkRejectedFields,
} from '../../attachments/index.js';
import { lockManagedSystem } from '../../managed-systems/index.js';
import { canCreateVoc, listVocCreateTargets } from '../../permissions/voc-create-policy.js';
import { insertVoc, selectVocScreenContext } from '../repo.js';
import { operatorOnlyVocFields } from '../reporter-projection.js';
import { resolveOwner } from '../responsibility.js';
import type { CreateVocActor, VocEnvelope, VocServiceDeps } from '../service.js';
import { nextReporterStates } from '../transitions.js';

import { actorEffectiveScope, inReporterArm } from '../authorization.js';

export function createVocCreateCommands(deps: VocServiceDeps) {
  async function assertOwnerOverride(
    tx: Tx,
    actor: CreateVocActor,
    managedSystemId: string | undefined,
    field: 'owner_user_id' | 'owner_team_id',
  ) {
    const decision = await deps.checkService.checkCapability(
      { ...actor, role_level: actor.role_level ?? 'user' },
      'voc.triage',
      {
        workspace_id: actor.workspace_id,
        ...(managedSystemId ? { managed_system_id: managedSystemId } : {}),
      },
      { tx },
    );
    if (!decision.allow)
      throw new HttpError('validation.unexpected_field', `${field} is server-resolved`, {
        fields: [{ path: [field], code: 'unexpected_field' }],
      });
  }

  // Parsing preflight preserves Reporter's forbidden-field precedence for every
  // raw owner shape. The creation transaction rechecks before any owner write.
  async function assertCreateOwnerOverride(args: {
    actor: CreateVocActor;
    managedSystemId: string | undefined;
    field: 'owner_user_id' | 'owner_team_id';
  }) {
    await deps.db.transaction((tx) =>
      assertOwnerOverride(tx, args.actor, args.managedSystemId, args.field),
    );
  }

  async function createVoc(args: {
    tx: Tx;
    actor: CreateVocActor;
    input: CreateVocRequest;
  }): Promise<VocEnvelope> {
    const { tx, actor, input } = args;

    const explicitOwner = input.owner_user_id !== undefined || input.owner_team_id !== undefined;
    if (explicitOwner) {
      await assertOwnerOverride(
        tx,
        actor,
        input.primary_managed_system_id,
        input.owner_user_id !== undefined ? 'owner_user_id' : 'owner_team_id',
      );
    }

    // 1. FOR UPDATE on parent MS (cross-workspace + archive race).
    const ms = await lockManagedSystem(tx, actor.workspace_id, input.primary_managed_system_id);
    if (!ms) throw new HttpError('not_found.record', 'managed system not found');
    if (ms.archived_at) {
      throw new HttpError('conflict.parent_archived', 'managed system archived', {
        fields: [{ path: ['primary_managed_system_id'], code: 'parent_archived' }],
      });
    }

    // 1b. #1358 (ADR-0113): per-system creation permission, decided under the system lock so a concurrent
    // `voc_create_mode` change cannot slip between the check and the INSERT. After the 404/409 checks above.
    if (
      !(await canCreateVoc(
        deps.checkService,
        { ...actor, role_level: actor.role_level ?? 'user' },
        ms,
        { tx },
      ))
    ) {
      throw new HttpError('permission.denied', 'you cannot file a VOC in this managed system');
    }

    // 2. FOR UPDATE on AA (if supplied) — verify MS match + not archived.
    const area = input.analytics_area_id
      ? await assertActiveAnalyticsAreaForManagedSystem(
          tx,
          actor.workspace_id,
          ms.id,
          input.analytics_area_id,
        )
      : null;
    const owner = await resolveOwner(
      tx,
      deps,
      actor.workspace_id,
      ms,
      area?.owner_team_id ?? null,
      input,
    );

    // 3. Sanitize rich content.
    const sanitized = sanitizeRichContentOrThrow({
      allowlist: SHARED_ALLOWLISTS['voc-description'],
      doc: input.description_rich_content,
      fieldPath: ['description_rich_content'],
    });

    assertBodyAttachmentsLinked(sanitized, input.attachment_ids ?? []);

    // 4. INSERT vocs. `insertVoc` returns `inserted[0]` which is typed as
    // possibly-undefined under noUncheckedIndexedAccess; narrow defensively.
    // PLAN-22 C7b: the legacy `attachment.unsupported_pending_storage_slice`
    // raise has been retired; the storage slice ships, and attachments are
    // linked in step 5 below via `attachment_ids[]`.
    const row = await insertVoc(tx, {
      workspaceId: actor.workspace_id,
      primaryManagedSystemId: input.primary_managed_system_id,
      analyticsAreaId: input.analytics_area_id ?? null,
      reporterId: actor.actor_id,
      title: input.title,
      descriptionRichContent: sanitized,
      sourceContext: input.source_context,
      traceId: input.trace_id ?? null,
      screenContext: input.screen_context ?? null,
      ownerUserId: owner.owner_user_id,
      ownerTeamId: owner.owner_team_id,
    });
    if (!row) {
      throw new Error('insertVoc returned no row');
    }

    // 5. PLAN-22 C7b — atomic attachment linking. Each id must reference an
    // unlinked, actor-owned, non-archived voc_attachments row. Any predicate
    // failure raises validation.failed → tx rolls back (VOC not persisted).
    if (input.attachment_ids && input.attachment_ids.length > 0) {
      try {
        await linkAttachments(tx, {
          attachmentIds: input.attachment_ids,
          parent: { kind: 'voc', vocId: row.id },
          uploaderActorId: actor.actor_id,
        });
      } catch (err) {
        if (err instanceof LinkAttachmentsRejected) {
          throw new HttpError(
            'validation.failed',
            `attachment_ids[${err.index}] rejected: ${err.reason}`,
            linkRejectedFields(err),
          );
        }
        throw err;
      }
    }

    // 6. Audit (same tx, FO ADR-0008).
    await deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'voc_created',
      subject_type: 'voc',
      subject_id: row.id,
      summary: `VOC ${row.displayId} created`,
      detail: {
        ...owner,
        voc_id: row.id,
        workspace_id: actor.workspace_id,
        primary_managed_system_id: row.primaryManagedSystemId,
        analytics_area_id: row.analyticsAreaId,
        reporter_id: row.reporterId,
        source_context: row.sourceContext,
        has_screen_context: row.screenContext !== null,
        attachment_ids: input.attachment_ids ?? [],
      },
    });

    const triageRecipients: string[] = [];
    const workspaceActors = await listWorkspaceInternalActorContexts(tx, actor.workspace_id);
    const triageActors = workspaceActors
      .filter((candidate) => candidate.id !== actor.actor_id)
      .map((candidate) => ({
        actor_id: candidate.id,
        workspace_id: actor.workspace_id,
        role_level: candidate.role_level,
      }));
    const triageSnapshot = await deps.checkService.loadCapabilitySnapshot(
      triageActors,
      ['voc.triage'],
      { tx },
    );
    for (const candidate of triageActors) {
      const scope = await triageSnapshot.scope(candidate, 'voc.triage');
      if (scope.kind === 'all' || scope.managed_system_ids.includes(row.primaryManagedSystemId)) {
        triageRecipients.push(candidate.actor_id);
      }
    }
    await deps.notify(tx, 'voc.submitted', {
      workspace_id: actor.workspace_id,
      actor_ids: triageRecipients,
      subject_id: row.id,
      correlation_id: randomUUID(),
      detail: {
        voc_id: row.id,
        actor_id: actor.actor_id,
        triage_state: 'untriaged',
        reporter_facing_status: row.reporterFacingStatus,
      },
      params: {},
    });

    // 6b. #168 (FO ADR-0034 D6) — enqueue the embedding job. Deliberately the
    // last thing before composing the envelope, and deliberately incapable of
    // failing this write: the enqueuer swallows and logs its own errors, and
    // does not join `tx`. A dropped enqueue costs at most one backfill cycle.
    await deps.embeddingEnqueuer?.enqueue({
      workspaceId: actor.workspace_id,
      vocId: row.id,
      correlationId: randomUUID(),
    });

    // 7. Compose envelope. Fresh VOC: next_actions=[] (frontend Inbox
    // row renders "처리 대기" copy); next_reporter_states reads the
    // transition matrix from #12.
    const nextStates = await nextReporterStates(
      row.reporterFacingStatus,
      tx,
    );
    await deps.recoveryRecorder?.discover(tx, actor.workspace_id, [{ type: 'voc', id: row.id }]);
    const scope = await actorEffectiveScope(tx, {
      ...actor,
      role_level: actor.role_level ?? 'user',
    });
    const isReporterArm = inReporterArm({
      isReporter: true,
      effectiveScope: scope,
      managedSystemId: row.primaryManagedSystemId,
    });

    // The persisted pair is operator-only on the wire; routing metadata stays.
    const { owner_user_id: _ownerUser, owner_team_id: _ownerTeam, ...routing } = owner;
    return {
      id: row.id,
      display_id: row.displayId,
      workspace_id: row.workspaceId,
      primary_managed_system_id: row.primaryManagedSystemId,
      reporter_id: row.reporterId,
      title: row.title,
      description_rich_content: row.descriptionRichContent,
      ...operatorOnlyVocFields({ ...row, severity: null }, isReporterArm),
      reporter_facing_status: row.reporterFacingStatus,
      triage_state: 'untriaged',
      ...routing,
      source_context: row.sourceContext,
      trace_id: row.traceId,
      screen_context: row.screenContext,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      next_actions: [],
      next_reporter_states: nextStates,
      permission_decisions: {},
    };
  }
  // ── Application commands (#392) ───────────────────────────────────────────
  // Caller contract for HTTP and non-HTTP entry: each command owns the
  // complete atomic frame — transaction, advisory lock, idempotency
  // lookup/replay/record — and returns exactly what the routes used to
  // assemble (`{ status, body }`). The Tx-aware functions (createVoc,
  // updateVoc, editVocDescription) are internals shared with cluster
  // candidate-apply and existing tests.
  async function createVocCommand(args: {
    actor: CreateVocActor;
    input: CreateVocRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: VocEnvelope }> {
    const { actor, input, idempotencyKey, requestHash } = args;
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, actor.workspace_id);
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        idempotencyKey,
        requestHash,
        async () => {
          const envelope = await createVoc({ tx, actor, input });
          return { status: 201, body: envelope };
        },
        {
          toStoredBody: (body) => {
            const { screen_context: _omitted, ...receipt } = body;
            return receipt;
          },
          beforeReplay: async ({ body }) => {
            const screenContext = await selectVocScreenContext(tx, actor.workspace_id, body.id);
            const effectiveScope = await actorEffectiveScope(tx, {
              ...actor,
              role_level: actor.role_level ?? 'user',
            });
            const isReporterArm = inReporterArm({
              isReporter: body.reporter_id === actor.actor_id,
              effectiveScope,
              managedSystemId: body.primary_managed_system_id,
            });
            if (!isReporterArm) {
              return { ...body, screen_context: screenContext };
            }
            const { severity, analytics_area_id, owner_user_id, owner_team_id, ...reporter } = body;
            return {
              ...reporter,
              ...operatorOnlyVocFields({
                severity: severity ?? null,
                analyticsAreaId: analytics_area_id ?? null,
                ownerUserId: owner_user_id ?? null,
                ownerTeamId: owner_team_id ?? null,
              }, isReporterArm),
              screen_context: screenContext,
            };
          },
        },
      );
    });
  }
  // GET /vocs/create-targets — the same rule as step 1b for every live system, for the submit form to pre-check.
  async function listCreateTargets(actor: CreateVocActor) {
    return listVocCreateTargets(deps.db, { ...actor, role_level: actor.role_level ?? 'user' });
  }
  return { createVoc, createVocCommand, assertCreateOwnerOverride, listCreateTargets };
}
