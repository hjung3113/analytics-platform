// Reuse passed test/typecheck task hashes across PR pushes and into main's merge commit (#5083).
// Only `platform-typecheck` and `platform-test` (shards 1-4) may use this script.
// Same-repo writers can already edit ci.yml in a PR, so this list trusts same-repository writers.
//
//   node .github/scripts/passed-tasks.mjs find --slot <typecheck|test-1..4>
//   node .github/scripts/passed-tasks.mjs run  --slot <typecheck|test-1..4> [--cache-dir .turbo/cache] [--pr-dir <dir>] [--out <file>] -- <cmd...>

import { spawnSync } from 'node:child_process';
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_TASKS = new Set(['test', 'typecheck']);
export const ALLOWED_SLOT_RE = /^(?:typecheck|test-[1-4])$/;
export const MAX_LIST_BYTES = 1024 * 1024;
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const WORKFLOW_FILE = 'ci.yml';
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
const MAX_ENTRIES = 5000;
/** What is written: the newest ones, well under MAX_LIST_BYTES, so that a week of merges never makes the list unreadable. */
const KEPT_ENTRIES = 1500;
const RE = {
  repo: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
  sha: /^[0-9a-f]{40}$/,
  hash: /^[0-9a-f]{16}$/,
  taskId: /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+#(?:test|typecheck)$/,
  workers: /^(?:|[1-9][0-9]{0,2})$/,
  nodeVer: /^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/,
  os: /^[A-Za-z0-9._-]{1,64}$/,
  arch: /^[A-Za-z0-9._-]{1,32}$/,
  apTsc: /^[A-Za-z0-9._-]{0,32}$/,
};
const ROOT_KEYS = ['version', 'repository', 'prNumber', 'headSha', 'runId', 'runAttempt', 'slot', 'entries'];
const ENTRY_KEYS = ['taskId', 'task', 'hash', 'passedAt', 'runId', 'settings'];
const SETTINGS_KEYS = ['slot', 'vitestMaxWorkers', 'nodeVersion', 'os', 'arch', 'apTsc'];

const oneLine = (err) => String(err?.message ?? err).replace(/\s+/g, ' ').trim();
const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;
const hasExactKeys = (o, keys) => Boolean(o && typeof o === 'object' && !Array.isArray(o)
  && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k)));

export function artifactNameForSlot(slot) {
  if (typeof slot !== 'string' || !ALLOWED_SLOT_RE.test(slot)) throw new Error(`disallowed slot: ${String(slot)}`);
  return `passed-tasks-${slot}`;
}
export const listFileNameForSlot = (slot) => `${artifactNameForSlot(slot)}.json`;
export const taskForSlot = (slot) => { artifactNameForSlot(slot); return slot === 'typecheck' ? 'typecheck' : 'test'; };

export function isKnownHumanUser(user) {
  if (!user || typeof user !== 'object' || user.type !== 'User') return false;
  if (typeof user.login !== 'string' || !user.login) return false;
  const login = user.login.toLowerCase();
  return !login.endsWith('[bot]') && !login.includes('dependabot');
}

export function readCurrentSettings(slot, env = process.env) {
  artifactNameForSlot(slot);
  return {
    slot,
    vitestMaxWorkers: String(env.VITEST_MAX_WORKERS ?? ''),
    nodeVersion: process.version,
    os: String(env.ImageOS || env.RUNNER_OS || process.platform),
    arch: String(process.arch),
    apTsc: String(env.AP_TSC ?? ''),
  };
}

const settingsKey = (s) => SETTINGS_KEYS.map((k) => s[k]).join('\0');
const settingsEqual = (a, b) => SETTINGS_KEYS.every((k) => a[k] === b[k]);

function isValidSettings(s) {
  return hasExactKeys(s, SETTINGS_KEYS)
    && typeof s.slot === 'string' && ALLOWED_SLOT_RE.test(s.slot)
    && typeof s.vitestMaxWorkers === 'string' && RE.workers.test(s.vitestMaxWorkers)
    && typeof s.nodeVersion === 'string' && RE.nodeVer.test(s.nodeVersion)
    && typeof s.os === 'string' && RE.os.test(s.os)
    && typeof s.arch === 'string' && RE.arch.test(s.arch)
    && typeof s.apTsc === 'string' && RE.apTsc.test(s.apTsc);
}

function isValidEntry(e, expectedTask) {
  return hasExactKeys(e, ENTRY_KEYS)
    && typeof e.task === 'string' && ALLOWED_TASKS.has(e.task) && e.task === expectedTask
    && typeof e.taskId === 'string' && RE.taskId.test(e.taskId) && e.taskId.endsWith(`#${e.task}`)
    && typeof e.hash === 'string' && RE.hash.test(e.hash)
    && isPosInt(e.passedAt) && isPosInt(e.runId) && isValidSettings(e.settings);
}

function assertNotSymlink(p) {
  if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`refusing symlink: ${p}`);
}

/** Pick the unique merged same-repo non-bot PR whose merge created `sha` on `main`. */
export function selectMergedPr(pulls, { repo, sha }) {
  if (!Array.isArray(pulls) || !repo || !RE.sha.test(sha ?? '')) return null;
  const matches = pulls.filter((pr) => pr && typeof pr === 'object'
    && typeof pr.merged_at === 'string' && pr.merged_at.length > 0
    && pr.merge_commit_sha === sha
    && pr.base?.ref === 'main' && pr.base?.repo?.full_name === repo
    && pr.head?.repo?.full_name === repo
    && typeof pr.head?.ref === 'string' && pr.head.ref.length > 0
    && RE.sha.test(pr.head.sha ?? '') && isPosInt(pr.number) && isKnownHumanUser(pr.user));
  return matches.length === 1 ? matches[0] : null;
}

/** Filter workflow runs to verified completed same-repo human PR runs of ci.yml for this PR. */
export function selectCandidateRuns(runs, { repo, workflowPath = WORKFLOW_PATH, prNumber, headBranch, headSha = '', currentRunId = 0 }) {
  if (!Array.isArray(runs) || !repo || !isPosInt(prNumber) || !headBranch) return [];
  return runs.filter((run) => {
    if (!run || typeof run !== 'object' || !isPosInt(run.id) || !isPosInt(run.run_attempt)) return false;
    if (run.status !== 'completed' || (run.conclusion !== 'success' && run.conclusion !== 'failure')) return false;
    if (run.event !== 'pull_request' || run.path !== workflowPath) return false;
    if (run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return false;
    if (run.head_branch !== headBranch || !RE.sha.test(run.head_sha ?? '')) return false;
    if (!isKnownHumanUser(run.actor)) return false;
    if (Object.hasOwn(run, 'triggering_actor') && !isKnownHumanUser(run.triggering_actor)) return false;
    const prs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
    if (headSha) {
      return run.head_sha === headSha && (prs.length === 0 || prs.some((p) => Number(p?.number) === prNumber));
    }
    return isPosInt(currentRunId) && run.id < currentRunId && prs.some((p) => Number(p?.number) === prNumber);
  }).sort((a, b) => b.id - a.id);
}

/** Find the newest eligible PR run (at most 1 API call on pull_request, 2 on push to main). */
export async function findPassedRun({
  slot, env = process.env, fetchImpl = globalThis.fetch, now = () => Date.now(),
  totalTimeoutMs = 20_000, requestTimeoutMs = 10_000,
} = {}) {
  const startedAt = now();
  let apiCalls = 0;
  const finish = (res) => ({ ...res, apiCalls });
  try {
    if (env.DOCS_ONLY === 'true') return finish({ ok: true, run: null, reason: 'skipped (docs-only)' });
    if (env.TURBO_FORCE === 'true') return finish({ ok: true, run: null, reason: 'skipped (cold run)' });
    artifactNameForSlot(slot);
    const repo = env.GITHUB_REPOSITORY || '';
    const token = env.GITHUB_TOKEN || '';
    const eventName = env.EVENT_NAME || env.GITHUB_EVENT_NAME || '';
    const currentRunId = Number(env.RUN_ID || env.GITHUB_RUN_ID || 0);
    if (!repo || !token) return finish({ ok: false, run: null, reason: 'missing repo or token' });
    if (eventName !== 'pull_request' && eventName !== 'push') {
      return finish({ ok: true, run: null, reason: `skipped (event ${eventName || 'unknown'})` });
    }

    const fetchJson = async (url) => {
      const budget = Math.min(requestTimeoutMs, Math.max(0, totalTimeoutMs - (now() - startedAt)));
      if (budget < 200) throw new Error('time budget exceeded');
      apiCalls += 1;
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(budget),
      });
      if (!res.ok) throw new Error(`API HTTP ${res.status}`);
      return res.json();
    };

    let prNumber = 0;
    let headBranch = '';
    let headSha = '';
    if (eventName === 'pull_request') {
      prNumber = Number(env.PR_NUMBER || 0);
      headBranch = env.PR_HEAD_BRANCH || '';
      if (!isPosInt(prNumber) || !headBranch) return finish({ ok: false, run: null, reason: 'missing PR metadata' });
      if (env.PR_HEAD_REPO !== repo) return finish({ ok: true, run: null, reason: 'skipped (fork PR)' });
      if (!isKnownHumanUser({ login: env.PR_AUTHOR, type: env.PR_AUTHOR_TYPE })) {
        return finish({ ok: true, run: null, reason: 'skipped (bot or unknown PR author)' });
      }
    } else {
      const ref = env.REF || env.GITHUB_REF || '';
      const sha = env.SHA || env.GITHUB_SHA || '';
      if (ref !== 'refs/heads/main' || !RE.sha.test(sha)) return finish({ ok: true, run: null, reason: 'skipped (non-main push)' });
      const pr = selectMergedPr(await fetchJson(`https://api.github.com/repos/${repo}/commits/${sha}/pulls?per_page=10`), { repo, sha });
      if (!pr) return finish({ ok: true, run: null, reason: 'no verified merged PR for commit' });
      ({ number: prNumber, head: { ref: headBranch, sha: headSha } } = pr);
    }

    const runsUrl = `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=pull_request&branch=${encodeURIComponent(headBranch)}${headSha ? `&head_sha=${headSha}` : ''}&per_page=10`;
    const runs = selectCandidateRuns((await fetchJson(runsUrl))?.workflow_runs, { repo, prNumber, headBranch, headSha, currentRunId });
    if (runs.length === 0) return finish({ ok: true, run: null, reason: `no earlier PR #${prNumber} runs` });
    const chosen = runs[0];
    return finish({
      ok: true,
      run: { id: chosen.id, runAttempt: chosen.run_attempt, headSha: chosen.head_sha, prNumber },
      reason: `selected PR #${prNumber} run ${chosen.id} (attempt ${chosen.run_attempt})`,
    });
  } catch (err) {
    return finish({ ok: false, run: null, reason: `${oneLine(err)} (running everything)` });
  }
}

/** Strictly validate a passed-tasks list file; one bad field refuses the entire file. */
export function readPassedList(filePath, { slot, expected = {}, allowNullPr = false, now = () => Date.now() } = {}) {
  try {
    if (basename(filePath) !== listFileNameForSlot(slot)) return { ok: false, entries: [], reason: `unexpected file name ${basename(filePath)}` };
    assertNotSymlink(dirname(resolve(filePath)));
    if (!existsSync(filePath)) return { ok: false, entries: [], reason: 'file not found' };
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_LIST_BYTES) {
      return { ok: false, entries: [], reason: `invalid file or size (${st.size})` };
    }
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!hasExactKeys(data, ROOT_KEYS) || data.version !== 1) return { ok: false, entries: [], reason: 'invalid root schema' };
    if (typeof data.repository !== 'string' || !RE.repo.test(data.repository)) return { ok: false, entries: [], reason: 'invalid repository' };
    if (!(isPosInt(data.prNumber) || (allowNullPr && data.prNumber === null))) return { ok: false, entries: [], reason: 'invalid prNumber' };
    if (typeof data.headSha !== 'string' || !RE.sha.test(data.headSha) || !isPosInt(data.runId) || !isPosInt(data.runAttempt)) {
      return { ok: false, entries: [], reason: 'invalid run identity' };
    }
    if (data.slot !== slot) return { ok: false, entries: [], reason: 'slot mismatch' };
    for (const key of ['repository', 'prNumber', 'headSha', 'runId', 'runAttempt']) {
      if (expected[key] != null && expected[key] !== '' && data[key] !== expected[key]) {
        return { ok: false, entries: [], reason: `${key} mismatch` };
      }
    }
    if (!Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES) return { ok: false, entries: [], reason: 'invalid entries array' };
    const expectedTask = taskForSlot(slot);
    if (!data.entries.every((e) => isValidEntry(e, expectedTask))) return { ok: false, entries: [], reason: 'invalid entry field' };
    const cutoff = now() - MAX_AGE_MS;
    const maxFuture = now() + 5 * 60 * 1000;
    const fresh = data.entries.filter((e) => e.passedAt >= cutoff && e.passedAt <= maxFuture);
    return { ok: true, entries: fresh, reason: `loaded ${fresh.length} valid entries` };
  } catch (err) {
    return { ok: false, entries: [], reason: oneLine(err) };
  }
}

function writePassedList(outFile, payload) {
  if (!outFile) return;
  const resolved = resolve(outFile);
  assertNotSymlink(dirname(resolved));
  mkdirSync(dirname(resolved), { recursive: true });
  assertNotSymlink(resolved);
  const body = `${JSON.stringify(payload)}\n`;
  if (Buffer.byteLength(body, 'utf8') > MAX_LIST_BYTES) return;
  const tmp = `${resolved}.tmp-${process.pid}`;
  writeFileSync(tmp, body, 'utf8');
  try { renameSync(tmp, resolved); } catch (err) { try { unlinkSync(tmp); } catch { /* ignore */ } throw err; }
}

function extractTurboInvocation(command, slot) {
  const task = taskForSlot(slot);
  if (!Array.isArray(command) || command.length < 2) return null;
  if (command[0] === 'pnpm' && command[1] === task) return { bin: 'pnpm', prefix: ['exec', 'turbo', 'run', task], args: command.slice(2), task };
  const runIdx = command.indexOf('run');
  if (runIdx >= 1 && command[runIdx + 1] === task) return { bin: command[0], prefix: command.slice(1, runIdx + 2), args: command.slice(runIdx + 2), task };
  return null;
}

function stripFilterArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--filter') { i += 1; continue; }
    if (!args[i].startsWith('--filter=')) out.push(args[i]);
  }
  return out;
}

function shouldBypass(env) {
  if (env.DOCS_ONLY === 'true') return 'docs-only';
  if (env.TURBO_FORCE === 'true') return 'cold run';
  const ev = env.EVENT_NAME || env.GITHUB_EVENT_NAME || '';
  if (ev === 'workflow_dispatch') return 'manual run';
  if (ev && ev !== 'pull_request' && ev !== 'push') return `event ${ev}`;
  if (ev === 'push' && (env.REF || env.GITHUB_REF || '') !== 'refs/heads/main') return 'non-main push';
  if (ev === 'pull_request') {
    if (!env.GITHUB_REPOSITORY || env.PR_HEAD_REPO !== env.GITHUB_REPOSITORY) return 'fork PR';
    if (!isKnownHumanUser({ login: env.PR_AUTHOR, type: env.PR_AUTHOR_TYPE })) return 'bot or unknown PR author';
  }
  return '';
}

function mergeEntries(existing, added, nowMs) {
  const cutoff = nowMs - MAX_AGE_MS;
  const byKey = new Map();
  for (const e of [...existing, ...added]) {
    if (e.passedAt < cutoff) continue;
    const k = `${e.taskId}\0${e.hash}\0${settingsKey(e.settings)}`;
    const prev = byKey.get(k);
    if (!prev || e.passedAt >= prev.passedAt) byKey.set(k, e);
  }
  return [...byKey.values()].sort((a, b) => b.passedAt - a.passedAt).slice(0, KEPT_ENTRIES);
}

function buildMetadata(slot, env) {
  const repo = env.GITHUB_REPOSITORY || '';
  const ev = env.EVENT_NAME || env.GITHUB_EVENT_NAME || '';
  const headSha = env.PR_HEAD_SHA || env.SHA || env.GITHUB_SHA || '';
  const runId = Number(env.RUN_ID || env.GITHUB_RUN_ID || 0);
  const runAttempt = Number(env.RUN_ATTEMPT || env.GITHUB_RUN_ATTEMPT || 1);
  const prNumber = ev === 'pull_request' ? Number(env.PR_NUMBER || 0) : null;
  if (!RE.repo.test(repo) || !RE.sha.test(headSha) || !isPosInt(runId) || !isPosInt(runAttempt)) return null;
  if (ev === 'pull_request' && !isPosInt(prNumber)) return null;
  return { version: 1, repository: repo, prNumber, headSha, runId, runAttempt, slot };
}

export function runWithPassedTasks({
  cwd = process.cwd(), slot, command, cacheDir = '.turbo/cache', prDir = '', outFile = '',
  env = process.env, now = () => Date.now(), log = (line) => console.log(line),
} = {}) {
  const runExact = () => spawnSync(command[0], command.slice(1), { cwd, env, stdio: 'inherit' }).status ?? 1;
  const bypassReason = shouldBypass(env);
  if (bypassReason) {
    log(`passed-tasks: skipped (${bypassReason}); running full command`);
    return { exitCode: runExact(), bypassed: true, skipped: [], ran: 0 };
  }
  const turbo = extractTurboInvocation(command, slot);
  if (!turbo) {
    log('passed-tasks: unrecognized command; running full command');
    return { exitCode: runExact(), bypassed: true, skipped: [], ran: 0 };
  }

  const currentSettings = readCurrentSettings(slot, env);
  const repo = env.GITHUB_REPOSITORY || '';
  const loaded = [];
  const mainListPath = resolve(cwd, cacheDir, listFileNameForSlot(slot));
  if (existsSync(mainListPath)) {
    const r = readPassedList(mainListPath, { slot, expected: { repository: repo }, allowNullPr: true, now });
    if (r.ok) loaded.push(...r.entries); else log(`passed-tasks: main list refused (${r.reason})`);
  }
  const expectedRunId = Number(env.PASSED_EXPECTED_RUN_ID || 0);
  if (prDir && isPosInt(expectedRunId)) {
    const prListPath = resolve(cwd, prDir, listFileNameForSlot(slot));
    if (existsSync(prListPath)) {
      const r = readPassedList(prListPath, {
        slot,
        expected: {
          repository: repo, prNumber: Number(env.PASSED_EXPECTED_PR_NUMBER || 0),
          headSha: env.PASSED_EXPECTED_HEAD_SHA || '', runId: expectedRunId,
          runAttempt: Number(env.PASSED_EXPECTED_RUN_ATTEMPT || 0),
        },
        allowNullPr: false,
        now,
      });
      if (r.ok) loaded.push(...r.entries); else log(`passed-tasks: PR list refused (${r.reason})`);
    }
  }

  const dryRes = spawnSync(turbo.bin, [...turbo.prefix, ...turbo.args, '--dry=json'], { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  let planned;
  try {
    if (dryRes.status !== 0) throw new Error(`turbo dry-run exited ${dryRes.status}`);
    const plan = JSON.parse(dryRes.stdout);
    if (!Array.isArray(plan?.tasks)) throw new Error('missing tasks in dry-run JSON');
    planned = plan.tasks.filter((t) => t?.task === turbo.task && t.command !== '<NONEXISTENT>');
    // A task that is left out here would be neither skipped nor run, and the step would still be green.
    if (planned.length === 0) throw new Error(`no ${turbo.task} task in the plan`);
    const odd = planned.find((t) => !t.command || typeof t.package !== 'string' || typeof t.taskId !== 'string' || !RE.hash.test(t.hash ?? ''));
    if (odd) throw new Error(`unreadable task ${odd.taskId ?? odd.package ?? ''}`);
  } catch (err) {
    log(`passed-tasks: planning failed (${oneLine(err)}); running full command`);
    return { exitCode: runExact(), bypassed: false, skipped: [], ran: 0 };
  }

  const skipped = [];
  const toRun = [];
  for (const t of planned) {
    const match = loaded.find((e) => e.task === t.task && e.taskId === t.taskId && e.hash === t.hash && settingsEqual(e.settings, currentSettings));
    if (match) skipped.push({ taskId: t.taskId, hash: t.hash, runId: match.runId }); else toRun.push(t);
  }
  for (const s of skipped) log(`passed-tasks: skip ${s.taskId} (hash=${s.hash}, passed in run ${s.runId})`);
  log(`passed-tasks: ${skipped.length} skipped, ${toRun.length} to run`);

  const meta = buildMetadata(slot, env);
  if (toRun.length === 0) {
    log('passed-tasks: nothing left to run');
    if (outFile && meta) {
      try { writePassedList(outFile, { ...meta, entries: mergeEntries(loaded, [], now()) }); }
      catch (err) { log(`passed-tasks: failed writing list (${oneLine(err)})`); }
    }
    return { exitCode: 0, bypassed: false, skipped, ran: 0 };
  }

  const runsDir = resolve(cwd, '.turbo/runs');
  const beforeRuns = new Set(existsSync(runsDir) ? readdirSync(runsDir).filter((f) => f.endsWith('.json')) : []);
  const runArgs = skipped.length > 0
    ? [...stripFilterArgs(turbo.args), ...[...new Set(toRun.map((t) => t.package))].map((p) => `--filter=${p}`), '--summarize']
    : [...turbo.args, '--summarize'];
  const exitCode = spawnSync(turbo.bin, [...turbo.prefix, ...runArgs], { cwd, env, stdio: 'inherit' }).status ?? 1;

  if (outFile && meta) {
    try {
      const afterRuns = existsSync(runsDir) ? readdirSync(runsDir).filter((f) => f.endsWith('.json') && !beforeRuns.has(f)) : [];
      if (afterRuns.length !== 1) throw new Error(`expected 1 new summary file, found ${afterRuns.length}`);
      const summary = JSON.parse(readFileSync(join(runsDir, afterRuns[0]), 'utf8'));
      if (!Array.isArray(summary?.tasks)) throw new Error('missing tasks in summary');
      const stamp = now();
      const newlyPassed = summary.tasks
        .filter((st) => st && ALLOWED_TASKS.has(st.task) && st.task === turbo.task && st.command && st.command !== '<NONEXISTENT>'
          && RE.taskId.test(st.taskId ?? '') && RE.hash.test(st.hash ?? '')
          && (st.execution?.exitCode === 0 || st.cache?.status === 'HIT'))
        .map((st) => ({ taskId: st.taskId, task: st.task, hash: st.hash, passedAt: stamp, runId: meta.runId, settings: currentSettings }));
      writePassedList(outFile, { ...meta, entries: mergeEntries(loaded, newlyPassed, stamp) });
    } catch (err) {
      log(`passed-tasks: summary unusable (${oneLine(err)}); writing no list`);
    }
  }
  return { exitCode, bypassed: false, skipped, ran: toRun.length };
}

function parseCli(argv) {
  const sepIdx = argv.indexOf('--');
  const head = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
  const opts = {};
  for (let i = 1; i < head.length; i += 1) {
    if (head[i].startsWith('--') && i + 1 < head.length) { opts[head[i].slice(2)] = head[i + 1]; i += 1; }
  }
  return { cmd: head[0] || '', opts, command: sepIdx >= 0 ? argv.slice(sepIdx + 1) : [] };
}

async function main() {
  const { cmd, opts, command } = parseCli(process.argv.slice(2));
  if (cmd === 'find') {
    const res = await findPassedRun({ slot: opts.slot, env: process.env });
    console.log(`passed-tasks: ${res.reason}`);
    if (res.ok && res.run && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, [
        `run_id=${res.run.id}`, `run_attempt=${res.run.runAttempt}`,
        `head_sha=${res.run.headSha}`, `pr_number=${res.run.prNumber}`,
        `artifact_name=${artifactNameForSlot(opts.slot)}`,
      ].join('\n') + '\n', 'utf8');
    }
    return;
  }
  if (cmd === 'run') {
    process.exit(runWithPassedTasks({
      slot: opts.slot, command, cacheDir: opts['cache-dir'] || '.turbo/cache',
      prDir: opts['pr-dir'] ?? process.env.PASSED_PR_DIR ?? '',
      outFile: opts.out ?? process.env.PASSED_OUT_FILE ?? '', env: process.env,
    }).exitCode);
  }
  console.log(`passed-tasks: unknown command "${cmd}"`);
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
