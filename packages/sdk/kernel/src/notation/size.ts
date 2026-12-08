/**
 * File size notation (#3808): bytes in 1024 steps, `B` as a whole number and one decimal from `KB` up, the same in every
 * language. A value that would round up to 1024 of a unit reads as 1.0 of the next one.
 */
const STEP = 1024;
const UNITS = ['B', 'KB', 'MB', 'GB'] as const;
const MISSING = '—';

/** `0 B`, `512 B`, `1.5 KB`, `12.3 MB`, `1.2 GB`; `—` for a value that is not a byte count (negative or not finite). */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return MISSING;
  if (Math.round(bytes) < STEP) return `${Math.round(bytes)} B`;
  let value = bytes / STEP;
  let unit = 1;
  while (unit < UNITS.length - 1 && Number(value.toFixed(1)) >= STEP) {
    value /= STEP;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}
