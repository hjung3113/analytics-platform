import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { developmentProjects, executionAttempts, executionRequests, validationRounds } from '../../../db/schema/log-lifecycle.js';
import { sql as statement } from 'drizzle-orm';

import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { seedSecondWorkspace } from '../../../test-support/seed-second-workspace.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { afterLockWait, whileVfLockHeld } from './vf-test-locks.js';
import type { ActionAnswer } from '../../menu-dispatch/types.js';
import { insertVfDecision } from '../repositories/vf-item-decisions.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

// Keep the actual lookup and HTTP registration. Change fixture visibility at the boundary after authorization.
const { afterMatchedLookup, afterMismatchedLookup, afterMissedLookup } = vi.hoisted(() => ({
  afterMatchedLookup: new Map<string, () => Promise<void>>(),
  afterMismatchedLookup: new Map<string, () => Promise<void>>(),
  afterMissedLookup: new Map<string, () => Promise<void>>(),
}));
vi.mock('../../core/idempotency/idempotency-service.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../core/idempotency/idempotency-service.js')>();
  return {
    ...actual,
    createIdempotencyService() {
      const service = actual.createIdempotencyService();
      return {
        ...service,
        async lookup(...args: Parameters<typeof service.lookup>) {
          const result = await service.lookup(...args);
          if (result.kind === 'match') await afterMatchedLookup.get(args[2])?.();
          if (result.kind === 'mismatch') await afterMismatchedLookup.get(args[2])?.();
          if (result.kind === 'miss') await afterMissedLookup.get(args[2])?.();
          return result;
        },
      };
    },
  };
});

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `vf3809d-${randomUUID()}`;
const digest = 'a'.repeat(64);
const revision = 'rev-1';
const binding = { snapshotDigest: digest, claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest };
const ref = { artifactId: 'a', sha256: digest, mediaType: 'application/json', locator: 'artifact:a', contentClass: 'synthetic' } as const;
const sampleSet = { files: [{ fileRef: 'synthetic.log', order: 1, sha256: digest }], sourceOwner: tag };
const UNLINKED = 'unlinked';
const ISSUE_TABLES = ['validation_issue_number', 'validation_issue'];
type Headers = Record<string, string>;
type Person = { id: string; headers: Headers };
type Fixture = { workspaceId: string; projectId: string; roundId: string; requestId: string; attemptId: string; modelId: string };
type Row = { itemId: string; requestId: string; issueLink: 'none' | 'visible' | 'hidden'; validationIssueId: string | null };

describe.skipIf(!workspaceId || !appUrl || !migrateUrl)('VF item ↔ validation issue link (#3809 d)', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  let linker: Person;
  const actors: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const software: string[] = [];
  const projects: string[] = [];
  const requests: string[] = [];
  const tokens: string[] = [];
  const denied: string[] = [];
  const sql = (query: string, args: unknown[] = []) => migrate.pool.query(query, args);

  async function person(grants: string[]) {
    const externalId = `${tag}-${randomUUID()}`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel: 'user' });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    for (const capability of grants) {
      await sql('insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,$3,$4)', [workspaceId, id, capability, admin?.id ?? id]);
    }
    return { id, headers: { cookie, 'x-csrf-token': res.json<{ csrfToken: string }>().csrfToken } };
  }

  async function catalog(ws: string, actorId: string) {
    const code = `v9d-${randomUUID()}`;
    const vendorId = defined((await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [ws, code, toCodeKey(code), actorId])).rows[0]).id as string;
    vendors.push(vendorId);
    const modelId = defined((await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [ws, vendorId, code, toCodeKey(code), actorId])).rows[0]).id as string;
    models.push(modelId);
    return modelId;
  }

  /** A project with one open Round, one succeeded request and a VF snapshot of `itemIds` (all decidable defect candidates). */
  async function fixture(itemIds: string[] = ['item-1'], ws = workspaceId, actorId = admin.id): Promise<Fixture> {
    const modelId = await catalog(ws, actorId);
    const [project] = await migrate.db.insert(developmentProjects).values({ workspaceId: ws, modelId, kind: 'new', ownerActorId: actorId, createdBy: actorId, updatedBy: actorId }).returning();
    const projectId = defined(project).id;
    projects.push(projectId);
    const [round] = await migrate.db.insert(validationRounds).values({
      workspaceId: ws, projectId, seq: 1, stage: 'registered', sampleSet, sampleManifestDigest: digest, createdBy: actorId, updatedBy: actorId,
    }).returning();
    const roundId = defined(round).id;
    const endedAt = new Date();
    const [request] = await migrate.db.insert(executionRequests).values({
      roundId, workspaceId: ws, state: 'succeeded', endedAt, priority: 1, requestDigest: digest,
      requestedByActorId: actorId, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(request).id;
    requests.push(requestId);
    const [attempt] = await migrate.db.insert(executionAttempts).values({
      requestId, workspaceId: ws, attemptNo: 1, workerActorId: actorId, inputManifestDigest: digest, outcome: 'succeeded', resultDigest: digest, verdict: 'pass', endedAt,
    }).returning();
    const attemptId = defined(attempt).id;
    await migrate.db.transaction(tx => insertVfReviewSnapshot(tx, { workspaceId: ws, requestId, attemptId }, {
      schemaVersion: 1, verdictRevision: revision, snapshotDigest: digest,
      items: itemIds.map(itemId => ({ ...binding, itemId, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', checkIds: ['R1'], memberCount: 1, contentRef: ref, membersRef: ref, evidenceRefs: [ref] })),
    }, digest));
    return { workspaceId: ws, projectId, roundId, requestId, attemptId, modelId };
  }

  /** An issue of the fixture's project whose first Round is `roundId`, inserted directly (not through an action). */
  async function issue(f: Pick<Fixture, 'workspaceId' | 'projectId'>, roundId: string, reporter = admin.id) {
    return defined((await sql('insert into log_lifecycle.validation_issue (workspace_id, project_id, first_round_id, title, body, reporter_actor_id) values ($1,$2,$3,$4,$4,$5) returning id', [f.workspaceId, f.projectId, roundId, 'Synthetic issue', reporter])).rows[0]).id as string;
  }

  /**
   * An issue of the same project that `viewers` cannot see: its first Round is owned by a SW version denied to them. The
   * project's own SW stays empty, so the request's Round and the project remain visible.
   */
  async function hiddenIssue(f: Fixture, viewers: Person[]) {
    const label = `v9d-${randomUUID()}`;
    const softwareId = defined((await sql('insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [f.workspaceId, f.modelId, label, toCodeKey(label), admin.id])).rows[0]).id as string;
    software.push(softwareId);
    const setSoftware = (id: string | null) => sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, id]);
    await setSoftware(softwareId);
    const roundId = defined((await sql("insert into log_lifecycle.validation_round (workspace_id, project_id, seq, stage, status, sample_set, sample_manifest_digest, created_by, updated_by, closed_by, closed_at) values ($1,$2,2,'registered','closed',$3,$4,$5,$5,$5,now()) returning id", [f.workspaceId, f.projectId, JSON.stringify(sampleSet), digest, admin.id])).rows[0]).id as string;
    await setSoftware(null);
    const issueId = await issue(f, roundId);
    for (const who of viewers) {
      await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [f.workspaceId, softwareId, who.id]);
      denied.push(who.id);
    }
    return { issueId, softwareId, roundId };
  }

  async function denyRequestRound(f: Fixture, who: Person) {
    await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'model',$2,'actor',$3,'deny',$3)", [workspaceId, f.modelId, who.id]);
    denied.push(who.id);
  }

  const linkRow = (f: Fixture, itemId: string, issueId: string, actorId = admin.id) =>
    sql('insert into log_lifecycle.vf_item_issue_link (workspace_id, request_id, item_id, issue_id, linker_actor_id) values ($1,$2,$3,$4,$5)', [f.workspaceId, f.requestId, itemId, issueId, actorId]);
  const links = async (f: Fixture) => (await sql('select item_id, issue_id, linker_actor_id from log_lifecycle.vf_item_issue_link where request_id = $1 order by item_id', [f.requestId])).rows;
  const issuesOf = async (f: Fixture) => (await sql('select id, first_round_id, title, body, reporter_actor_id from log_lifecycle.validation_issue where project_id = $1 order by created_at', [f.projectId])).rows;

  const post = (name: string, input: Record<string, unknown>, headers: Headers = writer.headers, expectedVersion = UNLINKED, idempotencyKey = randomUUID()) =>
    app.inject({ method: 'POST', url: '/api/v1/menu-action', headers, payload: { action: `logLifecycle.${name}`, context: {}, input, idempotencyKey, expectedVersion } });
  async function act(name: string, input: Record<string, unknown>, headers?: Headers, expectedVersion?: string) {
    const res = await post(name, input, headers, expectedVersion);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ActionAnswer>();
  }
  const missingAnswer = { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: expect.any(String) };
  function expectMissing(res: Awaited<ReturnType<typeof post>>) {
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual(missingAnswer);
  }
  async function read<T>(endpoint: string, params: Record<string, unknown>, headers: Headers = writer.headers) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params } });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<{ outcome: string; data: T }>();
    expect(answer.outcome, res.body).toBe('ok');
    return answer.data;
  }
  async function decide(f: Fixture, itemId: string) {
    const recordedAt = new Date();
    const receipt = { decisionId: randomUUID(), requestId: f.requestId, itemId, verdictRevision: revision, decisionDigest: digest, decisionVersion: 1, recordedAt: recordedAt.toISOString() };
    await migrate.db.transaction(tx => insertVfDecision(tx, {
      ...binding, ...receipt, workspaceId: f.workspaceId, actorId: writer.id, choice: 'confirm', reason: 'synthetic decision', recordedAt, previousDecisionId: null, receipt,
    }));
  }

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    const externalId = `${tag}-admin`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel: 'admin' });
    actors.push(id);
    admin = { id, headers: {} };
    writer = await person(['lifecycle.issue.contribute', 'lifecycle.item.decide']);
    linker = await person(['lifecycle.issue.link']);
  }, 60_000);

  beforeEach(async () => {
    await sql('delete from core.rate_limits where key = any($1)', [actors.map(id => `${workspaceId}:${id}`)]);
  });

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        // Fixture rows only; the append-only triggers are disabled inside this one transaction.
        await client.query('begin');
        await client.query('alter table log_lifecycle.vf_item_issue_link disable trigger vf_item_issue_link_append_only');
        await client.query('delete from log_lifecycle.vf_item_issue_link where request_id = any($1)', [requests]);
        await client.query('alter table log_lifecycle.vf_item_issue_link enable trigger vf_item_issue_link_append_only');
        const issueIds = (await client.query('select id from log_lifecycle.validation_issue where project_id = any($1)', [projects])).rows.map(r => r.id as string);
        for (const table of ISSUE_TABLES) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issueIds]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        for (const table of ['vf_item_decision_current', 'vf_item_decision', 'vf_review_item', 'vf_review_snapshot']) {
          if (table !== 'vf_item_decision_current') await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          if (table !== 'vf_item_decision_current') await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from knowledge.object_access_rule where grantee_id = any($1) and target_id = any($2)', [denied, [...software, ...models]]);
      await sql('delete from log_lifecycle.execution_attempt where request_id = any($1)', [requests]);
      await sql('delete from log_lifecycle.execution_request where id = any($1)', [requests]);
      await sql('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.software_version where id = any($1)', [software]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [models]);
      await sql('delete from knowledge.vendor where id = any($1)', [vendors]);
      await sql('delete from core.idempotency_keys where actor_id = any($1)', [actors]);
      await sql('delete from core.sessions where actor_id = any($1)', [actors]);
      await sql('delete from permission.permission_grants where actor_id = any($1)', [actors]);
      await sql('delete from core.api_tokens where id = any($1)', [tokens]);
      await sql('delete from core.audit_log where actor_id = any($1) or subject_id = any($2)', [actors, tokens]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  }, 30_000);

  it('creates one issue in the request Round and one link with audit; a second create or link answers conflict with its id', async () => {
    const f = await fixture(['item-1', 'item-2']);
    const created = await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: '  VF discussion  ' });
    expect(created).toMatchObject({ outcome: 'ok', data: { issueId: expect.any(String) }, replayed: false });
    const { issueId } = created.data as { issueId: string };
    expect(created).toEqual({
      outcome: 'ok', data: { issueId }, version: issueId,
      fieldErrors: [], replayed: false, correlationId: expect.any(String),
    });
    expect(created.version).toBe(issueId);
    expect(await issuesOf(f)).toEqual([{ id: issueId, first_round_id: f.roundId, title: 'VF discussion', body: 'VF discussion', reporter_actor_id: writer.id }]);
    expect(await links(f)).toEqual([{ item_id: 'item-1', issue_id: issueId, linker_actor_id: writer.id }]);
    expect((await sql('select event_type, actor_id, detail from core.audit_log where subject_id = $1 order by event_type', [issueId])).rows).toEqual([
      { event_type: 'lifecycle.validation_issue.created', actor_id: writer.id, detail: { projectId: f.projectId, firstRoundId: f.roundId } },
      { event_type: 'lifecycle.validation_issue.vf_item_linked', actor_id: writer.id, detail: { requestId: f.requestId, itemId: 'item-1' } },
    ]);

    const other = await issue(f, f.roundId);
    for (const [name, input, headers] of [
      ['vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Again' }, writer.headers],
      ['vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: other }, linker.headers],
    ] as const) {
      expect(await act(name, input, headers)).toMatchObject({ outcome: 'conflict', version: issueId, data: null });
    }
    // A re-send with the version the conflict returned is refused as invalid, never a 500, and changes nothing.
    for (const [name, input, headers] of [
      ['vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Again' }, writer.headers],
      ['vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: other }, linker.headers],
    ] as const) {
      expect(await act(name, input, headers, issueId)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedVersion'], code: 'already_linked' }], data: null });
    }
    expect((await issuesOf(f)).map(r => r.id)).toEqual([issueId, other]);
    expect(await links(f)).toEqual([{ item_id: 'item-1', issue_id: issueId, linker_actor_id: writer.id }]);

    const withBody = await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-2', title: 'Second', body: 'Synthetic details' });
    expect(withBody.outcome).toBe('ok');
    expect((await issuesOf(f)).at(-1)).toMatchObject({ title: 'Second', body: 'Synthetic details' });
  });

  it('links a visible issue of the same project, and a link to a hidden issue conflicts without its id', async () => {
    const f = await fixture(['item-1', 'item-2']);
    const target = await issue(f, f.roundId);
    const linked = await act('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: target }, linker.headers);
    expect(linked).toMatchObject({ outcome: 'ok', data: { issueId: target }, version: target });
    expect(linked).toEqual({
      outcome: 'ok', data: { issueId: target }, version: target,
      fieldErrors: [], replayed: false, correlationId: expect.any(String),
    });
    expect(await links(f)).toEqual([{ item_id: 'item-1', issue_id: target, linker_actor_id: linker.id }]);
    expect((await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.validation_issue.vf_item_linked'", [target])).rows)
      .toEqual([{ detail: { requestId: f.requestId, itemId: 'item-1' } }]);

    const { issueId: hidden } = await hiddenIssue(f, [writer]);
    await linkRow(f, 'item-2', hidden);
    const hiddenConflict = await post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-2', title: 'Hidden' });
    expect(hiddenConflict.statusCode, hiddenConflict.body).toBe(200);
    expect(hiddenConflict.json<ActionAnswer>()).toMatchObject({ outcome: 'conflict', version: 'linked', data: null });
    expect(hiddenConflict.body).not.toContain(hidden);
  });

  it('ends two concurrent creates with one issue, one link and one conflict', async () => {
    const f = await fixture();
    const input = { requestId: f.requestId, itemId: 'item-1', title: 'Race' };
    const answers = await Promise.all([act('vfItemCreateIssue', input), act('vfItemCreateIssue', input)]);
    expect(answers.map(a => a.outcome).sort()).toEqual(['conflict', 'ok']);
    const won = defined(answers.find(a => a.outcome === 'ok'));
    expect(answers.find(a => a.outcome === 'conflict')?.version).toBe((won.data as { issueId: string }).issueId);
    expect(await issuesOf(f)).toHaveLength(1);
    expect(await links(f)).toHaveLength(1);
  });

  it('refuses another project, another workspace, a hidden issue and an unknown item with the answer of a missing target', async () => {
    const f = await fixture(['item-1', 'item-2']);
    const elsewhere = await fixture();
    const foreignProject = await issue(elsewhere, elsewhere.roundId);
    const second = await seedSecondWorkspace(migrate);
    const foreign = await fixture(['item-1'], second.workspaceId, second.adminActorId);
    const foreignWorkspace = await issue(foreign, foreign.roundId, second.adminActorId);
    const { issueId: hidden } = await hiddenIssue(f, [linker, writer]);
    for (const issueId of [randomUUID(), foreignProject, foreignWorkspace, hidden]) {
      expectMissing(await post('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId }, linker.headers));
    }
    expectMissing(await post('vfItemLinkIssue', { requestId: f.requestId, itemId: 'no-such-item', issueId: hidden }, linker.headers));
    // A hidden issue is concealed even without the link right.
    expectMissing(await post('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: hidden }, writer.headers));
    expectMissing(await post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'no-such-item', title: 'x' }, writer.headers));
    expectMissing(await post('vfItemCreateIssue', { requestId: foreign.requestId, itemId: 'item-1', title: 'x' }, writer.headers));
    expect(await links(f)).toEqual([]);
    expect(await issuesOf(f)).toHaveLength(1);
    expect(await issueAudits(f)).toEqual([]);
    // Positive pair: a linker who may see that issue links it, so the refusal above is the visibility, not the id.
    const seeing = await person(['lifecycle.issue.link']);
    expect((await act('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-2', issueId: hidden }, seeing.headers)).outcome).toBe('ok');
    expect(await links(f)).toEqual([{ item_id: 'item-2', issue_id: hidden, linker_actor_id: seeing.id }]);
    expect(await links(foreign)).toEqual([]);
  });

  it('needs lifecycle.issue.contribute to create and lifecycle.issue.link to link, and refuses tokens', async () => {
    const f = await fixture();
    const target = await issue(f, f.roundId);
    const create = { requestId: f.requestId, itemId: 'item-1', title: 'Rights' };
    const link = { requestId: f.requestId, itemId: 'item-1', issueId: target };
    expect((await act('vfItemCreateIssue', create, linker.headers)).outcome).toBe('forbidden');
    expect((await act('vfItemLinkIssue', link, writer.headers)).outcome).toBe('forbidden');
    const issued = await app.inject({ method: 'POST', url: '/api-tokens', headers: writer.headers, payload: { name: `${tag}-token`, scopes: ['workspace.read'] } });
    expect(issued.statusCode, issued.body).toBe(201);
    const { token, item } = issued.json<{ token: string; item: { id: string } }>();
    tokens.push(item.id);
    expect((await act('vfItemCreateIssue', create, { authorization: `Bearer ${token}` })).outcome).toBe('forbidden');
    // A token is refused before any statement, so it never learns whether a target exists.
    expect((await act('vfItemCreateIssue', { ...create, itemId: 'no-such-item' }, { authorization: `Bearer ${token}` })).outcome).toBe('forbidden');
    expect((await act('vfItemLinkIssue', link, { authorization: `Bearer ${token}` })).outcome).toBe('forbidden');
    expect(await issuesOf(f)).toHaveLength(1);
    expect(await links(f)).toEqual([]);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s rolls back when its capability is lost at final judgment', async name => {
    const f = await fixture();
    const capability = name === 'vfItemCreateIssue' ? 'lifecycle.issue.contribute' : 'lifecycle.issue.link';
    const who = await person([capability]);
    const fields = name === 'vfItemCreateIssue' ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) };
    const before = await issuesOf(f);
    const key = randomUUID();

    // The actor FK on the issue or link row makes the write wait after the version check.
    await whileVfLockHeld(migrate.pool, ['select id from core.actors where id = $1 for update', [who.id]], async lock => {
      const pending = Promise.resolve(post(name, { requestId: f.requestId, itemId: 'item-1', ...fields }, who.headers, UNLINKED, key));
      try {
        await lock.waitForBlocked(1);
        await sql('delete from permission.permission_grants where actor_id = $1 and capability = $2', [who.id, capability]);
      } finally {
        await lock.release();
      }
      const res = await pending;
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    });
    expect(await issuesOf(f)).toEqual(before);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
    expect((await sql('select 1 from core.idempotency_keys where actor_id = $1', [who.id])).rows).toEqual([]);
  });

  it('reports the link state and fills validationIssueId in vfReviewItems, vfDefects and vfMyQueue only while the viewer can see the issue', async () => {
    const f = await fixture(['d-hidden', 'd-shown', 'p-hidden', 'p-none', 'p-shown']);
    const shown = await issue(f, f.roundId);
    const { issueId: hidden, softwareId } = await hiddenIssue(f, []);
    for (const [itemId, issueId] of [['d-shown', shown], ['d-hidden', hidden], ['p-shown', shown], ['p-hidden', hidden]] as const) await linkRow(f, itemId, issueId);
    await decide(f, 'd-shown');
    await decide(f, 'd-hidden');

    // #3809 e: each row carries `[issueLink, validationIssueId]`; a hidden link is told apart from no link, never by its id.
    const state = (row: Row | null | undefined) => row && [row.issueLink, row.validationIssueId];
    const byItem = (rows: Row[]) => Object.fromEntries(rows.filter(r => r.requestId === f.requestId).map(r => [r.itemId, state(r)]));
    const params = { roundId: f.roundId, requestId: f.requestId, attemptId: f.attemptId };
    const observe = async () => {
      const review = await read<{ rows: Row[]; selected: Row | null }>('vfReviewItems', { ...params, itemId: 'p-hidden' });
      const selectedShown = await read<{ selected: Row | null }>('vfReviewItems', { ...params, itemId: 'd-shown' });
      const defects = await read<{ rows: Row[] }>('vfDefects', { limit: 100 });
      const mine = await read<{ rows: Row[] }>('vfMyQueue', { limit: 100 });
      return {
        review: byItem(review.rows), selected: [state(review.selected), state(selectedShown.selected)],
        defects: byItem(defects.rows), mine: byItem(mine.rows),
      };
    };
    // Positive pair first: the viewer sees both links before the SW is denied to them.
    const visible = (id: string) => ['visible', id];
    const none = ['none', null];
    const hiddenState = ['hidden', null];
    expect(await observe()).toEqual({
      review: { 'd-hidden': visible(hidden), 'd-shown': visible(shown), 'p-hidden': visible(hidden), 'p-none': none, 'p-shown': visible(shown) },
      selected: [visible(hidden), visible(shown)],
      defects: { 'd-hidden': visible(hidden), 'd-shown': visible(shown) },
      mine: { 'p-hidden': visible(hidden), 'p-none': none, 'p-shown': visible(shown) },
    });
    await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, writer.id]);
    denied.push(writer.id);
    const after = await observe();
    expect(after).toEqual({
      review: { 'd-hidden': hiddenState, 'd-shown': visible(shown), 'p-hidden': hiddenState, 'p-none': none, 'p-shown': visible(shown) },
      selected: [hiddenState, visible(shown)],
      defects: { 'd-hidden': hiddenState, 'd-shown': visible(shown) },
      mine: { 'p-hidden': hiddenState, 'p-none': none, 'p-shown': visible(shown) },
    });
    expect(JSON.stringify(after)).not.toContain(hidden);
  });

  it('answers forbidden, not missing, when the item and its Round are visible but the project is not (#3809 e)', async () => {
    const f = await fixture(['item-1', 'item-2']);
    const target = await issue(f, f.roundId);
    // The project's current SW is denied, so the project is hidden while the Round (owned without SW) stays visible.
    const label = `v9e-${randomUUID()}`;
    const softwareId = defined((await sql('insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [f.workspaceId, f.modelId, label, toCodeKey(label), admin.id])).rows[0]).id as string;
    software.push(softwareId);
    await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    const blind = await person(['lifecycle.issue.contribute', 'lifecycle.issue.link']);
    await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, blind.id]);
    denied.push(blind.id);

    expect(await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Blind' }, blind.headers)).toMatchObject({ outcome: 'forbidden', data: null });
    expect(await act('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: target }, blind.headers)).toMatchObject({ outcome: 'forbidden', data: null });
    expect(await act('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId: randomUUID() }, blind.headers)).toMatchObject({ outcome: 'forbidden', data: null });
    // A missing item is still missing for the same actor.
    const missingItem = await post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'no-such-item', title: 'Blind' }, blind.headers);
    expectMissing(missingItem);
    expect(await issuesOf(f)).toHaveLength(1);
    expect(await links(f)).toEqual([]);
    // Positive pair: an actor who may see the project creates on the other item of the same request.
    expect((await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-2', title: 'Seen' })).outcome).toBe('ok');
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s refuses a replay when the project becomes hidden after authorization', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const { softwareId } = await hiddenIssue(f, [who]);
    const input = { requestId: f.requestId, itemId: 'item-1', ...(name === 'vfItemCreateIssue'
      ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) }) };
    const key = randomUUID();
    const replay = () => post(name, input, who.headers, UNLINKED, key);
    expect((await replay()).json()).toMatchObject({ outcome: 'ok' });

    afterMatchedLookup.set(key, async () => {
      await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    });
    try {
      const answer = await replay();
      expect(answer.json()).toMatchObject({ outcome: 'forbidden', data: null, replayed: false });
      expect(answer.body).not.toContain('"issueId"');
    } finally {
      afterMatchedLookup.delete(key);
    }
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s rechecks project replay visibility after the project lock wait', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const { softwareId } = await hiddenIssue(f, []);
    await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    const input = { requestId: f.requestId, itemId: 'item-1', ...(name === 'vfItemCreateIssue'
      ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) }) };
    const key = randomUUID();
    const replay = () => post(name, input, who.headers, UNLINKED, key);
    expect((await replay()).json()).toMatchObject({ outcome: 'ok' });

    denied.push(who.id);
    await whileVfLockHeld(migrate.pool, ['select id from log_lifecycle.development_project where id = $1 for update', [f.projectId]], async lock => {
      const pending = Promise.resolve(replay());
      try {
        await lock.waitForBlocked(1);
        await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, who.id]);
      } finally {
        await lock.release();
      }
      expect((await pending).json()).toMatchObject({ outcome: 'forbidden', data: null, replayed: false });
    });
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s rechecks project visibility after the project lock wait', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const { softwareId } = await hiddenIssue(f, []);
    await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    const input = { requestId: f.requestId, itemId: 'item-1', ...(name === 'vfItemCreateIssue'
      ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) }) };
    const before = await issuesOf(f);

    denied.push(who.id);
    await whileVfLockHeld(migrate.pool, ['select id from log_lifecycle.development_project where id = $1 for update', [f.projectId]], async lock => {
      const pending = Promise.resolve(post(name, input, who.headers));
      try {
        await lock.waitForBlocked(1);
        await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, who.id]);
      } finally {
        await lock.release();
      }
      const answer = await pending;
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    });
    expect(await issuesOf(f)).toEqual(before);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s rechecks project visibility after the Round lock wait', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const { softwareId } = await hiddenIssue(f, []);
    // The project now uses this SW, while the request and the link candidate keep the original Round's ownership.
    await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    const input = { requestId: f.requestId, itemId: 'item-1', ...(name === 'vfItemCreateIssue'
      ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) }) };
    const before = await issuesOf(f);
    const key = randomUUID();
    denied.push(who.id);
    const response = await afterLockWait(migrate.pool,
      ['select id from log_lifecycle.validation_round where id = $1 for update', [f.roundId]],
      () => Promise.resolve(post(name, input, who.headers, UNLINKED, key)),
      () => sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, who.id]));

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    const review = await read<{ selected: Row | null }>('vfReviewItems', {
      roundId: f.roundId, requestId: f.requestId, attemptId: f.attemptId, itemId: 'item-1',
    }, who.headers);
    expect(review.selected).toMatchObject({ itemId: 'item-1', issueLink: 'none', validationIssueId: null });
    expect(await issuesOf(f)).toEqual(before);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
    expect((await sql('select 1 from core.idempotency_keys where actor_id = $1 and key = $2', [who.id, key])).rows).toEqual([]);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s preserves the missing-item answer for a mismatched key', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const original = name === 'vfItemCreateIssue' ? { title: 'First' } : { issueId: await issue(f, f.roundId) };
    const changed = name === 'vfItemCreateIssue' ? { title: 'Second' } : { issueId: await issue(f, f.roundId) };
    const input = { requestId: f.requestId, itemId: 'item-1' };
    const key = randomUUID();
    const retry = (fields: Record<string, unknown>) => post(name, { ...input, ...fields }, who.headers, UNLINKED, key);
    const saved = (await retry(original)).json<ActionAnswer>();
    expect(saved.outcome).toBe('ok');
    await migrate.db.transaction(async tx => {
      await tx.execute(statement`alter table log_lifecycle.vf_review_item disable trigger vf_review_item_append_only`);
      await tx.execute(statement`delete from log_lifecycle.vf_review_item where request_id = ${f.requestId}`);
      await tx.execute(statement`alter table log_lifecycle.vf_review_item enable trigger vf_review_item_append_only`);
    });
    expect((await retry(original)).json()).toMatchObject({ outcome: 'ok', data: saved.data, replayed: true });
    const mismatch = await retry(changed);
    expectMissing(mismatch);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('VF changed-key input preserves target and visibility judgment (%s)', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const { softwareId } = await hiddenIssue(f, [who]);
    const original = name === 'vfItemCreateIssue' ? { title: 'First' } : { issueId: await issue(f, f.roundId) };
    const changed = name === 'vfItemCreateIssue' ? { title: 'Second' } : { issueId: await issue(f, f.roundId) };
    const key = randomUUID();
    const retry = (fields: Record<string, unknown>) => post(name, { requestId: f.requestId, itemId: 'item-1', ...fields }, who.headers, UNLINKED, key);
    expect((await retry(original)).json()).toMatchObject({ outcome: 'ok' });
    const before = { links: await links(f), issues: await issuesOf(f), audit: await issueAudits(f) };
    const visible = await retry(changed);
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json()).toMatchObject({ outcome: 'error', data: null, version: null, message: 'idempotency_key_reuse' });
    expectMissing(await retry({ ...changed, itemId: 'absent' }));
    afterMismatchedLookup.set(key, async () => {
      await sql('update log_lifecycle.development_project set software_id = $2, row_version = row_version + 1 where id = $1', [f.projectId, softwareId]);
    });
    try {
      const hidden = await retry(changed);
      expect(hidden.statusCode, hidden.body).toBe(200);
      expect(hidden.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    } finally {
      afterMismatchedLookup.delete(key);
    }
    expect(await links(f)).toEqual(before.links);
    expect(await issuesOf(f)).toEqual(before.issues);
    expect(await issueAudits(f)).toEqual(before.audit);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('both VF writes refuse a missing request or current item (%s)', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const fields = name === 'vfItemCreateIssue' ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) };
    const before = await issuesOf(f);
    expectMissing(await post(name, { requestId: randomUUID(), itemId: 'item-1', ...fields }, who.headers));
    expectMissing(await post(name, { requestId: f.requestId, itemId: 'absent', ...fields }, who.headers));
    await denyRequestRound(f, who);
    expectMissing(await post(name, { requestId: f.requestId, itemId: 'item-1', ...fields }, who.headers));
    expect(await issuesOf(f)).toEqual(before);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('VF currentVersion miss still rechecks actor authority (%s)', async name => {
    const f = await fixture();
    const capability = name === 'vfItemCreateIssue' ? 'lifecycle.issue.contribute' : 'lifecycle.issue.link';
    const who = await person([capability]);
    const fields = name === 'vfItemCreateIssue' ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) };
    const input = { requestId: f.requestId, itemId: 'absent', ...fields };
    const before = await issuesOf(f);
    expectMissing(await post(name, input, who.headers));
    const key = randomUUID();
    afterMissedLookup.set(key, async () => {
      await migrate.db.transaction(async tx => {
        await tx.execute(statement`delete from core.sessions where actor_id = ${who.id}`);
        await tx.execute(statement`delete from permission.permission_grants where actor_id = ${who.id}`);
        await tx.execute(statement`delete from core.actors where id = ${who.id}`);
      });
    });
    try {
      const res = await post(name, input, who.headers, UNLINKED, key);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
    } finally {
      afterMissedLookup.delete(key);
    }
    expect(await issuesOf(f)).toEqual(before);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('%s refuses a replay when the request Round becomes hidden after authorization', async name => {
    const f = await fixture();
    const who = name === 'vfItemCreateIssue' ? writer : linker;
    const fields = name === 'vfItemCreateIssue' ? { title: 'Synthetic issue' } : { issueId: await issue(f, f.roundId) };
    const key = randomUUID();
    const retry = () => post(name, { requestId: f.requestId, itemId: 'item-1', ...fields }, who.headers, UNLINKED, key);
    expect((await retry()).json()).toMatchObject({ outcome: 'ok' });
    afterMatchedLookup.set(key, () => denyRequestRound(f, who));
    try {
      expectMissing(await retry());
    } finally {
      afterMatchedLookup.delete(key);
    }
  });

  it('refuses a replay when the linked issue becomes hidden after authorization', async () => {
    const f = await fixture();
    const { issueId, softwareId } = await hiddenIssue(f, []);
    const key = randomUUID();
    const replay = () => post('vfItemLinkIssue', { requestId: f.requestId, itemId: 'item-1', issueId }, linker.headers, UNLINKED, key);
    expect((await replay()).json()).toMatchObject({ outcome: 'ok' });
    denied.push(linker.id);
    afterMatchedLookup.set(key, async () => {
      await sql("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by) values ($1,'software',$2,'actor',$3,'deny',$3)", [workspaceId, softwareId, linker.id]);
    });
    try {
      expect((await replay()).json()).toMatchObject({ outcome: 'not_found', data: null, replayed: false });
    } finally {
      afterMatchedLookup.delete(key);
    }
  });

  it('refuses a create replay when the saved issue becomes hidden after authorization', async () => {
    const f = await fixture();
    const { roundId } = await hiddenIssue(f, [writer]);
    const key = randomUUID();
    const replay = () => post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Synthetic issue' }, writer.headers, UNLINKED, key);
    const saved = (await replay()).json<{ outcome: string; data: { issueId: string } }>();
    expect(saved.outcome).toBe('ok');
    // Keep the request visible while giving the receipt issue a hidden owner in this fixture.
    afterMatchedLookup.set(key, () => migrate.db.transaction(async tx => {
      await tx.execute(statement`alter table log_lifecycle.validation_issue disable trigger validation_issue_append_only`);
      await tx.execute(statement`update log_lifecycle.validation_issue set first_round_id = ${roundId} where id = ${saved.data.issueId}`);
      await tx.execute(statement`alter table log_lifecycle.validation_issue enable trigger validation_issue_append_only`);
    }));
    try {
      const answer = await replay();
      expect(answer.json()).toMatchObject({ outcome: 'not_found', data: null, replayed: false });
      expect(answer.body).not.toContain(saved.data.issueId);
    } finally {
      afterMatchedLookup.delete(key);
    }
  });

  it('replays a visible issue after the linked item leaves the current snapshot', async () => {
    const f = await fixture();
    const key = randomUUID();
    const replay = () => post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Synthetic issue' }, writer.headers, UNLINKED, key);
    const saved = (await replay()).json<ActionAnswer>();
    expect(saved.outcome).toBe('ok');
    await migrate.db.transaction(async tx => {
      await tx.execute(statement`alter table log_lifecycle.vf_review_item disable trigger vf_review_item_append_only`);
      await tx.execute(statement`delete from log_lifecycle.vf_review_item where request_id = ${f.requestId}`);
      await tx.execute(statement`alter table log_lifecycle.vf_review_item enable trigger vf_review_item_append_only`);
    });
    expect((await replay()).json()).toMatchObject({ outcome: 'ok', data: saved.data, replayed: true });
  });

  it('refuses UPDATE and DELETE of a link, for the app role and the migration role', async () => {
    const f = await fixture();
    await linkRow(f, 'item-1', await issue(f, f.roundId));
    for (const pool of [runtime.pool, migrate.pool]) {
      await expect(pool.query("update log_lifecycle.vf_item_issue_link set item_id = 'item-2' where request_id = $1", [f.requestId])).rejects.toThrow(/permission denied|append-only/);
      await expect(pool.query('delete from log_lifecycle.vf_item_issue_link where request_id = $1', [f.requestId])).rejects.toThrow(/permission denied|append-only/);
    }
    await expect(migrate.pool.query('delete from log_lifecycle.vf_item_issue_link where request_id = $1', [f.requestId])).rejects.toThrow(/append-only/);
    expect(await links(f)).toHaveLength(1);
  });

  /** Issue and link audit rows of the fixture: the created event names the project, the link event names the request. */
  const issueAudits = async (f: Fixture) => (await sql(
    "select event_type from core.audit_log where event_type like 'lifecycle.validation_issue.%' and (detail->>'projectId' = $1 or detail->>'requestId' = $2)",
    [f.projectId, f.requestId],
  )).rows;

  it('refuses a blank or secret-looking title and writes no issue, link or audit row', async () => {
    const f = await fixture();
    for (const [title, code] of [['   ', 'required'], ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789', 'secret_detected']] as const) {
      expect(await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title })).toMatchObject({
        outcome: 'invalid', fieldErrors: [{ path: ['title'], code }], data: null,
      });
    }
    expect(await issuesOf(f)).toEqual([]);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
  });

  it('refuses malformed declared VF issue fields without writing', async () => {
    const f = await fixture();
    const target = { requestId: f.requestId, itemId: 'item-1' };
    expect(await act('vfItemCreateIssue', { ...target, title: 'Synthetic issue', body: null })).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['body'], code: 'malformed' }], data: null,
    });
    expect(await act('vfItemLinkIssue', { ...target, issueId: null }, linker.headers)).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['issueId'], code: 'malformed' }], data: null,
    });
    expect(await issuesOf(f)).toEqual([]);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
  });

  // LLC-06: the issue, its created audit, the link and the link audit are one transaction, so a failure at the link step
  // leaves none of them. A scoped trigger forces the failure after the issue row and its audit row were written.
  it.each([
    ['the link insert', 'log_lifecycle.vf_item_issue_link', (f: Fixture) => `new.request_id::text = '${f.requestId}'`],
    ['the link audit', 'core.audit_log', (f: Fixture) => `new.event_type = 'lifecycle.validation_issue.vf_item_linked' and new.detail->>'requestId' = '${f.requestId}'`],
  ] as const)('rolls back the created issue and its audit when %s fails', async (_step, table, when) => {
    const f = await fixture();
    const fn = `log_lifecycle.it3809d_fail_${randomUUID().replace(/-/g, '_')}`;
    await sql(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'it3809d forced failure'; end $$`);
    await sql(`create trigger it3809d_fail before insert on ${table} for each row when (${when(f)}) execute function ${fn}()`);
    try {
      const res = await post('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Rolled back' });
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(500);
    } finally {
      await sql(`drop trigger if exists it3809d_fail on ${table}`);
      await sql(`drop function if exists ${fn}()`);
    }
    expect(await issuesOf(f)).toEqual([]);
    expect(await links(f)).toEqual([]);
    expect(await issueAudits(f)).toEqual([]);
    // Positive pair: with the trigger gone the same create writes all four rows, so the empty result above is the rollback.
    expect((await act('vfItemCreateIssue', { requestId: f.requestId, itemId: 'item-1', title: 'Rolled back' })).outcome).toBe('ok');
    expect(await issuesOf(f)).toHaveLength(1);
    expect(await links(f)).toHaveLength(1);
    expect((await issueAudits(f)).map(r => r.event_type).sort()).toEqual(['lifecycle.validation_issue.created', 'lifecycle.validation_issue.vf_item_linked']);
  });
});
