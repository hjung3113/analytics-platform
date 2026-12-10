/** `Retry-After` as delay-seconds only — a non-negative integer of seconds. The HTTP-date form and anything else stay absent. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || !/^\d+$/.test(header)) return undefined;
  const seconds = Number(header);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}
