// Reuse Turbo test/typecheck cache entries across pushes of a PR and into main's merge commit (#5083).
// Only `platform-typecheck` and `platform-test` (shards 1-4) may use this script.
// Every error or refusal prints one plain line, exits 0, and leaves the job to run everything.
//
//   node .github/scripts/pr-turbo-results.mjs restore --slot <typecheck|test-1..4> [--cache-dir .turbo/cache] [--snapshot-out <path>]
//   node .github/scripts/pr-turbo-results.mjs stage   --slot <typecheck|test-1..4> --snapshot <path> --out <dir> [--cache-dir .turbo/cache]

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';

export const TURBO_CACHE_FILE_RE = /^[0-9a-f]{16}(?:\.tar\.(?:zst|gz)|-(?:meta|manifest)\.json)$/;
export const ALLOWED_SLOT_RE = /^(?:typecheck|test-[1-4])$/;
const WORKFLOW_FILE = 'ci.yml';
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
const DEFAULT_MAX_RUNS = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 10000;
const DEFAULT_TOTAL_TIMEOUT_MS = 15000;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_EXTRACT_BYTES = 256 * 1024 * 1024;

function oneLine(err) {
  return String(err?.message ?? err).replace(/\s+/g, ' ').trim();
}

export function artifactNameForSlot(slot) {
  if (typeof slot !== 'string' || !ALLOWED_SLOT_RE.test(slot)) {
    throw new Error(`disallowed slot: ${String(slot)}`);
  }
  return `pr-turbo-${slot}`;
}

export function isBotUser(user) {
  if (!user || typeof user !== 'object') return false;
  if (String(user.type ?? '').toLowerCase() === 'bot') return true;
  const login = String(user.login ?? '').toLowerCase();
  return login.endsWith('[bot]') || login.includes('dependabot');
}

/** Pick the unique merged same-repo non-bot PR whose merge created `sha` on `main`. */
export function selectMergedPr(pulls, { repo, sha }) {
  if (!Array.isArray(pulls) || !repo || !sha) return null;
  const matches = pulls.filter((pr) => {
    if (!pr || typeof pr !== 'object') return false;
    if (pr.merge_commit_sha !== sha) return false;
    if (pr.base?.ref !== 'main') return false;
    if (pr.base?.repo?.full_name !== repo) return false;
    if (pr.head?.repo?.full_name !== repo) return false;
    if (typeof pr.head?.ref !== 'string' || pr.head.ref.length === 0) return false;
    if (!/^[0-9a-f]{40}$/.test(pr.head.sha ?? '')) return false;
    if (!Number.isSafeInteger(pr.number) || pr.number <= 0) return false;
    if (!pr.user || isBotUser(pr.user)) return false;
    return true;
  });
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Filter workflow runs to verified completed same-repo non-bot PR runs of ci.yml for this exact PR.
 * GitHub lists only OPEN pull requests on a run, so the runs of a merged PR are matched by the merged head commit (`headSha`).
 */
export function selectCandidateRuns(
  runs,
  { repo, workflowPath = WORKFLOW_PATH, prNumber, headBranch, headSha = '', currentRunId, maxRuns = DEFAULT_MAX_RUNS },
) {
  if (!Array.isArray(runs) || !repo || !prNumber || !headBranch) return [];
  const valid = runs.filter((run) => {
    if (!run || typeof run !== 'object') return false;
    if (!Number.isSafeInteger(run.id) || run.id <= 0) return false;
    if (currentRunId && Number(run.id) === Number(currentRunId)) return false;
    if (run.status !== 'completed') return false;
    if (run.event !== 'pull_request') return false;
    if (run.path !== workflowPath) return false;
    if (run.repository?.full_name !== repo) return false;
    if (run.head_repository?.full_name !== repo) return false;
    if (run.head_branch !== headBranch) return false;
    if (isBotUser(run.actor) || isBotUser(run.triggering_actor)) return false;
    if (headSha) return run.head_sha === headSha;
    if (!Array.isArray(run.pull_requests) || !run.pull_requests.some((p) => Number(p?.number) === Number(prNumber))) {
      return false;
    }
    return true;
  });
  valid.sort((a, b) => b.id - a.id);
  return valid.slice(0, maxRuns);
}

function assertNotSymlinkDir(dirPath) {
  if (existsSync(dirPath)) {
    const st = lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`refusing non-directory or symlink cache path: ${dirPath}`);
    }
  }
}

function listRegularTurboFiles(cacheDir) {
  if (!existsSync(cacheDir)) return [];
  assertNotSymlinkDir(cacheDir);
  const names = [];
  for (const name of readdirSync(cacheDir)) {
    if (!TURBO_CACHE_FILE_RE.test(name)) continue;
    const st = lstatSync(join(cacheDir, name));
    if (st.isFile() && !st.isSymbolicLink()) names.push(name);
  }
  names.sort();
  return names;
}

function writeSnapshot(cacheDir, snapshotOut) {
  if (!snapshotOut) return;
  const files = listRegularTurboFiles(cacheDir);
  mkdirSync(dirname(resolve(snapshotOut)), { recursive: true });
  writeFileSync(snapshotOut, JSON.stringify(files), 'utf8');
}

function findEocd(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

/**
 * Extract only plain Turbo cache files from a ZIP buffer into `cacheDir`.
 * Refuses path escape, symlinks, directories, unknown names, bad CRCs and zip bombs.
 * Never overwrites an existing entry in `cacheDir`.
 */
export function extractZipToCache(
  zipInput,
  cacheDir,
  { maxFileBytes = MAX_ENTRY_BYTES, maxTotalBytes = MAX_TOTAL_EXTRACT_BYTES } = {},
) {
  const buf = Buffer.isBuffer(zipInput) ? zipInput : Buffer.from(zipInput);
  if (buf.length < 22) throw new Error('invalid zip: too short');

  const resolvedDir = resolve(cacheDir);
  assertNotSymlinkDir(resolvedDir);
  mkdirSync(resolvedDir, { recursive: true });

  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('invalid zip: missing EOCD');

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('unsupported zip64 archive');
  }
  if (cdOffset + cdSize > eocd) throw new Error('invalid zip: central directory out of bounds');

  let cursor = cdOffset;
  let written = 0;
  let skippedExisting = 0;
  let rejected = 0;
  let totalBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('invalid zip: bad central directory header');
    }
    const versionMadeBy = buf.readUInt16LE(cursor + 4);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('invalid zip: entry metadata out of bounds');
    }
    const name = buf.subarray(cursor + 46, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    // Validate filename: flat plain Turbo cache file name only, no separators, no traversal, no NUL.
    if (
      name.includes('/')
      || name.includes('\\')
      || name.includes('\0')
      || name.includes('..')
      || !TURBO_CACHE_FILE_RE.test(name)
    ) {
      rejected += 1;
      continue;
    }

    // Refuse symlinks, directories, or any non-regular POSIX file mode, and MS-DOS directories.
    const dosDir = (externalAttr & 0x10) !== 0;
    const hostOs = versionMadeBy >> 8;
    const posixType = (externalAttr >>> 16) & 0o170000;
    if (dosDir || (hostOs === 3 && posixType !== 0 && posixType !== 0o100000) || (posixType === 0o120000)) {
      rejected += 1;
      continue;
    }

    if (
      (method !== 0 && method !== 8)
      || uncompSize > maxFileBytes
      || totalBytes + uncompSize > maxTotalBytes
    ) {
      rejected += 1;
      continue;
    }

    // Defense-in-depth path containment check.
    const dest = resolve(resolvedDir, name);
    if (!dest.startsWith(`${resolvedDir}${sep}`)) {
      rejected += 1;
      continue;
    }

    if (existsSync(dest)) {
      skippedExisting += 1;
      continue;
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      rejected += 1;
      continue;
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      rejected += 1;
      continue;
    }

    let content;
    try {
      const slice = buf.subarray(dataStart, dataEnd);
      content = method === 0 ? slice : inflateRawSync(slice, { maxOutputLength: maxFileBytes });
    } catch {
      rejected += 1;
      continue;
    }

    if (content.length !== uncompSize || (crc32(content) >>> 0) !== expectedCrc) {
      rejected += 1;
      continue;
    }

    try {
      writeFileSync(dest, content, { flag: 'wx', mode: 0o644 });
      written += 1;
      totalBytes += content.length;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        skippedExisting += 1;
      } else {
        try { unlinkSync(dest); } catch { /* ignore */ }
        rejected += 1;
      }
    }
  }

  return { written, skippedExisting, rejected };
}

export async function restorePrTurboResults({
  env = process.env,
  cacheDir = '.turbo/cache',
  snapshotOut = '',
  slot,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  downloadTimeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  maxRuns = DEFAULT_MAX_RUNS,
} = {}) {
  const startedAt = now();
  let apiCalls = 0;

  const finish = (result) => ({ ...result, apiCalls });

  // Before the PR's entries are added: what is not from main is handed on, so the newest run holds all results of its PR.
  try {
    writeSnapshot(cacheDir, snapshotOut);
  } catch {
    // Without a snapshot the stage step hands nothing on.
  }

  try {
    if (env.DOCS_ONLY === 'true') return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'skipped (docs-only)' });
    if (env.TURBO_FORCE === 'true') return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'skipped (cold run)' });

    const artifactName = artifactNameForSlot(slot);
    const repo = env.GITHUB_REPOSITORY || '';
    const token = env.GITHUB_TOKEN || '';
    const eventName = env.EVENT_NAME || env.GITHUB_EVENT_NAME || '';
    const currentRunId = Number(env.RUN_ID || env.GITHUB_RUN_ID || 0);

    if (!repo || !token) return finish({ ok: false, restored: 0, runsUsed: 0, reason: 'missing repo or token' });
    if (eventName !== 'pull_request' && eventName !== 'push') {
      return finish({ ok: true, restored: 0, runsUsed: 0, reason: `skipped (event ${eventName || 'unknown'})` });
    }

    const remainingMs = () => Math.max(0, totalTimeoutMs - (now() - startedAt));
    const apiHeaders = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };

    const fetchJson = async (url) => {
      const budget = Math.min(requestTimeoutMs, remainingMs());
      if (budget < 200) throw new Error('time budget exceeded');
      apiCalls += 1;
      const res = await fetchImpl(url, { headers: apiHeaders, signal: AbortSignal.timeout(budget) });
      if (!res.ok) throw new Error(`API HTTP ${res.status}`);
      return res.json();
    };

    const fetchArtifactZip = async (url) => {
      const budget = Math.min(downloadTimeoutMs, remainingMs());
      if (budget < 200) throw new Error('time budget exceeded');
      apiCalls += 1;
      const res = await fetchImpl(url, { headers: apiHeaders, redirect: 'manual', signal: AbortSignal.timeout(budget) });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location') || '';
        if (!location.startsWith('https://')) throw new Error('invalid artifact redirect');
        const dlBudget = Math.min(downloadTimeoutMs, remainingMs());
        if (dlBudget < 200) throw new Error('time budget exceeded');
        // Strip Authorization header on redirect to blob storage.
        const blobRes = await fetchImpl(location, { signal: AbortSignal.timeout(dlBudget) });
        if (!blobRes.ok) throw new Error(`artifact download HTTP ${blobRes.status}`);
        return Buffer.from(await blobRes.arrayBuffer());
      }
      if (!res.ok) throw new Error(`artifact API HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };

    let prNumber = 0;
    let headBranch = '';
    let headSha = '';

    if (eventName === 'pull_request') {
      prNumber = Number(env.PR_NUMBER || 0);
      headBranch = env.PR_HEAD_BRANCH || '';
      const headRepo = env.PR_HEAD_REPO || '';
      if (!prNumber || !headBranch) return finish({ ok: false, restored: 0, runsUsed: 0, reason: 'missing PR metadata' });
      if (headRepo !== repo) return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'skipped (fork PR)' });
      if (isBotUser({ login: env.PR_AUTHOR, type: env.PR_AUTHOR_TYPE })) {
        return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'skipped (bot author)' });
      }
    } else {
      const ref = env.REF || env.GITHUB_REF || '';
      const sha = env.SHA || env.GITHUB_SHA || '';
      if (ref !== 'refs/heads/main' || !/^[0-9a-f]{40}$/.test(sha)) {
        return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'skipped (non-main push)' });
      }
      const pulls = await fetchJson(`https://api.github.com/repos/${repo}/commits/${sha}/pulls?per_page=10`);
      const pr = selectMergedPr(pulls, { repo, sha });
      if (!pr) return finish({ ok: true, restored: 0, runsUsed: 0, reason: 'no verified merged PR for commit' });
      prNumber = pr.number;
      headBranch = pr.head.ref;
      headSha = pr.head.sha;
    }

    const runsUrl = `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=pull_request&branch=${encodeURIComponent(headBranch)}${headSha ? `&head_sha=${headSha}` : ''}&per_page=10`;
    const runsBody = await fetchJson(runsUrl);
    const runs = selectCandidateRuns(runsBody?.workflow_runs, {
      repo,
      workflowPath: WORKFLOW_PATH,
      prNumber,
      headBranch,
      headSha,
      currentRunId,
      maxRuns,
    });

    if (runs.length === 0) {
      return finish({ ok: true, restored: 0, runsUsed: 0, reason: `no earlier PR #${prNumber} runs` });
    }

    let restored = 0;
    let runsUsed = 0;

    for (const run of runs) {
      if (remainingMs() < 500) break;
      const artUrl = `https://api.github.com/repos/${repo}/actions/runs/${run.id}/artifacts?name=${encodeURIComponent(artifactName)}&per_page=10`;
      const artBody = await fetchJson(artUrl);
      const artifact = (Array.isArray(artBody?.artifacts) ? artBody.artifacts : []).find(
        (a) => a
          && a.name === artifactName
          && !a.expired
          && Number(a.workflow_run?.id) === run.id
          && Number(a.size_in_bytes) > 0
          && Number(a.size_in_bytes) <= MAX_ARTIFACT_BYTES,
      );
      if (!artifact) continue;

      const zipBuf = await fetchArtifactZip(`https://api.github.com/repos/${repo}/actions/artifacts/${artifact.id}/zip`);
      const extracted = extractZipToCache(zipBuf, cacheDir);
      restored += extracted.written;
      runsUsed += 1;
      break; // the newest run that handed something on also holds what it reused from earlier runs
    }

    return finish({
      ok: true,
      restored,
      runsUsed,
      reason: `restored ${restored} file(s) from ${runsUsed} run(s) of PR #${prNumber}`,
    });
  } catch (err) {
    return finish({ ok: false, restored: 0, runsUsed: 0, reason: `${oneLine(err)} (running everything)` });
  }
}

export function stageNewTurboEntries({
  env = process.env,
  cacheDir = '.turbo/cache',
  snapshotPath,
  outDir,
  slot,
} = {}) {
  try {
    if (env.DOCS_ONLY === 'true') return { ok: true, staged: 0, reason: 'skipped (docs-only)' };
    if (env.TURBO_FORCE === 'true') return { ok: true, staged: 0, reason: 'skipped (cold run)' };

    artifactNameForSlot(slot);
    const repo = env.GITHUB_REPOSITORY || '';
    const eventName = env.EVENT_NAME || env.GITHUB_EVENT_NAME || '';
    if (eventName !== 'pull_request') return { ok: true, staged: 0, reason: `skipped (event ${eventName || 'unknown'})` };
    if (!repo || env.PR_HEAD_REPO !== repo) return { ok: true, staged: 0, reason: 'skipped (fork PR)' };
    if (isBotUser({ login: env.PR_AUTHOR, type: env.PR_AUTHOR_TYPE })) {
      return { ok: true, staged: 0, reason: 'skipped (bot author)' };
    }
    if (!snapshotPath || !existsSync(snapshotPath)) {
      return { ok: false, staged: 0, reason: 'missing pre-run snapshot (skipping upload)' };
    }

    const parsed = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    if (!Array.isArray(parsed)) return { ok: false, staged: 0, reason: 'invalid pre-run snapshot (skipping upload)' };
    const before = new Set(parsed);

    const current = listRegularTurboFiles(cacheDir);
    const added = current.filter((name) => !before.has(name));
    if (added.length === 0) return { ok: true, staged: 0, reason: 'no new cache entries to hand on' };

    mkdirSync(outDir, { recursive: true });
    let staged = 0;
    for (const name of added) {
      const src = join(cacheDir, name);
      const st = lstatSync(src);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      copyFileSync(src, join(outDir, name));
      staged += 1;
    }

    return { ok: true, staged, reason: `staged ${staged} new cache file(s)` };
  } catch (err) {
    return { ok: false, staged: 0, reason: `${oneLine(err)} (skipping upload)` };
  }
}

function parseArgs(argv) {
  const cmd = argv[0] || '';
  const opts = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--') && i + 1 < argv.length) {
      opts[arg.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return { cmd, opts };
}

async function main() {
  try {
    const { cmd, opts } = parseArgs(process.argv.slice(2));
    if (cmd === 'restore') {
      const res = await restorePrTurboResults({
        env: process.env,
        slot: opts.slot,
        cacheDir: opts['cache-dir'] || '.turbo/cache',
        snapshotOut: opts['snapshot-out'] || '',
      });
      console.log(`pr-turbo-results: ${res.reason}`);
      return;
    }
    if (cmd === 'stage') {
      const res = stageNewTurboEntries({
        env: process.env,
        slot: opts.slot,
        cacheDir: opts['cache-dir'] || '.turbo/cache',
        snapshotPath: opts.snapshot || '',
        outDir: opts.out || '',
      });
      console.log(`pr-turbo-results: ${res.reason}`);
      return;
    }
    console.log(`pr-turbo-results: unknown command "${cmd}" (running everything)`);
  } catch (err) {
    console.log(`pr-turbo-results: ${oneLine(err)} (running everything)`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
