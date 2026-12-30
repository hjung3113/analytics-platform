import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { configDefaults, defineConfig } from 'vitest/config';
import { testLimits } from '../../tooling/test-support/test-limits.mjs';

import { clonesTestDb, sharesModules } from './src/test-support/test-db-clone.js';

// Any one of the database variables can enable an integration suite (some gate on DATABASE_URL_MIGRATE alone), so any
// one of them counts as a database run. Without them every integration suite skips and files run in parallel (#1871).
const databaseEnv = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'].some((name) => Boolean(process.env[name]));

// With an admin URL every database file gets its own clone of the seeded database (#4451, `test-db-clone.ts`), so files may
// run in parallel. Without one they share the target and run one at a time.
const clones = databaseEnv && clonesTestDb(process.env);

// Vitest 5 applies VITEST_MAX_WORKERS after the config, also over `fileParallelism: false` and over a project's own
// `maxWorkers`, so a cap in the caller's env (a shell profile sets it for every run) would reopen parallel files on the
// shared database (#3315) and widen the serial project. With a database it is read here and dropped, where every entry
// point (the integration script, CI, a bare `vitest run`) passes; only the clone project takes it.
const callerCap = Number.parseInt(process.env.VITEST_MAX_WORKERS ?? '', 10);
if (databaseEnv) delete process.env.VITEST_MAX_WORKERS;

const include = ['src/**/*.test.ts'];
// Run one at a time after the clone project. `artifact-boot` runs the package's own build, whose CPU load would slow every
// file beside it. `mssql-debug` starts a Node process per test, about 4 s each even alone, and one passed the old 5 s test
// timeout beside three other files. `coverage` asserts that a query stays under 10 s; on a new clone, which has no planner
// statistics, it takes 6 s alone and took 11 s beside three other files.
const serialFiles = [
  'src/entrypoints/__tests__/artifact-boot.integration.test.ts',
  'src/modules/log-rules/__tests__/coverage.integration.test.ts',
  'src/modules/menu-dispatch/connectors/sql/__tests__/mssql-debug.test.ts',
];
// Files that leave nothing behind share each worker's loaded modules. Read once per config load: a watch run started before a
// file began to mock a module needs a restart.
const sharedFiles = globSync(include, { cwd: import.meta.dirname }).filter(
  (file) => !serialFiles.includes(file) && sharesModules(file, readFileSync(join(import.meta.dirname, file), 'utf8')),
);
const ownModules = (name: string, exclude: string[], maxWorkers?: number) => ({
  test: { name, include, exclude: [...configDefaults.exclude, ...sharedFiles, ...exclude], maxWorkers },
});
// A group of its own, or a worker that switches between projects starts again and loads its modules anew.
const shared = (maxWorkers?: number) => ({
  test: { name: 'shared', include: sharedFiles, isolate: false, maxWorkers, sequence: { groupOrder: 2 } },
});
const cloneWorkers = callerCap > 0 ? callerCap : 1;

// Watch entry points (`pnpm test:watch`, the Vitest IDE extension and UI) rerun without calling a global setup
// again once it is loaded, so every test file also passes `suite-gate.ts` before it executes on any run or rerun
// (#4382). The gate is silent and free without a database in the environment.
export default defineConfig({
  test: {
    ...testLimits,
    environment: 'node',
    setupFiles: ['./src/test-support/suite-gate.ts'],
    globals: false,
    // Truncates + re-seeds when the integration env is exported, so failure
    // counts stop depending on how many times the suite ran before (#205).
    // No-op without DATABASE_URL / DATABASE_URL_MIGRATE / WORKSPACE_ID. Runs once per run, also with projects.
    globalSetup: ['./src/test-support/global-setup.ts'],
    ...(clones
      ? {
          // Projects inherit the options above. `include` is set per project only, because inherited arrays are joined.
          projects: [
            ownModules('clone', serialFiles, cloneWorkers),
            shared(cloneWorkers),
            // Vitest requires a group of its own for a different worker count.
            { test: { name: 'serial', include: serialFiles, maxWorkers: 1, sequence: { groupOrder: 1 } } },
          ],
        }
      : {
          projects: databaseEnv ? [ownModules('isolated', [], 1), shared(1)] : [ownModules('isolated', []), shared()],
          // Suites that share one Postgres delete each other's `core.sessions` rows when files run in parallel, so
          // without clones a database means a single-file-at-a-time pool.
          fileParallelism: !databaseEnv,
        }),
  },
});
