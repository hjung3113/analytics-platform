// Best-effort planner statistics refresh after bulk writes to the knowledge search tables (#3441).
// Calls the schema-owner SECURITY DEFINER function `knowledge.analyze_search_tables()` (migration 0153)
// because `platform_app` does not own the tables and a direct `ANALYZE` is a silent no-op on PG 16.
// Call strictly AFTER the bulk write transaction commits (outside any write transaction) so a rollback
// cannot leave a half state and an ANALYZE failure never fails an already-committed write.

import { sql } from 'drizzle-orm';

import type { Db } from '../../../db/client.js';
import type { Tx } from '../../../db/tx.js';
import { type JobLog, errorFields } from '../../../lib/job-log.js';

export const SEARCH_ANALYZED_TABLES = [
  'search_document',
  'search_outbox',
  'knowledge_item',
  'knowledge_item_revision',
  'item_event_relation_record',
  'item_revision_subject',
  'item_link',
  'software_version',
  'equipment_model',
  'object_access_rule',
  'spec_concept_mapping',
] as const;

export type AnalyzeSource =
  | 'import_apply'
  | 'search_backfill'
  | 'search_generation_switch'
  | 'search_generation_purge';

export type AnalyzeLog = Pick<JobLog, 'warn'>;

/**
 * Refreshes planner statistics on the knowledge search tables after a bulk write commits.
 * Swallows and logs any error because ANALYZE is a post-commit planner hint and must not fail
 * an already-committed import or backfill (e.g. on lock or statement timeout).
 */
export async function analyzeSearchTables(
  db: Db,
  { source, log, shouldAnalyze }: { source: AnalyzeSource; log?: AnalyzeLog | undefined; shouldAnalyze?: ((tx: Tx) => Promise<boolean>) | undefined },
): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      // PostgreSQL arms statement_timeout before it enters the function.
      await tx.execute(sql`SET LOCAL statement_timeout = '1s'`);
      if (shouldAnalyze && !(await shouldAnalyze(tx))) return false;
      await tx.execute(sql`SELECT knowledge.analyze_search_tables()`);
      return true;
    });
  } catch (err) {
    // ANALYZE is post-commit maintenance: log bounded error fields and let the committed write succeed.
    const meta = { source, ...errorFields(err) };
    if (log) log.warn('knowledge.analyze_search_tables failed', meta);
    else console.warn('knowledge.analyze_search_tables failed', meta);
    return false;
  }
}
