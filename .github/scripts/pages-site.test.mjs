// #4473: what stands between a wrong intro archive and the public site. Real small archives, system tar, a fake `gh`; no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const pages = parse(read('.github/workflows/pages.yml')).jobs;
const archiveJobs = parse(read('.github/workflows/intro-archive.yml')).jobs;
const scratch = mkdtempSync(join(tmpdir(), 'pages-site-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const PAGES = ['index.html', 'glossary.html', 'presentation/intro.html', 'demo/index.html', 'site-config.js'];
const intro = (over = {}) => ({ ...Object.fromEntries(PAGES.map((page) => [page, page])), 'demo/app.js': 'app', ...over });
const STORYBOOK = { 'index.html': 'sb', 'iframe.html': 'frame', 'assets/a.js': 'a' };

/** A new folder with the given files; `null` leaves a file out. */
function folder(files = {}) {
  const dir = mkdtempSync(join(scratch, 'd-'));
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
function pack(dir, ...members) {
  const file = join(folder(), 'intro.tar.gz');
  execFileSync('tar', ['-czPf', file, '-C', dir, '.', ...members], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return file;
}
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
function check(archive, { sha256 = digest(archive), out = join(folder(), 'site'), storybook = folder(STORYBOOK) } = {}) {
  const { status, stdout, stderr } = spawnSync('bash', [join(root, '.github/scripts/pages-site.sh'), archive, sha256, out, storybook], { encoding: 'utf8' });
  return { status, output: stdout + stderr, out };
}
function stops(result, cause) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, cause);
  assert.match(result.output, /::error::.*site\/AGENTS\.md/);
}

test('a good archive and the Storybook come out unchanged, side by side', () => {
  const { status, output, out } = check(pack(folder(intro())));
  assert.equal(status, 0, output);
  for (const [path, text] of Object.entries(intro())) assert.equal(readFileSync(join(out, path), 'utf8'), text);
  for (const [path, text] of Object.entries(STORYBOOK)) assert.equal(readFileSync(join(out, 'storybook', path), 'utf8'), text);
});

test('a missing, changed or cut archive stops', () => {
  const archive = pack(folder(intro()));
  stops(check(join(scratch, 'none.tar.gz'), { sha256: '0'.repeat(64) }), /archive is missing/);
  stops(check(archive, { sha256: '0'.repeat(64) }), /does not match its sha256/);
  stops(check(archive, { sha256: 'latest' }), /not 64 hex digits/);
  truncateSync(archive, readFileSync(archive).length - 20);
  stops(check(archive), /cannot be read to its end/);
});

for (const page of PAGES) {
  test(`${page} missing or empty stops`, () => {
    for (const text of [null, '']) stops(check(pack(folder(intro({ [page]: text })))), new RegExp(`has no ${page.replace('.', '\\.')}`));
  });
}

test('an archive with its own storybook/, and an incomplete Storybook, stop', () => {
  stops(check(pack(folder(intro({ 'storybook/index.html': 'old' })))), /storybook\/ of its own/);
  const archive = pack(folder(intro()));
  for (const page of ['index.html', 'iframe.html']) {
    stops(check(archive, { storybook: folder({ ...STORYBOOK, [page]: '' }) }), new RegExp(`Storybook has no ${page}`));
  }
});

test('an entry that leaves the folder or is a link stops before anything is unpacked', () => {
  const dir = folder(intro());
  const outside = join(folder({ 'evil.txt': 'evil' }), 'evil.txt');
  const symbolic = folder(intro());
  symlinkSync('/etc', join(symbolic, 'link'));
  const hard = folder(intro());
  linkSync(join(hard, 'index.html'), join(hard, 'same.html'));
  for (const [archive, cause] of [
    [pack(dir, outside), /leaves its folder/],
    [pack(join(dir, 'demo'), '../index.html'), /leaves its folder/],
    [pack(symbolic), /a link or a special file/],
    [pack(hard), /a link or a special file/],
  ]) {
    const result = check(archive);
    stops(result, cause);
    assert.equal(existsSync(result.out), false);
  }
});

test('an output folder that is not empty stops', () => {
  stops(check(pack(folder(intro())), { out: folder({ 'old.html': 'old' }) }), /output folder is not empty/);
});

// --- The workflows. A step's own `run` text is executed, with `gh` replaced by a script.

function runStep(step, gh, env = {}, cwd = root) {
  const bin = folder({ gh: `#!/bin/bash\n${gh}\n` });
  execFileSync('chmod', ['+x', join(bin, 'gh')]);
  assert.equal(step.shell, 'bash', 'without it GitHub runs the step without pipefail');
  const output = join(bin, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['-eo', 'pipefail', '-c', step.run], {
    cwd, encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', RUNNER_TEMP: folder(), GITHUB_OUTPUT: output, ...env },
  });
  return { status: result.status, output: result.stdout + result.stderr, outputs: readFileSync(output, 'utf8') };
}

test('site/published-intro.json names one archive of one app release', () => {
  const pointer = JSON.parse(read('site/published-intro.json'));
  assert.deepEqual(Object.keys(pointer), ['release', 'asset', 'sha256']);
  assert.match(pointer.release, /^v\d+\.\d+\.\d+$/);
  assert.match(pointer.asset, /^intro-site-[0-9a-f]{7}\.tar\.gz$/);
  assert.match(pointer.sha256, /^[0-9a-f]{64}$/);
});

test('deploy can only follow the check', () => {
  const uses = (job, action) => job.steps.findIndex((step) => step.uses?.startsWith(`actions/${action}@`));
  const { site, deploy } = pages;
  assert.equal(site.needs, 'storybook');
  assert.equal(deploy.needs, 'site');
  const checked = site.steps.findIndex((step) => step.run?.includes('.github/scripts/pages-site.sh'));
  assert.ok(checked >= 0 && checked < uses(site, 'upload-pages-artifact'));
  assert.ok(deploy.steps[0].run.includes('GITHUB_RUN_ATTEMPT') && uses(deploy, 'deploy-pages') > 0);
  // GitHub's defaults stop the rest after a failed or skipped job or step.
  for (const part of [site, deploy, ...site.steps, ...deploy.steps]) assert.ok(!('if' in part) && !('continue-on-error' in part));
  assert.deepEqual(Object.keys(pages).filter((id) => uses(pages[id], 'deploy-pages') >= 0), ['deploy']);
});

test('an archive that cannot be downloaded stops', () => {
  stops(runStep(pages.site.steps.find((step) => step.run), 'exit 1'), /could not be downloaded from release v/);
});

test('the step that puts the site together fails when the check does', () => {
  const compose = pages.site.steps.find((step) => step.run);
  const run = (files) => {
    const archive = pack(folder(files));
    const pointer = JSON.stringify({ release: 'v1.0.0', asset: 'intro-site-aaaaaaa.tar.gz', sha256: digest(archive) });
    const cwd = folder({ 'site/published-intro.json': pointer, '.github/scripts/pages-site.sh': read('.github/scripts/pages-site.sh') });
    execFileSync('chmod', ['+x', join(cwd, '.github/scripts/pages-site.sh')]);
    const temp = folder(Object.fromEntries(Object.entries(STORYBOOK).map(([path, text]) => [`storybook/${path}`, text])));
    return runStep(compose, `while [ "$1" != --output ]; do shift; done; cp '${archive}' "$2"`, { RUNNER_TEMP: temp }, cwd);
  };
  assert.equal(run(intro()).status, 0);
  stops(run(intro({ 'glossary.html': null })), /has no glossary\.html/);
});

test('attach never replaces an asset, and prints the values only after the upload', () => {
  const attach = (exit) => {
    const [temp, log] = [folder({ 'intro/intro.tar.gz': '' }), folder({ args: '', summary: '' })];
    const archive = pack(folder(intro()));
    writeFileSync(join(temp, 'intro/intro.tar.gz'), readFileSync(archive));
    const result = runStep(archiveJobs.attach.steps.find((step) => step.run), `echo "$@" >> '${log}/args'; exit ${exit}`, {
      RUNNER_TEMP: temp, GITHUB_WORKSPACE: root, GITHUB_STEP_SUMMARY: join(log, 'summary'), RELEASE: 'v1.0.0', ASSET: 'intro-site-aaaaaaa.tar.gz',
    });
    assert.equal(readFileSync(join(log, 'args'), 'utf8'), 'release upload v1.0.0 intro-site-aaaaaaa.tar.gz --repo o/r\n', 'one call, without --clobber');
    return { ...result, sha256: digest(archive), summary: readFileSync(join(log, 'summary'), 'utf8') };
  };
  const refused = attach(1);
  stops(refused, /was not attached/);
  assert.equal(refused.summary, '');
  const stored = attach(0);
  assert.equal(stored.status, 0, stored.output);
  assert.ok(stored.summary.includes(stored.sha256));
});

test('a waiting publication is not pushed out by a later run', () => {
  assert.deepEqual(parse(read('.github/workflows/pages.yml')).concurrency, { group: 'pages', 'cancel-in-progress': false, queue: 'max' });
});

test('a re-run deploys only while main is still at its commit', () => {
  const guard = (attempt, gh) => runStep(pages.deploy.steps[0], gh, { GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: 'aaa' });
  assert.equal(guard('1', 'exit 1').status, 0);
  assert.equal(guard('2', 'echo aaa').status, 0);
  stops(guard('2', 'echo bbb'), /main is at bbb.*Start a new run/);
  stops(guard('2', 'exit 1'), /could not be read/);
});

test('only an app release can be archived', () => {
  const find = (release, api) => runStep(archiveJobs.build.steps[0], `if [ "$1" = release ]; then echo v0.67.4; exit; fi; ${api}`, { RELEASE: release });
  for (const release of ['main', 'sdk-v1.0.0', 'v1.0.0/../x', '']) stops({ ...find(release, 'exit 0') }, /not an app release tag.*v0\.67\.4/);
  stops(find('v9.9.9', 'exit 1'), /v9\.9\.9 was not found.*v0\.67\.4/);
  assert.match(find('v0.36.0', 'echo 5239664aaaaaaaa').outputs, /^asset=intro-site-5239664\.tar\.gz$/m);
});

test('the job that runs the old release holds no credential, cache or write access; no expression reaches a shell', () => {
  const { build, attach } = archiveJobs;
  assert.equal(build.permissions, undefined);
  assert.equal(build['cache-mode'], 'none');
  assert.deepEqual(parse(read('.github/workflows/intro-archive.yml')).permissions, { contents: 'read' });
  assert.deepEqual(attach.permissions, { contents: 'write' });
  assert.equal(attach.needs, 'build');
  assert.doesNotMatch(read('.github/workflows/intro-archive.yml'), /^\s+cache: |actions\/cache/m);
  for (const step of [...build.steps, ...attach.steps]) {
    if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
    if (step.uses?.startsWith('actions/setup-node@')) assert.equal(step.with['package-manager-cache'], false);
  }
  assert.ok(attach.steps.every((step) => !step.with?.ref), 'attach runs only this commit');
  for (const job of [...Object.values(pages), build, attach]) for (const step of job.steps) assert.doesNotMatch(step.run ?? '', /\$\{\{/);
});
