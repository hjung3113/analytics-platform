// Which Node `app-preview.py start` puts first on PATH (#4771): the major in the checkout's .nvmrc, from Homebrew's
// node@<major> when that one runs, else from PATH, else a refusal. The choice is read from `node_bin_dir` itself, so no
// preview, port or `npx` is involved; `start` runs only for the refusal. The majors are ones no host has installed.
// Run: node --test ops/platform-api/conductor/scripts/app-preview.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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
