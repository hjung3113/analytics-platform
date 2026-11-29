import { randomUUID } from 'node:crypto';

import type { FastifyInstance, HTTPMethods } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { FakeOidcIdp } from '../../auth/__tests__/fake-oidc-idp.js';
import { parseScopeCatalog } from '../scope-catalog.js';

const workspace = process.env.WORKSPACE_ID ?? '';
const enabled = Boolean(workspace && process.env.DATABASE_URL && process.env.DATABASE_URL_MIGRATE);
const rulesEndpoint = '/permissions/department-rules';
const redirectUri = 'http://127.0.0.1:3011/auth/callback';
const clientId = 'rule-revoke-test';
const clientSecret = 'rule-revoke-test-secret';

function cookie(response: { headers: Record<string, unknown> }, name: string) {
  const header = [response.headers['set-cookie']].flat().find((value) =>
    typeof value === 'string' && value.startsWith(`${name}=`));
  if (typeof header !== 'string') throw new Error(`missing ${name} cookie`);
  return defined(header.split(';')[0], name);
}

type Grant = {
  id: string;
  actor_id: string;
  department_rule_id: string | null;
  revoked_at: Date | null;
  revoked_by_actor_id: string | null;
  active: boolean;
};

describe.skipIf(!enabled)('Department rule revocation at login (#2409)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let mock: FastifyInstance;
  let oidc: FastifyInstance;
  let idp: FakeOidcIdp;
  let admin: string;
  const groupIds: string[] = [];
  const ruleIds: string[] = [];
  const systemIds: string[] = [];
  const subjects = new Set<string>();

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL ?? '');
    migrate = createDb(process.env.DATABASE_URL_MIGRATE ?? '');
    const config = { ...loadConfig(), NODE_ENV: 'test' as const };
    const scopeCatalog = parseScopeCatalog([{ site: 'Pilot Site', label: 'Pilot Site', rooms: ['Pilot Room'] }]);
    mock = await buildServer({ config: { ...config, AUTH_PROVIDER: 'mock' }, dbHandle: db, scopeCatalog });
    const login = await mock.inject({ method: 'POST', url: '/auth/mock-login', payload: { external_id: 'mock-admin-1' } });
    expect(login.statusCode, login.body).toBe(200);
    admin = cookie(login, SESSION_COOKIE_NAME);

    idp = await FakeOidcIdp.start({ clientId, clientSecret, redirectUri });
    oidc = await buildServer({
      config: {
        ...config, AUTH_PROVIDER: 'oidc', OIDC_ISSUER_URL: idp.issuer, OIDC_CLIENT_ID: clientId,
        OIDC_CLIENT_SECRET: clientSecret, OIDC_REDIRECT_URI: redirectUri, OIDC_DEPARTMENT_CLAIM: 'team_name',
      },
      dbHandle: db,
      scopeCatalog,
    });
  });

  beforeEach(async () => {
    await migrate.pool.query('delete from core.rate_limits');
  });

  afterAll(async () => {
    await oidc?.close();
    await idp?.close();
    await mock?.close();
    try {
      if (!migrate) return;
      const { rows } = await migrate.pool.query<{ id: string }>(
        'select id from core.actors where workspace_id = $1 and external_id = any($2::text[])',
        [workspace, [...subjects]]);
      const actorIds = rows.map(({ id }) => id);
      const requests = await migrate.pool.query<{ id: string }>(
        'delete from permission.permission_requests where requester_actor_id = any($1::uuid[]) returning id', [actorIds]);
      const grants = await migrate.pool.query<{ id: string }>(
        'delete from permission.permission_grants where actor_id = any($1::uuid[]) returning id', [actorIds]);
      await migrate.pool.query('delete from permission.department_rules where id = any($1::uuid[])', [ruleIds]);
      await migrate.pool.query('delete from permission.permission_groups where id = any($1::uuid[])', [groupIds]);
      await migrate.pool.query(
        'delete from core.audit_log where actor_id = any($1::uuid[]) or subject_id = any($2::uuid[])',
        [actorIds, [...ruleIds, ...groupIds, ...requests.rows.map(({ id }) => id), ...grants.rows.map(({ id }) => id)]]);
      await migrate.pool.query('delete from core.sessions where actor_id = any($1::uuid[])', [actorIds]);
      await migrate.pool.query('delete from core.actors where id = any($1::uuid[])', [actorIds]);
      await migrate.pool.query('delete from core.managed_systems where id = any($1::uuid[])', [systemIds]);
    } finally {
      await db?.close();
      await migrate?.close();
    }
  });

  function adminRequest(method: HTTPMethods, url: string, payload?: Record<string, unknown>) {
    return mock.inject({ method, url, headers: { cookie: admin }, ...(payload ? { payload } : {}) });
  }

  async function rule(department: string, capabilities = ['workspace.read'], scope = {}) {
    const group = await adminRequest('POST', '/permission-groups', { name: randomUUID(), kind: 'operator', capabilities });
    expect(group.statusCode, group.body).toBe(201);
    const { id: groupId } = group.json<{ id: string }>();
    groupIds.push(groupId);
    const result = await adminRequest('POST', rulesEndpoint, { department, permission_group_id: groupId, ...scope });
    expect(result.statusCode, result.body).toBe(201);
    const created = result.json<{ id: string; created_by_actor_id: string }>();
    ruleIds.push(created.id);
    return { ...created, groupId };
  }

  async function login(sub: string, department?: string) {
    subjects.add(sub);
    idp.setProfile({ sub, email: `${sub}@example.test` });
    if (department !== undefined) idp.nextIdToken({ departmentClaims: { team_name: department } });
    const start = await oidc.inject('/auth/login');
    const callback = new URL(idp.authorize(String(start.headers.location)));
    const result = await oidc.inject({
      url: `/auth/callback${callback.search}`, headers: { cookie: cookie(start, 'platform_oidc_tx') },
    });
    expect(result.statusCode, result.body).toBe(302);
    return cookie(result, SESSION_COOKIE_NAME);
  }

  async function grants(sub: string) {
    const { rows } = await db.pool.query<Grant>(
      `select g.id, g.actor_id, g.department_rule_id, g.revoked_at, g.revoked_by_actor_id,
        (g.revoked_at is null and g.superseded_at is null and (g.expires_at is null or g.expires_at > now())) as active
       from permission.permission_grants g join core.actors a on a.id = g.actor_id
       where g.workspace_id = $1 and a.external_id = $2 order by g.id`, [workspace, sub]);
    return rows;
  }

  async function ruleAudit(ruleId: string) {
    const { rows } = await migrate.pool.query(
      `select event_type, actor_id, detail from core.audit_log
       where subject_id = $1 and event_type in ('rule_grant', 'rule_revoke') order by event_type, id`, [ruleId]);
    return rows;
  }

  async function system() {
    const id = await insertMsDirectly(db, workspace, randomUUID(), 'Rule revoke test system');
    systemIds.push(id);
    return id;
  }

  async function firstLogin() {
    const department = `department-${randomUUID()}`;
    const linked = await rule(department);
    const sub = randomUUID();
    await login(sub, department);
    const rows = await grants(sub);
    expect(rows).toEqual([expect.objectContaining({ department_rule_id: linked.id, active: true })]);
    return { department, linked, sub, first: defined(rows[0], 'initial rule grant') };
  }

  it('revokes each mismatching rule batch before granting the new department and preserves direct and approved grants', async () => {
    const department = randomUUID();
    const nextDepartment = randomUUID();
    const ruleSystem = await system();
    const directSystem = await system();
    const former = await rule(department, ['scope.read', 'voc.read'], {
      managed_system_id: ruleSystem, scope_kind: 'site', scope_site: 'Pilot Site',
    });
    const otherFormer = await rule(department);
    const next = await rule(nextDepartment);
    const sub = randomUUID();
    const session = await login(sub, department);
    const first = await grants(sub);
    expect(first).toHaveLength(3);
    expect(first.every((row) => row.active)).toBe(true);
    const actorId = defined(first[0], 'initial grant').actor_id;

    const direct = await adminRequest('POST', '/permissions/grants', {
      actor_id: actorId, capability: 'voc.read', managed_system_id: directSystem, reason: 'Direct grant test',
    });
    expect(direct.statusCode, direct.body).toBe(201);
    const pending = await oidc.inject({
      method: 'POST', url: '/permission-requests', headers: { cookie: session },
      payload: { requested_capability: 'survey.export', reason: 'Approval test' },
    });
    expect(pending.statusCode, pending.body).toBe(201);
    const approved = await adminRequest('POST', `/permissions/requests/${pending.json().id}/approve`, {
      expected_revision: 1, reason: 'Approved for the test recipient',
    });
    expect(approved.statusCode, approved.body).toBe(200);

    idp.respondWithUserInfo({ team_name: `  ${nextDepartment}  ` });
    await login(sub);
    const after = await grants(sub);
    for (const linked of [former, otherFormer]) {
      const originals = first.filter((row) => row.department_rule_id === linked.id);
      for (const row of originals) {
        expect(after).toContainEqual({
          ...row, active: false, revoked_at: expect.any(Date), revoked_by_actor_id: linked.created_by_actor_id,
        });
      }
      const revoked = (await ruleAudit(linked.id)).filter((row) => row.event_type === 'rule_revoke');
      expect(revoked).toEqual([{
        event_type: 'rule_revoke', actor_id: linked.created_by_actor_id, detail: {
          rule_id: linked.id, group_id: linked.groupId, department, current_department: nextDepartment,
          grantee_actor_id: actorId, grant_ids: originals.map(({ id }) => id),
        },
      }]);
    }
    expect(after.filter((row) => row.active)).toEqual(expect.arrayContaining([
      expect.objectContaining({ department_rule_id: next.id }),
      expect.objectContaining({ id: direct.json().id, department_rule_id: null }),
      expect.objectContaining({ id: approved.json().grant_id, department_rule_id: null }),
    ]));
    expect(after.filter((row) => row.active)).toHaveLength(3);
  });

  it('keeps the current department grants and audits a transition only once across repeat logins', async () => {
    const { department, linked, sub, first } = await firstLogin();
    const initialAudit = await ruleAudit(linked.id);
    await login(sub, `  ${department}  `);
    expect(await grants(sub)).toEqual([first]);
    expect(await ruleAudit(linked.id)).toEqual(initialAudit);

    const nextDepartment = department.toUpperCase();
    await login(sub, nextDepartment);
    const after = await grants(sub);
    expect(after).toEqual([{ ...first, active: false, revoked_at: expect.any(Date), revoked_by_actor_id: linked.created_by_actor_id }]);
    const audit = await ruleAudit(linked.id);
    expect(audit.map(({ event_type }) => event_type)).toEqual(['rule_grant', 'rule_revoke']);
    await login(sub, nextDepartment);
    expect(await grants(sub)).toEqual(after);
    expect(await ruleAudit(linked.id)).toEqual(audit);
  });

  it.each([
    { reason: 'missing ID Token and UserInfo claims', claim: undefined, userInfo: {} },
    { reason: 'blank ID Token and UserInfo claims', claim: '  \t ', userInfo: { team_name: '  ' } },
    { reason: 'UserInfo failure', claim: undefined, userInfo: 'error' },
  ] as const)('preserves grants for $reason until a department is known', async ({ claim, userInfo }) => {
    const { linked, sub, first } = await firstLogin();
    const initialAudit = await ruleAudit(linked.id);
    idp.respondWithUserInfo(userInfo);
    await login(sub, claim);
    expect(await grants(sub)).toEqual([first]);
    expect(await ruleAudit(linked.id)).toEqual(initialAudit);

    await login(sub, randomUUID());
    expect(await grants(sub)).toEqual([expect.objectContaining({ id: first.id, active: false, revoked_at: expect.any(Date) })]);
  });

  it('preserves a deleted rule grant while the department matches and revokes it when the claim changes', async () => {
    const { department, linked, sub, first } = await firstLogin();
    const initialAudit = await ruleAudit(linked.id);
    const deletion = await adminRequest('DELETE', `${rulesEndpoint}/${linked.id}`);
    expect(deletion.statusCode, deletion.body).toBe(204);
    expect(await grants(sub)).toEqual([first]);

    await login(sub, department);
    expect(await grants(sub)).toEqual([first]);
    expect(await ruleAudit(linked.id)).toEqual(initialAudit);

    await login(sub, randomUUID());
    expect(await grants(sub)).toEqual([expect.objectContaining({ id: first.id, active: false, revoked_at: expect.any(Date) })]);
    expect((await ruleAudit(linked.id)).map(({ event_type }) => event_type)).toEqual(['rule_grant', 'rule_revoke']);
  });

  it('issues a new grant after returning to the original department', async () => {
    const { department, linked, sub, first } = await firstLogin();
    const nextDepartment = randomUUID();
    const next = await rule(nextDepartment);
    await login(sub, nextDepartment);
    const nextGrant = defined((await grants(sub)).find((row) => row.department_rule_id === next.id && row.active), 'next rule grant');

    await login(sub, department);
    const rows = await grants(sub);
    expect(rows).toHaveLength(3);
    expect(rows).toContainEqual(expect.objectContaining({ id: first.id, active: false, revoked_at: expect.any(Date) }));
    expect(rows).toContainEqual(expect.objectContaining({ id: nextGrant.id, active: false, revoked_at: expect.any(Date) }));
    const active = rows.filter((row) => row.active);
    expect(active).toEqual([expect.objectContaining({ department_rule_id: linked.id })]);
    expect(active[0]?.id).not.toBe(first.id);
  });

  it('withdraws access on the next permission check from an already-open session', async () => {
    const department = randomUUID();
    const managedSystem = await system();
    await rule(department, ['voc.read', 'scope.read'], {
      managed_system_id: managedSystem, scope_kind: 'site', scope_site: 'Pilot Site',
    });
    const sub = randomUUID();
    const session = await login(sub, department);
    const check = async () => {
      const response = await oidc.inject({
        url: `/me/permissions/check?capability=voc.read&managed_system_id=${managedSystem}`,
        headers: { cookie: session },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().decision.allow;
    };

    const bootstrap = async () => {
      const response = await oidc.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie: session } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };

    expect(await check()).toBe(true);
    const before = await bootstrap();
    expect(before.session.scopes).toEqual([expect.objectContaining({ id: 'Pilot Site' })]);
    await login(sub, randomUUID());
    expect(await check()).toBe(false);
    const after = await bootstrap();
    expect(after.session.scopes).toEqual([]);
    expect(after.sessionVersion).not.toBe(before.sessionVersion);
  });
});
