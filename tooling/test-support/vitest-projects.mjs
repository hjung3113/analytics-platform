// Shared Vitest project splitter for jsdom-default packages (#4451).
// Moves strictly DOM-free test files into a separate `node` project (with optional `isolate: false`),
// leaving DOM tests and any newly added test file in the `jsdom` project by default.
//
// Files listed in `nodeFiles` are guarded in CI by `tooling/scripts/check-node-tests.mjs`.

const DEFAULT_EXCLUDE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/cypress/**',
  '**/.{idea,git,cache,output,temp}/**',
  '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
];

/**
 * Split a package's Vitest suite into a `node` project for DOM-free tests and a `jsdom` project for everything else.
 *
 * @param {object} options
 * @param {readonly string[]} options.nodeFiles Package-relative test files that never touch the DOM or browser globals.
 * @param {boolean} [options.nodeIsolate=true] Whether the `node` project isolates each file (`false` shares a worker).
 * @param {string[]} [options.nodeSetupFiles=[]] Setup files for the `node` project (defaults to none so jsdom setup is skipped).
 * @param {string[]} [options.include] Optional shared `include` globs applied to the `jsdom` project.
 * @param {string[]} [options.exclude] Optional extra `exclude` globs applied to both projects.
 * @param {Record<string, unknown>} [options.jsdom={}] Additional Vitest `test` options for the `jsdom` project.
 * @param {Record<string, unknown>} [options.node={}] Additional Vitest `test` options for the `node` project.
 */
export function splitNodeAndJsdomProjects({
  nodeFiles,
  nodeIsolate = true,
  nodeSetupFiles = [],
  include,
  exclude = [],
  jsdom = {},
  node = {},
}) {
  const uniqueNodeFiles = [...new Set(nodeFiles)];
  const baseExclude = [...DEFAULT_EXCLUDE, ...exclude];
  return [
    {
      extends: true,
      test: {
        ...node,
        name: 'node',
        environment: 'node',
        isolate: nodeIsolate,
        setupFiles: nodeSetupFiles,
        include: uniqueNodeFiles,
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
        exclude: [...baseExclude, ...uniqueNodeFiles],
      },
    },
  ];
}
