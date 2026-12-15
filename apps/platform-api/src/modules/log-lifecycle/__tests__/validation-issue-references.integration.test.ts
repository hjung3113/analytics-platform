// #3807 d: a validation issue comment cites row ranges of its issue's own data files (`references` beside the body).
// The write checks each citation (an active file of this issue, the stored hash, the shape bounds) and stores the
// citations with the comment in one transaction; the activity read returns them in order with the file's name, or
// `deleted: true` and no name once the file's deletion is recorded. Real `buildServer` over `menu-action` /
// `menu-query` against a real Postgres (throwaway DB only; app as platform_app, fixtures as platform_migrate). Needs
// migration 0160. Uploads are seeded rows (no bytes: citing never reads the file).

import { randomUUID } from 'node:crypto';

import { ATTACHMENT_PREVIEW_DELIMITERS } from '@ap/contract-schemas';
import { type RowReference, ROW_REFERENCE_LIMITS } from '@ap/contract-schemas/row-reference';
import type { ValidationIssueActivityEntry, ValidationIssueActivityPage } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `ref-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const FILE_NAME = 'evidence.tsv';
const SIZE = 64;
const ISSUE_TABLES = ['validation_issue_comment_reference', 'validation_issue_attachment_event', 'validation_issue_comment', 'validation_issue_number', 'validation_issue'];

interface Person { id: string; cookie: string; csrf: string }
interface Answer { outcome: string; data: unknown; fieldErrors?: { path: string[]; code: string }[] }
interface Reply { status: number; answer: Answer | null }
type CommentEntry = Extract<ValidationIssueActivityEntry, { kind: 'comment' }>;

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue comment row references (#3807 d)', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  let viewer: Person;
  let visible: { projectId: string; roundId: string };
  const people: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const projects: string[] = [];
  const issues: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const cookie = (who: Person) => ({ cookie: `${SESSION_COOKIE_NAME}=${who.cookie}` });
  const fieldCodes = (reply: Reply) => (reply.answer?.fieldErrors ?? []).map(e => `${e.path.join('.')}:${e.code}`);

  async function person(roleLevel: 'admin' | 'user' = 'user'): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel });
    people.push(id);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  async function act(name: string, input: Record<string, unknown>, who: Person = writer): Promise<Reply> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { ...cookie(who), 'x-csrf-token': who.csrf },
      payload: { action: `logLifecycle.${name}`, context: {}, input, idempotencyKey: randomUUID() },
    });
    return { status: res.statusCode, answer: res.statusCode === 200 ? res.json<Answer>() : null };
  }
  const comment = (issueId: string, references: unknown, extra: Record<string, unknown> = {}) =>
    act('validationIssueComment', { issueId, body: 'Synthetic comment citing rows', references, ...extra });
  const commentId = (reply: Reply) => {
    expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('ok');
    return (reply.answer?.data as { id: string }).id;
  };
  async function comments(issueId: string): Promise<CommentEntry[]> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: cookie(viewer),
      payload: { endpoint: 'logLifecycle.validationIssueActivity', context: {}, params: { issueId, categories: ['comment'] } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const page = defined(res.json<Answer>().data as ValidationIssueActivityPage | null);
    return page.rows.flatMap(row => row.kind === 'comment' ? [row] : []);
  }
  const commentCount = async (issueId: string) => Number(defined((await sql('select count(*) from log_lifecycle.validation_issue_comment where issue_id = $1', [issueId])).rows[0]).count);
  const storedReferences = async (id: string) => (await sql('select ordinal, attachment_id, sheet, row_from, row_to, delimiter from log_lifecycle.validation_issue_comment_reference where comment_id = $1 order by ordinal', [id])).rows;

  /** A hashed, still unlinked data-file upload of the writer. */
  async function upload(name = FILE_NAME, sha256 = H('c')): Promise<string> {
    const id = randomUUID();
    await sql("insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,$3,'text/plain',$4,$5,$6,'data-file')", [id, name, SIZE, `${WORKSPACE}/${id}/${name}`, writer.id, sha256]);
    attachments.push(id);
    return id;
  }
  /** An upload attached to the issue through the attach action. */
  async function attached(issueId: string, name = FILE_NAME, sha256 = H('c')): Promise<string> {
    const id = await upload(name, sha256);
    expect((await act('validationIssueAttachFiles', { issueId, attachmentIds: [id] })).answer?.outcome).toBe('ok');
    return id;
  }
  /** The admin delete's writes (#3807 h): the archived row with its erase request, then the `deleted` tombstone. */
  async function recordDeletion(issueId: string, attachmentId: string): Promise<void> {
    await sql('update voc.voc_attachments set archived_at = now(), erase_requested_at = now() where id = $1', [attachmentId]);
    await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id, issue_id, attachment_id, action, reason, actor_id) values ($1,$2,$3,'deleted','Synthetic: wrong file',$4)", [WORKSPACE, issueId, attachmentId, admin.id]);
  }
  const textRef = (attachmentId: string, rows: [number, number] = [2, 5], sha256 = H('c')): RowReference =>
    ({ attachmentId, sha256, sheet: null, rowFrom: rows[0], rowTo: rows[1], delimiter: 'tab' });

  async function seedIssue(): Promise<string> {
    const id = String(defined((await sql("insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id", [WORKSPACE, visible.projectId, visible.roundId, writer.id])).rows[0]).id);
    issues.push(id);
    return id;
  }

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    admin = await person('admin');
    writer = await person();
    viewer = await person();
    await sql("insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,'lifecycle.issue.contribute',$3)", [WORKSPACE, writer.id, admin.id]);
    const vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [WORKSPACE, `${tag}-v`, writer.id])).rows[0]).id);
    vendors.push(vendorId);
    const modelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, tag, writer.id])).rows[0]).id);
    models.push(modelId);
    const projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [WORKSPACE, modelId, writer.id])).rows[0]).id);
    projects.push(projectId);
    const sampleSet = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' });
    const roundId = String(defined((await sql("insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,1,'registered','open',$3,$4,$5,$5) returning id", [WORKSPACE, projectId, sampleSet, H('a'), writer.id])).rows[0]).id);
    visible = { projectId, roundId };
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      for (const table of ISSUE_TABLES) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issues]);
        await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from voc.voc_attachments where id = any($1)', [attachments]);
      await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await client.query('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await client.query('delete from knowledge.equipment_model where id = any($1)', [models]);
      await client.query('delete from knowledge.vendor where id = any($1)', [vendors]);
      for (const [table, column] of [['permission.permission_grants', 'actor_id'], ['core.idempotency_keys', 'actor_id'], ['core.audit_log', 'actor_id'], ['core.sessions', 'actor_id'], ['core.actors', 'id']]) {
        await client.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await app?.close();
    await db?.close();
    await migrate.close();
  });

  it('stores the references with the comment in order and the activity returns them in that order with the file name', async () => {
    const issueId = await seedIssue();
    const log = await attached(issueId, 'synthetic-run.tsv');
    const sheet = await attached(issueId, 'synthetic-book.xlsx', H('d'));
    const refs: RowReference[] = [
      textRef(log, [10, 12]),
      { attachmentId: sheet, sha256: H('d'), sheet: 'Sheet 1', rowFrom: 1, rowTo: 1, delimiter: null },
      textRef(log, [3, 3]),
    ];
    const id = commentId(await comment(issueId, refs));
    expect(await storedReferences(id)).toEqual([
      { ordinal: 1, attachment_id: log, sheet: null, row_from: 10, row_to: 12, delimiter: 'tab' },
      { ordinal: 2, attachment_id: sheet, sheet: 'Sheet 1', row_from: 1, row_to: 1, delimiter: null },
      { ordinal: 3, attachment_id: log, sheet: null, row_from: 3, row_to: 3, delimiter: 'tab' },
    ]);
    const [entry] = await comments(issueId);
    expect(entry?.references).toEqual([
      { ...refs[0], fileName: 'synthetic-run.tsv', deleted: false },
      { ...refs[1], fileName: 'synthetic-book.xlsx', deleted: false },
      { ...refs[2], fileName: 'synthetic-run.tsv', deleted: false },
    ]);
    // The audit and the menu receipt stay ids only: no file name, no row numbers.
    const { rows } = await sql("select detail from core.audit_log where event_type = 'lifecycle.validation_issue.commented' and subject_id = $1", [issueId]);
    expect(rows).toEqual([{ detail: { commentId: id, correctsCommentId: null } }]);
  });

  it('round-trips every preview delimiter through citation storage and activity', async () => {
    const issueId = await seedIssue();
    const file = await attached(issueId);
    const refs = ATTACHMENT_PREVIEW_DELIMITERS.map(delimiter => ({ ...textRef(file), delimiter }));
    const id = commentId(await comment(issueId, refs));
    expect((await storedReferences(id)).map(row => row.delimiter)).toEqual([...ATTACHMENT_PREVIEW_DELIMITERS]);
    const [entry] = await comments(issueId);
    expect(entry?.references.map(row => row.delimiter)).toEqual([...ATTACHMENT_PREVIEW_DELIMITERS]);
  });

  it('reads a comment without references as an empty list', async () => {
    const issueId = await seedIssue();
    commentId(await act('validationIssueComment', { issueId, body: 'No citation' }));
    expect((await comments(issueId)).map(c => c.references)).toEqual([[]]);
  });

  it('writes no comment when storing the references fails (one transaction)', async () => {
    const issueId = await seedIssue();
    const file = await attached(issueId);
    const fn = `log_lifecycle.it3807d_fail_${tag.replace(/-/g, '_')}`;
    await sql(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'it3807d forced reference failure'; end $$`);
    await sql(`create trigger it3807d_fail_reference before insert on log_lifecycle.validation_issue_comment_reference for each row when (new.issue_id = '${issueId}') execute function ${fn}()`);
    try {
      // The forced failure, not an input refusal: the comment passed every check before its references were stored.
      expect((await comment(issueId, [textRef(file)])).status).toBeGreaterThanOrEqual(500);
    } finally {
      await sql('drop trigger if exists it3807d_fail_reference on log_lifecycle.validation_issue_comment_reference');
      await sql(`drop function if exists ${fn}()`);
    }
    expect(await commentCount(issueId)).toBe(0);
  });

  const { perComment, rowSpan } = ROW_REFERENCE_LIMITS;
  it.each<[string, (issueId: string) => Promise<unknown>, string]>([
    ['another issue’s file', async () => [textRef(await attached(await seedIssue()))], 'references.0.attachmentId:not_found'],
    ['an unlinked upload', async () => [textRef(await upload())], 'references.0.attachmentId:not_found'],
    ['a deleted file', async (issueId) => {
      const file = await attached(issueId);
      await recordDeletion(issueId, file);
      return [textRef(file)];
    }, 'references.0.attachmentId:not_found'],
    ['an archived file', async (issueId) => {
      const file = await attached(issueId);
      await sql('update voc.voc_attachments set archived_at = now() where id = $1', [file]);
      return [textRef(file)];
    }, 'references.0.attachmentId:not_found'],
    ['an unknown file id', async () => [textRef(randomUUID())], 'references.0.attachmentId:not_found'],
    ['a wrong sha256', async (issueId) => [textRef(await attached(issueId), [1, 1], H('e'))], 'references.0.sha256:mismatch'],
    ['a sheet of 129 characters', async (issueId) => [{ ...textRef(await attached(issueId)), sheet: 'S'.repeat(129), delimiter: null }], 'references.0.sheet:too_long'],
    ['a sheet with a NUL', async (issueId) => [{ ...textRef(await attached(issueId)), sheet: 'Sheet\u00001', delimiter: null }], 'references.0.sheet:malformed'],
    ['an unknown delimiter', async (issueId) => [{ ...textRef(await attached(issueId)), delimiter: 'semicolon' }], 'references.0.delimiter:malformed'],
    ['both a sheet and a delimiter', async (issueId) => [{ ...textRef(await attached(issueId)), sheet: 'Sheet 1' }], 'references.0.delimiter:forbidden'],
    ['rowFrom > rowTo', async (issueId) => [textRef(await attached(issueId), [5, 4])], 'references.0.rowTo:before_row_from'],
    ['rowFrom 0', async (issueId) => [textRef(await attached(issueId), [0, 4])], 'references.0.rowFrom:malformed'],
    [`a span of ${rowSpan + 1} rows`, async (issueId) => [textRef(await attached(issueId), [1, rowSpan + 1])], 'references.0.rowTo:too_many_rows'],
    [`${perComment + 1} references`, async (issueId) => {
      const file = await attached(issueId);
      return Array.from({ length: perComment + 1 }, (_, i) => textRef(file, [i + 1, i + 1]));
    }, 'references:too_many'],
  ])('refuses %s with a field error and writes no comment', async (_label, references, code) => {
    const issueId = await seedIssue();
    const reply = await comment(issueId, await references(issueId));
    expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('invalid');
    expect(fieldCodes(reply)).toEqual([code]);
    expect(await commentCount(issueId)).toBe(0);
  });

  it('accepts the bounds themselves: a span of exactly the limit and the maximum number of references', async () => {
    const issueId = await seedIssue();
    const file = await attached(issueId);
    commentId(await comment(issueId, [textRef(file, [1, rowSpan])]));
    commentId(await comment(issueId, Array.from({ length: perComment }, (_, i) => textRef(file, [i + 1, i + 1]))));
    expect((await comments(issueId)).map(c => c.references.length).sort((a, b) => a - b)).toEqual([1, perComment]);
  });

  it('gives a correction comment its own references and leaves the corrected comment’s unchanged', async () => {
    const issueId = await seedIssue();
    const file = await attached(issueId);
    const original = commentId(await comment(issueId, [textRef(file, [1, 2])]));
    const correction = commentId(await comment(issueId, [textRef(file, [7, 9]), textRef(file, [20, 20])], { correctsCommentId: original }));
    const byId = new Map((await comments(issueId)).map(c => [c.id, c]));
    expect(byId.get(original)?.references.map(r => [r.rowFrom, r.rowTo])).toEqual([[1, 2]]);
    expect(byId.get(correction)).toMatchObject({ correctsCommentId: original });
    expect(byId.get(correction)?.references.map(r => [r.rowFrom, r.rowTo])).toEqual([[7, 9], [20, 20]]);
    expect(await storedReferences(original)).toHaveLength(1);
  });

  it('reads a reference to a file whose deletion is recorded as deleted, without its name', async () => {
    const issueId = await seedIssue();
    const gone = await attached(issueId, 'synthetic-wrong-upload.tsv');
    const kept = await attached(issueId);
    commentId(await comment(issueId, [textRef(gone), textRef(kept)]));
    await recordDeletion(issueId, gone);
    const [entry] = await comments(issueId);
    expect(entry?.references).toEqual([
      { ...textRef(gone), fileName: null, deleted: true },
      { ...textRef(kept), fileName: FILE_NAME, deleted: false },
    ]);
    expect(JSON.stringify(entry)).not.toContain('synthetic-wrong-upload.tsv');
  });

  it('keeps the references append-only for the app role', async () => {
    const issueId = await seedIssue();
    const id = commentId(await comment(issueId, [textRef(await attached(issueId))]));
    await expect(db.pool.query('update log_lifecycle.validation_issue_comment_reference set row_to = 9 where comment_id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    await expect(sql('delete from log_lifecycle.validation_issue_comment_reference where comment_id = $1', [id])).rejects.toMatchObject({ code: '23514' });
  });
});
