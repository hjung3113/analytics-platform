import { describe, expect, it } from 'vitest';
import { formatExactPeriod, formatPeriod, formatPeriodLength } from '@ap/contracts';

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
    ['a day that starts in the morning', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)', '09-25 09:00 ~ 09-26 09:00'],
    ['no end', '2026-09-25T00:00:00', null, '2026-09-25 → —', '09-25 → —'],
  ])('writes %s', (_name, from, to, full, short) => {
    expect(formatPeriod(from, to, 'ko')).toBe(full);
    expect(formatPeriod(from, to, 'ko', { short: true })).toBe(short);
  });
});

describe('a period label that says the range that was chosen (#5059)', () => {
  // Midnight at both ends keeps the calendar form; every other range is `formatExactPeriod` with its length in hours, never in days.
  it.each([
    ['24 hours over midnight', '2026-09-25T09:00:00', '2026-09-26T09:00:00', '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)', '09-25 09:00 ~ 09-26 09:00', '2026-09-25 09:00 ~ 2026-09-26 09:00 (24h)'],
    ['the same day for 15 hours', '2026-09-24T07:00:00', '2026-09-24T22:00:00', '2026-09-24 07:00~22:00 (15시간)', '09-24 07:00~22:00', '2026-09-24 07:00~22:00 (15h)'],
    ['a length with half an hour', '2026-09-24T07:00:00', '2026-09-24T08:30:00', '2026-09-24 07:00~08:30 (1시간 30분)', '09-24 07:00~08:30', '2026-09-24 07:00~08:30 (1h 30m)'],
    ['under an hour', '2026-09-24T09:00:00', '2026-09-24T09:45:00', '2026-09-24 09:00~09:45 (45분)', '09-24 09:00~09:45', '2026-09-24 09:00~09:45 (45m)'],
    ['a day that ends at midnight', '2026-09-25T09:00:00', '2026-09-26T00:00:00', '2026-09-25 09:00 ~ 2026-09-26 00:00 (15시간)', '09-25 09:00 ~ 09-26 00:00', '2026-09-25 09:00 ~ 2026-09-26 00:00 (15h)'],
    ['a whole day', '2026-09-24T00:00:00', '2026-09-25T00:00:00', '2026-09-24 → 2026-09-24 (1일)', '09-24 → 09-24', '2026-09-24 → 2026-09-24 (1d)'],
    ['a week', '2026-09-19T00:00:00', '2026-09-26T00:00:00', '2026-09-19 → 2026-09-25 (7일)', '09-19 → 09-25', '2026-09-19 → 2026-09-25 (7d)'],
  ])('writes %s', (_name, from, to, ko, short, en) => {
    expect(formatPeriod(from, to, 'ko')).toBe(ko);
    expect(formatPeriod(from, to, 'ko', { short: true })).toBe(short);
    expect(formatPeriod(from, to, 'en')).toBe(en);
  });
  it.each([
    ['no end', '2026-09-25T09:00:00', null, '2026-09-25 09:00 → —', '09-25 09:00 → —'],
    ['no start', null, '2026-12-31T09:00:00', '— → 2026-12-31 09:00', '— → 12-31 09:00'],
    ['no start and an end at midnight', null, '2026-10-01T00:00:00', '— → 2026-09-30', '— → 09-30'],
  ])('keeps an open end with %s and gives it no length', (_name, from, to, full, short) => {
    expect(formatPeriod(from, to, 'ko')).toBe(full);
    expect(formatPeriod(from, to, 'ko', { short: true })).toBe(short);
  });
  it.each([
    ['reversed', '2026-09-26T09:00:00', '2026-09-25T09:00:00', '2026-09-26 09:00 ~ 2026-09-25 09:00'],
    ['empty', '2026-09-25T09:00:00', '2026-09-25T09:00:00', '2026-09-25 09:00~09:00'],
    ['reversed whole days', '2026-09-26T00:00:00', '2026-09-25T00:00:00', '2026-09-26 → 2026-09-25'],
    ['empty whole day', '2026-09-25T00:00:00', '2026-09-25T00:00:00', '2026-09-25 → 2026-09-25'],
  ])('gives a %s range no length', (_name, from, to, text) => {
    expect(formatPeriod(from, to, 'ko')).toBe(text);
  });
  it('writes the seconds of the length only when there are some', () => {
    expect(formatPeriod('2026-09-24T07:00:00', '2026-09-24T07:00:30', 'ko')).toBe('2026-09-24 07:00~07:00 (30초)');
    expect(formatPeriod('2026-09-24T07:00:11', '2026-09-24T08:30:41', 'en')).toBe('2026-09-24 07:00~08:30 (1h 30m 30s)');
  });
  it('rounds no date up, even where the old rule crossed the last wire year', () => {
    expect(formatPeriod('9999-12-31T01:00:00', '9999-12-31T09:00:00', 'ko')).toBe('9999-12-31 01:00~09:00 (8시간)');
  });
  it('is the exact period with the length, and the same as it without', () => {
    const [from, to] = ['2026-09-24T22:00:00', '2026-09-25T03:00:00'];
    expect(formatPeriod(from, to, 'ko')).toBe(`${formatExactPeriod(from, to, 'ko')} (5시간)`);
    expect(formatPeriod(from, to, 'ko', { short: true })).toBe(formatExactPeriod(from, to, 'ko', { short: true }));
  });
});

describe('the length of a period (#5059)', () => {
  it.each([
    ['a day', 86_400, '24시간', '24h'],
    ['a week', 604_800, '168시간', '168h'],
    ['an hour and a half', 5_400, '1시간 30분', '1h 30m'],
    ['three quarters of an hour', 2_700, '45분', '45m'],
    ['each unit once', 3_661, '1시간 1분 1초', '1h 1m 1s'],
    ['seconds only', 45, '45초', '45s'],
  ])('writes %s in hours, never in days', (_name, seconds, ko, en) => {
    expect(formatPeriodLength({ seconds }, 'ko')).toBe(ko);
    expect(formatPeriodLength({ seconds }, 'en')).toBe(en);
  });
  it('reads the length of two wall clocks', () => {
    expect(formatPeriodLength({ from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' }, 'ko')).toBe('24시간');
    expect(formatPeriodLength({ from: '2026-09-24T07:00:00', to: '2026-09-24T08:30:00' }, 'en')).toBe('1h 30m');
  });
  it('has no length for an open, empty or reversed range, or for seconds that are not more than zero', () => {
    expect(formatPeriodLength({ from: '2026-09-25T09:00:00', to: null }, 'ko')).toBeNull();
    expect(formatPeriodLength({ from: null, to: '2026-09-26T09:00:00' }, 'ko')).toBeNull();
    expect(formatPeriodLength({ from: '2026-09-26T09:00:00', to: '2026-09-25T09:00:00' }, 'ko')).toBeNull();
    expect(formatPeriodLength({ from: '2026-09-25T09:00:00', to: '2026-09-25T09:00:00' }, 'ko')).toBeNull();
    expect(formatPeriodLength({ seconds: 0 }, 'ko')).toBeNull();
    expect(formatPeriodLength({ seconds: -3_600 }, 'ko')).toBeNull();
    expect(formatPeriodLength({ seconds: Number.NaN }, 'ko')).toBeNull();
  });
});
