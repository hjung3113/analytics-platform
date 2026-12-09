/**
 * The `data-file` upload type rule (#3807): which names are data files, the MIME recorded for each, and the content check.
 * The core server runs this module through the `@ap/contract-schemas/data-file-policy` leaf and the mock server through
 * `@ap/contracts`, so both judge one rule. It imports nothing, so the leaf compiles it alone (ADR-0097).
 */

export const DATA_FILE_EXTENSIONS = ['.csv', '.tsv', '.txt', '.log', '.xlsx'] as const;
export function dataFileExtension(name: string): (typeof DATA_FILE_EXTENSIONS)[number] | undefined {
  const normalized = name.trim().toLowerCase();
  return DATA_FILE_EXTENSIONS.find(extension => normalized.endsWith(extension));
}
/** Text formats with no fixed delimiter inspect the head of the file. */
export const TEXT_PREVIEW_DELIMITER_BY_EXTENSION = {
  '.csv': 'comma',
  '.tsv': 'tab',
  '.txt': undefined,
  '.log': undefined,
} as const satisfies Record<Exclude<(typeof DATA_FILE_EXTENSIONS)[number], '.xlsx'>, 'comma' | 'tab' | undefined>;

const TAB_DETECTION_LINES = 5;

/** Inspect complete physical lines only. A single tabbed line is insufficient to identify a table. */
export function detectTextPreviewDelimiter(head: string, { complete }: { complete: boolean }): 'tab' | 'none' {
  const lines = head.split(/\r\n?|\n/);
  if (!complete) lines.pop();
  let sampled = 0;
  let expected = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const tabs = line.split('\t').length - 1;
    if (tabs === 0 || (sampled > 0 && tabs !== expected)) return 'none';
    expected = tabs;
    sampled += 1;
    if (sampled === TAB_DETECTION_LINES) break;
  }
  return sampled >= 2 ? 'tab' : 'none';
}

/** The MIME type recorded for each data-file extension. The declared type of a data-file upload is not used. */
export const DATA_FILE_MIME_TYPES = {
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const satisfies Record<(typeof DATA_FILE_EXTENSIONS)[number], string>;

/**
 * Whole-request budget of a `data-file` upload (240 s): how long the client waits for the answer. The server's body budget
 * for that route and the edge's proxy timeouts derive from this one number (#3807, rq12 Q49).
 */
export const DATA_FILE_UPLOAD_TIMEOUT_MS = 240_000;

/** How many leading bytes the content check reads (64 KiB); a streaming server holds them back until they are judged. */
export const DATA_FILE_SNIFF_BYTES = 65_536;
/** The zip local-file header signature `PK\x03\x04` every `.xlsx` starts with. */
const ZIP_LOCAL_FILE_SIGNATURE = [0x50, 0x4b, 0x03, 0x04] as const;
const NUL = 0x00;

/**
 * Whether the leading bytes of a file contradict its extension (`type_mismatch`), judged on the first `DATA_FILE_SNIFF_BYTES`
 * of `head`: a text file holds no NUL byte (UTF-16 text has one in every ASCII character, so it is refused too) and an
 * `.xlsx` starts with the zip signature. `head` may be longer than the window or the whole file.
 */
export function dataFileContentMismatch(extension: (typeof DATA_FILE_EXTENSIONS)[number], head: Uint8Array): boolean {
  const sniffed = head.subarray(0, DATA_FILE_SNIFF_BYTES);
  if (extension === '.xlsx') return !ZIP_LOCAL_FILE_SIGNATURE.every((byte, index) => sniffed[index] === byte);
  return sniffed.includes(NUL);
}
