import type { PlatformAdapter, UploadFileProfile } from '@ap/contracts';
import { uploadedFileSchemaByProfile } from '@ap/contract-schemas/source';
import { DATA_FILE_UPLOAD_TIMEOUT_MS, LOG_ARCHIVE_ENTRY_NAME_MAX } from '@ap/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_OK, ENVELOPE, json, ready, type Call, type Handler } from './test-support.js';
import { fakeUploadXhr } from './fake-upload-xhr.js';

const REF = { type: 'equipment', id: 'EQ 1/2', scopeId: 'fab-a' };
const PAGE = { items: [], nextCursor: null };
const USAGE_EVENT = { name: 'entry', menuId: 'home', spaceId: null, path: '/home', at: 1, sessionId: 's1' } as const;
const REPORT = { correlationId: 'client-abc', menuId: 'home', spaceId: null, path: '/home', name: 'Error' };

const TEXT = { ko: '제목', en: 'Title' };
const NOTICE_CREATE = { title: TEXT, content: TEXT, scopeId: null, until: '2026-10-30T00:00:00', idempotencyKey: 'k-1' };
const NOTICE_DELETE = { id: 'N-1', expectedVersion: 'v1', idempotencyKey: 'k-2' };
const UPLOADED = { id: 'f-1', name: 'a.batch.json', size: 2, mimeType: 'application/json' };
const FILE_ID = '0000000a-0000-4000-8000-00000000000B';

const UPLOAD_NAMES = { default: 'a.json', 'data-file': 'capture.csv', 'log-archive': 'hour.zip' } satisfies Record<UploadFileProfile, string>;
const UPLOAD_PROFILES = Object.keys(UPLOAD_NAMES) as UploadFileProfile[];
const MIB = 1024 * 1024;
const HASH = 'ab'.repeat(32);
const HASHED = { ...UPLOADED, sha256: HASH };
const ENTRY = { name: 'log.txt', order: 1, sha256: HASH, lineCount: 1, inflatedBytes: 10 };
const ARCHIVE = { ...HASHED, archiveEntries: [ENTRY] };
const without = (value: object, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const numbered = (count: number, over: object = {}) => Array.from({ length: count }, (_, i) => ({ ...ENTRY, name: `${i}.txt`, order: i + 1, ...over }));

const NONE: UploadFileProfile[] = [];
const HASH_OPTIONAL: UploadFileProfile[] = ['default'];
const NO_ENTRIES: UploadFileProfile[] = ['default', 'data-file'];
const DATA_FILE: UploadFileProfile[] = ['data-file'];
const LOG_ARCHIVE: UploadFileProfile[] = ['log-archive'];

/** An upload answer and the profiles that accept it. */
const UPLOAD_ANSWERS: [label: string, data: unknown, accepting: UploadFileProfile[]][] = [
  ['no hash', UPLOADED, HASH_OPTIONAL],
  ['valid hash', HASHED, NO_ENTRIES],
  ['hash and entries', ARCHIVE, LOG_ARCHIVE],
  ['entries without a hash', { ...UPLOADED, archiveEntries: [ENTRY] }, NONE],
  ...([
    ['0', 0, NO_ENTRIES, LOG_ARCHIVE],
    ['32 MiB', 32 * MIB, NO_ENTRIES, LOG_ARCHIVE],
    ['32 MiB + 1', 32 * MIB + 1, DATA_FILE, NONE],
    ['40 MiB', 40 * MIB, DATA_FILE, NONE],
    ['64 MiB', 64 * MIB, DATA_FILE, NONE],
    ['64 MiB + 1', 64 * MIB + 1, NONE, NONE],
    ['-1', -1, NONE, NONE],
    ['1.5', 1.5, NONE, NONE],
    ['Infinity', Number.POSITIVE_INFINITY, NONE, NONE],
    ['a string', '2', NONE, NONE],
  ] as const).flatMap(([label, size, hashed, archive]): [string, unknown, UploadFileProfile[]][] => [
    [`size ${label}, no hash`, { ...UPLOADED, size }, hashed.filter((profile) => profile === 'default')],
    [`size ${label}, hash`, { ...HASHED, size }, [...hashed]],
    [`size ${label}, entries`, { ...ARCHIVE, size }, [...archive]],
  ]),
  ...([
    ['upper case', 'AB'.repeat(32)],
    ['63 characters', 'a'.repeat(63)],
    ['65 characters', 'a'.repeat(65)],
    ['not hexadecimal', 'g'.repeat(64)],
    ['trailing newline', `${HASH}\n`],
    ['empty', ''],
    ['a number', 123],
    ['null', null],
  ] as const).flatMap(([label, sha256]): [string, unknown, UploadFileProfile[]][] => [
    [`hash ${label}`, { ...UPLOADED, sha256 }, NONE],
    [`hash ${label}, entries`, { ...ARCHIVE, sha256 }, NONE],
  ]),
  ...([
    ['100 entries', numbered(100), LOG_ARCHIVE],
    ['101 entries', numbered(101), NONE],
    ['no entry', [], NONE],
    ['null', null, NONE],
    ['an object', { 0: ENTRY }, NONE],
    ['a null entry', [null], NONE],
    ...Object.keys(ENTRY).map((key) => [`an entry without ${key}`, [without(ENTRY, key)], NONE] as const),
    ['an unsafe name', [{ ...ENTRY, name: '../log.txt' }], NONE],
    ['a name at the limit', [{ ...ENTRY, name: 'a'.repeat(LOG_ARCHIVE_ENTRY_NAME_MAX) }], LOG_ARCHIVE],
    ['a name over the limit', [{ ...ENTRY, name: 'a'.repeat(LOG_ARCHIVE_ENTRY_NAME_MAX + 1) }], NONE],
    ['a repeated name', [ENTRY, { ...ENTRY, order: 2 }], NONE],
    ['order not matching the position', [{ ...ENTRY, order: 2 }], NONE],
    ['an upper-case entry hash', [{ ...ENTRY, sha256: 'AB'.repeat(32) }], NONE],
    ['more lines than bytes', [{ ...ENTRY, lineCount: 11 }], NONE],
    ['too many inflated bytes in total', numbered(17, { inflatedBytes: 128 * MIB }), NONE],
  ] as [string, unknown, UploadFileProfile[]][]).map(([label, archiveEntries, accepting]): [string, unknown, UploadFileProfile[]] => [`entries: ${label}`, { ...HASHED, archiveEntries }, accepting]),
  ...[UPLOADED, HASHED, ARCHIVE].flatMap((answer, shape) => [
    ...Object.keys(UPLOADED).flatMap((key): [string, unknown, UploadFileProfile[]][] => [
      [`shape ${shape} without ${key}`, without(answer, key), NONE],
      [`shape ${shape} with null ${key}`, { ...answer, [key]: null }, NONE],
    ]),
    ...['id', 'name', 'mimeType'].flatMap((key): [string, unknown, UploadFileProfile[]][] => [
      [`shape ${shape} with empty ${key}`, { ...answer, [key]: '' }, NONE],
      [`shape ${shape} with numeric ${key}`, { ...answer, [key]: 1 }, NONE],
    ]),
    [`shape ${shape} in an array`, [answer], NONE] as [string, unknown, UploadFileProfile[]],
  ]),
  ['null', null, NONE],
  ['a string', 'f-1', NONE],
];

/** The one difference between the two sides (#3246): the published schema refuses an unknown key, the adapter drops it and judges the rest. */
const UNKNOWN_KEY_ANSWERS: [label: string, data: unknown, known: unknown, accepting: UploadFileProfile[]][] = [
  ['no hash', { ...UPLOADED, extra: 1 }, UPLOADED, HASH_OPTIONAL],
  ['valid hash', { ...HASHED, extra: 1 }, HASHED, NO_ENTRIES],
  ['hash and entries', { ...ARCHIVE, extra: 1 }, ARCHIVE, LOG_ARCHIVE],
  ['inside an entry', { ...HASHED, archiveEntries: [{ ...ENTRY, extra: 1 }] }, ARCHIVE, LOG_ARCHIVE],
];

afterEach(() => vi.unstubAllGlobals());

async function readyUpload(handler: Handler) {
  const upload = fakeUploadXhr(handler);
  const session = await ready(handler);
  return { ...session, requests: upload.requests, sent: () => [...upload.calls, ...session.sent()] };
}

type Http = { method: 'GET' | 'POST'; path: string; search?: string; body?: unknown; csrf?: boolean; keepalive?: boolean; correlationId?: string };
type Row = { http: Http | null; reply?: unknown; call: (a: PlatformAdapter) => unknown };

/** Every PlatformAdapter member, once. `satisfies` makes a missing member a type error; the runtime check below pins the keys. */
const TABLE = {
  session: { http: null, call: (a) => a.session() },
  publishedMetrics: { http: null, call: (a) => a.publishedMetrics() },
  defaultRangeTo: { http: null, call: (a) => a.defaultRangeTo() },
  subscribe: { http: null, call: (a) => a.subscribe(() => undefined)() },
  validateScope: {
    http: { method: 'GET', path: '/api/v1/platform/scopes/fab%2Fa/check' },
    reply: { status: 'valid', grantedRooms: [] },
    call: (a) => a.validateScope('fab/a'),
  },
  contextOptions: {
    http: { method: 'GET', path: '/api/v1/platform/context-options', search: '?scopeId=fab-a' },
    reply: { stgroup: [], team: [], makerModel: [] },
    call: (a) => a.contextOptions('fab-a'),
  },
  evaluateSelection: {
    http: { method: 'POST', path: '/api/v1/platform/selection/evaluate', body: { scopeId: 'fab-a' } },
    reply: { inCondition: [], outOfCondition: [] },
    call: (a) => a.evaluateSelection({ scopeId: 'fab-a' } as never),
  },
  listAxisOptions: {
    http: { method: 'POST', path: '/api/v1/platform/axis-options', body: { scopeId: 'fab-a', axisId: 'room', limit: 10 } },
    reply: PAGE,
    call: (a) => a.listAxisOptions({ scopeId: 'fab-a', axisId: 'room', limit: 10 }),
  },
  searchEquipment: {
    http: { method: 'POST', path: '/api/v1/platform/equipment-search', body: { scopeId: 'fab-a', limit: 5 } },
    reply: PAGE,
    call: (a) => a.searchEquipment({ scopeId: 'fab-a', limit: 5 } as never),
  },
  resolveSelection: {
    http: { method: 'POST', path: '/api/v1/platform/selection-resolve', body: { scopeId: 'fab-a', ids: ['e1'] } },
    reply: { items: [] },
    call: (a) => a.resolveSelection({ scopeId: 'fab-a', ids: ['e1'] }),
  },
  listEquipmentFacts: {
    http: { method: 'GET', path: '/api/v1/platform/equipment-facts', search: '?scopeId=fab%2Fa+%26b' },
    reply: { items: [], version: 'v1' },
    call: (a) => a.listEquipmentFacts!({ scopeId: 'fab/a &b' }),
  },
  getEntity: { http: { method: 'POST', path: '/api/v1/platform/entity', body: REF }, reply: ENVELOPE, call: (a) => a.getEntity(REF) },
  menuQuery: {
    http: { method: 'POST', path: '/api/v1/menu-query', body: { endpoint: 'e.x', context: {}, params: {} } },
    reply: ENVELOPE,
    call: (a) => a.menuQuery({ endpoint: 'e.x', context: {}, params: {} } as never),
  },
  menuAction: {
    http: { method: 'POST', path: '/api/v1/menu-action', csrf: true, body: { action: 'g.n', context: {}, input: {}, idempotencyKey: 'k1' } },
    reply: ACTION_OK,
    call: (a) => a.menuAction({ action: 'g.n', context: {}, input: {}, idempotencyKey: 'k1' }),
  },
  recordUsage: {
    http: { method: 'POST', path: '/api/v1/platform/usage-events', csrf: true, keepalive: true, body: { events: [USAGE_EVENT] } },
    reply: { accepted: 1 },
    call: (a) => a.recordUsage([USAGE_EVENT]),
  },
  reportClientError: {
    http: { method: 'POST', path: '/api/v1/platform/client-errors', csrf: true, body: REPORT, correlationId: 'client-abc' },
    reply: { accepted: true },
    call: (a) => a.reportClientError(REPORT),
  },
  usageSummary: {
    http: { method: 'GET', path: '/api/v1/platform/usage-summary', search: '?preset=all' },
    reply: ENVELOPE,
    call: (a) => a.usageSummary({ preset: 'all' }),
  },
  usageNextScreens: {
    http: { method: 'POST', path: '/api/v1/platform/usage-next-screens', body: { menuId: 'mars:lot.view', includeBack: true } },
    reply: ENVELOPE,
    call: (a) => a.usageNextScreens({ menuId: 'mars:lot.view', includeBack: true }),
  },
  auditTrail: {
    http: { method: 'POST', path: '/api/v1/platform/audit-trail/search', body: { page: 2 } },
    reply: ENVELOPE,
    call: (a) => a.auditTrail({ page: 2 }),
  },
  entityAudit: { http: { method: 'POST', path: '/api/v1/platform/entity/audit', body: REF }, reply: ENVELOPE, call: (a) => a.entityAudit(REF) },
  accessDirectory: {
    http: { method: 'POST', path: '/api/v1/platform/access-directory/search', body: { role: 'admin' } },
    reply: ENVELOPE,
    call: (a) => a.accessDirectory({ role: 'admin' }),
  },
  listAnnotations: {
    http: { method: 'GET', path: '/api/v1/platform/annotations', search: '?chartId=c1&scopeId=fab-a' },
    reply: ENVELOPE,
    call: (a) => a.listAnnotations({ chartId: 'c1', scopeId: 'fab-a' }),
  },
  saveAnnotation: {
    http: { method: 'POST', path: '/api/v1/platform/annotations', csrf: true, body: { chartId: 'c1', scopeId: 'fab-a', from: 'a', to: 'b', text: 't' } },
    reply: ENVELOPE,
    call: (a) => a.saveAnnotation({ chartId: 'c1', scopeId: 'fab-a', from: 'a', to: 'b', text: 't' }),
  },
  deleteAnnotation: {
    http: { method: 'POST', path: '/api/v1/platform/annotations/delete', csrf: true, body: { chartId: 'c1', scopeId: 'fab-a', id: 'n1' } },
    reply: ENVELOPE,
    call: (a) => a.deleteAnnotation({ chartId: 'c1', scopeId: 'fab-a', id: 'n1' }),
  },
  readPreferences: {
    http: { method: 'GET', path: '/api/v1/platform/preferences' },
    reply: ENVELOPE,
    call: (a) => a.readPreferences(),
  },
  patchPreferences: {
    http: { method: 'POST', path: '/api/v1/platform/preferences/patch', csrf: true, body: { set: { lang: 'ko' }, remove: ['recents'] } },
    reply: ENVELOPE,
    call: (a) => a.patchPreferences({ set: { lang: 'ko' }, remove: ['recents'] }),
  },
  importPreferences: {
    http: { method: 'POST', path: '/api/v1/platform/preferences/import', csrf: true, body: { values: { lang: 'ko' } } },
    reply: ENVELOPE,
    call: (a) => a.importPreferences({ values: { lang: 'ko' } }),
  },
  lookupPeople: {
    http: { method: 'POST', path: '/api/v1/platform/people/lookup', body: { ids: ['u1', 'u2'] } },
    reply: { items: [] },
    call: (a) => a.lookupPeople(['u1', 'u2']),
  },
  listNotices: { http: { method: 'GET', path: '/api/v1/platform/notices' }, reply: ENVELOPE, call: (a) => a.listNotices() },
  saveNotice: {
    http: { method: 'POST', path: '/api/v1/platform/notices/save', csrf: true, body: NOTICE_CREATE },
    reply: ACTION_OK,
    call: (a) => a.saveNotice(NOTICE_CREATE),
  },
  deleteNotice: {
    http: { method: 'POST', path: '/api/v1/platform/notices/delete', csrf: true, body: NOTICE_DELETE },
    reply: ACTION_OK,
    call: (a) => a.deleteNotice(NOTICE_DELETE),
  },
  restoreNotice: {
    http: { method: 'POST', path: '/api/v1/platform/notices/restore', csrf: true, body: NOTICE_DELETE },
    reply: ACTION_OK,
    call: (a) => a.restoreNotice?.(NOTICE_DELETE),
  },
  uploadFile: {
    http: { method: 'POST', path: '/api/v1/platform/files', csrf: true },
    reply: { ...ACTION_OK, data: UPLOADED },
    call: (a) => a.uploadFile?.({ file: new Blob(['{}'], { type: 'application/json' }), name: 'a.batch.json', idempotencyKey: 'k-3' }),
  },
  fileDownloadHref: { http: null, call: (a) => a.fileDownloadHref?.(FILE_ID) },
} satisfies Record<keyof PlatformAdapter, Row>;

const entries = Object.entries(TABLE as Record<string, Row>);
const rows = entries.filter((entry): entry is [string, Row & { http: Http }] => entry[0] !== 'uploadFile' && entry[1].http !== null);
const syncRows = entries.filter(([, row]) => row.http === null);

describe('method table', () => {
  it('covers exactly the members of the adapter the package returns', async () => {
    const { adapter } = await ready(() => json({}));
    expect(Object.keys(adapter).sort()).toEqual(Object.keys(TABLE).sort());
  });

  it.each(rows)('%s sends the contract request', async (_name, row) => {
    const { adapter, sent } = await ready(() => json(row.reply));
    await row.call(adapter);
    const [call] = sent() as [Call];
    expect(sent()).toHaveLength(1);
    expect(call.method).toBe(row.http.method);
    expect(call.path).toBe(row.http.path);
    expect(call.search).toBe(row.http.search ?? '');
    expect(call.body).toEqual(row.http.body);
    expect(call.headers['X-Correlation-Id']).toMatch(row.http.correlationId ? new RegExp(`^${row.http.correlationId}$`) : /^req-[0-9a-f]{16}-[0-9a-f]{12}$/);
    expect(call.headers['X-CSRF-Token']).toBe(row.http.csrf ? 't1' : undefined);
    expect(call.init.credentials).toBe('same-origin');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.keepalive).toBe(row.http.keepalive ? true : undefined);
    expect(call.url.startsWith('/')).toBe(true);
    expect(call.headers['Content-Type']).toBe(row.http.method === 'POST' ? 'application/json' : undefined);
  });

  it.each(syncRows)('%s never touches the network', async (_name, row) => {
    const { adapter, sent } = await ready(() => json({}));
    row.call(adapter);
    expect(sent()).toEqual([]);
  });

  it('sends no user id or actor on any request and ignores unknown keys of a response', async () => {
    const { adapter, sent } = await ready(() => json({ ...ENVELOPE, extra: 'x' }));
    const result = await adapter.menuQuery({ endpoint: 'e.x', context: {}, params: {} } as never);
    expect(result).toEqual(ENVELOPE);
    for (const call of sent()) {
      expect(JSON.stringify(call.body ?? '')).not.toMatch(/userId|actor/);
      expect(Object.keys(call.headers).map((h) => h.toLowerCase())).not.toContain('x-user-id');
    }
  });

  it('usageSummary with a range sends epoch ms from/to', async () => {
    const { adapter, sent } = await ready(() => json(ENVELOPE));
    await adapter.usageSummary({ from: 1000, to: 2000 });
    expect(sent()[0]!.search).toBe('?from=1000&to=2000');
  });

  it('usageNextScreens leaves includeBack out of the body when it is not given', async () => {
    const { adapter, sent } = await ready(() => json(ENVELOPE));
    await adapter.usageNextScreens({ menuId: 'home' });
    expect(sent()[0]!.body).toEqual({ menuId: 'home' });
    expect('includeBack' in (sent()[0]!.body as object)).toBe(false);
  });

  it('passes labeled Audit actor provenance through with the existing search body', async () => {
    const query = { actor: 'alice', includeLabels: true as const };
    const item = {
      id: 'event', at: '2026-09-20T11:00:00Z', actor: 'alice', actorLabel: 'alice', actorLabelIsLogin: true,
      action: 'update', source: 'user', target: { type: 'equipment', id: 'equipment-1', scopeId: null },
    };
    const data = { items: [item], total: 1 };
    const { adapter, sent } = await ready(() => json({ ...ENVELOPE, data }));
    expect((await adapter.auditTrail(query)).data).toEqual(data);
    expect(sent()[0]!.body).toEqual(query);
  });

  it('entityAudit carries the cursor in the body only when one is given', async () => {
    const { adapter, sent } = await ready(() => json(ENVELOPE));
    await adapter.entityAudit({ ...REF, cursor: undefined });
    await adapter.entityAudit({ ...REF, cursor: 'c-1' });
    expect(sent()[0]!.body).toEqual(REF);
    expect('cursor' in (sent()[0]!.body as object)).toBe(false);
    expect(sent()[1]!.body).toEqual({ ...REF, cursor: 'c-1' });
  });

  it('listAnnotations without a scope leaves scopeId out so the server answers forbidden', async () => {
    const { adapter, sent } = await ready(() => json(ENVELOPE));
    await adapter.listAnnotations({ chartId: 'c1', scopeId: null });
    expect(sent()[0]!.search).toBe('?chartId=c1');
  });

  it('notice writes carry the idempotency key and the version as headers, and the key in the body', async () => {
    const { adapter, sent } = await ready(() => json(ACTION_OK));
    await adapter.saveNotice({ ...NOTICE_CREATE, id: 'N-1', expectedVersion: 'v3' });
    await adapter.deleteNotice(NOTICE_DELETE);
    await adapter.restoreNotice?.({ ...NOTICE_DELETE, idempotencyKey: 'k-3' });
    const [save, remove, restore] = sent() as [Call, Call, Call];
    expect(save.headers['Idempotency-Key']).toBe('k-1');
    expect(save.headers['If-Match']).toBe('v3');
    expect(remove.headers['Idempotency-Key']).toBe('k-2');
    expect(remove.headers['If-Match']).toBe('v1');
    expect(restore.headers['Idempotency-Key']).toBe('k-3');
    expect(restore.headers['If-Match']).toBe('v1');
    expect(sent().map((c) => c.headers['X-CSRF-Token'])).toEqual(['t1', 't1', 't1']);
  });

  it('a create sends no If-Match', async () => {
    const { adapter, sent } = await ready(() => json(ACTION_OK));
    await adapter.saveNotice(NOTICE_CREATE);
    expect(sent()[0]!.headers['If-Match']).toBeUndefined();
  });

  it('a notice write whose answer is lost is unknown, not error (the write may have applied)', async () => {
    const { adapter } = await ready(() => json({}, { status: 503 }));
    expect(await adapter.saveNotice(NOTICE_CREATE)).toMatchObject({ outcome: 'unknown', data: null });
  });

  it('uploadFile sends one multipart file part with the key and CSRF headers and no Content-Type, and returns the stored file', async () => {
    const { adapter, sent } = await readyUpload(() => json({ ...ACTION_OK, data: UPLOADED, replayed: true }));
    const result = await adapter.uploadFile?.({ file: new Blob(['{}'], { type: 'application/json' }), name: 'a.batch.json', idempotencyKey: 'k-3' });
    expect(result).toMatchObject({ outcome: 'ok', data: UPLOADED, replayed: true });
    const [call] = sent() as [Call];
    expect(call.method).toBe(TABLE.uploadFile.http.method);
    expect(call.path).toBe(TABLE.uploadFile.http.path);
    expect(call.headers['X-Correlation-Id']).toMatch(/^req-[0-9a-f]{16}-[0-9a-f]{12}$/);
    expect(call.headers['Idempotency-Key']).toBe('k-3');
    expect(call.headers['X-CSRF-Token']).toBe('t1');
    expect(Object.keys(call.headers).map((h) => h.toLowerCase())).not.toContain('content-type');
    const form = call.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect([...form.keys()]).toEqual(['file']);
    const part = form.get('file') as File;
    expect(part.name).toBe('a.batch.json');
    expect(part.type).toBe('application/json');
    expect(await part.text()).toBe('{}');
  });

  it('uploadFile passes a judged refusal through, treats a lost answer as unknown and an ok without a file as a broken response', async () => {
    const input = { file: new Blob(['x'], { type: 'application/json' }), name: 'a.json', idempotencyKey: 'k-4' };
    const refused = await readyUpload(() => json({ ...ACTION_OK, outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['file'], code: 'too_large' }] }));
    expect(await refused.adapter.uploadFile?.(input)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'too_large' }] });
    const lost = await readyUpload(() => json({}, { status: 503 }));
    expect(await lost.adapter.uploadFile?.(input)).toMatchObject({ outcome: 'unknown', data: null });
    const broken = await readyUpload(() => json({ ...ACTION_OK, data: { id: 'f-1' } }));
    expect(await broken.adapter.uploadFile?.(input)).toMatchObject({ outcome: 'unknown', data: null, message: 'invalid_response' });
  });

  it('posts a data-file upload to its profile route and returns the hash', async () => {
    const data = { ...UPLOADED, name: 'capture.CSV', size: 67_108_864, mimeType: 'text/csv', sha256: 'ab'.repeat(32) };
    const { adapter, sent } = await readyUpload(() => json({ ...ACTION_OK, data }));
    const result = await adapter.uploadFile?.({ file: new Blob(['a,b']), name: data.name, idempotencyKey: 'k-6', profile: 'data-file' });
    expect(sent()).toMatchObject([{ method: 'POST', path: '/api/v1/platform/files/data-file' }]);
    expect(result).toMatchObject({ outcome: 'ok', data });
  });

  it('rejects a default upload success above 32 MiB', async () => {
    const data = { ...UPLOADED, size: 33_554_433 };
    const { adapter } = await readyUpload(() => json({ ...ACTION_OK, data }));
    const result = await adapter.uploadFile?.({ file: new Blob(['{}'], { type: 'application/json' }), name: 'a.json', idempotencyKey: 'k-5' });
    expect(result).toMatchObject({ outcome: 'unknown', data: null, message: 'invalid_response' });
  });

  it('allows 240 s for a data-file upload', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, requests } = await readyUpload(() => new Promise<Response>(() => {}));
      const pending = adapter.uploadFile?.({ file: new Blob(['a,b']), name: 'capture.csv', idempotencyKey: 'k-6', profile: 'data-file' });
      await vi.advanceTimersByTimeAsync(239_999);
      expect(requests[0]?.timedOut).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests[0]?.timedOut).toBe(true);
      expect(await pending).toMatchObject({ outcome: 'unknown', message: 'client_timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits exactly the contract\'s DATA_FILE_UPLOAD_TIMEOUT_MS, the budget the server and the edge derive theirs from (#3807 rq12 Q49)', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, requests } = await readyUpload(() => new Promise<Response>(() => {}));
      const pending = adapter.uploadFile?.({ file: new Blob(['a,b']), name: 'capture.csv', idempotencyKey: 'k-6', profile: 'data-file' });
      await vi.advanceTimersByTimeAsync(DATA_FILE_UPLOAD_TIMEOUT_MS - 1);
      expect(requests[0]?.timedOut).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests[0]?.timedOut).toBe(true);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['64 MiB + 1', 'capture.csv', 67_108_865, 'too_large'],
    ['a legacy spreadsheet', 'capture.xls', 1, 'unsupported_type'],
  ])('refuses %s for data-file before sending', async (_label, name, size, code) => {
    const { adapter, calls, requests } = await readyUpload(() => json(ACTION_OK));
    const fetched = calls.length;
    const file = new Blob(['x']);
    Object.defineProperty(file, 'size', { value: size });
    const result = await adapter.uploadFile?.({ file, name, idempotencyKey: 'k-7', profile: 'data-file' });
    expect(calls).toHaveLength(fetched);
    expect(requests).toHaveLength(0);
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code }], correlationId: expect.stringMatching(/^client-/) });
  });

  it.each([undefined, 'AB'.repeat(32)])('rejects a data-file success with an invalid hash (%s)', async (sha256) => {
    const { adapter } = await readyUpload(() => json({ ...ACTION_OK, data: { ...UPLOADED, sha256 } }));
    const result = await adapter.uploadFile?.({ file: new Blob(['a,b']), name: 'capture.csv', idempotencyKey: 'k-8', profile: 'data-file' });
    expect(result).toMatchObject({ outcome: 'unknown', data: null, message: 'invalid_response' });
  });

  // One table for both sides: which profiles take an answer is written out, then the adapter and the published schema must both agree.
  it.each(UPLOAD_ANSWERS.flatMap(([label, data, accepting]) => UPLOAD_PROFILES.map((profile) => [label, profile, data, accepting.includes(profile)] as const)))(
    'upload answer «%s» for %s: the adapter and the profile schema agree',
    async (_label, profile, data, accepted) => {
      const { adapter } = await readyUpload(() => json({ ...ACTION_OK, data }));
      const result = await adapter.uploadFile?.({ file: new Blob(['x']), name: UPLOAD_NAMES[profile], idempotencyKey: 'k-5', profile });
      // The schema judges what the wire carried: JSON drops an undefined key and turns Infinity into null.
      const wire: unknown = JSON.parse(JSON.stringify(data));
      expect({ adapter: result?.outcome === 'ok', schema: uploadedFileSchemaByProfile[profile].safeParse(wire).success }).toEqual({ adapter: accepted, schema: accepted });
    },
  );

  it.each(UNKNOWN_KEY_ANSWERS.flatMap(([label, data, known, accepting]) => UPLOAD_PROFILES.map((profile) => [label, profile, data, accepting.includes(profile) ? known : null] as const)))(
    'upload answer with an unknown key «%s» for %s: the schema refuses it, the adapter drops the key',
    async (_label, profile, data, handedOn) => {
      const { adapter } = await readyUpload(() => json({ ...ACTION_OK, data }));
      const result = await adapter.uploadFile?.({ file: new Blob(['x']), name: UPLOAD_NAMES[profile], idempotencyKey: 'k-5', profile });
      expect(uploadedFileSchemaByProfile[profile].safeParse(data).success).toBe(false);
      expect(result).toMatchObject(handedOn === null ? { outcome: 'unknown', data: null, message: 'invalid_response' } : { outcome: 'ok' });
      expect(result?.data).toEqual(handedOn);
    },
  );

  it('lookupPeople returns the items and turns a judged 4xx into a PortError', async () => {
    const member = { userId: 'u1', displayName: 'Kim', affiliation: 'Fab' };
    const ok = await ready(() => json({ items: [member] }));
    expect(await ok.adapter.lookupPeople(['u1'])).toEqual([member]);
    const bad = await ready(() => json({ code: 'invalid_input', message: 'too many ids', field: 'ids' }, { status: 400 }));
    await expect(bad.adapter.lookupPeople(['u1'])).rejects.toMatchObject({ code: 'invalid_input', field: 'ids' });
  });

  it('forwards the AbortSignal of the preference, people and notice reads', async () => {
    const controller = new AbortController();
    const { adapter, sent } = await ready(() => json(ENVELOPE));
    await adapter.readPreferences(controller.signal);
    await adapter.listNotices(controller.signal);
    expect(sent().every((c) => c.init.signal !== undefined && c.init.signal !== null)).toBe(true);
    controller.abort();
    await expect(adapter.readPreferences(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('fileDownloadHref is the feature edge download route under the configured base, and null for an id that is not a UUID (#3808)', async () => {
    const { adapter, sent } = await ready(() => json({}));
    expect(adapter.fileDownloadHref?.(FILE_ID)).toBe(`/api/features/attachments/${FILE_ID}/download`);
    const remote = await ready(() => json({}), { base: 'https://platform.example' });
    expect(remote.adapter.fileDownloadHref?.(FILE_ID)).toBe(`https://platform.example/api/features/attachments/${FILE_ID}/download`);
    for (const bad of ['', 'f-1', '../../platform/bootstrap', `${FILE_ID}/x`, `${FILE_ID}?a=1`]) expect(adapter.fileDownloadHref?.(bad)).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('every port sends its own request even for an argument it cannot read (backend drift guard calls with a placeholder)', async () => {
    const placeholder = { toString: () => 'x' } as never;
    const { adapter, sent } = await ready(() => json({ items: [] }));
    const calls = [
      () => adapter.readPreferences(placeholder), () => adapter.listNotices(placeholder), () => adapter.patchPreferences(placeholder), () => adapter.importPreferences(placeholder), () => adapter.lookupPeople(placeholder),
      () => adapter.saveNotice(placeholder), () => adapter.deleteNotice(placeholder),
    ];
    for (const call of calls) expect(() => { void Promise.resolve(call()).catch(() => undefined); }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent()).toHaveLength(calls.length);
  });
});
