// The isolation itself (#4451), on real databases. This file's own database plays the target: the nested Vitest run below
// resets, seeds and clones it through the real config, global setup and per-file gate.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';

import setup from '../global-setup.js';
import { LOCKS_IN_THIS_DATABASE } from '../lock-scope.js';
import { authorizeCloneAccess, type CloneAccess, CLONE_RUN_KEY, cloneEnv, cloneName, clonesTestDb, dropClones, freshClone } from '../test-db-clone.js';
import { PREPARED_KEY } from '../test-db-guard.js';
import { leaseTarget } from '../test-db-lease.js';

const backendRoot = fileURLToPath(new URL('../../../', import.meta.url));
const vitestCli = join(createRequire(import.meta.url).resolve('vitest/package.json'), '..', 'vitest.mjs');
const LEFTOVER = '_c00000000_1';

describe.skipIf(!clonesTestDb(process.env))('one database per file (#4451)', () => {
  let access: CloneAccess;
  let admin: pg.Client;

  const databases = async (): Promise<string[]> => {
    const { rows } = await admin.query<{ datname: string }>('select datname from pg_database where starts_with(datname, $1) order by 1', [
      `${access.template}_`,
    ]);
    return rows.map((row) => row.datname.slice(access.template.length));
  };

  beforeAll(async () => {
    access = await authorizeCloneAccess(process.env);
    admin = new pg.Client({ connectionString: access.adminUrl });
    await admin.connect();
  });

  afterAll(async () => {
    await dropClones(access);
    await admin.end();
  });

  /** Runs `files` (name → test source) as a nested Vitest run on `workers` slots of this file's database. */
  async function runNested(files: Record<string, string>, workers: number): Promise<void> {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-db-clone-')));
    try {
      writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
      for (const [name, body] of Object.entries(files)) {
        writeFileSync(
          join(dir, `${name}.integration.test.ts`),
          `import { existsSync, writeFileSync } from 'node:fs';
import pg from ${JSON.stringify(createRequire(import.meta.url).resolve('pg'))};
import { expect, it, vi } from ${JSON.stringify(join(backendRoot, 'node_modules/vitest/dist/index.js'))};
const meet = async (step, own, other) => {
  writeFileSync(${JSON.stringify(dir)} + '/' + step + '-' + own, '');
  await vi.waitFor(() => expect(existsSync(${JSON.stringify(dir)} + '/' + step + '-' + other)).toBe(true), { timeout: 20_000, interval: 20 });
};
it('${name}', async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
  await client.connect();
  const sessions = async () => (await client.query('select id from core.sessions')).rows.map((row) => row.id);
  try {
    ${body}
  } finally {
    await client.end();
  }
}, 60_000);
`,
        );
      }
      writeFileSync(
        join(dir, 'vitest.config.ts'),
        `import real from ${JSON.stringify(join(backendRoot, 'vitest.config.ts'))};
const [clone] = real.test.projects;
export default { ...real, test: { ...real.test, dir: ${JSON.stringify(dir)}, projects: [{ test: { ...clone.test, include: ['**/*.integration.test.ts'] } }] } };
`,
      );
      const run = spawnSync(process.execPath, [vitestCli, 'run', '--reporter=json', '--outputFile', join(dir, 'result.json'), '--config', join(dir, 'vitest.config.ts')], {
        cwd: backendRoot,
        env: { ...process.env, VITEST_MAX_WORKERS: String(workers) },
        encoding: 'utf8',
        timeout: 100_000,
      });
      const result = readFileSync(join(dir, 'result.json'), 'utf8');
      expect(run.status, result).toBe(0);
      expect(JSON.parse(result)).toMatchObject({ numPassedTests: 2, numTotalTests: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const insertSession = (id: string): string => `await client.query(\`insert into core.sessions (id, actor_id, workspace_id, expires_at, last_seen_at, created_at)
      select '${id}', id, workspace_id, now() + interval '1 hour', now(), now() from core.actors limit 1\`);`;

  it('keeps two files that delete each other\'s sessions apart while they run at the same time, and leaves no clone', async () => {
    const file = (own: string, other: string): string => `${insertSession(own)}
    await meet('inserted', '${own}', '${other}');
    await client.query("delete from core.sessions where id <> '${own}'");
    await meet('deleted', '${own}', '${other}');
    expect(await sessions()).toEqual(['${own}']);`;
    // What a killed run leaves behind.
    await freshClone(access, `${access.template}${LEFTOVER}`);
    expect(await databases()).toEqual([LEFTOVER]);
    await runNested({ a: file('a', 'b'), b: file('b', 'a') }, 2);
    expect(await databases()).toEqual([]);
  }, 120_000);

  it('gives a file none of the rows an earlier file on the same slot left', async () => {
    const file = (own: string): string => `expect(await sessions()).toEqual([]);
    ${insertSession(own)}`;
    await runNested({ a: file('a'), b: file('b') }, 1);
  }, 120_000);

  /** The real global setup on this file's database, up to the moment its run would start the first test file. */
  async function startRun(): Promise<{ clone: string; teardown: () => Promise<void> }> {
    const provided = new Map<string, unknown>();
    const teardown = await setup({ provide: (key: string, value: unknown) => provided.set(key, value) } as unknown as TestProject);
    if (!teardown) throw new Error('the setup made no clone run');
    return { clone: cloneName(access.template, String(provided.get(CLONE_RUN_KEY)), '1'), teardown };
  }

  const onTemplate = async (text: string): Promise<{ id: string }[]> => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
    await client.connect();
    try {
      return (await client.query<{ id: string }>(text)).rows;
    } finally {
      await client.end();
    }
  };

  it('refuses a second run on the same target and leaves the first one its idle clone and its template', async () => {
    const first = await startRun();
    let second: Awaited<ReturnType<typeof startRun>> | undefined;
    try {
      await freshClone(access, first.clone);
      await onTemplate(`insert into core.sessions (id, actor_id, workspace_id, expires_at, last_seen_at, created_at)
        select 'first-run', id, workspace_id, now() + interval '1 hour', now(), now() from core.actors limit 1`);
      const refusal = await startRun().then(
        (run) => void (second = run),
        (error: Error & { code?: string }) => error,
      );
      expect({ code: refusal?.code, clones: await databases(), rows: await onTemplate('select id from core.sessions') }).toEqual({
        code: 'target-in-use',
        clones: [first.clone.slice(access.template.length)],
        rows: [{ id: 'first-run' }],
      });
      expect(refusal?.message).toContain(access.template);
      expect(refusal?.message).not.toContain('://');
    } finally {
      await second?.teardown();
      await first.teardown();
    }
    // The teardown gave the lease back.
    await (await startRun()).teardown();
    expect(await databases()).toEqual([]);
  }, 60_000);

  it('lets the next run start and clean up once the holder is gone without a teardown', async () => {
    const killed = await startRun();
    try {
      await freshClone(access, killed.clone);
      // Ends the holder's session as a kill would, and waits until the server has let its lock go.
      const { rows } = await admin.query(
        `select pg_terminate_backend(pid, 10000) as ended from pg_locks
          where locktype = 'advisory' and granted and objsubid = 1
            and ((classid::bigint << 32) | objid::bigint) = hashtextextended('test-db-target:' || $1, 0)`,
        [access.template],
      );
      expect(rows).toEqual([{ ended: true }]);
      const next = await startRun();
      try {
        expect(await databases()).toEqual([]);
      } finally {
        await next.teardown();
      }
    } finally {
      await killed.teardown();
    }
  }, 60_000);

  it('gives the target back when the setup fails', async () => {
    const provide = (): never => {
      throw new Error('synthetic setup failure');
    };
    await expect(setup({ provide } as unknown as TestProject)).rejects.toThrow('synthetic setup failure');
    await (await startRun()).teardown();
  }, 60_000);

  /** How a run can reach this file's database. Every kind takes the same lease. */
  const KINDS = {
    'with clones': () => ({}),
    'with clones through another admin database': () => ({ CI_PG_ADMIN_URL: onDatabase(access.adminUrl, 'template1') }),
    'without the admin URL': () => ({ CI_PG_ADMIN_URL: '' }),
    'with TEST_DB_NO_RESET=1': () => ({ TEST_DB_NO_RESET: '1' }),
    'with TEST_DB_NO_RESET=1 and an admin URL the policy refuses': () => ({
      TEST_DB_NO_RESET: '1',
      CI_PG_ADMIN_URL: onDatabase(access.adminUrl, access.template),
    }),
  };
  type Kind = keyof typeof KINDS;
  const envOf = (kind: Kind): Record<string, string> => KINDS[kind]();

  const onDatabase = (url: string, database: string): string => Object.assign(new URL(url), { pathname: `/${database}` }).toString();

  const target = process.env.TEST_DB_RESET_TARGET ?? '';
  const expectTargetFree = async (): Promise<void> => (await leaseTarget(process.env, target))();

  /** The real global setup as a run of this kind calls it. `failingKey`: publishing this value throws. */
  async function startKind(kind: Kind, failingKey?: string): Promise<{ teardown: (() => Promise<void>) | undefined }> {
    const provide = (key: string): void => {
      if (key === failingKey) throw new Error('synthetic setup failure');
    };
    for (const [name, value] of Object.entries(envOf(kind))) vi.stubEnv(name, value);
    try {
      return { teardown: await setup({ provide } as unknown as TestProject) };
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it.each<[Kind, Kind]>([
    ['without the admin URL', 'with clones'],
    ['with clones', 'without the admin URL'],
    ['with TEST_DB_NO_RESET=1', 'with clones'],
    ['with clones', 'with TEST_DB_NO_RESET=1'],
    ['with TEST_DB_NO_RESET=1', 'without the admin URL'],
    ['without the admin URL', 'with TEST_DB_NO_RESET=1'],
    ['with clones through another admin database', 'with clones'],
    ['with clones', 'with clones through another admin database'],
    ['with clones', 'with TEST_DB_NO_RESET=1 and an admin URL the policy refuses'],
  ])('refuses a run %s before it writes while a run %s has the target', async (contender, holder) => {
    const first = await startKind(holder);
    let second: Awaited<ReturnType<typeof startKind>> | undefined;
    try {
      // An idle clone, as the holder has between two files. Copied from template0, because a holder without a usable
      // admin URL is connected to the target.
      await freshClone({ ...access, template: 'template0' }, `${access.template}${LEFTOVER}`);
      await onTemplate('delete from core.sessions'); // a kept database still has the previous case's row
      await onTemplate(`insert into core.sessions (id, actor_id, workspace_id, expires_at, last_seen_at, created_at)
        select 'holder', id, workspace_id, now() + interval '1 hour', now(), now() from core.actors limit 1`);
      const refusal = await startKind(contender).then(
        (run) => void (second = run),
        (error: Error & { code?: string }) => error,
      );
      expect({ code: refusal?.code, clones: await databases(), rows: await onTemplate('select id from core.sessions') }).toEqual({
        code: 'target-in-use',
        clones: [LEFTOVER],
        rows: [{ id: 'holder' }],
      });
      expect(refusal?.message).not.toContain('://');
    } finally {
      await second?.teardown?.();
      await first.teardown?.();
    }
    await expectTargetFree();
  }, 60_000);

  it('never lets two runs that start at the same instant both have the target', async () => {
    const kinds: Kind[] = ['with clones', 'with clones through another admin database', 'without the admin URL'];
    for (let round = 0; round < 20; round += 1) {
      const leases = await Promise.allSettled(kinds.map((kind) => leaseTarget({ ...process.env, ...envOf(kind) }, target)));
      const held = leases.flatMap((lease) => (lease.status === 'fulfilled' ? [lease.value] : []));
      await Promise.all(held.map((release) => release()));
      expect(held.length).toBeLessThanOrEqual(1);
      for (const lease of leases) if (lease.status === 'rejected') expect(lease.reason).toMatchObject({ code: 'target-in-use' });
    }
  }, 60_000);

  it.each<[Kind, string]>([
    ['with clones', CLONE_RUN_KEY],
    ['without the admin URL', PREPARED_KEY],
    ['with TEST_DB_NO_RESET=1', PREPARED_KEY],
  ])('gives the target back when the setup of a run %s fails to publish %s', async (kind, key) => {
    await expect(startKind(kind, key)).rejects.toThrow('synthetic setup failure');
    await expectTargetFree();
  }, 60_000);

  it('does not count a waiter of another clone as a waiter here', async () => {
    const other = `${access.template}_c00000000_2`;
    await freshClone(access, other);
    const { DATABASE_URL_MIGRATE } = await cloneEnv(process.env, other);
    const here = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
    const [holder, waiter] = [0, 1].map(() => new pg.Client({ connectionString: DATABASE_URL_MIGRATE })) as [pg.Client, pg.Client];
    await Promise.all([here, holder, waiter].map((client) => client.connect()));
    const waiting = async (locks: string): Promise<number> =>
      (await here.query<{ n: number }>(`select count(*)::int as n from ${locks} l where l.locktype = 'advisory' and not l.granted`)).rows[0]?.n ?? 0;
    try {
      await holder.query('select pg_advisory_lock(4451)');
      const blocked = waiter.query('select pg_advisory_lock(4451)');
      await expect.poll(() => waiting('pg_locks'), { timeout: 5_000 }).toBeGreaterThan(0);
      expect(await waiting(LOCKS_IN_THIS_DATABASE)).toBe(0);
      await holder.query('select pg_advisory_unlock(4451)');
      await blocked;
    } finally {
      await Promise.all([here, holder, waiter].map((client) => client.end()));
    }
  }, 30_000);
});
