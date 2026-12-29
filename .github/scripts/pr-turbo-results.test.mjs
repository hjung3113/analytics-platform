import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  extractZipToCache,
  restorePrTurboResults,
  selectCandidateRuns,
  selectMergedPr,
  stageNewTurboEntries,
} from './pr-turbo-results.mjs';

const scriptPath = fileURLToPath(new URL('./pr-turbo-results.mjs', import.meta.url));

/** Minimal ZIP builder (store or deflate, optional POSIX mode in externalFileAttributes). */
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const method = entry.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const crc = entry.crc ?? (crc32(raw) >>> 0);
    const mode = entry.mode ?? 0o100644;
    const externalAttr = ((mode & 0xffff) << 16) | (entry.dosAttr ?? 0);
    const versionMadeBy = (3 << 8) | 20; // Unix + 2.0

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(versionMadeBy, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttr >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, compressed);
    centrals.push(central);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeRun(over = {}) {
  return {
    id: 101,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path: '.github/workflows/ci.yml',
    head_branch: 'feat/x',
    head_sha: 'c'.repeat(40),
    repository: { full_name: 'acme/platform' },
    head_repository: { full_name: 'acme/platform' },
    actor: { login: 'alice', type: 'User' },
    triggering_actor: { login: 'alice', type: 'User' },
    pull_requests: [{ number: 42 }],
    ...over,
  };
}

function makePr(over = {}) {
  return {
    number: 42,
    state: 'closed',
    merged_at: '2026-12-30T00:00:00Z',
    merge_commit_sha: 'a'.repeat(40),
    base: { ref: 'main', repo: { full_name: 'acme/platform' } },
    head: { ref: 'feat/x', sha: 'c'.repeat(40), repo: { full_name: 'acme/platform' } },
    user: { login: 'alice', type: 'User' },
    ...over,
  };
}

test('selects the right PR run for pull_request and push to main', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-turbo-ok-'));
  try {
    const hashA = '0123456789abcdef';
    const hashB = 'fedcba9876543210';
    const zipA = buildZip([
      { name: `${hashA}.tar.zst`, data: 'archive-a' },
      { name: `${hashA}-meta.json`, data: '{"hash":"0123456789abcdef"}' },
      { name: `${hashA}-manifest.json`, data: '{"version":1}' },
    ]);
    const zipB = buildZip([ // the newest run with an artifact hands on what it reused from run 201 too
      { name: `${hashA}.tar.zst`, data: 'archive-a' },
      { name: `${hashA}-meta.json`, data: '{"hash":"0123456789abcdef"}' },
      { name: `${hashA}-manifest.json`, data: '{"version":1}' },
      { name: `${hashB}.tar.zst`, data: 'archive-b' },
      { name: `${hashB}-meta.json`, data: '{"hash":"fedcba9876543210"}' },
    ]);

    const seenHeaders = [];
    const fetchImpl = async (url, init = {}) => {
      seenHeaders.push({ url, auth: init.headers?.Authorization ?? null });
      if (url.includes('/commits/') && url.endsWith('/pulls?per_page=10')) {
        return jsonResponse([makePr()]);
      }
      if (url.includes('/actions/workflows/ci.yml/runs?')) {
        // GitHub lists only OPEN pull requests on a run, so the runs of a merged PR carry an empty list.
        const merged = new URL(url).searchParams.get('head_sha');
        const pulls = merged ? { pull_requests: [] } : {};
        return jsonResponse({
          workflow_runs: [
            makeRun({ id: 203, conclusion: 'cancelled', ...pulls }), // superseded: it handed nothing on
            makeRun({ id: 202, conclusion: 'failure', ...pulls }), // a failed run still has the entries of the tasks that passed
            makeRun({ id: 201, conclusion: 'success', ...pulls }),
            makeRun({ id: 999 }), // current run id on PR case
          ],
        });
      }
      if (url.includes('/actions/runs/203/artifacts?')) return jsonResponse({ artifacts: [] });
      if (url.endsWith('/actions/runs/202/artifacts?name=pr-turbo-typecheck&per_page=10')) {
        return jsonResponse({
          artifacts: [{ id: 502, name: 'pr-turbo-typecheck', expired: false, size_in_bytes: zipB.length, workflow_run: { id: 202 } }],
        });
      }
      if (url.endsWith('/actions/runs/201/artifacts?name=pr-turbo-typecheck&per_page=10')) {
        return jsonResponse({
          artifacts: [{ id: 501, name: 'pr-turbo-typecheck', expired: false, size_in_bytes: zipA.length, workflow_run: { id: 201 } }],
        });
      }
      if (url.endsWith('/actions/artifacts/502/zip')) {
        return new Response(null, { status: 302, headers: { location: 'https://blob.example/502.zip' } });
      }
      if (url === 'https://blob.example/502.zip') {
        return new Response(zipB, { status: 200 });
      }
      if (url.endsWith('/actions/artifacts/501/zip')) {
        return new Response(zipA, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    // 1) pull_request run
    const prCache = join(dir, 'pr-cache');
    const prSnap = join(dir, 'pr-before.json');
    const prRes = await restorePrTurboResults({
      env: {
        GITHUB_TOKEN: 'tok',
        GITHUB_REPOSITORY: 'acme/platform',
        EVENT_NAME: 'pull_request',
        RUN_ID: '999',
        PR_NUMBER: '42',
        PR_HEAD_BRANCH: 'feat/x',
        PR_HEAD_REPO: 'acme/platform',
        PR_AUTHOR: 'alice',
        PR_AUTHOR_TYPE: 'User',
        DOCS_ONLY: 'false',
        TURBO_FORCE: 'false',
      },
      cacheDir: prCache,
      snapshotOut: prSnap,
      slot: 'typecheck',
      fetchImpl,
    });
    assert.equal(prRes.ok, true);
    assert.equal(prRes.restored, 5);
    assert.equal(prRes.runsUsed, 1);
    assert.equal(prRes.apiCalls, 4);
    assert.deepEqual(readdirSync(prCache).sort(), [
      `${hashA}-manifest.json`,
      `${hashA}-meta.json`,
      `${hashA}.tar.zst`,
      `${hashB}-meta.json`,
      `${hashB}.tar.zst`,
    ]);
    // Redirected blob download must NOT receive Authorization header.
    const blobReq = seenHeaders.find((r) => r.url === 'https://blob.example/502.zip');
    assert.equal(blobReq?.auth, null, 'redirected artifact download must strip Authorization');
    // The snapshot holds main's cache only, so this run hands on the reused PR entries too, not just its own.
    assert.deepEqual(JSON.parse(readFileSync(prSnap, 'utf8')), []);

    // 2) push to main run
    const pushCache = join(dir, 'push-cache');
    const pushRes = await restorePrTurboResults({
      env: {
        GITHUB_TOKEN: 'tok',
        GITHUB_REPOSITORY: 'acme/platform',
        EVENT_NAME: 'push',
        REF: 'refs/heads/main',
        SHA: 'a'.repeat(40),
        RUN_ID: '999',
        DOCS_ONLY: 'false',
        TURBO_FORCE: 'false',
      },
      cacheDir: pushCache,
      slot: 'typecheck',
      fetchImpl,
    });
    assert.equal(pushRes.ok, true);
    assert.equal(pushRes.restored, 5);
    assert.equal(pushRes.runsUsed, 1);
    assert.equal(pushRes.apiCalls, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses wrong repository, workflow, event, fork, bot and other PR', () => {
  const opts = {
    repo: 'acme/platform',
    workflowPath: '.github/workflows/ci.yml',
    prNumber: 42,
    headBranch: 'feat/x',
    currentRunId: 999,
    maxRuns: 3,
  };

  const valid = makeRun({ id: 500 });
  const badRuns = [
    ['wrong repository', makeRun({ id: 1, repository: { full_name: 'evil/platform' } })],
    ['wrong workflow', makeRun({ id: 2, path: '.github/workflows/other.yml' })],
    ['missing workflow path', makeRun({ id: 3, path: '' })],
    ['wrong event (push)', makeRun({ id: 4, event: 'push' })],
    ['wrong event (workflow_dispatch)', makeRun({ id: 5, event: 'workflow_dispatch' })],
    ['fork head_repository', makeRun({ id: 6, head_repository: { full_name: 'forker/platform' } })],
    ['missing head_repository', makeRun({ id: 7, head_repository: null })],
    ['bot actor type', makeRun({ id: 8, actor: { login: 'helper', type: 'Bot' } })],
    ['dependabot actor login', makeRun({ id: 9, actor: { login: 'dependabot[bot]', type: 'User' } })],
    ['bot triggering_actor', makeRun({ id: 10, triggering_actor: { login: 'renovate[bot]', type: 'Bot' } })],
    ['other PR number', makeRun({ id: 11, pull_requests: [{ number: 99 }] })],
    ['empty pull_requests', makeRun({ id: 12, pull_requests: [] })],
    ['other head_branch', makeRun({ id: 13, head_branch: 'feat/other' })],
    ['current run id', makeRun({ id: 999 })],
    ['in_progress run', makeRun({ id: 14, status: 'in_progress' })],
  ];

  for (const [label, bad] of badRuns) {
    assert.deepEqual(selectCandidateRuns([bad], opts), [], `must refuse: ${label}`);
  }
  assert.deepEqual(selectCandidateRuns([...badRuns.map(([, r]) => r), valid], opts).map((r) => r.id), [500]);

  // A push to main names the merged head commit instead: the run list of a merged PR has no pull_requests.
  const merged = { ...opts, headSha: 'c'.repeat(40) };
  assert.deepEqual(selectCandidateRuns([makeRun({ id: 21, pull_requests: [] })], merged).map((r) => r.id), [21]);
  assert.deepEqual(selectCandidateRuns([makeRun({ id: 22, head_sha: 'd'.repeat(40) })], merged), [], 'must refuse: other head commit');
  assert.deepEqual(selectCandidateRuns([makeRun({ id: 23, pull_requests: [], head_repository: { full_name: 'forker/platform' } })], merged), [], 'must refuse: fork with the same commit');

  // Push PR lookup checks
  const sha = 'a'.repeat(40);
  const prOpts = { repo: 'acme/platform', sha };
  assert.equal(selectMergedPr([makePr()], prOpts)?.number, 42);
  assert.equal(selectMergedPr([makePr({ merge_commit_sha: 'b'.repeat(40) })], prOpts), null, 'wrong merge_commit_sha');
  assert.equal(selectMergedPr([makePr({ base: { ref: 'develop', repo: { full_name: 'acme/platform' } } })], prOpts), null, 'non-main base');
  assert.equal(selectMergedPr([makePr({ base: { ref: 'main', repo: { full_name: 'other/platform' } } })], prOpts), null, 'wrong base repo');
  assert.equal(selectMergedPr([makePr({ head: { ref: 'feat/x', repo: { full_name: 'forker/platform' } } })], prOpts), null, 'fork head repo');
  assert.equal(selectMergedPr([makePr({ head: { ref: 'feat/x', sha: '', repo: { full_name: 'acme/platform' } } })], prOpts), null, 'no head commit');
  assert.equal(selectMergedPr([makePr({ user: { login: 'dependabot[bot]', type: 'Bot' } })], prOpts), null, 'bot PR author');
  assert.equal(selectMergedPr([makePr({ number: 1 }), makePr({ number: 2 })], prOpts), null, 'ambiguous multiple PRs');
});

test('refuses artifact whose workflow_run.id does not match the verified run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-turbo-art-'));
  try {
    const zip = buildZip([{ name: '0123456789abcdef.tar.zst', data: 'ok' }]);
    const fetchImpl = async (url) => {
      if (url.includes('/actions/workflows/ci.yml/runs?')) return jsonResponse({ workflow_runs: [makeRun({ id: 201 })] });
      if (url.includes('/actions/runs/201/artifacts?')) {
        return jsonResponse({
          artifacts: [
            { id: 700, name: 'pr-turbo-test-1', expired: false, size_in_bytes: zip.length, workflow_run: { id: 999999 } },
          ],
        });
      }
      return new Response(zip, { status: 200 });
    };
    const res = await restorePrTurboResults({
      env: {
        GITHUB_TOKEN: 'tok',
        GITHUB_REPOSITORY: 'acme/platform',
        EVENT_NAME: 'pull_request',
        RUN_ID: '300',
        PR_NUMBER: '42',
        PR_HEAD_BRANCH: 'feat/x',
        PR_HEAD_REPO: 'acme/platform',
        PR_AUTHOR: 'alice',
        PR_AUTHOR_TYPE: 'User',
        DOCS_ONLY: 'false',
        TURBO_FORCE: 'false',
      },
      cacheDir: join(dir, 'cache'),
      slot: 'test-1',
      fetchImpl,
    });
    assert.equal(res.restored, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses path escape, symlink, unknown name and never overwrites an existing entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-turbo-zip-'));
  const cacheDir = join(dir, 'cache');
  mkdirSync(cacheDir, { recursive: true });
  try {
    const existingName = 'aaaaaaaaaaaaaaaa.tar.zst';
    const goodName = 'bbbbbbbbbbbbbbbb.tar.zst';
    writeFileSync(join(cacheDir, existingName), 'MAIN-CACHE-ORIGINAL');

    const zip = buildZip([
      { name: existingName, data: 'PR-OVERWRITE-ATTEMPT' },
      { name: goodName, data: 'VALID-NEW-ENTRY' },
      { name: '../escape.tar.zst', data: 'evil' },
      { name: 'sub/cccccccccccccccc.tar.zst', data: 'nested' },
      { name: '/etc/passwd', data: 'abs' },
      { name: 'dddddddddddddddd.tar.zst', data: 'target', mode: 0o120777 }, // symlink
      { name: 'eeeeeeeeeeeeeeee.tar.zst', data: '', mode: 0o040755, dosAttr: 0x10 }, // directory
      { name: 'not-a-turbo-file.json', data: '{}' },
      { name: '0123456789abcdef.exe', data: 'nope' },
      { name: '0123456789abcde.tar.zst', data: 'short-hash' },
      { name: '0123456789abcdef-meta.json', data: '{"ok":true}', crc: 0xdeadbeef }, // bad CRC
    ]);

    const res = extractZipToCache(zip, cacheDir);
    assert.equal(res.written, 1);
    assert.equal(res.skippedExisting, 1);
    assert.equal(res.rejected, 9);
    assert.equal(readFileSync(join(cacheDir, existingName), 'utf8'), 'MAIN-CACHE-ORIGINAL');
    assert.equal(readFileSync(join(cacheDir, goodName), 'utf8'), 'VALID-NEW-ENTRY');
    assert.deepEqual(readdirSync(cacheDir).sort(), [existingName, goodName]);
    assert.equal(readdirSync(dir).includes('escape.tar.zst'), false);

    // Symlinked cache directory itself is refused.
    const realTarget = join(dir, 'real-target');
    mkdirSync(realTarget);
    const linkCache = join(dir, 'link-cache');
    symlinkSync(realTarget, linkCache);
    assert.throws(() => extractZipToCache(buildZip([{ name: goodName, data: 'x' }]), linkCache), /symlink/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every failure ends in run-everything (exits 0, prints one plain line, touches nothing)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-turbo-fail-'));
  try {
    const baseEnv = {
      GITHUB_TOKEN: 'tok',
      GITHUB_REPOSITORY: 'acme/platform',
      EVENT_NAME: 'pull_request',
      RUN_ID: '300',
      PR_NUMBER: '42',
      PR_HEAD_BRANCH: 'feat/x',
      PR_HEAD_REPO: 'acme/platform',
      PR_AUTHOR: 'alice',
      PR_AUTHOR_TYPE: 'User',
      DOCS_ONLY: 'false',
      TURBO_FORCE: 'false',
    };

    const cases = [
      ['API HTTP 500', async () => new Response('boom', { status: 500 })],
      ['API HTTP 403 rate limit', async () => new Response('rate limit', { status: 403 })],
      ['network throw', async () => { throw new Error('ECONNRESET'); }],
      ['corrupt JSON', async () => new Response('{bad json', { status: 200 })],
      ['expired artifact', async (url) => url.includes('/runs?')
        ? jsonResponse({ workflow_runs: [makeRun({ id: 201 })] })
        : jsonResponse({ artifacts: [{ id: 1, name: 'pr-turbo-typecheck', expired: true, size_in_bytes: 10, workflow_run: { id: 201 } }] })],
      ['corrupt zip', async (url) => {
        if (url.includes('/runs?')) return jsonResponse({ workflow_runs: [makeRun({ id: 201 })] });
        if (url.includes('/artifacts?')) return jsonResponse({ artifacts: [{ id: 1, name: 'pr-turbo-typecheck', expired: false, size_in_bytes: 10, workflow_run: { id: 201 } }] });
        return new Response('not-a-zip', { status: 200 });
      }],
    ];

    for (const [label, fetchImpl] of cases) {
      const cacheDir = join(dir, label.replace(/\W+/g, '-'));
      const res = await restorePrTurboResults({ env: baseEnv, cacheDir, slot: 'typecheck', fetchImpl });
      assert.equal(res.restored, 0, label);
    }

    // Disallowed slot (e.g. static) and cold run (TURBO_FORCE=true) make 0 API calls.
    let calls = 0;
    const countingFetch = async () => { calls += 1; return jsonResponse({}); };
    const staticRes = await restorePrTurboResults({ env: baseEnv, cacheDir: join(dir, 'static'), slot: 'static', fetchImpl: countingFetch });
    assert.equal(staticRes.restored, 0);
    assert.equal(calls, 0);

    const coldRes = await restorePrTurboResults({
      env: { ...baseEnv, TURBO_FORCE: 'true' },
      cacheDir: join(dir, 'cold'),
      slot: 'typecheck',
      fetchImpl: countingFetch,
    });
    assert.equal(coldRes.restored, 0);
    assert.equal(calls, 0);

    // CLI invocation exits 0 with one plain line even on missing token / invalid args.
    const out = execFileSync(process.execPath, [scriptPath, 'restore', '--slot', 'typecheck', '--cache-dir', join(dir, 'cli')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request', TURBO_FORCE: 'true' },
    });
    assert.equal(out.trim().split('\n').length, 1);
    assert.match(out.trim(), /^pr-turbo-results:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stage hands on only new plain Turbo cache entries, never restored, symlinks, forks, bots or cold runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-turbo-stage-'));
  try {
    const cacheDir = join(dir, 'cache');
    const outDir = join(dir, 'stage');
    const snap = join(dir, 'before.json');
    mkdirSync(cacheDir, { recursive: true });

    const restoredFile = '1111111111111111.tar.zst';
    const newTar = '2222222222222222.tar.zst';
    const newMeta = '2222222222222222-meta.json';
    const newManifest = '2222222222222222-manifest.json';
    const unknownFile = 'random.txt';
    const symFile = '3333333333333333.tar.zst';

    writeFileSync(join(cacheDir, restoredFile), 'from-main');
    writeFileSync(snap, JSON.stringify([restoredFile]));

    writeFileSync(join(cacheDir, newTar), 'new-archive');
    writeFileSync(join(cacheDir, newMeta), '{"hash":"2222222222222222"}');
    writeFileSync(join(cacheDir, newManifest), '{"version":1}');
    writeFileSync(join(cacheDir, unknownFile), 'ignore');
    symlinkSync(join(cacheDir, newTar), join(cacheDir, symFile));

    const validEnv = {
      GITHUB_REPOSITORY: 'acme/platform',
      EVENT_NAME: 'pull_request',
      PR_HEAD_REPO: 'acme/platform',
      PR_AUTHOR: 'alice',
      PR_AUTHOR_TYPE: 'User',
      DOCS_ONLY: 'false',
      TURBO_FORCE: 'false',
    };

    const res = stageNewTurboEntries({ env: validEnv, cacheDir, snapshotPath: snap, outDir, slot: 'test-2' });
    assert.equal(res.ok, true);
    assert.equal(res.staged, 3);
    assert.deepEqual(readdirSync(outDir).sort(), [newManifest, newMeta, newTar]);
    assert.equal(lstatSync(join(outDir, newTar)).isFile(), true);

    // Refused cases: fork, bot, cold run, docs-only, push event, disallowed slot, missing snapshot.
    for (const [label, envOver, slot = 'test-2', snapPath = snap] of [
      ['fork', { PR_HEAD_REPO: 'fork/platform' }],
      ['bot', { PR_AUTHOR: 'dependabot[bot]', PR_AUTHOR_TYPE: 'Bot' }],
      ['cold', { TURBO_FORCE: 'true' }],
      ['docs-only', { DOCS_ONLY: 'true' }],
      ['push', { EVENT_NAME: 'push' }],
      ['disallowed slot', {}, 'static'],
      ['missing snapshot', {}, 'test-2', join(dir, 'nope.json')],
    ]) {
      const target = join(dir, `stage-${label.replace(/\W+/g, '-')}`);
      const r = stageNewTurboEntries({ env: { ...validEnv, ...envOver }, cacheDir, snapshotPath: snapPath, outDir: target, slot });
      assert.equal(r.staged, 0, label);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
