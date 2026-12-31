import type { AxisRange } from '@ap/components';

export const MCC_RANGE_KEY = 'range';

const WALL_MS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/;
const INPUT_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;
const MIN_YEAR_MS = Date.UTC(0, 0, 1, 0, 0, 0, 0);
const MAX_YEAR_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

function parseParts(match: RegExpExecArray): number | null {
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  const h = Number(match[4]);
  const mi = Number(match[5]);
  const s = Number(match[6]);
  const ms = match[7] ? Number(match[7].padEnd(3, '0')) : 0;
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo - 1 ||
    date.getUTCDate() !== d ||
    h > 23 ||
    mi > 59 ||
    s > 59 ||
    ms > 999
  ) {
    return null;
  }
  return date.getTime();
}

function formatWallMs(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < MIN_YEAR_MS || ms > MAX_YEAR_MS) return null;
  return new Date(ms).toISOString().slice(0, 23);
}

/** Parses `<from>~<to>` in wall-clock form with milliseconds. Rejects `@`, malformed times, and `from >= to`. */
export function parseMccRange(raw: string): AxisRange | null {
  if (raw.includes('@')) return null;
  const parts = raw.split('~');
  const [fromRaw, toRaw] = parts;
  if (parts.length !== 2 || fromRaw === undefined || toRaw === undefined) return null;
  const fromMatch = WALL_MS.exec(fromRaw);
  const toMatch = WALL_MS.exec(toRaw);
  if (!fromMatch || !toMatch) return null;
  const from = parseParts(fromMatch);
  const to = parseParts(toMatch);
  if (from === null || to === null || from >= to) return null;
  return [from, to];
}

/** Rounds endpoints to whole milliseconds and writes `<from>~<to>`. Returns null if not `from < to`. */
export function formatMccRange([from, to]: AxisRange): string | null {
  const a = Math.round(from);
  const b = Math.round(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) return null;
  const left = formatWallMs(a);
  const right = formatWallMs(b);
  return left && right ? `${left}~${right}` : null;
}

/** Formats wall-clock epoch ms for typed range inputs (`YYYY-MM-DD HH:mm:ss.SSS`). */
export function formatMccRangeInput(time: number): string {
  return new Date(Math.round(time)).toISOString().slice(0, 23).replace('T', ' ');
}

/** Parses a typed wall-clock time (`YYYY-MM-DD HH:mm:ss` or with `.SSS`, space or `T`). */
export function parseMccRangeInput(text: string): number | null {
  const match = INPUT_TIME.exec(text.trim());
  return match ? parseParts(match) : null;
}
