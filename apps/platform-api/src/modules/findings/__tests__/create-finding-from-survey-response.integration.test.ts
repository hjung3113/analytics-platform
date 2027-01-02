import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';
import { waitForResponseEvidenceWaiters } from '../../../test-support/response-evidence-barrier.js';
// Route-level contract for the only permitted Survey Response -> Finding command.
// It deliberately uses the platform_app server path and the platform_migrate handle only
// for fixtures, observable persistence assertions, and deterministic cleanup.

import { randomUUID } from 'node:crypto';

import {
  attachSurveyEvidenceResponseSchema,
  entityLinkDtoSchema,
  evidenceHighlightDtoSchema,
  evidenceInventoryItemSchema,
  findingDtoSchema,
  listEvidenceInventoryResponseSchema,
  surveyResultDtoSchema,
} from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { createAa, insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { insertFindingRow } from '../../../test-support/findings-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { createSurveyFindingLink } from '../../entity-links/index.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const SLUG = 'it-survey-finding';
const RAW_ANSWER = 'Raw answer that must never leave the Survey boundary';
const APPROVED = 'Approved, redacted operational excerpt';

type Source = {
  msId: string;
  surveyId: string;
  questionId: string;
  responseId: string;
};

describe.skipIf(!runIntegration)('POST /survey-responses/:id/create-finding (#187 C4)', () => {
  let appHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let adminId: string;
  let adminCookie: string;
  const foreignWorkspaceIds = new Set<string>();
  const teamIds: string[] = [];
  const attachmentActors: Awaited<ReturnType<typeof actor>>[] = [];
  let attachmentActorIndex = 0;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    appHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: appHandle });
    await app.ready();
    adminCookie = await loginAs(app, 'mock-admin-1');
    const result = await migrateHandle.pool.query<{ id: string }>(
      "select id from core.actors where workspace_id=$1 and external_id='mock-admin-1'",
      [WORKSPACE_ID],
    );
    adminId = result.rows[0]?.id ?? '';
    if (!adminId) throw new Error('mock admin fixture is missing');
  });

  beforeEach(async () => {
    attachmentActorIndex = 0;
    await cleanup();
    await migrateHandle.pool.query('delete from core.rate_limits where key=$1', [
      `${WORKSPACE_ID}:${adminId}`,
    ]);
  });
  afterEach(async () => cleanup());
  afterAll(async () => {
    attachmentActors.length = 0;
    await cleanup();
    await app?.close();
    await appHandle?.close();
    await migrateHandle?.close();
  });

  async function cleanup() {
    if (!migrateHandle) return;
    const systems = 'select id from core.managed_systems where workspace_id=$1 and slug like $2';
    const surveys = `select id from survey.surveys where workspace_id=$1 and primary_managed_system_id in (${systems})`;
    const responses = `select id from survey.survey_responses where survey_id in (${surveys})`;
    const approvals = `select id from survey.survey_response_excerpt_approvals where survey_id in (${surveys})`;
    const findings = `select id from finding.findings where workspace_id=$1 and primary_managed_system_id in (${systems})`;
    const links = `select id from core.entity_links where workspace_id=$1 and (source_id in (${responses}) or target_id in (${findings}))`;
    await migrateHandle.pool.query(
      `delete from core.audit_log
        where workspace_id=$1
          and (subject_id in (${responses})
            or subject_id in (${findings})
            or subject_id in (${approvals})
            or subject_id in (${links})
            or actor_id in (select id from core.actors where workspace_id=$1 and external_id like 'mock-dev-read-' || $2))`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from core.entity_links where workspace_id=$1 and (source_id in (${responses}) or target_id in (${findings}))`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from finding.evidence_highlights where workspace_id=$1 and finding_id in (${findings})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(`delete from finding.findings where id in (${findings})`, [
      WORKSPACE_ID,
      `${SLUG}%`,
    ]);
    await migrateHandle.pool.query(
      `delete from survey.survey_response_excerpt_approvals where survey_id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_response_answers where response_id in (${responses})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_responses where id in (${responses})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from survey.survey_questions where survey_id in (${surveys})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(`delete from survey.surveys where id in (${surveys})`, [
      WORKSPACE_ID,
      `${SLUG}%`,
    ]);
    await migrateHandle.pool.query(
      `delete from permission.permission_denies where workspace_id=$1 and managed_system_id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from permission.permission_grants where workspace_id=$1 and managed_system_id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from core.rate_limits where key in (
         select workspace_id::text || ':' || id::text from core.actors
         where workspace_id=$1 and external_id like 'mock-dev-read-' || $2
       )`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      "delete from core.idempotency_keys where actor_id in (select id from core.actors where workspace_id=$1 and external_id like 'mock-dev-read-' || $2)",
      [WORKSPACE_ID, `${SLUG}-%`],
    );
    await migrateHandle.pool.query(
      "delete from core.sessions where actor_id in (select id from core.actors where workspace_id=$1 and external_id like 'mock-dev-read-' || $2) and not (actor_id=any($3::uuid[]))",
      [WORKSPACE_ID, `${SLUG}-%`, attachmentActors.map((actor) => actor.id)],
    );
    await migrateHandle.pool.query(
      `update core.managed_systems set default_owner_actor_id=null,default_owner_team_id=null where id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      "delete from core.actors where workspace_id=$1 and external_id like 'mock-dev-read-' || $2 and not (id=any($3::uuid[]))",
      [WORKSPACE_ID, `${SLUG}-%`, attachmentActors.map((actor) => actor.id)],
    );
    await migrateHandle.pool.query(
      `delete from core.responsibility_default_failures where managed_system_id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query(
      `delete from core.analytics_areas where managed_system_id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await deleteRecoveryFixtureParents(
      migrateHandle,
      `delete from core.managed_systems where id in (${systems})`,
      [WORKSPACE_ID, `${SLUG}%`],
    );
    await migrateHandle.pool.query('delete from core.teams where id=any($1::uuid[])', [teamIds]);
    teamIds.length = 0;
    for (const workspaceId of foreignWorkspaceIds) {
      await migrateHandle.pool.query('delete from core.audit_log where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query('delete from core.entity_links where workspace_id=$1', [
        workspaceId,
      ]);
      // A timed-out test never runs its own finally (#1147): its foreign Finding
      // rows can still exist here. Delete them before the parents they reference
      // (actors, managed systems, workspace) or those deletes fail on FK 23503
      // and every later test inherits the leak.
      await migrateHandle.pool.query(
        'delete from finding.evidence_highlights where workspace_id=$1',
        [workspaceId],
      );
      await migrateHandle.pool.query('delete from finding.findings where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query(
        'delete from survey.survey_response_answers where workspace_id=$1',
        [workspaceId],
      );
      await migrateHandle.pool.query('delete from survey.survey_responses where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query('delete from survey.survey_questions where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query('delete from survey.surveys where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query('delete from core.actors where workspace_id=$1', [
        workspaceId,
      ]);
      await migrateHandle.pool.query(
        'delete from core.responsibility_default_failures where workspace_id=$1',
        [workspaceId],
      );
      await deleteRecoveryFixtureParents(
        migrateHandle,
        'delete from core.managed_systems where workspace_id=$1',
        [workspaceId],
      );
      await deleteRecoveryFixtureParents(migrateHandle, 'delete from core.workspaces where id=$1', [
        workspaceId,
      ]);
    }
    foreignWorkspaceIds.clear();
  }

  async function actor() {
    const seeded = await insertDevActor(migrateHandle, WORKSPACE_ID, `${SLUG}-${randomUUID()}`);
    return { ...seeded, cookie: await loginAs(app, seeded.externalId) };
  }
  async function grant(actorId: string, capability: string, msId: string) {
    await grantCapability(migrateHandle, WORKSPACE_ID, actorId, capability, msId, adminId);
  }
  async function seed(
    status: 'draft' | 'open' = 'open',
    identityProtected = true,
  ): Promise<Source> {
    const msId = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      uid(SLUG),
      'Survey Finding MS',
    );
    const survey = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.surveys (workspace_id,display_id,type,status,title,primary_managed_system_id,operator_actor_id,responses_identity_protected,created_by,opened_at)
       values ($1,$2,'outcome',$3,'Private survey',$4,$5,$6,$5,case when $3='open' then now() else null end) returning id`,
      [WORKSPACE_ID, `S-${randomUUID()}`, status, msId, adminId, identityProtected],
    );
    const surveyId = survey.rows[0]?.id ?? '';
    const question = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_questions (workspace_id,survey_id,kind,prompt,is_required,sort_order,branch_depth)
       values ($1,$2,'text','What needs improvement?',true,0,0) returning id`,
      [WORKSPACE_ID, surveyId],
    );
    const questionId = question.rows[0]?.id ?? '';
    const response = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_responses (workspace_id,survey_id,respondent_actor_id,identity_protected,submitted_at)
       values ($1,$2,$3,$4,now()) returning id`,
      [WORKSPACE_ID, surveyId, adminId, identityProtected],
    );
    const responseId = response.rows[0]?.id ?? '';
    await migrateHandle.pool.query(
      `insert into survey.survey_response_answers (workspace_id,survey_id,response_id,question_id,answer_kind,answer_value)
       values ($1,$2,$3,$4,'text',$5::jsonb)`,
      [WORKSPACE_ID, surveyId, responseId, questionId, JSON.stringify(RAW_ANSWER)],
    );
    return { msId, surveyId, questionId, responseId };
  }
  async function seedSuppressedRatingAggregate(source: Source): Promise<string> {
    const question = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_questions (
         workspace_id,survey_id,kind,prompt,is_required,rating_min,rating_max,sort_order,branch_depth
       ) values ($1,$2,'rating','How would you rate this?',false,1,5,1,0) returning id`,
      [WORKSPACE_ID, source.surveyId],
    );
    const questionId = question.rows[0]?.id ?? '';
    if (!questionId) throw new Error('rating question seed failed');
    await migrateHandle.pool.query(
      `insert into survey.survey_response_answers (
         workspace_id,survey_id,response_id,question_id,answer_kind,answer_value
       ) values ($1,$2,$3,$4,'rating','1'::jsonb)`,
      [WORKSPACE_ID, source.surveyId, source.responseId, questionId],
    );
    for (let index = 0; index < 4; index += 1) {
      const respondent = await migrateHandle.pool.query<{ id: string }>(
        `insert into core.actors (
           workspace_id,external_id,email,display_name,role_level,actor_type
         ) values ($1,$2,$3,'Suppressed aggregate respondent','user','internal_member') returning id`,
        [
          WORKSPACE_ID,
          `${SLUG}-suppressed-${randomUUID()}`,
          `${SLUG}-suppressed-${randomUUID()}@example.test`,
        ],
      );
      const response = await migrateHandle.pool.query<{ id: string }>(
        `insert into survey.survey_responses (
           workspace_id,survey_id,respondent_actor_id,identity_protected,submitted_at
         ) values ($1,$2,$3,true,now()) returning id`,
        [WORKSPACE_ID, source.surveyId, respondent.rows[0]?.id],
      );
      await migrateHandle.pool.query(
        `insert into survey.survey_response_answers (
           workspace_id,survey_id,response_id,question_id,answer_kind,answer_value
         ) values ($1,$2,$3,$4,'rating','3'::jsonb)`,
        [WORKSPACE_ID, source.surveyId, response.rows[0]?.id, questionId],
      );
    }
    return questionId;
  }
  async function approve(source: Source, cookie: string, text = APPROVED): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: `/survey-responses/${source.responseId}/approved-excerpts`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, 'content-type': 'application/json' },
      payload: { question_id: source.questionId, redacted_excerpt: text },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ approved_excerpt_id: string }>().approved_excerpt_id;
  }
  function post(cookie: string, responseId: string, body: object, key = randomUUID()) {
    return app.inject({
      method: 'POST',
      url: `/survey-responses/${responseId}/create-finding`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      payload: body,
    });
  }
  async function counts(responseId: string) {
    const result = await migrateHandle.pool.query<{
      findings: string;
      links: string;
      highlights: string;
      audits: string;
    }>(
      `select
         (select count(*) from survey.finding_response_bindings where response_id=$1::uuid)::text as findings,
         (select count(*) from core.entity_links where source_type='survey_response' and source_id=$1::uuid)::text as links,
         (select count(*) from survey.highlight_response_bindings where response_id=$1::uuid)::text as highlights,
         (select count(*) from core.audit_log where detail->>'source_survey_response_id'=$1::text)::text as audits`,
      [responseId],
    );
    const row = result.rows[0];
    return {
      findings: Number(row?.findings ?? 0),
      links: Number(row?.links ?? 0),
      highlights: Number(row?.highlights ?? 0),
      audits: Number(row?.audits ?? 0),
    };
  }
  async function seedForeignResponse() {
    const workspaceId = randomUUID();
    foreignWorkspaceIds.add(workspaceId);
    await migrateHandle.pool.query('insert into core.workspaces (id,name) values ($1,$2)', [
      workspaceId,
      `${SLUG} foreign`,
    ]);
    const foreignActor = await migrateHandle.pool.query<{ id: string }>(
      "insert into core.actors (workspace_id,external_id,email,display_name,role_level,actor_type) values ($1,$2,$3,'Foreign','admin','internal_member') returning id",
      [workspaceId, `${SLUG}-${workspaceId}`, `${workspaceId}@example.test`],
    );
    const msId = await insertMsDirectly(
      migrateHandle,
      workspaceId,
      uid(`${SLUG}-foreign`),
      'Foreign MS',
    );
    const survey = await migrateHandle.pool.query<{ id: string }>(
      "insert into survey.surveys (workspace_id,display_id,type,status,title,primary_managed_system_id,operator_actor_id,responses_identity_protected,created_by,opened_at) values ($1,$2,'outcome','open','Foreign',$3,$4,true,$4,now()) returning id",
      [workspaceId, `S-${randomUUID()}`, msId, foreignActor.rows[0]?.id],
    );
    const response = await migrateHandle.pool.query<{ id: string }>(
      'insert into survey.survey_responses (workspace_id,survey_id,respondent_actor_id,identity_protected,submitted_at) values ($1,$2,$3,true,now()) returning id',
      [workspaceId, survey.rows[0]?.id, foreignActor.rows[0]?.id],
    );
    return response.rows[0]?.id ?? '';
  }

  it('Survey mutation returns only a local ID/outcome and preserves canonical replay history', async () => {
    const source = await seed();
    const creator = await actor();
    for (const permission of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
      await grant(creator.id, permission, source.msId);
    const created = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [],
    });
    expect(created.statusCode).toBe(201);
    const findingId = created.json<{ id: string }>().id;
    const before = await counts(source.responseId);
    const result = await appHandle.db.transaction((tx) =>
      createSurveyFindingLink(tx, {
        workspaceId: WORKSPACE_ID,
        responseId: source.responseId,
        findingId,
        relationType: 'generated_finding',
        managedSystemId: source.msId,
        createdBy: creator.id,
      }),
    );
    expect(result).toEqual({ id: expect.any(String), inserted: false });
    expect(await counts(source.responseId)).toEqual(before);
    const canonical = await migrateHandle.pool.query(
      'select source_id, target_id, created_by from core.entity_links where id = $1',
      [result.id],
    );
    expect(canonical.rows).toEqual([
      {
        source_id: source.responseId,
        target_id: findingId,
        created_by: creator.id,
      },
    ]);
  });

  it('checks the complete personal source gate before disclosing invalid owner or target, with no diagnostic side effects', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'finding.manage', source.msId);
    const hidden = await post(creator.cookie, source.responseId, {
      severity: 'high',
      approved_excerpt_ids: [],
      primary_managed_system_id: randomUUID(),
      owner_actor_id: randomUUID(),
    });
    const missing = await post(creator.cookie, randomUUID(), {
      severity: 'high',
      approved_excerpt_ids: [],
      primary_managed_system_id: randomUUID(),
      owner_actor_id: randomUUID(),
    });
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json()).toEqual(missing.json());
    expect(await counts(source.responseId)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
    expect(
      (
        await migrateHandle.pool.query(
          'select id from core.responsibility_default_failures where managed_system_id=$1',
          [source.msId],
        )
      ).rows,
    ).toHaveLength(0);
  });

  it.each(['omitted', 'actor', 'team', 'aa', 'fallback', 'null', 'invalid'] as const)(
    'Survey responsibility %s preserves the approved-excerpt body and atomic replay',
    async (variant) => {
      const source = await seed();
      const creator = await actor();
      await grant(creator.id, 'survey.read', source.msId);
      await grant(creator.id, 'survey.read_personal_responses', source.msId);
      await grant(creator.id, 'survey.manage', source.msId);
      await grant(creator.id, 'finding.manage', source.msId);
      await grant(creator.id, 'finding.read', source.msId);
      const approvedId = await approve(source, creator.cookie);
      await migrateHandle.pool.query(
        'update core.managed_systems set default_owner_actor_id=$1 where id=$2',
        [adminId, source.msId],
      );
      let teamId: string | undefined;
      let aaId: string | undefined;
      if (variant === 'team' || variant === 'aa') {
        const team = await migrateHandle.pool.query<{ id: string }>(
          'insert into core.teams (workspace_id,name) values ($1,$2) returning id',
          [WORKSPACE_ID, uid('Survey owner team')],
        );
        teamId = team.rows[0]?.id ?? '';
        teamIds.push(teamId);
        if (variant === 'aa') {
          aaId = await createAa(app, adminCookie, {
            managed_system_id: source.msId,
            slug: uid(SLUG),
            name: 'Survey Owner AA',
          });
          await migrateHandle.pool.query(
            'update core.analytics_areas set owner_team_id=$1 where id=$2',
            [teamId, aaId],
          );
        }
      }
      if (variant === 'aa' || variant === 'fallback')
        await migrateHandle.pool.query(
          'update core.managed_systems set default_owner_actor_id=null where id=$1',
          [source.msId],
        );
      const automatic = variant === 'omitted' || variant === 'aa' || variant === 'fallback';
      const rule =
        variant === 'omitted'
          ? 'managed_system_owner'
          : variant === 'aa'
            ? 'analytics_area_owner'
            : variant === 'fallback'
              ? 'workspace_fallback_queue'
              : 'explicit';
      const body = {
        severity: 'high',
        approved_excerpt_ids: [approvedId],
        ...(aaId ? { analytics_area_id: aaId } : {}),
        ...(automatic
          ? {}
          : variant === 'team'
            ? { owner_team_id: teamId }
            : {
                owner_actor_id:
                  variant === 'actor' ? adminId : variant === 'null' ? null : randomUUID(),
              }),
      };
      const key = randomUUID();
      const created = await post(creator.cookie, source.responseId, body, key);
      if (variant === 'invalid') {
        expect(created.statusCode).toBe(422);
        expect(await counts(source.responseId)).toEqual({
          findings: 0,
          links: 0,
          highlights: 0,
          audits: 0,
        });
      } else {
        expect(created.statusCode).toBe(201);
        expect(created.json()).toMatchObject({
          owner_actor_id:
            variant === 'null' || variant === 'team' || variant === 'aa' || variant === 'fallback'
              ? null
              : adminId,
          owner_team_id: variant === 'team' || variant === 'aa' ? teamId : null,
          default_resolved: variant === 'omitted' || variant === 'aa',
          source_rule: rule,
          source_type: 'survey_response',
        });
        expect(created.json().source_id).toBeUndefined();
        expect(JSON.stringify(created.json())).not.toContain(RAW_ANSWER);
        expect((await post(creator.cookie, source.responseId, body, key)).json()).toEqual(
          created.json(),
        );
        expect(await counts(source.responseId)).toEqual({
          findings: 1,
          links: 2,
          highlights: 1,
          audits: 1,
        });
        const audit = await migrateHandle.pool.query<{ detail: unknown }>(
          'select detail from core.audit_log where subject_id=$1 and event_type=$2',
          [created.json().id, 'finding_created_from_survey_response'],
        );
        expect(audit.rows).toHaveLength(1);
        expect(audit.rows[0]?.detail).toMatchObject({
          owner_actor_id:
            variant === 'null' || variant === 'team' || variant === 'aa' || variant === 'fallback'
              ? null
              : adminId,
          source_rule: rule,
        });
      }
      expect(
        (
          await migrateHandle.pool.query(
            'select id from core.responsibility_default_failures where managed_system_id=$1',
            [source.msId],
          )
        ).rows,
      ).toHaveLength(variant === 'fallback' ? 2 : 0); // #1146: an empty MS owner skipped before a resolving AA rule is not recorded
    },
  );

  it('201 persists the Finding, generated_finding and evidence_of links, highlights, and exact audit counts', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const first = await approve(source, creator.cookie);
    const second = await approve(source, creator.cookie, 'Second approved excerpt');
    const response = await post(creator.cookie, source.responseId, {
      severity: 'high',
      confidence: 'medium',
      approved_excerpt_ids: [first, second],
    });
    expect(response.statusCode).toBe(201);
    const finding = response.json<{
      id: string;
      evidence_count: number;
      source_id?: string;
      source_type: string;
    }>();
    expect(finding).toMatchObject({ source_type: 'survey_response', evidence_count: 2 });
    expect(finding.source_id).toBeUndefined();
    const persisted = await migrateHandle.pool.query<{ relation_type: string; count: string }>(
      "select relation_type,count(*)::text as count from core.entity_links where target_id=$1 and status='active' group by relation_type order by relation_type",
      [finding.id],
    );
    expect(persisted.rows).toEqual([
      { relation_type: 'evidence_of', count: '1' },
      { relation_type: 'generated_finding', count: '1' },
    ]);
    expect(await counts(source.responseId)).toEqual({
      findings: 1,
      links: 2,
      highlights: 2,
      audits: 1,
    });
    const auditCounts = await migrateHandle.pool.query<{ event_type: string; count: string }>(
      `select event_type,count(*)::text as count
         from core.audit_log
        where subject_id=$1
           or subject_id in (select id from core.entity_links where target_id=$1)
        group by event_type order by event_type`,
      [finding.id],
    );
    expect(auditCounts.rows).toEqual([
      { event_type: 'entity_link.created', count: '2' },
      { event_type: 'evidence_highlight_added', count: '2' },
      { event_type: 'finding_created_from_survey_response', count: '1' },
    ]);
  });

  it('keeps metadata in public parents and exact provenance only behind migrate (#739)', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    await grant(creator.id, 'finding.read', source.msId);
    const approval = await approve(source, creator.cookie);
    const created = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [approval],
    });
    expect(created.statusCode).toBe(201);
    const finding = findingDtoSchema.parse(created.json());
    expect(finding.summary).toMatch(/^Survey response from outcome · /);
    expect(finding.summary).not.toContain(APPROVED);
    const publicRows = await appHandle.pool.query(
      `select f.source_id, h.source_id as highlight_source_id, h.approved_excerpt_id,
                h.quote_or_summary from finding.findings f
         join finding.evidence_highlights h on h.finding_id=f.id where f.id=$1`,
      [finding.id],
    );
    expect(publicRows.rows).toEqual([
      {
        source_id: null,
        highlight_source_id: null,
        approved_excerpt_id: null,
        quote_or_summary: null,
      },
    ]);
    const privateRows = await migrateHandle.pool.query(
      `select b.response_id, h.response_id as highlight_response_id,
                h.approved_excerpt_id, h.approved_excerpt_snapshot
         from survey.finding_response_bindings b
         join finding.evidence_highlights e on e.finding_id=b.finding_id
         join survey.highlight_response_bindings h on h.highlight_id=e.id
         where b.workspace_id=$1 and b.finding_id=$2`,
      [WORKSPACE_ID, finding.id],
    );
    expect(privateRows.rows).toEqual([
      {
        response_id: source.responseId,
        highlight_response_id: source.responseId,
        approved_excerpt_id: approval,
        approved_excerpt_snapshot: APPROVED,
      },
    ]);
    for (const table of ['finding_response_bindings', 'highlight_response_bindings']) {
      await expect(appHandle.pool.query(`select * from survey.${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    const detail = await app.inject({
      method: 'GET',
      url: `/findings/${finding.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}` },
    });
    const list = await app.inject({
      method: 'GET',
      url: '/findings',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}` },
    });
    for (const response of [detail, list]) {
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(APPROVED);
    }
  });
  it('replays the same idempotency key without duplicate rows or audits', async () => {
    const source = await seed();
    const creator = await actor();
    const key = randomUUID();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    await grant(creator.id, 'finding.read', source.msId);
    const first = await post(
      creator.cookie,
      source.responseId,
      { severity: 'medium', approved_excerpt_ids: [] },
      key,
    );
    const before = await counts(source.responseId);
    const replay = await post(
      creator.cookie,
      source.responseId,
      { severity: 'medium', approved_excerpt_ids: [] },
      key,
    );
    expect(replay.statusCode).toBe(201);
    const firstBody = first.json<{ id: string }>();
    const replayBody = replay.json<{ id: string }>();
    expect(replayBody).toEqual(firstBody);
    expect(replayBody.id).toBe(firstBody.id);
    expect(await counts(source.responseId)).toEqual(before);
  });

  it('creates with finding.manage but refuses replay without finding.read and adds no rows or audits', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const key = randomUUID();
    const body = { severity: 'medium', approved_excerpt_ids: [] };
    const created = await post(creator.cookie, source.responseId, body, key);
    expect(created.statusCode).toBe(201);
    const committed = await counts(source.responseId);
    expect(committed).toEqual({ findings: 1, links: 1, highlights: 0, audits: 1 });
    const replay = await post(creator.cookie, source.responseId, body, key);
    expect(replay.statusCode).toBe(403);
    expect(replay.json().code).toBe('permission.denied');
    expect(await counts(source.responseId)).toEqual(committed);
  });

  it('rejects a same-key different-payload replay with 409', async () => {
    const source = await seed();
    const creator = await actor();
    const key = randomUUID();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    expect(
      (
        await post(
          creator.cookie,
          source.responseId,
          { severity: 'low', approved_excerpt_ids: [] },
          key,
        )
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await post(
          creator.cookie,
          source.responseId,
          { severity: 'high', approved_excerpt_ids: [] },
          key,
        )
      ).statusCode,
    ).toBe(409);
  });

  it('creates a distinct Finding for a distinct idempotency key', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const a = await post(creator.cookie, source.responseId, {
      severity: 'low',
      approved_excerpt_ids: [],
    });
    const b = await post(creator.cookie, source.responseId, {
      severity: 'low',
      approved_excerpt_ids: [],
    });
    expect(a.json<{ id: string }>().id).not.toBe(b.json<{ id: string }>().id);
    expect(await counts(source.responseId)).toEqual({
      findings: 2,
      links: 2,
      highlights: 0,
      audits: 2,
    });
  });

  it('refuses a guarded create for a response outside the poor outcome classifier', async () => {
    const source = await seed();
    const creator = await actor();
    for (const permission of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
      await grant(creator.id, permission, source.msId);
    const before = await counts(source.responseId);
    const key = randomUUID();
    const result = await post(creator.cookie, source.responseId, {
      severity: 'medium', approved_excerpt_ids: [], only_if_open: true,
    }, key);
    expect(result.statusCode).toBe(409);
    expect(result.json()).toMatchObject({
      code: 'conflict.stale_write', detail: { failure_code: 'action_no_longer_available' },
    });
    expect(await counts(source.responseId)).toEqual(before);
    const receipt = await migrateHandle.pool.query('select key from core.idempotency_keys where key=$1', [key]);
    expect(receipt.rows).toEqual([]);
  });

  it.each([{}, { only_if_open: true }])('returns byte-identical 404 bodies for missing, cross-workspace, no-read, and no-personal probes with zero side effects (%j)', async (condition) => {
    const source = await seed();
    const noRead = await actor();
    const noPersonal = await actor();
    const foreign = await seedForeignResponse();
    await grant(noPersonal.id, 'survey.read', source.msId);
    const body = { severity: 'medium', approved_excerpt_ids: [], ...condition };
    const responses = await Promise.all([
      post(adminCookie, randomUUID(), body),
      post(adminCookie, foreign, body),
      post(noRead.cookie, source.responseId, body),
      post(noPersonal.cookie, source.responseId, body),
    ]);
    expect(responses.map((response) => response.statusCode)).toEqual([404, 404, 404, 404]);
    expect(responses.map((response) => response.body)).toEqual(
      Array.from({ length: 4 }, () => responses[0]?.body),
    );
    expect(await counts(source.responseId)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
    expect(await counts(foreign)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
  });

  it('returns 403 for a readable personal source when finding.manage is missing', async () => {
    const source = await seed();
    const reader = await actor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'survey.read_personal_responses', source.msId);
    expect(
      (
        await post(reader.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(403);
    expect(await counts(source.responseId)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
  });

  it('hides an identity-protected response from an admin without the personal capability', async () => {
    const source = await seed();
    expect(
      (await post(adminCookie, source.responseId, { severity: 'medium', approved_excerpt_ids: [] }))
        .statusCode,
    ).toBe(404);
    expect(await counts(source.responseId)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
  });

  it('allows identity-protected responses only with explicit personal capability', async () => {
    const source = await seed('open', true);
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(201);
  });

  it('allows a personally authorized response even when aggregate suppression would apply', async () => {
    const source = await seed();
    const ratingQuestionId = await seedSuppressedRatingAggregate(source);
    const aggregateReader = await actor();
    const creator = await actor();
    await grant(aggregateReader.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const results = await app.inject({
      method: 'GET',
      url: `/surveys/${source.surveyId}/results`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${aggregateReader.cookie}` },
    });
    expect(results.statusCode).toBe(200);
    const parsedResults = surveyResultDtoSchema.parse(results.json());
    expect(parsedResults.questions).toContainEqual({
      question_id: ratingQuestionId,
      visibility: 'suppressed',
      response_count: null,
      suppression: { code: 'anonymity_threshold' },
    });
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(201);
  });

  it('returns draft 409 only after authorization and 404 before it', async () => {
    const source = await seed('draft');
    const authorized = await actor();
    const unauthorized = await actor();
    await grant(authorized.id, 'survey.read', source.msId);
    await grant(authorized.id, 'survey.read_personal_responses', source.msId);
    await grant(authorized.id, 'finding.manage', source.msId);
    expect(
      (
        await post(authorized.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post(unauthorized.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(404);
  });

  it('rejects foreign, revoked, and duplicate excerpt ids with 422, and accepts an empty excerpt array', async () => {
    const source = await seed();
    const other = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const approved = await approve(source, creator.cookie);
    await grant(creator.id, 'survey.read', other.msId);
    await grant(creator.id, 'survey.read_personal_responses', other.msId);
    await grant(creator.id, 'survey.manage', other.msId);
    const foreign = await approve(other, creator.cookie);
    await migrateHandle.pool.query(
      'update survey.survey_response_excerpt_approvals set revoked_at=now() where id=$1',
      [approved],
    );
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [foreign],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [approved],
        })
      ).statusCode,
    ).toBe(422);
    const active = await approve(source, creator.cookie);
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [active, active],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await post(creator.cookie, source.responseId, {
          severity: 'medium',
          approved_excerpt_ids: [],
        })
      ).statusCode,
    ).toBe(201);
  });

  it('shows an approved snapshot through Finding evidence with survey.read but no personal capability', async () => {
    const source = await seed();
    const creator = await actor();
    const safeReader = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    await grant(safeReader.id, 'survey.read', source.msId);
    await grant(safeReader.id, 'finding.read', source.msId);
    const excerptId = await approve(source, creator.cookie);
    const created = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [excerptId],
    });
    const findingId = created.json<{ id: string }>().id;
    const evidence = await app.inject({
      method: 'GET',
      url: `/findings/${findingId}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${safeReader.cookie}` },
    });
    expect(evidence.statusCode).toBe(200);
    expect(evidence.json<{ items: Array<{ quote_or_summary?: string }> }>().items).toEqual([
      expect.objectContaining({ quote_or_summary: APPROVED }),
    ]);
  });

  it('hides a highlight when its attached approval is revoked despite a duplicate active approval', async () => {
    const source = await seed();
    const creator = await actor();
    const safeReader = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    await grant(safeReader.id, 'survey.read', source.msId);
    await grant(safeReader.id, 'finding.read', source.msId);
    const attached = await approve(source, creator.cookie);
    await approve(source, creator.cookie); // Same text, independently revocable approval.
    const created = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [attached],
    });
    expect(created.statusCode).toBe(201);
    await migrateHandle.pool.query(
      'update survey.survey_response_excerpt_approvals set revoked_at=now() where id=$1',
      [attached],
    );
    const evidence = await app.inject({
      method: 'GET',
      url: `/findings/${created.json<{ id: string }>().id}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${safeReader.cookie}` },
    });
    expect(evidence.statusCode).toBe(200);
    expect(evidence.json<{ items: Array<{ quote_or_summary?: string }> }>().items).toEqual([
      expect.not.objectContaining({ quote_or_summary: APPROVED }),
    ]);
  });

  it('omits the response UUID and raw answer from Finding, evidence, and entity-link serializations', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    await grant(creator.id, 'finding.read', source.msId);
    const excerptId = await approve(source, creator.cookie);
    const created = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [excerptId],
    });
    const findingId = created.json<{ id: string }>().id;
    const finding = await app.inject({
      method: 'GET',
      url: `/findings/${findingId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}` },
    });
    const evidence = await app.inject({
      method: 'GET',
      url: `/findings/${findingId}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}` },
    });
    const links = await app.inject({
      method: 'GET',
      url: `/entity-links?target_type=finding&target_id=${findingId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}` },
    });
    expect(finding.statusCode).toBe(200);
    expect(evidence.statusCode).toBe(200);
    expect(links.statusCode).toBe(200);
    findingDtoSchema.parse(finding.json());
    const parsedEvidence = evidence.json<{ items: unknown[] }>();
    for (const item of parsedEvidence.items) evidenceHighlightDtoSchema.parse(item);
    const parsedLinks = links.json<{ items: unknown[] }>();
    for (const item of parsedLinks.items) entityLinkDtoSchema.parse(item);
    for (const payload of [finding.body, evidence.body, links.body]) {
      expect(payload).not.toContain(source.responseId);
      expect(payload).not.toContain(RAW_ANSWER);
    }
  });

  it('omits quote and source metadata after an explicit source deny to Admin (#739)', async () => {
    const source = await seed();
    await grant(adminId, 'survey.read_personal_responses', source.msId);
    const approval = await approve(source, adminCookie);
    const created = await post(adminCookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [approval],
    });
    expect(created.statusCode).toBe(201);
    await migrateHandle.pool.query(
      `insert into permission.permission_denies
          (workspace_id,actor_id,capability,managed_system_id,created_by_actor_id,reason)
         values ($1,$2,'survey.read',$3,$2,'#739 source withdrawn')`,
      [WORKSPACE_ID, adminId, source.msId],
    );
    const before = await counts(source.responseId);
    const deniedCreate = await post(adminCookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [approval],
    });
    expect(deniedCreate.statusCode).toBe(404);
    expect(await counts(source.responseId)).toEqual(before);
    const evidence = await app.inject({
      method: 'GET',
      url: `/findings/${created.json<{ id: string }>().id}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(evidence.statusCode).toBe(200);
    const items = evidence.json<{ items: Array<Record<string, unknown>> }>().items;
    expect(items).toHaveLength(1);
    expect(items[0]?.quote_or_summary).toBeUndefined();
    expect(items[0]?.source_meta).toBe('Survey response · Unknown · Identity protected');
    expect(evidence.body).not.toContain(source.responseId);
    expect(evidence.body).not.toContain(APPROVED);
  });

  it.each(['read-first', 'revoke-first'] as const)(
    'serializes competing highlight read/revoke routes: %s (#739)',
    async (order) => {
      const source = await seed();
      await grant(adminId, 'survey.read_personal_responses', source.msId);
      const approval = await approve(source, adminCookie);
      const created = await post(adminCookie, source.responseId, {
        severity: 'medium',
        approved_excerpt_ids: [approval],
      });
      expect(created.statusCode).toBe(201);
      const findingId = created.json<{ id: string }>().id;
      const blocker = await appHandle.pool.connect();
      const headers = { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` };
      const read = () =>
        app.inject({ method: 'GET', url: `/findings/${findingId}/evidence-highlights`, headers });
      const revoke = () =>
        app.inject({
          method: 'DELETE',
          url: `/survey-responses/${source.responseId}/approved-excerpts/${approval}`,
          headers,
        });
      let first: ReturnType<typeof read> | undefined;
      let second: ReturnType<typeof read> | undefined;
      try {
        await blocker.query('begin');
        await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
          source.responseId,
        ]);
        // Calling then starts inject immediately; observing pg_locks is the barrier.
        first = (order === 'read-first' ? read() : revoke()).then((r) => r);
        await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, first);
        second = (order === 'read-first' ? revoke() : read()).then((r) => r);
        await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 2, second);
        await blocker.query('commit');
        const [a, b] = await Promise.all([first, second]);
        const readResult = order === 'read-first' ? a : b;
        const revokeResult = order === 'read-first' ? b : a;
        expect(readResult.statusCode).toBe(200);
        expect(revokeResult.statusCode).toBe(200);
        const quote = readResult.json<{ items: Array<{ quote_or_summary?: string }> }>().items[0]
          ?.quote_or_summary;
        expect(quote).toBe(order === 'read-first' ? APPROVED : undefined);
        const later = await read();
        expect(later.body).not.toContain(APPROVED);
        expect(created.body).not.toContain(APPROVED);
      } finally {
        await blocker.query('rollback');
        blocker.release();
        await Promise.allSettled([first, second].filter((p) => p !== undefined));
      }
    },
  );
  it('generates title and summary without raw answer text', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const excerptId = await approve(source, creator.cookie);
    const response = await post(creator.cookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [excerptId],
    });
    const body = response.json<{ title: string; summary: string }>();
    expect(body.title).not.toContain(RAW_ANSWER);
    expect(body.summary).not.toContain(RAW_ANSWER);
  });

  it('rolls back all residue when a post-finding highlight insert fails', async () => {
    const source = await seed();
    const creator = await actor();
    await grant(creator.id, 'survey.read', source.msId);
    await grant(creator.id, 'survey.read_personal_responses', source.msId);
    await grant(creator.id, 'survey.manage', source.msId);
    await grant(creator.id, 'finding.manage', source.msId);
    const active = await approve(source, creator.cookie);
    // The Finding is inserted before evidence highlights. Removing only this
    // privilege makes the request fail after that insert and pins tx rollback.
    await migrateHandle.pool.query(
      'revoke insert on finding.evidence_highlights from platform_app',
    );
    try {
      expect(
        (
          await post(creator.cookie, source.responseId, {
            severity: 'medium',
            approved_excerpt_ids: [active],
          })
        ).statusCode,
      ).toBe(500);
    } finally {
      await migrateHandle.pool.query(
        'grant select, insert, update on finding.evidence_highlights to platform_app',
      );
    }
    expect(await counts(source.responseId)).toEqual({
      findings: 0,
      links: 0,
      highlights: 0,
      audits: 0,
    });
  });
  function inventoryRead(cookie: string, suffix = '') {
    return app.inject({
      method: 'GET',
      url: `/evidence-highlights${suffix}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
  }
  // The personal-response grant is unique per active tuple: grant it once per source.
  async function attachedInventory(source: Source, grantPersonal = true) {
    if (grantPersonal) await grant(adminId, 'survey.read_personal_responses', source.msId);
    const approval = await approve(source, adminCookie);
    const created = await post(adminCookie, source.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [approval],
    });
    expect(created.statusCode).toBe(201);
    const findingId = created.json<{ id: string }>().id;
    const nested = await app.inject({
      method: 'GET',
      url: `/findings/${findingId}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(nested.statusCode).toBe(200);
    return {
      approval,
      findingId,
      id: nested.json<{ items: Array<{ id: string }> }>().items[0]?.id ?? '',
    };
  }

  it('inventory keeps below-threshold attached Survey audience and suppresses exact revoked approvals between pages', async () => {
    const source = await seed(); // one respondent, below result-picker threshold
    const older = await attachedInventory(source);
    const newer = await attachedInventory(source, false);
    const reader = await actor();
    await grant(reader.id, 'finding.read', source.msId);
    await grant(reader.id, 'survey.read', source.msId);
    const before = await migrateHandle.pool.query(
      'select count(*)::int as count from core.audit_log where workspace_id=$1',
      [WORKSPACE_ID],
    );
    const first = await inventoryRead(reader.cookie, `?managed_system_id=${source.msId}&limit=1`);
    expect(first.statusCode).toBe(200);
    const parsed = listEvidenceInventoryResponseSchema.parse(first.json());
    expect(parsed.items[0]).toMatchObject({
      id: newer.id,
      content_state: 'available',
      quote_or_summary: APPROVED,
      source: {
        survey_type: 'outcome',
        question_label: 'What needs improvement?',
        identity_protected: true,
      },
    });
    const firstItem = parsed.items[0];
    if (!firstItem || firstItem.source_type !== 'survey_response')
      throw new Error('Survey item missing');
    expect(Object.keys(firstItem.source ?? {}).sort()).toEqual([
      'identity_protected',
      'question_label',
      'survey_display_id',
      'survey_type',
    ]);
    for (const secret of [
      source.responseId,
      older.approval,
      newer.approval,
      RAW_ANSWER,
      'Private survey',
    ])
      expect(first.body).not.toContain(secret);
    // Direct detail must work for an item absent from the loaded page.
    const detail = await inventoryRead(reader.cookie, `/${older.id}`);
    expect(detail.statusCode).toBe(200);
    expect(evidenceInventoryItemSchema.parse(detail.json()).id).toBe(older.id);
    expect(
      (
        await migrateHandle.pool.query(
          'select count(*)::int as count from core.audit_log where workspace_id=$1',
          [WORKSPACE_ID],
        )
      ).rows,
    ).toEqual(before.rows);
    const revoke = await app.inject({
      method: 'DELETE',
      url: `/survey-responses/${source.responseId}/approved-excerpts/${older.approval}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(revoke.statusCode).toBe(200);
    const next = await inventoryRead(
      reader.cookie,
      `?managed_system_id=${source.msId}&limit=1&cursor=${encodeURIComponent(parsed.page.cursor ?? '')}`,
    );
    expect(next.statusCode).toBe(200);
    expect(next.json().items[0]).toMatchObject({ id: older.id, content_state: 'withheld' });
    expect(next.json().items[0]).not.toHaveProperty('source');
    expect(next.json().items[0]).not.toHaveProperty('quote_or_summary');
    expect((await inventoryRead(reader.cookie, `/${older.id}`)).json().content_state).toBe(
      'withheld',
    );
    const searched = await inventoryRead(
      reader.cookie,
      `?managed_system_id=${source.msId}&q=${encodeURIComponent(APPROVED)}&limit=1`,
    );
    expect(searched.json().items.map((item: { id: string }) => item.id)).toEqual([newer.id]);
    expect(searched.json().page).toEqual({ has_more: false });
  });

  it('inventory withholds Survey text and source labels from an explicitly denied Admin', async () => {
    const source = await seed();
    const attached = await attachedInventory(source);
    await migrateHandle.pool.query(
      `insert into permission.permission_denies
       (workspace_id,actor_id,capability,managed_system_id,created_by_actor_id,reason)
       values ($1,$2,'survey.read',$3,$2,'inventory source denied')`,
      [WORKSPACE_ID, adminId, source.msId],
    );
    const selected = await inventoryRead(adminCookie, `/${attached.id}`);
    expect(selected.statusCode).toBe(200);
    expect(selected.json().content_state).toBe('withheld');
    expect(selected.json()).not.toHaveProperty('source');
    const searched = await inventoryRead(
      adminCookie,
      `?managed_system_id=${source.msId}&q=${encodeURIComponent(APPROVED)}`,
    );
    expect(searched.json()).toEqual({ items: [], page: { has_more: false } });
    const parent = await migrateHandle.pool.query<{ title: string }>(
      'select title from finding.findings where id=$1',
      [attached.findingId],
    );
    const safe = await inventoryRead(
      adminCookie,
      `?managed_system_id=${source.msId}&q=${encodeURIComponent(parent.rows[0]?.title ?? '')}`,
    );
    expect(safe.json().items.map((item: { id: string }) => item.id)).toEqual([attached.id]);
  });

  it.each([
    ['list', 'read-first'],
    ['list', 'revoke-first'],
    ['detail', 'read-first'],
    ['detail', 'revoke-first'],
  ] as const)('inventory %s serializes exact-approval revoke: %s', async (surface, order) => {
    const source = await seed();
    const attached = await attachedInventory(source);
    const blocker = await appHandle.pool.connect();
    const read = () =>
      inventoryRead(
        adminCookie,
        surface === 'detail' ? `/${attached.id}` : `?managed_system_id=${source.msId}`,
      );
    const revoke = () =>
      app.inject({
        method: 'DELETE',
        url: `/survey-responses/${source.responseId}/approved-excerpts/${attached.approval}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
    let first: ReturnType<typeof read> | undefined;
    let second: ReturnType<typeof read> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
        source.responseId,
      ]);
      first = (order === 'read-first' ? read() : revoke()).then((r) => r);
      await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, first);
      second = (order === 'read-first' ? revoke() : read()).then((r) => r);
      await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 2, second);
      await blocker.query('commit');
      const [a, b] = await Promise.all([first, second]);
      const result = order === 'read-first' ? a : b;
      expect(result.statusCode).toBe(200);
      expect((order === 'read-first' ? b : a).statusCode).toBe(200);
      const item = surface === 'detail' ? result.json() : result.json().items[0];
      expect(item.quote_or_summary).toBe(order === 'read-first' ? APPROVED : undefined);
      expect(item.content_state).toBe(order === 'read-first' ? 'available' : 'withheld');
      expect((await read()).body).not.toContain(APPROVED);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled([first, second].filter((p) => p !== undefined));
    }
  });

  it('inventory hides foreign workspace highlights and rejects foreign cursor context', async () => {
    const responseId = await seedForeignResponse();
    const foreign = await migrateHandle.pool.query<{
      workspace_id: string;
      primary_managed_system_id: string;
      created_by: string;
    }>(
      `select s.workspace_id,s.primary_managed_system_id,s.created_by from survey.surveys s
      join survey.survey_responses r on r.survey_id=s.id where r.id=$1`,
      [responseId],
    );
    const subject = foreign.rows[0];
    if (!subject) throw new Error('foreign fixture absent');
    const findingId = randomUUID();
    const highlightId = randomUUID();
    try {
      await migrateHandle.pool.query(
        `insert into finding.findings (id,workspace_id,display_id,primary_managed_system_id,
          title,summary,source_type,severity,status,created_by)
         values ($1,$2,'FIN-FOREIGN',$3,'foreign hidden title','foreign summary','manual','medium','draft',$4)`,
        [findingId, subject.workspace_id, subject.primary_managed_system_id, subject.created_by],
      );
      await migrateHandle.pool.query(
        `insert into finding.evidence_highlights (id,workspace_id,finding_id,primary_managed_system_id,
          source_type,quote_or_summary,created_by)
         values ($1,$2,$3,$4,'note','foreign hidden quote',$5)`,
        [
          highlightId,
          subject.workspace_id,
          findingId,
          subject.primary_managed_system_id,
          subject.created_by,
        ],
      );
      expect((await inventoryRead(adminCookie, `/${highlightId}`)).statusCode).toBe(404);
      expect((await inventoryRead(adminCookie, '?q=foreign hidden')).json()).toEqual({
        items: [],
        page: { has_more: false },
      });
      const cursor = Buffer.from(
        JSON.stringify({
          timestamp: '2026-10-13T00:00:00Z',
          id: highlightId,
          workspace: subject.workspace_id,
          actor: adminId,
          scope: 'all',
          source: 'all',
          q: '',
        }),
      ).toString('base64url');
      expect((await inventoryRead(adminCookie, `?cursor=${cursor}`)).statusCode).toBe(422);
    } finally {
      await migrateHandle.pool.query('delete from finding.evidence_highlights where id=$1', [
        highlightId,
      ]);
      await migrateHandle.pool.query('delete from finding.findings where id=$1', [findingId]);
    }
  });

  it('cleanup removes foreign Finding rows an aborted test leaves behind (#1147)', async () => {
    const responseId = await seedForeignResponse();
    const foreign = await migrateHandle.pool.query<{
      workspace_id: string;
      primary_managed_system_id: string;
      created_by: string;
    }>(
      `select s.workspace_id,s.primary_managed_system_id,s.created_by from survey.surveys s
      join survey.survey_responses r on r.survey_id=s.id where r.id=$1`,
      [responseId],
    );
    const subject = foreign.rows[0];
    if (!subject) throw new Error('foreign fixture absent');
    // Reproduce what a timed-out sibling leaves behind: its finally never runs,
    // so a foreign Finding and highlight stay while cleanup owns the workspace.
    const findingId = randomUUID();
    await migrateHandle.pool.query(
      `insert into finding.findings (id,workspace_id,display_id,primary_managed_system_id,
        title,summary,source_type,severity,status,created_by)
       values ($1,$2,'FIN-ABORT',$3,'aborted title','aborted summary','manual','medium','draft',$4)`,
      [findingId, subject.workspace_id, subject.primary_managed_system_id, subject.created_by],
    );
    await migrateHandle.pool.query(
      `insert into finding.evidence_highlights (id,workspace_id,finding_id,primary_managed_system_id,
        source_type,quote_or_summary,created_by)
       values ($1,$2,$3,$4,'note','aborted quote',$5)`,
      [
        randomUUID(),
        subject.workspace_id,
        findingId,
        subject.primary_managed_system_id,
        subject.created_by,
      ],
    );
    await cleanup();
    const left = await migrateHandle.pool.query<{
      highlights: string;
      findings: string;
      workspaces: string;
    }>(
      `select
         (select count(*) from finding.evidence_highlights where workspace_id=$1)::text as highlights,
         (select count(*) from finding.findings where workspace_id=$1)::text as findings,
         (select count(*) from core.workspaces where id=$1)::text as workspaces`,
      [subject.workspace_id],
    );
    expect(left.rows).toEqual([{ highlights: '0', findings: '0', workspaces: '0' }]);
  });

  it('measures cross-Finding Survey batch hydration and stable continuation', async () => {
    const scopeIds: string[] = [];
    for (let index = 0; index < 4; index++) {
      const source = await seed();
      scopeIds.push(source.msId);
      const creator = await actor(); // one Actor per sensitive-tier burst
      for (const capability of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
        await grant(creator.id, capability, source.msId);
      const approvals = await migrateHandle.pool.query<{ id: string }>(
        `insert into survey.survey_response_excerpt_approvals
          (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
         select $1::uuid,$2::uuid,$3::uuid,$4::uuid,'inventory-fanout excerpt',$5::uuid
         from generate_series(1,75) n returning id`,
        [WORKSPACE_ID, source.surveyId, source.responseId, source.questionId, adminId],
      );
      const created = await post(creator.cookie, source.responseId, {
        severity: 'medium',
        approved_excerpt_ids: approvals.rows.map((row) => row.id),
      });
      expect(created.statusCode).toBe(201);
    }
    const url = '?source_type=survey_response&q=inventory-fanout&limit=100';
    const start = performance.now();
    const first = await inventoryRead(adminCookie, url);
    const firstMs = performance.now() - start;
    expect(first.statusCode).toBe(200);
    let page = listEvidenceInventoryResponseSchema.parse(first.json());
    const sourcePlan = await appHandle.pool.query(
      'explain (analyze,buffers,format json) select * from survey.read_inventory_highlight_evidence($1::uuid,$2::uuid[])',
      [WORKSPACE_ID, page.items.map((item) => item.id)],
    );
    const continuationStart = performance.now();
    const next = await inventoryRead(
      adminCookie,
      `${url}&cursor=${encodeURIComponent(page.page.cursor ?? '')}`,
    );
    const continuationMs = performance.now() - continuationStart;
    expect(next.statusCode).toBe(200);
    const replay = await inventoryRead(
      adminCookie,
      `${url}&cursor=${encodeURIComponent(page.page.cursor ?? '')}`,
    );
    expect(replay.json()).toEqual(next.json());
    const seen = new Set<string>();
    let pages = 0;
    while (true) {
      expect(page.items.length).toBeLessThanOrEqual(100);
      for (const item of page.items) {
        expect(item.content_state).toBe('available');
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      pages++;
      if (!page.page.has_more) break;
      const continued = await inventoryRead(
        adminCookie,
        `${url}&cursor=${encodeURIComponent(page.page.cursor ?? '')}`,
      );
      expect(continued.statusCode).toBe(200);
      page = listEvidenceInventoryResponseSchema.parse(continued.json());
    }
    expect(seen.size).toBe(300);
    expect(pages).toBe(3);
    console.info('W-1106 Survey pagination measurement', {
      surveys: 4,
      responses: 4,
      findings: 4,
      highlights: seen.size,
      scopes: scopeIds.length,
      sourcePlan: sourcePlan.rows,
      firstMs,
      continuationMs,
      pages,
    });
  }, 60_000);

  // #1109 additions use the new existing-target route. Personal creation tests above stay intact.
  async function attachmentActor() {
    const index = attachmentActorIndex++;
    const cached = attachmentActors[index];
    if (cached) return cached;
    const seeded = await actor();
    attachmentActors[index] = seeded;
    return seeded;
  }
  async function safeAttachmentSource(status: 'open' | 'draft' = 'open', answers = 5) {
    const source = await seed(status);
    for (let index = 1; index < 5; index++) {
      const respondent = await insertDevActor(
        migrateHandle,
        WORKSPACE_ID,
        `${SLUG}-${randomUUID()}`,
      );
      const response = await migrateHandle.pool.query<{ id: string }>(
        `insert into survey.survey_responses (workspace_id,survey_id,respondent_actor_id,identity_protected,submitted_at)
         values ($1,$2,$3,true,now()) returning id`,
        [WORKSPACE_ID, source.surveyId, respondent.id],
      );
      if (index < answers)
        await migrateHandle.pool.query(
          `insert into survey.survey_response_answers (workspace_id,survey_id,response_id,question_id,answer_kind,answer_value)
         values ($1,$2,$3,$4,'text',$5::jsonb)`,
          [
            WORKSPACE_ID,
            source.surveyId,
            response.rows[0]?.id,
            source.questionId,
            JSON.stringify(RAW_ANSWER),
          ],
        );
    }
    const approval = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_response_excerpt_approvals
       (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [WORKSPACE_ID, source.surveyId, source.responseId, source.questionId, APPROVED, adminId],
    );
    return { ...source, approvalId: approval.rows[0]?.id };
  }
  async function attachmentTarget(msId: string, status: 'draft' | 'archived' = 'draft') {
    return insertFindingRow(migrateHandle, {
      workspaceId: WORKSPACE_ID,
      primaryManagedSystemId: msId,
      sourceId: randomUUID(),
      createdBy: adminId,
      status,
    });
  }
  function attach(cookie: string, findingId: string, body: object, key: string = randomUUID()) {
    return app.inject({
      method: 'POST',
      url: `/findings/${findingId}/survey-evidence`,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      payload: body,
    });
  }
  async function attachmentResidue(findingId: string, actorId: string) {
    const result = await migrateHandle.pool.query(
      `select
        (select evidence_count from finding.findings where id=$1::uuid) as counter,
        (select count(*)::int from finding.evidence_highlights where finding_id=$1::uuid) as highlights,
        (select count(*)::int from survey.highlight_response_bindings b join finding.evidence_highlights h on h.id=b.highlight_id where h.finding_id=$1::uuid) as bindings,
        (select count(*)::int from core.entity_links where target_id=$1::uuid) as links,
        (select count(*)::int from core.audit_log where actor_id=$2::uuid) as audits,
        (select count(*)::int from core.idempotency_keys where actor_id=$2::uuid) as caches`,
      [findingId, actorId],
    );
    return result.rows[0];
  }

  it('#1109 non-personal cross-system attach is atomic, metadata-only and duplicate-free on replay', async () => {
    const source = await safeAttachmentSource();
    const targetSystem = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      uid(SLUG),
      'Target MS',
    );
    const target = await attachmentTarget(targetSystem);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', targetSystem);
    await grant(reader.id, 'finding.read', targetSystem);
    const body = {
      approved_excerpt_id: source.approvalId,
      sentiment: 'negative',
      importance: 'high',
    };
    const key = randomUUID();
    const parentsBefore = await migrateHandle.pool.query(
      `select (select count(*)::int from finding.findings where workspace_id=$1::uuid) as findings,
        (select count(*)::int from voc.vocs where workspace_id=$1::uuid) as vocs`,
      [WORKSPACE_ID],
    );
    const first = await attach(reader.cookie, target.id, body, key);
    expect(first.statusCode).toBe(201);
    const metadata = attachSurveyEvidenceResponseSchema.parse(first.json());
    expect(metadata.finding_id).toBe(target.id);
    expect(await attachmentResidue(target.id, reader.id)).toEqual({
      counter: 1,
      highlights: 1,
      bindings: 1,
      links: 1,
      audits: 2,
      caches: 1,
    });
    expect((await attach(reader.cookie, target.id, body, key)).json()).toEqual(metadata);
    expect(
      (await attach(reader.cookie, target.id, { ...body, importance: 'low' }, key)).statusCode,
    ).toBe(409);
    expect(await attachmentResidue(target.id, reader.id)).toEqual({
      counter: 1,
      highlights: 1,
      bindings: 1,
      links: 1,
      audits: 2,
      caches: 1,
    });
    const publicRows = await appHandle.pool.query(
      'select source_id,approved_excerpt_id,quote_or_summary from finding.evidence_highlights where id=$1',
      [metadata.evidence_highlight_id],
    );
    expect(publicRows.rows).toEqual([
      { source_id: null, approved_excerpt_id: null, quote_or_summary: null },
    ]);
    const links = await migrateHandle.pool.query(
      'select relation_type,visibility,source_id from core.entity_links where target_id=$1',
      [target.id],
    );
    expect(links.rows).toEqual([
      { relation_type: 'evidence_of', visibility: 'internal_only', source_id: source.responseId },
    ]);
    const audits = await migrateHandle.pool.query(
      'select event_type,detail from core.audit_log where actor_id=$1',
      [reader.id],
    );
    expect(audits.rows.map((row) => row.event_type).sort()).toEqual([
      'entity_link.created',
      'evidence_highlight_added',
    ]);
    expect(JSON.stringify(audits.rows)).not.toContain(APPROVED);
    expect(JSON.stringify(audits.rows)).not.toContain(RAW_ANSWER);
    const cached = await migrateHandle.pool.query(
      'select response_body from core.idempotency_keys where actor_id=$1 and key=$2',
      [reader.id, key],
    );
    expect(cached.rows[0]?.response_body).toEqual(metadata);
    expect((await counts(source.responseId)).findings).toBe(0);
    const parentsAfter = await migrateHandle.pool.query(
      `select (select count(*)::int from finding.findings where workspace_id=$1::uuid) as findings,
        (select count(*)::int from voc.vocs where workspace_id=$1::uuid) as vocs`,
      [WORKSPACE_ID],
    );
    expect(parentsAfter.rows).toEqual(parentsBefore.rows);
    const privateBinding = await migrateHandle.pool.query(
      `select response_id, approved_excerpt_id, approved_excerpt_snapshot
        from survey.highlight_response_bindings where highlight_id=$1`,
      [metadata.evidence_highlight_id],
    );
    expect(privateBinding.rows).toEqual([
      {
        response_id: source.responseId,
        approved_excerpt_id: source.approvalId,
        approved_excerpt_snapshot: APPROVED,
      },
    ]);

    await migrateHandle.pool.query(
      'update survey.survey_response_excerpt_approvals set revoked_at=now() where id=$1',
      [source.approvalId],
    );
    const revokedReplay = await attach(reader.cookie, target.id, body, key);
    expect(revokedReplay.statusCode).toBe(201);
    expect(revokedReplay.json()).toEqual(metadata);
    expect(await attachmentResidue(target.id, reader.id)).toEqual({
      counter: 1,
      highlights: 1,
      bindings: 1,
      links: 1,
      audits: 2,
      caches: 1,
    });
    const fresh = await app.inject({
      method: 'GET',
      url: `/findings/${target.id}/evidence-highlights`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(fresh.body).not.toContain(APPROVED);
  });
  it('#1109 two approvals of one response yield two highlights and one active evidence link', async () => {
    const source = await safeAttachmentSource();
    const second = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_response_excerpt_approvals (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
       values ($1,$2,$3,$4,'second redaction',$5) returning id`,
      [WORKSPACE_ID, source.surveyId, source.responseId, source.questionId, adminId],
    );
    const target = await attachmentTarget(source.msId);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    for (const approved_excerpt_id of [source.approvalId, second.rows[0]?.id]) {
      expect((await attach(reader.cookie, target.id, { approved_excerpt_id })).statusCode).toBe(
        201,
      );
    }
    expect(await attachmentResidue(target.id, reader.id)).toEqual({
      counter: 2,
      highlights: 2,
      bindings: 2,
      links: 1,
      audits: 3,
      caches: 2,
    });
  });

  it.each([
    ['target-denied/source-denied', 'deny_target', 403],
    ['target-denied/unknown-selection', 'unknown_target_denied', 403],
    ['source-denied/revoked', 'deny_source_revoked', 404],
    ['unknown selection', 'unknown', 404],
    ['revoked selection', 'revoked', 422],
    ['question suppressed', 'suppressed', 422],
    ['draft source', 'draft', 409],
    ['archived target', 'archived', 409],
  ] as const)('#1109 orders %s without mutation residue', async (_label, variant, status) => {
    const source = await safeAttachmentSource(
      variant === 'draft' ? 'draft' : 'open',
      variant === 'suppressed' ? 1 : 5,
    );
    const target = await attachmentTarget(
      source.msId,
      variant === 'archived' ? 'archived' : 'draft',
    );
    const reader = await attachmentActor();
    if (!['deny_target', 'unknown_target_denied'].includes(variant))
      await grant(reader.id, 'finding.manage', source.msId);
    if (!['deny_target', 'deny_source_revoked'].includes(variant))
      await grant(reader.id, 'survey.read', source.msId);
    if (['revoked', 'deny_source_revoked'].includes(variant))
      await migrateHandle.pool.query(
        'update survey.survey_response_excerpt_approvals set revoked_at=now() where id=$1',
        [source.approvalId],
      );
    const before = await attachmentResidue(target.id, reader.id);
    const result = await attach(reader.cookie, target.id, {
      approved_excerpt_id: ['unknown', 'unknown_target_denied'].includes(variant)
        ? randomUUID()
        : source.approvalId,
    });
    expect(result.statusCode).toBe(status);
    expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
    expect(JSON.stringify(result.json())).not.toContain(APPROVED);
  });

  it.each(['response_id', 'quote_or_summary', 'source_id', 'unknown'])(
    '#1109 rejects strict body field %s before target access',
    async (field) => {
      const reader = await attachmentActor();
      const result = await attach(reader.cookie, randomUUID(), {
        approved_excerpt_id: randomUUID(),
        [field]: randomUUID(),
      });
      expect(result.statusCode).toBe(422);
      expect(result.json().code).toBe('validation.failed');
    },
  );

  it('#1109 validates UUIDv4 header before target access', async () => {
    const reader = await attachmentActor();
    const result = await attach(
      reader.cookie,
      randomUUID(),
      { approved_excerpt_id: randomUUID() },
      'bad',
    );
    expect(result.statusCode).toBe(422);
    expect(result.json().code).toBe('validation.malformed_idempotency_key');
  });

  it('#1109 adds multiple other responses without rewriting derived lineage or immutable history', async () => {
    const origin = await seed();
    const creator = await attachmentActor();
    for (const permission of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
      await grant(creator.id, permission, origin.msId);
    const parent = await post(creator.cookie, origin.responseId, {
      severity: 'medium',
      approved_excerpt_ids: [],
    });
    expect(parent.statusCode).toBe(201);
    const findingId = parent.json().id;
    const history = await migrateHandle.pool.query(
      'select * from survey.finding_response_bindings where finding_id=$1',
      [findingId],
    );
    const reader = await attachmentActor();
    await grant(reader.id, 'finding.manage', origin.msId);
    for (let index = 0; index < 2; index++) {
      const source = await safeAttachmentSource();
      await grant(reader.id, 'survey.read', source.msId);
      expect(
        (await attach(reader.cookie, findingId, { approved_excerpt_id: source.approvalId }))
          .statusCode,
      ).toBe(201);
    }
    const after = await migrateHandle.pool.query(
      'select * from survey.finding_response_bindings where finding_id=$1',
      [findingId],
    );
    expect(after.rows).toEqual(history.rows);
    const links = await migrateHandle.pool.query(
      'select relation_type,source_id from core.entity_links where target_id=$1 order by relation_type',
      [findingId],
    );
    expect(links.rows.filter((row) => row.relation_type === 'generated_finding')).toEqual([
      { relation_type: 'generated_finding', source_id: origin.responseId },
    ]);
    expect(links.rows.filter((row) => row.relation_type === 'evidence_of')).toHaveLength(2);
    expect((await attachmentResidue(findingId, reader.id)).counter).toBe(2);
  });

  it('#1109 holder below-threshold attach remains safe while a non-holder Admin is suppressed', async () => {
    const source = await seed();
    const approval = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_response_excerpt_approvals (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [WORKSPACE_ID, source.surveyId, source.responseId, source.questionId, APPROVED, adminId],
    );
    const target = await attachmentTarget(source.msId);
    expect(
      (await attach(adminCookie, target.id, { approved_excerpt_id: approval.rows[0]?.id }))
        .statusCode,
    ).toBe(422);
    const reader = await attachmentActor();
    for (const permission of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
      await grant(reader.id, permission, source.msId);
    const result = await attach(reader.cookie, target.id, {
      approved_excerpt_id: approval.rows[0]?.id,
    });
    expect(result.statusCode).toBe(201);
    expect(attachSurveyEvidenceResponseSchema.safeParse(result.json()).success).toBe(true);
    const audits = await migrateHandle.pool.query(
      "select id from core.audit_log where actor_id=$1 and event_type='survey_response_personal_read'",
      [reader.id],
    );
    expect(audits.rows).toEqual([]);
  });

  it('shows unprotected aggregate counts and refuses an approved excerpt attachment below threshold', async () => {
    const source = await seed('open', false);
    const approval = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_response_excerpt_approvals (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [WORKSPACE_ID, source.surveyId, source.responseId, source.questionId, APPROVED, adminId],
    );
    const result = await app.inject({
      method: 'GET',
      url: `/surveys/${source.surveyId}/results`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(result.statusCode).toBe(200);
    expect(surveyResultDtoSchema.parse(result.json())).toMatchObject({
      response_state: 'visible',
      questions: [{ answer_count: 1, excerpts: [], excerpts_suppressed: true }],
    });
    expect(result.body).not.toContain(APPROVED);

    const target = await attachmentTarget(source.msId);
    const before = await attachmentResidue(target.id, adminId);
    const rejected = await attach(adminCookie, target.id, {
      approved_excerpt_id: approval.rows[0]?.id,
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toMatchObject({
      detail: { fields: [{ path: ['approved_excerpt_id'], code: 'invalid' }] },
    });
    expect(await attachmentResidue(target.id, adminId)).toEqual(before);
  });

  it('#1109 a source-granted Developer still needs an independent target-system grant', async () => {
    const source = await safeAttachmentSource();
    const otherSystem = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      uid(SLUG),
      'Other target',
    );
    const target = await attachmentTarget(otherSystem);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    const before = await attachmentResidue(target.id, reader.id);
    expect(
      (await attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId }))
        .statusCode,
    ).toBe(403);
    expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
  });

  it('#1109 denied Admin cannot distinguish draft/revoked source selections', async () => {
    const source = await safeAttachmentSource('draft');
    const target = await attachmentTarget(source.msId);
    await migrateHandle.pool.query(
      `insert into permission.permission_denies (workspace_id,actor_id,capability,managed_system_id,reason,created_by_actor_id)
       values ($1,$2,'survey.read',$3,'source denied',$2)`,
      [WORKSPACE_ID, adminId, source.msId],
    );
    expect(
      (await attach(adminCookie, target.id, { approved_excerpt_id: source.approvalId })).statusCode,
    ).toBe(404);
  });

  it('#1109 foreign approval cannot select local evidence', async () => {
    const source = await safeAttachmentSource();
    const target = await attachmentTarget(source.msId);
    const reader = await attachmentActor();
    await grant(reader.id, 'finding.manage', source.msId);
    const foreignResponse = await seedForeignResponse();
    const question = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_questions (workspace_id,survey_id,kind,prompt,is_required,sort_order,branch_depth)
       select workspace_id,survey_id,'text','Foreign question',false,0,0 from survey.survey_responses where id=$1 returning id`,
      [foreignResponse],
    );
    const approval = await migrateHandle.pool.query<{ id: string }>(
      `insert into survey.survey_response_excerpt_approvals (workspace_id,survey_id,response_id,question_id,redacted_excerpt,approved_by)
       select workspace_id,survey_id,id,$2,'foreign approved',respondent_actor_id from survey.survey_responses where id=$1 returning id`,
      [foreignResponse, question.rows[0]?.id],
    );
    try {
      const before = await attachmentResidue(target.id, reader.id);
      expect(
        (await attach(reader.cookie, target.id, { approved_excerpt_id: approval.rows[0]?.id }))
          .statusCode,
      ).toBe(404);
      expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
    } finally {
      await migrateHandle.pool.query(
        'delete from survey.survey_response_excerpt_approvals where id=$1',
        [approval.rows[0]?.id],
      );
    }
  });

  it('#1109 invalid target classification and a late link failure leave no residue', async () => {
    const source = await safeAttachmentSource();
    const target = await attachmentTarget(source.msId);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    const wrongSystem = await insertMsDirectly(
      migrateHandle,
      WORKSPACE_ID,
      uid(SLUG),
      'Wrong Area system',
    );
    const area = await createAa(app, adminCookie, {
      managed_system_id: wrongSystem,
      slug: uid(SLUG),
      name: 'Wrong target Area',
    });
    const before = await attachmentResidue(target.id, reader.id);
    expect(
      (
        await attach(reader.cookie, target.id, {
          approved_excerpt_id: source.approvalId,
          analytics_area_id: area,
        })
      ).statusCode,
    ).toBe(422);
    expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
    const operator = await migrateHandle.pool.connect();
    try {
      await operator.query('set role platform_entity_links_survey_mutator_owner');
      await operator.query(
        'revoke execute on function core.create_survey_finding_link(uuid,uuid,uuid,text,uuid,uuid) from platform_app',
      );
      const privilege = await operator.query<{ can_execute: boolean }>(
        "select has_function_privilege('platform_app', 'core.create_survey_finding_link(uuid,uuid,uuid,text,uuid,uuid)', 'EXECUTE') as can_execute",
      );
      expect(privilege.rows[0]?.can_execute).toBe(false);
      expect(
        (await attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId }))
          .statusCode,
      ).toBe(500);
    } finally {
      try {
        await operator.query(
          'grant execute on function core.create_survey_finding_link(uuid,uuid,uuid,text,uuid,uuid) to platform_app',
        );
      } finally {
        try {
          await operator.query('reset role');
        } finally {
          operator.release();
        }
      }
    }
    expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
  });

  it('Finding status and approved excerpt attachment serialize Finding before its bound response', async () => {
    const source = await safeAttachmentSource();
    const creator = await attachmentActor();
    for (const permission of ['survey.read', 'survey.read_personal_responses', 'finding.manage'])
      await grant(creator.id, permission, source.msId);
    const parent = await post(creator.cookie, source.responseId, {
      severity: 'high',
      approved_excerpt_ids: [],
    });
    expect(parent.statusCode).toBe(201);
    const finding = parent.json();
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    const blocker = await appHandle.pool.connect();
    let patch: Promise<{ statusCode: number; body: string }> | undefined;
    let attachment: ReturnType<typeof attach> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
        source.responseId,
      ]);
      patch = app
        .inject({
          method: 'PATCH',
          url: `/findings/${finding.id}`,
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${creator.cookie}`,
            'idempotency-key': randomUUID(),
            'if-match': finding.updated_at,
          },
          payload: { status: 'active' },
        })
        .then((r) => r);
      await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, patch);
      attachment = attach(reader.cookie, finding.id, {
        approved_excerpt_id: source.approvalId,
      }).then((r) => r);
      // Observe a second live connection blocked on the first command, not a timer race.
      const deadline = Date.now() + 1500;
      let findingWaiter = false;
      while (Date.now() < deadline) {
        const queue = await migrateHandle.pool.query<{ found: boolean }>(
          `
            SELECT EXISTS (SELECT 1 FROM pg_locks r
              JOIN pg_locks w ON NOT w.granted AND w.pid<>r.pid AND r.pid=ANY(pg_blocking_pids(w.pid))
              WHERE r.locktype='advisory' AND NOT r.granted
                AND r.objsubid=1 AND r.classid=((hashtextextended($1,0)>>32)&4294967295)::oid
                AND r.objid=(hashtextextended($1,0)&4294967295)::oid) AS found`,
          [source.responseId],
        );
        if (queue.rows[0]?.found) {
          findingWaiter = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(findingWaiter, 'attachment must wait on status command holding Finding').toBe(true);
      await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, patch);
      await blocker.query('commit');
      const [status, attached] = await Promise.all([patch, attachment]);
      expect(status.body).not.toContain('40P01');
      expect(attached.body).not.toContain('40P01');
      expect(status.statusCode).toBe(200);
      expect(attached.statusCode).toBe(201);
      expect((await attachmentResidue(finding.id, reader.id)).highlights).toBe(1);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled([patch, attachment].filter((p) => p !== undefined));
    }
  });

  it.each(['attach-first', 'revoke-first'] as const)(
    '#1109 response lock proves %s attachment/revoke serialization',
    async (order) => {
      const source = await safeAttachmentSource();
      const target = await attachmentTarget(source.msId);
      const reader = await attachmentActor();
      await grant(reader.id, 'survey.read', source.msId);
      await grant(reader.id, 'finding.manage', source.msId);
      const revoker = await attachmentActor();
      for (const permission of ['survey.read', 'survey.manage', 'survey.read_personal_responses'])
        await grant(revoker.id, permission, source.msId);
      const doAttach = () =>
        attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId });
      const revoke = () =>
        app.inject({
          method: 'DELETE',
          url: `/survey-responses/${source.responseId}/approved-excerpts/${source.approvalId}`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${revoker.cookie}` },
        });
      const blocker = await appHandle.pool.connect();
      let first: ReturnType<typeof doAttach> | undefined;
      let second: ReturnType<typeof doAttach> | undefined;
      try {
        await blocker.query('begin');
        await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
          source.responseId,
        ]);
        first = (order === 'attach-first' ? doAttach() : revoke()).then((r) => r);
        await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, first);
        second = (order === 'attach-first' ? revoke() : doAttach()).then((r) => r);
        await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 2, second);
        await blocker.query('commit');
        const [a, b] = await Promise.all([first, second]);
        expect((order === 'attach-first' ? a : b).statusCode).toBe(
          order === 'attach-first' ? 201 : 422,
        );
        expect((order === 'attach-first' ? b : a).statusCode).toBe(200);
        expect((await attachmentResidue(target.id, reader.id)).highlights).toBe(
          order === 'attach-first' ? 1 : 0,
        );
        const read = await app.inject({
          method: 'GET',
          url: `/findings/${target.id}/evidence-highlights`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        });
        expect(read.body).not.toContain(APPROVED);
      } finally {
        await blocker.query('rollback');
        blocker.release();
        await Promise.allSettled([first, second].filter((p) => p !== undefined));
      }
    },
  );

  async function waitForSettingsWaiter(
    blockerPid: number | undefined,
    pending: Promise<{ statusCode: number }>,
  ) {
    if (blockerPid === undefined) throw new Error('settings blocker has no backend pid');
    const deadline = Date.now() + 1500;
    const completed = pending.then((r): never => {
      throw new Error(`Request completed before settings barrier: ${r.statusCode}`);
    });
    while (Date.now() < deadline) {
      const waiting = await Promise.race([
        completed,
        migrateHandle.pool.query<{ count: number }>(
          `select count(*)::int as count from pg_stat_activity
         where $1::int=any(pg_blocking_pids(pid))`,
          [blockerPid],
        ),
      ]);
      if ((waiting.rows[0]?.count ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('No observed settings lock waiter');
  }

  it('#1109 threshold update committed ahead of waiting attachment rejects it with no residue', async () => {
    const source = await safeAttachmentSource();
    const target = await attachmentTarget(source.msId);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    const old = await migrateHandle.pool.query<{ survey_anonymity_threshold: number }>(
      'select survey_anonymity_threshold from core.workspace_settings where workspace_id=$1',
      [WORKSPACE_ID],
    );
    await migrateHandle.pool.query(
      `insert into core.workspace_settings (workspace_id,survey_anonymity_threshold)
      values ($1,5) on conflict (workspace_id) do update set survey_anonymity_threshold=5`,
      [WORKSPACE_ID],
    );
    const blocker = await migrateHandle.pool.connect();
    let pending: ReturnType<typeof attach> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query(
        'update core.workspace_settings set survey_anonymity_threshold=6 where workspace_id=$1',
        [WORKSPACE_ID],
      );
      const pid = (await blocker.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]
        ?.pid;
      const before = await attachmentResidue(target.id, reader.id);
      pending = attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId }).then(
        (r) => r,
      );
      await waitForSettingsWaiter(pid, pending);
      await blocker.query('commit');
      expect((await pending).statusCode).toBe(422);
      expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled(pending ? [pending] : []);
      if (old.rows[0])
        await migrateHandle.pool.query(
          'update core.workspace_settings set survey_anonymity_threshold=$2 where workspace_id=$1',
          [WORKSPACE_ID, old.rows[0].survey_anonymity_threshold],
        );
      else
        await migrateHandle.pool.query(
          'delete from core.workspace_settings where workspace_id=$1',
          [WORKSPACE_ID],
        );
    }
  });

  it('#1109 attachment holds threshold authorization until commit before a later threshold update', async () => {
    const source = await safeAttachmentSource();
    const target = await attachmentTarget(source.msId);
    const reader = await attachmentActor();
    await grant(reader.id, 'survey.read', source.msId);
    await grant(reader.id, 'finding.manage', source.msId);
    const old = await migrateHandle.pool.query<{ survey_anonymity_threshold: number }>(
      'select survey_anonymity_threshold from core.workspace_settings where workspace_id=$1',
      [WORKSPACE_ID],
    );
    await migrateHandle.pool.query(
      `insert into core.workspace_settings (workspace_id,survey_anonymity_threshold)
      values ($1,5) on conflict (workspace_id) do update set survey_anonymity_threshold=5`,
      [WORKSPACE_ID],
    );
    const blocker = await appHandle.pool.connect();
    let pending: ReturnType<typeof attach> | undefined;
    let update: ReturnType<typeof attach> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
        source.responseId,
      ]);
      pending = attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId }).then(
        (r) => r,
      );
      await waitForResponseEvidenceWaiters(migrateHandle, source.responseId, 1, pending);
      // The queued attachment has already acquired the settings singleton.
      const holder = await migrateHandle.pool.query<{ pid: number }>(
        `select pid from pg_locks where locktype='advisory' and not granted and objsubid=1
          and classid=((hashtextextended($1,0)>>32)&4294967295)::oid
          and objid=(hashtextextended($1,0)&4294967295)::oid`,
        [source.responseId],
      );
      update = app
        .inject({
          method: 'PATCH',
          url: '/workspace/settings',
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
            'content-type': 'application/json',
          },
          payload: { survey_anonymity_threshold: 6 },
        })
        .then((r) => r);
      await waitForSettingsWaiter(holder.rows[0]?.pid, update);
      await blocker.query('commit');
      expect((await pending).statusCode).toBe(201);
      expect((await update).statusCode).toBe(200);
      const before = await attachmentResidue(target.id, reader.id);
      expect(
        (await attach(reader.cookie, target.id, { approved_excerpt_id: source.approvalId }))
          .statusCode,
      ).toBe(422);
      expect(await attachmentResidue(target.id, reader.id)).toEqual(before);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await Promise.allSettled([pending, update].filter((p) => p !== undefined));
      if (old.rows[0])
        await migrateHandle.pool.query(
          'update core.workspace_settings set survey_anonymity_threshold=$2 where workspace_id=$1',
          [WORKSPACE_ID, old.rows[0].survey_anonymity_threshold],
        );
      else
        await migrateHandle.pool.query(
          'delete from core.workspace_settings where workspace_id=$1',
          [WORKSPACE_ID],
        );
    }
  });
});
