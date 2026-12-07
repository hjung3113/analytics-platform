import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assetFailures, buildSteps, expectedAssets, parseArgs, releaseAssets, schemasDir, uploadPlan } from './release-assets.mjs';
import { sha256File } from './sdk-kit.mjs';

const SHA = 'a'.repeat(40);
const VERSION = '1.2.3';
const TAG = `sdk-v${VERSION}`;
const ASSET_COUNT = 13;
const GIT_CALLS = [
  ['git', 'rev-parse', 'HEAD'],
  ['git', 'status', '--porcelain'],
];

function tempOut() {
  return join(mkdtempSync(join(tmpdir(), 'ap-release-assets-')), 'out');
}

function write(dir, file, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), body);
}

function sumLine(dir, file) {
  return `${sha256File(join(dir, file))}  ${file}\n`;
}

/**
 * A runner that stands in for git, the four build commands and gh and records every call. The build commands write fake
 * files with real checksums, so no pack runs. `behaviour[command]` runs before a command and may throw to fail it.
 * `releaseAssets: null` is a Release that does not exist.
 */
function fakeRunner({ head = SHA, status = '', releaseAssets: onRelease = [] } = {}, behaviour = {}) {
  const calls = [];
  const tarballs = expectedAssets(VERSION).release.slice(0, -2);
  const [kit] = expectedAssets(VERSION).release.slice(-2, -1);
  const actions = {
    'git rev-parse': () => `${head}\n`,
    'git status': () => status,
    'pnpm sdk:pack': (args) => {
      for (const file of tarballs) write(args[4], file, file);
      write(args[4], 'SHA256SUMS', tarballs.map((file) => sumLine(args[4], file)).join(''));
    },
    'pnpm sdk:schemas': (args) => {
      write(args[4], 'contract-schemas-1.2.3.tgz', 'schemas');
      write(args[4], 'SHA256SUMS-schemas', sumLine(args[4], 'contract-schemas-1.2.3.tgz'));
    },
    'node tooling/sdk/sdk-kit.mjs': (args) => {
      write(args[2], kit, 'kit');
      writeFileSync(join(args[2], 'SHA256SUMS'), sumLine(args[2], kit), { flag: 'a' });
    },
    'gh view': () => (onRelease === null ? null : `${JSON.stringify({ assets: onRelease.map((name) => ({ name })) })}\n`),
  };
  const run = (name, args, options = {}) => {
    calls.push([name, ...args]);
    const action = actions[`${name} ${name === 'gh' ? args[1] : args[0]}`];
    const captured = name === 'git' || (name === 'gh' && args[1] === 'view');
    assert.equal(options.capture === true, captured, `${name} ${args.join(' ')}: only git and gh view are captured`);
    if (behaviour[name]) behaviour[name](args);
    const output = action ? action(args) : undefined;
    if (output == null) {
      if (options.optional) return null;
      assert.equal(output, undefined, `${name} returned no output`);
    }
    return output ?? '';
  };
  return { run, calls };
}

function options(out, extra = {}) {
  return { version: VERSION, sha: SHA, out, ...extra };
}

const isUpload = ([name, sub, verb]) => name === 'gh' && sub === 'release' && verb === 'upload';

test('arguments: version, sha and out are required, version a SemVer, sha a full 40-hex SHA', () => {
  const good = ['--version', VERSION, '--sha', SHA, '--out', '/tmp/assets'];
  assert.deepEqual(parseArgs(good), { version: VERSION, sha: SHA, out: '/tmp/assets', upload: false });
  assert.deepEqual(parseArgs([...good, '--upload']), { version: VERSION, sha: SHA, out: '/tmp/assets', upload: true });
  const cases = [
    [['--sha', SHA, '--out', '/tmp'], /--version is required/],
    [['--version', VERSION, '--out', '/tmp'], /--sha is required/],
    [['--version', VERSION, '--sha', SHA], /--out is required/],
    [['--version', '1.2', '--sha', SHA, '--out', '/tmp'], /--version 1.2 is not a SemVer/],
    [['--version', VERSION, '--sha', 'abc123', '--out', '/tmp'], /--sha abc123 is not a full 40-hex commit SHA/],
    [['--version', VERSION, '--sha', SHA, '--out', '/tmp', '--clobber'], /unknown argument --clobber/],
    [['--version', VERSION, '--sha', SHA, '--out'], /--out needs a value/],
  ];
  for (const [argv, message] of cases) assert.throws(() => parseArgs(argv), message);
});

test('refusal: HEAD other than --sha, a dirty tree or an out inside the repository stop before any build', () => {
  const other = fakeRunner({ head: 'b'.repeat(40) });
  assert.throws(() => releaseAssets(options(tempOut()), other), /HEAD is b{40}, not --sha a{40}/);
  assert.deepEqual(other.calls, GIT_CALLS);
  const dirty = fakeRunner({ status: ' M package.json\n' });
  assert.throws(() => releaseAssets(options(tempOut()), dirty), /tree is not clean:\n M package\.json/);
  assert.deepEqual(dirty.calls, GIT_CALLS);
  const inside = fakeRunner();
  assert.throws(() => releaseAssets(options(join(process.cwd(), 'release-out')), inside), /is inside the repository/);
  assert.deepEqual(inside.calls, []);
});

test('steps: sdk:pack, sdk:schemas, sdk-kit, sdk-kit-check run in order; the first failure is named and stops the rest', () => {
  const out = tempOut();
  const runner = fakeRunner();
  releaseAssets(options(out), runner);
  assert.deepEqual(runner.calls, [
    ...GIT_CALLS,
    ['pnpm', 'sdk:pack', '--version', VERSION, '--out', out],
    ['pnpm', 'sdk:schemas', '--version', VERSION, '--out', schemasDir(out)],
    ['node', 'tooling/sdk/sdk-kit.mjs', '--tarballs', out],
    ['node', 'tooling/sdk/sdk-kit-check.mjs', out],
  ]);
  assert.deepEqual(buildSteps(VERSION, out).map((step) => step.name), ['sdk:pack', 'sdk:schemas', 'sdk-kit', 'sdk-kit-check']);
  const broken = fakeRunner({}, { pnpm: (args) => { if (args[0] === 'sdk:schemas') throw new Error('exit 1'); } });
  assert.throws(() => releaseAssets(options(tempOut()), broken), /at step "sdk:schemas": exit 1/);
  assert.equal(broken.calls.some(([name]) => name === 'node'), false);
  const unchecked = fakeRunner({}, { node: () => { throw new Error('kit-check failed'); } });
  assert.throws(() => releaseAssets(options(tempOut()), unchecked), /at step "sdk-kit": kit-check failed/);
});

test('asset set: nine tarballs, the kit and SHA256SUMS; the schema archive and SHA256SUMS-schemas', () => {
  const files = expectedAssets(VERSION);
  assert.equal(files.release.length, 11);
  assert.equal(new Set(files.release).size, 11);
  assert.deepEqual(files.release.slice(-2), ['ap-start-kit-1.2.3.tgz', 'SHA256SUMS']);
  assert.deepEqual(files.schemas, ['contract-schemas-1.2.3.tgz', 'SHA256SUMS-schemas']);
  assert.equal(schemasDir('/tmp/a'), '/tmp/a-schemas');
});

test('asset set assertion: a complete build passes; a missing, extra or changed file and a bad checksum file fail', () => {
  const out = tempOut();
  releaseAssets(options(out), fakeRunner());
  assert.deepEqual(assetFailures(out, VERSION), []);
  const cases = [
    [(dir) => rmSync(join(dir, 'ap-ui-1.2.3.tgz')), /out is missing ap-ui-1\.2\.3\.tgz/],
    [(dir) => write(dir, 'notes.txt', 'x'), /holds notes\.txt, which is not a release asset/],
    [(dir) => write(dir, 'ap-ui-1.2.3.tgz', 'changed'), /ap-ui-1\.2\.3\.tgz does not match SHA256SUMS/],
    [(dir) => writeFileSync(join(dir, 'SHA256SUMS'), `${sumLine(dir, 'ap-ui-1.2.3.tgz')}`), /SHA256SUMS does not list ap-contracts-1\.2\.3\.tgz/],
    [(dir) => rmSync(schemasDir(dir), { recursive: true }), /-schemas is missing/],
    [(dir) => writeFileSync(join(schemasDir(dir), 'SHA256SUMS-schemas'), ` ${sumLine(schemasDir(dir), 'contract-schemas-1.2.3.tgz')}`), /SHA256SUMS-schemas: SHA256SUMS line 1 is not/],
  ];
  for (const [breakIt, message] of cases) {
    const dir = tempOut();
    releaseAssets(options(dir), fakeRunner());
    breakIt(dir);
    assert.match(assetFailures(dir, VERSION).join('\n'), message);
  }
  // The run names the step when a file changes during the kit check (the step that ran last).
  const tampered = fakeRunner({}, { node: (args) => { if (args[0].endsWith('sdk-kit-check.mjs')) write(args[1], 'ap-ui-1.2.3.tgz', 'changed'); } });
  assert.throws(() => releaseAssets(options(tempOut()), tampered), /at step "asset set":\n.*ap-ui-1\.2\.3\.tgz does not match SHA256SUMS/);
  writeFileSync(join(out, 'SHA256SUMS'), sumLine(out, 'ap-start-kit-1.2.3.tgz'));
  assert.match(assetFailures(out, VERSION).join('\n'), /SHA256SUMS does not list ap-contracts-1\.2\.3\.tgz/);
});

test('dry run: gh is never called, the exact upload command is printed and the run succeeds', () => {
  const out = tempOut();
  const runner = fakeRunner();
  const files = [...expectedAssets(VERSION).release.map((file) => join(out, file)), ...expectedAssets(VERSION).schemas.map((file) => join(schemasDir(out), file))];
  const command = uploadPlan(TAG, files);
  assert.equal(command, `gh release upload ${TAG} ${files.join(' ')}`);
  const printed = [];
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => {
    printed.push(String(chunk));
    return true;
  };
  try {
    assert.deepEqual(releaseAssets(options(out), runner), { uploaded: false, command });
  } finally {
    process.stdout.write = stdoutWrite;
  }
  assert.equal(runner.calls.some(([name]) => name === 'gh'), false);
  assert.equal(printed.join(''), `sdk:release-assets dry run: the assets of ${TAG} are built and checked, nothing is uploaded. --upload would run:\n${command}\n`);
});

test('upload: a missing Release, or an asset of the same name already on it, refuses without uploading', () => {
  const missing = fakeRunner({ releaseAssets: null });
  assert.throws(() => releaseAssets(options(tempOut(), { upload: true }), missing), /the Release sdk-v1\.2\.3 does not exist/);
  assert.equal(missing.calls.some(isUpload), false);
  const taken = fakeRunner({ releaseAssets: ['other.txt', 'ap-ui-1.2.3.tgz'] });
  assert.throws(() => releaseAssets(options(tempOut(), { upload: true }), taken), /already has ap-ui-1\.2\.3\.tgz; nothing is overwritten/);
  assert.equal(taken.calls.some(isUpload), false);
});

test('upload: all thirteen assets go in one gh release upload without --clobber', () => {
  const out = tempOut();
  const runner = fakeRunner({ releaseAssets: ['other.txt'] });
  const result = releaseAssets(options(out, { upload: true }), runner);
  assert.equal(result.uploaded, true);
  const uploads = runner.calls.filter(isUpload);
  assert.equal(uploads.length, 1);
  const [upload] = uploads;
  assert.deepEqual(upload, ['gh', 'release', 'upload', TAG, ...result.command.split(' ').slice(4)]);
  assert.equal(upload.length, 4 + ASSET_COUNT);
  assert.equal(upload.includes('--clobber'), false);
});

test('--from: the directory is the finished assets; --out and --from exclude each other, one of them is required', () => {
  const base = ['--version', VERSION, '--sha', SHA];
  assert.deepEqual(parseArgs([...base, '--from', '/tmp/dl/release-assets']), { version: VERSION, sha: SHA, out: '/tmp/dl/release-assets', upload: false, from: true });
  assert.deepEqual(parseArgs([...base, '--from', '/tmp/dl/release-assets', '--upload']), { version: VERSION, sha: SHA, out: '/tmp/dl/release-assets', upload: true, from: true });
  assert.throws(() => parseArgs([...base, '--out', '/tmp/a', '--from', '/tmp/b']), /--out and --from exclude each other/);
  assert.throws(() => parseArgs(base), /--out is required \(or --from <dir>/);
  assert.throws(() => parseArgs([...base, '--from']), /--from needs a value/);
});

test('--from: no build step runs, the checkout is still checked and the assets in the directory are asserted again', () => {
  const built = tempOut();
  releaseAssets(options(built), fakeRunner());
  const runner = fakeRunner();
  releaseAssets(options(built, { from: true }), runner);
  assert.deepEqual(runner.calls, GIT_CALLS);
  const other = fakeRunner({ head: 'b'.repeat(40) });
  assert.throws(() => releaseAssets(options(built, { from: true }), other), /HEAD is b{40}, not --sha a{40}/);
  const tampered = tempOut();
  releaseAssets(options(tampered), fakeRunner());
  write(tampered, 'ap-ui-1.2.3.tgz', 'changed after the check');
  const rerun = fakeRunner();
  assert.throws(() => releaseAssets(options(tampered, { from: true }), rerun), /at step "asset set":\n.*ap-ui-1\.2\.3\.tgz does not match SHA256SUMS/);
  assert.equal(rerun.calls.some(isUpload), false);
  const empty = fakeRunner();
  assert.throws(() => releaseAssets(options(tempOut(), { from: true }), empty), /at step "asset set":\n.*is missing/);
  assert.deepEqual(empty.calls, GIT_CALLS);
});

test('--from --upload: the thirteen files of that directory go up in one gh release upload, none is built', () => {
  const built = tempOut();
  releaseAssets(options(built), fakeRunner());
  const runner = fakeRunner({ releaseAssets: ['other.txt'] });
  const result = releaseAssets(options(built, { from: true, upload: true }), runner);
  assert.equal(result.uploaded, true);
  assert.deepEqual(runner.calls.filter(([name]) => name === 'pnpm' || name === 'node'), []);
  const [upload] = runner.calls.filter(isUpload);
  assert.equal(upload.length, 4 + ASSET_COUNT);
  assert.equal(upload.slice(4).every((file) => file.startsWith(`${built}/`) || file.startsWith(`${schemasDir(built)}/`)), true);
});
