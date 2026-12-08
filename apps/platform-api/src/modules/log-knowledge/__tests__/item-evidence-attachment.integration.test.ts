// #3808 f (ADR-0109 개정): a Revision's 지식 근거 may point at one of the Item's own files and optional rows. Every publish
// checks, in its transaction, that the pointer names an active file linked to the same Item with that SHA-256; a new
// Item (create) cannot carry one and derive takes no evidence at all. The detail read returns the pointer as stored plus
// the file's name and whether it is gone. Real `buildServer` over `menu-action` / `menu-query` against a real Postgres
// (throwaway DB only; app as platform_app, fixtures as platform_migrate). Needs migration 0159.

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
const tag = `ki-evidence-${randomUUID().slice(0, 8)}`;
const HASH = 'd'.repeat(64);
const FILE_NAME = 'measure.xlsx';

interface Person { id: string; cookie: string; csrf: string }
interface Answer<T = unknown> {
  outcome: string;
  version: string | null;
  data: T | null;
  fieldErrors: { path: string[]; code: string }[];
}
type Evidence = Record<string, unknown>;

describe.skipIf(!runIntegration)('지식 Item evidence pointer kind attachment (#3808 f)', () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let modelId = '';
  const actors: string[] = [];
  const attachments: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const fieldCodes = (answer: Answer) => (answer.fieldErrors ?? []).map((e) => `${e.path.join('.')}:${e.code}`);

  async function person(level: 'admin' | 'user'): Promise<Person> {
    const externalId = `${tag}-${actors.length}`;
    const { id } = await insertActorRow(runtime, { workspaceId: workspace, externalId, roleLevel: level });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return { id, cookie, csrf: res.json<{ csrfToken: string }>().csrfToken };
  }

  async function act<T = unknown>(action: string, input: Record<string, unknown>, expectedVersion?: string, who: Person = admin): Promise<Answer<T>> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      payload: { action: `logKnowledge.${action}`, context: {}, input, expectedVersion, idempotencyKey: randomUUID() },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer<T>>();
  }

  async function detail(itemId: string, revisionNo?: number) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: admin.cookie },
      payload: { endpoint: 'logKnowledge.itemDetail', context: {}, params: { itemId, ...(revisionNo ? { revisionNo } : {}) } },
    });
    expect(res.statusCode, res.body).toBe(200);
    return defined(res.json<Answer<{ item: { version: string; latestRevisionNo: number }; revision: { evidence: Evidence[] } }>>().data);
  }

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

  /** A data-file upload of the admin; linked to `itemId` (fixture link, the attach action has its own suite) unless null. */
  async function file(itemId: string | null, hash = HASH): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile, parent_kind, parent_id, linked_at)
       values ($1, $2, 3, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', $3, $4, $5, 'data-file', $6, $7, $8)`,
      [id, FILE_NAME, `${workspace}/${id}/${FILE_NAME}`, admin.id, hash, itemId ? 'knowledge_item' : null, itemId, itemId ? new Date() : null],
    );
    attachments.push(id);
    return id;
  }

  const pointer = (attachmentId: string, extra: Evidence = {}): Evidence =>
    ({ sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: attachmentId, contentHash: HASH, ...extra });
  const content = { typeCode: 'anomaly', title: tag, observation: 'Rows reversed' };
  const revise = async (itemId: string, evidence: Evidence[]) =>
    act<{ revisionNo: number }>('itemRevise', { id: itemId, ...content, evidence, changeNote: 'Cite the measurement' }, (await detail(itemId)).item.version);
  const revisionCount = async (itemId: string) =>
    Number(defined((await sql('select count(*)::int as n from knowledge.knowledge_item_revision where item_id = $1', [itemId])).rows[0]).n);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    admin = await person('admin');
    const { rows } = await sql(`
      with vendor as (
        insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
        values ($1, $2, $2, $2, $3, $3) returning id
      )
      insert into knowledge.equipment_model (workspace_id, code, code_key, name, vendor_id, created_by, updated_by)
      select $1, $2, $2, $2, id, $3, $3 from vendor returning id
    `, [workspace, tag, admin.id]);
    modelId = String(defined(rows[0]).id);
  });

  afterAll(async () => {
    if (migrate) {
      // draft_review and draft_revision refuse DELETE for every role: lift their triggers inside the cleanup transaction.
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table knowledge.draft_review disable trigger draft_review_append_only');
        await client.query('alter table knowledge.draft_revision disable trigger draft_revision_append_only');
        await client.query('delete from knowledge.draft_review where reviewer_actor_id = any($1)', [actors]);
        await client.query('delete from knowledge.draft_revision where author_actor_id = any($1)', [actors]);
        await client.query('alter table knowledge.draft_review enable trigger draft_review_append_only');
        await client.query('alter table knowledge.draft_revision enable trigger draft_revision_append_only');
        await client.query('delete from knowledge.draft where created_by = any($1)', [actors]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      const owned = '(select id from knowledge.knowledge_item where created_by = any($1))';
      await sql('delete from voc.voc_attachments where id = any($1)', [attachments]);
      for (const table of ['item_assessment_event', 'item_revision_evidence', 'item_revision_subject', 'item_event_relation_record', 'knowledge_item_revision']) {
        await sql(`delete from knowledge.${table} where item_id in ${owned}`, [actors]);
      }
      await sql('delete from knowledge.knowledge_item where created_by = any($1)', [actors]);
      for (const table of ['equipment_model', 'vendor']) await sql(`delete from knowledge.${table} where created_by = any($1)`, [actors]);
      for (const table of ['core.idempotency_keys', 'core.audit_log', 'core.sessions']) {
        await sql(`delete from ${table} where actor_id = any($1)`, [actors]);
      }
      await sql('delete from core.actors where id = any($1)', [actors]);
    }
    await app?.close();
    await runtime?.close();
    await migrate?.close();
  });

  it('publishes a pointer to the Item’s own file, with and without rows, and reads it back with the file’s name', async () => {
    const itemId = await seedItem();
    const id = await file(itemId);
    const answer = await revise(itemId, [pointer(id.toUpperCase(), { contentHash: HASH.toUpperCase() }), pointer(id, { locator: 'Sheet1!42-44', note: '원본 행' })]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: 'ok', data: { revisionNo: 2 } });
    expect((await detail(itemId)).revision.evidence).toEqual([
      { ordinal: 1, ...pointer(id), sourceVersion: null, locator: null, note: null, fileName: FILE_NAME, deleted: false },
      { ordinal: 2, ...pointer(id), sourceVersion: null, locator: 'Sheet1!42-44', note: '원본 행', fileName: FILE_NAME, deleted: false },
    ]);
  });

  it('shows a cited file that was archived later as deleted, and refuses to carry its pointer into a new Revision', async () => {
    const itemId = await seedItem();
    const id = await file(itemId);
    expect((await revise(itemId, [pointer(id)])).outcome).toBe('ok');
    await sql('update voc.voc_attachments set archived_at = now() where id = $1', [id]);
    expect((await detail(itemId, 2)).revision.evidence).toEqual([expect.objectContaining({ sourceRef: id, fileName: FILE_NAME, deleted: true })]);
    const carried = await revise(itemId, [pointer(id)]);
    expect(fieldCodes(carried)).toEqual(['evidence.0.sourceRef:attachment_not_on_item']);
    expect(await revisionCount(itemId)).toBe(2);
  });

  it.each([
    ['another Item’s file', async () => pointer(await file(await seedItem())), 'evidence.0.sourceRef:attachment_not_on_item'],
    ['an unlinked upload', async () => pointer(await file(null)), 'evidence.0.sourceRef:attachment_not_on_item'],
    ['an unknown attachment id', async () => pointer(randomUUID()), 'evidence.0.sourceRef:attachment_not_on_item'],
    ['a wrong hash', async (itemId: string) => pointer(await file(itemId), { contentHash: 'e'.repeat(64) }), 'evidence.0.contentHash:hash_mismatch'],
    ['rows from after to', async (itemId: string) => pointer(await file(itemId), { locator: '44-42' }), 'evidence.0.locator:invalid'],
    ['a span over 1000 rows', async (itemId: string) => pointer(await file(itemId), { locator: '1-1001' }), 'evidence.0.locator:invalid'],
    ['a sheet name with !', async (itemId: string) => pointer(await file(itemId), { locator: 'a!b!4' }), 'evidence.0.locator:invalid'],
    ['row 0', async (itemId: string) => pointer(await file(itemId), { locator: '0' }), 'evidence.0.locator:invalid'],
    ['an owner other than platform', async (itemId: string) => pointer(await file(itemId), { sourceOwner: 'ops' }), 'evidence.0.sourceOwner:invalid'],
  ])('refuses a pointer to %s and publishes nothing', async (_label, make, code) => {
    const itemId = await seedItem();
    const answer = await revise(itemId, [await make(itemId)]);
    expect(answer.outcome).toBe('invalid');
    expect(fieldCodes(answer)).toEqual([code]);
    expect(await revisionCount(itemId)).toBe(1);
    expect((await detail(itemId)).item).toMatchObject({ latestRevisionNo: 1, version: '1' });
  });

  it('refuses an attachment pointer on a new Item: create answers on the entry, derive takes no evidence', async () => {
    const id = await file(null);
    const created = await act('itemCreate', { ownerModelId: modelId, ...content, title: `${tag}-new`, evidence: [pointer(id)] });
    expect(fieldCodes(created)).toEqual(['evidence.0.sourceRef:attachment_not_on_item']);
    expect((await sql('select item_id from knowledge.knowledge_item_revision where title = $1', [`${tag}-new`])).rows).toEqual([]);
    const source = await seedItem();
    const derived = await act('itemDerive', { sourceItemId: source, sourceRevisionNo: 1, ownerModelId: modelId, ...content, evidence: [pointer(id)] });
    expect(fieldCodes(derived)).toEqual(['evidence:unexpected_field']);
  });

  it('answers the pointer and the subjects in one refusal on revise', async () => {
    const itemId = await seedItem();
    const foreign = await file(await seedItem());
    const subjects = [{ modelId: randomUUID(), targetKind: 'module', target: { module: 'PM' } }];
    const answer = await act('itemRevise', { id: itemId, ...content, evidence: [pointer(foreign)], subjects, changeNote: 'Both wrong' }, (await detail(itemId)).item.version);
    const codes = fieldCodes(answer);
    expect(answer.outcome).toBe('invalid');
    expect(codes).toContain('evidence.0.sourceRef:attachment_not_on_item');
    expect(codes.some((code) => code.startsWith('subjects.'))).toBe(true);
    expect(await revisionCount(itemId)).toBe(1);
  });

  it('checks a draft approval the same way: a revise draft citing another Item’s file is refused under proposal.*', async () => {
    const itemId = await seedItem();
    const foreign = await file(await seedItem());
    const reviewer = await person('admin');
    const proposal = { ...content, changeNote: 'Cite the measurement', evidence: [pointer(foreign)] };
    const created = await act<{ id: string }>('draftCreate', { proposalType: 'revise', targetItemId: itemId, proposal });
    expect(created.outcome, JSON.stringify(created)).toBe('ok');
    const draftId = defined(created.data).id;
    const submitted = await act<{ payloadDigest: string }>('draftSubmit', { id: draftId }, defined(created.version));
    expect(submitted.outcome, JSON.stringify(submitted)).toBe('ok');
    const approved = await act('draftApprove', { id: draftId, approvedDigest: defined(submitted.data).payloadDigest, expectedItemVersion: 1 }, defined(submitted.version), reviewer);
    expect(fieldCodes(approved)).toEqual(['proposal.evidence.0.sourceRef:attachment_not_on_item']);
    expect(await revisionCount(itemId)).toBe(1);
  });

  it('leaves the other kinds as before: a free-text pointer publishes without a file check', async () => {
    const itemId = await seedItem();
    const logFile = { sourceKind: 'log_file', sourceOwner: 'ops', sourceRef: 'run-1', locator: '10:00-11:00', sourceVersion: 'v2' };
    expect((await revise(itemId, [logFile])).outcome).toBe('ok');
    expect((await detail(itemId)).revision.evidence).toEqual([{ ordinal: 1, ...logFile, contentHash: null, note: null }]);
  });

  it('keeps refusing an unknown source kind in the database', async () => {
    const itemId = await seedItem();
    await expect(sql(
      "insert into knowledge.item_revision_evidence (workspace_id, item_id, revision_no, ordinal, source_kind, source_owner, source_ref) values ($1, $2, 1, 1, 'video', 'ops', 'r')",
      [workspace, itemId],
    )).rejects.toMatchObject({ code: '23514' });
  });
});
