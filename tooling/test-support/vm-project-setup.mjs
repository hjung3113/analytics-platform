// First setup file of the `jsdom` project of a package that sets `jsdomVm` in `splitNodeAndJsdomProjects` (#4451).
//
// That project runs in `vmForks`: every file gets a new VM context and a new jsdom, but files share one Node process.
// 1. A VM context starts without some Node globals a process of its own has. The ones the product reads are restored
//    here, because code that checks for them (`crypto.subtle`, `performance.mark`) would silently take its fallback.
//    `UNRESTORED_NODE_GLOBALS` names every other one; the self-test fails on a missing global that is in neither.
// 2. `structuredClone` is Node's, so its clones would have the prototypes of another realm, and a plain-object check
//    (`Object.getPrototypeOf(value) === Object.prototype`) would refuse them. Clones get this realm's prototypes.
// 3. The process itself is shared, so a file that leaves it changed could change the result of a later file.
//    `vm-process-guard.mjs` compares and restores it where a file begins and where it ends, and says what it covers.
//
// Test: node --test tooling/test-support/vm-project-setup.test.mjs

import { webcrypto } from 'node:crypto';
import path from 'node:path';
import { performance as nodePerformance } from 'node:perf_hooks';

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, enumerable: true, value: webcrypto });
}

// jsdom's `performance` has only the clock, which starts with the file. The other methods (`mark`, `measure`,
// `getEntries*`, `clear*`) are Node's, whose clock starts with the process. So `mark` and `measure` get their times from
// the window's clock, also when a test replaces `performance.now`. Node's whole object would not do: jsdom passes
// `requestAnimationFrame` callbacks a time on the window's clock, and code subtracts `performance.now()` from it.
const { performance } = globalThis;
const windowClock = {
  mark: (name, options) => nodePerformance.mark(name, { ...options, startTime: options?.startTime ?? performance.now() }),
  measure(name, startOrOptions, endMark) {
    const options = Object(startOrOptions) === startOrOptions ? { ...startOrOptions } : { start: startOrOptions, end: endMark };
    // As in Node: without a start a measure begins at 0, and without an end it ends now.
    if (options.duration === undefined) options.end ??= performance.now();
    return nodePerformance.measure(name, options);
  },
};
for (let source = nodePerformance; source && source !== Object.prototype; source = Object.getPrototypeOf(source)) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    if (typeof value !== 'function' || name in performance) continue;
    Object.defineProperty(performance, name, { configurable: true, writable: true, value: windowClock[name] ?? value.bind(nodePerformance) });
  }
}
// The entries and the buffer size belong to the process: without this a file would start with those of the files before it.
nodePerformance.clearMarks();
nodePerformance.clearMeasures();
nodePerformance.clearResourceTimings();
nodePerformance.setResourceTimingBufferSize(250); // the default

const nodeStructuredClone = globalThis.structuredClone;
// Every kind of plain data a clone can hold, and `DataView`. The clone of an `ArrayBuffer` or a typed array stays Node's:
// `instanceof` is false for it in the isolated project too.
const samples = [
  {}, [], new Map(), new Set(), new Date(0), /x/, new DataView(new ArrayBuffer(1)), Object(1), Object(''), Object(true), Object(1n),
  ...[Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError].map((ErrorType) => new ErrorType()),
];
const ownPrototype = new Map(samples.map((sample) => [Object.getPrototypeOf(nodeStructuredClone(sample)), Object.getPrototypeOf(sample)]));

function adopt(value, seen) {
  if (Object(value) !== value || seen.has(value)) return;
  seen.add(value);
  const prototype = ownPrototype.get(Object.getPrototypeOf(value));
  if (!prototype) return;
  Object.setPrototypeOf(value, prototype);
  if (value instanceof Map) for (const entry of value) entry.forEach((part) => adopt(part, seen));
  if (value instanceof Set) for (const part of value) adopt(part, seen);
  for (const key of Object.keys(value)) adopt(value[key], seen);
  if (value instanceof Error) adopt(value.cause, seen);
}

globalThis.structuredClone = function structuredClone(...args) {
  const clone = nodeStructuredClone(...args);
  adopt(clone, new Set());
  return clone;
};

const worker = globalThis.__vitest_worker__;
if (worker) {
  const { afterAll, vi } = await import('vitest');
  // Node's own `require`, not the one of this VM context: see the module.
  const guard = process.getBuiltinModule('node:module').createRequire(import.meta.url)('./vm-process-guard.mjs');
  // The module watches the timers of `node:timers`, which Vitest imported into the first file's context before it was loaded.
  globalThis.__vitest_required__.syncBuiltinESMExports();
  const left = guard.beginFile(path.relative(worker.config.root, worker.filepath));
  if (left) {
    // An unhandled rejection, so the run fails while the tests of this file still run, in the restored process.
    void Promise.reject(new Error(
      `${left.file} left the Node process it shares with other files changed: ${left.changed.join(', ')}. ` +
      'It was put back before this file. Undo the change in that file, also when its tests are skipped or it fails to load.',
    ));
  }
  // Registered before any hook of the package or the file, so it runs after all of them have cleaned up.
  afterAll(() => {
    // Vitest does both right after this hook, for every file.
    vi.restoreAllMocks();
    vi.useRealTimers();
    const changed = guard.endFile();
    if (changed.length === 0) return;
    throw new Error(
      `This test file left the Node process it shares with other files changed: ${changed.join(', ')}. ` +
      'Undo the change in the file (for example `vi.unstubAllEnvs()` or `process.off(...)`).',
    );
  });
}
