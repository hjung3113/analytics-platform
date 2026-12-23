export interface SplitNodeAndJsdomProjectTestConfig {
  name: 'node' | 'jsdom' | 'jsdom-isolated';
  environment: 'node' | 'jsdom';
  pool?: 'forks' | 'vmForks';
  isolate?: boolean;
  setupFiles?: string[];
  include?: string[];
  exclude: string[];
}

export interface JsdomAlias {
  find: string | RegExp;
  replacement: string;
}

/** The part of a Vitest plugin that the splitter uses. */
export interface TestNamedDirectoryCheck {
  name: string;
  configureVitest(context: { project: { config: { dir?: string; root: string } } }): void;
}

export interface SplitNodeAndJsdomProjectConfig {
  extends: true;
  /** Fails Vitest at startup when a directory under the search root, outside `node_modules` and `.git`, is named like a test file. */
  plugins: TestNamedDirectoryCheck[];
  resolve?: { alias: JsdomAlias[] };
  test: SplitNodeAndJsdomProjectTestConfig;
}

export interface SplitNodeAndJsdomProjectsOptions {
  /** Whether the `node` project isolates each file (`false` shares a worker). Defaults to `true`. */
  nodeIsolate?: boolean;
  /** Setup files for the `node` project, run after `tooling/test-support/node-project-setup.mjs`. Defaults to `[]` so jsdom setup is not loaded. */
  nodeSetupFiles?: string[];
  /** Optional shared `include` globs applied unchanged to both projects; files are assigned by the `.node.` suffix. */
  include?: string[];
  /** Optional extra `exclude` globs appended after the pinned Vitest `configDefaults.exclude` for both projects. */
  exclude?: string[];
  /** Additional Vitest `test` options for the `jsdom` project. */
  jsdom?: Record<string, unknown>;
  /** Additional Vitest `test` options for the `node` project. */
  node?: Record<string, unknown>;
  /** Run the `jsdom` project in `vmForks`, with `*.isolated.test.ts(x)` files in a third, isolated project. Defaults to `false`. Also set `vmMemoryLimit` in the package's root `test` options. */
  jsdomVm?: boolean;
  /** Module aliases for the jsdom projects only. */
  jsdomAlias?: JsdomAlias[];
}

export function splitNodeAndJsdomProjects(
  options: SplitNodeAndJsdomProjectsOptions,
): SplitNodeAndJsdomProjectConfig[];
