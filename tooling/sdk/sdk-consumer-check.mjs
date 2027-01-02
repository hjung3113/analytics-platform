// Clean outside-consumer gate for the SDK release tarballs (ADR-0056, ADR-0044 ②③, #519; release unit 2, ADR-0143).
// Usage: pnpm sdk:consumer-check <dir with the nine ap-*.tgz from `pnpm sdk:pack`>
// AP_SDK_KIT_DIR_FILE=<path>: after success, write the installed kit directory there and keep that directory for browser E2E.
//
// Serves the tarball directory over HTTP on 127.0.0.1 and creates a temp project outside the repo that lists the nine tarballs
// (SDK five + app-host, mock-server, http-adapter, server-conformance) as direct URL dependencies, the way a release consumer
// does (no workspace link, no SDK source, no @ap/* overrides, pnpm's default blockExoticSubdeps; a `file:` install would hide
// #806). The app is the #1790 start-kit fixture (tooling/sdk/fixtures/out-of-repo-assembly/kit): Host assembly with one public
// synthetic menu and one in-house-role menu. Steps: install → single-copy check → tsc → kit scripts check/build (CSS classes,
// NODE_ENV signal) → vitest → removal self-test on a copy without the in-house menu. The first failing step is named in the error.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SDK_PACKAGES, releasePackages } from './sdk-exports.mjs';
import { hasCssSelector, selectCssProbes } from './sdk-css-probes.mjs';
import { readAutoAnimatePatch, readRequiredPatch, readWorkspaceBlock } from './sdk-pnpm-config.mjs';
import { assertReadme } from './sdk-pack.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KIT_FIXTURE = join(repoRoot, 'tooling', 'sdk', 'fixtures', 'out-of-repo-assembly', 'kit');
const RELEASE_NAMES = releasePackages().map((entry) => entry.name);
// The consumer installs the versions this repo's workspace resolved (the web app is the reference install).
const REFERENCE_APP = join(repoRoot, 'apps', 'platform-web');
const CONSUMER_DEPENDENCIES = ['react', 'react-dom', 'vite', 'vitest', 'typescript', 'jsdom', 'tailwindcss', '@tailwindcss/vite', '@testing-library/react', '@testing-library/dom', '@types/react', '@types/react-dom'];

let step = 'setup';

function fail(message) {
  throw new Error(message);
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: 'true' } });
  if (result.error) fail(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim() || `exit ${result.status ?? 'unknown'}`;
    fail(`${command} ${args.join(' ')} exited ${result.status}:\n${detail.slice(-3000)}`);
  }
  return result.stdout;
}

/** Like `run`, without blocking the event loop: the tarball server in this process answers pnpm while it installs. */
function runAsync(command, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    // stdin closed: a prompt fails the step instead of hanging it.
    const child = spawn(command, args, { cwd, env: { ...process.env, CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => reject(new Error(`${command} could not run: ${error.message}`)));
    child.on('close', (status) => {
      if (status === 0) resolvePromise(output);
      else reject(new Error(`${command} ${args.join(' ')} exited ${status}:\n${output.trim().slice(-3000)}`));
    });
  });
}

/**
 * Serves the `.tgz` files of one directory, nothing else, on an ephemeral 127.0.0.1 port under a per-run path segment: pnpm
 * caches a URL tarball by its URL, and the CI version (`0.0.0-ci`) never changes, so a reused port would install a stale build.
 */
function serveTarballs(tarballDir) {
  const run = randomUUID();
  const server = createServer((request, response) => {
    let name;
    try {
      const [segment, file, ...rest] = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname.slice(1)).split('/');
      name = segment === run && rest.length === 0 ? file : undefined;
    } catch {
      name = undefined;
    }
    const path = name && join(tarballDir, name);
    if (request.method !== 'GET' || !name || name !== basename(name) || !name.endsWith('.tgz') || !existsSync(path)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(path));
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, base: `http://127.0.0.1:${server.address().port}/${run}` }));
  });
}

function installedVersion(name) {
  const manifest = join(REFERENCE_APP, 'node_modules', name, 'package.json');
  if (!existsSync(manifest)) fail(`reference install of ${name} not found at ${manifest}; run pnpm install in the repo first`);
  return JSON.parse(readFileSync(manifest, 'utf8')).version;
}

/** The `overrides:` lines of this repo's pnpm-workspace.yaml that pin @tiptap/* (consumer condition, packages/sdk/CHANGELOG.md). */
export function tiptapOverrides() {
  const workspaceYaml = readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
  const block = readWorkspaceBlock(workspaceYaml, 'overrides');
  const pins = block.filter((line) => /^  "@tiptap\//.test(line));
  if (pins.length === 0) fail('pnpm-workspace.yaml overrides carry no @tiptap pins');
  return pins;
}

function javascriptFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return javascriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
  });
}

function runStep(name, action) {
  step = name;
  const started = Date.now();
  const result = action();
  process.stdout.write(`sdk:consumer-check PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
  return result;
}

async function runStepAsync(name, action) {
  step = name;
  const started = Date.now();
  const result = await action();
  process.stdout.write(`sdk:consumer-check PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
  return result;
}

// Gate machinery written next to the copied kit fixture: the browser-poisoned self-test files (not kit content).
const POISON_FILES = {
  'tsconfig.poisoned.json': `${JSON.stringify({ extends: './tsconfig.browser.json', include: ['src/main.tsx', 'src/poison.ts'] }, null, 2)}\n`,
  'src/poison.ts': `export const poisoned: NodeJS.Timeout | undefined = undefined;\n`,
};

const IN_HOUSE_START = '// kit:inhouse-start';
const IN_HOUSE_END = '// kit:inhouse-end';

/**
 * The removal self-test's transform: the kit's `menus.ts` with the marked in-house-role menu block replaced by an empty
 * list, so the rest (spreads, the mock vocabulary) keeps compiling. The public menu must still build and render.
 */
export function removeInHouseMenus(source) {
  const start = source.indexOf(IN_HOUSE_START);
  const end = source.indexOf(IN_HOUSE_END);
  if (start === -1 && end === -1) fail(`kit menus.ts carries no "${IN_HOUSE_START}"/"${IN_HOUSE_END}" markers`);
  if (start === -1 || end === -1 || end < start) fail(`kit menus.ts markers are unbalanced (start ${start}, end ${end})`);
  const before = source.slice(0, start);
  const after = source.slice(end + IN_HOUSE_END.length);
  return `${before}const IN_HOUSE_MENUS: readonly MenuEntry[] = [];${after}`;
}

/** Which @ap/* siblings each release package must resolve to the app's own single copy (unit 2 included, §10.3). */
export function singleCopyPeers(root) {
  return RELEASE_NAMES.map((name) => {
    const manifest = JSON.parse(readFileSync(join(root, 'node_modules', '@ap', name, 'package.json'), 'utf8'));
    const peers = Object.keys(manifest.peerDependencies ?? {}).filter((peer) => peer.startsWith('@ap/')).map((peer) => peer.slice(4));
    return [name, peers];
  });
}

/**
 * Writes the kit project: the fixture copy, its package.json dependencies (`apSpec(name)` → the @ap/<name> specifier; the
 * toolchain at the versions this repo resolved) and the pnpm-workspace.yaml consumer conditions (tiptap overrides,
 * engine patches). Shared by this check (URL specifiers) and sdk-kit.mjs (file:./vendor specifiers, the release asset).
 */
export function writeKitProject(root, apSpec, { withoutInHouseMenu = false } = {}) {
  if (!existsSync(join(KIT_FIXTURE, 'menus.ts'))) fail(`kit fixture not found at ${KIT_FIXTURE}`);
  cpSync(KIT_FIXTURE, root, { recursive: true });
  if (withoutInHouseMenu) {
    writeFileSync(join(root, 'menus.ts'), removeInHouseMenus(readFileSync(join(root, 'menus.ts'), 'utf8')));
  }

  // The kit template carries the dev/build/check scripts; the check fills in the dependencies (nine tarballs + toolchain).
  const template = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const dependencies = {};
  for (const name of RELEASE_NAMES) dependencies[`@ap/${name}`] = apSpec(name);
  const external = { 'lucide-react': installedVersion('lucide-react') };
  for (const name of CONSUMER_DEPENDENCIES) external[name] = installedVersion(name);
  const workspaceYaml = readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
  const echartsPatch = readRequiredPatch(workspaceYaml, 'echarts');
  // The installed-SDK SVG test imports the same engine as the SDK.
  external.echarts = echartsPatch.id.slice('echarts@'.length);
  template.dependencies = { ...dependencies, ...external };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(template, null, 2)}\n`);

  const patchEntries = [readAutoAnimatePatch(workspaceYaml), echartsPatch, readRequiredPatch(workspaceYaml, 'zrender')].map(({ id, path }) => {
    const sourcePatch = join(repoRoot, path);
    const consumerPatch = join(root, path);
    if (!existsSync(sourcePatch)) fail(`patch file from pnpm-workspace.yaml not found: ${path}`);
    mkdirSync(dirname(consumerPatch), { recursive: true });
    cpSync(sourcePatch, consumerPatch);
    return `  ${JSON.stringify(id)}: ${JSON.stringify(path)}`;
  });
  writeFileSync(join(root, 'pnpm-workspace.yaml'), [
    'packages: []',
    // Explicit, so the gate does not depend on pnpm's default: a sibling a tarball pulls in by URL is rejected (#806).
    'blockExoticSubdeps: true',
    // A peer mismatch (one @ap/* URL from another release) is only a warning by default; the consumer guide asks for this.
    'strictPeerDependencies: true',
    'allowBuilds:',
    '  esbuild: true',
    'patchedDependencies:',
    ...patchEntries,
    'overrides:',
    ...tiptapOverrides(),
    '',
  ].join('\n'));
}

/** The one ap-<name>-*.tgz of a release directory. */
export function releaseTarball(tarballDir, name) {
  const files = readdirSync(tarballDir).filter((candidate) => candidate.startsWith(`ap-${name}-`) && candidate.endsWith('.tgz'));
  if (files.length === 0) fail(`no ap-${name}-*.tgz in ${tarballDir}`);
  if (files.length > 1) fail(`more than one ap-${name}-*.tgz in ${tarballDir}: ${files.join(', ')}; pass a directory with one release`);
  return join(tarballDir, files[0]);
}

function writeProject(root, tarballDir, base, options = {}) {
  writeKitProject(root, (name) => `${base}/${basename(releaseTarball(tarballDir, name))}`, options);
  for (const [path, content] of Object.entries(POISON_FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** The five SDK packages install with a README that reads without the repository (#1603); unit 2 carries none. */
export function assertSdkReadmes(root) {
  for (const name of SDK_PACKAGES) {
    const path = join(root, 'node_modules', '@ap', name, 'README.md');
    if (!existsSync(path)) fail(`installed @ap/${name} has no README.md`);
    assertReadme(`@ap/${name}`, readFileSync(path, 'utf8'));
  }
}

/** One copy of react and of every @ap package, whichever package resolves it. */
function assertSingleCopies(root) {
  // Node lookup from `dir` upward; package.json is not an exported subpath of the SDK packages, so walk node_modules by hand.
  const dirOf = (dir, name) => {
    for (let current = realpathSync(dir); ; current = dirname(current)) {
      const candidate = join(current, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
      if (dirname(current) === current) fail(`${name} does not resolve from ${dir}`);
    }
  };
  const dirs = Object.fromEntries(RELEASE_NAMES.map((name) => [name, dirOf(root, `@ap/${name}`)]));
  const mismatches = [];
  for (const [consumer, wants] of singleCopyPeers(root)) {
    for (const dep of wants) {
      const found = dirOf(dirs[consumer], `@ap/${dep}`);
      if (found !== dirs[dep]) mismatches.push(`@ap/${consumer} resolves @ap/${dep} to ${found}, the app resolves ${dirs[dep]}`);
    }
  }
  const reactDirs = new Set([dirOf(root, 'react')]);
  for (const name of RELEASE_NAMES.filter((candidate) => candidate !== 'contracts')) reactDirs.add(dirOf(dirs[name], 'react'));
  if (reactDirs.size !== 1) mismatches.push(`react resolves to ${[...reactDirs].join(' and ')}`);
  if (mismatches.length > 0) fail(mismatches.join('; '));
}

function assertBrowserCheckRejectsNode(root) {
  const result = spawnSync('pnpm', ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.poisoned.json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) fail(`tsc could not run: ${result.error.message}`);
  if (result.status === 0) fail('the browser tsc check accepted a NodeJS.Timeout declaration: it is not Node-free');
  if (!`${result.stdout}${result.stderr}`.includes('NodeJS')) fail(`the poisoned check failed for another reason:\n${`${result.stdout}${result.stderr}`.slice(-1500)}`);
}

function assertCssClasses(root) {
  const assets = join(root, 'dist', 'assets');
  const cssFiles = existsSync(assets) ? readdirSync(assets).filter((file) => file.endsWith('.css')) : [];
  if (cssFiles.length === 0) fail('vite build emitted no CSS file');
  const css = cssFiles.map((file) => readFileSync(join(assets, file), 'utf8')).join('\n');
  const packages = RELEASE_NAMES.map((name) => {
    const packageDirectory = join(root, 'node_modules', '@ap', name);
    const manifest = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'));
    const files = javascriptFiles(join(packageDirectory, 'dist'));
    if (files.length === 0) fail(`installed @ap/${name} package has no dist JS to probe`);
    return {
      packageName: name,
      sourceText: files.map((file) => readFileSync(file, 'utf8')).join('\n'),
      hasStyles: Boolean(manifest.exports?.['./styles.css']),
    };
  });
  const targetPackages = packages.filter(({ hasStyles }) => hasStyles).map(({ packageName }) => packageName);
  const probes = selectCssProbes(packages, 3, targetPackages);
  const missing = probes.flatMap(({ packageName, classNames }) => classNames
    .filter((className) => !hasCssSelector(css, className))
    .map((className) => `@ap/${packageName} .${className}`));
  if (missing.length > 0) {
    fail(`built CSS is missing package-specific utility selectors found in installed SDK dist JS: ${missing.join(', ')}; check the package stylesheet imports and Tailwind source scanning`);
  }
}

// Button throws this under NODE_ENV !== 'production' (the production fallback only warns, with different wording after the
// dash); the production bundle must have the throw dead-code-eliminated, which only happens when the SDK dist carries a
// statically replaceable `process.env.NODE_ENV` (bare import.meta stays in Vite builds).
const BUTTON_DEV_ERROR = 'Slot enforces single-child contract';

export function assertProductionSignal(root) {
  const uiFiles = javascriptFiles(join(root, 'node_modules', '@ap', 'ui', 'dist'));
  if (!uiFiles.some((file) => readFileSync(file, 'utf8').includes(BUTTON_DEV_ERROR))) {
    fail('installed UI dist is missing the Button dev probe; update the production-signal check');
  }
  const assets = join(root, 'dist', 'assets');
  const jsFiles = existsSync(assets) ? readdirSync(assets).filter((file) => file.endsWith('.js')) : [];
  if (jsFiles.length === 0) fail('vite build emitted no JS file');
  const hit = jsFiles.find((file) => readFileSync(join(assets, file), 'utf8').includes(BUTTON_DEV_ERROR));
  if (hit) fail(`dist/assets/${hit} still carries Button's dev-only error: the production signal did not reach the SDK dist`);
}

async function main() {
  const tarballArg = process.argv[2];
  if (!tarballArg) fail('usage: sdk:consumer-check <dir with the ap-*.tgz files>');
  const tarballDir = resolve(tarballArg);
  if (!existsSync(tarballDir)) fail(`tarball directory ${tarballDir} does not exist`);
  const root = mkdtempSync(join(tmpdir(), 'ap-sdk-consumer-'));
  const selfTestRoot = mkdtempSync(join(tmpdir(), 'ap-sdk-consumer-selftest-'));
  let server;
  let keptKit = false;
  try {
    const served = await serveTarballs(tarballDir);
    server = served.server;
    const { base } = served;
    for (const project of [root, selfTestRoot]) {
      const relativeRoot = relative(repoRoot, project);
      if (relativeRoot === '' || !relativeRoot.startsWith(`..${sep}`)) fail('consumer directory must be outside the repository');
    }
    runStep('write consumer project (kit fixture: Host assembly, public + in-house-role synthetic menus)', () => writeProject(root, tarballDir, base));
    await runStepAsync('pnpm install (nine tarballs over http://127.0.0.1, no @ap overrides, tiptap overrides, engine patches)', () => runAsync('pnpm', ['install', '--no-frozen-lockfile'], root));
    runStep('single copy of react and @ap/* packages (nine release packages)', () => assertSingleCopies(root));
    runStep('installed SDK packages carry a README that reads without the repository (five release packages)', () => assertSdkReadmes(root));
    runStep('browser tsc self-test: a Node-only declaration is rejected', () => assertBrowserCheckRejectsNode(root));
    runStep('tsc --noEmit (app source only, strict, Bundler, no @types/node)', () => run('pnpm', ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.browser.json'], root));
    runStep("kit script 'check' (tsc vite config + tests, then vitest render of both roles)", () => run('pnpm', ['run', 'check'], root));
    runStep('kit mock/real Vite module graphs (ADR-0009)', () => process.stdout.write(run('node', [join(repoRoot, 'tooling/sdk/sdk-kit-graph-check.mjs'), root], root)));
    runStep("kit script 'build' (vite build)", () => run('pnpm', ['run', 'build'], root));
    runStep('built JS has no Button dev-only error (NODE_ENV reached dist)', () => assertProductionSignal(root));
    runStep('built CSS carries utility classes from package-specific ui, components, shell and app-host dist JS', () => assertCssClasses(root));
    runStep('write removal self-test project (kit copy without the in-house-role menu)', () => {
      writeProject(selfTestRoot, tarballDir, base, { withoutInHouseMenu: true });
      cpSync(join(root, 'pnpm-lock.yaml'), join(selfTestRoot, 'pnpm-lock.yaml'));
    });
    await runStepAsync('pnpm install (removal self-test copy, frozen lockfile)', () => runAsync('pnpm', ['install', '--frozen-lockfile'], selfTestRoot));
    runStep('removal self-test: tsc --noEmit (browser program)', () => run('pnpm', ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.browser.json'], selfTestRoot));
    runStep('removal self-test: kit script build', () => run('pnpm', ['run', 'build'], selfTestRoot));
    runStep('removal self-test: vitest renders the public menu without the in-house menu', () => run('pnpm', ['exec', 'vitest', 'run', '-t', 'public session'], selfTestRoot));
    if (process.env.AP_SDK_KIT_DIR_FILE) {
      writeFileSync(resolve(process.env.AP_SDK_KIT_DIR_FILE), `${root}\n`);
      keptKit = true;
      process.stdout.write(`sdk:consumer-check AP_SDK_KIT_DIR=${root}\n`);
    }
    process.stdout.write('sdk:consumer-check passed\n');
  } finally {
    server?.close();
    for (const project of process.env.AP_SDK_KEEP === '1' ? [] : [root, selfTestRoot].filter((project) => project !== root || !keptKit)) rmSync(project, { recursive: true, force: true });
    if (process.env.AP_SDK_KEEP === '1') process.stdout.write(`sdk:consumer-check kept ${root} and ${selfTestRoot}\n`);
  }
}

// Unit tests import the helpers above; main runs only when invoked as the check.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    process.stderr.write(`sdk:consumer-check FAILED at step "${step}": ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

