/**
 * PostgreSQL's text form of a timestamptz (`2026-11-07 00:45:12.345678+00`), which the log-lifecycle issue reads send
 * (`::text` keeps their microseconds for the keyset cursors). The Kernel's time notation reads ISO 8601 only.
 */
const PG_INSTANT = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)([+-]\d{2})(?::?(\d{2}))?$/;

/** The ISO 8601 form of a wire instant: PostgreSQL text is rewritten; anything else (ISO already, or not an instant) is returned as is. */
export function wireInstant(wire: string): string {
  const match = PG_INSTANT.exec(wire);
  if (!match) return wire;
  const [, date, time, hours, minutes = '00'] = match;
  return `${date}T${time}${hours}:${minutes}`;
}
