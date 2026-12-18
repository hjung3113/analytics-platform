// Per-file gate for the watch entry points (`pnpm test:watch`, the Vitest IDE extension and UI) — #4382.
//
// `global-setup.ts` refuses an unauthorized database target before the first run, but Vitest keeps the loaded
// global setup and skips calling it again on a rerun, so a throwing first run would otherwise be followed by
// reruns whose suites write to the refused database. This setup file runs before every test file on every run
// and rerun, with the same policy, in process (a few microseconds per file).
//
// It also binds every database suite to a completed preparation of the same target: the global setup publishes the
// target through the Vitest project only after its reset and seed completed (or the explicit authorized no-reset
// decision). A rerun after a failed seed, or database variables that reached this worker through the Vitest
// project's `test.env` alone, finds nothing published and is refused here.
//
// Silent and free without a database in the environment.

import { inject } from 'vitest';

import { authorizeTestDbReset, PREPARED_KEY, TestDbRefusedError } from './test-db-guard.js';

const verdict = await authorizeTestDbReset();
if (verdict.mode !== 'unit' && inject(PREPARED_KEY) !== verdict.target) {
  throw new TestDbRefusedError(
    'setup-incomplete',
    `Refusing to run a database suite: no completed reset and seed of ${verdict.target} is recorded for this Vitest project. Either the global setup failed, or the database variables were set only in the Vitest project's test.env. Fix the setup error, or set DATABASE_URL, DATABASE_URL_MIGRATE, WORKSPACE_ID and the TEST_DB_* grant in the process environment before launching Vitest (shell or the IDE run configuration).`,
  );
}
