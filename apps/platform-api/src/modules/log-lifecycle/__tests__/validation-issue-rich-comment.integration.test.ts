import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { grantCapability } from '../../../test-support/permissions-fixtures.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspaceId = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(appUrl && migrateUrl && workspaceId);
const richDoc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'bold' }] }] }],
});

describe.skipIf(!runIntegration)('validation issue rich comment menu API', () => {
  const vendorId = randomUUID();
  const modelId = randomUUID();
  const projectId = randomUUID();
  const roundId = randomUUID();
  let issueId: string;
  let writerId: string | undefined;
  let db: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let headers: { cookie: string; 'x-csrf-token': string };

  async function act(action: string, input: Record<string, unknown>) {
    const res = await app.inject({
      method: 'POST', url: '/api/v1/menu-action', headers,
      payload: { action: `logLifecycle.${action}`, context: {}, input, idempotencyKey: randomUUID() },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ outcome: string; data: { id: string } | null; fieldErrors?: unknown }>();
  }

  const comment = (input: Record<string, unknown>) => act('validationIssueComment', { issueId, ...input });
  const commentRows = async () => (await db.pool.query<{
    id: string; body: string; body_rich_content: unknown; corrects_comment_id: string | null;
  }>(`select id, body, body_rich_content, corrects_comment_id
      from log_lifecycle.validation_issue_comment where workspace_id = $1 and issue_id = $2 order by id`,
  [workspaceId, issueId])).rows;
  const audits = async () => (await migrate.pool.query<{ detail: { commentId: string } }>(
    `select detail from core.audit_log where workspace_id = $1 and subject_id = $2
       and event_type = 'lifecycle.validation_issue.commented' order by id`, [workspaceId, issueId],
  )).rows.map(row => row.detail);

  beforeAll(async () => {
    db = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: db });
    await app.ready();
    const externalId = `rich-comment-${projectId}`;
    writerId = (await insertActorRow(db, { workspaceId, externalId, roleLevel: 'user' })).id;
    const admin = defined((await db.pool.query<{ id: string }>(
      "select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'", [workspaceId],
    )).rows[0]);
    await grantCapability(migrate, workspaceId, writerId, 'lifecycle.issue.contribute', null, admin.id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(boot.statusCode, boot.body).toBe(200);
    headers = { cookie, 'x-csrf-token': boot.json<{ csrfToken: string }>().csrfToken };

    const tag = `RC${vendorId.slice(0, 8)}`;
    const sha = 'a'.repeat(64);
    const sampleSet = { files: [{ fileRef: 'synthetic.log', order: 1, sha256: sha }], sourceOwner: 'synthetic' };
    await migrate.pool.query(`insert into knowledge.vendor (id, workspace_id, code, code_key, name, created_by, updated_by)
      values ($1,$2,$3,$4,$3,$5,$5)`, [vendorId, workspaceId, tag, tag.toLowerCase(), writerId]);
    await migrate.pool.query(`insert into knowledge.equipment_model (id, workspace_id, vendor_id, code, code_key, name, created_by, updated_by)
      values ($1,$2,$3,$4,$5,$4,$6,$6)`, [modelId, workspaceId, vendorId, tag, tag.toLowerCase(), writerId]);
    await migrate.pool.query(`insert into log_lifecycle.development_project (id, workspace_id, model_id, kind, owner_actor_id, created_by, updated_by)
      values ($1,$2,$3,'new',$4,$4,$4)`, [projectId, workspaceId, modelId, writerId]);
    await migrate.pool.query(`insert into log_lifecycle.validation_round
      (id, workspace_id, project_id, seq, stage, status, sample_set, sample_manifest_digest, created_by, updated_by, closed_by, closed_at)
      values ($1,$2,$3,1,'registered','closed',$4,$5,$6,$6,$6,now())`, [roundId, workspaceId, projectId, sampleSet, sha, writerId]);

    const created = await act('validationIssueRegister', { projectId, firstRoundId: roundId, title: 'Synthetic observation', body: 'Synthetic body' });
    expect(created.outcome).toBe('ok');
    issueId = defined(created.data).id;
  }, 60_000);

  afterAll(async () => {
    try {
      if (!migrate) return;
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        for (const table of ['validation_issue_comment', 'validation_issue_number', 'validation_issue']) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          const target = table === 'validation_issue' ? 'project_id = $1' : 'issue_id in (select id from log_lifecycle.validation_issue where project_id = $1)';
          await client.query(`delete from log_lifecycle.${table} where ${target}`, [projectId]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('delete from log_lifecycle.validation_round where id = $1', [roundId]);
        await client.query('delete from log_lifecycle.development_project where id = $1', [projectId]);
        await client.query('delete from knowledge.equipment_model where id = $1', [modelId]);
        await client.query('delete from knowledge.vendor where id = $1', [vendorId]);
        for (const table of ['permission.permission_grants', 'core.idempotency_keys', 'core.audit_log', 'core.sessions']) {
          await client.query(`delete from ${table} where actor_id = $1`, [writerId]);
        }
        await client.query('delete from core.actors where id = $1', [writerId]);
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
      await migrate?.close();
    }
  });

  it('stores the sanitized doc and derived body with an ids-only audit detail', async () => {
    const doc = richDoc('Formatted\u0007 note');
    const result = await comment({ bodyRichContent: { ...doc, discarded: 'extra' } });
    expect(result).toMatchObject({ outcome: 'ok', data: { issueId } });
    const id = defined(result.data).id;
    expect((await commentRows()).find(row => row.id === id)).toEqual({
      // #3808 Q22: the stored document drops the same control characters as its plain text.
      id, body: 'Formatted note', body_rich_content: richDoc('Formatted note'), corrects_comment_id: null,
    });
    expect((await audits()).filter(row => row.commentId === id)).toEqual([
      { commentId: id, correctsCommentId: null },
    ]);
  });

  it.each(['mention', 'attachmentRef'])('refuses %s without inserting a comment or its audit', async type => {
    const before = await commentRows();
    const auditBefore = await audits();
    const result = await comment({ bodyRichContent: {
      type: 'doc', content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'Synthetic reference' },
        { type, attrs: { [type === 'mention' ? 'actor_id' : 'id']: randomUUID() } },
      ] }],
    } });
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['bodyRichContent'], code: 'disallowed_node' }] });
    expect(await commentRows()).toEqual(before);
    expect(await audits()).toEqual(auditBefore);
  });

  it('refuses a secret in the code block language without writing a comment, audit or receipt', async () => {
    const counts = async () => ({
      comments: (await commentRows()).length,
      audits: (await audits()).length,
      receipts: defined((await db.pool.query<{ count: number }>(
        'select count(*)::int as count from core.idempotency_keys where actor_id = $1', [writerId],
      )).rows[0]).count,
    });
    const before = await counts();
    const result = await comment({ bodyRichContent: {
      type: 'doc', content: [{
        type: 'codeBlock', attrs: { language: 'password=synthetic123456' }, content: [{ type: 'text', text: 'Example' }],
      }],
    } });
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['bodyRichContent'], code: 'secret_detected' }] });
    expect(await counts()).toEqual(before);
  });

  it('stores a plain comment with SQL NULL rich content and an ids-only audit', async () => {
    const result = await comment({ body: 'Plain note' });
    expect(result).toMatchObject({ outcome: 'ok', data: { issueId } });
    const id = defined(result.data).id;
    expect((await commentRows()).find(row => row.id === id)).toEqual({
      id, body: 'Plain note', body_rich_content: null, corrects_comment_id: null,
    });
    expect((await db.pool.query<{ is_sql_null: boolean }>(
      'select body_rich_content is null as is_sql_null from log_lifecycle.validation_issue_comment where id = $1', [id],
    )).rows).toEqual([{ is_sql_null: true }]);
    expect((await audits()).filter(row => row.commentId === id)).toEqual([
      { commentId: id, correctsCommentId: null },
    ]);
  });

  it('appends a rich correction referencing the original rich comment', async () => {
    const original = await comment({ bodyRichContent: richDoc('Original note') });
    expect(original.outcome).toBe('ok');
    const originalId = defined(original.data).id;
    const doc = richDoc('Corrected note');
    const correction = await comment({ bodyRichContent: doc, correctsCommentId: originalId });
    expect(correction).toMatchObject({ outcome: 'ok', data: { issueId } });
    const id = defined(correction.data).id;
    expect(await commentRows()).toEqual(expect.arrayContaining([
      { id: originalId, body: 'Original note', body_rich_content: richDoc('Original note'), corrects_comment_id: null },
      { id, body: 'Corrected note', body_rich_content: doc, corrects_comment_id: originalId },
    ]));
    expect((await audits()).filter(row => row.commentId === id)).toEqual([
      { commentId: id, correctsCommentId: originalId },
    ]);
  });
});
