/**
 * A 지식 Item comment's citation of a row range in one of the Item's files (#3808 f), as written: exactly one of `sheet`
 * (spreadsheet) and `delimiter` (text file, the preview's split). COPY of `RowReference` (`@ap/feature-shared`; menus
 * may not import feature packages or each other — `menus/log-dev/log-models/src/row-reference.ts` is the other copy),
 * held identical by `apps/platform-api` `log-knowledge/__tests__/item-comment-references-menu-drift.test.ts`.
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

/** A citation as the activity reads it: `deleted` once the file is no longer one of the Item's active files, and then no `fileName`. COPY of `RowReferenceRead`. */
export interface RowReferenceRead extends RowReference {
  fileName: string | null;
  deleted: boolean;
}
