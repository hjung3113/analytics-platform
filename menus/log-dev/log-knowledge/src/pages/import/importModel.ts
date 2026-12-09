import { catalogMessages, commonMessages, importMessages, itemBadgeMessages, modelsMessages } from '../../messages';
/**
 * Pure rules of the catalog import wizard (#1195 c): Korean sentences for every server answer, the paste refusal mapping, the step list,
 * the distinct new maker / process count, the conflict guide, and the three loops that talk to the server (read every page, resolve in
 * batches, apply until done). No React: the screens call these with their action and fetch functions.
 */
import { type ActionResult, type ApiResponse, type ColumnFilter, type FieldError, type Text, isAnswered } from '@ap/contracts';
import type { Lang } from '@ap/kernel';
import {
  type ImportApplyCounts, type ImportApplyResult, type ImportApplyStatus, type ImportDetail, type ImportJobStatus, type ImportPlanState,
  type ImportResolveInput, type ImportRowView, type ImportStepResult,
} from '../../endpoints';
import {
  isRepeatedModelHeader, modelHeaderField, modelHeaderRow, recognizeModelHeaders, templateColumns, type ModelTemplateField,
} from '../../importTemplate';
import type { CsvPreview, ImportGridDraft } from './importDraft';

export const PASTE_ROW_LIMIT = 1000;
export const DETAIL_PAGE_SIZE = 200;
export const RESOLVE_BATCH = 500;
export const BUSY_WAIT_MS = 2000;
export const BUSY_TRIES = 30;
const templateLabels: Record<ModelTemplateField, Text> = {
  vendor_name: importMessages.makerName,
  process_names: importMessages.processName,
  model_name: modelsMessages.name,
};

export const importGridColumns = (includeProcess: boolean, lang: Lang) =>
  templateColumns(includeProcess).map(({ field, required }) => ({ label: templateLabels[field][lang], required }));

const hasData = (row: readonly string[]) => row.some(cell => cell.trim() !== '');
export const importDataRows = (rows: readonly (readonly string[])[]) => rows.filter(hasData);

/** A named range must agree with the grid before the SDK writes any cells. */
export function prepareModelPaste(
  rows: readonly (readonly string[])[],
  start: { row: number; column: number },
  grid: ImportGridDraft,
): { kind: 'rows'; grid: ImportGridDraft } | { kind: 'refused'; text: Text } {
  const first = rows.find(hasData);
  const firstHeader = first && modelHeaderRow(first);
  const includeProcess = firstHeader ? firstHeader.includes('process_names') : grid.includeProcess;
  const columns = templateColumns(includeProcess);
  const data: (readonly string[])[] = [];
  for (const row of rows) {
    if (firstHeader && first && row !== first) {
      if (hasData(row) && !isRepeatedModelHeader(row, first)) data.push(row);
      continue;
    }
    const fields = row === first ? firstHeader : modelHeaderRow(row);
    if (!fields) {
      data.push(row);
      continue;
    }
    const headers = row.map(cell => cell.trim());
    if (headers.includes('')) return { kind: 'refused', text: importMessages.blankHeaders };
    const recognized = recognizeModelHeaders(headers);
    if (recognized.kind === 'failed') {
      const message = recognized.code === 'missing_header' ? importMessages.missingNamedHeaders : importMessages.duplicateHeaders;
      return { kind: 'refused', text: message(recognized.headers) };
    }
    const extra = headers.find((_, index) => !columns.some(({ field }) => field === fields[index]));
    if (extra !== undefined) return { kind: 'refused', text: importMessages.pasteFileColumn(extra) };
    const misplaced = columns.find(({ field }, index) => fields[index] !== field);
    if (misplaced) return { kind: 'refused', text: importMessages.pasteColumnOrder(templateLabels[misplaced.field], columns.map(column => templateLabels[column.field])) };
    if (fields.length !== columns.length) return { kind: 'refused', text: importMessages.pasteColumnCount };
    if (start.column !== 0) return { kind: 'refused', text: importMessages.pasteAtFirstColumn };
  }
  if (firstHeader && data.some(row => hasData(row) && row.length !== columns.length)) {
    return { kind: 'refused', text: importMessages.pasteColumnCount };
  }
  if (includeProcess !== grid.includeProcess && (start.row !== 0 || grid.rows.some(hasData))) {
    return { kind: 'refused', text: importMessages.pasteColumnSet };
  }
  return { kind: 'rows', grid: { rows: data, includeProcess } };
}

export function importGridText(rows: readonly (readonly string[])[], includeProcess: boolean): string {
  const headers = templateColumns(includeProcess);
  const lines = importDataRows(rows).map(row =>
    headers.map((_, index) => {
      const cell = row[index] ?? '';
      return /["\t\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
    }).join('\t'));
  return lines.length > 0 ? [headers.map(header => header.aliases[0]).join('\t'), ...lines].join('\n') : '';
}

// Match the menu action's byte/record bounds and delimiter. The original still goes through server validation.
const CSV_PREVIEW_MAX_BYTES = 256 * 1024;
export async function previewImportCsv(text: string): Promise<CsvPreview> {
  if (new TextEncoder().encode(text).length > CSV_PREVIEW_MAX_BYTES) return { kind: 'original' };
  const firstLine = text.split(/\r\n|\n|\r/).find(line => line.trim() !== '');
  const delimiter = firstLine?.includes('\t') ? '\t' : ',';
  try {
    const { parse } = await import('csv-parse/browser/esm/sync');
    const [header, ...rows] = parse(text, {
      bom: true, delimiter, skip_empty_lines: true, to: PASTE_ROW_LIMIT + 2,
    }) as string[][];
    if (!header || rows.length === 0 || rows.length > PASTE_ROW_LIMIT) return { kind: 'original' };
    const recognized = recognizeModelHeaders(header);
    if (header.some(cell => cell.trim() === '') || recognized.kind === 'failed') return { kind: 'original' };
    if (rows.some(row => isRepeatedModelHeader(row, header))) return { kind: 'repeated-header' };
    if (recognized.kind === 'none') return { kind: 'original' };
    const fields = header.map(modelHeaderField);
    const includeProcess = fields.includes('process_names');
    const headers = templateColumns(includeProcess);
    const positions = headers.map(({ field }) => fields.indexOf(field));
    if (header.length !== headers.length || positions.includes(-1)) return { kind: 'original' };
    const ordered = rows.map(row => positions.map(index => row[index] ?? ''));
    // Single-line cells and the grid serializer cannot round-trip line breaks or all-blank CSV records.
    if (ordered.some(row => row.some(cell => /[\r\n]/.test(cell)) || row.every(cell => cell.trim() === ''))) return { kind: 'original' };
    return { kind: 'grid', grid: { rows: ordered, includeProcess } };
  } catch {
    // A refused preview leaves the original file available for the server's specific validation message.
    return { kind: 'original' };
  }
}

// ---- steps ------------------------------------------------------------------------------------------------------

export type StepId = 1 | 2 | 3 | 4;
export const STEP_LABEL: Record<StepId, Text> = { 1: importMessages.pasteStep, 2: importMessages.checkResults, 3: importMessages.resolveStep, 4: importMessages.applyResults };
/** Step 3 exists only when the check found rows that need a decision. */
export const stepSkipped = (step: StepId, conflicts: number): boolean => step === 3 && conflicts === 0;
export const nextStep = (step: StepId, conflicts: number): StepId => (step === 2 && conflicts === 0 ? 4 : ((step + 1) as StepId));
export const previousStep = (step: StepId, conflicts: number): StepId => (step === 4 && conflicts === 0 ? 2 : ((step - 1) as StepId));

// ---- labels and sentences ---------------------------------------------------------------------------------------

export const PLAN_LABEL: Record<ImportPlanState, Text> = { pending: importMessages.pending, new: importMessages.new, update: importMessages.updated, unchanged: importMessages.unchanged, conflict: importMessages.reviewNeeded, error: importMessages.error };
export const APPLY_LABEL: Record<ImportApplyStatus, Text> = {
  applied: importMessages.applied, unchanged: importMessages.unchanged, skipped: importMessages.skipped, excluded: importMessages.excluded, unresolved: importMessages.unresolved, conflict: importMessages.conflict, failed: importMessages.failed,
};
export const JOB_STATUS_COPY: Record<ImportJobStatus, Text> = {
  uploaded: importMessages.uploaded, mapped: importMessages.pending, validated: importMessages.checked, review_required: importMessages.reviewNeeded, applying: importMessages.applying, completed: importMessages.completed, partial_failure: importMessages.partialFailure, failed: importMessages.failed, cancelled: importMessages.cancelled,
};
export const JOB_STATUS_LABEL = Object.fromEntries(Object.entries(JOB_STATUS_COPY).map(([status, text]) => [status, text.ko])) as Record<ImportJobStatus, string>;
/** Column names as the owner's sheet writes them; the server's field ids never show. */
export const FIELD_LABEL: Record<string, Text> = {
  ...templateLabels,
  vendor_code: importMessages.makerName, model_code: modelsMessages.name, process_codes: importMessages.processName, process_name: importMessages.processName, process_code: importMessages.processName,
};

/** Row error and conflict codes of the plan (contract §Catalog import: validate, §by names). */
const planErrorCopy: Record<string, Text> = {
  required: importMessages.required,
  malformed: importMessages.malformed,
  too_long: importMessages.nameTooLong,
  duplicate: importMessages.duplicateName,
  duplicate_in_file: importMessages.duplicateInFile,
  not_found: importMessages.missing,
  inactive: importMessages.inactive,
  parent_missing: importMessages.missingMaker,
  parent_inactive: importMessages.inactiveMaker,
  process_missing: importMessages.missingProcess,
  process_inactive: importMessages.inactiveProcess,
  ambiguous_name: importMessages.ambiguousModel,
  ambiguous_parent: importMessages.ambiguousParent,
  formula: importMessages.formula,
  merged: importMessages.merged,
  unsupported_cell: importMessages.unsupportedCell,
};
export const PLAN_ERROR_CODES: readonly string[] = Object.keys(planErrorCopy);
export const PLAN_ERROR_SENTENCE = Object.fromEntries(Object.entries(planErrorCopy).map(([code, text]) => [code, text.ko]));
export const PLAN_FALLBACK = importMessages.rowNeedsReview.ko;

/** Apply-time failure codes of a row (`applyError`). */
const applyErrorCopy: Record<string, Text> = {
  plan_changed: importMessages.planChanged,
  parent_missing: importMessages.applyMissingMaker,
  parent_inactive: importMessages.applyInactiveMaker,
  process_missing: importMessages.applyMissingProcess,
  process_inactive: importMessages.applyInactiveProcess,
  ambiguous_parent: importMessages.applyAmbiguousParent,
  taken: importMessages.nameTaken,
  stale_target: importMessages.modelChanged,
  target_missing: importMessages.modelGone,
  inactive_target: importMessages.modelInactive,
  identity_conflict: importMessages.nameLinked,
  unexpected: importMessages.applyUnexpected,
};
export const APPLY_ERROR_CODES: readonly string[] = Object.keys(applyErrorCopy);
export const APPLY_ERROR_SENTENCE = Object.fromEntries(Object.entries(applyErrorCopy).map(([code, text]) => [code, text.ko]));
export const APPLY_FALLBACK = importMessages.applyFailed.ko;

export function rowErrorText(error: { field: string; code: string }, lang: Lang = 'ko'): string {
  const column = FIELD_LABEL[error.field]?.[lang];
  const sentence = (planErrorCopy[error.code] ?? importMessages.rowNeedsReview)[lang];
  return column ? `‘${column}’ ${sentence}` : sentence;
}
export const applyErrorText = (code: string | null, lang: Lang = 'ko'): string => (code === null ? '' : (applyErrorCopy[code] ?? importMessages.applyFailed)[lang]);

/** A refused or unanswered import action with no field errors to show. */
export function actionFailureCopy(outcome: string): Text {
  if (outcome === 'forbidden') return catalogMessages.forbidden;
  if (outcome === 'not_found') return importMessages.jobNotFound;
  if (outcome === 'invalid') return commonMessages.invalid;
  return importMessages.noServerAnswer;
}

// ---- paste refusal ----------------------------------------------------------------------------------------------

/** File-level refusal codes of `importPaste` (contract §paste). */
const PASTE_SENTENCE: Record<string, (headers: string[]) => Text> = {
  missing_header: headers => (headers.length > 0 ? importMessages.missingNamedHeaders(headers) : importMessages.missingHeaders),
  duplicate_header: headers => importMessages.duplicateHeaders(headers),
  repeated_header: () => importMessages.repeatedCsvHeader,
  invalid_headers: () => importMessages.blankHeaders,
  empty: () => importMessages.emptyPaste,
  too_many_columns: () => importMessages.tooManyColumns,
  unreadable: () => importMessages.unevenColumns,
  too_many_rows: () => importMessages.tooManyRows(PASTE_ROW_LIMIT),
  file_too_large: () => importMessages.pasteTooLarge,
  required: () => importMessages.emptyPaste,
};
export const PASTE_REFUSAL_CODES: readonly string[] = [...Object.keys(PASTE_SENTENCE), 'busy'];


/** A refused paste as one sentence. `busy` is the retry-later answer: the button stays usable. */
export function pasteRefusalCopy(errors: readonly FieldError[]): { text: Text; busy: boolean } {
  const top = errors.find(e => e.path.length === 1 && e.path[0] === 'text');
  if (top?.code === 'busy') return { text: importMessages.retryLater, busy: true };
  const headers = errors.filter(e => e.path[1] === 'headers' && typeof e.path[2] === 'string').map(e => e.path[2] as string);
  const sentence = top ? PASTE_SENTENCE[top.code] : undefined;
  return { text: sentence ? sentence(headers) : importMessages.unreadablePaste, busy: false };
}

export function pasteRefusalText(errors: readonly FieldError[], lang: Lang = 'ko'): { text: string; busy: boolean } {
  const { text, busy } = pasteRefusalCopy(errors);
  return { text: text[lang], busy };
}

// ---- row cells ---------------------------------------------------------------------------------------------------

const FIELD_BY_KIND = { vendor: 'vendor_name', model: 'model_name', process: 'process_names' } as const;

/** The pasted maker / model / process text of a row: the job's own header mapping first, else the alias list. */
export function cellOf(row: Pick<ImportRowView, 'raw'>, kind: keyof typeof FIELD_BY_KIND, mapping: Record<string, string> | null): string {
  const field = FIELD_BY_KIND[kind];
  const mapped = mapping?.[field];
  if (mapped !== undefined && mapped in row.raw) return row.raw[mapped] ?? '';
  const header = Object.keys(row.raw).find(h => modelHeaderField(h) === field);
  return header === undefined ? '' : (row.raw[header] ?? '');
}

/** The server's comparison key of a name (ADR-0107): NFKC, trim, inner whitespace runs to one space, upper case. */
export const toCodeKey = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase();

/** 「새로 만들 설비사 N · 공정 M」: distinct planned parents over every row of the plan. Error and conflict rows write nothing. */
export function countNewParents(rows: readonly Pick<ImportRowView, 'planState' | 'creates'>[]): { vendors: number; processes: number } {
  const vendors = new Set<string>(), processes = new Set<string>();
  for (const row of rows) {
    if ((row.planState !== 'new' && row.planState !== 'update') || !row.creates) continue;
    if (row.creates.vendor !== undefined) vendors.add(toCodeKey(row.creates.vendor));
    for (const p of row.creates.processes) processes.add(toCodeKey(p));
  }
  return { vendors: vendors.size, processes: processes.size };
}

// ---- conflicts ---------------------------------------------------------------------------------------------------

export type ConflictKind = 'ambiguous_name' | 'ambiguous_parent' | 'parent_inactive' | 'inactive_model';
/** Which of the conflict kinds a row is; an inactive existing model carries a target and no code. */
export function conflictKind(row: Pick<ImportRowView, 'errors' | 'targetId'>): ConflictKind {
  const codes = row.errors.map(e => e.code);
  if (codes.includes('ambiguous_name')) return 'ambiguous_name';
  if (codes.includes('ambiguous_parent')) return 'ambiguous_parent';
  if (codes.includes('parent_inactive')) return 'parent_inactive';
  return 'inactive_model';
}
export const CONFLICT_GUIDE: Record<ConflictKind, { why: Text; fix: Text }> = {
  ambiguous_name: {
    why: importMessages.ambiguousModelWhy,
    fix: importMessages.ambiguousModelFix,
  },
  ambiguous_parent: {
    why: importMessages.ambiguousParentWhy,
    fix: importMessages.ambiguousParentFix,
  },
  parent_inactive: {
    why: importMessages.inactiveParentWhy,
    fix: importMessages.inactiveParentFix,
  },
  inactive_model: {
    why: importMessages.inactiveModelWhy,
    fix: importMessages.inactiveModelFix,
  },
};
export function conflictText(row: Pick<ImportRowView, 'errors' | 'targetId'>, lang: Lang = 'ko'): { why: string; fix: string } {
  const { why, fix } = CONFLICT_GUIDE[conflictKind(row)];
  return { why: why[lang], fix: fix[lang] };
}

// ---- loops -------------------------------------------------------------------------------------------------------

type DetailFetch = (params: { page: number; pageSize: number; filters?: ColumnFilter[] }) => Promise<ApiResponse<ImportDetail>>;
export type AllRows = { ok: true; detail: ImportDetail; rows: ImportRowView[] } | { ok: false; outcome: string };

/** Every row of a job: pages of 200 until `total` is read (the job holds at most 1,000 rows). Never a single page. */
export async function fetchAllRows(fetchPage: DetailFetch, filters?: ColumnFilter[], pageSize = DETAIL_PAGE_SIZE): Promise<AllRows> {
  const rows: ImportRowView[] = [];
  let first: ImportDetail | null = null;
  for (let page = 0; ; page += 1) {
    const res = await fetchPage({ page, pageSize, ...(filters && filters.length > 0 ? { filters } : {}) });
    if (res.outcome === 'empty' && first) break;
    if (!isAnswered(res.outcome) || !res.data) return { ok: false, outcome: res.outcome };
    first ??= res.data;
    rows.push(...res.data.rows);
    if (res.data.rows.length === 0 || rows.length >= res.data.total || page >= Math.ceil(PASTE_ROW_LIMIT / pageSize)) break;
  }
  return { ok: true, detail: first!, rows };
}

export type ResolveEnd = { ok: true; version: string | null; planVersion: number | null } | { ok: false; outcome: ActionResult<unknown>['outcome']; version: string | null; done: number };
type ResolveRun = (input: ImportResolveInput, options: { expectedVersion: string }) => Promise<ActionResult<ImportStepResult & { resolved: number }>>;

/** Skips the rows in batches of 500; each batch carries the version the previous answer returned. A stale version stops with the server's current one. */
export async function resolveInBatches(run: ResolveRun, jobId: string, rowNos: readonly number[], version: string): Promise<ResolveEnd> {
  let current = version, planVersion: number | null = null, done = 0;
  for (let at = 0; at < rowNos.length; at += RESOLVE_BATCH) {
    const batch = rowNos.slice(at, at + RESOLVE_BATCH);
    const res = await run({ jobId, resolutions: batch.map(rowNo => ({ rowNo, resolution: 'skip' as const })) }, { expectedVersion: current });
    if (res.outcome !== 'ok') return { ok: false, outcome: res.outcome, version: res.outcome === 'conflict' ? res.version : current, done };
    current = res.version ?? current; planVersion = res.data?.planVersion ?? planVersion; done += batch.length;
  }
  return { ok: true, version: current, planVersion };
}

export type ApplyEnd =
  | { kind: 'done'; status: 'completed' | 'partial_failure'; planVersion: number; counts: ImportApplyCounts }
  | { kind: 'conflict'; reason: 'plan_version' | 'state' }
  | { kind: 'not_found' }
  | { kind: 'busy' }
  | { kind: 'failed'; status?: ImportJobStatus }
  | { kind: 'stalled' }
  | { kind: 'aborted' };
export type ApplyProgress = { remaining: number; counts: ImportApplyCounts };
type ApplyStep = (expectedPlanVersion: number) => Promise<ActionResult<ImportApplyResult>>;
const RETRY_LIMIT = 2;
const STALL_LIMIT = 5;

/**
 * Calls `step` until the job is `completed` or `partial_failure`. Each call is fresh (a new idempotency key); only an `error` or
 * `unknown` answer is resent with its own `retry` (same key), at most twice. `busy` waits `backoffMs` and tries again, at most
 * `maxBusy` times in a row. Five progress answers without a smaller `remaining` end the loop (`stalled`) instead of spinning.
 */
export async function runApplyLoop(input: {
  step: ApplyStep; planVersion: number; onProgress?: (progress: ApplyProgress) => void; wait?: (ms: number) => Promise<void>; shouldStop?: () => boolean;
  backoffMs?: number; maxBusy?: number;
}): Promise<ApplyEnd> {
  const wait = input.wait ?? ((ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  const backoff = input.backoffMs ?? BUSY_WAIT_MS, maxBusy = input.maxBusy ?? BUSY_TRIES;
  let planVersion = input.planVersion, busy = 0, still = 0, lowest = Number.POSITIVE_INFINITY;
  for (;;) {
    if (input.shouldStop?.()) return { kind: 'aborted' };
    let res = await input.step(planVersion);
    for (let tries = 0; (res.outcome === 'error' || res.outcome === 'unknown') && res.retry && tries < RETRY_LIMIT; tries += 1) res = await res.retry();
    if (res.outcome !== 'ok' || !res.data) return { kind: 'failed' };
    const data = res.data;
    if (data.outcome === 'not_found') return { kind: 'not_found' };
    if (data.outcome === 'conflict') return { kind: 'conflict', reason: data.reason };
    if (data.outcome === 'busy') {
      busy += 1;
      if (busy >= maxBusy) return { kind: 'busy' };
      await wait(backoff);
      continue;
    }
    busy = 0; planVersion = data.planVersion;
    input.onProgress?.({ remaining: data.remaining, counts: data.counts });
    if (data.status === 'completed' || data.status === 'partial_failure') return { kind: 'done', status: data.status, planVersion, counts: data.counts };
    if (data.status === 'failed' || data.status === 'cancelled') return { kind: 'failed', status: data.status };
    if (data.remaining < lowest) { lowest = data.remaining; still = 0; } else { still += 1; if (still >= STALL_LIMIT) return { kind: 'stalled' }; }
  }
}

export const APPLY_END_TEXT = {
  conflict_plan_version: importMessages.planVersionConflict,
  conflict_state: importMessages.stateConflict,
  not_found: importMessages.jobNotFound,
  busy: importMessages.applyBusy,
  failed: importMessages.applyNoResponse,
  stalled: importMessages.applyStalled,
} as const;
export function applyEndText(end: Exclude<ApplyEnd, { kind: 'done' | 'aborted' }>, lang: Lang = 'ko'): string {
  if (end.kind === 'conflict') return (end.reason === 'plan_version' ? APPLY_END_TEXT.conflict_plan_version : APPLY_END_TEXT.conflict_state)[lang];
  return APPLY_END_TEXT[end.kind][lang];
}

export const IMPORT_TABLE_MESSAGES = {
  conflicts: importMessages.conflictRows, vendor: importMessages.makerName, process: importMessages.processName, model: modelsMessages.name, skipped: importMessages.skipped, skip: importMessages.skip,
  skipRow: importMessages.skipRow,
  conflictColumns: [{ label: importMessages.row, align: 'end' }, { label: importMessages.fileValue, align: 'start' }, { label: importMessages.catalogState, align: 'start' }, { label: itemBadgeMessages.axis.processing, align: 'start' }] as const,
};
