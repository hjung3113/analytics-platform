/** Configuration comparison wire contract; targets come from the common Context. */
import { defineEndpoint, isEquipmentId, menuPermission, parseFilterParams, wallClockEpochMs, type GlobalContext, type ColumnFilter, type ColumnFilterSpec, type MatrixNode, type MatrixWindow, type MatrixWindowQuery, type SavedViewSupport } from '@ap/contracts';

/** Same applied Context key set as HW Time; one target key is required. */
export const CONFIGURATION_CONTEXT = {
  time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply',
} as const;
export const CONFIGURATION_TARGET_KEYS = ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] as const;
export const CONFIGURATION_CONTEXT_KEYS = ['time', ...CONFIGURATION_TARGET_KEYS] as const;
export const MIN_EQUIPMENT = 2;
export const MAX_EQUIPMENT = 20;
/** Server refusal messages surfaced through invalid page-key recovery when a URL key falls outside the Context-resolved set. */
export const REF_OUTSIDE_CONTEXT = 'Reference equipment is outside the applied context';
export const FILTER_OUTSIDE_CONTEXT = 'Filter references equipment outside the applied context';

export const DEFAULT_LEVELS = ['module', 'category'];
export const LEVELS = ['module', 'category', 'item', 'filename'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) }));
export const STATUS = ['review', 'diff', 'violation', 'missing', 'all'] as const;
export type CompareStatus = typeof STATUS[number];
export type CompareParams = { mode: 'all' | 'reference'; ref?: string; status: CompareStatus; q: string; asOf: 'latest'; coreOnly?: boolean };
export type ValueState = 'equal' | 'diff' | 'violation' | 'missing' | 'not-comparable';
export type ConfigValue = { value: number | string | null; state: ValueState };
export type LinkedMotion = { moduleType: string; module: string; motion: string };
export type ConfigRow = {
  linkedMotion?: LinkedMotion | null;
  id: string; key: string; module: string; category: string; item: string; filename: string; group: string;
  coreKnown: boolean; diff: boolean; violation: boolean; missing: boolean; notComparable: boolean;
  values: Record<string, ConfigValue>; source: string; collectedAt: string; spec?: { min: number; max: number };
};
export type StatusCounts = Record<CompareStatus, number>;
export type TreeRow = MatrixNode & { axis?: string; parentId?: string; differences: number; item?: ConfigRow };
export type PivotParams = CompareParams & { levels: string[]; filters?: ColumnFilter[] };
export type TreeParams = PivotParams & MatrixWindowQuery;
export type PivotColumn = Omit<ConfigRow, 'values'>;
export type PivotRow = { id: string; values: Record<string, ConfigValue> };
export type PivotResult = { over: true; count: number } | { over: false; count: number; equipment: string[]; columns: PivotColumn[]; rows: PivotRow[] };
// Bound rendered columns for readability because the table does not virtualize them.
export const COLUMN_LIMIT = 200;
/**
 * Item-axis matrix columns that are not equipment. Their ids sit outside the equipment-ID grammar (`^[A-Za-z0-9]{1,10}$`),
 * so a valid equipment ID such as `identity` or `status` can never name the same column.
 */
export const STRUCTURAL_COLUMN = { identity: ':identity', status: ':status', distribution: ':distribution' } as const;
export type TreePage = MatrixWindow<TreeRow> & { equipment: string[]; counts: StatusCounts; totalItems: number; expanded: string[]; firstItem: string | null; sameColumns: string[] };
export type TreeNavigationParams = TreeParams & { focus: string | null; direction: 'previous' | 'next' };
export type TreeNavigation = { focus: string; expanded: string[]; offset: number; ordinal: number; total: number; linkedMotion?: LinkedMotion | null } | null;
export const TREE_WINDOW = 80;
export const ROW_COUNT = 90_000;
export const EXPORT_LIMIT = 10_000;
export const isRowId = (value: string) => /^cfg-\d{6}$/.test(value) && Number(value.slice(4)) < ROW_COUNT;
export const validEquipment = (values: readonly string[]) =>
  values.length >= MIN_EQUIPMENT && values.length <= MAX_EQUIPMENT
  && new Set(values).size === values.length && values.every(isEquipmentId);
export const validLevels = (levels: string[]) => levels.length > 0 && new Set(levels).size === levels.length && levels.every(level => LEVELS.some(option => option.id === level));

/** Equipment can contain both value types across items; typed fields never coerce a string into a number. */
export function filterDeclarations(equipment: readonly string[]) {
  return [
    ...LEVELS.map(level => ({ ...level, spec: { kind: 'text' as const } })),
    ...equipment.flatMap(eq => (['number', 'text'] as const).map(valueKind => ({ id: valueFilterId(eq, valueKind), label: eq, valueKind, spec: { kind: valueKind } }))),
  ];
}
export const filterSpecs = (equipment: readonly string[]): Record<string, ColumnFilterSpec> => Object.fromEntries(filterDeclarations(equipment).map(field => [field.id, field.spec]));
export const readFilters = (values: readonly string[], equipment: readonly string[]) => parseFilterParams(values, filterSpecs(equipment), 'filter');
const VALUE_FILTER_ID = /^value\.([^.]+)\.(number|text)$/;
const valueFilterId = (equipment: string, valueKind: 'number' | 'text') => `value.${equipment}.${valueKind}`;
/** The one grammar of a value-filter field (`value.<equipment ID>.<number|text>`); URL parsing, mock validation and `filterDeclarations` share it. */
export function parseValueFilterId(id: string): { equipment: string; valueKind: 'number' | 'text' } | null {
  const match = VALUE_FILTER_ID.exec(id);
  return match ? { equipment: match[1], valueKind: match[2] as 'number' | 'text' } : null;
}
/** Equipment IDs of syntactically valid value filters, read before the server resolves Context equipment. The field ends at the first `:`; IDs cannot contain one. */
export function filterEquipmentIds(values: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const raw of values) {
    const colon = raw.indexOf(':');
    const field = colon === -1 ? null : parseValueFilterId(raw.slice(0, colon));
    if (field && isEquipmentId(field.equipment)) ids.add(field.equipment);
  }
  return [...ids];
}

/**
 * The retired equipment-selection key of old links (`equipment=EQ01,EQ02`). Declared in `PAGE_KEYS` because the kernel keeps
 * undeclared keys in `extras`, where `pageParam` cannot read them and `setPage({ equipment: null }, { replace: true })` cannot remove them.
 */
export const LEGACY_EQUIPMENT_KEY = 'equipment';

export const TREND_ITEM_KEY = 'trendItem';
export const HW_TREND_ITEM_KEY = 'hwTrendItem';
/** Days picked in the lent HW Time trend (#2763): the receiving analysis selection key of its `trendRange` output. */
export const HW_DAYS_KEY = 'hwDays';
export const HW_TREND_CLOSED = 'off';
export const AXIS_KEY = 'axis';
export const EQUIPMENT_AXIS = 'equipment';
export const PAGE_KEYS = [AXIS_KEY, 'mode', 'ref', 'asOf', 'core', 'status', 'q', 'levels', 'filter', 'hideSameCols', TREND_ITEM_KEY, HW_TREND_ITEM_KEY, HW_DAYS_KEY, LEGACY_EQUIPMENT_KEY];
export const SAVED_VIEW_SUPPORT: SavedViewSupport = { menuId: 'configuration', menuSchemaVersion: 2, contextKeys: [...CONFIGURATION_CONTEXT_KEYS], pageKeys: PAGE_KEYS };
// The synthetic latest value represents the end-of-period snapshot.
const base = {
  menuId: 'configuration', permission: menuPermission('analytics:view'), requiresScope: true,
  context: CONFIGURATION_CONTEXT, requiredAnyContext: CONFIGURATION_TARGET_KEYS,
  kinds: ['collection', 'coverage'] as const, mergeTimeDomain: false,
  // Every endpoint refuses a wider population: the mock engine and the upstream judge the resolved equipment (#4057).
  limits: { maxEquipment: MAX_EQUIPMENT },
};
const conditions = { mode: true, ref: true, status: true, q: true, asOf: true, coreOnly: true, filters: true, levels: true } as const;
export const configurationPivotEndpoint = defineEndpoint<PivotParams, PivotResult>({ ...base, id: 'configuration.pivot', paramKeys: conditions });
export const configurationTreeEndpoint = defineEndpoint<TreeParams, TreePage>({ ...base, id: 'configuration.tree', paramKeys: { ...conditions, expanded: true, offset: true, limit: true } });
export const configurationTreeNavigationEndpoint = defineEndpoint<TreeNavigationParams, TreeNavigation>({ ...base, id: 'configuration.tree-navigation', paramKeys: { ...configurationTreeEndpoint.paramKeys, focus: true, direction: true } });
export const configurationDetailEndpoint = defineEndpoint<TreeParams & { focus: string }, ConfigRow>({ ...base, id: 'configuration.detail', paramKeys: { ...configurationTreeEndpoint.paramKeys, focus: true } });
export const configurationExportEndpoint = defineEndpoint<TreeParams, ConfigRow[]>({ ...base, id: 'configuration.export', paramKeys: configurationTreeEndpoint.paramKeys, limits: { ...base.limits, maxRows: EXPORT_LIMIT } });

export type HistoryParams = { itemId: string; equipment: string[] };
export type HistoryPoint = { at: string; value: number | string | null };
export type ConfigHistory = { item: string; valueType: 'number' | 'string'; series: { equipment: string; points: HistoryPoint[] }[] };

export function historyPeriod({ from, to }: Pick<GlobalContext, 'from' | 'to'>) {
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  const start = wallClockEpochMs(from);
  const end = wallClockEpochMs(to);
  return start !== null && end !== null && start < end ? { from, to, start, end } : null;
}

export const configurationHistoryEndpoint = defineEndpoint<HistoryParams, ConfigHistory>({
  ...base, id: 'configuration.history', paramKeys: { itemId: true, equipment: true },
});

export type LendingParams = { itemId: string };
export type ConfigurationLending = { linkedMotion: LinkedMotion | null };

export const configurationLendingEndpoint = defineEndpoint<LendingParams, ConfigurationLending>({
  ...base, id: 'configuration.lending', paramKeys: { itemId: true },
});
