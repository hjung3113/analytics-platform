// #3443 — real-server menu permission revoke / re-grant / explicit-deny path through HTTP routes.
//
// Starts from `SEED_MODE=personas`, where `mock-developer-1` holds the workspace-wide `eqv.view`
// grant (declared menu permissions `eqv:view` and `eqv-studio:view`; `eqv.layouts` read gate).
// Exercises `GET /api/v1/platform/bootstrap`, `POST /api/v1/menu-query`, and the permission admin
// routes against a real Postgres throwaway database.

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { denyCapability, insertPermissionRequestRow } from '../../../test-support/permissions-fixtures.js';
import { cleanupSeededWorkspace, runSeedInWorkspace } from '../../../test-support/seeded-workspace.js';
import { createRecordingNotificationDispatcher } from '../../notifications/port.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

interface BootstrapResponse {
  session: { user: { id: string; permissions: string[] } };
  sessionVersion: string;
  csrfToken: string;
}
interface MenuQueryResponse {
  outcome: string;
  data: unknown;
}
interface GrantListResponse {
  items: Array<{ id: string; actor_id: string; capability: string; managed_system_id: string | null }>;
}

describe.skipIf(!runIntegration)('menu permission revoke, re-grant and explicit deny path (#3443)', () => {
  const workspaceId = randomUUID();
  let db: DbHandle;
  let migrateDb: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let adminTwoCookie: string;
  let adminTwoId: string;
  let devCookie: string;
  let devId: string;
  const notifications = createRecordingNotificationDispatcher();

  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });
  const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: cookieHeader(cookie) });
  const postJson = (url: string, cookie: string, body: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json', ...cookieHeader(cookie) },
      payload: JSON.stringify(body),
    });

  async function bootstrap(cookie: string): Promise<BootstrapResponse> {
    const res = await get('/api/v1/platform/bootstrap', cookie);
    expect(res.statusCode).toBe(200);
    return res.json<BootstrapResponse>();
  }

  async function queryEqvLayouts(cookie: string): Promise<MenuQueryResponse> {
    const res = await postJson('/api/v1/menu-query', cookie, { endpoint: 'eqv.layouts', context: {}, params: {} });
    expect(res.statusCode).toBe(200);
    return res.json<MenuQueryResponse>();
  }

  async function auditEventsFor(subjectId: string): Promise<string[]> {
    const { rows } = await migrateDb.pool.query<{ event_type: string }>(
      `select event_type from core.audit_log where workspace_id = $1 and subject_id = $2 order by created_at`,
      [workspaceId, subjectId],
    );
    return rows.map((row) => row.event_type);
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrateDb = createDb(MIGRATE_URL);
    await runSeedInWorkspace(db, workspaceId, 'personas');

    app = await buildServer({
      config: { ...loadConfig(), WORKSPACE_ID: workspaceId },
      dbHandle: db,
      notificationDispatcher: notifications,
    });
    await app.ready();

    const { rows } = await db.pool.query<{ id: string }>(
      `select id from core.actors where workspace_id = $1 and external_id = 'mock-developer-1'`,
      [workspaceId],
    );
    devId = defined(rows[0]?.id, 'mock-developer-1 missing');
    devCookie = await loginAs(app, 'mock-developer-1');

    // Dedicated admin actors keep this suite isolated from shared per-actor rate-limit buckets.
    const adminOneExternalId = `menu-revoke-admin-1-${randomUUID()}`;
    const adminTwoExternalId = `menu-revoke-admin-2-${randomUUID()}`;
    const adminOne = await insertActorRow(db, { workspaceId, externalId: adminOneExternalId, roleLevel: 'admin' });
    const adminTwo = await insertActorRow(db, { workspaceId, externalId: adminTwoExternalId, roleLevel: 'admin' });
    adminId = adminOne.id;
    adminTwoId = adminTwo.id;
    adminCookie = await loginAs(app, adminOneExternalId);
    adminTwoCookie = await loginAs(app, adminTwoExternalId);
  });

  afterAll(async () => {
    try {
      await app?.close();
      if (migrateDb) {
        await cleanupSeededWorkspace(migrateDb, workspaceId);
      }
    } finally {
      await db?.close();
      await migrateDb?.close();
    }
  });

  it('grants seeded eqv menu entry, revokes it, re-grants it via request approval, and enforces explicit deny over the grant', async () => {
    // 1. Seeded persona opens the menu: bootstrap lists the declared menu permissions and the entry read answers ok.
    const initial = await bootstrap(devCookie);
    expect(initial.session.user.permissions).toContain('eqv:view');
    expect(initial.session.user.permissions).toContain('eqv-studio:view');
    expect(await queryEqvLayouts(devCookie)).toMatchObject({ outcome: 'ok' });

    const grantsRes = await get('/permissions/grants', adminCookie);
    expect(grantsRes.statusCode).toBe(200);
    const seededGrant = grantsRes
      .json<GrantListResponse>()
      .items.find((item) => item.actor_id === devId && item.capability === 'eqv.view');
    const grantId = defined(seededGrant?.id, 'seeded eqv.view grant for mock-developer-1 missing');

    // 2. Admin revokes the grant -> bootstrap drops both menu permissions and the gate refuses.
    const revokeRes = await postJson(`/permissions/grants/${grantId}/revoke`, adminCookie, { reason: 'Revoke eqv menu entry for #3443 test' });
    expect(revokeRes.statusCode).toBe(200);
    expect(await auditEventsFor(grantId)).toContain('permission_revoked');

    const afterRevoke = await bootstrap(devCookie);
    expect(afterRevoke.session.user.permissions).not.toContain('eqv:view');
    expect(afterRevoke.session.user.permissions).not.toContain('eqv-studio:view');
    expect(afterRevoke.sessionVersion).not.toBe(initial.sessionVersion);
    expect(await queryEqvLayouts(devCookie)).toMatchObject({ outcome: 'forbidden', data: null });

    // 3. Persona requests eqv.view and admin approves -> menu permissions and read gate are restored.
    const reqRes = await postJson('/permission-requests', devCookie, {
      requested_capability: 'eqv.view',
      reason: 'Re-grant eqv menu entry for #3443 test',
    });
    expect(reqRes.statusCode).toBe(201);
    const requestId = defined(reqRes.json<{ id: string }>().id, 'request id missing');

    const approveRes = await postJson(`/permissions/requests/${requestId}/approve`, adminCookie, {
      expected_revision: 1,
      reason: 'Approve re-grant for #3443 test',
    });
    expect(approveRes.statusCode).toBe(200);
    expect(await auditEventsFor(requestId)).toContain('permission_approved');

    const afterRegrant = await bootstrap(devCookie);
    expect(afterRegrant.session.user.permissions).toContain('eqv:view');
    expect(afterRegrant.session.user.permissions).toContain('eqv-studio:view');
    expect(await queryEqvLayouts(devCookie)).toMatchObject({ outcome: 'ok' });

    // 4. An active explicit deny on eqv.view overrides the active grant -> bootstrap and gate both refuse.
    const denyId = await denyCapability(db, workspaceId, devId, 'eqv.view', null, adminId);

    const whileDenied = await bootstrap(devCookie);
    expect(whileDenied.session.user.permissions).not.toContain('eqv:view');
    expect(whileDenied.session.user.permissions).not.toContain('eqv-studio:view');
    expect(await queryEqvLayouts(devCookie)).toMatchObject({ outcome: 'forbidden', data: null });

    const blockedGrant = await postJson('/permissions/grants', adminCookie, {
      actor_id: devId,
      capability: 'eqv.view',
      reason: 'Must be blocked by active deny',
    });
    expect(blockedGrant.statusCode).toBe(409);
    expect(blockedGrant.json<{ code: string }>().code).toBe('conflict.capability_already_denied');

    // 5. Lifting the deny via the API restores the underlying active grant immediately.
    const liftRes = await postJson(`/permissions/denies/${denyId}/revoke`, adminCookie, { reason: 'Lift eqv.view deny for #3443 test' });
    expect(liftRes.statusCode).toBe(200);
    expect(await auditEventsFor(denyId)).toContain('permission_deny_revoked');

    const afterLift = await bootstrap(devCookie);
    expect(afterLift.session.user.permissions).toContain('eqv:view');
    expect(afterLift.session.user.permissions).toContain('eqv-studio:view');
    expect(await queryEqvLayouts(devCookie)).toMatchObject({ outcome: 'ok' });
  });

  it('overrides Admin module bypass for an unless_denied capability and restores access when lifted', async () => {
    const before = await get('/me/permissions/check?capability=survey.read', adminTwoCookie);
    expect(before.statusCode).toBe(200);
    expect(before.json<{ decision: { allow: boolean; via?: string } }>().decision).toMatchObject({ allow: true, via: 'role' });

    const denyId = await denyCapability(db, workspaceId, adminTwoId, 'survey.read', null, adminId);

    const denied = await get('/me/permissions/check?capability=survey.read', adminTwoCookie);
    expect(denied.statusCode).toBe(200);
    expect(denied.json<{ decision: { allow: boolean; reason?: string } }>().decision).toMatchObject({
      allow: false,
      reason: 'explicit_deny',
    });

    const liftRes = await postJson(`/permissions/denies/${denyId}/revoke`, adminCookie, { reason: 'Lift survey.read admin deny for #3443 test' });
    expect(liftRes.statusCode).toBe(200);
    expect(await auditEventsFor(denyId)).toContain('permission_deny_revoked');

    const restored = await get('/me/permissions/check?capability=survey.read', adminTwoCookie);
    expect(restored.statusCode).toBe(200);
    expect(restored.json<{ decision: { allow: boolean; via?: string } }>().decision).toMatchObject({ allow: true, via: 'role' });
  });

  it('refuses unregistered kernel permission names such as platform:view across request, grant, check, and deny routes', async () => {
    const reqRes = await postJson('/permission-requests', devCookie, {
      requested_capability: 'platform:view',
      reason: 'Kernel permission is not a capability',
    });
    expect(reqRes.statusCode).toBe(422);
    expect(reqRes.json<{ code: string }>().code).toBe('validation.unknown_capability');

    const grantRes = await postJson('/permissions/grants', adminTwoCookie, {
      actor_id: devId,
      capability: 'platform:view',
      reason: 'Kernel permission is not a capability',
    });
    expect(grantRes.statusCode).toBe(422);
    expect(grantRes.json<{ code: string }>().code).toBe('validation.failed');

    const checkRes = await get('/me/permissions/check?capability=platform:view', devCookie);
    expect(checkRes.statusCode).toBe(422);
    expect(checkRes.json<{ code: string }>().code).toBe('validation.unknown_capability');

    // Even if a request row for an unregistered name is hand-inserted into SQL, the deny decision route refuses it.
    const handInserted = await insertPermissionRequestRow(db, {
      workspaceId,
      requesterActorId: devId,
      requestedCapability: 'platform:view',
      reason: `hand-inserted-${randomUUID()}`,
    });

    const denyRes = await postJson(`/permissions/requests/${handInserted.id}/deny`, adminTwoCookie, {
      expected_revision: 1,
      reason: 'Deny must refuse unregistered kernel permission name',
    });
    expect(denyRes.statusCode).toBe(422);
    expect(denyRes.json<{ code: string }>().code).toBe('validation.unknown_capability');
  });
});
