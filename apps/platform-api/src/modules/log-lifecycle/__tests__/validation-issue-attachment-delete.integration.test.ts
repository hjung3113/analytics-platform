// #3807 h (ADR-0182): an admin deletes a person-attached file of a validation issue with a reason. One transaction under
// the issue's project lock archives the attachment row (and asks the purge to erase its bytes), writes one `deleted`
// event with the actor and reason and one body-free audit row; the file is then neither downloadable nor citable, the
// activity keeps the tombstone without the name, and the purge job deletes the object but keeps the row. Real
// `buildServer` over `menu-action` / `menu-query` / `GET /attachments/:id/download` against a real Postgres (throwaway DB
// only; app as platform_app, fixtures as platform_migrate). Needs migration 0161. Uploads are seeded rows
// plus bytes in a mock storage.

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { VALIDATION_ISSUE_FILE_DELETE_REASON_MAX, type ValidationIssueActivityPage } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import type { StorageBackend } from '../../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { purgeUnlinkedAttachments } from '../../attachments/purge-unlinked-attachments.js';
import { afterLockWait } from './vf-test-locks.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `del-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const BYTES = 'synthetic evidence';
const FILE_NAME = 'Evidence-Run7.log';
const REASON = 'Synthetic: uploaded to the wrong issue';
const DELETE_ACTION = 'validationIssueDeleteFile';
const ISSUE_TABLES = ['validation_issue_comment_reference', 'validation_issue_attachment_event', 'validation_issue_comment', 'validation_issue_number', 'validation_issue'];

interface Person { id: string; cookie: string; csrf: string }
interface Answer { outcome: string; data: unknown; message?: string; fieldErrors?: { path: string[]; code: string }[] }
interface Reply { status: number; answer: Answer | null }

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue file delete (#3807 h)', () => {
  const objects = new Map<string, Buffer>();
  const deletes: string[] = [];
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
      deletes.push(key);
      objects.delete(key);
    },
    async exists(key) {
      return objects.has(key);
    },
  };

  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  let viewer: Person;
  let visible: { projectId: string; roundId: string };
  let foreignIssueId = '';
  const people: string[] = [];
  const workspaces: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const projects: string[] = [];
  const issues: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const cookie = (who: Person) => ({ cookie: `${SESSION_COOKIE_NAME}=${who.cookie}` });
  const fieldCodes = (reply: Reply) => (reply.answer?.fieldErrors ?? []).map(e => `${e.path.join('.')}:${e.code}`);
  const notFound = (reply: Reply) => reply.status === 200 && reply.answer?.outcome === 'not_found' && reply.answer.data === null;

  async function person(roleLevel: 'admin' | 'user' = 'user', workspace = WORKSPACE): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id } = await insertActorRow(db, { workspaceId: workspace, externalId, roleLevel });
    people.push(id);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  async function act(name: string, input: Record<string, unknown>, who: Person, key = randomUUID()): Promise<Reply> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { ...cookie(who), 'x-csrf-token': who.csrf },
      payload: { action: `logLifecycle.${name}`, context: {}, input, idempotencyKey: key },
    });
    return { status: res.statusCode, answer: res.statusCode === 200 ? res.json<Answer>() : null };
  }
  const remove = (issueId: string, attachmentId: string, reason: string = REASON, who: Person = admin) => act(DELETE_ACTION, { issueId, attachmentId, reason }, who);
  async function activity(issueId: string, categories: readonly string[] = ['attachment']): Promise<ValidationIssueActivityPage> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: cookie(viewer),
      payload: { endpoint: 'logLifecycle.validationIssueActivity', context: {}, params: { issueId, categories } },
    });
    expect(res.statusCode, res.body).toBe(200);
    return defined(res.json<Answer>().data as ValidationIssueActivityPage | null);
  }
  const download = (id: string) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: cookie(viewer) });
  /** The issue's file preview (#3807 c1), which judges «active» by the row, as download does. */
  async function preview(issueId: string, attachmentId: string): Promise<Answer> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: cookie(viewer),
      payload: { endpoint: 'logLifecycle.issueAttachmentPreview', context: {}, params: { issueId, attachmentId, from: 1, limit: 10 } },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }

  const keyOf = (id: string) => `${WORKSPACE}/${id}/${FILE_NAME}`;
  /** A hashed data-file upload of the writer, still unlinked, with bytes in storage. */
  async function upload(): Promise<string> {
    const id = randomUUID();
    objects.set(keyOf(id), Buffer.from(BYTES));
    await sql("insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,$3,'text/plain',$4,$5,$6,'data-file')", [id, FILE_NAME, BYTES.length, keyOf(id), writer.id, H('c')]);
    attachments.push(id);
    return id;
  }
  /** An upload attached to the issue through the attach action. */
  async function attached(issueId: string): Promise<string> {
    const id = await upload();
    expect((await act('validationIssueAttachFiles', { issueId, attachmentIds: [id] }, writer)).answer?.outcome).toBe('ok');
    return id;
  }
  const rowOf = async (id: string) => defined((await sql('select archived_at is not null as archived, archived_by_actor_id, erase_requested_at is not null as erase_requested, bytes_erased_at is not null as bytes_erased from voc.voc_attachments where id = $1', [id])).rows[0]) as { archived: boolean; archived_by_actor_id: string | null; erase_requested: boolean; bytes_erased: boolean };
  const ACTIVE = { archived: false, archived_by_actor_id: null, erase_requested: false, bytes_erased: false };
  const deletedEvents = async (id: string) => (await sql("select id, issue_id, attachment_id, reason, actor_id from log_lifecycle.validation_issue_attachment_event where attachment_id = $1 and action = 'deleted'", [id])).rows;
  const deleteAudits = async (issueId: string) => (await sql("select actor_id, subject_type, detail from core.audit_log where event_type = 'lifecycle.validation_issue.file_deleted' and subject_id = $1", [issueId])).rows;

  async function seedProject(workspace: string, owner: string): Promise<{ projectId: string; roundId: string }> {
    const code = `${tag}-${models.length}`;
    const vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [workspace, `${code}-v`, owner])).rows[0]).id);
    vendors.push(vendorId);
    const modelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [workspace, vendorId, code, owner])).rows[0]).id);
    models.push(modelId);
    const projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [workspace, modelId, owner])).rows[0]).id);
    projects.push(projectId);
    const sampleSet = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' });
    const roundId = String(defined((await sql("insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,1,'registered','open',$3,$4,$5,$5) returning id", [workspace, projectId, sampleSet, H('a'), owner])).rows[0]).id);
    return { projectId, roundId };
  }
  async function seedIssue(workspace: string, target: { projectId: string; roundId: string }, reporter: string): Promise<string> {
    const id = String(defined((await sql("insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id", [workspace, target.projectId, target.roundId, reporter])).rows[0]).id);
    issues.push(id);
    return id;
  }
  const newIssue = () => seedIssue(WORKSPACE, visible, writer.id);

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db, storage });
    await app.ready();
    admin = await person('admin');
    writer = await person();
    viewer = await person();
    await sql("insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,'lifecycle.issue.contribute',$3)", [WORKSPACE, writer.id, admin.id]);
    visible = await seedProject(WORKSPACE, writer.id);
    const otherWorkspace = String(defined((await sql('insert into core.workspaces (name) values ($1) returning id', [`${tag}-ws`])).rows[0]).id);
    workspaces.push(otherWorkspace);
    const foreignActor = (await insertActorRow(db, { workspaceId: otherWorkspace, externalId: `${tag}-foreign`, roleLevel: 'admin' })).id;
    people.push(foreignActor);
    foreignIssueId = await seedIssue(otherWorkspace, await seedProject(otherWorkspace, foreignActor), foreignActor);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      for (const table of ISSUE_TABLES) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issues]);
        await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from voc.voc_attachments where id = any($1)', [attachments]);
      await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await client.query('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await client.query('delete from knowledge.equipment_model where id = any($1)', [models]);
      await client.query('delete from knowledge.vendor where id = any($1)', [vendors]);
      for (const [table, column] of [['permission.permission_grants', 'actor_id'], ['core.idempotency_keys', 'actor_id'], ['core.audit_log', 'actor_id'], ['core.sessions', 'actor_id'], ['core.actors', 'id']]) {
        await client.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
      await client.query('delete from log_lifecycle.validation_issue_counter where workspace_id = any($1)', [workspaces]);
      await client.query('delete from core.workspaces where id = any($1)', [workspaces]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await app?.close();
    await db?.close();
    await migrate.close();
  });

  describe('delete', () => {
    it('archives the row, writes one deleted event with actor and reason and one body-free audit row', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const key = randomUUID();
      const input = { issueId, attachmentId: id, reason: `  ${REASON}  ` };
      const reply = await act(DELETE_ACTION, input, admin, key);
      expect(reply.answer, JSON.stringify(reply)).toMatchObject({ outcome: 'ok', data: { issueId } });
      const events = await deletedEvents(id);
      expect(events).toEqual([{ id: expect.any(String), issue_id: issueId, attachment_id: id, reason: REASON, actor_id: admin.id }]);
      expect((reply.answer?.data as { id: string }).id).toBe(defined(events[0]).id);
      expect(reply.answer).toEqual({
        outcome: 'ok', data: { id: defined(events[0]).id, issueId }, version: null,
        fieldErrors: [], replayed: false, correlationId: expect.any(String),
      });
      const replay = await act(DELETE_ACTION, input, admin, key);
      expect(replay.answer).toEqual({ ...reply.answer, replayed: true, correlationId: expect.any(String) });
      expect(await rowOf(id)).toEqual({ archived: true, archived_by_actor_id: admin.id, erase_requested: true, bytes_erased: false });
      const audits = await deleteAudits(issueId);
      expect(audits).toEqual([{ actor_id: admin.id, subject_type: 'validation_issue', detail: { attachmentId: id, eventId: defined(events[0]).id } }]);
      expect(JSON.stringify(audits)).not.toContain(FILE_NAME);
      expect(JSON.stringify(audits)).not.toContain('Synthetic:');
      // The bytes stay until the purge job: never deleted inside the request.
      expect(deletes).not.toContain(keyOf(id));
    });

    it('accepts a reason at the bound the event table allows', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const reason = 'r'.repeat(VALIDATION_ISSUE_FILE_DELETE_REASON_MAX);
      expect((await remove(issueId, id, reason)).answer?.outcome).toBe('ok');
      expect((await deletedEvents(id)).map(e => e.reason)).toEqual([reason]);
    });

    it('refuses the uploader with the issue comment right and a plain viewer; nothing changes', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      for (const who of [writer, viewer]) expect((await remove(issueId, id, REASON, who)).answer?.outcome).toBe('forbidden');
      expect(await rowOf(id)).toEqual(ACTIVE);
      expect(await deletedEvents(id)).toEqual([]);
      expect(await deleteAudits(issueId)).toEqual([]);
    });

    it.each([
      ['a blank reason', '   ', 'reason:required'],
      ['a reason over the bound', 'r'.repeat(VALIDATION_ISSUE_FILE_DELETE_REASON_MAX + 1), 'reason:too_long'],
      ['a reason with the file name in another case', 'Removed evidence-run7.LOG, wrong issue', 'reason:contains_file_name'],
      ['a reason with the file name without its extension', 'Synthetic: EVIDENCE-RUN7 belongs elsewhere', 'reason:contains_file_name'],
      ['a reason with an e-mail address', 'Synthetic: asked by someone@example.com', 'reason:contains_email'],
      ['a reason holding a secret', 'Synthetic token: abc123', 'reason:secret_detected'],
    ])('answers a field error for %s; nothing changes', async (_label, reason, code) => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const reply = await remove(issueId, id, reason);
      expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('invalid');
      expect(fieldCodes(reply)).toEqual([code]);
      expect(await rowOf(id)).toEqual(ACTIVE);
      expect(await deletedEvents(id)).toEqual([]);
      expect(await deleteAudits(issueId)).toEqual([]);
    });

    it.each<[string, () => Promise<string>]>([
      ['an unknown file', async () => randomUUID()],
      ['another issue’s file', async () => attached(await newIssue())],
      ['an unlinked upload', async () => upload()],
    ])('answers not-found for %s and writes no event', async (_label, target) => {
      const issueId = await newIssue();
      const id = await target();
      expect(notFound(await remove(issueId, id))).toBe(true);
      expect(await deletedEvents(id)).toEqual([]);
      expect(await deleteAudits(issueId)).toEqual([]);
    });

    it('answers not-found for another workspace’s issue', async () => {
      const id = await upload();
      await sql("update voc.voc_attachments set parent_kind = 'validation_issue', parent_id = $2, linked_at = now() where id = $1", [id, foreignIssueId]);
      expect(notFound(await remove(foreignIssueId, id))).toBe(true);
      expect(await rowOf(id)).toEqual(ACTIVE);
      expect(await deletedEvents(id)).toEqual([]);
    });

    it('answers not-found to a second delete of the same file and writes no second event', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      expect((await remove(issueId, id)).answer?.outcome).toBe('ok');
      expect(notFound(await remove(issueId, id, 'Synthetic: second try'))).toBe(true);
      expect((await deletedEvents(id)).map(e => e.reason)).toEqual([REASON]);
      expect(await deleteAudits(issueId)).toHaveLength(1);
    });

    it('waits on the issue’s project lock, so it serialises with a citing comment (LLC-17)', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const reply = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id = $1 for update', [visible.projectId]],
        () => remove(issueId, id),
        async () => expect(await rowOf(id)).toEqual(ACTIVE),
      );
      expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('ok');
      expect(await rowOf(id)).toMatchObject({ archived: true, erase_requested: true });
    });
  });

  describe('after the delete', () => {
    it('treats an archived file as deleted even without a deletion event', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const reference = { attachmentId: id, sha256: H('c'), sheet: null, rowFrom: 1, rowTo: 1, delimiter: 'none' };
      const cite = (body: string) => act('validationIssueComment', { issueId, body, references: [reference] }, writer);
      expect((await cite('Synthetic comment before archive')).answer?.outcome).toBe('ok');

      await db.pool.query('update voc.voc_attachments set archived_at = now(), erase_requested_at = now() where id = $1', [id]);
      expect(await deletedEvents(id)).toEqual([]);

      const attachmentEntries = (await activity(issueId)).rows.filter(row => row.kind === 'attachment');
      expect(attachmentEntries).toEqual([
        expect.objectContaining({ attachmentId: id, action: 'attached', fileName: null }),
      ]);
      expect((await download(id)).statusCode).toBe(404);
      expect(await preview(issueId, id)).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
      const cited = (await activity(issueId, ['comment'])).rows.flatMap(row => row.kind === 'comment' ? row.references : []);
      expect(cited).toEqual([{ ...reference, deleted: true, fileName: null }]);
      expect(fieldCodes(await cite('Synthetic comment after archive'))).toEqual(['references.0.attachmentId:not_found']);

      expect(objects.has(keyOf(id))).toBe(true);
      await purgeUnlinkedAttachments({ pool: db.pool, storage });
      expect(objects.has(keyOf(id))).toBe(false);
      expect(await rowOf(id)).toMatchObject({ archived: true, erase_requested: true, bytes_erased: true });
    });

    it('refuses the download and the preview, keeps the tombstone without the name and refuses a new citation', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      expect((await download(id)).statusCode).toBe(200);
      expect(await preview(issueId, id)).toMatchObject({ outcome: 'ok', data: { rows: [{ row: 1, cells: [BYTES] }] } });
      expect((await remove(issueId, id)).answer?.outcome).toBe('ok');

      expect((await download(id)).statusCode).toBe(404);
      expect(await preview(issueId, id)).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });

      const { rows } = await activity(issueId);
      expect(rows.filter(row => row.kind === 'attachment' && row.attachmentId === id)).toEqual([
        { kind: 'attachment', id: expect.any(String), at: expect.any(String), actorId: writer.id, attachmentId: id, fileName: null, sizeBytes: BYTES.length, action: 'attached', reason: null },
        { kind: 'attachment', id: expect.any(String), at: expect.any(String), actorId: admin.id, attachmentId: id, fileName: null, sizeBytes: BYTES.length, action: 'deleted', reason: REASON },
      ]);
      expect(JSON.stringify(rows)).not.toContain(FILE_NAME);

      const cite = await act('validationIssueComment', { issueId, body: 'Synthetic comment', references: [{ attachmentId: id, sha256: H('c'), sheet: null, rowFrom: 1, rowTo: 2, delimiter: 'tab' }] }, writer);
      expect(fieldCodes(cite)).toEqual(['references.0.attachmentId:not_found']);
    });

    it('reads a citation made before the delete as deleted, without the name', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      const reference = { attachmentId: id, sha256: H('c'), sheet: null, rowFrom: 1, rowTo: 1, delimiter: 'none' };
      expect((await act('validationIssueComment', { issueId, body: 'Synthetic comment', references: [reference] }, writer)).answer?.outcome).toBe('ok');
      const cited = async () => (await activity(issueId, ['comment'])).rows.flatMap(row => (row.kind === 'comment' ? row.references : []));
      expect(await cited()).toEqual([{ ...reference, fileName: FILE_NAME, deleted: false }]);

      expect((await remove(issueId, id)).answer?.outcome).toBe('ok');

      expect(await cited()).toEqual([{ ...reference, fileName: null, deleted: true }]);
    });

    it('lets the purge job delete the object once and keep the row the tombstone points at', async () => {
      const issueId = await newIssue();
      const id = await attached(issueId);
      expect((await remove(issueId, id)).answer?.outcome).toBe('ok');

      await purgeUnlinkedAttachments({ pool: db.pool, storage });
      expect(objects.has(keyOf(id))).toBe(false);
      expect(await rowOf(id)).toEqual({ archived: true, archived_by_actor_id: admin.id, erase_requested: true, bytes_erased: true });
      expect((await activity(issueId)).rows.filter(row => row.kind === 'attachment' && row.attachmentId === id).map(row => row.kind === 'attachment' && row.action)).toEqual(['attached', 'deleted']);

      await purgeUnlinkedAttachments({ pool: db.pool, storage });
      expect(deletes.filter(key => key === keyOf(id))).toHaveLength(1);
    });
  });
});
