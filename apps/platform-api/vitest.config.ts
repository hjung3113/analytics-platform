import { defineConfig } from 'vitest/config';

// Any one of the database variables can enable an integration suite (some gate on DATABASE_URL_MIGRATE alone), so any
// one of them makes the run serial. Without them every integration suite skips and files can run in parallel (#1871).
const databaseEnv = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'].some((name) => Boolean(process.env[name]));

// Vitest 5 applies VITEST_MAX_WORKERS after `fileParallelism: false` has set one worker, so a worker cap in the caller's env
// (a shell profile sets it for every run) would reopen parallel files against the shared database (#3315). The serial run
// takes no cap, so drop it here, where every entry point (the integration script, CI, a bare `vitest run`) passes.
if (databaseEnv) delete process.env.VITEST_MAX_WORKERS;

// Watch entry points (`pnpm test:watch`, the Vitest IDE extension and UI) rerun without calling a global setup
// again once it is loaded, so every test file also passes `suite-gate.ts` before it executes on any run or rerun
// (#4382). The gate is silent and free without a database in the environment.
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./src/test-support/suite-gate.ts'],
    include: ['src/**/*.test.ts'],
    globals: false,
    // Integration suites share a single Postgres (and the migration role's
    // tables). Running test files in parallel causes one suite's
    // `delete from core.sessions ...` cleanup to clobber another suite's
    // active fixtures. With a database in the env, force a single-file-at-a-time
    // pool so the cleanup story is local to each file.
    fileParallelism: !databaseEnv,
    // Truncates + re-seeds when the integration env is exported, so failure
    // counts stop depending on how many times the suite ran before (#205).
    // No-op without DATABASE_URL / DATABASE_URL_MIGRATE / WORKSPACE_ID.
    globalSetup: ['./src/test-support/global-setup.ts'],
  },
});
