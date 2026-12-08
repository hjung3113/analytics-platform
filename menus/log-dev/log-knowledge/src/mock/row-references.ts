/**
 * The server's checks of a 지식 Item comment's row citations (#3808 f) for the mock: the shape (`lib/input/row-references.ts`)
 * and the file judgment (an active file of this Item with the stored hash), with the same field paths and codes.
 * COPY of `menus/log-dev/log-models/src/mock/row-references.ts` (menus may not import each other); both are pinned to the
 * server by drift tests. No runtime import, so the platform-api drift test can load it beside the server rule.
 */
import type { FieldError } from '@ap/contracts';

/**
 * COPY of `ROW_REFERENCE_LIMITS` (`@ap/feature-shared`), `ATTACHMENT_PREVIEW_SHEET_NAME_MAX` and
 * `ATTACHMENT_PREVIEW_DELIMITERS` (`@ap/contract-schemas`): menus may import neither package. Pinned by
 * `apps/platform-api/src/modules/log-knowledge/__tests__/item-comment-references-menu-drift.test.ts`.
 */
export const ROW_REFERENCE_RULES = { perComment: 10, rowSpan: 1000, sheetMax: 128, delimiters: ['comma', 'tab', 'none'] } as const;
/** Rows are stored as Postgres `integer` on the server. */
const ROW_MAX = 2_147_483_647;
/** Any 8-4-4-4-12 hex id, as the server's `z.string().uuid()` accepts. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
/** As the server: a sheet name with a control character or a lone surrogate is malformed. */
const CONTROL = /\p{Cc}/u;
/** An unpaired UTF-16 surrogate (the packages target ES2023, so `String.prototype.isWellFormed` is not typed). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const KEYS = ['attachmentId', 'sha256', 'sheet', 'rowFrom', 'rowTo', 'delimiter'] as const;

const fieldAt = (path: (string | number)[], code: string): FieldError => ({ path: ['references', ...path.map(String)], code });
const isRow = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= ROW_MAX;
const isDelimiter = (value: unknown) => (ROW_REFERENCE_RULES.delimiters as readonly unknown[]).includes(value);

function citationErrors(value: unknown, i: number): FieldError[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [fieldAt([i], 'malformed')];
  const ref = value as Record<string, unknown>;
  if (Object.keys(ref).some(key => !(KEYS as readonly string[]).includes(key))) return [fieldAt([i], 'malformed')];
  const errors: FieldError[] = [];
  if (typeof ref.attachmentId !== 'string' || !UUID.test(ref.attachmentId)) errors.push(fieldAt([i, 'attachmentId'], 'malformed'));
  if (typeof ref.sha256 !== 'string' || !SHA256.test(ref.sha256)) errors.push(fieldAt([i, 'sha256'], 'malformed'));
  if (ref.sheet !== null && (typeof ref.sheet !== 'string' || ref.sheet.length === 0 || CONTROL.test(ref.sheet) || LONE_SURROGATE.test(ref.sheet))) errors.push(fieldAt([i, 'sheet'], 'malformed'));
  if (!isRow(ref.rowFrom)) errors.push(fieldAt([i, 'rowFrom'], 'malformed'));
  if (!isRow(ref.rowTo)) errors.push(fieldAt([i, 'rowTo'], 'malformed'));
  if (ref.delimiter !== null && !isDelimiter(ref.delimiter)) errors.push(fieldAt([i, 'delimiter'], 'malformed'));
  // The cross-field rules judge a citation whose fields are well-formed (a multi-fault citation may list fewer codes than the server).
  if (errors.length) return errors;
  const { sheet, delimiter, rowFrom, rowTo } = ref as { sheet: string | null; delimiter: string | null; rowFrom: number; rowTo: number };
  if (sheet !== null && [...sheet].length > ROW_REFERENCE_RULES.sheetMax) errors.push(fieldAt([i, 'sheet'], 'too_long'));
  if (sheet !== null && delimiter !== null) errors.push(fieldAt([i, 'delimiter'], 'forbidden'));
  if (sheet === null && delimiter === null) errors.push(fieldAt([i, 'delimiter'], 'required'));
  if (rowTo < rowFrom) errors.push(fieldAt([i, 'rowTo'], 'before_row_from'));
  else if (rowTo - rowFrom + 1 > ROW_REFERENCE_RULES.rowSpan) errors.push(fieldAt([i, 'rowTo'], 'too_many_rows'));
  return errors;
}

/** Shape errors of `references` (absent = none), in the server's paths and codes. */
export function rowReferenceShapeErrors(references: unknown): FieldError[] {
  if (references === undefined) return [];
  if (!Array.isArray(references)) return [fieldAt([], 'malformed')];
  const errors = references.flatMap(citationErrors);
  return references.length > ROW_REFERENCE_RULES.perComment ? [...errors, fieldAt([], 'too_many')] : errors;
}

/** The file judgment, given the Item's active files (id → stored hash): `attachmentId: not_found` or `sha256: mismatch`. */
export function rowReferenceFileErrors(references: readonly { attachmentId: string; sha256: string }[], activeFiles: ReadonlyMap<string, string>): FieldError[] {
  return references.flatMap((ref, i) => {
    const sha256 = activeFiles.get(ref.attachmentId.toLowerCase());
    if (sha256 === undefined) return [fieldAt([i, 'attachmentId'], 'not_found')];
    return sha256 === ref.sha256 ? [] : [fieldAt([i, 'sha256'], 'mismatch')];
  });
}
