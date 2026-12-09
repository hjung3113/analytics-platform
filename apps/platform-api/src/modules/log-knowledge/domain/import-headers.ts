// Header recognition of a model import sheet (#1195 b2, ADR-0107 decision 2 supplement). The sheet carries names
// only: 설비사명, 모델명 and the optional 공정명 (several process names split by `,`). The aliases below are compared
// after trim and NFKC, with case-insensitive field aliases. The old code headers stay accepted as optional columns. At upload the server maps the
// recognized headers itself, so no mapping step is needed. Pure.

import type { HeaderFailure, ParseOptions } from './import-file.js';

/** The names-only template in legacy clipboard order. Files can map the same fields in any order. */
export const MODEL_TEMPLATE_COLUMNS = [
  { field: 'vendor_name', aliases: ['설비사명', '설비사', '메이커명', '메이커', '제조사', 'vendor_name'], required: true },
  { field: 'process_names', aliases: ['공정명', '공정', 'process_names'], required: false },
  { field: 'model_name', aliases: ['모델명', '모델', 'model_name'], required: true },
] as const;

export const MODEL_CODE_COLUMNS = { vendor_name: 'vendor_code', process_names: 'process_codes', model_name: 'model_code' } as const;
export type ModelTemplateField = (typeof MODEL_TEMPLATE_COLUMNS)[number]['field'];
type ModelHeaderField = ModelTemplateField | (typeof MODEL_CODE_COLUMNS)[ModelTemplateField];

export const headerKey = (header: string): string => header.normalize('NFKC').trim();

const FIELD_OF_HEADER = new Map<string, ModelHeaderField>(
  MODEL_TEMPLATE_COLUMNS.flatMap(column => column.aliases.map(alias => [alias, column.field] as const)),
);
for (const field of Object.values(MODEL_CODE_COLUMNS)) FIELD_OF_HEADER.set(field, field);
const requiredColumns = MODEL_TEMPLATE_COLUMNS.filter(column => column.required);
const fieldOfKey = (key: string) => FIELD_OF_HEADER.get(key.toLowerCase());
export const modelHeaderField = (header: string) => fieldOfKey(headerKey(header));

const hasRequiredFields = (fields: readonly (ModelHeaderField | undefined)[]) =>
  requiredColumns.every(({ field }) => fields.includes(field) || fields.includes(MODEL_CODE_COLUMNS[field]));

export function isRepeatedModelHeader(row: readonly string[], source: readonly string[]): boolean {
  const keys = row.map(headerKey);
  if (keys.length === source.length && keys.every((key, index) => key === headerKey(source[index] ?? ''))) {
    return true;
  }
  const fields = keys.map(fieldOfKey);
  if (!hasRequiredFields(fields)) return false;
  const sourceKeys = new Set(source.map(headerKey));
  return keys.every((key, index) => fields[index] !== undefined || key === '' || sourceKeys.has(key));
}

export type ModelHeaderRecognition =
  | { kind: 'none' }
  | { kind: 'mapped'; mapping: Record<string, string> }
  | ({ kind: 'failed' } & HeaderFailure);

/**
 * `none`: no header is recognized, so the job waits for `importMap` (an API client's own headers). `failed`: two
 * headers resolve to one field (`duplicate_header`, the header texts named) or a required one is absent
 * (`missing_header`: 설비사명 and/or 모델명; a `vendor_code`/`model_code` column stands in for its name column).
 */
export function recognizeModelHeaders(headers: readonly string[]): ModelHeaderRecognition {
  const byField = new Map<string, string[]>();
  const unknown = new Map<string, string[]>();
  for (const header of headers) {
    const field = modelHeaderField(header);
    if (field === undefined) {
      unknown.set(headerKey(header), [...(unknown.get(headerKey(header)) ?? []), header]);
      continue;
    }
    byField.set(field, [...(byField.get(field) ?? []), header]);
  }
  const dup = [...byField.values(), ...unknown.values()].find((list) => list.length > 1);
  if (dup) return { kind: 'failed', code: 'duplicate_header', headers: dup };
  if (byField.size === 0) return { kind: 'none' };
  const missing = requiredColumns.filter(({ field }) => !byField.has(field) && !byField.has(MODEL_CODE_COLUMNS[field]))
    .map(column => column.aliases[0]);
  if (missing.length > 0) return { kind: 'failed', code: 'missing_header', headers: missing };
  return { kind: 'mapped', mapping: Object.fromEntries([...byField].map(([field, list]) => [field, list[0] as string])) };
}

/** The parser callback: only a failure refuses the file. */
export const modelHeaderFailure = (headers: string[]): HeaderFailure | null => {
  const r = recognizeModelHeaders(headers);
  return r.kind === 'failed' ? { code: r.code, headers: r.headers } : null;
};

export const modelImportOptions: ParseOptions = {
  recognizeHeaders: modelHeaderFailure,
  isRepeatedHeader: isRepeatedModelHeader,
};
