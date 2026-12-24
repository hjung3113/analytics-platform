// First setup file of every package with jsdom tests (#4716).
//
// Radix FocusScope sends its unmount event from a 0 ms timer. The last cleanup of a file unmounts what is still open, and
// Vitest then closes the file's jsdom. A timer that comes after that builds Node's `CustomEvent`, jsdom refuses it, and the
// run fails although every test passed. So a file ends only after the 0 ms timers its cleanup left.
//
// Node runs timers of one duration in the order they were set, so one more 0 ms timer comes after all of them.
//
// Test: node --test tooling/test-support/late-timers-setup.test.mjs

import { afterAll } from 'vitest';

// Taken before the file runs: a file may end with fake timers on.
const { setTimeout } = globalThis;

// Registered before any hook of the package or the file, so it runs after all of them have cleaned up.
if (typeof window !== 'undefined') afterAll(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
