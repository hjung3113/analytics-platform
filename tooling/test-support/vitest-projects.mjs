// Shared Vitest project splitter for jsdom-default packages (#4451).
// Moves DOM-free test files into a separate `node` project (with optional `isolate: false`), chosen by file name:
// a test file that never touches the DOM or browser globals is named `*.node.{test,spec}.?(c|m)[jt]s?(x)`
// (conventionally `*.node.test.ts(x)`). Everything else, and every newly added test file, stays in `jsdom`.
//
// `node` tests run under the runtime trap `tooling/test-support/node-project-setup.mjs` (always their first setup file):
// a read of a browser global from workspace source throws, so a test cannot quietly take its no-browser branch.
//
// `jsdomVm: true` runs the `jsdom` project in `vmForks`: files share a process, and each gets a new VM context and a new
// jsdom. A file that needs a process of its own is named `*.isolated.{test,spec}.?(c|m)[jt]s?(x)` and runs in a third
// project, `jsdom-isolated`. `vm-project-setup.mjs` is the first setup file of the `jsdom` project.
//
// Every jsdom project runs `late-timers-setup.mjs` before the package's own setup files.

import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_PROJECT_SETUP = fileURLToPath(new URL('./node-project-setup.mjs', import.meta.url));
const LATE_TIMERS_SETUP = fileURLToPath(new URL('./late-timers-setup.mjs', import.meta.url));
const VM_PROJECT_SETUP = fileURLToPath(new URL('./vm-project-setup.mjs', import.meta.url));
const REPO_ROOT = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));

/** The packages that may set `jsdomVm`. The self-test scans the source of these and of their workspace dependencies for globals the VM project lacks. */
export const VM_PACKAGES = ['packages/sdk/ui', 'packages/sdk/components', 'packages/feature/screens'];

// Literal copy of pinned Vitest 5.1.2 `configDefaults.exclude` (this helper lives outside any package and cannot
// import `vitest/config`). Self-tested against the installed `vitest/config` in `node-project-setup.test.mjs`.
const DEFAULT_EXCLUDE = [
  '**/node_modules/**',
  '**/.git/**',
];

const TEST_FILE_SUFFIX = '.{test,spec}.?(c|m)[jt]s?(x)';

export const NODE_TEST_PATTERN = `**/*.node${TEST_FILE_SUFFIX}`;
const ISOLATED_TEST_PATTERN = `**/*.isolated${TEST_FILE_SUFFIX}`;

// Exact complement of NODE_TEST_PATTERN for `*.{test,spec}.?(c|m)[jt]s?(x)` filenames (every basename that does not end
// with `.node`). Picomatch 4 compiles `!(*.node)` as an unanchored lookahead (leaking `a.node1.test.ts` and
// `a.node.other.test.ts` into `node`); the end-of-segment lookahead keeps the negation anchored to the basename.
const NON_NODE_TEST_PATTERN = `**/(?!*.node${TEST_FILE_SUFFIX}(?![^/]))*${TEST_FILE_SUFFIX}`;
const NON_ISOLATED_TEST_PATTERN = `**/(?!*.isolated${TEST_FILE_SUFFIX}(?![^/]))*${TEST_FILE_SUFFIX}`;

const TEST_NAMED = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// The directories of DEFAULT_EXCLUDE.
const UNSEARCHED = new Set(['node_modules', '.git']);

/** Throws on the first directory under `root` that is named like a test file. Follows links; searches each real directory once. */
function rejectTestNamedDirectories(root) {
  const seen = new Set();
  const visit = (directory) => {
    let real;
    let entries;
    try {
      real = realpathSync(directory);
      entries = readdirSync(real, { withFileTypes: true });
    } catch (error) {
      // A link to a file, a broken or circular link, or a directory removed meanwhile: nothing to search.
      if (['ENOTDIR', 'ENOENT', 'ELOOP'].includes(error.code)) return;
      throw error;
    }
    // Before the `seen` check: a link can have such a name when its target has another one.
    if (directory !== root && TEST_NAMED.test(directory)) {
      throw new Error(
        `A directory named like a test file can hide tests that belong to another Vitest project. Rename it:\n  ${directory}\n`,
      );
    }
    if (seen.has(real)) return;
    seen.add(real);
    for (const entry of entries) {
      if (UNSEARCHED.has(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      visit(path.join(directory, entry.name));
    }
  };
  visit(root);
}

/** A plugin for every project of one split, so that any `--project` runs the check; each search root is searched once. */
function testNamedDirectoryCheck() {
  const checked = new Set();
  return {
    name: 'ap:test-named-directories',
    configureVitest({ project }) {
      // `||` as in Vitest: an empty `dir` means the root.
      const root = path.resolve(project.config.dir || project.config.root);
      if (checked.has(root)) return;
      checked.add(root);
      rejectTestNamedDirectories(root);
    },
  };
}

/** A plugin for the `vmForks` project: Vitest stops at startup when the package is not in VM_PACKAGES, whatever its config looks like. */
function vmPackageCheck() {
  return {
    name: 'ap:vm-packages',
    configureVitest({ project }) {
      const dir = path.relative(REPO_ROOT, realpathSync(project.config.root)).split(path.sep).join('/');
      // The throwaway packages of the self-tests live in this folder.
      if ([...VM_PACKAGES, 'tooling/test-support'].some((known) => `${dir}/`.startsWith(`${known}/`))) return;
      throw new Error(`${dir} sets jsdomVm and is not in VM_PACKAGES of tooling/test-support/vitest-projects.mjs. Add it there and run the self-test vm-project-setup.test.mjs.`);
    },
  };
}

/**
 * Split a package's Vitest suite into a `node` project for DOM-free tests and a `jsdom` project for everything else.
 * Both projects share the same `include` unchanged, use a base exclude of the pinned Vitest default
 * (`configDefaults.exclude`) plus the package's `exclude`, and assign files strictly by the `.node.` suffix.
 *
 * Exclusions also apply to directories, so a directory named like a test file (`x.test.ts/`) can hide tests that belong
 * to another project. Vitest therefore fails at startup when one exists anywhere under the search root, outside
 * `node_modules` and `.git`. One made while watching is caught at the next start.
 *
 * @param {object} options
 * @param {boolean} [options.nodeIsolate=true] Whether the `node` project isolates each file (`false` shares a worker).
 * @param {string[]} [options.nodeSetupFiles=[]] Setup files for the `node` project, run after the runtime trap (defaults to none so jsdom setup is skipped).
 * @param {string[]} [options.include] Optional shared `include` globs applied unchanged to both projects. Should match Vitest test files (`*.{test,spec}.?(c|m)[jt]s?(x)`).
 * @param {string[]} [options.exclude] Optional extra `exclude` globs appended after the pinned Vitest defaults for both projects.
 * @param {Record<string, unknown>} [options.jsdom={}] Additional Vitest `test` options for the `jsdom` project.
 * @param {Record<string, unknown>} [options.node={}] Additional Vitest `test` options for the `node` project.
 * @param {boolean} [options.jsdomVm=false] Run the `jsdom` project in `vmForks` and `*.isolated.` files in a third, isolated project. Only for a package in VM_PACKAGES. Set `vmMemoryLimit` in the package's root `test` options: Vitest reads it only there.
 * @param {{ find: string | RegExp, replacement: string }[]} [options.jsdomAlias] Module aliases for the jsdom projects only.
 */
export function splitNodeAndJsdomProjects({
  nodeIsolate = true,
  nodeSetupFiles = [],
  include,
  exclude = [],
  jsdom = {},
  node = {},
  jsdomVm = false,
  jsdomAlias,
}) {
  const baseExclude = [...DEFAULT_EXCLUDE, ...exclude];
  const sharedInclude = include ? { include } : {};
  const plugins = [testNamedDirectoryCheck()];
  const jsdomProject = (name, { firstSetup = [], ...options }, ...assigned) => ({
    extends: true,
    plugins,
    ...(jsdomAlias ? { resolve: { alias: jsdomAlias } } : {}),
    test: {
      ...jsdom,
      ...options,
      name,
      environment: 'jsdom',
      setupFiles: [...firstSetup, LATE_TIMERS_SETUP, ...[jsdom.setupFiles ?? []].flat()],
      ...sharedInclude,
      exclude: [...baseExclude, ...assigned],
    },
  });
  return [
    {
      extends: true,
      plugins,
      test: {
        ...node,
        name: 'node',
        environment: 'node',
        isolate: nodeIsolate,
        setupFiles: [NODE_PROJECT_SETUP, ...nodeSetupFiles],
        ...sharedInclude,
        exclude: [...baseExclude, NON_NODE_TEST_PATTERN],
      },
    },
    ...(jsdomVm
      ? [
          {
            ...jsdomProject(
              'jsdom',
              { pool: 'vmForks', firstSetup: [VM_PROJECT_SETUP] },
              NODE_TEST_PATTERN,
              ISOLATED_TEST_PATTERN,
            ),
            plugins: [...plugins, vmPackageCheck()],
          },
          jsdomProject('jsdom-isolated', { pool: 'forks', isolate: true }, NON_ISOLATED_TEST_PATTERN),
        ]
      : [jsdomProject('jsdom', {}, NODE_TEST_PATTERN)]),
  ];
}
