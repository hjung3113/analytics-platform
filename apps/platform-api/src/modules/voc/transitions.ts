// nextReporterStates — reads the reporter-facing status transition matrix
// from voc.reporter_facing_status_transitions. Service code MUST NOT
// hard-code transitions; always call this reader instead.
//
// Spec: packages/feature/screens/docs/specs/voc.md §4.5
// Refs: Slice 3 #12 Task 6

import type { ReporterFacingStatus } from '@ap/feature-shared/enums';
import { eq } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { reporterFacingStatusTransitions } from '../../db/schema/voc.js';
import type { Tx } from '../../db/tx.js';

export { REPORTER_FACING_STATUSES, type ReporterFacingStatus } from '@ap/feature-shared/enums';

export interface ReporterStateOptions {
  allowed: ReporterFacingStatus[];
  forbidden: Partial<Record<ReporterFacingStatus, string>>;
}

export async function nextReporterStates(
  currentStatus: ReporterFacingStatus,
  tx: Db | Tx,
): Promise<ReporterStateOptions> {
  const rows = await tx
    .select()
    .from(reporterFacingStatusTransitions)
    .where(eq(reporterFacingStatusTransitions.fromStatus, currentStatus));

  const allowed: ReporterFacingStatus[] = [];
  const forbidden: Partial<Record<ReporterFacingStatus, string>> = {};
  for (const r of rows) {
    if (r.allowed) {
      allowed.push(r.toStatus);
    } else if (r.forbiddenReason) {
      forbidden[r.toStatus] = r.forbiddenReason;
    } else {
      // DB CHECK rfst_allowed_no_reason + rfst_disallowed_has_reason guarantee
      // this branch is unreachable. If we hit it, the seed data drifted.
      throw new Error(
        `reporter_facing_status_transitions row violates CHECK: from=${r.fromStatus} to=${r.toStatus} allowed=${r.allowed} reason=${r.forbiddenReason ?? 'null'}`,
      );
    }
  }
  return { allowed, forbidden };
}
