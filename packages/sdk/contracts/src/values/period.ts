import { ContractError, formatDateTime, parseDateTime, shift, wallClockEpochMs } from '../links/url.js';

/** Wall-clock period helpers (06 §6.3) shared by pages and the server: naive datetimes, never time-zone shifted. */
export type Grain = 'hour' | 'day' | 'week';

/** Calendar digits for display (06 §6.3), never converted to a viewer's time zone. Null prints an empty label.
 * Minute-only display snapshots retain their precision; wire values still require seconds in parseDateTime. */
export function formatWallClock(value: string | null, precision: 'second' | 'minute' = 'second'): string {
  if (value === null) return '';
  parseDateTime(value.length === 16 ? `${value}:00` : value, 'time');
  return value.replace('T', ' ').slice(0, precision === 'minute' ? 16 : 19);
}

/** Hours between `from` and `to`; null while either end is open. */
export function periodHours(g: { from: string | null; to: string | null }): number | null {
  if (!g.from || !g.to) return null;
  return (parseDateTime(g.to, 'to').getTime() - parseDateTime(g.from, 'from').getTime()) / 3_600_000;
}

/** Start of the grain bucket containing `instant`: the hour, the day, or the Monday of the week. */
export function bucketStart(instant: string, grain: Grain): string {
  if (grain === 'hour') return `${instant.slice(0, 13)}:00:00`;
  if (grain === 'day') return `${instant.slice(0, 10)}T00:00:00`;
  const midnight = parseDateTime(`${instant.slice(0, 10)}T00:00:00`, 'day');
  const mondayOffset = (midnight.getUTCDay() + 6) % 7;
  return formatDateTime(new Date(midnight.getTime() - mondayOffset * 86_400_000));
}

/** `09-25 09:00`: month, day and minute of a wall-clock instant, for callers displaying time of day. */
export const periodShort = (instant: string): string => instant.replace('T', ' ').slice(5, 16);

/** Length of a period for display: `24h` below two days, `7d`/`7일` from two days on. */
export function periodSpan(hours: number, lang: 'ko' | 'en'): string {
  return hours >= 48 ? `${Math.round(hours / 24)}${lang === 'ko' ? '일' : 'd'}` : `${hours}h`;
}

const HOURS_PER_DAY = 24;
const MIDNIGHT = 'T00:00:00';

/** Project a stored period into inclusive calendar inputs without changing its wire values. */
export function periodDates({ from, to }: { from: string | null; to: string | null }): { start: string; end: string } {
  const lastDay = to?.endsWith(MIDNIGHT) ? shift(to, -HOURS_PER_DAY) : to;
  return { start: from?.slice(0, 10) ?? '', end: lastDay?.slice(0, 10) ?? '' };
}

/** Convert inclusive calendar inputs to a half-open midnight range. Invalid inputs yield null. */
export function periodFromDates({ start, end }: { start: string; end: string }): { from: string; to: string } | null {
  const from = start + MIDNIGHT;
  const lastDay = end + MIDNIGHT;
  if (!isWallClock(from) || !isWallClock(lastDay) || from > lastDay) return null;
  const to = shift(lastDay, HOURS_PER_DAY);
  return isWallClock(to) ? { from, to } : null;
}

const MONTH_DAY = /^\d{2}-\d{2}$/;
const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The whole days a day-axis range names (`MM-DD` or `YYYY-MM-DD`, both ends included) as a half-open period inside `applied`.
 * A label without a year takes it from the applied period. Null when an end is no day, is not wholly inside, or the range is reversed.
 */
export function periodFromDayRange(days: { from: string; to: string }, applied: { from: string | null; to: string | null }): { from: string; to: string } | null {
  const { from: first, to: last } = applied;
  if (!first || !last) return null;
  const resolveDay = (label: string) => {
    let dates: string[] = [];
    if (FULL_DATE.test(label)) dates = [label];
    // The applied start year first: a period over New Year holds days of its end year too.
    else if (MONTH_DAY.test(label)) dates = [...new Set([first.slice(0, 4), last.slice(0, 4)])].map(year => `${year}-${label}`);
    for (const date of dates) {
      const day = periodFromDates({ start: date, end: date });
      if (day && first <= day.from && day.to <= last) return day;
    }
    return null;
  };
  const start = resolveDay(days.from);
  const end = resolveDay(days.to);
  return start && end && start.from < end.to ? { from: start.from, to: end.to } : null;
}

/**
 * A time-axis range (wall clocks) as a period inside `applied`; an open end of `applied` bounds nothing. Null when an end is no wall clock,
 * the range is empty or reversed, or it reaches outside: a chart's first bucket can start before the period it was queried for.
 */
export function periodFromTimeRange(range: { from: string; to: string }, applied: { from: string | null; to: string | null }): { from: string; to: string } | null {
  const [from, to] = [wallClockEpochMs(range.from), wallClockEpochMs(range.to)];
  if (from === null || to === null || from >= to) return null;
  const [first, last] = [applied.from, applied.to].map(end => (end === null ? null : wallClockEpochMs(end)));
  return (first == null || first <= from) && (last == null || to <= last) ? { from: range.from, to: range.to } : null;
}

export type CalendarPeriodPreset = 'today' | 'yesterday' | 'last7Days' | 'lastWeek' | 'lastMonth';

const DAYS_PER_WEEK = 7;

/** Calendar ranges come from the anchor's date and use half-open midnight boundaries (weeks run Monday–Sunday). */
export function calendarPeriod(anchor: string | null, preset: CalendarPeriodPreset): { from: string; to: string } | null {
  if (anchor === null || !isWallClock(anchor)) return null;
  const midnight = anchor.slice(0, 10) + MIDNIGHT;
  if (preset === 'lastWeek') {
    const thisWeekMonday = bucketStart(midnight, 'week');
    if (!isWallClock(thisWeekMonday)) return null;
    const lastWeekMonday = shift(thisWeekMonday, -DAYS_PER_WEEK * HOURS_PER_DAY);
    return isWallClock(lastWeekMonday) ? { from: lastWeekMonday, to: thisWeekMonday } : null;
  }
  if (preset === 'lastMonth') {
    const monthStart = (wall: string) => `${wall.slice(0, 7)}-01${MIDNIGHT}`;
    const to = monthStart(midnight);
    const from = monthStart(shift(to, -HOURS_PER_DAY));
    return isWallClock(from) ? { from, to } : null;
  }
  const startOffset = { today: 0, yesterday: -1, last7Days: -6 }[preset];
  const start = shift(midnight, startOffset * HOURS_PER_DAY);
  const end = preset === 'yesterday' ? start : midnight;
  if (!isWallClock(start)) return null;
  return periodFromDates({ start: start.slice(0, 10), end: end.slice(0, 10) });
}

/**
 * Length of a period for display, in hours and never in days (#5059): `24시간`, `168시간`, `1시간 30분`, `45분`, and seconds only when there are
 * some; English `24h`, `1h 30m`. Takes two wall clocks, or a length in seconds, of which a fraction is dropped. Null when there is no length to
 * show: an open, empty or reversed range, less than one whole second, or seconds that are not a finite number. Another rule than `periodSpan` (a relative period) and the charts' `formatDurationMs`.
 */
export function formatPeriodLength(range: { from: string | null; to: string | null } | { seconds: number }, lang: 'ko' | 'en'): string | null {
  let seconds = 'seconds' in range ? range.seconds : Number.NaN;
  if (!('seconds' in range) && range.from !== null && range.to !== null) {
    // The parser stores naive calendar digits on the UTC axis; the difference of the two is the length.
    seconds = (parseDateTime(range.to, 'to').getTime() - parseDateTime(range.from, 'from').getTime()) / 1_000;
  }
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const whole = Math.floor(seconds);
  const [hours, minutes, rest] = [Math.floor(whole / 3_600), Math.floor(whole / 60) % 60, whole % 60];
  const part = (value: number, ko: string, en: string) => (value > 0 ? `${value}${lang === 'ko' ? ko : en}` : '');
  return [part(hours, '시간', 'h'), part(minutes, '분', 'm'), part(rest, '초', 's')].filter(Boolean).join(' ') || null;
}

/**
 * A period as the person chose it (#5059). Whole days, midnight at both ends, are the calendar summary showing the last included day,
 * e.g. `2026-09-19 → 2026-09-25 (7일)` (06 §6.3): each end is the calendar date `YYYY-MM-DD` — the date part of `formatWallClock` — so different
 * years never read alike (#4386). Any other range is `formatExactPeriod` with its length in hours (`2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)`);
 * an open end is `—` and has no length, with an end at midnight after an open start showing the last included day (`— → 2026-09-30`), and no
 * non-midnight date is rounded up. `short` leaves the year and the length out, for a label whose full text is one step away.
 */
export function formatPeriod(from: string | null, to: string | null, lang: 'ko' | 'en', { short = false }: { short?: boolean } = {}): string {
  if (from !== null && to !== null && from.endsWith(MIDNIGHT) && to.endsWith(MIDNIGHT)) {
    // The parser stores naive calendar digits on the UTC axis; keep display arithmetic on that axis.
    const start = parseDateTime(from, 'from');
    const end = parseDateTime(to, 'to');
    start.setUTCHours(0, 0, 0, 0);
    const days = (end.getTime() - start.getTime()) / (HOURS_PER_DAY * 3_600_000);
    const span = days > 0 && !short ? ` (${days}${lang === 'ko' ? '일' : 'd'})` : '';
    if (days > 0) end.setUTCDate(end.getUTCDate() - 1);
    const dateLabel = (date: Date) => {
      const year = String(date.getUTCFullYear()).padStart(4, '0');
      const month = String(date.getUTCMonth() + 1).padStart(2, '0');
      const day = String(date.getUTCDate()).padStart(2, '0');
      return short ? `${month}-${day}` : `${year}-${month}-${day}`;
    };
    return `${dateLabel(start)} → ${dateLabel(end)}${span}`;
  }
  if (from !== null && to !== null) {
    const range = formatExactPeriod(from, to, lang, { short });
    const length = short ? null : formatPeriodLength({ from, to }, lang);
    return length === null ? range : `${range} (${length})`;
  }
  // An open end shows its hours when it is not midnight; a midnight end after an open start is the half-open upper bound, so show the last included day.
  const openEnd = (value: string | null, exclusive: boolean) => {
    if (value === null) return '—';
    const clock = formatWallClock(value, 'minute');
    const shown = value.endsWith(MIDNIGHT) ? (exclusive ? shift(value, -HOURS_PER_DAY) : clock).slice(0, 10) : clock;
    return short ? shown.slice(5) : shown;
  };
  return `${openEnd(from, false)} → ${openEnd(to, true)}`;
}

/**
 * A period with its hours: whole days as `formatPeriod`, a shorter range as `2026-09-24 07:00~22:00`, over midnight with both dates.
 * `precision: 'second'` keeps the seconds, to tell apart two ranges of the same minutes.
 * `short` leaves the year and the number of days out, for a label whose full text is one step away.
 */
export function formatExactPeriod(from: string, to: string, lang: 'ko' | 'en', { short = false, precision = 'minute' }: { short?: boolean; precision?: 'minute' | 'second' } = {}): string {
  const days = from.endsWith(MIDNIGHT) && to.endsWith(MIDNIGHT) && from < to;
  if (days && !short) return formatPeriod(from, to, lang);
  const cut = (value: string) => (short ? value.slice(5) : value);
  if (days) {
    const [first, last] = [from.slice(0, 10), shift(to, -HOURS_PER_DAY).slice(0, 10)];
    return first === last ? cut(first) : `${cut(first)} → ${cut(last)}`;
  }
  const [start, end] = [formatWallClock(from, precision), formatWallClock(to, precision)];
  return start.slice(0, 10) === end.slice(0, 10) ? `${cut(start)}~${end.slice(11)}` : `${cut(start)} ~ ${cut(end)}`;
}

/** Length of one side of a before/after comparison: whole `hours`, or whole `days` (1 day = 24 h of wall-clock digits). Exactly one unit. */
export type PeriodLength = { hours: number; days?: never } | { days: number; hours?: never };
export interface BeforeAfterPeriods {
  /** `[at − before, at)`. */
  before: { from: string; to: string };
  /** `[at, at + after)`, cut at `options.until`; null when nothing at or after `at` is queryable. */
  after: { from: string; to: string } | null;
}

function lengthHours(length: PeriodLength, field: string): number {
  const { hours, days } = length as { hours?: number; days?: number };
  if ((hours === undefined) === (days === undefined)) throw new ContractError('invalid_time', `${field}: give exactly one of hours or days`, field);
  // Validate the chosen unit value before the ×24 conversion: `days: 0.5` is not a whole-day length even though its 12 h is.
  const chosen = hours ?? (days as number);
  if (!Number.isInteger(chosen) || chosen <= 0) throw new ContractError('invalid_time', `${field}: length must be a positive whole number of hours or days`, field);
  return hours ?? (days as number) * 24;
}

/** True only for a contract wall-clock value the time parser accepts: 19-char `YYYY-MM-DDTHH:mm:ss`, years 0100–9999. */
function isWallClock(value: string): boolean {
  try { parseDateTime(value, 'time'); return true; } catch { return false; }
}

/** Returns a computed boundary only when it is still a contract wall-clock value; arithmetic outside 0100–9999 is an error, never null or malformed text. */
function wallClock(value: string, field: string): string {
  if (!isWallClock(value)) throw new ContractError('invalid_time', `${field}: shift landed outside the supported wall-clock range 0100–9999`, field, value);
  return value;
}

/**
 * Two analysis periods around one reference time (chart.md §16 Compare, ADR-0106 decision 4). Domain-free: the reference may be an
 * action day, an equipment swap or a recipe change. Every value is a naive wall-clock `YYYY-MM-DDTHH:mm:ss` (06 §6.3) moved by
 * calendar digits only — no time zone, no `Date.now()`. The periods are half-open and adjacent; `at` belongs to the after period.
 * The after period is the analysis Context period (`global.from`/`to`); the before period is what the menu queries as Compare's
 * previous-period series. `options.until` (an exclusive wall-clock bound, normally the server `defaultRangeTo`) keeps the after
 * period from reaching into time that has not happened yet; it never changes the before period.
 */
export function beforeAfterPeriods(at: string, windows: { before: PeriodLength; after: PeriodLength }, options: { until?: string } = {}): BeforeAfterPeriods {
  parseDateTime(at, 'at');
  const before = lengthHours(windows.before, 'before');
  const after = lengthHours(windows.after, 'after');
  const afterTo = shift(at, after);
  let to = afterTo;
  if (options.until !== undefined) {
    parseDateTime(options.until, 'until');
    // Wall-clock text only orders like time inside 0100–9999; an `afterTo` past the upper end prints `+10000…` and string-compares
    // below `at`. It is later than every valid `until`, so cut it without the broken comparison.
    if (!isWallClock(afterTo) || options.until < to) to = options.until;
  }
  to = wallClock(to, 'after.to');
  return {
    before: { from: wallClock(shift(at, -before), 'before.from'), to: at },
    after: to > at ? { from: at, to } : null,
  };
}

/** Ordered range overlap against half-open query bounds `[queryFrom, queryTo)`; null query bounds are open. A range
 *  overlaps when it ends after the query start and starts before the query end; a point (`from === to`) overlaps when
 *  it lies inside the query, so a point at the query start is in and one at the query end is out. */
export function overlapsHalfOpen(from: number, to: number, queryFrom: number | null, queryTo: number | null): boolean {
  if (from > to) return false;
  const afterStart = queryFrom === null || (from === to ? from >= queryFrom : to > queryFrom);
  return afterStart && (queryTo === null || from < queryTo);
}
