import type { HwTimeMatrixCell } from '../../endpoints';

export type MotionRunCountTotal = { total: number; sumSeconds: number };

/**
 * Adds `total` and `sumSeconds` of one Motion across matrix cells.
 * Returns `null` (never 0) when any cell that should have the Motion lacks counts, or when no cell has the
 * Motion; a counted 0 stays 0.
 */
export function sumMotionRunCounts(
  cells: readonly Pick<HwTimeMatrixCell, 'motions' | 'runCounts'>[],
  motion: string,
): MotionRunCountTotal | null {
  let counted = false;
  let total = 0;
  let sumSeconds = 0;
  for (const cell of cells) {
    if (!Object.hasOwn(cell.motions, motion)) continue;
    const counts = cell.runCounts?.[motion];
    if (!counts) return null;
    counted = true;
    total += counts.total;
    sumSeconds += counts.sumSeconds;
  }
  return counted ? { total, sumSeconds } : null;
}
