import type {
  AccessDirectoryPage,
  ActionResponse,
  AccessDirectoryQuery,
  AnnotationInput,
  AnnotationRef,
  ApiResponse,
  AuditTrailPage,
  AuditTrailQuery,
  AxisOptionsPage,
  ChartAnnotation,
  ClientErrorReport,
  ConditionOptions,
  EntityAuditPage,
  EntityAuditRequest,
  EntityRef,
  EquipmentSearchPage,
  EquipmentFacts,
  GroupMember,
  Notice,
  PreferencesSnapshot,
  PlatformAdapter,
  NoticeListPage,
  ScopeCheck,
  RestoreNoticeInput,
  SelectionEvaluation,
  SelectionInput,
  SelectionResolveResult,
  UsageEvent,
  UsageNextQuery,
  UsageNextScreens,
  UsageRange,
  UploadedFile,
  UploadFileProfile,
  UploadFileResponse,
  UsageSummary,
} from '@ap/contracts';
import { clientCorrelationId, isRecord, isUuid, dataFileExtension, isLogArchiveEntries, logArchiveExtension, LOG_ARCHIVE_MAX_ENTRIES, DATA_FILE_UPLOAD_TIMEOUT_MS, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, type LogArchiveEntry, type MenuAction } from '@ap/contracts';
import { answer, shape, type Guard } from './answers.js';
import { envelopeCall, menuQueryCall, actionCall, plainCall, portCall, TransportError, type CallContext, type PlainReply } from './calls/calls.js';
import type { SessionStore } from './session/session.js';
import { abortError, type Transport } from './calls/transport.js';

const PLATFORM = '/api/v1/platform';
/**
 * Where the browser reaches the feature API routes, `GET /attachments/:id/download` among them: the edge strips this prefix
 * (ADR-0071; `ops/platform-api/edge/nginx.conf`, the dev proxy `apps/platform-web/scripts/real-dev-proxy.ts`).
 */
const FEATURE_EDGE = '/api/features';

export type AdapterConfig = {
  /** Origin prefix of every request, the transport's (`''` is the same origin): a download href the browser follows starts with it too. */
  base: string;
  transport: Transport;
  store: SessionStore;
  timeoutMs: number;
  fireAndForgetTimeoutMs: number;
  declarationsDigest?: string | undefined;
};

/** A 2xx whose body is not the documented type is a broken response, not a result; it keeps the response's correlation id. */
function shaped<T>({ value, correlationId }: PlainReply, ok: (record: Record<string, unknown>) => boolean): T {
  if (!isRecord(value) || !ok(value)) throw new TransportError('invalid_response', correlationId);
  return value as T;
}

const isPage = (r: Record<string, unknown>) => Array.isArray(r['items']) && (r['nextCursor'] === null || typeof r['nextCursor'] === 'string');

/** Maps every `PlatformAdapter` member to its HTTP call (contract §1). */
export function createHttpAdapter(config: AdapterConfig): PlatformAdapter {
  const { store } = config;
  const context: CallContext = config;
  const envelope = <T>(request: Parameters<typeof envelopeCall>[1], signal?: AbortSignal, csrf = false) =>
    envelopeCall<T>(context, request, { signal, csrf });
  const digest = config.declarationsDigest ?? '';
  /** The declaration digest of this web, on the two routes the server judges by declaration (contract §8). */
  const declared: Record<string, string> = /^sha256:[0-9a-f]{64}$/.test(digest) ? { 'X-Platform-Declarations': digest } : {};

  return {
    session: () => store.session(),
    publishedMetrics: () => store.publishedMetrics(),
    defaultRangeTo: () => store.defaultRangeTo(),
    subscribe: (onChange) => store.subscribe(onChange),

    async validateScope(scopeId, signal) {
      const value = await plainCall(context, { method: 'GET', path: `${PLATFORM}/scopes/${encodeURIComponent(scopeId)}/check` }, { signal });
      return shaped<ScopeCheck>(value, (r) => typeof r['status'] === 'string' && Array.isArray(r['grantedRooms']));
    },
    async contextOptions(scopeId, signal) {
      const value = await plainCall(context, { method: 'GET', path: `${PLATFORM}/context-options`, query: { scopeId } }, { signal });
      return shaped<ConditionOptions>(value, (r) => Array.isArray(r['stgroup']) && Array.isArray(r['team']) && Array.isArray(r['makerModel']));
    },
    async evaluateSelection(input: SelectionInput, signal) {
      const value = await plainCall(context, { method: 'POST', path: `${PLATFORM}/selection/evaluate`, body: input }, { signal });
      return shaped<SelectionEvaluation>(value, (r) => Array.isArray(r['inCondition']) && Array.isArray(r['outOfCondition']));
    },
    async listAxisOptions(input, signal) {
      return shaped<AxisOptionsPage>(await portCall(context, { method: 'POST', path: `${PLATFORM}/axis-options`, body: input }, signal), isPage);
    },
    async searchEquipment(input, signal) {
      return shaped<EquipmentSearchPage>(await portCall(context, { method: 'POST', path: `${PLATFORM}/equipment-search`, body: input }, signal), isPage);
    },
    async listEquipmentFacts({ scopeId }, signal) {
      return shaped<EquipmentFacts>(await portCall(context, { method: 'GET', path: `${PLATFORM}/equipment-facts`, query: { scopeId } }, signal), isEquipmentFacts);
    },
    async resolveSelection(input, signal) {
      return shaped<SelectionResolveResult>(await portCall(context, { method: 'POST', path: `${PLATFORM}/selection-resolve`, body: input }, signal), (r) => Array.isArray(r['items']));
    },

    getEntity: (ref: EntityRef, signal) => envelope({ method: 'POST', path: `${PLATFORM}/entity`, body: ref }, signal),
    menuQuery: (req, signal) => menuQueryCall(context, { method: 'POST', path: '/api/v1/menu-query', body: req, headers: declared }, { signal }),
    menuAction: (req, signal) => actionCall(context, { method: 'POST', path: '/api/v1/menu-action', body: req, headers: declared }, req, signal),

    usageSummary(range: UsageRange, signal): Promise<ApiResponse<UsageSummary>> {
      const query = 'preset' in range ? { preset: range.preset } : { from: String(range.from), to: String(range.to) };
      return envelope({ method: 'GET', path: `${PLATFORM}/usage-summary`, query }, signal);
    },
    usageNextScreens: (query: UsageNextQuery, signal): Promise<ApiResponse<UsageNextScreens>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/usage-next-screens`, body: query.includeBack === undefined ? { menuId: query.menuId } : { menuId: query.menuId, includeBack: query.includeBack } }, signal),
    auditTrail: (query: AuditTrailQuery, signal): Promise<ApiResponse<AuditTrailPage>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/audit-trail/search`, body: query }, signal),
    // The cursor is on the wire only when there is one: the first page sends the bare ref.
    entityAudit: ({ cursor, ...ref }: EntityAuditRequest, signal): Promise<ApiResponse<EntityAuditPage>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/entity/audit`, body: cursor === undefined ? ref : { ...ref, cursor } }, signal),
    accessDirectory: (query: AccessDirectoryQuery, signal): Promise<ApiResponse<AccessDirectoryPage>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/access-directory/search`, body: query }, signal),

    // A null scope is sent as "no scopeId": the server answers `forbidden`, never "all sites" (adapter.ts).
    listAnnotations: (ref: AnnotationRef, signal): Promise<ApiResponse<{ items: readonly ChartAnnotation[] }>> =>
      envelope({ method: 'GET', path: `${PLATFORM}/annotations`, query: { chartId: ref.chartId, scopeId: ref.scopeId ?? undefined } }, signal),
    saveAnnotation: (input: AnnotationInput, signal): Promise<ApiResponse<ChartAnnotation>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/annotations`, body: input }, signal, true),
    deleteAnnotation: (ref, signal): Promise<ApiResponse<{ id: string }>> =>
      envelope({ method: 'POST', path: `${PLATFORM}/annotations/delete`, body: { chartId: ref.chartId, scopeId: ref.scopeId, id: ref.id } }, signal, true),

    // Preferences (ADR-0098): the session user is the cookie's, never a field. Writes are CSRF POSTs; a patch is a POST because `Transport` has no PATCH.
    readPreferences: (signal): Promise<ApiResponse<PreferencesSnapshot>> => envelope({ method: 'GET', path: `${PLATFORM}/preferences` }, signal),
    patchPreferences: (patch, signal): Promise<ApiResponse<PreferencesSnapshot>> => envelope({ method: 'POST', path: `${PLATFORM}/preferences/patch`, body: patch }, signal, true),
    importPreferences: (input, signal): Promise<ApiResponse<PreferencesSnapshot>> => envelope({ method: 'POST', path: `${PLATFORM}/preferences/import`, body: input }, signal, true),

    // People: an exact id batch. A judged 4xx `{code,message,field?}` is a PortError like the selection ports; a missing person is simply absent.
    async lookupPeople(ids, signal) {
      return shaped<{ items: readonly GroupMember[] }>(await portCall(context, { method: 'POST', path: `${PLATFORM}/people/lookup`, body: { ids } }, signal), (r) => Array.isArray(r['items'])).items;
    },

    // Notices: reads are envelopes, writes are action envelopes carrying `Idempotency-Key` and `If-Match` (the version) like `menuAction`.
    listNotices: (signal): Promise<ApiResponse<NoticeListPage>> => envelope({ method: 'GET', path: `${PLATFORM}/notices` }, signal),
    saveNotice: (input, signal) =>
      actionCall(context, { method: 'POST', path: `${PLATFORM}/notices/save`, body: input }, noticeAction('notice.save', input), signal) as Promise<ActionResponse<Notice>>,
    deleteNotice: (input, signal) =>
      actionCall(context, { method: 'POST', path: `${PLATFORM}/notices/delete`, body: input }, noticeAction('notice.delete', input), signal) as Promise<ActionResponse<{ id: string }>>,
    restoreNotice: (input, signal) =>
      actionCall(context, { method: 'POST', path: `${PLATFORM}/notices/restore`, body: input }, noticeAction('notice.restore', input), signal) as Promise<ActionResponse<{ id: string }>>,

    // A link the browser follows with its own session cookie; the server judges and audits each download (contract §1).
    fileDownloadHref: (fileId) => (typeof fileId === 'string' && isUuid(fileId) ? `${config.base}${FEATURE_EDGE}/attachments/${encodeURIComponent(fileId)}/download` : null),

    // Multipart (the transport writes the boundary), CSRF, and the key as header only.
    async uploadFile(input, signal) {
      if (signal?.aborted) throw abortError();
      const profile = input.profile === 'log-archive' || input.profile === 'data-file' ? input.profile : 'default';
      if (profile !== 'default' && input.file instanceof Blob) {
        if (input.file.size > UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile]) return invalidUpload('too_large');
        const extension = profile === 'data-file' ? dataFileExtension(input.name) : logArchiveExtension(input.name);
        if (!extension) return invalidUpload('unsupported_type');
      }
      const form = new FormData();
      // A drift probe calls every port with a placeholder: a non-Blob leaves an empty form (the server judges it `invalid`) rather than throwing before any request.
      if (input.file instanceof Blob) form.append('file', input.file, input.name);
      const endUpload = context.store.beginUpload();
      return await actionCall(
        context,
        { method: 'POST', path: FILE_UPLOAD_PATHS[profile], formData: form, onProgress: input.onProgress },
        { action: 'file.upload', context: {}, input: { name: input.name }, idempotencyKey: input.idempotencyKey },
        signal,
        Math.max(config.timeoutMs, profile === 'default' ? UPLOAD_TIMEOUT_MS : DATA_FILE_UPLOAD_TIMEOUT_MS),
        uploadedFile(profile),
      ).finally(endUpload) as UploadFileResponse;
    },

    async recordUsage(events: readonly UsageEvent[]) {
      try {
        const value = await plainCall(
          context,
          { method: 'POST', path: `${PLATFORM}/usage-events`, body: { events } },
          { csrf: true, keepalive: true, timeoutMs: config.fireAndForgetTimeoutMs },
        );
        return shaped<{ accepted: number }>(value, (r) => typeof r['accepted'] === 'number');
      } catch (error) {
        if (isUnparsableBody(error)) return { accepted: 0 };
        throw error;
      }
    },
    async reportClientError(report: ClientErrorReport) {
      try {
        const value = await plainCall(
          context,
          { method: 'POST', path: `${PLATFORM}/client-errors`, body: report },
          { csrf: true, timeoutMs: config.fireAndForgetTimeoutMs, correlationId: report.correlationId },
        );
        return shaped<{ accepted: boolean }>(value, (r) => typeof r['accepted'] === 'boolean');
      } catch (error) {
        if (isUnparsableBody(error)) return { accepted: false };
        throw error;
      }
    },
  };
}

/**
 * Client deadline of a default-profile upload. The server still limits receipt of the body to 30 s. A `data-file` upload
 * waits the contract's `DATA_FILE_UPLOAD_TIMEOUT_MS`, the number the server's body budget for that route derives from.
 */
const UPLOAD_TIMEOUT_MS = 120_000;
const FILE_UPLOAD_PATHS = {
  default: `${PLATFORM}/files`,
  'data-file': `${PLATFORM}/files/data-file`,
  'log-archive': `${PLATFORM}/files/log-archive`,
} satisfies Record<UploadFileProfile, string>;

function invalidUpload(code: 'too_large' | 'unsupported_type'): ActionResponse<UploadedFile> {
  return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['file'], code }], replayed: false, correlationId: clientCorrelationId() };
}

const isEquipmentFacts = (r: Record<string, unknown>) =>
  typeof r['version'] === 'string' && r['version'].trim().length > 0 && Array.isArray(r['items']) && r['items'].every(item =>
    isRecord(item) && typeof item['equipmentId'] === 'string' && item['equipmentId'].trim().length > 0
    && typeof item['room'] === 'string' && item['room'].trim().length > 0 && isRecord(item['axes'])
    && Object.values(item['axes']).every(values => Array.isArray(values) && values.every(value => typeof value === 'string')));

const filled: Guard = (v) => typeof v === 'string' && v !== '';
const present: Guard = (v) => v !== undefined;
const logArchiveEntry = shape<LogArchiveEntry>({ name: present, order: present, sha256: present, lineCount: present, inflatedBytes: present } satisfies Record<keyof LogArchiveEntry, Guard>);
/** `isLogArchiveEntries` judges the values and refuses any other key, so it reads the entries after their unknown keys are gone. The entry limit comes first: a longer list is refused unread. */
const logArchiveEntries = answer<LogArchiveEntry[]>(
  (v) => Array.isArray(v) && v.length <= LOG_ARCHIVE_MAX_ENTRIES && v.every(logArchiveEntry) && isLogArchiveEntries(v.map(logArchiveEntry.pick)),
  (v) => v.map(logArchiveEntry.pick),
);
// Accepts what `uploadedFileSchemaByProfile` of the requested profile accepts, and drops the unknown keys that schema refuses (#3246); methods.test.ts compares the two.
export const uploadedFile = (profile: UploadFileProfile) => shape<UploadedFile>({
  id: filled,
  name: filled,
  mimeType: filled,
  size: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile],
  sha256: (v) => (v === undefined ? profile === 'default' : typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)),
  archiveEntries: profile === 'log-archive' ? logArchiveEntries : (v) => v === undefined,
});

/** The write headers of a notice request come from its own fields; the body is sent as given (no client-side pre-validation). */
const noticeAction = (action: string, input: { idempotencyKey: string; expectedVersion?: string }): MenuAction =>
  ({ action, context: {}, input, idempotencyKey: input.idempotencyKey, ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }) });

/** 422 means the server could not even parse the body: a judged rejection, so it resolves (contract §2.2). */
const isUnparsableBody = (error: unknown) => error instanceof TransportError && error.code === 'http_422';
