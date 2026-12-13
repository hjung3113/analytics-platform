import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { emptyGlobal } from '@ap/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { executionAttempts, executionRequests } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { inspectLogArchive } from '../../attachments/index.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const TAG = `ACT4133-${randomUUID().slice(0, 6).toUpperCase()}`;
const DIGEST = 'a'.repeat(64);
const VF_REF = {
  artifactId: 'a',
  sha256: DIGEST,
  mediaType: 'application/json',
  locator: 'artifact:a',
  contentClass: 'synthetic',
} as const;

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}

interface ModelPage {
  rows: { id: string; code: string; updatedAt: string; project: { projectId: string; stage: string } | null }[];
  total: number;
}

interface Answer<T = unknown> {
  outcome: string;
  data: T;
  version: string | null;
  fieldErrors: { path: string[]; code: string }[];
  message?: string;
}

type MockRoleId = 'admin' | 'engineer' | 'viewer';
interface MockEndpointLike {
  spec: { id: string };
  handle: (args: { params: Record<string, unknown>; context: typeof emptyGlobal; equipment: unknown[]; actor: MockRoleId }) => unknown;
}
interface MockActionLike {
  spec: { id: string };
  handle: (args: { input: Record<string, unknown>; actor: MockRoleId; scopeId: null }) => { data: unknown };
}

const mockIndexUrl = fileURLToPath(new URL('../../../../../../menus/log-dev/log-models/src/mock/index.ts', import.meta.url));
const mockFixturesUrl = fileURLToPath(new URL('../../../../../../menus/log-dev/log-models/src/mock/fixtures.ts', import.meta.url));

const mockModule = (await import(mockIndexUrl)) as {
  logLifecycleMock: readonly MockEndpointLike[];
  logModelsActionsMock: readonly MockActionLike[];
  resetLifecycle: () => void;
};
const mockFixtures = (await import(mockFixturesUrl)) as {
  models: { id: string; code: string; name: string; vendorName: string; vendorId: string; processes: unknown[]; updatedAt: string }[];
  projects: { id: string; modelId: string; softwareId: string | null; stage: string; version: string; openRound: { id: string; seq: number } | null }[];
  rounds: { id: string; projectId: string; ownerModelId: string; ownerSoftwareId: string | null }[];
  stageLifecycleFixture: (options?: { withoutProject?: boolean; noOpenRound?: boolean; roundOwnerReaders?: readonly MockRoleId[] }) => {
    modelId: string;
    projectId: string;
    roundId: string;
    requestId: string;
  };
};

describe.skipIf(!runIntegration)('logLifecycle.models projectActivity sorting (#4133)', { timeout: 60_000 }, () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let viewer: Person;
  let vendorId = '';
  let otherWorkspaceId = '';
  let foreignActorId = '';
  let foreignVendorId = '';
  let foreignModelId = '';
  let foreignProjectId = '';

  const actorIds: string[] = [];
  const modelIds: string[] = [];
  const softwareIds: string[] = [];
  const projectIds: string[] = [];
  const roundIds: string[] = [];
  const requestIds: string[] = [];
  const issueIds: string[] = [];
  const attachmentIds: string[] = [];
  let seq = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function person(roleLevel: 'admin' | 'developer' | 'user'): Promise<Person> {
    const externalId = `${TAG}-${roleLevel}-${seq++}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    const session = await loginAs(app, externalId);
    const cookie = `${SESSION_COOKIE_NAME}=${session}`;
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(boot.statusCode, boot.body).toBe(200);
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function queryModels(params: Record<string, unknown>, who: Person = admin): Promise<Answer<ModelPage>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { 'content-type': 'application/json', cookie: who.cookie },
      payload: JSON.stringify({ endpoint: 'logLifecycle.models', context: {}, params }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<ModelPage>>();
  }

  async function queryRead(endpoint: string, params: Record<string, unknown>, who: Person = admin): Promise<Answer> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { 'content-type': 'application/json', cookie: who.cookie },
      payload: JSON.stringify({ endpoint: `logLifecycle.${endpoint}`, context: {}, params }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }

  async function act<T = Record<string, unknown>>(
    action: string,
    input: Record<string, unknown>,
    opts: { who?: Person; expectedVersion?: string; key?: string } = {},
  ): Promise<Answer<T>> {
    const who = opts.who ?? admin;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', cookie: who.cookie, 'x-csrf-token': who.csrf },
      payload: JSON.stringify({
        action: `logLifecycle.${action}`,
        context: {},
        input,
        idempotencyKey: opts.key ?? randomUUID(),
        ...(opts.expectedVersion === undefined ? {} : { expectedVersion: opts.expectedVersion }),
      }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  async function createModel(code: string, extra: Record<string, unknown> = {}) {
    const { rows } = await sql(
      `insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by, updated_at)
       values ($1, $2, $3, $4, $3, $5, $5, $6) returning id`,
      [WORKSPACE_ID, vendorId, code, toCodeKey(code), admin.id, extra.updatedAt ?? new Date()],
    );
    const id = String(defined(rows[0]).id);
    modelIds.push(id);
    return { id, code };
  }

  async function createSoftware(modelId: string, label: string, accessMode: 'internal' | 'restricted' = 'internal') {
    const { rows } = await sql(
      `insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, access_mode, created_by, updated_by)
       values ($1, $2, $3, $4, '', $5, $6, $6) returning id`,
      [WORKSPACE_ID, modelId, label, toCodeKey(`${TAG}-${label}-${seq++}`), accessMode, admin.id],
    );
    const id = String(defined(rows[0]).id);
    softwareIds.push(id);
    if (accessMode === 'restricted') {
      await sql(
        `insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
         values ($1, 'software', $2, 'actor', $3, 'allow', $3)`,
        [WORKSPACE_ID, id, admin.id],
      );
    }
    return id;
  }

  async function createProject(code: string, opts: { softwareId?: string | null; kickoff?: boolean } = {}) {
    const model = await createModel(code);
    const res = await act<{ projectId: string; version: string }>('projectCreate', {
      modelId: model.id,
      kind: 'new',
      ownerActorId: admin.id,
      ...(opts.softwareId !== undefined ? { softwareId: opts.softwareId } : {}),
      ...(opts.kickoff ? { kickoff: { reason: '등록 시작' } } : {}),
    });
    expect(res.outcome, JSON.stringify(res)).toBe('ok');
    projectIds.push(res.data.projectId);
    return { modelId: model.id, code: model.code, projectId: res.data.projectId, version: res.data.version };
  }

  async function stageAttachment(opts: { profile?: 'default' | 'log-archive'; name?: string; body?: string } = {}) {
    const id = randomUUID();
    attachmentIds.push(id);
    const profile = opts.profile ?? 'default';
    const name = opts.name ?? (profile === 'log-archive' ? 'received.gz' : 'spec.txt');
    if (profile === 'log-archive') {
      const content = opts.body ?? 'Time\tEvent\n2026-12-10\tSTART\n';
      const gz = gzipSync(content);
      const inspected = await inspectLogArchive(name, gz);
      if (!inspected.ok) throw new Error(inspected.reason);
      const inflated = inspected.entries.reduce((sum, entry) => sum + entry.inflatedBytes, 0);
      const sha = createHash('sha256').update(gz).digest('hex');
      await sql(
        `insert into voc.voc_attachments
         (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, intake_profile, sha256, archive_entries, archive_entry_count, archive_inflated_bytes)
         values ($1,$2,$3,'application/octet-stream',$4,$5,'log-archive',$6,$7::jsonb,$8,$9)`,
        [id, name, gz.length, `${WORKSPACE_ID}/${id}/${name}`, admin.id, sha, JSON.stringify(inspected.entries), inspected.entries.length, inflated],
      );
    } else {
      await sql(
        `insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, intake_profile, sha256)
         values ($1,$2,12,'text/plain',$3,$4,'default',$5)`,
        [id, name, `${WORKSPACE_ID}/${id}/${name}`, admin.id, DIGEST],
      );
    }
    return id;
  }

  async function seedVfSnapshot(roundId: string, recordedAt = new Date()) {
    const [req] = await migrate.db
      .insert(executionRequests)
      .values({
        workspaceId: WORKSPACE_ID,
        roundId,
        priority: 1,
        state: 'succeeded',
        requestDigest: DIGEST,
        requestedByActorId: admin.id,
        idempotencyKey: randomUUID(),
        attemptCount: 1,
        createdAt: recordedAt,
        updatedAt: recordedAt,
        endedAt: recordedAt,
      })
      .returning();
    const requestId = defined(req).id;
    requestIds.push(requestId);
    const [att] = await migrate.db
      .insert(executionAttempts)
      .values({
        workspaceId: WORKSPACE_ID,
        requestId,
        attemptNo: 1,
        workerActorId: admin.id,
        startedAt: recordedAt,
        endedAt: recordedAt,
        outcome: 'succeeded',
        inputManifestDigest: DIGEST,
        resultDigest: DIGEST,
        verdict: 'pass',
      })
      .returning();
    const verdictRevision = `rev-${randomUUID().slice(0, 8)}`;
    const itemId = `item-${randomUUID().slice(0, 8)}`;
    await insertVfReviewSnapshot(
      migrate.db,
      { workspaceId: WORKSPACE_ID, requestId, attemptId: defined(att).id },
      {
        schemaVersion: 1,
        verdictRevision,
        snapshotDigest: DIGEST,
        items: [
          {
            itemId,
            itemKind: 'single',
            reviewKind: 'defect_candidate',
            reviewState: 'decidable',
            checkIds: ['R1'],
            memberCount: 1,
            claimDigest: DIGEST,
            membershipDigest: DIGEST,
            evidenceDigest: DIGEST,
            ruleDigest: DIGEST,
            contentRef: VF_REF,
            membersRef: VF_REF,
            evidenceRefs: [VF_REF],
          },
        ],
      },
      DIGEST,
    );
    await sql('alter table log_lifecycle.vf_review_snapshot disable trigger vf_review_snapshot_append_only');
    await sql('update log_lifecycle.vf_review_snapshot set recorded_at = $1 where workspace_id = $2 and request_id = $3', [
      recordedAt,
      WORKSPACE_ID,
      requestId,
    ]);
    await sql('alter table log_lifecycle.vf_review_snapshot enable trigger vf_review_snapshot_append_only');
    return { requestId, verdictRevision, itemId };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({
      config: loadConfig(),
      dbHandle: db,
      storage: {
        async put({ key }) { return { key }; },
        async delete() { /* no storage writes in this suite */ },
        async exists() { return true; },
        async get() { return { stream: Readable.from(['ok']), size: 2, mimeType: 'text/plain' }; },
      },
    });
    await app.ready();
    admin = await person('admin');
    viewer = await person('user');
    for (const capability of ['lifecycle.item.decide', 'lifecycle.gate.decide', 'lifecycle.issue.contribute']) {
      await sql(
        'insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1, $2, $3, $4)',
        [WORKSPACE_ID, admin.id, capability, admin.id],
      );
    }

    vendorId = String(
      defined(
        (await sql(
          'insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
          [WORKSPACE_ID, `${TAG}-V`, toCodeKey(`${TAG}-V`), admin.id],
        )).rows[0],
      ).id,
    );

    // Foreign workspace fixture to verify isolation.
    otherWorkspaceId = randomUUID();
    await sql('insert into core.workspaces (id, name) values ($1, $2)', [otherWorkspaceId, `${TAG}-other`]);
    foreignActorId = (await insertActorRow(db, { workspaceId: otherWorkspaceId, externalId: `${TAG}-foreign`, roleLevel: 'admin' })).id;
    foreignVendorId = String(
      defined(
        (await sql(
          'insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
          [otherWorkspaceId, `${TAG}-FV`, toCodeKey(`${TAG}-FV`), foreignActorId],
        )).rows[0],
      ).id,
    );
    foreignModelId = String(
      defined(
        (await sql(
          'insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id',
          [otherWorkspaceId, foreignVendorId, `${TAG}-FM`, toCodeKey(`${TAG}-FM`), foreignActorId],
        )).rows[0],
      ).id,
    );
    foreignProjectId = String(
      defined(
        (await sql(
          `insert into log_lifecycle.development_project (workspace_id, model_id, kind, owner_actor_id, created_by, updated_by)
           values ($1,$2,'new',$3,$3,$3) returning id`,
          [otherWorkspaceId, foreignModelId, foreignActorId],
        )).rows[0],
      ).id,
    );
  });

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        const triggers: [string, string][] = [
          ['log_lifecycle.development_event', 'development_event_append_only'],
          ['log_lifecycle.gate_decision', 'gate_decision_append_only'],
          ['log_lifecycle.project_material_deletion', 'project_material_deletion_append_only'],
          ['log_lifecycle.round_comment', 'round_comment_append_only'],
          ['log_lifecycle.round_log_file', 'round_log_file_append_only'],
          ['log_lifecycle.round_log_file_deletion', 'round_log_file_deletion_append_only'],
          ['log_lifecycle.validation_issue', 'validation_issue_append_only'],
          ['log_lifecycle.validation_issue_comment', 'validation_issue_comment_append_only'],
          ['log_lifecycle.validation_issue_number', 'validation_issue_number_append_only'],
          ['log_lifecycle.vf_item_decision', 'vf_item_decision_append_only'],
          ['log_lifecycle.vf_item_decision_current', 'vf_item_decision_current_guard'],
          ['log_lifecycle.vf_review_item', 'vf_review_item_append_only'],
          ['log_lifecycle.vf_review_snapshot', 'vf_review_snapshot_append_only'],
        ];
        for (const [table, trigger] of triggers) {
          await client.query(`alter table ${table} disable trigger ${trigger}`);
        }
        const allProjects = [...projectIds, ...(foreignProjectId ? [foreignProjectId] : [])];
        if (allProjects.length) {
          await client.query(
            `delete from log_lifecycle.vf_item_decision_current where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.vf_item_decision where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.vf_review_item where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.vf_review_snapshot where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.execution_attempt where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.execution_request where round_id in (
               select id from log_lifecycle.validation_round where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.gate_decision where round_id in (
               select id from log_lifecycle.validation_round where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.round_comment where round_id in (
               select id from log_lifecycle.validation_round where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.round_log_file_deletion where round_id in (
               select id from log_lifecycle.validation_round where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.round_log_file where round_id in (
               select id from log_lifecycle.validation_round where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.validation_issue_comment where issue_id in (
               select id from log_lifecycle.validation_issue where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.validation_issue_number where issue_id in (
               select id from log_lifecycle.validation_issue where project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query('delete from log_lifecycle.validation_issue where project_id = any($1)', [allProjects]);
          await client.query('delete from log_lifecycle.project_material_deletion where project_id = any($1)', [allProjects]);
          await client.query('delete from log_lifecycle.development_event where project_id = any($1)', [allProjects]);
          await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [allProjects]);
          await client.query('delete from log_lifecycle.development_project where id = any($1)', [allProjects]);
        }
        for (const [table, trigger] of triggers) {
          await client.query(`alter table ${table} enable trigger ${trigger}`);
        }
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      } finally {
        client.release();
      }
      if (attachmentIds.length) await sql('delete from voc.voc_attachments where id = any($1)', [attachmentIds]);
      if (softwareIds.length) {
        await sql("delete from knowledge.object_access_rule where target_kind = 'software' and target_id = any($1)", [softwareIds]);
        await sql('delete from knowledge.software_version where id = any($1)', [softwareIds]);
      }
      const allModels = [...modelIds, ...(foreignModelId ? [foreignModelId] : [])];
      if (allModels.length) await sql('delete from knowledge.equipment_model where id = any($1)', [allModels]);
      const allVendors = [vendorId, ...(foreignVendorId ? [foreignVendorId] : [])].filter(Boolean);
      if (allVendors.length) await sql('delete from knowledge.vendor where id = any($1)', [allVendors]);
      const allActors = [...actorIds, ...(foreignActorId ? [foreignActorId] : [])];
      for (const [table, key] of [
        ['permission.permission_grants', 'actor_id'],
        ['core.idempotency_keys', 'actor_id'],
        ['core.audit_log', 'actor_id'],
        ['core.sessions', 'actor_id'],
        ['core.actors', 'id'],
      ]) {
        if (allActors.length) await sql(`delete from ${table} where ${key} = any($1)`, [allActors]);
      }
      if (otherWorkspaceId) await sql('delete from core.workspaces where id = $1', [otherWorkspaceId]);
    } finally {
      await app?.close();
      await db?.close();
      await migrate.close();
    }
  });

  it('orders open projects by recent activity across write categories before limiting, ignoring model edits and reads', async () => {
    // Create 5 projects with alphabetical codes A..E so code order is A, B, C, D, E.
    const a = await createProject(`${TAG}-A-01`, { kickoff: true });
    await sleep(15);
    const b = await createProject(`${TAG}-B-02`, { kickoff: true });
    await sleep(15);
    const c = await createProject(`${TAG}-C-03`, { kickoff: true });
    await sleep(15);
    const d = await createProject(`${TAG}-D-04`, { kickoff: true });
    await sleep(15);
    const e = await createProject(`${TAG}-E-05`, { kickoff: true });

    const ids = [a.modelId, b.modelId, c.modelId, d.modelId, e.modelId];
    const readTop4 = (page = 0, pageSize = 4) =>
      queryModels({
        page,
        pageSize,
        includeClosedProjects: false,
        filters: [
          { id: 'id', op: 'in', value: ids },
          { id: 'stage', op: 'isNotEmpty' },
        ],
        sorting: [{ id: 'projectActivity', desc: true }],
      });

    // Initially ordered newest-created first: E, D, C, B (total 5), page 1 has A.
    const initial = await readTop4(0, 4);
    expect(initial.outcome, JSON.stringify(initial)).toBe('ok');
    expect(initial.data.total).toBe(5);
    expect(initial.data.rows.map((r) => r.code)).toEqual([e.code, d.code, c.code, b.code]);
    expect((await readTop4(1, 4)).data.rows.map((r) => r.code)).toEqual([a.code]);

    // Default sort (other consumers) still orders by model code A, B, C, D, E.
    const defaultOrder = await queryModels({
      page: 0,
      pageSize: 10,
      filters: [{ id: 'id', op: 'in', value: ids }],
    });
    expect(defaultOrder.data.rows.map((r) => r.code)).toEqual([a.code, b.code, c.code, d.code, e.code]);

    // Editing equipment_model.updated_at on A must NOT promote A under projectActivity,
    // while sorting by updatedAt still uses equipment_model.updated_at.
    await sleep(15);
    await sql(`update knowledge.equipment_model set updated_at = now() + interval '1 hour' where id = $1`, [a.modelId]);
    expect((await readTop4(0, 4)).data.rows.map((r) => r.code)).toEqual([e.code, d.code, c.code, b.code]);
    const byModelUpdatedAt = await queryModels({
      page: 0,
      pageSize: 5,
      filters: [{ id: 'id', op: 'in', value: ids }],
      sorting: [{ id: 'updatedAt', desc: true }],
    });
    expect(byModelUpdatedAt.data.rows[0]?.code).toBe(a.code);

    // Reading A does NOT count as activity.
    await queryRead('projectDetail', { projectId: a.projectId });
    await queryRead('rounds', { projectId: a.projectId });
    await queryRead('projectEvents', { projectId: a.projectId, page: 0, pageSize: 25 });
    await queryRead('projectMaterials', { projectId: a.projectId });
    await queryRead('roundWorkspace', { projectId: a.projectId });
    expect((await readTop4(0, 4)).data.rows.map((r) => r.code)).toEqual([e.code, d.code, c.code, b.code]);

    // 1. Equipment material attach on A promotes A to #1.
    await sleep(15);
    const matId = await stageAttachment({ profile: 'default', name: 'guide.txt' });
    expect((await act('projectMaterialAttach', { projectId: a.projectId, attachmentIds: [matId] })).outcome).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(a.code);

    // 2. Opening a Round with received logs on B promotes B to #1.
    await sleep(15);
    const logArchiveId = await stageAttachment({ profile: 'log-archive', name: 'batch.gz' });
    const roundB = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: b.projectId,
      logUploads: { attachmentIds: [logArchiveId] },
    });
    expect(roundB.outcome, JSON.stringify(roundB)).toBe('ok');
    roundIds.push(roundB.data.roundId);
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(b.code);

    // 3. Execution request on C promotes C to #1.
    await sleep(15);
    const roundC = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: c.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/c.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(roundC.outcome, JSON.stringify(roundC)).toBe('ok');
    roundIds.push(roundC.data.roundId);
    await sleep(15);
    const reqC = await act<{ requestId: string }>('requestCreate', { roundId: roundC.data.roundId, priority: 1, immediate: false });
    expect(reqC.outcome, JSON.stringify(reqC)).toBe('ok');
    requestIds.push(reqC.data.requestId);
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(c.code);

    // 4. VF item decision on D promotes D to #1.
    await sleep(15);
    const roundD = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: d.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/d.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(roundD.outcome, JSON.stringify(roundD)).toBe('ok');
    roundIds.push(roundD.data.roundId);
    const vf = await seedVfSnapshot(roundD.data.roundId, new Date(Date.now() - 60_000));
    await sleep(15);
    const decideD = await act('itemDecide', {
      requestId: vf.requestId,
      itemId: vf.itemId,
      verdictRevision: vf.verdictRevision,
      snapshotDigest: DIGEST,
      claimDigest: DIGEST,
      membershipDigest: DIGEST,
      evidenceDigest: DIGEST,
      ruleDigest: DIGEST,
      expectedVersion: 0,
      choice: 'confirm',
      reason: '결정 기록',
    });
    expect(decideD.outcome, JSON.stringify(decideD)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(d.code);

    // 5. Gate decision on B promotes B to #1 (wait past Node/Postgres VM clock skew from itemDecide's app-clock recordedAt).
    const recordedAt = (decideD.data as { recordedAt: string }).recordedAt;
    while (Date.parse(String(defined((await sql('select now() as n')).rows[0]).n)) <= Date.parse(recordedAt)) {
      await sleep(25);
    }
    const gateB = await act(
      'gateDecide',
      { roundId: roundB.data.roundId, targetStage: 'alpha', decision: 'rejected', reason: '재확인' },
      { expectedVersion: b.version },
    );
    expect(gateB.outcome, JSON.stringify(gateB)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(b.code);

    // 6. Registered issue & comment on C promotes C to #1.
    await sleep(15);
    const issueC = await act<{ id: string }>('validationIssueRegister', {
      projectId: c.projectId,
      firstRoundId: roundC.data.roundId,
      title: '타이밍 확인',
      body: '설명 본문',
    });
    expect(issueC.outcome, JSON.stringify(issueC)).toBe('ok');
    issueIds.push(issueC.data.id);
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(c.code);

    await sleep(15);
    const roundCommentB = await act('roundDiscussionComment', { roundId: roundB.data.roundId, body: '차수 코멘트' });
    expect(roundCommentB.outcome, JSON.stringify(roundCommentB)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(b.code);

    await sleep(15);
    const issueCommentC = await act('validationIssueComment', { issueId: issueC.data.id, body: '이슈 댓글' });
    expect(issueCommentC.outcome, JSON.stringify(issueCommentC)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(c.code);

    // 7. Result send on D promotes D to #1.
    await sleep(15);
    const sendD = await act('roundResultSend', { roundId: roundD.data.roundId, recipient: '검토팀' });
    expect(sendD.outcome, JSON.stringify(sendD)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(d.code);

    // 8. Equipment material delete on A promotes A to #1.
    await sleep(15);
    const delMatA = await act('projectMaterialDelete', { projectId: a.projectId, attachmentId: matId, reason: '오래된 자료 교체' });
    expect(delMatA.outcome, JSON.stringify(delMatA)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(a.code);

    // 9. Round close on D promotes D to #1; received log delete on B promotes B to #1.
    await sleep(15);
    const closeD = await act('roundClose', { id: roundD.data.roundId }, { expectedVersion: roundD.data.version });
    expect(closeD.outcome, JSON.stringify(closeD)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(d.code);

    await sleep(15);
    const delLogB = await act('roundLogFileDelete', { attachmentId: logArchiveId, reason: '잘못 올린 묶음 제거' });
    expect(delLogB.outcome, JSON.stringify(delLogB)).toBe('ok');
    expect((await readTop4(0, 4)).data.rows[0]?.code).toBe(b.code);

    // Full order is now B, D, A, C (top 4), with E on page 1 (5th).
    expect((await readTop4(0, 4)).data.rows.map((r) => r.code)).toEqual([b.code, d.code, a.code, c.code]);
    expect((await readTop4(1, 4)).data.rows.map((r) => r.code)).toEqual([e.code]);
  });

  it('orders ties and models without activity by model code then id, with stable paging', async () => {
    const fixedTime = new Date('2026-12-01T00:00:00.000Z');
    const noProjZ = await createModel(`${TAG}-TIE-Z`);
    const noProjA = await createModel(`${TAG}-TIE-A`);
    const tieM2 = await createModel(`${TAG}-TIE-2`);
    const tieM1 = await createModel(`${TAG}-TIE-1`);

    for (const model of [tieM2, tieM1]) {
      const { rows } = await sql(
        `insert into log_lifecycle.development_project (workspace_id, model_id, kind, owner_actor_id, created_by, updated_by, created_at, updated_at)
         values ($1, $2, 'new', $3, $3, $3, $4, $4) returning id`,
        [WORKSPACE_ID, model.id, admin.id, fixedTime],
      );
      projectIds.push(String(defined(rows[0]).id));
    }

    const ids = [noProjZ.id, noProjA.id, tieM2.id, tieM1.id];
    const page0 = await queryModels({
      page: 0,
      pageSize: 2,
      filters: [{ id: 'id', op: 'in', value: ids }],
      sorting: [{ id: 'projectActivity', desc: true }],
    });
    const page1 = await queryModels({
      page: 1,
      pageSize: 2,
      filters: [{ id: 'id', op: 'in', value: ids }],
      sorting: [{ id: 'projectActivity', desc: true }],
    });

    expect(page0.outcome).toBe('ok');
    expect(page0.data.total).toBe(4);
    expect(page1.data.total).toBe(4);
    // Projects with equal timestamp come first ordered by code (TIE-1, TIE-2),
    // then models without a project (no activity) ordered by code (TIE-A, TIE-Z).
    expect([...page0.data.rows, ...page1.data.rows].map((r) => r.code)).toEqual([
      tieM1.code,
      tieM2.code,
      noProjA.code,
      noProjZ.code,
    ]);
  });

  it('does not leak activity on a hidden Round through the order for a viewer who cannot read that Round', async () => {
    // Project X starts with a restricted software version, opens a Round pinned to that restricted SW,
    // and then clears project.softwareId so `viewer` can read Project X (but NOT the restricted Round).
    const modelX = await createModel(`${TAG}-VIS-X`);
    const restrictedSw = await createSoftware(modelX.id, 'secret-1.0', 'restricted');
    const createdX = await act<{ projectId: string; version: string }>('projectCreate', {
      modelId: modelX.id,
      softwareId: restrictedSw,
      kind: 'new',
      ownerActorId: admin.id,
    });
    expect(createdX.outcome).toBe('ok');
    projectIds.push(createdX.data.projectId);

    const hiddenRound = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: createdX.data.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/secret.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(hiddenRound.outcome).toBe('ok');
    roundIds.push(hiddenRound.data.roundId);

    // Detach restricted software from the project so `viewer` can see Project X.
    const clearSw = await act<{ version: string }>(
      'projectUpdate',
      { id: createdX.data.projectId, softwareId: null },
      { expectedVersion: createdX.data.version },
    );
    expect(clearSw.outcome).toBe('ok');

    // Create Project Y later so Project Y is newer for `viewer`.
    await sleep(20);
    const projY = await createProject(`${TAG}-VIS-Y`);

    // Now perform NEW activity strictly on Project X's HIDDEN Round: request, comment, result send, and rejected Gate.
    await sleep(20);
    const hiddenReq = await act<{ requestId: string }>('requestCreate', { roundId: hiddenRound.data.roundId, priority: 1, immediate: false });
    expect(hiddenReq.outcome).toBe('ok');
    requestIds.push(hiddenReq.data.requestId);
    expect((await act('roundDiscussionComment', { roundId: hiddenRound.data.roundId, body: '비공개 차수 댓글' })).outcome).toBe('ok');
    expect((await act('roundResultSend', { roundId: hiddenRound.data.roundId, recipient: '내부' })).outcome).toBe('ok');
    const hiddenGate = await act(
      'gateDecide',
      { roundId: hiddenRound.data.roundId, targetStage: 'kickoff', decision: 'rejected', reason: '비공개 차수 거절' },
      { expectedVersion: clearSw.data.version },
    );
    expect(hiddenGate.outcome, JSON.stringify(hiddenGate)).toBe('ok');

    const params = {
      page: 0,
      pageSize: 4,
      includeClosedProjects: false,
      filters: [
        { id: 'id', op: 'in', value: [modelX.id, projY.modelId] },
        { id: 'stage', op: 'isNotEmpty' },
      ],
      sorting: [{ id: 'projectActivity', desc: true }],
    };

    // Admin sees the hidden Round -> Project X is #1.
    const adminRes = await queryModels(params, admin);
    expect(adminRes.data.rows.map((r) => r.code)).toEqual([modelX.code, projY.code]);

    // Viewer cannot read the hidden Round -> Project X's hidden Round activity MUST NOT promote X ahead of Y.
    const viewerRes = await queryModels(params, viewer);
    expect(viewerRes.data.rows.map((r) => r.code)).toEqual([projY.code, modelX.code]);
  });

  it('matches the mock host ordering, tie-breaking, paging and hidden-round visibility (server conformance)', async () => {
    // Run the same sequence on the real server and the mock host and compare ordered model codes + totals + pages.
    mockModule.resetLifecycle();
    const mockRead = (params: Record<string, unknown>, actor: MockRoleId = 'admin') =>
      defined(mockModule.logLifecycleMock.find((e) => e.spec.id === 'logLifecycle.models'))
        .handle({ params, context: emptyGlobal, equipment: [], actor }) as ModelPage;
    const mockAct = (name: string, input: Record<string, unknown>, actor: MockRoleId = 'admin') =>
      defined(mockModule.logModelsActionsMock.find((a) => a.spec.id === `logLifecycle.${name}`))
        .handle({ input, actor, scopeId: null });

    const code1 = `${TAG}-CONF-1`;
    const code2 = `${TAG}-CONF-2`;
    const code3 = `${TAG}-CONF-3`;
    const codes = [code1, code2, code3] as const;

    // Server setup: 3 projects created in order 1, 2, 3.
    const s1 = await createProject(code1, { kickoff: true });
    await sleep(15);
    const s2 = await createProject(code2, { kickoff: true });
    await sleep(15);
    const s3 = await createProject(code3, { kickoff: true });

    // Mock setup: 3 matching models + projects created in the same order 1, 2, 3.
    const mockModelIds: string[] = [];
    const mockProjectIds: string[] = [];
    for (const code of codes) {
      const staged = mockFixtures.stageLifecycleFixture({ withoutProject: true });
      const m = defined(mockFixtures.models.find((row) => row.id === staged.modelId));
      m.code = code;
      m.name = code;
      mockModelIds.push(m.id);
      const created = mockAct('projectCreate', { modelId: m.id, ownerActorId: 'admin', kind: 'new', kickoff: { reason: '등록 시작' } });
      mockProjectIds.push((created.data as { projectId: string }).projectId);
      await sleep(15);
    }

    // Mutate project 1 on both server and mock (roundOpen + requestCreate) so order becomes [1, 3, 2].
    const sr1 = await act<{ roundId: string }>('roundOpen', {
      projectId: s1.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/conf.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(sr1.outcome).toBe('ok');
    roundIds.push(sr1.data.roundId);
    const sq1 = await act<{ requestId: string }>('requestCreate', { roundId: sr1.data.roundId, priority: 1, immediate: false });
    expect(sq1.outcome).toBe('ok');
    requestIds.push(sq1.data.requestId);

    const mr1 = mockAct('roundOpen', {
      projectId: defined(mockProjectIds[0]),
      sampleSet: { files: [{ fileRef: `s3://${TAG}/conf.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    mockAct('requestCreate', { roundId: (mr1.data as { roundId: string }).roundId, priority: 1, immediate: false });

    // Bump model.updatedAt on project 2 on both server and mock (must NOT change projectActivity order).
    await sql(`update knowledge.equipment_model set updated_at = now() + interval '2 hours' where id = $1`, [s2.modelId]);
    defined(mockFixtures.models.find((row) => row.id === mockModelIds[1])).updatedAt = '2099-01-01T00:00:00.000Z';

    const serverIds = [s1.modelId, s2.modelId, s3.modelId];
    const queryFor = (ids: string[], page: number, pageSize: number, sorting?: { id: string; desc: boolean }[]) => ({
      page,
      pageSize,
      includeClosedProjects: false,
      filters: [
        { id: 'id', op: 'in', value: ids },
        { id: 'stage', op: 'isNotEmpty' },
      ],
      ...(sorting ? { sorting } : {}),
    });

    // Compare activity order across pages (pageSize=2: page 0 = [1, 3], page 1 = [2], total = 3).
    const sPage0 = (await queryModels(queryFor(serverIds, 0, 2, [{ id: 'projectActivity', desc: true }]))).data;
    const sPage1 = (await queryModels(queryFor(serverIds, 1, 2, [{ id: 'projectActivity', desc: true }]))).data;
    const mPage0 = mockRead(queryFor(mockModelIds, 0, 2, [{ id: 'projectActivity', desc: true }]));
    const mPage1 = mockRead(queryFor(mockModelIds, 1, 2, [{ id: 'projectActivity', desc: true }]));

    expect(sPage0.total).toBe(3);
    expect(mPage0.total).toBe(sPage0.total);
    expect(sPage0.rows.map((r) => r.code)).toEqual([codes[0], codes[2]]);
    expect(mPage0.rows.map((r) => r.code)).toEqual(sPage0.rows.map((r) => r.code));
    expect(sPage1.rows.map((r) => r.code)).toEqual([codes[1]]);
    expect(mPage1.rows.map((r) => r.code)).toEqual(sPage1.rows.map((r) => r.code));

    // Compare code sort preservation on both server and mock.
    const sCode = (await queryModels(queryFor(serverIds, 0, 10, [{ id: 'code', desc: false }]))).data;
    const mCode = mockRead(queryFor(mockModelIds, 0, 10, [{ id: 'code', desc: false }]));
    expect(sCode.rows.map((r) => r.code)).toEqual(codes);
    expect(mCode.rows.map((r) => r.code)).toEqual(sCode.rows.map((r) => r.code));
  });
});
