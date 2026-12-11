import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import type { RoundLogPreviewRefusal } from '@ap/contract-schemas';
import {
  LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_MAX_BYTES, logArchiveExtension, readRoundLogWindow, validLogArchiveEntryName,
} from '@ap/contract-schemas/log-archive-inspector';

import { createPreviewAdmission } from './preview-admission.js';
import { XlsxRefusal, zipEntries, zipInflater } from './preview-xlsx-zip.js';

const MAX_CONCURRENT_ROUND_LOG_PREVIEWS = 2;
const processAdmission = createPreviewAdmission(MAX_CONCURRENT_ROUND_LOG_PREVIEWS);

export type PinnedLogEntry = {
  entryName: string;
  contentSha256: string;
  lineCount: number;
  byteCount: number;
};

class ArchiveRefusal extends Error {
  constructor(readonly code: RoundLogPreviewRefusal) {
    super(code);
  }
}

/** Authenticate the compressed object before trusting offsets, names, or limits checked at intake. */
async function spool(body: Readable, path: string, archiveBytes: number, archiveSha256: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(body, new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > LOG_ARCHIVE_MAX_BYTES || size > archiveBytes) {
        done(new ArchiveRefusal('preview.too_large'));
        return;
      }
      hash.update(chunk);
      done(null, chunk);
    },
  }), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
  if (size !== archiveBytes || hash.digest('hex') !== archiveSha256) throw new ArchiveRefusal('preview.unsupported');
}

type ArchiveReadInput = {
  filename: string;
  archiveSha256: string;
  archiveBytes: number;
  entry: PinnedLogEntry;
  expiresAt: number;
  signal?: AbortSignal;
  openSource: (signal: AbortSignal) => Promise<Readable | null>;
};

type EntryConsumer<T> = (source: AsyncIterable<Buffer>, dir: string, signal: AbortSignal) => Promise<T>;
type EntryFinish<T, R> = (value: T, budget: {
  signal: AbortSignal;
  removeScratch: () => Promise<void>;
  releaseWhenClosed: (stream: Readable) => void;
}) => Promise<R>;

export function previewRoundLogArchive(input: ArchiveReadInput & { window: { from: number; limit: number } }) {
  return readRoundLogArchive(input, async (source) => {
    async function* decode() {
      const decoder = new TextDecoder();
      for await (const chunk of source) yield decoder.decode(chunk, { stream: true });
      yield decoder.decode();
    }
    return readRoundLogWindow(decode(), { ...input.window, lineCount: input.entry.lineCount });
  }, async result => result);
}

/** Stage the verified raw entry on disk so failed integrity checks never send a partial response. */
export function streamRoundLogArchive(input: ArchiveReadInput & { beforeStream: (signal: AbortSignal) => Promise<void> }) {
  return readRoundLogArchive(input, async (source, dir, signal) => {
    const path = join(dir, 'entry');
    await pipeline(source, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
    return path;
  }, async (path, { signal, removeScratch, releaseWhenClosed }) => {
    const file = await open(path, 'r');
    try {
      // Unlink the scratch files now. The response stream owns the open descriptor and slot.
      await removeScratch();
      signal.throwIfAborted();
      await input.beforeStream(signal);
      signal.throwIfAborted();
      const stream = file.createReadStream({ signal });
      releaseWhenClosed(stream);
      return { ok: true, stream } as const;
    } catch (error) {
      await file.close();
      throw error;
    }
  });
}

async function readRoundLogArchive<T, R>(input: ArchiveReadInput, consumeEntry: EntryConsumer<T>, finish: EntryFinish<T, R>) {
  const { entry } = input;
  const tooLarge = { ok: false, code: 'preview.too_large' } as const;
  const unsupported = { ok: false, code: 'preview.unsupported' } as const;
  const timeout = { ok: false, code: 'preview.timeout' } as const;
  const format = logArchiveExtension(input.filename);
  if (!format || (format === '.gz' && input.filename !== entry.entryName)) return unsupported;
  if (input.archiveBytes > LOG_ARCHIVE_MAX_BYTES || entry.byteCount > LOG_ARCHIVE_ENTRY_MAX_BYTES) return tooLarge;
  const remaining = input.expiresAt - performance.now();
  if (remaining <= 0) return timeout;
  const deadline = AbortSignal.timeout(Math.ceil(remaining));
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  let dir: string | undefined;
  let release: (() => void) | undefined;
  async function removeScratch() {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 2 });
    dir = undefined;
  }

  function releaseWhenClosed(stream: Readable) {
    if (release) stream.once('close', release);
    release = undefined;
  }

  async function consume(source: AsyncIterable<Buffer>, scratch: string) {
    const hash = createHash('sha256');
    let size = 0;
    async function* checked() {
      for await (const chunk of source) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > entry.byteCount || size > LOG_ARCHIVE_ENTRY_MAX_BYTES) throw new ArchiveRefusal('preview.too_large');
        hash.update(chunk);
        yield chunk;
      }
      if (size !== entry.byteCount || hash.digest('hex') !== entry.contentSha256) throw new ArchiveRefusal('preview.unsupported');
    }
    return consumeEntry(checked(), scratch, signal);
  }

  try {
    release = await processAdmission.acquire(signal);
    signal.throwIfAborted();
    const scratch = await mkdtemp(join(tmpdir(), 'ap-round-log-preview-'));
    dir = scratch;
    signal.throwIfAborted();
    const path = join(dir, 'archive');
    const source = await input.openSource(signal);
    if (!source) return { ok: false, code: 'preview.not_found' } as const;
    await spool(source, path, input.archiveBytes, input.archiveSha256, signal);
    let result;
    if (format === '.zip') {
      const file = await open(path, 'r');
      try {
        const entries = await zipEntries(file, input.archiveBytes, signal, validLogArchiveEntryName);
        const selected = entries.get(entry.entryName);
        if (!selected || selected.inflatedBytes !== entry.byteCount) return unsupported;
        const inflate = zipInflater({ archive: path, entryBytes: entry.byteCount, totalBytes: entry.byteCount, signal });
        result = await inflate(selected, inflated => consume(inflated, scratch));
      } finally {
        await file.close();
      }
    } else {
      await pipeline(createReadStream(path), createGunzip(), async (inflated) => {
        result = await consume(inflated, scratch);
      }, { signal });
    }
    signal.throwIfAborted();
    if (performance.now() >= input.expiresAt) return timeout;
    return result === undefined ? unsupported : await finish(result, { signal, removeScratch, releaseWhenClosed });
  } catch (error) {
    input.signal?.throwIfAborted();
    if (deadline.aborted) return timeout;
    if (error instanceof ArchiveRefusal || error instanceof XlsxRefusal) return { ok: false, code: error.code } as const;
    if (error instanceof Error && 'code' in error && (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR')) return unsupported;
    throw error;
  } finally {
    try {
      await removeScratch();
    } finally {
      release?.();
    }
  }
}
