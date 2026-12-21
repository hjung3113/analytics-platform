// Shared Vitest project splitter for jsdom-default packages (#4451).
// Moves DOM-free test files into a separate `node` project (with optional `isolate: false`), chosen by file name:
// a test file that never touches the DOM or browser globals is named `*.node.{test,spec}.?(c|m)[jt]s?(x)`
// (conventionally `*.node.test.ts(x)`). Everything else, and every newly added test file, stays in `jsdom`.
//
// `node` tests run under the runtime trap `tooling/test-support/node-project-setup.mjs` (always their first setup file):
// a read of a browser global from workspace source throws, so a test cannot quietly take its no-browser branch.

import { fileURLToPath } from 'node:url';

const NODE_PROJECT_SETUP = fileURLToPath(new URL('./node-project-setup.mjs', import.meta.url));

const DEFAULT_EXCLUDE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/cypress/**',
  '**/.{idea,git,cache,output,temp}/**',
  '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
];

export const NODE_TEST_PATTERN = '**/*.node.{test,spec}.?(c|m)[jt]s?(x)';

// Exact complement of NODE_TEST_PATTERN for `*.{test,spec}.?(c|m)[jt]s?(x)` filenames (every prefix that does not end
// with `.node`). Picomatch 4 compiles `!(*.node)` as an unanchored lookahead (leaking names like `a.node1.test.ts` and
// `a.node.other.test.ts` into `node`) and `!(*.node.{test,spec}).*` matches directories such as `sub.js/`.
const NON_NODE_TEST_PATTERNS = [
  '**/{,node,ode,de,e}.{test,spec}.?(c|m)[jt]s?(x)',
  '**/{[^e],*[^e],[^d]e,*[^d]e,[^o]de,*[^o]de,[^n]ode,*[^n]ode,*[^.]node}.{test,spec}.?(c|m)[jt]s?(x)',
];

/**
 * Split a package's Vitest suite into a `node` project for DOM-free tests and a `jsdom` project for everything else.
 * Both projects share the same `include` unchanged and partition matched test files strictly by complementary `exclude`
 * globs so every matching test file belongs to exactly one project regardless of `include` brace syntax.
 *
 * @param {object} options
 * @param {boolean} [options.nodeIsolate=true] Whether the `node` project isolates each file (`false` shares a worker).
 * @param {string[]} [options.nodeSetupFiles=[]] Setup files for the `node` project, run after the runtime trap (defaults to none so jsdom setup is skipped).
 * @param {string[]} [options.include] Optional shared `include` globs applied unchanged to both projects. Should match Vitest test files (`*.{test,spec}.?(c|m)[jt]s?(x)`).
 * @param {string[]} [options.exclude] Optional extra `exclude` globs applied to both projects.
 * @param {Record<string, unknown>} [options.jsdom={}] Additional Vitest `test` options for the `jsdom` project.
 * @param {Record<string, unknown>} [options.node={}] Additional Vitest `test` options for the `node` project.
 */
export function splitNodeAndJsdomProjects({
  nodeIsolate = true,
  nodeSetupFiles = [],
  include,
  exclude = [],
  jsdom = {},
  node = {},
}) {
  const baseExclude = [...DEFAULT_EXCLUDE, ...exclude];
  const sharedInclude = include ? { include } : {};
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
        exclude: [...baseExclude, ...NON_NODE_TEST_PATTERNS],
      },
    },
    {
      extends: true,
      test: {
        ...jsdom,
        name: 'jsdom',
        environment: 'jsdom',
        ...sharedInclude,
        exclude: [...baseExclude, NODE_TEST_PATTERN],
      },
    },
  ];
}
