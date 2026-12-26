// Review regressions for #1504. Real Fastify + platform_app/Postgres; lane-only execution after migrations.
import { randomUUID } from 'node:crypto';
import { getTableColumns } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { knowledgeDrafts } from '../../../db/schema/knowledge.js';
import { driverError } from '../../../lib/pg-unique-violation.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { createRuleCoveragePort } from '../../log-rules/index.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { draftEvidenceIntake } from '../draft-evidence-intake.js';
import { createCheckService } from '../../permissions/check-service.js';
import { logKnowledgeContribution } from '../index.js';
import { knowledgeLookup } from '../knowledge-lookup.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { insertJob, insertRows } from '../repositories/import-repo.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WS = process.env.WORKSPACE_ID ?? '';
const TAG = `AF${randomUUID().slice(0, 8).toUpperCase()}`;
interface Person { id: string; cookie: string; csrf: string }
interface Answer {
  outcome: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assert the real wire envelope by path
  data: any;
  version: string;
  fieldErrors: { path: string[]; code: string }[];
  replayed: boolean;
}
const clean = (a: Answer) => ({ ...a, correlationId: undefined });

it.each(['ready', 'empty', 'failed'] as const)('uses and releases one read transaction for a %s detail query', async scenario => {
  const actor = { workspace_id: randomUUID(), actor_id: randomUUID(), role_level: 'admin' } as const;
  const draftId = randomUUID();
  const at = '2030-01-01T00:00:00.000Z';
  const fixture: Partial<typeof knowledgeDrafts.$inferSelect> = {
    id: draftId,
    workspaceId: actor.workspace_id,
    submitterActorId: randomUUID(),
    proposalType: 'revise',
    status: 'submitted',
    targetItemId: randomUUID(),
    rowVersion: 3,
  };
  const draftRow = Object.keys(getTableColumns(knowledgeDrafts)).map(key => {
    if (key === 'createdAt' || key === 'updatedAt') return at;
    return fixture[key as keyof typeof fixture] ?? null;
  });
  const failure = new Error('fixture read failed');
  const read = ({ text }: { text: string }) => {
    if (text.includes('from "core"."actors"')) return { rows: [[actor.role_level]] };
    if (text.includes('from "knowledge"."draft" ')) {
      return { rows: scenario === 'empty' ? [] : [[...draftRow, {}, 'Example', null]] };
    }
    if (text.includes('from "knowledge"."draft_revision"')) {
      if (scenario === 'failed') throw failure;
      return { rows: [[1, 'a'.repeat(64), actor.actor_id, at]] };
    }
    if (text.includes('from "knowledge"."knowledge_item"')) return { rows: [[5, 2]] };
    return { rows: [] };
  };
  const trace: string[] = [];
  const release = vi.fn(() => trace.push('release'));
  const query = vi.fn(async (statement: { text: string }) => {
    trace.push(statement.text);
    return read(statement);
  });
  const { db, pool, close } = createDb('postgres://fixture@localhost/fixture');
  const poolQuery = vi.fn(async (statement: { text: string }) => read(statement));
  const connect = vi.fn(async () => ({ query, release }));
  Object.assign(pool, { connect, query: poolQuery });
  try {
    const registry = createMenuDispatchRegistry([logKnowledgeContribution({ db, checkService: createCheckService({ db }) })]);
    const endpoint = defined(registry.endpoint('logKnowledge.draftDetail'));
    const result = endpoint.handle({
      actor, params: { draftId }, context: {}, scopes: [], sessionVersion: async () => '', correlationId: 'detail-query',
    });
    if (scenario === 'failed') {
      expect(await Promise.resolve(result).catch(driverError)).toBe(failure);
    } else {
      expect(await result).toMatchObject({ outcome: 'ok', data: scenario === 'empty' ? null : {
        draft: { id: draftId, version: '3', createdAt: at },
        revisions: [{ revNo: 1, createdAt: at }],
        targetItemVersion: 5,
        targetLatestRevisionNo: 2,
      } });
    }
    expect(poolQuery.mock.calls.length, 'detail statements must use the checked-out connection').toBe(0);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(trace[0]).toBe('begin isolation level repeatable read read only');
    expect(trace).toEqual(expect.arrayContaining([
      expect.stringContaining('from "permission"."permission_denies"'),
      expect.stringContaining('from "permission"."permission_grants"'),
      expect.stringContaining('from "knowledge"."draft" '),
    ]));
    const projections = trace.filter(statement => /from "knowledge"\."(draft_revision|draft_review|knowledge_item)"/.test(statement)
      && !statement.includes('from "knowledge"."draft" '));
    expect(projections).toEqual(scenario === 'ready' ? [
      expect.stringContaining('from "knowledge"."draft_revision"'),
      expect.stringContaining('from "knowledge"."draft_review"'),
      expect.stringContaining('from "knowledge"."knowledge_item"'),
    ] : scenario === 'failed' ? [expect.stringContaining('from "knowledge"."draft_revision"')] : []);
    expect(trace.slice(-2)).toEqual([scenario === 'failed' ? 'rollback' : 'commit', 'release']);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  } finally {
    await close();
  }
});

it.each(['user', 'missing'] as const)('uses the current actor record for draft detail (%s)', async roleLevel => {
  const actor = { workspace_id: randomUUID(), actor_id: randomUUID(), role_level: 'admin' } as const;
  const draftId = randomUUID();
  const at = '2030-01-01T00:00:00.000Z';
  const fixture: Partial<typeof knowledgeDrafts.$inferSelect> = {
    id: draftId, workspaceId: actor.workspace_id, submitterActorId: actor.actor_id,
    status: 'submitted', proposalType: 'revise', targetItemId: randomUUID(), createdAt: new Date(at), updatedAt: new Date(at),
  };
  const draftRow = Object.keys(getTableColumns(knowledgeDrafts)).map(key => fixture[key as keyof typeof fixture] ?? null);
  const query = vi.fn(async ({ text }: { text: string }, _params: unknown[]) => {
    if (text.includes('from "core"."actors"')) return { rows: roleLevel === 'missing' ? [] : [[roleLevel]] };
    if (text.includes('from "knowledge"."draft" ')) return { rows: [[...draftRow, {}, 'Example', null]] };
    if (text.includes('from "knowledge"."knowledge_item"')) return { rows: [[5, 2]] };
    return { rows: [] };
  });
  const { db, pool, close } = createDb('postgres://fixture@localhost/fixture');
  const poolQuery = vi.fn(() => { throw new Error('fixture requires a checked-out connection'); });
  Object.assign(pool, { connect: async () => ({ query, release: vi.fn() }), query: poolQuery });
  try {
    const registry = createMenuDispatchRegistry([logKnowledgeContribution({ db, checkService: createCheckService({ db }) })]);
    const endpoint = defined(registry.endpoint('logKnowledge.draftDetail'));
    const result = await endpoint.handle({
      actor, params: { draftId }, context: {}, scopes: [], sessionVersion: async () => '', correlationId: 'detail-query',
    });
    expect(result).toMatchObject({ outcome: 'ok', data: roleLevel === 'missing' ? null : {
      draft: { id: draftId, submitterActorId: actor.actor_id }, targetItemVersion: null, targetLatestRevisionNo: null,
    } });
    expect(query.mock.calls).toContainEqual([
      expect.objectContaining({ text: expect.stringContaining('from "core"."actors"') }), [actor.actor_id, actor.workspace_id],
    ]);
    if (roleLevel === 'missing') {
      expect(query.mock.calls.map(([statement]) => statement.text)).toEqual([
        'begin isolation level repeatable read read only', expect.stringContaining('from "core"."actors"'), 'commit',
      ]);
    }
    expect(poolQuery).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it.each(['begin', 'commit', 'rollback'] as const)('releases the detail connection when %s fails', async phase => {
  const failure = new Error('fixture transaction statement failed');
  const trace: string[] = [];
  const query = vi.fn(async ({ text }: { text: string }) => {
    trace.push(text);
    if (text.split(' ')[0] === phase) throw failure;
    if (phase === 'rollback' && text.includes('from "knowledge"."draft" ')) throw new Error('fixture read failed');
    if (text.includes('from "core"."actors"')) return { rows: [['admin']] };
    return { rows: [] };
  });
  const release = vi.fn(() => trace.push('release'));
  const connect = vi.fn(async () => ({ query, release }));
  const { db, pool, close } = createDb('postgres://fixture@localhost/fixture');
  Object.assign(pool, { connect });
  try {
    const checkService = createCheckService({ db });
    const checkCapability = vi.spyOn(checkService, 'checkCapability');
    const registry = createMenuDispatchRegistry([logKnowledgeContribution({ db, checkService })]);
    const endpoint = defined(registry.endpoint('logKnowledge.draftDetail'));
    expect(await Promise.resolve(endpoint.handle({
      actor: { workspace_id: randomUUID(), actor_id: randomUUID(), role_level: 'admin' },
      params: { draftId: randomUUID() }, context: {}, scopes: [], sessionVersion: async () => '', correlationId: 'detail-query',
    })).catch(driverError)).toBe(failure);
    expect(connect).toHaveBeenCalledTimes(1);
    if (phase === 'begin') {
      expect(trace.slice(0, -1)).toEqual(['begin isolation level repeatable read read only']);
      expect(checkCapability).not.toHaveBeenCalled();
    }
    expect(release.mock.calls).toEqual([[true]]);
    expect(trace.slice(-2)).toEqual([
      phase === 'begin' ? 'begin isolation level repeatable read read only' : 'rollback', 'release',
    ]);
  } finally {
    await close();
  }
});

describe.skipIf(!(APP_URL && MIGRATE_URL && WS))('access review regressions (#1504)', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let viewer: Person;
  let manager: Person;
  const people: string[] = [];
  let serial = 0;
  let beforeRow: (() => Promise<void>) | undefined;
  let vendor: string;
  let processId: string;
  let model: string;
  let sw1: string;
  let sw2: string;
  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const headers = (p = viewer) => ({ cookie: `${SESSION_COOKIE_NAME}=${p.cookie}`, 'x-csrf-token': p.csrf });
  async function person(): Promise<Person> {
    const externalId = `${TAG}-${serial++}`;
    const { id } = await insertActorRow(db, { workspaceId: WS, externalId, roleLevel: 'admin' });
    people.push(id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  async function act(action: string, input: Record<string, unknown>, opts: { version?: string; key?: string; who?: Person } = {}): Promise<Answer> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/menu-action', headers: headers(opts.who), payload: {
      action: action.includes('.') ? action : `logKnowledge.${action}`, context: {}, input,
      idempotencyKey: opts.key ?? randomUUID(), ...(opts.version === undefined ? {} : { expectedVersion: opts.version }),
    } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }
  async function read(endpoint: string, params: Record<string, unknown>, who: Person = viewer): Promise<Answer> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: headers(who), payload: { endpoint, params, context: {} } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }
  const mode = (table: string, id: string) => sql(`update knowledge.${table} set access_mode = 'restricted', row_version = row_version + 1 where id = $1`, [id]);
  const ok = (a: Answer) => { expect(a.outcome, JSON.stringify(a)).toBe('ok'); return a; };
  async function publish() {
    const c = ok(await act('specDraftCreate', { modelId: model, sourceDocRef: { docLabel: 'Fixture spec', docVersion: '1' } }));
    const s = ok(await act('specDraftSave', { revisionId: c.data.revisionId, mode: 'append', modules: [{ name: 'Motor' }], events: [{ module: 'Motor', name: 'Start', fields: [], triggerRule: 'on start' }], relations: [] }, { version: c.data.version }));
    ok(await act('specPublish', { revisionId: c.data.revisionId }, { version: s.version }));
  }
  async function change(softwareId: string, endsBeforeSoftwareId?: string) {
    return ok(await act('specChangeAdd', { modelId: model, softwareId, ...(endsBeforeSoftwareId ? { endsBeforeSoftwareId } : {}), targetKind: 'event', target: { module: 'Motor', event: 'Start' }, changeKind: 'changed', change: { before: { name: 'Start', triggerRule: 'on start', detailDocRef: null }, after: { name: 'Start', triggerRule: 'on stop', detailDocRef: null } } }));
  }
  const proposal = () => ({ ownerModelId: model, typeCode: 'anomaly', title: `${TAG} item ${serial++}`, observation: 'Observed motor start' });
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL); migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db, logKnowledgeImport: { hooks: { beforeRow: async () => { await beforeRow?.(); } } } }); await app.ready();
    viewer = await person(); manager = await person();
    vendor = ok(await act('vendorCreate', { code: TAG, name: TAG })).data.id;
    await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'explorer.handoff',$3)", [WS, viewer.id, manager.id]);
  });
  beforeEach(async () => {
    beforeRow = undefined;
    await sql('delete from core.rate_limits where key like any($1)', [people.map((id) => `${WS}:${id}%`)]);
    const code = `${TAG}-${serial++}`;
    processId = ok(await act('processCreate', { code, name: `Fixture process ${serial}` })).data.id;
    model = ok(await act('modelCreate', { vendorId: vendor, code, name: code, processIds: [processId] })).data.id;
    sw1 = ok(await act('softwareCreate', { modelId: model, versionLabel: '1', name: 'First' })).data.id;
    sw2 = ok(await act('softwareCreate', { modelId: model, versionLabel: '2', name: 'Second' })).data.id;
  });
  afterAll(async () => {
    await sql('delete from core.rate_limits where key like any($1)', [people.map((id) => `${WS}:${id}%`)]);
    const client = await migrate.pool.connect();
    const mine = '(select id from knowledge.knowledge_item where created_by = any($1))';
    const revs = '(select id from knowledge.model_spec_revision where created_by = any($1))';
    const projects = '(select id from log_lifecycle.development_project where created_by = any($1))';
    // Only fixtures of this suite. Append-only guards are restored in the same cleanup transaction.
    const deletes = [
      ['log_datasets.suite_run_item', 'suite_run_id in (select id from log_datasets.suite_run where requested_by_actor_id = any($1))'],
      ['log_datasets.suite_run', 'requested_by_actor_id = any($1)'],
      ['log_datasets.regression_suite', 'created_by = any($1)'],
      ['log_datasets.expected_baseline', 'author_actor_id = any($1)'],
      ['log_datasets.dataset_revision', 'created_by = any($1)'],
      ['log_datasets.dataset', 'created_by = any($1)'],
      ['knowledge.object_access_rule', 'created_by = any($1)'],
      ['knowledge.draft_review', 'reviewer_actor_id = any($1)'], ['knowledge.draft_revision', 'author_actor_id = any($1)'], ['knowledge.draft', 'created_by = any($1)'],
      ['knowledge.item_link', `source_item_id in ${mine} or target_item_id in ${mine}`],
      ...['item_assessment_event', 'item_revision_evidence', 'item_revision_subject', 'knowledge_item_revision'].map((t) => [`knowledge.${t}`, `item_id in ${mine}`]),
      ['knowledge.knowledge_item', 'created_by = any($1)'],
      ['knowledge.catalog_import_resolution', 'resolved_by = any($1)'], ['knowledge.catalog_import_row', 'job_id in (select id from knowledge.catalog_import_job where created_by = any($1))'], ['knowledge.catalog_import_job', 'created_by = any($1)'],
      ['knowledge.external_identity_map', 'created_by = any($1)'], ['knowledge.spec_concept_mapping', 'proposed_by = any($1)'], ['knowledge.common_concept', 'created_by = any($1)'],
      ['knowledge.spec_sw_change', 'created_by = any($1)'],
      ...['spec_event_relation', 'spec_event', 'spec_module'].map((t) => [`knowledge.${t}`, `spec_rev_id in ${revs}`]),
      ['knowledge.model_spec_revision', 'created_by = any($1)'],
      ['log_lifecycle.execution_request', `round_id in (select id from log_lifecycle.validation_round where project_id in ${projects})`],
      ['log_lifecycle.validation_round', `project_id in ${projects}`], ['log_lifecycle.development_event', `project_id in ${projects}`], ['log_lifecycle.development_project', 'created_by = any($1)'],
      ['knowledge.model_process', 'assigned_by = any($1)'],
      ...['software_version', 'equipment_model', 'process_category', 'vendor'].map((t) => [`knowledge.${t}`, 'created_by = any($1)']),
      ['core.api_tokens', 'actor_id = any($1)'],
      ...['core.idempotency_keys', 'core.audit_log', 'permission.permission_grants', 'permission.permission_denies', 'core.sessions'].map((t) => [t, 'actor_id = any($1)']),
      ['core.actors', 'id = any($1)'],
    ];
    try {
      await client.query('begin');
      for (const [table, where] of deletes) {
        await client.query(`alter table ${table} disable trigger user`);
        await client.query(`delete from ${table} where ${where}`, [people]);
        await client.query(`alter table ${table} enable trigger user`);
      }
      await client.query('commit');
    } catch (error) { await client.query('rollback'); throw error; }
    finally { client.release(); await app?.close(); await db?.close(); await migrate?.close(); }
  });

  it.each(['model', 'software'])('C1: hierarchy filters hidden %s before paths, targets and child flags', async (kind) => {
    const p = ok(await act('logLifecycle.projectCreate', { modelId: model, softwareId: sw1, kind: 'new', ownerActorId: viewer.id }));
    const parent = `v/${vendor}/p/${processId}`;
    const path = `${parent}/m/${model}`;
    expect((await read('logLifecycle.hierarchy', { op: 'children', parentId: path })).data.nodes).toHaveLength(2);
    await mode(kind === 'model' ? 'equipment_model' : 'software_version', kind === 'model' ? model : sw1);
    const hiddenPath = kind === 'model' ? path : `${path}/s/${sw1}`;
    const absentPath = kind === 'model' ? `${parent}/m/${randomUUID()}` : `${path}/s/${randomUUID()}`;
    for (const op of ['children', 'ancestors']) {
      const key = op === 'children' ? 'parentId' : 'nodeId';
      expect(clean(await read('logLifecycle.hierarchy', { op, [key]: hiddenPath }))).toEqual(clean(await read('logLifecycle.hierarchy', { op, [key]: absentPath })));
    }
    const children = (await read('logLifecycle.hierarchy', { op: 'children', parentId: kind === 'model' ? parent : path })).data;
    expect(JSON.stringify(children)).not.toContain(kind === 'model' ? model : sw1);
    expect(JSON.stringify(children)).not.toContain(p.data.projectId);
    const name = (await sql('select name from knowledge.equipment_model where id = $1', [model])).rows[0].name;
    const search = (await read('logLifecycle.hierarchy', { op: 'search', query: name })).data;
    expect(search.nodes).toHaveLength(kind === 'model' ? 0 : 1);
    expect(JSON.stringify(search)).not.toContain(p.data.projectId);
    if (kind === 'model') {
      expect((await read('logLifecycle.hierarchy', { op: 'children', parentId: `v/${vendor}` })).data.nodes.map((n: { id: string }) => n.id)).not.toContain(parent);
    } else {
      await mode('software_version', sw2);
      const nodes = (await read('logLifecycle.hierarchy', { op: 'children', parentId: parent })).data.nodes;
      expect(nodes.find((n: { id: string }) => n.id === path)).toMatchObject({ hasChildren: false });
    }
  });

  it('C3: a retired visible change masks its hidden replacement id', async () => {
    await publish();
    const first = await change(sw1);
    const retired = ok(await act('specChangeRetire', { changeId: first.data.changeId, replacement: { softwareId: sw2, targetKind: 'event', target: { module: 'Motor', event: 'Start' }, changeKind: 'changed', change: { before: { name: 'Start', triggerRule: 'on start', detailDocRef: null }, after: { name: 'Start', triggerRule: 'on stop', detailDocRef: null } } } }, { version: '1' }));
    for (const status of ['all', 'retired']) {
      expect((await read('logKnowledge.specChanges', { modelId: model, status })).data.rows.find((r: { id: string }) => r.id === first.data.changeId).retiredByChangeId).toBe(retired.data.replacementChangeId);
    }
    await mode('software_version', sw2);
    for (const status of ['all', 'retired']) {
      const page = (await read('logKnowledge.specChanges', { modelId: model, status })).data;
      expect(page.total).toBe(1);
      expect(page.rows[0]).toMatchObject({ id: first.data.changeId, retiredByChangeId: null });
      expect(JSON.stringify(page)).not.toContain(retired.data.replacementChangeId);
    }
  });

  it.each(['model', 'software'])('C13: handoff draft options hide an author-owned draft under a hidden %s', async kind => {
    const { ownerModelId, ...content } = proposal();
    const d = ok(await act('draftCreate', { proposalType: 'create', proposal: { ...content, ...(kind === 'model' ? { ownerModelId } : { ownerSoftwareId: sw1 }) } }));
    expect((await read('logExplorer.handoffDrafts', {})).data.rows.map((r: { draftId: string }) => r.draftId)).toContain(d.data.id);
    await mode(kind === 'model' ? 'equipment_model' : 'software_version', kind === 'model' ? model : sw1);
    expect((await read('logExplorer.handoffDrafts', {})).data.rows.map((r: { draftId: string }) => r.draftId)).not.toContain(d.data.id);
    expect((await draftEvidenceIntake({ checkService: createCheckService({ db: db.db }) }).listOwnOpen(db.db, { workspace_id: WS, actor_id: viewer.id, role_level: 'admin' }, { limit: 50 })).map(r => r.draftId)).not.toContain(d.data.id);
    expect((await read('logKnowledge.draftDetail', { draftId: d.data.id })).data).toBeNull();
  });

  it('keeps detail and handoff eligibility on their declared access rules', async () => {
    const detail = 'logKnowledge.draftDetail';
    const { id: draftId } = ok(await act('draftCreate', { proposalType: 'create', proposal: proposal() })).data as { id: string };
    const current = ok(await read(detail, { draftId }));
    expect(await read(detail, { draftId }, manager)).toMatchObject({ outcome: 'ok', data: null });
    ok(await act('draftSubmit', { id: draftId }, { version: current.data.draft.version as string }));
    expect(await read(detail, { draftId }, manager)).toMatchObject({
      outcome: 'ok', data: { draft: { id: draftId, status: 'submitted' } },
    });
    const missing = randomUUID();
    expect(await read(detail, { draftId: missing }, manager)).toMatchObject({ outcome: 'ok', data: null });

    const intake = draftEvidenceIntake({ checkService: createCheckService({ db: db.db }) });
    const actorOf = ({ id }: Person) => ({ workspace_id: WS, actor_id: id, role_level: 'admin' as const });
    await db.db.transaction(async tx => {
      expect(await intake.canRead(tx, actorOf(viewer), draftId)).toBe(true);
      expect(await intake.canRead(tx, actorOf(manager), draftId)).toBe(false);
      expect(await intake.canRead(tx, actorOf(viewer), missing)).toBe(false);
    });
  });

  it.each(['model', 'software'])('C14: persisted baseline and suite pins mask hidden %s without modifying storage', async kind => {
    await publish();
    const effective = await db.db.transaction(tx => knowledgeLookup.getEffectiveSpecPin(tx, WS, model, sw1, viewer.id));
    if (!effective) throw new Error('fixture published spec missing');
    const pin = { specPin: { modelId: model, softwareId: sw1, ...effective }, parserVersion: 'fixture-parser' };
    const dataset = (await sql("insert into log_datasets.dataset (workspace_id, name, share_scope, owner_actor_id, created_by, updated_by) values ($1,$2,'workspace',$3,$3,$3) returning id", [WS, TAG, viewer.id])).rows[0].id;
    const sample = { sourceOwner: 'fixture', files: [{ fileRef: 'fixture.log', order: 1, sha256: 'a'.repeat(64) }] };
    const revision = (await sql('insert into log_datasets.dataset_revision (workspace_id, dataset_id, seq, sample_set, sample_manifest_digest, created_by) values ($1,$2,1,$3,$4,$5) returning id', [WS, dataset, sample, 'a'.repeat(64), viewer.id])).rows[0].id;
    const baseline = (await sql('insert into log_datasets.expected_baseline (workspace_id, dataset_revision_id, seq, profile_pin, author_actor_id) values ($1,$2,1,$3,$4) returning id', [WS, revision, pin, viewer.id])).rows[0].id;
    const suite = (await sql('insert into log_datasets.regression_suite (workspace_id, name, items, required_pin, created_by, updated_by) values ($1,$2,$3,$4,$5,$5) returning id', [WS, TAG, JSON.stringify([{ datasetId: dataset }]), pin, viewer.id])).rows[0].id;
    const run = (await sql('insert into log_datasets.suite_run (workspace_id, suite_id, requested_by_actor_id, idempotency_key, required_pin) values ($1,$2,$3,$4,$5) returning id', [WS, suite, viewer.id, randomUUID(), pin])).rows[0].id;
    await sql("insert into log_datasets.suite_run_item (workspace_id, suite_run_id, ordinal, dataset_id, dataset_revision_id, baseline_id, sample_manifest_digest, baseline_digest, baseline_stale, request_id) values ($1,$2,1,$3,$4,$5,$6,$6,$7,$8)", [WS, run, dataset, revision, baseline, 'a'.repeat(64), { state: 'unknown', reasons: [], unknown: [] }, randomUUID()]);
    const pins = async () => [
      (await read('logDataset.baselines', { datasetRevisionId: revision }, manager)).data.rows[0].profilePin,
      (await read('logDataset.baselineDetail', { baselineId: baseline }, manager)).data.profilePin,
      (await read('logDataset.suiteDetail', { suiteId: suite }, manager)).data.requiredPin,
      (await read('logDataset.suiteRuns', { suiteId: suite }, manager)).data.rows[0].requiredPin,
    ];
    expect(await pins()).toEqual([pin, pin, pin, pin]);
    await mode(kind === 'model' ? 'equipment_model' : 'software_version', kind === 'model' ? model : sw1);
    expect(await pins()).toEqual(Array.from({ length: 4 }, () => ({ parserVersion: 'fixture-parser', specPinHidden: true })));
    for (const [table, column, id] of [['expected_baseline', 'profile_pin', baseline], ['regression_suite', 'required_pin', suite], ['suite_run', 'required_pin', run]]) {
      expect((await sql(`select ${column} as pin from log_datasets.${table} where id = $1`, [id])).rows[0].pin).toEqual(pin);
    }
  });

  it('C2: a real published spec is unknown in summary immediately after model restriction', async () => {
    await publish();
    expect((await read('logRules.coverageSummary', { modelIds: [model] })).data.rows[0].reason).not.toBe('model_unknown');
    await mode('equipment_model', model);
    expect((await read('logRules.coverageSummary', { modelIds: [model] })).data.rows).toEqual([{ modelId: model, computable: false, reason: 'model_unknown' }]);
    expect((await read('logRules.coverage', { modelId: model })).data).toBeNull();
    const port = createRuleCoveragePort({ knowledgeLookup });
    expect(await db.db.transaction((tx) => port.getCoverage(tx, WS, model, null, viewer.id))).toMatchObject({ computable: false, reason: 'model_unknown' });
  });
  it('C3: neither ended-before references nor hidden SW filters disclose software', async () => {
    await publish();
    const ended = await change(sw1, sw2);
    ok(await act('specChangeRetire', { changeId: ended.data.changeId }, { version: '1' }));
    await change(sw1); // The open range must apply at SW2, so a hidden SW2 filter would be an oracle.
    await mode('software_version', sw2);
    const page = await read('logKnowledge.specChanges', { modelId: model, status: 'all' });
    expect(JSON.stringify(page.data)).not.toContain(sw2);
    expect(clean(await read('logKnowledge.specChanges', { modelId: model, softwareId: sw2 }))).toEqual(clean(await read('logKnowledge.specChanges', { modelId: model, softwareId: randomUUID() })));
  });
  it('#1880: modelSpec at a visible SW masks the change ids of a change that starts at a hidden SW, values and pin unchanged', async () => {
    await publish();
    const hidden = (await change(sw1)).data.changeId as string; // open-ended from SW1, so it applies at SW2
    ok(await act('accessRuleAdd', { targetKind: 'software', targetId: sw1, granteeId: manager.id, effect: 'allow' }, { who: manager }));
    await mode('software_version', sw1);
    const restricted = (await read('logKnowledge.modelSpec', { modelId: model, softwareId: sw2 })).data;
    const allowed = (await read('logKnowledge.modelSpec', { modelId: model, softwareId: sw2 }, manager)).data;
    expect(JSON.stringify(restricted)).not.toContain(hidden);
    expect(JSON.stringify(allowed)).toContain(hidden);
    // The effective value still applies for both viewers; only the per-change markers are masked.
    for (const spec of [restricted, allowed]) expect(spec.events.find((e: { name: string }) => e.name === 'Start')).toMatchObject({ triggerRule: 'on stop' });
    expect(restricted.events.find((e: { name: string }) => e.name === 'Start')).toMatchObject({ changed: [], needsRevalidation: false });
    expect({ ...restricted, events: undefined }).toEqual({ ...allowed, events: undefined });
    // The pin and the lookup port stay viewer-independent and carry no change id.
    const lookup = (who: Person) => db.db.transaction(async (tx) => ({
      pin: await knowledgeLookup.getEffectiveSpecPin(tx, WS, model, sw2, who.id),
      requirements: await knowledgeLookup.listEffectiveRequirements(tx, WS, model, sw2, who.id),
    }));
    const [mine, theirs] = [await lookup(viewer), await lookup(manager)];
    expect(mine).toEqual(theirs);
    expect(mine.pin).not.toBeNull();
    expect(JSON.stringify(mine)).not.toContain(hidden);
  });
  it.each(['specChangeConfirm', 'specChangeRetire'])('C4: %s checks its software before any version', async (action) => {
    await publish(); const c = await change(sw1); await mode('software_version', sw1);
    const hidden = await act(action, { changeId: c.data.changeId }, { version: '999' });
    expect(clean(hidden)).toEqual(clean(await act(action, { changeId: randomUUID() }, { version: '999' })));
    expect(hidden.outcome).toBe('not_found');
    expect((await sql('select row_version, retired_at from knowledge.spec_sw_change where id = $1', [c.data.changeId])).rows[0]).toEqual({ row_version: 1, retired_at: null });
  });
  it('C9: an approved create draft hides its posted Item in list, detail and reviews', async () => {
    const d = ok(await act('draftCreate', { proposalType: 'create', proposal: proposal() }));
    const s = ok(await act('draftSubmit', { id: d.data.id }, { version: d.version }));
    const a = ok(await act('draftApprove', { id: d.data.id, approvedDigest: s.data.payloadDigest }, { version: s.version, who: manager }));
    await mode('knowledge_item', a.data.itemId);
    expect((await read('logKnowledge.draftDetail', { draftId: d.data.id })).data).toBeNull();
    const page = await read('logKnowledge.drafts', { filters: [{ id: 'ownerModelId', op: 'in', value: [model] }] });
    expect(page.data).toEqual({ rows: [], total: 0 });
    expect(JSON.stringify(page)).not.toContain(a.data.itemId);
  });
  it.each(['model', 'software'])('C1: lifecycle reads and commands hide a restricted %s', async (kind) => {
    const p = ok(await act('logLifecycle.projectCreate', { modelId: model, softwareId: sw1, kind: 'new', ownerActorId: viewer.id }));
    const projectId = p.data.projectId;
    const sampleSet = { sourceOwner: 'fixture', files: [{ fileRef: 'fixture.log', order: 1, sha256: 'a'.repeat(64) }] };
    const r = ok(await act('logLifecycle.roundOpen', { projectId, sampleSet }));
    const roundId = r.data.roundId;
    const q = ok(await act('logLifecycle.requestCreate', { roundId, priority: 0 }));
    await mode(kind === 'model' ? 'equipment_model' : 'software_version', kind === 'model' ? model : sw1);
    for (const [endpoint, key, id] of [['projectDetail', 'projectId', projectId], ['projectEvents', 'projectId', projectId], ['rounds', 'projectId', projectId], ['roundDetail', 'roundId', roundId], ['roundEvidence', 'roundId', roundId], ['requestDetail', 'requestId', q.data.requestId]] as const) {
      expect(clean(await read(`logLifecycle.${endpoint}`, { [key]: id }))).toEqual(clean(await read(`logLifecycle.${endpoint}`, { [key]: randomUUID() })));
    }
    const queue = await read('logLifecycle.requests', { modelId: model });
    expect(queue.data.total).toBe(0); expect(queue.data.immediateTotal).toBe(0);
    if (kind === 'model') expect((await read('logLifecycle.models', { filters: [{ id: 'id', op: 'in', value: [model] }] })).data).toEqual({ rows: [], total: 0 });
    for (const [action, extra, id] of [['projectUpdate', { targetDate: '2027-01-01' }, projectId], ['projectSetStage', { toStage: 'cancelled', reason: 'test' }, projectId], ['projectReopen', { reason: 'test' }, projectId], ['roundClose', {}, roundId], ['requestCancel', { reason: 'test' }, q.data.requestId]] as const) {
      expect(clean(await act(`logLifecycle.${action}`, { id, ...extra }, { version: '999' }))).toEqual(clean(await act(`logLifecycle.${action}`, { id: randomUUID(), ...extra }, { version: '999' })));
    }
    // gateDecide names its Round by `roundId` (the loop above sends `id`), so it gets its own case (#1594 A-Q9).
    const gate = { targetStage: 'kickoff', decision: 'approved', reason: 'test' };
    const hiddenGate = await act('logLifecycle.gateDecide', { roundId, ...gate }, { version: '999' });
    expect(clean(hiddenGate)).toEqual(clean(await act('logLifecycle.gateDecide', { roundId: randomUUID(), ...gate }, { version: '999' })));
    expect(hiddenGate.outcome, 'a hidden Round is not found, not forbidden or invalid').toBe('not_found');
    const denied = await act('logLifecycle.roundOpen', { projectId, sampleSet });
    expect(denied.fieldErrors).toEqual([{ path: ['projectId'], code: 'not_found' }]);
    expect((await sql('select count(*)::int as n from log_lifecycle.validation_round where project_id = $1', [projectId])).rows[0].n).toBe(1);
  });

  async function stageSoftware(validate = true, label = 'new-sw') {
    const jobId = await insertJob(db.db, { workspaceId: WS, actorId: viewer.id, entityType: 'software', fileName: 'fixture.csv', fileSize: 100, fileType: 'csv', fileSha256: 'a'.repeat(64), headers: ['v', 'm', 's'], mapping: { vendor_code: 'v', model_code: 'm', version_key: 's' } });
    const code = (await sql('select code from knowledge.equipment_model where id = $1', [model])).rows[0].code;
    await insertRows(db.db, WS, jobId, [{ rowNo: 1, raw: { v: TAG, m: code, s: label }, parseErrors: [] }]);
    if (!validate) return { jobId, planVersion: 1 };
    const v = ok(await act('importValidate', { jobId }, { version: '1' }));
    return { jobId, planVersion: v.data.planVersion };
  }
  it('C5: staging, filters, CSV and apply progress hide a job whose parent was restricted', async () => {
    const j = await stageSoftware();
    expect((await read('logKnowledge.importDetail', { jobId: j.jobId })).data.total).toBe(1);
    await mode('equipment_model', model);
    for (const filters of [undefined, [{ id: 'planState', op: 'in', value: ['new'] }]]) {
      expect(clean(await read('logKnowledge.importDetail', { jobId: j.jobId, ...(filters ? { filters } : {}) }))).toEqual(clean(await read('logKnowledge.importDetail', { jobId: randomUUID(), ...(filters ? { filters } : {}) })));
    }
    const csv = await app.inject({ method: 'GET', url: `/api/v1/log-knowledge/imports/${j.jobId}/report.csv`, headers: headers() });
    const absent = await app.inject({ method: 'GET', url: `/api/v1/log-knowledge/imports/${randomUUID()}/report.csv`, headers: headers() });
    expect(csv.statusCode).toBe(404); expect(csv.body).toBe(absent.body);
    const progress = await act('importApply', { jobId: j.jobId, expectedPlanVersion: j.planVersion });
    expect(progress.data).toEqual({ outcome: 'not_found' });
    expect((await sql('select count(*)::int as n from knowledge.software_version where model_id = $1', [model])).rows[0].n).toBe(2);
  });
  it.each(['model', 'software', 'item', 'draft'])('C8: %s create replay rechecks current object visibility without another write', async (kind) => {
    const key = randomUUID();
    const code = `${TAG}-${serial++}`;
    const action = `${kind}Create`;
    const input = kind === 'model' ? { vendorId: vendor, code, name: code, processIds: [processId] }
      : kind === 'software' ? { modelId: model, versionLabel: code, name: code }
      : kind === 'item' ? proposal() : { proposalType: 'create', proposal: proposal() };
    const made = ok(await act(action, input, { key }));
    const id = made.data.id;
    if (kind === 'draft') await mode('equipment_model', model);
    else await mode(kind === 'model' ? 'equipment_model' : kind === 'software' ? 'software_version' : 'knowledge_item', id);
    const replay = await act(action, input, { key });
    expect(replay.outcome).toBe('not_found'); expect(replay.data).toBeNull(); expect(replay.version).toBeNull(); expect(replay.replayed).toBe(false);
    const table = kind === 'model' ? 'equipment_model' : kind === 'software' ? 'software_version' : kind === 'item' ? 'knowledge_item' : 'draft';
    expect((await sql(`select count(*)::int as n from knowledge.${table} where id = $1`, [id])).rows[0].n).toBe(1);
    expect((await sql('select count(*)::int as n from core.idempotency_keys where actor_id = $1 and key = $2', [viewer.id, key])).rows[0].n).toBe(1);
  });
  it('C11: a row-lock wait followed by restriction returns not_found instead of the new Item version', async () => {
    const i = ok(await act('itemCreate', proposal()));
    const blocker = await migrate.pool.connect();
    let pending: Promise<Answer> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query("update knowledge.knowledge_item set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [i.data.id]);
      const pid = (await blocker.query('select pg_backend_pid() as pid')).rows[0].pid;
      pending = act('itemSetArchived', { id: i.data.id, archived: true }, { version: i.version });
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiting = await sql('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        if (waiting.rowCount) break;
        if (Date.now() > deadline) throw new Error('command never waited for Item lock');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await blocker.query('commit');
      expect((await pending).outcome).toBe('not_found');
      expect((await sql('select publication_state, row_version from knowledge.knowledge_item where id = $1', [i.data.id])).rows[0]).toEqual({ publication_state: 'published', row_version: 2 });
    } finally { await blocker.query('rollback'); blocker.release(); await pending; }
  }, 20_000);
  it('GRANT: platform_app can change Item access_mode but cannot edit or delete access rule identity', async () => {
    const role = (await db.pool.query('select current_user as role')).rows[0].role;
    expect(role).toBe('platform_app');
    const i = ok(await act('itemCreate', proposal()));
    const a = await act('accessModeSet', { targetKind: 'item', targetId: i.data.id, mode: 'restricted' }, { version: i.version, who: manager });
    expect(a.outcome).toBe('ok');
    const r = ok(await act('accessRuleAdd', { targetKind: 'item', targetId: i.data.id, granteeId: viewer.id, effect: 'allow' }, { who: manager }));
    await expect(db.pool.query("update knowledge.object_access_rule set effect = 'deny' where rule_id = $1", [r.data.ruleId])).rejects.toMatchObject({ code: '42501' });
    for (const column of ['target_kind', 'target_id', 'grantee_id', 'valid_until', 'created_by']) await expect(db.pool.query(`update knowledge.object_access_rule set ${column} = ${column} where rule_id = $1`, [r.data.ruleId])).rejects.toMatchObject({ code: '42501' });
    await expect(db.pool.query('delete from knowledge.object_access_rule where rule_id = $1', [r.data.ruleId])).rejects.toMatchObject({ code: '42501' });
    expect((await read('logKnowledge.itemDetail', { itemId: i.data.id })).data).not.toBeNull();
  });

  it('C10: Admin audit projection excludes knowledge ids and counts while retaining the source audit', async () => {
    const i = ok(await act('itemCreate', proposal()));
    await mode('equipment_model', model);
    for (const [type, id] of [['knowledge_model', model], ['knowledge_item', i.data.id]]) {
      const query = async (targetId: string) => {
        const res = await app.inject({ method: 'POST', url: '/api/v1/platform/audit-trail/search', headers: headers(), payload: { type, targetId } });
        expect(res.statusCode).toBe(200);
        return { ...res.json(), correlationId: undefined };
      };
      expect(await query(id)).toEqual(await query(randomUUID()));
      expect((await sql('select count(*)::int as n from core.audit_log where subject_type = $1 and subject_id = $2', [type, id])).rows[0].n).toBeGreaterThan(0);
    }
  });

  it('C6: apply rechecks the SW parent inside the row transaction after validation and sealing', async () => {
    const j = await stageSoftware();
    beforeRow = async () => { await mode('equipment_model', model); beforeRow = undefined; };
    const result = await act('importApply', { jobId: j.jobId, expectedPlanVersion: j.planVersion });
    expect(result.data).toEqual({ outcome: 'not_found' });
    expect((await sql('select apply_status, apply_error, result_target_id from knowledge.catalog_import_row where job_id = $1', [j.jobId])).rows[0]).toEqual({ apply_status: 'failed', apply_error: 'parent_missing', result_target_id: null });
    expect((await sql('select count(*)::int as n from knowledge.software_version where model_id = $1', [model])).rows[0].n).toBe(2);
    expect((await sql("select count(*)::int as n from core.audit_log where detail->'source'->>'importJobId' = $1", [j.jobId])).rows[0].n).toBe(0);
  });
  it.each(['model', 'software'])('C11: owner %s restriction while acquiring SHARE refuses create', async (kind) => {
    const target = kind === 'model' ? model : sw1;
    const field = kind === 'model' ? 'ownerModelId' : 'ownerSoftwareId';
    const table = kind === 'model' ? 'equipment_model' : 'software_version';
    const blocker = await migrate.pool.connect();
    let pending: Promise<Answer> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query(`update knowledge.${table} set access_mode = 'restricted', row_version = row_version + 1 where id = $1`, [target]);
      const pid = (await blocker.query('select pg_backend_pid() as pid')).rows[0].pid;
      pending = act('itemCreate', { ...proposal(), ownerModelId: undefined, [field]: target });
      const deadline = Date.now() + 10_000;
      while (!(await sql('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount) {
        if (Date.now() > deadline) throw new Error('create never waited for owner lock');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await blocker.query('commit');
      expect((await pending).fieldErrors).toEqual([{ path: [field], code: 'not_found' }]);
      expect((await sql(`select count(*)::int as n from knowledge.knowledge_item where ${kind === 'model' ? 'owner_model_id' : 'owner_software_id'} = $1`, [target])).rows[0].n).toBe(0);
    } finally { await blocker.query('rollback'); blocker.release(); await pending; }
  }, 20_000);
  it.each(['deny', 'revoke'])('C11: %s during the Item lock wait prevents conflict/version disclosure', async (effect) => {
    const i = ok(await act('itemCreate', proposal()));
    let ruleId: string | undefined;
    if (effect === 'revoke') {
      await mode('knowledge_item', i.data.id);
      ruleId = ok(await act('accessRuleAdd', { targetKind: 'item', targetId: i.data.id, granteeId: viewer.id, effect: 'allow' }, { who: manager })).data.ruleId;
    }
    const blocker = await migrate.pool.connect();
    let pending: Promise<Answer> | undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select id from knowledge.knowledge_item where id = $1 for update', [i.data.id]);
      if (effect === 'deny') await blocker.query("insert into knowledge.object_access_rule (workspace_id, target_kind, target_id, grantee_id, effect, created_by) values ($1,'item',$2,$3,'deny',$4)", [WS, i.data.id, viewer.id, manager.id]);
      else await blocker.query('update knowledge.object_access_rule set revoked_at = now(), revoked_by = $2 where rule_id = $1', [ruleId, manager.id]);
      const pid = (await blocker.query('select pg_backend_pid() as pid')).rows[0].pid;
      pending = act('itemSetArchived', { id: i.data.id, archived: true }, { version: '999' });
      const deadline = Date.now() + 10_000;
      while (!(await sql('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount) {
        if (Date.now() > deadline) throw new Error('write never waited for Item lock');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await blocker.query('commit');
      expect((await pending).outcome).toBe('not_found');
      expect((await sql('select publication_state from knowledge.knowledge_item where id = $1', [i.data.id])).rows[0].publication_state).toBe('published');
    } finally { await blocker.query('rollback'); blocker.release(); await pending; }
  }, 20_000);

  it('C8: populated subjects, mapping, evidence, assessment and derived links remain hidden on revise replay', async () => {
    await publish();
    const m = ok(await act('conceptPropose', { modelId: model, targetKind: 'module', target: { module: 'Motor' }, canonicalLabel: `${TAG}-${serial++}` }));
    ok(await act('conceptConfirm', { mappingId: m.data.mappingId }, { version: '1' }));
    const body = { ...proposal(), subjects: [{ modelId: model, targetKind: 'event', target: { module: 'Motor', event: 'Start' } }], evidence: [{ sourceKind: 'log_file', sourceOwner: 'fixture', sourceRef: 'motor.log', locator: 'line 1' }] };
    const i = ok(await act('itemCreate', body));
    const assessed = ok(await act('itemAssess', { id: i.data.id, dimension: 'verification', newState: 'observed', rationale: 'Observed in fixture' }, { version: i.version }));
    const derived = ok(await act('itemDerive', { ...proposal(), sourceItemId: i.data.id, sourceRevisionNo: 1 }));
    const key = randomUUID();
    const input = { ...body, id: i.data.id, ownerModelId: undefined, observation: 'Observed motor stop', changeNote: 'New observation' };
    ok(await act('itemRevise', input, { version: assessed.version, key }));
    await mode('knowledge_item', i.data.id);
    const replay = await act('itemRevise', input, { version: assessed.version, key });
    expect(replay.outcome).toBe('not_found'); expect(replay.version).toBeNull();
    expect((await read('logKnowledge.itemDetail', { itemId: i.data.id, revisionNo: 1 })).data).toBeNull();
    expect(JSON.stringify((await read('logKnowledge.itemDetail', { itemId: derived.data.id })).data)).not.toContain(i.data.id);
    const counts = (await sql('select (select count(*) from knowledge.knowledge_item_revision where item_id = $1)::int as revisions, (select count(*) from knowledge.item_revision_subject where item_id = $1)::int as subjects, (select count(*) from knowledge.item_revision_evidence where item_id = $1)::int as evidence, (select count(*) from knowledge.item_assessment_event where item_id = $1)::int as assessments', [i.data.id])).rows[0];
    expect(counts).toEqual({ revisions: 2, subjects: 2, evidence: 2, assessments: 1 });
  });

  it('C2: a system Actor gets no coverage bypass; allow expiry and revoke affect summary immediately', async () => {
    await publish();
    const external = `${TAG}-system-${serial++}`;
    const system = (await sql("insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type) values ($1,$2,$2 || '@local',$2,'user','system') returning id", [WS, external])).rows[0].id as string;
    people.push(system);
    await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'workspace.read',$3)", [WS, system, manager.id]);
    const prefix = randomUUID().replace(/-/g, '').slice(0, 8);
    const token = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
    await sql("insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by) values ($1,$2,'service','fixture',$3,$4,ARRAY['workspace.read'],$5)", [WS, system, prefix, hashToken(token), manager.id]);
    const summary = async () => {
      const res = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: { authorization: `Bearer ${token}` }, payload: { endpoint: 'logRules.coverageSummary', context: {}, params: { modelIds: [model] } } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<Answer>().outcome).toBe('ok');
      return res.json<Answer>().data.rows[0];
    };
    await mode('equipment_model', model);
    expect(await summary()).toEqual({ modelId: model, computable: false, reason: 'model_unknown' });
    const allow = ok(await act('accessRuleAdd', { targetKind: 'model', targetId: model, granteeId: system, effect: 'allow' }, { who: manager }));
    expect((await summary()).reason).not.toBe('model_unknown');
    await sql("update knowledge.object_access_rule set valid_until = '2020-01-01' where rule_id = $1", [allow.data.ruleId]);
    expect((await summary()).reason).toBe('model_unknown');
    const next = ok(await act('accessRuleAdd', { targetKind: 'model', targetId: model, granteeId: system, effect: 'allow' }, { who: manager }));
    ok(await act('accessRuleRevoke', { ruleId: next.data.ruleId }, { who: manager }));
    expect((await summary()).reason).toBe('model_unknown');
  });

  it.each(['raw-parent', 'existing-target'])('C5: %s cells are hidden even before validation or without apply', async (scenario) => {
    const j = await stageSoftware(scenario !== 'raw-parent', scenario === 'existing-target' ? '1' : 'new-sw');
    await mode(scenario === 'raw-parent' ? 'equipment_model' : 'software_version', scenario === 'raw-parent' ? model : sw1);
    expect((await read('logKnowledge.importDetail', { jobId: j.jobId })).data).toBeNull();
    const csv = await app.inject({ method: 'GET', url: `/api/v1/log-knowledge/imports/${j.jobId}/report.csv`, headers: headers() });
    expect(csv.statusCode).toBe(404);
    expect(csv.body).not.toContain(TAG);
  });

});
