import { randomUUID } from 'node:crypto';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow, insertDevActor } from '../../../test-support/actor-fixtures.js';
import { seedSecondWorkspace } from '../../../test-support/seed-second-workspace.js';
import { FakeOidcIdp } from '../../auth/__tests__/fake-oidc-idp.js';
import { parseScopeCatalog } from '../scope-catalog.js';

const workspace = process.env.WORKSPACE_ID ?? '';
const enabled = Boolean(workspace && process.env.DATABASE_URL && process.env.DATABASE_URL_MIGRATE);
const endpoint = '/permissions/department-rules';
const redirectUri = 'http://127.0.0.1:3011/auth/callback';
const clientId = 'rules-test';
const clientSecret = 'rules-test-secret';

function cookie(response: { headers: Record<string, unknown> }, name: string) {
  const header = response.headers['set-cookie'];
  const match = [header].flat().find((value) => typeof value === 'string' && value.startsWith(`${name}=`));
  if (typeof match !== 'string') throw new Error(`missing ${name} cookie`);
  return match.split(';')[0] ?? '';
}

describe.skipIf(!enabled)('Department rules (#2409)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let mock: FastifyInstance;
  let oidc: FastifyInstance;
  let idp: FakeOidcIdp;
  let admin: string;
  let user: string;
  const groupIds: string[] = [];
  const systemIds: string[] = [];
  const subjects = new Set<string>();
  const config = () => ({ ...loadConfig(), NODE_ENV: 'test' as const, AUTH_PROVIDER: 'mock' as const });
  const scopeCatalog = parseScopeCatalog([{ site: 'Pilot Site', label: 'Pilot Site', rooms: ['Pilot Room'] }]);

  async function mockLogin(app: FastifyInstance, externalId: string) {
    const res = await app.inject({ method: 'POST', url: '/auth/mock-login', payload: { external_id: externalId } });
    expect(res.statusCode).toBe(200);
    return cookie(res, SESSION_COOKIE_NAME);
  }

  function request(method: HTTPMethods, url: string, payload?: Record<string, unknown>, who = admin, app = mock) {
    return app.inject({ method, url, headers: { cookie: who }, ...(payload ? { payload } : {}) });
  }

  async function group(capabilities: string[], kind = 'operator') {
    const res = await request('POST', '/permission-groups', { name: randomUUID(), kind, capabilities });
    expect(res.statusCode).toBe(201);
    const created = res.json<{ id: string; name: string; updated_at: string }>();
    groupIds.push(created.id);
    return created;
  }

  async function rule(department: string, capabilities = ['workspace.read'], scope = {}) {
    const g = await group(capabilities);
    const res = await request('POST', endpoint, { department, permission_group_id: g.id, ...scope });
    expect(res.statusCode).toBe(201);
    return { group: g, id: res.json<{ id: string }>().id };
  }

  async function oidcLogin(sub: string, provider = idp, app = oidc) {
    subjects.add(sub);
    provider.setProfile({ sub, email: `${sub}@example.test` });
    const start = await app.inject('/auth/login');
    const callback = new URL(provider.authorize(String(start.headers.location)));
    const result = await app.inject({ url: `/auth/callback${callback.search}`, headers: {
      cookie: cookie(start, 'platform_oidc_tx'),
    } });
    expect(result.statusCode).toBe(302);
    return cookie(result, SESSION_COOKIE_NAME);
  }

  async function grants(sub: string) {
    const result = await db.pool.query(
      `select g.id, g.capability, g.permission_group_id, g.department_rule_id, g.scope_kind,
        g.scope_site, g.scope_room, g.managed_system_id, g.revoked_at, g.superseded_at,
        (g.expires_at is null or g.expires_at > now()) as unexpired from permission.permission_grants g
       join core.actors a on a.id = g.actor_id where a.workspace_id = $1 and a.external_id = $2
       order by g.capability`, [workspace, sub]);
    return result.rows;
  }

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL ?? '');
    migrate = createDb(process.env.DATABASE_URL_MIGRATE ?? '');
    mock = await buildServer({ config: config(), dbHandle: db, scopeCatalog });
    admin = await mockLogin(mock, 'mock-admin-1');
    const mockUser = await insertDevActor(db, workspace, `rule-user-${randomUUID()}`);
    subjects.add(mockUser.externalId);
    user = await mockLogin(mock, mockUser.externalId);
    idp = await FakeOidcIdp.start({ clientId, clientSecret, redirectUri });
    oidc = await buildServer({
      config: { ...config(), AUTH_PROVIDER: 'oidc', OIDC_ISSUER_URL: idp.issuer, OIDC_CLIENT_ID: clientId,
        OIDC_CLIENT_SECRET: clientSecret, OIDC_REDIRECT_URI: redirectUri, OIDC_DEPARTMENT_CLAIM: 'team_name' },
      dbHandle: db, scopeCatalog,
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
      if (migrate) {
        const { rows } = await migrate.pool.query<{ id: string }>(
          'select id from permission.department_rules where group_id = any($1::uuid[])', [groupIds]);
        const ruleIds = rows.map(({ id }) => id);
        await migrate.pool.query('delete from permission.permission_grants where department_rule_id = any($1::uuid[])', [ruleIds]);
        await migrate.pool.query('delete from permission.department_rules where id = any($1::uuid[])', [ruleIds]);
        await migrate.pool.query('delete from permission.permission_groups where id = any($1::uuid[])', [groupIds]);
        await migrate.pool.query('delete from core.audit_log where subject_id = any($1::uuid[])', [[...ruleIds, ...groupIds]]);
        await migrate.pool.query(`delete from core.sessions where actor_id in (
          select id from core.actors where workspace_id = $1 and external_id = any($2::text[])
        )`, [workspace, [...subjects]]);
        await migrate.pool.query('delete from core.actors where workspace_id = $1 and external_id = any($2::text[])',
          [workspace, [...subjects]]);
        await migrate.pool.query('delete from core.managed_systems where id = any($1::uuid[])', [systemIds]);
      }
    } finally {
      await db?.close();
      await migrate?.close();
    }
  });

  it('expands a mixed rule into Managed System and Site · room rows and audits only their first grant', async () => {
    const system = await db.pool.query<{ id: string }>(
      "insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, 'Pilot System') returning id",
      [workspace, randomUUID()]);
    const systemId = system.rows[0]?.id;
    if (!systemId) throw new Error('missing Managed System');
    systemIds.push(systemId);
    const scope = { scope_kind: 'site_room', scope_site: 'Pilot Site', scope_room: 'Pilot Room', managed_system_id: systemId };
    const linked = await rule('Pilot Department', ['voc.read', 'scope.read'], scope);
    const list = (await request('GET', endpoint)).json();
    expect(list.items).toContainEqual(expect.objectContaining({ id: linked.id, group_name: linked.group.name, ...scope }));
    const sub = randomUUID();
    idp.nextIdToken({ departmentClaims: { team_name: '  Pilot Department  ' } });
    idp.respondWithUserInfo({ team_name: 'Other Department' });
    await oidcLogin(sub);
    const rows = await grants(sub);
    expect(rows).toEqual([
      expect.objectContaining({ capability: 'scope.read', scope_kind: 'site_room', scope_site: 'Pilot Site',
        scope_room: 'Pilot Room', managed_system_id: null, permission_group_id: linked.group.id, department_rule_id: linked.id }),
      expect.objectContaining({ capability: 'voc.read', scope_kind: 'managed_system', managed_system_id: systemId,
        permission_group_id: linked.group.id, department_rule_id: linked.id }),
    ]);
    idp.nextIdToken({ departmentClaims: { team_name: 'Pilot Department' } });
    await oidcLogin(sub);
    expect(await grants(sub)).toEqual(rows);
    const audit = await migrate.pool.query(
      "select detail from core.audit_log where event_type = 'rule_grant' and subject_id = $1", [linked.id]);
    expect(audit.rows).toEqual([{ detail: expect.objectContaining({
      rule_id: linked.id, group_id: linked.group.id, department: 'Pilot Department',
      grant_ids: expect.arrayContaining(rows.map((row) => row.id)),
    }) }]);
  });

  it.each(['different case', 'missing', 'blank'])(
    'grants nothing for a %s claim', async (kind) => {
      const department = `Pilot Department ${randomUUID()}`;
      const linked = await rule(department);
      const sub = randomUUID();
      if (kind !== 'missing') {
        const value = kind === 'different case' ? department.toLowerCase() : ' \t ';
        idp.nextIdToken({ departmentClaims: { team_name: value } });
      }
      await oidcLogin(sub);
      expect(await grants(sub)).toEqual([]);
      const matchingSub = randomUUID();
      idp.nextIdToken({ departmentClaims: { team_name: department } });
      await oidcLogin(matchingSub);
      expect(await grants(matchingSub)).toEqual([
        expect.objectContaining({ capability: 'workspace.read', department_rule_id: linked.id }),
      ]);
    },
  );

  it.each(['unchanged emails', 'changed emails'])('grants both concurrent admin logins with %s', async (profiles) => {
    const otherIdp = await FakeOidcIdp.start({ clientId, clientSecret, redirectUri });
    let otherOidc: FastifyInstance | undefined;
    try {
      otherOidc = await buildServer({
        config: { ...config(), AUTH_PROVIDER: 'oidc', OIDC_ISSUER_URL: otherIdp.issuer, OIDC_CLIENT_ID: clientId,
          OIDC_CLIENT_SECRET: clientSecret, OIDC_REDIRECT_URI: redirectUri, OIDC_DEPARTMENT_CLAIM: 'team_name' },
        dbHandle: db, scopeCatalog,
      });

      const permissionGroup = await group(['workspace.read']);
      const initialUpdatedAt = new Date('2020-01-01T00:00:00Z');
      const profilesChanged = profiles === 'changed emails';
      const addAdmin = async (provider: FakeOidcIdp) => {
        const sub = randomUUID();
        const department = randomUUID();
        const email = `${sub}@example.test`;
        subjects.add(sub);
        const { id } = await insertActorRow(db, { workspaceId: workspace, externalId: sub,
          email: profilesChanged ? `old-${email}` : email, displayName: sub, roleLevel: 'admin' });
        const session = await mockLogin(mock, sub);
        await db.pool.query('update core.actors set department = $1, updated_at = $2 where id = $3',
          [department, initialUpdatedAt, id]);
        provider.setProfile({ name: sub });
        provider.nextIdToken({ departmentClaims: { team_name: department } });
        return { id, department, session, sub, email };
      };
      const first = await addAdmin(idp);
      const second = await addAdmin(otherIdp);
      const addRule = async (department: string, authorSession: string) => {
        const res = await request('POST', endpoint, { department, permission_group_id: permissionGroup.id }, authorSession);
        expect(res.statusCode).toBe(201);
        return res.json<{ id: string }>().id;
      };
      const firstRule = await addRule(first.department, second.session);
      const secondRule = await addRule(second.department, first.session);
      const blocker = await db.pool.connect();
      const startLogins = () => Promise.allSettled([oidcLogin(first.sub), oidcLogin(second.sub, otherIdp, otherOidc)]);
      let logins: ReturnType<typeof startLogins> | undefined;
      try {
        const blockerIdentity = await blocker.query<{ pid: number }>('select pg_backend_pid() as pid');
        await blocker.query('begin');
        await blocker.query('select id from permission.department_rules where id = any($1::uuid[]) for update',
          [[firstRule, secondRule]]);

        logins = startLogins();
        // Read each lock snapshot outside the holding transaction so newly opened connections are visible.
        await expect.poll(async () => {
          const { rows } = await db.pool.query<{ waiting: number }>(`select count(*)::int as waiting
            from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))`, [blockerIdentity.rows[0]?.pid]);
          return rows[0]?.waiting;
        }, { timeout: 5_000 }).toBe(2);
      } finally {
        try {
          await blocker.query('rollback');
        } finally {
          blocker.release();
        }
        await logins;
      }

      const [firstLogin, secondLogin] = await logins;
      for (const [recipient, ruleId, login, creatorId] of [
        [first, firstRule, firstLogin, second.id], [second, secondRule, secondLogin, first.id],
      ] as const) {
        if (login.status === 'rejected') throw login.reason;
        const me = await request('GET', '/me', undefined, login.value, oidc);
        expect(me.statusCode).toBe(200);
        expect(me.json().actor).toMatchObject({ id: recipient.id, email: recipient.email });
        expect(await grants(recipient.sub)).toEqual([
          expect.objectContaining({ capability: 'workspace.read', department_rule_id: ruleId }),
        ]);
        const audit = await migrate.pool.query(
          "select actor_id from core.audit_log where event_type = 'rule_grant' and subject_id = $1", [ruleId]);
        expect(audit.rows).toEqual([{ actor_id: creatorId }]);
        if (!profilesChanged) {
          const actor = await db.pool.query('select updated_at from core.actors where id = $1', [recipient.id]);
          expect(actor.rows).toEqual([{ updated_at: initialUpdatedAt }]);
        }
      }
    } finally {
      await otherOidc?.close();
      await otherIdp.close();
    }
  }, 15_000);

  it('skips a row the recipient’s Role Level cannot hold and grants the remaining row', async () => {
    const department = 'Role Test Department';
    const linked = await rule(department, ['workspace.read', 'lifecycle.issue.triage']);
    const sub = randomUUID();
    idp.nextIdToken({ departmentClaims: { team_name: department } });
    await oidcLogin(sub);
    expect(await grants(sub)).toEqual([
      expect.objectContaining({ capability: 'workspace.read', department_rule_id: linked.id }),
    ]);
  });

  it('uses UserInfo with the configured key and preserves the last known department during a failed lookup', async () => {
    const department = 'Fallback Department';
    await rule(department);
    const sub = randomUUID();
    idp.respondWithUserInfo({ team_name: department, deptname: 'Other' });
    await oidcLogin(sub);
    expect(await grants(sub)).toHaveLength(1);
    const pending = await rule(department, ['scope.read'], { scope_kind: 'site', scope_site: 'Pilot Site' });
    idp.respondWithUserInfo('error');
    await oidcLogin(sub);
    expect(await grants(sub)).toHaveLength(1);
    const actor = await db.pool.query('select department from core.actors where workspace_id = $1 and external_id = $2', [workspace, sub]);
    expect(actor.rows).toEqual([{ department }]);
    idp.respondWithUserInfo({ team_name: department });
    await oidcLogin(sub);
    expect(await grants(sub)).toContainEqual(expect.objectContaining({ department_rule_id: pending.id }));
  });

  it.each([
    ['personal group', 'personal', 'workspace.read'],
    ['sensitive group', 'operator', 'survey.export'],
    ['workspace admin group', 'operator', 'workspace.admin'],
    ['scope mismatch', 'operator', 'scope.read'],
  ])('rejects a %s', async (_name, kind, capability) => {
    const g = await group([capability], kind);
    const res = await request('POST', endpoint, { department: randomUUID(), permission_group_id: g.id });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('validation.failed');
  });

  it('requires workspace.admin and keeps another workspace’s rule invisible', async () => {
    const linked = await rule(randomUUID());
    expect((await request('GET', endpoint, undefined, user)).json().code).toBe('permission.denied');
    const second = await seedSecondWorkspace(db);
    const other = await buildServer({ config: { ...config(), WORKSPACE_ID: second.workspaceId }, dbHandle: db });
    try {
      const otherAdmin = await mockLogin(other, 'mock-admin-2');
      expect((await request('GET', endpoint, undefined, otherAdmin, other)).json().items).toEqual([]);
      expect((await request('DELETE', `${endpoint}/${linked.id}`, undefined, otherAdmin, other)).statusCode).toBe(404);
      expect((await request('POST', endpoint, { department: randomUUID(), permission_group_id: linked.group.id },
        otherAdmin, other)).statusCode).toBe(404);
    } finally {
      await other.close();
    }
  });

  it.each(['survey.export', 'workspace.admin'])('refuses linked-group edits adding %s', async (capability) => {
    const linked = await rule(randomUUID());
    const res = await request('PATCH', `/permission-groups/${linked.group.id}`, {
      expected_updated_at: linked.group.updated_at, capabilities: ['workspace.read', capability],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('validation.failed');
  });

  it('rejects duplicate live rules and archive until deletion, then preserves old grants and stops new grants', async () => {
    const department = 'Mock Department';
    const linked = await rule(department);
    const body = { department, permission_group_id: linked.group.id };
    expect((await request('POST', endpoint, body)).statusCode).toBe(422);
    const archive = () => request('POST', `/permission-groups/${linked.group.id}/archive`, {
      expected_updated_at: linked.group.updated_at,
    });
    expect((await archive()).statusCode).toBe(422);
    const first = await insertDevActor(db, workspace, `rule-first-${randomUUID()}`);
    subjects.add(first.externalId);
    await mockLogin(mock, first.externalId);
    await mockLogin(mock, 'mock-admin-1');
    expect(await grants('mock-admin-1')).toContainEqual(expect.objectContaining({ department_rule_id: linked.id }));
    const activeGrant = expect.objectContaining({ department_rule_id: linked.id, revoked_at: null,
      superseded_at: null, unexpired: true });
    const retained = await grants(first.externalId);
    expect(retained).toEqual([activeGrant]);
    expect((await request('DELETE', `${endpoint}/${linked.id}`)).statusCode).toBe(204);
    const second = await insertDevActor(db, workspace, `rule-second-${randomUUID()}`);
    subjects.add(second.externalId);
    await mockLogin(mock, second.externalId);
    expect(await grants(second.externalId)).toEqual([]);
    expect(await grants(first.externalId)).toEqual(retained);
    const audit = await migrate.pool.query(
      'select event_type from core.audit_log where subject_id = $1 and event_type = any($2::text[])',
      [linked.id, ['permission_department_rule_created', 'permission_department_rule_deleted']]);
    expect(audit.rows.map(({ event_type }) => event_type).sort()).toEqual([
      'permission_department_rule_created', 'permission_department_rule_deleted',
    ]);
    expect((await request('POST', endpoint, body)).statusCode).toBe(201);
  });

  it.each(['survey.export', 'workspace.admin'])('fails closed at login if a linked group is later found to contain %s', async (capability) => {
    const department = randomUUID();
    const linked = await rule(department);
    await db.pool.query('insert into permission.permission_group_capabilities (group_id, capability) values ($1, $2)',
      [linked.group.id, capability]);
    const sub = randomUUID();
    idp.nextIdToken({ departmentClaims: { team_name: department } });
    await oidcLogin(sub);
    expect(await grants(sub)).toEqual([]);
  });
});
