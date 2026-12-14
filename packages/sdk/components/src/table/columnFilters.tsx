/**
 * Column filters of PlatformDataTable (#556b, ADR-0104, ADR-0105, 06 §15). Internal module: the filter state and the words for a
 * condition (`describeFilter`, `filterInfoRows`). The editor, chips and filter line are `filterEditor.tsx` / `filterLine.tsx`.
 * The table never filters rows itself — it only sends `ColumnFilter[]` to the server (`loadPage`, `export.rows`).
 */
import { useCallback } from 'react';
import { encodeFilterParams, filterParamLimit, formatInstant, instantEpochMs, type ColumnFilter, type ColumnFilterSpec } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { FILTER_OP_LABELS } from './filterOps';
import { pruneUnmet, type InstantEntry, type ResolvedFilterField } from './filterFields';
import { instantToLocalField } from './zonedInstant';
import type { TableViewChange } from './useTableView';

/** Wall-clock `YYYY-MM-DD` ± days (UTC arithmetic on the calendar date only — never an instant, 06 §6.3). */
export function addDays(ymd: string, days: number): string {
  const [year = NaN, month = NaN, day = NaN] = ymd.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + days);
  return date.toISOString().slice(0, 10);
}

const WALL_CLOCK_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** An instant bound in the field's `entry` zone (default: the viewer's, 06 §6.3), with seconds when `entry.precision` is `second`; an unreadable value shows as given instead of failing the render. */
function instantText(value: string, lang: Lang, entry?: InstantEntry): string {
  try {
    if (entry?.precision !== 'second') return formatInstant(value, lang, entry?.timeZone);
    // eslint-disable-next-line ap/no-direct-locale-format -- a second-precision bound shows the seconds it was entered with; formatInstant has no seconds form and precise input keeps its own contract (§6.3).
    return new Date(instantEpochMs(value)).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US', { dateStyle: 'short', timeStyle: 'medium', timeZone: entry.timeZone });
  } catch { return value; }
}

/** The calendar day of a bound that is exactly midnight in the field's zone, else `null`. */
function midnightDay(value: string, entry?: InstantEntry): string | null {
  try {
    const epoch = instantEpochMs(value);
    if (epoch % 1000 !== 0) return null;
    const wall = instantToLocalField(value, entry?.timeZone);
    if (!wall?.endsWith(' 00:00:00')) return null;
    // A repeated midnight reads 00:00 twice; only the first one starts the day, so the second is not a day boundary.
    const before = instantToLocalField(new Date(epoch - 1000).toISOString(), entry?.timeZone);
    const day = wall.slice(0, 10);
    return before && before.slice(0, 10) < day ? day : null;
  } catch { return null; }
}

/** The exclusive wire `to` of a date range as the inclusive day the user typed; anything that is not a plain day (an instant) is not calendar arithmetic. */
export const inclusiveDay = (to: string): string => (WALL_CLOCK_DAY.test(to) ? addDays(to, -1) : to);

/** The list after setting (or, with `null`, removing) one field's condition: order and one slot per field kept, unmet `requires` pruned. */
export function proposeFilters(filters: readonly ColumnFilter[], id: string, next: ColumnFilter | null, fields: readonly ResolvedFilterField[]): ColumnFilter[] {
  const at = filters.findIndex(f => f.id === id);
  const kept = next === null ? filters.filter(f => f.id !== id) : at >= 0 ? filters.map((f, i) => (i === at ? next : f)) : [...filters, next];
  return pruneUnmet(kept, fields);
}

export type FilterLimit = NonNullable<ReturnType<typeof filterParamLimit>>;

/** The codec cap (`FILTER_PARAM_LIMITS`) a list would break under the default page key, or `null`. The editor refuses such an Apply before it writes. */
export function filterListLimit(list: readonly ColumnFilter[]): FilterLimit | null {
  try { return filterParamLimit(encodeFilterParams(list)); } catch { return null; }
}

export function useColumnFilters({ filters, change }: { filters: ColumnFilter[]; change: TableViewChange }, fields: readonly ResolvedFilterField[]) {
  const apply = useCallback((id: string, next: ColumnFilter | null) => {
    // A condition whose `requires` field just lost its condition goes with it (the server would refuse it).
    const list = proposeFilters(filters, id, next, fields);
    change({ filters: list }, 'user');
  }, [filters, fields, change]);
  const clear = useCallback(() => {
    // 모두 지우기 is a user gesture like a chip removal, so the page can also close its focused row.
    change({ filters: [] }, 'user');
  }, [change]);
  const limit = useCallback((id: string, next: ColumnFilter): FilterLimit | null => filterListLimit(proposeFilters(filters, id, next, fields)), [filters, fields]);
  return { filters, apply, clear, limit };
}

/** Readable value of a filter as the user set it (a date range reads inclusive: the wire's exclusive `to` is shown as the day before). */
export function describeFilter(filter: ColumnFilter, spec: ColumnFilterSpec | undefined, lang: Lang, entry?: InstantEntry): string {
  switch (filter.op) {
    case 'contains': return formatText(COMPONENTS_MESSAGES.tableFilterContains, lang, { value: filter.value });
    case 'equals': return formatText(COMPONENTS_MESSAGES.tableFilterEquals, lang, { value: filter.value });
    case 'eq': return `= ${filter.value}`;
    case 'gte': return `≥ ${filter.value}`;
    case 'lte': return `≤ ${filter.value}`;
    // Operators beyond the first editor's two per kind (ADR-0105 vocabulary).
    case 'startsWith': return formatText(COMPONENTS_MESSAGES.tableFilterStartsWith, lang, { value: filter.value });
    case 'endsWith': return formatText(COMPONENTS_MESSAGES.tableFilterEndsWith, lang, { value: filter.value });
    case 'notContains': case 'notEquals': case 'neq': case 'gt': case 'lt': case 'before': case 'after':
      return `${FILTER_OP_LABELS[filter.op][lang]} ${String(filter.value)}`;
    case 'isEmpty': case 'isNotEmpty': return FILTER_OP_LABELS[filter.op][lang];
    case 'notIn': case 'in': {
      const labels = spec?.kind === 'enum' ? new Map(spec.options.map(o => [o.value, o.label])) : new Map<string, string>();
      const text = filter.value.map(v => labels.get(v) ?? v).join(', ');
      return filter.op === 'in' ? text : `${FILTER_OP_LABELS.notIn[lang]} ${text}`;
    }
    case 'between': {
      if (Array.isArray(filter.value)) return `${filter.value[0]} ~ ${filter.value[1]}`;
      if (spec?.kind === 'instant') {
        const { from, to } = filter.value;
        const firstDay = from ? midnightDay(from, entry) : null;
        const endDay = to ? midnightDay(to, entry) : null;
        // Both ends at midnight is a whole-day range: dates only, the exclusive end shown as the day before.
        if (firstDay && endDay && firstDay < endDay) return `${firstDay} ~ ${addDays(endDay, -1)}`;
        return `${from ? instantText(from, lang, entry) : ''} ~ ${to ? instantText(to, lang, entry) : ''}`.trim();
      }
      const from = filter.value.from ?? '';
      const to = filter.value.to ? inclusiveDay(filter.value.to) : '';
      return `${from} ~ ${to}`.trim();
    }
  }
}

/** A filterable field as the XLSX sheet names it: a column (`header`) or a non-column field (`label`). The label comes from exactly one of the two. */
export type FilterInfoField = { id: string; filter?: ColumnFilterSpec; entry?: InstantEntry } & ({ header: string } | { label: string });

/** Rows for the XLSX 조회 정보 sheet: one `[필터 · <label>, value]` per active condition, column or not (the id when no field is known). */
export function filterInfoRows(filters: readonly ColumnFilter[], fields: readonly FilterInfoField[], lang: Lang): [string, string][] {
  return filters.map(f => {
    const field = fields.find(c => c.id === f.id);
    const label = field ? ('label' in field ? field.label : field.header) : f.id;
    return [`${formatText(COMPONENTS_MESSAGES.tableFilterGenericLabel, lang)} · ${label}`, describeFilter(f, field?.filter, lang, field?.entry)];
  });
}
