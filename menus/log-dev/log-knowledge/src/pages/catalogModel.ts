/**
 * Pure model of the catalog screen (#1194 b): the four tabs, URL page-key rules, default filter, Korean messages per
 * field-error code, the impact sentence of a deactivation and the links between tabs. No React here, so the rules are
 * unit-tested without a DOM.
 */
import { encodeFilterParams, type ApiResponse, type PageResult, type ColumnFilter, type FieldError, type Text } from '@ap/contracts';
import type { Lang } from '@ap/kernel';
import { catalogMessages } from '../messages';
import type { ModelRow, ProcessRow, SoftwareRow, VendorRow } from '../endpoints';
import { isUuid } from '../endpoints';

export const CATALOG_TABS = ['vendor', 'process', 'model', 'software'] as const;
export type CatalogKind = (typeof CATALOG_TABS)[number];
export const DEFAULT_TAB: CatalogKind = 'model';
export type CatalogRow = VendorRow | ProcessRow | ModelRow | SoftwareRow;

/** Page key `tab`: only the four ids; an absent key is the default tab. */
export const isCatalogTab = (raw: string): raw is CatalogKind => (CATALOG_TABS as readonly string[]).includes(raw);
export const tabOf = (raw: string | null): CatalogKind | 'invalid' => (raw === null ? DEFAULT_TAB : isCatalogTab(raw) ? raw : 'invalid');

export const PROJECT_MODEL_CREATE = 'new-project-model';

/** Page key `focus`: a row id or a create mode. */
export const isFocusValue = (raw: string): boolean => raw === 'new' || raw === PROJECT_MODEL_CREATE || isUuid(raw);

/** The pinned 상태 filter every tab opens with: active rows only. */
export const ACTIVE_ONLY: ColumnFilter = { id: 'active', op: 'in', value: ['true'] };
export const defaultFilterParams = (): string[] => encodeFilterParams([ACTIVE_ONLY]);

/** The ids a table URL already names on the pickable fields (vendorId, processes, modelId): they stay selectable even when the bounded option list lacks them. */
export function chosenIds(rawFilters: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const raw of rawFilters) {
    const [id, op, value] = raw.split(':', 3) as [string, string | undefined, string | undefined];
    if (!['vendorId', 'processes', 'modelId'].includes(id) || (op !== 'in' && op !== 'notIn') || !value) continue;
    out[id] = [...(out[id] ?? []), ...value.split('~').filter(v => isUuid(v))];
  }
  return out;
}

/** Muted rows are the inactive ones (the 상태 badge keeps the state visible when the drawer narrows the table). */
export const isRowMuted = (row: { active: boolean }): boolean => !row.active;

/** A count cell opens the child tab with that parent as the filter (active rows only, like every tab entry). */
export type TabLink = { tab: CatalogKind; filter: string[] };
export function childLink(row: CatalogRow, from: CatalogKind): TabLink {
  const tab: CatalogKind = from === 'model' ? 'software' : 'model';
  const field = from === 'vendor' ? 'vendorId' : from === 'process' ? 'processes' : 'modelId';
  return { tab, filter: encodeFilterParams([ACTIVE_ONLY, { id: field, op: 'in', value: [row.id] }]) };
}
/** The page-key patch that switches tabs: search, sort, page and the open row are the old tab's, so they are cleared. */
export const tabPatch = (link: TabLink) => ({ tab: link.tab, filter: link.filter, q: null, sort: null, page: null, focus: null });

export const FIELD_LABEL: Record<string, string> = {
  code: '코드', name: '이름', vendorId: '설비사', processIds: '공정', modelId: '모델', versionLabel: '버전 표기',
};
const CODE_TEXT: Record<string, Record<string, Text>> = catalogMessages.fieldErrors;
/** `lang` defaults to Korean: the text of the tests and of callers outside a React tree. */
export function fieldErrorText(code: string, field: string, lang: Lang = 'ko'): string {
  const byField = CODE_TEXT[code];
  return (byField?.[field] ?? byField?.['*'] ?? catalogMessages.checkInput(code))[lang];
}
/** Server field errors keyed by form field (first error per field wins); `form` collects errors on no known input (e.g. `id`). */
export function mapFieldErrors(errors: readonly FieldError[], fields: readonly string[], lang: Lang = 'ko'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const error of errors) {
    const head = error.path[0] ?? '';
    const key = fields.includes(head) ? head : 'form';
    out[key] ??= fieldErrorText(error.code, head, lang);
  }
  return out;
}

/** ADR-0107 decision 4: only active children count, and they are not changed by deactivating the parent. */
export function impactText(kind: CatalogKind, row: CatalogRow, lang: Lang = 'ko'): string {
  if (kind === 'vendor') return catalogMessages.impact.vendor((row as VendorRow).modelCount)[lang];
  if (kind === 'process') return catalogMessages.impact.process((row as ProcessRow).modelCount)[lang];
  if (kind === 'model') return catalogMessages.impact.model((row as ModelRow).softwareCount)[lang];
  return catalogMessages.impact.software()[lang];
}

/** SW 버전 column of the model tab: latest label and `외 n` for the others. */
export function softwareSummary(row: ModelRow, lang: Lang = 'ko'): string {
  if (row.latestSoftwareLabel === null) return '—';
  return row.softwareCount > 1 ? catalogMessages.softwareSummary(row.latestSoftwareLabel, row.softwareCount - 1)[lang] : row.latestSoftwareLabel;
}

export type Banner = { kind: 'conflict' } | { kind: 'failed'; outcome: string; fieldErrors: readonly FieldError[]; retry?: () => void };
/** Text of the banner for a write that did not succeed and has no field errors to show. */
export function failureText(outcome: string, lang: Lang = 'ko'): string {
  if (outcome === 'forbidden') return catalogMessages.forbidden[lang];
  if (outcome === 'not_found') return catalogMessages.notFound[lang];
  if (outcome === 'invalid') return catalogMessages.invalid[lang];
  return catalogMessages.couldNotSaveRetry[lang];
}

/** Catalog reads preserve the page envelope on zero matches. Show that as an empty search in the table. */
export function modelSearchResult<T extends PageResult<unknown>>(response: ApiResponse<T>, searching: boolean): ApiResponse<T> {
  return searching && response.outcome === 'ok' && response.data?.total === 0 && response.data.rows.length === 0
    ? { ...response, outcome: 'empty' }
    : response;
}
