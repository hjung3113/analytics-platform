// #510 part B (FO ADR-0055): route-level contracts for the outcome follow-up
// commands. Fixtures are seeded through the migrate handle; sessions are
// seeded via SQL (submit-more-info pattern) so this suite never spends the
// shared mock-login rate-limit bucket, and each test uses its own actor so
// the mutation tier (10/min/actor) cannot mask behavior.
//
// Rejected commands additionally assert that no state row and no audit row
// were written, so a regression cannot silently mutate on denial.
import { randomUUID } from 'node:crypto';
import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';
import { insertSurveyFindingFixture } from '../../../test-support/survey-finding-fixtures.js';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TEST_PREFIX = `survey-followup-${randomUUID()}`;

type Actor = { id: string; externalId: string; roleLevel: string; cookie: string };
type Subject = {
  msId: string;
  surveyId: string;
  responseId: string;
};

describe.skipIf(!runIntegration)('POST /survey-responses/:id/mark-no-follow-up (#510)', () => {
  let db: DbHandle;
  let migrateDb: DbHandle;
  let app: FastifyInstance;
  let grantorActorId: string;
  const actorIds: string[] = [];
  const managedSystemIds: string[] = [];
  const surveyIds: string[] = [];
  const responseIds: string[] = [];
  const findingIds: string[] = [];
  const secondaryWorkspaceIds: string[] = [];
  const secondarySurveyIds: string[] = [];
  const secondaryResponseIds: string[] = [];
  const secondaryActorIds: string[] = [];

  const post = async (
    url: string,
    actor: Actor,
    payload: Record<string, unknown>,
    key: string | null = randomUUID(),
  ) => {
    return await app.inject({
      method: 'POST',
      url,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${actor.cookie}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      payload,
    });
  };
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrateDb = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    const grantor = await db.pool.query<{ id: string }>(
      `select id from core.actors where workspace_id = $1 and role_level = 'admin' order by created_at limit 1`,
      [WORKSPACE_ID],
    );
    grantorActorId = grantor.rows[0]?.id ?? '';
    if (!grantorActorId) throw new Error('no admin actor found in seed workspace');
  });

  beforeEach(async () => {
    await migrateDb.pool.query('DELETE FROM core.rate_limits');
  });

  afterAll(async () => {
    if (!migrateDb) return;
    const surveyTrees: Array<{ workspaceId: string; surveys: string[]; responses: string[] }> = [
      { workspaceId: WORKSPACE_ID, surveys: surveyIds, responses: responseIds },
      ...secondaryWorkspaceIds.map((workspaceId, index) => ({
        workspaceId,
        surveys: secondarySurveyIds[index] ? [secondarySurveyIds[index]] : [],
        responses: secondaryResponseIds[index] ? [secondaryResponseIds[index]] : [],
      })),
    ];
    for (const { workspaceId, surveys, responses } of surveyTrees) {
      for (const table of ['recovery_history', 'recovery_presentations', 'recovery_identities']) {
        await migrateDb.pool.query(
          `DELETE FROM dashboard.${table} p WHERE p.workspace_id=$1::uuid AND p.recovery_item_id IN (
          SELECT i.recovery_item_id FROM dashboard.recovery_identities i WHERE i.workspace_id=$1::uuid
          AND (i.source_id=ANY($2::uuid[]) OR i.source_id=ANY($3::uuid[])))`,
          [workspaceId, surveys, findingIds],
        );
      }
      for (const table of [
        'outcome_recovery_history',
        'outcome_recovery_presentations',
        'outcome_recovery_identities',
      ]) {
        await migrateDb.pool.query(
          `DELETE FROM survey.${table} WHERE workspace_id=$1::uuid AND outcome_recovery_item_id::uuid=ANY($2::uuid[])`,
          [workspaceId, responses],
        );
      }
      await migrateDb.pool.query(
        'delete from survey.outcome_follow_up_decisions where response_id = any($1::uuid[])',
        [responses],
      );
      await migrateDb.pool.query(
        "delete from core.entity_links where workspace_id = $1 and source_type = 'survey_response' and source_id = any($2::uuid[])",
        [workspaceId, responses],
      );
      await migrateDb.pool.query(
        'delete from core.idempotency_keys where actor_id = any($1::uuid[])',
        [actorIds],
      );
      await migrateDb.pool.query('delete from core.rate_limits where key = any($1::text[])', [
        actorIds.map((id) => `${WORKSPACE_ID}:${id}`),
      ]);
      await migrateDb.pool.query('delete from core.sessions where actor_id = any($1::uuid[])', [
        actorIds,
      ]);
      await migrateDb.pool.query(
        'delete from core.audit_log where actor_id = any($1::uuid[]) or subject_id = any($2::uuid[])',
        [actorIds, responses],
      );
    }
    // Parent deletion cascades protected response bindings before response teardown.
    await migrateDb.pool.query('delete from finding.findings where id = any($1::uuid[])', [
      findingIds,
    ]);
    for (const { workspaceId, surveys } of surveyTrees) {
      await migrateDb.pool.query(
        'delete from survey.survey_response_answers where workspace_id = $1 and survey_id = any($2::uuid[])',
        [workspaceId, surveys],
      );
      await migrateDb.pool.query(
        'delete from survey.survey_responses where workspace_id = $1 and survey_id = any($2::uuid[])',
        [workspaceId, surveys],
      );
      await migrateDb.pool.query(
        'delete from survey.survey_questions where workspace_id = $1 and survey_id = any($2::uuid[])',
        [workspaceId, surveys],
      );
      await migrateDb.pool.query(
        'delete from survey.surveys where workspace_id = $1 and id = any($2::uuid[])',
        [workspaceId, surveys],
      );
    }
    await migrateDb.pool.query(
      'delete from permission.permission_grants where actor_id = any($1::uuid[])',
      [[...actorIds, ...secondaryActorIds]],
    );
    await migrateDb.pool.query('delete from core.actors where id = any($1::uuid[])', [
      [...actorIds, ...secondaryActorIds],
    ]);
    await deleteRecoveryFixtureParents(
      migrateDb,
      'delete from core.managed_systems where id = any($1::uuid[])',
      [managedSystemIds],
    );
    await deleteRecoveryFixtureParents(
      migrateDb,
      'delete from core.workspaces where id = any($1::uuid[])',
      [secondaryWorkspaceIds],
    );
    await app?.close();
    await db?.close();
    await migrateDb?.close();
  });

  async function createActor(
    roleLevel: 'admin' | 'developer' | 'user',
    grants: string[] = [],
    msId?: string,
  ): Promise<Actor> {
    const externalId = `${TEST_PREFIX}-${randomUUID()}`;
    const inserted = await migrateDb.pool.query<{ id: string }>(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
       values ($1, $2, $3, $2, $4, 'internal_member') returning id`,
      [WORKSPACE_ID, externalId, `${externalId}@example.test`, roleLevel],
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error('test actor seed returned no id');
    actorIds.push(id);
    for (const capability of grants)
      await grantCapability(migrateDb, WORKSPACE_ID, id, capability, msId ?? null, grantorActorId);
    const sessionId = randomUUID();
    await migrateDb.pool.query(
      `insert into core.sessions (id, actor_id, workspace_id, expires_at, last_seen_at, created_at, created_user_agent_summary)
       values (encode(sha256(convert_to($1, 'UTF8')), 'hex'), $2, $3, now() + interval '1 hour', now(), now(), 'integration-test')`,
      [sessionId, id, WORKSPACE_ID],
    );
    return { id, externalId, roleLevel, cookie: sessionId };
  }

  /** Closed outcome survey at the default threshold with one low-band subject. */
  async function seedSubject(options?: {
    type?: 'outcome' | 'discovery';
    status?: 'draft' | 'open' | 'closed';
    subjectRating?: number;
    respondentCount?: number;
  }): Promise<Subject> {
    const type = options?.type ?? 'outcome';
    const status = options?.status ?? 'closed';
    const respondentCount = options?.respondentCount ?? 5;
    const ms = await migrateDb.pool.query<{ id: string }>(
      'insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, $3) returning id',
      [WORKSPACE_ID, `${TEST_PREFIX}-ms-${randomUUID()}`, 'Follow-up MS'],
    );
    const msId = ms.rows[0]?.id;
    if (!msId) throw new Error('managed system seed failed');
    managedSystemIds.push(msId);
    const respondents: string[] = [];
    for (let index = 0; index < respondentCount; index += 1) {
      const actor = await migrateDb.pool.query<{ id: string }>(
        `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
         values ($1, $2, $3, $2, 'user', 'internal_member') returning id`,
        [
          WORKSPACE_ID,
          `${TEST_PREFIX}-respondent-${randomUUID()}`,
          `${TEST_PREFIX}-r-${randomUUID()}@example.test`,
        ],
      );
      const id = actor.rows[0]?.id;
      if (!id) throw new Error('respondent seed failed');
      secondaryActorIds.push(id);
      respondents.push(id);
    }
    const survey = await migrateDb.pool.query<{ id: string }>(
      `insert into survey.surveys (
         workspace_id, display_id, type, status, title, primary_managed_system_id,
         operator_actor_id, created_by, opened_at, closed_at
       ) values ($1, $2, $3, $4, 'Follow-up survey', $5, $6, $6, $7, $8) returning id`,
      [
        WORKSPACE_ID,
        `SRV-followup-${randomUUID()}`,
        type,
        status,
        msId,
        grantorActorId,
        status === 'draft' ? null : new Date(),
        status === 'closed' ? new Date() : null,
      ],
    );
    const surveyId = survey.rows[0]?.id;
    if (!surveyId) throw new Error('survey seed failed');
    surveyIds.push(surveyId);
    const question = await migrateDb.pool.query<{ id: string }>(
      `insert into survey.survey_questions (workspace_id, survey_id, kind, prompt, rating_min, rating_max, sort_order, branch_depth)
       values ($1, $2, 'rating', 'Did this release help?', 1, 5, 0, 0) returning id`,
      [WORKSPACE_ID, surveyId],
    );
    const questionId = question.rows[0]?.id;
    if (!questionId) throw new Error('question seed failed');
    let subjectResponseId = '';
    for (const [index, respondentId] of respondents.entries()) {
      const rating = index === 0 ? (options?.subjectRating ?? 2) : 5;
      const response = await migrateDb.pool.query<{ id: string }>(
        `insert into survey.survey_responses (workspace_id, survey_id, respondent_actor_id, identity_protected, submitted_at)
         values ($1, $2, $3, true, now()) returning id`,
        [WORKSPACE_ID, surveyId, respondentId],
      );
      const responseId = response.rows[0]?.id;
      if (!responseId) throw new Error('response seed failed');
      if (index === 0) {
        subjectResponseId = responseId;
        responseIds.push(responseId);
      }
      await migrateDb.pool.query(
        `insert into survey.survey_response_answers (workspace_id, survey_id, response_id, question_id, answer_kind, answer_value)
         values ($1, $2, $3, $4, 'rating', $5::jsonb)`,
        [WORKSPACE_ID, surveyId, responseId, questionId, JSON.stringify(rating)],
      );
    }
    return { msId, surveyId, responseId: subjectResponseId };
  }

  /** Poor subject already resolved by an active generated_finding link. */
  async function seedResolvedSubject(): Promise<Subject> {
    const subject = await seedSubject();
    const finding = await insertSurveyFindingFixture<{ id: string }>(
      migrateDb,
      subject.responseId,
      `insert into finding.findings (
         workspace_id, display_id, primary_managed_system_id, title, summary,
         source_type, source_id, severity, status, created_by
       ) values ($1, core.next_display_id($1::uuid, 'finding'), $2, 'Resolved finding', 'summary',
         'survey_response', nullif($3::uuid,$3::uuid), 'medium', 'active', $4) returning id`,
      [WORKSPACE_ID, subject.msId, subject.responseId, grantorActorId],
    );
    const findingId = finding.rows[0]?.id;
    if (!findingId) throw new Error('resolved finding seed failed');
    findingIds.push(findingId);
    await migrateDb.pool.query(
      `insert into core.entity_links (
         workspace_id, source_type, source_id, target_type, target_id, relation_type,
         visibility, status, managed_system_id, created_by
       ) values ($1, 'survey_response', $2, 'finding', $3, 'generated_finding', 'internal_only', 'active', $4, $5)`,
      [WORKSPACE_ID, subject.responseId, findingId, subject.msId, grantorActorId],
    );
    return subject;
  }

  async function decisionRow(responseId: string) {
    const { rows } = await db.pool.query<{
      state: string;
      reason: string;
      managed_system_id: string;
      decided_by_actor_id: string;
    }>(
      'select state, reason, managed_system_id, decided_by_actor_id from survey.outcome_follow_up_decisions where workspace_id = $1 and response_id = $2',
      [WORKSPACE_ID, responseId],
    );
    return rows[0] ?? null;
  }

  async function auditRows(responseId: string, eventType: string) {
    const { rows } = await migrateDb.pool.query<{
      actor_id: string;
      detail: Record<string, unknown>;
    }>(
      'select actor_id, detail from core.audit_log where workspace_id = $1 and subject_id = $2 and event_type = $3',
      [WORKSPACE_ID, responseId, eventType],
    );
    return rows;
  }

  async function gapCount(msId: string): Promise<number> {
    const { rows } = await db.pool.query<{ count: string }>(
      'select survey.count_negative_outcome_without_followup($1::uuid, array[$2]::uuid[])::text as count',
      [WORKSPACE_ID, msId],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async function assertRejectedCleanly(
    responseId: string,
    res: { statusCode: number; json(): unknown },
    expected: { statusCode: number; code: string; failureCode?: string },
  ) {
    expect(res.statusCode).toBe(expected.statusCode);
    const body = res.json() as { code: string; detail?: { failure_code?: string } };
    expect(body.code).toBe(expected.code);
    if (expected.failureCode) expect(body.detail?.failure_code).toBe(expected.failureCode);
    expect(await decisionRow(responseId)).toBeNull();
    expect(await auditRows(responseId, 'survey_outcome_no_follow_up_marked')).toEqual([]);
    expect(await auditRows(responseId, 'survey_outcome_follow_up_reopened')).toEqual([]);
  }

  it('keeps response occurrence/hiding personal while the Survey stays aggregate-active', async () => {
    const subject = await seedSubject({ respondentCount: 6 });
    const extra = (
      await migrateDb.pool.query<{ id: string }>(
        `SELECT id FROM survey.survey_responses
        WHERE survey_id=$1::uuid AND id<>$2::uuid ORDER BY id LIMIT 1`,
        [subject.surveyId, subject.responseId],
      )
    ).rows[0]?.id;
    await migrateDb.pool.query(
      "UPDATE survey.survey_response_answers SET answer_value='2'::jsonb WHERE response_id=$1::uuid",
      [extra],
    );
    const holder = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const other = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses'],
      subject.msId,
    );
    const admin = await createActor('admin');
    const get = (url: string, actor: Actor) =>
      app.inject({
        method: 'GET',
        url,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${actor.cookie}` },
      });
    const presentation = (actor: Actor, payload: Record<string, unknown>) =>
      app.inject({
        method: 'PATCH',
        url: `/survey-responses/${subject.responseId}/outcome-follow-up/presentation`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${actor.cookie}` },
        payload,
      });
    const historyUrl = `/surveys/${subject.surveyId}/outcome-follow-up/history`;
    expect((await presentation(holder, { action: 'mute', actor_id: other.id })).statusCode).toBe(
      422,
    );
    expect((await presentation(holder, { action: 'mute' })).statusCode).toBe(200);
    const personalList = await get(
      `/surveys/${subject.surveyId}/outcome-follow-up/recovery-items?limit=1`,
      holder,
    );
    expect(personalList.json()).toMatchObject({ total: 1, visible_total: 1, hidden_total: 1 });
    expect(personalList.json().items[0].response_id).toBe(extra);
    expect(
      (
        await get(
          `/surveys/${subject.surveyId}/outcome-follow-up/recovery-items?presentation=hidden`,
          holder,
        )
      ).json().items[0].response_id,
    ).toBe(subject.responseId);
    expect(
      (await get(`/surveys/${subject.surveyId}/outcome-follow-up/recovery-items`, admin))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await get(`/survey-responses/${subject.responseId}/outcome-follow-up/presentation`, other)
      ).json().presentation.state,
    ).toBe('visible');
    expect((await get(historyUrl, admin)).statusCode).toBe(404);
    expect((await presentation(admin, { action: 'mute' })).statusCode).toBe(404);
    const privateReason = `private-decision-${randomUUID()}`;
    const key = randomUUID();
    const repaired = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      holder,
      { reason: privateReason },
      key,
    );
    expect(repaired.statusCode).toBe(200);
    expect(
      (
        await post(
          `/survey-responses/${subject.responseId}/mark-no-follow-up`,
          holder,
          { reason: privateReason },
          key,
        )
      ).json(),
    ).toEqual(repaired.json());
    const auditsBeforeHistory = (
      await auditRows(subject.responseId, 'survey_response_personal_read')
    ).length;
    const history = await get(historyUrl, holder);
    expect(history.statusCode).toBe(200);
    expect(history.json().total).toBe(1);
    expect(history.body).not.toContain(privateReason);
    expect(history.json().items[0]).toMatchObject({
      response_id: subject.responseId,
      occurrence: 1,
      outcome: 'resolved',
      evidence: 'command',
    });
    expect(
      (await auditRows(subject.responseId, 'survey_response_personal_read')).length -
        auditsBeforeHistory,
    ).toBe(1);
    const settings = (
      await migrateDb.pool.query<{ survey_anonymity_threshold: number }>(
        'SELECT survey_anonymity_threshold FROM core.workspace_settings WHERE workspace_id=$1::uuid',
        [WORKSPACE_ID],
      )
    ).rows[0];
    try {
      await migrateDb.pool.query(
        `INSERT INTO core.workspace_settings(workspace_id,survey_anonymity_threshold)
          VALUES ($1::uuid,50) ON CONFLICT (workspace_id) DO UPDATE SET survey_anonymity_threshold=50`,
        [WORKSPACE_ID],
      );
      const beforeWithdrawnHistory = (
        await auditRows(subject.responseId, 'survey_response_personal_read')
      ).length;
      const withdrawnHistory = await get(historyUrl, holder);
      expect(withdrawnHistory.statusCode).toBe(200);
      expect(withdrawnHistory.json()).toMatchObject({ total: 0, items: [] });
      expect(withdrawnHistory.body).not.toContain(subject.responseId);
      expect(
        (await auditRows(subject.responseId, 'survey_response_personal_read')).length -
          beforeWithdrawnHistory,
      ).toBe(0);
      const beforeWithdrawnPoint = (
        await auditRows(subject.responseId, 'survey_response_personal_read')
      ).length;
      const withdrawnPoint = await get(
        `/survey-responses/${subject.responseId}/outcome-follow-up/presentation`,
        holder,
      );
      expect(withdrawnPoint.statusCode).toBe(404);
      expect(withdrawnPoint.body).not.toContain(subject.responseId);
      expect(
        (await auditRows(subject.responseId, 'survey_response_personal_read')).length -
          beforeWithdrawnPoint,
      ).toBe(0);
    } finally {
      if (settings)
        await migrateDb.pool.query(
          'UPDATE core.workspace_settings SET survey_anonymity_threshold=$2 WHERE workspace_id=$1::uuid',
          [WORKSPACE_ID, settings.survey_anonymity_threshold],
        );
      else
        await migrateDb.pool.query(
          'DELETE FROM core.workspace_settings WHERE workspace_id=$1::uuid',
          [WORKSPACE_ID],
        );
    }
    expect(
      (
        await post(`/survey-responses/${subject.responseId}/reopen-follow-up`, holder, {
          reason: 'Reopened',
        })
      ).statusCode,
    ).toBe(200);
    const reopened = await get(
      `/survey-responses/${subject.responseId}/outcome-follow-up/presentation`,
      holder,
    );
    expect(reopened.json()).toMatchObject({
      state: 'active',
      occurrence: 2,
      presentation: { state: 'visible', snoozed_until: null },
    });
    const safe = await get(
      `/dashboard/recovery-items?category=bad-outcome-no-followup&managed_system_id=${subject.msId}`,
      holder,
    );
    expect(safe.statusCode).toBe(200);
    expect(safe.json().items).toHaveLength(1);
    for (const forbidden of [subject.responseId, extra, privateReason, holder.id])
      expect(safe.body).not.toContain(forbidden);
    await migrateDb.pool.query(
      `INSERT INTO permission.permission_denies(workspace_id,actor_id,capability,managed_system_id,created_by_actor_id,reason)
        VALUES ($1::uuid,$2::uuid,'survey.read_personal_responses',$3::uuid,$4::uuid,'revoked personal history')`,
      [WORKSPACE_ID, holder.id, subject.msId, grantorActorId],
    );
    const denied = await get(historyUrl, holder);
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain(subject.responseId);
    expect(denied.body).not.toContain(privateReason);
    await migrateDb.pool.query('DELETE FROM permission.permission_denies WHERE actor_id=$1::uuid', [
      holder.id,
    ]);
  });

  it('records response-derived Finding repair and resets its hiding when the Finding becomes not actionable', async () => {
    const subject = await seedSubject();
    const actor = await createActor('admin', ['survey.read_personal_responses'], subject.msId);
    const hdr = { cookie: `${SESSION_COOKIE_NAME}=${actor.cookie}` };
    const presentationUrl = `/survey-responses/${subject.responseId}/outcome-follow-up/presentation`;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: presentationUrl,
          headers: hdr,
          payload: { action: 'mute' },
        })
      ).statusCode,
    ).toBe(200);
    const key = randomUUID();
    const input = { severity: 'high', approved_excerpt_ids: [] };
    const created = await post(
      `/survey-responses/${subject.responseId}/create-finding`,
      actor,
      input,
      key,
    );
    expect(created.statusCode).toBe(201);
    const finding = created.json<{ id: string; updated_at: string }>();
    findingIds.push(finding.id);
    expect(
      (
        await post(`/survey-responses/${subject.responseId}/create-finding`, actor, input, key)
      ).json(),
    ).toEqual(created.json());
    const history = await app.inject({
      method: 'GET',
      url: `/surveys/${subject.surveyId}/outcome-follow-up/history`,
      headers: hdr,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().items).toHaveLength(1);
    expect(history.json().items[0]).toMatchObject({
      occurrence: 1,
      outcome: 'resolved',
      action: 'createFindingFromSurveyResponse',
    });
    const generic = await app.inject({
      method: 'GET',
      url: `/dashboard/recovery-history?category=bad-outcome-no-followup&managed_system_id=${subject.msId}`,
      headers: hdr,
    });
    expect(generic.statusCode).toBe(200);
    expect(generic.json().items).toHaveLength(1);
    expect(generic.json().items[0].item.source.id).toBe(subject.surveyId);
    const respondent = (
      await migrateDb.pool.query<{ respondent_actor_id: string }>(
        'SELECT respondent_actor_id FROM survey.survey_responses WHERE id=$1::uuid',
        [subject.responseId],
      )
    ).rows[0]?.respondent_actor_id;
    for (const forbidden of [subject.responseId, respondent])
      expect(generic.body).not.toContain(forbidden);
    expect(generic.body).not.toMatch(/response_id|answer_value|decision_reason|respondent/);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/findings/${finding.id}`,
      headers: { ...hdr, 'idempotency-key': randomUUID(), 'if-match': finding.updated_at },
      payload: { status: 'not_actionable', reason: 'Withdraw generated follow-up' },
    });
    expect(patched.statusCode).toBe(200);
    const reopened = await app.inject({ method: 'GET', url: presentationUrl, headers: hdr });
    expect(reopened.json()).toMatchObject({
      state: 'active',
      occurrence: 2,
      presentation: { state: 'visible', snoozed_until: null },
    });
  });

  it.each([
    { schedule: 'same actor', firstMarks: false, secondMarks: false, sameActor: true, rollback: false },
    { schedule: 'two actors', firstMarks: false, secondMarks: false, sameActor: false, rollback: false },
    { schedule: 'mark first', firstMarks: true, secondMarks: false, sameActor: false, rollback: false },
    { schedule: 'create first', firstMarks: false, secondMarks: true, sameActor: false, rollback: false },
    { schedule: 'first create rolls back', firstMarks: false, secondMarks: false, sameActor: false, rollback: true },
  ])('serializes guarded Finding creation: $schedule', async ({
    firstMarks, secondMarks, sameActor, rollback,
  }) => {
    const subject = await seedSubject();
    const createActorWithAccess = () => createActor('admin', ['survey.read_personal_responses'], subject.msId);
    const firstActor = await createActorWithAccess();
    const secondActor = sameActor ? firstActor : await createActorWithAccess();
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const url = (mark: boolean) =>
      `/survey-responses/${subject.responseId}/${mark ? 'mark-no-follow-up' : 'create-finding'}`;
    const firstBody = firstMarks ? { reason: 'No follow-up required' } : {
      severity: 'low', approved_excerpt_ids: rollback ? [randomUUID()] : [], only_if_open: true,
    };
    const secondBody = secondMarks ? { reason: 'Already addressed' } : {
      severity: 'high', approved_excerpt_ids: [], only_if_open: true,
    };
    const blocker = await db.pool.connect();
    const pending: Promise<Awaited<ReturnType<typeof post>>>[] = [];
    try {
      await blocker.query('begin');
      const held = await blocker.query<{ pid: number }>(
        'select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtextextended($1, 0))',
        [subject.responseId],
      );
      async function waiter(blockingPid: number | undefined) {
        return vi.waitFor(async () => {
          const { rows } = await migrateDb.pool.query<{ pid: number }>(
            'select pid from pg_locks where locktype = $2 and not granted and $1 = any(pg_blocking_pids(pid))',
            [blockingPid, 'advisory'],
          );
          const pid = rows[0]?.pid;
          if (pid === undefined) throw new Error('No lock waiter observed');
          return pid;
        });
      }
      const first = post(url(firstMarks), firstActor, firstBody, firstKey);
      pending.push(first);
      const firstPid = await waiter(held.rows[0]?.pid);
      const second = post(url(secondMarks), secondActor, secondBody, secondKey);
      pending.push(second);
      await waiter(firstPid);
      await blocker.query('commit');
      const [firstResult, secondResult] = await Promise.all([first, second]);
      for (const result of [firstResult, secondResult]) {
        if (result.statusCode === 201) findingIds.push(result.json<{ id: string }>().id);
      }
      expect(firstResult.statusCode).toBe(rollback ? 422 : firstMarks ? 200 : 201);
      expect(secondResult.statusCode).toBe(rollback ? 201 : 409);
      if (!rollback) expect(secondResult.json()).toMatchObject({
        code: 'conflict.stale_write', detail: { failure_code: 'recovery_item_resolved' },
      });
      const winnerKey = rollback ? secondKey : firstKey;
      const winnerActor = rollback ? secondActor : firstActor;
      const { rows: receipts } = await migrateDb.pool.query(
        'select actor_id, key from core.idempotency_keys where key = any($1::uuid[])',
        [[firstKey, secondKey]],
      );
      expect(receipts).toEqual([{ actor_id: winnerActor.id, key: winnerKey }]);
      const winner = rollback ? secondResult : firstResult;
      const replay = await post(
        rollback ? url(secondMarks) : url(firstMarks),
        winnerActor,
        rollback ? secondBody : firstBody,
        winnerKey,
      );
      expect(replay.statusCode).toBe(winner.statusCode);
      expect(replay.json()).toEqual(winner.json());
      const { rows: effects } = await migrateDb.pool.query(
        `select
           (select count(*)::int from survey.finding_response_bindings where response_id=$1) as findings,
           (select count(*)::int from core.entity_links where source_id=$1 and relation_type='generated_finding') as links,
           (select count(*)::int from core.audit_log where event_type='finding_created_from_survey_response'
            and detail->>'source_survey_response_id'=$1::uuid::text) as creation_audits`,
        [subject.responseId],
      );
      const expectedFindings = firstMarks ? 0 : 1;
      expect(effects).toEqual([{ findings: expectedFindings, links: expectedFindings, creation_audits: expectedFindings }]);
      expect(await auditRows(subject.responseId, 'survey_outcome_no_follow_up_marked'))
        .toHaveLength(firstMarks ? 1 : 0);
      if (firstMarks) expect(await decisionRow(subject.responseId)).toMatchObject({ state: 'no_follow_up' });
      else expect(await decisionRow(subject.responseId)).toBeNull();
      expect(await gapCount(subject.msId)).toBe(0);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      const completed = await Promise.allSettled(pending);
      for (const result of completed) {
        if (result.status === 'fulfilled' && result.value.statusCode === 201) {
          const id = result.value.json<{ id: string }>().id;
          if (!findingIds.includes(id)) findingIds.push(id);
        }
      }
    }
  });

  it('refuses guarded creation when an unreadable Finding has resolved the response', async () => {
    const subject = await seedResolvedSubject();
    const actor = await createActor('developer', [
      'survey.read', 'survey.read_personal_responses', 'finding.manage',
    ], subject.msId);
    const followUp = await app.inject({
      method: 'GET',
      url: `/surveys/${subject.surveyId}/outcome-follow-up`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actor.cookie}` },
    });
    expect(followUp.statusCode).toBe(200);
    expect(followUp.json().items).toEqual([
      expect.objectContaining({ response_id: subject.responseId, resolution: 'finding', finding: null }),
    ]);
    const key = randomUUID();
    const result = await post(`/survey-responses/${subject.responseId}/create-finding`, actor, {
      severity: 'medium', approved_excerpt_ids: [], only_if_open: true,
    }, key);
    if (result.statusCode === 201) findingIds.push(result.json<{ id: string }>().id);
    expect(result.statusCode).toBe(409);
    expect(result.json()).toMatchObject({
      code: 'conflict.stale_write', detail: { failure_code: 'recovery_item_resolved' },
    });
    const receipt = await migrateDb.pool.query('select key from core.idempotency_keys where key=$1', [key]);
    expect(receipt.rows).toEqual([]);
  });

  it('marks a poor response, writes the state row and one audit row', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'Handled outside the tool.',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { response_id: string; resolution: string; updated_at: string };
    expect(body).toMatchObject({
      response_id: subject.responseId,
      resolution: 'no_follow_up',
    });
    expect(Date.parse(body.updated_at)).not.toBeNaN();
    expect(await decisionRow(subject.responseId)).toMatchObject({
      state: 'no_follow_up',
      reason: 'Handled outside the tool.',
      managed_system_id: subject.msId,
      decided_by_actor_id: actor.id,
    });
    expect(await gapCount(subject.msId)).toBe(0);
    const audits = await auditRows(subject.responseId, 'survey_outcome_no_follow_up_marked');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actor_id).toBe(actor.id);
    expect(audits[0]?.detail).toEqual({
      survey_id: subject.surveyId,
      managed_system_id: subject.msId,
      reason: 'Handled outside the tool.',
    });
  });

  it('reopens a marked response, audits the superseded reason, and the gap counts again', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const marked = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'First decision.',
    });
    expect(marked.statusCode).toBe(200);
    const res = await post(`/survey-responses/${subject.responseId}/reopen-follow-up`, actor, {
      reason: 'Finding was archived; follow-up needed again.',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ response_id: subject.responseId, resolution: 'open' });
    expect(await decisionRow(subject.responseId)).toMatchObject({ state: 'reopened' });
    expect(await gapCount(subject.msId)).toBe(1);
    const audits = await auditRows(subject.responseId, 'survey_outcome_follow_up_reopened');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.detail).toEqual({
      survey_id: subject.surveyId,
      managed_system_id: subject.msId,
      reason: 'Finding was archived; follow-up needed again.',
      previous_reason: 'First decision.',
    });
  });

  it('rejects a second reopen while the current row is reopened, without another audit row', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const marked = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'First decision.',
    });
    expect(marked.statusCode).toBe(200);
    const reopened = await post(`/survey-responses/${subject.responseId}/reopen-follow-up`, actor, {
      reason: 'Reopen once.',
    });
    expect(reopened.statusCode).toBe(200);
    // A new key makes this a fresh command, not an idempotent replay.
    const secondReopen = await post(
      `/survey-responses/${subject.responseId}/reopen-follow-up`,
      actor,
      { reason: 'Reopen twice.' },
    );
    expect(secondReopen.statusCode).toBe(409);
    const body = secondReopen.json() as {
      code: string;
      detail?: { failure_code?: string };
    };
    expect(body.code).toBe('conflict.stale_write');
    expect(body.detail?.failure_code).toBe('action_no_longer_available');
    expect(await decisionRow(subject.responseId)).toMatchObject({ state: 'reopened' });
    expect(await auditRows(subject.responseId, 'survey_outcome_follow_up_reopened')).toHaveLength(
      1,
    );
  });

  it('re-marks after reopen with a new key, adding a second mark audit row', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    expect(
      (
        await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
          reason: 'One.',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await post(`/survey-responses/${subject.responseId}/reopen-follow-up`, actor, {
          reason: 'Two.',
        })
      ).statusCode,
    ).toBe(200);
    const reMarked = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      actor,
      {
        reason: 'Three.',
      },
    );
    expect(reMarked.statusCode).toBe(200);
    expect(reMarked.json()).toMatchObject({
      response_id: subject.responseId,
      resolution: 'no_follow_up',
    });
    expect(await decisionRow(subject.responseId)).toMatchObject({ state: 'no_follow_up' });
    expect(await auditRows(subject.responseId, 'survey_outcome_no_follow_up_marked')).toHaveLength(
      2,
    );
    expect(await gapCount(subject.msId)).toBe(0);
  });

  it('replays a stored response for the same key with exactly one audit row', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const key = randomUUID();
    const first = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      actor,
      { reason: 'Replay me.' },
      key,
    );
    expect(first.statusCode).toBe(200);
    const replay = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      actor,
      { reason: 'Replay me.' },
      key,
    );
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(await auditRows(subject.responseId, 'survey_outcome_no_follow_up_marked')).toHaveLength(
      1,
    );
  });

  it('returns 404 for an actor without survey.read_personal_responses', async () => {
    const subject = await seedSubject();
    const actor = await createActor('developer', ['survey.read'], subject.msId);
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 404,
      code: 'not_found.record',
    });
  });

  it('returns 404 for an Admin without survey.read_personal_responses (no role bypass)', async () => {
    const subject = await seedSubject();
    const actor = await createActor('admin');
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 404,
      code: 'not_found.record',
    });
  });

  // Gate-order oracle: the personal-response 404 must fire before the
  // classifier's 409, so a non-poor or already-resolved subject still yields
  // the plain 404 with no structured failure code.
  it('returns a plain 404, not a classifier 409, for a non-poor subject without personal read', async () => {
    const subject = await seedSubject({ subjectRating: 3 });
    const actor = await createActor('developer', ['survey.read'], subject.msId);
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { code: string; detail?: { failure_code?: string } };
    expect(body.code).toBe('not_found.record');
    expect(body.detail?.failure_code).toBeUndefined();
    expect(await decisionRow(subject.responseId)).toBeNull();
  });

  it('returns a plain 404, not a classifier 409, for a resolved subject without personal read', async () => {
    const subject = await seedResolvedSubject();
    const actor = await createActor('developer', ['survey.read'], subject.msId);
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { code: string; detail?: { failure_code?: string } };
    expect(body.code).toBe('not_found.record');
    expect(body.detail?.failure_code).toBeUndefined();
    expect(await decisionRow(subject.responseId)).toBeNull();
  });

  it('Admin without personal read gets a plain 404 for a non-poor subject, not a classifier 409', async () => {
    const subject = await seedSubject({ subjectRating: 3 });
    const actor = await createActor('admin');
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { code: string; detail?: { failure_code?: string } };
    expect(body.code).toBe('not_found.record');
    expect(body.detail?.failure_code).toBeUndefined();
    expect(await decisionRow(subject.responseId)).toBeNull();
  });

  it('Admin without personal read gets a plain 404 for a resolved subject, not a classifier 409', async () => {
    const subject = await seedResolvedSubject();
    const actor = await createActor('admin');
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { code: string; detail?: { failure_code?: string } };
    expect(body.code).toBe('not_found.record');
    expect(body.detail?.failure_code).toBeUndefined();
    expect(await decisionRow(subject.responseId)).toBeNull();
  });

  it('returns 403 with personal read but without finding.manage on that Managed System', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 403,
      code: 'permission.denied',
    });
  });

  it('allows an Admin holding survey.read_personal_responses (role bypasses finding.manage)', async () => {
    const subject = await seedSubject();
    const actor = await createActor('admin', ['survey.read_personal_responses'], subject.msId);
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'Admin decision.',
    });
    expect(res.statusCode).toBe(200);
    expect(await decisionRow(subject.responseId)).toMatchObject({ state: 'no_follow_up' });
  });

  it('rejects a non-poor response with action_no_longer_available', async () => {
    const subject = await seedSubject({ subjectRating: 3 });
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 409,
      code: 'conflict.stale_write',
      failureCode: 'action_no_longer_available',
    });
  });

  it('rejects an open survey with action_no_longer_available', async () => {
    const subject = await seedSubject({ status: 'open' });
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 409,
      code: 'conflict.stale_write',
      failureCode: 'action_no_longer_available',
    });
  });

  it('rejects with recovery_item_resolved when a generated_finding link to an active Finding exists', async () => {
    const subject = await seedSubject();
    const finding = await insertSurveyFindingFixture<{ id: string }>(
      migrateDb,
      subject.responseId,
      `insert into finding.findings (
         workspace_id, display_id, primary_managed_system_id, title, summary,
         source_type, source_id, severity, status, created_by
       ) values ($1, core.next_display_id($1::uuid, 'finding'), $2, 'Follow-up finding', 'summary',
         'survey_response', nullif($3::uuid,$3::uuid), 'medium', 'active', $4) returning id`,
      [WORKSPACE_ID, subject.msId, subject.responseId, grantorActorId],
    );
    const findingId = finding.rows[0]?.id;
    if (!findingId) throw new Error('finding seed failed');
    findingIds.push(findingId);
    await migrateDb.pool.query(
      `insert into core.entity_links (
         workspace_id, source_type, source_id, target_type, target_id, relation_type,
         visibility, status, managed_system_id, created_by
       ) values ($1, 'survey_response', $2, 'finding', $3, 'generated_finding', 'internal_only', 'active', $4, $5)`,
      [WORKSPACE_ID, subject.responseId, findingId, subject.msId, grantorActorId],
    );
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 409,
      code: 'conflict.stale_write',
      failureCode: 'recovery_item_resolved',
    });
  });

  it('rejects reopen when no current no-follow-up decision exists', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/reopen-follow-up`, actor, {
      reason: 'x',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 409,
      code: 'conflict.stale_write',
      failureCode: 'action_no_longer_available',
    });
  });

  it('rejects a blank reason with validation.failed', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(`/survey-responses/${subject.responseId}/mark-no-follow-up`, actor, {
      reason: '   ',
    });
    await assertRejectedCleanly(subject.responseId, res, {
      statusCode: 422,
      code: 'validation.failed',
    });
  });

  it('returns 404 for a response in another workspace', async () => {
    const foreign = await seedForeignSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      foreign.msId,
    );
    const res = await post(`/survey-responses/${foreign.responseId}/mark-no-follow-up`, actor, {
      reason: 'x',
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { code: string }).code).toBe('not_found.record');
    const foreignRow = await migrateDb.pool.query(
      'select state from survey.outcome_follow_up_decisions where response_id = $1',
      [foreign.responseId],
    );
    expect(foreignRow.rows).toEqual([]);
  });

  it('requires an Idempotency-Key header', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      actor,
      { reason: 'x' },
      null,
    );
    expect(res.statusCode).toBe(422);
    const body = res.json() as {
      code: string;
      detail?: { fields?: Array<{ path: string[] }> };
    };
    expect(body.code).toBe('validation.failed');
    expect(body.detail?.fields?.[0]?.path).toEqual(['headers', 'idempotency-key']);
  });

  it('rejects a malformed Idempotency-Key with validation.malformed_idempotency_key', async () => {
    const subject = await seedSubject();
    const actor = await createActor(
      'developer',
      ['survey.read', 'survey.read_personal_responses', 'finding.manage'],
      subject.msId,
    );
    const res = await post(
      `/survey-responses/${subject.responseId}/mark-no-follow-up`,
      actor,
      { reason: 'x' },
      'not-a-uuid',
    );
    expect(res.statusCode).toBe(422);
    expect((res.json() as { code: string }).code).toBe('validation.malformed_idempotency_key');
  });

  async function seedForeignSubject(): Promise<Subject> {
    const workspace = await migrateDb.pool.query<{ id: string }>(
      'insert into core.workspaces (name) values ($1) returning id',
      [`${TEST_PREFIX}-foreign`],
    );
    const workspaceId = workspace.rows[0]?.id;
    if (!workspaceId) throw new Error('foreign workspace seed failed');
    secondaryWorkspaceIds.push(workspaceId);
    const ms = await migrateDb.pool.query<{ id: string }>(
      'insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, $3) returning id',
      [workspaceId, `${TEST_PREFIX}-foreign-ms`, 'Foreign MS'],
    );
    const msId = ms.rows[0]?.id;
    if (!msId) throw new Error('foreign managed system seed failed');
    managedSystemIds.push(msId);
    const respondents: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const actor = await migrateDb.pool.query<{ id: string }>(
        `insert into core.actors (workspace_id, external_id, email, display_name, role_level)
         values ($1, $2, $3, $2, 'user') returning id`,
        [
          workspaceId,
          `${TEST_PREFIX}-foreign-${randomUUID()}`,
          `${TEST_PREFIX}-f-${randomUUID()}@example.test`,
        ],
      );
      const id = actor.rows[0]?.id;
      if (!id) throw new Error('foreign respondent seed failed');
      secondaryActorIds.push(id);
      respondents.push(id);
    }
    const operator = await migrateDb.pool.query<{ id: string }>(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level)
       values ($1, $2, $3, $2, 'admin') returning id`,
      [workspaceId, `${TEST_PREFIX}-foreign-operator`, `${TEST_PREFIX}-op@example.test`],
    );
    const operatorId = operator.rows[0]?.id;
    if (!operatorId) throw new Error('foreign operator seed failed');
    secondaryActorIds.push(operatorId);
    const survey = await migrateDb.pool.query<{ id: string }>(
      `insert into survey.surveys (
         workspace_id, display_id, type, status, title, primary_managed_system_id,
         operator_actor_id, created_by, opened_at, closed_at
       ) values ($1, $2, 'outcome', 'closed', 'Foreign survey', $3, $4, $4, now(), now()) returning id`,
      [workspaceId, `SRV-foreign-${randomUUID()}`, msId, operatorId],
    );
    const surveyId = survey.rows[0]?.id;
    if (!surveyId) throw new Error('foreign survey seed failed');
    secondarySurveyIds.push(surveyId);
    const question = await migrateDb.pool.query<{ id: string }>(
      `insert into survey.survey_questions (workspace_id, survey_id, kind, prompt, rating_min, rating_max, sort_order, branch_depth)
       values ($1, $2, 'rating', 'Outcome', 1, 5, 0, 0) returning id`,
      [workspaceId, surveyId],
    );
    const questionId = question.rows[0]?.id;
    if (!questionId) throw new Error('foreign question seed failed');
    let responseId = '';
    for (const [index, respondentId] of respondents.entries()) {
      const response = await migrateDb.pool.query<{ id: string }>(
        `insert into survey.survey_responses (workspace_id, survey_id, respondent_actor_id, identity_protected, submitted_at)
         values ($1, $2, $3, true, now()) returning id`,
        [workspaceId, surveyId, respondentId],
      );
      const id = response.rows[0]?.id;
      if (!id) throw new Error('foreign response seed failed');
      if (index === 0) responseId = id;
      await migrateDb.pool.query(
        `insert into survey.survey_response_answers (workspace_id, survey_id, response_id, question_id, answer_kind, answer_value)
         values ($1, $2, $3, $4, 'rating', $5::jsonb)`,
        [workspaceId, surveyId, id, questionId, JSON.stringify(index === 0 ? 2 : 5)],
      );
    }
    secondaryResponseIds.push(responseId);
    return { msId, surveyId, responseId };
  }
});
