import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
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
  type Person = Awaited<ReturnType<typeof person>>;
  let manager: Person;
  let viewer: Person;
  let admin: Person;
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);
  async function person(role: 'admin' | 'user') {
    const externalId = `project-material-${randomUUID()}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel: role });
    actors.push(id);
    const session = await loginAs(app, externalId);
    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  const act = (who: Person, action: string, input: Record<string, unknown>) => app.inject({
    method: 'POST', url: '/api/v1/menu-action', headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
    payload: { action: `logLifecycle.${action}`, context: {}, input: { projectId, ...input }, idempotencyKey: randomUUID() },
  });
  const list = (who: Person = viewer) => app.inject({
    method: 'POST', url: '/api/v1/menu-query', headers: { cookie: who.cookie },
    payload: { endpoint: 'logLifecycle.projectMaterials', context: {}, params: { projectId } },
  });
  const download = (id: string) => app.inject({ method: 'GET', url: `/attachments/${id}/download`, headers: { cookie: viewer.cookie } });
  async function upload(profile = 'default') {
    const id = randomUUID();
    files.push(id);
    await sql('insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, intake_profile, sha256) values ($1,$2,$3,$4,$5,$6,$7,$8)', [
      id, NAME, BODY.length, 'text/plain', `${WORKSPACE}/${id}/${NAME}`, manager.id, profile, 'a'.repeat(64),
    ]);
    return id;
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
    manager = await person('user');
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
      await sql('delete from log_lifecycle.development_project where id = $1', [projectId]);
      await sql('delete from knowledge.equipment_model where id = $1', [modelId]);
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
});
