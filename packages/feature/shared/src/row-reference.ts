/**
 * A comment's citation of a row range in one of its parent's data files, as written: a validation issue comment cites
 * its issue's files (#3807 d), a 지식 Item comment its Item's files (#3808 f). `sheet` names the sheet of a spreadsheet
 * and `delimiter` the split of a text file, as the attachment preview names them; exactly one is set. Rows are source
 * rows (1-based, header row counted), `rowFrom` to `rowTo` inclusive.
 */
export interface RowReference {
  attachmentId: string;
  sha256: string;
  sheet: string | null;
  rowFrom: number;
  rowTo: number;
  delimiter: string | null;
}

/**
 * A row citation as an activity read returns it. `deleted` is true once the file is no longer one of its parent's
 * active files; then `fileName` is null, as on the file's attachment entries (a name can hold personal data).
 */
export interface RowReferenceRead extends RowReference {
  fileName: string | null;
  deleted: boolean;
}

/**
 * Bounds of a comment's row citations: at most `perComment` citations, each spanning at most `rowSpan` rows. Single
 * source for the server input rule and the SQL CHECKs of every citing table; the menus that cite
 * (`menus/log-dev/log-models`, `menus/log-dev/log-knowledge`) keep marked copies in `src/mock/row-references.ts` (menus
 * may not import feature packages) that the platform-api menu drift tests pin to these values.
 */
export const ROW_REFERENCE_LIMITS = { perComment: 10, rowSpan: 1000 } as const;
