/**
 * Small deterministic MCC boundary-event fixture (#4934).
 * Events are generated per absolute 30-minute wall-clock slot from a fixed seed, so:
 * - any chunk read alone yields the exact same bars as inside a longer period;
 * - a carried bar has the exact same id, start, and end in every chunk it touches;
 * - `mcc.summary` is always counted from the exact same generated bars.
 */
import { wallClockEpochMs } from '@ap/contracts';
import {
  MCC_CHUNK_MAX_MINUTES,
  splitMccChunks,
  type MccBarRow,
  type MccChunkWindow,
  type MccSummaryRow,
} from '../../endpoints';

export { splitMccChunks, type MccChunkWindow };

type SyntheticMccModule = { id: string; name: string; type: string };

const MINUTE_MS = 60_000;
const HALF_HOUR_MS = MCC_CHUNK_MAX_MINUTES * MINUTE_MS;
/** Longest carried bar spans 2 extra 30-minute slots (3 chunks total). */
const MAX_CARRY_SLOTS = 2;

export const SYNTHETIC_MCC_MODULES: readonly SyntheticMccModule[] = [
  { id: 'm-pm1', name: 'PM1', type: 'PM' },
  { id: 'm-pm2', name: 'PM2', type: 'PM' },
  { id: 'm-ll1', name: 'LL1', type: 'LL' },
  { id: 'm-vtm', name: 'VTM', type: 'VTM' },
  { id: 'm-efem', name: 'EFEM', type: 'EFEM' },
];

const MODULE_BY_ID = new Map(SYNTHETIC_MCC_MODULES.map(m => [m.id, m]));

function fnv1a(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  return hash;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Generates all events originating in one absolute 30-minute slot `slotIndex`.
 * Slot pattern `((slotIndex % 8) + 8) % 8`:
 * - 0: bars, transfers with routes, fractional-second starts, overlapping bars on one row, 3-chunk carried bar (0 -> 1 -> 2), half-hour boundary-ending bar (0 -> 1)
 * - 1: bars, transfers, gap for one module (`m-pm2`)
 * - 2: bars, gap for all modules
 * - 3: empty chunk (no bars, no carried bars reach here)
 * - 4: bars, one stretch of `unknown`
 * - 5: bars, transfers, overlapping bars, 2-chunk carried bar (5 -> 6)
 * - 6, 7: bars and transfers
 */
function generateSlotEvents(equipmentId: string, slotIndex: number): MccBarRow[] {
  const pattern = ((slotIndex % 8) + 8) % 8;
  if (pattern === 3) {
    return [];
  }

  const slotStart = slotIndex * HALF_HOUR_MS;
  const seed = fnv1a(`${equipmentId}:${slotIndex}`);
  // Small deterministic sub-second jitter (100..899 ms) so starts have fractional seconds.
  const subSec = 100 + (seed % 800);
  const events: MccBarRow[] = [];

  const addBar = (
    localId: string,
    offsetMs: number,
    durationMs: number,
    moduleId: string,
    motion: string,
    fromId: string | null = null,
    toId: string | null = null,
  ) => {
    const start = slotStart + offsetMs;
    events.push({
      type: 'bar',
      id: `${equipmentId}:s${slotIndex}:${localId}`,
      start,
      end: start + durationMs,
      moduleId,
      motion,
      fromId,
      toId,
    });
  };

  // Base cycle bars inside [1 min, 26 min) so normal bars stay inside their slot.
  const cycleCount = 4;
  for (let c = 0; c < cycleCount; c++) {
    const base = (1 + c * 6) * MINUTE_MS + ((subSec + c * 137) % 1000);
    addBar(`efem-tr-${c}`, base, 4_500, 'm-efem', 'Transfer', 'm-efem', 'm-ll1');
    addBar(`ll-pump-${c}`, base + 5_000, 22_000, 'm-ll1', 'Pumping');
    addBar(`vtm-get-${c}`, base + 28_000, 6_200, 'm-vtm', 'Get', 'm-ll1', 'm-pm1');
    addBar(`pm1-proc-${c}`, base + 35_000, 120_000, 'm-pm1', 'Process');
    addBar(`pm1-purge-${c}`, base + 156_000, 18_500, 'm-pm1', 'Purge');
    addBar(`vtm-put-${c}`, base + 175_000, 6_100, 'm-vtm', 'Put', 'm-pm1', 'm-ll1');
    addBar(`pm2-proc-${c}`, base + 40_000, 95_000, 'm-pm2', 'Process');
  }

  if (pattern === 0) {
    // Overlapping bars on the exact same row (PM1 Process).
    const ovBase = 20 * MINUTE_MS + 250;
    addBar('pm1-ov-a', ovBase, 45_000, 'm-pm1', 'Process');
    addBar('pm1-ov-b', ovBase + 15_500, 40_000, 'm-pm1', 'Process');

    // Carried bar spanning 3 consecutive chunks: starts at +25 min in slot 0, ends at +65 min (inside slot 2).
    // Ends 25 min before slot 3 begins so slot 3 stays empty.
    addBar('pm1-carry-3', 25 * MINUTE_MS + 350, 40 * MINUTE_MS + 200, 'm-pm1', 'Process');

    // Carried bar ending exactly on the next half-hour boundary (slot 0 -> slot 1).
    // Its kind (m-pm2, Purge) has no bars starting in slot 1, exercising zero-count summary rows at a boundary.
    addBar('pm2-boundary', 28 * MINUTE_MS, 2 * MINUTE_MS, 'm-pm2', 'Purge');
  } else if (pattern === 1) {
    // Gap for one module (PM2).
    events.push({
      type: 'gap',
      id: null,
      start: slotStart + 5 * MINUTE_MS,
      end: slotStart + 15 * MINUTE_MS,
      moduleId: 'm-pm2',
      motion: null,
      fromId: null,
      toId: null,
    });
  } else if (pattern === 2) {
    // Gap for all modules.
    events.push({
      type: 'gap',
      id: null,
      start: slotStart + 10 * MINUTE_MS,
      end: slotStart + 20 * MINUTE_MS,
      moduleId: null,
      motion: null,
      fromId: null,
      toId: null,
    });
  } else if (pattern === 4) {
    // One stretch of unknown.
    events.push({
      type: 'unknown',
      id: null,
      start: slotStart + 8 * MINUTE_MS,
      end: slotStart + 18 * MINUTE_MS,
      moduleId: null,
      motion: null,
      fromId: null,
      toId: null,
    });
  } else if (pattern === 5) {
    // Overlapping bars on PM2 Process + 2-chunk carried bar (slot 5 -> slot 6).
    const ovBase = 18 * MINUTE_MS + 625;
    addBar('pm2-ov-a', ovBase, 35_000, 'm-pm2', 'Process');
    addBar('pm2-ov-b', ovBase + 10_250, 35_000, 'm-pm2', 'Process');
    addBar('pm2-carry-2', 26 * MINUTE_MS + 750, 12 * MINUTE_MS + 100, 'm-pm2', 'Process');
  }

  return events;
}

function compareRows(a: MccBarRow, b: MccBarRow): number {
  if (a.start !== b.start) return a.start - b.start;
  const aId = a.id ?? '';
  const bId = b.id ?? '';
  const idCmp = compareCodeUnits(aId, bId);
  if (idCmp !== 0) return idCmp;
  const typeCmp = compareCodeUnits(a.type, b.type);
  if (typeCmp !== 0) return typeCmp;
  return a.end - b.end;
}

/**
 * Returns all synthetic rows with `start < toMs && end >= fromMs` (including carried bars ending at `fromMs`),
 * ordered by `start` then `id`.
 */
export function generateMccBars(equipmentId: string, fromMs: number, toMs: number): MccBarRow[] {
  if (!(fromMs < toMs)) return [];
  const firstSlot = Math.floor(fromMs / HALF_HOUR_MS) - MAX_CARRY_SLOTS;
  const lastSlot = Math.floor((toMs - 1) / HALF_HOUR_MS);
  const rows: MccBarRow[] = [];

  for (let slot = firstSlot; slot <= lastSlot; slot++) {
    const slotEvents = generateSlotEvents(equipmentId, slot);
    for (let i = 0; i < slotEvents.length; i++) {
      const ev = slotEvents[i]!;
      if (ev.start < toMs && ev.end >= fromMs) {
        rows.push(ev);
      }
    }
  }

  rows.sort(compareRows);
  return rows;
}

/** Default deterministic version token for one chunk. */
export function baseChunkVersion(equipmentId: string, from: string, to: string, generation = 1): string {
  const digest = fnv1a(`${equipmentId}|${from}|${to}`).toString(16).padStart(8, '0');
  return `v${generation}-${digest}`;
}

/**
 * Counts `mcc.summary` rows over `[fromStr, toStr)` directly from `generateMccBars`
 * so summary counts and busyMs always agree with the decoded bar chunks.
 */
export function generateMccSummary(
  equipmentId: string,
  fromStr: string,
  toStr: string,
  versionOf: (equipmentId: string, from: string, to: string) => string = baseChunkVersion,
): MccSummaryRow[] {
  const fromMs = wallClockEpochMs(fromStr);
  const toMs = wallClockEpochMs(toStr);
  if (fromMs === null || toMs === null || !(fromMs < toMs)) return [];

  const chunks = splitMccChunks(fromMs, toMs);
  const declaredModules = new Set<string>();
  const referencedChunkByModule = new Map<string, number>();

  const perChunk = chunks.map((chunk, chunkIdx) => {
    const version = versionOf(equipmentId, chunk.from, chunk.to);
    const bars = generateMccBars(equipmentId, chunk.fromMs, chunk.toMs);
    const byKind = new Map<
      string,
      {
        moduleId: string;
        motion: string;
        fromId: string | null;
        toId: string | null;
        started: number;
        busyMs: number;
      }
    >();

    for (let i = 0; i < bars.length; i++) {
      const row = bars[i]!;
      if (row.type === 'bar' && row.moduleId !== null && row.motion !== null) {
        const key = JSON.stringify([row.moduleId, row.motion, row.fromId, row.toId]);
        let acc = byKind.get(key);
        if (!acc) {
          acc = {
            moduleId: row.moduleId,
            motion: row.motion,
            fromId: row.fromId,
            toId: row.toId,
            started: 0,
            busyMs: 0,
          };
          byKind.set(key, acc);
        }
        if (row.start >= chunk.fromMs && row.start < chunk.toMs) {
          acc.started += 1;
        }
        const clipStart = row.start > chunk.fromMs ? row.start : chunk.fromMs;
        const clipEnd = row.end < chunk.toMs ? row.end : chunk.toMs;
        if (clipEnd > clipStart) {
          acc.busyMs += clipEnd - clipStart;
        }
        declaredModules.add(row.moduleId);
        if (row.fromId !== null && !referencedChunkByModule.has(row.fromId)) {
          referencedChunkByModule.set(row.fromId, chunkIdx);
        }
        if (row.toId !== null && !referencedChunkByModule.has(row.toId)) {
          referencedChunkByModule.set(row.toId, chunkIdx);
        }
      } else if ((row.type === 'gap' || row.type === 'unknown') && row.moduleId !== null) {
        if (!referencedChunkByModule.has(row.moduleId)) {
          referencedChunkByModule.set(row.moduleId, chunkIdx);
        }
      }
    }

    return { chunk, version, byKind, moduleOnlyIds: [] as string[] };
  });

  // Ensure every module named by a route (fromId/toId) or gap/unknown row appears as a moduleId in the answer.
  for (const [refId, chunkIdx] of referencedChunkByModule) {
    if (declaredModules.has(refId)) continue;
    if (!MODULE_BY_ID.has(refId)) continue;
    declaredModules.add(refId);
    perChunk[chunkIdx]?.moduleOnlyIds.push(refId);
  }

  const summaryRows: MccSummaryRow[] = [];
  for (const { chunk, version, byKind, moduleOnlyIds } of perChunk) {
    if (byKind.size === 0 && moduleOnlyIds.length === 0) {
      summaryRows.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: null,
        moduleName: null,
        moduleType: null,
        motion: null,
        fromId: null,
        toId: null,
        started: 0,
        busyMs: 0,
      });
      continue;
    }

    for (const acc of byKind.values()) {
      const mod = MODULE_BY_ID.get(acc.moduleId)!;
      summaryRows.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: mod.id,
        moduleName: mod.name,
        moduleType: mod.type,
        motion: acc.motion,
        fromId: acc.fromId,
        toId: acc.toId,
        started: acc.started,
        busyMs: acc.busyMs,
      });
    }

    for (const refId of moduleOnlyIds) {
      const mod = MODULE_BY_ID.get(refId)!;
      summaryRows.push({
        from: chunk.from,
        to: chunk.to,
        version,
        moduleId: mod.id,
        moduleName: mod.name,
        moduleType: mod.type,
        motion: null,
        fromId: null,
        toId: null,
        started: 0,
        busyMs: 0,
      });
    }
  }

  return summaryRows;
}
