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
 * `key` holds what only lives inside formatter closures (the language); `owner` holds a referenced owner (such as a followed view) whose change drops the held option.
 */
export function useHeldDrawing(next: EChartsCoreOption, hold: boolean, key: string, owner?: unknown): EChartsCoreOption {
  const [held, setHeld] = useState({ option: next, key, owner });
  if (!hold) return next;
  if (held.key === key && Object.is(held.owner, owner) && sameDrawing(held.option, next)) return held.option;
  setHeld({ option: next, key, owner });
  return next;
}
