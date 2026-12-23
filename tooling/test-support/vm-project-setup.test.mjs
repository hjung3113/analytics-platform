// Self-test of the `jsdomVm` switch of `splitNodeAndJsdomProjects` and its setup file `vm-project-setup.mjs` (#4451).
// Every case runs real Vitest suites through the splitter:
// 1. every test file lands in exactly one of the three projects, and nothing changes without the switch;
// 2. the globals of the `vmForks` project are compared with plain Node and with the isolated jsdom project;
// 3. the process guard fails exactly the file that leaves the shared process changed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { splitNodeAndJsdomProjects } from './vitest-projects.mjs';
import { UNRESTORED_MEMBERS, UNRESTORED_NODE_GLOBALS } from './vm-missing-globals.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..');
const splitterUrl = pathToFileURL(path.join(testDir, 'vitest-projects.mjs')).href;
// The two jsdom versions in the workspace.
const JSDOM_PACKAGES = ['packages/sdk/components', 'packages/feature/screens'];

/** Runs `body(dir)` in a throwaway package that has these files, the splitter's config and one workspace package's jsdom. */
function withFixture({ files, options = { jsdomVm: true }, owner = JSDOM_PACKAGES[0] }, body) {
  const dir = mkdtempSync(path.join(testDir, '.vm-selftest-'));
  const modules = path.join(repoRoot, owner, 'node_modules');
  try {
    mkdirSync(path.join(dir, 'node_modules'));
    for (const name of ['jsdom', 'vitest']) symlinkSync(path.join(modules, name), path.join(dir, 'node_modules', name), 'dir');
    const all = {
      'vitest.config.mjs': `
import { splitNodeAndJsdomProjects } from ${JSON.stringify(splitterUrl)};
export default { test: { projects: splitNodeAndJsdomProjects(${JSON.stringify(options)}) } };
`,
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

function vitest(dir, args) {
  // One worker: the files of a project share one process, one after the other.
  const env = { ...process.env, VITEST_MAX_WORKERS: '1' };
  const child = spawnSync(process.execPath, [path.join(dir, 'node_modules/vitest/vitest.mjs'), ...args, '--no-cache'], { cwd: dir, env, encoding: 'utf8' });
  return { status: child.status, stdout: child.stdout, output: `${child.stdout}\n${child.stderr}` };
}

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

test('without the switch the jsdom project gets no pool, setup file or alias', () => {
  const [, jsdom, ...rest] = splitNodeAndJsdomProjects({ jsdom: { setupFiles: ['./setup.ts'] } });
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(jsdom), ['extends', 'test']);
  assert.deepEqual(jsdom.test.setupFiles, ['./setup.ts']);
  assert.equal('pool' in jsdom.test, false);
});

// `value === undefined` is not a global: Vitest's jsdom environment defines some names without a value.
const INVENTORY = `
const SKIP = new Set(['globalThis', 'global', 'window', 'self', 'top', 'parent', 'frames', 'document', 'process']);
const LANGUAGE = new Set([...Object.getOwnPropertyNames(Object.prototype), ...Object.getOwnPropertyNames(Function.prototype), 'prepareStackTrace']);
export function inventory() {
  const globals = [];
  const members = [];
  const names = new Set();
  // The window of a VM context inherits some globals (\`dispatchEvent\`).
  for (let o = globalThis; o; o = Object.getPrototypeOf(o)) for (const name of Object.getOwnPropertyNames(o)) names.add(name);
  for (const name of names) {
    if (LANGUAGE.has(name)) continue;
    let value;
    try { value = globalThis[name]; } catch { continue; }
    if (value === undefined) continue;
    globals.push(name);
    if (SKIP.has(name) || Object(value) !== value) continue;
    for (let o = value; o; o = Object.getPrototypeOf(o)) {
      for (const key of Object.getOwnPropertyNames(o)) if (!LANGUAGE.has(key)) members.push(name + '.' + key);
    }
  }
  return { globals, members };
}
`;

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
    const has = { globals: new Set(vm.globals), members: new Set(vm.members) };

    // `today`: what a file in a process of its own sees, which is Node plus what Vitest and jsdom add.
    const missingGlobals = new Set([...node.globals, ...today.globals].filter((name) => !has.globals.has(name)));
    assert.ok(node.globals.length > 100, 'the plain Node inventory is not empty');
    assert.deepEqual(
      [...missingGlobals].filter((name) => !(name in UNRESTORED_NODE_GLOBALS)),
      [],
      'code that checks for one of these silently takes its fallback: restore it in vm-project-setup.mjs, or list it with a reason in vm-missing-globals.mjs',
    );
    const missingMembers = today.members.filter((name) => !has.members.has(name) && !missingGlobals.has(name.split('.')[0]));
    assert.deepEqual(
      [...new Set(missingMembers)].filter((name) => !(name in UNRESTORED_MEMBERS)),
      [],
      'the isolated jsdom project has these members: restore them in vm-project-setup.mjs, or list them with a reason in vm-missing-globals.mjs',
    );
  });
}

test('no SDK source reads a global that is listed as not restored', () => {
  // A quoted name (`new DOMException('full', 'QuotaExceededError')`) is not a read of the global.
  const reads = new RegExp(`(?<!['"\`\\w$])(${Object.keys(UNRESTORED_NODE_GLOBALS).join('|')})(?!['"\`\\w$])`);
  const hits = [];
  let scanned = 0;
  for (const pkg of ['components', 'contracts', 'kernel', 'shell', 'ui']) {
    const src = path.join(repoRoot, 'packages/sdk', pkg, 'src');
    for (const file of readdirSync(src, { recursive: true })) {
      if (!/\.tsx?$/.test(file) || /(^|\/)__tests__\/|\.test\./.test(file)) continue;
      scanned++;
      readFileSync(path.join(src, file), 'utf8').split('\n').forEach((line, i) => {
        if (reads.test(line)) hits.push(`packages/sdk/${pkg}/src/${file}:${i + 1}`);
      });
    }
  }
  assert.ok(scanned > 100, `scanned only ${scanned} files`);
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
      'clean.test.mjs': `
import { afterAll, it, vi } from 'vitest';
afterAll(() => vi.unstubAllEnvs());
it('changes and restores', () => {
  vi.stubEnv('VM_SELFTEST_TMP', '1');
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
    'clean.test.mjs': 'passed',
    'env.isolated.test.mjs': 'passed',
  }, result.output);
  for (const name of ['process\\.env\\.VM_SELFTEST_LEAK', 'process\\.env\\.HOME', 'process\\.vmSelftestKey', 'process listeners for "SIGUSR2"']) {
    assert.match(result.output, new RegExp(`changed: ${name}\\.`));
  }
  assert.doesNotMatch(result.output, /changed:[^\n]*secret-value/, 'a value may be a secret: only names are reported');
});
