// Self-test of the node-project runtime trap (#4451):
// 1. Recomputes the expected jsdom-only global set from installed jsdom and plain Node, failing if any name is missing.
// 2. Runs direct-process fixtures under the real setup file to verify every access form and library-frame pass-through.
// 3. Runs real Vitest suites through `splitNodeAndJsdomProjects` (the way CI runs packages): caught storage read,
//    read at module load (uncaught and caught), `DOMParser` availability check, `@vitest-environment jsdom` and
//    `@jest-environment jsdom` directives (including after a long comment header), shared-worker violation isolation,
//    and library-frame reads staying green.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BROWSER_GLOBALS } from './node-project-setup.mjs';

const setupFile = fileURLToPath(new URL('./node-project-setup.mjs', import.meta.url));
const setupUrl = pathToFileURL(setupFile).href;
const splitterUrl = pathToFileURL(fileURLToPath(new URL('./vitest-projects.mjs', import.meta.url))).href;
const testDir = path.dirname(setupFile);
const repoRoot = path.resolve(testDir, '..', '..');
const storageUtilPath = path.join(repoRoot, 'packages/sdk/ui/src/utils/storage.ts');

// `tooling/test-support` is not a package itself; resolve Vitest and jsdom from workspace packages.
const kernelRequire = createRequire(path.join(repoRoot, 'packages/sdk/kernel/package.json'));
const screensRequire = createRequire(path.join(repoRoot, 'packages/feature/screens/package.json'));
const vitestEntry = path.join(path.dirname(kernelRequire.resolve('vitest/package.json')), 'vitest.mjs');
const kernelNodeModules = path.join(repoRoot, 'packages/sdk/kernel/node_modules');

// The original 11 trapped globals (kept even when newer Node defines e.g. `localStorage` / `sessionStorage`).
const BASE_BROWSER_GLOBALS = [
  'window',
  'document',
  'localStorage',
  'sessionStorage',
  'matchMedia',
  'HTMLElement',
  'Element',
  'Node',
  'requestAnimationFrame',
  'ResizeObserver',
  'MutationObserver',
];

// Exclusions from the jsdom Window prototype chain:
// - `constructor` is inherited from `Object.prototype` on every JS object, including plain Node `globalThis`.
// - Names starting with `_` are jsdom implementation internals (e.g. `_document`, `_virtualConsole`), not web globals.
const isExcludedJsdomProp = (name, plainNodeKeys) => plainNodeKeys.has(name) || name.startsWith('_');

function plainNodeGlobals() {
  const probe = `
    const keys = new Set();
    for (let obj = globalThis; obj; obj = Object.getPrototypeOf(obj)) {
      for (const k of Reflect.ownKeys(obj)) {
        if (typeof k === 'string') keys.add(k);
      }
    }
    console.log(JSON.stringify([...keys]));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8' });
  assert.equal(child.status, 0, `plain Node global probe failed\n${child.stderr}`);
  return new Set(JSON.parse(child.stdout));
}

function jsdomWindowGlobals(req) {
  const { JSDOM } = req('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  try {
    const names = new Set();
    for (let obj = dom.window; obj && obj !== Object.prototype; obj = Object.getPrototypeOf(obj)) {
      for (const k of Reflect.ownKeys(obj)) {
        if (typeof k === 'string') names.add(k);
      }
    }
    return names;
  } finally {
    dom.window.close();
  }
}

const FIXTURE = `
const out = [];
const attempt = (form, read) => {
  try {
    out.push({ form, threw: false, value: String(read()) });
  } catch (error) {
    out.push({ form, threw: true, message: error.message, isTypeError: error instanceof TypeError });
  }
};
for (const name of ${JSON.stringify(BROWSER_GLOBALS)}) attempt(\`globalThis['\${name}']\`, () => globalThis[name]);
attempt('typeof window', () => typeof window);
attempt('typeof document', () => typeof document);
attempt('destructuring', () => { const { localStorage } = globalThis; return localStorage; });
attempt('bare sessionStorage', () => sessionStorage);
attempt('method call', () => document.querySelector('x'));
attempt('optional chaining', () => window?.location);
attempt('globalThis.matchMedia', () => globalThis.matchMedia('x'));
attempt('in operator (no read)', () => 'window' in globalThis);
await import(${JSON.stringify(setupUrl)} + '?again'); // a second setup run (files share a worker): redefining must work
attempt('re-install over installed getters', () => typeof window);
await import('./lib-user.mjs').then((m) => out.push(...m.out));
console.log(JSON.stringify(out));
`;

// A dependency's own feature check: reads from its frame must not throw.
const LIB = `
const out = [];
const attempt = (form, read) => {
  try {
    out.push({ form, threw: false, value: String(read()) });
  } catch (error) {
    out.push({ form, threw: true, message: error.message });
  }
};
const readAll = (form) => {
  attempt(\`lib: \${form}\`, () => ${JSON.stringify(BROWSER_GLOBALS)}.every((name) => typeof globalThis[name] === 'undefined'));
  attempt('lib: typeof window', () => typeof window);
  attempt('lib: destructuring', () => { const { document } = globalThis; return document; });
};
readAll('every global');
export const probe = readAll;
export { out };
`;

const WORKSPACE_CALLS_LIB = `
import { probe } from './node_modules/trap-fixture-lib/index.mjs';
probe('called from workspace');
console.log('ok');
`;

function run(name, files, entry) {
  const dir = mkdtempSync(path.join(testDir, '.trap-selftest-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    const child = spawnSync(process.execPath, ['--import', setupUrl, path.join(dir, entry)], { encoding: 'utf8' });
    assert.equal(child.status, 0, `fixture ${name} exited ${child.status}\n${child.stderr}`);
    return child.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runVitest(files, { extraArgs = [], nodeIsolate = false, withJsdom = false } = {}) {
  // Lives inside the repository (and outside `node_modules`) so the trap treats fixture tests as workspace source.
  const dir = mkdtempSync(path.join(testDir, '.trap-vitest-'));
  try {
    if (withJsdom) {
      mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
      symlinkSync(path.join(kernelNodeModules, 'jsdom'), path.join(dir, 'node_modules/jsdom'), 'dir');
    }
    const configPath = path.join(dir, 'vitest.config.mjs');
    const allFiles = {
      'vitest.config.mjs': `
import { splitNodeAndJsdomProjects } from ${JSON.stringify(splitterUrl)};
export default {
  test: {
    projects: splitNodeAndJsdomProjects({ nodeIsolate: ${JSON.stringify(nodeIsolate)} }),
  },
};
`,
      ...files,
    };
    for (const [file, text] of Object.entries(allFiles)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    const env = {
      ...process.env,
      NODE_PATH: kernelNodeModules,
      VITEST_MAX_WORKERS: '1',
      VITEST_MAX_FORKS: '1',
      VITEST_MAX_THREADS: '1',
      VITEST_MIN_FORKS: '1',
      VITEST_MIN_THREADS: '1',
    };
    const child = spawnSync(
      process.execPath,
      [vitestEntry, 'run', '--config', configPath, '--no-cache', '--project', 'node', '--reporter=verbose', ...extraArgs],
      { cwd: dir, env, encoding: 'utf8' },
    );
    return {
      status: child.status,
      output: `${child.stdout}\n${child.stderr}`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('generated BROWSER_GLOBALS covers every jsdom window global not in plain Node plus the base 11', () => {
  const nodeKeys = plainNodeGlobals();
  const committed = new Set(BROWSER_GLOBALS);
  const missing = new Set();

  for (const name of BASE_BROWSER_GLOBALS) {
    if (!committed.has(name)) missing.add(name);
  }
  for (const req of [kernelRequire, screensRequire]) {
    for (const name of jsdomWindowGlobals(req)) {
      if (!isExcludedJsdomProp(name, nodeKeys) && !committed.has(name)) missing.add(name);
    }
  }

  assert.deepEqual(
    [...missing].sort(),
    [],
    `BROWSER_GLOBALS is missing ${missing.size} name(s); regenerate tooling/test-support/browser-globals.mjs`,
  );
});

test('every access form of every browser global throws from workspace source', () => {
  const out = JSON.parse(run('forms', { 'forms.mjs': FIXTURE, 'lib-user.mjs': `import { out } from './node_modules/trap-fixture-lib/index.mjs'; export { out };`, 'node_modules/trap-fixture-lib/index.mjs': LIB }, 'forms.mjs'));
  const threw = (form) => {
    const hit = out.find((item) => item.form === form);
    assert.ok(hit, `no result for ${form}`);
    assert.equal(hit.threw, true, `${form} did not throw (value: ${hit.value})`);
    assert.match(hit.message, /read in the Vitest `node` project by .*forms\.mjs:\d+:\d+/);
    assert.match(hit.message, /rename.*to `\.test\.ts`/);
    assert.equal(hit.isTypeError, false, `${form}: an ordinary Error, not a "not defined" TypeError`);
  };
  for (const name of BROWSER_GLOBALS) {
    threw(`globalThis['${name}']`);
    assert.match(out.find((item) => item.form === `globalThis['${name}']`).message, new RegExp(`"${name}" was read`));
  }
  for (const form of ['typeof window', 'typeof document', 'destructuring', 'bare sessionStorage', 'method call', 'optional chaining', 'globalThis.matchMedia', 're-install over installed getters']) threw(form);
  assert.equal(out.find((item) => item.form === 'in operator (no read)').threw, false, '`in` does not read the getter');
});

test('a read from a library frame does not throw', () => {
  const out = JSON.parse(run('library', { 'forms.mjs': FIXTURE, 'lib-user.mjs': `import { out } from './node_modules/trap-fixture-lib/index.mjs'; export { out };`, 'node_modules/trap-fixture-lib/index.mjs': LIB }, 'forms.mjs'));
  const lib = out.filter((item) => item.form.startsWith('lib: '));
  assert.equal(lib.length, 3);
  for (const item of lib) {
    assert.equal(item.threw, false, `${item.form}: ${item.message}`);
    // `every global` is a probe over all names; the other two read one global.
    assert.equal(item.value, item.form === 'lib: every global' ? 'true' : 'undefined');
  }
  // The library is probed from its own module and again through a function a workspace file called.
  const stdout = run('library called from workspace', { 'main.mjs': WORKSPACE_CALLS_LIB, 'node_modules/trap-fixture-lib/index.mjs': LIB }, 'main.mjs');
  assert.equal(stdout.trim(), 'ok');
});

test('vitest: a caught storage read still fails the run', () => {
  const result = runVitest({
    'caught-storage.node.test.ts': `
import { describe, expect, it } from 'vitest';
import { readLocalStorage } from ${JSON.stringify(storageUtilPath)};

describe('caught storage read', () => {
  it('swallows localStorage error inside readLocalStorage', () => {
    const value = readLocalStorage('k', (raw) => raw ?? 'decoded', 'fallback');
    expect(value).toBe('fallback');
  });
});
`,
  });
  assert.notEqual(result.status, 0, `expected caught storage read to fail\n${result.output}`);
  assert.match(result.output, /"localStorage" was read/);
});

test('vitest: a caught read at module load fails the file', () => {
  const result = runVitest({
    'module-load.node.test.ts': `
import { expect, it } from 'vitest';

let result = 'skipped';
try {
  result = typeof window;
} catch {
  result = 'caught';
}

it('passes on its own', () => {
  expect(result).toBe('caught');
});
`,
  });
  assert.notEqual(result.status, 0, `expected module-load read to fail\n${result.output}`);
  assert.match(result.output, /"window" was read/);
});

test('vitest: a DOMParser availability check fails the run', () => {
  const result = runVitest({
    'domparser.node.test.ts': `
import { expect, it } from 'vitest';

it('skips browser branch when DOMParser is missing', () => {
  if (typeof DOMParser !== 'undefined') {
    expect(new DOMParser()).toBeTruthy();
  }
  expect(true).toBe(true);
});
`,
  });
  assert.notEqual(result.status, 0, `expected DOMParser check to fail\n${result.output}`);
  assert.match(result.output, /"DOMParser" was read/);
});

for (const directive of ['@vitest-environment jsdom', '@jest-environment jsdom']) {
  test(`vitest: a ${directive} directive on a *.node.test.* file fails at setup`, () => {
    const header = `// ${'x'.repeat(750)}\n`;
    const result = runVitest(
      {
        'override.node.test.ts': `${header}// ${directive}
import { expect, it } from 'vitest';

it('runs under overridden jsdom', () => {
  expect(typeof window).toBe('object');
});
`,
      },
      { withJsdom: true },
    );
    assert.notEqual(result.status, 0, `expected ${directive} override to fail\n${result.output}`);
    assert.match(result.output, /DOM is already present in the Vitest `node` project/);
  });
}

test('vitest: a library-frame read stays green', () => {
  const result = runVitest({
    'lib-check.node.test.ts': `
import { expect, it } from 'vitest';
import { hasBrowser } from './node_modules/trap-fixture-lib/index.mjs';

it('allows library feature detection', () => {
  expect(hasBrowser()).toBe(false);
});
`,
    'node_modules/trap-fixture-lib/index.mjs': `
export function hasBrowser() {
  return typeof window !== 'undefined' || typeof DOMParser !== 'undefined' || typeof localStorage !== 'undefined';
}
`,
  });
  assert.equal(result.status, 0, `expected library-frame read to pass\n${result.output}`);
});

test('vitest: shared-worker violations fail only the offending file', () => {
  const result = runVitest(
    {
      'bad.node.test.ts': `
import { expect, it } from 'vitest';
it('catches a read', () => {
  try { void window; } catch {}
  expect(true).toBe(true);
});
`,
      'good.node.test.ts': `
import { expect, it } from 'vitest';
it('is clean', () => {
  expect(1 + 1).toBe(2);
});
`,
    },
    { nodeIsolate: false },
  );
  assert.notEqual(result.status, 0, `expected bad file to fail\n${result.output}`);
  assert.match(result.output, /FAIL\s+.*bad\.node\.test\.ts/);
  assert.match(result.output, /✓\s+\|node\|\s+good\.node\.test\.ts/);
});
