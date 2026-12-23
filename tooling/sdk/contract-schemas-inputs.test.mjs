// #4470: `turbo.json` `@ap/contract-schemas#build` declares the files outside the package that its build reads. TypeScript says what is read and
// Turbo what is hashed; both must agree. It runs here, uncached: turbo's cache for a package `test` cannot see an edit of `turbo.json`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const packageDir = join(repoRoot, 'packages/sdk/contract-schemas');
/** Repo paths outside the package. Installed packages are left to the lockfile. */
const outside = (paths) => new Set(paths.map((path) => relative(repoRoot, realpathSync(path))).filter((path) => !path.startsWith('packages/sdk/contract-schemas/') && !path.includes('node_modules/')));

/** The sources and the configs (every `extends` included) of each compiler call in the package's build script. */
function read() {
  const configs = [];
  const host = { ...ts.sys, readFile: (path) => (configs.push(path), ts.sys.readFile(path)), onUnRecoverableConfigFileDiagnostic: ({ messageText }) => assert.fail(messageText) };
  const calls = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).scripts.build.split('&&').map((call) => call.trim().split(' ')).filter(([command]) => command === 'tsc');
  const sources = calls.flatMap(([, ...args]) => {
    const { options } = ts.parseCommandLine(args);
    const parsed = ts.getParsedCommandLineOfConfigFile(join(packageDir, options.project), options, host);
    return ts.createProgram(parsed.fileNames, parsed.options).getSourceFiles().map(({ fileName }) => fileName);
  });
  return { sources: outside(sources), configs: outside(configs) };
}

test('the declared build inputs of @ap/contract-schemas are exactly the outside files its build reads', () => {
  const { tasks, globalCacheInputs } = JSON.parse(execFileSync(join(repoRoot, 'node_modules/.bin/turbo'), ['run', 'build', '--filter=@ap/contract-schemas', '--dry=json'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const inputs = (task) => Object.keys(task.inputs).map((path) => resolve(repoRoot, task.directory, path));
  const build = tasks.find(({ taskId }) => taskId === '@ap/contract-schemas#build');
  const declared = outside(inputs(build));
  const hashed = outside([...tasks.flatMap(inputs), ...Object.keys(globalCacheInputs.files).map((path) => join(repoRoot, path))]); // with the tasks the build depends on and `globalDependencies`
  const { sources, configs } = read();
  assert.ok(sources.size > 0 && configs.size > 0, 'the build reads contracts sources and the shared config');
  assert.deepEqual({
    undeclared: [...sources.difference(declared)],
    unread: [...declared.difference(sources.union(configs))],
    unhashedConfigs: [...configs.difference(hashed)],
    matchNothing: build.resolvedTaskDefinition.inputs.filter((input) => !input.startsWith('!') && globSync(input, { cwd: packageDir }).length === 0),
  }, { undeclared: [], unread: [], unhashedConfigs: [], matchNothing: [] });
});
