/** Client-safe endpoint contracts for MCC chunked timeline reads (#4934). */
import { defineEndpoint, formatDateTime, menuPermission, type ColumnarRows } from '@ap/contracts';

export const MCC_PERMISSION = menuPermission('analytics:view');

export const MCC_CONTEXT = {
  time: 'apply',
  selection: 'apply',
} as const;

export const MCC_REQUIRED_CONTEXT = ['time', 'selection'] as const;

/** Shared dictionary field order for `mcc.bars`, summary indexing, and chunk decoding. */
export const MCC_KIND_FIELDS = ['moduleId', 'motion', 'fromId', 'toId'] as const;

export const MCC_BARS_DICTIONARY = ['type', ...MCC_KIND_FIELDS] as const;

export const MCC_CHUNK_MAX_MINUTES = 30;
export const MCC_BARS_MAX_ROWS = 30_000;

const MCC_CHUNK_MS = MCC_CHUNK_MAX_MINUTES * 60_000;

export type MccChunkWindow = {
  readonly from: string;
  readonly to: string;
  readonly fromMs: number;
  readonly toMs: number;
};

/** End of the chunk that starts at `fromMs`: the next `MCC_CHUNK_MAX_MINUTES` border, or the period end when that comes first. */
export function mccChunkEnd(fromMs: number, periodToMs: number): number {
  return Math.min((Math.floor(fromMs / MCC_CHUNK_MS) + 1) * MCC_CHUNK_MS, periodToMs);
}

/** Splits `[fromMs, toMs)` at every `MCC_CHUNK_MAX_MINUTES` (:00/:30) wall-clock border, cutting first and last to the period. */
export function splitMccChunks(fromMs: number, toMs: number): MccChunkWindow[] {
  const chunks: MccChunkWindow[] = [];
  let cur = fromMs;
  while (cur < toMs) {
    const next = mccChunkEnd(cur, toMs);
    chunks.push({
      from: formatDateTime(new Date(cur)),
      to: formatDateTime(new Date(next)),
      fromMs: cur,
      toMs: next,
    });
    cur = next;
  }
  return chunks;
}

export type MccSummaryRow = {
  from: string;
  to: string;
  version: string;
  moduleId: string | null;
  moduleName: string | null;
  moduleType: string | null;
  motion: string | null;
  fromId: string | null;
  toId: string | null;
  started: number;
  busyMs: number;
};

export type MccBarsParams = {
  from: string;
  to: string;
  version: string;
};

export type MccBarRowType = 'bar' | 'gap' | 'unknown';

export type MccBarRow = {
  type: MccBarRowType;
  id: string | null;
  start: number;
  end: number;
  moduleId: string | null;
  motion: string | null;
  fromId: string | null;
  toId: string | null;
};

/** `wafer`: the visit's wafer is on the bar (one row a visit); `none`: a motion confirmed without a wafer; `unknown`: the wafer, or whether one was there, is not known. */
export type MccWaferLinkState = 'wafer' | 'none' | 'unknown';

export type MccWaferLinkRow = {
  barId: string;
  state: MccWaferLinkState;
  visitId: string | null;
};

export const MCC_WAFER_LINKS_DICTIONARY = ['state', 'visitId'] as const;

/** `known`: the source recorded the time; `outside`: already inside at the period start, or still inside at its end; `unknown`: neither is known. */
export type MccWaferVisitState = 'known' | 'outside' | 'unknown';

export type MccWaferVisitRow = {
  visitId: string;
  waferName: string | null;
  lotId: string | null;
  enteredAt: number | null;
  enteredState: MccWaferVisitState;
  leftAt: number | null;
  leftState: MccWaferVisitState;
};

export const MCC_WAFER_VISITS_DICTIONARY = ['lotId', 'enteredState', 'leftState'] as const;

export const MCC_VISIT_MOTIONS_MAX_VISITS = 50;

/**
 * Validates `visitIds` for `mcc.visitMotions` (1 to 50 non-blank strings, no duplicates).
 * Returns a rule-naming message without echoing values, or `null` when valid.
 */
export function mccVisitIdsProblem(visitIds: unknown): string | null {
  if (!Array.isArray(visitIds) || visitIds.length === 0 || visitIds.length > MCC_VISIT_MOTIONS_MAX_VISITS) {
    return `visitIds must contain between 1 and ${MCC_VISIT_MOTIONS_MAX_VISITS} visit ids`;
  }
  const seen = new Set<string>();
  for (let i = 0; i < visitIds.length; i++) {
    const id = visitIds[i];
    if (typeof id !== 'string' || id.trim().length === 0) return `visitIds[${i}] must be a non-blank visit id`;
    if (seen.has(id)) return `visitIds[${i}] is a duplicate visit id`;
    seen.add(id);
  }
  return null;
}

export type MccLotVisitsParams = {
  visitId: string;
};

export type MccVisitMotionsParams = {
  visitIds: readonly string[];
};

export type MccVisitMotionRowType = 'bar' | 'unlinked' | 'gap' | 'unknown';

export type MccVisitMotionRow = {
  visitId: string | null;
  type: MccVisitMotionRowType;
  id: string | null;
  start: number;
  end: number;
  moduleId: string | null;
  motion: string | null;
  fromId: string | null;
  toId: string | null;
};

export const MCC_VISIT_MOTIONS_DICTIONARY = ['visitId', 'type', ...MCC_KIND_FIELDS] as const;

/**
 * Measured on synthetic 30-min chunks (24 h): PHOTO0103 max 756 rows, PHOTO0108 max 8,203 rows.
 * Multi-wafer bars emit one row per visit, so the cap is 2x `MCC_BARS_MAX_ROWS` (~7.3x PHOTO0108 peak).
 */
export const MCC_WAFER_LINKS_MAX_ROWS = 60_000;
/**
 * Measured on synthetic periods: PHOTO0103 3,206 (24 h) / 6,408 (48 h); PHOTO0108 27,042 (24 h) / 54,018 (48 h).
 * 100,000 leaves ~1.85x headroom over 48 h on PHOTO0108 (4.0 MiB JSON / 281 KiB gzip measured).
 */
export const MCC_WAFER_VISITS_MAX_ROWS = 100_000;
/**
 * Measured on sample Lots: PHOTO0103 24 visits (2,017 B JSON / 430 B gzip); PHOTO0108 14 visits.
 * 500 gives 20x headroom over the ordinary synthetic carrier size of 25.
 */
export const MCC_LOT_VISITS_MAX_ROWS = 500;
/**
 * Measured for 25 / 50 visits entering in the first half hour of the synthetic day:
 * PHOTO0103 268 / 536 rows; PHOTO0108 520 / 1,000 rows (72 KiB JSON / 12 KiB gzip at 50).
 * Shared uncertainty over longer spans also counts toward the 10,000-row limit.
 */
export const MCC_VISIT_MOTIONS_MAX_ROWS = 10_000;

const common = {
  menuId: 'mcc',
  permission: MCC_PERMISSION,
  requiresScope: true,
  context: MCC_CONTEXT,
  requiredContext: MCC_REQUIRED_CONTEXT,
  kinds: ['collection', 'coverage'],
  mergeTimeDomain: false,
} as const;

export const mcc = {
  summary: defineEndpoint<Record<string, never>, readonly MccSummaryRow[]>({
    ...common,
    id: 'mcc.summary',
    paramKeys: {},
    limits: { maxEquipment: 1 },
  }),
  bars: defineEndpoint<MccBarsParams, ColumnarRows>({
    ...common,
    id: 'mcc.bars',
    paramKeys: { from: true, to: true, version: true },
    limits: { maxEquipment: 1, maxRows: MCC_BARS_MAX_ROWS },
    chunk: { maxMinutes: MCC_CHUNK_MAX_MINUTES },
    columns: { dictionary: MCC_BARS_DICTIONARY },
  }),
  waferLinks: defineEndpoint<MccBarsParams, ColumnarRows>({
    ...common,
    id: 'mcc.waferLinks',
    paramKeys: { from: true, to: true, version: true },
    limits: { maxEquipment: 1, maxRows: MCC_WAFER_LINKS_MAX_ROWS },
    chunk: { maxMinutes: MCC_CHUNK_MAX_MINUTES },
    columns: { dictionary: MCC_WAFER_LINKS_DICTIONARY },
  }),
  waferVisits: defineEndpoint<Record<string, never>, ColumnarRows>({
    ...common,
    id: 'mcc.waferVisits',
    paramKeys: {},
    limits: { maxEquipment: 1, maxRows: MCC_WAFER_VISITS_MAX_ROWS },
    columns: { dictionary: MCC_WAFER_VISITS_DICTIONARY },
  }),
  lotVisits: defineEndpoint<MccLotVisitsParams, ColumnarRows>({
    ...common,
    id: 'mcc.lotVisits',
    paramKeys: { visitId: true },
    limits: { maxEquipment: 1, maxRows: MCC_LOT_VISITS_MAX_ROWS },
    columns: { dictionary: MCC_WAFER_VISITS_DICTIONARY },
  }),
  visitMotions: defineEndpoint<MccVisitMotionsParams, ColumnarRows>({
    ...common,
    id: 'mcc.visitMotions',
    paramKeys: { visitIds: true },
    limits: { maxEquipment: 1, maxRows: MCC_VISIT_MOTIONS_MAX_ROWS },
    columns: { dictionary: MCC_VISIT_MOTIONS_DICTIONARY },
  }),
} as const;
