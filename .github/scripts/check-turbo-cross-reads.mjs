// #2029, #4306: cached test and typecheck tasks must hash external files they consume. Coverage comes from
// Turbo's dry plans for the two tasks, including each task's transitive dependency inputs.
//
// Static relative imports and re-exports are followed from the projects named in the typecheck command and
// from test files. Typecheck uses the project's TypeScript resolution, including erased type imports and checked
// declarations. Tests can also load concrete runtime files. Bare imports are covered by the workspace task graph.
// Filesystem literals are scanned only in test files (`*.test.*`, `*.spec.*`, `__tests__/`, `test/`, `tests/`,
// `test-support`, `test-setup`, `vitest.config`) and keep their literal filenames.
// A referenced FILE is covered when the task, or a task it depends on (transitively; Turbo folds those hashes in),
// hashes it. A referenced DIRECTORY is covered when one of those tasks hashes at least one file under it outside the
// package itself: this catches a missing input, not a glob that is too narrow (one hashed `package.json` passes a
// folder the test copies whole). Files a library reads for the test (a lint plugin's config and theme) are declared
// by hand; the `names-only` marker skips a whole file, so its real reads need the same care.
//
// What it can SEE (static text only): string literals starting with `../` (resolved from the file), `new URL('<lit>',
// import.meta.url)`, consecutive literal arguments of `join(`/`resolve(` (with `'..'` segments resolved from the file),
// and — only in a file that anchors the repo root (a `../` chain or `new URL` reaching it, `REPO_ROOT`/`repoRoot`, or
// `process.cwd()`) — literals that start with a top-level workspace folder (`'apps/x'`), and bare folder names
// (`'menus'`) inside an array made only of such folder paths.
// Comments are ignored. A test file whose repo paths are names, not reads (an ESLint `lintText` target, say), says so
// once with `// turbo-cross-reads: names-only — <reason>`; the reason is required.
// Module resolution covers static import and export declarations. Literal scanning can still see paths named in
// dynamic imports and require calls. Neither scan follows paths built from variables or reads by spawned scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import opsInstallationFiles from '../../ops/platform-api/scripts/backup/installation-files.json' with { type: 'json' };

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const TOP = ['apps', 'packages', 'menus', 'platform', 'tooling', 'ops', 'docs', 'site', '.github', '.planning'];
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const TEST_FILE = /\.(test|spec)\.|(^|\/)(__tests__|tests?)\/|test-support|test-setup|vitest\.config/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.turbo', 'coverage', 'test-results', 'playwright-report']);
const LIT = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

const OPS_TEST = '@ap/platform-api-ops#test';
const OPS_TEST_ROOT = 'scripts/backup';

const MARKER = /turbo-cross-reads: names-only — \S/;

/** The text with comments blanked out (string and template contents kept). */
export function stripComments(text) {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
      out += ' ';
    } else {
      if (c === "'" || c === '"' || c === '`') quote = c;
      out += c;
    }
  }
  return out;
}

const norm = (p) => p.split(path.sep).join('/').replace(/\/$/, '');
const inside = (p, dir) => p === dir || p.startsWith(`${dir}/`);
const repoFile = (full) => norm(path.relative(repoRoot, full));
const isDir = (file) => statSync(path.join(repoRoot, file)).isDirectory();
const relativeImport = /^(?:\.\.?\/)/;
const declaration = /\.d\.[cm]?ts$/;

function sources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, out);
    else if (SOURCE.test(entry.name)) out.push(full);
  }
  return out;
}

/** Repo-relative paths a source text points at. `file` is repo-relative; `pkgDir` is the package folder. */
export function referencedPaths(source, file) {
  if (MARKER.test(source)) return [];
  const text = stripComments(source);
  const dir = path.posix.dirname(file);
  const found = new Set();
  const fromFile = (rel) => path.posix.normalize(path.posix.join(dir, rel)).replace(/\/$/, '') || '.';
  const add = (p) => { const q = p?.replace(/\/$/, ''); if (q && !q.startsWith('..') && q !== '.') found.add(q); };
  const anchored = /\bREPO_ROOT\b|\brepoRoot\b|process\.cwd\(\)/.test(text)
    || [...text.matchAll(LIT)].some((m) => /^\.\.(\/\.\.)*\/?$/.test(m[2]) && fromFile(m[2]) === '.');
  for (const m of text.matchAll(LIT)) {
    const lit = m[1] === '`' ? m[2].split('${')[0] : m[2];
    if (lit.startsWith('../')) add(fromFile(lit));
    else if (anchored && TOP.some((top) => lit.startsWith(`${top}/`)) && !/[\s*{}:]/.test(lit)) add(lit);
  }
  // A bare folder name (`'menus'`) is a path only in an array made of folder paths: `['platform', 'apps/platform-web']`.
  if (anchored) {
    for (const m of text.matchAll(/\[((?:\s*(['"])[^'"\n]*\2\s*,?)+)\s*\]/g)) {
      const items = [...m[1].matchAll(/(['"])([^'"\n]*)\1/g)].map((x) => x[2]);
      const folders = items.every((it) => TOP.some((top) => it === top || it.startsWith(`${top}/`)));
      if (folders && (items.length > 1 || items[0].includes('/'))) items.forEach(add); // `['platform']` alone is a value
    }
  }
  // join(x, '..', 'apps', 'y') / resolve(__dirname, '..', '..'): the run of literal arguments forms one path.
  for (const m of text.matchAll(/\b(?:join|resolve)\(([^()]*)\)/g)) {
    const args = m[1].split(',').map((a) => a.trim());
    const lits = [];
    for (const a of args.slice(1)) {
      const l = /^(['"])([^'"]*)\1$/.exec(a);
      if (!l) break;
      lits.push(l[2]);
    }
    if (!lits.length) continue;
    const joined = lits.join('/');
    if (/^(__dirname|dirname\(|path\.dirname\()/.test(args[0] ?? '')) add(fromFile(joined));
    else if (TOP.includes(lits[0]) && anchored) add(path.posix.normalize(joined));
  }
  return [...found];
}

/** `hashed` holds the repo-relative files the task and its dependency tasks hash. */
export function coverageErrors({ pkgDir, refs, hashed, isDir, task = 'test' }) {
  const errors = [];
  for (const { file, target } of refs) {
    if (inside(target, pkgDir) || target.startsWith('../') || target.includes('node_modules')) continue;
    const directory = isDir(target);
    const ok = directory
      ? [...hashed].some((h) => inside(h, target) && !inside(h, pkgDir))
      : hashed.has(target);
    if (!ok) errors.push(`${file}: reads ${target}${directory ? '/' : ''} but the ${task} task for ${pkgDir} does not hash it — add a $TURBO_ROOT$ input`);
  }
  return errors;
}

function inputClosure(task, byId) {
  const hashed = new Set();
  const seen = new Set();
  const collect = (entry) => {
    if (!entry || seen.has(entry.taskId)) return;
    seen.add(entry.taskId);
    for (const file of Object.keys(entry.inputs ?? {})) {
      hashed.add(path.posix.normalize(path.posix.join(norm(entry.directory), file)));
    }
    for (const id of entry.dependencies ?? []) collect(byId.get(id));
  };
  collect(task);
  return hashed;
}

function readSource(full) {
  const text = readFileSync(full, 'utf8');
  const source = text.includes('./') ? ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true) : undefined;
  const imports = [];
  for (const node of source?.statements ?? []) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const specifier = node.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier) || !relativeImport.test(specifier.text)) continue;
    const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly;
    imports.push({ specifier, typeOnly });
  }
  return { text, source, imports };
}

function typecheckProjects({ command, directory }) {
  // Current workspace scripts call tsc/ap-tsc, with either the default project or explicit -p arguments.
  return command.split(/\s*&&\s*/).map((script) => {
    const [compiler, ...flags] = script.split(/\s+/);
    assert.match(compiler, /^(?:ap-)?tsc$/, `Unsupported typecheck command in ${directory}: ${script}`);
    const { options: { project = 'tsconfig.json', ...overrides }, fileNames, errors } = ts.parseCommandLine(flags);
    assert.ok(!errors.length && !fileNames.length, `Unsupported typecheck arguments in ${directory}: ${script}`);
    const config = path.resolve(repoRoot, directory, project);
    const parsed = ts.getParsedCommandLineOfConfigFile(config, overrides, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); },
    });
    assert.equal(parsed.errors.length, 0, ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
      getCurrentDirectory: () => repoRoot,
      getCanonicalFileName: (file) => file,
      getNewLine: () => '\n',
    }));
    return parsed;
  });
}

function sourceRefs({ pkgDir, roots, options, runtime = false }) {
  const refs = [];
  const seen = new Set();
  const testFiles = new Set(runtime ? roots : []);
  const cache = ts.createModuleResolutionCache(repoRoot, (file) => file, options);
  const visit = (full) => {
    const file = repoFile(full);
    if (seen.has(full) || file.startsWith('../') || file.split('/').includes('node_modules') || !SOURCE.test(file)) return;
    seen.add(full);
    const { text, source, imports } = readSource(full);
    if (testFiles.has(full)) refs.push(...filesystemRefs(file, text, imports));
    if (!imports.length) return;
    source.impliedNodeFormat = ts.getImpliedNodeFormatForFile(full, cache, ts.sys, options);
    for (const { specifier, typeOnly } of imports) {
      const runtimeFile = runtime && !typeOnly;
      const exact = path.resolve(path.dirname(full), specifier.text);
      // Vite tries an exact file before TS substitutions. The compiler can choose a declaration instead.
      const target = runtimeFile && ts.sys.fileExists(exact) ? exact : ts.resolveModuleName(
        specifier.text, full, options, ts.sys, cache, undefined, ts.getModeForUsageLocation(source, specifier, options),
      ).resolvedModule?.resolvedFileName;
      if (!target || (runtimeFile && declaration.test(target))) continue;
      const relative = repoFile(target);
      if (!inside(relative, pkgDir)) refs.push({ file, target: relative });
      if (!runtime || !typeOnly) visit(target);
    }
  };
  for (const full of roots) {
    if (!inside(repoFile(full), pkgDir)) refs.push({ file: pkgDir, target: repoFile(full) });
    visit(full);
  }
  return refs;
}

function filesystemRefs(file, text, imports) {
  let literals = text;
  // Only mask import specifiers. The same spelling in a filesystem call still names the exact file.
  for (const { specifier } of [...imports].reverse()) {
    literals = literals.slice(0, specifier.getStart()) + literals.slice(specifier.end);
  }
  return referencedPaths(literals, file)
    .filter((target) => existsSync(path.join(repoRoot, target)))
    .map((target) => ({ file, target }));
}

function planErrors(plan, taskName) {
  const byId = new Map(plan.tasks.map((t) => [t.taskId, t]));
  const errors = [];
  let checked = 0;
  for (const task of plan.tasks.filter((t) => t.task === taskName && t.command && t.command !== '<NONEXISTENT>')) {
    const pkgDir = norm(task.directory);
    const refs = taskName === 'typecheck'
      ? typecheckProjects(task).flatMap(({ fileNames, options }) => sourceRefs({ pkgDir, roots: fileNames, options }))
      : testRefs(pkgDir, task.taskId === OPS_TEST ? OPS_TEST_ROOT : '');
    const hashed = inputClosure(task, byId);
    if (task.taskId === OPS_TEST) {
      const manifest = `${pkgDir}/${OPS_TEST_ROOT}/installation-files.json`;
      const copied = new Set(opsInstallationFiles.map((file) => `${pkgDir}/${file}`));
      const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', pkgDir], { cwd: repoRoot, encoding: 'utf8' })
        .split('\0').filter(Boolean));
      for (const file of copied) {
        if (!tracked.has(file)) errors.push(`${manifest} lists an untracked input ${file}`);
      }
      for (const file of tracked) {
        if (inside(file, `${pkgDir}/scripts`) && file.endsWith('.sh') && !copied.has(file)) {
          errors.push(`${manifest} omits shell scan input ${file}`);
        }
      }
      // The runtime copy has no Git dependency. Check its inputs here against the resolved task hash.
      const testSources = [...tracked].filter((file) => inside(file, `${pkgDir}/${OPS_TEST_ROOT}`) && SOURCE.test(file));
      const required = new Set(['.nvmrc', manifest, ...copied, ...testSources]);
      for (const file of Object.keys(plan.globalCacheInputs?.files ?? {})) hashed.add(file);
      for (const file of required) {
        if (!hashed.has(file)) errors.push(`${OPS_TEST} does not hash ${file}`);
      }
    }
    errors.push(...coverageErrors({ pkgDir, refs, hashed, isDir, task: taskName }));
    checked++;
  }
  return { errors, checked };
}

function testRefs(pkgDir, testDir = '') {
  const roots = sources(path.join(repoRoot, pkgDir, testDir)).filter((full) => TEST_FILE.test(repoFile(full).slice(pkgDir.length + 1)));
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true };
  return sourceRefs({ pkgDir, roots, options, runtime: true });
}

function main() {
  const results = ['test', 'typecheck'].map((task) => {
    const out = execFileSync('pnpm', ['exec', 'turbo', 'run', task, '--dry=json'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return planErrors(JSON.parse(out.slice(out.indexOf('{'))), task);
  });
  const errors = [...new Set(results.flatMap((result) => result.errors))];
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    const [test, typecheck] = results;
    console.log(`turbo cross-reads: ${test.checked} test and ${typecheck.checked} typecheck tasks hash their static cross-package reads`);
  }
}

function graphSelfTest() {
  const fixture = mkdtempSync(path.join(repoRoot, '.turbo-cross-reads-'));
  try {
    const pkgDir = repoFile(path.join(fixture, 'consumer'));
    const targetDir = repoFile(path.join(fixture, 'external'));
    const files = {
      'consumer/tsconfig.json': JSON.stringify({ include: ['entry.ts'] }),
      'consumer/tsconfig.tests.json': JSON.stringify({
        compilerOptions: { module: 'NodeNext' }, include: ['compiled.test.ts', 'resource.test.ts'],
      }),
      'consumer/entry.ts': "export { value } from '../external/source.js';",
      'consumer/compiled.test.ts': "import type { Shape } from '../external/types.js';",
      'consumer/resource.test.ts': `
        import { value } from './entry.js';
        import { runtime } from '../external/runtime.js';
        readFileSync('../external/data.json');
        readFileSync('../external/absent.js');
      `,
      'consumer/runtime-only.test.ts': "import { value } from '../external/runtime-only.js';",
      'external/source.ts': 'export const value = 1;',
      'external/types.ts': 'export interface Shape { value: number }',
      'external/runtime.js': 'export const runtime = 1;',
      'external/runtime.d.ts': 'export declare const runtime: number;',
      'external/runtime-only.ts': 'export const value = 2;',
      'external/absent.ts': 'export const ignored = true;',
      'external/data.json': '{}',
    };
    for (const [name, content] of Object.entries(files)) {
      const full = path.join(fixture, name);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    const verify = (task, inputs, expected) => {
      const { errors, checked } = planErrors({ tasks: [
        {
          task, taskId: `consumer#${task}`, directory: pkgDir, dependencies: ['consumer#transit'],
          command: task === 'test' ? 'vitest run' : 'ap-tsc --noEmit && ap-tsc -p tsconfig.tests.json',
        },
        { taskId: 'consumer#transit', directory: pkgDir, dependencies: ['external#transit'] },
        { taskId: 'external#transit', directory: targetDir, inputs: Object.fromEntries(inputs.map((file) => [file, 'hash'])) },
      ] }, task);
      assert.equal(checked, 1);
      assert.deepEqual(errors.map((error) => error.split(' reads ')[1].split(' but ')[0]).sort(),
        expected.map((file) => `${targetDir}/${file}`).sort(), errors.join('\n'));
    };
    const runtime = ['source.ts', 'types.ts', 'runtime.js', 'runtime-only.ts', 'data.json'];
    const compiled = ['source.ts', 'types.ts', 'runtime.d.ts'];
    verify('test', runtime, []);
    verify('typecheck', compiled, []);
    verify('test', runtime.filter((file) => file !== 'source.ts'), ['source.ts']);
    verify('typecheck', compiled.filter((file) => file !== 'types.ts'), ['types.ts']);
    verify('test', runtime.filter((file) => file !== 'data.json'), ['data.json']);
    verify('test', runtime.filter((file) => file !== 'runtime.js'), ['runtime.js']);
    verify('typecheck', compiled.filter((file) => file !== 'runtime.d.ts'), ['runtime.d.ts']);
    return 7;
  } finally {
    rmSync(fixture, { recursive: true });
  }
}

function selfTest() {
  let count = 0;
  const has = (text, file, want) => { assert.ok(referencedPaths(text, file).includes(want), `${file}: expected ${want} in ${referencedPaths(text, file)}`); count++; };
  const hasNot = (text, file, bad) => { assert.ok(!referencedPaths(text, file).includes(bad), `${file}: did not expect ${bad}`); count++; };
  // The three shapes of #2029 and the one of #2002.
  has("const REPO_ROOT = join(__dirname, '..', '..', '..', '..', '..', '..');\nconst R = [join(REPO_ROOT, 'apps', 'platform-api', 'src')];",
    'packages/feature/shared/src/errors/__tests__/x.test.ts', 'apps/platform-api/src');
  has("const root = fileURLToPath(new URL('../../../..', import.meta.url));\nconst SCAN_ROOTS = ['platform', 'menus'];",
    'packages/feature/bridge/src/x.test.ts', 'menus');
  has("const root = new URL('../../../', import.meta.url);\nsource('apps/platform-api/src/modules/a.ts');",
    'menus/log-dev/log-rules/x.test.mjs', 'apps/platform-api/src/modules/a.ts');
  has("readFileSync(new URL('../../../../menus/log-dev/log-models/src/mock/issues.ts', import.meta.url))",
    'packages/feature/shared/src/x.test.ts', 'menus/log-dev/log-models/src/mock/issues.ts');
  has("const p = path.resolve(process.cwd(), 'docs/contract/kernel.md');", 'apps/platform-web/src/x.test.ts', 'docs/contract/kernel.md');
  // Not a path: a bare folder word in a file that never anchors the repo root, and a permission string.
  hasNot("const area = 'menus';", 'packages/sdk/shell/src/x.ts', 'menus');
  hasNot("const REPO = join(__dirname, '../../..'); db('platform'); x(['platform', 'pgboss']); expect(names).toEqual(['platform']);", 'apps/a/src/x.test.ts', 'platform');
  hasNot("const REPO = join(__dirname, '../../..');\n// reads `platform` and 'apps/x/y.ts'\n/* 'menus' */", 'apps/a/src/x.test.ts', 'apps/x/y.ts');
  hasNot("// turbo-cross-reads: names-only — lint targets\nconst REPO_ROOT = 1; lint('apps/x/y.ts');", 'tooling/eslint/src/x.test.ts', 'apps/x/y.ts');
  has("// turbo-cross-reads: names-only —\nconst REPO_ROOT = 1; read('apps/x/y.ts');", 'tooling/eslint/src/x.test.ts', 'apps/x/y.ts');
  has("const u = 'http://h/x'; const REPO_ROOT = 1; read('apps/x/y.ts');", 'tooling/eslint/src/x.test.ts', 'apps/x/y.ts');
  hasNot("const REPO_ROOT = '/'; const p = 'platform:view';", 'packages/sdk/shell/src/x.ts', 'platform:view');
  const isDir = (p) => !/\.[a-z]+$/.test(p);
  const base = { pkgDir: 'packages/feature/shared', isDir };
  const err = (refs, hashed) => coverageErrors({ ...base, refs, hashed: new Set(hashed) });
  const ref = (target) => [{ file: 'packages/feature/shared/src/x.test.ts', target }];
  assert.equal(err(ref('apps/platform-api/src'), ['packages/feature/shared/src/a.ts']).length, 1); count++;
  assert.equal(err(ref('apps/platform-api/src'), ['apps/platform-api/src/a.ts']).length, 0); count++;
  // A directory that holds the package itself is not covered by the package's own files.
  assert.equal(err(ref('packages'), ['packages/feature/shared/src/a.ts']).length, 1); count++;
  assert.equal(err(ref('menus/a/b/c.ts'), []).length, 1); count++;
  assert.equal(err(ref('menus/a/b/c.ts'), ['menus/a/b/c.ts']).length, 0); count++;
  assert.equal(err(ref('packages/feature/shared/src/b.ts'), []).length, 0); count++;
  count += graphSelfTest();
  console.log(`turbo cross-reads self-test: ${count} cases passed`);
}

if (process.argv.includes('--self-test')) selfTest();
else main();
