// #3808 f: a 지식 Item comment cites row ranges of its Item's own data files (`references` beside the body). The write
// checks each citation (an active file of this Item, the stored hash, the shape bounds) and stores the citations with the
// comment in one transaction; the activity read returns them in order with the file's name, or `deleted: true` and no
// name once the file is archived. Real `buildServer` over `menu-action` / `menu-query` against a real Postgres
// (throwaway DB only; app as platform_app, fixtures as platform_migrate). Needs migration 0162. Uploads are seeded rows
// (no bytes: citing never reads the file); files join the Item through `itemAttachFiles`.

import { randomUUID } from 'node:crypto';

import { type RowReference, ROW_REFERENCE_LIMITS } from '@ap/contract-schemas/row-reference';
import type { KnowledgeItemActivityEntry, KnowledgeItemActivityPage } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { allocateItemNo } from '../repositories/item-number.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(appUrl && migrateUrl && workspace);
const tag = `ki-ref-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const FILE_NAME = 'evidence.tsv';

interface Person { id: string; cookie: string; csrf: string }
interface Answer<T = unknown> { outcome: string; data: T | null; fieldErrors?: { path: string[]; code: string }[] }
type CommentEntry = Extract<KnowledgeItemActivityEntry, { kind: 'comment' }>;

describe.skipIf(!runIntegration)('지식 Item comment row references (#3808 f)', () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let reader: Person;
  let modelId = '';
  const actors: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const fieldCodes = (answer: Answer) => (answer.fieldErrors ?? []).map((e) => `${e.path.join('.')}:${e.code}`);
  const rich = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

  async function person(level: 'admin' | 'user'): Promise<Person> {
    const externalId = `${tag}-${actors.length}`;
    const { id } = await insertActorRow(runtime, { workspaceId: workspace, externalId, roleLevel: level });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return { id, cookie, csrf: res.json<{ csrfToken: string }>().csrfToken };
  }

  async function act<T = unknown>(who: Person, action: string, input: Record<string, unknown>): Promise<{ status: number; answer: Answer<T> | null }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      payload: { action: `logKnowledge.${action}`, context: {}, input, idempotencyKey: randomUUID() },
    });
    return { status: res.statusCode, answer: res.statusCode === 200 ? res.json<Answer<T>>() : null };
  }
  const comment = (itemId: string, references: unknown, extra: Record<string, unknown> = {}) =>
    act<{ commentId: string }>(reader, 'itemComment', { id: itemId, bodyRichContent: rich('Synthetic comment citing rows'), references, ...extra });
  const commentId = (reply: { answer: Answer<{ commentId: string }> | null }) => {
    expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('ok');
    return defined(reply.answer?.data).commentId;
  };

  async function comments(itemId: string): Promise<CommentEntry[]> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: reader.cookie },
      payload: { endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId, categories: ['comment'] } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const page = defined(res.json<Answer<KnowledgeItemActivityPage>>().data);
    return page.rows.flatMap((row) => (row.kind === 'comment' ? [row] : []));
  }
  const commentCount = async (itemId: string) => Number(defined((await sql('select count(*) from knowledge.item_comment where item_id = $1', [itemId])).rows[0]).count);
  const referenceCount = async (itemId: string) => Number(defined((await sql('select count(*) from knowledge.item_comment_reference where item_id = $1', [itemId])).rows[0]).count);
  const storedReferences = async (id: string) => (await sql('select ordinal, attachment_id, sha256, sheet, row_from, row_to, delimiter from knowledge.item_comment_reference where comment_id = $1 order by ordinal', [id])).rows;

  /** A hashed, still unlinked data-file upload of the admin. */
  async function upload(name = FILE_NAME, sha256 = H('c')): Promise<string> {
    const id = randomUUID();
    await sql(
      "insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,$2,64,'text/plain',$3,$4,$5,'data-file')",
      [id, name, `${workspace}/${id}/${name}`, admin.id, sha256],
    );
    attachments.push(id);
    return id;
  }
  /** An upload joined to the Item through the attach action. */
  async function attached(itemId: string, name = FILE_NAME, sha256 = H('c')): Promise<string> {
    const id = await upload(name, sha256);
    expect((await act(admin, 'itemAttachFiles', { id: itemId, attachmentIds: [id] })).answer?.outcome).toBe('ok');
    return id;
  }
  const archive = (attachmentId: string) => sql('update voc.voc_attachments set archived_at = now() where id = $1', [attachmentId]);
  const textRef = (attachmentId: string, rows: [number, number] = [2, 5], sha256 = H('c')): RowReference =>
    ({ attachmentId, sha256, sheet: null, rowFrom: rows[0], rowTo: rows[1], delimiter: 'tab' });

  async function seedItem(): Promise<string> {
    const itemNo = await allocateItemNo(runtime.db, workspace);
    const { rows } = await sql(`
      with item as (
        insert into knowledge.knowledge_item
          (workspace_id, item_no, owner_model_id, latest_revision_no, publication_state, access_mode, created_by, updated_by)
        values ($1, $2, $3, 1, 'published', 'internal', $4, $4) returning id
      )
      insert into knowledge.knowledge_item_revision
        (workspace_id, item_id, revision_no, title, type_code, observation, published_by, published_at)
      select $1, id, 1, $5, 'anomaly', 'Original', $4, '2026-01-01T00:00:00Z' from item returning item_id as id
    `, [workspace, itemNo, modelId, admin.id, tag]);
    return String(defined(rows[0]).id);
  }

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    admin = await person('admin');
    reader = await person('user');
    const { rows } = await sql(`
      with vendor as (
        insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
        values ($1, $2, $2, $2, $3, $3) returning id
      )
      insert into knowledge.equipment_model (workspace_id, code, code_key, name, vendor_id, created_by, updated_by)
      select $1, $2, $2, $2, id, $3, $3 from vendor returning id
    `, [workspace, tag, admin.id]);
    modelId = String(defined(rows[0]).id);
  }, 60_000);

  afterAll(async () => {
    if (migrate) {
      const owned = '(select id from knowledge.knowledge_item where created_by = any($1))';
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table knowledge.item_comment_reference disable trigger item_comment_reference_append_only');
        await client.query(`delete from knowledge.item_comment_reference where item_id in ${owned}`, [actors]);
        await client.query('alter table knowledge.item_comment_reference enable trigger item_comment_reference_append_only');
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      // The correction FK is restrictive, so remove corrections before their targets.
      await sql(`delete from knowledge.item_comment where item_id in ${owned} and corrects_comment_id is not null`, [actors]);
      await sql(`delete from knowledge.item_attachment_event where item_id in ${owned}`, [actors]);
      await sql('delete from voc.voc_attachments where id = any($1)', [attachments]);
      for (const table of ['item_comment', 'knowledge_item_revision']) await sql(`delete from knowledge.${table} where item_id in ${owned}`, [actors]);
      await sql('delete from knowledge.knowledge_item where created_by = any($1)', [actors]);
      for (const table of ['equipment_model', 'vendor']) await sql(`delete from knowledge.${table} where created_by = any($1)`, [actors]);
      for (const table of ['core.idempotency_keys', 'core.audit_log', 'core.sessions']) await sql(`delete from ${table} where actor_id = any($1)`, [actors]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    }
    await app?.close();
    await runtime?.close();
    await migrate?.close();
  });

  it('stores the references with the comment in order and the activity returns them in that order with the file name', async () => {
    const itemId = await seedItem();
    const log = await attached(itemId, 'synthetic-run.tsv');
    const sheet = await attached(itemId, 'synthetic-book.xlsx', H('d'));
    const refs: RowReference[] = [
      textRef(log, [10, 12]),
      { attachmentId: sheet, sha256: H('d'), sheet: 'Sheet 1', rowFrom: 1, rowTo: 1, delimiter: null },
      textRef(log, [3, 3]),
    ];
    const id = commentId(await comment(itemId, refs));
    expect(await storedReferences(id)).toEqual([
      { ordinal: 1, attachment_id: log, sha256: H('c'), sheet: null, row_from: 10, row_to: 12, delimiter: 'tab' },
      { ordinal: 2, attachment_id: sheet, sha256: H('d'), sheet: 'Sheet 1', row_from: 1, row_to: 1, delimiter: null },
      { ordinal: 3, attachment_id: log, sha256: H('c'), sheet: null, row_from: 3, row_to: 3, delimiter: 'tab' },
    ]);
    const [entry] = await comments(itemId);
    expect(entry?.references).toEqual([
      { ...refs[0], fileName: 'synthetic-run.tsv', deleted: false },
      { ...refs[1], fileName: 'synthetic-book.xlsx', deleted: false },
      { ...refs[2], fileName: 'synthetic-run.tsv', deleted: false },
    ]);
    // The audit stays ids only: no file name, no row numbers.
    const { rows } = await sql("select detail from core.audit_log where event_type = 'knowledge.item.commented' and subject_id = $1", [itemId]);
    expect(rows).toEqual([{ detail: { commentId: id, correctsCommentId: null } }]);
  });

  it('reads a comment without references as an empty list', async () => {
    const itemId = await seedItem();
    commentId(await act<{ commentId: string }>(reader, 'itemComment', { id: itemId, bodyRichContent: rich('No citation') }));
    expect((await comments(itemId)).map((c) => c.references)).toEqual([[]]);
  });

  it('writes no comment when storing the references fails (one transaction)', async () => {
    const itemId = await seedItem();
    const file = await attached(itemId);
    const fn = `knowledge.it3808f_fail_${tag.replace(/-/g, '_')}`;
    await sql(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'it3808f forced reference failure'; end $$`);
    await sql(`create trigger it3808f_fail_reference before insert on knowledge.item_comment_reference for each row when (new.item_id = '${itemId}') execute function ${fn}()`);
    try {
      // The forced failure, not an input refusal: the comment passed every check before its references were stored.
      expect((await comment(itemId, [textRef(file)])).status).toBeGreaterThanOrEqual(500);
    } finally {
      await sql('drop trigger if exists it3808f_fail_reference on knowledge.item_comment_reference');
      await sql(`drop function if exists ${fn}()`);
    }
    expect(await commentCount(itemId)).toBe(0);
    expect(await referenceCount(itemId)).toBe(0);
  });

  const { perComment, rowSpan } = ROW_REFERENCE_LIMITS;
  it.each<[string, (itemId: string) => Promise<unknown>, string]>([
    ['another Item’s file', async () => [textRef(await attached(await seedItem()))], 'references.0.attachmentId:not_found'],
    ['an unlinked upload', async () => [textRef(await upload())], 'references.0.attachmentId:not_found'],
    ['an archived file', async (itemId) => {
      const file = await attached(itemId);
      await archive(file);
      return [textRef(file)];
    }, 'references.0.attachmentId:not_found'],
    ['an unknown file id', async () => [textRef(randomUUID())], 'references.0.attachmentId:not_found'],
    ['a wrong sha256', async (itemId) => [textRef(await attached(itemId), [1, 1], H('e'))], 'references.0.sha256:mismatch'],
    ['both a sheet and a delimiter', async (itemId) => [{ ...textRef(await attached(itemId)), sheet: 'Sheet 1' }], 'references.0.delimiter:forbidden'],
    ['neither a sheet nor a delimiter', async (itemId) => [{ ...textRef(await attached(itemId)), delimiter: null }], 'references.0.delimiter:required'],
    ['a sheet of 129 code points', async (itemId) => [{ ...textRef(await attached(itemId)), sheet: '\u{1F4C8}'.repeat(129), delimiter: null }], 'references.0.sheet:too_long'],
    ['a sheet with a control character', async (itemId) => [{ ...textRef(await attached(itemId)), sheet: 'Sheet\u001b1', delimiter: null }], 'references.0.sheet:malformed'],
    ['an unknown delimiter', async (itemId) => [{ ...textRef(await attached(itemId)), delimiter: 'semicolon' }], 'references.0.delimiter:malformed'],
    ['rowFrom > rowTo', async (itemId) => [textRef(await attached(itemId), [5, 4])], 'references.0.rowTo:before_row_from'],
    [`a span of ${rowSpan + 1} rows`, async (itemId) => [textRef(await attached(itemId), [1, rowSpan + 1])], 'references.0.rowTo:too_many_rows'],
    [`${perComment + 1} references`, async (itemId) => {
      const file = await attached(itemId);
      return Array.from({ length: perComment + 1 }, (_, i) => textRef(file, [i + 1, i + 1]));
    }, 'references:too_many'],
  ])('refuses %s with a field error and writes no comment and no citation', async (_label, references, code) => {
    const itemId = await seedItem();
    const reply = await comment(itemId, await references(itemId));
    expect(reply.answer?.outcome, JSON.stringify(reply)).toBe('invalid');
    expect(fieldCodes(defined(reply.answer))).toEqual([code]);
    expect(await commentCount(itemId)).toBe(0);
    expect(await referenceCount(itemId)).toBe(0);
  });

  it('refuses every bad citation of one comment, each on its own index, and writes nothing', async () => {
    const itemId = await seedItem();
    const file = await attached(itemId);
    const reply = await comment(itemId, [textRef(file), textRef(randomUUID()), textRef(file, [1, 1], H('e'))]);
    expect(fieldCodes(defined(reply.answer))).toEqual(['references.1.attachmentId:not_found', 'references.2.sha256:mismatch']);
    expect(await commentCount(itemId)).toBe(0);
    expect(await referenceCount(itemId)).toBe(0);
  });

  it('accepts the bounds themselves: a span of exactly the limit and the maximum number of references', async () => {
    const itemId = await seedItem();
    const file = await attached(itemId);
    commentId(await comment(itemId, [textRef(file, [1, rowSpan])]));
    commentId(await comment(itemId, Array.from({ length: perComment }, (_, i) => textRef(file, [i + 1, i + 1]))));
    expect((await comments(itemId)).map((c) => c.references.length).sort((a, b) => a - b)).toEqual([1, perComment]);
  });

  it('gives a correction comment its own references and leaves the corrected comment’s unchanged', async () => {
    const itemId = await seedItem();
    const file = await attached(itemId);
    const original = commentId(await comment(itemId, [textRef(file, [1, 2])]));
    const correction = commentId(await comment(itemId, [textRef(file, [7, 9]), textRef(file, [20, 20])], { correctsCommentId: original }));
    const byId = new Map((await comments(itemId)).map((c) => [c.id, c]));
    expect(byId.get(`comment:${original}`)?.references.map((r) => [r.rowFrom, r.rowTo])).toEqual([[1, 2]]);
    expect(byId.get(`comment:${correction}`)).toMatchObject({ correctsCommentId: original });
    expect(byId.get(`comment:${correction}`)?.references.map((r) => [r.rowFrom, r.rowTo])).toEqual([[7, 9], [20, 20]]);
    expect(await storedReferences(original)).toHaveLength(1);
  });

  it('reads a reference to a file archived after the citation as deleted, without its name', async () => {
    const itemId = await seedItem();
    const gone = await attached(itemId, 'synthetic-wrong-upload.tsv');
    const kept = await attached(itemId);
    commentId(await comment(itemId, [textRef(gone), textRef(kept)]));
    await archive(gone);
    const [entry] = await comments(itemId);
    expect(entry?.references).toEqual([
      { ...textRef(gone), fileName: null, deleted: true },
      { ...textRef(kept), fileName: FILE_NAME, deleted: false },
    ]);
    expect(JSON.stringify(entry)).not.toContain('synthetic-wrong-upload.tsv');
  });

  it('keeps the full citation payload on a correction when its file is deleted through the action', async () => {
    const itemId = await seedItem();
    const sheet = await attached(itemId, 'synthetic-book.xlsx');
    const original = commentId(await comment(itemId, undefined));
    const reference: RowReference = { ...textRef(sheet), sheet: 'Sheet 1', delimiter: null };
    const correction = commentId(await comment(itemId, [reference], { correctsCommentId: original }));
    expect((await act(admin, 'itemDeleteFile', { id: itemId, attachmentId: sheet, reason: 'Duplicate upload' })).answer?.outcome).toBe('ok');
    const [first, second] = await comments(itemId);
    expect(first).toMatchObject({ id: `comment:${original}`, correctsCommentId: null, references: [] });
    expect(second).toMatchObject({ id: `comment:${correction}`, correctsCommentId: original });
    expect(second?.references).toEqual([{ ...reference, fileName: null, deleted: true }]);
  });

  it('keeps the references append-only', async () => {
    const itemId = await seedItem();
    const id = commentId(await comment(itemId, [textRef(await attached(itemId))]));
    await expect(runtime.pool.query('update knowledge.item_comment_reference set row_to = 9 where comment_id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.pool.query('delete from knowledge.item_comment_reference where comment_id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    await expect(sql('update knowledge.item_comment_reference set row_to = 9 where comment_id = $1', [id])).rejects.toMatchObject({ code: '23514' });
    await expect(sql('delete from knowledge.item_comment_reference where comment_id = $1', [id])).rejects.toMatchObject({ code: '23514' });
  });
});
