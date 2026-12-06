// Builds the nine release packages — the SDK five plus release unit 2 (@ap/app-host, @ap/mock-server, @ap/http-adapter,
// @ap/server-conformance, ADR-0143) — and packs them into release tarballs (ADR-0056, #519).
// Usage: pnpm sdk:pack --version X.Y.Z --out <dir>   (--version defaults to 0.0.0-ci)
//
// Builds each package in dependency order (the build configs resolve siblings to the emitted declarations of the sibling),
// stages `dist` plus a generated release manifest in a temp directory outside the repo, runs `pnpm pack` there, writes
// SHA256SUMS next to the tarballs and rejects archives that carry source, tests, tsconfigs or a loose @ap/* version.
// `--out` must be absent or an empty directory (nothing in it is ever deleted); the nine tarballs + SHA256SUMS are built in
// the temp directory and moved into `--out` only after every step passed.
// The SDK five also ship their package README as `package/README.md`, readable without the repository (#1603).
// Tracked files are never touched; the only repo writes are the git-ignored `packages/<...>/dist` folders.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { SDK_PACKAGES, distTarget, releasePackages, releaseSourceEntries } from './sdk-exports.mjs';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCOPE = '@ap/';

function fail(message) {
  throw new Error(message);
}

function oneLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) fail(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = result.stderr || result.stdout || `exit ${result.status ?? 'unknown'}`;
    fail(`${command} ${args.join(' ')} failed (${result.status}): ${oneLine(detail).slice(0, 1500)}`);
  }
  return result.stdout;
}

function parseArgs(argv) {
  const options = { version: '0.0.0-ci', out: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--version' || flag === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) fail(`${flag} needs a value`);
      options[flag.slice(2)] = value;
      i += 1;
    } else {
      fail(`unknown argument ${flag} (usage: sdk-pack --version X.Y.Z --out <dir>)`);
    }
  }
  if (!options.out) fail('--out <dir> is required');
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.version)) fail(`--version ${options.version} is not a SemVer`);
  return options;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`cannot read ${path}: ${error.message}`);
  }
}

/**
 * The release manifest of one package. Siblings (`@ap/*`) become peers at exactly the release version, never dependencies: a
 * consumer installs every tarball by URL, and pnpm's default `blockExoticSubdeps` rejects a URL-resolved package that a
 * dependency pulls in (`ERR_PNPM_EXOTIC_SUBDEP`, #806). As peers they resolve to the consumer's own direct URL dependencies.
 */
export function releaseManifest(name, source, version) {
  const exports = {};
  for (const [subpath, target] of releaseSourceEntries(source)) exports[subpath] = distTarget(target, `${name} exports["${subpath}"]`);
  if (Object.keys(exports).length === 0) fail(`${name}: source manifest has no exports`);
  const external = Object.fromEntries(Object.entries(source.dependencies ?? {}).filter(([dep]) => !dep.startsWith(SCOPE)));
  const siblings = Object.fromEntries(Object.keys(source.dependencies ?? {}).filter((dep) => dep.startsWith(SCOPE)).map((dep) => [dep, version]));
  const manifest = {
    name: source.name,
    version,
    type: 'module',
    exports,
    // The SDK five ship their package README beside dist (#1603); the release unit 2 packages carry none.
    files: SDK_PACKAGES.includes(name) ? ['dist', 'README.md'] : ['dist'],
  };
  // Keeps tree-shaking for consumers: without it a bundler keeps every module a barrel re-exports (@ap/ui, #706).
  if (source.sideEffects !== undefined) manifest.sideEffects = source.sideEffects;
  if (Object.keys(external).length > 0) manifest.dependencies = external;
  // `@ap/components/testing` imports vitest: an optional peer whose range spans the Vitest majors a consumer kit may run (#3030).
  if (name === 'components' && !(source.peerDependencies?.vitest && source.peerDependenciesMeta?.vitest?.optional === true)) {
    fail('@ap/components must declare vitest as an optional peer (peerDependencies + peerDependenciesMeta) for its testing entry');
  }
  const peerDependencies = { ...source.peerDependencies, ...siblings };
  if (Object.keys(peerDependencies).length > 0) manifest.peerDependencies = peerDependencies;
  if (source.peerDependenciesMeta !== undefined) manifest.peerDependenciesMeta = source.peerDependenciesMeta;
  return manifest;
}

function archiveRelativePath(path) {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalized.split('/').includes('..') || normalized.startsWith('/')) fail(`unsafe path in packed archive: ${path}`);
  if (normalized === 'package') return '';
  if (!normalized.startsWith('package/')) fail(`unexpected packed archive path: ${path}`);
  return normalized.slice('package/'.length);
}

export function validateArchive(name, paths, manifest, version, readmeText) {
  const files = paths.map(archiveRelativePath).filter(Boolean);
  if (SDK_PACKAGES.includes(name)) {
    if (!files.includes('README.md')) fail(`${name} tarball has no README.md`);
    if (readmeText !== undefined) assertReadme(name, readmeText);
  }
  const bad = (reason, test) => {
    const hit = files.find(test);
    if (hit) fail(`${name} tarball ${reason}: ${hit}`);
  };
  bad('includes source', (path) => path === 'src' || path.startsWith('src/'));
  bad('includes a tsconfig', (path) => path.split('/').some((part) => part.startsWith('tsconfig')));
  bad('includes a test file', (path) => /(^|\/)[^/]*\.test\.[^/]+$/.test(path) || path.split('/').includes('__tests__') || path.split('/').includes('__fixtures__'));
  for (const field of ['dependencies', 'optionalDependencies']) {
    const sibling = Object.keys(manifest[field] ?? {}).find((dep) => dep.startsWith(SCOPE));
    if (sibling) fail(`${name} tarball ${field}.${sibling}: siblings must be exact-version peerDependencies (blockExoticSubdeps, #806)`);
  }
  for (const [dep, range] of Object.entries(manifest.peerDependencies ?? {})) {
    if (dep.startsWith(SCOPE) && range !== version) fail(`${name} tarball peerDependencies.${dep} is ${range}, expected exactly ${version}`);
  }
  const present = new Set(files);
  const targets = (value) => (typeof value === 'string' ? [value] : Object.values(value).flatMap(targets));
  for (const target of Object.values(manifest.exports).flatMap(targets)) {
    if (!present.has(target.slice('./'.length))) fail(`${name} tarball is missing its exports target ${target}`);
  }
}

/**
 * What keeps a package README from reading outside the repository (#1603). The README is the only text a consumer has next to
 * `dist`: a relative link, or the repository's `docs/` and `AGENTS.md`, names a file the consumer cannot open. `http(s)` links
 * and `#anchors` pass. Shared with the consumer check and the schemas bundle.
 */
export function readmeProblems(text) {
  const allowed = /^(?:https?:\/\/|#)/i;
  const problems = [];
  for (const [pattern, kind] of [
    [/!?\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, 'link'],
    [/^\s*\[[^\]]+\]:\s*(\S+)/gm, 'reference link'],
  ]) {
    for (const match of text.matchAll(pattern)) {
      if (!allowed.test(match[1])) problems.push(`${kind} to "${match[1]}"`);
    }
  }
  // A bare name of a repository file is a pointer too; inside an allowed http(s) URL it is not.
  for (const [, token] of text.replace(/https?:\/\/\S+/gi, '').matchAll(/(AGENTS\.md|docs\/)/g)) problems.push(`repository path "${token}"`);
  return [...new Set(problems)];
}

/** A README that reads without the repository, or a failure naming the package and what points outside. */
export function assertReadme(name, text) {
  if (!text?.trim()) fail(`${name} README.md is empty`);
  const problems = readmeProblems(text);
  if (problems.length > 0) fail(`${name} README.md is not readable without the repository: ${problems.join(', ')}`);
}

/** `--out` is never cleaned: it must be absent or an empty directory, so a failed run cannot destroy an earlier release. */
function assertOutDirFree(outDir) {
  if (!existsSync(outDir)) return;
  if (!statSync(outDir).isDirectory()) fail(`--out ${outDir} exists and is not a directory`);
  if (readdirSync(outDir).length > 0) fail(`--out ${outDir} is not empty; pass a new or empty directory (nothing is deleted)`);
}

/** Every `.js`/`.d.ts` file of a built dist tree, as absolute paths. */
function distTextFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...distTextFiles(path));
    else if (/\.(?:js|mjs|cjs)$/.test(entry.name) || /\.d\.(?:ts|mts|cts)$/.test(entry.name)) files.push(path);
  }
  return files;
}

/**
 * Replaces JS comments with a space, leaving string and template contents untouched, so a `/*` or `//` inside a string
 * cannot hide a later import and a comment between `from`/`import(` and the specifier cannot hide one either.
 * Regex literals are not tracked; a quote inside one can only make the scan stricter or lose sync until the next quote.
 */
export function maskComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? text.length : end + 2;
    } else if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i + 2);
      out += ' ';
      i = end === -1 ? text.length : end;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * A dist file may only import `@ap/*` packages the release manifest declares as peers (or the package itself): siblings
 * resolve to the consumer's own URL installs (ADR-0056), so an undeclared sibling import breaks outside consumers.
 */
export function validateImports(name, files, manifest) {
  const allowed = new Set([manifest.name, ...Object.keys(manifest.peerDependencies ?? {})]);
  for (const file of files) {
    if (!/^dist\/.+\.(?:js|mjs|cjs)$/.test(file.path) && !/^dist\/.+\.d\.(?:ts|mts|cts)$/.test(file.path)) continue;
    const code = maskComments(file.text);
    for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*(['"])(@ap\/[^'"]+)\1/g)) {
      const specifier = match[2];
      const packageName = specifier.split('/').slice(0, 2).join('/');
      if (!allowed.has(packageName)) {
        fail(`${name} dist imports ${specifier} in ${file.path}, but ${packageName} is not a peerDependencies entry`);
      }
    }
  }
}

function main() {
  const { version, out } = parseArgs(process.argv.slice(2));
  const outDir = resolve(out);
  const staging = mkdtempSync(join(tmpdir(), 'ap-sdk-pack-'));
  try {
    const relativeStaging = relative(repoRoot, staging);
    if (relativeStaging === '' || !relativeStaging.startsWith(`..${sep}`)) fail('staging directory must be outside the repository');
    assertOutDirFree(outDir);
    const collected = join(staging, 'out');
    mkdirSync(collected);

    const tarballs = [];
    for (const { name, dir } of releasePackages()) {
      const packageRoot = join(repoRoot, dir);
      const source = readJson(join(packageRoot, 'package.json'));
      // dist is git-ignored; clearing it keeps a deleted source file from lingering in the tarball.
      rmSync(join(packageRoot, 'dist'), { recursive: true, force: true });
      process.stdout.write(`sdk:pack build ${source.name}\n`);
      run('pnpm', ['--filter', source.name, 'run', 'build'], repoRoot);
      if (!existsSync(join(packageRoot, 'dist'))) fail(`${source.name} build produced no dist`);

      const manifest = releaseManifest(name, source, version);
      const stage = join(staging, name);
      mkdirSync(stage);
      cpSync(join(packageRoot, 'dist'), join(stage, 'dist'), { recursive: true });
      if (SDK_PACKAGES.includes(name)) cpSync(join(packageRoot, 'README.md'), join(stage, 'README.md'));
      writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

      const packDir = join(staging, `pack-${name}`);
      mkdirSync(packDir);
      run('pnpm', ['pack', '--pack-destination', packDir], stage);
      const packed = readdirSync(packDir).filter((file) => file.endsWith('.tgz'));
      if (packed.length !== 1) fail(`${source.name}: expected one tarball, found ${packed.length}`);
      const expectedName = `ap-${name}-${version}.tgz`;
      if (packed[0] !== expectedName) fail(`${source.name}: pnpm pack wrote ${packed[0]}, expected ${expectedName}`);

      const archivePaths = run('tar', ['-tzf', join(packDir, packed[0])], staging).split(/\r?\n/).filter(Boolean);
      const extracted = join(staging, `extract-${name}`);
      mkdirSync(extracted);
      run('tar', ['-xzf', join(packDir, packed[0]), '-C', extracted], staging);
      const extractedManifest = readJson(join(extracted, 'package', 'package.json'));
      validateArchive(name, archivePaths, extractedManifest, version, SDK_PACKAGES.includes(name) ? readFileSync(join(extracted, 'package', 'README.md'), 'utf8') : undefined);
      validateImports(
        name,
        distTextFiles(join(extracted, 'package', 'dist')).map((path) => ({
          path: relative(join(extracted, 'package'), path).split(sep).join('/'),
          text: readFileSync(path, 'utf8'),
        })),
        extractedManifest,
      );

      cpSync(join(packDir, packed[0]), join(collected, packed[0]));
      tarballs.push(packed[0]);
    }

    const sums = tarballs.map((file) => `${createHash('sha256').update(readFileSync(join(collected, file))).digest('hex')}  ${file}`);
    writeFileSync(join(collected, 'SHA256SUMS'), `${sums.join('\n')}\n`);
    assertOutDirFree(outDir);
    mkdirSync(outDir, { recursive: true });
    for (const file of readdirSync(collected)) cpSync(join(collected, file), join(outDir, file));
    process.stdout.write(`sdk:pack passed: ${tarballs.length} tarballs (${version}) + SHA256SUMS in ${outDir}\n`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`sdk:pack FAILED: ${oneLine(error instanceof Error ? error.message : String(error))}\n`);
    process.exitCode = 1;
  }
}
