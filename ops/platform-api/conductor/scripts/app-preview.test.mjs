// Which Node `app-preview.py start` puts first on PATH (#4771): the major in the checkout's .nvmrc, from Homebrew's
// node@<major> when that one runs, else from PATH, else a refusal. The choice is read from `node_bin_dir` itself, so no
// preview, port or `npx` is involved; `start` runs only for the refusal. The majors are ones no host has installed.
// What `stop` signals (#4807): only what the state files of its WAVE_STATE record, and only while it is the same process.
// Run: node --test ops/platform-api/conductor/scripts/app-preview.test.mjs
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const SCRIPT = fileURLToPath(new URL('app-preview.py', import.meta.url));
const CHOOSE = `import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('app_preview', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(module.node_bin_dir(pathlib.Path(sys.argv[2])))`;

const prints = (version) => `#!/bin/sh\necho ${version}\n`;

function executable(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, { mode: 0o755 });
}

/** A checkout with this .nvmrc, `homebrew` as { major: node script } and `onPath` as the node script on PATH. */
function fixture(t, { nvmrc = '98.7.0\n', homebrew = {}, onPath, relative = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'app-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const brew = join(dir, 'homebrew');
  const checkout = join(dir, 'checkout');
  const npxRan = join(dir, 'npx-ran');
  mkdirSync(join(checkout, 'apps/platform-web'), { recursive: true });
  writeFileSync(join(checkout, 'apps/platform-web/vite.config.ts'), 'export default {};\n');
  writeFileSync(join(checkout, '.nvmrc'), nvmrc);
  executable(join(bin, 'node'), onPath);
  executable(join(bin, 'npx'), `#!/bin/sh\n: > '${npxRan}'\nexit 1\n`);
  for (const [major, body] of Object.entries(homebrew)) {
    executable(join(brew, `opt/node@${major}/bin/node`), body);
  }
  const python = (...args) =>
    spawnSync('python3', ['-B', ...args], {
      encoding: 'utf8',
      timeout: 15_000,
      cwd: dir,
      env: {
        PATH: `${relative ? 'bin' : bin}:/usr/bin:/bin`,
        HOMEBREW_PREFIX: relative ? 'homebrew' : brew,
        WAVE_STATE: join(dir, 'state'),
      },
    });
  return {
    bin,
    brewBin: join(brew, 'opt/node@98/bin'),
    choose: () => python('-c', CHOOSE, SCRIPT, checkout),
    start: () => python(SCRIPT, 'start', checkout, '--name', 'node-major'),
    npxRan: () => existsSync(npxRan),
  };
}

test("prefers Homebrew's node of the .nvmrc major over another installed major and PATH", (t) => {
  const { choose, brewBin } = fixture(t, {
    homebrew: { 97: prints('v97.0.0'), 98: prints('v98.0.0') },
    onPath: prints('v98.1.0'),
  });
  const result = choose();
  assert.equal(result.stdout.trim(), brewBin, result.stderr);
});

test('uses the node on PATH when Homebrew does not have the major', (t) => {
  const { choose, bin } = fixture(t, {
    homebrew: { 97: prints('v97.0.0') },
    onPath: prints('v98.1.0'),
  });
  const result = choose();
  assert.equal(result.stdout.trim(), bin, result.stderr);
});

for (const [state, body] of [
  ['does not start', '#!/nonexistent/interpreter\n'],
  ['exits non-zero', '#!/bin/sh\necho v98.0.0\nexit 3\n'],
  ['has another major', prints('v97.0.0')],
]) {
  test(`falls back to PATH when Homebrew's node ${state}`, (t) => {
    const { choose, bin } = fixture(t, { homebrew: { 98: body }, onPath: prints('v98.1.0') });
    const result = choose();
    assert.equal(result.stdout.trim(), bin, result.stderr);
  });
}

for (const [place, homebrew] of [
  ['Homebrew prefix', { 98: prints('v98.0.0') }],
  ['PATH entry', {}],
]) {
  test(`returns an absolute directory for a relative ${place}`, (t) => {
    const { choose } = fixture(t, { homebrew, onPath: prints('v98.1.0'), relative: true });
    const result = choose();
    assert.ok(isAbsolute(result.stdout.trim()), `${result.stdout}${result.stderr}`);
  });
}

for (const nvmrc of ['98', 'v98.7.0\n']) {
  test(`reads .nvmrc ${JSON.stringify(nvmrc)}`, (t) => {
    const { choose, bin } = fixture(t, { nvmrc, onPath: prints('v98.1.0') });
    const result = choose();
    assert.equal(result.stdout.trim(), bin, result.stderr);
  });
}

test('refuses an .nvmrc that is not a version and shows its text', (t) => {
  const { choose } = fixture(t, { nvmrc: '98junk\n', onPath: prints('v98.1.0') });
  const result = choose();
  assert.equal(result.status, 2, result.stdout);
  assert.match(JSON.parse(result.stdout).error, /98junk/);
});

test('start refuses and names what each node returned', (t) => {
  const { start, npxRan } = fixture(t, {
    homebrew: { 98: '#!/bin/sh\nexit 3\n' },
    onPath: prints('v97.1.0'),
  });
  const result = start();
  assert.equal(result.status, 2, result.stdout);
  const { ok, error } = JSON.parse(result.stdout);
  assert.equal(ok, false);
  assert.match(error, /Node 98\b.*exit code 3.*opt\/node@98\/bin.*v97\.1\.0 on PATH/);
  assert.equal(npxRan(), false, 'nothing was started');
});

const RECORD = `import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('app_preview', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.record(pathlib.Path(sys.argv[2]), {'name': sys.argv[3], 'pids': []}, int(sys.argv[4]))`;

const groupLives = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // macOS answers EPERM for a group whose processes have all exited but are not reaped yet.
    return error.code !== 'ESRCH' && error.code !== 'EPERM';
  }
};

async function groupEnds(pid) {
  for (let tries = 0; tries < 50 && groupLives(pid); tries += 1) await sleep(100);
  return !groupLives(pid);
}

/** A WAVE_STATE folder and process groups of the test. A `ps` first on PATH lists only those groups, so a script that
 *  signals what it finds in the list cannot reach a preview of this host. */
function host(t) {
  const dir = mkdtempSync(join(tmpdir(), 'app-preview-stop-'));
  const groups = [];
  t.after(() => {
    for (const pid of groups) if (groupLives(pid)) process.kill(-pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const stateFile = (label) => join(dir, `preview-${label}.json`);
  // Not the sync call: this process has to reap its children while `stop` waits for their group to end.
  const python = async (...args) => {
    const only = ['0', ...groups].map((pid) => `$2 == ${pid}`).join(' || ');
    executable(
      join(dir, 'bin/ps'),
      `#!/bin/sh\ncase "$1" in\n-axo) /bin/ps "$@" | awk '${only}' ;;\n*) exec /bin/ps "$@" ;;\nesac\n`,
    );
    const { stdout } = await promisify(execFile)('python3', ['-B', ...args], {
      timeout: 30_000,
      env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, WAVE_STATE: dir },
    });
    return stdout;
  };
  return {
    /** A process group whose leader carries the preview marker. */
    launch(label, body = 'sleep 300 & wait') {
      const child = spawn('/bin/sh', ['-c', body, 'sh', `--fops-preview=${label}`], {
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      groups.push(child.pid);
      return child;
    },
    record: (label, pid) => python('-c', RECORD, SCRIPT, stateFile(label), label, String(pid)),
    write: (label, state) => writeFileSync(stateFile(label), JSON.stringify(state)),
    read: (label) => JSON.parse(readFileSync(stateFile(label), 'utf8')),
    recorded: (label) => existsSync(stateFile(label)),
    run: async (...args) => JSON.parse(await python(SCRIPT, ...args)),
  };
}

test('stop --all leaves a preview that this WAVE_STATE does not record, and status lists it', async (t) => {
  const { launch, write, run } = host(t);
  const mine = launch('mine').pid;
  const theirs = launch('theirs').pid;
  write('mine', { name: 'mine', pids: [mine] }); // no start times: a file of the script before #4807
  const { stopped } = await run('stop', '--all');
  assert.deepEqual(stopped, ['mine']);
  assert.ok(await groupEnds(mine), 'the recorded preview is stopped');
  assert.ok(groupLives(theirs), 'the unrecorded preview is left alone');
  const { orphans } = await run('status');
  assert.deepEqual(
    orphans.map(({ pid }) => pid),
    [theirs],
  );
});

test('stop leaves a recorded pid that another process has now, and names it', async (t) => {
  const { launch, record, read, write, recorded, run } = host(t);
  const same = launch('same').pid;
  const reused = launch('reused').pid;
  await record('same', same);
  await record('reused', reused);
  const state = read('reused');
  write('reused', { ...state, started: { [reused]: state.started[reused] - 3600 } });

  const { previews } = await run('status');
  assert.deepEqual(Object.fromEntries(previews.map(({ name, alive }) => [name, alive])), {
    reused: [],
    same: [same],
  });
  const { left_alone } = await run('stop', '--all');
  assert.deepEqual(left_alone, [{ name: 'reused', pid: reused }]);
  assert.ok(groupLives(reused), 'the process that is not ours is left alone');
  assert.ok(await groupEnds(same), 'the process that is ours is stopped');
  assert.deepEqual([recorded('same'), recorded('reused')], [false, false]);
});

test('stop ends the child of a launcher that has exited', async (t) => {
  const { launch, record, read, run } = host(t);
  // The launcher ends when its input does, after its start time is on record.
  const launcher = launch('child', 'sleep 300 & read -r _');
  const exited = once(launcher, 'exit');
  await record('child', launcher.pid);
  assert.ok(read('child').started[launcher.pid]);
  launcher.stdin.end();
  await exited;
  assert.ok(groupLives(launcher.pid), 'the child outlives its launcher');
  const { left_alone } = await run('stop', 'child');
  assert.deepEqual(left_alone, []);
  assert.ok(await groupEnds(launcher.pid), 'the child is stopped');
});
