#!/usr/bin/env node
// Writes a StrykerJS config for one module group of any workspace package.
//
// Stryker is NOT added to root workspace dependencies; it is pinned in
// packages/sdk/components/package.json (@stryker-mutator/core@10.1.1 and
// @stryker-mutator/vitest-runner@10.1.1). Run it with that pinned version:
//   pnpm --filter @ap/components exec stryker run <config.json>
// Or via dlx (requires network or a warm pnpm store):
//   pnpm dlx @stryker-mutator/core@10.1.1 run <config.json>
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { git, read, requireThat } from './test-proof-tree.mjs';

export const STRYKER_VERSION = '10.1.1';

const DEFAULT_MUTATE_EXCLUDES = ['!src/**/__tests__/**', '!src/**/*.test.ts', '!src/**/*.test.tsx'];
const DEFAULT_IGNORE_PATTERNS = ['dist', 'migrations', 'docs', 'coverage', 'storybook-static', '.turbo'];

function resolveVitestRunnerPlugin(root) {
  const pinned = join(root, 'packages/sdk/components/node_modules/@stryker-mutator/vitest-runner');
  if (existsSync(pinned)) return join(realpathSync(pinned), 'dist/src/index.js');
  return '@stryker-mutator/vitest-runner';
}

export function buildStrykerConfig({
  root,
  pkg,
  name,
  testFiles,
  mutate,
  reportFile,
  tempDir,
  configFile = 'vitest.config.ts',
  concurrency = 2,
  staticMutants = false,
  bail = false,
}) {
  requireThat(typeof name === 'string' && name.length > 0, 'name is required');
  requireThat(typeof pkg === 'string' && pkg.length > 0, 'pkg is required');
  requireThat(Array.isArray(testFiles) && testFiles.length > 0, 'testFiles must be a non-empty array');
  requireThat(Array.isArray(mutate) && mutate.length > 0, 'mutate globs must be non-empty');

  const depth = pkg.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean).length;
  const defaultTmp = `${'../'.repeat(depth)}.review/stryker-${name}`;
  return {
    testRunner: 'vitest',
    plugins: [resolveVitestRunnerPlugin(root)],
    vitest: { configFile, related: false },
    mutate: [...mutate, ...DEFAULT_MUTATE_EXCLUDES],
    testFiles,
    coverageAnalysis: 'perTest',
    disableBail: !bail,
    concurrency,
    incremental: false,
    timeoutMS: 8000,
    timeoutFactor: 2.5,
    dryRunTimeoutMinutes: 5,
    reporters: ['json', 'progress-append-only'],
    jsonReporter: { fileName: reportFile ?? join(root, '.review', `stryker-${name}.json`) },
    tempDirName: tempDir ?? defaultTmp,
    cleanTempDir: false,
    ignoreStatic: !staticMutants,
    ignorePatterns: DEFAULT_IGNORE_PATTERNS,
  };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      name: { type: 'string' },
      pkg: { type: 'string' },
      tests: { type: 'string' },
      out: { type: 'string' },
      report: { type: 'string' },
      'temp-dir': { type: 'string' },
      'vitest-config': { type: 'string' },
      concurrency: { type: 'string' },
      static: { type: 'boolean' },
      bail: { type: 'boolean' },
    },
  });

  requireThat(values.name && values.pkg && values.tests && values.out && positionals.length > 0,
    'Usage: node tooling/scripts/test-faults-stryker.mjs --name <name> --pkg <dir> --tests <tests.json> --out <conf.json> [--report <file>] [--vitest-config <file>] [--concurrency <n>] [--static] [--bail] <mutate-glob>...');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const testFiles = JSON.parse(read(resolve(values.tests)));
  const concurrency = values.concurrency ? Number(values.concurrency) : 2;
  requireThat(Number.isInteger(concurrency) && concurrency >= 1, `Invalid concurrency: ${values.concurrency}`);

  const config = buildStrykerConfig({
    root,
    pkg: values.pkg,
    name: values.name,
    testFiles,
    mutate: positionals,
    reportFile: values.report ? resolve(values.report) : undefined,
    tempDir: values['temp-dir'],
    configFile: values['vitest-config'] ?? 'vitest.config.ts',
    concurrency,
    staticMutants: Boolean(values.static),
    bail: Boolean(values.bail),
  });

  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(config, null, 2) + '\n');
  console.log(outPath);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
