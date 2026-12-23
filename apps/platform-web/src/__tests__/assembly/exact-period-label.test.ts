import { describe, expect, it } from 'vitest';
import { formatExactPeriod } from '@ap/contracts';

describe('a period label that keeps its hours', () => {
  it.each([
    ['a range inside one day', '2026-09-24T07:00:00', '2026-09-24T22:00:00', '2026-09-24 07:00~22:00', '09-24 07:00~22:00'],
    ['a range over midnight', '2026-09-24T22:00:00', '2026-09-25T03:00:00', '2026-09-24 22:00 ~ 2026-09-25 03:00', '09-24 22:00 ~ 09-25 03:00'],
    // Midnight at one end only is a time of day, not a whole day.
    ['a range that ends at midnight', '2026-09-24T07:00:00', '2026-09-25T00:00:00', '2026-09-24 07:00 ~ 2026-09-25 00:00', '09-24 07:00 ~ 09-25 00:00'],
    ['one whole day', '2026-09-24T00:00:00', '2026-09-25T00:00:00', '2026-09-24 → 2026-09-24 (1일)', '09-24'],
    ['whole days', '2026-09-24T00:00:00', '2026-09-27T00:00:00', '2026-09-24 → 2026-09-26 (3일)', '09-24 → 09-26'],
  ])('writes %s', (_name, from, to, full, short) => {
    expect(formatExactPeriod(from, to, 'ko')).toBe(full);
    expect(formatExactPeriod(from, to, 'ko', { short: true })).toBe(short);
  });
});
