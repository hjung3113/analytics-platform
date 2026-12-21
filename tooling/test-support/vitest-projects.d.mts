import type { TestProjectConfiguration } from 'vitest/config';

export interface SplitNodeAndJsdomProjectsOptions {
  /** Package-relative test files that never touch the DOM or browser globals. */
  nodeFiles: readonly string[];
  /** Whether the `node` project isolates each file (`false` shares a worker). Defaults to `true`. */
  nodeIsolate?: boolean;
  /** Setup files for the `node` project. Defaults to `[]` so jsdom setup is not loaded. */
  nodeSetupFiles?: string[];
  /** Optional `include` globs applied to the `jsdom` project. */
  include?: string[];
  /** Optional extra `exclude` globs applied to both projects. */
  exclude?: string[];
  /** Additional Vitest `test` options for the `jsdom` project. */
  jsdom?: Record<string, unknown>;
  /** Additional Vitest `test` options for the `node` project. */
  node?: Record<string, unknown>;
}

export function splitNodeAndJsdomProjects(
  options: SplitNodeAndJsdomProjectsOptions,
): TestProjectConfiguration[];
