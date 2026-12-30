// Setup file of the packages with jsdom tests, before any setup file of the package itself.
//
// #4716: Radix FocusScope sends its unmount event from a 0 ms timer. The last cleanup of a file unmounts what is still open, and
// Vitest then closes the file's jsdom. A timer that comes after that builds Node's `CustomEvent`, jsdom refuses it, and the
// run fails although every test passed. So the file waits, after its `afterEach` and `afterAll` hooks, for the 0 ms timers they
// left on the real clock.
//
// Node keeps the timers of one duration in a list and runs them in the order they were set (how it is built, not a promise
// of its documentation), so one more 0 ms timer comes after all of them.
//
// Not covered: a 0 ms timer set on a fake clock; another `sequence.hooks` than Vitest's default `stack`; and cleanup that a
// file-level `beforeAll` returns or a file-scoped fixture does, which comes after this hook. No jsdom test here has either of
// the last two.
//
// Test: node --test tooling/test-support/late-timers-setup.test.mjs

import { resolve } from 'node:path';
import { afterAll } from 'vitest';

// Taken before the file runs: a file may end with fake timers on.
const { setTimeout } = globalThis;

if (typeof window !== 'undefined') {
  // #5083: With no app CSS in jsdom, dom-accessibility-api used to separate spans and breaks whose display was empty.
  // jsdom 31 supplies "inline", which joins their text. Prepend one UA rule before jsdom builds its rule index, so
  // authored display and native hidden rules still win and neither the DOM nor getComputedStyle needs a shim.
  // Resolve through Vitest's jsdom peer and use the host module cache, including from VM contexts.
  // The rule stays installed for the lifetime of the worker process.
  const { createRequire } = process.getBuiltinModule('node:module');
  const requireFromPackage = createRequire(resolve('package.json'));
  const requireFromVitest = createRequire(requireFromPackage.resolve('vitest/package.json'));
  const userAgent = requireFromVitest('jsdom/lib/generated/default-stylesheet.js');
  const installed = Symbol.for('ap.test.jsdom.nameSpacing');
  if (!userAgent[installed]) {
    const { parseStyleSheetSyntax, resolveDeclaration } = requireFromVitest('jsdom/lib/jsdom/living/css/parse/parser.js');
    const [{ prelude: selectors, block }] = parseStyleSheetSyntax('span, br { display: inline-block; }');
    const display = resolveDeclaration(block[0][0]);
    userAgent.rules.unshift({ selectors, declarations: new Map([['display', display]]), conditions: [] });
    userAgent[installed] = true;
  }

  // Registered before the package and file hooks: in `stack` order it runs after their `afterEach` and `afterAll`.
  afterAll(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
}
