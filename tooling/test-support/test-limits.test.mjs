// Self-test of `test-limits.mjs` (#5053):
// 1. Every workspace package whose `test*` script runs Vitest has an effective `testTimeout` >= `testLimits.testTimeout`
//    (15 s) at the root config and in every project, read through `vitest/node`'s `resolveConfig` (not parsed as text).
//    A package with a Vitest `test*` script and no config file resolves to Vitest's 5 s default and fails.
// 2. Fixture checks prove the resolver fails when a config omits the spread, when no config file exists, or when a
//    project lowers `testTimeout` below 15 s, and passes when `testLimits` is spread.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { testLimits } from './test-limits.mjs';

const MIN_TIMEOUT_MS = testLimits.testTimeout;
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../..');
const kernel = path.join(repoRoot, 'packages/sdk/kernel');
const vitestNodePath = createRequire(path.join(kernel, 'package.json')).resolve('vitest/node');
const { resolveConfig } = await import(pathToFileURL(vitestNodePath).href);

/** Resolve effective `testTimeout` values for a config (root and every project). */
async function resolveEffectiveTimeouts(rootDir, configPath) {
  const resolved = await resolveConfig(
    { root: rootDir, watch: false, ...(configPath ? { config: configPath } : {}) },
    { logLevel: 'error' },
  );
  const rootTimeout = resolved.test?.testTimeout;
  const entries = [{ label: configPath ? path.basename(configPath) : (resolved.configFile ? path.basename(resolved.configFile) : '(no config)'), project: null, timeout: rootTimeout }];
  for (const project of resolved.test?.projects ?? []) {
    if (typeof project === 'string') {
      const projPath = path.resolve(rootDir, project);
      const sub = await resolveConfig({ root: rootDir, watch: false, config: projPath }, { logLevel: 'error' });
      entries.push({ label: path.basename(projPath), project: sub.test?.name ?? project, timeout: sub.test?.testTimeout });
    } else if (project && typeof project === 'object') {
      const projectTimeout = project.test?.testTimeout ?? rootTimeout;
      entries.push({
        label: entries[0].label,
        project: project.test?.name ?? '(unnamed)',
        timeout: projectTimeout,
      });
    }
  }
  return entries;
}

/** Discover workspace packages that invoke `vitest` in any `test*` script. */
function discoverVitestPackages() {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  }).split('\n');
  const packages = [];
  for (const file of files) {
    if (!file.endsWith('/package.json') || file.startsWith('tooling/sdk/fixtures/')) continue;
    const full = path.join(repoRoot, file);
    if (!existsSync(full)) continue;
    const pkg = JSON.parse(readFileSync(full, 'utf8'));
    const vitestScripts = Object.entries(pkg.scripts ?? {}).filter(
      ([name, cmd]) => name.startsWith('test') && typeof cmd === 'string' && /\bvitest\b/.test(cmd),
    );
    if (vitestScripts.length === 0) continue;
    packages.push({ dir: path.posix.dirname(file), name: pkg.name ?? path.posix.dirname(file) });
  }
  return packages;
}

test('resolveEffectiveTimeouts catches missing spread, missing config, and lowered project limit', async () => {
  const dir = mkdtempSync(path.join(testDir, '.test-limits-'));
  try {
    mkdirSync(path.join(dir, 'node_modules'));
    symlinkSync(path.join(kernel, 'node_modules', 'vitest'), path.join(dir, 'node_modules', 'vitest'), 'dir');

    // 1. No config file -> Vitest default (5000 ms < 15000 ms).
    const noConfig = await resolveEffectiveTimeouts(dir);
    assert.ok(noConfig.some((e) => e.timeout < MIN_TIMEOUT_MS), `expected < ${MIN_TIMEOUT_MS}, got ${JSON.stringify(noConfig)}`);

    // 2. Config without spread -> 5000 ms < 15000 ms.
    writeFileSync(path.join(dir, 'vitest.config.mjs'), `export default { test: { environment: 'node' } };\n`);
    const missingSpread = await resolveEffectiveTimeouts(dir);
    assert.ok(missingSpread.some((e) => e.timeout < MIN_TIMEOUT_MS), `expected < ${MIN_TIMEOUT_MS}, got ${JSON.stringify(missingSpread)}`);

    // 3. Config with spread -> passes.
    writeFileSync(
      path.join(dir, 'vitest.config.mjs'),
      `import { testLimits } from '../test-limits.mjs';\nexport default { test: { ...testLimits, environment: 'node' } };\n`,
    );
    const withSpread = await resolveEffectiveTimeouts(dir);
    assert.ok(withSpread.every((e) => e.timeout >= MIN_TIMEOUT_MS), `expected >= ${MIN_TIMEOUT_MS}, got ${JSON.stringify(withSpread)}`);

    // 4. Project lowering testTimeout below 15 s -> caught.
    writeFileSync(
      path.join(dir, 'vitest.config.mjs'),
      `import { testLimits } from '../test-limits.mjs';\nexport default { test: { ...testLimits, projects: [{ extends: true, test: { name: 'short', testTimeout: 5_000 } }] } };\n`,
    );
    const shortProject = await resolveEffectiveTimeouts(dir);
    assert.ok(
      shortProject.some((e) => e.project === 'short' && e.timeout < MIN_TIMEOUT_MS),
      `expected short project < ${MIN_TIMEOUT_MS}, got ${JSON.stringify(shortProject)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every workspace package running Vitest has an effective testTimeout >= 15 s', async () => {
  const packages = discoverVitestPackages();
  assert.ok(packages.length > 30, `only ${packages.length} Vitest packages found`);

  const violations = [];
  for (const pkg of packages) {
    const fullDir = path.join(repoRoot, pkg.dir);
    const defaultEntries = await resolveEffectiveTimeouts(fullDir);
    const extraConfigs = readdirSync(fullDir)
      .filter((name) => /^vitest\..+\.config\.[cm]?[jt]s$/.test(name))
      .sort();
    const allEntries = [...defaultEntries];
    for (const extra of extraConfigs) {
      allEntries.push(...(await resolveEffectiveTimeouts(fullDir, path.join(fullDir, extra))));
    }
    for (const entry of allEntries) {
      if (typeof entry.timeout !== 'number' || entry.timeout < MIN_TIMEOUT_MS) {
        const where = entry.project ? `${entry.label} [${entry.project}]` : entry.label;
        violations.push(`${pkg.dir} (${where}): effective testTimeout=${entry.timeout} ms (< ${MIN_TIMEOUT_MS} ms)`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Spread tooling/test-support/test-limits.mjs first in \`test\` for these packages:\n${violations.join('\n')}`,
  );
});
