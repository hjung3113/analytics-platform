// Clone authorization (#4451): a clone or an admin connection passes the one reset policy before anything connects.
// Synthetic URLs only; nothing here reaches a server.

import { describe, expect, it } from 'vitest';

import { authorizeCloneAccess, cloneEnv, cloneName, sharesModules, usesTestDb } from '../test-db-clone.js';

const SECRET = 'synthetic-password-value';
const ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: `postgres://platform_app:${SECRET}@db.invalid:5439/syn?sslmode=disable`,
  DATABASE_URL_MIGRATE: `postgres://platform_migrate:${SECRET}@db.invalid:5439/syn`,
  WORKSPACE_ID: '00000000-0000-0000-0000-000000000001',
  TEST_DB_ALLOW_RESET: '1',
  TEST_DB_RESET_TARGET: 'db.invalid:5439/syn',
  CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@db.invalid:5439/postgres`,
};

describe('test database clones (#4451)', () => {
  it('names the template and the migrate role as the owner', async () => {
    expect(await authorizeCloneAccess(ENV)).toEqual({ adminUrl: ENV.CI_PG_ADMIN_URL, template: 'syn', owner: 'platform_migrate' });
  });

  it.each([
    ['src/a.integration.test.ts', '', true],
    ['src/a.test.ts', 'process.env.DATABASE_URL', true],
    ['src/a.test.ts', 'expect(1).toBe(1)', false],
  ])('gives %s a clone only when it can reach the database (source: "%s")', (path, source, expected) => {
    expect(usesTestDb(path, source)).toBe(expected);
  });

  it.each([
    ['a module mock', 'src/a.test.ts', "vi.mock('./module')", false],
    ['a hoisted value', 'src/a.test.ts', 'vi.hoisted(() => ({}))', false],
    ['a runtime mock', 'src/a.test.ts', "vi.doMock('./module')", false],
    ['a module reset', 'src/a.test.ts', 'vi.resetModules()', false],
    ['a fake clock', 'src/a.test.ts', 'vi.useFakeTimers()', false],
    ['the environment', 'src/a.test.ts', "process.env.SOME_SETTING = 'yes'", false],
    ['a database suite', 'src/a.integration.test.ts', '', false],
    ['nothing that outlives it', 'src/a.test.ts', 'expect(1).toBe(1)', true],
  ] as const)('decides whether a file with %s shares modules', (_name, path, source, expected) => {
    expect(sharesModules(path, source)).toBe(expected);
  });

  it('changes only the database of both URLs and of the grant', async () => {
    const name = cloneName('syn', '0a1b2c3d', '2');
    expect(name).toBe('syn_c0a1b2c3d_2');
    expect(await cloneEnv(ENV, name)).toEqual({
      DATABASE_URL: `postgres://platform_app:${SECRET}@db.invalid:5439/${name}?sslmode=disable`,
      DATABASE_URL_MIGRATE: `postgres://platform_migrate:${SECRET}@db.invalid:5439/${name}`,
      TEST_DB_RESET_TARGET: `db.invalid:5439/${name}`,
    });
  });

  it.each([
    ['another host', { CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@other.invalid:5439/postgres` }, 'admin-url-unusable'],
    ['another port', { CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@db.invalid:5440/postgres` }, 'admin-url-unusable'],
    ['a query override', { CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@db.invalid:5439/postgres?port=5434` }, 'admin-url-unusable'],
    ['the template itself', { CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@db.invalid:5439/syn` }, 'admin-url-unusable'],
    ['an unparsable URL', { CI_PG_ADMIN_URL: `${SECRET} not a url` }, 'admin-url-unusable'],
    ['no admin URL', { CI_PG_ADMIN_URL: '' }, 'not-authorized'],
    ['a kept database', { TEST_DB_NO_RESET: '1' }, 'not-authorized'],
    ['no grant', { TEST_DB_ALLOW_RESET: '' }, 'not-authorized'],
    [
      'the development port, dev override included',
      {
        DATABASE_URL: `postgres://platform_app:${SECRET}@localhost:5434/platform`,
        DATABASE_URL_MIGRATE: `postgres://platform_migrate:${SECRET}@localhost:5434/platform`,
        TEST_DB_RESET_TARGET: 'localhost:5434/platform',
        CI_PG_ADMIN_URL: `postgres://postgres:${SECRET}@localhost:5434/postgres`,
        PLATFORM_API_ALLOW_DEV_DB: '1',
      },
      'not-authorized',
    ],
  ])('refuses %s without echoing a credential', async (_name, change, code) => {
    const error = await authorizeCloneAccess({ ...ENV, ...change }).then(
      () => undefined,
      (reason: Error & { code: string }) => reason,
    );
    expect(error?.code).toBe(code);
    expect(error?.message).not.toContain(SECRET);
  });

  it.each([
    ['a clone environment whose URLs name different servers', { DATABASE_URL: `postgres://u:${SECRET}@other.invalid:5439/syn` }, 'syn_c0a1b2c3d_1', 'target-mismatch'],
    ['a name Postgres would cut', {}, `${'x'.repeat(52)}_c0a1b2c3d_1`, 'clone-name-too-long'],
  ])('refuses %s', async (_name, change, database, code) => {
    await expect(cloneEnv({ ...ENV, ...change }, database)).rejects.toMatchObject({ code });
  });
});
