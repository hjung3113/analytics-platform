import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkNodeTests, checkNodeTestSource, extractNodeFilesFromConfig } from './check-node-tests.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('repo node-project test files pass the guard', () => {
  const { violations, checkedFiles } = checkNodeTests({ rootDir: REPO_ROOT });
  assert.deepEqual(violations, []);
  assert.ok(checkedFiles >= 0);
});

test('extractNodeFilesFromConfig reads inline arrays and referenced constants', () => {
  const cfg = `
    import { defineConfig } from 'vitest/config';
    import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';
    const NODE_TESTS = ['src/a.test.ts', 'src/b.test.ts'];
    export default defineConfig({
      test: { projects: splitNodeAndJsdomProjects({ nodeFiles: NODE_TESTS, nodeIsolate: false }) },
    });
  `;
  assert.deepEqual(extractNodeFilesFromConfig(cfg), ['src/a.test.ts', 'src/b.test.ts']);

  const inline = `
    export default defineConfig({
      test: { projects: splitNodeAndJsdomProjects({ nodeFiles: ['src/only.test.ts'] }) },
    });
  `;
  assert.deepEqual(extractNodeFilesFromConfig(inline), ['src/only.test.ts']);
});

test('rejects DOM testing library imports, document/window globals, jsdom directive and env skip', () => {
  const cases = [
    ["import { render } from '@testing-library/react';", 'dom-import'],
    ["import '@testing-library/jest-dom/vitest';", 'dom-import'],
    ["import { stubCompactTableGeometry } from '@ap/components/testing';", 'dom-import'],
    ["import { createRoot } from 'react-dom/client';", 'dom-import'],
    ['const el = document.createElement("div");', 'browser-global'],
    ['const w = window.innerWidth;', 'browser-global'],
    ['const w = globalThis.window;', 'browser-global'],
    ['// @vitest-environment jsdom\nexport const x = 1;', 'env-directive'],
    ['it.skipIf(typeof window === "undefined")("x", () => {});', 'env-skip'],
  ];
  for (const [src, expectedKind] of cases) {
    const issues = checkNodeTestSource(src, 'src/bad.test.ts');
    assert.ok(
      issues.some((i) => i.kind === expectedKind),
      `expected ${expectedKind} for ${src}, got ${JSON.stringify(issues)}`,
    );
  }
});

test('allows comments, strings, type imports, local bindings and react-dom/server', () => {
  const src = `
    import type { render } from '@testing-library/react';
    import { renderToStaticMarkup } from 'react-dom/server';
    // document and window mentioned only in a comment
    const label = 'window.document';
    function helper(window: { width: number }) { return window.width; }
    export const out = { label, helper, renderToStaticMarkup };
  `;
  assert.deepEqual(checkNodeTestSource(src, 'src/ok.test.ts'), []);
});

test('checkNodeTests fails on a fixture package with a bad file or missing entry', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'node-test-guard-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'vitest.config.ts'),
      `export default { test: { projects: splitNodeAndJsdomProjects({ nodeFiles: ['src/bad.test.ts', 'src/missing.test.ts'] }) } };`,
    );
    fs.writeFileSync(path.join(tmp, 'src/bad.test.ts'), `import { render } from '@testing-library/react';\ndocument.body;\n`);
    const res = checkNodeTests({ rootDir: tmp });
    assert.equal(res.violations.some((v) => v.kind === 'dom-import'), true);
    assert.equal(res.violations.some((v) => v.kind === 'browser-global'), true);
    assert.equal(res.violations.some((v) => v.kind === 'missing-file'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
