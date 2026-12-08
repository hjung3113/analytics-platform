import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { AttachmentPreview, AttachmentPreviewErrorCode, AttachmentPreviewRequest } from '@ap/contract-schemas';
import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';

import { PREVIEW_BUDGET_MS, windowCollector } from './preview-window.js';
import { indexSharedStrings, readWorksheet, sharedStringLookup, workbookParts, workbookTabs } from './preview-xlsx-xml.js';
import { XlsxRefusal, invalidXlsx, zipEntries, zipInflater } from './preview-xlsx-zip.js';

const WORKBOOK_XML = 'xl/workbook.xml';
const WORKBOOK_RELS = 'xl/_rels/workbook.xml.rels';
const COMPRESSED_MAX_BYTES = UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'];
interface XlsxLimits { compressedBytes: number; entryBytes: number; totalBytes: number }

const DEFAULT_LIMITS: XlsxLimits = {
  compressedBytes: COMPRESSED_MAX_BYTES,
  entryBytes: 4 * COMPRESSED_MAX_BYTES,
  totalBytes: 8 * COMPRESSED_MAX_BYTES,
};

type SheetWindow = Omit<Extract<AttachmentPreview, { format: 'sheet' }>, 'attachmentId' | 'sha256'>;
type XlsxPreviewOutcome = { ok: true; window: SheetWindow } | { ok: false; code: AttachmentPreviewErrorCode };

interface XlsxPreviewInput {
  /** Owned by the reader and destroyed on every exit. */
  source: Readable;
  window: Pick<AttachmentPreviewRequest, 'sheet' | 'from' | 'limit'>;
  budgetMs?: number;
  signal?: AbortSignal;
  limits?: Partial<XlsxLimits>;
}

async function spool(source: Readable, archive: string, ceiling: number, signal: AbortSignal): Promise<number> {
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > ceiling) {
        callback(new XlsxRefusal('preview.too_large'));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(source, count, createWriteStream(archive, { flags: 'wx' }), { signal });
  return size;
}

export async function previewXlsx(input: XlsxPreviewInput): Promise<XlsxPreviewOutcome> {
  const { source, window, signal: caller } = input;
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), input.budgetMs ?? PREVIEW_BUDGET_MS);
  const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;
  let dir: string | undefined;
  try {
    signal.throwIfAborted();
    dir = await mkdtemp(join(tmpdir(), 'ap-preview-xlsx-'));
    const archive = join(dir, 'archive');
    const size = await spool(source, archive, limits.compressedBytes, signal);
    const result = await readWorkbook(archive, size, dir, window, limits, signal);
    signal.throwIfAborted();
    return { ok: true, window: result };
  } catch (error) {
    caller?.throwIfAborted();
    if (deadline.signal.aborted) return { ok: false, code: 'preview.timeout' };
    if (error instanceof XlsxRefusal) return { ok: false, code: error.code };
    throw error;
  } finally {
    clearTimeout(timer);
    source.destroy();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

async function readWorkbook(
  archive: string,
  size: number,
  dir: string,
  requested: XlsxPreviewInput['window'],
  limits: XlsxLimits,
  signal: AbortSignal,
): Promise<SheetWindow> {
  await using file = await open(archive, 'r');
  const { entries, dataEnd } = await zipEntries(file, size, signal);
  const inflate = zipInflater({ archive, file, dataEnd, signal, ...limits });
  const workbook = entries.get(WORKBOOK_XML);
  if (!workbook) invalidXlsx();
  const workbookPath = join(dir, 'workbook');
  await inflate(workbook, workbookPath);
  const tabs = await workbookTabs(workbookPath, signal);
  const chosen = requested.sheet === undefined ? tabs[0] : tabs.find(tab => tab.name === requested.sheet);
  if (!chosen) throw new XlsxRefusal('preview.not_found');

  const rels = entries.get(WORKBOOK_RELS);
  if (!rels) invalidXlsx();
  const relsPath = join(dir, 'rels');
  await inflate(rels, relsPath);
  const { worksheet, strings } = await workbookParts(relsPath, chosen, signal);
  const isWorkbookPart = (name: string) => name === WORKBOOK_XML || name === WORKBOOK_RELS;
  if (!entries.has(worksheet) || isWorkbookPart(worksheet) || worksheet === strings) invalidXlsx();
  if (strings && (!entries.has(strings) || isWorkbookPart(strings))) invalidXlsx();
  const sheetPath = join(dir, 'sheet');
  const stringsPath = join(dir, 'strings');
  for (const [name, entry] of entries) {
    if (isWorkbookPart(name)) continue;
    let destination: string | undefined;
    if (name === worksheet) destination = sheetPath;
    if (name === strings) destination = stringsPath;
    await inflate(entry, destination);
  }

  const collector = windowCollector(requested);
  const sheetInput = { xml: sheetPath, from: requested.from, window: collector, signal };
  if (strings) {
    await using index = await open(join(dir, 'index'), 'wx+');
    await using data = await open(join(dir, 'values'), 'wx+');
    const count = await indexSharedStrings({ xml: stringsPath, index, data, signal });
    await readWorksheet({ ...sheetInput, lookup: sharedStringLookup(index, data, count) });
  } else {
    await readWorksheet(sheetInput);
  }
  return { format: 'sheet', sheet: chosen.name, sheets: tabs.map(({ name }) => ({ name })), encoding: null, delimiter: null, ...collector.result() };
}
