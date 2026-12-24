#!/usr/bin/env node
// #2181: a report, with one gate: the runtime cycle count may not rise above RUNTIME_CYCLE_LIMIT (exit 3). Counts what knip finds unused (files, exports, types, dependencies) across the workspace and what
// madge finds circular inside the SDK (packages/sdk), once with type-only imports and once without (the runtime cycles).
// CI runs the whole report on main pushes and manual runs only (the `static-report` job). A PR that changes SDK code runs `--runtime-cycles`, the gate alone.
// Knip stays report-only under #2181.
// Separate from tooling/scripts/quality-report.mjs (#3219), which lists source patterns for review rounds.
//
//   node tooling/scripts/static-report.mjs [--out <dir>]   writes knip.json, cycles.json, cycles-runtime.json and summary.md to <dir>
//                                                         (default: a temp dir), prints the summary, appends it to $GITHUB_STEP_SUMMARY
//   node tooling/scripts/static-report.mjs --runtime-cycles   only the gate: prints the runtime cycles when they are above the limit; writes no file
//   node tooling/scripts/static-report.mjs --self-test
// Exit status: 0 = done, 1 = a tool could not run or its output was not JSON, 2 = usage, 3 = the runtime (type imports excluded)
// cycle count is above RUNTIME_CYCLE_LIMIT. CI passes 1 with a warning (owner 2026-12-07).
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
// Pinned here, not in package.json: the report runs through `pnpm dlx`, so the tools stay out of the install every job does.
const KNIP = 'knip@6.45.1';
const MADGE = 'madge@8.0.0';
// Configs knip loads refuse to evaluate without these. Stubs only: knip reads the configs, nothing connects or builds.
// apps/platform-e2e/playwright.real.config.ts validates a throwaway database target (tests-real/database-safety.ts);
// apps/platform-web/vite.config.ts needs an assembly module unless the production-graph check mode is on (scripts/assembly-choice.ts).
export const KNIP_ENV = Object.freeze({
  DATABASE_URL: 'postgres://platform_app:stub@localhost:5439/platform_static_report',
  DATABASE_URL_MIGRATE: 'postgres://platform_migrate:stub@localhost:5439/platform_static_report',
  WORKSPACE_ID: '00000000-0000-0000-0000-000000000001',
  AP_PROD_GRAPH_CHECK: '1',
});
const MADGE_ARGS = ['--circular', '--json', '--no-spinner', '--extensions', 'ts,tsx', '--exclude', '(__tests__|\\.test\\.|/dist/|node_modules)', 'packages/sdk'];
// madge reads its options through `rc`, which takes `madge_<path>` variables: skip `import type` edges for the runtime count.
const RUNTIME_ONLY = { madge_detectiveOptions__ts__skipTypeImports: 'true', madge_detectiveOptions__tsx__skipTypeImports: 'true' };

// Ratchet, not a target: the measured count (#2181). Lower it in the PR that removes a cycle; raising it needs the owner.
export const RUNTIME_CYCLE_LIMIT = 0;

export const KNIP_TYPES = ['files', 'exports', 'types', 'dependencies', 'devDependencies', 'unlisted', 'binaries', 'unresolved', 'duplicates', 'enumMembers'];

/** Counts per knip issue type, from `knip --reporter json` output. */
export function knipCounts(report) {
  const counts = Object.fromEntries(KNIP_TYPES.map((type) => [type, 0]));
  for (const issue of report.issues) for (const type of KNIP_TYPES) counts[type] += issue[type]?.length ?? 0;
  return counts;
}

/** Cycle count per SDK package, from `madge --circular --json` output (paths relative to packages/sdk). */
export function cyclesByPackage(cycles) {
  const byPackage = {};
  for (const cycle of cycles) {
    const name = cycle[0].split('/')[0];
    byPackage[name] = (byPackage[name] ?? 0) + 1;
  }
  return byPackage;
}

/** True when the runtime cycle list is longer than the ratchet allows. */
export const overRuntimeLimit = (runtimeCycles) => runtimeCycles.length > RUNTIME_CYCLE_LIMIT;

export function summary({ sha, knip, cycles, runtimeCycles }) {
  const overLimit = overRuntimeLimit(runtimeCycles);
  const perPackage = (list) => Object.entries(cyclesByPackage(list)).sort(([a], [b]) => a.localeCompare(b)).map(([name, n]) => `${name} ${n}`).join(', ') || '—';
  return [
    `## Static report${sha ? ` (${sha.slice(0, 9)})` : ''}`,
    '',
    `knip (${KNIP}, unused or undeclared across the workspace):`,
    '',
    '| type | count |',
    '| --- | --- |',
    ...KNIP_TYPES.map((type) => `| ${type} | ${knip[type]} |`),
    '',
    `madge (${MADGE}, circular imports in packages/sdk): ${cycles.length} cycles (${perPackage(cycles)}); without type-only imports ${runtimeCycles.length} (${perPackage(runtimeCycles)}); limit ${RUNTIME_CYCLE_LIMIT}${overLimit ? ' — OVER THE LIMIT: a new runtime cycle fails this job' : ''}.`,
    '',
  ].join('\n');
}

/** Runs a pinned tool through pnpm dlx and parses its JSON stdout. Both tools exit 1 when they find something, so the exit status is not the verdict. */
function runJson(args, env) {
  const run = spawnSync('pnpm', ['-s', 'dlx', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 });
  try {
    return JSON.parse(run.stdout);
  } catch {
    process.stderr.write(run.stderr);
    throw new Error(`${args[0]} printed no JSON (exit ${run.status})`);
  }
}

/** The gate alone: the runtime cycles, each on one line when there are too many. `run` is replaced by the self-test. */
function runtimeCyclesOnly(run = runJson, log = console) {
  try {
    const cycles = run([MADGE, ...MADGE_ARGS], RUNTIME_ONLY);
    if (!overRuntimeLimit(cycles)) {
      log.log(`static-report: ${cycles.length} runtime cycles in packages/sdk, limit ${RUNTIME_CYCLE_LIMIT}`);
      return 0;
    }
    log.error(`static-report: ${cycles.length} runtime cycles in packages/sdk, limit ${RUNTIME_CYCLE_LIMIT}:`);
    for (const cycle of cycles) log.error(`  ${[...cycle, cycle[0]].join(' → ')}`);
    return 3;
  } catch (error) {
    log.error(`static-report: ${error.message}`);
    return 1;
  }
}

function main(args) {
  if (args.length === 1 && args[0] === '--runtime-cycles') return runtimeCyclesOnly();
  const outIndex = args.indexOf('--out');
  if (args.length !== (outIndex === -1 ? 0 : 2) || (outIndex !== -1 && !args[outIndex + 1])) {
    console.error('usage: static-report.mjs [--out <dir>] | --runtime-cycles | --self-test');
    return 2;
  }
  const out = outIndex === -1 ? mkdtempSync(join(tmpdir(), 'static-report-')) : args[outIndex + 1];
  mkdirSync(out, { recursive: true });
  try {
    const knipReport = runJson([KNIP, '--no-progress', '--reporter', 'json'], KNIP_ENV);
    const cycles = runJson([MADGE, ...MADGE_ARGS], {});
    const runtimeCycles = runJson([MADGE, ...MADGE_ARGS], RUNTIME_ONLY);
    writeFileSync(join(out, 'knip.json'), JSON.stringify(knipReport));
    writeFileSync(join(out, 'cycles.json'), JSON.stringify(cycles, null, 1));
    writeFileSync(join(out, 'cycles-runtime.json'), JSON.stringify(runtimeCycles, null, 1));
    const text = summary({ sha: process.env.GITHUB_SHA, knip: knipCounts(knipReport), cycles, runtimeCycles });
    writeFileSync(join(out, 'summary.md'), text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    console.log(text);
    console.log(`static-report: files in ${out}`);
    if (overRuntimeLimit(runtimeCycles)) {
      console.error(`static-report: ${runtimeCycles.length} runtime cycles, limit ${RUNTIME_CYCLE_LIMIT} (see cycles-runtime.json)`);
      return 3;
    }
    return 0;
  } catch (error) {
    console.error(`static-report: ${error.message}`);
    return 1;
  }
}

function selfTest() {
  let bad = 0;
  const check = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) { bad++; console.error(`FAIL ${name}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`); }
  };
  const knip = knipCounts({ issues: [
    { file: 'a.ts', files: [{ name: 'a.ts' }], exports: [{ name: 'x' }, { name: 'y' }], types: [] },
    { file: 'package.json', dependencies: [{ name: 'dep' }], owners: [{ name: '@o' }] },
  ] });
  check('knip: counts each type across files, missing lists are zero', [knip.files, knip.exports, knip.types, knip.dependencies, knip.unlisted], [1, 2, 0, 1, 0]);
  check('knip: non-issue keys (owners) are not counted', 'owners' in knip, false);
  check('madge: groups cycles by first-path package', cyclesByPackage([['kernel/src/a.ts', 'kernel/src/b.ts'], ['ui/src/c.tsx', 'kernel/src/d.ts'], ['kernel/x.ts', 'kernel/y.ts']]), { kernel: 2, ui: 1 });
  const text = summary({ sha: '0123456789abcdef', knip, cycles: [['ui/a.ts', 'ui/b.ts']], runtimeCycles: [] });
  check('summary: short SHA in the heading', text.split('\n')[0], '## Static report (012345678)');
  check('summary: cycle line with per-package counts and an empty runtime list', text.includes(`1 cycles (ui 1); without type-only imports 0 (—); limit ${RUNTIME_CYCLE_LIMIT}.`), true);
  const runtimeAtLimit = Array.from({ length: RUNTIME_CYCLE_LIMIT }, (_, i) => [`kernel/a${i}.ts`, `kernel/b${i}.ts`]);
  check('summary: at the limit is not over it', summary({ knip, cycles: [], runtimeCycles: runtimeAtLimit }).includes('OVER THE LIMIT'), false);
  check('verdict: the limit passes, one above fails (exit 3)', [overRuntimeLimit(runtimeAtLimit), overRuntimeLimit([...runtimeAtLimit, ['ui/a.ts', 'ui/b.ts']])], [false, true]);
  check('summary: one above the limit says so', summary({ knip, cycles: [], runtimeCycles: [...runtimeAtLimit, ['ui/a.ts', 'ui/b.ts']] }).includes('OVER THE LIMIT'), true);
  const lines = [];
  const log = { log: (line) => lines.push(line), error: (line) => lines.push(line) };
  const failing = () => { throw new Error('madge printed no JSON'); };
  check('gate alone: at the limit 0, above it 3, a tool failure 1',
    [() => runtimeAtLimit, () => [...runtimeAtLimit, ['ui/a.ts', 'ui/b.ts']], failing].map((run) => runtimeCyclesOnly(run, log)), [0, 3, 1]);
  check('gate alone: names the files of a cycle', lines.includes('  ui/a.ts → ui/b.ts → ui/a.ts'), true);
  check('env stubs: database targets pass the throwaway-database shape (localhost:5439, platform_<name>)', [KNIP_ENV.DATABASE_URL, KNIP_ENV.DATABASE_URL_MIGRATE].every((url) => /^postgres:\/\/platform_(app|migrate):stub@localhost:5439\/platform_[a-z_]+$/.test(url)), true);
  if (bad) { console.error(`static-report self-test: ${bad} failing`); return 1; }
  console.log('static-report self-test passed');
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  process.exit(args.length === 1 && args[0] === '--self-test' ? selfTest() : main(args));
}
