#!/usr/bin/env node
// Paired fault replay: runs candidate (new) first and base (old) only where it can change a verdict,
// in disposable detached worktrees, using Vitest's Node API with structured reporter evidence.
//
// Guarantees:
//   - Refuses a dirty tree, manifest/baseCommit mismatch, self-pair (base === candidate), and target drift.
//   - Validates all inputs and --out (untracked, non-aliased) before writing; atomic write; removes nothing up front.
//   - Uses the package's native Vitest config, script prefix, flags, and preSteps without overriding `include`.
//   - Identifies modules and witnesses by (project, file, case), including `test.projects` packages;
//     duplicate (project, file, name) case ids are refused because they cannot be distinguished.
//   - Single witness rule (used by both old-side skip and verdict): a witness is a case id whose own
//     test body failed with an assertion/query error (or an old-side thrown error name, where known)
//     in a completed run with no error outside test bodies (unhandled error/rejection, module load,
//     or hook). Any outside error makes the round contribute no witness. Preserved only when both
//     rounds' witness sets intersect.
//   - Decided rule: an expired `findBy`/`waitFor` whose error is a query or assertion error stays a
//     witness when the same case shows it in both rounds with green controls (the suite goes red).
//   - Keeps completed results on shutdown timeout while failing the attempt for unclean exit; no --accept-hang.
//   - Registers worktree ownership before `git worktree add`, never runs `git worktree prune`, and fails on remove error.
//   - On first failure in any job: starts no more work, kills other jobs' children, awaits all jobs
//     (including restore blocks), then removes worktrees with cleanup children immune to the signal.
//     An interrupt latched before the receipt is written gives a non-zero exit and no passing receipt.
//   - Supports differing lockfiles per revision, records both lockfile digests, and refuses differing Vitest versions.
//   - Runs new side first; skips old side when both rounds share a witness without shutdown timeout.
//     Even when every fault in a group skips old, base still runs its preparation and a clean control.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  applyEdit,
  assertProductTargets,
  checkMutantParses,
  joinRepoPath,
  normalizeRelFile,
  sha256Hex,
  validateManifest,
} from './test-faults-generate.mjs';
import { databaseVariable, testScript } from './test-proof-sources.mjs';
import { git, inside, read, requireThat } from './test-proof-tree.mjs';

export const FAULT_PAIR_SCHEMA = 'ap.fault-pair/v1';

const DEADLINE_ERROR_NAMES = new Set([
  'TestTimeoutError',
  'HookTimeoutError',
  'AroundHookSetupError',
  'AroundHookTeardownError',
]);
const DEADLINE_HELPER_MESSAGE = /^(?:(?:Error: )?(?:[^\r\n]*: )?Timed out in wait(?:For|Until)!(?:$|\r?\n)|(?:Error: )?expect\.poll\(\) (?:function|assertion) didn't resolve in time\.(?:$|\r?\n)|(?:Error: )?Timed out in waitFor\.(?:$|\r?\n))/;
const UNSUPPORTED_FLAGS = [
  'watch', 'reporter', 'outputFile', 'update', 'coverage', 'testNamePattern', 'maxWorkers',
  'exclude', 'typecheck', 'help', 'version', 'clearCache', 'listTags', 'mergeReports', 'standalone',
  'changed', 'shard',
];
const allHooksPassed = (hooks) => !hooks || Object.values(hooks).every((state) => state === 'pass' || state === 'skip');
const isOldFailure = (outcome) => outcome === 'failed' || outcome === 'deadline';

/** Canonical identity key for a test case witness across rounds and packages. */
export const witnessCaseKey = (project, file, name) => JSON.stringify([project ?? '', file, name]);

/**
 * Single witness rule: returns the Set of (project, file, name) witness keys contributed by one
 * classified candidate round. Returns an empty Set unless the round completed with no errors
 * outside test bodies and produced witness case failures.
 */
export function getRoundWitnessSet(newRoundResult) {
  const keys = new Set();
  if (!newRoundResult || newRoundResult.outcome !== 'witness' || newRoundResult.hasOutsideError) {
    return keys;
  }
  for (const w of newRoundResult.witnesses ?? []) {
    if (!w || typeof w.file !== 'string' || typeof w.name !== 'string') continue;
    keys.add(witnessCaseKey(w.project, w.file, w.name));
  }
  return keys;
}

/** Intersects two rounds' witness sets; non-empty means repeatable candidate evidence. */
export function sharedWitnessKeys(r1New, r2New) {
  const w1 = getRoundWitnessSet(r1New);
  if (w1.size === 0) return [];
  const w2 = getRoundWitnessSet(r2New);
  if (w2.size === 0) return [];
  return [...w1].filter((key) => w2.has(key)).sort();
}

export function isDeadlineError(err) {
  if (!err || typeof err !== 'object') return false;
  if (typeof err.name === 'string' && DEADLINE_ERROR_NAMES.has(err.name)) return true;
  if (typeof err.isDeadline === 'boolean') return err.isDeadline;
  return typeof err.message === 'string' && DEADLINE_HELPER_MESSAGE.test(err.message.trim());
}

export function isAssertionOrQueryError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'AssertionError' || err.name === 'TestingLibraryElementError') return true;
  return Boolean(err.hasExpected || err.hasActual || err.hasMatcherResult);
}

/** Splits shell-style flags from `testScript()` without executing a shell. */
function tokenizeFlags(flagText) {
  const words = [];
  const pattern = /(?:[^\s'"\\]|"[^"]*"|'[^']*')+/g;
  for (const [token] of String(flagText ?? '').matchAll(pattern)) {
    words.push(token.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return words;
}

/** Refuses script flag spellings that this tool cannot honour (`-c=`, `--changed`, `--shard`, etc.). */
export function assertSupportedScriptFlags(flagText) {
  const tokens = Array.isArray(flagText) ? flagText : tokenizeFlags(flagText);
  for (const tok of tokens) {
    if (tok.startsWith('-c=')) {
      throw new Error(`Unsupported config flag spelling "${tok}": use "--config <file>", "--config=<file>", or "-c <file>"`);
    }
    for (const key of UNSUPPORTED_FLAGS) {
      if (tok === `--${key}` || tok.startsWith(`--${key}=`)) {
        throw new Error(`Unsupported test script flag "${tok}"`);
      }
    }
    if (tok === '--config=' || tok === '-c') {
      // `-c` with a following value is valid; check below if empty/missing.
      if (tok === '--config=') {
        throw new Error('Unsupported empty --config= flag in test script');
      }
    }
  }
  return tokens;
}

/** Extracts `--config` / `-c` from parsed script flags after refusing unsupported spellings. */
export function extractConfigFlag(flagText) {
  const tokens = assertSupportedScriptFlags(flagText);
  let config;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === '--config' || tok === '-c') {
      if (i + 1 >= tokens.length || !tokens[i + 1]) {
        throw new Error(`Missing value for ${tok} in test script`);
      }
      config = tokens[i + 1];
      i += 1;
    } else if (tok.startsWith('--config=')) {
      config = tok.slice('--config='.length);
      if (!config) throw new Error('Unsupported empty --config= flag in test script');
    }
  }
  return config;
}

/** Canonicalizes a path even when its leaf or parent directories do not exist yet. */
function canonicalizeFuturePath(targetPath) {
  const abs = resolve(targetPath);
  const missing = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    missing.unshift(basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return missing.length ? join(realBase, ...missing) : realBase;
}

/** Validates `--out`: must not alias any input, must not be a directory, and must be untracked in git. */
export function validateOutputPath(outPath, { root, inputPaths = [] } = {}) {
  const absOut = resolve(outPath);
  const canonicalOut = canonicalizeFuturePath(absOut);
  if (existsSync(absOut) && statSync(absOut).isDirectory()) {
    throw new Error(`--out must be a file path, not a directory: ${absOut}`);
  }
  for (const input of inputPaths) {
    if (!input) continue;
    const canonicalInput = canonicalizeFuturePath(input);
    requireThat(canonicalOut !== canonicalInput,
      `--out must not alias an input path: ${absOut}`);
  }
  if (root && existsSync(join(resolve(root), '.git'))) {
    const canonicalRoot = realpathSync(resolve(root));
    if (inside(canonicalRoot, canonicalOut)) {
      const rel = relative(canonicalRoot, canonicalOut);
      requireThat(rel !== '', `--out must not be the repository root: ${absOut}`);
      const tracked = git(canonicalRoot, 'ls-files', '--cached', '--', rel);
      requireThat(tracked.trim() === '',
        `--out must be an untracked path (refusing tracked file): ${rel}`);
    }
  }
  return absOut;
}

function writeFileAtomic(outPath, content) {
  const dir = dirname(outPath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(outPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, outPath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

const scriptOptionParser = `
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [, payload, ...flags] = process.argv;
const { out, script } = JSON.parse(payload);
const pkgDir = process.cwd();
const require = createRequire(pathToFileURL(pkgDir + '/package.json'));
const { parseCLI, createCLI } = await import(pathToFileURL(require.resolve('vitest/node')));
const unsupported = ${JSON.stringify(UNSUPPORTED_FLAGS)};

for (const tok of flags) {
  if (tok.startsWith('-c=')) {
    throw Error('Unsupported config flag spelling "' + tok + '": ' + JSON.stringify(script));
  }
  for (const key of unsupported) {
    if (tok === '--' + key || tok.startsWith('--' + key + '=')) {
      throw Error('Unsupported test script flag "' + tok + '": ' + JSON.stringify(script));
    }
  }
}

let options = {};
if (flags.length) {
  const cli = createCLI();
  cli.parse(['node', 'vitest', 'run', ...flags], { run: false });
  cli.matchedCommand.checkUnknownOptions();
  cli.matchedCommand.checkOptionValue();
  const parsed = parseCLI(['vitest', 'run', ...flags]);
  if (parsed.filter.length || parsed.options['--'].length || cli.options.run === false
    || unsupported.some((key) => Object.hasOwn(parsed.options, key))) {
    throw Error('Unsupported test script flags: ' + JSON.stringify(script));
  }
  options = parsed.options;
  if (Object.hasOwn(options, 'config') && (typeof options.config !== 'string' || !options.config)) {
    throw Error('Invalid --config value in test script: ' + JSON.stringify(script));
  }
}
writeFileSync(out, JSON.stringify({ options, configFile: typeof options.config === 'string' ? options.config : null }));
`;

const vitestRunner = `
import { createRequire } from 'node:module';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const tStart = performance.now();
const [, payload] = process.argv;
const { files, out, seed, maxWorkers, parsedOptions } = JSON.parse(payload);
const pkgDir = process.cwd();
const realPkgDir = realpathSync(pkgDir);
const require = createRequire(pathToFileURL(pkgDir + '/package.json'));
const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')));
let vitestVersion = 'unknown';
try { vitestVersion = JSON.parse(readFileSync(require.resolve('vitest/package.json'), 'utf8')).version; } catch {}

const options = parsedOptions && typeof parsedOptions === 'object' ? parsedOptions : {};

const deadlineNames = new Set(${JSON.stringify([...DEADLINE_ERROR_NAMES])});
const deadlineMsg = ${DEADLINE_HELPER_MESSAGE};
const serializeErr = (e) => {
  const name = typeof e?.name === 'string' && e.name ? e.name : 'Error';
  const message = typeof e?.message === 'string' ? e.message : String(e ?? '');
  const hasExpected = Boolean(e && typeof e === 'object' && Object.hasOwn(e, 'expected') && e.expected !== undefined);
  const hasActual = Boolean(e && typeof e === 'object' && Object.hasOwn(e, 'actual') && e.actual !== undefined);
  const hasMatcherResult = Boolean(e && typeof e === 'object' && Object.hasOwn(e, 'matcherResult') && e.matcherResult !== undefined);
  const isDeadline = deadlineNames.has(name) || deadlineMsg.test(message.trim());
  const isAssertionOrQuery = name === 'AssertionError' || name === 'TestingLibraryElementError' || hasExpected || hasActual || hasMatcherResult;
  return { name, message: message.slice(0, 500), hasExpected, hasActual, hasMatcherResult, isDeadline, isAssertionOrQuery };
};
const hooksOk = (hooks) => !hooks || Object.values(hooks).every((s) => s === 'pass' || s === 'skip');
const normFile = (id) => {
  const abs = resolve(pkgDir, id);
  const real = existsSync(abs) ? realpathSync(abs) : abs;
  return relative(realPkgDir, real).replaceAll('\\\\', '/');
};

const reqSet = new Set(files);
const caseEvents = new Map();
let configFile = null;
let runCompleted = false;
let tTestsStart = null;
let tTestsEnd = null;
let lastReport = null;

const writeReport = (extra) => {
  const mem = process.memoryUsage();
  const payloadOut = {
    vitestVersion,
    configFile,
    runCompleted,
    timing: {
      totalMs: +(performance.now() - tStart).toFixed(1),
      startupMs: tTestsStart !== null ? +(tTestsStart - tStart).toFixed(1) : +(performance.now() - tStart).toFixed(1),
      testMs: tTestsStart !== null && tTestsEnd !== null ? +(tTestsEnd - tTestsStart).toFixed(1) : 0,
      rssBytes: mem.rss,
    },
    ...extra,
  };
  writeFileSync(out, JSON.stringify(payloadOut));
  lastReport = payloadOut;
};

const vitest = await createVitest('test', {
  ...options,
  run: true,
  watch: false,
  retry: 0,
  sequence: { ...(options.sequence ?? {}), seed },
  maxWorkers,
  update: 'none',
  coverage: { enabled: false },
  includeTaskLocation: true,
  reporters: [{
    onInit(ctx) {
      configFile = ctx.vite?.config?.configFile ?? null;
      if (ctx.version) vitestVersion = ctx.version;
    },
    onTestCaseReady(tc) {
      const key = tc.id ?? (tc.project?.name + ':' + tc.fullName);
      caseEvents.set(key, { startedAt: Date.now(), completedAt: null });
    },
    onTestCaseResult(tc) {
      const key = tc.id ?? (tc.project?.name + ':' + tc.fullName);
      const prev = caseEvents.get(key) ?? { startedAt: null };
      caseEvents.set(key, { startedAt: prev.startedAt, completedAt: Date.now() });
    },
    onTestRunEnd(modules, unhandledErrors, reason) {
      tTestsEnd = performance.now();
      runCompleted = reason !== 'interrupted';
      const outModules = modules.map((mod) => {
        const project = mod.project?.name ?? '';
        const cases = [];
        for (const tc of mod.children.allTests()) {
          const r = tc.result();
          const key = tc.id ?? (tc.project?.name + ':' + tc.fullName);
          const ev = caseEvents.get(key);
          let ancestorHooksPassed = true;
          let ancestorErrorsCount = 0;
          let parent = tc.parent;
          while (parent) {
            if (!hooksOk(parent.task?.result?.hooks)) ancestorHooksPassed = false;
            ancestorErrorsCount += (parent.errors?.() ?? []).length;
            parent = parent.parent;
          }
          cases.push({
            project: tc.project?.name ?? project,
            name: tc.fullName,
            line: tc.location?.line ?? null,
            state: r.state,
            started: ev?.startedAt !== null && ev?.startedAt !== undefined,
            completed: ev?.completedAt !== null && ev?.completedAt !== undefined,
            hooks: tc.task?.result?.hooks ?? null,
            ancestorHooksPassed,
            ancestorErrorsCount,
            errors: (r.errors ?? []).map(serializeErr),
          });
        }
        return {
          project,
          file: normFile(mod.moduleId),
          hooks: mod.task?.result?.hooks ?? null,
          errors: (mod.errors?.() ?? []).map(serializeErr),
          cases,
        };
      });
      writeReport({
        expectedSpecs: lastReport?.expectedSpecs ?? [],
        reason,
        unhandledErrors: (unhandledErrors ?? []).map(serializeErr),
        modules: outModules,
      });
    },
  }],
});

try {
  const matched = await vitest.globTestSpecifications(files);
  const exactSpecs = matched.filter((s) => reqSet.has(normFile(s.moduleId)));
  const expectedSpecs = exactSpecs
    .map((s) => ({ project: s.project?.name ?? '', file: normFile(s.moduleId) }))
    .sort((a, b) => (a.project.localeCompare(b.project) || a.file.localeCompare(b.file)));
  lastReport = { expectedSpecs };
  const matchedFiles = new Set(expectedSpecs.map((s) => s.file));
  const missingFiles = files.filter((f) => !matchedFiles.has(f));

  if (missingFiles.length > 0) {
    runCompleted = true;
    writeReport({
      expectedSpecs,
      reason: 'failed',
      unhandledErrors: [],
      modules: [],
    });
  } else {
    tTestsStart = performance.now();
    await vitest.runTestSpecifications(exactSpecs, false);
    if (!runCompleted) {
      writeReport({
        expectedSpecs,
        reason: 'failed',
        unhandledErrors: [],
        modules: [],
      });
    }
  }
} finally {
  await vitest.close();
}
`;

export function buildIsolatedEnv(root, tree, cwd, scratch) {
  const env = {
    ...process.env,
    PWD: cwd,
    INIT_CWD: cwd,
    TMPDIR: scratch,
    CI: '1',
    VITEST_SKIP_INSTALL_CHECKS: '1',
    pnpm_config_verify_deps_before_run: 'false',
    pnpm_config_offline: 'true',
  };
  for (const [key, value] of Object.entries(env)) {
    if (/^(?:GIT_|NODE_PATH$|NODE_OPTIONS$)/.test(key) || databaseVariable(key)) delete env[key];
    else if (typeof value === 'string' && inside(root, value)) env[key] = join(tree, relative(root, value));
  }
  const basePath = (env.PATH ?? '').split(':').map((dir) => (inside(root, dir) ? join(tree, relative(root, dir)) : dir)).join(':');
  env.PATH = [join(cwd, 'node_modules/.bin'), join(tree, 'node_modules/.bin'), basePath].join(':');
  return env;
}

function buildInstallEnv() {
  const env = { ...process.env, CI: '1' };
  for (const key of Object.keys(env)) {
    if (/^(?:GIT_|NODE_PATH$|NODE_OPTIONS$)/.test(key) || databaseVariable(key)) delete env[key];
  }
  return env;
}

function runCommand(program, args, { cwd, env, allowFailure = false, timeoutMs = 180_000, onChild } = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    onChild?.(child, true);
    let stderr = '';
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }, timeoutMs) : null;
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once('error', (error) => { if (timer) clearTimeout(timer); onChild?.(child, false); reject(error); });
    child.once('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      onChild?.(child, false);
      if (timedOut) accept({ code: -1, signal, timedOut: true, stderr: 'Timeout' });
      else if (signal || (code !== 0 && !allowFailure)) reject(new Error(`Command failed: ${program}\n${stderr.trim()}`));
      else accept({ code, signal, timedOut: false, stderr: stderr.trim() });
    });
  });
}

function checkLinks(tree, directory) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = join(entry.parentPath, entry.name);
    const target = readlinkSync(link);
    requireThat(inside(tree, resolve(dirname(link), target)), `Symlink escapes disposable worktree: ${relative(tree, link)}`);
  }
}

async function populateWithPnpm(worktree, onChild) {
  const res = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: worktree,
    env: buildInstallEnv(),
    allowFailure: true,
    timeoutMs: 300_000,
    onChild,
  });
  requireThat(!res.timedOut, `pnpm install --frozen-lockfile timed out in ${worktree}`);
  requireThat(!res.signal && res.code === 0,
    `pnpm install --frozen-lockfile failed in ${worktree} (exit ${res.code}${res.signal ? `, signal ${res.signal}` : ''})\n${res.stderr}`);
  return 'pnpm-frozen-lockfile';
}

export async function populateWorktreeDeps(hostRoot, worktree, lockDigest, onChild) {
  const hostLockPath = join(hostRoot, 'pnpm-lock.yaml');
  const hostLockDigest = existsSync(hostLockPath) ? sha256Hex(read(hostLockPath)) : null;
  const canCopy = hostLockDigest === lockDigest && existsSync(join(hostRoot, 'node_modules'));

  if (canCopy) {
    const tracked = git(worktree, 'ls-files', '-z', '--cached').split('\0').filter(Boolean);
    const manifests = new Set(['package.json', ...tracked.filter((f) => f === 'package.json' || f.endsWith('/package.json'))]);
    for (const mf of manifests) {
      const dir = join(dirname(mf), 'node_modules');
      const src = join(hostRoot, dir);
      if (!existsSync(src)) continue;
      if (lstatSync(src).isSymbolicLink()) {
        return populateWithPnpm(worktree, onChild);
      }
      const dst = join(worktree, dir);
      mkdirSync(dirname(dst), { recursive: true });
      const flags = process.platform === 'darwin' ? ['-cRP'] : ['-a', '--reflink=auto'];
      await runCommand('cp', [...flags, src, dst], { cwd: worktree, onChild });
      checkLinks(worktree, dst);
    }
    return 'cow-copy-matching-lockfile';
  }
  return populateWithPnpm(worktree, onChild);
}

/** Reads the installed Vitest version from a worktree package directory without running tests. */
async function readInstalledVitestVersion(pkgCwd) {
  const script = `
    import { createRequire } from 'node:module';
    import { readFileSync } from 'node:fs';
    import { pathToFileURL } from 'node:url';
    const req = createRequire(pathToFileURL(process.cwd() + '/package.json'));
    const pkg = JSON.parse(readFileSync(req.resolve('vitest/package.json'), 'utf8'));
    process.stdout.write(pkg.version ?? 'unknown');
  `;
  return new Promise((accept) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: pkgCwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.once('error', () => accept('unknown'));
    child.once('close', (code) => accept(code === 0 && out.trim() ? out.trim() : 'unknown'));
  });
}

function isWorktreeRegistered(canonicalRoot, dir) {
  const target = existsSync(dir) ? realpathSync(dir) : resolve(dir);
  const raw = git(canonicalRoot, 'worktree', 'list', '--porcelain');
  for (const line of raw.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const listed = line.slice('worktree '.length).trim();
    const normListed = existsSync(listed) ? realpathSync(listed) : resolve(listed);
    if (normListed === target || listed === resolve(dir)) return true;
  }
  return false;
}

const specKey = (project, file) => JSON.stringify([project ?? '', file]);

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/** Refuses duplicate (project, file, name) test case ids that cannot be distinguished as witnesses. */
function assertUniqueCaseIds(report, label) {
  const seenCases = new Set();
  for (const mod of report?.modules ?? []) {
    const modProject = mod.project ?? '';
    for (const tc of mod.cases ?? []) {
      const proj = tc.project ?? modProject;
      const key = witnessCaseKey(proj, mod.file, tc.name);
      if (seenCases.has(key)) {
        throw new Error(`${label}: duplicate test case id (${proj}, ${mod.file}, ${tc.name})`);
      }
      seenCases.add(key);
    }
  }
}

/** Validates every requested file was collected by the native suite and matches (project, file) inventory. */
function checkCollection(requestedFiles, report, label) {
  const reqSet = new Set(requestedFiles);
  const modules = report?.modules ?? [];
  const collectedFiles = new Set(modules.map((m) => m.file));
  const missing = [...reqSet].filter((f) => !collectedFiles.has(f)).sort();
  if (missing.length > 0) {
    throw new Error(`${label}: missing requested test file(s) (not collected by normal suite): ${missing.join(', ')}`);
  }
  const extra = [...collectedFiles].filter((f) => !reqSet.has(f)).sort();
  if (extra.length > 0) {
    throw new Error(`${label}: unexpected test file(s) collected: ${extra.join(', ')}`);
  }
  const seenSpecs = new Set();
  for (const mod of modules) {
    const key = specKey(mod.project, mod.file);
    if (seenSpecs.has(key)) {
      throw new Error(`${label}: duplicate (project, file) collected: (${mod.project ?? ''}, ${mod.file})`);
    }
    seenSpecs.add(key);
  }
  if (Array.isArray(report?.expectedSpecs) && report.expectedSpecs.length > 0) {
    const expectedSet = new Set(report.expectedSpecs.map((s) => specKey(s.project, s.file)));
    if (!setsEqual(expectedSet, seenSpecs)) {
      throw new Error(`${label}: collected (project, file) set does not match native suite specs`);
    }
  }
  assertUniqueCaseIds(report, label);
}

function isCompletedReport(report) {
  return Boolean(
    report
    && Array.isArray(report.modules)
    && (report.runCompleted === true
      || (report.runCompleted === undefined && (report.reason === 'passed' || report.reason === 'failed'))),
  );
}

/** Classifies a single Vitest reporter outcome for the clean control. */
export function assertCleanControl(requestedFiles, run, label) {
  if (run.interrupted || run.report?.reason === 'interrupted') {
    throw new Error(`${label}: interrupted run`);
  }
  if (run.timedOut) {
    throw new Error(`${label}: clean control timed out`);
  }
  requireThat(isCompletedReport(run.report), `${label}: clean control produced no completed structured report`);
  checkCollection(requestedFiles, run.report, label);
  const modErrors = run.report.modules.flatMap((m) => m.errors ?? []);
  const hookFailures = run.report.modules.filter((m) => !allHooksPassed(m.hooks)
    || (m.cases ?? []).some((c) => !allHooksPassed(c.hooks) || c.ancestorHooksPassed === false || (c.ancestorErrorsCount ?? 0) > 0));
  const caseFailures = run.report.modules.flatMap((m) => (m.cases ?? []).filter((c) => c.state === 'failed'));
  const unhandled = run.report.unhandledErrors ?? [];
  if (run.report.reason !== 'passed' || run.exitCode !== 0 || modErrors.length > 0 || hookFailures.length > 0 || caseFailures.length > 0 || unhandled.length > 0) {
    const first = modErrors[0]?.message ?? unhandled[0]?.message ?? (hookFailures.length > 0 ? 'hook failure' : null) ?? caseFailures[0]?.name ?? `exit ${run.exitCode}, reason ${run.report.reason}`;
    throw new Error(`${label}: clean control failed (${first})`);
  }
}

/**
 * Classifies one fault run on the old (base) side — lenient: any failure protects.
 * Keeps completed results when only shutdown timed out (flagged via `shutdownTimedOut`).
 */
export function classifyOldOutcome(requestedFiles, run, label) {
  if (run.interrupted || run.report?.reason === 'interrupted') {
    throw new Error(`${label}: interrupted round`);
  }
  if (!isCompletedReport(run.report)) {
    if (run.timedOut) {
      return { outcome: 'deadline', witnesses: [], errorNames: [], shutdownTimedOut: false, detail: 'process timeout (incomplete)' };
    }
    throw new Error(`${label}: missing completed structured report (${run.stderr || `exit ${run.exitCode}`})`);
  }
  checkCollection(requestedFiles, run.report, label);

  const shutdownTimedOut = Boolean(run.timedOut);
  const witnesses = [];
  const errorNames = new Set();
  let hasNonDeadlineFailure = false;
  let hasDeadlineFailure = false;

  for (const err of run.report.unhandledErrors ?? []) {
    if (isDeadlineError(err)) hasDeadlineFailure = true;
    else hasNonDeadlineFailure = true;
  }
  for (const mod of run.report.modules) {
    const project = mod.project ?? '';
    for (const err of mod.errors ?? []) {
      if (isDeadlineError(err)) hasDeadlineFailure = true;
      else hasNonDeadlineFailure = true;
    }
    for (const tc of mod.cases ?? []) {
      if (tc.state !== 'failed') continue;
      const errs = tc.errors ?? [];
      const caseDeadline = errs.some(isDeadlineError);
      const caseNonDeadline = errs.some((e) => !isDeadlineError(e));
      if (caseDeadline) hasDeadlineFailure = true;
      if (caseNonDeadline || errs.length === 0) hasNonDeadlineFailure = true;
      const hooksOk = allHooksPassed(tc.hooks) && tc.ancestorHooksPassed !== false && (tc.ancestorErrorsCount ?? 0) === 0 && (mod.errors?.length ?? 0) === 0;
      if (hooksOk && !caseDeadline) {
        const names = errs.map((e) => e.name).filter(Boolean);
        for (const name of names) errorNames.add(name);
        witnesses.push({ ...(tc.project ?? project ? { project: tc.project ?? project } : {}), file: mod.file, name: tc.name, errorNames: names });
      }
    }
  }

  if (hasNonDeadlineFailure) {
    return { outcome: 'failed', witnesses, errorNames: [...errorNames].sort(), shutdownTimedOut };
  }
  if (hasDeadlineFailure) {
    return { outcome: 'deadline', witnesses: [], errorNames: [], shutdownTimedOut };
  }
  if (run.report.reason === 'passed' && (run.exitCode === 0 || shutdownTimedOut)) {
    return { outcome: 'clean', witnesses: [], errorNames: [], shutdownTimedOut };
  }
  return { outcome: 'failed', witnesses: [], errorNames: [], shutdownTimedOut, detail: `exit ${run.exitCode}, reason ${run.report.reason}` };
}

/**
 * Classifies one fault run on the new (candidate) side — strict:
 * a witness is a failed test case whose own test body failed with assertion/query error(s)
 * (or error name(s) thrown on the old side), in a completed run with NO error outside test bodies
 * (unhandled error/rejection, module load, or hook anywhere in the run). Any such outside error
 * makes the round contribute no witness. Completed results are kept on shutdown timeout.
 */
export function classifyNewOutcome(requestedFiles, run, oldErrorNames, label) {
  if (run.interrupted || run.report?.reason === 'interrupted') {
    throw new Error(`${label}: interrupted round`);
  }
  if (!isCompletedReport(run.report)) {
    if (run.timedOut) {
      return { outcome: 'deadline', witnesses: [], shutdownTimedOut: false, hasOutsideError: false, detail: 'process timeout (incomplete)' };
    }
    throw new Error(`${label}: missing completed structured report (${run.stderr || `exit ${run.exitCode}`})`);
  }
  checkCollection(requestedFiles, run.report, label);

  const shutdownTimedOut = Boolean(run.timedOut);
  const allowedNames = new Set(oldErrorNames ?? []);
  const witnesses = [];
  let hasOutsideError = false;
  let hasDeadlineFailure = false;
  let hasOtherFailure = false;

  for (const err of run.report.unhandledErrors ?? []) {
    hasOutsideError = true;
    if (isDeadlineError(err)) hasDeadlineFailure = true;
    else hasOtherFailure = true;
  }
  for (const mod of run.report.modules) {
    const project = mod.project ?? '';
    if (!allHooksPassed(mod.hooks)) {
      hasOutsideError = true;
      hasOtherFailure = true;
    }
    for (const err of mod.errors ?? []) {
      hasOutsideError = true;
      if (isDeadlineError(err)) hasDeadlineFailure = true;
      else hasOtherFailure = true;
    }
    for (const tc of mod.cases ?? []) {
      const tcHooksOk = allHooksPassed(tc.hooks) && tc.ancestorHooksPassed !== false && (tc.ancestorErrorsCount ?? 0) === 0;
      if (!tcHooksOk) {
        hasOutsideError = true;
        hasOtherFailure = true;
      }
      if (tc.state !== 'failed') continue;
      if (tc.completed === false) {
        hasOutsideError = true;
        hasOtherFailure = true;
        continue;
      }
      const errs = tc.errors ?? [];
      if (errs.some(isDeadlineError)) {
        hasDeadlineFailure = true;
        continue;
      }
      if (errs.length > 0 && errs.every((e) => isAssertionOrQueryError(e) || allowedNames.has(e.name))) {
        witnesses.push({ ...(tc.project ?? project ? { project: tc.project ?? project } : {}), file: mod.file, name: tc.name, errorNames: errs.map((e) => e.name).filter(Boolean) });
      } else {
        hasOtherFailure = true;
      }
    }
  }

  if (hasOutsideError) {
    if (hasDeadlineFailure && !hasOtherFailure) {
      return { outcome: 'deadline', witnesses: [], shutdownTimedOut, hasOutsideError: true };
    }
    return { outcome: 'error', witnesses: [], shutdownTimedOut, hasOutsideError: true, detail: `outside error invalidated round (exit ${run.exitCode}, reason ${run.report.reason})` };
  }
  if (witnesses.length > 0) {
    return { outcome: 'witness', witnesses, shutdownTimedOut, hasOutsideError: false };
  }
  if (hasDeadlineFailure && !hasOtherFailure) {
    return { outcome: 'deadline', witnesses: [], shutdownTimedOut, hasOutsideError: false };
  }
  if (hasOtherFailure || run.report.reason !== 'passed' || (run.exitCode !== 0 && !shutdownTimedOut)) {
    return { outcome: 'error', witnesses: [], shutdownTimedOut, hasOutsideError: false, detail: `non-witness failure (exit ${run.exitCode}, reason ${run.report.reason})` };
  }
  return { outcome: 'clean', witnesses: [], shutdownTimedOut, hasOutsideError: false };
}

/** Computes the exact verdict for one fault across its two rounds using the shared witness rule. */
export function judgeFault(roundResults) {
  const [r1, r2] = roundResults;
  const oldCleanBoth = r1.old.outcome === 'clean' && r2.old.outcome === 'clean';
  const newWitnessBoth = sharedWitnessKeys(r1.new, r2.new).length > 0;
  const newCleanBoth = r1.new.outcome === 'clean' && r2.new.outcome === 'clean';
  const oldFailedBoth = isOldFailure(r1.old.outcome) && isOldFailure(r2.old.outcome);

  if (oldCleanBoth) return { verdict: 'unprotected', gained: newWitnessBoth };
  if (oldFailedBoth && newWitnessBoth) return { verdict: 'kept', gained: false };
  if (oldFailedBoth && newCleanBoth) return { verdict: 'lost', gained: false };
  return { verdict: 'unresolved', gained: false };
}

export function validateNewTests(manifest, newTestsObj) {
  requireThat(newTestsObj && typeof newTestsObj === 'object' && !Array.isArray(newTestsObj),
    '--new-tests must be a JSON object mapping group name to array of test file paths');
  const map = new Map();
  const groupNames = new Set(manifest.groups.map((g) => g.name));
  for (const g of manifest.groups) {
    requireThat(Object.hasOwn(newTestsObj, g.name),
      `--new-tests is missing manifest group "${g.name}"`);
    const list = newTestsObj[g.name];
    requireThat(Array.isArray(list), `--new-tests["${g.name}"] must be an array of file paths (use [] if all tests were removed)`);
    map.set(g.name, [...new Set(list.map((f) => normalizeRelFile(f, `newTests[${g.name}]`)))].sort());
  }
  for (const key of Object.keys(newTestsObj)) {
    requireThat(groupNames.has(key), `--new-tests contains unknown group "${key}" not present in manifest`);
  }
  return map;
}

const uniqueSpecs = (report) => {
  const seen = new Set();
  const out = [];
  for (const item of (report?.expectedSpecs?.length ? report.expectedSpecs : (report?.modules ?? []))) {
    const project = item.project ?? '';
    const key = specKey(project, item.file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ project, file: item.file });
  }
  return out.sort((a, b) => (a.project.localeCompare(b.project) || a.file.localeCompare(b.file)));
};

function chunkRoundRobin(items, count) {
  const buckets = Array.from({ length: Math.max(1, Math.min(count, items.length)) }, () => []);
  items.forEach((item, idx) => buckets[idx % buckets.length].push(item));
  return buckets.filter((b) => b.length > 0);
}

/**
 * Runs the full two-round paired replay against baseRef and candidateRef.
 * New (candidate) side runs first; faults with a consistent assertion/query witness in both rounds
 * skip the old side. Optional `executeRun` and `gitWorktree` hooks support deterministic self-tests.
 */
export async function runPairedReplay({
  root,
  baseRef,
  candidateRef = 'HEAD',
  manifest,
  manifestDigest,
  newTests,
  seed = 4451,
  maxWorkers = 1,
  jobs = 1,
  timeoutMs = 30_000,
  executeRun,
  gitWorktree,
}) {
  const started = performance.now();
  requireThat(Number.isInteger(jobs) && jobs >= 1, `Invalid jobs: ${jobs}`);
  const canonicalRoot = realpathSync(resolve(root));
  const validated = validateManifest(manifest);
  requireThat(validated.baseCommit, 'Manifest is missing pinned baseCommit');
  const newTestsByGroup = validateNewTests(validated, newTests);
  const baseTestsByGroup = new Map(validated.groups.map((g) => [g.name, g.tests]));

  // Refuse a dirty working tree.
  const status = git(canonicalRoot, 'status', '--porcelain', '--untracked-files=normal');
  requireThat(status.trim() === '', `Refusing to run on a dirty working tree:\n${status.trim()}`);

  const baseCommit = git(canonicalRoot, 'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`);
  const candidateCommit = git(canonicalRoot, 'rev-parse', '--verify', '--end-of-options', `${candidateRef}^{commit}`);
  requireThat(baseCommit === validated.baseCommit,
    `Base ref "${baseRef}" resolves to ${baseCommit}, which does not match manifest baseCommit ${validated.baseCommit}`);
  requireThat(baseCommit !== candidateCommit,
    `Refusing self-pair: base and candidate both resolve to ${baseCommit}`);

  const tmpBase = realpathSync(tmpdir());
  const external = inside(canonicalRoot, tmpBase) ? realpathSync('/tmp') : tmpBase;
  requireThat(!inside(canonicalRoot, external), 'Scratch directory must be outside the repository');
  const scratch = mkdtempSync(join(external, 'test-faults-pair-'));
  const ownedWorktrees = [];
  const activeChildren = new Set();
  const abortController = new AbortController();
  let interrupted = null;
  let cancelled = false;

  const terminateWorkChildren = () => {
    for (const child of activeChildren) {
      if (child?.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') console.error(`Failed to kill child ${child.pid}: ${error.message}`); }
      }
    }
  };
  const cancelWork = () => {
    cancelled = true;
    if (!abortController.signal.aborted) abortController.abort();
    terminateWorkChildren();
  };
  const assertNotCancelled = (context) => {
    if (interrupted) throw new Error(`Interrupted by ${interrupted}${context ? ` (${context})` : ''}`);
    if (cancelled) throw new Error(`Cancelled after sibling failure${context ? ` (${context})` : ''}`);
  };
  const stop = (signal) => {
    interrupted ??= signal;
    cancelWork();
  };
  const onSigInt = () => stop('SIGINT');
  const onSigTerm = () => stop('SIGTERM');
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  const onChild = (child, add) => {
    if (add) activeChildren.add(child);
    else activeChildren.delete(child);
  };
  const defaultGitWorktree = (args, cwd, { cleanup = false } = {}) => runCommand(
    'git', ['worktree', ...args],
    { cwd, allowFailure: true, onChild: cleanup ? undefined : onChild },
  );
  const callGitWorktree = (args, cwd, opts = {}) => (
    gitWorktree
      ? gitWorktree(args, cwd, (a, c) => defaultGitWorktree(a, c, opts))
      : defaultGitWorktree(args, cwd, opts)
  );

  const addOwnedWorktree = async (dir, commit) => {
    assertNotCancelled(`worktree add ${dir}`);
    ownedWorktrees.push(dir);
    const res = await callGitWorktree(['add', '--detach', dir, commit], canonicalRoot, { cleanup: false });
    if (res.timedOut || res.signal || res.code !== 0) {
      throw new Error(`git worktree add failed for ${dir}: ${res.stderr || res.signal || `exit ${res.code}`}`);
    }
  };

  let primaryError = null;
  const cleanupErrors = [];
  const timing = { startupMs: 0, testMs: 0, preStepMs: 0, peakRssBytes: 0, runnerStarts: 0 };

  try {
    const candTrees = [];
    const baseTrees = [];
    const candSlotCount = Math.max(1, Math.min(jobs, validated.faults.length));
    const baseTree0 = join(scratch, 'base-0');
    await addOwnedWorktree(baseTree0, baseCommit);
    baseTrees.push(baseTree0);
    for (let i = 0; i < candSlotCount; i += 1) {
      const dir = join(scratch, `candidate-${i}`);
      await addOwnedWorktree(dir, candidateCommit);
      candTrees.push(dir);
    }

    // Per-revision lockfile digests (differing lockfiles are allowed and installed per revision).
    const lockPathBase = join(baseTree0, 'pnpm-lock.yaml');
    const lockPathCand = join(candTrees[0], 'pnpm-lock.yaml');
    const baseLockDigest = existsSync(lockPathBase) ? sha256Hex(read(lockPathBase)) : sha256Hex('');
    const candLockDigest = existsSync(lockPathCand) ? sha256Hex(read(lockPathCand)) : sha256Hex('');

    let installMethod = 'injected';
    const installMethods = new Set();
    if (!executeRun) {
      installMethods.add(await populateWorktreeDeps(canonicalRoot, baseTree0, baseLockDigest, onChild));
      for (const tree of candTrees) {
        installMethods.add(await populateWorktreeDeps(canonicalRoot, tree, candLockDigest, onChild));
      }
      installMethod = [...installMethods].join('/');
    }

    const pkg = validated.package;
    const basePkgDir0 = join(baseTree0, pkg);
    const candPkgDir0 = join(candTrees[0], pkg);
    requireThat(existsSync(basePkgDir0), `Package directory missing in base commit: ${pkg}`);
    requireThat(existsSync(candPkgDir0), `Package directory missing in candidate commit: ${pkg}`);

    // Verify requested test files exist.
    for (const g of validated.groups) {
      for (const file of g.tests) {
        requireThat(existsSync(join(basePkgDir0, file)), `Base test file missing in ${baseCommit.slice(0, 9)}: ${joinRepoPath(pkg, file)}`);
      }
      for (const file of newTestsByGroup.get(g.name)) {
        requireThat(existsSync(join(candPkgDir0, file)), `Candidate test file missing in ${candidateCommit.slice(0, 9)}: ${joinRepoPath(pkg, file)}`);
      }
    }

    // Verify targets match manifest digests and are identical across revisions.
    const targetFiles = Object.keys(validated.targets).sort();
    for (const file of targetFiles) {
      const basePath = join(basePkgDir0, file);
      const candPath = join(candPkgDir0, file);
      requireThat(existsSync(basePath), `Manifest target missing in base commit: ${file}`);
      requireThat(existsSync(candPath), `Manifest target missing in candidate commit: ${file}`);
      const baseSrc = read(basePath);
      const candSrc = read(candPath);
      requireThat(sha256Hex(baseSrc) === validated.targets[file], `Manifest target digest mismatch in base for ${file}`);
      requireThat(sha256Hex(candSrc) === validated.targets[file], `Manifest target digest mismatch in candidate for ${file}`);
      requireThat(baseSrc === candSrc, `Manifest target differs between base and candidate: ${file}`);
    }

    // Read and parse test scripts ONCE per side before target validation so validator and runner share one config value.
    const baseScript = executeRun ? { preSteps: [], prefix: '', flags: '', script: '' } : testScript(baseTree0, pkg);
    const candScript = executeRun ? { preSteps: [], prefix: '', flags: '', script: '' } : testScript(candTrees[0], pkg);
    const parseScriptOptions = async (side, tree, pkgCwd, script) => {
      if (executeRun) return { options: {}, configFile: undefined };
      assertSupportedScriptFlags(script.flags);
      const out = join(scratch, `parse-flags-${side}-${randomBytes(4).toString('hex')}.json`);
      const payload = JSON.stringify({ out, script: script.script ?? '' });
      const prefix = script.prefix ? `${script.prefix} ` : '';
      const exec = await runCommand(
        'sh',
        ['-c', `${prefix}"$@"${script.flags}`, 'sh', process.execPath, '--input-type=module', '-e', scriptOptionParser, '--', payload],
        { cwd: pkgCwd, env: buildIsolatedEnv(canonicalRoot, tree, pkgCwd, scratch), allowFailure: true, timeoutMs, onChild },
      );
      if (interrupted || cancelled) throw new Error(`Interrupted while parsing ${side} test script flags`);
      if (exec.timedOut || exec.signal || exec.code !== 0 || !existsSync(out)) {
        rmSync(out, { force: true });
        throw new Error(`Failed to parse ${side} test script flags (${script.script}): ${exec.stderr || exec.signal || `exit ${exec.code}`}`);
      }
      const parsed = JSON.parse(read(out));
      rmSync(out, { force: true });
      return {
        options: parsed.options ?? {},
        configFile: parsed.configFile ?? undefined,
      };
    };
    const baseParsed = await parseScriptOptions('base', baseTree0, basePkgDir0, baseScript);
    const candParsed = await parseScriptOptions('candidate', candTrees[0], candPkgDir0, candScript);

    const allBaseTests = validated.groups.flatMap((g) => g.tests);
    const allCandTests = validated.groups.flatMap((g) => newTestsByGroup.get(g.name));
    if (!executeRun) {
      assertProductTargets({ root: baseTree0, pkg, testFiles: allBaseTests, targetFiles, configFile: baseParsed.configFile });
      if (allCandTests.length > 0) {
        assertProductTargets({ root: candTrees[0], pkg, testFiles: allCandTests, targetFiles, configFile: candParsed.configFile });
      }
    } else {
      assertProductTargets({ root: canonicalRoot, pkg, testFiles: allBaseTests, targetFiles });
    }

    // Verify every fault edit applies cleanly and parses.
    for (const fault of validated.faults) {
      const src = read(join(basePkgDir0, fault.file));
      const parse = checkMutantParses(fault.file, applyEdit(src, fault));
      requireThat(parse.ok, `Unparsable fault edit ${fault.id}: ${parse.reason}`);
    }

    // Verify installed Vitest version parity up front (even if 0 old runs are needed).
    const vitestVersions = { base: null, candidate: null };
    if (!executeRun) {
      vitestVersions.base = await readInstalledVitestVersion(basePkgDir0);
      vitestVersions.candidate = await readInstalledVitestVersion(candPkgDir0);
      requireThat(vitestVersions.base === vitestVersions.candidate,
        `Vitest version mismatch between base (${vitestVersions.base}) and candidate (${vitestVersions.candidate})`);
    }

    const runPreSteps = async (side, tree, pkgCwd, script, { allowFailure = false } = {}) => {
      if (!script.preSteps?.length) return { ok: true, timedOut: false, code: 0, stderr: '' };
      assertNotCancelled(`${side} preparation`);
      const t0 = performance.now();
      const res = await runCommand('sh', ['-c', script.preSteps.join(' && ')], {
        cwd: pkgCwd,
        env: buildIsolatedEnv(canonicalRoot, tree, pkgCwd, scratch),
        allowFailure: true,
        timeoutMs: Math.max(timeoutMs, 120_000),
        onChild,
      });
      timing.preStepMs += performance.now() - t0;
      if (interrupted || cancelled) throw new Error(`Round interrupted during ${side} preparation`);
      if (res.timedOut || res.signal || res.code !== 0) {
        if (!allowFailure) {
          throw new Error(`${side} test preparation failed (${res.timedOut ? 'timeout' : res.signal || `exit ${res.code}`}): ${script.preSteps.join(' && ')}\n${res.stderr}`);
        }
        return { ok: false, timedOut: res.timedOut, code: res.code, stderr: res.stderr };
      }
      return { ok: true, timedOut: false, code: 0, stderr: '' };
    };

    const invokeVitest = async (side, tree, pkgCwd, groupName, files, phase, faultId) => {
      assertNotCancelled(`${side} ${groupName} ${phase}`);
      const script = side === 'base' ? baseScript : candScript;
      const parsedOptions = side === 'base' ? baseParsed.options : candParsed.options;
      let res;
      if (executeRun) {
        res = await executeRun({ side, group: groupName, files, phase, faultId, pkgCwd, tree, seed, maxWorkers, timeoutMs, signal: abortController.signal });
      } else {
        const out = join(scratch, `vitest-${side}-${groupName}-${phase}-${randomBytes(4).toString('hex')}.json`);
        const payload = JSON.stringify({ files, out, seed, maxWorkers, parsedOptions });
        const prefix = script.prefix ? `${script.prefix} ` : '';
        timing.runnerStarts += 1;
        const exec = await runCommand(
          'sh',
          ['-c', `${prefix}"$@"`, 'sh', process.execPath, '--input-type=module', '-e', vitestRunner, '--', payload],
          { cwd: pkgCwd, env: buildIsolatedEnv(canonicalRoot, tree, pkgCwd, scratch), allowFailure: true, timeoutMs, onChild },
        );
        let report = null;
        if (existsSync(out)) {
          try { report = JSON.parse(read(out)); } catch { report = null; }
        }
        rmSync(out, { force: true });
        if (report?.timing) {
          timing.startupMs += report.timing.startupMs ?? 0;
          timing.testMs += report.timing.testMs ?? 0;
          if ((report.timing.rssBytes ?? 0) > timing.peakRssBytes) timing.peakRssBytes = report.timing.rssBytes;
        }
        res = { exitCode: exec.code, timedOut: exec.timedOut, interrupted: Boolean(interrupted || cancelled), stderr: exec.stderr, report };
      }

      if (res.report?.vitestVersion) {
        const ver = res.report.vitestVersion;
        if (vitestVersions[side] === null) vitestVersions[side] = ver;
        else if (vitestVersions[side] !== ver) {
          throw new Error(`Vitest version changed during ${side} run: ${vitestVersions[side]} vs ${ver}`);
        }
        if (vitestVersions.base !== null && vitestVersions.candidate !== null && vitestVersions.base !== vitestVersions.candidate) {
          throw new Error(`Vitest version mismatch between base (${vitestVersions.base}) and candidate (${vitestVersions.candidate})`);
        }
      }
      if (interrupted || cancelled || res.interrupted || res.report?.reason === 'interrupted') {
        throw new Error(`Round interrupted during ${side} ${groupName} ${phase}${faultId ? ` (${faultId})` : ''}`);
      }
      return res;
    };

    const runSideOnFaults = async (side, trees, testsByGroup, group, faults, roundNum) => {
      const files = testsByGroup.get(group.name);
      const script = side === 'base' ? baseScript : candScript;
      const results = new Map();
      let specs = [];
      if (files.length === 0) {
        for (const f of faults) results.set(f.id, { rawEmpty: true });
        return { results, specs };
      }
      const chunks = chunkRoundRobin(faults, trees.length);
      if (chunks.length === 0) return { results, specs };

      let firstChunkError = null;
      const settled = await Promise.allSettled(chunks.map(async (chunk, idx) => {
        const tree = trees[idx];
        const pkgCwd = join(tree, pkg);
        try {
          assertNotCancelled(`round ${roundNum} ${side} [${group.name}] start`);
          await runPreSteps(side, tree, pkgCwd, script, { allowFailure: false });
          assertNotCancelled(`round ${roundNum} ${side} [${group.name}] pre-control`);
          const pre = await invokeVitest(side, tree, pkgCwd, group.name, files, 'pre-control', null);
          assertCleanControl(files, pre, `round ${roundNum} ${side} [${group.name}] pre-control`);
          if (idx === 0) specs = uniqueSpecs(pre.report);

          for (const fault of chunk) {
            assertNotCancelled(`round ${roundNum} ${side} [${group.name}] ${fault.id}`);
            const targetPath = join(pkgCwd, fault.file);
            const original = read(targetPath);
            let run;
            let prepFailure = null;
            try {
              writeFileSync(targetPath, applyEdit(original, fault));
              if (script.preSteps?.length) {
                const prep = await runPreSteps(side, tree, pkgCwd, script, { allowFailure: true });
                if (!prep.ok) prepFailure = prep;
              }
              if (!prepFailure) {
                assertNotCancelled(`round ${roundNum} ${side} [${group.name}] ${fault.id}`);
                run = await invokeVitest(side, tree, pkgCwd, group.name, files, 'fault', fault.id);
              }
            } finally {
              writeFileSync(targetPath, original);
            }
            requireThat(existsSync(targetPath) && read(targetPath) === original,
              `Failed to restore target file ${fault.file} in ${side} (${tree})`);
            if (prepFailure) {
              results.set(fault.id, { prepFailure, files });
            } else {
              results.set(fault.id, { run, files });
            }
          }

          assertNotCancelled(`round ${roundNum} ${side} [${group.name}] post-control`);
          if (script.preSteps?.length) await runPreSteps(side, tree, pkgCwd, script, { allowFailure: false });
          assertNotCancelled(`round ${roundNum} ${side} [${group.name}] post-control`);
          const post = await invokeVitest(side, tree, pkgCwd, group.name, files, 'post-control', null);
          assertCleanControl(files, post, `round ${roundNum} ${side} [${group.name}] post-control`);
        } catch (error) {
          if (!firstChunkError) firstChunkError = error;
          cancelWork();
          throw error;
        }
      }));
      if (firstChunkError) throw firstChunkError;
      const rejected = settled.find((s) => s.status === 'rejected');
      if (rejected) throw rejected.reason;

      return { results, specs };
    };

    // Execute new (candidate) side FIRST for both rounds (round 2 reverses group and fault order).
    const groupBaseSpecs = new Map();
    const groupCandSpecs = new Map();
    const newDataByFault = new Map(validated.faults.map((f) => [f.id, [null, null]]));
    const oldDataByFault = new Map(validated.faults.map((f) => [f.id, [null, null]]));

    for (let rIdx = 0; rIdx < 2; rIdx += 1) {
      const roundNum = rIdx + 1;
      const groupOrder = rIdx === 0 ? validated.groups : [...validated.groups].reverse();
      for (const group of groupOrder) {
        const groupFaults = (rIdx === 0 ? validated.faults : [...validated.faults].reverse()).filter((f) => f.group === group.name);
        const { results, specs } = await runSideOnFaults('candidate', candTrees, newTestsByGroup, group, groupFaults, roundNum, { storeRaw: true });
        if (rIdx === 0) groupCandSpecs.set(group.name, specs);
        for (const [id, entry] of results) newDataByFault.get(id)[rIdx] = entry;
      }
    }

    // Decide which faults can skip old using the single witness rule (intersecting witness sets, no shutdown timeout).
    const skippedOldIds = new Set();
    const preClassifiedNew = new Map();
    const neededOldByGroup = new Map(validated.groups.map((g) => [g.name, []]));

    for (const fault of validated.faults) {
      const [e1, e2] = newDataByFault.get(fault.id);
      const c1 = e1.rawEmpty
        ? { outcome: 'clean', witnesses: [], shutdownTimedOut: false, hasOutsideError: false, detail: 'no test files in group' }
        : e1.prepFailure
          ? { outcome: e1.prepFailure.timedOut ? 'deadline' : 'error', witnesses: [], shutdownTimedOut: false, hasOutsideError: true, detail: `preStep failed: ${e1.prepFailure.stderr}` }
          : classifyNewOutcome(e1.files, e1.run, [], `round 1 candidate [${fault.group}] ${fault.id}`);
      const c2 = e2.rawEmpty
        ? { outcome: 'clean', witnesses: [], shutdownTimedOut: false, hasOutsideError: false, detail: 'no test files in group' }
        : e2.prepFailure
          ? { outcome: e2.prepFailure.timedOut ? 'deadline' : 'error', witnesses: [], shutdownTimedOut: false, hasOutsideError: true, detail: `preStep failed: ${e2.prepFailure.stderr}` }
          : classifyNewOutcome(e2.files, e2.run, [], `round 2 candidate [${fault.group}] ${fault.id}`);
      preClassifiedNew.set(fault.id, [c1, c2]);

      const consistentWitness = sharedWitnessKeys(c1, c2).length > 0 && !c1.shutdownTimedOut && !c2.shutdownTimedOut;
      if (consistentWitness) {
        skippedOldIds.add(fault.id);
        // Drop raw reports immediately to avoid retaining unused payloads.
        newDataByFault.set(fault.id, [null, null]);
      } else {
        neededOldByGroup.get(fault.group).push(fault);
      }
    }

    // Create extra base worktrees only if jobs > 1 and old runs are needed.
    const maxOldNeeded = Math.max(0, ...[...neededOldByGroup.values()].map((list) => list.length));
    const neededBaseTrees = Math.min(jobs, maxOldNeeded);
    for (let i = 1; i < neededBaseTrees; i += 1) {
      const dir = join(scratch, `base-${i}`);
      await addOwnedWorktree(dir, baseCommit);
      baseTrees.push(dir);
      if (!executeRun) {
        installMethods.add(await populateWorktreeDeps(canonicalRoot, dir, baseLockDigest, onChild));
        installMethod = [...installMethods].join('/');
      }
    }

    // Even when every fault in a group skipped old, base still runs its preparation and a clean control.
    for (const group of validated.groups) {
      const needed = neededOldByGroup.get(group.name);
      if (needed.length === 0) {
        const files = baseTestsByGroup.get(group.name);
        if (files.length > 0) {
          await runPreSteps('base', baseTree0, basePkgDir0, baseScript, { allowFailure: false });
          const pre = await invokeVitest('base', baseTree0, basePkgDir0, group.name, files, 'pre-control', null);
          assertCleanControl(files, pre, `base [${group.name}] pre-control`);
          groupBaseSpecs.set(group.name, uniqueSpecs(pre.report));
        } else {
          groupBaseSpecs.set(group.name, []);
        }
      }
    }

    // Run old (base) side for every fault that needs it (both rounds, reversed in round 2).
    for (let rIdx = 0; rIdx < 2; rIdx += 1) {
      const roundNum = rIdx + 1;
      const groupOrder = rIdx === 0 ? validated.groups : [...validated.groups].reverse();
      for (const group of groupOrder) {
        const needed = neededOldByGroup.get(group.name);
        if (needed.length === 0) continue;
        const ordered = rIdx === 0 ? needed : [...needed].reverse();
        const { results, specs } = await runSideOnFaults('base', baseTrees, baseTestsByGroup, group, ordered, roundNum, { storeRaw: false });
        if (rIdx === 0) groupBaseSpecs.set(group.name, specs);
        for (const [id, entry] of results) oldDataByFault.get(id)[rIdx] = entry;
      }
    }

    // Compute exact per-fault verdicts.
    const faultEntries = [];
    const summary = { total: 0, kept: 0, lost: 0, unresolved: 0, unprotected: 0, gained: 0, uncleanExits: 0, ok: true };

    for (const fault of validated.faults) {
      const skippedOld = skippedOldIds.has(fault.id);
      const rounds = [];
      let judged;

      if (skippedOld) {
        const [c1, c2] = preClassifiedNew.get(fault.id);
        rounds.push(
          { round: 1, sideOrder: ['candidate'], old: { outcome: 'skipped', reason: 'new-assertion-or-query-witness-both-rounds', witnesses: [], errorNames: [] }, new: c1 },
          { round: 2, sideOrder: ['candidate'], old: { outcome: 'skipped', reason: 'new-assertion-or-query-witness-both-rounds', witnesses: [], errorNames: [] }, new: c2 },
        );
        judged = { verdict: 'kept', gained: false };
      } else {
        const [n1, n2] = newDataByFault.get(fault.id);
        const [o1, o2] = oldDataByFault.get(fault.id);
        for (let rIdx = 0; rIdx < 2; rIdx += 1) {
          const roundNum = rIdx + 1;
          const oEntry = rIdx === 0 ? o1 : o2;
          const nEntry = rIdx === 0 ? n1 : n2;
          const oldResult = oEntry.rawEmpty
            ? { outcome: 'clean', witnesses: [], errorNames: [], shutdownTimedOut: false }
            : oEntry.prepFailure
              ? { outcome: oEntry.prepFailure.timedOut ? 'deadline' : 'failed', witnesses: [], errorNames: [], shutdownTimedOut: false, detail: `preStep failed: ${oEntry.prepFailure.stderr}` }
              : classifyOldOutcome(oEntry.files, oEntry.run, `round ${roundNum} base [${fault.group}] ${fault.id}`);
          const newResult = nEntry.rawEmpty
            ? { outcome: 'clean', witnesses: [], shutdownTimedOut: false, hasOutsideError: false, detail: 'no test files in group' }
            : nEntry.prepFailure
              ? { outcome: nEntry.prepFailure.timedOut ? 'deadline' : 'error', witnesses: [], shutdownTimedOut: false, hasOutsideError: true, detail: `preStep failed: ${nEntry.prepFailure.stderr}` }
              : classifyNewOutcome(nEntry.files, nEntry.run, oldResult.errorNames, `round ${roundNum} candidate [${fault.group}] ${fault.id}`);

          if (oldResult.shutdownTimedOut) summary.uncleanExits += 1;
          if (newResult.shutdownTimedOut) summary.uncleanExits += 1;
          rounds.push({ round: roundNum, sideOrder: ['candidate', 'base'], old: oldResult, new: newResult });
        }
        judged = judgeFault(rounds);
      }

      summary.total += 1;
      if (judged.verdict === 'kept') summary.kept += 1;
      else if (judged.verdict === 'lost') summary.lost += 1;
      else if (judged.verdict === 'unprotected') summary.unprotected += 1;
      else summary.unresolved += 1;
      if (judged.gained) summary.gained += 1;

      faultEntries.push({
        id: fault.id,
        group: fault.group,
        file: fault.file,
        range: fault.range,
        kind: fault.kind,
        verdict: judged.verdict,
        gained: judged.gained,
        oldSkipped: skippedOld,
        rounds,
      });
    }

    summary.ok = summary.lost === 0 && summary.unresolved === 0 && summary.uncleanExits === 0;
    if (interrupted) {
      throw new Error(`Interrupted by ${interrupted} before completion`);
    }
    return {
      schema: FAULT_PAIR_SCHEMA,
      attemptId: randomUUID(),
      package: pkg,
      baseCommit,
      candidateCommit,
      lockfileDigests: { base: baseLockDigest, candidate: candLockDigest },
      manifestDigest: manifestDigest ?? sha256Hex(JSON.stringify(validated)),
      vitestVersion: vitestVersions.candidate ?? vitestVersions.base ?? 'unknown',
      vitestVersions: {
        base: vitestVersions.base ?? 'unknown',
        candidate: vitestVersions.candidate ?? 'unknown',
      },
      settings: {
        seed,
        retry: 0,
        maxWorkers,
        jobs,
        timeoutMs,
        rounds: 2,
        installMethod,
        env: { CI: '1', VITEST_SKIP_INSTALL_CHECKS: '1' },
      },
      timing: {
        startupMs: Number(timing.startupMs.toFixed(1)),
        testMs: Number(timing.testMs.toFixed(1)),
        preStepMs: Number(timing.preStepMs.toFixed(1)),
        peakRssBytes: timing.peakRssBytes,
        runnerStarts: timing.runnerStarts,
      },
      groups: validated.groups.map((g) => ({
        name: g.name,
        baseTests: g.tests,
        candidateTests: newTestsByGroup.get(g.name),
        baseSpecs: groupBaseSpecs.get(g.name) ?? [],
        candidateSpecs: groupCandSpecs.get(g.name) ?? [],
      })),
      targets: validated.targets,
      summary,
      elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      faults: faultEntries,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    for (const dir of [...ownedWorktrees].reverse()) {
      try {
        const res = await callGitWorktree(['remove', '--force', dir], canonicalRoot, { cleanup: true });
        const stillRegistered = isWorktreeRegistered(canonicalRoot, dir);
        if (res.timedOut || res.signal || (res.code !== 0 && (stillRegistered || existsSync(dir)))) {
          cleanupErrors.push(`Failed to remove worktree ${dir}: ${res.stderr || res.signal || `exit ${res.code}`}`);
        }
      } catch (error) {
        cleanupErrors.push(`Failed to remove worktree ${dir}: ${error.message}`);
      }
    }
    if (cleanupErrors.length === 0) {
      rmSync(scratch, { recursive: true, force: true });
    }
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    if (cleanupErrors.length > 0) {
      for (const msg of cleanupErrors) console.error(msg);
      if (!primaryError) {
        const prefix = interrupted ? `Interrupted by ${interrupted}; ` : '';
        throw new Error(`${prefix}Worktree cleanup failed:\n${cleanupErrors.join('\n')}`);
      }
    } else if (interrupted && !primaryError) {
      throw new Error(`Interrupted by ${interrupted} before receipt was written`);
    }
  }
}

export function formatSummaryLine(evidence) {
  const s = evidence.summary;
  const unclean = s.uncleanExits ? `, unclean-exits ${s.uncleanExits}` : '';
  return `pair: total ${s.total}, kept ${s.kept}, lost ${s.lost}, unresolved ${s.unresolved}, unprotected ${s.unprotected}, gained ${s.gained}${unclean} (${evidence.elapsedSeconds}s)`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      candidate: { type: 'string' },
      manifest: { type: 'string' },
      'new-tests': { type: 'string' },
      out: { type: 'string' },
      root: { type: 'string' },
      seed: { type: 'string' },
      workers: { type: 'string' },
      jobs: { type: 'string' },
      timeout: { type: 'string' },
      json: { type: 'boolean' },
    },
  });

  requireThat(values.base && values.manifest && values['new-tests'],
    'Usage: node tooling/scripts/test-faults-pair.mjs --base <ref> [--candidate <ref>] --manifest <file> --new-tests <file> [--out <evidence.json>] [--seed <int>] [--workers <int>] [--jobs <int>] [--timeout <sec>] [--root <dir>] [--json]');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const manifestPath = resolve(values.manifest);
  const newTestsPath = resolve(values['new-tests']);
  const outPath = values.out
    ? validateOutputPath(values.out, { root, inputPaths: [manifestPath, newTestsPath, root] })
    : null;

  const manifestRaw = read(manifestPath);
  const manifest = JSON.parse(manifestRaw);
  const manifestDigest = sha256Hex(manifestRaw);
  const newTests = JSON.parse(read(newTestsPath));
  const seed = values.seed !== undefined ? Number(values.seed) : 4451;
  const maxWorkers = values.workers !== undefined ? Number(values.workers) : 1;
  const jobs = values.jobs !== undefined ? Number(values.jobs) : 1;
  const timeoutMs = values.timeout !== undefined ? Number(values.timeout) * 1000 : 30_000;
  requireThat(Number.isInteger(seed) && seed >= 0, `Invalid --seed: ${values.seed}`);
  requireThat(Number.isInteger(maxWorkers) && maxWorkers >= 1, `Invalid --workers: ${values.workers}`);
  requireThat(Number.isInteger(jobs) && jobs >= 1, `Invalid --jobs: ${values.jobs}`);
  requireThat(Number.isFinite(timeoutMs) && timeoutMs > 0, `Invalid --timeout: ${values.timeout}`);

  let cliInterrupted = null;
  const onCliSigInt = () => { cliInterrupted ??= 'SIGINT'; };
  const onCliSigTerm = () => { cliInterrupted ??= 'SIGTERM'; };
  process.on('SIGINT', onCliSigInt);
  process.on('SIGTERM', onCliSigTerm);
  try {
    const evidence = await runPairedReplay({
      root,
      baseRef: values.base,
      candidateRef: values.candidate ?? 'HEAD',
      manifest,
      manifestDigest,
      newTests,
      seed,
      maxWorkers,
      jobs,
      timeoutMs,
    });

    if (cliInterrupted) {
      throw new Error(`Interrupted by ${cliInterrupted} before receipt was written`);
    }
    if (outPath) {
      if (cliInterrupted) {
        throw new Error(`Interrupted by ${cliInterrupted} before receipt was written`);
      }
      writeFileAtomic(outPath, JSON.stringify(evidence, null, 2) + '\n');
    }

    if (values.json) {
      console.log(JSON.stringify(evidence, null, 2));
    } else {
      console.log(formatSummaryLine(evidence));
      for (const fault of evidence.faults) {
        if (fault.verdict === 'lost' || fault.verdict === 'unresolved') {
          const roundsText = fault.rounds.map((r) => `r${r.round}(old=${r.old.outcome},new=${r.new.outcome})`).join(' ');
          console.log(`  ${fault.verdict.toUpperCase()} ${fault.id} ${fault.file}:${fault.range.start.line} ${roundsText}`);
        }
      }
      if (evidence.summary.uncleanExits > 0) {
        console.log(`  UNCLEAN_EXITS ${evidence.summary.uncleanExits} (shutdown timeout; completed results preserved)`);
      }
    }

    if (!evidence.summary.ok || cliInterrupted) process.exitCode = 1;
  } finally {
    process.off('SIGINT', onCliSigInt);
    process.off('SIGTERM', onCliSigTerm);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
