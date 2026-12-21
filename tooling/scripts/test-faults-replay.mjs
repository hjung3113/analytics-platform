#!/usr/bin/env node
// Replays scripted faults in an isolated copy (reusing test-proof-tree.mjs).
// Prints one summary line each for Stryker and scripted faults when compared:
//   Stryker: caught before <N>, caught after <N>, lost <N>, gained <N>
//   Scripted: caught before <N>, caught after <N>, lost <N>, gained <N>
// Exits non-zero when lost > 0.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { databaseVariable, testScript } from './test-proof-sources.mjs';
import { git, inside, prepareTrees, read, requireThat } from './test-proof-tree.mjs';
import { compareFaults, formatVerifyLine, loadStrykerStatuses, loadXkillStatuses } from './test-faults-verify.mjs';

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
    else if (inside(root, value)) env[key] = join(tree, relative(root, value));
  }
  const basePath = (env.PATH ?? '').split(':').map((dir) => (inside(root, dir) ? join(tree, relative(root, dir)) : dir)).join(':');
  env.PATH = [join(cwd, 'node_modules/.bin'), join(tree, 'node_modules/.bin'), basePath].join(':');
  return env;
}

export function applyFaultEdits(source, fault) {
  const lines = source.split('\n');
  for (const edit of [fault, ...(fault.more ?? [])]) {
    requireThat(lines[edit.line - 1] === edit.old, `Fault line mismatch for ${fault.id} at line ${edit.line}`);
    lines[edit.line - 1] = edit.new;
  }
  return lines.join('\n');
}

function runCommand(program, args, { cwd, env, stdout = 'ignore', allowFailure = false, timeoutMs = 180_000 } = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ['ignore', stdout, 'pipe'] });
    let stderr = '';
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }, timeoutMs) : null;
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once('error', (error) => { if (timer) clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (timedOut) accept({ code: -1, signal, timedOut: true, stderr: 'Timeout' });
      else if (signal || (code !== 0 && !allowFailure)) reject(new Error(`Command failed: ${program}\n${stderr.trim()}`));
      else accept({ code, signal, timedOut: false, stderr: stderr.trim() });
    });
  });
}

function parseVitestJson(reportPath, cwd) {
  const report = JSON.parse(read(reportPath));
  const failed = [];
  const suiteErr = [];
  const realCwd = realpathSync(cwd);
  for (const file of report.testResults ?? []) {
    const name = file.name.startsWith(realCwd + '/')
      ? file.name.slice(realCwd.length + 1)
      : (file.name.startsWith(cwd + '/') ? file.name.slice(cwd.length + 1) : file.name);
    if (file.message && !file.assertionResults?.length) suiteErr.push(name);
    for (const assertion of file.assertionResults ?? []) {
      if (assertion.status === 'failed') {
        const fullName = assertion.ancestorTitles?.length
          ? [...assertion.ancestorTitles, assertion.title].join(' > ')
          : assertion.title;
        failed.push([name, fullName, (assertion.failureMessages?.[0] ?? '').slice(0, 140)]);
      }
    }
  }
  return { failed, suite_err: suiteErr, total: report.numTotalTests ?? 0 };
}

/** Replays faults against testsByGroup inside an isolated copy created by prepareTrees. */
export async function replayFaults({
  root,
  pkg = '.',
  faults,
  testsByGroup,
  keep = false,
  timeoutMs = 180_000,
  runGroup,
}) {
  const canonicalRoot = realpathSync(root);
  const base = realpathSync(tmpdir());
  const external = inside(canonicalRoot, base) ? realpathSync('/tmp') : base;
  requireThat(!inside(canonicalRoot, external), 'Scratch directory must be outside the repository');
  const scratch = mkdtempSync(join(external, 'test-faults-'));
  const current = join(scratch, 'current');
  const allTests = [...new Set([...testsByGroup.values()].flat())].map((file) => join(pkg, file));

  try {
    await prepareTrees({
      root: canonicalRoot,
      current,
      scratch,
      spec: { faults: faults.map((f) => ({ file: join(pkg, f.file) })) },
      command: runCommand,
      oracleFiles: new Set(allTests),
      namedFiles: new Map(),
    });

    const pkgCwd = join(current, pkg);
    const script = runGroup ? null : testScript(canonicalRoot, pkg);
    const runTests = runGroup ?? (async (groupTests) => {
      const out = join(scratch, 'vitest-faults.json');
      rmSync(out, { force: true });
      const env = buildIsolatedEnv(canonicalRoot, current, pkgCwd, scratch);
      const args = ['vitest', 'run', '--reporter=json', `--outputFile=${out}`, ...groupTests];
      const prefix = script.prefix ? `${script.prefix} ` : '';
      const exec = await runCommand('sh', ['-c', `${prefix}"$@"`, 'sh', ...args], {
        cwd: pkgCwd,
        env,
        allowFailure: true,
        timeoutMs,
      });
      if (exec.timedOut) return { error: 'Timeout' };
      if (!existsSync(out)) return { error: exec.stderr || 'Missing Vitest JSON output' };
      return parseVitestJson(out, pkgCwd);
    });

    const results = {};
    for (const [group, groupTests] of testsByGroup) {
      const started = performance.now();
      const baseResult = await runTests(groupTests, pkgCwd);
      requireThat(!baseResult.error && !baseResult.failed?.length && !baseResult.suite_err?.length,
        `Baseline failed for group ${group}: ${JSON.stringify(baseResult)}`);
      results[`baseline:${group}`] = {
        total: baseResult.total ?? 0,
        seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      };
    }

    for (const fault of faults) {
      const groupTests = testsByGroup.get(fault.group);
      if (!groupTests?.length) continue;
      const target = join(pkgCwd, fault.file);
      const original = read(target);
      const mutated = applyFaultEdits(original, fault);
      try {
        writeFileSync(target, mutated);
        results[fault.id] = await runTests(groupTests, pkgCwd);
      } finally {
        writeFileSync(target, original);
      }
    }

    return { results, tree: keep ? scratch : undefined };
  } finally {
    if (!keep) rmSync(scratch, { recursive: true, force: true });
  }
}

const splitPaths = (value) => value.split(',').map((item) => item.trim()).filter(Boolean);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      pkg: { type: 'string' },
      faults: { type: 'string' },
      out: { type: 'string' },
      baseline: { type: 'string' },
      'stryker-before': { type: 'string' },
      'stryker-after': { type: 'string' },
      timeout: { type: 'string' },
      keep: { type: 'boolean' },
    },
  });

  requireThat(values.faults && values.out && positionals.length > 0,
    'Usage: node tooling/scripts/test-faults-replay.mjs --faults <faults.json> --out <xkill.json> [--pkg <dir>] [--baseline <before-xkill.json>] [--stryker-before <a.json>] [--stryker-after <b.json>] [--keep] <group>=<tests.json>...');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const faults = JSON.parse(read(resolve(values.faults)));
  const testsByGroup = new Map();
  for (const spec of positionals) {
    const eq = spec.indexOf('=');
    requireThat(eq > 0, `Expected <group>=<tests.json>, got: ${spec}`);
    testsByGroup.set(spec.slice(0, eq), JSON.parse(read(resolve(spec.slice(eq + 1)))));
  }
  const timeoutMs = values.timeout ? Number(values.timeout) * 1000 : 180_000;
  requireThat(Number.isFinite(timeoutMs) && timeoutMs > 0, `Invalid --timeout: ${values.timeout}`);

  const { results, tree } = await replayFaults({
    root,
    pkg: values.pkg ?? '.',
    faults,
    testsByGroup,
    keep: Boolean(values.keep),
    timeoutMs,
  });

  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(results, null, 2) + '\n');
  if (tree) console.log(`Kept isolated tree: ${tree}`);

  let totalLost = 0;
  if (values['stryker-before'] && values['stryker-after']) {
    const res = compareFaults(loadStrykerStatuses(splitPaths(values['stryker-before'])), loadStrykerStatuses(splitPaths(values['stryker-after'])));
    console.log(formatVerifyLine('Stryker', res));
    totalLost += res.lost;
  }
  if (values.baseline) {
    const res = compareFaults(loadXkillStatuses(splitPaths(values.baseline)), loadXkillStatuses([outPath]));
    console.log(formatVerifyLine('Scripted', res));
    totalLost += res.lost;
  }
  if (totalLost > 0) process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
