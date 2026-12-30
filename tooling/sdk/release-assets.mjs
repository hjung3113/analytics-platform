// Builds and checks the assets of an `sdk-vX.Y.Z` GitHub Release, and uploads them only with --upload (#2964, ADR-0143).
// Usage: node tooling/sdk/release-assets.mjs --version X.Y.Z --sha <full tag SHA> (--out <dir> | --from <dir>) [--upload]
//
// Runs from a detached checkout of the tag SHA (HEAD must equal --sha, the tree must be clean) and, in order, stopping at the
// first failure with the step named: `sdk:pack` → `sdk:schemas` → sdk-kit → sdk-kit-check → the asset set. It asserts that
// --out holds exactly the nine tarballs, ap-start-kit-<version>.tgz and SHA256SUMS, that <out>-schemas holds exactly
// contract-schemas-<version>.tgz and SHA256SUMS-schemas, and that every checksum line matches its file.
// --out must be outside the repository. With --from <dir> in place of --out nothing is built: <dir> (and <dir>-schemas) hold assets an
// earlier run built and checked, and the checkout check, the asset-set assertion and the upload run on exactly those bytes (#3726;
// the workflow's `upload` job downloads the `sdk` job's artifact and passes it here, so one dispatch builds once). Without --upload it prints the `gh release upload` command it would run (dry run,
// exit 0). With --upload it requires the Release to exist, refuses an asset of a name that is already on it (never
// --clobber), then uploads.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUNDLE_PACKAGES, parseSums } from './sdk-bundle-check.mjs';
import { listFiles } from './build-output-scan.mjs';
import { KIT_PREFIX, sha256File } from './sdk-kit.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FULL_SHA = /^[0-9a-f]{40}$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SCHEMAS_SUFFIX = '-schemas';
const ASSET_SET_STEP = 'asset set';

function fail(message) {
  throw new Error(message);
}

function oneLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

export function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--upload') {
      options.upload = true;
    } else if (flag === '--version' || flag === '--sha' || flag === '--out' || flag === '--from') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) fail(`${flag} needs a value`);
      options[flag.slice(2)] = value;
      i += 1;
    } else {
      fail(`unknown argument ${flag} (usage: release-assets --version X.Y.Z --sha <full tag SHA> (--out <dir> | --from <dir>) [--upload])`);
    }
  }
  for (const required of ['version', 'sha']) {
    if (!options[required]) fail(`--${required} is required`);
  }
  if (options.out && options.from) fail('--out and --from exclude each other');
  if (!options.out && !options.from) fail('--out is required (or --from <dir> for assets already built)');
  if (!SEMVER.test(options.version)) fail(`--version ${options.version} is not a SemVer`);
  if (!FULL_SHA.test(options.sha)) fail(`--sha ${options.sha} is not a full 40-hex commit SHA`);
  const parsed = { version: options.version, sha: options.sha, out: resolve(options.out ?? options.from), upload: options.upload === true };
  return options.from ? { ...parsed, from: true } : parsed;
}

export function schemasDir(out) {
  return `${out}${SCHEMAS_SUFFIX}`;
}

/** The files of a complete release by directory: `release` is --out, `schemas` is <out>-schemas. */
export function expectedAssets(version) {
  const tarballs = BUNDLE_PACKAGES.map((name) => `ap-${name}-${version}.tgz`);
  return {
    release: [...tarballs, `${KIT_PREFIX}${version}.tgz`, 'SHA256SUMS'],
    schemas: [`contract-schemas-${version}.tgz`, 'SHA256SUMS-schemas'],
  };
}

/** The build and check steps, in order: the same commands the CI SDK step runs (`.github/workflows/ci.yml`). */
export function buildSteps(version, out) {
  return [
    { name: 'sdk:pack', command: 'pnpm', args: ['sdk:pack', '--version', version, '--out', out] },
    { name: 'sdk:schemas', command: 'pnpm', args: ['sdk:schemas', '--version', version, '--out', schemasDir(out)] },
    { name: 'sdk-kit', command: 'node', args: ['tooling/sdk/sdk-kit.mjs', '--tarballs', out] },
    { name: 'sdk-kit-check', command: 'node', args: ['tooling/sdk/sdk-kit-check.mjs', out] },
  ];
}

/** Failures of one directory: it holds exactly `files` (the last of which is its checksum file) and every line matches. */
function directoryFailures(dir, files) {
  const sumsFile = files[files.length - 1];
  if (!existsSync(dir)) return [`${dir} is missing`];
  const present = listFiles(dir);
  const failures = [
    ...files.filter((file) => !present.includes(file)).map((file) => `${dir} is missing ${file}`),
    ...present.filter((file) => !files.includes(file)).map((file) => `${dir} holds ${file}, which is not a release asset`),
  ];
  const sumsPath = join(dir, sumsFile);
  if (!present.includes(sumsFile)) return failures;
  let sums;
  try {
    sums = parseSums(readFileSync(sumsPath, 'utf8'));
  } catch (error) {
    return [...failures, `${sumsFile}: ${error.message}`];
  }
  for (const file of files.slice(0, -1)) {
    if (!sums.has(file)) failures.push(`${sumsFile} does not list ${file}`);
    else if (present.includes(file) && sums.get(file) !== sha256File(join(dir, file))) failures.push(`${file} does not match ${sumsFile}`);
  }
  for (const listed of sums.keys()) {
    if (!files.includes(listed)) failures.push(`${sumsFile} lists ${listed}, which is not a release asset`);
  }
  return failures;
}

/** The final assertion: both directories hold exactly the expected set and every checksum line matches its file. */
export function assetFailures(out, version) {
  const expected = expectedAssets(version);
  return [...directoryFailures(out, expected.release), ...directoryFailures(schemasDir(out), expected.schemas)];
}

/** Runs a command in the repository and throws on a non-zero exit. `capture` returns stdout; `optional` returns null instead of throwing. */
export function run(command, args, { capture = false, optional = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) fail(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    if (optional) return null;
    fail(`${command} ${args.join(' ')} failed (${result.status})`);
  }
  return capture ? result.stdout : '';
}

function insideRepo(path) {
  const rel = relative(repoRoot, path);
  return rel === '' || (isAbsolute(rel) === false && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** Refuses a checkout that is not the tag SHA, or has changes or untracked files. */
export function assertCheckout({ head, status, sha }) {
  if (head !== sha) fail(`HEAD is ${head}, not --sha ${sha}; check out the tag SHA (detached) first`);
  if (status.trim() !== '') fail(`the tree is not clean:\n${status.trimEnd()}`);
}

/** The `gh release upload` command of a release; `files` are absolute paths. */
export function uploadPlan(tag, files) {
  return ['gh', 'release', 'upload', tag, ...files].join(' ');
}

/**
 * Builds, checks and (with `upload`) uploads. With `from`, `out` already holds the built assets: the build is skipped and the
 * same checks run on those bytes. `runImpl` runs a command (the real one streams the build output and throws on a non-zero
 * exit). Returns whether the assets were uploaded and the command.
 */
export function releaseAssets({ version, sha, out, upload, from = false }, { run: runImpl = run } = {}) {
  if (insideRepo(out) || insideRepo(schemasDir(out))) fail(`--out ${out} is inside the repository; pass a directory outside it`);
  const head = runImpl('git', ['rev-parse', 'HEAD'], { capture: true }).trim();
  const status = runImpl('git', ['status', '--porcelain'], { capture: true });
  assertCheckout({ head, status, sha });

  for (const step of from ? [] : buildSteps(version, out)) {
    try {
      runImpl(step.command, step.args);
    } catch (error) {
      fail(`at step "${step.name}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const failures = assetFailures(out, version);
  if (failures.length > 0) fail(`at step "${ASSET_SET_STEP}":\n${failures.join('\n')}`);

  const expected = expectedAssets(version);
  const files = [...expected.release.map((file) => join(out, file)), ...expected.schemas.map((file) => join(schemasDir(out), file))];
  const tag = `sdk-v${version}`;
  const command = uploadPlan(tag, files);
  if (!upload) {
    process.stdout.write(`sdk:release-assets dry run: the assets of ${tag} are built and checked, nothing is uploaded. --upload would run:\n${command}\n`);
    return { uploaded: false, command };
  }
  const release = runImpl('gh', ['release', 'view', tag, '--json', 'assets'], { capture: true, optional: true });
  if (release === null) fail(`the Release ${tag} does not exist (gh release view); create it before --upload`);
  const existing = JSON.parse(release).assets.map((asset) => asset.name);
  const taken = files.map((file) => basename(file)).filter((name) => existing.includes(name));
  if (taken.length > 0) fail(`the Release ${tag} already has ${taken.join(', ')}; nothing is overwritten`);
  runImpl('gh', ['release', 'upload', tag, ...files]);
  process.stdout.write(`sdk:release-assets uploaded ${files.length} assets to ${tag}\n`);
  return { uploaded: true, command };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    releaseAssets(parseArgs(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`sdk:release-assets FAILED ${oneLine(error instanceof Error ? error.message : String(error))}\n`);
    process.exitCode = 1;
  }
}
