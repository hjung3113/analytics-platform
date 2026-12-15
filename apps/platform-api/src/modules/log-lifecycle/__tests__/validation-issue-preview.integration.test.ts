// #3807 c1: the `issueAttachmentPreview` menu read of a validation issue's file. A file is previewed only as a file of
// that issue (linked, not deleted, same workspace); the issue's read right judges it as download does, a hidden issue
// reading as a missing one (LLC-14); every preview first writes one body-free `attachment_read` row (ids,
// `via: preview`, the requested window) and no byte is read without it. Real `buildServer` over `menu-query` against a real Postgres (throwaway DB only; app as platform_app,
// fixtures as platform_migrate), bytes in the shared memory storage. Uploads are seeded rows: intake has its own suites.

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { attachmentPreviewSchema } from '@ap/contract-schemas';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import type { StorageReadRange } from '../../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { createPreviewResumeCodec } from '../../attachments/preview-resume.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { devLogExplorerServerOptions } from '../../../test-support/log-explorer-dev-assembly.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { createSyntheticScenario } from '../../log-explorer/adapters/synthetic/index.js';
import { sourceAssemblyFromEnv } from '../../log-explorer/source-assembly.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `prv-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const CELL_TEXT = 'synthetic-cell-text';
const CSV = `name,value\n${CELL_TEXT},1\nsynthetic-b,2\n`;
const ISSUE_TABLES = ['validation_issue_attachment_event', 'validation_issue_occurrence', 'validation_issue_transition', 'validation_issue_comment', 'validation_issue_number', 'validation_issue'];
const ENDPOINT = 'logLifecycle.issueAttachmentPreview';

interface Person { id: string; cookie: string; csrf: string }
interface Answer { outcome: string; data: unknown; message?: string }

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue file preview (#3807 c1)', () => {
  const storage = memoryStorage();
  const storageReads: Array<{ key: string; range: StorageReadRange | undefined }> = [];
  const read = storage.get.bind(storage);
  storage.get = async (key, range, signal) => {
    storageReads.push({ key, range });
    return read(key, range, signal);
  };

  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  let viewer: Person;
  let visible: { projectId: string; roundId: string };
  let hidden: { projectId: string; roundId: string };
  const people: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const software: string[] = [];
  const projects: string[] = [];
  const issues: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const cookie = (who: Person) => ({ cookie: `${SESSION_COOKIE_NAME}=${who.cookie}` });

  async function person(roleLevel: 'admin' | 'user' = 'user'): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel });
    people.push(id);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  async function menuQuery(server: FastifyInstance, endpoint: string, params: Record<string, unknown>, headers: Record<string, string> = cookie(viewer)): Promise<Answer> {
    const res = await server.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload: { endpoint, context: {}, params } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }
  const preview = (params: Record<string, unknown>, who: Person = viewer, server: FastifyInstance = app) =>
    menuQuery(server, ENDPOINT, params, cookie(who));
  const window = (issueId: string, attachmentId: string) => ({ issueId, attachmentId, from: 1, limit: 50 });
  const download = (id: string, who: Person = viewer) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: cookie(who) });
  const readAudits = async (id: string) => (await sql("select actor_id, subject_type, detail from core.audit_log where event_type = 'attachment_read' and subject_id = $1 order by created_at", [id])).rows;

  /** A hashed data-file upload of `by` with its bytes in storage, still unlinked. */
  async function upload(by: Person, name = 'evidence.csv', bytes: string | Buffer = CSV): Promise<string> {
    const id = randomUUID();
    const key = `${WORKSPACE}/${id}/${name}`;
    const mimeType = name.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv';
    const body = Buffer.from(bytes);
    await storage.put({ key, bytes: body, mimeType });
    await sql("insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,$3,$4,$5,$6,$7,'data-file')", [id, name, body.length, mimeType, key, by.id, H('c')]);
    attachments.push(id);
    return id;
  }
  /** Links an upload to an issue the way `validationIssueAttachFiles` does: the row's parent and one `attached` event (fixture role). */
  async function attach(issueId: string, attachmentId: string): Promise<void> {
    await sql("update voc.voc_attachments set parent_kind = 'validation_issue', parent_id = $2, linked_at = now() where id = $1", [attachmentId, issueId]);
    await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id, issue_id, attachment_id, action, actor_id) values ($1,$2,$3,'attached',$4)", [WORKSPACE, issueId, attachmentId, writer.id]);
  }
  async function seedProject(access: 'internal' | 'restricted', sampleSet = { files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' }): Promise<{ projectId: string; roundId: string }> {
    const code = `${tag}-${models.length}`;
    const vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [WORKSPACE, `${code}-v`, writer.id])).rows[0]).id);
    vendors.push(vendorId);
    const modelId = String(defined((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$5,$5) returning id', [WORKSPACE, vendorId, code, access, writer.id])).rows[0]).id);
    models.push(modelId);
    const projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [WORKSPACE, modelId, writer.id])).rows[0]).id);
    projects.push(projectId);
    const roundId = String(defined((await sql("insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,1,'registered','open',$3,$4,$5,$5) returning id", [WORKSPACE, projectId, JSON.stringify(sampleSet), H('a'), writer.id])).rows[0]).id);
    return { projectId, roundId };
  }
  async function seedIssue(target: { projectId: string; roundId: string }): Promise<string> {
    const id = String(defined((await sql("insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id", [WORKSPACE, target.projectId, target.roundId, writer.id])).rows[0]).id);
    issues.push(id);
    return id;
  }
  /** An issue with one linked csv. */
  async function issueWithFile(target = visible, name?: string): Promise<{ issueId: string; fileId: string }> {
    const issueId = await seedIssue(target);
    const fileId = await upload(writer, name);
    await attach(issueId, fileId);
    return { issueId, fileId };
  }

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
    storageReads.length = 0;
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
    visible = await seedProject('internal');
    hidden = await seedProject('restricted');
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      await client.query('alter table log_lifecycle.validation_issue_evidence_ref disable trigger validation_issue_evidence_ref_append_only');
      await client.query('delete from log_lifecycle.validation_issue_evidence_ref where occurrence_id in (select id from log_lifecycle.validation_issue_occurrence where issue_id = any($1))', [issues]);
      await client.query('alter table log_lifecycle.validation_issue_evidence_ref enable trigger validation_issue_evidence_ref_append_only');
      for (const table of ISSUE_TABLES) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issues]);
        await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from voc.voc_attachments where id = any($1)', [attachments]);
      await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await client.query('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await client.query('delete from knowledge.software_version where id = any($1)', [software]);
      await client.query('delete from knowledge.equipment_model where id = any($1)', [models]);
      await client.query('delete from knowledge.vendor where id = any($1)', [vendors]);
      await client.query('delete from core.api_tokens where actor_id = any($1)', [people]);
      await client.query("delete from core.rate_limits where route_group = 'explorer_usage' and key like any($1)", [people.map(id => `%${id}%`)]);
      for (const [table, column] of [['core.idempotency_keys', 'actor_id'], ['core.audit_log', 'actor_id'], ['permission.permission_grants', 'actor_id'], ['core.sessions', 'actor_id'], ['core.actors', 'id']]) {
        await client.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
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

  it('answers the window of a linked csv to any reader of the issue, in the contract’s shape', async () => {
    const { issueId, fileId } = await issueWithFile();
    const answer = await preview(window(issueId, fileId));
    expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
    const data = attachmentPreviewSchema.parse(answer.data);
    expect(data).toEqual({
      attachmentId: fileId, sha256: H('c'), format: 'text', encoding: 'utf-8', delimiter: 'comma', sheet: null, sheets: [],
      rows: [{ row: 1, cells: ['name', 'value'] }, { row: 2, cells: [CELL_TEXT, '1'] }, { row: 3, cells: ['synthetic-b', '2'] }],
      nextFrom: null, truncated: { columns: false, cells: false }, encodingReplaced: false,
    });
  });

  it('requires a login session to preview a validation issue attachment', async () => {
    const { issueId, fileId } = await issueWithFile();
    const params = window(issueId, fileId);
    const allowed = await preview(params);
    expect(allowed.outcome).toBe('ok');
    expect(attachmentPreviewSchema.parse(allowed.data).attachmentId).toBe(fileId);

    const issued = await app.inject({
      method: 'POST', url: '/api-tokens', headers: { ...cookie(viewer), 'x-csrf-token': viewer.csrf },
      payload: { name: `${tag}-preview-read`, scopes: ['workspace.read'] },
    });
    expect(issued.statusCode).toBe(201);
    const { token } = issued.json<{ token: string }>();
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: { authorization: `Bearer ${token}` },
      payload: { endpoint: ENDPOINT, context: {}, params },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<Answer>()).toMatchObject({ outcome: 'forbidden', data: null });
  });

  it('passes the text continuation through menu-query and audits the resumed window', async () => {
    const { issueId, fileId } = await issueWithFile();
    const params = { ...window(issueId, fileId), limit: 2 };
    const first = await preview(params);
    const data = attachmentPreviewSchema.parse(first.data);
    expect(data).toMatchObject({ format: 'text', nextFrom: 3, resume: expect.any(String) });
    if (data.format !== 'text' || !data.resume || data.nextFrom === null) throw new Error('expected a text continuation');

    const readsBeforeResume = storageReads.length;
    const resumed = await preview({ ...params, from: data.nextFrom, resume: data.resume });
    expect(resumed).toMatchObject({ outcome: 'ok', data: { rows: [{ row: 3, cells: ['synthetic-b', '2'] }], nextFrom: null } });
    const offset = Buffer.byteLength(`name,value\n${CELL_TEXT},1\n`);
    const key = `${WORKSPACE}/${fileId}/evidence.csv`;
    expect(storageReads.slice(readsBeforeResume)).toEqual([
      { key, range: { start: offset - 1, end: offset } },
      { key, range: { start: offset } },
    ]);
    expect((await readAudits(fileId)).map(audit => audit.detail.window)).toEqual([{ from: 1, limit: 2 }, { from: 3, limit: 2 }]);
  });

  it('signs the continuation with ATTACHMENT_PREVIEW_RESUME_KEY and never with the IdP client secret (rq16 Q64)', async () => {
    const { issueId, fileId } = await issueWithFile();
    const params = { ...window(issueId, fileId), limit: 2 };
    const file = { attachmentId: fileId, sha256: H('c'), size: Buffer.byteLength(CSV) };
    const idpSecret = 'synthetic-idp-client-secret-not-an-app-key';
    const resumeKey = 'synthetic-preview-resume-key-0123456789';
    const { ATTACHMENT_PREVIEW_RESUME_KEY: _fromEnvironment, ...base } = loadConfig();
    // The token a server assembled from this config hands out, read through its own menu-query.
    const continuation = async (config: ReturnType<typeof loadConfig>) => {
      const server = await buildServer({ config, dbHandle: db, storage });
      try {
        await server.ready();
        const data = attachmentPreviewSchema.parse((await preview(params, viewer, server)).data);
        if (data.format !== 'text' || !data.resume || data.nextFrom === null) throw new Error('expected a text continuation');
        return { from: data.nextFrom, resume: data.resume, delimiter: 'comma' as const };
      } finally {
        await server.close();
      }
    };

    const keyed = await continuation({ ...base, OIDC_CLIENT_SECRET: idpSecret, ATTACHMENT_PREVIEW_RESUME_KEY: resumeKey });
    expect(createPreviewResumeCodec(resumeKey).decode(file, keyed)).not.toBeNull();
    expect(createPreviewResumeCodec(idpSecret).decode(file, keyed)).toBeNull();
    const unkeyed = await continuation({ ...base, OIDC_CLIENT_SECRET: idpSecret });
    expect(createPreviewResumeCodec(idpSecret).decode(file, unkeyed)).toBeNull();
  });

  it('writes exactly one body-free attachment_read row per preview, with the window and before any byte is read', async () => {
    const { issueId, fileId } = await issueWithFile();
    expect(await readAudits(fileId)).toEqual([]);
    expect((await preview({ ...window(issueId, fileId), from: 2, limit: 1, delimiter: 'none' })).outcome).toBe('ok');
    expect((await preview(window(issueId, fileId), writer)).outcome).toBe('ok');
    const audits = await readAudits(fileId);
    expect(audits).toEqual([
      { actor_id: viewer.id, subject_type: 'attachment', detail: { attachment_id: fileId, parent_kind: 'validation_issue', parent_id: issueId, via: 'preview', window: { from: 2, limit: 1 } } },
      { actor_id: writer.id, subject_type: 'attachment', detail: { attachment_id: fileId, parent_kind: 'validation_issue', parent_id: issueId, via: 'preview', window: { from: 1, limit: 50 } } },
    ]);
    for (const text of [CELL_TEXT, 'evidence.csv', 'name,value']) expect(JSON.stringify(audits)).not.toContain(text);
  });

  it.each([
    ['a file linked to another issue', async () => ({ issueId: await seedIssue(visible), fileId: (await issueWithFile()).fileId })],
    ['an unlinked upload of the caller', async () => ({ issueId: (await issueWithFile()).issueId, fileId: await upload(viewer) })],
    ['an unknown file', async () => ({ issueId: (await issueWithFile()).issueId, fileId: randomUUID() })],
    ['a deleted file', async () => {
      const linked = await issueWithFile();
      await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id, issue_id, attachment_id, action, reason, actor_id) values ($1,$2,$3,'deleted','Synthetic: wrong file',$4)", [WORKSPACE, linked.issueId, linked.fileId, admin.id]);
      await sql('update voc.voc_attachments set archived_at = now() where id = $1', [linked.fileId]);
      return linked;
    }],
    ['a file of an unknown issue', async () => ({ issueId: randomUUID(), fileId: (await issueWithFile()).fileId })],
    // Fix round 1 (C5, ATT-05): the storage-key prefix is the workspace gate; the row is linked to a visible issue.
    ['a file whose storage key belongs to another workspace', async () => {
      const issueId = await seedIssue(visible);
      const fileId = randomUUID();
      const key = `${randomUUID()}/${fileId}/evidence.csv`;
      await storage.put({ key, bytes: Buffer.from(CSV), mimeType: 'text/csv' });
      await sql("insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,'evidence.csv',$2,'text/csv',$3,$4,$5,'data-file')", [fileId, CSV.length, key, writer.id, H('c')]);
      attachments.push(fileId);
      await attach(issueId, fileId);
      return { issueId, fileId };
    }],
  ])('answers not-found for %s, reads no byte and writes no audit', async (_label, target) => {
    const { issueId, fileId } = await target();
    expect(await preview(window(issueId, fileId))).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
    expect(storageReads).toEqual([]);
    expect(await readAudits(fileId)).toEqual([]);
  });

  // Fix round 1 (C2): a hidden issue is a missing one (LLC-14), so its file answers like an unknown id. Download keeps
  // its own 403 for the same file.
  it('answers a file of an issue the actor may not read like an unknown id, before any byte or audit', async () => {
    const { issueId, fileId } = await issueWithFile(hidden);
    expect(await preview(window(issueId, fileId))).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
    expect((await download(fileId)).statusCode).toBe(403);
    expect(storageReads).toEqual([]);
    expect(await readAudits(fileId)).toEqual([]);
  });

  it('keeps exact Round Source and linked Issue-file grants independent in one reader session (#4133 C1)', async () => {
    const { sampleSet } = createSyntheticScenario('typical');
    const file = defined(sampleSet.files.find(({ fileRef }) => fileRef === 'synthetic/a.log'));
    const evidence = { fileRef: file.fileRef, line: 3, fileSha256: file.sha256 };
    const sourceText = '합성 a line 3';
    const otherFile = defined(sampleSet.files.find(({ fileRef }) => fileRef === 'synthetic/b.log'));
    const wrongManifest = await seedProject('internal', { sourceOwner: sampleSet.sourceOwner, files: [{ ...otherFile, order: 1 }] });
    const { projectId } = wrongManifest;
    const softwareId = String(defined((await sql(
      `insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, created_by, updated_by)
       select workspace_id, model_id, '1.0', '1.0', 'Synthetic C1', $2, $2
       from log_lifecycle.development_project where id = $1 returning id`, [projectId, writer.id],
    )).rows[0]).id);
    software.push(softwareId);
    await sql("update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, row_version = row_version + 1 where id = $1", [wrongManifest.roundId, writer.id]);
    const addRound = async (seq: number) => String(defined((await sql(
      `insert into log_lifecycle.validation_round
       (workspace_id, project_id, seq, stage, status, closed_at, closed_by, sample_set, sample_manifest_digest, created_by, updated_by)
       values ($1,$2,$3,'registered','closed',now(),$5,$4::jsonb,$6,$5,$5) returning id`,
      [WORKSPACE, projectId, seq, JSON.stringify(sampleSet), writer.id, H('d')],
    )).rows[0]).id);
    // Restricting the Issue's first Round later leaves its occurrence Round and their project readable.
    await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [projectId, softwareId]);
    const firstRoundId = await addRound(2);
    await sql('update log_lifecycle.development_project set software_id = null, row_version = row_version + 1 where id = $1', [projectId]);
    const roundId = await addRound(3);
    const { issueId, fileId } = await issueWithFile({ projectId, roundId: firstRoundId });
    const occurrenceId = defined((await sql(
      `insert into log_lifecycle.validation_issue_occurrence (workspace_id, project_id, issue_id, round_id, linker_actor_id)
       values ($1,$2,$3,$4,$5) returning id`, [WORKSPACE, projectId, issueId, roundId, writer.id],
    )).rows[0]).id;
    await sql(
      `insert into log_lifecycle.validation_issue_evidence_ref (workspace_id, occurrence_id, file_ref, line, file_sha256, linker_actor_id)
       values ($1,$2,$3,$4,$5,$6)`, [WORKSPACE, occurrenceId, evidence.fileRef, evidence.line, evidence.fileSha256, writer.id],
    );
    await grantCapability(db, WORKSPACE, viewer.id, 'explorer.source.read', null, admin.id);

    const root = await mkdtemp(join(tmpdir(), 'w-4133-source-grants-'));
    const grantFile = join(root, 'grants.json');
    const writeGrant = (actorId: string) => writeFile(grantFile, JSON.stringify([{ workspaceId: WORKSPACE, actorId, sourceOwner: sampleSet.sourceOwner }]));
    const { sourceOwnerAccess } = sourceAssemblyFromEnv({
      LOG_EXPLORER_SOURCE_PROVIDER: 'directory',
      LOG_EXPLORER_SOURCE_ROOTS: JSON.stringify({ [sampleSet.sourceOwner]: root }),
      LOG_EXPLORER_SOURCE_GRANTS_FILE: grantFile,
    });
    const options = devLogExplorerServerOptions(sourceOwnerAccess, 'typical');
    const port = defined(options.sourceReadPort);
    const getWindow = vi.fn<typeof port.getWindow>((input, ctx) => port.getWindow(input, ctx));
    let server: FastifyInstance | undefined;
    try {
      await writeGrant(viewer.id);
      const readerServer = await buildServer({ config: loadConfig(), dbHandle: db, storage, logExplorer: { ...options, sourceReadPort: { ...port, getWindow } } });
      server = readerServer;
      const sourceParams = { roundId, sourceOwner: sampleSet.sourceOwner, fileRef: evidence.fileRef, line: evidence.line, before: 0, after: 0 };
      const previewParams = { ...window(issueId, fileId), from: 2 };
      const source = (params = sourceParams) => menuQuery(readerServer, 'logExplorer.window', params);
      const issue = () => menuQuery(readerServer, 'logLifecycle.validationIssueDetail', { issueId });
      const previewFile = () => preview(previewParams, viewer, readerServer);
      const allowedSource = { outcome: 'ok', data: { state: 'ok', reason: null, rows: [{ fileRef: evidence.fileRef, fileOrder: file.order, line: evidence.line, text: sourceText }] } };
      const absentSource = { outcome: 'ok', data: { state: 'source_absent', reason: 'source_missing', rows: [] } };
      const expectedPreview = { attachmentId: fileId, rows: [{ row: 2, cells: [CELL_TEXT, '1'] }, { row: 3, cells: ['synthetic-b', '2'] }], nextFrom: null };

      const linked = await issue();
      expect(linked).toMatchObject({ outcome: 'ok', data: {
        id: issueId, projectId, firstRoundId, occurrences: { rows: [{ id: occurrenceId, roundId, evidence: [evidence] }] },
      } });
      const exact = await source();
      expect(exact).toMatchObject(allowedSource);
      expect(getWindow).toHaveBeenCalledExactlyOnceWith(
        { sourceOwner: sampleSet.sourceOwner, fileRef: evidence.fileRef, line: evidence.line, before: 0, after: 0 },
        expect.objectContaining({ trustedSampleSet: sampleSet }),
      );
      const allowed = await previewFile();
      expect(allowed.outcome).toBe('ok');
      expect(attachmentPreviewSchema.parse(allowed.data)).toMatchObject(expectedPreview);
      const issued = await readerServer.inject({
        method: 'POST', url: '/api-tokens', headers: { ...cookie(viewer), 'x-csrf-token': viewer.csrf },
        payload: { name: `${tag}-c1-preview`, scopes: ['workspace.read'] },
      });
      expect(issued.statusCode).toBe(201);
      const tokenOnly = await menuQuery(readerServer, ENDPOINT, previewParams, {
        authorization: `Bearer ${issued.json<{ token: string }>().token}`,
      });
      expect(tokenOnly).toMatchObject({ outcome: 'forbidden', data: null });

      // Leave a grant for the same owner and workspace, assigned to a different actor.
      await writeGrant(writer.id);
      getWindow.mockClear();
      const sourceRefusal = await source();
      expect(sourceRefusal).toMatchObject({ outcome: 'ok', data: { state: 'permission_denied', reason: 'source_owner_not_granted', rows: [] } });
      expect(JSON.stringify(sourceRefusal)).not.toContain(sourceText);
      expect(getWindow).not.toHaveBeenCalled();
      const sourceAudit = (await sql(
        "select detail from core.audit_log where actor_id = $1 and event_type = 'explorer.source.read' and detail->>'result' = 'permission_denied'",
        [viewer.id],
      )).rows;
      expect(sourceAudit).toMatchObject([{ detail: { endpoint: 'window', sourceOwner: sampleSet.sourceOwner, rowCount: 0, bytes: 0, viaToken: false } }]);
      expect(JSON.stringify(sourceAudit)).not.toContain(sourceText);
      const previewAfterSourceRefusal = await previewFile();
      expect(previewAfterSourceRefusal.outcome).toBe('ok');
      expect(attachmentPreviewSchema.parse(previewAfterSourceRefusal.data)).toMatchObject(expectedPreview);

      await writeGrant(viewer.id);
      await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [softwareId]);
      const readsBefore = storageReads.length;
      const auditsBefore = await readAudits(fileId);
      const allowedAudit = {
        actor_id: viewer.id, subject_type: 'attachment',
        detail: { attachment_id: fileId, parent_kind: 'validation_issue', parent_id: issueId, via: 'preview', window: { from: previewParams.from, limit: previewParams.limit } },
      };
      expect(auditsBefore).toEqual([allowedAudit, allowedAudit]);
      expect(readsBefore).toBeGreaterThan(0);
      const issueRefusal = await previewFile();
      expect(issueRefusal).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
      expect(JSON.stringify(issueRefusal)).not.toContain(CELL_TEXT);
      const rejectedDownload = await readerServer.inject({ method: 'GET', url: `/attachments/${fileId}/download`, headers: cookie(viewer) });
      expect(rejectedDownload.statusCode).toBe(403);
      expect(rejectedDownload.body).not.toContain(CELL_TEXT);
      expect(storageReads.slice(readsBefore)).toEqual([]);
      const auditsAfter = await readAudits(fileId);
      expect(auditsAfter).toEqual(auditsBefore);
      const hiddenIssue = await issue();
      expect(hiddenIssue).toMatchObject({ outcome: 'ok', data: null });
      const sourceAfterIssueRefusal = await source();
      expect(sourceAfterIssueRefusal).toMatchObject(allowedSource);

      getWindow.mockClear();
      const controls = {
        wrongRound: await source({ ...sourceParams, roundId: randomUUID() }),
        hiddenRound: await source({ ...sourceParams, roundId: firstRoundId }),
        wrongManifest: await source({ ...sourceParams, roundId: wrongManifest.roundId }),
      };
      for (const answer of Object.values(controls)) {
        expect(answer).toMatchObject(absentSource);
        expect(JSON.stringify(answer)).not.toContain(sourceText);
      }
      expect(getWindow).not.toHaveBeenCalled();
    } finally {
      await server?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads an XLSX sheet through the menu after writing exactly one body-free audit row', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('First').getCell('A1').value = 'first';
    workbook.addWorksheet('Later').getCell('B7').value = CELL_TEXT;
    const issueId = await seedIssue(visible);
    const fileId = await upload(writer, 'evidence.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    await attach(issueId, fileId);
    const observedAudits: number[] = [];
    const get = storage.get.bind(storage);
    storage.get = async key => {
      observedAudits.push((await readAudits(fileId)).length);
      return get(key);
    };
    try {
      const answer = await preview({ ...window(issueId, fileId), sheet: 'Later', from: 4, limit: 1 });
      expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
      expect(attachmentPreviewSchema.parse(answer.data)).toMatchObject({
        format: 'sheet', sheet: 'Later', sheets: [{ name: 'First' }, { name: 'Later' }],
        rows: [{ row: 7, cells: ['', CELL_TEXT] }], nextFrom: null,
      });
      expect(observedAudits).toEqual([1]);
      expect(storageReads).toHaveLength(1);
      expect(await readAudits(fileId)).toEqual([
        { actor_id: viewer.id, subject_type: 'attachment', detail: { attachment_id: fileId, parent_kind: 'validation_issue', parent_id: issueId, via: 'preview', window: { from: 4, limit: 1 } } },
      ]);
    } finally {
      storage.get = get;
    }
  });

  it('previews an issue XLSX with one pool connection and commits its audit before opening storage', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Evidence').getCell('A1').value = CELL_TEXT;
    const issueId = await seedIssue(visible);
    const fileId = await upload(writer, 'evidence.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    await attach(issueId, fileId);
    const params = window(issueId, fileId);
    const audits = [{
      actor_id: viewer.id, subject_type: 'attachment',
      detail: { attachment_id: fileId, parent_kind: 'validation_issue', parent_id: issueId, via: 'preview', window: { from: params.from, limit: params.limit } },
    }];
    expect(await readAudits(fileId)).toEqual([]);
    const get = vi.fn<typeof storage.get>(async (...args) => {
      expect(await readAudits(fileId)).toEqual(audits);
      return storage.get(...args);
    });
    // A second checkout times out before the preview deadline.
    const singleDb = createDb(APP_URL, { budgets: {
      poolMax: 1, acquireTimeoutMs: 1_000, statementTimeoutMs: 15_000,
      lockTimeoutMs: 5_000, idleInTransactionTimeoutMs: 30_000,
    } });
    let server: FastifyInstance | undefined;
    try {
      server = await buildServer({ config: loadConfig(), dbHandle: singleDb, storage: { ...storage, get } });
      const answer = await preview(params, viewer, server);
      expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
      expect(attachmentPreviewSchema.parse(answer.data)).toMatchObject({
        attachmentId: fileId, sha256: H('c'), format: 'sheet', sheet: 'Evidence',
        rows: [{ row: 1, cells: [CELL_TEXT] }], nextFrom: null,
      });
      expect(get).toHaveBeenCalledOnce();
      expect(await readAudits(fileId)).toEqual(audits);
    } finally {
      await server?.close();
      await singleDb.close();
    }
  });

  it('fails the preview when the read audit cannot be written, and reads no byte', async () => {
    const { issueId, fileId } = await issueWithFile();
    const fn = `core.it3807c1_fail_${tag.replace(/-/g, '_')}`;
    await sql(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'it3807c1 forced audit failure'; end $$`);
    await sql(`create trigger it3807c1_fail_audit before insert on core.audit_log for each row when (new.event_type = 'attachment_read' and new.subject_id::text = '${fileId}') execute function ${fn}()`);
    try {
      const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: cookie(viewer), payload: { endpoint: ENDPOINT, context: {}, params: window(issueId, fileId) } });
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      expect(res.body).not.toContain(CELL_TEXT);
    } finally {
      await sql('drop trigger if exists it3807c1_fail_audit on core.audit_log');
      await sql(`drop function if exists ${fn}()`);
    }
    expect(storageReads).toEqual([]);
    expect(await readAudits(fileId)).toEqual([]);
  });

  it.each([
    ['an unknown key', { extra: 1 }],
    ['a window over 500 rows', { limit: 501 }],
    ['a row before the first', { from: 0 }],
    ['an unknown encoding', { encoding: 'euc-kr' }],
    ['a non-uuid file id', { attachmentId: 'not-a-uuid' }],
  ])('answers error for %s without reading anything', async (_label, override) => {
    const { issueId, fileId } = await issueWithFile();
    expect((await preview({ ...window(issueId, fileId), ...override })).outcome).toBe('error');
    expect(storageReads).toEqual([]);
    expect(await readAudits(fileId)).toEqual([]);
  });
});
