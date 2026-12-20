import { sameItems } from './stable';

type Cell = { inputs: readonly unknown[]; value: unknown };
export type Derivation = ReadonlyMap<string, Cell>;

/** Reuse the unchanged parts of a derived snapshot without changing the previous derivation. */
export function nextDerivation(previous?: Derivation) {
  const cells = new Map<string, Cell>();
  function derive<T>(key: string, inputs: readonly unknown[], calculate: () => T): T {
    const old = previous?.get(key);
    if (old && sameItems(old.inputs, inputs)) {
      cells.set(key, old);
      return old.value as T;
    }
    const value = calculate();
    cells.set(key, { inputs, value });
    return value;
  }
  function retain<T>(key: string, value: T, equal: (a: T, b: T) => boolean): T {
    const old = previous?.get(key);
    const retained = old && equal(old.value as T, value) ? old.value as T : value;
    cells.set(key, { inputs: [], value: retained });
    return retained;
  }
  return { cells, derive, retain };
}

export type Derive = ReturnType<typeof nextDerivation>['derive'];
