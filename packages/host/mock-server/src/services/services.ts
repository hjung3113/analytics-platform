import { readRoundLogWindow, type RoundLogPreviewRefusal, type RoundLogEntryPreview } from '@ap/contracts';
/**
 * Preferences, people lookup and notices (ADR-0098). Module-level stores like annotations and usage: they survive `setRole`,
 * keyed by the session user, so one role never reads or writes another role's data. The role is pinned when the request is sent,
 * so a switch while a call is in flight cannot make it write into the later user's data. No input carries an identity: an unknown
 * key (a forged `userId`, `author`, `at`) rejects the call.
 */
import { DATA_FILE_MIME_TYPES, DATA_FILE_SNIFF_BYTES, dataFileContentMismatch, dataFileExtension, sha256Hex, PEOPLE_LOOKUP_MAX, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, PREFERENCE_KEYS_MAX, PREFERENCE_KEY_PATTERN, PREFERENCE_REQUEST_MAX_BYTES, PREFERENCE_VALUE_MAX_BYTES, PortError } from '@ap/contracts';
import { LOG_ARCHIVE_MIME_TYPES,
  logArchiveExtension, roundLogBudgetCutoff, roundLogRefusal, roundLogUpload, type LogArchiveEntry, type RoundLogInspectRow } from '@ap/contracts';
import { inspectLogArchive, openLogArchiveEntry } from './log-archive';
import type { ActionResponse, ApiResponse, DeleteNoticeInput, FieldError, GroupMember, JsonValue, Notice, NoticeListPage, PreferencesImport, PreferencesPatch, PreferencesSnapshot, RestoreNoticeInput, SaveNoticeInput, UploadFileInput, UploadFileProfile, UploadedFile } from '@ap/contracts';
import { checkScope, getRole, getScenario, nextCorrelation, defaultDelay, sleep } from '../server';
import { activeWorld, type RoleId } from '../world';
import { isBareUuid } from '../access/uuid';
import { findPeople, MOCK_PEOPLE, type DirectoryPerson } from './people';

export type ServiceOptions = { role?: RoleId; latency?: number };
const DEFAULT_LATENCY_MS = 80;

type Base = { correlationId: string; data: null; trust: null; assessments: [] };
type Pinned = { role: RoleId; userId: string; scenario: ReturnType<typeof getScenario> };

/** Identity and scenario are read at send time, before the wait. */
function pin(opts?: ServiceOptions): Pinned {
  const role = opts?.role ?? getRole();
  return { role, userId: activeWorld().users[role].role, scenario: getScenario() };
}
const serviceDelay = (pinned: Pinned, opts?: ServiceOptions) =>
  (opts?.latency ?? defaultDelay(DEFAULT_LATENCY_MS)) + (pinned.scenario === 'slow' ? 2200 : 0);
const wait = (pinned: Pinned, signal: AbortSignal | undefined, opts?: ServiceOptions) => sleep(serviceDelay(pinned, opts), signal);
const baseOf = (): Base => ({ correlationId: nextCorrelation(), data: null, trust: null, assessments: [] });

/** The scenario outcome an envelope read answers before looking at the request, or null for normal service. */
function scenarioFail(scenario: Pinned['scenario']): Pick<ApiResponse<never>, 'outcome' | 'message' | 'recovery'> | null {
  if (scenario === 'timeout') return { outcome: 'timeout', recovery: { retryable: true }, message: '조회가 30초 제한을 넘었습니다' };
  if (scenario === 'error') return { outcome: 'error', recovery: { retryable: true }, message: '상류 요청이 실패했습니다' };
  if (scenario === 'forbidden') return { outcome: 'forbidden', message: '권한이 회수되었습니다(시나리오)' };
  return null;
}

/** Deterministic serialization: object keys sorted at every depth, so equal input is equal text whatever its key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlain(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? '').length;
function isJson(value: unknown, depth = 0): value is JsonValue {
  if (depth > 32) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => isJson(item, depth + 1));
  return isPlain(value) && Object.values(value).every(item => isJson(item, depth + 1));
}

// ───────────────────────────── preferences ─────────────────────────────

type PrefStore = { values: Map<string, JsonValue>; importedAt: string | null };
const prefs = new Map<string, PrefStore>();
const storeOf = (userId: string): PrefStore => {
  let store = prefs.get(userId);
  if (!store) { store = { values: new Map(), importedAt: null }; prefs.set(userId, store); }
  return store;
};
const snapshotOf = (store: PrefStore): PreferencesSnapshot => ({ values: Object.fromEntries(store.values), importedAt: store.importedAt });
export function resetPreferences() { prefs.clear(); }

type Verdict = { message: string; outcome: 'error' | 'too_large' } | null;
/** The value map of a `set`/`values` field: keys in the grammar, values JSON and each within its size bound. */
function checkValues(values: unknown): Verdict {
  if (!isPlain(values)) return { outcome: 'error', message: 'values must be an object' };
  const keys = Object.keys(values);
  if (keys.length > PREFERENCE_KEYS_MAX) return { outcome: 'too_large', message: `at most ${PREFERENCE_KEYS_MAX} keys` };
  for (const key of keys) {
    if (!PREFERENCE_KEY_PATTERN.test(key)) return { outcome: 'error', message: `key ${key} is not a preference key` };
    if (!isJson(values[key])) return { outcome: 'error', message: `value of ${key} is not JSON` };
    if (bytes(values[key]) > PREFERENCE_VALUE_MAX_BYTES) return { outcome: 'too_large', message: `value of ${key} is over ${PREFERENCE_VALUE_MAX_BYTES} bytes` };
  }
  return null;
}
function checkPatch(patch: unknown): Verdict {
  if (!isPlain(patch) || !onlyKeys(patch, ['set', 'remove'])) return { outcome: 'error', message: 'patch has unknown keys' };
  if (patch['set'] !== undefined) { const bad = checkValues(patch['set']); if (bad) return bad; }
  const remove = patch['remove'];
  if (remove !== undefined) {
    if (!Array.isArray(remove) || remove.length > PREFERENCE_KEYS_MAX || remove.some(key => typeof key !== 'string' || !PREFERENCE_KEY_PATTERN.test(key))) return { outcome: 'error', message: 'remove must list preference keys' };
    if (new Set(remove).size !== remove.length) return { outcome: 'error', message: 'remove has duplicates' };
    if (isPlain(patch['set']) && remove.some(key => Object.hasOwn(patch['set'] as object, key))) return { outcome: 'error', message: 'set and remove share a key' };
  }
  return bytes(patch) > PREFERENCE_REQUEST_MAX_BYTES ? { outcome: 'too_large', message: 'request is too large' } : null;
}
/** The account total is bounded too (ADR-0098 §1): the state after the change, not the request alone, must fit, or nothing changes. */
const overCap = (count: number): Verdict => (count > PREFERENCE_KEYS_MAX ? { outcome: 'too_large', message: `an account holds at most ${PREFERENCE_KEYS_MAX} keys` } : null);
function projectPatch(patch: PreferencesPatch, store: PrefStore): Verdict {
  const next = new Set(store.values.keys());
  for (const key of patch.remove ?? []) next.delete(key);
  for (const key of Object.keys(patch.set ?? {})) next.add(key);
  return overCap(next.size);
}
function projectImport(input: PreferencesImport, store: PrefStore): Verdict {
  if (store.importedAt !== null) return null;
  return overCap(new Set([...store.values.keys(), ...Object.keys(input.values)]).size);
}
function checkImport(input: unknown): Verdict {
  if (!isPlain(input) || !onlyKeys(input, ['values'])) return { outcome: 'error', message: 'import has unknown keys' };
  return checkValues(input['values']) ?? (bytes(input) > PREFERENCE_REQUEST_MAX_BYTES ? { outcome: 'too_large', message: 'request is too large' } : null);
}

async function prefsCall(opts: ServiceOptions | undefined, signal: AbortSignal | undefined, judge: (store: PrefStore) => Verdict, run: (store: PrefStore) => void): Promise<ApiResponse<PreferencesSnapshot>> {
  const pinned = pin(opts);
  await wait(pinned, signal, opts);
  const base = baseOf();
  const failed = scenarioFail(pinned.scenario);
  if (failed) return { ...base, ...failed };
  const store = storeOf(pinned.userId);
  const verdict = judge(store);
  if (verdict) return { ...base, ...verdict };
  run(store);
  return { ...base, outcome: 'ok', data: snapshotOf(store) };
}

export const readPreferences = (signal?: AbortSignal, opts?: ServiceOptions) => prefsCall(opts, signal, () => null, () => undefined);

export const patchPreferences = (patch: PreferencesPatch, signal?: AbortSignal, opts?: ServiceOptions) =>
  prefsCall(opts, signal, store => checkPatch(patch) ?? projectPatch(patch, store), store => {
    for (const key of patch.remove ?? []) store.values.delete(key);
    for (const [key, value] of Object.entries(patch.set ?? {})) store.values.set(key, value);
  });

/** The only write that stamps `importedAt`; after it the call changes nothing, so a key deleted later stays deleted. */
export const importPreferences = (input: PreferencesImport, signal?: AbortSignal, opts?: ServiceOptions) =>
  prefsCall(opts, signal, store => checkImport(input) ?? projectImport(input, store), store => {
    if (store.importedAt !== null) return;
    for (const [key, value] of Object.entries(input.values)) if (!store.values.has(key)) store.values.set(key, value);
    store.importedAt = new Date().toISOString();
  });

// ───────────────────────────── people ─────────────────────────────

/**
 * Exact lookup by opaque id in the mock people list (the one `searchPeople` reads too); a missing id is absent, never an
 * error or a placeholder.
 */
export async function lookupPeople(ids: readonly string[], signal?: AbortSignal, opts?: ServiceOptions, directory: readonly DirectoryPerson[] = MOCK_PEOPLE): Promise<readonly GroupMember[]> {
  const pinned = pin(opts);
  await wait(pinned, signal, opts);
  if (!Array.isArray(ids) || ids.length > PEOPLE_LOOKUP_MAX || ids.some(id => typeof id !== 'string' || id.length === 0)) throw new PortError('invalid_input', `ids must be at most ${PEOPLE_LOOKUP_MAX} non-empty strings`, 'ids');
  if (new Set(ids).size !== ids.length) throw new PortError('invalid_input', 'ids must be distinct', 'ids');
  return findPeople(directory, ids);
}

// ───────────────────────────── notices ─────────────────────────────

type StoredNotice = Notice & { revision: number; authorId: string; createdAt: string; deletedAt?: string };
const SEED: readonly StoredNotice[] = [
  { id: 'N-mock-1', title: { ko: '정기 점검 안내', en: 'Scheduled maintenance' }, content: { ko: '이번 주말 점검이 있습니다.', en: 'Maintenance this weekend.' }, scopeId: null, until: '2026-10-01T00:00:00', version: 'v1', revision: 1, authorId: 'admin', createdAt: '2026-09-20T09:00:00Z' },
  { id: 'N-mock-2', title: { ko: 'MEM 마스터 정정', en: 'MEM master correction' }, content: { ko: '지난 7일 값이 달라질 수 있습니다.', en: 'The last 7 days may change.' }, scopeId: 'MEM', until: '2026-09-01T00:00:00', version: 'v1', revision: 1, authorId: 'admin', createdAt: '2026-08-20T09:00:00Z' },
];
let notices: StoredNotice[] = SEED.map(row => ({ ...row }));
let noticeSeq = 3;
/** Idempotency records per (user, key): the request fingerprint and the answer stored for a replay. */
const replays = new Map<string, { fingerprint: string; answer: ActionResponse<Notice> | ActionResponse<{ id: string }> }>();
export function resetNotices() { notices = SEED.map(row => ({ ...row })); noticeSeq = 3; replays.clear(); }
export const storedNotices = (): readonly StoredNotice[] => notices;

const toNotice = ({ revision: _r, authorId: _a, createdAt: _c, ...notice }: StoredNotice): Notice => notice;
const hasPermission = (role: RoleId, permission: string) => (activeWorld().users[role].permissions as readonly string[]).includes(permission);
const WRITE_PERMISSION = 'console:access';

export async function listNotices(signal?: AbortSignal, opts?: ServiceOptions): Promise<ApiResponse<NoticeListPage>> {
  const pinned = pin(opts);
  await wait(pinned, signal, opts);
  const base = baseOf();
  if (!hasPermission(pinned.role, 'notice:view')) return { ...base, outcome: 'forbidden', message: 'No permission notice:view' };
  const failed = scenarioFail(pinned.scenario);
  if (failed) return { ...base, ...failed };
  // A site-targeted notice is data of that site: a user without a grant there does not read it (targeting is not authorization).
  const items = pinned.scenario === 'empty' ? [] : notices.filter(row => !row.deletedAt && (row.scopeId === null || checkScope(pinned.role, row.scopeId).status === 'valid')).map(toNotice);
  return items.length === 0 ? { ...base, outcome: 'empty' } : { ...base, outcome: 'ok', data: { items } };
}

const DRAFT_KEYS = ['title', 'content', 'scopeId', 'until', 'idempotencyKey'] as const;
const text = (value: unknown, max: number): boolean => isPlain(value) && onlyKeys(value, ['ko', 'en']) && typeof value['ko'] === 'string' && typeof value['en'] === 'string' && value['ko'].length <= max && value['en'].length <= max;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
/** Match the server's Gregorian wall-clock validation, including years below 100. */
function isRealWallClock(value: unknown): boolean {
  if (typeof value !== 'string' || !WALL_CLOCK.test(value)) return false;
  const year = Number(value.slice(0, 4));
  if (year < 1) return false;
  const date = new Date(`${value}Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value;
}

function checkSave(input: unknown): FieldError[] {
  if (!isPlain(input)) return [{ path: [], code: 'invalid' }];
  const errors: FieldError[] = [];
  const update = Object.hasOwn(input, 'id') || Object.hasOwn(input, 'expectedVersion');
  const allowed: readonly string[] = update ? [...DRAFT_KEYS, 'id', 'expectedVersion'] : DRAFT_KEYS;
  for (const key of Object.keys(input)) if (!allowed.includes(key)) errors.push({ path: [key], code: 'unknown_key' });
  if (update) for (const key of ['id', 'expectedVersion']) if (typeof input[key] !== 'string' || input[key] === '') errors.push({ path: [key], code: 'required' });
  if (!text(input['title'], 200)) errors.push({ path: ['title'], code: 'invalid' });
  if (!text(input['content'], 10_000)) errors.push({ path: ['content'], code: 'invalid' });
  if (input['scopeId'] !== null && (typeof input['scopeId'] !== 'string' || input['scopeId'] === '')) errors.push({ path: ['scopeId'], code: 'invalid' });
  if (!isRealWallClock(input['until'])) errors.push({ path: ['until'], code: 'invalid' });
  if (input['idempotencyKey'] === undefined) errors.push({ path: ['idempotencyKey'], code: 'required' });
  else if (!isBareUuid(input['idempotencyKey'])) errors.push({ path: ['idempotencyKey'], code: 'invalid' });
  return errors;
}
function checkDelete(input: unknown): FieldError[] {
  if (!isPlain(input)) return [{ path: [], code: 'invalid' }];
  const errors: FieldError[] = Object.keys(input).filter(key => !['id', 'expectedVersion', 'idempotencyKey'].includes(key)).map(key => ({ path: [key], code: 'unknown_key' }));
  if (input['idempotencyKey'] === undefined) errors.push({ path: ['idempotencyKey'], code: 'required' });
  else if (!isBareUuid(input['idempotencyKey'])) errors.push({ path: ['idempotencyKey'], code: 'invalid' });
  for (const key of ['id', 'expectedVersion']) if (typeof input[key] !== 'string' || input[key] === '') errors.push({ path: [key], code: 'required' });
  return errors;
}

function answer<T>(outcome: ActionResponse<T>['outcome'], over: Partial<ActionResponse<T>> = {}): ActionResponse<T> {
  return { outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: nextCorrelation(), ...over };
}

/** Shared write judgment: permission → scenario → shape → replay → version → apply. Never throws for a judged request. */
async function noticeWrite<T extends Notice | { id: string }>(input: unknown, signal: AbortSignal | undefined, opts: ServiceOptions | undefined, operation: 'notice.save' | 'notice.delete' | 'notice.restore', check: (input: unknown) => FieldError[], apply: (pinned: Pinned, input: Record<string, unknown>) => ActionResponse<T>): Promise<ActionResponse<T>> {
  const pinned = pin(opts);
  await wait(pinned, signal, opts);
  if (!hasPermission(pinned.role, WRITE_PERMISSION)) return answer<T>('forbidden', { message: `No permission ${WRITE_PERMISSION}` });
  if (pinned.scenario === 'error') return answer<T>('error', { message: '상류 요청이 실패했습니다' });
  if (pinned.scenario === 'forbidden') return answer<T>('forbidden', { message: '권한이 회수되었습니다(시나리오)' });
  const fieldErrors = check(input);
  if (fieldErrors.length > 0) return answer<T>('invalid', { fieldErrors });
  const body = input as Record<string, unknown>;
  const { idempotencyKey: _key, ...rest } = body;
  const recordKey = `${pinned.userId}\0${String(body['idempotencyKey']).toLowerCase()}`;
  // Like the real server's request hash: the operation is part of the fingerprint, so delete and restore with one key
  // and an identical body are a reuse, never each other's replay.
  const fingerprint = canonical({ operation, input: rest });
  const seen = replays.get(recordKey);
  if (seen) {
    // Same key, other input is a client bug: the stored answer is for the first request only.
    if (seen.fingerprint !== fingerprint) return answer<T>('invalid', { fieldErrors: [{ path: ['idempotencyKey'], code: 'reused' }] });
    return { ...(seen.answer as ActionResponse<T>), replayed: true };
  }
  const result = apply(pinned, body);
  if (result.outcome === 'ok') replays.set(recordKey, { fingerprint, answer: result });
  return result;
}

export const saveNotice = (input: SaveNoticeInput, signal?: AbortSignal, opts?: ServiceOptions): Promise<ActionResponse<Notice>> =>
  noticeWrite<Notice>(input, signal, opts, 'notice.save', checkSave, (pinned, body) => {
    const draft = { title: body['title'] as Notice['title'], content: body['content'] as Notice['content'], scopeId: body['scopeId'] as string | null, until: body['until'] as string };
    if (typeof body['id'] !== 'string') {
      const stored: StoredNotice = { ...draft, id: `N-mock-${noticeSeq++}`, version: 'v1', revision: 1, authorId: pinned.userId, createdAt: new Date().toISOString() };
      notices = [...notices, stored];
      return answer('ok', { data: toNotice(stored), version: stored.version });
    }
    const index = notices.findIndex(row => row.id === body['id'] && !row.deletedAt);
    if (index < 0) return answer('not_found');
    const current = notices[index]!;
    if (current.version !== body['expectedVersion']) return answer('conflict', { version: current.version });
    const revision = current.revision + 1;
    const stored: StoredNotice = { ...current, ...draft, revision, version: `v${revision}` };
    notices = notices.map((row, i) => (i === index ? stored : row));
    return answer('ok', { data: toNotice(stored), version: stored.version });
  });

export const deleteNotice = (input: DeleteNoticeInput, signal?: AbortSignal, opts?: ServiceOptions): Promise<ActionResponse<{ id: string }>> =>
  noticeWrite<{ id: string }>(input, signal, opts, 'notice.delete', checkDelete, (_pinned, body) => {
    const current = notices.find(row => row.id === body['id'] && !row.deletedAt);
    if (!current) return answer('not_found');
    if (current.version !== body['expectedVersion']) return answer('conflict', { version: current.version });
    const revision = current.revision + 1;
    notices = notices.map(row => (row === current ? { ...row, deletedAt: new Date().toISOString(), revision, version: `v${revision}` } : row));
    return answer('ok', { data: { id: current.id }, version: `v${revision}` });
  });

/** Undoes the soft delete: the row loses `deletedAt`, its revision rises again, and it is listed again. */
/** Like the real server (#3764): the answer, and so its receipt, holds ids and revision only, never the notice body. */
export const restoreNotice = (input: RestoreNoticeInput, signal?: AbortSignal, opts?: ServiceOptions): Promise<ActionResponse<{ id: string }>> =>
  noticeWrite<{ id: string }>(input, signal, opts, 'notice.restore', checkDelete, (_pinned, body) => {
    const index = notices.findIndex(row => row.id === body['id']);
    if (index < 0 || !notices[index]!.deletedAt) return answer('not_found');
    const current = notices[index]!;
    if (current.version !== body['expectedVersion']) return answer('conflict', { version: current.version });
    const revision = current.revision + 1;
    const { deletedAt: _deleted, ...rest } = current;
    const stored: StoredNotice = { ...rest, revision, version: `v${revision}` };
    notices = notices.map((row, i) => (i === index ? stored : row));
    return answer('ok', { data: { id: current.id }, version: stored.version });
  });

// ───────────────────────────── file upload ─────────────────────────────

/**
 * Declared MIME types the mock store accepts. Mirrors the real server's closed set (`MIME_ALLOWLIST` of the attachments module); a
 * type outside it is `invalid`, like the server's `unsupported_type`. No other rule of the real store is imitated (no purge, no link).
 */
const UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'application/json',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let uploads: UploadedFile[] = [];
let uploadSeq = 1;
const uploadReplays = new Map<string, { fingerprint: string; answer: ActionResponse<UploadedFile> }>();
/** The bytes of each stored file and the user who uploaded it (ADR-0140 §6). */
const uploadContents = new Map<string, { owner: string; bytes: Uint8Array; profile: UploadFileProfile; createdAt: number }>();
const claimedUploads = new Set<string>();
export function resetUploads() { uploads = []; uploadSeq = 1; uploadReplays.clear(); uploadContents.clear(); claimedUploads.clear(); }
export const storedUploads = (): readonly UploadedFile[] => structuredClone(uploads);
/** A stored upload as a consuming action reads it by id. */
export type UploadContent = UploadedFile & { bytes: Uint8Array };
/** Only the uploader can link an unclaimed file through a legacy action; received logs have their own Round link. Claimed, foreign and unknown ids all read back as null. */
export function readUploadAs(role: RoleId, id: string, profile?: UploadFileProfile): UploadContent | null {
  if (claimedUploads.has(id)) return null;
  const content = uploadContents.get(id);
  const file = uploads.find(upload => upload.id === id);
  if (!content || !file || content.profile === 'log-archive' || content.owner !== activeWorld().users[role].role || (profile !== undefined && content.profile !== profile)) return null;
  return { ...file, bytes: content.bytes.slice() };
}

/** Inspect the immutable staged metadata from mock intake. Ownership and claims are shared with the other upload consumers. */
export function inspectStagedRoundLogs(role: RoleId, ids: string[]): { rows: RoundLogInspectRow[] } {
  const candidates = ids.map((id, index) => {
    const refuse = (code: string) => roundLogRefusal(id, index, code);
    const content = uploadContents.get(id);
    const file = uploads.find(upload => upload.id === id);
    const claimed = claimedUploads.has(id);
    const stagingMs = 24 * 60 * 60 * 1000;
    if (!content || !file || (!claimed && Date.now() - content.createdAt >= stagingMs)) return refuse('not_found');
    if (content.owner !== activeWorld().users[role].role) return refuse('forbidden');
    if (claimed) return refuse('not_unlinked');
    if (content.profile !== 'log-archive') return refuse('wrong_profile');
    if (!file.sha256 || !file.archiveEntries) return refuse('not_found');
    const entries = file.archiveEntries;
    return {
      ok: true as const, attachmentId: id, fileName: file.name, archiveSha256: file.sha256, entries,
      totals: { files: entries.length, bytes: file.size, inflatedBytes: entries.reduce((sum, entry) => sum + entry.inflatedBytes, 0) },
    };
  });
  const cutoff = roundLogBudgetCutoff(candidates.map(row => row.totals));
  return { rows: candidates.map((row, index): RoundLogInspectRow => {
    if (index >= cutoff) return roundLogRefusal(row.attachmentId, index, 'log_total_too_large');
    if (!row.ok) return row;
    return { ...roundLogUpload(row.attachmentId, row.fileName, row.archiveSha256, row.totals, row.entries), ok: true, error: null };
  }) };
}

/** The menu checks Round visibility and the pinned sample before asking for this claimed upload's window. */
export async function previewClaimedLogEntry(input: {
  attachmentId: string; entryName: string; sha256: string; line: number; limit: number; signal?: AbortSignal | undefined;
}): Promise<{ ok: true; data: RoundLogEntryPreview } | { ok: false; code: RoundLogPreviewRefusal }> {
  const { attachmentId, entryName, sha256, line, limit } = input;
  const content = uploadContents.get(attachmentId);
  const file = uploads.find(upload => upload.id === attachmentId);
  const entry = file?.archiveEntries?.find(item => item.name === entryName && item.sha256 === sha256);
  if (!content || !file || !claimedUploads.has(attachmentId) || content.profile !== 'log-archive' || !entry) {
    return { ok: false, code: 'preview.not_found' };
  }
  if (line > entry.lineCount) return { ok: false, code: 'preview.line_out_of_range' };
  const deadline = AbortSignal.timeout(10_000);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const source = openLogArchiveEntry(file.name, content.bytes, entryName, signal);
  if (!source) return { ok: false, code: 'preview.unsupported' };

  async function* decoded(chunks: NonNullable<typeof source>) {
    const decoder = new TextDecoder();
    for await (const chunk of chunks) {
      signal.throwIfAborted();
      yield decoder.decode(chunk, { stream: true });
    }
    yield decoder.decode();
  }
  try {
    const result = await readRoundLogWindow(decoded(source), { from: line, limit, lineCount: entry.lineCount });
    signal.throwIfAborted();
    if (!result.ok) return result;
    const { ok: _ok, ...window } = result;
    return { ok: true, data: { ...window, sha256, fileRef: `${attachmentId}#${entryName}`, lineCount: entry.lineCount } };
  } catch (error) {
    input.signal?.throwIfAborted();
    if (deadline.aborted) return { ok: false, code: 'preview.timeout' };
    throw error;
  }
}

/** Synchronous attach handlers call this after validating the entire batch. Archive does not release a claim. */
export function claimUploads(ids: readonly string[]) {
  for (const id of ids) claimedUploads.add(id);
}

/** The real server's name rule: no path separators or control characters, at most 255 UTF-8 bytes, never empty. */
function uploadName(raw: string): string | null {
  // The multipart parser keeps only what follows the last separator before the sanitizer runs.
  const base = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1);
  const cleaned = [...base].filter(ch => ch !== '/' && ch !== '\\' && ch.codePointAt(0)! > 0x1f && ch.codePointAt(0) !== 0x7f).join('').trim();
  if (cleaned === '') return null;
  const encoder = new TextEncoder();
  let name = cleaned;
  while (encoder.encode(name).length > 255) name = name.slice(0, -1);
  return name;
}

/** The bytes of a Blob where `Blob.arrayBuffer` is missing (an older DOM). */
const readBytes = (blob: Blob): Promise<ArrayBuffer> =>
  typeof blob.arrayBuffer === 'function'
    ? blob.arrayBuffer()
    : new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
      });

/** The default profile needs a content fingerprint even outside secure contexts, where `crypto.subtle` is unavailable. */
function bytesFingerprint(bytes: Uint8Array): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (const byte of bytes) {
    fnv = Math.imul(fnv ^ byte, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) + byte) >>> 0;
  }
  return `${fnv.toString(16)}-${djb.toString(16)}`;
}

async function uploadSha256(buffer: ArrayBuffer, bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Hex(bytes);
  const digest = new Uint8Array(await subtle.digest('SHA-256', buffer));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function uploadFile(input: UploadFileInput, signal?: AbortSignal, opts?: ServiceOptions): Promise<ActionResponse<UploadedFile>> {
  const pinned = pin(opts);
  const canUploadLogArchive = hasPermission(pinned.role, 'lifecycle:round-manage');
  const delay = serviceDelay(pinned, opts);
  const report = input?.onProgress;
  if (typeof report === 'function' && input.file instanceof Blob && input.file.size > 0 && delay > 0) {
    const bytes = input.file.size;
    const progressTimers = [0.25, 0.5, 0.75].map(fraction =>
      setTimeout(() => report(Math.floor(bytes * fraction), bytes), delay * fraction));
    try {
      await sleep(delay, signal);
      report(bytes, bytes);
    } finally {
      for (const timer of progressTimers) clearTimeout(timer);
    }
  } else {
    await sleep(delay, signal);
  }
  if (pinned.scenario === 'error') return answer<UploadedFile>('error', { message: '상류 요청이 실패했습니다' });
  if (pinned.scenario === 'forbidden') return answer<UploadedFile>('forbidden', { message: '권한이 회수되었습니다(시나리오)' });
  const body: unknown = input;
  if (!isPlain(body)) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: [], code: 'invalid' }] });
  const errors: FieldError[] = Object.keys(body).filter(key => !['file', 'name', 'idempotencyKey', 'profile', 'onProgress'].includes(key)).map(key => ({ path: [key], code: 'unknown_key' }));
  if (report !== undefined && typeof report !== 'function') errors.push({ path: ['onProgress'], code: 'invalid' });
  const profile = body['profile'] === undefined ? 'default' : body['profile'];
  const dataFile = profile === 'data-file';
  const logArchive = profile === 'log-archive';
  const knownProfile = profile === 'default' || dataFile || logArchive;
  if (!knownProfile) errors.push({ path: ['profile'], code: 'invalid' });
  const key = body['idempotencyKey'];
  if (typeof key !== 'string' || !UUID_V4.test(key)) errors.push({ path: ['idempotencyKey'], code: key === undefined ? 'required' : 'invalid' });
  const file = body['file'];
  if (!(file instanceof Blob)) errors.push({ path: ['file'], code: 'required' });
  if (typeof body['name'] !== 'string') errors.push({ path: ['name'], code: 'required' });
  if (errors.length > 0 || !knownProfile || !(file instanceof Blob) || typeof key !== 'string') return answer<UploadedFile>('invalid', { fieldErrors: errors });
  if (logArchive && !canUploadLogArchive) {
    return answer<UploadedFile>('forbidden', { message: 'No permission lifecycle:round-manage' });
  }
  // The server reads the base type of the declared Content-Type (`text/plain; charset=utf-8` is `text/plain`).
  const declaredMimeType = (file.type.split(';')[0] ?? '').trim().toLowerCase();
  if (!dataFile && !logArchive && !UPLOAD_MIME_TYPES.has(declaredMimeType)) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] });
  const name = uploadName(String(body['name']));
  if (name === null) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file', 'name'], code: 'invalid_filename' }] });
  // Data-file follows the real server's order: extension, then the content of the first bytes (judged while they stream, before the
  // size reaches the cap), then size. The type rule is the contract's (`dataFileContentMismatch`), the one the server runs.
  const extension = dataFile ? dataFileExtension(name) : undefined;
  if (dataFile && !extension) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] });
  if (extension && dataFileContentMismatch(extension, new Uint8Array(await readBytes(file.slice(0, DATA_FILE_SNIFF_BYTES))))) {
    return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: 'type_mismatch' }] });
  }
  const archiveExtension = logArchive ? logArchiveExtension(name) : undefined;
  if (logArchive && !archiveExtension) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] });
  if (file.size > UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile]) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: 'too_large' }] });
  let mimeType = declaredMimeType;
  if (extension) mimeType = DATA_FILE_MIME_TYPES[extension];
  if (archiveExtension) mimeType = LOG_ARCHIVE_MIME_TYPES[archiveExtension];

  // The key is one UUID whatever its letter case (the server stores a `uuid`); the bytes are part of the file's identity.
  const recordKey = `${pinned.userId}\0${key.toLowerCase()}`;
  const buffer = await readBytes(file);
  const bytes = new Uint8Array(buffer);
  let archiveEntries: LogArchiveEntry[] | undefined;
  if (logArchive) {
    const inspected = await inspectLogArchive(name, bytes, signal);
    if (!inspected.ok) return answer<UploadedFile>('invalid', { fieldErrors: [{ path: ['file'], code: inspected.reason }] });
    archiveEntries = inspected.entries;
  }
  const sha256 = dataFile || logArchive ? await uploadSha256(buffer, bytes) : undefined;
  if (dataFile || logArchive) signal?.throwIfAborted();
  const fingerprint = canonical({ profile, name, mimeType, size: file.size, bytes: sha256 ?? bytesFingerprint(bytes) });
  const seen = uploadReplays.get(recordKey);
  if (seen) {
    // Same key, another file: the stored answer belongs to the first request only.
    if (seen.fingerprint !== fingerprint) return answer<UploadedFile>('conflict', { message: 'Idempotency-Key was used with a different file' });
    return { ...structuredClone(seen.answer), replayed: true };
  }
  const stored: UploadedFile = { id: `f11e0000-0000-4000-8000-${(uploadSeq++).toString(16).padStart(12, '0')}`, name, size: file.size, mimeType, ...(sha256 === undefined ? {} : { sha256 }), ...(archiveEntries && { archiveEntries }) };
  uploads = [...uploads, stored];
  uploadContents.set(stored.id, { owner: pinned.userId, bytes, profile, createdAt: Date.now() });
  const result = answer<UploadedFile>('ok', { data: stored });
  uploadReplays.set(recordKey, { fingerprint, answer: result });
  return structuredClone(result);
}
