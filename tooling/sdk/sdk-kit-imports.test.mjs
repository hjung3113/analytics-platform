// The start kit's import boundary (`check-imports.mjs`, first step of the kit's `check`; #4467): network-free, over a hand-built install.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { importFailures } from './fixtures/out-of-repo-assembly/kit/check-imports.mjs';
import { releasePackages } from './sdk-exports.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = join(repoRoot, 'tooling/sdk/fixtures/out-of-repo-assembly');

/** A project with one installed package whose `exports` name two entries, and whose dist holds one more file. */
function project(files, action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ap-kit-imports-')));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  try {
    write('app/node_modules/@ap/kernel/package.json', JSON.stringify({ name: '@ap/kernel', version: '0.0.0', type: 'module', exports: {
      '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './styles.css': './dist/styles.css',
    } }));
    for (const name of ['index', 'internal']) {
      write(`app/node_modules/@ap/kernel/dist/${name}.d.ts`, `export declare const ${name}: number;\n`);
      write(`app/node_modules/@ap/kernel/dist/${name}.js`, `export const ${name} = 1;\n`);
    }
    write('app/node_modules/@ap/kernel/dist/styles.css', '');
    write('platform/internal.ts', 'export const outside = 1;\n');
    for (const [path, text] of Object.entries(files)) write(`app/${path}`, text);
    return action(join(root, 'app'));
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

test('what tsc lets through is refused by name: a path into node_modules, a path out of the project, a side-effect import of an undeclared entry', () => {
  for (const [name, [source, message]] of Object.entries(ACCEPTED_BY_TSC)) project({ [name]: source }, (root) => {
    const failures = importFailures(root);
    assert.equal(failures.length, 1, name);
    assert.match(failures[0], message);
  });
});

test('style sheets follow the same rule', () => project({
  'src/style.css': '/* @import "../node_modules/@ap/kernel/dist/a.css"; */\n@import "@ap/kernel/styles.css";\n@import "../node_modules/@ap/kernel/dist/styles.css";\n@import url("@ap/kernel/dist/styles.css");\n',
}, (root) => {
  const failures = importFailures(root);
  assert.equal(failures.length, 2, failures.join('\n'));
  assert.match(failures[0], /src\/style\.css:3: .*reaches into node_modules/);
  assert.match(failures[1], /src\/style\.css:4: .*is not an entry of @ap\/kernel/);
}));

test('declared entries, project files, aliases, queries, comments and strings pass', () => project({
  'src/a.ts': [
    "import { index } from '@ap/kernel';", "import '@ap/kernel/styles.css';", "import raw from './b.txt?raw';", "import { b } from '#kit-assembly';",
    "// import '../node_modules/@ap/kernel/dist/internal.js';", "export const text = \"import '../node_modules/x'\";", 'export { index, raw, b };',
  ].join('\n'),
}, (root) => assert.deepEqual(importFailures(root), [])));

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
