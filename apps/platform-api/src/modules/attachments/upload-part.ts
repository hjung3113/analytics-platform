// The multipart intake shared by every route that stores an upload (`POST /attachments`, `POST /platform/files`):
// parse the one `file` part, check the declared MIME against the closed allowlist, sanitize the filename and buffer
// the bytes under a per-request size cap. It judges and returns a result; each route maps the result to its own
// error body, so the two routes cannot drift apart on what a valid upload is. The `data-file` profile reads the same
// part shape (`readFilePart`) but streams the part instead of buffering it (`data-file-intake.ts`).

import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';

import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';

import type { FastifyRequest } from 'fastify';

import { FilenameSanitizeError, sanitizeFilename } from './filename-sanitize.js';
import { MIME_ALLOWLIST } from './mime-allowlist.js';

/**
 * Limit for the default platform upload and for links to VOCs, comments and validation rounds. The contract owns the
 * value (`UPLOAD_FILE_MAX_BYTES_BY_PROFILE`); the server imports it and keeps no copy.
 */
export const PLATFORM_FILE_MAX_BYTES = UPLOAD_FILE_MAX_BYTES_BY_PROFILE.default;

/** The upload profile whose intake stored an attachment (`voc_attachments.intake_profile`); the contract owns the set. */
export type UploadIntakeProfile = keyof typeof UPLOAD_FILE_MAX_BYTES_BY_PROFILE;

/** Limit of the streamed `data-file` upload (64 MiB), from the same contract table. */
export const DATA_FILE_MAX_BYTES = UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'];

/**
 * Ceiling registered on the multipart plugin: the largest profile cap. It is never a route's cap: every read passes its
 * own `maxBytes`, and a missing or larger one throws (`assertRouteCap`) instead of falling back to the ceiling.
 */
export const MULTIPART_CEILING_BYTES = Math.max(...Object.values(UPLOAD_FILE_MAX_BYTES_BY_PROFILE));

/**
 * Parser limits applied to every upload request, beside the per-route `fileSize`. The multipart plugin keeps every
 * field value it parses, so unbounded fields would put memory use outside the per-slot budget even without a file.
 * Exactly one file, and only a handful of tiny text fields (the intake ignores them).
 */
export const UPLOAD_PARSER_LIMITS = { files: 1, fields: 8, fieldSize: 4096, parts: 10 } as const;

/** The multipart field name of the one upload. */
export const UPLOAD_FIELD_NAME = 'file';

export interface MultipartFile {
  fieldname?: string;
  filename?: string;
  mimetype: string;
  file: Readable & { truncated?: boolean };
}

/** A judged refusal of the intake; each route maps it to its own body. */
export type UploadPartFailure =
  | { ok: false; reason: 'not_multipart' }
  /** The client had already gone when intake would have started; no reply can reach it. */
  | { ok: false; reason: 'aborted' }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'too_large' }
  /** A second file part (the parser's `files: 1` limit). */
  | { ok: false; reason: 'extra_part' }
  | { ok: false; reason: 'malformed'; err: unknown }
  | { ok: false; reason: 'unsupported_type'; mimeType: string }
  | { ok: false; reason: 'invalid_filename'; sanitizeReason: FilenameSanitizeError['reason'] };

export type UploadPartResult = { ok: true; bytes: Buffer; mimeType: string; filename: string } | UploadPartFailure;

function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

export async function drainPart(part: MultipartFile): Promise<void> {
  try {
    for await (const chunk of part.file) {
      void chunk;
    }
  } catch {
    // Draining is best-effort; early validation responses must still settle.
  }
}

async function consumeToBuffer(part: MultipartFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of part.file) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (part.file.truncated) {
    throw Object.assign(new Error('file too large'), { code: 'FST_REQ_FILE_TOO_LARGE' });
  }
  return Buffer.concat(chunks);
}

/** Whether the request carries the multipart decoration and a multipart body. */
export function isMultipartRequest(req: FastifyRequest): boolean {
  const r = req as unknown as { isMultipart?: () => boolean; file?: unknown };
  return typeof r.isMultipart === 'function' && typeof r.file === 'function' && r.isMultipart();
}

/** Whether the client connection is already gone before the body was fully received. */
export function requestAborted(req: FastifyRequest): boolean {
  const raw = req.raw as typeof req.raw & { aborted?: boolean };
  if (raw.aborted === true) return true;
  return raw.complete !== true && (raw.destroyed || raw.socket?.destroyed === true);
}

/** ATT-03: a read without its own cap, or with one above the plugin ceiling, is a programming error, never the ceiling. */
function assertRouteCap(maxBytes: unknown): void {
  if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MULTIPART_CEILING_BYTES) {
    throw new Error('upload read needs its own size cap, at most MULTIPART_CEILING_BYTES');
  }
}

/** The parser's error for a body that ended before its closing boundary (`--boundary--`); busboy's Dicer raises it. */
const UNEXPECTED_END_OF_MULTIPART = 'Unexpected end of multipart data';

/**
 * #3851: the multipart plugin swallows the parser's "unexpected end" error and ends `req.parts()` as if the body were
 * complete, so a body cut off after a first part that had already been judged would pass. The plugin creates its parser
 * and pipes the request into it on the iterator's first step; wrapping `pipe` on this one request until then hears the
 * parser's own verdict without reading a byte ahead of it. `upload-part-closing-boundary.test.ts` fails if a plugin
 * upgrade stops piping the request this way. Remove this once `@fastify/multipart` rejects `req.parts()` on that error
 * (`index.js` `parts()` resolves null today): the error then reaches `classify` as `malformed` by itself.
 */
function watchUnexpectedEnd(raw: IncomingMessage): { error: () => Error | undefined; release: () => void } {
  let error: Error | undefined;
  const inheritedPipe = !Object.hasOwn(raw, 'pipe');
  const pipe = raw.pipe;
  const release = () => {
    if (inheritedPipe) Reflect.deleteProperty(raw, 'pipe');
    else raw.pipe = pipe;
  };
  raw.pipe = function pipeIntoParser(this: IncomingMessage, parser, options) {
    release();
    parser.on('error', (err: unknown) => {
      if (err instanceof Error && err.message === UNEXPECTED_END_OF_MULTIPART) error = err;
    });
    return pipe.call(this, parser, options);
  } as IncomingMessage['pipe'];
  return { error: () => error, release };
}

/**
 * Reads the one `file` part under `maxBytes` (enforced while streaming, so a larger file is never fully buffered).
 * Order, cheapest rejection first: multipart shape, part present, MIME allowlist, filename, size.
 */
export function readUploadPart(
  req: FastifyRequest,
  opts: { maxBytes: number; tolerateTrailingErrors?: boolean },
): Promise<UploadPartResult> {
  return readFilePart(req, opts, (part) => judgePart(part, opts.maxBytes));
}

/**
 * The part loop every intake shares: multipart shape, the client still there, the field name, one file part only and
 * the parser's limits. `judge` reads the first `file` part; a refusal it returns ends the request.
 */
export async function readFilePart<R extends { ok: boolean }>(
  req: FastifyRequest,
  opts: { maxBytes: number; tolerateTrailingErrors?: boolean },
  judge: (part: MultipartFile) => Promise<R>,
): Promise<R | UploadPartFailure> {
  assertRouteCap(opts.maxBytes);
  if (!isMultipartRequest(req)) return { ok: false, reason: 'not_multipart' };
  // The parser listens for the request's close/error from the moment it starts; a disconnect that already happened
  // would leave it waiting for an event that never comes, holding the caller's admission slot.
  if (requestAborted(req)) return { ok: false, reason: 'aborted' };
  const parts = (req as unknown as {
    parts: (o: {
      limits: { fileSize: number } & typeof UPLOAD_PARSER_LIMITS;
    }) => AsyncIterable<MultipartFile & { type: string }>;
  }).parts.call(req, { limits: { fileSize: opts.maxBytes, ...UPLOAD_PARSER_LIMITS } });

  const classify = (err: unknown): UploadPartFailure => {
    const code = codeOf(err);
    if (code === 'FST_REQ_FILE_TOO_LARGE') return { ok: false, reason: 'too_large' };
    if (code === 'FST_FILES_LIMIT') return { ok: false, reason: 'extra_part' };
    return { ok: false, reason: 'malformed', err };
  };

  // The first file part is the upload (fields before it are skipped, like `req.file()`); a second file part is
  // refused, so the outcome does not depend on how far the parser has read when the first part ends.
  let first: R | undefined;
  // Installed right before the loop: the iterator creates the parser (and pipes into it) only on its first step.
  const parser = watchUnexpectedEnd(req.raw);
  try {
    for await (const part of parts) {
      if (part.type !== 'file') continue;
      if (part.fieldname !== UPLOAD_FIELD_NAME) {
        await drainPart(part);
        return { ok: false, reason: 'missing' };
      }
      if (first) {
        await drainPart(part);
        return { ok: false, reason: 'extra_part' };
      }
      first = await judge(part);
      // A rejected first part ends the request: the remaining parts are not worth reading.
      if (!first.ok) return first;
    }
  } catch (err) {
    // Legacy `POST /attachments` only: a valid first file is the upload and an error raised by an unrelated trailing
    // part (a malformed text field) does not turn it into a refusal, as before the loop existed (its parser never
    // read past the first file). The new route is strict: the parser stops at the error, so a later second file
    // could not be seen, and accepting would make the one-file rule depend on part order.
    if (opts.tolerateTrailingErrors === true && first?.ok && codeOf(err) !== 'FST_FILES_LIMIT') return first;
    return classify(err);
  } finally {
    parser.release();
  }
  const unexpectedEnd = parser.error();
  if (unexpectedEnd) {
    // A body without its closing boundary is malformed, however far the first part got. Legacy `POST /attachments`
    // keeps a valid first file: the missing boundary comes after it, a trailing error like the ones above.
    if (opts.tolerateTrailingErrors === true && first?.ok) return first;
    return { ok: false, reason: 'malformed', err: unexpectedEnd };
  }
  return first ?? { ok: false, reason: 'missing' };
}

async function judgePart(part: MultipartFile, maxBytes: number): Promise<UploadPartResult> {
  const mimeType = part.mimetype;
  if (!MIME_ALLOWLIST.has(mimeType)) {
    // Drain the upload stream so the connection is not held open.
    await drainPart(part);
    return { ok: false, reason: 'unsupported_type', mimeType };
  }

  let filename: string;
  try {
    filename = sanitizeFilename(part.filename ?? '');
  } catch (err) {
    await drainPart(part);
    if (err instanceof FilenameSanitizeError) {
      return { ok: false, reason: 'invalid_filename', sanitizeReason: err.reason };
    }
    throw err;
  }

  const bytes = await consumeToBuffer(part);
  // Defensive re-check: the streaming limit is the primary gate.
  if (bytes.byteLength > maxBytes) return { ok: false, reason: 'too_large' };
  return { ok: true, bytes, mimeType, filename };
}
