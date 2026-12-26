import { describe, expect, it } from 'vitest';
import { periodFromDayRange, periodFromTimeRange } from '@ap/contracts';

describe('day-axis range as a period', () => {
  const applied = { from: '2026-09-23T00:00:00', to: '2026-09-27T00:00:00' };

  it('includes both selected days in the year of the applied period', () => {
    expect(periodFromDayRange({ from: '09-24', to: '09-25' }, applied)).toEqual({
      from: '2026-09-24T00:00:00', to: '2026-09-26T00:00:00',
    });
  });

  it.each([
    ['12-31', '01-01', '2026-12-31T00:00:00', '2027-01-02T00:00:00'],
    ['01-01', '01-02', '2027-01-01T00:00:00', '2027-01-03T00:00:00'],
  ])('resolves %s through %s inside a period spanning New Year', (from, to, expectedFrom, expectedTo) => {
    expect(periodFromDayRange({ from, to }, { from: '2026-12-30T00:00:00', to: '2027-01-03T00:00:00' })).toEqual({
      from: expectedFrom, to: expectedTo,
    });
  });

  it('accepts a dated range, as a lent chart output carried by a link (#2763)', () => {
    expect(periodFromDayRange({ from: '2026-09-24', to: '2026-09-25' }, applied)).toEqual({
      from: '2026-09-24T00:00:00', to: '2026-09-26T00:00:00',
    });
    expect(periodFromDayRange({ from: '2025-09-24', to: '2025-09-25' }, applied)).toBeNull();
  });

  it.each([
    ['09-20', '09-21'], // wholly outside
    ['09-22', '09-24'], // starts outside
    ['09-25', '09-27'], // inclusive end begins at the applied exclusive end
    ['09-25', '09-24'], // reversed
    ['09-24', '09-31'], // invalid calendar date
    ['9-24', '09-25'], // invalid format
  ])('ignores %s through %s when invalid or outside the applied period', (from, to) => {
    expect(periodFromDayRange({ from, to }, applied)).toBeNull();
  });

  it('requires the full first and last day to fit even at a partial-day boundary', () => {
    expect(periodFromDayRange({ from: '09-23', to: '09-25' }, { ...applied, from: '2026-09-23T09:00:00' })).toBeNull();
  });
});

describe('time-axis range as a period', () => {
  const applied = { from: '2026-09-23T07:30:00', to: '2026-09-27T00:00:00' };

  it.each([
    ['inside', '2026-09-24T01:00:00', '2026-09-24T02:00:00', applied],
    ['equal to the applied period', applied.from, applied.to, applied],
    ['after an applied start with no end', '2026-10-24T01:00:00', '2026-10-24T02:00:00', { from: applied.from, to: null }],
    ['with no applied period', '2026-01-01T00:00:00', '2026-01-02T00:00:00', { from: null, to: null }],
  ])('keeps a range %s as it is', (_name, from, to, within) => {
    expect(periodFromTimeRange({ from, to }, within)).toEqual({ from, to });
  });

  it.each([
    ['starts in a bucket rounded down below the applied start', '2026-09-23T07:00:00', '2026-09-23T09:00:00'],
    ['ends after the applied end', '2026-09-26T23:00:00', '2026-09-27T01:00:00'],
    ['is reversed', '2026-09-25T00:00:00', '2026-09-24T00:00:00'],
    ['is empty', '2026-09-25T00:00:00', '2026-09-25T00:00:00'],
    ['is no wall clock', '09-24', '09-25'],
  ])('gives nothing for a range that %s', (_name, from, to) => {
    expect(periodFromTimeRange({ from, to }, applied)).toBeNull();
  });
});
