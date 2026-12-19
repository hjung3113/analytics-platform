import { randomUUID } from 'node:crypto';
import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';

import type { PermissionRequestStatus, PermissionSelfApproval } from '@ap/feature-shared/enums';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { initBoss, shutdownBoss } from '../../../lib/jobs.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow, insertDevActor } from '../../../test-support/actor-fixtures.js';
import { testClientAddress } from '../../../test-support/auth.js';
import { createFailAfterEnqueueNotificationDispatcher } from '../../../test-support/fail-after-enqueue-dispatcher.js';
import { recoveryIdentity } from '../../dashboard/identity.js';
import {
  NOTIFICATION_DISPATCH_QUEUE,
  createRecordingNotificationDispatcher,
} from '../../notifications/port.js';
import { createCheckService } from '../check-service.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TEST_REASON = 'perm-decision-it:';

function sessionCookie(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  const value = values
    .find((entry) => entry)
    ?.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`))?.[1];
  if (!value) throw new Error('mock login did not set a session cookie');
  return value;
}

async function loginAs(app: FastifyInstance, externalId: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    remoteAddress: testClientAddress(externalId),
    url: '/auth/mock-login',
    headers: { 'user-agent': 'permission-decision-integration-test' },
    payload: { external_id: externalId },
  });
  return sessionCookie(response.headers['set-cookie']);
}

describe.skipIf(!runIntegration)('permission request decisions', () => {
  let db: DbHandle;
  let migrateDb: DbHandle;
  let app: FastifyInstance;
  let rollbackApp: FastifyInstance;
  let boss: Awaited<ReturnType<typeof initBoss>>;
  let adminCookie: string;
  let adminId: string;
  let requesterId: string;
  let defaultSystemId: string;
  let requesterExternalId: string;
  const notifications = createRecordingNotificationDispatcher();
  let failAfterEnqueue: ReturnType<typeof createFailAfterEnqueueNotificationDispatcher>;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrateDb = createDb(MIGRATE_URL);
    boss = await initBoss({ connectionString: APP_URL, log: { info() {}, warn() {}, error() {} } });
    failAfterEnqueue = createFailAfterEnqueueNotificationDispatcher(boss);
    app = await buildServer({
      config: loadConfig(),
      dbHandle: db,
      notificationDispatcher: notifications,
    });
    rollbackApp = await buildServer({
      config: loadConfig(),
      dbHandle: db,
      notificationDispatcher: failAfterEnqueue.dispatcher,
    });
    await app.ready();
    await rollbackApp.ready();
    adminCookie = await loginAs(app, 'mock-admin-1');
    const admin = await db.pool.query<{ id: string }>(
      `select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'`,
      [WORKSPACE_ID],
    );
    adminId = admin.rows[0]?.id ?? '';
    if (!adminId) throw new Error('mock admin missing');
  });

  beforeEach(async () => {
    await cleanupFailedNotificationJobs();
    notifications.jobs.splice(0);
    failAfterEnqueue.attemptedPayloads.length = 0;
    await db.pool.query('delete from core.idempotency_keys');
    await db.pool.query('delete from core.rate_limits');
    const actor = await insertDevActor(db, WORKSPACE_ID, `perm-decision-${randomUUID()}`);
    const system = await db.pool.query<{ id: string }>(
      "insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, 'Decision default system') returning id",
      [WORKSPACE_ID, `perm-decision-${randomUUID()}`],
    );
    defaultSystemId = system.rows[0]?.id ?? '';
    requesterId = actor.id;
    requesterExternalId = actor.externalId;
  });

  afterEach(cleanupFailedNotificationJobs);

  afterAll(async () => {
    await cleanupFailedNotificationJobs();
    await cleanupFixtures();
    await shutdownBoss(boss).catch(() => {});
    await rollbackApp?.close();
    await app?.close();
    await db?.close();
    await migrateDb?.close();
  });

  // This suite used to close its handles and leave everything it created in
  // the database. The managed systems in particular ('perm-decision-%',
  // 'deny-scope-%') outlived the run and made `db/__tests__/seed` fail its
  // exact-match assertion on the seeded Slice 2 managed systems, because that
  // suite happens to run later in the same process pool (#205).
  //
  // Deletion order follows the FK graph into core.actors: requests, grants and
  // denies, then the per-actor session/idempotency/rate-limit rows, then the
  // audit rows (migrate role — platform_app holds no DELETE on core.audit_log by
  // design, FO ADR-0008/0019), and only then the actors themselves.
  async function cleanupFixtures(): Promise<void> {
    const actorPattern = `(external_id like 'mock-dev-read-perm-decision-%'
                            or external_id like 'perm-decision-sys-%'
                            or external_id like 'perm-self-%')`;
    const actorIds = `select id from core.actors
                       where workspace_id = $1 and ${actorPattern}`;

    for (const table of ['recovery_history', 'recovery_presentations', 'recovery_identities']) {
      await migrateDb.pool.query(
        `DELETE FROM dashboard.${table} p WHERE p.workspace_id=$1::uuid AND p.recovery_item_id IN (
        SELECT i.recovery_item_id FROM dashboard.recovery_identities i JOIN permission.permission_requests r ON r.id=i.source_id
        WHERE i.workspace_id=$1::uuid AND r.requester_actor_id IN (${actorIds}))`,
        [WORKSPACE_ID],
      );
    }
    await db.pool.query(
      `delete from permission.permission_requests
        where workspace_id = $1 and requester_actor_id in (${actorIds})`,
      [WORKSPACE_ID],
    );
    await db.pool.query(
      `delete from permission.permission_denies
        where workspace_id = $1 and actor_id in (${actorIds})`,
      [WORKSPACE_ID],
    );
    await db.pool.query(
      `delete from permission.permission_grants
        where workspace_id = $1 and actor_id in (${actorIds})`,
      [WORKSPACE_ID],
    );
    await db.pool.query(`delete from core.idempotency_keys where actor_id in (${actorIds})`, [
      WORKSPACE_ID,
    ]);
    await db.pool.query(
      `delete from core.rate_limits where key in
       (select ($1::uuid)::text || ':' || id::text from core.actors
        where workspace_id = $1::uuid and ${actorPattern})`,
      [WORKSPACE_ID],
    );
    await db.pool.query(`delete from core.sessions where actor_id in (${actorIds})`, [
      WORKSPACE_ID,
    ]);
    await migrateDb.pool.query(
      `delete from core.audit_log where actor_id in (${actorIds})
      or detail->>'grantee_actor_id' in (select id::text from core.actors where workspace_id = $1 and ${actorPattern})
      or detail->>'requester_actor_id' in (select id::text from core.actors where workspace_id = $1 and ${actorPattern})`,
      [WORKSPACE_ID],
    );
    await db.pool.query(`delete from core.actors where workspace_id = $1 and ${actorPattern}`, [
      WORKSPACE_ID,
    ]);
    await deleteRecoveryFixtureParents(
      db,
      `delete from core.managed_systems
          where workspace_id = $1
            and (slug like 'perm-decision-%' or slug like 'deny-scope-%')`,
      [WORKSPACE_ID],
    );
  }

  async function cleanupFailedNotificationJobs(): Promise<void> {
    const correlationIds =
      failAfterEnqueue?.attemptedPayloads.map((payload) => payload.correlation_id) ?? [];
    if (migrateDb && correlationIds.length > 0) {
      await migrateDb.pool.query(
        `delete from pgboss.job
          where name = $1 and data ->> 'correlation_id' = any($2::text[])`,
        [NOTIFICATION_DISPATCH_QUEUE, correlationIds],
      );
    }
    if (failAfterEnqueue) failAfterEnqueue.attemptedPayloads.length = 0;
  }

  async function seedRequest(
    input: {
      capability?: string;
      managedSystemId?: string | null;
      status?: PermissionRequestStatus;
      requesterActorId?: string;
    } = {},
  ): Promise<string> {
    const inserted = await db.pool.query<{ id: string }>(
      `insert into permission.permission_requests
        (workspace_id, requester_actor_id, requested_capability, requested_managed_system_id, reason, status)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        WORKSPACE_ID,
        input.requesterActorId ?? requesterId,
        input.capability ?? 'voc.read',
        input.managedSystemId !== undefined
          ? input.managedSystemId
          : input.capability === 'workspace.read' ||
              input.capability === 'workspace.admin' ||
              input.capability === 'survey.export'
            ? null
            : defaultSystemId,
        `${TEST_REASON}${randomUUID()}`,
        (input.status ?? 'pending') satisfies PermissionRequestStatus,
      ],
    );
    return inserted.rows[0]?.id ?? '';
  }

  async function seedRequestWithExpiration(requestedExpiration: string): Promise<string> {
    const inserted = await db.pool.query<{ id: string }>(
      `insert into permission.permission_requests
        (workspace_id, requester_actor_id, requested_capability, requested_managed_system_id,
         reason, status, requested_expiration)
       values ($1, $2, 'voc.read', $5, $3, 'pending', $4)
       returning id`,
      [
        WORKSPACE_ID,
        requesterId,
        `${TEST_REASON}${randomUUID()}`,
        requestedExpiration,
        defaultSystemId,
      ],
    );
    return inserted.rows[0]?.id ?? '';
  }

  function decide(
    id: string,
    action: 'approve' | 'reject' | 'need-more-info' | 'deny',
    payload: Record<string, unknown>,
    cookie = adminCookie,
    key?: string,
  ) {
    return app.inject({
      method: 'POST',
      url: `/permissions/requests/${id}/${action}`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
        ...(key ? { 'idempotency-key': key } : {}),
      },
      payload: { expected_revision: 1, ...payload },
    });
  }

  async function requestStatus(id: string): Promise<string> {
    const result = await db.pool.query<{ status: string }>(
      'select status from permission.permission_requests where id = $1',
      [id],
    );
    return result.rows[0]?.status ?? '';
  }

  it.each(['user', 'developer'] as const)(
    'preserves the Finding list role gate after approving finding.read for a %s',
    async (roleLevel) => {
      const externalId = `perm-self-finding-${roleLevel}-${randomUUID()}`;
      const requester = await insertActorRow(db, {
        workspaceId: WORKSPACE_ID,
        externalId,
        roleLevel,
      });
      const headers = {
        cookie: `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`,
      };
      const created = await app.inject({
        method: 'POST',
        url: '/permission-requests',
        headers: { ...headers, 'idempotency-key': randomUUID() },
        payload: {
          requested_capability: 'finding.read',
          requested_managed_system_id: defaultSystemId,
          reason: 'Review Findings in this system',
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const { id } = created.json<{ id: string }>();
      const approved = await decide(id, 'approve', {});
      expect(approved.statusCode, approved.body).toBe(200);
      expect(await requestStatus(id)).toBe('approved');
      const grants = await db.pool.query(
        `select capability, managed_system_id from permission.permission_grants
           where workspace_id = $1 and actor_id = $2 and capability = 'finding.read'`,
        [WORKSPACE_ID, requester.id],
      );
      expect(grants.rows).toEqual([{ capability: 'finding.read', managed_system_id: defaultSystemId }]);

      const list = await app.inject({ method: 'GET', url: '/findings', headers });
      if (roleLevel === 'developer') {
        expect(list.statusCode, list.body).toBe(200);
      } else {
        expect(list.statusCode, list.body).toBe(403);
        expect(list.json()).toEqual({
          code: 'permission.denied',
          message: 'Developer role or higher is required to open the Finding list',
          detail: { reason: 'role_required', minimum_role: 'developer' },
        });
      }
    },
  );

  async function isPendingInMine(id: string, cookie: string): Promise<boolean> {
    const response = await app.inject({
      method: 'GET',
      url: '/permission-requests/mine',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      requests: Array<{ id: string; status: string }>;
    }>();
    return body.requests.some((request) => request.id === id && request.status === 'pending');
  }

  async function insertAdmin(
    externalId: string,
  ): Promise<{ id: string; externalId: string; cookie: string }> {
    const result = await db.pool.query<{ id: string }>(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
       values ($1, $2, $3, 'Self approval admin', 'admin', 'internal_member') returning id`,
      [WORKSPACE_ID, externalId, `${externalId}@example.test`],
    );
    const id = result.rows[0]?.id ?? '';
    if (!id) throw new Error('self approval admin seed failed');
    return { id, externalId, cookie: await loginAs(app, externalId) };
  }

  async function patchWorkspaceSettings(payload: Record<string, unknown>) {
    return app.inject({
      method: 'PATCH',
      url: '/workspace/settings',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'content-type': 'application/json',
      },
      payload,
    });
  }

  it('approve mints workspace and managed-system grants consumed by check-service', async () => {
    const workspaceRequest = await seedRequest({ capability: 'survey.export' });
    expect(
      (await decide(workspaceRequest, 'approve', { reason: 'approved export' })).statusCode,
    ).toBe(200);
    const check = createCheckService({ db: db.db });
    expect(
      await check.checkCapability(
        {
          actor_id: requesterId,
          workspace_id: WORKSPACE_ID,
          role_level: 'developer',
        },
        'survey.export',
        { workspace_id: WORKSPACE_ID },
      ),
    ).toMatchObject({ allow: true, via: 'direct_grant' });
    const approvalAudit = await migrateDb.pool.query<{ count: string }>(
      `select count(*) from core.audit_log where subject_id = $1 and event_type = 'permission_approved'`,
      [workspaceRequest],
    );
    expect(Number(approvalAudit.rows[0]?.count)).toBe(1);

    const managedSystem = await db.pool.query<{ id: string }>(
      `insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, 'Decision Test MS') returning id`,
      [WORKSPACE_ID, `perm-decision-${randomUUID()}`],
    );
    const msId = managedSystem.rows[0]?.id ?? '';
    const scopedRequest = await seedRequest({
      managedSystemId: msId,
      capability: 'finding.read',
    });
    expect((await decide(scopedRequest, 'approve', {})).statusCode).toBe(200);
    expect(
      await check.checkCapability(
        {
          actor_id: requesterId,
          workspace_id: WORKSPACE_ID,
          role_level: 'developer',
        },
        'finding.read',
        { workspace_id: WORKSPACE_ID, managed_system_id: msId },
      ),
    ).toMatchObject({ allow: true, via: 'managed_system_scope' });
  });

  // Relative to the run so the cases never age into the past-expiration (422) branch.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const REQUESTED_EXPIRATION = new Date(Date.now() + 90 * DAY_MS).toISOString();
  const CHANGED_EXPIRATION = new Date(Date.now() + 120 * DAY_MS).toISOString();

  it.each([
    {
      label: 'keeps the requested expiration when the body omits expiration',
      body: {},
      requestedExpiration: REQUESTED_EXPIRATION,
      grantedExpiration: REQUESTED_EXPIRATION,
    },
    {
      label: 'uses the changed expiration on the grant',
      body: { expiration: CHANGED_EXPIRATION },
      requestedExpiration: REQUESTED_EXPIRATION,
      grantedExpiration: CHANGED_EXPIRATION,
    },
    {
      label: 'clears the grant expiration when the body sends null',
      body: { expiration: null },
      requestedExpiration: REQUESTED_EXPIRATION,
      grantedExpiration: null,
    },
  ])(
    'approval $label and audits both expiration values',
    async ({ body, requestedExpiration, grantedExpiration }) => {
      const request = await seedRequestWithExpiration(requestedExpiration);
      const response = await decide(request, 'approve', body);
      expect(response.statusCode).toBe(200);

      const { grant_id: grantId } = response.json<{ grant_id: string }>();
      const grant = await db.pool.query<{ expires_at: Date | null }>(
        'select expires_at from permission.permission_grants where id = $1',
        [grantId],
      );
      expect(grant.rows[0]?.expires_at?.toISOString() ?? null).toBe(grantedExpiration);
      const audit = await migrateDb.pool.query<{
        detail: { requested_expiration: string | null; granted_expiration: string | null };
      }>(
        `select detail from core.audit_log where subject_id = $1 and event_type = 'permission_approved'`,
        [request],
      );
      expect(audit.rows[0]?.detail).toMatchObject({
        requested_expiration: requestedExpiration,
        granted_expiration: grantedExpiration,
      });
    },
  );

  it('returns a field validation error for an explicitly past approval expiration', async () => {
    const request = await seedRequest();
    const response = await decide(request, 'approve', { expiration: '2000-01-01T00:00:00.000Z' });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['expiration'] }] },
    });
    expect(await requestStatus(request)).toBe('pending');
  });

  it('deny overrides an existing grant, transitions rejected, and is audited once', async () => {
    const id = await seedRequest();
    await db.pool.query(
      `insert into permission.permission_grants
        (workspace_id, actor_id, capability, granted_by_actor_id) values ($1, $2, 'voc.read', $3)`,
      [WORKSPACE_ID, requesterId, adminId],
    );
    const response = await decide(
      id,
      'deny',
      { reason: 'Access explicitly denied.' },
      adminCookie,
      randomUUID(),
    );
    expect(response.statusCode).toBe(200);
    expect(await requestStatus(id)).toBe('rejected');
    const decision = await createCheckService({ db: db.db }).checkCapability(
      {
        actor_id: requesterId,
        workspace_id: WORKSPACE_ID,
        role_level: 'developer',
      },
      'voc.read',
      { workspace_id: WORKSPACE_ID, managed_system_id: defaultSystemId },
    );
    expect(decision).toMatchObject({ allow: false, reason: 'explicit_deny' });
    const audit = await migrateDb.pool.query<{ count: string }>(
      `select count(*) from core.audit_log where subject_id = $1 and event_type = 'permission_denied'`,
      [id],
    );
    expect(Number(audit.rows[0]?.count)).toBe(1);
  });

  it('reject and need-more-info only transition the request and mint no grant', async () => {
    const rejected = await seedRequest();
    const moreInfo = await seedRequest({ capability: 'finding.read' });
    expect((await decide(rejected, 'reject', { reason: 'Not justified.' })).statusCode).toBe(200);
    expect(
      (
        await decide(moreInfo, 'need-more-info', {
          note: 'Please provide scope.',
        })
      ).statusCode,
    ).toBe(200);
    expect(await requestStatus(rejected)).toBe('rejected');
    expect(await requestStatus(moreInfo)).toBe('needs_more_info');
    const grants = await db.pool.query<{ count: string }>(
      `select count(*) from permission.permission_grants where actor_id = $1 and capability in ('voc.read', 'finding.read')`,
      [requesterId],
    );
    expect(Number(grants.rows[0]?.count)).toBe(0);
    const audit = await migrateDb.pool.query<{ event_type: string; count: string }>(
      `select event_type, count(*) from core.audit_log
        where subject_id in ($1, $2)
        group by event_type`,
      [rejected, moreInfo],
    );
    expect(audit.rows).toEqual(
      expect.arrayContaining([
        { event_type: 'permission_rejected', count: '1' },
        { event_type: 'permission_needs_more_info', count: '1' },
      ]),
    );
    expect(notifications.jobs).toMatchObject([
      expect.objectContaining({
        workspace_id: WORKSPACE_ID,
        actor_id: requesterId,
        event_type: 'permission_request.decided',
        subject_id: rejected,
        summary: '권한 요청이 반려되었습니다.',
        detail: { permission_request_id: rejected, actor_id: adminId, status: 'rejected' },
        correlation_id: expect.any(String),
      }),
    ]);
  });

  it.each([
    ['approve', 'approved', '권한 요청이 승인되었습니다.'],
    ['reject', 'rejected', '권한 요청이 반려되었습니다.'],
    ['deny', 'rejected', '권한 요청이 반려되었습니다.'],
  ] as const)(
    'notifies the requester for permission %s with outcome %s',
    async (action, outcome, summary) => {
      const requestId = await seedRequest();
      const response = await decide(
        requestId,
        action,
        action === 'approve' ? {} : { reason: 'Not justified.' },
        adminCookie,
        action === 'deny' ? randomUUID() : undefined,
      );

      expect(response.statusCode).toBe(200);
      expect(notifications.jobs).toEqual([
        expect.objectContaining({
          workspace_id: WORKSPACE_ID,
          actor_id: requesterId,
          event_type: 'permission_request.decided',
          subject_type: 'permission_request',
          subject_id: requestId,
          summary,
          detail: { permission_request_id: requestId, actor_id: adminId, status: outcome },
          correlation_id: expect.any(String),
        }),
      ]);
      expect(response.json<{ status: string }>().status).toBe(outcome);
    },
  );

  it('keeps needs-more-info active, records cancellation as withdrawal and approval replay once', async () => {
    const request = await seedRequest();
    const requesterCookie = await loginAs(app, requesterExternalId);
    const history = () =>
      db.pool.query(
        'SELECT occurrence,outcome,evidence FROM dashboard.recovery_history WHERE workspace_id=$1::uuid AND recovery_item_id=$2',
        [WORKSPACE_ID, recoveryIdentity('permission-requests-pending', request)],
      );
    expect((await decide(request, 'need-more-info', { note: 'Explain the work' })).statusCode).toBe(
      200,
    );
    expect((await history()).rows).toEqual([]);
    const more = await app.inject({
      method: 'POST',
      url: `/permission-requests/${request}/submit-more-info`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${requesterCookie}`,
        'idempotency-key': randomUUID(),
      },
      payload: { expected_revision: 2, reason: 'More context' },
    });
    expect(more.statusCode).toBe(200);
    expect((await history()).rows).toEqual([]);
    const cancelled = await app.inject({
      method: 'POST',
      url: `/permission-requests/${request}/cancel`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${requesterCookie}`,
        'idempotency-key': randomUUID(),
      },
      payload: { expected_revision: 3 },
    });
    expect(cancelled.statusCode).toBe(200);
    expect((await history()).rows).toEqual([
      { occurrence: 1, outcome: 'withdrawn', evidence: 'command' },
    ]);
    const approved = await seedRequest();
    const key = randomUUID();
    const first = await decide(approved, 'approve', {}, adminCookie, key);
    expect(first.statusCode).toBe(200);
    expect(JSON.parse((await decide(approved, 'approve', {}, adminCookie, key)).body)).toEqual(
      JSON.parse(first.body),
    );
    const resolved = await db.pool.query(
      'SELECT occurrence,outcome FROM dashboard.recovery_history WHERE workspace_id=$1::uuid AND recovery_item_id=$2',
      [WORKSPACE_ID, recoveryIdentity('permission-requests-pending', approved)],
    );
    expect(resolved.rows).toEqual([{ occurrence: 1, outcome: 'resolved' }]);
  });

  it('rolls back permission approval and audit after successful notification enqueue', async () => {
    const requestId = await seedRequest();
    const response = await rollbackApp.inject({
      method: 'POST',
      url: `/permissions/requests/${requestId}/approve`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'content-type': 'application/json',
      },
      payload: { expected_revision: 1 },
    });

    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect(response.statusCode).toBeLessThan(600);
    expect(failAfterEnqueue.attemptedPayloads).toHaveLength(1);
    const [payload] = failAfterEnqueue.attemptedPayloads;
    if (!payload) throw new Error('notification enqueue payload missing');
    expect(payload).toMatchObject({
      actor_id: requesterId,
      event_type: 'permission_request.decided',
      subject_id: requestId,
    });

    const projection = await db.pool.query(
      'SELECT occurrence FROM dashboard.recovery_identities WHERE workspace_id=$1::uuid AND recovery_item_id=$2',
      [WORKSPACE_ID, recoveryIdentity('permission-requests-pending', requestId)],
    );
    expect(projection.rows).toEqual([]);
    const history = await db.pool.query(
      'SELECT occurrence FROM dashboard.recovery_history WHERE workspace_id=$1::uuid AND recovery_item_id=$2',
      [WORKSPACE_ID, recoveryIdentity('permission-requests-pending', requestId)],
    );
    expect(history.rows).toEqual([]);
    expect(await requestStatus(requestId)).toBe('pending');
    const audits = await migrateDb.pool.query(
      `select 1 from core.audit_log
        where workspace_id = $1 and event_type = 'permission_approved' and subject_id = $2`,
      [WORKSPACE_ID, requestId],
    );
    expect(audits.rowCount).toBe(0);
    const jobs = await migrateDb.pool.query(
      `select 1 from pgboss.job
        where name = $1 and data ->> 'correlation_id' = $2`,
      [NOTIFICATION_DISPATCH_QUEUE, payload.correlation_id],
    );
    expect(jobs.rowCount).toBe(0);
  });

  it('denies only the managed-system scope requested', async () => {
    const systems = await Promise.all(
      ['A', 'B'].map(async (name) => {
        const result = await db.pool.query<{ id: string }>(
          `insert into core.managed_systems (workspace_id, slug, name)
           values ($1, $2, $3) returning id`,
          [WORKSPACE_ID, `deny-scope-${name}-${randomUUID()}`, `Deny Scope ${name}`],
        );
        return result.rows[0]?.id ?? '';
      }),
    );
    const [msA, msB] = systems;
    if (!msA || !msB) throw new Error('managed systems missing');
    const denied = await seedRequest({
      capability: 'finding.read',
      managedSystemId: msA,
    });
    expect((await decide(denied, 'deny', { reason: 'Denied for A.' })).statusCode).toBe(200);
    const granted = await seedRequest({
      capability: 'finding.read',
      managedSystemId: msB,
    });
    expect((await decide(granted, 'approve', {})).statusCode).toBe(200);
    const check = createCheckService({ db: db.db });
    const actor = {
      actor_id: requesterId,
      workspace_id: WORKSPACE_ID,
      role_level: 'developer' as const,
    };
    await expect(
      check.checkCapability(actor, 'finding.read', {
        workspace_id: WORKSPACE_ID,
        managed_system_id: msA,
      }),
    ).resolves.toMatchObject({ allow: false, reason: 'explicit_deny' });
    await expect(
      check.checkCapability(actor, 'finding.read', {
        workspace_id: WORKSPACE_ID,
        managed_system_id: msB,
      }),
    ).resolves.toMatchObject({ allow: true, via: 'managed_system_scope' });
  });

  it('requires admin for every decision route and review list status filter', async () => {
    const developerCookie = await loginAs(app, requesterExternalId);
    for (const action of ['approve', 'reject', 'need-more-info', 'deny'] as const) {
      const id = await seedRequest({
        capability:
          action === 'approve'
            ? 'voc.read'
            : action === 'reject'
              ? 'finding.read'
              : action === 'need-more-info'
                ? 'finding.manage'
                : 'workspace.read',
      });
      const payload =
        action === 'need-more-info' ? { note: 'n' } : action === 'approve' ? {} : { reason: 'r' };
      expect((await decide(id, action, payload, developerCookie)).statusCode).toBe(403);
    }
    const list = await app.inject({
      method: 'GET',
      url: '/permissions/requests?status=approved',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${developerCookie}` },
    });
    expect(list.statusCode).toBe(403);
  });

  it('returns stale-write for a second decision', async () => {
    const approved = await seedRequest();
    expect((await decide(approved, 'approve', {})).statusCode).toBe(200);
    const stale = await decide(approved, 'reject', { reason: 'late' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('conflict.stale_write');
    expect(notifications.jobs).toHaveLength(1);
  });

  it('returns the specific duplicate-grant conflict', async () => {
    const first = await seedRequest();
    expect((await decide(first, 'approve', {})).statusCode).toBe(200);
    const duplicate = await seedRequest();
    expect((await decide(duplicate, 'approve', {})).statusCode).toBe(409);
    expect((await decide(duplicate, 'approve', {})).json().code).toBe(
      'conflict.capability_already_granted',
    );
    expect(notifications.jobs).toHaveLength(1);
  });

  it('returns the specific duplicate-deny conflict', async () => {
    const first = await seedRequest();
    expect((await decide(first, 'deny', { reason: 'First deny.' })).statusCode).toBe(200);
    const duplicate = await seedRequest();
    const response = await decide(duplicate, 'deny', {
      reason: 'Duplicate deny.',
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('conflict.capability_already_denied');
  });

  it('replays an idempotent approval without a second grant', async () => {
    const keyed = await seedRequest({ capability: 'finding.manage' });
    const key = randomUUID();
    const first = await decide(keyed, 'approve', {}, adminCookie, key);
    const replay = await decide(keyed, 'approve', {}, adminCookie, key);
    expect(replay.json()).toEqual(first.json());
    expect(notifications.jobs).toHaveLength(1);
    const grantCount = await db.pool.query<{ count: string }>(
      `select count(*) from permission.permission_grants where actor_id = $1 and capability = 'finding.manage'`,
      [requesterId],
    );
    expect(Number(grantCount.rows[0]?.count)).toBe(1);
  });

  it.each([
    ['reject', 'finding.read', { reason: '' }],
    ['deny', 'finding.manage', { reason: '' }],
    ['need-more-info', 'workspace.read', { note: '' }],
  ] as const)('requires a reason for %s', async (action, capability, payload) => {
    const response = await decide(await seedRequest({ capability }), action, payload);
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe('validation.failed');
  });

  it('requires a reason for sensitive approval but not non-sensitive approval', async () => {
    const sensitive = await seedRequest({ capability: 'workspace.admin' });
    const sensitiveResponse = await decide(sensitive, 'approve', {});
    expect(sensitiveResponse.statusCode).toBe(422);
    expect(sensitiveResponse.json().code).toBe('validation.sensitive_reason_required');
    const nonSensitive = await seedRequest({ capability: 'workspace.read' });
    expect((await decide(nonSensitive, 'approve', {})).statusCode).toBe(200);
  });

  it('allows a self-approval with its envelope, audits it, and mints an effective grant by default', async () => {
    await migrateDb.pool.query('delete from core.workspace_settings where workspace_id = $1', [
      WORKSPACE_ID,
    ]);
    const settingsRow = await db.pool.query(
      'select 1 from core.workspace_settings where workspace_id = $1',
      [WORKSPACE_ID],
    );
    expect(settingsRow.rowCount).toBe(0);
    const self = await insertAdmin(`perm-self-allowed-${randomUUID()}`);
    const request = await seedRequest({
      requesterActorId: self.id,
      capability: 'workspace.read',
    });
    const envelope = {
      policy_citation: 'POL-196 section 1',
      peer_reviewer_absence: 'No peer reviewer is available for this workspace.',
    };

    const response = await decide(request, 'approve', { self_approval: envelope }, self.cookie);
    expect(response.statusCode).toBe(200);
    expect(await requestStatus(request)).toBe('approved');
    const audit = await migrateDb.pool.query<{ detail: unknown }>(
      `select detail from core.audit_log where subject_id = $1 and event_type = 'permission_approved'`,
      [request],
    );
    expect(audit.rows).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ self_approval: envelope }) }),
    ]);
    await db.pool.query("update core.actors set role_level = 'developer' where id = $1", [self.id]);
    const developerCookie = await loginAs(app, self.externalId);
    expect(developerCookie).toBeTruthy();
    expect(
      await createCheckService({ db: db.db }).checkCapability(
        {
          actor_id: self.id,
          workspace_id: WORKSPACE_ID,
          role_level: 'developer',
        },
        'workspace.read',
        { workspace_id: WORKSPACE_ID },
      ),
    ).toMatchObject({ allow: true, via: 'direct_grant' });
  });

  it('rejects a self-approval missing its envelope and leaves the request pending', async () => {
    const self = await insertAdmin(`perm-self-missing-${randomUUID()}`);
    const request = await seedRequest({ requesterActorId: self.id });
    const response = await decide(request, 'approve', {}, self.cookie);
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.statusCode).toBeLessThan(500);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['self_approval'] }] },
    });
    expect(await isPendingInMine(request, self.cookie)).toBe(true);
  });

  it('forbids self-approval by policy but lets a separate admin approve without an envelope', async ({ onTestFinished }) => {
    const { rows: [previous] } = await migrateDb.pool.query<{
      permission_self_approval: PermissionSelfApproval;
      updated_at: Date;
    }>('select permission_self_approval, updated_at from core.workspace_settings where workspace_id = $1', [WORKSPACE_ID]);
    onTestFinished(async () => {
      // The workspace is shared with suites that exercise the default self-grant policy.
      if (previous) {
        await migrateDb.pool.query(
          'update core.workspace_settings set permission_self_approval = $2, updated_at = $3 where workspace_id = $1',
          [WORKSPACE_ID, previous.permission_self_approval satisfies PermissionSelfApproval, previous.updated_at],
        );
      } else {
        await migrateDb.pool.query('delete from core.workspace_settings where workspace_id = $1', [WORKSPACE_ID]);
      }
    });
    expect(
      (await patchWorkspaceSettings({ permission_self_approval: 'forbidden' })).statusCode,
    ).toBe(200);
    const self = await insertAdmin(`perm-self-forbidden-${randomUUID()}`);
    const request = await seedRequest({
      requesterActorId: self.id,
      capability: 'workspace.read',
    });
    const denied = await decide(
      request,
      'approve',
      {
        self_approval: {
          policy_citation: 'POL-196 section 2',
          peer_reviewer_absence: 'No peer reviewer is available.',
        },
      },
      self.cookie,
    );
    expect(denied.statusCode).toBeGreaterThanOrEqual(400);
    expect(denied.statusCode).toBeLessThan(500);
    expect(denied.json()).toMatchObject({ code: 'permission.denied' });
    expect(await isPendingInMine(request, self.cookie)).toBe(true);
    expect((await decide(request, 'approve', {}, adminCookie)).statusCode).toBe(200);
  });

  it('rejects a self-approval envelope from a non-self approver', async () => {
    const request = await seedRequest();
    const response = await decide(request, 'approve', {
      self_approval: {
        policy_citation: 'POL-196 section 3',
        peer_reviewer_absence: 'Not applicable.',
      },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.statusCode).toBeLessThan(500);
    expect(response.json()).toMatchObject({ code: 'validation.failed' });
    const requesterCookie = await loginAs(app, requesterExternalId);
    expect(await isPendingInMine(request, requesterCookie)).toBe(true);
  });

  // ── Issue #404: validation 422 normalization + sensitive rate tier ──────

  it.each([
    [
      'AC-1 returns 422 with field detail for a bogus status filter (legacy list)',
      '/permission-requests',
    ],
    [
      'AC-1 returns 422 with field detail for a bogus status filter (console list)',
      '/permissions/requests',
    ],
  ] as const)('%s', async (_title, url) => {
    const response = await app.inject({
      method: 'GET',
      url: `${url}?status=bogus`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      message: 'invalid query parameters',
    });
    const fields = response.json<{ detail: { fields: Array<{ path: unknown[] }> } }>().detail
      .fields;
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.some((field) => field.path.includes('status'))).toBe(true);
  });

  it('AC-2 returns 422 with field detail for a schema-violating decision body', async () => {
    const id = await seedRequest();
    const response = await decide(id, 'approve', { self_approval: 'not-an-object' });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.failed' });
    const fields = response.json<{ detail: { fields: Array<{ path: unknown[] }> } }>().detail
      .fields;
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.some((field) => field.path.includes('self_approval'))).toBe(true);
  });

  it('AC-3 rate-limits decision routes on the sensitive tier (5/min)', async () => {
    const approver = await insertAdmin(`perm-self-rate404-${randomUUID()}`);
    const requester = await insertDevActor(db, WORKSPACE_ID, `perm-decision-${randomUUID()}`);
    const capabilities = [
      'workspace.read',
      'voc.read',
      'finding.read',
      'finding.manage',
      'survey.read',
      'survey.manage',
    ] as const;
    const ids = await Promise.all(
      capabilities.map((capability) => seedRequest({ capability, requesterActorId: requester.id })),
    );
    for (const id of ids.slice(0, 5)) {
      expect((await decide(id, 'approve', {}, approver.cookie)).statusCode).toBe(200);
    }
    const sixth = await decide(ids[5] ?? '', 'approve', {}, approver.cookie);
    expect(sixth.statusCode).toBe(429);
    const rateRow = await db.pool.query<{ counter: string }>(
      `select counter from core.rate_limits where route_group = 'sensitive' and key = $1`,
      [`${WORKSPACE_ID}:${approver.id}`],
    );
    expect(rateRow.rows).toHaveLength(1);
    expect(Number(rateRow.rows[0]?.counter)).toBe(6);
  });

  it('AC-4 keeps the mutation tier (10/min) on permission request creation', async () => {
    const requesterCookie = await loginAs(app, requesterExternalId);
    const capabilities = [
      'workspace.read',
      'voc.read',
      'finding.read',
      'finding.manage',
      'survey.read',
      'survey.manage',
      'survey.export',
      'voc.triage',
      'workspace.admin',
      'task_request.self_approve',
      'survey.read_personal_responses',
    ] as const;
    let sixthStatus = -1;
    for (const [index, capability] of capabilities.entries()) {
      const response = await app.inject({
        method: 'POST',
        url: '/permission-requests',
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${requesterCookie}`,
          'content-type': 'application/json',
        },
        payload: {
          requested_capability: capability,
          reason: `AC-4 ${capability}`,
        },
      });
      if (index === 5) sixthStatus = response.statusCode;
      if (index === 10) expect(response.statusCode).toBe(429);
    }
    expect(sixthStatus).not.toBe(429);
  });

  it('returns not-found for an unknown request', async () => {
    const response = await decide(randomUUID(), 'approve', {});
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('not_found.record');
  });
  it('narrows supported workspace export scope and retains requested/granted values', async () => {
    const id = await seedRequest({ capability: 'survey.export' });
    const response = await decide(id, 'approve', {
      reason: 'minimum useful access',
      granted_managed_system_id: defaultSystemId,
      expiration: CHANGED_EXPIRATION,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      revision: 2,
      updated_at: expect.any(String),
      requested_managed_system_id: null,
      granted_managed_system_id: defaultSystemId,
      requested_expiration: null,
      granted_expiration: CHANGED_EXPIRATION,
    });
    const request = await db.pool.query(
      'select requested_managed_system_id, requested_expiration from permission.permission_requests where id = $1',
      [id],
    );
    expect(request.rows[0]).toEqual({
      requested_managed_system_id: null,
      requested_expiration: null,
    });
    const audit = await migrateDb.pool.query(
      'select detail from core.audit_log where subject_id = $1 and event_type = $2',
      [id, 'permission_approved'],
    );
    expect(audit.rows[0]?.detail).toMatchObject({
      previous_revision: 1,
      revision: 2,
      requested_managed_system_id: null,
      granted_managed_system_id: defaultSystemId,
      requested_expiration: null,
      granted_expiration: CHANGED_EXPIRATION,
    });
    const grant = await db.pool.query(
      'select managed_system_id, expires_at from permission.permission_grants where id = $1',
      [response.json().grant_id],
    );
    expect(grant.rows[0]).toEqual({
      managed_system_id: defaultSystemId,
      expires_at: new Date(CHANGED_EXPIRATION),
    });
  });

  it.each(['sibling', 'widen', 'archived', 'unknown', 'workspace-only'] as const)(
    'rejects %s approval scope with no partial writes',
    async (kind) => {
      const requestedSystem = ['workspace-only', 'archived', 'unknown'].includes(kind)
        ? null
        : defaultSystemId;
      const id = await seedRequest({
        capability:
          kind === 'workspace-only'
            ? 'workspace.read'
            : ['archived', 'unknown'].includes(kind)
              ? 'survey.export'
              : 'voc.read',
        managedSystemId: requestedSystem,
      });
      let candidate: string | null = kind === 'widen' ? null : randomUUID();
      if (kind === 'sibling' || kind === 'archived') {
        const system = await db.pool.query<{ id: string }>(
          'insert into core.managed_systems (workspace_id, slug, name, archived_at) values ($1, $2, $2, $3) returning id',
          [WORKSPACE_ID, `perm-decision-${randomUUID()}`, kind === 'archived' ? new Date() : null],
        );
        candidate = system.rows[0]?.id ?? '';
      }
      if (kind === 'workspace-only') candidate = defaultSystemId;
      const before = await db.pool.query(
        'select * from permission.permission_requests where id = $1',
        [id],
      );
      const grants = await db.pool.query(
        'select * from permission.permission_grants where actor_id = $1',
        [requesterId],
      );
      const result = await decide(
        id,
        'approve',
        { reason: 'review reason', granted_managed_system_id: candidate },
        adminCookie,
        randomUUID(),
      );
      expect(result.statusCode).toBe(422);
      expect(result.json()).toMatchObject({
        code: 'validation.failed',
        detail: { fields: [{ path: ['granted_managed_system_id'], code: 'custom' }] },
      });
      expect(
        (await db.pool.query('select * from permission.permission_requests where id = $1', [id]))
          .rows,
      ).toEqual(before.rows);
      expect(
        (
          await db.pool.query('select * from permission.permission_grants where actor_id = $1', [
            requesterId,
          ])
        ).rows,
      ).toEqual(grants.rows);
      expect(
        (await migrateDb.pool.query('select id from core.audit_log where subject_id = $1', [id]))
          .rowCount,
      ).toBe(0);
    },
  );

  it('rejects an elapsed requested expiration when approval keeps it', async () => {
    const id = await seedRequestWithExpiration('2020-01-01T00:00:00.000Z');
    const result = await decide(id, 'approve', {});
    expect(result.statusCode).toBe(422);
    expect(result.json()).toMatchObject({
      detail: { fields: [{ path: ['expiration'], code: 'custom' }] },
    });
    expect(await requestStatus(id)).toBe('pending');
    expect((await decide(id, 'approve', { expiration: null })).statusCode).toBe(200);
  });

  function directGrant(payload: Record<string, unknown> = {}, key?: string, cookie = adminCookie) {
    return app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      payload: {
        actor_id: requesterId,
        capability: 'survey.export',
        managed_system_id: defaultSystemId,
        reason: 'Approved direct access',
        ...payload,
      },
    });
  }

  it('direct grant is immediately effective on an existing session and replays once without notification', async () => {
    const cookie = await loginAs(app, requesterExternalId);
    const key = randomUUID();
    const first = await directGrant({}, key);
    expect(first.statusCode).toBe(201);
    const item = first.json();
    expect(item).toMatchObject({
      actor_id: requesterId,
      capability: 'survey.export',
      managed_system_id: defaultSystemId,
      granted_by_actor_id: adminId,
      expires_at: null,
    });
    expect((await directGrant({}, key)).json()).toEqual(item);
    const check = await app.inject({
      method: 'GET',
      url: `/me/permissions/check?capability=survey.export&managed_system_id=${defaultSystemId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(check.json()).toMatchObject({ decision: { allow: true, grant_id: item.id } });
    const audit = await migrateDb.pool.query(
      'select event_type, subject_type, detail from core.audit_log where subject_id = $1',
      [item.id],
    );
    expect(audit.rows).toEqual([
      {
        event_type: 'permission_granted',
        subject_type: 'permission_grant',
        detail: {
          grant_id: item.id,
          grantee_actor_id: requesterId,
          capability: 'survey.export',
          managed_system_id: defaultSystemId,
          reason: 'Approved direct access',
          expires_at: null,
          mode: 'create',
        },
      },
    ]);
    expect(notifications.jobs).toHaveLength(0);
    expect((await directGrant({ reason: 'Different intent' }, key)).json()).toMatchObject({
      code: 'conflict.idempotency_key_reuse',
    });
    expect((await directGrant()).json()).toMatchObject({
      code: 'conflict.capability_already_granted',
    });
  });

  // #1806: a system Actor is a valid direct-grant recipient; the admin path,
  // audit envelope and grant-options behave exactly as for a human recipient.
  it('direct grant to a system Actor recipient is audited and listed in grant-options', async () => {
    const system = await insertActorRow(db, {
      workspaceId: WORKSPACE_ID,
      externalId: `perm-decision-sys-${randomUUID()}`,
      displayName: 'Decision system actor',
      roleLevel: 'user',
      actorType: 'system',
    });
    const grant = await app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
        'idempotency-key': randomUUID(),
      },
      payload: {
        actor_id: system.id,
        capability: 'validation.catalog.report',
        reason: `${TEST_REASON} system recipient`,
      },
    });
    expect(grant.statusCode).toBe(201);
    expect(grant.json()).toMatchObject({
      actor_id: system.id,
      capability: 'validation.catalog.report',
      managed_system_id: null,
      granted_by_actor_id: adminId,
      expires_at: null,
    });
    const audit = await migrateDb.pool.query(
      'select event_type, subject_type from core.audit_log where subject_id = $1',
      [grant.json().id],
    );
    expect(audit.rows).toEqual([
      { event_type: 'permission_granted', subject_type: 'permission_grant' },
    ]);
    const options = await app.inject({
      method: 'GET',
      url: `/permissions/grant-options?actor_id=${system.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(options.statusCode).toBe(200);
    expect(options.json().recipient).toMatchObject({
      id: system.id,
      display_name: 'Decision system actor',
    });
    expect(options.json().candidates).toContainEqual({
      capability: 'validation.catalog.report',
      managed_system_id: null,
      governance_required: false,
      preflight: { state: 'available' },
    });
  });

  it.each([
    { reason: ' ' },
    { expires_at: '2020-01-01T00:00:00.000Z' },
    { managed_system_id: randomUUID() },
    { capability: 'workspace.admin', managed_system_id: randomUUID() },
    { self_approval: { policy_citation: 'Policy', peer_reviewer_absence: 'None' } },
    { object_id: randomUUID() },
  ])('invalid direct grant leaves no grants or audit: %j', async (body) => {
    expect((await directGrant(body)).statusCode).toBe(422);
    expect(
      (
        await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
          requesterId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await migrateDb.pool.query(
          "select id from core.audit_log where event_type = 'permission_granted' and detail->>'grantee_actor_id' = $1",
          [requesterId],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('unknown recipient is 404 and an ordinary requester cannot grant', async () => {
    expect((await directGrant({ actor_id: randomUUID() })).statusCode).toBe(404);
    const cookie = await loginAs(app, requesterExternalId);
    expect((await directGrant({}, undefined, cookie)).statusCode).toBe(403);
  });

  it('matching open ask wins over deny and both provide safe explicit destinations', async () => {
    const requestId = await seedRequest({
      capability: 'survey.export',
      managedSystemId: defaultSystemId,
    });
    const deny = await db.pool.query<{ id: string }>(
      `insert into permission.permission_denies (workspace_id, actor_id, capability, reason, created_by_actor_id)
       values ($1, $2, 'survey.export', 'Hold', $3) returning id`,
      [WORKSPACE_ID, requesterId, adminId],
    );
    const conflict = await directGrant();
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      code: 'conflict.permission_request_duplicate',
      detail: {
        request_id: requestId,
        review_route: `/admin/permissions/requests?selected=${requestId}`,
      },
    });
    await db.pool.query(
      "update permission.permission_requests set status = 'cancelled' where id = $1",
      [requestId],
    );
    const denied = await directGrant();
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({
      code: 'conflict.capability_already_denied',
      detail: {
        deny_ids: [deny.rows[0]?.id],
        lift_route: `/admin/permissions/grants?tab=denies&selected=${deny.rows[0]?.id}`,
      },
    });
    expect(
      (
        await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
          requesterId,
        ])
      ).rowCount,
    ).toBe(0);
  });

  it.each(['direct', 'approve'] as const)(
    'expired %s reissue preserves predecessor and rejects old revoke',
    async (mode) => {
      const old = await db.pool.query<{ id: string }>(
        `insert into permission.permission_grants
       (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id, expires_at, sensitive_reason)
       values ($1, $2, 'survey.export', $3, $4, '2020-01-01', 'Original grant') returning id`,
        [WORKSPACE_ID, requesterId, defaultSystemId, adminId],
      );
      const oldId = old.rows[0]?.id;
      const before = (
        await db.pool.query('select * from permission.permission_grants where id = $1', [oldId])
      ).rows[0];
      const requestId =
        mode === 'approve'
          ? await seedRequest({ capability: 'survey.export', managedSystemId: defaultSystemId })
          : null;
      const response = requestId
        ? await decide(requestId, 'approve', { reason: 'Approved replacement' })
        : await directGrant();
      expect(response.statusCode).toBe(mode === 'approve' ? 200 : 201);
      const newId = mode === 'approve' ? response.json().grant_id : response.json().id;
      expect(newId).not.toBe(oldId);
      const after = (
        await db.pool.query('select * from permission.permission_grants where id = $1', [oldId])
      ).rows[0];
      expect(after).toEqual({ ...before, superseded_at: expect.any(Date) });
      const audit = await migrateDb.pool.query(
        'select detail from core.audit_log where subject_id = $1',
        [requestId ?? newId],
      );
      expect(audit.rows[0]?.detail).toMatchObject({ previous_grant_id: oldId, grant_id: newId });
      const cookie = await loginAs(app, requesterExternalId);
      const check = await app.inject({
        method: 'GET',
        url: `/me/permissions/check?capability=survey.export&managed_system_id=${defaultSystemId}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(check.json()).toMatchObject({ decision: { allow: true, grant_id: newId } });
      const scope = await app.inject({
        method: 'GET',
        url: '/me/permissions/scope?capability=survey.export',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(scope.json()).toEqual({
        scope: { kind: 'scoped', managed_system_ids: [defaultSystemId] },
      });
      const list = await app.inject({
        method: 'GET',
        url: '/permissions/grants',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(
        list.json().items.filter((item: { actor_id: string }) => item.actor_id === requesterId),
      ).toEqual([expect.objectContaining({ id: newId })]);
      if (requestId) {
        const detail = await app.inject({
          method: 'GET',
          url: `/permissions/requests/${requestId}`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json()).toMatchObject({
          revision: 2,
          allowed_actions: [],
          effective_access: {
            decision: { allow: true, grant_id: newId },
            expires_at: null,
            granted_managed_system_id: defaultSystemId,
          },
        });
        expect(detail.json().requester).not.toHaveProperty('email');
      }
      const revoke = await app.inject({
        method: 'POST',
        url: `/permissions/grants/${oldId}/revoke`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        payload: { reason: 'End access' },
      });
      expect(revoke.statusCode).toBe(409);
      expect(revoke.json().code).toBe('conflict.permission_not_active');
    },
  );

  it('grant options are gated, read-only and expose supported governance and advisory state without email', async () => {
    const before = await db.pool.query(
      'select * from permission.permission_grants where actor_id = $1',
      [requesterId],
    );
    const response = await app.inject({
      method: 'GET',
      url: `/permissions/grant-options?actor_id=${requesterId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().recipient).toEqual({
      id: requesterId,
      display_name: `Dev Read ${requesterExternalId.replace('mock-dev-read-', '')}`,
      role_level: 'developer',
    });
    expect(response.json().candidates).toContainEqual({
      capability: 'workspace.admin',
      managed_system_id: null,
      governance_required: true,
      preflight: { state: 'available' },
    });
    expect(response.json().candidates).not.toContainEqual(
      expect.objectContaining({
        capability: 'workspace.admin',
        managed_system_id: defaultSystemId,
      }),
    );
    expect(response.json().recipient).not.toHaveProperty('email');
    expect(
      (
        await db.pool.query('select * from permission.permission_grants where actor_id = $1', [
          requesterId,
        ])
      ).rows,
    ).toEqual(before.rows);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/permissions/grant-options',
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/permissions/grant-options?actor_id=${randomUUID()}`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        })
      ).statusCode,
    ).toBe(404);
    const cookie = await loginAs(app, requesterExternalId);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/permissions/grant-options?actor_id=${requesterId}`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('workspace administrative direct grant changes capability access without changing Role Level', async () => {
    const cookie = await loginAs(app, requesterExternalId);
    const response = await app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      payload: {
        actor_id: requesterId,
        capability: 'workspace.admin',
        reason: 'Governed administrative delegation',
      },
    });
    expect(response.statusCode).toBe(201);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/me/permissions/check?capability=workspace.admin',
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
        })
      ).json(),
    ).toMatchObject({ decision: { allow: true } });
    expect(
      (await db.pool.query('select role_level from core.actors where id = $1', [requesterId])).rows,
    ).toEqual([{ role_level: 'developer' }]);
    expect(
      (
        await db.pool.query(
          'select id from permission.permission_requests where requester_actor_id = $1',
          [requesterId],
        )
      ).rowCount,
    ).toBe(0);
    expect(notifications.jobs).toHaveLength(0);
  });

  it('self grants obey policy and require paired strict audit metadata', async () => {
    const saved = await db.pool.query<{ permission_self_approval: PermissionSelfApproval }>(
      'select * from core.workspace_settings where workspace_id = $1',
      [WORKSPACE_ID],
    );
    const self = await insertAdmin(`perm-self-direct-${randomUUID()}`);
    const body = {
      actor_id: self.id,
      self_approval: { policy_citation: 'POL-196', peer_reviewer_absence: 'No peer available' },
    };
    try {
      await migrateDb.pool.query(
        "update core.workspace_settings set permission_self_approval = 'forbidden' where workspace_id = $1",
        [WORKSPACE_ID],
      );
      expect((await directGrant(body, undefined, self.cookie)).statusCode).toBe(403);
      await migrateDb.pool.query(
        "update core.workspace_settings set permission_self_approval = 'allowed' where workspace_id = $1",
        [WORKSPACE_ID],
      );
      expect((await directGrant({ actor_id: self.id }, undefined, self.cookie)).statusCode).toBe(
        422,
      );
      const result = await directGrant(body, undefined, self.cookie);
      expect(result.statusCode).toBe(201);
      const audit = await migrateDb.pool.query(
        'select detail from core.audit_log where subject_id = $1',
        [result.json().id],
      );
      expect(audit.rows[0]?.detail).toMatchObject({
        self_grant: true,
        self_approval: body.self_approval,
      });
    } finally {
      await migrateDb.pool.query(
        'update core.workspace_settings set permission_self_approval = $2 where workspace_id = $1',
        [WORKSPACE_ID, (saved.rows[0]?.permission_self_approval ?? 'allowed') satisfies PermissionSelfApproval],
      );
    }
  });

  it('a deny on the submitting Admin gates a stored direct-grant replay', async () => {
    const submitter = await insertAdmin(`perm-self-replay-${randomUUID()}`);
    const key = randomUUID();
    expect((await directGrant({}, key, submitter.cookie)).statusCode).toBe(201);
    await db.pool.query(
      `insert into permission.permission_denies
      (workspace_id, actor_id, capability, reason, created_by_actor_id)
      values ($1, $2, 'workspace.admin', 'Policy hold', $3)`,
      [WORKSPACE_ID, submitter.id, adminId],
    );
    expect((await directGrant({}, key, submitter.cookie)).statusCode).toBe(403);
  });

  it.each(['direct', 'approve'] as const)(
    'audit failure rolls back %s replacement, predecessor and idempotency',
    async (mode) => {
      const old = await db.pool.query<{ id: string }>(
        `insert into permission.permission_grants
      (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id, expires_at)
      values ($1, $2, 'survey.export', $3, $4, '2020-01-01') returning id`,
        [WORKSPACE_ID, requesterId, defaultSystemId, adminId],
      );
      const oldId = old.rows[0]?.id;
      const before = (
        await db.pool.query('select * from permission.permission_grants where id = $1', [oldId])
      ).rows;
      const requestId =
        mode === 'approve'
          ? await seedRequest({ capability: 'survey.export', managedSystemId: defaultSystemId })
          : null;
      const key = randomUUID();
      // The test-only audit trigger fails only after BOTH writer effects are visible in its tx.
      await migrateDb.pool.query(`create function core.test_1085_audit_failure() returns trigger
      language plpgsql as $$ begin
        if NEW.event_type in ('permission_granted', 'permission_approved')
          and exists (select 1 from permission.permission_grants where id = '${oldId}'::uuid and superseded_at is not null)
          and exists (select 1 from permission.permission_grants where id = (NEW.detail->>'grant_id')::uuid and id <> '${oldId}'::uuid)
        then raise exception 'W-1085 injected audit failure after replacement'; end if;
        return NEW;
      end $$`);
      await migrateDb.pool.query(
        'create trigger test_1085_audit_failure before insert on core.audit_log for each row execute function core.test_1085_audit_failure()',
      );
      try {
        const result = requestId
          ? await decide(requestId, 'approve', { reason: 'Reissue' }, adminCookie, key)
          : await directGrant({}, key);
        expect(result.statusCode).toBe(500);
        expect(
          (
            await db.pool.query('select * from permission.permission_grants where actor_id = $1', [
              requesterId,
            ])
          ).rows,
        ).toEqual(before);
        expect(
          (
            await db.pool.query(
              'select key from core.idempotency_keys where actor_id = $1 and key = $2',
              [adminId, key],
            )
          ).rowCount,
        ).toBe(0);
        if (requestId) expect(await requestStatus(requestId)).toBe('pending');
        await expectRecipientAudits([]);
      } finally {
        await migrateDb.pool.query('drop trigger test_1085_audit_failure on core.audit_log');
        await migrateDb.pool.query('drop function core.test_1085_audit_failure()');
      }
      const retry = requestId
        ? await decide(requestId, 'approve', { reason: 'Reissue' }, adminCookie, key)
        : await directGrant({}, key);
      expect(retry.statusCode).toBe(requestId ? 200 : 201);
    },
  );

  async function expectRecipientAudits(events: string[]) {
    const audits = await migrateDb.pool.query<{ event_type: string }>(
      `select event_type from core.audit_log where actor_id = $1::uuid
       or detail->>'grantee_actor_id' = ($1::uuid)::text
       or detail->>'requester_actor_id' = ($1::uuid)::text order by event_type`,
      [requesterId],
    );
    expect(audits.rows.map((row) => row.event_type)).toEqual(events);
  }

  // Queue actual route transactions behind a real recipient lock, observing both
  // blocked transactions before release. FIFO lock wait establishes each ordering.
  async function overlap(
    first: () => ReturnType<typeof directGrant>,
    second: () => ReturnType<typeof directGrant>,
  ) {
    const blocker = await migrateDb.pool.connect();
    let firstRun: ReturnType<typeof directGrant> | undefined;
    let secondRun: ReturnType<typeof directGrant> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select id from core.actors where id = $1 for update', [requesterId]);
      const waitForBlocked = (count: number) =>
        vi.waitFor(
          async () => {
            const result = await db.pool.query<{
              count: number;
            }>(`select count(*)::int as count
          from pg_stat_activity where datname = current_database() and usename = 'platform_app'
          and wait_event_type = 'Lock' and query like '%"core"."actors"%' and query like '%for no key update%'`);
            expect(result.rows[0]?.count).toBe(count);
          },
          { timeout: 5000, interval: 10 },
        );
      firstRun = first();
      await waitForBlocked(1);
      secondRun = second();
      await waitForBlocked(2);
      await blocker.query('commit');
      return await Promise.all([firstRun, secondRun]);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled([firstRun, secondRun].filter(Boolean));
    }
  }

  it.each(['direct-first', 'approve-first'] as const)(
    'serializes direct/approve %s with the open-ask conflict intact',
    async (order) => {
      const requestId = await seedRequest({
        capability: 'survey.export',
        managedSystemId: defaultSystemId,
      });
      const approve = () => decide(requestId, 'approve', { reason: 'Reviewed grant' });
      const responses =
        order === 'direct-first'
          ? await overlap(() => directGrant(), approve)
          : await overlap(approve, () => directGrant());
      expect(responses.map((r) => r.statusCode)).toEqual(
        order === 'direct-first' ? [409, 200] : [200, 409],
      );
      const conflict = responses.find((r) => r.statusCode === 409);
      expect(conflict?.json().code).toBe(
        order === 'direct-first'
          ? 'conflict.permission_request_duplicate'
          : 'conflict.capability_already_granted',
      );
      expect(
        (
          await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
            requesterId,
          ])
        ).rowCount,
      ).toBe(1);
      expect(await requestStatus(requestId)).toBe('approved');
      await expectRecipientAudits(['permission_approved']);
      expect(
        (
          await migrateDb.pool.query(
            "select id from core.audit_log where subject_id = $1 and event_type = 'permission_approved'",
            [requestId],
          )
        ).rowCount,
      ).toBe(1);
    },
  );

  it('serializes direct/direct to one committed grant and audit', async () => {
    const responses = await overlap(
      () => directGrant(),
      () => directGrant(),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([201, 409]);
    const id = responses[0]?.json().id;
    expect(
      (await migrateDb.pool.query('select id from core.audit_log where subject_id = $1', [id]))
        .rowCount,
    ).toBe(1);
    expect(
      (
        await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
          requesterId,
        ])
      ).rowCount,
    ).toBe(1);
  });

  it.each(['direct-first', 'request-first'] as const)(
    'serializes direct/request-create %s without a satisfied open ask',
    async (order) => {
      const cookie = await loginAs(app, requesterExternalId);
      const request = () =>
        app.inject({
          method: 'POST',
          url: '/permission-requests',
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
          payload: {
            requested_capability: 'survey.export',
            requested_managed_system_id: defaultSystemId,
            reason: 'Request export',
          },
        });
      const responses =
        order === 'direct-first'
          ? await overlap(() => directGrant(), request)
          : await overlap(request, () => directGrant());
      expect(responses.map((r) => r.statusCode)).toEqual([201, 409]);
      expect(responses[1]?.json().code).toBe(
        order === 'direct-first'
          ? 'conflict.capability_already_granted'
          : 'conflict.permission_request_duplicate',
      );
      expect(
        (
          await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
            requesterId,
          ])
        ).rowCount,
      ).toBe(order === 'direct-first' ? 1 : 0);
      expect(
        (
          await db.pool.query(
            "select id from permission.permission_requests where requester_actor_id = $1 and status = 'pending'",
            [requesterId],
          )
        ).rowCount,
      ).toBe(order === 'request-first' ? 1 : 0);
      await expectRecipientAudits([
        order === 'direct-first' ? 'permission_granted' : 'permission_requested',
      ]);
    },
  );

  it.each([
    ['edit', 'direct-first'],
    ['edit', 'edit-first'],
    ['submit-more-info', 'direct-first'],
    ['submit-more-info', 'edit-first'],
  ] as const)('serializes direct/%s scope change %s', async (action, order) => {
    const cookie = await loginAs(app, requesterExternalId);
    const id = await seedRequest({
      capability: 'survey.export',
      managedSystemId: null,
      status: action === 'edit' ? 'pending' : 'needs_more_info',
    });
    const edit = () =>
      app.inject({
        method: action === 'edit' ? 'PATCH' : 'POST',
        url: `/permission-requests/${id}${action === 'edit' ? '' : '/submit-more-info'}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
        payload: { expected_revision: 1, requested_managed_system_id: defaultSystemId },
      });
    const responses =
      order === 'direct-first'
        ? await overlap(() => directGrant(), edit)
        : await overlap(edit, () => directGrant());
    expect(responses.map((r) => r.statusCode)).toEqual([order === 'direct-first' ? 201 : 200, 409]);
    const row = (
      await db.pool.query(
        'select revision, requested_managed_system_id from permission.permission_requests where id = $1',
        [id],
      )
    ).rows[0];
    expect(row).toEqual({
      revision: order === 'direct-first' ? 1 : 2,
      requested_managed_system_id: order === 'direct-first' ? null : defaultSystemId,
    });
    expect(
      (
        await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
          requesterId,
        ])
      ).rowCount,
    ).toBe(order === 'direct-first' ? 1 : 0);
    await expectRecipientAudits([
      order === 'direct-first'
        ? 'permission_granted'
        : action === 'edit'
          ? 'permission_request_updated'
          : 'permission_more_info_submitted',
    ]);
  });

  it('foreign recipients are uniformly 404 and User recipients get immediate scoped access', async () => {
    const foreignWorkspace = randomUUID();
    await migrateDb.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [
      foreignWorkspace,
      'W-1085 foreign fixture',
    ]);
    const foreign = await insertActorRow(migrateDb, {
      workspaceId: foreignWorkspace,
      externalId: `perm-self-foreign-${randomUUID()}`,
      roleLevel: 'user',
    });
    try {
      expect((await directGrant({ actor_id: foreign.id })).statusCode).toBe(404);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/permissions/grant-options?actor_id=${foreign.id}`,
            headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
            foreign.id,
          ])
        ).rowCount,
      ).toBe(0);
    } finally {
      await migrateDb.pool.query('delete from core.actors where id = $1', [foreign.id]);
      await deleteRecoveryFixtureParents(migrateDb, 'delete from core.workspaces where id = $1', [
        foreignWorkspace,
      ]);
    }
    const externalId = `perm-self-user-${randomUUID()}`;
    const user = await insertActorRow(db, {
      workspaceId: WORKSPACE_ID,
      externalId,
      roleLevel: 'user',
    });
    const cookie = await loginAs(app, externalId);
    expect((await directGrant({ actor_id: user.id })).statusCode).toBe(201);
    const check = await app.inject({
      method: 'GET',
      url: `/me/permissions/check?capability=survey.export&managed_system_id=${defaultSystemId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(check.json()).toMatchObject({ decision: { allow: true } });
    expect(
      (await db.pool.query('select role_level from core.actors where id = $1', [user.id])).rows,
    ).toEqual([{ role_level: 'user' }]);
  });

  it.each([
    ['workspace', 'system', true],
    ['system', 'workspace', true],
    ['same', 'system', true],
    ['sibling', 'system', false],
  ] as const)(
    'direct %s deny versus %s grant preserves explicit deny precedence',
    async (denyScope, grantScope, blocked) => {
      const sibling = await db.pool.query<{ id: string }>(
        "insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, 'Deny sibling') returning id",
        [WORKSPACE_ID, `deny-scope-${randomUUID()}`],
      );
      const denySystemId =
        denyScope === 'workspace'
          ? null
          : denyScope === 'sibling'
            ? sibling.rows[0]?.id
            : defaultSystemId;
      await db.pool.query(
        `insert into permission.permission_denies
      (workspace_id, actor_id, capability, managed_system_id, reason, created_by_actor_id)
      values ($1, $2, 'survey.export', $3, 'Hold', $4)`,
        [WORKSPACE_ID, requesterId, denySystemId, adminId],
      );
      const payload = {
        actor_id: requesterId,
        capability: 'survey.export',
        reason: 'Direct export',
        ...(grantScope === 'system' ? { managed_system_id: defaultSystemId } : {}),
      };
      const response = await app.inject({
        method: 'POST',
        url: '/permissions/grants',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        payload,
      });
      expect(response.statusCode).toBe(blocked ? 409 : 201);
      if (blocked) expect(response.json().code).toBe('conflict.capability_already_denied');
      expect(
        (
          await db.pool.query(
            'select id from permission.permission_denies where actor_id = $1 and revoked_at is null',
            [requesterId],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await db.pool.query('select id from permission.permission_grants where actor_id = $1', [
            requesterId,
          ])
        ).rowCount,
      ).toBe(blocked ? 0 : 1);
    },
  );

  it('archived systems are absent from options and invalid on submission', async () => {
    await db.pool.query('update core.managed_systems set archived_at = now() where id = $1', [
      defaultSystemId,
    ]);
    const response = await app.inject({
      method: 'GET',
      url: `/permissions/grant-options?actor_id=${requesterId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json()
        .candidates.some(
          (c: { managed_system_id: string | null }) => c.managed_system_id === defaultSystemId,
        ),
    ).toBe(false);
    expect((await directGrant()).statusCode).toBe(422);
  });

  it('direct grant uses the sensitive tier and rejects malformed replay keys', async () => {
    const submitter = await insertAdmin(`perm-self-tier-${randomUUID()}`);
    const invalid = await app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`, 'idempotency-key': 'invalid' },
      payload: { actor_id: requesterId, capability: 'survey.export', reason: 'Reason' },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().code).toBe('validation.malformed_idempotency_key');
    for (let i = 0; i < 5; i++)
      expect(
        (await directGrant({ actor_id: randomUUID() }, undefined, submitter.cookie)).statusCode,
      ).toBe(404);
    expect(
      (await directGrant({ actor_id: randomUUID() }, undefined, submitter.cookie)).statusCode,
    ).toBe(429);
  });

  it('active grant collection excludes superseded history even with a future historical expiry', async () => {
    const result = await directGrant();
    expect(result.statusCode).toBe(201);
    await db.pool.query(
      'update permission.permission_grants set superseded_at = now() where id = $1',
      [result.json().id],
    );
    const list = await app.inject({
      method: 'GET',
      url: '/permissions/grants',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.some((item: { id: string }) => item.id === result.json().id)).toBe(
      false,
    );
    const revoke = await app.inject({
      method: 'POST',
      url: `/permissions/grants/${result.json().id}/revoke`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      payload: { reason: 'End' },
    });
    expect(revoke.statusCode).toBe(409);
    expect(revoke.json().code).toBe('conflict.permission_not_active');
  });
});
