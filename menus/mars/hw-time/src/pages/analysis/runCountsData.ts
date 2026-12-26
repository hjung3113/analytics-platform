import type { HwTimeMatrixCell } from '../../endpoints';

export type MotionRunCountTotal = { total: number; sumSeconds: number };

/**
 * Adds `total` and `sumSeconds` of one Motion over the rows expected to have it: pass `matrixRows(matrix, modules)` with the
 * Modules the Motion applies to. Returns `null` when any row has no cell or no counts, or when there is no row, so neither
 * "not counted" nor a partial sum can pass for the whole. A counted 0 stays 0.
 */
export function sumMotionRunCounts(
  rows: readonly { observation: Pick<HwTimeMatrixCell, 'runCounts'> | undefined }[],
  motion: string,
): MotionRunCountTotal | null {
  if (rows.length === 0) return null;
  let total = 0;
  let sumSeconds = 0;
  for (const { observation } of rows) {
    const byMotion = observation?.runCounts;
    // Motion IDs come from the server, so an ID such as `constructor` must not read an inherited property.
    const counts = byMotion && Object.hasOwn(byMotion, motion) ? byMotion[motion] : undefined;
    if (!counts) return null;
    total += counts.total;
    sumSeconds += counts.sumSeconds;
  }
  return { total, sumSeconds };
}
