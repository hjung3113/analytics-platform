// POST/GET/PATCH /entity-links integration tests — Slice 4.1 #112 + Slice 4.2 #113.
//
// Gate: DATABASE_URL + WORKSPACE_ID + DATABASE_URL_MIGRATE. The migrate role is
// required because core.entity_links is append-only to platform_app.

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type EntityLinkEntityType,
  type EntityLinkRelationType,
  type EntityLinkStatus,
  type EntityLinkVisibility,
  type NoManagedSystemEntityType,
  isNoManagedSystemEntityLinkPair,
  registeredEntityLinkPairs,
} from '@ap/feature-shared';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { insertFindingRow } from '../../../test-support/findings-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { insertTaskRequestRow } from '../../../test-support/task-fixtures.js';
import { insertTaskRow } from '../../../test-support/task-fixtures.js';
import { insertVocClusterRow } from '../../../test-support/voc-cluster-fixtures.js';
import { cleanupReadTestTables, insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import { vocEntityLinkProvider } from '../../voc/entity-link-provider.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const SLUG_PREFIX = 'it-links';

describe.skipIf(!runIntegration)('POST/GET /entity-links (#112)', () => {
  let dbHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminActorId: string;
  let reporterId: string;
  const convertedRequestIds = new Set<string>();
  const conversionIdempotencyKeys = new Set<string>();

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();

    adminCookie = await loginAs(app, 'mock-admin-1');
    const admin = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-admin-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    adminActorId = admin.rows[0]?.id ?? '';
    if (!adminActorId) throw new Error('mock-admin-1 not found');

    await loginAs(app, 'mock-user-1');
    const reporter = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-user-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    reporterId = reporter.rows[0]?.id ?? '';
    if (!reporterId) throw new Error('mock-user-1 not found');
  });

  beforeEach(async () => {
    await dbHandle.pool.query('delete from core.rate_limits');
    await cleanupEntityLinkFixtures();
  });

  afterAll(async () => {
    await cleanupEntityLinkFixtures();
    await app?.close();
    await dbHandle?.close();
    await migrateHandle?.close();
  });

  async function cleanupEntityLinkFixtures(): Promise<void> {
    if (!migrateHandle) return;
    if (convertedRequestIds.size > 0) {
      await migrateHandle.pool.query(
        `delete from core.audit_log
          where workspace_id = $1
            and event_type = 'task_created_from_request'
            and detail ->> 'source_task_request_id' = any($2::text[])`,
        [WORKSPACE_ID, [...convertedRequestIds]],
      );
      convertedRequestIds.clear();
    }
    if (conversionIdempotencyKeys.size > 0) {
      await migrateHandle.pool.query(
        'delete from core.idempotency_keys where key = any($1::uuid[])',
        [[...conversionIdempotencyKeys]],
      );
      conversionIdempotencyKeys.clear();
    }
    const managedSystems = `select id from core.managed_systems where workspace_id = $1 and slug like $2`;
    const surveys = `select id from survey.surveys
      where workspace_id = $1 and primary_managed_system_id in (${managedSystems})`;
    const responses = `select id from survey.survey_responses
      where workspace_id = $1 and survey_id in (${surveys})`;
    await migrateHandle.pool.query(
      `delete from core.entity_links
        where workspace_id = $1
          and managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from core.audit_log
        where workspace_id = $1
          and event_type in ('entity_link.created', 'entity_link.detached', 'finding_created_from_voc')`,
      [WORKSPACE_ID],
    );
    await migrateHandle.pool.query(
      `delete from finding.evidence_highlights
        where workspace_id = $1
          and primary_managed_system_id in (${managedSystems})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from task.tasks
        where workspace_id = $1
          and primary_managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from task_request.task_requests
        where workspace_id = $1
          and primary_managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from finding.findings
        where workspace_id = $1
          and primary_managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_response_excerpt_approvals
        where workspace_id = $1 and survey_id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_response_answers
        where workspace_id = $1 and response_id in (${responses})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_responses
        where workspace_id = $1 and survey_id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_questions
        where workspace_id = $1 and survey_id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.surveys where workspace_id = $1 and id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from voc_cluster.voc_clusters
        where workspace_id = $1
          and primary_managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from permission.permission_grants
        where workspace_id = $1
          and managed_system_id in (
            select id from core.managed_systems where workspace_id = $1 and slug like $2
          )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await migrateHandle.pool.query(
      `delete from core.responsibility_default_failures where workspace_id = $1
        and managed_system_id in (select id from core.managed_systems where workspace_id = $1 and slug like $2)`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
  }

  async function seedVocPair(): Promise<{
    msA: string;
    sourceVoc: { id: string };
    targetVoc: { id: string };
  }> {
    // Cross-MS link creation is rejected (#388), so every creatable fixture
    // keeps both endpoints in one Managed System.
    const msA = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-a`,
      'Links MS-A',
    );
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Link Source VOC',
    );
    const targetVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Link Target VOC',
    );
    return { msA, sourceVoc, targetVoc };
  }

  async function seedEntityLinkDirectly(input: {
    sourceType?: EntityLinkEntityType;
    sourceId: string;
    targetType?: EntityLinkEntityType;
    targetId: string;
    relationType?: string;
    managedSystemId: string;
    visibility: EntityLinkVisibility;
    /** Explicit timestamp text and id, for ordering tests; default is now() and a generated uuid. */
    createdAt?: string;
    id?: string;
  }): Promise<string> {
    const res = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.entity_links (
          workspace_id, source_type, source_id, target_type, target_id,
          relation_type, visibility, status, managed_system_id, created_by,
          created_at, id
        )
       values ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9,
         coalesce($10::timestamptz, now()), coalesce($11::uuid, gen_random_uuid()))
       returning id`,
      [
        WORKSPACE_ID,
        input.sourceType ?? 'voc',
        input.sourceId,
        input.targetType ?? 'voc',
        input.targetId,
        input.relationType ?? 'related_to',
        input.visibility satisfies EntityLinkVisibility,
        input.managedSystemId,
        adminActorId,
        input.createdAt ?? null,
        input.id ?? null,
      ],
    );
    const id = res.rows[0]?.id;
    if (!id) throw new Error(`seedEntityLinkDirectly failed for ${input.visibility}`);
    return id;
  }

  async function seedFindingDirectly(input: {
    managedSystemId: string;
    sourceVocId: string;
    title?: string;
  }): Promise<{ id: string; display_id: string }> {
    return insertFindingRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: input.managedSystemId,
      title: input.title ?? 'Seeded Finding',
      sourceId: input.sourceVocId,
      createdBy: adminActorId,
    });
  }

  async function seedSurveyResponse(managedSystemId: string): Promise<{
    surveyId: string;
    responseId: string;
  }> {
    const survey = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.surveys
         (workspace_id, display_id, type, status, title, primary_managed_system_id,
          operator_actor_id, responses_identity_protected, created_by, opened_at)
       values ($1, $2, 'validation', 'open', $3, $4, $5, true, $5, now())
       returning id`,
      [
        WORKSPACE_ID,
        `S-${randomUUID()}`,
        `${SLUG_PREFIX}-command-only-survey-${randomUUID()}`,
        managedSystemId,
        adminActorId,
      ],
    );
    const surveyId = survey.rows[0]?.id;
    if (!surveyId) throw new Error('survey fixture seed failed');

    const response = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_responses
         (workspace_id, survey_id, respondent_actor_id, identity_protected, submitted_at)
       values ($1, $2, $3, true, now())
       returning id`,
      [WORKSPACE_ID, surveyId, reporterId],
    );
    const responseId = response.rows[0]?.id;
    if (!responseId) throw new Error('survey response fixture seed failed');
    return { surveyId, responseId };
  }

  async function seedRegisteredTupleEndpoints(): Promise<{
    msA: string;
    // The no-Managed-System types (ADR-0123) are command-only and have their own suite (no-managed-system-link.integration.test.ts).
    endpoints: Record<Exclude<EntityLinkEntityType, NoManagedSystemEntityType>, { id: string }>;
    vocTarget: { id: string };
  }> {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();
    const cluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: 'Tuple Cluster',
      status: 'confirmed',
      createdBy: adminActorId,
    });
    const finding = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: 'Tuple Finding',
    });
    const taskRequest = await insertTaskRequestRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      sourceType: 'finding',
      sourceId: finding.id,
      primaryManagedSystemId: msA,
      requesterActorId: adminActorId,
    });
    const task = await insertTaskRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: 'Tuple Task',
      createdBy: adminActorId,
    });

    return {
      msA,
      endpoints: {
        voc: sourceVoc,
        survey: { id: sourceVoc.id },
        // Survey-response pairs are command-only, so generic routes reject this
        // opaque fixture ID before attempting a source lookup.
        survey_response: { id: sourceVoc.id },
        finding,
        voc_cluster: cluster,
        task_request: taskRequest,
        task,
      },
      vocTarget: targetVoc,
    };
  }

  async function postEntityLink(
    cookie: string,
    sourceId: string,
    targetId: string,
    extra: Record<string, unknown> = {},
  ) {
    return app.inject({
      method: 'POST',
      url: '/entity-links',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
      },
      payload: {
        source: { type: 'voc', id: sourceId },
        target: { type: 'voc', id: targetId },
        relation_type: 'related_to',
        ...extra,
      },
    });
  }

  async function patchEntityLink(cookie: string, linkId: string, payload: Record<string, unknown>) {
    return await app.inject({
      method: 'PATCH',
      url: `/entity-links/${linkId}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
      },
      payload,
    });
  }

  async function getEntityLinks(cookie: string, query: string) {
    return app.inject({
      method: 'GET',
      url: `/entity-links${query}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
  }

  function convertTaskRequest(taskRequestId: string, key: string) {
    conversionIdempotencyKeys.add(key);
    return app.inject({
      method: 'POST',
      url: `/task-requests/${taskRequestId}/convert`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      payload: { title: 'Converted Task link summary' },
    });
  }

  it('POST creates an active VOC↔VOC related_to link and audit row', async () => {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();

    const res = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(res.statusCode).toBe(201);
    const body = res.json<{ id: string; visibility_state: string; managed_system_id: string }>();
    expect(body.visibility_state).toBe('allowed');
    expect(body.managed_system_id).toBe(msA);

    const linkRows = await migrateHandle.pool.query<{ n: number }>(
      `select count(*)::int as n from core.entity_links
        where id = $1 and status = 'active' and relation_type = 'related_to'`,
      [body.id],
    );
    expect(linkRows.rows[0]?.n).toBe(1);

    const auditRows = await migrateHandle.pool.query<{ detail: Record<string, unknown> }>(
      `select detail from core.audit_log
        where event_type = 'entity_link.created' and subject_id = $1`,
      [body.id],
    );
    expect(auditRows.rowCount).toBe(1);
    expect(auditRows.rows[0]?.detail).toMatchObject({
      link_id: body.id,
      relation_type: 'related_to',
      visibility: 'internal_only',
    });
  });

  it('POST returns 404 when actor lacks scope on the target endpoint', async () => {
    // Same-MS endpoints (#388 rejects cross-MS): target scope is split by
    // capability — the developer has voc.read but no finding.read/manage.
    const { msA, sourceVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({ managedSystemId: msA, sourceVocId: sourceVoc.id });
    const { id: devId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('target404'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await postEntityLink(devCookie, sourceVoc.id, finding.id, {
      target: { type: 'finding', id: finding.id },
      relation_type: 'evidence_of',
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST returns 404 for an archived VOC on either end and writes no link', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    await migrateHandle.pool.query('update voc.vocs set archived_at = now() where id = $1', [targetVoc.id]);

    for (const [sourceId, targetId] of [
      [sourceVoc.id, targetVoc.id],
      [targetVoc.id, sourceVoc.id],
    ] as const) {
      const res = await postEntityLink(adminCookie, sourceId, targetId);
      expect(res.statusCode).toBe(404);
      expect(res.json<{ code: string }>().code).toBe('not_found.record');
    }
    const links = await migrateHandle.pool.query(
      'select 1 from core.entity_links where source_id = any($1::uuid[])',
      [[sourceVoc.id, targetVoc.id]],
    );
    expect(links.rowCount).toBe(0);
  });

  it('POST rejects self-link', async () => {
    const { sourceVoc } = await seedVocPair();
    const res = await postEntityLink(adminCookie, sourceVoc.id, sourceVoc.id);
    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string }>().code).toBe('validation.failed');
  });

  it('AC-388-1 POST rejects a cross-MS link before persisting any row or audit record (AC-388-3)', async () => {
    const { sourceVoc } = await seedVocPair();
    const msB = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cross`,
      'Links Cross MS',
    );
    const crossMsTarget = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msB,
      reporterId,
      'Cross-MS Target VOC',
    );

    const res = await postEntityLink(adminCookie, sourceVoc.id, crossMsTarget.id);

    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string; detail: { fields: Array<{ code: string }> } }>().code).toBe(
      'validation.failed',
    );
    const rows = await migrateHandle.pool.query<{ n: number }>(
      `select count(*)::int as n from core.entity_links
        where workspace_id = $1 and source_id = $2 and target_id = $3`,
      [WORKSPACE_ID, sourceVoc.id, crossMsTarget.id],
    );
    expect(rows.rows[0]?.n).toBe(0);
    const audits = await migrateHandle.pool.query<{ n: number }>(
      `select count(*)::int as n from core.audit_log
        where workspace_id = $1 and event_type = 'entity_link.created'`,
      [WORKSPACE_ID],
    );
    expect(audits.rows[0]?.n).toBe(0);
  });

  it('POST accepts VOC→Finding created_finding and still rejects unsupported tuples', async () => {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({ managedSystemId: msA, sourceVocId: sourceVoc.id });

    const createdFinding = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id, {
      target: { type: 'finding', id: finding.id },
      relation_type: 'created_finding',
    });
    expect(createdFinding.statusCode).toBe(201);
    expect(createdFinding.json<{ target_type: string; relation_type: string }>()).toMatchObject({
      target_type: 'finding',
      relation_type: 'created_finding',
    });

    const cases = [
      { relation_type: 'evidence_of' },
      { source: { type: 'finding', id: sourceVoc.id } },
      { target: { type: 'finding', id: finding.id }, relation_type: 'related_to' },
      { source: { type: 'finding', id: finding.id }, target: { type: 'voc', id: targetVoc.id } },
    ];

    for (const extra of cases) {
      const res = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id, extra);
      expect(res.statusCode).toBe(422);
      expect(res.json<{ code: string }>().code).toBe('validation.failed');
    }
  });

  const taskRequestSourceTuples = [
    { source_type: 'voc', target_type: 'task_request', relation_type: 'requested_task' },
    { source_type: 'voc_cluster', target_type: 'task_request', relation_type: 'requested_task' },
  ] as const;

  it.each(taskRequestSourceTuples)(
    'generic writes keep $source_type → Task Request command-only while listings retain the tuple',
    async (tuple) => {
      const { msA, endpoints } = await seedRegisteredTupleEndpoints();
      const source = endpoints[tuple.source_type];
      const target = endpoints.task_request;
      const unsupportedTuple = {
        code: 'validation.failed',
        message: 'unsupported entity link tuple',
        detail: { fields: [{ path: [], code: 'unsupported_tuple' }] },
      };

      const create = await postEntityLink(adminCookie, source.id, target.id, {
        source: { type: tuple.source_type, id: source.id },
        target: { type: tuple.target_type, id: target.id },
        relation_type: tuple.relation_type,
      });
      expect(create.statusCode).toBe(422);
      expect(create.json()).toEqual(unsupportedTuple);

      const insertedRows = await migrateHandle.pool.query<{ n: number }>(
        `select count(*)::int as n from core.entity_links
          where workspace_id = $1 and source_type = $2 and source_id = $3
            and target_type = $4 and target_id = $5 and relation_type = $6`,
        [
          WORKSPACE_ID,
          tuple.source_type,
          source.id,
          tuple.target_type,
          target.id,
          tuple.relation_type,
        ],
      );
      expect(insertedRows.rows[0]?.n).toBe(0);

      const linkId = await seedEntityLinkDirectly({
        sourceType: tuple.source_type,
        sourceId: source.id,
        targetType: tuple.target_type,
        targetId: target.id,
        relationType: tuple.relation_type,
        managedSystemId: msA,
        visibility: 'internal_only',
      });
      const listedResponse = await getEntityLinks(
        adminCookie,
        `?source_type=${tuple.source_type}&source_id=${source.id}`,
      );
      expect(listedResponse.statusCode).toBe(200);
      const listed = listedResponse
        .json<{
          items: Array<{
            id: string;
            visibility_state: string;
            target_type: string;
            relation_type: string;
          }>;
        }>()
        .items.find((item) => item.id === linkId);
      expect(listed).toMatchObject({
        id: linkId,
        visibility_state: 'allowed',
        target_type: tuple.target_type,
        relation_type: tuple.relation_type,
      });

      const inventoryResponse = await getEntityLinks(
        adminCookie,
        `?scope=workspace&managed_system_id=${msA}`,
      );
      expect(inventoryResponse.statusCode).toBe(200);
      const inventoried = inventoryResponse
        .json<{ items: Array<{ id: string; visibility_state: string }> }>()
        .items.find((item) => item.id === linkId);
      expect(inventoried).toMatchObject({ id: linkId, visibility_state: 'allowed' });

      const absent = await patchEntityLink(adminCookie, randomUUID(), {
        reason: 'Probe absent Task Request link',
      });
      const commandOnly = await patchEntityLink(adminCookie, linkId, {
        reason: 'Probe command-only Task Request link',
      });
      expect(absent.statusCode).toBe(404);
      expect(commandOnly.statusCode).toBe(404);
      expect(commandOnly.body).toBe(absent.body);
    },
  );

  it('generic detach leaves a command-owned conversion link active without detach audit', async () => {
    const { msA, endpoints } = await seedRegisteredTupleEndpoints();
    const linkId = await seedEntityLinkDirectly({
      sourceType: 'task_request', sourceId: endpoints.task_request.id,
      targetType: 'task', targetId: endpoints.task.id, relationType: 'converted_to',
      managedSystemId: msA, visibility: 'internal_only',
    });
    const absent = await patchEntityLink(adminCookie, randomUUID(), { reason: 'Synthetic probe' });
    const response = await patchEntityLink(adminCookie, linkId, { reason: 'Synthetic probe' });
    expect(response.statusCode).toBe(404);
    expect(response.body).toBe(absent.body);
    const stored = await migrateHandle.pool.query('select status from core.entity_links where id = $1', [linkId]);
    expect(stored.rows).toEqual([{ status: 'active' }]);
    const audit = await migrateHandle.pool.query("select 1 from core.audit_log where subject_id = $1 and event_type = 'entity_link.detached'", [linkId]);
    expect(audit.rows).toEqual([]);
  });

  it('AC-388-2 POST honors generic tuples while leaving command-only tuples to their domain route', async () => {
    const { endpoints, vocTarget } = await seedRegisteredTupleEndpoints();

    for (const tuple of registeredEntityLinkPairs) {
      if (isNoManagedSystemEntityLinkPair(tuple)) continue; // command-only; covered by no-managed-system-link.integration.test.ts
      const source = endpoints[tuple.source_type];
      const target = tuple.target_type === 'voc' ? vocTarget : endpoints[tuple.target_type];
      await migrateHandle.pool.query('delete from core.rate_limits');
      const created = await postEntityLink(adminCookie, source.id, target.id, {
        source: { type: tuple.source_type, id: source.id },
        target: { type: tuple.target_type, id: target.id },
        relation_type: tuple.relation_type,
      });
      if (
        (tuple.source_type === 'voc_cluster' &&
          tuple.target_type === 'finding' &&
          tuple.relation_type === 'evidence_of') ||
        ((tuple.source_type === 'voc' || tuple.source_type === 'voc_cluster') &&
          tuple.target_type === 'task_request' &&
          tuple.relation_type === 'requested_task') ||
        (tuple.source_type === 'finding' && tuple.target_type === 'task' && tuple.relation_type === 'requested_task') ||
        (tuple.source_type === 'task_request' && tuple.target_type === 'task' && tuple.relation_type === 'converted_to') ||
        (tuple.source_type === 'survey' && tuple.target_type === 'task' && tuple.relation_type === 'measures_outcome_of') ||
        tuple.source_type === 'survey_response'
      ) {
        expect(created.statusCode, JSON.stringify(tuple)).toBe(422);
        continue;
      }
      expect(created.statusCode, JSON.stringify(tuple)).toBeGreaterThanOrEqual(200);
      expect(created.statusCode, JSON.stringify(tuple)).toBeLessThanOrEqual(201);
      const createdBody = created.json<{
        id: string;
        visibility_state: string;
        source_type: string;
        target_type: string;
        relation_type: string;
      }>();
      expect(createdBody, JSON.stringify(tuple)).toMatchObject({
        visibility_state: 'allowed',
        source_type: tuple.source_type,
        target_type: tuple.target_type,
        relation_type: tuple.relation_type,
      });

      const list = await getEntityLinks(
        adminCookie,
        `?source_type=${tuple.source_type}&source_id=${source.id}`,
      );
      expect(list.statusCode, JSON.stringify(tuple)).toBe(200);
      const listed = list
        .json<{
          items: Array<{
            id: string;
            visibility_state: string;
            target_type: string;
            relation_type: string;
          }>;
        }>()
        .items.find((item) => item.id === createdBody.id);
      expect(listed, JSON.stringify(tuple)).toMatchObject({
        visibility_state: 'allowed',
        target_type: tuple.target_type,
        relation_type: tuple.relation_type,
      });
    }
  });

  it('POST refuses a summary_visible VOC→Task evidence_of link without inserting it', async () => {
    const { endpoints } = await seedRegisteredTupleEndpoints();

    const res = await postEntityLink(adminCookie, endpoints.voc.id, endpoints.task.id, {
      target: { type: 'task', id: endpoints.task.id },
      relation_type: 'evidence_of',
      visibility: 'summary_visible',
    });

    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string }>().code).toBe('validation.failed');
    const rows = await migrateHandle.pool.query<{ n: number }>(
      `select count(*)::int as n from core.entity_links
        where workspace_id = $1 and source_type = 'voc' and source_id = $2
          and target_type = 'task' and target_id = $3
          and relation_type = 'evidence_of' and status = 'active'`,
      [WORKSPACE_ID, endpoints.voc.id, endpoints.task.id],
    );
    expect(rows.rows[0]?.n).toBe(0);
  });

  it('POST duplicate returns the existing active link without duplicating', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const first = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(first.statusCode).toBe(201);
    const firstId = first.json<{ id: string }>().id;

    const second = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(second.statusCode).toBe(200);
    expect(second.json<{ id: string }>().id).toBe(firstId);

    const count = await migrateHandle.pool.query<{ n: number }>(
      `select count(*)::int as n from core.entity_links
        where source_id = $1 and target_id = $2 and status = 'active'`,
      [sourceVoc.id, targetVoc.id],
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it('GET by source returns allowed rows and hidden stubs for out-of-scope targets', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-geta`,
      'Links GET MS-A',
    );
    const msB = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-getb`,
      'Links GET MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'GET Source VOC',
    );
    const allowedTarget = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'GET Allowed Target',
    );
    const hiddenTarget = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msB,
      reporterId,
      'GET Hidden Target',
    );

    await postEntityLink(adminCookie, sourceVoc.id, allowedTarget.id);
    // Cross-MS creation is rejected (#388); seed the out-of-scope-target row
    // directly so the hidden-stub GET behavior below stays covered.
    await seedEntityLinkDirectly({
      sourceId: sourceVoc.id,
      targetId: hiddenTarget.id,
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('getsrc'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await app.inject({
      method: 'GET',
      url: `/entity-links?source_type=voc&source_id=${sourceVoc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<Record<string, unknown>> }>();
    expect(body.items).toHaveLength(2);
    expect(
      body.items.some(
        (item) => item.visibility_state === 'allowed' && item.target_id === allowedTarget.id,
      ),
    ).toBe(true);
    const hidden = body.items.find((item) => item.visibility_state === 'hidden');
    expect(hidden).toBeDefined();
    expect(hidden?.target_id).toBeUndefined();
    expect(hidden?.source_id).toBeUndefined();
  });

  it('generic endpoints neither create nor disclose command-only cluster Finding evidence links', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cmd-a`,
      'Command source MS',
    );
    const msB = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cmd-b`,
      'Command target MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Command source VOC',
    );
    const cluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: 'Command-only cluster',
      createdBy: adminActorId,
    });
    const finding = await seedFindingDirectly({ managedSystemId: msB, sourceVocId: sourceVoc.id });
    const linkId = await seedEntityLinkDirectly({
      sourceType: 'voc_cluster',
      sourceId: cluster.id,
      targetType: 'finding',
      targetId: finding.id,
      relationType: 'evidence_of',
      managedSystemId: msA,
      visibility: 'internal_only',
    });
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('cmd-only'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'finding.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const create = await postEntityLink(devCookie, cluster.id, finding.id, {
      source: { type: 'voc_cluster', id: cluster.id },
      target: { type: 'finding', id: finding.id },
      relation_type: 'evidence_of',
    });
    expect(create.statusCode).toBe(422);

    // Admin can read both endpoints, so this omission depends on the
    // command-only tuple policy rather than endpoint authorization.
    const adminListed = await getEntityLinks(
      adminCookie,
      `?source_type=voc_cluster&source_id=${cluster.id}`,
    );
    expect(adminListed.statusCode).toBe(200);
    expect(
      adminListed.json<{ items: Array<{ id: string }> }>().items.some((item) => item.id === linkId),
    ).toBe(false);
    const adminInventory = await getEntityLinks(adminCookie, '?scope=workspace');
    expect(adminInventory.statusCode).toBe(200);
    expect(
      adminInventory
        .json<{ items: Array<{ id: string }> }>()
        .items.some((item) => item.id === linkId),
    ).toBe(false);

    const listed = await getEntityLinks(
      devCookie,
      `?source_type=voc_cluster&source_id=${cluster.id}`,
    );
    expect(listed.statusCode).toBe(200);
    expect(
      listed.json<{ items: Array<{ id: string }> }>().items.some((item) => item.id === linkId),
    ).toBe(false);
  });

  it('PATCH returns the absent-link 404 envelope for a command-only link before endpoint authorization', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cmd-patch-a`,
      'Command PATCH source MS',
    );
    const msB = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cmd-patch-b`,
      'Command PATCH target MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Command PATCH source VOC',
    );
    const cluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: 'Command-only PATCH cluster',
      createdBy: adminActorId,
    });
    const finding = await seedFindingDirectly({ managedSystemId: msB, sourceVocId: sourceVoc.id });
    const linkId = await seedEntityLinkDirectly({
      sourceType: 'voc_cluster',
      sourceId: cluster.id,
      targetType: 'finding',
      targetId: finding.id,
      relationType: 'evidence_of',
      managedSystemId: msA,
      visibility: 'internal_only',
    });
    const { id: devId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('cmd-patch'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'finding.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const absent = await patchEntityLink(devCookie, randomUUID(), { reason: 'Probe absent link' });
    const commandOnly = await patchEntityLink(devCookie, linkId, { reason: 'Probe command link' });
    const privilegedCommandOnly = await patchEntityLink(adminCookie, linkId, {
      reason: 'Probe command link as admin',
    });

    expect(absent.statusCode).toBe(404);
    expect(commandOnly.statusCode).toBe(404);
    expect(commandOnly.body).toBe(absent.body);
    expect(privilegedCommandOnly.statusCode).toBe(404);
    expect(privilegedCommandOnly.body).toBe(absent.body);
  });

  it.each(['active', 'stale', 'detached', 'revoked'] as const)(
    'Survey %s rows never enter generic inventory counts/cursors or detach for any scope',
    async (status) => {
      const { msA, sourceVoc, targetVoc } = await seedVocPair();
      const targetMs = await insertMsDirectly(
        migrateHandle,
        WORKSPACE_ID,
        uid(SLUG_PREFIX),
        'Target MS',
      );
      const finding = await seedFindingDirectly({
        managedSystemId: targetMs,
        sourceVocId: sourceVoc.id,
      });
      const { responseId } = await seedSurveyResponse(msA);
      const hiddenId = await seedEntityLinkDirectly({
        sourceType: 'survey_response',
        sourceId: responseId,
        targetType: 'finding',
        targetId: finding.id,
        relationType: 'generated_finding',
        managedSystemId: msA,
        visibility: 'internal_only',
      });
      await migrateHandle.pool.query('update core.entity_links set status = $2 where id = $1', [
        hiddenId,
        status satisfies EntityLinkStatus,
      ]);
      const ordinary = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
      expect(ordinary.statusCode).toBe(201);
      const cookies = [adminCookie, await loginAs(app, 'mock-user-1')];
      for (const scope of ['source', 'target', 'denied', 'unrelated'] as const) {
        const developer = await insertDevActor(migrateHandle, WORKSPACE_ID, uid(SLUG_PREFIX));
        if (scope === 'source')
          await grantCapability(
            dbHandle,
            WORKSPACE_ID,
            developer.id,
            'survey.read',
            msA,
            adminActorId,
          );
        if (scope === 'target')
          await grantCapability(
            dbHandle,
            WORKSPACE_ID,
            developer.id,
            'finding.read',
            targetMs,
            adminActorId,
          );
        if (scope === 'denied')
          await migrateHandle.pool.query(
            `insert into permission.permission_denies (workspace_id,actor_id,capability,managed_system_id,reason,created_by_actor_id)
           values ($1,$2,'survey.read',$3,'boundary test',$4)`,
            [WORKSPACE_ID, developer.id, msA, adminActorId],
          );
        cookies.push(await loginAs(app, developer.externalId));
      }
      const before = await migrateHandle.pool.query(
        'select id from core.audit_log where subject_id = $1',
        [hiddenId],
      );
      for (const cookie of cookies) {
        const inventory = await getEntityLinks(
          cookie,
          `?scope=workspace&managed_system_id=${msA}&limit=1`,
        );
        expect(inventory.statusCode).toBe(200);
        expect(inventory.body).not.toContain(hiddenId);
        expect(inventory.body).not.toContain(responseId);
        expect(inventory.json().page).toMatchObject({
          has_more: false,
          status_counts: { active: 1, stale: 0, detached: 0, revoked: 0 },
        });
        expect(inventory.json().page.cursor).toBeUndefined();
        const endpoint = await getEntityLinks(
          cookie,
          `?target_type=finding&target_id=${finding.id}`,
        );
        expect([200, 404]).toContain(endpoint.statusCode);
        expect(endpoint.body).not.toContain(hiddenId);
        expect(endpoint.body).not.toContain(responseId);
        const detached = await patchEntityLink(cookie, hiddenId, { reason: 'Opaque probe' });
        expect(detached.statusCode).toBe(404);
      }
      const after = await migrateHandle.pool.query(
        'select id from core.audit_log where subject_id = $1',
        [hiddenId],
      );
      expect(after.rows).toEqual(before.rows);
      const history = await migrateHandle.pool.query(
        'select source_id, status from core.entity_links where id = $1',
        [hiddenId],
      );
      expect(history.rows).toEqual([{ source_id: responseId, status }]);
    },
  );

  it('generic surfaces reject and hide command-only Survey Response Finding links', async () => {
    const { msA, sourceVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: 'Survey command-only Finding',
    });
    const { surveyId, responseId } = await seedSurveyResponse(msA);
    const surveyLinkId = await seedEntityLinkDirectly({
      sourceType: 'survey_response',
      sourceId: responseId,
      targetType: 'finding',
      targetId: finding.id,
      relationType: 'generated_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });
    const controlLinkId = await seedEntityLinkDirectly({
      sourceType: 'voc',
      sourceId: sourceVoc.id,
      targetType: 'finding',
      targetId: finding.id,
      relationType: 'created_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    try {
      const unsupportedTuple = {
        code: 'validation.failed',
        message: 'unsupported entity link tuple',
        detail: { fields: [{ path: [], code: 'unsupported_tuple' }] },
      };
      const surveyToVocRelations: EntityLinkRelationType[] = [
        'related_to',
        'created_finding',
        'generated_finding',
        'evidence_of',
        'requested_task',
        'converted_to',
      ];
      const rejectedCreates = [
        {
          source: { type: 'survey_response', id: responseId },
          target: { type: 'finding', id: finding.id },
          relation_type: 'generated_finding',
        },
        {
          source: { type: 'survey_response', id: responseId },
          target: { type: 'finding', id: finding.id },
          relation_type: 'evidence_of',
        },
        {
          source: { type: 'survey_response', id: responseId },
          target: { type: 'finding', id: finding.id },
          relation_type: 'created_finding',
        },
        {
          source: { type: 'finding', id: finding.id },
          target: { type: 'survey_response', id: responseId },
          relation_type: 'generated_finding',
        },
        ...surveyToVocRelations.map((relation_type) => ({
          source: { type: 'survey_response', id: responseId },
          target: { type: 'voc', id: sourceVoc.id },
          relation_type,
        })),
      ];

      for (const payload of rejectedCreates) {
        const rejected = await postEntityLink(adminCookie, sourceVoc.id, sourceVoc.id, payload);
        expect(rejected.statusCode).toBe(422);
        expect(rejected.json()).toEqual(unsupportedTuple);
        expect(rejected.body).not.toContain(responseId);
      }

      const listed = await getEntityLinks(
        adminCookie,
        `?target_type=finding&target_id=${finding.id}`,
      );
      expect(listed.statusCode).toBe(200);
      const listedItems = listed.json<{ items: Array<{ id: string }> }>().items;
      expect(listedItems.some((item) => item.id === controlLinkId)).toBe(true);
      expect(listedItems.some((item) => item.id === surveyLinkId)).toBe(false);
      expect(listed.body).not.toContain(responseId);

      // Follow the module convention for multi-probe tests: rate-limit state
      // is not part of this generic-surface assertion.
      await migrateHandle.pool.query('delete from core.rate_limits');
      const detached = await patchEntityLink(adminCookie, surveyLinkId, {
        reason: 'Generic detach must not disclose survey lineage',
      });
      expect(detached.statusCode).toBe(404);
      expect(detached.json()).toEqual({
        code: 'not_found.record',
        message: 'entity link not found',
      });
      expect(detached.body).not.toContain(responseId);
    } finally {
      const beforeCleanup = await migrateHandle.pool.query<{ n: number }>(
        `select count(*)::int as n
           from core.entity_links
          where workspace_id = $1 and source_id = $2`,
        [WORKSPACE_ID, responseId],
      );
      expect(beforeCleanup.rows[0]?.n ?? 0).toBeGreaterThan(0);
      await migrateHandle.pool.query(
        'delete from core.entity_links where workspace_id = $1 and source_id = $2',
        [WORKSPACE_ID, responseId],
      );
      const afterCleanup = await migrateHandle.pool.query<{ n: number }>(
        `select count(*)::int as n
           from core.entity_links
          where workspace_id = $1 and source_id = $2`,
        [WORKSPACE_ID, responseId],
      );
      expect(afterCleanup.rows[0]?.n ?? 0).toBe(0);
      await migrateHandle.pool.query('delete from survey.survey_responses where id = $1', [
        responseId,
      ]);
      await migrateHandle.pool.query('delete from survey.surveys where id = $1', [surveyId]);
    }
  });

  it('GET by VOC source is not found for managed-system scoped voc.triage without voc.read (FO ADR-0047)', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-triage`,
      'Links Triage MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'GET Triage Source VOC',
    );
    const targetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'GET Triage Target VOC',
    );
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    // Triage-only actor (no voc.read, not reporter): the focus VOC is
    // unreadable, so the endpoint-scoped GET is a 404 — never an allowed row.
    const { id: triageDevId, externalId: triageExtId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('triage'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, triageDevId, 'voc.triage', msA, adminActorId);
    const triageCookie = await loginAs(app, triageExtId);

    const res = await getEntityLinks(triageCookie, `?source_type=voc&source_id=${sourceVoc.id}`);
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('not_found.record');

    // Positive control with a distinct actor holding only voc.read on the
    // same MS (one actor with both grants would make the 404 vacuous).
    const { id: readDevId, externalId: readExtId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('readctl'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, readDevId, 'voc.read', msA, adminActorId);
    const readCookie = await loginAs(app, readExtId);

    const allowed = await getEntityLinks(readCookie, `?source_type=voc&source_id=${sourceVoc.id}`);
    expect(allowed.statusCode).toBe(200);
    const body = allowed.json<{ items: Array<Record<string, unknown>> }>();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      id: linkId,
      visibility_state: 'allowed',
      source_id: sourceVoc.id,
      target_id: targetVoc.id,
    });
  });

  it('POST from an unreadable voc source is permission.denied for voc.triage without voc.read (FO ADR-0047)', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-post-tri`,
      'Links POST Triage MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'POST Triage Source VOC',
    );
    const targetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'POST Triage Target VOC',
    );

    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('post-tri'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await postEntityLink(devCookie, sourceVoc.id, targetVoc.id);
    expect(res.statusCode).toBe(403);
    expect(res.json<{ code: string }>().code).toBe('permission.denied');
  });

  it('VOC detail returns active outbound related_to links on the Links tab payload', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${sourceVoc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ links?: Array<{ id: string; visibility_state: string }> }>();
    expect(
      body.links?.some((link) => link.id === linkId && link.visibility_state === 'allowed'),
    ).toBe(true);
  });

  it('PATCH detaches an active related_to link, preserves the row, and audits the detach', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const res = await patchEntityLink(adminCookie, linkId, { reason: 'No longer relevant' });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ id: string; status: string; detached_at: string | null }>();
    expect(body).toMatchObject({ id: linkId, status: 'detached' });
    expect(body.detached_at).toEqual(expect.any(String));

    const linkRows = await migrateHandle.pool.query<{
      status: string;
      detached_by: string | null;
      detach_reason: string | null;
      detached_at: Date | null;
    }>(
      `select status, detached_by, detach_reason, detached_at
        from core.entity_links
        where id = $1`,
      [linkId],
    );
    expect(linkRows.rowCount).toBe(1);
    expect(linkRows.rows[0]).toMatchObject({
      status: 'detached',
      detached_by: adminActorId,
      detach_reason: 'No longer relevant',
    });
    expect(linkRows.rows[0]?.detached_at).toBeInstanceOf(Date);

    const auditRows = await migrateHandle.pool.query<{ detail: Record<string, unknown> }>(
      `select detail from core.audit_log
        where event_type = 'entity_link.detached' and subject_id = $1`,
      [linkId],
    );
    expect(auditRows.rowCount).toBe(1);
    expect(auditRows.rows[0]?.detail).toMatchObject({
      link_id: linkId,
      source: { type: 'voc', id: sourceVoc.id },
      target: { type: 'voc', id: targetVoc.id },
      relation_type: 'related_to',
      reason: 'No longer relevant',
    });
  });

  it('after detach, GET /entity-links and VOC detail Links tab omit the detached link', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const detach = await patchEntityLink(adminCookie, linkId, { reason: 'Superseded' });
    expect(detach.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: `/entity-links?source_type=voc&source_id=${sourceVoc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(list.statusCode).toBe(200);
    expect(
      list.json<{ items: Array<{ id: string }> }>().items.some((item) => item.id === linkId),
    ).toBe(false);

    const detail = await app.inject({
      method: 'GET',
      url: `/vocs/${sourceVoc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json<{ links?: Array<{ id: string }> }>();
    expect(body.links?.some((link) => link.id === linkId)).toBe(false);
  });

  it('GET workspace inventory returns active and detached rows newest-first', async () => {
    const firstPair = await seedVocPair();
    const secondPair = await seedVocPair();

    const oldActive = await postEntityLink(
      adminCookie,
      firstPair.sourceVoc.id,
      firstPair.targetVoc.id,
    );
    expect(oldActive.statusCode).toBe(201);
    const oldActiveId = oldActive.json<{ id: string }>().id;

    const newerDetached = await postEntityLink(
      adminCookie,
      secondPair.sourceVoc.id,
      secondPair.targetVoc.id,
    );
    expect(newerDetached.statusCode).toBe(201);
    const newerDetachedId = newerDetached.json<{ id: string }>().id;
    const detach = await patchEntityLink(adminCookie, newerDetachedId, {
      reason: 'Inventory fixture',
    });
    expect(detach.statusCode).toBe(200);

    await migrateHandle.pool.query(
      `update core.entity_links
        set created_at = case
          when id = $1 then now() - interval '2 hours'
          when id = $2 then now() - interval '1 hour'
          else created_at
        end
        where id in ($1, $2)`,
      [oldActiveId, newerDetachedId],
    );

    const res = await getEntityLinks(adminCookie, '?scope=workspace');
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      items: Array<{ id: string; status: string; visibility_state: string }>;
    }>();
    const fixtureItems = body.items.filter((item) =>
      [oldActiveId, newerDetachedId].includes(item.id),
    );
    expect(fixtureItems.map((item) => item.id)).toEqual([newerDetachedId, oldActiveId]);
    expect(fixtureItems.map((item) => item.status).sort()).toEqual(['active', 'detached']);
    expect(fixtureItems.every((item) => item.visibility_state === 'allowed')).toBe(true);
  });

  it('GET workspace inventory paginates in a stable order and enforces the page-size bounds', async () => {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();
    const targetTwo = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Paged target two',
    );
    const targetThree = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Paged target three',
    );
    const fixtureIds = await Promise.all(
      [targetVoc, targetTwo, targetThree].map((target) =>
        seedEntityLinkDirectly({
          sourceId: sourceVoc.id,
          targetId: target.id,
          managedSystemId: msA,
          visibility: 'internal_only',
        }),
      ),
    );
    await migrateHandle.pool.query(
      `update core.entity_links
          set created_at = '2026-09-01T00:00:00.000000+00:00'::timestamptz
        where id = any($1::uuid[])`,
      [fixtureIds],
    );
    const expectedRows = await migrateHandle.pool.query<{ id: string }>(
      `select id from core.entity_links
        where workspace_id = $1 and id = any($2::uuid[])
        order by created_at desc, id desc`,
      [WORKSPACE_ID, fixtureIds],
    );
    const expectedIds = expectedRows.rows.map((row) => row.id);

    const first = await getEntityLinks(
      adminCookie,
      `?scope=workspace&managed_system_id=${msA}&limit=2`,
    );
    expect(first.statusCode).toBe(200);
    const firstBody = first.json<{
      items: Array<{ id: string }>;
      page: {
        has_more: boolean;
        cursor?: string;
        status_counts?: { active: number; stale: number; detached: number; revoked: number };
      };
    }>();
    expect(firstBody.items.map((item) => item.id)).toEqual(expectedIds.slice(0, 2));
    expect(firstBody.page.has_more).toBe(true);
    expect(firstBody.page.cursor).toBeDefined();
    expect(firstBody.page.status_counts).toEqual({
      active: expect.any(Number),
      stale: expect.any(Number),
      detached: expect.any(Number),
      revoked: expect.any(Number),
    });
    const pageCursor = firstBody.page.cursor;
    if (pageCursor === undefined)
      throw new Error('expected a cursor for the second inventory page');

    const second = await getEntityLinks(
      adminCookie,
      `?scope=workspace&managed_system_id=${msA}&limit=2&cursor=${encodeURIComponent(pageCursor)}`,
    );
    expect(second.statusCode).toBe(200);
    const secondBody = second.json<{
      items: Array<{ id: string }>;
      page: { has_more: boolean; cursor?: string };
    }>();
    expect(secondBody.items.map((item) => item.id)).toEqual(expectedIds.slice(2));
    expect(secondBody.page.has_more).toBe(false);
    expect(secondBody.page.cursor).toBeUndefined();
    expect([...firstBody.items, ...secondBody.items].map((item) => item.id)).toEqual(expectedIds);

    const one = await getEntityLinks(
      adminCookie,
      `?scope=workspace&managed_system_id=${msA}&limit=1`,
    );
    expect(one.json<{ items: Array<{ id: string }> }>().items.map((item) => item.id)).toEqual([
      expectedIds[0],
    ]);
    const invalidLimit = await getEntityLinks(
      adminCookie,
      `?scope=workspace&managed_system_id=${msA}&limit=101`,
    );
    expect(invalidLimit.statusCode).toBe(422);
  });

  describe('default page size 50, cap 100 (#1266 b5b)', () => {
    const LINKS = 55;

    async function seedManyLinks(): Promise<{ msA: string; sourceId: string; linkIds: string[] }> {
      const { msA, sourceVoc } = await seedVocPair();
      const targets = await Promise.all(
        Array.from({ length: LINKS }, (_, index) =>
          insertVocDirectly(migrateHandle, WORKSPACE_ID, msA, reporterId, `Bulk target ${index}`),
        ),
      );
      const linkIds = await Promise.all(
        targets.map((target) =>
          seedEntityLinkDirectly({
            sourceId: sourceVoc.id,
            targetId: target.id,
            managedSystemId: msA,
            visibility: 'internal_only',
          }),
        ),
      );
      return { msA, sourceId: sourceVoc.id, linkIds };
    }

    type LinksPage = {
      items: Array<{ id: string }>;
      page: { has_more: boolean; cursor?: string };
    };

    async function walk(query: string): Promise<{ pages: LinksPage[]; ids: string[] }> {
      const pages: LinksPage[] = [];
      let cursor: string | undefined;
      do {
        const response = await getEntityLinks(
          adminCookie,
          `${query}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        expect(response.statusCode).toBe(200);
        const body = response.json<LinksPage>();
        pages.push(body);
        cursor = body.page.cursor;
      } while (cursor !== undefined);
      return { pages, ids: pages.flatMap((page) => page.items.map((item) => item.id)) };
    }

    it('inventory mode without limit returns 50 rows and a cursor, then the rest', async () => {
      const { msA, linkIds } = await seedManyLinks();
      const { pages, ids } = await walk(`?scope=workspace&managed_system_id=${msA}`);
      expect(pages.map((page) => page.items.length)).toEqual([50, LINKS - 50]);
      expect(pages[0]?.page.has_more).toBe(true);
      expect(pages[1]?.page.has_more).toBe(false);
      expect(pages[1]?.page.cursor).toBeUndefined();
      expect(new Set(ids).size).toBe(LINKS);
      expect([...ids].sort()).toEqual(expect.arrayContaining([...linkIds].sort()));
    });

    it('endpoint mode without limit returns 50 rows and a cursor, then the rest in stable order', async () => {
      const { sourceId, linkIds } = await seedManyLinks();
      const { pages, ids } = await walk(`?source_type=voc&source_id=${sourceId}`);
      expect(pages.map((page) => page.items.length)).toEqual([50, LINKS - 50]);
      expect(pages[0]?.page.has_more).toBe(true);
      expect(pages[1]?.page).toEqual({ has_more: false });
      expect(new Set(ids).size).toBe(LINKS);
      expect([...ids].sort()).toEqual([...linkIds].sort());
      const expectedOrder = await migrateHandle.pool.query<{ id: string }>(
        `select id from core.entity_links
          where workspace_id = $1 and id = any($2::uuid[])
          order by created_at desc, id desc`,
        [WORKSPACE_ID, linkIds],
      );
      expect(ids).toEqual(expectedOrder.rows.map((row) => row.id));
    });

    it('endpoint mode honours limit, caps it at 100 and rejects a malformed cursor', async () => {
      const { sourceId } = await seedManyLinks();
      const small = await getEntityLinks(
        adminCookie,
        `?source_type=voc&source_id=${sourceId}&limit=10`,
      );
      expect(small.statusCode).toBe(200);
      expect(small.json<LinksPage>().items).toHaveLength(10);
      expect(small.json<LinksPage>().page.has_more).toBe(true);
      const max = await getEntityLinks(
        adminCookie,
        `?source_type=voc&source_id=${sourceId}&limit=100`,
      );
      expect(max.json<LinksPage>().items).toHaveLength(LINKS);
      expect(max.json<LinksPage>().page.has_more).toBe(false);
      const over = await getEntityLinks(
        adminCookie,
        `?source_type=voc&source_id=${sourceId}&limit=101`,
      );
      expect(over.statusCode).toBe(422);
      const badCursor = await getEntityLinks(
        adminCookie,
        `?source_type=voc&source_id=${sourceId}&cursor=not-a-cursor`,
      );
      expect(badCursor.statusCode).toBe(422);
      expect(badCursor.json().detail.fields).toEqual([
        expect.objectContaining({ path: ['cursor'], code: 'invalid_cursor' }),
      ]);
    });

    it('endpoint mode keeps hiding an unreadable endpoint whatever the paging params are', async () => {
      const { sourceId } = await seedManyLinks();
      const stranger = await insertDevActor(dbHandle, WORKSPACE_ID, uid('pagehide'));
      const strangerCookie = await loginAs(app, stranger.externalId);
      for (const query of ['', '&limit=5', '&limit=5&cursor=eyJ4IjoxfQ==']) {
        const response = await getEntityLinks(
          strangerCookie,
          `?source_type=voc&source_id=${sourceId}${query}`,
        );
        expect([404, 422]).toContain(response.statusCode);
        if (response.statusCode === 404) expect(response.json().code).toBe('not_found.record');
      }
    });
  });

  it('GET workspace inventory filters command-only tuples before applying the page limit', async () => {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();
    const visible = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(visible.statusCode).toBe(201);
    const visibleId = visible.json<{ id: string }>().id;
    const finding = await seedFindingDirectly({ managedSystemId: msA, sourceVocId: sourceVoc.id });
    const commandResponses = await Promise.all([seedSurveyResponse(msA), seedSurveyResponse(msA)]);
    const commandOnlyIds = await Promise.all(
      commandResponses.map(({ responseId }) =>
        seedEntityLinkDirectly({
          sourceType: 'survey_response',
          sourceId: responseId,
          targetType: 'finding',
          targetId: finding.id,
          relationType: 'generated_finding',
          managedSystemId: msA,
          visibility: 'internal_only',
        }),
      ),
    );
    await migrateHandle.pool.query(
      `update core.entity_links
          set created_at = case id
            when $1::uuid then '2026-09-03T00:00:00.000000+00:00'::timestamptz
            when $2::uuid then '2026-09-02T00:00:00.000000+00:00'::timestamptz
            when $3::uuid then '2026-09-01T00:00:00.000000+00:00'::timestamptz
          end
        where id = any($4::uuid[])`,
      [commandOnlyIds[0], commandOnlyIds[1], visibleId, [...commandOnlyIds, visibleId]],
    );

    const first = await getEntityLinks(
      adminCookie,
      `?scope=workspace&managed_system_id=${msA}&limit=1`,
    );
    expect(first.statusCode).toBe(200);
    const body = first.json<{
      items: Array<{ id: string }>;
      page: { has_more: boolean; cursor?: string };
    }>();
    expect(body.items.map((item) => item.id)).toEqual([visibleId]);
    expect(body.page.has_more).toBe(false);
    expect(body.page.cursor).toBeUndefined();
  });

  it('GET workspace inventory resolves repeated endpoint subjects and summaries once per page', async () => {
    const { msA, sourceVoc, targetVoc } = await seedVocPair();
    const targetTwo = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Repeated endpoint target two',
    );
    await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    await postEntityLink(adminCookie, sourceVoc.id, targetTwo.id);

    const permissionSubjectSpy = vi.spyOn(vocEntityLinkProvider, 'getPermissionSubject');
    const internalSummarySpy = vi.spyOn(vocEntityLinkProvider, 'getInternalSummary');
    try {
      const res = await getEntityLinks(adminCookie, `?scope=workspace&managed_system_id=${msA}`);
      expect(res.statusCode).toBe(200);
      expect(res.json<{ items: unknown[] }>().items).toHaveLength(2);
      expect(permissionSubjectSpy.mock.calls.map((call) => call[2]).sort()).toEqual(
        [sourceVoc.id, targetVoc.id, targetTwo.id].sort(),
      );
      expect(internalSummarySpy.mock.calls.map((call) => call[2]).sort()).toEqual(
        [sourceVoc.id, targetVoc.id, targetTwo.id].sort(),
      );
    } finally {
      permissionSubjectSpy.mockRestore();
      internalSummarySpy.mockRestore();
    }
  });

  it('GET workspace inventory status filter narrows to detached rows', async () => {
    const firstPair = await seedVocPair();
    const secondPair = await seedVocPair();
    const active = await postEntityLink(
      adminCookie,
      firstPair.sourceVoc.id,
      firstPair.targetVoc.id,
    );
    expect(active.statusCode).toBe(201);

    const detached = await postEntityLink(
      adminCookie,
      secondPair.sourceVoc.id,
      secondPair.targetVoc.id,
    );
    expect(detached.statusCode).toBe(201);
    const detachedId = detached.json<{ id: string }>().id;
    const detach = await patchEntityLink(adminCookie, detachedId, { reason: 'Status filter' });
    expect(detach.statusCode).toBe(200);

    const res = await getEntityLinks(adminCookie, '?scope=workspace&status=detached');
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<{ id: string; status: string }> }>();
    expect(body.items.some((item) => item.id === detachedId)).toBe(true);
    expect(body.items.every((item) => item.status === 'detached')).toBe(true);
  });

  it('GET workspace inventory emits hidden stubs when actor lacks either endpoint scope', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-inva`,
      'Inventory MS-A',
    );
    const msB = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-invb`,
      'Inventory MS-B',
    );
    const visibleSource = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Inventory Visible Source',
    );
    const visibleTarget = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Inventory Visible Target',
    );
    const hiddenTarget = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msB,
      reporterId,
      'Inventory Hidden Target',
    );

    const allowed = await postEntityLink(adminCookie, visibleSource.id, visibleTarget.id);
    expect(allowed.statusCode).toBe(201);
    // Cross-MS creation is rejected (#388); seed the out-of-scope-target row
    // directly so the hidden-stub inventory behavior below stays covered.
    const allowedId = allowed.json<{ id: string }>().id;
    const hiddenId = await seedEntityLinkDirectly({
      sourceId: visibleSource.id,
      targetId: hiddenTarget.id,
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('invvis'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await getEntityLinks(devCookie, '?scope=workspace');
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<Record<string, unknown>> }>();
    const allowedRow = body.items.find((item) => item.id === allowedId);
    const hiddenRow = body.items.find((item) => item.id === hiddenId);
    expect(allowedRow).toMatchObject({
      visibility_state: 'allowed',
      source_id: visibleSource.id,
      target_id: visibleTarget.id,
    });
    expect(hiddenRow).toMatchObject({
      visibility_state: 'hidden',
      status: 'active',
      relation_type: 'related_to',
    });
    expect(hiddenRow?.source_id).toBeUndefined();
    expect(hiddenRow?.target_id).toBeUndefined();
  });

  it('GET workspace inventory preserves endpoint visibility payloads across one-row pages', async () => {
    const msA = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-paged-visibility-a`,
      'Paged Visibility MS-A',
    );
    const msB = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-paged-visibility-b`,
      'Paged Visibility MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Paged Visibility Source',
    );
    const hiddenTarget = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msB,
      adminActorId,
      'Paged Visibility Hidden Target',
    );
    const deniedTarget = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      adminActorId,
      'Paged Visibility Denied Target',
    );
    const reporterTask = await insertTaskRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: 'Reporter safe paged Task',
      status: 'doing',
      createdBy: adminActorId,
    });
    const linkIds = {
      hidden: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: hiddenTarget.id,
        managedSystemId: msA,
        visibility: 'internal_only',
      }),
      denied: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: deniedTarget.id,
        managedSystemId: msA,
        visibility: 'admin_only',
      }),
      reporterSummary: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetType: 'task',
        targetId: reporterTask.id,
        relationType: 'evidence_of',
        managedSystemId: msA,
        visibility: 'summary_visible',
      }),
    };
    await migrateHandle.pool.query(
      `update core.entity_links
          set created_at = case id
            when $1::uuid then '2026-09-03T00:00:00.000000+00:00'::timestamptz
            when $2::uuid then '2026-09-02T00:00:00.000000+00:00'::timestamptz
            when $3::uuid then '2026-09-01T00:00:00.000000+00:00'::timestamptz
          end
        where id = any($4::uuid[])`,
      [linkIds.hidden, linkIds.denied, linkIds.reporterSummary, Object.values(linkIds)],
    );

    const { id: developerId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('paged-visibility'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'voc.read', msA, adminActorId);
    const developerCookie = await loginAs(app, externalId);
    const reporterCookie = await loginAs(app, 'mock-user-1');

    async function expectPagedPayloadsMatchEndpointRead(cookie: string) {
      const unpaged = await getEntityLinks(cookie, `?source_type=voc&source_id=${sourceVoc.id}`);
      expect(unpaged.statusCode).toBe(200);
      const unpagedItems = unpaged.json<{ items: Array<Record<string, unknown>> }>().items;
      const serializedById = new Map(
        unpagedItems.map((item) => [item.id as string, JSON.stringify(item)]),
      );

      const pageItems: Array<Record<string, unknown>> = [];
      let cursor: string | undefined;
      for (let index = 0; index < 3; index += 1) {
        const page = await getEntityLinks(
          cookie,
          `?scope=workspace&managed_system_id=${msA}&limit=1${
            cursor !== undefined ? `&cursor=${encodeURIComponent(cursor)}` : ''
          }`,
        );
        expect(page.statusCode).toBe(200);
        const body = page.json<{
          items: Array<Record<string, unknown>>;
          page: { has_more: boolean; cursor?: string };
        }>();
        expect(body.items).toHaveLength(1);
        const item = body.items[0];
        if (!item) throw new Error('expected one Entity Link on each visibility page');
        pageItems.push(item);
        cursor = body.page.cursor;
        expect(body.page.has_more).toBe(index < 2);
      }

      expect(pageItems.map((item) => item.id)).toEqual([
        linkIds.hidden,
        linkIds.denied,
        linkIds.reporterSummary,
      ]);
      for (const item of pageItems) {
        expect(JSON.stringify(item)).toBe(serializedById.get(item.id as string));
      }
      return pageItems;
    }

    const developerPages = await expectPagedPayloadsMatchEndpointRead(developerCookie);
    expect(developerPages.map((item) => item.visibility_state)).toEqual([
      'hidden',
      'denied',
      'hidden',
    ]);

    const reporterPages = await expectPagedPayloadsMatchEndpointRead(reporterCookie);
    expect(reporterPages.map((item) => item.visibility_state)).toEqual([
      'hidden',
      'hidden',
      'summary_visible',
    ]);
    expect(reporterPages[2]).toMatchObject({
      visibility_state: 'summary_visible',
      summary: {
        target_type: 'task',
        public_title: 'Reporter safe paged Task',
        reporter_facing_status: '진행 중',
      },
    });
  });

  it('GET workspace inventory hides voc↔voc rows from a triage-only actor (FO ADR-0047)', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-inv-tri`,
      'Links Inventory Triage MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Inventory Triage Source VOC',
    );
    const targetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Inventory Triage Target VOC',
    );
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    // The workspace inventory route needs no capability beyond a session
    // (routes.ts gates on requireSession/requireWorkspace only), so a plain
    // voc.triage actor can call it; per FO ADR-0047 the voc↔voc row must come
    // back hidden with no endpoint ids.
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('inv-tri'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await getEntityLinks(devCookie, '?scope=workspace');
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<Record<string, unknown>> }>();
    const hiddenRow = body.items.find((item) => item.id === linkId);
    expect(hiddenRow).toBeDefined();
    expect(hiddenRow).toMatchObject({
      visibility_state: 'hidden',
      status: 'active',
      relation_type: 'related_to',
    });
    expect(hiddenRow?.source_id).toBeUndefined();
    expect(hiddenRow?.target_id).toBeUndefined();
  });

  it('GET read paths enforce the stored visibility matrix for seeded non-creatable rows', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-matrixa`,
      'Visibility Matrix MS-A',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Matrix Source VOC',
    );
    const targets = await Promise.all(
      ['internal_only', 'summary_visible', 'visible_to_reporter', 'admin_only'].map((visibility) =>
        insertVocDirectly(dbHandle, WORKSPACE_ID, msA, reporterId, `Matrix Target ${visibility}`),
      ),
    );
    const [internalTarget, summaryTarget, reporterTarget, adminTarget] = targets;
    if (!internalTarget || !summaryTarget || !reporterTarget || !adminTarget) {
      throw new Error('visibility matrix target seed failed');
    }
    const ids = {
      internal_only: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: internalTarget.id,
        managedSystemId: msA,
        visibility: 'internal_only',
      }),
      summary_visible: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: summaryTarget.id,
        managedSystemId: msA,
        visibility: 'summary_visible',
      }),
      visible_to_reporter: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: reporterTarget.id,
        managedSystemId: msA,
        visibility: 'visible_to_reporter',
      }),
      admin_only: await seedEntityLinkDirectly({
        sourceId: sourceVoc.id,
        targetId: adminTarget.id,
        managedSystemId: msA,
        visibility: 'admin_only',
      }),
    };

    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('matrix'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, reporterId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);
    const reporterCookie = await loginAs(app, 'mock-user-1');

    const admin = await getEntityLinks(adminCookie, `?source_type=voc&source_id=${sourceVoc.id}`);
    expect(admin.statusCode).toBe(200);
    expect(
      Object.fromEntries(
        admin
          .json<{ items: Array<{ id: string; visibility_state: string }> }>()
          .items.filter((item) => Object.values(ids).includes(item.id))
          .map((item) => [item.id, item.visibility_state]),
      ),
    ).toEqual({
      [ids.internal_only]: 'allowed',
      [ids.summary_visible]: 'allowed',
      [ids.visible_to_reporter]: 'allowed',
      [ids.admin_only]: 'allowed',
    });

    const developer = await getEntityLinks(devCookie, '?scope=workspace');
    expect(developer.statusCode).toBe(200);
    expect(
      Object.fromEntries(
        developer
          .json<{ items: Array<{ id: string; visibility_state: string }> }>()
          .items.filter((item) => Object.values(ids).includes(item.id))
          .map((item) => [item.id, item.visibility_state]),
      ),
    ).toEqual({
      [ids.internal_only]: 'allowed',
      [ids.summary_visible]: 'allowed',
      [ids.visible_to_reporter]: 'allowed',
      [ids.admin_only]: 'denied',
    });

    const reporter = await getEntityLinks(reporterCookie, '?scope=workspace');
    expect(reporter.statusCode).toBe(200);
    expect(
      Object.fromEntries(
        reporter
          .json<{ items: Array<{ id: string; visibility_state: string }> }>()
          .items.filter((item) => Object.values(ids).includes(item.id))
          .map((item) => [item.id, item.visibility_state]),
      ),
    ).toEqual({
      [ids.internal_only]: 'hidden',
      [ids.summary_visible]: 'hidden',
      [ids.visible_to_reporter]: 'allowed',
      [ids.admin_only]: 'hidden',
    });
  });

  it('GET read paths enforce the FO ADR-0024 finding target row', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-finda`,
      'Finding Matrix MS-A',
    );
    const msB = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-findb`,
      'Finding Matrix MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Finding Matrix Source VOC',
    );
    const readableFinding = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: 'Readable Finding',
    });
    const unreadableFinding = await seedFindingDirectly({
      managedSystemId: msB,
      sourceVocId: sourceVoc.id,
      title: 'Unreadable Finding',
    });

    const allowedId = await seedEntityLinkDirectly({
      sourceId: sourceVoc.id,
      targetType: 'finding',
      targetId: readableFinding.id,
      relationType: 'created_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });
    const mixedId = await seedEntityLinkDirectly({
      sourceId: sourceVoc.id,
      targetType: 'finding',
      targetId: unreadableFinding.id,
      relationType: 'created_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    const { id: scopedDevId, externalId: scopedDevExternalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('findok'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, scopedDevId, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, scopedDevId, 'finding.read', msA, adminActorId);
    const scopedDevCookie = await loginAs(app, scopedDevExternalId);

    const { id: outScopeDevId, externalId: outScopeExternalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('findno'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, outScopeDevId, 'voc.read', msB, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, outScopeDevId, 'finding.read', msB, adminActorId);
    const outScopeCookie = await loginAs(app, outScopeExternalId);
    const reporterCookie = await loginAs(app, 'mock-user-1');

    const admin = await getEntityLinks(adminCookie, '?scope=workspace');
    expect(admin.statusCode).toBe(200);
    expect(
      Object.fromEntries(
        admin
          .json<{ items: Array<{ id: string; visibility_state: string }> }>()
          .items.filter((item) => [allowedId, mixedId].includes(item.id))
          .map((item) => [item.id, item.visibility_state]),
      ),
    ).toEqual({
      [allowedId]: 'allowed',
      [mixedId]: 'allowed',
    });

    const developer = await getEntityLinks(scopedDevCookie, '?scope=workspace');
    expect(developer.statusCode).toBe(200);
    const developerRows = developer.json<{ items: Array<Record<string, unknown>> }>().items;
    expect(developerRows.find((item) => item.id === allowedId)).toMatchObject({
      visibility_state: 'allowed',
      source_id: sourceVoc.id,
      target_id: readableFinding.id,
      target_type: 'finding',
      target_summary: {
        type: 'finding',
        id: readableFinding.id,
        display_id: readableFinding.display_id,
      },
      relation_type: 'created_finding',
    });
    expect(readableFinding.display_id).toMatch(/^FIN-\d+$/);
    const mixedRow = developerRows.find((item) => item.id === mixedId);
    expect(mixedRow).toMatchObject({
      visibility_state: 'hidden',
      target_type: 'finding',
      relation_type: 'created_finding',
    });
    expect(mixedRow?.source_id).toBeUndefined();
    expect(mixedRow?.target_id).toBeUndefined();

    const outScope = await getEntityLinks(outScopeCookie, '?scope=workspace');
    expect(outScope.statusCode).toBe(200);
    expect(
      outScope
        .json<{ items: Array<{ id: string; visibility_state: string }> }>()
        .items.filter((item) => [allowedId, mixedId].includes(item.id))
        .every((item) => item.visibility_state === 'hidden'),
    ).toBe(true);

    const reporter = await getEntityLinks(reporterCookie, '?scope=workspace');
    expect(reporter.statusCode).toBe(200);
    expect(
      reporter
        .json<{ items: Array<{ id: string; visibility_state: string }> }>()
        .items.filter((item) => [allowedId, mixedId].includes(item.id))
        .every((item) => item.visibility_state === 'hidden'),
    ).toBe(true);
  });

  it('GET inventory includes a source summary only when both endpoints are readable', async () => {
    const msA = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-source-summary-a`,
      'Source Summary MS-A',
    );
    const msB = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-source-summary-b`,
      'Source Summary MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Source summary seed VOC',
    );
    const sourceTitle = 'Internal source cluster name';
    const sourceCluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: sourceTitle,
      status: 'confirmed',
      createdBy: adminActorId,
    });
    const readableFinding = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: 'Readable target Finding',
    });
    const unreadableFinding = await seedFindingDirectly({
      managedSystemId: msB,
      sourceVocId: sourceVoc.id,
      title: 'Unreadable target Finding',
    });
    const allowedId = await seedEntityLinkDirectly({
      sourceType: 'voc_cluster',
      sourceId: sourceCluster.id,
      targetType: 'finding',
      targetId: readableFinding.id,
      relationType: 'created_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });
    const hiddenId = await seedEntityLinkDirectly({
      sourceType: 'voc_cluster',
      sourceId: sourceCluster.id,
      targetType: 'finding',
      targetId: unreadableFinding.id,
      relationType: 'created_finding',
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    const { id: developerId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('srcsum'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'finding.read', msA, adminActorId);
    const developerCookie = await loginAs(app, externalId);
    const developer = await getEntityLinks(developerCookie, '?scope=workspace');
    expect(developer.statusCode).toBe(200);
    const rows = developer.json<{ items: Array<Record<string, unknown>> }>().items;
    const allowedRow = rows.find((item) => item.id === allowedId);
    expect(allowedRow).toMatchObject({
      visibility_state: 'allowed',
      source_summary: {
        type: 'voc_cluster',
        id: sourceCluster.id,
        display_id: sourceCluster.display_id,
        title: sourceTitle,
      },
    });

    const hiddenRow = rows.find((item) => item.id === hiddenId);
    expect(hiddenRow).toMatchObject({ visibility_state: 'hidden' });
    expect(hiddenRow?.source_id).toBeUndefined();
    expect(hiddenRow?.target_id).toBeUndefined();
    expect(hiddenRow?.source_summary).toBeUndefined();
    expect(JSON.stringify(hiddenRow)).not.toContain(sourceTitle);
  });

  it('GET workspace inventory q matches readable endpoint titles and ids without disclosing hidden links (#1374)', async () => {
    const token = uid('qsearch').replace(/[^a-z0-9]/gi, '');
    const msA = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-a`,
      'Q Search MS-A',
    );
    const msB = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-b`,
      'Q Search MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Q search seed VOC',
    );
    const cluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: `Cluster ${token}`,
      status: 'confirmed',
      createdBy: adminActorId,
    });
    const readableOne = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: `Readable one ${token}`,
    });
    const readableTwo = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: `Readable two ${token}`,
    });
    const unreadable = await seedFindingDirectly({
      managedSystemId: msB,
      sourceVocId: sourceVoc.id,
      title: `Secret ${token}`,
    });
    const seed = (targetId: string, managedSystemId: string) =>
      seedEntityLinkDirectly({
        sourceType: 'voc_cluster',
        sourceId: cluster.id,
        targetType: 'finding',
        targetId,
        relationType: 'created_finding',
        managedSystemId,
        visibility: 'internal_only',
      });
    const oneId = await seed(readableOne.id, msA);
    const twoId = await seed(readableTwo.id, msA);
    const hiddenId = await seed(unreadable.id, msA);

    const { id: developerId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('qsrch'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'finding.read', msA, adminActorId);
    const cookie = await loginAs(app, externalId);
    type Body = {
      items: Array<{ id: string }>;
      page: {
        has_more: boolean;
        cursor?: string;
        status_counts?: { active: number; stale: number; detached: number; revoked: number };
      };
    };
    const search = async (query: string) => {
      const res = await getEntityLinks(cookie, `?scope=workspace&${query}`);
      expect(res.statusCode).toBe(200);
      return res.json<Body>();
    };
    const ids = (body: Body) => body.items.map((item) => item.id).sort();

    // The cluster title matches both readable links; the unreadable link never shows or counts.
    const byCluster = await search(`q=${encodeURIComponent(`cluster ${token}`)}`);
    expect(ids(byCluster)).toEqual([oneId, twoId].sort());
    expect(byCluster.page.status_counts).toEqual({ active: 2, stale: 0, detached: 0, revoked: 0 });
    // An endpoint title (case-insensitive substring) and a display id (prefix) match.
    expect(ids(await search(`q=${encodeURIComponent(`READABLE ONE ${token}`)}`))).toEqual([oneId]);
    expect(ids(await search(`q=${encodeURIComponent(readableTwo.display_id.toLowerCase())}`))).toEqual(
      [twoId],
    );
    // A title only the hidden endpoint has matches nothing and counts nothing.
    const secret = await search(`q=${encodeURIComponent(`secret ${token}`)}`);
    expect(secret.items).toEqual([]);
    expect(secret.page.status_counts).toEqual({ active: 0, stale: 0, detached: 0, revoked: 0 });
    expect(JSON.stringify(secret)).not.toContain(hiddenId);
    // LIKE wildcards are literal.
    expect((await search('q=%25')).items).toEqual([]);
    expect((await search('q=_')).items).toEqual([]);
    // Combines with the status, relation type and Managed System filters.
    expect(ids(await search(`q=${token}&status=active`))).toEqual([oneId, twoId].sort());
    expect((await search(`q=${token}&status=detached`)).items).toEqual([]);
    expect(ids(await search(`q=${token}&relation_type=created_finding`))).toEqual(
      [oneId, twoId].sort(),
    );
    expect((await search(`q=${token}&managed_system_id=${msB}`)).items).toEqual([]);
    expect(ids(await search(`q=${token}&managed_system_id=${msA}`))).toEqual([oneId, twoId].sort());
    // Keyset paging walks the matches once each.
    const first = await search(`q=${token}&limit=1`);
    expect(first.items).toHaveLength(1);
    expect(first.page.has_more).toBe(true);
    const cursor = first.page.cursor;
    expect(cursor).toBeDefined();
    const second = await search(`q=${token}&limit=1&cursor=${encodeURIComponent(cursor ?? '')}`);
    expect(second.items).toHaveLength(1);
    expect(second.page.has_more).toBe(false);
    expect(second.page.cursor).toBeUndefined();
    expect(second.page.status_counts).toBeUndefined();
    expect([first.items[0]?.id, second.items[0]?.id].sort()).toEqual([oneId, twoId].sort());
    // Over-long q is a validation error, not a silent truncation.
    const tooLong = await getEntityLinks(cookie, `?scope=workspace&q=${'x'.repeat(201)}`);
    expect(tooLong.statusCode).toBe(422);
  });

  /** A developer who reads findings and VOCs in `msA` only, plus `msA`/`msB` and a cluster in `msA`. */
  async function prepareQSearch(token: string) {
    const msA = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-a`,
      'Q MS-A',
    );
    const msB = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-b`,
      'Q MS-B',
    );
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Q seed VOC',
    );
    const cluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: `Cluster ${token}`,
      status: 'confirmed',
      createdBy: adminActorId,
    });
    const { id: developerId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('qsrch'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, developerId, 'finding.read', msA, adminActorId);
    const cookie = await loginAs(app, externalId);
    type Body = {
      items: Array<{ id: string }>;
      page: {
        has_more: boolean;
        cursor?: string;
        status_counts?: {
          active: number;
          stale: number;
          detached: number;
          revoked: number;
        };
      };
    };
    const search = async (query: string) => {
      const res = await getEntityLinks(cookie, `?scope=workspace&${query}`);
      expect(res.statusCode).toBe(200);
      return res.json<Body>();
    };
    const seedReadable = async (title: string, createdAt: string, id?: string) => {
      const finding = await seedFindingDirectly({
        managedSystemId: msA,
        sourceVocId: sourceVoc.id,
        title,
      });
      return seedEntityLinkDirectly({
        sourceType: 'voc_cluster',
        sourceId: cluster.id,
        targetType: 'finding',
        targetId: finding.id,
        relationType: 'created_finding',
        managedSystemId: msA,
        visibility: 'internal_only',
        createdAt,
        ...(id !== undefined ? { id } : {}),
      });
    };
    return { msA, msB, cluster, cookie, search, seedReadable };
  }

  it('GET workspace inventory q is not changed by newer hidden or denied links (#1374 M1)', async () => {
    const token = uid('qhid').replace(/[^a-z0-9]/gi, '');
    const { msB, cluster, search, seedReadable } = await prepareQSearch(token);
    const oldMatch = await seedReadable(`Old match ${token}`, '2026-01-01T00:00:00.000000Z');
    const olderMatch = await seedReadable(`Older match ${token}`, '2025-12-01T00:00:00.000000Z');
    const baseline = await search(`q=${token}&limit=1`);
    expect(baseline.items.map((item) => item.id)).toEqual([oldMatch]);
    expect(baseline.page.has_more).toBe(true);
    expect(baseline.page.status_counts).toEqual({
      active: 2,
      stale: 0,
      detached: 0,
      revoked: 0,
    });

    // More than one scan batch of newer links whose target is not readable: they never match,
    // count or move a cursor, and they must not push the readable matches out of the search.
    await migrateHandle.pool.query(
      `insert into core.entity_links (
         workspace_id, source_type, source_id, target_type, target_id,
         relation_type, visibility, status, managed_system_id, created_by, created_at
       )
       select $1, 'voc_cluster', $2, 'finding', gen_random_uuid(),
         'created_finding', 'internal_only', 'active', $3, $4,
         '2026-06-01T00:00:00Z'::timestamptz + (n || ' seconds')::interval
       from generate_series(1, 1100) as n`,
      [WORKSPACE_ID, cluster.id, msB, adminActorId],
    );
    const after = await search(`q=${token}&limit=1`);
    expect(after).toEqual(baseline);
    const next = await search(
      `q=${token}&limit=1&cursor=${encodeURIComponent(after.page.cursor ?? '')}`,
    );
    expect(next.items.map((item) => item.id)).toEqual([olderMatch]);
    expect(next.page.has_more).toBe(false);
  });

  it('GET workspace inventory q finds a match older than 1000 newer non-matching links (#1374)', async () => {
    const token = uid('qold').replace(/[^a-z0-9]/gi, '');
    const { msA, cluster, search, seedReadable } = await prepareQSearch(token);
    const oldMatch = await seedReadable(`Old match ${token}`, '2020-01-01T00:00:00.000000Z');
    // 1100 newer links to readable findings whose titles do not match the search.
    const sourceVoc = await insertVocDirectly(
      migrateHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Q bulk VOC',
    );
    const bulkTitle = `Bulk ${uid('b').replace(/[^a-z0-9]/gi, '')}`;
    const bulk = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: bulkTitle,
    });
    const bulkCluster = await insertVocClusterRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msA,
      title: bulkTitle,
      status: 'confirmed',
      createdBy: adminActorId,
    });
    await migrateHandle.pool.query(
      `insert into core.entity_links (
         workspace_id, source_type, source_id, target_type, target_id,
         relation_type, visibility, status, managed_system_id, created_by, created_at
       )
       select $1, 'voc_cluster', $2, 'finding', gen_random_uuid(),
         'created_finding', 'internal_only', 'active', $3, $4,
         '2026-06-01T00:00:00Z'::timestamptz + (n || ' seconds')::interval
       from generate_series(1, 1100) as n`,
      [WORKSPACE_ID, bulkCluster.id, msA, adminActorId],
    );
    expect(bulk.id).toBeDefined();
    const result = await search(`q=${token}`);
    expect(result.items.map((item) => item.id)).toEqual([oldMatch]);
    expect(result.page.has_more).toBe(false);
    expect(result.page.status_counts).toEqual({
      active: 1,
      stale: 0,
      detached: 0,
      revoked: 0,
    });
    expect(cluster.id).toBeDefined();
  });

  it.each([1, 2])(
    'GET workspace inventory q pages are complete and never repeat for same-millisecond links, limit=%i (#1374 M2)',
    async (limit) => {
      const token = uid('qms').replace(/[^a-z0-9]/gi, '');
      const { search, seedReadable } = await prepareQSearch(token);
      // Same millisecond, different microseconds; the uuid order is the reverse of the time order.
      const a = await seedReadable(
        `A ${token}`,
        '2026-09-01T00:00:00.123900Z',
        'aaaaaaaa-0000-4000-8000-000000000001',
      );
      const b = await seedReadable(
        `B ${token}`,
        '2026-09-01T00:00:00.123800Z',
        'aaaaaaaa-0000-4000-8000-000000000003',
      );
      const c = await seedReadable(
        `C ${token}`,
        '2026-09-01T00:00:00.123700Z',
        'aaaaaaaa-0000-4000-8000-000000000002',
      );
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const body = await search(
          `q=${token}&limit=${limit}${cursor !== undefined ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        seen.push(...body.items.map((item) => item.id));
        cursor = body.page.cursor;
        if (!body.page.has_more) break;
      }
      expect(seen).toEqual([a, b, c]);
    },
  );

  it('GET workspace inventory q rejects endpoint mode and treats a blank q as no search (#1374)', async () => {
    const token = uid('qval').replace(/[^a-z0-9]/gi, '');
    const { cluster, cookie, search, seedReadable } = await prepareQSearch(token);
    const match = await seedReadable(`Match ${token}`, '2026-01-01T00:00:00.000000Z');
    const endpoint = await getEntityLinks(
      cookie,
      `?source_type=voc_cluster&source_id=${cluster.id}&q=${token}`,
    );
    expect(endpoint.statusCode).toBe(422);
    // Surrounding whitespace is trimmed.
    expect(
      (await search(`q=${encodeURIComponent(`  ${token}  `)}`)).items.map((i) => i.id),
    ).toEqual([match]);
    // An empty or whitespace-only q is the plain list, not a search for nothing.
    const plain = await search('');
    for (const blank of ['q=', 'q=%20%20']) {
      const body = await search(blank);
      expect(body.items.map((i) => i.id)).toEqual(plain.items.map((i) => i.id));
      expect(body.page.has_more).toBe(plain.page.has_more);
      expect(body.page.status_counts).toEqual(plain.page.status_counts);
    }
  });

  it('GET a VOC Task link projects only the reporter-safe Task summary', async () => {
    const ms = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-task-summary`,
      'Task Reporter Summary MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      ms,
      reporterId,
      'Task Reporter Summary Source VOC',
    );
    const internalComment = 'distinctive task-summary internal comment';
    await migrateHandle.pool.query(
      `insert into voc.voc_internal_comments (voc_id, actor_id, body_rich_content)
       values ($1, $2, $3::jsonb)`,
      [
        sourceVoc.id,
        adminActorId,
        JSON.stringify({
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: internalComment }],
            },
          ],
        }),
      ],
    );
    const rootCauseDetail = 'root-cause detail';
    const privateNotes = 'private notes';
    const privateCustomerDetail = 'private customer detail';
    const permissionDecisionInternals = 'permission decision internals';
    const finding = await insertFindingRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: ms,
      sourceId: sourceVoc.id,
      title: rootCauseDetail,
      summary: privateNotes,
      severity: 'critical',
      confidence: 'high',
      createdBy: adminActorId,
    });
    const taskRequest = await insertTaskRequestRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      sourceType: 'voc',
      sourceId: sourceVoc.id,
      primaryManagedSystemId: ms,
      evidenceSummary: privateCustomerDetail,
      requestedOutcome: rootCauseDetail,
      requesterActorId: reporterId,
      reviewerActorId: adminActorId,
      decisionReason: permissionDecisionInternals,
      decided: true,
    });
    const { id: assigneeId, externalId: assigneeExternalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('task-summary-assignee'),
    );
    const statuses = [
      ['backlog', '진행 예정'],
      ['todo', '진행 예정'],
      ['doing', '진행 중'],
      ['review', '진행 중'],
      ['done', '해결 준비 중'],
      ['released', '반영됨'],
      ['reopened', '다시 처리 중'],
    ] as const;
    const dueDate = '2099-12-31';
    const taskLinks = await Promise.all(
      statuses.map(async ([status], index) => {
        const title = `Public Task ${index + 1}`;
        const task = await insertTaskRow(migrateHandle, {
          workspaceId: WORKSPACE_ID,
          primaryManagedSystemId: ms,
          title,
          status,
          priority: 'urgent',
          assigneeActorId: assigneeId,
          dueDate,
          sourceTaskRequestId: index === 0 ? taskRequest.id : null,
          createdBy: adminActorId,
        });
        const linkId = await seedEntityLinkDirectly({
          sourceId: sourceVoc.id,
          targetType: 'task',
          targetId: task.id,
          relationType: 'evidence_of',
          managedSystemId: ms,
          visibility: 'summary_visible',
        });
        return { linkId, task, status, title };
      }),
    );
    await migrateHandle.pool.query(
      'update finding.findings set linked_task_id = $1 where id = $2',
      [taskLinks[0]?.task.id, finding.id],
    );

    const persistedForbidden = await migrateHandle.pool.query<{
      title: string;
      status: string;
      priority: string;
      due_date: string | null;
      assignee_actor_id: string | null;
      source_task_request_id: string | null;
      evidence_summary: string;
      requested_outcome: string;
      decision_reason: string | null;
      finding_title: string;
      finding_summary: string;
      severity: string;
      confidence: string | null;
      linked_task_id: string | null;
    }>(
      `select t.title, t.status, t.priority, t.due_date::text, t.assignee_actor_id,
              t.source_task_request_id, tr.evidence_summary, tr.requested_outcome,
              tr.decision_reason, f.title as finding_title, f.summary as finding_summary,
              f.severity, f.confidence, f.linked_task_id
         from task.tasks t
         join task_request.task_requests tr on tr.id = t.source_task_request_id
         join finding.findings f on f.linked_task_id = t.id
        where t.id = $1`,
      [taskLinks[0]?.task.id],
    );
    expect(persistedForbidden.rows[0]).toMatchObject({
      status: taskLinks[0]?.status,
      priority: 'urgent',
      due_date: dueDate,
      assignee_actor_id: assigneeId,
      source_task_request_id: taskRequest.id,
      evidence_summary: privateCustomerDetail,
      requested_outcome: rootCauseDetail,
      decision_reason: permissionDecisionInternals,
      finding_title: rootCauseDetail,
      finding_summary: privateNotes,
      severity: 'critical',
      confidence: 'high',
      linked_task_id: taskLinks[0]?.task.id,
    });
    const persistedTaskStatuses = await migrateHandle.pool.query<{
      title: string;
      status: string;
    }>('select title, status from task.tasks where id = any($1::uuid[]) order by title', [
      taskLinks.map((link) => link.task.id),
    ]);
    expect(persistedTaskStatuses.rows).toEqual(
      taskLinks
        .map((link) => ({ title: link.title, status: link.status }))
        .sort((left, right) => left.title.localeCompare(right.title)),
    );
    const persistedInternalComment = await migrateHandle.pool.query<{
      body_rich_content: unknown;
    }>(
      `select body_rich_content from voc.voc_internal_comments
        where voc_id = $1 and actor_id = $2`,
      [sourceVoc.id, adminActorId],
    );
    expect(JSON.stringify(persistedInternalComment.rows[0]?.body_rich_content)).toContain(
      internalComment,
    );
    expect(assigneeExternalId).toContain('task-summary-assignee');

    const { id: scopedDevId, externalId: scopedDevExternalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('task-summary-scoped'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, scopedDevId, 'voc.read', ms, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, scopedDevId, 'finding.read', ms, adminActorId);
    const scopedDevCookie = await loginAs(app, scopedDevExternalId);

    const { id: outOfScopeDevId, externalId: outOfScopeDevExternalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('task-summary-out-of-scope'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, outOfScopeDevId, 'voc.read', ms, adminActorId);
    const outOfScopeDevCookie = await loginAs(app, outOfScopeDevExternalId);

    const query = `?source_type=voc&source_id=${sourceVoc.id}`;
    const auditBefore = await migrateHandle.pool.query<{ id: string }>(
      'select id from core.audit_log where workspace_id = $1 order by id',
      [WORKSPACE_ID],
    );
    const reporter = await getEntityLinks(await loginAs(app, 'mock-user-1'), query);
    expect(reporter.statusCode).toBe(200);
    const reporterItems = reporter.json<{ items: Array<Record<string, unknown>> }>().items;
    expect(reporterItems).toHaveLength(statuses.length);

    for (const [status, reporterFacingStatus] of statuses) {
      const link = taskLinks.find((candidate) => candidate.status === status);
      const item = reporterItems.find((candidate) => candidate.id === link?.linkId);
      expect(item).toMatchObject({
        visibility_state: 'summary_visible',
        summary: {
          target_type: 'task',
          public_title: link?.title,
          reporter_facing_status: reporterFacingStatus,
        },
      });
      expect(item?.source_id).toBeUndefined();
      expect(item?.target_id).toBeUndefined();
      expect(item?.target_summary).toBeUndefined();
      expect(Object.keys((item?.summary ?? {}) as Record<string, unknown>).sort()).toEqual([
        'public_title',
        'reporter_facing_status',
        'target_type',
      ]);
    }

    const reporterPayload = reporter.body;
    for (const rawStatus of statuses.map(([status]) => status)) {
      expect(reporterPayload).not.toContain(rawStatus);
    }
    for (const forbidden of [
      'urgent',
      dueDate,
      assigneeId,
      assigneeExternalId,
      rootCauseDetail,
      privateNotes,
      privateCustomerDetail,
      permissionDecisionInternals,
      'critical',
      'high',
      internalComment,
    ]) {
      expect(reporterPayload).not.toContain(forbidden);
    }

    const auditAfter = await migrateHandle.pool.query<{ id: string }>(
      'select id from core.audit_log where workspace_id = $1 order by id',
      [WORKSPACE_ID],
    );
    expect(auditAfter.rows).toEqual(auditBefore.rows);

    const scopedDeveloper = await getEntityLinks(scopedDevCookie, query);
    expect(scopedDeveloper.statusCode).toBe(200);
    const scopedDeveloperItems = scopedDeveloper.json<{ items: Array<Record<string, unknown>> }>()
      .items;
    expect(scopedDeveloperItems).toHaveLength(taskLinks.length);
    for (const link of taskLinks) {
      expect(scopedDeveloperItems.find((item) => item.id === link.linkId)).toMatchObject({
        visibility_state: 'allowed',
        source_id: sourceVoc.id,
        target_id: link.task.id,
        target_type: 'task',
      });
    }

    const outOfScopeDeveloper = await getEntityLinks(outOfScopeDevCookie, query);
    expect(outOfScopeDeveloper.statusCode).toBe(200);
    const outOfScopeDeveloperItems = outOfScopeDeveloper.json<{
      items: Array<Record<string, unknown>>;
    }>().items;
    expect(outOfScopeDeveloperItems).toHaveLength(taskLinks.length);
    for (const link of taskLinks) {
      const item = outOfScopeDeveloperItems.find((candidate) => candidate.id === link.linkId);
      expect(item).toMatchObject({ visibility_state: 'hidden' });
      expect(item).not.toHaveProperty('summary');
      expect(item).not.toHaveProperty('source_id');
      expect(item).not.toHaveProperty('target_id');
    }

    // tasks_status_check makes an invalid stored status unrepresentable; unit coverage carries it.
  });

  it('DB tuple check allows only registered entity-link tuples', async () => {
    const { msA, endpoints, vocTarget } = await seedRegisteredTupleEndpoints();

    for (const tuple of registeredEntityLinkPairs) {
      if (isNoManagedSystemEntityLinkPair(tuple)) continue; // NULL managed_system_id; covered by no-managed-system-link.integration.test.ts
      const source = endpoints[tuple.source_type];
      const target = tuple.target_type === 'voc' ? vocTarget : endpoints[tuple.target_type];

      await expect(
        seedEntityLinkDirectly({
          sourceType: tuple.source_type,
          sourceId: source.id,
          targetType: tuple.target_type,
          targetId: target.id,
          relationType: tuple.relation_type,
          managedSystemId: msA,
          visibility: 'internal_only',
        }),
      ).resolves.toEqual(expect.any(String));
    }

    await expect(
      migrateHandle.pool.query(
        `insert into core.entity_links (
            workspace_id, source_type, source_id, target_type, target_id,
            relation_type, visibility, status, managed_system_id, created_by
          )
         values ($1, 'voc', $2, 'finding', $3, 'related_to', 'internal_only', 'active', $4, $5)`,
        [WORKSPACE_ID, endpoints.voc.id, endpoints.finding.id, msA, adminActorId],
      ),
    ).rejects.toThrow();

    await expect(
      migrateHandle.pool.query(
        `insert into core.entity_links (
            workspace_id, source_type, source_id, target_type, target_id,
            relation_type, visibility, status, managed_system_id, created_by
          )
         values ($1, 'finding', $2, 'voc', $3, 'created_finding', 'internal_only', 'active', $4, $5)`,
        [WORKSPACE_ID, endpoints.finding.id, vocTarget.id, msA, adminActorId],
      ),
    ).rejects.toThrow();
  });

  it('GET endpoint mode still requires exactly one endpoint and returns active links only', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const beforeDetach = await getEntityLinks(
      adminCookie,
      `?source_type=voc&source_id=${sourceVoc.id}`,
    );
    expect(beforeDetach.statusCode).toBe(200);
    expect(
      beforeDetach
        .json<{ items: Array<{ id: string }> }>()
        .items.some((item) => item.id === linkId),
    ).toBe(true);

    const detach = await patchEntityLink(adminCookie, linkId, { reason: 'Regression' });
    expect(detach.statusCode).toBe(200);

    const afterDetach = await getEntityLinks(
      adminCookie,
      `?source_type=voc&source_id=${sourceVoc.id}`,
    );
    expect(afterDetach.statusCode).toBe(200);
    expect(
      afterDetach.json<{ items: Array<{ id: string }> }>().items.some((item) => item.id === linkId),
    ).toBe(false);

    const invalid = await getEntityLinks(
      adminCookie,
      `?source_type=voc&source_id=${sourceVoc.id}&target_type=voc&target_id=${targetVoc.id}`,
    );
    expect(invalid.statusCode).toBe(422);
  });

  it('PATCH on an already-detached link returns 409', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const first = await patchEntityLink(adminCookie, linkId, { reason: 'Initial detach' });
    expect(first.statusCode).toBe(200);

    const second = await patchEntityLink(adminCookie, linkId, { reason: 'Again' });
    expect(second.statusCode).toBe(409);
    expect(second.json<{ code: string }>().code).toBe('conflict.stale_write');
  });

  it('GET returns the allowed Task summary for a freshly converted Task Request', async () => {
    const { msA, sourceVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({
      managedSystemId: msA,
      sourceVocId: sourceVoc.id,
      title: 'Converted Task request source',
    });
    const request = await insertTaskRequestRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      sourceType: 'finding',
      sourceId: finding.id,
      primaryManagedSystemId: msA,
      requesterActorId: adminActorId,
      status: 'approved',
      reviewerActorId: adminActorId,
      decisionReason: 'Approved in seed',
      decided: true,
    });
    convertedRequestIds.add(request.id);
    await seedEntityLinkDirectly({
      sourceType: 'finding',
      sourceId: finding.id,
      targetType: 'task_request',
      targetId: request.id,
      relationType: 'requested_task',
      managedSystemId: msA,
      visibility: 'internal_only',
    });

    const key = randomUUID();
    const conversion = await convertTaskRequest(request.id, key);
    expect(conversion.statusCode).toBe(201);
    const task = conversion.json<{ id: string; display_id: string; title: string }>();

    const response = await getEntityLinks(
      adminCookie,
      `?source_type=task_request&source_id=${request.id}`,
    );
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      items: Array<{
        source_id?: string;
        target_id?: string;
        target_summary?: { type: string; id: string; display_id: string; title: string };
        relation_type: string;
        status: string;
        visibility_state: string;
      }>;
    }>();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      source_id: request.id,
      target_id: task.id,
      relation_type: 'converted_to',
      status: 'active',
      visibility_state: 'allowed',
      target_summary: {
        type: 'task',
        id: task.id,
        display_id: task.display_id,
        title: task.title,
      },
    });

    const persisted = await migrateHandle.pool.query<{
      status: string;
      task_status: string;
      link_count: number;
    }>(
      `select tr.status,
              t.status as task_status,
              (select count(*)::int from core.entity_links el
                where el.source_type = 'task_request'
                  and el.source_id = tr.id
                  and el.target_type = 'task'
                  and el.target_id = t.id
                  and el.relation_type = 'converted_to'
                  and el.status = 'active') as link_count
         from task_request.task_requests tr
         join task.tasks t on t.source_task_request_id = tr.id
        where tr.id = $1`,
      [request.id],
    );
    expect(persisted.rows).toEqual([
      { status: 'converted', task_status: 'backlog', link_count: 1 },
    ]);
  });

  it('PATCH returns 404 when actor lacks scope on the target endpoint', async () => {
    // Same-MS endpoints (#388 rejects cross-MS): the developer can read the
    // VOC source but has no finding.read on the Finding target.
    const { msA, sourceVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({ managedSystemId: msA, sourceVocId: sourceVoc.id });
    const create = await postEntityLink(adminCookie, sourceVoc.id, finding.id, {
      target: { type: 'finding', id: finding.id },
      relation_type: 'evidence_of',
    });
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const { id: devId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('detach404'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await patchEntityLink(devCookie, linkId, { reason: 'No scope' });
    expect(res.statusCode).toBe(404);
  });

  it('PATCH returns 404 for an already-detached link when actor lacks target scope', async () => {
    const { msA, sourceVoc } = await seedVocPair();
    const finding = await seedFindingDirectly({ managedSystemId: msA, sourceVocId: sourceVoc.id });
    const create = await postEntityLink(adminCookie, sourceVoc.id, finding.id, {
      target: { type: 'finding', id: finding.id },
      relation_type: 'evidence_of',
    });
    const linkId = create.json<{ id: string }>().id;

    const detach = await patchEntityLink(adminCookie, linkId, { reason: 'Authorized detach' });
    expect(detach.statusCode).toBe(200);

    const { id: devId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('detached404'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await patchEntityLink(devCookie, linkId, { reason: 'No target scope' });
    expect(res.statusCode).toBe(404);
  });

  it('PATCH detach is not found for voc.triage-only actor and leaves the link active (FO ADR-0047)', async () => {
    const msA = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-patch-tri`,
      'Links PATCH Triage MS',
    );
    const sourceVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'PATCH Triage Source VOC',
    );
    const targetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'PATCH Triage Target VOC',
    );
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    const { id: devId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('patch-tri'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msA, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await patchEntityLink(devCookie, linkId, { reason: 'Triage-only detach' });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('not_found.record');

    // The 404 must prove authorization, not a missing id: the row is still
    // active afterwards.
    const linkRows = await migrateHandle.pool.query<{ status: string }>(
      `select status from core.entity_links where id = $1`,
      [linkId],
    );
    expect(linkRows.rowCount).toBe(1);
    expect(linkRows.rows[0]?.status).toBe('active');
  });

  it('PATCH rejects missing or empty detach reason', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const create = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(create.statusCode).toBe(201);
    const linkId = create.json<{ id: string }>().id;

    for (const payload of [{}, { reason: '' }, { reason: '   ' }]) {
      const res = await patchEntityLink(adminCookie, linkId, payload);
      expect(res.statusCode).toBe(422);
      expect(res.json<{ code: string }>().code).toBe('validation.failed');
    }
  });

  it('detach frees the active unique slot so the same VOC pair can be linked again', async () => {
    const { sourceVoc, targetVoc } = await seedVocPair();
    const first = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(first.statusCode).toBe(201);
    const firstId = first.json<{ id: string }>().id;

    const detach = await patchEntityLink(adminCookie, firstId, { reason: 'Relink needed' });
    expect(detach.statusCode).toBe(200);

    const second = await postEntityLink(adminCookie, sourceVoc.id, targetVoc.id);
    expect(second.statusCode).toBe(201);
    expect(second.json<{ id: string }>().id).not.toBe(firstId);

    const count = await migrateHandle.pool.query<{ active: number; detached: number }>(
      `select
          count(*) filter (where status = 'active')::int as active,
          count(*) filter (where status = 'detached')::int as detached
        from core.entity_links
        where source_id = $1 and target_id = $2`,
      [sourceVoc.id, targetVoc.id],
    );
    expect(count.rows[0]).toMatchObject({ active: 1, detached: 1 });
  });
});
