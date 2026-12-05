export const UNIT = 10_000;
export const FULL = 100 * UNIT;
// Products of two values up to CAP fit in an exact JavaScript integer.
export const CAP = 2 ** 26;

/** Integer quotient and remainder for a nonnegative product below 2^53. */
export function divmod(a: number, b: number, c: number): { q: number; r: number } {
  const product = a * b;
  const r = product % c;
  return { q: (product - r) / c, r };
}

export function roundProduct(a: number, b: number, c: number): number {
  const { q, r } = divmod(a, b, c);
  return q + Number(2 * r >= c);
}

/** Apportion by rounding each cumulative boundary half up. */
export function allot(total: number, weights: readonly number[]): number[] {
  const sum = sumWeights(weights);
  let prefix = 0;
  let previous = 0;
  return weights.map((weight) => {
    prefix += weight;
    const boundary = roundProduct(total, prefix, sum);
    const entry = boundary - previous;
    previous = boundary;
    return entry;
  });
}

export function refine(sizes: readonly number[], factor: number): number[] {
  return sizes.map((size) => size * factor);
}

export function rebase(sizes: readonly number[]): number[] {
  return allot(FULL - sizes.length, sizes).map((size) => size + 1);
}

export function sumWeights(sizes: readonly number[]): number {
  return sizes.reduce((sum, size) => sum + size, 0);
}
