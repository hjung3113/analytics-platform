import { savedViewResponseSchemas, shareSnapshotResponseSchemas, uploadedFileSchema } from '@ap/contract-schemas/source';
import { addressStateId, LOG_ARCHIVE_MAX_ENTRIES, SHARE_SNAPSHOT_TTL_MS, type UploadFileProfile } from '@ap/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadedFile } from '../adapter.js';
import { bootstrapHttpAdapter } from '../index.js';
import { responseGuards } from '../saved-views/guards.js';
import { fakeUploadXhr } from './fake-upload-xhr.js';
import { ACTION_OK, bootstrapBody, json, server, type Handler } from './test-support.js';

// #3246, contract §8: the client drops what a newer server adds to an answer, and refuses it inside what a person saved.
afterEach(() => vi.unstubAllGlobals());

async function connect(handler: Handler) {
  fakeUploadXhr(handler);
  const remote = server(call => call.path.endsWith('/bootstrap') ? json(bootstrapBody()) : handler(call));
  const client = await bootstrapHttpAdapter({ fetch: remote.fetch });
  if (client.kind !== 'ready') throw new Error('bootstrap failed');
  return { client, sent: remote.sent };
}
type Client = Awaited<ReturnType<typeof connect>>['client'];
type Path = readonly (string | number)[];

const key = { userId: 'u1', menuId: 'home' };
const v1 = { expectedVersion: 1 };
const deleteKey = '4b228058-628e-496c-9494-b4de99045760';
const ok = (value: unknown) => ({ ok: true, value });
const record = { schemaVersion: 1, name: 'v', ownerId: 'u1', version: 1, updatedAt: 1, visibility: { kind: 'people', userIds: ['u2'] }, approval: 'pending', approvalNote: 'note', savedScopeId: 'S' };
const context = { from: 'a', condition: { room: ['A'] }, relativePeriod: { hours: 8 } };
const menuView = {
  ...record, id: 'm1', kind: 'menu-view', context, menuId: 'home', menuSchemaVersion: 1, myMenu: true, page: { k: ['v'] }, chartOptions: { a: 1 }, layout: { open: true },
  panels: { version: 1, instances: [{ id: 'a', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [{ key: 'o', dimension: 'room', shape: 'set' }] }] },
  tables: { list: { groups: { basis: '[]', items: [{ id: 'u:g', label: 'G', members: ['a'], width: 60 }] } } },
};
const { panels: _panels, ...unpanelled } = menuView;
const unreadable = { ...unpanelled, panels: null, panelsUnreadable: true };
const conditionSet = { ...record, id: 'c1', kind: 'condition-set', context };
const customGroup = { ...record, id: 'g1', kind: 'custom-group', target: { rule: { room: ['A'] } }, visibility: { kind: 'groups', groupIds: ['g1'] }, approval: 'none' };
const capabilities = { canView: true, canCopy: true, canEdit: true, canShare: true, canApprove: false, canRevoke: false, canWithdraw: true, reason: 'r' };
const entry = { view: menuView, capabilities };
const denied = { id: 'd', denied: true, reason: 'r' };
const person = { userId: 'u1', displayName: 'U', affiliation: 'A', disambiguation: 'u@example.test' };
const group = {
  group: { id: 'g1', kind: 'custom', name: 'g', memberCount: 1, managerIds: ['u1'] }, members: [{ ...person, personDisplayName: 'P' }],
  capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true },
};
const failure = { ok: false, reason: 'conflict', detail: 'why' };
const imported = ok({
  results: [{ legacyKey: 'k1', status: 'imported', id: 's1' }, { legacyKey: 'k2', status: 'already_imported', id: 's2' }, { legacyKey: 'k3', status: 'rejected', reason: 'invalid', detail: 'x' }],
  defaults: [{ key: { menuId: 'home', kind: 'custom-group' }, legacyKey: 'k1', id: 's1' }],
});
const conditionDraft = { schemaVersion: 1, kind: 'condition-set', name: 'Set', context: {} } as const;
const id = '0123456789abcdef';
const issuedAt = 1_800_000_000_000;
const expiresAt = issuedAt + SHARE_SNAPSHOT_TTL_MS;
const input = { menuId: 'home', href: '/home?v=1' };
const uploaded = { id: 'f-1', name: 'a.gz', size: 2, mimeType: 'application/gzip', sha256: 'ab'.repeat(32) };
const archived = { ...uploaded, archiveEntries: [{ name: 'a.log', order: 1, sha256: 'cd'.repeat(32), lineCount: 1, inflatedBytes: 9 }] };
const fileError = { path: ['file'], code: 'invalid_type' };
const refusedUpload = { ...ACTION_OK, outcome: 'invalid', data: null, version: null, message: 'bad_file', fieldErrors: [fileError] };
const upload = (profile: UploadFileProfile, name: string) => async (client: Client) => {
  const answer = await client.adapter.uploadFile!({ file: new Blob(['ab']), name, idempotencyKey: 'k', profile });
  if (answer.outcome === 'unknown') throw new Error(answer.message);
  return answer;
};

type Sample = { op: string; reply: unknown; run: (client: Client) => Promise<unknown>; schema?: { safeParse: (value: unknown) => { success: boolean } }; data?: unknown };
const views = savedViewResponseSchemas;
const samples: Sample[] = [
  { op: 'list', schema: views.list, reply: [entry, { denied: false, view: conditionSet, capabilities }, { view: customGroup, capabilities }, { view: unreadable, capabilities }, denied], run: c => c.store.list(key) },
  { op: 'listMyMenus', schema: views.listMyMenus, reply: [entry], run: async c => c.store.listMyMenus?.('u1') },
  { op: 'get', schema: views.get, reply: entry, run: c => c.store.get('v') },
  { op: 'get', schema: views.get, reply: denied, run: c => c.store.get('v') },
  { op: 'get', schema: views.get, reply: null, run: c => c.store.get('v') },
  { op: 'save', schema: views.save, reply: ok(entry), run: c => c.store.save(conditionDraft) },
  { op: 'save', schema: views.save, reply: failure, run: c => c.store.save(conditionDraft) },
  { op: 'update', schema: views.update, reply: ok(entry), run: c => c.store.update('v', { name: 'n' }, v1) },
  { op: 'remove', schema: views.remove, reply: ok({ id: 'v', version: 2 }), run: c => c.store.remove('v', { idempotencyKey: deleteKey }) },
  { op: 'remove', schema: views.remove, reply: ok(null), run: c => c.store.remove('v', { idempotencyKey: deleteKey }) },
  { op: 'restore', schema: views.restore, reply: ok({ id: 'v', version: 2, notRestored: 0 }), run: async c => c.store.restore?.('v', { ...v1, idempotencyKey: deleteKey }) },
  { op: 'setDefault', schema: views.setDefault, reply: ok(null), run: c => c.store.setDefault(key, 'v') },
  { op: 'getDefaultId', schema: views.getDefaultId, reply: 'v', run: c => c.store.getDefaultId(key) },
  { op: 'setVisibility', schema: views.setVisibility, reply: ok(entry), run: c => c.store.setVisibility('v', { kind: 'private' }, v1) },
  { op: 'requestOfficial', schema: views.requestOfficial, reply: ok(entry), run: c => c.store.requestOfficial('v', v1) },
  { op: 'withdraw', schema: views.withdraw, reply: ok(entry), run: async c => c.store.withdraw?.('v', v1) },
  { op: 'decide', schema: views.decide, reply: ok(entry), run: c => c.store.decide('v', 'approve', undefined, v1) },
  { op: 'revoke', schema: views.revoke, reply: ok(entry), run: c => c.store.revoke('v', v1) },
  { op: 'listApprovalRequests', schema: views.listApprovalRequests, reply: [{ viewId: 'v', requestedBy: 'u', requestedAt: 1, targetVersion: 2, changes: ['c'], approverSpace: 's', rejectReason: 'r', approvedCopy: menuView }], run: c => c.store.listApprovalRequests(key) },
  { op: 'listGroups', schema: views.listGroups, reply: [group], run: c => c.store.listGroups() },
  { op: 'createGroup', schema: views.createGroup, reply: ok(group), run: c => c.store.createGroup({ name: 'g', memberIds: [] }) },
  { op: 'updateGroup', schema: views.updateGroup, reply: ok(group), run: c => c.store.updateGroup('g', { name: 'n' }) },
  { op: 'searchPeople', schema: views.searchPeople, reply: [person], run: c => c.store.searchPeople('u', new AbortController().signal) },
  { op: 'importLocal', schema: views.importLocal, reply: imported, run: c => c.importLocal({ importToken: 't', rows: [], defaults: [] }) },
  { op: 'share issue', schema: shareSnapshotResponseSchemas.issue, reply: ok({ id, expiresAt }), run: c => c.shareSnapshots.issue(input) },
  { op: 'share issue', schema: shareSnapshotResponseSchemas.issue, reply: failure, run: c => c.shareSnapshots.issue(input) },
  { op: 'share open', schema: shareSnapshotResponseSchemas.open, reply: ok({ ...input, issuedAt, expiresAt }), run: c => c.shareSnapshots.open(id) },
  { op: 'share open', schema: shareSnapshotResponseSchemas.open, reply: { ok: false, reason: 'unavailable' }, run: c => c.shareSnapshots.open(id) },
  { op: 'share revoke', schema: shareSnapshotResponseSchemas.revoke, reply: ok(null), run: c => c.shareSnapshots.revoke(id) },
  { op: 'address put', reply: ok({ id: addressStateId(input.href) }), run: c => c.addressStates.put(input.href) },
  { op: 'address put', reply: { ok: false, reason: 'conflict' }, run: c => c.addressStates.put(input.href) },
  { op: 'address put', reply: failure, run: c => c.addressStates.put(input.href) },
  { op: 'address open', reply: ok({ href: input.href }), run: c => c.addressStates.open(id) },
  { op: 'address open', reply: { ok: false, reason: 'unavailable' }, run: c => c.addressStates.open(id) },
  { op: 'upload default', schema: uploadedFileSchema, data: uploaded, reply: { ...ACTION_OK, data: uploaded }, run: upload('default', 'a.json') },
  { op: 'upload log-archive', schema: uploadedFileSchema, data: archived, reply: { ...ACTION_OK, data: archived }, run: upload('log-archive', 'a.gz') },
  { op: 'upload with a message and field errors', reply: { ...ACTION_OK, data: uploaded, message: 'stored', fieldErrors: [fileError] }, run: upload('default', 'a.json') },
  { op: 'upload refused', reply: refusedUpload, run: upload('default', 'a.json') },
  { op: 'upload refused with a file', reply: { ...refusedUpload, data: archived }, run: upload('log-archive', 'a.gz') },
];

/** The view fields a person saved. Everything else in an answer is the server's own. */
const SAVED = new Set(['context', 'target', 'page', 'chartOptions', 'layout', 'panels', 'tables', 'visibility']);
function answerObjects(value: unknown, path: Path = []): Path[] {
  if (typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((child, n) => answerObjects(child, [...path, n]));
  return [path, ...Object.entries(value).flatMap(([name, child]) => SAVED.has(name) ? [] : answerObjects(child, [...path, name]))];
}
const at = (root: unknown, path: Path): object => path.reduce<unknown>((node, step) => (node as Record<string | number, unknown>)[step], root) as object;
/** A copy of `root` with own properties set on the object at `path` (`__proto__` included, as `JSON.parse` would make it). */
function put(root: unknown, path: Path, added: Record<string, unknown>): unknown {
  const copy = structuredClone(root);
  for (const [name, value] of Object.entries(added)) Object.defineProperty(at(copy, path), name, { value, enumerable: true, configurable: true, writable: true });
  return copy;
}
const label = (path: Path) => path.join('.') || '(root)';
const sample = (op: string) => samples.find(item => item.op === op)!;

async function expectRefused(run: Sample['run'], reply: unknown) {
  const { client } = await connect(() => json(reply));
  const outcome = await run(client).catch((error: Error) => error.message);
  // Reads reject; a write whose answer cannot be read has an unknown effect.
  if (typeof outcome === 'string') expect(outcome).toBe('invalid_response');
  else expect(outcome).toEqual({ ok: false, reason: 'unavailable' });
}

describe('a key the server added to an answer (#3246)', () => {
  it.each(samples)('$op returns an answer without added keys as it came', async ({ schema, reply, data, run }) => {
    if (schema) expect(schema.safeParse(data ?? reply).success).toBe(true);
    const { client } = await connect(() => json(reply));
    expect(await run(client)).toStrictEqual(reply);
  });

  it.each(samples.flatMap(item => answerObjects(item.reply).map(path => ({ ...item, path, where: label(path) }))))('$op drops it at $where', async ({ reply, run, path }) => {
    const added = JSON.parse('{"extra":{"a":1},"__proto__":{"polluted":true},"constructor":1}') as Record<string, unknown>;
    const { client } = await connect(() => json(put(reply, path, added)));
    const result = await run(client);
    expect(result).toStrictEqual(reply);
    expect(Object.getPrototypeOf(at(result, path))).toBe(Object.prototype);
    for (const name of Object.keys(added)) expect(Object.hasOwn(at(result, path), name)).toBe(false);
  });

  it('leaves the parsed answer itself unchanged', () => {
    const reply = [{ ...entry, extra: 1 }, { ...denied, extra: 1 }];
    const before = structuredClone(reply);
    expect(responseGuards.list(reply)).toBe(true);
    expect(responseGuards.list.pick(reply)).toStrictEqual([entry, denied]);
    expect(reply).toStrictEqual(before);
  });

  it('keeps only the denied row when it carries the fields of a view', async () => {
    const { client } = await connect(() => json([{ ...menuView, ...entry, ...denied }]));
    expect(await client.store.list(key)).toStrictEqual([denied]);
  });

  it('drops a failure detail that address open does not declare', async () => {
    const { client } = await connect(() => json({ ok: false, reason: 'unavailable', detail: 'why' }));
    expect(await client.addressStates.open(id)).toStrictEqual({ ok: false, reason: 'unavailable' });
  });

  it('drops it from the field errors of a menu write and leaves the rest of that answer to the menu', async () => {
    const data = { id: 'a', own: { extra: 1 } };
    const { client } = await connect(() => json({ ...refusedUpload, data, message: 1, fieldErrors: [{ ...fileError, extra: 1 }] }));
    const { message: _message, ...expected } = { ...refusedUpload, data };
    expect(await client.adapter.menuAction!({ action: 'a', context: {}, input: {}, idempotencyKey: 'k' })).toStrictEqual(expected);
  });

  it('a view loaded with an unknown key can be saved again', async () => {
    const { client, sent } = await connect(call => json((call.body as { op: string }).op === 'get' ? { ...entry, view: { ...menuView, extra: 1 } } : ok(entry)));
    const loaded = await client.store.get('m1');
    if (!loaded || loaded.denied) throw new Error('expected a view');
    const { id: _id, ownerId: _owner, version: _version, updatedAt: _updated, visibility: _visibility, approval: _approval, approvalNote: _note, ...draft } = loaded.view;
    expect(await client.store.save(draft as never)).toStrictEqual(ok(entry));
    expect(sent()).toHaveLength(2);
  });
});

describe('what the client still refuses (#3246)', () => {
  const inView = (view: object, path: Path, added: Record<string, unknown> = { extra: 1 }) => [{ view: put(view, path, added), capabilities }];
  it.each<[string, object, Path, Record<string, unknown>?]>([
    ['context', menuView, ['context']],
    ['context.relativePeriod', conditionSet, ['context', 'relativePeriod']],
    ['target', customGroup, ['target']],
    ['page', menuView, ['page']],
    ['chartOptions (transient key)', menuView, ['chartOptions'], { hoverX: 1 }],
    ['layout (transient key)', menuView, ['layout'], { dockLeft: 1 }],
    ['panels', menuView, ['panels']],
    ['a panel instance', menuView, ['panels', 'instances', 0]],
    ['a panel source', menuView, ['panels', 'instances', 0, 'source']],
    ['a panel output', menuView, ['panels', 'instances', 0, 'outputs', 0]],
    ['a table', menuView, ['tables', 'list']],
    ['table groups', menuView, ['tables', 'list', 'groups']],
    ['a table group', menuView, ['tables', 'list', 'groups', 'items', 0]],
    ['visibility', menuView, ['visibility']],
    ['visibility of a custom group', customGroup, ['visibility']],
  ])('an unknown key inside a saved part: %s', async (_part, view, path, added) => {
    await expectRefused(sample('list').run, inView(view, path, added));
    if (view === menuView) await expectRefused(sample('save').run, ok(inView(view, path, added)[0]));
  });

  const manage = ok(group);
  it.each<[string, unknown, Path, Record<string, unknown>]>([
    ['list', [entry], [0, 'view'], { kind: 'new' }],
    ['list', [entry], [0, 'view'], { kind: 'constructor' }],
    ['list', [entry], [0, 'view'], { schemaVersion: 2 }],
    ['list', [entry], [0, 'view'], { approval: 'new' }],
    ['list', [entry], [0, 'view', 'visibility'], { kind: 'new' }],
    ['list', [entry], [0, 'view', 'panels'], { version: 2 }],
    ['list', [entry], [0], { denied: 'new' }],
    ['listMyMenus', [entry], [0], { denied: true }],
    ['listMyMenus', [entry], [0, 'view'], { kind: 'condition-set' }],
    ['listApprovalRequests', sample('listApprovalRequests').reply, [0, 'approvedCopy'], { kind: 'new' }],
    ['save', ok(entry), [], { ok: 'new' }],
    ['save', failure, [], { reason: 'new' }],
    ['createGroup', manage, ['value', 'group'], { kind: 'new' }],
    ['importLocal', imported, ['value', 'results', 0], { status: 'new' }],
    ['importLocal', imported, ['value', 'results', 2], { reason: 'new' }],
    ['importLocal', imported, ['value', 'defaults', 0, 'key'], { kind: 'new' }],
    ['share issue', failure, [], { reason: 'new' }],
    ['share open', { ok: false, reason: 'unavailable' }, [], { reason: 'conflict' }],
    ['address put', { ok: false, reason: 'conflict' }, [], { reason: 'forbidden' }],
    ['address open', { ok: false, reason: 'unavailable' }, [], { reason: 'new' }],
  ])('a new value of a known discriminator: %s %#', async (op, reply, path, changed) => {
    await expectRefused(sample(op).run, put(reply, path, changed));
  });

  it('an upload answer whose known key has a wrong value, added keys or not', async () => {
    const data = { ...archived, extra: 1, archiveEntries: [{ ...archived.archiveEntries[0], order: 2, extra: 1 }] };
    await expectRefused(sample('upload log-archive').run, { ...ACTION_OK, data });
    await expectRefused(sample('upload default').run, { ...ACTION_OK, data: archived });
  });

  it.each<[string, Record<string, unknown>]>([
    ['message', { message: 1 }],
    ['message', { message: null }],
    ['data', { data: 1 }],
    ['data', { data: { ...uploaded, size: '2' } }],
    ['fieldErrors', { fieldErrors: [{ path: 'file', code: 'x' }] }],
    ['version', { version: 1 }],
    ['replayed', { replayed: 'false' }],
  ])('an upload answer, stored, refused or busy, with a wrong %s: %j', async (field, wrong) => {
    const message = field === 'message' || field === 'data' ? 'invalid_response' : 'invalid_envelope';
    // A well-formed `error` with Retry-After carries `capacity`, so that reply shows a malformed one does not.
    for (const reply of [{ ...ACTION_OK, data: uploaded }, refusedUpload, { ...refusedUpload, outcome: 'error' }]) {
      const { client } = await connect(() => json({ ...reply, ...wrong }, { headers: { 'Content-Type': 'application/json', 'Retry-After': '5' } }));
      const answer = await client.adapter.uploadFile!({ file: new Blob(['ab']), name: 'a.json', idempotencyKey: 'k' });
      expect(answer).toMatchObject({ outcome: 'unknown', message });
      expect(answer).not.toHaveProperty('capacity');
    }
  });

  it('a failure detail of address put that is not a string', async () => {
    await expectRefused(sample('address put').run, { ...failure, detail: 123 });
  });

  it('a log archive over the entry limit, before it reads an entry', () => {
    const read = (count: number) => {
      let reads = 0;
      const entries = Array.from({ length: count }, (_, n) => ({ ...archived.archiveEntries[0], name: `${n}.log`, order: n + 1 }));
      const archiveEntries = new Proxy(entries, { get: (target, name) => {
        if (typeof name === 'string' && /^\d+$/.test(name)) reads += 1;
        return Reflect.get(target, name) as unknown;
      } });
      return { accepted: uploadedFile('log-archive')({ ...uploaded, archiveEntries }), reads };
    };
    expect(read(LOG_ARCHIVE_MAX_ENTRIES)).toEqual({ accepted: true, reads: expect.any(Number) });
    expect(read(LOG_ARCHIVE_MAX_ENTRIES).reads).toBeGreaterThanOrEqual(LOG_ARCHIVE_MAX_ENTRIES);
    expect(read(LOG_ARCHIVE_MAX_ENTRIES + 1)).toEqual({ accepted: false, reads: 0 });
  });
});
