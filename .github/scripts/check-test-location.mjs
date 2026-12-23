#!/usr/bin/env node
// New tests go in the `__tests__/` folder of the feature folder they test (ADR-0090, #3183). Fails when the change adds a test file outside
// one; a moved file is not an addition, so tests are moved when their files are touched, never all at once (#2206).
// Scope: product code under packages/, menus/, platform/ and apps/. Exceptions, each with its reason:
// - apps/platform-e2e: Playwright specs keep the runner's own layout.
// - packages/eqv/<package>/test/: the EQV packages came with a `test/` folder per package, which already keeps tests out of the source folders.
// PR CI runs it against the PR base (a main push would only turn main red after the merge). Node builtins only.
//
// It also fails when a package whose Vitest config calls the project splitter (tooling/test-support/vitest-projects.mjs) has a tracked
// directory named like a test file (`x.test.ts/`): the splitter's name patterns would drop every test inside it without a word (#4451).
// Other packages keep such a directory, because their runner finds the tests in it.
//
// Usage: node .github/scripts/check-test-location.mjs --base <commit> | --self-test
// Exit status: 0 = clean, 1 = at least one misplaced test or such a directory, 2 = usage or git error.
import { spawnSync } from 'node:child_process';

const RULE = 'docs/adr/0090-repo-structure-by-branch.md';
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TEST_NAMED_DIRECTORY = /^(?:.*\/)?[^/]*\.(?:test|spec)\.[cm]?[jt]sx?(?=\/)/;
const SCOPE = ['packages/', 'menus/', 'platform/', 'apps/'];
const EXEMPT = [/^apps\/platform-e2e\//, /^packages\/eqv\/[^/]+\/test\//];

/** The added test files that sit outside a `__tests__/` folder, each with the place it belongs. */
export function misplaced(added) {
  return added
    .filter(path => TEST_FILE.test(path) && SCOPE.some(root => path.startsWith(root)) && !EXEMPT.some(rule => rule.test(path)))
    .filter(path => !path.split('/').includes('__tests__'))
    .map(path => {
      const slash = path.lastIndexOf('/');
      return { path, target: `${path.slice(0, slash)}/__tests__/${path.slice(slash + 1)}` };
    });
}

/** The package folders (`packages/a/`) of the Vitest configs that call the project splitter, from `git grep -l <name> HEAD` output. */
export function splitterRoots(grepOutput) {
  return grepOutput.split('\n').filter(Boolean).map(line => line.replace(/^HEAD:/, '').replace(/[^/]*$/, ''));
}

/** The directories under these package folders that are named like a test file and hold one of these paths. */
export function testNamedDirectories(paths, roots) {
  return [...new Set(paths.filter(path => roots.some(root => path.startsWith(root))).map(path => TEST_NAMED_DIRECTORY.exec(path)?.[0]).filter(Boolean))];
}

/** Paths `git diff --name-status -M` lists as added (`A`); renames (`R…`) and copies keep their history and are not additions. */
export function addedPaths(nameStatus) {
  return nameStatus.split('\n').map(line => line.split('\t')).filter(([status, path]) => status === 'A' && path).map(([, path]) => path);
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

function selfTest() {
  const cases = [
    [['menus/mars/hw-time/src/pages/analysis/heldPanels.test.ts'], ['menus/mars/hw-time/src/pages/analysis/__tests__/heldPanels.test.ts']],
    [['packages/sdk/kernel/src/saved-view/__tests__/panel-graph.test.ts'], []],
    [['platform/voc/src/a.test.tsx', 'apps/platform-web/src/b.test.mjs'], ['platform/voc/src/__tests__/a.test.tsx', 'apps/platform-web/src/__tests__/b.test.mjs']],
    [['apps/platform-e2e/tests/x.test.ts', 'packages/eqv/core/test/a.test.ts', 'packages/eqv/core/src/a.test.ts'], ['packages/eqv/core/src/__tests__/a.test.ts']],
    [['tooling/gen-menu/src/a.test.ts', '.github/scripts/a.test.mjs', 'packages/sdk/ui/src/a.ts', 'menus/x/src/testing.ts'], []],
  ];
  for (const [input, expected] of cases) {
    const actual = misplaced(input).map(item => item.target);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`misplaced(${JSON.stringify(input)}) = ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
  const listed = addedPaths('A\tmenus/a.test.ts\nR100\tmenus/old.test.ts\tmenus/__tests__/old.test.ts\nM\tmenus/b.test.ts\nC90\tx\ty\n');
  if (JSON.stringify(listed) !== JSON.stringify(['menus/a.test.ts'])) throw new Error(`addedPaths gave ${JSON.stringify(listed)}`);
  const directories = testNamedDirectories([
    'packages/a/src/__tests__/x.test.ts/fixture.json', 'packages/a/src/__tests__/x.isolated.spec.tsx/b.test.ts', 'packages/a/src/__tests__/x.isolated.spec.tsx/c.test.ts',
    'packages/a/src/__tests__/x.test.ts', 'packages/a/src/__tests__/x.test.ts-snapshots/a.png', 'packages/a/src/sub.js/a.test.ts', 'tooling/x.test.mjs/a.ts',
    'packages/eqv/core/test/x.spec.ts/a.spec.ts', 'apps/platform-e2e/tests/x.spec.ts/a.spec.ts', 'packages/ab/src/x.test.ts/a.test.ts',
  ], splitterRoots('HEAD:packages/a/vitest.config.ts\nHEAD:platform/b/vitest.config.mts\n'));
  const expectedDirectories = ['packages/a/src/__tests__/x.test.ts', 'packages/a/src/__tests__/x.isolated.spec.tsx'];
  if (JSON.stringify(directories) !== JSON.stringify(expectedDirectories)) throw new Error(`testNamedDirectories gave ${JSON.stringify(directories)}`);
  console.log('check-test-location self-test passed');
}

function main(argv) {
  if (argv[0] === '--self-test') { selfTest(); return 0; }
  const base = argv[0] === '--base' ? argv[1] : undefined;
  if (!base) { console.error('usage: check-test-location.mjs --base <commit> | --self-test'); return 2; }
  let found;
  let directories;
  try {
    const from = git(['merge-base', base, 'HEAD']).trim();
    found = misplaced(addedPaths(git(['diff', '--name-status', '-M', from, 'HEAD'])));
    // `git grep` exits 1 when nothing matches, so losing track of the splitter is an error here, not a pass.
    const roots = splitterRoots(git(['grep', '-l', '--full-name', 'splitNodeAndJsdomProjects', 'HEAD', '--', ':(top,glob)**/vitest.config.*']));
    directories = testNamedDirectories(git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD']).split('\0'), roots);
  } catch (error) {
    console.error(String(error.message ?? error));
    return 2;
  }
  if (directories.length) {
    console.error('A directory named like a test file hides the tests inside it from the Vitest project splitter. Rename:');
    for (const directory of directories) console.error(`  ${directory}/`);
  }
  if (!found.length && !directories.length) { console.log('check-test-location: no new test outside __tests__/, no directory named like a test file in a package that uses the splitter'); return 0; }
  if (found.length) console.error(`New tests go in the __tests__/ folder of the feature folder they test (${RULE}). Move:`);
  for (const { path, target } of found) console.error(`  ${path} -> ${target}`);
  return 1;
}

process.exitCode = main(process.argv.slice(2));
