import { commonMessages, importMessages, itemMessages, modelsMessages } from '../../messages';
import { useI18n, type Lang } from '@ap/kernel';
import { useMemo } from 'react';
import type { ApiResponse, ColumnFilter, ColumnFilterSpec, GroupedPageResult, TableQuery } from '@ap/contracts';
import { PlatformDataTable, type PlatformColumn, type TableExportRequest } from '@ap/components';
import { StatusBadge } from '@ap/ui';
import {
  IMPORT_APPLY_STATUSES, IMPORT_PLAN_STATES, type ImportApplyStatus, type ImportDetail, type ImportDetailParams, type ImportJobView, type ImportPlanState, type ImportRowView,
} from '../../endpoints';
import { APPLY_LABEL, DETAIL_PAGE_SIZE, PLAN_LABEL, applyErrorText, cellOf, fetchAllRows, rowErrorText } from './importModel';

type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';
const PLAN_TONE: Record<ImportPlanState, Tone> = { pending: 'neutral', new: 'success', update: 'info', unchanged: 'neutral', conflict: 'warning', error: 'danger' };
const APPLY_TONE: Record<ImportApplyStatus, Tone> = { applied: 'success', unchanged: 'neutral', skipped: 'neutral', excluded: 'neutral', unresolved: 'warning', conflict: 'warning', failed: 'danger' };
const planSpec = (lang: Lang): ColumnFilterSpec => ( { kind: 'enum', options: IMPORT_PLAN_STATES.filter(s => s !== 'pending').map(value => ({ value, label: PLAN_LABEL[value][lang] })), ops: ['in', 'notIn'] });
const applySpec = (lang: Lang): ColumnFilterSpec => ( { kind: 'enum', options: IMPORT_APPLY_STATUSES.map(value => ({ value, label: APPLY_LABEL[value][lang] })), ops: ['in', 'notIn'] });

const IMPORT_STATE_SIZE = { ko: 116, en: 146 } as const;

/** What the row will do, in a sentence: row errors, or the maker and processes it brings along. */
export function planNote(row: ImportRowView, lang: Lang = 'ko'): string {
  if (row.errors.length > 0) return row.errors.map(error => rowErrorText(error, lang)).join(' ');
  const parts: string[] = [];
  if (row.creates?.vendor !== undefined) parts.push(importMessages.newMaker(row.creates.vendor)[lang]);
  if (row.creates && row.creates.processes.length > 0) parts.push(importMessages.newProcesses(row.creates.processes)[lang]);
  if (parts.length > 0) return importMessages.addParents(parts.join(' · '))[lang];
  if (row.planState === 'conflict') return importMessages.resolveBelow[lang];
  return '';
}

export function importColumns(mode: 'plan' | 'result', mapping: Record<string, string> | null, lang: Lang = 'ko'): PlatformColumn<ImportRowView>[] {
  const text = (kind: 'vendor' | 'model' | 'process') => (r: ImportRowView) => cellOf(r, kind, mapping);
  const first: PlatformColumn<ImportRowView>[] = [
    { id: 'rowNo', header: importMessages.row[lang], size: 64, align: 'right', cell: r => <span className="tabular">{r.rowNo}</span>, exportValue: r => r.rowNo },
    { id: 'vendor', header: importMessages.makerName[lang], size: 150, sortable: false, cell: text('vendor'), exportValue: text('vendor') },
    { id: 'process', header: importMessages.processName[lang], size: 170, sortable: false, cell: text('process'), exportValue: text('process') },
    { id: 'model', header: modelsMessages.name[lang], size: 170, sortable: false, cell: text('model'), exportValue: text('model') },
  ];
  if (mode === 'plan') {
    const note = (row: ImportRowView) => planNote(row, lang);
    return [...first,
      { id: 'planState', header: importMessages.checkResults[lang], size: IMPORT_STATE_SIZE[lang], sortable: false, filter: planSpec(lang), filterPinned: 1, exportValue: r => PLAN_LABEL[r.planState][lang], cell: r => <StatusBadge tone={PLAN_TONE[r.planState]}>{PLAN_LABEL[r.planState][lang]}</StatusBadge> },
      { id: 'note', header: commonMessages.content[lang], size: 360, sortable: false, cell: note, exportValue: note }];
  }
  const label = (r: ImportRowView) => (r.applyStatus ? APPLY_LABEL[r.applyStatus][lang] : '—');
  return [...first,
    { id: 'applyStatus', header: importMessages.applyResults[lang], size: IMPORT_STATE_SIZE[lang], sortable: false, filter: applySpec(lang), filterPinned: 1, exportValue: label, cell: r => (r.applyStatus ? <StatusBadge tone={APPLY_TONE[r.applyStatus]}>{APPLY_LABEL[r.applyStatus][lang]}</StatusBadge> : '—') },
    { id: 'note', header: itemMessages.reason[lang], size: 360, sortable: false, exportValue: r => applyErrorText(r.applyError, lang), cell: r => applyErrorText(r.applyError, lang) }];
}

type Fetch = (params: ImportDetailParams, signal?: AbortSignal) => Promise<ApiResponse<ImportDetail>>;

/**
 * Plan or result rows of one job, paged on the server (default 25 here, the contract allows 200). Export reads every
 * page (200 each, the job holds at most 1,000 rows) with the table's filters and selection, and passes a failed answer on as it is.
 */
export function ImportRowsTable({ mode, jobId, mapping, fetchDetail, title }: {
  mode: 'plan' | 'result'; jobId: string; mapping: Record<string, string> | null; fetchDetail: Fetch; title: string;
}) {
  const { lang } = useI18n();
  const columns = useMemo(() => importColumns(mode, mapping, lang), [mode, mapping, lang]);
  const loadPage = async (query: TableQuery, signal: AbortSignal): Promise<ApiResponse<GroupedPageResult<ImportRowView>>> => {
    const res = await fetchDetail({ jobId, page: query.page, pageSize: query.pageSize, sorting: query.sorting, ...(query.filters ? { filters: query.filters } : {}) }, signal);
    return { ...res, data: res.data ? { rows: res.data.rows, total: res.data.total } : null };
  };
  const exportRows = async (request: TableExportRequest, signal: AbortSignal): Promise<ApiResponse<ImportRowView[]>> => {
    const filters: ColumnFilter[] | undefined = request.scope.kind === 'selected' ? undefined : request.filters;
    const answers: ApiResponse<ImportDetail>[] = [];
    const all = await fetchAllRows(async page => {
      const answer = await fetchDetail({ jobId, ...page, sorting: [{ id: 'rowNo', desc: false }] }, signal);
      answers.push(answer);
      return answer;
    }, filters, DETAIL_PAGE_SIZE);
    const base = { assessments: [], trust: null, correlationId: '' };
    if (!all.ok) return { ...base, ...answers.at(-1), outcome: all.outcome as ApiResponse<never>['outcome'], data: null };
    const { scope } = request;
    const rows = scope.kind === 'selected' ? all.rows.filter(r => scope.ids.includes(String(r.rowNo)))
      : scope.kind === 'all' ? all.rows.filter(r => !scope.excludedIds.includes(String(r.rowNo))) : all.rows;
    return { ...base, outcome: rows.length === 0 ? 'empty' : 'ok', data: rows };
  };
  return <PlatformDataTable<ImportRowView>
    title={title} ariaLabel={title} columns={columns} getRowId={r => String(r.rowNo)} preferenceKey={`log-knowledge-import:${mode}:v1`} pageSize={25}
    loadPage={loadPage} export={{ rows: exportRows }} height={420}
  />;
}

export type { ImportJobView };
