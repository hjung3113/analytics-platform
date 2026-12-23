// #4470: `turbo.json` `@ap/contract-schemas#build` declares the files outside the package that its build compiles. The list and what
// `tsc` really reads must be the same set. It runs here, uncached, because turbo's cache for a package `test` cannot see an edit of `turbo.json`.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';

const run = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageDir = join(repoRoot, 'packages/sdk/contract-schemas');
const TASK = '@ap/contract-schemas#build';

/** Repo-relative paths outside the package. Installed packages are left to the lockfile. */
const outside = (paths) => [...new Set(paths.map((path) => relative(repoRoot, path).split(sep).join('/')))]
  .filter((path) => !path.startsWith('packages/sdk/contract-schemas/') && !path.split('/').includes('node_modules'))
  .sort();

/** What every `tsc -p` of the package's own build script compiles, so a new leaf is covered. */
async function filesRead() {
  const { build } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).scripts;
  const projects = [...build.matchAll(/\btsc -p (\S+)/g)].map((match) => match[1]);
  assert.ok(projects.length > 0, 'the build script names its tsc projects');
  assert.equal(projects.length, [...build.matchAll(/\btsc\b/g)].length, `every compiler call of the build is written as "tsc -p <project>": ${build}`);
  const lists = await Promise.all(projects.map((project) =>
    run(join(packageDir, 'node_modules/.bin/tsc'), ['-p', project, '--listFilesOnly'], { cwd: packageDir, maxBuffer: 16 * 1024 * 1024 })));
  return outside(lists.flatMap(({ stdout }) => stdout.split(/\r?\n/).filter(Boolean)).map((path) => resolve(packageDir, path)));
}

/** `--listFilesOnly` leaves out the configs a project extends. Turbo hashes the package's own files and, as a devDependency, `@ap/tsconfig`: nothing else may be extended. */
function configsHashedByTurbo() {
  for (const file of readdirSync(packageDir).filter((name) => /^tsconfig.*\.json$/.test(name))) {
    const { config, error } = ts.readConfigFile(join(packageDir, file), ts.sys.readFile);
    assert.ok(config && !error, `${file} is readable`);
    for (const base of [config.extends ?? []].flat()) assert.match(base, /^(?:\.\/tsconfig[^/]*\.json|@ap\/tsconfig\/[^/]+\.json)$/, `${file} extends a config that turbo.json does not cover`);
  }
}

/** The dry plan drops a path that matches nothing, so a literal one of a deleted file is looked up here. */
function declaredPathsExist() {
  const { inputs } = JSON.parse(readFileSync(join(repoRoot, 'turbo.json'), 'utf8')).tasks[TASK];
  const paths = inputs.filter((input) => input.startsWith('$TURBO_ROOT$/') && !input.includes('*')).map((input) => input.slice('$TURBO_ROOT$/'.length));
  assert.deepEqual(paths.filter((path) => !existsSync(join(repoRoot, path))), [], `turbo.json "${TASK}" declares files that do not exist`);
}

/** Turbo's own dry plan, so a glob counts by what it matches. */
async function filesDeclared() {
  const { stdout } = await run(join(repoRoot, 'node_modules/.bin/turbo'), ['run', 'build', '--filter=@ap/contract-schemas', '--dry=json'], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  const task = JSON.parse(stdout).tasks.find(({ taskId }) => taskId === TASK);
  assert.ok(task, `${TASK} is in turbo's plan`);
  return outside(Object.keys(task.inputs).map((path) => resolve(packageDir, path)));
}

test('the declared build inputs of @ap/contract-schemas are exactly the outside files its build reads', async () => {
  configsHashedByTurbo();
  declaredPathsExist();
  const [read, declared] = await Promise.all([filesRead(), filesDeclared()]);
  assert.ok(read.length > 0, 'the build reads canonical contracts sources');
  assert.deepEqual({
    undeclared: read.filter((path) => !declared.includes(path)),
    unread: declared.filter((path) => !read.includes(path)),
  }, { undeclared: [], unread: [] }, `turbo.json "${TASK}" inputs differ from what tsc reads`);
});
