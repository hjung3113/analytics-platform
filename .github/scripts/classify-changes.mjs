// CI `changes` job (#671 B6, #1018, #1019): decides which parts of ci.yml do real work. Node builtins only (the job has no setup-node or install).
//
//   code  'false' only for a pull request with a non-empty diff whose every file is Markdown or under .agents/ and none is a Markdown file
//         that code or a test reads (CODE_READS_MD or the ops fixture manifest, #1884); the heavy steps then skip.
//   site  'false' only for a pull request with a non-empty diff that touches nothing the intro-site captures depend on (#608).
//   sdk   'false' only for a pull request whose changed files include nothing the SDK release tarballs, outside-consumer check and upgrade gate read
//         (isSdkPath: the nine release package dirs, tooling/sdk/, tooling/tsconfig/, patches/, .nvmrc, root package.json, lockfile,
//         workspace yaml, the packed SDK READMEs and the kit browser checks in apps/platform-e2e; #2658, #4467); 'true' runs those checks on the PR, which main push always runs.
//   server 'false' only for a PR with code=false, and when a known, non-empty PR or last-green-main push diff has no API integration inputs.
//   bundle 'false' only for a pull request whose every changed file is one the app's real bundle does not read (isBundleInput); 'true' builds
//         that bundle on the PR and judges its start-up size, which main push always does (#4665).
//   arch  'false' only for a pull request that changes nothing under ARCH_PATHS; the architecture gate's self-tests then skip (#4464).
//   full  'true' for a manual run with full=true (weekly cold run), and whenever this script cannot decide: the consumers then run cold
//         (turbo --force, no cache restore).
// Fail-safe: an unknown push baseline or an error classifying only the push's server range sets server=true. The other push outputs still use BEFORE.
// An undecidable event diff uses the full-run defaults for the outputs based on it. If the job itself fails, the workflow uses the full-run defaults.
//
//   node .github/scripts/classify-changes.mjs                 reads EVENT, BASE, HEAD (pull_request), BEFORE, BASELINE, SHA (push), FULL_INPUT (dispatch); writes $GITHUB_OUTPUT once
//   node .github/scripts/classify-changes.mjs --self-test
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import opsInstallationFiles from '../../ops/platform-api/scripts/backup/installation-files.json' with { type: 'json' };
import { SDK_PACKAGES, releasePackages } from '../../tooling/sdk/sdk-exports.mjs';

export const DOCS_ONLY = /(\.md$|^\.agents\/)/;
// The packer copies the README of each SDK package into its tarball and refuses one that needs the repository (sdk-pack.mjs, #4467).
const PACKED_README = new RegExp(`^packages/sdk/(?:${SDK_PACKAGES.join('|')})/README\\.md$`);
// Route docs read by the backup suite from the same manifest that builds its private installation.
const OPS_TEST_DOCS = new Set(opsInstallationFiles
  .filter((file) => file.endsWith('.md'))
  .map((file) => `ops/platform-api/${file}`));
// Markdown (or another docs-only path) that code or a test reads as input (#1884): a PR that changes only these must still run the tests, or main is the first to fail.
// When another test or script starts reading a .md file, add its path here; the self-test checks each pattern still matches a tracked file.
export const CODE_READS_MD = [
  PACKED_README,
  /^(menus\/[^/]+\/[^/]+|platform\/[^/]+)\/CHANGELOG\.md$/, // tooling/gen-menu repo-invariants: first heading = package.json version
  /^packages\/eqv\/assets\/primitives\/README\.md$/, // eqv core/renderer tests: the token table
  /^packages\/eqv\/fixtures\/[^/]+\/README\.md$/, // eqv core occurrence test
  /^docs\/architecture\/platform-api\/api\/platform-port\.md$/, // platform-port conformance integration test: the method support table
  /^docs\/architecture\/platform-api\/api\/log-knowledge\.md$/, // platform-api spec-tsv test: the log-knowledge API doc
  /^docs\/design\/features\/log-knowledge-hub\/design-v0\.6-candidate\.md$/, // platform-api spec-tsv test: the design's TSV section
  /^tooling\/sdk\/fixtures\/out-of-repo-assembly\/kit\/README\.md$/, // sdk-kit test: the README «둘째 메뉴» steps
  /^\.github\/pull_request_template\.md$/, // pr-guard self-test: the template carries every fixed section (#3745)
  /^(?:DESIGN\.md|packages\/sdk\/(?:components\/src\/(?:archetypes|chart|filters|table)|shell|ui\/src\/forms)\/DESIGN\.md)$/, // storybook design-sources test: quoted design rules
  /^docs\/design\/(?:design-system-history\.md|features\/log-lifecycle\/README\.md)$/, // storybook design-sources test: design index destinations
  /^docs\/adr\/(0058-analysis-chart-spec-union|0064-topn-bar-and-lane-timeline|0121-ordered-interval-track-sdk-piece|0175-chart-selection-feeds-next-analysis)\.md$/, // storybook design-sources test: quoted ADRs
  /^docs\/contract\//, // storybook design-sources and guidance tests: quoted contract rules
  /^\.agents\/conductor\/conductor\.json$/, // pr-guard self-test and review row: lanes.tier_full_regex (#3746); .agents/ is docs-only
];
const docsOnly = (file) => DOCS_ONLY.test(file) && !OPS_TEST_DOCS.has(file) && !CODE_READS_MD.some((pattern) => pattern.test(file));
// Feature screen sources are bundled into the demo through the `@` alias; GLOSSARY.md feeds the site's banned-term check.
const SITE_DIRS = /^(menus|platform|packages|apps\/feature-screens|apps\/platform-web|site|tooling|patches)\//;
const SITE_FILES = /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|GLOSSARY\.md|apps\/platform-e2e\/package\.json|\.github\/workflows\/(ci|pages)\.yml)$/;
const ZERO_SHA = /^0+$/;
// Everything `sdk:pack` and `sdk:consumer-check` read: the release package dirs come from the release list, so a new package is covered.
const SDK_DIRS = [...new Set(['packages/sdk/', 'tooling/sdk/', 'tooling/tsconfig/', 'patches/', ...releasePackages().map((p) => `${p.dir}/`)])];
// The upgrade gate runs the kit browser checks: their config, their specs, what the config imports and the package that brings Playwright (#4467).
// The unit tests beside the specs (*.test.mjs) run in Platform static, not in the gate.
const SDK_BROWSER_FILES = /^apps\/platform-e2e\/(?:package\.json$|playwright\.kit\.config\.ts$|tests-kit\/(?!.*\.test\.mjs$)|tests-real\/port\.ts$|contract-reporter\.ts$)/;
const SDK_ROOT_FILES = /^(\.nvmrc|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/;
export const isSdkPath = (file) => SDK_DIRS.some((dir) => file.startsWith(dir)) || SDK_ROOT_FILES.test(file) || SDK_BROWSER_FILES.test(file);

/** 'false' only for a pull request with a known diff that changes no SDK code; anything else runs the SDK kit check. */
export function sdkChanged({ event, files }) {
  if (event !== 'pull_request' || files === null) return 'true';
  return files.some((f) => isSdkPath(f) && !docsOnly(f)) ? 'true' : 'false';
}

// What cannot change the start-up script: Markdown, tests, stories, test and lint configuration, and these trees except the few files named
// after them. Tailwind also reads class names in some of them, but the limit counts JavaScript only, not CSS. Any other path counts as an
// input, so a new tree is built until it is ruled out here.
const NOT_SHIPPED = /\.md$|(?:^|\/)__tests__\/|\.(?:test|spec|stories)\.[cm]?[jt]sx?$|(?:^|\/)(?:vitest|eslint)\.[\w.]+$/;
const OUTSIDE_BUNDLE = /^(?:\.agents|\.planning|\.github|docs|ops|site|tooling|apps\/(?!platform-web\/)[^/]+)\//;
const BUNDLE_STEP_FILES = /^(?:tooling\/tsconfig\/|\.github\/(?:workflows\/ci\.yml|scripts\/classify-changes\.mjs)$|ops\/platform-api\/scripts\/release\/web-image-output-check\.mjs$|tooling\/sdk\/build-output-scan\.mjs$)/;
export const isBundleInput = (file) => !NOT_SHIPPED.test(file) && (!OUTSIDE_BUNDLE.test(file) || BUNDLE_STEP_FILES.test(file));

/** 'false' only for a pull request with a known, non-empty diff that changes no input of the real bundle; anything else builds it. */
export function bundleChanged({ event, files }) {
  if (event !== 'pull_request' || !files?.length) return 'true';
  return files.some(isBundleInput) ? 'true' : 'false';
}

// The architecture gate, the menu generator its self-test runs, and the workflow that runs them; then, by exact path, what
// they read outside those folders: the checkers' imports, the files the generator rewrites, and this classifier.
const ARCH_PATHS = new RegExp(`^(?:tooling/(?:architecture|gen-menu)/|(?:${[
  'ops/platform-api/paths.mjs',
  'tooling/eslint/src/feature-packages.js',
  'tooling/eslint/src/prefix.js',
  'apps/platform-web/src/menus.ts',
  'apps/platform-web/src/dev/mock-assembly.tsx',
  'apps/platform-web/src/style.css',
  'apps/platform-web/package.json',
  '.github/CODEOWNERS',
  '.github/workflows/ci.yml',
  '.github/scripts/classify-changes.mjs',
].map((path) => path.replaceAll('.', '\\.')).join('|')})$)`);

/** 'false' only for a pull request with a known diff that changes none of ARCH_PATHS; anything else runs the gate's self-tests. */
export function archChanged({ event, files }) {
  if (event !== 'pull_request' || files === null) return 'true';
  return files.some((f) => ARCH_PATHS.test(f) && !docsOnly(f)) ? 'true' : 'false';
}

const SERVER_PACKAGES = ['apps/platform-api', 'ops/platform-api'];
// A workspace manifest is judged by the dependency graph below (read from the checked-out PR merge ref), like any other file in its package; only the root one is setup.
const SERVER_SETUP = /^(?:\.github\/|patches\/|tooling\/(?:sdk|tsconfig)\/|(?:\.nvmrc|\.npmrc|\.pnpmfile\.[cm]?js|package\.json|pnpm-(?:lock|workspace)\.yaml|turbo\.json|\.dockerignore)$)|(?:^|\/)migrations\//;
// The snapshot's web producer and activation sit outside the relative import graph of its declaration roots.
const SNAPSHOT_PRODUCER = /^apps\/platform-web\/(?:src\/menus|scripts\/(?:assembly-choice|menu-declaration-snapshot)|vite\.config)\.ts$/;
const DECLARATION_ROOT = /^(?:menus\/[^/]+\/[^/]+|platform\/[^/]+)\/src\/(?:endpoints|index)\.ts$/;
const REPO_PATH = /^[\w./@+-]+$/;

// Read the static module clauses without installing a parser in the checkout-only job.
// Keep quoted text intact and skip comments so neither can be mistaken for a declaration.
function relativeValueImports(source) {
  const tokens = source.match(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\s]/g) ?? [];
  const code = tokens.filter((token) => !token.startsWith('//') && !token.startsWith('/*'));
  const imports = [];
  for (let i = 0; i < code.length; i++) {
    const keyword = code[i];
    if ((keyword !== 'import' && keyword !== 'export') || code[i - 1] === '.') continue;
    let next = i + 1;
    // A side-effect import has no clause or `from`.
    if (!(keyword === 'import' && /^["']/.test(code[next]))) {
      if (code[next] === 'type' && !['from', ','].includes(code[next + 1])) continue;
      const hasDefault = keyword === 'import' && /^[\w$]+$/.test(code[next] ?? '');
      if (hasDefault) {
        next += code[next + 1] === ',' ? 2 : 1; // Default binding, possibly followed by another clause.
      }
      if (code[next] === '*') next += code[next + 1] === 'as' ? 3 : 1;
      else if (code[next] === '{') {
        const end = code.indexOf('}', next + 1);
        if (end === -1) continue;
        const names = code.slice(next + 1, end).join(' ').split(',').map((name) => name.trim()).filter(Boolean);
        // `type Foo` and `type Foo as Bar` are type-only. `type as Bar` imports the value named `type`.
        if (!hasDefault && names.length && names.every((name) => /^type (?:\S+|\S+ as \S+)$/.test(name) && !/^type as \S+$/.test(name))) continue;
        next = end + 1;
      } else if (keyword === 'export') continue;
      if (code[next++] !== 'from') continue;
    }
    const literal = code[next];
    if (/^["']\.\.?(?:\/|["'])/.test(literal)) imports.push(literal.slice(1, -1));
  }
  return imports;
}

const SOURCE_EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];
const TYPED_SOURCE = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };

function declarationChanged(files, cwd) {
  const changed = new Set(files);
  if (files.some((file) => DECLARATION_ROOT.test(file) || SNAPSHOT_PRODUCER.test(file))) return true;
  const roots = git(['ls-files', '-z', 'menus/', 'platform/'], cwd).split('\0').filter((file) => DECLARATION_ROOT.test(file));
  const pending = new Set(roots);
  const isFile = (file) => statSync(join(cwd, file), { throwIfNoEntry: false })?.isFile();
  for (const file of pending) {
    if (changed.has(file)) return true;
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const source = readFileSync(join(cwd, file), 'utf8');
    for (const specifier of relativeValueImports(source)) {
      const path = posix.join(posix.dirname(file), specifier);
      if (path === '..' || path.startsWith('../')) return true;
      const extension = posix.extname(path);
      const typed = (TYPED_SOURCE[extension] ?? []).map((suffix) => path.slice(0, -extension.length) + suffix);
      const candidates = [path, ...typed, ...SOURCE_EXTENSIONS.map((suffix) => path + suffix),
        ...SOURCE_EXTENSIONS.map((suffix) => posix.join(path, 'index' + suffix))];
      // Git reports both sides of a rename. A removed candidate can have supplied the import before a fallback took over.
      if (candidates.some((candidate) => changed.has(candidate) && !isFile(candidate))) return true;
      const target = candidates.find(isFile);
      if (!target) {
        process.stderr.write(`classify-changes: unresolved declaration import ${specifier} in ${file} → server=true\n`);
        return true;
      }
      pending.add(target);
    }
  }
  return false;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const WORKSPACE_RANGE = /^(?:[*^~]|[\^~]?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/;
const WORKSPACE_ALIAS = /^((?:@[\w.-]+\/)?[\w.-]+)@(.+)$/;

export function dependencyEntries(pkg) {
  return DEPENDENCY_FIELDS.flatMap((field) => Object.entries(pkg[field] ?? {}));
}

// Local paths are relative to the declaring package. An alias names its provider before the range.
export function workspaceTargetDirectory(directory, name, version, byName) {
  const specifier = version.slice('workspace:'.length);
  if (/^\.\.?(?:\/[\w.+@-]+)+$/.test(specifier)) return posix.join(directory, specifier);
  if (WORKSPACE_RANGE.test(specifier)) return byName.get(name);
  const alias = WORKSPACE_ALIAS.exec(specifier);
  return alias && WORKSPACE_RANGE.test(alias[2]) ? byName.get(alias[1]) : undefined;
}

export function serverChanged({ event, files }, cwd) {
  if ((event !== 'pull_request' && event !== 'push') || !files?.length) return 'true';
  if (files.some((file) => !REPO_PATH.test(file) || SERVER_SETUP.test(file))) return 'true';
  const read = (file) => readFileSync(join(cwd, file), 'utf8');
  // The workspace declares plain path globs. Refuse an unfamiliar YAML form rather than reading only part of the graph.
  const block = /^packages:\n((?:[ \t]+[^\n]*\n|\n)*)/m.exec(read('pnpm-workspace.yaml'))?.[1];
  const patterns = block?.split('\n').filter((line) => line.trim() && !line.trimStart().startsWith('#'))
    .map((line) => /^  - ([\w/*-]+)$/.exec(line)?.[1]);
  if (!patterns?.length || patterns.some((pattern) => !pattern)) throw new Error('cannot read workspace package globs');
  const byName = new Map();
  const byDir = new Map();
  for (const manifest of git(['ls-files', '-z', '*/package.json'], cwd).split('\0').filter(Boolean)) {
    const dir = dirname(manifest);
    if (!patterns.some((pattern) => matchesGlob(dir, pattern))) continue;
    const pkg = JSON.parse(read(manifest));
    if (!pkg.name || byName.has(pkg.name)) throw new Error(`ambiguous workspace manifest: ${manifest}`);
    byName.set(pkg.name, dir);
    byDir.set(dir, pkg);
  }
  const serverDirs = new Set();
  const visit = (dir) => {
    if (serverDirs.has(dir)) return;
    const pkg = byDir.get(dir);
    if (!pkg) throw new Error(`missing workspace dependency: ${dir}`);
    serverDirs.add(dir);
    for (const [name, version] of dependencyEntries(pkg)) {
      if (version.startsWith('workspace:')) {
        const target = workspaceTargetDirectory(dir, name, version, byName);
        if (!byDir.has(target)) throw new Error(`unresolved workspace dependency: ${name} (${version}) in ${dir}`);
        // Integration builds and tests the server. The ESLint preset is loaded by lint alone.
        if (target === 'tooling/eslint' && !pkg.dependencies?.[name] &&
            !pkg.peerDependencies?.[name] && !pkg.optionalDependencies?.[name]) continue;
        visit(target);
      } else if (/^(?:file|link):/.test(version)) {
        throw new Error(`unresolved local dependency: ${name}`);
      }
    }
  };
  SERVER_PACKAGES.forEach(visit);
  // Relative imports, fixtures and docs read by the API tests already have to be declared for Turbo cache correctness.
  const inputs = JSON.parse(read('apps/platform-api/turbo.json')).tasks.test.inputs
    .filter((input) => input !== '$TURBO_DEFAULT$')
    .map((input) => {
      if (typeof input !== 'string') throw new Error('unrecognized API test input');
      const negated = input.startsWith('!');
      const raw = negated ? input.slice(1) : input;
      if (!raw.startsWith('$TURBO_ROOT$/') || raw.length === '$TURBO_ROOT$/'.length) {
        throw new Error(`unrecognized API test input: ${input}`);
      }
      return { negated, pattern: raw.slice('$TURBO_ROOT$/'.length) };
    });
  const includedInputs = inputs.filter((entry) => !entry.negated).map((entry) => entry.pattern);
  const excludedInputs = inputs.filter((entry) => entry.negated).map((entry) => entry.pattern);
  const matchesInputs = (file) =>
    includedInputs.some((pattern) => matchesGlob(file, pattern)) &&
    !excludedInputs.some((pattern) => matchesGlob(file, pattern));
  const inDir = (file, dirs) => [...dirs].some((dir) => file.startsWith(`${dir}/`));
  const serverInputsChanged = files.some((file) => {
    if (matchesInputs(file)) return true;
    if (docsOnly(file) || PACKED_README.test(file)) return false; // The packer reads those READMEs, the API suite does not.
    // Markdown outside every workspace is read by API tests only through a declared input, so the CODE_READS_MD entries
    // that feed other packages' tests (Storybook quotes the contract) do not reach the API suite.
    if (DOCS_ONLY.test(file) && !inDir(file, byDir.keys())) return false;
    if (inDir(file, serverDirs)) return true;
    // Only workspace files and the isolated intro site can be ruled out by the graph. Unknown trees run integration.
    return !inDir(file, byDir.keys()) && !file.startsWith('site/');
  });
  return String(serverInputsChanged || declarationChanged(files, cwd));
}

const ALL = Object.freeze({ code: 'true', site: 'true', full: 'true' });

/**
 * Pure decision. `files` is the changed-file list of the event, or null when it could not be computed.
 * event: 'pull_request' | 'push' | 'workflow_dispatch' (anything else is undecidable → everything, cold).
 */
export function classify({ event, files, fullInput }) {
  if (event === 'workflow_dispatch') return { code: 'true', site: 'true', full: String(fullInput === true || fullInput === 'true') };
  if (event === 'push') return files === null ? { ...ALL } : { code: 'true', site: 'true', full: 'false' };
  if (event !== 'pull_request' || files === null) return { ...ALL };
  const list = files.filter(Boolean);
  const nonEmpty = list.length > 0;
  const code = nonEmpty && list.every(docsOnly) ? 'false' : 'true';
  const touchesSite = list.some((f) => (!f.endsWith('.md') && SITE_DIRS.test(f)) || SITE_FILES.test(f));
  const site = nonEmpty && !touchesSite ? 'false' : 'true';
  return { code, site, full: 'false' };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const lines = (text) => text.split('\n').filter(Boolean);

// The one rule about unusual names, for this script and select-e2e.mjs: Git puts a name with a control character, a quote or a backslash in
// quotes, and one such name makes the whole change undecidable, so everything runs. No path rule ever sees a quoted name.
// `quotePath=false` leaves other letters as they are; otherwise a document with a Korean name would count as unusual.
function changedNames(range, cwd) {
  const names = lines(git(['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', ...range], cwd));
  const quoted = names.filter((name) => name.startsWith('"'));
  if (quoted.length === 0) return names;
  process.stderr.write(`classify-changes: file name that Git quotes: ${quoted.join(' ')}\n`);
  return null;
}

/** Changed files for the event, or null when the base is unknown (no baseline, or a commit this checkout lacks), git fails or a name is quoted (changedNames). */
export function changedFiles({ event, base, head, before, sha }, cwd) {
  try {
    if (event === 'pull_request') {
      if (!base || !head) return null;
      return changedNames([`${base}...${head}`], cwd);
    }
    if (event === 'push') {
      if (!before || !sha || ZERO_SHA.test(before)) return null;
      return changedNames([before, sha], cwd);
    }
  } catch (error) {
    process.stderr.write(`classify-changes: git diff failed: ${String(error.message).split('\n')[0]}\n`);
  }
  return null;
}

export function run(env, cwd) {
  const input = { event: env.EVENT, base: env.BASE, head: env.HEAD, before: env.BEFORE, sha: env.SHA };
  const files = input.event === 'workflow_dispatch' ? [] : changedFiles(input, cwd);
  if (files === null && input.event !== 'workflow_dispatch') process.stderr.write(`classify-changes: changed files unknown for ${input.event} → code=true site=true full=true\n`);
  if (!['pull_request', 'push', 'workflow_dispatch'].includes(input.event)) process.stderr.write(`classify-changes: unsupported event "${input.event}" → everything\n`);
  const result = classify({ event: input.event, files, fullInput: env.FULL_INPUT });
  return { result, files, sdk: sdkChanged({ event: input.event, files }), arch: archChanged({ event: input.event, files }), bundle: bundleChanged({ event: input.event, files }) };
}

function main() {
  const { EVENT: event, BASELINE: baseline, SHA: sha } = process.env;
  const cwd = process.cwd();
  let result = { ...ALL };
  let files = null;
  let sdk = 'true';
  let server = 'true';
  let arch = 'true';
  let bundle = 'true';
  try {
    ({ result, files, sdk, arch, bundle } = run(process.env, cwd));
    const serverFiles = event === 'push' ? changedFiles({ event, before: baseline, sha }, cwd) : files;
    server = result.code === 'false' ? 'false' : serverChanged({ event, files: serverFiles }, cwd);
  } catch (error) {
    process.stderr.write(`classify-changes: ${error.stack ?? error}\n`);
    if (event !== 'push') {
      result = { ...ALL };
      sdk = 'true';
      arch = 'true';
      bundle = 'true';
    }
  }
  if (files) process.stdout.write(`changed files:\n${files.join('\n')}\n`);
  const text = `code=${result.code}\nsite=${result.site}\nfull=${result.full}\nsdk=${sdk}\nserver=${server}\narch=${arch}\nbundle=${bundle}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
}

async function selfTest() {
  const { findBaseline } = await import('./last-green-main-sha.mjs');
  let bad = 0;
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) { bad += 1; console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } else console.log(`ok   ${name}`);
  };
  const F = 'false', T = 'true';
  const out = (code, site, full) => ({ code, site, full });
  const pr = (files) => classify({ event: 'pull_request', files });
  // Pull-request rules (unchanged since #1018): the existing code/site examples.
  check('pr: .md only → code=false', pr(['README.md', 'docs/a.md']).code, F);
  check('pr: .agents only → code=false', pr(['.agents/conductor/PROFILE.md', '.agents/skills/x/run.sh']).code, F);
  check('pr: .agents + packages ts → code=true', pr(['.agents/a.md', 'packages/kernel/src/x.ts']).code, T);
  check('pr: nested apps/x/.agents/y.ts → code=true', pr(['apps/x/.agents/y.ts']).code, T);
  check('pr: empty diff → code=true site=true', pr([]), out(T, T, F));
  check('pr: md + code → code=true', pr(['a.md', 'tooling/x.mjs']).code, T);
  check('pr: docs-only → site=false', pr(['docs/a.md', '.agents/x.md']), out(F, F, F));
  check('pr: menus ts → site=true', pr(['menus/mars/hw-time/src/x.ts']).site, T);
  check('pr: menus md only → site=false', pr(['menus/mars/hw-time/README.md']).site, F);
  check('pr: platform ts → site=true', pr(['platform/home/src/x.ts']).site, T);
  check('pr: platform ts → code=true', pr(['platform/home/src/x.ts']).code, T);
  check('pr: platform md only → site=false', pr(['platform/home/README.md']).site, F);
  check('pr: root package.json → site=true', pr(['package.json']).site, T);
  check('pr: GLOSSARY.md → site=true', pr(['GLOSSARY.md']).site, T);
  check('pr: ci.yml → site=true', pr(['.github/workflows/ci.yml']).site, T);
  check('pr: css-selectors.yml → site=false', pr(['.github/workflows/css-selectors.yml']).site, F);
  check('pr: e2e package.json → site=true', pr(['apps/platform-e2e/package.json']).site, T);
  check('pr: e2e spec only → site=false code=true', pr(['apps/platform-e2e/tests/a.spec.ts']), out(T, F, F));
  check('pr: feature-screens src → site=true', pr(['packages/feature/screens/src/a.ts']).site, T);
  check('pr: platform-api src → site=false', pr(['apps/platform-api/src/a.ts']).site, F);
  // #1884: Markdown that code reads counts as code.
  check('pr: menu CHANGELOG only → code=true', pr(['menus/mars/hw-time/CHANGELOG.md']).code, T);
  check('pr: platform CHANGELOG only → code=true', pr(['platform/home/CHANGELOG.md']).code, T);
  check('pr: eqv primitives README → code=true', pr(['packages/eqv/assets/primitives/README.md']).code, T);
  check('pr: eqv fixture README → code=true', pr(['packages/eqv/fixtures/cluster-single/README.md']).code, T);
  check('pr: platform-port API doc → code=true', pr(['docs/architecture/platform-api/api/platform-port.md']).code, T);
  check('pr: log-knowledge API doc → code=true', pr(['docs/architecture/platform-api/api/log-knowledge.md']).code, T);
  check('pr: log-knowledge design v0.6 → code=true', pr(['docs/design/features/log-knowledge-hub/design-v0.6-candidate.md']).code, T);
  check('pr: kit README → code=true', pr(['tooling/sdk/fixtures/out-of-repo-assembly/kit/README.md']).code, T);
  check('pr: backup-restore-upgrade runbook → code=true', pr(['ops/platform-api/docs/release/backup-restore-upgrade.md']).code, T);
  check('pr: release run-guide → code=true', pr(['ops/platform-api/docs/release/run-guide.md']).code, T);
  check('pr: other ops release doc (not read by backup tests) → code=false', pr(['ops/platform-api/docs/release/failed-jobs-replay.md']).code, F);
  check('pr: unrelated Markdown symlink under ops release docs → code=false', pr(['ops/platform-api/docs/release/dangling-link.md']).code, F);
  check('pr: ops script guide only → code=false', pr(['ops/platform-api/scripts/AGENTS.md']).code, F);
  check('pr: CHANGELOG + other docs → code=true', pr(['docs/a.md', 'menus/mars/hw-time/CHANGELOG.md']).code, T);
  check('pr: menu README (not read by code) → code=false', pr(['menus/mars/hw-time/README.md']).code, F);
  check('pr: nested menu CHANGELOG (not a package root) → code=false', pr(['menus/mars/hw-time/docs/CHANGELOG.md']).code, F);
  check('pr: packages/sdk CHANGELOG (not read by code) → code=false', pr(['packages/sdk/CHANGELOG.md']).code, F);
  for (const name of SDK_PACKAGES) check(`pr: packed README of ${name} → code=true`, pr([`packages/sdk/${name}/README.md`]).code, T);
  check('pr: SDK README the packer does not copy → code=false', pr(['packages/sdk/contract-schemas/README.md']).code, F);
  // Each pattern still matches a tracked file, so a moved file cannot silently fall out of the list.
  const tracked = (() => { try { return lines(git(['ls-files', '*.md', '.agents/'], resolve(fileURLToPath(import.meta.url), '../../..'))); } catch { return null; } })();
  if (tracked) for (const pattern of CODE_READS_MD) check(`CODE_READS_MD ${pattern} matches a tracked file`, tracked.some((f) => pattern.test(f)), true);
  else { bad += 1; console.error('FAIL git ls-files unavailable for the CODE_READS_MD check'); }
  // #2002: every repo-root Markdown input a turbo.json declares ($TURBO_ROOT$/…*.md) is code input, so CODE_READS_MD must cover each
  // tracked file it names. The two lists live apart; this check keeps the turbo list from growing past the classifier.
  try {
    const repo = resolve(fileURLToPath(import.meta.url), '../../..');
    // Turbo globs: `*` is any run (even empty) inside one path segment, `**/` any number of directories (even none), `**` anything.
    const globToRegExp = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0001/g, '(?:.*/)?').replace(/\u0000/g, '.*')}$`);
    check('glob: * matches an empty run', globToRegExp('docs/a*.md').test('docs/a.md'), true);
    check('glob: **/ matches no directory', globToRegExp('docs/**/a.md').test('docs/a.md'), true);
    check('glob: * stays inside one segment', globToRegExp('docs/*.md').test('docs/x/a.md'), false);
    const turboFiles = lines(git(['ls-files', 'turbo.json', '*/turbo.json'], repo));
    const declared = turboFiles.flatMap((file) => {
      const json = JSON.parse(readFileSync(join(repo, file), 'utf8'));
      // An input is a glob string; a structured entry carries its globs in `globs`. Anything else names no file.
      return Object.values(json.tasks ?? {}).flatMap((task) => task.inputs ?? [])
        .flatMap((input) => (typeof input === 'string' ? [input] : Array.isArray(input?.globs) ? input.globs.filter((g) => typeof g === 'string') : []))
        .filter((input) => input.startsWith('$TURBO_ROOT$/') && input.endsWith('.md'))
        .map((input) => ({ file, glob: input.slice('$TURBO_ROOT$/'.length) }));
    });
    for (const { file, glob } of declared) {
      const matches = (tracked ?? []).filter((f) => globToRegExp(glob).test(f));
      check(`${file} input ${glob} names a tracked file`, matches.length > 0, true);
      for (const f of matches) check(`${file} input ${f} is in CODE_READS_MD`, CODE_READS_MD.some((pattern) => pattern.test(f)), true);
    }
  } catch (error) { bad += 1; console.error(`FAIL turbo.json Markdown inputs unreadable: ${error.message}`); }
  check('pr: computation failed (null) → everything cold', pr(null), out(T, T, T));
  // Push to main: code stays true, turbo decides the scope; undecidable base → cold.
  const sdk = (event, files) => sdkChanged({ event, files });
  check('sdk: pr packages/sdk ts → true', sdk('pull_request', ['packages/sdk/ui/src/a.tsx']), T);
  check('sdk: pr tooling/sdk mjs → true', sdk('pull_request', ['tooling/sdk/sdk-kit.mjs']), T);
  check('sdk: pr kit README (read by a test) → true', sdk('pull_request', ['tooling/sdk/fixtures/out-of-repo-assembly/kit/README.md']), T);
  check('sdk: pr packages/sdk CHANGELOG only → false', sdk('pull_request', ['packages/sdk/CHANGELOG.md']), F);
  check('sdk: pr menus only → false', sdk('pull_request', ['menus/mars/hw-time/src/x.ts']), F);
  for (const { dir } of releasePackages()) check(`sdk: pr ${dir} → true`, sdk('pull_request', [`${dir}/src/index.ts`]), T);
  // #4467: what the upgrade gate reads outside the SDK folders: its browser checks and the files they import.
  for (const f of ['apps/platform-e2e/playwright.kit.config.ts', 'apps/platform-e2e/tests-kit/kit.spec.ts', 'apps/platform-e2e/tests-real/port.ts', 'apps/platform-e2e/contract-reporter.ts',
    'apps/platform-e2e/package.json', '.nvmrc', ...SDK_PACKAGES.map((name) => `packages/sdk/${name}/README.md`)]) {
    check(`sdk: pr ${f} → true`, sdk('pull_request', [f]), T);
    check(`repo file exists: ${f}`, existsSync(resolve(fileURLToPath(import.meta.url), '../../..', f)), true);
  }
  check('sdk: pr neighbours of the gate inputs → false', sdk('pull_request', ['apps/platform-e2e/playwright.config.ts', 'apps/platform-e2e/tests/a.spec.ts', 'apps/platform-e2e/tests-real/a.spec.ts']), F);
  check('sdk: pr kit wiring unit test (Platform static runs it) → false', sdk('pull_request', ['apps/platform-e2e/tests-kit/wiring.test.mjs']), F);
  check('sdk: pr other package manifest and root config → false', sdk('pull_request', ['apps/platform-web/package.json', '.gitignore']), F);
  check('sdk: pr README the packer does not copy → false', sdk('pull_request', ['packages/sdk/contract-schemas/README.md', 'packages/sdk/ui/src/README.md']), F);
  check('sdk: pr workspace yaml → true', sdk('pull_request', ['pnpm-workspace.yaml']), T);
  check('sdk: pr patches → true', sdk('pull_request', ['patches/x.patch']), T);
  check('sdk: pr tooling/tsconfig → true', sdk('pull_request', ['tooling/tsconfig/base.json']), T);
  check('sdk: pr diff unknown → true', sdk('pull_request', null), T);
  check('sdk: push → true', sdk('push', ['docs/a.md']), T);
  // #4665: the start-up size of the real bundle. The bundle reads menus/, platform/, packages/ and apps/platform-web/.
  const bundle = (event, files) => bundleChanged({ event, files });
  for (const f of ['menus/mars/hw-time/src/a.tsx', 'platform/home/src/a.ts', 'packages/sdk/kernel/src/a.ts', 'packages/feature/screens/src/a.css', 'apps/platform-web/index.html',
    'apps/platform-web/scripts/start-graph.ts', 'apps/platform-web/vite.config.ts', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.nvmrc', 'patches/x.patch', 'tooling/tsconfig/base.json',
    '.github/workflows/ci.yml', '.github/scripts/classify-changes.mjs', 'ops/platform-api/scripts/release/web-image-output-check.mjs', 'tooling/sdk/build-output-scan.mjs', 'a-new-tree/x.ts']) check(`bundle: pr ${f} → true`, bundle('pull_request', [f]), T);
  for (const f of ['docs/a.md', '.agents/skills/x/run.sh', 'menus/mars/hw-time/CHANGELOG.md', 'packages/sdk/ui/README.md', 'packages/sdk/kernel/src/__tests__/a.ts', 'platform/home/src/a.test.tsx',
    'packages/sdk/ui/src/a.stories.tsx', 'menus/mars/hw-time/vitest.config.ts', 'packages/sdk/ui/vitest.setup.ts', 'menus/mars/hw-time/eslint.config.js', 'apps/platform-api/src/a.ts', 'apps/platform-e2e/tests/a.spec.ts', 'ops/platform-api/paths.mjs', 'site/index.html', 'tooling/storybook/src/a.ts',
    'tooling/eslint/src/prefix.js', 'tooling/scripts/check-lazy-chunks.mjs', '.github/workflows/pages.yml', '.planning/a.json']) check(`bundle: pr ${f} → false`, bundle('pull_request', [f]), F);
  check('bundle: pr one bundled file among others → true', bundle('pull_request', ['docs/a.md', 'platform/home/src/a.test.tsx', 'platform/home/src/a.ts']), T);
  check('bundle: pr empty diff → true', bundle('pull_request', []), T);
  check('bundle: pr diff unknown → true', bundle('pull_request', null), T);
  check('bundle: push → true', bundle('push', ['docs/a.md']), T);
  const arch = (event, files) => archChanged({ event, files });
  for (const f of ['tooling/architecture/owners.json', 'tooling/gen-menu/src/generate.ts', 'ops/platform-api/paths.mjs', '.github/workflows/ci.yml']) {
    check(`arch: pr ${f} → true`, arch('pull_request', [f]), T);
  }
  // Inputs the generator fixture rewrites, and what the checkers and this classifier are built from (#4464).
  for (const f of [
    'apps/platform-web/src/menus.ts', 'apps/platform-web/src/dev/mock-assembly.tsx', 'apps/platform-web/src/style.css',
    'apps/platform-web/package.json', '.github/CODEOWNERS',
    'tooling/eslint/src/feature-packages.js', 'tooling/eslint/src/prefix.js', '.github/scripts/classify-changes.mjs',
  ]) check(`arch: pr ${f} → true`, arch('pull_request', [f]), T);
  check('arch: pr neighbours of the inputs → false', arch('pull_request', [
    'apps/platform-web/src/main.tsx', 'apps/platform-web/src/menus.tsx', 'tooling/eslint/src/index.js', '.github/scripts/select-e2e.mjs',
    'menus/mars/hw-time/package.json', 'x/.github/CODEOWNERS',
  ]), F);
  check('arch: pr product source → false', arch('pull_request', ['apps/platform-api/src/a.ts', 'menus/mars/hw-time/src/x.ts']), F);
  check('arch: pr gate guide only → false', arch('pull_request', ['tooling/architecture/AGENTS.md']), F);
  check('arch: pr diff unknown → true', arch('pull_request', null), T);
  check('arch: push → true', arch('push', ['docs/a.md']), T);
  check('arch: dispatch → true', arch('workflow_dispatch', []), T);
  const repoRoot = resolve(fileURLToPath(import.meta.url), '../../..');
  const server = (event, files) => serverChanged({ event, files }, repoRoot);
  for (const event of ['push', 'pull_request']) {
    for (const [file, expected] of [
      ['packages/feature/screens/src/lib/api/tasks.ts', F],
      ['packages/feature/screens/src/components/FeatureTimestamp.tsx', F],
      ['tooling/eslint/src/index.js', F],
      ['apps/platform-api/src/modules/auth/list-actors-routes.ts', T],
    ]) check(`server: ${event} ${file} → ${expected}`, server(event, [file]), expected);
  }
  for (const f of [
    'apps/platform-api/migrations/new.sql', 'ops/platform-api/scripts/ci/gate.sh',
    'packages/sdk/contracts/src/a.ts', 'packages/sdk/contract-schemas/src/a.ts',
    'packages/sdk/contract-schemas/endpoints.json', 'packages/host/server-conformance/src/a.ts',
    'packages/host/http-adapter/src/a.ts', 'packages/feature/shared/src/a.ts',
    'packages/eqv/core/src/a.ts', 'tooling/tsconfig/base.json',
    'menus/log-dev/log-analysis/src/endpoints.ts',
    'menus/tools/topview/src/limits.ts', 'menus/tools/topview/src/index.ts',
    'apps/platform-web/src/menus.ts',
    'docs/architecture/platform-api/api/platform-port.md', 'pnpm-lock.yaml',
    '.github/workflows/ci.yml', 'unknown/a.ts',
    // Manifests: the root, both server roots, shared server/contract dependencies, and a deleted or moved package (unknown tree).
    'package.json', 'apps/platform-api/package.json', 'ops/platform-api/package.json',
    'packages/sdk/contracts/package.json', 'packages/sdk/contract-schemas/package.json',
    'packages/host/server-conformance/package.json', 'packages/host/http-adapter/package.json',
    'packages/removed-pkg/package.json',
  ]) check(`server: pr ${f} → true`, server('pull_request', [f]), T);
  for (const f of [
    'packages/sdk/ui/src/a.tsx', 'packages/sdk/components/src/a.tsx',
    'packages/sdk/kernel/src/a.ts', 'packages/sdk/shell/src/a.tsx',
    'apps/platform-web/src/a.tsx', 'apps/platform-web/package.json', 'platform/home/src/a.tsx',
    'menus/mars/hw-time/src/a.tsx', 'menus/mars/hw-time/package.json', 'menus/mars/hw-time/CHANGELOG.md',
    'menus/log-dev/log-analysis/src/a.tsx', 'menus/log-dev/log-rules/src/pages/RulesScreen.tsx',
    'menus/tools/topview/src/screens/TopViewScreen.tsx',
    'platform/improvement-items/src/pages/ImprovementItems.tsx', 'docs/INDEX.md',
    'packages/feature/screens/src/styles.css',
    'packages/feature/screens/src/__tests__/ime-form-guard.node.test.ts',
    'packages/feature/screens/src/ui/__tests__/pickers.test.tsx',
    'packages/feature/screens/src/lib/api/api-unparsed-allowlist.txt',
  ]) {
    check(`server: pr ${f} → false`, server('pull_request', [f]), F);
  }
  for (const f of [
    'apps/platform-web/scripts/menu-declaration-snapshot.ts',
    'apps/platform-web/scripts/assembly-choice.ts',
    'apps/platform-web/vite.config.ts',
  ]) {
    check(`repo file exists: ${f}`, existsSync(join(repoRoot, f)), true);
    check(`server: snapshot source ${f} → true`, server('pull_request', [f]), T);
  }
  for (const f of [
    'apps/platform-web/src/menus.ts',
    'menus/log-dev/log-rules/src/pages/RulesScreen.tsx',
    'menus/tools/topview/src/screens/TopViewScreen.tsx',
    'menus/tools/topview/src/limits.ts',
    'platform/improvement-items/src/pages/ImprovementItems.tsx',
    'packages/feature/screens/src/styles.css',
    'packages/feature/screens/src/__tests__/ime-form-guard.node.test.ts',
    'packages/feature/screens/src/ui/__tests__/pickers.test.tsx',
    'packages/feature/screens/src/lib/api/tasks.ts',
  ]) check(`repo file exists: ${f}`, existsSync(join(repoRoot, f)), true);
  // Walk the real repo with the same layout as declarationModules() in apps/platform-web/scripts/menu-declaration-snapshot.ts.
  const subdirs = (dir) => (existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name))
    : []);
  const declarationDirs = [...subdirs(join(repoRoot, 'menus')).flatMap(subdirs), ...subdirs(join(repoRoot, 'platform'))];
  const declarationEndpoints = declarationDirs
    .map((dir) => join(dir, 'src', 'endpoints.ts'))
    .filter((abs) => existsSync(abs))
    .map((abs) => posix.normalize(abs.slice(repoRoot.length + 1).replaceAll('\\', '/')))
    .sort();
  check('declaration walk finds menu endpoints.ts', declarationEndpoints.some((f) => f.startsWith('menus/')), true);
  check('declaration walk finds platform endpoints.ts', declarationEndpoints.some((f) => f.startsWith('platform/')), true);
  for (const f of declarationEndpoints) {
    check(`server: declaration ${f} → true`, server('pull_request', [f]), T);
    const pkgDir = posix.dirname(posix.dirname(f));
    const permission = `${pkgDir}/src/permission.ts`;
    if (existsSync(join(repoRoot, permission))) {
      check(`server: declaration permission ${permission} → true`, server('pull_request', [permission]), T);
    }
    check(`server: neighbouring screen ${pkgDir}/src/Screen.tsx → false`, server('pull_request', [`${pkgDir}/src/Screen.tsx`]), F);
    check(`server: neighbouring package manifest ${pkgDir}/package.json → false`, server('pull_request', [`${pkgDir}/package.json`]), F);
  }
  const menuManifests = declarationDirs.map((dir) => `${dir.slice(repoRoot.length + 1)}/src/index.ts`)
    .filter((file) => existsSync(join(repoRoot, file)));
  for (const file of menuManifests) check(`server: menu manifest ${file} → true`, server('pull_request', [file]), T);
  check('server: unreferenced platform permission path → false', server('pull_request', ['platform/improvement-items/src/permission.ts']), F);
  for (const f of ['docs/contract/kernel.md', 'docs/contract/components/13-10-05-component-notes.md']) {
    check(`contract-only pr ${f} → code=true server=false`, [pr([f]).code, server('pull_request', [f])], [T, F]);
  }
  check('server: mixed diff → true', server('pull_request', ['packages/sdk/ui/src/a.tsx', 'menus/log-dev/log-knowledge/src/endpoints.ts']), T);
  check('server: unknown diff → true', server('pull_request', null), T);
  check('server: empty diff → true', server('pull_request', []), T);
  check('server: packed SDK README → false', server('pull_request', SDK_PACKAGES.map((name) => `packages/sdk/${name}/README.md`)), F);
  check('server: push uses the PR path rules', server('push', ['packages/sdk/ui/src/a.tsx']), F);
  check('server: dispatch → true', server('workflow_dispatch', []), T);
  check('push: diff known → code=true site=true full=false', classify({ event: 'push', files: ['docs/a.md'] }), out(T, T, F));
  check('push: empty diff → code=true', classify({ event: 'push', files: [] }), out(T, T, F));
  check('push: diff unknown → full=true', classify({ event: 'push', files: null }), out(T, T, T));
  // Manual run.
  check('dispatch: full=true', classify({ event: 'workflow_dispatch', files: [], fullInput: 'true' }), out(T, T, T));
  check('dispatch: full=true (boolean)', classify({ event: 'workflow_dispatch', files: [], fullInput: true }), out(T, T, T));
  check('dispatch: full=false', classify({ event: 'workflow_dispatch', files: [], fullInput: 'false' }), out(T, T, F));
  check('dispatch: full missing', classify({ event: 'workflow_dispatch', files: [] }), out(T, T, F));
  check('unknown event → everything cold', classify({ event: 'schedule', files: [] }), out(T, T, T));
  check('undefined event → everything cold', classify({ files: [] }), out(T, T, T));

  // Real git: a temporary repository (removed at the end).
  const dir = mkdtempSync(join(tmpdir(), 'classify-changes-'));
  try {
    const g = (...args) => git(args, dir).trim();
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    const commit = (name, files) => {
      for (const f of files) { execFileSync('mkdir', ['-p', join(dir, f, '..')]); writeFileSync(join(dir, f), `${name}\n`); }
      g('add', '-A');
      g('commit', '-q', '-m', name);
      return g('rev-parse', 'HEAD');
    };
    const base = commit('base', ['README.md', 'packages/kernel/src/a.ts']);
    const docs = commit('docs', ['docs/a.md', '.agents/x.sh']);
    const code = commit('code', ['packages/kernel/src/a.ts']);
    // By default Git quotes a path with other letters (#4665).
    const named = commit('localized docs', ['docs/사용법.md', 'docs/두 단어.md']);
    check('repo: a path with other letters or a space is read as it is', changedFiles({ event: 'pull_request', base: code, head: named }, dir).sort(), ['docs/두 단어.md', 'docs/사용법.md']);
    const namedRun = run({ EVENT: 'pull_request', BASE: code, HEAD: named }, dir);
    check('repo: localized documents only → code=false bundle=false', [namedRun.result.code, namedRun.bundle], [F, F]);
    // One name that Git quotes makes the whole change undecidable: every gate runs, and no part of a name starts a line of the job log.
    let before = named;
    for (const name of ['docs/a "b".md', 'docs/a\\b.md', 'docs/a\n::warning::b.md', 'apps/platform-e2e/tests-kit/kit "smoke".spec.ts']) {
      const head = commit(`quoted ${JSON.stringify(name)}`, [name]);
      const log = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, EVENT: 'pull_request', BASE: before, HEAD: head, GITHUB_OUTPUT: '' } });
      check(`repo: ${JSON.stringify(name)} → every output true`, lines(log), ['code', 'site', 'full', 'sdk', 'server', 'arch', 'bundle'].map((key) => `${key}=true`));
      before = head;
    }
    const env = (extra) => ({ ...extra });
    check('git pr: docs-only range', run(env({ EVENT: 'pull_request', BASE: base, HEAD: docs }), dir).result, out(F, F, F));
    check('git pr: code range', run(env({ EVENT: 'pull_request', BASE: base, HEAD: code }), dir).result, out(T, T, F));
    check('git pr: unknown base sha → everything cold', run(env({ EVENT: 'pull_request', BASE: 'deadbeef'.repeat(5), HEAD: code }), dir).result, out(T, T, T));
    check('git pr: missing BASE → everything cold', run(env({ EVENT: 'pull_request', HEAD: code }), dir).result, out(T, T, T));
    check('git push: before..sha', run(env({ EVENT: 'push', BEFORE: base, SHA: code }), dir).result, out(T, T, F));
    check('git push: before all zeros → cold', run(env({ EVENT: 'push', BEFORE: '0'.repeat(40), SHA: code }), dir).result, out(T, T, T));
    check('git push: before unknown (force-push) → cold', run(env({ EVENT: 'push', BEFORE: 'abc123'.repeat(6), SHA: code }), dir).result, out(T, T, T));
    const manifests = {
      'apps/platform-api': { name: '@ap/platform-api', optionalDependencies: { '@ap/alias': 'workspace:@ap/provider@*' } },
      'ops/platform-api': { name: '@ap/platform-api-ops' },
      'packages/alias': { name: '@ap/alias' },
      'packages/provider': { name: '@ap/provider' },
      'menus/demo/fixture': { name: '@ap/menu-fixture' },
    };
    for (const [directory, manifest] of Object.entries(manifests)) {
      execFileSync('mkdir', ['-p', join(dir, directory)]);
      writeFileSync(join(dir, directory, 'package.json'), JSON.stringify(manifest));
    }
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - ops/*\n  - packages/*\n  - menus/*/*\n');
    writeFileSync(join(dir, 'apps/platform-api/turbo.json'), JSON.stringify({ tasks: { test: { inputs: ['$TURBO_DEFAULT$'] } } }));
    g('add', '-A');
    const green = commit('green A', []);
    const red = commit('red B', ['apps/platform-api/src/red.ts']);
    const frontend = commit('frontend C', ['docs/frontend.md']);
    const runAt = (head_sha, conclusion) => ({ head_sha, conclusion, head_branch: 'main', event: 'push', status: 'completed' });
    const baseline = await findBaseline({
      repo: 'o/r', sha: frontend, cwd: dir,
      fetchJson: async () => ({ workflow_runs: [runAt(red, 'failure'), runAt(green, 'success')] }),
      runId: 99,
    });
    check('git push: green A is selected over red B', baseline, green);
    const push = (baselineSha, sha = frontend, before = red) => {
      const log = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, EVENT: 'push', BASELINE: baselineSha, BEFORE: before, SHA: sha, GITHUB_OUTPUT: '' },
      });
      return lines(log).slice(-7);
    };
    const pushOutputs = (server, full = F) => [
      'code=true', 'site=true', `full=${full}`, 'sdk=true', `server=${server}`, 'arch=true', 'bundle=true',
    ];
    const clean = commit('frontend D after a green C', ['docs/another-frontend.md']);
    check('git push: green A..C includes the server change in red B', push(baseline), pushOutputs(T));
    check('git push: a green C..D with no integration input skips', push(frontend, clean, green), pushOutputs(F));
    check('git push: known green range skips with unknown BEFORE and keeps full=true', push(frontend, clean, ''), pushOutputs(F, T));
    check('git push: missing green baseline runs', push('', frontend), pushOutputs(T));
    check('git push: failed baseline diff runs', push('de'.repeat(20)), pushOutputs(T));
    check('git push: empty green diff runs', push(frontend), pushOutputs(T));
    // A documents-only PR skips the suite although the setup rule and the API's `ops` input match these paths.
    const runbook = commit('runbook and issue form', ['ops/platform-api/docs/release/a.md', '.github/ISSUE_TEMPLATE/work.md']);
    const documents = lines(execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, EVENT: 'pull_request', BASE: clean, HEAD: runbook, GITHUB_OUTPUT: '' },
    })).filter((line) => /^(code|server)=/.test(line));
    check('git pr: documents only → code=false server=false', documents, ['code=false', 'server=false']);
    const oddlyNamed = commit('quoted name from green A', ['docs/a "b".md']);
    const following = commit('clean change after quoted name', ['docs/following.md']);
    const greenAfterSkip = await findBaseline({
      repo: 'o/r', sha: oddlyNamed, cwd: dir,
      fetchJson: async () => ({ workflow_runs: [runAt(clean, 'success'), runAt(frontend, 'success')] }),
      runId: 99,
    });
    check('git push: green D is eligible after its integration skip', greenAfterSkip, clean);
    check('git push: a quoted name in the green range runs', push(clean, following, oddlyNamed), pushOutputs(T));
    check('git push: a quoted name only before the green baseline leaves server=false', push(oddlyNamed, following, clean), pushOutputs(F, T));
    writeFileSync(join(dir, 'apps/platform-api/turbo.json'), '{');
    check('git push: server classification exception runs integration without changing other outputs', push(frontend, clean, frontend), pushOutputs(T));
    writeFileSync(join(dir, 'apps/platform-api/turbo.json'), JSON.stringify({ tasks: { test: { inputs: ['$TURBO_DEFAULT$'] } } }));
    const impact = (file) => serverChanged({ event: 'pull_request', files: [file] }, dir);
    check('workspace alias reaches provider even when alias name exists', impact('packages/provider/src/a.ts'), T);
    check('workspace alias does not reach unrelated namesake', impact('packages/alias/src/a.ts'), F);
    const api = manifests['apps/platform-api'];
    api.optionalDependencies['@ap/alias'] = 'workspace:../../packages/provider';
    writeFileSync(join(dir, 'apps/platform-api/package.json'), JSON.stringify(api));
    check('relative workspace specifier reaches provider', impact('packages/provider/src/a.ts'), T);
    writeFileSync(join(dir, 'apps/platform-api/turbo.json'), JSON.stringify({
      tasks: {
        test: {
          inputs: [
            '$TURBO_DEFAULT$',
            '$TURBO_ROOT$/packages/alias/src/**/*.ts',
            '!$TURBO_ROOT$/packages/alias/src/**/__tests__/**',
          ],
        },
      },
    }));
    check('negated turbo input excludes top-level __tests__', impact('packages/alias/src/__tests__/a.test.ts'), F);
    check('negated turbo input excludes nested __tests__', impact('packages/alias/src/ui/__tests__/a.test.ts'), F);
    check('narrowed turbo input excludes non-matching extension', impact('packages/alias/src/styles.css'), F);
    check('narrowed turbo input keeps non-test source', impact('packages/alias/src/api.ts'), T);

    const src = 'menus/demo/fixture/src';
    const fixture = (file, source) => writeFileSync(join(dir, src, file), source);
    execFileSync('mkdir', ['-p', join(dir, src, 'value')]);
    fixture('endpoints.ts', [
      "import type { Shape } from './types';",
      "export type { Shape } from './types';",
      "import { /* inline */ type Shape as Input } from './types';",
      "export { type Shape as Output } from './types';",
      "import {",
      "  type Shape,",
      "  endpoint,",
      "} from /* comment */ './value';",
      "import './side-effect';",
      "// import './comment';",
      "/* export * from './comment'; */",
      "const text = `import './comment'`;",
      "const Screen = () => import('./screen');",
    ].join('\n'));
    fixture('value/index.ts', "export { default as endpoint } from './leaf.js';");
    fixture('value/leaf.ts', "import * as helpers from '../helpers';");
    fixture('helpers.ts', "import value, { type Shape } from './default';");
    fixture('default.ts', "export { type as value } from './named-type';");
    for (const file of ['types', 'screen', 'comment', 'side-effect', 'named-type']) fixture(`${file}.ts`, '');
    const declarationBase = commit('declarations', []);
    for (const file of ['value/index.ts', 'value/leaf.ts', 'helpers.ts', 'default.ts', 'named-type.ts', 'side-effect.ts']) {
      check(`declaration follows value import ${file}`, impact(`${src}/${file}`), T);
    }
    check('declaration excludes type-only imports and re-exports', impact(`${src}/types.ts`), F);
    check('declaration excludes dynamic imports', impact(`${src}/screen.ts`), F);
    check('declaration excludes comments and strings', impact(`${src}/comment.ts`), F);

    g('mv', `${src}/value/leaf.ts`, `${src}/moved.ts`);
    // The old .ts target disappeared even though the import can now resolve to .tsx.
    fixture('value/leaf.tsx', '');
    const declarationHead = commit('rename declaration input', []);
    const renameFiles = changedFiles({ event: 'pull_request', base: declarationBase, head: declarationHead }, dir);
    check('git pr: rename lists the removed declaration input', renameFiles.includes(`${src}/value/leaf.ts`), true);
    check('server: removed declaration input with an existing fallback → true', impact(`${src}/value/leaf.ts`), T);
    check('server: renamed declaration input → true', serverChanged({ event: 'pull_request', files: renameFiles }, dir), T);
    fixture('value/index.ts', "export * from './missing';");
    check('declaration fails safe on unresolved relative value import', impact(`${src}/screen.ts`), T);

    for (const badInput of ['!packages/alias/src/**', 'packages/alias/src/**', '!$TURBO_ROOT$/', '$TURBO_ROOT$/', { globs: [] }]) {
      writeFileSync(join(dir, 'apps/platform-api/turbo.json'), JSON.stringify({ tasks: { test: { inputs: ['$TURBO_DEFAULT$', badInput] } } }));
      let threw = false;
      try { impact('packages/alias/src/a.ts'); } catch (error) { threw = /unrecognized API test input/.test(error.message); }
      check(`rejects unrecognized turbo input ${JSON.stringify(badInput)}`, threw, true);
    }

    check('git dispatch: needs no git', run(env({ EVENT: 'workflow_dispatch', FULL_INPUT: 'true' }), join(dir, 'does-not-exist')).result, out(T, T, T));

    check('git pr: not a repository → everything cold', run(env({ EVENT: 'pull_request', BASE: base, HEAD: code }), tmpdir()).result, out(T, T, T));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (bad > 0) { console.error(`classify-changes self-test: ${bad} failing`); process.exit(1); }
  console.log('classify-changes self-test passed');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv[2] === '--self-test') await selfTest();
  else main();
}
