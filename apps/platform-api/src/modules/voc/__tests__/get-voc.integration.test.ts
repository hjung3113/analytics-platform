// GET /vocs/:id integration tests — Slice 3 #15 C4 acceptance coverage.
//
// Every AC bullet from issue #15 §get-voc maps to at least one test here.
// Uses live Postgres via buildServer + app.inject; no DB mocks.
//
// Gate: DATABASE_URL + WORKSPACE_ID. Without these the suite is skipped
// with an informative message.

import { vocDetailEnvelopeSchema, vocSummaryEnvelopeSchema } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { randomUUID, uid } from '../../../test-support/ids.js';
import {
  denyCapability,
  expireCapabilityGrant,
  grantCapability,
  revokeCapabilityGrant,
} from '../../../test-support/permissions-fixtures.js';
import {
  cleanupReadTestTables,
  insertPublicUpdate,
  insertVocDirectly,
} from '../../../test-support/voc-fixtures.js';
import {
  insertInternalComment,
  insertPermissionDecisionsSeed,
  insertReporterReply,
} from './_seed-helpers.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

const SLUG_PREFIX = 'it-getvoc';

describe.skipIf(!runIntegration)('GET /vocs/:id (#15 C4)', () => {
  let dbHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminActorId: string;
  let reporterCookie: string;
  let reporterId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();
    adminCookie = await loginAs(app, 'mock-admin-1');
    const r = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-admin-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    const id = r.rows[0]?.id;
    if (!id) throw new Error('mock-admin-1 not found');
    adminActorId = id;

    reporterCookie = await loginAs(app, 'mock-user-1');
    const rr = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-user-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    const rid = rr.rows[0]?.id;
    if (!rid) throw new Error('mock-user-1 not found');
    reporterId = rid;
  });

  beforeEach(async () => {
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
  });

  afterAll(async () => {
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
    await app?.close();
    await dbHandle?.close();
  });

  // Helper: insert a VOC directly (bypasses rate limit on POST /vocs)
  async function insertVoc(
    msId: string,
    title: string,
  ): Promise<{ id: string; updated_at: string }> {
    return insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, title);
  }

  // ── AC1: Full envelope shape ──────────────────────────────────────────────

  it('AC1: GET /vocs/:id returns full envelope with all top-level fields', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-full`,
      'Full Envelope MS',
    );
    const voc = await insertVoc(msId, 'Full Envelope VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    vocDetailEnvelopeSchema.parse(body);
    expect(body.id).toBe(voc.id);
    expect(body.display_id).toBeDefined();
    expect(body.title).toBe('Full Envelope VOC');
    expect(body.primary_managed_system_id).toBe(msId);
    expect(body.analytics_area_id).toBeNull();
    expect(body.reporter_id).toBeDefined();
    expect(body.owner_user_id).toBeNull();
    expect(body.owner_team_id).toBeNull();
    expect(body.severity).toBeNull();
    expect(body.reporter_facing_status).toBeDefined();
    expect(body.triage_state).toBeDefined();
    expect(body.source_context).toBeDefined();
    expect(body.created_at).toBeDefined();
    expect(body.updated_at).toBeDefined();
    expect(body.similar_count).toBe(0);
    expect(body.similar).toEqual({ items: [] });
    expect(body.description_rich_content).toBeDefined();
    expect(body.next_actions).toEqual([]);
    expect(body.next_reporter_states).toBeDefined();
    expect(body.linked_execution).toEqual({ findingRef: null, taskRef: null });
    expect(Array.isArray(body.conversation_timeline)).toBe(true);
    expect(body.conversation_page).toBeDefined();
    expect(body.permission_decisions).toBeDefined();
  });

  it('returns authorized same-MS peers only, capped and ordered in similar.items', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-similar`,
      'Similar MS',
    );
    const otherMsId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-other`,
      'Other MS',
    );
    const source = await insertVoc(msId, 'Similarity source');
    const peer1 = await insertVoc(msId, 'Peer one');
    const peer2 = await insertVoc(msId, 'Peer two');
    const peer3 = await insertVoc(msId, 'Peer three');
    const peer4 = await insertVoc(msId, 'Peer four');
    await insertVoc(otherMsId, 'Other MS peer');
    const archived = await insertVoc(msId, 'Archived peer');
    await dbHandle.pool.query(`update voc.vocs set archived_at = now() where id = $1`, [
      archived.id,
    ]);
    await dbHandle.pool.query(`update voc.vocs set created_at = $2::timestamptz where id = $1`, [
      peer1.id,
      '2026-01-01T00:00:01Z',
    ]);
    await dbHandle.pool.query(`update voc.vocs set created_at = $2::timestamptz where id = $1`, [
      peer2.id,
      '2026-01-01T00:00:02Z',
    ]);
    await dbHandle.pool.query(`update voc.vocs set created_at = $2::timestamptz where id = $1`, [
      peer3.id,
      '2026-01-01T00:00:03Z',
    ]);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${source.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      similar_count: number;
      similar: { items: Array<{ id: string; title: string }> };
    }>();
    expect(body.similar_count).toBe(4);
    expect(body.similar.items).toHaveLength(3);
    expect(body.similar.items.map((item) => item.id)).toEqual([peer4.id, peer3.id, peer2.id]);
  });

  it('omits peer fields from an unscoped reporter-owned source VOC', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-scope-a`,
      'Scope A',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-scope-b`,
      'Scope B',
    );
    const { id: actorId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('similar-scope'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, actorId, 'voc.read', msAId, adminActorId);
    const cookie = await loginAs(app, externalId);
    const source = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msBId,
      actorId,
      'Owned source outside read scope',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'Hidden peer');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${source.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(Object.keys(body)).not.toContain('similar_count');
    expect(Object.keys(body)).not.toContain('similar');
  });

  // ── AC2: next_reporter_states derived from transitions ───────────────────

  it('AC2: next_reporter_states derived from reporter_facing_status_transitions; received → allowed present', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-nrs`,
      'NRS MS',
    );
    const voc = await insertVoc(msId, 'NRS VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      reporter_facing_status: string;
      next_reporter_states: { allowed: string[]; forbidden: Record<string, string> };
    }>();
    expect(body.reporter_facing_status).toBe('received');
    expect(Array.isArray(body.next_reporter_states.allowed)).toBe(true);
    expect(typeof body.next_reporter_states.forbidden).toBe('object');
  });

  // ── AC3: reporter_status_gate omitted in Slice 3 ─────────────────────────

  it('AC3: reporter_status_gate field not present in envelope (Slice 3)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-rsg`,
      'RSG MS',
    );
    const voc = await insertVoc(msId, 'RSG VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body.reporter_status_gate).toBeUndefined();
  });

  // ── AC4: conversation_timeline hybrid 30 ─────────────────────────────────

  it('AC4: 30 internal_comments → 30 inline + has_more=false (canTriage actor)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-conv30`,
      'Conv30 MS',
    );
    const voc = await insertVoc(msId, 'Conv30 VOC');

    for (let i = 0; i < 30; i++) {
      await insertInternalComment(dbHandle, voc.id, adminActorId);
    }

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      conversation_timeline: unknown[];
      conversation_page: { has_more: boolean; cursor?: string };
    }>();
    expect(body.conversation_timeline.length).toBe(30);
    expect(body.conversation_page.has_more).toBe(false);
    expect(body.conversation_page.cursor).toBeUndefined();
  });

  // ── AC5: conversation_timeline hybrid 65 ─────────────────────────────────

  it('AC5: 65 internal_comments → 50 inline + has_more=true', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-conv65`,
      'Conv65 MS',
    );
    const voc = await insertVoc(msId, 'Conv65 VOC');

    for (let i = 0; i < 65; i++) {
      await insertInternalComment(dbHandle, voc.id, adminActorId);
    }

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      conversation_timeline: unknown[];
      conversation_page: { has_more: boolean; cursor?: string };
    }>();
    expect(body.conversation_timeline.length).toBe(50);
    expect(body.conversation_page.has_more).toBe(true);
    expect(body.conversation_page.cursor).toBeDefined();
  });

  // ── AC6: Visibility — reporter on own VOC ────────────────────────────────

  it('AC6: reporter on own VOC → FULL envelope; sees public_updates + own reporter_replies; NO internal_comments', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-rep-vis`,
      'Reporter Vis MS',
    );
    const voc = await insertVoc(msId, 'Reporter Vis VOC');

    await insertPublicUpdate(dbHandle, voc.id, adminActorId);
    await insertReporterReply(dbHandle, voc.id, reporterId);
    await insertInternalComment(dbHandle, voc.id, adminActorId);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      reporter_id: string;
      conversation_timeline: { kind: string; visibility: string; actor_id: string }[];
    }>();

    // Should get full envelope (isReporter=true)
    expect(body.reporter_id).toBe(reporterId);

    // Reporter sees: public_updates + own reporter_replies; NOT internal_comments
    const kinds = body.conversation_timeline.map((e) => e.kind);
    expect(kinds).toContain('public_update');
    expect(kinds).toContain('reporter_reply');
    expect(kinds).not.toContain('internal_comment');

    // Reporter_replies should only be own
    const replies = body.conversation_timeline.filter((e) => e.kind === 'reporter_reply');
    for (const reply of replies) {
      expect(reply.actor_id).toBe(reporterId);
    }
  });

  // ── AC7: Developer with voc.read AND voc.triage sees all 3 kinds ─────────

  it('AC7: developer with voc.read AND voc.triage sees all 3 conversation kinds', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-dev-tri`,
      'Dev Triage MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac7'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Dev Triage VOC');

    await insertPublicUpdate(dbHandle, voc.id, adminActorId);
    await insertReporterReply(dbHandle, voc.id, reporterId);
    await insertInternalComment(dbHandle, voc.id, adminActorId);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      conversation_timeline: { kind: string }[];
    }>();
    const kinds = new Set(body.conversation_timeline.map((e) => e.kind));
    expect(kinds.has('public_update')).toBe(true);
    expect(kinds.has('reporter_reply')).toBe(true);
    expect(kinds.has('internal_comment')).toBe(true);
  });

  // ── AC8: Developer with voc.read only (no triage) — B2 fix ──────────────
  // Spec: read-only non-reporter sees public_updates ONLY; no reporter_replies,
  // no internal_comments. Previous code incorrectly showed all reporter_replies.

  it('AC8: developer with voc.read only (not reporter) → public_updates ONLY; NO reporter_replies, NO internal_comments (B2 fix)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-dev-read`,
      'Dev Read MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac8'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Dev Read Only VOC');

    await insertPublicUpdate(dbHandle, voc.id, adminActorId);
    await insertReporterReply(dbHandle, voc.id, reporterId);
    await insertInternalComment(dbHandle, voc.id, adminActorId);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      conversation_timeline: { kind: string }[];
    }>();
    const kinds = body.conversation_timeline.map((e) => e.kind);
    // Read-only non-reporter sees public_updates only.
    expect(kinds).toContain('public_update');
    expect(kinds).not.toContain('reporter_reply');
    expect(kinds).not.toContain('internal_comment');
  });

  // ── AC8b: Reporter visibility — sees own reporter_replies only ───────────

  it('AC8b: reporter (isReporter=true, !canTriage) sees public_updates + own reporter_replies; NO internal', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-rep-only`,
      'Rep Only MS',
    );
    const voc = await insertVoc(msId, 'Rep Only VOC');

    await insertPublicUpdate(dbHandle, voc.id, adminActorId);
    await insertReporterReply(dbHandle, voc.id, reporterId); // own reply
    await insertInternalComment(dbHandle, voc.id, adminActorId);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      conversation_timeline: { kind: string; actor_id: string }[];
    }>();
    const kinds = body.conversation_timeline.map((e) => e.kind);
    expect(kinds).toContain('public_update');
    expect(kinds).toContain('reporter_reply');
    expect(kinds).not.toContain('internal_comment');

    // All reporter_replies must belong to the reporter.
    const replies = body.conversation_timeline.filter((e) => e.kind === 'reporter_reply');
    for (const reply of replies) {
      expect(reply.actor_id).toBe(reporterId);
    }
  });

  it('#337: reporter without voc.read or voc.triage receives no internal triage or peer fields', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-337-reporter`,
      'Reporter Arm MS',
    );
    const { id: reporterActorId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('337-reporter'),
    );
    const cookie = await loginAs(app, externalId);
    const voc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterActorId,
      'Reporter arm VOC',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterActorId, 'Reporter arm peer');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    for (const field of [
      'severity',
      'similar_count',
      'similar',
      'analytics_area_id',
      'owner_user_id',
      'owner_team_id',
    ]) {
      expect(Object.keys(body)).not.toContain(field);
    }
    for (const field of [
      'triage_state',
      'reporter_facing_status',
      'display_id',
      'conversation_timeline',
    ]) {
      expect(Object.keys(body)).toContain(field);
    }
  });

  it('#337: voc.read actor retains every internal triage and peer field', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-337-read`,
      'Read Scope MS',
    );
    const { id: readerId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('337-reader'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, readerId, 'voc.read', msId, adminActorId);
    const cookie = await loginAs(app, externalId);
    const voc = await insertVoc(msId, 'Read scope VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    for (const field of [
      'similar_count',
      'similar',
      'analytics_area_id',
      'owner_user_id',
      'owner_team_id',
    ]) {
      expect(Object.keys(body)).toContain(field);
    }
  });

  it('#337: reporter with voc.read retains the full envelope', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-337-reporter-read`,
      'Reporter Read MS',
    );
    const { id: reporterActorId, externalId } = await insertDevActor(
      dbHandle,
      WORKSPACE_ID,
      uid('337-reporter-read'),
    );
    await grantCapability(dbHandle, WORKSPACE_ID, reporterActorId, 'voc.read', msId, adminActorId);
    const cookie = await loginAs(app, externalId);
    const voc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterActorId,
      'Reporter read VOC',
    );

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    for (const field of [
      'similar_count',
      'similar',
      'analytics_area_id',
      'owner_user_id',
      'owner_team_id',
    ]) {
      expect(Object.keys(body)).toContain(field);
    }
  });

  // ── AC9: Cross-MS Developer (no access) → 404 ────────────────────────────

  it('AC9: cross-MS developer (no read, no effective scope on this MS, not reporter) → 404 not_found.record', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-cross-404`,
      'Cross 404 MS',
    );
    const { externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac9'));
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Cross 404 VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('not_found.record');
  });

  // ── AC10: Cross-MS with voc.triage grant → SUMMARY envelope ─────────────

  it('AC10: developer with voc.triage on MS (no voc.read) → 200 SUMMARY envelope with request_access', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-summary`,
      'Summary MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac10'));
    // voc.triage but NOT voc.read → effectiveScope=MS, readScope=empty → SUMMARY
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Summary VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    vocSummaryEnvelopeSchema.parse(body);

    // SUMMARY envelope: has id, display_id, primary_managed_system_id, reporter_facing_status, created_at, permission_decisions
    expect(body.id).toBe(voc.id);
    expect(body.display_id).toBeDefined();
    expect(body.primary_managed_system_id).toBe(msId);
    expect(body.reporter_facing_status).toBeDefined();
    expect(body.created_at).toBeDefined();
    expect(body.permission_decisions).toBeDefined();

    // SUMMARY must NOT contain: description, conversation, next_reporter_states
    expect(body.description_rich_content).toBeUndefined();
    expect(body.conversation_timeline).toBeUndefined();
    expect(body.next_reporter_states).toBeUndefined();

    // permission_decisions._self.state must be 'request_access'
    const pd = body.permission_decisions as Record<string, unknown>;
    const selfDecision = pd._self as Record<string, unknown>;
    expect(selfDecision.state).toBe('request_access');
  });

  // ── AC11: Cross-workspace VOC id → 404 ───────────────────────────────────

  it('AC11: non-existent VOC id → 404 not_found.record (cross-workspace defense)', async () => {
    const fakeId = randomUUID();
    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${fakeId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('not_found.record');
  });

  // ── AC12: ETag header format ──────────────────────────────────────────────

  it('AC12: GET /vocs/:id returns ETag header in W/"<iso>" format', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-etag`,
      'ETag MS',
    );
    const voc = await insertVoc(msId, 'ETag VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const etag = res.headers['etag'] as string;
    expect(etag).toBeDefined();
    expect(etag).toMatch(/^W\/"[\d\-T:.Z]+"$/);
  });

  // ── AC13: similarity detail always bypasses conditional 304 ───────────────

  it('AC13: If-None-Match: <etag> → 200 because similarity is peer-derived', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-304`,
      '304 MS',
    );
    const voc = await insertVoc(msId, '304 VOC');

    // First request — get ETag
    const res1 = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res1.statusCode).toBe(200);
    const etag = res1.headers['etag'] as string;

    // The source ETag cannot account for peer changes.
    const res2 = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'if-none-match': etag,
      },
    });
    expect(res2.statusCode).toBe(200);
  });

  // ── AC14: Stale If-None-Match → 200 + new etag ───────────────────────────

  it('AC14: stale If-None-Match → 200 + new envelope + new etag', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-stale-etag`,
      'Stale ETag MS',
    );
    const voc = await insertVoc(msId, 'Stale ETag VOC');

    const staleEtag = 'W/"1970-01-01T00:00:00.000Z"';

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'if-none-match': staleEtag,
      },
    });
    expect(res.statusCode).toBe(200);
    const newEtag = res.headers['etag'] as string;
    expect(newEtag).toBeDefined();
    expect(newEtag).not.toBe(staleEtag);
  });

  // ── AC15: permission_decisions.linkedFinding from seed fixture ────────────

  it('AC15: permission_decisions contains seed fixture envelope verbatim', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-pd-seed`,
      'PD Seed MS',
    );
    const voc = await insertVoc(msId, 'PD Seed VOC');

    const seedEnvelope = {
      linkedFinding: {
        decision_id: randomUUID(),
        state: 'linked',
      },
    };
    await insertPermissionDecisionsSeed(dbHandle, voc.id, seedEnvelope);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ permission_decisions: Record<string, unknown> }>();
    expect(body.permission_decisions.linkedFinding).toEqual(seedEnvelope.linkedFinding);
  });

  // ── AC13b: multi-value If-None-Match is also ignored ─────────────────────

  it('AC13b: multi-value If-None-Match returns the current detail envelope', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-304-mv`,
      '304 MV MS',
    );
    const voc = await insertVoc(msId, '304 MV VOC');

    // First request — get ETag
    const res1 = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res1.statusCode).toBe(200);
    const etag = res1.headers['etag'] as string;

    // Multi-value If-None-Match with stale + current ETags.
    const res2 = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'if-none-match': `"stale-etag", ${etag}`,
      },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.headers['cache-control']).toBe('private, no-cache');
    expect(res2.headers['etag']).toBe(etag);
  });

  it('AC13c: wildcard If-None-Match returns the current detail envelope', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-304-wc`,
      '304 WC MS',
    );
    const voc = await insertVoc(msId, '304 WC VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'if-none-match': '*',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-cache');
  });

  // ── AC16: SUMMARY envelope shape ─────────────────────────────────────────

  it('AC16: SUMMARY envelope only has id, display_id, primary_managed_system_id, reporter_facing_status, created_at, permission_decisions._self', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sum-shape`,
      'Sum Shape MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac16'));
    // Only voc.triage → effectiveScope has MS; readScope does not
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Sum Shape VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    vocSummaryEnvelopeSchema.parse(body);

    // Must have
    expect(body.id).toBeDefined();
    expect(body.display_id).toBeDefined();
    expect(body.primary_managed_system_id).toBeDefined();
    expect(body.reporter_facing_status).toBeDefined();
    expect(body.created_at).toBeDefined();
    expect(body.permission_decisions).toBeDefined();
    const pd = body.permission_decisions as Record<string, unknown>;
    expect(pd._self).toBeDefined();

    // Must NOT have
    expect(body.description_rich_content).toBeUndefined();
    expect(body.conversation_timeline).toBeUndefined();
    expect(body.next_reporter_states).toBeUndefined();
    expect(body.title).toBeUndefined();
    expect(body.similar_count).toBeUndefined();
    expect(body.similar).toBeUndefined();
  });

  it.each([{ grantState: 'revoked' }, { grantState: 'expired' }] as const)(
    'AC16: SUMMARY treats a $grantState voc.read grant as requestable',
    async ({ grantState }) => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-summary-${grantState}`,
        `Summary ${grantState} MS`,
      );
      const { id: devId, externalId } = await insertDevActor(
        dbHandle,
        WORKSPACE_ID,
        `summary-${grantState}`,
      );
      await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
      const readGrantId = await grantCapability(
        dbHandle,
        WORKSPACE_ID,
        devId,
        'voc.read',
        msId,
        adminActorId,
      );
      if (grantState === 'revoked') {
        await revokeCapabilityGrant(dbHandle, readGrantId, adminActorId);
      } else {
        await expireCapabilityGrant(dbHandle, readGrantId);
      }
      const devCookie = await loginAs(app, externalId);
      const voc = await insertVoc(msId, `Summary ${grantState} VOC`);

      const res = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json<{ permission_decisions: Record<string, unknown> }>();
      vocSummaryEnvelopeSchema.parse(body);
      expect(body.permission_decisions._self).toMatchObject({
        state: 'request_access',
        requestable_permission: {
          permission: 'voc.read',
          managed_system_id: msId,
        },
      });
    },
  );

  it('AC17: SUMMARY explicit_deny returns blocked_not_requestable permission_decisions._self', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sum-deny`,
      'Sum Deny MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac17'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVoc(msId, 'Summary Deny VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ permission_decisions: Record<string, unknown> }>();
    vocSummaryEnvelopeSchema.parse(body);
    const selfDecision = body.permission_decisions._self as Record<string, unknown>;
    expect(selfDecision.state).toBe('blocked_not_requestable');
    expect(selfDecision.reason).toBe('explicit_deny');
  });

  // ── #4888: review_postponed_at projection on GET /vocs/:id ────────────────

  describe('review_postponed_at projection (#4888)', () => {
    it('returns ISO timestamp and null for a reader with both voc.read and voc.triage', async () => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-4888-both`,
        '4888 Both MS',
      );
      const { id: devId, externalId } = await insertDevActor(
        dbHandle,
        WORKSPACE_ID,
        uid('4888-both'),
      );
      await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
      await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msId, adminActorId);
      const cookie = await loginAs(app, externalId);

      const voc = await insertVoc(msId, '4888 Both VOC');
      const unpostponedRes = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(unpostponedRes.statusCode).toBe(200);
      const unpostponedBody = unpostponedRes.json<Record<string, unknown>>();
      vocDetailEnvelopeSchema.parse(unpostponedBody);
      expect(unpostponedBody).toHaveProperty('review_postponed_at', null);

      const postponedAt = '2026-11-20T00:03:00.000Z';
      await dbHandle.pool.query(
        'update voc.vocs set triage_state_review_postponed_at = $1 where id = $2',
        [postponedAt, voc.id],
      );
      const postponedRes = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(postponedRes.statusCode).toBe(200);
      const postponedBody = postponedRes.json<Record<string, unknown>>();
      vocDetailEnvelopeSchema.parse(postponedBody);
      expect(postponedBody).toHaveProperty('review_postponed_at', postponedAt);
    });

    it('omits review_postponed_at for reporter arm, read-only reader, triage-only reporter, and summary', async () => {
      const msId = await insertMsDirectly(
        dbHandle,
        WORKSPACE_ID,
        `${uid(SLUG_PREFIX)}-4888-omit`,
        '4888 Omit MS',
      );
      const postponedAt = '2026-11-20T00:03:00.000Z';

      const repOnly = await insertDevActor(dbHandle, WORKSPACE_ID, uid('4888-rep'));
      const repCookie = await loginAs(app, repOnly.externalId);
      const voc = await insertVocDirectly(
        dbHandle,
        WORKSPACE_ID,
        msId,
        repOnly.id,
        '4888 Omit VOC',
      );
      await dbHandle.pool.query(
        'update voc.vocs set triage_state_review_postponed_at = $1 where id = $2',
        [postponedAt, voc.id],
      );

      // Reporter arm
      const repRes = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${repCookie}` },
      });
      expect(repRes.statusCode).toBe(200);
      expect(repRes.json<Record<string, unknown>>()).not.toHaveProperty('review_postponed_at');

      // Reader with voc.read without voc.triage
      const readOnly = await insertDevActor(dbHandle, WORKSPACE_ID, uid('4888-read'));
      await grantCapability(dbHandle, WORKSPACE_ID, readOnly.id, 'voc.read', msId, adminActorId);
      const readCookie = await loginAs(app, readOnly.externalId);
      const readRes = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${readCookie}` },
      });
      expect(readRes.statusCode).toBe(200);
      expect(readRes.json<Record<string, unknown>>()).not.toHaveProperty('review_postponed_at');

      // Summary (triager without voc.read)
      const triageOnly = await insertDevActor(dbHandle, WORKSPACE_ID, uid('4888-triage'));
      await grantCapability(
        dbHandle,
        WORKSPACE_ID,
        triageOnly.id,
        'voc.triage',
        msId,
        adminActorId,
      );
      const triageCookie = await loginAs(app, triageOnly.externalId);
      const summaryRes = await app.inject({
        method: 'GET',
        url: `/vocs/${voc.id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${triageCookie}` },
      });
      expect(summaryRes.statusCode).toBe(200);
      expect(summaryRes.json<Record<string, unknown>>()).not.toHaveProperty('review_postponed_at');
    });
  });
});
