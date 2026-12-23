// #4473: the stored intro of the Pages workflow, against a fake release and a fake public site. No network.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { assetName, expectedPages, fetchIntro, github, pack, plan, readArchive, store, unpack, waitForLive, writeArchive } from './pages-intro.mjs';

const SITE_URL = 'https://site.example/platform/';
const SHA = '5239664'.padEnd(40, 'a');
const INTRO = { ref: 'v0.36.0', commit: '5239664' };
const NAME = assetName(INTRO.commit);
const config = ({ ref, commit } = INTRO) => `window.SITE = ${JSON.stringify({ demo: true, ref, commit })};\n`;
const LONG = `demo/assets/${'folder-'.repeat(8)}/${'name-'.repeat(12)}.js`;
const introFiles = (over = {}) =>
  new Map(
    Object.entries({
      'index.html': 'home',
      'glossary.html': 'glossary',
      'presentation/intro.html': 'deck',
      'demo/index.html': 'demo',
      'site-config.js': config(),
      '.nojekyll': '',
      [LONG]: 'x'.repeat(1300),
      ...over,
    })
      .filter(([, text]) => text !== null)
      .map(([path, text]) => [path, Buffer.from(text)]),
  );
const digestOf = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

const scratch = mkdtempSync(join(tmpdir(), 'pages-intro-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
function folder(files = new Map()) {
  const dir = join(scratch, String(folders++));
  mkdirSync(dir);
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return dir;
}

/** GitHub with the given releases (tag → { asset name → bytes }); `asset` alters what the API says about an asset. */
function fakeGitHub(releases, { asset = {}, served = (bytes) => bytes, onUpload = (bytes) => bytes } = {}) {
  const uploads = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const describe = (tag) => ({
    id: tag,
    tag_name: tag,
    assets: Object.entries(releases[tag]).map(([name, bytes]) => ({
      name, state: 'uploaded', size: bytes.length, digest: digestOf(bytes), url: `https://assets.example/${tag}/${name}`, ...asset,
    })),
  });
  const http = async (url, { method = 'GET', body } = {}) => {
    const { host, pathname, searchParams } = new URL(url);
    const path = pathname.replace('/repos/o/r/', '');
    if (method === 'POST') {
      const [, tag] = path.split('/');
      const name = searchParams.get('name');
      if (releases[tag][name]) return json({ errors: [{ code: 'already_exists' }] }, 422);
      uploads.push(name);
      releases[tag][name] = onUpload(body);
      return json({}, 201);
    }
    if (host === 'assets.example') {
      const [, tag, name] = pathname.split('/');
      return new Response(served(releases[tag][name]));
    }
    if (path === 'releases') return json(Object.keys(releases).map(describe));
    const tag = path.split('/').at(-1);
    if (!releases[tag]) return json({}, 404);
    return json(path.startsWith('commits/tags/') ? { sha: SHA } : describe(tag));
  };
  return { api: github({ repo: 'o/r', http }), uploads, releases };
}

const live = (body = config(), status = 200) => async () => new Response(body, { status });
const pushPlan = (gh, http = live()) => plan({ event: 'push', ref: '', siteUrl: SITE_URL, api: gh.api, http });
const manualPlan = (gh, ref) => plan({ event: 'workflow_dispatch', ref, siteUrl: SITE_URL, api: gh.api, http: () => assert.fail('a manual run must not need the live site') });

test('an archive holds every file outside storybook/ and the same files give the same bytes', () => {
  const files = introFiles();
  const dir = folder(new Map([...files, ['storybook/index.html', Buffer.from('sb')]]));
  const archive = pack(dir, INTRO);
  assert.deepEqual(archive, writeArchive(new Map([...files].reverse())));
  const out = join(scratch, 'unpacked');
  assert.equal(unpack(archive, out, INTRO), files.size);
  for (const [path, bytes] of files) assert.deepEqual(readFileSync(join(out, path)), bytes, path);
  assert.equal(existsSync(join(out, 'storybook')), false);
});

test('a site with a link is not packed', () => {
  const dir = folder(introFiles());
  symlinkSync('/etc/hosts', join(dir, 'hosts'));
  assert.throws(() => pack(dir, INTRO), /hosts is not a regular file/);
});

test('a push publishes the stored intro that is live', async () => {
  const gh = fakeGitHub({ 'v0.36.0': { [NAME]: writeArchive(introFiles()) } });
  assert.deepEqual(await pushPlan(gh), { ...INTRO, sha: '', stored: true });
});

test('a push stops when the live intro is unknown or not stored', async () => {
  const stored = fakeGitHub({ 'v0.36.0': { [NAME]: writeArchive(introFiles()) } });
  await assert.rejects(pushPlan(stored, live('', 503)), /live intro is unknown: .*HTTP 503.*manual run/);
  await assert.rejects(pushPlan(stored, live('<html>')), /live intro is unknown: .*not a readable site-config\.js.*manual run/);
  await assert.rejects(pushPlan(stored, live(config({ commit: '5239664' }))), /names no usable ref/);
  await assert.rejects(pushPlan(stored, live(config({ ref: 'v1\nx=1', commit: '5239664' }))), /names no usable ref/);
  await assert.rejects(pushPlan(fakeGitHub({ 'v0.36.0': {} })), /not stored: release v0\.36\.0 has no intro-site-5239664\.tar\.gz.*Attach the archive/);
  await assert.rejects(pushPlan(fakeGitHub({})), /not stored: release v0\.36\.0 does not exist/);
});

test('an asset whose upload never finished stops the run', async () => {
  for (const asset of [{ state: 'starter' }, { digest: null }]) {
    const gh = fakeGitHub({ 'v0.36.0': { [NAME]: writeArchive(introFiles()) } }, { asset });
    await assert.rejects(pushPlan(gh), /not a finished upload\. Delete it there by hand/);
  }
});

test('a manual run needs an app release and says which can be chosen', async () => {
  const gh = fakeGitHub({ 'v0.67.4': {}, 'sdk-v0.68.0': {}, 'v0.36.0': {} });
  for (const ref of ['main', '', 'sdk-v0.68.0', 'v9.9.9', 'v1/../../x']) {
    await assert.rejects(manualPlan(gh, ref), /is not an app release .*can be chosen: v0\.67\.4, v0\.36\.0\./, ref);
  }
  assert.deepEqual(await manualPlan(gh, 'v0.36.0'), { ...INTRO, sha: SHA, stored: false });
});

test('a manual run builds nothing when the intro is already stored', async () => {
  const gh = fakeGitHub({ 'v0.36.0': { [NAME]: writeArchive(introFiles()) } });
  assert.equal((await manualPlan(gh, 'v0.36.0')).stored, true);
});

test('storing attaches the archive once and never replaces an asset', async () => {
  const archive = writeArchive(introFiles());
  const gh = fakeGitHub({ 'v0.36.0': {} });
  assert.match(await store({ archive, ...INTRO, api: gh.api }), /^stored intro-site-5239664/);
  const other = writeArchive(introFiles({ 'index.html': 'another build' }));
  assert.match(await store({ archive: other, ...INTRO, api: gh.api }), /already on release v0\.36\.0; it stays/);
  assert.deepEqual(gh.uploads, [NAME]);
  assert.deepEqual(gh.releases['v0.36.0'][NAME], archive);
});

test('an asset that appears during the upload stays', async () => {
  const theirs = writeArchive(introFiles({ 'index.html': 'theirs' }));
  const gh = fakeGitHub({ 'v0.36.0': {} });
  const upload = gh.api.upload;
  gh.api.upload = (...args) => {
    gh.releases['v0.36.0'][NAME] = theirs;
    return upload(...args);
  };
  assert.match(await store({ archive: writeArchive(introFiles()), ...INTRO, api: gh.api }), /it stays/);
  assert.deepEqual(gh.releases['v0.36.0'][NAME], theirs);
});

test('storing fails when the release holds other bytes than were sent, and never sends an incomplete intro', async () => {
  const cut = fakeGitHub({ 'v0.36.0': {} }, { onUpload: (bytes) => bytes.subarray(0, 100) });
  await assert.rejects(store({ archive: writeArchive(introFiles()), ...INTRO, api: cut.api }), /is not what was uploaded\. Delete it/);
  const gh = fakeGitHub({ 'v0.36.0': {} });
  await assert.rejects(store({ archive: writeArchive(introFiles({ 'glossary.html': null })), ...INTRO, api: gh.api }), /glossary\.html is missing/);
  assert.deepEqual(gh.uploads, []);
});

/** One tar entry with its header changed by `edit` and its checksum made right again. */
function forged(path, edit = () => {}) {
  const tar = gunzipSync(writeArchive(introFiles({ [path]: 'forged' })));
  let at = 0;
  while (tar.toString('utf8', at, at + 100).split('\0')[0] !== path) at += 512;
  edit(tar.subarray(at, at + 512));
  tar.fill(32, at + 148, at + 156);
  let sum = 0;
  for (let i = at; i < at + 512; i++) sum += tar[i];
  tar.write(`${sum.toString(8).padStart(6, '0')}\0 `, at + 148, 'latin1');
  return gzipSync(tar);
}

const good = writeArchive(introFiles());
const flipped = gunzipSync(good);
flipped[10] ^= 1;
for (const [name, archive, message] of [
  ['is cut short', good.subarray(0, good.length - 200), /damaged or cut short/],
  ['is cut short inside the tar', gzipSync(gunzipSync(good).subarray(0, -1024)), /cut short: it has no end mark/],
  ['has a damaged header', gzipSync(flipped), /header checksum differs/],
  ['misses a public page', writeArchive(introFiles({ 'presentation/intro.html': null })), /presentation\/intro\.html is missing/],
  ['has an empty public page', writeArchive(introFiles({ 'demo/index.html': '' })), /demo\/index\.html is missing or empty/],
  ['is the intro of another commit', writeArchive(introFiles({ 'site-config.js': config({ ...INTRO, commit: 'abcdef0' }) })), /intro of v0\.36\.0 \(abcdef0\), not of v0\.36\.0 \(5239664\)/],
  ['is the intro of another ref', writeArchive(introFiles({ 'site-config.js': config({ ...INTRO, ref: 'v0.37.0' }) })), /intro of v0\.37\.0/],
  ['holds a Storybook', writeArchive(introFiles({ 'storybook/index.html': 'old' })), /storybook\/ is published on its own/],
  ['climbs out of its folder', writeArchive(introFiles({ '../escape.txt': 'x' })), /leaves its folder/],
  ['holds an absolute path', writeArchive(introFiles({ '/tmp/escape.txt': 'x' })), /leaves its folder/],
  ['holds a link', forged('link', (header) => header.write('2', 156, 'latin1')), /link, which is not a regular file/],
]) {
  test(`a stored archive that ${name} is refused before anything is written`, async () => {
    const gh = fakeGitHub({ 'v0.36.0': { [NAME]: archive } });
    const dir = join(scratch, `refused-${folders++}`, 'site');
    await assert.rejects(fetchIntro({ dir, ...INTRO, api: gh.api }), (error) => {
      assert.match(error.message, message);
      assert.match(error.message, /on release v0\.36\.0 cannot be used: .*Delete it there by hand/);
      return true;
    });
    assert.equal(existsSync(dirname(dir)), false);
  });
}

test('an entry listed twice is refused', () => {
  const tar = gunzipSync(good);
  assert.throws(() => readArchive(gzipSync(Buffer.concat([tar.subarray(0, -1024), tar]))), /twice/);
});

test('a download that differs from its digest, or is gone, is refused', async () => {
  const cut = fakeGitHub({ 'v0.36.0': { [NAME]: good } }, { served: (bytes) => bytes.subarray(0, 50) });
  const dir = join(scratch, 'digest');
  await assert.rejects(fetchIntro({ dir, ...INTRO, api: cut.api }), /does not match its digest \(50 of \d+ bytes\)/);
  await assert.rejects(fetchIntro({ dir, ...INTRO, api: fakeGitHub({ 'v0.36.0': {} }).api }), /is not on release v0\.36\.0/);
  assert.equal(existsSync(dir), false);
});

test('a site without its new Storybook is not published', () => {
  assert.throws(() => expectedPages(folder(introFiles())), /has no storybook\/index\.html/);
});

/** The public site: `answers(second)` gives the files it serves then. Time moves only while the script waits. */
function publicSite(answers) {
  let ms = 0;
  return {
    now: () => ms,
    wait: async (delay) => { ms += delay; },
    http: async (url) => {
      const page = url.slice(SITE_URL.length);
      const bytes = answers(ms / 1000).get(page === '' || page.endsWith('/') ? `${page}index.html` : page);
      return new Response(bytes, { status: bytes ? 200 : 404 });
    },
  };
}
const siteFiles = (storybook, over) => new Map([...introFiles(over), ['storybook/index.html', Buffer.from('sb')], ['storybook/iframe.html', Buffer.from(storybook)]]);
const before = siteFiles('entry-1.js');
const deployed = siteFiles('entry-2.js');
const expected = expectedPages(folder(deployed));

test('the wait ends once the public site serves the new Storybook and all five addresses', async () => {
  const site = publicSite((second) => (second < 45 ? before : deployed));
  assert.equal(await waitForLive({ siteUrl: SITE_URL, expected, ...site }), 50);
});

test('after a manual run the wait outlasts the cache even when one node already answers with the new intro', async () => {
  assert.equal(await waitForLive({ siteUrl: SITE_URL, expected, holdSeconds: 660, ...publicSite(() => deployed) }), 660);
  const relapse = publicSite((second) => (second > 5 && second < 700 ? before : deployed));
  assert.equal(await waitForLive({ siteUrl: SITE_URL, expected, holdSeconds: 660, ...relapse }), 700);
});

test('a public site that never changes fails after a bounded wait and names the address', async () => {
  const site = publicSite(() => before);
  await assert.rejects(waitForLive({ siteUrl: SITE_URL, expected, ...site }), /after 900 s: \/storybook\/iframe\.html \(other content\)\. Re-run this job/);
  assert.equal(site.now(), 900_000);
  const gone = siteFiles('entry-2.js', { 'glossary.html': null });
  await assert.rejects(waitForLive({ siteUrl: SITE_URL, expected, ...publicSite(() => gone) }), /\/glossary\.html \(HTTP 404\)/);
  const offline = { ...publicSite(() => deployed), http: async () => { throw new Error('offline'); } };
  await assert.rejects(waitForLive({ siteUrl: SITE_URL, expected, ...offline }), /\/site-config\.js \(offline\)/);
});

// --- The job graph of pages.yml.

const workflow = parse(readFileSync(new URL('../workflows/pages.yml', import.meta.url), 'utf8'));
const { jobs } = workflow;

/** Runs the graph by GitHub's rules: `outcome` is what a job ends with if it starts. Returns job → result. */
function runGraph(outcome, stored) {
  const results = {};
  for (const [id, job] of Object.entries(jobs)) {
    const needs = [job.needs ?? []].flat();
    for (const need of needs) assert.ok(results[need], `${id} is declared before ${need}`);
    // The default condition looks at every ancestor, not only at the direct needs.
    const ancestors = (name) => [jobs[name].needs ?? []].flat().flatMap((need) => [need, ...ancestors(need)]);
    const success = () => ancestors(id).every((name) => results[name] === 'success');
    // `cancelled()` speaks of the whole run; a job that timed out ends as cancelled while it is false.
    const cancelled = () => false;
    const condition = (job.if ?? 'success()').replace(/^\$\{\{|\}\}$/g, '');
    const context = Object.fromEntries(needs.map((need) => [need, { result: results[need], outputs: need === 'intro' && results.intro === 'success' ? { stored } : {} }]));
    const met = new Function('needs', 'cancelled', 'success', `return ${condition}`)(context, cancelled, success);
    const starts = /cancelled\(\)|success\(\)/.test(condition) ? met : success() && met;
    results[id] = starts ? (outcome[id] ?? 'success') : 'skipped';
  }
  return results;
}
const ran = (results) => Object.keys(results).filter((id) => results[id] !== 'skipped');

test('a push builds Storybook only; a manual run builds the intro only when it is not stored', () => {
  assert.deepEqual(ran(runGraph({}, 'true')), ['storybook', 'intro', 'site', 'deploy', 'live']);
  assert.deepEqual(ran(runGraph({}, 'false')), ['storybook', 'intro', 'build', 'store', 'site', 'deploy', 'live']);
});

test('deploy never starts after a job before it failed, was cancelled or was skipped by accident', () => {
  for (const stored of ['true', 'false', '']) {
    for (const id of ['storybook', 'intro', 'build', 'store', 'site']) {
      for (const result of ['failure', 'cancelled', 'skipped']) {
        const usual = runGraph({}, stored);
        const results = runGraph({ [id]: result }, stored);
        const needed = usual[id] !== 'skipped' || stored === '';
        assert.equal(results.deploy === 'skipped', needed, `${id} ${result}, stored=${stored}`);
      }
    }
  }
  assert.equal(runGraph({ deploy: 'failure' }, 'true').live, 'skipped');
});

test('only the job that stores the archive may write to the repository, and no expression reaches a shell', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(jobs).filter((id) => jobs[id].permissions?.contents === 'write'), ['store']);
  for (const [id, job] of Object.entries(jobs)) {
    for (const step of job.steps) assert.doesNotMatch(step.run ?? '', /\$\{\{/, `${id}: pass it through env`);
  }
});
