// The start kit's import boundary (`check-imports.mjs`, first step of the kit's `check`; #4467): network-free, over a hand-built install.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { importFailures } from './fixtures/out-of-repo-assembly/kit/check-imports.mjs';
import { releasePackages } from './sdk-exports.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = join(repoRoot, 'tooling/sdk/fixtures/out-of-repo-assembly');

/** Next to the project: a file outside it. In the project: one installed package with exact, pattern and blocked entries. */
const OUTSIDE = { 'platform/internal.ts': 'export const outside = 1;\n' };
const INSTALLED = {
  'node_modules/@ap/kernel/package.json': JSON.stringify({ name: '@ap/kernel', version: '0.0.0', type: 'module', exports: {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './styles.css': './dist/styles.css',
    './assets/*.css': './dist/*.css', './assets/private/*': null, './blocked': { import: null, default: null },
    './wide/**.css': './dist/*.css', './themes/**.css': null, './themes/*.css': './dist/*.css',
  } }),
  'node_modules/@ap/kernel/dist/index.d.ts': 'export declare const index: number;\n',
  'node_modules/@ap/kernel/dist/index.js': 'export const index = 1;\n',
  'node_modules/@ap/kernel/dist/internal.d.ts': 'export declare const internal: number;\n',
  'node_modules/@ap/kernel/dist/internal.js': 'export const internal = 1;\n',
  'node_modules/@ap/kernel/dist/styles.css': '',
  'node_modules/@ap/kernel/dist/table.css': '',
  'node_modules/@ap/open/package.json': JSON.stringify({ name: '@ap/open', version: '0.0.0' }),
};
function project(files, action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ap-kit-imports-')));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  try {
    for (const [path, text] of Object.entries(OUTSIDE)) write(path, text);
    for (const [path, text] of Object.entries({ ...INSTALLED, ...files })) write(`app/${path}`, text);
    return action(join(root, 'app'), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
/** File names the type checker reports, with the kit's module options; one program for every case, so the test stays fast. */
function refusedByTsc(root, names) {
  const program = ts.createProgram(names.map((name) => join(root, name)), {
    target: ts.ScriptTarget.ES2022, lib: ['lib.es2022.d.ts'], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, noEmit: true, types: [], skipLibCheck: true,
  });
  return names.filter((name) => program.getSemanticDiagnostics(program.getSourceFile(join(root, name))).length > 0);
}

const REFUSED_BY_TSC = {
  'src/entry.ts': "import { internal } from '@ap/kernel/dist/internal.js';\nexport const x = internal;\n",
  'src/missing.ts': "import { a } from '@ap/not-installed';\nexport const x = a;\n",
  'src/transitive.ts': "import { a } from 'transitive-package';\nexport const x = a;\n",
};
const ACCEPTED_BY_TSC = {
  'src/dynamic.ts': ["export const x = () => import('../node_modules/@ap/kernel/dist/internal.js');\n", /^src\/dynamic\.ts:1: .* reaches into node_modules/],
  'src/outside.ts': ["import { outside } from '../../platform/internal';\nexport const x = outside;\n", /^src\/outside\.ts:1: "\.\.\/\.\.\/platform\/internal" leaves the project/],
  'src/path.ts': ["\nimport { internal } from '../node_modules/@ap/kernel/dist/internal.js';\nexport const x = internal;\n", /^src\/path\.ts:2: "\.\.\/node_modules\/@ap\/kernel\/dist\/internal\.js" reaches into node_modules/],
  'src/side-effect.ts': ["import '@ap/kernel/dist/internal.js';\nexport {};\n", /^src\/side-effect\.ts:1: "@ap\/kernel\/dist\/internal\.js" is not an entry of @ap\/kernel/],
  'src/type.ts': ["export type X = typeof import('../node_modules/@ap/kernel/dist/internal.js');\n", /^src\/type\.ts:1: .* reaches into node_modules/],
};

test('tsc refuses an undeclared entry and an uninstalled package by itself, and accepts the paths the rule is for', () => {
  const accepted = Object.fromEntries(Object.entries(ACCEPTED_BY_TSC).map(([name, [source]]) => [name, source]));
  project({ ...REFUSED_BY_TSC, ...accepted }, (root) => {
    assert.deepEqual(refusedByTsc(root, [...Object.keys(REFUSED_BY_TSC), ...Object.keys(accepted)]), Object.keys(REFUSED_BY_TSC));
  });
});

test('what tsc lets through is refused with its file and line', () => {
  for (const [name, [source, message]] of Object.entries(ACCEPTED_BY_TSC)) project({ [name]: source }, (root) => {
    const failures = importFailures(root);
    assert.equal(failures.length, 1, name);
    assert.match(failures[0], message);
  });
});

const DEEP = /reaches into node_modules/;
const LEAVES = /leaves the project/;
const PRIVATE = /is not an entry of @ap\/kernel/;
const PROJECT_FILES = {
  'src/a.ts': 'export {};\n', 'src/b.txt': '', 'src/page/index.tsx': 'export {};\n', 'public/brand.svg': '<svg/>',
};
/** One import per row, from src/. ROOT is the project's absolute path, OUT its parent. The third value is the refusal; none means accepted. */
const SCRIPT_ROWS = [
  ['a declared entry', '@ap/kernel'],
  ['a declared style entry', '@ap/kernel/styles.css'],
  ['a declared entry with a query', '@ap/kernel/styles.css?inline'],
  ['an entry a pattern offers', '@ap/kernel/assets/table.css'],
  ['an entry a pattern offers beside a null key with two stars', '@ap/kernel/themes/table.css'],
  ['a package that is not installed (tsc and the build answer)', '@ap/not-installed'],
  ['a package without an exports field', '@ap/open/dist/any.js'],
  ['a third-party package', 'some-package/deep/file.js'],
  ['a node builtin', 'node:fs'],
  ['an alias', '#kit-assembly'],
  ['an unknown scheme', 'virtual:thing/node_modules/x'],
  ['a project file with a query', './b.txt?raw'],
  ['a query that names node_modules', './b.txt?from=/node_modules/x'],
  ['a path that comes back into the project', '../node_modules/../src/a'],
  ['a public asset', '/brand.svg?url'],
  ['a root path without extension', '/src/a'],
  ['a root path to a folder index', '/src/page'],
  ['a root path nothing provides', '/not/there.svg'],
  ['a remote module', 'https://example.com/node_modules/x.js'],
  ['a remote module without scheme', '//example.com/node_modules/x.js'],
  ['the absolute path of a project file', 'ROOT/src/a.ts'],
  ['a missing file of a folder named like the project', 'ROOT-next/src/a.ts'],
  ['the file: URL of a project file', 'file://ROOT/src/a.ts'],
  ['a file: URL of another host', 'file://host/x.js'],
  ['a relative path into node_modules', '../node_modules/@ap/kernel/dist/index.js', DEEP],
  ['a third-party path into node_modules', '../node_modules/some-package/x.js', DEEP],
  ["the parent folder's node_modules", '../../node_modules/x/y.js', DEEP],
  ['a root path into node_modules', '/node_modules/@ap/kernel/dist/index.js', DEEP],
  ['a file: URL into node_modules', 'file://ROOT/node_modules/@ap/kernel/dist/index.js', DEEP],
  ['a relative path out of the project', '../../platform/internal', LEAVES],
  ['a file: URL out of the project', 'file://OUT/platform/internal.ts', LEAVES],
  ['an existing absolute file outside', 'OUT/platform/internal.ts', LEAVES],
  ['an existing absolute file outside, without extension', 'OUT/platform/internal', LEAVES],
  ['a file the exports do not name', '@ap/kernel/dist/internal.js', PRIVATE],
  ['a subpath the pattern does not match', '@ap/kernel/assets/table.js', PRIVATE],
  ['a pattern with nothing in place of *', '@ap/kernel/assets/.css', PRIVATE],
  ['a subpath a longer null pattern blocks', '@ap/kernel/assets/private/table.css', PRIVATE],
  ['a subpath only a key with two stars could match', '@ap/kernel/wide/table.js', PRIVATE],
  ['an entry whose every condition is null', '@ap/kernel/blocked', PRIVATE],
].map(([name, specifier, reason]) => [name, 'src/case.ts', `import '${specifier}';`, reason]);
/** Whole scripts: every form that carries a module specifier, and what only looks like one. */
const PATH = '../node_modules/@ap/kernel/dist/internal.js';
const FORM_ROWS = [
  ['a side-effect import', `import '${PATH}';`, DEEP],
  ['a value import', `import { internal } from '${PATH}'; export const x = internal;`, DEEP],
  ['a type-only import', `import type { internal } from '${PATH}'; export type X = typeof internal;`, DEEP],
  ['a re-export', `export * from '${PATH}';`, DEEP],
  ['a literal dynamic import', `export const x = () => import('${PATH}');`, DEEP],
  ['an import type', `export type X = typeof import('${PATH}');`, DEEP],
  ['an import = require', `import x = require('${PATH}'); export { x };`, DEEP],
  ['a reference path', `/// <reference path="${PATH}" />`, DEEP],
  ['a value import of an undeclared entry', "import { internal } from '@ap/kernel/dist/internal.js'; export const x = internal;", PRIVATE],
  ['a line comment', `// import '${PATH}';`],
  ['a block comment', `/* import '${PATH}'; */`],
  ['a string', `export const text = "import '${PATH}'";`],
  ['a computed dynamic import', `const path = '${PATH}'; export const x = () => import(path);`],
  ['a parameter named require', `export function format(require: (text: string) => string) { return require('${PATH}'); }`],
  ['a bare require call', `require('${PATH}');`],
].map(([name, source, reason]) => [name, 'src/case.ts', source, reason]);

for (const [name, file, source, reason] of [...SCRIPT_ROWS, ...FORM_ROWS]) {
  test(`${reason ? 'refused' : 'accepted'}: ${name}`, () => project(PROJECT_FILES, (root, out) => {
    writeFileSync(join(root, file), `\n${source.replace('ROOT', root).replace('OUT', out)}\n`);
    const failures = importFailures(root);
    assert.equal(failures.length, reason ? 1 : 0, failures.join('\n'));
    if (reason) { assert.match(failures[0], reason); assert.ok(failures[0].startsWith(`${file}:2: `), failures[0]); }
  }));
}

/** A script the check refuses. */
const AUXILIARY = { 'src/auxiliary.ts': `import '${PATH}';\n` };

/** Paths handed to the file readers of node:fs while `action` runs. */
function opened(t, action) {
  const mocks = ['readFileSync', 'openSync', 'createReadStream'].map((name) => t.mock.method(fs, name));
  syncBuiltinESMExports();
  try { action(); } finally {
    for (const mocked of mocks) mocked.mock.restore();
    syncBuiltinESMExports();
  }
  return mocks.flatMap(({ mock }) => mock.calls.map(({ arguments: [path] }) => String(path)));
}

/** Style sheets belong to the build (host-entry contract §10.5). */
test('a style sheet is not opened and gives no refusal, and a script beside it is still refused', (t) => project({
  ...AUXILIARY, 'src/case.css': '@import "../node_modules/@ap/kernel/dist/table.css";\n@import "@ap/kernel/dist/table.css";\n.a {',
}, (root) => {
  const paths = opened(t, () => assert.deepEqual(importFailures(root).map((line) => line.split(': ')[0]), ['src/auxiliary.ts:1']));
  assert.ok(paths.includes(join(root, 'src/auxiliary.ts')), 'the reads are observed');
  assert.deepEqual(paths.filter((path) => path.endsWith('.css')), []);
}));

test('a bundle copied into public/ is served as it is, so its paths are not checked; src/public/ is source', () => project({
  'public/vendor.js': "import '../../node_modules/x/y.js';\n", 'src/public/vendor.js': "import '../../node_modules/x/y.js';\n",
}, (root) => assert.deepEqual(importFailures(root).map((line) => line.split(': ')[0]), ['src/public/vendor.js:1'])));

test('the refusals of one script come in source order with their own lines', () => project({
  'src/a.ts': `/// <reference path="${PATH}" />\nimport '@ap/kernel';\nexport * from '${PATH}';\nimport y = require('${PATH}');\nrequire('${PATH}');\n\nimport '@ap/kernel/blocked';\nexport const z = () => import('../../platform/internal');\nexport { y };\n`,
}, (root) => {
  const failures = importFailures(root);
  assert.deepEqual(failures.map((line) => line.split(': ')[0]), ['src/a.ts:1', 'src/a.ts:3', 'src/a.ts:4', 'src/a.ts:7', 'src/a.ts:8']);
  [DEEP, DEEP, DEEP, PRIVATE, LEAVES].forEach((reason, index) => assert.match(failures[index], reason));
}));

/** The ways to a line number: the parser's own index, or counting the newlines of the text before it. Numbers only: a failed assertion prints what it compares. */
function lineLookups(t, action) {
  const index = t.mock.method(Object.getPrototypeOf(ts.createSourceFile('x.ts', '', ts.ScriptTarget.Latest)), 'getLineAndCharacterOfPosition');
  const split = t.mock.method(String.prototype, 'split');
  try { action(); } finally { index.mock.restore(); split.mock.restore(); }
  return { lookups: index.mock.callCount(), files: new Set(index.mock.calls.map((call) => call.this)).size, counted: split.mock.calls.filter(({ arguments: [by] }) => by === '\n').length };
}
for (const count of [2048, 4096, 8192]) {
  const lines = Array.from({ length: count }, (_, index) => (index % 2 ? "import './a';" : "import '@ap/kernel';"));
  test(`a generated script of ${count} accepted imports looks no line up`, (t) => project({ ...PROJECT_FILES, 'src/big.ts': lines.join('\n') }, (root) => {
    assert.deepEqual(lineLookups(t, () => assert.deepEqual(importFailures(root), [])), { lookups: 0, files: 0, counted: 0 });
  }));
  test(`two refusals among ${count} imports are looked up in one line index`, (t) => project({
    ...PROJECT_FILES, 'src/big.ts': lines.with(count / 2, `import '${PATH}';`).with(count - 1, "import '@ap/kernel/blocked';").join('\n'),
  }, (root) => {
    const seen = lineLookups(t, () => {
      assert.deepEqual(importFailures(root).map((line) => line.split(': ')[0]), [`src/big.ts:${count / 2 + 1}`, `src/big.ts:${count}`]);
    });
    assert.deepEqual(seen, { lookups: 2, files: 1, counted: 0 });
  }));
}

const CHECKER = readFileSync(join(FIXTURE, 'kit/check-imports.mjs'), 'utf8');
test('without TypeScript the check does not start, and names it', () => project({ 'check-imports.mjs': CHECKER }, (root) => {
  const { status, stderr } = spawnSync(process.execPath, ['check-imports.mjs'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(status, 0);
  assert.match(stderr, /Cannot find package 'typescript'/);
}));

test("a refused import stops the kit's check before tsc and vitest", () => {
  const { scripts } = JSON.parse(readFileSync(join(FIXTURE, 'kit/package.json'), 'utf8'));
  const tool = (name) => ({ [`node_modules/.bin/${name}`]: `#!/bin/sh\necho ran-${name}\n` });
  for (const [files, ran] of [[{}, ['ran-tsc', 'ran-vitest']], [AUXILIARY, []]]) {
    project({ 'check-imports.mjs': CHECKER, ...tool('tsc'), ...tool('vitest'), ...files }, (root) => {
      symlinkSync(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), join(root, 'node_modules/typescript'), 'junction');
      const bin = join(root, 'node_modules/.bin');
      for (const name of ['tsc', 'vitest']) fs.chmodSync(join(bin, name), 0o755);
      const { status, stdout, stderr } = spawnSync(scripts.check, { cwd: root, encoding: 'utf8', shell: true, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` } });
      assert.deepEqual(stdout.split('\n').filter(Boolean), ran, stderr);
      assert.equal(status === 0, ran.length > 0);
      if (ran.length === 0) assert.match(stderr, /src\/auxiliary\.ts:1: .* reaches into node_modules/);
    });
  }
});

test('the kit fixture and the round-trip files the upgrade gate adds pass over the real package entries', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ap-kit-imports-fixture-')));
  try {
    cpSync(join(FIXTURE, 'kit'), root, { recursive: true });
    cpSync(join(FIXTURE, 'round-trip'), join(root, 'round-trip'), { recursive: true });
    for (const { name, dir } of releasePackages()) {
      mkdirSync(join(root, 'node_modules/@ap', name), { recursive: true });
      cpSync(join(repoRoot, dir, 'package.json'), join(root, 'node_modules/@ap', name, 'package.json'));
    }
    assert.deepEqual(importFailures(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the kit's own check runs the boundary first", () => {
  const { scripts } = JSON.parse(readFileSync(join(FIXTURE, 'kit/package.json'), 'utf8'));
  assert.match(scripts.check, /^node check-imports\.mjs && tsc /);
});
