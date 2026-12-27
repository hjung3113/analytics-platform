// #4694 — VOC screen_context storage, validation, visibility boundaries, immutability,
// audit presence-only logging, and legacy row compatibility. Real Postgres through buildServer + app.inject.
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_MAX_ITEMS,
  VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH,
  vocNoFollowUpResponseSchema,
} from '@ap/feature-shared';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const SLUG = 'it-voc-screen-ctx';
const SCREEN_SENTINEL = 'MARS · ScreenCtxSentinel';
const LABEL_SENTINEL = 'CtxLabelSentinel';
const VALUE_SENTINEL = 'LOT-4694-CtxValueSentinel';
const PATH_SENTINEL = '/mars/screen-ctx-sentinel?lot=LOT-4694';

// A date no other suite uses, so the draft preview below spends quota windows of its own.
const PREVIEW_NOW = new Date('2090-01-01T12:00:00.000Z');

const SAMPLE_SCREEN_CONTEXT = {
  screen: SCREEN_SENTINEL,
  items: [{ label: LABEL_SENTINEL, value: VALUE_SENTINEL }],
  path: PATH_SENTINEL,
};

function doc(text: string) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

function assertNoScreenContextInBody(rawBody: string) {
  expect(rawBody).not.toContain('screen_context');
  expect(rawBody).not.toContain(SCREEN_SENTINEL);
  expect(rawBody).not.toContain(LABEL_SENTINEL);
  expect(rawBody).not.toContain(VALUE_SENTINEL);
  expect(rawBody).not.toContain(PATH_SENTINEL);
}

describe.skipIf(!runIntegration)('VOC screen_context (#4694)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let adminCookie: string;
  let reporterCookie: string;
  let publicReaderCookie: string;
  let summaryReaderCookie: string;
  let managedSystemId: string;
  let adminActorId: string;
  let publicReaderActorId: string;
  let summaryReaderActorId: string;
  let grantsApplied = false;

  const hdr = (cookie: string, extra: Record<string, string> = {}) => ({
    cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
    'content-type': 'application/json',
    ...extra,
  });

  function postVoc(body: Record<string, unknown>, key: string = randomUUID()) {
    return app.inject({
      method: 'POST',
      url: '/vocs',
      headers: hdr(reporterCookie, { 'idempotency-key': key }),
      payload: {
        primary_managed_system_id: managedSystemId,
        title: `screen-ctx title ${randomUUID()}`,
        description_rich_content: doc(`screen-ctx body ${randomUUID()}`),
        ...body,
      },
    });
  }

  const get = (url: string, cookie: string) =>
    app.inject({ method: 'GET', url, headers: hdr(cookie) });

  async function cleanup() {
    // A preview request references the managed system without a cascade: it goes first.
    await migrate.pool.query(
      `delete from voc.voc_similarity_preview_requests where primary_managed_system_id in
         (select id from core.managed_systems where slug = $1)`,
      [SLUG],
    );
    await migrate.pool.query(
      `delete from voc.voc_similarity_preview_budgets
       where workspace_id = $1 and window_start >= date_trunc('day', $2::timestamptz, 'UTC')`,
      [WORKSPACE_ID, PREVIEW_NOW],
    );
    await migrate.pool.query(
      `delete from voc.vocs where primary_managed_system_id in
         (select id from core.managed_systems where slug = $1)`,
      [SLUG],
    );
    await migrate.pool.query('delete from core.idempotency_keys');
    await migrate.pool.query('delete from core.rate_limits');
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();

    adminCookie = await loginAs(app, 'mock-admin-1');
    reporterCookie = await loginAs(app, 'mock-user-1');

    const a = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where external_id = 'mock-admin-1' and workspace_id = $1`,
      [WORKSPACE_ID],
    );
    adminActorId = a.rows[0]?.id ?? '';

    const pub = await insertActorRow(migrate, {
      workspaceId: WORKSPACE_ID,
      externalId: `${SLUG}-public-reader`,
      roleLevel: 'user',
    });
    publicReaderActorId = pub.id;
    publicReaderCookie = await loginAs(app, `${SLUG}-public-reader`);

    const sum = await insertActorRow(migrate, {
      workspaceId: WORKSPACE_ID,
      externalId: `${SLUG}-summary-reader`,
      roleLevel: 'user',
    });
    summaryReaderActorId = sum.id;
    summaryReaderCookie = await loginAs(app, `${SLUG}-summary-reader`);
  });

  beforeEach(async () => {
    await cleanup();
    const found = await migrate.pool.query<{ id: string }>(
      `select id from core.managed_systems where slug = $1 and workspace_id = $2`,
      [SLUG, WORKSPACE_ID],
    );
    if (found.rows[0]) {
      managedSystemId = found.rows[0].id;
    } else {
      const res = await app.inject({
        method: 'POST',
        url: '/managed-systems',
        headers: hdr(adminCookie),
        payload: { slug: SLUG, name: SLUG },
      });
      expect(res.statusCode).toBe(201);
      managedSystemId = res.json().id;
    }

    if (!grantsApplied) {
      await grantCapability(
        migrate,
        WORKSPACE_ID,
        publicReaderActorId,
        'voc.read_public',
        managedSystemId,
        adminActorId,
      );
      // voc.triage without voc.read puts the actor in effective_scope → summary envelope.
      await grantCapability(
        migrate,
        WORKSPACE_ID,
        summaryReaderActorId,
        'voc.triage',
        managedSystemId,
        adminActorId,
      );
      grantsApplied = true;
    }
  });

  afterAll(async () => {
    await cleanup();
    for (const actorId of [publicReaderActorId, summaryReaderActorId]) {
      if (!actorId) continue;
      await migrate.pool.query('delete from permission.permission_grants where actor_id = $1', [
        actorId,
      ]);
      await migrate.pool.query('delete from core.sessions where actor_id = $1', [actorId]);
      await migrate.pool.query('delete from core.audit_log where actor_id = $1', [actorId]);
      await migrate.pool.query('delete from core.actors where id = $1', [actorId]);
    }
    await deleteRecoveryFixtureParents(migrate, 'delete from core.managed_systems where slug = $1', [
      SLUG,
    ]);
    await app?.close();
    await dbHandle?.close();
    await migrate?.close();
  });

  it('stores screen_context, echoes it on create and replay, and records presence only in audit', async () => {
    const key = randomUUID();
    const fixed = { title: 'ctx replay title', description_rich_content: doc('ctx replay body') };
    const first = await postVoc({ ...fixed, screen_context: SAMPLE_SCREEN_CONTEXT }, key);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

    const vocId = first.json().id as string;
    const row = await migrate.pool.query(`select screen_context from voc.vocs where id = $1`, [
      vocId,
    ]);
    expect(row.rows[0]?.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

    const replay = await postVoc({ ...fixed, screen_context: SAMPLE_SCREEN_CONTEXT }, key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json().id).toBe(vocId);
    expect(replay.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

    const different = await postVoc(
      { ...fixed, screen_context: { screen: 'Other', items: [], path: '/other' } },
      key,
    );
    expect(different.statusCode).toBe(409);
    expect(different.json().code).toBe('conflict.idempotency_key_reuse');

    const audit = await migrate.pool.query<{ detail: Record<string, unknown> }>(
      `select detail from core.audit_log where event_type = 'voc_created' and subject_id = $1`,
      [vocId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.detail.has_screen_context).toBe(true);
    const auditSerialized = JSON.stringify(audit.rows[0]?.detail);
    expect(auditSerialized).not.toContain(SCREEN_SENTINEL);
    expect(auditSerialized).not.toContain(LABEL_SENTINEL);
    expect(auditSerialized).not.toContain(VALUE_SENTINEL);
    expect(auditSerialized).not.toContain(PATH_SENTINEL);
  });

  it('stores NULL when screen_context is omitted and records has_screen_context=false in audit', async () => {
    const res = await postVoc({});
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().screen_context).toBeNull();
    const vocId = res.json().id as string;
    const row = await migrate.pool.query(`select screen_context from voc.vocs where id = $1`, [
      vocId,
    ]);
    expect(row.rows[0]?.screen_context).toBeNull();

    const audit = await migrate.pool.query<{ detail: Record<string, unknown> }>(
      `select detail from core.audit_log where event_type = 'voc_created' and subject_id = $1`,
      [vocId],
    );
    expect(audit.rows[0]?.detail.has_screen_context).toBe(false);
  });

  it.each([
    ['unknown top-level key', { ...SAMPLE_SCREEN_CONTEXT, extra: 1 }],
    ['unknown item key', { ...SAMPLE_SCREEN_CONTEXT, items: [{ label: 'a', value: 'b', id: 'x' }] }],
    [
      'items over bound',
      {
        ...SAMPLE_SCREEN_CONTEXT,
        items: Array.from({ length: VOC_SCREEN_CONTEXT_MAX_ITEMS + 1 }, (_, i) => ({
          label: `k${i}`,
          value: 'v',
        })),
      },
    ],
    [
      'label over bound',
      {
        ...SAMPLE_SCREEN_CONTEXT,
        items: [{ label: 'a'.repeat(VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH + 1), value: 'v' }],
      },
    ],
    [
      'value over bound',
      {
        ...SAMPLE_SCREEN_CONTEXT,
        items: [{ label: 'k', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH + 1) }],
      },
    ],
    [
      'combined item values over 128 Ki bound',
      {
        ...SAMPLE_SCREEN_CONTEXT,
        items: [
          { label: 'a', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH) },
          { label: 'b', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH) },
          { label: 'c', value: 'x' },
        ],
      },
    ],
    ['path over bound', { ...SAMPLE_SCREEN_CONTEXT, path: `/${'p'.repeat(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH)}` }],
    ['full https path', { ...SAMPLE_SCREEN_CONTEXT, path: 'https://evil.example/mars' }],
    ['protocol-relative //', { ...SAMPLE_SCREEN_CONTEXT, path: '//evil.example/mars' }],
    ['slash-backslash /\\', { ...SAMPLE_SCREEN_CONTEXT, path: '/\\evil.example/mars' }],
    ['control char in path', { ...SAMPLE_SCREEN_CONTEXT, path: '/\t/evil.example' }],
    ['javascript scheme', { ...SAMPLE_SCREEN_CONTEXT, path: 'javascript:alert(1)' }],
  ])('refuses invalid screen_context: %s', async (_name, bad) => {
    const res = await postVoc({ screen_context: bad });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('validation.failed');
    expect(res.json().detail.fields[0].path[0]).toBe('screen_context');
  });

  it('returns screen_context to reporter and staff on both detail paths, and hides it from public/summary/list', async () => {
    const created = await postVoc({ screen_context: SAMPLE_SCREEN_CONTEXT });
    expect(created.statusCode, created.body).toBe(201);
    const vocId = created.json().id as string;

    // GET /vocs/:id (read detail path) for reporter and staff
    for (const cookie of [reporterCookie, adminCookie]) {
      const detail = await get(`/vocs/${vocId}`, cookie);
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
    }

    // Transaction detail path (composeDetailEnvelope) via reporter reply
    const replyRes = await app.inject({
      method: 'POST',
      url: `/vocs/${vocId}/reporter-replies`,
      headers: hdr(reporterCookie, { 'idempotency-key': randomUUID() }),
      payload: { body_rich_content: doc('follow-up from reporter') },
    });
    expect(replyRes.statusCode, replyRes.body).toBe(201);
    expect(replyRes.json().voc.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

    // Transaction detail path for staff via public update
    const pubUpd = await app.inject({
      method: 'POST',
      url: `/vocs/${vocId}/public-updates`,
      headers: hdr(adminCookie, { 'idempotency-key': randomUUID() }),
      payload: {
        skip_public_update: false,
        body_rich_content: doc('staff response'),
        next_reporter_facing_status: 'reviewing',
      },
    });
    expect(pubUpd.statusCode, pubUpd.body).toBe(201);
    expect(pubUpd.json().voc.screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

    // Summary («권한 제한») must not contain screen_context
    const summaryRes = await get(`/vocs/${vocId}`, summaryReaderCookie);
    expect(summaryRes.statusCode, summaryRes.body).toBe(200);
    assertNoScreenContextInBody(summaryRes.body);

    // Public detail and public list must not contain screen_context
    const pubDetail = await get(`/vocs/public/${vocId}`, publicReaderCookie);
    expect(pubDetail.statusCode, pubDetail.body).toBe(200);
    expect(pubDetail.json().id).toBe(vocId);
    assertNoScreenContextInBody(pubDetail.body);

    const pubList = await get('/vocs/public', publicReaderCookie);
    expect(pubList.statusCode, pubList.body).toBe(200);
    expect(pubList.json().items.map((i: { id: string }) => i.id)).toContain(vocId);
    assertNoScreenContextInBody(pubList.body);

    // Internal list rows must not contain screen_context
    const internalList = await get(
      `/vocs?view=my&managed_system_id=${managedSystemId}&limit=100`,
      reporterCookie,
    );
    expect(internalList.statusCode, internalList.body).toBe(200);
    expect(internalList.json().items.map((i: { id: string }) => i.id)).toContain(vocId);
    assertNoScreenContextInBody(internalList.body);
  });

  it('answers about similar VOCs name a VOC with screen_context but carry none of it', async () => {
    const candidate = (await postVoc({ screen_context: SAMPLE_SCREEN_CONTEXT })).json().id as string;
    const source = (await postVoc({})).json().id as string;
    const VERSION = 4694;
    for (const id of [candidate, source]) {
      await migrate.pool.query(
        `insert into voc.voc_embeddings
           (voc_id, workspace_id, embedding_version, provider, model, dimensions, embedding, source_hash)
         values ($1, $2, $3, 'test', 'screen-ctx', 3, '[1,0,0]'::vector, $4)`,
        [id, WORKSPACE_ID, VERSION, randomUUID()],
      );
    }
    const identity = { provider: 'test', model: 'screen-ctx', dimensions: 3 };
    const aiApp = await buildServer({
      config: { ...loadConfig(), EMBEDDING_PROVIDER: 'fake', EMBEDDING_VERSION: VERSION, VOC_SIMILARITY_PREVIEW: 'enabled' },
      dbHandle,
      similarityPreviewClock: () => PREVIEW_NOW,
      embeddingProvider: {
        identity: () => identity,
        embed: async () => ({ ...identity, embeddingVersion: VERSION, vectors: [[1, 0, 0]] }),
      },
    });
    try {
      await aiApp.ready();
      const answers = {
        sameSystem: await get(`/vocs/${source}`, adminCookie),
        recommendations: await aiApp.inject({ method: 'GET', url: `/vocs/${source}/recommendations`, headers: hdr(adminCookie) }),
        preview: await aiApp.inject({
          method: 'POST',
          url: '/vocs/similarity-preview',
          headers: hdr(adminCookie, { 'idempotency-key': randomUUID() }),
          payload: { primary_managed_system_id: managedSystemId, title: 'Draft', description_rich_content: doc('Draft') },
        }),
      };
      for (const [name, res] of Object.entries(answers)) {
        expect(res.statusCode, `${name}: ${res.body}`).toBe(200);
      }
      // Each list really names the VOC, so the absence checks below look at its projection.
      const { similar, ...sourceDetail } = answers.sameSystem.json();
      expect(similar.items.map((v: { id: string }) => v.id)).toContain(candidate);
      expect(
        answers.recommendations.json().items.map((v: { voc_id: string }) => v.voc_id),
      ).toContain(candidate);
      expect(answers.preview.json().items.map((v: { id: string }) => v.id)).toContain(candidate);

      assertNoScreenContextInBody(JSON.stringify(similar));
      assertNoScreenContextInBody(answers.recommendations.body);
      assertNoScreenContextInBody(answers.preview.body);
      // The source VOC answers for itself: it was filed without screen information.
      expect(sourceDetail.screen_context).toBeNull();
      const { screen_context: _own, ...rest } = sourceDetail;
      assertNoScreenContextInBody(JSON.stringify(rest));
    } finally {
      await aiApp.close();
    }
  });

  it('refuses screen_context on both PATCH routes and keeps it unchanged across description edits', async () => {
    const created = await postVoc({ screen_context: SAMPLE_SCREEN_CONTEXT });
    expect(created.statusCode, created.body).toBe(201);
    const vocId = created.json().id as string;
    const updatedAt = created.json().updated_at as string;

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/vocs/${vocId}`,
      headers: hdr(adminCookie, {
        'idempotency-key': randomUUID(),
        'if-match': updatedAt,
      }),
      payload: { screen_context: SAMPLE_SCREEN_CONTEXT },
    });
    expect(patchRes.statusCode).toBe(422);
    expect(patchRes.json().code).toBe('validation.unexpected_field');
    expect(patchRes.json().detail.fields[0].path).toEqual(['screen_context']);

    const patchDescBad = await app.inject({
      method: 'PATCH',
      url: `/vocs/${vocId}/description`,
      headers: hdr(reporterCookie, {
        'idempotency-key': randomUUID(),
        'if-match': updatedAt,
      }),
      payload: { screen_context: SAMPLE_SCREEN_CONTEXT },
    });
    expect(patchDescBad.statusCode).toBe(422);
    expect(patchDescBad.json().code).toBe('validation.unexpected_field');
    expect(patchDescBad.json().detail.fields[0].path).toEqual(['screen_context']);

    // Valid description edit leaves screen_context intact
    const patchDescOk = await app.inject({
      method: 'PATCH',
      url: `/vocs/${vocId}/description`,
      headers: hdr(reporterCookie, {
        'idempotency-key': randomUUID(),
        'if-match': updatedAt,
      }),
      payload: { description_rich_content: doc('edited body without touching screen_context') },
    });
    expect(patchDescOk.statusCode, patchDescOk.body).toBe(200);

    const after = await get(`/vocs/${vocId}`, reporterCookie);
    expect(after.statusCode, after.body).toBe(200);
    expect(after.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
  });

  it('returns an old row (NULL screen_context, legacy block in description) exactly as stored', async () => {
    const legacyDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Author text' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '화면 정보', marks: [{ type: 'bold' }] }] },
      ],
    };
    const created = await postVoc({ description_rich_content: legacyDoc });
    expect(created.statusCode, created.body).toBe(201);
    const vocId = created.json().id as string;

    const detail = await get(`/vocs/${vocId}`, adminCookie);
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().screen_context).toBeNull();
    expect(detail.json().description_rich_content).toEqual(legacyDoc);
  });

  it('replays POST /vocs when screen_context exceeds 16 KiB and replays an old receipt without screen_context (C2)', async () => {
    const largeContext = {
      screen: SCREEN_SENTINEL,
      items: [
        { label: LABEL_SENTINEL, value: 'v'.repeat(18 * 1024) },
        { label: 'total-check', value: 'w'.repeat(Math.min(1024, VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH)) },
      ],
      path: `/mars/screen-ctx-sentinel?q=${'p'.repeat(4 * 1024)}`,
    };
    const key = randomUUID();
    const fixed = {
      title: 'large ctx replay title',
      description_rich_content: doc('large ctx replay body'),
      screen_context: largeContext,
    };

    const first = await postVoc(fixed, key);
    expect(first.statusCode, first.body).toBe(201);
    expect(Buffer.byteLength(first.body, 'utf8')).toBeGreaterThan(16 * 1024);
    expect(first.json().screen_context).toEqual(largeContext);

    const replay = await postVoc(fixed, key);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(first.json());

    const vocCount = await migrate.pool.query<{ count: string }>(
      `select count(*)::text as count from voc.vocs where id = $1`,
      [first.json().id],
    );
    expect(vocCount.rows[0]?.count).toBe('1');

    // Old receipt without screen_context key still replays cleanly.
    const oldKey = randomUUID();
    const oldFixed = {
      title: 'old receipt title',
      description_rich_content: doc('old receipt body'),
    };
    const createdOld = await postVoc(oldFixed, oldKey);
    expect(createdOld.statusCode, createdOld.body).toBe(201);
    await migrate.pool.query(
      `update core.idempotency_keys
         set response_body = response_body - 'screen_context'
       where key = $1`,
      [oldKey],
    );
    const oldReplay = await postVoc(oldFixed, oldKey);
    expect(oldReplay.statusCode, oldReplay.body).toBe(201);
    expect(oldReplay.json().id).toBe(createdOld.json().id);
    expect(oldReplay.json().screen_context).toBeNull();
  });

  it('rebuilds no-follow-up POST and DELETE replays under current read access after voc.read revocation (C1)', async () => {
    const revocableExtId = `${SLUG}-nfu-revocable-${randomUUID().slice(0, 8)}`;
    const revocable = await insertActorRow(migrate, {
      workspaceId: WORKSPACE_ID,
      externalId: revocableExtId,
      roleLevel: 'developer',
    });
    const revocableCookie = await loginAs(app, revocableExtId);
    try {
      await grantCapability(
        migrate,
        WORKSPACE_ID,
        revocable.id,
        'voc.triage',
        managedSystemId,
        adminActorId,
      );
      await grantCapability(
        migrate,
        WORKSPACE_ID,
        revocable.id,
        'voc.read',
        managedSystemId,
        adminActorId,
      );

      const created = await postVoc({ screen_context: SAMPLE_SCREEN_CONTEXT });
      expect(created.statusCode, created.body).toBe(201);
      const vocId = created.json().id as string;

      // Make VOC eligible for no-follow-up (high severity).
      const triageRes = await app.inject({
        method: 'PATCH',
        url: `/vocs/${vocId}`,
        headers: hdr(adminCookie, {
          'idempotency-key': randomUUID(),
          'if-match': created.json().updated_at as string,
        }),
        payload: { severity: 'high' },
      });
      expect(triageRes.statusCode, triageRes.body).toBe(200);

      // 1. POST no-follow-up with voc.read + voc.triage → returns full detail with screen_context.
      const postKey = randomUUID();
      const post1 = await app.inject({
        method: 'POST',
        url: `/vocs/${vocId}/no-follow-up`,
        headers: hdr(revocableCookie, { 'idempotency-key': postKey }),
        payload: { reason: 'confirmed duplicate' },
      });
      expect(post1.statusCode, post1.body).toBe(200);
      expect(post1.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);
      const { screen_context: _shown, ...previousShape } = post1.json();
      const receipt = await migrate.pool.query(
        'select response_body from core.idempotency_keys where actor_id = $1 and key = $2',
        [revocable.id, postKey],
      );
      expect(receipt.rows).toEqual([{ response_body: previousShape }]);
      expect(vocNoFollowUpResponseSchema.safeParse(previousShape).success).toBe(true);

      // Revoke voc.read while keeping voc.triage.
      await migrate.pool.query(
        `delete from permission.permission_grants
         where actor_id = $1 and capability = 'voc.read'`,
        [revocable.id],
      );

      const freshGet = await get(`/vocs/${vocId}`, revocableCookie);
      expect(freshGet.statusCode, freshGet.body).toBe(200);
      assertNoScreenContextInBody(freshGet.body);

      // Retry POST with same key → summary without screen_context, no second audit write.
      const post2 = await app.inject({
        method: 'POST',
        url: `/vocs/${vocId}/no-follow-up`,
        headers: hdr(revocableCookie, { 'idempotency-key': postKey }),
        payload: { reason: 'confirmed duplicate' },
      });
      expect(post2.statusCode, post2.body).toBe(200);
      assertNoScreenContextInBody(post2.body);
      expect(Object.keys(post2.json()).sort()).toEqual(Object.keys(freshGet.json()).sort());

      const postAudits = await migrate.pool.query<{ count: string }>(
        `select count(*)::text as count from core.audit_log
         where event_type = 'voc_no_follow_up_recorded' and subject_id = $1`,
        [vocId],
      );
      expect(postAudits.rows[0]?.count).toBe('1');

      // 2. Grant voc.read back, DELETE no-follow-up, revoke voc.read, retry DELETE.
      await grantCapability(
        migrate,
        WORKSPACE_ID,
        revocable.id,
        'voc.read',
        managedSystemId,
        adminActorId,
      );
      const delKey = randomUUID();
      const del1 = await app.inject({
        method: 'DELETE',
        url: `/vocs/${vocId}/no-follow-up`,
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${revocableCookie}`,
          'idempotency-key': delKey,
        },
      });
      expect(del1.statusCode, del1.body).toBe(200);
      expect(del1.json().screen_context).toEqual(SAMPLE_SCREEN_CONTEXT);

      // Also verify legacy full receipt stored in idempotency_keys is rebuilt without leaking.
      await migrate.pool.query(
        `update core.idempotency_keys set response_body = $1::jsonb where key = $2`,
        [del1.body, delKey],
      );
      await migrate.pool.query(
        `delete from permission.permission_grants
         where actor_id = $1 and capability = 'voc.read'`,
        [revocable.id],
      );

      const del2 = await app.inject({
        method: 'DELETE',
        url: `/vocs/${vocId}/no-follow-up`,
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${revocableCookie}`,
          'idempotency-key': delKey,
        },
      });
      expect(del2.statusCode, del2.body).toBe(200);
      assertNoScreenContextInBody(del2.body);

      const delAudits = await migrate.pool.query<{ count: string }>(
        `select count(*)::text as count from core.audit_log
         where event_type = 'voc_no_follow_up_withdrawn' and subject_id = $1`,
        [vocId],
      );
      expect(delAudits.rows[0]?.count).toBe('1');
    } finally {
      await migrate.pool.query('delete from voc.no_follow_up_decisions where decided_by_actor_id = $1', [
        revocable.id,
      ]);
      await migrate.pool.query('delete from core.idempotency_keys where actor_id = $1', [revocable.id]);
      await migrate.pool.query('delete from permission.permission_grants where actor_id = $1', [
        revocable.id,
      ]);
      await migrate.pool.query('delete from core.sessions where actor_id = $1', [revocable.id]);
      await migrate.pool.query('delete from core.audit_log where actor_id = $1', [revocable.id]);
      await migrate.pool.query('delete from core.actors where id = $1', [revocable.id]);
    }
  });
});
