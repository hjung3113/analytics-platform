// An operator who goes back to an older backend sets pgboss.version down by hand, and the migration ledger then holds the
// schema migration already. upgrade.sh asks the release migrate job to raise the number again; every other start of that job
// leaves it, because the older backend still needs it (docker-migrate-entrypoint.sh, scripts/raise-pgboss-version.mjs).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { type DbHandle, createDb } from '../client.js';

const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const BACKEND = join(__dirname, '..', '..', '..');
const CURRENT = 49;
const PREVIOUS = 30;

const RAISE = ['node', 'scripts/raise-pgboss-version.mjs'];
const RELEASE_JOB = ['sh', 'docker-migrate-entrypoint.sh', 'node_modules/.bin/drizzle-kit', 'migrate'];

describe.skipIf(!(process.env.DATABASE_URL && MIGRATE_URL))('pgboss.version after the migrate job', () => {
  let migrate: DbHandle;
  const scratch = mkdtempSync(join(tmpdir(), 'raise-pgboss-'));

  const run = ([command = '', ...args]: string[], env: Record<string, string> = {}) => {
    const result = spawnSync(command, args, { cwd: BACKEND, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  };
  const versions = async () =>
    (await migrate.pool.query<{ version: number }>('select version from pgboss.version')).rows.map((row) => row.version);
  const setVersion = (version: number) => migrate.pool.query('update pgboss.version set version = $1', [version]);

  beforeAll(() => {
    migrate = createDb(MIGRATE_URL);
  });
  afterEach(async () => {
    await migrate.pool.query('insert into pgboss.version (version) select $1 where not exists (select from pgboss.version)', [
      CURRENT,
    ]);
    await setVersion(CURRENT);
  });
  afterAll(async () => {
    rmSync(scratch, { recursive: true, force: true });
    await migrate?.close();
  });

  it.each([
    ['the migrate image asked by upgrade.sh', RELEASE_JOB, { RAISE_JOB_QUEUE_VERSION: '1' }],
    ['db:migrate', ['pnpm', 'run', 'db:migrate'], {}],
  ])('%s raises a version that was set back', async (_name, command, env) => {
    await setVersion(PREVIOUS);
    const result = run(command, env);
    expect(result.code, result.output).toBe(0);
    expect(await versions()).toEqual([CURRENT]);
  }, 60_000);

  it.each([undefined, '', '0'])('the migrate image leaves a version that was set back when the variable is %j', async (value) => {
    await setVersion(PREVIOUS);
    const result = run(RELEASE_JOB, value === undefined ? {} : { RAISE_JOB_QUEUE_VERSION: value });
    expect(result.code, result.output).toBe(0);
    expect(await versions()).toEqual([PREVIOUS]);
    expect(result.output).toMatch(/pgboss\.version is 30 .*49.* not raised.*upgrade\.sh/);
  }, 60_000);

  it('the migrate image says nothing about a version that is current, and a failed report does not fail the job', async () => {
    const current = run(RELEASE_JOB);
    expect(current.code, current.output).toBe(0);
    expect(current.output).not.toContain('raise-pgboss-version');

    await migrate.pool.query('delete from pgboss.version');
    const unread = run(RELEASE_JOB);
    expect(unread.code, unread.output).toBe(0);
    expect(unread.output).toMatch(/raise-pgboss-version: .*holds 0 rows/);
    expect(await versions()).toEqual([]);
  }, 60_000);

  it('runs for the command the image and both compose files give the migrate job', () => {
    const command = `["${RELEASE_JOB.slice(2).join('", "')}"]`;
    const ops = join(BACKEND, '..', '..', 'ops', 'platform-api');
    for (const file of [
      join(BACKEND, 'Dockerfile'),
      join(ops, 'docker-compose.production.yml'),
      join(ops, 'docker-compose.release.yml'),
    ]) {
      expect(readFileSync(file, 'utf8'), file).toContain(command);
    }
  });

  it.each([CURRENT, CURRENT + 1])('leaves version %i alone', async (version) => {
    await setVersion(version);
    const result = run(RAISE);
    expect(result.code, result.output).toBe(0);
    expect(await versions()).toEqual([version]);
  });

  it('fails and raises nothing when the ledger lacks the migration that brings the version', async () => {
    await setVersion(PREVIOUS);
    const none = run(RAISE, { DRIZZLE_OUT: scratch });
    writeFileSync(join(scratch, `0183_pgboss_schema_${CURRENT}.sql`), 'select 1; -- never applied');
    const notApplied = run(RAISE, { DRIZZLE_OUT: scratch });

    expect(none).toMatchObject({ code: 1, output: expect.stringMatching(/no migration .*_pgboss_schema_49/) });
    expect(notApplied).toMatchObject({ code: 1, output: expect.stringMatching(/0183_pgboss_schema_49 is not applied/) });
    expect(await versions()).toEqual([PREVIOUS]);
  });

  it('fails when it cannot read the version, without printing the password', async () => {
    const wrong = new URL(MIGRATE_URL);
    wrong.password = 'wrong-synthetic-password';
    const refused = run(RAISE, { DATABASE_URL_MIGRATE: wrong.toString() });
    expect(refused).toMatchObject({ code: 1, output: expect.stringMatching(/raise-pgboss-version: /) });
    expect(refused.output).not.toContain('wrong-synthetic-password');

    await migrate.pool.query('delete from pgboss.version');
    expect(run(RAISE)).toMatchObject({ code: 1, output: expect.stringMatching(/pgboss\.version holds 0 rows/) });
  });
});
