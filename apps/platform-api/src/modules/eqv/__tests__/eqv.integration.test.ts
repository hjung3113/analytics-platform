// #1645 — the eqv module through the real `buildServer` over `app.inject`, against a real Postgres (throwaway DB only;
// `pnpm --filter @ap/platform-api test:integration`, app as platform_app, fixtures and cleanup as platform_migrate). Needs migration 0121.
// Actors differ in exactly the capability under test: nothing, `eqv.view`, `eqv.layout.edit`, `eqv.layout.publish`, and an Admin.

import { randomUUID } from 'node:crypto';

import type { EquipmentLayoutDocument } from '@eqv/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { grantCapability, revokeCapabilityGrant } from '../../../test-support/permissions-fixtures.js';
import { toCodeKey } from '../../log-knowledge/domain/code-key.js';
import { recordDraft } from '../audit.js';
import { insertDraft } from '../repositories/eqv-write.js';
import { cyclicLayoutFixture, layoutFixture } from './fixture.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `eqv${randomUUID().replace(/[^a-f]/g, '').slice(0, 6)}`;
// Reserve the last two characters for fixture suffixes within the 10-character equipment ID limit.
const EQ_PREFIX = `eq${randomUUID().slice(0, 6)}`;

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}
interface Answer {
  outcome: string;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- wire JSON read by path in assertions
  version?: string | null;
  fieldErrors?: { path: string[]; code: string }[];
}

const READS: [string, Record<string, unknown>][] = [
  ['eqv.layouts', {}],
  ['eqv.layoutDraft', { layoutId: 'any-layout' }],
  ['eqv.layoutRevisions', { layoutId: 'any-layout' }],
  ['eqv.layoutRevision', { layoutId: 'any-layout', revision: `sha256:${'a'.repeat(64)}` }],
  ['eqv.templates', {}],
  ['eqv.template', { templateId: 'any-template' }],
  ['eqv.equipment-options', {}],
];

describe.skipIf(!runIntegration)('eqv module (#1645)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let nobody: Person; // a developer without any eqv capability
  let viewer: Person; // eqv.view only
  let editor: Person; // eqv.layout.edit only
  let publisher: Person; // eqv.layout.publish only
  let allowedViewer: Person; // eqv.view plus an allow rule on the restricted Hub model
  let publicModelId: string;
  let hiddenModelId: string;
  const actorIds: string[] = [];
  let n = 0;
  let seq = 0;
  const layoutIds: string[] = [];

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });
  const newLayoutId = () => {
    const id = `${TAG}-l${seq++}`;
    layoutIds.push(id);
    return id;
  };

  async function person(roleLevel: 'admin' | 'developer', capability?: string): Promise<Person> {
    const externalId = `${TAG}-${roleLevel}-${n++}`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    if (capability) await grantCapability(dbHandle, WORKSPACE_ID, id, capability, null, admin.id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function read(endpoint: string, params: Record<string, unknown>, who: Person = admin): Promise<Answer> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { 'content-type': 'application/json', ...cookieHeader(who.cookie) },
      payload: JSON.stringify({ endpoint, context: {}, params }),
    });
    expect(res.statusCode).toBe(200);
    return res.json<Answer>();
  }

  async function act(action: string, input: Record<string, unknown>, opts: { who?: Person; expectedVersion?: string } = {}): Promise<Answer> {
    const who = opts.who ?? admin;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', ...cookieHeader(who.cookie), 'x-csrf-token': who.csrf },
      payload: JSON.stringify({
        action,
        context: {},
        input,
        idempotencyKey: randomUUID(),
        ...(opts.expectedVersion === undefined ? {} : { expectedVersion: opts.expectedVersion }),
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json<Answer>();
  }

  const auditRows = async (subjectType: string, eventType?: string) =>
    (
      await sql(
        `select event_type, subject_id, detail from core.audit_log where workspace_id = $1 and subject_type = $2 and actor_id = any($3) ${eventType ? 'and event_type = $4' : ''} order by created_at`,
        eventType ? [WORKSPACE_ID, subjectType, actorIds, eventType] : [WORKSPACE_ID, subjectType, actorIds],
      )
    ).rows as { event_type: string; subject_id: string; detail: Record<string, unknown> }[];
  const count = async (table: string, where: string, params: unknown[]) =>
    Number((await sql(`select count(*) from eqv.${table} where ${where}`, params)).rows[0].count);

  /** Creates a draft (expectedVersion '0') and returns its layout id. */
  async function createDraft(who: Person = admin, layoutId = newLayoutId()): Promise<string> {
    const answer = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { who, expectedVersion: '0' });
    expect(answer).toMatchObject({ outcome: 'ok', data: { layoutId } });
    return layoutId;
  }
  /** Draft → published Revision: returns [layoutId, revision]. */
  async function publishOne(id?: string): Promise<[string, string]> {
    const layoutId = await createDraft(admin, id);
    const answer = await act('eqv.publishRevision', { layoutId }, { expectedVersion: '1' });
    expect(answer).toMatchObject({ outcome: 'ok', data: { layoutId } });
    return [layoutId, answer.data.revision as string];
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();
    admin = await person('admin');
    nobody = await person('developer');
    viewer = await person('developer', 'eqv.view');
    editor = await person('developer', 'eqv.layout.edit');
    publisher = await person('developer', 'eqv.layout.publish');
    allowedViewer = await person('developer', 'eqv.view');
    const vendorId = (
      await sql(`insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id`, [
        WORKSPACE_ID,
        `${TAG}-v`,
        toCodeKey(`${TAG}-v`),
        admin.id,
      ])
    ).rows[0].id as string;
    const model = async (code: string) =>
      (
        await sql(`insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id`, [
          WORKSPACE_ID,
          vendorId,
          code,
          toCodeKey(code),
          admin.id,
        ])
      ).rows[0].id as string;
    publicModelId = await model(`${TAG}-m1`);
    hiddenModelId = await model(`${TAG}-m2`);
    await sql(`update knowledge.equipment_model set access_mode = 'restricted', row_version = row_version + 1 where id = $1`, [hiddenModelId]);
    await sql(`insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_id, effect, created_by) values ($1,'model',$2,$3,'allow',$4)`, [
      WORKSPACE_ID,
      hiddenModelId,
      allowedViewer.id,
      admin.id,
    ]);
  });

  beforeEach(async () => {
    await sql(`delete from core.rate_limits where key like any($1)`, [actorIds.map((id) => `${WORKSPACE_ID}:${id}%`)]);
  });

  afterAll(async () => {
    await sql('delete from eqv.template where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from eqv.layout_revision where workspace_id = $1 and published_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from eqv.layout_draft where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from eqv.equipment where workspace_id = $1 and equipment_id like $2', [WORKSPACE_ID, `${EQ_PREFIX}%`]);
    await sql('delete from knowledge.object_access_rule where workspace_id = $1 and grantee_id = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from knowledge.equipment_model where workspace_id = $1 and code like $2', [WORKSPACE_ID, `${TAG}%`]);
    await sql('delete from knowledge.vendor where workspace_id = $1 and code like $2', [WORKSPACE_ID, `${TAG}%`]);
    await sql('delete from core.idempotency_keys where actor_id = any($1)', [actorIds]);
    for (const [table, column] of [
      ['core.audit_log', 'actor_id'],
      ['permission.permission_grants', 'actor_id'],
      ['permission.permission_denies', 'actor_id'],
      ['core.sessions', 'actor_id'],
      ['core.actors', 'id'],
    ]) {
      await sql(`delete from ${table} where ${column} = any($1)`, [actorIds]);
    }
    await app?.close();
    await dbHandle?.close();
    await migrate?.close();
  });

  describe('permission: a denied call is refused on the server', () => {
    it.each(READS)('read %s without eqv.view → forbidden', async (endpoint, params) => {
      for (const who of [nobody, editor, publisher]) expect((await read(endpoint, params, who)).outcome, endpoint).toBe('forbidden');
    });

    it.each(READS)('read %s with eqv.view only is allowed', async (endpoint, params) => {
      expect((await read(endpoint, params, viewer)).outcome, endpoint).not.toBe('forbidden');
    });

    it('saveDraft needs eqv.layout.edit: nobody, a viewer and a publisher are refused and nothing is written', async () => {
      const layoutId = newLayoutId();
      for (const who of [nobody, viewer, publisher]) {
        expect((await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { who, expectedVersion: '0' })).outcome).toBe('forbidden');
      }
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(0);
    });

    it('publishRevision and promoteTemplate need eqv.layout.publish: an editor, a viewer and nobody are refused', async () => {
      const [layoutId, revision] = await publishOne();
      for (const who of [nobody, viewer, editor]) {
        expect((await act('eqv.publishRevision', { layoutId }, { who, expectedVersion: '1' })).outcome).toBe('forbidden');
        expect(
          (await act('eqv.promoteTemplate', { layoutId, revision, templateId: `${TAG}-t-denied`, name: 'x' }, { who })).outcome,
        ).toBe('forbidden');
      }
      expect(await count('template', 'workspace_id = $1 and template_id = $2', [WORKSPACE_ID, `${TAG}-t-denied`])).toBe(0);
    });

    it('promoteTemplate re-judges publishing after its Template lock wait: a grant revoked while queued → forbidden, nothing written', async () => {
      const [layoutId, revision] = await publishOne();
      const templateId = `${TAG}-t-queued`;
      const lastMinute = await person('developer');
      const grantId = await grantCapability(dbHandle, WORKSPACE_ID, lastMinute.id, 'eqv.layout.publish', null, admin.id);
      const holder = await migrate.pool.connect();
      let released = false;
      const release = async (command: 'commit' | 'rollback') => {
        if (released) return;
        released = true;
        await holder.query(command);
        holder.release();
      };
      try {
        await holder.query('begin');
        await holder.query(`select pg_advisory_xact_lock(hashtext('eqv.template'), hashtext($1))`, [`${WORKSPACE_ID}:${templateId}`]);
        const queued = act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'Queued' }, { who: lastMinute });
        // Barrier: the promotion transaction is blocked on exactly that lock (a waiting row in pg_locks), not merely started.
        const waiting = async () =>
          Number(
            (
              await sql(
                `select count(*) from pg_locks where locktype = 'advisory' and not granted
                   and classid::bigint = (hashtext('eqv.template')::bigint & 4294967295) and objid::bigint = (hashtext($1)::bigint & 4294967295)`,
                [`${WORKSPACE_ID}:${templateId}`],
              )
            ).rows[0].count,
          );
        for (let i = 0; i < 200 && (await waiting()) === 0; i++) await new Promise((r) => setTimeout(r, 25));
        expect(await waiting()).toBe(1);
        await revokeCapabilityGrant(dbHandle, grantId, admin.id);
        await release('commit');
        expect((await queued).outcome).toBe('forbidden');
      } finally {
        await release('rollback');
      }
      expect(await count('template', 'workspace_id = $1 and template_id = $2', [WORKSPACE_ID, templateId])).toBe(0);
      expect((await sql(`select count(*) from core.audit_log where actor_id = $1`, [lastMinute.id])).rows[0].count).toBe('0');
      expect((await sql(`select count(*) from core.idempotency_keys where actor_id = $1`, [lastMinute.id])).rows[0].count).toBe('0');
    });

    it('the viewerless audit projection releases no eqv subject, count or page to a console-only non-Admin', async () => {
      await publishOne(); // eqv_layout, eqv_layout_revision events by `admin`
      const [layoutId, revision] = await publishOne();
      expect((await act('eqv.promoteTemplate', { layoutId, revision, templateId: `${TAG}-t-audit`, name: 'Audit' })).outcome).toBe('ok');
      const adminExternal = (await sql('select external_id from core.actors where id = $1', [admin.id])).rows[0].external_id as string;
      const consoleOnly = await person('developer', 'workspace.admin'); // console:access, no eqv.view
      const trail = async (query: Record<string, unknown>) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/platform/audit-trail/search',
          headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...cookieHeader(consoleOnly.cookie) },
          payload: JSON.stringify(query),
        });
        expect(res.statusCode).toBe(200);
        return res.json<{ outcome: string; data: { items?: { target: { type: string } }[]; total?: number } | null }>();
      };
      // The rows exist in the log (the exclusion is of the projection, not of the write)…
      expect(Number((await sql(`select count(*) from core.audit_log where actor_id = $1 and subject_type like 'eqv\\_%'`, [admin.id])).rows[0].count)).toBeGreaterThan(0);
      // …but the console-only actor sees none: not by type, not by actor, not past the end, and the total excludes them.
      for (const type of ['eqv_layout', 'eqv_layout_revision', 'eqv_template']) {
        expect((await trail({ type })).outcome, type).toBe('empty');
      }
      expect((await trail({ actor: adminExternal })).outcome).toBe('empty');
      const everything = await trail({ pageSize: 100 });
      expect((everything.data?.items ?? []).filter((i) => i.target.type.startsWith('eqv_'))).toEqual([]);
      const pastEnd = await trail({ page: 100000, pageSize: 100 });
      expect(pastEnd.data?.items ?? []).toEqual([]);
      const eqvInLog = Number(
        (await sql(`select count(*) from core.audit_log where workspace_id = $1 and subject_type like 'eqv\\_%'`, [WORKSPACE_ID])).rows[0].count,
      );
      expect(eqvInLog).toBeGreaterThan(0);
    });

    it('a holder of the capability (not Admin) can use it', async () => {
      const layoutId = newLayoutId();
      expect((await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { who: editor, expectedVersion: '0' })).outcome).toBe('ok');
      expect((await act('eqv.publishRevision', { layoutId }, { who: publisher, expectedVersion: '1' })).outcome).toBe('ok');
    });
  });

  describe('saveDraft', () => {
    it('creates with expectedVersion 0 (first row has version 1), then saves with the version seen and bumps it', async () => {
      const layoutId = newLayoutId();
      const first = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '0' });
      expect(first).toMatchObject({ outcome: 'ok', version: '1', data: { layoutId, version: '1' } });
      expect(JSON.stringify(first.data)).not.toContain('components');
      const second = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '1' });
      expect(second).toMatchObject({ outcome: 'ok', version: '2' });
      // The draft's uuid never changes across saves.
      expect(second.data.id).toBe(first.data.id);
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(1);
    });

    it('answers conflict for a stale version and for 0 on an existing draft, and writes nothing', async () => {
      const layoutId = await createDraft();
      await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '1' });
      const stale = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '1' });
      expect(stale).toMatchObject({ outcome: 'conflict', version: '2' });
      const zero = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '0' });
      expect(zero).toMatchObject({ outcome: 'conflict', version: '2' });
      expect((await sql('select version from eqv.layout_draft where workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).rows[0].version).toBe(2);
    });

    it('a creation race: one creates, the other gets conflict, one row', async () => {
      const layoutId = newLayoutId();
      const [a, b] = await Promise.all([
        act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { who: admin, expectedVersion: '0' }),
        act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { who: editor, expectedVersion: '0' }),
      ]);
      expect([a.outcome, b.outcome].sort()).toEqual(['conflict', 'ok']);
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(1);
      expect(await auditRows('eqv_layout', 'eqv.layout.draft_created').then((rows) => rows.filter((r) => r.detail.layoutId === layoutId))).toHaveLength(1);
    });

    it('refuses a parentId cycle before anything is stored (EV#170)', async () => {
      const layoutId = newLayoutId();
      const answer = await act('eqv.saveDraft', { layoutId, document: cyclicLayoutFixture(layoutId) }, { expectedVersion: '0' });
      expect(answer.outcome).toBe('invalid');
      expect(answer.fieldErrors?.map((e) => e.code)).toContain('hierarchy-cycle');
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(0);
    });

    it('refuses a document id that differs from the layout id, and a Template document', async () => {
      const layoutId = newLayoutId();
      const mismatch = await act('eqv.saveDraft', { layoutId, document: layoutFixture(`${layoutId}-other`) }, { expectedVersion: '0' });
      expect(mismatch).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['document', 'id'], code: 'id_mismatch' }] });
      const template = { ...layoutFixture(layoutId), kind: 'template', roleCardinality: {} };
      expect((await act('eqv.saveDraft', { layoutId, document: template }, { expectedVersion: '0' })).outcome).toBe('invalid');
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(0);
    });

    it('writes one audit row per write with ids and versions only (subject id = the draft uuid)', async () => {
      const layoutId = newLayoutId();
      const first = await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '0' });
      await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '1' });
      const rows = (await auditRows('eqv_layout')).filter((r) => r.detail.layoutId === layoutId);
      expect(rows.map((r) => [r.event_type, r.detail])).toEqual([
        ['eqv.layout.draft_created', { layoutId, version: 1 }],
        ['eqv.layout.draft_saved', { layoutId, version: 2 }],
      ]);
      expect(rows.every((r) => r.subject_id === first.data.id)).toBe(true);
    });

    it('rolls the audit row back with the transaction', async () => {
      const layoutId = newLayoutId();
      await expect(
        dbHandle.db.transaction(async (tx) => {
          const row = await insertDraft(tx, { workspaceId: WORKSPACE_ID, layoutId, document: layoutFixture(layoutId) as EquipmentLayoutDocument, actorId: admin.id });
          await recordDraft({ tx, actor: { actor_id: admin.id, workspace_id: WORKSPACE_ID, role_level: 'admin' }, type: 'created', subjectId: row.id, layoutId, version: 1, summary: 'rollback probe' });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await count('layout_draft', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(0);
      expect((await auditRows('eqv_layout')).filter((r) => r.detail.layoutId === layoutId)).toHaveLength(0);
    });
  });

  describe('publishRevision', () => {
    it('publishes the draft the author saw as an immutable Revision (hash of the validated layout)', async () => {
      const layoutId = await createDraft();
      const answer = await act('eqv.publishRevision', { layoutId }, { expectedVersion: '1' });
      expect(answer).toMatchObject({ outcome: 'ok', version: '1', data: { layoutId, created: true } });
      expect(answer.data.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(JSON.stringify(answer.data)).not.toContain('components');
      const row = await read('eqv.layoutRevision', { layoutId, revision: answer.data.revision });
      expect(row).toMatchObject({ outcome: 'ok', data: { id: answer.data.id, layoutId, revision: answer.data.revision } });
      expect((await read('eqv.layoutRevisions', { layoutId })).data.rows).toHaveLength(1);
    });

    it('is idempotent on the same hash: ok with the existing Revision, one row, one audit row', async () => {
      const layoutId = await createDraft();
      const first = await act('eqv.publishRevision', { layoutId }, { expectedVersion: '1' });
      const again = await act('eqv.publishRevision', { layoutId }, { expectedVersion: '1' });
      expect(again).toMatchObject({ outcome: 'ok', data: { id: first.data.id, revision: first.data.revision, created: false } });
      expect(await count('layout_revision', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(1);
      expect((await auditRows('eqv_layout_revision', 'eqv.layout.revision_published')).filter((r) => r.detail.layoutId === layoutId)).toHaveLength(1);
    });

    it('answers conflict for a draft version the author did not see, and not_found without a draft', async () => {
      const layoutId = await createDraft();
      await act('eqv.saveDraft', { layoutId, document: layoutFixture(layoutId) }, { expectedVersion: '1' });
      expect(await act('eqv.publishRevision', { layoutId }, { expectedVersion: '1' })).toMatchObject({ outcome: 'conflict', version: '2' });
      expect(await count('layout_revision', 'workspace_id = $1 and layout_id = $2', [WORKSPACE_ID, layoutId])).toBe(0);
      expect((await act('eqv.publishRevision', { layoutId: newLayoutId() }, { expectedVersion: '1' })).outcome).toBe('not_found');
    });
  });

  describe('promoteTemplate', () => {
    it('promotes a published Revision to a Template, with the audit row and the source pointer', async () => {
      // EQV natural keys accept UUID spelling when the first hex digit is a letter.
      const [layoutId, revision] = await publishOne(`a${randomUUID().slice(1)}`);
      const templateId = `a${randomUUID().slice(1)}`;
      const answer = await act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'My template' });
      expect(answer).toMatchObject({ outcome: 'ok', data: { templateId } });
      const detail = await read('eqv.template', { templateId });
      expect(detail.data).toMatchObject({ templateId, name: 'My template', promotedFromLayoutId: layoutId, promotedFromRevision: revision });
      expect(detail.data.document).toMatchObject({ kind: 'template', id: templateId, promotedFrom: { layoutId, layoutRevision: revision } });
      expect((await read('eqv.templates', {})).data.rows.map((r: { templateId: string }) => r.templateId)).toContain(templateId);
      const rows = (await auditRows('eqv_template')).filter((r) => r.detail.templateId === templateId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ event_type: 'eqv.template.promoted', subject_id: answer.data.id, detail: { templateId, layoutId, revision } });
    });

    it('refuses a bundled Template id, a duplicate id, an unknown Revision and a draft-only layout', async () => {
      const [layoutId, revision] = await publishOne();
      expect(await act('eqv.promoteTemplate', { layoutId, revision, templateId: 'cluster-single', name: 'x' })).toMatchObject({
        outcome: 'invalid',
        fieldErrors: [{ path: ['templateId'], code: 'bundled_template_id' }],
      });
      const templateId = `${TAG}-dup`;
      expect((await act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'one' })).outcome).toBe('ok');
      expect(await act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'two' })).toMatchObject({
        outcome: 'invalid',
        fieldErrors: [{ path: ['templateId'], code: 'duplicate' }],
      });
      expect(await act('eqv.promoteTemplate', { layoutId, revision: `sha256:${'b'.repeat(64)}`, templateId: `${TAG}-none`, name: 'x' })).toMatchObject({
        outcome: 'invalid',
        fieldErrors: [{ path: ['revision'], code: 'not_found' }],
      });
      const draftOnly = await createDraft();
      expect((await act('eqv.promoteTemplate', { layoutId: draftOnly, revision, templateId: `${TAG}-nodraft`, name: 'x' })).outcome).toBe('invalid');
      expect(await count('template', 'workspace_id = $1 and template_id = any($2)', [WORKSPACE_ID, [`${TAG}-none`, `${TAG}-nodraft`, 'cluster-single']])).toBe(0);
    });
  });

  describe('reads', () => {
    it('lists drafts and answers empty for an unknown draft', async () => {
      const layoutId = await createDraft();
      const list = await read('eqv.layouts', {});
      expect(list.data.rows.map((r: { layoutId: string }) => r.layoutId)).toContain(layoutId);
      const draft = await read('eqv.layoutDraft', { layoutId });
      expect(draft).toMatchObject({ outcome: 'ok', data: { layoutId, version: '1' } });
      expect((await read('eqv.layoutDraft', { layoutId: newLayoutId() })).outcome).toBe('empty');
    });

    it('answers a bad id as an error, not an empty page', async () => {
      expect((await read('eqv.layoutDraft', { layoutId: 'Bad Id' })).outcome).toBe('error');
    });

    it('eqv.template answers only the declared TemplateRead keys, without workspaceId or createdBy', async () => {
      const [layoutId, revision] = await publishOne();
      const templateId = `${TAG}-t-keys`;
      const promoted = await act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'Exact keys' });
      expect(promoted.outcome).toBe('ok');
      const answer = await read('eqv.template', { templateId }, viewer);
      expect(answer.outcome).toBe('ok');
      expect(Object.keys(answer.data).sort()).toEqual([
        'createdAt',
        'document',
        'id',
        'name',
        'promotedFromLayoutId',
        'promotedFromRevision',
        'templateId',
      ]);
      expect(answer.data).toMatchObject({
        id: promoted.data.id,
        templateId,
        name: 'Exact keys',
        promotedFromLayoutId: layoutId,
        promotedFromRevision: revision,
      });
      expect(answer.data.document).toMatchObject({ kind: 'template', id: templateId, promotedFrom: { layoutId, layoutRevision: revision } });
      expect(typeof answer.data.createdAt).toBe('string');
      expect((await read('eqv.template', { templateId: `${TAG}-t-missing` }, viewer)).outcome).toBe('empty');
      expect((await read('eqv.template', { templateId: 'Bad Id' }, viewer)).outcome).toBe('error');
    });

    it('equipment options answer exactly { options: [{ id, label, dataRange: null }] }', async () => {
      const eq1 = `${EQ_PREFIX}1`;
      await sql('insert into eqv.equipment (workspace_id, equipment_id, label, model_id) values ($1, $2, $3, $4)', [WORKSPACE_ID, eq1, 'Synthetic one', publicModelId]);
      const answer = await read('eqv.equipment-options', {}, viewer);
      expect(answer.outcome).toBe('ok');
      expect(Object.keys(answer.data)).toEqual(['options']);
      const mine = (answer.data.options as { id: string }[]).filter((o) => o.id.startsWith(EQ_PREFIX));
      expect(mine).toEqual([{ id: eq1, label: 'Synthetic one', dataRange: null }]);
    });

    it('equipment options leave out equipment of a Hub model hidden from the viewer, like a missing one (#1878)', async () => {
      const visPublic = `${EQ_PREFIX}vp`;
      const visHidden = `${EQ_PREFIX}vh`;
      await sql('insert into eqv.equipment (workspace_id, equipment_id, label, model_id) values ($1, $2, $3, $4), ($1, $5, $6, $7)', [
        WORKSPACE_ID,
        visPublic,
        'Visible public',
        publicModelId,
        visHidden,
        'Visible hidden',
        hiddenModelId,
      ]);
      const mine = async (who: Person) => {
        const answer = await read('eqv.equipment-options', {}, who);
        expect(answer.outcome).toBe('ok');
        return (answer.data.options as { id: string; label: string }[]).filter((o) => o.id.startsWith(`${EQ_PREFIX}v`));
      };
      // No access to the restricted model: neither its id nor its label appears anywhere in the answer.
      const denied = await mine(viewer);
      expect(denied.map((o) => o.id)).toEqual([visPublic]);
      expect(JSON.stringify(await read('eqv.equipment-options', {}, viewer))).not.toContain(visHidden);
      // An allow rule on the restricted model makes both visible.
      expect((await mine(allowedViewer)).map((o) => o.id)).toEqual([visHidden, visPublic]);
    });
  });

  describe('permission wall: Revisions and Templates cannot change', () => {
    it('platform_app can neither update nor delete a Revision or a Template, and cannot change a draft identity', async () => {
      const [layoutId, revision] = await publishOne();
      const templateId = `${TAG}-wall`;
      await act('eqv.promoteTemplate', { layoutId, revision, templateId, name: 'wall' });
      const run = (text: string, params: unknown[]) => dbHandle.pool.query(text, params);
      await expect(run(`update eqv.layout_revision set document = '{}'::jsonb where workspace_id = $1 and layout_id = $2`, [WORKSPACE_ID, layoutId])).rejects.toThrow(/permission denied/);
      await expect(run(`delete from eqv.layout_revision where workspace_id = $1 and layout_id = $2`, [WORKSPACE_ID, layoutId])).rejects.toThrow(/permission denied/);
      await expect(run(`update eqv.template set name = 'x' where workspace_id = $1 and template_id = $2`, [WORKSPACE_ID, templateId])).rejects.toThrow(/permission denied/);
      await expect(run(`delete from eqv.template where workspace_id = $1 and template_id = $2`, [WORKSPACE_ID, templateId])).rejects.toThrow(/permission denied/);
      await expect(run(`update eqv.layout_draft set layout_id = 'moved' where workspace_id = $1 and layout_id = $2`, [WORKSPACE_ID, layoutId])).rejects.toThrow(/permission denied/);
      // Decision D2 (#1658): the runtime role may INSERT the four columns `eqv.registerEquipment` writes, and nothing else on `eqv.equipment`.
      const equipmentId = `${EQ_PREFIX}w`;
      await run(`insert into eqv.equipment (workspace_id, equipment_id, label, model_id) values ($1, $2, 'x', $3)`, [WORKSPACE_ID, equipmentId, randomUUID()]);
      await expect(run(`insert into eqv.equipment (workspace_id, equipment_id, label, model_id, created_at) values ($1, $2, 'x', $3, now())`, [WORKSPACE_ID, `${equipmentId}2`, randomUUID()])).rejects.toThrow(/permission denied/);
      await expect(run(`update eqv.equipment set label = 'y' where workspace_id = $1 and equipment_id = $2`, [WORKSPACE_ID, equipmentId])).rejects.toThrow(/permission denied/);
      await expect(run(`delete from eqv.equipment where workspace_id = $1 and equipment_id = $2`, [WORKSPACE_ID, equipmentId])).rejects.toThrow(/permission denied/);
    });
  });
});
