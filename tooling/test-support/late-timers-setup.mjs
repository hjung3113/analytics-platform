// First setup file of every package with jsdom tests (#4716).
//
// Radix FocusScope sends its unmount event from a 0 ms timer. The last cleanup of a file unmounts what is still open, and
// Vitest then closes the file's jsdom. A timer that comes after that builds Node's `CustomEvent`, jsdom refuses it, and the
// run fails although every test passed. So a file ends only after the 0 ms timers that its `afterEach` and `afterAll` hooks left.
//
// Node keeps the timers of one duration in a list and runs them in the order they were set (how it is built, not a promise
// of its documentation), so one more 0 ms timer comes after all of them.
//
// Not covered: another `sequence.hooks` than Vitest's default `stack`, and cleanup that a file-level `beforeAll` returns or a
// file-scoped fixture does, because both come after this hook. No jsdom test here does either.
//
// Test: node --test tooling/test-support/late-timers-setup.test.mjs

import { afterAll } from 'vitest';

// Taken before the file runs: a file may end with fake timers on.
const { setTimeout } = globalThis;

// Registered before any hook of the package or the file: in `stack` order it runs after their `afterEach` and `afterAll`.
if (typeof window !== 'undefined') afterAll(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
