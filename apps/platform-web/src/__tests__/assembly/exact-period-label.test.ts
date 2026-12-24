import { describe, expect, it } from 'vitest';
import { formatExactPeriod, formatPeriod } from '@ap/contracts';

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

  it('keeps the seconds where it is asked to', () => {
    const [from, to] = ['2026-09-24T07:00:11', '2026-09-24T22:00:00'];
    expect([false, true].map(short => formatExactPeriod(from, to, 'ko', { short, precision: 'second' }))).toEqual(['2026-09-24 07:00:11~22:00:00', '09-24 07:00:11~22:00:00']);
    expect(formatExactPeriod('2026-09-24T00:00:00', '2026-09-27T00:00:00', 'ko', { precision: 'second' })).toBe('2026-09-24 → 2026-09-26 (3일)');
  });
});

describe('a period label in days', () => {
  it.each([
    ['whole days', '2026-09-24T00:00:00', '2026-09-27T00:00:00', '2026-09-24 → 2026-09-26 (3일)', '09-24 → 09-26'],
    ['a day that starts in the morning', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '2026-09-25 → 2026-09-27 (2일)', '09-25 → 09-27'],
    ['no end', '2026-09-25T00:00:00', null, '2026-09-25 → —', '09-25 → —'],
  ])('writes %s', (_name, from, to, full, short) => {
    expect(formatPeriod(from, to, 'ko')).toBe(full);
    expect(formatPeriod(from, to, 'ko', { short: true })).toBe(short);
  });
});
