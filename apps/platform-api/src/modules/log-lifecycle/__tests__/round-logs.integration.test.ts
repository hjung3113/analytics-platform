import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

import { bootstrapHttpAdapter } from '@ap/http-adapter';
import { and, count, desc, eq, sql as query } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import FormData from 'form-data';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, dbOnClient, type DbHandle } from '../../../db/client.js';
import { developmentEvents } from '../../../db/schema/log-lifecycle.js';
import { hashToken } from '../../../lib/token-hash.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { loginAs } from '../../../test-support/auth.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { inspectLogArchive } from '../../attachments/log-archive.js';
import { PREVIEW_BUDGET_MS } from '../../attachments/preview-window.js';
import { zipFixture } from '../../attachments/__tests__/log-archive-fixture.js';
import { ref, visibleSoftwareSql } from '../../log-knowledge/index.js';
import { whileVfLockHeld } from './vf-test-locks.js';
import { runMockWorker, type MockClaimBody } from '../../../../../../tooling/scripts/validation-worker-mock.mjs';
import { listProjectEvents } from '../repositories/lifecycle-read.js';
import { projectVisibleSql, roundVisibleSql } from '../repositories/access-visibility.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const log = Buffer.from('first\r\nsecond\n');
// Distinct three-byte characters prevent the index tuple from fitting through compression.
const longEntryName = Array.from({ length: 983 }, (_, i) => String.fromCharCode(0x4e00 + (i * 4219) % 20_000)).join('') + '.log';
const workerEntryName = `path/#%${longEntryName.slice(8)}`;
// Generous bound for time-independent state/slot observations under CI load; a leaked slot never satisfies them.
const CONDITION_WAIT_MS = 5_000;

describe.skipIf(!appUrl || !migrateUrl || !workspace)('received Round logs over the HTTP adapter', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let adapter: Awaited<ReturnType<typeof bootstrapHttpAdapter>> & { kind: 'ready' };
  let actorId: string;
  let session: string;
  let deleteAdminId: string;
  const deleteAdminExternalId = randomUUID();
  let otherActorId: string;
  const otherActorExternalId = randomUUID();
  let modelId: string;
  let vendorId: string;
  const projects: string[] = [];
  const workerActors: string[] = [];
  const adminActors: string[] = [];
  const storage = memoryStorage();
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);
  const act = (action: string, input: Record<string, unknown>, expectedVersion?: string, key = randomUUID()) => adapter.adapter.menuAction({
    action: `logLifecycle.${action}`, context: {}, input, idempotencyKey: key,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const read = (endpoint: string, params: Record<string, unknown>) =>
    adapter.adapter.menuQuery({ endpoint: `logLifecycle.${endpoint}`, context: {}, params });
  const open = (projectId: string, ...attachmentIds: string[]) => act('roundOpen', { projectId, logUploads: { attachmentIds } });
  async function project() {
    const { rows } = await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [workspace, modelId, actorId]);
    const id = String(rows[0].id);
    projects.push(id);
    return id;
  }
  async function stage(name: string, bytes: Buffer, { uploader = actorId, prefix = workspace, profile = 'log-archive', archived = false, manifest = true, id = String(randomUUID()) } = {}) {
    const inspected = profile === 'log-archive' && manifest ? await inspectLogArchive(name, bytes) : null;
    if (inspected && !inspected.ok) throw new Error(inspected.reason);
    const key = `${prefix}/${id}/${name}`;
    storage.store.set(key, { bytes, mimeType: 'application/octet-stream' });
    await sql(`insert into voc.voc_attachments (id,name,size_bytes,mime_type,storage_key,uploaded_by_actor_id,intake_profile,sha256,archived_at,
        archive_entries,archive_entry_count,archive_inflated_bytes)
      values ($1,$2,$3,'application/octet-stream',$4,$5,$6,$7,case when $8 then now() end,$9::jsonb,$10,$11)`,
    [id, name, bytes.length, key, uploader, profile, hash(bytes), archived, inspected ? JSON.stringify(inspected.entries) : null,
      inspected?.entries.length ?? null, inspected?.entries.reduce((total, entry) => total + entry.inflatedBytes, 0) ?? null]);
    return id;
  }

  async function connectAsAdmin() {
    const externalId = randomUUID();
    actorId = (await insertActorRow(db, { workspaceId: workspace, externalId, roleLevel: 'admin' })).id;
    adminActors.push(actorId);
    session = await loginAs(app, externalId);
    const boot = await bootstrapHttpAdapter({
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('cookie', `${SESSION_COOKIE_NAME}=${session}`);
        const response = await app.inject({
          method: init?.method === 'POST' ? 'POST' : 'GET', url: String(url),
          headers: Object.fromEntries(headers), ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
        });
        return new Response(response.body, { status: response.statusCode });
      },
    });
    if (boot.kind !== 'ready') throw new Error(`adapter bootstrap: ${boot.kind}`);
    adapter = boot;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: db, storage });
    await connectAsAdmin();
    deleteAdminId = (await insertActorRow(db, { workspaceId: workspace, externalId: deleteAdminExternalId, roleLevel: 'admin' })).id;
    otherActorId = (await insertActorRow(db, { workspaceId: workspace, externalId: otherActorExternalId, roleLevel: 'user' })).id;
    vendorId = String((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [workspace, randomUUID(), actorId])).rows[0].id);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const actors = [...adminActors, otherActorId, deleteAdminId, ...workerActors].filter(Boolean);
      await migrate.db.transaction(async tx => {
        await tx.execute(query`alter table log_lifecycle.round_log_file_deletion disable trigger round_log_file_deletion_append_only`);
        await tx.execute(query`delete from log_lifecycle.round_log_file_deletion where round_id in
          (select id from log_lifecycle.validation_round where created_by = any(${query.param(actors)}::uuid[]))`);
        await tx.execute(query`alter table log_lifecycle.round_log_file_deletion enable trigger round_log_file_deletion_append_only`);
        await tx.execute(query`alter table log_lifecycle.round_log_file disable trigger round_log_file_append_only`);
        await tx.execute(query`delete from log_lifecycle.round_log_file where round_id in
          (select id from log_lifecycle.validation_round where created_by = any(${query.param(actors)}::uuid[]))`);
        await tx.execute(query`alter table log_lifecycle.round_log_file enable trigger round_log_file_append_only`);
        await tx.execute(query`alter table log_lifecycle.development_event disable trigger development_event_append_only`);
        await tx.execute(query`delete from log_lifecycle.development_event where actor_id = any(${query.param(actors)}::uuid[])`);
        await tx.execute(query`alter table log_lifecycle.development_event enable trigger development_event_append_only`);
      });
      await sql('delete from voc.voc_attachments where uploaded_by_actor_id = any($1)', [actors]);
      await sql('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.software_version where created_by = any($1)', [adminActors]);
      await sql('delete from knowledge.equipment_model where created_by = any($1)', [adminActors]);
      await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.audit_log where actor_id = any($1)', [actors]);
      await sql('delete from core.idempotency_keys where actor_id = any($1)', [actors]);
      await sql('delete from core.sessions where actor_id = any($1)', [actors]);
      await sql('delete from core.api_tokens where created_by = any($1)', [adminActors]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    } finally {
      await app?.close();
      await db?.close();
      await migrate.close();
    }
  });

  async function freshModel() {
    return String((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$4) returning id', [workspace, vendorId, randomUUID(), actorId])).rows[0].id);
  }

  async function freshProject() {
    modelId = await freshModel();
    return project();
  }

  it('returns and replays the exact receipt when opening a Round from a sample set', async () => {
    const projectId = await freshProject();
    const input = {
      projectId,
      sampleSet: { files: [{ fileRef: 'sample.log', order: 1, sha256: hash(log) }], sourceOwner: 'test-team' },
    };
    const key = randomUUID();
    const opened = await act('roundOpen', input, undefined, key);
    const { rows: [round] } = await sql('select id from log_lifecycle.validation_round where project_id = $1', [projectId]);
    const roundId = defined(round, 'sampled Round').id as string;
    const data = { roundId, seq: 1, version: '1' };
    expect(opened.data).toEqual(data);
    expect(opened).toMatchObject({ outcome: 'ok', version: null, replayed: false });
    const replay = await act('roundOpen', input, undefined, key);
    expect(replay.data).toEqual(data);
    expect(replay).toMatchObject({ outcome: 'ok', version: null, replayed: true });
    expect((await sql("select subject_id from core.audit_log where subject_id = $1 and event_type = 'lifecycle.round.opened'", [roundId])).rows)
      .toEqual([{ subject_id: roundId }]);
  });

  it('refuses the wizard Round after an Alpha move and leaves the staged log available', async () => {
    const created = await act('projectCreate', { modelId: await freshModel(), kind: 'new', ownerActorId: actorId, kickoff: { reason: 'Registration start' } });
    expect(created).toMatchObject({ outcome: 'ok', data: { version: '2' } });
    const { projectId, version } = created.data as { projectId: string; version: string };
    projects.push(projectId);
    const file = await stage('received.gz', gzipSync(log));
    expect(await act('projectSetStage', { id: projectId, toStage: 'alpha', reason: 'Advance to Alpha' }, version)).toMatchObject({ outcome: 'ok' });

    const key = randomUUID();
    expect(await act('roundOpen', { projectId, expectedStage: 'kickoff', logUploads: { attachmentIds: [file] } }, undefined, key))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedStage'], code: 'project_stage_changed' }] });
    await expectNoOpen(projectId, [file], key);
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({ data: { rows: [{ ok: true }] } });

    const ordinary = await open(projectId, file);
    expect(ordinary.outcome).toBe('ok');
    const { roundId } = ordinary.data as { roundId: string };
    expect(await read('roundDetail', { roundId })).toMatchObject({ data: { stage: 'alpha' } });
  });

  it('fences a numbered upload after another actor opens and closes its Round and replays a saved numbered receipt', async () => {
    const projectId = await freshProject();
    const file = await stage('held.gz', gzipSync(log));
    expect(await read('roundWorkspace', { projectId })).toMatchObject({ data: { project: { nextRoundSeq: 1 } } });

    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, deleteAdminExternalId)}`;
    const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    const csrf = boot.json<{ csrfToken: string }>().csrfToken;
    const otherAction = async (name: string, input: Record<string, unknown>, expectedVersion?: string) => (await app.inject({
      method: 'POST', url: '/api/v1/menu-action', headers: { cookie, 'x-csrf-token': csrf },
      payload: { action: `logLifecycle.${name}`, context: {}, input, idempotencyKey: randomUUID(),
        ...(expectedVersion === undefined ? {} : { expectedVersion }) },
    })).json();
    const competingFile = await stage('other.gz', gzipSync(log), { uploader: deleteAdminId });
    const competing = await otherAction('roundOpen', { projectId, logUploads: { attachmentIds: [competingFile] } });
    expect(competing).toMatchObject({ outcome: 'ok', data: { seq: 1 } });
    expect(await otherAction('roundClose', { id: competing.data.roundId }, competing.data.version)).toMatchObject({ outcome: 'ok' });

    const input = { projectId, expectedRoundSeq: 1, logUploads: { attachmentIds: [file] } };
    expect(await act('roundOpen', input)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedRoundSeq'], code: 'round_seq_changed' }] });
    expect(await read('roundWorkspace', { projectId })).toMatchObject({ data: { project: { openRound: null, nextRoundSeq: 2 } } });
    expect((await sql('select seq from log_lifecycle.validation_round where project_id = $1', [projectId])).rows).toEqual([{ seq: 1 }]);
    expect((await sql('select round_id from log_lifecycle.round_log_file where attachment_id = $1', [file])).rows).toEqual([]);
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({ data: { rows: [{ ok: true }] } });

    const updatedInput = { ...input, expectedRoundSeq: 2 };
    const key = randomUUID();
    const opened = await act('roundOpen', updatedInput, undefined, key);
    expect(opened).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
    const { roundId, version } = opened.data as { roundId: string; version: string };
    const { rows: [round] } = await sql('select round_id from log_lifecycle.round_log_file where attachment_id = $1', [file]);
    const data = { roundId: defined(round, 'linked Round log').round_id, seq: 2, version: '1' };
    expect(opened.data).toEqual(data);
    expect(opened).toMatchObject({ version: null, replayed: false });
    expect(await act('roundClose', { id: roundId }, version)).toMatchObject({ outcome: 'ok' });
    const replay = await act('roundOpen', updatedInput, undefined, key);
    expect(replay).toMatchObject({ outcome: 'ok', data: opened.data, replayed: true });
    expect(replay.data).toEqual(data);
    expect(replay.version).toBeNull();
  });

  it('resolves only a pinned entry and returns the window from its cited physical line through HTTP', async () => {
    const projectId = await freshProject();
    const file = await stage('received.zip', zipFixture([
      { name: 'other.txt', bytes: Buffer.from('other\n') },
      { name: 'path/event#2.log', bytes: Buffer.from('header\r\nfirst\tvalue\rsecond\tvalue\nlast') },
    ]));
    const { roundId } = (await open(projectId, file)).data as { roundId: string };
    const params = { roundId, fileRef: `${file}#path/event#2.log`, line: 2, limit: 2 };
    expect(await read('roundLogEntryPreview', params)).toMatchObject({
      outcome: 'ok', data: { fileRef: params.fileRef, lineCount: 4, rows: [
        { row: 2, cells: ['first', 'value'] }, { row: 3, cells: ['second', 'value'] },
      ], nextFrom: 4 },
    });
    expect(await read('roundLogEntryPreview', { ...params, fileRef: `${file}#missing.log` }))
      .toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
    expect(await read('roundLogEntryPreview', { ...params, line: 5 }))
      .toMatchObject({ outcome: 'error', data: null, message: 'preview.line_out_of_range' });
  });

  it('requires a login session to preview a Round log entry', async () => {
    const projectId = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const opened = await open(projectId, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    const params = { roundId, fileRef: `${file}#received.gz`, line: 1, limit: 1 };
    expect(await read('roundLogEntryPreview', params)).toMatchObject({
      outcome: 'ok', data: { rows: [{ row: 1, cells: ['first'] }] },
    });

    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(boot.statusCode).toBe(200);
    const issued = await app.inject({
      method: 'POST', url: '/api-tokens', headers: { cookie, 'x-csrf-token': boot.json<{ csrfToken: string }>().csrfToken },
      payload: { name: randomUUID(), scopes: ['workspace.read'] },
    });
    expect(issued.statusCode).toBe(201);
    const { token } = issued.json<{ token: string }>();
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: { authorization: `Bearer ${token}` },
      payload: { endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ outcome: 'forbidden', data: null });
  });

  it('commits exactly one preview audit before the storage get and conceals a revoked Round', async () => {
    const projectId = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const { roundId } = (await open(projectId, file)).data as { roundId: string };
    const params = { roundId, fileRef: `${file}#received.gz`, line: 2, limit: 500 };
    const reads = () => sql("select detail from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file]);
    const getObject = storage.get.bind(storage);
    const get = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
      expect((await reads()).rows).toEqual([{ detail: {
        attachment_id: file, parent_kind: 'validation_round_log', parent_id: roundId,
        via: 'preview', window: { from: 2, limit: 500 },
      } }]);
      return getObject(...args);
    });
    try {
      expect(await read('roundLogEntryPreview', { ...params, limit: 501 })).toMatchObject({ outcome: 'error', data: null });
      expect(get).not.toHaveBeenCalled();
      expect(await read('roundLogEntryPreview', params)).toMatchObject({
        outcome: 'ok', data: { rows: [{ row: 2, cells: ['second'] }], nextFrom: null },
      });
      expect(get).toHaveBeenCalledTimes(1);
      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
      for (const line of [2, 3]) {
        expect(await read('roundLogEntryPreview', { ...params, line })).toMatchObject({
          outcome: 'ok', data: null, message: 'preview.not_found',
        });
      }
      expect(get).toHaveBeenCalledTimes(1);
      expect((await reads()).rows).toHaveLength(1);
    } finally {
      get.mockRestore();
    }
  });

  it('previews a session Round log with one pool connection and commits its audit before opening storage', async () => {
    const file = await stage('received.gz', gzipSync(log));
    const { roundId } = (await open(await freshProject(), file)).data as { roundId: string };
    const fileRef = `${file}#received.gz`;
    const params = { roundId, fileRef, line: 2, limit: 1 };
    const readAudits = async () => (await sql(
      "select actor_id, subject_type, detail from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file],
    )).rows;
    const audits = [{
      actor_id: actorId, subject_type: 'attachment', detail: {
        attachment_id: file, parent_kind: 'validation_round_log', parent_id: roundId,
        via: 'preview', window: { from: params.line, limit: params.limit },
      },
    }];
    expect(await readAudits()).toEqual([]);
    const get = vi.fn<typeof storage.get>(async (...args) => {
      expect(await readAudits()).toEqual(audits);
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
        method: 'POST', url: '/api/v1/menu-query', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` },
        payload: { endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params },
      });
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toMatchObject({
        outcome: 'ok', data: { fileRef, rows: [{ row: 2, cells: ['second'] }], nextFrom: null },
      });
      expect(get).toHaveBeenCalledOnce();
      expect(await readAudits()).toEqual(audits);
    } finally {
      await server?.close();
      await singleDb.close();
    }
  });

  it('conceals a Round restricted while its entry preview is queued', async () => {
    const projectId = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const { roundId } = (await open(projectId, file)).data as { roundId: string };
    const params = { roundId, fileRef: `${file}#received.gz`, line: 2, limit: 1 };
    const inject = (fileRef = params.fileRef) => app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` },
      payload: { endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params: { ...params, fileRef } },
    }).then(response => {
      expect(response.statusCode).toBe(200);
      const { correlationId: _correlationId, ...envelope } = response.json();
      return envelope;
    });
    const missing = await inject(`${file}#missing.gz`);
    expect(missing).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
    let unblock!: () => void;
    const hold = new Promise<void>(resolve => { unblock = resolve; });
    const getObject = storage.get.bind(storage);
    const get = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
      await hold;
      return getObject(...args);
    });
    const active = [inject(), inject()];
    let queued: ReturnType<typeof inject> | undefined;
    try {
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: CONDITION_WAIT_MS });
      // The reader starts its deadline just before entering the occupied queue.
      const deadline = vi.spyOn(AbortSignal, 'timeout');
      try {
        queued = inject();
        await vi.waitFor(() => expect(deadline).toHaveBeenCalledWith(expect.any(Number)), { timeout: CONDITION_WAIT_MS });
      } finally {
        deadline.mockRestore();
      }
      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
      unblock();
      for (const result of await Promise.all(active)) expect(result).toMatchObject({ outcome: 'ok', data: { fileRef: params.fileRef } });
      expect(await queued).toEqual(missing);
      expect(get).toHaveBeenCalledTimes(2);
      expect((await sql("select id from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file])).rows)
        .toHaveLength(2);
    } finally {
      unblock();
      await Promise.allSettled([...active, queued]);
      get.mockRestore();
    }
  }, 20_000);

  it('uploads, pins, and previews a ZIP entry named with 987 supplementary characters', async () => {
    const projectId = await freshProject();
    const entryName = '😀'.repeat(987);
    const archive = zipFixture([{ name: entryName, bytes: log, flags: 0x800 }]);
    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    const csrf = boot.json<{ csrfToken: string }>().csrfToken;
    const form = new FormData();
    form.append('file', archive, { filename: 'received.zip', contentType: 'application/zip' });
    const response = await app.inject({
      method: 'POST', url: '/api/v1/platform/files/log-archive', payload: form.getBuffer(),
      headers: { ...form.getHeaders(), cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() },
    });
    const receipt = response.json();
    expect(receipt).toMatchObject({ outcome: 'ok', data: { archiveEntries: [{ name: entryName }] } });
    const file: string = receipt.data.id;
    const opened = await open(projectId, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    expect((await sql('select entry_name, char_length(entry_name) as length from log_lifecycle.round_log_file where round_id = $1', [roundId])).rows)
      .toEqual([{ entry_name: entryName, length: 987 }]);
    const fileRef = `${file}#${entryName}`;
    expect(await read('roundLogEntryPreview', { roundId, fileRef, line: 2, limit: 1 })).toMatchObject({
      outcome: 'ok', data: { fileRef, rows: [{ row: 2, cells: ['second'] }] },
    });
  });

  it('opens with inspected contents, links them, and records the event and audit', async () => {
    const id = await freshProject();
    const archive = zipFixture([{ name: 'z.txt', bytes: log }, { name: 'a.txt', bytes: log }]);
    const file = await stage('received.zip', archive);
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({
      outcome: 'ok', data: { rows: [{ ok: true, archiveSha256: hash(archive), entries: [
        { entryName: 'z.txt', order: 1, lineCount: 2 }, { entryName: 'a.txt', order: 2, lineCount: 2 },
      ] }] },
    });
    const opened = await open(id, file);
    expect(opened).toMatchObject({ outcome: 'ok', data: { seq: 1 } });
    const { roundId } = opened.data as { roundId: string };
    const files = ['a.txt', 'z.txt'];
    expect(await read('roundDetail', { roundId })).toMatchObject({
      data: { sampleSet: { sourceOwner: 'platform-attachment', files: files.map((name, index) => ({
        fileRef: `${file}#${name}`, order: index + 1, sha256: hash(log),
      })) } },
    });
    expect((await sql('select * from log_lifecycle.round_log_file where round_id = $1 order by entry_order', [roundId])).rows)
      .toMatchObject(files.map((name, index) => ({ attachment_id: file, entry_name: name, entry_order: index + 1,
        content_sha256: hash(log), line_count: 2, inflated_bytes: log.length })));
    expect((await sql('select parent_kind,parent_id from voc.voc_attachments where id = $1', [file])).rows)
      .toEqual([{ parent_kind: 'validation_round_log', parent_id: roundId }]);
    expect((await sql("select after from log_lifecycle.development_event where project_id = $1 and kind = 'round_logs_opened'", [id])).rows)
      .toEqual([{ after: { roundId, roundSeq: 1, fileCount: 2 } }]);
    expect((await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.round.opened'", [roundId])).rows)
      .toMatchObject([{ detail: { fileCount: 2, seq: 1 } }]);
  });

  it('lists the exact attached-log metadata in pinned order', async () => {
    const projectId = await freshProject();
    const file = await stage('received.zip', zipFixture([{ name: 'z.txt', bytes: log }, { name: 'a.txt', bytes: log }]));
    const opened = await open(projectId, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    const answer = await read('roundLogFiles', { roundId });
    expect(answer.outcome).toBe('ok');
    expect(answer.data).toEqual({
      roundId, seq: 1, rows: ['a.txt', 'z.txt'].map((entryName, index) => ({
        attachmentId: file, entryName, fileRef: `${file}#${entryName}`, order: index + 1,
        contentSha256: hash(log), lineCount: 2, byteCount: log.length, result: 'pending',
      })),
    });
  });

  it.each(['foreign', 'hidden', 'other uploader', 'wrong profile'] as const)('rolls back a batch containing a %s upload', async kind => {
    const id = await freshProject();
    const file = await stage('valid.gz', gzipSync(log));
    const bad = await stage('bad.gz', gzipSync(log), {
      ...(kind === 'foreign' ? { prefix: randomUUID() } : {}),
      ...(kind === 'hidden' ? { archived: true } : {}),
      ...(kind === 'other uploader' ? { uploader: otherActorId } : {}),
      ...(kind === 'wrong profile' ? { profile: 'default' } : {}),
    });
    const code = { foreign: 'not_found', hidden: 'not_found', 'other uploader': 'forbidden', 'wrong profile': 'wrong_profile' }[kind];
    expect(await open(id, file, bad)).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['logUploads', 'attachmentIds', '1'], code }],
    });
    expect((await sql('select id from log_lifecycle.validation_round where project_id = $1', [id])).rows).toEqual([]);
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({ data: { rows: [{ ok: true }] } });
  });

  function openWithKey(projectId: string, attachmentIds: string[], key: ReturnType<typeof randomUUID>, note?: string) {
    return act('roundOpen', { projectId, logUploads: { attachmentIds }, ...(note === undefined ? {} : { note }) }, undefined, key);
  }

  async function waitForBlock(blocker: PoolClient) {
    const { rows: [holder] } = await blocker.query<{ pid: number }>('select pg_backend_pid() as pid');
    await vi.waitFor(async () => {
      const { rows } = await sql('select exists(select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as waiting', [defined(holder, 'blocker backend').pid]);
      expect(rows[0].waiting).toBe(true);
    }, { timeout: 2_000 });
  }

  async function expectNoOpen(projectId: string, attachmentIds: string[], key: string) {
    const { rows } = await sql(`
      select
        exists(select from log_lifecycle.validation_round where project_id = $1) as round,
        exists(select from voc.voc_attachments where id = any($2::uuid[]) and parent_id is not null) as link,
        exists(select from log_lifecycle.round_log_file where attachment_id = any($2::uuid[])) as file,
        exists(select from log_lifecycle.development_event where project_id = $1 and kind = 'round_logs_opened') as event,
        exists(select from core.audit_log where event_type = 'lifecycle.round.opened' and detail->>'projectId' = $1::uuid::text) as audit,
        exists(select from core.idempotency_keys where actor_id = $3 and key = $4) as receipt
    `, [projectId, attachmentIds, actorId, key]);
    expect(rows).toEqual([{ round: false, link: false, file: false, event: false, audit: false, receipt: false }]);
  }

  it('persists the upload receipt manifest and digest, and writes no row for a refused archive', async () => {
    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    const csrf = boot.json<{ csrfToken: string }>().csrfToken;
    async function upload(bytes: Buffer) {
      const form = new FormData();
      form.append('file', bytes, { filename: 'receipt.gz', contentType: 'application/gzip' });
      return app.inject({
        method: 'POST', url: '/api/v1/platform/files/log-archive', payload: form.getBuffer(),
        headers: { ...form.getHeaders(), cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() },
      });
    }
    const archive = gzipSync(log);
    const receipt = (await upload(archive)).json();
    expect(receipt).toMatchObject({ outcome: 'ok', data: { sha256: hash(archive) } });
    expect((await sql('select archive_entries, sha256 from voc.voc_attachments where id = $1', [receipt.data.id])).rows)
      .toEqual([{ archive_entries: receipt.data.archiveEntries, sha256: receipt.data.sha256 }]);
    expect((await upload(gzipSync('binary\0'))).json()).toMatchObject({ outcome: 'invalid' });
    expect((await sql("select id from voc.voc_attachments where uploaded_by_actor_id = $1 and name = 'receipt.gz'", [actorId])).rows)
      .toEqual([{ id: receipt.data.id }]);
  });

  it('inspects and opens from DB metadata while storage reads fail', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const get = vi.spyOn(storage, 'get').mockRejectedValue(new Error('storage unavailable'));
    try {
      expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({
        outcome: 'ok', data: { rows: [{ attachmentId: file, ok: true }] },
      });
      expect(await open(id, file)).toMatchObject({ outcome: 'ok' });
      expect(get).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });

  it('refuses a visible closed project before waiting for any attachment lock', async () => {
    const id = await freshProject();
    await sql("update log_lifecycle.development_project set stage = 'cancelled', row_version = row_version + 1 where id = $1", [id]);
    const file = await stage('received.gz', gzipSync(log));
    const blocker = await migrate.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from voc.voc_attachments where id = $1 for no key update', [file]);
      expect(await open(id, file)).toMatchObject({
        outcome: 'invalid', fieldErrors: [{ path: ['projectId'], code: 'project_not_open' }],
      });
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
  }, 10_000);

  it('locks the project and smaller attachment UUID before waiting for the larger UUID', async () => {
    const projectId = await freshProject();
    const [small, large] = [randomUUID(), randomUUID()].sort() as [string, string];
    for (const id of [small, large]) await stage('received.gz', gzipSync(log), { id });
    const blocker = await migrate.pool.connect();
    let opened: ReturnType<typeof open> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select id from voc.voc_attachments where id = $1 for no key update', [large]);
      opened = open(projectId, large, small);
      await waitForBlock(blocker);
      await expect(sql('select id from log_lifecycle.development_project where id = $1 for no key update nowait', [projectId]))
        .rejects.toMatchObject({ code: '55P03' });
      await expect(sql('select id from voc.voc_attachments where id = $1 for no key update nowait', [small]))
        .rejects.toMatchObject({ code: '55P03' });
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await expect(opened).resolves.toMatchObject({ outcome: 'ok' });
    }
  }, 10_000);

  it('serializes concurrent opens by key and replays even after the archive is linked', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const key = randomUUID();
    const blocker = await migrate.pool.connect();
    const pending: ReturnType<typeof open>[] = [];
    try {
      await blocker.query('begin');
      await blocker.query('select id from voc.voc_attachments where id = $1 for no key update', [file]);
      pending.push(openWithKey(id, [file], key));
      await waitForBlock(blocker);
      pending.push(openWithKey(id, [file], key));
      await vi.waitFor(async () => {
        const { rows } = await sql(`select exists(
          select from pg_locks where locktype = 'advisory' and not granted
            and classid = (hashtext($1)::bigint & 4294967295)::oid
            and objid = (hashtext($2)::bigint & 4294967295)::oid and objsubid = 2
        ) as waiting`, [actorId, key]);
        expect(rows[0].waiting).toBe(true);
      }, { timeout: 2_000 });
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled(pending);
    }
    const [first, retry] = await Promise.all(pending);
    expect(first).toMatchObject({ outcome: 'ok', replayed: false });
    expect(retry).toMatchObject({ outcome: 'ok', replayed: true, data: defined(first, 'first open').data });
    expect(await openWithKey(id, [file], key, 'different')).toMatchObject({ outcome: 'error', message: 'idempotency_key_reuse' });
    expect((await sql('select id from log_lifecycle.validation_round where project_id = $1', [id])).rows).toHaveLength(1);
  }, 10_000);

  it('judges expiry after the attachment lock wait using the wall clock', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const blocker = await migrate.pool.connect();
    let opened: ReturnType<typeof open> | undefined;
    try {
      await sql("update voc.voc_attachments set created_at = clock_timestamp() - interval '23 hours 59 minutes 57 seconds' where id = $1", [file]);
      await blocker.query('begin');
      await blocker.query('select id from voc.voc_attachments where id = $1 for no key update', [file]);
      opened = open(id, file);
      await waitForBlock(blocker);
      const expiry = "select extract(epoch from created_at + interval '24 hours' - clock_timestamp())::float as remaining from voc.voc_attachments where id = $1";
      expect((await sql(expiry, [file])).rows[0].remaining).toBeGreaterThan(0);
      await sql("select pg_sleep(greatest(0, extract(epoch from created_at + interval '24 hours' - clock_timestamp()))) from voc.voc_attachments where id = $1", [file]);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await expect(opened).resolves.toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_found' }] });
    }
  }, 12_000);

  it('leaves no writes for a competing project when its shared archive is linked', async () => {
    const winnerId = await freshProject();
    const loserId = await freshProject();
    const [unique, shared] = [randomUUID(), randomUUID()].sort() as [string, string];
    for (const id of [unique, shared]) await stage('received.gz', gzipSync(log), { id });
    const key = randomUUID();
    const blocker = await migrate.pool.connect();
    const pending: ReturnType<typeof open>[] = [];
    try {
      await blocker.query('begin');
      await blocker.query('select id from voc.voc_attachments where id = $1 for no key update', [shared]);
      pending.push(open(winnerId, shared));
      await waitForBlock(blocker);
      pending.push(openWithKey(loserId, [unique, shared], key));
      await expect.poll(async () => {
        const { rows } = await db.pool.query(
          'select count(*)::int as waiting from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0 and query ilike $1',
          ['%voc.voc_attachments%'],
        );
        return rows[0].waiting;
      }, { timeout: CONDITION_WAIT_MS }).toBeGreaterThanOrEqual(2);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled(pending);
    }
    const [winner, loser] = await Promise.all(pending);
    expect(winner).toMatchObject({ outcome: 'ok' });
    expect(loser).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_unlinked' }] });
    await expectNoOpen(loserId, [unique], key);
  }, 10_000);

  it.each(['event', 'audit'] as const)('rolls back the Round, links, files and replay if the %s insert fails', async kind => {
    const projectId = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const key = randomUUID();
    const trigger = `round_test_${randomUUID().replaceAll('-', '')}`;
    const target = kind === 'event' ? 'log_lifecycle.development_event' : 'core.audit_log';
    const project = kind === 'event' ? 'new.project_id::text' : "new.detail->>'projectId'";
    await sql(`create function log_lifecycle.${trigger}() returns trigger language plpgsql as $$
      begin
        if (${project}) = '${projectId}' then raise exception 'test write failure'; end if;
        return new;
      end $$`);
    try {
      await sql(`create trigger ${trigger} before insert on ${target} for each row execute function log_lifecycle.${trigger}()`);
      // A 5xx leaves the write's effect unknown to the adapter (http-adapter actionCall); the rows below prove the rollback.
      expect(await openWithKey(projectId, [file], key)).toMatchObject({ outcome: 'unknown' });
      await expectNoOpen(projectId, [file], key);
    } finally {
      await sql(`drop trigger if exists ${trigger} on ${target}`);
      await sql(`drop function log_lifecycle.${trigger}()`);
    }
  });

  it('conceals the manifests of another uploader and another workspace during inspect', async () => {
    const { rows } = await sql('insert into core.workspaces (name) values ($1) returning id', [randomUUID()]);
    const foreignWorkspace = String(defined(rows[0]).id);
    const foreignExternalId = randomUUID();
    const foreign = await insertActorRow(db, { workspaceId: foreignWorkspace, externalId: foreignExternalId, roleLevel: 'admin' });
    const foreignApp = await buildServer({ config: { ...loadConfig(), WORKSPACE_ID: foreignWorkspace }, dbHandle: db, storage });
    try {
      const ownedArchive = zipFixture([{ name: 'owned.log', bytes: log }]);
      const ownedUpload = await stage('owned.zip', ownedArchive);
      const otherUpload = await stage('other-uploader.gz', gzipSync(log), { uploader: deleteAdminId });
      const foreignUpload = await stage('other-workspace.gz', gzipSync(log), { uploader: foreign.id, prefix: foreignWorkspace });
      async function inspectAs(server: FastifyInstance, externalId: string, attachmentId: string) {
        const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(server, externalId)}`;
        const response = await server.inject({
          method: 'POST', url: '/api/v1/menu-query', headers: { cookie },
          payload: { endpoint: 'logLifecycle.roundLogInspect', context: {}, params: { attachmentIds: [attachmentId] } },
        });
        expect(response.statusCode).toBe(200);
        return response.json<unknown>();
      }
      expect(await inspectAs(app, deleteAdminExternalId, otherUpload)).toMatchObject({
        outcome: 'ok', data: { rows: [{ attachmentId: otherUpload, ok: true, fileName: 'other-uploader.gz', entries: [expect.any(Object)] }] },
      });
      expect(await inspectAs(foreignApp, foreignExternalId, foreignUpload)).toMatchObject({
        outcome: 'ok', data: { rows: [{ attachmentId: foreignUpload, ok: true, fileName: 'other-workspace.gz', entries: [expect.any(Object)] }] },
      });
      expect(await read('roundLogInspect', { attachmentIds: [otherUpload, foreignUpload, ownedUpload] })).toMatchObject({
        outcome: 'ok', data: { rows: [
          { attachmentId: otherUpload, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null, error: { code: 'forbidden' } },
          { attachmentId: foreignUpload, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null, error: { code: 'not_found' } },
          {
            attachmentId: ownedUpload, ok: true, fileName: 'owned.zip', archiveSha256: hash(ownedArchive),
            entries: [{ entryName: 'owned.log', contentSha256: hash(log), order: 1, lineCount: 2, byteCount: log.length }],
            totals: { files: 1, bytes: ownedArchive.length, inflatedBytes: log.length }, error: null,
          },
        ] },
      });
    } finally {
      await foreignApp.close();
      await sql('delete from voc.voc_attachments where uploaded_by_actor_id = $1', [foreign.id]);
      await sql('delete from core.audit_log where actor_id = $1', [foreign.id]);
      await sql('delete from core.sessions where actor_id = $1', [foreign.id]);
      await sql('delete from core.actors where id = $1', [foreign.id]);
      await sql('delete from core.workspaces where id = $1', [foreignWorkspace]);
    }
  });

  it('allows 1,000 stored entries and refuses 1,001 consistently in inspect and open', async () => {
    const zip = zipFixture(Array.from({ length: 100 }, (_, i) => ({ name: `log-${i}.txt`, bytes: log })));
    const ids = await Promise.all(Array.from({ length: 10 }, () => stage('received.zip', zip)));
    const extra = await stage('received.gz', gzipSync(log));
    const over = [...ids, extra];
    const inspect = (attachmentIds: string[]) => read('roundLogInspect', { attachmentIds });
    expect(await inspect(over)).toMatchObject({ data: { rows: [
      ...ids.map(attachmentId => ({ attachmentId, ok: true })),
      { attachmentId: extra, ok: false, error: { code: 'log_total_too_large' } },
    ] } });
    const id = await freshProject();
    expect(await open(id, ...over)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'log_total_too_large' }] });
    expect(await open(id, ...ids)).toMatchObject({ outcome: 'ok' });
  }, 15_000);

  describe.each(['compressed', 'inflated'] as const)('%s Round byte budget', budget => {
    const mib = 1024 * 1024;

    async function boundaryUploads() {
      // Seed plausible stored metadata without allocating or uploading gigabytes of fixture data.
      const compressed = budget === 'compressed';
      const sizes = compressed
        ? [...Array.from({ length: 31 }, () => 32 * mib), 31 * mib, mib]
        : Array.from({ length: 16 }, () => mib);
      const atLimit = sizes.map(() => randomUUID());
      const extraByte = randomUUID();
      const rows = atLimit.map((id, index) => ({
        id, storage_key: `${workspace}/${id}/received.zip`,
        size_bytes: defined(sizes[index], 'stored archive size'),
        inflated_bytes: compressed ? mib : 128 * mib,
      }));
      rows.push({
        id: extraByte, storage_key: `${workspace}/${extraByte}/received.zip`,
        size_bytes: compressed ? mib + 1 : mib,
        inflated_bytes: compressed ? mib : 1,
      });
      await sql(`insert into voc.voc_attachments (id,name,size_bytes,mime_type,storage_key,uploaded_by_actor_id,intake_profile,sha256,
          archive_entries,archive_entry_count,archive_inflated_bytes)
        select id, 'received.zip', size_bytes, 'application/zip', storage_key, $2::uuid, 'log-archive', repeat('a', 64),
          jsonb_build_array(jsonb_build_object('name','log.txt','order',1,'sha256',repeat('b', 64),'lineCount',1,'inflatedBytes',inflated_bytes)),
          1, inflated_bytes
        from jsonb_to_recordset($1::jsonb) as fixture(id uuid, storage_key text, size_bytes bigint, inflated_bytes bigint)`,
      [JSON.stringify(rows), actorId]);
      return { atLimit, overLimit: compressed ? [...atLimit.slice(0, -1), extraByte] : [...atLimit, extraByte], extraByte };
    }

    it('inspect accepts the limit and refuses one byte over', async () => {
      const { atLimit, overLimit, extraByte } = await boundaryUploads();
      expect(await read('roundLogInspect', { attachmentIds: atLimit })).toMatchObject({
        outcome: 'ok', data: { rows: atLimit.map(attachmentId => ({ attachmentId, ok: true })) },
      });
      expect(await read('roundLogInspect', { attachmentIds: overLimit })).toMatchObject({
        outcome: 'ok', data: { rows: [
          ...overLimit.slice(0, -1).map(attachmentId => ({ attachmentId, ok: true })),
          { attachmentId: extraByte, ok: false, error: { code: 'log_total_too_large' } },
        ] },
      });
    });

    it('open accepts the limit and refuses one byte over', async () => {
      const { atLimit, overLimit } = await boundaryUploads();
      const id = await freshProject();
      expect(await open(id, ...overLimit)).toMatchObject({
        outcome: 'invalid', fieldErrors: [{ path: ['projectId'], code: 'log_total_too_large' }],
      });
      expect((await sql('select id from log_lifecycle.validation_round where project_id = $1', [id])).rows).toEqual([]);
      expect(await open(id, ...atLimit)).toMatchObject({ outcome: 'ok' });
    });
  });

  it.each(['archive_entries', 'sha256'] as const)('rejects app-role changes to a stored %s', async column => {
    const file = await stage('received.gz', gzipSync(log));
    const value = column === 'archive_entries' ? 'null' : "repeat('a', 64)";
    await expect(db.pool.query(`update voc.voc_attachments set ${column} = ${value} where id = $1`, [file]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('hides an old staging row without a manifest and refuses to link it directly', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log), { manifest: false });
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({
      data: { rows: [{ attachmentId: file, ok: false, error: { code: 'not_found' } }] },
    });
    expect(await open(id, file)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_found' }] });
    await expect(db.pool.query("update voc.voc_attachments set parent_kind = 'validation_round_log', parent_id = $2 where id = $1", [file, randomUUID()]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('registers a request for a Round with persisted received logs', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const opened = await open(id, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    try {
      const registered = await act('requestCreate', { roundId, priority: 1 });
      expect(registered.outcome).toBe('ok');
      expect((await sql('select id from log_lifecycle.execution_request where round_id = $1', [roundId])).rows)
        .toEqual([{ id: (registered.data as { requestId: string }).requestId }]);
    } finally {
      await sql('delete from log_lifecycle.execution_request where round_id = $1', [roundId]);
    }
  });

  describe('worker entry read', () => {
    const prefix = '/api/v1/validation-queue';
    let sharedWorker: string;
    let revocableWorker: string;

    beforeAll(async () => {
      // Keep worker setup and queued preview traffic in a separate session rate-limit bucket.
      await connectAsAdmin();
      const system = (await sql("select id from core.actors where workspace_id = $1 and external_id = 'system'", [workspace])).rows[0].id as string;
      sharedWorker = await issueWorker(system);
      revocableWorker = await issueWorker(system);
    });

    type ClaimedRead = {
      requestId: string; roundId: string; file: string; worker: string; claim: MockClaimBody;
      get: (token?: string, order?: string, queryString?: string) => Promise<LightMyRequestResponse>;
    };

    async function withClaim(run: (fixture: ClaimedRead) => Promise<void>, worker = sharedWorker) {
      const projectId = await freshProject();
      const decoy = 'decoy.log';
      const file = await stage('received.zip', zipFixture([
        { name: decoy, bytes: Buffer.from('decoy\n') }, { name: workerEntryName, bytes: log, flags: 0x800 },
      ]));
      const { roundId } = (await open(projectId, file)).data as { roundId: string };
      const registered = await act('requestCreate', { roundId, priority: 1, immediate: true });
      expect(registered.outcome).toBe('ok');
      const { requestId } = registered.data as { requestId: string };
      try {
        const claim = await app.inject({ method: 'POST', url: `${prefix}/claim`, headers: { authorization: `Bearer ${worker}` } });
        expect(claim.statusCode, claim.body).toBe(200);
        const claimed = claim.json<MockClaimBody>();
        expect(claimed.request.id).toBe(requestId);
        const [pinned, selected] = claimed.request.sampleSet.files;
        expect(pinned).toMatchObject({ fileRef: `${file}#${decoy}`, order: 1 });
        expect(selected).toMatchObject({ fileRef: `${file}#${workerEntryName}`, order: 2 });
        await run({ requestId, roundId, file, worker, claim: claimed, get: async (token = worker, order = String(defined(selected).order), queryString = `attemptNo=${claimed.attempt.attemptNo}`) =>
          app.inject({ method: 'GET', url: `${prefix}/requests/${requestId}/files/${order}?${queryString}`, headers: { authorization: `Bearer ${token}` } }) });
      } finally {
        await sql('delete from log_lifecycle.execution_attempt where request_id = $1', [requestId]);
        await sql('delete from log_lifecycle.execution_request where id = $1', [requestId]);
        await sql('delete from core.audit_log where subject_id in ($1, $2)', [file, requestId]);
      }
    }

    const targetBudget = 2_000;
    const deadlineTolerance = 500;
    type ReadPhase = 'session preview' | 'worker admission' | 'worker final recheck';
    type DeadlineReadControls = {
      pool: DbHandle['pool'];
      startDatabasePhase: () => void;
      expectTimedOut: () => Promise<void>;
      expectBothSlotsReusable: () => Promise<void>;
    };

    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
      return { promise, resolve, reject };
    }

    async function sessionPreview(server: FastifyInstance, roundId: string, fileRef: string) {
      return server.inject({
        method: 'POST', url: '/api/v1/menu-query', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` },
        payload: { endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params: { roundId, fileRef, line: 1, limit: 1 } },
      });
    }

    function expectDeadline(response: LightMyRequestResponse, phase: ReadPhase) {
      if (phase === 'session preview') {
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ outcome: 'timeout', data: null, message: 'preview.timeout' });
      } else {
        expect(response.statusCode, response.body).toBe(502);
        expect(response.json()).toMatchObject({ code: 'storage.unavailable' });
        expect(response.headers['x-content-sha256']).toBeUndefined();
        expect(response.rawPayload).toEqual(Buffer.from(JSON.stringify(response.json())));
      }
    }

    async function withDeadlineRead(
      claim: ClaimedRead,
      phase: ReadPhase,
      run: (input: DeadlineReadControls) => Promise<void>,
    ) {
      const slotFile = await stage('received.gz', gzipSync(log));
      const { roundId: slotRound } = (await open(await freshProject(), slotFile)).data as { roundId: string };
      const url = new URL(appUrl);
      const applicationName = 'round-log-deadline-' + randomUUID();
      url.searchParams.set('application_name', applicationName);
      const contendedDb = createDb(url.href, {
        budgets: {
          poolMax: 2, acquireTimeoutMs: 4_000, lockTimeoutMs: 5_000, statementTimeoutMs: 6_000,
          idleInTransactionTimeoutMs: 6_000,
        },
      });
      const contendedApp = await buildServer({ config: loadConfig(), dbHandle: contendedDb, storage });
      const preview = (server: FastifyInstance) => sessionPreview(server, slotRound, `${slotFile}#received.gz`);
      const finalRecheck = phase === 'worker final recheck';
      const holdSlots = deferred<undefined>();
      const continueTarget = deferred<undefined>();
      let slotHold = holdSlots.promise;
      const getObject = storage.get.bind(storage);
      const get = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
        if (args[0].includes(slotFile)) await slotHold;
        if (args[0].includes(claim.file)) await continueTarget.promise;
        return getObject(...args);
      });
      const slotOpens = () => get.mock.calls.filter(([key]) => key.includes(slotFile)).length;
      const targetOpens = () => get.mock.calls.filter(([key]) => key.includes(claim.file)).length;
      const active: PromiseLike<LightMyRequestResponse>[] = finalRecheck ? [] : [preview(app), preview(app)];
      let deadlineAt: number | undefined;
      const realTimeout = AbortSignal.timeout.bind(AbortSignal);
      try {
        if (!finalRecheck) await vi.waitFor(() => expect(slotOpens()).toBe(2), { timeout: CONDITION_WAIT_MS });
        const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
          if (ms <= PREVIEW_BUDGET_MS && ms > PREVIEW_BUDGET_MS / 2) {
            deadlineAt = performance.now() + targetBudget;
            return realTimeout(targetBudget);
          }
          return realTimeout(ms);
        });
        let target: PromiseLike<LightMyRequestResponse>;
        const responseAt = deferred<number>();
        try {
          target = phase === 'session preview'
            ? sessionPreview(contendedApp, claim.roundId, `${claim.file}#${workerEntryName}`)
            : contendedApp.inject({
                method: 'GET', url: `${prefix}/requests/${claim.requestId}/files/2?attemptNo=${claim.claim.attempt.attemptNo}`,
                headers: { authorization: `Bearer ${claim.worker}` },
              });
          active.push(target);
          void Promise.resolve(target).then(() => responseAt.resolve(performance.now()), responseAt.reject);
          await vi.waitFor(() => expect(deadlineAt).toBeDefined(), { timeout: CONDITION_WAIT_MS });
        } finally {
          deadline.mockRestore();
        }
        const latest = defined(deadlineAt) + deadlineTolerance;
        if (finalRecheck) await vi.waitFor(() => expect(targetOpens()).toBe(1), { timeout: CONDITION_WAIT_MS });
        await run({
          pool: contendedDb.pool,
          startDatabasePhase() {
            holdSlots.resolve(undefined);
            continueTarget.resolve(undefined);
          },
          async expectTimedOut() {
            const onTime = await Promise.race([
              responseAt.promise.then(at => at <= latest),
              delay(Math.max(1, latest - performance.now())).then(() => false),
            ]);
            expect(onTime, 'response arrived by the read deadline while contention still held').toBe(true);
            expectDeadline(await target, phase);
            expect(targetOpens()).toBe(finalRecheck ? 1 : 0);
            const audits = await sql("select id from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [claim.file]);
            expect(audits.rows).toHaveLength(finalRecheck ? 1 : 0);
          },
          async expectBothSlotsReusable() {
            const originalOpens = slotOpens();
            const followUpHold = deferred<undefined>();
            slotHold = followUpHold.promise;
            const next = [preview(contendedApp), preview(contendedApp)];
            active.push(...next);
            try {
              await vi.waitFor(() => expect(slotOpens()).toBe(originalOpens + 2), { timeout: CONDITION_WAIT_MS });
              const idle = await db.pool.query(
                "select pid from pg_stat_activity where application_name = $1 and state = 'idle in transaction'",
                [applicationName],
              );
              expect(idle.rows).toEqual([]);
            } finally {
              followUpHold.resolve(undefined);
            }
            for (const response of await Promise.all(next)) expect(response.json()).toMatchObject({ outcome: 'ok' });
          },
        });
      } finally {
        holdSlots.resolve(undefined);
        continueTarget.resolve(undefined);
        await Promise.allSettled(active);
        get.mockRestore();
        await contendedApp.close();
        await contendedDb.close();
      }
    }

    async function withIsolatedDeadlineRead(
      phase: ReadPhase,
      run: (claim: ClaimedRead, read: DeadlineReadControls) => Promise<void>,
    ) {
      // The original cases share one generated session. Keep the extra route traffic in its own rate window.
      const key = `${workspace}:${actorId}`;
      const filter = "where key = $1 and route_group = 'global'";
      const { rows: [prior] } = await sql(`delete from core.rate_limits ${filter} returning counter, expires_at`, [key]);
      try {
        await withClaim(claim => withDeadlineRead(claim, phase, read => run(claim, read)));
      } finally {
        await sql(`delete from core.rate_limits ${filter}`, [key]);
        if (prior) await sql("insert into core.rate_limits (key, route_group, counter, expires_at) values ($1, 'global', $2, $3)", [key, prior.counter, prior.expires_at]);
      }
    }

    it.each(['session preview', 'worker admission', 'worker final recheck'] as const)(
      'R1 bounds saturated pool checkout during %s',
      async phase => withIsolatedDeadlineRead(phase, async (_claim, read) => {
        const hogs: PoolClient[] = [];
        try {
          for (let i = 0; i < defined(read.pool.options.max); i++) hogs.push(await read.pool.connect());
          read.startDatabasePhase();
          await vi.waitFor(() => expect(read.pool.waitingCount).toBeGreaterThan(0), { timeout: CONDITION_WAIT_MS });
          await read.expectTimedOut();
          expect(read.pool.idleCount).toBe(0);
        } finally {
          for (const hog of hogs) hog.release();
        }
        await read.expectBothSlotsReusable();
      }), 20_000,
    );

    it.each(['worker admission', 'worker final recheck'] as const)(
      'R2 bounds the attempt lock after a request lock wait during %s',
      async phase => withIsolatedDeadlineRead(phase, async (claim, read) => {
        const request = 'select id from log_lifecycle.execution_request where id = $1 for update';
        const attempt = 'select request_id from log_lifecycle.execution_attempt where request_id = $1 and attempt_no = $2 for update';
        await whileVfLockHeld(migrate.pool, [attempt, [claim.requestId, claim.claim.attempt.attemptNo]], async second => {
          await whileVfLockHeld(migrate.pool, [request, [claim.requestId]], async first => {
            read.startDatabasePhase();
            await first.waitForBlocked(1);
            await delay(targetBudget / 2);
            await first.release();
            await second.waitForBlocked(1);
            await read.expectTimedOut();
            await read.expectBothSlotsReusable();
          });
        });
      }), 20_000,
    );

    it.each(['session preview', 'worker read'] as const)('refuses a %s queued before archive deletion', async kind => {
      await withClaim(async ({ file, roundId, get: readWorker }) => {
        const projectId = await freshProject();
        const blocker = await stage('blocker.gz', gzipSync(log));
        const blockedRound = (await open(projectId, blocker)).data as { roundId: string };
        const preview = (id: string, fileRef: string) => read('roundLogEntryPreview', { roundId: id, fileRef, line: 1, limit: 1 });
        let unblock!: () => void;
        const hold = new Promise<void>(resolve => { unblock = resolve; });
        const getObject = storage.get.bind(storage);
        const get = vi.spyOn(storage, 'get').mockImplementation(async (key, options) => {
          if (key.includes(blocker)) await hold;
          return getObject(key, options);
        });
        const active = Array.from({ length: 2 }, () => preview(blockedRound.roundId, `${blocker}#blocker.gz`));
        const readQueued = () => kind === 'session preview' ? preview(roundId, `${file}#decoy.log`) : readWorker().then(response => ({
          status: response.statusCode,
          code: response.statusCode === 404 ? response.json<{ code: string }>().code : undefined,
        }));
        let queued: ReturnType<typeof readQueued> | undefined;
        try {
          await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: CONDITION_WAIT_MS });
          const deadline = vi.spyOn(AbortSignal, 'timeout');
          try {
            queued = readQueued();
            await vi.waitFor(() => expect(deadline).toHaveBeenCalledWith(expect.any(Number)), { timeout: CONDITION_WAIT_MS });
          } finally {
            deadline.mockRestore();
          }
          expect(await act('roundLogFileDelete', { attachmentId: file, reason: 'Superseded copy' })).toMatchObject({ outcome: 'ok' });
          unblock();
          for (const result of await Promise.all(active)) expect(result).toMatchObject({ outcome: 'ok', data: { fileRef: `${blocker}#blocker.gz` } });

          expect({
            result: await queued,
            opens: get.mock.calls.filter(([key]) => key.includes(file)).length,
            audits: (await sql("select id from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file])).rowCount,
          }).toMatchObject({
            result: kind === 'session preview'
              ? { outcome: 'ok', data: null, message: 'preview.not_found' }
              : { status: 404, code: 'not_found.record' },
            opens: 0, audits: 0,
          });
        } finally {
          unblock();
          await Promise.allSettled([...active, queued]);
          get.mockRestore();
        }
      });
    }, 20_000);

    it.each(['session preview', 'worker read'] as const)('releases the %s slot at its deadline while the archive is locked', async kind => {
      await withClaim(async ({ file, roundId, requestId, claim, worker }) => {
        // No database limit may end the lock wait within this test: only the deadline can.
        const beyondTestMs = 60_000;
        const contendedDb = createDb(appUrl, { budgets: {
          poolMax: 5, acquireTimeoutMs: 5_000, statementTimeoutMs: beyondTestMs,
          lockTimeoutMs: beyondTestMs, idleInTransactionTimeoutMs: beyondTestMs,
        } });
        const blocker = await migrate.pool.connect();
        let releaseStorage!: () => void;
        let finishProbes!: () => void;
        const holdStorage = new Promise<void>(resolve => { releaseStorage = resolve; });
        const holdProbes = new Promise<void>(resolve => { finishProbes = resolve; });
        const requests: Promise<LightMyRequestResponse>[] = [];
        const deadline = new AbortController();
        let server: FastifyInstance | undefined;
        const openObject = storage.get.bind(storage);
        const storageRead = vi.spyOn(storage, 'get');
        try {
          server = await buildServer({ config: loadConfig(), dbHandle: contendedDb, storage });
          const http = server;
          const otherProject = await freshProject();
          const otherFile = await stage('blocker.gz', gzipSync(log));
          const otherRound = (await open(otherProject, otherFile)).data as { roundId: string };
          let otherOpens = 0;
          storageRead.mockImplementation(async (key, options) => {
            if (key.includes(otherFile)) {
              otherOpens++;
              await (otherOpens <= 2 ? holdStorage : holdProbes);
            }
            return openObject(key, options);
          });
          const preview = (roundId: string, fileRef: string) => http.inject({
            method: 'POST', url: '/api/v1/menu-query', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` },
            payload: { endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params: { roundId, fileRef, line: 1, limit: 1 } },
          });
          const otherPreview = () => preview(otherRound.roundId, `${otherFile}#blocker.gz`);
          await blocker.query('begin');
          await blocker.query('select id from voc.voc_attachments where id = $1 for update', [file]);
          requests.push(otherPreview(), otherPreview());
          await vi.waitFor(() => expect(otherOpens).toBe(2), { timeout: CONDITION_WAIT_MS });

          // The test stops the clock and ends the budget itself, so no assertion depends on how fast the machine runs.
          // At a whole number, because the service rounds the rest of the budget up.
          const clock = vi.spyOn(performance, 'now').mockReturnValue(Math.round(performance.now()));
          const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
          let result: LightMyRequestResponse | undefined;
          try {
            const pending = kind === 'session preview'
              ? preview(roundId, `${file}#decoy.log`)
              : http.inject({
                method: 'GET', url: `${prefix}/requests/${requestId}/files/2?attemptNo=${claim.attempt.attemptNo}`,
                headers: { authorization: `Bearer ${worker}` },
              });
            requests.push(pending.then(response => { result = response; return response; }));
            await vi.waitFor(() => expect(timer).toHaveBeenCalledOnce(), { timeout: CONDITION_WAIT_MS });
            expect(timer).toHaveBeenCalledWith(10_000);
          } finally {
            timer.mockRestore();
            clock.mockRestore();
          }

          // The deadline set before the queue also covers the lock wait after it.
          releaseStorage();
          await waitForBlock(blocker);
          expect(result).toBeUndefined();
          deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
          await vi.waitFor(() => expect(result).toBeDefined(), { timeout: CONDITION_WAIT_MS });
          const response = defined(result);
          if (kind === 'session preview') {
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ outcome: 'timeout', data: null, message: 'preview.timeout' });
          } else {
            expect(response.statusCode).toBe(502);
            expect(response.json()).toMatchObject({ code: 'storage.unavailable' });
          }
          expect(storageRead.mock.calls.filter(([key]) => key.includes(file))).toHaveLength(0);
          expect((await sql("select id from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file])).rows).toEqual([]);

          requests.push(otherPreview(), otherPreview());
          // The archive is still locked, so both probes open only if the target gave its slot back.
          await vi.waitFor(() => expect(otherOpens).toBe(4), { timeout: CONDITION_WAIT_MS });
          finishProbes();
          for (const probe of await Promise.all(requests.slice(-2))) expect(probe.json()).toMatchObject({ outcome: 'ok' });
        } finally {
          try {
            // A test that failed before the deadline leaves its request waiting: end it, or the cleanup never does.
            deadline.abort();
            releaseStorage();
            finishProbes();
            await blocker.query('rollback');
            await Promise.allSettled(requests);
            await server?.close();
          } finally {
            blocker.release();
            storageRead.mockRestore();
            await contendedDb.close();
          }
        }
      });
    }, 25_000);

    it('commits a single body-free audit before storage and sends exact entry bytes', async () => {
      await withClaim(async ({ file, roundId, get }) => {
        const assertAudit = async () => {
          const result = await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file]);
          expect(result.rows).toEqual([{ detail: { api_token_id: expect.any(String),
            attachment_id: file, parent_kind: 'validation_round_log', parent_id: roundId, via: 'worker',
          } }]);
        };
        const getObject = storage.get.bind(storage);
        const storageRead = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
          await assertAudit();
          return getObject(...args);
        });
        try {
          const response = await get();
          expect(response.statusCode, response.body).toBe(200);
          expect(response.rawPayload).toEqual(log);
          expect(response.headers).toMatchObject({
            'content-type': 'text/plain; charset=utf-8', 'x-content-sha256': hash(log),
            'content-length': String(log.length), 'cache-control': 'no-store',
          });
          expect(storageRead).toHaveBeenCalledTimes(1);
          await assertAudit();
        } finally {
          storageRead.mockRestore();
        }
      });
    });

    it('the reference worker fetches and checks the pinned archives before submitting', async () => {
      await withClaim(async ({ claim, worker, requestId }) => {
        const send = vi.fn(async (_method: string, path: string) => path === `${prefix}/claim`
          ? { status: 200, body: claim }
          : { status: 200, body: null });
        let corrupt = true;
        const readFile = vi.fn(async (url: string) => {
          const response = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${worker}` } });
          expect(response.statusCode, response.body).toBe(200);
          return hash(corrupt ? Buffer.from('corrupt') : response.rawPayload);
        });
        await expect(runMockWorker({ send, readFile, heartbeats: 0 })).rejects.toThrow('digest mismatch');
        expect(send).toHaveBeenCalledTimes(1);

        corrupt = false;
        readFile.mockClear();
        expect(await runMockWorker({ send, readFile, heartbeats: 0 })).toMatchObject({ claimed: true, result: { status: 200 } });
        expect(readFile.mock.calls).toEqual([
          [`${prefix}/requests/${requestId}/files/1?attemptNo=${claim.attempt.attemptNo}`],
          [`${prefix}/requests/${requestId}/files/2?attemptNo=${claim.attempt.attemptNo}`],
        ]);
        expect(send).toHaveBeenLastCalledWith('POST', `${prefix}/requests/${requestId}/result`, expect.any(Object));
      });
    });

    it.each(['expired lease', 'other worker', 'unknown order', 'legacy file reference'] as const)('refuses %s', async (reason) => {
      await withClaim(async ({ file, requestId, worker, get }) => {
        let token = worker;
        let order: string | undefined;
        if (reason === 'expired lease') {
          await sql("update log_lifecycle.execution_request set lease_expires_at = now() - interval '1 second', row_version = row_version + 1 where id = $1", [requestId]);
        }
        if (reason === 'other worker') {
          const system = await insertActorRow(db, { workspaceId: workspace, roleLevel: 'developer', externalId: randomUUID(), actorType: 'system' });
          workerActors.push(system.id);
          token = await issueWorker(system.id);
        }
        if (reason === 'unknown order') order = '3';
        if (reason === 'legacy file reference') order = encodeURIComponent(`${file}#decoy.log`);
        const response = await get(token, order);
        const missing = reason === 'unknown order' || reason === 'legacy file reference';
        expect(response.statusCode, response.body).toBe(missing ? 404 : 409);
        expect(response.json().code).toBe(missing ? 'not_found.record' : 'queue.lease_lost');
      });
    });

    it('refuses extra query keys before opening storage', async () => {
      await withClaim(async ({ get }) => {
        const storageRead = vi.spyOn(storage, 'get');
        try {
          const response = await get(undefined, undefined, 'attemptNo=1&extra=1');
          expect(response.statusCode, response.body).toBe(422);
          expect(response.json()).toMatchObject({ code: 'validation.failed', detail: {
            fields: [{ path: ['extra'], code: 'malformed' }],
          } });
          expect(storageRead).not.toHaveBeenCalled();
        } finally {
          storageRead.mockRestore();
        }
      });
    });

    it('conceals a pinned entry whose storage object is missing', async () => {
      await withClaim(async ({ file, get }) => {
        await storage.delete(`${workspace}/${file}/received.zip`);
        const response = await get();
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json().code).toBe('not_found.record');
      });
    });

    it.each([
      ['lease ends', 409, 'queue.lease_lost'],
      ['attempt changes', 409, 'queue.lease_lost'],
      ['token is revoked', 401, 'auth.token_invalid'],
    ] as const)('sends no log bytes when the %s while verification is pending', async (change, status, code) => {
      await withClaim(async ({ file, requestId, worker, get }) => {
        const getObject = storage.get.bind(storage);
        const storageRead = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
          const object = await getObject(...args);
          const stream = Readable.from((async function* () {
            for await (const chunk of object.stream) {
              yield chunk;
              if (change === 'lease ends') {
                await sql("update log_lifecycle.execution_request set lease_expires_at = now() - interval '1 second', row_version = row_version + 1 where id = $1", [requestId]);
              } else if (change === 'attempt changes') {
                await sql('update log_lifecycle.execution_request set attempt_count = attempt_count + 1, row_version = row_version + 1 where id = $1', [requestId]);
              } else {
                await sql('update core.api_tokens set revoked_at = now() where secret_hash = $1', [hashToken(worker)]);
              }
            }
          })());
          return { ...object, stream };
        });
        try {
          const response = await get();
          expect(response.statusCode, response.body).toBe(status);
          const refusal = response.json<{ code: string; message: string }>();
          expect(refusal.code).toBe(code);
          expect(response.headers['x-content-sha256']).toBeUndefined();
          expect(response.rawPayload).toEqual(Buffer.from(JSON.stringify(refusal)));
          expect((await sql("select 1 from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file])).rows).toHaveLength(1);
        } finally {
          storageRead.mockRestore();
        }
      }, change === 'token is revoked' ? revocableWorker : sharedWorker);
    });

    it('fails closed when the worker read audit fails', async () => {
      await withClaim(async ({ file, get }) => {
        const storageRead = vi.spyOn(storage, 'get');
        await sql(`create function core.reject_worker_read_test() returns trigger language plpgsql as $$
          begin raise exception 'test audit refusal'; end $$`);
        await sql(`create trigger reject_worker_read_test before insert on core.audit_log for each row
          when (new.subject_id = '${file}' and new.event_type = 'attachment_read') execute function core.reject_worker_read_test()`);
        try {
          expect((await get()).statusCode).toBe(500);
          expect(storageRead).not.toHaveBeenCalled();
        } finally {
          await sql('drop trigger reject_worker_read_test on core.audit_log');
          await sql('drop function core.reject_worker_read_test()');
          storageRead.mockRestore();
        }
      });
    });
  });

  it('opens with a near-limit multibyte ZIP entry and keeps the exact file reference', async () => {
    const id = await freshProject();
    const entryName = longEntryName;
    const file = await stage('received.zip', zipFixture([{ name: entryName, bytes: log, flags: 0x800 }]));
    expect(await read('roundLogInspect', { attachmentIds: [file] })).toMatchObject({
      data: { rows: [{ ok: true, entries: [{ entryName }] }] },
    });
    const result = await open(id, file);
    expect(result.outcome).toBe('ok');
    const { roundId } = result.data as { roundId: string };
    expect(await read('roundDetail', { roundId })).toMatchObject({
      data: { sampleSet: { files: [{ fileRef: `${file}#${entryName}` }] } },
    });
    expect((await sql('select entry_name from log_lifecycle.round_log_file where round_id = $1', [roundId])).rows)
      .toEqual([{ entry_name: entryName }]);
  });

  it.each(['staged', 'foreign Workspace', 'another Round', 'wrong profile', 'outside manifest', 'wrong digest'] as const)(
    'refuses direct file inserts with %s', async kind => {
      const file = await stage('received.gz', gzipSync(log), {
        ...(kind === 'foreign Workspace' ? { prefix: randomUUID() } : {}),
        ...(kind === 'wrong profile' ? { profile: 'default' } : {}),
      });
      // Pin this entry as a legacy manifest. The insert still requires an active linked archive.
      const projectId = await freshProject();
      const order = kind === 'outside manifest' ? 2 : 1;
      const opened = await act('roundOpen', { projectId, sampleSet: {
        sourceOwner: 'platform-attachment', files: [{ fileRef: `${file}#received.gz`, order: 1, sha256: hash(log) }],
      } });
      expect(opened.outcome).toBe('ok');
      const { roundId } = opened.data as { roundId: string };
      if (kind === 'another Round') {
        expect((await open(await freshProject(), file)).outcome).toBe('ok');
      } else if (kind !== 'staged' && kind !== 'wrong profile') {
        await sql("update voc.voc_attachments set parent_kind = 'validation_round_log', parent_id = $2, linked_at = now() where id = $1", [file, roundId]);
      } else if (kind === 'wrong profile') {
        await sql("update voc.voc_attachments set parent_kind = 'validation_round', parent_id = $2, linked_at = now() where id = $1", [file, roundId]);
      }

      await expect(db.pool.query(`insert into log_lifecycle.round_log_file
        (workspace_id, round_id, attachment_id, entry_order, entry_name, content_sha256, line_count, inflated_bytes)
        values ($1, $2, $3, $4, 'received.gz', $5, 2, $6)`,
      [workspace, roundId, file, order, kind === 'wrong digest' ? hash(Buffer.from('other')) : hash(log), log.length]))
        .rejects.toMatchObject({ code: '23514' });
    },
  );

  it('gives a second Round its own files and refuses an archive already linked to the first', async () => {
    const id = await freshProject();
    const first = await stage('first.gz', gzipSync(log));
    const second = await stage('second.gz', gzipSync(log));
    const opened = await open(id, first);
    expect(opened.outcome).toBe('ok');
    const { roundId, version } = opened.data as { roundId: string; version: string };
    expect((await act('roundClose', { id: roundId }, version)).outcome).toBe('ok');
    expect(await open(id, first)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_unlinked' }] });
    const next = await open(id, second);
    expect(next).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
    const nextRound = (next.data as { roundId: string }).roundId;
    expect((await sql('select attachment_id from log_lifecycle.round_log_file where round_id = $1', [nextRound])).rows)
      .toEqual([{ attachment_id: second }]);
  });
  async function issueWorker(actorId: string) {
    const response = await app.inject({
      method: 'POST', url: '/api-tokens/service', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` },
      payload: { name: randomUUID(), scopes: ['validation.worker'], actorId },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ token: string }>().token;
  }

  const removeReceived = (attachmentId: string, key = randomUUID()) =>
    act('roundLogFileDelete', { attachmentId, reason: 'Superseded copy' }, undefined, key);

  it('stores pinned software on every Round-scoped event and filters those events in the rollback reader', async () => {
    const projectId = await freshProject();
    const { rows: [software] } = await sql(`insert into knowledge.software_version
      (workspace_id,model_id,version_label,version_key,name,created_by,updated_by)
      values ($1,$2,$3,$3,$3,$4,$4) returning id`, [workspace, modelId, randomUUID(), actorId]);
    const softwareId = defined(software).id as string;
    expect(await act('projectUpdate', { id: projectId, softwareId }, '1')).toMatchObject({ outcome: 'ok' });
    const file = await stage('received.gz', gzipSync(log));
    const opened = await open(projectId, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    expect(await act('projectUpdate', { id: projectId, softwareId: null }, '2')).toMatchObject({ outcome: 'ok' });
    expect(await act('roundResultSend', { roundId, recipient: 'Synthetic team' })).toMatchObject({ outcome: 'ok' });
    expect(await act('projectUpdate', { id: projectId, targetDate: '2027-01-01' }, '3')).toMatchObject({ outcome: 'ok' });
    expect(await removeReceived(file)).toMatchObject({ outcome: 'ok' });
    const e = developmentEvents;
    const stored = await db.db.select({ kind: e.kind, after: e.after }).from(e)
      .where(and(eq(e.workspaceId, workspace), eq(e.projectId, projectId))).orderBy(e.seq);
    for (const kind of ['round_logs_opened', 'result_sent', 'round_log_file_deleted']) {
      expect.soft(stored.find(row => row.kind === kind), kind).toMatchObject({ after: { softwareId } });
    }
    const history = await read('projectEvents', { projectId, page: 0, pageSize: 25 });
    expect(history.outcome).toBe('ok');
    const shown = history.data as { rows: typeof stored };
    for (const kind of ['round_logs_opened', 'result_sent', 'round_log_file_deleted']) {
      const event = shown.rows.find(row => row.kind === kind);
      expect.soft(event, kind).toBeDefined();
      expect.soft(event?.after, kind).not.toHaveProperty('softwareId');
    }
    await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [softwareId]);
    const viewer = { workspaceId: workspace, actorId: otherActorId };
    const { rows: [visibility] } = await db.db.execute(query`select
      ${projectVisibleSql(viewer, query`${projectId}::uuid`)} as project,
      ${roundVisibleSql(viewer, query`${roundId}::uuid`)} as round`);
    expect(visibility).toEqual({ project: true, round: false });

    // Fixed rollback-reader WHERE from v0.61.0:apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-read.ts.
    const where = and(eq(e.workspaceId, workspace), eq(e.projectId, projectId), projectVisibleSql(viewer, ref(e.projectId)),
      query`((${e.before}->>'softwareId') is null or ${visibleSoftwareSql(viewer, query`(${ref(e.before)}->>'softwareId')::uuid`)})`,
      query`((${e.after}->>'softwareId') is null or ${visibleSoftwareSql(viewer, query`(${ref(e.after)}->>'softwareId')::uuid`)})`,
      query`(${e.kind} <> 'gate_decided' or exists (
        select 1 from log_lifecycle.gate_decision event_gd
        join log_lifecycle.validation_round event_r on event_r.workspace_id = event_gd.workspace_id and event_r.id = event_gd.round_id
        where event_gd.workspace_id = ${e.workspaceId} and event_r.project_id = ${e.projectId}
          and event_gd.id::text = ${e.after}->>'gateDecisionId' and ${roundVisibleSql(viewer, query`event_r.id`)}
      ))`);
    const rows = await db.db.select({ kind: e.kind }).from(e).where(where).orderBy(desc(e.seq));
    const [total] = await db.db.select({ n: count() }).from(e).where(where);
    expect.soft(rows).toEqual([{ kind: 'target_changed' }]);
    expect.soft(total?.n).toBe(1);
  });

  async function receivedRound() {
    const projectId = await freshProject();
    const file = await stage('received.zip', zipFixture([{ name: 'z.log', bytes: log }, { name: 'a.log', bytes: log }]));
    const opened = await open(projectId, file);
    expect(opened.outcome).toBe('ok');
    return { projectId, file, roundId: (opened.data as { roundId: string }).roundId };
  }

  describe('workspace file results and failure locations', () => {
    let worker: string;
    beforeAll(async () => {
      await connectAsAdmin();
      const { rows: [system] } = await sql("select id from core.actors where workspace_id = $1 and external_id = 'system'", [workspace]);
      worker = await issueWorker(defined(system).id);
    });

    const post = (path: string, payload?: Record<string, unknown>) => app.inject({
      method: 'POST', url: `/api/v1/validation-queue${path}`, headers: { authorization: `Bearer ${worker}` }, payload,
    });

    async function withReceivedRound(run: (fixture: Awaited<ReturnType<typeof receivedRound>>,
      claim: () => Promise<MockClaimBody>) => Promise<void>) {
      const fixture = await receivedRound();
      const requestIds: string[] = [];
      try {
        await run(fixture, async () => {
          const registered = await act('requestCreate', { roundId: fixture.roundId, priority: 1, immediate: true });
          expect(registered.outcome).toBe('ok');
          const { requestId } = registered.data as { requestId: string };
          requestIds.push(requestId);
          const response = await post('/claim');
          expect(response.statusCode, response.body).toBe(200);
          const claim = response.json<MockClaimBody>();
          expect(claim.request.id).toBe(requestId);
          return claim;
        });
      } finally {
        await migrate.db.transaction(async tx => {
          await tx.execute(query`alter table log_lifecycle.rule_result_evidence disable trigger rule_result_evidence_append_only`);
          await tx.execute(query`delete from log_lifecycle.rule_result_evidence where rule_result_id in (
            select r.id from log_lifecycle.rule_result r join log_lifecycle.execution_attempt a on a.id = r.attempt_id
            where a.request_id = any(${query.param(requestIds)}::uuid[])
          )`);
          await tx.execute(query`alter table log_lifecycle.rule_result_evidence enable trigger rule_result_evidence_append_only`);
        });
        await sql(`delete from log_lifecycle.rule_result where attempt_id in
          (select id from log_lifecycle.execution_attempt where request_id = any($1))`, [requestIds]);
        await sql('delete from log_lifecycle.execution_attempt where request_id = any($1)', [requestIds]);
        await sql('delete from log_lifecycle.execution_request where id = any($1)', [requestIds]);
        await sql('delete from core.audit_log where subject_id = any($1)', [requestIds]);
      }
    }

    async function submit(claim: MockClaimBody, verdict: 'pass' | 'fail', fileRef?: string) {
      const file = claim.request.sampleSet.files.find(entry => entry.fileRef === fileRef);
      const evidence = file ? [2, 1].map(line => ({ fileRef: file.fileRef, fileSha256: file.sha256, line })) : [];
      const response = await post(`/requests/${claim.request.id}/result`, {
        attemptNo: claim.attempt.attemptNo,
        inputManifestDigest: claim.request.sampleManifestDigest,
        results: [{ ruleId: 'rule-x', result: verdict === 'fail' ? 'FAIL' : 'PASS', required: true, evidence }],
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ state: 'succeeded', verdict });
    }

    const firstFailure = { line: 1, ruleId: 'rule-x' };

    it.each(['lowest', 'other file', 'deleted'] as const)('projects the submitted FAIL locator for %s evidence', async kind => {
      await withReceivedRound(async ({ file, projectId }, claim) => {
        const fileA = `${file}#a.log`;
        const fileB = `${file}#z.log`;
        const citedFile = kind === 'other file' ? fileB : fileA;
        const attempt = await claim();
        await submit(attempt, 'fail', citedFile);
        if (kind === 'deleted') expect(await removeReceived(file)).toMatchObject({ outcome: 'ok' });
        expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { rounds: [{
          latestAttempt: { id: attempt.attempt.id }, roundLogFiles: { rows: [
            { fileRef: fileA, result: kind === 'other file' ? 'unconfirmed' : 'fail', deleted: kind === 'deleted',
              firstFailure: kind === 'lowest' ? firstFailure : null },
            { fileRef: fileB, result: kind === 'other file' ? 'fail' : 'unconfirmed', deleted: kind === 'deleted',
              firstFailure: kind === 'other file' ? firstFailure : null },
          ] },
        }] } });
      });
    });

    it.each(['running', 'failed'] as const)('keeps the last submitted result and locator with a newer %s attempt', async outcome => {
      await withReceivedRound(async ({ file, projectId }, claim) => {
        const fileRef = `${file}#a.log`;
        await submit(await claim(), 'fail', fileRef);
        const newer = await claim();
        if (outcome === 'failed') {
          const response = await post(`/requests/${newer.request.id}/fail`, { attemptNo: newer.attempt.attemptNo });
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json()).toMatchObject({ state: 'failed' });
        }
        expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { rounds: [{
          latestAttempt: { id: newer.attempt.id, outcome },
          roundLogFiles: { rows: [{ fileRef, result: 'fail', firstFailure }, { fileRef: `${file}#z.log`, result: 'unconfirmed', firstFailure: null }] },
        }] } });
      });
    });

    it('uses the last finished submission when two requests finish out of start order', async () => {
      await withReceivedRound(async ({ file, projectId }, claim) => {
        const fileRef = `${file}#a.log`;
        const earlier = await claim();
        const later = await claim();
        await submit(later, 'fail', fileRef);
        await submit(earlier, 'pass');
        expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { rounds: [{
          latestAttempt: { id: later.attempt.id, outcome: 'succeeded', verdict: 'fail' },
          roundLogFiles: { rows: [
            { fileRef, result: 'pass', firstFailure: null },
            { fileRef: `${file}#z.log`, result: 'pass', firstFailure: null },
          ] },
        }] } });
      });
    });
  });

  describe('received archive list and deletion', () => {
    // This group makes its own HTTP calls against the production per-actor rate limit.
    beforeAll(connectAsAdmin);

    const listReceived = (roundId: string) => read('roundLogFiles', { roundId });
    it('reports the latest request timestamp and the latest attempt execution window', async () => {
      const { roundId, projectId } = await receivedRound();
      const oldRequest = randomUUID();
      const newRequest = randomUUID();
      const requestedAt = '2026-12-09T01:00:00.000Z';
      const startedAt = '2026-12-09T01:10:00.000Z';
      const endedAt = '2026-12-09T01:15:00.000Z';
      const createdAt = '2026-12-09T01:20:00.000Z';
      const timing = (latestRequestCreatedAt: string | null, latestAttempt: object | null) =>
        ({ outcome: 'ok', data: { rounds: [{ id: roundId, latestRequestCreatedAt, latestAttempt }] } });
      const workspaceRead = () => read('roundWorkspace', { projectId });
      expect(await workspaceRead()).toMatchObject(timing(null, null));
      const insertRequest = (id: string, at: string) => sql(`insert into log_lifecycle.execution_request
        (id,workspace_id,round_id,priority,request_digest,requested_by_actor_id,idempotency_key,created_at)
        values ($1,$2,$3,1,$4,$5,$1::uuid::text,$6)`, [id, workspace, roundId, hash(log), actorId, at]);
      try {
        await insertRequest(oldRequest, requestedAt);
        expect(await workspaceRead()).toMatchObject(timing(requestedAt, null));
        await sql(`update log_lifecycle.execution_request
          set state = 'claimed', attempt_count = 1, claimed_by_actor_id = $2,
              lease_expires_at = now() + interval '5 minutes', row_version = row_version + 1
          where id = $1`, [oldRequest, actorId]);
        const { rows: [attempt] } = await sql(`insert into log_lifecycle.execution_attempt
          (workspace_id,request_id,attempt_no,worker_actor_id,input_manifest_digest,started_at)
          values ($1,$2,1,$3,$4,$5) returning id`,
        [workspace, oldRequest, actorId, hash(log), startedAt]);
        expect(await workspaceRead()).toMatchObject(timing(requestedAt, { id: attempt.id, startedAt, endedAt: null }));
        await sql("update log_lifecycle.execution_attempt set outcome = 'failed', ended_at = $2 where id = $1", [attempt.id, endedAt]);
        await sql(`update log_lifecycle.execution_request
          set state = 'failed', claimed_by_actor_id = null, lease_expires_at = null,
              ended_at = $2, row_version = row_version + 1
          where id = $1`, [oldRequest, endedAt]);
        expect(await workspaceRead()).toMatchObject(timing(requestedAt, { id: attempt.id, startedAt, endedAt }));
        await insertRequest(newRequest, createdAt);
        expect(await workspaceRead()).toMatchObject(timing(createdAt, { id: attempt.id, startedAt, endedAt }));
      } finally {
        await sql('delete from log_lifecycle.execution_attempt where request_id = $1', [oldRequest]);
        await sql('delete from log_lifecycle.execution_request where id = any($1)', [[oldRequest, newRequest]]);
      }
    });

    it('reads the page, ordinals and total in one statement when a viewer grant expires between statements', async () => {
      const projectId = await freshProject();
      const restrictedModelId = modelId;
      const { rows: [event] } = await sql(`insert into log_lifecycle.development_event
        (workspace_id, project_id, seq, kind, actor_id) values ($1, $2, 1, 'created', $3) returning id`,
      [workspace, projectId, actorId]);
      await sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [restrictedModelId]);
      const client = await db.pool.connect();
      const queryOriginal = client.query;
      const statements = vi.spyOn(client, 'query').mockImplementation(function (...args) {
        if (statements.mock.calls.length > 1) {
          // Hold any follow-up statement until the database's own clock has reached the grant deadline.
          return sql(`select pg_sleep(greatest(0, extract(epoch from (valid_until - clock_timestamp()))))
            from knowledge.object_access_rule where target_kind = 'model' and target_id = $1 and grantee_id = $2`,
          [restrictedModelId, otherActorId]).then(() => Reflect.apply(queryOriginal, client, args));
        }
        return Reflect.apply(queryOriginal, client, args);
      });
      try {
        await sql(`insert into knowledge.object_access_rule
          (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by, valid_until)
          values ($1, 'model', $2, 'actor', $3, 'allow', $4, clock_timestamp() + interval '1 second')`,
        [workspace, restrictedModelId, otherActorId, actorId]);
        const page = 0;
        const pageSize = 1;
        const result = await listProjectEvents(dbOnClient(client), workspace, { projectId, page, pageSize },
          { workspaceId: workspace, actorId: otherActorId });
        expect(result.rows).toMatchObject([{ id: event.id, seq: 1 }]);
        expect.soft(result.rows.map(row => row.seq)).toEqual([result.total - page * pageSize]);
        expect(statements).toHaveBeenCalledTimes(1);
      } finally {
        statements.mockRestore();
        client.release();
        await sql("delete from knowledge.object_access_rule where target_kind = 'model' and target_id = $1", [restrictedModelId]);
      }
    });

    it('pages project history with contiguous ordinals around hidden Round log events', async () => {
      const projectId = await freshProject();
      const { rows: [software] } = await sql(`insert into knowledge.software_version
        (workspace_id,model_id,version_label,version_key,name,created_by,updated_by)
        values ($1,$2,$3,$3,$3,$4,$4) returning id`, [workspace, modelId, randomUUID(), actorId]);
      try {
        const older = await act('projectUpdate', { id: projectId, targetDate: '2027-01-01' }, '1');
        expect(older.outcome).toBe('ok');
        const assigned = await act('projectUpdate', { id: projectId, softwareId: software.id }, defined(older.version, 'version after setting the earlier date'));
        expect(assigned.outcome).toBe('ok');
        const file = await stage('received.gz', gzipSync(log));
        const opened = await open(projectId, file);
        expect(opened.outcome).toBe('ok');
        const { roundId } = opened.data as { roundId: string };
        const removed = await removeReceived(file);
        expect(removed.outcome).toBe('ok');
        const cleared = await act('projectUpdate', { id: projectId, softwareId: null }, defined(assigned.version, 'version after assigning software'));
        expect(cleared.outcome).toBe('ok');
        const newer = await act('projectUpdate', { id: projectId, targetDate: '2027-02-01' }, defined(cleared.version, 'version after clearing software'));
        expect(newer.outcome).toBe('ok');
        await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [software.id]);
        const { eventId } = removed.data as { eventId: string };
        // Restricted software also requires an object grant for the admin.
        await sql(`insert into knowledge.object_access_rule
          (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
          values ($1,'software',$2,'actor',$3,'allow',$3)`, [workspace, software.id, actorId]);
        expect(await read('projectEvents', { projectId })).toMatchObject({ outcome: 'ok', data: { total: 6, rows: [
          { kind: 'target_changed', seq: 6 }, { kind: 'target_changed', seq: 5 },
          { kind: 'round_log_file_deleted', seq: 4, after: { roundId, attachmentId: file, eventId } },
          { kind: 'round_logs_opened', seq: 3 }, { kind: 'target_changed', seq: 2 }, { kind: 'target_changed', seq: 1 },
        ] } });

        const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, otherActorExternalId)}`;
        const viewerRead = async (endpoint: string, params: Record<string, unknown>) => (await app.inject({
          method: 'POST', url: '/api/v1/menu-query', headers: { cookie },
          payload: { endpoint: `logLifecycle.${endpoint}`, params, context: {} },
        })).json();
        expect(await viewerRead('projectDetail', { projectId })).toMatchObject({ outcome: 'ok', data: { id: projectId } });
        expect(await viewerRead('roundDetail', { roundId })).toMatchObject({ outcome: 'ok', data: null });
        const pageSize = 1;
        for (const [page, targetDate] of [[0, '2027-02-01'], [1, '2027-01-01']] as const) {
          const history = await viewerRead('projectEvents', { projectId, page, pageSize });
          expect(history).toMatchObject({
            outcome: 'ok', data: { total: 2, rows: [{ kind: 'target_changed', after: { targetDate } }] },
          });
          expect(history.data.rows.map((row: { seq: number }) => row.seq)).toEqual([history.data.total - page * pageSize]);
        }
        expect(await viewerRead('projectEvents', { projectId, page: 2, pageSize }))
          .toMatchObject({ outcome: 'ok', data: { total: 2, rows: [] } });
        expect(await viewerRead('projectEvents', { projectId: randomUUID() }))
          .toMatchObject({ outcome: 'ok', data: { total: 0, rows: [] } });
        await sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [modelId]);
        expect(await viewerRead('projectEvents', { projectId }))
          .toMatchObject({ outcome: 'ok', data: { total: 0, rows: [] } });
      } finally {
        await sql("delete from knowledge.object_access_rule where target_kind = 'software' and target_id = $1", [software.id]);
        await sql('delete from knowledge.software_version where id = $1', [software.id]);
      }
    });

    it('refuses the saved delete receipt when admin authority is removed during the project lock wait', async () => {
      const { projectId, file, roundId } = await receivedRound();
      const key = randomUUID();
      const removed = await removeReceived(file, key);
      expect(removed).toMatchObject({ outcome: 'ok', replayed: false });
      const { eventId } = removed.data as { eventId: string };
      const blocker = await migrate.pool.connect();
      let replay: ReturnType<typeof removeReceived> | undefined;
      try {
        await blocker.query('begin');
        await blocker.query('select id from log_lifecycle.development_project where id = $1 for update', [projectId]);
        replay = removeReceived(file, key);
        await waitForBlock(blocker);
        await sql("update core.actors set role_level = 'developer' where id = $1", [actorId]);
        await blocker.query('commit');
        expect(await replay).toMatchObject({ outcome: 'forbidden', data: null, replayed: false });
      } finally {
        await blocker.query('rollback');
        blocker.release();
        await Promise.allSettled([replay]);
        await sql("update core.actors set role_level = 'admin' where id = $1", [actorId]);
      }
      expect((await sql('select id from log_lifecycle.round_log_file_deletion where attachment_id = $1', [file])).rows)
        .toEqual([{ id: eventId }]);
      expect((await sql("select after from log_lifecycle.development_event where project_id = $1 and kind = 'round_log_file_deleted'", [projectId])).rows)
        .toEqual([{ after: { roundId, attachmentId: file, eventId } }]);
      expect((await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.round.log_file_deleted'", [roundId])).rows)
        .toEqual([{ detail: { attachmentId: file, eventId } }]);
    }, 10_000);

    it.each([
      { scenario: 'a same-key replay after losing Round access', replay: true },
      { scenario: 'a fresh delete on a hidden Round', replay: false },
    ])('refuses $scenario while the caller stays admin', async ({ replay }) => {
      const projectId = await freshProject();
      const { rows: [software] } = await sql(`insert into knowledge.software_version
        (workspace_id, model_id, version_label, version_key, name, created_by, updated_by)
        values ($1, $2, $3, $3, $3, $4, $4) returning id`, [workspace, modelId, randomUUID(), actorId]);
      try {
        const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, deleteAdminExternalId)}`;
        const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
        const csrf = boot.json<{ csrfToken: string }>().csrfToken;
        const send = (action: string, input: Record<string, unknown>, idempotencyKey = randomUUID(), expectedVersion?: string) => app.inject({
          method: 'POST', url: '/api/v1/menu-action',
          headers: { cookie, 'x-csrf-token': csrf },
          payload: { action: `logLifecycle.${action}`, context: {}, idempotencyKey, input,
            ...(expectedVersion === undefined ? {} : { expectedVersion }) },
        });
        const adminRead = async (endpoint: string, params: Record<string, unknown>) => (await app.inject({
          method: 'POST', url: '/api/v1/menu-query', headers: { cookie },
          payload: { endpoint: `logLifecycle.${endpoint}`, params, context: {} },
        })).json();
        const assigned = (await send('projectUpdate', { id: projectId, softwareId: software.id }, randomUUID(), '1')).json();
        expect(assigned.outcome).toBe('ok');
        const file = await stage('received.gz', gzipSync(log), { uploader: deleteAdminId });
        const opened = (await send('roundOpen', { projectId, logUploads: { attachmentIds: [file] } })).json();
        expect(opened.outcome).toBe('ok');
        const { roundId } = opened.data;
        const cleared = (await send('projectUpdate', { id: projectId, softwareId: null }, randomUUID(), assigned.version)).json();
        expect(cleared.outcome).toBe('ok');
        expect(await adminRead('roundLogFiles', { roundId })).toMatchObject({ outcome: 'ok', data: { rows: [{ attachmentId: file }] } });

        const key = randomUUID();
        const deleteFile = () => send('roundLogFileDelete', { attachmentId: file, reason: 'Superseded copy' }, key);
        let eventId: string | undefined;
        if (replay) {
          const removed = await deleteFile();
          expect(removed.statusCode).toBe(200);
          expect(removed.json()).toMatchObject({ outcome: 'ok', replayed: false, data: { attachmentId: file, eventId: expect.any(String) } });
          eventId = removed.json<{ data: { eventId: string } }>().data.eventId;
        }

        // Restrict the software pinned to the Round. The current project no longer uses it.
        await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [software.id]);
        expect(await adminRead('projectDetail', { projectId })).toMatchObject({ outcome: 'ok', data: { id: projectId } });
        expect(await adminRead('roundLogFiles', { roundId })).toMatchObject({ outcome: 'ok', data: null });
        expect((await sql('select role_level from core.actors where id = $1', [deleteAdminId])).rows).toEqual([{ role_level: 'admin' }]);
        const refused = await deleteFile();
        expect(refused.statusCode).toBe(200);
        expect(refused.json()).toMatchObject({ outcome: 'not_found', replayed: false, data: null });
        expect((await sql('select id from log_lifecycle.round_log_file_deletion where attachment_id = $1', [file])).rows)
          .toEqual(eventId ? [{ id: eventId }] : []);
        expect((await sql("select after from log_lifecycle.development_event where project_id = $1 and kind = 'round_log_file_deleted'", [projectId])).rows)
          .toEqual(eventId ? [{ after: { roundId, attachmentId: file, eventId, softwareId: software.id } }] : []);
        expect((await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.round.log_file_deleted'", [roundId])).rows)
          .toEqual(eventId ? [{ detail: { attachmentId: file, eventId } }] : []);
      } finally {
        await sql('delete from knowledge.software_version where id = $1', [software.id]);
      }
    });

    it('commits a body-free Round attachment read audit before opening storage and fails closed on audit errors', async () => {
      const { file, roundId } = await receivedRound();
      const href = defined(adapter.adapter.fileDownloadHref?.(file), 'received archive download URL');
      const download = () => app.inject({ url: href.replace(/^\/api\/features/, ''), headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
      const audits = async () => (await sql("select actor_id, workspace_id, subject_type, detail from core.audit_log where subject_id = $1 and event_type = 'attachment_read'", [file])).rows;
      const expected = [{ actor_id: actorId, workspace_id: workspace, subject_type: 'attachment',
        detail: { attachment_id: file, parent_kind: 'validation_round_log', parent_id: roundId, via: 'download' } }];
      const getOriginal = storage.get.bind(storage);
      let auditsAtStorageOpen: unknown;
      const get = vi.spyOn(storage, 'get').mockImplementation(async (...args) => {
        auditsAtStorageOpen = await audits();
        return getOriginal(...args);
      });
      const trigger = `round_read_test_${randomUUID().replaceAll('-', '')}`;
      try {
        expect((await download()).statusCode).toBe(200);
        expect(get).toHaveBeenCalledTimes(1);
        expect(auditsAtStorageOpen).toEqual(expected);
        expect(await audits()).toEqual(expected);
        get.mockClear();
        await sql(`create function log_lifecycle.${trigger}() returns trigger language plpgsql as $$
          begin
            if new.event_type = 'attachment_read' and new.subject_id::text = '${file}'
              then raise exception 'test read audit failure'; end if;
            return new;
          end $$`);
        await sql(`create trigger ${trigger} before insert on core.audit_log for each row execute function log_lifecycle.${trigger}()`);
        expect((await download()).statusCode).toBe(500);
        expect(get).not.toHaveBeenCalled();
        expect(await audits()).toEqual(expected);
      } finally {
        get.mockRestore();
        await sql(`drop trigger if exists ${trigger} on core.audit_log`);
        await sql(`drop function if exists log_lifecycle.${trigger}()`);
      }
    });

    it('uses the latest successful attempt and fails only the file cited by FAIL evidence', async () => {
      const { file, roundId, projectId } = await receivedRound();
      const rows = ['a.log', 'z.log'].map((entryName, index) => ({
        attachmentId: file, fileRef: `${file}#${entryName}`, entryName, order: index + 1,
        contentSha256: hash(log), lineCount: 2, byteCount: log.length,
      }));
      const statuses = (first: string, second: string) => ({ outcome: 'ok', data: { roundId, seq: 1, rows: [
        { ...rows[0], result: first }, { ...rows[1], result: second },
      ] } });
      expect(await listReceived(roundId)).toMatchObject(statuses('pending', 'pending'));
      const requestId = randomUUID();
      const fail = randomUUID();
      try {
        await sql(`insert into log_lifecycle.execution_request (id, workspace_id, round_id, priority, request_digest, requested_by_actor_id, idempotency_key)
          values ($1, $2, $3, 1, $4, $5, $1::uuid::text)`, [requestId, workspace, roundId, hash(log), actorId]);
        const attempt = (no: number, outcome: string, verdict: string | null) => sql(`insert into log_lifecycle.execution_attempt
          (workspace_id, request_id, attempt_no, worker_actor_id, input_manifest_digest, result_digest, outcome, verdict, ended_at)
          values ($1,$2,$3,$4,$5,case when $8::text is null then null else $5 end,$6,$8,now() + $7::int * interval '1 second') returning id`,
        [workspace, requestId, no, actorId, hash(log), outcome, no, verdict]);
        await attempt(1, 'failed', null);
        expect(await listReceived(roundId)).toMatchObject(statuses('unconfirmed', 'unconfirmed'));
        await attempt(2, 'succeeded', 'pass');
        expect(await listReceived(roundId)).toMatchObject(statuses('pass', 'pass'));
        const result = await attempt(3, 'succeeded', 'fail');
        await sql("insert into log_lifecycle.rule_result (id, workspace_id, attempt_id, rule_id, result, required) values ($1,$2,$3,'rule-x','FAIL',true)",
          [fail, workspace, result.rows[0].id]);
        await sql('insert into log_lifecycle.rule_result_evidence (workspace_id, rule_result_id, file_ref, line, file_sha256) values ($1,$2,$3,1,$4)',
          [workspace, fail, `${file}#a.log`, hash(log)]);
        await sql('insert into log_lifecycle.rule_result_evidence (workspace_id, rule_result_id, file_ref, line, file_sha256) values ($1,$2,$3,1,$4)',
          [workspace, fail, `${file}#z.log`, hash(Buffer.from('previous contents'))]);
        await attempt(4, 'failed', null);
        expect(await listReceived(roundId)).toMatchObject(statuses('fail', 'unconfirmed'));
        const expectWorkspace = async (deleted: boolean) => {
          expect(await read('roundWorkspace', { projectId })).toMatchObject({
            outcome: 'ok',
            data: { rounds: [{ id: roundId, failureCount: 2, roundLogFiles: { rows: [
              { fileRef: defined(rows[0]).fileRef, result: 'fail', deleted },
              { fileRef: defined(rows[1]).fileRef, result: 'unconfirmed', deleted },
            ] } }] },
          });
        };
        await expectWorkspace(false);
        expect(await removeReceived(file)).toMatchObject({ outcome: 'ok' });
        expect(await listReceived(roundId)).toMatchObject({ data: { rows: [] } });
        await expectWorkspace(true);
      } finally {
        await migrate.db.transaction(async tx => {
          await tx.execute(query`alter table log_lifecycle.rule_result_evidence disable trigger rule_result_evidence_append_only`);
          await tx.execute(query`delete from log_lifecycle.rule_result_evidence where rule_result_id = ${fail}::uuid`);
          await tx.execute(query`alter table log_lifecycle.rule_result_evidence enable trigger rule_result_evidence_append_only`);
        });
        await sql('delete from log_lifecycle.rule_result where id = $1', [fail]);
        await sql('delete from log_lifecycle.execution_attempt where request_id = $1', [requestId]);
        await sql('delete from log_lifecycle.execution_request where id = $1', [requestId]);
      }
    });

    it.each([
      ['hidden', 'roundLogFiles', 'roundId'], ['other Workspace', 'roundLogFiles', 'roundId'],
      ['hidden', 'roundWorkspace', 'projectId'], ['other Workspace', 'roundWorkspace', 'projectId'],
    ] as const)('conceals a %s target with stored files from %s', async (kind, endpoint, key) => {
      const { roundId, projectId } = await receivedRound();
      const externalId = randomUUID();
      let foreignWorkspace: string | undefined;
      let viewerId: string | undefined;
      let foreignApp: FastifyInstance | undefined;
      try {
        if (kind === 'other Workspace') {
          foreignWorkspace = (await sql('insert into core.workspaces (name) values ($1) returning id', [externalId])).rows[0].id;
        } else {
          await sql("update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [modelId]);
        }
        viewerId = (await insertActorRow(db, { workspaceId: foreignWorkspace ?? workspace, externalId, roleLevel: 'admin' })).id;
        if (foreignWorkspace) foreignApp = await buildServer({ config: { ...loadConfig(), WORKSPACE_ID: foreignWorkspace }, dbHandle: db, storage });
        const server = foreignApp ?? app;
        const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(server, externalId)}`;
        const lookup = (id: string) => server.inject({ method: 'POST', url: '/api/v1/menu-query',
          headers: { cookie }, payload: { endpoint: `logLifecycle.${endpoint}`, params: { [key]: id }, context: {} } });
        const missing = await lookup(randomUUID());
        const denied = await lookup(key === 'roundId' ? roundId : projectId);
        expect(denied.statusCode).toBe(200);
        expect(denied.json()).toMatchObject({ outcome: 'ok', data: null });
        expect(denied.json().data).toEqual(missing.json().data);
      } finally {
        await foreignApp?.close();
        await sql('delete from core.audit_log where actor_id = $1', [viewerId]);
        await sql('delete from core.sessions where actor_id = $1', [viewerId]);
        await sql('delete from core.actors where id = $1', [viewerId]);
        if (foreignWorkspace) await sql('delete from core.workspaces where id = $1', [foreignWorkspace]);
      }
    });

    it('commits the tombstone, event and audit together and removes all entries of the archive from list and download', async () => {
      const { projectId, file, roundId } = await receivedRound();
      const href = defined(adapter.adapter.fileDownloadHref?.(file), 'received archive download URL');
      expect(href).toBe(`/api/features/attachments/${file}/download`);
      // The feature edge strips its prefix before routing to Fastify.
      const download = () => app.inject({ url: href.replace(/^\/api\/features/, ''), headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
      expect((await download()).statusCode).toBe(200);
      const trigger = `round_delete_test_${randomUUID().replaceAll('-', '')}`;
      await sql(`create function log_lifecycle.${trigger}() returns trigger language plpgsql as $$
        begin
          if new.event_type = 'lifecycle.round.log_file_deleted' and new.subject_id::text = '${roundId}'
            then raise exception 'test audit failure'; end if;
          return new;
        end $$`);
      try {
        await sql(`create trigger ${trigger} before insert on core.audit_log for each row execute function log_lifecycle.${trigger}()`);
        expect(await removeReceived(file)).toMatchObject({ outcome: 'unknown' });
        expect((await download()).statusCode).toBe(200);
        expect(await listReceived(roundId)).toMatchObject({ data: { rows: [{ attachmentId: file }, { attachmentId: file }] } });
        expect((await sql('select id from log_lifecycle.round_log_file_deletion where attachment_id = $1', [file])).rows).toEqual([]);
        expect((await sql("select id from log_lifecycle.development_event where project_id = $1 and kind = 'round_log_file_deleted'", [projectId])).rows).toEqual([]);
      } finally {
        await sql(`drop trigger if exists ${trigger} on core.audit_log`);
        await sql(`drop function log_lifecycle.${trigger}()`);
      }

      const key = randomUUID();
      const removed = await removeReceived(file, key);
      expect(removed).toMatchObject({ outcome: 'ok', data: { attachmentId: file, eventId: expect.any(String) } });
      const { eventId } = removed.data as { eventId: string };
      expect((await download()).statusCode).toBe(404);
      expect(await listReceived(roundId)).toMatchObject({ data: { rows: [] } });
      expect((await sql('select entry_name from log_lifecycle.round_log_file where round_id = $1 order by entry_order', [roundId])).rows)
        .toEqual([{ entry_name: 'a.log' }, { entry_name: 'z.log' }]);
      expect((await sql(`select d.id, d.reason, a.erase_requested_at from log_lifecycle.round_log_file_deletion d
        join voc.voc_attachments a on a.id = d.attachment_id where d.attachment_id = $1`, [file])).rows)
        .toEqual([{ id: eventId, reason: 'Superseded copy', erase_requested_at: expect.any(Date) }]);
      await expect(sql('update log_lifecycle.round_log_file_deletion set reason = reason where id = $1', [eventId]))
        .rejects.toMatchObject({ code: '23514' });
      expect(await removeReceived(file, key)).toMatchObject({ outcome: 'ok', data: removed.data, replayed: true });
      expect((await sql("select detail from core.audit_log where subject_id = $1 and subject_type = 'validation_round' and event_type = 'lifecycle.round.log_file_deleted'", [roundId])).rows)
        .toEqual([{ detail: { attachmentId: file, eventId } }]);
      expect((await sql("select after from log_lifecycle.development_event where project_id = $1 and kind = 'round_log_file_deleted'", [projectId])).rows)
        .toEqual([{ after: { roundId, attachmentId: file, eventId } }]);
      expect(await removeReceived(file)).toMatchObject({ outcome: 'not_found' });
    });

    it('refuses a workspace viewer without console access and keeps the archive active', async () => {
      const { file, roundId } = await receivedRound();
      const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, otherActorExternalId)}`;
      const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
      const response = await app.inject({ method: 'POST', url: '/api/v1/menu-action', headers: {
        cookie, 'x-csrf-token': boot.json<{ csrfToken: string }>().csrfToken,
      }, payload: { action: 'logLifecycle.roundLogFileDelete', context: {}, idempotencyKey: randomUUID(), input: { attachmentId: file, reason: 'Superseded copy' } } });
      expect(response.json()).toMatchObject({ outcome: 'forbidden' });
      expect(await listReceived(roundId)).toMatchObject({ data: { rows: [{ attachmentId: file }, { attachmentId: file }] } });
    });
  });
});
