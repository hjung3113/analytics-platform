import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { bootstrapHttpAdapter } from '@ap/http-adapter';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type Db, type DbHandle, type DrizzleTx, type Tx } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const BODY = 'project specification';
const NAME = 'specification.txt';

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('development project materials', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let projectId: string;
  let modelId: string;
  let vendorId: string;
  const actors: string[] = [];
  const files: string[] = [];
  const extraProjects: string[] = [];
  const extraModels: string[] = [];
  type Person = Awaited<ReturnType<typeof person>>;
  let manager: Person;
  let viewer: Person;
  let admin: Person;
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);
  async function person(role: 'admin' | 'developer' | 'user') {
    const externalId = `project-material-${randomUUID()}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel: role });
    actors.push(id);
    const session = await loginAs(app, externalId);
    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  const act = (who: Person, action: string, input: Record<string, unknown>, idempotencyKey = randomUUID()) => app.inject({
    method: 'POST', url: '/api/v1/menu-action', headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
    payload: { action: `logLifecycle.${action}`, context: {}, input: { projectId, ...input }, idempotencyKey },
  });
  const list = (who: Person = viewer, target = projectId) => app.inject({
    method: 'POST', url: '/api/v1/menu-query', headers: { cookie: who.cookie },
    payload: { endpoint: 'logLifecycle.projectMaterials', context: {}, params: { projectId: target } },
  });
  const download = (id: string) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: { cookie: viewer.cookie } });
  async function upload(profile = 'default', uploader = manager.id, workspace = WORKSPACE) {
    const id = randomUUID();
    files.push(id);
    await sql('insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, intake_profile, sha256) values ($1,$2,$3,$4,$5,$6,$7,$8)', [
      id, NAME, BODY.length, 'text/plain', `${workspace}/${id}/${NAME}`, uploader, profile, 'a'.repeat(64),
    ]);
    return id;
  }

  async function seedProject(access: 'internal' | 'restricted') {
    const code = randomUUID();
    const model = defined((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$5,$5) returning id',
      [WORKSPACE, vendorId, code, access, admin.id])).rows[0]);
    const id = String(model.id);
    extraModels.push(id);
    const project = defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id",
      [WORKSPACE, id, manager.id])).rows[0]);
    const target = String(project.id);
    extraProjects.push(target);
    return { modelId: id, projectId: target };
  }

  async function client(who: Person) {
    const boot = await bootstrapHttpAdapter({
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('cookie', who.cookie);
        const response = await app.inject({
          method: init?.method === 'POST' ? 'POST' : 'GET',
          url: String(url),
          headers: Object.fromEntries(headers),
          ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
        });
        return new Response(response.body, { status: response.statusCode });
      },
    });
    if (boot.kind !== 'ready') throw new Error(`adapter bootstrap: ${boot.kind}`);
    return boot.adapter;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db, storage: {
      async put({ key }) { return { key }; }, async delete() { /* no storage writes in this suite */ },
      async exists() { return true; },
      async get() { return { stream: Readable.from([BODY]), size: BODY.length, mimeType: 'text/plain' }; },
    } });
    await app.ready();
    admin = await person('admin');
    manager = await person('developer');
    viewer = await person('user');
    await sql("insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,'lifecycle.round.manage',$3)", [WORKSPACE, manager.id, admin.id]);
    vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [WORKSPACE, randomUUID(), admin.id])).rows[0]).id);
    modelId = String(defined((await sql('insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$4) returning id', [WORKSPACE, vendorId, randomUUID(), admin.id])).rows[0]).id);
    projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [WORKSPACE, modelId, manager.id])).rows[0]).id);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table log_lifecycle.project_material_deletion disable trigger project_material_deletion_append_only');
        await client.query('delete from log_lifecycle.project_material_deletion where attachment_id = any($1)', [files]);
        await client.query('alter table log_lifecycle.project_material_deletion enable trigger project_material_deletion_append_only');
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from voc.voc_attachments where id = any($1)', [files]);
      await sql('delete from knowledge.object_access_rule where target_kind = $1 and target_id = any($2)', ['model', extraModels]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [[projectId, ...extraProjects]]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [[modelId, ...extraModels]]);
      await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      for (const [table, key] of [['permission.permission_grants', 'actor_id'], ['core.idempotency_keys', 'actor_id'], ['core.audit_log', 'actor_id'], ['core.sessions', 'actor_id'], ['core.actors', 'id']]) {
        await sql(`delete from ${table} where ${key} = any($1)`, [actors]);
      }
    } finally {
      await app?.close();
      await db?.close();
      await migrate.close();
    }
  });

  it('lists every material in link order with the ID as a tie-breaker', async () => {
    const target = await seedProject('internal');
    const first = await upload();
    const tied = [await upload(), await upload()].sort().reverse();
    for (const attachmentIds of [[first], tied]) {
      expect((await act(manager, 'projectMaterialAttach', { projectId: target.projectId, attachmentIds })).json())
        .toMatchObject({ outcome: 'ok' });
    }
    expect((await list(viewer, target.projectId)).json()).toMatchObject({ outcome: 'ok', data: { rows: [
      { id: first }, ...tied.toReversed().map(id => ({ id })),
    ] } });
  });

  it('atomically links the manager’s default uploads, lists the public fields and audits each byte read', async () => {
    const attachmentId = await upload();
    const wrongProfile = await upload('data-file');
    const refused = await act(manager, 'projectMaterialAttach', { attachmentIds: [attachmentId, wrongProfile] });
    expect(refused.json()).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '1'], code: 'invalid' }] });
    expect((await list()).json()).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    expect((await act(manager, 'projectMaterialAttach', { attachmentIds: [attachmentId] })).json())
      .toMatchObject({ outcome: 'ok', data: { attachmentIds: [attachmentId] } });
    expect((await list()).json().data).toEqual({ rows: [{
      id: attachmentId, name: NAME, sizeBytes: BODY.length, mimeType: 'text/plain', uploadedByActorId: manager.id, linkedAt: expect.any(String),
    }] });
    for (let i = 0; i < 2; i++) {
      const response = await download(attachmentId);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toBe(BODY);
    }
    const audit = await sql("select actor_id, detail from core.audit_log where event_type = 'attachment_read' and subject_id = $1", [attachmentId]);
    const read = { actor_id: viewer.id, detail: { attachment_id: attachmentId, parent_kind: 'development_project', parent_id: projectId, via: 'download' } };
    expect(audit.rows).toEqual([read, read]);
    expect((await sql("select detail from core.audit_log where event_type = 'lifecycle.project.materials_attached' and subject_id = $1", [projectId])).rows)
      .toContainEqual({ detail: { attachmentIds: [attachmentId] } });
  });

  it('requires admin and a reason and retains a tombstone while removing the download and list row', async () => {
    const attachmentId = await upload();
    expect((await act(manager, 'projectMaterialAttach', { attachmentIds: [attachmentId] })).json()).toMatchObject({ outcome: 'ok' });
    const remove = (who: Person, reason: unknown) => act(who, 'projectMaterialDelete', { attachmentId, reason });
    const denied = await remove(manager, 'Replaced');
    expect(denied.json()).toMatchObject({ outcome: 'forbidden' });
    expect((await remove(admin, 123)).json()).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'malformed' }] });
    expect((await remove(admin, '')).json()).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'required' }] });
    expect((await remove(admin, 'Replaced')).json()).toMatchObject({ outcome: 'ok', data: { attachmentId } });
    expect((await list()).json().data.rows).not.toContainEqual(expect.objectContaining({ id: attachmentId }));
    expect((await download(attachmentId)).statusCode).toBe(404);
    const tombstone = await sql('select a.parent_id, a.archived_at, a.erase_requested_at, d.reason from voc.voc_attachments a join log_lifecycle.project_material_deletion d on d.attachment_id = a.id where a.id = $1', [attachmentId]);
    expect(tombstone.rows).toEqual([{ parent_id: projectId, archived_at: expect.any(Date), erase_requested_at: expect.any(Date), reason: 'Replaced' }]);
    await expect(sql("update log_lifecycle.project_material_deletion set reason = 'Changed' where attachment_id = $1", [attachmentId]))
      .rejects.toMatchObject({ code: '23514' });
    expect((await sql("select detail from core.audit_log where event_type = 'lifecycle.project.material_deleted' and subject_id = $1", [projectId])).rows)
      .toContainEqual({ detail: { attachmentId, eventId: expect.any(String) } });
  });

  it('refuses a saved attach after the file is removed and still replays the deletion', async () => {
    const attachmentId = await upload();
    const attachKey = randomUUID();
    const deleteKey = randomUUID();
    const attach = () => act(manager, 'projectMaterialAttach', { attachmentIds: [attachmentId] }, attachKey);
    const remove = () => act(admin, 'projectMaterialDelete', { attachmentId, reason: 'Replaced' }, deleteKey);
    const added = (await attach()).json();
    expect(added).toMatchObject({ outcome: 'ok', data: { attachmentIds: [attachmentId] } });
    expect(added).toMatchObject({ version: null, replayed: false });
    expect(added.data).toEqual({ attachmentIds: [attachmentId] });
    const attachReplay = (await attach()).json();
    expect(attachReplay).toMatchObject({ outcome: 'ok', data: added.data, replayed: true });
    expect(attachReplay.version).toBeNull();
    expect(attachReplay.data).toEqual(added.data);
    const deleted = (await remove()).json();
    expect(deleted.outcome).toBe('ok');
    expect(deleted).toMatchObject({ version: null, replayed: false });
    const { rows } = await sql('select id from log_lifecycle.project_material_deletion where project_id = $1 and attachment_id = $2', [projectId, attachmentId]);
    expect(deleted.data).toEqual({ attachmentId, eventId: defined(rows[0]).id });
    expect((await attach()).json()).toMatchObject({ outcome: 'not_found', data: null });
    const deleteReplay = (await remove()).json();
    expect(deleteReplay).toMatchObject({ outcome: 'ok', data: deleted.data, replayed: true });
    expect(deleteReplay.version).toBeNull();
    expect(deleteReplay.data).toEqual(deleted.data);
  });

  it('keeps the list on the snapshot that admitted the viewer', async () => {
    const target = await seedProject('internal');
    const attachmentId = await upload();
    const originalTransaction = db.db.transaction;
    let committed = false;
    // Apply the visibility change and link in one commit, after the ACL statement finishes.
    function installAfterVisibility(tx: Tx) {
      const originalExecute = tx.execute;
      tx.execute = <Row extends Record<string, unknown>>(statement: Parameters<Tx['execute']>[0]) => {
        const raw = originalExecute.bind(tx)<Row>(statement);
        const run = raw.execute.bind(raw);
        raw.execute = async () => {
          const result = await run();
          if (!committed && result.rows.some(row => row.visible === true)) {
            await sql(`with restricted as (
              update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1 returning id
            )
            update voc.voc_attachments set parent_kind = 'development_project', parent_id = $2, linked_at = now()
            where id = $3 and exists (select 1 from restricted)`, [target.modelId, target.projectId, attachmentId]);
            committed = true;
          }
          return result;
        };
        return raw;
      };
      return () => { tx.execute = originalExecute; };
    }
    const restore = installAfterVisibility(db.db);
    db.db.transaction = <T>(run: (tx: DrizzleTx) => Promise<T>, config?: Parameters<Db['transaction']>[1]) =>
      originalTransaction.call(db.db, async (tx: DrizzleTx) => {
        const restoreTx = installAfterVisibility(tx);
        try {
          return await run(tx);
        } finally {
          restoreTx();
        }
      }, config) as Promise<T>;
    try {
      const inFlight = await list(viewer, target.projectId);
      expect(committed).toBe(true);
      expect(inFlight.json()).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    } finally {
      restore();
      db.db.transaction = originalTransaction;
    }
    expect((await list(viewer, target.projectId)).json()).toMatchObject({ outcome: 'ok', data: null });
  });

  it('hides restricted bytes and returns judged missing targets through the HTTP adapter', async () => {
    const target = await seedProject('restricted');
    await sql("insert into knowledge.object_access_rule (workspace_id,target_kind,target_id,grantee_id,effect,created_by) values ($1,'model',$2,$3,'allow',$4)",
      [WORKSPACE, target.modelId, manager.id, admin.id]);
    const attachmentId = await upload();
    expect((await act(manager, 'projectMaterialAttach', { projectId: target.projectId, attachmentIds: [attachmentId] })).json())
      .toMatchObject({ outcome: 'ok' });
    expect((await list(manager, target.projectId)).json()).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId }] } });
    expect((await list(viewer, target.projectId)).json()).toMatchObject({ outcome: 'ok', data: null });
    const denied = await download(attachmentId);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ code: 'permission.denied' });
    expect((await sql("select 1 from core.audit_log where event_type = 'attachment_read' and subject_id = $1", [attachmentId])).rows)
      .toEqual([]);
    expect((await list()).json().data.rows).not.toContainEqual(expect.objectContaining({ id: attachmentId }));

    const adapter = await client(admin);
    const submit = (action: string, input: Record<string, unknown>) => adapter.menuAction({
      action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: randomUUID(),
    });
    const missing = { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false };
    const staged = await upload('default', admin.id);
    expect.soft(await submit('projectMaterialAttach', { projectId: randomUUID(), attachmentIds: [staged] })).toMatchObject(missing);
    expect.soft(await submit('projectMaterialAttach', { projectId: target.projectId, attachmentIds: [staged] })).toMatchObject(missing);
    for (const id of [target.projectId, projectId]) {
      expect.soft(await submit('projectMaterialDelete', { projectId: id, attachmentId, reason: 'Replaced' })).toMatchObject(missing);
    }
    expect((await list(manager, target.projectId)).json()).toMatchObject({ outcome: 'ok', data: { rows: [{ id: attachmentId }] } });
    expect((await sql('select parent_id from voc.voc_attachments where id = $1', [staged])).rows).toEqual([{ parent_id: null }]);
  });

  it('refuses the user viewer even with a grant and rejects uploads with a foreign actor or Workspace prefix', async () => {
    const owned = await upload('default', viewer.id);
    const wrongWorkspace = await upload('default', manager.id, randomUUID());
    await sql("insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,'lifecycle.round.manage',$3)", [WORKSPACE, viewer.id, admin.id]);
    expect.soft((await act(viewer, 'projectMaterialAttach', { attachmentIds: [owned] })).json())
      .toMatchObject({ outcome: 'forbidden' });
    for (const id of [owned, wrongWorkspace]) {
      expect.soft((await act(manager, 'projectMaterialAttach', { attachmentIds: [id] })).json())
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] });
    }
    expect((await sql('select parent_id from voc.voc_attachments where id = any($1)', [[owned, wrongWorkspace]])).rows)
      .toEqual([{ parent_id: null }, { parent_id: null }]);
  });

  it('refuses secret-bearing deletion reasons while preserving the listed file', async () => {
    const attachmentId = await upload();
    expect((await act(manager, 'projectMaterialAttach', { attachmentIds: [attachmentId] })).json()).toMatchObject({ outcome: 'ok' });
    for (const reason of ['token: expiry', 'to\u0001ken: expiry', 'Bearer\rABCDEFGHIJKLMNOPQRST']) {
      expect.soft((await act(admin, 'projectMaterialDelete', { attachmentId, reason })).json())
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'secret_detected' }] });
    }
    expect((await list()).json().data.rows).toContainEqual(expect.objectContaining({ id: attachmentId }));
  });
});
