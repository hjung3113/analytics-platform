import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { itemCommentDocuments } from '../../../../../../menus/log-dev/log-knowledge/src/mock/__tests__/item-comment-documents.js';
import { loadConfig } from '../../../config.js';
import { createDb, dbOnClient, type DbHandle } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { lockTarget, setAccessMode } from '../repositories/access-write.js';
import { allocateItemNo } from '../repositories/item-number.js';
import { publishRevise } from '../repositories/item-publish.js';
import { lockItem } from '../repositories/item-write.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(appUrl && migrateUrl && workspace);
const tag = `ki-comment-${randomUUID().slice(0, 8)}`;

interface Person { id: string; cookie: string; csrf: string }
interface Answer<T> {
  outcome: string;
  version: string | null;
  data: T | null;
  fieldErrors: { path: string[]; code: string }[];
  message?: string;
}

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'bold' }] }] }],
});
const revision = { typeCode: 'anomaly' as const, title: tag, observation: 'Rows reversed' };

describe.skipIf(!runIntegration)('knowledge Item comments and activity', () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let reader: Person;
  let otherReader: Person;
  let modelId: string;
  const actors: string[] = [];

  async function person(level: 'admin' | 'user'): Promise<Person> {
    const externalId = `${tag}-${actors.length}`;
    const { id } = await insertActorRow(runtime, { workspaceId: workspace, externalId, roleLevel: level });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return { id, cookie, csrf: res.json<{ csrfToken: string }>().csrfToken };
  }

  async function act<T = unknown>(who: Person, action: string, input: Record<string, unknown>, expectedVersion?: string, idempotencyKey = randomUUID()): Promise<Answer<T>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      payload: { action: `logKnowledge.${action}`, context: {}, input, expectedVersion, idempotencyKey },
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json<Answer<T>>();
    return answer;
  }

  async function read<T>(who: Person, endpoint: string, params: Record<string, unknown>): Promise<Answer<T>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: who.cookie },
      payload: { endpoint: `logKnowledge.${endpoint}`, context: {}, params },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  async function seedItem(options: { archived?: boolean; restricted?: boolean } = {}): Promise<string> {
    const itemNo = await allocateItemNo(runtime.db, workspace);
    const { rows } = await migrate.pool.query<{ id: string }>(`
      with item as (
        insert into knowledge.knowledge_item
          (workspace_id, item_no, owner_model_id, latest_revision_no, publication_state, access_mode, created_by, updated_by)
        values ($1, $2, $3, 1, $4, $5, $6, $6) returning id
      )
      insert into knowledge.knowledge_item_revision
        (workspace_id, item_id, revision_no, title, type_code, observation, published_by, published_at)
      select $1, id, 1, $7, 'anomaly', 'Original', $6, '2026-01-01T00:00:00Z' from item returning item_id as id
    `, [workspace, itemNo, modelId, options.archived ? 'archived' : 'published', options.restricted ? 'restricted' : 'internal', admin.id, tag]);
    return defined(rows[0]).id;
  }

  const comment = (id: string, who = reader, correctsCommentId?: string) =>
    act<{ commentId: string }>(who, 'itemComment', { id, bodyRichContent: rich('  Evidence on rows 42–44  '), correctsCommentId });
  const assess = (id: string, dimension: string, newState: string, version: string) =>
    act(admin, 'itemAssess', { id, dimension, newState, rationale: 'Reviewed rows' }, version);
  const activity = (itemId: string, params: Record<string, unknown> = {}, who = reader) =>
    read<{ rows: { id: string; kind: string; actorId: string }[]; olderCursor?: string }>(who, 'itemActivity', { itemId, ...params });

  async function seedComment(itemId: string): Promise<string> {
    const { rows } = await migrate.pool.query<{ id: string }>(
      `insert into knowledge.item_comment (workspace_id, item_id, author_actor_id, body, body_rich_content)
       values ($1, $2, $3, $4, $5) returning id`,
      [workspace, itemId, reader.id, 'Evidence on rows 42–44', rich('Evidence on rows 42–44')],
    );
    return defined(rows[0]).id;
  }

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    admin = await person('admin');
    reader = await person('user');
    otherReader = await person('user');
    const { rows } = await migrate.pool.query<{ id: string }>(`
      with vendor as (
        insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
        values ($1, $2, $2, $2, $3, $3) returning id
      )
      insert into knowledge.equipment_model (workspace_id, code, code_key, name, vendor_id, created_by, updated_by)
      select $1, $2, $2, $2, id, $3, $3 from vendor returning id
    `, [workspace, tag, admin.id]);
    modelId = defined(rows[0]).id;
  });

  afterAll(async () => {
    if (migrate) {
      const owned = '(select id from knowledge.knowledge_item where created_by = any($1))';
      // The correction FK is restrictive, so remove corrections before their targets.
      await migrate.pool.query(`delete from knowledge.item_comment where item_id in ${owned} and corrects_comment_id is not null`, [actors]);
      for (const table of ['item_comment', 'item_assessment_event', 'knowledge_item_revision']) {
        await migrate.pool.query(`delete from knowledge.${table} where item_id in ${owned}`, [actors]);
      }
      await migrate.pool.query('delete from knowledge.knowledge_item where created_by = any($1)', [actors]);
      for (const table of ['equipment_model', 'vendor']) {
        await migrate.pool.query(`delete from knowledge.${table} where created_by = any($1)`, [actors]);
      }
      for (const table of ['core.idempotency_keys', 'core.audit_log', 'core.api_tokens', 'core.sessions']) {
        await migrate.pool.query(`delete from ${table} where actor_id = any($1)`, [actors]);
      }
      await migrate.pool.query('delete from core.actors where id = any($1)', [actors]);
    }
    await app?.close();
    await runtime?.close();
    await migrate?.close();
  });

  it('stores the canonical plain projection when an Item reader comments', async () => {
    const id = await seedItem();
    expect((await assess(id, 'verification', 'observed', '1')).outcome).toBe('ok');
    const denied = await act(reader, 'itemAssess', { id, dimension: 'verification', newState: 'verified', rationale: 'Check' }, '2');
    expect(denied.outcome).toBe('forbidden');
    const answer = await comment(id);
    expect(answer).toMatchObject({ outcome: 'ok', version: null });
    const { rows } = await runtime.pool.query('select body, body_rich_content from knowledge.item_comment where id = $1', [answer.data?.commentId]);
    expect(rows).toEqual([{ body: 'Evidence on rows 42–44', body_rich_content: rich('  Evidence on rows 42–44  ') }]);
  });

  it.each(itemCommentDocuments)('applies the comment document contract to $name', async ({ input, saved, error }) => {
    const id = await seedItem();
    const result = await act<{ commentId: string }>(reader, 'itemComment', { id, bodyRichContent: input });
    if (error) {
      expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [error] });
    } else {
      expect(result).toMatchObject({ outcome: 'ok' });
      const { rows } = await runtime.pool.query(
        'select body, body_rich_content as "bodyRichContent" from knowledge.item_comment where id = $1',
        [defined(result.data).commentId],
      );
      expect(rows).toEqual([saved]);
    }
  });

  // Server-only (the mock has no secret rule): the same refusal as a validation issue comment on the `comment` surface.
  it.each([
    ['a token in the text', rich('Bearer abcdefghijklmnopqrstuvwxyz123456'), 'body'],
    ['a token joined by a carriage return the normalizer drops', rich('Bearer\rabcdefghijklmnopqrstuvwxyz123456'), 'body'],
    ['a token in a link href', {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reference', marks: [{ type: 'link', attrs: { href: 'https://example.test/?api_key=synthetic123456' } }] }] }],
    }, 'bodyRichContent'],
  ])('refuses %s and stores nothing', async (_name, input, field) => {
    const id = await seedItem();
    const answer = await act(reader, 'itemComment', { id, bodyRichContent: input });
    expect(answer).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: [field], code: 'secret_detected' }] });
    const { rows } = await runtime.pool.query('select count(*)::int as n from knowledge.item_comment where item_id = $1', [id]);
    expect(rows[0].n).toBe(0);
  });

  it('refuses 4001 plain characters', async () => {
    const id = await seedItem();
    const answer = await act(reader, 'itemComment', { id, bodyRichContent: rich('x'.repeat(4001)) });
    expect(answer).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['body'], code: 'too_long' }] });
  });

  it('preserves a pre-comment assess version, Item timestamp, and outbox', async () => {
    const id = await seedItem();
    const detail = await read<{ item: { version: string } }>(admin, 'itemDetail', { itemId: id });
    const projection = () => runtime.pool.query(
      `select row_version, updated_at::text, (select count(*)::int from knowledge.search_outbox where item_id = $1) as jobs
       from knowledge.knowledge_item where id = $1`, [id],
    );
    const original = await projection();
    expect((await comment(id)).outcome).toBe('ok');
    expect(await assess(id, 'verification', 'observed', defined(detail.data).item.version)).toMatchObject({ outcome: 'ok', version: '2' });

    const unaffected = await seedItem();
    const before = await read<{ item: { version: string; updatedAt: string } }>(reader, 'itemDetail', { itemId: unaffected });
    expect((await comment(unaffected)).outcome).toBe('ok');
    const after = await read(reader, 'itemDetail', { itemId: unaffected });
    expect(after.data).toEqual(before.data);
    const jobs = await runtime.pool.query('select item_id from knowledge.search_outbox where item_id = $1', [unaffected]);
    expect(jobs.rows).toEqual([]);
    expect(original.rows).toMatchObject([{ row_version: 1, jobs: 0 }]);
  });

  it('waits for a concurrent revise and both writes succeed', async () => {
    const id = await seedItem();
    const client = await runtime.pool.connect();
    const actor = { actor_id: admin.id, workspace_id: workspace, role_level: 'admin' };
    let pending: ReturnType<typeof comment> | undefined;
    try {
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
      const { pid } = defined(rows[0]);
      await dbOnClient(client).transaction(async (tx) => {
        const item = defined(await lockItem(tx, { actorId: admin.id, workspaceId: workspace }, id));
        pending = comment(id);
        await expect.poll(async () => (await runtime.pool.query<{ blocked: boolean }>(
          'select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as blocked', [pid],
        )).rows[0]?.blocked).toBe(true);
        const revised = await publishRevise(tx, actor, item, {
          content: { ...revision, expected: null, analysisOpinion: null, improvement: null },
          evidence: [], changeNote: 'Revised during comment',
        });
        expect(revised.latestRevisionNo).toBe(2);
      });
    } finally {
      client.release();
      await pending;
    }
    expect(await pending).toMatchObject({ outcome: 'ok', version: null });
    expect((await read(reader, 'itemDetail', { itemId: id })).data).toMatchObject({ item: { latestRevisionNo: 2, version: '2' } });
  });

  it('rejects a waiting comment when the lock holder restricts Item access', async () => {
    const id = await seedItem();
    const client = await runtime.pool.connect();
    let pending: ReturnType<typeof comment> | undefined;
    try {
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
      const { pid } = defined(rows[0]);
      await dbOnClient(client).transaction(async (tx) => {
        const item = defined(await lockTarget(tx, workspace, 'item', id));
        pending = comment(id);
        await expect.poll(async () => (await runtime.pool.query<{ blocked: boolean }>(
          'select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as blocked', [pid],
        )).rows[0]?.blocked).toBe(true);
        await setAccessMode(tx, workspace, admin.id, 'item', item, 'restricted');
      });
    } finally {
      client.release();
      await pending;
    }
    expect(await pending).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] });
    expect((await runtime.pool.query('select id from knowledge.item_comment where item_id = $1', [id])).rows).toEqual([]);
    expect((await migrate.pool.query(
      "select id from core.audit_log where subject_id = $1 and event_type = 'knowledge.item.commented'", [id],
    )).rows).toEqual([]);
  });

  it.each([
    { options: { archived: true }, code: 'archived' },
    { options: { restricted: true }, code: 'not_found' },
  ])('refuses a comment with $code on id', async ({ options, code }) => {
    const id = await seedItem(options);
    expect(await comment(id)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code }] });
    const page = await activity(id);
    expect(page.data).toEqual(options.archived ? { rows: [expect.objectContaining({ id: 'revision:1' })] } : null);
  });

  it('refuses tokens on the normal comment action route', async () => {
    const id = await seedItem();
    const prefix = randomBytes(4).toString('hex');
    const token = `ap_${prefix}_${randomBytes(32).toString('base64url')}`;
    await migrate.pool.query(`insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by)
      values ($1, $2, 'personal', 'fixture', $3, $4, array['workspace.read'], $2)`, [workspace, reader.id, prefix, hashToken(token)]);
    const res = await app.inject({
      method: 'POST', url: '/api/v1/menu-action',
      headers: { authorization: `Bearer ${token}` },
      payload: { action: 'logKnowledge.itemComment', context: {}, input: { id, bodyRichContent: rich('Token') }, idempotencyKey: randomUUID() },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'forbidden' });
  });

  it('only accepts corrections of the caller’s own comment on the same Item', async () => {
    const id = await seedItem();
    const other = await seedItem();
    const original = await comment(id);
    expect(original.outcome).toBe('ok');
    const target = defined(original.data).commentId;
    const corrected = await comment(id, reader, target);
    expect(corrected.outcome).toBe('ok');
    expect(corrected.data?.commentId).not.toBe(target);
    const { rows } = await runtime.pool.query('select corrects_comment_id from knowledge.item_comment where id = $1', [corrected.data?.commentId]);
    expect(rows).toEqual([{ corrects_comment_id: target }]);
    const refusal = { outcome: 'invalid', fieldErrors: [{ path: ['correctsCommentId'], code: 'not_found' }] };
    expect(await comment(id, otherReader, target)).toMatchObject(refusal);
    expect(await comment(other, reader, target)).toMatchObject(refusal);
  });

  it('records a comment audit without the body or document', async () => {
    const id = await seedItem();
    const result = await comment(id, otherReader);
    expect(result.outcome).toBe('ok');
    const { rows } = await migrate.pool.query(
      'select event_type, subject_type, actor_id, detail from core.audit_log where subject_id = $1 and actor_id = $2', [id, otherReader.id],
    );
    expect(rows).toEqual([{
      event_type: 'knowledge.item.commented', subject_type: 'knowledge_item', actor_id: otherReader.id,
      detail: { commentId: result.data?.commentId, correctsCommentId: null },
    }]);
  });

  it('merges the history and keyset-pages across mixed kinds with equal timestamps', async () => {
    const id = await seedItem();
    const commentId = await seedComment(id);
    expect((await assess(id, 'verification', 'observed', '1')).outcome).toBe('ok');
    expect((await assess(id, 'processing', 'resolved', '2')).outcome).toBe('ok');
    expect((await act(admin, 'itemRevise', { ...revision, id, changeNote: 'Revision published' }, '3')).outcome).toBe('ok');

    const natural = defined((await activity(id)).data);
    expect(natural.rows.map((row) => row.kind)).toEqual(['revision', 'comment', 'assessment', 'assessment', 'revision']);
    expect(natural.rows[2]).toMatchObject({ kind: 'assessment', actorId: admin.id, axis: 'verification', from: 'not_checked', to: 'observed', rationale: 'Reviewed rows' });
    expect(natural.rows[4]).toMatchObject({ kind: 'revision', actorId: admin.id, revisionNo: 2 });

    const tie = '2026-01-02T00:00:00.123456Z';
    await migrate.pool.query('update knowledge.item_comment set created_at = $2 where item_id = $1', [id, tie]);
    await migrate.pool.query('update knowledge.item_assessment_event set observed_at = $2 where item_id = $1', [id, tie]);
    await migrate.pool.query('update knowledge.knowledge_item_revision set published_at = $2 where item_id = $1 and revision_no = 2', [id, tie]);

    const assessments = natural.rows.filter(({ kind }) => kind === 'assessment').map(({ id }) => id).sort();
    const first = defined((await activity(id, { limit: 2 })).data);
    expect(first.rows.map((row) => row.id)).toEqual([assessments[1], 'revision:2']);
    const cursor = defined(first.olderCursor);
    const second = defined((await activity(id, { limit: 2, cursor })).data);
    expect(second.rows.map((row) => row.id)).toEqual([`comment:${commentId}`, assessments[0]]);
    const third = defined((await activity(id, { limit: 2, cursor: defined(second.olderCursor) })).data);
    expect(third).toMatchObject({ rows: [{ id: 'revision:1' }] });
    expect(third.olderCursor).toBeUndefined();

    const refused = { outcome: 'error', message: 'cursor_invalid', data: null };
    expect(await activity(await seedItem(), { limit: 2, cursor })).toMatchObject(refused);
    expect(await activity(id, { limit: 2, cursor, categories: ['comment'] })).toMatchObject(refused);
    expect(await activity(id, { limit: 3, cursor })).toMatchObject(refused);
    expect(await activity(id, { limit: 2, cursor }, otherReader)).toMatchObject(refused);

    expect(defined((await activity(id, { categories: ['comment'] })).data).rows.map(({ id }) => id)).toEqual([`comment:${commentId}`]);
    expect(defined((await activity(id, { categories: ['history'] })).data).rows.map(({ id }) => id)).toEqual(['revision:1', ...assessments, 'revision:2']);
    expect((await activity(id, { categories: ['attachment'] })).data).toEqual({ rows: [] });
  });

  it('distinguishes a missing Item from an empty activity page', async () => {
    const id = await seedItem();
    const params = { categories: ['comment'] };
    expect(await activity(id, params)).toMatchObject({ outcome: 'ok', data: { rows: [] } });
    expect(await activity(randomUUID(), params)).toMatchObject({ outcome: 'ok', data: null });
  });

  it('rejudges visibility on older pages', async () => {
    const id = await seedItem();
    await seedComment(id);
    const first = defined((await activity(id, { limit: 1 })).data);
    expect(first.rows).toEqual([expect.objectContaining({ kind: 'comment' })]);
    const cursor = defined(first.olderCursor);
    await migrate.pool.query("update knowledge.knowledge_item set access_mode = 'restricted' where id = $1", [id]);
    expect(await activity(id, { limit: 1, cursor })).toMatchObject({ outcome: 'ok', data: null });
  });

  it('rejudges visibility on comment replay', async () => {
    const id = await seedItem();
    const key = randomUUID();
    const input = { id, bodyRichContent: rich('Hidden after the comment') };
    expect((await act(reader, 'itemComment', input, undefined, key)).outcome).toBe('ok');
    await migrate.pool.query("update knowledge.knowledge_item set access_mode = 'restricted' where id = $1", [id]);
    expect(await act(reader, 'itemComment', input, undefined, key)).toMatchObject({ outcome: 'not_found', data: null });
  });
});
