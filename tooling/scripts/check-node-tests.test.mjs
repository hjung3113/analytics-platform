import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkNodeTests, checkNodeTestSource } from './check-node-tests.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('repo node-project test files pass the guard', () => {
  const { violations, checkedFiles } = checkNodeTests({ rootDir: REPO_ROOT });
  assert.deepEqual(violations, []);
  assert.ok(checkedFiles > 0);
});

test('checkNodeTests finds every *.node.test.ts(x) file, and only those, without a config', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'node-test-guard-'));
  try {
    const write = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };
    write('pkg/src/__tests__/bad.node.test.ts', `import { render } from '@testing-library/react';\ndocument.body;\n`);
    write('pkg/src/__tests__/bad.node.test.tsx', `const el = <div />;\nwindow.innerWidth;\n`);
    write('pkg/src/__tests__/ok.node.test.ts', `export const x = 1;\n`);
    write('pkg/src/__tests__/dom.test.ts', `import { render } from '@testing-library/react';\ndocument.body;\n`);
    write('pkg/src/__tests__/ignored.test.tsx', `window.location;\n`);
    write('node_modules/dep/x.node.test.ts', `document.body;\n`);
    const res = checkNodeTests({ rootDir: tmp });
    assert.equal(res.checkedFiles, 3);
    assert.deepEqual(
      res.violations.map((v) => `${v.file} (${v.kind}): ${v.detail}`).sort(),
      [
        'pkg/src/__tests__/bad.node.test.ts (browser-global): document',
        'pkg/src/__tests__/bad.node.test.ts (dom-import): @testing-library/react',
        'pkg/src/__tests__/bad.node.test.tsx (browser-global): window',
      ],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
