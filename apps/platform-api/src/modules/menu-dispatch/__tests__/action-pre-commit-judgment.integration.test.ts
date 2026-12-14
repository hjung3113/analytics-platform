// #4174: the pre-commit judgment is the common default of write actions. Coverage over the real HTTP route
// (`POST /api/v1/menu-action`), the built registry (`buildServer`) and real PostgreSQL lock waits.

import { randomUUID } from 'node:crypto';

import { type EquipmentLayoutDocument, layoutRevision } from '@eqv/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { type Lock, verifyRevokedDuringLockWait } from '../../../test-support/lock-wait.js';
import { grantCapability, revokeCapabilityGrant } from '../../../test-support/permissions-fixtures.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { layoutFixture } from '../../eqv/__tests__/fixture.js';
import { checkEquipmentLayout } from '../../eqv/domain/layout-checks.js';
import { toCodeKey } from '../../log-knowledge/domain/code-key.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `jbc${randomUUID().replace(/[^a-f0-9]/g, '').slice(0, 6)}`;
const HASH_A = 'a'.repeat(64);

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}

interface HttpResult {
  statusCode: number;
  body: Record<string, unknown>;
}

interface PreparedCase {
  actorId: string;
  idempotencyKey: string;
  lock: Lock;
  call: () => Promise<HttpResult>;
  revoke: () => Promise<unknown>;
  restore: () => Promise<unknown>;
  expectRefusedHttp: (res: HttpResult) => void;
  assertNoDomainWrite: () => Promise<void>;
  auditEventType: string;
  assertDomainWritten: (res: HttpResult) => Promise<void>;
}

describe.skipIf(!runIntegration)('menuAction pre-commit judgment across all modules (#4174)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  const actorIds: string[] = [];
  const vendorIds: string[] = [];
  const modelIds: string[] = [];
  const layoutIds: string[] = [];
  const datasetIds: string[] = [];
  let actorSeq = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });

  async function person(roleLevel: 'admin' | 'developer', capability?: string): Promise<{ person: Person; grantId: string | null }> {
    const externalId = `${TAG}-${roleLevel}-${actorSeq++}`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    const grantId = capability ? await grantCapability(migrate, WORKSPACE_ID, id, capability, null, admin.id) : null;
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    expect(boot.statusCode, boot.body).toBe(200);
    return {
      person: { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken },
      grantId,
    };
  }

  async function postSessionAction(
    who: Person,
    action: string,
    input: Record<string, unknown>,
    idempotencyKey: string,
    expectedVersion?: string,
  ): Promise<HttpResult> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', ...cookieHeader(who.cookie), 'x-csrf-token': who.csrf },
      payload: JSON.stringify({
        action,
        context: {},
        input,
        idempotencyKey,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  async function postTokenAction(
    token: string,
    action: string,
    input: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<HttpResult> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      payload: JSON.stringify({ action, context: {}, input, idempotencyKey }),
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  async function seedVendorAndModel(suffix: string): Promise<{ vendorId: string; modelId: string }> {
    const vendorCode = `${TAG}-v-${suffix}`;
    const vRes = await sql(
      `insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $5) returning id`,
      [WORKSPACE_ID, vendorCode, toCodeKey(vendorCode), `Vendor ${suffix}`, admin.id],
    );
    const vendorId = vRes.rows[0]?.id as string;
    vendorIds.push(vendorId);
    const modelCode = `${TAG}-m-${suffix}`;
    const mRes = await sql(
      `insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6, $6) returning id`,
      [WORKSPACE_ID, vendorId, modelCode, toCodeKey(modelCode), `Model ${suffix}`, admin.id],
    );
    const modelId = mRes.rows[0]?.id as string;
    modelIds.push(modelId);
    return { vendorId, modelId };
  }

  async function countAudit(actorId: string, eventType: string): Promise<number> {
    const res = await sql(
      `select count(*)::int as n from core.audit_log where workspace_id = $1 and actor_id = $2 and event_type = $3`,
      [WORKSPACE_ID, actorId, eventType],
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  async function countIdempotency(actorId: string, key: string): Promise<number> {
    const res = await sql(
      `select count(*)::int as n from core.idempotency_keys where actor_id = $1 and key = $2`,
      [actorId, key.toLowerCase()],
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  const expectForbidden = (res: HttpResult) => {
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body.outcome, JSON.stringify(res.body)).toBe('forbidden');
  };

  beforeAll(async () => {
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    process.env.NODE_ENV = 'test';
    const config = loadConfig();
    app = await buildServer({ config, dbHandle });
    const adminExternal = `${TAG}-admin-seed`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId: adminExternal, roleLevel: 'admin' });
    actorIds.push(id);
    const cookie = await loginAs(app, adminExternal);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    expect(boot.statusCode, boot.body).toBe(200);
    admin = { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  });

  afterAll(async () => {
    if (app) await app.close();
    if (migrate) {
      if (actorIds.length > 0) {
        await sql('delete from log_explorer.investigation where workspace_id = $1 and owner_actor_id = any($2)', [WORKSPACE_ID, actorIds]);
        await sql('delete from improvement.item_event where workspace_id = $1 and actor_id = any($2)', [WORKSPACE_ID, actorIds]);
        await sql('delete from improvement.item_target where workspace_id = $1 and item_id in (select id from improvement.item where workspace_id = $1 and created_by = any($2))', [WORKSPACE_ID, actorIds]);
        await sql('delete from improvement.item where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
      }
      if (datasetIds.length > 0) {
        await sql('delete from log_datasets.dataset where workspace_id = $1 and id = any($2)', [WORKSPACE_ID, datasetIds]);
      }
      if (layoutIds.length > 0) {
        await sql('delete from eqv.layout_revision where workspace_id = $1 and layout_id = any($2)', [WORKSPACE_ID, layoutIds]);
        await sql('delete from eqv.layout_draft where workspace_id = $1 and layout_id = any($2)', [WORKSPACE_ID, layoutIds]);
      }
      if (modelIds.length > 0) {
        await sql('delete from knowledge.search_outbox where workspace_id = $1', [WORKSPACE_ID]);
        await sql('delete from knowledge.object_access_rule where workspace_id = $1 and target_id = any($2)', [WORKSPACE_ID, modelIds]);
        const client = await migrate.pool.connect();
        try {
          await client.query('begin');
          await client.query('alter table knowledge.draft_review disable trigger draft_review_append_only');
          await client.query('alter table knowledge.draft_revision disable trigger draft_revision_append_only');
          await client.query('delete from knowledge.draft_review where workspace_id = $1 and draft_id in (select id from knowledge.draft where workspace_id = $1 and owner_model_id = any($2))', [WORKSPACE_ID, modelIds]);
          await client.query('delete from knowledge.draft_revision where workspace_id = $1 and draft_id in (select id from knowledge.draft where workspace_id = $1 and owner_model_id = any($2))', [WORKSPACE_ID, modelIds]);
          await client.query('alter table knowledge.draft_review enable trigger draft_review_append_only');
          await client.query('alter table knowledge.draft_revision enable trigger draft_revision_append_only');
          await client.query('commit');
        } catch (error) {
          await client.query('rollback');
          throw error;
        } finally {
          client.release();
        }
        await sql('delete from knowledge.draft where workspace_id = $1 and owner_model_id = any($2)', [WORKSPACE_ID, modelIds]);
        await sql('delete from knowledge.knowledge_item_revision where workspace_id = $1 and item_id in (select id from knowledge.knowledge_item where workspace_id = $1 and owner_model_id = any($2))', [WORKSPACE_ID, modelIds]);
        await sql('delete from knowledge.knowledge_item where workspace_id = $1 and owner_model_id = any($2)', [WORKSPACE_ID, modelIds]);
        await sql('delete from knowledge.equipment_model where workspace_id = $1 and id = any($2)', [WORKSPACE_ID, modelIds]);
      }
      if (vendorIds.length > 0) {
        await sql('delete from knowledge.vendor where workspace_id = $1 and id = any($2)', [WORKSPACE_ID, vendorIds]);
      }
      if (actorIds.length > 0) {
        await sql('delete from core.api_tokens where workspace_id = $1 and (actor_id = any($2) or created_by = any($2))', [WORKSPACE_ID, actorIds]);
        await sql('delete from core.idempotency_keys where actor_id = any($1)', [actorIds]);
        await sql('delete from core.audit_log where workspace_id = $1 and actor_id = any($2)', [WORKSPACE_ID, actorIds]);
        await sql('delete from permission.permission_grants where workspace_id = $1 and (actor_id = any($2) or granted_by_actor_id = any($2))', [WORKSPACE_ID, actorIds]);
        await sql('delete from core.sessions where actor_id = any($1)', [actorIds]);
        await sql('delete from core.actors where id = any($1)', [actorIds]);
      }
      await migrate.pool.end();
    }
    if (dbHandle) await dbHandle.pool.end();
  });

  const cases: ReadonlyArray<{ name: string; prepare: () => Promise<PreparedCase> }> = [
    {
      name: 'log-knowledge access-rule change (role lowered while waiting on target lock)',
      prepare: async () => {
        const { person: accessAdmin } = await person('admin');
        const { person: grantee } = await person('developer');
        const { modelId } = await seedVendorAndModel('access');
        const idempotencyKey = randomUUID();
        const input = { targetKind: 'model', targetId: modelId, granteeId: grantee.id, effect: 'allow', validUntil: null };
        return {
          actorId: accessAdmin.id,
          idempotencyKey,
          // `logKnowledge.accessRuleAdd` has concurrency: 'none'; `handle` waits on `lockTarget` (`knowledge.equipment_model FOR UPDATE`).
          lock: ['select 1 from knowledge.equipment_model where id = $1 for update', [modelId]],
          call: () => postSessionAction(accessAdmin, 'logKnowledge.accessRuleAdd', input, idempotencyKey),
          revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [accessAdmin.id]),
          restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [accessAdmin.id]),
          expectRefusedHttp: expectForbidden,
          auditEventType: 'knowledge.access.rule_added',
          assertNoDomainWrite: async () => {
            const rows = await sql(
              'select rule_id from knowledge.object_access_rule where workspace_id = $1 and target_id = $2 and grantee_id = $3',
              [WORKSPACE_ID, modelId, grantee.id],
            );
            expect(rows.rows).toEqual([]);
          },
          assertDomainWritten: async () => {
            const rows = await sql(
              'select rule_id from knowledge.object_access_rule where workspace_id = $1 and target_id = $2 and grantee_id = $3',
              [WORKSPACE_ID, modelId, grantee.id],
            );
            expect(rows.rows).toHaveLength(1);
          },
        };
      },
    },
    {
      name: 'log-knowledge Item review approval (capability revoked while waiting on owner lock)',
      prepare: async () => {
        const { person: author } = await person('developer', 'knowledge.draft.create');
        const { person: reviewer, grantId } = await person('developer', 'knowledge.item.publish');
        const { modelId } = await seedVendorAndModel('review');
        const proposal = { ownerModelId: modelId, typeCode: 'anomaly', title: `${TAG} review title`, observation: 'observed detail' };
        const created = await postSessionAction(author, 'logKnowledge.draftCreate', { proposalType: 'create', proposal }, randomUUID());
        expect(created.body.outcome, JSON.stringify(created.body)).toBe('ok');
        const draftId = (created.body.data as { id: string }).id;
        const createdVersion = created.body.version as string;
        const submitted = await postSessionAction(author, 'logKnowledge.draftSubmit', { id: draftId }, randomUUID(), createdVersion);
        expect(submitted.body.outcome, JSON.stringify(submitted.body)).toBe('ok');
        const submittedVersion = submitted.body.version as string;
        const approvedDigest = (submitted.body.data as { payloadDigest: string }).payloadDigest;
        const idempotencyKey = randomUUID();
        const input = { id: draftId, approvedDigest, rationale: 'approved after check' };
        return {
          actorId: reviewer.id,
          idempotencyKey,
          // `currentVersion` locks only `knowledge.draft`; `handle` -> `publishCreate` -> `checkOwner` locks `knowledge.equipment_model FOR SHARE` after step 7.
          lock: ['select 1 from knowledge.equipment_model where id = $1 for update', [modelId]],
          call: () => postSessionAction(reviewer, 'logKnowledge.draftApprove', input, idempotencyKey, submittedVersion),
          revoke: () => revokeCapabilityGrant(migrate, grantId as string, admin.id),
          restore: () => grantCapability(migrate, WORKSPACE_ID, reviewer.id, 'knowledge.item.publish', null, admin.id),
          expectRefusedHttp: expectForbidden,
          auditEventType: 'knowledge.draft.approved',
          assertNoDomainWrite: async () => {
            const items = await sql('select id from knowledge.knowledge_item where workspace_id = $1 and owner_model_id = $2', [WORKSPACE_ID, modelId]);
            const reviews = await sql('select id from knowledge.draft_review where workspace_id = $1 and draft_id = $2', [WORKSPACE_ID, draftId]);
            const draft = await sql('select status from knowledge.draft where workspace_id = $1 and id = $2', [WORKSPACE_ID, draftId]);
            expect(items.rows).toEqual([]);
            expect(reviews.rows).toEqual([]);
            expect(draft.rows[0]?.status).toBe('submitted');
          },
          assertDomainWritten: async () => {
            const items = await sql('select id from knowledge.knowledge_item where workspace_id = $1 and owner_model_id = $2', [WORKSPACE_ID, modelId]);
            const reviews = await sql('select id from knowledge.draft_review where workspace_id = $1 and draft_id = $2', [WORKSPACE_ID, draftId]);
            expect(items.rows).toHaveLength(1);
            expect(reviews.rows).toHaveLength(1);
          },
        };
      },
    },
    {
      name: 'eqv publish (capability revoked while waiting on unique revision index)',
      prepare: async () => {
        const { person: publisher, grantId } = await person('developer', 'eqv.layout.publish');
        const layoutId = `${TAG}-layout`;
        layoutIds.push(layoutId);
        const doc = layoutFixture(layoutId);
        const checked = checkEquipmentLayout(layoutId, doc);
        if (!checked.ok) throw new Error('layout fixture failed validation');
        const revision = await layoutRevision(checked.layout as EquipmentLayoutDocument);
        const draftRes = await sql(
          `insert into eqv.layout_draft (workspace_id, layout_id, document, created_by, updated_by)
           values ($1, $2, $3::jsonb, $4, $4) returning version`,
          [WORKSPACE_ID, layoutId, JSON.stringify(checked.layout), admin.id],
        );
        const expectedVersion = String(draftRes.rows[0]?.version);
        const idempotencyKey = randomUUID();
        return {
          actorId: publisher.id,
          idempotencyKey,
          // `currentVersion` locks only `eqv.layout_draft`; `handle` -> `insertRevision` blocks on the uncommitted unique `(workspace_id, layout_id, revision)` tuple after step 7.
          lock: [
            `insert into eqv.layout_revision (workspace_id, layout_id, revision, document, published_by)
             values ($1, $2, $3, $4::jsonb, $5)`,
            [WORKSPACE_ID, layoutId, revision, JSON.stringify(checked.layout), admin.id],
          ],
          call: () => postSessionAction(publisher, 'eqv.publishRevision', { layoutId }, idempotencyKey, expectedVersion),
          revoke: () => revokeCapabilityGrant(migrate, grantId as string, admin.id),
          restore: () => grantCapability(migrate, WORKSPACE_ID, publisher.id, 'eqv.layout.publish', null, admin.id),
          expectRefusedHttp: expectForbidden,
          auditEventType: 'eqv.layout.revision_published',
          assertNoDomainWrite: async () => {
            const rows = await sql('select id from eqv.layout_revision where workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId]);
            expect(rows.rows).toEqual([]);
          },
          assertDomainWritten: async () => {
            const rows = await sql('select id from eqv.layout_revision where workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId]);
            expect(rows.rows).toHaveLength(1);
          },
        };
      },
    },
    {
      name: 'log-datasets dataset update (capability revoked while waiting on updated_by FK lock)',
      prepare: async () => {
        const { person: editor, grantId } = await person('developer', 'dataset.manage');
        const dsRes = await sql(
          `insert into log_datasets.dataset (workspace_id, name, purpose, owner_actor_id, share_scope, created_by, updated_by)
           values ($1, $2, 'original', $3, 'workspace', $3, $3) returning id, row_version`,
          [WORKSPACE_ID, `${TAG} original dataset`, admin.id],
        );
        const datasetId = dsRes.rows[0]?.id as string;
        const expectedVersion = String(dsRes.rows[0]?.row_version);
        datasetIds.push(datasetId);
        const idempotencyKey = randomUUID();
        const nextName = `${TAG} updated dataset`;
        return {
          actorId: editor.id,
          idempotencyKey,
          // `currentVersion` locks only `log_datasets.dataset`; `handle` -> `patchDataset` changes `updated_by` from `admin.id` to `editor.id` (FK `FOR KEY SHARE` on `core.actors`), blocking on `FOR UPDATE` after step 7.
          lock: ['select 1 from core.actors where id = $1 for update', [editor.id]],
          call: () => postSessionAction(editor, 'logDataset.datasetUpdate', { id: datasetId, name: nextName }, idempotencyKey, expectedVersion),
          revoke: () => revokeCapabilityGrant(migrate, grantId as string, admin.id),
          restore: () => grantCapability(migrate, WORKSPACE_ID, editor.id, 'dataset.manage', null, admin.id),
          expectRefusedHttp: expectForbidden,
          auditEventType: 'dataset.updated',
          assertNoDomainWrite: async () => {
            const rows = await sql('select name, row_version from log_datasets.dataset where workspace_id = $1 and id = $2', [WORKSPACE_ID, datasetId]);
            expect(rows.rows[0]).toEqual({ name: `${TAG} original dataset`, row_version: 1 });
          },
          assertDomainWritten: async () => {
            const rows = await sql('select name, row_version from log_datasets.dataset where workspace_id = $1 and id = $2', [WORKSPACE_ID, datasetId]);
            expect(rows.rows[0]).toEqual({ name: nextName, row_version: 2 });
          },
        };
      },
    },
    {
      name: 'improvement-items create (capability revoked while waiting on item_counter lock)',
      prepare: async () => {
        const { person: author, grantId } = await person('developer', 'improvement.manage');
        await sql(
          `insert into improvement.item_counter (workspace_id, last_item_no) values ($1, 0) on conflict (workspace_id) do nothing`,
          [WORKSPACE_ID],
        );
        const idempotencyKey = randomUUID();
        const input = { problem: `${TAG} improvement problem`, origin: { menuId: 'analysis-workspace', context: { range: 'last-7d' } } };
        return {
          actorId: author.id,
          idempotencyKey,
          // `improvement.itemCreate` has concurrency: 'none'; `handle` waits on `improvement.item_counter` in `allocateImprovementItemNo`.
          lock: ['select 1 from improvement.item_counter where workspace_id = $1 for update', [WORKSPACE_ID]],
          call: () => postSessionAction(author, 'improvement.itemCreate', input, idempotencyKey),
          revoke: () => revokeCapabilityGrant(migrate, grantId as string, admin.id),
          restore: () => grantCapability(migrate, WORKSPACE_ID, author.id, 'improvement.manage', null, admin.id),
          expectRefusedHttp: expectForbidden,
          auditEventType: 'improvement.item.created',
          assertNoDomainWrite: async () => {
            const rows = await sql('select id from improvement.item where workspace_id = $1 and created_by = $2', [WORKSPACE_ID, author.id]);
            expect(rows.rows).toEqual([]);
          },
          assertDomainWritten: async () => {
            const rows = await sql('select id from improvement.item where workspace_id = $1 and created_by = $2', [WORKSPACE_ID, author.id]);
            expect(rows.rows).toHaveLength(1);
          },
        };
      },
    },
    {
      name: 'log-explorer investigation create (API token revoked while waiting on owner FK lock)',
      prepare: async () => {
        const { person: investigator } = await person('developer', 'explorer.investigate');
        const prefix = randomUUID().replace(/-/g, '').slice(0, 8);
        const rawToken = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
        const tokRes = await sql(
          `insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by)
           values ($1, $2, 'personal', 'pre-commit-test', $3, $4, $5, $2) returning id`,
          [WORKSPACE_ID, investigator.id, prefix, hashToken(rawToken), ['explorer.investigate']],
        );
        const tokenId = tokRes.rows[0]?.id as string;
        const idempotencyKey = randomUUID();
        const input = {
          title: `${TAG} token investigation`,
          origin: 'standalone',
          sampleSet: { files: [{ fileRef: `s3://${TAG}/f1.log`, order: 1, sha256: HASH_A }], sourceOwner: 'fab-team' },
        };
        return {
          actorId: investigator.id,
          idempotencyKey,
          // `logExplorer.investigationCreate` has concurrency: 'none'; `handle` inserts into `log_explorer.investigation` with FK `owner_actor_id -> core.actors(id)`.
          lock: ['select 1 from core.actors where id = $1 for update', [investigator.id]],
          call: () => postTokenAction(rawToken, 'logExplorer.investigationCreate', input, idempotencyKey),
          revoke: () => sql('update core.api_tokens set revoked_at = now(), revoked_by = $2 where id = $1', [tokenId, admin.id]),
          restore: () => sql('update core.api_tokens set revoked_at = null, revoked_by = null where id = $1', [tokenId]),
          expectRefusedHttp: (res) => {
            expect(res.statusCode, JSON.stringify(res.body)).toBe(401);
            expect(res.body.code, JSON.stringify(res.body)).toBe('auth.token_invalid');
          },
          auditEventType: 'explorer.investigation.created',
          assertNoDomainWrite: async () => {
            const rows = await sql('select id from log_explorer.investigation where workspace_id = $1 and owner_actor_id = $2', [WORKSPACE_ID, investigator.id]);
            expect(rows.rows).toEqual([]);
          },
          assertDomainWritten: async () => {
            const rows = await sql('select id from log_explorer.investigation where workspace_id = $1 and owner_actor_id = $2', [WORKSPACE_ID, investigator.id]);
            expect(rows.rows).toHaveLength(1);
          },
        };
      },
    },
  ];

  it.each(cases)('$name', async ({ prepare }) => {
    const c = await prepare();
    await verifyRevokedDuringLockWait({
      pool: migrate.pool,
      lock: c.lock,
      call: c.call,
      revoke: c.revoke,
      restore: c.restore,
      assertRefused: async (res) => {
        c.expectRefusedHttp(res);
        await c.assertNoDomainWrite();
        expect(await countAudit(c.actorId, c.auditEventType)).toBe(0);
        expect(await countIdempotency(c.actorId, c.idempotencyKey)).toBe(0);
      },
      assertSucceeded: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body.outcome, JSON.stringify(res.body)).toBe('ok');
        expect(res.body.replayed).toBe(false);
        await c.assertDomainWritten(res);
        expect(await countAudit(c.actorId, c.auditEventType)).toBe(1);
        expect(await countIdempotency(c.actorId, c.idempotencyKey)).toBe(1);
      },
    });
  });
});
