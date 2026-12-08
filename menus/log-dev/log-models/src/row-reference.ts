/**
 * A comment's citation of a row range in one of its issue's files (#3807 d), as written: exactly one of `sheet`
 * (spreadsheet) and `delimiter` (text file, the preview's split). COPY of `RowReference` (`@ap/feature-shared`; menus
 * may not import feature packages), held identical by `apps/platform-api` `validation-issue-references-menu-drift.test.ts`.
 * No imports, so that test can type-check it without the menu's UI graph.
 */
export type RowReference = {
  attachmentId: string;
  sha256: string;
  sheet: string | null;
  rowFrom: number;
  rowTo: number;
  delimiter: string | null;
};

/** A citation as the activity reads it: `deleted` once the file's deletion is recorded, and then no `fileName`. COPY of `RowReferenceRead`. */
export interface RowReferenceRead extends RowReference {
  fileName: string | null;
  deleted: boolean;
}
