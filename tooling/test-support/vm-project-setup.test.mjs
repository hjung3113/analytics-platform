// Self-test of the `jsdomVm` switch of `splitNodeAndJsdomProjects` and its setup file `vm-project-setup.mjs` (#4451).
// Every case runs real Vitest suites through the splitter:
// 1. every test file lands in exactly one of the three projects, and nothing changes without the switch;
// 2. the globals of the `vmForks` project are compared with plain Node and with the isolated jsdom project;
// 3. the process guard names the file that leaves the shared process changed, also when no hook of that file runs, and
//    puts the process back before the next file;
// 4. a directory named like a test file stops Vitest at startup, with and without the switch;
// 5. a package that is not in VM_PACKAGES cannot set the switch.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { splitNodeAndJsdomProjects, VM_PACKAGES } from './vitest-projects.mjs';
import { UNRESTORED_MEMBERS, UNRESTORED_NODE_GLOBALS } from './vm-missing-globals.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..');
const LATE_TIMERS_SETUP = path.join(testDir, 'late-timers-setup.mjs');
const splitterUrl = pathToFileURL(path.join(testDir, 'vitest-projects.mjs')).href;
// The two jsdom versions in the workspace.
const JSDOM_PACKAGES = ['packages/sdk/components', 'packages/feature/screens'];

/** Runs `body(dir)` in a throwaway package that has these files, the splitter's config and one workspace package's jsdom. */
function withFixture({ files, options = { jsdomVm: true }, owner = JSDOM_PACKAGES[0], inOrder = false, parent = testDir }, body) {
  const dir = mkdtempSync(path.join(parent, '.vm-selftest-'));
  const modules = path.join(repoRoot, owner, 'node_modules');
  // Vite serves files of the package's own workspace only: a package outside this one also needs the shared setup files.
  const fsAllow = parent === testDir ? '' : `server: { fs: { allow: ['.', ${JSON.stringify(testDir)}] } }, `;
  try {
    mkdirSync(path.join(dir, 'node_modules'));
    for (const name of ['jsdom', 'vitest']) symlinkSync(path.join(modules, name), path.join(dir, 'node_modules', name), 'dir');
    const all = {
      'vitest.config.mjs': `
import { splitNodeAndJsdomProjects } from ${JSON.stringify(splitterUrl)};
${inOrder ? "import sequencer from './sequencer.mjs';" : ''}
export default { ${fsAllow}test: { ${inOrder ? 'sequence: { sequencer }, ' : ''}projects: splitNodeAndJsdomProjects(${JSON.stringify(options)}) } };
`,
      ...(inOrder ? { 'sequencer.mjs': SEQUENCER } : {}),
      ...files,
    };
    for (const [file, text] of Object.entries(all)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function vitest(dir, args, cwd = dir) {
  // One worker: the files of a project share one process, one after the other.
  const env = { ...process.env, VITEST_MAX_WORKERS: '1' };
  const child = spawnSync(process.execPath, [path.join(dir, 'node_modules/vitest/vitest.mjs'), ...args, '--no-cache'], { cwd, env, encoding: 'utf8' });
  return { status: child.status, stdout: child.stdout, output: `${child.stdout}\n${child.stderr}` };
}

// Files run one after the other in the order of their names.
const SEQUENCER = `
import { BaseSequencer } from 'vitest/node';
export default class extends BaseSequencer {
  async sort(files) { return [...files].sort((a, b) => (a.moduleId < b.moduleId ? -1 : 1)); }
}
`;

function runSuite(fixture) {
  return withFixture(fixture, (dir) => {
    const reportPath = path.join(dir, 'report.json');
    const result = vitest(dir, ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${reportPath}`]);
    const { testResults } = JSON.parse(readFileSync(reportPath, 'utf8'));
    return { ...result, state: Object.fromEntries(testResults.map((entry) => [path.basename(entry.name), entry.status])) };
  });
}

const PASSING = `import { expect, it } from 'vitest';\nit('ok', () => expect(1).toBe(1));\n`;

test('every test file lands in exactly one project, chosen by its name', () => {
  const projectOf = {
    'test/plain.test.ts': 'jsdom',
    'test/view.spec.tsx': 'jsdom',
    'test/isolated.test.ts': 'jsdom',
    'test/a.isolated1.test.ts': 'jsdom',
    'test/a.isolated.other.test.ts': 'jsdom',
    'test/a.isolated.test.b.test.ts': 'jsdom',
    'test/logic.node.test.ts': 'node',
    'test/a.isolated.node.test.ts': 'node',
    'test/chunk.isolated.test.tsx': 'jsdom-isolated',
    'test/chunk.isolated.spec.ts': 'jsdom-isolated',
    'test/a.node.isolated.test.ts': 'jsdom-isolated',
    'test/a.test.b.isolated.test.ts': 'jsdom-isolated',
    'test/sub.js/nested.isolated.test.mjs': 'jsdom-isolated',
  };
  const files = Object.fromEntries(Object.keys(projectOf).map((file) => [file, PASSING]));
  const list = (options) => withFixture({ files, options }, (dir) => {
    const result = vitest(dir, ['list', '--filesOnly']);
    assert.equal(result.status, 0, result.output);
    return result.stdout.trim().split('\n').sort();
  });
  const lines = (project) => Object.keys(projectOf).map((file) => `[${project(file)}] ${file}`).sort();
  // Equal sorted lists: nothing dropped, nothing listed twice, nothing in the wrong project.
  assert.deepEqual(list({ jsdomVm: true }), lines((file) => projectOf[file]));
  assert.deepEqual(list({ jsdomVm: true, include: ['test/**/*.{test,spec}.{ts,tsx,mjs}'] }), lines((file) => projectOf[file]));
  // Without the switch the name `.isolated.` means nothing.
  assert.deepEqual(list({}), lines((file) => (projectOf[file] === 'node' ? 'node' : 'jsdom')));
});

test('without the switch the jsdom project gets no pool, VM setup file or alias', () => {
  const [, jsdom, ...rest] = splitNodeAndJsdomProjects({ jsdom: { setupFiles: ['./setup.ts'] } });
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(jsdom), ['extends', 'plugins', 'test']);
  assert.deepEqual(jsdom.test.setupFiles, [LATE_TIMERS_SETUP, './setup.ts']);
  assert.equal('pool' in jsdom.test, false);
});

// The package is `pkg/` in the fixture, so that a run can start next to it.
const PKG_CONFIG = { 'pkg/vitest.config.mjs': `export { default } from '../vitest.config.mjs';\n` };

for (const { project, directory, child, options } of [
  { project: 'jsdom', directory: '.hidden/x.isolated.test.ts', child: 'a.test.mjs' },
  { project: 'jsdom-isolated', directory: 'x.test.ts', child: 'a.isolated.test.mjs' },
  // Vitest takes an empty `dir` as the root.
  { project: 'jsdom', directory: 'x.node.test.ts', child: 'a.test.mjs', options: { jsdomVm: true, jsdom: { dir: '' } } },
]) {
  test(`${directory}/ stops a run of the ${project} test in it, started from another folder`, () => {
    const files = { ...PKG_CONFIG, 'sibling/a.txt': '', [`pkg/${directory}/${child}`]: PASSING };
    withFixture({ files, options }, (dir) => {
      // `--passWithNoTests`: without the check this run finds no test and passes.
      const args = ['run', '--root', '../pkg', '--project', project, '--passWithNoTests', `${directory}/${child}`];
      const result = vitest(dir, args, path.join(dir, 'sibling'));
      assert.notEqual(result.status, 0, result.output);
      assert.ok(result.output.includes(`${path.join(dir, 'pkg', directory)}\n`), result.output);
    });
  });
}

test('a linked directory named like a test file stops only a run through the splitter', () => {
  const files = { 'unsplit.config.mjs': 'export default {};\n', 'target/a.test.mjs': PASSING };
  withFixture({ files, options: {} }, (dir) => {
    symlinkSync(path.join(dir, 'target'), path.join(dir, 'x.node.spec.ctsx'), 'dir');
    const split = vitest(dir, ['list', '--filesOnly']);
    assert.notEqual(split.status, 0, split.output);
    assert.ok(split.output.includes(`${path.join(dir, 'x.node.spec.ctsx')}\n`), split.output);

    const unsplit = vitest(dir, ['list', '--filesOnly', '--config', 'unsplit.config.mjs']);
    assert.equal(unsplit.status, 0, unsplit.output);
    assert.ok(unsplit.stdout.split('\n').includes('x.node.spec.ctsx/a.test.mjs'), unsplit.output);

    // Tools that only read the config (Knip, ESLint, editors) do not start the check.
    const load = spawnSync(process.execPath, ['--input-type=module', '-e', `await import('./vitest.config.mjs')`], { cwd: dir, encoding: 'utf8' });
    assert.equal(load.status, 0, load.stderr);
  });
});

test('only a directory that Vitest searches counts, and one made later stops the next start', () => {
  const files = {
    ...PKG_CONFIG,
    'pkg/sub.js/a.test.mjs': PASSING,
    'pkg/sub.js/b.node.test.mjs': PASSING,
    'pkg/.git/x.test.ts/a.test.mjs': PASSING,
    'pkg/node_modules/x.test.ts/a.test.mjs': PASSING,
    'sibling/x.test.ts/a.test.mjs': PASSING,
  };
  withFixture({ files }, (dir) => {
    const pkg = path.join(dir, 'pkg');
    const list = () => vitest(dir, ['list', '--filesOnly'], pkg);
    const clean = list();
    assert.equal(clean.status, 0, clean.output);
    assert.deepEqual(clean.stdout.trim().split('\n').sort(), ['[jsdom] sub.js/a.test.mjs', '[node] sub.js/b.node.test.mjs']);

    mkdirSync(path.join(pkg, 'late.test.ts'));
    const next = list();
    assert.notEqual(next.status, 0, next.output);
    assert.ok(next.output.includes(`${path.join(pkg, 'late.test.ts')}\n`), next.output);
  });
});

// `value === undefined` is not a global: Vitest's jsdom environment defines some names without a value.
const INVENTORY = `
const SKIP = new Set(['globalThis', 'global', 'window', 'self', 'top', 'parent', 'frames', 'document', 'process']);
const LANGUAGE = new Set([...Object.getOwnPropertyNames(Object.prototype), ...Object.getOwnPropertyNames(Function.prototype), 'prepareStackTrace']);
export function inventory(root = globalThis) {
  const globals = [];
  const members = [];
  const names = new Set();
  // The window of a VM context inherits some globals (\`dispatchEvent\`).
  for (let o = root; o; o = Object.getPrototypeOf(o)) for (const name of Object.getOwnPropertyNames(o)) names.add(name);
  for (const name of names) {
    if (LANGUAGE.has(name)) continue;
    let value;
    try { value = root[name]; } catch { continue; }
    if (value === undefined) continue;
    globals.push(name);
    if (SKIP.has(name) || Object(value) !== value) continue;
    for (let o = value; o; o = Object.getPrototypeOf(o)) {
      for (const key of Object.getOwnPropertyNames(o)) {
        if (LANGUAGE.has(key)) continue;
        let kind = 'unreadable';
        try { kind = typeof value[key]; } catch {}
        members.push([name + '.' + key, kind]);
      }
    }
  }
  return { globals, members };
}
`;

/** Members that the isolated project has with a value and the VM project lacks, or has as another kind of value. */
function membersThatDiffer(today, vm) {
  const here = new Map(vm.members);
  const globals = new Set(vm.globals);
  return [...new Map(today.members)]
    .filter(([name, kind]) => globals.has(name.split('.')[0]) && kind !== 'undefined' && here.get(name) !== kind)
    .map(([name]) => name);
}

for (const owner of JSDOM_PACKAGES) {
  test(`no Node global is missing from the vmForks jsdom project without a reason (jsdom of ${owner})`, () => {
    const write = `
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { inventory } from './inventory.mjs';
it('writes', ({ task }) => writeFileSync(task.file.projectName + '.json', JSON.stringify(inventory())));
`;
    const files = {
      'inventory.mjs': INVENTORY,
      'vm.test.mjs': write,
      'today.isolated.test.mjs': write,
      'node.mjs': `import { inventory } from './inventory.mjs'; console.log(JSON.stringify(inventory()));`,
    };
    const { node, today, vm } = withFixture({ files, owner }, (dir) => {
      const result = vitest(dir, ['run']);
      assert.equal(result.status, 0, result.output);
      const read = (project) => JSON.parse(readFileSync(path.join(dir, `${project}.json`), 'utf8'));
      const plain = spawnSync(process.execPath, ['node.mjs'], { cwd: dir, encoding: 'utf8' });
      return { node: JSON.parse(plain.stdout), today: read('jsdom-isolated'), vm: read('jsdom') };
    });
    const has = new Set(vm.globals);

    // `today`: what a file in a process of its own sees, which is Node plus what Vitest and jsdom add.
    const missingGlobals = new Set([...node.globals, ...today.globals].filter((name) => !has.has(name)));
    assert.ok(node.globals.length > 100, 'the plain Node inventory is not empty');
    assert.deepEqual(
      [...missingGlobals].filter((name) => !(name in UNRESTORED_NODE_GLOBALS)),
      [],
      'code that checks for one of these silently takes its fallback: restore it in vm-project-setup.mjs, or list it with a reason in vm-missing-globals.mjs',
    );
    assert.deepEqual(
      membersThatDiffer(today, vm).filter((name) => !(name in UNRESTORED_MEMBERS)),
      [],
      'the isolated jsdom project has these members, with another kind of value or none here: restore them in vm-project-setup.mjs, or list them with a reason in vm-missing-globals.mjs',
    );
  });
}

test('a member that exists without a usable value counts as missing', async () => {
  const { inventory } = await import(`data:text/javascript,${encodeURIComponent(INVENTORY)}`);
  const project = (performance) => inventory({ performance });
  const today = project({ mark() {}, now() {}, slot: undefined });
  assert.deepEqual(membersThatDiffer(today, project({ mark() {}, now() {} })), []);
  assert.deepEqual(membersThatDiffer(today, project({ mark: undefined, now() {} })), ['performance.mark']);
  assert.deepEqual(membersThatDiffer(today, project({ mark: {}, now() {} })), ['performance.mark']);
  assert.deepEqual(membersThatDiffer(today, project({ now() {} })), ['performance.mark']);
});

/** A read of one of these globals on one line: `X`, `typeof X`, `globalThis.X`, `globalThis['X']` or `'X' in globalThis`. */
function readsOf(names) {
  const name = `(?:${names.join('|')})`;
  // Any other quoted name (`new DOMException('full', 'QuotaExceededError')`) is not a read of the global.
  return new RegExp(`(?<!['"\`\\w$])${name}(?!['"\`\\w$])|\\[\\s*(['"\`])${name}\\1\\s*\\]|(['"\`])${name}\\2\\s+in\\s`);
}

test('the scan for reads of a global finds every form it names', () => {
  const reads = readsOf(['ReadableStream', 'QuotaExceededError']);
  for (const line of [
    'new ReadableStream()', "if (typeof ReadableStream === 'undefined') return;", 'globalThis.ReadableStream', 'window?.ReadableStream',
    "globalThis['ReadableStream']", 'globalThis[ "ReadableStream" ]', "globalThis?.['ReadableStream']", 'globalThis[`ReadableStream`]',
    "if ('ReadableStream' in globalThis) {", 'return "ReadableStream" in window;',
  ]) assert.match(line, reads);
  for (const line of ["new DOMException('full', 'QuotaExceededError')", "error.name === 'QuotaExceededError'", 'MyReadableStream', 'ReadableStreams']) {
    assert.doesNotMatch(line, reads);
  }
});

/** The folders `<package>/src` whose code runs in a `vmForks` project: a package that sets the switch, and the workspace packages it loads. */
const RUNS_IN_VM = ['packages/sdk/*', 'packages/feature/*'];

/**
 * The folders of the packages `roots` and of the workspace packages they load. A development dependency counts for a root
 * only, and never a package of `tooling/`. `read(file)` gives the text of a file, or undefined when there is none.
 */
function withDependencies(roots, dirs, read) {
  const packages = new Map();
  for (const dir of dirs) {
    const text = read(`${dir}/package.json`);
    if (text) packages.set(JSON.parse(text).name, { dir, ...JSON.parse(text) });
  }
  const dependencies = (from, ...kinds) =>
    kinds.flatMap((kind) => Object.keys(from[kind] ?? {})).flatMap((name) => packages.get(name) ?? []).filter(({ dir }) => !dir.startsWith('tooling/'));
  const using = [...packages.values()].filter(({ dir }) => roots.includes(dir));
  const all = new Set(using);
  for (const one of using) for (const next of dependencies(one, 'devDependencies')) all.add(next);
  // A Set also visits what is added while it is read.
  for (const one of all) for (const next of dependencies(one, 'dependencies', 'peerDependencies')) all.add(next);
  return [...all].map(({ dir }) => dir).sort();
}

test('every package whose code runs in the VM project is in the scan for reads', () => {
  const list = /^packages:\n((?:[ \t]+[^\n]*\n|\n)*)/m.exec(readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8'))[1];
  const dirs = globSync([...list.matchAll(/^\s+- ['"]?([^'"\s]+)/gm)].map((match) => match[1]), { cwd: repoRoot });
  const running = withDependencies(VM_PACKAGES, dirs, (file) => (existsSync(path.join(repoRoot, file)) ? readFileSync(path.join(repoRoot, file), 'utf8') : undefined));
  for (const dir of [...VM_PACKAGES, 'packages/feature/shared', 'packages/sdk/contracts']) assert.ok(running.includes(dir), dir);
  const scanned = new Set(globSync(RUNS_IN_VM, { cwd: repoRoot }));
  assert.deepEqual(running.filter((dir) => !scanned.has(dir)), [], 'add the folder to RUNS_IN_VM');
});

test('the packages of the VM project come with their dependencies', () => {
  const files = {
    'packages/a/package.json': { name: 'a', peerDependencies: { b: 'workspace:*', react: '1' }, devDependencies: { e: 'workspace:*' } },
    'packages/b/package.json': { name: 'b', dependencies: { a: 'workspace:*' } },
    'packages/c/package.json': { name: 'c', dependencies: { a: 'workspace:*' }, devDependencies: { d: 'workspace:*', lint: 'workspace:*' } },
    'packages/d/package.json': { name: 'd' },
    'packages/e/package.json': { name: 'e' },
    'tooling/lint/package.json': { name: 'lint' },
  };
  const dirs = ['packages/a', 'packages/b', 'packages/c', 'packages/d', 'packages/e', 'packages/empty', 'tooling/lint'];
  const read = (file) => (file in files ? JSON.stringify(files[file]) : undefined);
  assert.deepEqual(withDependencies(['packages/c'], dirs, read), ['packages/a', 'packages/b', 'packages/c', 'packages/d']);
  assert.deepEqual(withDependencies([], dirs, read), []);
});

test('Vitest stops at startup when a package outside VM_PACKAGES sets the switch, also in a config of another name', () => {
  const run = (options) =>
    withFixture({ files: { 'a.test.mjs': PASSING }, options, parent: realpathSync(tmpdir()) }, (dir) => {
      renameSync(path.join(dir, 'vitest.config.mjs'), path.join(dir, 'other.config.mjs'));
      return vitest(dir, ['run', '--config', 'other.config.mjs']);
    });
  const enabled = run({ jsdomVm: true });
  assert.notEqual(enabled.status, 0, enabled.output);
  assert.match(enabled.output, /sets jsdomVm and is not in VM_PACKAGES/);
  const disabled = run({ jsdomVm: false });
  assert.equal(disabled.status, 0, disabled.output);
});

test('no product source reads a global that is listed as not restored', () => {
  const reads = readsOf(Object.keys(UNRESTORED_NODE_GLOBALS));
  const hits = [];
  for (const pattern of RUNS_IN_VM) {
    let scanned = 0;
    for (const src of globSync(`${pattern}/src`, { cwd: repoRoot })) {
      for (const file of readdirSync(path.join(repoRoot, src), { recursive: true })) {
        if (!/\.tsx?$/.test(file) || /(^|\/)__tests__\/|\.test\./.test(file)) continue;
        scanned++;
        readFileSync(path.join(repoRoot, src, file), 'utf8').split('\n').forEach((line, i) => {
          if (reads.test(line)) hits.push(`${src}/${file}:${i + 1}`);
        });
      }
    }
    assert.ok(scanned > 10, `scanned only ${scanned} files of ${pattern}`);
  }
  assert.deepEqual(hits, [], 'restore the global in vm-project-setup.mjs and remove it from vm-missing-globals.mjs');
});

test('restored globals work across the VM boundary, and marks do not reach the next file', () => {
  const file = (name) => `
import { expect, it } from 'vitest';
it('starts from an empty timeline and hashes', async () => {
  expect(performance.getEntriesByType('mark')).toHaveLength(0);
  performance.mark(${JSON.stringify(name)});
  expect(performance.getEntriesByName(${JSON.stringify(name)})).toHaveLength(1);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(''));
  expect(new Uint8Array(digest)[0]).toBe(0xe3);
});
`;
  const result = runSuite({ files: { 'a.test.mjs': file('a'), 'b.test.mjs': file('b') } });
  assert.deepEqual(result.state, { 'a.test.mjs': 'passed', 'b.test.mjs': 'passed' }, result.output);
});

test('performance has one clock and starts empty in each file, as in the isolated project', () => {
  const file = (name) => `
import { expect, it, vi } from 'vitest';
const between = (value, low, high) => { expect(value).toBeGreaterThanOrEqual(low); expect(value).toBeLessThanOrEqual(high); };
it('starts without entries and with room for them', async () => {
  expect(performance.getEntries().filter((entry) => entry.entryType !== 'node')).toHaveLength(0);
  const resource = (id) => performance.markResourceTiming(
    { startTime: 1, endTime: 2, finalServiceWorkerStartTime: 0, redirectStartTime: 0, redirectEndTime: 0, postRedirectStartTime: 1, finalConnectionTimingInfo: null, finalNetworkRequestStartTime: 0, finalNetworkResponseStartTime: 0, encodedBodySize: 0, decodedBodySize: 0 },
    'http://localhost/' + id, 'fetch', globalThis, '', {}, 200, '');
  resource(1);
  resource(2);
  expect(performance.getEntriesByType('resource')).toHaveLength(2);
  performance.mark(${JSON.stringify(name)});
  performance.measure(${JSON.stringify(name)});
  performance.setResourceTimingBufferSize(1);
});
it('marks and measures on the clock of now and timeOrigin', async () => {
  const before = performance.now();
  const mark = performance.mark('from', { detail: 7 });
  const after = performance.now();
  between(mark.startTime, before, after);
  expect(mark.detail).toBe(7);
  between(performance.timeOrigin + after, Date.now() - 1000, Date.now() + 1000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  performance.mark('to');
  const [to] = performance.getEntriesByName('to');
  const measured = performance.measure('both', 'from', 'to');
  expect(measured.startTime).toBe(mark.startTime);
  expect(measured.duration).toBeCloseTo(to.startTime - mark.startTime, 6);
  const low = performance.now();
  const open = [performance.measure('open', 'from'), performance.measure('open', { start: 'from' }), performance.measure('open')];
  const high = performance.now();
  for (const entry of open) between(entry.startTime + entry.duration, low, high);
  expect(open.map((entry) => entry.startTime)).toEqual([mark.startTime, mark.startTime, 0]);
  const fixed = performance.measure('fixed', { start: 5, duration: 3, detail: 'd' });
  expect([fixed.startTime, fixed.duration, fixed.detail]).toEqual([5, 3, 'd']);
  expect(performance.mark('given', { startTime: 5 }).startTime).toBe(5);
});
it('lets fake timers replace now', () => {
  vi.useFakeTimers();
  const start = performance.now();
  vi.advanceTimersByTime(5000);
  expect(performance.now() - start).toBe(5000);
  vi.useRealTimers();
  const real = performance.now();
  between(performance.mark('real').startTime, real, performance.now());
});
`;
  const vmOnly = `
import { expect, it, vi } from 'vitest';
it('gives animation frames the same clock', async () => {
  const before = performance.now();
  const frame = await new Promise(requestAnimationFrame);
  expect(frame).toBeGreaterThanOrEqual(before - 1);
  expect(frame).toBeLessThanOrEqual(performance.now() + 1);
});
it('marks at the time of a replaced now', () => {
  vi.spyOn(performance, 'now').mockReturnValue(1234);
  expect(performance.mark('spied').startTime).toBe(1234);
});
`;
  const names = ['a.test.mjs', 'b.test.mjs', 'c.isolated.test.mjs'];
  const result = runSuite({ files: { ...Object.fromEntries(names.map((name) => [name, file(name)])), 'd.test.mjs': vmOnly } });
  assert.deepEqual(result.state, Object.fromEntries([...names, 'd.test.mjs'].map((name) => [name, 'passed'])), result.output);
});

test('structuredClone gives plain data of the realm of the test, as in the isolated project', () => {
  const file = `
import { expect, it } from 'vitest';
it('clones', () => {
  const source = { list: [{ deep: 1 }], map: new Map([[{ key: 1 }, [2]]]), set: new Set([{ a: 1 }]), date: new Date(5), re: /x/g, error: new TypeError('t', { cause: { c: 1 } }) };
  source.self = source;
  const clone = structuredClone(source);
  const [[mapKey, mapValue]] = clone.map;
  const plain = [clone, clone.list[0], mapKey, [...clone.set][0], clone.error.cause];
  for (const value of plain) expect(Object.getPrototypeOf(value) === Object.prototype).toBe(true);
  for (const [value, Type] of [[clone.list, Array], [mapValue, Array], [clone.map, Map], [clone.set, Set], [clone.date, Date], [clone.re, RegExp], [clone.error, TypeError]]) expect(value instanceof Type).toBe(true);
  expect(clone).not.toBe(source);
  expect(clone.self).toBe(clone);
  expect(clone.date.getTime()).toBe(5);
  expect(clone.list).toEqual([{ deep: 1 }]);
  const view = structuredClone(new DataView(new Uint8Array([1, 2]).buffer));
  expect(view instanceof DataView).toBe(true);
  expect(view.getUint8(1)).toBe(2);
  // Not adopted, because these are Node's in the isolated project too.
  expect(structuredClone(new Uint8Array(1)) instanceof Uint8Array).toBe(false);
  expect(structuredClone(new ArrayBuffer(1)) instanceof ArrayBuffer).toBe(false);
  expect(() => structuredClone(() => {})).toThrow(/could not be cloned/);
});
`;
  const result = runSuite({ files: { 'vm.test.mjs': file, 'today.isolated.test.mjs': file } });
  assert.deepEqual(result.state, { 'vm.test.mjs': 'passed', 'today.isolated.test.mjs': 'passed' }, result.output);
});

test('the guard fails exactly the file that leaves the shared process changed, and names what changed', () => {
  const leak = (body) => `import { it } from 'vitest';\nit('passes on its own', () => { ${body} });\n`;
  const result = runSuite({
    files: {
      'env.test.mjs': leak(`process.env.VM_SELFTEST_LEAK = 'secret-value';`),
      'env-delete.test.mjs': leak('delete process.env.HOME;'),
      'key.test.mjs': leak('process.vmSelftestKey = 1;'),
      'listener.test.mjs': leak(`process.on('SIGUSR2', () => {});`),
      'value.test.mjs': leak(`process.title = 'vm-selftest';`),
      'hidden.test.mjs': leak(`Object.defineProperty(process, 'vmSelftestHidden', { configurable: true, value: 1 });`),
      'same-count.test.mjs': leak(`const [own] = process.rawListeners('unhandledRejection'); process.off('unhandledRejection', own); process.on('unhandledRejection', () => {});`),
      'crypto.test.mjs': leak('crypto.randomUUID = () => 0;'),
      'subtle.test.mjs': leak('crypto.subtle.vmSelftestKey = 1;'),
      'exit-code.test.mjs': leak('process.exitCode = 0;'),
      'timer.test.mjs': `import { setInterval } from 'node:timers';\n${leak('setInterval(() => {}, 1e6);')}`,
      'clean.test.mjs': `
import { clearTimeout, setTimeout } from 'node:timers';
import { afterAll, it, vi } from 'vitest';
afterAll(() => vi.unstubAllEnvs());
it('changes and restores', () => {
  vi.stubEnv('VM_SELFTEST_TMP', '1');
  // Vitest itself undoes these two after each file.
  vi.useFakeTimers();
  vi.spyOn(crypto, 'randomUUID');
  clearTimeout(setTimeout(() => {}, 1e6));
  const listener = () => {};
  process.on('SIGUSR1', listener);
  process.off('SIGUSR1', listener);
});
`,
      'env.isolated.test.mjs': leak(`process.env.VM_SELFTEST_ISOLATED = '1';`),
    },
  });
  assert.notEqual(result.status, 0, result.output);
  assert.deepEqual(result.state, {
    'env.test.mjs': 'failed',
    'env-delete.test.mjs': 'failed',
    'key.test.mjs': 'failed',
    'listener.test.mjs': 'failed',
    'value.test.mjs': 'failed',
    'hidden.test.mjs': 'failed',
    'same-count.test.mjs': 'failed',
    'crypto.test.mjs': 'failed',
    'subtle.test.mjs': 'failed',
    'exit-code.test.mjs': 'failed',
    'timer.test.mjs': 'failed',
    'clean.test.mjs': 'passed',
    'env.isolated.test.mjs': 'passed',
  }, result.output);
  for (const name of ['process\\.env\\.VM_SELFTEST_LEAK', 'process\\.env\\.HOME', 'process\\.vmSelftestKey', 'process listeners for "SIGUSR2"',
    'process\\.title', 'process\\.vmSelftestHidden', 'process listeners for "unhandledRejection"', 'crypto\\.randomUUID', 'crypto\\.subtle\\.vmSelftestKey',
    'process\\.exitCode', 'a pending timer of node:timers']) {
    assert.match(result.output, new RegExp(`changed: ${name}\\.`));
  }
  // The file that did it put nothing of it in the way of the next file.
  assert.doesNotMatch(result.output, /It was put back before this file/);
  assert.doesNotMatch(result.output, /changed:[^\n]*secret-value/, 'a value may be a secret: only names are reported');
});

test('what a file leaves without running a hook is reported and put back before the next file', () => {
  const leaks = `
import { setTimeout } from 'node:timers';
process.env.VM_SELFTEST_RUNS = 'secret-value';
process.env.PATH = 'secret-value';
delete process.env.HOME;
process.title = 'vm-selftest';
crypto.vmSelftestKey = 1;
process.on('unhandledRejection', () => {});
process.on('SIGUSR2', () => {});
setTimeout(() => { process.env.VM_SELFTEST_LATE = '1'; }, 300);
`;
  // Passes only in the clean process, and fails when the product it tests is broken.
  const reader = (product) => `
import { expect, it } from 'vitest';
it('runs in a clean process', async () => {
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(process.env.VM_SELFTEST_RUNS).toBe(undefined);
  expect(process.env.VM_SELFTEST_LATE).toBe(undefined);
  expect(process.env.HOME && process.env.PATH !== 'secret-value').toBeTruthy();
  expect(process.title).not.toBe('vm-selftest');
  expect(crypto.vmSelftestKey).toBe(undefined);
  expect(process.listenerCount('SIGUSR2')).toBe(0);
  expect(process.listenerCount('unhandledRejection')).toBe(1);
});
it('checks the product, unless the environment says zero runs', () => {
  for (let run = 0; run < (process.env.VM_SELFTEST_RUNS === undefined ? 1 : 0); run++) expect(${JSON.stringify(product)}).toBe('works');
});
`;
  const result = runSuite({
    inOrder: true,
    files: {
      'a-skipped.test.mjs': `import { it } from 'vitest';\n${leaks}\nit.skip('never', () => {});\n`,
      'b-reader.test.mjs': reader('works'),
      'c-collect.test.mjs': `${leaks}\nthrow new Error('fails while it is collected');\n`,
      'd-broken.test.mjs': reader('broken'),
      'e-reader.test.mjs': reader('works'),
      // Vitest sets `process.env.SSR` by the environment of each file: that is no leak.
      'f-node.test.mjs': `// @vitest-environment node\n${PASSING}`,
      'g-reader.test.mjs': reader('works'),
    },
  });
  assert.notEqual(result.status, 0, result.output);
  assert.deepEqual(result.state, {
    'a-skipped.test.mjs': 'passed',
    'b-reader.test.mjs': 'passed',
    'c-collect.test.mjs': 'failed',
    'd-broken.test.mjs': 'failed',
    'e-reader.test.mjs': 'passed',
    'f-node.test.mjs': 'passed',
    'g-reader.test.mjs': 'passed',
  }, result.output);
  assert.match(result.output, /expected 'broken' to be 'works'/);
  const reports = [...result.output.matchAll(/(\S+) left the Node process it shares with other files changed: (.*?)\. It was put back before this file/g)];
  assert.deepEqual([...new Set(reports.map(([, file]) => file))].sort(), ['a-skipped.test.mjs', 'c-collect.test.mjs'], result.output);
  for (const [, , changed] of reports) {
    assert.deepEqual(changed.split(', ').sort(), [
      'a pending timer of node:timers', 'crypto.vmSelftestKey', 'process listeners for "SIGUSR2"', 'process listeners for "unhandledRejection"',
      'process.env.HOME', 'process.env.PATH', 'process.env.VM_SELFTEST_RUNS', 'process.title',
    ]);
  }
  assert.doesNotMatch(result.output, /changed:[^\n]*secret-value/, 'a value may be a secret: only names are reported');
});
