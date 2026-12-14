// #3807 b (ADR-0182): person-attached log evidence files of a validation issue. Attach links the caller's data-file uploads
// under the issue comment right (`lifecycle.issue.contribute`) and writes one `attached` event per file; download is
// judged by the issue's own read right and writes one body-free `attachment_read` audit row; the activity read shows the
// attach events. Real `buildServer` over `menu-action` / `menu-query` / `GET /attachments/:id/download` against a real
// Postgres (throwaway DB only; app as platform_app, fixtures as platform_migrate). Needs migration 0156. Uploads are
// seeded rows plus bytes in a mock storage: the upload command has its own suites.

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { ValidationIssueActivityPage, ValidationIssueActivityParams } from '@ap/feature-shared';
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
import { afterLockWait } from '../../../test-support/lock-wait.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `att-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const BYTES = 'synthetic evidence';
const FILE_NAME = 'evidence.log';
const ISSUE_TABLES = ['validation_issue_attachment_event', 'validation_issue_transition', 'validation_issue_comment', 'validation_issue_number', 'validation_issue'];

interface Person { id: string; cookie: string; csrf: string }
interface Answer { outcome: string; data: unknown; fieldErrors?: { path: string[]; code: string }[] }
interface Reply { status: number; answer: Answer | null }

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue file evidence (#3807 b)', () => {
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
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  let viewer: Person;
  let roundId = '';
  let hiddenIssueId = '';
  let foreignIssueId = '';
  let otherWorkspace = '';
  let foreignActor = '';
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

  async function person(roleLevel: 'admin' | 'user' = 'user'): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel });
    people.push(id);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  async function act(name: string, input: Record<string, unknown>, who: Person = writer, idempotencyKey: string = randomUUID()): Promise<Reply> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { ...cookie(who), 'x-csrf-token': who.csrf },
      payload: { action: `logLifecycle.${name}`, context: {}, input, idempotencyKey },
    });
    return { status: res.statusCode, answer: res.statusCode === 200 ? res.json<Answer>() : null };
  }
  const attach = (issueId: string, attachmentIds: string[], who: Person = writer, idempotencyKey?: string) =>
    act('validationIssueAttachFiles', { issueId, attachmentIds }, who, idempotencyKey);
  async function activity(params: ValidationIssueActivityParams, who: Person = viewer): Promise<ValidationIssueActivityPage> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: cookie(who),
      payload: { endpoint: 'logLifecycle.validationIssueActivity', context: {}, params },
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<Answer>();
    expect(answer.outcome, res.body).toBe('ok');
    return defined(answer.data as ValidationIssueActivityPage | null);
  }
  const download = (id: string, who: Person = viewer) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: cookie(who) });

  /** An uploaded, still unlinked, hashed file of `by` with bytes in storage, stored by the `intake` profile (only `data-file` may become issue evidence). */
  async function upload(by: Person, intake: 'data-file' | 'default' = 'data-file'): Promise<string> {
    const id = randomUUID();
    const key = `${WORKSPACE}/${id}/${FILE_NAME}`;
    objects.set(key, Buffer.from(BYTES));
    await sql('insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, FILE_NAME, BYTES.length, 'text/plain', key, by.id, H('c'), intake]);
    attachments.push(id);
    return id;
  }
  /** Links a row directly (fixture only), for reader cases the attach action would refuse. */
  const linkRow = (id: string, kind: 'validation_issue' | 'validation_round', parentId: string) =>
    sql('update voc.voc_attachments set parent_kind = $2, parent_id = $3, linked_at = now() where id = $1', [id, kind, parentId]);
  const parentOf = async (id: string) => (await sql('select parent_kind, parent_id from voc.voc_attachments where id = $1', [id])).rows[0] as { parent_kind: string | null; parent_id: string | null };
  const eventsOf = async (attachmentIds: string[]) =>
    (await sql('select issue_id, attachment_id, action, reason, actor_id from log_lifecycle.validation_issue_attachment_event where attachment_id = any($1) order by created_at, id', [attachmentIds])).rows;
  const readAudits = async (id: string) => (await sql("select actor_id, subject_type, detail from core.audit_log where event_type = 'attachment_read' and subject_id = $1", [id])).rows;

  async function seedProject(workspace: string, owner: string, access: 'internal' | 'restricted'): Promise<{ projectId: string; roundId: string }> {
    const code = `${tag}-${models.length}`;
    const vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [workspace, `${code}-v`, owner])).rows[0]).id);
    vendors.push(vendorId);
    const modelId = String(defined((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$5,$5) returning id', [workspace, vendorId, code, access, owner])).rows[0]).id);
    models.push(modelId);
    const projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [workspace, modelId, owner])).rows[0]).id);
    projects.push(projectId);
    const sampleSet = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' });
    const round = String(defined((await sql("insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,1,'registered','open',$3,$4,$5,$5) returning id", [workspace, projectId, sampleSet, H('a'), owner])).rows[0]).id);
    return { projectId, roundId: round };
  }
  async function seedIssue(workspace: string, target: { projectId: string; roundId: string }, reporter: string): Promise<string> {
    const id = String(defined((await sql("insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id", [workspace, target.projectId, target.roundId, reporter])).rows[0]).id);
    issues.push(id);
    return id;
  }
  let visible: { projectId: string; roundId: string };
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
    visible = await seedProject(WORKSPACE, writer.id, 'internal');
    roundId = visible.roundId;
    hiddenIssueId = await seedIssue(WORKSPACE, await seedProject(WORKSPACE, writer.id, 'restricted'), writer.id);
    otherWorkspace = String(defined((await sql('insert into core.workspaces (name) values ($1) returning id', [`${tag}-ws`])).rows[0]).id);
    workspaces.push(otherWorkspace);
    foreignActor = (await insertActorRow(db, { workspaceId: otherWorkspace, externalId: `${tag}-foreign`, roleLevel: 'admin' })).id;
    people.push(foreignActor);
    foreignIssueId = await seedIssue(otherWorkspace, await seedProject(otherWorkspace, foreignActor, 'internal'), foreignActor);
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

  describe('attach', () => {
    it('links the caller’s data-file uploads and writes one attached event per file, audited by ids only', async () => {
      const issueId = await newIssue();
      const files = [await upload(writer), await upload(writer)];
      const reply = await attach(issueId, files);
      expect(reply.answer, JSON.stringify(reply)).toMatchObject({ outcome: 'ok', data: { id: issueId, issueId, count: 2 } });
      for (const id of files) expect(await parentOf(id)).toEqual({ parent_kind: 'validation_issue', parent_id: issueId });
      expect(await eventsOf(files)).toEqual(files.map(id => ({ issue_id: issueId, attachment_id: id, action: 'attached', reason: null, actor_id: writer.id })));
      const { rows } = await sql("select detail from core.audit_log where event_type = 'lifecycle.validation_issue.files_attached' and subject_id = $1", [issueId]);
      expect(rows).toEqual([{ detail: { attachmentIds: files } }]);
      expect(JSON.stringify(rows)).not.toContain(FILE_NAME);
    });

    it('audits the ids as stored when the caller spells them in uppercase', async () => {
      const issueId = await newIssue();
      const id = await upload(writer);
      const reply = await attach(issueId, [id.toUpperCase()]);
      expect(reply.answer, JSON.stringify(reply)).toMatchObject({ outcome: 'ok', data: { count: 1 } });
      expect(await eventsOf([id])).toEqual([{ issue_id: issueId, attachment_id: id, action: 'attached', reason: null, actor_id: writer.id }]);
      const { rows } = await sql("select detail from core.audit_log where event_type = 'lifecycle.validation_issue.files_attached' and subject_id = $1", [issueId]);
      expect(rows).toEqual([{ detail: { attachmentIds: [id] } }]);
    });

    it('is refused to a viewer without the issue comment right; nothing links', async () => {
      const issueId = await newIssue();
      const id = await upload(viewer);
      expect((await attach(issueId, [id], viewer)).answer?.outcome).toBe('forbidden');
      expect(await parentOf(id)).toEqual({ parent_kind: null, parent_id: null });
      expect(await eventsOf([id])).toEqual([]);
    });

    it.each([
      ['another workspace’s issue', () => foreignIssueId],
      ['an issue the caller cannot see', () => hiddenIssueId],
      ['an unknown issue', () => randomUUID()],
    ])('answers not_found in the action envelope for %s; nothing links', async (_label, target) => {
      const id = await upload(writer);
      const reply = await attach(target(), [id]);
      expect(reply, JSON.stringify(reply)).toMatchObject({ status: 200, answer: { outcome: 'not_found', data: null } });
      expect(await parentOf(id)).toEqual({ parent_kind: null, parent_id: null });
      expect(await eventsOf([id])).toEqual([]);
    });

    it('answers not_found on a resend of the same idempotency key after the issue becomes hidden following a successful link', async () => {
      const issueId = await seedIssue(WORKSPACE, await seedProject(WORKSPACE, writer.id, 'internal'), writer.id);
      const modelId = defined(models.at(-1));
      const id = await upload(writer);
      const key = randomUUID();
      const first = await attach(issueId, [id], writer, key);
      expect(first, JSON.stringify(first)).toMatchObject({ status: 200, answer: { outcome: 'ok', data: { id: issueId, issueId, count: 1 } } });

      await sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [modelId]);

      const resend = await attach(issueId, [id], writer, key);
      expect(resend, JSON.stringify(resend)).toMatchObject({ status: 200, answer: { outcome: 'not_found', data: null } });
      expect(await parentOf(id)).toEqual({ parent_kind: 'validation_issue', parent_id: issueId });
      expect(await eventsOf([id])).toHaveLength(1);
    });

    it('answers not_found when the issue becomes hidden while waiting for the project lock; nothing links', async () => {
      const target = await seedProject(WORKSPACE, writer.id, 'internal');
      const issueId = await seedIssue(WORKSPACE, target, writer.id);
      const modelId = defined(models.at(-1));
      const id = await upload(writer);
      const reply = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id = $1 for update', [target.projectId]],
        () => attach(issueId, [id]),
        () => sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [modelId]),
      );
      expect(reply, JSON.stringify(reply)).toMatchObject({ status: 200, answer: { outcome: 'not_found', data: null } });
      expect(await parentOf(id)).toEqual({ parent_kind: null, parent_id: null });
      expect(await eventsOf([id])).toEqual([]);
    });

    it.each([
      ['another actor’s upload', async () => upload(viewer)],
      ['an already linked upload', async () => {
        const id = await upload(writer);
        expect((await attach(await newIssue(), [id])).answer?.outcome).toBe('ok');
        return id;
      }],
      ['a hashed upload from the default intake', async () => upload(writer, 'default')],
      ['an unknown id', async () => randomUUID()],
    ])('refuses %s and rolls the whole call back', async (_label, bad) => {
      const issueId = await newIssue();
      const mine = await upload(writer);
      const refused = await bad();
      const reply = await attach(issueId, [mine, refused]);
      expect(reply.answer?.outcome).toBe('invalid');
      expect(fieldCodes(reply)).toEqual(['attachmentIds.1:invalid']);
      expect(await parentOf(mine)).toEqual({ parent_kind: null, parent_id: null });
      expect((await eventsOf([mine, refused])).filter(e => e.issue_id === issueId)).toEqual([]);
    });

    it.each([
      ['eleven ids', () => Array.from({ length: 11 }, () => randomUUID()), 'attachmentIds:too_many'],
      ['a duplicate id', () => { const id = randomUUID(); return [id, id]; }, 'attachmentIds:duplicate'],
      ['no id', () => [], 'attachmentIds:required'],
    ])('answers a field error for %s', async (_label, ids, code) => {
      expect(fieldCodes(await attach(await newIssue(), ids()))).toEqual([code]);
    });
  });

  describe('download', () => {
    it('lets any actor who can read the issue download, and writes exactly one body-free attachment_read row', async () => {
      const issueId = await newIssue();
      const id = await upload(writer);
      expect((await attach(issueId, [id])).answer?.outcome).toBe('ok');
      const res = await download(id, viewer);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.rawPayload.toString()).toBe(BYTES);
      const audits = await readAudits(id);
      expect(audits).toEqual([{ actor_id: viewer.id, subject_type: 'attachment', detail: { attachment_id: id, parent_kind: 'validation_issue', parent_id: issueId, via: 'download' } }]);
      expect(JSON.stringify(audits)).not.toContain(FILE_NAME);
      expect(JSON.stringify(audits)).not.toContain(BYTES);
    });

    it.each([
      ['another workspace’s issue', () => foreignIssueId],
      ['an issue the actor cannot see (model access)', () => hiddenIssueId],
      ['an unknown issue id', () => randomUUID()],
    ])('denies a file of %s and writes no read audit', async (_label, parent) => {
      const id = await upload(writer);
      await linkRow(id, 'validation_issue', parent());
      for (const who of [viewer, writer]) expect((await download(id, who)).statusCode).toBe(403);
      expect(await readAudits(id)).toEqual([]);
    });

    it('writes no attachment_read row for a round file or an unlinked upload', async () => {
      const roundFile = await upload(writer);
      await linkRow(roundFile, 'validation_round', roundId);
      expect((await download(roundFile, viewer)).statusCode).toBe(200);
      const unlinked = await upload(viewer);
      expect((await download(unlinked, viewer)).statusCode).toBe(200);
      expect([...await readAudits(roundFile), ...await readAudits(unlinked)]).toEqual([]);
    });

    it('fails the download when the read audit cannot be written', async () => {
      const issueId = await newIssue();
      const id = await upload(writer);
      expect((await attach(issueId, [id])).answer?.outcome).toBe('ok');
      const fn = `core.it3807b_fail_${tag.replace(/-/g, '_')}`;
      await sql(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'it3807b forced audit failure'; end $$`);
      await sql(`create trigger it3807b_fail_audit before insert on core.audit_log for each row when (new.event_type = 'attachment_read' and new.subject_id::text = '${id}') execute function ${fn}()`);
      try {
        const res = await download(id, viewer);
        expect(res.statusCode).toBeGreaterThanOrEqual(500);
        expect(res.rawPayload.toString()).not.toContain(BYTES);
      } finally {
        await sql('drop trigger if exists it3807b_fail_audit on core.audit_log');
        await sql(`drop function if exists ${fn}()`);
      }
      expect(await readAudits(id)).toEqual([]);
    });
  });

  describe('activity', () => {
    it('merges attach entries by time with transitions and comments, filters to them, and pages across kinds', async () => {
      const issueId = await newIssue();
      const transitionId = randomUUID();
      await sql("insert into log_lifecycle.validation_issue_transition (id,workspace_id,project_id,issue_id,actor_id,assignee_actor_id,seq,from_state,to_state,created_at) values ($1,$2,$3,$4,$5,$5,1,'reported','investigating',clock_timestamp())", [transitionId, WORKSPACE, visible.projectId, issueId, writer.id]);
      const files = [await upload(writer), await upload(writer)];
      expect((await attach(issueId, files)).answer?.outcome).toBe('ok');
      const comment = await act('validationIssueComment', { issueId, body: 'Synthetic comment' });
      const commentId = (comment.answer?.data as { id: string }).id;
      const events = (await sql('select id, attachment_id from log_lifecycle.validation_issue_attachment_event where issue_id = $1 order by created_at, id', [issueId])).rows as { id: string; attachment_id: string }[];
      expect(events.map(e => e.attachment_id).sort()).toEqual([...files].sort());

      const all = await activity({ issueId });
      expect(all.rows.map(row => [row.kind, row.id])).toEqual([['transition', transitionId], ...events.map(e => ['attachment', e.id]), ['comment', commentId]]);

      const only = await activity({ issueId, categories: ['attachment'] });
      expect(only.rows).toEqual(events.map(e => ({ kind: 'attachment', id: e.id, at: expect.any(String), actorId: writer.id, attachmentId: e.attachment_id, fileName: FILE_NAME, sizeBytes: BYTES.length, action: 'attached', reason: null })));
      expect(JSON.stringify(only)).not.toContain(WORKSPACE); // no storage key
      expect(JSON.stringify(only)).not.toContain(H('c')); // no hash

      const walked: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await activity({ issueId, limit: 1, ...(cursor ? { cursor } : {}) });
        walked.push(...page.rows.map(row => row.id));
        cursor = page.olderCursor;
      } while (cursor);
      expect(walked).toEqual([commentId, ...events.map(e => e.id).reverse(), transitionId]);
    });

    // #3807 decision (before node h): names can hold PII (ATT-04) and admin delete exists for wrongly uploaded or
    // sensitive files, so a file with a `deleted` event is named on none of its entries. No code writes `deleted` yet
    // (node h does): the fixture role inserts it, which the append-only trigger allows.
    it('names no file once its deletion is recorded, on both of its entries, and carries the deletion reason', async () => {
      const issueId = await newIssue();
      const gone = await upload(writer);
      const kept = await upload(writer);
      const goneName = 'synthetic-wrong-upload.log';
      const reason = 'Synthetic: uploaded to the wrong issue';
      await sql('update voc.voc_attachments set name = $2 where id = $1', [gone, goneName]);
      expect((await attach(issueId, [gone, kept])).answer?.outcome).toBe('ok');
      await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id, issue_id, attachment_id, action, reason, actor_id) values ($1,$2,$3,'deleted',$4,$5)", [WORKSPACE, issueId, gone, reason, admin.id]);
      await sql('update voc.voc_attachments set archived_at = now() where id = $1', [gone]);

      const { rows } = await activity({ issueId, categories: ['attachment'] });
      const entry = { kind: 'attachment', id: expect.any(String), at: expect.any(String), sizeBytes: BYTES.length };
      expect(rows.filter(row => row.kind === 'attachment' && row.attachmentId === gone)).toEqual([
        { ...entry, actorId: writer.id, attachmentId: gone, action: 'attached', fileName: null, reason: null },
        { ...entry, actorId: admin.id, attachmentId: gone, action: 'deleted', fileName: null, reason },
      ]);
      expect(rows.filter(row => row.kind === 'attachment' && row.attachmentId === kept)).toEqual([
        { ...entry, actorId: writer.id, attachmentId: kept, action: 'attached', fileName: FILE_NAME, reason: null },
      ]);
      expect(JSON.stringify(rows)).not.toContain(goneName);
    });

    it('hides the attach entries with the issue when the issue becomes invisible', async () => {
      const issueId = await seedIssue(WORKSPACE, await seedProject(WORKSPACE, writer.id, 'internal'), writer.id);
      expect((await attach(issueId, [await upload(writer)])).answer?.outcome).toBe('ok');
      expect((await activity({ issueId, categories: ['attachment'] })).rows).toHaveLength(1);
      await sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [models.at(-1)]);
      const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: cookie(viewer), payload: { endpoint: 'logLifecycle.validationIssueActivity', context: {}, params: { issueId, categories: ['attachment'] } } });
      expect(res.json<Answer>()).toMatchObject({ outcome: 'ok', data: null });
    });
  });

  describe('event table checks', () => {
    const insertEvent = (issueId: string, attachmentId: string, action: string, reason: string | null) =>
      sql('insert into log_lifecycle.validation_issue_attachment_event (workspace_id, issue_id, attachment_id, action, reason, actor_id) values ($1,$2,$3,$4,$5,$6)', [WORKSPACE, issueId, attachmentId, action, reason, writer.id]);

    it('refuses an attach with a reason, a delete without one, an empty or over-long reason and an unknown action', async () => {
      const issueId = await newIssue();
      const id = await upload(writer);
      for (const [action, reason] of [['attached', 'Synthetic reason'], ['deleted', null], ['deleted', ''], ['deleted', 'x'.repeat(501)], ['detached', null]] as const) {
        await expect(insertEvent(issueId, id, action, reason), `${action}/${String(reason?.length)}`).rejects.toMatchObject({ code: '23514' });
      }
    });

    it('refuses a second attached event for the same file and is append-only', async () => {
      const issueId = await newIssue();
      const id = await upload(writer);
      expect((await attach(issueId, [id])).answer?.outcome).toBe('ok');
      await expect(insertEvent(issueId, id, 'attached', null)).rejects.toMatchObject({ code: '23505' });
      await expect(db.pool.query("update log_lifecycle.validation_issue_attachment_event set action = 'deleted', reason = 'x' where attachment_id = $1", [id])).rejects.toMatchObject({ code: '42501' });
      await expect(sql('delete from log_lifecycle.validation_issue_attachment_event where attachment_id = $1', [id])).rejects.toMatchObject({ code: '23514' });
    });
  });
});
