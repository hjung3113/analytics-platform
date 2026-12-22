// #3808 f: 지식 Item files. Attach links the caller's data-file uploads under the Item write right (`knowledge.item.publish`)
// with concurrency `none` and writes one `attached` event per file; download is judged by the Item's own read right and
// writes one body-free `attachment_read` audit row; the activity read shows the attach events among comments,
// assessments and Revisions. Real `buildServer` over `menu-action` / `menu-query` / `GET /attachments/:id/download`
// against a real Postgres (throwaway DB only; app as platform_app, fixtures as platform_migrate). Needs migration 0159.
// Uploads are seeded rows plus bytes in a memory storage: the upload command has its own suites.

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { attachmentPreviewSchema } from '@ap/contract-schemas';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import type { StorageBackend } from '../../../lib/storage/index.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { SHIPPED_AUDIT_EVENTS } from '../../../test-support/shipped-audit-events.js';
import { createAttachmentsService } from '../../attachments/index.js';
import { createAuditService } from '../../core/audit/audit-service.js';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import { createCheckService, PLATFORM_CAPABILITY_REGISTRY } from '../../permissions/index.js';
import { knowledgeItemAttachmentParent } from '../attachment-parent.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { purgeUnlinkedAttachments } from '../../attachments/purge-unlinked-attachments.js';
import { whileVfLockHeld } from '../../log-lifecycle/__tests__/vf-test-locks.js';
import { allocateItemNo } from '../repositories/item-number.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(appUrl && migrateUrl && workspace);
const tag = `ki-files-${randomUUID().slice(0, 8)}`;
const HASH = 'c'.repeat(64);
const BYTES = 'synthetic rows';
const FILE_NAME = 'rows.tsv';

interface Person { id: string; cookie: string; csrf: string }
interface Answer<T = unknown> {
  outcome: string;
  version: string | null;
  data: T | null;
  fieldErrors: { path: string[]; code: string }[];
}
interface ActivityRow { id: string; kind: string; actorId: string; attachmentId?: string; fileName?: string; sizeBytes?: number; action?: string }

describe.skipIf(!runIntegration)('지식 Item files (#3808 f)', () => {
  const objects = new Map<string, Buffer>();
  const storage: StorageBackend = {
    async put(input) {
      objects.set(input.key, Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from([]));
      return { key: input.key };
    },
    async get(key) {
      const bytes = objects.get(key);
      if (!bytes) throw Object.assign(new Error('no such key'), { name: 'NoSuchKey' });
      return { stream: Readable.from(bytes), mimeType: 'text/plain', size: bytes.byteLength };
    },
    async delete(key) {
      objects.delete(key);
    },
    async exists(key) {
      return objects.has(key);
    },
  };

  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let reader: Person;
  let modelId = '';
  let otherWorkspace = '';
  let foreignActor = '';
  let foreignItem = '';
  const actors: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const fieldCodes = (answer: Answer) => (answer.fieldErrors ?? []).map((e) => `${e.path.join('.')}:${e.code}`);

  async function person(level: 'admin' | 'developer' | 'user'): Promise<Person> {
    const externalId = `${tag}-${actors.length}`;
    const { id } = await insertActorRow(runtime, { workspaceId: workspace, externalId, roleLevel: level });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return { id, cookie, csrf: res.json<{ csrfToken: string }>().csrfToken };
  }

  async function act<T = unknown>(who: Person, action: string, input: Record<string, unknown>, expectedVersion?: string, idempotencyKey = randomUUID()): Promise<Answer<T>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      payload: { action: `logKnowledge.${action}`, context: {}, input, expectedVersion, idempotencyKey },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  const attach = (itemId: string, attachmentIds: string[], who = admin) =>
    act<{ id: string; count: number }>(who, 'itemAttachFiles', { id: itemId, attachmentIds });

  async function activity(itemId: string, params: Record<string, unknown> = {}, who = reader): Promise<{ rows: ActivityRow[]; olderCursor?: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: who.cookie },
      payload: { endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId, ...params } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<Answer<{ rows: ActivityRow[]; olderCursor?: string }>>();
    expect(answer.outcome, res.body).toBe('ok');
    return defined(answer.data);
  }

  const download = (id: string, who = reader) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: { cookie: who.cookie } });

  /** An uploaded, still unlinked, hashed file of `by` with bytes in storage, stored by the `intake` profile. */
  async function upload(
    by: Person, intake: 'data-file' | 'default' = 'data-file',
    { name = FILE_NAME, bytes = BYTES, mimeType = 'text/plain' }: { name?: string; bytes?: string | Buffer; mimeType?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const key = `${workspace}/${id}/${name}`;
    const body = Buffer.from(bytes);
    objects.set(key, body);
    await sql(
      'insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, name, body.byteLength, mimeType, key, by.id, HASH, intake],
    );
    attachments.push(id);
    return id;
  }
  /** Links a row directly (fixture only), for reader cases the attach action would refuse. */
  const linkRow = (id: string, itemId: string) =>
    sql("update voc.voc_attachments set parent_kind = 'knowledge_item', parent_id = $2, linked_at = now() where id = $1", [id, itemId]);
  const parentOf = async (id: string) =>
    defined((await sql('select parent_kind, parent_id from voc.voc_attachments where id = $1', [id])).rows[0]) as { parent_kind: string | null; parent_id: string | null };
  const eventsOf = async (ids: string[]) =>
    (await sql('select item_id, attachment_id, action, actor_id from knowledge.item_attachment_event where attachment_id = any($1) order by created_at, id', [ids])).rows;
  const readAudits = async (id: string) =>
    (await sql("select actor_id, subject_type, detail from core.audit_log where event_type = 'attachment_read' and subject_id = $1", [id])).rows;

  async function seedItem(options: { archived?: boolean; restricted?: boolean; ws?: string; owner?: string; model?: string } = {}): Promise<string> {
    const ws = options.ws ?? workspace;
    const itemNo = await allocateItemNo(runtime.db, ws);
    const { rows } = await sql(`
      with item as (
        insert into knowledge.knowledge_item
          (workspace_id, item_no, owner_model_id, latest_revision_no, publication_state, access_mode, created_by, updated_by)
        values ($1, $2, $3, 1, $4, $5, $6, $6) returning id
      )
      insert into knowledge.knowledge_item_revision
        (workspace_id, item_id, revision_no, title, type_code, observation, published_by, published_at)
      select $1, id, 1, $7, 'anomaly', 'Original', $6, '2026-01-01T00:00:00Z' from item returning item_id as id
    `, [ws, itemNo, options.model ?? modelId, options.archived ? 'archived' : 'published', options.restricted ? 'restricted' : 'internal', options.owner ?? admin.id, tag]);
    return String(defined(rows[0]).id);
  }

  async function seedModel(ws: string, owner: string): Promise<string> {
    const { rows } = await sql(`
      with vendor as (
        insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
        values ($1, $2, $2, $2, $3, $3) returning id
      )
      insert into knowledge.equipment_model (workspace_id, code, code_key, name, vendor_id, created_by, updated_by)
      select $1, $2, $2, $2, id, $3, $3 from vendor returning id
    `, [ws, `${tag}-${ws.slice(0, 4)}`, owner]);
    return String(defined(rows[0]).id);
  }

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime, storage });
    await app.ready();
    await sql("delete from core.rate_limits where key like '127.0.0.%'");
    admin = await person('admin');
    reader = await person('user');
    modelId = await seedModel(workspace, admin.id);
    otherWorkspace = String(defined((await sql('insert into core.workspaces (name) values ($1) returning id', [`${tag}-ws`])).rows[0]).id);
    foreignActor = (await insertActorRow(runtime, { workspaceId: otherWorkspace, externalId: `${tag}-foreign`, roleLevel: 'admin' })).id;
    actors.push(foreignActor);
    foreignItem = await seedItem({ ws: otherWorkspace, owner: foreignActor, model: await seedModel(otherWorkspace, foreignActor) });
  }, 60_000);

  afterAll(async () => {
    if (migrate) {
      const owned = '(select id from knowledge.knowledge_item where created_by = any($1))';
      await sql(`delete from knowledge.item_attachment_event where item_id in ${owned}`, [actors]);
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table knowledge.item_comment_reference disable trigger item_comment_reference_append_only');
        await client.query('delete from knowledge.item_comment_reference where attachment_id = any($1)', [attachments]);
        await client.query('alter table knowledge.item_comment_reference enable trigger item_comment_reference_append_only');
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from core.api_tokens where actor_id = any($1)', [actors]);
      await sql('delete from voc.voc_attachments where id = any($1)', [attachments]);
      for (const table of ['item_comment', 'item_assessment_event', 'item_revision_evidence', 'knowledge_item_revision']) {
        await sql(`delete from knowledge.${table} where item_id in ${owned}`, [actors]);
      }
      await sql('delete from knowledge.knowledge_item where created_by = any($1)', [actors]);
      for (const table of ['equipment_model', 'vendor']) await sql(`delete from knowledge.${table} where created_by = any($1)`, [actors]);
      await sql('delete from knowledge.item_counter where workspace_id = $1', [otherWorkspace]);
      for (const table of ['core.idempotency_keys', 'core.audit_log', 'core.sessions']) {
        await sql(`delete from ${table} where actor_id = any($1)`, [actors]);
      }
      await sql('delete from core.actors where id = any($1)', [actors]);
      await sql('delete from core.workspaces where id = $1', [otherWorkspace]);
    }
    await app?.close();
    await runtime?.close();
    await migrate?.close();
  });

  describe('Item attachment preview', () => {
    const queryPreview = (itemId: string, attachmentId: string, params: Record<string, unknown> = {}, headers: Record<string, string> = { cookie: reader.cookie }) =>
      app.inject({
        method: 'POST', url: '/api/v1/menu-query', headers,
        payload: { endpoint: 'logKnowledge.itemAttachmentPreview', context: {}, params: { itemId, attachmentId, from: 1, limit: 1, ...params } },
      });

    const rawLogHeader = 'Equipment\tEvent\n';
    async function linkedPreviewFile(itemId: string) {
      const fileId = await upload(admin, 'data-file', {
        name: 'raw-log.txt', bytes: rawLogHeader + 'EQ-A01\tSTEP_IN\nEQ-A01\tSTEP_OUT\n',
      });
      await linkRow(fileId, itemId);
      return fileId;
    }

    it('lets a reader of an archived Item read and resume its active file, with one audit per requested window', async () => {
      const itemId = await seedItem({ archived: true });
      const fileId = await linkedPreviewFile(itemId);
      const answer = await queryPreview(itemId, fileId);
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toMatchObject({ outcome: 'ok' });
      const window = attachmentPreviewSchema.parse(answer.json().data);
      expect(window).toMatchObject({ attachmentId: fileId, sha256: HASH, delimiter: 'tab', rows: [{ row: 1, cells: ['Equipment', 'Event'] }], nextFrom: 2 });
      if (window.format !== 'text' || !window.resume || window.nextFrom === null) throw new Error('expected a text continuation');
      const get = storage.get.bind(storage);
      const storageRead = vi.spyOn(storage, 'get').mockImplementation(async (key, range, signal) => {
        const response = await get(key, range, signal);
        if (!range) return response;
        const bytes = defined(objects.get(key)).subarray(range.start, range.end === undefined ? undefined : range.end + 1);
        response.stream.destroy();
        return { ...response, stream: Readable.from(bytes), size: bytes.byteLength };
      });
      try {
        const resumed = await queryPreview(itemId, fileId, { from: window.nextFrom, resume: window.resume });
        expect(resumed.json()).toMatchObject({ outcome: 'ok', data: { rows: [{ row: 2, cells: ['EQ-A01', 'STEP_IN'] }] } });
        const offset = Buffer.byteLength(rawLogHeader);
        expect(storageRead.mock.calls.map(([, range]) => range)).toEqual([{ start: offset - 1, end: offset }, { start: offset }]);
      } finally {
        storageRead.mockRestore();
      }
      expect(await readAudits(fileId)).toEqual([1, 2].map(from => ({
        actor_id: reader.id, subject_type: 'attachment',
        detail: { attachment_id: fileId, parent_kind: 'knowledge_item', parent_id: itemId, via: 'preview', window: { from, limit: 1 } },
      })));
    });

    it('previews an Item XLSX with one pool connection and commits its audit before opening storage', async () => {
      const itemId = await seedItem();
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Evidence').getCell('A1').value = BYTES;
      const fileId = await upload(admin, 'data-file', {
        name: 'evidence.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      await linkRow(fileId, itemId);
      const window = { from: 1, limit: 1 };
      const audits = [{
        actor_id: reader.id, subject_type: 'attachment',
        detail: { attachment_id: fileId, parent_kind: 'knowledge_item', parent_id: itemId, via: 'preview', window },
      }];
      expect(await readAudits(fileId)).toEqual([]);
      const get = vi.fn<typeof storage.get>(async (...args) => {
        expect(await readAudits(fileId)).toEqual(audits);
        return storage.get(...args);
      });
      // A second checkout times out before the preview deadline.
      const singleDb = createDb(appUrl, { budgets: {
        poolMax: 1, acquireTimeoutMs: 1_000, statementTimeoutMs: 15_000,
        lockTimeoutMs: 5_000, idleInTransactionTimeoutMs: 30_000,
      } });
      let server: FastifyInstance | undefined;
      try {
        server = await buildServer({ config: loadConfig(), dbHandle: singleDb, storage: { ...storage, get } });
        const answer = await server.inject({
          method: 'POST', url: '/api/v1/menu-query', headers: { cookie: reader.cookie },
          payload: { endpoint: 'logKnowledge.itemAttachmentPreview', context: {}, params: { itemId, attachmentId: fileId, ...window } },
        });
        expect(answer.statusCode, answer.body).toBe(200);
        expect(answer.json()).toMatchObject({ outcome: 'ok' });
        expect(attachmentPreviewSchema.parse(answer.json().data)).toMatchObject({
          attachmentId: fileId, sha256: HASH, format: 'sheet', sheet: 'Evidence',
          rows: [{ row: 1, cells: [BYTES] }], nextFrom: null,
        });
        expect(get).toHaveBeenCalledOnce();
        expect(await readAudits(fileId)).toEqual(audits);
      } finally {
        await server?.close();
        await singleDb.close();
      }
    });

    it.each(['hidden Item', 'different Item', 'archived file'] as const)('answers a missing file for %s without a read audit', async target => {
      const itemId = await seedItem({ restricted: target === 'hidden Item' });
      const fileId = await linkedPreviewFile(itemId);
      if (target === 'archived file') await sql('update voc.voc_attachments set archived_at = now() where id = $1', [fileId]);
      const answer = await queryPreview(target === 'different Item' ? await seedItem() : itemId, fileId);
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
      expect(await readAudits(fileId)).toEqual([]);
    });

    it('requires a human session even for a workspace read API token', async () => {
      const itemId = await seedItem();
      const fileId = await linkedPreviewFile(itemId);
      const prefix = randomUUID().slice(0, 8);
      const token = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
      await sql(`insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by)
        values ($1,$2,'personal','fixture',$3,$4,ARRAY['workspace.read'],$2)`, [workspace, admin.id, prefix, hashToken(token)]);
      const answer = await queryPreview(itemId, fileId, {}, { authorization: `Bearer ${token}` });
      expect(answer.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(await readAudits(fileId)).toEqual([]);
    });
  });

  describe('attach', () => {
    it('links the caller’s data-file uploads with one attached event each, audited by ids only, without touching the Item version', async () => {
      const itemId = await seedItem();
      const projection = async () => (await runtime.pool.query(
        `select row_version, updated_at::text as updated_at, (select count(*)::int from knowledge.search_outbox where item_id = $1) as jobs
           from knowledge.knowledge_item where id = $1`, [itemId],
      )).rows[0];
      const before = await projection();
      const files = [await upload(admin), await upload(admin)];
      const answer = await attach(itemId, [defined(files[0]).toUpperCase(), defined(files[1])]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: 'ok', version: null, data: { id: itemId, count: 2 } });
      for (const id of files) expect(await parentOf(id)).toEqual({ parent_kind: 'knowledge_item', parent_id: itemId });
      expect(await eventsOf(files)).toEqual(files.map((id) => ({ item_id: itemId, attachment_id: id, action: 'attached', actor_id: admin.id })));
      expect(await projection()).toEqual(before);
      const { rows } = await sql("select detail from core.audit_log where event_type = 'knowledge.item.files_attached' and subject_id = $1", [itemId]);
      expect(rows).toEqual([{ detail: { attachmentIds: files } }]);
      expect(JSON.stringify(rows)).not.toContain(FILE_NAME);
    });

    it.each([false, true])('rechecks hook-less publish permission after the Item wait (hidden: %s)', async hidden => {
      const publisher = await person('developer');
      const itemId = await seedItem();
      const fileId = await upload(publisher);
      const key = randomUUID();
      const replay = () => act(publisher, 'itemAttachFiles', { id: itemId, attachmentIds: [fileId] }, undefined, key);
      const grant = await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'knowledge.item.publish',$3) returning id",
        [workspace, publisher.id, admin.id]);
      const grantId = defined(grant.rows[0]).id;
      try {
        expect(await replay()).toMatchObject({ outcome: 'ok' });
        await whileVfLockHeld(migrate.pool, ['select id from knowledge.knowledge_item where id = $1 for update', [itemId]], async lock => {
          const pending = replay();
          try {
            await lock.waitForBlocked(1);
            await sql('delete from permission.permission_grants where id = $1', [grantId]);
            if (hidden) await lock.client.query("update knowledge.knowledge_item set access_mode = 'restricted' where id = $1", [itemId]);
          } finally {
            await lock.commit();
          }
          expect(await pending).toMatchObject({ outcome: 'forbidden', data: null });
        });
      } finally {
        await sql('delete from permission.permission_grants where id = $1', [grantId]);
      }
    });

    it('is refused to a reader without knowledge.item.publish; nothing links', async () => {
      const itemId = await seedItem();
      const id = await upload(reader);
      expect((await attach(itemId, [id], reader)).outcome).toBe('forbidden');
      expect(await parentOf(id)).toEqual({ parent_kind: null, parent_id: null });
      expect(await eventsOf([id])).toEqual([]);
    });

    it.each([
      ['an archived Item', async () => seedItem({ archived: true }), 'id:archived'],
      ['an Item the caller cannot see', async () => seedItem({ restricted: true }), 'id:not_found'],
      ['another workspace’s Item', async () => foreignItem, 'id:not_found'],
      ['an unknown Item', async () => randomUUID(), 'id:not_found'],
    ])('refuses %s; nothing links', async (_label, target, code) => {
      const id = await upload(admin);
      const answer = await attach(await target(), [id]);
      expect(answer.outcome).toBe('invalid');
      expect(fieldCodes(answer)).toEqual([code]);
      expect(await parentOf(id)).toEqual({ parent_kind: null, parent_id: null });
      expect(await eventsOf([id])).toEqual([]);
    });

    it.each([
      ['another actor’s upload', async () => upload(reader)],
      ['an already linked upload', async () => {
        const id = await upload(admin);
        expect((await attach(await seedItem(), [id])).outcome).toBe('ok');
        return id;
      }],
      ['an upload from the default intake', async () => upload(admin, 'default')],
      ['an unknown id', async () => randomUUID()],
    ])('refuses %s and rolls the whole call back', async (_label, bad) => {
      const itemId = await seedItem();
      const mine = await upload(admin);
      const refused = await bad();
      const answer = await attach(itemId, [mine, refused]);
      expect(answer.outcome).toBe('invalid');
      expect(fieldCodes(answer)).toEqual(['attachmentIds.1:invalid']);
      expect(await parentOf(mine)).toEqual({ parent_kind: null, parent_id: null });
      expect((await eventsOf([mine, refused])).filter((event) => event.item_id === itemId)).toEqual([]);
      const { rows } = await sql("select id from core.audit_log where event_type = 'knowledge.item.files_attached' and subject_id = $1", [itemId]);
      expect(rows).toEqual([]);
    });

    it.each([
      ['eleven ids', () => Array.from({ length: 11 }, () => randomUUID()), 'attachmentIds:too_many'],
      ['a duplicate id', () => { const id = randomUUID(); return [id, id.toUpperCase()]; }, 'attachmentIds:duplicate'],
      ['no id', () => [], 'attachmentIds:required'],
    ])('answers a field error for %s', async (_label, ids, code) => {
      expect(fieldCodes(await attach(await seedItem(), ids()))).toEqual([code]);
    });
  });

  describe('administrator file delete (Q59)', () => {
    const reason = 'Uploaded to the wrong record';
    const remove = (id: string, attachmentId: string, note = reason, who = admin) =>
      act(who, 'itemDeleteFile', { id, attachmentId, reason: note });
    const rowOf = async (id: string) => (await sql(
      'select archived_at, erase_requested_at, bytes_erased_at, archived_by_actor_id from voc.voc_attachments where id = $1', [id],
    )).rows[0];
    const cite = (id: string, attachmentId: string) => act(reader, 'itemComment', {
      id, bodyRichContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reviewed these rows' }] }] },
      references: [{ attachmentId, sha256: HASH, sheet: null, rowFrom: 1, rowTo: 1, delimiter: 'none' }],
    });
    async function attached(itemId: string) {
      const id = await upload(admin);
      expect((await attach(itemId, [id])).outcome).toBe('ok');
      return id;
    }

    it('archives and requests erasure together, writes a filename-free audit and refuses repeat deletion', async () => {
      const item = await seedItem();
      const file = await attached(item);
      const response = await remove(item, file);
      expect(response).toMatchObject({ outcome: 'ok', version: null, data: { id: expect.any(String), itemId: item } });
      const row = defined(await rowOf(file));
      expect(row).toMatchObject({ archived_at: expect.any(Date), erase_requested_at: row.archived_at, archived_by_actor_id: admin.id, bytes_erased_at: null });
      const { rows } = await sql("select summary, detail from core.audit_log where event_type = 'knowledge.item.file_deleted' and subject_id = $1", [item]);
      expect(rows).toMatchObject([{ detail: { attachmentId: file, eventId: (response.data as { id: string }).id } }]);
      expect(JSON.stringify(rows)).not.toContain(FILE_NAME);
      expect(fieldCodes(await remove(item, file))).toEqual(['attachmentId:not_found']);
    });

    it('replays one file deletion while the Item is visible and refuses it once hidden', async () => {
      const item = await seedItem();
      const attachmentId = await attached(item);
      const key = randomUUID();
      const deleteFile = () => act(admin, 'itemDeleteFile', { id: item, attachmentId, reason }, undefined, key);
      const first = await deleteFile();
      expect(first).toMatchObject({ outcome: 'ok', replayed: false, data: { itemId: item } });
      expect(await deleteFile()).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
      await sql("update knowledge.knowledge_item set access_mode = 'restricted' where id = $1", [item]);
      expect(await deleteFile()).toMatchObject({ outcome: 'not_found', replayed: false, data: null });
      expect((await eventsOf([attachmentId])).filter(row => row.action === 'deleted')).toHaveLength(1);
      const { rows } = await sql("select id from core.audit_log where event_type = 'knowledge.item.file_deleted' and subject_id = $1", [item]);
      expect(rows).toHaveLength(1);
    });

    it.each([
      ['missing', undefined, 'malformed'],
      ['blank', '  ', 'required'],
      ['file name', 'Wrong ROWS.TSV was added', 'contains_file_name'],
      ['email', 'Notify reader@example.org', 'contains_email'],
    ])('refuses a reason with %s and leaves the file active', async (_label, value, code) => {
      const item = await seedItem();
      const file = await attached(item);
      const answer = await act(admin, 'itemDeleteFile', { id: item, attachmentId: file, reason: value });
      expect(fieldCodes(answer)).toEqual([`reason:${code}`]);
      expect(await rowOf(file)).toMatchObject({ archived_at: null, erase_requested_at: null });
    });

    it('refuses a non-admin and a personal token owned by an administrator', async () => {
      const item = await seedItem();
      const file = await attached(item);
      expect((await remove(item, file, reason, reader)).outcome).toBe('forbidden');
      const prefix = randomUUID().slice(0, 8);
      const token = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
      await sql(`insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by)
        values ($1,$2,'personal','fixture',$3,$4,ARRAY['workspace.read'],$2)`, [workspace, admin.id, prefix, hashToken(token)]);
      const response = await app.inject({
        method: 'POST', url: '/api/v1/menu-action', headers: { authorization: `Bearer ${token}` },
        payload: { action: 'logKnowledge.itemDeleteFile', context: {}, input: { id: item, attachmentId: file, reason }, idempotencyKey: randomUUID() },
      });
      expect(response.json()).toMatchObject({ outcome: 'forbidden' });
      expect(await rowOf(file)).toMatchObject({ archived_at: null });
    });

    it.each([
      ['hidden Item', () => seedItem({ restricted: true }), 'id:not_found'],
      ['another workspace', () => Promise.resolve(foreignItem), 'id:not_found'],
      ['another Item’s file', () => seedItem(), 'attachmentId:not_found'],
      ['archived Item', () => seedItem({ archived: true }), 'id:archived'],
    ])('refuses %s', async (_label, target, code) => {
      const file = await attached(await seedItem());
      expect(fieldCodes(await remove(await target(), file))).toEqual([code]);
      expect(await rowOf(file)).toMatchObject({ archived_at: null });
    });

    it('shows the reason in history and hides the file name from previous activity and citations', async () => {
      const item = await seedItem();
      const file = await attached(item);
      expect((await cite(item, file)).outcome).toBe('ok');
      expect((await remove(item, file)).outcome).toBe('ok');
      const { rows } = await activity(item);
      expect(rows.filter(row => row.kind === 'attachment')).toMatchObject([
        { attachmentId: file, action: 'attached', fileName: null, deleted: true, reason: null },
        { attachmentId: file, action: 'deleted', fileName: null, deleted: true, reason },
      ]);
      expect(rows.filter(row => row.kind === 'comment')).toMatchObject([{ references: [{ attachmentId: file, fileName: null, deleted: true }] }]);
      expect(JSON.stringify(rows)).not.toContain(FILE_NAME);
    });

    it('returns the same deletion event receipt on replay', async () => {
      const itemId = await seedItem();
      const attachmentId = await attached(itemId);
      const key = randomUUID();
      const removeFile = () => act(admin, 'itemDeleteFile', { id: itemId, attachmentId, reason }, undefined, key);
      const first = await removeFile();
      const { rows } = await sql(
        "select id from knowledge.item_attachment_event where item_id = $1 and attachment_id = $2 and action = 'deleted'",
        [itemId, attachmentId],
      );
      expect(rows).toHaveLength(1);
      const deleted = defined(rows[0]);
      const data = { id: deleted.id, itemId };
      expect(first).toMatchObject({ outcome: 'ok', version: null, replayed: false });
      expect(first.data).toEqual(data);
      const replayed = await removeFile();
      expect(replayed).toMatchObject({ outcome: 'ok', version: null, replayed: true });
      expect(replayed.data).toEqual(data);
    });

    it('hides an archived attachment even without a delete event', async () => {
      const item = await seedItem();
      const file = await attached(item);
      await sql('update voc.voc_attachments set archived_at = now() where id = $1', [file]);
      const { rows } = await activity(item, { categories: ['attachment'] });
      expect(rows).toMatchObject([{ attachmentId: file, action: 'attached', fileName: null, deleted: true }]);
    });

    it('refuses to carry the deleted attachment into a new Revision', async () => {
      const item = await seedItem();
      const file = await attached(item);
      const revise = (version: string) => act(admin, 'itemRevise', {
        id: item, typeCode: 'anomaly', title: 'Synthetic observations', observation: 'Reviewed rows', changeNote: 'Cite the measurement',
        evidence: [{ sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: file, contentHash: HASH }],
      }, version);
      expect(await revise('1')).toMatchObject({ outcome: 'ok', version: '2' });
      expect((await remove(item, file)).outcome).toBe('ok');
      expect(fieldCodes(await revise('2'))).toEqual(['evidence.0.sourceRef:attachment_not_on_item']);
    });

    it('refuses download and preview immediately and the purge job erases the bytes while retaining the row', async () => {
      const item = await seedItem();
      const file = await attached(item);
      const key = `${workspace}/${file}/${FILE_NAME}`;
      const checkService = createCheckService({ db: runtime.db, capabilities: PLATFORM_CAPABILITY_REGISTRY });
      const files = createAttachmentsService({
        db: runtime.db,
        storage,
        auditService: createAuditService(SHIPPED_AUDIT_EVENTS),
        idempotencyService: createIdempotencyService(),
        vocReadService: {
          async getVocDetail() { throw new Error('Item preview consulted VOC'); },
          async canReadConversationEntry() { throw new Error('Item preview consulted a VOC conversation'); },
        },
        parents: [knowledgeItemAttachmentParent({ db: runtime.db, checkService })],
      });
      const preview = () => files.previewAttachment({
        actor: { actor_id: reader.id, workspace_id: workspace, role_level: 'user' },
        parent: { kind: 'knowledge_item', id: item },
        request: { attachmentId: file, from: 1, limit: 1 },
      });
      expect((await download(file)).statusCode).toBe(200);
      expect(await preview()).toMatchObject({ ok: true, preview: { rows: [{ row: 1, cells: [BYTES] }] } });
      expect((await remove(item, file)).outcome).toBe('ok');
      expect((await download(file)).statusCode).toBe(404);
      expect(await preview()).toEqual({ ok: false, code: 'preview.not_found' });
      expect(objects.has(key)).toBe(true);
      await purgeUnlinkedAttachments({ pool: runtime.pool, storage });
      expect(objects.has(key)).toBe(false);
      expect(await rowOf(file)).toMatchObject({ bytes_erased_at: expect.any(Date) });
    });

    it('queues deletion ahead of a concurrent citing comment, which then sees the file as gone', async () => {
      const item = await seedItem();
      const file = await attached(item);
      // The delete takes the Item lock before reaching the held attachment row. The comment must then wait on the Item.
      await whileVfLockHeld(migrate.pool, ['select id from voc.voc_attachments where id = $1 for update', [file]], async (lock) => {
        const deletion = remove(item, file);
        let comment: ReturnType<typeof cite> | undefined;
        try {
          await lock.waitForBlocked(1);
          comment = cite(item, file);
          await lock.waitForBlocked(2);
        } finally {
          await lock.release();
          await Promise.allSettled([deletion, comment]);
        }
        expect((await deletion).outcome).toBe('ok');
        expect(fieldCodes(await defined(comment))).toEqual(['references.0.attachmentId:not_found']);
      });
    });
  });

  describe('download', () => {
    it('lets a reader of the Item (without the publish right) download, writing exactly one body-free attachment_read row', async () => {
      const itemId = await seedItem();
      const id = await upload(admin);
      expect((await attach(itemId, [id])).outcome).toBe('ok');
      const res = await download(id, reader);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.rawPayload.toString()).toBe(BYTES);
      const audits = await readAudits(id);
      expect(audits).toEqual([{ actor_id: reader.id, subject_type: 'attachment', detail: { attachment_id: id, parent_kind: 'knowledge_item', parent_id: itemId, via: 'download' } }]);
      expect(JSON.stringify(audits)).not.toContain(FILE_NAME);
      expect(JSON.stringify(audits)).not.toContain(BYTES);
    });

    it('keeps an archived Item’s files readable by its readers', async () => {
      const itemId = await seedItem({ archived: true });
      const id = await upload(admin);
      await linkRow(id, itemId);
      expect((await download(id, reader)).statusCode).toBe(200);
      expect(await readAudits(id)).toHaveLength(1);
    });

    it.each([
      ['another workspace’s Item', async () => foreignItem],
      ['an Item hidden by its access rule', async () => seedItem({ restricted: true })],
      ['an unknown Item id', async () => randomUUID()],
    ])('denies a file of %s and writes no read audit', async (_label, parent) => {
      const id = await upload(admin);
      await linkRow(id, await parent());
      for (const who of [reader, admin]) expect((await download(id, who)).statusCode).toBe(403);
      expect(await readAudits(id)).toEqual([]);
    });
  });

  describe('detail files (#3808 f2)', () => {
    interface DetailFile { id: string; fileName: string; sizeBytes: number; uploadedBy: string; uploadedAt: string }
    async function detail(itemId: string, who = reader) {
      const res = await app.inject({
        method: 'POST', url: '/api/v1/menu-query', headers: { cookie: who.cookie },
        payload: { endpoint: 'logKnowledge.itemDetail', context: {}, params: { itemId } },
      });
      expect(res.statusCode, res.body).toBe(200);
      const answer = res.json<Answer<{ files: DetailFile[]; archivedAttachmentIds: string[] }>>();
      expect(answer.outcome, res.body).toBe('ok');
      return defined(answer.data);
    }
    const detailFiles = async (itemId: string) => (await detail(itemId)).files;
    const linkedAt = async (ids: string[]) => new Map(
      ((await sql('select id, linked_at from voc.voc_attachments where id = any($1)', [ids])).rows as { id: string; linked_at: Date }[])
        .map((row) => [row.id, new Date(row.linked_at).toISOString()]),
    );

    it('lists the Item’s active files oldest first with name, size, uploader and link time, never a hash or key, nor another Item’s', async () => {
      const itemId = await seedItem();
      const files = [await upload(admin), await upload(admin)];
      for (const id of files) expect((await attach(itemId, [id])).outcome).toBe('ok');
      const gone = await upload(admin);
      expect((await attach(itemId, [gone])).outcome).toBe('ok');
      await sql('update voc.voc_attachments set archived_at = now() where id = $1', [gone]);
      expect((await attach(await seedItem(), [await upload(admin)])).outcome).toBe('ok');

      const listed = await detailFiles(itemId);
      const at = await linkedAt(files);
      expect(listed).toEqual(files.map((id) => ({ id, fileName: FILE_NAME, sizeBytes: BYTES.length, uploadedBy: admin.id, uploadedAt: at.get(id) })));
      expect(JSON.stringify(listed)).not.toContain(HASH);
      expect(JSON.stringify(listed)).not.toContain(workspace); // no storage key
    });

    it('lists only the archived attachment ids of the visible Item without disclosing their names', async () => {
      const itemId = await seedItem();
      const active = await upload(admin);
      const archived = await upload(admin);
      await linkRow(active, itemId);
      await linkRow(archived, itemId);
      const archivedName = 'archived-source.tsv';
      await sql('update voc.voc_attachments set archived_at = now(), name = $2 where id = $1', [archived, archivedName]);

      const read = await detail(itemId);
      expect(read.archivedAttachmentIds).toEqual([archived]);
      expect(read.files.map(file => file.id)).toEqual([active]);
      expect(JSON.stringify(read)).not.toContain(archivedName);
    });

    it('still lists an archived Item’s files, and none for an Item without a file', async () => {
      const itemId = await seedItem({ archived: true });
      const id = await upload(admin);
      await linkRow(id, itemId);
      expect((await detailFiles(itemId)).map((file) => file.id)).toEqual([id]);
      expect(await detailFiles(await seedItem())).toEqual([]);
    });
  });

  describe('activity', () => {
    it('merges attach entries by time with comments, assessments and Revisions, filters to them, and pages across kinds', async () => {
      const itemId = await seedItem();
      const files = [await upload(admin), await upload(admin)];
      expect((await act(admin, 'itemAssess', { id: itemId, dimension: 'verification', newState: 'observed', rationale: 'Reviewed rows' }, '1')).outcome).toBe('ok');
      expect((await attach(itemId, files)).outcome).toBe('ok');
      const comment = await act<{ commentId: string }>(reader, 'itemComment', {
        id: itemId, bodyRichContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See rows 42–44' }] }] },
      });
      expect(comment.outcome).toBe('ok');
      const events = (await sql('select id, attachment_id from knowledge.item_attachment_event where item_id = $1 order by created_at, id', [itemId])).rows as { id: string; attachment_id: string }[];
      expect(events.map((e) => e.attachment_id).sort()).toEqual([...files].sort());
      const attached = events.map((e) => `attachment:${e.id}`);

      const all = await activity(itemId);
      expect(all.rows.map((row) => row.kind)).toEqual(['revision', 'assessment', 'attachment', 'attachment', 'comment']);
      expect(all.rows.filter((row) => row.kind === 'attachment').map((row) => row.id)).toEqual(attached);

      const only = await activity(itemId, { categories: ['attachment'] });
      expect(only.rows).toEqual(events.map((e) => ({
        kind: 'attachment', id: `attachment:${e.id}`, at: expect.any(String), actorId: admin.id,
        attachmentId: e.attachment_id, fileName: FILE_NAME, sizeBytes: BYTES.length, action: 'attached',
      })));
      expect(JSON.stringify(only)).not.toContain(workspace); // no storage key
      expect(JSON.stringify(only)).not.toContain(HASH);

      const walked: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await activity(itemId, { limit: 2, ...(cursor ? { cursor } : {}) });
        walked.unshift(...page.rows.map((row) => row.id));
        cursor = page.olderCursor;
      } while (cursor);
      expect(walked).toEqual(all.rows.map((row) => row.id));
    });

    it('hides the attach entries with the Item when the Item becomes invisible', async () => {
      const itemId = await seedItem();
      expect((await attach(itemId, [await upload(admin)])).outcome).toBe('ok');
      expect((await activity(itemId, { categories: ['attachment'] })).rows).toHaveLength(1);
      await sql("update knowledge.knowledge_item set access_mode = 'restricted' where id = $1", [itemId]);
      const res = await app.inject({
        method: 'POST', url: '/api/v1/menu-query', headers: { cookie: reader.cookie },
        payload: { endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId, categories: ['attachment'] } },
      });
      expect(res.json<Answer>()).toMatchObject({ outcome: 'ok', data: null });
    });
  });

  describe('table checks', () => {
    const insertEvent = (itemId: string, attachmentId: string, action: string) =>
      sql('insert into knowledge.item_attachment_event (workspace_id, item_id, attachment_id, action, actor_id) values ($1,$2,$3,$4,$5)', [workspace, itemId, attachmentId, action, admin.id]);

    it('refuses a second attached event for the same file and an unknown action', async () => {
      const itemId = await seedItem();
      const id = await upload(admin);
      expect((await attach(itemId, [id])).outcome).toBe('ok');
      await expect(insertEvent(itemId, id, 'attached')).rejects.toMatchObject({ code: '23505' });
      await expect(insertEvent(itemId, await upload(admin), 'deleted')).rejects.toMatchObject({ code: '23514' });
    });

    it('gives the app role no UPDATE or DELETE on the event table', async () => {
      const itemId = await seedItem();
      const id = await upload(admin);
      expect((await attach(itemId, [id])).outcome).toBe('ok');
      await expect(runtime.pool.query("update knowledge.item_attachment_event set action = 'attached' where attachment_id = $1", [id])).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.pool.query('delete from knowledge.item_attachment_event where attachment_id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    });

    it('refuses a knowledge_item link without a parent id', async () => {
      const id = await upload(admin);
      await expect(sql("update voc.voc_attachments set parent_kind = 'knowledge_item' where id = $1", [id])).rejects.toMatchObject({ code: '23514' });
    });
  });
});
