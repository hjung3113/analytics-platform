import fc from 'fast-check';
import { expect, it } from 'vitest';
import { CAP, FULL, UNIT, allot, divmod, rebase, refine } from '../shares';

const settings = {
  seed: Number(process.env.FC_SEED ?? 3548),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 1000),
};
const cap = 2 ** 26;
const weight = fc.integer({ min: 1, max: cap });
const weights = fc.array(fc.integer({ min: 1, max: cap / 8 }), { minLength: 1, maxLength: 8 });

it('uses the approved percent grid and exact product cap', () => {
  expect([UNIT, FULL, CAP]).toEqual([10_000, 1_000_000, cap]);
});

it('returns the exact integer quotient and remainder', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: cap }), weight, weight, (a, b, c) => {
      const product = BigInt(a) * BigInt(b);
      const divisor = BigInt(c);
      const { q, r } = divmod(a, b, c);
      expect(BigInt(q)).toBe(product / divisor);
      expect(BigInt(r)).toBe(product % divisor);
    }),
    settings,
  );
});

it('allots by rounding cumulative boundaries half up', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: cap }), weights, (total, sizes) => {
      const sum = sizes.reduce((value, size) => value + BigInt(size), 0n);
      let prefix = 0n;
      let edge = 0n;
      const expected = sizes.map((size) => {
        prefix += BigInt(size);
        const next = (2n * BigInt(total) * prefix + sum) / (2n * sum);
        const entry = next - edge;
        edge = next;
        return Number(entry);
      });
      expect(allot(total, sizes)).toEqual(expected);
      expect(edge).toBe(BigInt(total));
    }),
    { ...settings, examples: [[1, [1, 1]], [0, [1, 1]], [cap, [cap]]] },
  );
});

it('refines each entry by the same exact integer factor', () => {
  fc.assert(
    fc.property(weights, fc.integer({ min: 1, max: 8 }), (sizes, factor) => {
      const result = refine(sizes, factor);
      expect(result.map(BigInt)).toEqual(sizes.map((size) => BigInt(size) * BigInt(factor)));
    }),
    settings,
  );
});

it('rebases to the fixed total with a positive floor and the asymmetric error bound', () => {
  fc.assert(
    fc.property(weights, (sizes) => {
      const rebased = rebase(sizes);
      const sum = sizes.reduce((value, size) => value + BigInt(size), 0n);
      expect(rebased.reduce((value, size) => value + size, 0)).toBe(FULL);
      expect(rebased).toEqual(allot(FULL - sizes.length, sizes).map((entry) => entry + 1));
      for (const [index, size] of rebased.entries()) {
        expect(size).toBeGreaterThanOrEqual(1);
        const error = BigInt(size) * sum - BigInt(FULL) * BigInt(sizes[index]!);
        expect(error).toBeGreaterThan(-BigInt(sizes.length) * sum);
        expect(error).toBeLessThan(2n * sum);
      }
    }),
    { ...settings, examples: [[[1, 1, cap - 3]]] },
  );
});
