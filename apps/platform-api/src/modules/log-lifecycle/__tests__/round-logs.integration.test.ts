import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { bootstrapHttpAdapter } from '@ap/http-adapter';
import { sql as query } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { zipFixture } from '../../attachments/__tests__/log-archive-fixture.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const log = Buffer.from('first\r\nsecond\n');

describe.skipIf(!appUrl || !migrateUrl || !workspace)('received Round logs over the HTTP adapter', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let adapter: Awaited<ReturnType<typeof bootstrapHttpAdapter>> & { kind: 'ready' };
  let actorId: string;
  let otherActorId: string;
  let modelId: string;
  let vendorId: string;
  const projects: string[] = [];
  const storage = memoryStorage();
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);
  const act = (action: string, input: Record<string, unknown>, expectedVersion?: string) => adapter.adapter.menuAction({
    action: `logLifecycle.${action}`, context: {}, input, idempotencyKey: randomUUID(),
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
  async function stage(name: string, bytes: Buffer, { uploader = actorId, prefix = workspace, profile = 'log-archive', archived = false } = {}) {
    const id = randomUUID();
    const key = `${prefix}/${id}/${name}`;
    storage.store.set(key, { bytes, mimeType: 'application/octet-stream' });
    await sql(`insert into voc.voc_attachments (id,name,size_bytes,mime_type,storage_key,uploaded_by_actor_id,intake_profile,sha256,archived_at)
      values ($1,$2,$3,'application/octet-stream',$4,$5,$6,$7,case when $8 then now() end)`,
    [id, name, bytes.length, key, uploader, profile, hash(bytes), archived]);
    return id;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: db, storage });
    const externalId = randomUUID();
    actorId = (await insertActorRow(db, { workspaceId: workspace, externalId, roleLevel: 'admin' })).id;
    otherActorId = (await insertActorRow(db, { workspaceId: workspace, externalId: randomUUID(), roleLevel: 'user' })).id;
    const session = await loginAs(app, externalId);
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
    vendorId = String((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [workspace, randomUUID(), actorId])).rows[0].id);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const actors = [actorId, otherActorId].filter(Boolean);
      await migrate.db.transaction(async tx => {
        await tx.execute(query`alter table log_lifecycle.round_log_file disable trigger round_log_file_append_only`);
        await tx.execute(query`delete from log_lifecycle.round_log_file where round_id in
          (select id from log_lifecycle.validation_round where created_by = ${actorId}::uuid)`);
        await tx.execute(query`alter table log_lifecycle.round_log_file enable trigger round_log_file_append_only`);
        await tx.execute(query`alter table log_lifecycle.development_event disable trigger development_event_append_only`);
        await tx.execute(query`delete from log_lifecycle.development_event where actor_id = ${actorId}::uuid`);
        await tx.execute(query`alter table log_lifecycle.development_event enable trigger development_event_append_only`);
      });
      await sql('delete from voc.voc_attachments where uploaded_by_actor_id = any($1)', [actors]);
      await sql('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.equipment_model where created_by = $1', [actorId]);
      await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.audit_log where actor_id = any($1)', [actors]);
      await sql('delete from core.idempotency_keys where actor_id = any($1)', [actors]);
      await sql('delete from core.sessions where actor_id = any($1)', [actors]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    } finally {
      await app?.close();
      await db?.close();
      await migrate.close();
    }
  });

  async function freshProject() {
    modelId = String((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$4) returning id', [workspace, vendorId, randomUUID(), actorId])).rows[0].id);
    return project();
  }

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

  it('reads storage before locking the project for an archive-backed open', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const get = storage.get.bind(storage);
    const probe = vi.spyOn(storage, 'get').mockImplementationOnce(async (...args) => {
      await sql('select id from log_lifecycle.development_project where id = $1 for update nowait', [id]);
      return get(...args);
    });
    try {
      expect(await open(id, file)).toMatchObject({ outcome: 'ok' });
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      probe.mockRestore();
    }
  });

  it.each(['sha256', 'name', 'size_bytes', 'storage_key', 'created_at'] as const)(
    'refuses a staged archive whose %s changes after the metadata read', async field => {
      const id = await freshProject();
      const file = await stage('received.gz', gzipSync(log));
      const change = {
        sha256: "sha256 = repeat('a', 64)",
        name: "name = 'renamed.gz'",
        size_bytes: 'size_bytes = size_bytes + 1',
        storage_key: "storage_key = storage_key || '.moved'",
        created_at: "created_at = clock_timestamp() - interval '24 hours'",
      }[field];
      const get = storage.get.bind(storage);
      const probe = vi.spyOn(storage, 'get').mockImplementationOnce(async (...args) => {
        await sql(`update voc.voc_attachments set ${change} where id = $1`, [file]);
        return get(...args);
      });
      try {
        expect(await open(id, file)).toMatchObject({ outcome: 'invalid', fieldErrors: [
          { path: ['logUploads', 'attachmentIds', '0'], code: 'not_found' },
        ] });
        expect((await sql('select id from log_lifecycle.validation_round where project_id = $1', [id])).rows).toEqual([]);
      } finally {
        probe.mockRestore();
      }
    },
  );

  it('refuses queue registration for a Round with persisted received logs', async () => {
    const id = await freshProject();
    const file = await stage('received.gz', gzipSync(log));
    const opened = await open(id, file);
    expect(opened.outcome).toBe('ok');
    const { roundId } = opened.data as { roundId: string };
    try {
      expect(await act('requestCreate', { roundId, priority: 1 })).toMatchObject({
        outcome: 'invalid', fieldErrors: [{ path: ['roundId'], code: 'archive_inputs_unavailable' }],
      });
      expect((await sql('select id from log_lifecycle.execution_request where round_id = $1', [roundId])).rows).toEqual([]);
    } finally {
      await sql('delete from log_lifecycle.execution_request where round_id = $1', [roundId]);
    }
  });

  it('opens with a near-limit multibyte ZIP entry and keeps the exact file reference', async () => {
    const id = await freshProject();
    // Distinct three-byte characters prevent the index tuple from fitting through compression.
    const entryName = Array.from({ length: 983 }, (_, i) => String.fromCharCode(0x4e00 + (i * 4219) % 20_000)).join('') + '.log';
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
});
