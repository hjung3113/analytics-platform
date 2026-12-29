// Shared Vitest `test` options for every workspace package (#5053).
// The limit ends a test that hangs; it is not a performance budget.
export const testLimits = {
  testTimeout: 15_000,
};
