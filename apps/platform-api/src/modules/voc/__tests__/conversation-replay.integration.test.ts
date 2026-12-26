// Integration tests for VOC conversation command idempotent replay (#4858):
//   - replay after access was withdrawn is refused and returns no stored answer
//   - replay after voc.read was withdrawn downgrades stored detail to summary
//   - replay after VOC archive is refused (not_found.record); status change still replays
//   - replay with a 50-entry conversation (> 16 KiB, <= 128 KiB) returns stored 201 and adds no entry
//   - unchanged replay returns stored 201 and adds no entry
//   - another command keeps the 16 KiB default stored-response bound

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow, insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import {
  denyCapability,
  grantCapability,
  revokeCapabilityGrant,
} from '../../../test-support/permissions-fixtures.js';
import { paragraphDoc } from '../../../test-support/rich-content-fixtures.js';
import { cleanupReadTestTables, insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import { cleanupAuditLog } from './_audit-helpers.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

const SLUG_PREFIX = 'it-conv-replay';

describe.skipIf(!runIntegration)('VOC conversation idempotency replay (#4858)', () => {
  let dbHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminActorId: string;
  let reporterId: string;
  let reporterCookie: string;

  function postCommand(
    cookie: string,
    url: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ) {
    return app.inject({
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
  }

  async function countRows(table: string, vocId: string): Promise<number> {
    const res = await dbHandle.pool.query<{ n: string }>(
      `select count(*)::text as n from ${table} where voc_id = $1`,
      [vocId],
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  async function seedFiftyConversationEntries(vocId: string, actorId: string) {
    const body = paragraphDoc('x'.repeat(420));
    const jsonBody = JSON.stringify(body);
    for (let i = 0; i < 50; i += 1) {
      await dbHandle.pool.query(
        `insert into voc.voc_public_updates
           (voc_id, actor_id, body_rich_content, reporter_facing_status_before, reporter_facing_status_after, skip_public_update)
         values ($1, $2, $3::jsonb, 'received', 'received', false)`,
        [vocId, actorId, jsonBody],
      );
    }
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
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
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
    await app?.close();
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
    '$name: replay refused after voc.triage revoked; summary only after voc.read denied; unchanged and status-changed replay succeed',
    async ({ path, table, payload, entryKey }) => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-triage`,
        'Replay Triage MS',
      );
      const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Replay VOC');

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

      const key = randomUUID();
      const body = payload();

      const r1 = await postCommand(devCookie, path(voc.id), body, key);
      expect(r1.statusCode).toBe(201);
      const firstBody = r1.json<Record<string, { id: string }>>();
      expect(await countRows(table, voc.id)).toBe(1);

      // Unchanged replay returns stored 201 and adds no row.
      const r2 = await postCommand(devCookie, path(voc.id), body, key);
      expect(r2.statusCode).toBe(201);
      expect(r2.json<Record<string, { id: string }>>()[entryKey]?.id).toBe(firstBody[entryKey]?.id);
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

      // Revoking voc.read while keeping voc.triage downgrades the replayed voc envelope to summary.
      await denyCapability(dbHandle, WORKSPACE_ID, dev.id, 'voc.read', msId, adminActorId);
      const rSummary = await postCommand(devCookie, path(voc.id), body, key);
      expect(rSummary.statusCode).toBe(201);
      const summaryVoc = rSummary.json<{ voc: Record<string, unknown> }>().voc;
      expect('title' in summaryVoc).toBe(false);
      expect('conversation_timeline' in summaryVoc).toBe(false);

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

  it('reporter reply: replay refused after reporter ownership withdrawn or VOC archived; unchanged replay succeeds', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-rep`,
      'Replay Reporter MS',
    );
    const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Reporter VOC');

    const key = randomUUID();
    const body = { body_rich_content: paragraphDoc('reporter message') };

    const r1 = await postCommand(reporterCookie, `/vocs/${voc.id}/reporter-replies`, body, key);
    expect(r1.statusCode).toBe(201);
    const firstId = r1.json<{ reporter_reply: { id: string } }>().reporter_reply.id;
    expect(await countRows('voc.voc_reporter_replies', voc.id)).toBe(1);

    const r2 = await postCommand(reporterCookie, `/vocs/${voc.id}/reporter-replies`, body, key);
    expect(r2.statusCode).toBe(201);
    expect(r2.json<{ reporter_reply: { id: string } }>().reporter_reply.id).toBe(firstId);
    expect(await countRows('voc.voc_reporter_replies', voc.id)).toBe(1);

    // Withdraw reporter identity -> refused, no stored answer.
    await dbHandle.pool.query(`update voc.vocs set reporter_id = $1 where id = $2`, [
      adminActorId,
      voc.id,
    ]);
    const rNotReporter = await postCommand(
      reporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rNotReporter.statusCode).toBe(403);
    expect(rNotReporter.json<Record<string, unknown>>().reporter_reply).toBeUndefined();
    expect(rNotReporter.json<Record<string, unknown>>().voc).toBeUndefined();

    // Restore reporter identity, then archive VOC -> refused with 404.
    await dbHandle.pool.query(
      `update voc.vocs set reporter_id = $1, archived_at = now() where id = $2`,
      [reporterId, voc.id],
    );
    const rArchived = await postCommand(
      reporterCookie,
      `/vocs/${voc.id}/reporter-replies`,
      body,
      key,
    );
    expect(rArchived.statusCode).toBe(404);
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
        body_rich_content: paragraphDoc('update on 50-entry thread'),
        next_reporter_facing_status: 'received',
      }),
      entryKey: 'public_update',
      expectedInitialRows: 50,
    },
    {
      name: 'reporter reply',
      path: (id: string) => `/vocs/${id}/reporter-replies`,
      table: 'voc.voc_reporter_replies',
      useReporter: true,
      payload: () => ({
        body_rich_content: paragraphDoc('reply on 50-entry thread'),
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
        body_rich_content: paragraphDoc('comment on 50-entry thread'),
        mentions: [],
      }),
      entryKey: 'internal_comment',
      expectedInitialRows: 0,
    },
  ] as const)(
    '$name: 50-entry conversation (> 16 KiB) replays the stored answer and adds no entry',
    async ({ path, table, useReporter, payload, entryKey, expectedInitialRows }) => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-50`,
        '50-Entry MS',
      );
      const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '50-Entry VOC');
      await seedFiftyConversationEntries(voc.id, adminActorId);

      const key = randomUUID();
      const body = payload();
      const cookie = useReporter ? reporterCookie : adminCookie;

      const r1 = await postCommand(cookie, path(voc.id), body, key);
      expect(r1.statusCode).toBe(201);
      expect(Buffer.byteLength(r1.body, 'utf8')).toBeGreaterThan(16 * 1024);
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
    await seedFiftyConversationEntries(voc.id, adminActorId);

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
});
