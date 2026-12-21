// Runtime trap for the Vitest `node` project (#4451). Loaded by `splitNodeAndJsdomProjects` as the first setup
// file of that project, so it runs before every `*.node.test.ts(x)` file, also when files share a worker.
//
// A node-project test that reads a browser global (`typeof window`, `typeof DOMParser`, a destructured `document`,
// `globalThis['localStorage']`) or a browser-only member on Node's `navigator` (`navigator.onLine`) takes its
// no-browser branch and passes with the assertions behind that check skipped.
// Every trapped read from workspace source throws, records the first error for a Vitest `afterEach` hook, and raises the
// same error as an unhandled rejection (which fake timers cannot delay). The `afterEach` hook fails the offending test
// even when the caller catches the throw and registers its own `unhandledRejection` listener (which makes Vitest drop
// unhandled rejections); the rejection still covers module-load reads and files where every case skips. A read from a
// library (`node_modules`, outside the repository) gets `undefined`.
// If a DOM (`window` or `document`) is already present when setup starts (e.g. `@vitest-environment jsdom` or
// `@jest-environment jsdom` on a `*.node.test.*` file), setup fails immediately without parsing file text.
//
// Test: node --test tooling/test-support/node-project-setup.test.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BASE_BROWSER_GLOBALS, BROWSER_GLOBALS, NAVIGATOR_MEMBERS } from './browser-globals.mjs';

export { BASE_BROWSER_GLOBALS, BROWSER_GLOBALS, NAVIGATOR_MEMBERS };

const SETUP_FILE = fileURLToPath(import.meta.url);
const TRAP_MARKER = Symbol.for('ap.node-project-setup.trap');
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

/**
 * Install throwing getters for browser globals and missing `navigator` members, failing immediately if a DOM exists.
 *
 * @param {object} options
 * @param {string} options.repoRoot Repository root: a frame whose file is inside it and outside `node_modules` is workspace source.
 * @param {string} [options.setupFile=SETUP_FILE] File of this module; its own frames are skipped.
 * @param {(error: Error) => void} [options.onTrapError] Optional callback invoked with the error each time a trapped read throws.
 */
export function installBrowserGlobalTrap({ repoRoot, setupFile = SETUP_FILE, onTrapError }) {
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

  const defineTrap = (target, name, label = name) => {
    const getter = function () {
      const site = readerSite();
      if (site && isWorkspaceFile(site.getFileName())) {
        const error = new Error(message(label, site));
        onTrapError?.(error);
        Promise.reject(error);
        throw error;
      }
      return undefined;
    };
    getter[TRAP_MARKER] = true;
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: false,
      get: getter,
    });
  };

  for (const name of BROWSER_GLOBALS) defineTrap(globalThis, name);
  if (globalThis.navigator) {
    for (const name of NAVIGATOR_MEMBERS) defineTrap(globalThis.navigator, name, `navigator.${name}`);
  }
}

let firstTrapError;
installBrowserGlobalTrap({
  repoRoot: path.resolve(path.dirname(SETUP_FILE), '..', '..'),
  onTrapError: (error) => {
    firstTrapError ??= error;
  },
});

if (globalThis.__vitest_worker__) {
  const { afterEach } = await import('vitest');
  afterEach(() => {
    if (firstTrapError === undefined) return;
    const error = firstTrapError;
    firstTrapError = undefined;
    throw error;
  });
}
