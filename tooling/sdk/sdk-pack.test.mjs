import assert from 'node:assert/strict';
import test from 'node:test';

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SDK_PACKAGES, releaseSourceEntries } from './sdk-exports.mjs';
import { assertReadme, readmeProblems, releaseManifest, validateArchive, validateImports } from './sdk-pack.mjs';

const source = {
  name: '@ap/components',
  exports: { '.': './src/index.ts' },
  dependencies: { '@ap/contracts': 'workspace:*', '@ap/kernel': 'workspace:*', echarts: '^6.1.0' },
  devDependencies: { vitest: '^5.1.2' },
  peerDependencies: { react: '^19.0.0', vitest: '^3.2.7 || ^4.0.0 || ^5.1.2' },
  peerDependenciesMeta: { vitest: { optional: true } },
};

test('siblings become exact-version peers, never dependencies (#806)', () => {
  const manifest = releaseManifest('components', source, '1.2.3');
  assert.deepEqual(manifest.dependencies, { echarts: '^6.1.0' });
  assert.deepEqual(manifest.peerDependencies, { react: '^19.0.0', vitest: '^3.2.7 || ^4.0.0 || ^5.1.2', '@ap/contracts': '1.2.3', '@ap/kernel': '1.2.3' });
  assert.deepEqual(manifest.peerDependenciesMeta, { vitest: { optional: true } });
});

test('@ap/components declares vitest as an optional peer spanning the kit Vitest majors, not its own dev version (#3030)', () => {
  assert.throws(() => releaseManifest('components', { ...source, peerDependenciesMeta: undefined }, '1.2.3'), /optional peer/);
  const { vitest: _vitest, ...peers } = source.peerDependencies;
  assert.throws(() => releaseManifest('components', { ...source, peerDependencies: peers }, '1.2.3'), /optional peer/);
});

test('a package with only siblings gets no dependencies field', () => {
  const manifest = releaseManifest('kernel', { name: '@ap/kernel', exports: { '.': './src/index.ts' }, dependencies: { '@ap/contracts': 'workspace:*' } }, '1.2.3');
  assert.equal('dependencies' in manifest, false);
  assert.deepEqual(manifest.peerDependencies, { '@ap/contracts': '1.2.3' });
});

test('workspace-only exports stay out of the release manifest', () => {
  const exports = { '.': { types: './dist/index.d.ts', import: './dist/index.js' } };
  const manifest = releaseManifest('contracts', {
    name: '@ap/contracts',
    exports: { '.': './src/index.ts', './testing/saved-view-panels': './test-support/saved-view-panels.ts' },
    publishConfig: { exports },
  }, '1.2.3');
  assert.deepEqual(manifest.exports, exports);
});

test('the workspace-only test entry stays out without publishConfig and fails when published', () => {
  const testEntry = { './testing/saved-view-panels': './test-support/saved-view-panels.ts' };
  const bare = { name: '@ap/contracts', exports: { '.': './src/index.ts', ...testEntry } };
  assert.deepEqual(releaseSourceEntries(bare).map(([subpath]) => subpath), ['.']);
  const published = { ...bare, publishConfig: { exports: { '.': './dist/index.js', './testing/saved-view-panels': './dist/x.js' } } };
  assert.throws(() => releaseSourceEntries(published), /workspace-only export.*must not be in publishConfig\.exports/);
});

test('a non-test workspace export missing from publishConfig.exports fails', () => {
  const manifest = {
    ...source,
    exports: { ...source.exports, './extra': './src/extra.ts' },
    publishConfig: { exports: { '.': './dist/index.js' } },
  };
  assert.throws(() => releaseManifest('components', manifest, '1.2.3'), /\.\/extra.*missing from publishConfig\.exports/);
});

test('a published export missing from workspace exports fails', () => {
  const manifest = {
    ...source,
    publishConfig: { exports: { '.': './dist/index.js', './extra': './dist/extra.js' } },
  };
  assert.throws(() => releaseManifest('components', manifest, '1.2.3'), /\.\/extra.*missing from workspace exports/);
});

test('the archive check rejects a sibling dependency and a loose sibling peer', () => {
  const paths = ['package/package.json', 'package/dist/index.js', 'package/README.md'];
  const exports = { '.': './dist/index.js' };
  // The README that goes with `paths`: a valid one, so the three checks below reach the manifest rules.
  const readme = '# @ap/kernel\n\nKernel 런타임입니다.\n';
  const exportsManifest = { exports };
  const validate = (manifest) => validateArchive('kernel', paths, manifest, '1.2.3', readme);
  assert.throws(() => validate({ ...exportsManifest, dependencies: { '@ap/contracts': '1.2.3' } }), /siblings must be exact-version peerDependencies/);
  assert.throws(() => validate({ ...exportsManifest, peerDependencies: { '@ap/contracts': '^1.2.3' } }), /expected exactly 1\.2\.3/);
  assert.doesNotThrow(() => validate({ ...exportsManifest, peerDependencies: { '@ap/contracts': '1.2.3' } }));
});

test('the SDK five ship README.md next to dist; a release unit 2 package does not', () => {
  const source2 = { name: '@ap/app-host', exports: { '.': './src/index.ts' } };
  for (const name of SDK_PACKAGES) assert.deepEqual(releaseManifest(name, source, '1.2.3').files, ['dist', 'README.md']);
  assert.deepEqual(releaseManifest('app-host', source2, '1.2.3').files, ['dist']);
});

const OK_README = '# @ap/kernel\n\nKernel 런타임입니다. 자세한 규칙은 https://example.com/rules 를 보세요.\n\n## 진입점\n\n[위로](#apkernel)\n';

test('a README link must be http(s) or an in-page anchor, and the repository must stay unnamed', () => {
  assert.deepEqual(readmeProblems(OK_README), []);
  assert.deepEqual(readmeProblems('규칙: https://example.com/a/blob/main/packages/x/AGENTS.md#rules\n'), [], 'a repository file named inside an http URL is allowed');
  for (const [text, problem] of [
    ['[가이드](../guides/a.md)', 'link to "../guides/a.md"'],
    ['[가이드](./AGENTS.md)', 'link to "./AGENTS.md"'],
    ['[가이드](docs/contract/kernel.md)', 'link to "docs/contract/kernel.md"'],
    ['[가이드](AGENTS.md)', 'link to "AGENTS.md"'],
    ['[그림](./img/a.png)', 'link to "./img/a.png"'],
    ['[메일](mailto:a@b.c)', 'link to "mailto:a@b.c"'],
    ['[가이드][g]\n\n[g]: docs/a.md', 'reference link to "docs/a.md"'],
    ['규칙은 docs/contract/kernel.md 에 있습니다.', 'repository path "docs/"'],
    ['작업 규칙은 AGENTS.md를 봅니다.', 'repository path "AGENTS.md"'],
  ]) {
    assert.ok(readmeProblems(text).includes(problem), `${text} → ${readmeProblems(text).join('; ')}`);
    assert.throws(() => assertReadme('kernel', text), /kernel README\.md is not readable without the repository/);
  }
  assert.doesNotThrow(() => assertReadme('kernel', OK_README));
  assert.throws(() => assertReadme('kernel', ' \n'), /kernel README\.md is empty/);
});

test('an SDK tarball without README.md fails, with the README text checked; unit 2 needs none', () => {
  const manifest = { exports: { '.': './dist/index.js' } };
  const dist = ['package/package.json', 'package/dist/index.js'];
  assert.throws(() => validateArchive('ui', dist, manifest, '1.2.3'), /ui tarball has no README\.md/);
  assert.throws(() => validateArchive('ui', [...dist, 'package/README.md'], manifest, '1.2.3', '[규칙](../docs/a.md)'), /ui README\.md is not readable/);
  assert.doesNotThrow(() => validateArchive('ui', [...dist, 'package/README.md'], manifest, '1.2.3', OK_README));
  assert.doesNotThrow(() => validateArchive('app-host', dist, manifest, '1.2.3'));
});

test('each SDK package README reads without the repository and names every released entry', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  for (const name of SDK_PACKAGES) {
    const packageRoot = join(repoRoot, 'packages/sdk', name);
    const readme = readFileSync(join(packageRoot, 'README.md'), 'utf8');
    assert.doesNotThrow(() => assertReadme(`@ap/${name}`, readme), name);
    assert.ok(readme.trimEnd().split('\n').length <= 30, `${name} README is longer than ~25 lines`);
    for (const [subpath, target] of releaseSourceEntries(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')))) {
      assert.ok(existsSync(join(packageRoot, target)), `@ap/${name} exports ${subpath} → missing ${target}`);
      assert.ok(readme.includes(`\`${subpath}\``), `@ap/${name} README does not name the released entry ${subpath}`);
    }
  }
});

const peersManifest = {
  name: '@ap/kernel',
  exports: { '.': './dist/index.js' },
  peerDependencies: { '@ap/contracts': '1.2.3' },
};

test('a dist file importing an undeclared @ap/* package fails, naming file and package', () => {
  const files = [{ path: 'dist/index.js', text: "import { x } from '@ap/ui';\n" }];
  assert.throws(() => validateImports('kernel', files, peersManifest), /dist\/index\.js.*@ap\/ui.*not a peerDependencies entry/);
});

test('comments between the keyword and the specifier do not hide an undeclared import', () => {
  for (const text of [
    "export const load = () => import(/* chunk annotation */ '@ap/undeclared');\n",
    "import { x } from /* note */ '@ap/undeclared';\n",
    "import { x } from // note\n '@ap/undeclared';\n",
    "import// note\n'@ap/undeclared';\n",
    "const glob = '/*';\nimport { x } from '@ap/undeclared';\nconst end = '*/';\n",
    "const s = 'msg // tail'; import { y } from '@ap/undeclared';\n",
  ]) {
    assert.throws(() => validateImports('kernel', [{ path: 'dist/index.js', text }], peersManifest), /@ap\/undeclared/);
  }
  const commented = [{ path: 'dist/index.js', text: "/* import '@ap/ui'; */\nconst u = 'http://x.test/a';\n" }];
  assert.doesNotThrow(() => validateImports('kernel', commented, peersManifest));
});

test('a declared peer and a subpath of it pass the import check', () => {
  const files = [
    { path: 'dist/index.js', text: "import { a } from '@ap/contracts';\nexport const b = (await import('@ap/contracts/vocab')).b;\n" },
    { path: 'dist/index.d.ts', text: "import type { A } from '@ap/contracts';\nimport '@ap/contracts';\n" },
  ];
  assert.doesNotThrow(() => validateImports('kernel', files, peersManifest));
});

test('the import check allows the package importing itself and skips non-dist files', () => {
  assert.doesNotThrow(() => validateImports('kernel', [{ path: 'dist/index.js', text: "import '@ap/kernel/host';\n" }], peersManifest));
  assert.doesNotThrow(() => validateImports('kernel', [{ path: 'src/index.ts', text: "import '@ap/ui';\n" }], peersManifest));
});
