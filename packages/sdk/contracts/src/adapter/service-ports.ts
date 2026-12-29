import type { ActionResponse } from './action.js';
import { LOG_ARCHIVE_MAX_BYTES, type LogArchiveEntry } from './log-archive.js';
import type { Text } from '../i18n.js';
import type { JsonValue } from '../links/saved-view.js';

/**
 * Persistence, people and notices ports of `PlatformAdapter` (ADR-0098). Wire shapes only: the runtime schemas live in
 * `@ap/contract-schemas`, which `equivalence.test.ts` proves equal to these types.
 */

/** Preference key grammar (ADR-0098): `favorites`, `recents`, `lastScope`, `lang`, `motion`, `theme`, `chartKeys`, or `columns:<preferenceKey>`. Never carries an account id. */
export const PREFERENCE_KEY_PATTERN = /^(?:favorites|recents|lastScope|lang|motion|theme|chartKeys|columns:[A-Za-z0-9_.-]{1,100})$/;
/** At most this many keys per patch/import request and per account. */
export const PREFERENCE_KEYS_MAX = 200;
/** Serialized JSON bytes (UTF-8) of one value / of a whole request body. */
export const PREFERENCE_VALUE_MAX_BYTES = 65_536;
export const PREFERENCE_REQUEST_MAX_BYTES = 262_144;
/** At most this many ids per `lookupPeople` call. */
export const PEOPLE_LOOKUP_MAX = 200;

/** The session user's preferences. `importedAt` is the commit time (instant) of the one-time import, null before. */
export type PreferencesSnapshot = { values: Record<string, JsonValue>; importedAt: string | null };
/** `set` and `remove` must not share a key. */
export type PreferencesPatch = { set?: Record<string, JsonValue>; remove?: readonly string[] };
/** Browser-held values offered once for the session user; the server keeps its own value for any key it already holds. */
export type PreferencesImport = { values: Record<string, JsonValue> };

/** A platform notice. Home fields (`id`, `title`, `scopeId`, `until`) plus `content` and the optimistic `version`. */
export type Notice = { id: string; title: Text; content: Text; scopeId: string | null; until: string; version: string };
export type NoticeListPage = { items: readonly Notice[] };
export type NoticeDraft = { title: Text; content: Text; scopeId: string | null; until: string };
/** Create: no id. The server mints id, author and times. */
export type CreateNoticeInput = NoticeDraft & { idempotencyKey: string };
/** Update: id plus the version the edit started from. */
export type UpdateNoticeInput = NoticeDraft & { id: string; expectedVersion: string; idempotencyKey: string };
export type SaveNoticeInput = CreateNoticeInput | UpdateNoticeInput;
export type DeleteNoticeInput = { id: string; expectedVersion: string; idempotencyKey: string };
/** Restore: the id and the version the delete answered (the revision rose on the delete). */
export type RestoreNoticeInput = DeleteNoticeInput;

/** Per-profile limits for pre-checks. The server makes the final decision. */
export const UPLOAD_FILE_MAX_BYTES_BY_PROFILE = { default: 33_554_432, 'data-file': 67_108_864, 'log-archive': LOG_ARCHIVE_MAX_BYTES } as const;
/** Default upload limit (32 MiB). */
export const UPLOAD_FILE_MAX_BYTES = UPLOAD_FILE_MAX_BYTES_BY_PROFILE.default;
export type UploadFileProfile = keyof typeof UPLOAD_FILE_MAX_BYTES_BY_PROFILE;
/** Upload response message when authentication is required before retrying. */
export const UPLOAD_RELOGIN_REQUIRED = 'upload_relogin_required';

/** The data-file type rule lives in its own import-free module, which the core server runs through a contract-schemas leaf. */
export { DATA_FILE_EXTENSIONS, DATA_FILE_MIME_TYPES, DATA_FILE_SNIFF_BYTES, DATA_FILE_UPLOAD_TIMEOUT_MS, dataFileContentMismatch, dataFileExtension, detectTextPreviewDelimiter, TEXT_PREVIEW_DELIMITER_BY_EXTENSION } from './data-file-policy.js';

/** The default profile requires a declared MIME. Data-file may omit it: the server checks extension and content. */
export type UploadFileInput = {
  file: Blob;
  name: string;
  idempotencyKey: string;
  profile?: UploadFileProfile;
  /** Optional transport byte counts when the total is known. Sending all bytes does not confirm storage. */
  onProgress?(sentBytes: number, totalBytes: number): void;
};
/** What the store answers: an opaque id to hand to whoever consumes the file, and the size and MIME the server recorded. */
export type UploadedFile = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  /** Lowercase hex SHA-256 of the stored bytes, present for data-file and log-archive uploads. */
  sha256?: string;
  /** Entries in inspection order, present for log-archive uploads. */
  archiveEntries?: LogArchiveEntry[];
};

/** The upload result may carry the adapter's capacity decision alongside the ordinary write envelope. */
export type UploadFileResponse = ActionResponse<UploadedFile> & {
  capacity?: {
    reason: 'busy' | 'rate_limit';
    /** Server delay in whole seconds, when supplied. */
    retryAfterSeconds?: number;
  };
};
