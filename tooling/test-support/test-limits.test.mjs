// Self-test of the shared Vitest test limit (#5053); runs in the `ci.yml` static step.
// 1. `testLimits.testTimeout` is the floor the workspace agreed on, 15 s, written as a literal below: lowering the shared
//    value cannot lower the check.
// 2. Every workspace package whose script runs Vitest resolves, through `vitest/node`'s `resolveConfig` and in every project
//    (`test.resolvedProjects`), a `testTimeout` at or above the floor. Read for the package's default config, every
//    `vitest.*.config.*` beside it and every config a script names with `--config` or `-c`. A config Vitest cannot load fails.
//    Vitest merges an extended base itself (`vitest.k11.config.ts` gets the limit from `vitest.config.ts`).
// 3. No tracked `package.json` script, shell file or workflow gives Vitest a test limit on the command line.
//    Comment lines and `node --test`, whose own flag has the same name, are left out.
// 4. A config that picks its projects from the environment is read in that environment too: `apps/platform-api` with a
//    test database (`clone`, `serial`).
// 5. Fixtures prove 2 and 3 catch: no config; no spread; a project with its own limit; a project extending another file's
//    limit; a script naming a nested config; a script with the flag. A plain spread, a directory project and a glob pass.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { testLimits } from './test-limits.mjs';

/** The floor (#5053). A literal on purpose: the check must not move with the shared value it guards. */
const FLOOR_MS = 15_000;
const VITEST_DEFAULT_MS = 5_000;
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../..');
const kernel = path.join(repoRoot, 'packages/sdk/kernel');
const vitestNodePath = createRequire(path.join(kernel, 'package.json')).resolve('vitest/node');
const { resolveConfig } = await import(pathToFileURL(vitestNodePath).href);

const EXTRA_CONFIG = /^vitest\..+\.config\.[cm]?[jt]s$/;
/** `--config <file>`, `-c <file>`, also with `=`. Nothing else of a command line is read. */
const NAMED_CONFIG = /(?:--config|-c)\s*=\s*(\S+)|(?:--config|-c)\s+(\S+)/g;
/** Vitest's command-line test limit in either spelling (`--testTimeout`, `--test-timeout`), with a space or `=` after it. */
const CLI_LIMIT = /--(?:testTimeout|test-timeout)(?=\s|=|$)/;
/** Files that can hold a Vitest command line: package scripts, shell files and workflows. */
const COMMAND_FILE = /^(?:.*\/)?package\.json$|\.sh$|^\.github\/workflows\/.*\.ya?ml$/;
const OUT_OF_SCOPE = 'tooling/sdk/fixtures/';

/** The file Vitest loaded (relative to the package) and `[project, testTimeout]` of every project it resolves; a config it cannot load throws. */
async function resolvedLimits(rootDir, configFile) {
  const options = { root: rootDir, watch: false, ...(configFile === undefined ? {} : { config: configFile }) };
  const { configFile: loaded, test } = await resolveConfig(options, { logLevel: 'error' });
  const limits = test.resolvedProjects.map(({ projectConfig }) => [projectConfig.name || 'root', projectConfig.testTimeout]);
  return { file: loaded === null || loaded === undefined ? '(no config file)' : path.relative(rootDir, loaded), limits };
}

/** The configs to read for a package: its default, every `vitest.*.config.*` beside it, and every file a Vitest script names. */
function configsOf(dir, scripts) {
  const beside = readdirSync(dir).filter((name) => EXTRA_CONFIG.test(name)).map((name) => path.join(dir, name));
  const named = scripts.filter((cmd) => /\bvitest\b/.test(cmd))
    .flatMap((cmd) => [...cmd.matchAll(NAMED_CONFIG)].map(([, eq, sp]) => path.resolve(dir, eq ?? sp)));
  return [...new Set([undefined, ...beside, ...named])];
}

/** Where a package's resolved limits fall under the floor, and which of its configs Vitest cannot load. */
async function packageViolations(dir, scripts) {
  const violations = [];
  for (const configFile of configsOf(dir, scripts)) {
    const label = configFile === undefined ? '(default config)' : path.relative(dir, configFile);
    let file;
    let limits;
    try {
      ({ file, limits } = await resolvedLimits(dir, configFile));
    } catch (error) {
      violations.push(`${label}: Vitest cannot load it (${error.message.split('\n')[0]})`);
      continue;
    }
    if (limits.length === 0) violations.push(`${file}: Vitest resolves no project`);
    for (const [project, timeout] of limits) {
      if (typeof timeout !== 'number' || timeout < FLOOR_MS) violations.push(`${file} [${project}]: testTimeout=${timeout} ms`);
    }
  }
  return violations;
}

/** The first line of each command in a file that gives a test limit. Lines joined by a backslash are one command. Comments and Node's own runner, which has the same flag, do not count. */
function limitLines(text) {
  const hits = [];
  let line = 1;
  for (const command of text.split(/(?<!\\)\n/)) {
    if (CLI_LIMIT.test(command) && !/^\s*#|\bnode\b.*\s--test\s/.test(command)) hits.push(line);
    line += command.split('\n').length;
  }
  return hits;
}

/** Workspace members: the directories the `packages:` globs of `pnpm-workspace.yaml` name (`*` is one directory) that hold a package. */
function workspacePackages() {
  const lines = readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8').split('\n');
  const globs = [];
  for (const line of lines.slice(lines.indexOf('packages:') + 1)) {
    const item = /^\s+-\s+(\S+)\s*$/.exec(line);
    if (item === null) break;
    globs.push(item[1]);
  }
  const packages = [];
  for (const glob of globs) {
    let dirs = [repoRoot];
    for (const segment of glob.split('/')) {
      dirs = dirs.flatMap((dir) => segment === '*'
        ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name))
        : existsSync(path.join(dir, segment)) ? [path.join(dir, segment)] : []);
    }
    for (const dir of dirs) {
      if (!existsSync(path.join(dir, 'package.json'))) continue;
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const scripts = Object.values(pkg.scripts ?? {}).filter((cmd) => typeof cmd === 'string' && /\bvitest\b/.test(cmd));
      if (scripts.length > 0) packages.push({ dir, rel: path.relative(repoRoot, dir), name: pkg.name ?? dir, scripts });
    }
  }
  return packages;
}

/** A throwaway package with Vitest resolvable: `files` are written and `scripts` go into its package.json. */
function makePackage(files, scripts) {
  const dir = mkdtempSync(path.join(testDir, '.test-limits-'));
  mkdirSync(path.join(dir, 'node_modules'));
  symlinkSync(path.join(kernel, 'node_modules/vitest'), path.join(dir, 'node_modules/vitest'), 'dir');
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'limits-fixture', type: 'module', scripts }, null, 2)}\n`);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

/** A TypeScript config at `rel` that spreads the shared limits into `test` (the `environment` keeps Vitest's jsdom default out). */
const spreading = (rel, test) => `import { defineConfig } from 'vitest/config';\nimport { testLimits } from '${path.posix.relative(path.posix.dirname(rel), '..')}/test-limits.mjs';\nexport default defineConfig({ test: { ...testLimits, environment: 'node', ${test} } });\n`;
/** A config file with its own limit and no spread, named as a project config so Vitest accepts it as a file. */
const shortFile = (name) => `import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { name: '${name}', environment: 'node', testTimeout: 5_000 } });\n`;
const ROOT_CONFIG = 'vitest.config.ts';
const rootSpreading = (test) => spreading(ROOT_CONFIG, test);

/** Runs `body` on a throwaway package and removes it. */
async function withPackage(files, scripts, body) {
  const dir = makePackage(files, scripts);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the shared limit is the floor', () => {
  assert.equal(testLimits.testTimeout, FLOOR_MS);
});

test('a package with no config resolves Vitest\'s own default and fails', async () => {
  const violations = await withPackage({}, ['vitest run'], (dir) => packageViolations(dir, ['vitest run']));
  assert.ok(violations.includes(`(no config file) [root]: testTimeout=${VITEST_DEFAULT_MS} ms`), JSON.stringify(violations));
});

test('a config without the spread fails; a plain spread passes', async () => {
  const without = await withPackage(
    { 'vitest.config.ts': `import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { environment: 'node' } });\n` },
    ['vitest run'],
    (dir) => packageViolations(dir, ['vitest run']),
  );
  assert.ok(without.includes(`vitest.config.ts [root]: testTimeout=${VITEST_DEFAULT_MS} ms`), JSON.stringify(without));
  assert.deepEqual(
    await withPackage({ [ROOT_CONFIG]: rootSpreading('') }, ['vitest run'], (dir) => packageViolations(dir, ['vitest run'])),
    [],
  );
});

test('a project with its own lower limit fails, also when it extends another file for it', async () => {
  const inline = await withPackage(
    { [ROOT_CONFIG]: rootSpreading(`projects: [{ extends: true, test: { name: 'short', testTimeout: 5_000 } }]`) },
    ['vitest run'],
    (dir) => packageViolations(dir, ['vitest run']),
  );
  assert.ok(inline.includes('vitest.config.ts [short]: testTimeout=5000 ms'), JSON.stringify(inline));
  const extended = await withPackage(
    {
      [ROOT_CONFIG]: rootSpreading(`projects: [{ extends: './config/short.ts', test: { name: 'short' } }]`),
      'config/short.ts': shortFile('extended'),
    },
    ['vitest run'],
    (dir) => packageViolations(dir, ['vitest run']),
  );
  assert.ok(extended.includes('vitest.config.ts [short]: testTimeout=5000 ms'), JSON.stringify(extended));
});

test('a directory or glob project is read: a spreading one passes, one with its own limit fails', async () => {
  const files = {
    [ROOT_CONFIG]: rootSpreading(''),
    'projects/a/vitest.config.ts': spreading('projects/a/vitest.config.ts', ''),
    'projects/b/vitest.config.ts': shortFile('b'),
  };
  for (const projects of ["projects: ['projects/*']", "projects: ['./projects/*/vitest.config.ts']"]) {
    const spread = { ...files, [ROOT_CONFIG]: rootSpreading(projects) };
    assert.deepEqual(
      await withPackage({ ...spread, 'projects/b/vitest.config.ts': spreading('projects/b/vitest.config.ts', '') }, ['vitest run'], (dir) => packageViolations(dir, ['vitest run'])),
      [],
      projects,
    );
    const violations = await withPackage(spread, ['vitest run'], (dir) => packageViolations(dir, ['vitest run']));
    assert.ok(violations.includes('vitest.config.ts [b]: testTimeout=5000 ms'), `${projects}: ${JSON.stringify(violations)}`);
  }
});

test('a script naming a nested config brings that file in, with --config or -c', async () => {
  const files = { [ROOT_CONFIG]: rootSpreading(''), 'config/short.ts': shortFile('nested') };
  for (const script of ['vitest run --config ./config/short.ts', 'vitest run --config=./config/short.ts', 'vitest run -c config/short.ts']) {
    const violations = await withPackage(files, [script], (dir) => packageViolations(dir, [script]));
    assert.ok(violations.includes('config/short.ts [nested]: testTimeout=5000 ms'), `${script}: ${JSON.stringify(violations)}`);
  }
});

test('a script with the command-line limit is named by its line; the config check alone does not see it', async () => {
  for (const script of ['vitest run --testTimeout=5000', 'vitest run --test-timeout 5000']) {
    assert.deepEqual(limitLines(script), [1], script);
    assert.deepEqual(
      await withPackage({ [ROOT_CONFIG]: rootSpreading('') }, [script], (dir) => packageViolations(dir, [script])),
      [],
      script,
    );
  }
  assert.deepEqual(limitLines('a \\\n  b\nvitest run \\\n  --test-timeout=1 \\\n  c.test.ts\nvitest --testTimeout 1\n'), [3, 6]);
  assert.deepEqual(limitLines('step node --test \\\n  --test-timeout=60000 \\\n  a.test.mjs\n'), []);
  assert.deepEqual(limitLines('node --test --test-timeout=1 a.test.mjs\n# vitest --test-timeout 5000\n'), []);
});

test('every workspace package running Vitest has a testTimeout >= 15 s in every project, on every config its scripts reach', async () => {
  const packages = workspacePackages();
  assert.ok(packages.length > 30, `only ${packages.length} Vitest packages found`);

  const violations = [];
  for (const pkg of packages) violations.push(...(await packageViolations(pkg.dir, pkg.scripts)).map((v) => `${pkg.rel}: ${v}`));
  assert.deepEqual(
    violations,
    [],
    `Spread tooling/test-support/test-limits.mjs first in \`test\`, or after it raise \`testTimeout\` with a comment:\n${violations.join('\n')}`,
  );
});

test('the projects platform-api runs only with a test database have the limit too', async () => {
  const saved = { ...process.env };
  try {
    // Synthetic values: the config picks its projects from their presence, and resolving it connects to nothing.
    for (const name of ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'CI_PG_ADMIN_URL']) process.env[name] = 'postgres://synthetic.invalid/x';
    process.env.WORKSPACE_ID = 'synthetic';
    delete process.env.TEST_DB_NO_RESET;
    delete process.env.TEST_DB_RESET_TARGET;
    const { limits } = await resolvedLimits(path.join(repoRoot, 'apps/platform-api'));
    assert.deepEqual(limits.map(([project]) => project).sort(), ['clone', 'serial']);
    for (const [project, timeout] of limits) assert.ok(timeout >= FLOOR_MS, `${project}: testTimeout=${timeout} ms`);
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
});

test('no tracked package script, shell file or workflow gives Vitest a test limit on the command line', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const hits = [];
  for (const file of files) {
    if (file.startsWith(OUT_OF_SCOPE) || !COMMAND_FILE.test(file)) continue;
    for (const line of limitLines(readFileSync(path.join(repoRoot, file), 'utf8'))) hits.push(`${file}:${line}`);
  }
  assert.deepEqual(hits, [], `A command-line test limit is not checked by any config. Remove it:\n${hits.join('\n')}`);
});
