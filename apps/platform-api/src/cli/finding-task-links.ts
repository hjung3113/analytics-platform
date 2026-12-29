// Read-only comparison of each Finding's linked Task with its active Entity Links. Counts only: no id or title.
// Usage: node dist/cli/finding-task-links.js
// Environment: DATABASE_URL (runtime role), WORKSPACE_ID. Exit 0: compared, whatever the counts; 1: error;
// 2: usage, or a workspace that is not in the database.
import { createDb } from '../db/client.js';
import { driverError } from '../lib/pg-unique-violation.js';
import { compareFindingTaskLinks } from '../modules/findings/task-link-comparison.js';
import { UsageError } from './jobs-inventory.js';
import { reportedByQuery } from './pool.js';

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new UsageError('No arguments are supported.');
  const { DATABASE_URL: url, WORKSPACE_ID: workspaceId } = process.env;
  if (!url || !workspaceId) throw new UsageError('DATABASE_URL and WORKSPACE_ID are required.');
  const handle = createDb(url, {
    budgets: {
      poolMax: 1,
      acquireTimeoutMs: 10_000,
      statementTimeoutMs: 30_000,
      lockTimeoutMs: 10_000,
      idleInTransactionTimeoutMs: 30_000,
    },
    onPoolError: reportedByQuery,
  });
  try {
    const comparison = await compareFindingTaskLinks(handle.db, workspaceId);
    if (!comparison) throw new UsageError('WORKSPACE_ID names no workspace in this database.');
    console.info(JSON.stringify(comparison, null, 2));
  } finally {
    await handle.close();
  }
}

if (/(?:^|\/)finding-task-links\.(?:ts|js)$/.test(process.argv[1] ?? '')) {
  main().catch((err: unknown) => {
    if (err instanceof UsageError) {
      console.error(`finding-task-links: ${err.message}`);
      process.exitCode = 2;
    } else {
      const cause = driverError(err);
      console.error(`finding-task-links failed: ${cause instanceof Error ? cause.name : typeof cause}`);
      process.exitCode = 1;
    }
  });
}
