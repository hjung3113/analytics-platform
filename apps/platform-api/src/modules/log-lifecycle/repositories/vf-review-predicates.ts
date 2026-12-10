import { type SQL, sql } from 'drizzle-orm';

import { VF_LEGACY_DEFECT_CHOICES } from '../domain/vf-item-decision.js';

export interface VfSqlItemRefs {
  reviewState: SQL;
  claimDigest: SQL;
  membershipDigest: SQL;
  evidenceDigest: SQL;
  ruleDigest: SQL;
}

export interface VfSqlDecisionRefs {
  decisionId: SQL;
  choice: SQL;
  classification: SQL;
  /** The raw `review_kind` of the item row at the decision's own revision (`vfDecidedReviewKindSql`). */
  decidedReviewKind: SQL;
  claimDigest: SQL;
  membershipDigest: SQL;
  evidenceDigest: SQL;
  ruleDigest: SQL;
}

export type VfQueueOrder = 'oldest' | 'newest';
export type VfKeysetAfter = { time: number; requestId: string; itemId: string };

/** Millisecond-truncated UTC timestamp matching JS `Date.getTime()` precision and the partial btree indexes. */
export function vfUtcMsSql(col: SQL): SQL {
  return sql`date_trunc('milliseconds', ${col} at time zone 'UTC')`;
}

export function vfUtcMsParamSql(ms: number): SQL {
  return sql`date_trunc('milliseconds', ${new Date(ms).toISOString()}::timestamptz at time zone 'UTC')`;
}

/**
 * The raw `review_kind` stored on the item row at the revision a decision was made against: a primary-key lookup on
 * `vf_review_item` (`vf_review_item_pk`), NULL when the row is absent. `vf_review_item` is append-only, so the row never changes.
 */
export function vfDecidedReviewKindSql(decision: { workspaceId: SQL; requestId: SQL; verdictRevision: SQL; itemId: SQL }): SQL {
  return sql`(select di.review_kind from log_lifecycle.vf_review_item di
    where di.workspace_id = ${decision.workspaceId} and di.request_id = ${decision.requestId}
      and di.verdict_revision = ${decision.verdictRevision} and di.item_id = ${decision.itemId})`;
}

/** Matches TS `sameVfReviewBinding(item, decision)` across the four item digests. */
export function vfBindingMatchesSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${decision.claimDigest} = ${item.claimDigest}
    and ${decision.membershipDigest} = ${item.membershipDigest}
    and ${decision.evidenceDigest} = ${item.evidenceDigest}
    and ${decision.ruleDigest} = ${item.ruleDigest})`;
}

/** Matches TS `deriveVfReviewItem().stale` for non-missing tip items. */
export function vfStaleSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${decision.decisionId} is not null and not ${vfBindingMatchesSql(item, decision)})`;
}

/** Matches TS `deriveVfReviewItem().pending` (`decidable` and no matching current decision). */
export function vfPendingSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${item.reviewState} = 'decidable' and (${decision.decisionId} is null or not ${vfBindingMatchesSql(item, decision)}))`;
}

/** Shared candidate gate for confirmed defects and stale reconfirmation rows; matches TS `isVfDefectDecision`. */
export function vfConfirmCandidateSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${item.reviewState} = 'decidable'
    and ${decision.decisionId} is not null
    and case when ${decision.classification} is null
      then ${decision.choice} in (${sql.join(VF_LEGACY_DEFECT_CHOICES.map(choice => sql`${choice}`), sql`, `)})
        and ${decision.decidedReviewKind} is not distinct from 'defect_candidate'
      else ${decision.classification} = 'defect' end)`;
}

/** Matches TS `deriveVfReviewItem().confirmedDefect`. */
export function vfConfirmedDefectSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${vfConfirmCandidateSql(item, decision)} and ${vfBindingMatchesSql(item, decision)})`;
}

/** Matches TS `deriveVfReviewItem().staleReconfirmEligible`. */
export function vfStaleReconfirmEligibleSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${vfConfirmCandidateSql(item, decision)} and not ${vfBindingMatchesSql(item, decision)})`;
}

/**
 * Keyset cursor filter matching JS `compareKey(row, after, direction) > 0`:
 * time ASC/DESC at UTC millisecond precision, then `request_id` ASC, then `item_id` byte order (`COLLATE "C"`) ASC.
 */
export function vfKeysetAfterSql(
  timeCol: SQL,
  requestIdCol: SQL,
  itemIdCol: SQL,
  order: VfQueueOrder,
  after: VfKeysetAfter | null,
): SQL {
  if (!after) return sql`true`;
  const timeExpr = vfUtcMsSql(timeCol);
  const afterExpr = vfUtcMsParamSql(after.time);
  const tieBreak = sql`(${requestIdCol}, ${itemIdCol} collate "C") > (${after.requestId}::uuid, ${after.itemId} collate "C")`;
  if (order === 'oldest') {
    return sql`(${timeExpr} >= ${afterExpr} and (${timeExpr} > ${afterExpr} or ${tieBreak}))`;
  }
  return sql`(${timeExpr} <= ${afterExpr} and (${timeExpr} < ${afterExpr} or ${tieBreak}))`;
}

export function vfOrderBySql(timeCol: SQL, requestIdCol: SQL, itemIdCol: SQL, order: VfQueueOrder): SQL {
  const timeExpr = vfUtcMsSql(timeCol);
  const dir = order === 'newest' ? sql`desc` : sql`asc`;
  return sql`${timeExpr} ${dir}, ${requestIdCol} asc, ${itemIdCol} collate "C" asc`;
}
