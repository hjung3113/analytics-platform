import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { emptyGlobal } from '@ap/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { executionAttempts, executionRequests, vfFollowupRequests } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { devLogExplorerServerOptions } from '../../../test-support/log-explorer-dev-assembly.js';
import { inspectLogArchive } from '../../attachments/index.js';
import { sampleSetOf, syntheticFixture } from '../../log-explorer/adapters/synthetic/index.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { readFrozenVfApplyDelivery } from '../repositories/vf-followup-worker.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const TAG = `ACT4133-${randomUUID().slice(0, 6).toUpperCase()}`;
const DIGEST = 'a'.repeat(64);
const SYNTH_SET = sampleSetOf(syntheticFixture('typical'));
const SYNTH_FILE = defined(SYNTH_SET.files[0]);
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
  handle: (args: { input: Record<string, unknown>; actor: MockRoleId; scopeId: null }) => { data: unknown; version?: string | null };
}

const mockIndexUrl = fileURLToPath(new URL('../../../../../../menus/log-dev/log-models/src/mock/index.ts', import.meta.url));
const mockFixturesUrl = fileURLToPath(new URL('../../../../../../menus/log-dev/log-models/src/mock/fixtures.ts', import.meta.url));
const mockAnalysisUrl = fileURLToPath(new URL('../../../../../../menus/log-dev/log-analysis/src/mock/index.ts', import.meta.url));

const mockModule = (await import(mockIndexUrl)) as {
  logLifecycleMock: readonly MockEndpointLike[];
  logModelsActionsMock: readonly MockActionLike[];
  resetLifecycle: () => void;
  setProjectMockSoftwareCatalog: (read: (modelId: string) => readonly { id: string; versionLabel: string }[]) => void;
  setMockSoftwareReaders: (softwareId: string, readers: readonly MockRoleId[]) => void;
  recordMockRoundEvidenceRefs: (
    roundId: string,
    refs: readonly { fileRef: string; line: number; fileSha256: string }[],
    actor: MockRoleId,
    at?: string,
  ) => number;
};
const mockFixtures = (await import(mockFixturesUrl)) as {
  models: { id: string; code: string; name: string; vendorName: string; vendorId: string; processes: unknown[]; updatedAt: string }[];
  projects: { id: string; modelId: string; softwareId: string | null; stage: string; version: string; openRound: { id: string; seq: number } | null }[];
  rounds: { id: string; projectId: string; seq: number; status: string; ownerModelId: string; ownerSoftwareId: string | null; createdAt: string; gateDecisions: unknown[] }[];
  requests: { id: string; roundId: string; projectId: string; modelId: string; createdAt: string; attempts: { id: string; startedAt: string; endedAt: string | null }[] }[];
  events: { id: string; projectId: string; kind: string; at: string }[];
  stageLifecycleFixture: (options?: { withoutProject?: boolean; noOpenRound?: boolean; roundOwnerReaders?: readonly MockRoleId[] }) => {
    modelId: string;
    projectId: string;
    roundId: string;
    requestId: string;
  };
};
const mockAnalysis = (await import(mockAnalysisUrl)) as {
  logAnalysisActionsMock: readonly MockActionLike[];
  resetExplorer: () => void;
  setExplorerMockRoundHandoff: (
    sink: ((roundId: string, refs: readonly { fileRef: string; line: number; fileSha256: string }[], actor: MockRoleId, at: string) => void) | null,
  ) => void;
};

describe.skipIf(!runIntegration)('logLifecycle.models projectActivity sorting (#4133)', { timeout: 60_000 }, () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let viewer: Person;
  let vendorId = '';
  let vendorId2 = '';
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
  const investigationIds: string[] = [];
  let seq = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);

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

  async function queryRead<T = unknown>(endpoint: string, params: Record<string, unknown>, who: Person = admin): Promise<Answer<T>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { 'content-type': 'application/json', cookie: who.cookie },
      payload: JSON.stringify({ endpoint: `logLifecycle.${endpoint}`, context: {}, params }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  async function actFull<T = Record<string, unknown>>(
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
        action,
        context: {},
        input,
        idempotencyKey: opts.key ?? randomUUID(),
        ...(opts.expectedVersion === undefined ? {} : { expectedVersion: opts.expectedVersion }),
      }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  const act = <T = Record<string, unknown>>(
    action: string,
    input: Record<string, unknown>,
    opts: { who?: Person; expectedVersion?: string; key?: string } = {},
  ) => actFull<T>(`logLifecycle.${action}`, input, opts);

  async function createModel(code: string, extra: { updatedAt?: Date; vendor?: string } = {}) {
    const { rows } = await sql(
      `insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by, updated_at)
       values ($1, $2, $3, $4, $3, $5, $5, $6) returning id`,
      [WORKSPACE_ID, extra.vendor ?? vendorId, code, toCodeKey(code), admin.id, extra.updatedAt ?? new Date()],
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

  async function createProject(code: string, opts: { softwareId?: string | null; kickoff?: boolean; vendor?: string } = {}) {
    const model = await createModel(code, { vendor: opts.vendor });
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

  let bumpSeq = 1;
  async function bumpProject(project: { projectId: string; version: string }) {
    const day = String((bumpSeq++ % 28) + 1).padStart(2, '0');
    const month = String((Math.floor(bumpSeq / 28) % 12) + 1).padStart(2, '0');
    const year = 2028 + Math.floor(bumpSeq / 336);
    const updated = await act<{ version: string }>(
      'projectUpdate',
      { id: project.projectId, targetDate: `${year}-${month}-${day}` },
      { expectedVersion: project.version },
    );
    expect(updated.outcome, JSON.stringify(updated)).toBe('ok');
    project.version = updated.data.version;
    return updated.data.version;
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

  async function seedVfSnapshot(roundId: string, recordedAt = new Date(), extraItems: string[] = []) {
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
    const attemptId = defined(att).id;
    const verdictRevision = `rev-${randomUUID().slice(0, 8)}`;
    const itemId = `item-${randomUUID().slice(0, 8)}`;
    const allItemIds = [itemId, ...extraItems];
    await insertVfReviewSnapshot(
      migrate.db,
      { workspaceId: WORKSPACE_ID, requestId, attemptId },
      {
        schemaVersion: 1,
        verdictRevision,
        snapshotDigest: DIGEST,
        items: allItemIds.map((id) => ({
          itemId: id,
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
        })),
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
    return { requestId, attemptId, verdictRevision, itemId, extraItems };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({
      config: loadConfig(),
      dbHandle: db,
      logExplorer: devLogExplorerServerOptions({ allows: async () => true }, 'typical'),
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
    for (const capability of [
      'lifecycle.item.decide',
      'lifecycle.followup.request',
      'lifecycle.gate.decide',
      'lifecycle.issue.contribute',
      'lifecycle.issue.link',
      'explorer.investigate',
      'explorer.handoff',
    ]) {
      await sql(
        'insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1, $2, $3, $4)',
        [WORKSPACE_ID, admin.id, capability, admin.id],
      );
    }

    vendorId = String(
      defined(
        (await sql(
          'insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
          [WORKSPACE_ID, `${TAG}-V1`, toCodeKey(`${TAG}-V1`), admin.id],
        )).rows[0],
      ).id,
    );
    vendorId2 = String(
      defined(
        (await sql(
          'insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id',
          [WORKSPACE_ID, `${TAG}-V2`, toCodeKey(`${TAG}-V2`), admin.id],
        )).rows[0],
      ).id,
    );

    // Foreign workspace fixture with a future activity timestamp so removing any workspace guard immediately surfaces it at #1.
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
          `insert into log_lifecycle.development_project (workspace_id, model_id, kind, owner_actor_id, created_by, updated_by, created_at, updated_at)
           values ($1,$2,'new',$3,$3,$3, now() + interval '1 day', now() + interval '1 day') returning id`,
          [otherWorkspaceId, foreignModelId, foreignActorId],
        )).rows[0],
      ).id,
    );
  });

  beforeEach(async () => {
    if (actorIds.length) {
      await sql('delete from core.rate_limits where key = any($1)', [actorIds.map((id) => `${WORKSPACE_ID}:${id}`)]);
    }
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
          ['log_lifecycle.round_evidence_ref', 'round_evidence_ref_append_only'],
          ['log_lifecycle.round_log_file', 'round_log_file_append_only'],
          ['log_lifecycle.round_log_file_deletion', 'round_log_file_deletion_append_only'],
          ['log_lifecycle.validation_issue', 'validation_issue_append_only'],
          ['log_lifecycle.validation_issue_comment', 'validation_issue_comment_append_only'],
          ['log_lifecycle.validation_issue_number', 'validation_issue_number_append_only'],
          ['log_lifecycle.validation_issue_occurrence', 'validation_issue_occurrence_append_only'],
          ['log_lifecycle.vf_item_decision', 'vf_item_decision_append_only'],
          ['log_lifecycle.vf_item_decision_current', 'vf_item_decision_current_guard'],
          ['log_lifecycle.vf_item_issue_link', 'vf_item_issue_link_append_only'],
          ['log_lifecycle.vf_review_item', 'vf_review_item_append_only'],
          ['log_lifecycle.vf_review_snapshot', 'vf_review_snapshot_append_only'],
        ];
        for (const [table, trigger] of triggers) {
          await client.query(`alter table ${table} disable trigger ${trigger}`);
        }
        if (investigationIds.length) {
          await client.query('delete from log_explorer.investigation where id = any($1)', [investigationIds]);
        }
        const allProjects = [...projectIds, ...(foreignProjectId ? [foreignProjectId] : [])];
        if (allProjects.length) {
          await client.query(
            `delete from log_lifecycle.vf_followup_request where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
          await client.query(
            `delete from log_lifecycle.vf_item_issue_link where request_id in (
               select q.id from log_lifecycle.execution_request q
               join log_lifecycle.validation_round r on r.id = q.round_id
               where r.project_id = any($1)
             )`,
            [allProjects],
          );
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
            `delete from log_lifecycle.round_evidence_ref where round_id in (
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
            `delete from log_lifecycle.validation_issue_occurrence where issue_id in (
               select id from log_lifecycle.validation_issue where project_id = any($1)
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
      const allVendors = [vendorId, vendorId2, ...(foreignVendorId ? [foreignVendorId] : [])].filter(Boolean);
      if (allVendors.length) await sql('delete from knowledge.vendor where id = any($1)', [allVendors]);
      const allActors = [...actorIds, ...(foreignActorId ? [foreignActorId] : [])];
      if (actorIds.length) {
        await sql('delete from core.rate_limits where key = any($1)', [actorIds.map((id) => `${WORKSPACE_ID}:${id}`)]);
      }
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

  it('projects a complete model row on an activity-sorted page before any Round exists', async () => {
    const project = await createProject(`${TAG}-projection`);
    const vendor = defined((await sql('select name from knowledge.vendor where id = $1', [vendorId])).rows[0]);
    const page = await queryModels({
      filters: [{ id: 'id', op: 'in', value: [project.modelId] }],
      sorting: [{ id: 'projectActivity', desc: true }],
    });
    expect(page.outcome).toBe('ok');
    expect(page.data).toEqual({ total: 1, rows: [{
      id: project.modelId, code: project.code, name: project.code, active: true, version: '1',
      vendorId, vendorName: vendor.name, processes: [], createdAt: expect.any(String), updatedAt: expect.any(String),
      validation: 'none', pendingRequests: 0, gateDecision: null,
      project: { projectId: project.projectId, stage: 'registered', kind: 'new', ownerActorId: admin.id, latestRound: null },
    }] });
  });

  it('orders open projects by recent activity across write categories before limiting, ignoring model edits, reads, no-op updates, and foreign workspace rows', async () => {
    // Create 5 projects with alphabetical codes A..E so code order is A, B, C, D, E.
    const a = await createProject(`${TAG}-A-01`, { kickoff: true });
    const b = await createProject(`${TAG}-B-02`, { kickoff: true });
    const c = await createProject(`${TAG}-C-03`, { kickoff: true });
    const d = await createProject(`${TAG}-D-04`, { kickoff: true });
    const e = await createProject(`${TAG}-E-05`, { kickoff: true });

    // Include the selectable foreign-workspace model (whose project has a future timestamp) in every query.
    const ids = [a.modelId, b.modelId, c.modelId, d.modelId, e.modelId, foreignModelId];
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
    const top1 = async () => (await readTop4(0, 4)).data.rows[0]?.code;

    // Initially ordered newest-created first: E, D, C, B (total 5; foreignModelId excluded), page 1 has A.
    const initial = await readTop4(0, 4);
    expect(initial.outcome, JSON.stringify(initial)).toBe('ok');
    expect(initial.data.total).toBe(5);
    expect(initial.data.rows.map((r) => r.code)).toEqual([e.code, d.code, c.code, b.code]);
    expect((await readTop4(1, 4)).data.rows.map((r) => r.code)).toEqual([a.code]);

    // Default sort (other consumers) still orders by model code A, B, C, D, E (foreignModelId excluded).
    const defaultOrder = await queryModels({
      page: 0,
      pageSize: 10,
      filters: [{ id: 'id', op: 'in', value: ids }],
    });
    expect(defaultOrder.data.total).toBe(5);
    expect(defaultOrder.data.rows.map((r) => r.code)).toEqual([a.code, b.code, c.code, d.code, e.code]);

    // Editing equipment_model.updated_at on A must NOT promote A under projectActivity,
    // while sorting by updatedAt still uses equipment_model.updated_at.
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

    // No-op projectUpdate on A does NOT promote A above E.
    const noopA = await act<{ version: string }>('projectUpdate', { id: a.projectId, ownerActorId: admin.id }, { expectedVersion: a.version });
    expect(noopA.outcome).toBe('ok');
    expect(noopA.data.version).toBe(a.version);
    expect(await top1()).toBe(e.code);

    // 1. Equipment material attach on A (E is strictly above A immediately before).
    expect(await top1()).toBe(e.code);
    const matId = await stageAttachment({ profile: 'default', name: 'guide.txt' });
    expect((await act('projectMaterialAttach', { projectId: a.projectId, attachmentIds: [matId] })).outcome).toBe('ok');
    expect(await top1()).toBe(a.code);

    // 2. Opening a Round with received logs on B (A is strictly above B immediately before).
    expect(await top1()).toBe(a.code);
    const logArchiveId = await stageAttachment({ profile: 'log-archive', name: 'batch.gz' });
    const roundB = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: b.projectId,
      logUploads: { attachmentIds: [logArchiveId] },
    });
    expect(roundB.outcome, JSON.stringify(roundB)).toBe('ok');
    roundIds.push(roundB.data.roundId);
    expect(await top1()).toBe(b.code);

    // 3. Execution request on C: open Round C first, then put E above C so roundOpen cannot carry requestCreate!
    const roundC = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: c.projectId,
      sampleSet: SYNTH_SET,
    });
    expect(roundC.outcome, JSON.stringify(roundC)).toBe('ok');
    roundIds.push(roundC.data.roundId);
    await bumpProject(e);
    expect(await top1()).toBe(e.code);
    const reqC = await act<{ requestId: string }>('requestCreate', { roundId: roundC.data.roundId, priority: 1, immediate: false });
    expect(reqC.outcome, JSON.stringify(reqC)).toBe('ok');
    requestIds.push(reqC.data.requestId);
    expect(await top1()).toBe(c.code);

    // 4. VF item decision on D: open Round D + seed past snapshot, then put E above D so roundOpen cannot carry itemDecide!
    const roundD = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: d.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/d.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(roundD.outcome, JSON.stringify(roundD)).toBe('ok');
    roundIds.push(roundD.data.roundId);
    const vf = await seedVfSnapshot(roundD.data.roundId, new Date(Date.now() - 60_000));
    await bumpProject(e);
    expect(await top1()).toBe(e.code);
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
    expect(await top1()).toBe(d.code);

    // 5. Gate decision on B immediately after itemDecide (single DB clock, no waiting).
    expect(await top1()).toBe(d.code);
    const gateB = await act(
      'gateDecide',
      { roundId: roundB.data.roundId, targetStage: 'alpha', decision: 'rejected', reason: '재확인' },
      { expectedVersion: b.version },
    );
    expect(gateB.outcome, JSON.stringify(gateB)).toBe('ok');
    expect(await top1()).toBe(b.code);

    // 6. Registered issue on C, Round comment on B, issue comment on C — each with another project at #1 immediately before.
    expect(await top1()).toBe(b.code);
    const issueC = await act<{ id: string }>('validationIssueRegister', {
      projectId: c.projectId,
      firstRoundId: roundC.data.roundId,
      title: '타이밍 확인',
      body: '설명 본문',
    });
    expect(issueC.outcome, JSON.stringify(issueC)).toBe('ok');
    issueIds.push(issueC.data.id);
    expect(await top1()).toBe(c.code);

    const roundCommentB = await act('roundDiscussionComment', { roundId: roundB.data.roundId, body: '차수 코멘트' });
    expect(roundCommentB.outcome, JSON.stringify(roundCommentB)).toBe('ok');
    expect(await top1()).toBe(b.code);

    const issueCommentC = await act('validationIssueComment', { issueId: issueC.data.id, body: '이슈 댓글' });
    expect(issueCommentC.outcome, JSON.stringify(issueCommentC)).toBe('ok');
    expect(await top1()).toBe(c.code);

    // 7. Explorer Round evidence handoff on C: prepare investigation, put E above C first, then hand off!
    const inv = await actFull<{ id: string; version: string }>('logExplorer.investigationCreate', {
      title: '라운드 근거 전달 시험',
      origin: 'round',
      roundId: roundC.data.roundId,
    });
    expect(inv.outcome, JSON.stringify(inv)).toBe('ok');
    investigationIds.push(inv.data.id);
    const refC = { fileRef: SYNTH_FILE.fileRef, line: 12, fileSha256: SYNTH_FILE.sha256 };
    const addedRef = await actFull<{ version: string }>(
      'logExplorer.evidenceAdd',
      { id: inv.data.id, ref: refC },
      { expectedVersion: inv.data.version },
    );
    expect(addedRef.outcome, JSON.stringify(addedRef)).toBe('ok');
    await bumpProject(e);
    expect(await top1()).toBe(e.code);
    const handoffC = await actFull(
      'logExplorer.evidenceHandoff',
      { id: inv.data.id, refs: [refC], target: { kind: 'round', roundId: roundC.data.roundId } },
      { expectedVersion: addedRef.data.version },
    );
    expect(handoffC.outcome, JSON.stringify(handoffC)).toBe('ok');
    expect(await top1()).toBe(c.code);

    // 8. Result send on D promotes D to #1.
    expect(await top1()).toBe(c.code);
    const sendD = await act('roundResultSend', { roundId: roundD.data.roundId, recipient: '검토팀' });
    expect(sendD.outcome, JSON.stringify(sendD)).toBe('ok');
    expect(await top1()).toBe(d.code);

    // 9. Equipment material delete on A promotes A to #1.
    expect(await top1()).toBe(d.code);
    const delMatA = await act('projectMaterialDelete', { projectId: a.projectId, attachmentId: matId, reason: '오래된 자료 교체' });
    expect(delMatA.outcome, JSON.stringify(delMatA)).toBe('ok');
    expect(await top1()).toBe(a.code);

    // 10. Round close on D promotes D to #1; received log delete on B promotes B to #1.
    expect(await top1()).toBe(a.code);
    const closeD = await act('roundClose', { id: roundD.data.roundId }, { expectedVersion: roundD.data.version });
    expect(closeD.outcome, JSON.stringify(closeD)).toBe('ok');
    expect(await top1()).toBe(d.code);

    const delLogB = await act('roundLogFileDelete', { attachmentId: logArchiveId, reason: '잘못 올린 묶음 제거' });
    expect(delLogB.outcome, JSON.stringify(delLogB)).toBe('ok');
    expect(await top1()).toBe(b.code);

    // Full order is now B, D, A, C (top 4), with E on page 1 (5th) and foreignModelId never included.
    const finalPage0 = await readTop4(0, 4);
    const finalPage1 = await readTop4(1, 4);
    expect(finalPage0.data.total).toBe(5);
    expect(finalPage0.data.rows.map((r) => r.code)).toEqual([b.code, d.code, a.code, c.code]);
    expect(finalPage1.data.rows.map((r) => r.code)).toEqual([e.code]);
  });

  it('orders ties (including equal normalized codes across vendors by id) and models without activity, with steady-state paging', async () => {
    const fixedTime = new Date('2026-12-01T00:00:00.000Z');
    const noProjZ = await createModel(`${TAG}-TIE-Z`);
    const noProjA = await createModel(`${TAG}-TIE-A`);
    const tieM2 = await createModel(`${TAG}-TIE-2`);
    const tieM1 = await createModel(`${TAG}-TIE-1`);
    // Two models under different vendors sharing the exact same normalized code_key -> must settle by id asc.
    const eqUpper = await createModel(`${TAG}-TIE-EQ`, { vendor: vendorId });
    const eqLower = await createModel(`${TAG}-tie-eq`, { vendor: vendorId2 });
    const [smallerIdModel, largerIdModel] = eqUpper.id < eqLower.id ? [eqUpper, eqLower] : [eqLower, eqUpper];

    for (const model of [tieM2, tieM1, eqUpper, eqLower]) {
      const { rows } = await sql(
        `insert into log_lifecycle.development_project (workspace_id, model_id, kind, owner_actor_id, created_by, updated_by, created_at, updated_at)
         values ($1, $2, 'new', $3, $3, $3, $4, $4) returning id`,
        [WORKSPACE_ID, model.id, admin.id, fixedTime],
      );
      projectIds.push(String(defined(rows[0]).id));
    }

    // Distinct-code ties + no-project models + selectable foreignModelId (excluded).
    const ids = [noProjZ.id, noProjA.id, tieM2.id, tieM1.id, foreignModelId];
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
    expect([...page0.data.rows, ...page1.data.rows].map((r) => r.code)).toEqual([
      tieM1.code,
      tieM2.code,
      noProjA.code,
      noProjZ.code,
    ]);

    // Equal timestamps + equal normalized code_key -> must settle by id ascending across all sort directions and combinations!
    const eqIds = [largerIdModel.id, smallerIdModel.id, foreignModelId];
    for (const sorting of [
      [{ id: 'projectActivity', desc: true }],
      [{ id: 'projectActivity', desc: false }],
      [{ id: 'code', desc: false }],
      [{ id: 'code', desc: true }],
      [{ id: 'projectActivity', desc: true }, { id: 'code', desc: true }],
    ]) {
      const res = await queryModels({
        page: 0,
        pageSize: 10,
        filters: [{ id: 'id', op: 'in', value: eqIds }],
        sorting,
      });
      expect(res.outcome).toBe('ok');
      expect(res.data.total).toBe(2);
      expect(res.data.rows.map((r) => r.id), JSON.stringify(sorting)).toEqual([smallerIdModel.id, largerIdModel.id]);
    }
  });

  it('does not leak hidden Round, restricted software, hidden issue occurrence, or VF link to hidden issue through projectActivity order', async () => {
    const modelX = await createModel(`${TAG}-VIS-X`);
    const restrictedSw = await createSoftware(modelX.id, 'secret-1.0', 'restricted');
    const createdX = await act<{ projectId: string; version: string }>('projectCreate', {
      modelId: modelX.id,
      kind: 'new',
      ownerActorId: admin.id,
    });
    expect(createdX.outcome).toBe('ok');
    const projX = { modelId: modelX.id, code: modelX.code, projectId: createdX.data.projectId, version: createdX.data.version };
    projectIds.push(projX.projectId);

    // Visible Round V1 on X (no restricted software) and a visible issue registered on V1.
    const visibleRound = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: projX.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/vis-v1.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(visibleRound.outcome).toBe('ok');
    roundIds.push(visibleRound.data.roundId);
    const visIssue = await act<{ id: string }>('validationIssueRegister', {
      projectId: projX.projectId,
      firstRoundId: visibleRound.data.roundId,
      title: '공개 차수 항목',
      body: '공개 항목 본문',
    });
    expect(visIssue.outcome).toBe('ok');
    issueIds.push(visIssue.data.id);
    const vfV1 = await seedVfSnapshot(visibleRound.data.roundId, new Date(Date.now() - 120_000), ['item-vis-link']);

    // Close V1 so we can open hidden Round H2 pinned to restrictedSw, then detach restrictedSw so viewer sees X again.
    expect((await act('roundClose', { id: visibleRound.data.roundId }, { expectedVersion: visibleRound.data.version })).outcome).toBe('ok');

    // Competitor project Y visible to both admin and viewer.
    const projY = await createProject(`${TAG}-VIS-Y`);
    const ids = [projX.modelId, projY.modelId, foreignModelId];
    const queryBoth = (who: Person) =>
      queryModels(
        {
          page: 0,
          pageSize: 4,
          includeClosedProjects: false,
          filters: [
            { id: 'id', op: 'in', value: ids },
            { id: 'stage', op: 'isNotEmpty' },
          ],
          sorting: [{ id: 'projectActivity', desc: true }],
        },
        who,
      );

    // --- Branch (a): Restricted software attach + detach on projectUpdate ---
    await bumpProject(projY);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    const attachSw = await act<{ version: string }>(
      'projectUpdate',
      { id: projX.projectId, softwareId: restrictedSw },
      { expectedVersion: projX.version },
    );
    expect(attachSw.outcome).toBe('ok');
    projX.version = attachSw.data.version;
    // While restrictedSw is attached, viewer cannot see X at all (total drops from 2 to 1).
    expect((await queryBoth(admin)).data.total).toBe(2);
    expect((await queryBoth(viewer)).data.total).toBe(1);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code]);

    // Open hidden Round H2 pinned to restrictedSw, register hidden Issue H on H2, then clear softwareId to null.
    const hiddenRound = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: projX.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/secret-h2.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(hiddenRound.outcome).toBe('ok');
    roundIds.push(hiddenRound.data.roundId);

    const hiddenIssue = await act<{ id: string }>('validationIssueRegister', {
      projectId: projX.projectId,
      firstRoundId: hiddenRound.data.roundId,
      title: '비공개 차수 항목',
      body: '비공개 항목 본문',
    });
    expect(hiddenIssue.outcome).toBe('ok');
    issueIds.push(hiddenIssue.data.id);

    const clearSw = await act<{ version: string }>(
      'projectUpdate',
      { id: projX.projectId, softwareId: null },
      { expectedVersion: projX.version },
    );
    expect(clearSw.outcome).toBe('ok');
    projX.version = clearSw.data.version;
    // Now viewer sees X again (total=2), but the restricted-SW events + hidden Round stay hidden -> Y stays #1 for viewer, X is #1 for admin!
    expect((await queryBoth(admin)).data.total).toBe(2);
    expect((await queryBoth(viewer)).data.total).toBe(2);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    // --- Branch (b): Hidden Round writes (request, comment, result send, rejected Gate) ---
    await bumpProject(projY);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    const hiddenReq = await act<{ requestId: string }>('requestCreate', { roundId: hiddenRound.data.roundId, priority: 1, immediate: false });
    expect(hiddenReq.outcome).toBe('ok');
    requestIds.push(hiddenReq.data.requestId);
    expect((await act('roundDiscussionComment', { roundId: hiddenRound.data.roundId, body: '비공개 차수 댓글' })).outcome).toBe('ok');
    expect((await act('roundResultSend', { roundId: hiddenRound.data.roundId, recipient: '내부' })).outcome).toBe('ok');
    const hiddenGate = await act<{ version: string }>(
      'gateDecide',
      { roundId: hiddenRound.data.roundId, targetStage: 'kickoff', decision: 'rejected', reason: '비공개 차수 거절' },
      { expectedVersion: projX.version },
    );
    expect(hiddenGate.outcome, JSON.stringify(hiddenGate)).toBe('ok');
    projX.version = hiddenGate.data.version;
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    // --- Branch (c): Visible issue with a hidden occurrence ---
    await bumpProject(projY);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    const hiddenOcc = await act('validationIssueLinkOccurrence', {
      issueId: visIssue.data.id,
      roundId: hiddenRound.data.roundId,
    });
    expect(hiddenOcc.outcome, JSON.stringify(hiddenOcc)).toBe('ok');
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    // --- Branch (d): VF link on visible Round V1 to HIDDEN issue H (on H2) + verify linked issue read ---
    await bumpProject(projY);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    const linkHidden = await act(
      'vfItemLinkIssue',
      { requestId: vfV1.requestId, itemId: vfV1.itemId, issueId: hiddenIssue.data.id },
      { expectedVersion: 'unlinked' },
    );
    expect(linkHidden.outcome, JSON.stringify(linkHidden)).toBe('ok');

    // Verify linked issue read (`vfReviewItems`): admin sees visible + id, viewer sees hidden + null.
    const adminVf = await queryRead<{ rows: { itemId: string; issueLink: string; validationIssueId: string | null }[] }>(
      'vfReviewItems',
      { roundId: visibleRound.data.roundId, requestId: vfV1.requestId, attemptId: vfV1.attemptId },
      admin,
    );
    const viewerVf = await queryRead<{ rows: { itemId: string; issueLink: string; validationIssueId: string | null }[] }>(
      'vfReviewItems',
      { roundId: visibleRound.data.roundId, requestId: vfV1.requestId, attemptId: vfV1.attemptId },
      viewer,
    );
    expect(adminVf.data.rows.find((r) => r.itemId === vfV1.itemId)).toMatchObject({
      issueLink: 'visible',
      validationIssueId: hiddenIssue.data.id,
    });
    expect(viewerVf.data.rows.find((r) => r.itemId === vfV1.itemId)).toMatchObject({
      issueLink: 'hidden',
      validationIssueId: null,
    });
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    // --- Branch (e): VF link on visible Round V1 to VISIBLE issue I -> promotes for BOTH admin and viewer ---
    await bumpProject(projY);
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projY.code, projX.code]);

    const linkVisible = await act(
      'vfItemLinkIssue',
      { requestId: vfV1.requestId, itemId: 'item-vis-link', issueId: visIssue.data.id },
      { expectedVersion: 'unlinked' },
    );
    expect(linkVisible.outcome, JSON.stringify(linkVisible)).toBe('ok');
    expect((await queryBoth(admin)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
    expect((await queryBoth(viewer)).data.rows.map((r) => r.code)).toEqual([projX.code, projY.code]);
  });

  it('matches the mock host ordering, tie-breaking, paging and hidden-round/software/issue visibility for both admin and viewer (server conformance)', async () => {
    mockModule.resetLifecycle();
    mockAnalysis.resetExplorer();
    mockAnalysis.setExplorerMockRoundHandoff(mockModule.recordMockRoundEvidenceRefs);
    try {
      const mockRead = (params: Record<string, unknown>, actor: MockRoleId = 'admin') =>
        defined(mockModule.logLifecycleMock.find((e) => e.spec.id === 'logLifecycle.models'))
          .handle({ params, context: emptyGlobal, equipment: [], actor }) as ModelPage;
      const mockAct = (name: string, input: Record<string, unknown>, actor: MockRoleId = 'admin') =>
        defined(mockModule.logModelsActionsMock.find((a) => a.spec.id === `logLifecycle.${name}`))
          .handle({ input, actor, scopeId: null });
      const mockExplorerAct = (name: string, input: Record<string, unknown>, actor: MockRoleId = 'admin') =>
        defined(mockAnalysis.logAnalysisActionsMock.find((a) => a.spec.id === `logExplorer.${name}`))
          .handle({ input, actor, scopeId: null });

      // 4 projects on both hosts:
      // - P_HID: receives restricted-SW attach/detach + rejected Gate on hidden Round + hidden occurrence + VF link to hidden issue
      // - P_HANDOFF: receives Explorer Round handoff (visible to both)
      // - P_BASE: stays ahead of P_HID for viewer, behind P_HID for admin
      // - P_NOOP: receives an unchanged projectUpdate (must stay last)
      const cNoop = `${TAG}-CF-NOOP`;
      const cBase = `${TAG}-CF-BASE`;
      const cHandoff = `${TAG}-CF-HAND`;
      const cHid = `${TAG}-CF-HID`;

      // ---- Server setup ----
      const sNoop = await createProject(cNoop, { kickoff: true });
      const sHidModel = await createModel(cHid);
      const sRestrictedSw = await createSoftware(sHidModel.id, 'cf-secret-1.0', 'restricted');
      const sHidRes = await act<{ projectId: string; version: string }>('projectCreate', {
        modelId: sHidModel.id, kind: 'new', ownerActorId: admin.id, kickoff: { reason: '시작' },
      });
      expect(sHidRes.outcome).toBe('ok');
      const sHid = { modelId: sHidModel.id, code: cHid, projectId: sHidRes.data.projectId, version: sHidRes.data.version };
      projectIds.push(sHid.projectId);
      const sHandoff = await createProject(cHandoff, { kickoff: true });
      const sHandoffRound = await act<{ roundId: string }>('roundOpen', {
        projectId: sHandoff.projectId,
        sampleSet: SYNTH_SET,
      });
      expect(sHandoffRound.outcome).toBe('ok');
      roundIds.push(sHandoffRound.data.roundId);
      const sBase = await createProject(cBase, { kickoff: true });

      // Put sBase strictly above sHid, sHandoff, sNoop.
      await bumpProject(sBase);

      // Server: no-op update on sNoop (must not promote).
      expect((await act('projectUpdate', { id: sNoop.projectId, ownerActorId: admin.id }, { expectedVersion: sNoop.version })).outcome).toBe('ok');

      // Server: Explorer Round handoff on sHandoff -> promotes sHandoff above sBase for both admin and viewer!
      const sInv = await actFull<{ id: string; version: string }>('logExplorer.investigationCreate', {
        title: '적합성 라운드 전달', origin: 'round', roundId: sHandoffRound.data.roundId,
      });
      expect(sInv.outcome).toBe('ok');
      investigationIds.push(sInv.data.id);
      const sRef = { fileRef: SYNTH_FILE.fileRef, line: 7, fileSha256: SYNTH_FILE.sha256 };
      const sAdded = await actFull<{ version: string }>('logExplorer.evidenceAdd', { id: sInv.data.id, ref: sRef }, { expectedVersion: sInv.data.version });
      expect(sAdded.outcome).toBe('ok');
      expect((await actFull('logExplorer.evidenceHandoff', { id: sInv.data.id, refs: [sRef], target: { kind: 'round', roundId: sHandoffRound.data.roundId } }, { expectedVersion: sAdded.data.version })).outcome).toBe('ok');

      // Server: restricted-SW attach + hidden Round + rejected Gate + detach on sHid -> promotes sHid above sHandoff for ADMIN only!
      const sSwAttach = await act<{ version: string }>('projectUpdate', { id: sHid.projectId, softwareId: sRestrictedSw }, { expectedVersion: sHid.version });
      expect(sSwAttach.outcome).toBe('ok');
      sHid.version = sSwAttach.data.version;
      const sHidRound = await act<{ roundId: string }>('roundOpen', {
        projectId: sHid.projectId,
        sampleSet: { files: [{ fileRef: `s3://${TAG}/cf-sec.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
      });
      expect(sHidRound.outcome).toBe('ok');
      roundIds.push(sHidRound.data.roundId);
      const sSwDetach = await act<{ version: string }>('projectUpdate', { id: sHid.projectId, softwareId: null }, { expectedVersion: sHid.version });
      expect(sSwDetach.outcome).toBe('ok');
      sHid.version = sSwDetach.data.version;
      const sHidGate = await act<{ version: string }>('gateDecide', {
        roundId: sHidRound.data.roundId, targetStage: 'alpha', decision: 'rejected', reason: '적합성 숨김 거절',
      }, { expectedVersion: sHid.version });
      expect(sHidGate.outcome, JSON.stringify(sHidGate)).toBe('ok');
      sHid.version = sHidGate.data.version;

      // ---- Mock setup (exact same logical sequence with fake Date advancing cleanly between steps) ----
      vi.useFakeTimers({ toFake: ['Date'] });
      let mIds: string[];
      try {
        vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'));
        const makeMockProj = (code: string) => {
          const staged = mockFixtures.stageLifecycleFixture({ withoutProject: true });
          const m = defined(mockFixtures.models.find((row) => row.id === staged.modelId));
          m.code = code;
          m.name = code;
          const created = mockAct('projectCreate', { modelId: m.id, ownerActorId: 'admin', kind: 'new', kickoff: { reason: '시작' } });
          return { modelId: m.id, projectId: (created.data as { projectId: string }).projectId };
        };
        const mNoop = makeMockProj(cNoop);
        vi.advanceTimersByTime(1_000);
        const mHid = makeMockProj(cHid);
        const mRestrictedSw = randomUUID();
        mockModule.setProjectMockSoftwareCatalog((modelId) => modelId === mHid.modelId ? [{ id: mRestrictedSw, versionLabel: 'cf-secret-1.0' }] : []);
        mockModule.setMockSoftwareReaders(mRestrictedSw, ['admin']);
        vi.advanceTimersByTime(1_000);
        const mHandoff = makeMockProj(cHandoff);
        const mHandoffRoundId = (mockAct('roundOpen', {
          projectId: mHandoff.projectId,
          sampleSet: { files: [{ fileRef: 'source-b', order: 1, sha256: 'b'.repeat(64) }], sourceOwner: 'synthetic-ok' },
        }).data as { roundId: string }).roundId;
        vi.advanceTimersByTime(1_000);
        const mBase = makeMockProj(cBase);

        // Put mBase strictly above mHid, mHandoff, mNoop.
        vi.advanceTimersByTime(1_000);
        mockAct('projectUpdate', { id: mBase.projectId, targetDate: '2026-12-31' });

        // Mock: no-op update on mNoop (must not promote).
        vi.advanceTimersByTime(1_000);
        mockAct('projectUpdate', { id: mNoop.projectId, ownerActorId: 'admin' });

        // Mock: real Explorer Round handoff on mHandoff -> promotes mHandoff above mBase for both admin and viewer!
        vi.advanceTimersByTime(1_000);
        const mInvId = (mockExplorerAct('investigationCreate', {
          title: '적합성 라운드 전달', origin: 'round', roundId: mHandoffRoundId,
        }, 'admin').data as { id: string }).id;
        const mRef = { fileRef: 'source-b', line: 7, fileSha256: 'b'.repeat(64) };
        mockExplorerAct('evidenceAdd', { id: mInvId, ref: mRef }, 'admin');
        mockExplorerAct('evidenceHandoff', { id: mInvId, refs: [mRef], target: { kind: 'round', roundId: mHandoffRoundId } }, 'admin');

        // Mock: restricted-SW attach + hidden Round + detach + rejected Gate on mHid -> promotes mHid above mHandoff for ADMIN only!
        vi.advanceTimersByTime(1_000);
        mockAct('projectUpdate', { id: mHid.projectId, softwareId: mRestrictedSw });
        const mHidRoundId = (mockAct('roundOpen', {
          projectId: mHid.projectId,
          sampleSet: { files: [{ fileRef: `s3://${TAG}/cf-sec.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
        }).data as { roundId: string }).roundId;
        mockAct('projectUpdate', { id: mHid.projectId, softwareId: null });
        mockAct('gateDecide', { roundId: mHidRoundId, targetStage: 'alpha', decision: 'rejected', reason: '적합성 숨김 거절' });

        // Also bump model.updatedAt on mNoop on both hosts (must NOT affect projectActivity).
        defined(mockFixtures.models.find((row) => row.id === mNoop.modelId)).updatedAt = '2099-01-01T00:00:00.000Z';
        mIds = [mNoop.modelId, mBase.modelId, mHandoff.modelId, mHid.modelId];
      } finally {
        vi.useRealTimers();
      }
      await sql(`update knowledge.equipment_model set updated_at = now() + interval '2 hours' where id = $1`, [sNoop.modelId]);

      const sIds = [sNoop.modelId, sBase.modelId, sHandoff.modelId, sHid.modelId, foreignModelId];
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

      // Compare BOTH actors (`admin` and `viewer`) across BOTH pages (`pageSize=2`) AND totals!
      // Expected:
      // - admin:  [cHid, cHandoff] (page 0), [cBase, cNoop] (page 1), total = 4
      // - viewer: [cHandoff, cBase] (page 0), [cHid, cNoop] (page 1), total = 4
      for (const [label, serverWho, mockWho, expectedPage0, expectedPage1] of [
        ['admin', admin, 'admin', [cHid, cHandoff], [cBase, cNoop]],
        ['viewer', viewer, 'viewer', [cHandoff, cBase], [cHid, cNoop]],
      ] as const) {
        const sP0 = (await queryModels(queryFor(sIds, 0, 2, [{ id: 'projectActivity', desc: true }]), serverWho)).data;
        const sP1 = (await queryModels(queryFor(sIds, 1, 2, [{ id: 'projectActivity', desc: true }]), serverWho)).data;
        const mP0 = mockRead(queryFor(mIds, 0, 2, [{ id: 'projectActivity', desc: true }]), mockWho);
        const mP1 = mockRead(queryFor(mIds, 1, 2, [{ id: 'projectActivity', desc: true }]), mockWho);

        expect(sP0.total, `${label} server page0 total`).toBe(4);
        expect(sP1.total, `${label} server page1 total`).toBe(4);
        expect(mP0.total, `${label} mock page0 total`).toBe(sP0.total);
        expect(mP1.total, `${label} mock page1 total`).toBe(sP1.total);
        expect(sP0.rows.map((r) => r.code), `${label} server page0`).toEqual([...expectedPage0]);
        expect(mP0.rows.map((r) => r.code), `${label} mock page0`).toEqual(sP0.rows.map((r) => r.code));
        expect(sP1.rows.map((r) => r.code), `${label} server page1`).toEqual([...expectedPage1]);
        expect(mP1.rows.map((r) => r.code), `${label} mock page1`).toEqual(sP1.rows.map((r) => r.code));
      }

      // Compare explicit code asc sort parity across hosts.
      const sCode = (await queryModels(queryFor(sIds, 0, 10, [{ id: 'code', desc: false }]), admin)).data;
      const mCode = mockRead(queryFor(mIds, 0, 10, [{ id: 'code', desc: false }]), 'admin');
      expect(mCode.total).toBe(sCode.total);
      expect(mCode.rows.map((r) => r.code)).toEqual(sCode.rows.map((r) => r.code));
    } finally {
      mockAnalysis.setExplorerMockRoundHandoff(null);
      mockModule.setProjectMockSoftwareCatalog(() => []);
    }
  });

  it('C3: stamps VF decisions with the DB clock under induced app-clock skew (leading and trailing) with matching stored, replayed and delivery timestamps', async () => {
    const a = await createProject(`${TAG}-C3-A`, { kickoff: true });
    const b = await createProject(`${TAG}-C3-B`, { kickoff: true });
    const roundA = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: a.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/c3-a.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(roundA.outcome, JSON.stringify(roundA)).toBe('ok');
    roundIds.push(roundA.data.roundId);
    const roundB = await act<{ roundId: string; version: string }>('roundOpen', {
      projectId: b.projectId,
      sampleSet: { files: [{ fileRef: `s3://${TAG}/c3-b.log`, order: 1, sha256: DIGEST }], sourceOwner: TAG },
    });
    expect(roundB.outcome, JSON.stringify(roundB)).toBe('ok');
    roundIds.push(roundB.data.roundId);

    // Seed VF snapshot strictly in the past so only itemDecide can promote A.
    const vf = await seedVfSnapshot(roundA.data.roundId, new Date(Date.now() - 120_000));
    const ids = [a.modelId, b.modelId, foreignModelId];
    const rank = async () =>
      (await queryModels({
        page: 0,
        pageSize: 4,
        includeClosedProjects: false,
        filters: [{ id: 'id', op: 'in', value: ids }, { id: 'stage', op: 'isNotEmpty' }],
        sorting: [{ id: 'projectActivity', desc: true }],
      })).data.rows.map((r) => r.code);

    // Put B strictly ahead of A right before itemDecide #1.
    await bumpProject(b);
    expect(await rank()).toEqual([b.code, a.code]);

    // 1. App clock LEADS DB clock by +1 hour: itemDecide must still use DB clock, so a subsequent DB-clock write on B overtakes A immediately without waiting!
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.now() + 60 * 60 * 1000));
      const key1 = randomUUID();
      const input1 = {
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
        reason: 'DB clock leading skew check',
      };
      const decide1 = await act<{ decisionId: string; decisionDigest: string; decisionVersion: number; recordedAt: string }>('itemDecide', input1, { key: key1 });
      expect(decide1.outcome, JSON.stringify(decide1)).toBe('ok');
      expect(await rank()).toEqual([a.code, b.code]);

      // Replay must return the exact same DB-clock recordedAt.
      const replay1 = await act<{ recordedAt: string }>('itemDecide', input1, { key: key1 });
      expect(replay1.outcome).toBe('ok');
      expect(replay1.data.recordedAt).toBe(decide1.data.recordedAt);

      // Stored DB row and frozen apply delivery must expose that exact same timestamp.
      const dbRow = defined((await sql('select recorded_at, receipt from log_lifecycle.vf_item_decision where workspace_id = $1 and decision_id = $2', [WORKSPACE_ID, decide1.data.decisionId])).rows[0]);
      const storedRecordedAt = (dbRow.recorded_at instanceof Date ? dbRow.recorded_at : new Date(String(dbRow.recorded_at))).toISOString();
      expect(storedRecordedAt).toBe(decide1.data.recordedAt);
      expect((dbRow.receipt as { recordedAt: string }).recordedAt).toBe(decide1.data.recordedAt);

      const decisionSetDigest = createHash('sha256')
        .update(JSON.stringify([{ decision_digest: decide1.data.decisionDigest, decision_id: decide1.data.decisionId, item_id: vf.itemId }]))
        .digest('hex');
      const followup = await act<{ followupId: string }>('vfFollowupCreate', {
        requestId: vf.requestId,
        kind: 'apply',
        verdictRevision: vf.verdictRevision,
        decisionSetDigest,
      });
      expect(followup.outcome, JSON.stringify(followup)).toBe('ok');
      const [followupRow] = await migrate.db
        .select()
        .from(vfFollowupRequests)
        .where(eq(vfFollowupRequests.id, followup.data.followupId));
      const delivered = await readFrozenVfApplyDelivery(db.db, { workspaceId: WORKSPACE_ID, actorId: admin.id }, defined(followupRow));
      expect(delivered?.kind).toBe('deliverable');
      if (delivered?.kind === 'deliverable') {
        expect(delivered.delivery.decisions[0]?.submitted_at).toBe(decide1.data.recordedAt);
      }

      // Immediately write Gate on B (DB clock, NO sleep/wait): B MUST overtake A!
      const gateB = await act(
        'gateDecide',
        { roundId: roundB.data.roundId, targetStage: 'alpha', decision: 'rejected', reason: 'B overtakes A under leading skew' },
        { expectedVersion: b.version },
      );
      expect(gateB.outcome, JSON.stringify(gateB)).toBe('ok');
      expect(await rank()).toEqual([b.code, a.code]);

      // 2. App clock TRAILS DB clock by -1 hour: itemDecide #2 on A MUST overtake B!
      vi.setSystemTime(new Date(Date.now() - 2 * 60 * 60 * 1000));
      const decide2 = await act<{ recordedAt: string }>('itemDecide', {
        ...input1,
        expectedVersion: 1,
        choice: 'reject',
        reason: 'DB clock trailing skew check',
      });
      expect(decide2.outcome, JSON.stringify(decide2)).toBe('ok');
      expect(Date.parse(decide2.data.recordedAt)).toBeGreaterThanOrEqual(Date.parse(decide1.data.recordedAt));
      expect(await rank()).toEqual([a.code, b.code]);
    } finally {
      vi.useRealTimers();
    }
  });
});
