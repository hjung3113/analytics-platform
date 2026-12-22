// `POST /api/v1/platform/files` — the generic upload of the platform port (#1741, ADR-0140).
// A sibling plugin of the platform port, registered AFTER the attachments service exists (the port plugin is built
// before it). One `file` part plus an `Idempotency-Key` header go through the attachments module's own intake and
// upload command, so storage, the idempotency frame, the `attachment_uploaded` audit (which never carries the filename),
// the unlinked-row purge and the uploader-only download of an unlinked row apply unchanged.
//
// The server is the authority on size, MIME, name and permission. Every judged failure is HTTP 200 with an
// `ActionResponse` body (like the notice writes); only a missing/stale session (401/403) and a CSRF failure (403)
// are HTTP errors. Permission to *use* the stored file is judged by whoever consumes it, not here.
//
// `POST /api/v1/platform/files/data-file` (#3807, ADR-0140 amendment) is the `data-file` profile: the same gates,
// admission, outcomes and audit, but a 64 MiB part streamed through the attachments module's `intakeDataFile`, typed by
// extension plus content, answered with the bytes' SHA-256.

import { createHash } from 'node:crypto';

import type { LogArchiveEntry } from '@ap/contract-schemas/log-archive-inspector';
import { DATA_FILE_UPLOAD_TIMEOUT_MS } from '@ap/contract-schemas/data-file-policy';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';

import { HttpError } from '../../lib/errors.js';
import { IDEMPOTENCY_KEY_REGEX } from '../../lib/http-headers.js';
import { markAuthGuard } from '../../middleware/route-auth.js';
import {
  PLATFORM_FILE_MAX_BYTES,
  type AttachmentsService,
  type DataFileIntakeResult,
  type LogArchiveIntakeResult,
  type UploadAdmission,
  type UploadPartResult,
  readUploadPart,
} from '../attachments/index.js';
import { hashRequestBody } from '../core/idempotency/canonicalize.js';
import type { SessionService } from '../auth/session-service.js';
import type { CheckService } from '../permissions/check-service.js';
import { requireCsrf } from './csrf.js';
import { holdsPlatformPermission } from './permissions.js';
import {
  type LoadedSession,
  createAuthenticator,
  installPlatformTransport,
  platformActorOf,
} from './transport.js';

/** Largest upload of this route (32 MiB). The route imports the contract's cap (`UPLOAD_FILE_MAX_BYTES_BY_PROFILE.default`) and keeps no copy. */
export { PLATFORM_FILE_MAX_BYTES };
export const PLATFORM_FILES_PATH = '/files';
export const PLATFORM_DATA_FILE_PATH = '/files/data-file';
const PLATFORM_LOG_ARCHIVE_PATH = '/files/log-archive';
const BUSY_RETRY_AFTER_SECONDS = 5;
/**
 * Time the data-file route leaves between its body budget and the client's `DATA_FILE_UPLOAD_TIMEOUT_MS`: room for the
 * server's judged answer (or its 408) to cross the edge and reach the client before the client gives up on its own.
 */
const DATA_FILE_ANSWER_MARGIN_MS = 15_000;
/**
 * #3807 (rq12 Q49): the data-file route's request-body budget (225 s), declared as `config.requestBodyTimeoutMs`. Every
 * other route keeps the server's `HTTP_REQUEST_TIMEOUT_MS` (lib/request-body-timeout.ts); the server's `requestTimeout`
 * is at least this.
 */
export const DATA_FILE_BODY_TIMEOUT_MS = DATA_FILE_UPLOAD_TIMEOUT_MS - DATA_FILE_ANSWER_MARGIN_MS;

/** `ActionResponse<T>` of the port (contracts adapter/action.ts). Never an `ApiResponse`. */
interface FieldError {
  path: string[];
  code: string;
}
interface ActionAnswer<T> {
  outcome: 'ok' | 'invalid' | 'conflict' | 'forbidden' | 'not_found' | 'error';
  data: T | null;
  version: string | null;
  fieldErrors: FieldError[];
  replayed: boolean;
  correlationId: string;
  message?: string;
}

export interface UploadedFileWire {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  /** The lowercase hex SHA-256 of the stored bytes for hashed profiles. */
  sha256?: string;
  archiveEntries?: LogArchiveEntry[];
}

/** A judged refusal of either intake. */
type IntakeFailure = Extract<UploadPartResult | DataFileIntakeResult | LogArchiveIntakeResult, { ok: false }>;
/** What one profile's intake answers the shared handler. */
type IntakeOutcome = { ok: true; data: UploadedFileWire; replayed: boolean } | IntakeFailure;

export interface PlatformFilesRoutesOptions {
  sessionService: SessionService;
  checkService: CheckService;
  attachmentsService: AttachmentsService;
  /** The one admission shared with `POST /attachments`: both routes buffer into the same memory budget. */
  uploadAdmission: UploadAdmission;
  workspaceId: string;
  /** Judges `POST /files/log-archive`; without it that route is not mounted. */
  canUploadLogArchive?: (actor: ReturnType<typeof platformActorOf>) => Promise<boolean>;
  rateLimitConfig?: { attachmentMutation: Record<string, unknown>; receivedLogUpload: Record<string, unknown> };
}

export const platformFilesRoutes: FastifyPluginAsync<PlatformFilesRoutesOptions> = async (
  app,
  opts,
) => {
  installPlatformTransport(app, { notFound: false });
  const authenticate = createAuthenticator({
    sessionService: opts.sessionService,
    workspaceId: opts.workspaceId,
  });
  const csrf = requireCsrf(opts.sessionService);
  // The session and the validated key are decided in the pre-parse hook and handed to the handler.
  const authenticated = new WeakMap<FastifyRequest, LoadedSession>();
  const keys = new WeakMap<FastifyRequest, string>();

  const answer = (
    correlationId: string,
    outcome: ActionAnswer<UploadedFileWire>['outcome'],
    over: Partial<ActionAnswer<UploadedFileWire>> = {},
  ): ActionAnswer<UploadedFileWire> => ({
    outcome,
    data: null,
    version: null,
    fieldErrors: [],
    replayed: false,
    correlationId,
    ...over,
  });
  const invalid = (correlationId: string, message: string, fieldErrors: FieldError[]) =>
    answer(correlationId, 'invalid', { message, fieldErrors });

  const isMultipartHeader = (req: FastifyRequest): boolean =>
    String(req.headers['content-type'] ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase() === 'multipart/form-data';

  // Every gate runs BEFORE Fastify parses the body (`preParsing`): a JSON or text body never reaches a body parser
  // (the plugin's JSON parser buffers the whole string) before the session, CSRF, permission, key and media-type
  // checks. Order: session (401/403), CSRF of that session (403), permission, key, media type.
  const csrfGate = csrf as unknown as (
    req: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<FastifyReply | undefined>;
  const gates = async (req: FastifyRequest, reply: FastifyReply, path: string): Promise<FastifyReply | undefined> => {
    const loaded = await authenticate(req, reply, true);
    if (!loaded) return reply;
    authenticated.set(req, loaded);
    const refused = await csrfGate(req, reply);
    if (refused) return refused;

    const actor = platformActorOf(loaded);
    const cid = req.id;
    const send = (body: ActionAnswer<UploadedFileWire>) => reply.send(body);
    if (!(await holdsPlatformPermission(opts.checkService, actor, 'platform:view'))) {
      return send(answer(cid, 'forbidden', { message: 'No permission platform:view' }));
    }

    if (path === PLATFORM_LOG_ARCHIVE_PATH && !(await opts.canUploadLogArchive?.(actor))) {
      return send(answer(cid, 'forbidden', { message: 'No permission lifecycle:round-manage' }));
    }
    const rawKey = req.headers['idempotency-key'];
    const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
    if (typeof key !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(key)) {
      return send(
        invalid(cid, 'Idempotency-Key must be a UUIDv4', [
          { path: ['headers', 'idempotency-key'], code: key === undefined ? 'required' : 'invalid' },
        ]),
      );
    }
    // One canonical spelling for the lock, the lookup and the record (the column is a `uuid`).
    keys.set(req, key.toLowerCase());
    if (!isMultipartHeader(req)) {
      return send(
        invalid(cid, 'Request must be multipart/form-data', [
          { path: ['headers', 'content-type'], code: 'invalid_content_type' },
        ]),
      );
    }
    return undefined;
  };

  const refusal = (req: FastifyRequest, cid: string, read: IntakeFailure): ActionAnswer<UploadedFileWire> => {
    switch (read.reason) {
      case 'too_large':
        return invalid(cid, 'File exceeds the size limit', [{ path: ['file'], code: 'too_large' }]);
      case 'extra_part':
        return invalid(cid, 'Exactly one file part is allowed', [{ path: ['file'], code: 'too_many_parts' }]);
      case 'missing':
        return invalid(cid, 'File part missing', [{ path: ['file'], code: 'required' }]);
      case 'unsupported_type':
        return invalid(cid, 'File type is not allowed', [{ path: ['file'], code: 'unsupported_type' }]);
      case 'type_mismatch':
        return invalid(
          cid,
          'extension' in read
            ? 'File content does not match its type: a text file must not contain NUL bytes (UTF-16 text is not accepted) and an .xlsx file must be a zip workbook'
            : 'File content does not match its archive extension',
          [{ path: ['file'], code: 'type_mismatch' }],
        );
      case 'invalid_archive':
      case 'entry_name_invalid':
      case 'too_many_entries':
      case 'entry_too_large':
      case 'archive_too_large':
      case 'inflate_ratio':
      case 'nested_archive':
      case 'encrypted_entry':
      case 'symlink_entry':
      case 'unsupported_text':
        return invalid(cid, 'Log archive was refused', [{ path: ['file'], code: read.reason }]);
      case 'invalid_filename':
        return invalid(cid, 'File name is not usable', [{ path: ['file', 'name'], code: 'invalid_filename' }]);
      case 'malformed':
        req.log.info({ code: (read.err as { code?: unknown } | null)?.code }, 'malformed multipart request');
        return invalid(cid, 'Malformed request', [{ path: ['file'], code: 'malformed' }]);
      case 'aborted':
        // The client is gone: nothing can read this answer; returning settles the handler and frees the slot.
        return answer(cid, 'error', { message: 'Request was aborted' });
      case 'not_multipart':
        return invalid(cid, 'Request must be multipart/form-data', [
          { path: ['headers', 'content-type'], code: 'invalid_content_type' },
        ]);
    }
  };

  /**
   * One upload route: the shared gates, admission and outcome mapping around the profile's own intake. A profile may
   * declare its own request-body budget; without one the route keeps the server's default.
   */
  const uploadRoute = (
    path: string,
    { requestBodyTimeoutMs }: { requestBodyTimeoutMs?: number },
    intake: (req: FastifyRequest, actor: { actor_id: string; workspace_id: string }, key: string, reply: FastifyReply) => Promise<IntakeOutcome>,
  ) =>
    app.post(
      path,
      {
        // #1972: the pre-parse gate authenticates first, so it is the route's marked guard.
        preParsing: markAuthGuard(async (req: FastifyRequest, reply: FastifyReply) => {
          const refused = await gates(req, reply, path);
          return refused ? (reply as never) : undefined;
        }),
        config: {
          ...(requestBodyTimeoutMs === undefined ? {} : { requestBodyTimeoutMs }),
          ...(opts.rateLimitConfig ? {
            rateLimit: (path === PLATFORM_LOG_ARCHIVE_PATH
              ? opts.rateLimitConfig.receivedLogUpload
              : opts.rateLimitConfig.attachmentMutation) as never,
          } : {}),
        },
      },
      async (req, reply) => {
        const loaded = authenticated.get(req);
        const key = keys.get(req);
        if (!loaded || !key) return reply.code(401).send({ code: 'auth.session_invalid' });
        const actor = platformActorOf(loaded);
        const cid = req.id;

        // Admission before any byte is read; no free slot is refused at once (never queued).
        const release = opts.uploadAdmission.tryAcquire();
        if (!release) {
          reply.header('Retry-After', String(BUSY_RETRY_AFTER_SECONDS));
          return answer(cid, 'error', { message: 'Too many uploads in progress; retry shortly' });
        }
        try {
          const outcome = await intake(req, { actor_id: actor.actor_id, workspace_id: actor.workspace_id }, key, reply);
          if (!outcome.ok) return refusal(req, cid, outcome);
          return answer(cid, 'ok', { data: outcome.data, replayed: outcome.replayed });
        } catch (err) {
          if (err instanceof HttpError && err.code === 'conflict.idempotency_key_reuse') {
            return answer(cid, 'conflict', {
              message: 'Idempotency-Key was used with a different file',
            });
          }
          if (err instanceof HttpError && err.code === 'storage.unavailable') {
            return answer(cid, 'error', { message: 'File storage is unavailable; retry shortly' });
          }
          throw err;
        } finally {
          release();
        }
      },
    );

  uploadRoute(PLATFORM_FILES_PATH, {}, async (req, actor, key) => {
    const read = await readUploadPart(req, { maxBytes: PLATFORM_FILE_MAX_BYTES });
    if (!read.ok) return read;
    const requestHash = hashRequestBody({
      route: 'platform.file.upload',
      filename: read.filename,
      mime_type: read.mimeType,
      size_bytes: read.bytes.byteLength,
      // Different bytes under the same name, type and length are a different file (conflict, not a replay).
      sha256: createHash('sha256').update(read.bytes).digest('hex'),
    });
    const result = await opts.attachmentsService.uploadAttachmentCommand({
      actor,
      bytes: read.bytes,
      mimeType: read.mimeType,
      filename: read.filename,
      idempotencyKey: key,
      requestHash,
    });
    const { id, name, size_bytes: size, mime_type: mimeType } = result.body;
    return { ok: true, data: { id, name, size, mimeType }, replayed: result.replayed };
  });

  uploadRoute(PLATFORM_DATA_FILE_PATH, { requestBodyTimeoutMs: DATA_FILE_BODY_TIMEOUT_MS }, async (req, actor, key) => {
    const read = await opts.attachmentsService.intakeDataFile(req, {
      actor,
      idempotencyKey: key,
      // The default route's fingerprint plus the profile, so one key never replays the other route's file.
      fingerprint: (file) =>
        hashRequestBody({
          route: 'platform.file.upload',
          profile: 'data-file',
          filename: file.filename,
          mime_type: file.mimeType,
          size_bytes: file.sizeBytes,
          sha256: file.sha256,
        }),
    });
    if (!read.ok) return read;
    const { id, name, size_bytes: size, mime_type: mimeType } = read.body;
    // A replay matched this fingerprint, hash included, so the measured hash is the stored row's.
    return { ok: true, data: { id, name, size, mimeType, sha256: read.file.sha256 }, replayed: read.replayed };
  });

  if (opts.canUploadLogArchive) uploadRoute(PLATFORM_LOG_ARCHIVE_PATH, { requestBodyTimeoutMs: DATA_FILE_BODY_TIMEOUT_MS }, async (req, actor, key, reply) => {
    // The response socket can also close after the entire multipart body has arrived, while inspection or staging runs.
    const abort = new AbortController();
    const onClose = () => abort.abort();
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed) onClose();
    try {
      const read = await opts.attachmentsService.intakeLogArchive(req, {
        actor,
        idempotencyKey: key,
        signal: abort.signal,
        fingerprint: (file) => hashRequestBody({ route: 'platform.file.upload', profile: 'log-archive', ...file }),
      });
      if (!read.ok) return read;
      const { id, name, size_bytes: size, mime_type: mimeType } = read.body;
      return { ok: true, data: { id, name, size, mimeType, sha256: read.file.sha256, archiveEntries: read.entries }, replayed: read.replayed };
    } finally {
      reply.raw.off('close', onClose);
    }
  });
};
