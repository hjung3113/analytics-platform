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

import { fileURLToPath } from 'node:url';

const NODE_PROJECT_SETUP = fileURLToPath(new URL('./node-project-setup.mjs', import.meta.url));
const VM_PROJECT_SETUP = fileURLToPath(new URL('./vm-project-setup.mjs', import.meta.url));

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

/**
 * Split a package's Vitest suite into a `node` project for DOM-free tests and a `jsdom` project for everything else.
 * Both projects share the same `include` unchanged, use a base exclude of the pinned Vitest default
 * (`configDefaults.exclude`) plus the package's `exclude`, and assign files strictly by the `.node.` suffix
 * (a directory named like a test file is not supported, because exclusions also apply to directories:
 * `.github/scripts/check-test-location.mjs` fails when one exists).
 *
 * @param {object} options
 * @param {boolean} [options.nodeIsolate=true] Whether the `node` project isolates each file (`false` shares a worker).
 * @param {string[]} [options.nodeSetupFiles=[]] Setup files for the `node` project, run after the runtime trap (defaults to none so jsdom setup is skipped).
 * @param {string[]} [options.include] Optional shared `include` globs applied unchanged to both projects. Should match Vitest test files (`*.{test,spec}.?(c|m)[jt]s?(x)`).
 * @param {string[]} [options.exclude] Optional extra `exclude` globs appended after the pinned Vitest defaults for both projects.
 * @param {Record<string, unknown>} [options.jsdom={}] Additional Vitest `test` options for the `jsdom` project.
 * @param {Record<string, unknown>} [options.node={}] Additional Vitest `test` options for the `node` project.
 * @param {boolean} [options.jsdomVm=false] Run the `jsdom` project in `vmForks` and `*.isolated.` files in a third, isolated project. Set `vmMemoryLimit` in the package's root `test` options: Vitest reads it only there.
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
  const jsdomProject = (name, options, ...assigned) => ({
    extends: true,
    ...(jsdomAlias ? { resolve: { alias: jsdomAlias } } : {}),
    test: {
      ...jsdom,
      ...options,
      name,
      environment: 'jsdom',
      ...sharedInclude,
      exclude: [...baseExclude, ...assigned],
    },
  });
  return [
    {
      extends: true,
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
          jsdomProject(
            'jsdom',
            { pool: 'vmForks', setupFiles: [VM_PROJECT_SETUP, ...[jsdom.setupFiles ?? []].flat()] },
            NODE_TEST_PATTERN,
            ISOLATED_TEST_PATTERN,
          ),
          jsdomProject('jsdom-isolated', { pool: 'forks', isolate: true }, NON_ISOLATED_TEST_PATTERN),
        ]
      : [jsdomProject('jsdom', {}, NODE_TEST_PATTERN)]),
  ];
}
