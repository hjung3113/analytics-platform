import { randomUUID } from 'node:crypto';
import type { ValidationIssueActivityPage, ValidationIssueActivityParams } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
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
// #3763h: the reads send ISO 8601 instants with offset, microseconds kept (the same instants as above).
const tiedIso = '2026-01-02T00:00:00.123456Z';
const newestIso = '2026-01-02T00:00:00.123457Z';
const isoInstant = z.string().datetime({ offset: true, precision: 6 });
// Three instants inside one millisecond: a cursor that dropped microseconds would land on or before all of them.
const [firstAt, secondAt, thirdAt] = ['2026-01-02 00:00:00.123451+00', '2026-01-02 00:00:00.123452+00', '2026-01-02 00:00:00.123453+00'];
const [firstIso, secondIso, thirdIso] = ['2026-01-02T00:00:00.123451Z', '2026-01-02T00:00:00.123452Z', '2026-01-02T00:00:00.123453Z'];
const issueId = randomUUID();
const vendorId = randomUUID();
const modelId = randomUUID();
const projectId = randomUUID();
const roundId = randomUUID();
const linkedRoundId = randomUUID();
const linkedSoftwareId = randomUUID();
const linkedOccurrenceId = randomUUID();
const raceIssueId = randomUUID();
const duplicateIssueId = randomUUID();
const tieIssueId = randomUUID();
const plainId = `10000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const occurrenceId = `20000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const correctionId = `30000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const transitionId = `40000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const richId = `05000000-0000-4000-8000-${randomUUID().slice(-12)}`;
const newId = randomUUID();
const olderIssueId = randomUUID();
const secondRoundId = randomUUID();
const newerIssueId = randomUUID();
const firstOccurrenceId = randomUUID();
const secondOccurrenceId = randomUUID();
const firstRoundCommentId = randomUUID();
const secondRoundCommentId = randomUUID();
const richDoc = paragraphDoc('Formatted comment');

type Answer = { outcome: string; data: ValidationIssueActivityPage | null; message?: string };
type Paged<Row> = { rows: Row[]; nextCursor?: string };
type Timed = { id: string; createdAt: string };
type IssueDetail = Timed & { lastTransition: Timed | null; occurrences: Paged<Timed> };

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

  /** Any validation issue read through the menu-query transport, as the screens call it. */
  async function menuRead<T>(endpoint: 'validationIssues' | 'validationIssueDetail' | 'roundDiscussion', params: Record<string, unknown>) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: { cookie }, payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params } });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<{ outcome: string; data: T | null }>();
    expect(answer.outcome, res.body).toBe('ok');
    return defined(answer.data);
  }

  async function insertIssue(id: string, firstRoundId: string) {
    await db.pool.query("insert into log_lifecycle.validation_issue (id,workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,$4,'Observation','Description',$5)", [id, WORKSPACE, projectId, firstRoundId, authorId]);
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
    // #3763h: rows a microsecond apart inside one millisecond, for each paged read. The older issue's activity is its
    // second occurrence (secondAt); the newer issue has none but its registration (thirdAt).
    for (const [id, at] of [[olderIssueId, firstAt], [newerIssueId, thirdAt]]) {
      await query("insert into log_lifecycle.validation_issue (id,workspace_id,project_id,first_round_id,title,body,reporter_actor_id,created_at) values ($1,$2,$3,$4,'Tie','Description',$5,$6)", [id, WORKSPACE, projectId, roundId, authorId, at]);
    }
    // One occurrence per issue and Round: the second one needs a second Round.
    await query("insert into log_lifecycle.validation_round (id,workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_at,closed_by) values ($1,$2,$3,3,'registered','closed',$4,$5,$6,$6,clock_timestamp(),$6)", [secondRoundId, WORKSPACE, projectId, JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'synthetic' }), 'a'.repeat(64), authorId]);
    for (const [id, round, at] of [[firstOccurrenceId, roundId, firstAt], [secondOccurrenceId, secondRoundId, secondAt]]) {
      await query('insert into log_lifecycle.validation_issue_occurrence (id,workspace_id,project_id,issue_id,round_id,linker_actor_id,created_at) values ($1,$2,$3,$4,$5,$6,$7)', [id, WORKSPACE, projectId, olderIssueId, round, authorId, at]);
    }
    for (const [id, at] of [[firstRoundCommentId, firstAt], [secondRoundCommentId, secondAt]]) {
      await query("insert into log_lifecycle.round_comment (id,workspace_id,round_id,author_actor_id,body,created_at) values ($1,$2,$3,$4,'Round note',$5)", [id, WORKSPACE, roundId, authorId, at]);
    }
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
        await client.query('alter table log_lifecycle.round_comment disable trigger round_comment_append_only');
        await client.query('delete from log_lifecycle.round_comment where round_id=$1', [roundId]);
        await client.query('alter table log_lifecycle.round_comment enable trigger round_comment_append_only');
        for (const table of ['validation_issue_transition', 'validation_issue_occurrence', 'validation_issue_comment', 'validation_issue_event', 'validation_issue_number', 'validation_issue']) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'}=any($1)`, [[issueId, raceIssueId, duplicateIssueId, tieIssueId, olderIssueId, newerIssueId]]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('delete from log_lifecycle.validation_round where id=any($1)', [[roundId, linkedRoundId, secondRoundId]]);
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

  it('exposes only public keys on a populated activity page and its projected entries', async () => {
    const result = await page({ limit: 4 });
    expect(Object.keys(result).sort()).toEqual(['olderCursor', 'rows']);
    expect(result.olderCursor).toBeTypeOf('string');
    const common = ['actorId', 'at', 'id', 'kind'];
    expect(result.rows.map(row => Object.keys(row).sort())).toEqual([
      ['attemptId', 'evidenceCount', 'roundId', 'ruleResultId'],
      ['body', 'correctsEventId', 'field'],
      ['assigneeActorId', 'basisCommentId', 'duplicateOfIssueId', 'from', 'occurrenceId', 'reason', 'to'],
      ['body', 'bodyRichContent', 'correctsCommentId', 'references'],
    ].map(keys => [...common, ...keys].sort()));
  });

  it('returns rich content and correction provenance, with empty references', async () => {
    const { rows } = await page({ categories: ['comment'] });
    expect(rows).toEqual([
      { kind: 'comment', id: plainId, at: tiedIso, actorId: authorId, body: 'Plain comment', bodyRichContent: null, correctsCommentId: null, references: [] },
      { kind: 'comment', id: richId, at: newestIso, actorId: authorId, body: 'Formatted comment', bodyRichContent: richDoc, correctsCommentId: plainId, references: [] },
    ]);
  });

  it('returns history details and counts without evidence locations', async () => {
    const { rows } = await page({ categories: ['history'] });
    expect(rows).toEqual([
      { kind: 'occurrence', id: occurrenceId, at: tiedIso, actorId: authorId, roundId, attemptId: null, ruleResultId: null, evidenceCount: 1 },
      { kind: 'correction', id: correctionId, at: tiedIso, actorId: authorId, field: 'title', body: 'Corrected title', correctsEventId: null },
      { kind: 'transition', id: transitionId, at: tiedIso, actorId: authorId, from: 'reported', to: 'investigating', reason: null, assigneeActorId: authorId, basisCommentId: null, occurrenceId: null, duplicateOfIssueId: null },
    ]);
  });

  it('sends every instant of the five reads as ISO 8601 with offset, microseconds kept (#3763h)', async () => {
    const notIso = (values: (string | undefined)[]) => values.filter(value => !isoInstant.safeParse(value).success);
    const list = await menuRead<Paged<Timed & { lastActivityAt: string }>>('validationIssues', { projectId, limit: 100 });
    expect(list.rows.find(row => row.id === olderIssueId)).toMatchObject({ createdAt: firstIso, lastActivityAt: secondIso });
    expect(list.rows.find(row => row.id === newerIssueId)).toMatchObject({ createdAt: thirdIso, lastActivityAt: thirdIso });
    expect(notIso(list.rows.flatMap(row => [row.createdAt, row.lastActivityAt]))).toEqual([]);
    const detail = await menuRead<IssueDetail>('validationIssueDetail', { issueId });
    expect(detail).toMatchObject({ lastTransition: { id: transitionId, createdAt: tiedIso }, occurrences: { rows: [{ id: occurrenceId, createdAt: tiedIso }] } });
    expect(notIso([detail.createdAt])).toEqual([]);
    const occurrences = (await menuRead<IssueDetail>('validationIssueDetail', { issueId: olderIssueId })).occurrences.rows;
    expect(occurrences.map(row => [row.id, row.createdAt])).toEqual([[firstOccurrenceId, firstIso], [secondOccurrenceId, secondIso]]);
    const discussion = await menuRead<Paged<Timed>>('roundDiscussion', { roundId });
    expect(discussion.rows.map(row => [row.id, row.createdAt])).toEqual([[firstRoundCommentId, firstIso], [secondRoundCommentId, secondIso]]);
    const activity = await page({ limit: 100 });
    expect(activity.rows.map(row => row.at)).toEqual([tiedIso, tiedIso, tiedIso, tiedIso, newestIso]);
  });

  it('continues every paged read after a row a microsecond older or newer in the same millisecond (#3763h)', async () => {
    const listed: string[] = [];
    let cursor: string | undefined;
    do {
      const next: Paged<Timed> = await menuRead('validationIssues', { projectId, limit: 1, ...(cursor ? { cursor } : {}) });
      listed.push(...next.rows.map(row => row.id));
      cursor = next.nextCursor;
    } while (cursor && listed.length <= 10);
    expect(listed.slice(-2)).toEqual([newerIssueId, olderIssueId]);
    expect(new Set(listed).size).toBe(listed.length);

    const firstDiscussion = await menuRead<Paged<Timed>>('roundDiscussion', { roundId, limit: 1 });
    const secondDiscussion = await menuRead<Paged<Timed>>('roundDiscussion', { roundId, limit: 1, cursor: defined(firstDiscussion.nextCursor) });
    expect([...firstDiscussion.rows, ...secondDiscussion.rows].map(row => row.id)).toEqual([firstRoundCommentId, secondRoundCommentId]);
    expect(secondDiscussion.nextCursor).toBeUndefined();

    const firstDetail = await menuRead<IssueDetail>('validationIssueDetail', { issueId: olderIssueId, limit: 1 });
    const secondDetail = await menuRead<IssueDetail>('validationIssueDetail', { issueId: olderIssueId, limit: 1, cursor: defined(firstDetail.occurrences.nextCursor) });
    expect([...firstDetail.occurrences.rows, ...secondDetail.occurrences.rows].map(row => row.id)).toEqual([firstOccurrenceId, secondOccurrenceId]);
    expect(secondDetail.occurrences.nextCursor).toBeUndefined();

    const newest = await page({ issueId: olderIssueId, limit: 1 });
    const older = await page({ issueId: olderIssueId, limit: 1, cursor: defined(newest.olderCursor) });
    expect([...older.rows, ...newest.rows].map(row => row.id)).toEqual([firstOccurrenceId, secondOccurrenceId]);
    expect(older.olderCursor).toBeUndefined();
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

  it('drops an occurrence and masks citations after only the linked Round loses visibility', async () => {
    const query = (sql: string, values: unknown[]) => db.pool.query(sql, values);
    await query('insert into knowledge.software_version (id,workspace_id,model_id,version_label,version_key,name,created_by,updated_by) values ($1,$2,$3,$4,$4,$4,$5,$5)', [linkedSoftwareId, WORKSPACE, modelId, tag, authorId]);
    await query('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [projectId, linkedSoftwareId]);
    try {
      await query("insert into log_lifecycle.validation_round (id,workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_at,closed_by) values ($1,$2,$3,2,'registered','closed',$4,$5,$6,$6,clock_timestamp(),$6)", [linkedRoundId, WORKSPACE, projectId, JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'synthetic' }), 'a'.repeat(64), authorId]);
    } finally {
      await query('update log_lifecycle.development_project set software_id=null,row_version=row_version+1 where id=$1', [projectId]);
    }
    await insertIssue(raceIssueId, roundId);
    await insertIssue(duplicateIssueId, linkedRoundId);
    await query("insert into log_lifecycle.validation_issue_occurrence (id,workspace_id,project_id,issue_id,round_id,linker_actor_id,created_at) values ($1,$2,$3,$4,$5,$6,$7::timestamptz + interval '1 microsecond')", [linkedOccurrenceId, WORKSPACE, projectId, raceIssueId, linkedRoundId, authorId, newestAt]);
    const basisCommentId = randomUUID();
    await query("insert into log_lifecycle.validation_issue_comment (id,workspace_id,issue_id,author_actor_id,body,created_at) values ($1,$2,$3,$4,'Review basis',$5)", [basisCommentId, WORKSPACE, raceIssueId, authorId, tiedAt]);
    const moves = [
      ['reported', 'investigating', null, null, null],
      ['investigating', 'fix_requested', null, null, null],
      ['fix_requested', 'fix_verified', linkedOccurrenceId, null, null],
      ['fix_verified', 'investigating', null, null, null],
      ['investigating', 'on_hold', null, basisCommentId, null],
      ['on_hold', 'investigating', null, null, null],
      ['investigating', 'dismissed', null, null, duplicateIssueId],
    ];
    for (const [index, [from, to, occurrence, basis, duplicate]] of moves.entries()) {
      await query("insert into log_lifecycle.validation_issue_transition (workspace_id,project_id,issue_id,actor_id,assignee_actor_id,seq,from_state,to_state,created_at,reason,occurrence_id,basis_comment_id,duplicate_of_issue_id) values ($1,$2,$3,$4,$4,$5,$6,$7,$8,'Fixture transition',$9,$10,$11)", [WORKSPACE, projectId, raceIssueId, authorId, index + 1, from, to, newestAt, occurrence, basis, duplicate]);
    }
    const oldestCorrection = randomUUID();
    const newerCorrection = randomUUID();
    await query(`insert into log_lifecycle.validation_issue_event (id,workspace_id,issue_id,actor_id,kind,field,body,created_at)
      values ($1,$3,$4,$5,'field_corrected','title','Oldest correction',$6::timestamptz - interval '2 microseconds'),
             ($2,$3,$4,$5,'field_corrected','title','Newer correction',$6::timestamptz - interval '1 microsecond')`,
    [oldestCorrection, newerCorrection, WORKSPACE, raceIssueId, authorId, tiedAt]);

    const history = { issueId: raceIssueId, categories: ['history'] } satisfies ValidationIssueActivityParams;
    const limit = moves.length + 1;
    const findTransition = (rows: ValidationIssueActivityPage['rows'], state: string) => rows.find(row => row.kind === 'transition' && row.to === state);
    const before = await page(history);
    expect(before.rows).toContainEqual(expect.objectContaining({ kind: 'occurrence', id: linkedOccurrenceId }));
    expect(findTransition(before.rows, 'fix_verified')).toMatchObject({ occurrenceId: linkedOccurrenceId });
    expect(findTransition(before.rows, 'dismissed')).toMatchObject({ duplicateOfIssueId: duplicateIssueId });
    try {
      const { rows, olderCursor } = await afterQuery(
        row => 'entry' in row,
        () => query("update knowledge.software_version set access_mode='restricted',row_version=row_version+1 where id=$1", [linkedSoftwareId]),
        () => page({ ...history, limit }),
      );
      expect.soft(rows.map(row => row.kind)).not.toContain('occurrence');
      expect.soft(findTransition(rows, 'fix_verified')).toMatchObject({ occurrenceId: null });
      expect.soft(findTransition(rows, 'dismissed')).toMatchObject({ duplicateOfIssueId: null });
      expect(findTransition(rows, 'on_hold')).toMatchObject({ basisCommentId });
      expect(rows[0]?.id).toBe(newerCorrection);
      const older = await page({ ...history, limit, cursor: defined(olderCursor) });
      expect(older.rows.map(row => row.id)).toEqual([oldestCorrection]);
      expect(older.olderCursor).toBeUndefined();
    } finally {
      await query("update knowledge.software_version set access_mode='internal',row_version=row_version+1 where id=$1", [linkedSoftwareId]);
    }
  });

  it('walks both entries when their timestamps and UUIDs match across sources', async () => {
    await insertIssue(tieIssueId, roundId);
    const sharedId = randomUUID();
    const values = [sharedId, WORKSPACE, tieIssueId, authorId, tiedAt];
    await db.pool.query("insert into log_lifecycle.validation_issue_comment (id,workspace_id,issue_id,author_actor_id,created_at,body) values ($1,$2,$3,$4,$5,'Comment')", values);
    await db.pool.query("insert into log_lifecycle.validation_issue_event (id,workspace_id,issue_id,actor_id,created_at,kind,field,body) values ($1,$2,$3,$4,$5,'field_corrected','title','Correction')", values);
    const first = await page({ issueId: tieIssueId, limit: 1 });
    expect(first.rows.map(row => [row.kind, row.id])).toEqual([['correction', sharedId]]);
    const older = await page({ issueId: tieIssueId, limit: 1, cursor: defined(first.olderCursor) });
    expect(older.rows.map(row => [row.kind, row.id])).toEqual([['comment', sharedId]]);
    expect(older.olderCursor).toBeUndefined();
  });
});
