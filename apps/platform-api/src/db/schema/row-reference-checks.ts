import { type AnyColumn, sql } from 'drizzle-orm';
import { check } from 'drizzle-orm/pg-core';

/**
 * The SQL bounds of a comment's row citations: the same values as `ROW_REFERENCE_LIMITS` (`@ap/feature-shared`) and the
 * preview contract's `ATTACHMENT_PREVIEW_DELIMITERS` / `ATTACHMENT_PREVIEW_SHEET_NAME_MAX` (`@ap/contract-schemas`); the
 * schema bundle for drizzle-kit cannot load those packages, so
 * `modules/log-lifecycle/__tests__/validation-issue-references.test.ts` pins these copies to them.
 */
export const COMMENT_REFERENCE_SQL = { perComment: 10, rowSpan: 1000, sheetMax: 128, delimiters: "('comma','tab','none')" } as const;

interface RowReferenceColumns {
  ordinal: AnyColumn;
  sha256: AnyColumn;
  sheet: AnyColumn;
  rowFrom: AnyColumn;
  rowTo: AnyColumn;
  delimiter: AnyColumn;
}

/**
 * The CHECKs of a table of comment row citations (`<table>_ordinal_check`, `_sha256_check`, `_rows_check`,
 * `_format_check`): one definition for every citing table (validation issue comments #3807 d, 지식 Item comments #3808 f).
 * The table keeps the shape (bounds, exactly one of sheet / delimiter); the writing module judges the cited file.
 */
export const rowReferenceChecks = (table: string, t: RowReferenceColumns) => ({
  ordinalCheck: check(`${table}_ordinal_check`, sql`${t.ordinal} between 1 and ${sql.raw(String(COMMENT_REFERENCE_SQL.perComment))}`),
  sha256Check: check(`${table}_sha256_check`, sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  rowsCheck: check(`${table}_rows_check`, sql`${t.rowFrom} >= 1 and ${t.rowTo} >= ${t.rowFrom} and ${t.rowTo} - ${t.rowFrom} + 1 <= ${sql.raw(String(COMMENT_REFERENCE_SQL.rowSpan))}`),
  formatCheck: check(`${table}_format_check`, sql`(${t.sheet} is null) <> (${t.delimiter} is null)
      and (${t.sheet} is null or char_length(${t.sheet}) between 1 and ${sql.raw(String(COMMENT_REFERENCE_SQL.sheetMax))})
      and (${t.delimiter} is null or ${t.delimiter} in ${sql.raw(COMMENT_REFERENCE_SQL.delimiters)})`),
});
