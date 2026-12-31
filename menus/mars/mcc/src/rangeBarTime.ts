const DAY_MS = 86_400_000;

/** Wall-clock text to the second or the millisecond. The date goes only when the time lies on the one day that was queried. */
export function rangeBarTime(ms: number, domain: readonly [number, number], digits: 'seconds' | 'milliseconds'): string {
  const at = Math.round(ms), day = Math.floor(domain[0] / DAY_MS);
  const oneDay = day === Math.floor((domain[1] - 1) / DAY_MS);
  // The end of the queried day reads 00:00 of the next one, and needs no date either.
  const onDay = at >= day * DAY_MS && at <= domain[1];
  const text = new Date(at).toISOString().slice(5, digits === 'seconds' ? 19 : 23).replace('T', ' ');
  return oneDay && onDay ? text.slice(6) : text;
}
