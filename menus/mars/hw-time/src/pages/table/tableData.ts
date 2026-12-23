import { formatText } from '@ap/kernel';
import { HW_TIME_MESSAGES } from '../../messages';
import { parseTableSort, tableExportParams, type TableExportRequest } from '@ap/components';
import { HW_TIME_RESERVED_SERIES_IDS, HW_TIME_UNIT, type HwTimeDrill, type HwTimeLevelData, type HwTimeRow, type HwTimeTableFilter } from '../../endpoints';
import { formatSeconds, missingText } from '../../shared/format';

export type TableLevel = 0 | 1 | 2;

const SERIES_SORT_PREFIX = 'series_';
const FIXED_COLUMNS: readonly string[] = HW_TIME_RESERVED_SERIES_IDS;

/** Keep existing sort keys where the SDK accepts them. Escape the others in a reserved namespace. */
export function seriesColumnId(id: string): string {
  if (!id.startsWith(SERIES_SORT_PREFIX) && !FIXED_COLUMNS.includes(id) && parseTableSort(`${id}:asc`, [id]).ok) return id;
  return SERIES_SORT_PREFIX + Array.from(id, char => char.codePointAt(0)?.toString(16)).join('_');
}

export function sortFields(series: readonly string[], level: TableLevel): ReadonlyMap<string, string> {
  return new Map([
    ['equipmentId', 'equipmentId'], ...(level === 0 ? [] : [['subItem', 'subItem']] as const), ['total', 'total'],
    ...series.map(id => [seriesColumnId(id), id] as const),
  ]);
}

export const levelOf = (module: string | null, motion: string | null): TableLevel => (module === null ? 0 : motion === null ? 1 : 2);

export const drillParams = (module: string | null, motion: string | null): HwTimeDrill => ({
  ...(module ? { drillModule: module } : {}), ...(module && motion ? { drillMotion: motion } : {}),
});

/** The rows the level response lists, for the empty/partial states and the drawer's row. */
export function levelRowsOf(data: HwTimeLevelData): HwTimeRow[] {
  return data.level === 2 ? data.detail?.rows ?? [] : data.rows;
}

/** The unit the export file carries; the cell shows the value, the column header names the unit. */
export const unitOf = (lang: 'ko' | 'en') => HW_TIME_UNIT[lang];

/**
 * Column widths (px) by level: every column is sized so L1/L2 show 합계 at 1440 wide without a horizontal scroll while the drawer is closed.
 * L1 has only four value columns, so they get room for a four-digit value with two decimals on one line; L2/L3 keep the narrower sizes.
 */
export const columnSizeOf = (level: number) => level === 0
  ? { equipmentId: 128, subItem: 88, value: 124, total: 124 } as const
  : { equipmentId: 112, subItem: 88, value: 100, total: 112 } as const;

/** What an export file carries for a value: the number the cell shows, read back from `formatSeconds` so both round by one rule (#4570), `미측정` for a missing one. `+ 0` turns `-0` into `0`. */
export const exportNumber = (value: number | null | undefined, lang: 'ko' | 'en'): number | string => value === null || value === undefined ? missingText(lang) : Number(formatSeconds(value, lang).replaceAll(',', '')) + 0;

export function valueText(value: number | null | undefined, lang: 'ko' | 'en'): string {
  return value === null || value === undefined ? missingText(lang) : formatSeconds(value, lang);
}

/** MEG rows show their label in the sub-item cell, two decimals and the unit like the stack bars. */
export function auxiliaryText(row: HwTimeRow, lang: 'ko' | 'en'): string {
  const seconds = Number(/-?\d+(?:\.\d+)?\s*$/.exec(row.auxiliary?.label ?? '')?.[0]);
  return `${row.auxiliary?.kind ?? ''}${Number.isFinite(seconds) ? ` ${formatSeconds(seconds, lang)} ${unitOf(lang)}` : ''}`;
}

export function exportParams(drill: HwTimeTableFilter, request: TableExportRequest) {
  return { ...drill, ...tableExportParams(request) };
}

/** Readable page filters for the 조회 정보 sheet. */
export function exportFilterSummary(module: string | null, motion: string | null, ko: boolean): [string, string][] {
  return [['Module', module ?? (formatText(HW_TIME_MESSAGES.tableDataAll, (ko ? 'ko' : 'en')))], ['Motion', motion ?? (formatText(HW_TIME_MESSAGES.tableDataAll2, (ko ? 'ko' : 'en')))]];
}
