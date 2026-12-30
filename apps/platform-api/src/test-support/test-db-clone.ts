// One database per file (#4451): the authorized target, once reset and seeded, is the TEMPLATE, and every database test file
// starts on a new `CREATE DATABASE ... TEMPLATE` copy. Files that run at the same time never share a database, so one
// suite's cleanup cannot delete another's rows (#1871), and no file sees what an earlier one left. The copy is named after
// the Vitest pool slot and replaced at the next database file there, so a run holds at most one per worker. Keeping one
// clone for all files of a slot was tried: in shuffled runs, leftover audit rows, actors and rate-limit counters failed
// another suite in almost every order.
//
// Clones are made and dropped through CI_PG_ADMIN_URL, because `platform_migrate` has no CREATEDB. Without that URL, with
// TEST_DB_NO_RESET=1 (its purpose is to keep the target's state) or on the development port, no clone is made and the run
// stays one file at a time on the target itself.
//
// Authorization stays with the one policy in `test-db-guard.ts`: a clone environment is the authorized one with only the
// database name replaced, and it is judged again before anything connects.

import { randomBytes } from 'node:crypto';

import { authorizeTestDbReset, TestDbRefusedError } from './test-db-guard.js';

/** Project-provided context: the id of the run whose clones the suites use. Absent when suites run on the target itself. */
export const CLONE_RUN_KEY = 'test-db-clone-run';

declare module 'vitest' {
  interface ProvidedContext {
    [CLONE_RUN_KEY]?: string;
  }
}

const REQUIRED = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID', 'CI_PG_ADMIN_URL'];
const DEV_TARGET = /:5434\//;
// Postgres truncates a longer identifier silently, which could make two clones share a name.
const MAX_IDENTIFIER_BYTES = 63;

/** Whether this environment gives each database file its own clone. `vitest.config.ts` schedules by the same answer. */
export function clonesTestDb(env: NodeJS.ProcessEnv): boolean {
  return (
    REQUIRED.every((name) => (env[name] ?? '') !== '') &&
    env.TEST_DB_NO_RESET !== '1' &&
    !DEV_TARGET.test(env.TEST_DB_RESET_TARGET ?? '')
  );
}

export const newCloneRunId = (): string => randomBytes(4).toString('hex');

export interface CloneAccess {
  adminUrl: string;
  template: string;
  owner: string;
}

const refuseAdmin = (reason: string): TestDbRefusedError =>
  new TestDbRefusedError('admin-url-unusable', `CI_PG_ADMIN_URL ${reason} No database was reached.`);

/** The database name in the grant. */
const targetDatabase = ({ TEST_DB_RESET_TARGET: target = '' }: NodeJS.ProcessEnv): string => target.slice(target.indexOf('/') + 1);

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/** CI_PG_ADMIN_URL once the policy accepts it: the server the grant names, connected to another database than the target. */
export async function authorizeAdminUrl(env: NodeJS.ProcessEnv): Promise<string> {
  const adminUrl = env.CI_PG_ADMIN_URL ?? '';
  const target = targetDatabase(env);
  let onTarget: string;
  let adminDatabase: string;
  try {
    onTarget = withDatabase(adminUrl, target);
    adminDatabase = decodeURIComponent(new URL(adminUrl).pathname.slice(1));
  } catch {
    // The parser's own text may quote the URL.
    throw refuseAdmin('is not a plain PostgreSQL URL.');
  }
  try {
    // The policy compares host, port and database, so the admin URL is judged with the target's database in it.
    await authorizeTestDbReset({ ...env, DATABASE_URL: onTarget, DATABASE_URL_MIGRATE: onTarget });
  } catch (error) {
    if (!(error instanceof TestDbRefusedError)) throw error;
    throw refuseAdmin('must be a plain PostgreSQL URL for the server TEST_DB_RESET_TARGET names.');
  }
  if (adminDatabase === '' || adminDatabase === target) {
    throw refuseAdmin('must name another database than the target (e.g. /postgres): a template cannot have open connections.');
  }
  return adminUrl;
}

/** Admin access for cloning the authorized target. */
export async function authorizeCloneAccess(env: NodeJS.ProcessEnv): Promise<CloneAccess> {
  const verdict = await authorizeTestDbReset(env);
  if (verdict.mode !== 'authorized' || !clonesTestDb(env)) {
    throw new TestDbRefusedError('not-authorized', 'Refusing to clone: no target is authorized for clones in this run.');
  }
  return {
    adminUrl: await authorizeAdminUrl(env),
    template: targetDatabase(env),
    owner: decodeURIComponent(new URL(env.DATABASE_URL_MIGRATE ?? '').username),
  };
}

/** The environment of one clone, judged by the same policy as the target. */
export async function cloneEnv(env: NodeJS.ProcessEnv, database: string): Promise<Record<string, string>> {
  if (Buffer.byteLength(database) > MAX_IDENTIFIER_BYTES) {
    throw new TestDbRefusedError(
      'clone-name-too-long',
      `The clone name ${database} is longer than ${MAX_IDENTIFIER_BYTES} bytes. Use a shorter name for the target database.`,
    );
  }
  const target = env.TEST_DB_RESET_TARGET ?? '';
  const values = {
    DATABASE_URL: withDatabase(env.DATABASE_URL ?? '', database),
    DATABASE_URL_MIGRATE: withDatabase(env.DATABASE_URL_MIGRATE ?? '', database),
    TEST_DB_RESET_TARGET: `${target.slice(0, target.indexOf('/'))}/${database}`,
  };
  await authorizeTestDbReset({ ...env, ...values });
  return values;
}

/**
 * Whether a test file gets a clone: every integration suite, and any other file that names the database variable. The rest
 * (more than half) skip the cost. One that connects anyway fails on `UNCLONED_SLOT`, a database nobody creates.
 */
export const usesTestDb = (path: string, source: string): boolean => path.includes('.integration.test.') || source.includes('DATABASE_URL');

/**
 * Whether a test file may run in a worker whose modules other files already loaded. Importing the modules again for each file
 * took a third of the CI time, so a file gets its own copy only when its source names something that outlives it in a shared
 * worker: a replaced module, a changed clock or global, `process.env`, or the test database. A mention is enough.
 */
export const sharesModules = (path: string, source: string): boolean =>
  !usesTestDb(path, source) && !/\b(?:mock|doMock|hoisted|resetModules|stubEnv|stubGlobal|useFakeTimers)\b|process\.env|globalThis|createRequire/.test(source);

export const UNCLONED_SLOT = 'none';

/** `slot` is VITEST_POOL_ID: 1 to the worker count, never held by two running files at once. */
export const cloneName = (template: string, runId: string, slot: string): string => `${template}_c${runId}_${slot}`;

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

async function onAdmin<T>({ adminUrl }: CloneAccess, run: (query: (text: string) => Promise<{ rows: unknown[] }>) => Promise<T>): Promise<T> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await run((text) => client.query(text));
  } finally {
    await client.end();
  }
}

const errorCode = (error: unknown): string | undefined => (error as { code?: string }).code;

/** Replaces the slot's clone, if an earlier file made one, by a new copy of the template. */
export async function freshClone(access: CloneAccess, database: string): Promise<void> {
  const clone = quoteIdent(database);
  await onAdmin(access, async (query) => {
    await query(`drop database if exists ${clone} with (force)`);
    await query(`create database ${clone} with template ${quoteIdent(access.template)} owner ${quoteIdent(access.owner)}`);
    // Parallel files spend most of their server time waiting for each commit to reach the disk. A clone never outlives
    // its run, so only a server crash could lose anything; what other sessions see does not change.
    await query(`alter database ${clone} set synchronous_commit = off`);
  });
}

/**
 * Drops clones of this template. With a run id: that finished run's clones, connections included. Without, under the
 * lease: what killed runs left behind, except a clone someone is connected to. Only names made by `cloneName` match
 * (repeated for a clone of a clone, which the isolation test makes), so another database whose name starts with the
 * template's is never touched.
 */
export async function dropClones(access: CloneAccess, runId?: string): Promise<void> {
  const made = runId === undefined ? /^(_c[0-9a-f]{8}_\d+)+$/ : new RegExp(`^_c${runId}_\\d+$`);
  await onAdmin(access, async (query) => {
    const { rows } = await query('select datname from pg_database');
    for (const { datname } of rows as { datname: string }[]) {
      if (!datname.startsWith(access.template) || !made.test(datname.slice(access.template.length))) continue;
      try {
        await query(`drop database if exists ${quoteIdent(datname)}${runId === undefined ? '' : ' with (force)'}`);
      } catch (error) {
        if (errorCode(error) !== '55006') throw error; // object_in_use
      }
    }
  });
}
