// Read-only comparison of `core.saved_views` with what the Core store would hold (#4481). Prints counts only.
// Usage: node dist/cli/saved-views-compare.js
// Environment: DATABASE_URL (runtime role). Exit 0: every row converts back unchanged; 1: a row differs, or error; 2: usage.
import { isDeepStrictEqual } from 'node:util';

import {
  type LegacyRow, NOT_APPLICABLE_REASONS, type NotApplicableReason, toCoreView, toLegacyRow,
} from '../modules/saved-views/core-view-converter.js';
import { type Queryable, UsageError } from './jobs-inventory.js';
import { createCliPool } from './pool.js';

export interface WorkspaceComparison {
  /** Position in the output, not an identifier. */
  workspace: number;
  rows: Record<LegacyRow['surface'], number>;
  convertible: number;
  notApplicable: Record<NotApplicableReason, number>;
  roundTripDiffers: number;
  nameCollisions: number;
  /** Rows whose `updated_at` is finer than the milliseconds Core keeps. */
  updatedAtRounded: number;
}

/** Every stored row, in workspace order; `created_at` as text, because the driver's `Date` stops at milliseconds. */
export async function readLegacyRows(db: Queryable): Promise<(LegacyRow & { rounded: boolean })[]> {
  const { rows } = await db.query<LegacyRow & { rounded: boolean }>(
    `select id, workspace_id as "workspaceId", actor_id as "actorId", surface, name, filter_payload as "filterPayload",
            created_at::text as "createdAt", updated_at as "updatedAt", date_trunc('milliseconds', updated_at) <> updated_at as rounded
       from core.saved_views order by workspace_id, id`,
  );
  return rows;
}

/** `db` must be one connection: the reads share one read-only snapshot. */
export async function compareSavedViews(db: Queryable): Promise<WorkspaceComparison[]> {
  await db.query('begin transaction isolation level repeatable read read only');
  try {
    const rows = await readLegacyRows(db);
    const existing = await db.query<{ key: string[] }>(
      `select distinct array[workspace_id::text, owner_id::text, menu_id, name] as key
         from platform.saved_views where kind = 'menu-view'`,
    );
    const taken = new Set(existing.rows.map(({ key }) => JSON.stringify(key)));
    const byWorkspace = new Map<string, WorkspaceComparison>();
    for (const { rounded, ...row } of rows) {
      let counts = byWorkspace.get(row.workspaceId);
      if (counts === undefined) {
        counts = {
          workspace: byWorkspace.size + 1,
          rows: { voc: 0, tasks: 0, task_requests: 0, findings: 0 },
          convertible: 0,
          notApplicable: Object.fromEntries(NOT_APPLICABLE_REASONS.map((reason) => [reason, 0])) as Record<NotApplicableReason, number>,
          roundTripDiffers: 0,
          nameCollisions: 0,
          updatedAtRounded: 0,
        };
        byWorkspace.set(row.workspaceId, counts);
      }
      counts.rows[row.surface] += 1;
      if (rounded) counts.updatedAtRounded += 1;
      const result = toCoreView(row);
      if (result.status === 'converted') {
        counts.convertible += 1;
        const { workspaceId, ownerId, menuId, name } = result.view;
        if (taken.has(JSON.stringify([workspaceId, ownerId, menuId, name]))) counts.nameCollisions += 1;
      } else counts.notApplicable[result.reason] += 1;
      if (!isDeepStrictEqual(toLegacyRow(result), row)) counts.roundTripDiffers += 1;
    }
    return [...byWorkspace.values()];
  } finally {
    await db.query('rollback');
  }
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new UsageError('No arguments are supported.');
  const url = process.env.DATABASE_URL;
  if (!url) throw new UsageError('DATABASE_URL is required.');
  const pool = createCliPool({ connectionString: url, max: 1, statement_timeout: 30_000, connectionTimeoutMillis: 10_000 });
  try {
    const client = await pool.connect();
    try {
      const workspaces = await compareSavedViews(client);
      console.info(JSON.stringify(workspaces, null, 2));
      process.exitCode = workspaces.every((entry) => entry.roundTripDiffers === 0) ? 0 : 1;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const invokedAsScript = import.meta.url === `file://${process.argv[1]}` ||
  /(?:^|\/)saved-views-compare\.(?:ts|js)$/.test(process.argv[1] ?? '');
if (invokedAsScript) {
  main().catch((err: unknown) => {
    if (err instanceof UsageError) {
      console.error(`saved-views-compare: ${err.message}`);
      process.exitCode = 2;
    } else {
      console.error(`saved-views-compare failed: ${err instanceof Error ? err.name : typeof err}`);
      process.exitCode = 1;
    }
  });
}
