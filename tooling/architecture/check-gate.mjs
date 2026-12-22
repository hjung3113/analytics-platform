#!/usr/bin/env node
// Full verified-head architecture gate (#4464 PR 2, option f). Node builtins only.
// Exit: 0 pass | 1 policy or fixture failure | 2 invalid evidence / runtime provenance failure.
import { spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OWNERS_REL,
  collectOwnershipObservations,
  decodeOwnersPolicy,
  evaluateOwnership,
} from './owners.mjs';
import { GOVERNED_FILES, TRAILER_KEY, evaluatePolicyApproval } from './policy-approval.mjs';
import {
  GateIntakeError,
  isNormalizedPosixPath,
  openSnapshot,
  parseStrictNodePin,
  readRegularWorktreeFile,
} from './snapshot.mjs';

const CHECKOUT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VALID_EVENTS = new Set(['pull_request', 'push', 'workflow_dispatch', 'release']);
const RUNTIME_FILES = Object.freeze([
  '.nvmrc',
  'ops/platform-api/paths.mjs',
  'tooling/architecture/check-gate.mjs',
  'tooling/architecture/snapshot.mjs',
  'tooling/architecture/policy-approval.mjs',
  'tooling/architecture/owners.mjs',
]);

function parseArgs(argv) {
  const out = {
    root: CHECKOUT_ROOT,
    event: process.env.GITHUB_EVENT_NAME || 'pull_request',
    base: null,
    head: null,
    fixtures: 'tooling/architecture/check-gate.test.mjs',
    mergeNvmrc: null,
    printDigest: false,
    local: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--event') out.event = argv[++i];
    else if (a === '--base') out.base = argv[++i];
    else if (a === '--head') out.head = argv[++i];
    else if (a === '--fixtures') out.fixtures = argv[++i];
    else if (a === '--merge-nvmrc') out.mergeNvmrc = argv[++i];
    else if (a === '--print-digest') out.printDigest = true;
    else if (a === '--local') out.local = true;
    else throw new GateIntakeError('usage-error', `unknown argument '${a}'`);
  }
  if (!VALID_EVENTS.has(out.event))
    throw new GateIntakeError('usage-error', `unsupported event '${out.event}'`);
  if (out.local && Object.hasOwn(process.env, 'CI'))
    throw new GateIntakeError('usage-error', '--local is not permitted in CI');
  if (out.fixtures && !isNormalizedPosixPath(out.fixtures))
    throw new GateIntakeError('usage-error', `invalid --fixtures path '${out.fixtures}'`);
  return out;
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
  if (process.env.ARCH_GATE_TEST_ALLOW_EXTERNAL_ROOT === '1') return;
  let actual;
  try {
    actual = realpathSync(resolve(root));
  } catch (err) {
    throw new GateIntakeError('input-read-error', `--root: cannot resolve (${err?.code})`);
  }
  if (actual !== realpathSync(resolve(CHECKOUT_ROOT)))
    throw new GateIntakeError('usage-error', '--root must match the running CLI checkout');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  assertBoundRoot(opts.root);
  const mode = opts.event === 'pull_request' ? 'pr' : opts.event;
  const allowWorkingTree = opts.local && opts.printDigest;
  const runFixtures = !opts.printDigest;

  // Phase 1: Provenance failures are terminal (exit 2); never run unverified fixtures.
  const snapshot = openSnapshot({
    root: opts.root,
    baseRef: opts.base,
    headSha: opts.head ?? 'HEAD',
    mode,
    allowWorkingTree,
  });
  if (!allowWorkingTree) {
    snapshot.verifyCommittedRegularFiles(
      runFixtures ? [...RUNTIME_FILES, opts.fixtures] : [...RUNTIME_FILES],
    );
    verifyNodePins(snapshot, opts.mergeNvmrc);
  }

  if (opts.printDigest) {
    const res = evaluatePolicyApproval({ snapshot });
    if (!res.digest) {
      console.error(res.errors.map((e) => `[${e.code}] ${e.message}`).join('\n'));
      process.exit(2);
    }
    process.stdout.write(
      `digest: ${res.digest}\nrequiresApproval: ${res.requiresApproval}\nbootstrap: ${res.bootstrap}\n${TRAILER_KEY}: #<issue> v2 ${res.digest} <reason>\n`,
    );
    process.exit(0);
  }

  // Phase 2: Post-provenance policy/intake failures still execute fixtures once (exit 2 > 1 > 0).
  let checkExit = 0;
  let approval = 'ok';
  let ownerSummary = null;
  const diags = [];
  try {
    const present = GOVERNED_FILES.filter((rel) => snapshot.headEntries.has(rel));
    if (present.length) snapshot.verifyCommittedRegularFiles(present);
    const res = evaluatePolicyApproval({ snapshot });
    checkExit = res.exitCode;
    approval = res.ok ? (res.requiresApproval ? 'approved' : 'no-growth') : 'failed';
    for (const e of res.errors) diags.push(`[${e.code}] ${e.message}`);
  } catch (err) {
    checkExit = 2;
    approval = 'intake-error';
    const code = err instanceof GateIntakeError ? err.code : 'unexpected-error';
    diags.push(`[${code}] ${err?.message ?? String(err)}`);
  }

  try {
    const ownersBlob = snapshot.readHeadBlob(OWNERS_REL);
    if (ownersBlob.exists) {
      const ownersPolicy = decodeOwnersPolicy(ownersBlob.text, `${snapshot.headSha}:${OWNERS_REL}`);
      const observations = collectOwnershipObservations(snapshot);
      const ownership = evaluateOwnership({ policy: ownersPolicy, observations });
      ownerSummary = ownership.summary;
      if (ownership.findings.length > 0) {
        checkExit = Math.max(checkExit, 1);
        for (const f of ownership.findings) diags.push(`[${f.rule}] ${f.message}`);
      }
    } else if (checkExit === 0) {
      checkExit = 2;
      diags.push(`[missing-head-file] ${OWNERS_REL}: absent at ${snapshot.headSha}`);
    }
  } catch (err) {
    checkExit = Math.max(checkExit, 2);
    const code = err instanceof GateIntakeError ? err.code : 'unexpected-error';
    diags.push(`[${code}] ${err?.message ?? String(err)}`);
  }
  for (const line of diags) console.error(`[arch-gate] ${line}`);

  let fixtureExit = 0;
  if (runFixtures) {
    // Omit NODE_TEST_CONTEXT so nested invocations never silently skip running the fixture file;
    // omit GITHUB_STEP_SUMMARY so synthetic runs never append to the hosting summary.
    const {
      NODE_TEST_CONTEXT: _ignored,
      GITHUB_STEP_SUMMARY: _summary,
      ...fixtureEnv
    } = process.env;
    const run = spawnSync(process.execPath, ['--test', join(snapshot.root, opts.fixtures)], {
      cwd: snapshot.root,
      env: fixtureEnv,
      stdio: 'inherit',
    });
    if (run.error) {
      fixtureExit = 2;
      console.error(`[arch-gate] [fixture-exec-failed] ${run.error.message}`);
    } else if (run.status !== 0) fixtureExit = 1;
  }

  const finalExit = Math.max(checkExit, fixtureExit);
  const ownersNote = ownerSummary
    ? ` owners=${ownerSummary.nonRootMembers} contexts=${ownerSummary.supportedContexts} serverModules=${ownerSummary.serverModules} devMockRoots=${ownerSummary.devMockRoots}`
    : '';
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      const lines = [
        '### Architecture gate (full)',
        `- event: \`${opts.event}\` head: \`${snapshot.headSha}\` base: \`${snapshot.resolvedBase ?? 'none'}\` merge-base: \`${snapshot.mergeBase ?? 'none'}\` approval: \`${approval}\` exit: \`${finalExit}\`${ownersNote ? ` (${ownersNote.trim()})` : ''}`,
        ...diags.map((d) => `- ${d.replaceAll('\n', ' ')}`),
      ];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`, 'utf8');
    } catch {
      // Diagnostic summary never masks the gate verdict.
    }
  }
  if (finalExit === 0)
    process.stdout.write(
      `[arch-gate] pass event=${opts.event} head=${snapshot.headSha} approval=${approval}${ownersNote}\n`,
    );
  process.exit(finalExit);
}

try {
  main();
} catch (err) {
  const code = err instanceof GateIntakeError ? err.code : 'unexpected-error';
  console.error(`[arch-gate] [${code}] ${err?.message ?? String(err)}`);
  process.exit(2);
}
