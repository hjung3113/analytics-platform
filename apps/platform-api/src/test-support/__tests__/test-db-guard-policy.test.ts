// The reset policy itself (#4382), judged in process through the same bridge the bootstrap, the reset helper and
// the per-file gate use. Synthetic URLs only; nothing connects. The real entry points are exercised end to end in
// `test-db-reset-bootstrap.test.ts`, the shell ones in ops/platform-api/scripts/test-integration.test.mjs and
// scripts/db/test-db-guard.test.mjs.

import { createRequire } from 'node:module';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { authorizeTestDbReset, TestDbRefusedError } from '../test-db-guard.js';
import { resetDatabase } from '../reset-database.js';

// Stands in for the connection: the boundary test must prove no pool is ever built, so nothing may reach pg.
const connect = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../../db/client.js', () => ({
  createDb: (url: string) => {
    connect.calls.push(url);
    throw new Error('stub connection: nothing reaches pg');
  },
}));

const SECRET = 'synthetic-password-value';
const TARGET = 'db.invalid:5439/platform_synthetic';
const url = (role: string, target = TARGET): string => `postgres://${role}:${SECRET}@${target}`;
const FULL = {
  NODE_ENV: 'test',
  DATABASE_URL: url('platform_app'),
  DATABASE_URL_MIGRATE: url('platform_migrate'),
  WORKSPACE_ID: '00000000-0000-0000-0000-000000000001',
};
const GRANT = { TEST_DB_ALLOW_RESET: '1', TEST_DB_RESET_TARGET: TARGET };
const AUTHORIZED = { ...FULL, ...GRANT };

type Vars = Record<string, string | undefined>;

/** The refusal the policy gives, or the marker that it did not refuse. */
async function refusalOf(vars: Vars): Promise<{ code: string; message: string }> {
  try {
    await authorizeTestDbReset({ ...vars });
    return { code: 'authorized', message: '' };
  } catch (error) {
    if (!(error instanceof TestDbRefusedError)) throw error;
    return { code: error.code, message: error.message };
  }
}

const touched = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID', 'TEST_DB_ALLOW_RESET', 'TEST_DB_RESET_TARGET', 'TEST_DB_NO_RESET', 'PLATFORM_API_ALLOW_DEV_DB'];
const saved = Object.fromEntries(touched.map((name) => [name, process.env[name]]));

describe('test database reset policy (#4382)', () => {
  afterEach(() => {
    for (const name of touched) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('stays silent with no database environment', async () => {
    expect(await authorizeTestDbReset({ PATH: '/bin' })).toEqual({ mode: 'unit' });
  });

  it.each([
    ['TEST_DB_ALLOW_RESET absent', {}],
    ['TEST_DB_ALLOW_RESET=true', { TEST_DB_ALLOW_RESET: 'true' }],
    ['TEST_DB_ALLOW_RESET=yes', { TEST_DB_ALLOW_RESET: 'yes' }],
    ['TEST_DB_ALLOW_RESET=01', { TEST_DB_ALLOW_RESET: '01' }],
    ['TEST_DB_NO_RESET=1 alone', { TEST_DB_NO_RESET: '1' }],
    ['a grant naming a target that no URL uses', { TEST_DB_ALLOW_RESET: '1', TEST_DB_RESET_TARGET: 'db.invalid:5439/platform_other' }],
  ])('refuses an ungranted full environment: %s', async (_name, extra) => {
    const refusal = await refusalOf({ ...FULL, ...extra });
    expect(refusal.code).not.toBe('authorized');
    expect(refusal.message).not.toContain(SECRET);
  });

  it.each(['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'] as const)(
    'refuses a partial environment without %s, whatever else is set',
    async (missing) => {
      const { [missing]: _dropped, ...vars } = AUTHORIZED;
      const refusal = await refusalOf({ ...vars, TEST_DB_NO_RESET: '1' });
      expect(refusal.code).toBe('partial-env');
      expect(refusal.message).toContain('WORKSPACE_ID');
    },
  );

  it('keeps the production refusal ahead of any grant', async () => {
    const refusal = await refusalOf({ ...AUTHORIZED, NODE_ENV: 'production' });
    expect(refusal.code).toBe('production');
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['a bare host', 'db.invalid'],
    ['without a port', 'db.invalid/platform_synthetic'],
    ['with a path', 'db.invalid:5439/somewhere/platform_synthetic'],
    ['an empty database', 'db.invalid:5439/'],
    ['a URL', url('platform_app')],
    ['a zero-padded port', 'db.invalid:05439/platform_synthetic'],
    ['port zero', 'db.invalid:0/platform_synthetic'],
    ['port above 65535', 'db.invalid:70000/platform_synthetic'],
  ])('refuses a grant whose target is %s', async (_name, target) => {
    const refusal = await refusalOf({ ...FULL, TEST_DB_ALLOW_RESET: '1', TEST_DB_RESET_TARGET: target });
    expect(refusal.code).toBe('grant-malformed');
  });

  const ambiguous: [string, string][] = [
    ['query port overrides the authority', 'db.invalid:5439/platform_synthetic?port=5434'],
    ['query host overrides the authority', 'db.invalid:5439/platform_synthetic?host=other.invalid'],
    ['query hostaddr', 'db.invalid:5439/platform_synthetic?hostaddr=10.0.0.1'],
    ['query user', 'db.invalid:5439/platform_synthetic?user=postgres'],
    ['query database', 'db.invalid:5439/platform_synthetic?dbname=platform_other'],
    ['query options', 'db.invalid:5439/platform_synthetic?options=-csearch_path=x'],
    ['query service', 'db.invalid:5439/platform_synthetic?service=prod'],
    ['repeated ssl parameter', 'db.invalid:5439/platform_synthetic?sslmode=disable&sslmode=require'],
    ['a fragment', 'db.invalid:5439/platform_synthetic#x'],
    ['a host list', 'db.invalid,other.invalid:5439/platform_synthetic'],
    ['an escaped host', 'db%2Einvalid:5439/platform_synthetic'],
    ['a unix socket path', '/tmp:5439/platform_synthetic'],
    ['a socket directory', '%2Ftmp:5439/platform_synthetic'],
    ['no explicit user', `db.invalid:5439/platform_synthetic?password=${SECRET}`],
    ['a non-postgres scheme', `x://platform_app:${SECRET}@db.invalid:5439/platform_synthetic`],
    ['an empty path', 'db.invalid:5439'],
    ['not a URL at all', `${SECRET}@db.invalid`],
  ];
  for (const variable of ['DATABASE_URL', 'DATABASE_URL_MIGRATE']) {
    it.each(ambiguous)(`${variable} that is ambiguous (%s) is refused without exposing it`, async (_name, target) => {
      const refusal = await refusalOf({ ...AUTHORIZED, [variable]: url('platform_app', target) });
      expect(refusal.code).toBe('url-unusable');
      expect(refusal.message).toContain(variable);
      expect(refusal.message).not.toContain(SECRET);
    });
  }

  it.each([
    ['DATABASE_URL', { DATABASE_URL: url('platform_app', 'other.invalid:5439/platform_synthetic') }, 'host'],
    ['DATABASE_URL', { DATABASE_URL: url('platform_app', 'db.invalid:5440/platform_synthetic') }, 'port'],
    ['DATABASE_URL', { DATABASE_URL: url('platform_app', 'db.invalid:5439/platform_other') }, 'database'],
    ['DATABASE_URL_MIGRATE', { DATABASE_URL_MIGRATE: url('platform_migrate', 'other.invalid:5439/platform_synthetic') }, 'host'],
    ['DATABASE_URL_MIGRATE', { DATABASE_URL_MIGRATE: url('platform_migrate', 'db.invalid:5440/platform_synthetic') }, 'port'],
    ['DATABASE_URL_MIGRATE', { DATABASE_URL_MIGRATE: url('platform_migrate', 'db.invalid:5439/platform_other') }, 'database'],
  ])('%s whose %s differs from the grant is refused', async (variable, vars, part) => {
    const refusal = await refusalOf({ ...AUTHORIZED, ...vars });
    expect(refusal.code).toBe('target-mismatch');
    expect(refusal.message).toContain(variable);
    expect(refusal.message).toContain(part);
    expect(refusal.message).not.toContain(SECRET);
  });

  it.each([
    ['the URL port is the effective one, PGPORT ignored', { DATABASE_URL: url('platform_app', 'db.invalid:5439/platform_synthetic') }, { PGPORT: '5432' }, true],
    ['PGPORT fills an absent URL port', { DATABASE_URL: url('platform_app', 'db.invalid/platform_synthetic') }, { PGPORT: '5439' }, true],
    ['the pg default 5432 applies when neither names a port', { DATABASE_URL: url('platform_app', 'db.invalid/platform_synthetic') }, {}, false],
    ['a zero-padded URL port is the plain port', { DATABASE_URL: url('platform_app', 'db.invalid:05439/platform_synthetic') }, {}, true],
    ['PGHOST, PGUSER and PGDATABASE do not override an explicit URL', {}, { PGHOST: 'other.invalid', PGUSER: 'postgres', PGDATABASE: 'platform_other' }, true],
  ])('effective target: %s', async (_name, vars, pg, authorized) => {
    const refusal = await refusalOf({ ...AUTHORIZED, ...vars, ...pg });
    expect(refusal.code).not.toContain(SECRET);
    expect(refusal.code === 'authorized').toBe(authorized);
    if (!authorized) expect(refusal.code).toBe('target-mismatch');
  });

  it('authorizes distinct roles on one target and reports the target only', async () => {
    // The URL usernames are not part of the verdict: a username is treated like a credential.
    expect(await authorizeTestDbReset({ ...AUTHORIZED })).toEqual({ mode: 'authorized', target: TARGET });
    expect(
      await authorizeTestDbReset({
        ...AUTHORIZED,
        DATABASE_URL: `postgres://platform_migrate:${SECRET}@${TARGET}`,
        DATABASE_URL_MIGRATE: `postgres://platform_app:${SECRET}@${TARGET}`,
      }),
    ).toEqual({ mode: 'authorized', target: TARGET });
  });

  it.each([
    ['the development port with a grant', { TEST_DB_RESET_TARGET: 'localhost:5434/platform', DATABASE_URL: url('platform_app', 'localhost:5434/platform'), DATABASE_URL_MIGRATE: url('platform_migrate', 'localhost:5434/platform') }, 'dev-port'],
    ['the development port with TEST_DB_NO_RESET only', { TEST_DB_ALLOW_RESET: undefined, TEST_DB_RESET_TARGET: 'localhost:5434/platform', DATABASE_URL: url('platform_app', 'localhost:5434/platform'), DATABASE_URL_MIGRATE: url('platform_migrate', 'localhost:5434/platform'), TEST_DB_NO_RESET: '1' }, 'not-authorized'],
    ['PLATFORM_API_ALLOW_DEV_DB=1 without a grant', { TEST_DB_ALLOW_RESET: undefined, PLATFORM_API_ALLOW_DEV_DB: '1' }, 'not-authorized'],
    ['PLATFORM_API_ALLOW_DEV_DB=1 on a grant for another database', { PLATFORM_API_ALLOW_DEV_DB: '1', TEST_DB_RESET_TARGET: 'localhost:5434/platform_other', DATABASE_URL: url('platform_app', 'localhost:5434/platform_other'), DATABASE_URL_MIGRATE: url('platform_migrate', 'localhost:5434/platform_other') }, 'dev-target-unexpected'],
    ['PLATFORM_API_ALLOW_DEV_DB=1 on a grant for a remote host', { PLATFORM_API_ALLOW_DEV_DB: '1', TEST_DB_RESET_TARGET: 'db.invalid:5434/platform', DATABASE_URL: url('platform_app', 'db.invalid:5434/platform'), DATABASE_URL_MIGRATE: url('platform_migrate', 'db.invalid:5434/platform') }, 'dev-target-unexpected'],
    ['PLATFORM_API_ALLOW_DEV_DB=1 under production', { PLATFORM_API_ALLOW_DEV_DB: '1', TEST_DB_RESET_TARGET: 'localhost:5434/platform', DATABASE_URL: url('platform_app', 'localhost:5434/platform'), DATABASE_URL_MIGRATE: url('platform_migrate', 'localhost:5434/platform'), NODE_ENV: 'production' }, 'production'],
    ['PLATFORM_API_ALLOW_DEV_DB=1 beside a mismatching URL', { PLATFORM_API_ALLOW_DEV_DB: '1', TEST_DB_RESET_TARGET: 'localhost:5434/platform', DATABASE_URL: url('platform_app', 'localhost:5434/platform'), DATABASE_URL_MIGRATE: url('platform_migrate', 'localhost:5439/platform') }, 'target-mismatch'],
  ])('development database: %s is refused', async (_name, vars, code) => {
    const refusal = await refusalOf({ ...AUTHORIZED, ...vars });
    expect(refusal.code).toBe(code);
    expect(refusal.message).not.toContain(SECRET);
  });

  it.each(['localhost', '127.0.0.1'])('development database: the standard local target on %s is authorized with both opt-ins', async (host) => {
    const target = `${host}:5434/platform`;
    const verdict = await authorizeTestDbReset({
      ...FULL,
      TEST_DB_ALLOW_RESET: '1',
      TEST_DB_RESET_TARGET: target,
      PLATFORM_API_ALLOW_DEV_DB: '1',
      DATABASE_URL: url('platform_app', target),
      DATABASE_URL_MIGRATE: url('platform_migrate', target),
    });
    expect(verdict.mode).toBe('authorized');
  });

  it('ignores an inherited PLATFORM_API_ALLOW_DEV_DB=1 on a disposable target', async () => {
    const refusal = await refusalOf({ ...AUTHORIZED, PLATFORM_API_ALLOW_DEV_DB: '1' });
    expect(refusal.code).toBe('authorized');
  });
});

// The pinned pg client reads the URL its own way (pg-connection-string, then pg's ConnectionParameters for what
// the URL leaves out). The policy must authorize only inputs where both read the same host, port and database, and
// refuse the rest before any comparison. Parsing only: ConnectionParameters builds a config and never connects.
const pgRequire = createRequire(createRequire(import.meta.url).resolve('pg/package.json'));
const PgConnectionParameters = pgRequire('./lib/connection-parameters.js') as new (config: {
  connectionString: string;
}) => { host: string; port: number; database: string };

/** `[host, port, database]` as the pinned pg client would connect for this URL under the current PG* environment. */
function pgTarget(input: string): string[] {
  const { host, port, database } = new PgConnectionParameters({ connectionString: input });
  return [host, String(port), database];
}

const PG_DEFAULT = 'postgres://role:synthetic-password-value@db.invalid/platform_synthetic';
describe.each(['DATABASE_URL', 'DATABASE_URL_MIGRATE'] as const)('policy vs. the pinned pg client: %s (#4382)', (name) => {
  const pgport = process.env.PGPORT;

  afterEach(() => {
    if (pgport === undefined) delete process.env.PGPORT;
    else process.env.PGPORT = pgport;
  });

  const withUrl = (input: string): Vars => ({ ...FULL, ...GRANT, [name]: input });

  it.each([
    ['a plain URL', 'postgres://role:synthetic-password-value@db.invalid:5439/platform_synthetic', '5439', ['db.invalid', '5439', 'platform_synthetic']],
    ['a percent-encoded password', 'postgres://role:synthetic%40thetic%3Apw@db.invalid:5439/platform_synthetic', '5439', ['db.invalid', '5439', 'platform_synthetic']],
    ['an SSL mode', 'postgres://role:synthetic-password-value@db.invalid:5439/platform_synthetic?sslmode=disable', '5439', ['db.invalid', '5439', 'platform_synthetic']],
    ['a URL without a port under PGPORT', PG_DEFAULT, '5439', ['db.invalid', '5439', 'platform_synthetic']],
    ['a URL without a port at the pg default', PG_DEFAULT, '', ['db.invalid', '5432', 'platform_synthetic']],
  ])('accepts %s and authorizes the target pg connects to', async (_label, input, port, asPgReadsIt) => {
    process.env.PGPORT = port;
    const vars = { ...withUrl(input), PGPORT: port };
    const target = `db.invalid:${port || '5432'}/platform_synthetic`;
    const both = { ...vars, TEST_DB_RESET_TARGET: target, DATABASE_URL: input, DATABASE_URL_MIGRATE: input };
    expect(await authorizeTestDbReset(both)).toEqual({ mode: 'authorized', target });
    expect(pgTarget(input)).toEqual(asPgReadsIt);
  });

  it.each([
    // The blocker: pg re-encodes a URL that carries a raw space and keeps the database escape literal.
    ['a raw space beside a percent-encoded database', 'postgres://role:synthetic password@db.invalid:5439/platform%5Fsynthetic', ['db.invalid', '5439', 'platform%5Fsynthetic']],
    ['a percent-encoded database', 'postgres://role:synthetic@db.invalid:5439/platform%5Fsynthetic', ['db.invalid', '5439', 'platform_synthetic']],
    ['a raw space in the credential', 'postgres://role:synthetic password@db.invalid:5439/platform_synthetic', ['db.invalid', '5439', 'platform_synthetic']],
    ['a malformed percent escape', 'postgres://role:synthetic%zz@db.invalid:5439/platform_synthetic', ['db.invalid', '5439', 'platform_synthetic']],
    ['a newline in the password', 'postgres://role:synthetic\npassword@db.invalid:5439/platform_synthetic', ['db.invalid', '5439', 'platform_synthetic']],
    // pg decodes the host itself and falls back to localhost for an empty one.
    ['a percent-encoded host', 'postgres://role:synthetic@db%2Einvalid:5439/platform_synthetic', ['db.invalid', '5439', 'platform_synthetic']],
    ['an empty host', 'postgres://role:synthetic@/platform_synthetic', ['localhost', '5439', 'platform_synthetic']],
  ])('refuses %s, an input pg reads or re-encodes its own way', async (_label, input, asPgReadsIt) => {
    process.env.PGPORT = '5439';
    const refusal = await refusalOf({ ...withUrl(input), PGPORT: '5439' });
    expect(refusal.code).toBe('url-unusable');
    expect(refusal.message).not.toContain(input);
    // The pinned client accepts each one. Whether it reads the same target or not, only the policy's plain-input
    // subset makes that certain without following its re-encoding.
    expect(pgTarget(input)).toEqual(asPgReadsIt);
  });
});

describe('reset helper boundary (#4382)', () => {
  const touched = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID', 'TEST_DB_ALLOW_RESET', 'TEST_DB_RESET_TARGET'];
  const saved = Object.fromEntries(touched.map((name) => [name, process.env[name]]));

  afterEach(() => {
    for (const name of touched) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  function exportVars(vars: Vars): void {
    for (const name of touched) {
      if (vars[name] === undefined) delete process.env[name];
      else process.env[name] = vars[name];
    }
  }

  it('refuses before any database operation when the environment is not authorized', async () => {
    exportVars(FULL);
    await expect(resetDatabase(FULL.DATABASE_URL_MIGRATE)).rejects.toMatchObject({ code: 'not-authorized' });
  });

  it('refuses with no database environment and an empty URL before building a connection', async () => {
    // No DB variable: the policy says `unit`. An empty URL passes the equality check below and pg would fall
    // back to inherited PGHOST/PGDATABASE defaults, so `unit` must not reach the connection either.
    exportVars({});
    await expect(resetDatabase('')).rejects.toMatchObject({ code: 'not-authorized' });
    expect(connect.calls).toEqual([]);
  });

  it('refuses a URL other than the authorized DATABASE_URL_MIGRATE', async () => {
    exportVars({
      ...AUTHORIZED,
      TEST_DB_RESET_TARGET: 'db.invalid:5439/platform_other',
      DATABASE_URL: url('platform_app', 'db.invalid:5439/platform_other'),
      DATABASE_URL_MIGRATE: url('platform_migrate', 'db.invalid:5439/platform_other'),
    });
    // Authorized for platform_other, but asked to reset platform_synthetic.
    await expect(resetDatabase(url('platform_migrate'))).rejects.toThrow('not the DATABASE_URL_MIGRATE');
    expect(connect.calls).toEqual([]);
  });
});
