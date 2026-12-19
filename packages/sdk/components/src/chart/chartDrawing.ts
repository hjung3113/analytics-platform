import { useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';

/** Recognizes plain option records across realms and leaves class instances and opaque payloads out of the walk. */
export function isOptionObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** Drawing equality. Two functions count as equal unless `compareFunctions` is set: a rebuild mints new formatters for the same picture. */
export function sameDrawing(a: unknown, b: unknown, options?: { compareFunctions?: boolean }): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return !options?.compareFunctions;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameDrawing(a[i], b[i], options)) return false;
    return true;
  }
  if (!isOptionObject(a) || !isOptionObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !sameDrawing(a[key], b[key], options)) return false;
  }
  return true;
}

/** The tooltip callbacks a hover runs. `appendTo` and the rest of a tooltip are compared like any other option value. */
const HOVER_CALLBACKS = new Set(['formatter', 'valueFormatter', 'position']);
type LiveFunction = { target: unknown };
type Callback = (this: unknown, ...args: unknown[]) => unknown;
const liveFunctions = new WeakMap<object, LiveFunction>();

function liveCallback(next: Callback, previous: unknown): Callback {
  const live = typeof previous === 'function' ? liveFunctions.get(previous) : undefined;
  if (live) {
    live.target = next;
    return previous as Callback;
  }
  const created: LiveFunction = { target: next };
  // The engine calls formatters, positions and render items with their own `this`; the callback keeps it.
  const stable = function (this: unknown, ...args: unknown[]) {
    const { target } = created;
    return typeof target === 'function' ? (target as Callback).apply(this, args) : target;
  };
  liveFunctions.set(stable, created);
  return stable;
}

/**
 * `next` with each tooltip's hover callbacks (`HOVER_CALLBACKS`) bound to the ones already at the same place in `previous` that call
 * them, and every unchanged part kept as the previous object. A hover callback runs at a hover, never in a paint: an option that only
 * minted new tooltip closures is the same drawing, and the next hover still reaches the newest closure (#4426). Every other callback
 * is left as it is and compared by identity: it draws text, so a new closure is a new drawing until its owner puts the text in the
 * option.
 */
export function liveDrawing(next: unknown, previous: unknown, tooltip = false): unknown {
  if (typeof next === 'function') return tooltip ? liveCallback(next as Callback, previous) : next;
  // Outside a tooltip, a part with no counterpart is handed over as it is: nothing in it can be bound.
  if (!tooltip && previous === null) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(previous) || previous.length !== next.length) return next.map(item => liveDrawing(item, null, tooltip));
    const items = next.map((item, index) => liveDrawing(item, previous[index], tooltip));
    return items.every((item, index) => Object.is(item, previous[index])) ? previous : items;
  }
  if (!isOptionObject(next)) return next;
  const record = isOptionObject(previous) ? previous : null;
  const keys = Object.keys(next);
  const out: Record<string, unknown> = {};
  let same = record !== null && keys.length === Object.keys(record).length;
  for (const key of keys) {
    const had = record !== null && Object.prototype.hasOwnProperty.call(record, key);
    out[key] = liveDrawing(next[key], had ? record[key] : null, tooltip ? HOVER_CALLBACKS.has(key) : key === 'tooltip');
    same = same && had && Object.is(out[key], record[key]);
  }
  return same ? record : out;
}

/**
 * The previous `value` while the new one holds the same data, so a parent that passes an equal inline array or object on each render
 * does not rebuild what is derived from it (the chart option and its callbacks) (#4426). A callback in the value compares by
 * identity: the newest one must be the one called.
 */
export function useSameValue<T>(value: T): T {
  const [held, setHeld] = useState(value);
  if (!sameDrawing(held, value, { compareFunctions: true })) {
    setHeld(value);
    return value;
  }
  return held;
}

/**
 * Inside a declared panel, keep the last equal option so ECharts is not handed a new object.
 * `key` holds what only lives inside formatter closures (the language): a new key drops the held option.
 */
export function useHeldDrawing(next: EChartsCoreOption, hold: boolean, key: string): EChartsCoreOption {
  const [held, setHeld] = useState({ option: next, key });
  if (!hold) return next;
  if (held.key === key && sameDrawing(held.option, next)) return held.option;
  setHeld({ option: next, key });
  return next;
}
