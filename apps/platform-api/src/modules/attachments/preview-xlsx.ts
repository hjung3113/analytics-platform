import { addAbortListener } from 'node:events';
import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished, type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import type { AttachmentPreview, AttachmentPreviewErrorCode, AttachmentPreviewRequest } from '@ap/contract-schemas';
import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';

import { errorFields, type JobLog } from '../../lib/job-log.js';

import { PREVIEW_BUDGET_MS, windowCollector } from './preview-window.js';
import { indexSharedStrings, readWorksheet, sharedStringLookup, workbookParts, workbookTabs } from './preview-xlsx-xml.js';
import { XlsxRefusal, invalidXlsx, zipEntries, zipInflater } from './preview-xlsx-zip.js';

const WORKBOOK_XML = 'xl/workbook.xml';
const WORKBOOK_RELS = 'xl/_rels/workbook.xml.rels';
const COMPRESSED_MAX_BYTES = UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'];
const PREVIEW_XLSX_MAX_CONCURRENT = 2;
const SPOOL_BUFFER_BYTES = 256 * 1024;
const SOURCE_CLOSE_POLL_MS = 10;
const TEMP_DIR_PREFIX = 'ap-preview-xlsx-';
const TEMP_DIR_STALE_AGE_MS = 10 * 60_000;
const TEMP_REMOVE_ATTEMPTS = 3;
const TEMP_REMOVE_BACKOFF_MS = 10;
// The archive can use 64 MiB. Its derived shared-string files share the remaining 256 MiB.
const PREVIEW_XLSX_MAX_WRITE_BYTES = 5 * COMPRESSED_MAX_BYTES;
interface XlsxLimits { compressedBytes: number; entryBytes: number; totalBytes: number; writeBytes: number }

const DEFAULT_LIMITS: XlsxLimits = {
  compressedBytes: COMPRESSED_MAX_BYTES,
  entryBytes: 4 * COMPRESSED_MAX_BYTES,
  totalBytes: 8 * COMPRESSED_MAX_BYTES,
  writeBytes: PREVIEW_XLSX_MAX_WRITE_BYTES,
};

type SheetWindow = Omit<Extract<AttachmentPreview, { format: 'sheet' }>, 'attachmentId' | 'sha256'>;
type XlsxPreviewOutcome = { ok: true; window: SheetWindow } | { ok: false; code: AttachmentPreviewErrorCode };

type OpenSource = (signal: AbortSignal) => Promise<Readable | null>;
type XlsxPreviewInput = ({ source: Readable } | { openSource: OpenSource }) & {
  window: Pick<AttachmentPreviewRequest, 'sheet' | 'from' | 'limit'>;
  budgetMs?: number;
  signal?: AbortSignal;
  limits?: Partial<XlsxLimits>;
  admission?: ReturnType<typeof createXlsxPreviewAdmission>;
  logError?: JobLog['error'];
};

export function createXlsxPreviewAdmission(limit: number) {
  let active = 0;
  const waiters = new Set<() => void>();
  function release() {
    const next = waiters.values().next().value;
    if (next) next();
    else active--;
  }
  return {
    async acquire(signal: AbortSignal): Promise<() => void> {
      signal.throwIfAborted();
      if (active < limit) {
        active++;
        return release;
      }
      return new Promise((resolve, reject) => {
        const grant = () => {
          waiters.delete(grant);
          abort[Symbol.dispose]();
          resolve(release);
        };
        const abort = addAbortListener(signal, () => {
          waiters.delete(grant);
          reject(signal.reason);
        });
        waiters.add(grant);
      });
    },
  };
}

const processAdmission = createXlsxPreviewAdmission(PREVIEW_XLSX_MAX_CONCURRENT);
let tempSweepStarted = false;

function ownSource(stream: Readable) {
  const failure = new AbortController();
  const onError = (error: unknown) => failure.abort(error);
  stream.on('error', onError);
  if (stream.errored) onError(stream.errored);
  let closing: Promise<void> | undefined;

  async function waitForClose() {
    stream.destroy();
    let confirmClosed!: () => void;
    const closed = new Promise<void>(resolve => { confirmClosed = resolve; });
    function checkClosed() {
      if (stream.closed) confirmClosed();
    }
    // End-of-stream can settle before destruction completes. Conversely, an
    // asynchronous destroy with emitClose disabled may have no terminal event.
    const stopObserving = finished(stream, { error: false }, checkClosed);
    const poll = stream.closed ? undefined : setInterval(checkClosed, SOURCE_CLOSE_POLL_MS);
    try {
      await closed;
    } finally {
      clearInterval(poll);
      stopObserving();
      stream.off('error', onError);
    }
  }

  return { stream, failure: failure.signal, close: () => closing ??= waitForClose() };
}

function openBeforeAbort(openSource: OpenSource, signal: AbortSignal): Promise<ReturnType<typeof ownSource> | null> {
  return new Promise((resolve, reject) => {
    const abort = addAbortListener(signal, () => reject(signal.reason));
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return openSource(signal);
    }).then(async stream => {
      abort[Symbol.dispose]();
      const source = stream && ownSource(stream);
      if (signal.aborted) {
        reject(signal.reason);
        await source?.close();
      } else {
        resolve(source);
      }
    }, error => {
      abort[Symbol.dispose]();
      reject(error);
    });
  });
}

async function spool(source: ReturnType<typeof ownSource>, archive: string, ceiling: number, countWrite: (bytes: number) => void, signal: AbortSignal): Promise<number> {
  let size = 0;
  const count = new Transform({
    highWaterMark: SPOOL_BUFFER_BYTES,
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      try {
        if (size > ceiling) throw new XlsxRefusal('preview.too_large');
        countWrite(chunk.length);
      } catch (error) {
        callback(error as Error);
        return;
      }
      callback(null, chunk);
    },
  });
  // The owned transform and file writer can settle on abort even when the source emits no terminal event.
  const stopObserving = finished(source.stream, { writable: false, error: false }, error => {
    if (error) count.destroy(error);
  });
  try {
    source.stream.pipe(count);
    await pipeline(count, createWriteStream(archive, { flags: 'wx', highWaterMark: SPOOL_BUFFER_BYTES }), {
      signal: AbortSignal.any([signal, source.failure]),
    });
  } finally {
    source.stream.unpipe(count);
    stopObserving();
  }
  return size;
}

function logRemovalFailure(logError: XlsxPreviewInput['logError'], dir: string, error: unknown) {
  logError?.('attachments: XLSX preview temp directory removal failed', { dir, code: errorFields(error).err_code });
}

async function sweepStaleTempDirs(logError: XlsxPreviewInput['logError']): Promise<void> {
  const root = tmpdir();
  const staleBefore = Date.now() - TEMP_DIR_STALE_AGE_MS;
  for (const name of await readdir(root)) {
    if (!name.startsWith(TEMP_DIR_PREFIX)) continue;
    const dir = join(root, name);
    const entry = await lstat(dir).catch(() => {
      // A directory can disappear during the scan. Skip entries whose age cannot be confirmed.
      return undefined;
    });
    if (!entry?.isDirectory() || entry.mtimeMs >= staleBefore) continue;
    try {
      await rm(dir, { recursive: true, force: true });
    } catch (error) {
      logRemovalFailure(logError, dir, error);
    }
  }
}

async function removeTempDir(dir: string, logError: XlsxPreviewInput['logError']): Promise<void> {
  for (let attempt = 1; attempt <= TEMP_REMOVE_ATTEMPTS; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === TEMP_REMOVE_ATTEMPTS) {
        logRemovalFailure(logError, dir, error);
        return;
      }
      await delay(TEMP_REMOVE_BACKOFF_MS * attempt);
    }
  }
}

export async function previewXlsx(input: XlsxPreviewInput): Promise<XlsxPreviewOutcome> {
  let source = 'source' in input ? ownSource(input.source) : null;
  const { window, signal: caller, admission = processAdmission } = input;
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  const deadline = new AbortController();
  const budgetMs = input.budgetMs ?? PREVIEW_BUDGET_MS;
  const timer = setTimeout(() => deadline.abort(), budgetMs);
  if (budgetMs <= 0) deadline.abort();
  const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;
  if (!tempSweepStarted) {
    tempSweepStarted = true;
    void sweepStaleTempDirs(input.logError).catch(() => {
      // A failed scan of leftovers cannot affect the current preview.
    });
  }
  let dir: string | undefined;
  let release: (() => void) | undefined;
  let written = 0;
  function countWrite(bytes: number) {
    written += bytes;
    if (written > limits.writeBytes) throw new XlsxRefusal('preview.too_large');
  }
  try {
    const queued = source ? AbortSignal.any([signal, source.failure]) : signal;
    release = await admission.acquire(queued);
    signal.throwIfAborted();
    if ('openSource' in input) source = await openBeforeAbort(input.openSource, signal);
    if (!source) return { ok: false, code: 'preview.not_found' };
    signal.throwIfAborted();
    source.failure.throwIfAborted();
    dir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
    source.failure.throwIfAborted();
    signal.throwIfAborted();
    const archive = join(dir, 'archive');
    const size = await spool(source, archive, limits.compressedBytes, countWrite, signal);
    const result = await readWorkbook(archive, size, dir, window, limits, countWrite, signal);
    await source.close();
    signal.throwIfAborted();
    source.failure.throwIfAborted();
    return { ok: true, window: result };
  } catch (error) {
    caller?.throwIfAborted();
    if (deadline.signal.aborted) return { ok: false, code: 'preview.timeout' };
    const failure: unknown = source?.failure.aborted ? source.failure.reason : error;
    if (failure instanceof XlsxRefusal) return { ok: false, code: failure.code };
    throw failure;
  } finally {
    clearTimeout(timer);
    try {
      await source?.close();
      if (dir) await removeTempDir(dir, input.logError);
    } finally {
      release?.();
    }
  }
}

async function readWorkbook(
  archive: string,
  size: number,
  dir: string,
  requested: XlsxPreviewInput['window'],
  limits: XlsxLimits,
  countWrite: (bytes: number) => void,
  signal: AbortSignal,
): Promise<SheetWindow> {
  await using file = await open(archive, 'r');
  const entries = await zipEntries(file, size, signal);
  const inflate = zipInflater({ archive, signal, ...limits });
  const workbook = entries.get(WORKBOOK_XML);
  if (!workbook) invalidXlsx();
  const tabs = await inflate(workbook, xml => workbookTabs(xml, signal));
  if (!tabs) invalidXlsx();
  const chosen = requested.sheet === undefined ? tabs[0] : tabs.find(tab => tab.name === requested.sheet);
  if (!chosen) throw new XlsxRefusal('preview.not_found');

  const rels = entries.get(WORKBOOK_RELS);
  if (!rels) invalidXlsx();
  const parts = await inflate(rels, xml => workbookParts(xml, chosen, signal));
  if (!parts) invalidXlsx();
  const { worksheet, strings } = parts;
  const isWorkbookPart = (name: string) => name === WORKBOOK_XML || name === WORKBOOK_RELS;
  const sheet = entries.get(worksheet);
  if (!sheet || isWorkbookPart(worksheet) || worksheet === strings) invalidXlsx();
  const stringsEntry = strings === undefined ? undefined : entries.get(strings);
  if (strings !== undefined && (!stringsEntry || isWorkbookPart(strings))) invalidXlsx();

  for (const [name, entry] of entries) {
    if (!isWorkbookPart(name) && name !== worksheet && name !== strings) await inflate(entry);
  }

  const window = windowCollector(requested);
  const sheetInput = { from: requested.from, window, signal };
  if (stringsEntry) {
    await using index = await open(join(dir, 'index'), 'wx+');
    await using data = await open(join(dir, 'values'), 'wx+');
    const count = await inflate(stringsEntry, xml => indexSharedStrings({ xml, index, data, countWrite, signal }));
    if (count === undefined) invalidXlsx();
    const lookup = sharedStringLookup(index, data, count);
    await inflate(sheet, xml => readWorksheet({ ...sheetInput, xml, lookup }));
  } else {
    await inflate(sheet, xml => readWorksheet({ ...sheetInput, xml }));
  }
  return { format: 'sheet', sheet: chosen.name, sheets: tabs.map(({ name }) => ({ name })), encoding: null, delimiter: null, ...window.result() };
}
