// VOC detail read and post-write envelope assembly.
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import type { Db } from '../../../db/client.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import { isRequestableDenial } from '../../permissions/check-service.js';
import { readClientErrorIdentity } from '../../platform-port/read-projections.js';
import {
  actorEffectiveScope,
  actorReadScope,
  actorTriageScope,
  inReporterArm,
} from '../authorization.js';
import { readVocFollowUpState } from '../no-follow-up-repository.js';
import type { ReadActorContext, VocReadServiceDeps } from '../read-service.js';
import * as repoRead from '../repo-read.js';
import type { VocReadRow } from './repository-shared.js';
import { operatorOnlyVocFields } from '../reporter-projection.js';
import { type ReporterFacingStatus, nextReporterStates } from '../transitions.js';
import { encodeConversationCursor } from './cursor.js';
import {
  mapAttachmentRow,
  mapConversationRowsWithAttachments,
  mapSimilarItems,
} from './mappers.js';
import { msInScope } from './scope.js';

// #606: only the operational (non-reporter-arm) reader sees whether the trace id matches a client error
// report; a reporter or public reader never does, so a typed id cannot probe another person's report.
async function resolveErrorReport(
  db: Db | Tx,
  row: VocReadRow,
  isReporterArm: boolean,
): Promise<VocDetailEnvelope['error_report'] | undefined> {
  if (isReporterArm) return undefined;
  if (row.traceId === null) return null;
  const hit = await readClientErrorIdentity(db, row.workspaceId, row.traceId);
  return hit === null
    ? { reported: false, menu_id: null, path: null, name: null, reported_at: null }
    : {
        reported: true,
        menu_id: hit.menuId,
        path: hit.path,
        name: hit.name,
        reported_at: hit.receivedAt.toISOString(),
      };
}

function buildFullDetailEnvelope(args: {
  row: VocReadRow;
  primaryMs: string;
  isReporterArm: boolean;
  canReadPostponement: boolean;
  followUp: VocDetailEnvelope['follow_up'] | undefined;
  errorReport: VocDetailEnvelope['error_report'] | undefined;
  similarCount: number;
  similarItems: Parameters<typeof mapSimilarItems>[0];
  vocAttRows: Parameters<typeof mapAttachmentRow>[0][];
  nextStates: {
    allowed: VocDetailEnvelope['next_reporter_states']['allowed'];
    forbidden: Record<string, string>;
  };
  linkedExecution: VocDetailEnvelope['linked_execution'];
  links: VocDetailEnvelope['links'];
  conversationTimeline: VocDetailEnvelope['conversation_timeline'];
  convNextCursor: string | undefined;
  convHasMore: boolean;
  permissionDecisions: Record<string, unknown>;
}): VocDetailEnvelope {
  const {
    row,
    primaryMs,
    isReporterArm,
    canReadPostponement,
    followUp,
    errorReport,
    similarCount,
    similarItems,
    vocAttRows,
    nextStates,
    linkedExecution,
    links,
    conversationTimeline,
    convNextCursor,
    convHasMore,
    permissionDecisions,
  } = args;
  return {
    id: row.id,
    display_id: row.displayId,
    title: row.title,
    primary_managed_system_id: primaryMs,
    reporter_id: row.reporterId,
    ...operatorOnlyVocFields(row, isReporterArm),
    ...(canReadPostponement
      ? { review_postponed_at: row.triageStateReviewPostponedAt?.toISOString() ?? null }
      : {}),
    ...(followUp ? { follow_up: followUp } : {}),
    reporter_facing_status:
      row.reporterFacingStatus as VocDetailEnvelope['reporter_facing_status'],
    triage_state: row.triageState as VocDetailEnvelope['triage_state'],
    source_context: row.sourceContext as VocDetailEnvelope['source_context'],
    trace_id: row.traceId,
    screen_context: row.screenContext ?? null,
    ...(errorReport !== undefined ? { error_report: errorReport } : {}),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    ...(!isReporterArm
      ? {
          similar_count: similarCount,
          similar: mapSimilarItems(similarItems),
        }
      : {}),
    // PLAN-22 §Bug-1: detail row also carries attachment_count (matches the
    // shared schema which extends vocListItemSchema).
    attachment_count: vocAttRows.length,
    description_rich_content: row.descriptionRichContent,
    next_actions: [],
    next_reporter_states: {
      allowed: nextStates.allowed,
      forbidden: nextStates.forbidden as Record<
        VocDetailEnvelope['reporter_facing_status'],
        string
      >,
    },
    linked_execution: linkedExecution,
    ...(links !== undefined ? { links } : {}),
    conversation_timeline: conversationTimeline,
    // conversation_page.cursor uses exactOptionalPropertyTypes: build without key when absent.
    conversation_page:
      convNextCursor !== undefined
        ? { cursor: convNextCursor, has_more: convHasMore }
        : { has_more: convHasMore },
    permission_decisions: permissionDecisions,
    // PLAN-22 §Bug-1: VOC-body linked attachments.
    attachments: vocAttRows.map(mapAttachmentRow),
  };
}

export function createVocDetailReaders(deps: VocReadServiceDeps) {
  // ── resolveVocAccess ──────────────────────────────────────────────────────
  //
  // The ONE VOC read-authority decision (fetch + scopes + access matrix),
  // shared by getVocDetail and resolveVocReference so a Task-detail reference
  // can never disagree with the VOC detail read. Throws `not_found.record` when
  // the actor may not see the VOC at all (existence is not revealed).

  async function resolveVocAccess(args: { actor: ReadActorContext; vocId: string; tx?: Tx }) {
    const { actor, vocId } = args;
    const db = args.tx ?? deps.db;

    // ── 1. Fetch VOC ────────────────────────────────────────────────────────
    const row = await repoRead.selectVocByIdForRead(db, actor.workspace_id, vocId);
    if (!row) throw new HttpError('not_found.record', 'VOC not found');

    // ── 2. Resolve scopes in parallel ───────────────────────────────────────
    const [readScope, effectiveScope, triageScope] = await Promise.all([
      actorReadScope(db, actor),
      actorEffectiveScope(db, actor),
      actorTriageScope(db, actor),
    ]);

    // ── 3. Compute access flags ──────────────────────────────────────────────
    const isReporter = row.reporterId === actor.actor_id;
    const primaryMs = row.primaryManagedSystemId;
    const msInReadScope = msInScope(readScope, primaryMs);
    const msInEffectiveScope = msInScope(effectiveScope, primaryMs);
    const canTriage = msInScope(triageScope, primaryMs);
    const isReporterArm = inReporterArm({
      isReporter,
      effectiveScope,
      managedSystemId: primaryMs,
    });

    // ── 4. Access matrix ─────────────────────────────────────────────────────
    const etag = `W/"${row.updatedAt.toISOString()}"`;

    if (!msInReadScope && !isReporter && !msInEffectiveScope) {
      // 404 to prevent existence probe.
      throw new HttpError('not_found.record', 'VOC not found');
    }

    const kind: 'full' | 'summary' =
      !msInReadScope && !isReporter && msInEffectiveScope ? 'summary' : 'full';

    return {
      kind,
      row,
      readScope,
      msInReadScope,
      canTriage,
      isReporter,
      isReporterArm,
      primaryMs,
      etag,
    };
  }

  // ── buildSummaryEnvelope ──────────────────────────────────────────────────
  //
  // The ONE summary projection (id, display id, Managed System, reporter-facing
  // status, created_at, `_self` decision). Shared by getVocDetail and the
  // post-write path so a write response can never carry more than the read.

  async function buildSummaryEnvelope(args: {
    actor: ReadActorContext;
    row: { id: string; displayId: string; reporterFacingStatus: ReporterFacingStatus; createdAt: Date };
    primaryMs: string;
    tx?: Tx;
  }): Promise<VocSummaryEnvelope> {
    const { actor, row, primaryMs } = args;
    const decision = await deps.checkService.checkCapability(
      {
        actor_id: actor.actor_id,
        workspace_id: actor.workspace_id,
        role_level: actor.role_level,
      },
      'voc.read',
      { workspace_id: actor.workspace_id, managed_system_id: primaryMs },
      args.tx ? { tx: args.tx } : {},
    );

    let selfDecision: Record<string, unknown>;
    if (!decision.allow && isRequestableDenial(decision.reason)) {
      selfDecision = {
        state: 'request_access',
        requestable_permission: {
          permission: 'voc.read',
          managed_system_id: primaryMs,
          reason_required: false,
        },
      };
    } else if (!decision.allow) {
      selfDecision = {
        state: 'blocked_not_requestable',
        reason: decision.reason,
      };
    } else {
      // Should not reach here (actor has read access → msInReadScope would be true).
      // Guard: treat as blocked to avoid data leak.
      selfDecision = { state: 'blocked_not_requestable', reason: 'unknown' };
    }

    return {
      id: row.id,
      display_id: row.displayId,
      primary_managed_system_id: primaryMs,
      reporter_facing_status:
        row.reporterFacingStatus as VocSummaryEnvelope['reporter_facing_status'],
      created_at: row.createdAt.toISOString(),
      permission_decisions: { _self: selfDecision },
    };
  }

  // ── resolveVocDisplayId (#731) ────────────────────────────────────────────
  //
  // Display id → id for /nav/resolve. Resolves the id first, then maps THE
  // canonical access decision (resolveVocAccess, the same one getVocDetail
  // uses — no duplicated permission predicates, #423): the detail 404 arm
  // (missing/archived/foreign-workspace row OR out-of-effective-scope
  // anti-probe) maps to null; a FULL or SUMMARY verdict counts as readable.
  async function resolveVocDisplayId(args: {
    actor: ReadActorContext;
    displayId: string;
  }): Promise<{ id: string } | null> {
    const row = await repoRead.selectVocIdByDisplayId(
      deps.db,
      args.actor.workspace_id,
      args.displayId,
    );
    if (!row) return null;
    try {
      const access = await resolveVocAccess({ actor: args.actor, vocId: row.id });
      return { id: access.row.id };
    } catch (error) {
      if (error instanceof HttpError && error.code === 'not_found.record') return null;
      throw error;
    }
  }

  // ── getVocDetail ──────────────────────────────────────────────────────────

  async function getVocDetail(args: {
    actor: ReadActorContext;
    vocId: string;
  }): Promise<
    | { kind: 'full'; envelope: VocDetailEnvelope; etag: string }
    | { kind: 'summary'; envelope: VocSummaryEnvelope; etag: string }
  > {
    const { actor, vocId } = args;

    const {
      kind,
      row,
      readScope,
      msInReadScope,
      canTriage,
      isReporter,
      isReporterArm,
      primaryMs,
      etag,
    } = await resolveVocAccess({ actor, vocId });

    if (kind === 'summary') {
      return {
        kind: 'summary',
        envelope: await buildSummaryEnvelope({ actor, row, primaryMs }),
        etag,
      };
    }

    // ── FULL path (msInReadScope || isReporter) ────────────────────────────

    // ── 5. Load inline conversation (first 50 entries) ───────────────────────
    const convResult = await repoRead.selectConversationPage(deps.db, {
      workspaceId: actor.workspace_id,
      vocId,
      actorId: actor.actor_id,
      canTriage,
      isReporter,
      limit: 50,
    });

    // ── 5b. PLAN-22 §Bug-1: VOC-body attachments + per-comment attachments ──
    // Fetched in parallel — one query for VOC-body attachments, one bulk
    // query for ALL inline comment-attached rows (no N+1).
    const commentIds = convResult.entries.map((e) => e.id);
    const [vocAttRows, commentAttachmentsMap, similarCount, similarItems] = await Promise.all([
      repoRead.selectVocAttachments(deps.db, actor.workspace_id, vocId),
      repoRead.selectAttachmentsForComments(deps.db, actor.workspace_id, commentIds),
      repoRead.selectSimilarVocCount(deps.db, {
        workspaceId: actor.workspace_id,
        sourceVocId: vocId,
        primaryManagedSystemId: primaryMs,
        actorId: actor.actor_id,
        readScope,
      }),
      repoRead.selectSimilarVocItems(deps.db, {
        workspaceId: actor.workspace_id,
        sourceVocId: vocId,
        primaryManagedSystemId: primaryMs,
        actorId: actor.actor_id,
        readScope,
      }),
    ]);
    const links = await deps.entityLinksService.listLinks({
      actor,
      endpoint: { type: 'voc', id: vocId },
    });

    const conversationTimeline = mapConversationRowsWithAttachments(
      convResult.entries,
      commentAttachmentsMap,
    );
    let convNextCursor: string | undefined;
    if (convResult.hasMore && convResult.nextCursor) {
      convNextCursor = encodeConversationCursor(convResult.nextCursor);
    }

    // ── 6. Next reporter states ──────────────────────────────────────────────
    const nextStates = await nextReporterStates(
      row.reporterFacingStatus,
      deps.db,
    );

    // ── 7. Permission decisions seed ─────────────────────────────────────────
    const permissionDecisionsSeed = await repoRead.selectPermissionDecisionsSeed(
      deps.db,
      actor.workspace_id,
      vocId,
    );

    const permissionDecisions: Record<string, unknown> =
      permissionDecisionsSeed !== null && typeof permissionDecisionsSeed === 'object'
        ? (permissionDecisionsSeed as Record<string, unknown>)
        : {};

    // ── 8. Compose full envelope ─────────────────────────────────────────────
    const followUp = !isReporterArm
      ? await readVocFollowUpState(deps.db, actor.workspace_id, vocId, canTriage)
      : undefined;
    const errorReport = await resolveErrorReport(deps.db, row, isReporterArm);
    const linkedExecution = await deps.entityLinksService.readVocFollowUp({ actor, vocId });
    const envelope = buildFullDetailEnvelope({
      row,
      primaryMs,
      isReporterArm,
      canReadPostponement: msInReadScope && canTriage,
      followUp,
      errorReport,
      similarCount,
      similarItems,
      vocAttRows,
      nextStates,
      linkedExecution,
      links,
      conversationTimeline,
      convNextCursor,
      convHasMore: convResult.hasMore,
      permissionDecisions,
    });

    return { kind: 'full', envelope, etag };
  }
  // ── resolveWriteResponseAccess / composeDetailEnvelope ────────────────────
  // Post-write response projection (#1187). The write already succeeded for an
  // actor authorised to WRITE (e.g. voc.triage only), which does not imply
  // voc.read, so the response follows the same read matrix as GET /vocs/:id,
  // decided by resolveVocAccess inside the write transaction (no second
  // predicate): `full` → the caller's full projection; `summary` → the
  // VocSummaryEnvelope. A not_found.record here cannot happen for a triage
  // writer (triage ⊂ effective scope); if it does it propagates and the tx
  // rolls back — there is no third shape.
  //
  // Uses the supplied `tx` so the returned envelope reflects writes made in
  // the same transaction (e.g. status change, new conversation row).

  async function resolveWriteResponseAccess(args: {
    tx: Tx;
    actor: ReadActorContext;
    vocId: string;
  }): Promise<{ kind: 'full' } | { kind: 'summary'; envelope: VocSummaryEnvelope }> {
    const { tx, actor, vocId } = args;
    const access = await resolveVocAccess({ actor, vocId, tx });
    if (access.kind === 'full') return { kind: 'full' };
    return {
      kind: 'summary',
      envelope: await buildSummaryEnvelope({
        actor,
        row: access.row,
        primaryMs: access.primaryMs,
        tx,
      }),
    };
  }

  async function composeDetailEnvelope(args: {
    tx: Tx;
    actor: ReadActorContext;
    vocId: string;
  }): Promise<VocDetailEnvelope | VocSummaryEnvelope> {
    const { tx, actor, vocId } = args;

    const access = await resolveVocAccess({ actor, vocId, tx });
    if (access.kind === 'summary') {
      return buildSummaryEnvelope({ actor, row: access.row, primaryMs: access.primaryMs, tx });
    }
    const { row, primaryMs, readScope, canTriage, isReporter, isReporterArm } = access;

    // Inline conversation (first 50 entries).
    const convResult = await repoRead.selectConversationPage(tx, {
      workspaceId: actor.workspace_id,
      vocId,
      actorId: actor.actor_id,
      canTriage,
      isReporter,
      limit: 50,
    });

    // PLAN-22 §Bug-1: VOC-body + per-comment attachments, hydrated inside tx
    // so the post-write envelope reflects link rows written in the same tx
    // (e.g. a public_update that just attached files).
    const commentIds = convResult.entries.map((e) => e.id);
    const [vocAttRows, commentAttachmentsMap, similarCount, similarItems] = await Promise.all([
      repoRead.selectVocAttachments(tx, actor.workspace_id, vocId),
      repoRead.selectAttachmentsForComments(tx, actor.workspace_id, commentIds),
      repoRead.selectSimilarVocCount(tx, {
        workspaceId: actor.workspace_id,
        sourceVocId: vocId,
        primaryManagedSystemId: primaryMs,
        actorId: actor.actor_id,
        readScope,
      }),
      repoRead.selectSimilarVocItems(tx, {
        workspaceId: actor.workspace_id,
        sourceVocId: vocId,
        primaryManagedSystemId: primaryMs,
        actorId: actor.actor_id,
        readScope,
      }),
    ]);
    // FO ADR-0047: listLinks is the single read authority on the focus VOC
    // (voc.read deny-first, or reporter). This post-write path also serves
    // triage-only writers (e.g. public updates), so an unreadable focus must
    // yield no links rather than 404-ing the write's response envelope —
    // duplicating the read check here would fork the authority (repo-read's
    // admin 'all' scope ignores explicit voc.read denies; listLinks does not).
    const links = await deps.entityLinksService.listLinks({
      actor,
      endpoint: { type: 'voc', id: vocId },
      onUnreadableFocus: 'empty',
      tx,
    });

    const conversationTimeline = mapConversationRowsWithAttachments(
      convResult.entries,
      commentAttachmentsMap,
    );
    let convNextCursor: string | undefined;
    if (convResult.hasMore && convResult.nextCursor) {
      convNextCursor = encodeConversationCursor(convResult.nextCursor);
    }

    // Next reporter states.
    const nextStates = await nextReporterStates(
      row.reporterFacingStatus,
      tx,
    );

    // Permission decisions seed.
    const permissionDecisionsSeed = await repoRead.selectPermissionDecisionsSeed(
      tx,
      actor.workspace_id,
      vocId,
    );
    const permissionDecisions: Record<string, unknown> =
      permissionDecisionsSeed !== null && typeof permissionDecisionsSeed === 'object'
        ? (permissionDecisionsSeed as Record<string, unknown>)
        : {};

    const followUp = !isReporterArm
      ? await readVocFollowUpState(tx, actor.workspace_id, vocId, canTriage)
      : undefined;
    const errorReport = await resolveErrorReport(tx, row, isReporterArm);
    const linkedExecution = await deps.entityLinksService.readVocFollowUp({ actor, vocId, tx });
    return buildFullDetailEnvelope({
      row,
      primaryMs,
      isReporterArm,
      canReadPostponement: false,
      followUp,
      errorReport,
      similarCount,
      similarItems,
      vocAttRows,
      nextStates,
      linkedExecution,
      links,
      conversationTimeline,
      convNextCursor,
      convHasMore: convResult.hasMore,
      permissionDecisions,
    });
  }
  return {
    resolveVocAccess,
    resolveVocDisplayId,
    getVocDetail,
    composeDetailEnvelope,
    resolveWriteResponseAccess,
  };
}
