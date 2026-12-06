import { type SQL, sql } from 'drizzle-orm';

export interface VfSqlItemRefs {
  reviewState: SQL;
  reviewKind: SQL;
  claimDigest: SQL;
  membershipDigest: SQL;
  evidenceDigest: SQL;
  ruleDigest: SQL;
}

export interface VfSqlDecisionRefs {
  decisionId: SQL;
  choice: SQL;
  snapshotDigest: SQL;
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

/** Matches TS `sameVfReviewBinding(snapshot, item, decision)` across all five binding digests. */
export function vfBindingMatchesSql(snapshotDigest: SQL, item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${decision.snapshotDigest} = ${snapshotDigest}
    and ${decision.claimDigest} = ${item.claimDigest}
    and ${decision.membershipDigest} = ${item.membershipDigest}
    and ${decision.evidenceDigest} = ${item.evidenceDigest}
    and ${decision.ruleDigest} = ${item.ruleDigest})`;
}

/** Matches TS `deriveVfReviewItem().stale` for non-missing tip items. */
export function vfStaleSql(snapshotDigest: SQL, item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${decision.decisionId} is not null and not ${vfBindingMatchesSql(snapshotDigest, item, decision)})`;
}

/** Matches TS `deriveVfReviewItem().pending` (`decidable` and no matching current decision). */
export function vfPendingSql(snapshotDigest: SQL, item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${item.reviewState} = 'decidable' and (${decision.decisionId} is null or not ${vfBindingMatchesSql(snapshotDigest, item, decision)}))`;
}

/** Shared candidate gate for confirmed defects and stale reconfirmation rows. */
export function vfConfirmCandidateSql(item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${item.reviewState} = 'decidable'
    and ${item.reviewKind} = 'defect_candidate'
    and ${decision.decisionId} is not null
    and ${decision.choice} = 'confirm')`;
}

/** Matches TS `deriveVfReviewItem().confirmedDefect`. */
export function vfConfirmedDefectSql(snapshotDigest: SQL, item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${vfConfirmCandidateSql(item, decision)} and ${vfBindingMatchesSql(snapshotDigest, item, decision)})`;
}

/** Matches TS `deriveVfReviewItem().staleReconfirmEligible`. */
export function vfStaleReconfirmEligibleSql(snapshotDigest: SQL, item: VfSqlItemRefs, decision: VfSqlDecisionRefs): SQL {
  return sql`(${vfConfirmCandidateSql(item, decision)} and not ${vfBindingMatchesSql(snapshotDigest, item, decision)})`;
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
