// Integration tests for VOC conversation command idempotent replay (#4858):
//   - unchanged replay equals a fresh GET /vocs/:id detail read and adds no entry
//   - replay after access withdrawal is refused (403) and returns no stored answer
//   - replay after voc.triage withdrawal (with voc.read kept) omits internal comment, mention, attachment metadata and skip_reason
//   - replay after linked-target read withdrawal omits the unreadable linked target
//   - replay after voc.read withdrawal projects summary while keeping own entry receipt
//   - replay after VOC archive or parent Managed System archive is refused (409); status change still replays
//   - legacy stored row containing `voc` has its stored `voc` ignored on replay
//   - thread whose response exceeds 128 KiB replays with the original entry id and one row
//   - another command keeps the 16 KiB default stored-response bound

import { randomUUID } from 'node:crypto';

import {
  vocCommentReceiptSchema,
  vocDetailEnvelopeSchema,
  vocPublicUpdateReceiptSchema,
  vocSummaryEnvelopeSchema,
} from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow, insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { insertFindingRow } from '../../../test-support/findings-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import {
  denyCapability,
  grantCapability,
  revokeCapabilityGrant,
} from '../../../test-support/permissions-fixtures.js';
import { paragraphDoc } from '../../../test-support/rich-content-fixtures.js';
import { waitForRecoveryCommandWaiters } from '../../../test-support/recovery-command-barrier.js';
import { cleanupReadTestTables, insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import { cleanupAuditLog } from './_audit-helpers.js';
import { insertLinkedAttachment } from './_seed-helpers.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const SLUG_PREFIX = 'it-conv-replay';
/** One entry alone passes the 16 KiB default of the stored answer. */
const LONG_TEXT = 'y'.repeat(20_000);

describe.skipIf(!runIntegration)('VOC conversation idempotency replay (#4858)', () => {
  let dbHandle: DbHandle;
  /** The app role may not write entity links directly. */
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminActorId: string;
  let reporterId: string;
  let reporterCookie: string;

  /** Every first answer and replay passes the shared schemas the client reads it with. */
  function expectClientReads(body: Record<string, unknown>) {
    const { voc, public_update, reporter_reply, internal_comment } = body;
    if (public_update) vocPublicUpdateReceiptSchema.strict().parse(public_update);
    else vocCommentReceiptSchema.strict().parse(reporter_reply ?? internal_comment);
    const isSummary = !('title' in (voc as object));
    (isSummary ? vocSummaryEnvelopeSchema : vocDetailEnvelopeSchema).strict().parse(voc);
  }

  async function postCommand(
    cookie: string,
    url: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ) {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
        'workspace-id': WORKSPACE_ID,
      },
      payload,
    });
    if (response.statusCode === 201) expectClientReads(response.json());
    return response;
  }

  function getVocDetail(cookie: string, vocId: string) {
    return app.inject({
      method: 'GET',
      url: `/vocs/${vocId}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'workspace-id': WORKSPACE_ID,
      },
    });
  }

  async function countRows(table: string, vocId: string): Promise<number> {
    const res = await dbHandle.pool.query<{ n: string }>(
      `select count(*)::text as n from ${table} where voc_id = $1`,
      [vocId],
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  async function seedConversationEntries(
    vocId: string,
    actorId: string,
    count: number,
    textLength: number,
  ) {
    const body = paragraphDoc('x'.repeat(textLength));
    const jsonBody = JSON.stringify(body);
    for (let i = 0; i < count; i += 1) {
      await dbHandle.pool.query(
        `insert into voc.voc_public_updates
           (voc_id, actor_id, body_rich_content, reporter_facing_status_before, reporter_facing_status_after, skip_public_update)
         values ($1, $2, $3::jsonb, 'received', 'received', false)`,
        [vocId, actorId, jsonBody],
      );
    }
  }

  async function linkFindingToVoc(vocId: string, msId: string, title: string) {
    const finding = await insertFindingRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msId,
      title,
      sourceType: 'voc',
      sourceId: vocId,
      createdBy: adminActorId,
    });
    await migrateHandle.pool.query(
      `insert into core.entity_links
         (workspace_id, source_type, source_id, target_type, target_id, relation_type, managed_system_id, created_by)
       values ($1, 'voc', $2, 'finding', $3, 'evidence_of', $4, $5)`,
      [WORKSPACE_ID, vocId, finding.id, msId, adminActorId],
    );
    return finding;
  }

  async function cleanupLinkedFindings() {
    const systems = `select id from core.managed_systems where workspace_id = $1 and slug like $2`;
    const args = [WORKSPACE_ID, `${SLUG_PREFIX}%`];
    await migrateHandle.pool.query(
      `delete from voc.voc_cluster_suggestions where primary_managed_system_id in (${systems})`,
      args,
    );
    await migrateHandle.pool.query(`delete from core.entity_links where managed_system_id in (${systems})`, args);
    await migrateHandle.pool.query(`delete from finding.findings where primary_managed_system_id in (${systems})`, args);
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();

    adminCookie = await loginAs(app, 'mock-admin-1');
    const adminRow = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-admin-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    const aid = adminRow.rows[0]?.id;
    if (!aid) throw new Error('mock-admin-1 not found');
    adminActorId = aid;
  });

  beforeEach(async () => {
    await dbHandle.pool.query(`delete from core.rate_limits`);
    await dbHandle.pool.query(`delete from core.idempotency_keys`);
    await cleanupAuditLog(SLUG_PREFIX, WORKSPACE_ID);
    await cleanupLinkedFindings();
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
    // The cleanup also removes these actors, so each test gets its own reporter.
    const reporterExternalId = `mock-dev-read-${uid(SLUG_PREFIX)}-rep`;
    const insertedReporter = await insertActorRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      externalId: reporterExternalId,
      roleLevel: 'user',
    });
    reporterId = insertedReporter.id;
    reporterCookie = await loginAs(app, reporterExternalId);
  });

  afterAll(async () => {
    await dbHandle.pool.query(`delete from core.idempotency_keys`);
    await cleanupAuditLog(SLUG_PREFIX, WORKSPACE_ID);
    await cleanupLinkedFindings();
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
    await app?.close();
    await migrateHandle?.close();
    await dbHandle?.close();
  });

  it.each([
    {
      name: 'public update',
      path: (id: string) => `/vocs/${id}/public-updates`,
      table: 'voc.voc_public_updates',
      payload: () => ({
        skip_public_update: false,
        body_rich_content: paragraphDoc('operator update'),
        next_reporter_facing_status: 'reviewing',
      }),
      entryKey: 'public_update',
    },
    {
      name: 'internal comment',
      path: (id: string) => `/vocs/${id}/internal-comments`,
      table: 'voc.voc_internal_comments',
      payload: () => ({
        body_rich_content: paragraphDoc('internal note'),
        mentions: [],
      }),
      entryKey: 'internal_comment',
    },
  ] as const)(
    '$name: unchanged replay matches fresh detail; respects linked-target, voc.read, voc.triage, parent archive, VOC archive and legacy rows',
    async ({ path, table, payload, entryKey }) => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-triage`,
        'Replay Triage MS',
      );
      const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Replay VOC');
      const linkedFinding = await linkFindingToVoc(voc.id, msId, 'Secret Linked Finding');

      const dev = await insertDevActor(dbHandle, WORKSPACE_ID, `${uid(SLUG_PREFIX)}-dev`);
      const devCookie = await loginAs(app, dev.externalId);
      const triageGrantId = await grantCapability(
        dbHandle,
        WORKSPACE_ID,
        dev.id,
        'voc.triage',
        msId,
        adminActorId,
      );
      await grantCapability(dbHandle, WORKSPACE_ID, dev.id, 'voc.read', msId, adminActorId);
      const findingReadGrantId = await grantCapability(
        dbHandle,
        WORKSPACE_ID,
        dev.id,
        'findings.read',
        msId,
        adminActorId,
      );

      const key = randomUUID();
      const body = payload();

      const r1 = await postCommand(devCookie, path(voc.id), body, key);
      expect(r1.statusCode).toBe(201);
      const firstBody = r1.json<Record<string, { id: string }>>();
      expect(await countRows(table, voc.id)).toBe(1);

      // Unchanged replay matches a fresh GET /vocs/:id detail read except for review_postponed_at,
      // which is carried only on GET /vocs/:id and omitted from write answers.
      const r2 = await postCommand(devCookie, path(voc.id), body, key);
      const freshDetail = await getVocDetail(devCookie, voc.id);
      expect(r2.statusCode).toBe(201);
      expect(freshDetail.statusCode).toBe(200);
      const r2Json = r2.json<Record<string, unknown>>();
      expect((r2Json[entryKey] as { id: string } | undefined)?.id).toBe(firstBody[entryKey]?.id);
      const freshDetailJson = freshDetail.json<Record<string, unknown>>();
      const { review_postponed_at: _freshPostponedAt, ...freshDetailWithoutPostponed } =
        freshDetailJson;
      expect('review_postponed_at' in freshDetailJson).toBe(true);
      expect('review_postponed_at' in (r2Json.voc as Record<string, unknown>)).toBe(false);
      expect(r2Json.voc).toEqual(freshDetailWithoutPostponed);
      expect(await countRows(table, voc.id)).toBe(1);

      // Status changed after first run: mere state change does not refuse replay.
      await dbHandle.pool.query(
        `update voc.vocs set reporter_facing_status = 'resolved' where id = $1`,
        [voc.id],
      );
      const rStatusChanged = await postCommand(devCookie, path(voc.id), body, key);
      expect(rStatusChanged.statusCode).toBe(201);
      expect(rStatusChanged.json<Record<string, { id: string }>>()[entryKey]?.id).toBe(
        firstBody[entryKey]?.id,
      );

      // Linked target no longer readable -> omitted from replayed voc.
      await revokeCapabilityGrant(dbHandle, findingReadGrantId, adminActorId);
      const rNoFinding = await postCommand(devCookie, path(voc.id), body, key);
      expect(rNoFinding.statusCode).toBe(201);
      const noFindingVoc = JSON.stringify(rNoFinding.json<{ voc: unknown }>().voc);
      expect(noFindingVoc).not.toContain(linkedFinding.id);
      expect(noFindingVoc).not.toContain('Secret Linked Finding');

      // Legacy row containing `voc` -> stored `voc` is ignored on replay.
      await dbHandle.pool.query(
        `update core.idempotency_keys
         set response_body = jsonb_set(response_body, '{voc}', '{"title":"STALE_LEGACY_VOC"}'::jsonb, true)
         where actor_id = $1 and key = $2`,
        [dev.id, key],
      );
      const rLegacy = await postCommand(devCookie, path(voc.id), body, key);
      expect(rLegacy.statusCode).toBe(201);
      expect(rLegacy.body).not.toContain('STALE_LEGACY_VOC');

      // Revoking voc.read while keeping voc.triage projects voc as summary while keeping own entry.
      await denyCapability(dbHandle, WORKSPACE_ID, dev.id, 'voc.read', msId, adminActorId);
      const rSummary = await postCommand(devCookie, path(voc.id), body, key);
      expect(rSummary.statusCode).toBe(201);
      const summaryJson = rSummary.json<Record<string, unknown>>();
      expect((summaryJson[entryKey] as { id: string } | undefined)?.id).toBe(
        firstBody[entryKey]?.id,
      );
      const summaryVoc = summaryJson.voc as Record<string, unknown>;
      expect('title' in summaryVoc).toBe(false);
      expect('conversation_timeline' in summaryVoc).toBe(false);

      // Archived parent Managed System -> 409 conflict.parent_archived.
      await dbHandle.pool.query(
        `update core.managed_systems set archived_at = now() where id = $1`,
        [msId],
      );
      const rParentArchived = await postCommand(devCookie, path(voc.id), body, key);
      expect(rParentArchived.statusCode).toBe(409);
      expect(rParentArchived.json<{ code: string }>().code).toBe('conflict.parent_archived');
      expect(rParentArchived.json<Record<string, unknown>>().voc).toBeUndefined();
      await dbHandle.pool.query(
        `update core.managed_systems set archived_at = null where id = $1`,
        [msId],
      );

      // Archived VOC -> 409 conflict.record_archived.
      await dbHandle.pool.query(`update voc.vocs set archived_at = now() where id = $1`, [voc.id]);
      const rVocArchived = await postCommand(devCookie, path(voc.id), body, key);
      expect(rVocArchived.statusCode).toBe(409);
      expect(rVocArchived.json<{ code: string }>().code).toBe('conflict.record_archived');
      expect(rVocArchived.json<Record<string, unknown>>().voc).toBeUndefined();
      await dbHandle.pool.query(`update voc.vocs set archived_at = null where id = $1`, [voc.id]);

      // Revoking voc.triage refuses replay and returns no stored answer.
      await revokeCapabilityGrant(dbHandle, triageGrantId, adminActorId);
      const rRevoked = await postCommand(devCookie, path(voc.id), body, key);
      expect(rRevoked.statusCode).toBe(403);
      const revokedBody = rRevoked.json<Record<string, unknown>>();
      expect(revokedBody[entryKey]).toBeUndefined();
      expect(revokedBody.voc).toBeUndefined();
      expect(await countRows(table, voc.id)).toBe(1);
    },
  );

  it('reporter reply: unchanged replay matches fresh detail; triage withdrawal omits internal data; parent/VOC archive return 409', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-rep`,
      'Replay Reporter MS',
    );
    const devReporter = await insertDevActor(dbHandle, WORKSPACE_ID, `${uid(SLUG_PREFIX)}-dev-rep`);
    const devReporterCookie = await loginAs(app, devReporter.externalId);
    const voc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      devReporter.id,
      'Reporter VOC',
    );
    const linkedFinding = await linkFindingToVoc(voc.id, msId, 'Reporter Linked Finding');

    // Reporter initially holds voc.read, voc.triage, and findings.read.
    await grantCapability(dbHandle, WORKSPACE_ID, devReporter.id, 'voc.read', msId, adminActorId);
    const triageGrantId = await grantCapability(
      dbHandle,
      WORKSPACE_ID,
      devReporter.id,
      'voc.triage',
      msId,
      adminActorId,
    );
    const findingReadGrantId = await grantCapability(
      dbHandle,
      WORKSPACE_ID,
      devReporter.id,
      'findings.read',
      msId,
      adminActorId,
    );

    // Seed an internal comment with mention + attachment, and a skipped public update with skip_reason.
    const icRes = await dbHandle.pool.query<{ id: string }>(
      `insert into voc.voc_internal_comments (voc_id, actor_id, body_rich_content)
       values ($1, $2, $3::jsonb)
       returning id`,
      [
        voc.id,
        adminActorId,
        JSON.stringify({
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'internal-secret-body ' },
                { type: 'mention', attrs: { actor_id: adminActorId } },
              ],
            },
          ],
        }),
      ],
    );
    const internalCommentId = icRes.rows[0]?.id;
    if (!internalCommentId) throw new Error('expected internal comment id');
    await insertLinkedAttachment(
      dbHandle,
      WORKSPACE_ID,
      { kind: 'internal_comment', commentId: internalCommentId },
      adminActorId,
      { name: 'internal-only-shot.png' },
    );
    await dbHandle.pool.query(
      `insert into voc.voc_public_updates
         (voc_id, actor_id, body_rich_content, reporter_facing_status_before, reporter_facing_status_after, skip_public_update, skip_reason)
       values ($1, $2, null, 'received', 'reviewing', true, 'internal-only-skip-reason')`,
      [voc.id, adminActorId],
    );

    const key = randomUUID();
    const body = { body_rich_content: paragraphDoc('reporter message') };

    const r1 = await postCommand(devReporterCookie, `/vocs/${voc.id}/reporter-replies`, body, key);
    expect(r1.statusCode).toBe(201);
    const firstId = r1.json<{ reporter_reply: { id: string } }>().reporter_reply.id;
    expect(await countRows('voc.voc_reporter_replies', voc.id)).toBe(1);

    // Unchanged replay matches a fresh GET /vocs/:id detail read except for review_postponed_at,
    // which is carried only on GET /vocs/:id and omitted from write answers.
    const r2 = await postCommand(devReporterCookie, `/vocs/${voc.id}/reporter-replies`, body, key);
    const freshDetail = await getVocDetail(devReporterCookie, voc.id);
    expect(r2.statusCode).toBe(201);
    expect(freshDetail.statusCode).toBe(200);
    expect(r2.json<{ reporter_reply: { id: string } }>().reporter_reply.id).toBe(firstId);
    const freshDetailJson = freshDetail.json<Record<string, unknown>>();
    const { review_postponed_at: _freshPostponedAt, ...freshDetailWithoutPostponed } =
      freshDetailJson;
    const replayedVoc = r2.json<{ voc: Record<string, unknown> }>().voc;
    expect('review_postponed_at' in freshDetailJson).toBe(true);
    expect('review_postponed_at' in replayedVoc).toBe(false);
    expect(replayedVoc).toEqual(freshDetailWithoutPostponed);
    expect(await countRows('voc.voc_reporter_replies', voc.id)).toBe(1);

    // Withdraw voc.triage while voc.read stays, and revoke findings.read.
    await revokeCapabilityGrant(dbHandle, triageGrantId, adminActorId);
    await revokeCapabilityGrant(dbHandle, findingReadGrantId, adminActorId);
    const rNoTriage = await postCommand(
      devReporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rNoTriage.statusCode).toBe(201);
    expect(rNoTriage.json<{ reporter_reply: { id: string } }>().reporter_reply.id).toBe(firstId);
    const noTriageVocText = JSON.stringify(rNoTriage.json<{ voc: unknown }>().voc);
    expect(noTriageVocText).not.toContain('internal-secret-body');
    expect(noTriageVocText).not.toContain('internal-only-shot.png');
    expect(noTriageVocText).not.toContain('internal-only-skip-reason');
    expect(noTriageVocText).not.toContain(linkedFinding.id);
    expect(noTriageVocText).not.toContain('Reporter Linked Finding');

    // Withdraw reporter identity -> refused (403), no stored answer.
    await dbHandle.pool.query(`update voc.vocs set reporter_id = $1 where id = $2`, [
      adminActorId,
      voc.id,
    ]);
    const rNotReporter = await postCommand(
      devReporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rNotReporter.statusCode).toBe(403);
    expect(rNotReporter.json<Record<string, unknown>>().reporter_reply).toBeUndefined();
    expect(rNotReporter.json<Record<string, unknown>>().voc).toBeUndefined();

    // Restore reporter identity, archive parent Managed System -> refused with 409.
    await dbHandle.pool.query(`update voc.vocs set reporter_id = $1 where id = $2`, [
      devReporter.id,
      voc.id,
    ]);
    await dbHandle.pool.query(
      `update core.managed_systems set archived_at = now() where id = $1`,
      [msId],
    );
    const rParentArchived = await postCommand(
      devReporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rParentArchived.statusCode).toBe(409);
    expect(rParentArchived.json<{ code: string }>().code).toBe('conflict.parent_archived');
    expect(rParentArchived.json<Record<string, unknown>>().voc).toBeUndefined();
    await dbHandle.pool.query(
      `update core.managed_systems set archived_at = null where id = $1`,
      [msId],
    );

    // Archive VOC -> refused with 409 conflict.record_archived.
    await dbHandle.pool.query(`update voc.vocs set archived_at = now() where id = $1`, [voc.id]);
    const rArchived = await postCommand(
      devReporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rArchived.statusCode).toBe(409);
    expect(rArchived.json<{ code: string }>().code).toBe('conflict.record_archived');
    expect(rArchived.json<Record<string, unknown>>().voc).toBeUndefined();
  });

  it.each([
    {
      name: 'public update',
      path: (id: string) => `/vocs/${id}/public-updates`,
      table: 'voc.voc_public_updates',
      useReporter: false,
      payload: () => ({
        skip_public_update: false,
        body_rich_content: paragraphDoc(`update on large thread ${LONG_TEXT}`),
        next_reporter_facing_status: 'received',
      }),
      entryKey: 'public_update',
      expectedInitialRows: 49,
    },
    {
      name: 'reporter reply',
      path: (id: string) => `/vocs/${id}/reporter-replies`,
      table: 'voc.voc_reporter_replies',
      useReporter: true,
      payload: () => ({
        body_rich_content: paragraphDoc(`reply on large thread ${LONG_TEXT}`),
      }),
      entryKey: 'reporter_reply',
      expectedInitialRows: 0,
    },
    {
      name: 'internal comment',
      path: (id: string) => `/vocs/${id}/internal-comments`,
      table: 'voc.voc_internal_comments',
      useReporter: false,
      payload: () => ({
        body_rich_content: paragraphDoc(`comment on large thread ${LONG_TEXT}`),
        mentions: [],
      }),
      entryKey: 'internal_comment',
      expectedInitialRows: 0,
    },
  ] as const)(
    '$name: thread whose response exceeds 128 KiB replays with the original entry id and one row',
    async ({ path, table, useReporter, payload, entryKey, expectedInitialRows }) => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-128k`,
        '128KiB Thread MS',
      );
      const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '128KiB VOC');
      await seedConversationEntries(voc.id, adminActorId, 49, 3000);

      const key = randomUUID();
      const body = payload();
      const cookie = useReporter ? reporterCookie : adminCookie;

      const r1 = await postCommand(cookie, path(voc.id), body, key);
      expect(r1.statusCode).toBe(201);
      expect(Buffer.byteLength(r1.body, 'utf8')).toBeGreaterThan(128 * 1024);
      expect(await countRows(table, voc.id)).toBe(expectedInitialRows + 1);

      const r2 = await postCommand(cookie, path(voc.id), body, key);
      expect(r2.statusCode).toBe(201);
      expect(r2.json<Record<string, { id: string }>>()[entryKey]?.id).toBe(
        r1.json<Record<string, { id: string }>>()[entryKey]?.id,
      );
      expect(await countRows(table, voc.id)).toBe(expectedInitialRows + 1);
    },
  );

  it('another command (no-follow-up) keeps the 16 KiB stored-response bound', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-16k`,
      '16KiB Bound MS',
    );
    const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '16KiB VOC', { severity: 'high' });
    await seedConversationEntries(voc.id, adminActorId, 50, 420);

    const key = randomUUID();
    const payload = { reason: 'no follow-up needed' };

    const r1 = await postCommand(adminCookie, `/vocs/${voc.id}/no-follow-up`, payload, key);
    expect(r1.statusCode).toBe(200);
    expect(Buffer.byteLength(r1.body, 'utf8')).toBeGreaterThan(16 * 1024);

    // Over 16 KiB on a default-bound command stores the skip marker, so replay hits 409.
    const r2 = await postCommand(adminCookie, `/vocs/${voc.id}/no-follow-up`, payload, key);
    expect(r2.statusCode).toBe(409);
    expect(r2.json<{ code: string }>().code).toBe('conflict.idempotency_key_reuse');
  });

  it('concurrent reporter reply replay and cluster suggestion command on the same VOC finish without deadlock', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-lock`,
      'Lock Order MS',
    );
    const vocA = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Lock VOC A');
    const vocB = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Lock VOC B');
    const [orderedA, orderedB] = [vocA.id, vocB.id].sort();
    if (!orderedA || !orderedB) throw new Error('expected two VOC ids');

    const suggestionRes = await migrateHandle.pool.query<{ id: string }>(
      `insert into voc.voc_cluster_suggestions (
         workspace_id, primary_managed_system_id, voc_a_id, voc_b_id,
         provider, model, dimensions, embedding_version,
         source_hash_a, source_hash_b, embedding_watermark_a, embedding_watermark_b,
         score, cut, run_correlation_id
       )
       values ($1, $2, $3::uuid, $4::uuid, 'test', 'suggestions', 3, 1, 'hash-a', 'hash-b', now(), now(), 0.95, 0.85, $5)
       returning id`,
      [WORKSPACE_ID, msId, orderedA, orderedB, randomUUID()],
    );
    const suggestionId = suggestionRes.rows[0]?.id;
    if (!suggestionId) throw new Error('expected cluster suggestion id');

    const replyKey = randomUUID();
    const replyPayload = { body_rich_content: paragraphDoc('concurrent reply') };
    const firstReply = await postCommand(
      reporterCookie,
      `/vocs/${vocA.id}/reporter-replies`,
      replyPayload,
      replyKey,
    );
    expect(firstReply.statusCode).toBe(201);
    const firstReplyId = firstReply.json<{ reporter_reply: { id: string } }>().reporter_reply.id;

    const blocker = await dbHandle.pool.connect();
    let requests: Promise<{ statusCode: number; body: string }>[] = [];
    try {
      await blocker.query('begin');
      await blocker.query(
        "select pg_advisory_xact_lock(hashtextextended('recovery-command:'||$1,0))",
        [WORKSPACE_ID],
      );

      const replyReplay = postCommand(
        reporterCookie,
        `/vocs/${vocA.id}/reporter-replies`,
        replyPayload,
        replyKey,
      );
      await waitForRecoveryCommandWaiters(migrateHandle, WORKSPACE_ID, 1, replyReplay);

      const suggestionDiscard = postCommand(
        adminCookie,
        `/voc-cluster-suggestions/${suggestionId}/discard`,
        { expected_revision: 1 },
        randomUUID(),
      );
      requests = [replyReplay, suggestionDiscard];
      await waitForRecoveryCommandWaiters(migrateHandle, WORKSPACE_ID, 2, suggestionDiscard);

      await blocker.query('commit');
      const [replayRes, discardRes] = await Promise.all([replyReplay, suggestionDiscard]);
      expect(replayRes.body + discardRes.body).not.toContain('40P01');
      expect(replayRes.statusCode, replayRes.body).toBe(201);
      expect(replayRes.json<{ reporter_reply: { id: string } }>().reporter_reply.id).toBe(
        firstReplyId,
      );
      expect(discardRes.statusCode, discardRes.body).toBe(200);
      expect(await countRows('voc.voc_reporter_replies', vocA.id)).toBe(1);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled(requests);
    }
  });
});
