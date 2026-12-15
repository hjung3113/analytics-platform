import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';
// GET /vocs integration tests — Slice 3 #15 C4 acceptance coverage.
//
// Every AC bullet from issue #15 §list-vocs maps to at least one test here.
// Uses live Postgres via buildServer + app.inject; no DB mocks.
//
// Gate: DATABASE_URL + WORKSPACE_ID. Without these the suite is skipped
// with an informative message.
//
// NOTE: VOC / MS creation uses direct SQL helpers to avoid hitting the
// mutation rate limit when many tests create rows in sequence.

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertDevActor } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { createAa, insertMsDirectly, insertTeamDirectly } from '../../../test-support/core-fixtures.js';
import { randomUUID, uid } from '../../../test-support/ids.js';
import { denyCapability, grantCapability } from '../../../test-support/permissions-fixtures.js';
import { paragraphDoc } from '../../../test-support/rich-content-fixtures.js';
import { cleanupReadTestTables, insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import type { CountVocsQuery } from '../index.js';
import { createVocReadService } from '../read-service.js';
import { defined } from '../../../test-support/defined.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const SLUG_PREFIX = 'it-list';

describe.skipIf(!runIntegration)('GET /vocs (#15 C4 — list)', () => {
  let dbHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let adminActorId: string;
  let reporterId: string;
  let reporterCookie: string;

  async function cleanupFixtures() {
    await migrateHandle.pool.query(
      `delete from core.entity_links
       where workspace_id = $1 and managed_system_id in (
         select id from core.managed_systems where workspace_id = $1 and slug like $2
       )`,
      [WORKSPACE_ID, `${SLUG_PREFIX}%`],
    );
    await cleanupReadTestTables(dbHandle, WORKSPACE_ID, SLUG_PREFIX);
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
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

  beforeEach(cleanupFixtures);

  afterAll(async () => {
    await cleanupFixtures();
    await app?.close();
    await dbHandle?.close();
    await migrateHandle?.close();
  });

  it('4037: selects direct assignments in the authenticated read scope before paging', async ({ onTestFinished }) => {
    const allowed = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Mine allowed');
    const restricted = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Mine restricted');
    const actor = await insertDevActor(dbHandle, WORKSPACE_ID, uid('mine-developer'));
    const cookie = await loginAs(app, actor.externalId);
    const read = (search: string) => app.inject({
      url: `/vocs?view=inbox&${search}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    const make = (ms: string, title: string, ownerUserId?: string) =>
      insertVocDirectly(dbHandle, WORKSPACE_ID, ms, reporterId, title, {
        severity: 'high',
        ...(ownerUserId !== undefined ? { ownerUserId } : {}),
      });

    const first = await make(allowed, 'Mine match', actor.id);
    const second = await make(allowed, 'Mine match', actor.id);
    const third = await make(allowed, 'Mine match', actor.id);
    const areaMismatch = await make(allowed, 'Mine match', actor.id);
    const archived = await make(allowed, 'Mine match', actor.id);
    const inaccessible = await make(restricted, 'Mine match', actor.id);
    const other = await make(allowed, 'Mine match', reporterId);
    const teamOnly = await make(allowed, 'Mine match');
    const team = await insertTeamDirectly(migrateHandle, WORKSPACE_ID, uid('mine-team'));
    onTestFinished(async () => {
      await dbHandle.pool.query(
        'update voc.vocs set owner_team_id=null where workspace_id=$1 and id=$2 and owner_team_id=$3',
        [WORKSPACE_ID, teamOnly.id, team],
      );
      await migrateHandle.pool.query('delete from core.teams where workspace_id=$1 and id=$2', [
        WORKSPACE_ID,
        team,
      ]);
    });
    await dbHandle.pool.query('update voc.vocs set owner_team_id=$1 where id=$2', [team, teamOnly.id]);
    const areaSlug = uid(SLUG_PREFIX);
    onTestFinished(async () => {
      await migrateHandle.pool.query(
        `delete from core.audit_log
         where workspace_id=$1 and actor_id=$2 and event_type='analytics_area_registered'
           and subject_id in (
             select id from core.analytics_areas
             where workspace_id=$1 and managed_system_id=$3 and slug=$4
           )`,
        [WORKSPACE_ID, adminActorId, allowed, areaSlug],
      );
    });
    const area = await createAa(app, adminCookie, { managed_system_id: allowed, slug: areaSlug, name: 'Mine Area' });
    const sameTime = [first.id, second.id, third.id];
    await dbHandle.pool.query(
      "update voc.vocs set analytics_area_id=$1, created_at='2020-01-01' where id=any($2::uuid[])",
      [area, [...sameTime, archived.id, other.id, teamOnly.id]],
    );
    await dbHandle.pool.query("update voc.vocs set created_at='2020-01-02' where id=any($1::uuid[])", [[other.id, teamOnly.id]]);
    await dbHandle.pool.query("update voc.vocs set created_at='2019-12-31' where id=$1", [areaMismatch.id]);
    await dbHandle.pool.query("update voc.vocs set archived_at=now() where id=$1", [archived.id]);
    await dbHandle.pool.query("update voc.vocs set reporter_facing_status='closed' where id=$1", [second.id]);
    await dbHandle.pool.query("update voc.vocs set reporter_facing_status='resolved' where id=$1", [third.id]);

    const denied = await read('tab=mine');
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).not.toHaveProperty('out_of_scope_summary');
    await grantCapability(dbHandle, WORKSPACE_ID, actor.id, 'voc.read', allowed, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, actor.id, 'voc.triage', restricted, adminActorId);

    const filters = `filter.analytics_area=${area}&filter.severity=high&q=Mine%20match&limit=2`;
    const unfiltered = await read('limit=2');
    expect(unfiltered.statusCode).toBe(200);
    expect(unfiltered.json().out_of_scope_summary.count).toBe(1);
    expect(unfiltered.json().items.map((item: { id: string }) => item.id).sort()).toEqual([other.id, teamOnly.id].sort());

    const mine = `tab=mine&${filters}&actor_id=${reporterId}&owner_user_id=${reporterId}`;
    const mineFirst = await read(mine);
    expect(mineFirst.statusCode).toBe(200);
    const pageOne = mineFirst.json();
    expect(pageOne.page.has_more).toBe(true);
    expect(pageOne.page.cursor).toEqual(expect.any(String));
    expect(pageOne).not.toHaveProperty('out_of_scope_summary');

    const mineNext = await read(`${mine}&cursor=${encodeURIComponent(pageOne.page.cursor)}`);
    expect(mineNext.statusCode).toBe(200);
    const pageTwo = mineNext.json();
    expect(pageTwo.page).toEqual({ has_more: false });
    expect(pageTwo).not.toHaveProperty('out_of_scope_summary');
    const items = [...pageOne.items, ...pageTwo.items];
    expect(items.map((item) => item.id)).toEqual(sameTime.toSorted().reverse());
    expect(items.map((item) => item.reporter_facing_status).sort()).toEqual(['closed', 'received', 'resolved']);
    expect(items.every((item) => item.owner_user_id === actor.id)).toBe(true);

    const allMine = await read('tab=mine');
    expect(allMine.statusCode).toBe(200);
    expect(allMine.json().items.map((item: { id: string }) => item.id).sort()).toEqual([...sameTime, areaMismatch.id].sort());
    expect(allMine.json()).not.toHaveProperty('out_of_scope_summary');
    expect(allMine.body).not.toContain(inaccessible.id);
    expect((await read(`tab=mine&managed_system_id=${restricted}`)).statusCode).toBe(403);
    const service = createVocReadService({
      db: dbHandle.db,
      checkService: undefined as never,
      entityLinksService: undefined as never,
    });
    expect(await service.countVocs({
      actor: { actor_id: actor.id, workspace_id: WORKSPACE_ID, role_level: 'developer' },
      query: { view: 'inbox', tab: 'mine', 'filter.analytics_area': area, 'filter.severity': ['high'] },
    })).toBe(items.length);
    const resolved = await read('tab=mine&filter.reporter_facing_status=resolved');
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().items.map((item: { id: string }) => item.id)).toEqual([third.id]);
  });

  it('4037: keeps a VOC in Mine after the operator resolves and closes it', async ({ onTestFinished }) => {
    const ms = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Complete Mine');
    const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, ms, reporterId, 'Worked VOC', {
      triageState: 'triaged',
      ownerUserId: adminActorId,
    });
    const idempotencyKeys: string[] = [];
    onTestFinished(async () => {
      // Shared read teardown scopes audit rows and receipts to synthetic actors.
      await migrateHandle.pool.query(
        `delete from core.audit_log
         where workspace_id=$1 and actor_id=$2 and subject_type='voc' and subject_id=$3
           and event_type in ('public_update_created', 'reporter_facing_status_changed')`,
        [WORKSPACE_ID, adminActorId, voc.id],
      );
      await dbHandle.pool.query(
        'delete from core.idempotency_keys where actor_id=$1 and key=any($2::uuid[])',
        [adminActorId, idempotencyKeys],
      );
    });
    await dbHandle.pool.query("update voc.vocs set reporter_facing_status='progress' where id=$1", [voc.id]);
    const cookie = `${SESSION_COOKIE_NAME}=${adminCookie}`;
    for (const status of ['resolved', 'closed']) {
      const idempotencyKey = randomUUID();
      idempotencyKeys.push(idempotencyKey);
      const command = await app.inject({
        method: 'POST',
        url: `/vocs/${voc.id}/public-updates`,
        headers: { cookie, 'idempotency-key': idempotencyKey },
        payload: {
          skip_public_update: false,
          body_rich_content: paragraphDoc('Work complete'),
          next_reporter_facing_status: status,
        },
      });
      expect(command.statusCode, command.body).toBe(201);
      const transition = await migrateHandle.pool.query<{ to_status: string }>(
        `select detail->>'to' as to_status from core.audit_log
         where subject_id=$1 and event_type='reporter_facing_status_changed' and detail->>'to'=$2`,
        [voc.id, status],
      );
      expect(transition.rows).toEqual([{ to_status: status }]);
      const reopenedQueue = await app.inject({
        url: `/vocs?view=inbox&tab=mine&managed_system_id=${ms}`,
        headers: { cookie },
      });
      expect(reopenedQueue.statusCode).toBe(200);
      expect(reopenedQueue.json().items).toMatchObject([
        { id: voc.id, reporter_facing_status: status, owner_user_id: adminActorId },
      ]);
    }
  });

  it.each([
    ['my', 'mine'], ['my', 'all'], ['triage', 'mine'], ['triage', 'all'],
  ])('4037: rejects Inbox-only tab %s/%s', async (view, tab) => {
    const response = await app.inject({
      url: `/vocs?view=${view}&tab=${tab}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['tab'], code: 'invalid_for_view' }] },
    });
  });

  it('4037: explicit Inbox All has the same result as the tabless API', async () => {
    const url = '/vocs?view=inbox&limit=2';
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` };
    const implicit = await app.inject({ url, headers });
    const explicit = await app.inject({ url: `${url}&tab=all`, headers });
    expect(implicit.statusCode).toBe(200);
    expect(explicit.statusCode).toBe(200);
    expect(explicit.json()).toEqual(implicit.json());
  });

  it('1077: exact Area intersects scope and recovery tabs, agrees with counts, and writes nothing', async () => {
    const msA = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Area A');
    const msB = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Area B');
    const areaA = await createAa(app, adminCookie, {
      managed_system_id: msA,
      slug: uid(SLUG_PREFIX),
      name: 'Same name',
    });
    const areaB = await createAa(app, adminCookie, {
      managed_system_id: msB,
      slug: uid(SLUG_PREFIX),
      name: 'Same name',
    });
    const selected = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Selected Area',
      { severity: 'high', triageState: 'triaged' },
    );
    const resolved = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Resolved Area',
      { severity: 'high', triageState: 'triaged' },
    );
    const assigned = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Assigned owner in Area',
      { severity: 'high', ownerUserId: adminActorId },
    );
    const linked = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Task linked in Area',
      { severity: 'high' },
    );
    const low = await insertVocDirectly(dbHandle, WORKSPACE_ID, msA, reporterId, 'Low in Area', {
      severity: 'low',
    });
    const archived = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msA,
      reporterId,
      'Archived in Area',
      { severity: 'high' },
    );
    await dbHandle.pool.query('update voc.vocs set archived_at=now() where id=$1', [archived.id]);
    await migrateHandle.pool.query(
      `insert into core.entity_links (workspace_id,source_type,source_id,target_type,target_id,relation_type,managed_system_id,created_by)
       values ($1,'voc',$2,'task',$3,'evidence_of',$4,$5)`,
      [WORKSPACE_ID, linked.id, randomUUID(), msA, adminActorId],
    );
    const areaIds = [selected.id, resolved.id, assigned.id, linked.id, low.id].sort();
    const other = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msB,
      reporterId,
      'Same name other Area',
      { severity: 'high' },
    );
    const unset = await insertVocDirectly(dbHandle, WORKSPACE_ID, msA, reporterId, 'Unset Area');
    await dbHandle.pool.query('update voc.vocs set analytics_area_id=$1 where id=any($2::uuid[])', [
      areaA,
      [...areaIds, archived.id],
    ]);
    await dbHandle.pool.query("update voc.vocs set reporter_facing_status='resolved' where id=$1", [
      resolved.id,
    ]);
    await dbHandle.pool.query('update voc.vocs set analytics_area_id=$1 where id=$2', [
      areaB,
      other.id,
    ]);
    await migrateHandle.pool.query(
      'update core.analytics_areas set archived_at=now(), archived_by_actor_id=$1 where id=$2',
      [adminActorId, areaA],
    );
    const devA = await insertDevActor(dbHandle, WORKSPACE_ID, uid('area-dev-a'));
    const devB = await insertDevActor(dbHandle, WORKSPACE_ID, uid('area-dev-b'));
    await grantCapability(dbHandle, WORKSPACE_ID, devA.id, 'voc.read', msA, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, devB.id, 'voc.read', msB, adminActorId);
    const cookieA = await loginAs(app, devA.externalId);
    const cookieB = await loginAs(app, devB.externalId);
    const read = async (cookie: string, area: string, scope = 'all', tab?: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/vocs?view=inbox&managed_system_id=${scope}&filter.analytics_area=${area}${tab ? `&tab=${tab}` : ''}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(response.statusCode).toBe(200);
      return response
        .json<{ items: { id: string }[] }>()
        .items.map((item) => item.id)
        .sort();
    };
    const snapshot = async () =>
      (
        await migrateHandle.pool.query(
          `select
      (select jsonb_agg(to_jsonb(v) order by id) from voc.vocs v where workspace_id=$1) as vocs,
      (select jsonb_agg(to_jsonb(f) order by id) from finding.findings f where workspace_id=$1) as findings,
      (select jsonb_agg(to_jsonb(e) order by id) from core.entity_links e where workspace_id=$1) as links,
      (select jsonb_agg(to_jsonb(c) order by id) from core.analytics_areas c where workspace_id=$1) as areas,
      (select jsonb_agg(to_jsonb(t) order by id) from task.tasks t where workspace_id=$1) as tasks,
      (select jsonb_agg(to_jsonb(r) order by id) from task_request.task_requests r where workspace_id=$1) as requests,
      (select jsonb_agg(to_jsonb(s) order by id) from survey.surveys s where workspace_id=$1) as surveys,
      (select jsonb_agg(to_jsonb(a) order by id) from core.audit_log a where workspace_id=$1) as audit`,
          [WORKSPACE_ID],
        )
      ).rows;
    const before = await snapshot();
    expect(await read(adminCookie, areaA)).toEqual(areaIds);
    expect(await snapshot()).toEqual(before);
    expect(await read(cookieA, areaA)).toEqual(areaIds);
    expect(await read(cookieB, areaA, msB)).toEqual([]);
    expect(await read(cookieB, areaA)).toEqual([]);
    expect(await read(adminCookie, areaA, msB)).toEqual([]);
    expect(await read(adminCookie, randomUUID())).toEqual([]);
    const mine = await app.inject({
      method: 'GET',
      url: `/vocs?view=my&managed_system_id=${msA}&filter.analytics_area=${areaA}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(
      mine
        .json()
        .items.map((item: { id: string }) => item.id)
        .sort(),
    ).toEqual(areaIds);
    expect(await read(adminCookie, 'unset', msA)).toEqual([unset.id]);
    expect(await read(adminCookie, areaA, msA, 'unassigned')).toEqual(
      areaIds.filter((id) => id !== assigned.id),
    );
    expect(await read(adminCookie, areaA, msA, 'no-task')).toEqual(
      areaIds.filter((id) => id !== linked.id),
    );
    expect(await read(adminCookie, areaA, msA, 'high-no-link')).toEqual(
      areaIds.filter((id) => id !== linked.id && id !== low.id),
    );
    const pagedIds: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await app.inject({
        method: 'GET',
        url: `/vocs?view=inbox&managed_system_id=${msA}&filter.analytics_area=${areaA}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(response.statusCode).toBe(200);
      const page = response.json<{
        items: { id: string }[];
        page: { has_more: boolean; cursor?: string };
      }>();
      pagedIds.push(...page.items.map((item) => item.id));
      cursor = page.page.has_more ? page.page.cursor : undefined;
    } while (cursor);
    expect(pagedIds.sort()).toEqual(areaIds);
    const service = createVocReadService({
      db: dbHandle.db,
      checkService: undefined as never,
      entityLinksService: undefined as never,
    });
    expect(
      await service.countVocs({
        actor: { actor_id: adminActorId, workspace_id: WORKSPACE_ID, role_level: 'admin' },
        query: { view: 'inbox', managed_system_id: msA, 'filter.analytics_area': areaA },
      }),
    ).toBe(pagedIds.length);
    const forbidden = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msA}&filter.analytics_area=${areaA}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieB}` },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('permission.scope_required');
  });

  it('1077: foreign-workspace Area UUID yields an empty authorized list', async () => {
    const ws = randomUUID();
    await migrateHandle.pool.query('insert into core.workspaces (id,name) values ($1,$2)', [
      ws,
      uid('Area foreign workspace'),
    ]);
    const ms = await insertMsDirectly(migrateHandle, ws, uid('area-foreign'), 'Foreign');
    const area = randomUUID();
    try {
      await migrateHandle.pool.query(
        'insert into core.analytics_areas (id,workspace_id,managed_system_id,slug,name) values ($1,$2,$3,$4,$5)',
        [area, ws, ms, uid('foreign-area'), 'Same name'],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/vocs?view=inbox&managed_system_id=all&filter.analytics_area=${area}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().items).toEqual([]);
    } finally {
      await migrateHandle.pool.query('delete from core.analytics_areas where id=$1', [area]);
      await deleteRecoveryFixtureParents(
        migrateHandle,
        'delete from core.managed_systems where id=$1',
        [ms],
      );
      await deleteRecoveryFixtureParents(migrateHandle, 'delete from core.workspaces where id=$1', [
        ws,
      ]);
    }
  });

  it('940: unassigned list exposes postponed timestamps and null for active review', async () => {
    const msId = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Postponed MS');
    const postponed = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Postponed',
    );
    const active = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Active');
    await dbHandle.pool.query(
      'update voc.vocs set triage_state_review_postponed_at = $2 where id = $1',
      [postponed.id, '2026-10-09T00:00:00.000Z'],
    );
    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=triage&tab=unassigned&managed_system_id=${msId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const { items } = res.json<{ items: { id: string; review_postponed_at: string | null }[] }>();
    expect(items.find((item) => item.id === postponed.id)?.review_postponed_at).toBe(
      '2026-10-09T00:00:00.000Z',
    );
    expect(items.find((item) => item.id === active.id)?.review_postponed_at).toBeNull();
  });

  it.each(['my', 'inbox', 'triage'] as const)(
    '940: postponed timestamp is redacted outside triage (%s)',
    async (view) => {
      const msId = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Redaction MS');
      const postponed = await insertVocDirectly(
        dbHandle,
        WORKSPACE_ID,
        msId,
        reporterId,
        'Postponed',
      );
      await dbHandle.pool.query(
        'update voc.vocs set triage_state_review_postponed_at = $2 where id = $1',
        [postponed.id, '2026-10-09T00:00:00.000Z'],
      );
      let cookie = reporterCookie;
      if (view !== 'my') {
        const { id, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('redaction'));
        await grantCapability(dbHandle, WORKSPACE_ID, id, 'voc.read', msId, adminActorId);
        if (view === 'triage') {
          await grantCapability(dbHandle, WORKSPACE_ID, id, 'voc.triage', msId, adminActorId);
        }
        cookie = await loginAs(app, externalId);
      }
      const res = await app.inject({
        method: 'GET',
        url: `/vocs?view=${view}&tab=unassigned&managed_system_id=${msId}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      });
      expect(res.statusCode).toBe(200);
      const { items } = res.json<{ items: { id: string; review_postponed_at: string | null }[] }>();
      expect(items.find((item) => item.id === postponed.id)?.review_postponed_at).toBe(
        view === 'triage' ? '2026-10-09T00:00:00.000Z' : null,
      );
    },
  );

  // ── AC1: view=inbox scope union ───────────────────────────────────────────

  it('AC1a: admin view=inbox sees all VOCs across MSs', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-a`,
      'Inbox MS-A',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b`,
      'Inbox MS-B',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, 'VOC-A');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'VOC-B');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { primary_managed_system_id: string }[] }>();
    const msIds = body.items.map((i) => i.primary_managed_system_id);
    expect(msIds).toContain(msAId);
    expect(msIds).toContain(msBId);
  });

  it('AC1b: developer with voc.read on MS-A only sees only MS-A VOCs in view=inbox', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-a`,
      'Dev MS-A',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b`,
      'Dev MS-B',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac1b'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msAId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, 'VOC-A');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'VOC-B');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { primary_managed_system_id: string }[] }>();
    const msIds = body.items.map((i) => i.primary_managed_system_id);
    expect(msIds).toContain(msAId);
    expect(msIds).not.toContain(msBId);
  });

  it('countVocs forwards filter.severity to the shared read predicate', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-count-severity`,
      'Count Severity MS',
    );
    // countVocs only resolves scope and calls the repo predicate, so its other
    // service dependencies are intentionally not reached by this direct test.
    const vocReadService = createVocReadService({
      db: dbHandle.db,
      checkService: undefined as never,
      entityLinksService: undefined as never,
    });
    const actor = {
      actor_id: adminActorId,
      workspace_id: WORKSPACE_ID,
      role_level: 'admin' as const,
    };
    const query: CountVocsQuery = { view: 'inbox', 'filter.severity': ['high'] };
    const before = await vocReadService.countVocs({ actor, query });

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Count high one', {
      severity: 'high',
    });
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Count high two', {
      severity: 'high',
    });
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Count low', {
      severity: 'low',
    });

    await expect(vocReadService.countVocs({ actor, query })).resolves.toBe(before + 2);
  });

  // ── AC3: view=my filters by reporter_id ───────────────────────────────────

  it("AC3: view=my returns only the acting actor's VOCs; admin does not see other reporter's VOC", async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-my`,
      'My View MS',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Reporter VOC');

    // Admin should NOT see the reporter's VOC in view=my
    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=my',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { title: string }[] }>();
    expect(body.items.map((i) => i.title)).not.toContain('Reporter VOC');

    // Reporter should see their own
    const res2 = await app.inject({
      method: 'GET',
      url: '/vocs?view=my',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json<{ items: { title: string }[] }>();
    expect(body2.items.map((i) => i.title)).toContain('Reporter VOC');
  });

  // ── AC4: view=my + managed_system_id=all → 422 ───────────────────────────

  it('AC4: view=my + managed_system_id=all → 422 validation.failed', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=my&managed_system_id=all',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string }>().code).toBe('validation.failed');
  });

  // ── AC5: view=my + managed_system_id=<uuid> → 200 (narrowing allowed) ────

  it('AC5: view=my + managed_system_id=<uuid> → 200', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-my-uuid`,
      'My UUID MS',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'My VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=my&managed_system_id=${msId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { title: string }[] }>();
    expect(body.items.map((i) => i.title)).toContain('My VOC');
  });

  // ── AC6: view=triage rejects sort param → 422 ────────────────────────────

  it('AC6: view=triage + sort param → 422 validation.failed', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage&sort=created_at:desc',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string }>().code).toBe('validation.failed');
  });

  // ── AC7: view=triage default order ───────────────────────────────────────

  it('AC7: view=triage default order: unassigned_first → severity desc → created_at asc', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-tri-ord`,
      'Triage Order MS',
    );

    const voc1 = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Assigned Critical',
      {
        severity: 'critical',
        ownerUserId: adminActorId,
      },
    );
    const voc2 = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Unassigned High',
      {
        severity: 'high',
      },
    );
    const voc3 = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Unassigned Low',
      {
        severity: 'low',
      },
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Unassigned Null');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      items: { id: string; owner_user_id: string | null; severity: string | null }[];
    }>();

    // All unassigned appear before assigned.
    const unassigned = body.items.filter((i) => i.owner_user_id === null);
    const assigned = body.items.filter((i) => i.owner_user_id !== null);

    if (unassigned.length > 0 && assigned.length > 0) {
      const lastUnassignedIdx = body.items.findLastIndex((i) => i.owner_user_id === null);
      const firstAssignedIdx = body.items.findIndex((i) => i.owner_user_id !== null);
      expect(lastUnassignedIdx).toBeLessThan(firstAssignedIdx);
    }

    // Among unassigned, high before low
    const highIdx = body.items.findIndex((i) => i.id === voc2.id);
    const lowIdx = body.items.findIndex((i) => i.id === voc3.id);
    if (highIdx !== -1 && lowIdx !== -1) {
      expect(highIdx).toBeLessThan(lowIdx);
    }
    // voc1 (assigned) comes after all unassigned
    const voc1Idx = body.items.findIndex((i) => i.id === voc1.id);
    if (voc1Idx !== -1 && unassigned.length > 0) {
      const lastUnassignedIdx = body.items.findLastIndex((i) => i.owner_user_id === null);
      expect(voc1Idx).toBeGreaterThan(lastUnassignedIdx);
    }
  });

  it('#1888: filter.owner=assigned,unassigned returns both (no owner filter); a single value still narrows', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-owner-pair`,
      'Owner Pair MS',
    );
    const assigned = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Owner A', {
      severity: 'high',
      ownerUserId: adminActorId,
    });
    const unassigned = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Owner U', {
      severity: 'high',
    });
    const ids = async (owner: string): Promise<string[]> => {
      const res = await app.inject({
        method: 'GET',
        url: `/vocs?view=inbox&managed_system_id=${msId}&filter.owner=${owner}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(res.statusCode).toBe(200);
      return res.json<{ items: { id: string }[] }>().items.map((i) => i.id);
    };
    const both = await ids('assigned,unassigned');
    expect(both).toEqual(expect.arrayContaining([assigned.id, unassigned.id]));
    const only = await ids('assigned');
    expect(only).toContain(assigned.id);
    expect(only).not.toContain(unassigned.id);
  });

  // ── AC8: view=triage requires voc.triage capability ──────────────────────

  it('AC8: developer with voc.read but no voc.triage → 403 on view=triage', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-tri-perm`,
      'Triage Perm MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac8'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ code: string }>().code).toBe('permission.denied');
  });

  // ── AC9: view=triage developer with no scope at all → 403 ───────────────

  it('AC9: developer with no scope → 403 on view=triage', async () => {
    const { externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac9'));
    const devCookie = await loginAs(app, externalId);

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(403);
    const code = res.json<{ code: string }>().code;
    expect(['permission.denied', 'permission.scope_required']).toContain(code);
  });

  // ── AC10: tab=untriaged ───────────────────────────────────────────────────

  it('AC10: tab=untriaged filters to triage_state=untriaged', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-tab-unt`,
      'Tab Untriaged MS',
    );

    const untriVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Untriaged VOC',
    );
    const triVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Triaged VOC',
      {
        triageState: 'triaged',
        severity: 'low',
      },
    );

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=untriaged',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string; triage_state: string }[] }>();
    for (const item of body.items) {
      expect(item.triage_state).toBe('untriaged');
    }
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(untriVoc.id);
    expect(ids).not.toContain(triVoc.id);
  });

  // ── #951: archived primary Managed System is excluded from the triage queue ─

  it.each([
    ['no tab', ''],
    ['tab=unassigned', '&tab=unassigned'],
    ['tab=untriaged', '&tab=untriaged'],
    ['tab=high', '&tab=high'],
    ['tab=waiting', '&tab=waiting'],
  ] as const)('951: %s excludes VOCs of an archived Managed System', async (_label, tabQuery) => {
    const archivedMs = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-archms`,
      'Archived MS',
    );
    const activeMs = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-activems`,
      'Active MS',
    );

    const archivedVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      archivedMs,
      reporterId,
      'Archived MS untriaged',
      { severity: 'high' },
    );
    const archivedPostponed = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      archivedMs,
      reporterId,
      'Archived MS postponed',
      { postponedAt: true },
    );
    const activeVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      activeMs,
      reporterId,
      'Active MS untriaged',
      { severity: 'high' },
    );
    const activePostponed = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      activeMs,
      reporterId,
      'Active MS postponed',
      { postponedAt: true },
    );
    await dbHandle.pool.query('update core.managed_systems set archived_at = now() where id = $1', [
      archivedMs,
    ]);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=triage${tabQuery}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const ids = res.json<{ items: { id: string }[] }>().items.map((item) => item.id);
    expect(ids).not.toContain(archivedVoc.id);
    expect(ids).not.toContain(archivedPostponed.id);
    // Active-MS twins prove the exclusion keys on the archived parent, not the
    // row shape (same triage_state / severity / postponed / owner shape).
    // tab=waiting lists postponed rows only, so the not-postponed twin is absent there.
    if (tabQuery !== '&tab=waiting') expect(ids).toContain(activeVoc.id);
    if (tabQuery === '&tab=untriaged' || tabQuery === '&tab=high') {
      // #920: postponed rows live in waiting only; tab=high needs a severity.
      expect(ids).not.toContain(activePostponed.id);
    } else {
      expect(ids).toContain(activePostponed.id);
    }
  });

  it('951: inbox still returns VOCs of an archived Managed System', async () => {
    const archivedMs = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-archms-inbox`,
      'Archived MS Inbox',
    );
    const voc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      archivedMs,
      reporterId,
      'Archived MS inbox VOC',
    );
    await dbHandle.pool.query('update core.managed_systems set archived_at = now() where id = $1', [
      archivedMs,
    ]);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${archivedMs}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const ids = res.json<{ items: { id: string }[] }>().items.map((item) => item.id);
    expect(ids).toContain(voc.id);
  });

  // ── AC11: tab=high returns severity high and critical ─────────────────────

  it('AC11: tab=high returns severity high and critical (#411, ref #419)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-tab-high`,
      'Tab High MS',
    );

    const highVoc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'High VOC', {
      severity: 'high',
    });
    const criticalVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Critical VOC',
      { severity: 'critical' },
    );
    const lowVoc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Low VOC', {
      severity: 'low',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=high',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string; severity: string }[] }>();
    for (const item of body.items) {
      expect(['high', 'critical']).toContain(item.severity);
    }
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(highVoc.id);
    expect(ids).toContain(criticalVoc.id);
    expect(ids).not.toContain(lowVoc.id);
  });

  // ── AC12: tab=unassigned filters to no owner ─────────────────────────────

  it('AC12: tab=unassigned filters to no owner', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-tab-unass`,
      'Tab Unassigned MS',
    );

    const unassVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Unassigned VOC',
    );
    const assVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Assigned VOC',
      {
        ownerUserId: adminActorId,
      },
    );

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=unassigned',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      items: { id: string; owner_user_id: string | null; owner_team_id: string | null }[];
    }>();
    for (const item of body.items) {
      expect(item.owner_user_id).toBeNull();
      expect(item.owner_team_id).toBeNull();
    }
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(unassVoc.id);
    expect(ids).not.toContain(assVoc.id);
  });

  // ── AC13: tab=similar returns [] in Slice 3 ──────────────────────────────

  it('AC13: tab=similar returns empty items in Slice 3', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-similar`,
      'Similar MS',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Any VOC');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=similar',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: unknown[] }>();
    expect(body.items).toEqual([]);
  });

  // ── AC14: tab=no-link returns full set in Slice 3 ────────────────────────

  it('AC14: tab=no-link returns full set in Slice 3', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-nolink`,
      'No-Link MS',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'NoLink VOC');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=no-link',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { title: string }[] }>();
    expect(body.items.map((i) => i.title)).toContain('NoLink VOC');
  });

  it('N9: tab=no-task excludes active task links but includes finding-only and related_to-only VOCs', async () => {
    const msId = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'No-Task MS');
    const taskLinkedVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'VOC with active task link',
    );
    const findingOnlyVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'VOC with finding only',
    );
    const relatedOnlyVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'VOC with related_to only',
    );

    const link = async (
      sourceId: string,
      targetType: 'task' | 'finding' | 'voc',
      targetId: string,
      relationType: 'evidence_of' | 'created_finding' | 'related_to',
    ) => {
      await migrateHandle.pool.query(
        `insert into core.entity_links (
          workspace_id, source_type, source_id, target_type, target_id,
          relation_type, visibility, status, managed_system_id, created_by
        ) values ($1, 'voc', $2, $3, $4, $5, 'internal_only', 'active', $6, $7)`,
        [WORKSPACE_ID, sourceId, targetType, targetId, relationType, msId, adminActorId],
      );
    };
    await link(taskLinkedVoc.id, 'task', randomUUID(), 'evidence_of');
    await link(findingOnlyVoc.id, 'finding', randomUUID(), 'created_finding');
    await link(relatedOnlyVoc.id, 'voc', taskLinkedVoc.id, 'related_to');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&tab=no-task`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string }[] }>();
    const ids = new Set(body.items.map((item) => item.id));
    expect(ids).toEqual(new Set([findingOnlyVoc.id, relatedOnlyVoc.id]));
    expect(ids).not.toContain(taskLinkedVoc.id);
  });

  // ── AC15: tab=waiting (triage view) ──────────────────────────────────────

  it('AC15: tab=waiting on view=triage returns only postponed untriaged VOCs', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-waiting`,
      'Waiting MS',
    );

    const normalVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Normal Untriaged',
    );
    const postponedVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Postponed VOC',
      {
        postponedAt: true,
      },
    );

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage&tab=waiting',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string }[] }>();
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(postponedVoc.id);
    expect(ids).not.toContain(normalVoc.id);
  });

  // ── AC16: tab=waiting on view=inbox → 422 ────────────────────────────────

  it('AC16: tab=waiting on view=inbox → 422 validation.failed', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox&tab=waiting',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ code: string }>().code).toBe('validation.failed');
  });

  // ── AC17: similar_count is a bulk same-MS peer projection ────────────────

  it('AC17: similar_count excludes self and different-MS rows', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sim-cnt`,
      'SimCnt MS',
    );
    const otherMsId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sim-other`,
      'SimCnt Other MS',
    );
    const source = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'SimCnt source',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'SimCnt peer one');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'SimCnt peer two');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, otherMsId, reporterId, 'SimCnt other MS');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string; similar_count: number }[] }>();
    expect(body.items.find((item) => item.id === source.id)?.similar_count).toBe(2);
  });

  // #696: in the reporter arm the peer-derived count is not on the wire at all (FO ADR-0031: similar is operator-only).
  it('AC17: reporter-arm view=my rows omit similar_count', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sim-my-scope`,
      'Sim My Scope MS',
    );
    const source = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Reporter-owned source',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Reporter-owned peer');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, adminActorId, 'Unauthorized peer');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=my&managed_system_id=${msId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${reporterCookie}` },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json<{ items: { id: string; similar_count?: number }[] }>();
    const row = body.items.find((item) => item.id === source.id);
    expect(row).toBeDefined();
    expect(Object.hasOwn(row as object, 'similar_count')).toBe(false);
  });

  // ── AC18: Cursor pagination 75 VOCs ──────────────────────────────────────

  it('AC18: 75 VOCs, limit=50 → first page 50+has_more+cursor; second page 25+has_more=false', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-paginate`,
      'Paginate MS',
    );

    // Seed 75 VOCs directly in bulk — each needs a unique display_id via function
    for (let i = 0; i < 75; i++) {
      await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, `Paged VOC ${i}`);
    }

    // First page
    const res1 = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&sort=created_at%3Adesc&limit=50`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json<{ items: unknown[]; page: { has_more: boolean; cursor?: string } }>();
    expect(body1.items.length).toBe(50);
    expect(body1.page.has_more).toBe(true);
    expect(body1.page.cursor).toBeDefined();

    // Second page
    const res2 = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&sort=created_at%3Adesc&limit=50&cursor=${encodeURIComponent(defined(body1.page.cursor))}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json<{ items: unknown[]; page: { has_more: boolean } }>();
    expect(body2.items.length).toBe(25);
    expect(body2.page.has_more).toBe(false);
  }, 60_000);

  // ── AC19: Invalid cursor → 422 ────────────────────────────────────────────

  it('AC19: invalid cursor (mismatched sort key) → 422 validation.failed code=invalid_cursor', async () => {
    // Encode a cursor with sort key 'severity:asc' but request sort='created_at:desc'
    const fakeCursor = Buffer.from(
      JSON.stringify({
        s: 'severity:asc',
        d: 'asc',
        sv: 1,
        id: '00000000-0000-0000-0000-000000000001',
      }),
      'utf8',
    ).toString('base64');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&sort=created_at%3Adesc&cursor=${encodeURIComponent(fakeCursor)}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(422);
    const body = res.json<{
      code: string;
      detail?: { fields?: Array<{ path: string[]; code: string }> };
    }>();
    expect(body.code).toBe('validation.failed');
    if (body.detail?.fields) {
      const cursorField = body.detail.fields.find((f) => f.path.includes('cursor'));
      if (cursorField) {
        expect(cursorField.code).toBe('invalid_cursor');
      }
    }
  });

  // ── AC20: out_of_scope_summary integration ────────────────────────────────

  it('AC20: out_of_scope_summary — actor with voc.read on MS-A, voc.triage on MS-B', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-oos-a`,
      'OOS MS-A',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-oos-b`,
      'OOS MS-B',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('ac20'));
    // voc.read on MS-A only (so MS-A is in readScope)
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msAId, adminActorId);
    // voc.triage on MS-B (puts MS-B in effectiveScope but not readScope)
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msBId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    // MS-A: 2 VOCs (1 high, 1 medium)
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, 'MS-A High', {
      severity: 'high',
    });
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, 'MS-A Medium', {
      severity: 'medium',
    });

    // MS-B: 3 VOCs (1 critical, 2 low)
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'MS-B Critical', {
      severity: 'critical',
    });
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'MS-B Low 1', {
      severity: 'low',
    });
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, 'MS-B Low 2', {
      severity: 'low',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      items: { primary_managed_system_id: string }[];
      out_of_scope_summary?: {
        count: number;
        severity_distribution: Record<string, number>;
      };
    }>();

    // Items should only contain MS-A VOCs
    for (const item of body.items) {
      expect(item.primary_managed_system_id).toBe(msAId);
    }

    // out_of_scope_summary should be present for MS-B's 3 VOCs
    expect(body.out_of_scope_summary).toBeDefined();
    expect(defined(body.out_of_scope_summary).count).toBe(3);
    expect(defined(body.out_of_scope_summary).severity_distribution.critical).toBe(1);
    expect(defined(body.out_of_scope_summary).severity_distribution.low).toBe(2);
  });

  // ── AC21: out_of_scope_summary absent for admin ───────────────────────────

  it('AC21: out_of_scope_summary absent when admin (readScope=all)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-admin-oos`,
      'Admin OOS MS',
    );
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Admin OOS VOC');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ out_of_scope_summary?: unknown }>();
    expect(body.out_of_scope_summary).toBeUndefined();
  });

  // ── AC22: Workspace isolation ─────────────────────────────────────────────

  it('AC22: workspace isolation — VOC in a second workspace is not visible to actor in workspace 1', async () => {
    // Create a second workspace so FK is satisfied, then insert a VOC and MS under it.
    const secondWorkspaceId = randomUUID();
    await dbHandle.pool.query(
      `insert into core.workspaces (id, name) values ($1, 'Test WS 2 - isolation')`,
      [secondWorkspaceId],
    );

    // Insert an MS under the second workspace.
    const isoMsRes = await dbHandle.pool.query<{ id: string }>(
      `insert into core.managed_systems (workspace_id, slug, name) values ($1, $2, 'Iso MS') returning id`,
      [secondWorkspaceId, `iso-ms-${secondWorkspaceId.slice(0, 8)}`],
    );
    const isoMsId = isoMsRes.rows[0]?.id;
    if (!isoMsId) throw new Error('Failed to insert isolation MS');

    // Insert an actor under the second workspace (needed for reporter_id FK).
    const isoActorRes = await dbHandle.pool.query<{ id: string }>(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
         values ($1, 'iso-reporter', 'iso@local', 'Iso Reporter', 'user', 'internal_member') returning id`,
      [secondWorkspaceId],
    );
    const isoActorId = isoActorRes.rows[0]?.id;
    if (!isoActorId) throw new Error('Failed to insert isolation actor');

    // Insert a VOC under the second workspace.
    const isolatedVocRes = await dbHandle.pool.query<{ id: string }>(
      `insert into voc.vocs
         (workspace_id, primary_managed_system_id, reporter_id, display_id, title,
          description_rich_content, source_context, reporter_facing_status, triage_state)
       values
         ($1, $2, $3, voc.next_voc_display_id($1::uuid), 'Cross-Workspace VOC',
          '{"type":"doc","content":[]}'::jsonb,
          'direct_use', 'received', 'untriaged')
       returning id`,
      [secondWorkspaceId, isoMsId, isoActorId],
    );
    const isolatedVocId = isolatedVocRes.rows[0]?.id;
    if (!isolatedVocId) throw new Error('Failed to insert cross-workspace VOC');

    try {
      // Admin in WORKSPACE_ID should NOT see the cross-workspace VOC in list.
      const res = await app.inject({
        method: 'GET',
        url: '/vocs?view=inbox',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<{ items: { id: string }[] }>();
      const ids = body.items.map((i) => i.id);
      expect(ids).not.toContain(isolatedVocId);

      // Also: detail endpoint → 404 for cross-workspace VOC.
      const detailRes = await app.inject({
        method: 'GET',
        url: `/vocs/${isolatedVocId}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
      });
      expect(detailRes.statusCode).toBe(404);
    } finally {
      // Cleanup the cross-workspace rows (reverse FK order).
      await dbHandle.pool.query(`delete from voc.vocs where workspace_id = $1`, [
        secondWorkspaceId,
      ]);
      await dbHandle.pool.query(`delete from core.actors where workspace_id = $1`, [
        secondWorkspaceId,
      ]);
      await deleteRecoveryFixtureParents(
        dbHandle,
        `delete from core.managed_systems where workspace_id = $1`,
        [secondWorkspaceId],
      );
      await deleteRecoveryFixtureParents(dbHandle, `delete from core.workspaces where id = $1`, [
        secondWorkspaceId,
      ]);
    }
  });

  // ── B1: permission_denies respected in scope resolution ──────────────────

  it('B1a: actor with voc.read grant + active MS-scoped deny → view=inbox returns empty for that MS', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-deny-a`,
      'Deny MS-A',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('b1a'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Denied MS VOC');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    // Grant + deny → scope is empty → 403 (no scope) or empty items.
    // The deny removes the MS from resolved scope, so the actor has no read scope.
    const body = res.json<{ code?: string; items?: unknown[] }>();
    if (res.statusCode === 200) {
      // If scoped read returned 200 with 0 items (empty scope after deny subtraction):
      expect(body.items).toHaveLength(0);
    } else {
      // 403 is also correct (scope collapsed to empty → permission.denied or scope_required).
      expect([403, 422]).toContain(res.statusCode);
    }
  });

  // B1c/B1d/B1e cover the N-MAJ-1 gap: workspace-wide grant + MS-scoped deny.
  // These tests were absent in cycle-1 because the TODO(future) left the deny dropped.

  it('B1c: developer with workspace-wide voc.read grant + MS-scoped deny on MS-A → view=inbox excludes MS-A VOCs', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b1c-a`,
      'B1c MS-A (denied)',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b1c-b`,
      'B1c MS-B (allowed)',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('b1c'));
    // Workspace-wide grant (managed_system_id = null).
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', null, adminActorId);
    // MS-scoped deny on MS-A only.
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msAId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msAId,
      reporterId,
      'B1c VOC-A (must be excluded)',
    );
    await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msBId,
      reporterId,
      'B1c VOC-B (must be included)',
    );

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { primary_managed_system_id: string; title: string }[] }>();
    const msIds = body.items.map((i) => i.primary_managed_system_id);
    // MS-A (denied) must not appear; MS-B (allowed) must appear.
    expect(msIds).not.toContain(msAId);
    expect(msIds).toContain(msBId);
  });

  it('B1d: developer with workspace-wide voc.read + MS-scoped deny on MS-A → GET /vocs/:id on MS-A VOC → 404', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b1d-a`,
      'B1d MS-A (denied)',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('b1d'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', null, adminActorId);
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msAId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    const voc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msAId,
      reporterId,
      'B1d Denied VOC',
    );

    // Existence-probe defense: must return 404 not_found.record (not 200 or 403).
    const res = await app.inject({
      method: 'GET',
      url: `/vocs/${voc.id}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('not_found.record');
  });

  it('B1e: developer with workspace-wide voc.triage + workspace-wide voc.read + MS-scoped triage deny on MS-A → view=triage excludes MS-A VOCs', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b1e-a`,
      'B1e MS-A (triage denied)',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-b1e-b`,
      'B1e MS-B (triage allowed)',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('b1e'));
    // Both voc.read and voc.triage workspace-wide grants. MS-scoped deny on voc.triage for MS-A.
    // view=triage uses intersect(readScope, triageScope); with the deny applied to triageScope,
    // MS-A is excluded from triageScope, so the intersection also excludes it.
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', null, adminActorId);
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', null, adminActorId);
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msAId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, 'B1e Triage VOC-A (denied)');
    await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msBId,
      reporterId,
      'B1e Triage VOC-B (allowed)',
    );

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=triage',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { primary_managed_system_id: string }[] }>();
    const msIds = body.items.map((i) => i.primary_managed_system_id);
    // Denied MS-A must not appear in triage view results.
    expect(msIds).not.toContain(msAId);
    expect(msIds).toContain(msBId);
  });

  it('B1b: actor with voc.read grant + workspace-wide deny → view=inbox → 403 (scope collapses to empty)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-deny-ws`,
      'Deny WS MS',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('b1b'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msId, adminActorId);
    // Workspace-wide deny (managed_system_id = null) collapses scope to empty.
    await denyCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', null, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'WS Denied VOC');

    const res = await app.inject({
      method: 'GET',
      url: '/vocs?view=inbox',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${devCookie}` },
    });
    // Workspace-wide deny → scope empty → 403.
    if (res.statusCode === 200) {
      // Acceptable only if items is empty (deny correctly subtracted all grants).
      expect(res.json<{ items: unknown[] }>().items).toHaveLength(0);
    } else {
      expect([403, 422]).toContain(res.statusCode);
    }
  });

  // ── M6: severity null ordering ────────────────────────────────────────────

  it('M6a: sort=severity:asc → nulls sort last (after all real severities)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sev-asc`,
      'Sev Asc MS',
    );

    const lowVoc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Sev Low', {
      severity: 'low',
    });
    const critVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Sev Critical',
      { severity: 'critical' },
    );
    const null1 = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Sev Null 1');
    const null2 = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Sev Null 2');

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&sort=severity%3Aasc&limit=10`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string; severity: string | null }[] }>();
    const ids = body.items.map((i) => i.id);

    // All 4 VOCs must appear.
    expect(ids).toContain(lowVoc.id);
    expect(ids).toContain(critVoc.id);
    expect(ids).toContain(null1.id);
    expect(ids).toContain(null2.id);

    // low must come before critical (ASC ordinal 1 < 4).
    expect(ids.indexOf(lowVoc.id)).toBeLessThan(ids.indexOf(critVoc.id));

    // Both null VOCs must come after both non-null VOCs (nulls last).
    const lastNonNullIdx = Math.max(ids.indexOf(lowVoc.id), ids.indexOf(critVoc.id));
    const firstNullIdx = Math.min(ids.indexOf(null1.id), ids.indexOf(null2.id));
    expect(lastNonNullIdx).toBeLessThan(firstNullIdx);
  });

  it('M6b: sort=severity:desc → nulls sort last (after all real severities)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-sev-desc`,
      'Sev Desc MS',
    );

    const lowVoc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Desc Low', {
      severity: 'low',
    });
    const critVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Desc Critical',
      { severity: 'critical' },
    );
    const nullVoc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, 'Desc Null');
    const medVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Desc Medium',
      { severity: 'medium' },
    );

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&sort=severity%3Adesc&limit=10`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string; severity: string | null }[] }>();
    const ids = body.items.map((i) => i.id);

    // critical must come before medium, medium before low (DESC ordinal).
    expect(ids.indexOf(critVoc.id)).toBeLessThan(ids.indexOf(medVoc.id));
    expect(ids.indexOf(medVoc.id)).toBeLessThan(ids.indexOf(lowVoc.id));

    // null VOC must come after all non-null VOCs (nulls last).
    const lastNonNullIdx = Math.max(
      ids.indexOf(critVoc.id),
      ids.indexOf(medVoc.id),
      ids.indexOf(lowVoc.id),
    );
    expect(ids.indexOf(nullVoc.id)).toBeGreaterThan(lastNonNullIdx);
  });

  it('N10: filter.analytics_area=unset includes active VOCs with no Analytics Area only', async () => {
    const msId = await insertMsDirectly(dbHandle, WORKSPACE_ID, uid(SLUG_PREFIX), 'Unset Area MS');
    const areaRes = await dbHandle.pool.query<{ id: string }>(
      `insert into core.analytics_areas (workspace_id, managed_system_id, slug, name)
       values ($1, $2, $3, $4)
       returning id`,
      [WORKSPACE_ID, msId, uid(SLUG_PREFIX), 'Assigned Analytics Area'],
    );
    const areaId = areaRes.rows[0]?.id;
    if (!areaId) throw new Error('N10 analytics area insert returned no id');

    const assignedVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'VOC with Analytics Area',
    );
    const unsetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'VOC without Analytics Area',
    );
    const triagedUnsetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Triaged VOC without Analytics Area',
      { triageState: 'triaged' },
    );
    const archivedUnsetVoc = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      'Archived VOC without Analytics Area',
    );
    await dbHandle.pool.query('update voc.vocs set analytics_area_id = $2 where id = $1', [
      assignedVoc.id,
      areaId,
    ]);
    await dbHandle.pool.query('update voc.vocs set archived_at = now() where id = $1', [
      archivedUnsetVoc.id,
    ]);

    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&filter.analytics_area=unset`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { id: string }[] }>();
    const ids = new Set(body.items.map((item) => item.id));
    expect(ids).toEqual(new Set([unsetVoc.id, triagedUnsetVoc.id]));
    expect(ids).not.toContain(assignedVoc.id);
    expect(ids).not.toContain(archivedUnsetVoc.id);
  });

  // ── #821: q text search ─────────────────────────────────────────────────────

  /** GET /vocs?view=inbox scoped to one MS, with an optional q. Returns the items array. */
  async function listInboxWithQ(
    msId: string,
    q: string | undefined,
    cookie: string = adminCookie,
  ): Promise<{
    body: {
      items: { id: string; display_id: string; title: string }[];
      page: { cursor?: string; has_more: boolean };
      out_of_scope_summary?: { count: number; severity_distribution: Record<string, number> };
    };
    status: number;
  }> {
    const qp = q === undefined ? '' : `&q=${encodeURIComponent(q)}`;
    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}${qp}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    return { status: res.statusCode, body: res.json() };
  }

  it.each([
    [
      'a title substring mid-word with different case',
      'iL bOunCe',
      'Email Bounce Investigation',
      '전혀 다른 주제 보고',
    ],
  ])('821: q matches %s', async (_label, q, matchingTitle, otherTitle) => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-title`,
      'Q Title MS',
    );
    const target = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, matchingTitle);
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, otherTitle);

    const { status, body } = await listInboxWithQ(msId, q);
    expect(status).toBe(200);
    expect(body.items.map((item) => item.id)).toEqual([target.id]);
  });

  it('821: q matches a display-ID prefix case-insensitively and excludes non-matching rows', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-disp`,
      'Q Display MS',
    );
    const target = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      '접수 지연 문의',
    );
    const other = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      '결제 오류 문의',
    );

    // display_id is assigned by the server (voc.next_voc_display_id), so read
    // both back from an unfiltered list of this MS first.
    const unfiltered = await listInboxWithQ(msId, undefined);
    const displayIdOf = (vocId: string): string => {
      const found = unfiltered.body.items.find((item) => item.id === vocId)?.display_id;
      if (found === undefined) throw new Error('seeded display_id missing');
      return found;
    };
    const targetDisplayId = displayIdOf(target.id);
    const otherDisplayId = displayIdOf(other.id);

    // Shortest prefix of the target that still excludes the other row, so
    // ignoring q (or matching every row) surfaces the other display ID.
    let common = 0;
    while (
      common < targetDisplayId.length &&
      common < otherDisplayId.length &&
      targetDisplayId[common] === otherDisplayId[common]
    ) {
      common += 1;
    }
    const prefix = targetDisplayId.slice(0, common + 1);
    expect(prefix.length).toBeGreaterThan(0);
    expect(otherDisplayId.startsWith(prefix)).toBe(false);

    // Lowercase on purpose: the server match must be case-insensitive ILIKE.
    const { status, body } = await listInboxWithQ(msId, prefix.toLowerCase());
    expect(status).toBe(200);
    expect(body.items.map((item) => item.id)).toEqual([target.id]);
    for (const item of body.items) {
      expect(item.display_id.toLowerCase().startsWith(prefix.toLowerCase())).toBe(true);
    }
  });

  it('821: q that is neither a display-ID prefix nor a title substring returns no VOC', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-none`,
      'Q None MS',
    );
    const alpha = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '고유 제목 알파');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '다른 제목 베타');

    const unfiltered = await listInboxWithQ(msId, undefined);
    const alphaDisplayId = unfiltered.body.items.find((item) => item.id === alpha.id)?.display_id;
    if (alphaDisplayId === undefined) throw new Error('alpha display_id missing');
    // A display id ends in digits, so appending a letter can never be a prefix
    // of any display id, and neither title contains it.
    const q = `${alphaDisplayId}X`;

    const { status, body } = await listInboxWithQ(msId, q);
    expect(status).toBe(200);
    expect(body.items).toEqual([]);
  });

  it.each([
    ['%', '리포트 100% 완료'],
    ['_', 'snake_case 필드명'],
  ])('821: q=%s matches only the VOC whose title contains that literal character', async (q, title) => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-esc`,
      'Q Escape MS',
    );
    const literal = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, title);
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '일반 보고 항목');

    const { status, body } = await listInboxWithQ(msId, q);
    expect(status).toBe(200);
    expect(body.items.map((item) => item.id)).toEqual([literal.id]);
  });

  it('821: q cannot leak out-of-scope VOCs and out_of_scope_summary ignores q', async () => {
    const msAId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-scope-a`,
      'Q Scope MS-A',
    );
    const msBId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-scope-b`,
      'Q Scope MS-B',
    );
    const { id: devId, externalId } = await insertDevActor(dbHandle, WORKSPACE_ID, uid('q821'));
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.read', msAId, adminActorId);
    // Puts MS-B in the effective scope (summary surface) but not the read scope.
    await grantCapability(dbHandle, WORKSPACE_ID, devId, 'voc.triage', msBId, adminActorId);
    const devCookie = await loginAs(app, externalId);

    await insertVocDirectly(dbHandle, WORKSPACE_ID, msAId, reporterId, '범위 내 제목');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, '숨겨진 제목 하나');
    await insertVocDirectly(dbHandle, WORKSPACE_ID, msBId, reporterId, '숨겨진 제목 둘');

    const withoutQ = await listInboxWithQ(msAId, undefined, devCookie);
    expect(withoutQ.status).toBe(200);
    expect(withoutQ.body.items).toHaveLength(1);
    expect(withoutQ.body.out_of_scope_summary?.count).toBe(2);

    // A title that exists only on an MS-B VOC must not leak into items.
    const withQ = await listInboxWithQ(msAId, '숨겨진', devCookie);
    expect(withQ.status).toBe(200);
    expect(withQ.body.items).toEqual([]);
    expect(withQ.body.out_of_scope_summary?.count).toBe(withoutQ.body.out_of_scope_summary?.count);
  });

  it.each([
    ['view=triage rejects q', 'triage', 'x', 'invalid_for_view'],
    ['more than 100 characters', 'inbox', `${'a'.repeat(101)}`, 'too_big'],
  ])('821: %s → 422 validation.failed at path q', async (_label, view, q, fieldCode) => {
    const res = await app.inject({
      method: 'GET',
      url: `/vocs?view=${view}&q=${encodeURIComponent(q)}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res.statusCode).toBe(422);
    const body = res.json<{
      code: string;
      detail?: { fields?: Array<{ path: string[]; code: string }> };
    }>();
    expect(body.code).toBe('validation.failed');
    const qField = body.detail?.fields?.find((field) => field.path.includes('q'));
    expect(qField).toBeDefined();
    expect(qField?.code).toBe(fieldCode);
  });

  it('821: a blank q returns the same items as no q', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-blank`,
      'Q Blank MS',
    );
    const voc = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reporterId, '공백 검색 대상');

    const withoutQ = await listInboxWithQ(msId, undefined);
    const blankQ = await listInboxWithQ(msId, '   ');
    expect(blankQ.status).toBe(200);
    expect(blankQ.body.items.map((item) => item.id)).toEqual(
      withoutQ.body.items.map((item) => item.id),
    );
    expect(blankQ.body.items.map((item) => item.id)).toContain(voc.id);
  });

  it('821: cursor pagination works with q (page 2 returns the second match)', async () => {
    const msId = await insertMsDirectly(
      dbHandle,
      WORKSPACE_ID,
      `${uid(SLUG_PREFIX)}-q-page`,
      'Q Page MS',
    );
    const first = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      '검색 페이지 알파',
    );
    const second = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      '검색 페이지 베타',
    );
    // Same MS, but matches neither the q title substring nor any display-ID
    // prefix, so ignoring q would surface it on a page.
    const distractor = await insertVocDirectly(
      dbHandle,
      WORKSPACE_ID,
      msId,
      reporterId,
      '검색과 무관한 주제',
    );

    const res1 = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&q=${encodeURIComponent('검색 페이지')}&limit=1`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res1.statusCode).toBe(200);
    const page1 = res1.json<{
      items: { id: string }[];
      page: { cursor?: string; has_more: boolean };
    }>();
    expect(page1.items).toHaveLength(1);
    expect(page1.page.has_more).toBe(true);
    const page1Cursor = page1.page.cursor;
    expect(page1Cursor).toBeDefined();
    if (page1Cursor === undefined) return;
    const page1Ids = page1.items.map((item) => item.id);
    // The distractor must never appear under an active q.
    expect(page1Ids.every((id) => id !== distractor.id)).toBe(true);

    const res2 = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}&q=${encodeURIComponent('검색 페이지')}&limit=1&cursor=${encodeURIComponent(page1Cursor)}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    expect(res2.statusCode).toBe(200);
    const page2 = res2.json<{
      items: { id: string }[];
      page: { has_more: boolean };
    }>();
    expect(page2.items).toHaveLength(1);
    expect(defined(page2.items[0]).id).not.toBe(page1Ids[0]);
    expect([first.id, second.id].sort()).toEqual([...page1Ids, defined(page2.items[0]).id].sort());
    expect(page2.page.has_more).toBe(false);
  });
});
