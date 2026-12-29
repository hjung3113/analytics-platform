#!/usr/bin/env node
// Discovery-only StrykerJS 10.1.1 runner: runs Stryker on the base tree with static mutants
// included (`ignoreStatic: false`), converts Killed and hit-limit Timeout mutants to exact
// edits (`range`, `original`, `replacement`, `kind`, `id`), and appends them to a frozen
// ap.fault-manifest/v2 manifest. Stryker output is NEVER used as verification evidence.
//
// Stryker is pinned in packages/sdk/components/package.json (@stryker-mutator/core@10.1.1
// and @stryker-mutator/vitest-runner@10.1.1).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  applyEdit,
  assertProductTargets,
  checkMutantParses,
  computeFaultId,
  isForbiddenTargetPath,
  joinRepoPath,
  normalizeRelFile,
  normalizeRepoPath,
  rangeToOffsets,
  sha256Hex,
  validateManifest,
} from './test-faults-generate.mjs';
import { git, inside, read, requireThat } from './test-proof-tree.mjs';

export const STRYKER_VERSION = '10.1.1';

const DEFAULT_IGNORE_PATTERNS = ['dist', 'migrations', 'docs', 'coverage', 'storybook-static', '.turbo', '.review'];
const STRYKER_HIT_LIMIT_PATTERN = /^Hit limit reached \((\d+)\/(\d+)\)$/;

export function isHitLimitReason(reason) {
  if (typeof reason !== 'string') return false;
  const match = STRYKER_HIT_LIMIT_PATTERN.exec(reason.trim());
  return match !== null && Number(match[1]) > Number(match[2]);
}

function resolveVitestRunnerPlugin(root) {
  const pinned = join(root, 'packages/sdk/components/node_modules/@stryker-mutator/vitest-runner');
  if (existsSync(pinned)) return join(realpathSync(pinned), 'dist/src/index.js');
  return '@stryker-mutator/vitest-runner';
}

function checkPinnedStryker(root) {
  const pkgJsonPath = join(root, 'packages/sdk/components/node_modules/@stryker-mutator/core/package.json');
  requireThat(existsSync(pkgJsonPath), `Pinned Stryker ${STRYKER_VERSION} not found at ${pkgJsonPath}`);
  const installed = JSON.parse(read(pkgJsonPath)).version;
  requireThat(installed === STRYKER_VERSION, `Expected pinned Stryker ${STRYKER_VERSION}, found ${installed}`);
  const bin = join(root, 'packages/sdk/components/node_modules/.bin/stryker');
  requireThat(existsSync(bin), `Pinned Stryker binary not found at ${bin}`);
  return bin;
}

/** Resolves mutation globs and filters out every oracle member discovered via Vitest resolved config. */
export function selectStrykerTargets({ root, pkg, testFiles, mutate, configFile }) {
  const canonicalRoot = realpathSync(resolve(root));
  const normPkg = normalizeRepoPath(pkg, 'pkg');
  const pkgPath = join(canonicalRoot, normPkg);
  requireThat(existsSync(pkgPath) && statSync(pkgPath).isDirectory(), `Package directory not found: ${normPkg}`);
  const canonicalPkgDir = realpathSync(pkgPath);
  requireThat(inside(canonicalRoot, canonicalPkgDir), `Package directory escapes repository: ${normPkg}`);
  requireThat(Array.isArray(testFiles) && testFiles.length > 0, 'testFiles must be non-empty');
  requireThat(Array.isArray(mutate) && mutate.length > 0, 'mutate globs must be non-empty');

  const normTests = [...new Set(testFiles.map((f) => normalizeRelFile(f, 'testFiles')))].sort();
  for (const file of normTests) {
    const full = join(canonicalPkgDir, file);
    requireThat(existsSync(full) && statSync(full).isFile() && inside(canonicalPkgDir, realpathSync(full)),
      `Requested test file does not exist in ${normPkg}: ${file}`);
  }

  const lsArgs = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  if (normPkg !== '.') lsArgs.push('--', normPkg);
  const prefix = normPkg === '.' ? '' : `${normPkg}/`;
  const pkgFiles = git(canonicalRoot, ...lsArgs)
    .split('\0')
    .filter((f) => f && (!prefix || f.startsWith(prefix)) && existsSync(join(canonicalRoot, f)))
    .map((f) => (prefix ? f.slice(prefix.length) : f))
    .filter((f) => !DEFAULT_IGNORE_PATTERNS.includes(f.split('/')[0]));

  const selected = new Set();
  for (const rawPattern of mutate) {
    const negated = rawPattern.startsWith('!');
    const pattern = (negated ? rawPattern.slice(1) : rawPattern).replace(/^\.\//, '');
    const matched = pkgFiles.filter((file) => posix.matchesGlob(file, pattern));
    if (negated) for (const file of matched) selected.delete(file);
    else for (const file of matched) selected.add(file);
  }

  // First discover the oracle set with empty faults so we can filter out inherited setups/configs/fixtures.
  const allCandidates = [...selected].sort();
  const dummyCheck = assertProductTargets({
    root: canonicalRoot,
    pkg: normPkg,
    testFiles: normTests,
    targetFiles: ['__probe__.ts'],
    configFile,
  });
  const effectiveRepoConfig = dummyCheck.packages.get(normPkg)?.config ?? null;
  const effectiveConfigFile = effectiveRepoConfig ? relative(canonicalPkgDir, join(canonicalRoot, effectiveRepoConfig)) : null;

  const targets = [];
  const excluded = [];
  for (const rel of allCandidates) {
    const repoFile = joinRepoPath(normPkg, rel);
    if (dummyCheck.oracleFiles.has(repoFile) || isForbiddenTargetPath(repoFile)) excluded.push(rel);
    else targets.push(rel);
  }
  requireThat(targets.length > 0,
    `No product files remain to mutate in ${normPkg} after excluding oracle members${excluded.length ? ` (excluded: ${excluded.join(', ')})` : ''}`);

  return { canonicalRoot, canonicalPkgDir, normPkg, configFile: effectiveConfigFile, testFiles: normTests, targets, excluded, oracleFiles: dummyCheck.oracleFiles };
}

/** Converts Killed and hit-limit Timeout mutants from a Stryker report into exact manifest edits. */
export function mutantsToEdits(report, { group }) {
  requireThat(report && typeof report === 'object' && report.files && typeof report.files === 'object',
    'Stryker report is missing "files" object');
  const targets = {};
  const edits = [];
  const skipped = [];

  for (const [rawFile, info] of Object.entries(report.files)) {
    const file = normalizeRelFile(rawFile, 'files key');
    requireThat(typeof info?.source === 'string', `Stryker report missing source for ${file}`);
    const source = info.source;
    targets[file] = sha256Hex(source);

    for (const mutant of info.mutants ?? []) {
      const keep = mutant.status === 'Killed' || (mutant.status === 'Timeout' && isHitLimitReason(mutant.statusReason));
      if (!keep) continue;
      const range = {
        start: { line: mutant.location.start.line, column: mutant.location.start.column },
        end: { line: mutant.location.end.line, column: mutant.location.end.column },
      };
      const [start, end] = rangeToOffsets(source, range);
      const original = source.slice(start, end);
      const replacement = mutant.replacement ?? '';
      if (original === replacement) {
        skipped.push({ file, reason: 'no-op' });
        continue;
      }
      const kind = `stryker:${mutant.mutatorName}`;
      const id = computeFaultId({ group, file, range, kind, original, replacement });
      const edit = { id, group, file, range, original, replacement, kind };
      const mutated = applyEdit(source, edit);
      const parse = checkMutantParses(file, mutated);
      if (!parse.ok) {
        skipped.push({ file, reason: parse.reason });
        continue;
      }
      edits.push(edit);
    }
  }
  return { targets, edits, skipped };
}

function spawnStryker(bin, args, cwd) {
  return new Promise((accept, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-8000); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once('error', reject);
    child.once('close', (code, signal) => accept({ code: code ?? -1, signal, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

export async function discoverStrykerFaults({
  root,
  pkg,
  group,
  testFiles,
  mutate,
  manifest = null,
  configFile,
  concurrency = 2,
  executeRunner,
}) {
  requireThat(typeof group === 'string' && group.length > 0, 'group is required');
  requireThat(Number.isInteger(concurrency) && concurrency >= 1, `Invalid concurrency: ${concurrency}`);

  const resolved = selectStrykerTargets({ root, pkg, testFiles, mutate, configFile });
  let headCommit;
  if (existsSync(join(resolved.canonicalRoot, '.git'))) {
    try { headCommit = git(resolved.canonicalRoot, 'rev-parse', 'HEAD'); } catch { /* empty repo */ }
  }
  if (manifest) {
    requireThat(manifest.baseCommit, 'Manifest is missing pinned baseCommit; refusing Stryker append');
    requireThat(headCommit === manifest.baseCommit,
      `Stryker discovery HEAD (${headCommit ?? 'unknown'}) does not match manifest baseCommit (${manifest.baseCommit})`);
  }
  const pinnedBaseCommit = manifest ? manifest.baseCommit : headCommit;
  const bin = executeRunner ? 'stryker' : checkPinnedStryker(resolved.canonicalRoot);

  const pkgDepth = resolved.normPkg === '.' ? 0 : resolved.normPkg.split('/').length;
  requireThat(pkgDepth >= 2,
    `Cannot place a gitignored Stryker sandbox at package depth ${pkgDepth} for ${resolved.normPkg}`);

  const attemptDir = mkdtempSync(join(tmpdir(), 'test-faults-stryker-'));
  const reviewDir = join(resolved.canonicalRoot, '.review');
  const createdReviewDir = !existsSync(reviewDir);
  mkdirSync(reviewDir, { recursive: true });
  // Stryker creates `<tempDirName>/sandbox-*`, so `tempDirName` must sit one level above the package depth.
  // Depth-2 packages reuse `.review` directly (Stryker removes its own `sandbox-*` via `cleanTempDir: true`);
  // depth >= 3 packages get a unique `stryker-sandbox-*` dir (nested further when depth > 3) removed in `finally`.
  const ownedSandboxDir = pkgDepth === 2 ? null : mkdtempSync(join(reviewDir, 'stryker-sandbox-'));
  const extraLevels = pkgDepth > 3 ? Array.from({ length: pkgDepth - 3 }, (_, i) => `d${i + 1}`) : [];
  const tempDirName = ownedSandboxDir
    ? (extraLevels.length > 0 ? join(ownedSandboxDir, ...extraLevels) : ownedSandboxDir)
    : reviewDir;
  const sandboxDir = ownedSandboxDir ?? tempDirName;
  const strykerConfigPath = join(attemptDir, 'stryker.json');
  const reportFile = join(attemptDir, 'report.json');

  const config = {
    testRunner: 'vitest',
    plugins: [resolveVitestRunnerPlugin(resolved.canonicalRoot)],
    vitest: resolved.configFile ? { configFile: resolved.configFile, related: false } : { related: false },
    mutate: resolved.targets,
    testFiles: resolved.testFiles,
    coverageAnalysis: 'perTest',
    disableBail: true,
    concurrency,
    incremental: false,
    timeoutMS: 8000,
    timeoutFactor: 2.5,
    dryRunTimeoutMinutes: 5,
    reporters: ['json', 'progress-append-only'],
    jsonReporter: { fileName: reportFile },
    tempDirName,
    cleanTempDir: ownedSandboxDir === null,
    ignoreStatic: false, // Static mutants are always included for discovery.
    ignorePatterns: DEFAULT_IGNORE_PATTERNS,
  };

  try {
    writeFileSync(strykerConfigPath, JSON.stringify(config, null, 2) + '\n');
    const exec = executeRunner
      ? await executeRunner({ bin, args: ['run', strykerConfigPath], cwd: resolved.canonicalPkgDir, reportFile, sandboxDir, config })
      : await spawnStryker(bin, ['run', strykerConfigPath], resolved.canonicalPkgDir);

    requireThat(!exec.signal && exec.code === 0,
      `Stryker failed (exit ${exec.code}${exec.signal ? `, signal ${exec.signal}` : ''})${exec.stderr ? `\n${exec.stderr}` : ''}`);
    requireThat(existsSync(reportFile), `Stryker exited 0 without writing report: ${reportFile}`);

    const report = JSON.parse(read(reportFile));
    const discovered = mutantsToEdits(report, { group });

    const targets = manifest ? { ...manifest.targets } : {};
    for (const [file, digest] of Object.entries(discovered.targets)) {
      if (Object.hasOwn(targets, file)) {
        requireThat(targets[file] === digest, `Stryker target digest mismatch for ${file}: manifest=${targets[file]}, stryker=${digest}`);
      } else {
        targets[file] = digest;
      }
    }

    const groups = manifest ? manifest.groups.map((g) => ({ ...g })) : [];
    if (!groups.some((g) => g.name === group)) groups.push({ name: group, tests: resolved.testFiles });

    const faults = manifest ? [...manifest.faults] : [];
    const seenIds = new Set(faults.map((f) => f.id));
    let added = 0;
    for (const edit of discovered.edits) {
      if (!seenIds.has(edit.id)) {
        seenIds.add(edit.id);
        faults.push(edit);
        added += 1;
      }
    }

    const nextManifest = validateManifest({
      schema: 'ap.fault-manifest/v2',
      package: resolved.normPkg,
      ...(pinnedBaseCommit ? { baseCommit: pinnedBaseCommit } : {}),
      groups,
      targets,
      faults,
    });
    return { manifest: nextManifest, added, skipped: discovered.skipped, targets: resolved.targets, excluded: resolved.excluded };
  } finally {
    rmSync(attemptDir, { recursive: true, force: true });
    if (ownedSandboxDir) rmSync(ownedSandboxDir, { recursive: true, force: true });
    if (createdReviewDir) {
      try { rmdirSync(reviewDir); } catch { /* leave if non-empty */ }
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      pkg: { type: 'string' },
      group: { type: 'string' },
      tests: { type: 'string' },
      manifest: { type: 'string' },
      out: { type: 'string' },
      'vitest-config': { type: 'string' },
      concurrency: { type: 'string' },
    },
  });

  requireThat(values.group && (values.out || values.manifest) && positionals.length > 0,
    'Usage: node tooling/scripts/test-faults-stryker.mjs --group <name> [--manifest <in.json>] [--out <out.json>] [--pkg <dir>] [--tests <tests.json>] [--vitest-config <file>] [--concurrency <n>] [--root <dir>] <mutate-glob>...');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const existing = values.manifest ? validateManifest(JSON.parse(read(resolve(values.manifest)))) : null;
  const pkg = values.pkg ?? existing?.package;
  requireThat(pkg, '--pkg or --manifest is required');
  const testFiles = values.tests
    ? JSON.parse(read(resolve(values.tests)))
    : existing?.groups.find((g) => g.name === values.group)?.tests;
  requireThat(Array.isArray(testFiles) && testFiles.length > 0, `No test files found for group ${values.group}; pass --tests`);

  const concurrency = values.concurrency ? Number(values.concurrency) : 2;
  const { manifest, added, skipped, excluded } = await discoverStrykerFaults({
    root,
    pkg,
    group: values.group,
    testFiles,
    mutate: positionals,
    manifest: existing,
    configFile: values['vitest-config'],
    concurrency,
  });

  const outPath = resolve(values.out ?? values.manifest);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Stryker ${STRYKER_VERSION} discovery (static included): added ${added} edits (skipped ${skipped.length}, excluded ${excluded.length} oracle) -> ${outPath}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
