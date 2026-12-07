import { randomUUID } from 'node:crypto';
import type { ValidationIssueActivityPage, ValidationIssueActivityParams } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createDb, type Db, type DbHandle } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { paragraphDoc } from '../../../test-support/rich-content-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `activity-${randomUUID().slice(0, 8)}`;
const tiedAt = '2026-01-02 00:00:00.123456+00';
const newestAt = '2026-01-02 00:00:00.123457+00';
const issueId = randomUUID();
const vendorId = randomUUID();
const modelId = randomUUID();
const projectId = randomUUID();
const roundId = randomUUID();
const plainId = `10000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const occurrenceId = `20000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const correctionId = `30000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const transitionId = `40000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const richId = `05000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const newId = randomUUID();
const richDoc = paragraphDoc('Formatted comment');

type Answer = { outcome: string; data: ValidationIssueActivityPage | null; message?: string };

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue activity API (#3763b)', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let authorId: string;
  let viewerId: string;
  let cookie: string;

  async function read(params: Omit<ValidationIssueActivityParams, 'issueId'> & { issueId?: string } = {}) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie },
      payload: { endpoint: 'logLifecycle.validationIssueActivity', context: {}, params: { issueId, ...params } },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }

  async function page(params?: Parameters<typeof read>[0]) {
    const answer = await read(params);
    expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
    return defined(answer.data);
  }

  // Delay delivery of a real query result so a concurrent commit lands at a known point in the read.
  async function afterQuery<T>(
    match: (row: Record<string, unknown>) => boolean,
    commit: () => Promise<unknown>,
    request: () => Promise<T>,
  ): Promise<T> {
    const original = db.db.execute;
    const execute = original.bind(db.db);
    db.db.execute = <Row extends Record<string, unknown>>(query: Parameters<Db['execute']>[0]) => {
      const raw = execute<Row>(query);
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

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    authorId = (await insertActorRow(db, { workspaceId: WORKSPACE, externalId: `${tag}-author`, roleLevel: 'user' })).id;
    viewerId = (await insertActorRow(db, { workspaceId: WORKSPACE, externalId: tag, roleLevel: 'user' })).id;
    cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, tag)}`;
    const query = (sql: string, values: unknown[]) => db.pool.query(sql, values);
    await query('insert into knowledge.vendor (id,workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$3,$3,$4,$4)', [vendorId, WORKSPACE, tag, authorId]);
    await query('insert into knowledge.equipment_model (id,workspace_id,vendor_id,code,code_key,name,created_by,updated_by) values ($1,$2,$3,$4,$4,$4,$5,$5)', [modelId, WORKSPACE, vendorId, tag, authorId]);
    await query("insert into log_lifecycle.development_project (id,workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,$3,'new',$4,$4,$4)", [projectId, WORKSPACE, modelId, authorId]);
    await query("insert into log_lifecycle.validation_round (id,workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,$3,1,'registered','open',$4,$5,$6,$6)", [roundId, WORKSPACE, projectId, JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'synthetic' }), 'a'.repeat(64), authorId]);
    await query("insert into log_lifecycle.validation_issue (id,workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,$4,'Observation','Description',$5)", [issueId, WORKSPACE, projectId, roundId, authorId]);
    await query("insert into log_lifecycle.validation_issue_comment (id,workspace_id,issue_id,author_actor_id,body,created_at) values ($1,$2,$3,$4,'Plain comment',$5)", [plainId, WORKSPACE, issueId, authorId, tiedAt]);
    await query("insert into log_lifecycle.validation_issue_occurrence (id,workspace_id,project_id,issue_id,round_id,linker_actor_id,created_at) values ($1,$2,$3,$4,$5,$6,$7)", [occurrenceId, WORKSPACE, projectId, issueId, roundId, authorId, tiedAt]);
    await query("insert into log_lifecycle.validation_issue_evidence_ref (workspace_id,occurrence_id,file_ref,line,file_sha256,linker_actor_id,created_at) values ($1,$2,'synthetic.log',1,$3,$4,$5)", [WORKSPACE, occurrenceId, 'a'.repeat(64), authorId, tiedAt]);
    await query("insert into log_lifecycle.validation_issue_event (id,workspace_id,issue_id,actor_id,kind,field,body,created_at) values ($1,$2,$3,$4,'field_corrected','title','Corrected title',$5)", [correctionId, WORKSPACE, issueId, authorId, tiedAt]);
    await query("insert into log_lifecycle.validation_issue_transition (id,workspace_id,project_id,issue_id,actor_id,assignee_actor_id,seq,from_state,to_state,created_at) values ($1,$2,$3,$4,$5,$5,1,'reported','investigating',$6)", [transitionId, WORKSPACE, projectId, issueId, authorId, tiedAt]);
    await query("insert into log_lifecycle.validation_issue_comment (id,workspace_id,issue_id,author_actor_id,body,body_rich_content,corrects_comment_id,created_at) values ($1,$2,$3,$4,'Formatted comment',$5,$6,$7)", [richId, WORKSPACE, issueId, authorId, richDoc, plainId, newestAt]);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table log_lifecycle.validation_issue_evidence_ref disable trigger validation_issue_evidence_ref_append_only');
        await client.query('delete from log_lifecycle.validation_issue_evidence_ref where occurrence_id=$1', [occurrenceId]);
        await client.query('alter table log_lifecycle.validation_issue_evidence_ref enable trigger validation_issue_evidence_ref_append_only');
        for (const table of ['validation_issue_transition', 'validation_issue_occurrence', 'validation_issue_comment', 'validation_issue_event', 'validation_issue_number', 'validation_issue']) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'}=$1`, [issueId]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('delete from log_lifecycle.validation_round where id=$1', [roundId]);
        await client.query('delete from log_lifecycle.development_project where id=$1', [projectId]);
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

  it('walks from newest to oldest with ascending rows and a cross-kind tie at the page boundary', async () => {
    const first = await page({ limit: 2 });
    expect(first.rows.map(row => [row.kind, row.id])).toEqual([['transition', transitionId], ['comment', richId]]);
    const second = await page({ limit: 2, cursor: defined(first.olderCursor) });
    expect(second.rows.map(row => [row.kind, row.id])).toEqual([['occurrence', occurrenceId], ['correction', correctionId]]);
    const third = await page({ limit: 2, cursor: defined(second.olderCursor) });
    expect(third.rows.map(row => [row.kind, row.id])).toEqual([['comment', plainId]]);
    expect(third.olderCursor).toBeUndefined();
  });

  it.each([
    { categories: ['comment'], ids: [plainId, richId] },
    { categories: ['history'], ids: [occurrenceId, correctionId, transitionId] },
    { categories: ['attachment'], ids: [] },
  ] satisfies { categories: ValidationIssueActivityParams['categories']; ids: string[] }[])('filters to $categories', async ({ categories, ids }) => {
    const result = await page({ categories });
    expect(result.rows.map(row => row.id)).toEqual(ids);
    expect(result.olderCursor).toBeUndefined();
  });

  it('binds the cursor to the same category set regardless of input order', async () => {
    const first = await page({ categories: ['history', 'comment'], limit: 1 });
    const cursor = defined(first.olderCursor);
    expect((await page({ categories: ['comment', 'history'], cursor, limit: 1 })).rows.map(row => row.id)).toEqual([transitionId]);
    expect(await read({ categories: ['history'], cursor, limit: 1 })).toMatchObject({ outcome: 'error', data: null, message: 'cursor_invalid' });
  });

  it('returns rich content and correction provenance, with empty references', async () => {
    const { rows } = await page({ categories: ['comment'] });
    expect(rows).toEqual([
      { kind: 'comment', id: plainId, at: tiedAt, actorId: authorId, body: 'Plain comment', bodyRichContent: null, correctsCommentId: null, references: [] },
      { kind: 'comment', id: richId, at: newestAt, actorId: authorId, body: 'Formatted comment', bodyRichContent: richDoc, correctsCommentId: plainId, references: [] },
    ]);
  });

  it('returns history details and counts without evidence locations', async () => {
    const { rows } = await page({ categories: ['history'] });
    expect(rows).toEqual([
      { kind: 'occurrence', id: occurrenceId, at: tiedAt, actorId: authorId, roundId, attemptId: null, ruleResultId: null, evidenceCount: 1 },
      { kind: 'correction', id: correctionId, at: tiedAt, actorId: authorId, field: 'title', body: 'Corrected title', correctsEventId: null },
      { kind: 'transition', id: transitionId, at: tiedAt, actorId: authorId, from: 'reported', to: 'investigating', reason: null, assigneeActorId: authorId, basisCommentId: null, occurrenceId: null, duplicateOfIssueId: null },
    ]);
  });

  it('returns null on an older page after model access is revoked', async () => {
    const first = await page({ limit: 1 });
    await db.pool.query("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [modelId]);
    try {
      expect(await read({ limit: 1, cursor: defined(first.olderCursor) })).toMatchObject({ outcome: 'ok', data: null });
    } finally {
      await db.pool.query("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [modelId]);
    }
  });

  it('rechecks visibility after the activity rows have been fetched', async () => {
    try {
      const answer = await afterQuery(
        row => 'entry' in row,
        () => db.pool.query("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [modelId]),
        () => read({ limit: 1 }),
      );
      expect(answer).toMatchObject({ outcome: 'ok', data: null });
    } finally {
      await db.pool.query("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [modelId]);
    }
  });

  it('keeps a post-cutoff comment out of the ongoing walk and shows it on a fresh first page', async () => {
    const first = await afterQuery(
      row => 'snapshot' in row,
      () => db.pool.query("insert into log_lifecycle.validation_issue_comment (id,workspace_id,issue_id,author_actor_id,body,created_at) values ($1,$2,$3,$4,'New comment',clock_timestamp())", [newId, WORKSPACE, issueId, authorId]),
      () => page({ limit: 1 }),
    );
    expect(first.rows.map(row => row.id)).toEqual([richId]);
    const older = await page({ limit: 1, cursor: defined(first.olderCursor) });
    expect(older.rows.map(row => row.id)).toEqual([transitionId]);
    expect((await page({ limit: 1 })).rows.map(row => row.id)).toEqual([newId]);
  });
});
