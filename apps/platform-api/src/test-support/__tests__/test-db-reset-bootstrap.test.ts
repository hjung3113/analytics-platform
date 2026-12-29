// The integration bootstrap must fail closed (#4382): a direct `vitest run` (IDE, CLI, watch) with a database
// target nobody authorized for a reset may reach neither the reset, the seed nor any suite. Each case starts the real
// Vitest entrypoint with the real `global-setup.ts`; only the database client, the lease and the seed are replaced by
// mocks that record what reached them. The URLs are synthetic and nothing here connects anywhere.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const backendRoot = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const vitestCli = join(require.resolve('vitest/package.json'), '..', 'vitest.mjs');

// Real path: on macOS the temporary directory is a symlink, and Vitest's watcher keys on the real one.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-db-reset-bootstrap-')));
const markers = join(dir, 'markers');
const render = (text: string): string =>
  text
    .replaceAll('{{MARKERS}}', markers)
    .replaceAll('{{VITEST}}', join(backendRoot, 'node_modules/vitest/dist/index.js'));

const WORKSPACE_ID = '00000000-0000-0000-0000-000000000001';
const SECRET = 'synthetic-secret-value';
// `db.invalid` never resolves, so a mock that fails to intercept cannot reach a database either.
const url = (role: string, target = 'db.invalid:5432/platform_synthetic'): string =>
  `postgres://${role}:${SECRET}@${target}`;
const FULL = {
  DATABASE_URL: url('platform_app'),
  DATABASE_URL_MIGRATE: url('platform_migrate'),
  WORKSPACE_ID,
};
const GRANT = { TEST_DB_ALLOW_RESET: '1', TEST_DB_RESET_TARGET: 'db.invalid:5432/platform_synthetic' };

beforeAll(() => {
  mkdirSync(markers);
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(
    join(dir, 'client.mock.ts'),
    `import { appendFileSync } from 'node:fs';
export function createDb() {
  return {
    pool: {
      query: async (text: string) => {
        appendFileSync(${JSON.stringify(join(markers, 'db'))}, text.replace(/\\s+/g, ' ').trim() + '\\n');
        return { rows: [{ qualified: 'public.marker' }] };
      },
    },
    close: async () => {},
  };
}
`,
  );
  writeFileSync(
    join(dir, 'seed.mock.ts'),
    `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
export async function runSeed() {
  // The database statements seen when the seed starts: the harness checks the truncate came first.
  const db = ${JSON.stringify(join(markers, 'db'))};
  appendFileSync(${JSON.stringify(join(markers, 'seed'))}, 'seed\\n' + (existsSync(db) ? readFileSync(db, 'utf8') : 'no-db\\n'));
  // A seed that fails once per marker: the next run in the same process finds the marker and succeeds.
  const failed = ${JSON.stringify(join(markers, 'seed-failed'))};
  if (process.env.TESTHARNESS_SEED_FAILS === '1' && !existsSync(failed)) {
    writeFileSync(failed, 'once');
    throw new Error('synthetic seed failure');
  }
}
`,
  );
  // The lease connects on its own, so it is replaced as well. Its rules are tested in `test-db-clone.integration.test.ts`.
  writeFileSync(
    join(dir, 'lease.mock.ts'),
    `import { existsSync, writeFileSync } from 'node:fs';
export async function leaseTarget() {
  // Whether a database statement came before the lease.
  writeFileSync(${JSON.stringify(join(markers, 'lease'))}, existsSync(${JSON.stringify(join(markers, 'db'))}) ? 'late' : 'first');
  return async () => {};
}
`,
  );
  writeFileSync(
    join(dir, 'probe.case.ts'),
    render(`import { appendFileSync, existsSync } from 'node:fs';
import { it } from '{{VITEST}}';
it('suite write', () => {
  // Whether the seed had run when the suite started.
  appendFileSync(${JSON.stringify(join(markers, 'suite'))}, 'write\\n' + (existsSync(${JSON.stringify(join(markers, 'seed'))}) ? 'seeded\\n' : 'unseeded\\n'));
});
`),
  );
});

// Each case reads only what its own run left behind.
afterEach(() => {
  for (const name of reached()) rmSync(join(markers, name));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

// The real platform config, so a wiring regression in it (a dropped globalSetup or per-file gate, a changed
// include) is caught here; only the test location and the database-boundary mocks are added.
function writeConfig(projectEnv?: Record<string, string>): void {
  writeFileSync(
    join(dir, 'vitest.config.ts'),
    `import real from ${JSON.stringify(join(backendRoot, 'vitest.config.ts'))};
export default {
  ...real,
  test: { ...real.test, dir: ${JSON.stringify(dir)}, include: ['**/*.case.ts'], env: ${JSON.stringify(projectEnv ?? {})} },
  plugins: [
    {
      name: 'test-db-reset-bootstrap-mocks',
      enforce: 'pre',
      resolveId(source) {
        if (source.endsWith('db/client.js')) return ${JSON.stringify(join(dir, 'client.mock.ts'))};
        if (source.endsWith('test-db-lease.js')) return ${JSON.stringify(join(dir, 'lease.mock.ts'))};
        if (source.endsWith('seed/index.js')) return ${JSON.stringify(join(dir, 'seed.mock.ts'))};
        return null;
      },
    },
  ],
};
`,
  );
}

function reached(): string[] {
  if (!existsSync(markers)) return [];
  return readdirSync(markers).sort();
}

function dbStatements(): string[] {
  const file = join(markers, 'db');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

/** A caller environment with nothing inherited: no PG* default, no grant, no opt-out from the shell running this test. */
function callerEnv(vars: Record<string, string>): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_ENV: 'test', ...vars };
}

function vitest(args: string[], vars: Record<string, string>) {
  return spawnSync(process.execPath, [vitestCli, ...args, '--config', join(dir, 'vitest.config.ts')], {
    cwd: backendRoot,
    env: callerEnv(vars),
    encoding: 'utf8',
    timeout: 180_000,
  });
}

const refusalCases: [string, Record<string, string>, string][] = [
  ['full unauthorized target', FULL, 'TEST_DB_ALLOW_RESET'],
  ['grant without its target', { ...FULL, TEST_DB_ALLOW_RESET: '1' }, 'TEST_DB_RESET_TARGET'],
  [
    'target only, no grant',
    { ...FULL, TEST_DB_RESET_TARGET: GRANT.TEST_DB_RESET_TARGET },
    'TEST_DB_ALLOW_RESET',
  ],
  ['partial env: no WORKSPACE_ID', { DATABASE_URL: FULL.DATABASE_URL, DATABASE_URL_MIGRATE: FULL.DATABASE_URL_MIGRATE }, 'WORKSPACE_ID'],
  ['partial env: app URL only', { DATABASE_URL: FULL.DATABASE_URL, WORKSPACE_ID }, 'DATABASE_URL_MIGRATE'],
  ['TEST_DB_NO_RESET is not authorization', { ...FULL, TEST_DB_NO_RESET: '1' }, 'TEST_DB_ALLOW_RESET'],
  ['TEST_DB_NO_RESET with a partial env', { DATABASE_URL: FULL.DATABASE_URL, TEST_DB_NO_RESET: '1' }, 'WORKSPACE_ID'],
  [
    'migrate URL on another database than the grant',
    { ...FULL, ...GRANT, DATABASE_URL_MIGRATE: url('platform_migrate', 'db.invalid:5432/platform_other') },
    'DATABASE_URL_MIGRATE',
  ],
  [
    'app URL hidden behind a query override',
    { ...FULL, ...GRANT, DATABASE_URL: `${url('platform_app')}?port=5434` },
    'DATABASE_URL',
  ],
  ['production', { ...FULL, ...GRANT, NODE_ENV: 'production' }, 'production'],
];

describe('direct Vitest run with a database target (#4382)', () => {
  it.each(refusalCases)('refuses %s before reset, seed or suite', (_name, vars, diagnostic) => {
    writeConfig();
    const run = vitest(['run'], vars);
    expect(run.signal, run.stderr).toBeNull();
    expect(run.status, run.stdout + run.stderr).not.toBe(0);
    expect(run.stdout + run.stderr).toContain(diagnostic);
    expect(run.stdout + run.stderr).not.toContain(SECRET);
    expect(reached()).toEqual([]);
  });

  it('stays silent and DB-free with no database environment', () => {
    writeConfig();
    const run = vitest(['run'], {});
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(reached()).toEqual(['suite']);
  });

  it.each([
    ['with a reset', {} as Record<string, string>, ['db', 'lease', 'seed', 'suite']],
    ['with TEST_DB_NO_RESET=1 once authorized', { TEST_DB_NO_RESET: '1' }, ['lease', 'suite']],
  ])('authorized disposable target: reaches reset, seed and suite %s', (_name, extra, expected) => {
    writeConfig();
    const run = vitest(['run'], { ...FULL, ...GRANT, ...extra });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(reached()).toEqual(expected);
  });

  it('authorized disposable target: truncate crosses the database boundary before the seed, and the seed before the suite', () => {
    writeConfig();
    const run = vitest(['run'], { ...FULL, ...GRANT });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(reached()).toEqual(['db', 'lease', 'seed', 'suite']);
    expect(readFileSync(join(markers, 'lease'), 'utf8')).toBe('first');
    const statements = dbStatements();
    const truncateAt = statements.findIndex((statement) => statement.startsWith('truncate table'));
    expect(truncateAt, statements.join('\n')).toBeGreaterThan(-1);
    // Everything the database saw before the truncate was the read-only selection.
    expect(statements.slice(0, truncateAt).every((statement) => statement.startsWith('select '))).toBe(true);
    // The seed started after the truncate reached the database, and the suite after the seed. The probe writes
    // exactly `write\nseeded\n` or `write\nunseeded\n`: the whole marker is required, since "unseeded" contains "seeded".
    expect(readFileSync(join(markers, 'seed'), 'utf8')).toContain('truncate table');
    expect(readFileSync(join(markers, 'suite'), 'utf8')).toBe('write\nseeded\n');
  });
});

/**
 * Drives the real watch entry (`vitest/node` `createVitest`, the instance behind the terminal watch, the UI and the
 * IDE) in a child process: a first run, then `rerunFiles` on the probe — the exported rerun path those clients call.
 * Filesystem watching is not involved, so the result does not depend on watcher timing.
 */
function watchRerun(vars: Record<string, string>): { firstRun: string; rerun: string } {
  const script = join(dir, 'watch.mjs');
  writeFileSync(
    script,
    `import { createVitest } from ${JSON.stringify(join(backendRoot, 'node_modules/vitest/dist/node.js'))};
import { writeFileSync } from 'node:fs';
const vitest = await createVitest('test', { config: ${JSON.stringify(join(dir, 'vitest.config.ts'))}, watch: true, reporters: [] });
// A refused setup file fails its module without running it; only a 'ran:' entry means the suite executed.
const ran = (result) =>
  result.testModules.flatMap((module) =>
    module.ok()
      ? ['ran:' + module.moduleId]
      : ['refused:' + module.errors().map((error) => String(error.code ?? error.name)).join(',')],
  );
const errors = () => vitest.state.getUnhandledErrors().map((error) => String(error.code ?? error.name));
// A throwing global setup rejects start() itself; the rerun below is what the watch clients do next.
const first = await vitest.start().then(
  (result) => ({ result, error: null }),
  (error) => ({ result: null, error }),
);
const firstRun = [
  ...(first.result ? ran(first.result) : []),
  ...(first.error ? ['start-error:' + (first.error instanceof Error ? first.error.name : 'Error')] : []),
  ...errors(),
];
const rerun = await vitest.rerunFiles([${JSON.stringify(join(dir, 'probe.case.ts'))}]);
writeFileSync(${JSON.stringify(join(markers, 'watch'))}, JSON.stringify({ firstRun, rerun: [...ran(rerun), ...errors()] }));
await vitest.close();
`,
  );
  const run = spawnSync(process.execPath, [script], {
    cwd: backendRoot,
    env: callerEnv(vars),
    encoding: 'utf8',
    timeout: 120_000,
  });
  const file = join(markers, 'watch');
  const result = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { firstRun: string[]; rerun: string[] }) : undefined;
  rmSync(file, { force: true });
  expect(result, run.stdout + run.stderr).toBeDefined();
  return {
    firstRun: (result?.firstRun ?? []).join(' ').replaceAll(dir, ''),
    rerun: (result?.rerun ?? []).join(' ').replaceAll(dir, ''),
  };
}

describe('direct Vitest watch with an unauthorized target (#4382)', () => {
  // Vitest memoizes the loaded global setup before calling it, so after a refusing first run a rerun skips the
  // setup. The rerun must still be refused before the suite executes.
  it('refuses the rerun too, after the first run refused', () => {
    writeConfig();
    const result = watchRerun(FULL);
    expect(result.firstRun).toMatch(/not-authorized/);
    expect(result.rerun).toMatch(/refused:/);
    expect(result.rerun).not.toMatch(/ran:/);
    expect(reached()).toEqual([]);
  }, 180_000);

  it('refuses a partial environment on every rerun as well', () => {
    writeConfig();
    const result = watchRerun({ DATABASE_URL: FULL.DATABASE_URL, TEST_DB_NO_RESET: '1' });
    expect(result.firstRun).toMatch(/partial-env/);
    expect(result.rerun).toMatch(/refused:/);
    expect(result.rerun).not.toMatch(/ran:/);
    expect(reached()).toEqual([]);
  }, 180_000);

  // Vitest keeps the loaded global setup and skips it on a rerun. A first run whose reset happened but whose seed
  // threw leaves no prepared database, so the rerun must refuse every suite instead of writing onto it.
  it('refuses the rerun after a seed failure on the authorized target', () => {
    writeConfig();
    const result = watchRerun({ ...FULL, ...GRANT, TESTHARNESS_SEED_FAILS: '1' });
    // The seed error surfaces as an unhandled error of the first run; no suite ran in it.
    expect(result.firstRun).toMatch(/(^| )Error/);
    expect(result.firstRun).not.toMatch(/ran:/);
    expect(result.rerun).toMatch(/refused:.*setup-incomplete/);
    expect(result.rerun).not.toMatch(/ran:/);
    // The reset ran and the seed started before it threw; nothing of the suite did.
    expect(reached()).toEqual(['db', 'lease', 'seed', 'seed-failed']);
  }, 180_000);

  // A user-owned Vitest project can put the database variables and the grant into `test.env`. Vitest overlays that
  // into its workers, while the config and the global setup read the process environment: a worker would then see
  // an authorized database that no reset or seed prepared, with files scheduled as if none was set.
  it('refuses a database configured in the Vitest project env only', () => {
    writeConfig({ ...FULL, ...GRANT });
    const run = vitest(['run'], {});
    expect(run.status).not.toBe(0);
    expect(run.stdout + run.stderr).toMatch(/no completed reset and seed/);
    expect(run.stdout + run.stderr).toContain('process environment');
    expect(run.stdout + run.stderr).not.toContain(SECRET);
    expect(reached()).toEqual([]);
  }, 180_000);
});
