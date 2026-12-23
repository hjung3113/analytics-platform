// The process that the files of a `vmForks` project share (#4451): what a file may not leave changed in it.
// `vm-project-setup.mjs` loads this module with Node's own `require`, so there is one instance per process, outside every
// VM context: it remembers the clean state from the first file on, and keeps no finished file's context alive.
//
// `beginFile` runs before a file's own code and `endFile` after its last hook. Both compare the process with the clean
// state, put it back and return what had changed. `endFile` names the file that did it. It does not run for a file whose
// tests are all skipped or that fails while it is collected; `beginFile` of the next file finds what such a file left.
// Values are compared, but only names are ever reported: a value may be a secret.
//
// Checked: `process.env`, the own properties of `process` (value or accessor; `exitCode` by value), listeners on `process`
// (by identity), own properties of `crypto` and `crypto.subtle`, pending `setTimeout` and `setInterval` of `node:timers`.
// A mock or fake timer that is still active is undone first, as Vitest does after every file.
// Not checked: a patched built-in prototype (`Buffer.prototype`) or Node module (`fs.readFileSync = ...`), a change inside
// an object that `process` holds (`process.argv.push(...)`), what other accessors of `process` return, the working
// directory, `node:timers/promises`, a `PerformanceObserver` of `node:perf_hooks` left connected, open handles such as a
// server. What the last file of a process leaves is reported only if its hooks run; no file comes after it.

import { webcrypto } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const OBJECTS = { process, 'process.env': process.env, crypto: webcrypto, 'crypto.subtle': webcrypto.subtle };
// Kept by `process.on` and `process.off`; the listeners themselves are compared below.
const LISTENER_STORE = ['process._events', 'process._eventsCount'];
// Vitest sets these before each file, and puts its own listener on the events.
const VITEST_PROPERTIES = ['process.exit', 'process.env.VITEST_WORKER_ID', 'process.env.SSR'];
const VITEST_EVENTS = ['uncaughtException', 'unhandledRejection'];

// Timers of `node:timers`. The window's own timers end with its jsdom.
const timers = createRequire(import.meta.url)('node:timers');
const started = new Set();
for (const name of ['setTimeout', 'setInterval']) {
  timers[name] = new Proxy(timers[name], {
    apply(target, self, args) {
      const timer = Reflect.apply(target, self, args);
      started.add(timer);
      return timer;
    },
  });
}
syncBuiltinESMExports();

function snapshot() {
  const properties = new Map();
  for (const [label, object] of Object.entries(OBJECTS)) {
    for (const key of Reflect.ownKeys(object)) {
      const name = `${label}.${String(key)}`;
      if (!LISTENER_STORE.includes(name)) properties.set(name, { object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) });
    }
  }
  const listeners = new Map(process.eventNames().map((event) => [event, process.rawListeners(event)]));
  return { properties, listeners, exitCode: process.exitCode };
}

const sameProperty = (a, b) => a && b && ['value', 'get', 'set'].every((part) => Object.is(a.descriptor[part], b.descriptor[part]));

/** Puts the process back to `clean` and returns the names of what had changed. */
function restore(clean) {
  const now = snapshot();
  const changed = [];
  for (const name of new Set([...clean.properties.keys(), ...now.properties.keys()])) {
    const was = clean.properties.get(name);
    const is = now.properties.get(name);
    if (sameProperty(was, is)) continue;
    changed.push(name);
    if (was) Reflect.defineProperty(was.object, was.key, was.descriptor);
    else Reflect.deleteProperty(is.object, is.key);
  }
  for (const event of new Set([...clean.listeners.keys(), ...now.listeners.keys()])) {
    const was = clean.listeners.get(event) ?? [];
    const is = now.listeners.get(event) ?? [];
    if (was.length === is.length && was.every((listener, i) => listener === is[i])) continue;
    changed.push(`process listeners for "${String(event)}"`);
    for (const listener of is) if (!was.includes(listener)) process.removeListener(event, listener);
    for (const listener of was) if (!is.includes(listener)) process.on(event, listener);
  }
  if (process.exitCode !== clean.exitCode) {
    changed.push('process.exitCode');
    process.exitCode = clean.exitCode;
  }
  const pending = [...started].filter((timer) => !timer._destroyed);
  if (pending.length > 0) changed.push('a pending timer of node:timers');
  pending.forEach((timer) => clearTimeout(timer));
  started.clear();
  return changed;
}

let clean;
let previousFile;

/** Returns what the file before this one left changed, or undefined. */
export function beginFile(file) {
  const previous = previousFile;
  previousFile = file;
  if (!clean) {
    clean = snapshot();
    started.clear();
    return undefined;
  }
  for (const name of VITEST_PROPERTIES) {
    const property = clean.properties.get(name);
    property.descriptor = Object.getOwnPropertyDescriptor(property.object, property.key);
  }
  // Vitest's listener for this file is the newest one.
  for (const event of VITEST_EVENTS) clean.listeners.set(event, [...clean.listeners.get(event).slice(0, -1), process.rawListeners(event).at(-1)]);
  const changed = restore(clean);
  return changed.length > 0 ? { file: previous, changed } : undefined;
}

/** Returns what this file left changed. */
export function endFile() {
  return restore(clean);
}
