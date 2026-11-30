// The integration suites share one Postgres, so a run with a database in the env must run one file at a time (#3315).
// A worker cap in the caller's env (VITEST_MAX_WORKERS, e.g. from a shell profile) must not reopen file parallelism.
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfig } from 'vitest/node';

const configFile = fileURLToPath(new URL('../../../vitest.config.ts', import.meta.url));
const touched = ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID', 'VITEST_MAX_WORKERS'] as const;
const saved = Object.fromEntries(touched.map((name) => [name, process.env[name]]));

function setEnv(values: Partial<Record<(typeof touched)[number], string>>): void {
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
});
