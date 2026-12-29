/**
 * Synthetic wafer story over the MCC bars (#4934). Every lock cycle brings a Lot in at Pumping; a robot's delivery from the lock carries a wafer of
 * that Lot into a chamber, its retrieval brings the chamber's wafer back, and Vent takes every wafer in the lock out.
 * Each bar's links follow from absolute lock cycle numbers and a fixed traced range around the bar, so a chunk read alone gives the same links
 * as inside a longer period. A delivery into an occupied chamber and a retrieval from an empty one cannot carry a wafer: the story links them `unknown`.
 */
import { splitMccChunks, type MccBarRow, type MccWaferLinkRow, type MccWaferVisitRow, type MccWaferVisitState } from '../endpoints';
import { mccSeed } from './version';

export type MccWaferSource = {
  /** Rows of `[from, to)` as `mcc.bars` answers them, carried rows included. */
  readonly generateBars: (equipment: string, from: number, to: number) => readonly MccBarRow[];
  /** Length of one lock cycle in ms. */
  readonly lockCycleMs: number;
  /** The measuring equipment makes about 70 deliveries a lock cycle: its cycle re-uses one pool of wafers instead of bringing a fresh Lot a delivery. */
  readonly usesPool: (equipment: string) => boolean;
};

/** A wafer delivered this many lock cycles before a retrieval is no longer traced, so the history a bar sees does not grow with the read window. */
const TRACE_CYCLES = 18;
/** Wafers of one pool cycle on the measuring equipment. */
const POOL_SIZE = 16;
/** Lock cycles around the start of a read that name each lock and its timing. */
const TIMING_CYCLES = 8;

type Trip = { out: number; back: number | null };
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

/** Vent end of the lock cycle that holds `time`, or of the next one once this cycle's Vent is over. */
function ventEndAfter(time: number, timing: Timing, cycleMs: number): number {
  const start = Math.floor((time - timing.offsetMs) / cycleMs) * cycleMs + timing.offsetMs + timing.ventEndMs;
  return start >= time ? start : start + cycleMs;
}

function traceRobot(id: string, rows: readonly MccBarRow[], lock: string, timing: Timing, cycleMs: number, pool: boolean): Robot {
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
      wafer.trips[wafer.trips.length - 1]!.back = row.end;
      // Back before Vent ends, a pool wafer may go out again in the same cycle.
      if (pool && wafer.cycle === cycle && row.end < cycleStart(cycle) + timing.ventEndMs) poolFor(cycle).push(wafer);
    }
    out[i] = { bar: row, chamber, delivery: false, cycle, wafer };
  };
  const deliver = (i: number, chamber: string, cycle: number): void => {
    done[i] = 1;
    const row = rows[i]!;
    let wafer: Wafer | null = null;
    if (!chambers.has(chamber)) {
      if (pool) {
        // The pool leaves the lock when Vent ends, so a delivery after that has no wafer to carry.
        if (row.start < cycleStart(cycle) + timing.ventEndMs) wafer = poolFor(cycle).shift() ?? null;
      } else {
        const lot = lots.get(cycle);
        wafer = { cycle, lock, index: lot?.length ?? 0, enteredAt: cycleStart(cycle), trips: [] };
        if (lot) lot.push(wafer);
        else lots.set(cycle, [wafer]);
      }
    }
    if (wafer) {
      wafer.trips.push({ out: row.start, back: null });
      chambers.set(chamber, { wafer, cycle });
    }
    out[i] = { bar: row, chamber, delivery: true, cycle, wafer };
  };

  for (let i = 0; i < rows.length; i++) {
    if (done[i]) continue;
    const row = rows[i]!;
    const cycle = cycleOf(row.start);
    // A wafer delivered too many cycles back is not traced any more.
    for (const [chamber, resident] of chambers) if (resident.cycle < cycle - TRACE_CYCLES) chambers.delete(chamber);
    const chamber = (row.fromId === lock ? row.toId : row.fromId)!;
    if (row.fromId !== lock) {
      retrieve(i, chamber, cycle);
      continue;
    }
    // A swap: the transfer that takes the old wafer out starts before this one lands the new wafer.
    for (let j = i + 1; j < rows.length && rows[j]!.start < row.end; j++) {
      if (!done[j] && rows[j]!.fromId !== lock && rows[j]!.fromId === chamber) retrieve(j, chamber, cycleOf(rows[j]!.start));
    }
    deliver(i, chamber, cycle);
  }
  return { id, lock, timing, transfers: out, lots };
}

/** Traces every robot over the lock cycles around `[from, to)`. */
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
      // A row belongs to the window it starts in; the copy a carried row makes in the next window is left out.
      if (!isTransfer(row) || row.start < window.fromMs) continue;
      const robotRows = rows.get(row.moduleId!);
      if (robotRows) robotRows.push(row);
      else rows.set(row.moduleId!, [row]);
    }
  }
  const pool = source.usesPool(equipment);
  const story: Story = { cycleMs, robots: [], byLock: new Map(), byChamber: new Map(), byBar: new Map(), chamberEvents: new Map() };
  for (const [id, robotRows] of rows) {
    const first = robotRows[0]!;
    const lock = timing.has(first.fromId!) ? first.fromId! : first.toId!;
    const robot = traceRobot(id, robotRows, lock, timing.get(lock)!, cycleMs, pool);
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

/** First index in `events`, sorted by time, whose time is past `time`. */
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

/** Arrivals and departures of one chamber as one robot moved them: a delivery lands at its end, a retrieval takes its wafer at its start. */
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

/** The wafer one robot had in `chamber` throughout `[from, to]`, or null for an empty chamber; `unclear` when the content changes inside the bar. */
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

/** Whether the wafer sat in the lock for the whole `[from, to]`. */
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

/** Link rows of one bar. */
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
  // Now and then the source could not read the wafer on a chamber Motion.
  if (pick(`${equipment}|${barId}`, 64) === 0) return [unknown()];
  return wafers.size > 0 ? [...wafers].map(ofWafer) : [{ barId, state: 'none', visitId: null }];
}

/** Link rows of every `bar` row in `[from, to)`, by `barId` then `visitId`. */
export function generateMccWaferLinks(equipment: string, from: number, to: number, source: MccWaferSource): MccWaferLinkRow[] {
  if (from >= to) return [];
  const story = trace(equipment, from, to, source);
  const rows: MccWaferLinkRow[] = [];
  for (const bar of source.generateBars(equipment, from, to)) if (isBar(bar)) rows.push(...linkRows(story, equipment, bar));
  return rows.sort((a, b) => compareCodeUnits(a.barId, b.barId) || compareCodeUnits(a.visitId ?? '', b.visitId ?? ''));
}

/** Every visit that was inside the equipment during `[from, to)`, by entry time then `visitId`. */
export function generateMccWaferVisits(equipment: string, from: number, to: number, source: MccWaferSource): MccWaferVisitRow[] {
  if (from >= to) return [];
  const story = trace(equipment, from, to, source);
  const rows: MccWaferVisitRow[] = [];
  for (const robot of story.robots) {
    for (const lot of robot.lots.values()) {
      for (const wafer of lot) {
        const back = wafer.trips.at(-1)?.back;
        const leftAt = wafer.trips.length === 0 ? ventEndAfter(wafer.enteredAt, robot.timing, story.cycleMs)
          : back === undefined || back === null ? null : ventEndAfter(back, robot.timing, story.cycleMs);
        if (!(wafer.enteredAt < to && (leftAt === null || leftAt >= from))) continue;
        const key = `${equipment}|${wafer.cycle}|${wafer.lock}|${wafer.index}`;
        // Every eleventh cycle brings back the Lot of four cycles before: same names, a new visit.
        const lotCycle = ((wafer.cycle % 11) + 11) % 11 === 5 ? wafer.cycle - 4 : wafer.cycle;
        const enteredState: MccWaferVisitState = pick(`${key}|entry`, 29) === 0 ? 'unknown'
          : wafer.enteredAt < from && pick(`${key}|entry-outside`, 2) === 0 ? 'outside' : 'known';
        const leftState: MccWaferVisitState = leftAt === null ? 'outside'
          : pick(`${key}|exit`, 31) === 0 ? 'unknown' : leftAt > to && pick(`${key}|exit-outside`, 2) === 0 ? 'outside' : 'known';
        rows.push({
          visitId: visitIdOf(equipment, wafer),
          waferName: pick(`${key}|name`, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lotCycle}|${wafer.index}`), 6)}`,
          lotId: pick(`${key}|lot`, 37) === 0 ? null : `LOT-${hex(mccSeed(`${equipment}|${lotCycle}`), 8)}`,
          enteredAt: enteredState === 'known' ? wafer.enteredAt : null,
          enteredState,
          leftAt: leftState === 'known' ? leftAt : null,
          leftState,
        });
      }
    }
  }
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}
