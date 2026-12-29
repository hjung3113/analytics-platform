// TypeScript side of the test-database reset policy (#4382). The policy itself lives in one place that the shell
// entry points (test-integration.sh, ci/gate.sh, verify-db.sh) also run:
// ops/platform-api/scripts/db/test-db-guard.mjs. The backend package does not import ops code statically, so
// the script is loaded at runtime by URL, in process: the per-file watch gate costs one load per worker and
// microseconds per file, where a child process per file would have cost tens of milliseconds each.

const GUARD = new URL('../../../../ops/platform-api/scripts/db/test-db-guard.mjs', import.meta.url);
const DB_ENV = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'];

export type TestDbResetVerdict = { mode: 'unit' } | { mode: 'authorized'; target: string };

/**
 * Project-provided context (#4382): the authorized target whose reset and seed completed in this run's global
 * setup. `global-setup.ts` publishes it, `suite-gate.ts` requires it before any database suite is collected.
 */
export const PREPARED_KEY = 'test-db-prepared-target';

declare module 'vitest' {
  interface ProvidedContext {
    [PREPARED_KEY]: string;
  }
}

interface Policy {
  authorizeTestDbReset(env: NodeJS.ProcessEnv): TestDbResetVerdict;
  TestDbRefusedError: new (code: string, message: string) => Error & { code: string };
}

let policy: Promise<Policy> | undefined;

const guardFailed = (): TestDbRefusedError =>
  new TestDbRefusedError(
    'guard-failed',
    'The test-database guard (ops/platform-api/scripts/db/test-db-guard.mjs) could not judge the environment. No database was reached.',
  );

/**
 * Judges the environment before any reset, seed or DB-enabled suite write. Silent (`unit`) only when no database
 * variable is set; throws `TestDbRefusedError` whenever a database is in reach but not explicitly authorized.
 */
export async function authorizeTestDbReset(env: NodeJS.ProcessEnv = process.env): Promise<TestDbResetVerdict> {
  // Nothing to protect, and nothing to load: the DB-free unit path pays nothing for the guard.
  if (!DB_ENV.some((name) => (env[name] ?? '') !== '')) return { mode: 'unit' };

  policy ??= import(GUARD.href) as Promise<Policy>;
  const { authorizeTestDbReset: judge, TestDbRefusedError: Refused } = await policy;
  let verdict: TestDbResetVerdict;
  try {
    verdict = judge(env);
  } catch (error) {
    // The policy's own text names variables and target parts only. Anything else is not echoed: a raw parser
    // or loader error can quote the malformed input being judged.
    if (error instanceof Refused) throw new TestDbRefusedError(error.code, error.message);
    throw guardFailed();
  }
  return verdict;
}

export class TestDbRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TestDbRefusedError';
  }
}
