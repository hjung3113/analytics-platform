// Runtime trap for the Vitest `node` project (#4451). Loaded by `splitNodeAndJsdomProjects` as the first setup
// file of that project, so it runs before every `*.node.test.ts(x)` file, also when files share a worker.
//
// A node-project test that reads a browser global (`typeof window`, `typeof DOMParser`, a destructured `document`,
// `globalThis['localStorage']`) takes its no-browser branch and passes with the assertions behind that check skipped.
// Here the read throws and is recorded for the current test file, so even a caller that catches the error
// (e.g. `readLocalStorage`) still fails at the test or file boundary (`beforeAll`/`afterEach`/`afterAll`).
// A read from a library (`node_modules`, anything outside the repository) still gets `undefined`.
// If a DOM (`window` or `document`) is already present when setup starts (e.g. `@vitest-environment jsdom` or
// `@jest-environment jsdom` on a `*.node.test.*` file), setup fails immediately without parsing file text.
//
// Test: node --test tooling/test-support/node-project-setup.test.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BASE_BROWSER_GLOBALS, BROWSER_GLOBALS } from './browser-globals.mjs';

export { BASE_BROWSER_GLOBALS, BROWSER_GLOBALS };

const SETUP_FILE = fileURLToPath(import.meta.url);
const TRAP_MARKER = Symbol.for('ap.node-project-setup.trap');
const VIOLATIONS_KEY = Symbol.for('ap.node-project-setup.violations');
const DOM_SENTINELS = ['window', 'document'];

// Stack frames name a file as a path or a `file:` URL (Node ESM, the Vitest module runner).
const framePath = (file) => (typeof file === 'string' && file.startsWith('file:') ? fileURLToPath(file) : file);

const realpath = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
};

const currentFileKey = () => globalThis.__vitest_worker__?.filepath ?? '__default__';

function getViolationsMap() {
  if (!(globalThis[VIOLATIONS_KEY] instanceof Map)) {
    globalThis[VIOLATIONS_KEY] = new Map();
  }
  return globalThis[VIOLATIONS_KEY];
}

function recordViolation(message) {
  const map = getViolationsMap();
  const key = currentFileKey();
  const list = map.get(key);
  if (list) list.push(message);
  else map.set(key, [message]);
}

function drainViolations(key) {
  const map = getViolationsMap();
  const list = map.get(key);
  if (!list || list.length === 0) return [];
  map.delete(key);
  return list;
}

const formatViolations = (list) =>
  list.length === 1
    ? list[0]
    : `${list.length} browser-global reads were recorded in the Vitest \`node\` project (some may have been caught):\n- ${list.join('\n- ')}`;

async function registerVitestHooks(fileKey) {
  const { beforeAll, afterEach, afterAll } = await import('vitest');
  const failRemaining = (key, alreadyReportedErrors = []) => {
    const recorded = drainViolations(key);
    if (recorded.length === 0) return;
    const reported = new Set(
      alreadyReportedErrors.map((err) => (err && typeof err.message === 'string' ? err.message : '')),
    );
    const unreported = recorded.filter((msg) => !reported.has(msg));
    if (unreported.length === 0) return;
    throw new Error(formatViolations(unreported));
  };
  beforeAll(() => failRemaining(fileKey));
  afterEach(({ task }) => failRemaining(task?.file?.filepath ?? fileKey, task?.result?.errors));
  afterAll(() => failRemaining(fileKey));
}

/**
 * Install one throwing getter per browser global on `globalThis`, failing immediately if a DOM is already present.
 *
 * @param {object} options
 * @param {string} options.repoRoot Repository root: a frame whose file is inside it and outside `node_modules` is workspace source.
 * @param {string} [options.setupFile=SETUP_FILE] File of this module; its own frames are skipped.
 */
export function installBrowserGlobalTrap({ repoRoot, setupFile = SETUP_FILE }) {
  for (const name of DOM_SENTINELS) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    if (descriptor && !descriptor.get?.[TRAP_MARKER]) {
      throw new Error(
        `DOM is already present in the Vitest \`node\` project ("${name}" was defined before the node-project guard ran). ` +
        'Remove any `@vitest-environment jsdom` / `@jest-environment jsdom` directive or rename the file back to `.test.ts` (jsdom).',
      );
    }
  }

  const roots = new Set([path.resolve(repoRoot), realpath(path.resolve(repoRoot))]);
  const isWorkspaceFile = (file) => {
    if (typeof file !== 'string') return false;
    const real = framePath(file);
    return !real.split(path.sep).includes('node_modules') && [...roots].some((root) => real === root || real.startsWith(`${root}${path.sep}`));
  };

  const message = (name, site) => {
    const at = site ? ` by ${path.relative(repoRoot, framePath(site.getFileName()))}:${site.getLineNumber()}:${site.getColumnNumber()}` : '';
    return [
      `"${name}" was read in the Vitest \`node\` project${at}.`,
      'There is no browser here, so this read takes its no-browser branch and the assertions behind it are skipped.',
      'A test that needs the browser is renamed to `.test.ts` (jsdom); a test that does not must not check for it.',
    ].join(' ');
  };

  /** The first stack frame outside this file: the code that read the global. */
  function readerSite() {
    const previous = Error.prepareStackTrace;
    const error = new Error();
    try {
      Error.prepareStackTrace = (_, sites) => sites;
      const sites = error.stack;
      return Array.isArray(sites)
        ? sites.find((site) => site.getFileName() !== null && framePath(site.getFileName()) !== framePath(setupFile))
        : undefined;
    } finally {
      Error.prepareStackTrace = previous;
    }
  }

  for (const name of BROWSER_GLOBALS) {
    const getter = function () {
      const site = readerSite();
      const file = site?.getFileName();
      if (site && isWorkspaceFile(file)) {
        const msg = message(name, site);
        recordViolation(msg);
        throw new Error(msg);
      }
      return undefined;
    };
    getter[TRAP_MARKER] = true;
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: false,
      get: getter,
    });
  }
}

installBrowserGlobalTrap({ repoRoot: path.resolve(path.dirname(SETUP_FILE), '..', '..') });
if (globalThis.__vitest_worker__) {
  await registerVitestHooks(currentFileKey());
}
