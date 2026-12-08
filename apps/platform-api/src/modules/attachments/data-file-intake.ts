// The streamed intake of the `data-file` upload profile (#3807, ADR-0140 amendment): `.csv .tsv .txt .log .xlsx` up to
// 64 MiB, never held in memory whole and never spooled to a temp file.
//
// Pipeline: the multipart part → `guardedBody` (counts bytes, feeds the SHA-256, holds back the first 64 KiB until the
// content judgment passes) → `storage.put(Readable)` (lib-storage sends 5 MiB parts and aborts on a stream error). The
// row and its audit are written only after the stream ended and the hash is known, by the same `recordUpload` step
// `uploadAttachmentCommand` uses (ATT-01/02). Every failure before that step (too large, wrong content, a client that
// left or timed out, a storage error, a second file part) deletes the object and writes no row; the caller's `finally`
// releases the upload slot.
//
// The type is judged by extension plus content, never by the declared MIME (browsers often send none for `.tsv` and
// `.log`); the recorded MIME is the contract's one for the extension.

import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import { DATA_FILE_MIME_TYPES, dataFileExtension } from '@ap/contract-schemas';
import type { FastifyRequest } from 'fastify';

import { FilenameSanitizeError, sanitizeFilename } from './filename-sanitize.js';
import type {
  RecordUploadInput,
  UploadAttachmentActor,
  UploadCommandResult,
  UploadIntakeArgs,
  UploadObject,
} from './service.js';
import {
  DATA_FILE_MAX_BYTES,
  type MultipartFile,
  type UploadPartFailure,
  drainPart,
  readFilePart,
  requestAborted,
} from './upload-part.js';

/** The first bytes the content judgment reads; nothing reaches storage before they are judged. */
export const DATA_FILE_SNIFF_BYTES = 64 * 1024;
const ZIP_LOCAL_FILE_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const NUL = 0x00;

type DataFileExtension = NonNullable<ReturnType<typeof dataFileExtension>>;

/** The stored file as measured while it streamed: what the fingerprint and the row are built from. */
export interface DataFile {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

/** Refused by content: a text file with a NUL byte (UTF-16 included) or an `.xlsx` that is not a zip. */
export type DataFileTypeMismatch = { ok: false; reason: 'type_mismatch'; extension: DataFileExtension };

export type DataFileIntakeResult = ({ ok: true; file: DataFile } & UploadCommandResult) | UploadPartFailure | DataFileTypeMismatch;

export interface DataFileIntakeArgs {
  actor: UploadAttachmentActor;
  idempotencyKey: string;
  /** The route's idempotency fingerprint of the measured file; it must name the profile (a key is never shared across routes). */
  fingerprint: (file: DataFile) => string;
}

/** The upload steps of the attachments service, shared with `uploadAttachmentCommand`. */
export interface DataFileUploadSteps {
  newUploadObject(actor: UploadAttachmentActor, filename: string): UploadObject;
  /** ATT-01: before any transaction; a storage outage throws `storage.unavailable`. */
  putObject(args: { storageKey: string; bytes: Readable; mimeType: string }): Promise<void>;
  /** Best-effort and idempotent: a missing object is not an error. */
  discardObject(storageKey: string): Promise<void>;
  recordUpload(args: RecordUploadInput & UploadIntakeArgs): Promise<UploadCommandResult>;
}

type Stored = { ok: true; file: DataFile; object: UploadObject };
/** The put failed for a reason of its own (storage): rethrown once the part loop returned, which judges what it catches. */
type StoreFailed = { ok: false; reason: 'store_failed'; err: unknown };

/** Reads the one `file` part of `req` as a data file, stores it and records the row. Storage outages and idempotency conflicts throw. */
export async function intakeDataFile(
  steps: DataFileUploadSteps,
  req: FastifyRequest,
  args: DataFileIntakeArgs,
): Promise<DataFileIntakeResult> {
  // The object this request stored, until it is recorded: a later refusal (a second file part, a parse error) deletes it.
  let stored: UploadObject | undefined;
  const read = await readFilePart(req, { maxBytes: DATA_FILE_MAX_BYTES }, async (part) => {
    const judged = await storePart(steps, req, part, args.actor);
    if (judged.ok) stored = judged.object;
    return judged;
  });
  if (!read.ok) {
    if (stored) await steps.discardObject(stored.storageKey);
    if (read.reason === 'store_failed') throw read.err;
    return read;
  }
  const { file, object } = read;
  const result = await steps.recordUpload({
    actor: args.actor,
    object,
    sizeBytes: file.sizeBytes,
    mimeType: file.mimeType,
    filename: file.filename,
    idempotencyKey: args.idempotencyKey,
    requestHash: args.fingerprint(file),
    intakeProfile: 'data-file',
    sha256: file.sha256,
  });
  return { ok: true, file, ...result };
}

/** What the guard saw. A refusal or a body failure is set before the guard throws, so the caller can tell it from a storage error. */
interface GuardState {
  refusal?: { ok: false; reason: 'too_large' } | DataFileTypeMismatch;
  bodyError?: unknown;
  measured?: { sizeBytes: number; sha256: string };
}

async function storePart(
  steps: DataFileUploadSteps,
  req: FastifyRequest,
  part: MultipartFile,
  actor: UploadAttachmentActor,
): Promise<Stored | StoreFailed | UploadPartFailure | DataFileTypeMismatch> {
  let filename: string;
  try {
    filename = sanitizeFilename(part.filename ?? '');
  } catch (err) {
    await drainPart(part);
    if (err instanceof FilenameSanitizeError) return { ok: false, reason: 'invalid_filename', sanitizeReason: err.reason };
    throw err;
  }
  const extension = dataFileExtension(filename);
  if (!extension) {
    await drainPart(part);
    return { ok: false, reason: 'unsupported_type', mimeType: part.mimetype };
  }

  const state: GuardState = {};
  const body = Readable.from(guardedBody(part, extension, state));
  const mimeType = DATA_FILE_MIME_TYPES[extension];
  const object = steps.newUploadObject(actor, filename);
  try {
    await steps.putObject({ storageKey: object.storageKey, bytes: body, mimeType });
    // A storage that resolved without reading the body to its end stored a partial object.
    if (!state.measured) throw new Error('storage put resolved before the upload body ended');
  } catch (err) {
    // Stop the guard without destroying the part, delete whatever was stored, then read the rest of the body so the
    // connection is not held open (a client that left has nothing left to read).
    body.destroy();
    await finished(body).catch(() => undefined); // closed either way; its error is the one judged below
    await steps.discardObject(object.storageKey);
    await drainPart(part);
    if (state.refusal) return state.refusal;
    if (requestAborted(req)) return { ok: false, reason: 'aborted' };
    if (state.bodyError !== undefined) return { ok: false, reason: 'malformed', err: state.bodyError };
    return { ok: false, reason: 'store_failed', err };
  }
  return { ok: true, object, file: { filename, mimeType, ...state.measured } };
}

async function* guardedBody(part: MultipartFile, extension: DataFileExtension, state: GuardState): AsyncGenerator<Buffer> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  // The bytes held back until the content judgment; null once it passed.
  let head: Buffer[] | null = [];
  let headBytes = 0;
  const refuse = (refusal: NonNullable<GuardState['refusal']>): Error => {
    state.refusal = refusal;
    return new Error(`data-file upload refused: ${refusal.reason}`);
  };
  const judged = (chunks: Buffer[]): Buffer => {
    const held = Buffer.concat(chunks);
    if (contentMismatch(extension, held.subarray(0, DATA_FILE_SNIFF_BYTES))) {
      throw refuse({ ok: false, reason: 'type_mismatch', extension });
    }
    return held;
  };

  for await (const chunk of partChunks(part, state)) {
    sizeBytes += chunk.byteLength;
    if (sizeBytes > DATA_FILE_MAX_BYTES) throw refuse({ ok: false, reason: 'too_large' });
    hash.update(chunk);
    if (head === null) {
      yield chunk;
      continue;
    }
    head.push(chunk);
    headBytes += chunk.byteLength;
    if (headBytes < DATA_FILE_SNIFF_BYTES) continue;
    const held = judged(head);
    head = null;
    yield held;
  }
  // The parser stops at its `fileSize` limit and marks the part truncated: the file was larger than the cap.
  if (part.file.truncated) throw refuse({ ok: false, reason: 'too_large' });
  if (head !== null) {
    const held = judged(head);
    if (held.byteLength > 0) yield held;
  }
  state.measured = { sizeBytes, sha256: hash.digest('hex') };
}

/** The part's chunks. `destroyOnReturn: false` leaves the part readable when the guard stops, so it can be drained. */
async function* partChunks(part: MultipartFile, state: GuardState): AsyncGenerator<Buffer> {
  try {
    for await (const chunk of part.file.iterator({ destroyOnReturn: false })) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    }
  } catch (err) {
    state.bodyError = err;
    throw err;
  }
}

function contentMismatch(extension: DataFileExtension, head: Buffer): boolean {
  if (extension === '.xlsx') return !head.subarray(0, ZIP_LOCAL_FILE_SIGNATURE.byteLength).equals(ZIP_LOCAL_FILE_SIGNATURE);
  // A text file holds no NUL byte; UTF-16 text has one in every ASCII character, so it is refused too.
  return head.includes(NUL);
}
