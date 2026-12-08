// Streamed text preview of a data file (#3807 c1): one window of csv / tsv / txt / log rows, decoded and split on the
// server without reading past what the window needs. No DB and no storage: the caller hands in the file's bytes as a
// stream (after the read gate, `service.ts` `previewAttachment`) and owns nothing else of it once this returns.
//
// Encoding: a UTF-8 BOM is `utf-8-bom`; otherwise the first `PREVIEW_TEXT_DETECT_BYTES` that are strict UTF-8 are `utf-8`;
// anything else is `cp949` (Korean Windows exports). The caller's `encoding` replaces the detection. iconv-lite decodes
// all three as streams, so a character split across two chunks decodes whole (Node's `TextDecoder('euc-kr')` mis-decodes
// the CP949 extension syllables such as 똠 `8C63` and 됬 `89E7`).
// Rows: `row` is the first physical line of a record, one-based from the file's start, header counted, and the same in
// every window: `from` skips the records that start before it and never renumbers. `nextFrom` is the first line of the
// record after the window, null at the end of the file. Reading stops as soon as that record has been seen.

import { Readable, pipeline } from 'node:stream';

import type { AttachmentPreview, AttachmentPreviewRequest } from '@ap/contract-schemas';
import type { DATA_FILE_EXTENSIONS } from '@ap/contract-schemas/data-file-policy';
import { CsvError, type Options as CsvOptions, parse } from 'csv-parse';
import iconv from 'iconv-lite';

/** Bytes judged for the encoding (64 KiB): enough lines of a log to tell UTF-8 from CP949, read before any row is parsed. */
export const PREVIEW_TEXT_DETECT_BYTES = 65_536;
/** Wall-clock budget of one preview read (10 s); past it the answer is `preview.timeout` and the source is destroyed. */
export const PREVIEW_TEXT_BUDGET_MS = 10_000;
/** Columns a row carries; more are cut (`truncated.columns`). The contract's cap (`attachmentPreviewSchema`). */
export const PREVIEW_TEXT_MAX_COLUMNS = 200;
/** Characters (UTF-16 units) a cell carries; more are cut (`truncated.cells`). The contract's cap. */
export const PREVIEW_TEXT_MAX_CELL_CHARS = 2_000;
/**
 * The csv parser's limit on one record before it is cut (4 MiB, about its UTF-8 bytes): a quote that never closes would
 * otherwise collect the rest of a 64 MiB file in memory. Over it the answer is `preview.too_large`.
 */
export const PREVIEW_TEXT_MAX_RECORD_BYTES = 4 * 1024 * 1024;
/**
 * Characters of cells one window carries (after the caps): 500 rows of 200 full cells would be 200 M characters. A window
 * that reaches it ends early with `nextFrom` at the next record, so the reader pages on instead of losing rows.
 */
export const PREVIEW_TEXT_WINDOW_MAX_CHARS = 2_000_000;

type TextPreview = Extract<AttachmentPreview, { format: 'text' }>;
/** The text arm of the preview without the file's identity, which the caller adds (`attachmentId`, `sha256`). */
export type TextPreviewWindow = Omit<TextPreview, 'attachmentId' | 'sha256'>;
type PreviewEncoding = TextPreview['encoding'];
type PreviewDelimiter = TextPreview['delimiter'];
/** The data-file extensions read as text; `.xlsx` is the sheet reader's (#3807 c2). */
export type TextPreviewExtension = Exclude<(typeof DATA_FILE_EXTENSIONS)[number], '.xlsx'>;
export type TextPreviewRefusal = 'preview.timeout' | 'preview.too_large' | 'preview.unsupported';
export type TextPreviewOutcome = { ok: true; window: TextPreviewWindow } | { ok: false; code: TextPreviewRefusal };

/** The delimiter each text extension is split by when the caller names none. */
export const TEXT_PREVIEW_DELIMITER_BY_EXTENSION = {
  '.csv': 'comma',
  '.tsv': 'tab',
  '.txt': 'none',
  '.log': 'none',
} as const satisfies Record<TextPreviewExtension, PreviewDelimiter>;

export function isTextPreviewExtension(extension: string): extension is TextPreviewExtension {
  return Object.hasOwn(TEXT_PREVIEW_DELIMITER_BY_EXTENSION, extension);
}

export interface TextPreviewInput {
  /** The file's bytes. Destroyed before this returns, whatever the outcome. */
  source: Readable;
  extension: TextPreviewExtension;
  window: Pick<AttachmentPreviewRequest, 'from' | 'limit' | 'encoding' | 'delimiter'>;
  /** Default `PREVIEW_TEXT_BUDGET_MS`; a test passes a short one. */
  budgetMs?: number;
  /** The caller is gone (the client closed the request): reading stops and the call rejects with the signal's reason. */
  signal?: AbortSignal;
}

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;
const REPLACEMENT_CHARACTER = '�';
/** The iconv-lite codec of each preview encoding; its UTF-8 decoder drops a leading BOM. */
const ICONV_CODEC = { 'utf-8': 'utf-8', 'utf-8-bom': 'utf-8', cp949: 'cp949' } as const satisfies Record<PreviewEncoding, string>;
const SEPARATOR: Record<Exclude<PreviewDelimiter, 'none'>, string> = { comma: ',', tab: '\t' };

/**
 * csv-parse options, pinned: every one below decides what a row or its number is, so a library default changing must
 * not change the preview.
 */
const CSV_OPTIONS = {
  // Each record comes with `info.lines`, the line it ends on; its first line is the previous record's end + 1.
  info: true,
  // Records are arrays: the header is row 1 like any other row, never column names.
  columns: false,
  // Rows may differ in width (logs, ragged exports) without an error.
  relax_column_count: true,
  // A quote inside an unquoted field (`5" pipe`) is text, not a parse error. Quoted fields still span lines.
  relax_quotes: true,
  quote: '"',
  // An empty line is a row of one empty cell, so every physical line belongs to some record and the numbering holds.
  skip_empty_lines: false,
  // The same line breaks the `none` split counts (`lineRecords`), whatever the first line ends with.
  record_delimiter: ['\r\n', '\n', '\r'],
  max_record_size: PREVIEW_TEXT_MAX_RECORD_BYTES,
  // Values stay text; the decoder already dropped a BOM.
  cast: false,
  bom: false,
  trim: false,
} as const satisfies CsvOptions;

/** One record of the source with the first physical line it starts on; `replaced` = a cell held a replacement character. */
interface SourceRecord {
  row: number;
  cells: string[];
  replaced: boolean;
}
const hasReplacement = (text: string) => text.includes(REPLACEMENT_CHARACTER);

/** Reads one window of a text data file, or answers why it cannot. Never reads more of the source than the window needs. */
export async function previewText(input: TextPreviewInput): Promise<TextPreviewOutcome> {
  const { source, signal } = input;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    source.destroy(new Error('preview budget exceeded'));
  }, input.budgetMs ?? PREVIEW_TEXT_BUDGET_MS);
  const onAbort = () => source.destroy(signal?.reason instanceof Error ? signal.reason : new Error('preview aborted'));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    const text = await openText(source, input.window.encoding);
    const delimiter = input.window.delimiter ?? TEXT_PREVIEW_DELIMITER_BY_EXTENSION[input.extension];
    const records = delimiter === 'none' ? lineRecords(text.chunks) : csvRecords(text.chunks, SEPARATOR[delimiter]);
    const window = await collectWindow(records, input.window);
    return { ok: true, window: { format: 'text', encoding: text.encoding, delimiter, sheet: null, sheets: [], ...window } };
  } catch (err) {
    if (expired) return { ok: false, code: 'preview.timeout' };
    if (err instanceof CsvError) return { ok: false, code: err.code === 'CSV_MAX_RECORD_SIZE' ? 'preview.too_large' : 'preview.unsupported' };
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    source.destroy();
  }
}

/** Reads the detection prefix, names the encoding and returns the whole source as decoded text chunks. */
async function openText(source: Readable, requested: PreviewEncoding | undefined): Promise<{ encoding: PreviewEncoding; chunks: AsyncGenerator<string> }> {
  const bytes: AsyncIterator<unknown> = source[Symbol.asyncIterator]();
  const head: Buffer[] = [];
  let headLength = 0;
  let ended = false;
  while (headLength < PREVIEW_TEXT_DETECT_BYTES) {
    const next = await bytes.next();
    if (next.done) {
      ended = true;
      break;
    }
    const chunk = asBuffer(next.value);
    head.push(chunk);
    headLength += chunk.length;
  }
  const first = Buffer.concat(head);
  const encoding = requested ?? detectEncoding(first.subarray(0, PREVIEW_TEXT_DETECT_BYTES), { complete: ended });
  const decoder = iconv.getDecoder(ICONV_CODEC[encoding]);
  async function* chunks(): AsyncGenerator<string> {
    const decodedHead = decoder.write(first);
    if (decodedHead) yield decodedHead;
    while (!ended) {
      const next = await bytes.next();
      if (next.done) break;
      const decoded = decoder.write(asBuffer(next.value));
      if (decoded) yield decoded;
    }
    const tail = decoder.end();
    if (tail) yield tail;
  }
  return { encoding, chunks: chunks() };
}

/**
 * BOM, then strict UTF-8 over the prefix, then CP949. `complete` = the prefix is the whole file; otherwise a character cut
 * at the prefix's end is not an error (`stream: true` keeps it pending), so a UTF-8 file is never read as CP949 for it.
 */
function detectEncoding(prefix: Buffer, { complete }: { complete: boolean }): PreviewEncoding {
  if (UTF8_BOM.every((byte, i) => prefix[i] === byte)) return 'utf-8-bom';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: !complete });
    return 'utf-8';
  } catch {
    // A fatal decoder throws on the first invalid sequence: the prefix is not UTF-8, which is the detection's answer, not a failure.
    return 'cp949';
  }
}

function asBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === 'string') return Buffer.from(chunk);
  throw new TypeError('preview source must yield bytes');
}

/** `comma` / `tab`: csv-parse over the decoded text, quoting and quoted line breaks included. */
async function* csvRecords(text: AsyncIterable<string>, separator: string): AsyncGenerator<SourceRecord> {
  const parser = parse({ ...CSV_OPTIONS, delimiter: separator });
  // The parser's iterator reports its own and the source's errors; this callback only keeps a pipeline torn down by an
  // early stop from reporting the teardown elsewhere. One text chunk in flight, so the stop leaves little read ahead.
  pipeline(Readable.from(text, { highWaterMark: 1 }), parser, () => {});
  let lastLine = 0;
  try {
    for await (const { record, info } of parser as AsyncIterable<{ record: string[]; info: { lines: number } }>) {
      yield { row: lastLine + 1, cells: record, replaced: record.some(hasReplacement) };
      lastLine = info.lines;
    }
  } finally {
    parser.destroy();
  }
}

/**
 * `none`: one cell per physical line, no quoting. A line break is `\r\n`, `\n` or `\r` (as in `CSV_OPTIONS`), also when
 * a `\r\n` is split across two chunks. Only one character past the cell cap is kept, so a 64 MiB line costs no memory;
 * a final line without a break is a row, a final break adds none.
 */
async function* lineRecords(text: AsyncIterable<string>): AsyncGenerator<SourceRecord> {
  let row = 1;
  let line = '';
  let lineReplaced = false;
  let afterCarriageReturn = false;
  const append = (piece: string) => {
    if (hasReplacement(piece)) lineReplaced = true;
    if (line.length <= PREVIEW_TEXT_MAX_CELL_CHARS) line += piece.slice(0, PREVIEW_TEXT_MAX_CELL_CHARS + 1 - line.length);
  };
  const take = (): SourceRecord => {
    // `replaced` covers the whole line, the tail past the cap included.
    const record = { row, cells: [line], replaced: lineReplaced };
    row += 1;
    line = '';
    lineReplaced = false;
    return record;
  };
  for await (const chunk of text) {
    let start = afterCarriageReturn && chunk.startsWith('\n') ? 1 : 0;
    afterCarriageReturn = false;
    for (let i = start; i < chunk.length; i++) {
      const ch = chunk[i];
      if (ch !== '\n' && ch !== '\r') continue;
      append(chunk.slice(start, i));
      yield take();
      if (ch === '\r') {
        if (i + 1 === chunk.length) afterCarriageReturn = true;
        else if (chunk[i + 1] === '\n') i += 1;
      }
      start = i + 1;
    }
    append(chunk.slice(start));
  }
  if (line.length > 0) yield take();
}

/** Cuts a cell to the cap without splitting a surrogate pair. */
function clip(cell: string): string {
  if (cell.length <= PREVIEW_TEXT_MAX_CELL_CHARS) return cell;
  const end = isHighSurrogate(cell.charCodeAt(PREVIEW_TEXT_MAX_CELL_CHARS - 1)) ? PREVIEW_TEXT_MAX_CELL_CHARS - 1 : PREVIEW_TEXT_MAX_CELL_CHARS;
  return cell.slice(0, end);
}
const HIGH_SURROGATE_FIRST = 0xd800;
const HIGH_SURROGATE_LAST = 0xdbff;
const isHighSurrogate = (code: number) => code >= HIGH_SURROGATE_FIRST && code <= HIGH_SURROGATE_LAST;

/** Takes the records of the window, cut to the caps; leaving the loop stops the source. */
async function collectWindow(
  records: AsyncIterable<SourceRecord>,
  window: { from: number; limit: number },
): Promise<Pick<TextPreviewWindow, 'rows' | 'nextFrom' | 'truncated' | 'encodingReplaced'>> {
  const rows: TextPreviewWindow['rows'] = [];
  const truncated = { columns: false, cells: false };
  let encodingReplaced = false;
  let nextFrom: number | null = null;
  let chars = 0;
  for await (const record of records) {
    if (record.row < window.from) continue;
    const kept = record.cells.slice(0, PREVIEW_TEXT_MAX_COLUMNS);
    const cells = kept.map(clip);
    const size = cells.reduce((sum, cell) => sum + cell.length, 0);
    if (rows.length === window.limit || (rows.length > 0 && chars + size > PREVIEW_TEXT_WINDOW_MAX_CHARS)) {
      nextFrom = record.row;
      break;
    }
    rows.push({ row: record.row, cells });
    chars += size;
    if (record.cells.length > kept.length) truncated.columns = true;
    if (cells.some((cell, i) => cell !== kept[i])) truncated.cells = true;
    if (record.replaced) encodingReplaced = true;
  }
  return { rows, nextFrom, truncated, encodingReplaced };
}
