import type { Equipment } from '../world';
import { formatDateTime, parseDateTime } from '@ap/contracts';

export const DATA_THROUGH = '2026-09-26T08:00:00';

export type JobSegment = {
  kind: 'XFR' | 'FNC' | 'PRC';
  module: string;
  slot: string;
  start: string;
  end: string;
  durationMin: number;
};

export type Job = {
  equipmentId: string;
  room: string;
  /** RecordSequence: opaque decimal string, unique per equipment, ascending with `startedAt`. Identity only. */
  anchor: string;
  /** Wall-clock start (`YYYY-MM-DDTHH:mm:ss`). Display, bucketing and ordering read this, never `anchor`. */
  startedAt: string;
  end: string;
  recipe: string;
  lotId: string;
  ppid: string;
  quality: 'unknown' | 'review';
  cycleMinV3: number;
  cycleMinV4: number;
  queueMin: number;
  dwellMin: number;
  occupiedMin: number;
  segments: JobSegment[];
};

const RECIPES = ['RCP-A', 'RCP-B', 'RCP-C', 'RCP-D'] as const;
const PPIDS = ['PPID-100', 'PPID-240', 'PPID-380'] as const;
const dayCache = new Map<string, Job[]>();

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function pad(n: number): string {
  return String(n).padStart(2, '0');
}
/** `value` plus whole seconds, as `YYYY-MM-DDTHH:mm:ss`. Callers keep the result at or before 9999-12-31T23:59:59; a later instant has no such form. */
function addSeconds(value: string, seconds: number): string {
  return formatDateTime(new Date(parseDateTime(value, 'startedAt').getTime() + seconds * 1000));
}

/** Linear interpolation, then 0.1 min. Both screens call this for cycle P50/P95. */
export function jobPercentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const value = lo === hi ? sorted[lo] : sorted[lo] * (hi - index) + sorted[hi] * (index - lo);
  return round1(value);
}

function segmentsFor(anchor: string, processMin: number, equipmentId: string): JobSegment[] {
  const total = Math.max(60, Math.round(processMin * 60));
  const xfr = Math.max(20, Math.round(total * 0.12));
  const fnc = Math.max(15, Math.round(total * 0.08));
  const prc = Math.max(20, total - xfr - fnc);
  const moduleA = `MD-${(fnv(equipmentId) % 3) + 1}`;
  const slot = `SL-${(fnv(anchor) % 2) + 1}`;
  let cursor = anchor;
  const out: JobSegment[] = [];
  for (const piece of [
    { kind: 'XFR' as const, seconds: xfr },
    { kind: 'FNC' as const, seconds: fnc },
    { kind: 'PRC' as const, seconds: prc },
  ]) {
    const end = addSeconds(cursor, piece.seconds);
    out.push({ kind: piece.kind, module: moduleA, slot, start: cursor, end, durationMin: round1(piece.seconds / 60) });
    cursor = end;
  }
  return out;
}

const SHIFT_BOUNDARY_HOURS = new Set([6, 14, 22]);
const MAINTENANCE_HOURS = new Set([2, 3]);
const PEAK_HOURS = new Set([10, 11, 17, 18, 19, 20]);

/** Seeded per-hour job count: shift-boundary dips, a maintenance window on ~70% of equipment, and mild noise (day sum ≤ 70 < MAX_RANK). */
function hourlyJobCount(equipment: Equipment, day: string, hour: number): number {
  const rnd = lcg(fnv(`${equipment.equipmentId}|${day}|${hour}|count`));
  const base = 2.3 + (fnv(equipment.equipmentId) % 3) * 0.35;
  const inMaintenance = MAINTENANCE_HOURS.has(hour) && (fnv(`${equipment.equipmentId}|${day}|maint`) % 10) < 7;
  let expected: number;
  if (inMaintenance) {
    expected = 0.08;
  } else if (SHIFT_BOUNDARY_HOURS.has(hour)) {
    expected = base * 0.36;
  } else {
    const diurnal = PEAK_HOURS.has(hour) ? 1.15 : hour < 6 ? 0.9 : 1.0;
    expected = base * diurnal + (rnd() - 0.5) * 0.7;
  }
  const floor = Math.floor(expected);
  const count = floor + (rnd() < expected - floor ? 1 : 0);
  const cap = SHIFT_BOUNDARY_HOURS.has(hour) ? 1 : MAINTENANCE_HOURS.has(hour) ? 2 : PEAK_HOURS.has(hour) ? 4 : 3;
  return Math.max(0, Math.min(cap, count));
}

const LAST_INSTANT_MS = Date.UTC(9999, 11, 31, 23, 59, 59);

/** Hourly varied synthetic jobs per equipment and calendar day (cached). A job whose end would pass the last representable instant is not emitted, so every emitted job keeps exact intervals; it still takes its rank, so its anchor stays missing instead of moving to a later job. */
export function jobsForEquipmentDay(equipment: Equipment, day: string): Job[] {
  const key = `${equipment.equipmentId}|${day}`;
  const hit = dayCache.get(key);
  if (hit) return hit;
  const jobs: Job[] = [];
  const overflow = new Set<Job>();
  for (let hour = 0; hour < 24; hour++) {
    const perHour = hourlyJobCount(equipment, day, hour);
    for (let j = 0; j < perHour; j++) {
      const rnd = lcg(fnv(`${equipment.equipmentId}|${day}|${hour}|${j}`));
      const startedAt = `${day}T${pad(hour)}:${pad(Math.floor(rnd() * 60))}:${pad(Math.floor(rnd() * 60))}`;
      const queueMin = round1(2 + rnd() * 6);
      const processMin = round1(18 + rnd() * 30 + (rnd() < 0.08 ? 20 + rnd() * 30 : 0));
      const endSeconds = Math.round((processMin + queueMin) * 60);
      const pastLastInstant = parseDateTime(startedAt, 'startedAt').getTime() + endSeconds * 1000 > LAST_INSTANT_MS;
      const segments = pastLastInstant ? [] : segmentsFor(startedAt, processMin, equipment.equipmentId);
      const job: Job = {
        equipmentId: equipment.equipmentId,
        room: equipment.room,
        anchor: '',
        startedAt,
        end: pastLastInstant ? startedAt : addSeconds(startedAt, endSeconds),
        recipe: RECIPES[Math.floor(rnd() * RECIPES.length)],
        lotId: `LOT-${day.replace(/-/g, '')}-${equipment.equipmentId}-${hour}-${j + 1}`,
        ppid: PPIDS[Math.floor(rnd() * PPIDS.length)],
        quality: rnd() < 0.15 ? 'review' : 'unknown',
        cycleMinV3: processMin,
        cycleMinV4: round1(processMin + queueMin),
        queueMin,
        dwellMin: queueMin,
        occupiedMin: Math.min(processMin, Math.floor(60 / perHour)),
        segments,
      };
      jobs.push(job);
      if (pastLastInstant) overflow.add(job);
    }
  }
  // Sequence by start time on a sorted copy; the generated order and seeds stay as they were.
  const base = dayNumber(day) * 1000;
  [...jobs]
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
    .forEach((job, index) => { job.anchor = String(base + index + 1); });
  const emitted = overflow.size ? jobs.filter(job => !overflow.has(job)) : jobs;
  dayCache.set(key, emitted);
  return emitted;
}

function utcMs(year: number, month: number, day: number): number {
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear does not.
  const t = new Date(0);
  t.setUTCFullYear(year, month - 1, day);
  return t.getTime();
}

const DAY_MS = 86_400_000;
const SEQUENCE_EPOCH_MS = utcMs(1, 1, 1);
const MAX_SEQUENCE_DAY = Math.round((utcMs(9999, 12, 31) - SEQUENCE_EPOCH_MS) / DAY_MS);
const MAX_RANK = 72;

/** Whole days from the fixed epoch 0001-01-01, so every date the period contract accepts (years 0100-9999; `parseDateTime` rejects 0001-0099) is nonnegative. */
function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Math.round((utcMs(y, m, d) - SEQUENCE_EPOCH_MS) / DAY_MS);
}

/** The job of `equipment` with RecordSequence `anchor` (`dayNumber * 1000 + rank`, rank 1..72), or null when none has it. Never throws. */
export function findJobByAnchor(equipment: Equipment, anchor: string): Job | null {
  if (!/^[1-9][0-9]{0,18}$/.test(anchor)) return null;
  const value = BigInt(anchor) - 1n;
  const days = value / 1000n;
  const rank = value % 1000n + 1n;
  if (rank > BigInt(MAX_RANK) || days > BigInt(MAX_SEQUENCE_DAY)) return null;
  const at = new Date(SEQUENCE_EPOCH_MS + Number(days) * DAY_MS);
  const date = `${String(at.getUTCFullYear()).padStart(4, '0')}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
  try {
    return jobsForEquipmentDay(equipment, date).find((job) => job.anchor === anchor) ?? null;
  } catch {
    // parseDateTime rejects years 0001-0099 (Date.UTC maps them to 19xx), so no job can exist on such a day.
    return null;
  }
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  let cursor = from.slice(0, 10);
  const last = to.slice(0, 10);
  while (cursor <= last && days.length < 400) {
    days.push(cursor);
    // 9999-12-31 has no next `YYYY-MM-DD` day.
    if (cursor === '9999-12-31') break;
    const next = new Date(parseDateTime(`${cursor}T00:00:00`, 'day').getTime() + 86_400_000);
    cursor = formatDateTime(next).slice(0, 10);
  }
  return days;
}

/** Completed jobs in [from, to) whose start is before DATA_THROUGH. */
export function jobsInPeriod(equipment: Equipment[], from: string, to: string): Job[] {
  const out: Job[] = [];
  for (const equipmentRow of equipment) {
    for (const day of eachDay(from, to)) {
      for (const job of jobsForEquipmentDay(equipmentRow, day)) {
        if (job.startedAt >= from && job.startedAt < to && job.startedAt < DATA_THROUGH) out.push(job);
      }
    }
  }
  return out;
}

/** Shared cycle_time definition text used by sample consumers; v3 excludes queue wait and v4 includes it. */
export const CYCLE_TIME_VERSION_DEFINITIONS = {
  '3': { ko: 'PRC 구간만, 큐 대기 제외', en: 'Process interval only, queue wait excluded' },
  '4': { ko: 'PRC 구간과 큐 대기 포함', en: 'Process interval plus queue wait included' },
} as const;

export function cycleMinutes(job: Job, version: string): number {
  return version === '4' ? job.cycleMinV4 : job.cycleMinV3;
}

/** Hours strictly before DATA_THROUGH that overlap [from, to). */
export function observableHours(from: string, to: string): number {
  const start = parseDateTime(from, 'from').getTime();
  const end = Math.min(parseDateTime(to, 'to').getTime(), parseDateTime(DATA_THROUGH, 'through').getTime());
  if (end <= start) return 0;
  return (end - start) / 3_600_000;
}
