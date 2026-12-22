import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, scan } from './test-proof.mjs';
import { testScript } from './test-proof-sources.mjs';

const cli = fileURLToPath(new URL('./test-proof.mjs', import.meta.url));
const repo = resolve(dirname(cli), '../..');
const file = 'case.test.js';
const name = 'suite > boundary';
const selection = { file, name, expect: 'expected +0 to be 1' };
const assertion = 'AssertionError: expected +0 to be 1\n    at case.test.js:1:1';
const fakeVitestConfig = `
  export const parseCLI = () => ({ filter: [], options: { '--': [] } });
  function init(options) {
    const configFile = existsSync('vitest.config.js') && resolve('vitest.config.js');
    options.reporters[1].onInit({ vite: { config: { configFile } } });
  }
`;

function report(status, message = '', failures = []) {
  const assertionResults = status ? [{ fullName: name, status, failureMessages: failures }] : [];
  return { testResults: [{ name: file, message, assertionResults }] };
}

test('red distinguishes a regression from passes, unrelated failures, load errors and skipped or missing tests', () => {
  const cases = [
    [report('failed', '', [assertion]), 'red'],
    [report('passed'), 'passed'],
    [report('failed', '', ['AssertionError: other assertion']), 'wrong-message'],
    [report(null, 'expected +0 to be 1'), 'suite-error'],
    [report('failed', '', ['SyntaxError: expected +0 to be 1']), 'suite-error'],
    [report('failed', 'setup crashed', [assertion]), 'suite-error'],
    [report('skipped'), 'skipped'],
    [report(null), 'missing'],
    [{ testResults: [] }, 'missing'],
  ];
  for (const [input, expected] of cases) assert.equal(judge(input, selection, 'red').status, expected);
});

test('only an assertion kills a fault and empty results never prove it', () => {
  assert.equal(judge(report('failed', '', [assertion]), selection, 'fault').status, 'killed');
  assert.equal(judge(report('passed'), selection, 'fault').status, 'passed');
  assert.equal(judge(report(null, 'SyntaxError: Unexpected token'), selection, 'fault').status, 'suite-error');
  assert.equal(judge(report('failed', '', ['TypeError: x is not a function']), selection, 'fault').status, 'runtime-error');
  assert.equal(judge({ testResults: [] }, selection, 'fault').status, 'missing');
  assert.equal(judge({ testResults: [] }, selection, 'green').status, 'missing');
});

test('screen assertions count: Testing Library queries and colored jest-dom matchers', () => {
  const query = 'TestingLibraryElementError: Unable to find an element with the text: 저장\n    at case.test.js:1:1';
  const matcher = 'Error: \u001b[2mexpect(\u001b[22m\u001b[31melement\u001b[39m\u001b[2m).toBeVisible()\u001b[22m\n    at case.test.js:1:1';
  for (const message of [query, matcher]) assert.equal(judge(report('failed', '', [message]), selection, 'fault').status, 'killed');
  assert.equal(judge(report('failed', '', [matcher]), { ...selection, expect: 'expect(element).toBeVisible()' }, 'red').status, 'red');
  assert.equal(judge(report('failed', '', ['Error: expected by the product']), selection, 'fault').status, 'runtime-error');
});

test('red requires assertion failures throughout and a matching assertion message', () => {
  for (const failures of [
    ['TypeError: expected +0 to be 1'],
    [assertion, 'TypeError: cleanup failed'],
  ]) assert.equal(judge(report('failed', '', failures), selection, 'red').status, 'runtime-error');
});

test('jest-dom requires a matcher expression', () => {
  const ordinaryError = 'Error: expect(options) requires an id';
  assert.equal(judge(report('failed', '', [ordinaryError]), selection, 'fault').status, 'runtime-error');
  const matcher = 'Error: expect(element).not.toHaveAttribute("aria-description")';
  assert.equal(judge(report('failed', '', [matcher]), selection, 'fault').status, 'killed');
});

test('the advertised command disables pnpm dependency verification', () => {
  const invocation = 'pnpm --config.verify-deps-before-run=false test:proof';
  const usage = spawnSync(process.execPath, [cli, '--json'], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  for (const text of [usage.stdout, ...['tooling/AGENTS.md', '.github/pull_request_template.md']
    .map((path) => readFileSync(join(repo, path), 'utf8'))]) {
    assert.ok(text.includes(invocation), text.slice(0, 120));
  }
});

test('full names identify one test and errors include the available names', () => {
  const input = report('passed');
  input.testResults[0].assertionResults.push({ fullName: 'suite second', status: 'passed' });
  assert.deepEqual(judge(input, { ...selection, name: 'boundary' }, 'green').candidates, [name, 'suite second']);
  input.testResults[0].assertionResults.push({ fullName: name, status: 'skipped' });
  assert.equal(judge(input, selection, 'green').status, 'ambiguous');
});

test('finds hoisted, dynamic and partial mocks, lists spies and follows support imports', () => {
  const source = `
    import { helper } from './test-support.js';
    export { other } from './__fixtures__/other.js';
    // vi.mock('./comment.js');
    const sample = "vi.mock('./string.js')";
    vi.mock(import('@ap/fixture'), async importOriginal => ({ ...await importOriginal() }));
    vi.doMock ('./local.js', () => ({}));
    vi.spyOn(document, 'activeElement');
  `;
  assert.deepEqual(scan(source), {
    imports: ['./test-support.js', './__fixtures__/other.js'],
    mocks: ['@ap/fixture', './local.js'],
    spies: ['document, \'activeElement\''],
  });
});

function fixture(t, extraSnapshot = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'test-proof-fixture-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, 'caller');
  mkdirSync(root);
  const put = (path, text) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8' }).trim();
  git(['init', '-q']);
  const snapshot = {
    'package.json': '{"type":"module","workspaces":["modules/*"]}',
    'pnpm-lock.yaml': 'fixture',
    'modules/fixture/package.json': '{"name":"@ap/fixture","type":"module","exports":"./value.js"}',
    'modules/fixture/value.js': 'export const value = 0;\n',
    ...extraSnapshot,
  };
  for (const [path, text] of Object.entries(snapshot)) {
    const oid = git(['hash-object', '-w', '--stdin'], text);
    git(['update-index', '--add', '--cacheinfo', `100644,${oid},${path}`]);
    put(path, text);
  }
  const tree = git(['write-tree']);
  const before = git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree], 'before');
  git(['update-ref', 'HEAD', before]);
  put('.gitignore', 'node_modules/\n');
  put('modules/fixture/value.js', 'export const value = 1;\n');
  put('test-support.js', 'export const expected = 1;\n');
  put(file, `
    import { describe, expect, it } from 'vitest';
    import { value } from '@ap/fixture';
    import { expected } from './test-support.js';
    describe('suite', () => {
      it('boundary', () => expect(value).toBe(expected));
      it('unselected', () => { throw Error('this test must be filtered'); });
    });
  `);
  put('wrong-case.test.js', 'throw Error("this file must be filtered");');
  mkdirSync(join(root, 'node_modules/@ap'), { recursive: true });
  symlinkSync('../../modules/fixture', join(root, 'node_modules/@ap/fixture'));
  const mutation = { file: 'modules/fixture/value.js', find: 'value = 1', replace: 'value = 0', breaks: '경계값' };
  const spec = { before, tests: [selection], faults: [mutation] };
  const temporary = join(scratch, 'runs');
  mkdirSync(temporary);
  function run(options = spec, flags = [], signal, env = {}) {
    put('proof.json', JSON.stringify(options));
    const contents = () => readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && !entry.parentPath.startsWith(join(root, 'node_modules/.pnpm')))
      .map((entry) => {
        const target = join(entry.parentPath, entry.name);
        return [target, entry.isSymbolicLink() ? readlinkSync(target) : readFileSync(target).toString('base64')];
      }).sort();
    const original = contents();
    return new Promise((accept, reject) => {
      const child = spawn(process.execPath, [cli, 'proof.json', '--json', ...flags], {
        cwd: root, env: { ...process.env, ...env, TMPDIR: temporary },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      let runnerReady = false;
      const stop = signal ? setInterval(() => {
        runnerReady ||= readdirSync(temporary).some((dir) => existsSync(join(temporary, dir, 'runner-ready')));
        if (runnerReady) child.kill(signal);
      }, 30) : null;
      const deadline = signal ? setTimeout(() => child.kill(signal), 5000) : null;
      child.on('error', reject);
      child.on('close', (status) => {
        clearInterval(stop);
        clearTimeout(deadline);
        try {
          assert.deepEqual(contents(), original, 'caller bytes including the git index and untracked files');
          if (signal) assert.equal(runnerReady, true, 'signal must interrupt a running test');
          if (signal || !flags.includes('--keep')) assert.deepEqual(readdirSync(temporary), []);
          accept({ status, stdout, stderr, output: stdout && JSON.parse(stdout) });
        } catch (error) { reject(error); }
      });
    });
  }
  return { root, put, run, spec, mutation, temporary };
}

function seedVitest(root) {
  const installed = join(repo, 'packages/sdk/components/node_modules/vitest');
  const store = join(repo, 'node_modules/.pnpm');
  const target = relative(store, realpathSync(installed));
  const visited = new Set();
  function copyPackage(path) {
    const [slot] = relative(store, path).split('/');
    if (visited.has(slot)) return;
    assert.ok(slot && slot !== '..');
    visited.add(slot);
    const directory = join(store, slot, 'node_modules');
    const destination = join(root, 'node_modules/.pnpm', slot, 'node_modules');
    cpSync(directory, destination, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = join(entry.parentPath, entry.name);
      if (existsSync(link)) copyPackage(realpathSync(link));
    }
  }
  copyPackage(join(store, target));
  symlinkSync(`.pnpm/${target}`, join(root, 'node_modules/vitest'));
}

test('real Vitest proves the regression against the temporary @ap source and imported support', async (t) => {
  const { root, run } = fixture(t);
  seedVitest(root);
  const result = await run();
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.match(result.output.proof, /변이 증명:.*suite > boundary/);
});

test('faults that survive or break syntax fail, a changed mock fails, and SIGTERM cleans up', async (t) => {
  const { put, run, spec, mutation, temporary } = fixture(t);
  // Processes that a forced order leaves running write their PIDs here, outside the folder under test.
  const owned = join(temporary, '../owned.json');
  put('node_modules/vitest/package.json', '{"type":"module","exports":{"./node":"./node.js"}}');
  put('node_modules/vitest/node.js', `
    import { spawn } from 'node:child_process';
    import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
    import { dirname, resolve } from 'node:path';
    ${fakeVitestConfig}
    export async function startVitest(_, __, options) {
      const body = readFileSync('modules/fixture/value.js', 'utf8');
      if (body.includes('no result')) return;
      init(options);
      if (existsSync('wait')) {
        const note = readFileSync('wait', 'utf8');
        const pids = note === 'runner' ? [process.pid, process.ppid] : [];
        if (note === 'helper') {
          const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
          pids.push(helper.pid);
        }
        if (pids.length) {
          writeFileSync(${JSON.stringify(owned)} + '.new', JSON.stringify(pids));
          renameSync(${JSON.stringify(owned)} + '.new', ${JSON.stringify(owned)});
        }
        writeFileSync(resolve(dirname(process.cwd()), 'runner-ready'), '');
        await new Promise(resolve => setTimeout(resolve, 30_000));
      }
      const status = body.includes('value = 0') ? 'failed' : 'passed';
      const message = body.includes('value = ;') ? 'SyntaxError' : '';
      const tests = [{fullName: ${JSON.stringify(name)}, status, failureMessages: [${JSON.stringify(assertion)}]}];
      writeFileSync(options.outputFile.json, JSON.stringify({testResults: [{
        name: resolve('case.test.js'), message, assertionResults: message ? [] : tests,
      }]}));
    }
  `);
  for (const [replace, status] of [['value = +1', 'survived'], ['value = ;', 'invalid']]) {
    const result = await run({ ...spec, faults: [{ ...mutation, replace }] });
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.equal(result.output.steps.at(-1).rows[0].status, status);
    assert.equal(result.output.proof, undefined);
  }
  const empty = await run({ ...spec, faults: [{ ...mutation, replace: 'value = 1; // no result' }] });
  assert.equal(empty.status, 2, empty.stdout || empty.stderr);
  assert.match(empty.output.error, /Vitest 결과가 없습니다/);
  assert.equal(empty.output.proof, undefined);
  put(file, "import { vi } from 'vitest'; vi.mock(import('@ap/fixture'), () => ({}));");
  const mocked = await run(spec);
  assert.equal(mocked.status, 1, mocked.stdout || mocked.stderr);
  assert.equal(mocked.output.steps.find(({ check }) => check === 'real').rows[0].status, 'mocked');
  // Each preload forces one order that a signal stream reaches only by chance.
  const interruptedBy = async (source, signal, flags = signal ? ['--keep'] : [], check = () => {}) => {
    put('force.mjs', `import fs from 'node:fs';
      import { spawn } from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const kill = process.kill.bind(process);
      const refuse = () => { throw Object.assign(Error('kill EPERM'), { code: 'EPERM' }); };
      const owned = ${JSON.stringify(owned)};
      const beforeRemoval = (action) => {
        const { rmSync } = fs;
        fs.rmSync = (path, options) => { if (/test-proof-\\w+$/.test(path)) action(); rmSync(path, options); };
        syncBuiltinESMExports();
      };
      ${source}`);
    rmSync(owned, { force: true });
    try {
      const result = await run(spec, flags, signal, { NODE_OPTIONS: '--import ./force.mjs' });
      assert.equal(result.status, 143, result.stdout || result.stderr);
      assert.equal(result.output.exit, 143);
      check(result.output);
      return result.output;
    } finally {
      if (existsSync(owned)) {
        const [pid] = JSON.parse(readFileSync(owned, 'utf8'));
        try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
  };
  await interruptedBy(`beforeRemoval(() => kill(process.pid, 'SIGTERM'));`);
  // During the last synchronous work, when the folder would be kept.
  await interruptedBy(`const { writeFileSync } = fs;
    let writes = 0;
    fs.writeFileSync = (path, ...rest) => {
      writeFileSync(path, ...rest);
      if (String(path).endsWith('value.js') && ++writes === 2) kill(process.pid, 'SIGTERM');
    };
    syncBuiltinESMExports();`, undefined, ['--keep'], () => assert.deepEqual(readdirSync(temporary), []));
  put('wait', '');
  const stopped = await run(spec, ['--keep'], 'SIGTERM');
  assert.equal(stopped.status, 143, stopped.stdout || stopped.stderr);
  // From the print until the process is gone. The sender ends by itself after 10 s. It writes its note after a signal
  // whenever the note is missing, so the print and the exit each go on only while it is sending. Only a natural end frees
  // the heap: the buffers keep that end open for about 0.1 s, longer than a busy machine keeps the sender waiting.
  await interruptedBy(`const { log } = console;
    const sending = () => {
      for (let i = 0; i < 10_000 && !fs.existsSync(owned); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    };
    const sender = \`const fs = require('node:fs');
      const [, pid, owned] = process.argv;
      for (const end = Date.now() + 10_000; Date.now() < end;) {
        try { process.kill(Number(pid), 'SIGTERM'); } catch { break; }
        if (!fs.existsSync(owned)) { fs.writeFileSync(owned + '.new', JSON.stringify([process.pid])); fs.renameSync(owned + '.new', owned); }
      }\`;
    console.log = (text) => {
      spawn(process.execPath, ['-e', sender, String(process.pid), owned], { stdio: 'ignore', env: {} }).unref();
      sending();
      log(text);
      process.once('exit', () => {
        globalThis.held = Array.from({ length: 1_000_000 }, () => new ArrayBuffer(64));
        fs.rmSync(owned, { force: true });
        sending();
      });
    };`, 'SIGTERM');
  // macOS refuses to signal a group that has exited but is not reaped yet.
  const unreaped = `let refusals = 2;
    process.kill = (pid, signal) => {
      process.kill = (...args) => { if (refusals-- > 0) refuse(); return kill(...args); };
      kill(pid, signal);
      process.emit('SIGTERM');
    };`;
  await interruptedBy(unreaped, 'SIGTERM');
  // The group outlives its leader: it answers, then refuses while the clock passes the bound, then is gone for good.
  await interruptedBy(`let now = 0;
    let gone = false;
    performance.now = () => now;
    const answers = [() => {}, () => { now = 1e9; refuse(); }];
    process.kill = (pid, signal) => {
      process.kill = (_, again) => {
        if (gone) process.exit(99);
        if (again !== 0) return;
        const answer = answers.shift();
        if (answer) { answer(); return; }
        gone = true;
        throw Object.assign(Error('kill ESRCH'), { code: 'ESRCH' });
      };
      kill(pid, signal);
    };
    beforeRemoval(() => {
      if (!gone) throw Error('ENOTEMPTY');
      process.emit('SIGTERM');
    });`, 'SIGTERM');
  // A detached helper keeps stderr open after the group is gone: the run ends first and claims nothing about a PID.
  put('wait', 'helper');
  await interruptedBy(unreaped, 'SIGTERM', ['--keep'], ({ error }) => {
    const [helper] = JSON.parse(readFileSync(owned, 'utf8'));
    assert.doesNotThrow(() => process.kill(helper, 0), 'the run must not wait for the helper');
    assert.doesNotMatch(error, /PID/);
  });
  // An end that cannot be confirmed is named, and the folder stays. The clock passes the bound at once.
  put('wait', 'runner');
  await interruptedBy(`let now = 0;
    performance.now = () => now += 1e6;
    process.kill = refuse;
    const ready = setInterval(() => {
      if (!fs.existsSync(owned)) return;
      clearInterval(ready);
      kill(process.pid, 'SIGTERM');
    }, 5);`, undefined, ['--keep'], ({ error, tree }) => {
    const [, pid] = error.match(/확인하지 못했습니다 \(PID (\d+)\): kill EPERM/) ?? assert.fail(error);
    assert.ok(JSON.parse(readFileSync(owned, 'utf8')).includes(Number(pid)), error);
    assert.deepEqual(readdirSync(temporary).map((dir) => join(realpathSync(temporary), dir)), [tree]);
  });
});

test('rejects invalid specs, lockfile mismatches and database tests before Vitest starts', async (t) => {
  const { put, run, spec, mutation } = fixture(t);
  put('repeat.js', 'repeat repeat');
  const invalid = [
    [{ ...spec, extra: 1 }, /알 수 없는 키/],
    [{ tests: spec.tests, faults: [] }, /before 또는 faults/],
    [{ ...spec, tests: [{ ...selection, file: '../outside' }] }, /경로/],
    [{ ...spec, tests: [{ ...selection, file: 'missing.js' }] }, /파일이 없습니다/],
    [{ ...spec, faults: [{ ...mutation, find: 'absent' }] }, /정확히 한 번/],
    [{ ...spec, faults: [{ ...mutation, file: 'repeat.js', find: 'repeat' }] }, /정확히 한 번/],
    [{ ...spec, faults: [{ ...mutation, replace: mutation.find }] }, /find와 같습니다/],
  ];
  for (const [input, message] of invalid) {
    const result = await run(input);
    assert.equal(result.status, 2);
    assert.match(result.output.error, message);
    assert.deepEqual(result.output.steps, []);
  }
  put('pnpm-lock.yaml', 'other version');
  const lock = await run();
  assert.equal(lock.status, 2);
  assert.match(lock.output.error, /잠금 파일/);
  put(file, 'const db = process.env.DATABASE_URL;');
  const db = await run();
  assert.equal(db.status, 2);
  assert.match(db.output.error, /DB가 필요한 통합 시험/);
});

for (const [target, source] of [
  [file, "import './test-support.js';"],
  ['test-support.js', 'export const expected = 1;'],
  ['vitest.config.js', "export default { test: { setupFiles: ['./bootstrap.js'] } };"],
  ['bootstrap.js', 'export const ready = true;'],
]) {
  test(`refuses a fault on ${target} before setup`, async (t) => {
    const { root, put, run, spec } = fixture(t);
    put(file, "import './test-support.js';");
    put('vitest.config.js', "export default { test: { setupFiles: ['./bootstrap.js'] } };");
    put('bootstrap.js', 'export const ready = true;');
    put(target, source);
    symlinkSync(join(repo, 'packages/sdk/components/node_modules/vitest'), join(root, 'node_modules/vitest'));
    const result = await run({ tests: spec.tests, faults: [{ file: target, find: source, replace: '', breaks: 'oracle' }] });
    assert.equal(result.status, 2, result.stdout || result.stderr);
    assert.deepEqual(result.output.steps, []);
    assert.match(result.output.error, /제품 코드/);
  });
}

for (const [file, credential] of [
  ['identity-cutover.rehearsal.test.js', 'CUTOVER_REHEARSAL_ADMIN_URL'],
  ['synthetic-datasets.pg.test.js', 'SYNTHETIC_DATASETS_PG_URL'],
]) {
  test(`refuses ${file} even when its credential is absent`, async (t) => {
    const { put, run, spec } = fixture(t);
    put(file, `const db = process.env['${credential}'];`);
    const result = await run({ ...spec, tests: [{ ...selection, file }] });
    assert.equal(result.status, 2);
    assert.deepEqual(result.output.steps, []);
    assert.match(result.output.error, /DB가 필요한 통합 시험/);
  });
}

function reportFrom(passing, put, { artifact } = {}) {
  put('node_modules/vitest/package.json', '{"type":"module","exports":{"./node":"./node.js"}}');
  put('node_modules/vitest/node.js', `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { resolve } from 'node:path';
    import { pathToFileURL } from 'node:url';
    ${fakeVitestConfig}
    export async function resolveConfig({ root = process.cwd(), config } = {}) {
      const configFile = config ? resolve(root, config) : (existsSync(resolve(root, 'vitest.config.js')) ? resolve(root, 'vitest.config.js') : false);
      if (!configFile) return { configFile: false, configFileDependencies: [], test: { setupFiles: [], globalSetup: [], resolvedProjects: [] } };
      const mod = await import(pathToFileURL(configFile).href);
      const test = mod.default?.test ?? {};
      const toAbs = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((f) => resolve(root, f));
      return { configFile, configFileDependencies: [configFile], test: { setupFiles: toAbs(test.setupFiles), globalSetup: toAbs(test.globalSetup), resolvedProjects: [] } };
    }
    export async function startVitest(_, __, options) {
      init(options);
      const artifact = ${JSON.stringify(artifact)};
      if (artifact && !existsSync(artifact)) {
        writeFileSync(options.outputFile.json, JSON.stringify({ testResults: [{
          name: resolve('case.test.js'), message: 'Cannot find module ' + artifact, assertionResults: [],
        }] }));
        return;
      }
      const passed = (${passing});
      const tests = [{fullName: ${JSON.stringify(name)}, status: passed ? 'passed' : 'failed',
        failureMessages: passed ? [] : [${JSON.stringify(assertion)}]}];
      writeFileSync(options.outputFile.json, JSON.stringify({ testResults: [{
        name: resolve('case.test.js'), assertionResults: tests,
      }] }));
    }
  `);
}

test('strips database credentials from the child environment', async (t) => {
  const { put, run, spec } = fixture(t);
  reportFrom('!Object.keys(process.env).includes("CUTOVER_REHEARSAL_ADMIN_URL")', put);
  const result = await run({ tests: spec.tests, before: spec.before }, [], undefined,
    { CUTOVER_REHEARSAL_ADMIN_URL: 'fixture' });
  assert.equal(result.output.steps.find(({ check }) => check === 'green').rows[0].status, 'passed');
});

for (const [importer, entry] of [
  ['src/test-support/partial.js', "import './src/test-support/partial.js';"],
  ['src/bootstrap.js', "export default { test: { setupFiles: ['./src/bootstrap.js'] } };"],
]) {
  test(`finds a partial mock declared by ${importer}`, async (t) => {
    const { put, run, spec } = fixture(t);
    const target = 'modules/fixture/value.js';
    put(importer, `vi.mock(import('${relative(dirname(importer), target)}'), async original => ({ ...await original() }));`);
    if (entry.startsWith('import')) put(file, entry);
    else put('vitest.config.js', entry);
    reportFrom("readFileSync('modules/fixture/value.js', 'utf8').includes('value = 1')", put);
    const result = await run(spec);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.ok(result.output.steps.find(({ check }) => check === 'real').rows
      .some((row) => row.file === importer && row.target === target && row.status === 'mocked'));
  });
}

test('red overlays a new src/test helper while keeping the historical product source', async (t) => {
  const { root, put, run } = fixture(t);
  put('src/test/boundary.js', 'export const expected = 1;');
  put(file, `
    import { describe, expect, it } from 'vitest';
    import { value } from '@ap/fixture';
    import { expected } from './src/test/boundary.js';
    describe('suite', () => it('boundary', () => expect(value).toBe(expected)));
  `);
  seedVitest(root);
  const result = await run();
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(result.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red');
});

test('runs declared prerequisites in current, historical and fault snapshots', async (t) => {
  const { put, run } = fixture(t, {
    'package.json': '{"type":"module","scripts":{"test":"node build.mjs && vitest run"}}',
    'build.mjs': `
      import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
      if (existsSync('fail-build')) throw Error('fixture build failure');
      mkdirSync('dist', { recursive: true });
      copyFileSync('modules/fixture/value.js', 'dist/value.js');
    `,
  });
  put('.gitignore', 'node_modules/\ndist/\n');
  put('dist/value.js', 'caller build must never be used');
  reportFrom("readFileSync('dist/value.js', 'utf8').includes('value = 1')", put);
  const result = await run();
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(result.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red');
  assert.equal(result.output.steps.find(({ check }) => check === 'faults').rows[0].status, 'killed');
  put('fail-build', '');
  const broken = await run();
  assert.equal(broken.status, 2, broken.stdout || broken.stderr);
  assert.match(broken.output.error, /fixture build failure/);
});

test('a product importer keeps support-named runtime source out of the red overlay', async (t) => {
  const target = 'src/mock/fixtures.js';
  const { put, run, spec } = fixture(t, {
    [target]: 'export const value = 0;',
    'src/mock/runtime.js': "export { value } from './fixtures.js';",
  });
  put(target, 'export const value = 1;');
  put(file, "import { value } from './src/mock/fixtures.js';");
  reportFrom(`readFileSync('${target}', 'utf8').includes('value = 1')`, put);
  const result = await run({
    ...spec,
    faults: [{ file: target, find: 'value = 1', replace: 'value = 0', breaks: 'runtime fixture' }],
  });
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(result.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red');
  assert.equal(result.output.steps.at(-1).rows[0].status, 'killed');
});

test('a test-only helper cannot earn a proof by changing the expected value', async (t) => {
  const { put, run, spec } = fixture(t);
  reportFrom("readFileSync('test-support.js', 'utf8').includes('expected = 1')", put);
  const result = await run({
    tests: spec.tests,
    faults: [{ file: 'test-support.js', find: 'expected = 1', replace: 'expected = 0', breaks: 'changes the expected value' }],
  });
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.deepEqual(result.output.steps, []);
  assert.equal(result.output.proof, undefined);
});

test('applies the declared Vitest prefix to the selected test', async (t) => {
  const { put, run } = fixture(t, {
    'package.json': '{"type":"module","scripts":{"test":"env PROOF_FLAG=1 vitest run"}}',
  });
  reportFrom("process.env.PROOF_FLAG === '1' && readFileSync('modules/fixture/value.js', 'utf8').includes('value = 1')", put);
  const proof = await run(undefined, [], undefined, { PROOF_FLAG: '0' });
  assert.equal(proof.status, 0, proof.stdout || proof.stderr);
});

test('refuses scripts with unsupported operators or a nonfinal Vitest run before setup', async (t) => {
  const { put, run, spec } = fixture(t);
  for (const script of ['a ; vitest run', 'a || vitest run', 'vitest run && b', 'pnpm exec vitest run',
    'export PROOF_FLAG=1 && vitest run', 'a\n&& vitest run',
    'a | vitest run', 'a & vitest run', 'a > b && vitest run', 'env X=$(a) vitest run', 'env X=`a` vitest run']) {
    put('package.json', JSON.stringify({ type: 'module', scripts: { test: script } }));
    const result = await run({ tests: spec.tests, faults: spec.faults });
    assert.equal(result.status, 2, result.stdout || result.stderr);
    assert.deepEqual(result.output.steps, [], script);
    assert.ok(result.output.error.includes(JSON.stringify(script)), result.output.error);
  }
});

test('refuses a resolved config different from the scanned default config', async (t) => {
  const { root, put, run, spec } = fixture(t);
  seedVitest(root);
  put('package.json', JSON.stringify({ type: 'module', scripts: { test: 'vitest run   --config "alt config.js"' } }));
  put('alt config.js', "export default { test: { setupFiles: ['./alternate-setup.js'] } };");
  put('alternate-setup.js', 'export {};');
  put('vitest.config.js', 'export default {};');
  const result = await run({ tests: spec.tests, faults: spec.faults });
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.output.error, /alt config\.js.*vitest\.config\.js/);
  assert.equal(result.output.proof, undefined);
});

test('a failed check in red and fault stages is a note alongside the assertion', async (t) => {
  const { put, run } = fixture(t, {
    'package.json': '{"type":"module","scripts":{"test":"node check.mjs && vitest run"}}',
    'check.mjs': `
      import { readFileSync } from 'node:fs';
      if (!readFileSync('modules/fixture/value.js', 'utf8').includes('value = 1')) throw Error('stale schema');
    `,
  });
  reportFrom("readFileSync('modules/fixture/value.js', 'utf8').includes('value = 1')", put);
  const result = await run();
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const red = result.output.steps.find(({ check }) => check === 'red').rows[0];
  const fault = result.output.steps.at(-1).rows[0];
  assert.equal(red.status, 'red');
  assert.match(red.preStep, /stale schema/);
  assert.equal(fault.status, 'killed');
  assert.match(fault.outcomes[0].preStep, /stale schema/);
});

function buildFixture(t) {
  const instance = fixture(t, {
    'package.json': '{"type":"module","scripts":{"test":"node build.mjs && vitest run"}}',
    'build.mjs': `
      import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
      const source = readFileSync('modules/fixture/value.js', 'utf8');
      if (source.includes('remove artifact')) rmSync('dist/value.js', { force: true });
      if (source.includes('broken build')) throw Error('broken build');
      mkdirSync('dist', { recursive: true });
      writeFileSync('dist/value.js', source);
    `,
  });
  reportFrom("readFileSync('dist/value.js', 'utf8').includes('value = 1')", instance.put, { artifact: 'dist/value.js' });
  return instance;
}

test('a failed build with a missing artifact is an invalid fault', async (t) => {
  const { run, spec, mutation } = buildFixture(t);
  const result = await run({ tests: spec.tests, faults: [{ ...mutation, replace: 'value = 0 // remove artifact, broken build' }] });
  assert.equal(result.status, 1, result.stdout || result.stderr);
  assert.equal(result.output.steps.at(-1).rows[0].status, 'invalid');
  assert.match(result.output.steps.at(-1).rows[0].outcomes[0].preStep, /broken build/);
  assert.equal(result.output.proof, undefined);
});

test('a pre-step rewriting the named oracle aborts proof', async (t) => {
  const { put, run, spec } = fixture(t, {
    'package.json': '{"type":"module","scripts":{"test":"node build.mjs && vitest run"}}',
    'build.mjs': `
      import { appendFileSync, readFileSync } from 'node:fs';
      if (readFileSync('modules/fixture/value.js', 'utf8').includes('value = 0')) {
        appendFileSync('case.test.js', '// rewritten oracle');
      }
    `,
  });
  reportFrom("!readFileSync('case.test.js', 'utf8').includes('rewritten oracle')", put);
  const result = await run({ tests: spec.tests, faults: spec.faults });
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.output.error, /case\.test\.js/);
  assert.equal(result.output.proof, undefined);
});

test('the script reader accepts each tracked Vitest package and preserves the declared chains', () => {
  const paths = execFileSync('git', ['ls-files', '-z', '--', 'package.json', '*/package.json'], { cwd: repo, encoding: 'utf8' });
  const chains = {};
  for (const file of paths.split('\0').filter(Boolean)) {
    const script = JSON.parse(readFileSync(join(repo, file), 'utf8')).scripts?.test;
    if (!/\bvitest\b/.test(script ?? '')) continue;
    const parsed = testScript(repo, dirname(file));
    assert.ok(Array.isArray(parsed.preSteps), file);
    if (parsed.preSteps.length) chains[file] = [parsed.preSteps, parsed.prefix];
  }
  assert.deepEqual(chains, {
    'apps/platform-api/package.json': [['pnpm run build:schemas'], 'env -u DATABASE_URL -u DATABASE_URL_MIGRATE -u WORKSPACE_ID ALLOW_SKIPPED_INTEGRATION=1'],
    'packages/sdk/contract-schemas/package.json': [['node scripts/gen-schemas.mjs --check'], ''],
  });
});

test('a failed second build cannot kill a fault using the first fault’s artifact', async (t) => {
  const { run, spec, mutation } = buildFixture(t);
  const result = await run({
    tests: spec.tests,
    faults: [mutation, { ...mutation, replace: 'value = 0 // broken build' }],
  });
  assert.equal(result.status, 1, result.stdout || result.stderr);
  const rows = result.output.steps.at(-1).rows;
  assert.deepEqual(rows.map(({ status }) => status), ['killed', 'survived']);
  assert.match(rows[1].outcomes[0].preStep, /broken build/);
  assert.equal(result.output.proof, undefined);
});

test('a snapshot mismatch is an assertion and an error that only mentions a snapshot is not', () => {
  const mismatch = 'Error: Snapshot `suite > boundary 1` mismatched\n    at case.test.js:1:1';
  assert.equal(judge(report('failed', '', [mismatch]), selection, 'fault').status, 'killed');
  assert.equal(judge(report('failed', '', [mismatch]), { ...selection, expect: 'mismatched' }, 'red').status, 'red');
  assert.equal(judge(report('failed', '', ['Error: Snapshot could not be read']), selection, 'fault').status, 'runtime-error');
});

test('real Vitest: a product fault fails a snapshot and a fault on the snapshot is refused', async (t) => {
  const { root, put, run, spec } = fixture(t);
  const snapshot = '__snapshots__/case.test.js.snap';
  seedVitest(root);
  put(file, `
    import { describe, expect, it } from 'vitest';
    import { value } from '@ap/fixture';
    describe('suite', () => it('boundary', () => expect(value).toMatchSnapshot()));
  `);
  put(snapshot, '// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\nexports[`suite > boundary 1`] = `1`;\n');
  const result = await run({ ...spec, tests: [{ ...selection, expect: 'mismatched' }] });
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const refused = await run({ tests: spec.tests, faults: [{ file: snapshot, find: '`1`', replace: '`2`', breaks: 'expected value' }] });
  assert.equal(refused.status, 2, refused.stdout || refused.stderr);
  assert.deepEqual(refused.output.steps, []);
});

test('expected data read from a file belongs to the test, and data product code imports does not', async (t) => {
  const golden = 'src/__fixtures__/value.golden.json';
  const { root, put, run, spec } = fixture(t, { [golden]: '{"value":0}' });
  put(golden, '{"value":1}');
  const fault = { file: golden, find: '1', replace: '0', breaks: 'golden data' };
  // The old product source meets the current golden data, so red fails for the stated reason.
  reportFrom(`readFileSync('modules/fixture/value.js', 'utf8').includes('value = ' + JSON.parse(readFileSync('${golden}', 'utf8')).value)`, put);
  const result = await run(spec);
  assert.equal(result.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red', result.stdout);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const refused = await run({ tests: spec.tests, faults: [fault] });
  assert.equal(refused.status, 2, refused.stdout || refused.stderr);
  assert.match(refused.output.error, /제품 코드/);
  put('src/runtime.js', `import data from './__fixtures__/value.golden.json' with { type: 'json' };`);
  execFileSync('git', ['add', '-N', 'src/runtime.js'], { cwd: root });
  const runtime = await run({ tests: spec.tests, faults: [fault] });
  assert.equal(runtime.output.steps.at(-1).rows[0].status, 'killed', runtime.stdout);
});

test('a helper shared with another test helper is still part of the test', async (t) => {
  const { root, put, run, spec } = fixture(t);
  put('src/test/host.js', "export { expected } from '../../test-support.js';");
  execFileSync('git', ['add', '-N', 'src/test/host.js'], { cwd: root });
  const result = await run({ tests: spec.tests, faults: [{ file: 'test-support.js', find: 'expected = 1', replace: 'expected = 0', breaks: 'expected value' }] });
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.output.error, /제품 코드/);
});

test('real Vitest: a product module imported by the config stays product and keeps historical bytes', async (t) => {
  const { root, put, run, spec } = fixture(t, {
    'src/choice.js': "export const mode = () => 'old';\n",
  });
  put('vitest.config.js', [
    "import { mode } from './src/choice.js';",
    "export default { define: { __CHOICE__: JSON.stringify(mode()) }, test: { setupFiles: ['./src/setup.js'] } };",
  ].join('\n'));
  put('src/setup.js', 'globalThis.__SETUP_READY__ = true;\n');
  put('src/choice.js', "export const mode = () => 'new';\n");
  put(file, `
    import { describe, expect, it } from 'vitest';
    import { mode } from './src/choice.js';
    describe('suite', () => {
      it('boundary', () => {
        expect(globalThis.__SETUP_READY__).toBe(true);
        expect(mode()).toBe('new');
      });
    });
  `);
  seedVitest(root);
  const testSelection = { file, name, expect: "expected 'old' to be 'new'" };
  // Without any fault, `before` must keep historical src/choice.js bytes (red fails as expected).
  const historical = await run({ before: spec.before, tests: [testSelection], faults: [] });
  assert.equal(historical.status, 0, historical.stdout || historical.stderr);
  assert.equal(historical.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red');
  // A product-only fault on src/choice.js must be admitted and killed.
  const fault = { file: 'src/choice.js', find: "'new'", replace: "'old'", breaks: 'mode choice' };
  const result = await run({ before: spec.before, tests: [testSelection], faults: [fault] });
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(result.output.steps.find(({ check }) => check === 'red').rows[0].status, 'red');
  assert.equal(result.output.steps.at(-1).rows[0].status, 'killed');
  // The actual setup file referenced by the config must still be refused as a fault target.
  const refused = await run({
    tests: [testSelection],
    faults: [{ file: 'src/setup.js', find: 'true', replace: 'false', breaks: 'setup flag' }],
  });
  assert.equal(refused.status, 2, refused.stdout || refused.stderr);
  assert.deepEqual(refused.output.steps, []);
  assert.match(refused.output.error, /제품 코드/);
});
