// #3763 (3763b review C2 sibling): `validationIssueDetail` re-judges the Rounds linked through its occurrences and transition
// citations after its last await, not only the issue. A Round hidden while the read runs leaves no occurrence data behind.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createDb, type Db, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `detail-${randomUUID().slice(0, 8)}`;
const earlier = '2026-01-01 00:00:00+00';
const vendorId = randomUUID();
const modelId = randomUUID();
const projectId = randomUUID();
const roundId = randomUUID();
const linkedRoundId = randomUUID();
const linkedSoftwareId = randomUUID();
const verifiedIssueId = randomUUID();
const dismissedIssueId = randomUUID();
const duplicateIssueId = randomUUID();
const ownOccurrenceId = randomUUID();
const linkedOccurrenceId = randomUUID();
const sampleSet = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'synthetic' });

interface Detail {
  id: string;
  occurrences: { rows: { id: string; roundId: string }[] };
  lastTransition: { toState: string; occurrenceId: string | null; duplicateOfIssueId: string | null } | null;
}
type Answer = { outcome: string; data: Detail | null };

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue detail visibility (#3763)', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let authorId: string;
  let viewerId: string;
  let cookie: string;
  const query = (sql: string, values: unknown[]) => db.pool.query(sql, values);
  const restrictLinkedSoftware = (mode: 'restricted' | 'internal') =>
    query('update knowledge.software_version set access_mode=$2,row_version=row_version+1 where id=$1', [linkedSoftwareId, mode]);

  async function detail(issueId: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie },
      payload: { endpoint: 'logLifecycle.validationIssueDetail', context: {}, params: { issueId } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<Answer>();
    expect(answer.outcome, res.body).toBe('ok');
    return defined(answer.data);
  }

  // Delay delivery of a real query result so a concurrent commit lands at a known point in the read.
  async function afterQuery<T>(match: (row: Record<string, unknown>) => boolean, commit: () => Promise<unknown>, request: () => Promise<T>): Promise<T> {
    const original = db.db.execute;
    const execute = original.bind(db.db);
    db.db.execute = <Row extends Record<string, unknown>>(statement: Parameters<Db['execute']>[0]) => {
      const raw = execute<Row>(statement);
      const run = raw.execute;
      raw.execute = async () => {
        const result = await run.call(raw);
        if (result.rows.some(match)) await commit();
        return result;
      };
      return raw;
    };
    try {
      return await request();
    } finally {
      db.db.execute = original;
    }
  }

  async function insertIssue(id: string, firstRoundId: string) {
    await query("insert into log_lifecycle.validation_issue (id,workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,$4,'Observation','Description',$5)", [id, WORKSPACE, projectId, firstRoundId, authorId]);
  }
  async function insertTransition(issueId: string, seq: number, from: string, to: string, extra: { occurrenceId?: string; duplicateOfIssueId?: string } = {}) {
    await query("insert into log_lifecycle.validation_issue_transition (workspace_id,project_id,issue_id,actor_id,assignee_actor_id,seq,from_state,to_state,reason,occurrence_id,duplicate_of_issue_id,created_at) values ($1,$2,$3,$4,$4,$5,$6,$7,'Fixture transition',$8,$9,$10)",
      [WORKSPACE, projectId, issueId, authorId, seq, from, to, extra.occurrenceId ?? null, extra.duplicateOfIssueId ?? null, earlier]);
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    authorId = (await insertActorRow(db, { workspaceId: WORKSPACE, externalId: `${tag}-author`, roleLevel: 'user' })).id;
    viewerId = (await insertActorRow(db, { workspaceId: WORKSPACE, externalId: tag, roleLevel: 'user' })).id;
    cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, tag)}`;
    await query('insert into knowledge.vendor (id,workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$4)', [vendorId, WORKSPACE, tag, authorId]);
    await query('insert into knowledge.equipment_model (id,workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$4,$4,$4,$5,$5)', [modelId, WORKSPACE, vendorId, tag, authorId]);
    await query('insert into knowledge.software_version (id,workspace_id,model_id,version_label,version_key,name,created_by,updated_by) values ($1,$2,$3,$4,$4,$4,$5,$5)', [linkedSoftwareId, WORKSPACE, modelId, tag, authorId]);
    await query("insert into log_lifecycle.development_project (id,workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,$3,'new',$4,$4,$4)", [projectId, WORKSPACE, modelId, authorId]);
    await query("insert into log_lifecycle.validation_round (id,workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,$3,1,'registered','open',$4,$5,$6,$6)", [roundId, WORKSPACE, projectId, sampleSet, 'a'.repeat(64), authorId]);
    // The linked Round records the SW owner the project had when it opened; only that SW is restricted below.
    await query('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [projectId, linkedSoftwareId]);
    try {
      await query("insert into log_lifecycle.validation_round (id,workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_at,closed_by) values ($1,$2,$3,2,'registered','closed',$4,$5,$6,$6,clock_timestamp(),$6)", [linkedRoundId, WORKSPACE, projectId, sampleSet, 'a'.repeat(64), authorId]);
    } finally {
      await query('update log_lifecycle.development_project set software_id=null,row_version=row_version+1 where id=$1', [projectId]);
    }
    await insertIssue(verifiedIssueId, roundId);
    await query('insert into log_lifecycle.validation_issue_occurrence (id,workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5,$6),($7,$2,$3,$4,$8,$6)',
      [ownOccurrenceId, WORKSPACE, projectId, verifiedIssueId, roundId, authorId, linkedOccurrenceId, linkedRoundId]);
    await insertTransition(verifiedIssueId, 1, 'reported', 'investigating');
    await insertTransition(verifiedIssueId, 2, 'investigating', 'fix_requested');
    await insertTransition(verifiedIssueId, 3, 'fix_requested', 'fix_verified', { occurrenceId: linkedOccurrenceId });
    await insertIssue(duplicateIssueId, linkedRoundId);
    await insertIssue(dismissedIssueId, roundId);
    await insertTransition(dismissedIssueId, 1, 'reported', 'dismissed', { duplicateOfIssueId: duplicateIssueId });
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        for (const table of ['validation_issue_transition', 'validation_issue_occurrence', 'validation_issue_number', 'validation_issue']) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'}=any($1)`, [[verifiedIssueId, dismissedIssueId, duplicateIssueId]]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('delete from log_lifecycle.validation_round where id=any($1)', [[roundId, linkedRoundId]]);
        await client.query('delete from log_lifecycle.development_project where id=$1', [projectId]);
        await client.query('delete from knowledge.software_version where id=$1', [linkedSoftwareId]);
        await client.query('delete from knowledge.equipment_model where id=$1', [modelId]);
        await client.query('delete from knowledge.vendor where id=$1', [vendorId]);
        for (const table of ['core.audit_log', 'core.sessions', 'core.actors']) {
          await client.query(`delete from ${table} where ${table === 'core.actors' ? 'id' : 'actor_id'}=any($1)`, [[viewerId, authorId].filter(Boolean)]);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    } finally {
      await app?.close();
      await db?.close();
      await migrate.close();
    }
  });

  it('returns the same detail and Round list for hidden and missing targets', async () => {
    async function read(endpoint: string, params: Record<string, string>) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/menu-query',
        headers: { cookie },
        payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params },
      });
      expect(res.statusCode, res.body).toBe(200);
      const { outcome, data } = res.json<{ outcome: string; data: unknown }>();
      return { outcome, data };
    }

    expect(await read('validationIssueDetail', { issueId: duplicateIssueId })).toMatchObject({
      outcome: 'ok', data: { id: duplicateIssueId, state: 'reported' },
    });
    expect(await read('validationIssues', { roundId: linkedRoundId })).toMatchObject({
      outcome: 'ok', data: { rows: expect.arrayContaining([expect.objectContaining({ id: duplicateIssueId, state: 'reported' })]) },
    });
    try {
      await restrictLinkedSoftware('restricted');
      const missingDetail = await read('validationIssueDetail', { issueId: randomUUID() });
      expect(missingDetail).toEqual({ outcome: 'ok', data: null });
      expect(await read('validationIssueDetail', { issueId: duplicateIssueId })).toEqual(missingDetail);
      const missingList = await read('validationIssues', { roundId: randomUUID() });
      expect(missingList).toMatchObject({ outcome: 'ok', data: { rows: [], counts: { open: 0, closed: 0 } } });
      expect(await read('validationIssues', { roundId: linkedRoundId })).toEqual(missingList);
    } finally {
      await restrictLinkedSoftware('internal');
    }
  });

  it('drops the occurrence and masks the cited occurrence of a Round hidden after the occurrences were read', async () => {
    const before = await detail(verifiedIssueId);
    expect(before.occurrences.rows.map(row => row.id).sort()).toEqual([ownOccurrenceId, linkedOccurrenceId].sort());
    expect(before.lastTransition).toMatchObject({ toState: 'fix_verified', occurrenceId: linkedOccurrenceId });
    try {
      const after = await afterQuery(row => 'evidence' in row, () => restrictLinkedSoftware('restricted'), () => detail(verifiedIssueId));
      expect.soft(after.occurrences.rows.map(row => row.id)).toEqual([ownOccurrenceId]);
      expect(after.lastTransition).toMatchObject({ toState: 'fix_verified', occurrenceId: null });
    } finally {
      await restrictLinkedSoftware('internal');
    }
  });

  it('masks a duplicate issue whose Round is hidden after the last transition was read', async () => {
    expect((await detail(dismissedIssueId)).lastTransition).toMatchObject({ toState: 'dismissed', duplicateOfIssueId: duplicateIssueId });
    try {
      const after = await afterQuery(row => row.toState === 'dismissed', () => restrictLinkedSoftware('restricted'), () => detail(dismissedIssueId));
      expect(after).toMatchObject({ id: dismissedIssueId, lastTransition: { toState: 'dismissed', duplicateOfIssueId: null } });
    } finally {
      await restrictLinkedSoftware('internal');
    }
  });
});
