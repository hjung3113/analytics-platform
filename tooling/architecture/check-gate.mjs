#!/usr/bin/env node
// Verified-head architecture gate (#4464). Node builtins only.
// Proves the checkout is the event head, runs the fixtures when asked, and prints what the policy
// files newly allow. Printing never changes the verdict.
// Exit: 0 pass | 1 fixture failure | 2 runtime provenance failure.
import { spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  GateIntakeError,
  openSnapshot,
  parseStrictNodePin,
  readRegularWorktreeFile,
} from './snapshot.mjs';

const CHECKOUT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VALID_EVENTS = new Set(['pull_request', 'push', 'workflow_dispatch', 'release']);
const POLICY_FILES = [
  'check-boundaries.surfaces.json',
  'check-boundaries.baseline.json',
  'check-boundaries.graph-baseline.json',
  'check-boundaries.schema-owners.json',
  'check-boundaries.schema-baseline.json',
  'owners.json',
].map((name) => `tooling/architecture/${name}`);
const RUNTIME_FILES = [
  '.nvmrc',
  'ops/platform-api/paths.mjs',
  'tooling/architecture/check-gate.mjs',
  'tooling/architecture/snapshot.mjs',
  ...POLICY_FILES,
];

// Keys that only describe a grant. A reason map's names are the grants; its values are reasons.
const PROSE = new Set(['reason', 'description', 'total']);
const REASON_MAPS = new Set(['sharedReads', 'writeExceptions']);
const bare = (key, value) => (PROSE.has(key) ? undefined : value);

/** One line per thing a policy value allows, so that a line new at head is a new allowance. */
function grants(value, path = '', out = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value)
      out.add(`${path}: ${typeof item === 'string' ? item : JSON.stringify(item, bare)}`);
  } else if (value && typeof value === 'object') {
    if (path) out.add(path); // a new role with empty lists still shows
    for (const [key, child] of Object.entries(value)) {
      if (PROSE.has(key)) continue;
      const next = path ? `${path}.${key}` : key;
      if (REASON_MAPS.has(key))
        for (const name of Object.keys(child ?? {})) out.add(`${next}: ${name}`);
      else grants(child, next, out);
    }
  } else out.add(`${path} = ${value}`);
  return out;
}

function policyGrowth(snapshot) {
  return POLICY_FILES.flatMap((rel) => {
    try {
      const before = grants(JSON.parse(snapshot.readAt(snapshot.mergeBase, rel) ?? '{}'));
      const after = grants(JSON.parse(readRegularWorktreeFile(snapshot.root, rel).text));
      return [...after].filter((line) => !before.has(line)).map((line) => `${rel}: ${line}`);
    } catch (err) {
      return [`${rel}: not compared (${String(err?.message).replaceAll('\n', ' ')})`];
    }
  });
}

function parseOptions(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: Object.fromEntries(
        ['root', 'event', 'base', 'head', 'fixtures', 'merge-nvmrc'].map((name) => [
          name,
          { type: 'string' },
        ]),
      ),
    }));
  } catch (err) {
    throw new GateIntakeError('usage-error', err.message);
  }
  const event = values.event ?? (process.env.GITHUB_EVENT_NAME || 'pull_request');
  if (!VALID_EVENTS.has(event))
    throw new GateIntakeError('usage-error', `unsupported event '${event}'`);
  return { ...values, event, root: values.root ?? CHECKOUT_ROOT };
}

function verifyNodePins(snapshot, mergeNvmrcPath) {
  const headPin = parseStrictNodePin(
    readRegularWorktreeFile(snapshot.root, '.nvmrc').text,
    `${snapshot.headSha}:.nvmrc`,
  );
  if (mergeNvmrcPath) {
    let stat;
    try {
      stat = lstatSync(mergeNvmrcPath);
    } catch (err) {
      throw new GateIntakeError('input-read-error', `merge .nvmrc: cannot stat (${err?.code})`);
    }
    if (!stat.isFile())
      throw new GateIntakeError('input-read-error', 'merge .nvmrc: expected regular file');
    const mergePin = parseStrictNodePin(readFileSync(mergeNvmrcPath, 'utf8'), mergeNvmrcPath);
    if (mergePin !== headPin)
      throw new GateIntakeError('pin-mismatch', `merge .nvmrc (${mergePin}) != head (${headPin})`);
  }
  if (process.versions.node !== headPin)
    throw new GateIntakeError(
      'pin-mismatch',
      `runtime (${process.versions.node}) != head .nvmrc (${headPin})`,
    );
}

function assertBoundRoot(root) {
  let actual;
  try {
    actual = realpathSync(resolve(root));
  } catch (err) {
    throw new GateIntakeError('input-read-error', `--root: cannot resolve (${err?.code})`);
  }
  if (actual !== realpathSync(resolve(CHECKOUT_ROOT)))
    throw new GateIntakeError('usage-error', '--root must match the running CLI checkout');
}

function runFixtures(root, rel) {
  // Omit NODE_TEST_CONTEXT so nested invocations never silently skip running the fixture file;
  // omit GITHUB_STEP_SUMMARY so synthetic runs never append to the hosting summary.
  const { NODE_TEST_CONTEXT: _ignored, GITHUB_STEP_SUMMARY: _summary, ...env } = process.env;
  const run = spawnSync(process.execPath, ['--test', join(root, rel)], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  if (!run.error) return run.status === 0 ? 0 : 1;
  console.error(`[arch-gate] [fixture-exec-failed] ${run.error.message}`);
  return 2;
}

function main() {
  const opts = parseOptions(process.argv.slice(2));
  assertBoundRoot(opts.root);

  // Provenance failures are terminal (exit 2); never run unverified fixtures.
  const snapshot = openSnapshot({
    root: opts.root,
    baseRef: opts.base,
    headSha: opts.head ?? 'HEAD',
    mode: opts.event === 'pull_request' ? 'pr' : opts.event,
  });
  snapshot.verifyCommittedRegularFiles(
    opts.fixtures ? [...RUNTIME_FILES, opts.fixtures] : RUNTIME_FILES,
  );
  verifyNodePins(snapshot, opts['merge-nvmrc']);

  const growth = snapshot.mergeBase ? policyGrowth(snapshot) : null;
  const title = growth
    ? `policy growth since ${snapshot.mergeBase}: ${growth.length || 'none'}`
    : 'policy growth: not compared (no base commit)';
  console.log(`[arch-gate] ${title}`);
  for (const line of growth ?? []) console.log(`[arch-gate]   + ${line}`);

  const exit = opts.fixtures ? runFixtures(snapshot.root, opts.fixtures) : 0;

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      const lines = [
        '### Architecture gate',
        `- event: \`${opts.event}\` head: \`${snapshot.headSha}\` base: \`${snapshot.resolvedBase ?? 'none'}\` exit: \`${exit}\``,
        `- ${title}`,
        ...(growth ?? []).map((line) => `  - \`${line}\``),
      ];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`, 'utf8');
    } catch {
      // Diagnostic summary never masks the gate verdict.
    }
  }
  if (exit === 0)
    process.stdout.write(`[arch-gate] pass event=${opts.event} head=${snapshot.headSha}\n`);
  process.exit(exit);
}

try {
  main();
} catch (err) {
  const code = err instanceof GateIntakeError ? err.code : 'unexpected-error';
  console.error(`[arch-gate] [${code}] ${err?.message ?? String(err)}`);
  process.exit(2);
}
