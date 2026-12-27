// #4873: integration tests for site_room capabilities (DESIGN.md §4 — 8 checks + flows).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { actors } from '../../../db/schema/core.js';
import { permissionGrants } from '../../../db/schema/permission.js';
import { runAsToken } from '../../../lib/auth-context.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import {
  denyCapability,
  expireCapabilityGrant,
  insertScopePermissionRow,
} from '../../../test-support/permissions-fixtures.js';
import { createSessionService } from '../../auth/session-service.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../../core/audit/index.js';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import { createNoopNotificationDispatcher, createNotificationNotifier } from '../../notifications/index.js';
import { createPlatformPermissionResolver } from '../../platform-port/permissions.js';
import { getResolvedWorkspaceSettings } from '../../workspace-settings/index.js';
import { createCapabilityRegistry } from '../capability-registry.js';
import { createCheckService } from '../check-service.js';
import { countOutOfCatalogScopeGrants, createGrantTableScopeResolver } from '../grant-table-scope-resolver.js';
import { permissionsRoutes } from '../routes.js';
import { parseScopeCatalog } from '../scope-catalog.js';
import { createSelectedReadService } from '../selected-read-service.js';
import { createPermissionServices } from '../services.js';
import { createSourceSummaryProviderRegistry } from '../source-summary-provider.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE);

const PREFIX = `it-4873-${randomUUID().slice(0, 8)}`;
const EDIT = 'ext.sample.edit' as const;
const EDIT_SESSION = 'ext.sample.session_edit' as const;
const WS_CAP = 'ext.sample.ws' as const;

const catalog = parseScopeCatalog([
  { site: 'S1', label: 'Site 1', rooms: ['R1', 'R2'] },
  { site: 'S2', label: 'Site 2', rooms: ['R1'] },
]);

const registry = createCapabilityRegistry([
  { id: EDIT, displayName: 'Sample edit', sensitive: true, sessionOnly: false, roleLevels: ['admin', 'developer'], grantScope: 'site_room' },
  { id: EDIT_SESSION, displayName: 'Sample session edit', sensitive: false, sessionOnly: true, roleLevels: ['admin', 'developer'], grantScope: 'site_room' },
  { id: WS_CAP, displayName: 'Sample workspace', sensitive: false, sessionOnly: false, roleLevels: ['admin', 'developer'], grantScope: 'workspace' },
]);

const flippedRegistry = createCapabilityRegistry([
  { id: EDIT, displayName: 'Sample edit', sensitive: true, sessionOnly: false, roleLevels: ['admin', 'developer'], grantScope: 'workspace' },
  { id: EDIT_SESSION, displayName: 'Sample session edit', sensitive: false, sessionOnly: true, roleLevels: ['admin', 'developer'], grantScope: 'site_room' },
  { id: WS_CAP, displayName: 'Sample workspace', sensitive: false, sessionOnly: false, roleLevels: ['admin', 'developer'], grantScope: 'site_room' },
]);

describe.skipIf(!runIntegration)('site_room capabilities (#4873)', () => {
  let handle: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let checkService: ReturnType<typeof createCheckService>;
  let services: ReturnType<typeof createPermissionServices>;
  const actorIds: string[] = [];
  let admin: { id: string; cookie: string };
  let dev: { id: string; cookie: string };
  let user: { id: string; cookie: string };

  const actorOf = (id: string, role_level: 'admin' | 'developer' | 'user') => ({
    actor_id: id,
    workspace_id: WORKSPACE,
    role_level,
  });
  const headers = (person: { cookie: string }) => ({ cookie: `${SESSION_COOKIE_NAME}=${person.cookie}` });

  async function createPerson(role: 'admin' | 'developer' | 'user') {
    const externalId = `${PREFIX}-${role}-${randomUUID().slice(0, 8)}`;
    const row = await insertActorRow(handle, { workspaceId: WORKSPACE, externalId, roleLevel: role });
    actorIds.push(row.id);
    return { id: row.id, cookie: await loginAs(app, externalId) };
  }

  async function directGrant(payload: Record<string, unknown>, caller = admin) {
    return app.inject({
      method: 'POST',
      url: '/sr-test/permissions/grants',
      headers: headers(caller),
      payload: { actor_id: dev.id, capability: EDIT, reason: 'Synthetic grant', ...payload },
    });
  }

  async function requestGrant(payload: Record<string, unknown>, caller = dev) {
    return app.inject({
      method: 'POST',
      url: '/sr-test/permission-requests',
      headers: headers(caller),
      payload: { requested_capability: EDIT, reason: 'Synthetic request', ...payload },
    });
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    handle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    checkService = createCheckService({ db: handle.db, capabilities: registry, scopeCatalog: catalog });
    services = createPermissionServices({
      db: handle.db,
      checkService,
      scopeCatalog: catalog,
      auditService: createAuditService(CORE_AUDIT_EVENTS),
      idempotencyService: createIdempotencyService(),
      notify: createNotificationNotifier(createNoopNotificationDispatcher()),
      resolveWorkspaceSettings: getResolvedWorkspaceSettings,
      sourceSummaryProviders: createSourceSummaryProviderRegistry([]),
    });
    const flippedCheckService = createCheckService({ db: handle.db, capabilities: flippedRegistry, scopeCatalog: catalog });
    const flippedServices = createPermissionServices({
      db: handle.db,
      checkService: flippedCheckService,
      scopeCatalog: catalog,
      auditService: createAuditService(CORE_AUDIT_EVENTS),
      idempotencyService: createIdempotencyService(),
      notify: createNotificationNotifier(createNoopNotificationDispatcher()),
      resolveWorkspaceSettings: getResolvedWorkspaceSettings,
      sourceSummaryProviders: createSourceSummaryProviderRegistry([]),
    });
    app = await buildServer({ config: loadConfig(), dbHandle: handle });
    await app.register(permissionsRoutes, {
      prefix: '/sr-test',
      workspaceId: WORKSPACE,
      sessionService: createSessionService({ db: handle.db, workspaceId: WORKSPACE }),
      checkService,
      ...services,
      rateLimitConfig: { mutation: app.rateLimitConfig.mutation, sensitive: app.rateLimitConfig.sensitive },
    });
    await app.register(permissionsRoutes, {
      prefix: '/sr-flipped',
      workspaceId: WORKSPACE,
      sessionService: createSessionService({ db: handle.db, workspaceId: WORKSPACE }),
      checkService: flippedCheckService,
      ...flippedServices,
      rateLimitConfig: { mutation: app.rateLimitConfig.mutation, sensitive: app.rateLimitConfig.sensitive },
    });
    await app.ready();
  });

  beforeEach(async () => {
    admin = await createPerson('admin');
    dev = await createPerson('developer');
    user = await createPerson('user');
  });

  afterAll(async () => {
    try {
      if (migrate && actorIds.length > 0) {
        await migrate.pool.query('delete from core.audit_log where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.permission_requests where requester_actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.permission_denies where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.permission_grants where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.department_rules where created_by_actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.permission_groups where owner_actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from core.idempotency_keys where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from core.sessions where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from core.actors where id = any($1::uuid[])', [actorIds]);
      }
    } finally {
      await app?.close();
      await handle?.close();
      await migrate?.close();
    }
  });

  // 1. 권한 이름 조건
  it('1. isolates capability names: scope.read grant gives no ext.sample.edit rooms and vice versa', async () => {
    await insertScopePermissionRow(handle, {
      table: 'permission_grants',
      workspaceId: WORKSPACE,
      actorId: dev.id,
      kind: 'site',
      site: 'S1',
    });
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([]);
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), 'scope.read')).toEqual([
      { site: 'S1', rooms: ['R1', 'R2'] },
    ]);

    const other = await createPerson('developer');
    const res = await directGrant({ actor_id: other.id, scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(res.statusCode, res.body).toBe(201);
    expect(await checkService.grantedRooms(actorOf(other.id, 'developer'), EDIT)).toEqual([
      { site: 'S1', rooms: ['R1'] },
    ]);
    expect(await checkService.grantedRooms(actorOf(other.id, 'developer'), 'scope.read')).toEqual([]);
    const scopeResolver = createGrantTableScopeResolver({ db: handle.db, catalog, capabilities: registry });
    expect(await scopeResolver.resolve(actorOf(other.id, 'developer'))).toEqual([]);
  });

  // 2. 공정 조건 + workspace refuses site/room in server
  it('2. isolates rooms and sites, and enforces workspace vs site_room scope boundaries', async () => {
    const res = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(res.statusCode, res.body).toBe(201);
    const rooms = await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT);
    expect(rooms).toEqual([{ site: 'S1', rooms: ['R1'] }]);
    expect(rooms.some((g) => g.site === 'S2' || g.rooms.includes('R2'))).toBe(false);

    // workspace capability refuses site and site_room in server
    for (const badScope of [
      { scope_kind: 'site', scope_site: 'S1' },
      { scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' },
    ]) {
      const wsGrant = await directGrant({ capability: WS_CAP, ...badScope });
      expect(wsGrant.statusCode, wsGrant.body).toBe(422);
    }
    // site_room capability refuses managed_system
    const msGrant = await directGrant({ scope_kind: 'managed_system' });
    expect(msGrant.statusCode, msGrant.body).toBe(422);
  });

  // 3. workspace 판정과의 분리
  it('3. separates site_room grants from checkCapability, session permissions, and rejects workspace cap in grantedRooms', async () => {
    const res = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(res.statusCode, res.body).toBe(201);
    // Even if an old managed_system grant row exists for the same capability name:
    await migrate.db.insert(permissionGrants).values({
      workspaceId: WORKSPACE,
      actorId: dev.id,
      capability: EDIT,
      scopeKind: 'managed_system',
      grantedByActorId: admin.id,
      sensitiveReason: 'legacy workspace row',
    });

    const devActor = actorOf(dev.id, 'developer');
    expect((await checkService.checkCapability(devActor, EDIT, { workspace_id: WORKSPACE })).allow).toBe(false);
    expect(await checkService.capabilityScope(devActor, EDIT, { workspace_id: WORKSPACE })).toEqual({
      kind: 'scoped',
      managed_system_ids: [],
    });
    const platform = createPlatformPermissionResolver([{ permission: 'sample:edit', capability: EDIT }]);
    expect(await platform.resolve(checkService, devActor)).not.toContain('sample:edit');
    expect(await platform.holds(checkService, devActor, 'sample:edit')).toBe(false);

    await expect(checkService.grantedRooms(devActor, WS_CAP)).rejects.toThrow();
  });

  // 4. Role Level 검사
  it('4. enforces Role Level allow-list on write and at judgment (demotion + tx re-read)', async () => {
    // User is outside roleLevels: ['admin', 'developer']
    const userDirect = await directGrant({ actor_id: user.id, scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(userDirect.statusCode, userDirect.body).toBe(422);
    const userReq = await requestGrant({ requested_scope_kind: 'site_room', requested_scope_site: 'S1', requested_scope_room: 'R1' }, user);
    expect(userReq.statusCode, userReq.body).toBe(422);

    // Developer receives grant, then is demoted to user
    const devDirect = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(devDirect.statusCode, devDirect.body).toBe(201);
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([
      { site: 'S1', rooms: ['R1'] },
    ]);
    await migrate.db.update(actors).set({ roleLevel: 'user' }).where(eq(actors.id, dev.id));
    expect(await checkService.grantedRooms(actorOf(dev.id, 'user'), EDIT)).toEqual([]);
  });

  // 5. 명시 거부 (+ site/room request deny refused, reject allowed, selected-read risk/denies)
  it('5. honors capability-wide explicit deny in grantedRooms, preflight, approval, selected-read, and refuses deny on room request', async () => {
    const grantRes = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(grantRes.statusCode, grantRes.body).toBe(201);

    // Request on S1/R2
    const reqRes = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R2',
    });
    expect(reqRes.statusCode, reqRes.body).toBe(201);
    const reqId = reqRes.json().id as string;

    // Explicit deny cannot be written from a site/room request
    const denyFromReq = await app.inject({
      method: 'POST',
      url: `/sr-test/permissions/requests/${reqId}/deny`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Try deny on room request' },
    });
    expect(denyFromReq.statusCode, denyFromReq.body).toBe(422);

    // Insert capability-wide explicit deny
    await denyCapability(handle, WORKSPACE, dev.id, EDIT, null, admin.id);

    // grantedRooms returns [] despite active S1/R1 grant
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([]);

    // Direct grant on S2/R1 is refused with conflict.capability_already_denied
    const blockedGrant = await directGrant({ scope_kind: 'site_room', scope_site: 'S2', scope_room: 'R1' });
    expect(blockedGrant.statusCode, blockedGrant.body).toBe(409);
    expect(blockedGrant.json().code).toBe('conflict.capability_already_denied');

    // Approving open request is refused with conflict.capability_already_denied
    const blockedApprove = await app.inject({
      method: 'POST',
      url: `/sr-test/permissions/requests/${reqId}/approve`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Approve despite deny' },
    });
    expect(blockedApprove.statusCode, blockedApprove.body).toBe(409);

    // selected-read adminDetail surfaces sensitive_capability, active_deny, matching_denies and omits approve/deny
    const detail = await app.inject({
      method: 'GET',
      url: `/sr-test/permissions/requests/${reqId}`,
      headers: headers(admin),
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const detailBody = detail.json();
    expect(detailBody.matching_denies).toHaveLength(1);
    expect(detailBody.risk_indicators.map((r: { code: string }) => r.code)).toEqual(
      expect.arrayContaining(['sensitive_capability', 'no_expiration', 'active_deny']),
    );
    expect(detailBody.allowed_actions).toEqual(['reject', 'need_more_info']);

    // Reject still works
    const rejected = await app.inject({
      method: 'POST',
      url: `/sr-test/permissions/requests/${reqId}/reject`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Rejected cleanly' },
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
  });

  // 6. 만료·회수·카탈로그 (+ tx re-read + countOutOfCatalogScopeGrants)
  it('6. excludes expired, revoked, and out-of-catalog grants on next judgment and counts out-of-catalog grants', async () => {
    const g1 = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    const g2 = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R2' });
    expect(g1.statusCode).toBe(201);
    expect(g2.statusCode).toBe(201);
    const g1Id = g1.json().id as string;
    const g2Id = g2.json().id as string;

    // Expire g1
    await expireCapabilityGrant(migrate, g1Id);
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([
      { site: 'S1', rooms: ['R2'] },
    ]);

    // Revoke g2 inside a tx and verify tx re-read sees the revocation before commit (rolled back cleanly)
    await handle.db.transaction(async (tx) => {
      await tx.update(permissionGrants).set({ revokedAt: new Date() }).where(eq(permissionGrants.id, g2Id));
      expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT, { tx })).toEqual([]);
      throw new Error('rollback-tx-check');
    }).catch((err: unknown) => {
      if (!(err instanceof Error) || err.message !== 'rollback-tx-check') throw err;
    });
    // Still granted after rollback, then revoked via HTTP
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([
      { site: 'S1', rooms: ['R2'] },
    ]);
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/sr-test/permissions/grants/${g2Id}/revoke`,
      headers: headers(admin),
      payload: { reason: 'Revoked' },
    });
    expect(revokeRes.statusCode, revokeRes.body).toBe(200);
    expect(await checkService.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([]);

    // Out-of-catalog grant is excluded from grantedRooms and counted by countOutOfCatalogScopeGrants
    const g3 = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(g3.statusCode).toBe(201);
    const smallerCatalog = parseScopeCatalog([{ site: 'S1', label: 'Site 1', rooms: ['R2'] }]);
    const smallerCheck = createCheckService({ db: handle.db, capabilities: registry, scopeCatalog: smallerCatalog });
    expect(await smallerCheck.grantedRooms(actorOf(dev.id, 'developer'), EDIT)).toEqual([]);
    expect(await countOutOfCatalogScopeGrants(handle.db, smallerCatalog)).toBeGreaterThanOrEqual(1);
  });

  // 7. 토큰 규칙
  it('7. enforces token scopes and sessionOnly through tokenDenial', async () => {
    const g1 = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    const g2 = await directGrant({ capability: EDIT_SESSION, scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(g1.statusCode).toBe(201);
    expect(g2.statusCode).toBe(201);

    const devActor = actorOf(dev.id, 'developer');
    // Token without EDIT in scopes → []
    const withoutScope = await runAsToken(randomUUID(), ['scope.read'], () =>
      checkService.grantedRooms(devActor, EDIT),
    );
    expect(withoutScope).toEqual([]);

    // Token with EDIT in scopes → [{ site: 'S1', rooms: ['R1'] }]
    const withScope = await runAsToken(randomUUID(), [EDIT], () =>
      checkService.grantedRooms(devActor, EDIT),
    );
    expect(withScope).toEqual([{ site: 'S1', rooms: ['R1'] }]);

    // Token with sessionOnly capability → []
    const sessionOnly = await runAsToken(randomUUID(), [EDIT_SESSION], () =>
      checkService.grantedRooms(devActor, EDIT_SESSION),
    );
    expect(sessionOnly).toEqual([]);
  });

  // 8. 덮는 부여 판정 (+ scope-candidates, grant-options, declared-capabilities, department rules)
  it('8. isolates covering-grant check and scope-candidates per capability, exposes grantOptions/declared-capabilities, and refuses department rules', async () => {
    // Give dev scope.read on S1 (whole site)
    await insertScopePermissionRow(handle, {
      table: 'permission_grants',
      workspaceId: WORKSPACE,
      actorId: dev.id,
      kind: 'site',
      site: 'S1',
    });

    // scope-candidates for scope.read shows S1 granted and S2 not granted; EDIT shows neither granted
    const readCand = await app.inject({
      method: 'GET',
      url: '/sr-test/permission-requests/scope-candidates?capability=scope.read',
      headers: headers(dev),
    });
    expect(readCand.statusCode, readCand.body).toBe(200);
    const readSites = readCand.json().sites as Array<{ site: string; siteGranted: boolean }>;
    expect(readSites.find((s) => s.site === 'S1')?.siteGranted).toBe(true);
    expect(readSites.find((s) => s.site === 'S2')?.siteGranted).toBe(false);

    const editCand = await app.inject({
      method: 'GET',
      url: `/sr-test/permission-requests/scope-candidates?capability=${EDIT}`,
      headers: headers(dev),
    });
    expect(editCand.statusCode, editCand.body).toBe(200);
    const editSites = editCand.json().sites as Array<{ site: string; siteGranted: boolean }>;
    expect(editSites.find((s) => s.site === 'S1')?.siteGranted).toBe(false);
    expect(editSites.find((s) => s.site === 'S2')?.siteGranted).toBe(false);

    // dev can still request EDIT on S1/R1 despite holding scope.read on S1
    const req = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R1',
    });
    expect(req.statusCode, req.body).toBe(201);

    // grantOptions advertises scope_kinds for EDIT
    const opts = await app.inject({
      method: 'GET',
      url: `/sr-test/permissions/grant-options?actor_id=${dev.id}`,
      headers: headers(admin),
    });
    expect(opts.statusCode, opts.body).toBe(200);
    expect(opts.json().candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: EDIT, managed_system_id: null, scope_kinds: ['site', 'site_room'] }),
      ]),
    );

    // declared-capabilities advertises grant_scope: 'site_room'
    const decl = await app.inject({
      method: 'GET',
      url: '/sr-test/me/permissions/declared-capabilities',
      headers: headers(dev),
    });
    expect(decl.statusCode, decl.body).toBe(200);
    expect(decl.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: EDIT, grant_scope: 'site_room' }),
      ]),
    );

    // Department rule refuses an operator group containing EDIT_SESSION (non-sensitive site_room != scope.read)
    const grpRes = await app.inject({
      method: 'POST',
      url: '/sr-test/permission-groups',
      headers: headers(admin),
      payload: { name: `${PREFIX}-grp`, kind: 'operator', capabilities: [EDIT_SESSION] },
    });
    expect(grpRes.statusCode, grpRes.body).toBe(201);
    const ruleRes = await app.inject({
      method: 'POST',
      url: '/sr-test/permissions/department-rules',
      headers: headers(admin),
      payload: {
        department: 'Dept-A',
        permission_group_id: grpRes.json().id,
        scope_kind: 'site',
        scope_site: 'S1',
      },
    });
    expect(ruleRes.statusCode, ruleRes.body).toBe(422);
  });

  // C1: grantedRooms reads current Role Level from DB on tx (not ActorContext); missing actor gets []
  it('C1a. grantedRooms reads current DB Role Level on tx even with a stale ActorContext', async () => {
    const devDirect = await directGrant({ scope_kind: 'site_room', scope_site: 'S1', scope_room: 'R1' });
    expect(devDirect.statusCode, devDirect.body).toBe(201);
    const staleDev = actorOf(dev.id, 'developer');

    await migrate.db.transaction(async (tx) => {
      await tx.update(actors).set({ roleLevel: 'user' }).where(eq(actors.id, dev.id));
      expect(await checkService.grantedRooms(staleDev, EDIT, { tx })).toEqual([]);
      throw new Error('rollback-c1-tx');
    }).catch((err: unknown) => {
      if (!(err instanceof Error) || err.message !== 'rollback-c1-tx') throw err;
    });

    // Non-existent actor gets no rooms
    expect(await checkService.grantedRooms(actorOf(randomUUID(), 'developer'), EDIT)).toEqual([]);
  });

  // C1: request create, batch create, edit, supplement use the role returned by lockWorkspaceActor
  it('C1b. request create and edit reject an actor demoted in DB before the actor lock', async () => {
    const existing = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R1',
    });
    expect(existing.statusCode, existing.body).toBe(201);
    const reqId = existing.json().id as string;

    // Demote dev in DB while caller still carries stale developer ActorContext
    await migrate.db.update(actors).set({ roleLevel: 'user' }).where(eq(actors.id, dev.id));
    const staleDev = actorOf(dev.id, 'developer');

    await expect(
      services.requestService.createRequest(staleDev, {
        requested_capability: EDIT,
        requested_scope_kind: 'site_room',
        requested_scope_site: 'S1',
        requested_scope_room: 'R2',
        reason: 'Stale create after demotion',
      }),
    ).rejects.toMatchObject({ code: 'validation.failed' });

    await expect(
      services.requestService.createRequestBatch(staleDev, {
        items: [{
          requested_capability: EDIT,
          requested_scope_kind: 'site_room',
          requested_scope_site: 'S1',
          requested_scope_room: 'R2',
        }],
        reason: 'Stale batch create after demotion',
      }),
    ).rejects.toMatchObject({ code: 'validation.failed' });

    await expect(
      services.requestService.submitMoreInfoRequest(
        staleDev,
        reqId,
        { expected_revision: 1, reason: 'Stale edit after demotion' },
        {},
        'edit',
      ),
    ).rejects.toMatchObject({ code: 'validation.failed' });
  });

  // C2: Admin detail reflects real judgment for demoted requester with a grant and for grant + explicit deny on same target
  it('C2a. admin detail shows no allow when requester is demoted or explicitly denied on the same granted target', async () => {
    // 1. Demoted requester with active grant on the same target S1/R1
    const req1 = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R1',
    });
    expect(req1.statusCode, req1.body).toBe(201);
    const req1Id = req1.json().id as string;

    await migrate.db.insert(permissionGrants).values({
      workspaceId: WORKSPACE,
      actorId: dev.id,
      capability: EDIT,
      scopeKind: 'site_room',
      scopeSite: 'S1',
      scopeRoom: 'R1',
      grantedByActorId: admin.id,
      sensitiveReason: 'Synthetic grant on same target',
    });

    await migrate.db.update(actors).set({ roleLevel: 'user' }).where(eq(actors.id, dev.id));

    const demotedDetail = await app.inject({
      method: 'GET',
      url: `/sr-test/permissions/requests/${req1Id}`,
      headers: headers(admin),
    });
    expect(demotedDetail.statusCode, demotedDetail.body).toBe(200);
    const demotedBody = demotedDetail.json();
    expect(demotedBody.effective_access.decision).toEqual({
      allow: false,
      reason: 'no_grant',
      requestable: null,
    });
    expect(demotedBody.effective_access.expires_at).toBeNull();
    expect(demotedBody.effective_access.granted_scope_kind).toBeUndefined();
    expect(demotedBody.allowed_actions).not.toContain('approve');
    expect(demotedBody.allowed_actions).not.toContain('deny');

    // 2. Active grant + capability-wide explicit deny on the SAME target S1/R1
    const dev2 = await createPerson('developer');
    const req2 = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R1',
    }, dev2);
    expect(req2.statusCode, req2.body).toBe(201);
    const req2Id = req2.json().id as string;

    await migrate.db.insert(permissionGrants).values({
      workspaceId: WORKSPACE,
      actorId: dev2.id,
      capability: EDIT,
      scopeKind: 'site_room',
      scopeSite: 'S1',
      scopeRoom: 'R1',
      grantedByActorId: admin.id,
      sensitiveReason: 'Synthetic grant on same target',
    });
    await denyCapability(handle, WORKSPACE, dev2.id, EDIT, null, admin.id);

    const deniedDetail = await app.inject({
      method: 'GET',
      url: `/sr-test/permissions/requests/${req2Id}`,
      headers: headers(admin),
    });
    expect(deniedDetail.statusCode, deniedDetail.body).toBe(200);
    const deniedBody = deniedDetail.json();
    expect(deniedBody.effective_access.decision).toEqual({
      allow: false,
      reason: 'explicit_deny',
      requestable: null,
    });
    expect(deniedBody.effective_access.expires_at).toBeNull();
    expect(deniedBody.effective_access.granted_scope_kind).toBeUndefined();
    expect(deniedBody.allowed_actions).not.toContain('approve');
    expect(deniedBody.allowed_actions).not.toContain('deny');
  });

  // C2: Unit changed in both directions — detail allowed_actions matches real decision & owner endpoints
  it('C2b. unit mismatch in both directions removes approve/edit/supplement/deny and matches decision endpoints', async () => {
    // Direction A: site_room request when capability is now workspace (EDIT on /sr-flipped)
    const srReq = await requestGrant({
      requested_scope_kind: 'site_room',
      requested_scope_site: 'S1',
      requested_scope_room: 'R1',
    });
    expect(srReq.statusCode, srReq.body).toBe(201);
    const srReqId = srReq.json().id as string;
    await migrate.db.insert(permissionGrants).values({
      workspaceId: WORKSPACE,
      actorId: dev.id,
      capability: EDIT,
      scopeKind: 'site_room',
      scopeSite: 'S1',
      scopeRoom: 'R1',
      grantedByActorId: admin.id,
      sensitiveReason: 'Synthetic grant before unit switch',
    });

    const flippedAdminA = await app.inject({
      method: 'GET',
      url: `/sr-flipped/permissions/requests/${srReqId}`,
      headers: headers(admin),
    });
    expect(flippedAdminA.statusCode, flippedAdminA.body).toBe(200);
    const adminBodyA = flippedAdminA.json();
    expect(adminBodyA.effective_access.decision.allow).toBe(false);
    expect(adminBodyA.approval_scope_candidates).toEqual([]);
    expect(adminBodyA.allowed_actions).not.toContain('approve');
    expect(adminBodyA.allowed_actions).not.toContain('deny');
    expect(adminBodyA.allowed_actions).toContain('reject');

    const flippedOwnerA = await app.inject({
      method: 'GET',
      url: `/sr-flipped/permission-requests/${srReqId}`,
      headers: headers(dev),
    });
    expect(flippedOwnerA.statusCode, flippedOwnerA.body).toBe(200);
    expect(flippedOwnerA.json().editable_scope_candidates).toEqual([]);
    expect(flippedOwnerA.json().allowed_actions).toEqual(['withdraw']);

    // Compare against real decision endpoints on /sr-flipped
    const approveA = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permissions/requests/${srReqId}/approve`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Approve mismatched site_room request' },
    });
    expect(approveA.statusCode, approveA.body).toBe(422);

    const denyA = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permissions/requests/${srReqId}/deny`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Deny mismatched site_room request' },
    });
    expect(denyA.statusCode, denyA.body).toBe(422);

    const rejectA = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permissions/requests/${srReqId}/reject`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Reject mismatched site_room request' },
    });
    expect(rejectA.statusCode, rejectA.body).toBe(200);

    // Direction B: workspace request when capability is now site_room (WS_CAP on /sr-flipped)
    const wsReq = await requestGrant({
      requested_capability: WS_CAP,
      requested_scope_kind: 'managed_system',
    });
    expect(wsReq.statusCode, wsReq.body).toBe(201);
    const wsReqId = wsReq.json().id as string;

    const flippedAdminB = await app.inject({
      method: 'GET',
      url: `/sr-flipped/permissions/requests/${wsReqId}`,
      headers: headers(admin),
    });
    expect(flippedAdminB.statusCode, flippedAdminB.body).toBe(200);
    const adminBodyB = flippedAdminB.json();
    expect(adminBodyB.effective_access.decision.allow).toBe(false);
    expect(adminBodyB.approval_scope_candidates).toEqual([]);
    expect(adminBodyB.allowed_actions).not.toContain('approve');
    expect(adminBodyB.allowed_actions).not.toContain('deny');
    expect(adminBodyB.allowed_actions).toContain('reject');

    const flippedOwnerB = await app.inject({
      method: 'GET',
      url: `/sr-flipped/permission-requests/${wsReqId}`,
      headers: headers(dev),
    });
    expect(flippedOwnerB.statusCode, flippedOwnerB.body).toBe(200);
    expect(flippedOwnerB.json().editable_scope_candidates).toEqual([]);
    expect(flippedOwnerB.json().allowed_actions).toEqual(['withdraw']);

    // Compare against real decision endpoints on /sr-flipped
    const approveB = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permissions/requests/${wsReqId}/approve`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Approve mismatched workspace request' },
    });
    expect(approveB.statusCode, approveB.body).toBe(422);

    const denyB = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permissions/requests/${wsReqId}/deny`,
      headers: headers(admin),
      payload: { expected_revision: 1, reason: 'Deny mismatched workspace request' },
    });
    expect(denyB.statusCode, denyB.body).toBe(422);

    // Owner withdraw works on /sr-flipped
    const withdrawB = await app.inject({
      method: 'POST',
      url: `/sr-flipped/permission-requests/${wsReqId}/cancel`,
      headers: headers(dev),
      payload: { expected_revision: 1 },
    });
    expect(withdrawB.statusCode, withdrawB.body).toBe(200);
  });

  it('C2c. owner detail offers only withdraw when the target left the catalog or the Role Level no longer allows the right', async () => {
    const created = await requestGrant({ requested_scope_kind: 'site_room', requested_scope_site: 'S1', requested_scope_room: 'R2' });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;
    const readWith = (sites: Parameters<typeof parseScopeCatalog>[0]) => createSelectedReadService({
      db: handle.db, checkService, scopeCatalog: parseScopeCatalog(sites), sourceSummaryProviders: createSourceSummaryProviderRegistry([]),
    }).ownerDetail(actorOf(dev.id, 'developer'), id);
    const all = [{ site: 'S1', label: 'Site 1', rooms: ['R1', 'R2'] }];

    const editable = await readWith(all);
    expect(editable.allowed_actions).toEqual(['edit', 'withdraw']);
    expect(editable.editable_scope_candidates).toHaveLength(1);

    const roomGone = await readWith([{ site: 'S1', label: 'Site 1', rooms: ['R1'] }]);
    expect(roomGone.allowed_actions).toEqual(['withdraw']);
    expect(roomGone.editable_scope_candidates).toEqual([]);

    // The session still says developer; the database says user.
    await migrate.db.update(actors).set({ roleLevel: 'user' }).where(eq(actors.id, dev.id));
    const demoted = await readWith(all);
    expect(demoted.allowed_actions).toEqual(['withdraw']);
    expect(demoted.editable_scope_candidates).toEqual([]);
  });
});
