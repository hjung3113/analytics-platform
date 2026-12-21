// Self-test of the node-project runtime trap (#4451):
// 1. Recomputes expected jsdom window globals and `navigator` members against committed Node exclusions, failing on any miss.
// 2. Runs direct-process fixtures under the real setup file to verify every access form, unhandled rejection, and library pass-through.
// 3. Runs real Vitest suites through `splitNodeAndJsdomProjects` (reading pass/fail/skip state from the JSON reporter):
//    caught storage read, caught read with a test `unhandledRejection` listener, caught module-load read (including `it.skipIf`-skipped with a clean shared-worker sibling),
//    fake timers, `DOMParser` and `navigator.onLine` checks, `@vitest-environment jsdom` and `@jest-environment jsdom`
//    directives (including after a long comment header), shared-worker isolation, and library-frame pass-through.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BASE_BROWSER_GLOBALS,
  EXCLUDED_NODE_GLOBALS,
  EXCLUDED_NODE_NAVIGATOR_MEMBERS,
} from './browser-globals.mjs';
import { BROWSER_GLOBALS, NAVIGATOR_MEMBERS } from './node-project-setup.mjs';
import { splitNodeAndJsdomProjects } from './vitest-projects.mjs';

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

// Exclusions from the jsdom Window / Navigator prototype chains:
// - Names committed in `browser-globals.mjs` as present on Node (so the test does not depend on the running Node patch).
// - Names starting with `_` are jsdom implementation internals (e.g. `_document`, `_virtualConsole`), not web globals.
const isExcludedJsdomProp = (name, excluded) => excluded.has(name) || name.startsWith('_');

function collectChainKeys(start) {
  const names = new Set();
  for (let obj = start; obj && obj !== Object.prototype; obj = Object.getPrototypeOf(obj)) {
    for (const k of Reflect.ownKeys(obj)) {
      if (typeof k === 'string') names.add(k);
    }
  }
  return names;
}

function jsdomInventory(req) {
  const { JSDOM } = req('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  try {
    return {
      globals: collectChainKeys(dom.window),
      navigator: collectChainKeys(dom.window.navigator),
    };
  } finally {
    dom.window.close();
  }
}

const FIXTURE = `
const out = [];
const rejections = [];
process.on('unhandledRejection', (err) => rejections.push(err instanceof Error ? err.message : String(err)));
const attempt = (form, read) => {
  try {
    out.push({ form, threw: false, value: String(read()) });
  } catch (error) {
    out.push({ form, threw: true, message: error.message, isTypeError: error instanceof TypeError });
  }
};
for (const name of ${JSON.stringify(BROWSER_GLOBALS)}) attempt(\`globalThis['\${name}']\`, () => globalThis[name]);
for (const name of ${JSON.stringify(NAVIGATOR_MEMBERS)}) attempt(\`navigator['\${name}']\`, () => navigator[name]);
attempt('typeof window', () => typeof window);
attempt('typeof document', () => typeof document);
attempt('destructuring', () => { const { localStorage } = globalThis; return localStorage; });
attempt('navigator destructuring', () => { const { onLine } = navigator; return onLine; });
attempt('bare sessionStorage', () => sessionStorage);
attempt('method call', () => document.querySelector('x'));
attempt('optional chaining', () => window?.location);
attempt('globalThis.matchMedia', () => globalThis.matchMedia('x'));
attempt('in operator (no read)', () => 'window' in globalThis);
await import(${JSON.stringify(setupUrl)} + '?again'); // a second setup run (files share a worker): redefining must work
attempt('re-install over installed getters', () => typeof window);
attempt('re-install over navigator getters', () => navigator.onLine);
await import('./lib-user.mjs').then((m) => out.push(...m.out));
await new Promise((resolve) => setImmediate(resolve));
console.log(JSON.stringify({ out, rejections }));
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
  attempt('lib: navigator members', () => ${JSON.stringify(NAVIGATOR_MEMBERS)}.every((name) => typeof navigator[name] === 'undefined'));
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
    const reportPath = path.join(dir, 'report.json');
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
      [
        vitestEntry,
        'run',
        '--config',
        configPath,
        '--no-cache',
        '--project',
        'node',
        '--reporter=default',
        '--reporter=json',
        `--outputFile.json=${reportPath}`,
        ...extraArgs,
      ],
      { cwd: dir, env, encoding: 'utf8' },
    );
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    return {
      status: child.status,
      report,
      stderr: child.stderr,
      output: `${child.stdout}\n${child.stderr}`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('generated lists cover every jsdom global and navigator member outside committed Node exclusions', () => {
  const excludedGlobals = new Set(EXCLUDED_NODE_GLOBALS);
  const excludedNav = new Set(EXCLUDED_NODE_NAVIGATOR_MEMBERS);
  const committedGlobals = new Set(BROWSER_GLOBALS);
  const committedNav = new Set(NAVIGATOR_MEMBERS);
  const missingGlobals = new Set();
  const missingNav = new Set();

  for (const name of BASE_BROWSER_GLOBALS) {
    if (!committedGlobals.has(name)) missingGlobals.add(name);
  }
  for (const req of [kernelRequire, screensRequire]) {
    const inv = jsdomInventory(req);
    for (const name of inv.globals) {
      if (!isExcludedJsdomProp(name, excludedGlobals) && !committedGlobals.has(name)) missingGlobals.add(name);
    }
    for (const name of inv.navigator) {
      if (!isExcludedJsdomProp(name, excludedNav) && !committedNav.has(name)) missingNav.add(name);
    }
  }

  assert.deepEqual(
    [...missingGlobals].sort(),
    [],
    `BROWSER_GLOBALS is missing ${missingGlobals.size} name(s); regenerate tooling/test-support/browser-globals.mjs`,
  );
  assert.deepEqual(
    [...missingNav].sort(),
    [],
    `NAVIGATOR_MEMBERS is missing ${missingNav.size} name(s); regenerate tooling/test-support/browser-globals.mjs`,
  );
});

test('every access form of every browser global and navigator member throws and rejects from workspace source', () => {
  const { out, rejections } = JSON.parse(run('forms', { 'forms.mjs': FIXTURE, 'lib-user.mjs': `import { out } from './node_modules/trap-fixture-lib/index.mjs'; export { out };`, 'node_modules/trap-fixture-lib/index.mjs': LIB }, 'forms.mjs'));
  const thrownMessages = [];
  const threw = (form) => {
    const hit = out.find((item) => item.form === form);
    assert.ok(hit, `no result for ${form}`);
    assert.equal(hit.threw, true, `${form} did not throw (value: ${hit.value})`);
    assert.match(hit.message, /read in the Vitest `node` project by .*forms\.mjs:\d+:\d+/);
    assert.match(hit.message, /rename.*to `\.test\.ts`/);
    assert.equal(hit.isTypeError, false, `${form}: an ordinary Error, not a "not defined" TypeError`);
    thrownMessages.push(hit.message);
  };
  for (const name of BROWSER_GLOBALS) {
    threw(`globalThis['${name}']`);
    assert.match(out.find((item) => item.form === `globalThis['${name}']`).message, new RegExp(`"${name}" was read`));
  }
  for (const name of NAVIGATOR_MEMBERS) {
    threw(`navigator['${name}']`);
    assert.match(out.find((item) => item.form === `navigator['${name}']`).message, new RegExp(`"navigator\\.${name}" was read`));
  }
  for (const form of ['typeof window', 'typeof document', 'destructuring', 'navigator destructuring', 'bare sessionStorage', 'method call', 'optional chaining', 'globalThis.matchMedia', 're-install over installed getters', 're-install over navigator getters']) threw(form);
  assert.equal(out.find((item) => item.form === 'in operator (no read)').threw, false, '`in` does not read the getter');
  assert.deepEqual(rejections, thrownMessages, 'every trapped read must emit the exact same error as an unhandled rejection');
});

test('a read from a library frame does not throw or reject', () => {
  const { out } = JSON.parse(run('library', { 'forms.mjs': FIXTURE, 'lib-user.mjs': `import { out } from './node_modules/trap-fixture-lib/index.mjs'; export { out };`, 'node_modules/trap-fixture-lib/index.mjs': LIB }, 'forms.mjs'));
  const lib = out.filter((item) => item.form.startsWith('lib: '));
  assert.equal(lib.length, 4);
  for (const item of lib) {
    assert.equal(item.threw, false, `${item.form}: ${item.message}`);
    // The two probe-all checks return true; the other two read one global.
    const expectsTrue = item.form === 'lib: every global' || item.form === 'lib: navigator members';
    assert.equal(item.value, expectsTrue ? 'true' : 'undefined');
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
  assert.match(result.output, /"window" was read/);
  assert.match(result.output, /bad\.node\.test\.ts/);
  const good = result.report.testResults.find((entry) => entry.name.endsWith('good.node.test.ts'));
  assert.ok(good, `missing good.node.test.ts in JSON report\n${result.output}`);
  assert.equal(good.status, 'passed', `expected good.node.test.ts to pass\n${JSON.stringify(good)}`);
  assert.ok(good.assertionResults.every((assertion) => assertion.status === 'passed'));
});

test('vitest: a caught module-load read in a skipIf-skipped file fails without affecting its clean sibling', () => {
  const result = runVitest(
    {
      'a-skip.node.test.ts': `
import { expect, it } from 'vitest';
import { readLocalStorage } from ${JSON.stringify(storageUtilPath)};

const setting = readLocalStorage('k', (raw) => raw ?? 'decoded', undefined);

it.skipIf(setting === undefined)('skipped when storage fallback is returned', () => {
  expect(setting).toBeDefined();
});
`,
      'b-clean.node.test.ts': `
import { expect, it } from 'vitest';
it('is clean', () => {
  expect(1 + 1).toBe(2);
});
`,
    },
    { nodeIsolate: false },
  );
  assert.notEqual(result.status, 0, `expected skipIf-skipped module-load read to fail\n${result.output}`);
  assert.match(result.stderr, /"localStorage" was read/);
  assert.match(result.stderr, /a-skip\.node\.test\.ts/);
  const skipped = result.report.testResults.find((entry) => entry.name.endsWith('a-skip.node.test.ts'));
  assert.ok(skipped, `missing a-skip.node.test.ts in JSON report\n${result.output}`);
  assert.equal(skipped.assertionResults[0]?.status, 'skipped');
  const clean = result.report.testResults.find((entry) => entry.name.endsWith('b-clean.node.test.ts'));
  assert.ok(clean, `missing b-clean.node.test.ts in JSON report\n${result.output}`);
  assert.equal(clean.status, 'passed', `expected b-clean.node.test.ts to pass\n${JSON.stringify(clean)}`);
  assert.ok(clean.assertionResults.every((assertion) => assertion.status === 'passed'));
});

test('vitest: a caught read under vi.useFakeTimers() still fails the run', () => {
  const result = runVitest({
    'fake-timers.node.test.ts': `
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => vi.useRealTimers());
it('reads window while fake timers are active', () => {
  vi.useFakeTimers();
  try { void window; } catch {}
  expect(true).toBe(true);
});
`,
  });
  assert.notEqual(result.status, 0, `expected read under fake timers to fail\n${result.output}`);
  assert.match(result.stderr, /"window" was read/);
});

test('vitest: a navigator.onLine availability check fails the run', () => {
  const result = runVitest({
    'navigator-online.node.test.ts': `
import { expect, it } from 'vitest';
it('skips branch when navigator.onLine is undefined', () => {
  if (navigator.onLine) {
    expect(navigator.onLine).toBe(true);
  }
  expect(true).toBe(true);
});
`,
  });
  assert.notEqual(result.status, 0, `expected navigator.onLine read to fail\n${result.output}`);
  assert.match(result.output, /"navigator\.onLine" was read/);
});

test('vitest: a caught read with a test unhandledRejection listener fails only the offending test in a shared worker', () => {
  const result = runVitest(
    {
      'a-listener.node.test.ts': `
import { expect, it } from 'vitest';
import { readLocalStorage } from ${JSON.stringify(storageUtilPath)};

it('swallows localStorage error while watching for another rejection', async () => {
  const watched: unknown[] = [];
  const onRejection = (reason: unknown) => {
    if (reason instanceof Error && reason.message === 'refresh failed') watched.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    const value = readLocalStorage('k', (raw) => raw ?? 'decoded', 'fallback');
    expect(value).toBe('fallback');
    await new Promise((resolve) => setImmediate(resolve));
    expect(watched).toEqual([]);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

it('stays clean after the prior test error is cleared', () => {
  expect(1 + 1).toBe(2);
});
`,
      'b-clean.node.test.ts': `
import { expect, it } from 'vitest';
it('is clean', () => {
  expect(1 + 1).toBe(2);
});
`,
    },
    { nodeIsolate: false },
  );
  assert.notEqual(result.status, 0, `expected caught read with listener to fail\n${result.output}`);
  assert.match(result.output, /"localStorage" was read/);
  assert.match(result.output, /a-listener\.node\.test\.ts/);
  const offender = result.report.testResults.find((entry) => entry.name.endsWith('a-listener.node.test.ts'));
  assert.ok(offender, `missing a-listener.node.test.ts in JSON report\n${result.output}`);
  assert.equal(offender.assertionResults[0]?.status, 'failed');
  assert.equal(offender.assertionResults[1]?.status, 'passed');
  const clean = result.report.testResults.find((entry) => entry.name.endsWith('b-clean.node.test.ts'));
  assert.ok(clean, `missing b-clean.node.test.ts in JSON report\n${result.output}`);
  assert.equal(clean.status, 'passed', `expected b-clean.node.test.ts to pass\n${JSON.stringify(clean)}`);
  assert.ok(clean.assertionResults.every((assertion) => assertion.status === 'passed'));
});

test('vitest: splitNodeAndJsdomProjects base exclude matches pinned Vitest configDefaults.exclude', async () => {
  const { configDefaults } = await import(pathToFileURL(kernelRequire.resolve('vitest/config')).href);
  const expected = [...configDefaults.exclude];
  const [nodeProj, jsdomProj] = splitNodeAndJsdomProjects({});
  assert.deepEqual(
    jsdomProj.test.exclude.slice(0, -1),
    expected,
    'jsdom project base exclude must match installed vitest/config configDefaults.exclude',
  );
  assert.deepEqual(
    nodeProj.test.exclude.slice(0, expected.length),
    expected,
    'node project base exclude must start with installed vitest/config configDefaults.exclude',
  );
});

test('vitest: splitNodeAndJsdomProjects assigns every matched file to exactly one project across include glob shapes', () => {
  const fixtureFiles = [
    'test/contract.test.ts',
    'test/view.test.tsx',
    'test/replay-load.node.test.ts',
    'test/view.node.test.tsx',
    'test/plain.spec.ts',
    'test/plain.node.spec.ts',
    'test/node.test.ts',
    'test/a.node1.test.ts',
    'test/a.node.other.test.ts',
    'test/a.node.test.b.test.ts',
    'test/a.test.b.node.test.ts',
    'test/sub.js/nested.node.test.ts',
    'test/outside.test.mjs',
    'src/__tests__/vite.config.test.ts',
    'src/__tests__/vitest.config.node.test.ts',
  ];
  const includeShapes = [
    ['test/**/*.test.{ts,tsx}'],
    ['test/**/{*.test.tsx,*.test.ts}'],
    ['test/**/*.{test,spec}.{ts,tsx}'],
    ['test/**/{*.test.tsx,contract.test.ts}'],
    ['test/**/{*.test.tsx,*.node.test.ts}'],
    undefined,
  ];
  const dir = mkdtempSync(path.join(testDir, '.trap-vitest-'));
  try {
    for (const file of fixtureFiles) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), `import { expect, it } from 'vitest';\nit('ok', () => expect(1).toBe(1));\n`);
    }
    const env = { ...process.env, NODE_PATH: kernelNodeModules };
    for (const include of includeShapes) {
      const label = include ? JSON.stringify(include) : 'default include';
      const baseConfigPath = path.join(dir, 'vitest.base.config.mjs');
      writeFileSync(
        baseConfigPath,
        `export default { test: { ${include ? `include: ${JSON.stringify(include)},` : ''} } };\n`,
      );
      const baseList = spawnSync(
        process.execPath,
        [vitestEntry, 'list', '--config', baseConfigPath, '--no-cache', '--filesOnly'],
        { cwd: dir, env, encoding: 'utf8' },
      );
      assert.equal(baseList.status, 0, `ground-truth list failed for ${label}\n${baseList.stderr}`);
      const expectedFiles = baseList.stdout.trim().split('\n').filter(Boolean).sort();
      assert.ok(expectedFiles.length > 0, `expected matched files for ${label}`);

      const configPath = path.join(dir, 'vitest.config.mjs');
      writeFileSync(
        configPath,
        `
import { splitNodeAndJsdomProjects } from ${JSON.stringify(splitterUrl)};
export default {
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeIsolate: false,
      ${include ? `include: ${JSON.stringify(include)},` : ''}
    }),
  },
};
`,
      );
      const child = spawnSync(
        process.execPath,
        [vitestEntry, 'list', '--config', configPath, '--no-cache', '--filesOnly'],
        { cwd: dir, env, encoding: 'utf8' },
      );
      const output = `${child.stdout}\n${child.stderr}`;
      assert.equal(child.status, 0, `split list failed for ${label}\n${output}`);

      const seen = new Map();
      for (const line of child.stdout.trim().split('\n').filter(Boolean)) {
        const match = line.match(/^\[([^\]]+)\]\s+(.+)$/);
        assert.ok(match, `unexpected vitest list line for ${label}: ${line}`);
        const [, project, file] = match;
        const list = seen.get(file) ?? [];
        list.push(project);
        seen.set(file, list);
      }

      const expectedSet = new Set(expectedFiles);
      const extras = [...seen.keys()].filter((file) => !expectedSet.has(file));
      const dropped = expectedFiles.filter((file) => !seen.has(file));
      const duplicates = [...seen.entries()].filter(([, projects]) => projects.length !== 1);
      assert.deepEqual(extras, [], `unexpected files collected for ${label}`);
      assert.deepEqual(dropped, [], `dropped files for ${label}`);
      assert.deepEqual(duplicates, [], `duplicate project assignments for ${label}`);

      for (const file of expectedFiles) {
        const expectedProject = /\.node\.(test|spec)\.(c|m)?[jt]sx?$/.test(file) ? 'node' : 'jsdom';
        assert.deepEqual(seen.get(file), [expectedProject], `wrong project for ${file} under ${label}`);
      }
      if (!include) {
        assert.deepEqual(seen.get('src/__tests__/vite.config.test.ts'), ['jsdom']);
        assert.deepEqual(seen.get('src/__tests__/vitest.config.node.test.ts'), ['node']);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
