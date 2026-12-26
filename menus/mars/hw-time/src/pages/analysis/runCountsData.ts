import type { HwTimeMatrixCell } from '../../endpoints';

/** `uncounted` is how many expected rows have no counts, so a partial sum cannot pass for the whole. */
export type MotionRunCountTotal = { total: number; sumSeconds: number; uncounted: number };

/**
 * Adds `total` and `sumSeconds` of one Motion over the rows expected to have it: pass `matrixRows(matrix, modules)` with the
 * Modules the Motion applies to. A row without a cell or without counts is not counted, which is not 0. Returns `null` when no
 * row was counted; a counted 0 stays 0.
 */
export function sumMotionRunCounts(
  rows: readonly { observation: Pick<HwTimeMatrixCell, 'runCounts'> | undefined }[],
  motion: string,
): MotionRunCountTotal | null {
  let total = 0;
  let sumSeconds = 0;
  let uncounted = 0;
  for (const { observation } of rows) {
    const byMotion = observation?.runCounts;
    // Motion IDs come from the server, so an ID such as `constructor` must not read an inherited property.
    const counts = byMotion && Object.hasOwn(byMotion, motion) ? byMotion[motion] : undefined;
    if (!counts) {
      uncounted++;
      continue;
    }
    total += counts.total;
    sumSeconds += counts.sumSeconds;
  }
  return uncounted === rows.length ? null : { total, sumSeconds, uncounted };
}
