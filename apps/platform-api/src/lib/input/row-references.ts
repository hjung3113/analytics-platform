// A comment's row citations (`references`): the input shape, one rule for every comment that cites rows of its parent's
// data files (validation issue comment #3807 d, 지식 Item comment #3808 f). Whether each cited file is an active file of
// the commented parent with the cited hash is judged against the database by that parent's module.
import { ATTACHMENT_PREVIEW_DELIMITERS, ATTACHMENT_PREVIEW_SHEET_NAME_MAX } from '@ap/contract-schemas';
import { ROW_REFERENCE_LIMITS as LIMITS, type RowReference } from '@ap/contract-schemas/row-reference';
import { z } from 'zod';

const SHA256 = /^[0-9a-f]{64}$/;
/** Rows are stored as Postgres `integer`: a larger row number is malformed input, not a database error. */
const ROW_MAX = 2_147_483_647;
const row = z.number().int().min(1).max(ROW_MAX);
const CONTROL = /\p{Cc}/u;
/** An unpaired UTF-16 surrogate (the packages target ES2023, so `String.prototype.isWellFormed` is not typed). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * One citation. A type error is `malformed` (callers map every non-custom issue to it); the bounds are named codes.
 * The preview contract makes the pairing unambiguous: a text file always has a delimiter and no sheet, a spreadsheet
 * a sheet and no delimiter, so a citation sets exactly one of them. Sheet and row bounds are not re-read from the file.
 */
const rowReference = z.object({
  attachmentId: z.string().uuid().transform(id => id.toLowerCase()),
  sha256: z.string().regex(SHA256),
  sheet: z.string().min(1).nullable(),
  rowFrom: row,
  rowTo: row,
  delimiter: z.enum(ATTACHMENT_PREVIEW_DELIMITERS).nullable(),
}).strict().superRefine((ref, ctx) => {
  const refuse = (path: keyof RowReference, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  // A sheet name is XML text: no control character (NUL cannot be stored) and no lone surrogate (it would read back as U+FFFD).
  if (ref.sheet !== null && (CONTROL.test(ref.sheet) || LONE_SURROGATE.test(ref.sheet))) refuse('sheet', 'malformed');
  if (ref.sheet !== null && [...ref.sheet].length > ATTACHMENT_PREVIEW_SHEET_NAME_MAX) refuse('sheet', 'too_long');
  if (ref.sheet !== null && ref.delimiter !== null) refuse('delimiter', 'forbidden');
  if (ref.sheet === null && ref.delimiter === null) refuse('delimiter', 'required');
  // A bound error on a row number does not stop zod from running this check, so the range is judged on valid rows only.
  if (!row.safeParse(ref.rowFrom).success || !row.safeParse(ref.rowTo).success) return;
  if (ref.rowTo < ref.rowFrom) refuse('rowTo', 'before_row_from');
  else if (ref.rowTo - ref.rowFrom + 1 > LIMITS.rowSpan) refuse('rowTo', 'too_many_rows');
});

/** A comment's `references`: at most `perComment` citations, kept in the order given (that order is stored). */
export const rowReferenceList = z.array(rowReference).superRefine((refs, ctx) => {
  if (refs.length > LIMITS.perComment) ctx.addIssue({ code: 'custom', message: 'too_many' });
});

export type ParsedRowReference = z.output<typeof rowReference>;

/** The field code of an issue `rowReferenceList` raised: a bound is its named custom code, any type or format error `malformed`. */
export const rowReferenceIssueCode = (issue: z.ZodIssue): string => (issue.code === 'custom' ? issue.message : 'malformed');
