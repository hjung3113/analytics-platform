// Shared Vitest project splitter for jsdom-default packages (#4451).
// Moves DOM-free test files into a separate `node` project (with optional `isolate: false`), chosen by file name:
// a test file that never touches the DOM or browser globals is named `*.node.test.ts(x)`. Everything else, and every
// newly added test file, stays in the `jsdom` project by default.
//
// `*.node.test.ts(x)` files run under the runtime trap `tooling/test-support/node-project-setup.mjs` (always their first setup file):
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

export const NODE_TEST_PATTERN = '**/*.node.test.{ts,tsx}';

/**
 * Split a package's Vitest suite into a `node` project for DOM-free tests and a `jsdom` project for everything else.
 *
 * @param {object} options
 * @param {boolean} [options.nodeIsolate=true] Whether the `node` project isolates each file (`false` shares a worker).
 * @param {string[]} [options.nodeSetupFiles=[]] Setup files for the `node` project, run after the runtime trap (defaults to none so jsdom setup is skipped).
 * @param {string[]} [options.include] Optional shared `include` globs applied to the `jsdom` project. Every glob must
 *   contain a literal `.test.` segment (otherwise config load throws) so the `node` project gets the same globs with
 *   `.test.` replaced by `.node.test.` and a narrower include gains no file through the `node` project.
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
  if (include) {
    for (const glob of include) {
      if (!glob.includes('.test.')) {
        throw new Error(
          `splitNodeAndJsdomProjects: include glob "${glob}" must contain a literal ".test." segment so it can be mapped to ".node.test." for the node project.`,
        );
      }
    }
  }
  const nodeInclude = include
    ? include.map((glob) => glob.replace('.test.', '.node.test.'))
    : [NODE_TEST_PATTERN];
  return [
    {
      extends: true,
      test: {
        ...node,
        name: 'node',
        environment: 'node',
        isolate: nodeIsolate,
        setupFiles: [NODE_PROJECT_SETUP, ...nodeSetupFiles],
        include: nodeInclude,
        exclude: baseExclude,
      },
    },
    {
      extends: true,
      test: {
        ...jsdom,
        name: 'jsdom',
        environment: 'jsdom',
        ...(include ? { include } : {}),
        exclude: [...baseExclude, NODE_TEST_PATTERN],
      },
    },
  ];
}
