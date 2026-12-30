// Self-test of `late-timers-setup.mjs` (#4716):
// 1. Real Vitest runs, default hook order: a 0 ms timer that the `afterAll` of a jsdom file sets on the real clock has run when
//    the setup file is done, also when the hook then turns fake timers on.
// 2. Of the packages whose `test` script starts with `vitest run`: those whose `vitest.config.ts` (without one,
//    `vite.config.ts`) says `environment: 'jsdom'`, or that have a `.test.ts(x)` or `.spec.ts(x)` with
//    `@vitest-environment jsdom`, list the setup file first or use `splitNodeAndJsdomProjects`, which adds it. All of it is
//    read as text.
// 3. The setup restores name spacing for unstyled spans and breaks, while authored display and the rendered DOM stay intact,
//    with either a direct jsdom dependency or only the jsdom peer of Vitest.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SETUP = fileURLToPath(new URL('./late-timers-setup.mjs', import.meta.url));
const testDir = path.dirname(SETUP);
const repoRoot = path.resolve(testDir, '../..');
const kernel = path.join(repoRoot, 'packages/sdk/kernel');
const requireFromKernel = createRequire(path.join(kernel, 'package.json'));
const vitestEntry = path.join(path.dirname(requireFromKernel.resolve('vitest/package.json')), 'vitest.mjs');
const testingLibrary = requireFromKernel.resolve('@testing-library/dom');

/** What the last hook of all sees: `ran` or `waiting`. */
function timerAtTheEnd(setupFiles, lastHook, { testBody = '', pool = 'forks', directJsdom = true } = {}) {
  const dir = mkdtempSync(path.join(testDir, '.late-timers-'));
  try {
    mkdirSync(path.join(dir, 'node_modules'));
    for (const name of directJsdom ? ['vitest', 'jsdom'] : ['vitest']) symlinkSync(path.join(kernel, 'node_modules', name), path.join(dir, 'node_modules', name), 'dir');
    writeFileSync(path.join(dir, 'vitest.config.mjs'), `export default { test: { environment: 'jsdom', pool: ${JSON.stringify(pool)}, setupFiles: ${JSON.stringify(['./end.mjs', ...setupFiles])} } };\n`);
    // Registered first, so it runs last.
    writeFileSync(path.join(dir, 'end.mjs'), `import { writeFileSync } from 'node:fs';\nimport { afterAll } from 'vitest';\nafterAll(() => writeFileSync(${JSON.stringify(path.join(dir, 'end.txt'))}, globalThis.timerRan ? 'ran' : 'waiting'));\n`);
    writeFileSync(path.join(dir, 'a.test.mjs'), `import { afterAll, expect, it, vi } from 'vitest';
import { getByRole } from ${JSON.stringify(testingLibrary)};
it('passes', () => { ${testBody} });
afterAll(() => { setTimeout(() => { globalThis.timerRan = true; }, 0); ${lastHook} });
`);
    const run = spawnSync(process.execPath, [vitestEntry, 'run', '--root', dir], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    return readFileSync(path.join(dir, 'end.txt'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a jsdom file ends after the 0 ms timers its afterAll set', () => {
  assert.equal(timerAtTheEnd([], ''), 'waiting', 'the fixture does not show the fault');
  assert.equal(timerAtTheEnd([SETUP], ''), 'ran');
  assert.equal(timerAtTheEnd([SETUP], 'vi.useFakeTimers();'), 'ran');
});

for (const pool of ['forks', 'vmForks']) {
  test(`the ${pool} display fallback yields to authored CSS without changing the DOM`, () => {
    const testBody = `
    expect(document.documentElement.outerHTML).toBe('<html><head></head><body></body></html>');
    expect(document.styleSheets.length).toBe(0);
    expect(document.adoptedStyleSheets.length).toBe(0);
    document.body.innerHTML = '<button>Copy<span>value</span><br>now<span hidden>Hidden</span></button>';
    const button = document.body.firstElementChild;
    const [label, , hidden] = button.children;
    const unrelated = document.createElement('style');
    unrelated.textContent = '[data-toast] { position: fixed; }';
    document.head.append(unrelated);
    expect(getByRole(document.body, 'button', { name: 'Copy value now' })).toBe(button);
    expect(getComputedStyle(hidden).display).toBe('none');
    label.style.display = 'flex';
    expect(getComputedStyle(label).display).toBe('flex');
    label.style.removeProperty('display');
    const authored = document.createElement('style');
    authored.textContent = '@layer components { :where(span) { display: inline } }';
    document.head.append(authored);
    expect(getComputedStyle(label).display).toBe('inline');
    authored.remove();
    expect(getByRole(document.body, 'button', { name: 'Copy value now' })).toBe(button);
    `;
    timerAtTheEnd([SETUP], '', { pool, testBody });
    timerAtTheEnd([SETUP], '', { pool, testBody, directJsdom: false });
  });
}

test('packages with a jsdom config or test in the forms above list the setup file first or use the splitter', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  const read = (file) => readFileSync(path.join(repoRoot, file), 'utf8');
  const packages = files.filter((file) => file.endsWith('/package.json') && existsSync(path.join(repoRoot, file)) && /"test": "vitest run/.test(read(file))).map((file) => path.posix.dirname(file));
  const missing = packages.filter((dir) => {
    const name = ['vitest.config.ts', 'vite.config.ts'].find((config) => existsSync(path.join(repoRoot, dir, config)));
    const config = name ? read(`${dir}/${name}`) : '';
    if (config.includes('splitNodeAndJsdomProjects(')) return false; // adds it itself
    const jsdom = /environment: 'jsdom'/.test(config)
      || files.some((file) => file.startsWith(`${dir}/`) && /\.(test|spec)\.tsx?$/.test(file) && existsSync(path.join(repoRoot, file)) && /@vitest-environment jsdom/.test(read(file)));
    const first = /setupFiles: \[\s*'([^']+)'/.exec(config)?.[1];
    return jsdom && !(first && path.join(repoRoot, dir, first) === SETUP);
  });
  assert.ok(packages.length > 30, `only ${packages.length} packages found`);
  assert.deepEqual(missing, [], 'Put tooling/test-support/late-timers-setup.mjs first in `setupFiles` of these packages');
});
