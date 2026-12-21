// Runtime trap for the Vitest `node` project (#4451). Loaded by `splitNodeAndJsdomProjects` as the first setup
// file of that project, so it runs before every `*.node.test.ts(x)` file, also when files share a worker.
//
// A node-project test that reads a browser global (`typeof window`, a destructured `document`, `globalThis['localStorage']`)
// takes its no-browser branch and passes with the assertions behind that check skipped. Here the read throws instead,
// as soon as it happens and from wherever it comes (the test or the workspace source under test), which a scan of the
// test file cannot do. A read from a library (`node_modules`, anything outside the repository) still gets what Node
// gives: `undefined`, so a dependency's own feature check keeps working.
//
// Test: node --test tooling/test-support/node-project-setup.test.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETUP_FILE = fileURLToPath(import.meta.url);

export const BROWSER_GLOBALS = [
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
 * Install one throwing getter per browser global on `globalThis`.
 *
 * @param {object} options
 * @param {string} options.repoRoot Repository root: a frame whose file is inside it and outside `node_modules` is workspace source.
 * @param {string} [options.setupFile=SETUP_FILE] File of this module; its own frames are skipped.
 */
export function installBrowserGlobalTrap({ repoRoot, setupFile = SETUP_FILE }) {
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
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: false,
      get() {
        const site = readerSite();
        const file = site?.getFileName();
        if (site && isWorkspaceFile(file)) throw new Error(message(name, site));
        return undefined;
      },
    });
  }
}

installBrowserGlobalTrap({ repoRoot: path.resolve(path.dirname(SETUP_FILE), '..', '..') });
