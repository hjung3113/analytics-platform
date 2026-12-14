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
import { type ReporterStateOptions, reporterStateOptions } from './domain/reporter-status.js';

export { REPORTER_FACING_STATUSES, type ReporterFacingStatus } from '@ap/feature-shared/enums';

export async function nextReporterStates(
  currentStatus: ReporterFacingStatus,
  tx: Db | Tx,
): Promise<ReporterStateOptions> {
  const rows = await tx
    .select()
    .from(reporterFacingStatusTransitions)
    .where(eq(reporterFacingStatusTransitions.fromStatus, currentStatus));

  return reporterStateOptions(rows);
}
