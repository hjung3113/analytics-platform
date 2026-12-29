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
} from '../endpoints';
import { mccSeed } from './version';
import {
  allMccObservations, compareVisits, indexVisitBars, publishLinks, publishLot, publishVisit, publishVisitMotions, visibleMotion,
  type MccObservationAccess, type MotionObservation, type VisitObservation,
} from './observations';

export type MccWaferSource = {
  /** Rows of `[from, to)` as `mcc.bars` answers them, carried rows included. */
  readonly generateBars: (equipment: string, from: number, to: number) => readonly MccBarRow[];
  /** Physical measuring bars before missing telemetry is masked. */
  readonly generateCompleteBars: (equipment: string, from: number, to: number) => readonly MccBarRow[];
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
  observedFrom: number;
  observedTo: number;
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
  const around = source.generateCompleteBars(equipment, from - TIMING_CYCLES * cycleMs, from + TIMING_CYCLES * cycleMs);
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
    for (const row of source.generateCompleteBars(equipment, window.fromMs, window.toMs)) {
      if (!isTransfer(row) || row.start < window.fromMs) continue;
      const robotRows = rows.get(row.moduleId!);
      if (robotRows) robotRows.push(row);
      else rows.set(row.moduleId!, [row]);
    }
  }
  const story: Story = {
    cycleMs, observedFrom: from, observedTo: traceTo - cycleMs,
    robots: [], byLock: new Map(), byChamber: new Map(), byBar: new Map(), chamberEvents: new Map(),
  };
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

const poolVisitId = (equipment: string, lock: string, cycle: number, index: number): string => `${equipment}:${lock}:C${cycle}:W${index}`;
const visitIdOf = (equipment: string, wafer: Wafer): string => poolVisitId(equipment, wafer.lock, wafer.cycle, wafer.index);

function membersOf(story: Story, equipment: string, bar: MccBarRow): string[] | null {
  const barId = bar.id!;
  const ofWafer = (wafer: Wafer) => visitIdOf(equipment, wafer);
  if (bar.fromId !== null && bar.toId !== null) {
    const wafer = story.byBar.get(barId)?.wafer;
    return wafer ? [ofWafer(wafer)] : null;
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
    return inLock.map(ofWafer);
  }
  const servers = story.byChamber.get(bar.moduleId!);
  if (!servers) return null;
  const wafers = new Set<Wafer>();
  for (const robot of servers) {
    const cycle = Math.floor((bar.start - robot.timing.offsetMs) / story.cycleMs);
    const resident = residentThroughout(chamberEvents(story, robot, bar.moduleId!), bar.start, bar.end, cycle);
    if (resident.unclear) return null;
    if (resident.wafer !== null) wafers.add(resident.wafer);
  }
  if (pick(`${equipment}|${barId}`, 64) === 0) return null;
  return [...wafers].map(ofWafer);
}

function buildPoolVisitRow(
  equipment: string, wafer: Wafer, robot: Robot, cycleMs: number, access: MccObservationAccess,
): { row: MccWaferVisitRow; leftAt: number | null } {
  const lastTrip = wafer.trips.at(-1);
  const leftAt = lastTrip === undefined ? ventEndAfter(wafer.enteredAt, robot.timing, cycleMs)
    : lastTrip.back === null ? null : ventEndAfter(lastTrip.back, robot.timing, cycleMs);
  const key = `${equipment}|${wafer.cycle}|${wafer.lock}|${wafer.index}`;
  const lotCycle = ((wafer.cycle % 11) + 11) % 11 === 5 ? wafer.cycle - 4 : wafer.cycle;
  const enteredUnknown = pick(`${key}|entry`, 29) === 0;
  const leftUnknown = pick(`${key}|exit`, 31) === 0;
  return {
    leftAt,
    row: publishVisit({
      visitId: visitIdOf(equipment, wafer),
      waferName: pick(`${key}|name`, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lotCycle}|${wafer.index}`), 6)}`,
      lotId: pick(`${key}|lot`, 37) === 0 ? null : `LOT-${hex(mccSeed(`${equipment}|${lotCycle}`), 8)}`,
      enteredAt: wafer.enteredAt,
      enteredUnknown,
      leftAt,
      leftUnknown,
    }, access),
  };
}

function* poolFacts(
  equipment: string, from: number, to: number, source: MccWaferSource, access: MccObservationAccess,
  story = trace(equipment, from, to, source),
): Iterable<MotionObservation> {
  for (const bar of source.generateBars(equipment, from, to)) {
    if (!access.bar(bar)) continue;
    yield visibleMotion({ bar, visitIds: isBar(bar) ? membersOf(story, equipment, bar) : null }, access);
  }
}

export function generatePoolWaferLinks(
  equipment: string, from: number, to: number, source: MccWaferSource, access = allMccObservations,
): MccWaferLinkRow[] {
  return from < to ? publishLinks(poolFacts(equipment, from, to, source, access)) : [];
}

export function generatePoolWaferVisits(
  equipment: string, from: number, to: number, source: MccWaferSource, access = allMccObservations,
): MccWaferVisitRow[] {
  if (from >= to) return [];
  const story = trace(equipment, from, to, source);
  const rows: MccWaferVisitRow[] = [];
  const links = access === allMccObservations ? null : new Set(
    generatePoolWaferLinks(equipment, from, to, source, access).map(link => link.visitId),
  );
  for (const robot of story.robots) {
    for (const lot of robot.lots.values()) {
      for (const wafer of lot) {
        const id = visitIdOf(equipment, wafer);
        if (wafer.enteredAt >= to || !access.visit(id)) continue;
        const { row, leftAt } = buildPoolVisitRow(equipment, wafer, robot, story.cycleMs, access);
        if (!access.boundary(id, 'entry') || !access.boundary(id, 'exit')) {
          if (links?.has(id)) rows.push(row);
        } else if (leftAt === null || leftAt >= from) rows.push(row);
      }
    }
  }
  return rows.sort(compareVisits);
}

const POOL_VISIT_PATTERN = /^([^:]+):(LL[1-4]):C(-?\d+):W(\d+)$/;
const FIRST_CALENDAR_TIME = -62_135_596_800_000;
const LAST_CALENDAR_TIME = 253_402_300_799_999;

function parsePoolVisitId(equipment: string, visitId: string, cycleMs: number) {
  const match = POOL_VISIT_PATTERN.exec(visitId);
  if (!match || match[1] !== equipment) return null;
  const lock = match[2]!;
  const cycle = Number(match[3]);
  const index = Number(match[4]);
  const center = cycle * cycleMs;
  if (!Number.isSafeInteger(cycle) || index >= POOL_SIZE ||
      center < FIRST_CALENDAR_TIME || center > LAST_CALENDAR_TIME ||
      poolVisitId(equipment, lock, cycle, index) !== visitId) return null;
  return { lock, cycle, index };
}

export function generatePoolLotVisits(
  equipment: string, visitId: string, source: MccWaferSource, access = allMccObservations,
): MccWaferVisitRow[] {
  const parsed = parsePoolVisitId(equipment, visitId, source.lockCycleMs);
  if (!parsed || !access.visit(visitId)) return [];
  const center = parsed.cycle * source.lockCycleMs;
  const story = trace(equipment, center, center + source.lockCycleMs, source);
  const robot = story.byLock.get(parsed.lock);
  const lot = robot?.lots.get(parsed.cycle);
  if (!robot || !lot?.[parsed.index]) return [];
  return publishLot(lot.filter(wafer => access.visit(visitIdOf(equipment, wafer)))
    .map(wafer => buildPoolVisitRow(equipment, wafer, robot, story.cycleMs, access).row), visitId);
}

export function generatePoolVisitMotions(
  equipment: string, visitIds: readonly string[], source: MccWaferSource, access = allMccObservations,
): MccVisitMotionRow[] {
  const requested = new Map<number, { lock: string; index: number }[]>();
  for (const id of visitIds) {
    const parsed = parsePoolVisitId(equipment, id, source.lockCycleMs);
    if (!parsed || !access.visit(id)) continue;
    const entries = requested.get(parsed.cycle);
    if (entries) entries.push(parsed);
    else requested.set(parsed.cycle, [parsed]);
  }
  const visits: VisitObservation[] = [];
  let lastStory: Story | undefined;
  const cycles = [...requested.keys()].sort((a, b) => a - b);
  for (let i = 0; i < cycles.length;) {
    const first = cycles[i]!;
    let last = first;
    while (cycles[i + 1] === last + 1) last = cycles[++i]!;
    i++;
    const story = trace(equipment, first * source.lockCycleMs, (last + 1) * source.lockCycleMs, source);
    lastStory = story;
    const resolved: { row: MccWaferVisitRow; lock: string }[] = [];
    let from = Infinity;
    let to = -Infinity;
    for (let cycle = first; cycle <= last; cycle++) {
      for (const { lock, index } of requested.get(cycle)!) {
        const robot = story.byLock.get(lock);
        const wafer = robot?.lots.get(cycle)?.[index];
        if (!robot || !wafer) continue;
        const { row, leftAt } = buildPoolVisitRow(equipment, wafer, robot, story.cycleMs, access);
        from = Math.min(from, wafer.enteredAt);
        to = Math.max(to, leftAt ?? wafer.trips.at(-1)?.arrive ?? wafer.enteredAt);
        resolved.push({ row, lock });
      }
    }
    if (from >= to) continue;
    const requestedIds = new Set(resolved.map(({ row }) => row.visitId));
    const linked = indexVisitBars(poolFacts(equipment, from, to, source, access, story), requestedIds);
    for (const { row, lock } of resolved) {
      visits.push({ row, lock, bars: linked.get(row.visitId) ?? [] });
    }
  }
  return publishVisitMotions(visits, (from, to) => {
    // The trace has the full preceding history and leaves one cycle for bars crossing its far edge.
    const reusable = lastStory && from >= lastStory.observedFrom && to <= lastStory.observedTo ? lastStory : undefined;
    return poolFacts(equipment, from, to, source, access, reusable);
  });
}
