export interface SplitNodeAndJsdomProjectTestConfig {
  name: 'node' | 'jsdom';
  environment: 'node' | 'jsdom';
  isolate?: boolean;
  setupFiles?: string[];
  include?: string[];
  exclude: string[];
}

export interface SplitNodeAndJsdomProjectConfig {
  extends: true;
  test: SplitNodeAndJsdomProjectTestConfig;
}

export interface SplitNodeAndJsdomProjectsOptions {
  /** Whether the `node` project isolates each file (`false` shares a worker). Defaults to `true`. */
  nodeIsolate?: boolean;
  /** Setup files for the `node` project, run after `tooling/test-support/node-project-setup.mjs`. Defaults to `[]` so jsdom setup is not loaded. */
  nodeSetupFiles?: string[];
  /** Optional shared `include` globs applied unchanged to both projects; files are assigned by the `.node.` suffix (a directory named like a test file is not partitioned). */
  include?: string[];
  /** Optional extra `exclude` globs appended after the pinned Vitest `configDefaults.exclude` for both projects. */
  exclude?: string[];
  /** Additional Vitest `test` options for the `jsdom` project. */
  jsdom?: Record<string, unknown>;
  /** Additional Vitest `test` options for the `node` project. */
  node?: Record<string, unknown>;
}

export function splitNodeAndJsdomProjects(
  options: SplitNodeAndJsdomProjectsOptions,
): SplitNodeAndJsdomProjectConfig[];
