import type { GlobalContext } from '@ap/contracts';

// Covers the default mock range and established menu fixtures, including the year-crossing views.
// These are wall-clock data bounds, not time-domain assertions or query limits.
const FIXTURE_FROM = '2025-12-31T00:00:00';
const FIXTURE_TO = '2027-01-03T00:00:00';

export function fixturePeriod({ from, to }: Pick<GlobalContext, 'from' | 'to'>) {
  if (from === null || to === null) return null;
  // The adapter has already validated canonical wall-clock strings. Their lexical order is chronological.
  const start = from < FIXTURE_FROM ? FIXTURE_FROM : from;
  const end = to > FIXTURE_TO ? FIXTURE_TO : to;
  return start < end ? { from: start, to: end } : null;
}
