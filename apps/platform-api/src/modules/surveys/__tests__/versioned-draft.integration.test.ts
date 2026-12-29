import { randomUUID } from 'node:crypto';
import {
  type EntityLinkDto,
  type SurveyDetailDto,
  surveyDetailDtoSchema,
} from '@ap/feature-shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActorRole } from '../../../cli/set-actor-role.js';
import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb, dbOnClient } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow, insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, extractSessionCookie, loginAs, testClientAddress } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { uid } from '../../../test-support/ids.js';
import { LOCK_OBSERVATION_MS, afterLockWait, whileLockHeld } from '../../../test-support/lock-wait.js';
import { expireCapabilityGrant, grantCapability } from '../../../test-support/permissions-fixtures.js';
import {
  cleanupSystemRecoveryFixtures,
  deleteRecoveryFixtureParents,
} from '../../../test-support/recovery-fixtures.js';
import { insertTaskRow } from '../../../test-support/task-fixtures.js';
import { FakeOidcIdp } from '../../auth/__tests__/fake-oidc-idp.js';
import * as departmentRuleModule from '../../permissions/department-rule-service.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspaceId = process.env.WORKSPACE_ID ?? '';

const question = (id: string = randomUUID()) => ({ id, kind: 'text', prompt: 'What changed?' });
const draftBody = { title: 'Draft survey', description: null, questions: [] };
type DraftDetail = SurveyDetailDto & { outcome_task_link: EntityLinkDto | null };

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('versioned Survey drafts (#4989)', () => {
  let appDb: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let admin: string;
  let adminId: string;
  let adminExternalId: string;
  let systemId: string;
  let slug: string;
  const actorIds: string[] = [];
  const ruleGroupIds: string[] = [];

  beforeAll(async () => {
    appDb = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: appDb });
    await app.ready();
    slug = uid('it-versioned-survey-draft');
    systemId = await insertMsDirectly(migrate, workspaceId, slug, 'Draft Survey system');
  });

  beforeEach(async () => {
    adminExternalId = uid('mock-admin-draft');
    const actor = await insertActorRow(migrate, { workspaceId, externalId: adminExternalId, roleLevel: 'admin' });
    adminId = actor.id;
    actorIds.push(adminId);
    admin = await loginAs(app, adminExternalId);
  });

  afterAll(async () => {
    try {
      if (!migrate || !systemId) return;
      await cleanupSystemRecoveryFixtures(migrate, workspaceId, slug);
      const surveys = 'select id from survey.surveys where workspace_id=$1 and primary_managed_system_id=$2';
      await migrate.pool.query(
        `delete from core.audit_log where workspace_id=$1 and (
          subject_id in (${surveys})
          or detail->>'survey_id' in (select id::text from (${surveys}) s)
          or subject_id in (select id from core.entity_links where source_id in (${surveys}))
          or actor_id=any($3::uuid[])
          or (event_type='actor_role_changed' and subject_id=any($3::uuid[]))
        )`,
        [workspaceId, systemId, actorIds],
      );
      await migrate.pool.query(`delete from core.entity_links where source_id in (${surveys})`, [workspaceId, systemId]);
      await migrate.pool.query(`delete from survey.survey_questions where survey_id in (${surveys}) and branch_depth=1`, [workspaceId, systemId]);
      await migrate.pool.query(`delete from survey.survey_questions where survey_id in (${surveys})`, [workspaceId, systemId]);
      await migrate.pool.query('delete from survey.surveys where workspace_id=$1 and primary_managed_system_id=$2', [workspaceId, systemId]);
      await migrate.pool.query('delete from task.tasks where workspace_id=$1 and primary_managed_system_id=$2', [workspaceId, systemId]);
      await migrate.pool.query('delete from core.idempotency_keys where actor_id=any($1::uuid[])', [actorIds]);
      await migrate.pool.query('delete from permission.permission_grants where workspace_id=$1 and managed_system_id=$2', [workspaceId, systemId]);
      await migrate.pool.query('delete from permission.department_rules where group_id=any($1::uuid[])', [ruleGroupIds]);
      await migrate.pool.query('delete from permission.permission_groups where id=any($1::uuid[])', [ruleGroupIds]);
      await migrate.pool.query('delete from core.sessions where actor_id=any($1::uuid[])', [actorIds]);
      await migrate.pool.query('delete from core.rate_limits where key=any($1::text[])', [actorIds.map((id) => `${workspaceId}:${id}`)]);
      await migrate.pool.query('delete from core.actors where id=any($1::uuid[])', [actorIds]);
      await deleteRecoveryFixtureParents(migrate, 'delete from core.managed_systems where id=$1', [systemId]);
    } finally {
      await app?.close();
      await appDb?.close();
      await migrate?.close();
    }
  });

  async function developer(manage: boolean) {
    const actor = await insertDevActor(migrate, workspaceId, uid(slug));
    actorIds.push(actor.id);
    await grantCapability(migrate, workspaceId, actor.id, 'survey.read', systemId, adminId);
    if (manage) {
      await grantCapability(migrate, workspaceId, actor.id, 'survey.manage', systemId, adminId);
    }
    return loginAs(app, actor.externalId);
  }

  function request(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    { body, version, key, cookie = admin }: {
      body?: object;
      version?: string;
      key?: boolean | string;
      cookie?: string;
    } = {},
  ) {
    const headers: Record<string, string> = { cookie: `${SESSION_COOKIE_NAME}=${cookie}` };
    if (version !== undefined) headers['if-match'] = version;
    if (key) headers['idempotency-key'] = key === true ? randomUUID() : key;
    return app.inject({ method, url, headers, ...(body ? { payload: body } : {}) });
  }

  async function createDraft(taskId?: string) {
    const response = await request('POST', '/surveys', {
      key: true,
      body: {
        type: 'outcome',
        title: draftBody.title,
        primary_managed_system_id: systemId,
        responses_identity_protected: true,
        ...(taskId ? { outcome_task_id: taskId } : {}),
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string; updated_at: string }>();
  }

  function save(survey: { id: string; updated_at: string }, body: object, cookie = admin) {
    return request('PUT', `/surveys/${survey.id}/draft`, { body, version: survey.updated_at, cookie });
  }

  async function get(id: string, cookie = admin) {
    const response = await request('GET', `/surveys/${id}`, { cookie });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<DraftDetail>();
  }

  async function legacyQuestion(id: string) {
    const response = await request('POST', `/surveys/${id}/questions`, {
      key: true, body: { kind: 'text', prompt: 'Original question' },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string }>();
  }

  async function task() {
    return insertTaskRow(migrate, {
      workspaceId, primaryManagedSystemId: systemId, createdBy: adminId,
    });
  }

  async function scopedManager() {
    const actor = await insertDevActor(migrate, workspaceId, uid(slug));
    actorIds.push(actor.id);
    const read = await grantCapability(migrate, workspaceId, actor.id, 'survey.read', systemId, adminId);
    const manage = await grantCapability(migrate, workspaceId, actor.id, 'survey.manage', systemId, adminId);
    return { id: actor.id, cookie: await loginAs(app, actor.externalId), grants: { read, manage } };
  }

  function keyedSave(
    survey: { id: string; updated_at: string },
    body: object,
    key: string,
    cookie = admin,
  ) {
    return app.inject({
      method: 'PUT',
      url: `/surveys/${survey.id}/draft`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'if-match': survey.updated_at,
        'idempotency-key': key,
      },
      payload: body,
    });
  }

  async function surveyUpdateAudits(id: string) {
    const result = await migrate.pool.query<{ id: string }>(
      "select id from core.audit_log where workspace_id=$1 and subject_id=$2 and event_type='survey_updated' order by id",
      [workspaceId, id],
    );
    return result.rows;
  }

  function demoteAdmin() {
    return setActorRole(migrate, { workspaceId, externalId: adminExternalId, role: 'user' });
  }

  it.each(['unkeyed save', 'keyed first save', 'matched replay'] as const)(
    'completes a %s alongside an email-changing sign-in with a System grant',
    { timeout: 20_000 },
    async (mode) => {
      const draft = await createDraft();
      // Keep the version ahead of the clock so a single update advances it by exactly one millisecond.
      await migrate.pool.query("update survey.surveys set updated_at=now() + interval '1 hour' where id=$1", [draft.id]);
      const survey = await get(draft.id);
      const added = question();
      const body = { ...draftBody, title: 'Saved alongside sign-in', questions: [added] };
      const key = mode === 'unkeyed save' ? false : randomUUID();
      const saveDraft = () => request('PUT', `/surveys/${survey.id}/draft`, { body, version: survey.updated_at, key });
      const first = mode === 'matched replay' ? await saveDraft() : undefined;
      if (first) expect(first.statusCode, first.body).toBe(200);

      const authorExternalId = uid('mock-rule-author');
      const author = await insertActorRow(migrate, { workspaceId, externalId: authorExternalId, roleLevel: 'admin' });
      actorIds.push(author.id);
      const authorCookie = await loginAs(app, authorExternalId);
      const department = uid('draft-sign-in');
      const group = await request('POST', '/permission-groups', {
        cookie: authorCookie, body: { name: department, kind: 'operator', capabilities: ['finding.read'] },
      });
      expect(group.statusCode, group.body).toBe(201);
      const groupId = group.json<{ id: string }>().id;
      ruleGroupIds.push(groupId);
      const rule = await request('POST', '/permissions/department-rules', {
        cookie: authorCookie, body: { department, permission_group_id: groupId, managed_system_id: systemId },
      });
      expect(rule.statusCode, rule.body).toBe(201);
      const ruleId = rule.json<{ id: string }>().id;

      const draftAudits = async () => (await migrate.pool.query(
        `select id, event_type, subject_id from core.audit_log
         where workspace_id=$1 and (subject_id=$2 and event_type='survey_updated' or subject_id=$3)
         order by event_type, id`,
        [workspaceId, survey.id, added.id],
      )).rows;
      const beforeAudits = await draftAudits();
      const clientId = 'draft-sign-in-test';
      const clientSecret = 'draft-sign-in-test-secret';
      const redirectUri = 'http://127.0.0.1:3011/auth/callback';
      const idp = await FakeOidcIdp.start({ clientId, clientSecret, redirectUri });
      let oidc: FastifyInstance | undefined;
      let pending: ReturnType<typeof saveDraft> | undefined;
      let attempts = 0;
      let observedActorWait = false;
      try {
        const createRules = departmentRuleModule.createDepartmentRuleService;
        const factory = vi.spyOn(departmentRuleModule, 'createDepartmentRuleService').mockImplementationOnce((deps) => {
          const service = createRules(deps);
          const applyAtLogin: typeof service.applyAtLogin = async (tx, login) => {
            attempts += 1;
            if (attempts === 1) {
              const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
              const pid = defined(rows[0]).pid;
              pending = saveDraft();
              pending.catch(() => undefined);
              await vi.waitFor(async () => {
                const blocked = await migrate.pool.query(
                  'select pid from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))', [pid],
                );
                expect(blocked.rowCount, 'draft save blocked by sign-in').toBe(1);
              }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
              observedActorWait = true;
            }
            await service.applyAtLogin(tx, login);
          };
          return { ...service, applyAtLogin };
        });
        try {
          oidc = await buildServer({
            config: {
              ...loadConfig(), AUTH_PROVIDER: 'oidc', OIDC_ISSUER_URL: idp.issuer,
              OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret,
              OIDC_REDIRECT_URI: redirectUri, OIDC_DEPARTMENT_CLAIM: 'team_name',
            },
            dbHandle: appDb,
          });
        } finally {
          factory.mockRestore();
        }
        const email = `${adminExternalId}@example.test`;
        idp.setProfile({ sub: adminExternalId, email, name: adminExternalId });
        idp.nextIdToken({ departmentClaims: { team_name: department } });
        const remoteAddress = testClientAddress(adminExternalId);
        const start = await oidc.inject({ url: '/auth/login', remoteAddress });
        const callback = new URL(idp.authorize(defined(start.headers.location)));
        const signedIn = await oidc.inject({
          url: `/auth/callback${callback.search}`, remoteAddress,
          cookies: Object.fromEntries(start.cookies.map(({ name, value }) => [name, value])),
        });
        const saved = await defined(pending, 'draft save started by the rule step');

        expect(observedActorWait, 'PostgreSQL observed the save waiting for sign-in').toBe(true);
        expect(attempts, 'department rule attempts').toBe(1);
        expect(signedIn.statusCode, signedIn.body).toBe(302);
        const newSession = defined(extractSessionCookie(signedIn.headers['set-cookie']), 'sign-in session cookie');
        const me = await oidc.inject({ url: '/me', cookies: { [SESSION_COOKIE_NAME]: newSession }, remoteAddress });
        expect(me.statusCode, me.body).toBe(200);
        expect(me.json()).toMatchObject({ actor: { id: adminId, email } });
        const grants = await migrate.pool.query(
          `select department_rule_id from permission.permission_grants
           where workspace_id=$1 and actor_id=$2 and managed_system_id=$3 and capability='finding.read'
             and revoked_at is null and superseded_at is null and (expires_at is null or expires_at > now())`,
          [workspaceId, adminId, systemId],
        );
        expect(grants.rows).toEqual([{ department_rule_id: ruleId }]);

        expect(saved.statusCode, saved.body).toBe(200);
        const committed = saved.json<DraftDetail>();
        expect(committed).toMatchObject({ title: body.title, questions: [added] });
        expect(Date.parse(committed.updated_at) - Date.parse(survey.updated_at)).toBe(1);
        expect(await get(survey.id)).toEqual(committed);
        const audits = await draftAudits();
        expect(audits).toMatchObject([
          { event_type: 'survey_question_created', subject_id: added.id },
          { event_type: 'survey_updated', subject_id: survey.id },
        ]);
        if (first) {
          expect(committed).toEqual(first.json());
          expect(audits).toEqual(beforeAudits);
        }
      } finally {
        await pending?.catch(() => undefined);
        try {
          await oidc?.close();
        } finally {
          await idp.close();
        }
      }
    },
  );

  it('refuses a draft save after an in-flight Managed System archive commits', async () => {
    const archivedSystem = await insertMsDirectly(migrate, workspaceId, uid(slug), 'System to archive');
    try {
      const created = await request('POST', '/surveys', {
        key: true,
        body: {
          type: 'outcome', title: draftBody.title, primary_managed_system_id: archivedSystem,
          responses_identity_protected: true,
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const survey = created.json<{ id: string; updated_at: string }>();
      const before = await get(survey.id);
      const added = question();
      const response = await whileLockHeld(
        migrate.pool,
        ['update core.managed_systems set archived_at=now() where workspace_id=$1 and id=$2', [workspaceId, archivedSystem]],
        async ({ waitForBlocked, commit, release }) => {
          const pending = save(survey, { ...draftBody, title: 'Must not persist', questions: [added] });
          pending.catch(() => undefined);
          try {
            await waitForBlocked(1);
            await commit();
          } finally {
            await release();
            await pending;
          }
          return pending;
        },
      );
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: 'conflict.parent_archived' });
      expect(await get(survey.id)).toEqual(before);
      expect(await surveyUpdateAudits(survey.id)).toEqual([]);
      const questionAudits = await migrate.pool.query(
        'select id from core.audit_log where workspace_id=$1 and subject_id=$2', [workspaceId, added.id],
      );
      expect(questionAudits.rows).toEqual([]);
    } finally {
      await migrate.pool.query(
        'delete from survey.survey_questions where survey_id in (select id from survey.surveys where primary_managed_system_id=$1)',
        [archivedSystem],
      );
      await migrate.pool.query('delete from survey.surveys where primary_managed_system_id=$1', [archivedSystem]);
      await deleteRecoveryFixtureParents(migrate, 'delete from core.managed_systems where id=$1', [archivedSystem]);
    }
  });

  it('replays the original committed draft save without advancing its version or auditing twice', async () => {
    const survey = await createDraft();
    const body = { ...draftBody, title: 'Stored save', questions: [question()] };
    const key = randomUUID();
    const first = await keyedSave(survey, body, key);
    expect(first.statusCode, first.body).toBe(200);
    const committed = first.json<DraftDetail>();
    const audits = await surveyUpdateAudits(survey.id);
    expect(audits).toHaveLength(1);

    const replay = await keyedSave(survey, body, key);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(committed);
    expect(await get(survey.id)).toEqual(committed);
    expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
  });

  it.each(['same draft', 'different drafts'] as const)(
    'serializes concurrent UUID spellings for the %s',
    async (target) => {
      const firstDraft = await createDraft();
      const secondDraft = target === 'same draft' ? firstDraft : await createDraft();
      const key = `a${randomUUID().slice(1)}`;
      const body = { ...draftBody, title: 'Saved with one key' };

      const [first, second] = await whileLockHeld(
        migrate.pool,
        ['select id from survey.surveys where workspace_id=$1 and id=any($2::uuid[]) for update', [
          workspaceId, [firstDraft.id, secondDraft.id],
        ]],
        async ({ waitForBlocked, release }) => {
          const pending = [keyedSave(firstDraft, body, key)];
          try {
            await waitForBlocked(1);
            pending.push(keyedSave(secondDraft, body, key.toUpperCase()));
            // Both commands queue before either can write its receipt. A canonical key makes the second wait on the first.
            await waitForBlocked(2);
          } finally {
            await release();
            await Promise.allSettled(pending);
          }
          return [await defined(pending[0]), await defined(pending[1])] as const;
        },
      );

      expect(first.statusCode, first.body).toBe(200);
      const committed = first.json<DraftDetail>();
      expect(await get(firstDraft.id)).toEqual(committed);
      expect(await surveyUpdateAudits(firstDraft.id)).toHaveLength(1);
      if (target === 'same draft') {
        expect(second.statusCode, second.body).toBe(200);
        expect(second.json()).toEqual(committed);
      } else {
        expect(second.statusCode, second.body).toBe(409);
        expect(second.json()).toMatchObject({ code: 'conflict.idempotency_key_reuse' });
        expect(await get(secondDraft.id)).toMatchObject({
          title: draftBody.title, updated_at: secondDraft.updated_at,
        });
        expect(await surveyUpdateAudits(secondDraft.id)).toEqual([]);
      }
      const receipts = await migrate.pool.query(
        'select 1 from core.idempotency_keys where actor_id=$1 and key=$2', [adminId, key],
      );
      expect(receipts.rowCount).toBe(1);
    },
  );

  it('replays a draft detail larger than the default 16 KiB response bound', async () => {
    const survey = await createDraft();
    const key = randomUUID();
    const questions = [{ ...question(), prompt: 'Long question prompt. '.repeat(1024) }];
    const body = { ...draftBody, questions };

    const first = await keyedSave(survey, body, key);
    expect(first.statusCode).toBe(200);
    expect(Buffer.byteLength(first.body, 'utf8')).toBeGreaterThan(16 * 1024);
    const committed = first.json<DraftDetail>();
    expect(committed.questions).toMatchObject(questions);
    const audits = await surveyUpdateAudits(survey.id);
    expect(audits).toHaveLength(1);

    const replay = await keyedSave(survey, body, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(committed);
    expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
  });

  it.each(['body', 'version', 'Survey'] as const)('rejects a committed draft key reused with a different %s', async (changed) => {
    const survey = await createDraft();
    const key = randomUUID();
    const first = await keyedSave(survey, draftBody, key);
    expect(first.statusCode, first.body).toBe(200);
    const committed = first.json<DraftDetail>();
    const target = changed === 'Survey' ? await createDraft() : changed === 'version' ? committed : survey;
    const body = changed === 'body' ? { ...draftBody, title: 'Reused key' } : draftBody;

    const replay = await keyedSave(target, body, key);
    expect(replay.statusCode, replay.body).toBe(409);
    expect(replay.json()).toMatchObject({ code: 'conflict.idempotency_key_reuse' });
    expect(await get(target.id)).toMatchObject({
      updated_at: changed === 'Survey' ? target.updated_at : committed.updated_at,
    });
  });

  it('rejects a malformed optional draft key before saving', async () => {
    const survey = await createDraft();
    const response = await keyedSave(survey, draftBody, 'invalid');
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.malformed_idempotency_key' });
    expect(await get(survey.id)).toMatchObject({ updated_at: survey.updated_at });
  });

  it.each([
    { grant: 'read', status: 404, code: 'not_found.record' },
    { grant: 'manage', status: 403, code: 'permission.denied' },
  ] as const)('refuses a draft replay after survey.$grant ends', async ({ grant, status, code }) => {
    const survey = await createDraft();
    const manager = await scopedManager();
    const key = randomUUID();
    const first = await keyedSave(survey, draftBody, key, manager.cookie);
    expect(first.statusCode, first.body).toBe(200);
    const authorizedReplay = await keyedSave(survey, draftBody, key, manager.cookie);
    expect(authorizedReplay.statusCode, authorizedReplay.body).toBe(200);
    expect(authorizedReplay.json()).toEqual(first.json());
    await expireCapabilityGrant(migrate, manager.grants[grant]);

    const replay = await keyedSave(survey, draftBody, key, manager.cookie);
    expect(replay.statusCode, replay.body).toBe(status);
    expect(replay.json()).toMatchObject({ code });
    expect(replay.body).not.toContain(first.json<DraftDetail>().updated_at);
  });

  it('filters the stored draft Task link when Task read access ends before replay', async () => {
    const measured = await task();
    const survey = await createDraft(measured.id);
    const manager = await scopedManager();
    const taskRead = await grantCapability(migrate, workspaceId, manager.id, 'finding.read', systemId, adminId);
    const key = randomUUID();
    const first = await keyedSave(survey, draftBody, key, manager.cookie);
    expect(first.statusCode, first.body).toBe(200);
    const committed = first.json<DraftDetail>();
    expect(committed.outcome_task_link).toMatchObject({ visibility_state: 'allowed', target_id: measured.id });
    await expireCapabilityGrant(migrate, taskRead);

    const replay = await keyedSave(survey, draftBody, key, manager.cookie);
    expect(replay.statusCode, replay.body).toBe(200);
    const current = await get(survey.id, manager.cookie);
    expect(current.outcome_task_link).toMatchObject({ visibility_state: 'hidden' });
    expect(replay.json()).toEqual({ ...committed, outcome_task_link: current.outcome_task_link });
    expect(replay.body).not.toContain(measured.id);
  });

  it('refuses a draft save when survey.manage ends during the Managed System lock wait', async () => {
    const survey = await createDraft();
    const manager = await scopedManager();
    const before = await get(survey.id, manager.cookie);
    const audits = await surveyUpdateAudits(survey.id);
    const body = { ...draftBody, title: 'Must not persist', questions: [question()] };

    const response = await afterLockWait(
      migrate.pool,
      ['select id from core.managed_systems where workspace_id=$1 and id=$2 for update', [workspaceId, systemId]],
      () => save(survey, body, manager.cookie),
      () => expireCapabilityGrant(migrate, manager.grants.manage),
    );
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: 'permission.denied' });
    expect(await get(survey.id, manager.cookie)).toEqual(before);
    expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
    const questionAudits = await migrate.pool.query(
      'select id from core.audit_log where workspace_id=$1 and subject_id=$2',
      [workspaceId, defined(body.questions[0]).id],
    );
    expect(questionAudits.rows).toEqual([]);
  });

  it.each(['keyed', 'unkeyed'] as const)(
    'refuses a %s draft save after Admin demotion during the Managed System lock wait',
    async (mode) => {
      const survey = await createDraft();
      const observer = await developer(false);
      const before = await get(survey.id, observer);
      const audits = await surveyUpdateAudits(survey.id);
      const response = await afterLockWait(
        migrate.pool,
        ['select id from core.managed_systems where workspace_id=$1 and id=$2 for update', [workspaceId, systemId]],
        () => request('PUT', `/surveys/${survey.id}/draft`, {
          body: { ...draftBody, title: 'Must not persist' }, version: survey.updated_at, key: mode === 'keyed',
        }),
        demoteAdmin,
      );

      expect(response.statusCode, response.body).toBe(404);
      expect(response.json()).toMatchObject({ code: 'not_found.record' });
      expect(await get(survey.id, observer)).toEqual(before);
      expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
      const receipts = await migrate.pool.query(
        'select 1 from core.idempotency_keys where actor_id=$1', [adminId],
      );
      // Only the create command owns a receipt before this attempt.
      expect(receipts.rowCount).toBe(1);
    },
  );

  it('refuses a matched draft replay after Admin demotion during the Survey lock wait', async () => {
    const survey = await createDraft();
    const body = { ...draftBody, title: 'Stored success' };
    const key = randomUUID();
    const first = await keyedSave(survey, body, key);
    expect(first.statusCode, first.body).toBe(200);
    const observer = await developer(false);
    const before = await get(survey.id, observer);
    const audits = await surveyUpdateAudits(survey.id);

    const replay = await afterLockWait(
      migrate.pool,
      ['select id from survey.surveys where workspace_id=$1 and id=$2 for update', [workspaceId, survey.id]],
      () => keyedSave(survey, body, key),
      demoteAdmin,
    );

    expect(replay.statusCode, replay.body).toBe(404);
    expect(replay.json()).toMatchObject({ code: 'not_found.record' });
    expect(replay.body).not.toContain(body.title);
    expect(await get(survey.id, observer)).toEqual(before);
    expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
  });

  it('waits for an in-flight Admin demotion before judging a draft save', async () => {
    const survey = await createDraft();
    const observer = await developer(false);
    const before = await get(survey.id, observer);
    const audits = await surveyUpdateAudits(survey.id);
    const client = await migrate.pool.connect();
    let pending: ReturnType<typeof save> | undefined;
    try {
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
      const pid = defined(rows[0]).pid;
      await setActorRole(
        { ...migrate, db: dbOnClient(client) },
        { workspaceId, externalId: adminExternalId, role: 'user' },
        {
          afterUpdate: async () => {
            pending = save(survey, { ...draftBody, title: 'Must not persist' });
            pending.catch(() => undefined);
            await vi.waitFor(async () => {
              const blocked = await migrate.pool.query(
                'select pid from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))', [pid],
              );
              expect(blocked.rowCount, 'save blocked by the role change').toBe(1);
            }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
          },
        },
      );
    } finally {
      client.release();
      await pending;
    }

    const response = await defined(pending);
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json()).toMatchObject({ code: 'not_found.record' });
    expect(await get(survey.id, observer)).toEqual(before);
    expect(await surveyUpdateAudits(survey.id)).toEqual(audits);
  });

  it('saves with retained Survey grants and hides the Task link after Admin demotion', async () => {
    const measured = await task();
    const survey = await createDraft(measured.id);
    expect((await get(survey.id)).outcome_task_link).toMatchObject({
      visibility_state: 'allowed', target_id: measured.id,
    });
    await grantCapability(migrate, workspaceId, adminId, 'survey.read', systemId, adminId);
    await grantCapability(migrate, workspaceId, adminId, 'survey.manage', systemId, adminId);

    const response = await afterLockWait(
      migrate.pool,
      ['select id from core.managed_systems where workspace_id=$1 and id=$2 for update', [workspaceId, systemId]],
      () => save(survey, { ...draftBody, title: 'Saved with Survey grants' }),
      demoteAdmin,
    );

    expect(response.statusCode, response.body).toBe(200);
    const committed = response.json<DraftDetail>();
    expect(committed).toMatchObject({
      title: 'Saved with Survey grants',
      outcome_task_link: { visibility_state: 'hidden' },
    });
    expect(response.body).not.toContain(measured.id);
    expect(await get(survey.id)).toEqual(committed);
    expect(await surveyUpdateAudits(survey.id)).toHaveLength(1);
  });

  it('allows only one competing save for a version and returns the winning version to the stale writer', async () => {
    const survey = await createDraft();
    const responses = await Promise.all(
      ['First edit', 'Second edit'].map((title) => save(survey, { ...draftBody, title })),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const winner = defined(responses.find((response) => response.statusCode === 200)).json<DraftDetail>();
    const stale = defined(responses.find((response) => response.statusCode === 409));
    expect(stale.json()).toMatchObject({
      code: 'conflict.stale_write', detail: { current_updated_at: winner.updated_at },
    });
    expect(await get(survey.id)).toMatchObject({ title: winner.title, updated_at: winner.updated_at });
  });

  it('advances an unchanged save by at least one millisecond even if the stored version is ahead of the clock', async () => {
    const survey = await createDraft();
    await migrate.pool.query(
      "update survey.surveys set updated_at=now() + interval '1 hour' where id=$1",
      [survey.id],
    );
    const current = await get(survey.id);
    const response = await save(current, draftBody);
    expect(response.statusCode, response.body).toBe(200);
    const next = response.json<DraftDetail>();
    expect(Date.parse(next.updated_at) - Date.parse(current.updated_at)).toBeGreaterThanOrEqual(1);
    expect(await get(survey.id)).toMatchObject({ updated_at: next.updated_at });
  });

  it('returns not_draft before checking a stale version for an open Survey', async () => {
    const survey = await createDraft();
    await legacyQuestion(survey.id);
    const opened = await request('POST', `/surveys/${survey.id}/open`, { key: true });
    expect(opened.statusCode, opened.body).toBe(200);
    const response = await save(survey, draftBody);
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed', detail: { fields: [{ path: ['status'], code: 'not_draft' }] },
    });
  });

  it('rejects another Survey’s question ID with a plain validation error and keeps both drafts intact', async () => {
    const survey = await createDraft();
    const other = await createDraft();
    const otherQuestion = await legacyQuestion(other.id);
    const response = await save(survey, { ...draftBody, title: 'Should roll back', questions: [question(otherQuestion.id)] });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.failed' });
    expect(response.body).not.toContain(other.id);
    expect(response.body).not.toContain(otherQuestion.id);
    expect(await get(survey.id)).toMatchObject({ title: draftBody.title, updated_at: survey.updated_at, questions: [] });
    expect((await get(other.id)).questions.map(({ id }) => id)).toEqual([otherQuestion.id]);
  });

  it('applies parent and child edits together, including reversing which existing question is the parent', async () => {
    const survey = await createDraft();
    const parent = question();
    const child = question();
    const options = [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }];
    const first = await save(survey, {
      ...draftBody,
      questions: [
        { ...parent, kind: 'single_choice', options },
        { ...child, branch_parent_question_id: parent.id, branch_trigger_option_key: 'yes' },
      ],
    });
    expect(first.statusCode, first.body).toBe(200);
    const second = await save(first.json<DraftDetail>(), {
      ...draftBody,
      description: 'Updated together',
      questions: [
        { ...parent, branch_parent_question_id: child.id, branch_trigger_option_key: 'no' },
        { ...child, kind: 'single_choice', options },
      ],
    });
    expect(second.statusCode, second.body).toBe(200);
    const saved = await get(survey.id);
    expect(saved.description).toBe('Updated together');
    expect(saved.questions).toMatchObject([
      { id: parent.id, kind: 'text', sort_order: 0, branch_parent_question_id: child.id, branch_trigger_option_key: 'no' },
      { id: child.id, kind: 'single_choice', sort_order: 1, branch_parent_question_id: null },
    ]);
  });

  it('preserves an unreadable Task when omitted and rolls back a save that names it', async () => {
    const measured = await task();
    const survey = await createDraft(measured.id);
    const manager = await developer(true);
    const detail = await get(survey.id, manager);
    expect(detail.outcome_task_link).toMatchObject({ visibility_state: 'hidden' });
    expect(detail.outcome_task_link).not.toHaveProperty('target_id');
    const kept = await save(detail, { ...draftBody, title: 'Keep linked Task' }, manager);
    expect(kept.statusCode, kept.body).toBe(200);
    const version = kept.json<DraftDetail>();
    const body = { ...draftBody, title: 'Must not persist', questions: [question()] };
    const denied = await save(version, { ...body, outcome_task_id: measured.id }, manager);
    const missing = await save(version, { ...body, outcome_task_id: randomUUID() }, manager);
    expect(denied.statusCode, denied.body).toBe(422);
    expect(denied.json()).toEqual(missing.json());
    expect(await get(survey.id)).toMatchObject({
      title: 'Keep linked Task', updated_at: version.updated_at, questions: [],
      outcome_task_link: { target_id: measured.id },
    });
  });

  it('checks survey.manage before disclosing a version conflict to a read-only actor', async () => {
    const survey = await createDraft();
    const reader = await developer(false);
    expect((await get(survey.id, reader)).id).toBe(survey.id);
    const response = await save({ ...survey, updated_at: '2000-01-01T00:00:00.000Z' }, draftBody, reader);
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: 'permission.denied' });
    expect(response.body).not.toContain(survey.updated_at);
  });

  it('records existing Survey, question and Entity Link audit events for one saved draft', async () => {
    const survey = await createDraft();
    const changed = await legacyQuestion(survey.id);
    const removed = await legacyQuestion(survey.id);
    const moved = await legacyQuestion(survey.id);
    const added = question();
    const measured = await task();
    const response = await save(await get(survey.id), {
      ...draftBody, outcome_task_id: measured.id,
      questions: [{ ...question(moved.id), prompt: 'Original question' }, question(changed.id), added],
    });
    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<DraftDetail>();
    const linkId = defined(saved.outcome_task_link, 'saved outcome link').id;
    const cleared = await save(saved, {
      ...draftBody, outcome_task_id: null,
      questions: [{ ...question(moved.id), prompt: 'Original question' }, question(changed.id), added],
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json<DraftDetail>().outcome_task_link).toBeNull();
    const audits = await migrate.pool.query<{ event_type: string; subject_id: string }>(
      'select event_type, subject_id from core.audit_log where workspace_id=$1 and subject_id=any($2::uuid[])',
      [workspaceId, [survey.id, added.id, changed.id, removed.id, linkId]],
    );
    expect(audits.rows).toEqual(expect.arrayContaining([
      { event_type: 'survey_updated', subject_id: survey.id },
      { event_type: 'survey_questions_reordered', subject_id: survey.id },
      { event_type: 'survey_question_created', subject_id: added.id },
      { event_type: 'survey_question_updated', subject_id: changed.id },
      { event_type: 'survey_question_deleted', subject_id: removed.id },
      { event_type: 'entity_link.created', subject_id: linkId },
      { event_type: 'entity_link.detached', subject_id: linkId },
    ]));
  });

  it.each(['create', 'update', 'delete', 'reorder'] as const)('advances the version on the legacy %s route', async (mode) => {
    const survey = await createDraft();
    const first = await legacyQuestion(survey.id);
    const second = await legacyQuestion(survey.id);
    const current = await get(survey.id);
    const url = `/surveys/${survey.id}/questions`;
    const changedQuestion = { kind: 'text', prompt: 'Legacy change' };
    const commands = {
      create: ['POST', url, changedQuestion],
      update: ['PATCH', `${url}/${first.id}`, changedQuestion],
      delete: ['DELETE', `${url}/${first.id}`, undefined],
      reorder: ['PATCH', `${url}/reorder`, { question_ids: [second.id, first.id] }],
    } as const;
    const [method, path, body] = commands[mode];
    const response = await request(method, path, { key: true, ...(body ? { body } : {}) });
    expect(response.statusCode, response.body).toBe(mode === 'create' ? 201 : 200);
    const next = await get(survey.id);
    expect(Date.parse(next.updated_at)).toBeGreaterThan(Date.parse(current.updated_at));
    if (mode === 'reorder') expect(response.json<DraftDetail>().updated_at).toBe(next.updated_at);
  });

  it.each([true, false])('lets the same Open key succeed after a stale write (version header: %s)', async (versioned) => {
    const survey = await createDraft();
    await legacyQuestion(survey.id);
    const url = `/surveys/${survey.id}/open`;
    const key = randomUUID();
    const stale = await request('POST', url, { key, version: survey.updated_at });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'conflict.stale_write' });
    const current = await get(survey.id);
    expect(current.status).toBe('draft');
    const opened = await request('POST', url, {
      key, ...(versioned ? { version: current.updated_at } : {}),
    });
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json<{ status: string }>().status).toBe('open');

    const replay = await request('POST', url, { key, version: survey.updated_at });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(opened.json());
  });

  it('returns the same permission-filtered Task projection as Entity Links in draft detail', async () => {
    const measured = await task();
    const survey = await createDraft(measured.id);
    const detail = await get(survey.id);
    expect(surveyDetailDtoSchema.parse(detail).id).toBe(survey.id);
    const list = await request('GET', `/entity-links?source_type=survey&source_id=${survey.id}`);
    expect(list.statusCode, list.body).toBe(200);
    expect(detail.outcome_task_link).toMatchObject({ visibility_state: 'allowed', target_id: measured.id });
    expect(list.json<{ items: EntityLinkDto[] }>().items).toContainEqual(detail.outcome_task_link);
  });

  it('G9: saving a draft with every field returns the exact submitted values on GET', async () => {
    const measured = await task();
    const draft = await createDraft();
    const q1Id = randomUUID();
    const q2Id = randomUUID();
    const q3Id = randomUUID();
    const q4Id = randomUUID();
    const submitted = {
      title: 'Full draft\nline 2',
      description: 'Description line 1\nDescription line 2',
      outcome_task_id: measured.id,
      questions: [
        {
          id: q1Id,
          kind: 'single_choice' as const,
          prompt: 'Primary choice?\nSecond line',
          is_required: true,
          options: [
            { key: 'opt-yes', label: 'Yes / sure' },
            { key: 'opt-no', label: 'No' },
          ],
        },
        {
          id: q2Id,
          kind: 'multiple_choice' as const,
          prompt: 'Pick many',
          is_required: false,
          options: [
            { key: 'm-1', label: 'Alpha' },
            { key: 'm-2', label: 'Beta' },
          ],
        },
        {
          id: q3Id,
          kind: 'rating' as const,
          prompt: 'Rate usefulness',
          is_required: true,
          rating_min: 1,
          rating_max: 5,
          rating_low_label: 'Low end',
          rating_high_label: 'High end',
        },
        {
          id: q4Id,
          kind: 'text' as const,
          prompt: 'Follow-up note',
          is_required: false,
          branch_parent_question_id: q1Id,
          branch_trigger_option_key: 'opt-yes',
        },
      ],
    };

    const res = await save(draft, submitted);
    expect(res.statusCode, res.body).toBe(200);

    const read = await get(draft.id);
    expect(read.title).toBe(submitted.title);
    expect(read.description).toBe(submitted.description);
    expect(read.outcome_task_link).toMatchObject({
      status: 'active',
      visibility_state: 'allowed',
      target_id: measured.id,
    });
    expect(read.questions).toEqual([
      {
        id: q1Id,
        survey_id: draft.id,
        kind: 'single_choice',
        prompt: 'Primary choice?\nSecond line',
        is_required: true,
        options: [
          { key: 'opt-yes', label: 'Yes / sure' },
          { key: 'opt-no', label: 'No' },
        ],
        rating_min: null,
        rating_max: null,
        rating_low_label: null,
        rating_high_label: null,
        sort_order: 0,
        branch_depth: 0,
        branch_parent_question_id: null,
        branch_trigger_option_key: null,
      },
      {
        id: q2Id,
        survey_id: draft.id,
        kind: 'multiple_choice',
        prompt: 'Pick many',
        is_required: false,
        options: [
          { key: 'm-1', label: 'Alpha' },
          { key: 'm-2', label: 'Beta' },
        ],
        rating_min: null,
        rating_max: null,
        rating_low_label: null,
        rating_high_label: null,
        sort_order: 1,
        branch_depth: 0,
        branch_parent_question_id: null,
        branch_trigger_option_key: null,
      },
      {
        id: q3Id,
        survey_id: draft.id,
        kind: 'rating',
        prompt: 'Rate usefulness',
        is_required: true,
        options: null,
        rating_min: 1,
        rating_max: 5,
        rating_low_label: 'Low end',
        rating_high_label: 'High end',
        sort_order: 2,
        branch_depth: 0,
        branch_parent_question_id: null,
        branch_trigger_option_key: null,
      },
      {
        id: q4Id,
        survey_id: draft.id,
        kind: 'text',
        prompt: 'Follow-up note',
        is_required: false,
        options: null,
        rating_min: null,
        rating_max: null,
        rating_low_label: null,
        rating_high_label: null,
        sort_order: 3,
        branch_depth: 1,
        branch_parent_question_id: q1Id,
        branch_trigger_option_key: 'opt-yes',
      },
    ]);
  });
});
