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
// In a run with clones (#4451) it then points a database file at its own new copy of the prepared database: both URLs and the
// grant. Setup files run before the test module is imported, so a suite that reads the URLs at module level sees
// the clone.
//
// Silent and free without a database in the environment.

import { readFile } from 'node:fs/promises';

import { expect, inject } from 'vitest';

import { authorizeCloneAccess, CLONE_RUN_KEY, cloneEnv, cloneName, freshClone, UNCLONED_SLOT, usesTestDb } from './test-db-clone.js';
import { authorizeTestDbReset, PREPARED_KEY, TestDbRefusedError } from './test-db-guard.js';

const verdict = await authorizeTestDbReset();
const cloneRun = inject(CLONE_RUN_KEY);
const prepared = inject(PREPARED_KEY);
// A worker of the `shared` project keeps the environment its first file left: the database of this run that nobody creates.
const uncloned = verdict.mode !== 'unit' && cloneRun && prepared && verdict.target === cloneName(prepared, cloneRun, UNCLONED_SLOT);
if (verdict.mode !== 'unit' && !uncloned && prepared !== verdict.target) {
  throw new TestDbRefusedError(
    'setup-incomplete',
    `Refusing to run a database suite: no completed reset and seed of ${verdict.target} is recorded for this Vitest project. Either the global setup failed, or the database variables were set only in the Vitest project's test.env. Fix the setup error, or set DATABASE_URL, DATABASE_URL_MIGRATE, WORKSPACE_ID and the TEST_DB_* grant in the process environment before launching Vitest (shell or the IDE run configuration).`,
  );
}

if (verdict.mode !== 'unit' && cloneRun && !uncloned) {
  const access = await authorizeCloneAccess(process.env);
  const path = expect.getState().testPath ?? '';
  const needsClone = usesTestDb(path, await readFile(path, 'utf8'));
  const database = cloneName(access.template, cloneRun, needsClone ? (process.env.VITEST_POOL_ID ?? '') : UNCLONED_SLOT);
  const env = await cloneEnv(process.env, database);
  if (needsClone) await freshClone(access, database);
  Object.assign(process.env, env);
}
