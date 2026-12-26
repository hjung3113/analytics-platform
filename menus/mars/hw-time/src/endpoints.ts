import { HW_TIME_LABELS as HW_TIME_MESSAGES } from './manifestLabels';
/** Client-safe endpoint contracts shared by all four HW Time menus and their mock handlers. */
import { EQUIPMENT_ID_PATTERN, defineEndpoint, menuPermission, type AuditEvent, type PageQuery, type PageResult, type PageSort, type Text } from '@ap/contracts';

export const SUB_ITEM_IDS = ['H1', 'H2', 'H3', 'H4'] as const;

export type SubItemId = typeof SUB_ITEM_IDS[number];
export type HwTimeDrill = { drillModule?: string; drillMotion?: string; moduleType?: string };
export type HwTimeSeries = { id: string; name: string; color: string };
export type HwTimeRow = {
  id: string;
  equipmentId: string;
  subItem?: SubItemId;
  auxiliary?: { kind: 'MEG'; label: string };
  values: Record<string, number | null>;
  total: number | null;
  judgements?: Record<string, HtmJudgement>;
};
export type HwTimeTotals = { values: Record<string, number | null>; total: number | null };
export type HwTimeBlock = { series: HwTimeSeries[]; rows: HwTimeRow[]; totals: HwTimeTotals };
export type HwTimeLevelData = HwTimeBlock & {
  level: 0 | 1 | 2;
  moduleType?: string;
  limits: { maxRows: number };
  context?: HwTimeBlock;
  detail?: HwTimeBlock;
};
export type HwTimeTrendPoint = { at: string; value: number | null };
export type HwTimeTrendRow = { id: string; points: HwTimeTrendPoint[] };
export type HwTimeTrendData = { rows: HwTimeTrendRow[]; limits: { maxRows: number } };
/** No key lists L1 rows (EquipmentID × Module), `drillModule` L2 rows (EquipmentID × sub-item, with MEG), both keys L3 rows. */
export const MOTION_EQUIPMENT_KEY = 'motionEquipment';
export type HwTimeTableFilter = HwTimeDrill & { [MOTION_EQUIPMENT_KEY]?: readonly string[] };
/** Platform equipment ID rule (#3448, `@ap/contracts`): ASCII letters and digits, 1–10 characters (never `.` or `/`), so row and trend ids can append `.H1`. */
const EQUIPMENT_ID = EQUIPMENT_ID_PATTERN.source.replace(/^\^|\$$/g, '');
export const HW_TIME_EQUIPMENT_ID_PATTERN = EQUIPMENT_ID_PATTERN;
/** A table row also carries each series value as a flat field (`row['PM1']`, `row['Dechuck']`) so the server and the table sort it. */
export type HwTimeTableRow = HwTimeRow & { [seriesId: string]: unknown };
export type HwTimeTableParams = HwTimeTableFilter & PageQuery;
export type HwTimeTableData = PageResult<HwTimeTableRow>;
export type HwTimeExportParams = HwTimeTableFilter & { ids: string[] | null; sorting: PageSort[] };
export type HwTimeExportRow = HwTimeTableRow;

/**
 * Hierarchy ID rule (#3347): a Module type, Module or Motion ID is any non-blank text (spaces and non-ASCII names such as Korean allowed) that
 * does not start with `~` (the page-key «none» marker) and contains no NUL, no `/` (the trend path separator `Module/Motion`) and no ` · `
 * (the row label separator). The table's fixed column IDs are reserved, because a series value is also a flat field of the table row and a
 * sort selector. A reply that breaks either rule is a contract error for the whole hierarchy.
 */
export const HW_TIME_RESERVED_SERIES_IDS = ['equipmentId', 'subItem', 'judgement', 'total'] as const;
export const isHwTimeHierarchyId = (value: string): boolean =>
  value.trim().length > 0 && !value.startsWith('~') && !value.includes('\0') && !value.includes('/') && !value.includes(' · ') &&
  !(HW_TIME_RESERVED_SERIES_IDS as readonly string[]).includes(value);

export type HwTimeModuleType = {
  id: string;
  modules: readonly string[];
  motions: readonly string[];
  modulesByMotion: Readonly<Record<string, readonly string[]>>;
};

export const HW_TIME_MOTION_COLORS = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'] as const;
export type HwTimeMotionColor = typeof HW_TIME_MOTION_COLORS[number];
export type HwTimeMotionColors = Readonly<Record<string, HwTimeMotionColor>>;

/**
 * HTM judgement status, decided by the server (#1794): `over` = the Motion average is above the HTM upper bound, `under` = below the lower
 * bound (a weaker caution than `over`), `unjudgeable` = no judgement (see `HtmUnjudgeableReason`).
 * A Module's status is the roll-up of its Motions (`rollUpHtm`), in priority order:
 * `over` > `under` > unmeasured (`unjudgeable` with `value: null`) > `normal` > measured without criteria (`unjudgeable` with `value !== null`).
 * When a Motion in the judged set has no value (`value: null`) and the remaining Motions are normal, the rolled-up status is `unjudgeable`.
 * The screen draws the status as given and never compares a value with the bounds itself.
 */
export const HTM_STATUSES = ['normal', 'over', 'under', 'unjudgeable'] as const;
export type HtmStatus = typeof HTM_STATUSES[number];
export const verdictCodec = {
  decode: (raw: string): HtmStatus | null => HTM_STATUSES.find(status => status === raw) ?? null,
};
export const dateCodec = {
  decode: (raw: string): string | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const parsed = new Date(`${raw}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw ? raw : null;
  },
};
/** A wall-clock day intersects the half-open applied range. No local timezone conversion. */
export function validPanelDate(raw: string, from?: string | null, to?: string | null): boolean {
  if (!dateCodec.decode(raw) || !from || !to) return false;
  const start = `${raw}T00:00:00`;
  return raw >= from.slice(0, 10) && start < to;
}
/**
 * Why a value is not judged: `recipe-unsplit` = the statistics are not split by Recipe/PPID yet; `no-criteria` = no HTM is registered for the key;
 * `not-measured` = HTM criteria exist, but at least one Motion in the judged set has no measurement (`value: null`).
 * Priority: `recipe-unsplit` > `no-criteria` > `not-measured`.
 */
export type HtmUnjudgeableReason = 'recipe-unsplit' | 'no-criteria' | 'not-measured';
/**
 * One server judgement: the averaged value (seconds), the HTM bounds of its key (Maker + Model + PPID + Recipe + Module + Motion; `null` when
 * unknown) and the status. `reason`, when present, explains an `unjudgeable` status; omitted means plain unjudgeable. On a rolled-up Module
 * with `reason: 'not-measured'`, `partial: true` marks a partly measured set (some Motions measured, some unmeasured); omitted means a single
 * Motion or all unmeasured.
 */
export type HtmJudgement = {
  value: number | null;
  lower: number | null;
  upper: number | null;
  status: HtmStatus;
  reason?: HtmUnjudgeableReason;
  partial?: boolean;
};

const HTM_STATUS_PRIORITY: Record<HtmStatus, number> = { over: 4, under: 3, normal: 1, unjudgeable: 0 };
const HTM_UNMEASURED_PRIORITY = 2;
const HTM_REASON_PRIORITY: Record<HtmUnjudgeableReason, number> = { 'recipe-unsplit': 3, 'no-criteria': 2, 'not-measured': 1 };

function htmItemPriority(item: HtmJudgement): number {
  if (item.status === 'unjudgeable' && item.value === null) return HTM_UNMEASURED_PRIORITY;
  return HTM_STATUS_PRIORITY[item.status];
}

/** Single roll-up rule shared by server mocks and client panels that judge checked Motions. */
export function rollUpHtm(value: number | null, items: readonly HtmJudgement[]): HtmJudgement {
  const worst = items.reduce<HtmJudgement | null>((best, item) => {
    if (!best) return item;
    return htmItemPriority(item) > htmItemPriority(best) ? item : best;
  }, null);
  if (!worst || worst.status === 'unjudgeable') {
    let reason: HtmUnjudgeableReason | undefined;
    for (const item of items) {
      if (item.status !== 'unjudgeable' || !item.reason) continue;
      if (!reason || HTM_REASON_PRIORITY[item.reason] > HTM_REASON_PRIORITY[reason]) reason = item.reason;
    }
    const partial = reason === 'not-measured' && items.some(item => item.value !== null || item.partial === true);
    return { value, lower: null, upper: null, status: 'unjudgeable', ...(reason ? { reason } : {}), ...(partial ? { partial: true } : {}) };
  }
  return { value, lower: null, upper: null, status: worst.status };
}

export const HW_TIME_UNIT = HW_TIME_MESSAGES.endpointHwTimeUnit;
export const HW_TIME_MAX_ROWS = { level: 120, export: 120 } as const;
/** The eight-row cap keeps request URLs short and multi-row trends legible. */
export const HW_TIME_MAX_TREND_ROWS = 8;
export const HW_TIME_ROW_ID_PATTERN = new RegExp(`^${EQUIPMENT_ID}\\.H[1-4]$`);

/** `hwTime.trend` ids: a sub-item row (`PM01.H1`) or an equipment total (`PM01`, the sum over its four sub-items). */
export const HW_TIME_TREND_ID_PATTERN = new RegExp(`^${EQUIPMENT_ID}(?:\\.H[1-4])?$`);

export function isHwTimeRowId(value: unknown): value is string {
  return typeof value === 'string' && HW_TIME_ROW_ID_PATTERN.test(value);
}

export function isHwTimeTrendId(value: unknown): value is string {
  return typeof value === 'string' && HW_TIME_TREND_ID_PATTERN.test(value);
}

const PERMISSION = menuPermission('analytics:view');
/** Applied Context for the four HW Time menus. Values are synthetic with no Job axis, so ppid/recipe are unsupported (#2072). */
export const HW_TIME_CONTEXT = {
  time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply',
} as const;
export const HW_TIME_TARGET_KEYS = ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] as const;
const common = {
  menuId: 'hw-time', permission: PERMISSION, requiresScope: true,
  context: HW_TIME_CONTEXT,
  requiredAnyContext: HW_TIME_TARGET_KEYS,
  kinds: ['collection', 'processing_delay', 'coverage'],
  mergeTimeDomain: true,
} as const;

const tableFilterKeys = { moduleType: true, drillModule: true, drillMotion: true, [MOTION_EQUIPMENT_KEY]: true } as const;

export const hwTime = {
  levelRows: defineEndpoint<HwTimeTableFilter, HwTimeLevelData>({
    ...common,
    id: 'hwTime.levelRows',
    paramKeys: tableFilterKeys,
  }),
  trend: defineEndpoint<{ rowIds: string[]; moduleType?: string }, HwTimeTrendData>({
    ...common,
    id: 'hwTime.trend',
    paramKeys: { moduleType: true, rowIds: true },
  }),
  tableRows: defineEndpoint<HwTimeTableParams, HwTimeTableData>({
    ...common,
    id: 'hwTime.tableRows',
    paramKeys: { ...tableFilterKeys, page: true, pageSize: true, sorting: true },
  }),
  exportRows: defineEndpoint<HwTimeExportParams, HwTimeTableRow[]>({
    ...common,
    id: 'hwTime.exportRows',
    paramKeys: { ...tableFilterKeys, ids: true, sorting: true },
    limits: { maxRows: HW_TIME_MAX_ROWS.export },
  }),
} as const;

// W-2329: overview contracts. Kept together for the parallel View integration.
export type HwTimeMatrixParams = { moduleType: string; runCounts?: true };
export type HwTimeMotionParams = { moduleType: string; drillModule: string };
export type HwTimeRunParams = HwTimeMotionParams & { drillMotion: string; verdict?: HtmStatus; date?: string };
/** Input cap on the `equipmentIds` parameter of `hwTime.runs` for lent Configuration comparison charts (not a menu `limits.maxEquipment`). */
export const HW_TIME_LENT_EQUIPMENT_LIMIT = 20;
/** Overview population limit enforced via `limits.maxEquipment` on overview endpoints; distinct from the lent input cap (20) and mock row cut (24). */
export const HW_TIME_OVERVIEW_EQUIPMENT_LIMIT = 64;
/** The workspace uses its existing population. A lent trend supplies an exact scoped selection. */
export type HwTimeRunQueryParams = HwTimeRunParams & ({ equipmentId?: string; equipmentIds?: never } | { equipmentId?: never; equipmentIds: string[] });
export type HwTimePanelParams = { moduleType?: string; drillModule?: string; drillMotion?: string };
export type HwTimeEquipmentDays = { rows: { equipmentId: string; date: string; judgement: HtmJudgement }[] };
/**
 * Unsampled cycle counts of one Motion for one equipment × Module cell in the applied period.
 * `total` is the ONE count of this meaning: for the same applied Context and period, one equipment, Module and Motion, and no
 * further `verdict`, day or `runId` filter, it equals the sum of `hwTime.motionDays` `count` over all days
 * for that equipment and Motion, and `hwTime.runRows` `total`. `sumSeconds` equals the sum of `hwTime.motionDays` `sumSeconds`
 * over all days; total time is `sumSeconds` and a screen never computes it as average × `total`.
 * `over` and `under` count single cycles judged by the same HTM bounds as the average. A judged Motion carries both, 0 included;
 * an unjudgeable Motion carries neither. A missing key means "not judged" and is never read as 0.
 */
export type HwTimeRunCount = { total: number; sumSeconds: number } & ({ over: number; under: number } | { over?: never; under?: never });
export type HwTimeMatrixCell = {
  equipmentId: string;
  moduleId: string;
  motions: Record<string, HtmJudgement>;
  module: HtmJudgement;
  /** Present only when `runCounts: true` was requested and supported by the server. Absent means "not counted", never 0. */
  runCounts?: Record<string, HwTimeRunCount>;
};
export type HwTimeMatrix = {
  /**
   * Exactly the equipment in the applied population with the requested Module type,
   * in first-appearance order and without duplicates. Include members without measurements
   * or cells. Equipment absent here does not have the requested type.
   * The row domain is this equipment membership × the Modules eligible for the current
   * drill and checks. Motion–Module eligibility comes from `hwTime.hierarchy.modulesByMotion`.
   * An omitted eligible cell is unmeasured. `limits.maxRows` counts equipment–Module
   * observation cells. The adapter returns `too_large` if its cell limit or population
   * gate is exceeded. The population gate can refuse a request below the cell limit.
   */
  equipment: string[];
  modules: string[];
  motions: { id: string; color: HwTimeMotionColor }[];
  cells: HwTimeMatrixCell[]; limits: { maxRows: number };
};
export type HwTimeMotionStats = { rows: { motion: string; judgement: HtmJudgement }[] };
/** Run timestamps are source wall-clock values used for display and period narrowing. Daily records use wall-clock day start. */
export type HwTimeRunObservation = {
  id: string; equipmentId: string; moduleId: string; motion: string; at: string; seconds: number;
  judgement: HtmJudgement;
  /** Aligned Motion observations allow local checked-Motion sums without another request. */
  motions: Record<string, HtmJudgement>; module: HtmJudgement;
};
export type HwTimeRunBounds = { equipmentId: string; moduleId: string; motion: string; lower: number | null; upper: number | null };
export type HwTimeRuns = {
  points: HwTimeRunObservation[];
  /** Full-population daily averages, computed before scatter sampling, with server judgements. */
  daily: HwTimeRunObservation[];
  shown: number; total: number; bounds: HwTimeRunBounds[];
};
/** Full-population server bins in seconds, never the sampled scatter points. */
export type HwTimeDistribution = {
  bins: { start: number; end: number; count: number }[];
  total: number; equipment: number;
  bounds: { lower: number | null; upper: number | null };
};
/** Complete Motion run population grouped by wall-clock day. Bin counts align with the full-period edges. */
export type HwTimeMotionDays = {
  bins: HwTimeDistribution['bins'];
  bounds: HwTimeDistribution['bounds'];
  days: { date: string; equipment: { equipmentId: string; count: number; sumSeconds: number }[]; binCounts: number[] }[];
};
const distributionParams = { moduleType: true, drillModule: true, drillMotion: true, verdict: true, date: true } as const;
/** One run of the «회차 원본 보기» table: the source row behind a run point, without the aligned Motion roll-ups. */
export type HwTimeRunRow = Pick<HwTimeRunObservation, 'id' | 'equipmentId' | 'moduleId' | 'motion' | 'at' | 'seconds' | 'judgement'>;
/**
 * The selection line of #4390 (variant B). `motionDays` takes only `motionEquipment`; `runRows` takes all three keys. `motionEquipment` only narrows the applied Scope and Context population: a well-formed
 * ID outside it is an empty intersection, never extra data. `fromDate`/`toDate` are an inclusive wall-clock day range (D1, same
 * day rule as `date`) that must be given together and intersect the applied period; a range outside the synthetic coverage
 * answers empty like any other measurement read.
 * Shared rule: for equal run params, equipment set and range, and no `runId`, the sum of `motionDays` equipment counts over the days in the
 * range equals `runRows.total`, because both read one unsampled run population. Over the full applied period for one equipment,
 * Module and Motion, without `verdict`, `date` or `runId`, `hwTime.matrix` `runCounts[motion].total` equals that same count and `runRows.total`, and
 * `runCounts[motion].sumSeconds` equals the sum of `motionDays` `sumSeconds` over all days (total time is `sumSeconds`, never
 * average × `total`).
 */
export type HwTimeRunSelection = {
  [MOTION_EQUIPMENT_KEY]?: readonly string[];
  fromDate?: string;
  toDate?: string;
};
/**
 * Opaque run ID narrowing `hwTime.runRows` to zero or one row inside the same applied population, filters and permission.
 * An empty or blank string is refused; any other value is compared as given.
 * Never parse `runId` to find the equipment or any other field.
 */
export type HwTimeRunIdFilter = { runId?: string };
const selectionParams = { [MOTION_EQUIPMENT_KEY]: true, fromDate: true, toDate: true } as const;
/** A day range is whole, well-formed, ordered and intersects the half-open applied period. */
export function validRunDayRange(fromDate: string | undefined, toDate: string | undefined, from?: string | null, to?: string | null): boolean {
  if ((fromDate === undefined) !== (toDate === undefined)) return false;
  if (fromDate === undefined || toDate === undefined) return true;
  if (!dateCodec.decode(fromDate) || !dateCodec.decode(toDate) || fromDate > toDate) return false;
  if (!from || !to) return true;
  return toDate >= from.slice(0, 10) && `${fromDate}T00:00:00` < to;
}
/** HTM key of a bound event (GLOSSARY «HTM»). An omitted or null `ppid` or `recipe` is not shown. */
export type HwTimeHtmKey = { maker: string; model: string; module: string; motion: string; ppid?: string | null; recipe?: string | null };
/**
 * See HW Time contract D16. Each `at` is an audit instant within the requested half-open equipment-clock period.
 * The newest event per bound key ends on the applied bound for that Motion and population. `changes` values are
 * seconds as strings (`null` means no bound). Each row shows its own `htm` key if supplied.
 */
export type HwTimeBoundHistoryEvent = AuditEvent & { actorName?: Text; htm?: HwTimeHtmKey };
export const hwTimeOverview = {
  /**
   * Membership comes from equipment in the applied Scope and Context population, including the
   * period for time-dependent membership. It does not require operation measurements or merge time domains.
   * Return types, their Module and Motion lists, and each Motion's member Modules in order of first
   * appearance in the population, with no duplicate IDs within any list. `modulesByMotion` has
   * exactly one entry for each listed Motion, containing only Modules of that type.
   * A Module absent from a Motion's `modulesByMotion` entry is not applicable to that Motion.
   * A member pair without a measurement is unmeasured.
   * Every ID follows `isHwTimeHierarchyId` (grammar and reserved table column IDs above).
   * An empty outcome (or an empty list) means there are no Module types in the applied population.
   */
  hierarchy: defineEndpoint<Record<string, never>, readonly HwTimeModuleType[]>({
    ...common, id: 'hwTime.hierarchy', paramKeys: {}, mergeTimeDomain: false,
  }),
  /** A successful result includes the complete `modules` and `motions` axes for the requested Module type, including members without observations. */
  matrix: defineEndpoint<HwTimeMatrixParams, HwTimeMatrix>({
    ...common, id: 'hwTime.matrix', paramKeys: { moduleType: true, runCounts: true }, limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  motionStats: defineEndpoint<HwTimeMotionParams, HwTimeMotionStats>({
    ...common, id: 'hwTime.motionStats', paramKeys: { moduleType: true, drillModule: true }, limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  runs: defineEndpoint<HwTimeRunQueryParams, HwTimeRuns>({
    ...common, id: 'hwTime.runs', paramKeys: { moduleType: true, drillModule: true, drillMotion: true, verdict: true, date: true, equipmentId: true, equipmentIds: true },
    limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  equipmentDays: defineEndpoint<HwTimePanelParams, HwTimeEquipmentDays>({
    ...common, id: 'hwTime.equipmentDays', paramKeys: { moduleType: true, drillModule: true, drillMotion: true },
    limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  boundHistory: defineEndpoint<HwTimePanelParams, HwTimeBoundHistoryEvent[]>({
    ...common, id: 'hwTime.boundHistory', paramKeys: { moduleType: true, drillModule: true, drillMotion: true },
  }),
  /** Same run population as `runs`, including the verdict/date panel links, so the histogram counts what the scatter shows. */
  distribution: defineEndpoint<HwTimeRunParams, HwTimeDistribution>({
    ...common, id: 'hwTime.distribution', paramKeys: distributionParams, limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  /** Same run population as `runs`, narrowed by the optional `motionEquipment` set (`HwTimeRunSelection`). */
  motionDays: defineEndpoint<HwTimeRunParams & Pick<HwTimeRunSelection, typeof MOTION_EQUIPMENT_KEY>, HwTimeMotionDays>({
    ...common, id: 'hwTime.motionDays', paramKeys: { ...distributionParams, [MOTION_EQUIPMENT_KEY]: true },
    limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
  /**
   * Every run of the Module × Motion for the equipment selection and day range, page by page, with no sampling (`HwTimeRunSelection`).
   * `total` is the exact count of the filtered population. Sorting uses the first `sorting` key (`seconds`, `at`, `equipmentId`,
   * …), ascending or descending. Ties, and a request without a sort, read in ascending run time (`at`) then run id, so pages
   * neither repeat nor skip a row.
   */
  runRows: defineEndpoint<HwTimeRunParams & HwTimeRunSelection & HwTimeRunIdFilter & PageQuery, PageResult<HwTimeRunRow>>({
    ...common, id: 'hwTime.runRows', paramKeys: { ...distributionParams, ...selectionParams, runId: true, page: true, pageSize: true, sorting: true },
    limits: { maxEquipment: HW_TIME_OVERVIEW_EQUIPMENT_LIMIT },
  }),
} as const;
