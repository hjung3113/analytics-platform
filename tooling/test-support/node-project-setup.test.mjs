// Self-test of the node-project runtime trap (#4451): a fixture runs under the real setup file in a child Node
// process, the way a `*.node.test.ts(x)` file runs under Vitest's first setup file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BROWSER_GLOBALS } from './node-project-setup.mjs';

// The trap calls a frame inside the repository and outside `node_modules` workspace source, so the fixtures live in the
// repository: a temporary folder next to the setup file, removed after the run.
const setupFile = fileURLToPath(new URL('./node-project-setup.mjs', import.meta.url));
const setupUrl = pathToFileURL(setupFile).href;
const testDir = path.dirname(setupFile);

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
