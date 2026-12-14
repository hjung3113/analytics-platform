// #621 — platform port audit reads: `auditTrail` + `entityAudit` over the allowlisted
// `core.platform_audit_events` projection (platform ADR-0069 decisions 6, 7, 9). Route-level against a
// real Postgres (throwaway DB only, apps/platform-api/AGENTS.md → Verification). Needs migration 0074.
// Every query filters on the seeded actor's external_id, so rows other suites leave in the shared
// workspace never enter an assertion.

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { measureQueries } from '../../../test-support/measure-queries.js';
import { denyCapability, insertPermissionRequestRow } from '../../../test-support/permissions-fixtures.js';
import { insertVocDirectly } from '../../../test-support/voc-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const PREFIX = uid('it-platform-audit');

type Role = 'admin' | 'developer' | 'user';
type Envelope = {
  outcome: string;
  data: {
    items?: Array<Record<string, unknown>>;
    total?: number;
    events?: Array<{ id: string; actorDisambiguation?: string }>;
    nextCursor?: string | null;
  } | null;
  assessments: unknown[];
  trust: unknown;
  correlationId: string;
  message?: string;
};

const T0 = Date.parse('2026-03-01T00:00:00.000Z');
const at = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();

describe.skipIf(!runIntegration)('platform port audit reads (#621)', () => {
  let dbHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  const actorIds: string[] = [];
  const vocIds: string[] = [];
  const requestIds: string[] = [];
  const denyIds: string[] = [];
  let msId = '';
  let n = 0;

  let adminCookie = '';
  let seedExternal = '';
  let systemExternal = '';
  let seedActorId = '';
  let readerCookie = '';
  let strangerCookie = '';
  let developerCookie = '';
  let userCookie = '';
  let vocWithEvents = '';
  let vocWithoutEvents = '';
  let vocPaged = '';
  let vocTie = '';
  let pagedOrder: string[] = [];
  let tieOrder: string[] = [];
  const seeded: Record<string, string> = {};
  const excludedSurveyResponseId = randomUUID();
  const excludedOutsideId = randomUUID();

  const post = (path: string, payload: unknown, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/platform${path}`,
      headers: cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {},
      payload: payload as object,
    });
  const search = async (query: Record<string, unknown>, cookie = adminCookie) => {
    const res = await post('/audit-trail/search', query, cookie);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope>();
  };
  const mine = (extra: Record<string, unknown> = {}) => search({ actor: seedExternal, ...extra });
  const entityAudit = async (ref: unknown, cookie: string) => {
    const res = await post('/entity/audit', ref, cookie);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope>();
  };

  async function newActor(roleLevel: Role) {
    const externalId = `${PREFIX}-${roleLevel}-${n++}`;
    const { id } = await insertActorRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      externalId,
      displayName: `Audit ${roleLevel}`,
      roleLevel,
    });
    actorIds.push(id);
    return { id, externalId, cookie: await loginAs(app, externalId) };
  }

  async function seedAudit(
    key: string,
    row: {
      actorId?: string;
      eventType: string;
      subjectType: string;
      subjectId?: string;
      hours: number;
      detail?: Record<string, unknown>;
      id?: string;
      /** Raw timestamptz text (microseconds); replaces `hours`. */
      createdAt?: string;
    },
  ) {
    const res = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.audit_log
         (id, workspace_id, actor_id, event_type, subject_type, subject_id, summary, detail, created_at)
       values (coalesce($8::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, 'secret summary', $6::jsonb, $7::timestamptz)
       returning id`,
      [
        WORKSPACE_ID,
        row.actorId ?? seedActorId,
        row.eventType,
        row.subjectType,
        row.subjectId ?? randomUUID(),
        JSON.stringify({ reason: 'secret reason', ...row.detail }),
        row.createdAt ?? at(row.hours),
        row.id ?? null,
      ],
    );
    const id = res.rows[0]?.id as string;
    seeded[key] = id;
    return id;
  }

  it('SER-13 exposes a role change without its private reason', async () => {
    const actor = await newActor('user');
    const id = await seedAudit('role-change', { actorId: actor.id, eventType: 'actor_role_changed', subjectType: 'actor', subjectId: actor.id, hours: 50 });
    const result = await search({ actor: actor.externalId, type: 'actor', action: 'update' });
    expect(result.outcome).toBe('ok');
    expect(result.data?.items).toEqual([expect.objectContaining({ id, target: { type: 'actor', id: actor.id, scopeId: null }, action: 'update' })]);
    expect(JSON.stringify(result)).not.toContain('secret reason');
    expect(JSON.stringify(result)).not.toContain('detail');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();

    adminCookie = (await newActor('admin')).cookie;
    const seedActor = await newActor('user');
    seedActorId = seedActor.id;
    seedExternal = seedActor.externalId;
    userCookie = (await newActor('user')).cookie;
    developerCookie = (await newActor('developer')).cookie;
    const reader = await newActor('user');
    readerCookie = reader.cookie;
    strangerCookie = (await newActor('user')).cookie;

    systemExternal = `${PREFIX}-system`;
    const sys = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
       values ($1, $2, $3, 'Audit system', 'user', 'system') returning id`,
      [WORKSPACE_ID, systemExternal, `${systemExternal}@local`],
    );
    const systemActorId = sys.rows[0]?.id as string;
    actorIds.push(systemActorId);

    msId = await insertMsDirectly(dbHandle, WORKSPACE_ID, `${PREFIX}-ms`, 'Audit MS');
    vocWithEvents = (await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reader.id, 'audit voc'))
      .id;
    vocWithoutEvents = (
      await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reader.id, 'quiet voc')
    ).id;
    vocPaged = (await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reader.id, 'paged voc')).id;
    vocTie = (await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, reader.id, 'tie voc')).id;
    vocIds.push(vocWithEvents, vocWithoutEvents, vocPaged, vocTie);

    // Visible rows (seed actor): A, B and E share B's instant to pin the id tie-break.
    await seedAudit('A', {
      eventType: 'voc_created',
      subjectType: 'voc',
      subjectId: vocWithEvents,
      hours: 1,
    });
    await seedAudit('B', {
      eventType: 'voc_triage_committed',
      subjectType: 'voc',
      subjectId: vocWithEvents,
      hours: 2,
    });
    await seedAudit('E', {
      eventType: 'task_status_changed',
      subjectType: 'task',
      hours: 2,
    });
    await seedAudit('C', {
      eventType: 'voc_cluster_member_removed',
      subjectType: 'voc_cluster',
      hours: 3,
    });
    await seedAudit('D', {
      eventType: 'managed_system_archived',
      subjectType: 'managed_system',
      subjectId: msId,
      hours: 4,
    });
    await seedAudit('S', {
      actorId: systemActorId,
      eventType: 'voc_cluster_suggestion_confirmed',
      subjectType: 'voc_cluster_suggestion',
      hours: 5,
    });
    // Paged VOCs get their own audit actor so auditTrail's exact pins (seed and system actors) never see them.
    const pagedActorId = (await newActor('user')).id;
    const pagedRows: Array<{ id: string; hours: number }> = [];
    const hoursFor = [...Array.from({ length: 48 }, (_, i) => 10 + i), 5, 5, 5, 1, 2];
    for (const hours of hoursFor) {
      const id = await seedAudit(`p${pagedRows.length}`, {
        actorId: pagedActorId,
        id: randomUUID(),
        eventType: 'voc_created',
        subjectType: 'voc',
        subjectId: vocPaged,
        hours,
      });
      pagedRows.push({ id, hours });
    }
    pagedOrder = pagedRows
      .sort((a, b) => b.hours - a.hours || (a.id < b.id ? -1 : 1))
      .map((r) => r.id);
    // Same millisecond, different microseconds: the larger id is the later one, yet sorts second.
    const [small, large] = [randomUUID(), randomUUID()].sort() as [string, string];
    await seedAudit('t1', {
      actorId: pagedActorId,
      id: large,
      eventType: 'voc_created',
      subjectType: 'voc',
      subjectId: vocTie,
      hours: 0,
      createdAt: '2026-03-02T00:00:00.000900Z',
    });
    await seedAudit('t2', {
      actorId: pagedActorId,
      id: small,
      eventType: 'voc_created',
      subjectType: 'voc',
      subjectId: vocTie,
      hours: 0,
      createdAt: '2026-03-02T00:00:00.000100Z',
    });
    tieOrder = [small, large];

    // Excluded rows of the seed actor: they must be in neither items nor total.
    await seedAudit('x1', {
      eventType: 'survey_response_submitted',
      subjectType: 'survey_response',
      hours: 6,
    });
    await seedAudit('x2', {
      eventType: 'survey_response_excerpt_approved',
      subjectType: 'survey_response_excerpt_approval',
      hours: 6,
    });
    await seedAudit('x3', {
      eventType: 'survey_response_personal_read',
      subjectType: 'survey',
      hours: 6,
    });
    // #1091: released event + non-sensitive detail, so ONLY the SQL subject-type allowlist keeps these two hidden.
    await seedAudit('x5', {
      eventType: 'voc_created',
      subjectType: 'survey_response',
      subjectId: excludedSurveyResponseId,
      hours: 6,
    });
    await seedAudit('x6', {
      eventType: 'voc_created',
      subjectType: 'outside_allowlist',
      subjectId: excludedOutsideId,
      hours: 6,
    });
    await seedAudit('x4', {
      eventType: 'permission_needs_more_info',
      subjectType: 'permission_request',
      hours: 6,
      detail: { sensitive: true },
    });
  });

  afterAll(async () => {
    if (actorIds.length > 0) {
      await migrateHandle.pool.query('delete from core.audit_log where actor_id = any($1)', [
        actorIds,
      ]);
    }
    if (vocIds.length > 0) {
      await migrateHandle.pool.query('delete from voc.vocs where id = any($1)', [vocIds]);
    }
    if (denyIds.length > 0) {
      await migrateHandle.pool.query('delete from permission.permission_denies where id = any($1)', [denyIds]);
    }
    if (requestIds.length > 0) {
      await migrateHandle.pool.query('delete from permission.permission_requests where id = any($1)', [requestIds]);
    }
    if (actorIds.length > 0) {
      await migrateHandle.pool.query('delete from core.sessions where actor_id = any($1)', [
        actorIds,
      ]);
      await migrateHandle.pool.query('delete from core.actors where id = any($1)', [actorIds]);
    }
    if (msId)
      await migrateHandle.pool.query('delete from core.managed_systems where id = $1', [msId]);
    await app?.close();
    await dbHandle?.close();
    await migrateHandle?.close();
  });

  const idsOf = (body: Envelope) => (body.data?.items ?? []).map((i) => i.id);
  const byIdAsc = (...keys: string[]) => keys.map((k) => seeded[k] as string).sort();

  describe('authorized audit person display', () => {
    let sequence = 0;
    async function person(displayName: string, email: string, actorType: 'internal_member' | 'system' = 'internal_member',
      workspaceId = WORKSPACE_ID, externalId = `${PREFIX}-identity-${sequence}`) {
      sequence++;
      const { id } = await insertActorRow(dbHandle, { workspaceId, actorType, externalId, displayName, email, roleLevel: 'user' });
      actorIds.push(id);
      return { id, externalId };
    }

    async function roleChange({ id }: { id: string }, subjectId = id) {
      return seedAudit(`identity-${sequence}-${subjectId}`, {
        actorId: id, eventType: 'actor_role_changed', subjectType: 'actor', subjectId, hours: 100,
      });
    }

    it.each([
      ['projects a login ID for same-workspace internal name collisions', ['iris@example.test', 'reed@example.test'], ['iris', 'reed']],
      ['uses confirmed addresses when case-insensitive login IDs also collide', ['Fern@example.test', 'fern@other.test'], ['Fern@example.test', 'fern@other.test']],
    ] as const)('%s', async (name, emails, values) => {
      const { cookie } = await newActor('admin');
      const second = await person(name, emails[1]);
      const first = await person(name, emails[0], 'internal_member', WORKSPACE_ID, second.id);
      const eventId = await roleChange(first, second.id);
      const query = { actor: first.externalId, type: 'actor', targetId: second.id };
      for (const exact of [{ actor: query.actor }, { type: query.type, targetId: query.targetId }]) {
        const labeled = await search({ ...exact, includeLabels: true }, cookie);
        expect(labeled.data?.items).toEqual([expect.objectContaining({
          id: eventId, actor: first.externalId, actorLabel: name, actorDisambiguation: values[0],
          target: { type: 'actor', id: second.id, scopeId: null, label: name, disambiguation: values[1] },
        })]);
        expect(labeled.data?.items?.[0]).not.toHaveProperty('actorIsTarget');
        expect(labeled.data?.items?.[0]).not.toHaveProperty('actorLabelIsLogin');
      }
    });

    it('keeps the value within the approved labeled projections', async () => {
      const { cookie } = await newActor('admin');
      const first = await person('restricted-one@old.test', 'restricted-one@example.test');
      const second = await person('Restricted collision', 'restricted-two@example.test');
      const id = await roleChange(first, second.id);
      const query = { actor: first.externalId, type: 'actor', targetId: second.id };
      const sql = vi.spyOn(pg.Client.prototype, 'query');
      const unlabeled = await search(query, cookie).then(result => {
        const statements: readonly (readonly unknown[])[] = sql.mock.calls;
        const auditStatement = statements.find(([statement]) =>
          typeof statement === 'object' && statement !== null && 'text' in statement
          && typeof statement.text === 'string' && statement.text.includes('FROM core.platform_audit_events'));
        expect(auditStatement?.[0]).toMatchObject({
          text: expect.stringMatching(/\$2::text, \$3::uuid,\s+\$4::text/),
        });
        expect(auditStatement?.[1]).toEqual(expect.arrayContaining(['actor', second.id, first.externalId]));
        expect(JSON.stringify(auditStatement?.[0])).not.toContain(first.externalId);
        return result;
      }).finally(() => sql.mockRestore());
      expect(unlabeled.data?.items).toEqual([expect.objectContaining({
        id, target: { type: 'actor', id: second.id, scopeId: null },
      })]);
      expect(unlabeled.data?.items?.[0]).not.toHaveProperty('actorDisambiguation');
      expect(unlabeled.data?.items?.[0]).not.toHaveProperty('actorIsTarget');
      expect(unlabeled.data?.items?.[0]).not.toHaveProperty('actorLabelIsLogin');
      expect(await search({ ...query, includeLabels: true }, userCookie)).toMatchObject({ outcome: 'forbidden', data: null });
      expect((await search({ ...query, targetId: first.id, includeLabels: true }, cookie)).outcome).toBe('empty');

      const { id: voc } = await insertVocDirectly(dbHandle, WORKSPACE_ID, msId, seedActorId, 'identity audit');
      vocIds.push(voc);
      const eventId = await seedAudit('identity-entity', { actorId: first.id, eventType: 'voc_created', subjectType: 'voc', subjectId: voc, hours: 100 });
      const global = await search({ actor: first.externalId, type: 'voc', targetId: voc, includeLabels: true }, cookie);
      expect(global.data?.items).toEqual([expect.objectContaining({
        id: eventId, actor: first.externalId, actorLabel: 'restricted-one', actorLabelIsLogin: true,
        target: expect.objectContaining({ type: 'voc', id: voc }),
      })]);
      expect(global.data?.items?.[0]).not.toHaveProperty('actorIsTarget');
      expect(global.data?.items?.[0]).not.toHaveProperty('actorDisambiguation');
      const entity = await entityAudit({ type: 'voc', id: voc, scopeId: null }, cookie);
      expect(entity.outcome).toBe('ok');
      const event = entity.data?.events?.find(row => row.id === eventId);
      expect(event).toBeDefined();
      expect(event).not.toHaveProperty('actorDisambiguation');
      expect(event).not.toHaveProperty('actorLabelIsLogin');
    });

    it('counts only same-workspace internal collision peers', async () => {
      const { cookie } = await newActor('admin');
      const workspaceId = randomUUID();
      await migrateHandle.pool.query('insert into core.workspaces (id, name) values ($1, $2)', [workspaceId, PREFIX]);
      const name = `${PREFIX} isolated`;
      const internal = await person(name, 'solo@example.test');
      const system = await person(name, 'system@example.test', 'system');
      const foreign = await person(name, 'foreign@example.test', 'internal_member', workspaceId);
      try {
        await roleChange(internal, foreign.id);
        const unresolved = randomUUID();
        await roleChange(system, internal.id);
        await roleChange(internal, unresolved);
        const internalRows = (await search({ actor: internal.externalId, includeLabels: true }, cookie)).data?.items;
        expect(internalRows).toHaveLength(2);
        expect(internalRows).toEqual(expect.arrayContaining([foreign.id, unresolved].map(id => expect.objectContaining({
          actorLabel: name, target: { type: 'actor', scopeId: null, id },
        }))));
        for (const row of internalRows ?? []) {
          expect(row).not.toHaveProperty('actorDisambiguation');
          expect(row).not.toHaveProperty('actorLabelIsLogin');
        }
        const systemRows = (await search({ actor: system.externalId, includeLabels: true }, cookie)).data?.items;
        expect(systemRows).toEqual([expect.objectContaining({
          actorLabel: name, target: { type: 'actor', scopeId: null, id: internal.id, label: name },
        })]);
        expect(systemRows?.[0]).not.toHaveProperty('actorDisambiguation');
        expect(systemRows?.[0]).not.toHaveProperty('actorLabelIsLogin');
      } finally {
        await migrateHandle.pool.query('delete from core.actors where id = $1', [foreign.id]);
        await migrateHandle.pool.query('delete from core.workspaces where id = $1', [workspaceId]);
      }
    });

    it.each([
      ['\t\u00a0same@example.test\n', 'same@example.test', 'same', true],
      ['old@example.test', 'current@example.test', 'current', true],
      ['', 'blank@example.test', 'blank', true],
      ['unknown@example.test', 'no-confirmed-address', 'unknown@example.test', false],
      ['', '', '', false],
      ['stable', 'stable@example.test', 'stable', false],
    ])('projects a confirmed login once or keeps the stored name without a confirmed address (%j, %j)', async (name, email, label, loginName) => {
      const { cookie } = await newActor('admin');
      const actor = await person(name, email, 'internal_member', WORKSPACE_ID, label === 'same' || label === 'stable' ? label : undefined);
      await roleChange(actor);
      const { data } = await search({ actor: actor.externalId, includeLabels: true }, cookie);
      expect(data?.items).toEqual([expect.objectContaining({
        actorLabel: label, actorIsTarget: true, target: { type: 'actor', id: actor.id, scopeId: null, label },
      })]);
      expect(data?.items?.[0]).not.toHaveProperty('actorDisambiguation');
      if (loginName) expect(data?.items?.[0]).toHaveProperty('actorLabelIsLogin', true);
      else expect(data?.items?.[0]).not.toHaveProperty('actorLabelIsLogin');
      const persisted = await migrateHandle.pool.query('select display_name from core.actors where id = $1', [actor.id]);
      expect(persisted.rows).toEqual([{ display_name: name }]);
    });

    it('keeps the stored actor label for a system actor', async () => {
      const label = 'stored-name@example.test';
      const actor = await person(label, 'confirmed-login@example.test', 'system');
      const id = await roleChange(actor, seedActorId);
      const { data } = await search({ actor: actor.externalId, includeLabels: true });
      expect(data?.items).toEqual([expect.objectContaining({ id, actorLabel: label })]);
      expect(data?.items?.[0]).not.toHaveProperty('actorLabelIsLogin');
    });

    it('batches people collision resolution across each response', async () => {
      const { cookie } = await newActor('admin');
      const name = `${PREFIX} measured`;
      const actor = await person(name, 'measure-actor@example.test');
      const firstTarget = await person(name, 'measure-first@example.test');
      await roleChange(actor, firstTarget.id);
      const query = { actor: actor.externalId, type: 'actor', includeLabels: true };
      const fewPeers = await measureQueries('audit (one row, two people)', () => search({ ...query, pageSize: 1 }, cookie));

      for (let index = 1; index < 12; index++) {
        const target = await person(name, `measure-${index}@example.test`);
        await roleChange(actor, target.id);
      }
      const small = await measureQueries('audit (one row, 13 people)', () => search({ ...query, pageSize: 1 }, cookie));
      const large = await measureQueries('audit (12 rows, 13 people)', () => search({ ...query, pageSize: 12 }, cookie));
      expect(small).toBe(fewPeers);
      expect(large).toBe(small);
    });
  });

  describe('auditTrail', () => {
    it('401 without a session cookie', async () => {
      const res = await post('/audit-trail/search', {});
      expect(res.statusCode).toBe(401);
    });

    it.each(['user', 'developer'] as const)(
      '%s without workspace.admin → 200 forbidden',
      async (role) => {
        const body = await search({}, role === 'user' ? userCookie : developerCookie);
        expect(body).toMatchObject({
          outcome: 'forbidden',
          data: null,
          assessments: [],
          trust: null,
        });
      },
    );

    it('includes a workspace actor display name when labels are requested', async () => {
      const res = await post('/audit-trail/search', { actor: systemExternal, includeLabels: true }, adminCookie);
      expect(res.statusCode).toBe(200);
      expect(res.json<Envelope>().data).toMatchObject({ items: [{ id: seeded.S, actorLabel: 'Audit system' }] });
    });

    it('resolves a permission request label only for an authorized review read', async () => {
      const requester = await newActor('user');
      const { id } = await insertPermissionRequestRow(dbHandle, {
        workspaceId: WORKSPACE_ID,
        requesterActorId: requester.id,
        requestedCapability: 'finding.read',
        requestedManagedSystemId: msId,
        reason: 'private request explanation',
      });
      requestIds.push(id);
      const auditId = await seedAudit('labeled-request', {
        actorId: requester.id,
        eventType: 'permission_requested',
        subjectType: 'permission_request',
        subjectId: id,
        detail: { capability: 'finding.read' },
        hours: 6,
      });
      const query = { type: 'permission_request', includeLabels: true, targetId: id };
      const allowed = await search(query);
      expect(allowed.data).toMatchObject({
        total: 1,
        items: [{ id: auditId, target: { type: 'permission_request', id, label: 'Finding 조회' } }],
      });
      expect(JSON.stringify(allowed)).not.toContain('private request explanation');
      const denied = await search(query, requester.cookie);
      expect(denied).toMatchObject({ outcome: 'forbidden', data: null });
      expect(JSON.stringify(denied)).not.toContain('Finding 조회');

      const missingId = randomUUID();
      await seedAudit('unreadable-request', {
        actorId: requester.id,
        eventType: 'permission_requested',
        subjectType: 'permission_request',
        subjectId: missingId,
        detail: { capability: 'finding.read' },
        hours: 6,
      });
      const missing = await search({ ...query, targetId: missingId });
      expect(missing).toMatchObject({ outcome: 'ok', data: { total: 1 } });
      expect(missing.data?.items?.[0]?.target).toEqual({ type: 'permission_request', id: missingId, scopeId: null });
    });

    it('only includes a destination title when the audit viewer can read the entity', async () => {
      const deniedAdmin = await newActor('admin');
      denyIds.push(await denyCapability(dbHandle, WORKSPACE_ID, deniedAdmin.id, 'voc.read', msId, deniedAdmin.id));
      const query = { actor: seedExternal, type: 'voc', targetId: vocWithEvents, includeLabels: true };
      const target = { type: 'voc', id: vocWithEvents, scopeId: null };
      const allowed = await search(query);
      expect(allowed.data?.items?.map(item => item.target)).toEqual([
        { ...target, label: 'audit voc' }, { ...target, label: 'audit voc' },
      ]);
      const denied = await search(query, deniedAdmin.cookie);
      expect(denied.data?.items?.map(item => item.target)).toEqual([target, target]);
    });

    it('admin → ok with exact AuditEvent objects, no-store, correlationId = response header', async () => {
      const res = await post('/audit-trail/search', { actor: systemExternal }, adminCookie);
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json<Envelope>();
      expect(body.correlationId).toBe(res.headers['x-correlation-id']);
      expect(body).toMatchObject({
        outcome: 'ok',
        assessments: [],
        trust: null,
      });
      expect(body.data).toEqual({
        total: 1,
        items: [
          {
            id: seeded.S,
            at: at(5),
            actor: systemExternal,
            action: 'update',
            source: 'system',
            target: {
              type: 'voc_cluster_suggestion',
              id: expect.any(String),
              scopeId: null,
            },
          },
        ],
      });
      expect(res.body).not.toMatch(/secret|summary|detail|changes|reason/);
    });

    it('never lists survey_response rows, survey_response_* events or sensitive rows — items or total', async () => {
      const body = await mine({ pageSize: 100 });
      expect(body.data?.total).toBe(5);
      const ids = idsOf(body);
      for (const key of ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'])
        expect(ids).not.toContain(seeded[key]);
      expect(ids).toHaveLength(5);
    });

    it('default sort is at desc with id ascending on a tie', async () => {
      const body = await mine();
      expect(idsOf(body)).toEqual([seeded.D, seeded.C, ...byIdAsc('B', 'E'), seeded.A]);
    });

    it('explicit sort: at asc, targetType asc, action desc', async () => {
      expect(idsOf(await mine({ sort: { field: 'at', desc: false } }))).toEqual([
        seeded.A,
        ...byIdAsc('B', 'E'),
        seeded.C,
        seeded.D,
      ]);
      // managed_system, task, voc (A,B by id), voc_cluster
      expect(idsOf(await mine({ sort: { field: 'targetType', desc: false } }))).toEqual([
        seeded.D,
        seeded.E,
        ...byIdAsc('A', 'B'),
        seeded.C,
      ]);
      // update (B,E by id), retire D, delete C, create A — desc by action name: update, retire, delete, create
      expect(idsOf(await mine({ sort: { field: 'action', desc: true } }))).toEqual([
        ...byIdAsc('B', 'E'),
        seeded.D,
        seeded.C,
        seeded.A,
      ]);
    });

    it.each([
      ['type', { type: 'voc' }, ['A', 'B']],
      ['type + targetId', { type: 'managed_system', targetId: '$MS' }, ['D']],
      ['action', { action: 'create' }, ['A']],
      ['action delete', { action: 'delete' }, ['C']],
      ['source user', { source: 'user' }, ['A', 'B', 'C', 'D', 'E']],
      ['fromAt inclusive', { fromAt: at(2) }, ['B', 'C', 'D', 'E']],
      ['toAt exclusive', { toAt: at(2) }, ['A']],
      ['fromAt + toAt half-open', { fromAt: at(2), toAt: at(3) }, ['B', 'E']],
    ])('filter %s narrows correctly', async (_name, query, keys) => {
      const resolved = JSON.parse(JSON.stringify(query).replace('$MS', msId));
      const body = await mine({ ...resolved, pageSize: 100 });
      expect(idsOf(body).sort()).toEqual(byIdAsc(...keys));
      expect(body.data?.total).toBe(keys.length);
    });

    it('source system selects the system actor only; actor matches exactly', async () => {
      const system = await search({ actor: systemExternal, source: 'system' });
      expect(idsOf(system)).toEqual([seeded.S]);
      expect((await search({ actor: systemExternal, source: 'user' })).outcome).toBe('empty');
      expect((await search({ actor: seedExternal.toUpperCase() })).outcome).toBe('empty');
    });

    it('paginates; a page past the end is ok with [] and the true total', async () => {
      const first = await mine({ page: 1, pageSize: 2 });
      expect(idsOf(first)).toEqual([seeded.D, seeded.C]);
      expect(first.data?.total).toBe(5);
      const last = await mine({ page: 3, pageSize: 2 });
      expect(idsOf(last)).toEqual([seeded.A]);
      const past = await mine({ page: 9, pageSize: 2 });
      expect(past).toMatchObject({
        outcome: 'ok',
        data: { items: [], total: 5 },
      });
    });

    it.each([
      ['page past SQL integer offset, pageSize 1', { page: 2147483649, pageSize: 1 }],
      ['page past SQL integer offset, pageSize 100', { page: 2147483649, pageSize: 100 }],
      ['largest safe page, pageSize 100', { page: Number.MAX_SAFE_INTEGER, pageSize: 100 }],
    ])(
      'a far page (%s) is ok with [] and the true total — no 500, no reset to page 1',
      async (_name, paging) => {
        expect(await mine(paging)).toMatchObject({
          outcome: 'ok',
          data: { items: [], total: 5 },
        });
      },
    );

    it('no match → empty with null data; a non-uuid targetId matches nothing (not an error)', async () => {
      expect(await search({ actor: `${PREFIX}-nobody` })).toMatchObject({
        outcome: 'empty',
        data: null,
      });
      expect(await mine({ type: 'voc', targetId: 'not-a-uuid' })).toMatchObject({
        outcome: 'empty',
        data: null,
      });
    });

    it.each([
      ['targetId without type', { targetId: 'abc' }],
      ['pageSize 101', { pageSize: 101 }],
      ['pageSize 0', { pageSize: 0 }],
      ['page 0', { page: 0 }],
      ['page fractional', { page: 1.5 }],
      ['page beyond the safe integer range', { page: 2 ** 53 }],
      ['unknown key', { nope: 1 }],
      ['bad action', { action: 'explode' }],
      ['bad source', { source: 'robot' }],
      ['type with a leading digit', { type: '1voc' }],
      ['empty type', { type: '' }],
      ['type with a space', { type: 'voc x' }],
      ['type with &', { type: 'voc&x' }],
      ['type with #', { type: 'voc#x' }],
      ['type over 80 chars', { type: 'a'.repeat(81) }],
      ['non-string type', { type: 5 }],
      ['empty actor', { actor: '' }],
      ['actor with whitespace', { actor: 'a b' }],
      ['actor with ?', { actor: 'a?b' }],
      ['actor over 80 chars', { actor: 'a'.repeat(81) }],
      ['targetId with &', { type: 'voc', targetId: 'a&b' }],
      ['non-string actor', { actor: 5 }],
      ['sort extra key', { sort: { field: 'at', desc: true, x: 1 } }],
      ['sort bad field', { sort: { field: 'id', desc: true } }],
      ['sort non-boolean desc', { sort: { field: 'at', desc: 'yes' } }],
      ['naive fromAt', { fromAt: '2026-03-01T00:00:00' }],
      ['unparsable toAt', { toAt: 'yesterday' }],
      ['impossible date', { fromAt: '2026-02-30T00:00:00Z' }],
      ['fromAt after toAt', { fromAt: at(3), toAt: at(2) }],
      ['fromAt equals toAt', { fromAt: at(3), toAt: at(3) }],
      ['array body', []],
    ])('malformed query (%s) → 200 error envelope', async (_name, query) => {
      const body = await search(query as Record<string, unknown>);
      expect(body).toMatchObject({
        outcome: 'error',
        data: null,
        message: expect.any(String),
      });
      expect(body.message).not.toMatch(/select|uuid|sql/i);
    });

    it('a well-formed unknown type is the normal empty answer (data null), never an error', async () => {
      for (const query of [
        { type: 'equipment' },
        { type: 'Future.Type:v2' },
        { type: 'equipment', targetId: randomUUID() },
      ]) {
        expect(await mine(query)).toMatchObject({
          outcome: 'empty',
          data: null,
        });
      }
    });

    // The rows exist with released event types and non-sensitive detail: only the SQL subject-type allowlist hides them,
    // so each answer must equal a never-used type (no existence oracle) and the parser must not be what hides them.
    it.each([
      ['survey_response', () => excludedSurveyResponseId],
      ['outside_allowlist', () => excludedOutsideId],
    ])('seeded excluded subject type %s answers like a never-used type', async (type, id) => {
      const never = await mine({ type: 'never_used_type' });
      expect(never).toMatchObject({ outcome: 'empty', data: null });
      for (const query of [{ type }, { type, targetId: id() }, { type, page: 2 }]) {
        const body = await mine(query);
        expect(body).toMatchObject({
          outcome: never.outcome,
          data: never.data,
        });
        expect(body.message).toBe(never.message);
        expect(JSON.stringify(body)).not.toContain(id());
      }
    });

    it('a known type returns exact identities; permission still precedes validation for unknown types', async () => {
      expect(idsOf(await mine({ type: 'voc', pageSize: 100 })).sort()).toEqual(byIdAsc('A', 'B'));
      expect(idsOf(await mine({ type: 'managed_system', targetId: msId }))).toEqual([seeded.D]);
      expect((await search({ type: 'Future.Type:v2' }, userCookie)).outcome).toBe('forbidden');
      expect((await search({ type: '1bad' }, userCookie)).outcome).toBe('forbidden');
    });

    it('invalid JSON → 200 error envelope', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/platform/audit-trail/search',
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
          'content-type': 'application/json',
        },
        payload: '{not json',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<Envelope>().outcome).toBe('error');
    });

    it('permission is judged before validation: a non-admin with a bad query gets forbidden', async () => {
      expect((await search({ pageSize: 999 }, userCookie)).outcome).toBe('forbidden');
    });

    // #1690: needs migration 0122 (api_token subject, `scopes` column).
    it('api token issue and revoke show actor, time and scopes; no value, prefix or failed-auth rows', async () => {
      const external = `${PREFIX}-svc-${n++}`;
      const sys = await migrateHandle.pool.query<{ id: string }>(
        `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
         values ($1, $2, $3, 'Audit token system', 'user', 'system') returning id`,
        [WORKSPACE_ID, external, `${external}@local`],
      );
      const systemId = sys.rows[0]?.id as string;
      actorIds.push(systemId);
      const issued = await app.inject({
        method: 'POST',
        url: '/api-tokens/service',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        payload: { name: 'audit svc', scopes: ['workspace.read', 'voc.read'], actorId: systemId },
      });
      expect(issued.statusCode).toBe(201);
      const { token, item } = issued.json<{ token: string; item: { id: string; prefix: string } }>();
      try {
        await seedAudit('tokFail', {
          eventType: 'api_token.auth_failed',
          subjectType: 'api_token',
          subjectId: item.id,
          hours: 7,
          detail: { prefix: item.prefix, reason: 'bad_secret' },
        });
        await seedAudit('tokDenied', {
          eventType: 'api_token.session_required_denied',
          subjectType: 'api_token',
          subjectId: item.id,
          hours: 7,
          detail: { token_id: item.id, method: 'POST', route: '/x', capability: null },
        });
        const revoked = await app.inject({
          method: 'POST',
          url: `/api-tokens/service/${item.id}/revoke`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
        });
        expect(revoked.statusCode).toBe(200);
        const body = await search({ type: 'api_token', targetId: item.id });
        const items = body.data?.items ?? [];
        expect(items).toHaveLength(2);
        const byAction = Object.fromEntries(items.map((i) => [i.action as string, i]));
        expect(byAction.create).toMatchObject({
          source: 'user',
          target: { type: 'api_token', id: item.id, scopeId: null },
          changes: { scopes: [null, 'workspace.read, voc.read'] },
        });
        expect(byAction.retire).toMatchObject({
          changes: { scopes: ['workspace.read, voc.read', null] },
        });
        for (const i of items) {
          expect(typeof i.actor).toBe('string');
          expect(Number.isNaN(Date.parse(i.at as string))).toBe(false);
        }
        const json = JSON.stringify(body);
        expect(json).not.toContain(item.prefix);
        expect(json).not.toContain(token);
        expect(idsOf(body)).not.toContain(seeded.tokFail);
        expect(idsOf(body)).not.toContain(seeded.tokDenied);
        // entityAudit does not answer for an api_token ref.
        const entity = await entityAudit({ type: 'api_token', id: item.id }, adminCookie);
        expect(entity.data?.events ?? []).toEqual([]);
      } finally {
        await migrateHandle.pool.query('delete from core.api_tokens where id = $1', [item.id]);
      }
    });
  });

  describe('entityAudit', () => {
    it('401 without a session cookie', async () => {
      expect(
        (
          await post('/entity/audit', {
            type: 'voc',
            id: vocWithEvents,
            scopeId: null,
          })
        ).statusCode,
      ).toBe(401);
    });

    it.each([
      ['admin', () => adminCookie],
      ['the reporter who can read the VOC', () => readerCookie],
    ])('%s gets the VOC events, newest first, as exact AuditEvents', async (_who, cookie) => {
      const res = await post(
        '/entity/audit',
        { type: 'voc', id: vocWithEvents, scopeId: null },
        cookie(),
      );
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json<Envelope>();
      expect(body.correlationId).toBe(res.headers['x-correlation-id']);
      expect(body.outcome).toBe('ok');
      expect(body.data).toEqual({
        events: [
          {
            id: seeded.B,
            at: at(2),
            actor: seedExternal,
            action: 'update',
            source: 'user',
            target: { type: 'voc', id: vocWithEvents, scopeId: null },
          },
          {
            id: seeded.A,
            at: at(1),
            actor: seedExternal,
            action: 'create',
            source: 'user',
            target: { type: 'voc', id: vocWithEvents, scopeId: null },
          },
        ],
        nextCursor: null,
      });
    });

    it('a user who cannot read the VOC → forbidden; console:access does not open it', async () => {
      const ref = { type: 'voc', id: vocWithEvents, scopeId: null };
      expect(await entityAudit(ref, strangerCookie)).toMatchObject({
        outcome: 'forbidden',
        data: null,
      });
    });

    it('a missing uuid and a non-uuid id answer the same forbidden body shape', async () => {
      const missing = await entityAudit(
        { type: 'voc', id: randomUUID(), scopeId: null },
        adminCookie,
      );
      const malformed = await entityAudit(
        { type: 'voc', id: 'not-a-uuid', scopeId: null },
        adminCookie,
      );
      const unreadable = await entityAudit(
        { type: 'voc', id: vocWithEvents, scopeId: null },
        strangerCookie,
      );
      for (const body of [missing, malformed, unreadable]) {
        expect(body).toMatchObject({
          outcome: 'forbidden',
          data: null,
          message: 'Not readable',
        });
      }
    });

    it('scopeId set → error; survey_response and unknown type → error', async () => {
      expect(
        (await entityAudit({ type: 'voc', id: vocWithEvents, scopeId: 'x' }, adminCookie)).outcome,
      ).toBe('error');
      for (const type of ['survey_response', 'equipment']) {
        expect(
          (await entityAudit({ type, id: randomUUID(), scopeId: null }, adminCookie)).outcome,
        ).toBe('error');
      }
      expect((await entityAudit({ type: 'voc' }, adminCookie)).outcome).toBe('error');
    });

    describe('cursor pages (#857, ADR-0085)', () => {
      const pageOf = (cursor?: unknown, id = vocPaged, cookie = adminCookie) =>
        entityAudit(
          {
            type: 'voc',
            id,
            scopeId: null,
            ...(cursor === undefined ? {} : { cursor }),
          },
          cookie,
        );

      it('pages 50 + 3 in at-desc, id-asc order without overlap or gap across a tie', async () => {
        const first = await pageOf();
        expect(first.outcome).toBe('ok');
        expect(first.data?.events).toHaveLength(50);
        const cursor = first.data?.nextCursor;
        expect(typeof cursor === 'string' && cursor.length > 0).toBe(true);
        const second = await pageOf(cursor);
        expect(second.outcome).toBe('ok');
        expect(second.data?.events).toHaveLength(3);
        expect(second.data?.nextCursor).toBeNull();
        const ids = [...(first.data?.events ?? []), ...(second.data?.events ?? [])].map(
          (e) => e.id,
        );
        expect(ids).toEqual(pagedOrder);
      });

      it('orders rows of one millisecond by id, not by microseconds', async () => {
        const body = await pageOf(undefined, vocTie);
        expect(body.data?.events?.map((e) => e.id)).toEqual(tieOrder);
        expect(body.data?.nextCursor).toBeNull();
      });

      it.each([
        ['conformance garbage', '__conformance_invalid_cursor'],
        ['a number', 7],
      ])('a bad cursor (%s) → error Invalid cursor', async (_name, cursor) => {
        expect(await pageOf(cursor)).toMatchObject({
          outcome: 'error',
          data: null,
          message: 'Invalid cursor',
        });
      });

      it('a cursor issued for another destination → error Invalid cursor', async () => {
        const cursor = (await pageOf()).data?.nextCursor;
        expect(await pageOf(cursor, vocWithEvents)).toMatchObject({
          outcome: 'error',
          data: null,
          message: 'Invalid cursor',
        });
      });

      it('an unreadable caller gets forbidden for an issued and a garbage cursor, never error', async () => {
        const cursor = (await pageOf()).data?.nextCursor;
        for (const c of [cursor, '__conformance_invalid_cursor']) {
          expect(await pageOf(c, vocPaged, strangerCookie)).toMatchObject({
            outcome: 'forbidden',
            data: null,
            message: 'Not readable',
          });
        }
      });

      it('POST /entity still rejects a cursor key', async () => {
        const res = await post(
          '/entity',
          { type: 'voc', id: vocPaged, scopeId: null, cursor: 'x' },
          adminCookie,
        );
        expect(res.json<Envelope>()).toMatchObject({
          outcome: 'error',
          message: 'Invalid entity reference',
        });
      });
    });

    it('a readable entity with no events → empty', async () => {
      expect(
        await entityAudit({ type: 'voc', id: vocWithoutEvents, scopeId: null }, adminCookie),
      ).toMatchObject({
        outcome: 'empty',
        data: null,
      });
    });
  });
});
