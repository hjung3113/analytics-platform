/** Pure MCC summary reader and chunk bar decoder (#4934). */
import { decodeTimelineChunk, type DecodedTimelineChunk } from '@ap/components';
import { chunkParamsProblem, wallClockEpochMs, type ColumnarRows } from '@ap/contracts';
import type { ProtectedChunkDescriptor } from '@ap/kernel';
import {
  MCC_CHUNK_MAX_MINUTES,
  MCC_KIND_FIELDS,
  mccChunkEnd,
  type MccBarsParams,
  type MccSummaryRow,
} from './endpoints';
import type { MccKind, MccModule } from './rowBases';

const MAX_KINDS = 65_536;
const MCC_CHUNK_SPEC = { maxMinutes: MCC_CHUNK_MAX_MINUTES } as const;

export type MccSummaryPeriod = {
  readonly from: string;
  readonly to: string;
};

export type ReadMccSummaryOptions = {
  readonly period: MccSummaryPeriod;
  readonly previous: MccSummary | null;
};

export type MccSummary = {
  readonly chunks: readonly ProtectedChunkDescriptor<MccBarsParams>[];
  readonly modules: readonly MccModule[];
  readonly kinds: readonly (MccKind | null)[];
  readonly kindOf: (values: readonly unknown[]) => number | undefined;
  readonly revision: string;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareName(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true }) || compareCodeUnits(a, b);
}

function compareNullable(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compareCodeUnits(a, b);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function kindKey(moduleId: string, motion: string, fromId: string | null, toId: string | null): string {
  return JSON.stringify([moduleId, motion, fromId, toId]);
}

export function mccChunkKey(from: string, to: string): string {
  return `${from}/${to}`;
}

/**
 * Reads `mcc.summary` rows into sorted chunk descriptors, modules, kinds, a `kindOf` mapper, and a stable `revision`.
 * Preserves existing kind numbers from `options.previous` across refreshes and validates exact coverage of `options.period`.
 * Throws without echoing data values if the summary is malformed or inconsistent.
 */
export function readMccSummary(
  rows: readonly MccSummaryRow[],
  options: ReadMccSummaryOptions,
): MccSummary {
  if (!Array.isArray(rows)) {
    throw new Error('readMccSummary: summary rows must be an array');
  }
  if (!options || typeof options !== 'object' || !options.period || typeof options.period !== 'object') {
    throw new Error('readMccSummary: period option is required');
  }

  const periodFromMs = typeof options.period.from === 'string' ? wallClockEpochMs(options.period.from) : null;
  const periodToMs = typeof options.period.to === 'string' ? wallClockEpochMs(options.period.to) : null;
  if (periodFromMs === null || periodToMs === null || !(periodFromMs < periodToMs)) {
    throw new Error('readMccSummary: invalid period');
  }

  const chunkMap = new Map<
    string,
    {
      from: string;
      to: string;
      fromMs: number;
      toMs: number;
      version: string;
      firstRow: number;
      rowCount: number;
      hasEmptyMarker: boolean;
      seenKinds: Set<string>;
    }
  >();
  const moduleMap = new Map<string, MccModule>();
  const kindMap = new Map<string, MccKind>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object') {
      throw new Error(`readMccSummary: row ${i}: invalid summary row`);
    }

    const paramsProblem = chunkParamsProblem(MCC_CHUNK_SPEC, options.period, {
      from: row.from,
      to: row.to,
      version: row.version,
    });
    if (paramsProblem !== null) {
      throw new Error(`readMccSummary: row ${i}: ${paramsProblem}`);
    }

    const fromMs = wallClockEpochMs(row.from);
    const toMs = wallClockEpochMs(row.to);
    if (fromMs === null || toMs === null || !(fromMs < toMs)) {
      throw new Error(`readMccSummary: row ${i}: invalid chunk time window`);
    }

    if (typeof row.started !== 'number' || !Number.isSafeInteger(row.started) || row.started < 0) {
      throw new Error(`readMccSummary: row ${i}: invalid started count`);
    }
    if (typeof row.busyMs !== 'number' || !Number.isFinite(row.busyMs) || row.busyMs < 0) {
      throw new Error(`readMccSummary: row ${i}: invalid busyMs`);
    }

    const cKey = mccChunkKey(row.from, row.to);
    let chunkEntry = chunkMap.get(cKey);
    if (!chunkEntry) {
      chunkEntry = {
        from: row.from,
        to: row.to,
        fromMs,
        toMs,
        version: row.version,
        firstRow: i,
        rowCount: 0,
        hasEmptyMarker: false,
        seenKinds: new Set(),
      };
      chunkMap.set(cKey, chunkEntry);
    } else if (chunkEntry.version !== row.version) {
      throw new Error(`readMccSummary: row ${i}: chunk has conflicting versions`);
    }

    if (row.moduleId === null) {
      if (
        row.moduleName !== null ||
        row.moduleType !== null ||
        row.motion !== null ||
        row.fromId !== null ||
        row.toId !== null
      ) {
        throw new Error(`readMccSummary: row ${i}: empty chunk row must have null kind fields`);
      }
      if (row.started !== 0 || row.busyMs !== 0) {
        throw new Error(`readMccSummary: row ${i}: empty chunk row must have zero started and busyMs`);
      }
      if (chunkEntry.rowCount > 0) {
        throw new Error(`readMccSummary: row ${i}: empty chunk row must be the only row of its chunk`);
      }
      chunkEntry.hasEmptyMarker = true;
      chunkEntry.rowCount += 1;
      continue;
    }

    if (chunkEntry.hasEmptyMarker) {
      throw new Error(`readMccSummary: row ${i}: empty chunk row must be the only row of its chunk`);
    }
    chunkEntry.rowCount += 1;

    if (!isNonBlankString(row.moduleId) || !isNonBlankString(row.moduleName) || !isNonBlankString(row.moduleType)) {
      throw new Error(`readMccSummary: row ${i}: invalid module fields`);
    }

    const existingMod = moduleMap.get(row.moduleId);
    if (!existingMod) {
      moduleMap.set(row.moduleId, { id: row.moduleId, name: row.moduleName, type: row.moduleType });
    } else if (existingMod.name !== row.moduleName || existingMod.type !== row.moduleType) {
      throw new Error(`readMccSummary: row ${i}: module has conflicting name or type`);
    }

    if (row.motion === null) {
      if (row.fromId !== null || row.toId !== null) {
        throw new Error(`readMccSummary: row ${i}: module-only row must have null route fields`);
      }
      if (row.started !== 0 || row.busyMs !== 0) {
        throw new Error(`readMccSummary: row ${i}: module-only row must have zero started and busyMs`);
      }
      continue;
    }

    if (!isNonBlankString(row.motion)) {
      throw new Error(`readMccSummary: row ${i}: invalid motion`);
    }

    const hasFrom = row.fromId !== null;
    const hasTo = row.toId !== null;
    if (hasFrom !== hasTo) {
      throw new Error(`readMccSummary: row ${i}: incomplete route`);
    }
    if (hasFrom && (!isNonBlankString(row.fromId) || !isNonBlankString(row.toId))) {
      throw new Error(`readMccSummary: row ${i}: invalid route module id`);
    }

    const kKey = kindKey(row.moduleId, row.motion, row.fromId, row.toId);
    if (chunkEntry.seenKinds.has(kKey)) {
      throw new Error(`readMccSummary: row ${i}: duplicate kind in chunk`);
    }
    chunkEntry.seenKinds.add(kKey);

    if (!kindMap.has(kKey)) {
      if (kindMap.size >= MAX_KINDS) {
        throw new Error(`readMccSummary: row ${i}: kind count exceeds maximum of ${MAX_KINDS}`);
      }
      kindMap.set(
        kKey,
        row.fromId !== null && row.toId !== null
          ? { moduleId: row.moduleId, motion: row.motion, route: { fromId: row.fromId, toId: row.toId } }
          : { moduleId: row.moduleId, motion: row.motion },
      );
    }
  }

  const orderedChunks = [...chunkMap.values()].sort((a, b) => a.fromMs - b.fromMs || a.toMs - b.toMs);
  for (let i = 1; i < orderedChunks.length; i++) {
    const prev = orderedChunks[i - 1];
    const curr = orderedChunks[i];
    if (prev && curr && curr.fromMs < prev.toMs) {
      throw new Error('readMccSummary: chunks overlap');
    }
  }

  // Walks the received windows only: a wide period with a partial answer must not build every window it lacks.
  let coveredToMs = periodFromMs;
  for (const c of orderedChunks) {
    if (c.toMs !== mccChunkEnd(c.fromMs, periodToMs)) {
      throw new Error(`readMccSummary: row ${c.firstRow}: chunk window is off the period partition`);
    }
    if (c.fromMs !== coveredToMs) break;
    coveredToMs = c.toMs;
  }
  if (coveredToMs !== periodToMs) {
    throw new Error('readMccSummary: summary is missing one or more chunk windows for the requested period');
  }

  const modules = [...moduleMap.values()].sort(
    (a, b) => compareName(a.name, b.name) || compareCodeUnits(a.id, b.id),
  );

  for (const k of kindMap.values()) {
    if (k.route && (!moduleMap.has(k.route.fromId) || !moduleMap.has(k.route.toId))) {
      throw new Error('readMccSummary: route references unknown module');
    }
  }

  const compareKind = (a: MccKind, b: MccKind): number => (
    compareCodeUnits(a.moduleId, b.moduleId) ||
    compareCodeUnits(a.motion, b.motion) ||
    compareNullable(a.route?.fromId ?? null, b.route?.fromId ?? null) ||
    compareNullable(a.route?.toId ?? null, b.route?.toId ?? null)
  );

  const kinds: (MccKind | null)[] = [];
  const kindIndexByKey = new Map<string, number>();

  if (options.previous !== null) {
    const prevKinds = options.previous.kinds;
    if (prevKinds.length > MAX_KINDS) {
      throw new Error(`readMccSummary: kind count exceeds maximum of ${MAX_KINDS}`);
    }
    for (let i = 0; i < prevKinds.length; i++) {
      const prevKind = prevKinds[i];
      if (!prevKind) {
        kinds.push(null);
        continue;
      }
      const kKey = kindKey(
        prevKind.moduleId,
        prevKind.motion,
        prevKind.route?.fromId ?? null,
        prevKind.route?.toId ?? null,
      );
      const nextKind = kindMap.get(kKey);
      if (nextKind && !kindIndexByKey.has(kKey)) {
        kinds.push(nextKind);
        kindIndexByKey.set(kKey, i);
      } else {
        kinds.push(null);
      }
    }
  }

  const newKinds: MccKind[] = [];
  for (const [kKey, k] of kindMap) {
    if (!kindIndexByKey.has(kKey)) {
      newKinds.push(k);
    }
  }
  newKinds.sort(compareKind);

  if (kinds.length + newKinds.length > MAX_KINDS) {
    throw new Error(`readMccSummary: kind count exceeds maximum of ${MAX_KINDS}`);
  }
  for (const k of newKinds) {
    const idx = kinds.length;
    kinds.push(k);
    kindIndexByKey.set(kindKey(k.moduleId, k.motion, k.route?.fromId ?? null, k.route?.toId ?? null), idx);
  }

  const chunks: ProtectedChunkDescriptor<MccBarsParams>[] = orderedChunks.map(c => ({
    key: mccChunkKey(c.from, c.to),
    params: { from: c.from, to: c.to, version: c.version },
  }));

  const revision = JSON.stringify(orderedChunks.map(c => [c.from, c.to, c.version]));

  const kindOf = (values: readonly unknown[]): number | undefined => {
    if (values.length !== MCC_KIND_FIELDS.length) return undefined;
    const [moduleId, motion, fromId, toId] = values;
    if (typeof moduleId !== 'string' || typeof motion !== 'string') return undefined;
    if (fromId !== null && typeof fromId !== 'string') return undefined;
    if (toId !== null && typeof toId !== 'string') return undefined;
    return kindIndexByKey.get(kindKey(moduleId, motion, fromId, toId));
  };

  return { chunks, modules, kinds, kindOf, revision };
}

/**
 * Binds `decodeTimelineChunk` to one `mcc.bars` chunk answer using wall-clock UTC ms and the summary's `kindOf` and `modules`.
 * Refuses a `gap` or `unknown` row whose Module the summary does not declare, then returns only the gaps with length.
 */
export function decodeMccBars(
  rows: ColumnarRows,
  params: MccBarsParams,
  summary: Pick<MccSummary, 'kindOf' | 'modules'>,
): DecodedTimelineChunk {
  const from = wallClockEpochMs(params.from);
  const to = wallClockEpochMs(params.to);
  if (from === null || to === null || !(from < to)) {
    throw new Error('decodeMccBars: invalid chunk time window');
  }
  const decoded = decodeTimelineChunk(rows, {
    key: mccChunkKey(params.from, params.to),
    from,
    to,
    kindFields: MCC_KIND_FIELDS,
    kindOf: summary.kindOf,
  });

  if (decoded.gaps.length > 0) {
    const knownModules = new Set(summary.modules.map(m => m.id));
    for (let i = 0; i < decoded.gaps.length; i++) {
      const moduleId = decoded.gaps[i]?.values[0];
      if (moduleId === null) continue;
      if (typeof moduleId !== 'string') {
        throw new Error(`decodeMccBars: gap ${i}: invalid module id`);
      }
      if (!knownModules.has(moduleId)) {
        throw new Error(`decodeMccBars: gap ${i}: unknown module`);
      }
    }
  }

  // Left out only after the check above saw every row: a gap without length (a row ending exactly at the chunk's
  // `from`) must not reach `Timeline`, which reads gaps for the hatching, the legend and the table.
  const gaps = decoded.gaps.filter(g => g.from < g.to);
  return gaps.length === decoded.gaps.length ? decoded : { ...decoded, gaps };
}
