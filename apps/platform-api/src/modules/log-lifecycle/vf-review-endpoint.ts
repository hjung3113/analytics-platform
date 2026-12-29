import { VF_REVIEW_EXCEPTIONS } from '@ap/feature-shared';
import { z } from 'zod';

import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { viewerOf } from '../log-knowledge/index.js';
import { markTypedHandler, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { readVfDecisionClass } from './domain/vf-item-decision.js';
import { vfRowId } from './domain/vf-human-input.js';
import { compareVfItemId, deriveVfReview, emptyVfReviewCounts, matchesVfReviewFilter } from './domain/vf-review-derive.js';
import { vfItemIdField } from './domain/vf-review-snapshot.js';
import { actorIsHuman } from './repositories/gate.js';
import { readVfFollowups } from './repositories/vf-followups.js';
import { vfItemIssueLinkStates } from './repositories/vf-item-issue-links.js';
import { currentVfDecisionBindings } from './repositories/vf-item-decisions.js';
import {
  readCurrentVfItems, readMissingVfItems, readVfAttemptTarget, readVfDecisionActorNames,
  readVfDecisionHistory, readVfItemDetail, readVfRecommendation, readVfVisibleRuleLinks,
} from './repositories/vf-review-read.js';
import { currentVfReviewSnapshot } from './repositories/vf-review-snapshots.js';
import { VF_FOLLOWUP_REQUEST_PERMISSION } from './vf-followup-actions.js';
import { VF_ITEM_DECIDE_PERMISSION } from './vf-item-decision-action.js';
import { createSealedCursor } from '../../lib/cursor/sealed-cursor.js';
import { VF_CURSOR_MAX_LENGTH, vfReviewCursorExpiry, vfReviewCursorSchema } from './vf-review-cursor.js';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const querySchema = z.object({
  roundId: vfRowId, requestId: vfRowId, attemptId: vfRowId, itemId: vfItemIdField.optional(),
  filter: z.enum(['all', 'pending']).default('all'),
  exceptions: z.array(z.enum(VF_REVIEW_EXCEPTIONS)).max(VF_REVIEW_EXCEPTIONS.length).default([]),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(VF_CURSOR_MAX_LENGTH).optional(),
}).strict();
const badParams = { outcome: 'error', data: null, message: 'invalid VF review params' } as const;
const badCursor = { outcome: 'error', data: null, message: 'cursor_invalid' } as const;
const notFound = { outcome: 'ok', data: null } as const;

type Decision = Awaited<ReturnType<typeof currentVfDecisionBindings>>[number];

async function permissionFlags(deps: LogLifecycleDeps, tx: Tx, actor: PlatformActor, roundOpen: boolean) {
  if (currentAuthContext().kind === 'token' || !await actorIsHuman(tx, actor.workspace_id, actor.actor_id)) {
    return { canDecide: false, canRequestFollowup: false };
  }
  const scope = { workspace_id: actor.workspace_id };
  const check = (capability: typeof VF_ITEM_DECIDE_PERMISSION.capability | typeof VF_FOLLOWUP_REQUEST_PERMISSION.capability) =>
    deps.checkService.checkCapability(actor, capability, scope, { tx }).then(result => result.allow);
  return {
    canDecide: roundOpen && await check(VF_ITEM_DECIDE_PERMISSION.capability),
    canRequestFollowup: await check(VF_FOLLOWUP_REQUEST_PERMISSION.capability),
  };
}

export function vfReviewEndpoint(deps: LogLifecycleDeps) {
  const cursors = createSealedCursor(vfReviewCursorSchema);
  return markTypedHandler({
    spec: {
      id: 'logLifecycle.vfReviewItems' as const, menuId: 'log-model-round', paramKeys: Object.keys(querySchema.shape),
      permission: 'platform:view', requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    authorize: (actor, tx) => holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => querySchema.safeParse(params).success ? { ok: true } : { ok: false, message: badParams.message },
    async handle({ actor, params }) {
      const parsed = querySchema.safeParse(params);
      if (!parsed.success) return badParams;
      const { roundId, requestId, attemptId, itemId, filter, limit, cursor } = parsed.data;
      const exceptions = [...new Set(parsed.data.exceptions)].sort();
      const viewer = viewerOf(actor);
      return deps.db.transaction(async tx => {
        const target = await readVfAttemptTarget(tx, viewer, { roundId, requestId, attemptId });
        if (!target) return notFound;

        const tip = await currentVfReviewSnapshot(tx, viewer, requestId);
        const snapshot = tip?.attemptId === attemptId ? tip : null;
        const cursorBinding = ['vfReviewItems', viewer.workspaceId, viewer.actorId, roundId, requestId, attemptId,
          filter, exceptions, 'itemId:asc', limit, snapshot?.verdictRevision ?? null];
        const prior = cursor ? cursors.decode(cursorBinding, cursor) : null;
        if (cursor && (!prior || prior.after.requestId !== requestId)) return badCursor;

        const { roundStatus, ...metadata } = target;
        const roundOpen = roundStatus === 'open';
        const flags = await permissionFlags(deps, tx, actor, roundOpen);
        if (!snapshot) {
          return { outcome: 'ok' as const, data: {
            verdictRevision: null, decisionSetDigest: null, counts: emptyVfReviewCounts(),
            rows: [], selected: null, nextCursor: null,
            apply: { included: [], excluded: [], missingCount: 0 },
            followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
            ...flags,
          } };
        }

        const { verdictRevision } = snapshot;
        const current = await readCurrentVfItems(tx, viewer, requestId, verdictRevision);
        const decisions = await currentVfDecisionBindings(tx, viewer, requestId);
        const currentIds = new Set(current.map(item => item.itemId));
        const hasMissing = decisions.some(decision => !currentIds.has(decision.itemId));
        const missing = hasMissing ? await readMissingVfItems(tx, viewer, requestId, verdictRevision) : [];
        const followups = await readVfFollowups(tx, viewer, requestId);
        const review = deriveVfReview(current, missing, decisions, roundOpen ? 'open' : 'closed', followups.lastSuccessfulApply);
        const eligible = review.rows.filter(row => matchesVfReviewFilter(row, filter, exceptions) &&
          (!prior || compareVfItemId(row, prior.after) > 0));
        const window = eligible.slice(0, limit);
        const last = window.at(-1);
        const nextCursor = last && eligible.length > limit ? cursors.encode(cursorBinding, {
          after: { requestId, itemId: last.itemId }, expires: prior?.expires ?? vfReviewCursorExpiry(),
        }) : null;

        const selectedRow = itemId ? review.rows.find(row => row.itemId === itemId) : undefined;
        const selectedKey = selectedRow && [...current, ...missing].find(item => item.itemId === selectedRow.itemId);
        const detail = selectedKey ? await readVfItemDetail(tx, viewer, { requestId, ...selectedKey }) : null;
        const history = detail ? await readVfDecisionHistory(tx, viewer, requestId, detail.item.itemId) : null;
        const actorIds = new Set(history?.entries.map(decision => decision.actorId));
        for (const row of window) {
          const decision = row.currentDecision ?? row.previousDecision;
          if (decision) actorIds.add(decision.actorId);
        }
        for (const { decision } of review.apply.included) {
          if (decision) actorIds.add(decision.actorId);
        }
        const actors = await readVfDecisionActorNames(tx, viewer, [...actorIds]);
        // #3809 d/e: the link state of each shown item, its issue id only when the viewer can see it; one statement for the page.
        const linkOf = await vfItemIssueLinkStates(tx, viewer, [...window, ...(selectedRow ? [selectedRow] : [])]
          .map(row => ({ requestId, itemId: row.itemId })));
        const summary = (decision: Pick<Decision, 'decisionId' | 'choice' | 'classification' | 'actorId' | 'recordedAt' | 'decisionVersion'>) => ({
          decisionId: decision.decisionId, choice: decision.choice, classification: readVfDecisionClass(decision),
          actor: { id: decision.actorId, displayName: actors.get(decision.actorId) ?? '' },
          recordedAt: decision.recordedAt.toISOString(), version: decision.decisionVersion,
        });
        const rowOut = ({ currentDecision, previousDecision, applyDecision: _apply, applyExclusionReason: _excluded,
          canDecide: _decidable, ...row }: typeof review.rows[number]) => ({
          ...row, ...metadata, roundId, requestId, attemptId,
          currentDecision: currentDecision && summary(currentDecision),
          previousDecision: previousDecision && summary(previousDecision),
          ...linkOf({ requestId, itemId: row.itemId }),
        });
        const selected = detail && selectedRow && history ? {
          ...rowOut(selectedRow),
          binding: {
            verdictRevision: detail.item.verdictRevision, snapshotDigest: detail.snapshotDigest,
            claimDigest: detail.item.claimDigest, membershipDigest: detail.item.membershipDigest,
            evidenceDigest: detail.item.evidenceDigest, ruleDigest: detail.item.ruleDigest,
          },
          reason: history.entries.at(0)?.reason ?? null,
          holdReasonCode: detail.item.holdReasonCode, candidateReasonCode: detail.item.candidateReasonCode,
          contentRef: detail.item.contentRef, membersRef: detail.item.membersRef, evidenceRefs: detail.item.evidenceRefs,
          ruleResultIds: await readVfVisibleRuleLinks(tx, viewer, detail.attemptId, detail.item.ruleResultIds ?? []),
          checkIds: detail.item.checkIds, memberCount: detail.item.memberCount,
          stableKey: detail.item.stableKey, logRefs: detail.item.logRefs ?? [],
          recommendation: await readVfRecommendation(tx, viewer, detail.item.recommendation),
          decisions: history.entries.map(decision => ({ ...summary(decision), reason: decision.reason })),
          hasMoreDecisions: history.hasMoreDecisions,
        } : null;

        return { outcome: 'ok' as const, data: {
          verdictRevision, decisionSetDigest: review.decisionSetDigest, counts: review.counts,
          rows: window.map(rowOut), selected, nextCursor,
          followups: { ...followups, updateNeeded: review.updateNeeded },
          apply: { ...review.apply, included: review.apply.included.map(item => ({
            ...item, decision: item.decision && summary(item.decision),
          })) },
          ...flags,
        } };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },
  } satisfies MenuEndpointDeclaration);
}
