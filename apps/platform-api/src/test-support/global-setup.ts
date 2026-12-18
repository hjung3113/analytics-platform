// vitest globalSetup — runs once per `vitest run`, before any test file.
//
// Restores the database to its post-seed state so every run is a first run.
// See `reset-database.ts` for why (#205).
//
// Silent and DB-free unless any database variable is set: the default gate
// (`pnpm --filter @ap/platform-api test` with no env exported) skips all 90 integration
// suites, so there is nothing to reset and nothing to seed.
//
// With a database in reach — full or partial — the run is authorized first (#4382,
// `test-db-guard.ts`): an explicit TEST_DB_ALLOW_RESET=1 scoped to the effective host,
// port and database of both URLs. The authorization precedes everything that can write:
// the reset, the seed, and (TEST_DB_NO_RESET=1) the suites that run without a reset.

import type { TestProject } from 'vitest/node';

import { createDb } from '../db/client.js';
import { runSeed } from '../seed/index.js';
import { resetDatabase } from './reset-database.js';
import { PREPARED_KEY, authorizeTestDbReset } from './test-db-guard.js';

export default async function setup(project: TestProject): Promise<void> {
  const verdict = await authorizeTestDbReset();
  if (verdict.mode === 'unit') return;

  if (process.env.TEST_DB_NO_RESET === '1') {
    console.warn(
      `[global-setup] TEST_DB_NO_RESET=1 — skipping reset of ${verdict.target}. Failure counts will ` +
        'depend on how many times this suite has already run against this ' +
        'database (#205).',
    );
    project.provide(PREPARED_KEY, verdict.target);
    return;
  }

  const { tablesTruncated } = await resetDatabase(process.env.DATABASE_URL_MIGRATE ?? '');

  const handle = createDb(process.env.DATABASE_URL ?? '');
  try {
    await runSeed(handle);
  } finally {
    await handle.close();
  }

  // Reached only after the reset and the seed completed and the seed handle closed: a rerun in watch mode skips
  // this setup, and `suite-gate.ts` lets a suite run only when this value is present for the same target.
  project.provide(PREPARED_KEY, verdict.target);
  console.warn(`[global-setup] reset ${tablesTruncated} tables and re-seeded ${verdict.target} before the run.`);
}
