/**
 * Synthetic wafer story over the measuring equipment (`PHOTO0108`) bars (#4934, #4922).
 * Ordinary equipment generates its own wafer story in `ordinaryStory.ts`; this module traces only
 * the dense pool-mode measuring equipment without altering its bars.
 */
import {
  splitMccChunks,
  type MccBarRow,
  type MccVisitMotionRow,
  type MccWaferLinkRow,
  type MccWaferVisitRow,
  type MccWaferVisitState,
} from '../endpoints';
import { mccSeed } from './version';

export type MccWaferSource = {
  /** Rows of `[from, to)` as `mcc.bars` answers them, carried rows included. */
  readonly generateBars: (equipment: string, from: number, to: number) => readonly MccBarRow[];
  /** Length of one lock cycle in ms. */
  readonly lockCycleMs: number;
  /** Measuring equipment uses traced pool mode; ordinary equipment generates its own story. */
  readonly usesPool: (equipment: string) => boolean;
};

/** A wafer delivered this many lock cycles before a retrieval is no longer traced, so the history a bar sees does not grow with the read window. */
const TRACE_CYCLES = 18;
/** Wafers of one pool cycle on the measuring equipment. */
const POOL_SIZE = 16;
/** Lock cycles around the start of a read that name each lock and its timing. */
const TIMING_CYCLES = 8;

type Trip = { chamber: string; out: number; arrive: number; back: number | null; leave: number | null };
type Wafer = { cycle: number; lock: string; index: number; enteredAt: number; trips: Trip[] };
type Transfer = { bar: MccBarRow; chamber: string; delivery: boolean; cycle: number; wafer: Wafer | null };
type Timing = { offsetMs: number; ventEndMs: number };
type Robot = { id: string; lock: string; timing: Timing; transfers: Transfer[]; lots: Map<number, Wafer[]> };
type ChamberEvent = { t: number; arrival: boolean; wafer: Wafer | null; cycle: number };
type Story = {
  cycleMs: number;
  robots: Robot[];
  byLock: Map<string, Robot>;
  byChamber: Map<string, Robot[]>;
  byBar: Map<string, Transfer>;
  chamberEvents: Map<string, ChamberEvent[]>;
};

const isBar = (row: MccBarRow): boolean => row.type === 'bar' && row.moduleId !== null;
const isTransfer = (row: MccBarRow): boolean => isBar(row) && row.fromId !== null && row.toId !== null;
const hex = (seed: number, width: number): string => (seed >>> 0).toString(16).padStart(width, '0').toUpperCase();
const pick = (key: string, modulus: number): number => mccSeed(key) % modulus;
const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compareNullableId = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : compareCodeUnits(a, b));

/** Vent end of the lock cycle that holds `time`, or of the next one once this cycle's Vent is over. */
function ventEndAfter(time: number, timing: Timing, cycleMs: number): number {
  const start = Math.floor((time - timing.offsetMs) / cycleMs) * cycleMs + timing.offsetMs + timing.ventEndMs;
  return start >= time ? start : start + cycleMs;
}

function tracePoolRobot(id: string, rows: readonly MccBarRow[], lock: string, timing: Timing, cycleMs: number): Robot {
  const cycleStart = (cycle: number): number => cycle * cycleMs + timing.offsetMs;
  const cycleOf = (time: number): number => Math.floor((time - timing.offsetMs) / cycleMs);
  const chambers = new Map<string, { wafer: Wafer; cycle: number }>();
  const lots = new Map<number, Wafer[]>();
  const availableByCycle = new Map<number, Wafer[]>();
  const out: Transfer[] = new Array(rows.length);
  const done = new Uint8Array(rows.length);

  const poolFor = (cycle: number): Wafer[] => {
    let available = availableByCycle.get(cycle);
    if (!available) {
      const start = cycleStart(cycle);
      const created: Wafer[] = Array.from({ length: POOL_SIZE }, (_, index) => ({
        cycle, lock, index, enteredAt: start, trips: [],
      }));
      lots.set(cycle, created);
      available = [...created];
      availableByCycle.set(cycle, available);
    }
    return available;
  };

  const retrieve = (i: number, chamber: string, cycle: number): void => {
    done[i] = 1;
    const row = rows[i]!;
    const resident = chambers.get(chamber);
    let wafer: Wafer | null = null;
    if (resident) {
      chambers.delete(chamber);
      wafer = resident.wafer;
      const lastTrip = wafer.trips[wafer.trips.length - 1]!;
      lastTrip.leave = row.start;
      lastTrip.back = row.end;
      if (wafer.cycle === cycle && row.end < cycleStart(cycle) + timing.ventEndMs) poolFor(cycle).push(wafer);
    }
    out[i] = { bar: row, chamber, delivery: false, cycle, wafer };
  };
  const deliver = (i: number, chamber: string, cycle: number): void => {
    done[i] = 1;
    const row = rows[i]!;
    let wafer: Wafer | null = null;
    if (!chambers.has(chamber) && row.start < cycleStart(cycle) + timing.ventEndMs) {
      wafer = poolFor(cycle).shift() ?? null;
    }
    if (wafer) {
      wafer.trips.push({ chamber, out: row.start, arrive: row.end, back: null, leave: null });
      chambers.set(chamber, { wafer, cycle });
    }
    out[i] = { bar: row, chamber, delivery: true, cycle, wafer };
  };

  for (let i = 0; i < rows.length; i++) {
    if (done[i]) continue;
    const row = rows[i]!;
    const cycle = cycleOf(row.start);
    for (const [chamber, resident] of chambers) if (resident.cycle < cycle - TRACE_CYCLES) chambers.delete(chamber);
    const chamber = (row.fromId === lock ? row.toId : row.fromId)!;
    if (row.fromId !== lock) {
      retrieve(i, chamber, cycle);
      continue;
    }
    for (let j = i + 1; j < rows.length && rows[j]!.start < row.end; j++) {
      if (!done[j] && rows[j]!.fromId !== lock && rows[j]!.fromId === chamber) retrieve(j, chamber, cycleOf(rows[j]!.start));
    }
    deliver(i, chamber, cycle);
  }
  return { id, lock, timing, transfers: out, lots };
}

/** Traces every robot over the lock cycles around `[from, to)` for the measuring equipment. */
function trace(equipment: string, from: number, to: number, source: MccWaferSource): Story {
  const cycleMs = source.lockCycleMs;
  const around = source.generateBars(equipment, from - TIMING_CYCLES * cycleMs, from + TIMING_CYCLES * cycleMs);
  const timing = new Map<string, Timing>();
  for (const row of around) {
    if (!isBar(row) || row.motion !== 'Pumping' || timing.has(row.moduleId!)) continue;
    const lock = row.moduleId!;
    const vent = around.find(candidate => isBar(candidate) && candidate.moduleId === lock && candidate.motion === 'Vent');
    if (!vent) throw new Error(`MCC wafer story: lock ${lock} has no Vent within ${TIMING_CYCLES} cycles`);
    const offsetMs = ((row.start % cycleMs) + cycleMs) % cycleMs;
    const ventCycleStart = Math.floor((vent.start - offsetMs) / cycleMs) * cycleMs + offsetMs;
    timing.set(lock, { offsetMs, ventEndMs: vent.end - ventCycleStart });
  }
  let traceFrom = Infinity;
  let traceTo = -Infinity;
  for (const { offsetMs } of timing.values()) {
    traceFrom = Math.min(traceFrom, (Math.floor((from - offsetMs) / cycleMs) - TRACE_CYCLES) * cycleMs + offsetMs);
    traceTo = Math.max(traceTo, (Math.floor((to - 1 - offsetMs) / cycleMs) + TRACE_CYCLES + 1) * cycleMs + offsetMs);
  }
  const rows = new Map<string, MccBarRow[]>();
  for (const window of splitMccChunks(traceFrom, traceTo)) {
    for (const row of source.generateBars(equipment, window.fromMs, window.toMs)) {
      if (!isTransfer(row) || row.start < window.fromMs) continue;
      const robotRows = rows.get(row.moduleId!);
      if (robotRows) robotRows.push(row);
      else rows.set(row.moduleId!, [row]);
    }
  }
  const story: Story = { cycleMs, robots: [], byLock: new Map(), byChamber: new Map(), byBar: new Map(), chamberEvents: new Map() };
  for (const [id, robotRows] of rows) {
    const first = robotRows[0]!;
    const lock = timing.has(first.fromId!) ? first.fromId! : first.toId!;
    const robot = tracePoolRobot(id, robotRows, lock, timing.get(lock)!, cycleMs);
    story.robots.push(robot);
    story.byLock.set(lock, robot);
    for (const transfer of robot.transfers) {
      story.byBar.set(transfer.bar.id!, transfer);
      const servers = story.byChamber.get(transfer.chamber);
      if (servers) {
        if (!servers.includes(robot)) servers.push(robot);
      } else {
        story.byChamber.set(transfer.chamber, [robot]);
      }
    }
  }
  return story;
}

function after(events: readonly ChamberEvent[], time: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (events[middle]!.t <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

function chamberEvents(story: Story, robot: Robot, chamber: string): readonly ChamberEvent[] {
  const key = `${robot.id}>${chamber}`;
  let events = story.chamberEvents.get(key);
  if (events) return events;
  events = [];
  for (const transfer of robot.transfers) {
    if (transfer.chamber !== chamber) continue;
    events.push(transfer.delivery
      ? { t: transfer.bar.end, arrival: true, wafer: transfer.wafer, cycle: transfer.cycle }
      : { t: transfer.bar.start, arrival: false, wafer: transfer.wafer, cycle: transfer.cycle });
  }
  events.sort((a, b) => a.t - b.t);
  story.chamberEvents.set(key, events);
  return events;
}

function residentThroughout(events: readonly ChamberEvent[], from: number, to: number, cycle: number): { wafer: Wafer | null; unclear: boolean } {
  let arrival = -1;
  for (let i = after(events, from) - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.arrival && event.wafer !== null && event.cycle >= cycle - TRACE_CYCLES) {
      arrival = i;
      break;
    }
  }
  let wafer = arrival < 0 ? null : events[arrival]!.wafer;
  if (arrival >= 0 && wafer !== null) {
    for (let i = arrival + 1; i < events.length && events[i]!.t <= from; i++) {
      if (!events[i]!.arrival && events[i]!.wafer === wafer) {
        wafer = null;
        break;
      }
    }
  }
  for (let i = after(events, from); i < events.length && events[i]!.t <= to; i++) {
    const event = events[i]!;
    if (event.arrival || (wafer !== null && event.wafer === wafer)) return { wafer: null, unclear: true };
  }
  return { wafer, unclear: false };
}

function inLockThroughout(wafer: Wafer, timing: Timing, cycleMs: number, from: number, to: number): boolean {
  let since = wafer.enteredAt;
  for (const trip of wafer.trips) {
    if (since <= from && trip.out >= to) return true;
    if (trip.back === null) return false;
    since = trip.back;
  }
  return since <= from && ventEndAfter(since, timing, cycleMs) >= to;
}

const visitIdOf = (equipment: string, wafer: Wafer): string => `${equipment}:${wafer.lock}:C${wafer.cycle}:W${wafer.index}`;

function linkRows(story: Story, equipment: string, bar: MccBarRow): MccWaferLinkRow[] {
  const barId = bar.id!;
  const ofWafer = (wafer: Wafer): MccWaferLinkRow => ({ barId, state: 'wafer', visitId: visitIdOf(equipment, wafer) });
  const unknown = (): MccWaferLinkRow => ({ barId, state: 'unknown', visitId: null });
  if (bar.fromId !== null && bar.toId !== null) {
    const wafer = story.byBar.get(barId)?.wafer;
    return [wafer ? ofWafer(wafer) : unknown()];
  }
  const lockRobot = story.byLock.get(bar.moduleId!);
  if (lockRobot) {
    const cycle = Math.floor((bar.start - lockRobot.timing.offsetMs) / story.cycleMs);
    const inLock: Wafer[] = [];
    for (let c = cycle - TRACE_CYCLES; c <= cycle; c++) {
      const lot = lockRobot.lots.get(c);
      if (!lot) continue;
      for (const wafer of lot) {
        if (inLockThroughout(wafer, lockRobot.timing, story.cycleMs, bar.start, bar.end)) inLock.push(wafer);
      }
    }
    return inLock.length > 0 ? inLock.map(ofWafer) : [{ barId, state: 'none', visitId: null }];
  }
  const servers = story.byChamber.get(bar.moduleId!);
  if (!servers) return [unknown()];
  const wafers = new Set<Wafer>();
  for (const robot of servers) {
    const cycle = Math.floor((bar.start - robot.timing.offsetMs) / story.cycleMs);
    const resident = residentThroughout(chamberEvents(story, robot, bar.moduleId!), bar.start, bar.end, cycle);
    if (resident.unclear) return [unknown()];
    if (resident.wafer !== null) wafers.add(resident.wafer);
  }
  if (pick(`${equipment}|${barId}`, 64) === 0) return [unknown()];
  return wafers.size > 0 ? [...wafers].map(ofWafer) : [{ barId, state: 'none', visitId: null }];
}

function buildPoolVisitRow(
  equipment: string,
  wafer: Wafer,
  robot: Robot,
  cycleMs: number,
  period: { from: number; to: number } | null,
): { row: MccWaferVisitRow; leftAt: number | null } {
  const back = wafer.trips.at(-1)?.back;
  const leftAt = wafer.trips.length === 0 ? ventEndAfter(wafer.enteredAt, robot.timing, cycleMs)
    : back === undefined || back === null ? null : ventEndAfter(back, robot.timing, cycleMs);
  const key = `${equipment}|${wafer.cycle}|${wafer.lock}|${wafer.index}`;
  const lotCycle = ((wafer.cycle % 11) + 11) % 11 === 5 ? wafer.cycle - 4 : wafer.cycle;
  const enteredState: MccWaferVisitState = pick(`${key}|entry`, 29) === 0 ? 'unknown'
    : period !== null && wafer.enteredAt < period.from && pick(`${key}|entry-outside`, 2) === 0 ? 'outside' : 'known';
  const leftState: MccWaferVisitState = leftAt === null ? 'outside'
    : pick(`${key}|exit`, 31) === 0 ? 'unknown'
      : period !== null && leftAt > period.to && pick(`${key}|exit-outside`, 2) === 0 ? 'outside' : 'known';
  return {
    leftAt,
    row: {
      visitId: visitIdOf(equipment, wafer),
      waferName: pick(`${key}|name`, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lotCycle}|${wafer.index}`), 6)}`,
      lotId: pick(`${key}|lot`, 37) === 0 ? null : `LOT-${hex(mccSeed(`${equipment}|${lotCycle}`), 8)}`,
      enteredAt: enteredState === 'known' ? wafer.enteredAt : null,
      enteredState,
      leftAt: leftState === 'known' ? leftAt : null,
      leftState,
    },
  };
}

/** Link rows of every `bar` row in `[from, to)` for the measuring equipment, by `barId` then `visitId`. */
export function generatePoolWaferLinks(equipment: string, from: number, to: number, source: MccWaferSource): MccWaferLinkRow[] {
  if (from >= to) return [];
  const story = trace(equipment, from, to, source);
  const rows: MccWaferLinkRow[] = [];
  for (const bar of source.generateBars(equipment, from, to)) if (isBar(bar)) rows.push(...linkRows(story, equipment, bar));
  return rows.sort((a, b) => compareCodeUnits(a.barId, b.barId) || compareCodeUnits(a.visitId ?? '', b.visitId ?? ''));
}

/** Every visit that was inside the measuring equipment during `[from, to)`, by entry time then `visitId`. */
export function generatePoolWaferVisits(equipment: string, from: number, to: number, source: MccWaferSource): MccWaferVisitRow[] {
  if (from >= to) return [];
  const story = trace(equipment, from, to, source);
  const rows: MccWaferVisitRow[] = [];
  for (const robot of story.robots) {
    for (const lot of robot.lots.values()) {
      for (const wafer of lot) {
        const { row, leftAt } = buildPoolVisitRow(equipment, wafer, robot, story.cycleMs, { from, to });
        if (!(wafer.enteredAt < to && (leftAt === null || leftAt >= from))) continue;
        rows.push(row);
      }
    }
  }
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}

const POOL_VISIT_PATTERN = /^([^:]+):(LL[1-4]):C(-?\d+):W(\d+)$/;

function parsePoolVisitId(equipment: string, visitId: string): { lock: string; cycle: number; index: number } | null {
  const match = POOL_VISIT_PATTERN.exec(visitId);
  if (!match) return null;
  const [, eq, lock, cycleStr, idxStr] = match;
  if (eq !== equipment) return null;
  const cycle = Number(cycleStr);
  const index = Number(idxStr);
  if (!Number.isSafeInteger(cycle) || !Number.isInteger(index) || index < 0 || index >= POOL_SIZE) return null;
  return { lock: lock!, cycle, index };
}

/** Lot visits of one pool cycle pass on the measuring equipment, or `[]` if not found on `equipment`. */
export function generatePoolLotVisits(equipment: string, visitId: string, source: MccWaferSource): MccWaferVisitRow[] {
  const parsed = parsePoolVisitId(equipment, visitId);
  if (!parsed) return [];
  const center = parsed.cycle * source.lockCycleMs;
  const story = trace(equipment, center, center + source.lockCycleMs, source);
  const robot = story.byLock.get(parsed.lock);
  const lot = robot?.lots.get(parsed.cycle);
  const asked = lot?.[parsed.index];
  if (!robot || !lot || !asked) return [];
  const askedRow = buildPoolVisitRow(equipment, asked, robot, story.cycleMs, null).row;
  if (askedRow.lotId === null) return [askedRow];
  const rows = lot
    .map(w => buildPoolVisitRow(equipment, w, robot, story.cycleMs, null).row)
    .filter(r => r.lotId === askedRow.lotId);
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}

/**
 * Whole motions of requested visits on the measuring equipment.
 * Missing or cross-equipment visits are silently left out; shared `unlinked`/`gap`/`unknown` rows appear once with `visitId: null`.
 */
export function generatePoolVisitMotions(
  equipment: string,
  visitIds: readonly string[],
  source: MccWaferSource,
): MccVisitMotionRow[] {
  const parsedEntries: { visitId: string; lock: string; cycle: number; index: number }[] = [];
  for (const visitId of visitIds) {
    const p = parsePoolVisitId(equipment, visitId);
    if (p) parsedEntries.push({ visitId, ...p });
  }
  if (parsedEntries.length === 0) return [];
  let minCycle = Infinity;
  let maxCycle = -Infinity;
  for (const p of parsedEntries) {
    if (p.cycle < minCycle) minCycle = p.cycle;
    if (p.cycle > maxCycle) maxCycle = p.cycle;
  }
  const from = minCycle * source.lockCycleMs;
  const to = (maxCycle + 2) * source.lockCycleMs;
  const story = trace(equipment, from, to, source);

  const requested = new Map<string, { wafer: Wafer; leftAt: number }>();
  for (const p of parsedEntries) {
    const robot = story.byLock.get(p.lock);
    const wafer = robot?.lots.get(p.cycle)?.[p.index];
    if (!robot || !wafer) continue;
    const { leftAt } = buildPoolVisitRow(equipment, wafer, robot, story.cycleMs, null);
    requested.set(p.visitId, { wafer, leftAt: leftAt ?? to });
  }
  if (requested.size === 0) return [];

  let spanFrom = Infinity;
  let spanTo = -Infinity;
  for (const { wafer, leftAt } of requested.values()) {
    if (wafer.enteredAt < spanFrom) spanFrom = wafer.enteredAt;
    if (leftAt > spanTo) spanTo = leftAt;
  }

  const rows: MccVisitMotionRow[] = [];
  const namedModules = new Set<string>();
  const unlinkedCandidates: MccBarRow[] = [];
  const gapCandidates: MccBarRow[] = [];
  const seenBar = new Set<string>();
  const seenGap = new Set<string>();

  for (const chunk of splitMccChunks(spanFrom, spanTo)) {
    for (const bar of source.generateBars(equipment, chunk.fromMs, chunk.toMs)) {
      if (bar.type === 'bar' && bar.id !== null) {
        if (seenBar.has(bar.id)) continue;
        seenBar.add(bar.id);
        const links = linkRows(story, equipment, bar);
        if (links[0]?.state === 'wafer') {
          for (const link of links) {
            if (link.visitId !== null && requested.has(link.visitId)) {
              if (bar.moduleId !== null) namedModules.add(bar.moduleId);
              if (bar.fromId !== null) namedModules.add(bar.fromId);
              if (bar.toId !== null) namedModules.add(bar.toId);
              rows.push({
                visitId: link.visitId,
                type: 'bar',
                id: bar.id,
                start: bar.start,
                end: bar.end,
                moduleId: bar.moduleId,
                motion: bar.motion,
                fromId: bar.fromId,
                toId: bar.toId,
              });
            }
          }
        } else if (links[0]?.state === 'unknown' && bar.start < spanTo && bar.end > spanFrom) {
          unlinkedCandidates.push(bar);
        }
      } else if ((bar.type === 'gap' || bar.type === 'unknown') && bar.start < spanTo && bar.end > spanFrom) {
        const gKey = `${bar.type}\u0000${bar.moduleId ?? ''}\u0000${bar.start}\u0000${bar.end}`;
        if (!seenGap.has(gKey)) {
          seenGap.add(gKey);
          gapCandidates.push(bar);
        }
      }
    }
  }

  for (const bar of unlinkedCandidates) {
    const touches =
      (bar.moduleId !== null && namedModules.has(bar.moduleId)) ||
      (bar.fromId !== null && namedModules.has(bar.fromId)) ||
      (bar.toId !== null && namedModules.has(bar.toId));
    if (touches) {
      rows.push({
        visitId: null,
        type: 'unlinked',
        id: bar.id,
        start: bar.start,
        end: bar.end,
        moduleId: bar.moduleId,
        motion: bar.motion,
        fromId: bar.fromId,
        toId: bar.toId,
      });
    }
  }

  for (const bar of gapCandidates) {
    if (bar.moduleId === null || namedModules.has(bar.moduleId)) {
      rows.push({
        visitId: null,
        type: bar.type as 'gap' | 'unknown',
        id: null,
        start: bar.start,
        end: bar.end,
        moduleId: bar.moduleId,
        motion: null,
        fromId: null,
        toId: null,
      });
    }
  }

  return rows.sort(
    (a, b) => a.start - b.start || compareNullableId(a.id, b.id) || compareNullableId(a.visitId, b.visitId),
  );
}
