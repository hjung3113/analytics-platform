// First setup file of the `jsdom` project of a package that sets `jsdomVm` in `splitNodeAndJsdomProjects` (#4451).
//
// That project runs in `vmForks`: every file gets a new VM context and a new jsdom, but files share one Node process.
// 1. A VM context starts without some Node globals a process of its own has. The ones the product reads are restored
//    here, because code that checks for them (`crypto.subtle`, `performance.mark`) would silently take its fallback.
//    `UNRESTORED_NODE_GLOBALS` names every other one; the self-test fails on a missing global that is in neither.
// 2. `structuredClone` is Node's, so its clones would have the prototypes of another realm, and a plain-object check
//    (`Object.getPrototypeOf(value) === Object.prototype`) would refuse them. Clones get this realm's prototypes.
// 3. The process itself is shared, so a file that leaves it changed could change the result of a later file. The guard
//    fails the file that did it. It cannot see a patched Node builtin module (`fs.readFileSync = ...`) or a file whose
//    tests are all skipped (Vitest runs no `afterAll` there).
//
// Test: node --test tooling/test-support/vm-project-setup.test.mjs

import { webcrypto } from 'node:crypto';
import { performance as nodePerformance } from 'node:perf_hooks';

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, enumerable: true, value: webcrypto });
}

// jsdom's `performance` has only the clock. Every other method (`mark`, `measure`, `getEntries*`, `clear*`) is Node's.
for (let source = nodePerformance; source && source !== Object.prototype; source = Object.getPrototypeOf(source)) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    if (typeof value !== 'function' || name in globalThis.performance) continue;
    Object.defineProperty(globalThis.performance, name, { configurable: true, writable: true, value: value.bind(nodePerformance) });
  }
}
// The timeline belongs to the process: without this a file would read the marks of the files before it.
nodePerformance.clearMarks();
nodePerformance.clearMeasures();

const nodeStructuredClone = globalThis.structuredClone;
// Every kind of plain data a clone can hold. Binary data is left as it is: jsdom's differs from Node's in any pool.
const samples = [
  {}, [], new Map(), new Set(), new Date(0), /x/, Object(1), Object(''), Object(true), Object(1n),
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

/** What a file can leave behind in the shared process. Values are compared, but only names are ever reported. */
function processState() {
  const state = new Map();
  for (const [name, value] of Object.entries(process.env)) state.set(`process.env.${name}`, value);
  for (const name of Object.keys(process)) state.set(`process.${name}`, true);
  for (const event of process.eventNames()) state.set(`process listeners for "${String(event)}"`, process.listenerCount(event));
  return state;
}

if (globalThis.__vitest_worker__) {
  const { afterAll } = await import('vitest');
  const before = processState();
  // Registered before any hook of the package or the file, so it runs after all of them have cleaned up.
  afterAll(() => {
    const after = processState();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
    if (changed.length === 0) return;
    throw new Error(
      `This test file left the Node process it shares with other files changed: ${changed.join(', ')}. ` +
      'Undo the change in the file (for example `vi.unstubAllEnvs()` or `process.off(...)`).',
    );
  });
}
