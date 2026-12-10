import { createHash } from 'node:crypto';
import { Readable, addAbortSignal } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

import {
  inspectArchiveBytes, type LogArchiveInspectionLimits, LOG_ARCHIVE_MAX_BYTES, LOG_ARCHIVE_MIME_TYPES, type LogArchiveEntry, type LogArchiveInspection, type LogArchiveRefusal, logArchiveExtension,
} from '@ap/contract-schemas/log-archive-inspector';
import type { FastifyRequest } from 'fastify';

import type { DataFile, DataFileIntakeArgs, DataFileUploadSteps } from './data-file-intake.js';
import { FilenameSanitizeError, sanitizeFilename } from './filename-sanitize.js';
import type { UploadCommandResult } from './service.js';
import { type UploadPartFailure, drainPart, readFilePart, requestAborted } from './upload-part.js';

export function inspectLogArchive(
  filename: string,
  bytes: Uint8Array,
  { signal, limits }: { signal?: AbortSignal | undefined; limits?: LogArchiveInspectionLimits } = {},
): Promise<LogArchiveInspection> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  return inspectArchiveBytes(filename, bytes, {
    decodeName: name => decoder.decode(name),
    hash() {
      const hash = createHash('sha256');
      return { update: chunk => { hash.update(chunk); }, digest: () => hash.digest('hex') };
    },
    checkAbort: () => signal?.throwIfAborted(),
    async *inflate(compressed) {
      const inflater = createInflateRaw();
      if (signal) addAbortSignal(signal, inflater);
      inflater.end(compressed);
      try {
        yield* inflater;
        if (inflater.bytesWritten !== compressed.length) throw new TypeError('Trailing archive bytes');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR') throw new TypeError('Invalid compression stream', { cause: error });
        throw error;
      }
    },
  }, limits);
}

export type LogArchiveIntakeResult =
  | ({ ok: true; file: DataFile; entries: LogArchiveEntry[] } & UploadCommandResult)
  | UploadPartFailure
  | { ok: false; reason: LogArchiveRefusal };

/** Validate the bounded compressed body before staging it. The storage and record steps are shared with data-file. */
export async function intakeLogArchive(
  steps: DataFileUploadSteps,
  req: FastifyRequest,
  args: DataFileIntakeArgs & { signal?: AbortSignal },
): Promise<LogArchiveIntakeResult> {
  const aborted = () => args.signal?.aborted || requestAborted(req);
  const read = await readFilePart(req, { maxBytes: LOG_ARCHIVE_MAX_BYTES }, async part => {
    let filename: string;
    try {
      filename = sanitizeFilename(part.filename ?? '');
    } catch (err) {
      await drainPart(part);
      if (err instanceof FilenameSanitizeError) return { ok: false as const, reason: 'invalid_filename' as const, sanitizeReason: err.reason };
      throw err;
    }
    const extension = logArchiveExtension(filename);
    if (!extension) {
      await drainPart(part);
      return { ok: false as const, reason: 'unsupported_type' as const };
    }
    const chunks: Buffer[] = [];
    let sizeBytes = 0;
    for await (const chunk of part.file as AsyncIterable<Buffer>) {
      sizeBytes += chunk.length;
      if (sizeBytes > LOG_ARCHIVE_MAX_BYTES) return { ok: false as const, reason: 'too_large' as const };
      chunks.push(chunk);
    }
    if (part.file.truncated) return { ok: false as const, reason: 'too_large' as const };
    const bytes = Buffer.concat(chunks, sizeBytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return {
      ok: true as const, bytes,
      file: { filename, sizeBytes, mimeType: LOG_ARCHIVE_MIME_TYPES[extension], sha256 },
    };
  });
  if (aborted()) return { ok: false, reason: 'aborted' };
  if (!read.ok) return read;

  const { file, bytes } = read;
  let inspected;
  try {
    inspected = await inspectLogArchive(file.filename, bytes, { signal: args.signal });
  } catch (error) {
    if (aborted()) return { ok: false, reason: 'aborted' };
    throw error;
  }
  if (aborted()) return { ok: false, reason: 'aborted' };
  if (!inspected.ok) return inspected;

  const requestHash = args.fingerprint(file);
  const object = steps.newUploadObject(args.actor, file.filename);
  try {
    const body = Readable.from([bytes]);
    if (args.signal) addAbortSignal(args.signal, body);
    await steps.putObject({ storageKey: object.storageKey, bytes: body, mimeType: file.mimeType });
  } catch (error) {
    await steps.discardObject(object.storageKey);
    if (aborted()) return { ok: false, reason: 'aborted' };
    throw error;
  }
  if (aborted()) {
    await steps.discardObject(object.storageKey);
    return { ok: false, reason: 'aborted' };
  }
  // recordUpload takes over cleanup from here so a failed COMMIT acknowledgement cannot erase referenced bytes.
  try {
    const result = await steps.recordUpload({
      actor: args.actor, object, ...file, idempotencyKey: args.idempotencyKey, requestHash,
      intakeProfile: 'log-archive', archiveEntries: inspected.entries, signal: args.signal,
    });
    return { ok: true, file, entries: inspected.entries, ...result };
  } catch (error) {
    if (args.signal?.aborted && error === args.signal.reason) return { ok: false, reason: 'aborted' };
    throw error;
  }
}
