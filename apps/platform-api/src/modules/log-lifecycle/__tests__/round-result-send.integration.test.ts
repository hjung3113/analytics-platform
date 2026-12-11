import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import { toCodeKey } from '../../log-knowledge/index.js';

const workspace = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `result-send-${randomUUID()}`;
const digest = 'a'.repeat(64);
const recipient = 'Equipment team';
const action = 'logLifecycle.roundResultSend';

describe.skipIf(!workspace || !appUrl || !migrateUrl)('Round result sends', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Awaited<ReturnType<typeof person>>;
  let viewer: Awaited<ReturnType<typeof person>>;
  let vendorId: string;
  const actorIds: string[] = [];

  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);
  async function person(roleLevel: 'admin' | 'user') {
    const externalId = `${tag}-${roleLevel}`;
    const { id } = await insertActorRow(db, { workspaceId: workspace, externalId, roleLevel });
    actorIds.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const { csrfToken } = (await app.inject({
      method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie },
    })).json<{ csrfToken: string }>();
    return { id, cookie, csrfToken };
  }

  beforeAll(async () => {
    db = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    admin = await person('admin');
    viewer = await person('user');
    const { rows } = await sql(`insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
      values ($1,$2,$3,$2,$4,$4) returning id`, [workspace, tag, toCodeKey(tag), admin.id]);
    vendorId = rows[0].id as string;
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    await app?.close();
    const tables = [
      ['vf_review_snapshot', 'vf_review_snapshot_append_only', 'request_id in (select id from log_lifecycle.execution_request where requested_by_actor_id = any($1))'],
      ['gate_decision', 'gate_decision_append_only', 'actor_id = any($1)'],
      ['development_event', 'development_event_append_only', 'actor_id = any($1)'],
    ];
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      for (const [table, trigger, predicate] of tables) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${trigger}`);
        await client.query(`delete from log_lifecycle.${table} where ${predicate}`, [actorIds]);
        await client.query(`alter table log_lifecycle.${table} enable trigger ${trigger}`);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await sql(`delete from log_lifecycle.execution_attempt where request_id in
      (select id from log_lifecycle.execution_request where requested_by_actor_id = any($1))`, [actorIds]);
    for (const [table, key] of [
      ['log_lifecycle.execution_request', 'requested_by_actor_id'],
      ['log_lifecycle.validation_round', 'created_by'],
      ['log_lifecycle.development_project', 'created_by'],
      ['knowledge.software_version', 'created_by'],
      ['knowledge.equipment_model', 'created_by'],
      ['knowledge.vendor', 'created_by'],
      ['core.idempotency_keys', 'actor_id'],
      ['core.audit_log', 'actor_id'],
      ['core.sessions', 'actor_id'],
      ['core.actors', 'id'],
    ]) await sql(`delete from ${table} where ${key} = any($1)`, [actorIds]);
    await db.close();
    await migrate.close();
  });

  async function seed({ closed = false, stage = 'registered', otherRound = false, software = false } = {}) {
    const code = randomUUID();
    const { rows: [model] } = await sql(`insert into knowledge.equipment_model
      (workspace_id, vendor_id, code, code_key, name, created_by, updated_by)
      values ($1,$2,$3,$3,$3,$4,$4) returning id`, [workspace, vendorId, code, admin.id]);
    const { rows: [version] } = software ? await sql(`insert into knowledge.software_version
      (workspace_id,model_id,version_label,version_key,name,created_by,updated_by)
      values ($1,$2,'1.0','1.0','1.0',$3,$3) returning id`, [workspace, model.id, admin.id]) : { rows: [] };
    const { rows: [project] } = await sql(`insert into log_lifecycle.development_project
      (workspace_id, model_id, kind, stage, owner_actor_id, created_by, updated_by, software_id)
      values ($1,$2,'new',$3,$4,$4,$4,$5) returning id`, [workspace, model.id, stage, admin.id, version?.id ?? null]);
    async function round(seq: number, status: 'open' | 'closed') {
      const sampleSet = { sourceOwner: 'synthetic', files: [{ fileRef: 'sample.log', order: 1, sha256: digest }] };
      const { rows: [r] } = await sql(`insert into log_lifecycle.validation_round
        (workspace_id,project_id,owner_model_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_at,closed_by,owner_software_id)
        values ($1,$2,$3,$4,'registered',$5,$6,$7,$8,$8,case when $5 = 'closed' then now() end,case when $5 = 'closed' then $8::uuid end,$9) returning id`,
      [workspace, project.id, model.id, seq, status, JSON.stringify(sampleSet), digest, admin.id, version?.id ?? null]);
      return r.id as string;
    }
    const otherId = otherRound ? await round(1, 'closed') : null;
    const roundId = await round(otherRound ? 2 : 1, closed ? 'closed' : 'open');
    if (software) await sql('update log_lifecycle.development_project set software_id = null, row_version = row_version + 1 where id = $1', [project.id]);
    return { roundId, projectId: project.id as string, softwareId: version?.id as string | undefined, otherId };
  }

  async function send(roundId: string, value = recipient, key: string = randomUUID(), who = admin) {
    const res = await app.inject({
      method: 'POST', url: '/api/v1/menu-action',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrfToken },
      payload: { action, input: { roundId, recipient: value }, idempotencyKey: key, context: {} },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ outcome: string; data: { roundId: string; eventId: string } | null; replayed: boolean }>();
  }

  async function read(endpoint: string, projectId: string, who = viewer) {
    const res = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: { cookie: who.cookie },
      payload: { endpoint: `logLifecycle.${endpoint}`, params: { projectId }, context: {} },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<unknown>();
  }

  const events = async (projectId: string) => (await sql(
    'select id, seq, before, after, reason, at, actor_id from log_lifecycle.development_event where project_id = $1 and kind = $2 order by seq',
    [projectId, 'result_sent'],
  )).rows;

  it('accepts the new kind and still rejects an unknown kind as platform_app', async () => {
    const { projectId, roundId } = await seed();
    const insert = (seq: number, kind: string) => db.pool.query(`insert into log_lifecycle.development_event
      (workspace_id,project_id,seq,kind,after,actor_id) values ($1,$2,$3,$4,$5,$6)`,
    [workspace, projectId, seq, kind, { roundId, recipient, summaryRef: { attemptId: null, verdict: null, gateDecisionId: null, verdictRevision: null } }, admin.id]);
    await expect(insert(1, 'result_sent')).resolves.toMatchObject({ rowCount: 1 });
    await expect(insert(2, 'synthetic_unknown')).rejects.toMatchObject({ constraint: 'development_event_kind_check' });
  });

  it('records only the latest attempt, Gate and VF references with a recipient-free audit', async () => {
    const { roundId, projectId } = await seed();
    const { rows: [request] } = await sql(`insert into log_lifecycle.execution_request
      (workspace_id,round_id,priority,state,request_digest,requested_by_actor_id,idempotency_key,attempt_count,ended_at)
      values ($1,$2,1,'succeeded',$3,$4,$5,1,now()) returning id`, [workspace, roundId, digest, admin.id, randomUUID()]);
    const { rows } = await sql(`insert into log_lifecycle.execution_attempt
      (workspace_id,request_id,attempt_no,worker_actor_id,started_at,ended_at,outcome,rule_set_revision,input_manifest_digest,result_digest,verdict)
      values ($1,$2,1,$3,now()-interval '1 hour',now(),'succeeded','rs-1',$4,$4,'pass'),
             ($1,$2,2,$3,now(),now(),'succeeded','rs-1',$4,$4,'fail') returning id, verdict`, [workspace, request.id, admin.id, digest]);
    const latest = rows.find(row => row.verdict === 'fail');
    const { rows: [gate] } = await sql(`insert into log_lifecycle.gate_decision
      (workspace_id,round_id,from_stage,target_stage,decision,basis,reason,self_approved,actor_id)
      values ($1,$2,'registered','kickoff','rejected','{}','Synthetic Gate prose',false,$3) returning id`, [workspace, roundId, admin.id]);
    await sql(`insert into log_lifecycle.vf_review_snapshot
      (workspace_id,request_id,attempt_id,verdict_revision,snapshot_digest,payload_digest,item_count)
      values ($1,$2,$3,'revision-1',$4,$4,0)`, [workspace, request.id, latest?.id, digest]);

    const sent = await send(roundId, `  ${recipient}  `);
    expect(sent).toMatchObject({ outcome: 'ok', data: { roundId, eventId: expect.any(String) }, replayed: false });
    expect(await events(projectId)).toEqual([{
      id: sent.data?.eventId, seq: 1, before: {}, reason: null, actor_id: admin.id, at: expect.any(Date),
      after: { roundId, recipient, summaryRef: { attemptId: latest?.id, verdict: 'fail', gateDecisionId: gate.id, verdictRevision: 'revision-1' } },
    }]);
    const { rows: audit } = await sql(`select to_jsonb(a) as row from core.audit_log a
      where subject_id = $1 and event_type = 'lifecycle.round.result_sent'`, [roundId]);
    expect(audit).toMatchObject([{ row: { detail: { projectId, eventId: sent.data?.eventId } } }]);
    expect(JSON.stringify(audit)).not.toContain(recipient);
  });

  it('replays once per key and records re-sends, including on a closed Round', async () => {
    const { roundId, projectId } = await seed({ closed: true });
    const key = randomUUID();
    const first = await send(roundId, recipient, key);
    expect(first).toMatchObject({ outcome: 'ok', replayed: false });
    expect(await send(roundId, recipient, key)).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    expect(await events(projectId)).toHaveLength(1);
    const second = await send(roundId);
    expect(second).toMatchObject({ outcome: 'ok', data: { roundId } });
    expect(second.data?.eventId).not.toBe(first.data?.eventId);
    expect(await events(projectId)).toHaveLength(2);
    expect((await sql("select 1 from core.audit_log where subject_id = $1 and event_type = 'lifecycle.round.result_sent'", [roundId])).rowCount).toBe(2);
  });

  it.each([
    ['blank', '  ', 'required'],
    ['too long', 'a'.repeat(201), 'too_long'],
    ['control', 'team\nname', 'malformed'],
    ['secret', 'password=synthetic', 'secret_detected'],
  ])('rejects a %s recipient with its field error', async (_label, value, code) => {
    const { roundId } = await seed();
    expect(await send(roundId, value)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['recipient'], code }] });
  });

  it('answers forbidden for a visible Round without the management right', async () => {
    const { roundId } = await seed();
    expect(await send(roundId, recipient, randomUUID(), viewer)).toMatchObject({ outcome: 'forbidden' });
  });

  it('answers not_found for an absent Round and hides sends for a restricted Round from project history', async () => {
    const { roundId, projectId, softwareId } = await seed({ software: true });
    expect(await send(randomUUID())).toMatchObject({ outcome: 'not_found' });
    expect(await send(randomUUID(), recipient, randomUUID(), viewer)).toMatchObject({ outcome: 'not_found' });
    expect(await send(roundId)).toMatchObject({ outcome: 'ok' });
    expect(await read('projectEvents', projectId)).toMatchObject({ data: { total: 1, rows: [{ kind: 'result_sent', after: { recipient } }] } });
    await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [softwareId]);
    expect(await send(roundId, recipient, randomUUID(), viewer)).toMatchObject({ outcome: 'not_found' });
    expect(await read('projectEvents', projectId)).toMatchObject({ data: { total: 0, rows: [] } });
    expect(await read('roundWorkspace', projectId)).toMatchObject({ data: { project: { id: projectId }, rounds: [] } });
  });

  it('refuses a cancelled project', async () => {
    const { roundId, projectId } = await seed({ stage: 'cancelled', closed: true });
    expect(await send(roundId)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['roundId'], code: 'project_cancelled' }] });
    expect(await events(projectId)).toEqual([]);
  });

  it('shows the latest send to a Round viewer and leaves the other Round null', async () => {
    const { roundId, projectId, otherId } = await seed({ otherRound: true });
    expect(await read('roundWorkspace', projectId)).toMatchObject({ data: { rounds: [
      { id: roundId, resultSent: null }, { id: otherId, resultSent: null },
    ] } });
    expect(await send(roundId)).toMatchObject({ outcome: 'ok' });
    expect(await send(roundId, 'Second team')).toMatchObject({ outcome: 'ok' });
    const [, latest] = await events(projectId);
    expect(await read('roundWorkspace', projectId)).toMatchObject({ data: { rounds: [
      { id: roundId, resultSent: { at: latest.at.toISOString(), recipient: 'Second team', actorId: admin.id } },
      { id: otherId, resultSent: null },
    ] } });
  });
});
