// Suites that share one Postgres must run one file at a time (#3315): a worker cap in the caller's env
// (VITEST_MAX_WORKERS, e.g. from a shell profile) must not reopen file parallelism. The cap counts only where every file
// has its own clone (#4451), and never for the serial project.
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { BaseSequencer, createVitest, resolveConfig } from 'vitest/node';

const configFile = fileURLToPath(new URL('../../../vitest.config.ts', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const touched = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID', 'CI_PG_ADMIN_URL', 'TEST_DB_RESET_TARGET', 'TEST_DB_NO_RESET', 'VITEST_MAX_WORKERS'] as const;
const saved = Object.fromEntries(touched.map((name) => [name, process.env[name]]));

function setEnv(values: Partial<Record<(typeof touched)[number], string | undefined>>): void {
  for (const name of touched) {
    const value = values[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function resolvedWorkers(): Promise<number> {
  // `resolveConfig` returns the Vite config; the resolved test options are on `.test`. The pinned fallback (3) differs from the env
  // cap below, so a cap dropped without a database cannot pass by matching the CPU-derived default.
  const config = await resolveConfig({ config: configFile, watch: false, maxWorkers: 3 });
  return (config as unknown as { test: { maxWorkers: number } }).test.maxWorkers;
}

/** The worker count Vitest itself resolves per project. Creating the instance runs no global setup and no test. */
async function projectWorkers(): Promise<Record<string, number>> {
  const vitest = await createVitest('test', { config: configFile, watch: false });
  try {
    return Object.fromEntries(vitest.projects.map((project) => [project.name, project.config.maxWorkers]));
  } finally {
    await vitest.close();
  }
}

const CLONES = {
  DATABASE_URL: 'postgres://u:p@db.invalid:5439/x',
  DATABASE_URL_MIGRATE: 'postgres://m:p@db.invalid:5439/x',
  WORKSPACE_ID: 'syn',
  CI_PG_ADMIN_URL: 'postgres://a:p@db.invalid:5439/postgres',
  TEST_DB_RESET_TARGET: 'db.invalid:5439/x',
  VITEST_MAX_WORKERS: '3',
};

describe('platform-api vitest config', () => {
  afterEach(() => setEnv(saved));

  it('runs one file at a time with a database in the env, whatever VITEST_MAX_WORKERS says', async () => {
    setEnv({ DATABASE_URL: 'postgres://u:p@localhost:5439/x', VITEST_MAX_WORKERS: '2' });
    expect(await resolvedWorkers()).toBe(1);
  });

  it('keeps the caller worker cap when no database is in the env', async () => {
    setEnv({ VITEST_MAX_WORKERS: '2' });
    expect(await resolvedWorkers()).toBe(2);
  });

  it('gives the caller worker cap to the clone project, and one worker to the serial project', async () => {
    setEnv(CLONES);
    expect(await projectWorkers()).toEqual({ clone: 3, shared: 3, serial: 1 });
  });

  it('runs clones one at a time when the caller sets no cap', async () => {
    setEnv({ ...CLONES, VITEST_MAX_WORKERS: undefined });
    expect(await projectWorkers()).toEqual({ clone: 1, shared: 1, serial: 1 });
  });

  it.each([
    ['without an admin URL', { CI_PG_ADMIN_URL: undefined }],
    ['with TEST_DB_NO_RESET=1', { TEST_DB_NO_RESET: '1' }],
    ['on the development port', { TEST_DB_RESET_TARGET: 'localhost:5434/platform' }],
  ])('runs one file at a time on the target itself %s', async (_name, change) => {
    setEnv({ ...CLONES, ...change });
    expect(await projectWorkers()).toEqual({ isolated: 1, shared: 1 });
  });

  it.each([
    ['without a database', {}],
    ['with one shared database', { ...CLONES, CI_PG_ADMIN_URL: undefined }],
    ['with clones', CLONES],
  ] as const)('discovers every test exactly once, across both shards, %s', async (_mode, env) => {
    const expected = globSync('src/**/*.test.ts', { cwd: root, exclude: ['**/node_modules/**', '**/.git/**'] })
      .map((file) => resolve(root, file));
    const files: string[] = [];
    for (const index of [1, 2]) {
      setEnv(env);
      const vitest = await createVitest('test', { config: configFile, watch: false, shard: `${index}/2` });
      try {
        const specs = await vitest.globTestSpecifications();
        const shard = await new BaseSequencer(vitest).shard(specs);
        files.push(...shard.map((spec) => spec.moduleId));
        const shared = vitest.projects.find((project) => project.name === 'shared');
        expect(shared?.config.isolate).toBe(false);
        expect(vitest.projects.filter((project) => project.config.sequence.groupOrder === shared?.config.sequence.groupOrder)
          .map((project) => project.name)).toEqual(['shared']);
        expect(specs.some((spec) => !spec.project.config.isolate)).toBe(true);
        expect(specs.filter((spec) => spec.moduleId.includes('.integration.test.') && !spec.project.config.isolate)).toEqual([]);
      } finally {
        await vitest.close();
      }
    }
    expect(expected.filter((file) => !files.includes(file))).toEqual([]);
    expect(files.filter((file, index) => files.indexOf(file) !== index)).toEqual([]);
    expect(files.sort()).toEqual(expected.sort());
  });

  it('finds no helper that replaces a module, because a test file is judged by its own source', () => {
    const helpers = globSync('src/**/*.ts', { cwd: root }).filter((file) => !file.endsWith('.test.ts'));
    const replacing = helpers.filter((file) => /\bvi\s*\.\s*(?:mock|doMock|hoisted|resetModules)\b/.test(readFileSync(resolve(root, file), 'utf8')));
    expect(helpers.length).toBeGreaterThan(0);
    expect(replacing).toEqual([]);
  });
});
