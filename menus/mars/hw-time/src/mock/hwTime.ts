import { applicableMotionsFor, hasModuleMotion, hasModuleType, MOCK_MODULE_TYPES, MOCK_MOTION_COLORS } from './moduleTypes';
/** Deterministic synthetic HW Time data. The package mock never reads real equipment names or records. */
import { parseDateTime, periodDates, shift, type GlobalContext, type PageSort } from '@ap/contracts';
import { defineMockEndpoint, MockRequestError, type AnyMockEndpoint } from '@ap/mock-server';
import {
  HW_TIME_EQUIPMENT_ID_PATTERN, HW_TIME_MAX_ROWS, HW_TIME_MAX_TREND_ROWS, HW_TIME_MOTION_COLORS, SUB_ITEM_IDS, hwTime, isHwTimeTrendId,
  type HwTimeBlock, type HwTimeDrill, type HwTimeRow, type HwTimeSeries, type HwTimeTableFilter, type HwTimeTableRow,
} from '../endpoints';
import { fixturePeriod } from './fixturePeriod';
import { judge, rollUp } from './htm';
import { motionAverage } from './overview';
import { equipmentNumber as numberOf, syntheticEquipmentIds } from './syntheticEquipment';

type HwTimeModuleType = typeof MOCK_MODULE_TYPES[number];

const typeOf = (params: { moduleType?: string }): HwTimeModuleType => MOCK_MODULE_TYPES.find(type => type.id === params.moduleType) ?? MOCK_MODULE_TYPES[0];
const seriesOf = (ids: readonly string[], kind: 'module' | 'motion' = 'motion'): HwTimeSeries[] => ids.map((id, index) => {
  if (kind === 'motion') return { id, name: id, color: MOCK_MOTION_COLORS[id]! };
  const color = HW_TIME_MOTION_COLORS[index % HW_TIME_MOTION_COLORS.length]!;
  return { id, name: id, color };
});

function seconds(seed: number, phase: number): number {
  return 2.125 + ((seed * 131_071 + phase * 52_429) % 1_000_003) / 10_000;
}

function completeSum(values: readonly (number | null)[]): number | null {
  if (values.length === 0) return null;
  const known = values.filter((value): value is number => value !== null);
  if (known.length !== values.length) return null;
  return known.reduce((sum, value) => sum + value, 0);
}

function totalOf(values: Record<string, number | null>): number | null {
  return completeSum(Object.values(values));
}

function moduleMotions(equipmentId: string, module: string, type: HwTimeModuleType, context: Pick<GlobalContext, 'from' | 'to'>) {
  return applicableMotionsFor(type, module).map(motion => ({
    motion,
    index: (type.motions as readonly string[]).indexOf(motion),
    judgement: motionAverage([equipmentId], { moduleType: type.id, drillModule: module, drillMotion: motion }, context),
  }));
}

function subItemJudgements(equipmentId: string, module: string, type: HwTimeModuleType, context: Pick<GlobalContext, 'from' | 'to'>) {
  const motions = moduleMotions(equipmentId, module, type, context);
  // The mock's H1–H4 rows share the equipment-level Motion mean wherever the sub-item has a measurement.
  const equipmentSeed = numberOf(equipmentId) * SUB_ITEM_IDS.length;
  return SUB_ITEM_IDS.map((_, subIndex) => Object.fromEntries(motions.map(({ motion, index, judgement }) => [
    motion, module === 'PM3' && (equipmentSeed + subIndex + index) % 19 === 0 ? judge(type.id, motion, null) : judgement,
  ])));
}

function aggregate(rows: HwTimeRow[], series: HwTimeSeries[]): HwTimeBlock {
  const dataRows = rows.filter(row => !row.auxiliary);
  const values = Object.fromEntries(series.map(({ id }) => [
    id,
    completeSum(dataRows.map(row => row.values[id] ?? null)),
  ]));
  return {
    series,
    rows,
    totals: { values, total: completeSum(Object.values(values)) },
  };
}

function equipmentRows(equipmentIds: readonly string[], type: HwTimeModuleType, context: Pick<GlobalContext, 'from' | 'to'>): HwTimeRow[] {
  return equipmentIds.map(equipmentId => {
    const judgements = Object.fromEntries(type.modules.map(module => {
      const motions = subItemJudgements(equipmentId, module, type, context).flatMap(Object.values);
      return [module, rollUp(completeSum(motions.map(motion => motion.value)), motions)];
    }));
    const values = Object.fromEntries(Object.entries(judgements).map(([module, judgement]) => [module, judgement.value]));
    return { id: equipmentId, equipmentId, values, total: totalOf(values), judgements };
  });
}

function moduleRows(equipmentIds: readonly string[], module: string, includeMeg: boolean, type: HwTimeModuleType, context: Pick<GlobalContext, 'from' | 'to'>): HwTimeRow[] {
  return equipmentIds.flatMap(equipmentId => {
    const rows: HwTimeRow[] = subItemJudgements(equipmentId, module, type, context).map((judgements, subItemIndex) => {
      const subItem = SUB_ITEM_IDS[subItemIndex]!;
      const values = Object.fromEntries(Object.entries(judgements).map(([motion, judgement]) => [motion, judgement.value]));
      return {
        id: `${equipmentId}.${subItem}`,
        equipmentId,
        subItem,
        values,
        total: totalOf(values),
        judgements,
      } satisfies HwTimeRow;
    });
    if (includeMeg) {
      const moduleIndex = (type.modules as readonly string[]).indexOf(module);
      const label = String(seconds(numberOf(equipmentId) * 4, 251 + moduleIndex));
      rows.push({ id: `${equipmentId}.MEG`, equipmentId, auxiliary: { kind: 'MEG', label }, values: {}, total: null });
    }
    return rows;
  });
}

function detailRows(equipmentIds: readonly string[], module: string, motion: string, type: HwTimeModuleType, context: Pick<GlobalContext, 'from' | 'to'>): HwTimeRow[] {
  if (!hasModuleMotion(type.id, module, motion)) return [];
  return moduleRows(equipmentIds, module, false, type, context).map(row => {
    const value = row.values[motion] ?? null;
    const values = { [motion]: value };
    return { ...row, values, total: totalOf(values), judgements: { [motion]: row.judgements![motion]! } };
  });
}

function validateDrill(drill: HwTimeDrill): string | null {
  const type = typeOf(drill);
  if (drill.moduleType !== undefined && !MOCK_MODULE_TYPES.some(type => type.id === drill.moduleType)) return 'moduleType is not supported';
  if (drill.drillModule !== undefined && !(type.modules as readonly string[]).includes(drill.drillModule)) return 'drillModule is not supported by moduleType';
  if (drill.drillMotion !== undefined && !(type.motions as readonly string[]).includes(drill.drillMotion)) return 'drillMotion is not supported by moduleType';
  if (drill.drillMotion !== undefined && drill.drillModule === undefined) return 'drillMotion requires drillModule';
  return null;
}

function validateTableFilter(params: HwTimeTableFilter) {
  const { motionEquipment } = params;
  if (motionEquipment !== undefined && (!Array.isArray(motionEquipment)
    || motionEquipment.some(id => typeof id !== 'string' || !HW_TIME_EQUIPMENT_ID_PATTERN.test(id)))) return 'motionEquipment must be a set of equipment IDs';
  return validateDrill(params);
}

function tableEquipment(equipment: Parameters<typeof syntheticEquipmentIds>[0], params: HwTimeTableFilter) {
  const { motionEquipment } = params;
  const moduleType = typeOf(params).id;
  const selected = motionEquipment === undefined ? undefined : new Set(motionEquipment);
  return syntheticEquipmentIds(equipment.filter(({ equipmentId }) =>
    (!selected || selected.has(equipmentId)) && hasModuleType(equipmentId, moduleType)));
}

function levelRows(equipmentIds: readonly string[], drill: HwTimeDrill, context: Pick<GlobalContext, 'from' | 'to'>) {
  const type = typeOf(drill);
  const invalid = validateDrill(drill);
  if (invalid) throw new Error(invalid);

  if (drill.drillModule === undefined) {
    return { ...aggregate(equipmentRows(equipmentIds, type, context), seriesOf(type.modules, 'module')), level: 0 as const, moduleType: type.id, limits: { maxRows: HW_TIME_MAX_ROWS.level } };
  }

  const module = drill.drillModule!;
  if (drill.drillMotion === undefined) {
    return { ...aggregate(moduleRows(equipmentIds, module, true, type, context), seriesOf(type.motions)), level: 1 as const, moduleType: type.id, limits: { maxRows: HW_TIME_MAX_ROWS.level } };
  }

  const contextRows = aggregate(moduleRows(equipmentIds, module, false, type, context), seriesOf(type.motions));
  const motion = drill.drillMotion!;
  const detailSeries = seriesOf(type.motions).filter(series => series.id === motion);
  const detail = aggregate(detailRows(equipmentIds, module, motion, type, context), detailSeries);
  return {
    ...contextRows,
    level: 2 as const,
    moduleType: type.id,
    context: contextRows,
    detail,
    limits: { maxRows: HW_TIME_MAX_ROWS.level },
  };
}

function validateTrend(rowIds: string[]): string | null {
  if (!Array.isArray(rowIds)) return 'rowIds must be an array';
  if (rowIds.length > HW_TIME_MAX_TREND_ROWS) return `rowIds may contain at most ${HW_TIME_MAX_TREND_ROWS} rows`;
  if (rowIds.some(rowId => !isHwTimeTrendId(rowId))) return 'rowIds must be equipment IDs, optionally with .H1–.H4';
  return null;
}

/**
 * A sub-item's daily total over all Modules and Motions: the latest day equals its L1 total (the measured values summed, as the
 * table shows them per Module), earlier days vary deterministically within ±15% so a trend reads next to the table value.
 Without any measured value every day is null.
 */
function subItemTrend(seed: number, total: number | null, days: number): (number | null)[] {
  // Anchor the existing sample values to the end of the period, even when earlier days are added.
  const originalLastDayIndex = 7;
  const variationSteps = 301;
  return Array.from({ length: days }, (_, dayIndex) => {
    if (total === null) return null;
    const daysBeforeLast = days - 1 - dayIndex;
    if (daysBeforeLast === 0) return total;
    const step = (seed * 37 + (originalLastDayIndex - daysBeforeLast) * 53) % variationSteps;
    return total * (1 + ((step + variationSteps) % variationSteps - 150) / 1_000);
  });
}

/** A sub-item id gives its own daily values; an equipment id gives their per-day sum over H1–H4. */
function trendValues(id: string, type: HwTimeModuleType, days: number, context: Pick<GlobalContext, 'from' | 'to'>): (number | null)[] {
  const [equipmentId, subItem] = id.split('.H');
  const equipmentSeed = numberOf(equipmentId!) * SUB_ITEM_IDS.length;
  const modules = type.modules.map(module => subItemJudgements(equipmentId!, module, type, context));
  const indices = subItem === undefined ? SUB_ITEM_IDS.map((_, index) => index) : [Number(subItem) - 1];
  const items = indices.map(index => {
    const measured = modules.flatMap(judgements => Object.values(judgements[index]!)).flatMap(motion => motion.value ?? []);
    return subItemTrend(equipmentSeed + index, completeSum(measured), days);
  });
  return items[0]!.map((_, dayIndex) => completeSum(items.map(item => item[dayIndex]!)));
}

const MAX_SYNTHETIC_TREND_DAYS = 366;

function trendRows(equipmentIds: readonly string[], rowIds: string[], context: GlobalContext, type: HwTimeModuleType) {
  const limits = { maxRows: HW_TIME_MAX_TREND_ROWS };
  const hoursPerDay = 24;
  const dayMs = hoursPerDay * 3_600_000;
  const dayCount = ({ start, end }: ReturnType<typeof periodDates>) =>
    (parseDateTime(`${end}T00:00:00`, 'to').getTime() - parseDateTime(`${start}T00:00:00`, 'from').getTime()) / dayMs + 1;
  const requestedDates = periodDates({ from: context.from!, to: context.to! });
  const requestedDays = dayCount(requestedDates);
  if (requestedDays > MAX_SYNTHETIC_TREND_DAYS) {
    throw new MockRequestError(`hw_time_trend_days_limit: ${requestedDays}/${MAX_SYNTHETIC_TREND_DAYS}`, 'too_large');
  }

  const overlap = fixturePeriod(context);
  if (!overlap) return { rows: [], limits };
  const clipped = context.from !== overlap.from || context.to !== overlap.to;
  const datesInCoverage = clipped ? periodDates(overlap) : requestedDates;
  const days = clipped ? dayCount(datesInCoverage) : requestedDays;
  const firstDay = `${datesInCoverage.start}T00:00:00`;
  const dates = Array.from({ length: days }, (_, index) => shift(firstDay, index * hoursPerDay).slice(0, 10));
  return {
    rows: rowIds.filter(id => equipmentIds.includes(id.split('.')[0]!)).map(id => {
      const values = trendValues(id, type, dates.length, context);
      return {
        id,
        points: values.map((value, dayIndex) => ({ at: dates[dayIndex]!, value })),
      };
    }),
    limits,
  };
}

/** The rows of the level the drill keys name, each with its series values as flat fields. */
function tableLevelRows(equipmentIds: readonly string[], drill: HwTimeDrill, context: Pick<GlobalContext, 'from' | 'to'>): HwTimeTableRow[] {
  const type = typeOf(drill);
  const rows = drill.drillModule === undefined ? equipmentRows(equipmentIds, type, context)
    : drill.drillMotion === undefined ? moduleRows(equipmentIds, drill.drillModule!, true, type, context)
      : detailRows(equipmentIds, drill.drillModule!, drill.drillMotion!, type, context);
  return rows.map(row => ({ ...row, ...row.values }));
}

/** First sort key only; unmeasured and missing values come last in either direction and ties keep the stable id order. */
function sortTableRows(rows: HwTimeTableRow[], sorting: PageSort[]): HwTimeTableRow[] {
  const s = sorting[0];
  return [...rows].sort((a, b) => {
    if (s) {
      const av = a[s.id] ?? null; const bv = b[s.id] ?? null;
      if (av === null || bv === null) { if (av !== bv) return av === null ? 1 : -1; }
      else if (av !== bv) return ((av as number | string) < (bv as number | string) ? -1 : 1) * (s.desc ? -1 : 1);
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function tableRows(equipmentIds: readonly string[], drill: HwTimeDrill, page: number, pageSize: number, sorting: PageSort[], context: Pick<GlobalContext, 'from' | 'to'>) {
  const sorted = sortTableRows(tableLevelRows(equipmentIds, drill, context), sorting);
  return { rows: sorted.slice(page * pageSize, (page + 1) * pageSize), total: sorted.length };
}

function exportRows(equipmentIds: readonly string[], drill: HwTimeDrill, ids: string[] | null, sorting: PageSort[], context: Pick<GlobalContext, 'from' | 'to'>) {
  const rows = tableLevelRows(equipmentIds, drill, context);
  return sortTableRows(ids === null ? rows : rows.filter(row => ids.includes(row.id)), sorting);
}

export const hwTimeMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(hwTime.levelRows, {
    handle: ({ params, equipment, context }) => levelRows(fixturePeriod(context) ? tableEquipment(equipment, params) : [], params, context),
    validate: ({ params }) => validateTableFilter(params),
    isEmpty: data => data.rows.length === 0,
  }),
  defineMockEndpoint(hwTime.trend, {
    handle: ({ params, context, equipment }) => trendRows(tableEquipment(equipment, params), params.rowIds, context, typeOf(params)),
    validate: ({ params }) => validateDrill({ moduleType: params.moduleType }) ?? validateTrend(params.rowIds),
    isEmpty: data => data.rows.length === 0,
  }),
  defineMockEndpoint(hwTime.tableRows, {
    handle: ({ params, equipment, context }) => tableRows(fixturePeriod(context) ? tableEquipment(equipment, params) : [], params, params.page, params.pageSize, params.sorting, context),
    validate: ({ params }) => validateTableFilter(params),
    isEmpty: data => data.rows.length === 0,
  }),
  defineMockEndpoint(hwTime.exportRows, {
    handle: ({ params, equipment, context }) => exportRows(fixturePeriod(context) ? tableEquipment(equipment, params) : [], params, params.ids, params.sorting, context),
    validate: ({ params }) => {
      const invalidFilter = validateTableFilter(params);
      if (invalidFilter) return invalidFilter;
      if (params.ids !== null && (!Array.isArray(params.ids) || params.ids.some(id => typeof id !== 'string'))) return 'ids must be a string array or null';
      return null;
    },
    isEmpty: data => data.length === 0,
  }),
];
