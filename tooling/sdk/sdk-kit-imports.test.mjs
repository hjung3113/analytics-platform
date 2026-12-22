// The start kit's import boundary (`check-imports.mjs`, first step of the kit's `check`; #4467): network-free, over a hand-built install.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { importFailures } from './fixtures/out-of-repo-assembly/kit/check-imports.mjs';
import { releasePackages } from './sdk-exports.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = join(repoRoot, 'tooling/sdk/fixtures/out-of-repo-assembly');

/** Next to the project: a file outside it. In the project: one installed package with exact, pattern and blocked entries. */
const OUTSIDE = { 'platform/internal.ts': 'export const outside = 1;\n', 'platform/a.css': '' };
const INSTALLED = {
  'node_modules/@ap/kernel/package.json': JSON.stringify({ name: '@ap/kernel', version: '0.0.0', type: 'module', exports: {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './styles.css': './dist/styles.css',
    './assets/*.css': './dist/*.css', './assets/private/*': null, './blocked': { import: null, default: null },
  } }),
  'node_modules/@ap/kernel/dist/index.d.ts': 'export declare const index: number;\n',
  'node_modules/@ap/kernel/dist/index.js': 'export const index = 1;\n',
  'node_modules/@ap/kernel/dist/internal.d.ts': 'export declare const internal: number;\n',
  'node_modules/@ap/kernel/dist/internal.js': 'export const internal = 1;\n',
  'node_modules/@ap/kernel/dist/styles.css': '',
  'node_modules/@ap/kernel/dist/table.css': '',
};
/** The kit's installed Vite: the style sheets are read with the PostCSS it brings. */
const VITE = dirname(createRequire(join(repoRoot, 'apps/platform-web/package.json')).resolve('vite/package.json'));
const linkVite = (root) => symlinkSync(VITE, join(root, 'node_modules/vite'), 'junction');
function project(files, action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ap-kit-imports-')));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  try {
    for (const [path, text] of Object.entries(OUTSIDE)) write(path, text);
    for (const [path, text] of Object.entries({ ...INSTALLED, ...files })) write(`app/${path}`, text);
    linkVite(join(root, 'app'));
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
  'src/a.ts': 'export {};\n', 'src/b.txt': '', 'src/local.css': '', 'src/page/index.tsx': 'export {};\n', 'public/brand.svg': '<svg/>',
};
/** One import per row, from src/. ROOT is the project's absolute path, OUT its parent. The third value is the refusal; none means accepted. */
const SCRIPT_ROWS = [
  ['a declared entry', '@ap/kernel'],
  ['a declared style entry', '@ap/kernel/styles.css'],
  ['a declared entry with a query', '@ap/kernel/styles.css?inline'],
  ['an entry a pattern offers', '@ap/kernel/assets/table.css'],
  ['a package that is not installed (tsc and the build answer)', '@ap/not-installed'],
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
  ['an entry whose every condition is null', '@ap/kernel/blocked', PRIVATE],
].map(([name, specifier, reason]) => [name, 'src/case.ts', `import '${specifier}';`, reason]);
const STYLE_ROWS = [
  ['a declared entry', '@import "@ap/kernel/styles.css";'],
  ['an entry a pattern offers', "@import '@ap/kernel/assets/table.css' layer(base);"],
  ['a third-party sheet', '@import "tailwindcss";'],
  ['a bare project path', '@import "local.css";'],
  ['a remote sheet', '@import url("https://example.com/node_modules/a.css");'],
  ['a comment', '/* @import "../node_modules/x/a.css"; */'],
  ['a string', '.a::before { content: "See; @import \'@ap/kernel/internal.css\'"; }'],
  ['a string with an escaped quote', '.a::before { content: "\\"; @import \'../node_modules/x/a.css\'; "; }'],
  ['an unquoted url', '.a { background: url(data:x;@import"../node_modules/x"); }'],
  ['the value of a custom property', '.a { --note: @import "../node_modules/x/a.css"; }'],
  ['a comment that ends before other text', '@import /* a */ b */ "../node_modules/x/a.css";'],
  ['another at-rule', '@import-note "../node_modules/x/a.css";'],
  ['an at-rule in the braces of a custom property', '.a { --note: { @import "../node_modules/x/a.css"; }; }'],
  ['a sheet that does not parse (the build answers)', '@import "../node_modules/x/a.css"; .a {'],
  ['an unterminated url( sequence', `.a { b: ${'url('.repeat(64 * 1024)}`],
  ['a relative path into node_modules', '@import "../node_modules/@ap/kernel/dist/table.css";', DEEP],
  ['a bare path into node_modules', '@import "node_modules/@ap/kernel/dist/table.css";', DEEP],
  ['an unquoted url into node_modules', '@import url(../node_modules/@ap/kernel/dist/table.css) screen;', DEEP],
  ['a comment inside url()', '@import url("../node_modules/@ap/kernel/dist/table.css" /* a */);', DEEP],
  ['an escaped quote in the operand', '@import "../node_modules/x/a\\"b.css";', DEEP],
  ['an escaped parenthesis in an unquoted url', '@import url(../node_modules/x/a\\)b.css);', DEEP],
  ['no space before the operand', '@import"../node_modules/@ap/kernel/dist/table.css";', DEEP],
  ['a comment before the operand', '/* a */ @import /* b */ "../node_modules/@ap/kernel/dist/table.css";', DEEP],
  ['an at-rule inside a block', '.a { color: red; @reference "../node_modules/@ap/kernel/dist/table.css"; }', DEEP],
  ['a path out of the project', '@import "../../platform/a.css";', LEAVES],
  ['a quoted url to an undeclared entry', '@import url( "@ap/kernel/dist/table.css" );', PRIVATE],
  ['a plugin that is an undeclared entry', "@plugin '@ap/kernel/dist/internal.js';", PRIVATE],
].map(([name, source, reason]) => [name, 'src/case.css', source, reason]);

for (const [name, file, source, reason] of [...SCRIPT_ROWS, ...STYLE_ROWS]) {
  test(`${reason ? 'refused' : 'accepted'}: ${file.split('.').at(-1)}: ${name}`, () => project(PROJECT_FILES, (root, out) => {
    writeFileSync(join(root, file), `\n${source.replace('ROOT', root).replace('OUT', out)}\n`);
    const failures = importFailures(root);
    assert.equal(failures.length, reason ? 1 : 0, failures.join('\n'));
    if (reason) { assert.match(failures[0], reason); assert.ok(failures[0].startsWith(`${file}:2: `), failures[0]); }
  }));
}

test('every import of a style sheet is read, and the refusals come in source order with their lines', () => project({
  'src/mixed.css': '/* @import "../node_modules/x/a.css"; */\n@import "@ap/kernel/styles.css";\n@import "../node_modules/@ap/kernel/dist/table.css";\n@import "@ap/kernel/dist/table.css";\n',
}, (root) => {
  const failures = importFailures(root);
  assert.equal(failures.length, 2, failures.join('\n'));
  assert.match(failures[0], /^src\/mixed\.css:3: .* reaches into node_modules/);
  assert.match(failures[1], /^src\/mixed\.css:4: .* is not an entry of @ap\/kernel/);
}));

test('without the PostCSS of Vite the check fails and says so; style sheets are never skipped', () => project({
  'src/a.css': '@import "../node_modules/x/a.css";\n',
}, (root) => {
  unlinkSync(join(root, 'node_modules/vite'));
  assert.throws(() => importFailures(root), /PostCSS was not found through the installed vite package/);
  mkdirSync(join(root, 'node_modules/vite'));
  writeFileSync(join(root, 'node_modules/vite/package.json'), '{ "name": "vite" }');
  assert.throws(() => importFailures(root), /PostCSS was not found through the installed vite package/);
}));

test('a bundle copied into public/ is served as it is, so its paths are not checked; src/public/ is source', () => project({
  'public/vendor.js': "require('../../elsewhere/x.js'); require('../node_modules/x/y.js');\n", 'src/public/a.ts': "import '../../node_modules/x/y.js';\n",
}, (root) => assert.deepEqual(importFailures(root).map((line) => line.split(': ')[0]), ['src/public/a.ts:1'])));

test('comments and strings of a script are no import; every literal import form is', () => project({
  'src/a.ts': "// import '../node_modules/x';\nexport const text = \"import '../node_modules/x'\";\n",
  'src/b.ts': "/// <reference path=\"../node_modules/x/b.d.ts\" />\nexport * from '../node_modules/x/1';\nimport y = require('../node_modules/x/2');\nrequire('../node_modules/x/3');\nexport { y };\n",
}, (root) => assert.deepEqual(importFailures(root).map((line) => line.split(': ')[0]), ['src/b.ts:1', 'src/b.ts:2', 'src/b.ts:3', 'src/b.ts:4'])));

test('the kit fixture and the round-trip files the upgrade gate adds pass over the real package entries', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ap-kit-imports-fixture-')));
  try {
    cpSync(join(FIXTURE, 'kit'), root, { recursive: true });
    cpSync(join(FIXTURE, 'round-trip'), join(root, 'round-trip'), { recursive: true });
    for (const { name, dir } of releasePackages()) {
      mkdirSync(join(root, 'node_modules/@ap', name), { recursive: true });
      cpSync(join(repoRoot, dir, 'package.json'), join(root, 'node_modules/@ap', name, 'package.json'));
    }
    linkVite(root);
    assert.deepEqual(importFailures(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the kit's own check runs the boundary first", () => {
  const { scripts } = JSON.parse(readFileSync(join(FIXTURE, 'kit/package.json'), 'utf8'));
  assert.match(scripts.check, /^node check-imports\.mjs && tsc /);
});
